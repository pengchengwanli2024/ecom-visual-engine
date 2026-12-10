# EcomFlow Studio — 跨境电商 AI 视觉批量生产与节点编排系统（纯净协议版）

> 产品需求、实现状态和剩余优先级见
> [`PRODUCT_REQUIREMENTS_AUDIT.md`](./PRODUCT_REQUIREMENTS_AUDIT.md)。

## 一键快速启动（Linux 服务器 / macOS / Windows）

- **Linux 服务器 / macOS（Docker Compose）**：
  ```bash
  bash scripts/quickstart.sh
  # 自定义端口：ECOMFLOW_LOCAL_PORT=8080 bash scripts/quickstart.sh
  ```
- **Windows（PowerShell + Docker Desktop Linux 模式）**：
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\quickstart.ps1
  # 需局域网/手机访问时加 -Lan：.\scripts\quickstart.ps1 -Lan
  ```
- 启动后会自动完成数据库迁移与默认品牌/排版模板初始化。首次打开页面设置管理员密码后，可在 **设置与管理 → 引擎与模型** 查看服务端实时运行状态、测试大模型与 ComfyUI 连通性，并按页面内置 `.env` 指引切换真实 AI 策划与出图。

本工程的后端与工作流执行逻辑是面向跨境电商视觉生产的重写实现，前端基于指定的 `jaaz-studio` 原型改造。运行时采用 MIT / Apache-2.0 前端依赖、FastAPI、PostgreSQL、Redis 与 ARQ，并通过 React Flow 和自定义 Python 节点执行器实现工作流；不将 Langflow、n8n、Dify 等参考产品表述为运行内核。可直接用 Docker Compose 启动完整栈，或配合根目录 `.cursorrules` 与 `CURSOR_WINDSURF_PLAYBOOK.md` 继续扩展。

## 四大架构修正落地清单

1. **纯净开源底座（零商业授权隐患）**：移除 `11cafe/jaaz` 源码依赖与 Electron 桌面壳耦合，直接采用 `Vite + React 18 + TanStack Table + @xyflow/react + Konva.js` 与 `FastAPI + SQLAlchemy 2.0 + ARQ` 构建。
2. **SQLAlchemy 2.0 原生异步模型**：全面采用 `DeclarativeBase`、`Mapped[T]`、`mapped_column()`、`asyncpg` 驱动与带时区的 `datetime.now(timezone.utc)`（见 `backend/app/models.py`）。
3. **单一状态源（Single Source of Truth）**：`render_tasks` 表作为矩阵看板与节点画布的唯一任务状态源；`sku_projects.canvas_json` 保存节点坐标、连线拓扑、节点配置和字段映射，但不缓存任务状态、QA 分数和输出 URL；工作流运行轨迹由 `workflow_runs` 持久化。视图三默认由一体化 `Konva.js` Stage 同时承载底图、涂抹蒙版与 `safe_area` 无损文字图层（见 `frontend/src/components/UnifiedKonvaWorkbench.tsx`）。
4. **Redis Pub/Sub 跨进程实时推送**：`ARQ Worker` 状态流转与质检打分通过 Redis `PUBLISH` 广播至 `ecom:task_events` 频道，`FastAPI` 生命周期后台协程订阅并实时分发给对应 WebSocket 客户端（见 `backend/app/realtime.py` 与 `backend/app/worker.py`）。

## 目录结构

```text
ecom-visual-engine/
├── .cursorrules                     # Cursor / Windsurf 全局架构红线与代码规范
├── CURSOR_WINDSURF_PLAYBOOK.md      # 4 周里程碑分模块 AI 编程投喂 Prompt 手册
├── docker-compose.yml               # PostgreSQL 16 + Redis 7 + MinIO + FastAPI + ARQ Worker
├── .env.example                     # 环境变量模板（含本地/云端 ComfyUI 并发配置）
├── backend/
│   ├── pyproject.toml               # Python >= 3.11 依赖声明
│   ├── Dockerfile
│   └── app/
│       ├── config.py                # Pydantic Settings 配置中心
│       ├── database.py              # SQLAlchemy 2.0 AsyncEngine & Session
│       ├── models.py                # 核心业务表与持久化工作流运行记录（SQLAlchemy 2.0 Async）
│       ├── schemas.py               # Pydantic v2 强类型校验（含 VLM SkuVisualPlan）
│       ├── realtime.py              # Redis Pub/Sub <-> FastAPI WebSocket 桥接中心
│       ├── worker.py                # ARQ 异步队列状态机、VLM 质检重试与视频审批卡点
│       ├── main.py                  # FastAPI REST 路由 + WebSocket 端点
│       ├── services/
│       │   ├── vlm_planner.py       # Gemini 2.5 Pro / GPT-4o 竞品拉片策划 & Flash 质检打分
│       │   ├── comfy_client.py      # ComfyUI API 参数化注入与异步轮询客户端
│       │   └── topology.py          # React Flow 纯拓扑生成与端口连线类型校验
│       └── comfy/workflows/         # 4 套固化 ComfyUI API 工作流 JSON 模板
│           ├── wf_relight_main.json
│           ├── wf_scene_style.json
│           ├── wf_macro_detail.json
│           └── wf_i2v_video.json
└── frontend/
    ├── package.json                 # 纯 MIT/Apache 前端依赖清单
    └── src/
        ├── types/domain.ts          # 前后端对齐的核心领域类型
        ├── store/useWorkbenchStore.ts # Zustand 工作台单一状态源 + SSE 增量同步与选择恢复
        ├── utils/connectionGuard.ts # React Flow 端口强类型连线校验（isValidConnection）
        └── components/
            ├── UnifiedKonvaWorkbench.tsx # 默认一体化 Konva 精修台
            └── StudioComposerView.tsx   # 可切换的高级双画板与多语种排版工作区
