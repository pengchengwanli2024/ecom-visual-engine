"""TapNow + LibTV 确定性多宫格分镜切片引擎（2×2 ~ 4×4 及 5×5 漫剧模式）。

安全读取受控媒体目录、受控对象存储或 Data URL 中的多宫格合图，
使用 Pillow 按精确像素网格切分为独立 PNG 切片，计算每格 SHA-256，
并通过现有存储服务持久化，可选回写到目标 SKU 的货源图或成品目录。
"""

from __future__ import annotations

import hashlib
import io
import math
import re
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from PIL import Image, ImageChops, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.models import Asset, SkuArtifact, SkuProject
from app.services.storage import (
    MEDIA_PROXY_PREFIX,
    MEDIA_ROOT,
    WORKSPACE_OBJECT_PREFIX,
    decode_data_url,
    load_binary_ref,
    managed_object_key,
    store_bytes,
    workspace_object_prefix,
)
from app.workbench.service import WorkbenchError
from app.workbench.workspaces import current_workspace_id

MAX_SAFE_IMAGE_PIXELS = 89_478_485

MAX_GRID_IMAGE_BYTES = 25 * 1024 * 1024
ALLOWED_GRID_MIN = 2
ALLOWED_GRID_MAX = 4
MAX_PADDING_PX = 256
GRID_SLICE_ARTIFACT_TYPE = "grid_slice"
STUDIO_ASSETS_PREFIX = "/studio-assets/"
STUDIO_ASSETS_ROOT = (
    Path(__file__).resolve().parents[3] / "frontend" / "public" / "studio-assets"
)
_STUDIO_ASSET_FILENAME_RE = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(png|jpg|jpeg|webp)$",
    re.IGNORECASE,
)


def _resolve_safe_studio_asset_path(url_path: str) -> Path:
    """严格将 `/studio-assets/<filename>` 解析为前端公开只读演示素材目录内的单级图片文件，杜绝路径穿越与符号链接逃逸。"""
    stripped = url_path.split("?", 1)[0].split("#", 1)[0]
    if not stripped.startswith(STUDIO_ASSETS_PREFIX):
        raise WorkbenchError(400, "非法内置素材路径")

    raw_rel = stripped[len(STUDIO_ASSETS_PREFIX):]
    decoded_once = unquote(raw_rel)
    decoded_twice = unquote(decoded_once)

    for variant in (raw_rel, decoded_once, decoded_twice):
        if (
            not variant
            or "\x00" in variant
            or "/" in variant
            or "\\" in variant
            or ".." in variant
            or variant.startswith(".")
            or not _STUDIO_ASSET_FILENAME_RE.match(variant)
        ):
            raise WorkbenchError(400, "非法内置素材文件名，禁止路径穿越或子目录访问")

    root = STUDIO_ASSETS_ROOT.resolve()
    candidate = (root / decoded_once).resolve()
    if candidate == root or not candidate.is_relative_to(root):
        raise WorkbenchError(400, "非法内置素材路径，禁止越权访问受控目录外文件")
    if not candidate.is_file():
        raise WorkbenchError(404, "内置素材文件不存在")
    return candidate


def _parse_int_field(
    payload: dict[str, Any],
    key: str,
    *,
    default: int,
    minimum: int,
    maximum: int,
) -> int:
    raw = payload.get(key, default)
    if raw is None:
        raw = default
    if isinstance(raw, bool) or not isinstance(raw, int):
        raise WorkbenchError(400, f"参数 {key} 必须为 {minimum} 到 {maximum} 之间的整数")
    if raw < minimum or raw > maximum:
        raise WorkbenchError(400, f"参数 {key} 必须为 {minimum} 到 {maximum} 之间的整数")
    return raw


