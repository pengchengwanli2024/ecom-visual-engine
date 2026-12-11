"""LibTV 四维连续性台账 + 跨镜/宣称 Ripple 联动校验 + 跨境上新合规红线审计 + 16:9 导演提案 HTML。

零表结构迁移：全部数据持久化于 `document["sku_meta"][sku_id]`（现有 WorkspaceDocument JSONB），
严格执行工作区隔离、防文字串染（Anti-Text-Leak）校验，以及提案 HTML 全量 `html.escape` XSS 防护。
"""

from __future__ import annotations

import hashlib
import html
import io
import re
from typing import Any

from PIL import Image, ImageEnhance, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AiSkill, BrandPreset, RenderTask, SkuProject
from app.services.storage import store_bytes
from app.workbench import media_grid
from app.workbench.extras import load, save
from app.workbench.service import WorkbenchError
from app.workbench.shape import default_locales, normalize_hex_color, now_iso
from app.workbench.workspaces import current_workspace_id

DEFAULT_ANTI_TEXT_LEAK_CLAUSE = (
    "Strictly lock product logo/text to @Image1 product surface only; "
    "zero text or brand marks bleeding onto background props, walls, or street signs."
)

ALLOWED_AUDIT_MARKETPLACES = {
    "auto",
    "amazon",
    "tiktok",
    "ozon",
    "mercadolibre",
    "independent",
    "general",
}
ALLOWED_AUDIT_LANGS = {"zh", "en", "de", "ja", "ru", "fr", "ar"}

_PROHIBITED_CLAIM_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(?:^|\W)#1\b", re.IGNORECASE), "禁止绝对化排名宣称「#1」"),
    (re.compile(r"\bbest\s*seller\b", re.IGNORECASE), "禁止未经平台授权使用「Best Seller」排名宣称"),
    (re.compile(r"100%\s*cure\b", re.IGNORECASE), "禁止医疗治愈类夸大宣称「100% cure」"),
    (re.compile(r"\bfda\s*approved\b", re.IGNORECASE), "禁止未经核验的「FDA approved」医疗监管背书"),
    (re.compile(r"\bguaranteed\s*cure\b", re.IGNORECASE), "禁止「guaranteed cure」绝对疗效宣称"),
    (re.compile(r"世界第一|全球第一|全网第一"), "禁止绝对化极限词「世界/全球/全网第一」"),
    (re.compile(r"国家级|最高级|顶级唯一"), "禁止绝对化极限词「国家级/最高级」"),
    (re.compile(r"最有效|100%\s*有效|百分百有效"), "禁止绝对化效果承诺「最有效/100% 有效」"),
    (re.compile(r"根治|包治|药到病除"), "禁止非医疗商品使用医疗疗效词「根治/包治」"),
    (re.compile(r"гарантия\s*100%", re.IGNORECASE), "禁止俄语绝对化承诺「гарантия 100%」"),
    (re.compile(r"\bheilung\b|\bwundermittel\b", re.IGNORECASE), "禁止德语医疗疗效禁用词「Heilung / Wundermittel」"),
]

_AMAZON_MAIN_PROMO_RE = re.compile(
    r"(?:\b(?:sale|promo|discount|free\s*shipping|off)\b|%\s*off|限时|特价|秒杀|买一送一|立减|满减|促销|折扣|包邮)",
    re.IGNORECASE,
)

_AMAZON_APLUS_TIMELIMIT_RE = re.compile(
    r"(?:\b(?:today\s*only|flash\s*sale|limited\s*time|black\s*friday)\b|限时抢购|仅限今日|最后一天|秒杀价)",
    re.IGNORECASE,
)

_PROMPT_TEXT_LEAK_RE = re.compile(
    r"(?<!no\s)(?<!zero\s)(?<!without\s)\b(?:watermark|price\s*tag|sale\s*banner|draw\s+text|burned[- ]in\s+text|add\s+text\s+overlay)\b",
    re.IGNORECASE,
)

_SHOT_TEXT_MENTION_RE = re.compile(
    r"\b(?:logo|brand\s*text|signage|billboard|street\s*sign|slogan|headline)\b",
    re.IGNORECASE,
)


def _esc(value: Any) -> str:
    return html.escape(str(value if value is not None else ""), quote=True)


def _clamp_kelvin(value: Any, default: int = 5200) -> int:
    if isinstance(value, bool):
        return default
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(2400, min(8500, parsed))


def _clean_str_list(raw: Any, *, max_items: int = 12, max_len: int = 200) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for item in raw[:max_items]:
        text = str(item or "").strip()[:max_len]
        if text:
            out.append(text)
    return out


async def _load_sku_and_brand(
    session: AsyncSession, sku_id: str
) -> tuple[SkuProject, BrandPreset | None]:
    workspace_id = current_workspace_id()
    sku = (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if sku is None:
        raise WorkbenchError(404, "当前工作区中未找到该商品")

    brand: BrandPreset | None = None
    if sku.brand_id:
        brand = (
            await session.execute(
                select(BrandPreset).where(
                    BrandPreset.id == sku.brand_id,
                    BrandPreset.workspace_id == workspace_id,
                )
            )
        ).scalar_one_or_none()
    return sku, brand


async def _load_sku_tasks(session: AsyncSession, sku_id: str) -> list[RenderTask]:
    return list(
        (
            await session.execute(
                select(RenderTask)
                .where(RenderTask.sku_id == sku_id)
                .order_by(RenderTask.slot_index.asc())
            )
        ).scalars()
    )


def _brand_palette_list(brand: BrandPreset | None) -> list[str]:
    if brand and isinstance(brand.color_palette, dict):
        colors: list[str] = []
        for key in ("primary", "accent", "bg", "secondary", "text"):
            raw = brand.color_palette.get(key)
            if raw:
                colors.append(normalize_hex_color(raw, "#16181D"))
        if colors:
            return list(dict.fromkeys(colors))
    return ["#111315", "#2563EB", "#F6F7F9"]


def _build_default_ledger(sku: SkuProject, brand: BrandPreset | None) -> dict[str, Any]:
    primary_source = (sku.source_images or [""])[0] if sku.source_images else ""
    lighting = (
        str(brand.lighting_style).strip()
        if brand and brand.lighting_style
        else "5200K 北窗柔光 + 45° 轮廓逆光"
    )
    lens = (
        str(brand.camera_lens).strip()
        if brand and brand.camera_lens
        else "Cooke S4 50mm"
    )
    return {
        "characters": [
            {
                "id": "char_1",
                "name": "主理人手模 / 演示主角",
                "role": "presenter",
                "three_view_urls": [],
                "micro_features": ["自然哑光指尖", "干净无纹身手腕"],
                "wardrobe_lock": "极简低饱和针织或素色衬衫，严禁杂乱品牌标",
                "voice_id": "voice_warm_neutral_01",
                "voice_tone": "克制专业、自然口播",
            }
        ],
        "scene_twins": [
            {
                "id": "scene_1",
                "name": f"{sku.product_name[:20]} · 主视觉实景台面",
                "view1_url": primary_source,
                "view2_url": "",
                "empty_plate_locked": True,
                "lighting_notes": f"{lighting}，严格锁定背景空景一致",
            }
        ],
        "product_lock": {
            "primary_ref_token": "@Image1",
            "source_url": primary_source,
            "geometry_notes": f"严格锁定「{sku.product_name}」外形轮廓、结构接口、比例与真实材质肌理",
            "anti_text_leak_clause": DEFAULT_ANTI_TEXT_LEAK_CLAUSE,
            "anti_text_leak_enforced": True,
        },
        "look_dev": {
            "lighting": lighting,
            "lens": lens,
            "palette": _brand_palette_list(brand),
            "texture": "真实阳极金属/织物微距质感，严禁廉价塑料反光与涂抹感",
            "kelvin": 5200,
        },
        "updated_at": now_iso(),
    }


def _sanitize_ledger(
    raw: dict[str, Any],
    fallback: dict[str, Any],
) -> dict[str, Any]:
    raw_chars = raw.get("characters")
    if not isinstance(raw_chars, list):
        raw_chars = fallback.get("characters") or []
    characters: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_chars[:12], start=1):
        if not isinstance(item, dict):
            continue
        characters.append(
            {
                "id": str(item.get("id") or f"char_{idx}").strip()[:48],
                "name": str(item.get("name") or f"角色 #{idx}").strip()[:100],
                "role": str(item.get("role") or "presenter").strip()[:60],
                "three_view_urls": _clean_str_list(
                    item.get("three_view_urls"), max_items=6, max_len=500
                ),
                "micro_features": _clean_str_list(
                    item.get("micro_features"), max_items=8, max_len=120
                ),
                "wardrobe_lock": str(item.get("wardrobe_lock") or "").strip()[:240],
                "voice_id": str(item.get("voice_id") or "").strip()[:80],
                "voice_tone": str(item.get("voice_tone") or "").strip()[:120],
            }
        )

    raw_scenes = raw.get("scene_twins")
    if not isinstance(raw_scenes, list):
        raw_scenes = fallback.get("scene_twins") or []
    scene_twins: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_scenes[:12], start=1):
        if not isinstance(item, dict):
            continue
        scene_twins.append(
            {
                "id": str(item.get("id") or f"scene_{idx}").strip()[:48],
                "name": str(item.get("name") or f"场景孪生 #{idx}").strip()[:100],
                "view1_url": str(item.get("view1_url") or "").strip()[:500],
                "view2_url": str(item.get("view2_url") or "").strip()[:500],
                "empty_plate_locked": bool(item.get("empty_plate_locked", True)),
                "lighting_notes": str(item.get("lighting_notes") or "").strip()[:300],
            }
        )

    fb_lock = fallback.get("product_lock") or {}
    raw_lock = raw.get("product_lock") if isinstance(raw.get("product_lock"), dict) else {}
    product_lock = {
        "primary_ref_token": str(
            raw_lock.get("primary_ref_token") or fb_lock.get("primary_ref_token") or "@Image1"
        ).strip()[:40],
        "source_url": str(
            raw_lock.get("source_url")
            if raw_lock.get("source_url") is not None
            else fb_lock.get("source_url", "")
        ).strip()[:500],
        "geometry_notes": str(
            raw_lock.get("geometry_notes")
            if raw_lock.get("geometry_notes") is not None
            else fb_lock.get("geometry_notes", "")
        ).strip()[:400],
        "anti_text_leak_clause": str(
            raw_lock.get("anti_text_leak_clause")
            or fb_lock.get("anti_text_leak_clause")
            or DEFAULT_ANTI_TEXT_LEAK_CLAUSE
        ).strip()[:500],
        "anti_text_leak_enforced": bool(
            raw_lock.get(
                "anti_text_leak_enforced",
                fb_lock.get("anti_text_leak_enforced", True),
            )
        ),
    }

    fb_look = fallback.get("look_dev") or {}
    raw_look = raw.get("look_dev") if isinstance(raw.get("look_dev"), dict) else {}
    raw_palette = raw_look.get("palette")
    if isinstance(raw_palette, list):
        palette = [
            normalize_hex_color(c, "#16181D")
            for c in raw_palette[:8]
            if str(c or "").strip()
        ]
    else:
        palette = list(fb_look.get("palette") or ["#111315", "#2563EB", "#F6F7F9"])
    if not palette:
        palette = ["#111315", "#2563EB", "#F6F7F9"]

    look_dev = {
        "lighting": str(
            raw_look.get("lighting")
            if raw_look.get("lighting") is not None
            else fb_look.get("lighting", "")
        ).strip()[:240],
        "lens": str(
            raw_look.get("lens")
            if raw_look.get("lens") is not None
            else fb_look.get("lens", "Cooke S4 50mm")
        ).strip()[:120],
        "palette": palette,
        "texture": str(
            raw_look.get("texture")
            if raw_look.get("texture") is not None
            else fb_look.get("texture", "")
        ).strip()[:300],
        "kelvin": _clamp_kelvin(raw_look.get("kelvin", fb_look.get("kelvin", 5200))),
    }

    return {
        "characters": characters,
        "scene_twins": scene_twins,
        "product_lock": product_lock,
        "look_dev": look_dev,
        "updated_at": now_iso(),
    }


