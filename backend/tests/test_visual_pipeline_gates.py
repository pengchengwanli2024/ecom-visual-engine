"""Failure-path evidence for visual review gates and the locked video policy."""

from __future__ import annotations

import base64
from pathlib import Path

import pytest

from app.config import get_settings
from app.services.visual_pipeline import (
    EXISTING_PRODUCT_FIELDS,
    VIDEO_COMMERCE_UNLOCKED,
    VisualContractError,
    apply_product_projection,
    artifact_row,
    assert_folder_media_allowed,
    build_production_checklist,
    content_sha256,
    digest,
    document_artifact_columns,
    evaluate_review_gate,
    inspect_media_artifact,
    is_confirmed_image_reference,
    is_video_reference,
    media_reference_kind,
    plan_platform_image_set,
    planning_enqueue_ids,
    receive_prep_package,
    video_serverless_capability,
)

IMAGE_SHA = "ab" * 32
OTHER_SHA = "cd" * 32
UGC_SHA = "ef" * 32


def _image(**overrides):
    payload = {
        "url": "https://cdn.example/source.png",
        "label": "货源图",
        "evidence_class": "product_evidence",
        "media_role": "original",
        "media_kind": "image",
        "content_sha256": IMAGE_SHA,
        "rights_status": "self_owned",
        "rights_evidence": "自有实拍，见拍摄记录 2026-11-17",
    }
    payload.update(overrides)
    return payload


def _check(ident: str, sha: str = IMAGE_SHA, state: str = "PASS", evidence=None):
    if evidence is None:
        evidence = [{"ref": ident, "sha256": sha}]
    return {"id": ident, "state": state, "evidence": evidence}


def _passing_gate(**overrides):
    payload = {
        "decision": "reviewed",
        "checks": [
            _check("product_evidence"),
            _check("media_rights"),
            _check("image_set"),
            _check("video_isolation"),
        ],
        "artifacts": [_image()],
    }
    payload.update(overrides)
    return payload


def _listing_package(image_refs):
    preview = "a" * 64
    return {
        "schema": "commerce-private-listing-package-v1",
        "expected_preview_sha256": preview,
        "platform_submission": "not_performed",
        "external_execution_allowed": False,
        "preflight": {
            "schema": "commerce-listing-preparation-v1",
            "preview_sha256": preview,
            "external_execution_allowed": False,
            "target": {"platform": "ozon", "store_ref": "ozon-shop", "market": "RU"},
            "checks": [{"id": "media", "status": "prepared", "label": "图片"}],
            "payload": {
                "fields": {
                    "sku": "SKU-1",
                    "title": "沥水架",
                    "description": "这段描述不是产品证据",
                    "category_id": "17028922",
                    "price": "199.00",
                    "currency": "RUB",
                    "quantity": 20,
                    "image_refs": image_refs,
                },
                "language": "ru",
                "fulfillment": "FBO",
                "rules_ref": "ozon-photo-3-4",
                "attributes": [
                    {"name": "材质", "value": "不锈钢", "source_ref": "货源图 v1"},
                ],
            },
        },
    }


def test_gate_rejection_is_recorded_on_an_otherwise_complete_package():
    result = evaluate_review_gate(_passing_gate(decision="rejected"))
    assert result["accepted"] is False
    assert result["code"] == "gate_rejected"
    assert result["status"] == "FAIL"
    assert result["executable"] is False
    assert result["external_execution_allowed"] is False
    assert result["commerce_video_unlocked"] is False
    assert result["qc_final_acceptance_replaced"] is False
    assert result["video_enqueued"] is False


def test_pass_without_sha256_is_insufficient_evidence():
    result = evaluate_review_gate(
        _passing_gate(
            checks=[
                _check("product_evidence", evidence=[]),
                _check("media_rights"),
                _check("image_set"),
                _check("video_isolation"),
            ]
        )
    )
    assert result["accepted"] is False
    assert result["code"] == "insufficient_evidence"
    assert result["status"] == "HOLD"
    assert any(item["reason"] == "insufficient_evidence" for item in result["issues"])


