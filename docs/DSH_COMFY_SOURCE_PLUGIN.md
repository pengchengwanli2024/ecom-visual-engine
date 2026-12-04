# 把 ComfyUI 前端源码接入 DSH 插件：方案与评估

## 现状

- 服务器上的 ComfyUI 0.46.0，前端是已构建的 Vue 3 应用（`comfyui_frontend_package` 1.59.15，127MB 静态包，index.html + assets）。
- DSH 插件体系：宿主插件（TS，可注册 tools / webserver 路由）+ 客户端插件（React 组件，打包进 DSH client bundle）。
- 我们已有：宿主路由、原生面板、20 个工具；缺的是把 ComfyUI 的**节点画布前端**搬进插件。

## 为什么不能“像装依赖一样装进来”

ComfyUI 前端不是组件库，是一个独立的 SPA：

1. 入口 `index.html` 自动挂载 Vue 到 `#app`，并假设自己拥有整页（body 背景、滚动、全局样式）；
2. 所有请求走相对路径 `/api/*`、WebSocket `/ws`，默认同源；
3. litegraph 画布依赖全屏容器尺寸、pointer 事件、`window` 级监听；
4. 有大量全局状态（`window.__CONFIG__`、扩展注册表）。

把它放进 DSH 的 React 插件里，等于**在宿主页面里再跑一个 Vue 应用**，需要：改写 API 基址、隔离样式、处理路由/WS、避免两个应用的全局冲突。这是移植级工作，不是配置。

## 可行路径（按成本排序）

### A. 前端资产 + 运行时挂载（无 iframe）

1. 宿主插件把 ComfyUI 静态包挂到 `/inkling/comfyui/`，并代理 `/inkling/comfyui/api/*` 与 `/ws` 到 8188；
2. 注入运行时配置（`window.__CONFIG__` / `<base href>`）让前端把 API 基址指向代理路径；
3. 客户端插件创建容器 div，动态加载前端入口模块，让 Vue 挂载进来；
4. 处理样式隔离（shadow DOM 或作用域前缀）、尺寸、刷新恢复。

**工作量**：2–4 个工作日级；风险：前端升级可能破坏挂载假设。

### B. 同源 iframe（已被你排除）

1 小时级，但仍是浏览器嵌法。

### C. 只保留插件能力（当前状态）

参数级操作：对话/图片/视频/套装 + CFG/调度/种子/采样器/队列/中断 + 20 个工具；没有节点画布。

## 建议

如果目标是“在 DSH 里边拖节点边生成”，只能走 A，且建议先在独立分支/插件包里做，不污染现有面板；
如果日常主要是“说需求 → 出图/出片 → 存配方”，当前 C 已经覆盖，A 的投入产出比不高。

我可以按 A 开始：先做宿主静态+API+WS 代理，验证 ComfyUI 前端能在 `/inkling/comfyui/` 独立启动，再做 Vue 挂载。

## 阶段 1 完成：ComfyUI 前端由 DSH 插件托管（2026-12-02 15:5x）

已在宿主插件里实现：

- `GET /inkling/comfyui/`：读取 `comfyui_frontend_package` 的 `index.html`，注入 fetch/WebSocket 前缀垫片后返回；
- `GET /inkling/comfyui/*`：静态资源（assets、字体、扩展脚本），未命中回源 8188；
- `/inkling/comfyui/api/*`：HTTP 代理到 `127.0.0.1:8188`；
- `/inkling/comfyui/ws`：WebSocket upgrade 代理到 8188 `/ws`。

验证（headless Chrome，直接访问 DSH 同端口）：

```
API_PROXY 200 {"system": {..."comfyui_version": "0.46.0"...}}
APP {"children":2,"canvas":1,"title":"*Unsaved Workflow - ComfyUI"}
menu: 资产 / 节点 / 模型 / 工作流 / 应用 / 模板 / 说明 / 控制台 / 快捷键 / 设置
```

即 ComfyUI 的完整节点画布现在跑在 **DSH 自己的 8100 端口、DSH 插件提供的路径** 下，不再依赖 ComfyUI 的 web 服务。

截图：`dsh-comfyui-source-mount.png`。

## 阶段 2（待做）：挂进面板 DOM

把该页面作为 Vue 实例挂到面板容器里（不 new iframe），需要处理：
1. 面板内创建 `#vue-app` 容器并动态加载入口模块；
2. 样式隔离（shadow DOM 或前缀化）；
3. 尺寸/滚动归属、单实例约束、卸载清理。
前端是自挂载 SPA，Phase 2 需要试跑并处理全局样式冲突，属于剩余工作。

## 阶段 2 完成：ComfyUI 直接挂进面板（2026-12-02 17:2x）

面板新增「工作流」标签，ComfyUI 的 Vue 应用直接挂载到面板 DOM（**无 iframe**）：

- 宿主提供 `/inkling/comfyui/` 静态 + API + WebSocket 代理（阶段 1）；
- 客户端在挂载前安装作用域垫片：只改写 ComfyUI 的 API 白名单（prompt/queue/history/object_info/userdata/system_stats/features/global_subgraphs/jobs 等），不碰 DSH 自身请求；
- fetch + XMLHttpRequest + WebSocket 三种通道都改写，否则 `/api/users`、`/api/i18n`、`/api/jobs` 会 404；
- 卸载时恢复原始 fetch/XHR/WebSocket。

### 验证

```
canvas: 2   iframes: 0   menus(节点/运行): true
BAD: 仅 userdata 可选文件 404 与 sentry 遥测 429（无功能影响）
ERRS: []
```

截图：`dsh-comfyui-in-panel.png`。

### 已知限制

- 面板宽度有限，节点画布会被压缩；用 DSH 标签栏的「全屏」按钮展开体验更好；
- ComfyUI 的全局样式会注入页面（body 背景等），视觉上暂未做 Shadow DOM 隔离；
- Sentry 遥测请求被网络阻断（429），不影响功能。
