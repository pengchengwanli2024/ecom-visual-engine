"""跨平台底图文字识别（OCR）引擎。

平台优先级：
1. Windows (`win32`): 原生 WinRT `Windows.Media.Ocr.OcrEngine`；
2. macOS (`darwin`): 原生 Apple Vision `VNRecognizeTextRequest`（经由系统 `swift -` 子进程调用 Foundation/Vision/AppKit，零额外三方依赖）；
3. Linux 或本地系统引擎不可用时：若已配置在线多模态 VLM（Gemini / OpenAI / Local）则走 VLM OCR；
   否则返回优雅降级结构 `{engine_language: "fallback", lines: [], warning: "..."}`，绝不抛出原始 HTTP 501 崩溃。
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import shutil
import sys
import tempfile
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image

from app.config import get_settings, usable_secret

logger = logging.getLogger(__name__)

MACOS_VISION_LANGUAGES: tuple[str, ...] = (
    "zh-Hans",
    "en-US",
    "ja-JP",
    "de-DE",
    "fr-FR",
    "ru-RU",
)

_LANG_PREFIX_MAP: dict[str, str] = {
    "zh": "zh-Hans",
    "zh-cn": "zh-Hans",
    "zh-hans": "zh-Hans",
    "zh-tw": "zh-Hant",
    "en": "en-US",
    "en-us": "en-US",
    "en-gb": "en-US",
    "ja": "ja-JP",
    "ja-jp": "ja-JP",
    "de": "de-DE",
    "de-de": "de-DE",
    "fr": "fr-FR",
    "fr-fr": "fr-FR",
    "ru": "ru-RU",
    "ru-ru": "ru-RU",
}

_SWIFT_VISION_OCR_SCRIPT = r"""
import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count >= 2 else {
    fputs("Missing image path\n", stderr)
    exit(1)
}
let imagePath = args[1]
let langs: [String] = args.count >= 3
    ? args[2].split(separator: ",").map { String($0) }
    : ["zh-Hans", "en-US", "ja-JP", "de-DE", "fr-FR", "ru-RU"]

guard let nsImage = NSImage(contentsOfFile: imagePath),
      let cgImage = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to decode image\n", stderr)
    exit(2)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = langs

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
try handler.perform([request])

var lines: [[String: Any]] = []
if let observations = request.results {
    for obs in observations {
        guard let top = obs.topCandidates(1).first else { continue }
        let box = obs.boundingBox
        let x = max(0.0, min(1.0, Double(box.origin.x)))
        let y = max(0.0, min(1.0, Double(1.0 - box.origin.y - box.size.height)))
        let w = max(0.0, min(1.0 - x, Double(box.size.width)))
        let h = max(0.0, min(1.0 - y, Double(box.size.height)))
        lines.append([
            "text": top.string,
            "x": x,
            "y": y,
            "width": w,
            "height": h,
        ])
    }
}

lines.sort { a, b in
    let ay = (a["y"] as? Double) ?? 0.0
    let by = (b["y"] as? Double) ?? 0.0
    if abs(ay - by) > 0.02 {
        return ay < by
    }
    return ((a["x"] as? Double) ?? 0.0) < ((b["x"] as? Double) ?? 0.0)
}

