"""把数据库里的 SKU、品牌和渲染任务投影成工作室界面需要的状态。"""

from __future__ import annotations

import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from io import BytesIO
from typing import Any, Literal
from urllib.parse import urljoin, urlparse

import httpx
from PIL import Image
from sqlalchemy import and_, delete, func, or_, select, tuple_
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import flag_modified

from app.config import get_settings
from app.models import (
    AIPatchEvent,
    Asset,
    AuditEvent,
    BrandPreset,
    ComfyRenderDispatch,
    LayoutTemplate,
    RenderTask,
    SkuArtifact,
    SkuProject,
    WorkflowHttpDispatch,
    WorkflowRun,
    WorkspaceDocument,
    WorkspaceMember,
    utc_now,
)
from app.services.image_geometry import outpaint_plan
from app.services.media_review import effective_media_review, reference_sha256, video_media_submitter
from app.services.ocr_service import recognize_text
from app.services.render_history import retired_render_artifact
from app.services.storage import (
    WORKSPACE_OBJECT_PREFIX,
    decode_data_url,
    join_public_url,
    load_binary_ref,
    managed_object_key,
    safe_filename,
    sign_media_refs,
    store_bytes,
    workspace_object_prefix,
)
from app.schemas import ProductClaimEvidence
from app.services.task_control import (
    ACTIVE_RENDER_STATUSES,
    RUNNING_RENDER_STATUSES,
    invalidate_video_frame,
    render_job_id,
    sync_sku_render_status,
)
from app.services.translator import (
    translate_overlay,
    translate_overlay_with_meta,
    translate_text_items,
)
from app.services.comfy_client import (
    ComfyUIClient,
    RenderReceiptError,
    ServerlessComfyAdapter,
    configured_serverless_renderers,
    get_render_executor,
)
from app.services.comfy_dispatch import (
    UNRESOLVED_COMFY_DISPATCH, UNRESOLVED_RENDER_DETAIL, has_unresolved_dispatch, origin_digest,
)
from app.services.preview import LocalPreviewExecutor
from app.services.video_evidence import FRAME_SOURCE_CHANGED, VideoEvidenceError, freeze_video_frame, inspect_video_bytes
from app.services.video_spec import VIDEO_RATIOS, VIDEO_SECONDS, external_video_format_errors, video_settings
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
from app.workbench.extras import (
    load,
    public_user,
    save,
)
from app.workbench.presence import snapshot as presence_snapshot
from app.workbench.research_search import (
    extract_html_media_items,  # noqa: F401
    extract_media,  # noqa: F401
    infer_asset_role,
)
from app.workbench.workflow import validate_workflow
from app.workbench.workflow_inputs import capture_workflow, task_definition
from app.workbench.workspaces import (
    current_user_id,
    current_workspace_id,
    current_workspace_role,
    list_workspace_access,
)
from app.workbench.shape import (
    WORKFLOW_KEY,
    assert_public_http_url,
    brand_meta_from_body as _brand_meta_from,
    brand_to_studio,
    format_stamp as _stamp,
    layout_to_studio,
    normalize_brand_palette as _palette,
    normalize_hex_color as _hex,
    now_iso,
    sku_to_studio,
    studio_canvas,
    task_to_studio,
    upgrade_canvas,
)

_IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}
settings = get_settings()


class WorkbenchError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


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


