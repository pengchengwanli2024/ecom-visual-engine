"""纯数据变换：画布升级、模板映射、本地策划与安全 URL 判断。"""

from __future__ import annotations

import ipaddress
import json
import re
import socket
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote, urlparse

import httpx

from app.services.ozon_product_image import profile_to_meta

_HEX_COLOR = re.compile(r"^#[0-9A-Fa-f]{6}$")

WORKFLOW_KEY = {
    "main": "wf_relight_main",
    "scene": "wf_scene_style",
    "detail": "wf_macro_detail",
    "video": "wf_i2v_video",
}

_PORT_PAIR = {
    "image": ("image-out", "image-in"),
    "brand": ("brand-out", "brand-in"),
    "plan": ("plan-out", "plan-in"),
    "video": ("render-out", "plan-in"),
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def upgrade_canvas(raw: dict | None, sku_id: str) -> dict:
    """把旧的四类拓扑端口转换成工作室画布节点。已经是新格式时原样保留 data。"""
    raw = raw or {}
    nodes_in = raw.get("nodes") if isinstance(raw.get("nodes"), list) else []
    edges_in = raw.get("edges") if isinstance(raw.get("edges"), list) else []
    nodes: list[dict] = []
    for node in nodes_in:
        if not isinstance(node, dict) or not node.get("id"):
            continue
        data = dict(node.get("data") or {})
        data.setdefault("skuId", sku_id)
        if node.get("type") == "renderNode" and node.get("ref_id") and "taskId" not in data:
            data["taskId"] = node["ref_id"]
        if node.get("type") in {"sourceNode", "brandNode", "plannerNode"} and node.get("ref_id"):
            data.setdefault("refId", node["ref_id"])
        nodes.append(
            {
                "id": node["id"],
                "type": node.get("type") or "customNode",
                "position": node.get("position") or {"x": 0, "y": 0},
                "data": data,
            }
        )
    edges: list[dict] = []
    for edge in edges_in:
        if not isinstance(edge, dict) or not edge.get("id"):
            continue
        source_handle = edge.get("sourceHandle")
        target_handle = edge.get("targetHandle")
        if source_handle in _PORT_PAIR:
            source_handle, target_handle = _PORT_PAIR[source_handle]
        edges.append(
            {
                "id": edge["id"],
                "source": edge.get("source"),
                "target": edge.get("target"),
                "sourceHandle": source_handle,
                "targetHandle": target_handle,
                "type": edge.get("type") or "smoothstep",
                "animated": bool(edge.get("animated")),
                "label": edge.get("label"),
                "strokeColor": edge.get("strokeColor"),
            }
        )
    return {"nodes": nodes, "edges": edges}


def studio_canvas(sku_id: str, tasks: list[dict], *, translate: bool = False, export: bool = False) -> dict:
    source_id = f"{sku_id}_source"
    brand_id = f"{sku_id}_brand"
    planner_id = f"{sku_id}_planner"
    nodes = [
        {"id": source_id, "type": "sourceNode", "position": {"x": 40, "y": 110}, "data": {"skuId": sku_id, "label": "货源图"}},
        {"id": brand_id, "type": "brandNode", "position": {"x": 40, "y": 430}, "data": {"skuId": sku_id, "label": "品牌基因"}},
        {"id": planner_id, "type": "plannerNode", "position": {"x": 420, "y": 240}, "data": {"skuId": sku_id, "label": "视觉策划"}},
    ]
    edges = [
        {
            "id": f"{sku_id}_e_src",
            "source": source_id,
            "target": planner_id,
            "sourceHandle": "image-out",
            "targetHandle": "image-in",
            "type": "smoothstep",
        },
        {
            "id": f"{sku_id}_e_brand",
            "source": brand_id,
            "target": planner_id,
            "sourceHandle": "brand-out",
            "targetHandle": "brand-in",
            "type": "smoothstep",
        },
    ]
    upstream = planner_id
    upstream_handle = "plan-out"
    if translate:
        translate_id = f"{sku_id}_translate"
        nodes.append(
            {
                "id": translate_id,
                "type": "translateNode",
                "position": {"x": 680, "y": 240},
                "data": {"skuId": sku_id, "label": "多语本地化"},
            }
        )
        edges.append(
            {
                "id": f"{sku_id}_e_tr",
                "source": planner_id,
                "target": translate_id,
                "sourceHandle": "plan-out",
                "targetHandle": "translate-in",
                "type": "smoothstep",
            }
        )
    for index, task in enumerate(tasks):
        col = 0 if index < 5 else 1
        row = index % 5
        node_id = task["node_id"]
        nodes.append(
            {
                "id": node_id,
                "type": "renderNode",
                "position": {"x": 900 + col * 310, "y": 40 + row * 290},
                "data": {"skuId": sku_id, "taskId": task["id"], "label": task.get("title") or "生成"},
            }
        )
        edges.append(
            {
                "id": f"{sku_id}_e_{node_id}",
                "source": upstream,
                "target": node_id,
                "sourceHandle": upstream_handle,
                "targetHandle": "plan-in",
                "type": "smoothstep",
                "animated": task.get("status") in {"RENDERING", "QA_CHECK"},
            }
        )
    if export and tasks:
        export_id = f"{sku_id}_export"
        nodes.append(
            {
                "id": export_id,
                "type": "exportNode",
                "position": {"x": 1680, "y": 240},
                "data": {"skuId": sku_id, "label": "发布同步", "exportProvider": "shopify"},
            }
        )
        edges.append(
            {
                "id": f"{sku_id}_e_export",
                "source": tasks[-1]["node_id"],
                "target": export_id,
                "sourceHandle": "render-out",
                "targetHandle": "export-in",
                "type": "smoothstep",
            }
        )
    return {"nodes": nodes, "edges": edges}


def layout_to_studio(row) -> dict:
    schema = dict(row.konva_schema or {})
    box = dict(row.safe_area_box or {})
    if "titleFontSize" in schema and {"x", "y", "w", "h"} <= set(box):
        return {
            "id": row.id,
            "name": row.name,
            "description": schema.get("description") or "",
            "locale_code": schema.get("locale_code") or "all",
            "is_builtin": True,
            "safe_area": box.get("side") or schema.get("safe_area") or "left",
            "safe_area_box": {"x": box.get("x", 24), "y": box.get("y", 36), "w": box["w"], "h": box["h"]},
            "konva_schema": schema,
            "updated_at": now_iso(),
        }
    title = schema.get("title") if isinstance(schema.get("title"), dict) else {}
    sub = schema.get("subtitle") if isinstance(schema.get("subtitle"), dict) else {}
    side = box.get("side") or (schema.get("safe_area") or {}).get("side") or "left"
    width = box.get("width") or box.get("w") or 256
    height = box.get("height") or box.get("h") or 568
    return {
        "id": row.id,
        "name": row.name,
        "description": "由现有排版模板升级",
        "locale_code": "all",
        "is_builtin": True,
        "safe_area": side if side in {"left", "right", "top", "bottom", "none"} else "left",
        "safe_area_box": {
            "x": box.get("x", 24),
            "y": box.get("y", 36),
            "w": width,
            "h": height,
        },
        "konva_schema": {
            "titleFontSize": title.get("fontSize", 32),
            "subFontSize": sub.get("fontSize", 16),
            "titleColor": "#F8FAFC",
            "subColor": "#D1D5DB",
            "badgeBg": "#E5A93C",
            "accentColor": "#E5A93C",
            "align": title.get("align", "left"),
            "fontFamily": '"Plus Jakarta Sans", "PingFang SC", sans-serif',
            "showBrandChip": True,
            "overlayScrim": "dark_left" if side == "left" else "dark_right" if side == "right" else "dark_bottom" if side == "bottom" else "none",
            "logoSlot": {"enabled": True, "x": 28, "y": 28, "width": 72, "opacity": 0.92},
        },
        "updated_at": now_iso(),
    }


def default_locales() -> list[dict]:
    stamp = now_iso()
    rows = [
        ("en", "英语", "English", "US / UK · Amazon & DTC", "ltr", "left", "left", "direct_conversion", "tpl_left_hero", 1.0, 28, 64),
        ("zh", "中文", "简体中文", "CN · 天猫 / 京东 / 独立品牌", "ltr", "left", "left", "luxury_minimal", "tpl_left_hero", 1.0, 14, 30),
        ("ja", "日语", "日本語", "JP · Amazon Japan / 楽天 / DTC", "ltr", "left", "left", "luxury_minimal", "tpl_left_hero", 0.94, 24, 52),
        ("fr", "法语", "Français", "FR / EU · 法式轻奢", "ltr", "left", "left", "luxury_minimal", "tpl_fr_editorial", 0.94, 30, 68),
        ("de", "德语", "Deutsch", "DE / DACH · 精密工程", "ltr", "left", "left", "tech_precision", "tpl_de_precision", 0.88, 26, 60),
        ("ar", "阿拉伯语", "العربية", "MENA / GCC", "rtl", "right", "right", "luxury_minimal", "tpl_ar_rtl_luxury", 0.96, 26, 58),
        ("ru", "俄语", "Русский", "RU / CIS · Ozon", "ltr", "bottom", "left", "direct_conversion", "tpl_ru_ozon_strip", 0.86, 28, 62),
    ]
    notes = {
        "en": "核心卖点放在左侧留白，标题短、参数清楚，留白不少于三成。",
        "zh": "主标题控制在 6–12 字，副标题用间隔号串两个差异点。",
        "ja": "使用自然商业日语，标题短而克制，材质、尺寸和使用场景清晰分隔。",
        "fr": "杂志式留白，注意重音符号和阴阳性，避免硬广口吻。",
        "de": "名词首字母大写，复合词偏长，字号略收，强调公差和质保。",
        "ar": "从右向左阅读，文案和徽标靠右，主体放在左侧。",
        "ru": "西里尔文更长，用底部或左侧高对比信息条承接参数。",
    }
    return [
        {
            "code": code,
            "nameZh": name_zh,
            "nativeName": native,
            "region": region,
            "direction": direction,
            "preferredSafeArea": safe,
            "preferredAlign": align,
            "recommendedStyle": style,
            "defaultTemplateId": template_id,
            "fontFamily": '"Plus Jakarta Sans", "PingFang SC", sans-serif',
            "fontScale": scale,
            "maxTitleChars": title_max,
            "maxSubChars": sub_max,
            "layoutHabitTitle": notes[code],
            "layoutHabitSummary": notes[code],
            "visualPreference": "干净棚拍或生活场景，留白区不放文字和贴纸。",
            "culturalNotes": notes[code],
            "promptRule": notes[code],
            "updated_at": stamp,
        }
        for code, name_zh, native, region, direction, safe, align, style, template_id, scale, title_max, sub_max in rows
    ]


def _task(task_type: str, title: str, prompt: str, safe: str, headline: str, sub: str, camera: str | None = None) -> dict:
    return {
        "task_type": task_type,
        "title": title,
        "positive_prompt": prompt,
        "camera_movement": camera,
        "safe_area": safe,
        "overlay_copy_title": headline,
        "overlay_copy_sub": sub,
    }


def blueprint_spec(blueprint_id: str) -> dict | None:
    clean = "Commercial product photo, sharp material fidelity, empty safe area, no letters, no watermark"
    specs = {
        "bp_amazon_fast": {
            "workflow_name": "Amazon 高点击精简出图流",
            "summary": "1 张主图、2 张场景、1 张微距细节。",
            "target_lang": "en",
            "copy_style": "direct_conversion",
            "include_source": True,
            "include_brand": True,
            "include_planner": True,
            "include_translate": False,
            "include_export": False,
            "tasks": [
                _task("main", "主图 · 影棚重打光", f"Hero product on stone plinth, 5200K rim light, left negative space, {clean}", "left", "Precision Engineered", "Built for everyday use"),
                _task("scene", "场景 1 · 使用空间", f"Lifestyle placement on warm wood, morning window light, right safe zone, {clean}", "right", "Daily Ritual", "Fits the room you already love"),
                _task("scene", "场景 2 · 桌面生态", f"Three-quarter architectural tabletop, muted stone and linen, top safe band, {clean}", "top", "Compact Form", "Studio and travel ready"),
                _task("detail", "细节 · 材质微距", f"Macro of machined texture and edge highlight, lower clean band, {clean}", "bottom", "Micro Craft", "Visible material, no decoration"),
            ],
        },
        "bp_tiktok_video": {
            "workflow_name": "TikTok 9:16 短视频流",
            "summary": "两张竖屏首帧，接两条运镜视频。",
            "target_lang": "en",
            "copy_style": "social_trendy",
            "include_translate": False,
            "include_export": False,
            "tasks": [
                _task("main", "首帧 1 · 戏剧光", f"Vertical hero, subject low center, top safe band, {clean}", "top", "Meet the upgrade", "One look, then the motion"),
                _task("scene", "首帧 2 · 生活定格", f"Vertical lifestyle freeze, top safe band, {clean}", "top", "Made for the day", "Light, texture, and use"),
                _task("video", "视频 1 · 慢速环绕", f"Slow orbit around the product, stable geometry, {clean}", "none", "Studio orbit", "Five calm seconds", "slow 360 orbit"),
                _task("video", "视频 2 · 微距推进", f"Slow push into material detail, {clean}", "none", "Feel the craft", "Macro push-in", "slow macro push in"),
            ],
        },
        "bp_me_arabic_rtl": {
            "workflow_name": "中东阿语 RTL 全案",
            "summary": "右文左图，覆盖主图、场景、细节和一条视频。",
            "target_lang": "ar",
            "copy_style": "luxury_minimal",
            "include_translate": True,
            "include_export": True,
            "tasks": [
                _task("main", "阿语主图", f"Luxury product on warm stone, subject on the left, right safe area, {clean}", "right", "تصميم دقيق", "خامة واضحة"),
                _task("scene", "阿语场景", f"Quiet living space, subject left, right safe area, {clean}", "right", "أناقة يومية", "مساحة هادئة"),
                _task("detail", "阿语细节", f"Macro metal or ceramic detail, bottom safe band, {clean}", "bottom", "حرفية", "تفاصيل المادة"),
                _task("video", "阿语视频", f"Slow lateral move, stable product, {clean}", "none", "عرض هادئ", "حركة قصيرة", "slow lateral move"),
            ],
        },
        "bp_full_publish": {
            "workflow_name": "全链路出图与同步",
            "summary": "主图、场景、细节、视频，并带本地化与发布节点。",
            "target_lang": "de",
            "copy_style": "tech_precision",
            "include_translate": True,
            "include_export": True,
            "tasks": [
                _task("main", "主图 · 精密棚拍", f"Precision studio hero, left safe area, {clean}", "left", "Präzise Form", "Klare Materialangabe"),
                _task("scene", "场景 · 工作室", f"Minimal studio interior, right safe area, {clean}", "right", "Ruhige Szene", "Alltag ohne Beiwerk"),
                _task("detail", "细节 · 结构", f"Macro of the key joint or texture, bottom safe band, {clean}", "bottom", "Im Detail", "Struktur bleibt lesbar"),
                _task("video", "视频 · 质感展示", f"Slow push and hold, {clean}", "none", "In Bewegung", "Kurze Präsentation", "slow push in"),
            ],
        },
    }
    spec = specs.get(blueprint_id)
    if not spec:
        return None
    spec.setdefault("include_source", True)
    spec.setdefault("include_brand", True)
    spec.setdefault("include_planner", True)
    return spec


def standard_matrix_spec(product_name: str) -> dict:
    name = product_name or "产品"
    clean = f"{name}, sharp geometry, empty safe area, no letters, no watermark"
    return {
        "workflow_name": f"{name} 标准十格",
        "summary": "1 主图 + 4 场景 + 3 细节 + 2 视频。",
        "include_translate": True,
        "include_export": False,
        "tasks": [
            _task("main", "高点击主图", f"Hero packshot of {clean}", "left", name, "核心卖点"),
            _task("scene", "场景 1", f"Desk scene with {clean}", "right", "日常场景", "放进真实使用环境"),
            _task("scene", "场景 2", f"Morning home scene with {clean}", "left", "居家光线", "自然窗光"),
            _task("scene", "场景 3", f"Portable scene with {clean}", "right", "随行", "轻便出门"),
            _task("scene", "场景 4", f"Gift display with {clean}", "top", "陈列", "礼盒与桌面"),
            _task("detail", "细节 1", f"Macro texture of {clean}", "bottom", "材质", "近看仍然清楚"),
            _task("detail", "细节 2", f"Seam and edge of {clean}", "bottom", "工艺", "接缝与倒角"),
            _task("detail", "细节 3", f"Core structure of {clean}", "left", "结构", "关键部件"),
            _task("video", "视频 1", f"Slow dolly of {clean}", "none", "推近", "主场景", "slow dolly in"),
            _task("video", "视频 2", f"Slow orbit of {clean}", "none", "环绕", "光影", "slow orbit"),
        ],
    }


def spec_from_prompt(prompt: str, product_name: str) -> dict | None:
    """按用户原话选择已经写好的蓝图。不调用外部模型，也不编造店铺。"""
    text = prompt.strip()
    if not text:
        return None
    lowered = text.lower()
    if any(word in text for word in ("阿语", "阿拉伯", "中东")) or "rtl" in lowered:
        chosen = blueprint_spec("bp_me_arabic_rtl")
    elif any(word in lowered for word in ("tiktok", "9:16")) or "短视频" in text:
        chosen = blueprint_spec("bp_tiktok_video")
    elif any(word in text for word in ("德语", "德文", "全链路", "发布", "同步")):
        chosen = blueprint_spec("bp_full_publish")
    elif "十格" in text or "标准矩阵" in text:
        chosen = standard_matrix_spec(product_name)
    elif "视频" in text:
        chosen = blueprint_spec("bp_tiktok_video")
    else:
        chosen = blueprint_spec("bp_amazon_fast")
    return chosen


def assert_public_http_url(url: str) -> str:
    """只允许公网 http(s)。拒绝本机、内网、链路本地和云元数据地址。"""
    parsed = urlparse(url.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("只接受 http 或 https 链接")
    if parsed.username or parsed.password:
        raise ValueError("链接里不能带账号密码")
    host = parsed.hostname.lower().rstrip(".")
    if host in {"localhost", "0.0.0.0"} or host.endswith(".local") or host.endswith(".internal"):
        raise ValueError("不能访问本机或内网地址")
    try:
        literal = ipaddress.ip_address(host)
        addresses = [literal]
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, None)
        except OSError as exc:
            raise ValueError("无法解析这个域名") from exc
        addresses = []
        for info in infos:
            try:
                addresses.append(ipaddress.ip_address(info[4][0]))
            except ValueError:
                continue
        proxy_network = ipaddress.ip_network("198.18.0.0/15")
        if (
            addresses
            and all(literal in proxy_network for literal in addresses)
        ):
            try:
                response = httpx.get(
                    "https://cloudflare-dns.com/dns-query",
                    params={"name": host, "type": "A"},
                    headers={"accept": "application/dns-json"},
                    timeout=4.0,
                )
                response.raise_for_status()
                resolved = [
                    ipaddress.ip_address(item["data"])
                    for item in response.json().get("Answer", [])
                    if item.get("type") == 1
                ]
                if resolved:
                    addresses = resolved
            except Exception:
                pass
    if not addresses:
        raise ValueError("无法解析这个域名")
    for ip in addresses:
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            raise ValueError("不能访问内网或保留地址")
    return url.strip()


def agent_reply(message: str, tasks: list[dict]) -> dict:
    text = message.strip()
    actions: list[dict] = []
    image_ids = [task["id"] for task in tasks if task["task_type"] != "video"]
    if any(word in text for word in ("视频", "开拍", "运镜")):
        actions.append({"type": "trigger_videos", "summary": "放行待审批的视频节点"})
    if any(word in text for word in ("翻译", "本地化", "英语", "德语", "阿语", "俄语")):
        lang = "en"
        for code, word in (("zh", "中文"), ("de", "德"), ("ar", "阿"), ("ru", "俄"), ("fr", "法")):
            if word in text:
                lang = code
        actions.append({"type": "localize_sku", "target_lang": lang, "copy_style": "luxury_minimal", "summary": f"按 {lang} 更新留白文案"})
    if any(word in text for word in ("重跑", "入队", "生成", "渲染")) and image_ids:
        actions.append({"type": "enqueue_tasks", "task_ids": image_ids[:4], "summary": "把未完成的图片节点重新入队"})
    if "左" in text and image_ids:
        actions.append({"type": "update_task_prompt", "task_ids": image_ids[:1], "safe_area": "left", "summary": "主图留白改到左侧"})
    if "工作流" in text or "十格" in text:
        actions.append({"type": "build_workflow", "workflow_prompt": text, "workflow_mode": "replace", "summary": "按这句话重排工作流"})
    if not actions:
        reply = "我先不改画布。可以说「重跑图片」「放行视频」「改成英语」或「按十格重排工作流」。"
    else:
        reply = "可以按下面的动作改当前 SKU。确认后我会调用现有渲染队列，不会另起一套出图引擎。"
    return {"reply": reply, "actions": actions}


def architect_turn(messages: list[dict], product_name: str) -> dict:
    last = ""
    for message in reversed(messages):
        if message.get("role") == "user":
            last = str(message.get("content") or "")
            break
    if len(last) < 8:
        return {
            "stage": "clarifying",
            "assistant_message": "先确认两件事，我再铺节点：画面要偏点击转化还是偏品牌杂志感？视频要不要进这版？",
            "checklist": [
                {"dimension": "目标", "status": "unclear", "detail": "还没说明转化还是品牌感"},
                {"dimension": "视频", "status": "unclear", "detail": "还没说明要不要图生视频"},
            ],
            "questions": [
                {
                    "id": "goal",
                    "question": "这版更偏哪一种？",
                    "why_it_matters": "决定主图留白和文案语气。",
                    "options": ["高点击主图", "杂志感品牌", "短视频优先"],
                }
            ],
            "capability_gaps": [],
            "proposed_spec": None,
            "ready_to_build": False,
        }
    spec = spec_from_prompt(last, product_name) or standard_matrix_spec(product_name)
    return {
        "stage": "ready",
        "assistant_message": f"按「{last[:80]}」整理了一版可落地的节点。确认后会写入这个 SKU 的画布和任务表。",
        "checklist": [
            {"dimension": "出图", "status": "confirmed", "detail": spec["summary"]},
            {"dimension": "留白", "status": "confirmed", "detail": "图片节点都预留了安全区，字不进底图。"},
        ],
        "questions": [],
        "capability_gaps": [],
        "proposed_spec": spec,
        "ready_to_build": True,
    }


def checkup(tasks: list[dict]) -> dict:
    issues = []
    for task in tasks:
        if task["status"] == "FAILED":
            issues.append(
                {
                    "id": f"fail-{task['id']}",
                    "severity": "high",
                    "task_id": task["id"],
                    "category": "qa",
                    "issue": f"{task['title']} 渲染失败",
                    "suggestion": "重跑这一格，或先改提示词再入队。",
                    "auto_fix": {"enqueue": True},
                }
            )
        elif task["task_type"] == "video" and task["status"] == "PAUSED_FOR_APPROVAL":
            issues.append(
                {
                    "id": f"video-{task['id']}",
                    "severity": "medium",
                    "task_id": task["id"],
                    "category": "video",
                    "issue": f"{task['title']} 还在人工审批",
                    "suggestion": "确认首帧后再放行视频。",
                    "auto_fix": None,
                }
            )
        elif not (task.get("prompt_payload") or {}).get("overlay_copy_title"):
            issues.append(
                {
                    "id": f"copy-{task['id']}",
                    "severity": "low",
                    "task_id": task["id"],
                    "category": "copy",
                    "issue": f"{task['title']} 还没有留白标题",
                    "suggestion": "补上标题后再进精修台。",
                    "auto_fix": None,
                }
            )
    score = max(0, 100 - len(issues) * 8)
    summary = "这一版可以往下做。" if not issues else f"发现 {len(issues)} 个需要处理的点。"
    return {"score": score, "summary": summary, "issues": issues}


def format_stamp(value: Any) -> str:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value or now_iso())


