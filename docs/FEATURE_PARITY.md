# 功能对照：8096 Hub ↔ 8100 DSH

结论：DSH 原生覆盖了会话、工作区、定时任务、子代理、审批；Hub 通过 MCP 供给了搜索/抓取/知识库/记忆/出图/出视频/技能读取。剩下的独有能力集中在账号与 API、管理界面、运维监控和 ComfyUI 工作台。

|---|---|---|---|
| 聊天 / 流式 / 多模态 | /api/chat、/v1/chat/completions | 原生会话（已验证） | DSH 原生覆盖 |
| 模型接入 | llama.cpp :8080 | pi-ai 路由（dsh-config/inkling-model.yml） | 已吸收 |
| 联网搜索 | web.py search | MCP inkling_search | 已吸收 |
| 抓取网页 | web.py fetch + SSRF 防护 | MCP inkling_fetch | 已吸收 |
| 知识库检索 | 向量 + 字符二元组混合召回 | MCP inkling_kb | 已吸收（只读） |
| 写记忆 | memories 表 + 抽取 | MCP inkling_remember | 已吸收（只写） |
| 出图 | comfy.py + GPU 租约 | MCP inkling_image | 已吸收（工具调用未通） |
| 出视频 | comfy.py i2v | MCP inkling_video | 已吸收（工具调用未通） |
| 技能读取 | skills/*.md | MCP inkling_skills | 已吸收（只读） |
| 技能创建 / 删除 | /api/skills + 文件写入 | 无 | 待迁 |
| 知识库 / 记忆管理 | 两个 modal + 增删接口 | 原生工具 kb_add / kb_search（无界面） | 已吸收（工具）/ 界面待迁 |
| 插件（HTTP 工具） | plugins.py + 审批 | 无（DSH 插件是代码级） | 待迁 / 可保留 |
| 定时任务 | schedules 表 + 轮询执行 | 原生工具 4 件套 + 自动化任务页 | DSH 原生覆盖，可下线 |
| 子代理 | subagent_tasks + 独立上下文 | 原生子智能体 | DSH 原生覆盖，可下线 |
| 审批 | APPROVALS + fail-closed | 原生访问模式 / 自动授权审查 | DSH 原生覆盖，可下线 |
| 会话 / 工作区 | conversations + workspaces | 原生会话 / 工作区 | DSH 原生覆盖，可下线 |
| 会话全文检索 | messages_fts（trigram） | 无中文 FTS | 保留 |
| 轨迹 | trace_events 持久化 | 原生轨迹页 | 保留（历史数据） |
| 注册登录 / 多用户 | users/sessions/邀请码 | 单机 token URL | 保留（Hub 独有） |
| API 密钥 + /v1 | api_keys + OpenAI 兼容层 | 无 | 保留 |
| 指标 / Prometheus | /metrics + 告警规则 | 无 | 保留 |
| 备份 | backup.sh + timer | 无 | 保留 |
| ComfyUI 工作台 | 参数 / 最近生成 / 主题联动 | 无（只有工具） | 保留 / 待迁 |
| 提示词记忆 | prompt_memory | 无 | 保留（可加 MCP 读） |
| 主题 / 命令面板 / Dock 等 UI | 自研 | DSH 自带 | 可下线（被 DSH 取代） |
| 并发 / 限流 | acquire_run | DSH 无等价 | 保留（随 /v1） |

## A. Hub 可下线（DSH 原生已覆盖）

1. 聊天界面与会话流（`/api/chat`、`static/` 的会话 UI）；
2. 定时任务（DSH 有 4 个 schedule 工具 + 自动化任务页，支持 RFC 5545 重复与投递）；
3. 子代理（DSH 原生子智能体）；
4. 审批与 fail-closed（DSH 有访问模式与自动授权审查）；
5. 会话列表 / 工作区分组（DSH 原生工作区）。

**下线前置**：这些模块里的数据（conversations / schedules / subagent_tasks）需要先归档或迁移，否则删除即丢失历史。

## B. 待迁（Hub 有、DSH 没有，需要补 MCP 写工具或插件）

1. 知识库与记忆的**管理**（新增/删除/导入），现在 MCP 只有读与写记忆；
2. 技能的创建/删除（MCP 只读列表）；
3. 插件（HTTP 工具）——可保留 Hub 侧实现，通过 MCP 暴露 `inkling_plugin`；
4. ComfyUI 工作台（参数、最近生成、主题联动）——可作为独立页面或 MCP 参数化；
5. 中文会话全文检索（DSH 没有 trigram FTS，需要自带）。

## C. 必须保留（Hub 独有，DSH 没有等价物）

1. **注册登录 / 多用户 / 邀请码**；
2. **API 密钥与 `/v1` OpenAI 兼容入口**——外部 IDE/客户端靠它；
3. **审计**（可导出、可查询；DSH 只有会话日志）；
4. **Prometheus 指标与告警规则**；
5. **备份**（SQLite 在线备份 + 14 天保留）；
6. **并发/限流**（保护单卡模型）。

## D. 删除顺序建议

1. 先迁 B 组的读写能力（MCP 写工具），确认 DSH 对话里能完成知识库/技能管理；
2. 再决定 `/v1` 与小网关：要么保留 Hub 纯 API 进程，要么单独拆网关；
3. 归档 conversations/schedules/subagent_tasks 后，才删 A 组的 UI 与接口；
4. C 组永远保留，与页面无关（systemd + SQLite + Prometheus）。

## E. 现状证据

- DSH：`http://deployment.example.com:8100`，官方 UI；Inkling 模型已接通（实测 11s 回复）；MCP 进程在线且 `tools/list` 有记录；
- Hub：`http://deployment.example.com:8096`，2 个用户、1 个从未使用的 API Key、2 段对话；无外部调用迹象；
- 工具调用：MCP 已注册，但 Inkling 在工具提示下只输出思考、不产生 `tool_calls`（见 MIGRATION_TO_DSH.md）。
## F. 退出开关（已实现）

Hub 支持 API-only 模式：`HUB_UI_ENABLED=0` 时 `/` 返回服务信息 JSON，`/api/*`、`/v1/*`、`/metrics` 照常工作。
这样在 DSH 接管页面后，可以先把 8096 降级为后端，而不必立即删代码；确认无回归后再移除 A 组模块。

## G. MCP 工具清单（16 个）

读取：`inkling_search`、`inkling_fetch`、`inkling_kb`、`inkling_kb_list`、`inkling_skills`、`inkling_session_search`、`inkling_generations`、`inkling_plugin_list`

写入：`inkling_remember`、`inkling_kb_add`、`inkling_kb_delete`、`inkling_skill_save`、`inkling_skill_delete`；调用：`inkling_plugin_call`

生成：`inkling_image`、`inkling_video`

已验证：kb_add 落库并切块向量化（1 段）、kb_list 返回、skill_save 写文件、skill_delete / kb_delete 清理；DSH 重启后重新 `tools/list`。

## H. 本轮新增（16 个工具）

`inkling_session_search`（中文 trigram 检索历史会话）、`inkling_plugin_list`、`inkling_plugin_call`、`inkling_generations`（最近生成）。
已验证 tools/list=16、plugin_list 返回、generations/session_search 正常（当前无数据时返回空数组）。

## I. 架构转向（2026-12-02）

集成方式从 MCP 改为 **DSH 原生工具插件**：`inkling-hub/dsh-plugin/index.ts` 注册 8 个工具，经 Hub 的 `/v1/tools/*` 访问数据与 ComfyUI。
MCP 版本保留在仓库但不再启用；技能读写目前仍在 MCP 版本里，下一步迁移为原生工具。

## J. ComfyUI 集成现状（2026-12-02）

- **后端已集成**：`comfy.py` + 两个 workflow，GPU 租约、提示词扩写、图生视频、ffmpeg 合成；今天所有图/片都由它产出。
- **Hub 8096**：ComfyUI 工作台（iframe + 参数 + 最近生成 + 主题联动）。
- **DSH 8100**：原生工具已覆盖生成（`image_generate`/`video_generate`/`image_from_recipe`/`film_*`），本轮新增 `comfy_status`、`comfy_gallery`、`comfy_workspace`（共 20 个工具，日志确认）。
- **限制**：ComfyUI 没有 `--base-path`，无法干净地反代到 8100 子路径；在 DSH 侧栏加页面需要客户端 React 插件并重建 DSH client bundle，属于独立里程碑。
- 现状入口：DSH 对话里问「ComfyUI 状态 / 最近生成 / 工作台地址」即可拿到链接。
