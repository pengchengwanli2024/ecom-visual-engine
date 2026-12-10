"""Ozon FBS package selection, dispatch, and independent observation."""
from __future__ import annotations

import asyncio
import hashlib
import re
from collections import Counter
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field

from app.commerce.listing_release import PublishResult, ReleaseError, STATUS_UNKNOWN, utc_now
from app.commerce.ozon_readback import positive_identifier, seller_scope_sha256

FBS_GET = "/v3/posting/fbs/get"
FBS_GET_BY_BARCODE = "/v2/posting/fbs/get-by-barcode"
FBS_RESTRICTIONS = "/v1/posting/fbs/restrictions"
FBS_SHIP = "/v4/posting/fbs/ship"
FBS_LABEL_CREATE = "/v3/posting/fbs/package-label/create"
FBS_LABEL_GET = "/v2/posting/fbs/package-label/get"
FBS_LABEL_TYPES = {"big_label", "small_label"}
FBS_ACT_POSTINGS = "/v2/posting/fbs/act/get-postings"
FBS_ACT_STATUS = "/v2/posting/fbs/act/check-status"
ACT_ID_PATTERN = r"^[1-9][0-9]{0,18}$"
MAX_PACKAGES = 100
PACKED_STATUSES = {"awaiting_deliver", "acceptance_in_progress", "delivering", "delivered"}
POSTING_PATTERN = r"^[0-9]{1,30}-[0-9]{1,18}-[0-9]{1,12}$"
SCANIT_PATTERN = r"(?i)ii[0-9]+(?: [0-9]+)*"
LABEL_BARCODE_PATTERN = r"[A-Za-z0-9._-]{1,80}"


class FbsPackageItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sku: str = Field(pattern=r"^[1-9][0-9]{0,18}$", strict=True)
    quantity: int = Field(gt=0, le=2_147_483_647, strict=True)


class FbsPackage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    products: list[FbsPackageItem] = Field(min_length=1, max_length=500)
    length_mm: int = Field(gt=0, strict=True)
    width_mm: int = Field(gt=0, strict=True)
    height_mm: int = Field(gt=0, strict=True)
    weight_g: int = Field(gt=0, strict=True)


def _posting(value: Any) -> str:
    if not isinstance(value, str) or not re.fullmatch(POSTING_PATTERN, value):
        raise ReleaseError("ozon_fbs_posting_invalid")
    return value


