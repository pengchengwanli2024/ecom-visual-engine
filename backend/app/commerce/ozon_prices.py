"""Price-only Ozon Seller requests and independent base-price readback."""
from __future__ import annotations

import hashlib
import re
from decimal import Decimal
from typing import Any

import httpx

from app.commerce.listing_release import PublishResult, ReleaseError, STATUS_REJECTED, STATUS_UNKNOWN, utc_now
from app.commerce.ozon_readback import positive_identifier, seller_scope_sha256

PRICE_READ_PATH = "/v5/product/info/prices"
PRICE_WRITE_PATH = "/v1/product/import/prices"
_CENTS = Decimal("0.01")


def _money(value: Any) -> str:
    if not isinstance(value, (str, int, Decimal)) or isinstance(value, bool):
        raise ReleaseError("ozon_price_invalid")
    if re.fullmatch(r"[0-9]{1,12}(?:[.][0-9]{1,12})?", str(value)) is None:
        raise ReleaseError("ozon_price_invalid")
    amount = Decimal(value)
    if amount <= 0 or amount != amount.quantize(_CENTS):
        raise ReleaseError("ozon_price_invalid")
    return f"{amount:.2f}"


def _product_id(value: Any) -> str:
    identifier = positive_identifier(value)
    if identifier is None or int(identifier) > (1 << 63) - 1:
        raise ReleaseError("ozon_price_product_id_invalid")
    return identifier


def freeze_ozon_price(offer_id: str, product_id: str, price: str, currency: str) -> dict[str, Any]:
    """Keep the exact Seller request alongside the expected merchant offer ID."""
    if not isinstance(offer_id, str) or not offer_id or offer_id != offer_id.strip() or len(offer_id) > 120:
        raise ReleaseError("ozon_price_offer_id_invalid")
    if not isinstance(currency, str) or re.fullmatch(r"[A-Z]{3}", currency) is None:
        raise ReleaseError("ozon_price_currency_invalid")
    if not isinstance(price, str):
        raise ReleaseError("ozon_price_invalid")
    return {
        "offer_id": offer_id,
        "request": {"prices": [{
            "product_id": int(_product_id(product_id)),
            "price": _money(price),
            "currency_code": currency,
        }]},
    }


def _seller_row(document: Any, key: str, offer_id: str, product_id: str) -> dict[str, Any] | None:
    rows = document.get(key) if isinstance(document, dict) else None
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        return None
    row = rows[0]
    if row.get("offer_id") == offer_id and positive_identifier(row.get("product_id")) == product_id:
        return row
    return None


class OzonPricePublisher:
    def __init__(
        self, client_id: str, api_key: str, base_url: str, currency: str, *,
        client: httpx.AsyncClient | None = None, timeout_seconds: float = 10,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.currency = currency
        self.timeout_seconds = timeout_seconds
        self.seller_scope = seller_scope_sha256(client_id, self.base_url)
        self._headers = {"Client-Id": client_id, "Api-Key": api_key}
        self._client = client

    async def _post(self, path: str, body: dict[str, Any]) -> httpx.Response:
        if self._client is not None:
            return await self._client.post(self.base_url + path, json=body, headers=self._headers, follow_redirects=False)
        async with httpx.AsyncClient(timeout=self.timeout_seconds, follow_redirects=False) as client:
            return await client.post(self.base_url + path, json=body, headers=self._headers)

    async def read_price(self, offer_id: str, product_id: str) -> dict[str, str]:
        identifier = _product_id(product_id)
        try:
            response = await self._post(PRICE_READ_PATH, {
                "cursor": "", "limit": 2, "filter": {"product_id": [identifier], "visibility": "ALL"},
            })
            response.raise_for_status()
            document = response.json(parse_float=Decimal)
        except (httpx.HTTPError, ValueError) as exc:
            raise ReleaseError("ozon_price_read_unavailable") from exc
        row = _seller_row(document, "items", offer_id, identifier)
        prices = row.get("price") if row else None
        if not isinstance(prices, dict) or prices.get("currency_code") != self.currency or document.get("cursor", ""):
            raise ReleaseError("ozon_price_read_mismatch")
        return {
            "offer_id": offer_id,
            "product_id": identifier,
            "price": _money(prices.get("price")),
            "currency_code": self.currency,
            "source_sha256": hashlib.sha256(response.content).hexdigest(),
            "observed_at": utc_now().isoformat(),
            "seller_scope_sha256": self.seller_scope,
        }

    async def publish(self, payload: dict[str, Any], *, idempotency_key: str) -> PublishResult:
        # Seller has no idempotency guarantee for this method. The caller's ledger
        # must persist the dispatch intent before invoking the publisher once.
        try:
            price = payload["request"]["prices"][0]
            identifier = _product_id(price["product_id"])
            approved = freeze_ozon_price(payload["offer_id"], identifier, price["price"], self.currency)
        except (IndexError, KeyError, TypeError, ReleaseError) as exc:
            raise ReleaseError("ozon_price_payload_invalid") from exc
        if payload != approved:
            raise ReleaseError("ozon_price_payload_invalid")
        outcome = {"outcome": "ozon_price_outcome_unknown", "automatic_retry": False}
        try:
            response = await self._post(PRICE_WRITE_PATH, payload["request"])
            response.raise_for_status()
            document = response.json()
        except (httpx.HTTPError, ValueError):
            return PublishResult(STATUS_UNKNOWN, "", outcome)
        outcome["source_sha256"] = hashlib.sha256(response.content).hexdigest()
        row = _seller_row(document, "result", payload["offer_id"], identifier)
        errors = row.get("errors") if row else None
        if row and row.get("updated") is True and errors == []:
            outcome["outcome"] = "ozon_price_receipt_accepted"
        elif row and row.get("updated") is False and isinstance(errors, list) and errors:
            codes = [
                {"code": error["code"]}
                for error in errors
                if isinstance(error, dict) and isinstance(error.get("code"), str)
                and re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", error["code"])
            ]
            if len(codes) == len(errors):
                return PublishResult(STATUS_REJECTED, "", {**outcome, "outcome": "ozon_price_rejected", "errors": codes})
        return PublishResult(STATUS_UNKNOWN, "", outcome)
