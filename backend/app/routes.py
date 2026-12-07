import hmac
from datetime import timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.config import get_settings
from app.database import get_db_session
from app.models import (
    LayoutTemplate,
    RenderTask,
    SkuArtifact,
    SkuProject,
    WorkflowRun,
    Workspace,
    utc_now,
)
from app.schemas import (
    LayoutTemplateRead,
    OverlayCopyUpdate,
)
from app.services.export_bundle import build_sku_archive_with_media
from app.services.visual_pipeline import (
    EVIDENCE_CLASSES,
    VisualContractError,
    guard_relaxed_metadata,
)
from app.workbench.service import WorkbenchError
from app.services.storage import (
    WORKSPACE_OBJECT_PREFIX,
    load_object_bytes,
    object_storage_reachable,
    object_storage_ready,
    safe_filename,
    sign_media_ref,
    store_bytes,
    workspace_object_prefix,
)
from app.workbench.service import materialize_url
from app.workbench.workspaces import current_workspace_id

router = APIRouter()
settings = get_settings()

_IMAGE_TYPES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
_EXT_TYPES = {value: key for key, value in _IMAGE_TYPES.items()}
_MAX_UPLOAD = 15 * 1024 * 1024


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
    elif request.client and request.client.host not in {"127.0.0.1", "::1"}:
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
    started_at = getattr(request.app.state, "started_at", utc_now())
    uptime = max(0.0, (utc_now() - started_at).total_seconds())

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
        "# HELP ecomflow_workspaces Workspace count.",
        "# TYPE ecomflow_workspaces gauge",
        f"ecomflow_workspaces {await db.scalar(select(func.count()).select_from(Workspace)) or 0}",
        "# HELP ecomflow_render_tasks Render tasks by status.",
        "# TYPE ecomflow_render_tasks gauge",
    ]
    for status, count in (
        await db.execute(
            select(RenderTask.status, func.count()).group_by(RenderTask.status)
        )
    ).all():
        label = "".join(
            character if character.isalnum() or character == "_" else "_"
            for character in str(status).lower()
        )
        lines.append(f'ecomflow_render_tasks{{status="{label}"}} {count}')
    # 直接从库里算「最近 30 分钟失败的条数」：不依赖进程内状态，
    # 也不会因为服务重启把 delta 基线抹掉（此前因此漏报过新失败）。
    recent_failed = await db.scalar(
        select(func.count())
        .select_from(RenderTask)
        .where(
            RenderTask.status == "FAILED",
            RenderTask.finished_at > utc_now() - timedelta(minutes=30),
        )
    )
    lines.extend(
        [
            "# HELP ecomflow_render_failed_recent_30m Failed render tasks finished in the last 30 minutes.",
            "# TYPE ecomflow_render_failed_recent_30m gauge",
            f"ecomflow_render_failed_recent_30m {recent_failed or 0}",
        ]
    )
    lines.extend(
        [
            "# HELP ecomflow_workflow_runs Workflow runs by status.",
            "# TYPE ecomflow_workflow_runs gauge",
        ]
    )
    for status, count in (
        await db.execute(
            select(WorkflowRun.status, func.count()).group_by(WorkflowRun.status)
        )
    ).all():
        label = "".join(
            character if character.isalnum() or character == "_" else "_"
            for character in str(status).lower()
        )
        lines.append(f'ecomflow_workflow_runs{{status="{label}"}} {count}')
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


