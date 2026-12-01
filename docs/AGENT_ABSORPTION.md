# Agent 能力吸收笔记（DSH / Hermes）

> 源码位置：`third_party/deepseek-harness`、`third_party/hermes-agent`（本地克隆，已 gitignore）
> 许可：两者均 MIT（DSH © 2026 DeepSeek，Hermes © 2025 Nous Research）
> 固定版本：DSH `841f76d3` / Hermes `314dd0a7`（以 `third_party/upstream.json` 为准）

## 一、DeepSeek Harness 的结构

56 个包，核心是「一切都可插拔」：

| 层 | 包/文档 | 值得吸收的点 |
|---|---|---|
| 循环 | `packages/core/agent`、`docs/agent-lifecycle*` | 每轮从 session log 派生请求；步骤边界可插话；可取消 |
| 工具 | `packages/core/tools`、`docs/tool-execution-pipeline*` | 工具调用先落 `tool/call` 事件，再走 pre-execute → 守卫 → 执行 → post-execute → `tool/result`，UI 拿到 pending/completed 两张卡片 |
| 上下文 | `packages/compaction` | 工具结果裁剪、图片卸载、摘要压缩，避免长会话爆窗 |
| 技能 | `packages/skill` | 技能就是文件 + front matter，按需注入，不占常驻上下文 |
| 并发 | `packages/subagent`、`team` | 子代理独立上下文，主代理只拿结论 |
| 持久化 | `packages/session` | 追加式 JSONL + 投影缓存，可回放、可审计 |
| 治理 | `packages/guard`、`sandbox`、`interaction` | 拒绝优先、一次性授权、沙箱边界 |

## 二、Hermes Agent 的结构

Python 单体 + 插件化技能：

| 能力 | 目录 | 值得吸收的点 |
|---|---|---|
| 记忆策展 | `agent/agent_init_memory_provider.py`、`persistence/` | 定期 nudging：让模型自己决定「这条要不要长期记」 |
| 技能自进化 | `skills/`（13 个域） | 完成复杂任务后自动落成技能文件，下次直接复用 |
| 会话检索 | `persistence/`（FTS5） | 全文检索历史对话 + LLM 摘要，跨会话回忆 |
| 定时任务 | `cron/` | 自然语言描述的计划任务，结果投递到渠道 |
| 多渠网关 | `gateway/`、`plugins/` | 一个进程接 Telegram/Discord/Slack/CLI |
| 工具协议 | `tools/` | 协议驱动函数调用（JSON 动作），不依赖模型原生 tool-calling |

## 三、已经吸收进本项目的部分

1. **工具循环**（DSH `agent-loop` + Hermes 协议驱动）：`/api/agent`，模型输出 JSON 动作
   （search / fetch / kb / remember / final），最多 5 步，每步结果截断后回灌；最终答案流式输出并标注来源。
2. **记忆**（Hermes 记忆策展的简化版）：每轮后台抽取 1–3 条，按关键词+频次召回注入；支持 `remember` 工具让模型自己写。
3. **知识库**（DSH compaction 思路的轻量替代）：URL/文本入库 → 分块 → 关键词打分取 Top3 → `[K1]` 引用。
4. **工具结果裁剪**：每个观察结果截断到 2.5k/4k 字符，整体 12k 字符上限，避免多步后爆上下文。

## 四、还没做、建议按这个顺序补

| 优先级 | 能力 | 参考 | 说明 |
|---|---|---|---|
| P0 | 向量召回 | Hermes `persistence` + bge-m3 | 现在同义改写召回弱 |
| P0 | 会话全文检索 | Hermes FTS5 | SQLite FTS5 即可，跨会话找「上次说过什么」 |
| P1 | 技能文件 | DSH `skill` | 把「选品检查清单」这类流程固化成 md，按需注入 |
| P1 | 子代理 | DSH `subagent` | 长任务（批量选品/批量出图）拆并行 |
| P2 | 定时任务 | Hermes `cron` | 每日竞品抓取、周报 |
| P2 | 审批与沙箱 | DSH `guard`/`sandbox` | 工具执行前策略校验，危险动作二次确认 |

