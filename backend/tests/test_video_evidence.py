from __future__ import annotations

import asyncio
import hashlib
import io
import json
import shutil
import subprocess
import zipfile
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

from app.services import storage, video_evidence
from app.services.comfy_client import ComfyUIClient
from app.services.export_bundle import NoApprovedMedia, build_sku_archive_with_media
from app.services.render_history import RENDER_HISTORY_ARTIFACT
from app.services.video_spec import external_video_format_errors


def png(color: str, size: tuple[int, int] = (48, 48)) -> bytes:
    result = io.BytesIO()
    Image.new("RGB", size, color).save(result, format="PNG")
    return result.getvalue()


def test_video_approval_binds_actor_and_frame_bytes(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    (tmp_path / "scene.png").write_bytes(png("brown"))
    scene = SimpleNamespace(
        id="scene", sku_id="sku", task_type="scene", status="COMPLETED",
        output_url="/media/scene.png", qa_score=7.5, qa_feedback="",
        image_check={"status": "PASSED", "method": "vision",
                     "output_sha256": hashlib.sha256(png("brown")).hexdigest()},
    )

    async def exercise() -> None:
        approved = await video_evidence.freeze_video_frame(
            scene, sku_id="sku", workspace_id="ws", approved_by="operator",
            approved_at="2026-12-08T00:00:00Z", preview_only=False,
        )
        assert approved["approved_by"] == "operator"
        assert "source_ref" not in video_evidence.public_video_approval(approved)
        assert (await video_evidence.read_approved_frame(
            approved, scene_task_id="scene", workspace_id="ws", preview_only=False,
        ))[0] == png("brown")
        scene.media_review = {"status": "REJECTED", "output_sha256": approved["source_sha256"]}
        with pytest.raises(video_evidence.VideoEvidenceError, match="首帧场景图已被素材审校退回"):
            await video_evidence.freeze_video_frame(
                scene, sku_id="sku", workspace_id="ws", approved_by="operator",
                approved_at="2026-12-08T00:00:00Z", preview_only=False,
            )
        with pytest.raises(video_evidence.VideoEvidenceError, match="首帧场景图已被素材审校退回"):
            await video_evidence.read_approved_frame(
                approved, scene_task_id="scene", workspace_id="ws", preview_only=False,
                scene_review=scene.media_review,
            )
        with pytest.raises(video_evidence.VideoEvidenceError, match="首帧场景图已被素材审校退回"):
            await video_evidence.read_approved_frame(
                {**approved, "frame_rejected_review_id": "review-rejected"}, scene_task_id="scene",
                workspace_id="ws", preview_only=False,
            )
        (tmp_path / "scene.png").write_bytes(png("orange"))
        with pytest.raises(video_evidence.VideoEvidenceError, match="视觉质检证据"):
            await video_evidence.freeze_video_frame(
                scene, sku_id="sku", workspace_id="ws", approved_by="operator",
                approved_at="2026-12-08T00:00:00Z", preview_only=False,
            )
        with pytest.raises(video_evidence.VideoEvidenceError, match="字节已变化"):
            await video_evidence.read_approved_frame(
                approved, scene_task_id="scene", workspace_id="ws", preview_only=False,
            )
        scene.qa_score = None
        with pytest.raises(video_evidence.VideoEvidenceError, match="质检达标"):
            await video_evidence.freeze_video_frame(
                scene, sku_id="sku", workspace_id="ws", approved_by="operator",
                approved_at="2026-12-08T00:00:00Z", preview_only=False,
            )

    asyncio.run(exercise())


def test_video_rejects_renamed_image(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    (tmp_path / "wrong.mp4").write_bytes(png("black"))
    with pytest.raises(video_evidence.VideoEvidenceError, match="受支持的 MP4"):
        asyncio.run(video_evidence.verify_video("/media/wrong.mp4"))


@pytest.mark.parametrize("artifact_type", ["product_composite", "external_image"])
def test_artifact_frame_requires_current_photo_review_and_verified_bytes(tmp_path, monkeypatch, artifact_type) -> None:
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    frame = png("brown")
    frame_file = tmp_path / "composite.png"
    frame_file.write_bytes(frame)
    digest = hashlib.sha256(frame).hexdigest()
    source_hash = hashlib.sha256(png("white")).hexdigest()
    approval = {"source_sha256": digest, "product_source_sha256": source_hash, "scene_review_id": "review"}
    metadata = {"content_sha256": digest, "submitted_by": "editor"}
    if artifact_type == "product_composite":
        metadata["source_sha256"] = source_hash
    else:
        approval["scene_artifact_type"] = artifact_type
    review = {"status": "APPROVED", "id": "review", "reviewed_by": "reviewer", "reviewed_at": "2026-12-09",
              "source_sha256": source_hash, "output_sha256": digest}
    args = {"workspace_id": "ws", "artifact_type": artifact_type, "artifact_ref": "/media/composite.png",
            "metadata": metadata}

    assert asyncio.run(video_evidence.read_artifact_frame(
        approval, **args, product_source_sha256=source_hash, review=review,
    ))[0] == frame
    with pytest.raises(video_evidence.VideoEvidenceError, match="图片须通过素材审校"):
        asyncio.run(video_evidence.read_artifact_frame(
            approval, **args, product_source_sha256=source_hash, review={**review, "reviewed_by": "editor"},
        ))
    with pytest.raises(video_evidence.VideoEvidenceError, match="审校已更新"):
        asyncio.run(video_evidence.read_artifact_frame(
            approval, **args, product_source_sha256=source_hash, review={**review, "id": "new-review"},
        ))
    with pytest.raises(video_evidence.VideoEvidenceError, match="货源原图已变更"):
        asyncio.run(video_evidence.read_artifact_frame(
            approval, **args, product_source_sha256="new-photo", review=review,
        ))
    with pytest.raises(video_evidence.VideoEvidenceError, match="已被素材审校退回"):
        asyncio.run(video_evidence.read_artifact_frame(
            approval, **args, product_source_sha256=source_hash, review={**review, "status": "REJECTED"},
        ))
    frame_file.write_bytes(png("white"))
    with pytest.raises(video_evidence.VideoEvidenceError, match="字节已变化"):
        asyncio.run(video_evidence.read_artifact_frame(
            approval, **args, product_source_sha256=source_hash, review=review,
        ))


def test_external_video_checks_task_ratio_and_duration_across_resolutions() -> None:
    spec = {"aspect_ratio": "9:16", "video_duration": "8s"}
    assert external_video_format_errors(spec, {
        "width": 720, "height": 1280, "duration_seconds": 8.04,
    }) == []
    assert external_video_format_errors(spec, {
        "width": 1920, "height": 1080, "duration_seconds": 5.0,
    }) == ["比例应为 9:16，实际尺寸 1920×1080", "时长应为 8 秒，实际 5.00 秒"]


def test_retired_approved_output_is_recoverable_only_in_internal_export(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    source, old_content = png("brown"), png("green")
    (tmp_path / "source.png").write_bytes(source)
    (tmp_path / "retired.png").write_bytes(old_content)
    source_hash, old_hash = (hashlib.sha256(data).hexdigest() for data in (source, old_content))
    history = {
        "id": "history-1", "artifact_type": RENDER_HISTORY_ARTIFACT, "url": "/media/retired.png",
        "metadata": {"media_sha256": old_hash, "task_id": "prior-render"},
        "media_review": {
            "id": "old-review", "status": "APPROVED", "reviewed_at": "2026-12-08T10:00:00Z",
            "reviewed_by": "reviewer", "source_sha256": source_hash, "output_sha256": old_hash,
        },
    }

    def archive(delivery=False):
        return asyncio.run(build_sku_archive_with_media(
            "SKU", "Fixture", [], source_images=["/media/source.png"], artifacts=[history],
            delivery_workspace="workspace_default" if delivery else None,
        ))

    with pytest.raises(NoApprovedMedia, match="没有可交付"):
        archive(delivery=True)
    with zipfile.ZipFile(io.BytesIO(archive())) as bundle:
        item = json.loads(bundle.read("manifest.json"))["artifacts"][0]
        assert item["archive_path"].startswith("history/")
        assert item["media_review"] == history["media_review"]
        assert bundle.read(item["archive_path"]) == old_content
    (tmp_path / "retired.png").write_bytes(png("red"))
    with zipfile.ZipFile(io.BytesIO(archive())) as bundle:
        item = json.loads(bundle.read("manifest.json"))["artifacts"][0]
        assert item["archive_path"] is None
        assert "留存摘要不一致" in item["media_error"]


@pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="FFmpeg required")
def test_decoded_video_export_covers_exact_bytes(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    file = tmp_path / "clip.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=12",
            "-t", "1", "-c:v", "mpeg4", str(file),
        ],
        check=True, timeout=20,
    )
    proof = asyncio.run(video_evidence.verify_video("/media/clip.mp4"))
    assert proof["status"] == "DECODED"
    assert proof["frames"] == 12
    assert proof["duration_seconds"] == pytest.approx(1)
    assert proof["content_sha256"] == hashlib.sha256(file.read_bytes()).hexdigest()
    task = {
        "slot_index": 8, "task_type": "video", "status": "COMPLETED",
        "output_url": "/media/clip.mp4", "video_check": proof,
    }

    def exported() -> tuple[dict, bytes | None]:
        blob = asyncio.run(build_sku_archive_with_media("SKU", "Fixture", [task]))
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            manifest = json.loads(archive.read("manifest.json"))["tasks"][0]
            path = manifest["archive_path"]
            return manifest, archive.read(path) if path else None

    manifest, media = exported()
    assert manifest["video_check"] == proof
    assert media == file.read_bytes()

    source = png("brown")
    (tmp_path / "source.png").write_bytes(source)
    task["video_check"] = {**proof, "origin": "external_upload", "uploaded_by": "uploader"}
    task["media_review"] = {
        "id": "legacy-approval", "status": "APPROVED", "reviewed_by": "uploader",
        "reviewed_at": "2026-12-08T10:00:00Z", "source_sha256": hashlib.sha256(source).hexdigest(),
        "output_sha256": proof["content_sha256"],
    }
    with pytest.raises(NoApprovedMedia):
        asyncio.run(build_sku_archive_with_media(
            "SKU", "Fixture", [task], source_images=["/media/source.png"], delivery_workspace="workspace",
        ))

    file.write_bytes(file.read_bytes()[:-32])
    manifest, media = exported()
    assert manifest["media_error"] == "媒体字节与已检查的成片不一致"
    assert media is None


@pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="FFmpeg required")
def test_delivery_profiles_select_reviewed_bytes_and_check_playback_geometry(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    original = tmp_path / "original.png"
    original.write_bytes(png("brown"))
    portrait = tmp_path / "portrait.png"
    portrait.write_bytes(png("brown", (48, 64)))
    square = tmp_path / "square.png"
    square.write_bytes(png("brown"))
    video = tmp_path / "vertical.mp4"
    rotated = tmp_path / "rotated.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=54x96:rate=8",
            "-t", "5", "-c:v", "mpeg4", str(video),
        ],
        check=True, timeout=20,
    )
    subprocess.run(
        ["ffmpeg", "-v", "error", "-display_rotation", "90", "-i", str(video), "-c", "copy", str(rotated)],
        check=True, timeout=20,
    )

    async def exercise() -> None:
        checks = [None, None, await video_evidence.inspect_video_bytes(video.read_bytes()),
                  await video_evidence.inspect_video_bytes(rotated.read_bytes())]
        assert int(checks[-1]["rotation_degrees"]) != 0
        source_hash = hashlib.sha256(original.read_bytes()).hexdigest()
        artifacts = []
        for index, (path, evidence) in enumerate(zip((portrait, square, video, rotated), checks)):
            artifacts.append({
                "id": str(index), "artifact_type": "external_video" if evidence else "external_image",
                "url": f"/media/{path.name}", "label": path.name,
                "media_review": {
                    "id": f"review-{index}", "status": "APPROVED", "reviewed_by": "reviewer",
                    "reviewed_at": "2026-12-09T00:00:00Z", "source_sha256": source_hash,
                    "output_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                },
                "metadata": {"video_check": evidence} if evidence else {},
            })
        # Older imports lacked explicit playback geometry. They are rechecked.
        artifacts[2]["metadata"]["video_check"] = {
            key: value for key, value in checks[2].items() if key not in {"rotation_degrees", "sample_aspect_ratio"}
        }
        for profile, compatible, incompatible, original_file in (
            ("ozon_images", "0", "1", portrait),
            ("tiktok_video", "2", "3", video),
        ):
            archive = await build_sku_archive_with_media(
                "SKU", "Fixture", [], source_images=["/media/original.png"], artifacts=artifacts,
                delivery_workspace="workspace_default", delivery_profile_id=profile,
            )
            with zipfile.ZipFile(io.BytesIO(archive)) as package:
                manifest = json.loads(package.read("manifest.json"))
                assert manifest["delivery_profile"]["id"] == profile
                exported, excluded = manifest["artifacts"]
                assert exported["id"] == compatible
                assert excluded["id"] == incompatible
                assert excluded["archive_path"] is None
                assert package.read(exported["archive_path"]) == original_file.read_bytes()
                assert exported["delivery_media"]["content_sha256"] == exported["media_review"]["output_sha256"]
                assert len(package.namelist()) == 2
        with pytest.raises(NoApprovedMedia, match="没有符合"):
            await build_sku_archive_with_media(
                "SKU", "Fixture", [], source_images=["/media/original.png"], artifacts=[artifacts[3]],
                delivery_workspace="workspace_default", delivery_profile_id="tiktok_video",
            )

    asyncio.run(exercise())


def test_comfy_saves_configured_private_output_without_redirect(monkeypatch) -> None:
    calls = []

    async def save(name, content, mime):
        assert (name, content, mime) == ("scene & clip.mp4", b"fixture", "video/mp4")
        return "/media/saved.mp4"

    def handler(request: httpx.Request):
        calls.append(request.url)
        if request.url.path == "/view":
            return httpx.Response(200, content=b"fixture", headers={"Content-Type": "video/mp4"})
        pytest.fail(f"Unexpected URL {request.url}")

    async def exercise() -> None:
        monkeypatch.setattr(storage, "store_bytes", save)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            renderer = ComfyUIClient("http://127.0.0.1:8188", http=http)
            saved = await renderer._save_output(http, "scene & clip.mp4", "output files")
            assert saved == "/media/saved.mp4"
        assert len(calls) == 1
        assert calls[0].host == "127.0.0.1"
        assert calls[0].params["filename"] == "scene & clip.mp4"

    asyncio.run(exercise())
