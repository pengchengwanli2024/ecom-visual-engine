---
name: TikTok 带货短视频
description: 9:16 竖屏 UGC 风格带货视频，按钩子-痛点-产品-证明-CTA 结构逐镜生成并合成
when: TikTok, 抖音, 短视频, 带货视频, TikTok Shop, 竖屏视频, UGC
---

# TikTok 带货短视频

## 先问清楚

1. 产品与唯一卖点（一句话）。
2. 时长：15s 或 25s；目标市场（欧美 / 东南亚 / 俄罗斯）。
3. 出镜方式：纯产品特写（无人）还是有人手持使用（UGC 感）。
4. 现有素材：有没有产品图可做首帧。
5. 音轨：是否需要预留配音/字幕。

## 结构（25 秒版）

| 镜 | 时长 | 内容 | 图生视频提示词 |
|---|---|---|---|
| 1 | 2s | 钩子：问题/反差 | fast zoom-in on product, energetic, vertical 9:16, no text |
| 2 | 4s | 痛点场景 | handheld shot of the problem situation, natural light, UGC style |
| 3 | 6s | 产品出现并解决 | product being used, smooth handheld follow, warm light |
| 4 | 6s | 证明/细节 | macro detail of the product feature, slow push-in |
| 5 | 7s | CTA 收尾 | product on clean background, slow pull-back, space for captions |

## 提示词规则

- 每条视频提示词开头写 vertical 9:16, UGC style, smartphone footage look。
- 一镜一个动作，不要同时运镜+旋转+缩放。
- 字幕、价格、CTA 文字后期加；不要让模型生成文字。
- 首帧用 generate_image（9:16），再 generate_video 做 i2v。

## 流程

1. 先出分镜表给用户确认；
2. 逐镜生成首帧 + 视频，每镜预览；
3. 认可后 film_concat 合成（或按镜号拼接）；
4. 满意的分镜提示词 save_recipe，命名「TikTok-钩子-<产品>」。