def test_authorized_rights_without_proof_are_a_rights_gap():
    result = evaluate_review_gate(
        _passing_gate(
            artifacts=[
                _image(rights_status="authorized", rights_evidence=""),
            ]
        )
    )
    assert result["accepted"] is False
    assert result["code"] == "rights_gap"
    assert result["status"] == "HOLD"
    assert result["executable"] is False


def test_reference_only_cannot_pass_the_rights_gate():
    result = evaluate_review_gate(
        _passing_gate(artifacts=[_image(rights_status="reference_only", rights_evidence="")])
    )
    assert result["accepted"] is False
    assert result["code"] == "rights_gap"
    assert result["status"] == "HOLD"
    assert result["executable"] is False


def test_video_in_product_evidence_fails_closed():
    result = evaluate_review_gate(
        _passing_gate(
            artifacts=[
                _image(
                    url="https://cdn.example/clip.mp4",
                    evidence_class="product_evidence",
                    media_role="original",
                    media_kind="video",
                )
            ]
        )
    )
    assert result["accepted"] is False
    assert result["code"] == "video_pollutes_product_evidence"
    assert result["status"] == "FAIL"
    assert result["video_enqueued"] is False


def test_video_bytes_declared_as_product_image_fail():
    raw = b"\x00\x00\x00\x18ftypisom" + b"\x00" * 8
    artifact, issues = inspect_media_artifact(
        _image(
            media_kind="image",
            content_sha256=content_sha256(raw),
            content_base64=base64.b64encode(raw).decode(),
        )
    )
    assert artifact["media_kind"] == "video"
    assert issues[0]["code"] == "video_pollutes_product_evidence"


def test_real_ugc_and_ai_ads_cannot_share_bytes_or_product_evidence():
    shared = _passing_gate(
        artifacts=[
            _image(
                url="https://cdn.example/ugc.mp4",
                evidence_class="real_ugc",
                media_role="original",
                media_kind="video",
                content_sha256=UGC_SHA,
                rights_status="unknown",
                rights_evidence="",
            ),
            _image(
                url="https://cdn.example/ad.mp4",
                evidence_class="ai_ad",
                media_role="generated",
                media_kind="video",
                content_sha256=UGC_SHA,
                rights_status="unknown",
                rights_evidence="",
            ),
        ]
    )
    collided = evaluate_review_gate(shared)
    assert collided["code"] == "media_class_collision"
    assert collided["accepted"] is False

    separated = evaluate_review_gate(
        _passing_gate(
            decision="hold",
            checks=[],
            artifacts=[
                _image(
                    url="https://cdn.example/ugc.mp4",
                    evidence_class="real_ugc",
                    media_role="original",
                    media_kind="video",
                    content_sha256=UGC_SHA,
                    rights_status="unknown",
                    rights_evidence="",
                ),
                _image(
                    url="https://cdn.example/ad.mp4",
                    evidence_class="ai_ad",
                    media_role="generated",
                    media_kind="video",
                    content_sha256=OTHER_SHA,
                    rights_status="unknown",
                    rights_evidence="",
                ),
            ],
        )
    )
    assert separated["code"] != "media_class_collision"
    classes = {item["evidence_class"] for item in separated["artifacts"]}
    assert classes == {"real_ugc", "ai_ad"}
    assert "product_evidence" not in classes


def test_ai_ad_cannot_be_registered_as_original_product_evidence():
    result = evaluate_review_gate(
        _passing_gate(
            artifacts=[
                _image(evidence_class="ai_ad", media_role="original", media_kind="image")
            ]
        )
    )
    assert result["accepted"] is False
    assert result["code"] == "ai_ad_not_product_evidence"


