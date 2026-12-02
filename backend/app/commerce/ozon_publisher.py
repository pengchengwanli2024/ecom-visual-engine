"""直连 Ozon Seller API 的上架发布器。

不需要中间网关：用卖家账号的 Client-Id + Api-Key 直接调官方接口。

流程：
  POST {base}/v3/product/import      -> {"result": {"task_id": N}}
  POST {base}/v1/product/import/info -> {"result": {"items":[{offer_id,status,errors}]}}
  status=imported -> CONFIRMED；status=failed -> REJECTED；
  轮询超时 / 5xx / 网络错误 -> UNKNOWN（绝不猜成功，也绝不自动重发）

安全约束：
- 只有明确 imported 才算 CONFIRMED；
- 任何拿不准的情况一律 UNKNOWN，交给上层只读复核；
- 生产环境必须 https（开发环境允许 http 以便本地联调）。
"""
from __future__ import annotations

import asyncio
import time
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlparse

import httpx

from app.commerce.listing_release import (
    PublishResult,
    ReleaseError,
    STATUS_CONFIRMED,
    STATUS_REJECTED,
    STATUS_UNKNOWN,
)
from app.config import get_settings


def flatten_type_rows(tree: Any) -> list[dict[str, Any]]:
    """把 Ozon 的类目树（category → children → type）拍平成可搜索的叶子行。"""
    rows: list[dict[str, Any]] = []

    def walk(nodes: Any, path: list[str], category_id: Any) -> None:
        if not isinstance(nodes, list):
            return
        for node in nodes:
            if not isinstance(node, dict):
                continue
            name = str(node.get("category_name") or node.get("type_name") or "").strip()
            next_path = [*path, name] if name else path
            own_category = node.get("description_category_id") or category_id
            type_id = node.get("type_id")
            if type_id:
                rows.append({
                    "description_category_id": own_category,
                    "type_id": type_id,
                    "type_name": str(node.get("type_name") or name),
                    "path": next_path,
                })
                continue
            walk(node.get("children"), next_path, own_category)

    walk(tree, [], None)
    return rows


def search_type_rows(rows: list[dict[str, Any]], query: str, limit: int = 20) -> list[dict[str, Any]]:
    """按名字/路径做大小写不敏感的包含匹配；空查询返回前 limit 条。"""
    needle = (query or "").strip().lower()
    if not needle:
        return rows[:limit]
    matched = [
        row for row in rows
        if needle in str(row.get("type_name", "")).lower()
        or needle in " ".join(row.get("path") or []).lower()
    ]
    return matched[:limit]


def ozon_preflight_errors(
    payload: dict[str, Any],
    *,
    currency: str = "RUB",
    production: bool | None = None,
) -> list[str]:
    """按 Ozon 导入要求逐项检查，返回全部问题码。

    不联网、不需要凭据，因此运营可以在冻结/提交之前就拿到缺什么。
    """
    errors: list[str] = []
    offer_id = str(payload.get("offer_id") or payload.get("sku") or "").strip()
    if not offer_id:
        errors.append("listing_ozon_offer_id_missing")
    title = str(payload.get("name") or payload.get("title") or "").strip()
    if not title:
        errors.append("listing_ozon_title_missing")
    try:
        price: Decimal | None = Decimal(str(payload.get("price")))
    except (InvalidOperation, ValueError):
        price = None
    if price is None or not price.is_finite() or price <= 0:
        errors.append("listing_ozon_price_invalid")
    code = str(payload.get("currency") or currency).upper()
    if len(code) != 3 or not code.isalpha():
        errors.append("listing_ozon_currency_invalid")
    for key in ("description_category_id", "type_id"):
        try:
            number = int(payload.get(key))
        except (TypeError, ValueError):
            errors.append(f"listing_ozon_{key}_missing")
            continue
        if number <= 0:
            errors.append(f"listing_ozon_{key}_missing")
    images = payload.get("images")
    # images_manual: 运营在 Ozon 后台手动上传图，API 只负责建卡。
    # 已验证：不传 images 时 Ozon 仍会创建商品卡（只报 missing_dimension）。
    manual_images = bool(payload.get("images_manual"))
    if not manual_images and (not isinstance(images, list) or not images):
        errors.append("listing_ozon_images_required")
    dimensions = payload.get("dimensions")
    if dimensions is not None:
        valid = isinstance(dimensions, dict)
        if valid:
            for axis in ("depth", "width", "height"):
                try:
                    value = int(dimensions.get(axis))
                except (TypeError, ValueError):
                    valid = False
                    break
                if value <= 0:
                    valid = False
                    break
        if not valid:
            errors.append("listing_ozon_dimensions_invalid")
    weight = payload.get("weight")
    if weight is not None:
        try:
            grams = int(weight)
        except (TypeError, ValueError):
            grams = 0
        if grams <= 0:
            errors.append("listing_ozon_weight_invalid")
    is_prod = get_settings().app_env == "production" if production is None else production
    if is_prod and isinstance(images, list):
        for image in images:
            if urlparse(str(image)).scheme != "https":
                errors.append("listing_ozon_https_images_required")
                break
    return errors


