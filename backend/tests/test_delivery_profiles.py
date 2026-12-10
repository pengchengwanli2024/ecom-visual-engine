import asyncio
import hashlib
import io

import pytest
from PIL import Image

from app.services.delivery_profiles import DELIVERY_PROFILES, DeliveryMediaMismatch, verify_delivery_media


@pytest.mark.parametrize(
    ("size", "image_format", "extension", "display_ratio"),
    [
        ((500, 300), "JPEG", ".jpg", "5:3"),
        ((250, 10_000), "PNG", ".png", "1:40"),
    ],
)
def test_amazon_delivery_preserves_image_bytes_and_measures_actual_geometry(size, image_format, extension, display_ratio):
    image = io.BytesIO()
    Image.new("RGB", size).save(image, format=image_format)
    content = image.getvalue()

    result = asyncio.run(verify_delivery_media(DELIVERY_PROFILES["amazon_images"], content))

    assert (result["width"], result["height"]) == size
    assert result["display_ratio"] == display_ratio
    assert result["extension"] == extension
    assert result["content_sha256"] == hashlib.sha256(content).hexdigest()


@pytest.mark.parametrize(
    ("size", "image_format", "reason"),
    [
        ((499, 300), "PNG", "最长边为 499 像素"),
        ((250, 10_001), "JPEG", "最长边为 10001 像素"),
        ((500, 300), "WEBP", "JPEG 或 PNG"),
    ],
)
def test_amazon_delivery_rejects_incompatible_images(size, image_format, reason):
    image = io.BytesIO()
    Image.new("RGB", size).save(image, format=image_format)

    with pytest.raises(DeliveryMediaMismatch, match=reason):
        asyncio.run(verify_delivery_media(DELIVERY_PROFILES["amazon_images"], image.getvalue()))
