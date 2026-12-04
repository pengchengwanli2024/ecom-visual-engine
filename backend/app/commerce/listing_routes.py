"""Authenticated listing release endpoints."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import (
    DryRunPublisher,
    HTTPPublisher,
    ListingReleaseService,
    ReleaseError,
    UnavailablePublisher,
    configured_publisher,
)
from app.database import get_db_session

router = APIRouter(prefix="/api/commerce/listing", tags=["commerce-listing"])

_STATUS = {
    "listing_release_not_found": 404,
    "listing_release_idempotency_conflict": 409,
    "listing_release_integrity_failed": 409,
    "listing_release_state_invalid": 409,
    "listing_release_conflict": 409,
    "listing_release_unknown_requires_refresh": 409,
    "listing_release_self_approval": 403,
    "listing_release_approval_expired": 409,
    "listing_release_result_persist_failed": 503,
    "listing_publisher_not_configured": 503,
    "listing_publisher_https_required": 503,
    "listing_publisher_platform_unsupported": 409,
    "listing_ozon_credentials_missing": 503,
    "listing_ozon_offer_id_missing": 400,
    "listing_ozon_title_missing": 400,
    "listing_ozon_price_invalid": 400,
    "listing_ozon_currency_invalid": 400,
    "listing_ozon_description_category_id_missing": 400,
    "listing_ozon_type_id_missing": 400,
    "listing_ozon_images_required": 400,
    "listing_ozon_https_images_required": 400,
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
}


class FreezeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: str = Field(min_length=1, max_length=32)
    store_ref: str = Field(min_length=1, max_length=120)
    market: str = Field(min_length=2, max_length=16)
    draft: dict[str, Any]
    idempotency_key: str = Field(min_length=1, max_length=160)
    note: str = Field(default="", max_length=2000)


class ApproveBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_sha: str = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: str = Field(min_length=1, max_length=160)
    note: str = Field(default="", max_length=2000)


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
    return ListingReleaseService(PgStore(session), publisher)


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
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, _ = _principal(request)
    try:
        items = await _service(session).list(workspace_id, limit)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    publisher_mode = _publisher_mode()
    return {
        "items": [item.public() for item in items],
        "count": len(items),
        "publisher_mode": publisher_mode,
        "external_execution_allowed": publisher_mode in {"external", "ozon"},
    }


class PreflightBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: str = Field(default="ozon", max_length=32)
    draft: dict[str, Any] = Field(default_factory=dict)


@router.post("/preflight")
async def preflight(body: PreflightBody, request: Request) -> dict[str, Any]:
    """提交前预检：不联网、不需要凭据，只按目标平台必填项逐条检查。"""
    _principal(request)
    if body.platform != "ozon":
        return {
            "ok": False,
            "platform": body.platform,
            "errors": ["listing_publisher_platform_unsupported"],
        }
    from app.commerce.ozon_publisher import ozon_preflight_errors

    errors = ozon_preflight_errors(body.draft)
    return {"ok": not errors, "platform": body.platform, "errors": errors}


@router.post("/freeze")
async def freeze(
    body: FreezeBody,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace_id, user_id = _principal(request)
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


def _ozon_credentials() -> tuple[str, str, str]:
    from app.config import get_settings

    settings = get_settings()
    client_id = str(getattr(settings, "listing_ozon_client_id", "") or "").strip()
    api_key = str(getattr(settings, "listing_ozon_api_key", "") or "").strip()
    if not client_id or not api_key:
        raise HTTPException(status_code=503, detail="listing_ozon_credentials_missing")
    base_url = str(getattr(settings, "listing_ozon_base_url", "") or "https://api-seller.ozon.ru")
    return client_id, api_key, base_url


@router.post("/ozon/lookup")
async def ozon_lookup(
    body: OzonLookupBody,
    request: Request,
) -> dict[str, Any]:
    """只读查询 Ozon 类目/类型 id，帮运营补齐冻结前的 description_category_id 与 type_id。"""
    from app.commerce.ozon_publisher import fetch_type_rows, search_type_rows

    _principal(request)
    client_id, api_key, base_url = _ozon_credentials()
    try:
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

    _principal(request)
    client_id, api_key, base_url = _ozon_credentials()
    try:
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

    _principal(request)
    client_id, api_key, base_url = _ozon_credentials()
    try:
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


@router.get("/{release_id}/ozon-card")
async def ozon_card(
    release_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """只读读取 Ozon 后台商品卡当前图片与尺寸重量状态，辅助核对手动传图。"""
    from app.commerce.ozon_publisher import fetch_ozon_product_card

    workspace_id, _ = _principal(request)
    try:
        release = await _service(session).refresh(workspace_id, release_id)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    if release.platform != "ozon":
        raise HTTPException(status_code=409, detail="listing_publisher_platform_unsupported")
    frozen = release.frozen or {}
    offer_id = str(frozen.get("offer_id") or frozen.get("sku") or "").strip()
    if not offer_id:
        raise HTTPException(status_code=400, detail="listing_ozon_offer_id_missing")
    client_id, api_key, base_url = _ozon_credentials()
    try:
        card = await fetch_ozon_product_card(client_id, api_key, offer_id, base_url=base_url)
    except ReleaseError as exc:
        raise _fail(exc) from exc
    return {
        "release_id": release.id,
        "offer_id": offer_id,
        "images_manual": bool(frozen.get("images_manual")),
        "card": card,
        "marketplace_writes": False,
        "platform": "ozon",
    }
