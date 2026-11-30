from __future__ import annotations


_RATIOS = {
    "1:1": 1.0,
    "4:3": 4 / 3,
    "3:4": 3 / 4,
    "16:9": 16 / 9,
    "9:16": 9 / 16,
}


def _multiple_of_8(value: float) -> int:
    return max(8, int(round(value / 8)) * 8)


def outpaint_plan(
    source_width: int,
    source_height: int,
    target_ratio: str,
) -> dict[str, int]:
    """Scale one axis to 768 and return even padding for the target ratio."""
    if target_ratio not in _RATIOS:
        raise ValueError("不支持的扩图比例")
    source_width = max(1, int(source_width))
    source_height = max(1, int(source_height))
    source_ratio = source_width / source_height
    target = _RATIOS[target_ratio]

    if abs(source_ratio - target) / target < 0.005:
        base_width = _multiple_of_8(768 * source_ratio) if source_ratio >= 1 else 768
        base_height = _multiple_of_8(768 / source_ratio) if source_ratio < 1 else 768
    elif source_ratio < target:
        base_height = 768
        base_width = _multiple_of_8(base_height * source_ratio)
    else:
        base_width = 768
        base_height = _multiple_of_8(base_width / source_ratio)

    if source_ratio < target:
        total_width = _multiple_of_8(base_height * target)
        total_width = max(base_width + 16, total_width)
        remaining = total_width - base_width
        left = (remaining // 16) * 8
        right = remaining - left
        top = 0
        bottom = 0
    else:
        total_height = _multiple_of_8(base_width / target)
        total_height = max(base_height + 16, total_height)
        remaining = total_height - base_height
        top = (remaining // 16) * 8
        bottom = remaining - top
        left = 0
        right = 0

    return {
        "base_width": base_width,
        "base_height": base_height,
        "left": left,
        "top": top,
        "right": right,
        "bottom": bottom,
        "output_width": base_width + left + right,
        "output_height": base_height + top + bottom,
    }
