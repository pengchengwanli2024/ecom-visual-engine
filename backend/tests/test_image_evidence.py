"""Render QA keeps product identity and qualified image bytes bound together."""

import asyncio
import base64
import hashlib
import io
import json
from types import SimpleNamespace
from zipfile import ZipFile

import pytest
from PIL import Image

from app.models import RenderTask, utc_now
from app.services import storage, vlm_planner
from app.services.export_bundle import NoApprovedMedia, build_sku_archive_with_media
from app.services.source_framing import fit_source_photo
from app.workbench import service


def image(color, size=(48, 64)):
    stream = io.BytesIO()
    Image.new("RGB", size, color).save(stream, "PNG")
    return stream.getvalue()


def payload(content):
    return "data:image/png;base64," + base64.b64encode(content).decode("ascii")


def test_delivery_excludes_unreviewed_and_refuses_stale_reviews(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    original = image("red")
    output = image("green")
    (tmp_path / "source.png").write_bytes(original)
    (tmp_path / "approved.png").write_bytes(output)
    (tmp_path / "pending.png").write_bytes(image("blue"))
    review = {
        "id": "review", "status": "APPROVED", "reviewed_by": "reviewer",
        "reviewed_at": "2026-12-08T10:00:00Z", "source_sha256": hashlib.sha256(original).hexdigest(),
        "output_sha256": hashlib.sha256(output).hexdigest(),
    }
    tasks = [{
        "task_type": "main", "status": "COMPLETED", "output_url": "/media/pending.png",
        "prompt_payload": {"overlay_copy_title": "Internal draft copy"},
    }]
    artifacts = [
        {"id": "one", "url": "/media/approved.png", "artifact_type": "external_image",
         "metadata": {"provider": "imagegen", "origin": "external_upload"}, "media_review": review},
        {"id": "two", "url": "/media/pending.png", "artifact_type": "refined_png"},
    ]

    async def delivery():
        return await build_sku_archive_with_media(
            "SKU", "Test product", tasks, source_images=["/media/source.png"],
            competitor_images=["/media/pending.png"], artifacts=artifacts, delivery_workspace="workspace",
        )

    with ZipFile(io.BytesIO(asyncio.run(delivery()))) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["purpose"] == "delivery"
        assert [item["id"] for item in manifest["artifacts"]] == ["one"]
        assert manifest["artifacts"][0]["origin"]["provider"] == "imagegen"
        path = manifest["artifacts"][0]["archive_path"]
        assert archive.namelist() == [path, "manifest.json"]
        assert archive.read(path) == output
        assert manifest["tasks"][0]["archive_path"] is None

    (tmp_path / "source.png").write_bytes(image("yellow"))
    with pytest.raises(NoApprovedMedia):
        asyncio.run(delivery())
    (tmp_path / "source.png").write_bytes(original)
    (tmp_path / "approved.png").write_bytes(image("purple"))
    with pytest.raises(NoApprovedMedia):
        asyncio.run(delivery())


@pytest.mark.parametrize("artifact_type", ["external_image", "refined_png"])
def test_formal_delivery_ignores_approvals_by_the_artifact_submitter(tmp_path, monkeypatch, artifact_type):
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    original, output = image("brown"), image("purple")
    (tmp_path / "source.png").write_bytes(original)
    (tmp_path / "result.png").write_bytes(output)
    review = {
        "id": "legacy-approval", "status": "APPROVED", "reviewed_by": "uploader",
        "reviewed_at": "2026-12-08T10:00:00Z", "source_sha256": hashlib.sha256(original).hexdigest(),
        "output_sha256": hashlib.sha256(output).hexdigest(),
    }
    artifact = {
        "id": "archive-image", "artifact_type": artifact_type, "url": "/media/result.png",
        "metadata": {"provider": "imagegen", "submitted_by": "uploader"}, "media_review": review,
    }

    async def delivery():
        return await build_sku_archive_with_media(
            "SKU", "Test product", [], source_images=["/media/source.png"],
            artifacts=[artifact], delivery_workspace="workspace", delivery_profile_id="ozon_images",
        )

    with pytest.raises(NoApprovedMedia):
        asyncio.run(delivery())

    review["reviewed_by"] = "reviewer"
    with ZipFile(io.BytesIO(asyncio.run(delivery()))) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        assert archive.read(manifest["artifacts"][0]["archive_path"]) == output


def test_removing_all_layout_layers_clears_only_the_saved_overlay_copy(monkeypatch):
    class Session:
        async def commit(self):
            pass

    task = RenderTask(
        id="task", sku_id="sku", node_id="scene", task_type="scene",
        workflow_key="wf_scene", status="COMPLETED", updated_at=utc_now(),
        prompt_payload={
            "text_layers": [], "overlay_copy_title": "Original title",
            "overlay_copy_sub": "Original subtitle", "positive_prompt": "studio light",
        },
    )

    async def load_task(_session, task_id, *, for_update):
        assert task_id == task.id and for_update
        return task

    monkeypatch.setattr(service, "_require_task", load_task)

    async def edit():
        untouched = await service.update_task(Session(), task.id, {"safe_area": "right"})
        assert not untouched["prompt_payload"].get("text_layers_edited")
        remaining = await service.update_task(Session(), task.id, {
            "text_layers": [{"id": "sub", "role": "subtitle", "text": "Edited subtitle"}],
        })
        assert remaining["prompt_payload"]["overlay_copy_title"] == ""
        assert remaining["prompt_payload"]["overlay_copy_sub"] == "Edited subtitle"
        return await service.update_task(Session(), task.id, {"text_layers": []})

    saved = asyncio.run(edit())["prompt_payload"]
    assert saved["text_layers"] == [] and saved["text_layers_edited"]
    assert saved["overlay_copy_title"] == saved["overlay_copy_sub"] == ""
    assert saved["positive_prompt"] == "studio light" and saved["safe_area"] == "right"


def test_stale_refinement_version_cannot_overwrite_newer_task_edits(monkeypatch):
    version = utc_now()
    task = RenderTask(
        id="task", sku_id="sku", node_id="scene", task_type="scene",
        workflow_key="wf_scene", status="COMPLETED", updated_at=version,
        prompt_payload={"overlay_copy_title": "server version"},
    )

    async def locked_task(_session, _task_id, *, for_update):
        assert for_update
        return task

    monkeypatch.setattr(service, "_require_task", locked_task)

    class Session:
        async def commit(self):
            task.updated_at = utc_now()

    async def stale_edit():
        saved = await service.update_task(Session(), task.id, {
            "expected_updated_at": version.isoformat(), "overlay_copy_title": "first edit",
        })
        assert saved["updated_at"] != version.isoformat()
        return await service.update_task(Session(), task.id, {
            "expected_updated_at": version.isoformat(), "overlay_copy_title": "stale edit",
        })

    with pytest.raises(service.WorkbenchError) as rejected:
        asyncio.run(stale_edit())
    assert rejected.value.status == 409
    assert task.prompt_payload["overlay_copy_title"] == "first edit"


@pytest.fixture
def local_vision(monkeypatch):
    monkeypatch.setattr(vlm_planner, "settings", SimpleNamespace(
        app_env="production",
        vlm_provider="local",
        local_vlm_qa_enabled=True,
        local_vlm_base_url="http://127.0.0.1:1234/v1",
        local_vlm_api_key="local",
        local_vlm_qa_model="local-visual-test",
        gemini_api_key="",
    ))


@pytest.mark.parametrize(("identity", "ratio", "expected"), [
    ("same", "3:4", "ASSESSED"),
    ("same", "1:1", "REJECTED"),
    ("changed", "3:4", "REJECTED"),
    ("uncertain", "3:4", "HOLD"),
])
def test_semantic_identity_and_dimensions_gate_a_high_score(local_vision, monkeypatch, identity, ratio, expected):
    reference, output = image("brown"), image("orange")
    comparison_seen = []

    async def reply(**kwargs):
        comparison_seen.append(base64.b64decode(kwargs["image_urls"][0].split(",", 1)[1]))
        assert "product_identity" in kwargs["response_schema"]["required"]
        return json.dumps({
            "geometry_fidelity": 4, "lighting_blend": 3, "safe_area_cleanliness": 3,
            "product_identity": identity, "qa_feedback": "独立身份评分",
        })

    monkeypatch.setattr(vlm_planner, "_compatible_json", reply)
    result = asyncio.run(vlm_planner.evaluate_render_qa(
        payload(reference), payload(output), "none", aspect_ratio=ratio, task_type="main",
    ))
    assert result.qa_score > 7.5
    assert result.image_check["status"] == expected
    assert result.image_check["source_sha256"] == hashlib.sha256(reference).hexdigest()
    assert result.image_check["output_sha256"] == hashlib.sha256(output).hexdigest()
    assert result.image_check["comparison_sha256"] == hashlib.sha256(comparison_seen[0]).hexdigest()


def test_unreadable_source_never_reaches_visual_model(local_vision, monkeypatch):
    async def unexpected(**kwargs):
        pytest.fail("Visual QA requires the source image")

    monkeypatch.setattr(vlm_planner, "_compatible_json", unexpected)
    with pytest.raises(vlm_planner.VisualQAUnavailable, match="货源原图无法读取"):
        asyncio.run(vlm_planner.evaluate_render_qa(None, payload(image("white")), "none"))


def test_incomplete_semantic_response_does_not_fall_back_to_pixel_pass(local_vision, monkeypatch):
    async def unverified(**kwargs):
        return '{"geometry_fidelity":4,"lighting_blend":3,"safe_area_cleanliness":3,"qa_feedback":"looks good"}'

    monkeypatch.setattr(vlm_planner, "_compatible_json", unverified)
    original = payload(image("white"))
    with pytest.raises(vlm_planner.VisualQAUnavailable, match="未返回可核对"):
        asyncio.run(vlm_planner.evaluate_render_qa(original, original, "none"))


def test_export_rechecks_image_bytes_and_excludes_held_images(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    original = image("brown")
    for filename, content in (("passed.png", original), ("changed.png", image("orange")), ("held.png", original)):
        (tmp_path / filename).write_bytes(content)
    proof = {"status": "PASSED", "output_sha256": hashlib.sha256(original).hexdigest()}
    tasks = [
        {"status": "COMPLETED", "task_type": "main", "slot_index": 1,
         "output_url": "/media/passed.png", "image_check": proof},
        {"status": "COMPLETED", "task_type": "scene", "slot_index": 2,
         "output_url": "/media/changed.png", "image_check": proof},
        {"status": "FAILED", "task_type": "detail", "slot_index": 3,
         "output_url": "/media/held.png", "image_check": {"status": "HOLD"}},
    ]
    zipped = asyncio.run(build_sku_archive_with_media("sku", "sample", tasks))
    with ZipFile(io.BytesIO(zipped)) as archive:
        first, second, third = json.loads(archive.read("manifest.json"))["tasks"]
        assert archive.read(first["archive_path"]) == original
        assert first["image_check"] == proof
        assert second["archive_path"] is None and "已质检图片不一致" in second["media_error"]
        assert third["archive_path"] is None and third["media_error"] == "图片质检未通过"


def test_framing_keeps_a_product_detail_at_the_bottom_when_ratio_changes():
    original = Image.new("RGB", (40, 80), "white")
    original.paste("red", (17, 68, 22, 79))
    data = io.BytesIO()
    original.save(data, "PNG")
    fitted = fit_source_photo(data.getvalue(), (48, 64))
    assert fitted is not None
    with Image.open(io.BytesIO(fitted)) as output:
        assert output.size == (48, 64)
        red, green, blue = output.getpixel((24, 62))
        assert red > 150 and green < 100 and blue < 100
        assert output.getpixel((0, 62)) == (255, 255, 255)