def test_complete_gate_stays_non_executable_and_does_not_unlock_video():
    result = evaluate_review_gate(_passing_gate())
    assert result["accepted"] is True
    assert result["code"] == "gate_recorded"
    assert result["executable"] is False
    assert result["commerce_video_unlocked"] is False
    assert result["qc_final_acceptance_replaced"] is False
    assert result["independently_verified"] is False
    assert "content_sha256" not in result
    assert result["executable"] is False
    row = artifact_row(result["artifacts"][0])
    assert row["content_sha256"] == IMAGE_SHA
    assert row["rights_status"] == "self_owned"
    assert row["rights_evidence"]
    assert row["evidence_class"] == "product_evidence"
    assert row["meta_json"]["content_sha256"] == IMAGE_SHA


def test_hash_mismatch_is_rejected():
    raw = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8
    with pytest.raises(VisualContractError) as caught:
        inspect_media_artifact(
            _image(content_sha256=OTHER_SHA, content_base64=base64.b64encode(raw).decode())
        )
    assert caught.value.code == "evidence_image_hash_mismatch"


def test_listing_prep_package_projects_only_existing_product_fields():
    projection = receive_prep_package(
        _listing_package(["https://cdn.example/source.png"])
    )
    product = projection["product"]
    assert set(product) <= EXISTING_PRODUCT_FIELDS
    assert product["sku_code"] == "SKU-1"
    assert product["product_name"] == "沥水架"
    assert product["source_images"] == ["https://cdn.example/source.png"]
    assert product["selling_points"] == ["不锈钢"]
    assert product["claim_evidence"][0]["evidence"] == "货源图 v1"
    assert product["claim_evidence"][0]["status"] == "manual_review"
    assert product["marketplace_profile"] == "ozon_product_image"
    assert product["target_lang"] == "ru"
    assert "price" not in product
    assert "description" not in product
    assert projection["ignored_listing_fields"] == [
        "description",
        "category_id",
        "price",
        "currency",
        "quantity",
    ]
    assert projection["video_enqueued"] is False
    assert projection["commerce_video_unlocked"] is False
    assert projection["external_execution_allowed"] is False
    assert projection["qc_final_acceptance_replaced"] is False


def test_listing_prep_package_rejects_video_refs():
    with pytest.raises(VisualContractError) as caught:
        receive_prep_package(_listing_package(["https://cdn.example/clip.mp4"]))
    assert caught.value.code == "video_pollutes_product_evidence"


def test_visual_prep_package_rejects_unknown_fields():
    with pytest.raises(VisualContractError) as caught:
        receive_prep_package(
            {
                "schema": "visual-prep-package-v1",
                "product": {"product_name": "杯", "price": "10"},
            }
        )
    assert caught.value.code == "prep_package_unknown_field"


def test_changed_prep_package_hash_is_rejected():
    package = _listing_package(["https://cdn.example/source.png"])
    package["expected_preview_sha256"] = "b" * 64
    with pytest.raises(VisualContractError) as caught:
        receive_prep_package(package)
    assert caught.value.code == "listing_preview_changed"


def test_platform_image_set_excludes_video_and_publication():
    plan = plan_platform_image_set("ozon_ru", 6)
    assert plan["profile_id"] == "ozon_product_image"
    assert plan["marketplace_profile"] == "ozon_product_image"
    assert plan["aspect_ratio"] == "3:4"
    assert (plan["width"], plan["height"]) == (768, 1024)
    assert plan["set_size"] == 6
    assert plan["publication_approved"] is False
    assert plan["generation_authorized"] is False
    assert plan["executable"] is False
    assert plan["video_included"] is False
    assert {slot["task_type"] for slot in plan["slots"]} <= {"main", "scene", "detail"}
    assert all(slot["task_type"] != "video" for slot in plan["slots"])
    with pytest.raises(VisualContractError) as size_error:
        plan_platform_image_set("ozon_product_image", 4)
    assert size_error.value.code == "creative_image_set_size_invalid"
    with pytest.raises(VisualContractError) as ratio_error:
        plan_platform_image_set("ozon_product_image", 6, "1:1")
    assert ratio_error.value.code == "creative_image_platform_ratio_invalid"
    with pytest.raises(VisualContractError) as bool_error:
        plan_platform_image_set("general", True)  # type: ignore[arg-type]
    assert bool_error.value.code == "creative_image_set_size_invalid"


