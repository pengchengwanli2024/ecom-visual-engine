"""Versioned delivery presets for the workbench's production recipes."""

import hashlib
import io
from fractions import Fraction
from typing import Any, Literal

from PIL import Image

from app.services.video_evidence import VideoEvidenceError, inspect_video_bytes
from app.services.video_spec import VIDEO_SECONDS

DeliveryProfileId = Literal["amazon_images", "ozon_images", "tiktok_video"]

DELIVERY_PROFILES: dict[DeliveryProfileId, dict[str, Any]] = {
    "amazon_images": {
        "id": "amazon_images",
        "version": 1,
        "label": "Amazon 商品图",
        "kind": "image",
        "formats": ["image/jpeg", "image/png"],
        "longest_edge_pixels": {"min": 500, "max": 10_000},
        "description": "最长边 500 至 10,000 像素的 JPEG 或 PNG 图片",
    },
    "ozon_images": {
        "id": "ozon_images",
        "version": 1,
        "label": "Ozon 商品图",
        "kind": "image",
        "aspect_ratio": "3:4",
        "formats": ["image/jpeg", "image/png"],
        "description": "3:4 的 JPEG 或 PNG 图片",
    },
    "tiktok_video": {
        "id": "tiktok_video",
        "version": 1,
        "label": "TikTok 竖版视频",
        "kind": "video",
        "aspect_ratio": "9:16",
        "formats": ["video/mp4", "video/webm"],
        "duration_seconds": sorted(VIDEO_SECONDS.values()),
        "duration_tolerance_seconds": 0.25,
        "description": "9:16、5 / 8 / 10 秒的 MP4 或 WebM 视频",
    },
}

_EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
}


class DeliveryMediaMismatch(ValueError):
    """The reviewed file does not satisfy the selected delivery preset."""


def _inspect_delivery_image(content: bytes) -> dict[str, Any]:
    try:
        with Image.open(io.BytesIO(content)) as bitmap:
            width, height = bitmap.size
            if bitmap.getexif().get(274) in (5, 6, 7, 8):
                width, height = height, width
            mime = Image.MIME.get(bitmap.format)
            bitmap.load()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise DeliveryMediaMismatch("图片文件无法解码") from exc
    if width <= 0 or height <= 0:
        raise DeliveryMediaMismatch("图片尺寸无效")
    return {
        "mime": mime, "width": width, "height": height,
        "display_ratio": Fraction(width, height),
    }


async def _inspect_delivery_video(content: bytes, evidence: dict[str, Any] | None) -> dict[str, Any]:
    decoded = evidence or {}
    # Earlier checks did not retain display geometry. Re-probe those files.
    if (
        decoded.get("status") != "DECODED"
        or decoded.get("content_sha256") != hashlib.sha256(content).hexdigest()
        or "rotation_degrees" not in decoded
        or "sample_aspect_ratio" not in decoded
    ):
        try:
            decoded = await inspect_video_bytes(content)
        except VideoEvidenceError as exc:
            raise DeliveryMediaMismatch(str(exc)) from exc
    try:
        width, height = decoded["width"], decoded["height"]
        sar = decoded["sample_aspect_ratio"]
        sample_ratio = Fraction(1) if sar in {"N/A", "0:1", "0:0"} else Fraction(sar.replace(":", "/"))
        rotation = Fraction(str(decoded["rotation_degrees"])) % 360
        if rotation not in (0, 90, 180, 270) or sample_ratio <= 0 or min(width, height) <= 0:
            raise ValueError("invalid display geometry")
        ratio = Fraction(width, height) * sample_ratio
        if rotation in (90, 270):
            ratio = 1 / ratio
    except (KeyError, TypeError, ValueError, ZeroDivisionError) as exc:
        raise DeliveryMediaMismatch("视频显示比例无法核验") from exc
    return {
        "mime": decoded["mime"], "width": width, "height": height,
        "display_ratio": ratio, "rotation_degrees": int(rotation), "sample_aspect_ratio": str(sample_ratio),
        "duration_seconds": decoded["duration_seconds"],
    }


async def verify_delivery_media(
    profile: dict[str, Any], content: bytes, *, video_evidence: dict[str, Any] | None = None,
) -> dict[str, Any]:
    measured = (
        await _inspect_delivery_video(content, video_evidence)
        if profile["kind"] == "video" else _inspect_delivery_image(content)
    )
    ratio = measured["display_ratio"]
    expected_ratio = profile.get("aspect_ratio")
    if measured["mime"] not in profile["formats"] or (
        expected_ratio and ratio != Fraction(expected_ratio.replace(":", "/"))
    ):
        raise DeliveryMediaMismatch(f'需要 {profile["description"]}')
    if edge_limits := profile.get("longest_edge_pixels"):
        longest_edge = max(measured["width"], measured["height"])
        if not edge_limits["min"] <= longest_edge <= edge_limits["max"]:
            raise DeliveryMediaMismatch(f'最长边为 {longest_edge} 像素，需要 {profile["description"]}')
    if profile["kind"] == "video" and not any(
        abs(measured["duration_seconds"] - seconds) <= profile["duration_tolerance_seconds"]
        for seconds in profile["duration_seconds"]
    ):
        raise DeliveryMediaMismatch(f'实际时长 {measured["duration_seconds"]:.2f} 秒，需要 {profile["description"]}')
    measured["display_ratio"] = f"{ratio.numerator}:{ratio.denominator}"
    measured["extension"] = _EXTENSIONS[measured["mime"]]
    measured["content_sha256"] = hashlib.sha256(content).hexdigest()
    return measured
