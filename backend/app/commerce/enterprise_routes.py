"""Enterprise cross-border commerce routes adapted from phone-lab.

Mounted at /api/commerce/enterprise/* under the global auth + workspace + RBAC middleware:
- Read-only queries & calculators: viewer+
- Ledger mutations (Compliance Vault, Canonical Catalog, Warehouse Lots/Shipments, Settlement Import):
  editor+ with explicit confirmed=True, idempotency_key, and optimistic SHA-256 locks.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce import (
    enterprise_ledgers as ledgers,
    market_profiles,
    settlement_parser,
    shipping_models,
    shipping_packing,
    supply_quotes,
)
from app.database import get_db_session
from app.workbench.workspaces import current_user_id, current_workspace_id

router = APIRouter(prefix="/api/commerce/enterprise", tags=["commerce-enterprise"])


def _handle_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ledgers.EnterpriseLedgerError):
        return HTTPException(status_code=exc.status, detail=exc.message)
    if isinstance(exc, ValueError):
        return HTTPException(status_code=400, detail=str(exc))
    return HTTPException(status_code=500, detail="enterprise_commerce_internal_error")


# ---------------------------------------------------------------------------
# 1. Multi-Region Market Profiles, Compliance Preflight & Exact Unit Economics
# ---------------------------------------------------------------------------

@router.get("/markets")
async def list_market_profiles(
    include_deferred: bool = Query(default=False),
    platform: str | None = Query(default=None),
    region: str | None = Query(default=None),
) -> dict[str, Any]:
    try:
        return market_profiles.list_markets(
            include_deferred=include_deferred,
            platform=platform,
            region=region,
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/markets/evaluate")
async def evaluate_market(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Read-only market compliance preflight and/or exact Decimal multi-currency unit economics."""
    mode = str(payload.get("mode") or "compliance").strip().lower()
    try:
        if mode == "economics":
            args = {k: v for k, v in payload.items() if k != "mode"}
            return market_profiles.calculate_unit_economics(args)
        if mode == "compliance":
            return market_profiles.compliance_preflight(
                str(payload.get("market_id") or ""),
                str(payload.get("category") or "general"),
                str(payload.get("fulfillment_mode") or ""),
                declared_certs=payload.get("declared_certs"),
                entity_type=payload.get("entity_type"),
                order_value_usd=payload.get("order_value_usd"),
                reputation_level=payload.get("reputation_level"),
            )
        raise ValueError("invalid_evaluate_mode")
    except Exception as exc:
        raise _handle_error(exc) from exc


# ---------------------------------------------------------------------------
# 2. Compliance Certificate Vault & Pre-Listing Gate
# ---------------------------------------------------------------------------

