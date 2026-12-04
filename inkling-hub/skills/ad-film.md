---
name: 广告片分镜
description: 把一句产品卖点拆成 15/30 秒广告片分镜，并逐镜用图生视频产出
when: 广告片, 短视频, 分镜, TVC, 宣传片, ad film, 视频广告
---

# 广告片分镜

## 先问清楚

1. 产品与唯一核心卖点（一句话）。
2. 时长：15s 或 30s；画幅：9:16 或 16:9。
3. 平台：抖音 / TikTok / YouTube / 亚马逊视频。
4. 调性：干净产品 / 电影感 / 生活纪实。
5. 有没有现成产品图作为首帧。

确认后输出分镜表格（镜号、时长、画面、运镜、字幕点），用户确认再生成。

## 15 秒结构

| 镜 | 时长 | 内容 | 运镜提示词 |
|---|---|---|---|
| 1 | 3s | 产品特写开场 | slow push-in, macro detail, soft rim light |
| 2 | 4s | 使用场景 | handheld follow, natural light, shallow focus |
| 3 | 4s | 卖点演示 | locked-off, product rotates slowly, studio light |
| 4 | 4s | 品牌收尾 | slow pull-back, logo space on clean background |

## 生成方式

1. 先出首帧静图（generate_image，16:9 或 9:16）；
2. 再用 generate_video 以该图为首帧，提示词写运镜与节奏（24fps、时长、不要文字）；
3. 逐镜预览，满意的镜头把提示词 save_recipe 存成「广告-镜头N-产品」。

## 规则

- 每镜只用一种运镜；不要在一个提示词里塞多个动作。
- 字幕与旁白后期加，不要要求模型生成文字。
- 用户认可整条片后，把四镜提示词一起存为配方，命名「广告-<产品>-15s」。
