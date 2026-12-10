"""Freeze a reviewed scene and verify generated clips using their stored bytes."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import math
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import Any

from PIL import Image, UnidentifiedImageError

from app.config import get_settings
from app.services.product_composite import ARTIFACT_TYPE as COMPOSITE_ARTIFACT_TYPE
from app.services.media_review import approved_media, managed_media_identity
from app.services.preview import PREVIEW_NOTE
from app.services.qa_policy import is_approved_video_source
from app.services.storage import load_binary_ref, managed_object_key, workspace_object_prefix


class VideoEvidenceError(ValueError):
    """A media check failed and execution must stop or wait for approval."""


FRAME_REJECTED = "首帧场景图已被素材审校退回，请重新选择并批准首帧"
FRAME_SOURCE_CHANGED = "首帧对应的货源原图已变更，请重新核对素材并批准首帧"
FRAME_REVIEW_CHANGED = "首帧素材审校已更新，请重新选择并批准首帧"
VIDEO_FRAME_ARTIFACT_TYPES = (COMPOSITE_ARTIFACT_TYPE, "external_image")


def approved_frame_artifact_type(approval: dict[str, Any]) -> str:
    # Older approvals only permitted composite images.
    return approval.get("scene_artifact_type", COMPOSITE_ARTIFACT_TYPE)


def scene_review_rejects_frame(review: dict[str, Any] | None, digest: str | None) -> bool:
    return bool(
        digest and review and review.get("status") == "REJECTED"
        and review.get("output_sha256") == digest
    )


def video_frame_rejected(
    approval: dict[str, Any] | None, scene_review: dict[str, Any] | None = None,
) -> bool:
    return bool(approval and (
        approval.get("frame_rejected_review_id")
        or scene_review_rejects_frame(scene_review, approval.get("source_sha256"))
    ))


async def _read_frame(
    url: str, workspace_id: str, *, raise_on_unavailable: bool = False,
) -> tuple[bytes, str]:
    key = managed_object_key(url)
    managed_here = bool(key and key.startswith(workspace_object_prefix(workspace_id)))
    if key and get_settings().app_env.strip().lower() != "production" and key.startswith(("uploads/", "renders/")):
        managed_here = True
    if not url.startswith("/media/") and not managed_here:
        raise VideoEvidenceError("请先将场景图保存到当前工作区的媒体库")
    media = await load_binary_ref(url, max_bytes=20_000_000, raise_on_unavailable=raise_on_unavailable)
    if not media or not media[0] or not media[1].startswith("image/"):
        raise VideoEvidenceError("无法读取已审核场景的图片字节")
    try:
        with Image.open(io.BytesIO(media[0])) as frame:
            frame.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise VideoEvidenceError("已审核场景的图像文件无法解码") from exc
    return media[0], media[2]


async def freeze_video_frame(
    source: Any, *, sku_id: str, workspace_id: str, approved_by: str, approved_at: str, preview_only: bool,
) -> dict[str, Any]:
    if not is_approved_video_source(
        task_sku_id=source.sku_id,
        request_sku_id=sku_id,
        task_type=source.task_type,
        status=source.status,
        qa_score=source.qa_score,
        output_url=source.output_url,
        allow_unscored_preview=preview_only and source.qa_feedback == PREVIEW_NOTE,
    ):
        raise VideoEvidenceError("首帧须为同一 SKU 中质检达标的场景图")
    content, _ = await _read_frame(source.output_url, workspace_id)
    digest = hashlib.sha256(content).hexdigest()
    if scene_review_rejects_frame(getattr(source, "media_review", None), digest):
        raise VideoEvidenceError(FRAME_REJECTED)
    image_check = getattr(source, "image_check", None) or {}
    if not preview_only and (
        image_check.get("status") != "PASSED" or image_check.get("method") != "vision"
        or image_check.get("output_sha256") != digest
    ):
        raise VideoEvidenceError("首帧缺少与当前图片匹配的视觉质检证据")
    return {
        "scene_task_id": source.id,
        **({"product_source_sha256": image_check["source_sha256"]} if image_check.get("source_sha256") else {}),
        "source_ref": source.output_url,
        "source_sha256": digest,
        "semantic_frame": not preview_only,
        "approved_by": approved_by,
        "approved_at": approved_at,
        "preview_only": preview_only,
    }


async def read_approved_frame(
    approval: dict[str, Any] | None, *, scene_task_id: str | None, workspace_id: str,
    preview_only: bool, scene_review: dict[str, Any] | None = None,
) -> tuple[bytes, str]:
    if video_frame_rejected(approval, scene_review):
        raise VideoEvidenceError(FRAME_REJECTED)
    if (
        not approval or not scene_task_id or approval.get("scene_task_id") != scene_task_id
        or not approval.get("approved_by") or not approval.get("approved_at")
        or approval.get("preview_only") is not preview_only
        or (not preview_only and approval.get("semantic_frame") is not True)
    ):
        raise VideoEvidenceError("请重新审核场景首帧")
    content, filename = await _read_frame(str(approval.get("source_ref") or ""), workspace_id)
    if hashlib.sha256(content).hexdigest() != approval.get("source_sha256"):
        raise VideoEvidenceError("已批准的首帧字节已变化，请重新审核场景首帧")
    return content, filename


async def read_artifact_frame(
    approval: dict[str, Any], *, workspace_id: str, product_source_sha256: str | None,
    artifact_type: str, artifact_ref: str, metadata: dict[str, Any], review: dict[str, Any] | None,
    raise_on_unavailable: bool = False,
) -> tuple[bytes, str]:
    if reason := approval.get("frame_invalidated_reason"):
        raise VideoEvidenceError(reason)
    if video_frame_rejected(approval, review):
        raise VideoEvidenceError(FRAME_REJECTED)
    if (
        not product_source_sha256 or approval.get("product_source_sha256") != product_source_sha256
        or (artifact_type == COMPOSITE_ARTIFACT_TYPE and metadata.get("source_sha256") != product_source_sha256)
    ):
        raise VideoEvidenceError(FRAME_SOURCE_CHANGED)
    if (
        artifact_type not in VIDEO_FRAME_ARTIFACT_TYPES or approved_frame_artifact_type(approval) != artifact_type
        or not managed_media_identity(artifact_ref, workspace_id)
    ):
        raise VideoEvidenceError("找不到已批准的首帧素材")
    frame_sha = approval.get("source_sha256")
    if metadata.get("content_sha256") != frame_sha or not approved_media(
        review, source_sha256=product_source_sha256, output_sha256=frame_sha,
        submitted_by=metadata.get("submitted_by"),
    ):
        raise VideoEvidenceError("图片须通过素材审校后才能用作首帧")
    if approval.get("scene_review_id") != review["id"]:
        raise VideoEvidenceError(FRAME_REVIEW_CHANGED)
    content, filename = await _read_frame(artifact_ref, workspace_id, raise_on_unavailable=raise_on_unavailable)
    if hashlib.sha256(content).hexdigest() != frame_sha:
        raise VideoEvidenceError("已批准的首帧字节已变化，请重新审核场景首帧")
    return content, filename


def public_video_approval(approval: dict[str, Any] | None) -> dict[str, Any] | None:
    if approval is None:
        return None
    # The stored ref may be a private object URL. Export only what is needed
    # to verify the reviewer and the approved image's checksum.
    return {key: value for key, value in approval.items() if key != "source_ref"}


async def verify_video(output_url: str) -> dict[str, Any]:
    media = await load_binary_ref(output_url, max_bytes=80_000_000)
    if not media or not media[0]:
        raise VideoEvidenceError("无法读取成片，或文件超过 80 MB")
    return await inspect_video_bytes(media[0])


async def inspect_video_bytes(content: bytes) -> dict[str, Any]:
    if content[4:8] == b"ftyp":
        container, mime = "mov", "video/mp4"
    elif content.startswith(b"\x1a\x45\xdf\xa3"):
        container, mime = "matroska", "video/webm"
    else:
        raise VideoEvidenceError("成片不是受支持的 MP4 或 WebM 视频")

    with tempfile.TemporaryDirectory(prefix="ecomflow-video-") as directory:
        path = Path(directory) / "clip"
        path.write_bytes(content)
        try:
            process = await asyncio.create_subprocess_exec(
                "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-max_alloc", "134217728",
                "-threads", "2", "-err_detect", "explode", "-f", container, "-i", str(path),
                "-count_frames", "-show_entries",
                "stream=codec_type,codec_name,width,height,nb_read_frames,duration,sample_aspect_ratio"
                ":stream_disposition=attached_pic:stream_side_data=rotation:stream_tags=rotate:format=duration",
                "-of", "json", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            )
        except FileNotFoundError as exc:
            raise VideoEvidenceError("渲染节点缺少 ffprobe，无法验收成片") from exc
        try:
            stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=30)
        except (TimeoutError, asyncio.CancelledError) as exc:
            if process.returncode is None:
                with suppress(ProcessLookupError):
                    process.kill()
            await process.wait()
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise VideoEvidenceError("视频解码检查超时") from exc
    if process.returncode != 0 or stderr.strip():
        raise VideoEvidenceError("视频解码失败或文件不完整")
    try:
        report = json.loads(stdout)
        streams = report.get("streams", [])
        video = next(row for row in streams if row["codec_type"] == "video" and not row.get("disposition", {}).get("attached_pic"))
        frames, width, height = int(video["nb_read_frames"]), int(video["width"]), int(video["height"])
        duration_value = video.get("duration")
        if duration_value in (None, "N/A"):
            duration_value = report.get("format", {}).get("duration")
        duration = float(duration_value or 0)
    except (StopIteration, TypeError, ValueError, KeyError) as exc:
        raise VideoEvidenceError("文件没有可解码的有效视频轨") from exc
    if frames < 2 or width < 1 or height < 1 or not math.isfinite(duration) or duration <= 0:
        raise VideoEvidenceError("视频轨时长或解码帧数无效")
    rotation = next(
        (row["rotation"] for row in video.get("side_data_list", []) if "rotation" in row),
        video.get("tags", {}).get("rotate", 0),
    )
    return {
        "status": "DECODED",
        "content_sha256": hashlib.sha256(content).hexdigest(),
        "size_bytes": len(content),
        "mime": mime,
        "duration_seconds": duration,
        "width": width,
        "height": height,
        "frames": frames,
        "sample_aspect_ratio": video.get("sample_aspect_ratio") or "1:1",
        "rotation_degrees": rotation,
        "video_codec": video.get("codec_name"),
        "audio_codecs": [row.get("codec_name") for row in streams if row.get("codec_type") == "audio"],
    }
