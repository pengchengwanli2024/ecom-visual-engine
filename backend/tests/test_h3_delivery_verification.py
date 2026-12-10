from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zipfile import ZipFile

import pytest
from PIL import Image

from app.services import storage
from app.services import export_bundle
from app.services.export_bundle import build_sku_archive_with_media
from app.services.video_evidence import VideoEvidenceError, inspect_video_bytes
from app.services.video_spec import h3_output_spec
from scripts.verify_h3_delivery import verify_delivery
from scripts import verify_marketplace_delivery


@pytest.fixture(scope="module")
def h3_spec_clip(tmp_path_factory):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("FFmpeg required")
    path = tmp_path_factory.mktemp("h3-delivery") / "h3-format-fixture.mp4"
    spec = h3_output_spec({"aspect_ratio": "9:16", "video_duration": "5s"}, {})
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"color=size={spec.width}x{spec.height}:r=24",
            "-frames:v", str(spec.frames), "-c:v", "mpeg4", str(path),
        ],
        check=True, timeout=30,
    )
    return path.read_bytes(), spec.as_evidence()


def _digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


@pytest.fixture
def delivery_zip(tmp_path, monkeypatch, h3_spec_clip):
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    clip, expected_output = h3_spec_clip
    (tmp_path / "clip.mp4").write_bytes(clip)
    source = tmp_path / "source.png"
    scene = tmp_path / "scene.png"
    Image.new("RGB", (32, 32), "blue").save(source)
    Image.new("RGB", (32, 32), "green").save(scene)
    source_sha, frame_sha = _digest(source.read_bytes()), _digest(scene.read_bytes())

    def review(output_sha: str) -> dict:
        return {
            "id": f"review-{output_sha[:6]}", "status": "APPROVED", "reviewed_by": "reviewer",
            "reviewed_at": "2026-12-08T10:00:00Z", "source_sha256": source_sha,
            "output_sha256": output_sha,
        }

    tasks = [
        {
            "task_id": "scene-1", "slot_index": 1, "task_type": "scene", "status": "COMPLETED",
            "output_url": "/media/scene.png", "media_review": review(frame_sha),
            "image_check": {
                "status": "PASSED", "method": "vision", "identity": "same", "ratio_matches": True,
                "source_sha256": source_sha, "output_sha256": frame_sha,
            },
        },
        {
            "task_id": "video-1", "slot_index": 8, "task_type": "video", "status": "COMPLETED",
            "output_url": "/media/clip.mp4", "media_review": review(_digest(clip)),
            "video_check": {**asyncio.run(inspect_video_bytes(clip)), "expected_output": expected_output},
            "video_approval": {
                "scene_task_id": "scene-1", "preview_only": False, "semantic_frame": True,
                "source_sha256": frame_sha, "approved_by": "operator", "approved_at": "2026-12-08T09:00:00Z",
            },
        },
    ]

    def build(name: str, rows: list[dict]) -> Path:
        path = tmp_path / name
        path.write_bytes(asyncio.run(build_sku_archive_with_media(
            "H3-FIXTURE", "Test product", rows, source_images=["/media/source.png"],
            delivery_workspace="workspace_default",
        )))
        return path

    return build("delivery.zip", tasks), build("clip-only.zip", tasks[1:]), scene, expected_output


def test_delivery_rechecks_h3_output_and_bound_first_frame(delivery_zip, tmp_path) -> None:
    path, clip_only, frame, expected = delivery_zip
    report = asyncio.run(verify_delivery(path, task_id="video-1"))
    assert report["verified"] is True
    assert report["expected"] == expected
    assert report["first_frame_location"] == "delivery_zip"
    assert report["first_frame_sha256"] == _digest(frame.read_bytes())
    assert report["decoded"]["frames"] == 124
    with pytest.raises(VideoEvidenceError, match="--first-frame"):
        asyncio.run(verify_delivery(clip_only))
    report = asyncio.run(verify_delivery(clip_only, first_frame=frame))
    assert report["first_frame_location"] == "provided_file"
    wrong_frame = tmp_path / "wrong.png"
    Image.new("RGB", (32, 32), "red").save(wrong_frame)
    with pytest.raises(VideoEvidenceError, match="首帧文件与批准时的摘要不一致"):
        asyncio.run(verify_delivery(clip_only, first_frame=wrong_frame))


