# 迁移到 DeepSeek Harness 的底座

## 结论先行

**不能把 Python 后端直接换成 DSH 源码**——DSH 是 Node 24 + TypeScript + Cordis + React 的应用，它的“底座”是运行时与插件树；我们的 Hub 是 FastAPI + SQLite + 原生 JS。把鉴权、知识库、记忆、ComfyUI、插件、定时任务全部改写成 Cordis 插件是数周级重写，且会丢掉现在能跑的东西。

**可行且低风险的路线：DSH 做壳（UI/交互/会话），Hub 做能力后端（MCP 工具）。**

~~~
┌──────────────────────────────┐
│ DeepSeek Harness (dsh web)   │  UI / 会话 / 轨迹 / 权限 / 插件
│  Node 24 · Cordis · React    │
└──────────────┬───────────────┘
               │ MCP (stdio)
┌──────────────▼───────────────┐
│ inkling-hub/mcp_server.py    │  search / fetch / kb / remember
│  复用 web.py / comfy.py / DB │  image / video / skills
└──────────────┬───────────────┘
               │
   llama.cpp(8080) · ComfyUI(8188) · SQLite
~~~

界面 100% 是 DSH 自己的（不再是仿制），功能仍然是我们的（通过 MCP），两边不再出现“界面和功能不一致”。

## 已完成

1. `inkling-hub/mcp_server.py`：stdio MCP 服务，已验证 initialize / tools/list / tools/call；工具含搜索、抓网页、知识库检索、写记忆、出图、出视频、技能列表。
2. 服务器环境：/opt/node24（v24.23.0）、pnpm 10.34.9、/opt/dsh 源码，安装日志 /var/log/dsh-setup.log。

## 迁移步骤（可回滚）

1. 环境：Node 24 + pnpm + pnpm install（后台进行）。
2. 构建：pnpm run build:artifacts（tsc + tsdown + vite，首次较慢）。
3. 配置 profile：模型指向 http://127.0.0.1:8080/v1（llama.cpp，OpenAI 兼容），模型名 inkling-2-mini-uncensored；MCP 登记 mcp_server.py，环境变量 INKLING_MCP_USER=<邮箱>；端口 8100（避开 8096）。
4. 并行运行：8096 继续提供账号/知识库/ComfyUI 管理；8100 的 DSH 负责聊天与工具调用。
5. 切换：DSH 稳定后，把 8096 收敛为后台管理台（或只保留 /api 与 /v1）。

## 风险与边界

- DSH 需要 Node >= 24.22，系统 Node 是 18/20，因此装在 /opt/node24，不动系统。
- 首次构建依赖多（约 1–2 GB），已后台安装。
- MCP 是“服务账号”语义：INKLING_MCP_USER 指定归属用户，非多租户隔离。
- 并行期以 SQLite 为唯一真相源，避免双写。
- 回滚：停 8100、保留 8096，Hub 无改动。

## 为什么不是“直接复制源码”

- 许可：DSH 是 MIT，可复制，但复制后要维护 TypeScript 分叉，接手它全部构建/依赖/升级。
- 业务：鉴权/知识库/ComfyUI 逻辑在 Python + SQLite，复制源码不带来这些能力，仍要重写。
- 升级：DSH 迭代快（跟踪到 841f76d3），分叉后无法跟随上游。

所以“底座换成 DSH + 能力走 MCP”同时满足：UI 是 DSH 的、功能是我们的、可跟随上游。

## 2026-12-01 21:32 状态：DSH 已在本机跑起来

- 安装：Node 24.23 + pnpm 10.34.9，`pnpm install` 9m33s；`pnpm run build:artifacts` 通过（8 gates / 408 client artifacts）。
- 启动：`dsh --profile web --host 192.168.1.9 --port 8100 --no-open`，叠加两个 overlay：
  - `inkling-hub/dsh-config/inkling-model.yml`（在 `llm-pi-ai` 上加 `inkling` 路由，指向 llama.cpp `:8080/v1`）；
  - `inkling-hub/dsh-config/inkling-mcp.yml`（stdio MCP，指向 `mcp_server.py`）。
- 启动日志零告警（`did not activate` 为 0），说明两个 overlay 均已生效。
- 访问：`http://192.168.1.9:8100/?token=...`（token 见 `/var/log/dsh-web.log`）。

### 待验证

1. 新建工作区与会话，确认模型选择器出现 `Inkling 2 Mini`；
2. 确认工具列表出现 `mcp__inkling__inkling_search` / `inkling_kb` / `inkling_image` 等；
3. 跑一轮真实对话（搜索 + 知识库 + 出图）验证端到端；
4. 再决定 A（8100 试跑）还是 B（切主入口）。

### 21:56 实测结果

- **模型链路通了**：DSH 里选中 `Inkling 2 Mini`，发「只回复两个字：在线」→ 11 秒返回「在线」，状态栏显示 49 tok/s、13.4K tok。
- **MCP 进程已拉起**：`ps` 可见 DSH 子进程 `mcp_server.py`，两个 overlay 启动零告警。
- **工具调用未确认**：强制要求调用 `inkling_kb` 时模型没有发起工具调用（会话日志 tool_calls=0），且回答两次撞到输出上限被截断。
  - 原因待查：可能是 MCP 工具未进入 Agent 工具清单（连接器是实验性插件，插件页未列出该 server），也可能是 Inkling 的 tool-call 能力弱。

