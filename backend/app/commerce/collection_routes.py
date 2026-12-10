"""Authenticated collection-job and operating-overview endpoints."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.collection_pg import PgSnapshotStore
from app.commerce.collection_service import (
    CollectionError,
    CollectionService,
    HTTPCollector,
    JOB_UNKNOWN,
    SKU_NAMESPACES,
    authorized_collection_stores,
    build_operating_overview,
    build_snapshot_restock,
    configured_collector,
    utc_now,
)
from app.commerce.collection_scope import CollectionScope
from app.commerce.listing_pg import PgStore
from app.database import get_db_session

router = APIRouter(prefix="/api/commerce", tags=["commerce-operations"])

_STATUS = {
    "collection_job_not_found": 404,
    "collection_idempotency_conflict": 409,
    "collection_job_conflict": 409,
    "collection_retry_state_invalid": 409,
    "collection_retry_scope_mismatch": 409,
    "invalid_idempotency_key": 400,
    "collection_kind_invalid": 400,
    "collection_platform_invalid": 400,
    "collection_store_ref_invalid": 400,
    "collection_page_invalid": 400,
    "workspace_required": 400,
    "actor_required": 400,
    "commerce_data_gateway_not_configured": 503,
    "commerce_data_gateway_https_required": 503,
    "commerce_data_gateway_scopes_invalid": 503,
    "collection_store_not_authorized": 403,
    "restock_snapshot_unavailable": 409,
    "restock_snapshot_changed": 409,
    "restock_sku_incomplete": 409,
    "restock_snapshot_period_invalid": 409,
}


class CreateJobBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: str = Field(min_length=1, max_length=32)
    store_ref: str = Field(min_length=1, max_length=120)
    kind: str = Field(pattern=r"^(sales|inventory)$")
    idempotency_key: str = Field(min_length=1, max_length=160)


class JobActionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    idempotency_key: str = Field(min_length=1, max_length=160)


class SnapshotRestockBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: str = Field(min_length=1, max_length=32)
    store_ref: str = Field(min_length=1, max_length=120)
    sku: str = Field(min_length=1, max_length=160)
    sales_snapshot_id: str = Field(min_length=1, max_length=36)
    inventory_snapshot_id: str = Field(min_length=1, max_length=36)
    lead_time_days: StrictInt | None = Field(default=None, ge=0, le=365)
    safety_days: StrictInt | None = Field(default=None, ge=0, le=365)
    pack_size: StrictInt | None = Field(default=None, ge=1, le=10**9)


def _principal(request: Request) -> tuple[str, str]:
    user = getattr(request.state, "workbench_user", None) or {}
    workspace_id = str(getattr(request.state, "workspace_id", "") or "")
    user_id = str(user.get("id") or "")
    if not workspace_id or not user_id:
        raise HTTPException(status_code=401, detail="authentication_required")
    return workspace_id, user_id


def _fail(exc: ValueError) -> HTTPException:
    code = str(exc)
    return HTTPException(status_code=_STATUS.get(code, 400), detail=code)


def _authorized_store(workspace_id: str, platform: str, store_ref: str) -> CollectionScope:
    scope = CollectionScope(workspace_id, platform.strip().lower(), store_ref.strip())
    if scope not in authorized_collection_stores(workspace_id):
        raise _fail(CollectionError("collection_store_not_authorized"))
    return scope


@router.post("/collection-jobs")
async def create_collection_job(
    body: CreateJobBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)
    try:
        job = await CollectionService(PgSnapshotStore(session)).create(
            workspace_id=workspace_id,
            requested_by=user_id,
            platform=body.platform,
            store_ref=body.store_ref,
            kind=body.kind,
            idempotency_key=body.idempotency_key,
        )
        queued = await request.app.state.arq_pool.enqueue_job(
            "execute_collection_job",
            job.id,
            _job_id=f"collection-{job.id}",
        )
    except CollectionError as exc:
        raise _fail(exc) from exc
    return {**job.public(), "enqueued": queued is not None}


@router.get("/collection-jobs")
async def list_collection_jobs(
    request: Request,
    limit: int = Query(default=50, ge=1, le=100),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    try:
        jobs = await CollectionService(PgSnapshotStore(session)).list(
            workspace_id, limit
        )
    except CollectionError as exc:
        raise _fail(exc) from exc
    stores = authorized_collection_stores(workspace_id)
    return {
        "items": [job.public() for job in jobs],
        "count": len(jobs),
        "gateway_configured": isinstance(configured_collector(), HTTPCollector),
        "authorized_stores": [{"platform": store.platform, "store_ref": store.store_ref} for store in stores],
        "automatic_retry": False,
    }


@router.get("/collection-jobs/{job_id}")
async def get_collection_job(
    job_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    try:
        job = await CollectionService(PgSnapshotStore(session)).get(
            workspace_id, job_id
        )
    except CollectionError as exc:
        raise _fail(exc) from exc
    return job.public()


@router.post("/collection-jobs/{job_id}/cancel")
async def cancel_collection_job(
    job_id: str,
    body: JobActionBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)
    try:
        job = await CollectionService(PgSnapshotStore(session)).cancel(
            workspace_id,
            job_id,
            actor_id=user_id,
            idempotency_key=body.idempotency_key,
        )
    except CollectionError as exc:
        raise _fail(exc) from exc
    return job.public()


@router.post("/collection-jobs/{job_id}/retry")
async def retry_collection_job(
    job_id: str,
    body: JobActionBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)
    try:
        job = await CollectionService(PgSnapshotStore(session)).retry(
            workspace_id,
            job_id,
            actor_id=user_id,
            idempotency_key=body.idempotency_key,
        )
        queued = await request.app.state.arq_pool.enqueue_job(
            "execute_collection_job",
            job.id,
            _job_id=f"collection-{job.id}",
        )
    except CollectionError as exc:
        raise _fail(exc) from exc
    return {**job.public(), "enqueued": queued is not None}


@router.get("/overview")
async def operating_overview(
    request: Request,
    platform: str = Query(min_length=1, max_length=32),
    store_ref: str = Query(min_length=1, max_length=120),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    scope = _authorized_store(workspace_id, platform, store_ref)
    store = PgSnapshotStore(session)
    now = utc_now()
    sales, inventory = await store.latest_pair(workspace_id, scope.platform, scope.store_ref, now=now)
    report = build_operating_overview(sales, inventory, require_gateway_scope=True, now=now)
    if report["status"] == "HOLD":
        report["collection_jobs"] = [
            public_job
            for job in await store.list_jobs(workspace_id, 20)
            if (public_job := job.public())["status"] == JOB_UNKNOWN
            and job.platform == scope.platform
            and job.store_ref == scope.store_ref
        ]
    elif scope.platform == "ozon" and report["sku_namespace"] in SKU_NAMESPACES:
        items = report["items"]
        links, requires_review = await PgStore(session).ozon_catalog_associations(
            workspace_id, scope.store_ref, report["sku_namespace"], [item["sku"] for item in items],
        )
        for item in items:
            if item["sku"] in links:
                item["catalog_product"] = links[item["sku"]]
            elif item["sku"] in requires_review:
                item["catalog_identity_review_required"] = True
    return report


@router.post("/restock-plan/from-snapshots")
async def snapshot_restock_plan(
    body: SnapshotRestockBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    scope = _authorized_store(workspace_id, body.platform, body.store_ref)
    now = utc_now()
    sales, inventory = await PgSnapshotStore(session).latest_pair(
        workspace_id, scope.platform, scope.store_ref, now=now,
    )
    try:
        return build_snapshot_restock(
            sales, inventory,
            sku=body.sku,
            sales_snapshot_id=body.sales_snapshot_id,
            inventory_snapshot_id=body.inventory_snapshot_id,
            parameters=body.model_dump(include={"lead_time_days", "safety_days", "pack_size"}, exclude_none=True),
            now=now,
        )
    except ValueError as exc:
        raise _fail(exc) from exc
