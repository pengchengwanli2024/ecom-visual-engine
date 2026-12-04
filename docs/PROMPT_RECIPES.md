# 提示词配方与 Lovart 式技能

目标：从自然语言多轮对话确认需求 → 出图/出视频 → 用户认可后把**最终提示词**存成配方 → 下次直接复用，越用越准。

## 数据模型

`prompt_recipes`：id / user_id / name / kind(image|video) / style / spec(JSON 需求摘要) / prompt(最终英文提示词) / params(width,height,steps,seed) / rating / uses / approved。

## 闭环

1. 用户描述需求，助手按技能清单追问（品类、卖点、调性、张数/时长、画幅、参考图）；
2. 助手给出拍摄/分镜表格，用户确认；
3. 先小图预览（512 / 2 步），确认构图后上 1024 / 6 步；
4. 用户认可 → `save_recipe` 存配方；
5. 下次说「用<配方名>出图」→ 走 `recipe_image`，**不重新扩写**，提示词逐字复用。

## 接口

- `GET /api/recipes`、`POST /api/recipes`、`POST /api/recipes/{id}/rate`、`DELETE /api/recipes/{id}`；
- `POST /v1/tools/recipe_save`、`GET /v1/tools/recipe_list`、`POST /v1/tools/recipe_image`（插件用）；
- 代理工具：`save_recipe`、`generate_image(recipe=...)`；
- 提示词扩写时，`prompt_examples` 会**优先**带出已认可配方作为示例。

## 技能

- `skills/amazon-image-set.md`：七张图（主图/场景/卖点×2/细节/尺寸/对比）+ 白底规范 + 逐张确认；
- `skills/ad-film.md`：15/30 秒四镜结构 + 运镜提示词 + 首帧生视频流程。

## 已验证

- 保存「亚马逊-主图-咖啡杯」→ `recipe_image` 出图，`prompt_used` 与配方逐字一致，`uses` 从 0 → 1；
- 样张：`inkling-hub/screenshots/recipe-sample.png`（512/2 步，白底杯子）。

## 下一步

1. 配方评分/收藏 UI（当前只有接口）；
2. 套装批量：一次生成 7 张并逐张确认；
3. 广告片：首帧 → i2v 四镜串起来；
4. 用 Inkling 做「需求确认」多轮对话的端到端录制。

## 套装批量（亚马逊七图）

1. `POST /api/sets {name, product, style}` → 生成 7 个 slot：main / lifestyle / feature_a / feature_b / detail / size / comparison，每个带独立提示词模板；
2. `POST /api/sets/{id}/generate {slots[], width, height, steps}` → 逐张生成并补 url；
3. `POST /api/sets/{id}/approve {slot}` → 标记认可，并自动把该张提示词存成配方 `套装-<套装名>-<slot>`；
4. `GET /api/sets`、`GET /api/sets/{id}`、`DELETE /api/sets/{id}`。

原生工具：`image_set_plan`、`image_set_generate`、`image_set_approve`（DSH 插件已注册，共 14 个工具）。

### 实测（512×512 / 2 步，快检）

```
PLAN 7 main,lifestyle,feature_a,feature_b,detail,size,comparison
GEN main:ok lifestyle:ok
APPROVE recipe: 套装-亚马逊咖啡杯套装-main
RECIPES 1 套装-亚马逊咖啡杯套装-main
```

样张：`inkling-hub/screenshots/set-main.png`（白底主图）、`set-lifestyle.png`（窗边场景图）。

## 广告片流水线

1. `POST /api/films {name, product, aspect}` → 四镜分镜：开场特写 / 使用场景 / 卖点演示 / 品牌收尾（每镜含首帧提示词 + 运镜提示词）；
2. `POST /api/films/{id}/generate {shots:[idx], size}` → 逐镜：先出首帧静图（t2i），再以该图为首帧做 i2v；
3. `POST /api/films/{id}/concat` → ffmpeg concat 合成 mp4（libx264 / 24fps / yuv420p）；
4. 支持 `GET /api/films`、`GET /api/films/{id}`、`DELETE /api/films/{id}`。

