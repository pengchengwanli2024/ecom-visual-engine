"""Verify listing evidence against the candidate SKU and exact marketplace draft."""

from __future__ import annotations

import hashlib
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator
from sqlalchemy import Select, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_release import ReleaseError, digest
from app.commerce.platform_adapters import (
    FIVE_PLATFORMS,
    normalize_platform,
    preflight_platform_draft,
    prepare_platform_draft_bundle,
)
from app.commerce.public_listing_media import LISTING_IMAGE_MAX_BYTES, is_canonical_public_image, verify_public_images
from app.models import SkuArtifact, SkuProject
from app.services.delivery_profiles import DELIVERY_PROFILES, DeliveryMediaMismatch, verify_delivery_media
from app.services.media_review import approved_media, artifact_media_submitter, managed_media_identity, reference_sha256
from app.services.render_history import RENDER_HISTORY_ARTIFACT
from app.services.storage import load_binary_ref

Ref = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=6000)]
Sha = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SourceRecord(StrictModel):
    source_id: Ref
    source_ref: Text
    source_version: Ref
    content_sha256: Sha
    observed_at: AwareDatetime


class Candidate(StrictModel):
    sku_id: Ref
    candidate_sku: Ref


class Evidence(SourceRecord):
    id: Ref
    statement: Text


class Quote(SourceRecord):
    id: Ref
    supplier_ref: Ref
    currency: Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]
    unit_price: Annotated[str, StringConstraints(pattern=r"^(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,4})?$")]

    @field_validator("unit_price")
    @classmethod
    def require_positive_price(cls, value: str) -> str:
        if Decimal(value) <= 0:
            raise ValueError("quote price must be positive")
        return value


class Translation(SourceRecord):
    id: Ref
    target_lang: Ref
    source_text: Text
    source_text_sha256: Sha
    text: Text


class Fact(StrictModel):
    id: Ref
    statement: Text
    evidence_ids: list[Ref] = Field(min_length=1, max_length=20)


class Claim(StrictModel):
    id: Ref
    statement: Text
    fact_ids: list[Ref] = Field(min_length=1, max_length=20)


class FieldEvidence(StrictModel):
    id: Ref
    text: Text
    claim_ids: list[Ref] = Field(min_length=1, max_length=20)
    translation_ids: list[Ref] = Field(default_factory=list, max_length=20)


class Lineage(StrictModel):
    facts: list[Fact] = Field(max_length=50)
    claims: list[Claim] = Field(max_length=50)
    fields: list[FieldEvidence] = Field(max_length=50)


class Check(StrictModel):
    status: Literal["verified", "pending", "rejected"]
    evidence_ids: list[Ref] = Field(default_factory=list, max_length=20)


class Verification(StrictModel):
    rights: Check
    physical_goods: Check


class PlatformObservation(SourceRecord):
    platform_sku: Ref


class ListingPreparation(StrictModel):
    schema_version: Literal["ecomflow-listing-prep-v1"] = Field(alias="schema")
    candidate: Candidate
    offer_id: Ref
    platform_observation: PlatformObservation | None = None
    evidence: list[Evidence] = Field(max_length=50)
    supplier_quotes: list[Quote] = Field(max_length=20)
    translations: list[Translation] = Field(max_length=50)
    lineage: Lineage
    verification: Verification
    artifact_ids: list[Ref] = Field(max_length=15)


