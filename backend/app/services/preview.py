import hashlib
import io
import re
from typing import Any

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

from app.services.storage import store_bytes

PREVIEW_NOTE = "本地预览：当前未连接 ComfyUI，画面基于上传的真实商品图合成，仅用于排版与审批流程。"

_STUDIO_BACKDROPS: list[tuple[tuple[int, int, int], tuple[int, int, int]]] = [
    ((244, 240, 232), (226, 218, 206)),  # warm cream Nordic studio
    ((238, 242, 246), (214, 222, 232)),  # airy cool studio
    ((26, 31, 42), (16, 19, 27)),        # editorial dark luxury
    ((246, 238, 228), (232, 214, 194)),  # warm sunlight lifestyle
    ((234, 238, 234), (212, 220, 214)),  # soft sage botanical
    ((32, 28, 36), (18, 16, 22)),        # moody metallic tech
]


def _tone(prompt: str) -> tuple[int, int, int]:
    digest = hashlib.sha256(prompt.encode("utf-8")).digest()
    return (48 + digest[0] % 90, 56 + digest[1] % 80, 72 + digest[2] % 90)


def _extract_prompt(workflow: dict[str, Any]) -> str:
    for node in workflow.values():
        if isinstance(node, dict):
            text = node.get("inputs", {}).get("text")
            if isinstance(text, str) and text.strip():
                return text
    return "product"


def _extract_workflow_size(workflow: dict[str, Any]) -> tuple[int, int]:
    for node in workflow.values():
        if not isinstance(node, dict):
            continue
        inputs = node.get("inputs") or {}
        w = inputs.get("width")
        h = inputs.get("height")
        if isinstance(w, int) and isinstance(h, int) and 256 <= w <= 2048 and 256 <= h <= 2048:
            return (w, h)
    return (1024, 1024)


def _extract_loaded_image_ref(workflow: dict[str, Any]) -> str | None:
    for node in workflow.values():
        if not isinstance(node, dict):
            continue
        if node.get("class_type") == "LoadImage":
            ref = (node.get("inputs") or {}).get("image")
            if isinstance(ref, str) and ref.strip():
                return ref.strip()
    return None


