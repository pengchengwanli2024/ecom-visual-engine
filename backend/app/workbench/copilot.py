"""全局上下文感知 AI 副驾驶（EcomFlow Copilot）。

读取当前工作区真实 SKU、渲染任务、画布节点、精修图层与引擎运行状态，
在回答问题或拆解任务时提供结构化的「决策依据（rationale）」与可一键执行的联动动作（actions）。
已配置在线 VLM 时走真实模型增强，离线/未配置时仍基于实时业务数据给出可落地建议。
"""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import BrandPreset, RenderTask, SkuProject
from app.workbench.dialog import complete_json, provider_ready
from app.workbench.extras import load
from app.workbench.marketplace import MARKETPLACE_CATALOG
from app.workbench.workspaces import current_workspace_id

VIEW_LABELS: dict[str, str] = {
    # EcomFlow 3.0 canonical 8 modules + settings
    "home": "首页",
    "smart-ops": "智能运营",
    "workspace": "工作空间",
    "workflow": "工作流",
    "studio": "图像精修",
    "video": "视频导演",
    "marketplace": "应用市场",
    "research": "调研与数据",
    "settings": "系统设置",
    # Legacy aliases (backward compatible)
    "matrix": "批量矩阵",
    "canvas": "节点画布",
    "brands": "品牌基因库",
    "assets": "调研素材库",
    "commerce": "经营测算",
    "intel": "运营智能",
}

_ALLOWED_ACTION_KINDS = {
    "navigate",
    "open_new_sku",
    "open_edit_sku",
    "open_engine_settings",
    "open_listing_modal",
    "open_video_storyboard",
    "open_continuity_ledger",
    "run_compliance_audit",
    "run_ripple_check",
    "open_proposal_html",
    "export_proposal_html",
    "direct_polish",
    "slice_grid",
    "distill_brand_skill",
    "studio_add_element",
    "studio_add_text",
    "studio_update_title",
    "studio_apply_preset",
    "plan_sku",
}

LOVART_SKILL_CATALOG: dict[str, dict[str, str]] = {
    "ecommerce-strategy": {
        "label": "电商视觉策略师",
        "summary": "卖点→分镜视觉证明映射 + 平台合规隔离",
        "source": "Lovart",
    },
    "promo-badges": {
        "label": "电商促销组件",
        "summary": "可替换角标、价签卡与卖点指引线（不烤死在底图）",
        "source": "Lovart",
    },
    "visual-polish": {
        "label": "AI 质感清洗与直操精修",
        "summary": "直操优先：采色遮盖/抹字→调色清洗→2x 导出，拒绝盲重绘",
        "source": "Lovart",
    },
    "multi-size-safe-area": {
        "label": "多平台安全区延展",
        "summary": "先锁主视觉再扩 Ozon / Amazon / 小红书 / 直播透明区",
        "source": "Lovart",
    },
    "video-commercial": {
        "label": "商业短视频与同源抽帧",
        "summary": "15s 统一主题分镜 + 产品 DNA 锁定 + 同源静帧降级",
        "source": "Lovart",
    },
    "brand-vi-distill": {
        "label": "品牌风格技能蒸馏",
        "summary": "把品牌基因、字体留白与参考规则板封装为可复用 AI 技能",
        "source": "Lovart",
    },
    "pricing-cfo": {
        "label": "定价与毛利诊断",
        "summary": "贡献毛利、盈亏广告上限与平台扣点优化",
        "source": "Lovart",
    },
    "cinema-lens": {
        "label": "TapNow · 电影机光学与 3D 布光",
        "summary": "四轮机身/镜头/光圈/色温参数与 3D 球面主辅布光导演建议",
        "source": "TapNow",
    },
    "grid-storyboard": {
        "label": "TapNow · 九宫格多景别与切分",
        "summary": "1 图变 9 格一致性多景别分镜 + 确定性网格切片归档",
        "source": "TapNow",
    },
    "hook-ab-lab": {
        "label": "TapNow · 3秒钩子 A/B 实验室",
        "summary": "0–3 秒三组开头钩子 A/B 测控 + 锁定中段卖点复用与跨区本地化",
        "source": "TapNow",
    },
    "script-to-shot": {
        "label": "LibTV · 剧本转结构化分镜表",
        "summary": "卖点剧本拆解为可执行结构化分镜表 + 商品/品牌资产一致性锁定",
        "source": "LibTV",
    },
    "plot-deduction": {
        "label": "LibTV · 剧情推演与单镜重拍",
        "summary": "前后桥接镜剧情推演 + 非破坏性单镜重拍（严格不改动其他已锁定镜头）",
        "source": "LibTV",
    },
}

UNIFIED_SKILL_CATALOG = LOVART_SKILL_CATALOG

_SOURCE_DISPLAY: dict[str, str] = {
    "lovart": "Lovart",
    "tapnow": "TapNow",
    "libtv": "LibTV",
    "ecommerce": "跨境电商",
}

MARKETPLACE_SKILL_CATALOG: dict[str, dict[str, str]] = {
    item["id"]: {
        "label": f"{_SOURCE_DISPLAY.get(item['source'], item['source'])} · {item['title_zh']}",
        "summary": str(item["summary"]),
        "source": _SOURCE_DISPLAY.get(item["source"], str(item["source"])),
        "handler_skill_id": str(
            (item.get("launch_target") or {}).get("copilot_skill_id") or ""
        ),
    }
    for item in MARKETPLACE_CATALOG
}

ALL_SKILL_CATALOG: dict[str, dict[str, str]] = {
    **LOVART_SKILL_CATALOG,
    **MARKETPLACE_SKILL_CATALOG,
}


def _runtime_summary(engine_config: dict[str, Any] | None = None) -> dict[str, Any]:
    settings = get_settings()
    vlm_ready = provider_ready()
    comfy_mode = (getattr(settings, "comfyui_mode", "offline") or "offline").lower()
    video_mode = (getattr(settings, "comfyui_video_mode", "offline") or "offline").lower()
    image_ready = comfy_mode != "offline"
    video_ready = video_mode != "offline"
    cfg = engine_config if isinstance(engine_config, dict) else {}
    routing_policy = str(
        cfg.get("routing_policy")
        or getattr(settings, "compute_routing_policy", "local_batch")
        or "local_batch"
    )
    return {
        "vlm_provider": settings.vlm_provider,
        "vlm_ready": vlm_ready,
        "comfyui_mode": comfy_mode,
        "video_mode": video_mode,
        "routing_policy": routing_policy,
        "image_ready": image_ready,
        "video_ready": video_ready,
        "preview_only": not image_ready,
    }