def _resolve_safe_local_media_path(media_url_path: str, workspace_id: str) -> Path:
    """严格将 `/media/...` 解析为 MEDIA_ROOT 内的真实文件，拒绝任何目录穿越与跨租户访问。"""
    stripped = media_url_path.split("?", 1)[0].split("#", 1)[0]
    if not stripped.startswith("/media/"):
        raise WorkbenchError(400, "非法媒体路径")

    raw_rel = stripped[len("/media/"):]
    decoded_once = unquote(raw_rel)
    decoded_twice = unquote(decoded_once)

    for variant in (raw_rel, decoded_once, decoded_twice):
        if (
            not variant
            or "\x00" in variant
            or "\\" in variant
            or variant.startswith("/")
        ):
            raise WorkbenchError(400, "非法媒体路径，禁止路径穿越")
        segments = variant.split("/")
        if any(seg in {"", ".", ".."} for seg in segments):
            raise WorkbenchError(400, "非法媒体路径，禁止路径穿越")

    rel = decoded_once
    if rel.startswith(WORKSPACE_OBJECT_PREFIX) and not rel.startswith(
        workspace_object_prefix(workspace_id)
    ):
        raise WorkbenchError(404, "源图不存在或不属于当前工作区")

    root = MEDIA_ROOT.resolve()
    candidate = (root / rel).resolve()
    if candidate == root or not candidate.is_relative_to(root):
        raise WorkbenchError(400, "非法媒体路径，禁止越权访问受控目录外文件")
    if not candidate.is_file():
        raise WorkbenchError(404, "源图文件不存在")
    return candidate


def _validate_managed_object_key(
    raw_path_or_ref: str,
    managed_key: str | None,
    workspace_id: str,
) -> str:
    """严格校验受控对象存储/代理路径，拦截目录穿越、编码绕过与跨工作区读取。"""
    if not managed_key:
        raise WorkbenchError(400, "非法对象存储路径")

    stripped = raw_path_or_ref.split("?", 1)[0].split("#", 1)[0]
    raw_suffix = (
        stripped[len(MEDIA_PROXY_PREFIX):]
        if stripped.startswith(MEDIA_PROXY_PREFIX)
        else ""
    )

    decoded_once = unquote(managed_key)
    decoded_twice = unquote(decoded_once)
    candidates = [managed_key, decoded_once, decoded_twice]
    if raw_suffix:
        raw_once = unquote(raw_suffix)
        raw_twice = unquote(raw_once)
        candidates.extend([raw_suffix, raw_once, raw_twice])

    for variant in candidates:
        if (
            not variant
            or "\x00" in variant
            or "\\" in variant
            or variant.startswith("/")
        ):
            raise WorkbenchError(400, "非法对象存储路径")
        segments = variant.split("/")
        if any(seg in {"", ".", ".."} for seg in segments):
            raise WorkbenchError(400, "非法对象存储路径")

    for variant in (managed_key, decoded_once, decoded_twice):
        if variant.startswith(WORKSPACE_OBJECT_PREFIX) and not variant.startswith(
            workspace_object_prefix(workspace_id)
        ):
            raise WorkbenchError(404, "源图不存在或不属于当前工作区")

    return managed_key


