# Cursor / Windsurf 分模块研发投喂手册（4 周极速落地版）

使用方法：将本工程解压后在 Cursor 或 Windsurf 中打开（根目录 `.cursorrules` 会被自动加载为全局系统约束），按以下 4 个里程碑顺序将对应 Prompt 粘贴进 **Composer / Cascade (Agent 模式)** 即可逐步生成完整生产级代码。

---

## 第 1 周：纯净工程底座 + ComfyUI 参数化引擎

### Prompt 1.1 — 初始化数据库迁移与种子数据
> 请读取 `@backend/app/models.py`、`@backend/app/database.py` 和 `@backend/app/config.py`，为工程接入 `Alembic` 异步数据库迁移配置（支持 `postgresql+asyncpg`），并编写一个 `backend/scripts/seed_defaults.py` 脚本：预置 2 套典型跨境电商品牌基因（极简北欧家居风、暗调金属科技风 `BrandPreset`）以及 3 套标准 `LayoutTemplate`（左侧 40% 留白主图模板、右侧 38% 留白场景图模板、顶部 25% 留白微距细节图模板，包含完整 `konva_schema` 字号、字重与对齐配置）。

### Prompt 1.2 — 完善 ComfyUI 资产上传与 RunningHub/本地双模式适配器
> 请读取 `@backend/app/services/comfy_client.py` 与 `@backend/app/comfy/workflows/` 下的 4 个模板文件，扩展 `ComfyUIClient`：
> 1. 新增本地/自建模式下通过 `/upload/image` 上传货源透明底图和品牌 Moodboard 参考图的能力；
> 2. 新增 `ServerlessComfyAdapter`（兼容 RunningHub / ComfyDeploy REST API），根据环境变量 `COMFYUI_MODE=local|serverless` 自动切换执行器；
> 3. 为 ComfyUI 生成完的结果图片增加自动转存 MinIO/S3 (`boto3` / `aioboto3`) 的流水线，返回持久化公网/内网 URL，并编写 `pytest` 单元测试模拟参数注入与节点覆盖校验。

---

## 第 2 周：VLM 策划/质检大脑 + ARQ 状态机闭环

### Prompt 2.1 — 竞品拉片 + BiRefNet 预处理与结构化策划链路
> 请基于 `@backend/app/services/vlm_planner.py` 与 `@backend/app/worker.py`，补齐 SKU 创建后的预处理流水线：
> 1. 支持多图输入（将 `source_images` 货源原图与 `competitor_images` 竞品图转为多模态 Part 传入 Gemini 2.5 Pro / GPT-4o）；
> 2. 严格使用 Pydantic `SkuVisualPlan` Structured Outputs，校验必须精确产出 10 个子任务（1 `main` + 4 `scene` + 3 `detail` + 2 `video`），且自动检查 `positive_prompt` 中不包含引号文案或 `text/logo/watermark` 字样；
> 3. 调用 `@backend/app/services/topology.py` 自动构建初始 13 节点拓扑存入 `SkuProject.canvas_json`，并将 8 个图片任务推入 ARQ，2 个视频任务置为 `PAUSED_FOR_APPROVAL`。

### Prompt 2.2 — VLM 自动质检打分与微调重试闭环
> 请强化 `@backend/app/worker.py` 中的 `execute_render_task` 与 `evaluate_render_qa`：
> 1. 将「货源原图 + 本次出图」双图送入 `gemini-2.5-flash`，从「产品几何保真度（4分）、光影融合自然度（3分）、留白区干净无乱码文字（3分）」三个维度输出结构化 `QACheckResult`；
> 2. 当 `qa_score < 7.5` 且 `retry_count < 2` 时，自动更换随机 `seed`，并将上一次 `qa_feedback` 中的缺陷词追加进本次 `negative_prompt` 后重新入队；
> 3. 每次状态变更（`RENDERING` / `QA_CHECK` / `COMPLETED` / `FAILED`）必须通过 `@backend/app/realtime.py` 发送 Redis Pub/Sub 消息。

---

## 第 3 周：前端双视图（SKU 批量矩阵看板 + React Flow 节点画布）

### Prompt 3.1 — TanStack Table 类 Excel 批量矩阵看板（视图一）
> 请读取 `@frontend/src/types/domain.ts` 与 `@frontend/src/store/useStudioStore.ts`，在 `frontend/src/components/MatrixBoard/` 下实现默认首页矩阵看板：
> 1. 使用 `@tanstack/react-table` 渲染固定列：`SKU 信息 | 货源原图 | 主图 | 场景 1~4 | 细节 1~3 | 视频 1~2`；
> 2. 每个单元格从 Zustand `renderTasksById` 订阅状态：`RENDERING/QA_CHECK` 显示脉冲进度环，完成后显示缩略图与右上角质检角标（`>=8.0` 翠绿、`7.5~7.9` 琥珀、`<7.5` 绯红告警气泡展示 `qa_feedback`）；
> 3. 顶部工具栏实现：批量拖拽文件夹自动按子目录名建 SKU、一键切换绑定 `BrandPreset`、仅重跑全部 `FAILED` 格、勾选高分场景图后点击「批量转视频」（调用 `/api/skus/{id}/approve-videos`）。

### Prompt 3.2 — TapNow 风格暗色极简 React Flow 节点画布（视图二）
> 请基于 `@frontend/src/utils/connectionGuard.ts`，在 `frontend/src/components/NodePipeline/` 下实现单品节点流水线视图：
> 1. 自定义 4 类暗色毛玻璃节点卡片：`SourceNode`（货源/抠图/竞品预览，蓝色 `image` 输出口）、`BrandNode`（色板色块 + 色温焦段标签，琥珀色 `brand` 输出口）、`PlannerNode`（展示竞品拉片摘要，紫色 `plan` 输出口）、`RenderNode`（实时读取 `useStudioStore` 中对应 `node_id` 的任务状态、提示词、留白方位与单点重跑按钮）；
> 2. 挂载 `isValidConnection` 严格拦截跨类型错连，拖拽节点结束后防抖 500ms 调用 `PATCH /api/skus/{id}/canvas` 仅保存坐标与连线拓扑。

---

## 第 4 周：Konva 局部涂抹精修 + 无损多语种排版导出

> 当前落地补充：默认精修入口已收敛到 `frontend/src/components/UnifiedKonvaWorkbench.tsx`，复用 `DetailEditor/KonvaStudioModal.tsx` 的同一 Konva Stage；`StudioComposerView.tsx` 作为可切换的高级双画板增强模式保留。多语种预设已覆盖英、中、日、法、德、阿、俄。

### Prompt 4.1 — 双击生成图弹出局部重绘与详情排版台（视图三）
> 请基于 `@frontend/src/components/DetailEditor/KonvaStudioModal.tsx` 完善视图三弹窗工作台：
> 1. 画布底层等比渲染高清生成图，切换「局部精修画笔」模式时启用中层半透明红色涂抹轨迹记录，支持画笔粗细调节、撤销与导出黑白二值 Mask PNG 提交局部 Inpaint 任务；
> 2. 切换「无损文字排版」模式时，根据任务 `safe_area`（`left`/`right`/`top`/`bottom`）与 `LayoutTemplate.konva_schema` 自动计算安全区文本框坐标，注入 `overlay_copy_title` 与 `overlay_copy_sub`，支持自由拖拽缩放、双击原地编辑文案、读取品牌主色/强调色；
> 3. 顶部提供「一键多语种译制（中 / EN / 日本語 / Deutsch）」调用后端翻译接口替换文字图层而不重跑底图，以及「导出无损 2x 高清 PNG / 整套 SKU 打包 ZIP」功能。
