# 共享 AI 层：一个后端，两个前端共用记忆与技能

> 目标：EcomFlow（工作台）与 inkling-hub（对话入口）不再各存一份记忆和技能。
> 一个「大后端」持有数据，两个前端读写同一套行。
>
> 落地时间：2026-12-02 · 代码：`backend/app/ai/`、`inkling-hub/{ecomflow_bridge,hub_main}.py`

---

## 1. 结论先说

| 项 | 合并前 | 合并后 |
|---|---|---|
| 记忆 | 工作台在 workspace 文档里（0 条）；hub 在自己的 SQLite（2 条） | 都在 EcomFlow Postgres `ai_memory`（workspace 级，内容哈希去重） |
| 技能 | 工作台文档 3 条；hub 7 个 markdown 文件 | 都在 `ai_skill`（10 条，来源标注 `hub-backfill` / `workbench-default`） |
| 谁在用 | 各用各的，换端就丢上下文 | 工作台 UI、hub 对话注入、MCP 工具面读同一份 |

线上实测：在工作台 `POST /api/memories` 写入一条，**立刻**能在 hub 的
`/api/ai/bridge/context` 里被检索到；反之 hub 写入也会落到 `ai_memory`（`source=hub:manual`）。

---

## 2. 架构

```
               ┌──────────────────────── EcomFlow 后端（唯一事实源）────────────────────────┐
工作台 UI ────►│ /api/skills, /api/memories（兼容层，老前端字段）                          │
               │ /api/ai/*（新接口，会话鉴权）                                             │
               │ /api/ai/bridge/*（X-Bridge-Token，服务间调用）                            │
               │                 ai_skill  /  ai_memory（Postgres, workspace 级）          │
               └───────────────────────────────────────────────────────────────────────────┘
                                        ▲
                    hub_main.py（包装 uvicorn 入口，不改 app.py）
                                        │  ECOMFLOW_BASE_URL + ECOMFLOW_BRIDGE_TOKEN
               ┌────────────────────────┴────────────────────────┐
               │ inkling-hub：retrieve_context 读共享记忆/技能     │
               │              insert_memory 双写（本地镜像 + 共享）│
               └─────────────────────────────────────────────────┘
```

三个设计决定：

1. **工作台是事实源**：EcomFlow 有 Postgres、备份、审计；hub 是对话前端。
2. **老接口不动**：`/api/skills`、`/api/memories` 保留原字段（`instructions`/`trigger_keywords`/
   `title`/`tier`），内部改读写 `ai_*`，所以工作台设置页**零改动**就换成共享库。
3. **不改 hub 的 app.py**：另一个 workstream 正在改它，所以用 `hub_main.py` 包装入口，
   import 后原地替换两个函数；系统服务改 `uvicorn hub_main:app`。

另外，工作台 UI 的列表来自 `/api/state`（不是 `/api/skills`），所以
`build_state` 里也把 `skills` / `memories` 换成共享库（读不到时回退文档，保证工作台能打开）。
左侧导航的计数随之变成「技能与插件 10 / 记忆与进化 2」：

![工作台设置页里的共享技能](shared-skills-in-workbench-2026-12-02.png)

---

## 3. 数据模型

`ai_skill`（每工作区 slug 唯一）

| 字段 | 说明 |
|---|---|
| slug / name / description | 与 hub 的 markdown front matter 对齐 |
| when_to_use / tags | `when:` 原文与切分后的触发词（中英混合匹配用） |
| body | 正文步骤 |
| source | `hub-backfill` / `workbench-default` / `workbench` |
| enabled | 关闭后不参与召回（仍可读） |

`ai_memory`（每工作区 content_hash 唯一）

| 字段 | 说明 |
|---|---|
| content / content_hash | 归一化（空白折叠）后哈希，重复写入返回既有行 |
| kind | fact / preference / project |
| source | `hub:manual` / `hub-backfill` / `workbench` … |
| use_count / last_used_at | 被召回的次数与时间 |

召回算法（纯函数，`app/ai/core.py`）：中文二元组 + 拉丁词集合，按交集打分，取 TopN；
无关查询返回空，不硬凑。

---

## 4. 接口

