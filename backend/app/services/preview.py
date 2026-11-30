import hashlib
import io
from typing import Any

from PIL import Image, ImageDraw

from app.services.storage import store_bytes

PREVIEW_NOTE = "本地预览：当前未连接 ComfyUI，画面仅用于排版与审批流程。"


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
    """没有 ComfyUI 时的本地出图器，只产出无文字预览图。"""

    async def upload_image(self, content: bytes, filename: str) -> str:
        return await store_bytes(filename, content, "image/png")

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 180,
        *,
        persist: bool = True,
    ) -> str:
        del timeout_seconds, persist
        png = render_preview_png(_extract_prompt(workflow_payload))
        return await store_bytes("layout-preview.png", png, "image/png")