async def _gather_context(
    session: AsyncSession, context: dict[str, Any]
) -> dict[str, Any]:
    workspace_id = current_workspace_id()
    active_view = str(context.get("active_view") or "matrix")
    sku_id = str(context.get("sku_id") or "").strip() or None
    task_id = str(context.get("task_id") or "").strip() or None
    selected_node_id = str(context.get("selected_node_id") or "").strip() or None

    skus = list(
        (
            await session.execute(
                select(SkuProject)
                .where(SkuProject.workspace_id == workspace_id)
                .order_by(SkuProject.created_at.desc())
                .limit(20)
            )
        ).scalars()
    )
    active_sku = (
        next((item for item in skus if item.id == sku_id), None)
        if sku_id
        else (skus[0] if skus else None)
    )

    tasks: list[RenderTask] = []
    if active_sku:
        tasks = list(
            (
                await session.execute(
                    select(RenderTask)
                    .where(RenderTask.sku_id == active_sku.id)
                    .order_by(RenderTask.slot_index.asc())
                )
            ).scalars()
        )

    active_task = (
        next((item for item in tasks if item.id == task_id), None)
        if task_id
        else next((item for item in tasks if item.output_url and item.task_type != "video"), None)
    )

    brand: BrandPreset | None = None
    if active_sku and active_sku.brand_id:
        brand = (
            await session.execute(
                select(BrandPreset).where(
                    BrandPreset.id == active_sku.brand_id,
                    BrandPreset.workspace_id == workspace_id,
                )
            )
        ).scalar_one_or_none()

    document = load()
    sku_meta = (
        (document.get("sku_meta") or {}).get(active_sku.id, {})
        if active_sku
        else {}
    )

    selected_node: dict[str, Any] | None = None
    if active_sku and selected_node_id:
        canvas_nodes = (active_sku.canvas_json or {}).get("nodes") or []
        selected_node = next(
            (
                node
                for node in canvas_nodes
                if isinstance(node, dict) and node.get("id") == selected_node_id
            ),
            None,
        )

    completed_images = [
        t for t in tasks if t.task_type != "video" and t.status == "COMPLETED"
    ]
    failed_tasks = [t for t in tasks if t.status in {"FAILED", "TIMED_OUT"}]
    paused_videos = [
        t for t in tasks if t.task_type == "video" and t.status == "PAUSED_FOR_APPROVAL"
    ]
    preview_images = [
        t
        for t in completed_images
        if (t.image_check or {}).get("status") == "PREVIEW"
    ]

    task_payload = dict(active_task.prompt_payload or {}) if active_task else {}
    text_layers = task_payload.get("text_layers") or []
    design_elements = task_payload.get("design_elements") or []
    inferred_text_count = (
        len(text_layers)
        if isinstance(text_layers, list) and len(text_layers) > 0
        else sum(
            1
            for field in ("overlay_copy_title", "overlay_copy_sub")
            if str(task_payload.get(field) or "").strip()
        )
    )

    raw_sb = sku_meta.get("video_storyboard")
    raw_timeline = (
        raw_sb.get("timeline")
        if isinstance(raw_sb, dict) and isinstance(raw_sb.get("timeline"), dict)
        else None
    )
    sb_summary = (
        {
            "id": raw_sb.get("id"),
            "platform": raw_sb.get("platform"),
            "aspect_ratio": raw_sb.get("aspect_ratio"),
            "duration_sec": raw_sb.get("duration_sec"),
            "camera_body": raw_sb.get("camera_body"),
            "lens": raw_sb.get("lens"),
            "lighting_kelvin": raw_sb.get("lighting_kelvin"),
            "active_hook_id": raw_sb.get("active_hook_id"),
            "hook_count": len(raw_sb.get("hooks_ab") or []),
            "shot_count": len(raw_sb.get("shots") or []),
            "deduced_count": sum(
                1
                for s in (raw_sb.get("shots") or [])
                if isinstance(s, dict) and s.get("status") == "deduced"
            ),
            "reshoot_total": sum(
                int(s.get("reshoot_count") or 0)
                for s in (raw_sb.get("shots") or [])
                if isinstance(s, dict)
            ),
            "has_breakdown": isinstance(raw_sb.get("breakdown"), dict),
            "has_timeline": raw_timeline is not None,
            "mute_enforced": bool(raw_timeline.get("mute_enforced", False)) if raw_timeline else False,
            "original_audio_decibel": raw_timeline.get("original_audio_decibel") if raw_timeline else None,
        }
        if isinstance(raw_sb, dict)
        else None
    )

    raw_ledger = sku_meta.get("continuity_ledger")
    ledger_summary = (
        {
            "character_count": len(raw_ledger.get("characters") or []),
            "scene_twin_count": len(raw_ledger.get("scene_twins") or []),
            "anti_text_leak_enforced": bool(
                (raw_ledger.get("product_lock") or {}).get("anti_text_leak_enforced", True)
            ),
            "kelvin": (raw_ledger.get("look_dev") or {}).get("kelvin"),
        }
        if isinstance(raw_ledger, dict)
        else None
    )

    raw_audit = sku_meta.get("compliance_audit")
    audit_summary = (
        {
            "verdict": raw_audit.get("verdict"),
            "score": raw_audit.get("score"),
            "marketplace": raw_audit.get("marketplace"),
            "target_lang": raw_audit.get("target_lang"),
            "claim_counts": raw_audit.get("claim_counts") or {},
        }
        if isinstance(raw_audit, dict)
        else None
    )

    engine_config = document.get("engineConfig") if isinstance(document, dict) else {}

    return {
        "active_view": active_view,
        "view_label": VIEW_LABELS.get(active_view, active_view),
        "sku_count": len(skus),
        "runtime": _runtime_summary(engine_config),
        "sku": (
            {
                "id": active_sku.id,
                "sku_code": active_sku.sku_code,
                "product_name": active_sku.product_name,
                "selling_points": list(active_sku.selling_points or []),
                "status": active_sku.status,
                "target_lang": sku_meta.get("target_lang") or "zh",
                "marketplace_profile": sku_meta.get("marketplace_profile") or "general",
                "source_count": len(active_sku.source_images or []),
                "competitor_count": len(active_sku.competitor_images or []),
                "reference_rules": list(sku_meta.get("reference_rules") or []),
                "video_storyboard": sb_summary,
                "continuity_ledger": ledger_summary,
                "compliance_audit": audit_summary,
                "claim_counts": (audit_summary or {}).get("claim_counts") or None,
                "total_tasks": len(tasks),
                "completed_images": len(completed_images),
                "preview_images": len(preview_images),
                "failed_tasks": len(failed_tasks),
                "paused_videos": len(paused_videos),
                "node_count": len((active_sku.canvas_json or {}).get("nodes") or []),
            }
            if active_sku
            else None
        ),
        "brand": (
            {
                "name": brand.name,
                "lighting_style": brand.lighting_style,
                "accent": (brand.color_palette or {}).get("accent"),
            }
            if brand
            else None
        ),
        "task": (
            {
                "id": active_task.id,
                "title": task_payload.get("title") or active_task.task_type,
                "task_type": active_task.task_type,
                "aspect_ratio": task_payload.get("aspect_ratio") or "1:1",
                "safe_area": task_payload.get("safe_area") or "left",
                "overlay_copy_title": task_payload.get("overlay_copy_title") or "",
                "text_layer_count": inferred_text_count,
                "design_element_count": len(design_elements) if isinstance(design_elements, list) else 0,
            }
            if active_task
            else None
        ),
        "selected_node": (
            {
                "id": selected_node.get("id"),
                "type": selected_node.get("type"),
                "label": (selected_node.get("data") or {}).get("label") or selected_node.get("type"),
            }
            if selected_node
            else None
        ),
        "skill_id": str(context.get("skill_id") or "").strip() or None,
        "pinned_refs": [
            {
                "kind": str(ref.get("kind") or "ref")[:32],
                "label": str(ref.get("label") or "")[:80],
            }
            for ref in (context.get("pinned_refs") or [])[:6]
            if isinstance(ref, dict) and str(ref.get("label") or "").strip()
        ],
        "wizard_answers": (
            context.get("wizard_answers")
            if isinstance(context.get("wizard_answers"), dict)
            else None
        ),
    }