| 方法 | 路径 | 鉴权 | 用途 |
|---|---|---|---|
| GET/POST | `/api/ai/skills` | 会话 | 共享技能 CRUD（新前端用） |
| PATCH/DELETE | `/api/ai/skills/{id}` | 会话 | 同上 |
| GET/POST | `/api/ai/memories` | 会话 | 共享记忆（GET 支持 `?query=` 召回） |
| DELETE | `/api/ai/memories/{id}` | 会话 | 删除 |
| GET | `/api/ai/bridge/context?query=…` | `X-Bridge-Token` | hub 注入用：技能 + 记忆 |
| POST | `/api/ai/bridge/memory` | `X-Bridge-Token` | hub 写入记忆（去重） |
| GET | `/api/ai/bridge/skills` | `X-Bridge-Token` | hub 拉技能目录 |
| GET/POST/PATCH/DELETE | `/api/skills`、`/api/memories` | 会话 | **兼容层**：老前端字段，读写共享库 |

桥的失败姿态：`AI_BRIDGE_TOKEN` 未配置 → 桥接口 **503**；token 不匹配 → **401**。

---

## 5. 迁移与回填（已执行，可重复跑）

```
hub 7 个 skills/*.md  -> ai_skill (source=hub-backfill)
hub SQLite memories   -> ai_memory (source=hub-backfill, 按 content_hash 去重)
工作台文档 skills 3 条 -> ai_skill (source=workbench-default)
```

实测输出：

```
migrated 3 document skills; total shared skills: 10
skills=10  memories=2
hub-backfill     | 广告片分镜 / 商品图质检 / 选品检查清单 / 亚马逊产品图套装 /
                   义乌询价话术 / Ozon 产品图套装 / TikTok 带货短视频
workbench-default| 视觉导演 / 质检闸门 / Ozon 商品图规范
```

重复执行只会更新不重复插入（`content_hash` / `workspace+slug` 唯一约束兜底）。

---

## 6. 验证（线上真机）

```
工作台 GET /api/skills    -> count 10（含 hub 的 7 条，isBuiltin=true，trigger_keywords 保留）
工作台 GET /api/memories  -> count 2（hub 回填的两条）
工作台 POST /api/memories -> 立刻出现在 hub 桥上下文：
    bridge context(query=白底 卖点) -> memory: 客户要求：所有主图必须纯白底，卖点不画进图里
    skills: ['ozon-image-set', 'ozon-product-image']
hub POST /api/memories     -> ai_memory 出现 source=hub:manual 的同一内容（双写）
```

---

## 7. 已知限制（如实记录）

| 限制 | 说明 | 下一步 |
|---|---|---|
| hub 的技能编辑仍写文件 | hub 的 `/api/skills` CRUD 操作 `skills/*.md`；共享库以 EcomFlow 为准 | 用 `scripts/sync_hub_skills.py` 把 md 差异推进共享库（已提供，可 `--dry-run`）；或让 hub 技能页只读 |
| hub 删除记忆只删本地 | hub 的 DELETE 改的是自己 SQLite；共享库那条还在 | 给桥加 DELETE，或 hub 记忆页改调共享接口 |
| hub 列表读本地表 | 靠**双写**保持一致；历史数据靠回填 | 可改为直接读桥的 GET |
| 桥不可用即回退 | hub 连不上 EcomFlow 时用本地 SQLite，聊天不中断（最终一致） | 恢复后由回填补齐 |
| 无用户级隔离 | 记忆/技能是**工作区级共享**，不是每人一份 | 若要多用户隔离，需在两张表加 owner 维度 |

---

## 8. 以后怎么用

- **加一条记忆**：工作台设置页「记忆」或 hub 聊天里让它记（两条路都落 `ai_memory`）。
- **加一个技能**：工作台设置页「技能」新建（写 `ai_skill`），hub 下一轮就会按关键词召回。
- **改 hub 的触发词**：改技能的 `trigger_keywords`（即 `when:`），两边同时生效。
- **运维**：`AI_BRIDGE_TOKEN` 在 `/opt/ecomflow/.env`；hub 的 unit 里有
  `ECOMFLOW_BASE_URL` / `ECOMFLOW_BRIDGE_TOKEN` / `ECOMFLOW_WORKSPACE_ID`。
