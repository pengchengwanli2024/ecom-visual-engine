"""Supplier quotation validator and MOQ/tiered whole-pack batch comparison engine.

Adapted from phone-lab/commerce/supply_quotes.py with exact Decimal arithmetic
and zero fabricated defaults. Strictly read-only, deterministic, offline.
"""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import re
from typing import Any
from unicodedata import normalize

FIELDS = (
    "supplier",
    "currency",
    "purchase_cost",
    "lead_time_days",
    "moq",
    "source_ref",
    "valid_until",
    "packaging",
)
PACKAGING = ("length_cm", "width_cm", "height_cm", "weight_kg", "units_per_pack")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")


def _number(
    value: Any,
    field: str,
    *,
    minimum: Decimal | int | float = 0,
    maximum: Decimal | int | float = Decimal("1000000000000"),
    integer: bool = False,
) -> Decimal:
    if type(value) is bool or value is None:
        raise ValueError(f"quote_invalid_{field}")
    if integer and type(value) is not int:
        raise ValueError(f"quote_invalid_{field}")
    if not integer and type(value) not in (int, float, str, Decimal):
        raise ValueError(f"quote_invalid_{field}")
    try:
        dec = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        raise ValueError(f"quote_invalid_{field}") from None
    if not dec.is_finite():
        raise ValueError(f"quote_invalid_{field}")
    if dec < Decimal(str(minimum)) or dec > Decimal(str(maximum)):
        raise ValueError(f"quote_invalid_{field}")
    return dec


def supplier_identity(name: str) -> str:
    return " ".join(normalize("NFKC", str(name or "")).casefold().split())


def parse_deadline(value: Any) -> datetime:
    if type(value) is not str or not value.strip():
        raise ValueError("quote_invalid_valid_until")
    raw = value.strip()
    try:
        if len(raw) == 10 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
            dt = datetime.fromisoformat(raw + "T23:59:59+00:00")
        else:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if dt.utcoffset() is None:
                dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except (ValueError, TypeError, OverflowError):
        raise ValueError("quote_invalid_valid_until") from None


def validate_quote(data: dict[str, Any]) -> dict[str, Any]:
    if type(data) is not dict:
        raise ValueError("quote_invalid_payload")
    extra = set(data) - set(FIELDS) - {"price_tiers", "quote_id"}
    if extra:
        raise ValueError("quote_invalid_fields")
    missing = [k for k in FIELDS if k not in data]
    if missing:
        raise ValueError(f"quote_missing_fields:{','.join(missing)}")

    supplier = data["supplier"]
    source_ref = data["source_ref"]
    for key, val in (("supplier", supplier), ("source_ref", source_ref)):
        if type(val) is not str or not val.strip() or len(val) > 500 or _CONTROL_RE.search(val):
            raise ValueError(f"quote_invalid_{key}")

    currency = data["currency"]
    if type(currency) is not str or not _CURRENCY_RE.fullmatch(currency.strip().upper()):
        raise ValueError("quote_invalid_currency")
    currency = currency.strip().upper()

    purchase_cost = _number(data["purchase_cost"], "purchase_cost", minimum=Decimal("0.0001"))
    lead_time_days = int(_number(data["lead_time_days"], "lead_time_days", minimum=0, maximum=365, integer=True))
    moq = int(_number(data["moq"], "moq", minimum=1, maximum=10**9, integer=True))
    valid_until_dt = parse_deadline(data["valid_until"])

    pack = data["packaging"]
    if type(pack) is not dict or set(pack) != set(PACKAGING):
        raise ValueError("quote_invalid_packaging")
    parsed_pack = {
        "length_cm": format(_number(pack["length_cm"], "length_cm", minimum=Decimal("0.01"), maximum=10000), "f"),
        "width_cm": format(_number(pack["width_cm"], "width_cm", minimum=Decimal("0.01"), maximum=10000), "f"),
        "height_cm": format(_number(pack["height_cm"], "height_cm", minimum=Decimal("0.01"), maximum=10000), "f"),
        "weight_kg": format(_number(pack["weight_kg"], "weight_kg", minimum=Decimal("0.0001"), maximum=100000), "f"),
        "units_per_pack": int(_number(pack["units_per_pack"], "units_per_pack", minimum=1, maximum=10**6, integer=True)),
    }

    tiers_raw = data.get("price_tiers", [])
    if type(tiers_raw) is not list or len(tiers_raw) > 20:
        raise ValueError("quote_invalid_price_tiers")
    parsed_tiers: list[dict[str, Any]] = []
    lower = moq
    for tier in tiers_raw:
        if type(tier) is not dict or set(tier) != {"min_units", "purchase_cost"}:
            raise ValueError("quote_invalid_price_tiers")
        min_units = int(_number(tier["min_units"], "min_units", minimum=lower + 1, maximum=10**12, integer=True))
        tier_cost = _number(tier["purchase_cost"], "tier_purchase_cost", minimum=Decimal("0.0001"))
        parsed_tiers.append({"min_units": min_units, "purchase_cost": format(tier_cost, "f")})
        lower = min_units

    return {
        "quote_id": str(data.get("quote_id") or "").strip() or None,
        "supplier": supplier.strip(),
        "supplier_key": supplier_identity(supplier),
        "currency": currency,
        "purchase_cost": format(purchase_cost, "f"),
        "lead_time_days": lead_time_days,
        "moq": moq,
        "source_ref": source_ref.strip(),
        "valid_until": valid_until_dt.isoformat(),
        "packaging": parsed_pack,
        "price_tiers": parsed_tiers,
    }


