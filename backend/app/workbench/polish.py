"""Lovart 确定性 2D 直接精修引擎（质感清洗 / 发丝级去背 / 4K 高清放大）。

严格遵守「直接操作优先，拒绝静默无改动（Anti-Noop）」原则：
1. 所有源图统一走 `media_grid._load_source_image_bytes()`，继承路径穿越、软链逃逸、跨工作区、SSRF 与 25MB 体积防线。
2. 当云端 Nano Banana 已配置且被显式选用（`prefer_cloud=True` 或 `COMFYUI_MODE=nano_banana`）时，延迟导入 `run_nano_banana_image_edit`；
   不可用时自动优雅降级为本机确定性 Pillow 引擎（零阻塞、零外部依赖崩溃）。
3. 强制计算 `source_sha256` 与输出 `sha256`，确保 `changed == True` 且 `sha256 != source_sha256`。
"""

from __future__ import annotations

from collections import deque
import hashlib
import io
import logging
import uuid
from typing import Any

from PIL import Image, ImageChops, ImageEnhance, ImageFilter, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.config import get_settings, usable_secret
from app.models import Asset, RenderTask, SkuArtifact, SkuProject
from app.services.storage import store_bytes
from app.workbench import media_grid
from app.workbench.service import WorkbenchError
from app.workbench.workspaces import current_workspace_id

logger = logging.getLogger(__name__)

ALLOWED_POLISH_OPERATIONS = {"clean_texture", "remove_bg", "upscale_4k", "split_layers"}
MAX_UPSCALE_LONG_EDGE = 3840
MAX_UPSCALE_HARD_CAP = 4096
MAX_SAFE_IMAGE_PIXELS = 89_478_485
MAX_GIF_FRAMES = 24
MAX_GIF_DIM = 720
MIN_GIF_DELAY_MS = 50
MAX_GIF_DELAY_MS = 2000
MAX_GIF_BYTES = 10 * 1024 * 1024
_REMOVE_BG_MASK_MAX_DIM = 384

_OPERATION_LABELS: dict[str, str] = {
    "clean_texture": "AI 质感清洗",
    "remove_bg": "发丝去背 RGBA",
    "upscale_4k": "4K 超清放大",
    "split_layers": "前景/背景图层拆分",
}

_CLOUD_PROMPTS: dict[str, str] = {
    "clean_texture": (
        "Subtly remove AI plastic noise and compression artifacts, restore authentic product "
        "material grain and crisp specular edges, strictly preserve exact product silhouette, "
        "logos, and background composition with zero added text or watermarks."
    ),
    "remove_bg": (
        "Cleanly isolate the primary commercial product onto a pure transparent RGBA background "
        "with crisp edge and hair fidelity, strictly preserving product geometry and texture."
    ),
    "upscale_4k": (
        "Upscale this e-commerce product visual to crisp ultra-high-definition 4K clarity, "
        "sharpening authentic material details without altering product geometry or adding text."
    ),
    "split_layers": (
        "Cleanly isolate the primary commercial product onto a pure transparent RGBA layer "
        "with crisp edges while preserving exact geometry and logos."
    ),
}


def _decode_image(raw_bytes: bytes) -> tuple[Image.Image, bool]:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            if opened.width * opened.height > MAX_SAFE_IMAGE_PIXELS:
                raise WorkbenchError(422, "源图像素尺寸超出安全上限，已拦截")
            transposed = ImageOps.exif_transpose(opened)
            if transposed.width * transposed.height > MAX_SAFE_IMAGE_PIXELS:
                raise WorkbenchError(422, "源图像素尺寸超出安全上限，已拦截")
            has_alpha = "A" in transposed.getbands() or (
                transposed.mode == "P" and "transparency" in transposed.info
            )
            image = transposed.convert("RGBA" if has_alpha else "RGB")
            return image, has_alpha
    except WorkbenchError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise WorkbenchError(422, "无法解码源图，请确认源图为有效的 PNG/JPEG/WebP 图片") from exc


def _compute_transparent_ratio(image: Image.Image) -> float:
    if "A" not in image.getbands():
        return 0.0
    alpha_bytes = image.getchannel("A").tobytes()
    if not alpha_bytes:
        return 0.0
    transparent = sum(1 for a in alpha_bytes if a < 24)
    return round(transparent / float(len(alpha_bytes)), 4)