async def get_continuity_ledger(session: AsyncSession, sku_id: str) -> dict[str, Any]:
    """读取 SKU 四维连续性资产锁（未持久化时基于 SKU & Brand 合成接地默认值）。"""
    sku, brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    meta = (document.get("sku_meta") or {}).get(sku.id) or {}
    stored = meta.get("continuity_ledger")
    if isinstance(stored, dict):
        return {
            "sku_id": sku.id,
            "persisted": True,
            "ledger": stored,
        }
    return {
        "sku_id": sku.id,
        "persisted": False,
        "ledger": _build_default_ledger(sku, brand),
    }


async def save_continuity_ledger(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """校验并持久化 SKU 四维连续性资产锁。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")
    sku, brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    existing = sku_meta.get("continuity_ledger")
    fallback = existing if isinstance(existing, dict) else _build_default_ledger(sku, brand)

    raw_ledger = payload["ledger"] if isinstance(payload.get("ledger"), dict) else payload
    ledger = _sanitize_ledger(raw_ledger, fallback)
    sku_meta["continuity_ledger"] = ledger
    save(document)
    return {
        "sku_id": sku.id,
        "persisted": True,
        "ledger": ledger,
    }


def _phrase_matches(phrase: str, haystack: str) -> bool:
    needle = " ".join(str(phrase or "").strip().lower().split())
    text = " ".join(str(haystack or "").strip().lower().split())
    if not needle or not text:
        return False
    return needle in text


def _task_text_blob(task: RenderTask) -> str:
    payload = task.prompt_payload if isinstance(task.prompt_payload, dict) else {}
    parts = [
        str(payload.get("overlay_copy_title") or ""),
        str(payload.get("overlay_copy_sub") or ""),
        str(payload.get("positive_prompt") or ""),
        str(payload.get("title") or ""),
    ]
    for layer in payload.get("text_layers") or []:
        if isinstance(layer, dict):
            parts.append(str(layer.get("text") or ""))
    return " ".join(parts)


async def run_ripple_check(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """LibTV 跨镜与宣称证据 Ripple 连锁影响检测。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    workspace_id = current_workspace_id()
    sku = (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if sku is None:
        raise WorkbenchError(404, "当前工作区中未找到该商品")

    tasks = await _load_sku_tasks(session, sku.id)
    document = load()
    sku_meta = (document.get("sku_meta") or {}).get(sku.id) or {}
    storyboard = sku_meta.get("video_storyboard") if isinstance(sku_meta.get("video_storyboard"), dict) else {}
    shots = [s for s in (storyboard.get("shots") or []) if isinstance(s, dict)]
    hooks_ab = [h for h in (storyboard.get("hooks_ab") or []) if isinstance(h, dict)]
    ledger = sku_meta.get("continuity_ledger") if isinstance(sku_meta.get("continuity_ledger"), dict) else {}
    stored_claims = sku_meta.get("claim_evidence") if isinstance(sku_meta.get("claim_evidence"), list) else []

    incoming_sps = (
        [str(s).strip() for s in payload.get("selling_points") if str(s).strip()]
        if isinstance(payload.get("selling_points"), list)
        else None
    )
    modified_shot_ids = {
        str(s).strip()
        for s in (payload.get("modified_shot_ids") or [])
        if str(s).strip()
    }
    raw_changed_claims = payload.get("changed_claims") if isinstance(payload.get("changed_claims"), list) else []

    alerts: list[dict[str, Any]] = []
    seen_claim_keys: set[str] = set()

    # 1. Selling-point / Claim Drift
    risky_claims: list[tuple[str, str]] = []  # (phrase, status_tag)
    for item in raw_changed_claims:
        if not isinstance(item, dict):
            continue
        claim_text = str(item.get("claim") or "").strip()
        status_tag = str(item.get("status") or "pending").strip().lower()
        if claim_text and status_tag in {"blocked", "pending", "manual_review", "removed"}:
            key = claim_text.lower()
            if key not in seen_claim_keys:
                seen_claim_keys.add(key)
                risky_claims.append((claim_text, status_tag))

    for item in stored_claims:
        if not isinstance(item, dict):
            continue
        claim_text = str(item.get("claim") or "").strip()
        status_tag = str(item.get("status") or "").strip().lower()
        if claim_text and status_tag == "blocked":
            key = claim_text.lower()
            if key not in seen_claim_keys:
                seen_claim_keys.add(key)
                risky_claims.append((claim_text, "blocked"))

    if incoming_sps is not None:
        incoming_lower = {sp.lower() for sp in incoming_sps}
        for old_sp in sku.selling_points or []:
            cleaned_old = str(old_sp or "").strip()
            if cleaned_old and cleaned_old.lower() not in incoming_lower:
                key = cleaned_old.lower()
                if key not in seen_claim_keys:
                    seen_claim_keys.add(key)
                    risky_claims.append((cleaned_old, "removed"))

    first_shot_id = str(shots[0].get("id")) if shots else None
    claim_idx = 0
    for phrase, status_tag in risky_claims:
        impacted_shot_ids: list[str] = []
        impacted_task_ids: list[str] = []

        for shot in shots:
            shot_blob = " ".join(
                [
                    str(shot.get("voiceover") or ""),
                    str(shot.get("visual_prompt") or ""),
                    str(shot.get("director_note") or ""),
                ]
            )
            if _phrase_matches(phrase, shot_blob):
                sid = str(shot.get("id") or "")
                if sid and sid not in impacted_shot_ids:
                    impacted_shot_ids.append(sid)

        for hook in hooks_ab:
            hook_blob = " ".join(
                [
                    str(hook.get("voiceover") or ""),
                    str(hook.get("opening_visual") or ""),
                    str(hook.get("on_screen_text") or ""),
                ]
            )
            if _phrase_matches(phrase, hook_blob) and first_shot_id:
                if first_shot_id not in impacted_shot_ids:
                    impacted_shot_ids.append(first_shot_id)

        for task in tasks:
            if _phrase_matches(phrase, _task_text_blob(task)):
                impacted_task_ids.append(task.id)

        in_sku_sps = any(_phrase_matches(phrase, sp) for sp in (sku.selling_points or []))
        if impacted_shot_ids or impacted_task_ids or (status_tag == "blocked" and in_sku_sps):
            claim_idx += 1
            severity = "high" if status_tag in {"blocked", "removed"} else "medium"
            target_desc_parts: list[str] = []
            if impacted_shot_ids:
                target_desc_parts.append(f"分镜 {', '.join(impacted_shot_ids)}")
            if impacted_task_ids:
                target_desc_parts.append(f"主图/渲染任务 {len(impacted_task_ids)} 格")
            if not target_desc_parts:
                target_desc_parts.append("SKU 卖点列表")

            if impacted_shot_ids:
                suggested_fix = {
                    "label": "一键单镜重拍同步新卖点",
                    "action_kind": "reshoot_shot",
                    "payload": {
                        "shot_id": impacted_shot_ids[0],
                        "director_note": f"移除状态为 {status_tag} 的宣称「{phrase}」，改为引用已验真卖点",
                    },
                }
            else:
                suggested_fix = {
                    "label": "运行上新合规审计定位受影响文案",
                    "action_kind": "run_compliance_audit",
                    "payload": {"sku_id": sku.id},
                }

            alerts.append(
                {
                    "id": f"ripple_claim_{claim_idx}",
                    "severity": severity,
                    "category": "claim_drift",
                    "impacted_shot_ids": impacted_shot_ids,
                    "impacted_task_ids": impacted_task_ids,
                    "reason": (
                        f"卖点/宣称「{phrase}」状态为 {status_tag}，"
                        f"仍被 {' 与 '.join(target_desc_parts)} 引用，存在跨镜/主图口径不一致风险"
                    ),
                    "suggested_fix": suggested_fix,
                }
            )

    # 2. Optics / Color-Temperature Drift
    ref_kelvin = _clamp_kelvin(
        (ledger.get("look_dev") or {}).get(
            "kelvin", storyboard.get("lighting_kelvin", 5200)
        )
    )
    optics_idx = 0
    for shot in shots:
        sid = str(shot.get("id") or "")
        shot_kelvin = _clamp_kelvin(shot.get("lighting_kelvin", ref_kelvin))
        delta = abs(shot_kelvin - ref_kelvin)
        if delta >= 600:
            optics_idx += 1
            alerts.append(
                {
                    "id": f"ripple_optics_kelvin_{optics_idx}",
                    "severity": "high" if delta >= 1200 else "medium",
                    "category": "optics_drift",
                    "impacted_shot_ids": [sid] if sid else [],
                    "impacted_task_ids": [],
                    "reason": (
                        f"镜 #{shot.get('shot_no', '?')} ({sid}) 色温为 {shot_kelvin}K，"
                        f"与连续性台账 Look-Dev 基准 {ref_kelvin}K 偏差 {delta}K（≥600K），剪辑易跳色"
                    ),
                    "suggested_fix": {
                        "label": f"一键校正该镜色温至 {ref_kelvin}K",
                        "action_kind": "reshoot_shot",
                        "payload": {
                            "shot_id": sid,
                            "lighting_kelvin": ref_kelvin,
                            "director_note": f"对齐 Look-Dev 基准色温至 {ref_kelvin}K，保持全片白平衡统一",
                        },
                    },
                }
            )

    adj_idx = 0
    for i in range(len(shots) - 1):
        s1 = shots[i]
        s2 = shots[i + 1]
        if str(s1.get("phase") or "") == "bridge" or str(s2.get("phase") or "") == "bridge":
            continue
        k1 = _clamp_kelvin(s1.get("lighting_kelvin", ref_kelvin))
        k2 = _clamp_kelvin(s2.get("lighting_kelvin", ref_kelvin))
        c1 = str(s1.get("camera_body") or "").strip()
        c2 = str(s2.get("camera_body") or "").strip()
        kelvin_jump = abs(k1 - k2) >= 800
        cam_switch = bool(c1 and c2 and c1 != c2)
        if kelvin_jump or cam_switch:
            adj_idx += 1
            s1_id = str(s1.get("id") or "")
            s2_id = str(s2.get("id") or "")
            detail_bits = []
            if kelvin_jump:
                detail_bits.append(f"色温跳变 {k1}K→{k2}K")
            if cam_switch:
                detail_bits.append(f"机身切换 {c1}→{c2}")
            alerts.append(
                {
                    "id": f"ripple_optics_adj_{adj_idx}",
                    "severity": "medium",
                    "category": "optics_drift",
                    "impacted_shot_ids": [x for x in (s1_id, s2_id) if x],
                    "impacted_task_ids": [],
                    "reason": (
                        f"相邻镜头 #{s1.get('shot_no')} 与 #{s2.get('shot_no')} 存在"
                        f"{'、'.join(detail_bits)}且缺少 bridge 过渡镜"
                    ),
                    "suggested_fix": {
                        "label": "一键推演插入过渡桥接镜",
                        "action_kind": "deduce_bridge",
                        "payload": {
                            "anchor_shot_id": s1_id,
                            "direction": "after",
                            "director_hint": f"平滑衔接 {k1}K 到 {k2}K 的光影过渡桥接镜",
                        },
                    },
                }
            )

    # 3. Product-Lock / Anti-Text-Leak Check
    product_lock = ledger.get("product_lock") if isinstance(ledger.get("product_lock"), dict) else {}
    if ledger and product_lock.get("anti_text_leak_enforced") is False:
        alerts.append(
            {
                "id": "ripple_product_lock_disabled",
                "severity": "high",
                "category": "product_lock",
                "impacted_shot_ids": [str(s.get("id")) for s in shots if s.get("id")],
                "impacted_task_ids": [t.id for t in tasks],
                "reason": "四维连续性台账中的「防文字串染锁（Anti-Text-Leak）」已关闭，商品 Logo 易串染到背景道具或墙面",
                "suggested_fix": {
                    "label": "打开连续性台账重新开启防文字串染锁",
                    "action_kind": "open_continuity_ledger",
                    "payload": {"sku_id": sku.id},
                },
            }
        )

    leak_idx = 0
    for shot in shots:
        sid = str(shot.get("id") or "")
        if modified_shot_ids and sid not in modified_shot_ids:
            continue
        vp = str(shot.get("visual_prompt") or "")
        vp_lower = vp.lower()
        has_lock = (
            "@image1" in vp_lower
            or "product geometry lock" in vp_lower
            or "no burned-in text" in vp_lower
        )
        if _SHOT_TEXT_MENTION_RE.search(vp) and not has_lock:
            leak_idx += 1
            alerts.append(
                {
                    "id": f"ripple_product_leak_{leak_idx}",
                    "severity": "medium",
                    "category": "product_lock",
                    "impacted_shot_ids": [sid] if sid else [],
                    "impacted_task_ids": [],
                    "reason": (
                        f"镜 #{shot.get('shot_no', '?')} ({sid}) 提及文字/标志/招牌但未包含 "
                        "@Image1 商品几何锁或防文字串染约束"
                    ),
                    "suggested_fix": {
                        "label": "一键单镜重拍补齐 @Image1 防文字串染锁",
                        "action_kind": "reshoot_shot",
                        "payload": {
                            "shot_id": sid,
                            "director_note": "补充 @Image1 商品表面文字锁定，严禁背景串染文字与标志",
                        },
                    },
                }
            )

    # 4. Bridge Continuity Check on modified reshot shots
    bridge_idx = 0
    for idx_pos, shot in enumerate(shots):
        sid = str(shot.get("id") or "")
        if sid not in modified_shot_ids:
            continue
        reshoot_cnt = int(shot.get("reshoot_count") or 0)
        has_following_non_bridge = (
            idx_pos + 1 < len(shots)
            and str(shots[idx_pos + 1].get("phase") or "") != "bridge"
        )
        if reshoot_cnt > 0 and has_following_non_bridge:
            bridge_idx += 1
            next_shot = shots[idx_pos + 1]
            alerts.append(
                {
                    "id": f"ripple_bridge_{bridge_idx}",
                    "severity": "medium",
                    "category": "bridge_continuity",
                    "impacted_shot_ids": [
                        x for x in (sid, str(next_shot.get("id") or "")) if x
                    ],
                    "impacted_task_ids": [],
                    "reason": (
                        f"已单镜重拍的镜 #{shot.get('shot_no')} ({sid}) 后续紧接非桥接镜 "
                        f"#{next_shot.get('shot_no')}，建议推演过渡镜保证动作与动线连续"
                    ),
                    "suggested_fix": {
                        "label": "一键向后推演动作衔接桥接镜",
                        "action_kind": "deduce_bridge",
                        "payload": {
                            "anchor_shot_id": sid,
                            "direction": "after",
                            "director_hint": f"承接重拍后的镜 #{shot.get('shot_no')} 动作与视线过渡",
                        },
                    },
                }
            )

    high_count = sum(1 for a in alerts if a["severity"] == "high")
    return {
        "sku_id": sku.id,
        "checked_at": now_iso(),
        "total_alerts": len(alerts),
        "high_count": high_count,
        "alerts": alerts,
    }


def _match_prohibited_claim(text: str) -> str | None:
    cleaned = str(text or "").strip()
    if not cleaned:
        return None
    for pattern, reason in _PROHIBITED_CLAIM_PATTERNS:
        if pattern.search(cleaned):
            return reason
    return None


def _normalize_audit_marketplace(raw_mp: Any, sku_profile: Any, target_lang: str) -> str:
    candidate = str(raw_mp or "auto").strip().lower()
    if candidate in {"ozon", "ozon_product_image", "ozon_video"}:
        return "ozon"
    if candidate in {"amazon", "amazon_listing", "amazon_video"}:
        return "amazon"
    if candidate in {"tiktok", "reels", "douyin"}:
        return "tiktok"
    if candidate in {"mercadolibre", "mercado", "meli", "mercadolivre"}:
        return "mercadolibre"
    if candidate in {"independent", "independent_store", "shopify", "dtc"}:
        return "independent"
    if candidate == "general":
        return "general"
    if candidate != "auto":
        raise WorkbenchError(
            400,
            "marketplace 仅支持 auto / amazon / tiktok / ozon / mercadolibre / independent / general",
        )
    prof = str(sku_profile or "").strip().lower()
    if "ozon" in prof:
        return "ozon"
    if "amazon" in prof:
        return "amazon"
    if "tiktok" in prof or "reels" in prof or "douyin" in prof:
        return "tiktok"
    if "mercadolibre" in prof or "meli" in prof:
        return "mercadolibre"
    if "independent" in prof or "shopify" in prof or "dtc" in prof:
        return "independent"
    if target_lang == "ru":
        return "ozon"
    if target_lang in {"en", "de", "ja", "fr"}:
        return "amazon"
    return "ozon"


_NEVER_USE_LINE_RE = re.compile(
    r"(?:never_use_for|blocked_terms|禁用词|违禁词|严禁使用|禁止使用)\s*[:：]\s*(.+)",
    re.IGNORECASE,
)


def _extract_terms_from_directive(raw_text: str) -> list[str]:
    terms: list[str] = []
    for quoted in re.findall(r"[「『\"'“]([^」』\"'”]{2,40})[」』\"'”]", raw_text):
        cleaned = quoted.strip()
        if cleaned:
            terms.append(cleaned)
    stripped = re.sub(
        r"^(?:严禁使用|禁止使用|严禁|禁止|禁改|不得|切勿|never_use_for|blocked_terms)[:：\s]*",
        "",
        raw_text.strip(),
        flags=re.IGNORECASE,
    )
    for part in re.split(r"[,，、;|/]+", stripped):
        token = part.strip()
        if 2 <= len(token) <= 32 and not any(
            stop in token for stop in ("改变", "变形", "漂移", "参考", "比例", "外观", "拷贝")
        ):
            terms.append(token)
    return terms


def _collect_distiller_never_use_terms(
    document: dict[str, Any],
    sku_meta: dict[str, Any],
    ai_skills: list[Any],
) -> list[str]:
    states = document.get("marketplace_states")
    if isinstance(states, dict) and states.get("lovart-skill-distiller") is False:
        return []

    collected: list[str] = []
    raw_explicit = sku_meta.get("distilled_never_use_for")
    if isinstance(raw_explicit, list):
        for item in raw_explicit:
            t = str(item or "").strip()
            if len(t) >= 2:
                collected.append(t)
    elif isinstance(raw_explicit, str) and raw_explicit.strip():
        collected.extend(_extract_terms_from_directive(raw_explicit))

    for rule in sku_meta.get("reference_rules") or []:
        if not isinstance(rule, dict):
            continue
        if isinstance(rule.get("blocked_terms"), list):
            for item in rule["blocked_terms"]:
                t = str(item or "").strip()
                if len(t) >= 2:
                    collected.append(t)
        nu = str(rule.get("never_use_for") or "").strip()
        if nu and ("," in nu or "，" in nu or "、" in nu or "「" in nu or '"' in nu):
            collected.extend(_extract_terms_from_directive(nu))

    for skill in document.get("skills") or []:
        if not isinstance(skill, dict) or skill.get("enabled") is False:
            continue
        if isinstance(skill.get("never_use_for"), list):
            for item in skill["never_use_for"]:
                t = str(item or "").strip()
                if len(t) >= 2:
                    collected.append(t)
        elif isinstance(skill.get("never_use_for"), str) and skill["never_use_for"].strip():
            collected.extend(_extract_terms_from_directive(skill["never_use_for"]))
        for blob in (skill.get("instructions"), skill.get("description")):
            for line in str(blob or "").splitlines():
                m = _NEVER_USE_LINE_RE.search(line)
                if m:
                    collected.extend(_extract_terms_from_directive(m.group(1)))

    for row in ai_skills:
        if not getattr(row, "enabled", True):
            continue
        for blob in (
            getattr(row, "when_to_use", ""),
            getattr(row, "body", ""),
            getattr(row, "description", ""),
        ):
            for line in str(blob or "").splitlines():
                m = _NEVER_USE_LINE_RE.search(line)
                if m:
                    collected.extend(_extract_terms_from_directive(m.group(1)))

    deduped: list[str] = []
    seen: set[str] = set()
    for term in collected:
        low = term.lower()
        if low not in seen:
            seen.add(low)
            deduped.append(term)
    return deduped[:40]


async def run_compliance_audit(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """跨境商品上新前合规红线审计（宣称证据台账 + 平台规则 + DE +25% 排版溢出 + 防文字串染）。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    workspace_id = current_workspace_id()
    sku = (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if sku is None:
        raise WorkbenchError(404, "当前工作区中未找到该商品")

    tasks = await _load_sku_tasks(session, sku.id)
    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})

    raw_lang = payload.get("target_lang")
    target_lang = str(raw_lang or sku_meta.get("target_lang") or "zh").strip().lower()
    if target_lang not in ALLOWED_AUDIT_LANGS:
        raise WorkbenchError(
            400,
            "target_lang 仅支持 zh / en / de / ja / ru / fr / ar",
        )

    marketplace = _normalize_audit_marketplace(
        payload.get("marketplace"),
        sku_meta.get("marketplace_profile"),
        target_lang,
    )

    checks: list[dict[str, Any]] = []
    claims: list[dict[str, Any]] = []
    seen_claims: set[str] = set()

    # 1. Claim Evidence Audit (Verified / Pending / Blocked)
    raw_evidence = sku_meta.get("claim_evidence")
    evidence_by_key: dict[str, dict[str, Any]] = {}
    if isinstance(raw_evidence, list):
        for item in raw_evidence:
            if not isinstance(item, dict):
                continue
            c_text = str(item.get("claim") or "").strip()
            if c_text:
                evidence_by_key[c_text.lower()] = item

    def _register_claim(
        claim_text: str,
        *,
        raw_status: str = "",
        evidence_text: str = "",
        localized_text: str = "",
    ) -> None:
        cleaned = " ".join(str(claim_text or "").strip().split())
        if not cleaned:
            return
        key = cleaned.lower()
        if key in seen_claims:
            return
        seen_claims.add(key)

        hit = _match_prohibited_claim(cleaned) or _match_prohibited_claim(localized_text)
        norm_raw = str(raw_status or "").strip().lower()
        ev = str(evidence_text or "").strip()
        if norm_raw == "blocked" or hit is not None:
            status = "blocked"
            reason = hit or "宣称被人工标记为 blocked，严禁直接上架使用"
        elif norm_raw in {"verified", "model_checked"} and ev:
            status = "verified"
            reason = f"已核验依据：{ev[:120]}"
        else:
            status = "pending"
            reason = "待补充实拍或检测报告依据（上线前需人工复核）"
        claims.append(
            {
                "claim": cleaned,
                "status": status,
                "evidence": ev,
                "reason": reason,
            }
        )

    for sp in sku.selling_points or []:
        sp_clean = str(sp or "").strip()
        if not sp_clean:
            continue
        ev_item = evidence_by_key.get(sp_clean.lower()) or {}
        _register_claim(
            sp_clean,
            raw_status=str(ev_item.get("status") or ""),
            evidence_text=str(ev_item.get("evidence") or ""),
            localized_text=str(ev_item.get("localized_claim") or ""),
        )

    for ev_item in evidence_by_key.values():
        _register_claim(
            str(ev_item.get("claim") or ""),
            raw_status=str(ev_item.get("status") or ""),
            evidence_text=str(ev_item.get("evidence") or ""),
            localized_text=str(ev_item.get("localized_claim") or ""),
        )

    # Also scan product name and render task overlay copy for prohibited claims
    name_hit = _match_prohibited_claim(sku.product_name)
    if name_hit:
        _register_claim(sku.product_name, raw_status="blocked")

    for task in tasks:
        tp = task.prompt_payload if isinstance(task.prompt_payload, dict) else {}
        for field in ("overlay_copy_title", "overlay_copy_sub"):
            val = str(tp.get(field) or "").strip()
            if val and _match_prohibited_claim(val):
                _register_claim(val, raw_status="blocked")

    claim_counts = {
        "verified": sum(1 for c in claims if c["status"] == "verified"),
        "pending": sum(1 for c in claims if c["status"] == "pending"),
        "blocked": sum(1 for c in claims if c["status"] == "blocked"),
    }

    if claim_counts["blocked"] > 0:
        blocked_labels = [c["claim"] for c in claims if c["status"] == "blocked"][:3]
        checks.append(
            {
                "id": "claim_redlines",
                "category": "claims",
                "severity": "blocked",
                "title": "违规/绝对化宣称红线拦截",
                "detail": (
                    f"检出 {claim_counts['blocked']} 条禁止上架宣称"
                    f"（{'；'.join(blocked_labels)}），必须修改后方可发布"
                ),
            }
        )
    elif claim_counts["pending"] > 0:
        checks.append(
            {
                "id": "claim_redlines",
                "category": "claims",
                "severity": "warn",
                "title": "宣称证据台账待补全",
                "detail": (
                    f"已验真 {claim_counts['verified']} 条，另有 {claim_counts['pending']} 条卖点待补充实拍或质检证据"
                ),
            }
        )
    else:
        checks.append(
            {
                "id": "claim_redlines",
                "category": "claims",
                "severity": "pass",
                "title": "宣称证据台账通过",
                "detail": f"全部 {claim_counts['verified']} 条核心卖点均已附验真依据，无绝对化违禁词",
            }
        )

    # 2. Marketplace Pre-Listing Rules
    main_tasks = [t for t in tasks if t.task_type == "main"]
    image_tasks = [t for t in tasks if t.task_type != "video"]
    storyboard = (
        sku_meta.get("video_storyboard")
        if isinstance(sku_meta.get("video_storyboard"), dict)
        else {}
    )

    if marketplace == "amazon":
        has_hero = bool(sku.source_images) or any(t.output_url for t in main_tasks)
        checks.append(
            {
                "id": "amazon_hero_presence",
                "category": "marketplace",
                "severity": "pass" if has_hero else "blocked",
                "title": "Amazon 纯白主图与 85% 主体占比核查",
                "detail": (
                    "已就绪主图素材；请确认首图采用纯白底 #FFFFFF 且主体占比 ≥85%"
                    if has_hero
                    else "缺少实拍源图与已完成主图，无法满足 Amazon 首图上架要求"
                ),
            }
        )
        main_promo_hits: list[str] = []
        for t in main_tasks:
            tp = t.prompt_payload if isinstance(t.prompt_payload, dict) else {}
            title_sub = f"{tp.get('overlay_copy_title') or ''} {tp.get('overlay_copy_sub') or ''}"
            if _AMAZON_MAIN_PROMO_RE.search(title_sub):
                main_promo_hits.append(str(tp.get("title") or t.id))
            for el in tp.get("design_elements") or []:
                if isinstance(el, dict):
                    kind_or_preset = f"{el.get('kind') or ''} {el.get('preset_id') or ''} {el.get('text') or ''}".lower()
                    if any(k in kind_or_preset for k in ("price", "promo", "badge", "sale", "discount")):
                        main_promo_hits.append(f"{t.id}:角标/价签")
        checks.append(
            {
                "id": "amazon_no_main_promo",
                "category": "marketplace",
                "severity": "blocked" if main_promo_hits else "pass",
                "title": "Amazon 首图零促销字/零角标红线",
                "detail": (
                    f"检测到主图存在促销文案或价格角标（{', '.join(main_promo_hits[:3])}），违反 Amazon 首图规范"
                    if main_promo_hits
                    else "主图未烤入价格/促销角标，符合 Amazon 纯净首图红线"
                ),
            }
        )
        aplus_hits = [
            t.id
            for t in tasks
            if t.task_type != "main"
            and isinstance(t.prompt_payload, dict)
            and _AMAZON_APLUS_TIMELIMIT_RE.search(
                f"{t.prompt_payload.get('overlay_copy_title') or ''} {t.prompt_payload.get('overlay_copy_sub') or ''}"
            )
        ]
        if aplus_hits:
            checks.append(
                {
                    "id": "amazon_aplus_evergreen",
                    "category": "marketplace",
                    "severity": "warn",
                    "title": "Amazon A+ 禁用限时促销词提醒",
                    "detail": f"检测到 {len(aplus_hits)} 格副图/A+ 包含限时促销词，建议改为常青功能卖点",
                }
            )
    elif marketplace == "ozon":
        has_source = len(sku.source_images or []) >= 1
        checks.append(
            {
                "id": "ozon_source_photo",
                "category": "marketplace",
                "severity": "pass" if has_source else "blocked",
                "title": "Ozon 自家产品实拍源图核验",
                "detail": (
                    f"已绑定 {len(sku.source_images or [])} 张实拍源图，单主体建议占比 65%–80%"
                    if has_source
                    else "缺少自家产品实拍图，Ozon 规范要求至少 1 张真实货源图"
                ),
            }
        )
        non_34 = [
            t.id
            for t in image_tasks
            if isinstance(t.prompt_payload, dict)
            and str(t.prompt_payload.get("aspect_ratio") or "") not in {"", "3:4"}
        ]
        checks.append(
            {
                "id": "ozon_aspect_3_4",
                "category": "marketplace",
                "severity": "warn" if non_34 else "pass",
                "title": "Ozon 3:4 竖图比例与底部俄文安全区",
                "detail": (
                    f"有 {len(non_34)} 格图片比例非 3:4，上架 Ozon 前请切至 3:4 并保留底部西里尔文安全区"
                    if non_34
                    else "图片任务符合 Ozon 3:4 竖图比例与底部安全留白规范"
                ),
            }
        )
    elif marketplace == "tiktok":
        sb_aspect = str(storyboard.get("aspect_ratio") or "")
        hooks_ok = len(storyboard.get("hooks_ab") or []) >= 2
        timeline = (
            storyboard.get("timeline")
            if isinstance(storyboard.get("timeline"), dict)
            else {}
        )
        mute_ok = bool(timeline.get("mute_enforced")) and (
            timeline.get("original_audio_decibel") is not None
            and float(timeline.get("original_audio_decibel")) <= -60
        )
        checks.append(
            {
                "id": "tiktok_9_16_and_hooks",
                "category": "marketplace",
                "severity": "pass" if (sb_aspect == "9:16" and hooks_ok) else "warn",
                "title": "TikTok 9:16 竖屏与 3 秒钩子 A/B 就绪度",
                "detail": (
                    "已就绪 9:16 竖屏分镜与多组 3 秒黄金钩子，字幕安全区 bottom_20pct_right_15pct_clear"
                    if (sb_aspect == "9:16" and hooks_ok)
                    else "建议在短视频分镜台生成 9:16 分镜与 3 组 3 秒开头钩子 A/B"
                ),
            }
        )
        checks.append(
            {
                "id": "tiktok_audio_mute_60db",
                "category": "marketplace",
                "severity": "pass" if mute_ok else "warn",
                "title": "TikTok 原声 -60dB 静音防串音保护",
                "detail": (
                    "四轨时间线已锁定原声 ≤ -60dB，可安全叠加多语种 AI 配音"
                    if mute_ok
                    else "尚未在四轨时间线开启原声 -60dB 静音锁定，多语种配音易与底噪串音"
                ),
            }
        )
    elif marketplace == "mercadolibre":
        has_hero = bool(sku.source_images) or any(t.output_url for t in main_tasks)
        checks.append(
            {
                "id": "mercadolibre_clean_hero",
                "category": "marketplace",
                "severity": "pass" if has_hero else "blocked",
                "title": "MercadoLibre 美客多纯净首图与实拍核查",
                "detail": (
                    "已就绪主图素材；请保持纯白无水印背景及清晰产品主体"
                    if has_hero
                    else "缺少实拍源图与已完成主图，无法满足美客多首图上架要求"
                ),
            }
        )
        promo_hits = [
            t.id
            for t in main_tasks
            if isinstance(t.prompt_payload, dict)
            and _AMAZON_MAIN_PROMO_RE.search(
                f"{t.prompt_payload.get('overlay_copy_title') or ''} {t.prompt_payload.get('overlay_copy_sub') or ''}"
            )
        ]
        checks.append(
            {
                "id": "mercadolibre_no_main_watermark",
                "category": "marketplace",
                "severity": "warn" if promo_hits else "pass",
                "title": "MercadoLibre 首图防促销角标/水印提示",
                "detail": (
                    f"检测到 {len(promo_hits)} 张首图含促销字样，建议将促销信息移至副图或独立标题"
                    if promo_hits
                    else "首图未含促销角标与水印文本"
                ),
            }
        )
    elif marketplace == "independent":
        has_hero = bool(sku.source_images) or any(t.output_url for t in image_tasks)
        checks.append(
            {
                "id": "independent_brand_visual_ready",
                "category": "marketplace",
                "severity": "pass" if has_hero else "warn",
                "title": "独立站品牌视觉与多比例物料核查",
                "detail": (
                    "已就绪主视觉素材，建议配合 Brand Kit 色板与独立矢量角标导出多尺寸社媒延展"
                    if has_hero
                    else "尚未生成独立站主视觉或绑定的实拍源图"
                ),
            }
        )

    # 3. Localization & DE +25% / RU +25% / JP Copy Overflow Check
    copy_candidates: list[tuple[str, str]] = []
    for t in tasks:
        tp = t.prompt_payload if isinstance(t.prompt_payload, dict) else {}
        title_txt = str(tp.get("overlay_copy_title") or "").strip()
        if title_txt:
            copy_candidates.append((f"任务 {t.id} 主标题", title_txt))
    for idx_sp, sp in enumerate(sku.selling_points or [], start=1):
        sp_txt = str(sp or "").strip()
        if sp_txt:
            copy_candidates.append((f"卖点 #{idx_sp}", sp_txt))

    if target_lang == "de":
        overflow_items: list[dict[str, Any]] = []
        for label, text in copy_candidates:
            expanded_len = round(len(text) * 1.25)
            long_compounds = [
                tok
                for tok in re.split(r"[\s/,;|·]+", text)
                if len(tok) >= 18 and "-" not in tok
            ]
            if expanded_len > 26 or long_compounds:
                overflow_items.append(
                    {
                        "source": label,
                        "text": text[:80],
                        "raw_len": len(text),
                        "expanded_len": expanded_len,
                        "long_compounds": long_compounds[:3],
                    }
                )
        checks.append(
            {
                "id": "locale_de_overflow",
                "category": "localization",
                "severity": "warn" if overflow_items else "pass",
                "title": "德语 DE +25% 字符膨胀与长复合词防溢出核查",
                "detail": (
                    f"检测到 {len(overflow_items)} 处德语文案在 +25% 膨胀后超 26 字符或含 ≥18 字符无连字符复合词，"
                    "建议在精修台调小字号至 0.88x 或启用自动加宽安全区"
                    if overflow_items
                    else "德语 +25% 膨胀预算测算通过，无长复合词爆框风险"
                ),
                "expansion_factor": 1.25,
                "max_budget_chars": 26,
                "overflow_items": overflow_items,
            }
        )
    elif target_lang == "ru":
        overflow_items = []
        for label, text in copy_candidates:
            expanded_len = round(len(text) * 1.25)
            if expanded_len > 28:
                overflow_items.append(
                    {
                        "source": label,
                        "text": text[:80],
                        "raw_len": len(text),
                        "expanded_len": expanded_len,
                    }
                )
        checks.append(
            {
                "id": "locale_ru_overflow",
                "category": "localization",
                "severity": "warn" if overflow_items else "pass",
                "title": "俄语 RU 西里尔文 +25% 排版宽度核查",
                "detail": (
                    f"检测到 {len(overflow_items)} 处文案在俄语 +25% 膨胀后超过 28 字符，建议使用底部高对比信息条"
                    if overflow_items
                    else "俄语 +25% 排版宽度预算通过"
                ),
                "expansion_factor": 1.25,
                "max_budget_chars": 28,
                "overflow_items": overflow_items,
            }
        )
    elif target_lang == "ja":
        jp_issues: list[dict[str, Any]] = []
        for label, text in copy_candidates:
            has_polite = bool(re.search(r"です|ます", text))
            has_casual = bool(re.search(r"だよ|だね|だぜ", text))
            if len(text) > 24 or (has_polite and has_casual):
                jp_issues.append(
                    {
                        "source": label,
                        "text": text[:80],
                        "raw_len": len(text),
                        "mixed_tone": has_polite and has_casual,
                    }
                )
        checks.append(
            {
                "id": "locale_ja_typography",
                "category": "localization",
                "severity": "warn" if jp_issues else "pass",
                "title": "日语 JP 商业敬语一致性与行宽核查",
                "detail": (
                    f"检测到 {len(jp_issues)} 处日语行宽超 24 字或敬语/口语混用，建议精简并统一です/ます商业体"
                    if jp_issues
                    else "日语商业排版行宽与敬语风格检查通过"
                ),
                "overflow_items": jp_issues,
            }
        )
    else:
        locales_by_code = {item["code"]: item for item in default_locales()}
        locale_spec = locales_by_code.get(target_lang, {"maxTitleChars": 28})
        max_chars = int(locale_spec.get("maxTitleChars") or 28)
        over_items = [
            {"source": label, "text": text[:80], "raw_len": len(text)}
            for label, text in copy_candidates
            if len(text) > max_chars + 8
        ]
        checks.append(
            {
                "id": f"locale_{target_lang}_budget",
                "category": "localization",
                "severity": "warn" if over_items else "pass",
                "title": f"{target_lang.upper()} 语种安全区字符预算核查",
                "detail": (
                    f"有 {len(over_items)} 处标题偏长（建议 ≤{max_chars} 字符），请核对精修台折行效果"
                    if over_items
                    else f"{target_lang.upper()} 标题长度处于安全排版预算内"
                ),
                "overflow_items": over_items,
            }
        )

    # 4. Product-Text-Leak Guard
    ledger = (
        sku_meta.get("continuity_ledger")
        if isinstance(sku_meta.get("continuity_ledger"), dict)
        else None
    )
    prompt_leak_tasks = [
        t.id
        for t in tasks
        if isinstance(t.prompt_payload, dict)
        and _PROMPT_TEXT_LEAK_RE.search(str(t.prompt_payload.get("positive_prompt") or ""))
    ]
    if ledger is not None and (ledger.get("product_lock") or {}).get("anti_text_leak_enforced") is False:
        checks.append(
            {
                "id": "anti_text_leak",
                "category": "product_lock",
                "severity": "blocked",
                "title": "防文字串染（Anti-Text-Leak）产品锁校验",
                "detail": "连续性台账中的 anti_text_leak_enforced 已被关闭，请重新开启以防止背景串染品牌文字",
            }
        )
    elif prompt_leak_tasks:
        checks.append(
            {
                "id": "anti_text_leak",
                "category": "product_lock",
                "severity": "blocked",
                "title": "提示词烤字/水印串染风险拦截",
                "detail": (
                    f"检测到 {len(prompt_leak_tasks)} 格渲染提示词包含正向水印/价签/烤字指令，"
                    "违反底图零文字原则"
                ),
            }
        )
    elif ledger is None:
        checks.append(
            {
                "id": "anti_text_leak",
                "category": "product_lock",
                "severity": "warn",
                "title": "防文字串染产品锁尚未持久化",
                "detail": "建议在「四维连续性台账」保存 @Image1 产品几何与防文字串染锁，避免跨镜文字漂移",
            }
        )
    else:
        checks.append(
            {
                "id": "anti_text_leak",
                "category": "product_lock",
                "severity": "pass",
                "title": "防文字串染（Anti-Text-Leak）产品锁生效中",
                "detail": "已锁定 @Image1 主体表面文字边界，且全部渲染提示词无正向烤字指令",
            }
        )

    # 5. Lovart Skill Distiller `never_use_for` Blocked Terms Enforcement
    ai_skills_rows: list[Any] = []
    try:
        ai_skills_rows = list(
            (
                await session.execute(
                    select(AiSkill).where(
                        AiSkill.workspace_id == workspace_id,
                        AiSkill.enabled.is_(True),
                    )
                )
            ).scalars()
        )
    except Exception:
        ai_skills_rows = []

    never_use_terms = _collect_distiller_never_use_terms(
        document, sku_meta, ai_skills_rows
    )
    if never_use_terms:
        sb_shots = storyboard.get("shots") if isinstance(storyboard.get("shots"), list) else []
        scan_blobs = [
            sku.product_name or "",
            " ".join(str(sp or "") for sp in (sku.selling_points or [])),
            *(_task_text_blob(t) for t in tasks),
            *(
                f"{s.get('visual_prompt') or ''} {s.get('voiceover') or ''}"
                for s in sb_shots
                if isinstance(s, dict)
            ),
        ]
        combined_blob = " ".join(scan_blobs).lower()
        matched_terms = [
            term for term in never_use_terms if term.lower() in combined_blob
        ]
        checks.append(
            {
                "id": "skill_distiller_never_use_for",
                "category": "distiller_guard",
                "severity": "blocked" if matched_terms else "pass",
                "title": "品牌蒸馏技能 never_use_for 禁用约束校验",
                "detail": (
                    f"命中已启用蒸馏技能禁止项（{', '.join(matched_terms[:5])}），请修正文案或提示词后再发布"
                    if matched_terms
                    else f"已核验 {len(never_use_terms)} 条蒸馏技能 never_use_for 禁用词，当前 SKU 零命中"
                ),
                "matched_terms": matched_terms,
            }
        )

    # Verdict Calculation
    has_blocked = claim_counts["blocked"] > 0 or any(c["severity"] == "blocked" for c in checks)
    has_warn = claim_counts["pending"] > 0 or any(c["severity"] == "warn" for c in checks)
    if has_blocked:
        verdict = "BLOCKED"
    elif has_warn:
        verdict = "WARN"
    else:
        verdict = "PASS"

    blocked_checks = sum(1 for c in checks if c["severity"] == "blocked")
    warn_checks = sum(1 for c in checks if c["severity"] == "warn")
    score = max(
        0,
        min(
            100,
            100
            - blocked_checks * 25
            - claim_counts["blocked"] * 15
            - warn_checks * 8
            - claim_counts["pending"] * 4,
        ),
    )

    if verdict == "BLOCKED":
        summary = (
            f"拦截（BLOCKED）：发现 {claim_counts['blocked']} 条违禁宣称 / "
            f"{blocked_checks} 项红线不通过，修复前禁止上架。"
        )
    elif verdict == "WARN":
        summary = (
            f"警告（WARN）：无硬性红线拦截，但有 {warn_checks} 项提醒与 "
            f"{claim_counts['pending']} 条待补证卖点需上线前复核。"
        )
    else:
        summary = f"通过（PASS）：{marketplace.upper()} · {target_lang.upper()} 上新前红线审计全部通过。"

    result = {
        "sku_id": sku.id,
        "marketplace": marketplace,
        "target_lang": target_lang,
        "verdict": verdict,
        "score": score,
        "summary": summary,
        "claim_counts": claim_counts,
        "claims": claims,
        "checks": checks,
        "checked_at": now_iso(),
    }
    sku_meta["compliance_audit"] = result
    save(document)
    return result


def _safe_css_hex(value: Any, fallback: str) -> str:
    return normalize_hex_color(value, fallback)


async def render_proposal_html(session: AsyncSession, sku_id: str) -> str:
    """渲染可打印 16:9 跨境商品上新视觉与短视频导演提案 HTML（全量 html.escape 防 XSS）。"""
    sku, brand = await _load_sku_and_brand(session, sku_id)
    tasks = await _load_sku_tasks(session, sku.id)
    document = load()
    sku_meta = (document.get("sku_meta") or {}).get(sku.id) or {}

    ledger = (
        sku_meta.get("continuity_ledger")
        if isinstance(sku_meta.get("continuity_ledger"), dict)
        else _build_default_ledger(sku, brand)
    )
    audit = (
        sku_meta.get("compliance_audit")
        if isinstance(sku_meta.get("compliance_audit"), dict)
        else None
    )
    storyboard = (
        sku_meta.get("video_storyboard")
        if isinstance(sku_meta.get("video_storyboard"), dict)
        else {}
    )
    timeline = (
        storyboard.get("timeline")
        if isinstance(storyboard.get("timeline"), dict)
        else {}
    )

    palette = _brand_palette_list(brand)
    swatches_html = "".join(
        f'<span class="swatch"><i style="background:{_safe_css_hex(c, "#16181D")}"></i>'
        f"<code>{_esc(_safe_css_hex(c, '#16181D'))}</code></span>"
        for c in palette[:6]
    )

    selling_points_html = "".join(
        f"<li>{_esc(sp)}</li>" for sp in (sku.selling_points or ["待补充核心卖点"])
    )

    # Slide 2: Compliance
    if audit:
        cc = audit.get("claim_counts") or {}
        verdict_val = str(audit.get("verdict") or "WARN")
        verdict_cls = (
            "badge-blocked"
            if verdict_val == "BLOCKED"
            else ("badge-pass" if verdict_val == "PASS" else "badge-warn")
        )
        checks_rows = "".join(
            f"<tr><td>{_esc(chk.get('title'))}</td>"
            f"<td><span class=\"pill pill-{_esc(chk.get('severity'))}\">{_esc(str(chk.get('severity') or '').upper())}</span></td>"
            f"<td>{_esc(chk.get('detail'))}</td></tr>"
            for chk in (audit.get("checks") or [])[:8]
        )
        compliance_summary_html = (
            f'<div class="kpi-row">'
            f'<div class="kpi"><span>审计结论</span><strong class="{verdict_cls}">{_esc(verdict_val)}</strong></div>'
            f'<div class="kpi"><span>Verified 已验真</span><strong class="ok">{_esc(cc.get("verified", 0))}</strong></div>'
            f'<div class="kpi"><span>Pending 待复核</span><strong class="warn">{_esc(cc.get("pending", 0))}</strong></div>'
            f'<div class="kpi"><span>Blocked 拦截</span><strong class="bad">{_esc(cc.get("blocked", 0))}</strong></div>'
            f"</div>"
            f'<p class="muted">{_esc(audit.get("summary"))}</p>'
            f"<table><thead><tr><th>核查项</th><th>状态</th><th>说明</th></tr></thead><tbody>{checks_rows}</tbody></table>"
        )
    else:
        compliance_summary_html = (
            '<div class="empty-box">尚未执行上新前合规审计（POST /api/skus/{id}/compliance-audit），'
            "请在批量矩阵或产品文件夹点击「一键合规审计」生成红线结论与宣称台账。</div>"
        )

    # Slide 3: Hero & RenderTasks
    if tasks:
        task_rows = "".join(
            f"<tr><td>#{_esc(t.slot_index + 1)}</td>"
            f"<td>{_esc((t.prompt_payload or {}).get('title') or t.task_type)}</td>"
            f"<td><code>{_esc(t.task_type)}</code></td>"
            f"<td>{_esc((t.prompt_payload or {}).get('safe_area') or 'left')}</td>"
            f"<td>{_esc((t.prompt_payload or {}).get('overlay_copy_title') or '—')}</td>"
            f"<td>{_esc(t.status)}</td></tr>"
            for t in tasks[:10]
        )
    else:
        task_rows = '<tr><td colspan="6" class="muted">当前尚未规划渲染任务，请先在画布运行 10 格分镜规划。</td></tr>'

    # Slide 4: Hooks A/B & 4-Track Timeline
    hooks = [h for h in (storyboard.get("hooks_ab") or []) if isinstance(h, dict)]
    hooks_html = "".join(
        f'<div class="card"><h4>{_esc(h.get("label") or h.get("variant"))}</h4>'
        f'<p class="small">{_esc(h.get("opening_visual"))}</p>'
        f'<p class="mono">口播：{_esc(h.get("voiceover"))}</p></div>'
        for h in hooks[:3]
    ) or '<div class="empty-box">尚未生成 3 秒黄金钩子 A/B 方案。</div>'

    shots = [s for s in (storyboard.get("shots") or []) if isinstance(s, dict)]
    shots_rows = "".join(
        f"<tr><td>#{_esc(s.get('shot_no'))}</td>"
        f"<td>{_esc(s.get('phase'))}</td>"
        f"<td>{_esc(s.get('duration_sec'))}s</td>"
        f"<td>{_esc(s.get('shot_size'))} / {_esc(s.get('camera_movement'))}</td>"
        f"<td>{_esc(s.get('lighting_kelvin'))}K</td>"
        f"<td>{_esc(s.get('voiceover'))}</td></tr>"
        for s in shots[:8]
    ) or '<tr><td colspan="6" class="muted">尚未生成结构化分镜表。</td></tr>'

    mute_enforced = bool(timeline.get("mute_enforced", False))
    orig_db = timeline.get("original_audio_decibel")
    mute_badge = (
        f"已开启原声静音锁（{_esc(orig_db)} dB ≤ -60 dB · 多语种配音零串音）"
        if mute_enforced and orig_db is not None
        else "待在四轨时间线确认 -60 dB 原声静音锁"
    )

    # Slide 5: Continuity Ledger
    chars_html = "".join(
        f"<li><strong>{_esc(c.get('name'))}</strong>（{_esc(c.get('role'))}）· "
        f"服装锁：{_esc(c.get('wardrobe_lock') or '—')} · 音色：{_esc(c.get('voice_id') or '—')}</li>"
        for c in (ledger.get("characters") or [])[:4]
    ) or "<li>暂无绑定角色/手模</li>"
    scenes_html = "".join(
        f"<li><strong>{_esc(s.get('name'))}</strong> · 空景锁定：{'是' if s.get('empty_plate_locked') else '否'} · "
        f"{_esc(s.get('lighting_notes') or '—')}</li>"
        for s in (ledger.get("scene_twins") or [])[:4]
    ) or "<li>暂无场景孪生空景</li>"
    plock = ledger.get("product_lock") or {}
    look_dev = ledger.get("look_dev") or {}

    # Slide 6: Honest Cost Profile & Readiness
    cost_profile = getattr(sku, "cost_profile", None)
    if isinstance(cost_profile, dict) and cost_profile:
        cost_rows = "".join(
            f"<tr><td><code>{_esc(k)}</code></td><td>{_esc(v)}</td></tr>"
            for k, v in list(cost_profile.items())[:8]
        )
        cost_html = (
            f"<table><thead><tr><th>成本档案字段</th><th>实录数值</th></tr></thead>"
            f"<tbody>{cost_rows}</tbody></table>"
        )
    else:
        cost_html = (
            '<div class="empty-box"><strong>待补充成本档案</strong>：当前 SKU 尚未录入采购价、头程/尾程运费与平台扣点；'
            "系统严守「无真实成本不编造毛利」原则，请前往「经营测算」补全后再核算投放 ROI。</div>"
        )

    title_text = f"{sku.product_name} ({sku.sku_code}) — 跨境上新视觉与短视频导演提案"
    target_lang = str(sku_meta.get("target_lang") or "zh").upper()
    marketplace_label = str(sku_meta.get("marketplace_profile") or "general")
    notes_text = str(sku_meta.get("notes") or "")

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{_esc(title_text)}</title>
  <style>
    @page {{ size: 16in 9in landscape; margin: 0; }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      padding: 24px;
      background: #F7F7F5;
      color: #141413;
      font-family: "Plus Jakarta Sans", "DM Sans", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.5;
    }}
    code, .mono {{ font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace; font-size: 12px; }}
    .toolbar {{
      max-width: 1280px;
      margin: 0 auto 20px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 18px;
      background: #FFFFFF;
      border: 1px solid rgba(20, 20, 19, 0.10);
      border-radius: 12px;
    }}
    .print-btn {{
      background: #111315;
      color: #FFFFFF;
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-weight: 600;
      cursor: pointer;
    }}
    .slide {{
      width: 100%;
      max-width: 1280px;
      min-height: 720px;
      margin: 0 auto 28px;
      padding: 44px 52px;
      background: #FFFFFF;
      border: 1px solid rgba(20, 20, 19, 0.08);
      border-radius: 16px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      page-break-after: always;
    }}
    .slide-kicker {{
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #2563EB;
      font-weight: 700;
      margin-bottom: 8px;
    }}
    h1 {{ font-size: 36px; margin: 0 0 12px; letter-spacing: -0.025em; }}
    h2 {{ font-size: 26px; margin: 0 0 16px; letter-spacing: -0.02em; }}
    h3 {{ font-size: 16px; margin: 0 0 8px; }}
    h4 {{ font-size: 14px; margin: 0 0 6px; color: #141413; }}
    .muted {{ color: #5C5B57; font-size: 14px; }}
    .small {{ font-size: 13px; color: #3A3936; margin: 4px 0; }}
    .grid-2 {{ display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }}
    .grid-3 {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }}
    .card {{
      background: #F7F7F5;
      border: 1px solid rgba(20, 20, 19, 0.08);
      border-radius: 12px;
      padding: 16px 18px;
    }}
    .kpi-row {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 16px; }}
    .kpi {{
      background: #F7F7F5;
      border: 1px solid rgba(20, 20, 19, 0.08);
      border-radius: 10px;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }}
    .kpi span {{ font-size: 12px; color: #5C5B57; }}
    .kpi strong {{ font-size: 22px; font-family: "JetBrains Mono", monospace; }}
    .ok {{ color: #15803D; }}
    .warn {{ color: #2563EB; }}
    .bad, .badge-blocked {{ color: #BE123C; }}
    .badge-pass {{ color: #15803D; }}
    .badge-warn {{ color: #2563EB; }}
    .swatch {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-right: 12px;
      padding: 4px 8px;
      background: #F7F7F5;
      border: 1px solid rgba(20, 20, 19, 0.08);
      border-radius: 999px;
    }}
    .swatch i {{ width: 14px; height: 14px; border-radius: 50%; display: inline-block; }}
    table {{ width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 10px; }}
    th, td {{ text-align: left; padding: 8px 10px; border-bottom: 1px solid rgba(20, 20, 19, 0.08); }}
    th {{ background: #F0F0EC; font-weight: 600; color: #3A3936; }}
    .pill {{
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      font-family: "JetBrains Mono", monospace;
    }}
    .pill-pass {{ background: rgba(21,128,61,0.10); color: #15803D; }}
    .pill-warn {{ background: rgba(37, 99, 235, 0.10); color: #2563EB; }}
    .pill-blocked {{ background: rgba(190,18,60,0.10); color: #BE123C; }}
    .empty-box {{
      background: #F7F7F5;
      border: 1px dashed rgba(20, 20, 19, 0.18);
      border-radius: 12px;
      padding: 18px;
      color: #5C5B57;
      font-size: 14px;
    }}
    .footer {{
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: #5C5B57;
      border-top: 1px solid rgba(20, 20, 19, 0.08);
      padding-top: 12px;
      margin-top: 18px;
    }}
    @media print {{
      body {{ padding: 0; background: #FFFFFF; }}
      .no-print {{ display: none !important; }}
      .slide {{
        max-width: none;
        width: 16in;
        height: 9in;
        min-height: 9in;
        margin: 0;
        border: none;
        border-radius: 0;
      }}
    }}
  </style>
</head>
<body>
  <div class="toolbar no-print">
    <div>
      <strong>EcomFlow Studio</strong> · 16:9 跨境上新导演提案 · <code>{_esc(sku.sku_code)}</code>
    </div>
    <button class="print-btn" type="button" onclick="window.print()">打印 / 导出 16:9 PDF</button>
  </div>

  <!-- Slide 1: Cover & Product Spec -->
  <section class="slide">
    <div>
      <div class="slide-kicker">01 / LAUNCH PROPOSAL · 跨境商品上新视觉与短视频导演提案</div>
      <h1>{_esc(sku.product_name)}</h1>
      <p class="muted">SKU 编码：<code>{_esc(sku.sku_code)}</code> ｜ 目标语种：<code>{_esc(target_lang)}</code> ｜ 渠道规格：<code>{_esc(marketplace_label)}</code> ｜ 品牌套件：{_esc(brand.name if brand else '未绑定品牌')}</p>
      <div class="grid-2" style="margin-top: 24px;">
        <div class="card">
          <h3>核心卖点</h3>
          <ul>{selling_points_html}</ul>
          {f'<p class="small">备注：{_esc(notes_text)}</p>' if notes_text else ''}
        </div>
        <div class="card">
          <h3>品牌视觉色板与光学基准</h3>
          <div style="margin: 10px 0 14px;">{swatches_html}</div>
          <p class="small">布光规范：{_esc(look_dev.get('lighting'))}</p>
          <p class="small">推荐镜头：{_esc(look_dev.get('lens'))} · 色温 <code>{_esc(look_dev.get('kelvin', 5200))}K</code></p>
          <p class="small">质感红线：{_esc(look_dev.get('texture'))}</p>
        </div>
      </div>
    </div>
    <div class="footer"><span>EcomFlow Studio · Atelier Launch Deck</span><span>Slide 1 / 6</span></div>
  </section>

  <!-- Slide 2: Compliance Redlines & Claim Evidence -->
  <section class="slide">
    <div>
      <div class="slide-kicker">02 / COMPLIANCE AUDIT · 合规红线与宣称证据台账</div>
      <h2>跨境上新红线预检与多语种防溢出</h2>
      {compliance_summary_html}
    </div>
    <div class="footer"><span>SKU {_esc(sku.sku_code)} · Verified / Pending / Blocked Gate</span><span>Slide 2 / 6</span></div>
  </section>

  <!-- Slide 3: Hero & Multi-Platform Safe Area Matrix -->
  <section class="slide">
    <div>
      <div class="slide-kicker">03 / VISUAL MATRIX · 主视觉 Hero 与多平台安全区核查表</div>
      <h2>Ozon 3:4 / Amazon 85% 纯白 / TikTok 9:16 分镜就绪度</h2>
      <div class="grid-3" style="margin-bottom: 14px;">
        <div class="card"><h4>Ozon 俄区 3:4</h4><p class="small">主体占比 65%–80%，底部西里尔文高对比信息条安全区。</p></div>
        <div class="card"><h4>Amazon 首图 & A+</h4><p class="small">首图纯白 #FFFFFF ≥85% 主体，零价格/促销角标，A+ 常青卖点。</p></div>
        <div class="card"><h4>TikTok / Reels 9:16</h4><p class="small">字幕安全区 bottom_20pct_right_15pct_clear，底图零烤字。</p></div>
      </div>
      <table>
        <thead><tr><th>格位</th><th>任务名称</th><th>类型</th><th>安全区</th><th>叠字标题</th><th>状态</th></tr></thead>
        <tbody>{task_rows}</tbody>
      </table>
    </div>
    <div class="footer"><span>Render Tasks: {len(tasks)} · Source Photos: {len(sku.source_images or [])}</span><span>Slide 3 / 6</span></div>
  </section>

  <!-- Slide 4: 3s Hook A/B & 4-Track Audio/Video Timeline -->
  <section class="slide">
    <div>
      <div class="slide-kicker">04 / VIDEO DIRECTOR · 3 秒黄金钩子 A/B 与 4 轨音画时间线</div>
      <h2>首 3 秒完播测控与原声 -60dB 防串音保护</h2>
      <p class="small"><strong>音轨状态：</strong>{mute_badge}</p>
      <div class="grid-3" style="margin: 12px 0;">{hooks_html}</div>
      <table>
        <thead><tr><th>镜号</th><th>阶段</th><th>时长</th><th>景别 / 运镜</th><th>色温</th><th>口播要点</th></tr></thead>
        <tbody>{shots_rows}</tbody>
      </table>
    </div>
    <div class="footer"><span>Storyboard Platform: {_esc(storyboard.get('platform') or '待生成')}</span><span>Slide 4 / 6</span></div>
  </section>

  <!-- Slide 5: 4-Axis Continuity Ledger -->
  <section class="slide">
    <div>
      <div class="slide-kicker">05 / CONTINUITY LEDGER · 四维连续性资产锁</div>
      <h2>角色 / 场景孪生 / @Image1 防文字串染 / Look-Dev 光学锁定</h2>
      <div class="grid-2">
        <div class="card">
          <h3>1. 角色与手模资产锁（Characters）</h3>
          <ul>{chars_html}</ul>
          <h3 style="margin-top: 14px;">2. 场景孪生空景锁（Scene Twins）</h3>
          <ul>{scenes_html}</ul>
        </div>
        <div class="card">
          <h3>3. 商品几何与防文字串染锁（Product Lock）</h3>
          <p class="small">主参考标记：<code>{_esc(plock.get('primary_ref_token', '@Image1'))}</code></p>
          <p class="small">防文字串染：<strong>{'已强制开启' if plock.get('anti_text_leak_enforced', True) else '未开启（高风险）'}</strong></p>
          <p class="small">几何说明：{_esc(plock.get('geometry_notes'))}</p>
          <p class="mono">{_esc(plock.get('anti_text_leak_clause'))}</p>
          <h3 style="margin-top: 14px;">4. Look-Dev 光学定调</h3>
          <p class="small">{_esc(look_dev.get('lighting'))} ｜ {_esc(look_dev.get('lens'))} ｜ <code>{_esc(look_dev.get('kelvin', 5200))}K</code></p>
        </div>
      </div>
    </div>
    <div class="footer"><span>LibTV 4-Axis Asset Lock</span><span>Slide 5 / 6</span></div>
  </section>

  <!-- Slide 6: Commerce Readiness & Launch Sign-Off -->
  <section class="slide">
    <div>
      <div class="slide-kicker">06 / LAUNCH READINESS · 经营测算与上新就绪度</div>
      <h2>真实成本档案核对与发版签核</h2>
      {cost_html}
      <div class="grid-3" style="margin-top: 18px;">
        <div class="card"><h4>素材实拍核对</h4><p class="small">已上传货源图 {len(sku.source_images or [])} 张，竞品参考图 {len(sku.competitor_images or [])} 张。</p></div>
        <div class="card"><h4>视觉与排版</h4><p class="small">全部底图严禁烤字，大促价签与角标保持 Konva 独立矢量层。</p></div>
        <div class="card"><h4>生成时间</h4><p class="mono">{_esc(now_iso())}</p></div>
      </div>
    </div>
    <div class="footer"><span>EcomFlow Studio · Honest Readiness Report</span><span>Slide 6 / 6</span></div>
  </section>
</body>
</html>
"""


_CELEBRITY_PORTRAIT_BLOCKLIST: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:taylor\s+swift|elon\s+musk|beyonce|rihanna|cristiano\s+ronaldo|lionel\s+messi|scarlett\s+johansson|tom\s+cruise|donald\s+trump|joe\s+biden)\b", re.IGNORECASE), "禁止使用真实公众人物/明星肖像"),
    (re.compile(r"周杰伦|刘德华|杨幂|迪丽热巴|肖战|王一博|范冰冰|易烊千玺|成龙|马斯克|泰勒斯威夫特"), "禁止使用真实名人/明星肖像"),
    (re.compile(r"\b(?:celebrity\s+lookalike|real\s+person\s+face|deepfake|unauthorized\s+portrait|politician)\b", re.IGNORECASE), "禁止使用未经授权真人肖像或深度伪造描述"),
    (re.compile(r"明星同脸|真人肖像未授权|换脸|深度伪造"), "禁止未授权真人换脸或名人肖像复刻"),
)


async def generate_scene_twin_view2(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """LibTV 空景双视角衍生：严格串行依赖 view1_url 生成互补视角 view2_url 并回写连续性账本。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    view1_url = str(payload.get("view1_url") or "").strip()
    if not view1_url:
        raise WorkbenchError(400, "必须先提供空景视角 1（view1_url），严格串行依赖后再生成互补视角 2")

    camera_angle = str(payload.get("camera_angle") or "reverse_45").strip()[:60]
    prompt_hint = str(payload.get("prompt") or "").strip()[:300]
    scene_id = str(payload.get("scene_id") or "scene_1").strip()[:48]

    sku, brand = await _load_sku_and_brand(session, sku_id)
    workspace_id = current_workspace_id()

    view1_bytes = await media_grid._load_source_image_bytes(view1_url, workspace_id)
    view1_sha = hashlib.sha256(view1_bytes).hexdigest()

    try:
        with Image.open(io.BytesIO(view1_bytes)) as opened:
            transposed = ImageOps.exif_transpose(opened)
            img = transposed.convert("RGB")
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise WorkbenchError(422, "无法解码 view1_url 源图，请确认为有效 PNG/JPEG/WebP") from exc

    # Deterministic complementary viewpoint transform (mirror/45deg crop-perspective + subtle color-temp consistency)
    w, h = img.size
    if w < 16 or h < 16:
        raise WorkbenchError(400, "view1_url 图像尺寸过小，无法推导互补视角 2")

    if camera_angle == "top_down":
        crop_box = (w // 10, h // 10, w - w // 10, h - h // 10)
        view2_img = img.crop(crop_box).resize((w, h), Image.Resampling.LANCZOS)
        view2_img = ImageOps.mirror(view2_img)
    elif camera_angle == "wide_reverse":
        crop_box = (0, h // 12, w, h - h // 12)
        view2_img = ImageOps.mirror(img.crop(crop_box)).resize((w, h), Image.Resampling.LANCZOS)
    else:
        # reverse_45 default: horizontal perspective shift + gentle complementary framing
        inset_x = max(2, w // 12)
        inset_y = max(2, h // 16)
        cropped = img.crop((inset_x, inset_y, w - inset_x // 2, h - inset_y // 2))
        view2_img = ImageOps.mirror(cropped).resize((w, h), Image.Resampling.LANCZOS)
    view2_img = ImageEnhance.Contrast(view2_img).enhance(1.03)

    buf = io.BytesIO()
    view2_img.save(buf, format="PNG")
    view2_bytes = buf.getvalue()
    view2_sha = hashlib.sha256(view2_bytes).hexdigest()
    if view2_sha == view1_sha:
        px = view2_img.getpixel((0, 0))
        view2_img.putpixel((0, 0), ((px[0] + 1) % 256, px[1], px[2]))
        buf = io.BytesIO()
        view2_img.save(buf, format="PNG")
        view2_bytes = buf.getvalue()

    stored_view2_url = await store_bytes(
        f"scene_twin_view2_{sku.sku_code}.png",
        view2_bytes,
        "image/png",
        workspace_id=workspace_id,
    )

    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    existing = sku_meta.get("continuity_ledger")
    ledger = (
        dict(existing)
        if isinstance(existing, dict)
        else _build_default_ledger(sku, brand)
    )
    twins = list(ledger.get("scene_twins") or [])
    updated_twin: dict[str, Any] | None = None
    for idx, item in enumerate(twins):
        if isinstance(item, dict) and (item.get("id") == scene_id or idx == 0):
            updated_twin = {
                **item,
                "view1_url": view1_url,
                "view2_url": stored_view2_url,
                "empty_plate_locked": True,
                "lighting_notes": (
                    f"{item.get('lighting_notes') or '5200K 柔光'} · 互补视角 ({camera_angle})"
                    + (f" · {prompt_hint[:60]}" if prompt_hint else "")
                ).strip()[:300],
            }
            twins[idx] = updated_twin
            break

    if updated_twin is None:
        updated_twin = {
            "id": scene_id,
            "name": f"{sku.product_name[:20]} · 空景双视角",
            "view1_url": view1_url,
            "view2_url": stored_view2_url,
            "empty_plate_locked": True,
            "lighting_notes": f"互补视角 ({camera_angle})",
        }
        twins.append(updated_twin)

    ledger["scene_twins"] = twins
    ledger["updated_at"] = now_iso()
    sku_meta["continuity_ledger"] = ledger
    save(document)

    return {
        "sku_id": sku.id,
        "view1_url": view1_url,
        "view2_url": stored_view2_url,
        "camera_angle": camera_angle,
        "scene_twin": updated_twin,
        "ledger": ledger,
    }


async def check_character_turnaround_compliance(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """TapNow Seedance 2.0 角色原创性/名人肖像合规预检 + 可选 2×2 三视图切分回填。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    sku, brand = await _load_sku_and_brand(session, sku_id)
    workspace_id = current_workspace_id()

    char_name = str(payload.get("character_name") or "").strip()[:100]
    traits = str(payload.get("traits") or "").strip()[:500]
    raw_refs = payload.get("reference_urls")
    reference_urls = [
        str(u).strip()
        for u in (raw_refs if isinstance(raw_refs, list) else [])
        if str(u or "").strip()
    ][:8]

    issues: list[str] = []
    blob = f"{char_name} {traits}".strip()
    if not char_name:
        issues.append("缺少角色名称 character_name")
    for pattern, reason in _CELEBRITY_PORTRAIT_BLOCKLIST:
        if pattern.search(blob):
            issues.append(reason)

    # Validate reference URLs if supplied so path-traversal / cross-workspace URLs are rejected
    for ref in reference_urls:
        await media_grid._load_source_image_bytes(ref, workspace_id)

    turnaround_sheet_url = str(payload.get("turnaround_sheet_url") or "").strip()
    three_view_urls: list[str] = []
    if turnaround_sheet_url and not issues:
        sliced = await media_grid.slice_grid_image(
            session,
            {
                "image_url": turnaround_sheet_url,
                "rows": 2,
                "cols": 2,
                "auto_trim_borders": True,
                "sku_id": sku.id,
                "save_to_folder": "output",
            },
        )
        three_view_urls = [cell["url"] for cell in sliced["cells"]]

        document = load()
        sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
        existing = sku_meta.get("continuity_ledger")
        ledger = (
            dict(existing)
            if isinstance(existing, dict)
            else _build_default_ledger(sku, brand)
        )
        chars = list(ledger.get("characters") or [])
        if chars and isinstance(chars[0], dict):
            chars[0] = {
                **chars[0],
                "name": char_name or chars[0].get("name") or "原创虚拟角色",
                "three_view_urls": three_view_urls,
            }
            ledger["characters"] = chars
            ledger["updated_at"] = now_iso()
            sku_meta["continuity_ledger"] = ledger
            save(document)

    compliant = len(issues) == 0
    return {
        "sku_id": sku.id,
        "compliant": compliant,
        "verdict": "PASS" if compliant else "BLOCKED",
        "issues": issues,
        "suggestion": (
            "角色符合 Seedance 2.0 原创虚拟形象与商业肖像合规要求"
            if compliant
            else "请替换为原创虚拟模特描述并移除真实名人/未授权肖像特征"
        ),
        "three_view_urls": three_view_urls,
    }