class OzonSellerPublisher:
    """Ozon Seller API 直连发布器。"""

    def __init__(
        self,
        client_id: str,
        api_key: str,
        base_url: str = "https://api-seller.ozon.ru",
        *,
        currency: str = "RUB",
        timeout_seconds: float = 30.0,
        poll_interval: float = 2.0,
        poll_timeout: float = 60.0,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        base = base_url.rstrip("/")
        if not client_id or not api_key:
            raise ReleaseError("listing_ozon_credentials_missing")
        if not base.startswith("https://") and get_settings().app_env == "production":
            raise ReleaseError("listing_publisher_https_required")
        self.client_id = client_id
        self.api_key = api_key
        self.base_url = base
        self.currency = currency
        self.timeout_seconds = timeout_seconds
        self.poll_interval = poll_interval
        self.poll_timeout = poll_timeout
        self._client = client

    def _headers(self) -> dict[str, str]:
        return {
            "Client-Id": self.client_id,
            "Api-Key": self.api_key,
            "Content-Type": "application/json",
        }

    def preflight_errors(self, payload: dict[str, Any]) -> list[str]:
        return ozon_preflight_errors(payload, currency=self.currency)

    def preflight(self, payload: dict[str, Any]) -> None:
        """Reject incomplete Ozon imports before any external dispatch."""
        errors = self.preflight_errors(payload)
        if errors:
            raise ReleaseError(errors[0])

    def _item(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.preflight(payload)
        offer_id = str(payload.get("offer_id") or payload.get("sku") or "").strip()
        if not offer_id:
            raise ReleaseError("listing_ozon_offer_id_missing")
        name = str(payload.get("name") or payload.get("title") or offer_id)[:500]
        price = payload.get("price")
        item: dict[str, Any] = {
            "offer_id": offer_id,
            "name": name,
            "price": str(Decimal(str(price)).quantize(Decimal("0.01"))),
            "currency_code": str(payload.get("currency") or self.currency).upper(),
            "description_category_id": int(payload["description_category_id"]),
            "type_id": int(payload["type_id"]),
        }
        images = payload.get("images")
        if isinstance(images, list) and images:
            item["images"] = [str(u) for u in images][:15]
        # images_manual 时故意不带 images：卡片建好后由运营在 Seller 后台上图。
        if payload.get("description"):
            item["description"] = str(payload["description"])[:6000]
        if isinstance(payload.get("attributes"), list):
            item["attributes"] = payload["attributes"][:200]
        dimensions = payload.get("dimensions")
        if isinstance(dimensions, dict):
            item["dimensions"] = {
                "depth": int(dimensions["depth"]),
                "width": int(dimensions["width"]),
                "height": int(dimensions["height"]),
            }
        weight = payload.get("weight")
        if weight is not None:
            item["weight"] = int(weight)
        return item

    async def publish(
        self, payload: dict[str, Any], *, idempotency_key: str
    ) -> PublishResult:
        owns = self._client is None
        client = self._client or httpx.AsyncClient(timeout=self.timeout_seconds)
        try:
            body = {"items": [self._item(payload)]}
            try:
                resp = await client.post(
                    f"{self.base_url}/v3/product/import",
                    json=body,
                    headers=self._headers(),
                )
            except Exception as exc:  # 网络/超时：未知
                return PublishResult(STATUS_UNKNOWN, "", {"error": str(exc)[:200]})

            if 400 <= resp.status_code < 500:
                return PublishResult(
                    STATUS_REJECTED, "", {"status_code": resp.status_code,
                                          "body": _safe_json(resp)}
                )
            if resp.status_code >= 500:
                return PublishResult(STATUS_UNKNOWN, "",
                                     {"status_code": resp.status_code})
            data = _safe_json(resp)
            task_id = ((data.get("result") or {}).get("task_id"))
            if not task_id:
                return PublishResult(STATUS_UNKNOWN, "", {"body": data})

            deadline = time.monotonic() + self.poll_timeout
            last: dict[str, Any] = {}
            while time.monotonic() < deadline:
                await asyncio.sleep(self.poll_interval)
                try:
                    info = await client.post(
                        f"{self.base_url}/v1/product/import/info",
                        json={"task_id": task_id},
                        headers=self._headers(),
                    )
                except Exception as exc:
                    return PublishResult(STATUS_UNKNOWN, str(task_id),
                                         {"error": str(exc)[:200]})
                if info.status_code >= 500:
                    return PublishResult(STATUS_UNKNOWN, str(task_id),
                                         {"status_code": info.status_code})
                last = _safe_json(info)
                items = ((last.get("result") or {}).get("items") or [])
                statuses = {str(it.get("status") or "").lower() for it in items}
                if statuses and statuses <= {"imported"}:
                    return PublishResult(STATUS_CONFIRMED, str(task_id), last)
                if "failed" in statuses:
                    return PublishResult(STATUS_REJECTED, str(task_id), last)
                if not statuses:
                    return PublishResult(STATUS_UNKNOWN, str(task_id), last)
            return PublishResult(STATUS_UNKNOWN, str(task_id),
                                 {"poll_timeout": True, "last": last})
        finally:
            if owns:
                await client.aclose()


def _safe_json(resp: httpx.Response) -> dict[str, Any]:
    try:
        data = resp.json()
        return data if isinstance(data, dict) else {"raw": data}
    except Exception:
        return {"raw": resp.text[:500]}


_TREE_CACHE: dict[str, Any] = {"at": 0.0, "rows": None}


async def fetch_type_rows(
    client_id: str,
    api_key: str,
    base_url: str = "https://api-seller.ozon.ru",
    *,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """只读拉取并缓存 Ozon 类目树（1 小时），给运营查 category/type id 用。"""
    now = time.time()
    if _TREE_CACHE["rows"] is not None and now - float(_TREE_CACHE["at"]) < 3600:
        return _TREE_CACHE["rows"]
    owns = client is None
    http = client or httpx.AsyncClient(timeout=30)
    try:
        response = await http.post(
            f"{base_url.rstrip('/')}/v1/description-category/tree",
            headers={"Client-Id": client_id, "Api-Key": api_key},
            json={"language": "DEFAULT"},
        )
        if response.status_code != 200:
            raise ReleaseError("listing_ozon_categories_unavailable")
        payload = _safe_json(response)
        rows = flatten_type_rows(payload.get("result"))
        _TREE_CACHE["rows"] = rows
        _TREE_CACHE["at"] = now
        return rows
    finally:
        if owns:
            await http.aclose()


def ozon_publisher_from_settings() -> OzonSellerPublisher | None:
    settings = get_settings()
    client_id = str(getattr(settings, "listing_ozon_client_id", "") or "").strip()
    api_key = str(getattr(settings, "listing_ozon_api_key", "") or "").strip()
    if not client_id or not api_key:
        return None
    return OzonSellerPublisher(
        client_id,
        api_key,
        str(getattr(settings, "listing_ozon_base_url", "") or "https://api-seller.ozon.ru"),
        currency=str(getattr(settings, "listing_ozon_currency", "RUB") or "RUB"),
        timeout_seconds=float(getattr(settings, "listing_publisher_timeout_seconds", 30)),
    )
