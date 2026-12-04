# DSH 侧栏 ComfyUI 页面（客户端插件方案）

## 目标

在 DSH（8100）右侧栏增加一个原生标签页「ComfyUI」，内嵌 8096 的工作台（参数、最近生成、主题联动），样式与 DSH 一致。

## 为什么不是简单反代

ComfyUI 没有 `--base-path`，前端资源全部是 `/assets/...`、`/api/...`、`/ws` 绝对路径，挂在 `8100/comfy` 会白屏。
因此必须走 DSH 自己的标签页容器（iframe 指向 8096 的页面），而不是把 ComfyUI 反代到 DSH 域名下。

## 实现路径（参考 `packages/client/ui-sidebar-browser`）

1. 新建包 `packages/client/ui-inkling-comfy`：
   - `package.json`：`name: @deepseek-ai/dsh-client-ui-inkling-comfy`，`exports[\"./client\"]`，`dsh.client.inject` 至少含 `@deepseek-ai/dsh-client-ui-sidebar-right`；
   - `src/client/definition.tsx`：返回 `SidebarRightTabDefinition { id, kind:'comfy', multiple:false, title, guide }`；
   - `src/client/index.ts`：`ctx.sidebarRightTabs.register(definition)` + 在 `sidebar.right.pane.tab` 注册 body（iframe `src=http://deployment.example.com:8096/#comfy`）；
   - `locale/zh.json`、`locale/en.json`：标题与说明文案（`verify-client-ui-i18n` 要求）。
2. 在 Web profile 组合里登记该插件（参考现有 `ui-sidebar-browser` 的登记位置）。
3. 服务器 `/opt/dsh` 上：`pnpm install`（链接新包）→ `pnpm run build:artifacts`（重建 client bundle）→ 重启 `bash /root/dsh-restart.sh`。
4. 验证：打开 8100，右侧栏出现「ComfyUI」标签，内嵌 8096 工作台可交互。

## 风险与回滚

- 客户端包构建失败会阻断 `build:artifacts`：先 `git stash` 或删除新包后重建；
- 保持 `/opt/dsh` 的 `/root/llama-inkling.service.bak` 式备份习惯：改动前 `cp -r packages/client/ui-inkling-comfy /root/backup/`；
- 回滚：删除 profile 中的登记行 + 删除包，重建后重启。

## 更低成本的替代（已可用）

DSH 里对助手说「ComfyUI 工作台地址」→ `comfy_workspace` 工具返回 8096 链接；8096 的工作台已包含参数面板、最近生成与主题联动。

## 现状

- 后端与工具：已集成（20 个原生工具）；
- DSH 侧栏页面：本方案已定，待实现与构建验证。

## 实现结果（2026-12-02 12:5x，已完成）

- 新包 `packages/client/ui-inkling-comfy` 已创建、注册进 web profile、构建通过（`build:artifacts` 8 gates / 410 artifacts），DSH 重启后右侧栏出现 **ComfyUI** 卡片。
- iframe 指向 **http://deployment.example.com:8188/**（ComfyUI 本体，无需 Hub 登录），而不是 `/#comfy`；原因是 Hub 没有 hash 路由且需要登录。
- CDP 验证：`Page.getFrameTree` 子框架为 `http://deployment.example.com:8188/`，页面渲染出完整工作流画布（UNet/CLIP/采样器/Manager/运行/队列）。
- 截图：`inkling-hub/screenshots/dsh-comfy-pane.png`。

### 回滚

`bash /root/dsh-comfy-rollback.sh`（还原 4 个 profile/锁文件、删除新包、重装并重建、重启）。

## 最终实现：原生面板（无 iframe，2026-12-02 13:2x）

按需求把 iframe 方案替换为 **DSH 原生面板**：

- 客户端 `packages/client/ui-inkling-comfy/src/client/ComfyBody.tsx`：React 表单（提示词、512/768/1024、2/4/6 步、配方下拉、生成按钮）、结果图、保存配方输入框、最近生成九宫格（点图回填提示词）。
- 宿主 `/opt/dsh/plugins/inkling/src/index.ts` 新增同源路由（`ctx.webServer.register`）：
  - `POST /inkling/comfy/generate` → Hub `/v1/tools/image` 或 `/v1/tools/recipe_image`；
  - `GET /inkling/comfy/gallery` → `/v1/tools/comfy_gallery`；
  - `GET|POST /inkling/comfy/recipes` → `/v1/tools/recipe_list` / `recipe_save`；
  - `GET /inkling/comfy/status` → `/v1/tools/comfy_status`；
  - `GET /inkling/comfy/file?name=…` → 直接读 `/opt/inkling-hub/data/uploads`，解决 Hub 图片需要登录的问题（同源、免鉴权图片）。