def test_production_checklist_does_not_authorize_generation_or_video():
    checklist = build_production_checklist(
        {
            "product_name": "沥水架",
            "claim_evidence": [
                {
                    "claim": "不锈钢",
                    "evidence": "货源图 v1",
                    "localized_claim": "",
                    "status": "manual_review",
                }
            ],
            "source_images": ["https://cdn.example/source.png"],
            "competitor_images": ["https://cdn.example/competitor.png"],
            "competitor_analysis": "左文右图",
            "product_material_features": "不锈钢单层",
        }
    )
    assert checklist["generation_authorized"] is False
    assert checklist["executable"] is False
    assert checklist["commerce_video_unlocked"] is False
    # A complete brief may draft an image request. That flag is not authorization.
    assert checklist["formats"]["product_main"]["can_create_request"] is True
    assert checklist["formats"]["product_main"]["generation_authorized"] is False
    assert checklist["formats"]["product_main"]["executable"] is False
    assert checklist["formats"]["product_main"]["can_create_request"] is not checklist["generation_authorized"]
    assert checklist["formats"]["product_main"]["can_create_request"] is not checklist["executable"]
    assert checklist["formats"]["ugc_video"]["can_create_request"] is False
    assert checklist["formats"]["ugc_video"]["generation_authorized"] is False
    assert checklist["formats"]["ugc_video"]["executable"] is False
    assert checklist["formats"]["showcase_video"]["error_code"] == "video_commerce_locked"
    assert checklist["formats"]["showcase_video"]["executable"] is False
    polluted = build_production_checklist(
        {
            "product_name": "沥水架",
            "source_images": ["https://cdn.example/clip.mp4"],
            "claim_evidence": [],
        }
    )
    image_check = next(item for item in polluted["checks"] if item["key"] == "product_image")
    assert image_check["status"] == "unavailable"
    assert image_check["error_code"] == "video_pollutes_product_evidence"
    assert polluted["generation_authorized"] is False
    assert polluted["formats"]["product_main"]["error_code"] == "video_pollutes_product_evidence"


def test_video_serverless_stays_locked_with_endpoint_and_local_sample(monkeypatch, tmp_path: Path):
    sample = tmp_path / "finished.mp4"
    sample.write_bytes(b"\x00\x00\x00\x18ftypisom")
    settings = get_settings()
    monkeypatch.setattr(settings, "comfyui_video_serverless_url", "https://video.example/run")
    monkeypatch.setattr(settings, "comfyui_video_mode", "serverless")
    report = video_serverless_capability(local_sample_paths=[str(sample), str(tmp_path / "missing.mp4")])
    assert VIDEO_COMMERCE_UNLOCKED is False
    assert report["commerce_ops_unlocked"] is False
    assert report["automatic_generation_allowed"] is False
    assert report["finished_video_accepted"] is False
    assert report["local_sample_count"] == 1
    assert report["local_samples_do_not_unlock_commerce_video"] is True
    assert report["endpoint_configured"] is True
    assert report["configured_endpoint_does_not_unlock"] is True
    assert report["wired_into_commerce_flow"] is False
    assert report["replaces_qc_final_acceptance"] is False
    assert report["manual_pause_for_approval_remains"] is True
    assert any("本地或样片" in item for item in report["missing"])


