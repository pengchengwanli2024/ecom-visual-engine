from __future__ import annotations

import re
import sys
import tempfile
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image


def _clean_line(text: str) -> str:
    value = " ".join(str(text or "").split())
    value = re.sub(r"\b([A-Z])\s+([A-Z]{2,})\b", r"\1\2", value)
    return value.strip()


def _line_box(words: Any) -> tuple[float, float, float, float]:
    rects = [word.bounding_rect for word in words]
    if not rects:
        return (0.0, 0.0, 0.0, 0.0)
    left = min(float(rect.x) for rect in rects)
    top = min(float(rect.y) for rect in rects)
    right = max(float(rect.x + rect.width) for rect in rects)
    bottom = max(float(rect.y + rect.height) for rect in rects)
    return left, top, right, bottom


async def recognize_text(
    image_bytes: bytes,
    requested_language: str = "auto",
) -> dict[str, Any]:
    if sys.platform != "win32":
        raise RuntimeError("当前 OCR 后端仅支持 Windows 系统语言包")

    from winrt.windows.graphics.imaging import (
        BitmapAlphaMode,
        BitmapDecoder,
        BitmapPixelFormat,
    )
    from winrt.windows.media.ocr import OcrEngine
    from winrt.windows.storage import FileAccessMode, StorageFile

    languages = list(OcrEngine.available_recognizer_languages)
    if not languages:
        raise RuntimeError("Windows 未安装任何 OCR 语言包")

    requested = str(requested_language or "auto").lower()
    engine_language = next(
        (
            language
            for language in languages
            if requested != "auto"
            and (
                language.language_tag.lower().startswith(requested)
                or requested.startswith(language.language_tag.lower().split("-", 1)[0])
            )
        ),
        languages[0],
    )
    engine = OcrEngine.try_create_from_language(engine_language)
    if engine is None:
        raise RuntimeError("Windows OCR 引擎初始化失败")

    image = Image.open(BytesIO(image_bytes)).convert("RGB")
    original_width, original_height = image.size
    max_side = 4096
    if max(original_width, original_height) > max_side:
        scale = max_side / max(original_width, original_height)
        image = image.resize(
            (
                max(1, round(original_width * scale)),
                max(1, round(original_height * scale)),
            ),
            Image.Resampling.LANCZOS,
        )
    decoded_width, decoded_height = image.size

    temp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as temp:
            temp_path = temp.name
            image.save(temp, format="PNG")
        storage_file = await StorageFile.get_file_from_path_async(temp_path)
        stream = await storage_file.open_async(FileAccessMode.READ)
        decoder = await BitmapDecoder.create_async(stream)
        bitmap = await decoder.get_software_bitmap_async(
            BitmapPixelFormat.BGRA8,
            BitmapAlphaMode.PREMULTIPLIED,
        )
        result = await engine.recognize_async(bitmap)
    finally:
        if temp_path:
            Path(temp_path).unlink(missing_ok=True)

    lines: list[dict[str, Any]] = []
    for line in result.lines:
        text = _clean_line(line.text)
        if not text:
            continue
        left, top, right, bottom = _line_box(line.words)
        lines.append(
            {
                "text": text,
                "x": round(left / decoded_width, 6),
                "y": round(top / decoded_height, 6),
                "width": round((right - left) / decoded_width, 6),
                "height": round((bottom - top) / decoded_height, 6),
            }
        )

    actual_language = str(engine_language.language_tag)
    warning = ""
    if requested not in {"auto", "", actual_language.lower().split("-", 1)[0]}:
        warning = f"系统未安装 {requested} OCR 语言包，已使用 {actual_language} 识别"
    return {
        "engine_language": actual_language,
        "available_languages": [str(item.language_tag) for item in languages],
        "lines": lines,
        "warning": warning,
    }