@router.get("/compliance")
async def get_compliance_vault(
    sku_code: str | None = Query(default=None),
    market_id: str | None = Query(default=None),
    within_days: int = Query(default=30, ge=0, le=365),
    as_of_date: str | None = Query(default=None),
) -> dict[str, Any]:
    try:
        return await ledgers.list_certificates(
            current_workspace_id(),
            sku_code=sku_code,
            market_id=market_id,
            within_days=within_days,
            as_of_date=as_of_date,
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/compliance/gate")
async def check_compliance_gate(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.evaluate_compliance_gate(
            current_workspace_id(),
            sku_code=str(payload.get("sku_code") or ""),
            market_id=str(payload.get("market_id") or ""),
            category=str(payload.get("category") or "general"),
            fulfillment_mode=str(payload.get("fulfillment_mode") or ""),
            as_of_date=payload.get("as_of_date"),
            entity_type=payload.get("entity_type"),
            reputation_level=payload.get("reputation_level"),
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/compliance/upsert")
async def upsert_compliance_certificate(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.upsert_certificate(
            current_workspace_id(),
            payload,
            actor_id=current_user_id() or "editor",
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/compliance/revoke")
async def revoke_compliance_certificate(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.revoke_certificate(
            current_workspace_id(),
            payload,
            actor_id=current_user_id() or "editor",
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


# ---------------------------------------------------------------------------
# 3. Multi-Site Canonical Product Catalog
# ---------------------------------------------------------------------------

@router.get("/catalog")
async def list_canonical_catalog(
    canonical_sku: str | None = Query(default=None),
    market_id: str | None = Query(default=None),
    as_of_date: str | None = Query(default=None),
) -> dict[str, Any]:
    try:
        return await ledgers.get_canonical_catalog(
            current_workspace_id(),
            canonical_sku=canonical_sku,
            market_id=market_id,
            as_of_date=as_of_date,
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/catalog/product")
async def save_canonical_product(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.upsert_canonical_product(
            current_workspace_id(),
            payload,
            actor_id=current_user_id() or "editor",
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/catalog/listing")
async def save_market_listing(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.upsert_market_listing(
            current_workspace_id(),
            payload,
            actor_id=current_user_id() or "editor",
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


# ---------------------------------------------------------------------------
# 4. Multi-Warehouse FIFO Lots, Inbound Shipments & FBA 28-Day Health
# ---------------------------------------------------------------------------

@router.get("/warehouse")
async def get_warehouse_ledger(
    canonical_sku: str | None = Query(default=None),
    market_id: str | None = Query(default=None),
    daily_sales_velocity: str | None = Query(default=None),
    fifo_preview_sku: str | None = Query(default=None),
    fifo_preview_qty: int | None = Query(default=None, ge=1),
) -> dict[str, Any]:
    try:
        return await ledgers.get_warehouse_report(
            current_workspace_id(),
            canonical_sku=canonical_sku,
            market_id=market_id,
            daily_sales_velocity=daily_sales_velocity,
            fifo_preview_sku=fifo_preview_sku,
            fifo_preview_qty=fifo_preview_qty,
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/warehouse/lot")
async def save_warehouse_lot(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.upsert_warehouse_lot(
            current_workspace_id(),
            payload,
            actor_id=current_user_id() or "editor",
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/warehouse/shipment")
async def save_inbound_shipment(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.upsert_inbound_shipment(
            current_workspace_id(),
            payload,
            actor_id=current_user_id() or "editor",
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


# ---------------------------------------------------------------------------
# 5. 3D Carton/Container Packing & Supplier Tiered Quotes
# ---------------------------------------------------------------------------

@router.get("/packing/models")
async def get_packing_models() -> dict[str, Any]:
    return shipping_models.model_catalog()


@router.post("/packing/plan")
async def compute_packing_plan(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        items = payload.get("items")
        cartons = payload.get("cartons")
        if not cartons:
            model_ids = payload.get("model_ids") or ["carton-s", "carton-m", "carton-l"]
            cartons = [shipping_models.model_payload(mid) for mid in model_ids]
        max_boxes = payload.get("max_boxes", 20)
        plans = shipping_packing.candidates(items, cartons, max_boxes=max_boxes)
        return {
            "schema": "commerce-shipping-packing-v1",
            "candidate_count": len(plans),
            "best_plan": plans[0] if plans else None,
            "candidates": plans[:10],
            "external_execution_allowed": False,
        }
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/quotes/compare")
async def compare_supplier_quotes(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return supply_quotes.compare_quotes(
            payload.get("quotes"),
            payload.get("quantity"),
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


# ---------------------------------------------------------------------------
# 6. Multi-Platform Settlement Reconciliation & Ozon Anti-Auto-Action Guard
# ---------------------------------------------------------------------------

@router.get("/settlements")
async def get_settlement_ledger() -> dict[str, Any]:
    try:
        return await ledgers.list_settlement_batches(current_workspace_id())
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/settlements/import")
async def import_settlements(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return await ledgers.import_settlement_batch(
            current_workspace_id(),
            payload,
            actor_id=current_user_id() or "editor",
        )
    except Exception as exc:
        raise _handle_error(exc) from exc


@router.post("/ozon/price-guard")
async def check_ozon_price_guard(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    try:
        return settlement_parser.evaluate_ozon_price_guard(payload.get("items"))
    except Exception as exc:
        raise _handle_error(exc) from exc


# ---------------------------------------------------------------------------
# 7. Read-Only 8 North-Star KPIs & M1/M2/M3 Go/No-Go Scorecard
# ---------------------------------------------------------------------------

@router.get("/north-star")
async def get_north_star_scorecard(
    window_days: int = Query(default=30, ge=1, le=365),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    try:
        return await ledgers.compute_north_star_scorecard(
            session,
            current_workspace_id(),
            window_days=window_days,
        )
    except Exception as exc:
        raise _handle_error(exc) from exc
