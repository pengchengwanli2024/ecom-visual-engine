# Inkling Hub

本地 Inkling 模型的 **聊天 + 智能体 + 知识库 + OpenAI 兼容网关**，可部署到本机或内网服务器。

## 服务

| 组件 | 端口 | 说明 |
|---|---|---|
| inkling-hub | 8096 | 本服务（FastAPI + SQLite） |
| llama-inkling | 8080 | 主模型 llama.cpp（Inkling-2-Mini-Uncensored-AD Q4_K + mmproj） |
| llama-embed | 8098 | 向量模型 Qwen3-Embedding-0.6B（CPU，1024 维，仅本机） |

## 能力

| 能力 | 入口 |
|---|---|
| 注册 / 登录 | 邮箱 + 密码（PBKDF2），会话 Cookie；支持 open/invite/closed 三种注册模式 |
| 聊天 | 流式输出、思考过程折叠、Markdown、图片（多模态） |
| 联网 | 360/百度/搜狗/Bing 自动降级 + 门户 site: 定向，抓正文后带 [1][2] 引用 |
| 智能体 | 模型自主调用 search / fetch / kb / remember / skill / save_knowledge，最多 5 步 |
| 技能 | skills/*.md（front matter），命中自动注入，也可被智能体加载 |
| 记忆 | 每轮后台抽取 1–3 条，混合召回注入；可手动增删 |
| 知识库 | URL 抓取或粘贴文本入库，切块 + 向量，回答标 [K1] |
| 子代理 | 独立上下文跑短任务，主对话只拿结论 |
| 定时任务 | 固定间隔无人值守执行（写操作 fail-closed） |
| 审批 | 写类工具需人工确认，120s 无响应即拒绝 |
| 审计 | 每次工具调用的参数摘要、结果、拒绝原因 |
| 会话检索 | FTS5 全文检索历史对话 |
| API | /v1/chat/completions、/v1/models、/v1/search、/v1/fetch（每用户 Key） |

## 主要接口

    POST /api/auth/register|login|logout      GET /api/auth/me
    GET  /api/conversations                   GET/DELETE /api/conversations/{id}
    POST /api/chat                            流式 SSE
    POST /api/agent                           智能体循环（SSE，含 step/approval/sources）
    POST /api/approvals/{id}                  {"decision":"allow"|"deny"}
    GET  /api/skills  POST /api/skills  DELETE /api/skills/{slug}
    GET  /api/memories POST /api/memories DELETE /api/memories/{id}
    GET  /api/knowledge POST /api/knowledge DELETE /api/knowledge/{id}
    POST /api/subagents GET /api/subagents GET /api/subagents/{id}
    GET  /api/schedules POST /api/schedules PATCH/DELETE /api/schedules/{id}
    GET  /api/sessions/search?q=              FTS5
    GET  /api/audit                          审计
    GET  /metrics                            Prometheus
    GET  /v1/models /v1/chat/completions /v1/search /v1/fetch

## 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| HUB_DATA_DIR | ./data | SQLite 与上传目录 |
| HUB_LLAMA_BASE | http://127.0.0.1:8080 | 主模型 |
| HUB_MODEL_ID | inkling-2-mini-uncensored | 对外模型名 |
| HUB_EMBED_BASE | http://127.0.0.1:8098 | 向量服务 |
| HUB_APPROVAL_MODE | write | off / write / all |
| HUB_PUBLIC_URL | http://127.0.0.1:8096 | 远程部署时填客户端可访问的 Hub 地址 |
| INKLING_MCP_USER | 无 | MCP 所用的 Hub 账号邮箱，在部署环境配置 |
| HUB_APPROVAL_TIMEOUT | 120 | 审批等待秒数 |
| HUB_FETCH_ALLOWLIST | 空 | 逗号分隔域名白名单（空=不限公网） |
| HUB_USER_MAX_RUNNING | 2 | 每用户并发的 agent 数 |
| HUB_GLOBAL_MAX_RUNNING | 4 | 全局并发 |
| HUB_REGISTRATION | open | open / invite / closed |
| HUB_INVITE_CODE | 空 | invite 模式的邀请码 |

## 运维

    systemctl status inkling-hub llama-inkling llama-embed
    journalctl -u inkling-hub -f
    curl -s localhost:8096/health
    curl -s localhost:8096/metrics

备份：/opt/inkling-hub/backup.sh（SQLite 在线 backup + gzip，保留 14 天），
systemd timer inkling-hub-backup.timer 每天 03:40；恢复时解压覆盖 data/hub.sqlite3 后重启服务。

监控：Prometheus 抓取 127.0.0.1:8096/metrics，告警规则 /etc/prometheus/rules/inkling-hub.yml
（Hub 掉线、审批堆积、定时任务失败）。

## 安全边界

- 工具参数沙箱：URL 仅 http(s) 且限长，可选域名白名单；正文/记忆长度限制。
- SSRF：抓取前解析 DNS，拒绝内网、回环、链路本地地址。
- 审批 fail-closed：无人确认即拒绝；子代理/定时任务无人类在场，写操作直接拒绝。
- 登录限流：同邮箱+IP 15 分钟 5 次失败后 429。
- 并发限流：超限返回 429，避免打爆单卡模型。

## 跟随上游

吸收自 deepseek-harness 与 hermes-agent（均 MIT）。锁定版本在 third_party/upstream.json，
升级流程见 docs/UPSTREAM_SYNC.md，吸收对照表见 docs/AGENT_ABSORPTION.md。
## ComfyUI（生图 / 生视频）

对话里让智能体「画一张…」即触发 `generate_image`，会走 gpu-broker 租约（停 llama 腾显存）→ ComfyUI 出图 → 释放并重新拉起 llama。
出视频用 `generate_video`（图生视频，首帧可指定也可自动生成）。

    POST /api/generate/image  {"prompt":"...","width":768,"height":768,"steps":6}
    POST /api/generate/video  {"prompt":"...","image_path":"/api/uploads/xxx.png"}

工作流模板在 workflows/（h3_t2i.json、i2v_video.json），模型与 /opt/ComfyUI 共用。

## 插件

plugins/*.json 声明一个 HTTP 接口即可被智能体调用：

    {"name":"汇率查询","url":"https://api.example.com/rate?from={from}&to={to}","method":"GET","args":{"from":"源货币","to":"目标货币"}}

界面「插件」可增删；调用前需人工确认，且默认只允许公网地址（`HUB_PLUGIN_ALLOW_PRIVATE=1` 放开内网）。

## 主题

右上角可切换 **浅色 / 深色**，选择存在 localStorage；首次访问跟随系统（`prefers-color-scheme`）。
所有颜色走 `--bg/--panel/--text/--accent` 等 token，新组件不要再写死色值。


## 提示词记忆（自迭代）

每次出图/出视频都会记录「原话 → 实际提示词」，并累计使用次数：

- 下一次改写时，把用过且评分高的 2 条作为风格参考（few-shot）注入；
- 设置 → 项目 里可调整参考条数（0/3/5）或清空；
- \`POST /api/prompt-memory/rate\` 可给某条打分（+1 / -1），低分不再作为参考。

改写走本地模型的 JSON 模式（\`{"prompt": "..."}\`），失败时回退到风格模板，
所以即使模型忙也不会阻塞出图。

## 设置中心

左下角邮箱点开「设置」，四个标签页：

| 标签 | 内容 |
|---|---|
| 账号 | 邮箱、注册时间、修改密码（改完强制重新登录） |
| 偏好 | 默认联网 / 智能体 / 深度思考、主题（跟随系统/深色/浅色） |
| 项目 | ComfyUI 默认开关、提示词记忆条数与列表、清空记忆 |
| 数据 | 导出全部数据 JSON、清空对话/记忆/知识库 |

## ComfyUI 开关与面板

输入框下方有 **ComfyUI** 开关和齿轮按钮：

- 关闭后，智能体拿不到出图/出视频工具（服务端也拒绝 \`/api/generate/*\`）；
- 齿轮打开上下文面板，就地调整风格、尺寸、步数、提示词优化，立即生效；
- 面板不遮挡输入框，点外部或 Esc 收起。

## 侧栏

- 顶部：品牌 + 收起按钮 + 新建对话 + 「工具」菜单（两列，可折叠，状态记忆）；
- 中部：对话列表，占满剩余高度；
- 底部：头像（点开设置）、邮箱、主题切换、退出；
- 点品牌图标或收起按钮可在「完整侧栏 ↔ 图标栏」之间切换，选择记在 localStorage。

## 对话视图（参考 DSH / Codex）

顶部三个页签：

- **对话**：正常聊天；
- **轨迹**：本次对话的工具调用（搜索 / 抓取 / 出图 / 插件），含参数与结果摘要；
- **统计**：消息数、估算 tokens、工具调用次数、上下文占用。

底部常驻状态条显示同样四项指标与模型名，风格对齐 DSH 的状态栏。

## 轨迹 / 预览 / 会话整理（1–4）

- **轨迹持久化**：trace_events 表记录每步工具调用（action、参数、结果），刷新或切回会话后仍然在「轨迹」页签里；接口 \`GET /api/conversations/{id}/trace\`。
- **右侧预览抽屉**：点聊天里的图片即开；顶栏 ▤ 按钮可展开/收起；抽屉里支持「新标签打开」和网页 iframe。
- **会话整理**：悬停会话显示 ☆ 置顶；双击标题重命名；右键设置分组（留空为默认）。侧栏按「置顶 → 分组」排列。
- **模型与审批**：输入框下方新增模型下拉（uncensored / mini）与审批策略下拉（写操作需确认 / 全部需确认 / 自动放行），存到用户设置，服务端按设置执行。

对应接口：\`PATCH /api/conversations/{id}\`（title/pinned/workspace）、\`PATCH /api/settings\`（model/approval_mode）。

## 工作区与预览抽屉（继续项）

- **工作区实体**：workspaces 表 + \`GET/POST/PATCH/DELETE /api/workspaces\`；侧栏「对话」右侧 ＋ 新建分组，分组标题悬停出现 ✎ 重命名、× 删除（删除只把对话移回默认组）。
- **抽屉三标签**：预览（图片/文本）、网页（输入 URL 直接 iframe 预览）、知识库（列出文档，点开看正文，接口 \`GET /api/knowledge/{id}\`）。
- 会话右键设置分组时会自动补建对应工作区。

## 工作区排序与网页入库

- **拖拽排序**：按住分组标题拖动即可调整顺序，\`PATCH /api/workspaces/order\` 持久化 \`sort\` 列；
- **抽屉网页入库**：在「网页」标签输入 URL，点「存入知识库」即抓正文、切块、向量化并跳到知识库标签；
- 空分组也会显示，方便先建组再往里放对话。

## 右侧 Dock（对齐 DSH）

- 不再用浮层抽屉，改成**第三列**：会话区变窄，Dock 与顶部工具栏同高（54px）、与底部状态条对齐；
- 标签为图标 + 文字的 chip：预览 / 网页 / 知识库，选中项底部有琥珀色下划线；
- 左边缘可拖动改宽度（340–760px），宽度记忆在 localStorage；窗口 < 1100px 时自动浮层化；
- 顶部右侧是「新标签打开 / 关闭」两个动作，空状态有引导文案。

## 命令面板与会话菜单（DSH 式交互）

- **Ctrl/⌘ + K** 打开命令面板：命令（新建、搜历史、技能、插件、子代理、定时、记忆、知识库、密钥、文档、设置、主题、侧栏、面板）+ 对话跳转，↑↓ 选择、Enter 执行、Esc 关闭；
- 去掉顶栏重复的模型名，模型只在输入框下方的下拉里出现；
- 会话行悬停出现 **⋯**：重命名 / 置顶 / 移动到分组 / 导出 Markdown / 删除（双击、右键仍可用）；
- 分组标题前的 ▾ 可折叠该组，状态记在 localStorage。

## ComfyUI 工作台

左侧导航新增 **ComfyUI** 入口（工具分组上方），打开即内嵌官方 ComfyUI（\`http://<主机>:8188\`）：

- 顶部：返回对话 / 当前参数 chip / 刷新 / 新标签打开；
- 左侧：生成设置（风格、尺寸、步数、提示词优化）与提示词输入框，改动直接写回账号配置，对话出图沿用同一份参数；
- 「带入对话」把提示词塞进输入框并开启智能体，「复制」直接复制；
- 为后续「对话内容直接注入工作流」留了位置：参数与提示词都在同一面板。

## 修复：前端 api() 不认 json 载荷

12 处调用使用 \`{ json: ... }\`，但 api() 只处理 \`body\`，导致记忆、知识库、技能、子代理、定时任务、设置、ComfyUI 配置的保存全部 422 静默失败。现在两种写法都支持。

## 最近生成与队列投递

- \`generations\` 表记录每次出图/出视频（url、seed、尺寸、原话、实际提示词）；
- ComfyUI 工作台左栏「最近生成」显示最近 12 张，点缩略图在右侧 Dock 预览；
- 「送入 ComfyUI 队列」调用 \`POST /api/comfy/inject\`：用当前提示词 + 参数提交到 ComfyUI（走同一套 GPU 租约），完成后自动进「最近生成」；
- 接口：\`GET /api/generations\`、\`POST /api/comfy/inject\`。

## DSH 设计移植说明

本项目是原生 JS（无 React/Cordis），不能直接搬 DSH 源码，但移植了它的设计系统与交互结构：

| DSH | 本项目 |
|---|---|
| 13px 字号、10–16px 圆角、中性灰 + 琥珀强调 | style.css token 层 |
| 对话/轨迹/统计 页签 | #mainTabs |
| 会话列表 + 分组 + 命令面板 | 侧栏 + Ctrl+K |
| Composer 卡片内嵌工具条 | .composer 输入行 + 工具行 |
| 右侧 Dock | 预览/网页/知识库 |
| 底部状态条 | #statusBar 跨列 |

兼容约束：所有 /api/* 接口保持不变，新增 UI 只消费现有接口。

## 2026-12 界面修复记录

- **一页两层界面**：`.auth`/`.app` 的 `display:grid` 盖过了 `[hidden]`，登录后登录页仍占位；已加全局 `[hidden]{display:none!important}`。
- **深/浅色只保留黑白**：深色改为中性灰阶（#0a0a0b 起），去掉此前偏蓝的底色与蓝色光晕；浅色纯白/`#fafafa`。
- **ComfyUI 左栏重排**：提示词（含送入/带入/复制）→ 生成参数 → 最近生成（两列）→ 说明，280px 宽、分组标题、滚动。
- **左侧工具全量功能审计**：记忆、技能、知识库、API 密钥、定时任务、插件、搜历史、设置——逐项点击并写入后复查列表，全部通过（修复 12 处 `json` 载荷后）。

## 主题与 ComfyUI 联动

切换深/浅色时，会同时把 ComfyUI 的 `Comfy.ColorPalette` 设为 dark/light（`POST /api/comfy/theme` → ComfyUI `/settings`），并重载内嵌 iframe，使两边主题一致。

注意：ComfyUI 的配色是**服务端全局设置**（`user/default/comfy.settings.json`），多人共用同一实例时以最后一次切换为准；重载 iframe 会丢弃未保存的工作流改动。

## DSH 底座迁移（进行中）

架构与步骤见 [docs/MIGRATION_TO_DSH.md](docs/MIGRATION_TO_DSH.md)：DSH 做 UI 壳，Hub 通过 `mcp_server.py` 暴露工具。
ComfyUI 配色同步已改为可关闭的「配色跟随项目」开关。


## 与 DSH 的功能对照

见 [docs/FEATURE_PARITY.md](docs/FEATURE_PARITY.md)：哪些能力已被 DSH 原生覆盖、哪些通过 MCP 吸收、哪些必须保留在 Hub。

## 原生 DSH 插件

`dsh-plugin/index.ts` 把 8 个能力注册为 DSH 原生工具（web_search / web_fetch / kb_search / kb_add / remember / image_generate / video_generate / session_search），
通过 `HUB_BASE` + `HUB_KEY` 调用 Hub 的 `/v1/tools/*`。部署路径 `/opt/dsh/plugins/inkling/src/index.ts`，overlay 为 `dsh-config/inkling-native.yml`。

## 提示词配方（越用越聪明）

认可的提示词可存为配方并逐字复用，详见 [docs/PROMPT_RECIPES.md](docs/PROMPT_RECIPES.md)。
技能：`skills/amazon-image-set.md`（亚马逊七图套装）、`skills/ad-film.md`（广告片分镜）。

## 电商套装

`/api/sets` 一次规划 7 张图（主图/场景/卖点×2/细节/尺寸/对比），逐张生成与认可，认可的图自动沉淀配方。


## 广告片

`/api/films` 规划四镜 → 逐镜出首帧图并 i2v → `ffmpeg` 合成 mp4。产物示例见 `docs/PROMPT_RECIPES.md`。

## 上下文与技能（2026-12-02）

- llama-inkling 上下文从 16384 提到 **32768**（`--parallel 1`），ComfyUI 用 `POST /free` 释放显存后重启；DSH overlay 的 `contextWindow` 同步为 32768。
  原因：DSH 的 PTC 模式系统提示 + 17 个工具 ≈ 20k tokens，超过 16k 上下文会报 `CONTEXT_WINDOW_EXCEEDED`。
- 新增技能：`ozon-image-set.md`（Ozon 3:4 五图套装）、`tiktok-video.md`（9:16 UGC 五镜结构）。
  技能目录现有 7 个：广告片分镜、亚马逊产品图套装、Ozon 产品图套装、TikTok 带货短视频、商品图质检、选品检查清单、义乌询价话术。

## 确定性导演（支持全量套装 / 逐张认可）

聊天里描述需求 → JSON 模式产出规格 → 回复确认 → 服务端直接调 ComfyUI 出图/套装/广告片 → 「记住」存配方。
不依赖模型的工具调用能力，详见 [docs/PROMPT_RECIPES.md](docs/PROMPT_RECIPES.md)。

## DSH 里的 ComfyUI 面板

DSH 8100 右侧栏集成 ComfyUI 插件面板：对话 / 图片 / 视频 / 套装四模式（无 iframe），参数含 CFG/调度/种子/采样器，支持队列与中断；
Hub 8096 的工作台仍保留参数面板、最近生成与主题联动。实现与回滚见 [docs/DSH_COMFY_PAGE.md](docs/DSH_COMFY_PAGE.md)。

## ComfyUI 面板（DSH 8100 右侧栏）

图片 / 视频 / 套装三模式；套装生成后可「整套存为配方」，生成过程带耗时显示。
路由与实现见 [docs/DSH_COMFY_PAGE.md](docs/DSH_COMFY_PAGE.md)。

## 本地模型视觉

llama-server 已加载 mmproj（vision/video 均支持）。DSH 侧需要在模型 profile 声明 `input: [text, image]` 才会开放图片上传；Hub 侧聊天本来就支持图片（转 data URL 发送）。

## 2026-12-02 17:5x：服务器只保留 LLM，ComfyUI 下架

- DSH 侧：移除 ComfyUI 客户端标签（web-app 组合不再登记）、移除宿主代理路由与全部 ComfyUI 工具，插件只剩 10 个 LLM 侧工具（搜索/抓取/知识库/记忆/会话检索/插件/提示词配方）。
- 服务器：`comfyui` 服务已 `stop` 并 `disable`，GPU 只留 `llama-server`。
- Hub 8096：新增 `HUB_COMFY_ENABLED`（默认 0）；`/health` 返回 `comfy:false`，界面隐藏 ComfyUI 入口与设置开关，图片/视频接口因 `enabled=false` 返回不可用。
- 生图改到本地电脑：本地装 ComfyUI；提示词配方仍可通过 Hub API 复用（`/v1/tools/recipe_list`、`/v1/tools/recipe_save`）。
- 文件未删除：`inkling-hub/comfy.py`、`workflows/`、`/opt/dsh/packages/client/ui-inkling-comfy`、`/opt/dsh/plugins/inkling` 旧版本均在磁盘上，需要恢复时按文档改回登记即可。

## 2026-12-02 18:2x：外部 LLM（DeepSeek）指挥服务器 ComfyUI

- DSH 插件新增 3 个工具：`image_generate`、`video_generate`、`comfy_status`（共 13 个），并补回 `/inkling/comfy/file` 同源图片代理；
- Hub 通过 systemd drop-in 打开 `HUB_COMFY_ENABLED=1`，`/health` 返回 `comfy:true`；
- ComfyUI 服务 `active + enabled`；
- 端到端验证：DSH 里 `/model` 切到 `DeepSeek-V4.1-Flash`，用自然语言让模型调用 `image_generate`，服务器 ComfyUI 生成 512×512 图片并回显在对话里（截图 `dsh-deepseek-comfy-e2e.png`）。
- 模型下拉菜单只显示本地模型，切换云端模型请用 `/model` 命令。

## 2026-12-02 18:3x：本地模型优先的显存策略

- DSH 插件监听 `session/event` 的 `request/header`：检测到模型切到本地 `inkling-*` 时，自动 `POST ComfyUI /free` 卸载 ComfyUI 权重，把显存让给 LLM；切到 DeepSeek 时不干预。
- 本地 llama 上下文：`--ctx-size 524288`（q8_0 KV，实测占用约 28.9G/48G）；DSH overlay `contextWindow: 524288`，`compaction-basic` 在 40%（约 21 万 token）触发压缩，保留 32k 原文。
- 验证：切到 `Inkling 2 Mini` 后日志出现 `[inkling-vram] ComfyUI models unloaded for local LLM`，`nvidia-smi` 里 ComfyUI 仅 352MiB、llama 28.9G。

## 2026-12-02 20:0x：网络切换与自动恢复

- VM 改为 DHCP 获取地址（不再静态绑定旧网段）；DSH 启动脚本用 `hostname -I` 动态取当前 IP 绑定；`dsh-web.service` 已 enable，随系统自启。
- 将 Hub 的 `HUB_PUBLIC_URL` 配置为客户端可访问的地址。
- 如需固定地址，可在网关配置 DHCP 地址保留。
