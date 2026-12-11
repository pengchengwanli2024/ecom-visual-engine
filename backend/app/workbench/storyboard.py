"""LibTV Script-to-Shot + Plot Deduction + Single-Shot Re-Shoot + TapNow 3s Hook A/B Lab.

基于当前 SKU 真实卖点、品牌基因与参考规则板，确定性生成可编辑的商业短视频分镜表，
支持 3 秒黄金钩子 A/B 实验室（锁定中段卖点复用）、前后剧情推演桥接镜，以及
非破坏性单镜重拍（严格隔离，绝不改动其他已锁定镜头）。
数据持久化在 `document["sku_meta"][sku.id]["video_storyboard"]`，零表结构迁移。
"""

from __future__ import annotations

import copy
import math
import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BrandPreset, SkuProject
from app.workbench.extras import load, save
from app.workbench.service import WorkbenchError
from app.workbench.shape import now_iso
from app.workbench.workspaces import current_workspace_id

ALLOWED_PLATFORMS = {"tiktok", "reels", "ozon_video", "douyin", "amazon_video"}
ALLOWED_DURATIONS = {15, 30}
ALLOWED_PHASES = {"hook", "proof", "demo", "bridge", "cta"}
ALLOWED_STATUSES = {"ready", "deduced", "reshoot_done"}

_PLATFORM_SPECS: dict[str, dict[str, str]] = {
    "tiktok": {
        "label": "TikTok 9:16",
        "aspect_ratio": "9:16",
        "safe_zone": "bottom_20pct_right_15pct_clear",
    },
    "reels": {
        "label": "Reels 9:16",
        "aspect_ratio": "9:16",
        "safe_zone": "bottom_22pct_right_15pct_clear",
    },
    "douyin": {
        "label": "抖音 9:16",
        "aspect_ratio": "9:16",
        "safe_zone": "bottom_20pct_right_14pct_clear",
    },
    "ozon_video": {
        "label": "Ozon 3:4 视频",
        "aspect_ratio": "3:4",
        "safe_zone": "bottom_18pct_clean",
    },
    "amazon_video": {
        "label": "Amazon 16:9 视频",
        "aspect_ratio": "16:9",
        "safe_zone": "bottom_12pct_safe_title",
    },
}

_RESHOOT_SUFFIX_RE = re.compile(r"\s*\|\s*\[Single-Shot Reshoot #\d+\].*$")


def _clamp_kelvin(value: Any, default: int = 5200) -> int:
    if isinstance(value, bool):
        return default
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(2400, min(8500, parsed))


def _kelvin_lighting_mood(kelvin: int) -> str:
    if kelvin <= 3600:
        return f"{kelvin}K warm tungsten cinema key light"
    if kelvin <= 5800:
        return f"{kelvin}K balanced daylight softbox studio lighting"
    return f"{kelvin}K crisp cool tech rim light"


def _infer_platform(raw_platform: Any, marketplace_profile: str) -> str:
    candidate = str(raw_platform or "").strip().lower()
    if candidate in ALLOWED_PLATFORMS:
        return candidate
    mp = (marketplace_profile or "").lower()
    if "ozon" in mp:
        return "ozon_video"
    if "amazon" in mp:
        return "amazon_video"
    return "tiktok"


def _infer_duration(raw_duration: Any) -> int:
    if isinstance(raw_duration, bool):
        return 15
    try:
        val = int(raw_duration)
    except (TypeError, ValueError):
        return 15
    return 30 if val >= 25 else 15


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


def _build_asset_locks(
    sku: SkuProject,
    sku_meta: dict[str, Any],
    brand: BrandPreset | None,
    brand_meta: dict[str, Any],
    *,
    camera_body: str,
    lens: str,
    lighting_kelvin: int,
) -> list[dict[str, str]]:
    locks: list[dict[str, str]] = []
    material_note = str(sku_meta.get("product_material_features") or "").strip()
    locks.append(
        {
            "role": "product_dna",
            "label": f"主体商品锁真 · {sku.sku_code}",
            "rule": (
                f"所有镜头严格锁定「{sku.product_name}」的几何轮廓、结构接口与材质纹理"
                + (f"（材质特征：{material_note[:100]}）" if material_note else "")
            ),
            "never_use_for": "禁止商品外观变形、比例漂移、虚构接口或烤死底图乱码文字",
        }
    )

    for idx, raw_rule in enumerate((sku_meta.get("reference_rules") or [])[:6]):
        if not isinstance(raw_rule, dict):
            continue
        role_label = str(raw_rule.get("role") or f"参考规则 #{idx + 1}").strip()
        attach_when = str(raw_rule.get("attach_when") or "按参考规则板要求挂载参考图").strip()
        never_use = str(raw_rule.get("never_use_for") or "严禁抄袭竞品文案与水印").strip()
        locks.append(
            {
                "role": "reference_rule",
                "label": f"参考板约束 · {role_label[:36]}",
                "rule": attach_when[:180],
                "never_use_for": never_use[:180],
            }
        )

    if brand is not None:
        palette = brand.color_palette or {}
        accent = palette.get("accent") or "#2563EB"
        primary = palette.get("primary") or "#111315"
        guidelines = str(brand_meta.get("visual_guidelines") or brand.lighting_style or "").strip()
        locks.append(
            {
                "role": "brand_vi",
                "label": f"品牌套件锁 · {brand.name}",
                "rule": (
                    f"色板锁定主色 {primary} / 强调色 {accent}"
                    + (f"，视觉规范：{guidelines[:100]}" if guidelines else "")
                ),
                "never_use_for": str(
                    brand.negative_prompts or "禁止混入违背品牌调性的杂乱道具或廉价霓虹光"
                )[:180],
            }
        )

    locks.append(
        {
            "role": "lighting_lock",
            "label": f"光学与色温连续性 · {lighting_kelvin}K",
            "rule": f"全片统一 {camera_body} + {lens} 光学质感与 {lighting_kelvin}K 主光色温，确保跨镜剪辑无跳变",
            "never_use_for": "禁止单镜无故切换色温或突变景深风格",
        }
    )
    return locks