def normalize_hex_color(value: Any, fallback: str) -> str:
    text = str(value or "").strip()
    return text.upper() if _HEX_COLOR.match(text) else fallback


def normalize_brand_palette(body: dict) -> dict[str, str]:
    raw = body.get("color_palette") if isinstance(body.get("color_palette"), dict) else {}
    return {
        "primary": normalize_hex_color(raw.get("primary"), "#16181D"),
        "accent": normalize_hex_color(raw.get("accent"), "#E5A93C"),
        "bg": normalize_hex_color(raw.get("bg"), "#EAE4DC"),
        "secondary": normalize_hex_color(raw.get("secondary"), "#2B2F3A"),
        "text": normalize_hex_color(raw.get("text"), "#F3F4F6"),
    }


def brand_meta_from_body(body: dict) -> dict:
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


def task_to_studio(task: Any) -> dict:
    from app.services.media_review import effective_media_review, video_media_submitter
    from app.services.video_evidence import public_video_approval
    from app.services.video_spec import public_video_plan

    payload = dict(task.prompt_payload or {})
    video_check = getattr(task, "video_check", None)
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
        "qa_score": None if task.task_type == "video" else task.qa_score,
        "qa_feedback": task.qa_feedback,
        "output_url": task.output_url,
        "source_frame_task_id": task.source_frame_task_id,
        "video_approval": public_video_approval(getattr(task, "video_approval", None)),
        "video_plan": public_video_plan(getattr(task, "queued_inputs_json", None)) if task.task_type == "video" else None,
        "video_check": video_check,
        "image_check": getattr(task, "image_check", None),
        "media_review": effective_media_review(getattr(task, "media_review", None), video_media_submitter(video_check)),
        "timeout_seconds": int(task.timeout_seconds or 600),
        "queue_generation": int(task.queue_generation or 0),
        "cancel_requested_at": (
            format_stamp(task.cancel_requested_at) if task.cancel_requested_at else None
        ),
        "started_at": format_stamp(task.started_at) if task.started_at else None,
        "heartbeat_at": format_stamp(task.heartbeat_at) if task.heartbeat_at else None,
        "finished_at": format_stamp(task.finished_at) if task.finished_at else None,
        "updated_at": format_stamp(task.updated_at),
    }