## 五、合规

移植或改写上游代码时，在文件头保留来源与 MIT 版权声明；不把上游整仓打进发布物。
本仓库只保留 `third_party/MANIFEST.md` 的引用说明，源码目录在本地且被 gitignore。
## 六、2026-12-01 本轮吸收记录

### 已落地

1. 向量召回：本地 Qwen3-Embedding-0.6B（Q8，CPU，1024 维，端口 8098），记忆与知识库片段都存向量；
   召回分数 = 0.65 × 余弦 + 0.35 × 字组重叠；相关问句余弦约 0.66 / 0.40，无关约 0.22，阈值取 0.35（关键词命中单独放行）。
2. FTS5 会话检索：messages_fts（trigram 分词，中文两字回退 LIKE），界面「搜历史」可跨会话定位原始对话。
3. Hermes 升级 54ebaa31 → 38b408d0，两点变化值得记住：
   - tools/approval.py：插件升级的工具调用在无人场景 fail-closed，且不给自己留「换路由绕过」的口子；
   - agent/system_prompt.py：不再把「可插话标记」教给 cron / 一次性会话，避免模型学个格式然后自己遵守。

### 后续要吸收（按优先级）

- P1 技能文件（DSH skill 形态）
- P1 子代理（DSH subagent）
- P1 审批与沙箱（以 Hermes 38b408d0 的 fail-closed 为准）
- P2 定时任务、观测指标
- P2 数据备份、注册闸门与限流

## 七、技能与子代理（2026-12-01 第二轮）

### 技能文件（DSH packages/skill 形态）