def test_planner_does_not_auto_enqueue_video():
    selected = planning_enqueue_ids(
        [
            {"id": "image-1", "status": "PENDING", "task_type": "scene"},
            {"id": "video-1", "status": "PENDING", "task_type": "video"},
            {"id": "video-2", "status": "PAUSED_FOR_APPROVAL", "task_type": "video"},
        ]
    )
    assert selected == ["image-1"]


def test_source_folder_rejects_video_and_keeps_ugc_out_of_product_evidence():
    with pytest.raises(VisualContractError) as caught:
        assert_folder_media_allowed("source", "https://cdn.example/clip.mp4")
    assert caught.value.code == "video_pollutes_product_evidence"
    with pytest.raises(VisualContractError) as ugc:
        assert_folder_media_allowed(
            "source",
            "https://cdn.example/still.png",
            "real_ugc",
        )
    assert ugc.value.code == "real_ugc_not_product_evidence"
    with pytest.raises(VisualContractError) as ad:
        assert_folder_media_allowed("competitor", "data:video/mp4;base64,AAAA", "ai_ad")
    assert ad.value.code == "video_pollutes_product_evidence"
    assert_folder_media_allowed("video", "https://cdn.example/ugc.mp4", "real_ugc")
    assert_folder_media_allowed("video", "https://cdn.example/ad.mp4", "ai_ad")
    hidden = b"\x00\x00\x00\x18ftypisom" + b"\x00" * 8
    disguised = "data:image/png;base64," + base64.b64encode(hidden).decode()
    with pytest.raises(VisualContractError) as disguised_error:
        assert_folder_media_allowed("source", disguised)
    assert disguised_error.value.code == "video_pollutes_product_evidence"
    heic = b"\x00\x00\x00\x18ftypheic" + b"\x00" * 8
    assert_folder_media_allowed(
        "source",
        "data:image/heic;base64," + base64.b64encode(heic).decode(),
    )


def test_competitor_and_cutout_video_are_product_evidence_pollution():
    checklist = build_production_checklist(
        {
            "product_name": "沥水架",
            "claim_evidence": [
                {
                    "claim": "不锈钢",
                    "evidence": "货源图 v1",
                    "localized_claim": "",
                    "status": "manual_review",
                }
            ],
            "source_images": ["https://cdn.example/source.png"],
            "competitor_images": ["https://cdn.example/ref.mp4"],
            "competitor_analysis": "左文右图",
            "product_material_features": "不锈钢单层",
        }
    )
    assert checklist["video_isolated_from_product_evidence"] is False
    assert checklist["formats"]["product_main"]["error_code"] == "video_pollutes_product_evidence"
    isolated = build_production_checklist(
        {
            "product_name": "沥水架",
            "claim_evidence": [
                {
                    "claim": "不锈钢",
                    "evidence": "货源图 v1",
                    "localized_claim": "",
                    "status": "manual_review",
                }
            ],
            "source_images": ["https://cdn.example/source.png"],
            "competitor_images": ["https://cdn.example/ref.png"],
            "competitor_analysis": "左文右图",
            "product_material_features": "不锈钢单层",
            "extra_videos": ["https://cdn.example/clip.mp4"],
        }
    )
    assert isolated["video_isolated_from_product_evidence"] is True
    assert isolated["formats"]["product_main"]["can_create_request"] is True
    assert isolated["generation_authorized"] is False
    assert isolated["executable"] is False
    assert isolated["formats"]["product_main"]["generation_authorized"] is False
    assert isolated["formats"]["product_main"]["executable"] is False
    policy = next(item for item in isolated["checks"] if item["key"] == "video_policy")
    assert policy["unclassified_video_count"] == 1
    assert policy["commerce_video_unlocked"] is False
    missing_image = build_production_checklist(
        {
            "product_name": "沥水架",
            "claim_evidence": [
                {
                    "claim": "不锈钢",
                    "evidence": "货源图 v1",
                    "localized_claim": "",
                    "status": "manual_review",
                }
            ],
            "competitor_analysis": "左文右图",
            "product_material_features": "不锈钢单层",
        }
    )
    assert missing_image["formats"]["product_main"]["error_code"] == "creative_product_image_required"
    with pytest.raises(VisualContractError) as claim_error:
        build_production_checklist(
            {
                "product_name": "沥水架",
                "claim_evidence": [
                    {
                        "claim": "不锈钢",
                        "evidence": "货源图",
                        "localized_claim": "",
                        "status": "approved",
                    }
                ],
            }
        )
    assert claim_error.value.code == "visual_invalid_claims"
    with pytest.raises(VisualContractError) as cutout_error:
        receive_prep_package(
            {
                "schema": "visual-prep-package-v1",
                "product": {
                    "product_name": "沥水架",
                    "cutout_image_url": "https://cdn.example/cut.mp4",
                },
            }
        )
    assert cutout_error.value.code == "video_pollutes_product_evidence"