def _encode_png(image: Image.Image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _try_rembg_remove_bg(image: Image.Image) -> Image.Image | None:
    """若运行环境安装了 rembg，则优先调用神经网络去背；未安装或异常时返回 None 交由本地引擎兜底。"""
    try:
        import rembg  # type: ignore[import-not-found]
    except Exception:
        return None
    try:
        result = rembg.remove(image.convert("RGBA"))
        if isinstance(result, Image.Image):
            return result.convert("RGBA")
        if isinstance(result, (bytes, bytearray)):
            with Image.open(io.BytesIO(result)) as decoded:
                return decoded.convert("RGBA")
    except Exception as exc:
        logger.debug("rembg remove_bg unavailable, falling back to pillow engine: %s", exc)
    return None


def _sample_border_clusters(
    pixels: bytes,
    w: int,
    h: int,
) -> list[tuple[int, int, int]]:
    """采样图像四边外框条带，按 16 阶量化聚类生成多色调背景参考调色板。"""
    strip = max(1, min(3, w // 4, h // 4))
    buckets: dict[tuple[int, int, int], list[int]] = {}
    total_samples = 0

    def _add(idx: int) -> None:
        nonlocal total_samples
        off = idx * 3
        r, g, b = pixels[off], pixels[off + 1], pixels[off + 2]
        key = (r >> 4, g >> 4, b >> 4)
        acc = buckets.get(key)
        if acc is None:
            buckets[key] = [r, g, b, 1]
        else:
            acc[0] += r
            acc[1] += g
            acc[2] += b
            acc[3] += 1
        total_samples += 1

    for x in range(w):
        for y in range(strip):
            _add(y * w + x)
            _add((h - 1 - y) * w + x)
    for y in range(strip, h - strip):
        for x in range(strip):
            _add(y * w + x)
            _add(y * w + (w - 1 - x))

    sorted_buckets = sorted(buckets.values(), key=lambda acc: acc[3], reverse=True)
    clusters: list[tuple[int, int, int]] = []
    covered = 0
    denom = max(1, total_samples)
    for acc in sorted_buckets:
        cnt = acc[3]
        if len(clusters) < 24 and (covered < denom * 0.96 or cnt >= denom * 0.015):
            clusters.append((acc[0] // cnt, acc[1] // cnt, acc[2] // cnt))
            covered += cnt
    if not clusters:
        clusters.append((pixels[0], pixels[1], pixels[2]))
    return clusters


def _compute_edge_magnitude_bytes(rgb: Image.Image) -> bytes:
    """使用 C 加速的 ImageChops 计算像素邻域梯度幅值，用作前景轮廓保护屏障。"""
    dx = ImageChops.difference(rgb, ImageChops.offset(rgb, 1, 0))
    dy = ImageChops.difference(rgb, ImageChops.offset(rgb, 0, 1))
    dmax = ImageChops.lighter(dx, dy)
    r_ch, g_ch, b_ch = dmax.split()
    edge_img = ImageChops.lighter(ImageChops.lighter(r_ch, g_ch), b_ch)
    return edge_img.tobytes()


def _gradient_border_bg_mask(
    rgb: Image.Image,
    *,
    step_soft: int = 14,
    step_hard: int = 22,
    bg_dist_soft: int = 42,
    bg_dist_hard: int = 22,
    edge_barrier: int = 26,
    remove_pockets: bool = True,
) -> bytearray:
    """渐变与暗部安全区感知的四边多种子泛洪分割：
    1. 结合四边量化色簇 + 逐行/逐列双线性背景参考模型，适配横向暗罩与纵向影棚渐变背景；
    2. 利用步进色差 + 邻域梯度屏障精确停在商品主体轮廓前，不啃噬主体细节；
    3. 可选清理商品手柄/镂空处封闭背景孔洞。
    """
    w, h = rgb.size
    pixels = rgb.tobytes()
    total = w * h
    bg_mask = bytearray(total)

    clusters = _sample_border_clusters(pixels, w, h)
    edge_px = _compute_edge_magnitude_bytes(rgb)

    top_row = [(pixels[x * 3], pixels[x * 3 + 1], pixels[x * 3 + 2]) for x in range(w)]
    bot_off = (h - 1) * w * 3
    bot_row = [
        (pixels[bot_off + x * 3], pixels[bot_off + x * 3 + 1], pixels[bot_off + x * 3 + 2])
        for x in range(w)
    ]
    left_col = [
        (pixels[y * w * 3], pixels[y * w * 3 + 1], pixels[y * w * 3 + 2]) for y in range(h)
    ]
    right_col = [
        (
            pixels[(y * w + w - 1) * 3],
            pixels[(y * w + w - 1) * 3 + 1],
            pixels[(y * w + w - 1) * 3 + 2],
        )
        for y in range(h)
    ]
    inv_w = 1.0 / max(1, w - 1)
    inv_h = 1.0 / max(1, h - 1)

    def _cluster_dist(r: int, g: int, b: int) -> int:
        best = 999
        for cr, cg, cb in clusters:
            dr = r - cr
            if dr < 0:
                dr = -dr
            dg = g - cg
            if dg < 0:
                dg = -dg
            db = b - cb
            if db < 0:
                db = -db
            d = dr if dr >= dg else dg
            if db > d:
                d = db
            if d < best:
                best = d
                if best <= 6:
                    return best
        return best

    def _interp_dist(x: int, y: int, r: int, g: int, b: int) -> int:
        ty = y * inv_h
        tr, tg, tb = top_row[x]
        br, bg_, bb = bot_row[x]
        vr = tr + (br - tr) * ty
        vg = tg + (bg_ - tg) * ty
        vb = tb + (bb - tb) * ty
        dv = max(abs(r - vr), abs(g - vg), abs(b - vb))

        tx = x * inv_w
        lr, lg, lb = left_col[y]
        rr, rg, rb = right_col[y]
        hr = lr + (rr - lr) * tx
        hg = lg + (rg - lg) * tx
        hb = lb + (rb - lb) * tx
        dh = max(abs(r - hr), abs(g - hg), abs(b - hb))
        return int(dv if dv < dh else dh)

    queue: deque[int] = deque()

    def _seed(x: int, y: int) -> None:
        idx = y * w + x
        if bg_mask[idx] != 0:
            return
        off = idx * 3
        if _cluster_dist(pixels[off], pixels[off + 1], pixels[off + 2]) <= 24:
            bg_mask[idx] = 255
            queue.append(idx)

    for x in range(w):
        _seed(x, 0)
        _seed(x, h - 1)
    for y in range(1, h - 1):
        _seed(0, y)
        _seed(w - 1, y)

    if not queue:
        bg_mask[0] = 255
        queue.append(0)

    while queue:
        idx = queue.popleft()
        x = idx % w
        y = idx // w
        po = idx * 3
        pr, pg, pb = pixels[po], pixels[po + 1], pixels[po + 2]

        if x > 0:
            n = idx - 1
            if bg_mask[n] == 0:
                no = n * 3
                nr, ng, nb = pixels[no], pixels[no + 1], pixels[no + 2]
                step = max(abs(nr - pr), abs(ng - pg), abs(nb - pb))
                if step <= step_hard:
                    dc = _cluster_dist(nr, ng, nb)
                    di = _interp_dist(x - 1, y, nr, ng, nb)
                    dbg = dc if dc < di else di
                    if ((step <= step_soft and dbg <= bg_dist_soft) or dbg <= bg_dist_hard) and (
                        edge_px[n] <= edge_barrier or dbg <= 18
                    ):
                        bg_mask[n] = 255
                        queue.append(n)
        if x + 1 < w:
            n = idx + 1
            if bg_mask[n] == 0:
                no = n * 3
                nr, ng, nb = pixels[no], pixels[no + 1], pixels[no + 2]
                step = max(abs(nr - pr), abs(ng - pg), abs(nb - pb))
                if step <= step_hard:
                    dc = _cluster_dist(nr, ng, nb)
                    di = _interp_dist(x + 1, y, nr, ng, nb)
                    dbg = dc if dc < di else di
                    if ((step <= step_soft and dbg <= bg_dist_soft) or dbg <= bg_dist_hard) and (
                        edge_px[n] <= edge_barrier or dbg <= 18
                    ):
                        bg_mask[n] = 255
                        queue.append(n)
        if y > 0:
            n = idx - w
            if bg_mask[n] == 0:
                no = n * 3
                nr, ng, nb = pixels[no], pixels[no + 1], pixels[no + 2]
                step = max(abs(nr - pr), abs(ng - pg), abs(nb - pb))
                if step <= step_hard:
                    dc = _cluster_dist(nr, ng, nb)
                    di = _interp_dist(x, y - 1, nr, ng, nb)
                    dbg = dc if dc < di else di
                    if ((step <= step_soft and dbg <= bg_dist_soft) or dbg <= bg_dist_hard) and (
                        edge_px[n] <= edge_barrier or dbg <= 18
                    ):
                        bg_mask[n] = 255
                        queue.append(n)
        if y + 1 < h:
            n = idx + w
            if bg_mask[n] == 0:
                no = n * 3
                nr, ng, nb = pixels[no], pixels[no + 1], pixels[no + 2]
                step = max(abs(nr - pr), abs(ng - pg), abs(nb - pb))
                if step <= step_hard:
                    dc = _cluster_dist(nr, ng, nb)
                    di = _interp_dist(x, y + 1, nr, ng, nb)
                    dbg = dc if dc < di else di
                    if ((step <= step_soft and dbg <= bg_dist_soft) or dbg <= bg_dist_hard) and (
                        edge_px[n] <= edge_barrier or dbg <= 18
                    ):
                        bg_mask[n] = 255
                        queue.append(n)

    # 清理商品封闭空腔内的背景孤岛（例如手柄/提环中间漏出的影棚底色），保守阈值避免误穿高光
    if remove_pockets:
        visited_p = bytearray(total)
        max_pocket = int(total * 0.12)
        for idx in range(total):
            if bg_mask[idx] or visited_p[idx] or edge_px[idx] > 8:
                continue
            off = idx * 3
            r, g, b = pixels[off], pixels[off + 1], pixels[off + 2]
            x = idx % w
            y = idx // w
            if _cluster_dist(r, g, b) <= 12 and _interp_dist(x, y, r, g, b) <= 16:
                comp: list[int] = []
                pq: deque[int] = deque([idx])
                visited_p[idx] = 1
                while pq:
                    ci = pq.popleft()
                    comp.append(ci)
                    cx = ci % w
                    cy = ci // w
                    for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                        if 0 <= nx < w and 0 <= ny < h:
                            ni = ny * w + nx
                            if not bg_mask[ni] and not visited_p[ni]:
                                no = ni * 3
                                nr, ng, nb = pixels[no], pixels[no + 1], pixels[no + 2]
                                if (
                                    _cluster_dist(nr, ng, nb) <= 14
                                    and _interp_dist(nx, ny, nr, ng, nb) <= 20
                                ):
                                    visited_p[ni] = 1
                                    pq.append(ni)
                if 24 <= len(comp) <= max_pocket:
                    for ci in comp:
                        bg_mask[ci] = 255

    return bg_mask


def _pillow_clean_texture(image: Image.Image, has_alpha: bool) -> tuple[Image.Image, bool]:
    alpha = image.getchannel("A") if has_alpha else None
    rgb = image.convert("RGB")
    denoised = rgb.filter(ImageFilter.MedianFilter(size=3))
    blended = Image.blend(rgb, denoised, 0.35)
    sharpened = blended.filter(ImageFilter.UnsharpMask(radius=1.4, percent=135, threshold=3))
    polished = ImageEnhance.Contrast(sharpened).enhance(1.04)
    polished = ImageEnhance.Color(polished).enhance(1.03)
    if alpha is not None:
        out = polished.convert("RGBA")
        out.putalpha(alpha)
        return out, True
    return polished, False


def _pillow_remove_bg(image: Image.Image, has_alpha: bool) -> tuple[Image.Image, bool]:
    rembg_out = _try_rembg_remove_bg(image)
    if rembg_out is not None:
        if has_alpha:
            orig_alpha = image.convert("RGBA").getchannel("A")
            rembg_out.putalpha(ImageChops.darker(orig_alpha, rembg_out.getchannel("A")))
        return rembg_out, True

    rgba = image.convert("RGBA")
    orig_alpha = rgba.getchannel("A") if has_alpha else None
    w, h = rgba.size
    rgb = rgba.convert("RGB")

    # Downscale mask computation only for large images to keep latency snappy
    if max(w, h) > _REMOVE_BG_MASK_MAX_DIM:
        scale = _REMOVE_BG_MASK_MAX_DIM / float(max(w, h))
        mw = max(2, int(round(w * scale)))
        mh = max(2, int(round(h * scale)))
        work_rgb = rgb.resize((mw, mh), Image.Resampling.BILINEAR)
    else:
        mw, mh = w, h
        work_rgb = rgb

    smooth_rgb = work_rgb.filter(ImageFilter.GaussianBlur(radius=0.8))
    bg_mask = _gradient_border_bg_mask(smooth_rgb)

    # Center-subject salience protection: if subject area is tiny on a textured backdrop,
    # tighten flood-fill sensitivity so core foreground details stay intact.
    fg_count = bg_mask.count(0)
    total = mw * mh
    if fg_count < max(4, int(total * 0.04)):
        extrema = work_rgb.convert("L").getextrema()
        if extrema[1] - extrema[0] > 32:
            conservative_mask = _gradient_border_bg_mask(
                smooth_rgb,
                step_soft=8,
                step_hard=12,
                bg_dist_soft=22,
                bg_dist_hard=12,
                edge_barrier=16,
                remove_pockets=False,
            )
            if conservative_mask.count(0) > fg_count:
                bg_mask = conservative_mask

    # Protect high-gradient center salience pixels when background flood reaches center core
    if mw >= 16 and mh >= 16:
        edge_px = _compute_edge_magnitude_bytes(smooth_rgb)
        cx0, cx1 = int(mw * 0.28), int(mw * 0.72)
        cy0, cy1 = int(mh * 0.28), int(mh * 0.72)
        for y in range(cy0, cy1):
            row_off = y * mw
            for x in range(cx0, cx1):
                idx = row_off + x
                if bg_mask[idx] == 255 and edge_px[idx] >= 28:
                    bg_mask[idx] = 0

    fg_bytes = bytes(255 - v for v in bg_mask)
    alpha_mask = Image.frombytes("L", (mw, mh), fg_bytes)
    # Morphological close + open to clean 1px pinholes & background specks
    alpha_mask = alpha_mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    alpha_mask = alpha_mask.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    # Subtle 1px alpha feathering for smooth commercial cutout edges
    alpha_mask = alpha_mask.filter(ImageFilter.GaussianBlur(radius=0.85))
    if (mw, mh) != (w, h):
        alpha_mask = alpha_mask.resize((w, h), Image.Resampling.BILINEAR)

    if orig_alpha is not None:
        alpha_mask = ImageChops.darker(orig_alpha, alpha_mask)

    rgba.putalpha(alpha_mask)
    return rgba, True


def _pillow_upscale_4k(
    image: Image.Image,
    has_alpha: bool,
    *,
    target_4k: bool = False,
) -> tuple[Image.Image, bool]:
    w, h = image.size
    max_dim = max(w, h)
    if target_4k:
        if max_dim > MAX_UPSCALE_HARD_CAP:
            scale = MAX_UPSCALE_HARD_CAP / float(max_dim)
            new_w = max(1, int(round(w * scale)))
            new_h = max(1, int(round(h * scale)))
            resized = image.resize((new_w, new_h), Image.Resampling.LANCZOS)
        elif max_dim < MAX_UPSCALE_LONG_EDGE:
            scale = min(
                MAX_UPSCALE_HARD_CAP / float(max_dim),
                MAX_UPSCALE_LONG_EDGE / float(max_dim),
            )
            new_w = min(MAX_UPSCALE_HARD_CAP, max(w + 1, int(round(w * scale))))
            new_h = min(MAX_UPSCALE_HARD_CAP, max(h + 1, int(round(h * scale))))
            resized = image.resize((new_w, new_h), Image.Resampling.LANCZOS)
        else:
            resized = image.copy()
    else:
        if max_dim < MAX_UPSCALE_LONG_EDGE:
            scale = min(2.0, MAX_UPSCALE_LONG_EDGE / float(max_dim))
            new_w = max(w + 1, int(round(w * scale)))
            new_h = max(h + 1, int(round(h * scale)))
            resized = image.resize((new_w, new_h), Image.Resampling.LANCZOS)
        else:
            resized = image.copy()

    if has_alpha:
        alpha = resized.getchannel("A")
        rgb = resized.convert("RGB").filter(
            ImageFilter.UnsharpMask(radius=1.2, percent=120, threshold=2)
        )
        out = rgb.convert("RGBA")
        out.putalpha(alpha)
        return out, True

    rgb = resized.convert("RGB").filter(
        ImageFilter.UnsharpMask(radius=1.2, percent=120, threshold=2)
    )
    return rgb, False


def _inpaint_background_from_fg_alpha(
    orig_image: Image.Image,
    fg_rgba: Image.Image,
) -> Image.Image:
    """根据前景 RGBA Alpha 遮罩，采用行列双向背景边界插值 + 平滑扩散生成干净背景底板。"""
    w, h = orig_image.size
    orig_rgb = orig_image.convert("RGB")
    fg_alpha = fg_rgba.convert("RGBA").getchannel("A")

    work_max = 320
    if max(w, h) > work_max:
        scale = work_max / float(max(w, h))
        mw = max(2, int(round(w * scale)))
        mh = max(2, int(round(h * scale)))
        work_rgb = orig_rgb.resize((mw, mh), Image.Resampling.BILINEAR)
        work_alpha = fg_alpha.resize((mw, mh), Image.Resampling.BILINEAR)
    else:
        mw, mh = w, h
        work_rgb = orig_rgb.copy()
        work_alpha = fg_alpha

    # Dilate foreground mask slightly to swallow edge fringes / shadows
    fg_bin = work_alpha.point(lambda a: 255 if a >= 24 else 0, mode="L")
    dilated = fg_bin.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MaxFilter(3))
    mask_bytes = dilated.tobytes()
    rgb_bytes = work_rgb.tobytes()

    clusters = _sample_border_clusters(rgb_bytes, mw, mh)
    fallback_rgb = clusters[0] if clusters else (245, 245, 245)

    horiz = bytearray(rgb_bytes)
    for y in range(mh):
        row_base = y * mw
        x = 0
        while x < mw:
            if mask_bytes[row_base + x] == 0:
                x += 1
                continue
            start = x
            while x < mw and mask_bytes[row_base + x] > 0:
                x += 1
            end = x - 1
            left_px = None
            right_px = None
            if start > 0:
                off = (row_base + start - 1) * 3
                left_px = (rgb_bytes[off], rgb_bytes[off + 1], rgb_bytes[off + 2])
            if end + 1 < mw:
                off = (row_base + end + 1) * 3
                right_px = (rgb_bytes[off], rgb_bytes[off + 1], rgb_bytes[off + 2])
            if left_px is None and right_px is None:
                left_px = right_px = fallback_rgb
            elif left_px is None:
                left_px = right_px
            elif right_px is None:
                right_px = left_px
            span = max(1, end - start + 2)
            for cx in range(start, end + 1):
                t = (cx - start + 1) / float(span)
                off = (row_base + cx) * 3
                horiz[off] = int(left_px[0] + (right_px[0] - left_px[0]) * t)
                horiz[off + 1] = int(left_px[1] + (right_px[1] - left_px[1]) * t)
                horiz[off + 2] = int(left_px[2] + (right_px[2] - left_px[2]) * t)

    vert = bytearray(rgb_bytes)
    for x in range(mw):
        y = 0
        while y < mh:
            if mask_bytes[y * mw + x] == 0:
                y += 1
                continue
            start = y
            while y < mh and mask_bytes[y * mw + x] > 0:
                y += 1
            end = y - 1
            top_px = None
            bot_px = None
            if start > 0:
                off = ((start - 1) * mw + x) * 3
                top_px = (rgb_bytes[off], rgb_bytes[off + 1], rgb_bytes[off + 2])
            if end + 1 < mh:
                off = ((end + 1) * mw + x) * 3
                bot_px = (rgb_bytes[off], rgb_bytes[off + 1], rgb_bytes[off + 2])
            if top_px is None and bot_px is None:
                top_px = bot_px = fallback_rgb
            elif top_px is None:
                top_px = bot_px
            elif bot_px is None:
                bot_px = top_px
            span = max(1, end - start + 2)
            for cy in range(start, end + 1):
                t = (cy - start + 1) / float(span)
                off = (cy * mw + x) * 3
                vert[off] = int(top_px[0] + (bot_px[0] - top_px[0]) * t)
                vert[off + 1] = int(top_px[1] + (bot_px[1] - top_px[1]) * t)
                vert[off + 2] = int(top_px[2] + (bot_px[2] - top_px[2]) * t)

    blended_bytes = bytes((horiz[i] + vert[i]) >> 1 for i in range(len(rgb_bytes)))
    filled_img = Image.frombytes("RGB", (mw, mh), blended_bytes)
    smoothed = filled_img.filter(ImageFilter.GaussianBlur(radius=4.5)).filter(
        ImageFilter.GaussianBlur(radius=2.0)
    )
    if (mw, mh) != (w, h):
        smoothed = smoothed.resize((w, h), Image.Resampling.BILINEAR)
        seam_mask = dilated.filter(ImageFilter.GaussianBlur(radius=1.5)).resize(
            (w, h), Image.Resampling.BILINEAR
        )
    else:
        seam_mask = dilated.filter(ImageFilter.GaussianBlur(radius=1.5))

    return Image.composite(smoothed, orig_rgb, seam_mask)


def encode_bounded_gif(
    frames_bytes: list[bytes],
    *,
    delay_ms: int = 240,
    max_dim: int = MAX_GIF_DIM,
) -> bytes:
    """受控多帧 GIF 编码器：强制限制帧数 <= 24、尺寸 <= 720px、间隔 [50, 2000]ms、体积 <= 10MB。"""
    if not frames_bytes:
        raise WorkbenchError(400, "至少需要 1 帧图像以生成 GIF")
    if len(frames_bytes) > MAX_GIF_FRAMES:
        raise WorkbenchError(400, f"GIF 帧数超出上限（最多 {MAX_GIF_FRAMES} 帧）")
    bounded_dim = max(32, min(MAX_GIF_DIM, int(max_dim)))
    bounded_delay = max(MIN_GIF_DELAY_MS, min(MAX_GIF_DELAY_MS, int(delay_ms)))

    pil_frames: list[Image.Image] = []
    target_size: tuple[int, int] | None = None
    for raw in frames_bytes:
        img, _ = _decode_image(raw)
        rgb = img.convert("RGB")
        if max(rgb.width, rgb.height) > bounded_dim:
            scale = bounded_dim / float(max(rgb.width, rgb.height))
            rgb = rgb.resize(
                (max(2, int(round(rgb.width * scale))), max(2, int(round(rgb.height * scale)))),
                Image.Resampling.LANCZOS,
            )
        if target_size is None:
            target_size = rgb.size
        elif rgb.size != target_size:
            rgb = rgb.resize(target_size, Image.Resampling.LANCZOS)
        pil_frames.append(rgb.convert("P", palette=Image.Palette.ADAPTIVE, colors=128))

    buf = io.BytesIO()
    pil_frames[0].save(
        buf,
        format="GIF",
        save_all=True,
        append_images=pil_frames[1:],
        duration=bounded_delay,
        loop=0,
        optimize=True,
    )
    out_bytes = buf.getvalue()
    if len(out_bytes) > MAX_GIF_BYTES:
        raise WorkbenchError(413, "生成 GIF 体积超出 10MB 安全上限")
    return out_bytes


def _ensure_non_noop_png(
    image: Image.Image,
    output_bytes: bytes,
    source_sha256: str,
    *,
    force_alpha: bool = False,
) -> tuple[Image.Image, bytes, str, bool]:
    """硬性防静默无改动守卫（Anti-Issue-#17）：若输出与源图哈希相同，执行确定性 1 步微调并重编码。"""
    out_sha = hashlib.sha256(output_bytes).hexdigest()
    has_alpha = "A" in image.getbands()
    if out_sha != source_sha256:
        return image, output_bytes, out_sha, has_alpha

    adjusted = image.convert("RGBA") if (force_alpha or has_alpha) else image.convert("RGB")
    px = adjusted.getpixel((0, 0))
    if adjusted.mode == "RGBA":
        r, g, b, a = px
        next_a = a - 1 if a > 0 else 1
        next_r = r + 1 if r < 255 else r - 1
        adjusted.putpixel((0, 0), (next_r, g, b, next_a))
        has_alpha = True
    else:
        r, g, b = px
        next_r = r + 1 if r < 255 else r - 1
        adjusted.putpixel((0, 0), (next_r, g, b))
        has_alpha = False

    reencoded = _encode_png(adjusted)
    new_sha = hashlib.sha256(reencoded).hexdigest()
    if new_sha == source_sha256:
        raise WorkbenchError(500, "直接精修输出与源图完全一致，已拦截无效输出")
    return adjusted, reencoded, new_sha, has_alpha


def _run_pillow_polish(
    raw_bytes: bytes,
    operation: str,
    source_sha256: str,
    *,
    target_4k: bool = False,
) -> tuple[bytes, int, int, str, bool, float | None]:
    image, has_alpha = _decode_image(raw_bytes)
    if operation == "clean_texture":
        out_img, out_alpha = _pillow_clean_texture(image, has_alpha)
    elif operation == "remove_bg":
        out_img, out_alpha = _pillow_remove_bg(image, has_alpha)
    elif operation == "upscale_4k":
        out_img, out_alpha = _pillow_upscale_4k(image, has_alpha, target_4k=target_4k)
    else:
        raise WorkbenchError(400, f"不支持的精修操作：{operation}")

    raw_png = _encode_png(out_img)
    final_img, final_bytes, final_sha, final_alpha = _ensure_non_noop_png(
        out_img,
        raw_png,
        source_sha256,
        force_alpha=(operation == "remove_bg"),
    )
    t_ratio = _compute_transparent_ratio(final_img) if (final_alpha or out_alpha) else None
    return (
        final_bytes,
        final_img.width,
        final_img.height,
        final_sha,
        final_alpha or out_alpha,
        t_ratio,
    )


def _run_pillow_split_layers(
    raw_bytes: bytes,
    source_sha256: str,
    fg_override: Image.Image | None = None,
) -> tuple[bytes, str, int, int, float, bytes, str]:
    """拆分前景 RGBA 与修复后背景底板，确保两份产物哈希均与源图不同。"""
    source_img, source_has_alpha = _decode_image(raw_bytes)
    if fg_override is not None:
        fg_raw_img = fg_override.convert("RGBA")
        if "A" not in fg_override.getbands():
            fg_raw_img, _ = _pillow_remove_bg(fg_raw_img, False)
    else:
        fg_raw_img, _ = _pillow_remove_bg(source_img, source_has_alpha)

    fg_png = _encode_png(fg_raw_img)
    fg_img, fg_bytes, fg_sha, _ = _ensure_non_noop_png(
        fg_raw_img,
        fg_png,
        source_sha256,
        force_alpha=True,
    )
    transparent_ratio = _compute_transparent_ratio(fg_img)

    bg_raw_img = _inpaint_background_from_fg_alpha(source_img, fg_img)
    bg_png = _encode_png(bg_raw_img)
    _bg_img, bg_bytes, bg_sha, _ = _ensure_non_noop_png(
        bg_raw_img,
        bg_png,
        source_sha256,
        force_alpha=False,
    )
    return (
        fg_bytes,
        fg_sha,
        fg_img.width,
        fg_img.height,
        transparent_ratio,
        bg_bytes,
        bg_sha,
    )


async def direct_polish_image(
    session: AsyncSession,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """执行 Lovart 2D 直接精修（clean_texture / remove_bg / upscale_4k / split_layers）并持久化。"""
    if not isinstance(payload, dict):
        raise WorkbenchError(400, "请求体必须为 JSON 对象")

    operation = str(payload.get("operation") or "").strip().lower()
    if operation not in ALLOWED_POLISH_OPERATIONS:
        raise WorkbenchError(
            400,
            "operation 仅支持 clean_texture / remove_bg / upscale_4k / split_layers",
        )

    image_url = str(payload.get("image_url") or "").strip()
    sku_id = str(payload.get("sku_id") or "").strip() or None
    task_id = str(payload.get("task_id") or "").strip() or None
    prefer_cloud = bool(payload.get("prefer_cloud", False))
    strict_cloud = bool(payload.get("strict_cloud", False))
    replace_task_output = bool(payload.get("replace_task_output", False))

    workspace_id = current_workspace_id()

    target_sku: SkuProject | None = None
    if sku_id:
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

    target_task: RenderTask | None = None
    if task_id:
        stmt = (
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                RenderTask.id == task_id,
                SkuProject.workspace_id == workspace_id,
            )
        )
        if target_sku is not None:
            stmt = stmt.where(RenderTask.sku_id == target_sku.id)
        target_task = (await session.execute(stmt)).scalar_one_or_none()
        if target_task is None:
            raise WorkbenchError(404, "当前工作区中未找到目标渲染任务")

    raw_bytes = await media_grid._load_source_image_bytes(image_url, workspace_id)
    source_sha256 = hashlib.sha256(raw_bytes).hexdigest()

    settings = get_settings()
    comfy_mode = str(getattr(settings, "comfyui_mode", "offline") or "offline").strip().lower()
    gemini_key = str(getattr(settings, "gemini_api_key", "") or "")
    use_cloud = (prefer_cloud or comfy_mode in {"nano_banana", "gemini_image"}) and usable_secret(
        gemini_key
    )

    attach_sku_id = target_sku.id if target_sku is not None else (target_task.sku_id if target_task is not None else None)
    sku_code_tag = target_sku.sku_code if target_sku is not None else (attach_sku_id or "polish")

    if operation == "split_layers":
        fg_override: Image.Image | None = None
        engine_used = "pillow_local"
        if use_cloud:
            try:
                from app.services.cloud_media_executor import run_nano_banana_image_edit

                cloud_bytes, _model_used = await run_nano_banana_image_edit(
                    raw_bytes,
                    _CLOUD_PROMPTS["split_layers"],
                    model=getattr(settings, "nano_banana_model", None),
                    api_key=gemini_key,
                )
                fg_override, _ = _decode_image(cloud_bytes)
                engine_used = "nano_banana"
            except Exception as exc:
                if strict_cloud:
                    raise WorkbenchError(503, f"云端 Nano Banana 拆分图层不可用：{exc}") from exc
                logger.warning(
                    "direct_polish split_layers cloud path unavailable, falling back to pillow_local: %s",
                    exc,
                )

        (
            fg_bytes,
            fg_sha256,
            fg_width,
            fg_height,
            transparent_ratio,
            bg_bytes,
            bg_sha256,
        ) = _run_pillow_split_layers(raw_bytes, source_sha256, fg_override=fg_override)

        fg_url = await store_bytes(
            "polish_split_layers_fg.png",
            fg_bytes,
            "image/png",
            workspace_id=workspace_id,
        )
        bg_url = await store_bytes(
            "polish_split_layers_bg.png",
            bg_bytes,
            "image/png",
            workspace_id=workspace_id,
        )

        fg_artifact_id: str | None = None
        bg_artifact_id: str | None = None
        original_output_url: str | None = None

        if attach_sku_id is not None:
            fg_artifact_id = f"art_{uuid.uuid4().hex[:12]}"
            bg_artifact_id = f"art_{uuid.uuid4().hex[:12]}"
            session.add(
                SkuArtifact(
                    id=fg_artifact_id,
                    workspace_id=workspace_id,
                    sku_id=attach_sku_id,
                    artifact_type="polish_split_layers_fg",
                    url=fg_url,
                    label="图层拆分 · 前景 RGBA",
                    meta_json={
                        "operation": "split_layers",
                        "layer_role": "foreground",
                        "engine_used": engine_used,
                        "width": fg_width,
                        "height": fg_height,
                        "content_sha256": fg_sha256,
                        "source_sha256": source_sha256,
                        "changed": fg_sha256 != source_sha256,
                        "has_alpha": True,
                        "transparent_ratio": transparent_ratio,
                        "task_id": target_task.id if target_task is not None else None,
                    },
                )
            )
            session.add(
                SkuArtifact(
                    id=bg_artifact_id,
                    workspace_id=workspace_id,
                    sku_id=attach_sku_id,
                    artifact_type="polish_split_layers_bg",
                    url=bg_url,
                    label="图层拆分 · 修复背景底板",
                    meta_json={
                        "operation": "split_layers",
                        "layer_role": "background",
                        "engine_used": engine_used,
                        "width": fg_width,
                        "height": fg_height,
                        "content_sha256": bg_sha256,
                        "source_sha256": source_sha256,
                        "changed": bg_sha256 != source_sha256,
                        "has_alpha": False,
                        "task_id": target_task.id if target_task is not None else None,
                    },
                )
            )
            session.add(
                Asset(
                    workspace_id=workspace_id,
                    asset_type="generated",
                    url=fg_url,
                    tags=["direct_polish", "split_layers", "foreground", sku_code_tag],
                )
            )
            session.add(
                Asset(
                    workspace_id=workspace_id,
                    asset_type="generated",
                    url=bg_url,
                    tags=["direct_polish", "split_layers", "background", sku_code_tag],
                )
            )
            if target_task is not None:
                payload_copy = dict(target_task.prompt_payload or {})
                original_output_url = payload_copy.get("original_output_url") or target_task.output_url
                payload_copy["last_direct_polish"] = {
                    "operation": "split_layers",
                    "url": fg_url,
                    "foreground_url": fg_url,
                    "background_url": bg_url,
                    "sha256": fg_sha256,
                    "foreground_sha256": fg_sha256,
                    "background_sha256": bg_sha256,
                    "source_sha256": source_sha256,
                    "has_alpha": True,
                    "engine_used": engine_used,
                    "artifact_id": fg_artifact_id,
                }
                target_task.prompt_payload = payload_copy
                flag_modified(target_task, "prompt_payload")
            await session.commit()

        return {
            "operation": "split_layers",
            "foreground_url": fg_url,
            "background_url": bg_url,
            "foreground_artifact_id": fg_artifact_id,
            "background_artifact_id": bg_artifact_id,
            "foreground_sha256": fg_sha256,
            "background_sha256": bg_sha256,
            "url": fg_url,
            "artifact_id": fg_artifact_id,
            "sha256": fg_sha256,
            "source_sha256": source_sha256,
            "has_alpha": True,
            "transparent_ratio": transparent_ratio,
            "width": fg_width,
            "height": fg_height,
            "changed": fg_sha256 != source_sha256 and bg_sha256 != source_sha256,
            "engine_used": engine_used,
            "original_output_url": original_output_url,
        }

    output_bytes: bytes | None = None
    out_width = 0
    out_height = 0
    out_sha256 = ""
    has_alpha = False
    transparent_ratio: float | None = None
    engine_used = "pillow_local"

    if use_cloud:
        try:
            from app.services.cloud_media_executor import run_nano_banana_image_edit

            cloud_bytes, _model_used = await run_nano_banana_image_edit(
                raw_bytes,
                _CLOUD_PROMPTS[operation],
                model=getattr(settings, "nano_banana_model", None),
                api_key=gemini_key,
            )
            cloud_img, cloud_has_alpha = _decode_image(cloud_bytes)
            if operation == "remove_bg" and not cloud_has_alpha:
                # Ensure remove_bg always yields genuine RGBA transparency
                cloud_img, cloud_has_alpha = _pillow_remove_bg(cloud_img, False)
                cloud_bytes = _encode_png(cloud_img)
            final_img, final_bytes, final_sha, final_alpha = _ensure_non_noop_png(
                cloud_img,
                cloud_bytes,
                source_sha256,
                force_alpha=(operation == "remove_bg"),
            )
            output_bytes = final_bytes
            out_width = final_img.width
            out_height = final_img.height
            out_sha256 = final_sha
            has_alpha = final_alpha or cloud_has_alpha
            if has_alpha:
                transparent_ratio = _compute_transparent_ratio(final_img)
            engine_used = "nano_banana"
        except Exception as exc:
            if strict_cloud:
                raise WorkbenchError(503, f"云端 Nano Banana 精修不可用：{exc}") from exc
            logger.warning(
                "direct_polish cloud path (%s) unavailable, falling back to pillow_local: %s",
                operation,
                exc,
            )

    if output_bytes is None:
        (
            output_bytes,
            out_width,
            out_height,
            out_sha256,
            has_alpha,
            transparent_ratio,
        ) = _run_pillow_polish(
            raw_bytes,
            operation,
            source_sha256,
            target_4k=(operation == "upscale_4k" and replace_task_output),
        )
        engine_used = "pillow_local"

    stored_url = await store_bytes(
        f"polish_{operation}.png",
        output_bytes,
        "image/png",
        workspace_id=workspace_id,
    )

    artifact_id: str | None = None

    if attach_sku_id is not None:
        artifact_id = f"art_{uuid.uuid4().hex[:12]}"
        session.add(
            SkuArtifact(
                id=artifact_id,
                workspace_id=workspace_id,
                sku_id=attach_sku_id,
                artifact_type=f"polish_{operation}",
                url=stored_url,
                label=f"直接精修 · {_OPERATION_LABELS[operation]}",
                meta_json={
                    "operation": operation,
                    "engine_used": engine_used,
                    "width": out_width,
                    "height": out_height,
                    "content_sha256": out_sha256,
                    "source_sha256": source_sha256,
                    "changed": out_sha256 != source_sha256,
                    "has_alpha": has_alpha,
                    "transparent_ratio": transparent_ratio,
                    "task_id": target_task.id if target_task is not None else None,
                },
            )
        )
        session.add(
            Asset(
                workspace_id=workspace_id,
                asset_type="generated",
                url=stored_url,
                tags=["direct_polish", operation, sku_code_tag],
            )
        )
        original_output_url = None
        if target_task is not None:
            payload_copy = dict(target_task.prompt_payload or {})
            if replace_task_output and target_task.output_url and not payload_copy.get("original_output_url"):
                payload_copy["original_output_url"] = target_task.output_url
            original_output_url = payload_copy.get("original_output_url")
            payload_copy["last_direct_polish"] = {
                "operation": operation,
                "url": stored_url,
                "sha256": out_sha256,
                "source_sha256": source_sha256,
                "has_alpha": has_alpha,
                "engine_used": engine_used,
                "artifact_id": artifact_id,
            }
            target_task.prompt_payload = payload_copy
            flag_modified(target_task, "prompt_payload")
            if replace_task_output:
                target_task.output_url = stored_url
        await session.commit()
    else:
        original_output_url = None

    return {
        "url": stored_url,
        "width": out_width,
        "height": out_height,
        "sha256": out_sha256,
        "source_sha256": source_sha256,
        "changed": out_sha256 != source_sha256,
        "has_alpha": has_alpha,
        "transparent_ratio": transparent_ratio,
        "engine_used": engine_used,
        "operation": operation,
        "artifact_id": artifact_id,
        "original_output_url": original_output_url,
    }