def _build_trace_and_placeholders(
    ctx: dict[str, Any],
    skill_id: str | None = None,
) -> tuple[list[dict[str, str]], list[str], dict[str, str] | None]:
    sku = ctx.get("sku")
    task = ctx.get("task")
    runtime = ctx.get("runtime") or {}
    pinned_refs = ctx.get("pinned_refs") or []
    ref_rules = (sku or {}).get("reference_rules") or []

    trace_steps: list[dict[str, str]] = [
        {
            "label": "实时工作台上下文读取完成",
            "detail": (
                f"当前位于「{ctx.get('view_label', '工作台')}」"
                + (f"，锁定批次 {sku['sku_code']}（{sku['product_name']}）" if sku else "，当前尚未选中 SKU")
            ),
            "status": "done",
        }
    ]
    skill_used: dict[str, str] | None = None
    if skill_id and skill_id in ALL_SKILL_CATALOG:
        meta = ALL_SKILL_CATALOG[skill_id]
        skill_used = {"id": skill_id, "label": meta["label"]}
        trace_steps.append(
            {
                "label": f"已加载专项技能：{meta['label']}",
                "detail": meta["summary"],
                "status": "done",
            }
        )
    if pinned_refs:
        trace_steps.append(
            {
                "label": f"已绑定 {len(pinned_refs)} 项点选/@引用对象",
                "detail": " · ".join(ref["label"] for ref in pinned_refs),
                "status": "done",
            }
        )
    if ref_rules:
        trace_steps.append(
            {
                "label": f"已校验参考板规则契约（{len(ref_rules)} 条）",
                "detail": "自动按「允许引用 / 严禁复制」边界约束生成与精修建议",
                "status": "done",
            }
        )
    sb_summary = (sku or {}).get("video_storyboard")
    if isinstance(sb_summary, dict):
        mute_note = (
            f"，原声已锁 {sb_summary.get('original_audio_decibel')}dB"
            if sb_summary.get("mute_enforced")
            else ""
        )
        trace_steps.append(
            {
                "label": (
                    f"已同步短视频分镜台（{sb_summary.get('platform', 'tiktok')} · "
                    f"{sb_summary.get('shot_count', 0)} 镜 / {sb_summary.get('hook_count', 0)} 组钩子）"
                ),
                "detail": (
                    f"锁定光学 {sb_summary.get('camera_body') or 'Arricam LT'} + "
                    f"{sb_summary.get('lens') or 'Cooke S4 50mm'} ({sb_summary.get('lighting_kelvin') or 5200}K)，"
                    f"已推演 {sb_summary.get('deduced_count', 0)} 镜、单镜重拍 {sb_summary.get('reshoot_total', 0)} 次"
                    f"{mute_note}"
                ),
                "status": "done",
            }
        )
    ledger_summary = (sku or {}).get("continuity_ledger")
    if isinstance(ledger_summary, dict):
        anti_leak = bool(ledger_summary.get("anti_text_leak_enforced", True))
        trace_steps.append(
            {
                "label": "已加载四维连续性资产锁（Continuity Ledger）",
                "detail": (
                    f"{ledger_summary.get('character_count', 0)} 角色 / "
                    f"{ledger_summary.get('scene_twin_count', 0)} 场景孪生 · "
                    f"防文字串染={'开启' if anti_leak else '已关闭（风险）'} · "
                    f"{ledger_summary.get('kelvin') or 5200}K"
                ),
                "status": "done" if anti_leak else "warn",
            }
        )
    audit_summary = (sku or {}).get("compliance_audit")
    if isinstance(audit_summary, dict):
        cc = audit_summary.get("claim_counts") or {}
        verdict = str(audit_summary.get("verdict") or "WARN")
        trace_steps.append(
            {
                "label": f"已读取上新合规红线审计（{verdict}）",
                "detail": (
                    f"渠道 {str(audit_summary.get('marketplace') or '').upper()} · "
                    f"Verified={cc.get('verified', 0)} / Pending={cc.get('pending', 0)} / Blocked={cc.get('blocked', 0)}"
                ),
                "status": "done" if verdict == "PASS" else "warn",
            }
        )
    routing_policy = runtime.get("routing_policy") or "local_batch"
    trace_steps.append(
        {
            "label": f"引擎与混合算力路由核查（{routing_policy}）",
            "detail": (
                f"当前路由策略={routing_policy}，本地离线预览模式（预览图仅用于排版验证，正式上架需接入真实生图通道）"
                if runtime.get("preview_only")
                else f"当前路由策略={routing_policy}，在线引擎已就绪（VLM={runtime.get('vlm_provider', 'online')} · Image={runtime.get('comfyui_mode', 'local')}）"
            ),
            "status": "warn" if runtime.get("preview_only") else "done",
        }
    )

    placeholders: list[str] = []
    if runtime.get("preview_only"):
        placeholders.append("当前成图为本地离线预览合成图，正式提交平台前请接入真实生图引擎或上传实拍成片。")
    if task and (task.get("design_element_count") or 0) > 0:
        placeholders.append("画布中的促销价签、折扣数字与活动文案为模板占位值，上线前请核对真实售价与促销期。")
    if sku and not (sku.get("selling_points") or []):
        placeholders.append(f"{sku['sku_code']} 尚未填写核心卖点列表，当前文案建议为通用推断，建议先补全真实材质与参数。")
    if sku and not ref_rules and ((sku.get("source_count") or 0) > 0 or (sku.get("competitor_count") or 0) > 0):
        placeholders.append("该 SKU 尚未在「调研素材 → 参考规则板」标注单图约束规则，建议补充“仅学布光/严禁抄竞品文案”契约。")
    if isinstance(sb_summary, dict):
        placeholders.append("分镜表中的预估点击率提升区间与口播脚本为投前规划估算值，正式投放前请结合真实素材测试校准。")
    elif skill_id in {"hook-ab-lab", "script-to-shot", "plot-deduction"}:
        placeholders.append("当前 SKU 尚未持久化短视频分镜表，建议先在短视频分镜台一键生成分镜与 3 组钩子后再做推演与重拍。")
    return trace_steps, placeholders, skill_used