let payload: [String: Any] = ["lines": lines]
let data = try JSONSerialization.data(withJSONObject: payload, options: [])
if let output = String(data: data, encoding: .utf8) {
    print(output)
}
"""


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


def _prepare_ocr_image(image_bytes: bytes) -> tuple[Image.Image, int, int]:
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
    return image, decoded_width, decoded_height


def _normalize_lines(raw_lines: Any) -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []
    if not isinstance(raw_lines, list):
        return lines
    for item in raw_lines:
        if not isinstance(item, dict):
            continue
        text = _clean_line(str(item.get("text") or ""))
        if not text:
            continue
        try:
            x = max(0.0, min(1.0, float(item.get("x", 0.0))))
            y = max(0.0, min(1.0, float(item.get("y", 0.0))))
            width = max(0.001, min(1.0 - x, float(item.get("width", 0.1))))
            height = max(0.001, min(1.0 - y, float(item.get("height", 0.05))))
        except (TypeError, ValueError):
            continue
        lines.append(
            {
                "text": text,
                "x": round(x, 6),
                "y": round(y, 6),
                "width": round(width, 6),
                "height": round(height, 6),
            }
        )
    return lines


def _resolve_macos_languages(requested_language: str) -> tuple[list[str], str, str]:
    requested = str(requested_language or "auto").strip().lower()
    ordered = list(MACOS_VISION_LANGUAGES)
    warning = ""
    if requested and requested != "auto":
        mapped = _LANG_PREFIX_MAP.get(requested) or _LANG_PREFIX_MAP.get(
            requested.split("-", 1)[0]
        )
        if mapped:
            ordered = [mapped, *[lang for lang in ordered if lang != mapped]]
        else:
            warning = f"Apple Vision 优先语言未覆盖 {requested}，已使用多语种联合识别"
    return ordered, ordered[0], warning


async def _recognize_text_windows(
    image_bytes: bytes,
    requested_language: str,
) -> dict[str, Any]:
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

    image, decoded_width, decoded_height = _prepare_ocr_image(image_bytes)
    temp_path = ""
    stream: Any = None
    bitmap: Any = None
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
        for handle in (bitmap, stream):
            if handle is not None and hasattr(handle, "close"):
                try:
                    handle.close()
                except Exception:
                    pass
        if temp_path:
            try:
                Path(temp_path).unlink(missing_ok=True)
            except OSError:
                logger.debug("Windows temp OCR file cleanup deferred: %s", temp_path)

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


async def _recognize_text_macos_vision(
    image_bytes: bytes,
    requested_language: str,
) -> dict[str, Any]:
    swift_bin = shutil.which("swift")
    if not swift_bin:
        raise RuntimeError("macOS 未检测到 swift 运行时，无法调用 Apple Vision OCR")

    ordered_langs, primary_lang, warning = _resolve_macos_languages(requested_language)
    image, _w, _h = _prepare_ocr_image(image_bytes)

    temp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as temp:
            temp_path = temp.name
            image.save(temp, format="PNG")

        proc = await asyncio.create_subprocess_exec(
            swift_bin,
            "-",
            temp_path,
            ",".join(ordered_langs),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout_bytes, stderr_bytes = await asyncio.wait_for(
            proc.communicate(_SWIFT_VISION_OCR_SCRIPT.encode("utf-8")),
            timeout=30.0,
        )
    finally:
        if temp_path:
            Path(temp_path).unlink(missing_ok=True)

    if proc.returncode != 0:
        err_msg = stderr_bytes.decode("utf-8", errors="replace").strip()[:300]
        raise RuntimeError(f"Apple Vision OCR 执行失败 (exit={proc.returncode}): {err_msg}")

    raw_out = stdout_bytes.decode("utf-8", errors="replace").strip()
    if not raw_out:
        raise RuntimeError("Apple Vision OCR 返回空结果")
    # 兼容 Swift 偶发日志前缀，取最后一行合法 JSON
    json_line = raw_out.splitlines()[-1].strip()
    parsed = json.loads(json_line)
    lines = _normalize_lines(parsed.get("lines"))

    return {
        "engine_language": primary_lang,
        "available_languages": list(MACOS_VISION_LANGUAGES),
        "lines": lines,
        "warning": warning,
    }


def _vlm_ocr_configured() -> bool:
    cfg = get_settings()
    provider = str(getattr(cfg, "vlm_provider", "offline") or "offline").strip().lower()
    if provider == "gemini":
        return usable_secret(str(getattr(cfg, "gemini_api_key", "") or ""))
    if provider == "openai":
        return usable_secret(str(getattr(cfg, "openai_api_key", "") or ""))
    if provider == "local":
        return bool(str(getattr(cfg, "local_vlm_base_url", "") or "").strip()) and bool(
            str(getattr(cfg, "local_vlm_model", "") or "").strip()
        )
    return False


async def _recognize_text_vlm(
    image_bytes: bytes,
    requested_language: str,
) -> dict[str, Any] | None:
    if not _vlm_ocr_configured():
        return None
    import httpx

    cfg = get_settings()
    provider = str(getattr(cfg, "vlm_provider", "offline") or "offline").strip().lower()
    image, _w, _h = _prepare_ocr_image(image_bytes)
    buf = BytesIO()
    image.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    instruction = (
        "Extract every visible text line from this image with normalized bounding boxes "
        "(x, y, width, height in [0, 1] relative to top-left). "
        'Return strict JSON only: {"lines":[{"text":"...","x":0.1,"y":0.1,"width":0.5,"height":0.08}]}'
    )
    try:
        if provider in {"openai", "local"}:
            base_url = (
                cfg.local_vlm_base_url if provider == "local" else cfg.openai_base_url
            ).rstrip("/")
            api_key = cfg.local_vlm_api_key if provider == "local" else cfg.openai_api_key
            model = cfg.local_vlm_qa_model if provider == "local" else cfg.openai_qa_model
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    f"{base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {api_key}"},
                    json={
                        "model": model,
                        "temperature": 0.0,
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": instruction},
                            {
                                "role": "user",
                                "content": [
                                    {"type": "text", "text": f"language hint: {requested_language}"},
                                    {
                                        "type": "image_url",
                                        "image_url": {"url": f"data:image/png;base64,{b64}"},
                                    },
                                ],
                            },
                        ],
                    },
                )
                resp.raise_for_status()
                raw = resp.json()["choices"][0]["message"]["content"]
        elif provider == "gemini":
            from google import genai
            from google.genai import types

            client = genai.Client(api_key=cfg.gemini_api_key)
            resp = await client.aio.models.generate_content(
                model=cfg.vlm_qa_model,
                contents=[
                    types.Part.from_bytes(data=buf.getvalue(), mime_type="image/png"),
                    f"language hint: {requested_language}",
                ],
                config=types.GenerateContentConfig(
                    system_instruction=instruction,
                    response_mime_type="application/json",
                    temperature=0.0,
                ),
            )
            raw = resp.text or "{}"
        else:
            return None
        parsed = json.loads(raw)
        lines = _normalize_lines(parsed.get("lines"))
        return {
            "engine_language": f"vlm:{provider}",
            "available_languages": list(MACOS_VISION_LANGUAGES),
            "lines": lines,
            "warning": "",
        }
    except Exception as exc:
        logger.warning("VLM OCR fallback failed: %s", exc)
        return None


def _graceful_fallback(reason: str) -> dict[str, Any]:
    return {
        "engine_language": "fallback",
        "available_languages": [],
        "lines": [],
        "warning": reason,
    }


async def recognize_text(
    image_bytes: bytes,
    requested_language: str = "auto",
) -> dict[str, Any]:
    """识别图片中的可见文字并返回归一化坐标框；任何平台下均不会因缺失原生 OCR 引擎而返回 501 崩溃。"""
    if sys.platform == "win32":
        try:
            return await _recognize_text_windows(image_bytes, requested_language)
        except Exception as exc:
            logger.warning("Windows WinRT OCR unavailable: %s", exc)
            vlm_res = await _recognize_text_vlm(image_bytes, requested_language)
            if vlm_res is not None:
                return vlm_res
            return _graceful_fallback(f"Windows OCR 引擎暂不可用（{exc}），请安装系统语言包或配置在线 VLM。")

    if sys.platform == "darwin":
        try:
            return await _recognize_text_macos_vision(image_bytes, requested_language)
        except Exception as exc:
            logger.warning("macOS Apple Vision OCR unavailable: %s", exc)
            vlm_res = await _recognize_text_vlm(image_bytes, requested_language)
            if vlm_res is not None:
                return vlm_res
            return _graceful_fallback(
                f"Apple Vision OCR 暂不可用（{exc}），可配置在线 VLM 或在画布中直接编辑/遮盖文字层。"
            )

    # Linux or other platforms: try configured VLM OCR, else graceful non-501 fallback
    vlm_res = await _recognize_text_vlm(image_bytes, requested_language)
    if vlm_res is not None:
        return vlm_res
    return _graceful_fallback(
        "当前 Linux 运行环境未启用本地 OCR，可配置在线多模态 VLM（Gemini / OpenAI / Local）或直接在画布添加文字层。"
    )
