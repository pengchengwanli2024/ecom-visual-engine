"""工作台扩展状态。渲染任务仍在数据库里，这里只放界面配置、成员和协作。"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
from pathlib import Path

from sqlalchemy import create_engine, delete, select, text
from sqlalchemy.orm import sessionmaker

from app.config import get_settings
from app.models import AppSetting, AppUser, WorkspaceDocument, utc_now
from app.workbench.shape import default_locales, now_iso
from app.workbench.workspaces import DEFAULT_WORKSPACE_ID, current_workspace_id

settings = get_settings()
DATA_PATH = Path(__file__).resolve().parents[2] / "data" / "workbench.json"
_LOCK = threading.Lock()
SESSION_TTL_SECONDS = 8 * 60 * 60
_GLOBAL_KEYS = {"users", "password_hashes", "adminClaimed"}
_STORAGE_VERSION = 3
_SYNC_DATABASE_URL = settings.database_url.replace(
    "postgresql+asyncpg://", "postgresql+psycopg://"
)
_SYNC_ENGINE = create_engine(_SYNC_DATABASE_URL, pool_pre_ping=True)
_SYNC_SESSION = sessionmaker(bind=_SYNC_ENGINE, expire_on_commit=False)


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return f"{salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, digest_hex = stored.split("$", 1)
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120_000)
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest.hex(), digest_hex)


def _workflows() -> list[dict]:
    stamp = now_iso()
    return [
        {
            "workflow_key": "wf_relight_main",
            "name": "主图重打光",
            "mode": "image",
            "pipeline": "抠图 → 重打光",
            "description": "锁住产品轮廓，重做棚拍背景和投影。",
            "default_model": "v1-5-pruned-emaonly.safetensors",
            "steps": 18,
            "cfg": 7.0,
            "sampler_name": "dpmpp_2m",
            "width": 768,
            "height": 768,
            "custom_json": None,
            "updated_at": stamp,
        },
        {
            "workflow_key": "wf_scene_style",
            "name": "场景风格",
            "mode": "image",
            "pipeline": "场景 + 品牌光线",
            "description": "把品牌光线和情绪板带进使用场景。",
            "default_model": "v1-5-pruned-emaonly.safetensors",
            "steps": 18,
            "cfg": 7.0,
            "sampler_name": "dpmpp_2m",
            "width": 768,
            "height": 768,
            "custom_json": None,
            "updated_at": stamp,
        },
        {
            "workflow_key": "wf_macro_detail",
            "name": "微距细节",
            "mode": "image",
            "pipeline": "裁切放大",
            "description": "放大材质和接缝，给参数留出干净底边。",
            "default_model": "v1-5-pruned-emaonly.safetensors",
            "steps": 18,
            "cfg": 7.0,
            "sampler_name": "dpmpp_2m",
            "width": 768,
            "height": 768,
            "custom_json": None,
            "updated_at": stamp,
        },
        {
            "workflow_key": "wf_i2v_video",
            "name": "图生视频",
            "mode": "video",
            "pipeline": "首帧 → 短视频",
            "description": "用已通过的静帧做首帧，按运镜生成短视频。",
            "default_model": "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
            "steps": 8,
            "cfg": 1.0,
            "sampler_name": "res_multistep",
            "width": 1024,
            "height": 576,
            "custom_json": None,
            "updated_at": stamp,
        },
    ]


def default_document() -> dict:
    stamp = now_iso()
    return {
        "sku_meta": {},
        "brand_meta": {},
        "asset_meta": {},
        "templates": [],
        "templates_managed": False,
        "engineConfig": {
            "execution_engine": "comfyui_api",
            "server_url": settings.comfyui_base_url,
            "client_id": "jaaz_studio_worker",
            "max_concurrent_jobs": settings.arq_max_jobs,
            "default_vlm_model": (
                settings.local_vlm_model
                if settings.vlm_provider.strip().lower() == "local"
                else (
                    settings.deepseek_planner_model
                    if settings.vlm_provider.strip().lower() == "deepseek"
                    else settings.vlm_planner_model
                )
            ),
            "default_image_model": "comfy-image",
            "default_video_model": "minimax-h3-i2v",
            "default_image_size": "1K",
            "default_video_duration": "5s",
            "default_video_aspect": "16:9",
            "routing_policy": getattr(settings, "compute_routing_policy", "local_batch"),
            "image_mode_preference": "inherit",
            "video_mode_preference": "inherit",
            "nano_banana_model": getattr(settings, "nano_banana_model", "gemini-nano-banana-3"),
            "cloud_video_provider": "gemini_video",
            "cloud_video_model": getattr(settings, "gemini_video_model", "gemini-omni-1.2-flash"),
            "last_ping_ok": None,
            "last_ping_message": "还没有测试 ComfyUI",
            "workflows": _workflows(),
        },
        "agentConfig": {
            "persona": "creative_director",
            "model_id": settings.vlm_planner_model,
            "thinking_level": "MEDIUM",
            "system_prompt": "你是跨境电商视觉导演。改提示词、留白和入队，不把文字画进底图。",
            "enable_search_grounding": False,
            "enable_mcp_tools": False,
            "custom_llm_base_url": settings.openai_base_url,
            "custom_llm_model": settings.openai_planner_model,
            "custom_llm_env_key_name": "OPENAI_API_KEY",
            "updated_at": stamp,
        },
        "connectors": [
            {
                "id": "conn_mcp_local",
                "name": "本地 MCP 工具",
                "type": "mcp",
                "provider": "mcp_http",
                "description": "给画布上的 HTTP 节点调用本机工具。默认只探测，不保存密钥。",
                "enabled": False,
                "endpoint_url": "http://127.0.0.1:8787/mcp",
                "transport": "streamable-http",
                "auth_env_var": "MCP_AUTH_TOKEN",
                "status": "disconnected",
                "last_message": "填写地址后可以测试握手",
                "discovered_tools": [],
                "updated_at": stamp,
            }
        ],
        "oauthConfigs": [
            {
                "provider": provider,
                "display_name": name,
                "client_id": "",
                "secret_env_var": env_name,
                "scopes": scopes,
                "auto_sync": False,
                "updated_at": stamp,
            }
            for provider, name, env_name, scopes in (
                ("github", "GitHub", "GITHUB_CLIENT_SECRET", "read:user repo"),
                ("notion", "Notion", "NOTION_CLIENT_SECRET", "read_content insert_content"),
                ("shopify", "Shopify", "SHOPIFY_CLIENT_SECRET", "read_products,write_products"),
                ("custom", "自定义 OAuth", "CUSTOM_OAUTH_CLIENT_SECRET", "openid profile"),
            )
        ],
        "researchReports": [],
        "localePresets": default_locales(),
        "nodeModules": [],
        "users": [
            {
                "id": "user_owner",
                "email": "owner@jaaz.local",
                "name": "主理人",
                "role": "admin",
                "title": "视觉负责人",
                "avatar_color": "#E5A93C",
                "status": "active",
                "created_at": stamp,
            }
        ],
        "password_hashes": {},
        "comments": [],
        "activityLog": [],
        "adminClaimed": False,
        "skills": [
            {
                "id": "skill_visual",
                "slug": "visual-director",
                "name": "视觉导演",
                "category": "visual",
                "version": "1.0.0",
                "description": "统一主图留白、光线和材质描述。",
                "instructions": "底图不写文字。主图留白放卖点，场景图只保留一个生活道具。",
                "trigger_keywords": ["主图", "留白", "光线"],
                "enabled": True,
                "isBuiltin": True,
                "usage_count": 0,
                "optimized_count": 0,
                "updated_at": stamp,
            },
            {
                "id": "skill_qa",
                "slug": "qa-gate",
                "name": "质检闸门",
                "category": "qa",
                "version": "1.0.0",
                "description": "低分和失败格先改提示词再重跑。",
                "instructions": "几何走样、留白区出现乱码、光影和品牌不一致时记为问题。",
                "trigger_keywords": ["质检", "重跑"],
                "enabled": True,
                "isBuiltin": True,
                "usage_count": 0,
                "optimized_count": 0,
                "updated_at": stamp,
            },
            {
                "id": "skill_ozon_product_image",
                "slug": "ozon-product-image",
                "name": "Ozon 商品图规范",
                "category": "visual",
                "version": "1.0.0",
                "description": "俄语区商品图的参考图分工、产品锁真、卖点证据与交付核对。",
                "instructions": (
                    "自家实拍图决定产品外观、颜色、材质、结构和比例；竞品图只参考版式、"
                    "配色和信息层级。底图不生成文案，俄文在底部安全区后贴。画面为 3:4，"
                    "单一主体完整展示并占 65%–80%。卖点必须有自家产品依据，不得添加竞品"
                    "造型、不存在功能、未证实参数、认证、价格、二维码、水印或平台标识。"
                ),
                "trigger_keywords": ["Ozon", "俄语", "商品图", "产品锁真", "卖点合规"],
                "enabled": True,
                "isBuiltin": True,
                "usage_count": 0,
                "optimized_count": 0,
                "updated_at": stamp,
            },
        ],
        "memories": [],
        "evolutionProposals": [],
        "evolutionHistory": [],
    }


def _merge_locale_defaults(workspace: dict, base: dict) -> None:
    stored_locales = [
        item
        for item in workspace.get("localePresets", [])
        if isinstance(item, dict) and item.get("code")
    ]
    existing_by_code = {item["code"]: item for item in stored_locales}
    built_in_order = [item["code"] for item in base["localePresets"]]
    workspace["localePresets"] = [
        existing_by_code.get(item["code"], item) for item in base["localePresets"]
    ] + [item for item in stored_locales if item["code"] not in built_in_order]


def _merge_builtin_skills(workspace: dict, base: dict) -> None:
    skills = [
        item
        for item in workspace.get("skills", [])
        if isinstance(item, dict) and item.get("slug")
    ]
    existing_slugs = {item["slug"] for item in skills}
    for item in base.get("skills", []):
        if item.get("slug") and item["slug"] not in existing_slugs:
            skills.append(dict(item))
            existing_slugs.add(item["slug"])
    workspace["skills"] = skills


def _legacy_storage_unlocked() -> dict:
    base = default_document()
    if not DATA_PATH.exists():
        return {
            "schema_version": _STORAGE_VERSION,
            **{key: base[key] for key in _GLOBAL_KEYS},
            "workspace_documents": {
                DEFAULT_WORKSPACE_ID: {
                    key: value
                    for key, value in base.items()
                    if key not in _GLOBAL_KEYS
                }
            },
        }

    stored = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    if int(stored.get("schema_version") or 0) in {2, 3} and isinstance(
        stored.get("workspace_documents"), dict
    ):
        stored["schema_version"] = _STORAGE_VERSION
        return stored

    # Migrate the original single-tenant JSON into the default workspace.
    workspace = {
        key: stored.get(key, value)
        for key, value in base.items()
        if key not in _GLOBAL_KEYS
    }
    return {
        "schema_version": _STORAGE_VERSION,
        **{
            key: stored.get(key, base[key])
            for key in _GLOBAL_KEYS
        },
        "workspace_documents": {DEFAULT_WORKSPACE_ID: workspace},
    }


def _app_user_to_dict(user: AppUser) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "role": user.role,
        "status": user.status,
        "title": user.title or "",
        "avatar_color": user.avatar_color or "#60A5FA",
        "created_at": user.created_at.isoformat(),
    }


def _write_storage_to_session(storage: dict, session) -> None:
    hashes = storage.get("password_hashes") or {}
    incoming_ids: set[str] = set()
    for raw_user in storage.get("users") or []:
        user_id = str(raw_user.get("id") or "").strip()
        email = str(raw_user.get("email") or "").strip().lower()
        if not user_id or not email:
            continue
        incoming_ids.add(user_id)
        row = session.get(AppUser, user_id)
        if row is None:
            row = AppUser(
                id=user_id,
                email=email,
                name=str(raw_user.get("name") or email),
                role=str(raw_user.get("role") or "viewer"),
                status=str(raw_user.get("status") or "active"),
                title=raw_user.get("title") or None,
                avatar_color=raw_user.get("avatar_color") or "#60A5FA",
                password_hash=hashes.get(user_id),
                created_at=utc_now(),
                updated_at=utc_now(),
            )
            session.add(row)
        else:
            row.email = email
            row.name = str(raw_user.get("name") or row.name)
            row.role = str(raw_user.get("role") or row.role)
            row.status = str(raw_user.get("status") or row.status)
            row.title = raw_user.get("title") or None
            row.avatar_color = raw_user.get("avatar_color") or row.avatar_color
            if user_id in hashes:
                row.password_hash = hashes.get(user_id)
            row.updated_at = utc_now()

    # 不在此处按快照差集删除 AppUser，避免并发的 load()->save() 把刚创建的新账号误删。

    for workspace_id, payload in (storage.get("workspace_documents") or {}).items():
        row = session.get(WorkspaceDocument, workspace_id)
        if row is None:
            session.add(
                WorkspaceDocument(
                    workspace_id=workspace_id,
                    payload=payload,
                    updated_at=utc_now(),
                )
            )
        else:
            row.payload = payload
            row.updated_at = utc_now()

    for key in ("adminClaimed",):
        row = session.get(AppSetting, key)
        value = bool(storage.get(key))
        if row is None:
            session.add(
                AppSetting(key=key, value=value, updated_at=utc_now())
            )
        else:
            row.value = value
            row.updated_at = utc_now()


def _write_storage_unlocked(storage: dict) -> None:
    with _SYNC_SESSION.begin() as session:
        session.execute(text("SELECT pg_advisory_xact_lock(55102931)"))
        _write_storage_to_session(storage, session)


def _read_storage_unlocked() -> dict:
    with _SYNC_SESSION() as session:
        session.execute(text("SELECT pg_advisory_xact_lock(55102931)"))
        users = list(session.execute(select(AppUser)).scalars())
        documents = list(session.execute(select(WorkspaceDocument)).scalars())
        if not users or not documents:
            storage = _legacy_storage_unlocked()
            storage["schema_version"] = _STORAGE_VERSION
            _write_storage_to_session(storage, session)
            session.commit()
            return storage

        admin_setting = session.get(AppSetting, "adminClaimed")
        return {
            "schema_version": _STORAGE_VERSION,
            "users": [_app_user_to_dict(user) for user in users],
            "password_hashes": {
                user.id: user.password_hash
                for user in users
                if user.password_hash
            },
            "adminClaimed": bool(admin_setting.value) if admin_setting else False,
            "workspace_documents": {
                row.workspace_id: dict(row.payload or {}) for row in documents
            },
        }


def _workspace_document(storage: dict, workspace_id: str) -> dict:
    base = default_document()
    documents = storage.setdefault("workspace_documents", {})
    workspace = documents.setdefault(workspace_id, {})
    for key, value in base.items():
        if key not in _GLOBAL_KEYS:
            workspace.setdefault(key, value)
    _merge_locale_defaults(workspace, base)
    _merge_builtin_skills(workspace, base)
    _upgrade_builtin_workflow_metadata(workspace, base)
    return workspace


def _upgrade_builtin_workflow_metadata(workspace: dict, base: dict) -> None:
    """Correct stale built-in model labels without replacing custom workflow JSON."""
    engine = workspace.get("engineConfig")
    if not isinstance(engine, dict):
        return
    defaults = {
        item["workflow_key"]: item
        for item in (base.get("engineConfig") or {}).get("workflows", [])
    }
    legacy_models = {
        "wf_relight_main": {"flux1-fill-dev.safetensors"},
        "wf_scene_style": {"flux1-dev-fp8.safetensors"},
        "wf_macro_detail": {"juggernautXL.safetensors"},
        "wf_i2v_video": {"wan2.1-i2v", "wan2.2-ti2v-5b"},
    }
    for item in engine.get("workflows") or []:
        if not isinstance(item, dict) or item.get("custom_json"):
            continue
        key = str(item.get("workflow_key") or "")
        if item.get("default_model") not in legacy_models.get(key, set()):
            continue
        default = defaults.get(key)
        if not default:
            continue
        for field in (
            "default_model",
            "steps",
            "cfg",
            "sampler_name",
            "width",
            "height",
        ):
            item[field] = default[field]
    if engine.get("default_video_model") in {
        "comfy-video",
        "wan2.1-i2v",
        "wan2.2-ti2v-5b",
    }:
        engine["default_video_model"] = base["engineConfig"]["default_video_model"]
    if (
        settings.vlm_provider.strip().lower() == "deepseek"
        and engine.get("default_vlm_model") in {"gemini-2.5-pro", "gemini-2.5-flash"}
    ):
        engine["default_vlm_model"] = settings.deepseek_planner_model
    if (
        settings.vlm_provider.strip().lower() == "local"
        and engine.get("default_vlm_model")
        in {
            "gemini-2.5-pro",
            "gemini-2.5-flash",
            "deepseek-chat",
        }
    ):
        engine["default_vlm_model"] = settings.local_vlm_model
    base_engine = base.get("engineConfig") if isinstance(base.get("engineConfig"), dict) else {}
    for additive_key, fallback_val in (
        ("routing_policy", base_engine.get("routing_policy", "local_batch")),
        ("image_mode_preference", base_engine.get("image_mode_preference", "inherit")),
        ("video_mode_preference", base_engine.get("video_mode_preference", "inherit")),
        ("nano_banana_model", base_engine.get("nano_banana_model", "gemini-nano-banana-3")),
        ("cloud_video_provider", base_engine.get("cloud_video_provider", "gemini_video")),
        ("cloud_video_model", base_engine.get("cloud_video_model", "gemini-omni-1.2-flash")),
    ):
        engine.setdefault(additive_key, fallback_val)


def load() -> dict:
    with _LOCK:
        storage = _read_storage_unlocked()
        workspace = _workspace_document(storage, current_workspace_id())
        return {
            **{key: storage.get(key) for key in _GLOBAL_KEYS},
            **workspace,
        }


def save(document: dict) -> None:
    with _LOCK:
        storage = _read_storage_unlocked()
        storage["schema_version"] = _STORAGE_VERSION
        for key in _GLOBAL_KEYS:
            if key in document:
                storage[key] = document[key]
        storage.setdefault("workspace_documents", {})[current_workspace_id()] = {
            key: value
            for key, value in document.items()
            if key not in _GLOBAL_KEYS
        }
        _write_storage_unlocked(storage)


def delete_workspace_document(workspace_id: str) -> None:
    with _LOCK:
        with _SYNC_SESSION.begin() as session:
            session.execute(
                delete(WorkspaceDocument).where(
                    WorkspaceDocument.workspace_id == workspace_id
                )
            )


def public_user(user: dict, hashes: dict) -> dict:
    safe = {key: value for key, value in user.items() if key != "password_hash"}
    safe["has_password"] = bool(hashes.get(user["id"]))
    return safe


def set_password(document: dict, user_id: str, password: str) -> None:
    document["password_hashes"][user_id] = _hash_password(password)