async def read_workspace_queue(session: AsyncSession, workspace_id: str) -> dict[str, int | str]:
    running = RenderTask.status.in_(RUNNING_RENDER_STATUSES)
    queued = and_(RenderTask.status == "PENDING", RenderTask.queue_generation > 0)
    capacity = (
        select(WorkspaceDocument.payload["engineConfig"]["max_concurrent_jobs"].as_string())
        .where(WorkspaceDocument.workspace_id == workspace_id)
        .scalar_subquery()
    )
    active_jobs, queued_jobs, max_jobs, observed_at = (await session.execute(
        select(func.count().filter(running), func.count().filter(queued), capacity, func.statement_timestamp())
        .select_from(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(SkuProject.workspace_id == workspace_id, or_(running, queued))
    )).one()
    try:
        max_jobs = int(max_jobs) if max_jobs is not None else settings.arq_max_jobs
    except (TypeError, ValueError):
        max_jobs = settings.arq_max_jobs
    return {
        "activeJobs": active_jobs,
        "queuedJobs": queued_jobs,
        "maxJobs": max_jobs or 2,
        # PostgreSQL supplies the time for both counts, even across API replicas.
        "asOf": observed_at.astimezone(timezone.utc).isoformat(timespec="microseconds"),
    }


_DIRECT_POLISH_ASSET_LABELS: dict[str, str] = {
    "clean_texture": "AI 质感清洗",
    "remove_bg": "发丝去背 RGBA",
    "upscale_4k": "4K 超清放大",
}

_ASSET_TYPE_DISPLAY_LABELS: dict[str, str] = {
    "source": "货源图",
    "competitor": "竞品参考",
    "generated": "AI 生成图",
    "video": "视频成片",
    "logo": "Logo 贴图",
    "cutout": "透明底抠图",
}


def _infer_asset_display(asset: Asset, meta: dict[str, Any]) -> tuple[str, str | None]:
    tags = [str(tag) for tag in (asset.tags or []) if str(tag).strip()]
    sku_code = meta.get("sku_code")
    if not sku_code and len(tags) >= 3 and tags[0] in {"direct_polish", "grid_slice"}:
        candidate = tags[2].strip()
        if candidate and candidate != "polish":
            sku_code = candidate
    label = meta.get("label")
    if not label:
        if len(tags) >= 2 and tags[0] == "direct_polish":
            label = _DIRECT_POLISH_ASSET_LABELS.get(tags[1], "直接精修")
        elif len(tags) >= 2 and tags[0] == "grid_slice":
            label = f"{tags[1]} 分镜切片"
        elif tags and tags[0] == "imported":
            label = "外链导入素材"
        else:
            label = _ASSET_TYPE_DISPLAY_LABELS.get(asset.asset_type, asset.asset_type)
    return str(label), str(sku_code) if sku_code else None


async def build_state(
    session: AsyncSession,
    *,
    sku_offset: int = 0,
    sku_limit: int | None = None,
    task_limit: int | None = None,
    sku_ids: set[str] | None = None,
    sku_before: tuple[datetime, str] | None = None,
    sku_through: tuple[datetime, str] | None = None,
    minimal: bool = False,
) -> dict:
    document = load()
    workspace_id = current_workspace_id()
    sku_stmt = select(SkuProject).where(SkuProject.workspace_id == workspace_id)
    if sku_ids:
        sku_stmt = sku_stmt.where(SkuProject.id.in_(sku_ids))
    sku_stmt = sku_stmt.order_by(SkuProject.created_at.desc(), SkuProject.id.desc())
    if task_limit is None:
        sku_stmt = sku_stmt.options(selectinload(SkuProject.render_tasks))
    total_skus = int(
        await session.scalar(
            select(func.count()).select_from(sku_stmt.order_by(None).subquery())
        )
        or 0
    )
    if sku_limit is not None:
        order_key = tuple_(SkuProject.created_at, SkuProject.id)
        if sku_through is not None:
            sku_stmt = sku_stmt.where(order_key >= sku_through)
        if sku_before is not None:
            sku_stmt = sku_stmt.where(order_key < sku_before)
        else:
            sku_stmt = sku_stmt.offset(max(0, sku_offset))
        sku_stmt = sku_stmt.limit(sku_limit + 1)
    skus = list((await session.execute(sku_stmt)).scalars())
    has_more = sku_limit is not None and len(skus) > sku_limit
    if has_more:
        skus.pop()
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
    tasks_by_sku: dict[str, list[dict]] = {}
    for task in tasks:
        tasks_by_sku.setdefault(task["sku_id"], []).append(task)
    studio_skus = [
        sku_to_studio(sku, document["sku_meta"].get(sku.id, {}), tasks_by_sku.get(sku.id))
        for sku in skus
    ]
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
            "count": len(skus),
            "total": total_skus,
            "has_more": has_more,
            "cursor": f"{skus[-1].created_at.isoformat()}|{skus[-1].id}" if skus and sku_limit else None,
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
        label, inferred_sku_code = _infer_asset_display(asset, meta)
        seen.add(asset.url)
        studio_assets.append(
            {
                "id": asset.id,
                "asset_type": asset.asset_type,
                "url": asset.url,
                "label": label,
                "sku_code": inferred_sku_code,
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
    sku_code_by_id = {sku.id: sku.sku_code for sku in skus}
    for task in tasks:
        url = task.get("output_url")
        if not url or url in seen:
            continue
        seen.add(url)
        asset_kind = "video" if task.get("task_type") == "video" else "generated"
        task_sku_code = sku_code_by_id.get(task.get("sku_id") or "")
        task_title = task.get("title") or task.get("workflow_key") or "AI 生成图"
        studio_assets.append(
            {
                "id": f"task_{task['id']}",
                "asset_type": asset_kind,
                "url": url,
                "label": f"{task_sku_code} · {task_title}" if task_sku_code else task_title,
                "sku_code": task_sku_code,
                "tags": [asset_kind, str(task.get("status") or "DONE")],
                "created_at": task.get("updated_at") or task.get("created_at") or _stamp(utc_now()),
            }
        )
    brand_meta_map = document.get("brand_meta") or {}
    for brand in brands:
        bmeta = brand_meta_map.get(brand.id) or {}
        for logo_url in (bmeta.get("logo_url"), bmeta.get("logo_dark_url")):
            if not logo_url or logo_url in seen:
                continue
            seen.add(logo_url)
            studio_assets.append(
                {
                    "id": f"logo_{hashlib.sha256(str(logo_url).encode()).hexdigest()[:10]}",
                    "asset_type": "logo",
                    "url": str(logo_url),
                    "label": f"{brand.name} Logo",
                    "sku_code": None,
                    "tags": ["logo"],
                    "created_at": _stamp(brand.created_at),
                }
            )
    queue = await read_workspace_queue(session, workspace_id)
    minimal_state = {
        "skus": studio_skus,
        "tasks": tasks,
        "queue": queue,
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
        "skus": studio_skus,
        "tasks": tasks,
        "templates": templates,
        "assets": studio_assets,
        "queue": queue,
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
    # 记忆与技能以共享库（ai_*）为准；文档里的旧数组只作回退，避免两个前端看到两份数据。
    try:
        from app.ai import service as ai_service
        from app.ai.compat import memory_view, skill_view

        state["skills"] = [
            skill_view(ai_service.skill_to_dict(row))
            for row in await ai_service.list_skills(session, workspace_id)
        ]
        state["memories"] = [
            memory_view(ai_service.memory_to_dict(row))
            for row in await ai_service.list_memories(session, workspace_id, 200)
        ]
    except Exception:  # 共享库不可用时退回文档，工作台不能因此打不开
        pass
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
    key = managed_object_key(value)
    if key and key.startswith(WORKSPACE_OBJECT_PREFIX):
        if not key.startswith(workspace_object_prefix(current_workspace_id())):
            raise WorkbenchError(404, "素材不存在或不属于当前工作区")
        return join_public_url(settings.s3_public_base_url, key)
    return value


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
        ("#16181D", "#2563EB", "#EAE4DC"),
        ("#0F131A", "#60A5FA", "#1E2430"),
        ("#26211D", "#525866", "#F3EFEA"),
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
    default_brand_id = (
        await session.execute(
            select(BrandPreset.id)
            .where(BrandPreset.workspace_id == workspace_id)
            .order_by(BrandPreset.created_at.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    for item in items:
        brand_id = item.get("brand_id") or default_brand_id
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
        competitors = [competitor] if competitor else [
            await materialize_url(url, "competitor") for url in item.get("competitor_images") or []
        ]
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


async def _require_sku(session: AsyncSession, sku_id: str, *, for_update: bool = False) -> SkuProject:
    stmt = select(SkuProject).where(
        SkuProject.id == sku_id,
        SkuProject.workspace_id == current_workspace_id(),
    )
    if for_update:
        stmt = stmt.with_for_update(of=SkuProject)
    sku = (await session.execute(stmt)).scalar_one_or_none()
    if not sku:
        raise WorkbenchError(404, "SKU 不存在")
    return sku


async def update_profile(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id, for_update=True)
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    if "sku_code" in body:
        next_code = str(body.get("sku_code") or "").strip()[:64]
        if not next_code:
            raise WorkbenchError(400, "SKU 编号不能为空")
        if next_code != sku.sku_code:
            duplicate = (
                await session.execute(
                    select(SkuProject.id).where(
                        SkuProject.workspace_id == current_workspace_id(),
                        SkuProject.sku_code == next_code,
                        SkuProject.id != sku.id,
                    )
                )
            ).scalar_one_or_none()
            if duplicate:
                raise WorkbenchError(409, f"SKU 编号 {next_code} 已存在，请换一个编号")
            sku.sku_code = next_code
    if body.get("product_name") is not None:
        next_name = str(body["product_name"]).strip()[:200]
        if next_name:
            sku.product_name = next_name
    if "brand_id" in body:
        brand_id = body.get("brand_id") or None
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
        sku.brand_id = brand_id
    if "selling_points" in body and isinstance(body["selling_points"], list):
        sku.selling_points = [str(item).strip() for item in body["selling_points"] if str(item).strip()]
        flag_modified(sku, "selling_points")
    if body.get("source_image_url"):
        materialized = await materialize_url(str(body["source_image_url"]), "source")
        if materialized:
            existing_sources = [url for url in (sku.source_images or []) if url != materialized]
            sku.source_images = [materialized, *existing_sources]
            sku.cutout_image_url = materialized
            flag_modified(sku, "source_images")
    for key in (
        "model_number",
        "category",
        "supplier_url",
        "notes",
        "folder_path",
        "product_material_features",
        "target_lang",
        "copy_style",
        "production_mode",
        "image_model",
        "video_model",
    ):
        if key in body:
            meta[key] = body[key] or ""
    if "marketplace_profile" in body:
        meta["marketplace_profile"] = profile_to_meta(body["marketplace_profile"])
    if isinstance(body.get("reference_rules"), list):
        cleaned_rules: list[dict] = []
        for item in body["reference_rules"][:40]:
            if not isinstance(item, dict):
                continue
            url = str(item.get("url") or "").strip()[:1000]
            if not url:
                continue
            cleaned_rules.append(
                {
                    "url": url,
                    "role": str(item.get("role") or "subject_lock").strip()[:48],
                    "attach_when": str(item.get("attach_when") or "").strip()[:240],
                    "never_use_for": str(item.get("never_use_for") or "").strip()[:240],
                }
            )
        meta["reference_rules"] = cleaned_rules
    if isinstance(body.get("claim_evidence"), list):
        from pydantic import ValidationError

        try:
            claims = [
                ProductClaimEvidence.model_validate(item).model_dump()
                for item in body["claim_evidence"]
                if isinstance(item, dict)
            ]
        except ValidationError as exc:
            raise WorkbenchError(400, f"卖点证据格式不合法：{exc.errors()[0].get('msg', 'invalid')}") from exc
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
    _log(document, "编辑 SKU", "sku", sku.sku_code)
    await session.commit()
    save(document)
    return sku_to_studio(sku, meta)


async def _delete_single_sku_locked(
    session: AsyncSession, sku: SkuProject, document: dict[str, Any]
) -> str:
    tasks = list(
        (
            await session.execute(
                select(RenderTask)
                .where(RenderTask.sku_id == sku.id)
                .with_for_update()
            )
        ).scalars()
    )
    if any(_is_render_in_progress(task) for task in tasks):
        raise WorkbenchError(
            409,
            f"批次 {sku.sku_code} 仍有任务正在渲染或排队中，请先取消后再删除",
        )
    artifacts = list(
        (
            await session.execute(
                select(SkuArtifact).where(SkuArtifact.sku_id == sku.id)
            )
        ).scalars()
    )
    sku_meta_entry = (document.get("sku_meta") or {}).get(sku.id) or {}
    owned_urls: set[str] = {
        url
        for url in [
            *(sku.source_images or []),
            *(sku.competitor_images or []),
            sku.cutout_image_url,
            *(task.output_url for task in tasks),
            *(art.url for art in artifacts),
            *(sku_meta_entry.get("logo_urls") or []),
            *(sku_meta_entry.get("extra_videos") or []),
        ]
        if url
    }
    task_ids = [task.id for task in tasks]
    if task_ids:
        await session.execute(
            delete(ComfyRenderDispatch).where(ComfyRenderDispatch.task_id.in_(task_ids))
        )
    await session.execute(delete(RenderTask).where(RenderTask.sku_id == sku.id))
    await session.execute(delete(SkuArtifact).where(SkuArtifact.sku_id == sku.id))
    await session.execute(delete(AIPatchEvent).where(AIPatchEvent.sku_id == sku.id))
    await session.execute(
        delete(WorkflowHttpDispatch).where(
            WorkflowHttpDispatch.workspace_id == sku.workspace_id,
            WorkflowHttpDispatch.sku_id == sku.id,
        )
    )
    await session.execute(delete(WorkflowRun).where(WorkflowRun.sku_id == sku.id))
    document.get("sku_meta", {}).pop(sku.id, None)
    code = sku.sku_code
    workspace_id = sku.workspace_id
    sku_id = sku.id
    await session.delete(sku)
    await session.flush()

    remaining_skus = list(
        (
            await session.execute(
                select(SkuProject).where(
                    SkuProject.workspace_id == workspace_id,
                    SkuProject.id != sku_id,
                )
            )
        ).scalars()
    )
    remaining_codes = {other.sku_code for other in remaining_skus}
    protected_urls: set[str] = set()
    all_sku_meta = document.get("sku_meta") or {}
    for other in remaining_skus:
        other_meta = all_sku_meta.get(other.id) or {}
        for url in [
            *(other.source_images or []),
            *(other.competitor_images or []),
            other.cutout_image_url,
            *(other_meta.get("logo_urls") or []),
            *(other_meta.get("extra_videos") or []),
        ]:
            if url:
                protected_urls.add(url)
    remaining_artifact_urls = list(
        (
            await session.execute(
                select(SkuArtifact.url).where(
                    SkuArtifact.workspace_id == workspace_id,
                    SkuArtifact.sku_id != sku_id,
                )
            )
        ).scalars()
    )
    protected_urls.update(url for url in remaining_artifact_urls if url)
    if remaining_skus:
        remaining_task_urls = list(
            (
                await session.execute(
                    select(RenderTask.output_url).where(
                        RenderTask.sku_id.in_([other.id for other in remaining_skus]),
                        RenderTask.output_url.is_not(None),
                    )
                )
            ).scalars()
        )
        protected_urls.update(url for url in remaining_task_urls if url)

    workspace_assets = list(
        (
            await session.execute(
                select(Asset).where(Asset.workspace_id == workspace_id)
            )
        ).scalars()
    )
    asset_meta = document.get("asset_meta") or {}
    orphan_asset_ids: list[str] = []
    for asset in workspace_assets:
        if asset.url in protected_urls:
            continue
        meta = asset_meta.get(asset.id) or {}
        tags = [str(tag) for tag in (asset.tags or [])]
        code_exclusive = code not in remaining_codes
        matches_meta = code_exclusive and meta.get("sku_code") == code
        matches_tag = (
            code_exclusive
            and len(tags) >= 3
            and tags[0] in {"direct_polish", "grid_slice"}
            and tags[2] == code
        )
        matches_url = bool(asset.url and asset.url in owned_urls)
        if matches_meta or matches_tag or matches_url:
            orphan_asset_ids.append(asset.id)
    if orphan_asset_ids:
        await session.execute(delete(Asset).where(Asset.id.in_(orphan_asset_ids)))
        for asset_id in orphan_asset_ids:
            asset_meta.pop(asset_id, None)
    return code


async def delete_sku(session: AsyncSession, sku_id: str) -> dict:
    sku = await _require_sku(session, sku_id, for_update=True)
    document = load()
    code = await _delete_single_sku_locked(session, sku, document)
    _log(document, "删除 SKU", "sku", code)
    await session.commit()
    save(document)
    return {"ok": True, "deleted_id": sku_id, "sku_code": code}


async def delete_skus_batch(session: AsyncSession, sku_ids: list[str]) -> dict:
    cleaned_ids = [str(item).strip() for item in sku_ids if str(item).strip()]
    if not cleaned_ids:
        raise WorkbenchError(400, "请选择至少一个要删除的 SKU 批次")
    unique_ids = list(dict.fromkeys(cleaned_ids))[:100]
    skus = list(
        (
            await session.execute(
                select(SkuProject)
                .where(
                    SkuProject.workspace_id == current_workspace_id(),
                    SkuProject.id.in_(unique_ids),
                )
                .with_for_update()
            )
        ).scalars()
    )
    if not skus:
        raise WorkbenchError(404, "未找到可删除的 SKU 批次")
    document = load()
    deleted_ids: list[str] = []
    deleted_codes: list[str] = []
    for sku in skus:
        code = await _delete_single_sku_locked(session, sku, document)
        deleted_ids.append(sku.id)
        deleted_codes.append(code)
    _log(document, "批量删除 SKU", "sku", f"{len(deleted_ids)} 个批次")
    await session.commit()
    save(document)
    return {
        "ok": True,
        "deleted_ids": deleted_ids,
        "deleted_codes": deleted_codes,
        "count": len(deleted_ids),
    }


async def add_folder_media(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id)
    folder = str(body.get("folderType") or "")
    if folder not in {"source", "competitor", "logo", "video"}:
        raise WorkbenchError(400, "无效的子目录类型")
    url = await materialize_url(str(body.get("dataUrl") or body.get("url") or ""), folder)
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
    folder = str(body.get("folderType") or "")
    sku = await _require_sku(session, sku_id, for_update=folder == "source")
    url = str(body.get("url") or "")
    object_key = managed_object_key(url)

    def remaining(urls: list[str]) -> list[str]:
        return [item for item in urls if item != url and (object_key is None or managed_object_key(item) != object_key)]

    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    if folder == "source":
        prior_sources = sku.source_images or []
        sku.source_images = remaining(prior_sources)
        flag_modified(sku, "source_images")
        if prior_sources and (sku.source_images or [""])[0] != prior_sources[0]:
            tasks = await _lock_tasks_for_canvas_edit(session, sku.id)
            source_bound_videos = [
                task for task in tasks if (task.video_approval or {}).get("product_source_sha256")
            ]
            if source_bound_videos:
                latest_sha = await reference_sha256((sku.source_images or [""])[0], sku.workspace_id)
                paused = False
                for video in source_bound_videos:
                    if video.video_approval.get("product_source_sha256") != latest_sha:
                        if invalidate_video_frame(video, FRAME_SOURCE_CHANGED):
                            paused = True
                if paused:
                    await session.flush()
                    await sync_sku_render_status(session, sku)
    elif folder == "competitor":
        sku.competitor_images = remaining(sku.competitor_images or [])
        flag_modified(sku, "competitor_images")
    elif folder == "logo":
        meta["logo_urls"] = remaining(meta.get("logo_urls") or [])
    elif folder == "video":
        meta["extra_videos"] = remaining(meta.get("extra_videos") or [])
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
    translated_product_name = sku.product_name
    if lang in known_langs and sku.product_name:
        translated_product_name, _ = await translate_overlay(sku.product_name, "", lang)  # type: ignore[arg-type]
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
        raw_layers = payload.get("text_layers")
        if lang in known_langs and isinstance(raw_layers, list) and raw_layers:
            layer_texts = [
                str(layer.get("text") or "") if isinstance(layer, dict) else ""
                for layer in raw_layers
            ]
            batch_res = await translate_text_items(
                layer_texts,
                lang,  # type: ignore[arg-type]
                copy_style=style,
                product_context=sku.product_name,
            )
            translated_layer_texts = batch_res["items"]
            updated_layers: list[Any] = []
            for layer, new_text in zip(raw_layers, translated_layer_texts):
                if isinstance(layer, dict):
                    copied = dict(layer)
                    copied["text"] = new_text
                    if direction == "rtl":
                        copied["align"] = "right"
                    updated_layers.append(copied)
                else:
                    updated_layers.append(layer)
            payload["text_layers"] = updated_layers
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
        "product_name": translated_product_name,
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
    sku = await _require_sku(session, sku_id, for_update=True)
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


async def _lock_tasks_for_canvas_edit(
    session: AsyncSession, sku_id: str, task_id: str | None = None,
) -> list[RenderTask]:
    statement = select(RenderTask).where(RenderTask.sku_id == sku_id).order_by(RenderTask.id)
    if task_id is not None:
        statement = statement.where(RenderTask.id == task_id)
    try:
        return list(await session.scalars(statement.with_for_update(of=RenderTask, nowait=True)))
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != "55P03":
            raise
        raise WorkbenchError(409, "有任务正在保存进度或审校，请稍后重试") from exc


def _is_render_in_progress(task: RenderTask) -> bool:
    return task.status in {"RENDERING", "QA_CHECK"} or (
        task.status == "PENDING" and bool(task.queue_generation)
    )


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
    sku = await _require_sku(session, sku_id, for_update=True)
    validation = await validate_sku_workflow(session, sku_id)
    if not validation["valid"]:
        return validation
    document = load()
    context = await load_node_context(session, sku_id)
    sku.published_workflow_json = capture_workflow(context)
    sku.published_canvas_json = sku.published_workflow_json["canvas"]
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
    sku = await _require_sku(session, sku_id, for_update=True)
    if not sku.published_canvas_json:
        raise WorkbenchError(409, "当前工作流还没有已发布版本")
    document = load()
    if sku.published_workflow_json:
        rows = await _lock_tasks_for_canvas_edit(session, sku.id)
        by_id = {task.id: task for task in rows}
        for definition in sku.published_workflow_json["tasks"]:
            task = by_id.get(definition["id"])
            if task is None or task.task_type != definition["task_type"]:
                raise WorkbenchError(409, "发布时的生成节点已删除或更改类型，请重新发布当前画布")
            if task_definition(task_to_studio(task)) == definition:
                continue
            if _is_render_in_progress(task):
                raise WorkbenchError(409, "已排队或运行的生成节点暂不能恢复参数")
            task.slot_index = definition["slot_index"]
            task.workflow_key = definition["workflow_key"]
            task.prompt_payload = definition["prompt_payload"]
            task.timeout_seconds = definition["timeout_seconds"]
            if task.image_check:
                task.image_check = {**task.image_check, "status": "HOLD"}
            if task.video_check and not task.queued_inputs_json:
                task.video_check = {**task.video_check, "status": "STALE"}
            if task.output_url:
                task.qa_feedback = "已恢复发布参数，请重跑以更新成品"
    sku.canvas_json = json.loads(json.dumps(sku.published_canvas_json))
    sku.canvas_revision = int(sku.canvas_revision or 0) + 1
    flag_modified(sku, "canvas_json")
    _log(document, "放弃工作流草稿", "sku", sku.sku_code)
    await session.commit()
    save(document)
    return sku_to_studio(sku, document["sku_meta"].get(sku.id, {}))


async def _replace_tasks(session: AsyncSession, sku: SkuProject, specs: list[dict]) -> list[RenderTask]:
    existing = await _lock_tasks_for_canvas_edit(session, sku.id)
    if any(_is_render_in_progress(task) for task in existing):
        raise WorkbenchError(409, "请先完成或取消已排队的生成任务，再重新策划")
    for task in existing:
        if artifact := retired_render_artifact(task, sku, "plan_replaced"):
            session.add(artifact)
        await session.delete(task)
    await session.flush()
    created: list[RenderTask] = []
    engine = load().get("engineConfig", {})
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
                **(video_settings(spec, engine) if task_type == "video" else {}),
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
    task.intel_retry_attempt = None
    task.cancel_requested_at = None
    task.started_at = None
    task.heartbeat_at = None
    task.finished_at = None
    task.image_check = None
    task.queued_inputs_json = None
    if task.task_type == "video":
        task.video_check = None
        task.output_url = None
    if reset:
        task.retry_count = 0
        task.qa_score = None


def video_task_settings(task: RenderTask, engine: dict) -> dict:
    inputs = task.queued_inputs_json or {}
    return video_settings(inputs["prompt_payload"], {}) if inputs else video_settings(task.prompt_payload, engine)


def validate_video_plan(task: RenderTask, expected: dict[str, str | None] | None) -> None:
    actual = (task.queued_inputs_json or {}).get("run_id")
    if expected is not None and (task.id not in expected or expected[task.id] != actual):
        raise WorkbenchError(409, "视频审批版本已更新，请刷新后重新核对")


async def validate_video_plan_source(task: RenderTask, sku: SkuProject) -> None:
    snapshot = task.queued_inputs_json or {}
    if "product_source_sha256" in snapshot:
        current = await reference_sha256((sku.source_images or [""])[0], sku.workspace_id, raise_on_unavailable=True)
        if current != snapshot["product_source_sha256"]:
            raise WorkbenchError(409, "商品原图已变更，请按新原图试运行草稿或发布新版本后再审批")


def prepare_approved_video(task: RenderTask, approval: dict, engine: dict) -> None:
    snapshot = task.queued_inputs_json
    source_sha = (snapshot or {}).get("product_source_sha256")
    if source_sha and not approval.get("preview_only") and approval.get("product_source_sha256") != source_sha:
        raise WorkbenchError(409, "首帧的质检或审校证据未绑定到本次工作流的货源原图")
    task.source_frame_task_id = approval.get("scene_task_id")
    task.video_approval = approval
    if not snapshot:
        task.prompt_payload = {**task.prompt_payload, **video_settings(task.prompt_payload, engine)}
    task.qa_feedback = None
    task.media_review = None
    _prepare_task_enqueue(task, reset=True)
    task.queued_inputs_json = snapshot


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
    revision = sku.canvas_revision
    plan_inputs = {
        "product_name": sku.product_name,
        "selling_points": list(sku.selling_points or []),
        "source_images": list(sku.source_images or []),
        "competitor_images": list(sku.competitor_images or []),
    }
    brand_id = sku.brand_id
    # Keep the current canvas and status while the model is working.
    await session.rollback()
    plan = await generate_sku_visual_plan(
        **plan_inputs,
        brand_preset=brand_dict,
        marketplace_profile=profile_to_meta(meta.get("marketplace_profile")),  # type: ignore[arg-type]
    )
    sku = await _require_sku(session, sku_id, for_update=True)
    if (
        sku.canvas_revision != revision or sku.brand_id != brand_id
        or any((getattr(sku, field) or []) != value for field, value in plan_inputs.items())
    ):
        raise WorkbenchError(409, "策划期间画布或商品资料已更新，请刷新后重试")
    document = load()
    meta = document["sku_meta"].setdefault(sku.id, {})
    mode = body.get("enqueueMode") or body.get("enqueue_mode") or (
        "image_and_video"
        if (
            body.get("autoEnqueueImages")
            or body.get("autoEnqueue")
            or body.get("auto_enqueue")
            or body.get("enqueue")
        )
        else "none"
    )
    specs = [item.model_dump() for item in plan.tasks]
    if mode == "video_only":
        specs = [item for item in specs if item["task_type"] == "video"] or specs
    elif mode == "image_only":
        specs = [item for item in specs if item["task_type"] != "video"]
    enqueue = mode not in {None, "none", ""}
    tasks = await _replace_tasks(session, sku, specs)
    # 遵循架构红线：视频任务始终保持 PAUSED_FOR_APPROVAL，严禁自动入队绕过人工首帧审批。
    if enqueue:
        for task in tasks:
            if task.status == "PENDING" and task.task_type != "video":
                _prepare_task_enqueue(task, reset=True)
    sku.competitor_analysis = plan.competitor_layout_analysis
    meta["product_material_features"] = plan.product_material_features
    meta["marketplace_profile"] = profile_to_meta(plan.marketplace_profile)
    meta["claim_evidence"] = [
        item.model_dump() for item in plan.claim_evidence
    ]
    meta["delivery_checks"] = list(plan.delivery_checks)
    sku.canvas_json = studio_canvas(sku.id, [task_to_studio(task) for task in tasks])
    sku.canvas_revision = int(sku.canvas_revision or 0) + 1
    flag_modified(sku, "canvas_json")
    sku.status = "RUNNING"
    _log(document, "完成分镜策划", "sku", sku.sku_code)
    await session.commit()
    save(document)
    if enqueue and arq is not None:
        for task in tasks:
            if task.status == "PENDING":
                await arq.enqueue_job(
                    "execute_render_task",
                    task.id,
                    _job_id=render_job_id(task),
                )
    return {"ok": True, "sku_id": sku.id, "task_count": len(tasks)}


async def commit_workflow(session: AsyncSession, sku_id: str, spec: dict, mode: str, auto_enqueue: bool, arq: Any) -> dict:
    sku = await _require_sku(session, sku_id, for_update=True)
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
                    **(video_settings(item, document.get("engineConfig", {})) if task_type == "video" else {}),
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
    sku.canvas_revision = int(sku.canvas_revision or 0) + 1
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
        "sku_id": sku.id,
        "workflow_name": spec.get("workflow_name") or "工作流",
        "summary": spec.get("summary") or "",
        "createdCount": len(spec.get("tasks") or []),
        "nodesCount": len(canvas.get("nodes") or []),
        "edgesCount": len(canvas.get("edges") or []),
    }


async def create_task_node(session: AsyncSession, sku_id: str, body: dict) -> dict:
    sku = await _require_sku(session, sku_id, for_update=True)
    task_type = body.get("task_type") or "scene"
    if task_type not in WORKFLOW_KEY:
        task_type = "scene"
    max_slot = await session.scalar(
        select(func.max(RenderTask.slot_index)).where(RenderTask.sku_id == sku.id)
    )
    next_slot = 0 if max_slot is None else int(max_slot) + 1
    task = RenderTask(
        sku_id=sku.id,
        node_id=f"node_{uuid.uuid4().hex[:10]}",
        slot_index=next_slot,
        task_type=task_type,
        workflow_key=WORKFLOW_KEY[task_type],
        prompt_payload={
            "title": body.get("title") or task_type,
            "positive_prompt": body.get("positive_prompt") or f"{sku.product_name}, clean product photo, no letters",
            "camera_movement": body.get("camera_movement"),
            "safe_area": body.get("safe_area") or "left",
            "overlay_copy_title": body.get("overlay_copy_title") or sku.product_name,
            "overlay_copy_sub": body.get("overlay_copy_sub") or "",
            **(
                video_settings(body, load().get("engineConfig", {}))
                if task_type == "video"
                else {"aspect_ratio": body.get("aspect_ratio") or "1:1"}
            ),
            "text_layers": body.get("text_layers") or [],
            "image_transform": body.get("image_transform"),
            "seed": 44000 + next_slot,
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
    position = body.get("position") or {"x": 980, "y": 40 + next_slot * 180}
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
    sku.canvas_revision = int(sku.canvas_revision or 0) + 1
    flag_modified(sku, "canvas_json")
    await session.commit()
    studio = task_to_studio(task)
    return {"task": studio, "node": {"id": task.node_id}}


async def _require_task(session: AsyncSession, task_id: str, *, for_update: bool = False) -> RenderTask:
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
    task = (await session.execute(stmt)).scalar_one_or_none()
    if not task:
        raise WorkbenchError(404, "任务不存在")
    return task


_RECEIPT_REVIEW_STATUSES = ("CANCELLED", "FAILED", "TIMED_OUT", "PAUSED_FOR_APPROVAL")


async def list_render_receipts(session: AsyncSession) -> list[dict[str, str | bool | None]]:
    serverless_origins = {origin_digest(origin) for origin in configured_serverless_renderers()}
    reviewable_origins = serverless_origins | {origin_digest(ComfyUIClient().base_url)}
    rows = await session.execute(
        select(ComfyRenderDispatch)
        .join(RenderTask, RenderTask.id == ComfyRenderDispatch.task_id)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(
            SkuProject.workspace_id == current_workspace_id(),
            RenderTask.status.in_(_RECEIPT_REVIEW_STATUSES),
            RenderTask.queue_generation == ComfyRenderDispatch.queue_generation,
            or_(
                ComfyRenderDispatch.restore_held_at.is_not(None),
                and_(
                    ComfyRenderDispatch.prompt_id.is_(None),
                    ComfyRenderDispatch.origin_sha256.in_(serverless_origins),
                ),
            ),
        )
    )
    return [{
        "task_id": dispatch.task_id,
        "request_id": dispatch.client_id,
        "run_id": dispatch.prompt_id if dispatch.restore_held_at else None,
        "restored": dispatch.restore_held_at is not None,
        "can_query": dispatch.origin_sha256 in reviewable_origins,
    } for dispatch in rows.scalars()]


async def verify_render_receipt(
    session: AsyncSession, task_id: str, request_id: str, run_id: str, *, audit_target: str,
) -> dict[str, str]:
    task = await _require_task(session, task_id)
    dispatch = await session.get(ComfyRenderDispatch, task_id)
    if (
        task.status not in _RECEIPT_REVIEW_STATUSES or dispatch is None
        or dispatch.client_id != request_id
        or (dispatch.prompt_id is not None and dispatch.restore_held_at is None)
        or dispatch.prompt_id not in (None, run_id)
        or dispatch.queue_generation != task.queue_generation
    ):
        raise WorkbenchError(409, "待核对回执已变化，请重新打开任务队列")
    origin, generation = dispatch.origin_sha256, dispatch.queue_generation
    restored_at = dispatch.restore_held_at
    renderer: ComfyUIClient | ServerlessComfyAdapter | None = next((
        client for key, client in configured_serverless_renderers().items() if origin_digest(key) == origin
    ), None)
    if renderer is None and restored_at is not None:
        local = ComfyUIClient()
        if origin_digest(local.base_url) == origin:
            renderer = local
    if renderer is None:
        raise WorkbenchError(409, "请恢复提交任务时所用的渲染网关和凭据")

    # The network round trip runs without retaining a database connection or row locks.
    await session.rollback()
    try:
        remote_status = await renderer.verify_terminal_receipt(run_id, request_id)
    except RenderReceiptError as exc:
        raise WorkbenchError(409, str(exc)) from exc
    except (httpx.HTTPError, TimeoutError, ValueError) as exc:
        raise WorkbenchError(502, "读取渲染网关回执失败，请核对任务号后再试") from exc

    task = await _require_task(session, task_id, for_update=True)
    dispatch = await session.get(ComfyRenderDispatch, task_id, with_for_update=True)
    if (
        task.status not in _RECEIPT_REVIEW_STATUSES or task.queue_generation != generation
        or dispatch is None or dispatch.client_id != request_id or dispatch.origin_sha256 != origin
        or dispatch.restore_held_at != restored_at or dispatch.queue_generation != generation
        or dispatch.prompt_id not in (None, run_id)
    ):
        raise WorkbenchError(409, "待核对回执已变化，请重新打开任务队列")

    sku_id = task.sku_id
    await session.delete(dispatch)
    session.add(AuditEvent(
        workspace_id=current_workspace_id(), actor_id=current_user_id(),
        actor_role=current_workspace_role() or "viewer", action="RENDER_RECEIPT",
        target=audit_target, status_code=200,
        metadata_json={
            "request_id": request_id, "run_id": run_id, "queue_generation": generation, "remote_status": remote_status,
            "restored": restored_at is not None,
        },
    ))
    await session.commit()
    return {"task_id": task_id, "sku_id": sku_id, "request_id": request_id, "run_id": run_id}


def _check_external_video_target(task: RenderTask, expected_updated_at: str) -> None:
    if task.task_type != "video":
        raise WorkbenchError(422, "请选择视频任务")
    if _stamp(task.updated_at) != expected_updated_at:
        raise WorkbenchError(409, "任务已更新，请刷新后再导入成片")
    if task.status in {"PAUSED_FOR_APPROVAL", "FAILED", "CANCELLED", "TIMED_OUT"}:
        return
    if task.status == "PENDING" and not task.queue_generation:
        return
    if task.status == "COMPLETED" and (task.video_check or {}).get("origin") == "external_upload":
        review = effective_media_review(task.media_review, video_media_submitter(task.video_check))
        if not review or review.get("status") != "APPROVED":
            return
        raise WorkbenchError(409, "该成片已通过审校，请先退回再替换")
    raise WorkbenchError(409, "请在待处理或已停止的视频任务上导入成片")


async def attach_external_video(
    session: AsyncSession, task_id: str, *, content: bytes, filename: str,
    provider: Literal["lovart", "other"], expected_updated_at: str,
) -> dict:
    task = await _require_task(session, task_id)
    _check_external_video_target(task, expected_updated_at)
    sku_id = task.sku_id
    # Decode before locking the task so upload checks don't hold up unrelated actions.
    await session.rollback()
    try:
        decoded = await inspect_video_bytes(content)
    except VideoEvidenceError as exc:
        raise WorkbenchError(422, str(exc)) from exc
    sku = await _require_sku(session, sku_id, for_update=True)
    tasks = await _lock_tasks_for_canvas_edit(session, sku.id, task_id)
    if not tasks:
        raise WorkbenchError(404, "任务不存在")
    task = tasks[0]
    _check_external_video_target(task, expected_updated_at)
    await validate_video_plan_source(task, sku)
    expected = video_task_settings(task, load().get("engineConfig", {}))
    errors = external_video_format_errors(expected, decoded)
    if errors:
        raise WorkbenchError(422, "；".join(errors))

    extension = "mp4" if decoded["mime"] == "video/mp4" else "webm"
    output_url = await store_bytes(
        f"external_video_{uuid.uuid4().hex}.{extension}", content, decoded["mime"], workspace_id=sku.workspace_id,
    )
    if artifact := retired_render_artifact(task, sku, "video_replaced"):
        session.add(artifact)
    now = utc_now()
    task.output_url = output_url
    task.status = "COMPLETED"
    task.intel_retry_attempt = None
    task.video_check = {
        **decoded, "origin": "external_upload", "provider": provider,
        "filename": safe_filename(filename)[:200], "task_spec": expected,
        "uploaded_at": now.isoformat(), "uploaded_by": current_user_id(),
    }
    if not task.queued_inputs_json:
        task.prompt_payload = {**task.prompt_payload, **expected}
    task.qa_feedback = None
    task.qa_score = None
    task.image_check = None
    task.media_review = None
    task.video_approval = None
    task.source_frame_task_id = None
    task.cancel_requested_at = None
    task.started_at = None
    task.heartbeat_at = None
    task.finished_at = now
    task.retry_count = 0
    await sync_sku_render_status(session, sku)
    await session.commit()
    return task_to_studio(task)


async def delete_task_node(session: AsyncSession, sku_id: str, task_id: str) -> dict:
    sku = await _require_sku(session, sku_id, for_update=True)
    tasks = await _lock_tasks_for_canvas_edit(session, sku.id, task_id)
    if not tasks:
        raise WorkbenchError(404, "任务不存在")
    task = tasks[0]
    if _is_render_in_progress(task):
        raise WorkbenchError(409, "请先完成或取消该生成任务，再移除节点")
    canvas = upgrade_canvas(sku.canvas_json or {}, sku.id)
    canvas["nodes"] = [node for node in canvas["nodes"] if node.get("id") != task.node_id]
    canvas["edges"] = [
        edge for edge in canvas["edges"] if edge.get("source") != task.node_id and edge.get("target") != task.node_id
    ]
    sku.canvas_json = canvas
    sku.canvas_revision = int(sku.canvas_revision or 0) + 1
    flag_modified(sku, "canvas_json")
    if artifact := retired_render_artifact(task, sku, "node_removed"):
        session.add(artifact)
    await session.delete(task)
    await session.commit()
    return {"ok": True, "sku_id": sku.id}


async def update_task(session: AsyncSession, task_id: str, body: dict) -> dict:
    task = await _require_task(session, task_id, for_update=True)
    if not task:
        raise WorkbenchError(404, "任务不存在")
    if "expected_updated_at" in body:
        expected = body["expected_updated_at"]
        if not isinstance(expected, str) or not expected:
            raise WorkbenchError(422, "缺少有效的任务版本")
        if _stamp(task.updated_at) != expected:
            raise WorkbenchError(409, "任务已更新，请核对最新精修版本")
    payload = dict(task.prompt_payload or {})
    image_settings_changed = any(
        key in body and body[key] != payload.get(key) for key in ("aspect_ratio", "safe_area")
    )
    type_changed = body.get("task_type") in WORKFLOW_KEY and body["task_type"] != task.task_type
    if type_changed and task.queued_inputs_json and task.status in ACTIVE_RENDER_STATUSES:
        raise WorkbenchError(409, "请先取消或完成本次工作流生成，再修改任务类型")
    target_type = body.get("task_type") if type_changed else task.task_type
    if target_type == "video":
        if "aspect_ratio" in body and str(body["aspect_ratio"]) not in VIDEO_RATIOS:
            raise WorkbenchError(422, "视频比例请选择 16:9 或 9:16")
        if "video_duration" in body and str(body["video_duration"]) not in VIDEO_SECONDS:
            raise WorkbenchError(422, "视频时长请选择 5 秒、8 秒或 10 秒")

    video_format_changed = (task.task_type == "video" or target_type == "video") and (
        type_changed or any(
            key in body and body[key] != payload.get(key) for key in ("aspect_ratio", "video_duration")
        )
    )
    if video_format_changed and task.status in {"RENDERING", "QA_CHECK"}:
        raise WorkbenchError(409, "视频正在处理，请取消任务或等处理完成后再修改参数")
    if video_format_changed and task.status == "PENDING" and task.queue_generation:
        raise WorkbenchError(409, "请取消已排队任务后再修改视频参数")
    if video_format_changed and task.video_check and (type_changed or not task.queued_inputs_json):
        external = task.video_check.get("origin") == "external_upload"
        task.video_check = {**task.video_check, "status": "STALE"}
        task.media_review = None
        task.qa_feedback = "视频参数已变更，请重新导入成片" if external else "视频参数已变更，请重新生成"
    if task.image_check and (image_settings_changed or type_changed):
        task.image_check = {**task.image_check, "status": "HOLD"}
        task.qa_score = None
        task.qa_feedback = "质检条件已变更，请重新生成并质检"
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
        "design_elements",
        "image_transform",
    ):
        if key in body:
            payload[key] = body[key]
    if isinstance(body.get("design_elements"), list):
        payload["design_elements"] = [
            item for item in body["design_elements"] if isinstance(item, dict)
        ][:100]
    if isinstance(body.get("text_layers"), list):
        text_layers = [
            item for item in body["text_layers"] if isinstance(item, dict)
        ]
        payload["text_layers"] = text_layers
        payload["text_layers_edited"] = True
        for role, field in (("title", "overlay_copy_title"), ("subtitle", "overlay_copy_sub")):
            payload[field] = next(
                (str(layer.get("text") or "") for layer in text_layers if layer.get("role") == role),
                "",
            )
    if body.get("task_type") in WORKFLOW_KEY:
        new_type = body["task_type"]
        if type_changed:
            task.intel_retry_attempt = None
        if new_type == "video" and task.task_type != "video":
            task.status = "PAUSED_FOR_APPROVAL"
            task.source_frame_task_id = None
            task.timeout_seconds = settings.render_video_timeout_seconds
            task.video_approval = None
            task.video_check = None
            task.image_check = None
            task.media_review = None
            task.output_url = None
        task.task_type = new_type
        task.workflow_key = WORKFLOW_KEY[new_type]
        payload["title"] = payload.get("title") or new_type
    if target_type == "video" and video_format_changed:
        payload.update(video_settings(payload, load().get("engineConfig", {})))
    task.prompt_payload = payload
    flag_modified(task, "prompt_payload")
    await session.commit()
    return task_to_studio(task)


async def cancel_task(
    session: AsyncSession,
    task_id: str,
    actor: dict | None,
) -> dict:
    task = await _require_task(session, task_id, for_update=True)
    if task.status in {"CANCELLED", "TIMED_OUT"}:
        return {**task_to_studio(task), "cancel_reused": True}
    if task.status not in ACTIVE_RENDER_STATUSES:
        raise WorkbenchError(409, "已完成或失败的任务不能再取消，请直接重跑")
    now = utc_now()
    if task.status == "RENDERING":
        task.qa_feedback = "工作台已取消任务，渲染引擎的停止结果以服务回执为准"
    task.cancel_requested_at = now
    task.status = "CANCELLED"
    task.finished_at = now
    sku = await session.get(SkuProject, task.sku_id)
    await sync_sku_render_status(session, sku)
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


def prepare_individual_enqueue(task: RenderTask, *, reset: bool) -> None:
    if task.task_type == "video" and (task.video_check or {}).get("origin") == "external_upload":
        raise WorkbenchError(409, "该任务已有外部成片，请新建视频任务并审批首帧后生成")
    if task.queued_inputs_json and task.status in ACTIVE_RENDER_STATUSES:
        raise WorkbenchError(409, "请先取消或完成本次工作流生成，再单独重跑任务")
    if task.task_type == "video" and task.status == "PAUSED_FOR_APPROVAL":
        raise WorkbenchError(409, "视频任务要先人工放行")
    snapshot = task.queued_inputs_json if task.task_type == "video" else None
    if snapshot and (
        not (task.video_approval or {}).get("source_sha256") or (task.video_approval or {}).get("frame_invalidated_reason")
    ):
        raise WorkbenchError(409, "工作流视频需要重新选择首帧")
    _prepare_task_enqueue(task, reset=reset)
    task.queued_inputs_json = snapshot


async def enqueue_task(session: AsyncSession, task_id: str, arq: Any, reset: bool = True) -> dict:
    task = await _require_task(session, task_id, for_update=True)
    if await has_unresolved_dispatch(session, task_id):
        raise WorkbenchError(409, UNRESOLVED_RENDER_DETAIL)
    prepare_individual_enqueue(task, reset=reset)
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
            ~UNRESOLVED_COMFY_DISPATCH,
        )
        .with_for_update(of=RenderTask)
    )
    if sku_id:
        stmt = stmt.where(RenderTask.sku_id == sku_id)
    tasks = []
    for task in (await session.scalars(stmt)).all():
        try:
            prepare_individual_enqueue(task, reset=True)
        except WorkbenchError:
            continue
        tasks.append(task)
    await session.commit()
    if arq is not None:
        for task in tasks:
            await arq.enqueue_job(
                "execute_render_task",
                task.id,
                _job_id=render_job_id(task),
            )
    return {"retried": len(tasks)}


async def trigger_videos(
    session: AsyncSession, sku_id: str | None, arq: Any, expected_plans: dict[str, str | None] | None = None,
) -> dict:
    try:
        preview_only = isinstance(get_render_executor("video"), LocalPreviewExecutor)
    except RuntimeError as exc:
        raise WorkbenchError(503, str(exc)) from exc

    stmt = (
        select(RenderTask)
        .join(SkuProject, SkuProject.id == RenderTask.sku_id)
        .where(
            RenderTask.task_type == "video",
            RenderTask.status == "PAUSED_FOR_APPROVAL",
            SkuProject.workspace_id == current_workspace_id(),
            ~UNRESOLVED_COMFY_DISPATCH,
        )
        .order_by(RenderTask.sku_id, RenderTask.slot_index)
        .with_for_update(of=RenderTask)
    )
    if sku_id:
        stmt = stmt.where(RenderTask.sku_id == sku_id)
    videos = list((await session.execute(stmt)).scalars())
    triggered = []
    affected_sku_ids: set[str] = set()
    approvals: dict[str, dict | None] = {}
    approved_at = utc_now().isoformat()
    engine = load().get("engineConfig", {})
    for video in videos:
        validate_video_plan(video, expected_plans)
        if video.sku_id not in approvals:
            scene_stmt = (
                select(RenderTask)
                .where(
                    RenderTask.sku_id == video.sku_id,
                    RenderTask.task_type == "scene",
                    RenderTask.status == "COMPLETED",
                )
                .order_by(RenderTask.qa_score.desc().nullslast(), RenderTask.slot_index)
            )
            approvals[video.sku_id] = None
            for scene in (await session.scalars(scene_stmt)).all():
                try:
                    approvals[video.sku_id] = await freeze_video_frame(
                        scene, sku_id=video.sku_id, workspace_id=current_workspace_id(),
                        approved_by=current_user_id(), approved_at=approved_at, preview_only=preview_only,
                    )
                    break
                except VideoEvidenceError:
                    continue
        approval = approvals[video.sku_id]
        if approval is None:
            continue
        await validate_video_plan_source(video, await _require_sku(session, video.sku_id))
        prepare_approved_video(video, approval, engine)
        triggered.append(video)
        affected_sku_ids.add(video.sku_id)
    for target_sku_id in affected_sku_ids:
        sku = await _require_sku(session, target_sku_id)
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
    if len(content) > 15 * 1024 * 1024:
        raise WorkbenchError(413, "蒙版图片不能超过 15MB")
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
    lang = str(
        body.get("targetLang")
        or body.get("target_lang")
        or body.get("lang")
        or "en"
    ).strip().lower()
    title = str(body.get("title") or "")
    sub = str(body.get("sub") or "")
    style = str(body.get("copyStyle") or body.get("copy_style") or "luxury_minimal")
    product_context = str(body.get("productContext") or body.get("product_context") or "")
    raw_layers = body.get("layers")
    known_langs = {"zh", "en", "ja", "de", "fr", "ar", "ru"}
    is_known = lang in known_langs
    mapped = lang if is_known else "en"

    parsed_layers: list[tuple[str, str]] = []
    if isinstance(raw_layers, list):
        for idx, entry in enumerate(raw_layers):
            if isinstance(entry, dict):
                layer_id = str(entry.get("id") or f"layer_{idx}")
                layer_text = str(entry.get("text") or "")
                parsed_layers.append((layer_id, layer_text))

    if is_known:
        if parsed_layers:
            batch_inputs = [title, sub, *(text for _id, text in parsed_layers)]
            batch_res = await translate_text_items(
                batch_inputs,
                mapped,  # type: ignore[arg-type]
                copy_style=style,
                product_context=product_context,
            )
            out_items = batch_res["items"]
            out_flags = batch_res["item_translated"]
            translated_title = out_items[0]
            translated_sub = out_items[1]
            layers_out = [
                {
                    "id": layer_id,
                    "text": out_items[2 + i],
                    "original": orig_text,
                    "translated": bool(out_flags[2 + i]),
                }
                for i, (layer_id, orig_text) in enumerate(parsed_layers)
            ]
            overall_translated = bool(batch_res["translated"])
            engine = str(batch_res["engine"])
        else:
            overlay_res = await translate_overlay_with_meta(
                title,
                sub,
                mapped,  # type: ignore[arg-type]
                copy_style=style,
                product_context=product_context,
            )
            translated_title = str(overlay_res["title"])
            translated_sub = str(overlay_res["sub"])
            layers_out = []
            overall_translated = bool(overlay_res["translated"])
            engine = str(overlay_res["engine"])
    else:
        translated_title = title
        translated_sub = sub
        layers_out = [
            {
                "id": layer_id,
                "text": orig_text,
                "original": orig_text,
                "translated": False,
            }
            for layer_id, orig_text in parsed_layers
        ]
        overall_translated = False
        engine = "offline_lexicon"

    direction = "rtl" if lang == "ar" else "ltr"
    return {
        "title": translated_title,
        "sub": translated_sub,
        "layers": layers_out,
        "translated": overall_translated,
        "engine": engine,
        "lang": lang,
        "style": style,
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