@pytest.mark.parametrize("artifact_type", ["product_composite", "external_image"])
def test_delivery_reads_bound_media_review_for_artifact_frame(delivery_zip, tmp_path, artifact_type) -> None:
    path, _, frame, _ = delivery_zip
    artifact_zip = tmp_path / "artifact-frame.zip"
    with ZipFile(path) as original, ZipFile(artifact_zip, "w") as updated:
        manifest = json.loads(original.read("manifest.json"))
        scene, video = manifest["tasks"]
        video["video_approval"].pop("scene_task_id")
        video["video_approval"].update(
            scene_artifact_id="artifact-1", scene_review_id=scene["media_review"]["id"],
            product_source_sha256=video["media_review"]["source_sha256"],
        )
        if artifact_type != "product_composite":
            video["video_approval"]["scene_artifact_type"] = artifact_type
        manifest["tasks"] = [video]
        manifest["artifacts"] = [{"id": "artifact-1", "artifact_type": artifact_type,
                                  "archive_path": scene["archive_path"], "media_review": scene["media_review"]}]
        for file in original.namelist():
            if file != "manifest.json":
                updated.writestr(file, original.read(file))
        updated.writestr("manifest.json", json.dumps(manifest))
    report = asyncio.run(verify_delivery(artifact_zip))
    assert report["scene_artifact_id"] == "artifact-1"
    assert report["scene_artifact_type"] == artifact_type
    assert report["first_frame_sha256"] == _digest(frame.read_bytes())
    changed = tmp_path / "changed-review.zip"
    with ZipFile(artifact_zip) as original, ZipFile(changed, "w") as updated:
        for file in original.namelist():
            if file != "manifest.json":
                updated.writestr(file, original.read(file))
        manifest["artifacts"][0]["media_review"]["id"] = "new-review"
        updated.writestr("manifest.json", json.dumps(manifest))
    with pytest.raises(VideoEvidenceError, match="审校与审批记录不一致"):
        asyncio.run(verify_delivery(changed))


@pytest.mark.parametrize(("scenario", "expected_error"), [
    ("substituted_clip", "成片字节与解码或审校摘要不一致"),
    ("external_clip", "没有符合选择条件的内置 H3"),
])
def test_delivery_rejects_changed_or_external_media(delivery_zip, tmp_path, scenario, expected_error) -> None:
    path = delivery_zip[0]
    changed = tmp_path / "changed.zip"
    with ZipFile(path) as original, ZipFile(changed, "w") as updated:
        manifest = json.loads(original.read("manifest.json"))
        video = next(task for task in manifest["tasks"] if task["task_type"] == "video")
        if scenario == "external_clip":
            video["video_check"]["origin"] = "external_upload"
        for file in original.namelist():
            if file != "manifest.json":
                updated.writestr(
                    file, b"tampered" if scenario == "substituted_clip" and file == video["archive_path"]
                    else original.read(file),
                )
        updated.writestr("manifest.json", json.dumps(manifest))
    with pytest.raises(VideoEvidenceError, match=expected_error):
        asyncio.run(verify_delivery(changed))


