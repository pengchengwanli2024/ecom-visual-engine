import hmac
import io
import re
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from PIL import Image, UnidentifiedImageError
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.config import get_settings
from app.database import get_db_session
from app.models import (
    Asset,
    AuditEvent,
    BrandPreset,
    LayoutTemplate,
    RenderTask,
    SkuArtifact,
    SkuProject,
    WorkflowRun,
    Workspace,
    gen_id,
    utc_now,
)
from app.realtime import publish_task_event
from app.schemas import (
    LayoutTemplateRead,
    OverlayCopyUpdate,
    WsTaskEvent,
)
from app.services.delivery_profiles import DeliveryProfileId
from app.services.comfy_dispatch import UNRESOLVED_RENDER_DETAIL, has_unresolved_dispatch
from app.services.export_bundle import DeliveryProject, NoApprovedMedia, build_sku_archive_with_media
from app.services.media_review import (
    MediaReviewDecision,
    REFINED_PNG_ARTIFACT,
    artifact_media_submitter,
    digest as media_digest,
    effective_media_review,
    managed_media_identity,
    reference_sha256,
    technical_output_sha256,
    video_media_submitter,
)
from app.services import product_composite
from app.services.render_history import RENDER_HISTORY_ARTIFACT
from app.services.task_control import (
    QUEUED_RENDER_STATUSES,
    RUNNING_RENDER_STATUSES,
    invalidate_video_frame,
    render_heartbeat_cutoff,
    render_job_id,
    stale_render_heartbeat,
    sync_sku_render_status,
)
from app.services.storage import (
    ObjectRangeNotSatisfiable,
    WORKSPACE_OBJECT_PREFIX,
    decode_data_url,
    load_binary_ref,
    mime_for_content,
    object_storage_reachable,
    object_storage_ready,
    read_private_object,
    safe_filename,
    sign_media_ref,
    store_bytes,
    workspace_object_prefix,
)
from app.services.video_evidence import (
    FRAME_REJECTED,
    FRAME_REVIEW_CHANGED,
    VIDEO_FRAME_ARTIFACT_TYPES,
    VideoEvidenceError,
    inspect_video_bytes,
    public_video_approval,
    scene_review_rejects_frame,
)
from app.services.video_spec import public_render_workflow
from app.workbench.service import WorkbenchError, prepare_individual_enqueue
from app.workbench.sse import hub
from app.workbench.workspaces import current_user_id, current_workspace_id, current_workspace_role

router = APIRouter()
settings = get_settings()

_IMAGE_TYPES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
_EXT_TYPES = {**{value: key for key, value in _IMAGE_TYPES.items()}, ".jpeg": "image/jpeg"}
_MAX_UPLOAD = 15 * 1024 * 1024
_SINGLE_BYTE_RANGE = re.compile(r"bytes=([0-9]{0,19})-([0-9]{0,19})", re.IGNORECASE)