```

## 当前升级版能力

- 矩阵页支持直接拖入按子目录整理的 SKU 文件夹，导入前预览识别结果、品牌基因与默认卖点；`竞品` 子目录自动归入参考图。
- 矩阵行支持多选并批量应用品牌基因，所有更新操作无论成功或失败都会给出明确反馈，不再静默失败。
- 视频任务坚持人工首帧审批：在达标场景图左上角勾选后批量放行，也可在单个视频格中使用当前 SKU 的最高分场景图；API 会再次校验首帧属于同批次、已完成且具备有效输出。
- 精修页默认使用一体化 Konva Stage 完成底图、蒙版和文字排版；仍保留高级双画板模式用于复杂模板与图层操作。
- 目标市场内置英语、中文、日语、法语、德语、阿拉伯语和俄语，日语包含独立字体栈、字号系数、留白与商业文案规则。
- 新增可切换的 Ozon 商品图规范：自家实拍图锁定产品身份、竞品图仅作版式参考，任务按 3:4 生成并在底部安全区后贴俄文；卖点记录证据审查状态，未确认卖点不会进入叠加文案。
- 参考 Lovart 的“文字是对象、画布可反复修”思路，精修台升级为多文字图层：支持新增、复制、删除、拖动、缩放、旋转、锁定、快捷文字指令、底图旧字清理和按真实比例显示；研究边界见 `docs/LOVART_REFERENCE.md`。
- 局部改字/擦除改为真实蒙版重绘：以上一张成片为底图并上传蒙版，通过 ComfyUI `VAEEncodeForInpaint` 只重建选中区域；真实 768×1024 验收中，蒙版内平均 RGB 变化约为 `65/57/55`，蒙版外仅约 `3.5/2.5/1.6`。
- 精修台新增非破坏图像调整：底图可拖动、缩放、水平/垂直翻转，并可调亮度、对比度与饱和度；参数保存到任务，可随时一键重置。
- 新增生成式扩图改比例：按 1:1、4:3、3:4、9:16、16:9 自动计算需要补齐的边，通过 ComfyUI `ImagePadForOutpaint` 生成扩边并保留原商品区域；真实 1:1→3:4 验收输出 768×1024，原中心区域平均 RGB 偏差约 `4.1/3.4/3.3`。
- 精修台支持 Windows 系统 OCR：识别底图文字与坐标，直接生成可编辑文字图层；当前语言能力取决于已安装系统 OCR 包，缺失目标语言时明确提示降级。
- 新建 SKU 增加“生产配方”卡片，一键预填 Ozon 商品图、Amazon 主图、TikTok 视频和国内品牌上新参数；完整 Lovart 能力对照见 `docs/LOVART_CAPABILITY_MAP.md`。
- 工作台六个大型视图与四个弹窗已按需加载，首屏主包由约 1.08 MB 降至约 227 KB，并增加视图级错误隔离与空状态恢复。
- 当前视图、SKU 与任务选择会保存在本地，刷新后恢复到上次工作面；顶部实时显示 SSE 同步和任务积压状态。
- `scripts/start-local.ps1` 使用 PostgreSQL readiness、Redis `PING`、API `/api/health` 与 Vite HTTP 响应做协议级探测，避免把“端口打开”误判为服务健康。
- 生产探针 `/api/ready` 会检查 PostgreSQL 和 Redis；`/api/metrics` 输出 Prometheus 指标，非本机抓取必须配置 `METRICS_TOKEN`。
- `observability/alerts.yml` 提供 API、数据库、Redis、S3、渲染失败和工作流失败告警规则；Alertmanager Webhook 投递和 Jaeger 分布式追踪已实测，生产环境仍需配置正式通知渠道与长期存储。
- Prometheus 持久卷默认保留 30 天；Jaeger 使用 Badger 持久卷，容器重启后 trace 仍可查询。保留期可通过 `PROMETHEUS_RETENTION` 和 `JAEGER_TRACE_TTL` 调整。
- `vite preview` 已配置 API/媒体代理；FastAPI 在 `frontend/dist` 存在时也可单端口托管完整前端。示例图片改为构建期资源导入，不再引用开发路径 `/src/assets`。
- 所有写接口已启用匿名拦截和 viewer/reviewer/editor/admin 分级权限；匿名写请求返回 401，低权限请求返回 403，并加入 8 小时会话 TTL。
- 读写 API、媒体、SSE 与 WebSocket 均要求有效会话；登录同时写入 HttpOnly 会话 Cookie，供图片和事件流使用。
- 登录会话以哈希令牌保存到 PostgreSQL，支持跨 API 实例和立即吊销；API 重启后有效 Cookie 会话可以恢复。
- 登录接口通过 Redis 对“邮箱哈希 + 客户端 IP”和独立 IP 双重限流，默认 15 分钟
  内失败 5 次后返回 429；有效登录会清空计数，错误账号与密码统一提示以避免枚举。
- 登录弹窗会主动同步 `/api/auth/me`，不再把已完成初始化的系统误显示为“首次认领管理员”；
  用户名/密码错误直接显示在弹窗内。忘记管理员密码可在本机运行
  `backend/.venv/Scripts/python.exe backend/scripts/reset_admin_password.py`，
  交互设置新密码并吊销该管理员旧会话。
- 登录后可在账号弹窗自助修改密码；旧密码校验通过后更新散列、轮换当前会话并吊销
  该账号其他设备的登录会话，无需停机或命令行运维。
- 第三方 OAuth 访问令牌使用 Fernet 加密后按工作区保存；生产模式缺少 `OAUTH_TOKEN_ENCRYPTION_KEY` 或仍使用默认 S3 凭据时会拒绝启动。
- Alembic `0016/0017` 为结构核对型迁移：会按数据库实际列和主键状态幂等补缺，
  兼容已有部署与全新克隆；降级不会删除可能早已包含平台回执的业务列。
- 运营域四张表已纳入 SQLAlchemy 元数据；CI 在迁移到 head 后执行
  `alembic check`，自动阻止 ORM、索引、外键和迁移脚本之间的结构漂移。
- 新增工作区与成员关系：SKU、任务、品牌、资产、模板、运行记录和界面配置按工作区隔离；顶栏可切换工作区，管理员可在设置中新建工作区。
- Docker Compose 已包含生产前端 Nginx 服务，API 不再使用 `--reload`，CORS 改为环境变量白名单；新增一次性 Alembic 迁移服务，API 与 Worker 会在迁移成功后启动。
- 完整 Compose 栈已包含可启动的 MinIO 服务、自动建桶和 CORS 初始化；当前默认使用公开归档镜像，生产环境可通过 `MINIO_IMAGE/MINIO_MC_IMAGE` 替换并应固定镜像摘要。
- MinIO 桶默认私有；API 对外返回短期预签名 URL，Worker 和服务端导出通过容器内部 Endpoint 按对象键读取。
- `media_data` 挂载到 `/app/data`，持久化上传媒体并保留旧版 `workbench.json` 的一次性导入能力；成员、会话和工作区配置以 PostgreSQL 为权威数据源。
- 用户、密码哈希、会话、工作区配置、技能、连接器、记忆和活动日志已迁移到 PostgreSQL；旧 JSON 导入后从运行目录移除，原始文件仅保留在迁移备份目录。
- 工作流运行记录会写入 PostgreSQL 并绑定发布版本；画布运行面板可切换本次运行和历史运行，查看节点状态、耗时、摘要和错误。
- 工作流运行支持幂等提交、心跳检查点、300 秒可配置超时、运行中取消和终态保护；相同幂等键重复提交不会创建重复运行。
- 连线属性面板支持“边中插入节点”：只提供能保持上下游端口类型的兼容节点，
  插入后自动拆分原连线并原子持久化两条新边，避免删除重连。
- 失败、取消或超时运行支持断点续跑：新运行绑定来源运行，复用以完成节点输出、分支和阻断集合，仅重新执行失败节点及其下游。
- 节点 Inspector 支持从上游输出选择嵌套字段并映射为变量；Prompt 模板、HTTP URL、Condition 和 Code 节点共用后端解析结果。
- AI 节点对话先显示字段级差异，用户确认后应用，可即时撤销；应用和撤销事件按工作区、SKU、节点和补丁 ID 持久化。
- AI 补丁应用前会检查字段是否已被其他操作修改；冲突时必须重新请求或显式确认覆盖。刷新后也可从持久化历史恢复修改前字段。
- 画布草稿使用 `canvas_revision` 乐观锁；前端同 SKU 写入串行化，另一成员基于旧 revision 保存时返回 409 并自动刷新。
- 精修台可读取历史 PNG 版本，选择旧版本恢复为当前底图，再另存新版本。
- 品牌 AI 建议和工作流 AI 生成已接入 DeepSeek，分别生成完整品牌基因与可持久化节点拓扑。
- 设置页提供孤立媒体扫描/确认清理，默认保护最近 24 小时、被任一工作区引用的本地或 S3 对象。
- 所有写请求自动写入追加式 PostgreSQL 审计表；数据库触发器禁止 UPDATE/DELETE，管理员可在设置页查看。
- Render 队列支持任务级取消、可配置超时、心跳、队列代次和原子领取；重复 ARQ Job 不会重复执行，已取消或超时任务可手动重新生成。
- ARQ 每分钟执行僵尸任务恢复：Worker 心跳消失时按重试额度重新入队，额度耗尽后进入 `TIMED_OUT`，避免任务永久卡在 `RENDERING/QA_CHECK`。
- 工作台支持分页加载 SKU 和任务。SSE 的 `task_patch` 更新已加载任务，`state_invalidate` 触发数据刷新。实时队列通过 `GET /api/state/queue` 读取全工作区统计，包含 PostgreSQL 生成的观察时间 `asOf`。未提交草稿不计入排队。事件集中到达时合并请求，旧分页响应不会覆盖更新的计数。
- `GET /api/state` 的 SKU 分页返回当前位置 `pagination.cursor` 和本页实际数量 `pagination.count`。继续加载时将游标传给 `sku_before`。重连时工作台用 `sku_through` 分页重读原浏览范围，全部读取成功后一次更新列表和选中的 SKU。
- 资源库也能增量加载后续 SKU 的货源/竞品素材，并补充素材搜索、类型筛选和加载状态的可访问性标签。
- 批量矩阵使用固定行高窗口化，只渲染视口附近 SKU 行；服务器分页、资源库增量加载和上下占位行共同控制大型工作区 DOM 规模。
- 批量导出 ZIP 会打包清单、文案、货源/竞品、任务输出媒体和已归档的 Konva 精修 PNG；每次精修导出都会形成独立版本资产。
- 前端工具链升级到 Vite 8 / Vitest 5，完整 `npm audit` 为 0；Chrome E2E 已覆盖矩阵、节点画布、资源库、Konva 精修台和移动端截图基线。
- 新增“经营测算”工作台：贡献毛利与库存补货使用 Decimal 精度，缺参数返回 `HOLD + missing`，
  零销量不推断补货；结果明确标注不会写入平台。接口拒绝字符串数值、布尔值、未知字段和越界费率。
- 新增“上架审批”工作台：草稿按工作区冻结 SHA-256，申请人不能自批，批准 24 小时有效；
  提交前再次核对冻结内容，幂等键同键异内容拒绝，UNKNOWN 只允许复核。网关与
  Ozon 直连均未配置时生产环境返回 503，开发环境只返回明确的本地模拟结果。
- 上架支持通用网关或 Ozon Seller API 直连二选一；Ozon 直连要求类目 ID、类型 ID、
  正数价格、币种和 HTTPS 商品图，平台明确 `imported` 才确认成功，其余未知状态不重发。
- 本地 ComfyUI、LM Studio Planner、视觉 QA、对话和翻译共享 Redis GPU 租约，避免并发争用；
  两个并发任务实测最大同时进入数为 1，租约下的真实 ComfyUI img2img 成片通过。
- 新增“经营概览”：销售与库存来自不可变授权快照，缺数据或过期时 HOLD；采集任务支持
  ARQ 租约、取消、显式重试和中断 UNKNOWN，不创建虚拟订单或库存。外部网关契约见
  [`docs/COMMERCE_INTEGRATIONS.md`](./docs/COMMERCE_INTEGRATIONS.md)。
- 链接提图会按域名、URL 结构和页面货源信号建议“货源/竞品/待确认”，并在导入前逐链接
  人工确认；自动归档不再用“第一张是货源、其余是竞品”的顺序猜测。
- 通用品牌站可通过 JSON-LD/OpenGraph Product 识别为竞品，通过最小起订量识别为货源；
  同一媒体经不同 HTML 属性重复出现时只保留一次。
- 渲染前按任务类型确定性校正镜头：主图 50mm、场景 35mm、细节 100mm 微距，
  不再依赖模型自觉遵守品牌镜头描述；未知 QA 分数绝不判为通过，而是重试或失败关闭。
- 主图和场景按 Inspector 的 `safe_area` 强制留出整块纯背景区域，避免道具或阴影
  占据后续排版位置，同时明确产品应占剩余三分之二；文字/Logo/水印继续由负向提示词和质量门禁处理。
- QA 完成后先同步数据库状态再写分数，避免 refresh 丢弃分数；真实主图完成态现会保留
  `qa_score` 和非空反馈供看板、审批与导出使用。
- QA 偶发返回空分时只做一次同图重试，第二次仍无分数则按失败关闭处理，不把未知
  质量当成通过。
- 新建 SKU 不再默认引用不存在的品牌 ID；批量建档和普通建档的失败会直接显示具体错误。
- Python 生产依赖使用跨 Linux 容器的完整锁文件；CI 从锁文件安装并执行 `pip-audit`，
  同时启用 Dependabot 与 CodeQL 持续检查。

## 快速启动

### macOS / Linux 本地工作台

启动 Docker Desktop 或 Docker Engine，然后在仓库根目录运行：

```bash
docker compose -p ecomflow-local -f docker-compose.yml -f docker-compose.local.yml up --build -d --wait
curl -fsS http://127.0.0.1:5173/api/ready
```

打开 `http://127.0.0.1:5173`。空库首次访问时，在登录页初始化本机管理员。
工作台通过同源代理访问 API，PostgreSQL、Redis 和私有对象存储只在 Compose 网络内提供服务。
本地配置启用离线策划、媒体预览和模拟上架回执，可用来核对 SKU 建档、画布执行、
素材导出和独立审批。真实模型、销售库存网关和店铺发布须在相应的集成环境单独配置。

