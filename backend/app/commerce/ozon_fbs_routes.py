"""Workspace-scoped FBS approvals with read-only reconciliation and labels."""
from __future__ import annotations

import asyncio
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import (
    OZON_FBS_OPERATION, STATUS_CONFIRMED, STATUS_UNKNOWN,
    ListingReleaseService, Release, ReleaseError, UnavailablePublisher, digest, utc_now,
)
from app.commerce.listing_routes import ApproveBody, RejectBody, _fail, _principal
from app.commerce.ozon_fbs import (
    ACT_ID_PATTERN, MAX_PACKAGES, POSTING_PATTERN, FbsPackage, OzonFbsPublisher, fbs_wire,
    freeze_fbs_packages, observe_fbs_packages, packaging_signature,
)
from app.commerce.ozon_fbs_labels import get_fbs_label_batch, label_attachment
from app.commerce.ozon_readback import read_credentials, read_release_credentials
from app.config import get_settings, usable_secret
from app.database import get_db_session

router = APIRouter(prefix="/api/commerce/ozon-fbs", tags=["commerce-ozon-fbs"])


class PostingBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    posting_number: str = Field(pattern=POSTING_PATTERN, strict=True)


class FreezeFbsBody(PostingBody):
    expected_snapshot_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    packages: list[FbsPackage] = Field(min_length=1, max_length=MAX_PACKAGES)
    measured_packages: Literal[True]
    idempotency_key: str = Field(min_length=1, max_length=160)


class FbsActionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_sha: str = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: str = Field(min_length=1, max_length=160)


class ResolveFbsBody(FbsActionBody):
    status: Literal["CONFIRMED", "REJECTED"]
    note: str = Field(default="", max_length=1000)


class FbsLabelsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    posting_numbers: list[str] = Field(min_length=1, max_length=20)
    retry_generation: int | None = Field(default=None, ge=1, le=2_147_483_646, strict=True)


class FbsHandoverBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    act_id: str = Field(pattern=ACT_ID_PATTERN, strict=True)


class FbsLabelScanBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    barcode: SecretStr


def _version() -> str | None:
    settings = get_settings()
    candidate = settings.listing_ozon_fbs_authorization_version
    if settings.listing_writes_enabled and settings.listing_ozon_fbs_writes_enabled and usable_secret(candidate):
        return candidate.strip()
    return None


def _store_ref() -> str:
    return get_settings().listing_write_store_ref.strip()


def _ledger(session: AsyncSession) -> PgStore:
    return PgStore(session, operation_kind=OZON_FBS_OPERATION)


async def _observe(release: Release) -> dict[str, Any]:
    seller = OzonFbsPublisher(*read_release_credentials(release))
    try:
        async with asyncio.timeout(40):
            observation = await observe_fbs_packages(
                seller, release.frozen, release.preparation["before"], release.result.get("receipt_postings") or [],
            )
    except TimeoutError as exc:
        raise ReleaseError("ozon_fbs_read_unavailable") from exc
    return {
        **observation, "release_id": release.id, "preview_sha256": release.preview_sha256,
        "seller_scope_sha256": seller.seller_scope, "observed_at": utc_now().isoformat(),
    }


def _service(session: AsyncSession, *, publisher: OzonFbsPublisher | None = None) -> ListingReleaseService:
    ledger = _ledger(session)

    async def verify_preparation(release: Release) -> None:
        frozen = release.preparation or {}
        version = _version()
        if not version or version != frozen.get("authorization_version"):
            raise ReleaseError("ozon_fbs_writes_not_authorized")
        seller = OzonFbsPublisher(*read_release_credentials(release))
        if publisher is not None:
            if publisher.seller_scope != seller.seller_scope:
                raise ReleaseError("listing_ozon_seller_scope_changed")
            # Keep the read and durable dispatch intent serialized for this posting.
            await ledger.lock_dispatch_scope(release.workspace_id, release.platform, release.store_ref, release.market)
        current = await seller.read_packaging(release.fbs_posting_number)
        if packaging_signature(current) != packaging_signature(frozen["before"]):
            raise ReleaseError("ozon_fbs_snapshot_changed")
        packages = [FbsPackage.model_validate(row) for row in frozen["packages"]]
        if freeze_fbs_packages(current, packages) != release.frozen:
            raise ReleaseError("listing_release_integrity_failed")

    async def verify_resolution(release: Release, status: str, external_ref: str) -> dict[str, Any]:
        latest = (release.readback or {}).get("latest") or {}
        wanted = "MATCHED" if status == STATUS_CONFIRMED else "FAILED"
        if (
            latest.get("status") != wanted or latest.get("release_id") != release.id
            or latest.get("preview_sha256") != release.preview_sha256
            or (status == STATUS_CONFIRMED and external_ref != release.fbs_posting_number)
        ):
            raise ReleaseError("ozon_fbs_readback_required")
        confirmed = await _observe(release)
        if confirmed["status"] != wanted:
            raise ReleaseError("ozon_fbs_readback_required")
        return {"shipment": confirmed}

    return ListingReleaseService(
        ledger, publisher or UnavailablePublisher(), operation_kind=OZON_FBS_OPERATION,
        validate_preparation=verify_preparation, validate_resolution=verify_resolution,
    )