async def _load_source_image_bytes(image_url: str, workspace_id: str) -> bytes:
    cleaned = str(image_url or "").strip()
    if not cleaned:
        raise WorkbenchError(400, "请提供要切分的源图地址 image_url")
    if "\x00" in cleaned:
        raise WorkbenchError(400, "非法图片路径")

    # 1. Data URL (inline base64 image)
    if cleaned.startswith("data:"):
        decoded = decode_data_url(cleaned)
        if decoded is None:
            raise WorkbenchError(400, "无法解析图片 Data URL")
        content, mime = decoded
        if not str(mime or "").lower().startswith("image/"):
            raise WorkbenchError(400, "Data URL 必须为图片类型")
        if len(content) > MAX_GRID_IMAGE_BYTES:
            raise WorkbenchError(413, "源图体积超过 25MB 上限")
        if not content:
            raise WorkbenchError(400, "图片数据为空")
        return content

    # 2. Local /media/... path (including optional signed query string ?sig=...)
    if cleaned.startswith("/media/"):
        path = _resolve_safe_local_media_path(cleaned, workspace_id)
        try:
            if path.stat().st_size > MAX_GRID_IMAGE_BYTES:
                raise WorkbenchError(413, "源图体积超过 25MB 上限")
            return path.read_bytes()
        except WorkbenchError:
            raise
        except OSError as exc:
            raise WorkbenchError(404, "无法读取本地源图文件") from exc

    # 2b. Safe read-only built-in demo studio assets (/studio-assets/<filename>)
    if cleaned.startswith(STUDIO_ASSETS_PREFIX):
        path = _resolve_safe_studio_asset_path(cleaned)
        try:
            if path.stat().st_size > MAX_GRID_IMAGE_BYTES:
                raise WorkbenchError(413, "源图体积超过 25MB 上限")
            return path.read_bytes()
        except WorkbenchError:
            raise
        except OSError as exc:
            raise WorkbenchError(404, "无法读取内置素材文件") from exc

    # 3. Managed object proxy (/api/media/raw/...) or S3 object URL (signed or unsigned)
    managed_key = managed_object_key(cleaned)
    if managed_key is not None:
        _validate_managed_object_key(cleaned, managed_key, workspace_id)
        loaded = await load_binary_ref(
            cleaned, max_bytes=MAX_GRID_IMAGE_BYTES, raise_on_unavailable=True
        )
        if loaded is None or not loaded[0]:
            raise WorkbenchError(404, "无法读取受控对象存储中的源图")
        if not str(loaded[1] or "").lower().startswith("image/"):
            raise WorkbenchError(400, "目标文件不是有效的图片格式")
        return loaded[0]

    # 4. Same-host local /media/ or /api/media/raw/ URL (resolved without local HTTP SSRF)
    parsed = urlparse(cleaned)
    if parsed.scheme in {"http", "https"}:
        host = (parsed.hostname or "").lower().rstrip(".")
        if host in {"localhost", "127.0.0.1", "::1"}:
            if parsed.path.startswith("/media/"):
                path = _resolve_safe_local_media_path(parsed.path, workspace_id)
                try:
                    if path.stat().st_size > MAX_GRID_IMAGE_BYTES:
                        raise WorkbenchError(413, "源图体积超过 25MB 上限")
                    return path.read_bytes()
                except WorkbenchError:
                    raise
                except OSError as exc:
                    raise WorkbenchError(404, "无法读取本地源图文件") from exc
            if parsed.path.startswith(STUDIO_ASSETS_PREFIX):
                path = _resolve_safe_studio_asset_path(parsed.path)
                try:
                    if path.stat().st_size > MAX_GRID_IMAGE_BYTES:
                        raise WorkbenchError(413, "源图体积超过 25MB 上限")
                    return path.read_bytes()
                except WorkbenchError:
                    raise
                except OSError as exc:
                    raise WorkbenchError(404, "无法读取内置素材文件") from exc
            if parsed.path.startswith(MEDIA_PROXY_PREFIX):
                proxy_ref = parsed.path
                proxy_key = managed_object_key(proxy_ref)
                _validate_managed_object_key(proxy_ref, proxy_key, workspace_id)
                loaded = await load_binary_ref(
                    proxy_ref, max_bytes=MAX_GRID_IMAGE_BYTES, raise_on_unavailable=True
                )
                if loaded is None or not loaded[0]:
                    raise WorkbenchError(404, "无法读取受控对象存储中的源图")
                if not str(loaded[1] or "").lower().startswith("image/"):
                    raise WorkbenchError(400, "目标文件不是有效的图片格式")
                return loaded[0]
            raise WorkbenchError(400, "禁止访问非媒体本机地址")

        # Public http(s) URL protected by SSRF validator inside load_binary_ref
        loaded = await load_binary_ref(
            cleaned, max_bytes=MAX_GRID_IMAGE_BYTES, raise_on_unavailable=False
        )
        if loaded is None or not loaded[0]:
            raise WorkbenchError(400, "无法读取该远程图片链接或地址受安全策略限制")
        if not str(loaded[1] or "").lower().startswith("image/"):
            raise WorkbenchError(400, "目标链接不是有效的图片资源")
        return loaded[0]

    # Reject file://, raw absolute host paths (/etc/passwd), relative traversals (../)
    raise WorkbenchError(
        400, "非法图片地址：仅支持 /media/ 路径、受控对象存储链接或图片 Data URL"
    )


