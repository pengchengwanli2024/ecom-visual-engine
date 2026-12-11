import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from arq.connections import ArqRedis, RedisSettings, create_pool
from fastapi import (
    Body,
    Depends,
    FastAPI,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.commerce.collection_routes import router as commerce_collection_router
from app.commerce.enterprise_routes import router as commerce_enterprise_router
from app.commerce.listing_routes import router as commerce_listing_router
from app.commerce.ozon_price_routes import router as commerce_ozon_price_router
from app.commerce.ozon_fbs_routes import router as commerce_ozon_fbs_router
from app.commerce.routes import router as commerce_router
from app.agent.router import mcp_router, router as agent_router
from app.ai.routes import bridge_router as ai_bridge_router, router as ai_router
from app.database import AsyncSessionLocal, engine, get_db_session
from app.intel.autonomous_routes import router as intel_autonomous_router
from app.intel.routes import router as intel_router
from app.models import AuditEvent, Base, BrandPreset, RenderTask, SkuArtifact, SkuProject, utc_now
from app.realtime import publish_task_event, ws_hub
from app.routes import router
from app.workbench.routes import router as workbench_router
from app.workbench.video_director_extra import router as video_director_extra_router
from app.workbench.workflow_gate_routes import router as workflow_gate_router
from app.workbench.authz import required_write_role, role_allows
from app.workbench.extras import load
from app.workbench.sessions import (
    SESSION_COOKIE_NAME,
    WORKSPACE_COOKIE_NAME,
    response_sets_session_cookie,
    set_session_cookie,
    user_for_token,
)
from app.workbench.workspaces import (
    WORKSPACE_HEADER,
    current_user_id,
    current_workspace_id,
    resolve_workspace_access,
    reset_workspace_context,
    seed_legacy_memberships,
    set_workspace_context,
)
from app.schemas import (
    ApproveVideoRequest,
    BrandPresetRead,
    RenderTaskRead,
    WsTaskEvent,
)
from app.services.storage import (
    MEDIA_ROOT,
    ObjectStorageUnavailable,
    WORKSPACE_OBJECT_PREFIX,
    sign_media_refs,
    workspace_object_prefix,
)
from app.services.task_control import render_job_id
from app.services.comfy_client import get_render_executor
from app.services.comfy_dispatch import UNRESOLVED_RENDER_DETAIL, has_unresolved_dispatch
from app.services.preview import LocalPreviewExecutor
from app.services import product_composite
from app.services.media_review import reference_sha256
from app.services.video_evidence import (
    VIDEO_FRAME_ARTIFACT_TYPES, VideoEvidenceError, freeze_video_frame, read_artifact_frame,
)
from app.workbench.continuity import (
    get_continuity_ledger,
    render_proposal_html,
    run_compliance_audit,
    run_ripple_check,
    save_continuity_ledger,
)
from app.workbench.media_grid import slice_grid_image
from app.workbench.polish import direct_polish_image
from app.workbench.service import WorkbenchError, prepare_approved_video, validate_video_plan, validate_video_plan_source
from app.workbench.sse import hub as workbench_sse_hub
from app.workbench.storyboard import (
    breakdown_competitor_video,
    deduce_storyboard_shot,
    generate_or_save_storyboard,
    get_sku_storyboard,
    reshoot_storyboard_shot,
    save_storyboard_timeline,
)
from app.telemetry import configure_telemetry, shutdown_telemetry

logger = logging.getLogger(__name__)

settings = get_settings()
PUBLIC_API_PATHS = {
    "/api/health",
    "/api/ready",
    "/api/metrics",
    "/api/auth/login",
    "/api/auth/claim-admin",
    "/api/auth/logout",
    "/api/auth/me",
    "/api/oauth/callback",
}


def run_alembic_upgrade() -> None:
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text as sa_text

    cfg_path = Path(__file__).resolve().parents[1] / "alembic.ini"
    cfg = Config(str(cfg_path))
    cfg.set_main_option("script_location", str(cfg_path.parent / "alembic"))
    sync_url = settings.database_url.replace("+asyncpg", "+psycopg")
    lock_engine = create_engine(sync_url, future=True)
    try:
        with lock_engine.connect() as conn:
            conn.execute(sa_text("SELECT pg_advisory_lock(55102932)"))
            try:
                command.upgrade(cfg, "head")
            finally:
                conn.execute(sa_text("SELECT pg_advisory_unlock(55102932)"))
    finally:
        lock_engine.dispose()


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.started_at = utc_now()
    try:
        await asyncio.to_thread(run_alembic_upgrade)
    except Exception:
        if settings.app_env.strip().lower() == "production":
            raise
        logger.exception("alembic upgrade failed, falling back to create_all")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    async with AsyncSessionLocal() as membership_session:
        await seed_legacy_memberships(membership_session, load().get("users") or [])

    app.state.arq_pool = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    from app.workbench.sse import hub

    hub.set_redis_client(app.state.arq_pool)

    async def _refresh_workbench(_event: dict) -> None:
        if str(_event.get("event_type") or "") == "STATE_INVALIDATE":
            workspace_id = str(_event.get("workspace_id") or "")
            if workspace_id:
                raw_sku_ids = _event.get("sku_ids")
                sku_ids = (
                    {
                        str(item)
                        for item in raw_sku_ids
                        if isinstance(item, str)
                    }
                    if isinstance(raw_sku_ids, list)
                    else set()
                )
                await hub.publish_invalidate_local(
                    workspace_id,
                    reason=str(_event.get("reason") or "distributed_invalidate"),
                    sku_ids=sku_ids,
                )
            return

        sku_id = str(_event.get("sku_id") or "")
        if not sku_id:
            return
        async with AsyncSessionLocal() as state_session:
            workspace_id = await state_session.scalar(
                select(SkuProject.workspace_id).where(SkuProject.id == sku_id)
            )
        if workspace_id:
            if (
                str(_event.get("event_type") or "TASK_UPDATED")
                == "TASK_UPDATED"
                and _event.get("task_id")
            ):
                await hub.publish_task_patch(workspace_id, _event)
            else:
                await hub.publish_invalidate(
                    workspace_id,
                    reason="worker_invalidate",
                    sku_ids={sku_id},
                )

    ws_hub.add_listener(_refresh_workbench)
    listener_task = asyncio.create_task(ws_hub.start_redis_listener())
    try:
        yield
    finally:
        ws_hub.remove_listener(_refresh_workbench)
        listener_task.cancel()
        await app.state.arq_pool.close()
        shutdown_telemetry()


app = FastAPI(title="EcomFlow Studio API", version="0.2.0", lifespan=lifespan)
configure_telemetry("ecomflow-api", fastapi_app=app)
app.include_router(workbench_router)
app.include_router(workflow_gate_router)
app.include_router(video_director_extra_router)
app.include_router(commerce_router)
app.include_router(commerce_listing_router)
app.include_router(commerce_ozon_price_router)
app.include_router(commerce_ozon_fbs_router)
app.include_router(commerce_collection_router)
app.include_router(commerce_enterprise_router)
app.include_router(intel_router)
app.include_router(intel_autonomous_router)
app.include_router(agent_router)
app.include_router(mcp_router)
app.include_router(ai_router)
app.include_router(ai_bridge_router)
app.include_router(router)


@app.exception_handler(ObjectStorageUnavailable)
async def object_storage_unavailable(_request: Request, _error: ObjectStorageUnavailable) -> JSONResponse:
    return JSONResponse(
        {"detail": "素材存储暂时不可用，请稍后重新读取。"},
        status_code=503,
        headers={"Retry-After": "1", "Cache-Control": "no-store"},
    )


async def _rewrite_media_urls(response, base_url: str):
    """把对象存储绝对地址改写成同源代理路径，让媒体请求带上会话 Cookie。

    call_next 返回的是流式响应，没有 .body，必须消费 body_iterator 再重建。
    """
    if not base_url:
        return response
    ctype = str(response.headers.get("content-type", ""))
    if "json" not in ctype:
        return response
    prefix = base_url.rstrip("/").encode() + b"/"
    chunks = []
    async for chunk in response.body_iterator:  # type: ignore[attr-defined]
        chunks.append(chunk)
    body = b"".join(chunks)
    if prefix in body:
        body = body.replace(prefix, b"/api/media/raw/")
    rebuilt = Response(
        content=body,
        status_code=response.status_code,
        media_type=response.media_type,
    )
    for raw_key, raw_value in response.raw_headers:
        key_lower = raw_key.decode("latin-1").lower()
        if key_lower in {"content-length", "transfer-encoding", "content-encoding"}:
            continue
        rebuilt.raw_headers.append((raw_key, raw_value))
    rebuilt.headers["content-length"] = str(len(body))
    return rebuilt


class _PayloadTooLarge(Exception):
    pass


def _wrap_receive_with_limit(receive, limit: int):
    received = 0

    async def limited_receive():
        nonlocal received
        message = await receive()
        if message.get("type") == "http.request":
            body = message.get("body") or b""
            received += len(body)
            if received > limit:
                raise _PayloadTooLarge()
        return message

    return limited_receive


@app.middleware("http")
async def enforce_workbench_access(request, call_next):
    """Authenticate API/media access and resolve the active workspace membership."""
    path = request.url.path
    # 先按 Content-Length 拒绝超大请求体，并对流式/分块请求同样套用字节上限，避免绕过限制打爆内存。
    limit = int(getattr(settings, "max_request_bytes", 0) or 0)
    if limit and request.method.upper() in {"POST", "PUT", "PATCH"}:
        raw_length = request.headers.get("content-length")
        if raw_length and raw_length.isdigit() and int(raw_length) > limit:
            return JSONResponse(
                {"error": f"请求体超过上限 {limit // (1024 * 1024)}MB"},
                status_code=413,
            )
        request._receive = _wrap_receive_with_limit(request._receive, limit)
    protected = path.startswith("/api/") or path == "/media" or path.startswith("/media/")
    # The bridge authenticates with a service token, not a user session; the route
    # itself fails closed when AI_BRIDGE_TOKEN is unset.
    bridge_call = path.startswith("/api/ai/bridge")
    if (
        not protected
        or bridge_call
        or request.method.upper() == "OPTIONS"
        or path in PUBLIC_API_PATHS
    ):
        try:
            return await call_next(request)
        except _PayloadTooLarge:
            return JSONResponse(
                {"error": f"请求体超过上限 {limit // (1024 * 1024)}MB"},
                status_code=413,
            )
    header = request.headers.get("authorization") or ""
    token = header[7:].strip() if header.lower().startswith("bearer ") else None
    token = token or request.cookies.get(SESSION_COOKIE_NAME)
    stream_workspace = request.query_params.get("workspaceId") if path == "/api/events" else None
    requested_workspace = (
        request.headers.get(WORKSPACE_HEADER)
        or stream_workspace
        or request.cookies.get(WORKSPACE_COOKIE_NAME)
    )
    async with AsyncSessionLocal() as session:
        user = await user_for_token(session, token, load())
        if not user or user.get("status") == "disabled":
            return JSONResponse(
                {"error": "请先登录后再访问工作台"},
                status_code=401,
            )
        access = await resolve_workspace_access(
            session, str(user["id"]), requested_workspace
        )
    if access is None:
        return JSONResponse(
            {
                "error": "你不是该工作区成员，或工作区不存在",
                "workspace_id": requested_workspace,
            },
            status_code=403,
        )

    effective_user = {**user, "role": access.member.role}
    required = required_write_role(request.method, path)
    if not role_allows(effective_user.get("role"), required):
        return JSONResponse(
            {
                "error": f"当前角色「{effective_user.get('role')}」无权执行此操作",
                "required_role": required,
            },
            status_code=403,
        )
    if path.startswith("/media/"):
        media_rel = path[len("/media/"):].lstrip("/")
        if ".." in media_rel.split("/"):
            return JSONResponse({"error": "非法媒体路径"}, status_code=400)
        if media_rel.startswith(WORKSPACE_OBJECT_PREFIX) and not media_rel.startswith(
            workspace_object_prefix(access.workspace.id)
        ):
            return JSONResponse({"error": "对象不存在"}, status_code=404)
    request.state.workbench_user = effective_user
    request.state.workspace_id = access.workspace.id
    request.state.workspace_name = access.workspace.name
    request.state.workspace_role = access.member.role
    context_tokens = set_workspace_context(
        str(user["id"]), access.workspace.id, access.member.role
    )
    try:
        try:
            response = await call_next(request)
        except _PayloadTooLarge:
            return JSONResponse(
                {"error": f"请求体超过上限 {limit // (1024 * 1024)}MB"},
                status_code=413,
            )
        if not path.startswith("/api/commerce/"):
            response = await _rewrite_media_urls(
                response, getattr(settings, "s3_public_base_url", "")
            )
        if (
            request.method.upper() in {"POST", "PUT", "PATCH", "DELETE"}
            and path != "/api/collab/presence"
            and not getattr(request.state, "audit_written", False)
        ):
            workspace_id = getattr(request.state, "workspace_id", None)
            actor = getattr(request.state, "workbench_user", None)
            if workspace_id and actor:
                try:
                    async with AsyncSessionLocal() as audit_session:
                        audit_session.add(
                            AuditEvent(
                                workspace_id=workspace_id,
                                actor_id=str(actor.get("id") or "") or None,
                                actor_role=str(
                                    getattr(request.state, "workspace_role", "viewer")
                                ),
                                action=request.method.upper(),
                                target=path[:500],
                                status_code=response.status_code,
                                metadata_json={},
                            )
                        )
                        await audit_session.commit()
                except Exception:
                    logger.exception("audit event write failed")
        if (
            token
            and request.cookies.get(SESSION_COOKIE_NAME) != token
            and not response_sets_session_cookie(response)
        ):
            set_session_cookie(response, request, token)
        return response
    finally:
        reset_workspace_context(context_tokens)


app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in settings.cors_origins.split(",")
        if origin.strip()
    ],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)