def _build_local_advisor_response(
    message: str, ctx: dict[str, Any]
) -> dict[str, Any]:
    text = (message or "").strip()
    lowered = text.lower()
    view = ctx["active_view"]
    sku = ctx["sku"]
    task = ctx["task"]
    runtime = ctx["runtime"]
    node = ctx["selected_node"]
    skill_id = ctx.get("skill_id")
    wizard = ctx.get("wizard_answers")

    if not skill_id:
        for market_id in MARKETPLACE_SKILL_CATALOG:
            if lowered.startswith(f"/{market_id}"):
                skill_id = market_id
                break
    if not skill_id:
        if lowered.startswith("/cinema-lens") or any(k in lowered for k in ("电影机", "3d 布光", "3d布光", "色温", "光圈", "arricam", "cooke", "光学导演")):
            skill_id = "cinema-lens"
        elif lowered.startswith("/grid-storyboard") or any(k in lowered for k in ("九宫格", "四宫格", "宫格切分", "切分分镜", "contact sheet", "slice")):
            skill_id = "grid-storyboard"
        elif lowered.startswith("/hook-ab-lab") or any(k in lowered for k in ("3秒钩子", "三秒钩子", "钩子 a/b", "钩子a/b", "hook a/b", "完播钩子")):
            skill_id = "hook-ab-lab"
        elif lowered.startswith("/script-to-shot") or any(k in lowered for k in ("剧本转", "结构化分镜", "分镜表", "资产锁", "script-to-shot")):
            skill_id = "script-to-shot"
        elif lowered.startswith("/plot-deduction") or any(k in lowered for k in ("剧情推演", "单镜重拍", "桥接镜", "推演过渡", "reshoot")):
            skill_id = "plot-deduction"
        elif lowered.startswith("/ecommerce-strategy") or "视觉策略" in text or wizard:
            skill_id = "ecommerce-strategy"
        elif lowered.startswith("/visual-polish") or any(k in lowered for k in ("质感清洗", "发丝去背", "去背景", "塑料感", "变清晰", "4k")):
            skill_id = "visual-polish"
        elif lowered.startswith("/multi-size-safe-area") or any(k in lowered for k in ("安全区", "多尺寸", "小红书", "直播", "延展")):
            skill_id = "multi-size-safe-area"
        elif lowered.startswith("/video-commercial") or any(k in lowered for k in ("短视频", "tvc", "抽帧", "视频脚本", "种草视频")):
            skill_id = "video-commercial"
        elif lowered.startswith("/brand-vi-distill") or any(k in lowered for k in ("蒸馏", "沉淀技能", "封装技能", "封装成技能")):
            skill_id = "brand-vi-distill"
        elif lowered.startswith("/promo-badges"):
            skill_id = "promo-badges"
        elif lowered.startswith("/pricing-cfo"):
            skill_id = "pricing-cfo"

    trace_steps, placeholders, skill_used = _build_trace_and_placeholders(ctx, skill_id)
    handler_skill = (
        MARKETPLACE_SKILL_CATALOG[skill_id].get("handler_skill_id") or skill_id
        if skill_id and skill_id in MARKETPLACE_SKILL_CATALOG
        else skill_id
    )

    def _finalize(
        reply_text: str,
        rat: list[dict[str, Any]],
        acts: list[dict[str, Any]],
        fups: list[str],
        extra_placeholders: list[str] | None = None,
    ) -> dict[str, Any]:
        merged_placeholders = list(dict.fromkeys([*placeholders, *(extra_placeholders or [])]))
        return {
            "reply": reply_text,
            "rationale": rat,
            "actions": acts,
            "follow_ups": fups,
            "trace_steps": trace_steps,
            "placeholder_facts": merged_placeholders,
            "skill_used": skill_used,
            "mode": "local-advisor",
            "context_label": _context_label(ctx),
        }

    rationale: list[dict[str, Any]] = []
    actions: list[dict[str, Any]] = []
    follow_ups: list[str] = []

    # Always ground with engine & current SKU state
    if runtime["preview_only"]:
        rationale.append(
            {
                "title": "当前出图模式：本地离线预览",
                "detail": "尚未接入真实 ComfyUI / 云端图像模型，系统会自动产出高保真预览图以便先验证构图、排版和上架流程。",
                "metric": f"VLM={runtime['vlm_provider']} · Comfy={runtime['comfyui_mode']}",
                "tone": "warn",
            }
        )
    else:
        rationale.append(
            {
                "title": "AI 引擎在线就绪",
                "detail": f"大模型（{runtime['vlm_provider']}）与出图通道（{runtime['comfyui_mode']}）已接入。",
                "metric": "ONLINE",
                "tone": "good",
            }
        )

    if sku:
        rationale.append(
            {
                "title": f"当前聚焦批次：{sku['sku_code']}",
                "detail": (
                    f"「{sku['product_name']}」共 {sku['total_tasks']} 格任务："
                    f"图片完成 {sku['completed_images']} 格、失败 {sku['failed_tasks']} 格、待放行视频 {sku['paused_videos']} 条；"
                    f"目标语种 {sku['target_lang'].upper()}，规格 {sku['marketplace_profile']}。"
                ),
                "metric": f"{sku['completed_images']}/8 图",
                "tone": "warn" if sku["failed_tasks"] > 0 else "info",
            }
        )

    # TapNow Skill Intent F: Cinema Lens & 3D Spherical Lighting Director
    if handler_skill == "cinema-lens":
        product_name = (sku or {}).get("product_name") or "当前商品"
        sb = (sku or {}).get("video_storyboard") or {}
        brand_info = ctx.get("brand") or {}
        camera_body = sb.get("camera_body") or "Arricam LT"
        lens = sb.get("lens") or "Cooke S4 50mm"
        kelvin = sb.get("lighting_kelvin") or 5200
        reply = (
            f"已启用 TapNow「电影机光学与 3D 布光」四轮导演参数，为「{product_name}」推荐棚拍/广告级光学方案：\n"
            f"1. **四轮光学组合**：机身 `{camera_body}` + 镜头 `{lens}` + 光圈 `f/2.0`（主体锐利、背景柔和虚化）+ 色温 `{kelvin}K`；\n"
            "2. **3D 球面主辅布光**：主光设在 45° 前侧顶光（柔光箱塑形高光边），背侧 135° 加 1 档轮廓光分离商品与背景，避免直闪塑料感；\n"
            f"3. **品牌风格衔接**：{brand_info.get('lighting_style') or '保持全套 10 格与短视频分镜同一色温与景深，避免跨镜跳色'}；\n"
            "4. 你可在节点画布顶部打开「镜头与 3D 布光」将四轮参数直接注入当前选中节点的提示词。"
        )
        rationale.append(
            {
                "title": "四轮光学参数与布光一致性",
                "detail": f"锁定 {camera_body} + {lens} + {kelvin}K 色温，降低同批次多角度出图的光影漂移。",
                "metric": f"{kelvin}K · f/2.0",
                "tone": "good",
            }
        )
        actions.append(
            {
                "id": "cinema_goto_canvas",
                "label": "前往节点画布打开镜头与 3D 布光",
                "kind": "navigate",
                "payload": {"view": "canvas"},
            }
        )
        if sku:
            actions.append(
                {
                    "id": "cinema_open_storyboard",
                    "label": "同步光学参数到短视频分镜台",
                    "kind": "open_video_storyboard",
                    "payload": {"sku_id": sku["id"]},
                }
            )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "把当前光学配置应用到 15s 商业短视频分镜表",
                "如何把一张九宫格多景别合图确定性切分为 9 张单图？",
            ],
            extra_placeholders=[
                "光学四轮参数为提示词级导演约束，最终成片质感仍取决于真实生图/视频后端模型能力。"
            ],
        )

    # TapNow Skill Intent G: Multi-Grid Storyboard & Deterministic Grid Slicing
    if handler_skill == "grid-storyboard":
        product_name = (sku or {}).get("product_name") or "当前商品"
        reply = (
            f"已启用 TapNow「九宫格多景别与切分」工作流，用 1 张一致合图高效产出「{product_name}」多角度素材：\n"
            "1. **一图出九格锁定一致性**：先以统一种子、统一色温生成 `3×3` 或 `2×2` 多景别合图（远/中/近/微距/仰拍/45° 英雄角），确保材质与配色 100% 同步；\n"
            "2. **确定性像素切分（0 重绘损耗）**：点击下方「九宫格切分 3×3」，系统会调用后端 Pillow 切图引擎（`POST /api/media/slice-grid`）逐格裁剪并计算 SHA-256 哈希；\n"
            "3. **自动归档回写**：切片自动写入当前 SKU 的成品目录（`SkuArtifact`），可直接进入精修排版台加角标或作为视频首帧。"
        )
        rationale.append(
            {
                "title": "确定性切图，杜绝二次扩散漂移",
                "detail": "多宫格切片采用像素级无损 PNG 裁剪与 SHA-256 校验，不消耗额外生图算力。",
                "metric": "3×3 = 9 PNG",
                "tone": "good",
            }
        )
        actions.append(
            {
                "id": "action_slice_grid_3x3",
                "label": "一键执行九宫格切分 3×3",
                "kind": "slice_grid",
                "payload": {
                    "rows": 3,
                    "cols": 3,
                    "sku_id": sku["id"] if sku else None,
                    "save_to_folder": "output",
                },
            }
        )
        actions.append(
            {
                "id": "grid_goto_studio",
                "label": "前往精修排版台挑选源图切分",
                "kind": "navigate",
                "payload": {"view": "studio"},
            }
        )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "九宫格切分后的单图如何直接送入 3 秒钩子 A/B 实验？",
                "切分边缘有白边时如何设置 padding_px 裁剪边距？",
            ],
            extra_placeholders=[
                "若当前精修图并非九宫格合图，切分后每格仅截取原图局部区域，请先选中 2×2 或 3×3 合图再执行。"
            ],
        )

    # TapNow Skill Intent H: 3-Second Hook A/B Lab
    if handler_skill == "hook-ab-lab":
        product_name = (sku or {}).get("product_name") or "当前商品"
        sp_list = (sku or {}).get("selling_points") or ["核心材质升级", "高频痛点解决", "细节体验优势"]
        sb = (sku or {}).get("video_storyboard")
        reply = (
            f"已启用 TapNow「3秒钩子 A/B 实验室」，为「{product_name}」设计 3 组高对比 0–3s 开头变体，并锁定中段卖点复用以压低 60% 重拍成本：\n"
            f"• **钩子 A · 痛点反差**：前 3 秒强反差直击「{sp_list[0]}」，主攻冷启动高完播；\n"
            f"• **钩子 B · 微距质感**：极近扫光放大工艺与材质细节（{sp_list[1] if len(sp_list) > 1 else sp_list[0]}），主攻高客单停留；\n"
            f"• **钩子 C · 结果利益**：首帧直接兑现使用结果（{sp_list[2] if len(sp_list) > 2 else sp_list[0]}），主攻强转化点击；\n"
            "• **跨区本地化与安全区**：字幕与卖点条统一放精修/时间线安全区，底图零烤死文字，一套中段卖点可无缝复用至 TikTok / Reels / Ozon / 抖音。"
        )
        rationale.append(
            {
                "title": "3 组黄金开头 + 锁定中段卖点复用",
                "detail": (
                    f"当前 SKU 已有分镜表（{sb['hook_count']} 组钩子，激活 {sb['active_hook_id']}），可直接在分镜台切换 A/B/C 验证。"
                    if isinstance(sb, dict)
                    else "点击下方直接打开短视频分镜台，一键生成 3 组可切换钩子并持久化到当前 SKU。"
                ),
                "metric": "3 Hooks A/B",
                "tone": "good",
            }
        )
        actions.append(
            {
                "id": "open_sb_hook_ab",
                "label": "打开短视频分镜台 · 3秒钩子 A/B 实验室",
                "kind": "open_video_storyboard",
                "payload": {"sku_id": sku["id"] if sku else None, "tab": "hooks_ab"},
            }
        )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "帮我把当前 SKU 的卖点拆成 15s 结构化分镜表",
                "如何针对第 1 镜单独重拍而不改动后面已锁定的卖点镜？",
            ],
            extra_placeholders=[
                "A/B 钩子卡片中的首 3 秒完播/点击率提升区间为行业估算基准，需结合真实投放数据验证。"
            ],
        )

    # LibTV Skill Intent I: Script-to-Shot Structured Storyboard & Asset Locks
    if handler_skill == "script-to-shot":
        product_name = (sku or {}).get("product_name") or "当前商品"
        sb = (sku or {}).get("video_storyboard")
        ref_count = len((sku or {}).get("reference_rules") or [])
        reply = (
            f"已启用 LibTV「剧本转结构化分镜表」工作流，围绕「{product_name}」建立“脚本 → 分镜表 → 资产锁”闭环：\n"
            "1. **结构化分镜拆解**：按 `钩子(hook) → 卖点实证(proof) → 场景演示(demo) → 收口(cta)` 自动拆出 5–6 镜，每镜含景别、运镜、四轮光学参数、画面提示词、口播与字幕安全区；\n"
            f"2. **资产一致性锁定**：自动继承当前 SKU 的商品 DNA、品牌五色与参考规则板（已检测到 {ref_count} 条参考规则），确保全片商品外观不漂移；\n"
            "3. **随时可演进**：分镜表持久化在当前 SKU 元数据中，后续可随时对任意一镜发起「剧情推演」或「单镜重拍」。"
        )
        rationale.append(
            {
                "title": "剧本到可执行分镜表映射",
                "detail": (
                    f"已同步当前分镜：{sb['platform']} · {sb['duration_sec']}s · {sb['shot_count']} 镜。"
                    if isinstance(sb, dict)
                    else "当前尚未生成结构化分镜表，打开分镜台后可 1 键按 SKU 卖点生成完整分镜与资产锁。"
                ),
                "metric": f"{sb['shot_count']} 镜" if isinstance(sb, dict) else "待生成",
                "tone": "good" if isinstance(sb, dict) else "info",
            }
        )
        actions.append(
            {
                "id": "open_sb_script_to_shot",
                "label": "打开短视频分镜台生成结构化分镜",
                "kind": "open_video_storyboard",
                "payload": {"sku_id": sku["id"] if sku else None, "tab": "shots"},
            }
        )
        if sku:
            actions.append(
                {
                    "id": "script_open_continuity_ledger",
                    "label": "打开四维连续性资产锁（@Image1 防串染）",
                    "kind": "open_continuity_ledger",
                    "payload": {"sku_id": sku["id"]},
                }
            )
            actions.append(
                {
                    "id": "script_open_proposal_html",
                    "label": "导出 16:9 跨境上新导演提案 HTML",
                    "kind": "open_proposal_html",
                    "payload": {"sku_id": sku["id"]},
                }
            )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "帮我做剧情推演：在第 2 镜前后补一个过渡桥接镜",
                "对比 3 组 3 秒黄金开头钩子方案",
            ],
            extra_placeholders=[
                "自动拆解的口播文案与镜头时长为首版脚本草案，正式排片前请核对真实产品功能边界。"
            ],
        )

    # LibTV Skill Intent J: Plot Deduction & Non-Destructive Single-Shot Reshoot
    if handler_skill == "plot-deduction":
        product_name = (sku or {}).get("product_name") or "当前商品"
        sb = (sku or {}).get("video_storyboard")
        reply = (
            f"已启用 LibTV「剧情推演与单镜重拍」精准导演控制，解决「{product_name}」传统整片重绘的算力浪费：\n"
            "1. **前后剧情推演（Plot Deduction）**：在任意锚点镜头点击「向前推演」或「向后推演」，系统继承该镜机身/镜头/色温连续性插入 `bridge` 过渡镜并自动重排镜号；\n"
            "2. **非破坏性单镜重拍（Single-Shot Re-Shoot）**：仅针对不满意的单一 `shot_id` 填写导演修改意见与光学微调，其余已审核镜头 **100% 保持原样不动**；\n"
            "3. **重拍版本可追踪**：每次重拍自动递增 `reshoot_count` 并写入可复现的光学指令尾注，方便团队复盘。"
        )
        rationale.append(
            {
                "title": "非破坏性局部迭代保障",
                "detail": (
                    f"当前分镜共 {sb['shot_count']} 镜，其中推演桥接镜 {sb['deduced_count']} 镜、累计单镜重拍 {sb['reshoot_total']} 次。"
                    if isinstance(sb, dict)
                    else "先在短视频分镜台生成初版分镜，即可对任意单镜执行前后推演或单镜重拍。"
                ),
                "metric": (
                    f"推演 {sb['deduced_count']} / 重拍 {sb['reshoot_total']}"
                    if isinstance(sb, dict)
                    else "局部迭代"
                ),
                "tone": "good",
            }
        )
        actions.append(
            {
                "id": "open_sb_plot_deduction",
                "label": "打开短视频分镜台执行推演 / 单镜重拍",
                "kind": "open_video_storyboard",
                "payload": {"sku_id": sku["id"] if sku else None, "tab": "shots"},
            }
        )
        if sku:
            actions.append(
                {
                    "id": "plot_run_ripple_check",
                    "label": "一键运行跨镜与卖点 Ripple 联动校验",
                    "kind": "run_ripple_check",
                    "payload": {"sku_id": sku["id"]},
                }
            )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "如何为单镜重拍单独切换 85mm 微距镜头与 3200K 暖光？",
                "如何把九宫格合图切分后用作分镜首帧？",
            ],
            extra_placeholders=[
                "剧情推演与单镜重拍会即时更新结构化分镜提示词与连续性约束，实际视频成片需在视频渲染节点放行后产出。"
            ],
        )

    # Lovart Skill Intent A: E-Commerce Visual Strategy / 3-Step Clarification Wizard
    if handler_skill == "ecommerce-strategy" or wizard:
        channel = str((wizard or {}).get("channel") or (sku or {}).get("marketplace_profile") or "Ozon 俄区")
        visual_mode = str((wizard or {}).get("visual_mode") or "电商转化带可替换角标")
        delivery_mode = str((wizard or {}).get("delivery_mode") or "完整可编辑套图（底图零文字+独立矢量层）")
        sp_list = (sku or {}).get("selling_points") or ["核心材质与工艺细节", "真实使用场景代入", "核心参数对比优势"]
        mapped_slots = "\n".join(
            f"  - 视觉证明格 #{idx + 1}：围绕「{sp}」设计单焦点特写/场景，AI 底图严禁烤死文字与价格"
            for idx, sp in enumerate(sp_list[:4])
        )
        channel_rule = (
            "Amazon 首图强制纯白 `#FFFFFF` 无字无角标，A+ 禁止写限时折扣价；"
            if "amazon" in channel.lower()
            else "主图保留干净留白安全区，促销角标/价格卡统一放在精修台独立矢量层，大促换价无需重画底图；"
        )
        reply = (
            f"已按 Lovart「电商视觉策略师」方法论，为「{(sku or {}).get('product_name') or '当前商品'}」生成可执行策略：\n"
            f"• 渠道与模式：{channel} ｜ {visual_mode} ｜ {delivery_mode}\n"
            f"• 卖点 → 视觉证明映射：\n{mapped_slots}\n"
            f"• 渠道与风格隔离红线：{channel_rule}棚拍/生活场景图严格零文字，真实 UGC 绝不混入棚拍打光。\n"
            f"• 建议先锁 1 张主图 Hero 审核通过，再一键批量延展其余 9 格分镜。"
        )
        rationale.append(
            {
                "title": "卖点前置转视觉策略",
                "detail": f"已将 {len(sp_list)} 条卖点拆解为独立视觉证明格，避免重复构图与信息堆砌。",
                "metric": f"{channel[:12]}",
                "tone": "good",
            }
        )
        if sku:
            actions.append(
                {
                    "id": "strategy_compliance_audit",
                    "label": f"执行 {sku['sku_code']} 上新合规红线审计",
                    "kind": "run_compliance_audit",
                    "payload": {"sku_id": sku["id"]},
                }
            )
            actions.append(
                {
                    "id": "strategy_plan_sku",
                    "label": f"按策略规划 {sku['sku_code']} 10 格分镜",
                    "kind": "plan_sku",
                    "payload": {"sku_id": sku["id"], "auto_enqueue": True},
                }
            )
        actions.append(
            {
                "id": "strategy_goto_studio",
                "label": "进入精修台配置角标与留白",
                "kind": "navigate",
                "payload": {"view": "studio"},
            }
        )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "帮我给当前主图加上 Ozon 俄语热卖角标和卢布价格卡",
                "帮我把当前品牌基因与视觉规范沉淀为团队 AI 技能",
            ],
            extra_placeholders=[
                "策略映射中的各格卖点文案与活动促销词需结合实际商品质检报告/详情页参数核实后再上线。"
            ],
        )

    # Lovart Skill Intent B: Direct Visual Polish (17-Tool Atomic Sequence)
    if handler_skill == "visual-polish":
        reply = (
            "遵循 Lovart「直接操作优先，拒绝整图盲重绘」原则，建议按以下确定性精修顺序处理瑕疵：\n"
            "1. **改字 / 去原图残字**：在精修台选中文字后点「采色遮盖原字」或「AI 抹字」，再用独立矢量文字重新排版（绝不靠整图重绘改中文字）；\n"
            "2. **去杂与质感清洗**：切到「擦除重绘」或「底图调色」微调对比度与暗部层次，锁定商品几何轮廓不形变；\n"
            "3. **无损装饰叠加**：所有促销角标、价格卡、指引线保持独立图层，随时可替换；\n"
            "4. **高清输出**：确认无误后点击右下角「导出 2x PNG」获取高清晰成图。"
        )
        actions.append(
            {
                "id": "polish_direct_clean_texture",
                "label": "一键执行 2D 质感清洗（确定性直修）",
                "kind": "direct_polish",
                "payload": {
                    "operation": "clean_texture",
                    "sku_id": sku["id"] if sku else None,
                    "task_id": task["id"] if task else None,
                    "replace_task_output": True,
                },
            }
        )
        actions.append(
            {
                "id": "polish_goto_studio",
                "label": "前往精修台执行直操微调",
                "kind": "navigate",
                "payload": {"view": "studio"},
            }
        )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "底图自带的文字怎么快速遮盖或擦除替换？",
                "帮我检查当前主图的留白与对比度",
            ],
        )

    # Lovart Skill Intent C: Multi-Size Safe Area Extension
    if handler_skill == "multi-size-safe-area":
        reply = (
            "多平台尺寸延展建议遵循「先锁 1 张主视觉 Hero → 再按渠道安全区重组」：\n"
            "• **Ozon 俄区主图**：`3:4` 竖图，商品主体占比 55%–65%，俄语核心卖点置入安全留白区；\n"
            "• **Amazon 主图 & A+**：主图纯白 `#FFFFFF` 无字无角标，A+ 横幅 `1464×600` 仅放常青功能卖点；\n"
            "• **小红书 / 社媒套图**：`3:4`（`1242×1660`），避开底部 15% 标题遮挡区与右侧互动图标区，逐页变换构图保持连续叙事；\n"
            "• **直播贴片素材**：中心保留 ≥60% 透明通透区，不遮挡主播与实物展示。"
        )
        actions.append(
            {
                "id": "safearea_studio",
                "label": "前往精修台切换安全区预览",
                "kind": "navigate",
                "payload": {"view": "studio"},
            }
        )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "帮我加一套 Ozon 俄语热卖角标和卢布价格卡",
                "进入产品文件夹查看多渠道交付包规格",
            ],
        )

    # Lovart Skill Intent D: Commercial Video & Same-Source Frame Fallback
    if handler_skill == "video-commercial":
        reply = (
            "商业短视频建议按 Lovart「单主题分镜 + 不变主体 DNA + 同源抽帧降级 + 原声 -60dB 静音保护」执行：\n"
            "1. **先锁静帧再动**：先在批量矩阵确认达标场景图并勾选为视频首帧，再放行视频生成，避免纯文生视频导致商品变形；\n"
            "2. **15s 四拍节奏 & 四轨时间线**：0–3s 视觉钩子 → 3–8s 核心演示 → 8–12s 场景代入 → 12–15s 品牌收口，并在时间线锁定原声 `≤ -60dB` 防止多语种配音串音；\n"
            "3. **同源抽帧降级与导演提案**：静图封面直接从成片主视频抽帧，并可一键导出 16:9 跨境上新导演提案 HTML 用于团队审片。"
        )
        actions.append(
            {
                "id": "video_goto_matrix",
                "label": "前往批量矩阵勾选视频首帧",
                "kind": "navigate",
                "payload": {"view": "matrix"},
            }
        )
        if sku:
            actions.append(
                {
                    "id": "video_open_proposal_html",
                    "label": "导出 16:9 导演提案 HTML",
                    "kind": "open_proposal_html",
                    "payload": {"sku_id": sku["id"]},
                }
            )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "如何审批放行当前 SKU 的待审视频？",
                "如何为当前商品制定 10 格电商视觉策略？",
            ],
        )

    # Lovart Skill Intent E: Brand Style Skill Distiller
    if handler_skill == "brand-vi-distill":
        brand_name = (ctx.get("brand") or {}).get("name") or "当前品牌"
        reply = (
            f"可以把「{brand_name}」的五色色板、字体搭配、布光镜头与当前 SKU 的参考规则板一键蒸馏沉淀为团队共享 AI 技能（Lovart Skill Distiller 闭环）：\n"
            "• 沉淀后将持久化保存到「设置 → 技能与插件」，团队后续新建 SKU 时自动沿用相同视觉 DNA；\n"
            "• 你也可以直接点击下方按钮立即把当前品牌风格写入团队技能库。"
        )
        actions.append(
            {
                "id": "distill_now",
                "label": f"一键蒸馏「{brand_name}」为团队 AI 技能",
                "kind": "distill_brand_skill",
                "payload": {},
            }
        )
        actions.append(
            {
                "id": "goto_brands",
                "label": "前往品牌基因库微调参数",
                "kind": "navigate",
                "payload": {"view": "brands"},
            }
        )
        return _finalize(
            reply,
            rationale,
            actions,
            [
                "蒸馏后的团队技能在哪里管理和优化？",
                "如何给参考图配置「允许引用 / 严禁复制」规则板？",
            ],
        )

    # Intent 1: Engine / configuration / offline troubleshooting
    if any(
        k in lowered
        for k in ("引擎", "模型", "离线", "预览", "配置", "comfy", "api", "key", "连不上", "报错")
    ):
        reply = (
            "你现在看到的是本地离线预览通道，如果要切换为真实 AI 策划与高清出图，只需要两步：\n"
            "1. 在项目根目录 `.env` 中填入真实大模型密钥（如 `VLM_PROVIDER=deepseek` + `DEEPSEEK_API_KEY`，或接入本机 Ollama `VLM_PROVIDER=local`）；\n"
            "2. 接入出图引擎（本地 ComfyUI 设 `COMFYUI_MODE=local`，Linux Docker 容器地址填 `http://host.docker.internal:8188`）；\n"
            "3. 重启服务后，点下方按钮直接进入「引擎与模型」点击「测试大模型连通」即可实时校验。"
        )
        actions.append(
            {
                "id": "goto_engine",
                "label": "前往引擎与模型诊断",
                "kind": "open_engine_settings",
                "payload": {},
            }
        )
        follow_ups = [
            "如何用 Linux Docker 连接宿主机 Ollama / ComfyUI？",
            "本地离线模式下哪些功能可以直接交付使用？",
        ]
        return _finalize(reply, rationale, actions, follow_ups)

    # Intent 2: Studio visual layout, text editing, badges, price tags, Lovart-style polish
    if view == "studio" or any(
        k in lowered
        for k in ("精修", "排版", "角标", "价签", "价格", "贴纸", "装饰", "文字", "标题", "指引线", "ozon", "俄语")
    ):
        el_count = task["design_element_count"] if task else 0
        txt_count = task["text_layer_count"] if task else 0
        product_name = sku["product_name"] if sku else "主推商品"
        top_point = (
            sku["selling_points"][0]
            if sku and sku["selling_points"]
            else "旗舰升级 · 极速体验"
        )
        is_ru = (
            "俄语" in text
            or "ozon" in lowered
            or (sku and sku.get("target_lang") == "ru")
        )

        if task:
            rationale.append(
                {
                    "title": f"当前精修画布：{task['title']}",
                    "detail": (
                        f"比例 {task['aspect_ratio']}，留白区 {task['safe_area'].upper()}，"
                        f"当前含 {txt_count} 个文字层、{el_count} 个装饰元素。"
                        + (
                            "画面缺少促销锚点和底部衬底，建议补充角标与衬底条提升首图点击率。"
                            if el_count == 0
                            else "已有装饰图层，可双击任意文字或角标就地微调。"
                        )
                    ),
                    "metric": f"{txt_count}字 / {el_count}饰",
                    "tone": "warn" if el_count == 0 else "good",
                }
            )

        if is_ru:
            reply = (
                f"针对「{product_name}」的 Ozon / 俄语高转化首图建议：\n"
                "1. **左上角视觉锚点**：添加蓝底 `ХИТ ПРОДАЖ` 热卖角标，贴合 Ozon 买家心智；\n"
                "2. **右下角价格卡**：放一张 `Ozon 卢布促销卡`（带划线原价），强对比拉升点击率；\n"
                "3. **卖点指引线**：从核心部件拉出 1–2 条指引线标注卖点，所有文字和元素在画布上**双击即可直接修改**。"
            )
            actions.extend(
                [
                    {
                        "id": "add_ru_badge",
                        "label": "一键添加 Ozon ХИТ 角标",
                        "kind": "studio_add_element",
                        "payload": {"preset_id": "badge_ru_hit"},
                    },
                    {
                        "id": "add_ru_price",
                        "label": "一键添加卢布价格卡",
                        "kind": "studio_add_element",
                        "payload": {"preset_id": "price_rub"},
                    },
                    {
                        "id": "add_callout",
                        "label": "添加核心卖点指引线",
                        "kind": "studio_add_element",
                        "payload": {"preset_id": "callout_right", "text": top_point[:18]},
                    },
                ]
            )
        else:
            reply = (
                f"针对「{product_name}」的电商高点击主图精修建议：\n"
                f"1. **增强可读性**：先铺一条「底部暗色渐变衬底」，让白色主标题在任何商品背景上都清晰锐利；\n"
                f"2. **核心卖点可视化**：用一条卖点指引线突出「{top_point}」，右上/左上加「爆款热销」或「大促价签」；\n"
                "3. **修改底图原字**：如果底图自带文字，选中文字层点右侧「采样底色遮盖原字」或「AI 抹字」，在画布上**双击任意文字/角标**即可直接改写。"
            )
            actions.extend(
                [
                    {
                        "id": "apply_hero_kit",
                        "label": "一键套用高转化首图装饰套装",
                        "kind": "studio_apply_preset",
                        "payload": {},
                    },
                    {
                        "id": "add_price_cny",
                        "label": "添加大促价格标签卡",
                        "kind": "studio_add_element",
                        "payload": {"preset_id": "price_cny"},
                    },
                    {
                        "id": "update_headline",
                        "label": f"写入高点击主标题：{top_point[:12]}",
                        "kind": "studio_update_title",
                        "payload": {"text": f"{product_name[:12]} · {top_point[:10]}"},
                    },
                ]
            )

        if view != "studio":
            actions.append(
                {
                    "id": "goto_studio",
                    "label": "打开精修排版台",
                    "kind": "navigate",
                    "payload": {"view": "studio"},
                }
            )

        follow_ups = [
            "帮我加一套 Ozon 俄语角标和卢布价签",
            "底图自带的文字怎么快速擦除并替换？",
            "导出 2x PNG 前需要注意哪些平台规范？",
        ]
        return _finalize(reply, rationale, actions, follow_ups)

    # Intent 3: Node Canvas workflow explanation & node optimization
    if view in {"canvas", "workflow"} or any(
        k in lowered for k in ("节点", "工作流", "画布", "连线", "prompt", "提示词", "分镜")
    ):
        if node:
            rationale.append(
                {
                    "title": f"当前选中节点：{node['label']}",
                    "detail": f"节点类型 `{node['type']}`，你可以直接在节点下方悬浮卡片内就地改参数，点顶部「高级」查看 ComfyUI JSON 与变量绑定。",
                    "metric": str(node["type"]),
                    "tone": "good",
                }
            )
        reply = (
            f"当前画布包含 {sku['node_count'] if sku else 0} 个节点。"
            + (
                f"你正在查看「{node['label']}」节点：建议直接在节点下方内联卡片修改提示词、比例或留白区后点「保存并生成」，"
                if node
                else "推荐工作流操作顺序：先确认「货源输入」与「品牌基因」节点，再点击「VLM 分镜规划」生成 10 格分镜，"
            )
            + "确认画面达标后再点击「精修」直接加角标/改文字导出。"
        )
        if sku:
            actions.append(
                {
                    "id": "plan_only",
                    "label": f"为 {sku['sku_code']} 重新规划 10 格分镜",
                    "kind": "plan_sku",
                    "payload": {"sku_id": sku["id"], "auto_enqueue": False},
                }
            )
            actions.append(
                {
                    "id": "edit_sku_from_canvas",
                    "label": "编辑当前 SKU 商品与卖点",
                    "kind": "open_edit_sku",
                    "payload": {"sku_id": sku["id"]},
                }
            )
        if view not in {"canvas", "workflow"}:
            actions.append(
                {
                    "id": "goto_canvas",
                    "label": "前往工作流画布",
                    "kind": "navigate",
                    "payload": {"view": "workflow"},
                }
            )
        follow_ups = [
            "节点上方和下方的操作有什么分工？",
            "帮我检查当前 SKU 还缺哪些场景图或细节图",
        ]
        return _finalize(reply, rationale, actions, follow_ups)

    # Intent 4: Commerce & Ops Intel decision support
    if handler_skill == "pricing-cfo" or view in {"commerce", "intel", "smart-ops"} or any(
        k in lowered for k in ("毛利", "利润", "定价", "补货", "上架", "经营", "ozon", "库存", "roi")
    ):
        reply = (
            "经营测算与上架决策建议：\n"
            "1. **先算贡献毛利再投产**：在「利润测算」输入售价、采购价、头程/尾程运费与平台佣金，建议目标贡献毛利率 ≥ 25% 再放量制作精修套图；\n"
            "2. **为什么经营概览会提示“暂不生成经营结论”**：这是因为系统严守「无真实店铺快照不编造结论」原则，未绑定店铺网关时不会伪造虚假 GMV；\n"
            "3. **离线立即可用**：贡献毛利测算、库存覆盖与补货测算、上架预检与定价草稿均可直接本地测算使用。"
        )
        actions.append(
            {
                "id": "goto_commerce",
                "label": "前往经营测算",
                "kind": "navigate",
                "payload": {"view": "commerce"},
            }
        )
        if sku:
            actions.append(
                {
                    "id": "goto_studio_from_commerce",
                    "label": f"去精修 {sku['sku_code']} 主图提升转化",
                    "kind": "navigate",
                    "payload": {"view": "studio"},
                }
            )
        follow_ups = [
            "Ozon 3:4 商品图上架有哪些必须通过的检查项？",
            "毛利率偏低时应该调价还是优化素材转化率？",
        ]
        return _finalize(reply, rationale, actions, follow_ups)

    # Default / Matrix overview & next-step advisor
    if not sku:
        reply = (
            "当前工作区还没有 SKU 批次。最快上手流程只需 3 步：\n"
            "1. 点击下方「新建 SKU 批次」上传 1 张货源实拍图并选一个目标平台配方（Ozon / Amazon / TikTok）；\n"
            "2. 系统自动拆出 10 格分镜（1 主图 + 4 场景 + 3 细节 + 2 视频）；\n"
            "3. 双击任意成品图进入「精修排版台」，加促销角标、价格卡、卖点指引线后一键导出 2x PNG。"
        )
        actions.append(
            {
                "id": "open_new_sku",
                "label": "立即新建第一个 SKU 批次",
                "kind": "open_new_sku",
                "payload": {},
            }
        )
    else:
        next_step = (
            f"当前「{sku['sku_code']}」已有 {sku['completed_images']} 张图片完成，建议直接进入精修排版台添加角标/卖点指引线并导出 2x 成片。"
            if sku["completed_images"] > 0
            else f"当前「{sku['sku_code']}」尚未生成图片，建议先运行 VLM 10 格分镜规划并开始渲染。"
        )
        reply = (
            f"已为你盘点当前工作台（共 {ctx['sku_count']} 个 SKU 批次，当前聚焦「{sku['product_name']}」）：\n"
            f"· **下一步建议**：{next_step}\n"
            "· **批量管理提示**：在批量矩阵中，每行标题右侧都可以直接点铅笔「编辑」修改编号/卖点/底图，或点垃圾桶「删除」清理测试批次，也可以勾选多行后批量删除或统一换品牌。"
        )
        if sku["completed_images"] > 0:
            actions.append(
                {
                    "id": "goto_studio_next",
                    "label": "进入精修排版台加角标/改字",
                    "kind": "navigate",
                    "payload": {"view": "studio"},
                }
            )
        else:
            actions.append(
                {
                    "id": "plan_now",
                    "label": f"一键规划 {sku['sku_code']} 10 格分镜",
                    "kind": "plan_sku",
                    "payload": {"sku_id": sku["id"], "auto_enqueue": True},
                }
            )
        actions.append(
            {
                "id": "edit_current_sku",
                "label": f"编辑 {sku['sku_code']} 信息与卖点",
                "kind": "open_edit_sku",
                "payload": {"sku_id": sku["id"]},
            }
        )
        if runtime["preview_only"]:
            actions.append(
                {
                    "id": "open_engine_cfg",
                    "label": "查看真实 AI 引擎接入指引",
                    "kind": "open_engine_settings",
                    "payload": {},
                }
            )

    follow_ups = [
        "帮我点评当前主图并推荐要加什么促销角标",
        "当前为什么是离线预览模式？怎么接真实模型？",
        "怎么用节点画布定制自己的出图工作流？",
    ]
    return _finalize(reply, rationale, actions, follow_ups)