- 前端不再有 iframe；Hub 只作为数据/生成后端。

### 验证（CDP）

```
STATUS_ROUTE 200 {"enabled":true,...,"online":true}
PANEL_MODE native
CLICK_GEN ok
IMG_LOADED true [1, 512, 'http://deployment.example.com:8100/inkling/comfy/file?name=...png']
```

截图：`inkling-hub/screenshots/dsh-comfy-native.png`（面板 + 实际生成结果）。

## 三模式面板（2026-12-02 15:1x）

- **图片**：提示词 + 尺寸/步数/配方 + 生成 + 结果 + 保存配方 + 最近生成。
- **视频**：运镜提示词 + 首帧（自动生成或选最近生成图）+ 生成视频，结果用 `<video>` 播放。
- **套装**：套装名 + 产品描述 → 一键生成 7 张（主图/场景/卖点×2/细节/尺寸/对比），九宫格带 slot 标签。

宿主路由新增：`POST /inkling/comfy/video`（→ Hub `/v1/tools/video`）、`POST /inkling/comfy/set`（→ `set_create` + `set_generate`），文件代理扩展 mp4/webm/mov。

### 实测

```
TABS      ["图片","视频","套装"]
SET_READY true  [16, 16]        # 7 张套装 + 9 张历史，图片全部加载成功
VIDEO_READY true [".../inkling/comfy/file?name=fa42...mp4", 768, 5.17]
```

截图：`dsh-comfy-set.png`（套装九宫格）、`dsh-comfy-video.png`（视频结果）。

## 套装沉淀为配方套 + 耗时显示（2026-12-02 15:2x）

- Hub 新增 `GET /v1/tools/set_items?set_id`：返回套装的 slot/title/prompt/url/approved。
- 宿主新增 `POST /inkling/comfy/set_recipes {set_id, prefix}`：逐个 slot 调 `/v1/tools/recipe_save`，命名 `<prefix>-<slot>`。
- 面板：套装生成后出现「配方前缀 + 整套存为配方」；生成类按钮在耗时期间显示 `生成中… Ns`。

### 实测

```
PACK_ROUTE 200 {"saved":["套装-咖啡杯-main",...,"套装-咖啡杯-comparison"]}
RECIPES [7 个 套装-咖啡杯-*]
```

## 对话模式 + 内嵌完整编辑器（2026-12-02 15:4x）

面板标签变为「对话 / 图片 / 视频 / 套装 / 编辑器」。

### 对话模式（自然语言出图/出片）

- 宿主路由 `POST /inkling/comfy/chat` → Hub `POST /v1/tools/director`；
- Hub 侧复用确定性的 `maybe_director`：JSON 模式解析需求 → 回复理解与确认问题 → 用户说「可以，开始」后服务端直接调 ComfyUI，不依赖模型工具调用；
- 对话气泡里自动把 `![](url)` 渲染成图片、`.mp4` 渲染成视频（走 `/inkling/comfy/file` 代理）。

实测：

```
T1 生成一张产品图：白色咖啡杯放在木桌上，512 快检
→ 我理解的需求：类型 单图 / 产品 … / 回复「可以，开始」
T2 可以，开始
→ 已经出图：（图片直接显示在对话里）
CHAT_IMAGE true
```

### 编辑器模式

- 「编辑器」标签内嵌 `http://deployment.example.com:8188/`，节点画布、参数、队列都可操作；
- 另给「新标签打开」链接，方便大屏编辑。

截图：`dsh-comfy-chat.png`、`dsh-comfy-editor.png`。

## 插件形态定稿：无任何 iframe（2026-12-02 15:4x）

按「以插件形式接入、不要浏览器嵌法」的要求：

- 删除「编辑器」iframe 标签与「新标签打开」链接；面板只剩 对话 / 图片 / 视频 / 套装，页面内 `iframe` 数量为 0。
- ComfyUI 能力全部由插件提供：面板（React 原生组件）+ 宿主路由（`ctx.webServer.register`）+ 20 个原生工具。
- 工作流参数真正可调：给 `workflows/h3_t2i.json`、`i2v_video.json` 增加 `_meta_bindings`（`steps`/`scheduler`/`cfg`/`sampler`），并贯通 comfy.py → Hub `/v1/tools/*` → 宿主路由 → 面板。
- 面板新增：CFG、调度（simple/normal/karras/exponential/sgm_uniform）、种子（留空随机，填数字可复现）、视频步数与采样器、队列显示、中断。

### 验证

```
TABS     ["对话","图片","视频","套装"]
IFRAMES  0
CFG_FIELD ["尺寸","步数","配方","CFG","调度","种子"]
GEN_OK   true
```

截图：`dsh-comfy-plugin-panel.png`。
