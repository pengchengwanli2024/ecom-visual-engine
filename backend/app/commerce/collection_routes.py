"""Authenticated collection-job and operating-overview endpoints."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.collection_pg import PgSnapshotStore
from app.commerce.collection_service import (
    CollectionError,
    CollectionService,
    JOB_UNKNOWN,
    build_operating_overview,
    configured_collector,
)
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


def _principal(request: Request) -> tuple[str, str]:
    user = getattr(request.state, "workbench_user", None) or {}
    workspace_id = str(getattr(request.state, "workspace_id", "") or "")
    user_id = str(user.get("id") or "")
    if not workspace_id or not user_id:
        raise HTTPException(status_code=401, detail="authentication_required")
    return workspace_id, user_id


def _fail(exc: CollectionError) -> HTTPException:
    code = str(exc)
    return HTTPException(status_code=_STATUS.get(code, 400), detail=code)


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
    try:
        gateway_configured = (
            configured_collector().__class__.__name__ != "UnavailableCollector"
        )
    except CollectionError:
        gateway_configured = False
    return {
        "items": [job.public() for job in jobs],
        "count": len(jobs),
        "gateway_configured": gateway_configured,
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
    store = PgSnapshotStore(session)
    sales = await store.latest_snapshot(
        workspace_id, platform.lower(), store_ref, "sales"
    )
    inventory = await store.latest_snapshot(
        workspace_id, platform.lower(), store_ref, "inventory"
    )
    report = build_operating_overview(sales, inventory)
    if report["status"] == "HOLD":
        report["collection_jobs"] = [
            job.public()
            for job in await store.list_jobs(workspace_id, 20)
            if job.status == JOB_UNKNOWN
            and job.platform == platform.lower()
            and job.store_ref == store_ref
        ]
    return report