@app.get("/api/brands", response_model=list[BrandPresetRead])
async def list_brand_presets(db: AsyncSession = Depends(get_db_session)) -> list[BrandPreset]:
    res = await db.execute(
        select(BrandPreset)
        .where(BrandPreset.workspace_id == current_workspace_id())
        .order_by(BrandPreset.created_at.desc())
    )
    return list(res.scalars().all())


@app.get("/api/skus")
async def list_sku_matrix(db: AsyncSession = Depends(get_db_session)) -> list[dict]:
    res = await db.execute(
        select(SkuProject)
        .where(SkuProject.workspace_id == current_workspace_id())
        .options(selectinload(SkuProject.render_tasks))
        .order_by(SkuProject.created_at.desc())
    )
    projects = res.scalars().all()
    return [
        {
            "id": p.id,
            "sku_code": p.sku_code,
            "brand_id": p.brand_id,
            "product_name": p.product_name,
            "selling_points": p.selling_points,
            "source_images": p.source_images,
            "cutout_image_url": p.cutout_image_url,
            "competitor_images": p.competitor_images,
            "competitor_analysis": p.competitor_analysis,
            "canvas_json": p.canvas_json,
            "status": p.status,
            "tasks": [
                RenderTaskRead.model_validate(t).model_dump(mode="json")
                for t in sorted(p.render_tasks, key=lambda x: x.slot_index)
            ],
        }
        for p in projects
    ]


