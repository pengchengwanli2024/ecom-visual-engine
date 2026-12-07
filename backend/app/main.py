import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from arq.connections import ArqRedis, RedisSettings, create_pool
from fastapi import (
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
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.commerce.collection_routes import router as commerce_collection_router
from app.commerce.listing_routes import router as commerce_listing_router
from app.commerce.routes import router as commerce_router
from app.agent.router import mcp_router, router as agent_router
from app.ai.routes import bridge_router as ai_bridge_router, router as ai_router
from app.database import AsyncSessionLocal, engine, get_db_session
from app.intel.routes import router as intel_router
from app.models import AuditEvent, Base, BrandPreset, RenderTask, SkuProject, utc_now
from app.realtime import ws_hub
from app.routes import router
from app.visual_routes import router as visual_router
from app.workbench.routes import router as workbench_router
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
)
from app.services.storage import MEDIA_ROOT
from app.services.qa_policy import is_approved_video_source
from app.services.comfy_client import get_render_executor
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

    cfg_path = Path(__file__).resolve().parents[1] / "alembic.ini"
    cfg = Config(str(cfg_path))
    cfg.set_main_option("script_location", str(cfg_path.parent / "alembic"))
    command.upgrade(cfg, "head")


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
        listener_task.cancel()
        await app.state.arq_pool.close()
        shutdown_telemetry()


app = FastAPI(title="EcomFlow Studio API", version="0.2.0", lifespan=lifespan)
configure_telemetry("ecomflow-api", fastapi_app=app)
app.include_router(workbench_router)
app.include_router(visual_router)
app.include_router(commerce_router)
app.include_router(commerce_listing_router)
app.include_router(commerce_collection_router)
app.include_router(intel_router)
app.include_router(agent_router)
app.include_router(mcp_router)
app.include_router(ai_router)
app.include_router(ai_bridge_router)
app.include_router(router)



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
    headers = {
        key: value
        for key, value in response.headers.items()
        if key.lower() not in {"content-length", "transfer-encoding", "content-encoding"}
    }
    headers["content-length"] = str(len(body))
    return Response(content=body, status_code=response.status_code, headers=headers, media_type=response.media_type)


@app.middleware("http")
async def enforce_workbench_access(request, call_next):
    """Authenticate API/media access and resolve the active workspace membership."""
    path = request.url.path
    # 先按 Content-Length 拒绝超大请求体，避免把整个 body 读进内存后才失败。
    limit = int(getattr(settings, "max_request_bytes", 0) or 0)
    if limit and request.method.upper() in {"POST", "PUT", "PATCH"}:
        raw_length = request.headers.get("content-length")
        if raw_length and raw_length.isdigit() and int(raw_length) > limit:
            return JSONResponse(
                {"error": f"请求体超过上限 {limit // (1024 * 1024)}MB"},
                status_code=413,
            )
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
        return await call_next(request)
    header = request.headers.get("authorization") or ""
    token = header[7:].strip() if header.lower().startswith("bearer ") else None
    token = token or request.cookies.get(SESSION_COOKIE_NAME)
    requested_workspace = (
        request.headers.get(WORKSPACE_HEADER)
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
    request.state.workbench_user = effective_user
    request.state.workspace_id = access.workspace.id
    request.state.workspace_name = access.workspace.name
    request.state.workspace_role = access.member.role
    context_tokens = set_workspace_context(
        str(user["id"]), access.workspace.id, access.member.role
    )
    try:
        response = await call_next(request)
        if not path.startswith("/api/commerce/"):
            response = await _rewrite_media_urls(
                response, getattr(settings, "s3_public_base_url", "")
            )
        if request.method.upper() in {"POST", "PUT", "PATCH", "DELETE"} and not getattr(
            request.state, "audit_written", False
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
        get_render_executor("video")
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"视频渲染服务器未就绪: {exc}")
    arq_pool: ArqRedis = app.state.arq_pool
    res = await db.execute(
        select(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(RenderTask.sku_id == sku_id, RenderTask.task_type == "video")
        .where(SkuProject.workspace_id == current_workspace_id())
        .order_by(RenderTask.slot_index)
    )
    video_tasks = list(res.scalars().all())
    if not video_tasks:
        raise HTTPException(status_code=404, detail="No video tasks found for SKU")

    approved_ids = list(dict.fromkeys(req.approved_scene_task_ids))
    approved_res = await db.execute(
        select(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(
            RenderTask.id.in_(approved_ids),
            SkuProject.workspace_id == current_workspace_id(),
        )
    )
    approved_by_id = {task.id: task for task in approved_res.scalars().all()}
    if len(approved_by_id) != len(approved_ids):
        raise HTTPException(status_code=400, detail="部分视频首帧任务不存在")
    for task_id in approved_ids:
        source = approved_by_id[task_id]
        if not is_approved_video_source(
            task_sku_id=source.sku_id,
            request_sku_id=sku_id,
            task_type=source.task_type,
            status=source.status,
            qa_score=source.qa_score,
            output_url=source.output_url,
            pass_score=settings.qa_pass_score,
        ):
            raise HTTPException(
                status_code=400,
                detail=f"场景任务 {task_id} 不属于当前 SKU、未完成质检或没有可用首帧",
            )

    enqueued: list[str] = []
    for idx, vtask in enumerate(video_tasks):
        if vtask.status == "PAUSED_FOR_APPROVAL":
            ref_id = approved_ids[idx % len(approved_ids)]
            vtask.source_frame_task_id = ref_id
            vtask.status = "PENDING"
            enqueued.append(vtask.id)
    if enqueued:
        sku = (
            await db.execute(
                select(SkuProject).where(
                    SkuProject.id == sku_id,
                    SkuProject.workspace_id == current_workspace_id(),
                )
            )
        ).scalar_one_or_none()
        if sku:
            sku.status = "RUNNING"
    await db.commit()

    for tid in enqueued:
        await arq_pool.enqueue_job("execute_render_task", tid)
    return {"enqueued_video_task_ids": enqueued}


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