如本机端口已被占用，在启动命令前设置 `ECOMFLOW_LOCAL_PORT=15173`，随后使用对应端口访问。
暂停环境使用同一组 `-p` 和 `-f` 参数执行 `stop`。再次启动时沿用本地数据库和媒体卷。

### Windows 台式机视频验收

使用 Docker Desktop 启动隔离工作台，Windows 主机运行本地 ComfyUI 和视觉质检服务。启动脚本会先在 Worker 容器中检查节点、模型与 `ffprobe`。详见 [Windows 台式机视频验收](docs/WINDOWS_VIDEO_ACCEPTANCE.md)。

### 通用 Compose 配置

```bash
cp .env.example .env # PowerShell: Copy-Item .env.example .env
docker compose up --build -d
# 工作台：http://localhost:5173
# API 文档：http://localhost:8000/docs
# WebSocket 进度流：ws://localhost:8000/ws/tasks
```

本机开发可直接运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\doctor-local.ps1
# 默认只停止 API、Worker、Vite；可加 -IncludeComfyUI -IncludeInfrastructure
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop-local.ps1
```

本机脚本会同时启动 PostgreSQL、Redis、ComfyUI、API、ARQ Worker 和 Vite；
ComfyUI 使用 `.local/ComfyUI` 隔离环境，模型和生成结果不会写入前端源码。
`doctor-local.ps1` 为只读诊断，统一检查数据库、Redis、API readiness、Worker、
前端、ComfyUI、LM Studio、Alembic head 和图片模型文件。

当前本地媒体引擎：

- 图片：ComfyUI 核心节点 + `v1-5-pruned-emaonly.safetensors`，主图、场景和细节均走真实 img2img。
- 视频：人工审批并校验首帧后，Windows 验收配置使用本地 ComfyUI。Serverless 环境通过
  `COMFYUI_VIDEO_SERVERLESS_URL` 和 `COMFYUI_VIDEO_API_KEY` 指定渲染服务。
- 本地视觉：LM Studio `qwen2.5-vl-3b-instruct` 对货源/成片拼接图做语义 QA，
  完整加载约 4 秒、单次评分约 1 秒；结果再与真实像素检查按 35% / 65% 校准。
  本地 Planner 可使用快速 `qwen3-1.7b`，并保留确定性 10 格兜底。
- 本机 `E:\大模型相关\大模型` 中的 Qwen3-VL/MiniMax 编码器已复制到
  `.local/ComfyUI/models/text_encoders`，供后续兼容的服务器或本地实验使用；
  当前图片生产不依赖它。
- DeepSeek 文本策划地址为 `https://api.deepseek.com/v1`，当前已完成 Planner、
  节点对话和翻译的真实请求验收。密钥只写入本地/Compose 环境文件的
  `DEEPSEEK_API_KEY`，接口和日志不会返回明文密钥；模型不可用时仍可切换本地方案。

