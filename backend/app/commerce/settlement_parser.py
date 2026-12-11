"""Multi-platform offline settlement parser, PII sanitizer, Ozon 2026 accruals & price-floor guard.

Adapted from phone-lab/commerce/{marketplace_adapters,settlement_reconciliation,ozon_finance_guard}.py.
Supports Amazon, TikTok Shop, Ozon (incl. 2026 /v1/finance/accrual/*), MercadoLibre, and Independent Store.

Invariants:
- Neutralizes CSV formula injection (`=`, `+`, `-`, `@`) on text fields without corrupting negative Decimals.
- Strips buyer/seller PII (strict non-PII allowlist).
- Exact Decimal arithmetic everywhere; never silently converts across currencies.
- Strictly offline / read-only analysis (`external_execution_allowed=False`).
"""
from __future__ import annotations

import csv
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import hashlib
import io
import json
import re
from typing import Any

from app.commerce.platform_adapters import FIVE_PLATFORMS, normalize_platform

MAX_EXPORT_BYTES = 5 * 1024 * 1024
MAX_EXPORT_ROWS = 50_000
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")
_AMOUNT_RE = re.compile(r"^-?[0-9]+(?:\.[0-9]{1,8})?$")
_FORMULA_PREFIXES = ("=", "+", "-", "@")

SETTLEMENT_CATEGORIES = frozenset({
    "sale",
    "discount",
    "commission",
    "fulfillment",
    "refund",
    "return",
    "advertising",
    "purchase",
    "inbound_shipping",
    "payout",
    "platform_accrual",
    "adjustment",
})

PLATFORM_NET_CATEGORIES = frozenset({
    "sale",
    "discount",
    "commission",
    "fulfillment",
    "refund",
    "return",
    "advertising",
    "adjustment",
})

REQUIRED_CONTRIBUTION_CATEGORIES = frozenset({
    "sale",
    "commission",
    "fulfillment",
})

ACCRUAL_CATEGORY_MAP = (
    (("return", "reverse", "cancel"), "return"),
    (("refund", "compensation"), "refund"),
    (("marketing", "advert", "promo", "promotion", "cpc", "cpo", "media", "affiliate"), "advertising"),
    (("delivery", "logistics", "fulfillment", "dropoff", "pickup", "crossdock", "storage", "warehouse", "last_mile", "shipment", "fba", "fbt", "shipping"), "fulfillment"),
    (("commission", "referral", "agent", "fee", "acquiring", "service", "marketplace_fee", "payment_fee"), "commission"),
    (("discount", "coupon", "voucher"), "discount"),
    (("payout", "settlement", "transfer", "disbursement"), "payout"),
    (("purchase", "cogs", "cost_of_goods"), "purchase"),
    (("inbound", "freight", "duty", "customs"), "inbound_shipping"),
    (("delivered", "sale", "revenue", "order", "posting", "principal", "gross"), "sale"),
)

# Header aliases across Amazon TSV/CSV, TikTok CSV, MercadoLibre CSV, Ozon 2026 Accrual CSV, Shopify payouts
_HEADER_ALIASES: dict[str, tuple[str, ...]] = {
    "entry_id": ("entry_id", "transaction_id", "accrual_id", "operation_id", "id", "settlement_id", "reference_id"),
    "order_id": ("order_id", "amazon_order_id", "order-id", "posting_number", "pack_id", "order_number", "order"),
    "sku": ("sku", "offer_id", "seller_sku", "seller-sku", "item_sku", "product_sku"),
    "category": ("category", "amount-description", "amount_type", "transaction-type", "operation_type", "type", "fee_type", "accrual_type"),
    "amount": ("amount", "total", "net_amount", "accruals_for_sale", "price", "value"),
    "currency": ("currency", "currency_code", "currency-code"),
    "occurred_at": ("occurred_at", "posted-date", "posted_date", "accrual_date", "operation_date", "date", "created_at"),
    "document_ref": ("document_ref", "settlement-id", "statement_id", "payout_id"),
}


def sanitize_text(value: Any, *, max_len: int = 200) -> str:
    raw = _CONTROL_RE.sub("", str(value or "")).strip()[:max_len]
    if raw and raw[0] in _FORMULA_PREFIXES:
        raw = "'" + raw
    return raw


def _parse_decimal(value: Any) -> Decimal | None:
    if type(value) is bool or value is None:
        return None
    cleaned = str(value).strip().replace(",", "")
    if not cleaned or not _AMOUNT_RE.fullmatch(cleaned):
        return None
    try:
        dec = Decimal(cleaned)
    except InvalidOperation:
        return None
    if not dec.is_finite() or abs(dec) > Decimal("1000000000000"):
        return None
    return dec


