import asyncio

import pytest
from pydantic import ValidationError

from app.services import ozon_product_image, vlm_planner
from app.services.comfy_client import build_parameterized_workflow
from app.services.image_geometry import outpaint_plan
from app.schemas import (
    ImageTransform,
    ProductClaimEvidence,
    ProductImageBrief,
    TaskSpec,
    TextLayer,
)


def test_ozon_profile_enriches_tasks_without_putting_copy_into_base_prompt(
    monkeypatch,
) -> None:
    async def fake_translate(title: str, _sub: str, lang: str) -> tuple[str, str]:
        assert lang == "ru"
        return f"RU:{title}", ""

    monkeypatch.setattr(ozon_product_image, "translate_overlay", fake_translate)
    base = vlm_planner.build_offline_visual_plan(
        "压蒜器",
        ["不锈钢压板", "易清洗"],
        {"lighting_style": "soft daylight", "camera_lens": "85mm"},
    )

    plan = asyncio.run(
        ozon_product_image.apply_ozon_profile(
            base,
            product_name="压蒜器",
            selling_points=["不锈钢压板", "易清洗"],
            source_count=2,
            competitor_count=1,
        )
    )

    assert plan.marketplace_profile == "ozon_product_image"
    assert plan.delivery_checks
    assert [item.role for item in plan.tasks[0].product_brief.reference_roles] == [
        "product_identity",
        "product_identity",
        "layout_reference",
    ]
    assert len(plan.claim_evidence) == 2
    assert all(item.status == "manual_review" for item in plan.claim_evidence)
    assert all(task.marketplace_profile == "ozon_product_image" for task in plan.tasks)
    assert all(task.aspect_ratio == "3:4" for task in plan.tasks if task.task_type != "video")
    assert all(task.safe_area == "bottom" for task in plan.tasks if task.task_type != "video")
    assert all(
        "sixty-five to eighty percent" in task.positive_prompt
        for task in plan.tasks
        if task.task_type != "video"
    )
    assert all('"' not in task.positive_prompt for task in plan.tasks)
    assert plan.tasks[0].overlay_copy_title == "RU:压蒜器"
    assert plan.tasks[0].overlay_copy_sub == ""
    assert plan.claim_evidence[0].localized_claim == "RU:不锈钢压板"


def test_ozon_profile_requires_a_source_image() -> None:
    base = vlm_planner.build_offline_visual_plan("杯", ["耐用"], {})

    with pytest.raises(ValueError, match="至少一张自家产品实拍图"):
        asyncio.run(
            ozon_product_image.apply_ozon_profile(
                base,
                product_name="杯",
                selling_points=["耐用"],
                source_count=0,
                competitor_count=1,
            )
        )


def test_generic_task_payload_stays_backward_compatible() -> None:
    task = TaskSpec(
        task_type="main",
        title="主图",
        positive_prompt="clean product photograph",
        safe_area="left",
        overlay_copy_title="标题",
        overlay_copy_sub="副标题",
    )

    assert task.marketplace_profile == "general"
    assert task.aspect_ratio is None
    assert task.product_brief is None
    assert task.text_layers == []


def test_editable_text_layers_are_structured_and_roundtrip() -> None:
    layer = TextLayer(
        id="headline",
        role="title",
        text="Новый продукт",
        x=24,
        y=700,
        width=360,
        font_size=42,
        font_weight=800,
        fill="#F8FAFC",
        align="center",
        rotation=-3,
    )
    task = TaskSpec(
        task_type="main",
        title="主图",
        positive_prompt="clean product photograph",
        safe_area="bottom",
        overlay_copy_title="Новый продукт",
        overlay_copy_sub="",
        aspect_ratio="3:4",
        text_layers=[layer],
    )

    restored = TaskSpec.model_validate(task.model_dump())

    assert restored.text_layers[0].text == "Новый продукт"
    assert restored.text_layers[0].align == "center"
    assert restored.text_layers[0].rotation == -3


def test_image_transform_is_persisted_with_task() -> None:
    transform = ImageTransform(
        offset_x=-18,
        offset_y=22,
        zoom=1.35,
        flip_x=True,
        brightness=0.12,
        contrast=14,
        saturation=0.2,
    )
    task = TaskSpec(
        task_type="scene",
        title="场景",
        positive_prompt="clean lifestyle product scene",
        safe_area="right",
        overlay_copy_title="标题",
        overlay_copy_sub="副标题",
        image_transform=transform,
    )

    restored = TaskSpec.model_validate(task.model_dump())

    assert restored.image_transform is not None
    assert restored.image_transform.zoom == 1.35
    assert restored.image_transform.flip_x is True
    assert restored.image_transform.contrast == 14


def test_product_image_brief_rejects_invalid_coverage() -> None:
    with pytest.raises(ValidationError):
        ProductImageBrief(product_coverage_min=-1)


def test_only_approved_localized_claims_can_reach_overlay_copy() -> None:
    claims = [
        ProductClaimEvidence(
            claim="不锈钢压板",
            localized_claim="Нержавеющая сталь",
            status="manual_review",
        ),
        ProductClaimEvidence(
            claim="易清洗",
            localized_claim="Легко мыть",
            evidence="压板可水洗",
            status="model_checked",
        ),
    ]

    assert ozon_product_image.approved_localized_claims(claims) == ["Легко мыть"]


def test_comfy_workflow_accepts_vertical_dimensions() -> None:
    workflow = build_parameterized_workflow(
        "wf_relight_main",
        image_path="source.png",
        prompt="single product",
        width=768,
        height=1024,
    )

    assert workflow["3"]["inputs"]["width"] == 768
    assert workflow["3"]["inputs"]["height"] == 1024


def test_inpaint_workflow_uses_staged_mask_and_preserves_ratio() -> None:
    workflow = build_parameterized_workflow(
        "wf_inpaint",
        image_path="render.png",
        mask_path="mask.png",
        prompt="restore the selected region",
        width=768,
        height=1024,
    )

    assert workflow["2"]["inputs"]["image"] == "render.png"
    assert workflow["10"]["inputs"]["image"] == "mask.png"
    assert workflow["6"]["class_type"] == "VAEEncodeForInpaint"
    assert workflow["6"]["inputs"]["mask"] == ["10", 0]
    assert workflow["3"]["inputs"]["width"] == 768
    assert workflow["3"]["inputs"]["height"] == 1024


def test_outpaint_plan_expands_the_short_axis() -> None:
    portrait = outpaint_plan(768, 768, "3:4")
    wide = outpaint_plan(1024, 768, "1:1")

    assert (portrait["output_width"], portrait["output_height"]) == (768, 1024)
    assert portrait["left"] + portrait["right"] == 0
    assert portrait["top"] + portrait["bottom"] == 256
    assert (wide["output_width"], wide["output_height"]) == (768, 768)
    assert wide["top"] + wide["bottom"] == 192


def test_outpaint_workflow_binds_padding_and_without_cropping() -> None:
    workflow = build_parameterized_workflow(
        "wf_outpaint",
        image_path="render.png",
        prompt="extend product scene",
        width=768,
        height=768,
        left=0,
        top=128,
        right=0,
        bottom=128,
    )

    assert workflow["3"]["inputs"]["crop"] == "disabled"
    assert workflow["11"]["class_type"] == "ImagePadForOutpaint"
    assert workflow["11"]["inputs"]["top"] == 128
    assert workflow["11"]["inputs"]["bottom"] == 128
    assert workflow["6"]["inputs"]["pixels"] == ["11", 0]
    assert workflow["6"]["inputs"]["mask"] == ["11", 1]
