"""渲染前的确定性提示词规则。

模型（尤其 15B 本地模型）会把品牌基因里的 camera_lens 原样抄进每个分镜，
导致主图被写成微距特写。这里在**渲染前**按任务类型强制改写焦段，
不依赖模型是否遵守提示词。
"""
from __future__ import annotations

import re
from typing import Any

LENS_BY_TYPE = {
    "main": "50mm lens at f/8, full product in frame, centered product hero shot",
    "scene": "35mm lens at f/4, product clearly visible inside a real-life scene",
    "detail": "100mm macro lens at f/5.6, material and craft detail",
    "video": "35mm cinematic lens",
}

# 连 f 值一起吃掉，避免 "85mm f/2.8" 被截成 ".8"
_MM = re.compile(r"\b\d{2,3}\s?mm\b(\s*f/\d+(?:\.\d+)?)?", re.IGNORECASE)
_FSTOP = re.compile(r"\bf/\d+(?:\.\d+)?\b", re.IGNORECASE)
_MACRO = re.compile(r"\bmacro\b[^,;.]*", re.IGNORECASE)


def fix_lens(prompt: str, task_type: str | None) -> str:
    """移除任意焦段/macro 描述，再按任务类型补上正确镜头。"""
    if not isinstance(prompt, str) or not prompt.strip():
        return prompt
    key = (task_type or "main").strip().lower()
    cleaned = _MM.sub("", prompt)
    cleaned = _FSTOP.sub("", cleaned)
    if key in ("main", "scene"):
        # 主图/场景不要微距，避免浅景深把主体拍虚
        cleaned = _MACRO.sub("", cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned)
    cleaned = re.sub(r"\s*,\s*,+", ", ", cleaned).strip(" ,;.")
    lens = LENS_BY_TYPE.get(key, LENS_BY_TYPE["main"])
    return f"{cleaned}, {lens}" if cleaned else lens


def apply_to_payload(payload: dict[str, Any], task_type: str | None) -> dict[str, Any]:
    """就地修正 prompt_payload 里的正向提示词。"""
    if isinstance(payload, dict) and payload.get("positive_prompt"):
        payload["positive_prompt"] = fix_lens(str(payload["positive_prompt"]), task_type)
    return payload
