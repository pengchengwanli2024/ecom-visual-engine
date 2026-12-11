"""TapNow + LibTV 确定性多宫格分镜切片引擎（2×2 ~ 4×4）。

安全读取受控媒体目录、受控对象存储或 Data URL 中的多宫格合图，
使用 Pillow 按精确像素网格切分为独立 PNG 切片，计算每格 SHA-256，
并通过现有存储服务持久化，可选回写到目标 SKU 的货源图或成品目录。
"""

from __future__ import annotations

import hashlib
import io
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from PIL import Image, ImageOps, UnidentifiedImageError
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

MAX_GRID_IMAGE_BYTES = 25 * 1024 * 1024
ALLOWED_GRID_MIN = 2
ALLOWED_GRID_MAX = 4
MAX_PADDING_PX = 256
GRID_SLICE_ARTIFACT_TYPE = "grid_slice"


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

    # 3. Managed object proxy (/api/media/raw/...) or S3 object URL (signed or unsigned)
    managed_key = managed_object_key(cleaned)
    if managed_key is not None:
        if (
            "\x00" in managed_key
            or "\\" in managed_key
            or ".." in managed_key.split("/")
        ):
            raise WorkbenchError(400, "非法对象存储路径")
        if managed_key.startswith(WORKSPACE_OBJECT_PREFIX) and not managed_key.startswith(
            workspace_object_prefix(workspace_id)
        ):
            raise WorkbenchError(404, "源图不存在或不属于当前工作区")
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
        if host in {"localhost", "127.0.0.1"}:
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
            if parsed.path.startswith(MEDIA_PROXY_PREFIX):
                proxy_ref = parsed.path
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


def _slice_image_bytes(
    raw_bytes: bytes,
    *,
    rows: int,
    cols: int,
    padding_px: int,
) -> list[dict[str, Any]]:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            transposed = ImageOps.exif_transpose(opened)
            has_alpha = "A" in transposed.getbands() or (
                transposed.mode == "P" and "transparency" in transposed.info
            )
            image = transposed.convert("RGBA" if has_alpha else "RGB")
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise WorkbenchError(422, "无法解码源图，请确认源图为有效的 PNG/JPEG/WebP 图片") from exc

    width, height = image.size
    if width < cols or height < rows:
        raise WorkbenchError(400, f"源图尺寸 {width}×{height} 过小，无法切分为 {rows}×{cols} 宫格")

    raw_cells: list[dict[str, Any]] = []
    index = 0
    for row in range(rows):
        y0 = (row * height) // rows
        y1 = ((row + 1) * height) // rows
        for col in range(cols):
            x0 = (col * width) // cols
            x1 = ((col + 1) * width) // cols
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
        maximum=ALLOWED_GRID_MAX,
    )
    cols = _parse_int_field(
        payload,
        "cols",
        default=3,
        minimum=ALLOWED_GRID_MIN,
        maximum=ALLOWED_GRID_MAX,
    )
    padding_px = _parse_int_field(
        payload,
        "padding_px",
        default=0,
        minimum=0,
        maximum=MAX_PADDING_PX,
    )

    image_url = str(payload.get("image_url") or "").strip()
    sku_id = str(payload.get("sku_id") or "").strip() or None
    raw_folder = payload.get("save_to_folder")
    save_to_folder = str(raw_folder).strip().lower() if raw_folder not in (None, "") else None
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
    sliced = _slice_image_bytes(raw_bytes, rows=rows, cols=cols, padding_px=padding_px)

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
        "cells": cells,
    }