def _public(release: Release) -> dict[str, Any]:
    result = release.public()
    result.pop("frozen")
    result["posting_number"] = release.fbs_posting_number
    return result


def _confirmed_shipment(release: Release) -> dict[str, dict[str, Any]]:
    proof = (release.result.get("resolution_evidence") or {}).get("shipment") or {}
    if release.status != STATUS_CONFIRMED or proof.get("status") != "MATCHED" or not proof.get("postings"):
        raise ReleaseError("ozon_fbs_readback_required")
    return {item["posting_number"]: item for item in proof["postings"]}


def _confirmed_postings(release: Release) -> set[str]:
    return set(_confirmed_shipment(release))


@router.get("")
async def list_fbs_releases(
    request: Request, limit: int = Query(default=50, ge=1, le=100),
    focus_id: str | None = Query(default=None, min_length=1, max_length=36),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, _ = _principal(request)
    try:
        read_credentials(workspace, store_ref=_store_ref(), market="RU")
        has_reader = True
    except ReleaseError:
        has_reader = False
    releases = await _service(session).list(workspace, limit, focus_id=focus_id)
    return {"items": [_public(release) for release in releases], "writes_enabled": bool(has_reader and _version())}


@router.post("/quote")
async def quote_fbs(body: PostingBody, request: Request) -> dict[str, Any]:
    workspace, _ = _principal(request)
    try:
        store = _store_ref()
        seller = OzonFbsPublisher(*read_credentials(workspace, store_ref=store, market="RU"))
        current = await seller.read_packaging(body.posting_number)
        return {**current, "store_ref": store, "snapshot_sha256": digest(packaging_signature(current))}
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/freeze")
async def freeze_fbs(
    body: FreezeFbsBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        version = _version()
        if not version:
            raise ReleaseError("ozon_fbs_writes_not_authorized")
        store = _store_ref()
        seller = OzonFbsPublisher(*read_credentials(workspace, store_ref=store, market="RU"))
        frozen = fbs_wire(body.posting_number, body.packages)
        packages = [item.model_dump(mode="json") for item in body.packages]

        async def prepare() -> dict[str, Any]:
            current = await seller.read_packaging(body.posting_number)
            if digest(packaging_signature(current)) != body.expected_snapshot_sha256:
                raise ReleaseError("ozon_fbs_snapshot_changed")
            if freeze_fbs_packages(current, body.packages) != frozen:
                raise ReleaseError("listing_release_integrity_failed")
            return {
                "before": current, "packages": packages, "authorization_version": version,
                "ozon_seller_scope_sha256": seller.seller_scope, "measured_packages": body.measured_packages,
            }

        release = await _service(session).freeze(
            workspace_id=workspace, actor_id=actor, platform="ozon", store_ref=store, market="RU", draft=frozen,
            idempotency_key=body.idempotency_key, prepare=prepare,
            preparation_input={"snapshot_sha256": body.expected_snapshot_sha256, "packages": packages},
        )
        return _public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/approve")
async def approve_fbs(
    release_id: str, body: ApproveBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        release = await _service(session).approve(
            workspace, release_id, actor_id=actor, expected_sha=body.expected_sha,
            idempotency_key=body.idempotency_key, note=body.note, reviewed_preparation=body.reviewed_preparation,
        )
        return _public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/reject")
async def reject_fbs(
    release_id: str, body: RejectBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        release = await _service(session).reject(
            workspace, release_id, actor_id=actor, expected_sha=body.expected_sha,
            idempotency_key=body.idempotency_key, reason=body.reason,
        )
        return _public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/submit")
async def submit_fbs(
    release_id: str, body: FbsActionBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        release = await _service(session).refresh(workspace, release_id)
        seller = OzonFbsPublisher(*read_release_credentials(release))
        updated = await _service(session, publisher=seller).submit(
            workspace, release_id, actor_id=actor, expected_sha=body.expected_sha,
            payload=release.frozen, idempotency_key=body.idempotency_key,
        )
        return _public(updated)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/shipment-readback")
async def read_fbs_release(
    release_id: str, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, _ = _principal(request)
    try:
        release = await _service(session).refresh(workspace, release_id)
        if release.submission_in_progress:
            raise ReleaseError("listing_release_submission_in_progress")
        if release.effective_status not in {STATUS_UNKNOWN, STATUS_CONFIRMED}:
            raise ReleaseError("listing_release_state_invalid")
        saved = await _ledger(session).record_readback(release, await _observe(release))
        if saved is None:
            raise ReleaseError("listing_release_conflict")
        return _public(saved)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/resolve")
async def resolve_fbs(
    release_id: str, body: ResolveFbsBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        service = _service(session)
        release = await service.refresh(workspace, release_id)
        if actor == release.created_by:
            raise ReleaseError("listing_release_self_approval")
        if body.expected_sha != release.preview_sha256:
            raise ReleaseError("listing_release_integrity_failed")
        confirmed = body.status == STATUS_CONFIRMED
        result = await service.resolve(
            workspace, release_id, actor_id=actor, resolved_status=body.status,
            idempotency_key=body.idempotency_key, external_ref=release.fbs_posting_number if confirmed else "",
            note=body.note if confirmed else body.note.strip() or "Ozon ship_failed",
        )
        return _public(result)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/labels")
async def fbs_labels(
    release_id: str, body: FbsLabelsBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> Response:
    workspace, _ = _principal(request)
    try:
        release = await _service(session).refresh(workspace, release_id)
        if not set(body.posting_numbers).issubset(_confirmed_postings(release)):
            raise ReleaseError("ozon_fbs_posting_mismatch")
        seller = OzonFbsPublisher(*read_release_credentials(release))
        status, files = await get_fbs_label_batch(session, release, seller, body.posting_numbers, body.retry_generation)
        headers = {"Cache-Control": "private, no-store"}
        if not files:
            return JSONResponse(status, status_code=202 if status["status"] == "PENDING" else 200, headers=headers)
        content, media_type, name = label_attachment(files)
        headers["Content-Disposition"] = f'attachment; filename="{release.fbs_posting_number}-{name}"'
        return Response(content, media_type=media_type, headers=headers)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/handover-readback")
async def read_fbs_handover(
    release_id: str, body: FbsHandoverBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        release = await _service(session).refresh(workspace, release_id)
        confirmed = _confirmed_postings(release)
        seller = OzonFbsPublisher(*read_release_credentials(release))
        proof = await seller.read_handover(body.act_id, confirmed)
        saved = await _ledger(session).record_readback(release, {
            **proof, "kind": "ozon_fbs_handover", "release_id": release.id, "preview_sha256": release.preview_sha256,
            "seller_scope_sha256": seller.seller_scope, "observed_by": actor, "observed_at": utc_now().isoformat(),
        })
        if saved is None:
            raise ReleaseError("listing_release_conflict")
        return _public(saved)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/label-readback")
async def read_fbs_label(
    release_id: str, body: FbsLabelScanBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    workspace, actor = _principal(request)
    ledger = _ledger(session)
    try:
        release = await _service(session).refresh(workspace, release_id)
        confirmed = _confirmed_shipment(release)
        seller = OzonFbsPublisher(*read_release_credentials(release))
        proof = await seller.read_package_label(body.barcode.get_secret_value(), confirmed)
        observation = {
            **proof, "kind": "ozon_fbs_label_scan", "release_id": release.id, "preview_sha256": release.preview_sha256,
            "seller_scope_sha256": seller.seller_scope, "observed_by": actor, "observed_at": utc_now().isoformat(),
        }
        for _ in range(3):
            saved = await ledger.record_readback(release, observation)
            if saved is not None:
                return JSONResponse(
                    jsonable_encoder({"release": _public(saved), "posting_number": proof["posting_number"]}),
                    headers={"Cache-Control": "private, no-store"},
                )
            refreshed = await ledger.get(workspace, release_id)
            if refreshed is None or refreshed.preview_sha256 != release.preview_sha256 or _confirmed_shipment(refreshed) != confirmed:
                break
            release = refreshed
        raise ReleaseError("listing_release_conflict")
    except ReleaseError as exc:
        raise _fail(exc) from exc