### 下一步

1. 确认工具清单：会话请求里是否包含 `mcp__inkling__*`；不在的话启用「连接器」实验插件或在 mcp-client 上调整暴露方式。
2. 解决截断：`maxTokens` 已调到 8192 仍截断，需确认 llama-server 的 `n_predict` 上限与 DSH 的请求参数。
3. 工具通了之后再决定 A/B 切换。

### 23:12 工具调用诊断结论

- MCP 桥连接正常：DSH 在会话开始时确实调用了 `initialize` 与 `tools/list`（`/var/log/inkling-mcp.log` 有记录），说明工具已注册。
- 直接压测 llama-server：带 tools 请求能返回 `tool_calls`（模型具备基本的工具调用能力），但会臆造工具名（如 `tool_search`）。
- 在 DSH 会话里：模型只产出 ~166 tokens 的思考就结束，内容为空，DSH 报「已达到输出 token 上限回答被截断」；未触发 `tools/call`。
- 结论：**不是 MCP 配置问题，是 Inkling 在 DSH 的工具提示词下不产出可用的工具调用**（思考占满预算后停止）。

### 可选路线

1. 纯聊天用 DSH（已验证可用），工具型任务继续用 8096 的 Hub Agent；
2. 给 DSH 配一个工具调用能力强的模型（DeepSeek API 需 key），Inkling 只做本地聊天；
3. 继续调 Inkling 的工具行为（关闭 thinking、改 tool_choice、缩短系统提示），不确定性较高。

### 23:30 MCP 写工具补齐

新增 `inkling_kb_add`、`inkling_kb_list`、`inkling_kb_delete`、`inkling_skill_save`、`inkling_skill_delete`，MCP 工具总数 12。
知识库写入走本地 embedding（`/v1/embeddings`），切块 600/重叠 80；用 `array('f')` 存向量，去掉了 venv 里没有的 numpy 依赖。
已实测写入/列表/删除与技能保存/删除，并清理了测试数据。

## 2026-12-02 00:20 转向：原生插件替代 MCP

按最新决定，Hub 能力不再通过 MCP 暴露，而是在 DSH 里注册成原生工具：

- 插件：`/opt/dsh/plugins/inkling/src/index.ts`（仓库内 `inkling-hub/dsh-plugin/index.ts`），使用 `defineTool` + `ctx.tools.register`；
- 工具（8 个）：`web_search`、`web_fetch`、`kb_search`、`kb_add`、`remember`、`image_generate`、`video_generate`、`session_search`；
- 数据通道：Hub 新增 `/v1/tools/*`，用 API Key 鉴权（`HUB_KEY`），插件通过 `HUB_BASE` 调用；
- 启动：`/root/dsh-web.sh` 已去掉 `inkling-mcp.yml`，只叠加 `inkling-model.yml` 与 `inkling-native.yml`；
- 验证：启动日志出现 `[inkling-native-tools] registered 8 tools via http://127.0.0.1:8096`。

`mcp_server.py` 保留但不再挂载，作为历史实现归档。

### Hermes 能力插件的落点

- 记忆整理：监听 `session/event` 的 `turn/end`，把当轮用户消息按启发式（“记住/以后/我喜欢”）写入 Hub 记忆；
- 审批守护：监听 `approval/request`，在无人值守会话（定时/子代理）里直接拒绝，复刻 Hermes 的 fail-closed；
- 两者都作为 `/opt/dsh/plugins/` 下的独立插件，与工具插件解耦。

### 00:25 原生插件扩到 11 个工具

新增 `recipe_list`、`recipe_save`、`image_from_recipe`，配合 Hub 的 `/v1/tools/recipe_*` 实现配方复用。启动日志：`registered 11 tools`。

### 15:30 修复 DSH 不识别图片

- 模型侧本来支持视觉：llama-server 加载了 `mmproj-Inkling-2-Mini-Uncensored-F16.gguf`，`/props` 返回 `modalities: {vision: true, video: true}`；直接发图测试能描述出「白色素面马克杯」。
- 问题在 DSH 的模型 profile：`inkling-model.yml` 里模型只声明了文本，DSH 因此按纯文本模型处理，界面上不提供图片输入。
- 修复：模型条目加 `input: [text, image]`，重启 DSH。
- 验证：DSH 对话框上传 `recipe-sample.png` 并问「这张图里有什么」，回复「图中是一只放在白色背景上的素白马克杯（右侧带弧形把手，底部有柔和阴影）」。

### 17:5x 回滚点：ComfyUI 从服务器移除

恢复步骤（如以后需要）：

1. `systemctl enable --now comfyui`；
2. Hub：`HUB_COMFY_ENABLED=1` 后重启；
3. DSH：把 `- id: ui-inkling-comfy / name: '@deepseek-ai/dsh-client-ui-inkling-comfy'` 加回 `packages/bundle/web-app/cordis.patch.yml`；宿主插件恢复路由与 ComfyUI 工具（旧版本可从仓库历史/备份取）；
4. `pnpm build:artifacts` + `bash /root/dsh-restart.sh`。
