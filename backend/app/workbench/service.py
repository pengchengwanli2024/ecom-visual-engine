"""把数据库里的 SKU、品牌和渲染任务投影成工作室界面需要的状态。"""

from __future__ import annotations

import hashlib
import json
import re
import uuid
from io import BytesIO
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from PIL import Image
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import flag_modified

from app.config import get_settings
from app.models import (
    Asset,
    BrandPreset,
    LayoutTemplate,
    RenderTask,
    SkuProject,
    WorkspaceMember,
    utc_now,
)
from app.services.image_geometry import outpaint_plan
from app.services.ocr_service import recognize_text
from app.services.storage import (
    decode_data_url,
    load_binary_ref,
    sign_media_refs,
    store_bytes,
)
from app.schemas import ProductClaimEvidence
from app.services.task_control import (
    ACTIVE_RENDER_STATUSES,
    render_job_id,
)
from app.services.translator import translate_overlay
from app.workbench.dialog import (
    canvas_agent_turn,
    chat_with_node,
    checkup_turn,
    choose_workflow_spec,
    complete_json,
)
from app.workbench.node_exec import execute_node, run_canvas_node  # noqa: F401
from app.services.vlm_planner import generate_sku_visual_plan
from app.services.ozon_product_image import approved_localized_claims, profile_to_meta
from app.services.visual_pipeline import (
    VisualContractError,
    assert_folder_media_allowed,
    planning_enqueue_ids,
)
from app.workbench.extras import (
    load,
    public_user,
    save,
)
from app.workbench.presence import snapshot as presence_snapshot
from app.workbench.workflow import validate_workflow
from app.workbench.workspaces import (
    current_user_id,
    current_workspace_id,
    list_workspace_access,
)
from app.workbench.shape import (
    WORKFLOW_KEY,
    assert_public_http_url,
    layout_to_studio,
    now_iso,
    studio_canvas,
    upgrade_canvas,
)

_IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}
_HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")
_TAG = re.compile(r"<(img|source|video)\b[^>]*>", re.I | re.S)
_SRC = re.compile(
    r"""(?:src|data-src|poster)\s*=\s*["']([^"']+)["']""",
    re.I,
)
_SRCSET = re.compile(r"""srcset\s*=\s*["']([^"']+)["']""", re.I)
_TITLE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
settings = get_settings()

_SUPPLIER_HOST_SUFFIXES = (
    "1688.com",
    "alibaba.com",
    "aliexpress.com",
    "made-in-china.com",
    "globalsources.com",
    "taobao.com",
)
_COMPETITOR_HOST_SUFFIXES = (
    "amazon.",
    "ozon.ru",
    "wildberries.ru",
    "temu.com",
    "etsy.com",
    "ebay.",
    "shopify.com",
)
_SOURCE_URL_WORDS = (
    "wholesale",
    "supplier",
    "factory",
    "manufacturer",
    "oem",
    "odm",
    "bulk",
    "1688",
    "批发",
    "货源",
    "工厂",
)
_COMPETITOR_URL_WORDS = (
    "/product/",
    "/products/",
    "/item/",
    "/dp/",
    "/collections/",
    "review",
    "rating",
)


