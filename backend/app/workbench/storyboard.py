"""LibTV Script-to-Shot + Plot Deduction + Single-Shot Re-Shoot + TapNow 3s Hook A/B Lab.

基于当前 SKU 真实卖点、品牌基因与参考规则板，确定性生成可编辑的商业短视频分镜表，
支持 3 秒黄金钩子 A/B 实验室（锁定中段卖点复用）、前后剧情推演桥接镜，以及
非破坏性单镜重拍（严格隔离，绝不改动其他已锁定镜头）。
数据持久化在 `document["sku_meta"][sku.id]["video_storyboard"]`，零表结构迁移。
"""

from __future__ import annotations

import copy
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
        accent = palette.get("accent") or "#E5A93C"
        primary = palette.get("primary") or "#16181D"
        guidelines = str(brand_meta.get("visual_guidelines") or brand.lighting_style or "").strip()
        locks.append(
            {
                "role": "brand_vi",
                "label": f"品牌基因锁 · {brand.name}",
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
        shots.append(
            {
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
        )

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

    return {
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