async def _require_task(db: AsyncSession, task_id: str) -> RenderTask:
    task = (
        await db.execute(
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                RenderTask.id == task_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


def _artifact_to_dict(artifact: SkuArtifact) -> dict:
    metadata = dict(artifact.meta_json or {})
    evidence = artifact.evidence_class if artifact.evidence_class in EVIDENCE_CLASSES else None
    if evidence is None and metadata.get("evidence_class") in EVIDENCE_CLASSES:
        evidence = metadata.get("evidence_class")
    # content_sha256 is only a media-byte hash. Document rows (review gates,
    # checklists) keep the column null and must not surface a payload digest.
    content_hash = artifact.content_sha256 if evidence else None
    if evidence and not content_hash:
        candidate = metadata.get("content_sha256")
        if isinstance(candidate, str) and len(candidate) == 64 and candidate.islower():
            content_hash = candidate
    rights_status = artifact.rights_status or (metadata.get("rights_status") if evidence else None)
    rights_evidence = artifact.rights_evidence or (metadata.get("rights_evidence") if evidence else "") or ""
    media_role = artifact.media_role or (metadata.get("media_role") if evidence else None)
    return {
        "id": artifact.id,
        "sku_id": artifact.sku_id,
        "artifact_type": artifact.artifact_type,
        "url": artifact.url,
        "label": artifact.label,
        "metadata": metadata,
        "content_sha256": content_hash,
        "rights_status": rights_status,
        "rights_evidence": rights_evidence,
        "media_role": media_role,
        "evidence_class": evidence,
        "created_at": artifact.created_at.isoformat(),
    }


@router.post("/api/tasks/{task_id}/retry")
async def retry_task(
    task_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    task = await _require_task(db, task_id)
    if task.status == "PAUSED_FOR_APPROVAL":
        raise HTTPException(status_code=409, detail="视频任务需先人工审批")
    task.status = "PENDING"
    task.retry_count = 0
    task.qa_score = None
    task.qa_feedback = None
    await db.commit()
    await request.app.state.arq_pool.enqueue_job("execute_render_task", task.id)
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
            raise HTTPException(status_code=404, detail="对象不存在")

    loaded = await load_object_bytes(key)
    if loaded is None:
        raise HTTPException(status_code=404, detail="对象不可读")
    content, content_type = loaded
    total = len(content)
    # 支持 Range：视频拖动时浏览器会发分片请求，直接返回整包会让进度条卡顿。
    range_header = request.headers.get("range", "")
    if range_header.startswith("bytes="):
        spec = range_header[len("bytes=") :].split(",", 1)[0].strip()
        start_text, _, end_text = spec.partition("-")
        try:
            start = int(start_text) if start_text else 0
            end = int(end_text) if end_text else total - 1
        except ValueError:
            start, end = 0, total - 1
        if start < 0:
            start = 0
        if end >= total:
            end = total - 1
        if start > end or start >= total:
            return Response(
                status_code=416,
                headers={"Content-Range": f"bytes */{total}", "Accept-Ranges": "bytes"},
            )
        chunk = content[start : end + 1]
        return Response(
            content=chunk,
            status_code=206,
            media_type=content_type,
            headers={
                "Content-Range": f"bytes {start}-{end}/{total}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(len(chunk)),
                "Cache-Control": "private, max-age=300",
            },
        )
    return Response(
        content=content,
        media_type=content_type,
        headers={"Cache-Control": "private, max-age=300", "Accept-Ranges": "bytes"},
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
async def export_sku_zip(sku_id: str, db: AsyncSession = Depends(get_db_session)) -> Response:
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
            "slot_index": task.slot_index,
            "task_type": task.task_type,
            "status": task.status,
            "output_url": task.output_url,
            "qa_score": task.qa_score,
            "prompt_payload": task.prompt_payload,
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
    blob = await build_sku_archive_with_media(
        sku.sku_code,
        sku.product_name,
        tasks,
        source_images=list(sku.source_images or []),
        competitor_images=list(sku.competitor_images or []),
        artifacts=artifacts,
    )
    filename = safe_filename(f"{sku.sku_code}.zip")
    return Response(
        content=blob,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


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
    raw = str(body.get("dataUrl") or body.get("url") or "")
    try:
        url = await materialize_url(raw, "refined")
    except WorkbenchError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    if not url:
        raise HTTPException(status_code=400, detail="缺少精修 PNG 数据")
    metadata = body.get("metadata") if isinstance(body.get("metadata"), dict) else {}
    try:
        metadata = guard_relaxed_metadata(url, metadata)
    except VisualContractError as exc:
        raise HTTPException(status_code=422, detail={"code": exc.code, "message": exc.message}) from exc
    evidence_class = metadata.get("evidence_class")
    if evidence_class not in EVIDENCE_CLASSES:
        evidence_class = None
    artifact = SkuArtifact(
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        artifact_type="refined_png",
        url=url,
        label=str(body.get("label") or body.get("fileName") or "精修 PNG")[:200],
        meta_json=metadata,
        content_sha256=metadata.get("content_sha256") if evidence_class else None,
        rights_status=metadata.get("rights_status") if evidence_class else None,
        rights_evidence=(metadata.get("rights_evidence") or None) if evidence_class else None,
        media_role=metadata.get("media_role") if evidence_class else None,
        evidence_class=evidence_class,
    )
    db.add(artifact)
    await db.commit()
    result = _artifact_to_dict(artifact)
    result["url"] = await sign_media_ref(str(result["url"]))
    return result


@router.get("/api/skus/{sku_id}/artifacts")
async def list_sku_artifacts(
    sku_id: str,
    artifact_type: str | None = None,
    db: AsyncSession = Depends(get_db_session),
) -> list[dict]:
    sku = (
        await db.execute(
            select(SkuProject.id).where(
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
    for artifact in artifacts:
        artifact["url"] = await sign_media_ref(str(artifact["url"]))
    return artifacts


@router.post("/api/assets/upload")
async def upload_asset(file: UploadFile = File(...)) -> dict[str, str]:
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="空文件")
    if len(content) > _MAX_UPLOAD:
        raise HTTPException(status_code=413, detail="文件超过 15MB")
    filename = safe_filename(file.filename or "upload.png")
    ext = "." + filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    mime = file.content_type or ""
    if mime == "image/jpg":
        mime = "image/jpeg"
    if mime not in _IMAGE_TYPES:
        mime = _EXT_TYPES.get(ext, "")
    if mime not in _IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="仅支持 png、jpeg、webp、gif")
    url = await store_bytes(filename, content, mime)
    return {"url": url, "filename": filename}