def test_structural_artifact_failure_outranks_rights_gap():
    result = evaluate_review_gate(
        _passing_gate(
            artifacts=[
                _image(
                    evidence_class="showcase_video",
                    media_role="original",
                    media_kind="image",
                    rights_status="authorized",
                    rights_evidence="",
                )
            ]
        )
    )
    assert result["accepted"] is False
    assert result["code"] == "visual_artifact_invalid"
    assert result["status"] == "FAIL"


def test_projection_lands_on_existing_columns_and_meta():
    assigned = apply_product_projection(
        receive_prep_package(_listing_package(["https://cdn.example/source.png"]))["product"]
    )
    assert assigned["columns"]["sku_code"] == "SKU-1"
    assert assigned["columns"]["product_name"] == "沥水架"
    assert assigned["columns"]["selling_points"] == ["不锈钢"]
    assert assigned["columns"]["source_images"] == ["https://cdn.example/source.png"]
    assert "competitor_analysis" not in assigned["meta"]
    assert "price" not in assigned["columns"]
    assert "price" not in assigned["meta"]
    assert assigned["meta"]["marketplace_profile"] == "ozon_product_image"
    assert assigned["meta"]["claim_evidence"][0]["status"] == "manual_review"
    visual = apply_product_projection(
        {
            "product_name": "沥水架",
            "competitor_analysis": "左文右图",
            "cutout_image_url": "https://cdn.example/cut.png",
            "extra_videos": ["https://cdn.example/clip.mp4"],
            "selling_points": ["不锈钢"],
        }
    )
    assert visual["columns"]["competitor_analysis"] == "左文右图"
    assert visual["columns"]["cutout_image_url"] == "https://cdn.example/cut.png"
    assert visual["meta"]["extra_videos"] == ["https://cdn.example/clip.mp4"]
    assert "extra_videos" not in visual["columns"]
    with pytest.raises(VisualContractError) as points:
        apply_product_projection({"selling_points": "不锈钢"})
    assert points.value.code == "visual_invalid_claims"


def _ready_product(**overrides):
    product = {
        "product_name": "沥水架",
        "claim_evidence": [
            {
                "claim": "不锈钢",
                "evidence": "货源图 v1",
                "localized_claim": "",
                "status": "manual_review",
            }
        ],
        "source_images": ["https://cdn.example/source.png"],
        "competitor_images": ["https://cdn.example/competitor.png"],
        "competitor_analysis": "左文右图",
        "product_material_features": "不锈钢单层",
    }
    product.update(overrides)
    return product