def infer_asset_role(
    url: str,
    *,
    title: str = "",
    html: str = "",
) -> dict[str, Any]:
    """Suggest source vs competitor without treating the guess as authoritative."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    path = f"{parsed.path}?{parsed.query}".lower()
    text = f"{title}\n{html[:500_000]}".lower()
    if any(host == suffix or host.endswith("." + suffix) for suffix in _SUPPLIER_HOST_SUFFIXES):
        return {
            "role": "source",
            "confidence": 0.96,
            "reason": f"{host} 是常见货源/批发平台域名",
        }
    if any(host == suffix.rstrip(".") or suffix in host for suffix in _COMPETITOR_HOST_SUFFIXES):
        return {
            "role": "competitor",
            "confidence": 0.92,
            "reason": f"{host} 是常见零售/竞品平台域名",
        }
    path_source_hits = [word for word in _SOURCE_URL_WORDS if word in path]
    if path_source_hits:
        return {
            "role": "source",
            "confidence": 0.82,
            "reason": "URL 出现货源信号：" + "、".join(path_source_hits[:3]),
        }
    # 页面显式证据（起订量/批发/OEM、结构化数据）比通用 URL 词更可信，
    # 两者冲突时不能硬猜，交给人工确认。
    source_hits = [
        word
        for word in ("minimum order", "min. order", "wholesale", "oem", "odm", "起订量", "批发")
        if word in text
    ]
    moq_structured = bool(
        re.search(r'"minimum(?:OrderQuantity|_order_quantity)"\s*:', html, re.I)
    )
    competitor_hits = [word for word in _COMPETITOR_URL_WORDS if word in path]
    structured_product = bool(
        re.search(r'"@type"\s*:\s*"Product"', html, re.I)
        or re.search(r'<meta\b[^>]*property=["\']og:type["\'][^>]*content=["\']product["\']', html, re.I)
        or re.search(r'<meta\b[^>]*content=["\']product["\'][^>]*property=["\']og:type["\']', html, re.I)
    )
    if (source_hits or moq_structured) and competitor_hits:
        return {
            "role": "unknown",
            "confidence": 0.0,
            "reason": (
                "URL 呈零售结构（" + "、".join(competitor_hits[:2]) + "），"
                "但页面出现起订量/批发信号（"
                + "、".join((source_hits or ["最小起订量"])[:2])
                + "），证据冲突，请人工确认"
            ),
        }
    if source_hits:
        return {
            "role": "source",
            "confidence": 0.65,
            "reason": "页面正文出现货源信号：" + "、".join(source_hits[:3]),
        }
    if moq_structured:
        return {
            "role": "source",
            "confidence": 0.72,
            "reason": "页面结构化数据包含最小起订量",
        }
    if competitor_hits:
        return {
            "role": "competitor",
            "confidence": 0.68,
            "reason": "URL 呈商品详情/零售结构：" + "、".join(competitor_hits[:3]),
        }
    if structured_product:
        return {
            "role": "competitor",
            "confidence": 0.62,
            "reason": "页面包含结构化商品/OpenGraph Product 信号",
        }
    return {
        "role": "unknown",
        "confidence": 0.0,
        "reason": "没有足够证据自动判断，请人工确认",
    }


class WorkbenchError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _stamp(value: Any) -> str:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value or now_iso())


def _hex(value: Any, fallback: str) -> str:
    text = str(value or "").strip()
    return text.upper() if _HEX.match(text) else fallback


def _log(document: dict, action: str, target_type: str, label: str, user: dict | None = None) -> None:
    actor = user or (document["users"][0] if document["users"] else {"id": "system", "name": "系统", "role": "admin"})
    document["activityLog"].insert(
        0,
        {
            "id": uuid.uuid4().hex[:12],
            "actor_id": actor.get("id"),
            "actor_name": actor.get("name"),
            "actor_role": actor.get("role") or "editor",
            "action": action,
            "target_type": target_type,
            "target_label": label[:120],
            "created_at": now_iso(),
        },
    )
    document["activityLog"] = document["activityLog"][:80]


def task_to_studio(task: RenderTask) -> dict:
    payload = dict(task.prompt_payload or {})
    payload.setdefault("positive_prompt", "")
    payload.setdefault("safe_area", "left")
    payload.setdefault("overlay_copy_title", "")
    payload.setdefault("overlay_copy_sub", "")
    payload.setdefault("camera_movement", None)
    payload.setdefault("seed", 42100)
    return {
        "id": task.id,
        "sku_id": task.sku_id,
        "node_id": task.node_id,
        "task_type": task.task_type,
        "slot_index": task.slot_index,
        "title": payload.get("title") or task.task_type,
        "workflow_key": task.workflow_key,
        "prompt_payload": payload,
        "status": task.status,
        "retry_count": task.retry_count,
        "qa_score": task.qa_score,
        "qa_feedback": task.qa_feedback,
        "output_url": task.output_url,
        "source_frame_task_id": task.source_frame_task_id,
        "timeout_seconds": int(task.timeout_seconds or 600),
        "queue_generation": int(task.queue_generation or 0),
        "cancel_requested_at": (
            _stamp(task.cancel_requested_at) if task.cancel_requested_at else None
        ),
        "started_at": _stamp(task.started_at) if task.started_at else None,
        "heartbeat_at": _stamp(task.heartbeat_at) if task.heartbeat_at else None,
        "finished_at": _stamp(task.finished_at) if task.finished_at else None,
        "updated_at": _stamp(task.updated_at),
    }


def sku_to_studio(sku: SkuProject, meta: dict) -> dict:
    draft_canvas = upgrade_canvas(sku.canvas_json or {}, sku.id)
    published_canvas = (
        upgrade_canvas(sku.published_canvas_json, sku.id)
        if sku.published_canvas_json
        else None
    )
    has_unpublished_changes = (
        published_canvas is None
        or json.dumps(draft_canvas, sort_keys=True, separators=(",", ":"))
        != json.dumps(published_canvas, sort_keys=True, separators=(",", ":"))
    )
    return {
        "id": sku.id,
        "sku_code": sku.sku_code,
        "brand_id": sku.brand_id or "",
        "product_name": sku.product_name,
        "model_number": meta.get("model_number") or "",
        "category": meta.get("category") or "",
        "supplier_url": meta.get("supplier_url") or "",
        "notes": meta.get("notes") or "",
        "folder_path": meta.get("folder_path") or sku.sku_code,
        "variants": meta.get("variants") or [],
        "logo_urls": meta.get("logo_urls") or [],
        "extra_videos": meta.get("extra_videos") or [],
        "selling_points": list(sku.selling_points or []),
        "target_lang": meta.get("target_lang") or "zh",
        "copy_style": meta.get("copy_style") or "luxury_minimal",
        "marketplace_profile": profile_to_meta(meta.get("marketplace_profile")),
        "claim_evidence": meta.get("claim_evidence") or [],
        "delivery_checks": meta.get("delivery_checks") or [],
        "production_mode": meta.get("production_mode") or "image_and_video",
        "image_model": meta.get("image_model") or "",
        "video_model": meta.get("video_model") or "",
        "localized_copy": meta.get("localized_copy") or {},
        "source_images": list(sku.source_images or []),
        "cutout_image_url": sku.cutout_image_url or "",
        "competitor_images": list(sku.competitor_images or []),
        "competitor_layout_analysis": sku.competitor_analysis or "",
        "product_material_features": meta.get("product_material_features") or "",
        "canvas_json": draft_canvas,
        "canvas_revision": int(sku.canvas_revision or 0),
        "workflow_version": int(sku.canvas_version or 0),
        "workflow_published_at": _stamp(sku.canvas_published_at)
        if sku.canvas_published_at
        else None,
        "workflow_has_unpublished_changes": has_unpublished_changes,
        "status": sku.status,
        "created_at": _stamp(sku.created_at),
    }


def brand_to_studio(brand: BrandPreset, meta: dict) -> dict:
    palette = dict(brand.color_palette or {})
    return {
        "id": brand.id,
        "name": brand.name,
        "tagline": meta.get("tagline") or "",
        "target_audience": meta.get("target_audience") or "",
        "voice_tone": meta.get("voice_tone") or [],
        "logo_url": meta.get("logo_url") or "",
        "logo_dark_url": meta.get("logo_dark_url") or "",
        "display_font": meta.get("display_font") or "Plus Jakarta Sans",
        "body_font": meta.get("body_font") or "DM Sans",
        "color_palette": {
            "primary": _hex(palette.get("primary"), "#16181D"),
            "accent": _hex(palette.get("accent"), "#E5A93C"),
            "bg": _hex(palette.get("bg"), "#EAE4DC"),
            "secondary": _hex(palette.get("secondary"), "#2B2F3A"),
            "text": _hex(palette.get("text"), "#F3F4F6"),
        },
        "lighting_style": brand.lighting_style or "",
        "camera_lens": brand.camera_lens or "",
        "material_keywords": meta.get("material_keywords") or [],
        "visual_guidelines": meta.get("visual_guidelines") or "",
        "negative_prompts": brand.negative_prompts or "",
        "moodboard_urls": list(brand.moodboard_urls or []),
        "updated_at": meta.get("updated_at") or _stamp(brand.created_at),
    }


async def build_state(
    session: AsyncSession,
    *,
    sku_offset: int = 0,
    sku_limit: int | None = None,
    task_limit: int | None = None,
    sku_ids: set[str] | None = None,
    minimal: bool = False,
) -> dict:
    document = load()
    workspace_id = current_workspace_id()
    sku_stmt = select(SkuProject).where(SkuProject.workspace_id == workspace_id)
    if sku_ids:
        sku_stmt = sku_stmt.where(SkuProject.id.in_(sku_ids))
    sku_stmt = sku_stmt.order_by(SkuProject.created_at.desc())
    if task_limit is None:
        sku_stmt = sku_stmt.options(selectinload(SkuProject.render_tasks))
    total_skus = int(
        await session.scalar(
            select(func.count()).select_from(sku_stmt.order_by(None).subquery())
        )
        or 0
    )
    if sku_limit is not None:
        sku_stmt = sku_stmt.offset(max(0, sku_offset)).limit(sku_limit)
    skus = list((await session.execute(sku_stmt)).scalars())
    if task_limit is None:
        task_rows = [
            task
            for sku in skus
            for task in sorted(
                sku.render_tasks, key=lambda item: item.slot_index
            )
        ]
    else:
        task_rows = list(
            (
                await session.execute(
                    select(RenderTask)
                    .where(RenderTask.sku_id.in_([sku.id for sku in skus]))
                    .order_by(
                        RenderTask.sku_id.asc(),
                        RenderTask.slot_index.asc(),
                    )
                    .limit(task_limit)
                )
            ).scalars()
        )
    tasks = [task_to_studio(task) for task in task_rows]
    brands = []
    layouts = []
    assets = []
    if not minimal:
        brands = list(
            (
                await session.execute(
                    select(BrandPreset)
                    .where(BrandPreset.workspace_id == workspace_id)
                    .order_by(BrandPreset.created_at.asc())
                )
            ).scalars()
        )
        layouts = list(
            (
                await session.execute(
                    select(LayoutTemplate)
                    .where(LayoutTemplate.workspace_id == workspace_id)
                    .order_by(LayoutTemplate.created_at.asc())
                )
            ).scalars()
        )
        assets = list(
            (
                await session.execute(
                    select(Asset)
                    .where(Asset.workspace_id == workspace_id)
                    .order_by(Asset.created_at.desc())
                )
            ).scalars()
        )
    pagination = (
        {
            "offset": max(0, sku_offset),
            "limit": sku_limit,
            "total": total_skus,
            "has_more": (
                max(0, sku_offset) + len(skus) < total_skus
                if sku_limit is not None
                else False
            ),
        }
        if sku_limit is not None or sku_ids is not None
        else None
    )
    if document.get("templates_managed"):
        templates = document.get("templates") or []
    else:
        templates = [layout_to_studio(row) for row in layouts]
    asset_meta = document.get("asset_meta") or {}
    studio_assets = []
    seen: set[str] = set()
    for asset in assets:
        meta = asset_meta.get(asset.id) or {}
        seen.add(asset.url)
        studio_assets.append(
            {
                "id": asset.id,
                "asset_type": asset.asset_type,
                "url": asset.url,
                "label": meta.get("label") or asset.asset_type,
                "sku_code": meta.get("sku_code"),
                "tags": list(asset.tags or []),
                "created_at": _stamp(asset.created_at),
            }
        )
    for sku in skus:
        for kind, urls in (
            ("source", sku.source_images or []),
            ("competitor", sku.competitor_images or []),
            ("cutout", [sku.cutout_image_url] if sku.cutout_image_url else []),
        ):
            for url in urls:
                if not url or url in seen:
                    continue
                seen.add(url)
                studio_assets.append(
                    {
                        "id": f"derived_{hashlib.sha256(url.encode()).hexdigest()[:10]}",
                        "asset_type": kind,
                        "url": url,
                        "label": sku.sku_code,
                        "sku_code": sku.sku_code,
                        "tags": [kind],
                        "created_at": _stamp(sku.created_at),
                    }
                )
    active = sum(1 for task in tasks if task["status"] in {"RENDERING", "QA_CHECK"})
    queued = sum(1 for task in tasks if task["status"] == "PENDING")
    if sku_limit is not None or sku_ids is not None:
        active = int(
            await session.scalar(
                select(func.count())
                .select_from(RenderTask)
                .join(SkuProject, SkuProject.id == RenderTask.sku_id)
                .where(
                    SkuProject.workspace_id == workspace_id,
                    RenderTask.status.in_(["RENDERING", "QA_CHECK"]),
                )
            )
            or 0
        )
        queued = int(
            await session.scalar(
                select(func.count())
                .select_from(RenderTask)
                .join(SkuProject, SkuProject.id == RenderTask.sku_id)
                .where(
                    SkuProject.workspace_id == workspace_id,
                    RenderTask.status == "PENDING",
                )
            )
            or 0
        )
    minimal_state = {
        "skus": [
            sku_to_studio(sku, document["sku_meta"].get(sku.id, {}))
            for sku in skus
        ],
        "tasks": tasks,
        "queue": {
            "activeJobs": active,
            "queuedJobs": queued,
            "maxJobs": int(document["engineConfig"].get("max_concurrent_jobs") or 2),
        },
        "currentWorkspaceId": workspace_id,
        "pagination": pagination,
    }
    if minimal:
        return await sign_media_refs(minimal_state)
    hashes = document.get("password_hashes") or {}
    engine = document["engineConfig"]
    user_id = current_user_id()
    workspace_accesses = (
        await list_workspace_access(session, user_id) if user_id else []
    )
    workspace_members = list(
        (
            await session.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == workspace_id
                )
            )
        ).scalars()
    )
    member_roles = {member.user_id: member.role for member in workspace_members}
    visible_users = (
        [user for user in document["users"] if user["id"] in member_roles]
        if user_id
        else document["users"]
    )
    state = {
        "brands": [brand_to_studio(brand, document["brand_meta"].get(brand.id, {})) for brand in brands],
        "skus": [sku_to_studio(sku, document["sku_meta"].get(sku.id, {})) for sku in skus],
        "tasks": tasks,
        "templates": templates,
        "assets": studio_assets,
        "queue": {
            "activeJobs": active,
            "queuedJobs": queued,
            "maxJobs": int(engine.get("max_concurrent_jobs") or 2),
        },
        "engineConfig": engine,
        "agentConfig": document["agentConfig"],
        "connectors": document["connectors"],
        "oauthConfigs": document["oauthConfigs"],
        "researchReports": document["researchReports"],
        "localePresets": document["localePresets"],
        "nodeModules": document["nodeModules"],
        "users": [
            {
                **public_user(user, hashes),
                "role": member_roles.get(user["id"], user.get("role")),
            }
            for user in visible_users
        ],
        "onlinePresence": presence_snapshot(),
        "comments": document["comments"],
        "activityLog": document["activityLog"],
        "adminClaimed": bool(document.get("adminClaimed")),
        "skills": document["skills"],
        "memories": document["memories"],
        "evolutionProposals": document["evolutionProposals"],
        "evolutionHistory": document["evolutionHistory"],
        "currentWorkspaceId": workspace_id,
        "pagination": pagination,
        "workspaces": [
            {
                "id": item.workspace.id,
                "name": item.workspace.name,
                "slug": item.workspace.slug,
                "role": item.member.role,
            }
            for item in workspace_accesses
        ],
    }
    return await sign_media_refs(state)


async def materialize_url(value: str, prefix: str = "upload") -> str:
    if not value:
        return ""
    if value.startswith("data:"):
        decoded = decode_data_url(value)
        if decoded is None:
            raise WorkbenchError(400, "文件数据无法识别")
        content, mime = decoded
        if len(content) > 15 * 1024 * 1024:
            raise WorkbenchError(413, "文件超过 15MB")
        if mime == "image/jpg":
            mime = "image/jpeg"
        if not mime.startswith("image/") and not mime.startswith("video/"):
            raise WorkbenchError(400, "只接受图片或视频")
        ext = _IMAGE_TYPES.get(mime, ".mp4" if mime.startswith("video/") else ".png")
        return await store_bytes(f"{prefix}{ext}", content, mime)
    return value


def _palette(body: dict) -> dict[str, str]:
    raw = body.get("color_palette") if isinstance(body.get("color_palette"), dict) else {}
    return {
        "primary": _hex(raw.get("primary"), "#16181D"),
        "accent": _hex(raw.get("accent"), "#E5A93C"),
        "bg": _hex(raw.get("bg"), "#EAE4DC"),
        "secondary": _hex(raw.get("secondary"), "#2B2F3A"),
        "text": _hex(raw.get("text"), "#F3F4F6"),
    }


def _brand_meta_from(body: dict) -> dict:
    return {
        "tagline": body.get("tagline") or "",
        "target_audience": body.get("target_audience") or "",
        "voice_tone": body.get("voice_tone") or [],
        "logo_url": body.get("logo_url") or "",
        "logo_dark_url": body.get("logo_dark_url") or "",
        "display_font": body.get("display_font") or "Plus Jakarta Sans",
        "body_font": body.get("body_font") or "DM Sans",
        "material_keywords": body.get("material_keywords") or [],
        "visual_guidelines": body.get("visual_guidelines") or "",
        "updated_at": now_iso(),
    }


async def create_brand(session: AsyncSession, body: dict) -> dict:
    document = load()
    brand = BrandPreset(
        workspace_id=current_workspace_id(),
        name=str(body.get("name") or "未命名品牌").strip()[:100],
        color_palette=_palette(body),
        lighting_style=str(body.get("lighting_style") or "soft diffused studio lighting"),
        camera_lens=str(body.get("camera_lens") or "85mm f/2.8"),
        negative_prompts=str(body.get("negative_prompts") or "text, watermark, logo, deformed product"),
        moodboard_urls=list(body.get("moodboard_urls") or []),
    )
    session.add(brand)
    await session.flush()
    document["brand_meta"][brand.id] = _brand_meta_from(body)
    _log(document, "创建品牌", "settings", brand.name)
    await session.commit()
    save(document)
    return brand_to_studio(brand, document["brand_meta"][brand.id])


async def update_brand(session: AsyncSession, brand_id: str, body: dict) -> dict:
    brand = (
        await session.execute(
            select(BrandPreset).where(
                BrandPreset.id == brand_id,
                BrandPreset.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not brand:
        raise WorkbenchError(404, "品牌不存在")
    document = load()
    if body.get("name"):
        brand.name = str(body["name"])[:100]
    if "color_palette" in body:
        brand.color_palette = _palette(body)
        flag_modified(brand, "color_palette")
    for field in ("lighting_style", "camera_lens", "negative_prompts"):
        if field in body and body[field] is not None:
            setattr(brand, field, str(body[field]))
    if "moodboard_urls" in body:
        brand.moodboard_urls = list(body.get("moodboard_urls") or [])
        flag_modified(brand, "moodboard_urls")
    meta = document["brand_meta"].get(brand_id, {})
    meta.update(_brand_meta_from({**meta, **body}))
    document["brand_meta"][brand_id] = meta
    await session.commit()
    save(document)
    return brand_to_studio(brand, meta)


async def delete_brand(session: AsyncSession, brand_id: str) -> None:
    brand = (
        await session.execute(
            select(BrandPreset).where(
                BrandPreset.id == brand_id,
                BrandPreset.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not brand:
        raise WorkbenchError(404, "品牌不存在")
    document = load()
    document["brand_meta"].pop(brand_id, None)
    await session.delete(brand)
    await session.commit()
    save(document)


async def suggest_brand(session: AsyncSession, body: dict) -> dict:
    brief = str(body.get("brief") or body.get("name") or "新品牌")
    category = str(body.get("category") or "跨境电商商品")
    palettes = [
        ("#16181D", "#E5A93C", "#EAE4DC"),
        ("#0F131A", "#60A5FA", "#1E2430"),
        ("#26211D", "#C2884D", "#F3EFEA"),
    ]
    primary, accent, bg = palettes[hash(brief) % len(palettes)]
    suggestion = await complete_json(
        "你是跨境电商品牌视觉总监。只输出 JSON："
        '{"name":"品牌名","tagline":"一句品牌口号","primary":"#RRGGBB",'
        '"accent":"#RRGGBB","bg":"#RRGGBB","lighting_style":"",'
        '"camera_lens":"","visual_guidelines":"","negative_prompts":""}。'
        "色彩必须是六位十六进制，视觉规范避免画面文字。",
        f"品牌理念：{brief}\n商品类目：{category}",
    )
    if isinstance(suggestion, dict):
        primary = _hex(suggestion.get("primary"), primary)
        accent = _hex(suggestion.get("accent"), accent)
        bg = _hex(suggestion.get("bg"), bg)
    return await create_brand(
        session,
        {
            "name": str((suggestion or {}).get("name") or brief)[:24],
            "tagline": str((suggestion or {}).get("tagline") or brief)[:80],
            "color_palette": {"primary": primary, "accent": accent, "bg": bg},
            "lighting_style": str(
                (suggestion or {}).get("lighting_style")
                or "soft studio light, clean negative space"
            )[:255],
            "camera_lens": str(
                (suggestion or {}).get("camera_lens") or "50mm f/2.8"
            )[:100],
            "visual_guidelines": str(
                (suggestion or {}).get("visual_guidelines")
                or "主图留白放卖点，底图不出现文字。"
            )[:1000],
            "negative_prompts": str(
                (suggestion or {}).get("negative_prompts")
                or "text, watermark, logo, clutter"
            )[:1000],
        },
    )


def _current_templates(document: dict, layouts: list[LayoutTemplate]) -> list[dict]:
    if document.get("templates_managed"):
        return list(document.get("templates") or [])
    return [layout_to_studio(row) for row in layouts]


async def _layouts(session: AsyncSession) -> list[LayoutTemplate]:
    return list(
        (
            await session.execute(
                select(LayoutTemplate)
                .where(LayoutTemplate.workspace_id == current_workspace_id())
                .order_by(LayoutTemplate.created_at.asc())
            )
        ).scalars()
    )


async def save_templates(session: AsyncSession, templates: list[dict]) -> None:
    document = load()
    document["templates"] = templates
    document["templates_managed"] = True
    save(document)


async def create_skus(session: AsyncSession, items: list[dict]) -> dict:
    document = load()
    workspace_id = current_workspace_id()
    created = []
    for item in items:
        brand_id = item.get("brand_id") or None
        if brand_id:
            brand = (
                await session.execute(
                    select(BrandPreset.id).where(
                        BrandPreset.id == brand_id,
                        BrandPreset.workspace_id == workspace_id,
                    )
                )
            ).scalar_one_or_none()
            if not brand:
                raise WorkbenchError(404, "品牌不存在或不属于当前工作区")
        source = await materialize_url(str(item.get("source_image_url") or ""), "source")
        sources = [source] if source else [await materialize_url(url, "source") for url in item.get("source_images") or []]
        sources = [url for url in sources if url]
        competitor = await materialize_url(str(item.get("competitor_image_url") or ""), "competitor")
        competitors = [competitor] if competitor else list(item.get("competitor_images") or [])
        sku = SkuProject(
            workspace_id=workspace_id,
            sku_code=str(item.get("sku_code") or f"SKU-{uuid.uuid4().hex[:4]}").strip()[:100],
            brand_id=brand_id,
            product_name=str(item.get("product_name") or "未命名商品").strip()[:200],
            selling_points=list(item.get("selling_points") or []),
            source_images=sources,
            competitor_images=[url for url in competitors if url],
            status="DRAFT",
            canvas_json={"nodes": [], "edges": []},
        )
        session.add(sku)
        await session.flush()
        document["sku_meta"][sku.id] = {
            "model_number": item.get("model_number") or "",
            "category": item.get("category") or "",
            "supplier_url": item.get("supplier_url") or "",
            "notes": item.get("notes") or "",
            "folder_path": sku.sku_code,
            "variants": item.get("variants") or [],
            "logo_urls": [],
            "extra_videos": [],
            "target_lang": item.get("target_lang") or "zh",
            "copy_style": item.get("copy_style") or "luxury_minimal",
            "marketplace_profile": profile_to_meta(item.get("marketplace_profile")),
            "claim_evidence": [],
            "delivery_checks": [],
            "production_mode": item.get("production_mode") or "image_and_video",
            "image_model": item.get("image_model") or "",
            "video_model": item.get("video_model") or "",
            "localized_copy": {},
            "product_material_features": "",
        }
        sku.canvas_json = studio_canvas(sku.id, [])
        flag_modified(sku, "canvas_json")
        created.append({"sku": sku_to_studio(sku, document["sku_meta"][sku.id])})
    _log(document, "新建 SKU", "sku", f"{len(created)} 个批次")
    await session.commit()
    save(document)
    return {"created": created}


async def _require_sku(session: AsyncSession, sku_id: str) -> SkuProject:
    sku = (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not sku:
        raise WorkbenchError(404, "SKU 不存在")
    return sku


async def update_profile(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    if body.get("product_name"):
        sku.product_name = str(body["product_name"])[:200]
    if "selling_points" in body and isinstance(body["selling_points"], list):
        sku.selling_points = [str(item) for item in body["selling_points"]]
        flag_modified(sku, "selling_points")
    for key in ("model_number", "category", "supplier_url", "notes", "folder_path", "product_material_features"):
        if key in body:
            meta[key] = body[key] or ""
    if "marketplace_profile" in body:
        meta["marketplace_profile"] = profile_to_meta(body["marketplace_profile"])
    if isinstance(body.get("claim_evidence"), list):
        claims = [
            ProductClaimEvidence.model_validate(item).model_dump()
            for item in body["claim_evidence"]
            if isinstance(item, dict)
        ]
        meta["claim_evidence"] = claims
        if profile_to_meta(meta.get("marketplace_profile")) == "ozon_product_image":
            approved = approved_localized_claims(
                ProductClaimEvidence.model_validate(item) for item in claims
            )
            tasks = list(
                (
                    await session.execute(
                        select(RenderTask)
                        .where(RenderTask.sku_id == sku.id)
                        .order_by(RenderTask.slot_index.asc())
                    )
                ).scalars()
            )
            image_index = 0
            for task in tasks:
                payload = dict(task.prompt_payload or {})
                brief = payload.get("product_brief")
                if isinstance(brief, dict):
                    payload["product_brief"] = {
                        **brief,
                        "claims": claims,
                    }
                if approved:
                    payload["overlay_copy_sub"] = approved[
                        image_index % len(approved)
                    ]
                    if task.task_type != "video":
                        image_index += 1
                else:
                    payload["overlay_copy_sub"] = ""
                task.prompt_payload = payload
                flag_modified(task, "prompt_payload")
    if "variants" in body:
        meta["variants"] = body["variants"] or []
    await session.commit()
    save(document)
    return sku_to_studio(sku, meta)


async def add_folder_media(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    folder = str(body.get("folderType") or "")
    if folder not in {"source", "competitor", "logo", "video"}:
        raise WorkbenchError(400, "无效的子目录类型")
    raw_media = str(body.get("dataUrl") or body.get("url") or "")
    evidence_class = body.get("evidence_class")
    if evidence_class is not None and not isinstance(evidence_class, str):
        raise WorkbenchError(422, "evidence_class 必须是字符串")
    try:
        assert_folder_media_allowed(folder, raw_media, evidence_class)
    except VisualContractError as exc:
        raise WorkbenchError(422, f"{exc.code}: {exc.message}") from exc
    url = await materialize_url(raw_media, folder)
    try:
        assert_folder_media_allowed(folder, url, evidence_class)
    except VisualContractError as exc:
        raise WorkbenchError(422, f"{exc.code}: {exc.message}") from exc
    if not url:
        raise WorkbenchError(400, "请提供要上传的文件")
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    if folder == "source":
        sku.source_images = [*(sku.source_images or []), url]
        flag_modified(sku, "source_images")
    elif folder == "competitor":
        sku.competitor_images = [*(sku.competitor_images or []), url]
        flag_modified(sku, "competitor_images")
    elif folder == "logo":
        meta["logo_urls"] = [*(meta.get("logo_urls") or []), url]
    else:
        meta["extra_videos"] = [*(meta.get("extra_videos") or []), url]
    asset = Asset(
        workspace_id=sku.workspace_id,
        asset_type=folder if folder != "video" else "video",
        url=url,
        tags=[body.get("label") or sku.sku_code],
    )
    session.add(asset)
    await session.flush()
    document["asset_meta"][asset.id] = {"label": body.get("label") or sku.sku_code, "sku_code": sku.sku_code}
    await session.commit()
    save(document)
    return {"url": url, "sku": sku_to_studio(sku, meta)}


async def remove_folder_media(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    folder = str(body.get("folderType") or "")
    url = str(body.get("url") or "")
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    if folder == "source":
        sku.source_images = [item for item in (sku.source_images or []) if item != url]
        flag_modified(sku, "source_images")
    elif folder == "competitor":
        sku.competitor_images = [item for item in (sku.competitor_images or []) if item != url]
        flag_modified(sku, "competitor_images")
    elif folder == "logo":
        meta["logo_urls"] = [item for item in (meta.get("logo_urls") or []) if item != url]
    elif folder == "video":
        meta["extra_videos"] = [item for item in (meta.get("extra_videos") or []) if item != url]
    else:
        raise WorkbenchError(400, "无效的子目录类型")
    await session.commit()
    save(document)
    return sku_to_studio(sku, meta)


async def bind_brand(session: AsyncSession, sku_id: str, brand_id: str | None) -> dict:
    sku = await _require_sku(session, sku_id)
    if brand_id:
        brand = (
            await session.execute(
                select(BrandPreset.id).where(
                    BrandPreset.id == brand_id,
                    BrandPreset.workspace_id == current_workspace_id(),
                )
            )
        ).scalar_one_or_none()
        if not brand:
            raise WorkbenchError(404, "品牌不存在或不属于当前工作区")
    sku.brand_id = brand_id or None
    await session.commit()
    document = load()
    return sku_to_studio(sku, document["sku_meta"].get(sku.id, {}))


async def update_production(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    for key in ("production_mode", "image_model", "video_model"):
        if body.get(key):
            meta[key] = body[key]
    save(document)
    return sku_to_studio(sku, meta)


async def update_localization(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    meta["target_lang"] = body.get("target_lang") or meta.get("target_lang") or "zh"
    meta["copy_style"] = body.get("copy_style") or meta.get("copy_style") or "luxury_minimal"
    save(document)
    return sku_to_studio(sku, meta)


async def localize_sku(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    lang = str(body.get("target_lang") or "en")
    style = str(body.get("copy_style") or "luxury_minimal")
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    locale = next((item for item in document["localePresets"] if item["code"] == lang), None)
    direction = (locale or {}).get("direction") or ("rtl" if lang == "ar" else "ltr")
    safe = (locale or {}).get("preferredSafeArea") or ("right" if direction == "rtl" else "left")
    res = await session.execute(select(RenderTask).where(RenderTask.sku_id == sku.id))
    tasks = list(res.scalars())
    known_langs = {"zh", "en", "ja", "de", "fr", "ar", "ru"}
    translated_points = []
    for point in sku.selling_points or []:
        if lang in known_langs:
            title, _sub = await translate_overlay(point, "", lang)  # type: ignore[arg-type]
            translated_points.append(title)
        else:
            translated_points.append(point)
    for task in tasks:
        payload = dict(task.prompt_payload or {})
        title = str(payload.get("overlay_copy_title") or "")
        sub = str(payload.get("overlay_copy_sub") or "")
        if lang in known_langs and (title or sub):
            title, sub = await translate_overlay(title, sub, lang)  # type: ignore[arg-type]
        payload["overlay_copy_title"] = title
        payload["overlay_copy_sub"] = sub
        payload["copy_lang"] = lang
        payload["copy_style"] = style
        payload["text_direction"] = direction
        if task.task_type != "video":
            payload["safe_area"] = safe
        task.prompt_payload = payload
        flag_modified(task, "prompt_payload")
    meta["target_lang"] = lang
    meta["copy_style"] = style
    meta.setdefault("localized_copy", {})[lang] = {
        "lang": lang,
        "style": style,
        "direction": direction,
        "product_name": sku.product_name,
        "selling_points": translated_points or list(sku.selling_points or []),
        "layout_safe_verified": True,
        "updated_at": now_iso(),
    }
    _log(document, "本地化文案", "sku", sku.sku_code)
    await session.commit()
    save(document)
    return {"ok": True, "sku_id": sku.id, "target_lang": lang}


async def save_canvas(
    session: AsyncSession,
    sku_id: str,
    body: dict,
    expected_revision: int | None = None,
) -> dict:
    sku = await _require_sku(session, sku_id)
    current_revision = int(sku.canvas_revision or 0)
    if expected_revision is not None and expected_revision != current_revision:
        raise WorkbenchError(
            409,
            "画布已被其他成员修改，请刷新后重新应用你的改动",
        )
    sku.canvas_json = {"nodes": body.get("nodes") or [], "edges": body.get("edges") or []}
    sku.canvas_revision = current_revision + 1
    flag_modified(sku, "canvas_json")
    await session.commit()
    return {"ok": True, "canvas_revision": sku.canvas_revision}


async def validate_sku_workflow(session: AsyncSession, sku_id: str) -> dict:
    sku = await _require_sku(session, sku_id)
    task_rows = list(
        (
            await session.execute(
                select(RenderTask.id, RenderTask.node_id).where(
                    RenderTask.sku_id == sku.id
                )
            )
        ).all()
    )
    task_ids = {
        reference
        for task_id, node_id in task_rows
        for reference in (task_id, node_id)
    }
    issues = validate_workflow(
        sku.canvas_json,
        task_ids=task_ids,
        source_image_count=len(sku.source_images or []),
        brand_bound=bool(sku.brand_id),
    )
    return {
        "valid": not any(issue["severity"] == "error" for issue in issues),
        "issues": issues,
        "workflow_version": int(sku.canvas_version or 0),
    }


async def publish_sku_workflow(session: AsyncSession, sku_id: str) -> dict:
    sku = await _require_sku(session, sku_id)
    validation = await validate_sku_workflow(session, sku_id)
    if not validation["valid"]:
        return validation
    document = load()
    sku.published_canvas_json = json.loads(json.dumps(sku.canvas_json or {}))
    sku.canvas_version = int(sku.canvas_version or 0) + 1
    sku.canvas_published_at = utc_now()
    flag_modified(sku, "published_canvas_json")
    _log(document, "发布工作流", "sku", f"{sku.sku_code} v{sku.canvas_version}")
    await session.commit()
    save(document)
    return {
        "valid": True,
        "issues": validation["issues"],
        "workflow_version": sku.canvas_version,
        "published_at": _stamp(sku.canvas_published_at),
    }


async def discard_sku_workflow_draft(session: AsyncSession, sku_id: str) -> dict:
    sku = await _require_sku(session, sku_id)
    if not sku.published_canvas_json:
        raise WorkbenchError(409, "当前工作流还没有已发布版本")
    document = load()
    sku.canvas_json = json.loads(json.dumps(sku.published_canvas_json))
    flag_modified(sku, "canvas_json")
    _log(document, "放弃工作流草稿", "sku", sku.sku_code)
    await session.commit()
    save(document)
    return sku_to_studio(sku, document["sku_meta"].get(sku.id, {}))


async def _replace_tasks(session: AsyncSession, sku: SkuProject, specs: list[dict]) -> list[RenderTask]:
    await session.execute(delete(RenderTask).where(RenderTask.sku_id == sku.id))
    await session.flush()
    created: list[RenderTask] = []
    for index, spec in enumerate(specs):
        task_type = spec.get("task_type") or "scene"
        if task_type not in WORKFLOW_KEY:
            task_type = "scene"
        status = "PAUSED_FOR_APPROVAL" if task_type == "video" else "PENDING"
        task = RenderTask(
            sku_id=sku.id,
            node_id=f"node_{uuid.uuid4().hex[:10]}",
            slot_index=index,
            task_type=task_type,
            workflow_key=WORKFLOW_KEY[task_type],
            prompt_payload={
                "title": spec.get("title") or task_type,
                "positive_prompt": spec.get("positive_prompt") or f"{sku.product_name} product photo, no letters",
                "camera_movement": spec.get("camera_movement"),
                "safe_area": spec.get("safe_area") or "left",
                "overlay_copy_title": spec.get("overlay_copy_title") or "",
                "overlay_copy_sub": spec.get("overlay_copy_sub") or "",
                "seed": 42100 + index,
                "aspect_ratio": spec.get("aspect_ratio"),
                "marketplace_profile": profile_to_meta(
                    spec.get("marketplace_profile")
                ),
                "product_brief": spec.get("product_brief"),
                "text_layers": spec.get("text_layers") or [],
                "image_transform": spec.get("image_transform"),
            },
            status=status,
            timeout_seconds=(
                settings.render_video_timeout_seconds
                if task_type == "video"
                else settings.render_image_timeout_seconds
            ),
        )
        session.add(task)
        created.append(task)
    await session.flush()
    return created


def _prepare_task_enqueue(task: RenderTask, *, reset: bool) -> None:
    task.status = "PENDING"
    task.queue_generation = int(task.queue_generation or 0) + 1
    task.cancel_requested_at = None
    task.started_at = None
    task.heartbeat_at = None
    task.finished_at = None
    if reset:
        task.retry_count = 0
        task.qa_score = None


async def plan_sku(session: AsyncSession, sku_id: str, body: dict, arq: Any) -> dict:
    sku = await _require_sku(session, sku_id)
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    brand_dict: dict[str, Any] = {}
    if sku.brand_id:
        brand = (
            await session.execute(
                select(BrandPreset).where(
                    BrandPreset.id == sku.brand_id,
                    BrandPreset.workspace_id == current_workspace_id(),
                )
            )
        ).scalar_one_or_none()
        if brand:
            brand_dict = {
                "name": brand.name,
                "color_palette": brand.color_palette,
                "lighting_style": brand.lighting_style,
                "camera_lens": brand.camera_lens,
                "negative_prompts": brand.negative_prompts,
            }
    sku.status = "PLANNING"
    await session.commit()
    plan = await generate_sku_visual_plan(
        product_name=sku.product_name,
        selling_points=list(sku.selling_points or []),
        brand_preset=brand_dict,
        source_images=list(sku.source_images or []),
        competitor_images=list(sku.competitor_images or []),
        marketplace_profile=profile_to_meta(meta.get("marketplace_profile")),  # type: ignore[arg-type]
    )
    mode = body.get("enqueueMode") or ("image_and_video" if body.get("autoEnqueueImages") else "none")
    specs = [item.model_dump() for item in plan.tasks]
    if mode == "video_only":
        specs = [item for item in specs if item["task_type"] == "video"] or specs
    elif mode == "image_only":
        specs = [item for item in specs if item["task_type"] != "video"]
    enqueue = mode not in {None, "none", ""}
    tasks = await _replace_tasks(session, sku, specs)
    # Video remains PAUSED_FOR_APPROVAL. Automatic video is not unlocked.
    queue_ids = set(
        planning_enqueue_ids(
            [
                {"id": task.id, "status": task.status, "task_type": task.task_type}
                for task in tasks
            ]
        )
    )
    if enqueue:
        for task in tasks:
            if task.id in queue_ids:
                _prepare_task_enqueue(task, reset=True)
    sku.competitor_analysis = plan.competitor_layout_analysis
    meta["product_material_features"] = plan.product_material_features
    meta["marketplace_profile"] = profile_to_meta(plan.marketplace_profile)
    meta["claim_evidence"] = [
        item.model_dump() for item in plan.claim_evidence
    ]
    meta["delivery_checks"] = list(plan.delivery_checks)
    sku.canvas_json = studio_canvas(sku.id, [task_to_studio(task) for task in tasks])
    flag_modified(sku, "canvas_json")
    sku.status = "RUNNING"
    _log(document, "完成分镜策划", "sku", sku.sku_code)
    await session.commit()
    save(document)
    if enqueue and arq is not None:
        for task in tasks:
            if task.id in queue_ids and task.status == "PENDING":
                await arq.enqueue_job(
                    "execute_render_task",
                    task.id,
                    _job_id=render_job_id(task),
                )
    return {"ok": True, "task_count": len(tasks)}


async def commit_workflow(session: AsyncSession, sku_id: str, spec: dict, mode: str, auto_enqueue: bool, arq: Any) -> dict:
    sku = await _require_sku(session, sku_id)
    document = load()
    if mode != "append":
        tasks = await _replace_tasks(session, sku, list(spec.get("tasks") or []))
        created_now = tasks
    else:
        existing = list(
            (await session.execute(select(RenderTask).where(RenderTask.sku_id == sku.id))).scalars()
        )
        start = len(existing)
        created = []
        for offset, item in enumerate(spec.get("tasks") or []):
            task_type = item.get("task_type") or "scene"
            task = RenderTask(
                sku_id=sku.id,
                node_id=f"node_{uuid.uuid4().hex[:10]}",
                slot_index=start + offset,
                task_type=task_type if task_type in WORKFLOW_KEY else "scene",
                workflow_key=WORKFLOW_KEY.get(task_type, WORKFLOW_KEY["scene"]),
                prompt_payload={
                    "title": item.get("title") or task_type,
                    "positive_prompt": item.get("positive_prompt") or sku.product_name,
                    "camera_movement": item.get("camera_movement"),
                    "safe_area": item.get("safe_area") or "left",
                    "overlay_copy_title": item.get("overlay_copy_title") or "",
                    "overlay_copy_sub": item.get("overlay_copy_sub") or "",
                    "text_layers": item.get("text_layers") or [],
                    "image_transform": item.get("image_transform"),
                    "seed": 43000 + start + offset,
                },
                status="PAUSED_FOR_APPROVAL" if task_type == "video" else "PENDING",
                timeout_seconds=(
                    settings.render_video_timeout_seconds
                    if task_type == "video"
                    else settings.render_image_timeout_seconds
                ),
            )
            session.add(task)
            created.append(task)
        await session.flush()
        tasks = existing + created
        created_now = created
    studio_tasks = [task_to_studio(task) for task in tasks]
    sku.canvas_json = studio_canvas(
        sku.id,
        studio_tasks,
        translate=bool(spec.get("include_translate")),
        export=bool(spec.get("include_export")),
    )
    flag_modified(sku, "canvas_json")
    sku.status = "RUNNING" if tasks else sku.status
    if auto_enqueue:
        for task in created_now:
            if task.status == "PENDING":
                _prepare_task_enqueue(task, reset=True)
    _log(document, "编排工作流", "canvas", spec.get("workflow_name") or sku.sku_code)
    await session.commit()
    save(document)
    if auto_enqueue and arq is not None:
        for task in created_now:
            if task.status == "PENDING":
                await arq.enqueue_job(
                    "execute_render_task",
                    task.id,
                    _job_id=render_job_id(task),
                )
    canvas = sku.canvas_json or {}
    return {
        "workflow_name": spec.get("workflow_name") or "工作流",
        "summary": spec.get("summary") or "",
        "createdCount": len(spec.get("tasks") or []),
        "nodesCount": len(canvas.get("nodes") or []),
        "edgesCount": len(canvas.get("edges") or []),
    }


async def create_task_node(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    task_type = body.get("task_type") or "scene"
    if task_type not in WORKFLOW_KEY:
        task_type = "scene"
    count = await session.scalar(select(func.count()).select_from(RenderTask).where(RenderTask.sku_id == sku.id))
    task = RenderTask(
        sku_id=sku.id,
        node_id=f"node_{uuid.uuid4().hex[:10]}",
        slot_index=int(count or 0),
        task_type=task_type,
        workflow_key=WORKFLOW_KEY[task_type],
        prompt_payload={
            "title": body.get("title") or task_type,
            "positive_prompt": body.get("positive_prompt") or f"{sku.product_name}, clean product photo, no letters",
            "camera_movement": body.get("camera_movement"),
            "safe_area": body.get("safe_area") or "left",
            "overlay_copy_title": body.get("overlay_copy_title") or sku.product_name,
            "overlay_copy_sub": body.get("overlay_copy_sub") or "",
            "aspect_ratio": body.get("aspect_ratio") or "1:1",
            "text_layers": body.get("text_layers") or [],
            "image_transform": body.get("image_transform"),
            "seed": 44000 + int(count or 0),
        },
        status="PAUSED_FOR_APPROVAL" if task_type == "video" else "PENDING",
        timeout_seconds=(
            settings.render_video_timeout_seconds
            if task_type == "video"
            else settings.render_image_timeout_seconds
        ),
    )
    session.add(task)
    await session.flush()
    canvas = upgrade_canvas(sku.canvas_json or {}, sku.id)
    position = body.get("position") or {"x": 980, "y": 40 + int(count or 0) * 180}
    canvas["nodes"].append(
        {
            "id": task.node_id,
            "type": "renderNode",
            "position": position,
            "data": {"skuId": sku.id, "taskId": task.id, "label": task.prompt_payload["title"]},
        }
    )
    planner = next((node for node in canvas["nodes"] if node.get("type") == "plannerNode"), None)
    if planner:
        canvas["edges"].append(
            {
                "id": f"e_{task.node_id}",
                "source": planner["id"],
                "target": task.node_id,
                "sourceHandle": "plan-out",
                "targetHandle": "plan-in",
                "type": "smoothstep",
            }
        )
    sku.canvas_json = canvas
    flag_modified(sku, "canvas_json")
    await session.commit()
    studio = task_to_studio(task)
    return {"task": studio, "node": {"id": task.node_id}}


async def _require_task(session: AsyncSession, task_id: str) -> RenderTask:
    task = (
        await session.execute(
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                RenderTask.id == task_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not task:
        raise WorkbenchError(404, "任务不存在")
    return task


async def delete_task_node(session: AsyncSession, sku_id: str, task_id: str) -> dict:
    task = (
        await session.execute(
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                RenderTask.id == task_id,
                RenderTask.sku_id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not task:
        raise WorkbenchError(404, "任务不存在")
    sku = await _require_sku(session, sku_id)
    canvas = upgrade_canvas(sku.canvas_json or {}, sku.id)
    canvas["nodes"] = [node for node in canvas["nodes"] if node.get("id") != task.node_id]
    canvas["edges"] = [
        edge for edge in canvas["edges"] if edge.get("source") != task.node_id and edge.get("target") != task.node_id
    ]
    sku.canvas_json = canvas
    flag_modified(sku, "canvas_json")
    await session.delete(task)
    await session.commit()
    return {"ok": True}


async def update_task(session: AsyncSession, task_id: str, body: dict) -> dict:
    task = await _require_task(session, task_id)
    if not task:
        raise WorkbenchError(404, "任务不存在")
    payload = dict(task.prompt_payload or {})
    for key in (
        "title",
        "positive_prompt",
        "camera_movement",
        "safe_area",
        "overlay_copy_title",
        "overlay_copy_sub",
        "copy_lang",
        "copy_style",
        "text_direction",
        "back_translation_zh",
        "seed",
        "aspect_ratio",
        "image_size",
        "video_duration",
        "model_id",
        "text_layers",
        "image_transform",
    ):
        if key in body:
            payload[key] = body[key]
    if isinstance(body.get("text_layers"), list):
        text_layers = [
            item for item in body["text_layers"] if isinstance(item, dict)
        ]
        payload["text_layers"] = text_layers
        payload["overlay_copy_title"] = next(
            (
                str(item.get("text") or "")
                for item in text_layers
                if item.get("role") == "title"
            ),
            payload.get("overlay_copy_title") or "",
        )
        payload["overlay_copy_sub"] = next(
            (
                str(item.get("text") or "")
                for item in text_layers
                if item.get("role") == "subtitle"
            ),
            payload.get("overlay_copy_sub") or "",
        )
    if body.get("task_type") in WORKFLOW_KEY:
        task.task_type = body["task_type"]
        task.workflow_key = WORKFLOW_KEY[body["task_type"]]
        payload["title"] = payload.get("title") or body["task_type"]
    task.prompt_payload = payload
    flag_modified(task, "prompt_payload")
    await session.commit()
    return task_to_studio(task)


async def cancel_task(
    session: AsyncSession,
    task_id: str,
    actor: dict | None,
) -> dict:
    task = await _require_task(session, task_id)
    if task.status in {"CANCELLED", "TIMED_OUT"}:
        return {**task_to_studio(task), "cancel_reused": True}
    if task.status not in ACTIVE_RENDER_STATUSES:
        raise WorkbenchError(409, "已完成或失败的任务不能再取消，请直接重跑")
    now = utc_now()
    task.cancel_requested_at = now
    task.status = "CANCELLED"
    task.finished_at = now
    sku = await session.get(SkuProject, task.sku_id)
    if sku:
        other_active = await session.scalar(
            select(func.count())
            .select_from(RenderTask)
            .where(
                RenderTask.sku_id == sku.id,
                RenderTask.id != task.id,
                RenderTask.status.in_(ACTIVE_RENDER_STATUSES),
            )
        )
        paused = await session.scalar(
            select(func.count())
            .select_from(RenderTask)
            .where(
                RenderTask.sku_id == sku.id,
                RenderTask.id != task.id,
                RenderTask.status == "PAUSED_FOR_APPROVAL",
            )
        )
        sku.status = (
            "RUNNING"
            if other_active
            else "AWAITING_VIDEO"
            if paused
            else "COMPLETED"
        )
    document = load()
    _log(
        document,
        "取消渲染任务",
        "sku",
        sku.sku_code if sku else task.id,
        actor,
    )
    await session.commit()
    save(document)
    return {**task_to_studio(task), "cancel_reused": False}


async def enqueue_task(session: AsyncSession, task_id: str, arq: Any, reset: bool = True) -> dict:
    task = await _require_task(session, task_id)
    if task.task_type == "video" and task.status == "PAUSED_FOR_APPROVAL":
        raise WorkbenchError(409, "视频任务要先人工放行")
    _prepare_task_enqueue(task, reset=reset)
    await session.commit()
    if arq is not None:
        await arq.enqueue_job(
            "execute_render_task",
            task.id,
            _job_id=render_job_id(task),
        )
    return task_to_studio(task)


async def retry_failed(session: AsyncSession, sku_id: str | None, arq: Any) -> dict:
    stmt = (
        select(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(
            RenderTask.status.in_(["FAILED", "TIMED_OUT"]),
            SkuProject.workspace_id == current_workspace_id(),
        )
    )
    if sku_id:
        stmt = stmt.where(RenderTask.sku_id == sku_id)
    tasks = list((await session.execute(stmt)).scalars())
    for task in tasks:
        _prepare_task_enqueue(task, reset=True)
    await session.commit()
    if arq is not None:
        for task in tasks:
            await arq.enqueue_job(
                "execute_render_task",
                task.id,
                _job_id=render_job_id(task),
            )
    return {"retried": len(tasks)}


async def trigger_videos(session: AsyncSession, sku_id: str | None, arq: Any) -> dict:
    stmt = (
        select(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(
            RenderTask.task_type == "video",
            RenderTask.status == "PAUSED_FOR_APPROVAL",
            SkuProject.workspace_id == current_workspace_id(),
        )
    )
    if sku_id:
        stmt = stmt.where(RenderTask.sku_id == sku_id)
    videos = list((await session.execute(stmt)).scalars())
    triggered = []
    for video in videos:
        scene_stmt = select(RenderTask).where(
            RenderTask.sku_id == video.sku_id,
            RenderTask.task_type == "scene",
            RenderTask.status == "COMPLETED",
        )
        scene = (await session.execute(scene_stmt)).scalars().first()
        if scene:
            video.source_frame_task_id = scene.id
        _prepare_task_enqueue(video, reset=True)
        triggered.append(video)
    if triggered:
        sku = await _require_sku(session, triggered[0].sku_id)
        if sku:
            sku.status = "RUNNING"
    await session.commit()
    if arq is not None:
        for video in triggered:
            await arq.enqueue_job(
                "execute_render_task",
                video.id,
                _job_id=render_job_id(video),
            )
    return {"triggered": len(triggered)}


async def submit_inpaint(session: AsyncSession, task_id: str, body: dict, arq: Any) -> dict:
    task = await _require_task(session, task_id)
    if task.task_type == "video":
        raise WorkbenchError(409, "视频任务不能涂抹重绘")
    mask = str(body.get("maskDataUrl") or body.get("mask_data_url") or "")
    decoded = decode_data_url(mask)
    if decoded is None:
        raise WorkbenchError(400, "蒙版必须是图片数据")
    content, mime = decoded
    mask_url = await store_bytes("inpaint-mask.png", content, mime if mime.startswith("image/") else "image/png")
    payload = dict(task.prompt_payload or {})
    payload["mask_path"] = mask_url
    payload["base_image_url"] = str(
        body.get("baseImageUrl")
        or body.get("base_image_url")
        or task.output_url
        or ""
    )
    if body.get("instruction"):
        payload["positive_prompt"] = f"{payload.get('positive_prompt') or ''} , {body['instruction']}"[:2000]
    task.prompt_payload = payload
    flag_modified(task, "prompt_payload")
    _prepare_task_enqueue(task, reset=True)
    await session.commit()
    if arq is not None:
        await arq.enqueue_job(
            "execute_render_task",
            task.id,
            _job_id=render_job_id(task),
        )
    return {"task_id": task.id, "output_url": task.output_url, "mask_url": mask_url, "queued": True}


async def submit_outpaint(
    session: AsyncSession,
    task_id: str,
    body: dict,
    arq: Any,
) -> dict:
    task = await _require_task(session, task_id)
    if task.task_type == "video":
        raise WorkbenchError(409, "视频任务不能执行扩图改比例")
    ratio = str(body.get("aspectRatio") or body.get("aspect_ratio") or "")
    if ratio not in {"1:1", "4:3", "3:4", "16:9", "9:16"}:
        raise WorkbenchError(400, "不支持的目标比例")
    base_image_url = str(
        body.get("baseImageUrl")
        or body.get("base_image_url")
        or task.output_url
        or ""
    )
    loaded = await load_binary_ref(base_image_url, max_bytes=30_000_000)
    if not loaded or not loaded[1].startswith("image/"):
        raise WorkbenchError(400, "扩图底图无法读取")
    try:
        image = Image.open(BytesIO(loaded[0]))
        width, height = image.size
        bounds = outpaint_plan(width, height, ratio)
    except Exception as exc:
        raise WorkbenchError(400, f"扩图底图解析失败: {exc}") from exc

    payload = dict(task.prompt_payload or {})
    payload["base_image_url"] = base_image_url
    payload["outpaint_bounds"] = bounds
    payload["aspect_ratio"] = ratio
    payload.pop("mask_path", None)
    task.prompt_payload = payload
    flag_modified(task, "prompt_payload")
    _prepare_task_enqueue(task, reset=True)
    await session.commit()
    if arq is not None:
        await arq.enqueue_job(
            "execute_render_task",
            task.id,
            _job_id=render_job_id(task),
        )
    return {
        "task_id": task.id,
        "queued": True,
        "aspect_ratio": ratio,
        "bounds": bounds,
    }


async def detect_task_text(
    session: AsyncSession,
    task_id: str,
    body: dict,
) -> dict:
    task = await _require_task(session, task_id)
    if task.task_type == "video":
        raise WorkbenchError(409, "视频任务暂不支持文字识别")
    base_image_url = str(
        body.get("baseImageUrl")
        or body.get("base_image_url")
        or task.output_url
        or ""
    )
    loaded = await load_binary_ref(base_image_url, max_bytes=30_000_000)
    if not loaded or not loaded[1].startswith("image/"):
        raise WorkbenchError(400, "文字识别底图无法读取")
    try:
        result = await recognize_text(
            loaded[0],
            str(body.get("language") or "auto"),
        )
    except RuntimeError as exc:
        raise WorkbenchError(501, str(exc)) from exc
    return {"task_id": task.id, **result}


async def translate_copy(body: dict) -> dict:
    lang = str(body.get("targetLang") or body.get("lang") or "en")
    title = str(body.get("title") or "")
    sub = str(body.get("sub") or "")
    known_langs = {"zh", "en", "ja", "de", "fr", "ar", "ru"}
    mapped = lang if lang in known_langs else "en"
    translated_title, translated_sub = await translate_overlay(title, sub, mapped)  # type: ignore[arg-type]
    direction = "rtl" if lang == "ar" else "ltr"
    return {
        "title": translated_title if lang in known_langs else title,
        "sub": translated_sub if lang in known_langs else sub,
        "lang": lang,
        "style": body.get("copyStyle") or body.get("copy_style") or "luxury_minimal",
        "direction": direction,
        "back_translation_zh": title,
        "layout_check": "已按语种方向锁定留白" if direction == "rtl" else "文案可放进当前留白区",
    }


def _sku_context(sku: SkuProject) -> dict:
    return {
        "id": sku.id,
        "sku_code": sku.sku_code,
        "product_name": sku.product_name,
        "selling_points": list(sku.selling_points or []),
    }


async def _brand_context(session: AsyncSession, sku: SkuProject) -> dict:
    if not sku.brand_id:
        return {}
    brand = (
        await session.execute(
            select(BrandPreset).where(
                BrandPreset.id == sku.brand_id,
                BrandPreset.workspace_id == sku.workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not brand:
        return {}
    return {
        "name": brand.name,
        "lighting_style": brand.lighting_style,
        "camera_lens": brand.camera_lens,
        "negative_prompts": brand.negative_prompts,
    }


async def agent_chat(session: AsyncSession, body: dict) -> dict:
    message = str(body.get("message") or "").strip()
    if not message:
        raise WorkbenchError(400, "请提供当前 SKU 与对话指令")
    sku = await _require_sku(session, str(body.get("skuId") or ""))
    res = await session.execute(select(RenderTask).where(RenderTask.sku_id == sku.id))
    tasks = [task_to_studio(task) for task in res.scalars()]
    history = body.get("history") if isinstance(body.get("history"), list) else []
    return await canvas_agent_turn(message, tasks, _sku_context(sku), await _brand_context(session, sku), history)


async def agent_checkup(session: AsyncSession, sku_id: str) -> dict:
    sku = await _require_sku(session, sku_id)
    res = await session.execute(select(RenderTask).where(RenderTask.sku_id == sku.id))
    return await checkup_turn([task_to_studio(task) for task in res.scalars()], _sku_context(sku))


async def node_chat(body: dict, session: AsyncSession | None = None) -> dict:
    sku = None
    if session is not None and body.get("skuId"):
        row = (
            await session.execute(
                select(SkuProject).where(
                    SkuProject.id == str(body.get("skuId")),
                    SkuProject.workspace_id == current_workspace_id(),
                )
            )
        ).scalar_one_or_none()
        if row:
            sku = _sku_context(row)
    try:
        return await chat_with_node(body, sku)
    except ValueError as exc:
        raise WorkbenchError(400, str(exc)) from exc


async def load_node_context(session: AsyncSession, sku_id: str) -> dict | None:
    sku = (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not sku:
        return None
    document = load()
    brand = None
    if sku.brand_id:
        row = (
            await session.execute(
                select(BrandPreset).where(
                    BrandPreset.id == sku.brand_id,
                    BrandPreset.workspace_id == sku.workspace_id,
                )
            )
        ).scalar_one_or_none()
        if row:
            brand = brand_to_studio(row, document["brand_meta"].get(row.id, {}))
    res = await session.execute(select(RenderTask).where(RenderTask.sku_id == sku.id))
    return {
        "sku": sku_to_studio(sku, document["sku_meta"].get(sku.id, {})),
        "brand": brand,
        "tasks": [task_to_studio(task) for task in res.scalars()],
    }


async def generate_workflow(session: AsyncSession, sku_id: str, body: dict, arq: Any) -> dict:
    prompt = str(body.get("prompt") or "").strip()
    if not prompt:
        raise WorkbenchError(400, "请输入想要创建的工作流描述")
    sku = await _require_sku(session, sku_id)
    spec = await choose_workflow_spec(prompt, sku.product_name)
    return await commit_workflow(
        session,
        sku_id,
        spec,
        str(body.get("mode") or "replace"),
        bool(body.get("autoEnqueue")),
        arq,
    )


async def extract_media(urls: list[str]) -> dict:
    pages = []
    async with httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
        for raw in urls[:8]:
            try:
                url = assert_public_http_url(str(raw))
                response = await client.get(url, headers={"User-Agent": "JaazStudio/1.0"})
                if response.status_code >= 400:
                    raise ValueError(f"页面返回 {response.status_code}")
                html = response.text[:1_500_000]
                title_match = _TITLE.search(html)
                title = re.sub(r"\s+", " ", title_match.group(1)).strip()[:120] if title_match else url
                role = infer_asset_role(url, title=title, html=html)
                items = []
                seen_media: set[str] = set()
                for tag_match in _TAG.finditer(html):
                    tag_name = tag_match.group(1).lower()
                    tag = tag_match.group(0)
                    sources = [*_SRC.findall(tag)]
                    for srcset in _SRCSET.findall(tag):
                        sources.extend(
                            part.strip().split(" ", 1)[0]
                            for part in srcset.split(",")
                            if part.strip()
                        )
                    for src in sources:
                        if src.startswith("data:"):
                            continue
                        absolute = urljoin(url, src)
                        if absolute in seen_media:
                            continue
                        try:
                            assert_public_http_url(absolute)
                        except ValueError:
                            continue
                        is_video = tag_name == "video" or bool(
                            re.search(r"\.(mp4|webm|m3u8)(\?|$)", absolute, re.I)
                        )
                        kind = "video" if is_video else "image"
                        seen_media.add(absolute)
                        items.append(
                            {
                                "id": hashlib.sha256(absolute.encode()).hexdigest()[:12],
                                "url": absolute,
                                "media_type": kind,
                                "source_page": url,
                                "alt": "",
                                "role": role["role"],
                                "role_confidence": role["confidence"],
                                "role_reason": role["reason"],
                            }
                        )
                        if len(items) >= 24:
                            break
                    if len(items) >= 24:
                        break
                pages.append(
                    {
                        "source_url": url,
                        "page_title": title,
                        "suggested_role": role["role"],
                        "role_confidence": role["confidence"],
                        "role_reason": role["reason"],
                        "items": items,
                    }
                )
            except Exception as exc:
                pages.append({"source_url": str(raw), "page_title": "", "items": [], "error": str(exc)})
    return {"pages": pages}


async def import_extracted(session: AsyncSession, body: dict) -> dict:
    items = body.get("items") if isinstance(body.get("items"), list) else []
    mode = str(body.get("mode") or "library")
    saved_by_role: dict[str, list[str]] = {
        "source": [],
        "competitor": [],
        "unknown": [],
    }
    async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
        for item in items[:12]:
            raw = str(item.get("url") or "")
            url = assert_public_http_url(raw)
            response = await client.get(url, headers={"User-Agent": "JaazStudio/1.0"})
            if response.status_code >= 400 or len(response.content) > 12_000_000:
                continue
            mime = response.headers.get("content-type", "image/jpeg").split(";")[0]
            if not mime.startswith("image/") and not mime.startswith("video/"):
                continue
            stored = await store_bytes("import.bin", response.content, mime)
            role = str(item.get("role") or "").strip().lower()
            if role == "supplier":
                role = "source"
            if role not in saved_by_role:
                role = infer_asset_role(
                    str(item.get("source_page") or url),
                    title=str(item.get("alt") or ""),
                )["role"]
            saved_by_role[role].append(stored)
    saved = [
        *saved_by_role["source"],
        *saved_by_role["competitor"],
        *saved_by_role["unknown"],
    ]
    sku_payload = None
    if mode == "create_sku" and saved:
        if not saved_by_role["source"]:
            raise ValueError("未识别到货源图，请先把对应链接确认成货源")
        created = await create_skus(
            session,
            [
                {
                    "sku_code": body.get("skuCode") or f"SKU-{uuid.uuid4().hex[:4]}",
                    "product_name": body.get("productName") or "调研导入新品",
                    "brand_id": body.get("brandId"),
                    "selling_points": body.get("sellingPoints") or [],
                    "source_images": saved_by_role["source"],
                    "competitor_images": saved_by_role["competitor"],
                }
            ],
        )
        sku_payload = created["created"][0]["sku"]
    elif mode == "auto_roles" and body.get("skuId"):
        sku = await _require_sku(session, str(body["skuId"]))
        if saved_by_role["source"]:
            sku.source_images = [
                *(sku.source_images or []),
                *saved_by_role["source"],
            ]
            flag_modified(sku, "source_images")
        if saved_by_role["competitor"]:
            sku.competitor_images = [
                *(sku.competitor_images or []),
                *saved_by_role["competitor"],
            ]
            flag_modified(sku, "competitor_images")
        await session.commit()
    elif mode in {"attach_source", "attach_competitor"} and body.get("skuId"):
        sku = await _require_sku(session, str(body["skuId"]))
        if mode == "attach_source":
            sku.source_images = [*(sku.source_images or []), *saved]
            flag_modified(sku, "source_images")
        else:
            sku.competitor_images = [*(sku.competitor_images or []), *saved]
            flag_modified(sku, "competitor_images")
        await session.commit()
    for role, urls in saved_by_role.items():
        for url in urls:
            tags = ["imported", role]
            if role == "unknown":
                tags.append("unclassified")
            asset = Asset(
                workspace_id=current_workspace_id(),
                asset_type="competitor" if role == "competitor" else "source",
                url=url,
                tags=tags,
            )
            session.add(asset)
    await session.commit()
    document = load()
    _log(document, "导入外链素材", "sku", f"{len(saved)} 个文件")
    save(document)
    return {
        "importedCount": len(saved),
        "roleCounts": {key: len(value) for key, value in saved_by_role.items()},
        "unresolvedCount": len(saved_by_role["unknown"]),
        "sku": sku_payload,
    }