def test_marketplace_acceptance_binds_reviewed_packages_to_one_product_and_clock(delivery_zip, tmp_path) -> None:
    generic, _, frame, _ = delivery_zip
    Image.new("RGB", (450, 600), "green").save(frame)
    with ZipFile(generic) as archive:
        scene, video = json.loads(archive.read("manifest.json"))["tasks"]
    frame_sha = _digest(frame.read_bytes())
    scene.update(output_url="/media/scene.png", prompt_payload={})
    scene["media_review"]["output_sha256"] = frame_sha
    scene["image_check"]["output_sha256"] = frame_sha
    video.update(output_url="/media/clip.mp4", prompt_payload={})
    video["video_approval"].update(source_sha256=frame_sha, approved_at="2026-12-08T09:52:00Z")
    provenance = export_bundle.DeliveryProject("sku-one", datetime(2026, 12, 8, 9, 50, tzinfo=timezone.utc), 1)

    async def check() -> None:
        paths = {}
        for profile, rows in [("amazon_images", [scene]), ("ozon_images", [scene]), ("tiktok_video", [video])]:
            package = tmp_path / f"{profile}.zip"
            package.write_bytes(await build_sku_archive_with_media(
                "H3-FIXTURE", "Test product", rows, source_images=["/media/source.png"],
                delivery_workspace="workspace_default", delivery_profile_id=profile, delivery_project=provenance,
            ))
            paths[profile] = package
        report = await verify_marketplace_delivery.verify_packages(paths, h3_first_frame=frame)
        assert report["verified"] and report["sku_id"] == "sku-one" and report["canvas_version"] == 1
        assert report["within_15_minutes"] is False
        assert report["elapsed_seconds"] > 900
        assert report["h3_delivery"]["verified"] is True
        assert report["packages"]["ozon_images"]["media"][0]["origin"] == "vision_checked_render"
        assert report["packages"]["tiktok_video"]["media"][0]["origin"] == "h3_format_render"

        # The recorded browser span starts before creation and ends at the last finished download.
        elapsed = report["elapsed_seconds"] + 2
        timing_path = tmp_path / "browser-delivery-timing.json"
        timing = {
            "schema": "ecomflow-browser-delivery-v1", "run_mode": "rehearsal",
            "sku_id": "sku-one", "sku_code": "H3-FIXTURE", "started_at": "2026-12-08T09:49:59Z",
            "elapsed_seconds": elapsed, "downloads": {
                profile_id: {"completed_after_seconds": elapsed, "zip_sha256": package["zip_sha256"]}
                for profile_id, package in report["packages"].items()
            },
        }
        timing_path.write_text(json.dumps(timing), encoding="utf-8")
        timed_report = await verify_marketplace_delivery.verify_packages(paths, browser_timing=timing_path)
        assert timed_report["browser_timing"]["run_mode"] == "rehearsal"
        assert timed_report["browser_timing"]["elapsed_seconds"] == elapsed
        assert timed_report["browser_timing"]["within_15_minutes"] is False

        timing["downloads"]["tiktok_video"]["zip_sha256"] = "f" * 64
        timing_path.write_text(json.dumps(timing), encoding="utf-8")
        with pytest.raises(VideoEvidenceError, match="ZIP 的摘要不一致"):
            await verify_marketplace_delivery.verify_packages(paths, browser_timing=timing_path)
        timing["downloads"]["tiktok_video"] = {
            "completed_after_seconds": 1, "zip_sha256": report["packages"]["tiktok_video"]["zip_sha256"],
        }
        timing_path.write_text(json.dumps(timing), encoding="utf-8")
        with pytest.raises(VideoEvidenceError, match="下载完成时间早于"):
            await verify_marketplace_delivery.verify_packages(paths, browser_timing=timing_path)

        mismatched = tmp_path / "same-code-different-project.zip"
        with ZipFile(paths["ozon_images"]) as archive, ZipFile(mismatched, "w") as edited:
            manifest = json.loads(archive.read("manifest.json"))
            manifest["delivery_project"]["sku_id"] = "sku-two"
            for member in archive.namelist():
                edited.writestr(member, json.dumps(manifest) if member == "manifest.json" else archive.read(member))
        with pytest.raises(VideoEvidenceError, match="同一商品"):
            await verify_marketplace_delivery.verify_packages({**paths, "ozon_images": mismatched})

        tampered = tmp_path / "different-image-in-ozon.zip"
        changed_image = tmp_path / "changed.png"
        Image.new("RGB", (450, 600), "blue").save(changed_image)
        with ZipFile(paths["ozon_images"]) as archive, ZipFile(tampered, "w") as edited:
            for member in archive.namelist():
                edited.writestr(member, archive.read(member) if member == "manifest.json" else changed_image.read_bytes())
        with pytest.raises(VideoEvidenceError, match="审校摘要不一致"):
            await verify_marketplace_delivery.verify_packages({**paths, "ozon_images": tampered})

    asyncio.run(check())


