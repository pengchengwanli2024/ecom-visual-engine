"""直连 Ozon Seller API 的上架发布器。

不需要中间网关：用卖家账号的 Client-Id + Api-Key 直接调官方接口。

流程：
  POST {base}/v3/product/import      -> {"result": {"task_id": N}}
  POST {base}/v1/product/import/info -> {"result": {"items":[{offer_id,status,errors}]}}
  status=imported 和 status=failed 分别返回成功和失败回执，台账等待独立商品回读。
  轮询超时 / 5xx / 网络错误 -> UNKNOWN（绝不猜成功，也绝不自动重发）

安全约束：
- 只有同一货号的 imported 才返回成功回执；
- 任何拿不准的情况一律 UNKNOWN，交给上层只读复核；
- 生产环境必须 https（开发环境允许 http 以便本地联调）。
"""
from __future__ import annotations

import asyncio
import re
import time
from decimal import Decimal, InvalidOperation
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

import httpx

from app.commerce.listing_release import (
    PublishResult,
    ReleaseError,
    STATUS_CONFIRMED,
    STATUS_REJECTED,
    STATUS_UNKNOWN,
)
from app.commerce.ozon_readback import picture_urls, record_product_id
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


def _strict_positive_int(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, float):
        if value.is_integer() and value > 0:
            return int(value)
        return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            parsed = int(text)
        except ValueError:
            return None
        return parsed if parsed > 0 else None
    return None


def _decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return amount if amount.is_finite() else None


def _seller_price(value: Any) -> Decimal | None:
    amount = _decimal(value)
    if amount is None or amount <= 0:
        return None
    try:
        cents = amount.quantize(Decimal("0.01"))
    except InvalidOperation:
        return None
    return cents if cents == amount else None


def _vat_fraction(value: Any) -> Decimal | None:
    # The seller supplies the rate. Validate the wire format and do not infer tax treatment.
    if not re.fullmatch(r"(?:0(?:\.[0-9]{1,4})?|1(?:\.0{1,4})?)", str(value).strip(), re.ASCII):
        return None
    return _decimal(value)


