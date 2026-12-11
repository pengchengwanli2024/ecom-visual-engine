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
from app.workbench.workspaces import current_workspace_id

VIEW_LABELS: dict[str, str] = {
    "matrix": "批量矩阵",
    "canvas": "节点画布",
    "studio": "精修排版台",
    "brands": "品牌基因库",
    "assets": "调研素材库",
    "commerce": "经营测算",
    "intel": "运营智能",
    "settings": "系统设置",
}

_ALLOWED_ACTION_KINDS = {
    "navigate",
    "open_new_sku",
    "open_edit_sku",
    "open_engine_settings",
    "open_listing_modal",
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
    },
    "promo-badges": {
        "label": "电商促销组件",
        "summary": "可替换角标、价签卡与卖点指引线（不烤死在底图）",
    },
    "visual-polish": {
        "label": "AI 质感清洗与直操精修",
        "summary": "直操优先：采色遮盖/抹字→调色清洗→2x 导出，拒绝盲重绘",
    },
    "multi-size-safe-area": {
        "label": "多平台安全区延展",
        "summary": "先锁主视觉再扩 Ozon / Amazon / 小红书 / 直播透明区",
    },
    "video-commercial": {
        "label": "商业短视频与同源抽帧",
        "summary": "15s 统一主题分镜 + 产品 DNA 锁定 + 同源静帧降级",
    },
    "brand-vi-distill": {
        "label": "品牌风格技能蒸馏",
        "summary": "把品牌基因、字体留白与参考规则板封装为可复用 AI 技能",
    },
    "pricing-cfo": {
        "label": "定价与毛利诊断",
        "summary": "贡献毛利、盈亏广告上限与平台扣点优化",
    },
}


def _runtime_summary() -> dict[str, Any]:
    settings = get_settings()
    vlm_ready = provider_ready()
    comfy_mode = (settings.comfyui_mode or "offline").lower()
    image_ready = comfy_mode != "offline"
    video_ready = (settings.comfyui_video_mode or "offline").lower() != "offline"
    return {
        "vlm_provider": settings.vlm_provider,
        "vlm_ready": vlm_ready,
        "comfyui_mode": comfy_mode,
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

    return {
        "active_view": active_view,
        "view_label": VIEW_LABELS.get(active_view, active_view),
        "sku_count": len(skus),
        "runtime": _runtime_summary(),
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
    if skill_id and skill_id in LOVART_SKILL_CATALOG:
        meta = LOVART_SKILL_CATALOG[skill_id]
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
    trace_steps.append(
        {
            "label": "引擎与交付合规核查",
            "detail": (
                "当前为本地离线预览模式（预览图仅用于排版验证，正式上架需接入真实生图通道）"
                if runtime.get("preview_only")
                else f"在线引擎已就绪（{runtime.get('vlm_provider', 'online')}）"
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
        if lowered.startswith("/ecommerce-strategy") or "视觉策略" in text or wizard:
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

    # Lovart Skill Intent A: E-Commerce Visual Strategy / 3-Step Clarification Wizard
    if skill_id == "ecommerce-strategy" or wizard:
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
    if skill_id == "visual-polish":
        reply = (
            "遵循 Lovart「直接操作优先，拒绝整图盲重绘」原则，建议按以下确定性精修顺序处理瑕疵：\n"
            "1. **改字 / 去原图残字**：在精修台选中文字后点「采色遮盖原字」或「AI 抹字」，再用独立矢量文字重新排版（绝不靠整图重绘改中文字）；\n"
            "2. **去杂与质感清洗**：切到「擦除重绘」或「底图调色」微调对比度与暗部层次，锁定商品几何轮廓不形变；\n"
            "3. **无损装饰叠加**：所有促销角标、价格卡、指引线保持独立图层，随时可替换；\n"
            "4. **高清输出**：确认无误后点击右下角「导出 2x PNG」获取高清晰成图。"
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
    if skill_id == "multi-size-safe-area":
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
    if skill_id == "video-commercial":
        reply = (
            "商业短视频建议按 Lovart「单主题分镜 + 不变主体 DNA + 同源抽帧降级」执行：\n"
            "1. **先锁静帧再动**：先在批量矩阵确认达标场景图并勾选为视频首帧，再放行视频生成，避免纯文生视频导致商品变形；\n"
            "2. **15s 四拍节奏**：0–3s 视觉钩子（材质微距）→ 3–8s 核心动作演示 → 8–12s 场景代入 → 12–15s 品牌标版与行动指引；\n"
            "3. **同源抽帧降级**：落地页/详情页需静图封面时，直接从成片主视频抽帧，确保光影色温 100% 无跳变。"
        )
        actions.append(
            {
                "id": "video_goto_matrix",
                "label": "前往批量矩阵勾选视频首帧",
                "kind": "navigate",
                "payload": {"view": "matrix"},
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
    if skill_id == "brand-vi-distill":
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
    if view == "canvas" or any(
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
        if view != "canvas":
            actions.append(
                {
                    "id": "goto_canvas",
                    "label": "前往节点画布",
                    "kind": "navigate",
                    "payload": {"view": "canvas"},
                }
            )
        follow_ups = [
            "节点上方和下方的操作有什么分工？",
            "帮我检查当前 SKU 还缺哪些场景图或细节图",
        ]
        return _finalize(reply, rationale, actions, follow_ups)

    # Intent 4: Commerce & Ops Intel decision support
    if view in {"commerce", "intel"} or any(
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
    elif ctx["active_view"] == "canvas" and ctx["selected_node"]:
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
        '"actions": [{"id": "唯一ID", "label": "按钮文案", "kind": "navigate|open_new_sku|open_edit_sku|open_engine_settings|open_listing_modal|distill_brand_skill|studio_add_element|studio_add_text|studio_update_title|studio_apply_preset|plan_sku", "payload": {}}], '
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