def _parse_bool_field(payload: dict[str, Any], key: str, *, default: bool = False) -> bool:
    raw = payload.get(key, default)
    if raw is None:
        return default
    if not isinstance(raw, bool):
        raise WorkbenchError(400, f"参数 {key} 必须为布尔值")
    return raw


def _parse_splits_field(
    payload: dict[str, Any],
    key: str,
    *,
    expected_count: int,
) -> list[float] | None:
    raw = payload.get(key)
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise WorkbenchError(400, f"参数 {key} 必须为长度 {expected_count} 的归一化坐标数组")
    if len(raw) != expected_count:
        raise WorkbenchError(
            400,
            f"参数 {key} 长度必须等于 {expected_count}（当前 {len(raw)}）",
        )
    parsed: list[float] = []
    prev = 0.0
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            raise WorkbenchError(400, f"参数 {key} 中的切分点必须为 (0, 1) 范围内的数值")
        val = float(item)
        if not math.isfinite(val) or val <= 0.0 or val >= 1.0:
            raise WorkbenchError(400, f"参数 {key} 中的切分点必须严格位于 (0, 1) 开区间内")
        if val <= prev:
            raise WorkbenchError(400, f"参数 {key} 中的切分点必须严格递增")
        parsed.append(round(val, 6))
        prev = val
    return parsed


def _is_gutter_color(rgb: tuple[int, int, int]) -> bool:
    return (rgb[0] <= 18 and rgb[1] <= 18 and rgb[2] <= 18) or (
        rgb[0] >= 242 and rgb[1] >= 242 and rgb[2] >= 242
    )