def extract_cutout_png(content: bytes) -> bytes:
    """从四角泛洪去掉相近背景，留下主体。没有分割模型时的本地抠图。"""
    image = Image.open(io.BytesIO(content)).convert("RGBA")
    work = image.convert("RGB")
    sentinel = (1, 2, 3)
    width, height = work.size
    for seed in ((0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1)):
        if work.getpixel(seed) != sentinel:
            ImageDraw.floodfill(work, seed, sentinel, thresh=12)
    pixels = work.get_flattened_data() if hasattr(work, "get_flattened_data") else work.getdata()
    alpha = bytes(0 if pixel == sentinel else 255 for pixel in pixels)
    image.putalpha(Image.frombytes("L", work.size, alpha))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def render_source_png() -> bytes:
    """货源原图占位：浅底静物，不含文字。"""
    size = 768
    image = Image.new("RGB", (size, size), "#f3efe6")
    draw = ImageDraw.Draw(image, "RGBA")
    draw.ellipse([160, 560, 620, 680], fill=(40, 32, 24, 28))
    draw.rounded_rectangle([230, 250, 540, 620], radius=36, fill=(236, 239, 241, 255))
    draw.ellipse([214, 168, 556, 340], fill=(214, 220, 224, 255))
    draw.chord([250, 190, 520, 330], 200, 340, fill=(186, 196, 200, 255))
    draw.arc([214, 168, 556, 340], 200, 340, fill=(120, 128, 132, 255), width=6)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _make_studio_backdrop(width: int, height: int, prompt: str) -> Image.Image:
    digest = hashlib.sha256(prompt.encode("utf-8")).digest()
    lower = prompt.lower()
    if any(k in lower for k in ("dark", "noir", "moody", "black", "metallic", "night", "暗调")):
        top_rgb, bot_rgb = _STUDIO_BACKDROPS[2]
    elif any(k in lower for k in ("warm", "morning", "wood", "sunlight", "lifestyle", "晨光", "木质")):
        top_rgb, bot_rgb = _STUDIO_BACKDROPS[3]
    elif any(k in lower for k in ("macro", "detail", "close-up", "特写", "微距")):
        top_rgb, bot_rgb = _STUDIO_BACKDROPS[1]
    else:
        top_rgb, bot_rgb = _STUDIO_BACKDROPS[digest[0] % len(_STUDIO_BACKDROPS)]

    bg = Image.new("RGBA", (width, height), top_rgb + (255,))
    draw = ImageDraw.Draw(bg, "RGBA")
    # Smooth vertical editorial gradient
    step = max(2, height // 128)
    for y in range(0, height, step):
        t = y / max(1, height - 1)
        r = int(top_rgb[0] + (bot_rgb[0] - top_rgb[0]) * t)
        g = int(top_rgb[1] + (bot_rgb[1] - top_rgb[1]) * t)
        b = int(top_rgb[2] + (bot_rgb[2] - top_rgb[2]) * t)
        draw.rectangle([0, y, width, y + step], fill=(r, g, b, 255))

    # Subtle radial spotlight behind product
    glow = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow, "RGBA")
    glow_alpha = 42 if sum(top_rgb) < 200 else 72
    cx = int(width * 0.62) if "right third" in lower else int(width * 0.5)
    cy = int(height * 0.46)
    rx = int(width * 0.42)
    ry = int(height * 0.42)
    glow_draw.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=(255, 255, 255, glow_alpha))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=max(24, width // 14)))
    return Image.alpha_composite(bg, glow)


def _sample_corner_rgb(img: Image.Image) -> tuple[int, int, int]:
    w, h = img.size
    pts = [
        (min(w - 1, 4), min(h - 1, 4)),
        (max(0, w - 5), min(h - 1, 4)),
        (min(w - 1, 4), max(0, h - 5)),
        (max(0, w - 5), max(0, h - 5)),
    ]
    r = g = b = 0
    for pt in pts:
        pr, pg, pb = img.getpixel(pt)[:3]
        r += pr
        g += pg
        b += pb
    return (r // 4, g // 4, b // 4)


def _feathered_subject(photo: Image.Image) -> Image.Image:
    """用柔和圆角边缘羽化将商品实拍图自然融入影棚背景，避免粗糙泛洪白边。"""
    rgba = photo.convert("RGBA")
    w, h = rgba.size
    pad = max(8, int(min(w, h) * 0.08))
    mask = Image.new("L", (w, h), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle(
        [pad, pad, w - pad, h - pad],
        radius=max(16, int(min(w, h) * 0.12)),
        fill=255,
    )
    mask = mask.filter(ImageFilter.GaussianBlur(radius=max(10, pad // 2)))
    rgba.putalpha(mask)
    return rgba


def render_product_preview_png(
    source_bytes: bytes,
    prompt: str,
    width: int = 1024,
    height: int = 1024,
) -> bytes:
    """用上传的真实商品图合成干净的本地影棚构图预览（无粗糙锯齿、不含画面文字）。"""
    lower = prompt.lower()
    try:
        raw_photo = Image.open(io.BytesIO(source_bytes)).convert("RGB")
    except Exception:
        return render_preview_png(prompt)

    corner_rgb = _sample_corner_rgb(raw_photo)
    digest = hashlib.sha256(prompt.encode("utf-8")).digest()
    # Blend natural corner backdrop with subtle editorial tint so different slots vary cleanly
    tint_r, tint_g, tint_b = _STUDIO_BACKDROPS[digest[0] % len(_STUDIO_BACKDROPS)][0]
    top_rgb = (
        int(corner_rgb[0] * 0.78 + tint_r * 0.22),
        int(corner_rgb[1] * 0.78 + tint_g * 0.22),
        int(corner_rgb[2] * 0.78 + tint_b * 0.22),
    )
    bot_rgb = (
        max(16, top_rgb[0] - 28),
        max(16, top_rgb[1] - 26),
        max(18, top_rgb[2] - 22),
    )

    bg = Image.new("RGBA", (width, height), top_rgb + (255,))
    draw = ImageDraw.Draw(bg, "RGBA")
    step = max(2, height // 128)
    for y in range(0, height, step):
        t = y / max(1, height - 1)
        r = int(top_rgb[0] + (bot_rgb[0] - top_rgb[0]) * t)
        g = int(top_rgb[1] + (bot_rgb[1] - top_rgb[1]) * t)
        b = int(top_rgb[2] + (bot_rgb[2] - top_rgb[2]) * t)
        draw.rectangle([0, y, width, y + step], fill=(r, g, b, 255))

    photo = raw_photo
    is_macro = any(k in lower for k in ("macro", "detail", "close-up", "特写", "微距"))
    if is_macro:
        sw, sh = photo.size
        crop_w = int(sw * 0.72)
        crop_h = int(sh * 0.72)
        left = int((sw - crop_w) * (0.35 + (digest[1] % 30) / 100.0))
        top = int((sh - crop_h) * (0.25 + (digest[2] % 30) / 100.0))
        photo = photo.crop((left, top, left + crop_w, top + crop_h))

    photo = ImageEnhance.Contrast(photo).enhance(1.05)
    subject = _feathered_subject(photo)

    has_right_third = bool(re.search(r"right\s+third|left\s+safe", lower))
    has_left_third = bool(re.search(r"left\s+third|right\s+safe", lower))
    max_w = int(width * (0.64 if (has_right_third or has_left_third) else 0.74))
    max_h = int(height * (0.76 if not is_macro else 0.80))
    scale = min(max_w / max(1, subject.width), max_h / max(1, subject.height))
    target_w = max(64, int(subject.width * scale))
    target_h = max(64, int(subject.height * scale))
    subject = subject.resize((target_w, target_h), Image.Resampling.LANCZOS)

    if has_right_third:
        pos_x = int(width * 0.66 - target_w / 2)
    elif has_left_third:
        pos_x = int(width * 0.34 - target_w / 2)
    else:
        pos_x = (width - target_w) // 2
    pos_x = max(16, min(width - target_w - 16, pos_x))
    pos_y = int(height * 0.50 - target_h / 2)
    pos_y = max(16, min(height - target_h - 16, pos_y))

    bg.alpha_composite(subject, (pos_x, pos_y))

    # Subtle editorial dark gradient on the text safe-area edge so light typography pops crisply
    if sum(top_rgb) > 360:
        scrim = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        sdraw = ImageDraw.Draw(scrim, "RGBA")
        if has_right_third:
            scrim_w = int(width * 0.48)
            for x in range(0, scrim_w, 3):
                alpha = int(125 * (1.0 - x / max(1, scrim_w)) ** 1.4)
                sdraw.rectangle([x, 0, x + 3, height], fill=(15, 23, 42, alpha))
        elif has_left_third:
            scrim_w = int(width * 0.48)
            for i in range(0, scrim_w, 3):
                alpha = int(125 * (1.0 - i / max(1, scrim_w)) ** 1.4)
                x = width - i - 3
                sdraw.rectangle([x, 0, x + 3, height], fill=(15, 23, 42, alpha))
        else:
            scrim_h = int(height * 0.36)
            for i in range(0, scrim_h, 3):
                alpha = int(130 * (1.0 - i / max(1, scrim_h)) ** 1.4)
                y = height - i - 3
                sdraw.rectangle([0, y, width, y + 3], fill=(15, 23, 42, alpha))
        bg = Image.alpha_composite(bg, scrim)

    buffer = io.BytesIO()
    bg.convert("RGB").save(buffer, format="PNG")
    return buffer.getvalue()


def render_preview_png(prompt: str) -> bytes:
    """生成不含文字的布局预览，把一侧留白留给后续贴字。"""
    size = 1024
    image = Image.new("RGB", (size, size), "#12161c")
    draw = ImageDraw.Draw(image, "RGBA")
    for column in range(430):
        shade = 18 + column // 18
        draw.line([(column, 0), (column, size)], fill=(shade, shade + 3, shade + 8, 255))
    color = _tone(prompt)
    highlight = tuple(min(255, channel + 36) for channel in color)
    draw.ellipse([180, 80, 980, 980], fill=(255, 255, 255, 18))
    draw.rounded_rectangle([500, 250, 920, 820], radius=56, fill=color + (255,))
    draw.ellipse([560, 150, 880, 470], fill=highlight + (255,))
    draw.rounded_rectangle([620, 470, 860, 760], radius=28, fill=(255, 255, 255, 28))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


class LocalPreviewExecutor:
    """没有 ComfyUI 时的本地出图器：优先使用已上传的真实商品图合成影棚预览，不画任何画面文字。"""

    def __init__(self) -> None:
        self._staged_images: dict[str, bytes] = {}
        self._last_uploaded: bytes | None = None

    async def upload_image(self, content: bytes, filename: str) -> str:
        ref = await store_bytes(filename, content, "image/png")
        self._staged_images[ref] = content
        self._last_uploaded = content
        return ref

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 180,
        *,
        persist: bool = True,
    ) -> str:
        del timeout_seconds, persist
        prompt = _extract_prompt(workflow_payload)
        width, height = _extract_workflow_size(workflow_payload)
        image_ref = _extract_loaded_image_ref(workflow_payload)
        source_bytes = (
            self._staged_images.get(image_ref) if image_ref else None
        ) or self._last_uploaded
        if source_bytes:
            png = render_product_preview_png(source_bytes, prompt, width=width, height=height)
        else:
            png = render_preview_png(prompt)
        return await store_bytes("layout-preview.png", png, "image/png")
