"""Structured Ozon product-image guardrails.

The source image owns product identity. Competitor images only inform layout.
All copy is rendered later in the safe-area overlay, never by the image model.
"""

from __future__ import annotations

import hashlib
from typing import Any, Iterable

from app.schemas import (
    ProductClaimEvidence,
    ProductImageBrief,
    ReferenceImageBrief,
    SkuVisualPlan,
)
from app.services.translator import translate_overlay

OZON_PROFILE = "ozon_product_image"

OZON_DELIVERY_CHECKS = [
    "产品外观、颜色、材质、结构与比例以货源实拍图为准",
    "竞品图只参考版式、配色和信息层级，不沿用竞品产品造型",
    "每个画面只保留一个产品主体并完整展示",
    "产品约占画面 65%–80%，不裁切关键结构",
    "底图不生成文案，俄文通过安全区图层程序化排版",
    "所有卖点均可追溯到用户提供的产品事实或货源图",
    "不添加不存在的配件、功能、认证、参数或装饰",
    "交付前移除中文乱码、水印、二维码、价格、促销贴纸和平台标识",
]

OZON_PLANNER_RULES = """
[OZON PRODUCT IMAGE PROFILE]
- Treat source images as the sole product-identity authority. Preserve silhouette,
  proportions, colors, materials, construction, logos already present on the product,
  and every visible accessory.
- Treat competitor images only as layout, palette, icon-position and copy-hierarchy
  references. Never transfer a competitor-shaped product or a feature that the source
  product does not have.
- Produce 3:4 vertical commercial product photography. Keep exactly one product
  subject fully visible and occupying roughly 65 to 80 percent of the frame.
- Reserve a clean bottom safe area for deterministic Cyrillic overlays. The base image
  itself must stay free of generated copy, badges, prices, QR codes, watermarks and
  platform marks.
- Claims must be grounded in the supplied selling points or visible source evidence.
  Unknown dimensions, materials, certifications and functions must remain unclaimed.
- Do not invent accessories, decorations, product capabilities or competitor-only
  features.
""".strip()


def dimensions_for_ratio(aspect_ratio: str | None) -> tuple[int, int] | None:
    """Return practical render dimensions without upscaling the current local model."""
    return {
        "1:1": (768, 768),
        "4:3": (1024, 768),
        "3:4": (768, 1024),
        "16:9": (1024, 576),
        "9:16": (576, 1024),
    }.get(str(aspect_ratio or ""))


def _reference_roles(
    source_count: int,
    competitor_count: int,
) -> list[ReferenceImageBrief]:
    roles: list[ReferenceImageBrief] = []
    for index in range(max(0, source_count)):
        roles.append(
            ReferenceImageBrief(
                slot=len(roles) + 1,
                role="product_identity",
                usage="锁定产品外形、结构、比例、颜色、材质与细节",
            )
        )
    for _ in range(max(0, competitor_count)):
        roles.append(
            ReferenceImageBrief(
                slot=len(roles) + 1,
                role="layout_reference",
                usage="仅参考版式、配色、信息层级和图标位置",
            )
        )
    return roles


def _claim_key(text: str) -> str:
    return hashlib.sha1(" ".join(text.lower().split()).encode("utf-8")).hexdigest()


def normalize_claim_evidence(
    selling_points: Iterable[str],
    model_claims: Iterable[ProductClaimEvidence] = (),
) -> list[ProductClaimEvidence]:
    """Merge model evidence with user claims; anything unsupported stays reviewable."""
    provided = {_claim_key(item.claim): item for item in model_claims if item.claim.strip()}
    claims: list[ProductClaimEvidence] = []
    for raw in selling_points:
        claim = " ".join(str(raw).strip().split())
        if not claim:
            continue
        item = provided.get(_claim_key(claim))
        if item is not None:
            claims.append(
                item.model_copy(
                    update={
                        "claim": claim,
                        "evidence": " ".join(item.evidence.split())[:1000],
                        "status": "model_checked" if item.evidence.strip() else "manual_review",
                    }
                )
            )
        else:
            claims.append(
                ProductClaimEvidence(
                    claim=claim,
                    evidence="",
                    status="manual_review",
                )
            )
    seen = {_claim_key(item.claim) for item in claims}
    for item in model_claims:
        key = _claim_key(item.claim)
        if item.claim.strip() and key not in seen:
            claims.append(
                item.model_copy(
                    update={
                        "status": "model_checked" if item.evidence.strip() else "manual_review"
                    }
                )
            )
            seen.add(key)
    return claims