def _auto_trim_cell_borders(crop: Image.Image) -> Image.Image:
    """裁剪单格四周均匀的近黑(<=18)或近白(>=242)分隔黑/白边，绝不折叠纯色测试图。"""
    w, h = crop.size
    if w < 12 or h < 12:
        return crop
    rgb = crop.convert("RGB")
    corners = [
        rgb.getpixel((0, 0)),
        rgb.getpixel((w - 1, 0)),
        rgb.getpixel((0, h - 1)),
        rgb.getpixel((w - 1, h - 1)),
    ]
    qualifying = [c for c in corners if _is_gutter_color(c)]
    if not qualifying:
        return crop

    # Choose the dominant qualifying corner (prefer majority near-black or near-white)
    dark_corners = [c for c in qualifying if max(c) <= 18]
    light_corners = [c for c in qualifying if min(c) >= 242]
    chosen_group = dark_corners if len(dark_corners) >= len(light_corners) else light_corners
    border_color = (
        sum(c[0] for c in chosen_group) // len(chosen_group),
        sum(c[1] for c in chosen_group) // len(chosen_group),
        sum(c[2] for c in chosen_group) // len(chosen_group),
    )

    bg = Image.new("RGB", (w, h), border_color)
    diff = ImageChops.difference(rgb, bg)
    r_d, g_d, b_d = diff.split()
    max_diff = ImageChops.lighter(ImageChops.lighter(r_d, g_d), b_d)
    mask = max_diff.point(lambda p: 255 if p > 16 else 0)
    bbox = mask.getbbox()
    if bbox is None:
        return crop
    bx0, by0, bx1, by1 = bbox
    new_w = bx1 - bx0
    new_h = by1 - by0
    if new_w < max(8, w // 4) or new_h < max(8, h // 4):
        return crop
    if new_w == w and new_h == h:
        return crop
    return crop.crop(bbox)


def _slice_image_bytes(
    raw_bytes: bytes,
    *,
    rows: int,
    cols: int,
    padding_px: int,
    row_splits: list[float] | None = None,
    col_splits: list[float] | None = None,
    auto_trim_borders: bool = False,
) -> list[dict[str, Any]]:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            if (
                opened.width <= 0
                or opened.height <= 0
                or (opened.width * opened.height) > MAX_SAFE_IMAGE_PIXELS
            ):
                raise WorkbenchError(422, "源图像素尺寸超出安全上限，已拦截")
            transposed = ImageOps.exif_transpose(opened)
            if (
                transposed.width <= 0
                or transposed.height <= 0
                or (transposed.width * transposed.height) > MAX_SAFE_IMAGE_PIXELS
            ):
                raise WorkbenchError(422, "源图像素尺寸超出安全上限，已拦截")
            has_alpha = "A" in transposed.getbands() or (
                transposed.mode == "P" and "transparency" in transposed.info
            )
            image = transposed.convert("RGBA" if has_alpha else "RGB")
    except WorkbenchError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise WorkbenchError(422, "无法解码源图，请确认源图为有效的 PNG/JPEG/WebP 图片") from exc

    width, height = image.size
    if width < cols or height < rows:
        raise WorkbenchError(400, f"源图尺寸 {width}×{height} 过小，无法切分为 {rows}×{cols} 宫格")

    if row_splits is not None:
        y_bounds = [0, *(int(round(s * height)) for s in row_splits), height]
        if any(y_bounds[i + 1] <= y_bounds[i] for i in range(rows)):
            raise WorkbenchError(400, "row_splits 切分坐标过于接近，导致某行切片高度为 0")
    else:
        y_bounds = [(row * height) // rows for row in range(rows + 1)]

    if col_splits is not None:
        x_bounds = [0, *(int(round(s * width)) for s in col_splits), width]
        if any(x_bounds[i + 1] <= x_bounds[i] for i in range(cols)):
            raise WorkbenchError(400, "col_splits 切分坐标过于接近，导致某列切片宽度为 0")
    else:
        x_bounds = [(col * width) // cols for col in range(cols + 1)]

    raw_cells: list[dict[str, Any]] = []
    index = 0
    for row in range(rows):
        y0 = y_bounds[row]
        y1 = y_bounds[row + 1]
        for col in range(cols):
            x0 = x_bounds[col]
            x1 = x_bounds[col + 1]
            cx0 = x0 + padding_px
            cy0 = y0 + padding_px
            cx1 = x1 - padding_px
            cy1 = y1 - padding_px
            if cx1 <= cx0 or cy1 <= cy0:
                raise WorkbenchError(
                    400,
                    f"裁剪边距 padding_px={padding_px} 过大，超出单格尺寸（{x1 - x0}×{y1 - y0}）",
                )
            crop = image.crop((cx0, cy0, cx1, cy1))
            if auto_trim_borders:
                crop = _auto_trim_cell_borders(crop)
            buf = io.BytesIO()
            crop.save(buf, format="PNG")
            png_bytes = buf.getvalue()
            raw_cells.append(
                {
                    "index": index,
                    "row": row,
                    "col": col,
                    "width": crop.width,
                    "height": crop.height,
                    "sha256": hashlib.sha256(png_bytes).hexdigest(),
                    "png_bytes": png_bytes,
                }
            )
            index += 1
    return raw_cells


async def slice_grid_image(
    session: AsyncSession,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """切分多宫格合图并持久化各切片，可选归档到目标 SKU 的 source 或 output 目录。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    rows = _parse_int_field(
        payload,
        "rows",
        default=3,
        minimum=ALLOWED_GRID_MIN,
        maximum=5,
    )
    cols = _parse_int_field(
        payload,
        "cols",
        default=3,
        minimum=ALLOWED_GRID_MIN,
        maximum=5,
    )
    if (rows > ALLOWED_GRID_MAX or cols > ALLOWED_GRID_MAX) and not (
        rows == 5 and cols == 5
    ):
        raise WorkbenchError(
            400,
            "仅支持 2×2 ~ 4×4 宫格或 5×5（25 格漫剧模式），禁止混合 5 维尺寸",
        )
    padding_px = _parse_int_field(
        payload,
        "padding_px",
        default=0,
        minimum=0,
        maximum=MAX_PADDING_PX,
    )
    row_splits = _parse_splits_field(payload, "row_splits", expected_count=rows - 1)
    col_splits = _parse_splits_field(payload, "col_splits", expected_count=cols - 1)
    auto_trim_borders = _parse_bool_field(payload, "auto_trim_borders", default=False)

    image_url = str(payload.get("image_url") or "").strip()
    sku_id = str(payload.get("sku_id") or "").strip() or None
    raw_folder = payload.get("save_to_folder")
    if raw_folder is True:
        save_to_folder: str | None = "output"
    elif raw_folder is False or raw_folder in (None, ""):
        save_to_folder = None
    else:
        save_to_folder = str(raw_folder).strip().lower()
    if save_to_folder is not None and save_to_folder not in {"output", "source"}:
        raise WorkbenchError(400, "save_to_folder 仅支持 'output' 或 'source'")

    workspace_id = current_workspace_id()

    target_sku: SkuProject | None = None
    if sku_id and save_to_folder:
        target_sku = (
            await session.execute(
                select(SkuProject).where(
                    SkuProject.id == sku_id,
                    SkuProject.workspace_id == workspace_id,
                )
            )
        ).scalar_one_or_none()
        if target_sku is None:
            raise WorkbenchError(404, "当前工作区中未找到目标商品")

    raw_bytes = await _load_source_image_bytes(image_url, workspace_id)
    sliced = _slice_image_bytes(
        raw_bytes,
        rows=rows,
        cols=cols,
        padding_px=padding_px,
        row_splits=row_splits,
        col_splits=col_splits,
        auto_trim_borders=auto_trim_borders,
    )
    effective_row_splits = (
        [round(s, 4) for s in row_splits]
        if row_splits is not None
        else [round((i + 1) / rows, 4) for i in range(rows - 1)]
    )
    effective_col_splits = (
        [round(s, 4) for s in col_splits]
        if col_splits is not None
        else [round((i + 1) / cols, 4) for i in range(cols - 1)]
    )

    cells: list[dict[str, Any]] = []
    for item in sliced:
        filename = f"grid_{rows}x{cols}_r{item['row'] + 1}c{item['col'] + 1}.png"
        stored_url = await store_bytes(
            filename,
            item["png_bytes"],
            "image/png",
            workspace_id=workspace_id,
        )
        cells.append(
            {
                "index": item["index"],
                "row": item["row"],
                "col": item["col"],
                "url": stored_url,
                "width": item["width"],
                "height": item["height"],
                "sha256": item["sha256"],
            }
        )

    if target_sku is not None and save_to_folder:
        if save_to_folder == "source":
            target_sku.source_images = [
                *(target_sku.source_images or []),
                *[cell["url"] for cell in cells],
            ]
            flag_modified(target_sku, "source_images")
            for cell in cells:
                session.add(
                    Asset(
                        workspace_id=workspace_id,
                        asset_type="source",
                        url=cell["url"],
                        tags=["grid_slice", f"{rows}x{cols}", target_sku.sku_code],
                    )
                )
        else:
            for cell in cells:
                session.add(
                    SkuArtifact(
                        workspace_id=workspace_id,
                        sku_id=target_sku.id,
                        artifact_type=GRID_SLICE_ARTIFACT_TYPE,
                        url=cell["url"],
                        label=(
                            f"{rows}×{cols} 分镜切片 #{cell['index'] + 1} "
                            f"(R{cell['row'] + 1}C{cell['col'] + 1})"
                        ),
                        meta_json={
                            "rows": rows,
                            "cols": cols,
                            "index": cell["index"],
                            "row": cell["row"],
                            "col": cell["col"],
                            "width": cell["width"],
                            "height": cell["height"],
                            "content_sha256": cell["sha256"],
                            "padding_px": padding_px,
                            "row_splits": effective_row_splits,
                            "col_splits": effective_col_splits,
                            "auto_trim_borders": auto_trim_borders,
                        },
                    )
                )
                session.add(
                    Asset(
                        workspace_id=workspace_id,
                        asset_type="generated",
                        url=cell["url"],
                        tags=["grid_slice", f"{rows}x{cols}", target_sku.sku_code],
                    )
                )
        await session.commit()

    return {
        "rows": rows,
        "cols": cols,
        "total": len(cells),
        "row_splits": effective_row_splits,
        "col_splits": effective_col_splits,
        "auto_trim_borders": auto_trim_borders,
        "cells": cells,
    }
