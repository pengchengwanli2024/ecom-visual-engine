"""Unified 5-platform cross-border draft preflight & adapter layer.

Covers strictly the 5 target platforms:
- amazon (Amazon)
- tiktok (TikTok Shop)
- ozon (Ozon)
- mercadolibre (MercadoLibre / 美客多)
- independent (Independent Store / 独立站)

Design invariants:
- Does NOT alter or weaken `POST /api/commerce/listing/preflight` or `listing.preflight`
  (Ozon-strict live publisher contract stays untouched in `listing_routes.py`).
- Never invents missing prices, currencies, images, or credentials; missing fields
  stay `HOLD` / `missing` with `marketplace_writes: False`.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any

from app.commerce.ozon_publisher import ozon_preflight_errors

FIVE_PLATFORMS: tuple[str, ...] = (
    "amazon",
    "tiktok",
    "ozon",
    "mercadolibre",
    "independent",
)

PLATFORM_META: dict[str, dict[str, Any]] = {
    "amazon": {
        "id": "amazon",
        "label": "Amazon",
        "label_zh": "亚马逊",
        "default_market": "US",
        "default_currency": "USD",
        "recommended_aspect": "1:1",
        "max_title_len": 200,
    },
    "tiktok": {
        "id": "tiktok",
        "label": "TikTok Shop",
        "label_zh": "TikTok",
        "default_market": "US",
        "default_currency": "USD",
        "recommended_aspect": "9:16",
        "max_title_len": 255,
    },
    "ozon": {
        "id": "ozon",
        "label": "Ozon",
        "label_zh": "Ozon",
        "default_market": "RU",
        "default_currency": "RUB",
        "recommended_aspect": "3:4",
        "max_title_len": 500,
    },
    "mercadolibre": {
        "id": "mercadolibre",
        "label": "MercadoLibre",
        "label_zh": "美客多",
        "default_market": "MX",
        "default_currency": "MXN",
        "recommended_aspect": "1:1",
        "max_title_len": 60,
    },
    "independent": {
        "id": "independent",
        "label": "Independent Store",
        "label_zh": "独立站",
        "default_market": "GLOBAL",
        "default_currency": "USD",
        "recommended_aspect": "1:1",
        "max_title_len": 255,
    },
}


def normalize_platform(raw: str | None) -> str:
    value = str(raw or "").strip().lower()
    aliases = {
        "amazon_us": "amazon",
        "amazon_listing": "amazon",
        "tiktok_shop": "tiktok",
        "ozon_ru": "ozon",
        "ml": "mercadolibre",
        "mercado_libre": "mercadolibre",
        "shopify": "independent",
        "independent_store": "independent",
        "dtc": "independent",
    }
    return aliases.get(value, value)


def _positive_price(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        dec = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None
    if not dec.is_finite() or dec <= 0:
        return None
    return dec


def preflight_platform_draft(
    platform: str,
    draft: dict[str, Any],
    *,
    market: str | None = None,
    store_ref: str | None = None,
    currency: str | None = None,
) -> dict[str, Any]:
    """Run unified read-only draft preflight across the 5 supported platforms.

    Never writes to any marketplace and never guesses missing commercial inputs.
    """
    norm = normalize_platform(platform)
    now_iso = datetime.now(timezone.utc).isoformat()
    if norm not in PLATFORM_META:
        return {
            "ok": False,
            "status": "HOLD",
            "mode": "UNSUPPORTED",
            "platform": norm or str(platform or ""),
            "market": (market or "").upper() or None,
            "store_ref": store_ref,
            "currency": None,
            "errors": ["unsupported_platform"],
            "missing": ["platform"],
            "warnings": [],
            "marketplace_writes": False,
            "checked_at": now_iso,
        }

    if not isinstance(draft, dict):
        draft = {}

    meta = PLATFORM_META[norm]
    resolved_market = str(market or meta["default_market"]).strip().upper()
    raw_currency = str(draft.get("currency") or currency or "").strip().upper()
    title = str(draft.get("title") or draft.get("name") or "").strip()
    sku_code = str(draft.get("sku") or draft.get("sku_code") or "").strip()
    images = draft.get("images")
    manual_images = bool(draft.get("images_manual"))
    price_dec = _positive_price(draft.get("price"))

    missing: list[str] = []
    errors: list[str] = []
    warnings: list[str] = []

    if not sku_code:
        missing.append("sku_code")
        errors.append("listing_draft_sku_missing")
    if not title:
        missing.append("title")
        errors.append("listing_draft_title_missing")
    elif len(title) > int(meta["max_title_len"]):
        warnings.append(f"listing_draft_title_exceeds_{meta['max_title_len']}")

    if price_dec is None:
        missing.append("price")
        errors.append("listing_draft_price_invalid")

    if not raw_currency or not re.fullmatch(r"[A-Z]{3}", raw_currency):
        missing.append("currency")
        errors.append("listing_draft_currency_missing")

    if not manual_images and (not isinstance(images, list) or len(images) == 0):
        missing.append("images")
        errors.append("listing_draft_images_required")

    if norm == "ozon":
        ozon_errors = ozon_preflight_errors(
            draft,
            currency=raw_currency or meta["default_currency"],
            require_submission_fields=False,
        )
        for code in ozon_errors:
            if code not in errors:
                errors.append(code)
            if code == "listing_ozon_offer_id_missing" and "offer_id" not in missing:
                missing.append("offer_id")
            if code == "listing_ozon_description_category_id_missing" and "description_category_id" not in missing:
                missing.append("description_category_id")
            if code == "listing_ozon_type_id_missing" and "type_id" not in missing:
                missing.append("type_id")
        adapter_mode = "SIMULATED"
    else:
        # Non-Ozon platforms operate in local draft preparation / simulated preflight mode
        # until a verified external store connector is attached.
        adapter_mode = "SIMULATED"
        if not store_ref:
            warnings.append("store_ref_unassigned")

    ok = len(errors) == 0 and len(missing) == 0
    status = "READY_FOR_REVIEW" if ok else "HOLD"

    return {
        "ok": ok,
        "status": status,
        "mode": adapter_mode,
        "platform": norm,
        "platform_label": meta["label_zh"],
        "market": resolved_market,
        "store_ref": store_ref,
        "currency": raw_currency or None,
        "recommended_aspect": meta["recommended_aspect"],
        "errors": errors,
        "missing": missing,
        "warnings": warnings,
        "marketplace_writes": False,
        "checked_at": now_iso,
    }


def prepare_platform_draft_bundle(
    *,
    sku_id: str,
    sku_code: str,
    product_name: str,
    platform: str,
    images: list[str],
    price: Any = None,
    currency: str | None = None,
    selling_points: list[str] | None = None,
    market: str | None = None,
    store_ref: str | None = None,
    extra_draft_fields: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Assemble a canonical draft payload and run 5-platform preflight on it."""
    norm = normalize_platform(platform)
    meta = PLATFORM_META.get(norm)
    draft: dict[str, Any] = {
        "schema": "listing-draft-v1",
        "sku": sku_code,
        "sku_id": sku_id,
        "title": str(product_name or "").strip(),
        "description": "\n".join(str(x).strip() for x in (selling_points or []) if str(x).strip()),
        "images": list(images or []),
        "price": price,
        "currency": currency,
        **(extra_draft_fields or {}),
    }
    if norm == "ozon" and "offer_id" not in draft and sku_code:
        draft["offer_id"] = sku_code
    preflight = preflight_platform_draft(
        norm,
        draft,
        market=market or (meta["default_market"] if meta else None),
        store_ref=store_ref,
        currency=currency,
    )
    return {
        "platform": norm,
        "draft": draft,
        "preflight": preflight,
    }
