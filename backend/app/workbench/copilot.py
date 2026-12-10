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
    "studio_add_element",
    "studio_add_text",
    "studio_update_title",
    "studio_apply_preset",
    "plan_sku",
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
    }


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
        return {
            "reply": reply,
            "rationale": rationale,
            "actions": actions,
            "follow_ups": follow_ups,
            "mode": "local-advisor",
            "context_label": _context_label(ctx),
        }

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
        return {
            "reply": reply,
            "rationale": rationale,
            "actions": actions,
            "follow_ups": follow_ups,
            "mode": "local-advisor",
            "context_label": _context_label(ctx),
        }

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
        return {
            "reply": reply,
            "rationale": rationale,
            "actions": actions,
            "follow_ups": follow_ups,
            "mode": "local-advisor",
            "context_label": _context_label(ctx),
        }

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
        return {
            "reply": reply,
            "rationale": rationale,
            "actions": actions,
            "follow_ups": follow_ups,
            "mode": "local-advisor",
            "context_label": _context_label(ctx),
        }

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
    return {
        "reply": reply,
        "rationale": rationale,
        "actions": actions,
        "follow_ups": follow_ups,
        "mode": "local-advisor",
        "context_label": _context_label(ctx),
    }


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

    ctx = await _gather_context(session, context_input)
    local_result = _build_local_advisor_response(message, ctx)

    if not provider_ready():
        return local_result

    system_prompt = (
        "你是 EcomFlow Studio（跨境电商视觉生产与经营工作台）的全局 AI 副驾驶。\n"
        "请严格基于提供的实时工作台 JSON 上下文回答用户问题，给出清晰可执行的建议、结构化决策依据（rationale）以及可一键执行的 actions。\n"
        "绝不编造不存在的数据或指标；如果处于本地预览模式要明确提示。\n"
        "返回严格 JSON："
        '{"reply": "简洁清晰的中文回复", '
        '"rationale": [{"title": "依据标题", "detail": "基于上下文的数据事实与判断理由", "metric": "可选简短指标", "tone": "info|warn|good"}], '
        '"actions": [{"id": "唯一ID", "label": "按钮文案", "kind": "navigate|open_new_sku|open_edit_sku|open_engine_settings|studio_add_element|studio_add_text|studio_update_title|studio_apply_preset|plan_sku", "payload": {}}], '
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
    return {
        "reply": str(llm_data["reply"]).strip()[:2000],
        "rationale": _sanitize_rationale(llm_data.get("rationale"), local_result["rationale"]),
        "actions": _sanitize_actions(llm_data.get("actions"), local_result["actions"]),
        "follow_ups": follow_ups or local_result["follow_ups"],
        "mode": "live-llm",
        "context_label": _context_label(ctx),
    }