@app.post("/api/skus/{sku_id}/approve-videos")
async def approve_and_enqueue_videos(
    sku_id: str,
    req: ApproveVideoRequest,
    db: AsyncSession = Depends(get_db_session),
) -> dict:
    """高算力卡点放行：运营勾选满意的场景图后，将其绑定为视频首帧并触发 ARQ 入队"""
    try:
        preview_only = isinstance(get_render_executor("video"), LocalPreviewExecutor)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"视频渲染服务器未就绪: {exc}")
    arq_pool: ArqRedis = app.state.arq_pool
    approved_ids = list(dict.fromkeys(req.approved_scene_task_ids))
    workspace_id = current_workspace_id()
    # Lock the source before the video, as in the media review route.
    artifact = None
    approved_by_id = {}
    artifact_id = req.scene_artifact_id or req.composite_artifact_id
    if artifact_id:
        artifact_types = (product_composite.ARTIFACT_TYPE,) if req.composite_artifact_id else VIDEO_FRAME_ARTIFACT_TYPES
        artifact = await db.scalar(select(SkuArtifact).where(
            SkuArtifact.id == artifact_id, SkuArtifact.sku_id == sku_id,
            SkuArtifact.workspace_id == workspace_id, SkuArtifact.artifact_type.in_(artifact_types),
        ).with_for_update())
        if artifact is None:
            raise HTTPException(status_code=404, detail="当前商品中未找到可用的首帧素材")
    else:
        approved_res = await db.scalars(
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                RenderTask.id.in_(approved_ids), RenderTask.sku_id == sku_id,
                RenderTask.task_type == "scene", SkuProject.workspace_id == workspace_id,
            )
            .order_by(RenderTask.id)
            .with_for_update(of=RenderTask)
        )
        approved_by_id = {task.id: task for task in approved_res}
    statement = (
        select(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(RenderTask.sku_id == sku_id, RenderTask.task_type == "video", SkuProject.workspace_id == workspace_id)
        .order_by(RenderTask.id)
        .with_for_update(of=RenderTask)
    )
    if req.video_task_id:
        statement = statement.where(RenderTask.id == req.video_task_id)
    video_tasks = sorted(await db.scalars(statement), key=lambda task: task.slot_index)
    if not video_tasks:
        raise HTTPException(status_code=404, detail="No video tasks found for SKU")
    if len(approved_by_id) != len(approved_ids):
        raise HTTPException(status_code=400, detail="部分视频首帧任务不存在")
    sku = await db.scalar(select(SkuProject).where(SkuProject.id == sku_id, SkuProject.workspace_id == workspace_id))
    if sku is None:
        raise HTTPException(status_code=404, detail="当前工作区中未找到商品")
    approvals = []
    approved_at = utc_now().isoformat()
    if artifact:
        if video_tasks[0].status != "PAUSED_FOR_APPROVAL":
            raise HTTPException(status_code=409, detail="该视频已离开待审批状态，请刷新任务")
        source_sha = await reference_sha256((sku.source_images or [""])[0], workspace_id, raise_on_unavailable=True)
        review = artifact.media_review or {}
        if req.expected_scene_review_id is not None and review.get("id") != req.expected_scene_review_id:
            raise HTTPException(status_code=409, detail="素材审校已更新，请重新选择首帧")
        metadata = artifact.meta_json or {}
        approval = {
            "scene_artifact_id": artifact.id,
            "scene_artifact_type": artifact.artifact_type,
            "scene_review_id": review.get("id"),
            "product_source_sha256": review.get("source_sha256"),
            "source_ref": artifact.url,
            "source_sha256": metadata.get("content_sha256"),
            "semantic_frame": not preview_only,
            "approved_by": current_user_id(),
            "approved_at": approved_at,
            "preview_only": preview_only,
        }
        try:
            await read_artifact_frame(
                approval, workspace_id=workspace_id, product_source_sha256=source_sha,
                artifact_type=artifact.artifact_type, artifact_ref=artifact.url,
                metadata=metadata, review=review, raise_on_unavailable=True,
            )
        except VideoEvidenceError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        approvals.append(approval)
    for task_id in approved_ids:
        try:
            approvals.append(await freeze_video_frame(
                approved_by_id[task_id], sku_id=sku_id, workspace_id=workspace_id,
                approved_by=current_user_id(), approved_at=approved_at, preview_only=preview_only,
            ))
        except VideoEvidenceError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    enqueued_tasks: list[RenderTask] = []
    engine = load().get("engineConfig", {})
    for idx, vtask in enumerate(video_tasks):
        if vtask.status == "PAUSED_FOR_APPROVAL":
            if await has_unresolved_dispatch(db, vtask.id):
                raise HTTPException(status_code=409, detail=UNRESOLVED_RENDER_DETAIL)
            approval = approvals[idx % len(approvals)]
            try:
                validate_video_plan(vtask, req.expected_video_plan_ids)
                await validate_video_plan_source(vtask, sku)
                prepare_approved_video(vtask, approval, engine)
            except WorkbenchError as exc:
                raise HTTPException(status_code=exc.status, detail=exc.message) from exc
            enqueued_tasks.append(vtask)
    enqueued = [vtask.id for vtask in enqueued_tasks]
    if enqueued:
        sku.status = "RUNNING"
    await db.commit()

    for vtask in enqueued_tasks:
        await arq_pool.enqueue_job(
            "execute_render_task",
            vtask.id,
            _job_id=render_job_id(vtask),
        )
        try:
            await publish_task_event(
                arq_pool,
                WsTaskEvent(
                    sku_id=sku_id,
                    task_id=vtask.id,
                    status=vtask.status,
                    sku_status="RUNNING",
                ),
            )
        except Exception:
            logger.exception("failed to publish video approval event")
    return {"enqueued_video_task_ids": enqueued}


@app.post("/api/media/slice-grid")
async def post_media_slice_grid(
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """TapNow + LibTV 确定性多宫格分镜切片接口（2×2 ~ 4×4）。"""
    try:
        result = await slice_grid_image(db, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    sku_id = str(body.get("sku_id") or "").strip() if isinstance(body, dict) else ""
    if sku_id and body.get("save_to_folder"):
        await workbench_sse_hub.publish_invalidate(
            current_workspace_id(),
            reason="media_grid_slice",
            sku_ids={sku_id},
        )
    return JSONResponse(await sign_media_refs(result), status_code=200)


@app.get("/api/skus/{sku_id}/video-storyboard")
async def get_video_storyboard(
    sku_id: str,
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """读取当前 SKU 的商业短视频分镜表与 3 秒钩子 A/B 方案。"""
    try:
        result = await get_sku_storyboard(db, sku_id)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    return JSONResponse(result, status_code=200)


@app.post("/api/skus/{sku_id}/video-storyboard")
async def post_video_storyboard(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """生成或保存 SKU 商业短视频分镜表与 3 秒钩子 A/B 实验方案。"""
    try:
        result = await generate_or_save_storyboard(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_storyboard_updated",
        sku_ids={sku_id},
    )
    return JSONResponse(result, status_code=200)


@app.post("/api/skus/{sku_id}/video-storyboard/deduce")
async def post_video_storyboard_deduce(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """LibTV 剧情推演：围绕锚点镜头向前/向后插入继承光学连续性的桥接镜。"""
    try:
        result = await deduce_storyboard_shot(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_storyboard_deduced",
        sku_ids={sku_id},
    )
    return JSONResponse(result, status_code=200)


@app.post("/api/skus/{sku_id}/video-storyboard/reshoot")
async def post_video_storyboard_reshoot(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """LibTV 单镜重拍：仅重编译指定镜头参数与导演要求，其他镜头零变动。"""
    try:
        result = await reshoot_storyboard_shot(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_storyboard_reshoot",
        sku_ids={sku_id},
    )
    return JSONResponse(result, status_code=200)


@app.post("/api/media/direct-polish")
async def post_media_direct_polish(
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """Lovart 确定性 2D 直接精修（质感清洗 / 发丝去背 RGBA / 4K 放大），严格防静默无改动。"""
    try:
        result = await direct_polish_image(db, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    sku_id = str(body.get("sku_id") or "").strip() if isinstance(body, dict) else ""
    if sku_id:
        await workbench_sse_hub.publish_invalidate(
            current_workspace_id(),
            reason="media_direct_polish",
            sku_ids={sku_id},
        )
    return JSONResponse(await sign_media_refs(result), status_code=200)


@app.get("/api/skus/{sku_id}/continuity-ledger")
async def get_sku_continuity_ledger(
    sku_id: str,
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """读取 SKU 四维连续性资产锁（角色 / 场景孪生 / @Image1 防文字串染 / Look-Dev）。"""
    try:
        result = await get_continuity_ledger(db, sku_id)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    return JSONResponse(await sign_media_refs(result), status_code=200)


@app.post("/api/skus/{sku_id}/continuity-ledger")
async def post_sku_continuity_ledger(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """保存 SKU 四维连续性资产锁。"""
    try:
        result = await save_continuity_ledger(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="continuity_ledger_updated",
        sku_ids={sku_id},
    )
    return JSONResponse(await sign_media_refs(result), status_code=200)


@app.post("/api/skus/{sku_id}/ripple-check")
async def post_sku_ripple_check(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """LibTV 跨镜与卖点宣称证据 Ripple 连锁影响检测。"""
    try:
        result = await run_ripple_check(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    return JSONResponse(result, status_code=200)


@app.post("/api/skus/{sku_id}/video-storyboard/breakdown")
async def post_video_storyboard_breakdown(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """LibTV 竞品视频四维拉片（叙事节拍 / 运镜编排 / 动作切分 / 音频提示）。"""
    try:
        result = await breakdown_competitor_video(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_storyboard_breakdown",
        sku_ids={sku_id},
    )
    return JSONResponse(result, status_code=200)


@app.post("/api/skus/{sku_id}/video-storyboard/timeline")
async def post_video_storyboard_timeline(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """保存 4 轨音画时间线，强制执行原声 <= -60dB 静音保护。"""
    try:
        result = await save_storyboard_timeline(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_storyboard_timeline",
        sku_ids={sku_id},
    )
    return JSONResponse(result, status_code=200)


@app.get("/api/skus/{sku_id}/proposal-html")
async def get_sku_proposal_html(
    sku_id: str,
    db: AsyncSession = Depends(get_db_session),
) -> Response:
    """导出可打印 16:9 跨境商品上新视觉与短视频导演提案 HTML（全量 XSS 转义）。"""
    try:
        html_doc = await render_proposal_html(db, sku_id)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    return HTMLResponse(
        content=html_doc,
        status_code=200,
        headers={"Cache-Control": "no-store"},
    )


@app.post("/api/skus/{sku_id}/compliance-audit")
async def post_sku_compliance_audit(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """跨境商品上新前合规红线审计（宣称台账 + 平台规则 + DE +25% 溢出 + 防文字串染）。"""
    try:
        result = await run_compliance_audit(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="compliance_audit_updated",
        sku_ids={sku_id},
    )
    return JSONResponse(result, status_code=200)


@app.websocket("/ws/tasks")
async def websocket_task_stream(
    ws: WebSocket, sku_id: str | None = Query(default=None)
) -> None:
    if not sku_id:
        await ws.close(code=4400, reason="sku_id is required")
        return
    token = ws.cookies.get(SESSION_COOKIE_NAME) or ws.query_params.get("token")
    requested_workspace = ws.headers.get(WORKSPACE_HEADER) or ws.cookies.get(
        WORKSPACE_COOKIE_NAME
    )
    async with AsyncSessionLocal() as session:
        user = await user_for_token(session, token, load())
        if not user or user.get("status") == "disabled":
            await ws.close(code=4401, reason="Authentication required")
            return
        access = await resolve_workspace_access(
            session, str(user["id"]), requested_workspace
        )
        if access:
            sku_workspace = await session.scalar(
                select(SkuProject.workspace_id).where(SkuProject.id == sku_id)
            )
            if sku_workspace != access.workspace.id:
                access = None
    if access is None:
        await ws.close(code=4403, reason="Workspace access denied")
        return
    await ws_hub.connect(ws, sku_id=sku_id)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        ws_hub.disconnect(ws, sku_id=sku_id)


MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
app.mount("/media", StaticFiles(directory=str(MEDIA_ROOT)), name="media")

FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if (FRONTEND_DIST / "assets").is_dir():
    app.mount(
        "/assets",
        StaticFiles(directory=str(FRONTEND_DIST / "assets")),
        name="frontend-assets",
    )


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_frontend(full_path: str) -> FileResponse:
    """构建后可由 FastAPI 单端口托管；API/媒体路径仍保持真实 404。"""
    if full_path.startswith(("api/", "media/", "ws/")):
        raise HTTPException(status_code=404, detail="Not found")
    candidate = (FRONTEND_DIST / full_path).resolve()
    if (
        full_path
        and candidate.is_relative_to(FRONTEND_DIST.resolve())
        and candidate.is_file()
    ):
        return FileResponse(candidate)
    index = FRONTEND_DIST / "index.html"
    if index.is_file():
        return FileResponse(index)
    raise HTTPException(status_code=404, detail="Frontend build not found")
