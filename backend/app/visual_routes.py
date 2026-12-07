"""HTTP surface for visual checklist, image sets, prep packages, and review gates.

These routes do not write the listing ledger, call a commerce gateway, or enqueue video.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.database import get_db_session
from app.models import SkuArtifact
from app.services.visual_pipeline import (
    VisualContractError,
    apply_product_projection,
    artifact_row,
    build_production_checklist,
    digest,
    document_artifact_columns,
    evaluate_review_gate,
    inspect_media_artifact,
    plan_platform_image_set,
    receive_prep_package,
    video_serverless_capability,
)
from app.workbench.extras import load, save
from app.workbench.service import WorkbenchError, _require_sku
from app.workbench.shape import sku_to_studio
from app.workbench.workspaces import current_workspace_id

router = APIRouter()


def _contract_error(exc: VisualContractError) -> HTTPException:
    return HTTPException(status_code=422, detail={"code": exc.code, "message": exc.message})


def _sku_error(exc: WorkbenchError) -> HTTPException:
    return HTTPException(status_code=exc.status, detail=exc.message)


async def _record(
    db: AsyncSession,
    *,
    workspace_id: str,
    sku_id: str,
    artifact_type: str,
    url: str,
    label: str,
    payload: dict,
) -> dict:
    columns = document_artifact_columns(artifact_type, payload)
    artifact = SkuArtifact(
        workspace_id=workspace_id,
        sku_id=sku_id,
        url=url[:500],
        label=label[:200],
        artifact_type=columns["artifact_type"],
        meta_json=columns["meta_json"],
        content_sha256=columns["content_sha256"],
        rights_status=columns["rights_status"],
        rights_evidence=columns["rights_evidence"],
        media_role=columns["media_role"],
        evidence_class=columns["evidence_class"],
    )
    db.add(artifact)
    await db.commit()
    await db.refresh(artifact)
    return {
        "id": artifact.id,
        "artifact_type": artifact.artifact_type,
        "content_sha256": artifact.content_sha256,
        "evidence_class": artifact.evidence_class,
    }


@router.get("/api/visual/video-capability")
async def video_capability() -> dict:
    return video_serverless_capability()


@router.post("/api/visual/checklist")
async def checklist(body: dict) -> dict:
    try:
        return build_production_checklist(body)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc


@router.post("/api/visual/image-sets")
async def image_sets(body: dict) -> dict:
    try:
        return plan_platform_image_set(
            str(body.get("profile_id") or ""),
            body.get("set_size", 6),
            body.get("aspect_ratio"),
        )
    except VisualContractError as exc:
        raise _contract_error(exc) from exc


@router.post("/api/visual/gates/evaluate")
async def evaluate_gate(body: dict) -> dict:
    try:
        return evaluate_review_gate(body)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc


@router.post("/api/visual/prep-packages/receive")
async def receive_package(body: dict) -> dict:
    try:
        return receive_prep_package(body)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc


@router.post("/api/skus/{sku_id}/visual/artifacts")
async def register_artifact(
    sku_id: str,
    body: dict,
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    try:
        sku = await _require_sku(db, sku_id)
    except WorkbenchError as exc:
        raise _sku_error(exc) from exc
    try:
        artifact, issues = inspect_media_artifact(body)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc
    if issues:
        raise HTTPException(status_code=422, detail={"code": issues[0]["code"], "issues": issues})
    columns = artifact_row(artifact)
    row = SkuArtifact(
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        **columns,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {
        "id": row.id,
        "artifact_type": row.artifact_type,
        "url": row.url,
        "content_sha256": row.content_sha256,
        "rights_status": row.rights_status,
        "rights_evidence": row.rights_evidence or "",
        "media_role": row.media_role,
        "evidence_class": row.evidence_class,
        "metadata": row.meta_json,
        "video_enqueued": False,
        "commerce_video_unlocked": False,
    }


@router.post("/api/skus/{sku_id}/visual/gates")
async def record_gate(
    sku_id: str,
    body: dict,
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    try:
        sku = await _require_sku(db, sku_id)
    except WorkbenchError as exc:
        raise _sku_error(exc) from exc
    try:
        result = evaluate_review_gate(body)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc
    recorded = await _record(
        db,
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        artifact_type="review_gate",
        url=f"visual://review-gate/{digest(result)}",
        label=str(result.get("code") or "review_gate"),
        payload=result,
    )
    return {**result, "record": recorded, "video_enqueued": False}


@router.post("/api/skus/{sku_id}/visual/prep-package")
async def apply_prep_package(
    sku_id: str,
    body: dict,
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    try:
        sku = await _require_sku(db, sku_id)
    except WorkbenchError as exc:
        raise _sku_error(exc) from exc
    try:
        projection = receive_prep_package(body)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc
    product = projection.get("product") or {}
    try:
        assignment = apply_product_projection(product)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc
    for key, value in assignment["columns"].items():
        setattr(sku, key, value)
        if key in {"selling_points", "source_images", "competitor_images"}:
            flag_modified(sku, key)
    if current_workspace_id() != sku.workspace_id:
        raise HTTPException(status_code=404, detail="SKU 不存在")
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    meta.update(assignment["meta"])
    await db.commit()
    save(document)
    recorded = await _record(
        db,
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        artifact_type="prep_package_receipt",
        url=f"visual://prep-package/{digest(projection)}",
        label="准备包投影",
        payload=projection,
    )
    return {
        **projection,
        "applied": True,
        "record": recorded,
        "sku": sku_to_studio(sku, meta),
        "video_enqueued": False,
        "commerce_video_unlocked": False,
    }


@router.post("/api/skus/{sku_id}/visual/checklist")
async def record_checklist(
    sku_id: str,
    body: dict,
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    try:
        sku = await _require_sku(db, sku_id)
    except WorkbenchError as exc:
        raise _sku_error(exc) from exc
    try:
        result = build_production_checklist(body)
    except VisualContractError as exc:
        raise _contract_error(exc) from exc
    recorded = await _record(
        db,
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        artifact_type="production_checklist",
        url=f"visual://production-checklist/{digest(result)}",
        label="制作清单",
        payload=result,
    )
    return {**result, "record": recorded}


@router.post("/api/skus/{sku_id}/visual/image-sets")
async def record_image_set(
    sku_id: str,
    body: dict,
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    try:
        sku = await _require_sku(db, sku_id)
    except WorkbenchError as exc:
        raise _sku_error(exc) from exc
    try:
        result = plan_platform_image_set(
            str(body.get("profile_id") or ""),
            body.get("set_size", 6),
            body.get("aspect_ratio"),
        )
    except VisualContractError as exc:
        raise _contract_error(exc) from exc
    recorded = await _record(
        db,
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        artifact_type="platform_image_set",
        url=f"visual://platform-image-set/{digest(result)}",
        label="平台套图",
        payload=result,
    )
    return {**result, "record": recorded, "video_enqueued": False}
