"""Authenticated listing release endpoints."""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_pg import PgStore
from app.commerce.listing_preparation import ListingPreparation, inspect_listing_preparation
from app.commerce.listing_release import (
    DryRunPublisher,
    HTTPPublisher,
    ListingReleaseService,
    Release,
    ReleaseError,
    STATUS_CONFIRMED,
    STATUS_REJECTED,
    STATUS_SUBMITTING,
    STATUS_UNKNOWN,
    UnavailablePublisher,
    configured_publisher,
    digest,
)
from app.commerce.ozon_publisher import ozon_preflight_errors
from app.commerce.ozon_readback import (
    observe, observe_pictures, read_credentials, read_release_credentials, seller_scope_sha256, validate_resolution,
)
from app.config import get_settings
from app.database import get_db_session

router = APIRouter(prefix="/api/commerce/listing", tags=["commerce-listing"])

_STATUS = {
    "listing_release_not_found": 404,
    "listing_release_idempotency_conflict": 409,
    "listing_release_integrity_failed": 409,
    "listing_preparation_required": 409,
    "listing_preparation_review_required": 409,
    "listing_preparation_changed": 409,
    "listing_preparation_busy": 409,
    "listing_write_not_authorized": 403,
    "listing_writes_paused": 409,
    "listing_release_state_invalid": 409,
    "listing_release_submission_in_progress": 409,
    "listing_release_conflict": 409,
    "listing_release_unknown_requires_refresh": 409,
    "listing_release_self_approval": 403,
    "listing_release_approval_expired": 409,
    "listing_release_result_persist_failed": 503,
    "listing_publisher_not_configured": 503,
    "listing_publisher_https_required": 503,
    "listing_publisher_platform_unsupported": 409,
    "listing_ozon_credentials_missing": 503,
    "listing_ozon_read_not_authorized": 403,
    "listing_ozon_seller_scope_changed": 403,
    "listing_ozon_restored_seller_scope_unknown": 409,
    "listing_ozon_readback_required": 409,
    "listing_ozon_product_id_mismatch": 409,
    "listing_ozon_rejection_evidence_required": 409,
    "listing_ozon_failed_receipt_required": 409,
    "listing_ozon_offer_id_missing": 400,
    "listing_ozon_title_missing": 400,
    "listing_ozon_title_too_long": 400,
    "listing_ozon_description_too_long": 400,
    "listing_ozon_price_invalid": 400,
    "listing_ozon_currency_invalid": 400,
    "listing_ozon_currency_mismatch": 409,
    "listing_ozon_vat_required": 400,
    "listing_ozon_vat_invalid": 400,
    "listing_ozon_dimensions_required": 400,
    "listing_ozon_weight_required": 400,
    "listing_ozon_images_too_many": 400,
    "listing_ozon_attributes_too_many": 400,
    "listing_ozon_description_category_id_missing": 400,
    "listing_ozon_type_id_missing": 400,
    "listing_ozon_images_required": 400,
    "listing_ozon_https_images_required": 400,
    "listing_ozon_public_image_url_invalid": 409,
    "listing_ozon_public_image_unavailable": 503,
    "listing_ozon_public_image_bytes_changed": 409,
    "invalid_idempotency_key": 400,
    "invalid_draft": 400,
    "invalid_note": 400,
    "invalid_platform": 400,
    "invalid_store_ref": 400,
    "invalid_market": 400,
    "listing_draft_too_large": 413,
    "listing_release_invalid_page": 400,
    "listing_release_rejection_reason_required": 400,
    "listing_release_resolution_status_invalid": 400,
    "listing_ozon_categories_unavailable": 502,
    "listing_ozon_attributes_unavailable": 502,
    "listing_ozon_card_unavailable": 502,
    "listing_release_external_ref_required": 400,
    "workspace_required": 400,
    "actor_required": 400,
    "ozon_price_catalog_unverified": 409,
    "ozon_price_writes_not_authorized": 403,
    "ozon_price_read_unavailable": 503,
    "ozon_price_read_mismatch": 409,
    "ozon_price_baseline_changed": 409,
    "ozon_price_unchanged": 409,
    "ozon_price_readback_required": 409,
    "ozon_fbs_writes_not_authorized": 403,
    "ozon_fbs_read_unavailable": 503,
    "ozon_fbs_posting_mismatch": 409,
    "ozon_fbs_not_awaiting_packaging": 409,
    "ozon_fbs_posting_unsupported": 409,
    "ozon_fbs_snapshot_changed": 409,
    "ozon_fbs_limits_unavailable": 409,
    "ozon_fbs_limits_exceeded": 409,
    "ozon_fbs_quantities_mismatch": 409,
    "ozon_fbs_readback_required": 409,
    "ozon_fbs_labels_unavailable": 503,
    "ozon_fbs_labels_batch": 409,
    "ozon_fbs_labels_create_unknown": 409,
    "ozon_fbs_scan_invalid": 422,
    "ozon_fbs_scan_not_found": 404,
    "ozon_fbs_scan_outside_release": 409,
    "ozon_fbs_scan_not_package_label": 409,
    "ozon_fbs_scan_mismatch": 409,
    "ozon_fbs_handover_mismatch": 409,
}


class ListingDraftBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: str = Field(min_length=1, max_length=32)
    store_ref: str = Field(min_length=1, max_length=120)
    market: str = Field(min_length=2, max_length=16)
    draft: dict[str, Any]
    preparation: ListingPreparation | None = None


class FreezeBody(ListingDraftBody):
    idempotency_key: str = Field(min_length=1, max_length=160)
    note: str = Field(default="", max_length=2000)


class ApproveBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_sha: str = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: str = Field(min_length=1, max_length=160)
    note: str = Field(default="", max_length=2000)
    reviewed_preparation: bool = Field(default=False, strict=True)


class RejectBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_sha: str = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: str = Field(min_length=1, max_length=160)
    reason: str = Field(min_length=1, max_length=1000)


class SubmitBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_sha: str = Field(pattern=r"^[a-f0-9]{64}$")
    payload: dict[str, Any]
    idempotency_key: str = Field(min_length=1, max_length=160)


def _fail(exc: ReleaseError) -> HTTPException:
    code = str(exc)
    return HTTPException(status_code=_STATUS.get(code, 400), detail=code)


def _principal(request: Request) -> tuple[str, str]:
    user = getattr(request.state, "workbench_user", None) or {}
    workspace_id = str(getattr(request.state, "workspace_id", "") or "")
    user_id = str(user.get("id") or "")
    if not workspace_id or not user_id:
        raise HTTPException(status_code=401, detail="authentication_required")
    return workspace_id, user_id


def _service(session: AsyncSession, *, for_submit: bool = False) -> ListingReleaseService:
    publisher = configured_publisher() if for_submit else DryRunPublisher()

    async def validate_preparation(release: Release) -> None:
        scope = (release.workspace_id, release.platform, release.store_ref, release.market)
        version = _authorization_version(*scope)
        mode = _publisher_mode()
        if mode in {"external", "ozon"}:
            issues = _external_draft_issues(*scope, release.frozen, mode)
            if issues:
                raise ReleaseError(issues[0])
            if not release.preparation:
                raise ReleaseError("listing_preparation_required")
        if release.preparation:
            if version != release.preparation.get("authorization_version"):
                raise ReleaseError("listing_write_not_authorized")
            seller_scope = _listing_seller_scope(*scope, mode)
            if seller_scope != release.preparation.get("ozon_seller_scope_sha256"):
                raise ReleaseError("listing_ozon_seller_scope_changed")
            issues, current = await inspect_listing_preparation(
                session,
                workspace_id=release.workspace_id,
                platform=release.platform,
                store_ref=release.store_ref,
                market=release.market,
                draft=release.frozen,
                pack=ListingPreparation.model_validate(release.preparation["input"]),
                authorization_version=version,
                lock_for_transition=True,
                ozon_seller_scope_sha256=seller_scope,
                ozon_public_image_base=_ozon_public_image_base(release.platform, mode),
                verify_ozon_public_images=for_submit,
            )
            if "listing_ozon_public_image_url_invalid" in issues:
                raise ReleaseError("listing_ozon_public_image_url_invalid")
            if issues or digest(current) != digest(release.preparation):
                raise ReleaseError("listing_preparation_changed")

    return ListingReleaseService(
        PgStore(session), publisher,
        validate_preparation=validate_preparation,
        validate_resolution=validate_resolution,
    )