def _build_hooks_ab(
    product_name: str,
    selling_points: list[str],
    *,
    camera_body: str,
    lens: str,
    lighting_kelvin: int,
) -> list[dict[str, Any]]:
    sp1 = selling_points[0]
    sp2 = selling_points[1] if len(selling_points) > 1 else sp1
    sp3 = selling_points[2] if len(selling_points) > 2 else sp2
    mood = _kelvin_lighting_mood(lighting_kelvin)

    return [
        {
            "id": "hook_a",
            "variant": "A",
            "label": "钩子 A · 痛点反差",
            "angle": "痛点反差钩子",
            "duration_sec": 3,
            "opening_visual": (
                f"前 1.2s 呈现日常痛点对比，随后快速切入「{product_name}」利落登场解决「{sp1}」，"
                f"{camera_body} + {lens}, {mood}。"
            ),
            "voiceover": f"还在忍受老款麻烦？看「{product_name}」3 秒解决「{sp1}」痛点！",
            "on_screen_text": f"别再将就｜{sp1[:14]}",
            "expected_ctr_lift": "+28% ~ +35% 首3秒完播（估算基准）",
            "reuse_middle_shots": True,
        },
        {
            "id": "hook_b",
            "variant": "B",
            "label": "钩子 B · 微距质感",
            "angle": "微距质感钩子",
            "duration_sec": 3,
            "opening_visual": (
                f"极近微距扫光划过「{product_name}」核心工艺与细节纹理，聚焦「{sp2}」，"
                f"浅景深高质感高光，{camera_body} + {lens}, {mood}。"
            ),
            "voiceover": f"拉近看一眼这质感——「{product_name}」把「{sp2}」做到了极致。",
            "on_screen_text": f"细节控必看｜{sp2[:14]}",
            "expected_ctr_lift": "+22% ~ +30% 停留时长（估算基准）",
            "reuse_middle_shots": True,
        },
        {
            "id": "hook_c",
            "variant": "C",
            "label": "钩子 C · 结果利益",
            "angle": "结果利益钩子",
            "duration_sec": 3,
            "opening_visual": (
                f"开场直接给到「{product_name}」使用后的高满意度结果画面，清晰兑现「{sp3}」，"
                f"自然生活动线入画，{camera_body} + {lens}, {mood}。"
            ),
            "voiceover": f"一次到位体验「{sp3}」，这就是「{product_name}」成为复购爆款的原因。",
            "on_screen_text": f"实测省心｜{sp3[:14]}",
            "expected_ctr_lift": "+25% ~ +34% 点击转化（估算基准）",
            "reuse_middle_shots": True,
        },
    ]


def _compile_shot_prompt(
    *,
    product_name: str,
    scene_desc: str,
    aspect_ratio: str,
    shot_size: str,
    camera_movement: str,
    camera_body: str,
    lens: str,
    aperture: str,
    lighting_kelvin: int,
    brand_lighting: str = "",
    custom_brief: str = "",
) -> str:
    parts = [
        f"Commercial e-commerce product shot of {product_name}",
        scene_desc,
        f"Framing: {shot_size}, Camera Motion: {camera_movement}",
        f"Optics: {camera_body}, {lens}, {aperture}, {_kelvin_lighting_mood(lighting_kelvin)}",
        f"Aspect ratio {aspect_ratio}, strict product geometry lock, clean subtitle safe area, no burned-in text, no watermark",
    ]
    if brand_lighting:
        parts.append(f"Brand lighting reference: {brand_lighting[:90]}")
    if custom_brief:
        parts.append(f"Creative brief: {custom_brief[:140]}")
    return ". ".join(parts)


def _build_default_shots(
    *,
    product_name: str,
    selling_points: list[str],
    hooks_ab: list[dict[str, Any]],
    duration_sec: int,
    aspect_ratio: str,
    safe_zone: str,
    camera_body: str,
    lens: str,
    lighting_kelvin: int,
    brand_lighting: str,
    custom_brief: str,
) -> list[dict[str, Any]]:
    sp1 = selling_points[0]
    sp2 = selling_points[1] if len(selling_points) > 1 else sp1
    sp3 = selling_points[2] if len(selling_points) > 2 else sp2
    hook_a = hooks_ab[0]

    if duration_sec == 30:
        specs = [
            ("hook", 3, "ECU 极特写", "fast push-in settle", "f/2.0", hook_a["opening_visual"], hook_a["voiceover"]),
            (
                "proof",
                5,
                "CU 特写",
                "slow macro dolly right",
                "f/2.8",
                f"Close-up visual proof highlighting {sp1}, crisp material fidelity",
                f"核心卖点一：{sp1}，细节一眼可见，拒绝虚标。",
            ),
            (
                "demo",
                6,
                "MS 中景",
                "smooth 35deg product orbit",
                "f/2.8",
                f"Real-world hands-on usage demonstration of {sp2} in an uncluttered lifestyle scene",
                f"真实上手演示：{sp2}，日常高频使用顺手稳当。",
            ),
            (
                "proof",
                6,
                "MCU 中近景",
                "gentle crane tilt-up",
                "f/2.8",
                f"Side-by-side structural and texture verification for {sp3}",
                f"结构与材质实拍核验：{sp3}，细节经得起放大检视。",
            ),
            (
                "demo",
                5,
                "MS 生活场景",
                "slow tracking pull-back",
                "f/4.0",
                f"Complete daily ritual context showing {product_name} blending naturally into target space",
                f"放进真实生活与工作桌面，{product_name} 即拿即用。",
            ),
            (
                "cta",
                5,
                "MS 英雄构图",
                "locked hero hold with subtle rim gleam",
                "f/4.0",
                f"Clean hero packshot of {product_name} with generous negative space for overlay title and CTA",
                f"点击下方了解「{product_name}」完整规格与发货保障。",
            ),
        ]
    else:
        specs = [
            ("hook", 3, "ECU 极特写", "fast push-in settle", "f/2.0", hook_a["opening_visual"], hook_a["voiceover"]),
            (
                "proof",
                3,
                "CU 特写",
                "slow macro dolly right",
                "f/2.8",
                f"Close-up visual proof highlighting {sp1}, crisp material fidelity",
                f"核心卖点实证：{sp1}，质感与结构清晰可辨。",
            ),
            (
                "demo",
                3,
                "MS 中景",
                "smooth 35deg product orbit",
                "f/2.8",
                f"Hands-on lifestyle demonstration of {sp2} in clean natural daylight",
                f"真实场景演示：{sp2}，上手即享高效率体验。",
            ),
            (
                "proof",
                3,
                "MCU 中近景",
                "gentle tilt-up reveal",
                "f/2.8",
                f"Detail craft reveal proving {sp3} with controlled specular highlights",
                f"工艺细节再验证：{sp3}，耐用与颜值兼得。",
            ),
            (
                "cta",
                3,
                "MS 英雄构图",
                "locked hero pull-back",
                "f/4.0",
                f"Hero packshot of {product_name} on clean studio plinth with generous safe area",
                f"立即锁定「{product_name}」，点击查看详情与规格。",
            ),
        ]

    shots: list[dict[str, Any]] = []
    for idx, (phase, dur, shot_size, move, aperture, scene_desc, voiceover) in enumerate(specs, start=1):
        shots.append(
            {
                "id": f"shot_{idx}",
                "shot_no": idx,
                "phase": phase,
                "duration_sec": dur,
                "shot_size": shot_size,
                "camera_movement": move,
                "camera_body": camera_body,
                "lens": lens,
                "aperture": aperture,
                "lighting_kelvin": lighting_kelvin,
                "visual_prompt": _compile_shot_prompt(
                    product_name=product_name,
                    scene_desc=scene_desc,
                    aspect_ratio=aspect_ratio,
                    shot_size=shot_size,
                    camera_movement=move,
                    camera_body=camera_body,
                    lens=lens,
                    aperture=aperture,
                    lighting_kelvin=lighting_kelvin,
                    brand_lighting=brand_lighting,
                    custom_brief=custom_brief if idx in {1, 2} else "",
                ),
                "voiceover": voiceover,
                "subtitle_safe_zone": safe_zone,
                "status": "ready",
                "reshoot_count": 0,
                "director_note": custom_brief[:160] if (custom_brief and idx == 1) else "",
            }
        )
    return shots


