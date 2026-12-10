"""Compose a product photo with a separate mask and background."""

from __future__ import annotations

import io

from PIL import Image, ImageChops, ImageOps, UnidentifiedImageError

ARTIFACT_TYPE = "product_composite"
FILE_LIMIT = 20_000_000
UPLOAD_LIMIT = 30_000_000
_FORMATS = ("PNG", "JPEG", "WEBP")
_OUTPUT_SIZE = (1200, 1600)


class ProductCompositeError(ValueError):
    """The inputs cannot produce an auditable product image."""


def _decode(content: bytes, label: str, formats: tuple[str, ...] = _FORMATS) -> Image.Image:
    try:
        with Image.open(io.BytesIO(content), formats=formats) as image:
            if image.width * image.height > 24_000_000:
                raise ProductCompositeError(f"{label}不得超过 2400 万像素")
            if getattr(image, "is_animated", False):
                raise ProductCompositeError(f"{label}须为静态图片")
            return ImageOps.exif_transpose(image)
    except ProductCompositeError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError) as exc:
        raise ProductCompositeError(f"无法读取{label}，请检查文件格式") from exc


def compose_product(source: bytes, mask: bytes, background: bytes) -> tuple[bytes, dict]:
    product = _decode(source, "货源原图").convert("RGBA")
    mask_image = _decode(mask, "PNG 主体遮罩", ("PNG",))
    if mask_image.size != product.size:
        raise ProductCompositeError(f"遮罩须与原图尺寸一致（{product.width}×{product.height}）")
    if mask_image.mode in ("1", "L"):
        alpha = mask_image.convert("L")
    elif "A" in mask_image.getbands() or "transparency" in mask_image.info:
        alpha = mask_image.convert("RGBA").getchannel("A")
    else:
        raise ProductCompositeError("请使用灰度 PNG 或带透明通道的 PNG 作为主体遮罩")
    darkest, lightest = alpha.getextrema()
    if darkest == lightest:
        raise ProductCompositeError("遮罩应包含主体和背景区域")
    alpha = ImageChops.multiply(alpha, product.getchannel("A"))
    source_box = alpha.getbbox()
    if source_box is None:
        raise ProductCompositeError("遮罩未覆盖原图中的可见主体")

    product.putalpha(alpha)
    foreground = product.crop(source_box)
    width, height = _OUTPUT_SIZE
    foreground.thumbnail((width * 76 // 100, height * 76 // 100), Image.Resampling.LANCZOS)
    x, y = (width - foreground.width) // 2, (height - foreground.height) // 2
    plate = _decode(background, "背景图").convert("RGBA")
    plate = ImageOps.fit(plate, _OUTPUT_SIZE, method=Image.Resampling.LANCZOS)
    output = Image.new("RGBA", _OUTPUT_SIZE, "white")
    output.alpha_composite(plate)
    output.alpha_composite(foreground, (x, y))
    result = io.BytesIO()
    output.convert("RGB").save(result, format="PNG")
    return result.getvalue(), {
        "source_box": list(source_box),
        "output_box": [x, y, x + foreground.width, y + foreground.height],
        "width": width,
        "height": height,
    }
