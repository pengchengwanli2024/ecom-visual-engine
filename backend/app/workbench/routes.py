"""工作室界面使用的 HTTP 接口。出图仍交给现有的渲染队列。"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Body, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import get_db_session
from app.models import AuditEvent, WorkspaceMember
from app.services.storage import sign_media_refs
from app.services.asset_lifecycle import (
    cleanup_expired_records,
    delete_orphan_objects,
    find_orphan_objects,
    preview_data_retention,
)
from app.workbench.copilot import run_copilot_chat
from app.workbench.marketplace import (
    launch_marketplace_item,
    list_marketplace_items,
    toggle_marketplace_item,
)
from app.workbench.dialog import (
    architect_dialog,
    dream_copy,
    enrich_logic_node,
    env_status,
    optimize_copy,
)
from app.workbench.extras import (
    default_document,
    load,
    public_user,
    save,
    set_password,
    verify_password,
)
from app.workbench.oauth_flow import (
    begin_authorize,
    disconnect as disconnect_oauth,
    finish_callback,
    is_allowed_oauth_secret_env,
    pending_workspace_id_async,
    save_pending_state,
    secret_ready,
    session_snapshot,
    sync_provider,
)
from app.workbench.presence import snapshot as presence_snapshot, touch
from app.workbench.login_limiter import (
    LoginRateLimiter,
    login_email_key,
    login_rate_keys,
)
from app.workbench.http_dispatch import list_http_writes, record_http_write_not_applied
from app.workbench.patch_history import (
    list_ai_patch_events,
    record_ai_patch_event,
)
from app.workbench.research_search import search_public
from app.workbench.service import (
    WorkbenchError,
    add_folder_media,
    agent_chat,
    agent_checkup,
    attach_external_video,
    bind_brand,
    build_state,
    cancel_task,
    create_brand,
    create_skus,
    create_task_node,
    delete_brand,
    delete_sku,
    delete_skus_batch,
    delete_task_node,
    detect_task_text,
    discard_sku_workflow_draft,
    enqueue_task,
    extract_media,
    generate_workflow,
    import_extracted,
    list_render_receipts,
    load_node_context,
    localize_sku,
    materialize_url,
    node_chat,
    plan_sku,
    publish_sku_workflow,
    read_workspace_queue,
    remove_folder_media,
    retry_failed,
    run_canvas_node,
    save_canvas,
    save_templates,
    submit_inpaint,
    submit_outpaint,
    suggest_brand,
    translate_copy,
    trigger_videos,
    update_brand,
    update_localization,
    update_production,
    update_profile,
    update_task,
    commit_workflow,
    validate_sku_workflow,
    verify_render_receipt,
)
from app.workbench.shape import blueprint_spec, now_iso
from app.workbench.sse import event_stream, hub
from app.workbench.sessions import (
    SESSION_COOKIE_NAME,
    WORKSPACE_COOKIE_NAME,
    clear_session_cookie,
    issue_session,
    replace_user_sessions,
    revoke_session,
    set_session_cookie,
    user_for_token,
)
from app.workbench.workspaces import (
    has_any_workspace,
    DEFAULT_WORKSPACE_ID,
    create_workspace,
    current_workspace_id,
    current_user_id,
    ensure_workspace_member,
    list_workspace_access,
    reset_workspace_context,
    set_workspace_context,
)
from app.workbench.workflow_runs import (
    cancel_workflow_run,
    enqueue_background_workflow,
    execute_workflow_node,
    get_workflow_run,
    list_workflow_runs,
    start_workflow_run,
    update_workflow_run,
)

router = APIRouter()
settings = get_settings()
login_rate_limiter = LoginRateLimiter(
    attempts=settings.login_rate_limit_attempts,
    window_seconds=settings.login_rate_limit_window_seconds,
)

_SECRET_KEYS = {"client_secret", "secret", "password", "token", "access_token", "refresh_token"}


def _fail(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status)


async def _publish(session: AsyncSession, payload: Any, status: int = 200) -> JSONResponse:
    sku_ids: set[str] = set()

    def collect(value: Any, depth: int = 0) -> None:
        if depth > 4:
            return
        if isinstance(value, dict):
            for key in ("sku_id", "skuId"):
                if isinstance(value.get(key), str):
                    sku_ids.add(value[key])
            for nested in value.values():
                if isinstance(nested, (dict, list)):
                    collect(nested, depth + 1)
        elif isinstance(value, list):
            for nested in value[:200]:
                if isinstance(nested, (dict, list)):
                    collect(nested, depth + 1)

    collect(payload)
    await hub.publish_invalidate(
        current_workspace_id(),
        reason="api_mutation",
        sku_ids=sku_ids,
    )
    return JSONResponse(await sign_media_refs(payload), status_code=status)


async def _mutate_and_publish(
    session: AsyncSession,
    coro: Awaitable[Any],
    status: int = 200,
) -> JSONResponse:
    try:
        payload = await coro
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, payload, status)


async def _json_or_fail(
    coro: Awaitable[Any],
    status: int = 200,
) -> JSONResponse:
    try:
        payload = await coro
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(payload, status_code=status)


def _arq(request: Request) -> Any:
    return getattr(request.app.state, "arq_pool", None)


def _token(request: Request) -> str | None:
    header = request.headers.get("authorization") or ""
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return None


def _sku_cursor(value: str) -> tuple[datetime, str]:
    stamp, separator, sku_id = value.partition("|")
    try:
        created_at = datetime.fromisoformat(stamp)
        if not separator or not sku_id or len(sku_id) > 36 or "|" in sku_id or created_at.utcoffset() is None:
            raise ValueError
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="SKU 分页位置无效") from exc
    return created_at, sku_id


@router.get("/api/state")
async def state(
    sku_offset: int = Query(default=0, ge=0),
    sku_limit: int | None = Query(default=None, ge=1, le=200),
    task_limit: int | None = Query(default=None, ge=1, le=5000),
    sku_before: str | None = Query(default=None, max_length=85),
    sku_through: str | None = Query(default=None, max_length=85),
    ids: str | None = None,
    minimal: bool = False,
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    sku_ids = (
        {item.strip() for item in ids.split(",") if item.strip()}
        if ids
        else None
    )
    if (sku_before is not None or sku_through is not None) and (sku_limit is None or sku_ids):
        raise HTTPException(status_code=422, detail="SKU 分页位置须用于工作区分页")
    return await build_state(
        session,
        sku_offset=sku_offset,
        sku_limit=sku_limit,
        task_limit=task_limit,
        sku_ids=sku_ids,
        sku_before=_sku_cursor(sku_before) if sku_before is not None else None,
        sku_through=_sku_cursor(sku_through) if sku_through is not None else None,
        minimal=minimal,
    )


@router.get("/api/state/queue")
async def workspace_queue(session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    workspace_id = current_workspace_id()
    return JSONResponse(
        {"workspaceId": workspace_id, "queue": await read_workspace_queue(session, workspace_id)},
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/events")
async def events(request: Request) -> StreamingResponse:
    client_id = str(request.query_params.get("clientId") or uuid.uuid4().hex[:8])
    user = getattr(request.state, "workbench_user", None)
    touch(
        client_id,
        user,
        str(request.query_params.get("view") or "matrix"),
        request.query_params.get("skuId") or None,
    )
    return StreamingResponse(
        event_stream(client_id, current_workspace_id()),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


def _default_cloud_video_model(cfg: Any, provider: str) -> str:
    prov = str(provider or "gemini_video").strip().lower()
    if prov == "kling_api":
        return str(getattr(cfg, "kling_video_model", "kling-v2-master") or "kling-v2-master")
    if prov == "seedance_api":
        return str(getattr(cfg, "seedance_video_model", "seedance-2.0") or "seedance-2.0")
    return str(getattr(cfg, "gemini_video_model", "gemini-omni-1.2-flash") or "gemini-omni-1.2-flash")


def _augment_engine_config(engine: dict[str, Any], cfg: Any | None = None) -> dict[str, Any]:
    from app.services.cloud_media_executor import (
        ALLOWED_CLOUD_VIDEO_PROVIDERS,
        ALLOWED_NANO_BANANA_MODELS,
        ALLOWED_ROUTING_POLICIES,
        compute_cost_transparency,
        resolve_routed_mode,
    )

    resolved_cfg = cfg if cfg is not None else get_settings()
    result = dict(engine or {})
    raw_policy = str(
        result.get("routing_policy")
        or getattr(resolved_cfg, "compute_routing_policy", "local_batch")
        or "local_batch"
    ).strip().lower()
    policy = raw_policy if raw_policy in ALLOWED_ROUTING_POLICIES else "local_batch"
    provider = str(result.get("cloud_video_provider") or "gemini_video").strip().lower()
    if provider not in ALLOWED_CLOUD_VIDEO_PROVIDERS:
        provider = "gemini_video"
    nb_model = str(
        result.get("nano_banana_model")
        or getattr(resolved_cfg, "nano_banana_model", ALLOWED_NANO_BANANA_MODELS[0])
        or ALLOWED_NANO_BANANA_MODELS[0]
    ).strip()
    cloud_vid_model = str(
        result.get("cloud_video_model") or _default_cloud_video_model(resolved_cfg, provider)
    ).strip()

    result["routing_policy"] = policy
    result["image_mode_preference"] = str(result.get("image_mode_preference") or "inherit").strip().lower()
    result["video_mode_preference"] = str(result.get("video_mode_preference") or "inherit").strip().lower()
    result["nano_banana_model"] = nb_model
    result["cloud_video_provider"] = provider
    result["cloud_video_model"] = cloud_vid_model
    result["effective_image_mode"] = resolve_routed_mode(
        "image", stage="final", routing_policy=policy, cfg=resolved_cfg, engine_config=result
    )
    result["effective_video_mode"] = resolve_routed_mode(
        "video", stage="final", routing_policy=policy, cfg=resolved_cfg, engine_config=result
    )
    result["cost_transparency"] = compute_cost_transparency(resolved_cfg, result)
    return result


async def _update_engine_config(body: dict, session: AsyncSession) -> JSONResponse:
    from app.services.cloud_media_executor import (
        ALLOWED_CLOUD_VIDEO_PROVIDERS,
        ALLOWED_IMAGE_MODES,
        ALLOWED_NANO_BANANA_MODELS,
        ALLOWED_ROUTING_POLICIES,
        ALLOWED_VIDEO_MODES,
    )

    if not isinstance(body, dict):
        return _fail(400, "引擎配置参数必须为 JSON 对象")

    if "routing_policy" in body:
        policy = str(body.get("routing_policy") or "").strip().lower()
        if policy not in ALLOWED_ROUTING_POLICIES:
            return _fail(
                400,
                f"无效的算力路由策略：{policy}，可选值为 {', '.join(sorted(ALLOWED_ROUTING_POLICIES))}",
            )
    if "image_mode_preference" in body:
        img_pref = str(body.get("image_mode_preference") or "").strip().lower()
        if img_pref not in {"inherit", *ALLOWED_IMAGE_MODES}:
            return _fail(400, f"无效的图像引擎偏好：{img_pref}")
    if "video_mode_preference" in body:
        vid_pref = str(body.get("video_mode_preference") or "").strip().lower()
        if vid_pref not in {"inherit", *ALLOWED_VIDEO_MODES}:
            return _fail(400, f"无效的视频引擎偏好：{vid_pref}")
    if "nano_banana_model" in body:
        nb_model = str(body.get("nano_banana_model") or "").strip()
        if nb_model not in ALLOWED_NANO_BANANA_MODELS:
            return _fail(
                400,
                f"无效的 Nano Banana 模型：{nb_model}，可选值为 {', '.join(ALLOWED_NANO_BANANA_MODELS)}",
            )
    if "cloud_video_provider" in body:
        vid_provider = str(body.get("cloud_video_provider") or "").strip().lower()
        if vid_provider not in ALLOWED_CLOUD_VIDEO_PROVIDERS:
            return _fail(400, f"无效的云端视频供应商：{vid_provider}")
    if "cloud_video_model" in body:
        vid_model = str(body.get("cloud_video_model") or "").strip()
        if not vid_model or len(vid_model) > 120:
            return _fail(400, "云端视频模型名称无效")

    document = load()
    engine = document["engineConfig"]
    for key in (
        "execution_engine",
        "server_url",
        "client_id",
        "max_concurrent_jobs",
        "default_vlm_model",
        "default_image_model",
        "default_video_model",
        "default_image_size",
        "default_video_duration",
        "default_video_aspect",
    ):
        if key in body:
            engine[key] = body[key]

    if "routing_policy" in body:
        engine["routing_policy"] = str(body["routing_policy"]).strip().lower()
    if "image_mode_preference" in body:
        raw_pref = str(body["image_mode_preference"]).strip().lower()
        engine["image_mode_preference"] = "nano_banana" if raw_pref == "gemini_image" else raw_pref
    if "video_mode_preference" in body:
        engine["video_mode_preference"] = str(body["video_mode_preference"]).strip().lower()
    if "nano_banana_model" in body:
        engine["nano_banana_model"] = str(body["nano_banana_model"]).strip()
    if "cloud_video_provider" in body:
        new_provider = str(body["cloud_video_provider"]).strip().lower()
        engine["cloud_video_provider"] = new_provider
        if "cloud_video_model" not in body:
            engine["cloud_video_model"] = _default_cloud_video_model(get_settings(), new_provider)
    if "cloud_video_model" in body:
        engine["cloud_video_model"] = str(body["cloud_video_model"]).strip()

    save(document)
    return await _publish(session, _augment_engine_config(engine, get_settings()))


@router.get("/api/engine/config")
async def get_engine_config() -> JSONResponse:
    document = load()
    engine = document.get("engineConfig") or default_document()["engineConfig"]
    return JSONResponse(
        _augment_engine_config(engine, get_settings()),
        headers={"Cache-Control": "no-store"},
    )


@router.patch("/api/engine/config")
async def patch_engine(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _update_engine_config(body, session)


@router.post("/api/engine/config")
async def post_engine(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _update_engine_config(body, session)


@router.post("/api/engine/comfy/test")
async def test_comfy(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    import ipaddress
    import socket
    from app.workbench.shape import assert_public_http_url

    document = load()
    server = str(body.get("server_url") or document["engineConfig"].get("server_url") or "").strip()
    parsed = urlparse(server)
    host = (parsed.hostname or "").strip().lower()
    if parsed.scheme not in {"http", "https"} or not host:
        return _fail(400, "ComfyUI 地址不合法")
    # 始终拦截云元数据 / 链路本地地址（含 IPv6 映射地址与 DNS 解析结果）。
    try:
        resolved_ips = {
            info[4][0]
            for info in socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
        }
    except OSError:
        resolved_ips = set()
    for raw_ip in resolved_ips:
        ip_obj = ipaddress.ip_address(raw_ip.split("%", 1)[0])
        if getattr(ip_obj, "ipv4_mapped", None) is not None:
            ip_obj = ip_obj.ipv4_mapped
        if ip_obj.is_link_local or ip_obj.is_multicast or ip_obj.is_unspecified:
            return _fail(400, "ComfyUI 地址不允许访问链路本地或云元数据网段")
    if settings.app_env.strip().lower() == "production":
        configured_host = (urlparse(settings.comfyui_base_url).hostname or "").strip().lower()
        if not configured_host or host != configured_host:
            try:
                assert_public_http_url(server)
            except ValueError as exc:
                return _fail(400, str(exc))
    try:
        async with httpx.AsyncClient(timeout=3, follow_redirects=False) as client:
            response = await client.get(server.rstrip("/") + "/system_stats")
        ok = response.status_code < 500
        message = "ComfyUI 可连接" if ok else f"ComfyUI 返回 {response.status_code}"
    except Exception as exc:
        ok = False
        hint = ""
        if host in {"127.0.0.1", "localhost"}:
            hint = "（若本服务运行在 Docker 容器中且 ComfyUI 运行在宿主机，请改填 http://host.docker.internal:8188）"
        message = f"无法连接 ComfyUI：{exc}{hint}"
    document["engineConfig"]["last_ping_ok"] = ok
    document["engineConfig"]["last_ping_message"] = message
    document["engineConfig"]["last_ping_at"] = now_iso()
    if body.get("server_url"):
        document["engineConfig"]["server_url"] = server
    save(document)
    await hub.publish_invalidate(
        current_workspace_id(),
        reason="engine_probe",
    )
    return JSONResponse({"ok": ok, "message": message})


def _build_engine_runtime_status(
    cfg: Any | None = None,
    engine_config: dict[str, Any] | None = None,
) -> dict:
    from app.config import get_settings, usable_secret
    from app.services.cloud_media_executor import compute_cost_transparency

    cfg = cfg if cfg is not None else get_settings()
    vlm_provider = str(getattr(cfg, "vlm_provider", "offline") or "offline").strip().lower()
    if vlm_provider == "gemini":
        vlm_ok = usable_secret(str(getattr(cfg, "gemini_api_key", "") or ""))
        vlm_planner = str(getattr(cfg, "vlm_planner_model", "gemini-2.5-pro") or "gemini-2.5-pro")
        vlm_qa = str(getattr(cfg, "vlm_qa_model", "gemini-2.5-flash") or "gemini-2.5-flash")
        vlm_url = "https://generativelanguage.googleapis.com"
        vlm_label = "Gemini 云端多模态" if vlm_ok else "Gemini 未配置 GEMINI_API_KEY（自动回退离线规则）"
    elif vlm_provider == "openai":
        vlm_ok = usable_secret(str(getattr(cfg, "openai_api_key", "") or ""))
        vlm_planner = str(getattr(cfg, "openai_planner_model", "gpt-4o") or "gpt-4o")
        vlm_qa = str(getattr(cfg, "openai_qa_model", "gpt-4o-mini") or "gpt-4o-mini")
        vlm_url = str(getattr(cfg, "openai_base_url", "") or "")
        vlm_label = "OpenAI 兼容云端模型" if vlm_ok else "OpenAI 未配置 OPENAI_API_KEY（自动回退离线规则）"
    elif vlm_provider == "deepseek":
        vlm_ok = usable_secret(str(getattr(cfg, "deepseek_api_key", "") or ""))
        vlm_planner = str(getattr(cfg, "deepseek_planner_model", "deepseek-chat") or "deepseek-chat")
        vlm_qa = str(getattr(cfg, "deepseek_qa_model", "deepseek-chat") or "deepseek-chat")
        vlm_url = str(getattr(cfg, "deepseek_base_url", "") or "")
        vlm_label = "DeepSeek 云端模型" if vlm_ok else "DeepSeek 未配置 DEEPSEEK_API_KEY（自动回退离线规则）"
    elif vlm_provider == "local":
        local_base = str(getattr(cfg, "local_vlm_base_url", "") or "").strip()
        local_model = str(getattr(cfg, "local_vlm_model", "") or "").strip()
        local_qa = str(getattr(cfg, "local_vlm_qa_model", "") or "")
        local_qa_enabled = bool(getattr(cfg, "local_vlm_qa_enabled", True))
        vlm_ok = bool(local_base and local_model)
        vlm_planner = local_model
        vlm_qa = local_qa if local_qa_enabled else "disabled"
        vlm_url = local_base
        vlm_label = f"本地 OpenAI 兼容服务（{local_model}）" if vlm_ok else "本地 VLM 未配置地址或模型"
    else:
        vlm_ok = False
        vlm_planner = "offline"
        local_qa = str(getattr(cfg, "local_vlm_qa_model", "offline") or "offline")
        vlm_qa = local_qa if bool(getattr(cfg, "local_vlm_qa_enabled", True)) else "offline"
        vlm_url = ""
        vlm_label = "离线规则策划（未接入大模型 Key）"

    img_mode_raw = str(getattr(cfg, "comfyui_mode", "offline") or "offline").strip().lower()
    img_mode = "nano_banana" if img_mode_raw == "gemini_image" else img_mode_raw
    if img_mode == "local":
        img_endpoint = str(getattr(cfg, "comfyui_base_url", "") or "").strip()
        img_ok = bool(img_endpoint)
        img_label = f"本地 ComfyUI（{img_endpoint}）" if img_ok else "ComfyUI 地址为空"
    elif img_mode == "serverless":
        img_endpoint = str(getattr(cfg, "comfyui_serverless_url", "") or "").strip()
        img_ok = bool(img_endpoint)
        img_label = "云端 Serverless 渲染" if img_ok else "Serverless 渲染地址未配置"
    elif img_mode == "nano_banana":
        img_endpoint = "https://generativelanguage.googleapis.com"
        img_ok = usable_secret(str(getattr(cfg, "gemini_api_key", "") or ""))
        nb_model = str(
            (engine_config or {}).get("nano_banana_model")
            or getattr(cfg, "nano_banana_model", "gemini-nano-banana-3")
            or "gemini-nano-banana-3"
        )
        img_label = (
            f"Nano Banana 云端生图（{nb_model}）"
            if img_ok
            else "Nano Banana 未配置 GEMINI_API_KEY"
        )
    else:
        img_endpoint = str(getattr(cfg, "comfyui_base_url", "") or "").strip()
        img_ok = False
        img_label = "离线模拟预览（生成高保真影棚占位图用于体验排版与审批）"

    vid_mode = str(getattr(cfg, "comfyui_video_mode", "offline") or "offline").strip().lower()
    if vid_mode == "local":
        vid_endpoint = str(getattr(cfg, "comfyui_base_url", "") or "").strip()
        vid_ok = bool(vid_endpoint)
        vid_label = "本地 ComfyUI MiniMax H3" if vid_ok else "本地视频渲染地址未配置"
    elif vid_mode == "serverless":
        vid_endpoint = str(
            getattr(cfg, "comfyui_video_serverless_url", "")
            or getattr(cfg, "comfyui_serverless_url", "")
            or ""
        ).strip()
        vid_ok = bool(vid_endpoint)
        vid_label = "云端视频渲染" if vid_ok else "云端视频渲染地址未配置"
    elif vid_mode == "gemini_video":
        vid_endpoint = "https://generativelanguage.googleapis.com"
        vid_ok = usable_secret(str(getattr(cfg, "gemini_api_key", "") or ""))
        gv_model = str(getattr(cfg, "gemini_video_model", "gemini-omni-1.2-flash") or "gemini-omni-1.2-flash")
        vid_label = f"Gemini Video 云端视频（{gv_model}）" if vid_ok else "Gemini Video 未配置 GEMINI_API_KEY"
    elif vid_mode == "kling_api":
        vid_endpoint = str(getattr(cfg, "kling_api_base_url", "") or "").strip()
        vid_ok = usable_secret(str(getattr(cfg, "kling_api_key", "") or "")) and bool(vid_endpoint)
        kv_model = str(getattr(cfg, "kling_video_model", "kling-v2-master") or "kling-v2-master")
        vid_label = f"Kling API 云端视频（{kv_model}）" if vid_ok else "Kling API 未配置密钥或地址"
    elif vid_mode == "seedance_api":
        vid_endpoint = str(getattr(cfg, "seedance_api_base_url", "") or "").strip()
        vid_ok = usable_secret(str(getattr(cfg, "seedance_api_key", "") or "")) and bool(vid_endpoint)
        sv_model = str(getattr(cfg, "seedance_video_model", "seedance-2.0") or "seedance-2.0")
        vid_label = f"Seedance API 云端视频（{sv_model}）" if vid_ok else "Seedance API 未配置密钥或地址"
    else:
        vid_endpoint = ""
        vid_ok = False
        vid_label = "支持直接导入 Lovart / 外部 MP4 成片，或接入本地/云端视频引擎"

    s3_ok = bool(str(getattr(cfg, "s3_endpoint_url", "") or "").strip())
    ozon_ok = usable_secret(str(getattr(cfg, "listing_ozon_client_id", "") or "")) and usable_secret(
        str(getattr(cfg, "listing_ozon_api_key", "") or "")
    )
    preview_only = not img_ok
    cost_transparency = compute_cost_transparency(cfg, engine_config)

    steps: list[str] = []
    if not vlm_ok:
        steps.append("在根目录 .env 设置 VLM_PROVIDER（local / deepseek / openai / gemini）及对应配置后重启服务即可启用真实 AI 策划与文案转译。")
    if not img_ok:
        steps.append("在 .env 设置 COMFYUI_MODE=local（本地免费算力）或 COMFYUI_MODE=nano_banana + GEMINI_API_KEY（云端旗舰出图）即可真实出图。")

    return {
        "app_env": str(getattr(cfg, "app_env", "development")),
        "preview_only": preview_only,
        "routing_policy": cost_transparency["routing_policy"],
        "cost_transparency": cost_transparency,
        "vlm": {
            "provider": vlm_provider,
            "configured": vlm_ok,
            "planner_model": vlm_planner,
            "qa_model": vlm_qa,
            "local_qa_enabled": bool(getattr(cfg, "local_vlm_qa_enabled", True)),
            "base_url": vlm_url,
            "label": vlm_label,
        },
        "image_renderer": {
            "mode": img_mode,
            "configured": img_ok,
            "endpoint": img_endpoint,
            "label": img_label,
        },
        "video_renderer": {
            "mode": vid_mode,
            "configured": vid_ok,
            "endpoint": vid_endpoint,
            "label": vid_label,
        },
        "storage": {
            "mode": "s3" if s3_ok else "local",
            "configured": True,
        },
        "ozon_configured": ozon_ok,
        "guidance": steps,
    }


def _build_engine_health(
    cfg: Any | None = None,
    engine_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from app.config import get_settings, usable_secret
    from app.services.cloud_media_executor import (
        ALLOWED_NANO_BANANA_MODELS,
        compute_cost_transparency,
        is_cloud_image_ready,
        is_cloud_video_ready,
        normalize_image_mode,
        normalize_video_mode,
    )

    resolved_cfg = cfg if cfg is not None else get_settings()
    eng = engine_config if isinstance(engine_config, dict) else {}
    runtime = _build_engine_runtime_status(resolved_cfg, eng)
    cost = compute_cost_transparency(resolved_cfg, eng)
    effective_img = cost["effective_image_mode"]
    effective_vid = cost["effective_video_mode"]

    vlm_provider = str(getattr(resolved_cfg, "vlm_provider", "offline") or "offline").strip().lower()
    local_vlm_url = str(getattr(resolved_cfg, "local_vlm_base_url", "") or "").strip()
    local_vlm_model = str(getattr(resolved_cfg, "local_vlm_model", "") or "").strip()
    local_vlm_qa_model = str(getattr(resolved_cfg, "local_vlm_qa_model", "") or "").strip()
    local_vlm_qa_enabled = bool(getattr(resolved_cfg, "local_vlm_qa_enabled", True))
    comfy_base_url = str(getattr(resolved_cfg, "comfyui_base_url", "") or "").strip()
    env_img_mode = normalize_image_mode(getattr(resolved_cfg, "comfyui_mode", "local"))
    env_vid_mode = normalize_video_mode(getattr(resolved_cfg, "comfyui_video_mode", "serverless"))

    active_nb_model = str(
        eng.get("nano_banana_model")
        or getattr(resolved_cfg, "nano_banana_model", ALLOWED_NANO_BANANA_MODELS[0])
        or ALLOWED_NANO_BANANA_MODELS[0]
    )

    return {
        "status": "ok",
        "app_env": str(getattr(resolved_cfg, "app_env", "development")),
        "routing_policy": cost["routing_policy"],
        "local_first_class": {
            "local_vlm": {
                "configured": bool(local_vlm_url and local_vlm_model),
                "active": vlm_provider == "local",
                "base_url": local_vlm_url,
                "model": local_vlm_model,
                "qa_model": local_vlm_qa_model if local_vlm_qa_enabled else "disabled",
                "qa_enabled": local_vlm_qa_enabled,
                "cost_tier": "local_free",
            },
            "local_comfyui": {
                "configured": bool(comfy_base_url),
                "active": effective_img == "local" or env_img_mode == "local",
                "base_url": comfy_base_url,
                "gpu_lease_enabled": bool(getattr(resolved_cfg, "gpu_lease_enabled", True)),
                "gpu_broker_configured": bool(str(getattr(resolved_cfg, "gpu_broker_url", "") or "").strip()),
                "last_ping_ok": eng.get("last_ping_ok"),
                "cost_tier": "local_free",
            },
            "offline_preview": {
                "available": True,
                "active": effective_img == "offline" or env_img_mode == "offline",
                "cost_tier": "local_free",
            },
        },
        "cloud_engines": {
            "nano_banana": {
                "configured": is_cloud_image_ready(resolved_cfg),
                "active": effective_img == "nano_banana" or env_img_mode == "nano_banana",
                "model": active_nb_model,
                "supported_models": list(ALLOWED_NANO_BANANA_MODELS),
                "cost_tier": "cloud_metered",
            },
            "gemini_video": {
                "configured": is_cloud_video_ready(resolved_cfg, "gemini_video"),
                "active": effective_vid == "gemini_video" or env_vid_mode == "gemini_video",
                "model": str(getattr(resolved_cfg, "gemini_video_model", "gemini-omni-1.2-flash") or "gemini-omni-1.2-flash"),
                "cost_tier": "cloud_metered",
            },
            "kling_api": {
                "configured": is_cloud_video_ready(resolved_cfg, "kling_api"),
                "active": effective_vid == "kling_api" or env_vid_mode == "kling_api",
                "model": str(getattr(resolved_cfg, "kling_video_model", "kling-v2-master") or "kling-v2-master"),
                "cost_tier": "cloud_metered",
            },
            "seedance_api": {
                "configured": is_cloud_video_ready(resolved_cfg, "seedance_api"),
                "active": effective_vid == "seedance_api" or env_vid_mode == "seedance_api",
                "model": str(getattr(resolved_cfg, "seedance_video_model", "seedance-2.0") or "seedance-2.0"),
                "cost_tier": "cloud_metered",
            },
            "serverless": {
                "image_configured": bool(str(getattr(resolved_cfg, "comfyui_serverless_url", "") or "").strip()),
                "video_configured": bool(
                    str(
                        getattr(resolved_cfg, "comfyui_video_serverless_url", "")
                        or getattr(resolved_cfg, "comfyui_serverless_url", "")
                        or ""
                    ).strip()
                ),
                "cost_tier": "cloud_metered",
            },
        },
        "cost_transparency": cost,
        "runtime": runtime,
    }


@router.get("/api/engine/health")
async def get_engine_health() -> JSONResponse:
    document = load()
    engine = document.get("engineConfig") or {}
    return JSONResponse(
        _build_engine_health(get_settings(), engine),
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/engine/cloud/test")
async def test_cloud_engine(body: dict = Body(default_factory=dict)) -> JSONResponse:
    from app.config import get_settings, usable_secret

    provider = str((body or {}).get("provider") or "").strip().lower()
    if provider not in {"nano_banana", "gemini_video", "kling_api", "seedance_api"}:
        return _fail(400, f"不支持的云端引擎类型：{provider or 'empty'}")

    cfg = get_settings()
    metered_warning = "云端引擎按量计费；此连通探活不触发出图或视频生成，零扣费。"

    if provider in {"nano_banana", "gemini_video"}:
        api_key = str(getattr(cfg, "gemini_api_key", "") or "")
        label = "Nano Banana" if provider == "nano_banana" else "Gemini Video"
        if not usable_secret(api_key):
            return JSONResponse(
                {
                    "ok": False,
                    "provider": provider,
                    "message": f"未配置有效 GEMINI_API_KEY，无法启用 {label}",
                    "metered_warning": metered_warning,
                },
                headers={"Cache-Control": "no-store"},
            )
        try:
            async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
                resp = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    headers={"x-goog-api-key": api_key},
                )
            ok = resp.status_code < 400
            message = (
                f"{label} 云端密钥有效且接口已连通（零扣费探活）"
                if ok
                else f"{label} 返回 HTTP {resp.status_code}，请检查 GEMINI_API_KEY 或网络代理"
            )
        except Exception as exc:
            ok = False
            message = f"无法连接 {label} 接口（{type(exc).__name__}）"
        return JSONResponse(
            {
                "ok": ok,
                "provider": provider,
                "message": message,
                "metered_warning": metered_warning,
            },
            headers={"Cache-Control": "no-store"},
        )

    if provider == "kling_api":
        api_key = str(getattr(cfg, "kling_api_key", "") or "")
        base_url = str(getattr(cfg, "kling_api_base_url", "") or "").strip()
        if not usable_secret(api_key):
            return JSONResponse(
                {
                    "ok": False,
                    "provider": provider,
                    "message": "未配置有效 KLING_API_KEY",
                    "metered_warning": metered_warning,
                },
                headers={"Cache-Control": "no-store"},
            )
        if not base_url.startswith(("https://", "http://")):
            return JSONResponse(
                {
                    "ok": False,
                    "provider": provider,
                    "message": "未配置有效 KLING_API_BASE_URL（需为 https:// 地址）",
                    "metered_warning": metered_warning,
                },
                headers={"Cache-Control": "no-store"},
            )
        return JSONResponse(
            {
                "ok": True,
                "provider": provider,
                "message": f"Kling API 凭据与地址就绪（{urlparse(base_url).netloc} · 零扣费校验）",
                "metered_warning": metered_warning,
            },
            headers={"Cache-Control": "no-store"},
        )

    # seedance_api
    api_key = str(getattr(cfg, "seedance_api_key", "") or "")
    base_url = str(getattr(cfg, "seedance_api_base_url", "") or "").strip()
    if not usable_secret(api_key):
        return JSONResponse(
            {
                "ok": False,
                "provider": provider,
                "message": "未配置有效 SEEDANCE_API_KEY",
                "metered_warning": metered_warning,
            },
            headers={"Cache-Control": "no-store"},
        )
    if not base_url.startswith(("https://", "http://")):
        return JSONResponse(
            {
                "ok": False,
                "provider": provider,
                "message": "未配置有效 SEEDANCE_API_BASE_URL（需为 https:// 地址）",
                "metered_warning": metered_warning,
            },
            headers={"Cache-Control": "no-store"},
        )
    return JSONResponse(
        {
            "ok": True,
            "provider": provider,
            "message": f"Seedance API 凭据与地址就绪（{urlparse(base_url).netloc} · 零扣费校验）",
            "metered_warning": metered_warning,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/engine/runtime-status")
async def get_engine_runtime_status() -> JSONResponse:
    return JSONResponse(_build_engine_runtime_status(), headers={"Cache-Control": "no-store"})


@router.post("/api/engine/vlm/test")
async def test_vlm_connection() -> JSONResponse:
    from app.config import get_settings, usable_secret

    cfg = get_settings()
    provider = (cfg.vlm_provider or "offline").strip().lower()
    if provider == "offline":
        return JSONResponse(
            {
                "ok": False,
                "provider": "offline",
                "message": "当前后端运行在 VLM_PROVIDER=offline（离线规则模式）。请在根目录 .env 配置 VLM_PROVIDER（deepseek / openai / gemini / local）与对应 Key 后重启容器。",
            }
        )
    try:
        if provider == "local":
            base = cfg.local_vlm_base_url.strip().rstrip("/")
            if not base:
                return JSONResponse({"ok": False, "provider": provider, "message": "未配置 LOCAL_VLM_BASE_URL"})
            async with httpx.AsyncClient(timeout=5, follow_redirects=False) as client:
                resp = await client.get(f"{base}/models")
            ok = resp.status_code < 400
            return JSONResponse(
                {
                    "ok": ok,
                    "provider": provider,
                    "message": f"本地 VLM 服务已连通（{base}）" if ok else f"本地 VLM 返回 HTTP {resp.status_code}",
                }
            )
        if provider in {"openai", "deepseek"}:
            api_key = cfg.openai_api_key if provider == "openai" else cfg.deepseek_api_key
            base = (cfg.openai_base_url if provider == "openai" else cfg.deepseek_base_url).strip().rstrip("/")
            if not usable_secret(api_key):
                env_name = "OPENAI_API_KEY" if provider == "openai" else "DEEPSEEK_API_KEY"
                return JSONResponse({"ok": False, "provider": provider, "message": f"未配置有效 {env_name}"})
            async with httpx.AsyncClient(timeout=6, follow_redirects=False) as client:
                resp = await client.get(
                    f"{base}/models",
                    headers={"Authorization": f"Bearer {api_key}"},
                )
            ok = resp.status_code < 400
            return JSONResponse(
                {
                    "ok": ok,
                    "provider": provider,
                    "message": f"{provider.upper()} API 已连通" if ok else f"{provider.upper()} 返回 HTTP {resp.status_code}，请检查 API Key 或额度",
                }
            )
        if provider == "gemini":
            if not usable_secret(cfg.gemini_api_key):
                return JSONResponse({"ok": False, "provider": provider, "message": "未配置有效 GEMINI_API_KEY"})
            async with httpx.AsyncClient(timeout=6, follow_redirects=False) as client:
                resp = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    headers={"x-goog-api-key": cfg.gemini_api_key},
                )
            ok = resp.status_code < 400
            return JSONResponse(
                {
                    "ok": ok,
                    "provider": provider,
                    "message": "Gemini API 已连通" if ok else f"Gemini 返回 HTTP {resp.status_code}，请检查 Key 或网络代理",
                }
            )
        return JSONResponse({"ok": False, "provider": provider, "message": f"未知 VLM_PROVIDER: {provider}"})
    except Exception as exc:
        return JSONResponse({"ok": False, "provider": provider, "message": f"无法连接 {provider.upper()}：{exc}"})


@router.patch("/api/engine/workflows/{key}")
async def patch_workflow(key: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    workflows = document["engineConfig"]["workflows"]
    found = next((item for item in workflows if item["workflow_key"] == key), None)
    if not found:
        return _fail(404, "工作流模板不存在")
    for field in ("name", "description", "steps", "cfg", "sampler_name", "width", "height", "custom_json", "default_model"):
        if field in body:
            found[field] = body[field]
    found["updated_at"] = now_iso()
    save(document)
    return await _publish(session, found)


@router.post("/api/engine/workflows/{key}/reset")
async def reset_workflow(key: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    fresh = next(
        (item for item in default_document()["engineConfig"]["workflows"] if item["workflow_key"] == key),
        None,
    )
    if not fresh:
        return _fail(404, "工作流模板不存在")
    workflows = document["engineConfig"]["workflows"]
    for index, item in enumerate(workflows):
        if item["workflow_key"] == key:
            workflows[index] = fresh
    save(document)
    return await _publish(session, fresh)


@router.post("/api/uploads/media")
async def upload_media(body: dict) -> JSONResponse:
    try:
        url = await materialize_url(str(body.get("dataUrl") or ""), str(body.get("prefix") or "media"))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    if not url:
        return _fail(400, "缺少上传文件数据")
    return JSONResponse({"url": url}, status_code=201)


@router.post("/api/brands")
async def post_brand(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, create_brand(session, body), 201)


@router.patch("/api/brands/{brand_id}")
async def patch_brand(brand_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, update_brand(session, brand_id, body))


@router.delete("/api/brands/{brand_id}")
async def remove_brand(brand_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        await delete_brand(session, brand_id)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, {"ok": True})


@router.post("/api/brands/ai-generate")
async def ai_brand(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    brand = await suggest_brand(session, body)
    return await _publish(session, brand, 201)


@router.post("/api/templates")
async def post_template(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    templates = await _template_list(session)
    created = {
        "id": body.get("id") or f"tpl_{uuid.uuid4().hex[:8]}",
        "name": body.get("name") or "未命名模板",
        "safe_area": body.get("safe_area") or "left",
        "safe_area_box": body.get("safe_area_box") or {"x": 24, "y": 36, "w": 256, "h": 420},
        "konva_schema": body.get("konva_schema") or {},
        "is_builtin": False,
        "updated_at": now_iso(),
    }
    templates.append(created)
    await save_templates(session, templates)
    return await _publish(session, created, 201)


@router.patch("/api/templates/{template_id}")
async def patch_template(template_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    templates = await _template_list(session)
    found = next((item for item in templates if item["id"] == template_id), None)
    if not found:
        return _fail(404, "模板不存在")
    found.update({key: value for key, value in body.items() if key != "id"})
    found["updated_at"] = now_iso()
    await save_templates(session, templates)
    return await _publish(session, found)


@router.delete("/api/templates/{template_id}")
async def remove_template(template_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    templates = [item for item in await _template_list(session) if item["id"] != template_id]
    await save_templates(session, templates)
    return await _publish(session, {"ok": True})


async def _template_list(session: AsyncSession) -> list[dict]:
    state = await build_state(session)
    return list(state["templates"])


@router.patch("/api/locales/{code}")
async def patch_locale(code: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    found = next((item for item in document["localePresets"] if item["code"] == code), None)
    if not found:
        return _fail(404, "语种不存在")
    found.update({key: value for key, value in body.items() if key != "code"})
    found["updated_at"] = now_iso()
    save(document)
    return await _publish(session, found)


@router.post("/api/locales/{code}/reset")
async def reset_locale(code: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    fresh = next((item for item in default_document()["localePresets"] if item["code"] == code), None)
    if not fresh:
        return _fail(404, "语种不存在")
    presets = document["localePresets"]
    for index, item in enumerate(presets):
        if item["code"] == code:
            presets[index] = fresh
    save(document)
    return await _publish(session, fresh)


@router.post("/api/skus/batch")
async def post_skus(
    body: Any = Body(...),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    items = body if isinstance(body, list) else body.get("items") or [body]
    if not items:
        return _fail(400, "请提供至少一个 SKU")
    return await _mutate_and_publish(session, create_skus(session, items), 201)


@router.patch("/api/skus/{sku_id}/profile")
async def patch_profile(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, update_profile(session, sku_id, body))


@router.delete("/api/skus/{sku_id}")
async def remove_sku(sku_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, delete_sku(session, sku_id))


@router.post("/api/skus/batch-delete")
async def remove_skus_batch(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    sku_ids = body.get("sku_ids") if isinstance(body, dict) else None
    if not isinstance(sku_ids, list):
        return _fail(400, "请提供 sku_ids 列表")
    return await _mutate_and_publish(session, delete_skus_batch(session, sku_ids))


@router.post("/api/skus/{sku_id}/folder-media")
async def post_folder_media(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, add_folder_media(session, sku_id, body), 201)


@router.delete("/api/skus/{sku_id}/folder-media")
async def delete_folder_media(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, remove_folder_media(session, sku_id, body))


@router.patch("/api/skus/{sku_id}/brand")
async def patch_sku_brand(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, bind_brand(session, sku_id, body.get("brand_id")))


@router.patch("/api/skus/{sku_id}/production")
async def patch_production(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, update_production(session, sku_id, body))


@router.patch("/api/skus/{sku_id}/localization")
async def patch_sku_locale(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, update_localization(session, sku_id, body))


@router.post("/api/skus/{sku_id}/localize")
async def post_localize(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, localize_sku(session, sku_id, body))


@router.patch("/api/skus/{sku_id}/canvas")
async def patch_canvas(
    sku_id: str,
    body: dict,
    session: AsyncSession = Depends(get_db_session),
    canvas_revision: int | None = Header(default=None, alias="X-Canvas-Revision"),
) -> JSONResponse:
    return await _json_or_fail(save_canvas(session, sku_id, body, canvas_revision))


@router.post("/api/skus/{sku_id}/workflow/validate")
async def validate_workflow_route(
    sku_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _json_or_fail(validate_sku_workflow(session, sku_id))


@router.post("/api/skus/{sku_id}/workflow/runs")
async def start_workflow_run_route(
    sku_id: str,
    request: Request,
    body: dict | None = Body(default=None),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    payload = body or {}
    try:
        result = await start_workflow_run(
            session,
            sku_id,
            getattr(request.state, "workbench_user", None),
            idempotency_key=(
                request.headers.get("idempotency-key")
                or str(payload.get("idempotency_key") or "")
                or None
            ),
            timeout_seconds=payload.get("timeout_seconds", 300),
            resume_from_run_id=(
                str(payload.get("resume_from_run_id") or "") or None
            ),
            source=payload.get("source"),
            background=payload.get("background") is True,
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    if result["execution_runner"] == "worker" and result["status"] == "RUNNING":
        await enqueue_background_workflow(_arq(request), result["id"])
    return JSONResponse(
        result,
        status_code=200 if result.get("idempotency_reused") else 201,
    )


@router.get("/api/workflow/runs/{run_id}")
async def get_workflow_run_route(
    run_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _json_or_fail(get_workflow_run(session, run_id))


@router.get("/api/workflow/http-writes")
async def get_http_writes(sku_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return JSONResponse(await list_http_writes(session, sku_id), headers={"Cache-Control": "no-store"})


class HttpWriteReviewInput(BaseModel):
    evidence_reference: str = Field(min_length=1, max_length=200)
    post_backup_verified: bool = False


@router.post("/api/workflow/http-writes/{request_id}/not-applied")
async def post_http_write_not_applied(
    request_id: str, body: HttpWriteReviewInput, request: Request, session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    evidence = body.evidence_reference.strip()
    if not evidence:
        return _fail(422, "请填写接收端确认未写入的记录编号")
    status, message, resume_ready = await record_http_write_not_applied(
        session, request_id, evidence, audit_target=request.url.path, post_backup_verified=body.post_backup_verified,
    )
    if status != 200:
        return _fail(status, message)
    request.state.audit_written = True
    return JSONResponse({"request_id": request_id, "outcome": "NOT_APPLIED", "message": message, "resume_ready": resume_ready})


@router.post("/api/workflow/runs/{run_id}/nodes/{node_id}/execute")
async def execute_workflow_node_route(
    run_id: str, node_id: str, request: Request, session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _json_or_fail(execute_workflow_node(session, run_id, node_id, _arq(request)))


@router.post("/api/workflow/runs/{run_id}/cancel")
async def cancel_workflow_run_route(
    run_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _json_or_fail(
        cancel_workflow_run(
            session,
            run_id,
            getattr(request.state, "workbench_user", None),
        )
    )


@router.post("/api/skus/{sku_id}/ai-patches")
async def record_ai_patch_route(
    sku_id: str,
    body: dict,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = await record_ai_patch_event(
            session,
            sku_id,
            body,
            getattr(request.state, "workbench_user", None),
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(
        result,
        status_code=200 if result.get("reused") else 201,
    )


@router.get("/api/skus/{sku_id}/ai-patches")
async def list_ai_patch_route(
    sku_id: str,
    node_id: str | None = None,
    limit: int = 100,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _json_or_fail(
        list_ai_patch_events(session, sku_id, node_id=node_id, limit=limit)
    )


@router.get("/api/skus/{sku_id}/workflow/runs")
async def list_workflow_runs_route(
    sku_id: str,
    limit: int = 20,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _json_or_fail(list_workflow_runs(session, sku_id, limit=limit))


@router.patch("/api/workflow/runs/{run_id}")
async def update_workflow_run_route(
    run_id: str,
    body: dict,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _json_or_fail(update_workflow_run(session, run_id, body))


@router.post("/api/skus/{sku_id}/workflow/publish")
async def publish_workflow_route(
    sku_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = await publish_sku_workflow(session, sku_id)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    if not result["valid"]:
        return JSONResponse(result, status_code=422)
    return await _publish(session, result)


@router.post("/api/skus/{sku_id}/workflow/discard")
async def discard_workflow_route(
    sku_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _mutate_and_publish(session, discard_sku_workflow_draft(session, sku_id))


@router.post("/api/skus/{sku_id}/tasks")
async def post_task(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, create_task_node(session, sku_id, body), 201)


@router.delete("/api/skus/{sku_id}/tasks/{task_id}")
async def remove_task(sku_id: str, task_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, delete_task_node(session, sku_id, task_id))


@router.post("/api/skus/{sku_id}/plan")
async def post_plan(sku_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await plan_sku(session, sku_id, body or {}, _arq(request))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    except Exception as exc:
        return _fail(500, str(exc))
    return await _publish(session, result)


@router.post("/api/skus/{sku_id}/workflow/blueprint")
async def post_blueprint(sku_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    blueprint_id = str(body.get("blueprintId") or body.get("blueprint_id") or "")
    spec = blueprint_spec(blueprint_id)
    if not spec:
        return _fail(404, "没有这个工作流模板")
    auto_enqueue = bool(body.get("autoEnqueue") or body.get("auto_enqueue"))
    return await _mutate_and_publish(
        session,
        commit_workflow(session, sku_id, spec, str(body.get("mode") or "replace"), auto_enqueue, _arq(request)),
    )


@router.post("/api/skus/{sku_id}/workflow/generate")
async def post_generate(sku_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, generate_workflow(session, sku_id, body, _arq(request)))


@router.post("/api/skus/{sku_id}/workflow/architect-chat")
async def post_architect(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    state = await build_state(session)
    sku = next((item for item in state["skus"] if item["id"] == sku_id), None)
    if not sku:
        return _fail(404, "SKU 不存在")
    messages = body.get("messages") if isinstance(body.get("messages"), list) else []
    return JSONResponse(await architect_dialog(messages, sku["product_name"]))


@router.post("/api/skus/{sku_id}/workflow/commit")
async def post_commit(sku_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    spec = body.get("spec") if isinstance(body.get("spec"), dict) else {}
    tasks = spec.get("tasks")
    if not isinstance(tasks, list) or not tasks:
        return _fail(400, "请提供已确认的完整工作流蓝图方案")
    try:
        result = await commit_workflow(
            session,
            sku_id,
            spec,
            str(body.get("mode") or "replace"),
            bool(body.get("autoEnqueue")),
            _arq(request),
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


@router.post("/api/tasks/retry-failed")
async def post_retry(body: dict | None, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    payload = body or {}
    result = await retry_failed(session, payload.get("sku_id"), _arq(request))
    return await _publish(session, result)


@router.post("/api/tasks/trigger-videos")
async def post_videos(body: dict | None, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    payload = body or {}
    plans = payload.get("expected_video_plan_ids")
    if plans is not None and (
        not isinstance(plans, dict) or any(value is not None and not isinstance(value, str) for value in plans.values())
    ):
        return _fail(422, "视频审批版本格式无效")
    return await _mutate_and_publish(session, trigger_videos(session, payload.get("sku_id"), _arq(request), plans))


@router.patch("/api/tasks/{task_id}")
async def patch_task(task_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, update_task(session, task_id, body))


@router.post("/api/tasks/{task_id}/external-video")
async def post_external_video(
    task_id: str,
    file: UploadFile = File(...),
    provider: Literal["lovart", "other"] = Form(...),
    expected_updated_at: str = Form(min_length=1, max_length=64),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        content = await file.read(20_000_001)
    finally:
        await file.close()
    if not content or len(content) > 20_000_000:
        return _fail(413, "请选择不超过 20 MB 的视频")
    return await _mutate_and_publish(session, attach_external_video(
        session, task_id, content=content, filename=file.filename or "external-video",
        provider=provider, expected_updated_at=expected_updated_at,
    ))


@router.post("/api/tasks/{task_id}/enqueue")
async def post_enqueue(task_id: str, body: dict | None, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(
        session,
        enqueue_task(session, task_id, _arq(request), reset=bool((body or {}).get("resetRetry", True))),
    )


class RenderReceiptInput(BaseModel):
    request_id: str = Field(min_length=36, max_length=36)
    run_id: str = Field(min_length=1, max_length=256)


@router.get("/api/render-receipts")
async def get_render_receipts(session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _json_or_fail(list_render_receipts(session))


@router.post("/api/tasks/{task_id}/render-receipt")
async def post_render_receipt(
    task_id: str, body: RenderReceiptInput, request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        payload = await verify_render_receipt(
            session, task_id, body.request_id, body.run_id, audit_target=request.url.path,
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    request.state.audit_written = True
    return await _publish(session, payload)


@router.post("/api/tasks/{task_id}/cancel")
async def cancel_task_route(
    task_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    return await _mutate_and_publish(
        session,
        cancel_task(session, task_id, getattr(request.state, "workbench_user", None)),
    )


@router.post("/api/tasks/{task_id}/inpaint")
async def post_inpaint(task_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, submit_inpaint(session, task_id, body, _arq(request)))


@router.post("/api/tasks/{task_id}/outpaint")
async def post_outpaint(task_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _mutate_and_publish(session, submit_outpaint(session, task_id, body, _arq(request)))


@router.post("/api/tasks/{task_id}/ocr")
async def post_ocr(task_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    return await _json_or_fail(detect_task_text(session, task_id, body or {}))


@router.post("/api/translate")
async def post_translate(body: dict) -> JSONResponse:
    return JSONResponse(await translate_copy(body))


@router.get("/api/agent/env-status")
async def agent_env() -> dict:
    return env_status()


@router.get("/api/audit-events")
async def list_audit_events(
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    if getattr(request.state, "workspace_role", "") != "admin":
        return _fail(403, "仅管理员可以查看审计事件")
    rows = list(
        (
            await session.execute(
                select(AuditEvent)
                .where(AuditEvent.workspace_id == current_workspace_id())
                .order_by(AuditEvent.created_at.desc())
                .limit(limit)
            )
        ).scalars()
    )
    return JSONResponse(
        [
            {
                "id": item.id,
                "workspace_id": item.workspace_id,
                "actor_id": item.actor_id,
                "actor_role": item.actor_role,
                "action": item.action,
                "target": item.target,
                "status_code": item.status_code,
                "created_at": item.created_at.isoformat(),
            }
            for item in rows
        ]
    )


@router.get("/api/maintenance/orphan-assets")
async def preview_orphan_assets(
    request: Request,
    older_than_hours: int = Query(default=24, ge=1, le=24 * 365),
    prefix: str = Query(default="", max_length=200),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    if getattr(request.state, "workspace_role", "") != "admin":
        return _fail(403, "仅管理员可以查看孤立资产预览")
    candidates = await find_orphan_objects(
        session,
        older_than_hours=older_than_hours,
        key_prefix=prefix,
        workspace_id=current_workspace_id(),
    )
    return JSONResponse(
        {
            "count": len(candidates),
            "total_bytes": sum(item.size for item in candidates),
            "objects": [
                {
                    "key": item.key,
                    "storage": item.storage,
                    "url": item.url,
                    "size": item.size,
                    "modified_at": item.modified_at,
                }
                for item in candidates
            ],
            "older_than_hours": older_than_hours,
            "prefix": prefix,
        }
    )


@router.post("/api/maintenance/orphan-assets/cleanup")
async def cleanup_orphan_assets(
    body: dict,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    if body.get("confirm") is not True:
        return _fail(400, "孤立资产清理需要显式 confirm=true")
    raw_hours = body.get("olderThanHours", 24)
    if isinstance(raw_hours, bool):
        return _fail(400, "olderThanHours 必须为正整数")
    try:
        older_than_hours = int(raw_hours)
    except (TypeError, ValueError):
        return _fail(400, "olderThanHours 必须为正整数")
    if older_than_hours < 1 or older_than_hours > 24 * 365:
        return _fail(400, "olderThanHours 必须在 1 到 8760 小时之间")
    result = await delete_orphan_objects(
        session,
        older_than_hours=older_than_hours,
        key_prefix=str(body.get("prefix") or ""),
        workspace_id=current_workspace_id(),
    )
    return JSONResponse(result)


@router.get("/api/maintenance/retention")
async def preview_retention_route(
    request: Request,
    older_than_days: int = Query(default=30, ge=1, le=3650),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    if getattr(request.state, "workspace_role", "") != "admin":
        return _fail(403, "仅管理员可以查看数据保留策略统计")
    summary = await preview_data_retention(
        session,
        workspace_id=current_workspace_id(),
        older_than_days=older_than_days,
    )
    return JSONResponse(summary)


@router.post("/api/maintenance/retention/cleanup")
async def cleanup_retention_route(
    body: dict,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    if body.get("confirm") is not True:
        return _fail(400, "历史记录清理需要显式 confirm=true")
    raw_days = body.get("olderThanDays", body.get("older_than_days", 30))
    if isinstance(raw_days, bool):
        return _fail(400, "olderThanDays 必须为正整数")
    try:
        older_than_days = int(raw_days)
    except (TypeError, ValueError):
        return _fail(400, "olderThanDays 必须为正整数")
    if older_than_days < 1 or older_than_days > 3650:
        return _fail(400, "olderThanDays 必须在 1 到 3650 天之间")
    raw_targets = body.get("targets")
    if raw_targets is not None and (
        not isinstance(raw_targets, list)
        or not all(isinstance(item, str) for item in raw_targets)
    ):
        return _fail(400, "targets 必须为字符串数组")
    try:
        result = await cleanup_expired_records(
            session,
            workspace_id=current_workspace_id(),
            older_than_days=older_than_days,
            targets=raw_targets,
        )
    except ValueError as exc:
        return _fail(400, str(exc))
    return JSONResponse(result)


@router.patch("/api/agent/config")
async def patch_agent(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    document["agentConfig"].update({key: value for key, value in body.items() if key not in _SECRET_KEYS})
    document["agentConfig"]["updated_at"] = now_iso()
    save(document)
    return await _publish(session, document["agentConfig"])


@router.post("/api/agent/chat")
async def post_agent(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        return JSONResponse(await agent_chat(session, body))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)


@router.post("/api/agent/checkup")
async def post_checkup(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        return JSONResponse(await agent_checkup(session, str(body.get("skuId") or "")))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)


@router.get("/api/oauth/status")
async def oauth_status(
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    document = load()
    providers = []
    for item in document["oauthConfigs"]:
        status = await session_snapshot(session, str(item["provider"]))
        ready = secret_ready(str(item.get("secret_env_var") or ""))
        providers.append(
            {
                "provider": item["provider"],
                "configured": bool(item.get("client_id")) and ready,
                "clientIdConfigured": bool(item.get("client_id")),
                "secretEnvVar": item.get("secret_env_var"),
                "secretConfigured": ready,
                "hasActiveSession": status["hasActiveSession"],
                "accountLabel": status["accountLabel"],
            }
        )
    return {"providers": providers}


@router.get("/api/oauth/callback")
async def oauth_callback(
    request: Request,
    code: str = "",
    state: str = "",
    error: str = "",
    session: AsyncSession = Depends(get_db_session),
) -> HTMLResponse:
    message = error or "授权完成"
    ok = False
    redis_client = getattr(request.app.state, "arq_pool", None)
    if not error:
        workspace_id = await pending_workspace_id_async(state, redis_client)
        context_tokens = (
            set_workspace_context("oauth_callback", workspace_id, "viewer")
            if workspace_id
            else None
        )
        try:
            document = load()
            account = await finish_callback(
                code,
                state,
                document["oauthConfigs"],
                session,
                redis_client=redis_client,
            )
            message = account
            ok = True
        except Exception as exc:
            message = str(exc)
        finally:
            if context_tokens:
                reset_workspace_context(context_tokens)
    status = "OAUTH_AUTH_SUCCESS" if ok else "OAUTH_AUTH_ERROR"
    safe = (
        message.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )
    html = (
        "<!doctype html><meta charset='utf-8'><title>授权</title>"
        f"<p style='font-family:sans-serif'>{safe}</p>"
        "<script>"
        f"if (window.opener) window.opener.postMessage({{type:'{status}'}}, window.location.origin);"
        "setTimeout(() => window.close(), 400);"
        "</script>"
    )
    return HTMLResponse(html)


@router.patch("/api/oauth/{provider}/config")
async def patch_oauth(provider: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.workbench.shape import assert_public_http_url

    if _SECRET_KEYS.intersection(body):
        return _fail(400, "不要把密钥发给工作台，只填写环境变量名")
    if "secret_env_var" in body:
        candidate_env = str(body.get("secret_env_var") or "").strip()
        if candidate_env and not is_allowed_oauth_secret_env(candidate_env):
            return _fail(
                400,
                "secret_env_var 不在允许的 OAuth 密钥白名单内（请使用预置变量名或 OAUTH_CUSTOM_SECRET_* 前缀）",
            )
    if provider == "custom":
        for url_field in ("auth_url", "token_url"):
            raw_url = str(body.get(url_field) or "").strip()
            if raw_url:
                try:
                    safe = assert_public_http_url(raw_url)
                except ValueError as exc:
                    return _fail(400, f"{url_field} 地址不合法：{exc}")
                if settings.app_env.strip().lower() == "production" and not safe.startswith("https://"):
                    return _fail(400, f"生产环境 {url_field} 必须使用 HTTPS")
    document = load()
    found = next((item for item in document["oauthConfigs"] if item["provider"] == provider), None)
    if not found:
        return _fail(404, "没有这个连接")
    for key in ("display_name", "client_id", "secret_env_var", "scopes", "shop_domain", "auth_url", "token_url", "sync_target", "sync_branch", "sync_path", "auto_sync"):
        if key in body:
            found[key] = body[key]
    found["updated_at"] = now_iso()
    save(document)
    return await _publish(session, {"config": found})


@router.get("/api/oauth/{provider}/url")
async def oauth_url(provider: str, request: Request) -> JSONResponse:
    if getattr(request.state, "workspace_role", "") != "admin":
        return _fail(403, "仅管理员可以发起第三方 OAuth 授权")
    document = load()
    config = next((item for item in document["oauthConfigs"] if item["provider"] == provider), None)
    origin = request.headers.get("origin") or str(request.base_url)
    try:
        payload = begin_authorize(provider, config, origin)
    except ValueError as exc:
        return _fail(400, str(exc))
    pending = payload.pop("_pending", None)
    state = payload.pop("state", "")
    redis_client = getattr(request.app.state, "arq_pool", None)
    if state and isinstance(pending, dict):
        await save_pending_state(state, pending, redis_client)
    return JSONResponse(payload)


@router.post("/api/oauth/{provider}/disconnect")
async def oauth_disconnect(provider: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    await disconnect_oauth(session, provider)
    return await _publish(session, {"ok": True, "provider": provider, "disconnected": True})


@router.post("/api/oauth/{provider}/sync")
async def oauth_sync(provider: str, body: dict | None = None, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    payload = body or {}
    sku_id = str(payload.get("skuId") or "")
    state = await build_state(session)
    sku = next((item for item in state["skus"] if item["id"] == sku_id), None) or (state["skus"][0] if state["skus"] else None)
    if not sku:
        return JSONResponse({"ok": False, "message": "还没有可同步的 SKU"})
    tasks = [item for item in state["tasks"] if item["sku_id"] == sku["id"]]
    try:
        result = await sync_provider(session, provider, sku, tasks)
    except Exception as exc:
        return JSONResponse({"ok": False, "message": str(exc)})
    return JSONResponse(result)


@router.get("/api/connectors")
async def list_connectors() -> list:
    return load()["connectors"]


@router.post("/api/connectors")
async def post_connector(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    item = {
        "id": f"conn_{uuid.uuid4().hex[:8]}",
        "name": body.get("name") or "未命名连接器",
        "type": body.get("type") or "webhook",
        "provider": body.get("provider") or "webhook",
        "description": body.get("description") or "",
        "enabled": bool(body.get("enabled", True)),
        "endpoint_url": body.get("endpoint_url") or "",
        "transport": body.get("transport") or "http-post",
        "auth_env_var": body.get("auth_env_var") or "",
        "status": "unconfigured",
        "last_message": "已保存，尚未测试",
        "discovered_tools": [],
        "updated_at": now_iso(),
    }
    document["connectors"].append(item)
    save(document)
    return await _publish(session, item, 201)


@router.patch("/api/connectors/{connector_id}")
async def patch_connector(connector_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    found = next((item for item in document["connectors"] if item["id"] == connector_id), None)
    if not found:
        return _fail(404, "连接器不存在")
    for key, value in body.items():
        if key not in _SECRET_KEYS and key != "id":
            found[key] = value
    found["updated_at"] = now_iso()
    save(document)
    return await _publish(session, found)


@router.delete("/api/connectors/{connector_id}")
async def remove_connector(connector_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    document["connectors"] = [item for item in document["connectors"] if item["id"] != connector_id]
    save(document)
    return await _publish(session, {"ok": True})


@router.post("/api/connectors/{connector_id}/test")
async def test_connector(connector_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    found = next((item for item in document["connectors"] if item["id"] == connector_id), None)
    if not found:
        return _fail(404, "连接器不存在")
    endpoint = str(found.get("endpoint_url") or "")
    parsed = urlparse(endpoint)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        found["status"] = "unconfigured"
        found["last_message"] = "还没有可测试的地址"
        save(document)
        return JSONResponse({"ok": False, "message": found["last_message"]})
    is_production = settings.app_env.strip().lower() == "production"
    if is_production or parsed.hostname not in {"127.0.0.1", "localhost"}:
        try:
            from app.workbench.shape import assert_public_http_url

            assert_public_http_url(endpoint)
        except ValueError as exc:
            found["status"] = "error"
            found["last_message"] = str(exc)
            save(document)
            return JSONResponse({"ok": False, "message": str(exc)})
    try:
        async with httpx.AsyncClient(timeout=3, follow_redirects=False) as client:
            response = await client.post(endpoint, json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
        ok = response.status_code < 500
        message = "连接器有响应" if ok else f"返回 {response.status_code}"
    except Exception as exc:
        ok = False
        message = f"连接失败：{exc}"
    found["status"] = "connected" if ok else "error"
    found["last_message"] = message
    found["last_tested_at"] = now_iso()
    save(document)
    await hub.publish_invalidate(
        current_workspace_id(),
        reason="connector_probe",
    )
    return JSONResponse({"ok": ok, "message": message})


@router.post("/api/research/keyword")
async def post_research(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    keyword = str(body.get("keyword") or "").strip()
    if not keyword:
        return _fail(400, "请填写关键词")
    document = load()
    report = await search_public(keyword, str(body.get("market") or ""), str(body.get("platform") or ""))
    report["id"] = f"rs_{uuid.uuid4().hex[:8]}"
    document["researchReports"].insert(0, report)
    save(document)
    return await _publish(session, report, 201)


@router.delete("/api/research/{report_id}")
async def remove_research(report_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    document["researchReports"] = [item for item in document["researchReports"] if item["id"] != report_id]
    save(document)
    return await _publish(session, {"ok": True})


@router.post("/api/extract/media")
async def post_extract(body: dict) -> JSONResponse:
    urls = body.get("urls") if isinstance(body.get("urls"), list) else []
    return JSONResponse(await extract_media([str(item) for item in urls]))


@router.post("/api/extract/import-assets")
async def post_import(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await import_extracted(session, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    except ValueError as exc:
        return _fail(400, str(exc))
    return await _publish(session, result)


@router.post("/api/nodes/chat")
async def post_node_chat(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        return JSONResponse(await node_chat(body, session))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)


@router.post("/api/nodes/execute")
async def post_node_execute(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    sku_id = str(body.get("skuId") or "")
    if not sku_id:
        return _fail(404, "SKU 不存在")
    context = await load_node_context(session, sku_id)
    if context is None:
        return _fail(404, "SKU 不存在")
    result = await run_canvas_node(body, context, session=session)
    await session.commit()
    return JSONResponse(await enrich_logic_node(body, result))


@router.get("/api/node-modules")
async def list_modules() -> list:
    return load()["nodeModules"]


@router.post("/api/node-modules")
async def post_module(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    item = {**body, "key": body.get("key") or f"mod_{uuid.uuid4().hex[:8]}", "updated_at": now_iso()}
    document["nodeModules"] = [module for module in document["nodeModules"] if module.get("key") != item["key"]]
    document["nodeModules"].append(item)
    save(document)
    return await _publish(session, item, 201)


@router.patch("/api/node-modules/{key}")
async def patch_module(key: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    found = next((item for item in document["nodeModules"] if item.get("key") == key), None)
    if not found:
        found = {"key": key}
        document["nodeModules"].append(found)
    found.update(body)
    found["key"] = key
    found["updated_at"] = now_iso()
    save(document)
    return await _publish(session, found)


@router.delete("/api/node-modules/{key}")
async def remove_module(key: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    document["nodeModules"] = [item for item in document["nodeModules"] if item.get("key") != key]
    save(document)
    return await _publish(session, {"ok": True})


@router.post("/api/node-modules/reset-builtin")
async def reset_modules(session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    document["nodeModules"] = []
    save(document)
    return await _publish(session, {"ok": True})


@router.get("/api/auth/me")
async def auth_me(
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    document = load()
    header = request.headers.get("authorization")
    token = _token(request) or request.cookies.get(SESSION_COOKIE_NAME)
    user = await user_for_token(session, token, document)
    workspaces = []
    if user:
        requested = request.headers.get("X-Workspace-Id") or request.cookies.get(
            WORKSPACE_COOKIE_NAME
        )
        for access in await list_workspace_access(session, str(user["id"])):
            workspaces.append(
                {
                    "id": access.workspace.id,
                    "name": access.workspace.name,
                    "slug": access.workspace.slug,
                    "role": access.member.role,
                }
            )
        current = requested or (workspaces[0]["id"] if workspaces else None)
        effective = next(
            (item for item in workspaces if item["id"] == current),
            workspaces[0] if workspaces else None,
        )
        if effective:
            user = {**user, "role": effective["role"]}
            current = effective["id"]
        else:
            current = None
    return {
        "user": public_user(user, document["password_hashes"]) if user else None,
        "adminClaimed": bool(document.get("adminClaimed")),
        "adminClaimAllowed": settings.app_env.strip().lower() != "production",
        "workspaces": workspaces,
        "currentWorkspaceId": current if user else None,
    }


@router.post("/api/auth/claim-admin")
async def claim_admin(
    body: dict,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    if settings.app_env.strip().lower() == "production":
        return _fail(403, "生产管理员须由运维人员在服务器上初始化")
    document = load()
    if document.get("adminClaimed"):
        return _fail(409, "管理员密码已经设置过了")
    password = str(body.get("password") or "")
    if len(password) < 6:
        return _fail(400, "密码至少 6 位")
    user = document["users"][0]
    if body.get("email"):
        user["email"] = str(body["email"])
    set_password(document, user["id"], password)
    document["adminClaimed"] = True
    await ensure_workspace_member(
        session, DEFAULT_WORKSPACE_ID, user["id"], str(user.get("role") or "admin")
    )
    await session.commit()
    token = await issue_session(session, user["id"])
    save(document)
    payload = {"token": token, "user": public_user(user, document["password_hashes"])}
    response = JSONResponse(payload)
    set_session_cookie(response, request, token)
    await hub.publish_invalidate(
        current_workspace_id(),
        reason="auth_session",
    )
    return response


@router.post("/api/auth/login")
async def login(
    body: dict,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    document = load()
    email = str(body.get("email") or "").strip().lower()
    password = str(body.get("password") or "")
    _, identity_key, ip_key = login_rate_keys(
        request, email, trust_forwarded_for=settings.trust_forwarded_for
    )
    email_key = login_email_key(email)
    redis_client = getattr(request.app.state, "arq_pool", None)
    blocked, retry_after = await login_rate_limiter.check(
        redis_client,
        identity_key,
        ip_key,
        email_key,
    )
    if blocked:
        return JSONResponse(
            {
                "error": (
                    f"登录尝试过于频繁，请在 {retry_after} 秒后重试"
                )
            },
            status_code=429,
            headers={"Retry-After": str(retry_after)},
        )
    user = next((item for item in document["users"] if item["email"].lower() == email), None)
    if not user or user.get("status") == "disabled":
        await login_rate_limiter.record_failure(
            redis_client, identity_key, ip_key, email_key
        )
        return _fail(401, "邮箱或密码不正确")
    stored = document["password_hashes"].get(user["id"])
    if not stored:
        # 生产环境严禁免密首次登录接管账号；非生产环境也仅允许未初始化的默认主理人认领。
        allow_bootstrap = (
            settings.app_env.strip().lower() != "production"
            and not document.get("adminClaimed")
            and user.get("id") == "user_owner"
        )
        if not allow_bootstrap:
            await login_rate_limiter.record_failure(
                redis_client, identity_key, ip_key, email_key
            )
            return _fail(401, "邮箱或密码不正确")
        if len(password) < 6:
            await login_rate_limiter.record_failure(
                redis_client, identity_key, ip_key, email_key
            )
            return _fail(400, "首次登录请设置至少 6 位密码")
        set_password(document, user["id"], password)
        document["adminClaimed"] = True
    elif not verify_password(password, stored):
        await login_rate_limiter.record_failure(
            redis_client, identity_key, ip_key, email_key
        )
        return _fail(401, "邮箱或密码不正确")
    # 只在用户还没有任何工作区时兜底加入默认工作区。
    # 无条件加入会让「别的租户的成员」登录后自动获得默认工作区的访问权，
    # 多工作区隔离因此失效。
    if not await has_any_workspace(session, user["id"]):
        await ensure_workspace_member(
            session,
            DEFAULT_WORKSPACE_ID,
            user["id"],
            str(user.get("role") or "viewer"),
        )
    await session.commit()
    token = await issue_session(session, user["id"])
    save(document)
    # 仅清除当前账号/身份桶，不清除共享 IP 桶，防止同 IP 凭有效账号反复重置对其他账号的暴力尝试计数。
    await login_rate_limiter.clear(redis_client, identity_key, "", email_key)
    response = JSONResponse(
        {"token": token, "user": public_user(user, document["password_hashes"])}
    )
    set_session_cookie(response, request, token)
    return response


@router.post("/api/auth/change-password")
async def change_password(
    body: dict,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    user_id = current_user_id()
    if not user_id:
        return _fail(401, "请先登录")
    document = load()
    user = next(
        (item for item in document["users"] if item["id"] == user_id),
        None,
    )
    if not user:
        return _fail(404, "账号不存在")
    current_password = str(body.get("current_password") or "")
    new_password = str(body.get("new_password") or "")
    confirm_password = str(body.get("confirm_password") or "")
    stored = document["password_hashes"].get(user_id)
    if not stored or not verify_password(current_password, stored):
        return _fail(401, "当前密码不正确")
    if len(new_password) < 8:
        return _fail(400, "新密码至少 8 位")
    if confirm_password != new_password:
        return _fail(400, "两次输入的新密码不一致")
    if verify_password(new_password, stored):
        return _fail(400, "新密码不能与当前密码相同")
    set_password(document, user_id, new_password)
    token = await replace_user_sessions(session, user_id)
    save(document)
    response = JSONResponse(
        {
            "ok": True,
            "token": token,
            "user": public_user(user, document["password_hashes"]),
        }
    )
    set_session_cookie(response, request, token)
    return response


@router.post("/api/auth/logout")
async def logout(
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    token = _token(request) or request.cookies.get(SESSION_COOKIE_NAME)
    await revoke_session(session, token)
    response = JSONResponse({"ok": True})
    clear_session_cookie(response)
    return response


@router.get("/api/workspaces")
async def list_workspaces(
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    user_id = current_user_id()
    if not user_id:
        return _fail(401, "请先登录")
    accesses = await list_workspace_access(session, user_id)
    return {
        "currentWorkspaceId": current_workspace_id(),
        "workspaces": [
            {
                "id": access.workspace.id,
                "name": access.workspace.name,
                "slug": access.workspace.slug,
                "role": access.member.role,
            }
            for access in accesses
        ],
    }


@router.post("/api/workspaces")
async def post_workspace(
    body: dict,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    user_id = current_user_id()
    if not user_id:
        return _fail(401, "请先登录")
    access = await create_workspace(
        session,
        name=str(body.get("name") or "新工作区"),
        owner_user_id=user_id,
        owner_role="admin",
    )
    return JSONResponse(
        {
            "id": access.workspace.id,
            "name": access.workspace.name,
            "slug": access.workspace.slug,
            "role": access.member.role,
        },
        status_code=201,
    )


@router.get("/api/users")
async def list_users(session: AsyncSession = Depends(get_db_session)) -> list:
    document = load()
    workspace_id = current_workspace_id()
    rows = list(
        (
            await session.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == workspace_id
                )
            )
        ).scalars()
    )
    roles = {row.user_id: row.role for row in rows}
    return [
        {**public_user(user, document["password_hashes"]), "role": roles[user["id"]]}
        for user in document["users"]
        if user["id"] in roles
    ]


@router.post("/api/users")
async def post_user(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    email = str(body.get("email") or "").strip().lower()
    if not email:
        return _fail(400, "请填写邮箱")
    existing = next(
        (
            user
            for user in document["users"]
            if str(user.get("email") or "").lower() == email
        ),
        None,
    )
    if existing:
        current_member = (
            await session.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == current_workspace_id(),
                    WorkspaceMember.user_id == existing["id"],
                )
            )
        ).scalar_one_or_none()
        if current_member:
            return _fail(409, "该成员已在当前工作区")
        await ensure_workspace_member(
            session,
            current_workspace_id(),
            existing["id"],
            str(body.get("role") or "editor"),
        )
        await session.commit()
        return await _publish(
            session,
            {
                **public_user(existing, document["password_hashes"]),
                "role": body.get("role") or "editor",
            },
            201,
        )
    raw_password = str(body.get("password") or "")
    min_pw = 8 if settings.app_env.strip().lower() == "production" else 6
    if not raw_password or len(raw_password) < min_pw:
        return _fail(400, f"新建成员必须设置至少 {min_pw} 位初始密码")
    user = {
        "id": f"user_{uuid.uuid4().hex[:8]}",
        "email": email,
        "name": str(body.get("name") or "新成员"),
        "role": body.get("role") or "editor",
        "title": body.get("title") or "",
        "avatar_color": body.get("avatar_color") or "#60A5FA",
        "status": "active",
        "created_at": now_iso(),
    }
    document["users"].append(user)
    set_password(document, user["id"], raw_password)
    save(document)
    await ensure_workspace_member(
        session,
        current_workspace_id(),
        user["id"],
        str(user["role"]),
    )
    await session.commit()
    return await _publish(session, public_user(user, document["password_hashes"]), 201)


@router.patch("/api/users/{user_id}")
async def patch_user(user_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    member = (
        await session.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.workspace_id == current_workspace_id(),
                WorkspaceMember.user_id == user_id,
            )
        )
    ).scalar_one_or_none()
    if not member:
        return _fail(404, "当前工作区没有这个成员")
    user = next((item for item in document["users"] if item["id"] == user_id), None)
    if not user:
        return _fail(404, "成员不存在")
    other_memberships = list(
        (
            await session.execute(
                select(WorkspaceMember.id).where(
                    WorkspaceMember.user_id == user_id,
                    WorkspaceMember.workspace_id != current_workspace_id(),
                )
            )
        ).scalars()
    )
    global_fields = {"name", "title", "status", "email", "avatar_color", "password"}
    if other_memberships and any(key in body for key in global_fields):
        return _fail(
            403,
            "该成员同属其他工作区，仅允许修改当前工作区角色（不可跨工作区修改密码、邮箱或全局状态）",
        )
    requested_role = body.get("role")
    if requested_role is not None:
        if requested_role not in {"admin", "editor", "reviewer", "viewer"}:
            return _fail(400, "无效的成员角色")
        if member.role == "admin" and requested_role != "admin":
            admins = list(
                (
                    await session.execute(
                        select(WorkspaceMember.user_id).where(
                            WorkspaceMember.workspace_id == current_workspace_id(),
                            WorkspaceMember.role == "admin",
                        )
                    )
                ).scalars()
            )
            if len(admins) <= 1:
                return _fail(400, "当前工作区至少保留一位管理员")
        member.role = str(requested_role)
    if not other_memberships:
        for key in ("name", "title", "status", "email", "avatar_color"):
            if key in body:
                user[key] = body[key]
        if requested_role is not None:
            user["role"] = str(requested_role)
        if body.get("password"):
            new_pw = str(body["password"])
            min_pw = 8 if settings.app_env.strip().lower() == "production" else 6
            if len(new_pw) < min_pw:
                return _fail(400, f"密码至少 {min_pw} 位")
            set_password(document, user_id, new_pw)
            await replace_user_sessions(session, user_id)
    await session.commit()
    save(document)
    return await _publish(
        session,
        {
            **public_user(user, document["password_hashes"]),
            "role": member.role,
        },
    )


@router.delete("/api/users/{user_id}")
async def remove_user(user_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    current_members = list(
        (
            await session.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == current_workspace_id()
                )
            )
        ).scalars()
    )
    if len(current_members) <= 1:
        return _fail(400, "至少保留一位成员")
    target = next((item for item in current_members if item.user_id == user_id), None)
    if not target:
        return _fail(404, "当前工作区没有这个成员")
    admins = [item for item in current_members if item.role == "admin"]
    if target.role == "admin" and len(admins) <= 1:
        return _fail(400, "当前工作区至少保留一位管理员")
    await session.execute(
        delete(WorkspaceMember).where(
            WorkspaceMember.workspace_id == current_workspace_id(),
            WorkspaceMember.user_id == user_id,
        )
    )
    await session.commit()
    return await _publish(session, {"ok": True})


@router.post("/api/collab/presence")
async def post_presence(body: dict, request: Request) -> JSONResponse:
    user = getattr(request.state, "workbench_user", None)
    touch(str(body.get("clientId") or uuid.uuid4().hex[:8]), user, str(body.get("activeView") or "matrix"), body.get("skuId"))
    ws_id = current_workspace_id()
    online = presence_snapshot(ws_id)
    await hub.publish_presence(ws_id, online)
    return JSONResponse({"ok": True, "onlinePresence": online})


@router.post("/api/collab/comments")
async def post_comment(body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    user = getattr(request.state, "workbench_user", None)
    if not user:
        return _fail(401, "请先登录")
    comment = {
        "id": f"c_{uuid.uuid4().hex[:8]}",
        "sku_id": body.get("sku_id") or body.get("skuId"),
        "task_id": body.get("task_id") or body.get("taskId"),
        "node_id": body.get("node_id") or body.get("nodeId"),
        "author_id": user["id"],
        "author_name": user["name"],
        "author_role": user["role"],
        "author_color": user.get("avatar_color") or "#E5A93C",
        "content": str(body.get("content") or "").strip(),
        "resolved": False,
        "created_at": now_iso(),
    }
    if not comment["content"]:
        return _fail(400, "批注不能为空")
    document["comments"].insert(0, comment)
    save(document)
    return await _publish(session, comment, 201)


@router.patch("/api/collab/comments/{comment_id}/resolve")
async def resolve_comment(comment_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    found = next((item for item in document["comments"] if item["id"] == comment_id), None)
    if not found:
        return _fail(404, "批注不存在")
    found["resolved"] = True
    save(document)
    return await _publish(session, found)


@router.delete("/api/collab/comments/{comment_id}")
async def remove_comment(comment_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    document["comments"] = [item for item in document["comments"] if item["id"] != comment_id]
    save(document)
    return await _publish(session, {"ok": True})


def _collection_create(name: str, body: dict) -> dict:
    document = load()
    item = {"id": f"{name[:3]}_{uuid.uuid4().hex[:8]}", **body, "updated_at": now_iso(), "created_at": now_iso()}
    document[name].insert(0, item)
    save(document)
    return item


@router.get("/api/skills")
async def list_skills(session: AsyncSession = Depends(get_db_session)) -> list:
    """共享技能库（ai_skill）：工作台与 chat hub 读同一份数据。"""
    from app.ai import service as ai_service
    from app.ai.compat import skill_view

    rows = await ai_service.list_skills(session, current_workspace_id())
    return [skill_view(ai_service.skill_to_dict(row)) for row in rows]


async def _shared_skill(session: AsyncSession, skill_id: str):
    from sqlalchemy import select as _select

    from app.models import AiSkill

    return (
        await session.execute(
            _select(AiSkill).where(
                AiSkill.workspace_id == current_workspace_id(), AiSkill.id == skill_id
            )
        )
    ).scalar_one_or_none()


@router.post("/api/skills")
async def post_skill(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.ai import service as ai_service
    from app.ai.compat import skill_payload, skill_view

    skill = await ai_service.upsert_skill(
        session, current_workspace_id(), skill_payload(body), actor_id=current_user_id()
    )
    return await _publish(session, skill_view(ai_service.skill_to_dict(skill)), 201)


@router.patch("/api/skills/{skill_id}")
async def patch_skill(skill_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.ai import service as ai_service
    from app.ai.compat import skill_view

    skill = await _shared_skill(session, skill_id)
    if skill is None:
        return _fail(404, "技能不存在")
    if body.get("name"):
        skill.name = str(body["name"])[:120]
    if "description" in body:
        skill.description = str(body["description"] or "")
    if "instructions" in body:
        skill.body = str(body["instructions"] or "")
    if "trigger_keywords" in body:
        skill.tags = [str(tag) for tag in (body["trigger_keywords"] or [])]
    if "enabled" in body:
        skill.enabled = bool(body["enabled"])
    await session.commit()
    await session.refresh(skill)
    return await _publish(session, skill_view(ai_service.skill_to_dict(skill)))


@router.delete("/api/skills/{skill_id}")
async def remove_skill(skill_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.ai import service as ai_service

    if not await ai_service.delete_skill(session, current_workspace_id(), skill_id):
        return _fail(404, "技能不存在")
    return await _publish(session, {"ok": True})


def _bump_version(version: str) -> str:
    parts = (version or "1.0.0").split(".")
    while len(parts) < 3:
        parts.append("0")
    try:
        patch = int(parts[2]) + 1
    except ValueError:
        patch = 1
    return f"{parts[0]}.{parts[1]}.{patch}"


@router.post("/api/skills/{skill_id}/optimize")
async def optimize_skill(skill_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.ai import service as ai_service
    from app.ai.compat import skill_view

    skill = await _shared_skill(session, skill_id)
    if skill is None:
        return _fail(404, "技能不存在")
    goal = str(body.get("goal") or "更适合留白排版").strip()
    current = skill_view(ai_service.skill_to_dict(skill))
    revised = await optimize_copy(current, goal)
    if revised.get("description"):
        skill.description = revised["description"]
    skill.body = revised["instructions"]
    await session.commit()
    await session.refresh(skill)
    payload = {
        "skill": skill_view(ai_service.skill_to_dict(skill)),
        "changelog": revised["changelog"],
        "source": revised["source"],
    }
    await hub.publish_invalidate(current_workspace_id(), reason="skill_evolution")
    return JSONResponse(payload)


@router.get("/api/memories")
async def list_memories(session: AsyncSession = Depends(get_db_session)) -> list:
    """共享记忆库（ai_memory）：工作台与 chat hub 读写同一份数据。"""
    from app.ai import service as ai_service
    from app.ai.compat import memory_view

    rows = await ai_service.list_memories(session, current_workspace_id(), 200)
    return [memory_view(ai_service.memory_to_dict(row)) for row in rows]


@router.post("/api/memories")
async def post_memory(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.ai import service as ai_service
    from app.ai.compat import memory_content, memory_view

    content = memory_content(body)
    if not content:
        return _fail(400, "记忆内容不能为空")
    memory, _created = await ai_service.add_memory(
        session, current_workspace_id(), content, kind=str(body.get("kind") or "fact")[:20],
        source="workbench", actor_id=current_user_id(),
    )
    return await _publish(session, memory_view(ai_service.memory_to_dict(memory)), 201)


@router.patch("/api/memories/{memory_id}")
async def patch_memory(memory_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from sqlalchemy import select as _select

    from app.ai import core as ai_core
    from app.ai import service as ai_service
    from app.ai.compat import memory_view
    from app.models import AiMemory

    memory = (
        await session.execute(
            _select(AiMemory).where(
                AiMemory.workspace_id == current_workspace_id(), AiMemory.id == memory_id
            )
        )
    ).scalar_one_or_none()
    if memory is None:
        return _fail(404, "记忆不存在")
    new_content = str(body.get("content") or "").strip()
    if new_content:
        memory.content = ai_core.normalize_content(new_content)
        memory.content_hash = ai_core.content_hash(memory.content)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        return _fail(409, "已存在相同内容的记忆")
    await session.refresh(memory)
    return await _publish(session, memory_view(ai_service.memory_to_dict(memory)))


@router.delete("/api/memories/{memory_id}")
async def remove_memory(memory_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.ai import service as ai_service

    if not await ai_service.delete_memory(session, current_workspace_id(), memory_id):
        return _fail(404, "记忆不存在")
    return await _publish(session, {"ok": True})


@router.post("/api/evolution/dream")
async def dream(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.ai import service as ai_service
    from app.ai.compat import memory_view

    document = load()
    mode = str(body.get("mode") or "dream_consolidation")
    state = await build_state(session)
    failed = [task for task in state["tasks"] if task.get("status") == "FAILED"]
    paused = [task for task in state["tasks"] if task.get("status") == "PAUSED_FOR_APPROVAL"]
    signal = f"失败 {len(failed)} 格，待审批视频 {len(paused)} 条。"
    drafted = await dream_copy(mode, signal)
    stamp = now_iso()
    shared_skills = await ai_service.list_skills(session, current_workspace_id())
    target_skill_id = (
        shared_skills[0].id
        if shared_skills
        else (document["skills"][0]["id"] if document["skills"] else None)
    )
    mem_text = str(
        drafted["memory"].get("content")
        or drafted["memory"].get("summary")
        or drafted["summary"]
    ).strip()
    if mem_text:
        saved_mem, _ = await ai_service.add_memory(
            session,
            current_workspace_id(),
            mem_text,
            kind=str(drafted["memory"].get("category") or "lesson")[:20],
            source="evolution",
            actor_id=current_user_id(),
        )
        memory = memory_view(ai_service.memory_to_dict(saved_mem))
    else:
        memory = {
            "id": f"mem_{uuid.uuid4().hex[:8]}",
            **drafted["memory"],
            "created_at": stamp,
            "updated_at": stamp,
        }
    proposal = {
        "id": f"evo_{uuid.uuid4().hex[:8]}",
        **drafted["proposal"],
        "target_skill_id": target_skill_id,
        "created_at": stamp,
    }
    document["evolutionProposals"].insert(0, proposal)
    document["evolutionHistory"].insert(
        0,
        {
            "id": f"cycle_{uuid.uuid4().hex[:8]}",
            "mode": mode,
            "summary": drafted["summary"],
            "signals_analyzed": len(failed) + len(paused),
            "memories_created": 1,
            "proposals_created": 1,
            "created_at": stamp,
        },
    )
    save(document)
    payload = {"createdMemories": [memory], "createdProposals": [proposal], "source": drafted["source"]}
    await hub.publish_invalidate(
        current_workspace_id(),
        reason="memory_evolution",
    )
    return JSONResponse(payload)


@router.post("/api/evolution/proposals/{proposal_id}/apply")
async def apply_proposal(proposal_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    from app.models import AiSkill, utc_now as _utc_now

    document = load()
    proposal = next((item for item in document["evolutionProposals"] if item["id"] == proposal_id), None)
    if not proposal:
        return _fail(404, "提案不存在")
    proposal["status"] = "applied"
    target_id = proposal.get("target_skill_id")
    proposed_text = str(proposal.get("proposed_instructions") or "").strip()
    if target_id and proposed_text:
        shared_skill = (
            await session.execute(
                select(AiSkill).where(
                    AiSkill.workspace_id == current_workspace_id(),
                    AiSkill.id == str(target_id),
                )
            )
        ).scalar_one_or_none()
        if shared_skill is not None:
            shared_skill.body = f"{shared_skill.body or ''}\n{proposed_text}".strip()
            shared_skill.updated_at = _utc_now()
            await session.commit()
    skill = next((item for item in document["skills"] if item["id"] == target_id), None)
    if skill and proposed_text:
        skill["instructions"] = f"{skill.get('instructions') or ''}\n{proposed_text}".strip()
        skill["updated_at"] = now_iso()
    save(document)
    return await _publish(session, {"ok": True})


@router.post("/api/evolution/proposals/{proposal_id}/dismiss")
async def dismiss_proposal(proposal_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    proposal = next((item for item in document["evolutionProposals"] if item["id"] == proposal_id), None)
    if not proposal:
        return _fail(404, "提案不存在")
    proposal["status"] = "dismissed"
    save(document)
    return await _publish(session, {"ok": True})


@router.post("/api/copilot/chat")
async def post_copilot_chat(
    body: dict = Body(default_factory=dict),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    result = await run_copilot_chat(session, body)
    return JSONResponse(result)


@router.get("/api/marketplace/items")
async def get_marketplace_items(
    source: str | None = Query(default=None),
    kind: str | None = Query(default=None),
    q: str | None = Query(default=None),
) -> JSONResponse:
    return JSONResponse(
        list_marketplace_items(source=source, kind=kind, q=q),
        headers={"Cache-Control": "no-store"},
    )


@router.patch("/api/marketplace/items/{item_id}")
async def patch_marketplace_item(
    item_id: str,
    body: dict = Body(default_factory=dict),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    if not isinstance(body, dict) or not isinstance(body.get("enabled"), bool):
        return _fail(400, "enabled 必须为布尔值")
    return await _mutate_and_publish(
        session,
        toggle_marketplace_item(session, item_id, body["enabled"]),
    )


@router.post("/api/marketplace/items/{item_id}/launch")
async def post_marketplace_item_launch(
    item_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = launch_marketplace_item(item_id)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)