def test_is_video_reference_boundary_does_not_confirm_extensionless_urls():
    assert is_video_reference("https://cdn.example/clip.mp4") is True
    assert is_video_reference("https://cdn.example/clip.MP4") is True
    assert is_video_reference("https://cdn.example/clip.mp4?download=1") is True
    assert is_video_reference("https://cdn.example/clip.webm#t=1") is True
    assert is_video_reference("data:video/mp4;base64,AAAA") is True
    assert is_video_reference("video/mp4") is True
    assert is_video_reference("/media/clip.mov") is True
    assert is_video_reference("https://cdn.example/source.png") is False
    assert is_video_reference("https://cdn.example/source.JPG") is False
    assert is_video_reference("https://cdn.example/source.webp") is False
    assert is_video_reference("data:image/png;base64,AAAA") is False
    assert is_video_reference("data:image/heic;base64,AAAA") is False
    # A query string that merely mentions a video is not a video path.
    assert is_video_reference("https://cdn.example/file?name=clip.mp4") is False
    # No extension is not a video, and it is also not a confirmed image.
    bare = "https://cdn.example/source"
    assert is_video_reference(bare) is False
    assert is_confirmed_image_reference(bare) is False
    assert media_reference_kind(bare) == "unknown"
    assert media_reference_kind("https://cdn.example/source/") == "unknown"
    assert media_reference_kind("https://cdn.example/source.png") == "image"
    assert media_reference_kind("") == "unknown"


def test_extensionless_product_evidence_without_bytes_is_not_a_confirmed_image():
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8
    confirmed, confirmed_issues = inspect_media_artifact(
        _image(
            url="https://cdn.example/media",
            content_sha256=content_sha256(png),
            content_base64=base64.b64encode(png).decode(),
        )
    )
    assert confirmed["media_kind"] == "image"
    assert confirmed["bytes_verified"] is True
    assert confirmed_issues == []
    artifact, issues = inspect_media_artifact(_image(url="https://cdn.example/media"))
    assert artifact["media_kind"] == "unknown"
    assert artifact["bytes_verified"] is False
    assert artifact["evidence_class"] == "product_evidence"
    assert issues[0]["code"] == "insufficient_evidence"
    result = evaluate_review_gate(
        _passing_gate(artifacts=[_image(url="https://cdn.example/media")])
    )
    assert result["accepted"] is False
    assert result["code"] == "insufficient_evidence"
    assert result["status"] == "HOLD"
    assert result["executable"] is False
    checklist = build_production_checklist(
        _ready_product(source_images=["https://cdn.example/source"])
    )
    image_check = next(item for item in checklist["checks"] if item["key"] == "product_image")
    assert image_check["status"] == "hold"
    assert image_check["error_code"] == "insufficient_evidence"
    assert checklist["formats"]["product_main"]["can_create_request"] is False
    assert checklist["formats"]["product_main"]["error_code"] == "insufficient_evidence"
    assert checklist["generation_authorized"] is False
    assert checklist["executable"] is False
    with pytest.raises(VisualContractError) as projected:
        apply_product_projection(
            {"source_images": ["https://cdn.example/source"], "product_name": "沥水架"}
        )
    assert projected.value.code == "insufficient_evidence"
    with pytest.raises(VisualContractError) as listing:
        receive_prep_package(_listing_package(["https://cdn.example/source"]))
    assert listing.value.code == "insufficient_evidence"
    with pytest.raises(VisualContractError) as folder:
        assert_folder_media_allowed("source", "https://cdn.example/source")
    assert folder.value.code == "insufficient_evidence"
    with pytest.raises(VisualContractError) as logo:
        assert_folder_media_allowed("logo", "https://cdn.example/mark")
    assert logo.value.code == "insufficient_evidence"
    assert_folder_media_allowed("source", "https://cdn.example/source.png")