def ozon_preflight_errors(
    payload: dict[str, Any],
    *,
    currency: str | None = None,
    production: bool | None = None,
    require_submission_fields: bool = False,
) -> list[str]:
    """按 Ozon 导入要求逐项检查，返回全部问题码。

    不联网、不需要凭据，因此运营可以在冻结/提交之前就拿到缺什么。
    """
    errors: list[str] = []
    offer_id = payload.get("offer_id")
    if not isinstance(offer_id, str) or not offer_id.strip():
        errors.append("listing_ozon_offer_id_missing")
    title = str(payload.get("title") or payload.get("name") or "").strip()
    if not title:
        errors.append("listing_ozon_title_missing")
    if len(str(payload.get("title") or payload.get("name") or "")) > 500:
        errors.append("listing_ozon_title_too_long")
    if len(str(payload.get("description") or "")) > 6000:
        errors.append("listing_ozon_description_too_long")
    if _seller_price(payload.get("price")) is None:
        errors.append("listing_ozon_price_invalid")
    raw_currency = payload.get("currency")
    configured_currency = (currency or "").strip().upper()
    code = str(raw_currency or configured_currency or "RUB").upper()
    if (require_submission_fields and not raw_currency) or not re.fullmatch(r"[A-Z]{3}", code):
        errors.append("listing_ozon_currency_invalid")
    elif configured_currency and code != configured_currency:
        errors.append("listing_ozon_currency_mismatch")
    if require_submission_fields and payload.get("vat") in (None, ""):
        errors.append("listing_ozon_vat_required")
    elif "vat" in payload and _vat_fraction(payload["vat"]) is None:
        errors.append("listing_ozon_vat_invalid")
    for key in ("description_category_id", "type_id"):
        if _strict_positive_int(payload.get(key)) is None:
            errors.append(f"listing_ozon_{key}_missing")
    images = payload.get("images")
    # images_manual: 运营在 Ozon 后台手动上传图，API 只负责建卡。
    # 已验证：不传 images 时 Ozon 仍会创建商品卡（只报 missing_dimension）。
    manual_images = bool(payload.get("images_manual"))
    if not manual_images and (not isinstance(images, list) or not images):
        errors.append("listing_ozon_images_required")
    if isinstance(images, list) and len(images) > 15:
        errors.append("listing_ozon_images_too_many")
    attributes = payload.get("attributes")
    if isinstance(attributes, list) and len(attributes) > 200:
        errors.append("listing_ozon_attributes_too_many")
    dimensions = payload.get("dimensions")
    if require_submission_fields and dimensions is None:
        errors.append("listing_ozon_dimensions_required")
    elif dimensions is not None:
        valid = isinstance(dimensions, dict)
        if valid:
            for axis in ("depth", "width", "height"):
                if _strict_positive_int(dimensions.get(axis)) is None:
                    valid = False
                    break
        if not valid:
            errors.append("listing_ozon_dimensions_invalid")
    weight = payload.get("weight")
    if require_submission_fields and weight is None:
        errors.append("listing_ozon_weight_required")
    elif weight is not None and _strict_positive_int(weight) is None:
        errors.append("listing_ozon_weight_invalid")
    is_prod = get_settings().app_env == "production" if production is None else production
    if is_prod and not manual_images and isinstance(images, list):
        for image in images:
            parsed_img = urlparse(str(image))
            if (
                parsed_img.scheme != "https"
                or not parsed_img.netloc
                or parsed_img.path.startswith("/api/media/raw/")
            ):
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
        return ozon_preflight_errors(
            payload, currency=self.currency,
            require_submission_fields=get_settings().app_env == "production",
        )

    def preflight(self, payload: dict[str, Any]) -> None:
        """Reject incomplete Ozon imports before any external dispatch."""
        errors = self.preflight_errors(payload)
        if errors:
            raise ReleaseError(errors[0])

    def _item(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.preflight(payload)
        offer_id = payload["offer_id"].strip()
        name = str(payload.get("title") or payload.get("name") or offer_id)
        item: dict[str, Any] = {
            "offer_id": offer_id,
            "name": name,
            "price": str(_seller_price(payload.get("price"))),
            "currency_code": str(payload.get("currency") or self.currency).upper(),
            "description_category_id": int(payload["description_category_id"]),
            "type_id": int(payload["type_id"]),
        }
        images = payload.get("images")
        if isinstance(images, list) and images:
            item["images"] = [str(u) for u in images]
        # images_manual 时故意不带 images：卡片建好后由运营在 Seller 后台上图。
        if payload.get("description"):
            item["description"] = str(payload["description"])
        if isinstance(payload.get("attributes"), list):
            item["attributes"] = payload["attributes"]
        if "vat" in payload:
            item["vat"] = format(Decimal(str(payload["vat"])).normalize(), "f")
        dimensions = payload.get("dimensions")
        if isinstance(dimensions, dict):
            item.update(
                depth=int(dimensions["depth"]), width=int(dimensions["width"]),
                height=int(dimensions["height"]), dimension_unit="mm",
            )
        weight = payload.get("weight")
        if weight is not None:
            item.update(weight=int(weight), weight_unit="g")
        return item

    async def publish(
        self, payload: dict[str, Any], *, idempotency_key: str,
        on_import_accepted: Callable[[str], Awaitable[None]] | None = None,
    ) -> PublishResult:
        from app.commerce.ozon_readback import positive_identifier

        owns = self._client is None
        client = self._client or httpx.AsyncClient(timeout=self.timeout_seconds)
        try:
            item = self._item(payload)
            body = {"items": [item]}
            try:
                resp = await client.post(
                    f"{self.base_url}/v3/product/import",
                    json=body,
                    headers=self._headers(),
                )
            except Exception as exc:  # 网络/超时：未知
                return PublishResult(STATUS_UNKNOWN, "", {"error": str(exc)[:200]})

            if resp.status_code in {400, 401, 403, 404, 405, 413, 415, 422}:
                return PublishResult(
                    STATUS_REJECTED, "", {"status_code": resp.status_code,
                                          "body": _safe_json(resp)}
                )
            if not resp.is_success:
                return PublishResult(STATUS_UNKNOWN, "",
                                     {"status_code": resp.status_code})
            data = _safe_json(resp)
            result = data.get("result")
            task_id = positive_identifier(result.get("task_id")) if isinstance(result, dict) else None
            if not task_id:
                return PublishResult(STATUS_UNKNOWN, "", {"body": data})
            if on_import_accepted is not None:
                await on_import_accepted(task_id)

            def import_result(status: str, detail: dict[str, Any]) -> PublishResult:
                return PublishResult(status, task_id, detail, ozon_import_task_id=task_id)

            deadline = time.monotonic() + self.poll_timeout
            last: dict[str, Any] = {}
            while time.monotonic() < deadline:
                await asyncio.sleep(self.poll_interval)
                try:
                    info = await client.post(
                        f"{self.base_url}/v1/product/import/info",
                        json={"task_id": int(task_id)},
                        headers=self._headers(),
                    )
                except Exception as exc:
                    return import_result(STATUS_UNKNOWN, {"error": str(exc)[:200]})
                if not info.is_success:
                    return import_result(STATUS_UNKNOWN, {"status_code": info.status_code})
                last = _safe_json(info)
                result = last.get("result")
                items = result.get("items") if isinstance(result, dict) else None
                if not isinstance(items, list):
                    return import_result(STATUS_UNKNOWN, last)
                if len(items) == 0:
                    # 异步导入刚受理时 Ozon 首次轮询可能返回空数组，继续等待直到超时。
                    continue
                if len(items) != 1:
                    return import_result(STATUS_UNKNOWN, last)
                receipt = items[0]
                if not isinstance(receipt, dict) or receipt.get("offer_id") != item["offer_id"]:
                    return import_result(STATUS_UNKNOWN, last)
                status = str(receipt.get("status") or "").lower()
                if status == "imported":
                    return import_result(STATUS_CONFIRMED, last)
                if status == "failed":
                    return import_result(STATUS_REJECTED, last)
                if not status:
                    return import_result(STATUS_UNKNOWN, last)
            return import_result(STATUS_UNKNOWN, {"poll_timeout": True, "last": last})
        finally:
            if owns:
                await client.aclose()


def _safe_json(resp: httpx.Response) -> dict[str, Any]:
    try:
        data = resp.json()
        return data if isinstance(data, dict) else {"raw": data}
    except Exception:
        return {"raw": resp.text[:500]}


_TREE_CACHE: dict[str, dict[str, Any]] = {}
_ATTR_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def _non_negative_int(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return 0
    return parsed if parsed > 0 else 0


def _ozon_headers(client_id: str, api_key: str) -> dict[str, str]:
    return {
        "Client-Id": client_id,
        "Api-Key": api_key,
        "Content-Type": "application/json",
    }


def normalize_category_attributes(
    raw: Any,
    *,
    required_only: bool = False,
) -> list[dict[str, Any]]:
    """归一化 Ozon 类目属性列表，必填属性优先并按 id 升序排列。"""
    source = raw.get("result") if isinstance(raw, dict) else raw
    if not isinstance(source, list):
        return []
    items: list[dict[str, Any]] = []
    for entry in source:
        if not isinstance(entry, dict):
            continue
        attr_id = _non_negative_int(entry.get("id"))
        if attr_id <= 0:
            continue
        is_required = bool(entry.get("is_required"))
        if required_only and not is_required:
            continue
        items.append({
            "id": attr_id,
            "name": str(entry.get("name") or f"属性 {attr_id}").strip(),
            "description": str(entry.get("description") or "").strip(),
            "type": str(entry.get("type") or "").strip(),
            "is_required": is_required,
            "is_collection": bool(entry.get("is_collection")),
            "dictionary_id": _non_negative_int(entry.get("dictionary_id")),
        })
    items.sort(key=lambda item: (not item["is_required"], item["id"]))
    return items


def normalize_attribute_values(
    raw: Any,
    *,
    query: str = "",
    limit: int = 20,
) -> list[dict[str, Any]]:
    """归一化 Ozon 属性字典值列表并按关键词过滤截断。"""
    source = raw.get("result") if isinstance(raw, dict) else raw
    if not isinstance(source, list):
        return []
    needle = (query or "").strip().lower()
    cap = max(1, limit)
    items: list[dict[str, Any]] = []
    for entry in source:
        if not isinstance(entry, dict):
            continue
        value_id = _non_negative_int(entry.get("id"))
        if value_id <= 0:
            continue
        text = str(entry.get("value") or "").strip()
        info = str(entry.get("info") or "").strip()
        if needle and needle not in text.lower() and needle not in info.lower():
            continue
        items.append({
            "id": value_id,
            "value": text,
            "info": info,
        })
        if len(items) >= cap:
            break
    return items


def summarize_ozon_product_card(raw: Any, *, offer_id: str) -> dict[str, Any]:
    """解析 /v4/product/info/attributes 返回，只读汇总图片数量与包装尺寸/重量。"""
    target = offer_id.strip()
    empty = {
        "found": False,
        "offer_id": target,
        "product_id": None,
        "product_id_exact": None,
        "name": "",
        "images_count": 0,
        "primary_image": "",
        "dimensions": {"depth": 0, "width": 0, "height": 0},
        "dimensions_complete": False,
        "weight": 0,
        "weight_complete": False,
        "attributes_count": 0,
        "missing_on_card": ["card_not_found"],
    }
    rows: Any = raw
    if isinstance(raw, dict):
        result = raw.get("result")
        if isinstance(result, dict):
            rows = result.get("items", result.get("result"))
        elif isinstance(result, list):
            rows = result
        else:
            rows = raw.get("items")
    if not isinstance(rows, list):
        return {**empty, "missing_on_card": ["card_response_unknown"]}
    if not rows:
        return empty
    if len(rows) != 1:
        return {**empty, "missing_on_card": ["card_response_ambiguous"]}
    matched = rows[0]
    if not isinstance(matched, dict) or matched.get("offer_id") != target:
        return {**empty, "missing_on_card": ["card_offer_id_mismatch"]}

    primary = matched.get("primary_image")
    raw_images = matched.get("images")
    images = picture_urls((primary if isinstance(primary, list) else [primary]) + (
        raw_images if isinstance(raw_images, list) else []
    ))
    images_count = len(images)

    nested_dims = matched.get("dimensions") if isinstance(matched.get("dimensions"), dict) else {}
    depth = _non_negative_int(matched.get("depth") if matched.get("depth") is not None else nested_dims.get("depth"))
    width = _non_negative_int(matched.get("width") if matched.get("width") is not None else nested_dims.get("width"))
    height = _non_negative_int(matched.get("height") if matched.get("height") is not None else nested_dims.get("height"))
    weight = _non_negative_int(matched.get("weight"))

    dimensions_complete = depth > 0 and width > 0 and height > 0
    weight_complete = weight > 0
    missing_on_card: list[str] = []
    if images_count == 0:
        missing_on_card.append("images")
    if not dimensions_complete:
        missing_on_card.append("dimensions")
    if not weight_complete:
        missing_on_card.append("weight")

    product_id = record_product_id(matched)
    raw_attrs = matched.get("attributes")
    return {
        "found": True,
        "offer_id": str(matched.get("offer_id") or target),
        "product_id": int(product_id) if product_id else None,
        "product_id_exact": product_id,
        "name": str(matched.get("name") or "").strip(),
        "images_count": images_count,
        "primary_image": images[0] if images else "",
        "dimensions": {"depth": depth, "width": width, "height": height},
        "dimensions_complete": dimensions_complete,
        "weight": weight,
        "weight_complete": weight_complete,
        "attributes_count": len(raw_attrs) if isinstance(raw_attrs, list) else 0,
        "missing_on_card": missing_on_card,
    }


async def fetch_type_rows(
    client_id: str,
    api_key: str,
    base_url: str = "https://api-seller.ozon.ru",
    *,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """只读拉取并缓存 Ozon 类目树（1 小时），给运营查 category/type id 用。"""
    base = base_url.rstrip("/")
    now = time.time()
    if client is None:
        cached = _TREE_CACHE.get(base)
        if cached and cached.get("rows") is not None and now - float(cached.get("at", 0.0)) < 3600:
            return cached["rows"]
    owns = client is None
    http = client or httpx.AsyncClient(timeout=30)
    try:
        try:
            response = await http.post(
                f"{base}/v1/description-category/tree",
                headers=_ozon_headers(client_id, api_key),
                json={"language": "DEFAULT"},
            )
        except httpx.HTTPError as exc:
            raise ReleaseError("listing_ozon_categories_unavailable") from exc
        if response.status_code != 200:
            raise ReleaseError("listing_ozon_categories_unavailable")
        payload = _safe_json(response)
        rows = flatten_type_rows(payload.get("result"))
        if client is None:
            _TREE_CACHE[base] = {"rows": rows, "at": now}
        return rows
    finally:
        if owns:
            await http.aclose()


async def fetch_category_attributes(
    client_id: str,
    api_key: str,
    description_category_id: int,
    type_id: int,
    base_url: str = "https://api-seller.ozon.ru",
    *,
    required_only: bool = False,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """只读拉取 Ozon 类目属性定义（带 1 小时进程缓存）。"""
    base = base_url.rstrip("/")
    cache_key = (base, int(description_category_id), int(type_id))
    now = time.time()
    if client is None:
        cached = _ATTR_CACHE.get(cache_key)
        if cached and now - float(cached.get("at", 0.0)) < 3600:
            all_rows = cached["rows"]
            return [row for row in all_rows if row["is_required"]] if required_only else list(all_rows)
    owns = client is None
    http = client or httpx.AsyncClient(timeout=30)
    try:
        try:
            response = await http.post(
                f"{base}/v1/description-category/attribute",
                headers=_ozon_headers(client_id, api_key),
                json={
                    "description_category_id": int(description_category_id),
                    "type_id": int(type_id),
                    "language": "DEFAULT",
                },
            )
        except httpx.HTTPError as exc:
            raise ReleaseError("listing_ozon_attributes_unavailable") from exc
        if response.status_code != 200:
            raise ReleaseError("listing_ozon_attributes_unavailable")
        payload = _safe_json(response)
        all_rows = normalize_category_attributes(payload.get("result"), required_only=False)
        if client is None:
            _ATTR_CACHE[cache_key] = {"at": now, "rows": all_rows}
        return [row for row in all_rows if row["is_required"]] if required_only else all_rows
    finally:
        if owns:
            await http.aclose()


async def fetch_attribute_values(
    client_id: str,
    api_key: str,
    description_category_id: int,
    type_id: int,
    attribute_id: int,
    *,
    query: str = "",
    limit: int = 20,
    base_url: str = "https://api-seller.ozon.ru",
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """只读查询 Ozon 属性字典值；有关键词走 values/search，无关键词走 values。"""
    base = base_url.rstrip("/")
    needle = (query or "").strip()
    cap = max(1, min(limit, 50))
    owns = client is None
    http = client or httpx.AsyncClient(timeout=30)
    try:
        try:
            if needle:
                response = await http.post(
                    f"{base}/v1/description-category/attribute/values/search",
                    headers=_ozon_headers(client_id, api_key),
                    json={
                        "attribute_id": int(attribute_id),
                        "description_category_id": int(description_category_id),
                        "type_id": int(type_id),
                        "value": needle,
                        "limit": cap,
                    },
                )
            else:
                response = await http.post(
                    f"{base}/v1/description-category/attribute/values",
                    headers=_ozon_headers(client_id, api_key),
                    json={
                        "attribute_id": int(attribute_id),
                        "description_category_id": int(description_category_id),
                        "type_id": int(type_id),
                        "language": "DEFAULT",
                        "last_value_id": 0,
                        "limit": cap,
                    },
                )
        except httpx.HTTPError as exc:
            raise ReleaseError("listing_ozon_attributes_unavailable") from exc
        if response.status_code != 200:
            raise ReleaseError("listing_ozon_attributes_unavailable")
        payload = _safe_json(response)
        return normalize_attribute_values(payload.get("result"), query=needle, limit=cap)
    finally:
        if owns:
            await http.aclose()


async def fetch_ozon_product_card(
    client_id: str,
    api_key: str,
    offer_id: str,
    base_url: str = "https://api-seller.ozon.ru",
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """只读读取 Ozon Seller 商品卡属性，核对图片数量和尺寸重量。"""
    base = base_url.rstrip("/")
    owns = client is None
    http = client or httpx.AsyncClient(timeout=30)
    try:
        try:
            response = await http.post(
                f"{base}/v4/product/info/attributes",
                headers=_ozon_headers(client_id, api_key),
                json={
                    "filter": {"offer_id": [offer_id], "visibility": "ALL"},
                    "limit": 10,
                },
            )
        except httpx.HTTPError as exc:
            raise ReleaseError("listing_ozon_card_unavailable") from exc
        if response.status_code != 200:
            raise ReleaseError("listing_ozon_card_unavailable")
        payload = _safe_json(response)
        return summarize_ozon_product_card(payload, offer_id=offer_id)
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