def _label_code(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    value = value.strip()
    if len(value) > 100:
        return None
    if re.fullmatch(SCANIT_PATTERN, value):
        value = "ii" + value[2:].replace(" ", "")
    return value if re.fullmatch(LABEL_BARCODE_PATTERN, value) else None


def _id(value: Any) -> str:
    identifier = positive_identifier(value)
    if identifier is None or int(identifier) > (1 << 63) - 1:
        raise ReleaseError("ozon_fbs_posting_mismatch")
    return identifier


def _quantity(value: Any) -> int:
    if type(value) is not int or not 0 < value <= 2_147_483_647:
        raise ReleaseError("ozon_fbs_posting_mismatch")
    return value


def _posting_numbers(value: Any) -> list[str]:
    if not isinstance(value, list) or len(value) > MAX_PACKAGES:
        raise ReleaseError("ozon_fbs_posting_mismatch")
    numbers = [_posting(number) for number in value]
    if len(set(numbers)) != len(numbers):
        raise ReleaseError("ozon_fbs_posting_mismatch")
    return sorted(numbers)


def _post_rows(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or not raw or len(raw) > 500 or not all(isinstance(row, dict) for row in raw):
        raise ReleaseError("ozon_fbs_posting_mismatch")
    rows = [{
        "sku": _id(item.get("sku")),
        "quantity": _quantity(item.get("quantity")),
        "offer_id": str(item.get("offer_id") or "")[:160],
        "name": str(item.get("name") or "")[:240],
    } for item in raw]
    if len({row["sku"] for row in rows}) != len(rows):
        raise ReleaseError("ozon_fbs_posting_mismatch")
    return sorted(rows, key=lambda item: item["sku"])


def _special_requirements(row: dict[str, Any]) -> bool:
    requirements = row.get("requirements")
    optional = row.get("optional") or {}
    products = row.get("products")
    return (
        not isinstance(requirements, dict)
        or any(requirements.values())
        or not isinstance(optional, dict)
        or bool(optional.get("products_with_possible_mandatory_mark"))
        or any(
            item.get("is_weight_needed") not in (False, None) or item.get("mandatory_mark")
            for item in products
        )
    )


def _limit(data: dict, field: str, *, multiplier: int = 1, zero: bool = False) -> str:
    try:
        raw = data[field]
        if not isinstance(raw, (int, str, Decimal)) or isinstance(raw, bool) or len(str(raw)) > 30:
            raise ValueError
        value = Decimal(raw) * multiplier
        if not value.is_finite() or value < (0 if zero else Decimal("0.000001")) or value >= 10**15:
            raise ValueError
    except (KeyError, InvalidOperation, ValueError) as exc:
        raise ReleaseError("ozon_fbs_limits_unavailable") from exc
    return format(value.normalize(), "f")


def packaging_signature(snapshot: dict[str, Any]) -> dict[str, Any]:
    fields = (
        "posting_number", "order_id", "status", "substatus", "warehouse_id",
        "delivery_method_id", "shipment_date", "related_postings", "limits", "seller_scope_sha256",
    )
    return {
        **{key: snapshot[key] for key in fields},
        "products": [{key: row[key] for key in ("sku", "offer_id", "quantity")} for row in snapshot["products"]],
    }


def fbs_wire(posting_number: str, packages: list[FbsPackage]) -> dict[str, Any]:
    if not packages or len(packages) > MAX_PACKAGES:
        raise ReleaseError("ozon_fbs_package_invalid")
    wire = []
    for package in packages:
        if len({item.sku for item in package.products}) != len(package.products):
            raise ReleaseError("ozon_fbs_package_invalid")
        wire.append({"products": [
            {"product_id": int(_id(item.sku)), "quantity": item.quantity}
            for item in sorted(package.products, key=lambda item: item.sku)
        ]})
    return {"request": {"posting_number": _posting(posting_number), "packages": wire}}


def freeze_fbs_packages(snapshot: dict[str, Any], packages: list[FbsPackage]) -> dict[str, Any]:
    frozen = fbs_wire(snapshot["posting_number"], packages)
    limits = snapshot["limits"]
    totals: Counter[str] = Counter()
    for package in packages:
        dimensions_match = all(getattr(package, axis) <= Decimal(limits[axis]) for axis in (
            "length_mm", "width_mm", "height_mm",
        ))
        if not dimensions_match or not Decimal(limits["min_weight_g"]) <= package.weight_g <= Decimal(limits["max_weight_g"]):
            raise ReleaseError("ozon_fbs_limits_exceeded")
        totals.update({item.sku: item.quantity for item in package.products})
    if totals != Counter({row["sku"]: row["quantity"] for row in snapshot["products"]}):
        raise ReleaseError("ozon_fbs_quantities_mismatch")
    return frozen


class OzonFbsPublisher:
    def __init__(
        self, client_id: str, api_key: str, base_url: str, *,
        client: httpx.AsyncClient | None = None, timeout_seconds: float = 10,
    ):
        self.base_url = base_url.rstrip("/")
        self.timeout_seconds = timeout_seconds
        self.seller_scope = seller_scope_sha256(client_id, self.base_url)
        self._headers = {"Client-Id": client_id, "Api-Key": api_key}
        self._client = client

    async def _post(self, path: str, body: dict[str, Any]) -> httpx.Response:
        if self._client is not None:
            return await self._client.post(self.base_url + path, json=body, headers=self._headers, follow_redirects=False)
        async with httpx.AsyncClient(timeout=self.timeout_seconds, follow_redirects=False) as client:
            return await client.post(self.base_url + path, json=body, headers=self._headers)

    async def _read_result(self, path: str, body: dict[str, Any]) -> tuple[Any, str]:
        try:
            response = await self._post(path, body)
            response.raise_for_status()
            data = response.json(parse_float=Decimal)
        except (httpx.HTTPError, ValueError) as exc:
            raise ReleaseError("ozon_fbs_read_unavailable") from exc
        return data.get("result") if isinstance(data, dict) else None, hashlib.sha256(response.content).hexdigest()

    async def _read(self, path: str, body: dict[str, Any]) -> tuple[dict[str, Any], str]:
        result, source = await self._read_result(path, body)
        if not isinstance(result, dict) or result.get("posting_number") != body["posting_number"]:
            raise ReleaseError("ozon_fbs_posting_mismatch")
        return result, source

    async def read_handover(self, act_id: str, confirmed: set[str]) -> dict[str, Any]:
        if not re.fullmatch(ACT_ID_PATTERN, act_id) or int(act_id) > (1 << 63) - 1:
            raise ReleaseError("ozon_fbs_act_id_invalid")
        if not confirmed:
            raise ReleaseError("ozon_fbs_readback_required")
        body = {"id": int(act_id)}
        rows, rows_sha = await self._read_result(FBS_ACT_POSTINGS, body)
        numbers = set()
        if not isinstance(rows, list):
            raise ReleaseError("ozon_fbs_handover_mismatch")
        for row in rows:
            if not isinstance(row, dict) or positive_identifier(row.get("id")) != act_id:
                raise ReleaseError("ozon_fbs_handover_mismatch")
            number = row.get("posting_number")
            if not isinstance(number, str) or not re.fullmatch(POSTING_PATTERN, number) or number in numbers:
                raise ReleaseError("ozon_fbs_handover_mismatch")
            numbers.add(number)
        included = confirmed & numbers
        if not included:
            raise ReleaseError("ozon_fbs_handover_mismatch")

        status, status_sha = await self._read_result(FBS_ACT_STATUS, body)
        if not isinstance(status, dict) or not isinstance(status.get("status"), str):
            raise ReleaseError("ozon_fbs_handover_mismatch")
        for field in ("added_to_act", "removed_from_act"):
            values = status.get(field, [])
            if not isinstance(values, list) or any(not isinstance(number, str) for number in values):
                raise ReleaseError("ozon_fbs_handover_mismatch")
        if status.get("added_to_act"):
            included.intersection_update(status["added_to_act"])
        included.difference_update(status.get("removed_from_act", []))
        document_status = status["status"]
        if document_status not in {"ready", "in_process", "error", "cancelled"}:
            document_status = "unknown"
        return {
            "act_id": act_id, "document_status": document_status, "included_postings": sorted(included),
            "missing_postings": sorted(confirmed - included),
            "source_sha256": {"document_status": status_sha, "document_postings": rows_sha},
        }

    async def read_posting(self, posting_number: str) -> dict[str, Any]:
        posting = _posting(posting_number)
        row, source = await self._read(FBS_GET, {
            "posting_number": posting, "with": {"related_postings": True},
        })
        related = row.get("related_postings") or {}
        status, substatus = row.get("status"), row.get("substatus")
        if not isinstance(related, dict) or not isinstance(status, str) or (substatus is not None and not isinstance(substatus, str)):
            raise ReleaseError("ozon_fbs_posting_mismatch")
        products = _post_rows(row.get("products"))
        delivery = row.get("delivery_method") or {}
        return {
            "posting_number": posting, "order_id": _id(row.get("order_id")),
            "status": status, "substatus": substatus or "",
            "products": products,
            "standard_fbs": row.get("tpl_integration_type") == "ozon" and row.get("is_express") in (False, None),
            "special_requirements": _special_requirements(row),
            "related_postings": _posting_numbers(related.get("related_posting_numbers") or []),
            "warehouse_id": positive_identifier(delivery.get("warehouse_id")) if isinstance(delivery, dict) else None,
            "delivery_method_id": positive_identifier(delivery.get("id")) if isinstance(delivery, dict) else None,
            "shipment_date": str(row.get("shipment_date") or "")[:48],
            "source_sha256": source, "observed_at": utc_now().isoformat(), "seller_scope_sha256": self.seller_scope,
        }

    async def read_package_label(self, barcode: str, confirmed: dict[str, dict[str, Any]]) -> dict[str, Any]:
        if not confirmed:
            raise ReleaseError("ozon_fbs_readback_required")
        code = _label_code(barcode)
        if not code:
            raise ReleaseError("ozon_fbs_scan_invalid")
        try:
            response = await self._post(FBS_GET_BY_BARCODE, {"barcode": code})
            response.raise_for_status()
            lookup = response.json()
        except httpx.HTTPStatusError as exc:
            error = "ozon_fbs_scan_not_found" if exc.response.status_code == 404 else "ozon_fbs_read_unavailable"
            raise ReleaseError(error) from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise ReleaseError("ozon_fbs_read_unavailable") from exc
        found = lookup.get("result") if isinstance(lookup, dict) else None
        number = found.get("posting_number") if isinstance(found, dict) else None
        if not isinstance(number, str) or not re.fullmatch(POSTING_PATTERN, number):
            raise ReleaseError("ozon_fbs_scan_mismatch")
        expected = confirmed.get(number)
        if expected is None:
            raise ReleaseError("ozon_fbs_scan_outside_release")
        order_id = positive_identifier(expected.get("order_id"))
        if not order_id or positive_identifier(found.get("order_id")) != order_id:
            raise ReleaseError("ozon_fbs_scan_mismatch")

        row, source = await self._read(FBS_GET, {"posting_number": number, "with": {"barcodes": True}})
        barcodes = row.get("barcodes")
        current_labels = [row.get("scanit")]
        if isinstance(barcodes, dict):
            current_labels.extend(barcodes.get(name) for name in ("upper_barcode", "lower_barcode", "scanit"))
        if code not in {_label_code(value) for value in current_labels}:
            raise ReleaseError("ozon_fbs_scan_not_package_label")
        status = row.get("status")
        if not isinstance(status, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,39}", status):
            raise ReleaseError("ozon_fbs_scan_mismatch")
        current_products = _post_rows(row.get("products"))
        if (
            positive_identifier(row.get("order_id")) != order_id
            or _product_signature(current_products) != _product_signature(expected["products"])
            or {item["sku"]: item["offer_id"] for item in current_products}
            != {item["sku"]: item["offer_id"] for item in expected["products"]}
        ):
            raise ReleaseError("ozon_fbs_scan_mismatch")
        return {"posting_number": number, "posting_status": status,
                "source_sha256": {"barcode_lookup": hashlib.sha256(response.content).hexdigest(), "posting": source}}

    async def read_packaging(self, posting_number: str) -> dict[str, Any]:
        current = await self.read_posting(posting_number)
        if current["status"] != "awaiting_packaging":
            raise ReleaseError("ozon_fbs_not_awaiting_packaging")
        if (
            not current["standard_fbs"] or current["special_requirements"]
            or not current["warehouse_id"] or not current["delivery_method_id"]
            or current["substatus"] == "posting_awaiting_passport_data"
        ):
            raise ReleaseError("ozon_fbs_posting_unsupported")
        restrictions, digest = await self._read(FBS_RESTRICTIONS, {"posting_number": current["posting_number"]})
        limits = {
            **{f"{axis}_mm": _limit(restrictions, axis, multiplier=10) for axis in ("length", "width", "height")},
            "min_weight_g": _limit(restrictions, "min_posting_weight", zero=True),
            "max_weight_g": _limit(restrictions, "max_posting_weight"),
        }
        if Decimal(limits["min_weight_g"]) > Decimal(limits["max_weight_g"]):
            raise ReleaseError("ozon_fbs_limits_unavailable")
        for kind in ("min", "max"):
            key = f"{kind}_posting_price"
            if restrictions.get(key) is not None:
                limits[f"{kind}_posting_price_rub"] = _limit(restrictions, key, zero=True)
        return {**current, "limits": limits, "restrictions_sha256": digest}

    async def publish(self, payload: dict[str, Any], *, idempotency_key: str) -> PublishResult:
        body = payload["request"]
        outcome: dict[str, Any] = {"outcome": "ozon_fbs_outcome_unknown", "automatic_retry": False}
        try:
            response = await self._post(FBS_SHIP, body)
            response.raise_for_status()
            result = response.json()
        except (httpx.HTTPError, ValueError):
            return PublishResult(STATUS_UNKNOWN, "", outcome)
        outcome["source_sha256"] = hashlib.sha256(response.content).hexdigest()
        try:
            numbers = _posting_numbers(result.get("result") if isinstance(result, dict) else None)
        except ReleaseError:
            return PublishResult(STATUS_UNKNOWN, "", outcome)
        if len(numbers) == len(body["packages"]):
            outcome.update(outcome="ozon_fbs_receipt_accepted", receipt_postings=numbers)
        return PublishResult(STATUS_UNKNOWN, "", outcome)

    async def create_label_tasks(self, posting_numbers: list[str]) -> dict[str, str]:
        numbers = _posting_numbers(posting_numbers)
        if not 1 <= len(numbers) <= 20:
            raise ReleaseError("ozon_fbs_labels_batch")
        try:
            response = await self._post(FBS_LABEL_CREATE, {"posting_numbers": numbers})
            if response.status_code in {400, 401, 403, 404, 422, 429}:
                raise ReleaseError("ozon_fbs_labels_create_rejected")
            response.raise_for_status()
            data = response.json()
        except ReleaseError:
            raise
        except (httpx.HTTPError, ValueError) as exc:
            raise ReleaseError("ozon_fbs_labels_create_unknown") from exc
        rows = data.get("tasks") if isinstance(data, dict) else None
        tasks: dict[str, str] = {}
        if isinstance(rows, list):
            for row in rows:
                if not isinstance(row, dict):
                    break
                kind = row.get("task_type")
                task_id = positive_identifier(row.get("task_id"))
                if not isinstance(kind, str) or kind not in FBS_LABEL_TYPES or kind in tasks:
                    break
                if task_id is None or int(task_id) >= 1 << 63 or task_id in tasks.values():
                    break
                tasks[kind] = task_id
            else:
                if tasks:
                    return tasks
        raise ReleaseError("ozon_fbs_labels_create_unknown")

    async def read_label_task(self, task_id: str) -> dict[str, Any]:
        try:
            response = await self._post(FBS_LABEL_GET, {"task_id": int(task_id)})
            response.raise_for_status()
            data = response.json()
            if not isinstance(data, dict) or not isinstance(data.get("status"), dict):
                raise ValueError
            return data
        except (httpx.HTTPError, ValueError) as exc:
            raise ReleaseError("ozon_fbs_labels_unavailable") from exc


def _product_signature(items: list[dict[str, Any]], key: str = "sku") -> tuple[tuple[str, int], ...]:
    return tuple(sorted((str(row[key]), row["quantity"]) for row in items))


async def observe_fbs_packages(
    seller: OzonFbsPublisher, payload: dict[str, Any], baseline: dict[str, Any], receipt: list[str],
) -> dict[str, Any]:
    body = payload["request"]
    root = body["posting_number"]
    known_siblings = set(baseline["related_postings"]) - {root}
    if receipt:
        if known_siblings.intersection(receipt):
            return {"status": "MISMATCH", "postings": []}
        numbers = receipt
        postings = []
    else:
        original = await seller.read_posting(root)
        numbers = sorted(set(original["related_postings"]) - known_siblings - {root})
        postings = [original]
    expected = Counter(_product_signature(box["products"], "product_id") for box in body["packages"])
    if len(postings) + len(numbers) > len(body["packages"]):
        return {"status": "MISMATCH", "postings": postings}
    # The provider is called only for bounded, provider-returned IDs. Limit fan-out per readback.
    for offset in range(0, len(numbers), 5):
        postings.extend(await asyncio.gather(*(seller.read_posting(number) for number in numbers[offset:offset + 5])))
    if any(item["order_id"] != baseline["order_id"] or not item["standard_fbs"] for item in postings):
        return {"status": "MISMATCH", "postings": postings}
    original_products = baseline.get("products") or []
    offers = {row["sku"]: row["offer_id"] for row in original_products}
    if offers and any(
        offers.get(row["sku"]) != row["offer_id"] for item in postings for row in item["products"]
    ):
        return {"status": "MISMATCH", "postings": postings}
    if (
        len(postings) == 1 and postings[0]["posting_number"] == root
        and postings[0]["status"] == "awaiting_packaging" and postings[0]["substatus"] == "ship_failed"
        and baseline.get("substatus") != "ship_failed"
        and not (set(postings[0]["related_postings"]) - known_siblings - {root})
        and original_products and _product_signature(postings[0]["products"]) == _product_signature(original_products)
    ):
        return {"status": "FAILED", "postings": postings}
    if (
        len(postings) < len(body["packages"])
        or any(item["status"] == "awaiting_packaging" for item in postings)
    ):
        return {"status": "PENDING", "postings": postings}
    actual = Counter(_product_signature(item["products"]) for item in postings)
    matches = actual == expected and all(
        item["status"] in PACKED_STATUSES and item["substatus"] != "ship_failed" for item in postings
    )
    return {"status": "MATCHED" if matches else "MISMATCH", "postings": postings}