def _sha(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def preparation_issues(pack: ListingPreparation, draft: dict[str, Any], *, platform: str) -> list[str]:
    issues = []
    if pack.candidate.candidate_sku != draft.get("sku"):
        issues.append("candidate_sku_mismatch")
    if pack.offer_id != draft.get("offer_id"):
        issues.append("offer_id_mismatch")
    platform_sku = draft.get("platform_sku")
    observation = pack.platform_observation
    if platform_sku is not None and (observation is None or observation.platform_sku != str(platform_sku)):
        issues.append("platform_sku_unverified")
    if len({row.source_id.casefold() for row in pack.evidence}) < 2 or len(
        {row.content_sha256 for row in pack.evidence}
    ) < 2:
        issues.append("independent_evidence_required")
    if len({row.supplier_ref.casefold() for row in pack.supplier_quotes}) < 2 or len(
        {row.content_sha256 for row in pack.supplier_quotes}
    ) < 2:
        issues.append("independent_quotes_required")

    evidence = {row.id for row in pack.evidence}
    facts = {row.id for row in pack.lineage.facts}
    claims = {row.id for row in pack.lineage.claims}
    translations = {row.id: row for row in pack.translations}
    fields = {row.id: row for row in pack.lineage.fields}
    groups = (
        pack.evidence, pack.supplier_quotes, pack.lineage.facts, pack.lineage.claims,
        pack.translations, pack.lineage.fields,
    )
    if any(len({row.id for row in rows}) != len(rows) for rows in groups):
        issues.append("duplicate_evidence_id")
    if any(set(row.evidence_ids) - evidence for row in pack.lineage.facts) or any(
        set(row.fact_ids) - facts for row in pack.lineage.claims
    ):
        issues.append("lineage_reference_missing")
    if any(_sha(row.source_text.encode("utf-8")) != row.source_text_sha256 for row in pack.translations):
        issues.append("translation_source_mismatch")

    required_fields = {"title": draft.get("title"), "description": draft.get("description")}
    selling_points = draft.get("selling_points")
    if isinstance(selling_points, list):
        required_fields.update({f"selling_points.{index}": value for index, value in enumerate(selling_points)})
    target_lang = str(draft.get("target_language") or "").lower()
    if platform == "ozon" and target_lang != "ru":
        issues.append("ozon_russian_copy_required")
    if platform == "ozon" and "name" in draft and draft["name"] != draft.get("title"):
        issues.append("ozon_title_name_mismatch")
    for name, value in required_fields.items():
        field = fields.get(name)
        if not field or field.text != value or set(field.claim_ids) - claims:
            issues.append(f"field_unverified:{name}")
            continue
        references = [translations.get(item) for item in field.translation_ids]
        if None in references or (references and not any(
            item and item.text == field.text and item.target_lang.lower() == target_lang for item in references
        )) or (platform == "ozon" and not references):
            issues.append(f"translation_unverified:{name}")

    for kind, check in (
        ("rights", pack.verification.rights), ("physical_goods", pack.verification.physical_goods)
    ):
        if check.status != "verified" or not check.evidence_ids or set(check.evidence_ids) - evidence:
            issues.append(f"verification_pending:{kind}")
    return issues


async def _lock_current_media(
    session: AsyncSession, sku_query: Select, artifact_query: Select, sku: SkuProject, artifacts: list[SkuArtifact],
) -> bool:
    expected = sorted((row.id, row.artifact_type, row.url, row.media_review, row.meta_json) for row in artifacts)
    # Keep the rows stable from the final comparison to the ledger commit. A
    # concurrent editor may already hold one of these locks, so fail without
    # waiting instead of holding one lock while waiting for another.
    try:
        current = (await session.execute(
            artifact_query.with_only_columns(
                SkuArtifact.id, SkuArtifact.artifact_type, SkuArtifact.url, SkuArtifact.media_review, SkuArtifact.meta_json,
            ).order_by(SkuArtifact.id).with_for_update(read=True, nowait=True)
        )).all()
        current_sku = (await session.execute(
            sku_query.with_only_columns(SkuProject.sku_code, SkuProject.source_images)
            .with_for_update(read=True, nowait=True)
        )).one_or_none()
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != "55P03":
            raise
        await session.rollback()
        raise ReleaseError("listing_preparation_busy") from exc
    return (
        [tuple(row) for row in current] == expected and current_sku is not None
        and current_sku[0] == sku.sku_code
        and (current_sku[1] or [""])[0] == (sku.source_images or [""])[0]
    )


async def inspect_listing_preparation(
    session: AsyncSession,
    *,
    workspace_id: str,
    platform: str,
    store_ref: str,
    market: str,
    draft: dict[str, Any],
    pack: ListingPreparation,
    authorization_version: str | None,
    lock_for_transition: bool = False,
    ozon_seller_scope_sha256: str | None = None,
    ozon_public_image_base: str | None = None,
    verify_ozon_public_images: bool = False,
) -> tuple[list[str], dict[str, Any]]:
    issues = preparation_issues(pack, draft, platform=platform)
    sku_query = select(SkuProject).where(
        SkuProject.workspace_id == workspace_id,
        SkuProject.id == pack.candidate.sku_id,
    )
    sku = await session.scalar(sku_query)
    if not sku or sku.sku_code != pack.candidate.candidate_sku:
        return [*issues, "candidate_not_found"], {}

    if not pack.artifact_ids or len(set(pack.artifact_ids)) != len(pack.artifact_ids):
        return [*issues, "unique_artifacts_required"], {}
    artifact_query = select(SkuArtifact).where(
        SkuArtifact.workspace_id == workspace_id,
        SkuArtifact.sku_id == pack.candidate.sku_id,
        SkuArtifact.id.in_(pack.artifact_ids),
    )
    rows = list(await session.scalars(artifact_query))
    by_id = {row.id: row for row in rows}
    source_hash = await reference_sha256((sku.source_images or [""])[0], workspace_id)
    media = []
    media_ids = []
    for artifact_id in pack.artifact_ids:
        row = by_id.get(artifact_id)
        if row is not None and row.artifact_type == RENDER_HISTORY_ARTIFACT:
            issues.append(f"artifact_historical:{artifact_id}")
            continue
        identity = managed_media_identity(row.url, workspace_id) if row is not None else None
        # Only the filesystem or the current workspace's object bucket may
        # supply frozen media. A URL recorded in a row is not proof of ownership.
        loaded = await load_binary_ref(row.url, max_bytes=LISTING_IMAGE_MAX_BYTES) if identity else None
        if not loaded or not loaded[0] or not loaded[1].startswith("image/"):
            issues.append(f"artifact_unavailable:{artifact_id}")
            continue
        sha = _sha(loaded[0])
        if not approved_media(
            row.media_review, source_sha256=source_hash, output_sha256=sha,
            submitted_by=artifact_media_submitter(row.artifact_type, row.meta_json),
        ):
            issues.append(f"artifact_review_required:{artifact_id}")
            continue
        media_ids.append(identity)
        if platform == "ozon":
            try:
                await verify_delivery_media(DELIVERY_PROFILES["ozon_images"], loaded[0])
            except DeliveryMediaMismatch:
                issues.append(f"artifact_ozon_format_invalid:{artifact_id}")
                continue
        media.append({
            "artifact_id": artifact_id, "content_sha256": sha, "mime": loaded[1],
            "review_id": row.media_review["id"], "source_sha256": source_hash,
        })

    public_images = []
    if draft.get("images_manual") is not True:
        images = draft.get("images")
        image_ids = (
            [managed_media_identity(url, workspace_id) if isinstance(url, str) else None for url in images]
            if isinstance(images, list) else []
        )
        if image_ids != media_ids or None in image_ids or not image_ids:
            issues.append("draft_images_mismatch")
        elif ozon_public_image_base is not None and not issues:
            if not all(is_canonical_public_image(url, ozon_public_image_base, key) for url, key in zip(images, media_ids)):
                issues.append("listing_ozon_public_image_url_invalid")
            else:
                public_images = [(url, item["content_sha256"]) for url, item in zip(images, media, strict=True)]
    elif draft.get("images"):
        issues.append("manual_images_conflict")

    if issues:
        return issues, {}
    if verify_ozon_public_images and public_images:
        await verify_public_images(public_images)
    if lock_for_transition and not await _lock_current_media(session, sku_query, artifact_query, sku, rows):
        raise ReleaseError("listing_preparation_changed")
    return [], {
        "schema": "ecomflow-frozen-listing-prep-v1",
        "scope": {
            "workspace_id": workspace_id, "platform": platform, "store_ref": store_ref, "market": market,
        },
        "draft_sha256": digest(draft),
        "authorization_version": authorization_version,
        **({"ozon_seller_scope_sha256": ozon_seller_scope_sha256} if ozon_seller_scope_sha256 else {}),
        "input": pack.model_dump(mode="json", by_alias=True),
        "media": media,
    }


def prepare_five_platform_drafts(
    *,
    sku_id: str,
    sku_code: str,
    product_name: str,
    images: list[str],
    platforms: list[str] | tuple[str, ...] | None = None,
    price: Any = None,
    currency: str | None = None,
    selling_points: list[str] | None = None,
    store_ref: str | None = None,
    extra_by_platform: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Build non-destructive preflight draft bundles across the 5 supported platforms."""
    target_platforms = [normalize_platform(p) for p in (platforms or FIVE_PLATFORMS)]
    results: list[dict[str, Any]] = []
    for plat in target_platforms:
        if plat not in FIVE_PLATFORMS:
            results.append(
                {
                    "platform": plat,
                    "draft": {},
                    "preflight": preflight_platform_draft(plat, {}),
                }
            )
            continue
        extra = (extra_by_platform or {}).get(plat)
        results.append(
            prepare_platform_draft_bundle(
                sku_id=sku_id,
                sku_code=sku_code,
                product_name=product_name,
                platform=plat,
                images=images,
                price=price,
                currency=currency,
                selling_points=selling_points,
                store_ref=store_ref,
                extra_draft_fields=extra,
            )
        )
    return results