def _authorization_version(workspace_id: str, platform: str, store_ref: str, market: str) -> str | None:
    settings = get_settings()
    configured = (
        settings.listing_write_workspace_id.strip(), settings.listing_write_platform.strip().lower(),
        settings.listing_write_store_ref.strip(), settings.listing_write_market.strip().upper(),
    )
    if all(configured) and configured == (workspace_id, platform, store_ref, market):
        return settings.listing_write_authorization_version.strip() or None
    return None


def _listing_target(workspace_id: str, publisher_mode: str) -> dict[str, str] | None:
    if publisher_mode not in {"ozon", "external"}:
        return None
    settings = get_settings()
    if not getattr(settings, "listing_writes_enabled", True):
        return None
    platform = settings.listing_write_platform.strip().lower()
    store_ref = settings.listing_write_store_ref.strip()
    market = settings.listing_write_market.strip().upper()
    if not _authorization_version(workspace_id, platform, store_ref, market):
        return None
    if publisher_mode == "external" and not settings.listing_publisher_token.strip():
        return None
    if publisher_mode == "ozon" and platform != "ozon":
        return None
    target = {"platform": platform, "store_ref": store_ref, "market": market}
    if platform == "ozon":
        try:
            read_credentials(workspace_id, store_ref=store_ref, market=market, settings=settings)
        except ReleaseError:
            return None
        currency = settings.listing_ozon_currency.strip().upper()
        if not re.fullmatch(r"[A-Z]{3}", currency):
            return None
        target["currency"] = currency
    return target


def _external_draft_issues(
    workspace_id: str, platform: str, store_ref: str, market: str,
    draft: dict[str, Any], publisher_mode: str,
) -> list[str]:
    target = _listing_target(workspace_id, publisher_mode)
    scope = {"platform": platform, "store_ref": store_ref, "market": market}
    if target is None or any(target[key] != value for key, value in scope.items()):
        return ["listing_write_not_authorized"]
    if platform == "ozon":
        return ozon_preflight_errors(draft, currency=target["currency"], require_submission_fields=True)
    return []


def _listing_seller_scope(workspace_id: str, platform: str, store_ref: str, market: str, mode: str) -> str | None:
    if platform != "ozon" or mode not in {"ozon", "external"}:
        return None
    client_id, _, base = read_credentials(workspace_id, store_ref=store_ref, market=market)
    return seller_scope_sha256(client_id, base)


def _ozon_public_image_base(platform: str, mode: str) -> str | None:
    settings = get_settings()
    if platform == "ozon" and mode in {"ozon", "external"} and settings.app_env.strip().lower() == "production":
        return settings.s3_public_base_url.strip()
    return None


async def _inspect_preparation(
    session: AsyncSession, workspace_id: str, body: ListingDraftBody, *, lock_for_transition: bool = False,
) -> tuple[list[str], dict[str, Any]]:
    if body.preparation is None:
        return ["listing_preparation_required"], {}
    platform, store_ref, market = body.platform.strip().lower(), body.store_ref.strip(), body.market.strip().upper()
    if not all((platform, store_ref, market)):
        return ["listing_preparation_target_required"], {}
    publisher_mode = _publisher_mode()
    if publisher_mode in {"external", "ozon"}:
        issues = _external_draft_issues(workspace_id, platform, store_ref, market, body.draft, publisher_mode)
        if issues:
            return issues, {}
    try:
        return await inspect_listing_preparation(
            session,
            workspace_id=workspace_id,
            platform=platform,
            store_ref=store_ref,
            market=market,
            draft=body.draft,
            pack=body.preparation,
            authorization_version=_authorization_version(workspace_id, platform, store_ref, market),
            lock_for_transition=lock_for_transition,
            ozon_seller_scope_sha256=_listing_seller_scope(workspace_id, platform, store_ref, market, publisher_mode),
            ozon_public_image_base=_ozon_public_image_base(platform, publisher_mode),
        )
    except ReleaseError:
        raise
    except (TypeError, ValueError) as exc:
        raise _fail(ReleaseError("invalid_draft")) from exc