def test_document_records_do_not_use_evidence_class_or_payload_hash():
    passed = evaluate_review_gate(_passing_gate())
    fingerprint = digest(passed)
    gate_row = document_artifact_columns("review_gate", passed)
    assert gate_row["artifact_type"] == "review_gate"
    assert gate_row["evidence_class"] is None
    assert gate_row["content_sha256"] is None
    assert gate_row["content_sha256"] != fingerprint
    assert gate_row["meta_json"].get("content_sha256") is None
    assert gate_row["meta_json"].get("evidence_class") is None
    assert gate_row["meta_json"]["artifact_type"] == "review_gate"
    assert gate_row["meta_json"]["artifacts"][0]["content_sha256"] == IMAGE_SHA
    assert gate_row["meta_json"]["artifacts"][0]["evidence_class"] == "product_evidence"

    checklist = build_production_checklist(_ready_product())
    assert checklist["formats"]["product_main"]["can_create_request"] is True
    assert checklist["generation_authorized"] is False
    assert checklist["executable"] is False
    checklist_row = document_artifact_columns("production_checklist", checklist)
    assert checklist_row["artifact_type"] == "production_checklist"
    assert checklist_row["evidence_class"] is None
    assert checklist_row["content_sha256"] is None
    assert checklist_row["meta_json"].get("evidence_class") is None
    assert digest(checklist) != checklist_row["content_sha256"]

    forged = {
        "schema": "visual-review-gate-v1",
        "content_sha256": fingerprint,
        "evidence_class": "product_evidence",
    }
    cleaned = document_artifact_columns("review_gate", forged)
    assert cleaned["content_sha256"] is None
    assert cleaned["evidence_class"] is None
    assert "content_sha256" not in cleaned["meta_json"]
    assert cleaned["meta_json"].get("evidence_class") is None
    with pytest.raises(VisualContractError) as media_as_document:
        document_artifact_columns("product_evidence", {"url": "https://cdn.example/a.png"})
    assert media_as_document.value.code == "visual_artifact_invalid"


def test_locked_flags_stay_false_even_when_materials_and_samples_exist(monkeypatch, tmp_path: Path):
    sample = tmp_path / "sample.mp4"
    sample.write_bytes(b"\x00\x00\x00\x18ftypisom")
    monkeypatch.setenv("VIDEO_COMMERCE_UNLOCKED", "true")
    monkeypatch.setenv("VIDEO_COMMERCE_UNLOCKED", "1")
    settings = get_settings()
    monkeypatch.setattr(settings, "comfyui_video_serverless_url", "https://video.example/run")
    checklist = build_production_checklist(_ready_product(extra_videos=["https://cdn.example/clip.mp4"]))
    image_set = plan_platform_image_set("general", 5)
    gate = evaluate_review_gate(_passing_gate())
    projection = receive_prep_package(_listing_package(["https://cdn.example/source.png"]))
    video = video_serverless_capability(local_sample_paths=[str(sample)])
    assert VIDEO_COMMERCE_UNLOCKED is False
    assert checklist["generation_authorized"] is False
    assert checklist["executable"] is False
    assert checklist["formats"]["product_main"]["can_create_request"] is True
    assert image_set["publication_approved"] is False
    assert image_set["generation_authorized"] is False
    assert image_set["executable"] is False
    assert gate["executable"] is False
    assert gate["external_execution_allowed"] is False
    assert gate["commerce_video_unlocked"] is False
    assert gate["qc_final_acceptance_replaced"] is False
    assert projection["external_execution_allowed"] is False
    assert projection["publication_approved"] is False
    assert projection["commerce_video_unlocked"] is False
    assert video["commerce_ops_unlocked"] is False
    assert video["automatic_generation_allowed"] is False
    assert video["finished_video_accepted"] is False
    assert video["wired_into_commerce_flow"] is False
    assert video["replaces_qc_final_acceptance"] is False
    assert video["endpoint_configured"] is True
    assert video["local_sample_count"] == 1


def test_reviewer_post_limitation_is_unchanged():
    from app.workbench.authz import required_write_role

    assert required_write_role("POST", "/api/visual/checklist") == "editor"
    assert required_write_role("POST", "/api/skus/sku-1/visual/gates") == "editor"
    assert required_write_role("POST", "/api/visual/prep-packages/receive") == "editor"
    assert required_write_role("GET", "/api/visual/video-capability") is None