def _sanitize_storyboard(raw: dict[str, Any], existing: dict[str, Any] | None = None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise WorkbenchError(400, "storyboard 必须为对象")
    base = existing if isinstance(existing, dict) else {}
    platform = _infer_platform(raw.get("platform") or base.get("platform"), "")
    spec = _PLATFORM_SPECS[platform]
    duration_sec = _infer_duration(raw.get("duration_sec") or base.get("duration_sec") or 15)
    camera_body = str(raw.get("camera_body") or base.get("camera_body") or "Arricam LT").strip()[:80]
    lens = str(raw.get("lens") or base.get("lens") or "Cooke S4 50mm").strip()[:80]
    lighting_kelvin = _clamp_kelvin(raw.get("lighting_kelvin", base.get("lighting_kelvin", 5200)))

    raw_hooks = raw.get("hooks_ab")
    if not isinstance(raw_hooks, list):
        raw_hooks = base.get("hooks_ab") if isinstance(base.get("hooks_ab"), list) else []
    hooks_ab: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_hooks[:6]):
        if not isinstance(item, dict):
            continue
        variant_letter = str(item.get("variant") or chr(65 + idx)).strip()[:4] or chr(65 + idx)
        hook_id = str(item.get("id") or f"hook_{variant_letter.lower()}").strip()[:40]
        hooks_ab.append(
            {
                "id": hook_id,
                "variant": variant_letter,
                "label": str(item.get("label") or f"钩子 {variant_letter}").strip()[:80],
                "angle": str(item.get("angle") or "开场钩子").strip()[:60],
                "duration_sec": max(1, min(10, int(item.get("duration_sec") or 3)))
                if not isinstance(item.get("duration_sec"), bool)
                else 3,
                "opening_visual": str(item.get("opening_visual") or "").strip()[:400],
                "voiceover": str(item.get("voiceover") or "").strip()[:300],
                "on_screen_text": str(item.get("on_screen_text") or "").strip()[:120],
                "expected_ctr_lift": str(item.get("expected_ctr_lift") or "").strip()[:80],
                "reuse_middle_shots": bool(item.get("reuse_middle_shots", True)),
            }
        )

    raw_shots = raw.get("shots")
    if not isinstance(raw_shots, list):
        raw_shots = base.get("shots") if isinstance(base.get("shots"), list) else []
    shots: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_shots[:24], start=1):
        if not isinstance(item, dict):
            continue
        phase = str(item.get("phase") or "demo").strip().lower()
        if phase not in ALLOWED_PHASES:
            phase = "demo"
        status = str(item.get("status") or "ready").strip().lower()
        if status not in ALLOWED_STATUSES:
            status = "ready"
        raw_dur = item.get("duration_sec", 3)
        shot_dur = 3 if isinstance(raw_dur, bool) else max(1, min(20, int(raw_dur or 3)))
        raw_reshoot = item.get("reshoot_count", 0)
        reshoot_count = 0 if isinstance(raw_reshoot, bool) else max(0, int(raw_reshoot or 0))
        shot_entry: dict[str, Any] = {
            "id": str(item.get("id") or f"shot_{idx}").strip()[:48],
            "shot_no": idx,
            "phase": phase,
            "duration_sec": shot_dur,
            "shot_size": str(item.get("shot_size") or "MS 中景").strip()[:60],
            "camera_movement": str(item.get("camera_movement") or "slow push in").strip()[:100],
            "camera_body": str(item.get("camera_body") or camera_body).strip()[:80],
            "lens": str(item.get("lens") or lens).strip()[:80],
            "aperture": str(item.get("aperture") or "f/2.8").strip()[:20],
            "lighting_kelvin": _clamp_kelvin(item.get("lighting_kelvin", lighting_kelvin)),
            "visual_prompt": str(item.get("visual_prompt") or "").strip()[:1200],
            "voiceover": str(item.get("voiceover") or "").strip()[:400],
            "subtitle_safe_zone": str(item.get("subtitle_safe_zone") or spec["safe_zone"]).strip()[:80],
            "status": status,
            "reshoot_count": reshoot_count,
            "director_note": str(item.get("director_note") or "").strip()[:400],
        }
        for opt_key, max_len in (
            ("head_frame_url", 500),
            ("tail_frame_url", 500),
            ("sound_sfx", 200),
            ("lighting_mood", 160),
        ):
            if item.get(opt_key):
                shot_entry[opt_key] = str(item[opt_key]).strip()[:max_len]
        shots.append(shot_entry)

    raw_locks = raw.get("asset_locks")
    if not isinstance(raw_locks, list):
        raw_locks = base.get("asset_locks") if isinstance(base.get("asset_locks"), list) else []
    asset_locks: list[dict[str, str]] = []
    for item in raw_locks[:16]:
        if isinstance(item, str) and item.strip():
            asset_locks.append(
                {
                    "role": "custom",
                    "label": "资产锁",
                    "rule": item.strip()[:200],
                    "never_use_for": "",
                }
            )
        elif isinstance(item, dict):
            asset_locks.append(
                {
                    "role": str(item.get("role") or "custom").strip()[:40],
                    "label": str(item.get("label") or "资产锁").strip()[:80],
                    "rule": str(item.get("rule") or "").strip()[:240],
                    "never_use_for": str(item.get("never_use_for") or "").strip()[:240],
                }
            )

    hook_ids = [h["id"] for h in hooks_ab]
    requested_active = str(raw.get("active_hook_id") or base.get("active_hook_id") or "").strip()
    active_hook_id = (
        requested_active
        if requested_active in hook_ids
        else (hook_ids[0] if hook_ids else "hook_a")
    )

    result: dict[str, Any] = {
        "id": str(raw.get("id") or base.get("id") or f"sb_{uuid.uuid4().hex[:10]}").strip()[:48],
        "platform": platform,
        "aspect_ratio": str(raw.get("aspect_ratio") or spec["aspect_ratio"]).strip()[:16],
        "duration_sec": duration_sec,
        "camera_body": camera_body,
        "lens": lens,
        "lighting_kelvin": lighting_kelvin,
        "custom_brief": str(raw.get("custom_brief") or base.get("custom_brief") or "").strip()[:400],
        "active_hook_id": active_hook_id,
        "hooks_ab": hooks_ab,
        "shots": shots,
        "asset_locks": asset_locks,
        "updated_at": now_iso(),
    }
    raw_breakdown = raw.get("breakdown")
    if isinstance(raw_breakdown, dict):
        result["breakdown"] = copy.deepcopy(raw_breakdown)
    elif isinstance(base.get("breakdown"), dict):
        result["breakdown"] = copy.deepcopy(base["breakdown"])

    raw_timeline = raw.get("timeline")
    if isinstance(raw_timeline, dict):
        result["timeline"] = _sanitize_timeline_payload(
            raw_timeline,
            shots=shots,
            default_safe_zone=spec["safe_zone"],
            default_lang="en",
        )
    elif isinstance(base.get("timeline"), dict):
        result["timeline"] = _sanitize_timeline_payload(
            base["timeline"],
            shots=shots,
            default_safe_zone=spec["safe_zone"],
            default_lang="en",
        )
    return result