def _context_label(ctx: dict[str, Any]) -> str:
    parts = [ctx["view_label"]]
    if ctx["sku"]:
        parts.append(ctx["sku"]["sku_code"])
    if ctx["active_view"] == "studio" and ctx["task"]:
        parts.append(
            f"{ctx['task']['title']} ({ctx['task']['text_layer_count']}字/{ctx['task']['design_element_count']}饰)"
        )
    elif ctx["active_view"] in {"canvas", "workflow"} and ctx["selected_node"]:
        parts.append(f"节点: {ctx['selected_node']['label']}")
    return " · ".join(parts)


def _sanitize_rationale(raw: Any, fallback: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return fallback
    cleaned: list[dict[str, Any]] = []
    for item in raw[:4]:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()[:60]
        detail = str(item.get("detail") or "").strip()[:240]
        if not title or not detail:
            continue
        tone = item.get("tone") if item.get("tone") in {"info", "warn", "good"} else "info"
        entry: dict[str, Any] = {"title": title, "detail": detail, "tone": tone}
        if item.get("metric"):
            entry["metric"] = str(item["metric"])[:32]
        cleaned.append(entry)
    return cleaned or fallback


def _sanitize_actions(raw: Any, fallback: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return fallback
    cleaned: list[dict[str, Any]] = []
    for idx, item in enumerate(raw[:4]):
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "")
        label = str(item.get("label") or "").strip()[:48]
        if kind not in _ALLOWED_ACTION_KINDS or not label:
            continue
        payload = item.get("payload") if isinstance(item.get("payload"), dict) else {}
        cleaned.append(
            {
                "id": str(item.get("id") or f"act_{idx}"),
                "label": label,
                "kind": kind,
                "payload": payload,
            }
        )
    return cleaned or fallback


async def run_copilot_chat(
    session: AsyncSession, body: dict[str, Any]
) -> dict[str, Any]:
    message = str(body.get("message") or "").strip()
    if not message:
        message = "分析当前工作台状态并告诉我下一步该做什么"
    history = body.get("history") if isinstance(body.get("history"), list) else []
    context_input = body.get("context") if isinstance(body.get("context"), dict) else {}
    if body.get("skill_id") and not context_input.get("skill_id"):
        context_input = {**context_input, "skill_id": body.get("skill_id")}
    if isinstance(body.get("pinned_refs"), list) and not context_input.get("pinned_refs"):
        context_input = {**context_input, "pinned_refs": body.get("pinned_refs")}
    if isinstance(body.get("wizard_answers"), dict) and not context_input.get("wizard_answers"):
        context_input = {**context_input, "wizard_answers": body.get("wizard_answers")}

    ctx = await _gather_context(session, context_input)
    local_result = _build_local_advisor_response(message, ctx)

    if not provider_ready():
        return local_result

    system_prompt = (
        "你是 EcomFlow Studio（跨境电商视觉生产与经营工作台）的全局 AI 副驾驶。\n"
        "请严格基于提供的实时工作台 JSON 上下文（含参考规则板 reference_rules、当前激活的 Lovart 专项技能 skill_id 与点选引用 pinned_refs）回答用户问题。\n"
        "绝不编造不存在的数据或指标；对演示/占位文案与未核实参数，务必在 placeholder_facts 中坦诚列出「上线前需替换项」。\n"
        "返回严格 JSON："
        '{"reply": "简洁清晰的中文回复", '
        '"rationale": [{"title": "依据标题", "detail": "基于上下文的数据事实与判断理由", "metric": "可选简短指标", "tone": "info|warn|good"}], '
        '"actions": [{"id": "唯一ID", "label": "按钮文案", "kind": "navigate|open_new_sku|open_edit_sku|open_engine_settings|open_listing_modal|open_video_storyboard|open_continuity_ledger|run_compliance_audit|run_ripple_check|open_proposal_html|export_proposal_html|direct_polish|slice_grid|distill_brand_skill|studio_add_element|studio_add_text|studio_update_title|studio_apply_preset|plan_sku", "payload": {}}], '
        '"placeholder_facts": ["可选：上线前需核实或替换的占位文案/参数"], '
        '"follow_ups": ["后续追问1", "后续追问2"]}'
    )
    trimmed_history = [
        {"role": str(m.get("role")), "content": str(m.get("content") or "")[:400]}
        for m in history[-6:]
        if isinstance(m, dict) and m.get("role") in {"user", "assistant"}
    ]
    user_payload = json.dumps(
        {
            "workspace_context": ctx,
            "recent_history": trimmed_history,
            "user_message": message[:1000],
        },
        ensure_ascii=False,
    )
    llm_data = await complete_json(system_prompt, user_payload)
    if not llm_data or not str(llm_data.get("reply") or "").strip():
        return local_result

    follow_ups = (
        [str(item)[:60] for item in llm_data.get("follow_ups", []) if str(item).strip()][:3]
        if isinstance(llm_data.get("follow_ups"), list)
        else local_result["follow_ups"]
    )
    raw_placeholders = llm_data.get("placeholder_facts")
    llm_placeholders = (
        [str(item)[:180] for item in raw_placeholders if str(item).strip()][:5]
        if isinstance(raw_placeholders, list)
        else []
    )
    return {
        "reply": str(llm_data["reply"]).strip()[:2000],
        "rationale": _sanitize_rationale(llm_data.get("rationale"), local_result["rationale"]),
        "actions": _sanitize_actions(llm_data.get("actions"), local_result["actions"]),
        "follow_ups": follow_ups or local_result["follow_ups"],
        "trace_steps": local_result.get("trace_steps") or [],
        "placeholder_facts": list(dict.fromkeys([*(local_result.get("placeholder_facts") or []), *llm_placeholders])),
        "skill_used": local_result.get("skill_used"),
        "mode": "live-llm",
        "context_label": _context_label(ctx),
    }
