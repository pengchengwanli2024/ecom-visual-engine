import asyncio
import sys
from io import BytesIO

import pytest
from PIL import Image, ImageDraw, ImageFont

from app.services.ocr_service import recognize_text


@pytest.mark.skipif(sys.platform != "win32", reason="Windows OCR projection")
def test_windows_ocr_returns_normalized_text_boxes() -> None:
    image = Image.new("RGB", (900, 500), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(r"C:\Windows\Fonts\arialbd.ttf", 56)
    draw.text((35, 70), "NEW ARRIVAL", fill="black", font=font)
    draw.text((35, 190), "PREMIUM STEEL", fill="black", font=font)
    buffer = BytesIO()
    image.save(buffer, format="PNG")

    result = asyncio.run(recognize_text(buffer.getvalue()))

    assert result["engine_language"]
    assert result["available_languages"]
    assert len(result["lines"]) >= 2
    assert any("ARRIVAL" in line["text"] for line in result["lines"])
    for line in result["lines"]:
        assert 0 <= line["x"] <= 1
        assert 0 <= line["y"] <= 1
        assert 0 < line["width"] <= 1
        assert 0 < line["height"] <= 1