原生工具：`film_plan`、`film_generate`、`film_concat`（DSH 插件已注册，共 17 个工具）。

### 实测

```
PLAN 4 0:开场特写 1:使用场景 2:卖点演示 3:品牌收尾
SHOT {idx:0, image_url:...png, clip_url:...mp4}
FILM /api/uploads/film-ba9636ab...mp4（5.2s，一次合成成功）
```

产物：`inkling-hub/screenshots/ad-film.mp4`、`film-frame.png`（开场特写帧）。

## 平台技能（2026-12-02 新增）

- **Ozon**：3:4 主图（900×1200+，白/浅灰底，产品占比 ≥70%，无水印无文字）+ 场景/卖点/细节/尺寸五图；俄语文案后期叠加。
- **TikTok**：9:16 UGC 五镜（钩子 2s / 痛点 4s / 产品 6s / 证明 6s / CTA 7s），一镜一动作，文字后期加，首帧 t2i → i2v。

## 多轮对话实测（2026-12-02）

- 纯对话入口（`/api/chat`）：Inkling 的追问质量很好（6 个确认问题、给出脚本表），但不调用工具，会自称“没有出图工具”。
- Agent 入口（`/api/agent`）：工具循环能跑（出现 `search` / `skill` 步骤），但模型对 JSON 动作协议不稳定——第二轮只 `skill` 后就中断，第三轮开始否认有出图工具。
- 结论：**确认环节可以直接用对话模型，执行环节不能依赖模型的工具调用**。下一步改为「确定性导演」：模型只负责把已确认需求输出成 JSON 规格（JSON 模式已验证稳定），由服务端按规格调 ComfyUI 执行。

## 确定性导演（2026-12-02 实现）

问题：Inkling 追问质量高，但结构化工具调用不稳定（会否认有出图工具、JSON 动作中断）。

方案：对话只负责确认，执行改由服务端完成。

1. `POST /api/chat` 进入时先调 `maybe_director`；
2. 把用户输入交给 **JSON 模式**模型（`response_format=json_object`）产出规格：`{intent, kind, product, platform, style, quick, slots, shots, prompt, questions}`；
3. 规格存入 `design_drafts`，回复「需求理解 + 确认问题」；
4. 用户说「可以/开始/确认」→ 服务端按规格直接调 ComfyUI：单图 / 套装（`SET_SLOTS`）/ 广告片（`FILM_SHOTS`），不依赖模型发工具调用；
5. 用户说「记住，叫 <名字>」→ 服务端把刚生成的提示词存成配方。

### 实测（真实三回合）

```
T1 我理解的需求：类型套装 / 产品白色陶瓷咖啡杯 / 平台 amazon / 图位 main,lifestyle
   确认问题：几张图？纯白还是浅灰？要不要细节特写？
T2 套装「AMAZON套装」已生成 2 张：main / lifestyle（图片链接）
T3 已记住配方「亚马逊-主图-咖啡杯」
RECIPES ["亚马逊-主图-咖啡杯"]
```

样张：`screenshots/director-main.png`（1024 白底主图）、`director-lifestyle.png`（窗边办公场景）。

### 待补

- 套装「全部 7 张」与广告片「合成」关键字（现在默认快检 2 张 / 1 镜）；
- 多图逐张认可（现在存第一张的配方）；
- Hub 界面的「我的配方 / 套装 / 广告片」入口。

### 全量套装与逐张认可（已实现）

- 用户说「全部 / 7 张 / 七张」→ 导演按 7 个 slot 全量生成；
- 「第 N 张可以，记住，叫 <名字>」→ 只认可第 N 张，并用该张的提示词存配方。

实测（Ozon 咖啡杯，512 快检）：

```
T2_IMAGES 7    # main/lifestyle/feature_a/feature_b/detail/size/comparison
T3 已把第 1 张（main）存成配方「Ozon-主图-咖啡杯」
RECIPES ["Ozon-主图-咖啡杯"]
```

样张：`screenshots/ozon-main.png`、`ozon-lifestyle.png`、`ozon-feature-a.png`。