def classify_accrual_category(operation_type: Any) -> str:
    raw = str(operation_type or "").strip().lower()
    if raw in SETTLEMENT_CATEGORIES:
        return raw
    if not raw:
        return "adjustment"
    for tokens, category in ACCRUAL_CATEGORY_MAP:
        if any(token in raw for token in tokens):
            return category
    return "adjustment"


def project_ozon_accruals_to_lines(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Project Ozon 2026 /v1/finance/accrual/* rows into canonical non-PII settlement lines."""
    projected: list[dict[str, Any]] = []
    for idx, row in enumerate(records):
        if not isinstance(row, dict):
            continue
        accrual_id = sanitize_text(row.get("accrual_id") or row.get("operation_id") or row.get("id") or f"row-{idx}", max_len=128)
        posting = sanitize_text(row.get("posting_number") or (row.get("posting") or {}).get("posting_number") or "", max_len=128)
        op_type = sanitize_text(row.get("operation_type") or row.get("type") or row.get("accrual_type") or "", max_len=128)
        occurred = sanitize_text(row.get("accrual_date") or row.get("operation_date") or row.get("date") or "", max_len=64)
        currency = str(row.get("currency_code") or row.get("currency") or "").strip().upper()
        if not _CURRENCY_RE.fullmatch(currency):
            currency = ""
        sku = sanitize_text(row.get("offer_id") or row.get("sku") or "", max_len=128)
        amount = _parse_decimal(row.get("amount") if row.get("amount") is not None else row.get("accruals_for_sale"))
        if amount is not None:
            projected.append({
                "entry_id": f"ozon-accrual:{accrual_id}",
                "order_id": posting,
                "sku": sku,
                "category": classify_accrual_category(op_type),
                "amount": format(amount, "f"),
                "currency": currency,
                "occurred_at": occurred,
                "document_ref": accrual_id,
                "raw_type": op_type,
                "source": "ozon_finance_accrual_2026",
            })
        for svc_idx, svc in enumerate(row.get("services") or []):
            if not isinstance(svc, dict):
                continue
            svc_amt = _parse_decimal(svc.get("price") if svc.get("price") is not None else svc.get("amount"))
            if svc_amt is None:
                continue
            svc_name = sanitize_text(svc.get("name") or svc.get("type") or "service", max_len=128)
            projected.append({
                "entry_id": f"ozon-accrual:{accrual_id}:svc:{svc_idx}",
                "order_id": posting,
                "sku": sku,
                "category": classify_accrual_category(svc_name),
                "amount": format(svc_amt, "f"),
                "currency": currency,
                "occurred_at": occurred,
                "document_ref": accrual_id,
                "raw_type": svc_name,
                "source": "ozon_finance_accrual_2026",
            })
    return projected


def _resolve_header_map(headers: list[str]) -> dict[str, int]:
    norm_map: dict[str, int] = {}
    for i, raw in enumerate(headers):
        key = str(raw or "").strip().lower().replace(" ", "_")
        if key and key not in norm_map:
            norm_map[key] = i
    resolved: dict[str, int] = {}
    for canonical_field, aliases in _HEADER_ALIASES.items():
        for alias in aliases:
            if alias in norm_map:
                resolved[canonical_field] = norm_map[alias]
                break
    return resolved


def parse_settlement_payload(
    platform: str,
    raw_text: str,
    *,
    fmt: str = "auto",
    default_currency: str | None = None,
    store_ref: str = "default-store",
) -> dict[str, Any]:
    """Parse offline CSV/TSV/JSON settlement statements into PII-free reconciled summary."""
    norm_platform = normalize_platform(platform)
    if norm_platform not in FIVE_PLATFORMS:
        raise ValueError("settlement_unsupported_platform")
    if type(raw_text) is not str or not raw_text.strip():
        raise ValueError("settlement_empty_payload")
    raw_bytes = raw_text.encode("utf-8")
    if len(raw_bytes) > MAX_EXPORT_BYTES:
        raise ValueError("settlement_payload_too_large")

    payload_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    fallback_ccy = str(default_currency or "").strip().upper()
    if fallback_ccy and not _CURRENCY_RE.fullmatch(fallback_ccy):
        raise ValueError("settlement_invalid_default_currency")

    stripped = raw_text.lstrip()
    detected_fmt = fmt.strip().lower()
    if detected_fmt == "auto":
        if stripped.startswith(("[", "{")):
            detected_fmt = "json"
        elif "\t" in stripped.splitlines()[0]:
            detected_fmt = "tsv"
        else:
            detected_fmt = "csv"

    lines: list[dict[str, Any]] = []
    skipped_rows = 0

    if detected_fmt == "json":
        try:
            parsed = json.loads(raw_text)
        except json.JSONDecodeError as exc:
            raise ValueError("settlement_invalid_json") from exc
        if isinstance(parsed, dict):
            rows = parsed.get("result") or parsed.get("operations") or parsed.get("items") or parsed.get("rows") or [parsed]
        elif isinstance(parsed, list):
            rows = parsed
        else:
            raise ValueError("settlement_invalid_json")
        if len(rows) > MAX_EXPORT_ROWS:
            raise ValueError("settlement_row_limit_exceeded")
        if norm_platform == "ozon" and any(isinstance(r, dict) and ("accrual_id" in r or "accruals_for_sale" in r or "services" in r) for r in rows):
            lines = project_ozon_accruals_to_lines(rows)
        else:
            for idx, r in enumerate(rows):
                if not isinstance(r, dict):
                    skipped_rows += 1
                    continue
                amt = _parse_decimal(r.get("amount") if r.get("amount") is not None else r.get("total"))
                if amt is None:
                    skipped_rows += 1
                    continue
                ccy = str(r.get("currency") or r.get("currency_code") or fallback_ccy).strip().upper()
                if not _CURRENCY_RE.fullmatch(ccy):
                    skipped_rows += 1
                    continue
                raw_cat = r.get("category") or r.get("operation_type") or r.get("type") or ""
                lines.append({
                    "entry_id": sanitize_text(r.get("entry_id") or r.get("id") or f"row-{idx + 1}", max_len=128),
                    "order_id": sanitize_text(r.get("order_id") or r.get("posting_number") or "", max_len=128),
                    "sku": sanitize_text(r.get("sku") or r.get("offer_id") or "", max_len=128),
                    "category": classify_accrual_category(raw_cat),
                    "amount": format(amt, "f"),
                    "currency": ccy,
                    "occurred_at": sanitize_text(r.get("occurred_at") or r.get("date") or "", max_len=64),
                    "document_ref": sanitize_text(r.get("document_ref") or "", max_len=128),
                    "raw_type": sanitize_text(raw_cat, max_len=128),
                })
    elif detected_fmt in ("csv", "tsv"):
        delimiter = "\t" if detected_fmt == "tsv" else ","
        reader = csv.reader(io.StringIO(raw_text), delimiter=delimiter)
        try:
            headers = next(reader)
        except StopIteration as exc:
            raise ValueError("settlement_empty_payload") from exc
        hmap = _resolve_header_map(headers)
        if "amount" not in hmap:
            raise ValueError("settlement_missing_amount_column")
        for idx, row in enumerate(reader):
            if idx >= MAX_EXPORT_ROWS:
                raise ValueError("settlement_row_limit_exceeded")
            if not any(cell.strip() for cell in row):
                continue
            def _cell(key: str) -> str:
                pos = hmap.get(key)
                return row[pos].strip() if pos is not None and pos < len(row) else ""

            amt = _parse_decimal(_cell("amount"))
            ccy = (_cell("currency") or fallback_ccy).upper()
            if amt is None or not _CURRENCY_RE.fullmatch(ccy):
                skipped_rows += 1
                continue
            raw_cat = _cell("category")
            lines.append({
                "entry_id": sanitize_text(_cell("entry_id") or f"row-{idx + 1}", max_len=128),
                "order_id": sanitize_text(_cell("order_id"), max_len=128),
                "sku": sanitize_text(_cell("sku"), max_len=128),
                "category": classify_accrual_category(raw_cat),
                "amount": format(amt, "f"),
                "currency": ccy,
                "occurred_at": sanitize_text(_cell("occurred_at"), max_len=64),
                "document_ref": sanitize_text(_cell("document_ref"), max_len=128),
                "raw_type": sanitize_text(raw_cat, max_len=128),
            })
    else:
        raise ValueError("settlement_unsupported_format")

    if not lines:
        raise ValueError("settlement_no_valid_lines")

    # Currency-isolated exact Decimal reconciliation
    by_currency_cats: dict[str, dict[str, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    by_currency_orders: dict[str, set[str]] = defaultdict(set)
    seen_categories: set[str] = set()
    for line in lines:
        ccy = line["currency"] or fallback_ccy
        if not ccy:
            continue
        amt = Decimal(line["amount"])
        cat = line["category"]
        by_currency_cats[ccy][cat] += amt
        seen_categories.add(cat)
        if line["order_id"]:
            by_currency_orders[ccy].add(line["order_id"])

    by_currency: dict[str, dict[str, Any]] = {}
    for ccy, cat_map in sorted(by_currency_cats.items()):
        net_contribution = sum(
            (amt for cat, amt in cat_map.items() if cat in PLATFORM_NET_CATEGORIES | {"purchase", "inbound_shipping"}),
            Decimal("0"),
        )
        payout_total = cat_map.get("payout", Decimal("0"))
        gross_sales = cat_map.get("sale", Decimal("0"))
        by_currency[ccy] = {
            "currency": ccy,
            "order_count": len(by_currency_orders[ccy]),
            "gross_sales": format(gross_sales.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f"),
            "payout_total": format(payout_total.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f"),
            "net_contribution": format(net_contribution.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f"),
            "categories": {
                k: format(v.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f")
                for k, v in sorted(cat_map.items())
            },
        }

    missing_cost_cats = sorted(REQUIRED_CONTRIBUTION_CATEGORIES - seen_categories)
    return {
        "schema": "commerce-settlement-reconciliation-v1",
        "platform": norm_platform,
        "store_ref": sanitize_text(store_ref, max_len=100) or "default-store",
        "format": detected_fmt,
        "payload_sha256": payload_sha256,
        "line_count": len(lines),
        "skipped_rows": skipped_rows,
        "pii_stripped": True,
        "formula_injection_neutralized": True,
        "currencies": sorted(by_currency.keys()),
        "by_currency": by_currency,
        "completeness": "COMPLETE" if not missing_cost_cats else "PARTIAL_HOLD",
        "missing_categories": missing_cost_cats,
        "sample_lines": lines[:30],
        "parsed_at": datetime.now(timezone.utc).isoformat(),
        "external_execution_allowed": False,
    }


def evaluate_ozon_price_guard(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Read-only Ozon anti-auto-action price floor checker (auto_action_enabled=DISABLED & min_price <= price)."""
    if type(items) is not list or not 1 <= len(items) <= 200:
        raise ValueError("ozon_price_guard_invalid_items")

    checked: list[dict[str, Any]] = []
    at_risk_count = 0
    for idx, row in enumerate(items):
        if not isinstance(row, dict):
            raise ValueError("ozon_price_guard_invalid_item")
        offer_id = sanitize_text(row.get("offer_id") or f"offer-{idx + 1}", max_len=128)
        price = _parse_decimal(row.get("price"))
        min_price = _parse_decimal(row.get("min_price"))
        auto_action = str(row.get("auto_action_enabled") or "UNKNOWN").strip().upper()
        currency = str(row.get("currency_code") or "RUB").strip().upper()
        if not _CURRENCY_RE.fullmatch(currency):
            currency = "RUB"

        risks: list[str] = []
        if price is None or price <= 0:
            risks.append("price_missing_or_non_positive")
        if min_price is None or min_price <= 0:
            risks.append("min_price_floor_missing")
        if price is not None and min_price is not None and min_price > price:
            risks.append("min_price_exceeds_price")
        if auto_action != "DISABLED":
            risks.append("auto_action_not_disabled")

        status = "PROTECTED" if not risks else "AT_RISK"
        if status == "AT_RISK":
            at_risk_count += 1
        checked.append({
            "offer_id": offer_id,
            "currency_code": currency,
            "price": format(price, "f") if price is not None else None,
            "min_price": format(min_price, "f") if min_price is not None else None,
            "auto_action_enabled": auto_action,
            "status": status,
            "risks": risks,
            "recommended_payload": {
                "offer_id": offer_id,
                "price": format(price, "f") if price is not None else None,
                "min_price": format(min_price, "f") if min_price is not None else None,
                "currency_code": currency,
                "auto_action_enabled": "DISABLED",
                "min_price_for_auto_actions_enabled": True,
            },
        })

    return {
        "schema": "commerce-ozon-price-guard-v1",
        "checked_count": len(checked),
        "protected_count": len(checked) - at_risk_count,
        "at_risk_count": at_risk_count,
        "status": "PASS" if at_risk_count == 0 else "RISK_DETECTED",
        "items": checked,
        "evaluated_at": datetime.now(timezone.utc).isoformat(),
        "external_execution_allowed": False,
    }
