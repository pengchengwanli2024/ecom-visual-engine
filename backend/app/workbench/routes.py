"""工作室界面使用的 HTTP 接口。出图仍交给现有的渲染队列。"""

from __future__ import annotations

import uuid
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Body, Depends, Header, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database import get_db_session
from app.models import AuditEvent, WorkspaceMember
from app.services.storage import sign_media_refs
from app.services.asset_lifecycle import (
    delete_orphan_objects,
    find_orphan_objects,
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
    pending_workspace_id,
    secret_ready,
    session_snapshot,
    sync_provider,
)
from app.workbench.presence import touch
from app.workbench.login_limiter import (
    LoginRateLimiter,
    login_rate_keys,
)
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
    bind_brand,
    build_state,
    cancel_task,
    create_brand,
    create_skus,
    create_task_node,
    delete_brand,
    delete_task_node,
    detect_task_text,
    discard_sku_workflow_draft,
    enqueue_task,
    extract_media,
    generate_workflow,
    import_extracted,
    load_node_context,
    localize_sku,
    materialize_url,
    node_chat,
    plan_sku,
    publish_sku_workflow,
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


def _arq(request: Request) -> Any:
    return getattr(request.app.state, "arq_pool", None)


def _token(request: Request) -> str | None:
    header = request.headers.get("authorization") or ""
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return None


