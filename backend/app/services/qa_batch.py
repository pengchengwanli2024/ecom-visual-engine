"""批量视觉质检（**仅用于统计/复检，不得用于通过判定**）。

实测（本机 32B 本地模型，同一组 3 张图）：
  逐张 162.8s → [7.8, 9.0, 9.0]
  批量 100.7s → [7.1, 7.0, 7.0]

结论：批量确实快 1.62 倍，但分数系统性偏低 1–2 分——多图并排会让模型判断变保守。
若拿它做 pass/fail，会制造假拦截，因此**在线判定仍走 evaluate_render_qa 逐张评估**。
本模块只适合离线复检、趋势统计等不需要与在线分数对齐的场景。
"""
from __future__ import annotations

import base64
import json
import re
from io import BytesIO
from typing import Any

from PIL import Image

from app.config import get_settings
from app.services.vlm_planner import (
    QACheckResult,
    _compatible_json,
    _load_qa_image,
    _local_pixel_qa,
    _parse_local_qa_response,
)

PANEL = 300


async def _grid(urls: list[str]) -> str | None:
    canvas = Image.new("RGB", (PANEL * len(urls), PANEL), "white")
    for i, url in enumerate(urls):
        img = await _load_qa_image(url)
        if img is None:
            return None
        copy = img.copy()
        copy.thumbnail((PANEL - 10, PANEL - 10), Image.Resampling.LANCZOS)
        canvas.paste(copy, (i * PANEL + (PANEL - copy.width) // 2,
                            (PANEL - copy.height) // 2))
    buf = BytesIO()
    canvas.save(buf, format="JPEG", quality=84)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def _parse_items(raw: str, n: int) -> list[dict[str, Any]]:
    match = re.search(r"\{.*\}", raw, re.DOTALL)
    if not match:
        return []
    try:
        data = json.loads(match.group(0))
    except Exception:
        return []
    items = data.get("items")
    if not isinstance(items, list):
        return []
    out: list[dict[str, Any]] = []
    for idx in range(n):
        row = next((r for r in items if int(r.get("index", -1)) == idx), None)
        out.append(row or {})
    return out


async def evaluate_batch(
    items: list[dict[str, Any]],
) -> list[QACheckResult | None]:
    """items: [{generated_image_url, source_image_url?, safe_area?, aspect_ratio?}]

    返回与输入等长的结果；视觉部分失败时回退为「仅像素」结果。
    """
    if not items:
        return []
    settings = get_settings()
    urls = [str(it["generated_image_url"]) for it in items]
    data = await _grid(urls)
    visual_rows: list[dict[str, Any]] = []
    if data:
        instruction = (
            f"There are {len(urls)} product images side by side, numbered 0..{len(urls)-1} "
            "left to right. For EACH image score geometry 0-4, lighting 0-3, "
            "safe-area cleanliness 0-3. Return strict JSON: "
            '{"items":[{"index":0,"geometry":3,"lighting":2,"safe":3,'
            '"feedback":"简短中文"}, ...]}'
        )
        try:
            raw = await _compatible_json(
                base_url=settings.local_vlm_base_url,
                api_key=settings.local_vlm_api_key or "local",
                model=settings.local_vlm_qa_model,
                system="You are a strict ecommerce product-image QA inspector.",
                text=instruction,
                image_urls=[data],
                supports_images=True,
                json_mode=True,
                timeout_seconds=300.0,
            )
            visual_rows = _parse_items(raw, len(urls))
        except Exception:
            visual_rows = []

    results: list[QACheckResult | None] = []
    for i, it in enumerate(items):
        row = visual_rows[i] if i < len(visual_rows) else {}
        visual = QACheckResult(
            geometry_fidelity=float(row.get("geometry", 0) or 0),
            lighting_blend=float(row.get("lighting", 0) or 0),
            safe_area_cleanliness=float(row.get("safe", 0) or 0),
            qa_feedback=str(row.get("feedback") or ""),
        )
        pixel = await _local_pixel_qa(
            it.get("source_image_url"),
            str(it["generated_image_url"]),
            str(it.get("safe_area") or "none"),
            str(it.get("aspect_ratio") or ""),
        )
        if not row:
            # 视觉失败：退回像素结果，并在反馈里标注
            results.append(QACheckResult(
                geometry_fidelity=pixel.geometry_fidelity,
                lighting_blend=pixel.lighting_blend,
                safe_area_cleanliness=pixel.safe_area_cleanliness,
                qa_feedback=f"像素质检：{pixel.qa_feedback}",
            ))
            continue
        results.append(QACheckResult(
            geometry_fidelity=round(pixel.geometry_fidelity * 0.65 + visual.geometry_fidelity * 0.35, 2),
            lighting_blend=round(pixel.lighting_blend * 0.65 + visual.lighting_blend * 0.35, 2),
            safe_area_cleanliness=round(pixel.safe_area_cleanliness * 0.65 + visual.safe_area_cleanliness * 0.35, 2),
            qa_feedback=(f"视觉：{visual.qa_feedback}；像素：{pixel.qa_feedback}")[:1400],
        ))
    return results