如果只启动 ComfyUI：

```powershell
cd .\.local\ComfyUI
.\.venv\Scripts\python.exe main.py --listen 127.0.0.1 --port 8188
```

前端交付验证：

```powershell
cd frontend
npm.cmd test
npm.cmd run build
npm.cmd run smoke:ssr
# 需先启动隔离实例并初始化管理员
$env:E2E_BASE_URL="http://127.0.0.1:55173"
$env:E2E_PASSWORD="<管理员密码>"
npm.cmd run test:e2e
# 也可注入短期 E2E_TOKEN，验证当前已有数据而不创建临时 SKU
npm.cmd run test:e2e:session
# 首次或意向视觉变更后更新截图基线
npm.cmd run test:e2e:session:update
```

资源库和移动端矩阵截图使用像素容差回归：仅当差异超过阈值时失败，不会因浏览器抗锯齿产生误报。

在已安装 Docker Compose、Chrome 且已安装前端依赖的环境，从仓库根目录运行 `bash scripts/accept-browser.sh`。它启动独立的 PostgreSQL、Redis、MinIO 和 ARQ Worker。从「新建 SKU」上传并回读货源图，在画布上仅规划十格，再发布、运行工作流并回读审校 ZIP。随后导入本地生成的 PNG 和 WebM 测试文件，验证上传者无法批准、另一位成员可以审校，以及 Ozon 图片包和 TikTok 视频包保留审校通过的原始字节。用同一 SKU 验证素材退回后，旧上架申请的批准和提交均被拦截。重新审校、冻结和批准后执行本地模拟提交。脚本也验证缺货源图时表单不会提交，主动选择示例图后可以单独建档。

