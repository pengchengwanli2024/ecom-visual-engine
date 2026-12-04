---
name: Ozon 产品图套装
description: 按 Ozon 平台规范规划 3:4 主图、场景图、卖点图、细节图和尺寸图，并逐张生成确认
when: Ozon, 奥宗, 俄罗斯, OZON, 俄语详情页, ozon listing
---

# Ozon 产品图套装

## 先问清楚

1. 产品与关键卖点（3 个以内）、材质、颜色。
2. 类目（服饰/3C/家居的规范不同）。
3. 是否需要俄语卖点文字（文字一律后期加，不要让模型画）。
4. 主图背景：白底还是浅灰（Ozon 主图要求纯净浅色背景，产品占比 ≥ 70%）。
5. 需要几张，默认 5 张。

## Ozon 规范要点

- 主图比例 **3:4**，建议 900×1200 以上，白/浅灰背景，无水印、无文字、无边框。
- 整套最多 10 张：主图、场景图、卖点图、细节图、尺寸图、包装图。
- 图中不能出现竞品 logo、联系方式、促销角标。
- 俄语文案后期叠加，字体用 Cyrillic 兼容字体。

## 五张图提示词骨架

统一后缀：commercial product photography, 3:4 composition, clean background, no text, no watermark, 8k, sharp focus。

1. **主图**：{product} centered on pure white background, soft studio light, subtle shadow, product fills 80% of frame, e-commerce hero shot。
2. **场景图**：{product} in a real Russian home / office setting, natural window light, lifestyle storytelling, shallow depth of field。
3. **卖点图**：close-up of the key feature of {product}, directional light, clean neutral background, space on the left for Russian callouts。
4. **细节图**：extreme macro of material texture and stitching, raking light, high detail。
5. **尺寸图**：{product} on a light surface with a minimalist measuring reference, top-down composition, clean space for dimension numbers。

## 流程

1. 先给编排表（每张的构图/卖点/文字要点），等用户确认；
2. 512 小图快检 → 1024 正式；
3. 用户认可某张 → save_recipe，命名「Ozon-主图-<产品>」；
4. 下次「用 Ozon-主图-咖啡杯出图」直接复用。