async def _translated_copy(
    product_name: str,
    selling_points: list[str],
) -> tuple[str, list[str]]:
    """Translate unique copy once per plan, not once per render slot."""
    title, _ = await translate_overlay(product_name, "", "ru")
    translated_points: list[str] = []
    for point in selling_points:
        text, _ = await translate_overlay(point, "", "ru")
        translated_points.append(text or point)
    return title or product_name, translated_points


async def apply_ozon_profile(
    plan: SkuVisualPlan,
    *,
    product_name: str,
    selling_points: list[str],
    source_count: int,
    competitor_count: int,
) -> SkuVisualPlan:
    """Apply deterministic Ozon constraints after model planning."""
    if source_count < 1:
        raise ValueError("Ozon 商品图规范要求至少一张自家产品实拍图")

    claims = normalize_claim_evidence(selling_points, plan.claim_evidence)
    translated_title, translated_claims = await _translated_copy(
        product_name,
        [item.claim for item in claims],
    )
    claims = [
        item.model_copy(
            update={
                "localized_claim": (
                    translated_claims[index]
                    if index < len(translated_claims)
                    else item.claim
                )
            }
        )
        for index, item in enumerate(claims)
    ]
    brief = ProductImageBrief(
        profile=OZON_PROFILE,  # type: ignore[arg-type]
        aspect_ratio="3:4",
        product_coverage_min=65,
        product_coverage_max=80,
        single_subject=True,
        copy_mode="safe_area_overlay",
        background="明亮真实的商品使用场景，轻微虚化，不抢夺主体",
        reference_roles=_reference_roles(source_count, competitor_count),
        claims=claims,
        delivery_checks=OZON_DELIVERY_CHECKS,
    )

    approved_claims = [
        item.localized_claim
        for item in claims
        if item.status == "model_checked" and item.localized_claim
    ]
    image_index = 0
    normalized_tasks = []
    prompt_lock = (
        "single product subject, complete silhouette, preserve exact source geometry, "
        "product occupies sixty-five to eighty percent of frame, vertical three by four "
        "composition, clean bottom band reserved for later overlay typesetting"
    )
    for task in plan.tasks:
        if task.task_type == "video":
            title = translated_title
            sub = approved_claims[0] if approved_claims else ""
            safe_area = "none"
            aspect_ratio = "9:16"
            prompt = task.positive_prompt
        else:
            claim = (
                approved_claims[image_index % len(approved_claims)]
                if approved_claims
                else ""
            )
            title = translated_title
            sub = claim
            safe_area = "bottom"
            aspect_ratio = "3:4"
            prompt = f"{task.positive_prompt.rstrip('. ')}, {prompt_lock}"
            image_index += 1
        normalized_tasks.append(
            task.model_copy(
                update={
                    "positive_prompt": prompt[:1800],
                    "safe_area": safe_area,
                    "overlay_copy_title": title,
                    "overlay_copy_sub": sub,
                    "marketplace_profile": OZON_PROFILE,
                    "aspect_ratio": aspect_ratio,
                    "product_brief": brief,
                }
            )
        )

    return plan.model_copy(
        update={
            "tasks": normalized_tasks,
            "marketplace_profile": OZON_PROFILE,
            "claim_evidence": claims,
            "delivery_checks": OZON_DELIVERY_CHECKS,
        }
    )


def profile_to_meta(profile: Any) -> str:
    return OZON_PROFILE if str(profile or "") == OZON_PROFILE else "general"


def approved_localized_claims(
    claims: Iterable[ProductClaimEvidence],
) -> list[str]:
    return [
        item.localized_claim
        for item in claims
        if item.status == "model_checked" and item.localized_claim
    ]