async def get_sku_storyboard(session: AsyncSession, sku_id: str) -> dict[str, Any]:
    sku, _brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    meta = (document.get("sku_meta") or {}).get(sku.id) or {}
    return {
        "sku_id": sku.id,
        "storyboard": meta.get("video_storyboard"),
    }


async def generate_or_save_storyboard(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")
    sku, brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    existing = sku_meta.get("video_storyboard")

    if isinstance(payload.get("storyboard"), dict):
        storyboard = _sanitize_storyboard(payload["storyboard"], existing)
        sku_meta["video_storyboard"] = storyboard
        save(document)
        return {"sku_id": sku.id, "storyboard": storyboard}

    raw_platform = payload.get("platform")
    if raw_platform is not None and str(raw_platform).strip().lower() not in ALLOWED_PLATFORMS:
        raise WorkbenchError(
            400,
            "platform 仅支持 tiktok / reels / ozon_video / douyin / amazon_video",
        )
    platform = _infer_platform(raw_platform, str(sku_meta.get("marketplace_profile") or ""))
    spec = _PLATFORM_SPECS[platform]
    duration_sec = _infer_duration(payload.get("duration_sec", 15))
    camera_body = str(payload.get("camera_body") or "Arricam LT").strip()[:80] or "Arricam LT"
    default_lens = (brand.camera_lens if brand and brand.camera_lens else "Cooke S4 50mm")
    lens = str(payload.get("lens") or default_lens).strip()[:80] or "Cooke S4 50mm"
    lighting_kelvin = _clamp_kelvin(payload.get("lighting_kelvin", 5200))
    custom_brief = str(payload.get("custom_brief") or "").strip()[:400]

    brand_meta = (document.get("brand_meta") or {}).get(brand.id, {}) if brand else {}
    selling_points = [
        str(sp).strip() for sp in (sku.selling_points or []) if str(sp).strip()
    ] or ["核心材质与工艺质感", "日常高频使用便利性", "结构细节与耐用保障"]

    hooks_ab = _build_hooks_ab(
        sku.product_name,
        selling_points,
        camera_body=camera_body,
        lens=lens,
        lighting_kelvin=lighting_kelvin,
    )
    shots = _build_default_shots(
        product_name=sku.product_name,
        selling_points=selling_points,
        hooks_ab=hooks_ab,
        duration_sec=duration_sec,
        aspect_ratio=spec["aspect_ratio"],
        safe_zone=spec["safe_zone"],
        camera_body=camera_body,
        lens=lens,
        lighting_kelvin=lighting_kelvin,
        brand_lighting=(brand.lighting_style or "") if brand else "",
        custom_brief=custom_brief,
    )
    asset_locks = _build_asset_locks(
        sku,
        sku_meta,
        brand,
        brand_meta,
        camera_body=camera_body,
        lens=lens,
        lighting_kelvin=lighting_kelvin,
    )

    storyboard = {
        "id": f"sb_{uuid.uuid4().hex[:10]}",
        "platform": platform,
        "aspect_ratio": spec["aspect_ratio"],
        "duration_sec": duration_sec,
        "camera_body": camera_body,
        "lens": lens,
        "lighting_kelvin": lighting_kelvin,
        "custom_brief": custom_brief,
        "active_hook_id": hooks_ab[0]["id"],
        "hooks_ab": hooks_ab,
        "shots": shots,
        "asset_locks": asset_locks,
        "updated_at": now_iso(),
    }
    if isinstance(sku_meta.get("video_breakdown"), dict):
        storyboard["breakdown"] = copy.deepcopy(sku_meta["video_breakdown"])
    sku_meta["video_storyboard"] = storyboard
    save(document)
    return {"sku_id": sku.id, "storyboard": storyboard}


async def deduce_storyboard_shot(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """LibTV 剧情推演：围绕锚点镜头向前或向后插入继承光学/色温连续性的桥接过渡镜。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")
    anchor_shot_id = str(payload.get("anchor_shot_id") or "").strip()
    direction = str(payload.get("direction") or "").strip().lower()
    director_hint = str(payload.get("director_hint") or "").strip()[:300]

    if not anchor_shot_id:
        raise WorkbenchError(400, "请提供锚点镜头 anchor_shot_id")
    if direction not in {"before", "after"}:
        raise WorkbenchError(400, "direction 必须为 'before' 或 'after'")

    sku, _brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    storyboard = sku_meta.get("video_storyboard")
    if not isinstance(storyboard, dict) or not isinstance(storyboard.get("shots"), list):
        raise WorkbenchError(404, "该商品尚未生成短视频分镜表，请先生成分镜")

    shots: list[dict[str, Any]] = [copy.deepcopy(s) for s in storyboard["shots"]]
    anchor_idx = next(
        (idx for idx, s in enumerate(shots) if str(s.get("id")) == anchor_shot_id),
        None,
    )
    if anchor_idx is None:
        raise WorkbenchError(404, f"未找到锚点镜头 {anchor_shot_id}")

    anchor = shots[anchor_idx]
    camera_body = str(anchor.get("camera_body") or storyboard.get("camera_body") or "Arricam LT")
    lens = str(anchor.get("lens") or storyboard.get("lens") or "Cooke S4 50mm")
    aperture = str(anchor.get("aperture") or "f/2.8")
    lighting_kelvin = _clamp_kelvin(anchor.get("lighting_kelvin", storyboard.get("lighting_kelvin", 5200)))
    safe_zone = str(anchor.get("subtitle_safe_zone") or "bottom_20pct_right_15pct_clear")
    aspect_ratio = str(storyboard.get("aspect_ratio") or "9:16")

    if direction == "before":
        neighbor = shots[anchor_idx - 1] if anchor_idx > 0 else None
        bridge_desc = (
            f"Continuity lead-in bridge before shot #{anchor['shot_no']} ({anchor.get('phase')})"
            + (f", smoothly matching out of shot #{neighbor['shot_no']}" if neighbor else "")
            + (f", director hint: {director_hint}" if director_hint else "")
        )
        shot_size = "MCU 前置铺垫中近景"
        camera_movement = "smooth match-cut push-in"
        voiceover = (
            f"过渡铺垫：{director_hint}"
            if director_hint
            else f"顺着动作自然切入「{sku.product_name}」下一处焦点。"
        )
        note = director_hint or f"向第 {anchor['shot_no']} 镜前置推演过渡"
    else:
        neighbor = shots[anchor_idx + 1] if anchor_idx + 1 < len(shots) else None
        bridge_desc = (
            f"Continuity follow-through bridge after shot #{anchor['shot_no']} ({anchor.get('phase')})"
            + (f", seamlessly leading into shot #{neighbor['shot_no']}" if neighbor else "")
            + (f", director hint: {director_hint}" if director_hint else "")
        )
        shot_size = "CU 动作承接特写"
        camera_movement = "seamless match-cut pull-out"
        voiceover = (
            f"动作承接：{director_hint}"
            if director_hint
            else f"承接上一镜光影与动线，延续「{sku.product_name}」视觉质感。"
        )
        note = director_hint or f"承接第 {anchor['shot_no']} 镜向后推演转场"

    deduced_shot: dict[str, Any] = {
        "id": f"shot_bridge_{uuid.uuid4().hex[:6]}",
        "shot_no": 0,
        "phase": "bridge",
        "duration_sec": 2,
        "shot_size": shot_size,
        "camera_movement": camera_movement,
        "camera_body": camera_body,
        "lens": lens,
        "aperture": aperture,
        "lighting_kelvin": lighting_kelvin,
        "visual_prompt": _compile_shot_prompt(
            product_name=sku.product_name,
            scene_desc=bridge_desc,
            aspect_ratio=aspect_ratio,
            shot_size=shot_size,
            camera_movement=camera_movement,
            camera_body=camera_body,
            lens=lens,
            aperture=aperture,
            lighting_kelvin=lighting_kelvin,
        ),
        "voiceover": voiceover,
        "subtitle_safe_zone": safe_zone,
        "status": "deduced",
        "reshoot_count": 0,
        "director_note": note,
    }

    insert_at = anchor_idx if direction == "before" else anchor_idx + 1
    shots.insert(insert_at, deduced_shot)
    for new_no, item in enumerate(shots, start=1):
        item["shot_no"] = new_no

    updated_storyboard = {
        **storyboard,
        "shots": shots,
        "updated_at": now_iso(),
    }
    sku_meta["video_storyboard"] = updated_storyboard
    save(document)
    return {
        "sku_id": sku.id,
        "storyboard": updated_storyboard,
        "deduced_shot": deduced_shot,
    }


async def reshoot_storyboard_shot(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """LibTV 单镜重拍：仅重编译指定 shot_id 的光学参数与导演备注，严格保证其他镜头零变动。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")
    shot_id = str(payload.get("shot_id") or "").strip()
    director_note = str(payload.get("director_note") or "").strip()[:400]
    if not shot_id:
        raise WorkbenchError(400, "请提供目标镜头 shot_id")
    if not director_note:
        raise WorkbenchError(400, "请填写单镜重拍的导演修改要求 director_note")

    sku, _brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    storyboard = sku_meta.get("video_storyboard")
    if not isinstance(storyboard, dict) or not isinstance(storyboard.get("shots"), list):
        raise WorkbenchError(404, "该商品尚未生成短视频分镜表，请先生成分镜")

    shots: list[dict[str, Any]] = [copy.deepcopy(s) for s in storyboard["shots"]]
    target_idx = next(
        (idx for idx, s in enumerate(shots) if str(s.get("id")) == shot_id),
        None,
    )
    if target_idx is None:
        raise WorkbenchError(404, f"未找到目标镜头 {shot_id}")

    target = shots[target_idx]
    new_camera = str(payload.get("camera_body") or "").strip()[:80]
    new_lens = str(payload.get("lens") or "").strip()[:80]
    if new_camera:
        target["camera_body"] = new_camera
    if new_lens:
        target["lens"] = new_lens
    if payload.get("lighting_kelvin") is not None:
        if isinstance(payload.get("lighting_kelvin"), bool):
            raise WorkbenchError(400, "lighting_kelvin 必须为有效色温整数")
        try:
            int(payload["lighting_kelvin"])
        except (TypeError, ValueError) as exc:
            raise WorkbenchError(400, "lighting_kelvin 必须为有效色温整数") from exc
        target["lighting_kelvin"] = _clamp_kelvin(payload["lighting_kelvin"])

    next_count = int(target.get("reshoot_count") or 0) + 1
    target["reshoot_count"] = next_count
    target["status"] = "reshoot_done"
    target["director_note"] = director_note

    base_prompt = _RESHOOT_SUFFIX_RE.sub("", str(target.get("visual_prompt") or "")).strip()
    reshoot_directive = (
        f"[Single-Shot Reshoot #{next_count}] "
        f"Camera: {target['camera_body']}, Lens: {target['lens']}, "
        f"Lighting: {target['lighting_kelvin']}K ({_kelvin_lighting_mood(int(target['lighting_kelvin']))}), "
        f"Director Note: {director_note}"
    )
    target["visual_prompt"] = f"{base_prompt} | {reshoot_directive}" if base_prompt else reshoot_directive

    updated_storyboard = {
        **storyboard,
        "shots": shots,
        "updated_at": now_iso(),
    }
    sku_meta["video_storyboard"] = updated_storyboard
    save(document)
    return {
        "sku_id": sku.id,
        "storyboard": updated_storyboard,
        "updated_shot": target,
    }


def _parse_decibel(value: Any, *, default: float = -60.0) -> float:
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise WorkbenchError(400, "original_audio_decibel 必须为有效分贝数值")
    parsed = float(value)
    if not math.isfinite(parsed):
        raise WorkbenchError(400, "original_audio_decibel 必须为有限数值")
    return max(-120.0, min(12.0, parsed))


def _format_db(val: float) -> int | float:
    return int(val) if float(val).is_integer() else round(val, 1)


def _parse_nonneg_sec(value: Any, default: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    parsed = float(value)
    if not math.isfinite(parsed) or parsed < 0:
        return default
    return round(parsed, 2)


def _parse_pos_sec(value: Any, default: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    parsed = float(value)
    if not math.isfinite(parsed) or parsed <= 0:
        return default
    return round(min(120.0, parsed), 2)


def _init_default_storyboard_for_sku(
    sku: SkuProject,
    sku_meta: dict[str, Any],
    brand: BrandPreset | None,
    brand_meta: dict[str, Any],
    *,
    duration_sec: int = 15,
) -> dict[str, Any]:
    platform = _infer_platform(None, str(sku_meta.get("marketplace_profile") or ""))
    spec = _PLATFORM_SPECS[platform]
    norm_dur = _infer_duration(duration_sec)
    camera_body = "Arricam LT"
    lens = (brand.camera_lens if brand and brand.camera_lens else "Cooke S4 50mm")
    lighting_kelvin = 5200
    selling_points = [
        str(sp).strip() for sp in (sku.selling_points or []) if str(sp).strip()
    ] or ["核心材质与工艺质感", "日常高频使用便利性", "结构细节与耐用保障"]
    hooks_ab = _build_hooks_ab(
        sku.product_name,
        selling_points,
        camera_body=camera_body,
        lens=lens,
        lighting_kelvin=lighting_kelvin,
    )
    shots = _build_default_shots(
        product_name=sku.product_name,
        selling_points=selling_points,
        hooks_ab=hooks_ab,
        duration_sec=norm_dur,
        aspect_ratio=spec["aspect_ratio"],
        safe_zone=spec["safe_zone"],
        camera_body=camera_body,
        lens=lens,
        lighting_kelvin=lighting_kelvin,
        brand_lighting=(brand.lighting_style or "") if brand else "",
        custom_brief="",
    )
    asset_locks = _build_asset_locks(
        sku,
        sku_meta,
        brand,
        brand_meta,
        camera_body=camera_body,
        lens=lens,
        lighting_kelvin=lighting_kelvin,
    )
    return {
        "id": f"sb_{uuid.uuid4().hex[:10]}",
        "platform": platform,
        "aspect_ratio": spec["aspect_ratio"],
        "duration_sec": norm_dur,
        "camera_body": camera_body,
        "lens": lens,
        "lighting_kelvin": lighting_kelvin,
        "custom_brief": "",
        "active_hook_id": hooks_ab[0]["id"],
        "hooks_ab": hooks_ab,
        "shots": shots,
        "asset_locks": asset_locks,
        "updated_at": now_iso(),
    }


def _build_four_axis_breakdown(
    *,
    source_ref: str,
    notes: str,
    duration_sec: int,
    product_name: str,
    selling_points: list[str],
    brand_lens: str,
) -> dict[str, Any]:
    sp1 = selling_points[0]
    sp2 = selling_points[1] if len(selling_points) > 1 else sp1
    sp3 = selling_points[2] if len(selling_points) > 2 else sp2
    notes_hint = notes[:120] if notes else f"参考竞品结构拆解「{product_name}」"

    # Allocate beat timings cleanly across duration_sec (4 beats for <=20s, 5 beats for >20s)
    if duration_sec > 20:
        hook_end = min(3, max(2, duration_sec // 8))
        rem = duration_sec - hook_end
        seg = rem // 4
        cuts = [
            (0, hook_end, "hook"),
            (hook_end, hook_end + seg, "proof"),
            (hook_end + seg, hook_end + seg * 2, "demo"),
            (hook_end + seg * 2, hook_end + seg * 3, "proof"),
            (hook_end + seg * 3, duration_sec, "cta"),
        ]
    else:
        hook_end = min(3, max(2, duration_sec // 4))
        rem = max(3, duration_sec - hook_end)
        s1 = max(1, rem // 3)
        s2 = max(1, (rem - s1) // 2)
        cuts = [
            (0, hook_end, "hook"),
            (hook_end, hook_end + s1, "proof"),
            (hook_end + s1, hook_end + s1 + s2, "demo"),
            (hook_end + s1 + s2, duration_sec, "cta"),
        ]

    narrative_beats: list[dict[str, Any]] = []
    camera_choreography: list[dict[str, Any]] = []
    action_segments: list[dict[str, Any]] = []
    audio_cues: list[dict[str, Any]] = []

    beat_templates = {
        "hook": (
            "首 3 秒痛点视觉反差钩子",
            f"在首 3 秒用强对比画面引出「{product_name}」并直击「{sp1}」",
            "0-3s 痛点对比 + 动作悬念",
            "ECU 极特写",
            "fast push-in settle",
            f"{brand_lens} f/2.0 浅景深聚焦主体高光",
            "hard whip-cut",
            f"手持快速切入呈现「{product_name}」核心亮点动作",
            f"与日常低效旧物对比，突出「{sp1}」",
            124,
            f"别再为老问题头疼！看「{product_name}」3 秒解决「{sp1}」。",
            "清脆机械咔嗒声 + 短促上升 whoosh",
            "high",
        ),
        "proof": (
            "核心卖点微距实证",
            f"近景/微距拆解「{sp1}」与「{sp3}」材质结构，零夸张实拍证明",
            "微距材质质感 + 参数可视化",
            "CU 微距特写",
            "slow macro dolly right",
            "85mm Macro f/2.8 锁定材质纹理与边缘高光",
            "match-cut dissolve",
            f"指尖轻触与旋转展示「{product_name}」关键部件工艺",
            f"聚焦核心结构细节，实证「{sp3}」",
            108,
            f"拉近看真实材质与结构：{sp1}，细节一眼可见。",
            "细腻金属/材质触碰环境音（压低至 -24dB）",
            "medium",
        ),
        "demo": (
            "真实高频使用场景演示",
            f"完整上手演示「{sp2}」在真实生活/工作桌面中的自然动线",
            "第一视角手部操作 + 结果立现",
            "MS 中景",
            "smooth 35deg product orbit",
            f"{brand_lens} f/2.8 自然生活窗光",
            "action match-cut",
            f"连贯完成「{product_name}」开机/操作/出结果三步演示",
            f"真实桌面道具陪衬，突出「{sp2}」",
            112,
            f"真实场景实测演示：{sp2}，每天高频使用顺手稳当。",
            "自然操作结果提示音",
            "medium-high",
        ),
        "cta": (
            "英雄构图定格与转化收口",
            f"干净留白安全区定格「{product_name}」完整形态，承接独立矢量标题与 CTA",
            "英雄定格 + 清晰利益点收口",
            "MS 英雄构图",
            "locked hero pull-back",
            f"{brand_lens} f/4.0 全主体清晰锐利",
            "clean hold fade",
            f"「{product_name}」定格主视觉，留足底部/右侧安全区",
            f"配套清单与包装盒自然入画（参考拆解：{notes_hint[:48]}）",
            104,
            f"立即查看「{product_name}」完整规格与发货保障。",
            "轻柔收尾和弦",
            "resolve",
        ),
    }

    for idx, (start_s, end_s, phase) in enumerate(cuts, start=1):
        (
            beat_title,
            visual_goal,
            hook_mech,
            shot_size,
            movement,
            lens_hint,
            transition,
            subject_action,
            prop_interaction,
            bpm,
            vo_cue,
            sfx,
            music_energy,
        ) = beat_templates[phase]
        if idx == 4 and phase == "proof":
            beat_title = "二段细节与耐用性复核"
            visual_goal = f"围绕「{sp3}」补充侧面结构与材质实拍，消除买家顾虑"
            vo_cue = f"再看耐用与做工细节：{sp3}，长效使用同样稳固。"

        narrative_beats.append(
            {
                "index": idx,
                "start_sec": start_s,
                "end_sec": end_s,
                "phase": phase,
                "beat_title": beat_title,
                "visual_goal": visual_goal,
                "hook_mechanism": hook_mech,
            }
        )
        camera_choreography.append(
            {
                "beat_index": idx,
                "shot_size": shot_size,
                "movement": movement,
                "lens_hint": lens_hint,
                "transition": transition,
            }
        )
        action_segments.append(
            {
                "beat_index": idx,
                "subject_action": subject_action,
                "prop_interaction": prop_interaction,
                "pacing_bpm": bpm,
            }
        )
        audio_cues.append(
            {
                "beat_index": idx,
                "voiceover_cue": vo_cue,
                "sfx": sfx,
                "music_energy": music_energy,
                "original_audio_decibel": -60,
            }
        )

    return {
        "source_ref": source_ref,
        "notes": notes,
        "duration_sec": duration_sec,
        "narrative_beats": narrative_beats,
        "camera_choreography": camera_choreography,
        "action_segments": action_segments,
        "audio_cues": audio_cues,
        "analyzed_at": now_iso(),
    }


async def breakdown_competitor_video(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """LibTV 竞品爆款视频四维拉片（叙事节拍 / 运镜编排 / 动作切分 / 音频提示）并可选合并进分镜表。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    source_ref = str(payload.get("source_ref") or "").strip()[:500]
    notes = str(payload.get("notes") or "").strip()[:1000]
    if not source_ref and not notes:
        raise WorkbenchError(400, "请提供竞品视频链接/描述 source_ref 或拆解说明 notes")

    raw_dur = payload.get("duration_sec", 15)
    if raw_dur is None:
        duration_sec = 15
    elif isinstance(raw_dur, bool):
        raise WorkbenchError(400, "duration_sec 必须为 5 到 60 之间的整数")
    else:
        try:
            duration_sec = max(5, min(60, int(raw_dur)))
        except (TypeError, ValueError) as exc:
            raise WorkbenchError(400, "duration_sec 必须为 5 到 60 之间的整数") from exc

    merge_into_storyboard = bool(payload.get("merge_into_storyboard", False))

    sku, brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    brand_meta = (document.get("brand_meta") or {}).get(brand.id, {}) if brand else {}

    selling_points = [
        str(sp).strip() for sp in (sku.selling_points or []) if str(sp).strip()
    ] or ["核心材质与工艺质感", "日常高频使用便利性", "结构细节与耐用保障"]
    brand_lens = (brand.camera_lens if brand and brand.camera_lens else "Cooke S4 50mm")

    breakdown = _build_four_axis_breakdown(
        source_ref=source_ref,
        notes=notes,
        duration_sec=duration_sec,
        product_name=sku.product_name,
        selling_points=selling_points,
        brand_lens=brand_lens,
    )
    sku_meta["video_breakdown"] = breakdown

    existing = sku_meta.get("video_storyboard")
    storyboard: dict[str, Any] | None = (
        copy.deepcopy(existing) if isinstance(existing, dict) else None
    )

    if merge_into_storyboard:
        if storyboard is None:
            storyboard = _init_default_storyboard_for_sku(
                sku,
                sku_meta,
                brand,
                brand_meta,
                duration_sec=duration_sec,
            )
        camera_body = str(storyboard.get("camera_body") or "Arricam LT")
        lens = str(storyboard.get("lens") or brand_lens)
        lighting_kelvin = _clamp_kelvin(storyboard.get("lighting_kelvin", 5200))
        aspect_ratio = str(storyboard.get("aspect_ratio") or "9:16")
        platform = _infer_platform(storyboard.get("platform"), str(sku_meta.get("marketplace_profile") or ""))
        safe_zone = _PLATFORM_SPECS[platform]["safe_zone"]
        brand_lighting = (brand.lighting_style or "") if brand else ""

        merged_shots: list[dict[str, Any]] = []
        existing_shots = storyboard.get("shots") if isinstance(storyboard.get("shots"), list) else []
        for idx, beat in enumerate(breakdown["narrative_beats"]):
            cam = breakdown["camera_choreography"][idx]
            act = breakdown["action_segments"][idx]
            aud = breakdown["audio_cues"][idx]
            prev_shot = existing_shots[idx] if idx < len(existing_shots) and isinstance(existing_shots[idx], dict) else {}
            shot_id = str(prev_shot.get("id") or f"shot_{idx + 1}")
            dur = max(1, int(beat["end_sec"] - beat["start_sec"]))
            scene_desc = (
                f"{beat['visual_goal']}; Action: {act['subject_action']}; "
                f"Props: {act['prop_interaction']}; Transition: {cam['transition']}"
            )
            merged_shots.append(
                {
                    "id": shot_id,
                    "shot_no": idx + 1,
                    "phase": beat["phase"] if beat["phase"] in ALLOWED_PHASES else "demo",
                    "duration_sec": dur,
                    "shot_size": cam["shot_size"],
                    "camera_movement": cam["movement"],
                    "camera_body": str(prev_shot.get("camera_body") or camera_body),
                    "lens": str(prev_shot.get("lens") or lens),
                    "aperture": str(prev_shot.get("aperture") or "f/2.8"),
                    "lighting_kelvin": _clamp_kelvin(prev_shot.get("lighting_kelvin", lighting_kelvin)),
                    "visual_prompt": _compile_shot_prompt(
                        product_name=sku.product_name,
                        scene_desc=scene_desc,
                        aspect_ratio=aspect_ratio,
                        shot_size=cam["shot_size"],
                        camera_movement=cam["movement"],
                        camera_body=str(prev_shot.get("camera_body") or camera_body),
                        lens=str(prev_shot.get("lens") or lens),
                        aperture=str(prev_shot.get("aperture") or "f/2.8"),
                        lighting_kelvin=_clamp_kelvin(prev_shot.get("lighting_kelvin", lighting_kelvin)),
                        brand_lighting=brand_lighting,
                        custom_brief=notes[:140] if idx == 0 else "",
                    ),
                    "voiceover": aud["voiceover_cue"],
                    "subtitle_safe_zone": str(prev_shot.get("subtitle_safe_zone") or safe_zone),
                    "status": str(prev_shot.get("status") or "ready"),
                    "reshoot_count": int(prev_shot.get("reshoot_count") or 0),
                    "director_note": f"[4-Axis Breakdown] {beat['beat_title']} · {cam['transition']}",
                }
            )
        storyboard["shots"] = merged_shots
        storyboard["breakdown"] = breakdown
        storyboard["updated_at"] = now_iso()
        sku_meta["video_storyboard"] = storyboard
    elif storyboard is not None:
        storyboard["breakdown"] = breakdown
        storyboard["updated_at"] = now_iso()
        sku_meta["video_storyboard"] = storyboard

    save(document)
    return {
        "sku_id": sku.id,
        "breakdown": breakdown,
        "merged": merge_into_storyboard,
        "storyboard": storyboard,
    }


def _sanitize_timeline_payload(
    payload: dict[str, Any],
    *,
    shots: list[dict[str, Any]],
    default_safe_zone: str,
    default_lang: str,
) -> dict[str, Any]:
    raw_mute = payload.get("mute_enforced", True)
    if raw_mute is None:
        mute_enforced = True
    elif not isinstance(raw_mute, bool):
        raise WorkbenchError(400, "mute_enforced 必须为布尔值")
    else:
        mute_enforced = raw_mute

    parsed_db = _parse_decibel(payload.get("original_audio_decibel"), default=-60.0)
    if mute_enforced:
        enforced_db = min(-60.0, parsed_db)
    else:
        enforced_db = parsed_db
    original_audio_decibel = _format_db(enforced_db)

    subtitle_safe_zone = (
        str(payload.get("subtitle_safe_zone") or default_safe_zone).strip()[:80]
        or default_safe_zone
    )

    # Auto-build aligned tracks from shots whenever a track is omitted
    cursor = 0.0
    default_video: list[dict[str, Any]] = []
    default_vo: list[dict[str, Any]] = []
    default_sub: list[dict[str, Any]] = []
    for idx, shot in enumerate(shots, start=1):
        sid = str(shot.get("id") or f"shot_{idx}")
        dur = float(shot.get("duration_sec") or 3)
        vo_text = str(shot.get("voiceover") or "").strip()
        default_video.append(
            {
                "id": f"v{idx}",
                "shot_id": sid,
                "label": f"镜 #{shot.get('shot_no', idx)} {shot.get('phase', 'shot')}",
                "start_sec": round(cursor, 2),
                "duration_sec": dur,
                "original_audio_decibel": original_audio_decibel,
            }
        )
        default_vo.append(
            {
                "id": f"vo{idx}",
                "shot_id": sid,
                "text": vo_text,
                "lang": default_lang,
                "voice_id": "voice_warm_neutral_01",
                "start_sec": round(cursor, 2),
                "duration_sec": dur,
                "gain_db": 0,
            }
        )
        default_sub.append(
            {
                "id": f"sub{idx}",
                "shot_id": sid,
                "text": vo_text,
                "start_sec": round(cursor, 2),
                "duration_sec": dur,
                "safe_zone": str(shot.get("subtitle_safe_zone") or subtitle_safe_zone),
            }
        )
        cursor += dur

    total_default_dur = round(cursor, 2) if cursor > 0 else 15.0

    raw_video = payload.get("video_track")
    if isinstance(raw_video, list):
        video_track: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_video[:48], start=1):
            if not isinstance(item, dict):
                continue
            clip_db = _parse_decibel(
                item.get("original_audio_decibel"),
                default=float(original_audio_decibel),
            )
            if mute_enforced:
                clip_db = min(-60.0, clip_db)
            video_track.append(
                {
                    "id": str(item.get("id") or f"v{idx}").strip()[:48],
                    "shot_id": str(item.get("shot_id") or "").strip()[:48],
                    "label": str(item.get("label") or f"视频轨 #{idx}").strip()[:100],
                    "start_sec": _parse_nonneg_sec(item.get("start_sec"), 0.0),
                    "duration_sec": _parse_pos_sec(item.get("duration_sec"), 3.0),
                    "original_audio_decibel": _format_db(clip_db),
                    "locked": bool(item.get("locked", False)),
                }
            )
    else:
        video_track = default_video

    raw_vo = payload.get("voiceover_track")
    if isinstance(raw_vo, list):
        voiceover_track: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_vo[:48], start=1):
            if not isinstance(item, dict):
                continue
            vo_entry: dict[str, Any] = {
                "id": str(item.get("id") or f"vo{idx}").strip()[:48],
                "shot_id": str(item.get("shot_id") or "").strip()[:48],
                "text": str(item.get("text") or "").strip()[:400],
                "lang": str(item.get("lang") or default_lang).strip()[:16],
                "voice_id": str(item.get("voice_id") or "voice_warm_neutral_01").strip()[:80],
                "start_sec": _parse_nonneg_sec(item.get("start_sec"), 0.0),
                "duration_sec": _parse_pos_sec(item.get("duration_sec"), 3.0),
                "gain_db": _format_db(_parse_decibel(item.get("gain_db"), default=0.0)),
            }
            if item.get("audio_url"):
                vo_entry["audio_url"] = str(item["audio_url"]).strip()[:500]
            voiceover_track.append(vo_entry)
    else:
        voiceover_track = default_vo

    raw_music = payload.get("music_track")
    if isinstance(raw_music, list):
        music_track: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_music[:24], start=1):
            if not isinstance(item, dict):
                continue
            entry: dict[str, Any] = {
                "id": str(item.get("id") or f"bgm{idx}").strip()[:48],
                "label": str(item.get("label") or "Minimal Studio Pulse").strip()[:100],
                "start_sec": _parse_nonneg_sec(item.get("start_sec"), 0.0),
                "duration_sec": _parse_pos_sec(item.get("duration_sec"), total_default_dur),
                "gain_db": _format_db(_parse_decibel(item.get("gain_db"), default=-16.0)),
                "ducking_enabled": bool(item.get("ducking_enabled", True)),
            }
            if isinstance(item.get("bpm"), (int, float)) and not isinstance(item.get("bpm"), bool):
                entry["bpm"] = max(40, min(220, int(item["bpm"])))
            if item.get("audio_url"):
                entry["audio_url"] = str(item["audio_url"]).strip()[:500]
            music_track.append(entry)
    else:
        music_track = [
            {
                "id": "bgm1",
                "label": "Minimal Studio Pulse",
                "start_sec": 0,
                "duration_sec": total_default_dur,
                "gain_db": -16,
            }
        ]

    raw_sub = payload.get("subtitle_track")
    if isinstance(raw_sub, list):
        subtitle_track: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_sub[:64], start=1):
            if not isinstance(item, dict):
                continue
            subtitle_track.append(
                {
                    "id": str(item.get("id") or f"sub{idx}").strip()[:48],
                    "shot_id": str(item.get("shot_id") or "").strip()[:48],
                    "text": str(item.get("text") or "").strip()[:300],
                    "start_sec": _parse_nonneg_sec(item.get("start_sec"), 0.0),
                    "duration_sec": _parse_pos_sec(item.get("duration_sec"), 3.0),
                    "safe_zone": str(item.get("safe_zone") or subtitle_safe_zone).strip()[:80],
                }
            )
    else:
        subtitle_track = default_sub

    max_end = max(
        [
            total_default_dur,
            *(
                float(c["start_sec"]) + float(c["duration_sec"])
                for track in (video_track, voiceover_track, music_track, subtitle_track)
                for c in track
            ),
        ]
    )

    return {
        "video_track": video_track,
        "voiceover_track": voiceover_track,
        "music_track": music_track,
        "subtitle_track": subtitle_track,
        "original_audio_decibel": original_audio_decibel,
        "mute_enforced": mute_enforced,
        "subtitle_safe_zone": subtitle_safe_zone,
        "total_duration_sec": round(max_end, 2),
        "updated_at": now_iso(),
    }


async def save_storyboard_timeline(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """保存 4 轨音画时间线（V1 视频 / A1 多语配音 / A2 背景音乐 / T1 字幕），强制执行 -60dB 原声静音保护。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    sku, brand = await _load_sku_and_brand(session, sku_id)
    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    brand_meta = (document.get("brand_meta") or {}).get(brand.id, {}) if brand else {}

    existing = sku_meta.get("video_storyboard")
    if isinstance(existing, dict):
        storyboard = copy.deepcopy(existing)
    else:
        storyboard = _init_default_storyboard_for_sku(sku, sku_meta, brand, brand_meta)

    platform = _infer_platform(storyboard.get("platform"), str(sku_meta.get("marketplace_profile") or ""))
    default_safe_zone = _PLATFORM_SPECS[platform]["safe_zone"]
    default_lang = str(sku_meta.get("target_lang") or "en").strip().lower()
    shots = [s for s in (storyboard.get("shots") or []) if isinstance(s, dict)]

    raw_timeline = payload["timeline"] if isinstance(payload.get("timeline"), dict) else payload
    timeline = _sanitize_timeline_payload(
        raw_timeline,
        shots=shots,
        default_safe_zone=default_safe_zone,
        default_lang=default_lang,
    )

    storyboard["timeline"] = timeline
    storyboard["updated_at"] = now_iso()
    sku_meta["video_storyboard"] = storyboard
    save(document)
    return {
        "sku_id": sku.id,
        "timeline": timeline,
        "storyboard": storyboard,
    }
