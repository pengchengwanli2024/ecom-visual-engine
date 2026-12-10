"""Approval and reconciliation for independent Ozon price changes."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import (
    OZON_PRICE_OPERATION, STATUS_CONFIRMED, STATUS_UNKNOWN,
    ListingReleaseService, Release, ReleaseError, UnavailablePublisher,
)
from app.commerce.listing_routes import ApproveBody, RejectBody, _fail, _principal
from app.commerce.ozon_prices import OzonPricePublisher, freeze_ozon_price
from app.commerce.ozon_readback import read_credentials, read_release_credentials
from app.config import get_settings, usable_secret
from app.database import get_db_session

router = APIRouter(prefix="/api/commerce/ozon-prices", tags=["commerce-ozon-prices"])


class QuoteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    listing_id: str = Field(min_length=1, max_length=36)


class FreezePriceBody(QuoteBody):
    expected_price: str = Field(min_length=1, max_length=32, strict=True)
    new_price: str = Field(min_length=1, max_length=32, strict=True)
    idempotency_key: str = Field(min_length=1, max_length=160)
    note: str = Field(default="", max_length=2000)


class SubmitPriceBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_sha: str = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: str = Field(min_length=1, max_length=160)


class ResolvePriceBody(SubmitPriceBody):
    note: str = Field(default="", max_length=1000)


def _price_version() -> str | None:
    settings = get_settings()
    version = settings.listing_ozon_price_authorization_version
    if settings.listing_writes_enabled and settings.listing_ozon_price_writes_enabled and usable_secret(version):
        return version.strip()
    return None


def _seller(credentials: tuple[str, str, str]) -> OzonPricePublisher:
    return OzonPricePublisher(*credentials, get_settings().listing_ozon_currency.strip().upper())


@dataclass(frozen=True)
class CatalogPriceTarget:
    listing: Release
    product: dict[str, str]
    seller: OzonPricePublisher

    @property
    def product_id(self) -> str:
        return self.product["platform_product_id"]

    async def read(self) -> dict[str, str]:
        return await self.seller.read_price(self.listing.offer_id, self.product_id)


async def _catalog_target(session: AsyncSession, workspace: str, listing_id: str) -> CatalogPriceTarget:
    catalog = PgStore(session)
    listing = await catalog.get(workspace, listing_id)
    if listing is None:
        raise ReleaseError("listing_release_not_found")
    if listing.platform != "ozon" or listing.market != "RU" or listing.status != STATUS_CONFIRMED:
        raise ReleaseError("ozon_price_catalog_unverified")
    seller = _seller(read_release_credentials(listing))
    identity = (listing.result.get("resolution_evidence") or {}).get("identity") or {}
    if identity.get("seller_scope_sha256") != seller.seller_scope:
        raise ReleaseError("ozon_price_catalog_unverified")
    links, _ = await catalog.ozon_catalog_associations(workspace, listing.store_ref, "seller_offer_id", [listing.offer_id])
    product = links.get(listing.offer_id)
    if not product or product["release_id"] != listing.id:
        raise ReleaseError("ozon_price_catalog_unverified")
    return CatalogPriceTarget(listing, product, seller)


def _ledger(session: AsyncSession) -> PgStore:
    return PgStore(session, operation_kind=OZON_PRICE_OPERATION)


def _price_public(release: Release) -> dict[str, Any]:
    public = release.public()
    public.pop("frozen")
    item = release.frozen["request"]["prices"][0]
    public["offer_id"] = release.offer_id
    public["product_id"] = release.price_product_id
    public["new_price"] = item["price"]
    public["currency_code"] = item["currency_code"]
    return public


def _price_service(
    session: AsyncSession, *, dispatch_seller: OzonPricePublisher | None = None,
) -> ListingReleaseService:
    ledger = _ledger(session)

    async def validate_preparation(release: Release) -> None:
        preparation = release.preparation or {}
        version = _price_version()
        if not version or preparation.get("authorization_version") != version:
            raise ReleaseError("ozon_price_writes_not_authorized")
        if dispatch_seller:
            await ledger.lock_dispatch_scope(release.workspace_id, release.platform, release.store_ref, release.market)
        target = await _catalog_target(session, release.workspace_id, preparation["listing_id"])
        if (
            target.listing.offer_id != release.offer_id
            or target.listing.store_ref != release.store_ref
            or target.product_id != release.price_product_id
            or target.seller.seller_scope != preparation.get("ozon_seller_scope_sha256")
            or (dispatch_seller and dispatch_seller.seller_scope != target.seller.seller_scope)
        ):
            raise ReleaseError("ozon_price_catalog_unverified")
        observed = await target.read()
        expected = preparation["before"]
        if (
            observed["price"] != expected["price"]
            or observed["currency_code"] != expected["currency_code"]
            or (dispatch_seller and observed["currency_code"] != dispatch_seller.currency)
        ):
            raise ReleaseError("ozon_price_baseline_changed")

    async def validate_resolution(release: Release, status: str, external_ref: str) -> dict[str, Any]:
        saved = (release.readback or {}).get("latest") or {}
        if (
            status != STATUS_CONFIRMED or external_ref != release.price_product_id
            or saved.get("status") != "MATCHED" or saved.get("release_id") != release.id
            or saved.get("preview_sha256") != release.preview_sha256
        ):
            raise ReleaseError("ozon_price_readback_required")
        observed = await _observe(release)
        if observed["status"] != "MATCHED":
            raise ReleaseError("ozon_price_readback_required")
        return {"price": observed}

    return ListingReleaseService(
        ledger, dispatch_seller or UnavailablePublisher(), operation_kind=OZON_PRICE_OPERATION,
        validate_preparation=validate_preparation, validate_resolution=validate_resolution,
    )


async def _observe(release: Release) -> dict[str, str]:
    seller = _seller(read_release_credentials(release))
    observed = await seller.read_price(release.offer_id, release.price_product_id)
    item = release.frozen["request"]["prices"][0]
    matches = observed["price"] == item["price"] and observed["currency_code"] == item["currency_code"]
    return {
        **observed, "status": "MATCHED" if matches else "MISMATCH",
        "release_id": release.id, "preview_sha256": release.preview_sha256,
    }


@router.get("")
async def list_price_releases(
    request: Request, limit: int = Query(default=50, ge=1, le=100),
    focus_id: str | None = Query(default=None, min_length=1, max_length=36),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, _ = _principal(request)
    settings = get_settings()
    enabled = bool(
        _price_version() and workspace == settings.listing_write_workspace_id.strip()
        and settings.listing_write_platform.lower().strip() == "ozon"
        and settings.listing_write_market.upper().strip() == "RU"
        and settings.listing_write_store_ref.strip()
        and settings.listing_ozon_client_id.strip() and settings.listing_ozon_api_key.strip()
    )
    releases = await _price_service(session).list(workspace, limit, focus_id=focus_id)
    return {"items": [_price_public(release) for release in releases], "writes_enabled": enabled}


@router.post("/quote")
async def quote_price(
    body: QuoteBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, _ = _principal(request)
    try:
        target = await _catalog_target(session, workspace, body.listing_id)
        return {"listing_id": target.listing.id, "store_ref": target.listing.store_ref, **await target.read()}
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/freeze")
async def freeze_price(
    body: FreezePriceBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        version = _price_version()
        if not version:
            raise ReleaseError("ozon_price_writes_not_authorized")
        target = await _catalog_target(session, workspace, body.listing_id)
        args = (target.listing.offer_id, target.product_id)
        baseline = freeze_ozon_price(*args, body.expected_price, target.seller.currency)["request"]["prices"][0]["price"]
        frozen = freeze_ozon_price(*args, body.new_price, target.seller.currency)
        if baseline == frozen["request"]["prices"][0]["price"]:
            raise ReleaseError("ozon_price_unchanged")

        async def prepare() -> dict[str, Any]:
            observed = await target.read()
            if observed["price"] != baseline:
                raise ReleaseError("ozon_price_baseline_changed")
            return {
                "listing_id": target.listing.id, "sku_id": target.product["sku_id"],
                "product_id": target.product_id, "before": observed,
                "authorization_version": version, "ozon_seller_scope_sha256": target.seller.seller_scope,
            }

        release = await _price_service(session).freeze(
            workspace_id=workspace, actor_id=actor, platform="ozon", market="RU", store_ref=target.listing.store_ref,
            draft=frozen, note=body.note, idempotency_key=body.idempotency_key,
            preparation_input={"listing_id": target.listing.id, "before_price": baseline}, prepare=prepare,
        )
        return _price_public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/approve")
async def approve_price(
    release_id: str, body: ApproveBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        release = await _price_service(session).approve(
            workspace, release_id, actor_id=actor, expected_sha=body.expected_sha,
            idempotency_key=body.idempotency_key, note=body.note, reviewed_preparation=body.reviewed_preparation,
        )
        return _price_public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/reject")
async def reject_price(
    release_id: str, body: RejectBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        release = await _price_service(session).reject(
            workspace, release_id, actor_id=actor, expected_sha=body.expected_sha,
            idempotency_key=body.idempotency_key, reason=body.reason,
        )
        return _price_public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/submit")
async def submit_price(
    release_id: str, body: SubmitPriceBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        stored = await _price_service(session).refresh(workspace, release_id)
        seller = _seller(read_release_credentials(stored))
        release = await _price_service(session, dispatch_seller=seller).submit(
            workspace, release_id, actor_id=actor, expected_sha=body.expected_sha,
            payload=stored.frozen, idempotency_key=body.idempotency_key,
        )
        return _price_public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/price-readback")
async def read_price_release(
    release_id: str, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, _ = _principal(request)
    try:
        release = await _price_service(session).refresh(workspace, release_id)
        if release.submission_in_progress:
            raise ReleaseError("listing_release_submission_in_progress")
        if release.effective_status != STATUS_UNKNOWN:
            raise ReleaseError("listing_release_state_invalid")
        observation = await _observe(release)
        saved = await _ledger(session).record_readback(release, observation)
        if saved is None:
            raise ReleaseError("listing_release_conflict")
        return _price_public(saved)
    except ReleaseError as exc:
        raise _fail(exc) from exc


@router.post("/{release_id}/resolve")
async def resolve_price(
    release_id: str, body: ResolvePriceBody, request: Request, session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    workspace, actor = _principal(request)
    try:
        service = _price_service(session)
        stored = await service.refresh(workspace, release_id)
        if stored.preview_sha256 != body.expected_sha:
            raise ReleaseError("listing_release_integrity_failed")
        if actor == stored.created_by:
            raise ReleaseError("listing_release_self_approval")
        release = await service.resolve(
            workspace, release_id, actor_id=actor, resolved_status=STATUS_CONFIRMED,
            external_ref=stored.price_product_id, idempotency_key=body.idempotency_key, note=body.note,
        )
        return _price_public(release)
    except ReleaseError as exc:
        raise _fail(exc) from exc
