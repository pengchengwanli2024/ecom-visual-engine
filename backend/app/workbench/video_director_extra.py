"""视频导演台增强路由（逐帧拉片抽帧 / 同源封面落盘 / 4轨混音ffmpeg导出 / 空景双视角 / 角色肖像合规）。

严格安全边界：
- 所有媒体引用均经过工作区隔离与 SSRF / 路径穿越校验（上限 <= 200MB）；
- 所有 ffmpeg / ffprobe 调用均使用 `asyncio.create_subprocess_exec`（严禁 `shell=True`），并附带硬超时与进程回收；
- 缺失 ffmpeg / ffprobe 时严格 fail-closed 返回 HTTP 503 + `{"status": "HOLD", "reason": "ffmpeg_unavailable"}`。
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import io
import json
import math
import shutil
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Body, Depends
from fastapi.responses import JSONResponse
from PIL import Image, ImageDraw, ImageFont, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BrandPreset, RenderTask, SkuArtifact, SkuProject
from app.services.storage import (
    MEDIA_PROXY_PREFIX,
    decode_data_url,
    load_binary_ref,
    managed_object_key,
    sign_media_ref,
    sign_media_refs,
    store_bytes,
)
from app.workbench import continuity, media_grid, storyboard as sb_mod
from app.workbench.extras import load, save
from app.workbench.service import WorkbenchError
from app.workbench.shape import now_iso
from app.workbench.sse import hub as workbench_sse_hub
from app.workbench.workspaces import current_user_id, current_workspace_id

MAX_SAFE_IMAGE_PIXELS = 89_478_485


def _parse_finite_float(
    value: Any,
    *,
    field_name: str,
    minimum: float | None = None,
    maximum: float | None = None,
) -> float:
    if isinstance(value, bool):
        raise WorkbenchError(400, f"字段 {field_name} 必须为有效数字")
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise WorkbenchError(400, f"字段 {field_name} 必须为有效数字") from exc
    if not math.isfinite(num):
        raise WorkbenchError(400, f"字段 {field_name} 不能为 NaN 或无穷大")
    if minimum is not None and num < minimum:
        raise WorkbenchError(400, f"字段 {field_name} 不能小于 {minimum}")
    if maximum is not None and num > maximum:
        raise WorkbenchError(400, f"字段 {field_name} 不能大于 {maximum}")
    return num
from app.database import get_db_session

router = APIRouter(tags=["video-director-extra"])

MAX_VIDEO_MEDIA_BYTES = 200 * 1024 * 1024
MAX_EXTRACT_FRAMES = 12
FFPROBE_TIMEOUT_SEC = 30
EXPORT_TIMEOUT_SEC = 90
MAX_EXPORT_LONG_EDGE = 1920


class FfmpegUnavailableError(RuntimeError):
    """Raised when ffmpeg or ffprobe binary is missing on the host."""


def _ffmpeg_hold_response(detail: str | None = None) -> JSONResponse:
    msg = detail or "当前运行节点缺少 ffmpeg 或 ffprobe，已安全阻断抽帧/导出（HOLD）"
    return JSONResponse(
        {
            "status": "HOLD",
            "reason": "ffmpeg_unavailable",
            "error": msg,
            "detail": msg,
        },
        status_code=503,
    )


def _require_binary(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise FfmpegUnavailableError(f"缺少系统工具 {name}")
    return found


async def _run_exec(
    cmd: list[str],
    *,
    timeout_sec: int,
    error_prefix: str,
) -> tuple[bytes, bytes]:
    try:
        process = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError as exc:
        raise FfmpegUnavailableError(f"缺少系统可执行文件: {cmd[0]}") from exc

    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=timeout_sec
        )
    except (TimeoutError, asyncio.CancelledError) as exc:
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
        with suppress(Exception):
            await process.wait()
        if isinstance(exc, asyncio.CancelledError):
            raise
        raise WorkbenchError(504, f"{error_prefix}超时（超过 {timeout_sec}s）") from exc

    if process.returncode != 0:
        err_text = stderr.decode("utf-8", errors="ignore").strip()[-240:]
        raise WorkbenchError(422, f"{error_prefix}失败：{err_text or '媒体解码异常'}")
    return stdout, stderr


async def _load_workspace_media_bytes(
    media_ref: str,
    workspace_id: str,
    *,
    max_bytes: int = MAX_VIDEO_MEDIA_BYTES,
    expected_prefix: str | None = None,
) -> tuple[bytes, str]:
    """加载受工作区与 SSRF 约束保护的媒体字节（支持 /media/、/studio-assets/、受控对象存储、Data URL 或公网 URL）。"""
    cleaned = str(media_ref or "").strip()
    if not cleaned:
        raise WorkbenchError(400, "媒体地址不能为空")
    if "\x00" in cleaned:
        raise WorkbenchError(400, "非法媒体路径")

    if cleaned.startswith("data:"):
        decoded = decode_data_url(cleaned)
        if decoded is None:
            raise WorkbenchError(400, "无法解析 Data URL")
        content, mime = decoded
        if expected_prefix and not str(mime or "").lower().startswith(expected_prefix):
            raise WorkbenchError(400, f"Data URL 必须为 {expected_prefix}* 类型")
        if len(content) > max_bytes:
            raise WorkbenchError(413, f"媒体体积超过 {max_bytes // (1024 * 1024)}MB 上限")
        if not content:
            raise WorkbenchError(400, "媒体内容为空")
        return content, mime

    if cleaned.startswith("/media/"):
        path = media_grid._resolve_safe_local_media_path(cleaned, workspace_id)
        try:
            if path.stat().st_size > max_bytes:
                raise WorkbenchError(413, f"媒体体积超过 {max_bytes // (1024 * 1024)}MB 上限")
            return path.read_bytes(), path.suffix.lstrip(".") or "bin"
        except WorkbenchError:
            raise
        except OSError as exc:
            raise WorkbenchError(404, "无法读取本地媒体文件") from exc

    if cleaned.startswith(media_grid.STUDIO_ASSETS_PREFIX):
        path = media_grid._resolve_safe_studio_asset_path(cleaned)
        try:
            if path.stat().st_size > max_bytes:
                raise WorkbenchError(413, f"媒体体积超过 {max_bytes // (1024 * 1024)}MB 上限")
            return path.read_bytes(), path.suffix.lstrip(".") or "bin"
        except WorkbenchError:
            raise
        except OSError as exc:
            raise WorkbenchError(404, "无法读取内置素材文件") from exc

    managed_key = managed_object_key(cleaned)
    if managed_key is not None:
        media_grid._validate_managed_object_key(cleaned, managed_key, workspace_id)
        loaded = await load_binary_ref(
            cleaned, max_bytes=max_bytes, raise_on_unavailable=True
        )
        if loaded is None or not loaded[0]:
            raise WorkbenchError(404, "无法读取受控对象存储中的媒体文件")
        return loaded[0], loaded[1]

    parsed = urlparse(cleaned)
    if parsed.scheme in {"http", "https"}:
        host = (parsed.hostname or "").lower().rstrip(".")
        if host in {"localhost", "127.0.0.1", "::1"}:
            if parsed.path.startswith("/media/"):
                path = media_grid._resolve_safe_local_media_path(parsed.path, workspace_id)
                try:
                    if path.stat().st_size > max_bytes:
                        raise WorkbenchError(413, f"媒体体积超过 {max_bytes // (1024 * 1024)}MB 上限")
                    return path.read_bytes(), path.suffix.lstrip(".") or "bin"
                except WorkbenchError:
                    raise
                except OSError as exc:
                    raise WorkbenchError(404, "无法读取本地媒体文件") from exc
            if parsed.path.startswith(MEDIA_PROXY_PREFIX):
                proxy_key = managed_object_key(parsed.path)
                media_grid._validate_managed_object_key(parsed.path, proxy_key, workspace_id)
                loaded = await load_binary_ref(
                    parsed.path, max_bytes=max_bytes, raise_on_unavailable=True
                )
                if loaded is None or not loaded[0]:
                    raise WorkbenchError(404, "无法读取受控对象存储中的媒体文件")
                return loaded[0], loaded[1]
            raise WorkbenchError(400, "禁止访问非媒体本机地址")

        loaded = await load_binary_ref(
            cleaned, max_bytes=max_bytes, raise_on_unavailable=False
        )
        if loaded is None or not loaded[0]:
            raise WorkbenchError(400, "无法读取该远程媒体链接或地址受安全策略限制")
        return loaded[0], loaded[1]

    raise WorkbenchError(400, "非法媒体地址：仅支持 /media/、受控对象存储或公网媒体链接")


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


def _build_subtitle_overlay_png(
    text: str,
    *,
    width: int,
    height: int,
    safe_zone: str,
) -> bytes:
    """用 Pillow 绘制透明字幕条 PNG（兼容无 libass/freetype 的 ffmpeg 环境）。"""
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    cleaned = " ".join(str(text or "").split())[:64]
    if not cleaned:
        buf = io.BytesIO()
        canvas.save(buf, format="PNG")
        return buf.getvalue()

    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()
    bar_h = max(44, height // 14)
    if "bottom_20pct" in safe_zone:
        y1 = int(height * 0.78)
    elif "bottom_18pct" in safe_zone or "bottom_12pct" in safe_zone:
        y1 = int(height * 0.82)
    else:
        y1 = int(height * 0.85)
    y0 = max(0, y1 - bar_h)
    pad_x = max(24, width // 16)
    right_margin = int(width * 0.16) if "right_15pct" in safe_zone else pad_x
    x0 = pad_x
    x1 = max(x0 + 80, width - right_margin)

    draw.rounded_rectangle(
        (x0, y0, x1, y1),
        radius=10,
        fill=(11, 12, 14, 185),
        outline=(255, 255, 255, 48),
        width=1,
    )
    tx = x0 + 16
    ty = y0 + max(8, (bar_h - 14) // 2)
    draw.text((tx, ty), cleaned, fill=(255, 255, 255, 245), font=font)

    buf = io.BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()


async def extract_video_frames(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """LibTV 逐帧拉片：安全校验视频源，通过 ffprobe/ffmpeg 抽帧并生成 4 轴结构化拆解。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    source_ref = str(payload.get("source_ref") or "").strip()
    if not source_ref:
        raise WorkbenchError(400, "请提供视频地址 source_ref")

    mode = str(payload.get("mode") or "uniform").strip().lower()
    if mode not in {"uniform", "scene"}:
        raise WorkbenchError(400, "mode 仅支持 uniform 或 scene")

    raw_max = payload.get("max_frames", 6)
    if isinstance(raw_max, bool) or not isinstance(raw_max, int):
        raise WorkbenchError(400, "max_frames 必须为 1 到 12 之间的整数")
    max_frames = max(1, min(MAX_EXTRACT_FRAMES, raw_max))

    raw_timestamps = payload.get("timestamps")
    explicit_timestamps: list[float] = []
    if raw_timestamps is not None:
        if not isinstance(raw_timestamps, list):
            raise WorkbenchError(400, "timestamps 必须为秒数数组")
        for item in raw_timestamps[:MAX_EXTRACT_FRAMES]:
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                raise WorkbenchError(400, "timestamps 中的元素必须为有效数字")
            val = float(item)
            if not math.isfinite(val) or val < 0:
                raise WorkbenchError(400, "timestamps 不能为负数或 NaN")
            explicit_timestamps.append(round(val, 3))

    sku, brand = await _load_sku_and_brand(session, sku_id)
    workspace_id = current_workspace_id()

    ffprobe_bin = _require_binary("ffprobe")
    ffmpeg_bin = _require_binary("ffmpeg")

    video_bytes, _ = await _load_workspace_media_bytes(
        source_ref, workspace_id, max_bytes=MAX_VIDEO_MEDIA_BYTES
    )

    with tempfile.TemporaryDirectory(prefix="ecomflow-extract-") as tmpdir:
        tmp_path = Path(tmpdir)
        video_path = tmp_path / "source.mp4"
        video_path.write_bytes(video_bytes)

        probe_stdout, _ = await _run_exec(
            [
                ffprobe_bin,
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-max_alloc",
                "134217728",
                "-show_entries",
                "format=duration:stream=codec_type,width,height,duration",
                "-of",
                "json",
                str(video_path),
            ],
            timeout_sec=FFPROBE_TIMEOUT_SEC,
            error_prefix="视频探测",
        )
        try:
            probe_data = json.loads(probe_stdout or b"{}")
            streams = probe_data.get("streams") or []
            v_stream = next(
                (s for s in streams if s.get("codec_type") == "video"), None
            )
            if not v_stream:
                raise WorkbenchError(422, "目标文件未包含有效视频轨")
            dur_raw = v_stream.get("duration") or (probe_data.get("format") or {}).get(
                "duration"
            )
            duration_sec = float(dur_raw or 0)
            if not math.isfinite(duration_sec) or duration_sec <= 0:
                duration_sec = 3.0
        except WorkbenchError:
            raise
        except Exception as exc:
            raise WorkbenchError(422, "无法解析视频元数据") from exc

        # Determine target timestamps (always capped <= MAX_EXTRACT_FRAMES)
        if explicit_timestamps:
            sample_times = [
                min(max(0.0, t), max(0.0, duration_sec - 0.05))
                for t in explicit_timestamps[:max_frames]
            ]
        else:
            count = min(max_frames, max(1, int(round(duration_sec))))
            if count == 1:
                sample_times = [0.0]
            else:
                step = max(0.05, (duration_sec - 0.08) / count)
                sample_times = [
                    round(min(duration_sec - 0.04, idx * step), 3)
                    for idx in range(count)
                ]

        extracted_paths: list[tuple[float, Path]] = []
        if mode == "scene" and not explicit_timestamps:
            scene_pattern = str(tmp_path / "scene_%03d.png")
            await _run_exec(
                [
                    ffmpeg_bin,
                    "-y",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-i",
                    str(video_path),
                    "-vf",
                    "select='gt(scene,0.25)'",
                    "-vsync",
                    "vfr",
                    "-frames:v",
                    str(max_frames),
                    scene_pattern,
                ],
                timeout_sec=FFPROBE_TIMEOUT_SEC,
                error_prefix="场景抽帧",
            )
            scene_files = sorted(tmp_path.glob("scene_*.png"))[:max_frames]
            if len(scene_files) >= 2:
                for idx, fp in enumerate(scene_files):
                    ts = round((idx / max(1, len(scene_files))) * duration_sec, 2)
                    extracted_paths.append((ts, fp))

        if not extracted_paths:
            for idx, ts in enumerate(sample_times[:max_frames]):
                out_file = tmp_path / f"frame_{idx:03d}.png"
                await _run_exec(
                    [
                        ffmpeg_bin,
                        "-y",
                        "-v",
                        "error",
                        "-protocol_whitelist",
                        "file",
                        "-ss",
                        f"{ts:.3f}",
                        "-i",
                        str(video_path),
                        "-frames:v",
                        "1",
                        str(out_file),
                    ],
                    timeout_sec=FFPROBE_TIMEOUT_SEC,
                    error_prefix="抽帧",
                )
                if out_file.is_file() and out_file.stat().st_size > 0:
                    extracted_paths.append((ts, out_file))

        if not extracted_paths:
            raise WorkbenchError(422, "未能从该视频中抽取有效画面帧")

        document = load()
        sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
        selling_points = [
            str(sp).strip() for sp in (sku.selling_points or []) if str(sp).strip()
        ] or ["核心材质与工艺质感", "日常高频使用便利性", "结构细节与耐用保障"]
        brand_lens = (brand.camera_lens if brand and brand.camera_lens else "Cooke S4 50mm")
        breakdown = sb_mod._build_four_axis_breakdown(
            source_ref=source_ref[:500],
            notes=f"基于真实视频 {duration_sec:.1f}s 抽帧（{len(extracted_paths)} 帧）四轴拆解",
            duration_sec=max(5, min(60, int(round(duration_sec)))),
            product_name=sku.product_name,
            selling_points=selling_points,
            brand_lens=brand_lens,
        )

        beats = breakdown.get("narrative_beats") or []
        cams = breakdown.get("camera_choreography") or []
        frames_out: list[dict[str, Any]] = []
        for idx, (ts, fp) in enumerate(extracted_paths[:MAX_EXTRACT_FRAMES]):
            raw_png = fp.read_bytes()
            sha = hashlib.sha256(raw_png).hexdigest()
            with Image.open(io.BytesIO(raw_png)) as im:
                w, h = im.size
            stored_url = await store_bytes(
                f"deconstruct_{sku.sku_code}_{idx + 1}.png",
                raw_png,
                "image/png",
                workspace_id=workspace_id,
            )
            beat = beats[idx % len(beats)] if beats else {}
            cam = cams[idx % len(cams)] if cams else {}
            frames_out.append(
                {
                    "index": idx,
                    "timestamp_sec": round(float(ts), 2),
                    "url": stored_url,
                    "width": w,
                    "height": h,
                    "sha256": sha,
                    "beat_label": beat.get("beat_title") or f"节拍 #{idx + 1}",
                    "camera_hint": f"{cam.get('shot_size', 'MS')} · {cam.get('movement', 'push')}",
                }
            )

        sku_meta["video_breakdown"] = breakdown
        if isinstance(sku_meta.get("video_storyboard"), dict):
            sku_meta["video_storyboard"]["breakdown"] = copy.deepcopy(breakdown)
            sku_meta["video_storyboard"]["updated_at"] = now_iso()
        save(document)

    return {
        "sku_id": sku.id,
        "source_ref": source_ref[:500],
        "duration_sec": round(duration_sec, 2),
        "frames": frames_out,
        "breakdown": breakdown,
        "extracted_at": now_iso(),
    }


