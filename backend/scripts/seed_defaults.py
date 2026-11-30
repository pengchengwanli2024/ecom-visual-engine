"""预置品牌基因与 Konva 排版模板。在 backend 目录执行：python -m scripts.seed_defaults"""

import asyncio
from typing import Any

from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.models import BrandPreset, LayoutTemplate
from app.schemas import ColorPalette

BRAND_SEEDS: list[dict[str, Any]] = [
    {
        "name": "极简北欧家居风",
        "color_palette": {"primary": "#2F3E34", "accent": "#C4A574", "bg": "#F3EFE7"},
        "lighting_style": "soft north window daylight, 5200K, airy linen shadows",
        "camera_lens": "50mm f/2.8",
        "negative_prompts": "text, watermark, logo, letters, digits, warped geometry, extra limbs",
        "moodboard_urls": [],
    },
    {
        "name": "暗调金属科技风",
        "color_palette": {"primary": "#0E1116", "accent": "#6EE7F9", "bg": "#1A1F27"},
        "lighting_style": "low-key rim light, 4300K, brushed metal reflections",
        "camera_lens": "85mm f/1.8",
        "negative_prompts": "text, watermark, logo, letters, digits, plastic shine, warped geometry",
        "moodboard_urls": [],
    },
]

LAYOUT_SEEDS: list[dict[str, Any]] = [
    {
        "name": "左侧 40% 留白主图模板",
        "safe_area_box": {"side": "left", "ratio": 0.40, "x": 24, "y": 36, "width": 256, "height": 568},
        "konva_schema": {
            "canvas": {"width": 640, "height": 640},
            "safe_area": {"side": "left", "ratio": 0.40, "x": 24, "y": 36, "width": 256, "height": 568},
            "title": {"fontSize": 34, "fontWeight": 700, "align": "left"},
            "subtitle": {"fontSize": 16, "fontWeight": 500, "align": "left"},
        },
    },
    {
        "name": "右侧 38% 留白场景图模板",
        "safe_area_box": {"side": "right", "ratio": 0.38, "x": 372, "y": 48, "width": 243, "height": 544},
        "konva_schema": {
            "canvas": {"width": 640, "height": 640},
            "safe_area": {"side": "right", "ratio": 0.38, "x": 372, "y": 48, "width": 243, "height": 544},
            "title": {"fontSize": 30, "fontWeight": 700, "align": "left"},
            "subtitle": {"fontSize": 15, "fontWeight": 500, "align": "left"},
        },
    },
    {
        "name": "顶部 25% 留白微距细节图模板",
        "safe_area_box": {"side": "top", "ratio": 0.25, "x": 40, "y": 28, "width": 560, "height": 160},
        "konva_schema": {
            "canvas": {"width": 640, "height": 640},
            "safe_area": {"side": "top", "ratio": 0.25, "x": 40, "y": 28, "width": 560, "height": 160},
            "title": {"fontSize": 28, "fontWeight": 650, "align": "left"},
            "subtitle": {"fontSize": 15, "fontWeight": 500, "align": "left"},
        },
    },
]


async def seed() -> None:
    async with AsyncSessionLocal() as session:
        for item in BRAND_SEEDS:
            ColorPalette.model_validate(item["color_palette"])
            res = await session.execute(select(BrandPreset).where(BrandPreset.name == item["name"]))
            row = res.scalar_one_or_none()
            if row is None:
                session.add(BrandPreset(**item))
            else:
                for key, value in item.items():
                    setattr(row, key, value)
        for item in LAYOUT_SEEDS:
            res = await session.execute(select(LayoutTemplate).where(LayoutTemplate.name == item["name"]))
            row = res.scalar_one_or_none()
            if row is None:
                session.add(LayoutTemplate(**item))
            else:
                for key, value in item.items():
                    setattr(row, key, value)
        await session.commit()
    print(f"seeded brands={len(BRAND_SEEDS)} layouts={len(LAYOUT_SEEDS)}")


def main() -> None:
    asyncio.run(seed())


if __name__ == "__main__":
    main()