脚本使用独立 PostgreSQL 事务演练素材正在写入、读取期间退回和读取期间更换原图，确认审批与提交被拦截。它还短暂暂停本次创建的 MinIO 容器，复测 390 px 下的审校与正式导出返回 503、备注保留、恢复后重新读取并通过审校。证据目录包含 `storage-recovery.json`、故障截图和交付包校验结果。

默认使用本机 `55173` 端口，可通过 `ECOMFLOW_LOCAL_PORT` 调整，通过 `CHROME_PATH` 指定 Chrome。每次运行在 `.local/e2e/` 内生成单独的证据目录，失败时也保留诊断日志。运行结束会清理本次临时容器和数据卷。

GitHub CI 使用同一脚本。验收以离线预览验证业务流程，实际成片、平台写入和正式部署按全面验收计划执行。[全面验收计划](docs/ACCEPTANCE_PLAN.md)

后端契约检查：

```powershell
cd backend
.\.venv\Scripts\python.exe scripts\contract_smoke.py
.\.venv\Scripts\python.exe scripts\workspace_acceptance.py
.\.venv\Scripts\python.exe scripts\workflow_acceptance.py
.\.venv\Scripts\python.exe scripts\workflow_control_acceptance.py
.\.venv\Scripts\python.exe scripts\render_recovery_acceptance.py
.\.venv\Scripts\python.exe scripts\state_sync_acceptance.py
.\.venv\Scripts\python.exe scripts\sse_runtime_acceptance.py
.\.venv\Scripts\python.exe scripts\large_batch_performance_acceptance.py
.\.venv\Scripts\python.exe scripts\oauth_storage_acceptance.py
.\.venv\Scripts\python.exe scripts\listing_release_acceptance.py
.\.venv\Scripts\python.exe scripts\gpu_lease_acceptance.py
.\.venv\Scripts\python.exe scripts\commerce_collection_acceptance.py
.\.venv\Scripts\python.exe scripts\rescore_tasks.py
# 历史补分确认后加 --apply；默认排除旧视频预览
```