@router.get("/api/state")
async def state(
    sku_offset: int = Query(default=0, ge=0),
    sku_limit: int | None = Query(default=None, ge=1, le=200),
    task_limit: int | None = Query(default=None, ge=1, le=5000),
    ids: str | None = None,
    minimal: bool = False,
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    sku_ids = (
        {item.strip() for item in ids.split(",") if item.strip()}
        if ids
        else None
    )
    return await build_state(
        session,
        sku_offset=sku_offset,
        sku_limit=sku_limit,
        task_limit=task_limit,
        sku_ids=sku_ids,
        minimal=minimal,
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


@router.patch("/api/engine/config")
async def patch_engine(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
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
    save(document)
    return await _publish(session, engine)


@router.post("/api/engine/comfy/test")
async def test_comfy(body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    server = str(body.get("server_url") or document["engineConfig"].get("server_url") or "")
    parsed = urlparse(server)
    if parsed.scheme not in {"http", "https"} or parsed.hostname in {None, "169.254.169.254"}:
        return _fail(400, "ComfyUI 地址不合法")
    try:
        async with httpx.AsyncClient(timeout=3) as client:
            response = await client.get(server.rstrip("/") + "/system_stats")
        ok = response.status_code < 500
        message = "ComfyUI 可连接" if ok else f"ComfyUI 返回 {response.status_code}"
    except Exception as exc:
        ok = False
        message = f"无法连接 ComfyUI：{exc}"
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
    try:
        brand = await create_brand(session, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, brand, 201)


@router.patch("/api/brands/{brand_id}")
async def patch_brand(brand_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        brand = await update_brand(session, brand_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, brand)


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
    try:
        created = await create_skus(session, items)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, created, 201)


@router.patch("/api/skus/{sku_id}/profile")
async def patch_profile(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        sku = await update_profile(session, sku_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, sku)


@router.post("/api/skus/{sku_id}/folder-media")
async def post_folder_media(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await add_folder_media(session, sku_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result, 201)


@router.delete("/api/skus/{sku_id}/folder-media")
async def delete_folder_media(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        sku = await remove_folder_media(session, sku_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, sku)


@router.patch("/api/skus/{sku_id}/brand")
async def patch_sku_brand(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        sku = await bind_brand(session, sku_id, body.get("brand_id"))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, sku)


@router.patch("/api/skus/{sku_id}/production")
async def patch_production(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        sku = await update_production(session, sku_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, sku)


@router.patch("/api/skus/{sku_id}/localization")
async def patch_sku_locale(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        sku = await update_localization(session, sku_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, sku)


@router.post("/api/skus/{sku_id}/localize")
async def post_localize(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await localize_sku(session, sku_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


@router.patch("/api/skus/{sku_id}/canvas")
async def patch_canvas(
    sku_id: str,
    body: dict,
    session: AsyncSession = Depends(get_db_session),
    canvas_revision: int | None = Header(default=None, alias="X-Canvas-Revision"),
) -> JSONResponse:
    try:
        result = await save_canvas(session, sku_id, body, canvas_revision)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


@router.post("/api/skus/{sku_id}/workflow/validate")
async def validate_workflow_route(
    sku_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = await validate_sku_workflow(session, sku_id)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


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
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(
        result,
        status_code=200 if result.get("idempotency_reused") else 201,
    )


@router.get("/api/workflow/runs/{run_id}")
async def get_workflow_run_route(
    run_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = await get_workflow_run(session, run_id)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


@router.post("/api/workflow/runs/{run_id}/cancel")
async def cancel_workflow_run_route(
    run_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = await cancel_workflow_run(
            session,
            run_id,
            getattr(request.state, "workbench_user", None),
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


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
    try:
        result = await list_ai_patch_events(
            session,
            sku_id,
            node_id=node_id,
            limit=limit,
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


@router.get("/api/skus/{sku_id}/workflow/runs")
async def list_workflow_runs_route(
    sku_id: str,
    limit: int = 20,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = await list_workflow_runs(session, sku_id, limit=limit)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


@router.patch("/api/workflow/runs/{run_id}")
async def update_workflow_run_route(
    run_id: str,
    body: dict,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        result = await update_workflow_run(session, run_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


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
    try:
        result = await discard_sku_workflow_draft(session, sku_id)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


@router.post("/api/skus/{sku_id}/tasks")
async def post_task(sku_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await create_task_node(session, sku_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result, 201)


@router.delete("/api/skus/{sku_id}/tasks/{task_id}")
async def remove_task(sku_id: str, task_id: str, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await delete_task_node(session, sku_id, task_id)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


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
    spec = blueprint_spec(str(body.get("blueprintId") or ""))
    if not spec:
        return _fail(404, "没有这个工作流模板")
    try:
        result = await commit_workflow(session, sku_id, spec, str(body.get("mode") or "replace"), bool(body.get("autoEnqueue")), _arq(request))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


@router.post("/api/skus/{sku_id}/workflow/generate")
async def post_generate(sku_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await generate_workflow(session, sku_id, body, _arq(request))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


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
    result = await trigger_videos(session, payload.get("sku_id"), _arq(request))
    return await _publish(session, result)


@router.patch("/api/tasks/{task_id}")
async def patch_task(task_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        task = await update_task(session, task_id, body)
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, task)


@router.post("/api/tasks/{task_id}/enqueue")
async def post_enqueue(task_id: str, body: dict | None, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        task = await enqueue_task(session, task_id, _arq(request), reset=bool((body or {}).get("resetRetry", True)))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, task)


@router.post("/api/tasks/{task_id}/cancel")
async def cancel_task_route(
    task_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    try:
        task = await cancel_task(
            session,
            task_id,
            getattr(request.state, "workbench_user", None),
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, task)


@router.post("/api/tasks/{task_id}/inpaint")
async def post_inpaint(task_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await submit_inpaint(session, task_id, body, _arq(request))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


@router.post("/api/tasks/{task_id}/outpaint")
async def post_outpaint(task_id: str, body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await submit_outpaint(session, task_id, body, _arq(request))
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return await _publish(session, result)


@router.post("/api/tasks/{task_id}/ocr")
async def post_ocr(task_id: str, body: dict, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    try:
        result = await detect_task_text(session, task_id, body or {})
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result)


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
    older_than_hours: int = Query(default=24, ge=1, le=24 * 365),
    prefix: str = Query(default="", max_length=200),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    candidates = await find_orphan_objects(
        session,
        older_than_hours=older_than_hours,
        key_prefix=prefix,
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
    result = await delete_orphan_objects(
        session,
        older_than_hours=int(body.get("olderThanHours") or 24),
        key_prefix=str(body.get("prefix") or ""),
    )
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
    code: str = "",
    state: str = "",
    error: str = "",
    session: AsyncSession = Depends(get_db_session),
) -> HTMLResponse:
    message = error or "授权完成"
    ok = False
    if not error:
        workspace_id = pending_workspace_id(state)
        context_tokens = (
            set_workspace_context("oauth_callback", workspace_id, "viewer")
            if workspace_id
            else None
        )
        try:
            document = load()
            account = await finish_callback(
                code, state, document["oauthConfigs"], session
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
    if _SECRET_KEYS.intersection(body):
        return _fail(400, "不要把密钥发给工作台，只填写环境变量名")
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
    document = load()
    config = next((item for item in document["oauthConfigs"] if item["provider"] == provider), None)
    origin = request.headers.get("origin") or str(request.base_url)
    try:
        payload = begin_authorize(provider, config, origin)
    except ValueError as exc:
        return _fail(400, str(exc))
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
    if parsed.hostname not in {"127.0.0.1", "localhost"}:
        try:
            from app.workbench.shape import assert_public_http_url

            assert_public_http_url(endpoint)
        except ValueError as exc:
            found["status"] = "error"
            found["last_message"] = str(exc)
            save(document)
            return JSONResponse({"ok": False, "message": str(exc)})
    try:
        async with httpx.AsyncClient(timeout=3) as client:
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
    result = await run_canvas_node(body, context)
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
    return {
        "user": public_user(user, document["password_hashes"]) if user else None,
        "adminClaimed": bool(document.get("adminClaimed")),
        "workspaces": workspaces,
        "currentWorkspaceId": current if user else None,
    }


@router.post("/api/auth/claim-admin")
async def claim_admin(
    body: dict,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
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
    redis_client = getattr(request.app.state, "arq_pool", None)
    blocked, retry_after = await login_rate_limiter.check(
        redis_client,
        identity_key,
        ip_key,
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
    if not user:
        await login_rate_limiter.record_failure(
            redis_client, identity_key, ip_key
        )
        return _fail(401, "邮箱或密码不正确")
    if user.get("status") == "disabled":
        return _fail(403, "该账号已停用")
    stored = document["password_hashes"].get(user["id"])
    if not stored:
        if len(password) < 6:
            return _fail(400, "首次登录请设置至少 6 位密码")
        set_password(document, user["id"], password)
    elif not verify_password(password, stored):
        await login_rate_limiter.record_failure(
            redis_client, identity_key, ip_key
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
    await login_rate_limiter.clear(redis_client, identity_key, ip_key)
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
    if body.get("password"):
        set_password(document, user["id"], str(body["password"]))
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
    for key in ("name", "role", "title", "status", "email", "avatar_color"):
        if key in body:
            user[key] = body[key]
    if body.get("password"):
        set_password(document, user_id, str(body["password"]))
    if body.get("role") in {"admin", "editor", "reviewer", "viewer"}:
        member.role = str(body["role"])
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
    await session.execute(
        delete(WorkspaceMember).where(
            WorkspaceMember.workspace_id == current_workspace_id(),
            WorkspaceMember.user_id == user_id,
        )
    )
    await session.commit()
    return await _publish(session, {"ok": True})


@router.post("/api/collab/presence")
async def post_presence(body: dict, request: Request, session: AsyncSession = Depends(get_db_session)) -> JSONResponse:
    document = load()
    user = getattr(request.state, "workbench_user", None)
    touch(str(body.get("clientId") or uuid.uuid4().hex[:8]), user, str(body.get("activeView") or "matrix"), body.get("skuId"))
    return await _publish(session, {"ok": True})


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
    await session.commit()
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
    document = load()
    mode = str(body.get("mode") or "dream_consolidation")
    state = await build_state(session)
    failed = [task for task in state["tasks"] if task.get("status") == "FAILED"]
    paused = [task for task in state["tasks"] if task.get("status") == "PAUSED_FOR_APPROVAL"]
    signal = f"失败 {len(failed)} 格，待审批视频 {len(paused)} 条。"
    drafted = await dream_copy(mode, signal)
    stamp = now_iso()
    memory = {
        "id": f"mem_{uuid.uuid4().hex[:8]}",
        **drafted["memory"],
        "created_at": stamp,
        "updated_at": stamp,
    }
    proposal = {
        "id": f"evo_{uuid.uuid4().hex[:8]}",
        **drafted["proposal"],
        "target_skill_id": document["skills"][0]["id"] if document["skills"] else None,
        "created_at": stamp,
    }
    document["memories"].insert(0, memory)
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
    document = load()
    proposal = next((item for item in document["evolutionProposals"] if item["id"] == proposal_id), None)
    if not proposal:
        return _fail(404, "提案不存在")
    proposal["status"] = "applied"
    skill = next((item for item in document["skills"] if item["id"] == proposal.get("target_skill_id")), None)
    if skill and proposal.get("proposed_instructions"):
        skill["instructions"] = f"{skill.get('instructions') or ''}\n{proposal['proposed_instructions']}".strip()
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