def test_browser_cutoff_includes_time_after_server_prepares_the_package() -> None:
    created = datetime(2026, 12, 9, 9, 0, tzinfo=timezone.utc)
    prepared = datetime(2026, 12, 9, 9, 14, 59, tzinfo=timezone.utc)
    identity = {"sku_id": "sku", "sku_code": "CODE"}
    reports = {
        key: {**identity, "created_at": created, "archive_prepared_at": prepared, "zip_sha256": "a" * 64}
        for key in verify_marketplace_delivery.DELIVERY_PROFILES
    }
    receipt = {
        **identity, "schema": "ecomflow-browser-delivery-v1", "run_mode": "field",
        "started_at": created.isoformat(), "elapsed_seconds": 900.01,
        "downloads": {profile: {"completed_after_seconds": 900.01, "zip_sha256": report["zip_sha256"]}
                      for profile, report in reports.items()},
    }
    measured = verify_marketplace_delivery.verify_browser_timing(receipt, reports)
    assert (prepared - created).total_seconds() < 900
    assert measured["elapsed_seconds"] == 900.01
    assert measured["within_15_minutes"] is False


def test_production_evidence_accepts_same_published_resume_and_flags_other_release(delivery_zip, tmp_path) -> None:
    generic, _, frame, _ = delivery_zip
    Image.new("RGB", (450, 600), "green").save(frame)
    with ZipFile(generic) as archive:
        scene, video = json.loads(archive.read("manifest.json"))["tasks"]
    frame_sha = _digest(frame.read_bytes())
    scene["media_review"]["output_sha256"] = scene["image_check"]["output_sha256"] = frame_sha
    video["video_approval"]["source_sha256"] = frame_sha
    now = datetime.now(timezone.utc)
    created = now - timedelta(seconds=30)
    image_run = {"run_id": "root", "root_run_id": "root", "input_sha256": "a" * 64,
                 "execution_source": "published", "workflow_version": 1}
    for row, name, run_id in ((scene, "scene.png", "root"), (video, "clip.mp4", "resume")):
        row.update(output_url=f"/media/{name}", workflow_run={**image_run, "run_id": run_id},
                   render_started_at=(now - timedelta(seconds=8)).isoformat(),
                   render_finished_at=(now - timedelta(seconds=6)).isoformat())
        row["media_review"]["reviewed_at"] = (now - timedelta(seconds=3)).isoformat()
    video["video_approval"]["approved_at"] = (now - timedelta(seconds=9)).isoformat()

    async def check() -> None:
        async def packages(version: int):
            result = {}
            for profile, task in (("amazon_images", scene), ("ozon_images", scene), ("tiktok_video", video)):
                path = tmp_path / f"{profile}-{version}.zip"
                path.write_bytes(await build_sku_archive_with_media(
                    "H3-FIXTURE", "Test product", [task], source_images=["/media/source.png"],
                    delivery_workspace="workspace_default", delivery_profile_id=profile,
                    delivery_project=export_bundle.DeliveryProject("sku-one", created, version),
                ))
                result[profile] = path
            return result

        current = await packages(1)
        timing = tmp_path / "field-timing.json"
        timing.write_text(json.dumps({
            "schema": "ecomflow-browser-delivery-v1", "run_mode": "field", "sku_id": "sku-one",
            "sku_code": "H3-FIXTURE", "started_at": created.isoformat(), "elapsed_seconds": 100,
            "downloads": {profile: {"completed_after_seconds": 100, "zip_sha256": _digest(path.read_bytes())}
                          for profile, path in current.items()},
        }), encoding="utf-8")
        reviewed = await verify_marketplace_delivery.verify_packages(current, browser_timing=timing, h3_first_frame=frame)
        assert reviewed["production_evidence"]["status"] == "ready_for_operator_review"
        assert reviewed["production_evidence"]["workflow_run"]["root_run_id"] == "root"

        exported_after_publish = await verify_marketplace_delivery.verify_packages(await packages(2))
        assert exported_after_publish["verified"]
        assert exported_after_publish["production_evidence"]["workflow_status"] == "other_release"
        assert "rendered_version_differs_from_export" in exported_after_publish["production_evidence"]["findings"]

        video["workflow_run"]["root_run_id"] = "different-root"
        mixed = await verify_marketplace_delivery.verify_packages(await packages(1))
        assert mixed["production_evidence"]["workflow_status"] == "mixed_runs"
        assert "mixed_workflow_runs" in mixed["production_evidence"]["findings"]

    asyncio.run(check())
