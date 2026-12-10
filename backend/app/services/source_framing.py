"""Fit a product photo into the output ratio without cropping its silhouette."""

from __future__ import annotations

import io
from statistics import median

from PIL import Image, ImageOps


def fit_source_photo(content: bytes, dimensions: tuple[int, int]) -> bytes | None:
    """Return a fitted PNG when the original would be cropped by the renderer."""
    try:
        with Image.open(io.BytesIO(content)) as original:
            source = ImageOps.exif_transpose(original)
            if source.width * dimensions[1] == source.height * dimensions[0]:
                return None
            rgba = source.convert("RGBA")
            flat = Image.alpha_composite(Image.new("RGBA", rgba.size, "white"), rgba).convert("RGB")
    except (OSError, ValueError, Image.DecompressionBombError):
        return None
    corners = [
        flat.getpixel((x, y))
        for x in (0, flat.width - 1)
        for y in (0, flat.height - 1)
    ]
    color = tuple(round(median(channel)) for channel in zip(*corners))
    fitted = ImageOps.pad(flat, dimensions, method=Image.Resampling.LANCZOS, color=color)
    result = io.BytesIO()
    fitted.save(result, format="PNG")
    return result.getvalue()