def sku_to_studio(sku: Any, meta: dict, tasks: list[dict] | None = None) -> dict:
    from app.workbench.workflow_inputs import sku_inputs, task_definition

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
    published_inputs = getattr(sku, "published_workflow_json", None)
    result = {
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
        "reference_rules": meta.get("reference_rules") or [],
        "video_storyboard": meta.get("video_storyboard"),
        "continuity_ledger": meta.get("continuity_ledger"),
        "compliance_audit": meta.get("compliance_audit"),
        "competitor_layout_analysis": sku.competitor_analysis or "",
        "product_material_features": meta.get("product_material_features") or "",
        "canvas_json": draft_canvas,
        "canvas_revision": int(sku.canvas_revision or 0),
        "workflow_version": int(sku.canvas_version or 0),
        "workflow_has_published_inputs": bool(published_inputs),
        "workflow_published_at": format_stamp(sku.canvas_published_at)
        if sku.canvas_published_at
        else None,
        "workflow_has_unpublished_changes": has_unpublished_changes,
        "status": sku.status,
        "created_at": format_stamp(sku.created_at),
    }
    if published_inputs:
        frozen = {task["id"]: task for task in published_inputs["tasks"]}
        if sku_inputs(result) != published_inputs["sku"] or any(
            task["id"] in frozen and task_definition(task) != frozen[task["id"]]
            for task in (tasks or [])
        ):
            result["workflow_has_unpublished_changes"] = True
    return result


def brand_to_studio(brand: Any, meta: dict) -> dict:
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
            "primary": normalize_hex_color(palette.get("primary"), "#16181D"),
            "accent": normalize_hex_color(palette.get("accent"), "#E5A93C"),
            "bg": normalize_hex_color(palette.get("bg"), "#EAE4DC"),
            "secondary": normalize_hex_color(palette.get("secondary"), "#2B2F3A"),
            "text": normalize_hex_color(palette.get("text"), "#F3F4F6"),
        },
        "lighting_style": brand.lighting_style or "",
        "camera_lens": brand.camera_lens or "",
        "material_keywords": meta.get("material_keywords") or [],
        "visual_guidelines": meta.get("visual_guidelines") or "",
        "negative_prompts": brand.negative_prompts or "",
        "moodboard_urls": list(brand.moodboard_urls or []),
        "updated_at": meta.get("updated_at") or format_stamp(brand.created_at),
    }