- 目录 inkling-hub/skills/*.md，front matter 写 name / description / when，正文是步骤；
- 命中方式：与用户问题做字组重叠，取 Top2 整篇注入；智能体模式里另给技能目录，可 action=skill 主动加载；
- 已内置三条：选品检查清单、商品图质检、义乌询价话术；
- CRUD：GET/POST/DELETE /api/skills，界面「技能」管理；技能是团队共享（不按用户隔离）。

### 子代理（DSH subagent 形态）

- POST /api/subagents 派发 → 后台 asyncio 任务独立跑（最多 4 步工具），只把结论写回 subagent_tasks；
- 与主对话隔离：不带历史、不污染当前上下文；界面「子代理」按列表轮询状态；
- 实测：3 步（search → fetch 被拦截 → search）后给出带价格的结论，并主动说明「抓取失败，仅有摘要」。

### 注意

- 该模型总先输出思考过程，非流式收口要给足 max_tokens，并在空正文时自动加倍重试（agent_final 已实现）。

## 八、审批 / 定时 / 观测 / 加固（2026-12-01 第三轮）

### ⑤ 审批闸门（Hermes 38b408d0 语义）

- 写类工具 save_knowledge 需用户确认：agent 发 approval 事件，前端弹「允许 / 拒绝」，120 秒无人响应即拒绝；
- 子代理与定时任务没有人类在场 → 直接 fail-closed，不执行；
- 拒绝后提示模型「不要重试同一操作」，避免它换个说法绕过。

### ⑥ 定时任务

- schedules 表 + 30 秒轮询；到期即跑 run_agent_task(interactive=False)，结论写入 last_result；
- 间隔下限 5 分钟；无人值守任务里的写操作同样 fail-closed；
- 实测：手动把 next_run_at 提前，任务在下一轮询内执行并落库。

### ⑦ 观测

- /metrics 暴露计数器（chat/agent/tool/search/fetch/approval/schedule）与 gauge（用户、会话、知识、记忆、待审批）；
- Prometheus 增加 inkling-hub 抓取目标（已 up），并新增 3 条告警：Hub 掉线、审批堆积、定时任务失败。

### ⑧ 加固

- 备份：/opt/inkling-hub/backup.sh 用 SQLite 在线 backup + gzip，保留 14 天，systemd timer 每天 03:40；
- 注册闸门：HUB_REGISTRATION=open|invite|closed，invite 时校验 HUB_INVITE_CODE；
- 登录限流：同邮箱+IP 15 分钟内 5 次失败后 429（fail-closed，不因密码正确而放行）。

### 踩坑记录（稳定性）

- WAL 下「读事务升级写」会直接 SQLITE_BUSY，busy_timeout 不生效；改为 db() 统一 BEGIN IMMEDIATE 后消失；
- 但 executescript() 隐式提交会与显式事务冲突，init_storage 必须走独立连接 —— 这是把服务改崩一次后修回来的。

## 九、沙箱 / 审计 / 并发限流（2026-12-01 第四轮）

- **沙箱**：工具参数统一过 check_tool_args（URL scheme/长度、可选域名白名单、正文与记忆长度上限）；
- **审计**：audit_events 记录每次工具调用的参数摘要、结果、拒绝原因，GET /api/audit 可查；
- **并发**：每用户 2、全局 4，超限 429；定时任务抢不到额度会跳过并记指标；
- **只读路径不加写锁**：auth、检索、列表、metrics 走只读事务，避免并发下被写锁拖住。

### 又一个锁的坑（这次是设计问题）

agent_chat 里把 `await retrieve_context()` 放在了 `with db()` 里面：等于抱着写事务去等
embedding 的 HTTP 调用，还会嵌套开新事务。并发两条 agent 就会把库锁死 10 秒以上，
表现为 500 database is locked。修法：所有 await 必须移出事务块；写事务只包纯 SQL。

## 十、ComfyUI 工作流 + 插件 + UI（2026-12-01 第五轮）

### ComfyUI 打通（生图 / 生视频）

- 新增 comfy.py：复用 /opt/ComfyUI 与 gpu-broker，**先租约（停 llama）→ 提交工作流 → 轮询 → 取产物 → 释放（拉起 llama）**，
  因为 A6000 48G 同时驻留 26B 模型与 ComfyUI 会爆显存；
- 生图：workflows/h3_t2i.json（MiniMax H3，6 步 LCM），768² 约 26 秒；
- 生视频：workflows/i2v_video.json（首帧图生视频），首帧可给图或自动先生成；
- 智能体动作 generate_image / generate_video；REST 为 /api/generate/image|video；
- 产物落到 data/uploads，走 /api/uploads 同源鉴权，Markdown 直接渲染 <img>/<video>。

### 插件（HTTP 工具）

- plugins.py：plugins/*.json 声明 {name, url, method, args, body}，URL/body 支持 {参数} 占位；
- 智能体动作 plugin；调用前需人工确认（fail-closed），只允许公网地址（HUB_PLUGIN_ALLOW_PRIVATE=1 可放开）；
- REST：/api/plugins 创建/列表/删除，界面「插件」可增删。

### UI

- 按 DSH 的 token 体系重做：深色中性底 + 琥珀强调色、分组侧栏、工具卡片、分段开关；
- 空状态给出「画商品图 / 查批发价」等可直接触发的建议，命中 agent 模式。


## 十一、提示词记忆 + 设置中心 + ComfyUI 上下文面板（2026-12-01 第六轮）

- **提示词记忆**：prompt_memory 记录「原话 → 实际提示词」，按 rating/uses 排序后作为 few-shot
  注入下一次改写；出图/出视频都自动学习，评分接口可纠偏。改写用 JSON 模式，失败回退模板。
- **设置中心**：账号（改密）、偏好（默认开关/主题）、项目（ComfyUI 默认、记忆条数与管理）、
  数据（导出 JSON / 清空）。放在左下角用户入口，不再另起一堆侧栏按钮。
- **ComfyUI 开关**：对话级 config（enabled/style/size/steps/enhance），关闭时服务端同时移除
  工具协议并拒绝 REST；面板就近出现在输入框上方（A2UI 式的上下文操作，而非全屏弹窗）。