def quote_batch(fields: dict[str, Any], quantity: int) -> dict[str, Any]:
    """Resolve supplier price for the actual whole-pack order respecting MOQ and price tiers."""
    qty = int(_number(quantity, "quantity", minimum=1, maximum=10**9, integer=True))
    moq = int(fields["moq"])
    pack_units = int(fields["packaging"]["units_per_pack"])
    packages = (max(qty, moq) + pack_units - 1) // pack_units
    order_units = packages * pack_units
    base = {"min_units": None, "purchase_cost": fields["purchase_cost"]}
    tier = next(
        (t for t in reversed(fields.get("price_tiers") or []) if int(t["min_units"]) <= order_units),
        base,
    )
    unit_price = Decimal(str(tier["purchase_cost"]))
    goods_subtotal = (unit_price * order_units).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    effective_unit_for_requested = (goods_subtotal / Decimal(qty)).quantize(
        Decimal("0.0001"), rounding=ROUND_HALF_UP
    )
    return {
        "requested_quantity": qty,
        "packages": packages,
        "order_units": order_units,
        "extra_units": order_units - qty,
        "moq_binding": qty < moq,
        "unit_price": format(unit_price, "f"),
        "effective_unit_cost_for_requested": format(effective_unit_for_requested, "f"),
        "price_tier_min_units": tier["min_units"],
        "goods_subtotal": format(goods_subtotal, "f"),
    }


def compare_quotes(
    quotes: list[dict[str, Any]],
    quantity: int,
    *,
    as_of: datetime | None = None,
) -> dict[str, Any]:
    """Compare supplier quotes for a target batch quantity without silent cross-currency conversion."""
    if type(quotes) is not list or not 1 <= len(quotes) <= 50:
        raise ValueError("quote_invalid_list")
    qty = int(_number(quantity, "quantity", minimum=1, maximum=10**9, integer=True))
    now = (as_of or datetime.now(timezone.utc)).astimezone(timezone.utc)

    items: list[dict[str, Any]] = []
    currencies: set[str] = set()
    for idx, raw in enumerate(quotes):
        clean = validate_quote(raw)
        batch = quote_batch(clean, qty)
        valid_until = parse_deadline(clean["valid_until"])
        expired = valid_until <= now
        currencies.add(clean["currency"])
        items.append(
            {
                "index": idx,
                "quote_id": clean["quote_id"] or f"quote-{idx + 1}",
                "supplier": clean["supplier"],
                "currency": clean["currency"],
                "lead_time_days": clean["lead_time_days"],
                "moq": clean["moq"],
                "valid_until": clean["valid_until"],
                "expired": expired,
                "status": "EXPIRED" if expired else "READY_FOR_SELECTION",
                "packaging": clean["packaging"],
                **batch,
            }
        )

    valid_items = [row for row in items if not row["expired"]]
    same_currency = len(currencies) == 1
    recommended: dict[str, Any] | None = None
    if same_currency and valid_items:
        valid_items_sorted = sorted(
            valid_items,
            key=lambda r: (Decimal(r["goods_subtotal"]), r["lead_time_days"], r["extra_units"]),
        )
        recommended = valid_items_sorted[0]
        rank_map = {row["quote_id"]: i + 1 for i, row in enumerate(valid_items_sorted)}
        for row in items:
            row["rank"] = rank_map.get(row["quote_id"])
    else:
        for row in items:
            row["rank"] = None

    return {
        "schema": "commerce-supply-quote-comparison-v1",
        "requested_quantity": qty,
        "evaluated_at": now.isoformat(),
        "currencies": sorted(currencies),
        "single_currency_comparable": same_currency,
        "recommended_quote_id": recommended["quote_id"] if recommended else None,
        "recommended_supplier": recommended["supplier"] if recommended else None,
        "notice": (
            None
            if same_currency
            else "检测到多币种报价；系统绝不静默换汇，请按同一结算币种或显式汇率核对后再选定。"
        ),
        "items": items,
        "external_execution_allowed": False,
    }