def _publisher_mode() -> str:
    try:
        publisher = configured_publisher()
    except ReleaseError:
        return "unavailable"
    if isinstance(publisher, HTTPPublisher):
        return "external"
    if isinstance(publisher, UnavailablePublisher):
        return "unavailable"
    from app.commerce.ozon_publisher import OzonSellerPublisher

    if isinstance(publisher, OzonSellerPublisher):
        return "ozon"
    return "simulated"


@router.get("")
async def list_releases(
    request: Request,
    limit: int = Query(default=50, ge=1, le=100),
    focus_id: str | None = Query(default=None, min_length=1, max_length=36),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    try:
        items = await _service(session).list(workspace_id, limit, focus_id=focus_id)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    publisher_mode = _publisher_mode()
    target = _listing_target(workspace_id, publisher_mode)
    from urllib.parse import urlparse

    settings = get_settings()
    raw_media_base = str(getattr(settings, "s3_public_base_url", "") or "").strip()
    parsed_media = urlparse(raw_media_base)
    media_host = (parsed_media.hostname or "").lower()
    public_media_base = (
        raw_media_base.rstrip("/")
        if parsed_media.scheme == "https"
        and media_host
        and media_host not in {"localhost", "127.0.0.1", "minio"}
        else ""
    )
    return {
        "items": [item.public() for item in items],
        "count": len(items),
        "publisher_mode": publisher_mode,
        "external_execution_allowed": target is not None,
        "listing_writes_enabled": getattr(settings, "listing_writes_enabled", True),
        "submission_target": target,
        "requires_preparation": publisher_mode != "simulated",
        "public_media_base_url": public_media_base,
    }


class PreflightBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: str = Field(default="ozon", max_length=32)
    store_ref: str | None = Field(default=None, max_length=120)
    market: str | None = Field(default=None, max_length=16)
    draft: dict[str, Any] = Field(default_factory=dict)


@router.post("/preflight")
async def preflight(body: PreflightBody, request: Request) -> dict[str, Any]:
    """提交前预检：不联网、不需要凭据，只按目标平台必填项逐条检查。"""
    workspace_id, _ = _principal(request)
    platform = body.platform.strip().lower()
    if platform != "ozon":
        return {
            "ok": False,
            "platform": platform,
            "errors": ["listing_publisher_platform_unsupported"],
        }
    mode = _publisher_mode()
    if mode in {"external", "ozon"}:
        target = _listing_target(workspace_id, mode) or {}
        errors = _external_draft_issues(
            workspace_id, platform,
            (body.store_ref if body.store_ref is not None else target.get("store_ref", "")).strip(),
            (body.market if body.market is not None else target.get("market", "")).strip().upper(),
            body.draft, mode,
        )
    else:
        errors = ozon_preflight_errors(body.draft)
    return {"ok": not errors, "platform": platform, "errors": errors}


@router.post("/preparation")
async def preflight_preparation(
    body: ListingDraftBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    issues, preparation = await _inspect_preparation(session, workspace_id, body)
    return {
        "status": "HOLD" if issues else "READY_FOR_REVIEW",
        "issues": issues,
        "media": preparation.get("media", []),
        "marketplace_writes": False,
    }


@router.post("/freeze")
async def freeze(
    body: FreezeBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)

    async def prepare() -> dict[str, Any]:
        issues, preparation = await _inspect_preparation(session, workspace_id, body, lock_for_transition=True)
        if issues:
            raise HTTPException(status_code=409, detail={"code": "listing_preparation_hold", "issues": issues})
        return preparation

    needs_preparation = body.preparation is not None or _publisher_mode() != "simulated"
    try:
        release = await _service(session).freeze(
            workspace_id=workspace_id,
            actor_id=user_id,
            platform=body.platform,
            store_ref=body.store_ref,
            market=body.market,
            draft=body.draft,
            idempotency_key=body.idempotency_key,
            note=body.note,
            preparation_input=body.preparation.model_dump(mode="json", by_alias=True) if body.preparation else None,
            prepare=prepare if needs_preparation else None,
        )
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return release.public()


@router.post("/{release_id}/approve")
async def approve(
    release_id: str,
    body: ApproveBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)
    try:
        release = await _service(session).approve(
            workspace_id,
            release_id,
            actor_id=user_id,
            expected_sha=body.expected_sha,
            idempotency_key=body.idempotency_key,
            note=body.note,
            reviewed_preparation=body.reviewed_preparation,
        )
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return release.public()


@router.post("/{release_id}/reject")
async def reject(
    release_id: str,
    body: RejectBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)
    try:
        release = await _service(session).reject(
            workspace_id,
            release_id,
            actor_id=user_id,
            expected_sha=body.expected_sha,
            idempotency_key=body.idempotency_key,
            reason=body.reason,
        )
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return release.public()


class ResolveBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: str = Field(min_length=1, max_length=16)
    idempotency_key: str = Field(min_length=1, max_length=160)
    external_ref: str = Field(default="", max_length=200)
    note: str = Field(default="", max_length=1000)


class OzonLookupBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(default="", max_length=120)
    limit: int = Field(default=20, ge=1, le=50)


class OzonAttributesBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    description_category_id: int = Field(gt=0)
    type_id: int = Field(gt=0)
    required_only: bool = True


class OzonAttributeValuesBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    description_category_id: int = Field(gt=0)
    type_id: int = Field(gt=0)
    attribute_id: int = Field(gt=0)
    query: str = Field(default="", max_length=120)
    limit: int = Field(default=20, ge=1, le=50)


@router.post("/ozon/lookup")
async def ozon_lookup(
    body: OzonLookupBody,
    request: Request,
) -> dict[str, Any]:
    """只读查询 Ozon 类目/类型 id，帮运营补齐冻结前的 description_category_id 与 type_id。"""
    from app.commerce.ozon_publisher import fetch_type_rows, search_type_rows

    workspace_id, _ = _principal(request)
    try:
        client_id, api_key, base_url = read_credentials(workspace_id)
        rows = await fetch_type_rows(client_id, api_key, base_url)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    matches = search_type_rows(rows, body.query, body.limit)
    return {
        "query": body.query,
        "total_types": len(rows),
        "count": len(matches),
        "items": matches,
        "marketplace_writes": False,
        "platform": "ozon",
        "publisher_mode": _publisher_mode(),
    }


@router.post("/ozon/attributes")
async def ozon_attributes(
    body: OzonAttributesBody,
    request: Request,
) -> dict[str, Any]:
    """只读查询 Ozon 指定类目的必填/全部属性定义。"""
    from app.commerce.ozon_publisher import fetch_category_attributes

    workspace_id, _ = _principal(request)
    try:
        client_id, api_key, base_url = read_credentials(workspace_id)
        all_items = await fetch_category_attributes(
            client_id,
            api_key,
            body.description_category_id,
            body.type_id,
            base_url,
            required_only=False,
        )
    except ReleaseError as exc:
        raise _fail(exc) from exc
    items = [item for item in all_items if item["is_required"]] if body.required_only else all_items
    return {
        "description_category_id": body.description_category_id,
        "type_id": body.type_id,
        "required_only": body.required_only,
        "total": len(all_items),
        "count": len(items),
        "items": items,
        "marketplace_writes": False,
        "platform": "ozon",
    }


@router.post("/ozon/attribute-values")
async def ozon_attribute_values(
    body: OzonAttributeValuesBody,
    request: Request,
) -> dict[str, Any]:
    """只读查询 Ozon 类目属性可选字典值，供前端属性编辑器下拉回填。"""
    from app.commerce.ozon_publisher import fetch_attribute_values

    workspace_id, _ = _principal(request)
    try:
        client_id, api_key, base_url = read_credentials(workspace_id)
        items = await fetch_attribute_values(
            client_id,
            api_key,
            body.description_category_id,
            body.type_id,
            body.attribute_id,
            query=body.query,
            limit=body.limit,
            base_url=base_url,
        )
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return {
        "attribute_id": body.attribute_id,
        "query": body.query,
        "count": len(items),
        "items": items,
        "marketplace_writes": False,
        "platform": "ozon",
    }


@router.post("/{release_id}/resolve")
async def resolve(
    release_id: str,
    body: ResolveBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """人工核实后把 UNKNOWN 落成 CONFIRMED / REJECTED；系统不会自动重发。"""
    workspace_id, user_id = _principal(request)
    try:
        release = await _service(session).resolve(
            workspace_id,
            release_id,
            actor_id=user_id,
            resolved_status=body.status,
            idempotency_key=body.idempotency_key,
            external_ref=body.external_ref,
            note=body.note,
        )
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return release.public()


@router.post("/{release_id}/submit")
async def submit(
    release_id: str,
    body: SubmitBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)
    try:
        if not getattr(get_settings(), "listing_writes_enabled", True):
            raise ReleaseError("listing_writes_paused")
        release = await _service(session, for_submit=True).submit(
            workspace_id,
            release_id,
            actor_id=user_id,
            expected_sha=body.expected_sha,
            payload=body.payload,
            idempotency_key=body.idempotency_key,
        )
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return release.public()


@router.get("/{release_id}")
async def get_release(
    release_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    try:
        release = await _service(session).refresh(workspace_id, release_id)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return release.public()


@router.get("/{release_id}/refresh")
async def refresh(
    release_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """Read-only reconciliation endpoint; never resubmits an UNKNOWN result."""
    return await get_release(release_id, request, session)


@router.post("/{release_id}/ozon-readback")
async def ozon_readback(
    release_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """Record an Ozon identity observation against the current frozen release."""
    workspace_id, user_id = _principal(request)
    try:
        release = await _service(session).refresh(workspace_id, release_id)
        if release.platform != "ozon":
            raise ReleaseError("listing_publisher_platform_unsupported")
        if release.submission_in_progress:
            raise ReleaseError("listing_release_submission_in_progress")
        if (release.attempts < 1 and not release.restored_submission_pending) or release.status not in {
            STATUS_SUBMITTING, STATUS_UNKNOWN, STATUS_CONFIRMED, STATUS_REJECTED,
        }:
            raise ReleaseError("listing_release_state_invalid")
        if not release.offer_id:
            raise ReleaseError("listing_ozon_offer_id_missing")
        credentials = read_release_credentials(release)
        observation = await observe(release, credentials, user_id)
        saved = await PgStore(session).record_readback(release, observation)
        if saved is None:
            raise ReleaseError("listing_release_conflict")
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return {"release_id": saved.id, "readback": saved.readback, "marketplace_writes": False}


@router.get("/{release_id}/ozon-card")
async def ozon_card(
    release_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """Read card attributes and picture results for the independently matched Ozon product."""
    from app.commerce.ozon_publisher import fetch_ozon_product_card

    workspace_id, _ = _principal(request)
    try:
        release = await _service(session).refresh(workspace_id, release_id)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    if release.platform != "ozon":
        raise HTTPException(status_code=409, detail="listing_publisher_platform_unsupported")
    frozen = release.frozen or {}
    raw_offer_id = frozen.get("offer_id")
    offer_id = raw_offer_id.strip() if isinstance(raw_offer_id, str) else ""
    if not offer_id:
        raise HTTPException(status_code=400, detail="listing_ozon_offer_id_missing")
    try:
        credentials = read_release_credentials(release)
        client_id, api_key, base_url = credentials
        card = await fetch_ozon_product_card(client_id, api_key, offer_id, base_url=base_url)
        pictures = await observe_pictures(release, credentials, card)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return {
        "release_id": release.id,
        "offer_id": offer_id,
        "images_manual": frozen.get("images_manual") is True,
        "card": card,
        "pictures": pictures,
        "marketplace_writes": False,
        "platform": "ozon",
    }