async def set_video_fallback_frame(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """将拉片抽出的同源帧持久化为 SkuArtifact（artifact_type='external_image'），供 approve-videos / 批量矩阵使用。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    frame_url = str(payload.get("frame_url") or "").strip()
    if not frame_url:
        raise WorkbenchError(400, "请提供 frame_url")
    label = str(payload.get("label") or "视频同源降级封面").strip()[:200]

    sku, _brand = await _load_sku_and_brand(session, sku_id)
    workspace_id = current_workspace_id()

    raw_bytes = await media_grid._load_source_image_bytes(frame_url, workspace_id)
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            if (
                opened.width <= 0
                or opened.height <= 0
                or (opened.width * opened.height) > MAX_SAFE_IMAGE_PIXELS
            ):
                raise WorkbenchError(422, "选定封面帧像素尺寸超出安全上限")
            transposed = ImageOps.exif_transpose(opened)
            if (
                transposed.width <= 0
                or transposed.height <= 0
                or (transposed.width * transposed.height) > MAX_SAFE_IMAGE_PIXELS
            ):
                raise WorkbenchError(422, "选定封面帧像素尺寸超出安全上限")
            img = transposed.convert("RGBA" if "A" in transposed.getbands() else "RGB")
            w, h = img.size
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            png_bytes = buf.getvalue()
    except WorkbenchError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise WorkbenchError(422, "无法解码选定封面帧图片") from exc

    sha = hashlib.sha256(png_bytes).hexdigest()
    stored_url = await store_bytes(
        f"fallback_frame_{sku.sku_code}.png",
        png_bytes,
        "image/png",
        workspace_id=workspace_id,
    )
    artifact = SkuArtifact(
        workspace_id=workspace_id,
        sku_id=sku.id,
        artifact_type="external_image",
        url=stored_url,
        label=label,
        meta_json={
            "is_fallback_frame": True,
            "source_origin": "video_frame_deconstruct",
            "original_frame_url": frame_url[:500],
            "content_sha256": sha,
            "width": w,
            "height": h,
            "submitted_by": current_user_id() or "",
        },
    )
    session.add(artifact)
    await session.commit()

    document = load()
    sku_meta = document.setdefault("sku_meta", {}).setdefault(sku.id, {})
    sku_meta["fallback_frame_url"] = stored_url
    sku_meta["fallback_frame_artifact_id"] = artifact.id
    save(document)

    return {
        "ok": True,
        "sku_id": sku.id,
        "artifact": {
            "id": artifact.id,
            "sku_id": artifact.sku_id,
            "artifact_type": artifact.artifact_type,
            "url": stored_url,
            "label": artifact.label,
            "meta_json": artifact.meta_json,
        },
    }


def _resolve_export_dimensions(aspect_ratio: str) -> tuple[int, int]:
    ar = str(aspect_ratio or "9:16").strip()
    if ar == "16:9":
        return 1920, 1080
    if ar == "3:4":
        return 1080, 1440
    if ar == "1:1":
        return 1080, 1080
    return 1080, 1920


async def export_timeline_video(
    session: AsyncSession,
    sku_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """使用 ffmpeg 合成导出 MP4（强制原声 -60dB 静音衰减 + 闪避 BGM + 字幕烧录，输出长边 <= 1920px）。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    sku, _brand = await _load_sku_and_brand(session, sku_id)
    workspace_id = current_workspace_id()

    ffmpeg_bin = _require_binary("ffmpeg")
    ffprobe_bin = _require_binary("ffprobe")

    document = load()
    sku_meta = (document.get("sku_meta") or {}).get(sku.id) or {}
    storyboard = (
        sku_meta.get("video_storyboard")
        if isinstance(sku_meta.get("video_storyboard"), dict)
        else {}
    )
    raw_tl = (
        payload.get("timeline")
        if isinstance(payload.get("timeline"), dict)
        else (storyboard.get("timeline") if isinstance(storyboard.get("timeline"), dict) else {})
    )
    aspect_ratio = str(
        payload.get("aspect_ratio") or storyboard.get("aspect_ratio") or "9:16"
    )
    width, height = _resolve_export_dimensions(aspect_ratio)
    # Enforce hard long-edge cap <= 1920px
    long_edge = max(width, height)
    if long_edge > MAX_EXPORT_LONG_EDGE:
        scale_factor = MAX_EXPORT_LONG_EDGE / long_edge
        width = max(2, int(round(width * scale_factor)) & ~1)
        height = max(2, int(round(height * scale_factor)) & ~1)

    video_track = raw_tl.get("video_track") if isinstance(raw_tl.get("video_track"), list) else []
    subtitle_track = (
        raw_tl.get("subtitle_track")
        if isinstance(raw_tl.get("subtitle_track"), list)
        else []
    )
    music_track = raw_tl.get("music_track") if isinstance(raw_tl.get("music_track"), list) else []
    safe_zone = str(
        raw_tl.get("subtitle_safe_zone") or "bottom_20pct_right_15pct_clear"
    )
    if "duration_sec" in payload and payload.get("duration_sec") is not None:
        parsed_duration = _parse_finite_float(
            payload.get("duration_sec"),
            field_name="duration_sec",
            minimum=0.1,
        )
    elif "total_duration_sec" in raw_tl and raw_tl.get("total_duration_sec") is not None:
        parsed_duration = _parse_finite_float(
            raw_tl.get("total_duration_sec"),
            field_name="total_duration_sec",
            minimum=0.1,
        )
    else:
        parsed_duration = _parse_finite_float(
            storyboard.get("duration_sec") or 6.0,
            field_name="duration_sec",
            minimum=0.1,
        )
    total_duration = max(3.0, min(60.0, parsed_duration))

    video_refs = [
        str(r).strip()
        for r in (payload.get("video_refs") or [])
        if str(r or "").strip()
    ]
    bgm_ref = str(payload.get("bgm_ref") or "").strip()
    if not bgm_ref and music_track and isinstance(music_track[0], dict):
        candidate_bgm = str(music_track[0].get("audio_url") or "").strip()
        if candidate_bgm.startswith(("/media/", "/api/media/raw/", "http://", "https://", "data:")):
            bgm_ref = candidate_bgm

    bgm_gain_db = -14.0
    if music_track and isinstance(music_track[0], dict):
        try:
            bgm_gain_db = max(-36.0, min(0.0, float(music_track[0].get("gain_db", -14))))
        except (TypeError, ValueError):
            bgm_gain_db = -14.0

    # Locate video source or fallback to SKU visual tasks / source images
    tasks = list(
        (
            await session.execute(
                select(RenderTask)
                .where(RenderTask.sku_id == sku.id)
                .order_by(RenderTask.slot_index.asc())
            )
        ).scalars()
    )
    if not video_refs:
        for t in tasks:
            if t.task_type == "video" and t.output_url:
                video_refs.append(t.output_url)
                break

    with tempfile.TemporaryDirectory(prefix="ecomflow-export-") as tmpdir:
        tmp_path = Path(tmpdir)
        base_video_path = tmp_path / "base.mp4"
        has_original_audio = False

        if video_refs:
            v_bytes, _ = await _load_workspace_media_bytes(
                video_refs[0], workspace_id, max_bytes=MAX_VIDEO_MEDIA_BYTES
            )
            raw_in = tmp_path / "input_vid.mp4"
            raw_in.write_bytes(v_bytes)
            probe_out, _ = await _run_exec(
                [
                    ffprobe_bin,
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-show_entries",
                    "stream=codec_type",
                    "-of",
                    "json",
                    str(raw_in),
                ],
                timeout_sec=FFPROBE_TIMEOUT_SEC,
                error_prefix="探测视频流",
            )
            try:
                streams = json.loads(probe_out or b"{}").get("streams") or []
                has_original_audio = any(s.get("codec_type") == "audio" for s in streams)
            except Exception:
                has_original_audio = False

            # Normalize input video to target bounds & enforce -60dB attenuation on original audio
            vf_scale = (
                f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
                f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=#0B0C0E,setsar=1"
            )
            if has_original_audio:
                await _run_exec(
                    [
                        ffmpeg_bin,
                        "-y",
                        "-v",
                        "error",
                        "-protocol_whitelist",
                        "file",
                        "-i",
                        str(raw_in),
                        "-t",
                        f"{total_duration:.2f}",
                        "-vf",
                        vf_scale,
                        "-af",
                        "volume=-60dB",
                        "-c:v",
                        "libx264",
                        "-pix_fmt",
                        "yuv420p",
                        "-c:a",
                        "aac",
                        str(base_video_path),
                    ],
                    timeout_sec=EXPORT_TIMEOUT_SEC,
                    error_prefix="转码基础视频",
                )
            else:
                await _run_exec(
                    [
                        ffmpeg_bin,
                        "-y",
                        "-v",
                        "error",
                        "-protocol_whitelist",
                        "file",
                        "-i",
                        str(raw_in),
                        "-f",
                        "lavfi",
                        "-i",
                        "anullsrc=channel_layout=stereo:sample_rate=44100",
                        "-t",
                        f"{total_duration:.2f}",
                        "-vf",
                        vf_scale,
                        "-af",
                        "volume=-60dB",
                        "-shortest",
                        "-c:v",
                        "libx264",
                        "-pix_fmt",
                        "yuv420p",
                        "-c:a",
                        "aac",
                        str(base_video_path),
                    ],
                    timeout_sec=EXPORT_TIMEOUT_SEC,
                    error_prefix="合成基础音画",
                )
        else:
            # Build video from SKU's still images or clean slate
            still_bytes: bytes | None = None
            candidate_img_url = next(
                (t.output_url for t in tasks if t.output_url and t.task_type != "video"),
                None,
            ) or (sku.source_images[0] if sku.source_images else None)
            if candidate_img_url:
                try:
                    still_bytes = await media_grid._load_source_image_bytes(
                        candidate_img_url, workspace_id
                    )
                except WorkbenchError:
                    still_bytes = None

            still_path = tmp_path / "still.png"
            if still_bytes:
                try:
                    with Image.open(io.BytesIO(still_bytes)) as opened:
                        if (
                            opened.width <= 0
                            or opened.height <= 0
                            or (opened.width * opened.height) > MAX_SAFE_IMAGE_PIXELS
                        ):
                            raise WorkbenchError(422, "分镜参考图尺寸超出安全上限")
                        rgb = ImageOps.exif_transpose(opened).convert("RGB")
                        rgb = ImageOps.pad(rgb, (width, height), color=(11, 12, 14))
                        rgb.save(still_path, format="PNG")
                except WorkbenchError:
                    raise
                except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
                    raise WorkbenchError(422, "无法解码分镜参考图") from exc
            else:
                slate = Image.new("RGB", (width, height), (14, 15, 18))
                draw = ImageDraw.Draw(slate)
                draw.text(
                    (48, height // 2 - 20),
                    f"{sku.sku_code} · {sku.product_name[:28]}",
                    fill=(244, 245, 247),
                )
                slate.save(still_path, format="PNG")

            seg_dur = min(15.0, total_duration)
            await _run_exec(
                [
                    ffmpeg_bin,
                    "-y",
                    "-v",
                    "error",
                    "-loop",
                    "1",
                    "-i",
                    str(still_path),
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc=channel_layout=stereo:sample_rate=44100",
                    "-t",
                    f"{seg_dur:.2f}",
                    "-r",
                    "30",
                    "-af",
                    "volume=-60dB",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    str(base_video_path),
                ],
                timeout_sec=EXPORT_TIMEOUT_SEC,
                error_prefix="静帧生成视频",
            )
            total_duration = seg_dur

        current_video_path = base_video_path

        # Mix BGM with ducking if supplied
        if bgm_ref:
            bgm_bytes, _ = await _load_workspace_media_bytes(
                bgm_ref, workspace_id, max_bytes=MAX_VIDEO_MEDIA_BYTES
            )
            bgm_path = tmp_path / "bgm_in.audio"
            bgm_path.write_bytes(bgm_bytes)
            mixed_path = tmp_path / "mixed.mp4"
            await _run_exec(
                [
                    ffmpeg_bin,
                    "-y",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-i",
                    str(current_video_path),
                    "-stream_loop",
                    "-1",
                    "-i",
                    str(bgm_path),
                    "-filter_complex",
                    (
                        f"[0:a]volume=-60dB[orig];"
                        f"[1:a]volume={bgm_gain_db:.1f}dB[bgm];"
                        f"[orig][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]"
                    ),
                    "-map",
                    "0:v:0",
                    "-map",
                    "[aout]",
                    "-c:v",
                    "copy",
                    "-c:a",
                    "aac",
                    "-shortest",
                    str(mixed_path),
                ],
                timeout_sec=EXPORT_TIMEOUT_SEC,
                error_prefix="混音 BGM",
            )
            current_video_path = mixed_path

        # Burn in up to 8 subtitle segments via Pillow RGBA overlay (safe without libass/freetype)
        subs_to_burn = [
            s
            for s in subtitle_track[:8]
            if isinstance(s, dict) and str(s.get("text") or "").strip()
        ]
        if subs_to_burn:
            sub_inputs: list[str] = []
            filter_parts: list[str] = []
            prev_label = "[0:v]"
            for idx, sub in enumerate(subs_to_burn, start=1):
                sub_png = _build_subtitle_overlay_png(
                    str(sub.get("text") or ""),
                    width=width,
                    height=height,
                    safe_zone=str(sub.get("safe_zone") or safe_zone),
                )
                sub_path = tmp_path / f"sub_{idx}.png"
                sub_path.write_bytes(sub_png)
                sub_inputs.extend(["-i", str(sub_path)])
                raw_start = sub.get("start_sec")
                raw_dur = sub.get("duration_sec")
                start_s = _parse_finite_float(
                    0.0 if raw_start is None else raw_start,
                    field_name="subtitle.start_sec",
                    minimum=0.0,
                )
                dur_s = max(
                    0.5,
                    _parse_finite_float(
                        2.5 if raw_dur is None else raw_dur,
                        field_name="subtitle.duration_sec",
                        minimum=0.1,
                    ),
                )
                end_s = min(total_duration, start_s + dur_s)
                out_label = f"[v{idx}]" if idx < len(subs_to_burn) else "[vout]"
                filter_parts.append(
                    f"{prev_label}[{idx}:v]overlay=0:0:enable='between(t,{start_s:.2f},{end_s:.2f})'{out_label}"
                )
                prev_label = out_label

            burned_path = tmp_path / "burned.mp4"
            await _run_exec(
                [
                    ffmpeg_bin,
                    "-y",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-i",
                    str(current_video_path),
                    *sub_inputs,
                    "-filter_complex",
                    ";".join(filter_parts),
                    "-map",
                    "[vout]",
                    "-map",
                    "0:a?",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "copy",
                    str(burned_path),
                ],
                timeout_sec=EXPORT_TIMEOUT_SEC,
                error_prefix="字幕烧录",
            )
            current_video_path = burned_path

        final_bytes = current_video_path.read_bytes()
        sha = hashlib.sha256(final_bytes).hexdigest()

    stored_url = await store_bytes(
        f"export_{sku.sku_code}.mp4",
        final_bytes,
        "video/mp4",
        workspace_id=workspace_id,
    )
    artifact = SkuArtifact(
        workspace_id=workspace_id,
        sku_id=sku.id,
        artifact_type="video_export",
        url=stored_url,
        label=f"{sku.sku_code} 四轨混音成片 (-60dB)"[:200],
        meta_json={
            "content_sha256": sha,
            "width": width,
            "height": height,
            "duration_sec": round(total_duration, 2),
            "mute_enforced": True,
            "original_audio_decibel": -60,
            "video_clips_count": len(video_track),
            "subtitle_clips_count": len(subtitle_track),
            "submitted_by": current_user_id() or "",
        },
    )
    session.add(artifact)
    await session.commit()

    return {
        "sku_id": sku.id,
        "url": stored_url,
        "artifact_id": artifact.id,
        "sha256": sha,
        "duration_sec": round(total_duration, 2),
        "width": width,
        "height": height,
        "mute_enforced": True,
        "original_audio_decibel": -60,
        "exported_at": now_iso(),
    }


@router.post("/api/skus/{sku_id}/video-storyboard/extract-frames")
async def post_extract_video_frames(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """LibTV 逐帧拉片：抽帧并生成 4 轴结构化拆解。"""
    try:
        result = await extract_video_frames(db, sku_id, body)
    except FfmpegUnavailableError as exc:
        return _ffmpeg_hold_response(str(exc))
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_frames_extracted",
        sku_ids={sku_id},
    )
    return JSONResponse(await sign_media_refs(result), status_code=200)


@router.post("/api/skus/{sku_id}/video-storyboard/set-fallback-frame")
async def post_set_video_fallback_frame(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """Lovart 同源抽帧封面落盘为可审校 SkuArtifact。"""
    try:
        result = await set_video_fallback_frame(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    if isinstance(result.get("artifact"), dict) and result["artifact"].get("url"):
        result["artifact"]["url"] = await sign_media_ref(result["artifact"]["url"])
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_fallback_frame_set",
        sku_ids={sku_id},
    )
    return JSONResponse(result, status_code=200)


@router.post("/api/skus/{sku_id}/video-storyboard/export-video")
async def post_export_timeline_video(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """LibTV 剪辑器服务端 ffmpeg 混音 + 字幕烧录导出。"""
    try:
        result = await export_timeline_video(db, sku_id, body)
    except FfmpegUnavailableError as exc:
        return _ffmpeg_hold_response(str(exc))
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="video_timeline_exported",
        sku_ids={sku_id},
    )
    return JSONResponse(await sign_media_refs(result), status_code=200)


@router.post("/api/skus/{sku_id}/continuity-ledger/scene-twin-view2")
async def post_scene_twin_view2(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """LibTV 空景双视角：严格依赖 view1_url 衍生互补视角 view2_url。"""
    try:
        result = await continuity.generate_scene_twin_view2(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="continuity_scene_twin_view2",
        sku_ids={sku_id},
    )
    return JSONResponse(await sign_media_refs(result), status_code=200)


@router.post("/api/skus/{sku_id}/continuity-ledger/character-turnaround-check")
async def post_character_turnaround_check(
    sku_id: str,
    body: dict = Body(default_factory=dict),
    db: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    """TapNow Seedance 2.0 角色原创性/名人肖像合规校验 + 2×2 三视图切片。"""
    try:
        result = await continuity.check_character_turnaround_compliance(db, sku_id, body)
    except WorkbenchError as exc:
        return JSONResponse(
            {"error": exc.message, "detail": exc.message},
            status_code=exc.status,
        )
    await workbench_sse_hub.publish_invalidate(
        current_workspace_id(),
        reason="continuity_character_checked",
        sku_ids={sku_id},
    )
    return JSONResponse(await sign_media_refs(result), status_code=200)