@router.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/api/ready")
async def readiness(
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    checks = {"database": False, "redis": False, "object_storage": False}
    try:
        await db.execute(text("SELECT 1"))
        checks["database"] = True
    except Exception:
        pass
    try:
        checks["redis"] = bool(await request.app.state.arq_pool.ping())
    except Exception:
        pass
    production = settings.app_env.strip().lower() == "production"
    checks["object_storage"] = await object_storage_ready() if production else object_storage_reachable()
    ready = checks["database"] and checks["redis"] and (not production or checks["object_storage"])
    return JSONResponse(
        {"ready": ready, "checks": checks},
        status_code=200 if ready else 503,
    )


@router.get("/api/metrics")
async def metrics(
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> PlainTextResponse:
    token = request.headers.get("x-metrics-token") or ""
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
    configured = settings.metrics_token.strip()
    if configured:
        if not hmac.compare_digest(token, configured):
            return PlainTextResponse("unauthorized\n", status_code=401)
    elif not request.client or request.client.host not in {"127.0.0.1", "::1"}:
        return PlainTextResponse("metrics token required\n", status_code=401)

    db_up = 1
    try:
        await db.execute(text("SELECT 1"))
    except Exception:
        db_up = 0
    redis_up = 1
    try:
        if not await request.app.state.arq_pool.ping():
            redis_up = 0
    except Exception:
        redis_up = 0
    now = utc_now()
    started_at = getattr(request.app.state, "started_at", now)
    uptime = max(0.0, (now - started_at).total_seconds())

    lines = [
        "# HELP ecomflow_up Process liveness.",
        "# TYPE ecomflow_up gauge",
        "ecomflow_up 1",
        "# HELP ecomflow_uptime_seconds Process uptime.",
        "# TYPE ecomflow_uptime_seconds gauge",
        f"ecomflow_uptime_seconds {uptime:.3f}",
        "# HELP ecomflow_db_up Database readiness.",
        "# TYPE ecomflow_db_up gauge",
        f"ecomflow_db_up {db_up}",
        "# HELP ecomflow_redis_up Redis readiness.",
        "# TYPE ecomflow_redis_up gauge",
        f"ecomflow_redis_up {redis_up}",
        "# HELP ecomflow_s3_up Configured S3 endpoint reachability.",
        "# TYPE ecomflow_s3_up gauge",
        f"ecomflow_s3_up {int(await object_storage_ready())}",
    ]
    if db_up:
        try:
            recent_cutoff = now - timedelta(minutes=30)
            heartbeat_cutoff = render_heartbeat_cutoff(now, settings.render_stale_heartbeat_seconds)
            workspace_count = await db.scalar(select(func.count()).select_from(Workspace)) or 0
            lines.extend(
                [
                    "# HELP ecomflow_workspaces Workspace count.",
                    "# TYPE ecomflow_workspaces gauge",
                    f"ecomflow_workspaces {workspace_count}",
                    "# HELP ecomflow_render_tasks Render tasks by status.",
                    "# TYPE ecomflow_render_tasks gauge",
                ]
            )
            render_counts = (await db.execute(
                select(
                    RenderTask.status,
                    func.count(),
                    func.count().filter(RenderTask.finished_at > recent_cutoff),
                    func.count().filter(RenderTask.queue_generation > 0),
                    func.count().filter(stale_render_heartbeat(heartbeat_cutoff)),
                ).group_by(RenderTask.status)
            )).all()
            recent_failed = render_queued = render_stale = 0
            for status, count, recent, submitted, stale in render_counts:
                label = "".join(
                    character if character.isalnum() or character == "_" else "_"
                    for character in str(status).lower()
                )
                lines.append(f'ecomflow_render_tasks{{status="{label}"}} {count}')
                if status == "FAILED":
                    recent_failed = recent
                if status == "PENDING":
                    render_queued = submitted
                if status in RUNNING_RENDER_STATUSES:
                    render_stale += stale
            lines.extend(
                [
                    "# HELP ecomflow_render_failed_recent_30m Failed render tasks finished in the last 30 minutes.",
                    "# TYPE ecomflow_render_failed_recent_30m gauge",
                    f"ecomflow_render_failed_recent_30m {recent_failed}",
                    "# HELP ecomflow_render_queued Submitted render tasks waiting to start.",
                    "# TYPE ecomflow_render_queued gauge",
                    f"ecomflow_render_queued {render_queued}",
                    "# HELP ecomflow_render_stale_active Active render tasks exceeding the worker heartbeat threshold.",
                    "# TYPE ecomflow_render_stale_active gauge",
                    f"ecomflow_render_stale_active {render_stale}",
                    "# HELP ecomflow_workflow_runs Workflow runs by status.",
                    "# TYPE ecomflow_workflow_runs gauge",
                ]
            )
            workflow_counts = (await db.execute(
                select(
                    WorkflowRun.status,
                    func.count(),
                    func.count().filter(WorkflowRun.finished_at > recent_cutoff),
                ).group_by(WorkflowRun.status)
            )).all()
            recent_workflow_failed = 0
            for status, count, recent in workflow_counts:
                label = "".join(
                    character if character.isalnum() or character == "_" else "_"
                    for character in str(status).lower()
                )
                lines.append(f'ecomflow_workflow_runs{{status="{label}"}} {count}')
                if status in {"FAILED", "TIMED_OUT"}:
                    recent_workflow_failed += recent
            lines.extend([
                "# HELP ecomflow_workflow_failed_recent_30m Workflow runs failed or timed out in the last 30 minutes.",
                "# TYPE ecomflow_workflow_failed_recent_30m gauge",
                f"ecomflow_workflow_failed_recent_30m {recent_workflow_failed}",
            ])
        except Exception:
            pass
    return PlainTextResponse(
        "\n".join(lines) + "\n",
        media_type="text/plain; version=0.0.4",
    )


@router.get("/api/layouts", response_model=list[LayoutTemplateRead])
async def list_layouts(db: AsyncSession = Depends(get_db_session)) -> list[LayoutTemplate]:
    res = await db.execute(
        select(LayoutTemplate)
        .where(LayoutTemplate.workspace_id == current_workspace_id())
        .order_by(LayoutTemplate.created_at.asc())
    )
    return list(res.scalars().all())


async def _require_task(db: AsyncSession, task_id: str, *, for_update: bool = False) -> RenderTask:
    stmt = (
        select(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(
            RenderTask.id == task_id,
            SkuProject.workspace_id == current_workspace_id(),
        )
    )
    if for_update:
        stmt = stmt.with_for_update(of=RenderTask)
    task = await db.scalar(stmt)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


def _artifact_to_dict(artifact: SkuArtifact) -> dict:
    metadata = artifact.meta_json or {}
    return {
        "id": artifact.id,
        "sku_id": artifact.sku_id,
        "artifact_type": artifact.artifact_type,
        "url": artifact.url,
        "label": artifact.label,
        "metadata": metadata,
        "media_review": effective_media_review(artifact.media_review, artifact_media_submitter(artifact.artifact_type, metadata)),
        "created_at": artifact.created_at.isoformat(),
    }


@router.post("/api/tasks/{task_id}/retry")
async def retry_task(
    task_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    task = await _require_task(db, task_id, for_update=True)
    if await has_unresolved_dispatch(db, task_id):
        raise HTTPException(status_code=409, detail=UNRESOLVED_RENDER_DETAIL)
    if task.status in {"RENDERING", "QA_CHECK"}:
        raise HTTPException(status_code=409, detail="任务正在执行中，请先取消或等待完成")
    try:
        prepare_individual_enqueue(task, reset=True)
    except WorkbenchError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    task.qa_feedback = None
    await db.commit()
    await request.app.state.arq_pool.enqueue_job(
        "execute_render_task",
        task.id,
        _job_id=render_job_id(task),
    )
    try:
        await publish_task_event(
            request.app.state.arq_pool,
            WsTaskEvent(
                sku_id=task.sku_id,
                task_id=task.id,
                status=task.status,
                retry_count=task.retry_count,
            ),
        )
    except Exception:
        pass
    return {"task_id": task.id, "status": task.status}


@router.get("/api/media/raw/{key:path}")
async def media_raw(key: str, request: Request, session: AsyncSession = Depends(get_db_session)):
    """同源媒体代理：浏览器带 Cookie 访问，按工作区校验归属后再取对象。

    对象存储不再对局域网直开，避免「拿到 URL 就能读任意租户成品图」。
    """
    # 响应改写可能保留 S3 预签名查询串，按对象键处理时只取路径部分。
    key = key.split("?", 1)[0].split("#", 1)[0].lstrip("/")
    if not key or ".." in key.split("/"):
        raise HTTPException(status_code=400, detail="非法对象路径")
    workspace_id = str(getattr(request.state, "workspace_id", "") or "")
    if not workspace_id:
        raise HTTPException(status_code=401, detail="请先登录")
    if key.startswith(WORKSPACE_OBJECT_PREFIX):
        if not key.startswith(workspace_object_prefix(workspace_id)):
            raise HTTPException(status_code=404, detail="对象不存在")
    else:
        stored_url = f"{settings.s3_public_base_url.rstrip('/')}/{key}"
        owned = await session.scalar(
            select(RenderTask.id)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                SkuProject.workspace_id == workspace_id,
                RenderTask.output_url == stored_url,
            )
            .limit(1)
        )
        if owned is None:
            owned = await session.scalar(
                select(SkuArtifact.id)
                .where(SkuArtifact.workspace_id == workspace_id, SkuArtifact.url == stored_url)
                .limit(1)
            )
        if owned is None:
            owned = await session.scalar(
                select(Asset.id)
                .where(Asset.workspace_id == workspace_id, Asset.url == stored_url)
                .limit(1)
            )
        if owned is None:
            skus = (
                await session.execute(
                    select(
                        SkuProject.id,
                        SkuProject.source_images,
                        SkuProject.competitor_images,
                        SkuProject.cutout_image_url,
                    ).where(SkuProject.workspace_id == workspace_id)
                )
            ).all()
            for row in skus:
                candidates = [
                    *(row.source_images or []),
                    *(row.competitor_images or []),
                    row.cutout_image_url,
                ]
                if stored_url in candidates:
                    owned = row.id
                    break
        if owned is None:
            brands = (
                await session.execute(
                    select(BrandPreset.id, BrandPreset.moodboard_urls).where(
                        BrandPreset.workspace_id == workspace_id
                    )
                )
            ).all()
            for row in brands:
                if stored_url in (row.moodboard_urls or []):
                    owned = row.id
                    break
        if owned is None:
            raise HTTPException(status_code=404, detail="对象不存在")

    requested_range = request.headers.get("range", "").strip()
    bounds = _SINGLE_BYTE_RANGE.fullmatch(requested_range)
    # S3 supports one range. Unsupported ranges and unverified If-Range validators use a full GET.
    byte_range = None
    if bounds and any(bounds.groups()) and not request.headers.get("if-range"):
        byte_range = requested_range.lower()
    headers = {"Cache-Control": "private, no-store", "Accept-Ranges": "bytes"}
    try:
        loaded = await read_private_object(key, byte_range=byte_range, raise_on_unavailable=True)
    except ObjectRangeNotSatisfiable as exc:
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{exc.total}"})
    if loaded is None:
        raise HTTPException(status_code=404, detail="对象不可读")
    if loaded.content_range:
        headers["Content-Range"] = loaded.content_range
    return Response(
        content=loaded.content,
        status_code=206 if loaded.content_range else 200,
        media_type=loaded.content_type,
        headers=headers,
    )


@router.patch("/api/tasks/{task_id}/copy")
async def update_overlay_copy(
    task_id: str,
    payload: OverlayCopyUpdate,
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    """只改留白区文案，不重跑底图。"""
    task = await _require_task(db, task_id)
    prompt_payload = dict(task.prompt_payload)
    prompt_payload["overlay_copy_title"] = payload.overlay_copy_title
    prompt_payload["overlay_copy_sub"] = payload.overlay_copy_sub
    task.prompt_payload = prompt_payload
    flag_modified(task, "prompt_payload")
    await db.commit()
    return {
        "task_id": task.id,
        "overlay_copy_title": payload.overlay_copy_title,
        "overlay_copy_sub": payload.overlay_copy_sub,
    }


@router.get("/api/skus/{sku_id}/export")
async def export_sku_zip(
    sku_id: str, purpose: Literal["review", "delivery"] = "review",
    profile: DeliveryProfileId | None = None,
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    if profile and purpose != "delivery":
        raise HTTPException(status_code=422, detail="交付规格只能用于正式交付包")
    sku = (
        await db.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not sku:
        raise HTTPException(status_code=404, detail="SKU not found")
    res = await db.execute(
        select(RenderTask).where(RenderTask.sku_id == sku_id).order_by(RenderTask.slot_index)
    )
    tasks = [
        {
            "task_id": task.id,
            "slot_index": task.slot_index,
            "task_type": task.task_type,
            "status": task.status,
            "output_url": task.output_url,
            "qa_score": None if task.task_type == "video" else task.qa_score,
            "qa_feedback": task.qa_feedback,
            "video_approval": public_video_approval(task.video_approval),
            "video_check": task.video_check,
            "image_check": task.image_check,
            "workflow_run": public_render_workflow(task.queued_inputs_json),
            "render_started_at": task.started_at.isoformat() if task.started_at else None,
            "render_finished_at": task.finished_at.isoformat() if task.finished_at else None,
            "media_review": task.media_review,
            "prompt_payload": (task.queued_inputs_json or {}).get("prompt_payload", task.prompt_payload),
        }
        for task in res.scalars().all()
    ]
    artifact_result = await db.execute(
        select(SkuArtifact)
        .where(
            SkuArtifact.sku_id == sku_id,
            SkuArtifact.workspace_id == current_workspace_id(),
        )
        .order_by(SkuArtifact.created_at.desc())
    )
    artifacts = [_artifact_to_dict(item) for item in artifact_result.scalars().all()]
    try:
        blob = await build_sku_archive_with_media(
            sku.sku_code,
            sku.product_name,
            tasks,
            source_images=list(sku.source_images or []),
            competitor_images=list(sku.competitor_images or []),
            artifacts=artifacts,
            delivery_workspace=sku.workspace_id if purpose == "delivery" else None,
            delivery_profile_id=profile,
            delivery_project=DeliveryProject(sku.id, sku.created_at, sku.canvas_version),
        )
    except NoApprovedMedia as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    suffix = f"{purpose}-{profile}" if profile else purpose
    filename = safe_filename(f"{sku.sku_code}-{suffix}.zip")
    return Response(
        content=blob,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/skus/{sku_id}/media-review/{kind}/{media_id}", response_model=None)
@router.post("/api/skus/{sku_id}/media-review/{kind}/{media_id}", response_model=None)
async def review_sku_media(
    request: Request, sku_id: str, kind: Literal["task", "artifact"], media_id: str,
    body: MediaReviewDecision | None = None, db: AsyncSession = Depends(get_db_session),
    side: Literal["source", "output"] | None = None, sha256: str | None = None,
) -> dict | Response:
    writing = request.method == "POST"
    if writing and body is None:
        raise HTTPException(status_code=422, detail="请选择审校结论")
    workspace_id = current_workspace_id()
    model = RenderTask if kind == "task" else SkuArtifact
    stmt = (
        select(model, SkuProject)
        .join(SkuProject, SkuProject.id == model.sku_id)
        .where(SkuProject.id == sku_id, SkuProject.workspace_id == workspace_id, model.id == media_id)
    )
    if kind == "artifact":
        stmt = stmt.where(SkuArtifact.workspace_id == workspace_id)
    if writing:
        stmt = stmt.with_for_update(of=model)
    row = (await db.execute(stmt)).one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="当前商品中未找到该素材")
    item, sku = row
    is_task = isinstance(item, RenderTask)
    if not is_task and item.artifact_type == RENDER_HISTORY_ARTIFACT:
        raise HTTPException(status_code=409, detail="历史成品的审校记录已封存")
    is_video = item.task_type == "video" if is_task else item.artifact_type == "external_video"
    submitted_by = (
        video_media_submitter(item.video_check) if is_task
        else artifact_media_submitter(item.artifact_type, item.meta_json)
    )
    can_approve = not submitted_by or submitted_by != current_user_id()
    if writing and body and body.decision == "APPROVED" and not can_approve:
        raise HTTPException(status_code=403, detail="请由另一位成员通过这份素材的审校")
    output_ref = (item.output_url if is_task else item.url) or ""
    source_ref = (sku.source_images or [""])[0]
    if not writing and side:
        selected_ref = source_ref if side == "source" else output_ref
        video_file = side == "output" and is_video
        media = (
            await load_binary_ref(
                selected_ref, max_bytes=80_000_000 if video_file else 20_000_000, raise_on_unavailable=True,
            )
            if managed_media_identity(selected_ref, workspace_id) else None
        )
        prefix = "video/" if video_file else "image/"
        if not media or not media[1].startswith(prefix) or media_digest(media[0]) != sha256:
            raise HTTPException(status_code=409, detail="核对图片已变化，请重新打开审校")
        return Response(content=media[0], media_type=media[1], headers={"Cache-Control": "private, no-store"})
    source_hash = await reference_sha256(source_ref, workspace_id, raise_on_unavailable=True)
    if not source_hash or not managed_media_identity(output_ref, workspace_id):
        raise HTTPException(status_code=409, detail="请先将货源原图和成品保存到当前工作区")
    mime_prefix = "video/" if is_video else "image/"
    output = await load_binary_ref(
        output_ref, max_bytes=80_000_000 if is_video else 20_000_000, raise_on_unavailable=True,
    )
    if not output or not output[0] or not output[1].startswith(mime_prefix):
        raise HTTPException(status_code=409, detail="成品文件不可读或类型不符")
    output_hash = media_digest(output[0])
    if is_task and technical_output_sha256(
        item.task_type, item.status, item.image_check, item.video_check, source_hash,
    ) != output_hash:
        raise HTTPException(status_code=409, detail="请先完成该成品的视觉质检或视频解码检查")
    if not is_task and item.artifact_type in {"external_image", "external_video"}:
        if item.meta_json.get("content_sha256") != output_hash:
            raise HTTPException(status_code=409, detail="归档文件与导入记录不一致，请重新导入")
        if is_video and (item.meta_json.get("video_check") or {}).get("content_sha256") != output_hash:
            raise HTTPException(status_code=409, detail="归档视频与解码记录不一致，请重新导入")
    if not is_task and item.artifact_type == product_composite.ARTIFACT_TYPE and (
        item.meta_json.get("source_sha256") != source_hash or item.meta_json.get("content_sha256") != output_hash
    ):
        raise HTTPException(status_code=409, detail="货源原图或成图与合成记录不一致，请重新合成")
    if not is_task and item.artifact_type == REFINED_PNG_ARTIFACT:
        refined_meta = item.meta_json or {}
        if "content_sha256" in refined_meta and (
            refined_meta.get("source_sha256") != source_hash or refined_meta["content_sha256"] != output_hash
        ):
            raise HTTPException(status_code=409, detail="货源原图或成图与精修记录不一致，请重新导出 PNG")

    current = item.media_review or {}
    if body and writing:
        if (
            body.source_sha256 != source_hash or body.output_sha256 != output_hash
            or current.get("id") != body.previous_review_id
        ):
            raise HTTPException(status_code=409, detail="原图、成品或审校记录已更新，请重新对照后提交")
        current = {
            "id": gen_id(),
            "status": body.decision,
            "note": body.note,
            "source_sha256": source_hash,
            "output_sha256": output_hash,
            "reviewed_by": current_user_id(),
            "reviewed_at": utc_now().isoformat(),
        }
        item.media_review = current
        scene_rejected = is_task and item.task_type == "scene" and body.decision == "REJECTED"
        artifact_frame_changed = not is_task and item.artifact_type in VIDEO_FRAME_ARTIFACT_TYPES
        if scene_rejected or artifact_frame_changed:
            bound_frame = (
                RenderTask.source_frame_task_id == item.id if scene_rejected
                else RenderTask.video_approval["scene_artifact_id"].as_string() == item.id
            )
            dependent_videos = await db.scalars(
                select(RenderTask).where(
                    RenderTask.sku_id == sku.id,
                    RenderTask.task_type == "video",
                    bound_frame,
                ).order_by(RenderTask.id).with_for_update()
            )
            paused = False
            for video in dependent_videos:
                approval = video.video_approval or {}
                if approval.get("frame_invalidated_reason") or approval.get("source_sha256") != output_hash:
                    continue
                rejected = scene_review_rejects_frame(current, approval.get("source_sha256"))
                if invalidate_video_frame(
                    video, FRAME_REJECTED if rejected else FRAME_REVIEW_CHANGED,
                    review_id=current["id"] if rejected else None,
                ):
                    paused = True
            if paused:
                await db.flush()
                await sync_sku_render_status(db, sku)
        db.add(AuditEvent(
            workspace_id=workspace_id, actor_id=current_user_id(),
            actor_role=current_workspace_role() or "", action="MEDIA_REVIEW",
            target=request.url.path, status_code=200, metadata_json=current,
        ))
        await db.commit()
        request.state.audit_written = True
        await hub.publish_invalidate(workspace_id, reason="media_review", sku_ids={sku_id})
    applicable = current.get("source_sha256") == source_hash and current.get("output_sha256") == output_hash
    # A browser may reuse a decoded image at the same URL even after the dialog remounts it.
    preview_id = gen_id()
    detail = {
        "source_sha256": source_hash,
        "output_sha256": output_hash,
        "source_url": f"{request.url.path}?side=source&sha256={source_hash}&preview_id={preview_id}",
        "output_url": f"{request.url.path}?side=output&sha256={output_hash}&preview_id={preview_id}",
        "is_video": is_video,
        "can_approve": can_approve,
        "review": effective_media_review(current, submitted_by) if applicable else None,
        "review_id": current.get("id"),
    }
    if not writing:
        return JSONResponse(detail, headers={"Cache-Control": "private, no-store"})
    return detail


@router.post("/api/skus/{sku_id}/artifacts/external")
async def import_external_media(
    sku_id: str, file: UploadFile = File(...),
    provider: Literal["imagegen", "lovart", "other"] = Form(...),
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    workspace_id = current_workspace_id()
    sku = await db.scalar(select(SkuProject).where(
        SkuProject.id == sku_id, SkuProject.workspace_id == workspace_id,
    ))
    if not sku:
        raise HTTPException(status_code=404, detail="当前工作区中未找到商品")
    try:
        content = await file.read(20_000_001)
    finally:
        await file.close()
    if not content or len(content) > 20_000_000:
        raise HTTPException(status_code=413, detail="请选择不超过 20 MB 的图片或视频")
    meta = {
        "provider": provider, "origin": "external_upload", "content_sha256": media_digest(content),
        "submitted_by": current_user_id(),
    }
    if content[4:8] == b"ftyp" or content.startswith(b"\x1a\x45\xdf\xa3"):
        try:
            proof = await inspect_video_bytes(content)
        except VideoEvidenceError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        mime = proof["mime"]
        extension = ".mp4" if mime == "video/mp4" else ".webm"
        artifact_type = "external_video"
        meta["video_check"] = proof
    else:
        try:
            with Image.open(io.BytesIO(content), formats=("JPEG", "PNG", "WEBP")) as image:
                mime = Image.MIME[image.format]
                image.verify()
        except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError):
            raise HTTPException(status_code=422, detail="请上传可读取的 PNG、JPEG、WebP、MP4 或 WebM")
        extension = _IMAGE_TYPES[mime]
        artifact_type = "external_image"
    label = safe_filename(file.filename or "external-media")[:200]
    url = await store_bytes(f"external_{gen_id()}{extension}", content, mime, workspace_id=workspace_id)
    item = SkuArtifact(
        workspace_id=workspace_id, sku_id=sku.id, artifact_type=artifact_type,
        url=url, label=label, meta_json=meta,
    )
    db.add(item)
    await db.commit()
    result = _artifact_to_dict(item)
    result["url"] = await sign_media_ref(url)
    return result


@router.post("/api/skus/{sku_id}/artifacts/composite", status_code=201)
async def save_product_composite(
    sku_id: str,
    source_ref: str = Form(..., max_length=4096),
    background_provider: Literal["imagegen", "lovart", "other"] = Form(...),
    mask: UploadFile = File(...),
    background: UploadFile = File(...),
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    workspace_id = current_workspace_id()
    sku = await db.scalar(select(SkuProject).where(
        SkuProject.id == sku_id, SkuProject.workspace_id == workspace_id,
    ).with_for_update())
    if not sku:
        raise HTTPException(status_code=404, detail="当前工作区中未找到商品")
    current_source = (sku.source_images or [""])[0]
    source_identity = managed_media_identity(current_source, workspace_id)
    if not source_identity or managed_media_identity(source_ref, workspace_id) != source_identity:
        raise HTTPException(status_code=409, detail="货源原图已更新或未入库，请重新打开合成")
    try:
        mask_bytes = await mask.read(product_composite.FILE_LIMIT + 1)
        background_bytes = await background.read(product_composite.FILE_LIMIT + 1)
    finally:
        await mask.close()
        await background.close()
    if not mask_bytes or not background_bytes:
        raise HTTPException(status_code=422, detail="请选择遮罩和背景文件")
    if (
        max(len(mask_bytes), len(background_bytes)) > product_composite.FILE_LIMIT
        or len(mask_bytes) + len(background_bytes) > product_composite.UPLOAD_LIMIT
    ):
        raise HTTPException(status_code=413, detail="单个文件不得超过 20 MB，合计不得超过 30 MB")
    source = await load_binary_ref(current_source, max_bytes=product_composite.FILE_LIMIT)
    if not source or not source[1].startswith("image/"):
        raise HTTPException(status_code=409, detail="无法读取货源原图，请核对原图文件")
    try:
        output, geometry = await run_in_threadpool(
            product_composite.compose_product, source[0], mask_bytes, background_bytes,
        )
    except product_composite.ProductCompositeError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    label = f"商品场景合成 · {safe_filename(background.filename or 'background')}"[:200]
    url = await store_bytes(f"composite_{gen_id()}.png", output, "image/png", workspace_id=workspace_id)
    item = SkuArtifact(
        workspace_id=workspace_id, sku_id=sku.id, artifact_type=product_composite.ARTIFACT_TYPE,
        url=url, label=label, meta_json={
            "background_provider": background_provider,
            "submitted_by": current_user_id(),
            "source_sha256": media_digest(source[0]),
            "mask_sha256": media_digest(mask_bytes),
            "background_sha256": media_digest(background_bytes),
            "content_sha256": media_digest(output),
            **geometry,
        },
    )
    db.add(item)
    await db.commit()
    result = _artifact_to_dict(item)
    result["url"] = await sign_media_ref(url)
    result["source_current"] = True
    return result


@router.post("/api/skus/{sku_id}/artifacts/refined")
async def save_refined_artifact(
    sku_id: str,
    body: dict,
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    sku = (
        await db.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not sku:
        raise HTTPException(status_code=404, detail="SKU not found")
    metadata = body.get("metadata")
    metadata = dict(metadata) if isinstance(metadata, dict) else {}
    checked_version = body.get("expected_updated_at")
    if "expected_updated_at" in body and (
        not isinstance(checked_version, str) or not checked_version or not metadata.get("taskId")
    ):
        raise HTTPException(status_code=422, detail="缺少有效的精修任务版本")
    if task_id := metadata.get("taskId"):
        if not isinstance(task_id, str):
            raise HTTPException(status_code=422, detail="精修任务编号无效")
        task = await _require_task(db, task_id, for_update=checked_version is not None)
        if task.sku_id != sku.id or task.task_type == "video":
            raise HTTPException(status_code=404, detail="当前商品中未找到该图片任务")
        if checked_version is not None and task.updated_at.isoformat() != checked_version:
            raise HTTPException(status_code=409, detail="精修任务已更新，请核对最新版本后重新导出")
    raw = str(body.get("dataUrl") or body.get("url") or "")
    if not raw:
        raise HTTPException(status_code=400, detail="缺少精修 PNG 数据")
    if raw.startswith("data:"):
        decoded = decode_data_url(raw)
        content = decoded[0] if decoded else b""
    else:
        loaded = (
            await load_binary_ref(raw, max_bytes=_MAX_UPLOAD, raise_on_unavailable=True)
            if managed_media_identity(raw, sku.workspace_id) else None
        )
        content = loaded[0] if loaded else b""
    if len(content) > _MAX_UPLOAD:
        raise HTTPException(status_code=413, detail="文件超过 15MB")
    try:
        with Image.open(io.BytesIO(content), formats=("PNG",)) as png:
            width, height = png.size
            png.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(status_code=422, detail="请保存可读取的精修 PNG")
    source_hash = await reference_sha256(
        (sku.source_images or [""])[0], sku.workspace_id, raise_on_unavailable=True,
    )
    url = await store_bytes("refined.png", content, "image/png", workspace_id=sku.workspace_id)
    artifact = SkuArtifact(
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        artifact_type=REFINED_PNG_ARTIFACT,
        url=url,
        label=str(body.get("label") or body.get("fileName") or "精修 PNG")[:200],
        meta_json={
            **metadata, "submitted_by": current_user_id(), "content_sha256": media_digest(content),
            "source_sha256": source_hash, "width": width, "height": height,
        },
    )
    db.add(artifact)
    await db.commit()
    result = _artifact_to_dict(artifact)
    result["url"] = await sign_media_ref(str(result["url"]))
    result["source_current"] = bool(source_hash)
    await hub.publish_invalidate(sku.workspace_id, reason="media_review", sku_ids={sku.id})
    return result


@router.get("/api/skus/{sku_id}/artifacts")
async def list_sku_artifacts(
    sku_id: str,
    artifact_type: str | None = None,
    db: AsyncSession = Depends(get_db_session),
) -> list[dict]:
    sku = (
        await db.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not sku:
        raise HTTPException(status_code=404, detail="SKU not found")
    stmt = select(SkuArtifact).where(
        SkuArtifact.sku_id == sku_id,
        SkuArtifact.workspace_id == current_workspace_id(),
    )
    if artifact_type:
        stmt = stmt.where(SkuArtifact.artifact_type == artifact_type)
    result = await db.execute(stmt.order_by(SkuArtifact.created_at.desc()))
    artifacts = [_artifact_to_dict(item) for item in result.scalars().all()]
    source_bound = {}
    for artifact in artifacts:
        artifact_id = artifact["id"]
        if (
            artifact["artifact_type"] in {product_composite.ARTIFACT_TYPE, REFINED_PNG_ARTIFACT}
            and "source_sha256" in artifact["metadata"]
        ):
            source_bound[artifact_id] = artifact["metadata"]["source_sha256"]
        elif artifact["artifact_type"] == "external_image" and artifact["media_review"]:
            source_bound[artifact_id] = artifact["media_review"].get("source_sha256")
    if source_bound:
        current_source = await reference_sha256((sku.source_images or [""])[0], sku.workspace_id)
        for artifact in artifacts:
            if artifact["id"] in source_bound:
                artifact["source_current"] = bool(current_source and current_source == source_bound[artifact["id"]])
    for artifact in artifacts:
        artifact["url"] = await sign_media_ref(str(artifact["url"]))
    return artifacts


@router.post("/api/assets/upload")
async def upload_asset(file: UploadFile = File(...)) -> dict[str, str]:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > _MAX_UPLOAD:
            raise HTTPException(status_code=413, detail="文件超过 15MB")
        chunks.append(chunk)
    content = b"".join(chunks)
    if not content:
        raise HTTPException(status_code=400, detail="空文件")
    filename = safe_filename(file.filename or "upload.png")
    ext = "." + filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    mime = file.content_type or ""
    if mime == "image/jpg":
        mime = "image/jpeg"
    if mime not in _IMAGE_TYPES:
        mime = _EXT_TYPES.get(ext, "")
    if mime not in _IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="仅支持 png、jpeg、webp、gif")
    detected_mime = mime_for_content("upload", content)
    if detected_mime not in _IMAGE_TYPES:
        if content.startswith(b"\x89PNG\r\n\x1a\n"):
            detected_mime = "image/png"
        elif content.startswith(b"\xff\xd8\xff"):
            detected_mime = "image/jpeg"
        elif content.startswith((b"GIF87a", b"GIF89a")):
            detected_mime = "image/gif"
        elif content.startswith(b"RIFF") and content[8:12] == b"WEBP":
            detected_mime = "image/webp"
    if detected_mime not in _IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="文件内容与支持的图片格式不匹配")
    url = await store_bytes(filename, content, detected_mime)
    return {"url": url, "filename": filename}