数据库与媒体备份/恢复：

```powershell
powershell.exe -File .\scripts\backup-local.ps1
powershell.exe -File .\scripts\restore-local.ps1 -BackupDirectory .\.local\backups\verify
# 确认恢复后增加 -Apply；执行前必须停止 API 和 Worker
# -Apply 恢复完成后会自动吊销数据库中的所有旧登录会话
# 隔离演练可额外传 -DatabaseUrl <临时库 URL> -SkipMedia
```

HTTPS 与监控栈：

```powershell
powershell.exe -File .\scripts\generate-dev-cert.ps1
docker compose -f docker-compose.yml -f docker-compose.tls.yml `
  --profile observability up -d --build
# HTTPS: https://localhost:5443
# Prometheus: http://localhost:9090
# Grafana: http://localhost:3001
```

正式上线使用 [DEPLOYMENT_RUNBOOK.md](./DEPLOYMENT_RUNBOOK.md) 和
`docker-compose.production.yml`。Caddy 自动申请续期证书，生产栈只暴露
80/443；数据库、Redis、MinIO、API、Prometheus、Grafana、Jaeger 均不直接暴露公网。

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\prepare_production_env.py
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py --check-only
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py
```

上线预检会拒绝开发 CORS、默认对象存储凭据、缺失视频服务器、缺失语义视觉 QA、
非 HTTPS 公网地址、本地告警 Webhook、缺失上架/只读数据网关、关闭 GPU 租约和缺失生产密钥。
