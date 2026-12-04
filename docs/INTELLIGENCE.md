# 运营智能闭环（Operations Intelligence）

> 目标：把 EcomFlow 从「批量视觉生产工具」推进到「能自己观察、给出可执行建议、
> 受控执行、留下审计」的平台。本文说明它是什么、怎么用、怎么验证、还差什么。
>
> 更新：2026-12-01 · 代码：`backend/app/intel/`、`backend/app/agent/`、`frontend/src/components/OpsIntelPanel.tsx`

---

## 1. 它解决什么问题

平台此前能跑完整链路，但**判断仍然靠人**：谁在失败、为什么失败、卡在哪、下一步做什么，
都要人去翻数据库和日志。运营智能层把这件事变成三件事：

1. **观察**：把任务、SKU、上架、采集四张表聚合成一组确定性的数字；
2. **建议**：用规则把数字翻译成「今天该做什么」，每条都带证据和影响；
3. **受控执行**：只对白名单动作放行，执行前重新核对实时状态，执行后写业务级审计。

它不做的：不替人做审批、不自动向平台写入、不猜缺失数据（缺就是 `null`，不是 0）。

---

## 2. 分层

| 模块 | 职责 | 有无 I/O |
|---|---|---|
| `app/intel/signals.py` | 把行数据聚合成快照（产能/质量/队列/上架/采集/数据缺口） | 纯函数 |
| `app/intel/advisor.py` | 规则引擎：快照 + 明细 → 建议列表 | 纯函数 |
| `app/intel/brief.py` | 把快照渲染成 Markdown 日报 | 纯函数 |
| `app/intel/actions.py` | 动作白名单、参数校验、执行（当前只有 retry_tasks） | 只调现有服务 |
| `app/intel/collect.py` | 唯一读写数据库的模块（SQLAlchemy） | 有 I/O |
| `app/intel/routes.py` | `/api/intel/*` | 有 I/O |
| `app/agent/` | 工具面：把既有能力包成可被 agent/MCP 调用的工具 | 有 I/O |

这么切的原因：决策逻辑必须能在没有数据库的机器上被单测覆盖（`backend/tests/test_intel_signals.py`、
`test_intel_advisor.py` 一共 25 个用例，不连库）。

---

## 3. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/intel/brief?window_hours=24` | 简报：数字 + **与前一窗口的趋势** + 建议（面板一次拿全） |
| GET | `/api/intel/suggestions?window_hours=24` | 只要建议列表 |
| POST | `/api/intel/suggestions/{id}/apply` | 执行一条建议（body 可取 `window_hours`；目前只允许 `retry_tasks`） |
| GET | `/api/intel/reports?limit=20` | 日报历史（不含正文） |
| POST | `/api/intel/reports` | 生成并归档一份日报 |
| GET | `/api/intel/reports/{id}` | 单份日报（含 Markdown） |
| GET | `/api/intel/render-preview` | 调试用：返回同源 Markdown，不落库 |
| GET | `/api/intel/effect?days=7` | 过去 N 天每次执行建议的回收率（按规则聚合） |
| GET | `/api/intel/readiness` | 哪些能力被缺配置挡住、缺哪个环境变量、补上后能做什么 |
| POST | `/api/commerce/listing/ozon/lookup` | 只读查 Ozon 类目/类型 id（`description_category_id` + `type_id`） |
| GET/PUT/DELETE | `/api/commerce/sku-costs/{sku_id}` | SKU 成本档案（售价/成本/费率），毛利建议的数据来源 |
| GET | `/api/commerce/sku-costs/export` | 导出全部 SKU 成本档案 CSV（未填的留空可回填） |
| POST | `/api/commerce/sku-costs/import` | 按 `sku_code` 批量导入 CSV；坏行逐条报告，好行照常生效 |

### 3.2 成本 CSV 批量导入

逐个 SKU 点 11 个字段不现实，所以成本档案支持 CSV 往返：

```csv
sku_code,currency,price,purchase_cost,domestic_shipping,packaging,fulfillment_cost,electronic_fee,commission_rate,payment_rate,return_rate,ad_rate
CSV-A,EUR,19.9,8,1.5,0.4,2,0.3,0.15,0.02,0.03,0.1
CSV-B,EUR,,,,,,,,,,
```

规则：

- 表头必须含 `sku_code`，未知列**直接拒绝**（防拼写错误静默丢数据）；
- 空格子 = 该字段不填（**不是 0**），因此不完整档案照样可以存，只是会算 HOLD；
- 每一行都过与单条保存相同的校验（`validate_partial`）；坏行返回 `{line, sku_code, error}`，
  **不影响其它行**；
- 导出包含全部 SKU（未填的行留空），改完直接导回即可。
| POST | `/api/intel/reports/{id}/push?force=false` | 把日报推到配置的 webhook（已发过则跳过，`force=true` 才重发） |
| GET | `/api/agent/tools` | 工具目录（13 个只读工具，含 `intel.readiness`、`listing.ozon_*`、`system.queue_capacity` 与管理员只读 `maintenance.retention_preview`） |
| POST | `/api/agent/tools/{name}` | 调用一个工具（HTTP 直调形态） |
| POST | `/api/mcp` | **真 MCP 端点**（JSON-RPC 2.0，见 3.1） |

写接口最小角色：`/api/intel/*` 的 POST 是 **editor**；`/api/agent/tools/*` 与 `/api/mcp`
由工具自带的 `required_role` 决定（路径层只要求 viewer，否则 viewer 级工具会被中间件抬成 editor）。

### 3.0 配置就绪（把"阻塞"变成产品里能看见的东西）

`GET /api/intel/readiness` 返回三块能力的状态：**真实上架**、**日报推送**、**经营数据**。
被挡住时不是一句"未配置"，而是逐条给出：

```json
{"blocked":[{"id":"listing_publish","title":"真实上架（Ozon 直连或网关）",
  "env":["LISTING_OZON_CLIENT_ID","LISTING_OZON_API_KEY","LISTING_PUBLISHER_URL","LISTING_PUBLISHER_TOKEN"],
  "effect":"上架停在本地模拟（SIMULATED），不会产生任何真实平台回执",
  "blocked_effect":"第 3 项交付目标无法闭环",
  "unlocks":"提交会拿到平台真实回执（CONFIRMED / REJECTED / UNKNOWN）"}]}
```

判定规则：一项能力只要**任意一组**变量齐全就算就绪（Ozon 直连或网关二选一）；
空白字符串不算配置；适配层把大写环境变量映射到小写设置字段，改动只在 `app/intel/readiness.py` 一处。

### 3.1 MCP 接入（替代原来的"只握手"桩）

`POST /api/mcp` 实现了 MCP 客户端需要的最小子集：`initialize`、`ping`、`tools/list`、
`tools/call`、`notifications/*`。传输是"一问一答的 HTTP JSON"（streamable HTTP 去掉 SSE 推送）。

```bash
TOKEN=<登录后的会话 token>
curl -s localhost:8000/api/mcp -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
# => {"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false}},
#               "serverInfo":{"name":"ecomflow-studio", ...}}}

curl -s localhost:8000/api/mcp -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"commerce.unit_economics","arguments":{"currency":"EUR","price":29.9,"purchase_cost":8}}}'
```

**互操作性已验证**（2026-12-02，官方 `mcp` Python SDK 2.3.0 的 streamable-http 客户端）：

```
initialize -> ecomflow-studio 0.1.0 2025-06-18
tools -> ['commerce.unit_economics', 'commerce.restock_plan', 'commerce.input_schema',
          'listing.preflight', 'intel.brief', 'intel.effect', 'system.health']
unit_economics is_error: False
intel.brief is_error: False | text_len: 5288
bad args is_error: True  | invalid_arguments: $.price: below_minimum
MCP CLIENT OK
```

约定：

- **必须登录**：匿名 401（工具面不做匿名开放）。
- 工具级失败（参数错、角色不足、业务异常）返回 `result.isError=true` 而不是 JSON-RPC error，
  这样客户端能拿到可读原因；未知工具返回 `-32602`，未知方法返回 `-32601`。
- 每次 `tools/call` 写一条审计，**拒绝也写**（谁试图调用了什么）。
- 通知（`notifications/initialized`）返回 202 无正文。

---

## 4. 规则

| 规则 | 触发 | 动作 | 为什么这么定 |
|---|---|---|---|
| `near_miss` | 失败任务分数在 [阈值-0.3, 阈值) | retry_tasks（自动） | 差 0.02 分不是质量问题，重试能救 |
| `retry_failed` | 窗口内其他失败任务 | retry_tasks（自动） | 失败任务输入仍可复用，重试不产生外部写入 |
| `stalled_queue` | 排队 >10 分钟 / 渲染心跳 >5 分钟 | 人工 | 可能是 worker 挂了或租约被占，盲目重排会加重阻塞 |
| `quality_drop` | 样本 ≥5 且通过率 <60% | 人工 | 先查提示词与货源图，加队列只会放大废片 |
| `missing_source_images` | SKU 有任务但无货源图 | 人工 | 无图时几何分只能给中性分，天花板约 7.48 |
| `stale_frozen_release` | FROZEN 超 24 小时 | 人工 | 四眼原则：申请人不能自批 |
| `unknown_release` | 上架回执 UNKNOWN | 人工 | 结果不确定只允许只读复核，重发会造成重复商品 |
| `collection_stalled` | 采集租约过期仍 RUNNING | **无动作**（信息） | 任务还是 RUNNING，采集服务不接受重试；守护进程每分钟会把它标记为 UNKNOWN |
| `collection_retry` | 采集已 FAILED/UNKNOWN 且未用满次数 | retry_collection（一键） | 终态才能 `retry_of`；幂等键由 job id 派生，重复点不会重复请求 |
| `commerce_not_connected` | 没有销售/库存快照 | 无（说明性） | 缺数据就不给库存结论，避免误补货 |
| `commerce_snapshot_stale` | 快照超过 24 小时 | 无（去采集面板） | 过期快照的覆盖天数不可信 |
| `stock_out` | 库存 0 但有销量 | 无（人工决策） | 补货量与资金是业务决策，系统不代采、不改平台库存 |
| `low_cover` | 覆盖天数 < 7 天 | 无（人工决策） | 同上；提示里给出覆盖天数与日销 |
| `inventory_incomplete` | 只在销售或只在库存里出现 | 无（补采集） | 数据不全会让经营概览保持 HOLD |
| `low_margin` | 已录成本且贡献毛利率 <15%（<5% 升为 high） | 无（定价决策） | 定价与采购是业务决策；只给数不清结论 |
| `cost_profile_incomplete` | 录了成本但缺字段 | 无（补录） | 缺参数算 HOLD，绝不用 0 代替 |
| `cost_profile_invalid` | 存了非法数值（例如负售价） | 无（修正） | 保存时已校验，历史脏数据仍要提示 |
| `cost_not_configured` | 有任务的 SKU 一个成本都没录 | 无（补录） | 没有成本就没有毛利，不能猜 |

排序：severity（high → medium → low），同级按规则名与 id，结果稳定可 diff。

### 4.0 趋势（和"前一个窗口"比）

绝对数字说"今天失败 4 个"，趋势说"比昨天多 4 个"——后者才是要行动的信号。

`brief.trend` 给出四组 `{now, previous, delta}`：完成、失败、通过率、平均分；
比较窗口是**紧邻的、相同长度**的上一段。没有可比样本时 `delta` 是 `null`（显示「—」），
不折算成 0。日报 Markdown 里也会多一行：

```
- 较前 24 小时：完成 +2 · 失败 -1 · 通过率 +15.0pp
```

实现代价为零额外查询：同一批行数据用 `now - window` 再算一遍纯函数。

### 4.1 无效规则自动降级

规则不是永久信任的。`build_brief` 每次都会把近 **30 天**的执行效果喂回规则引擎：

- 同一规则**执行 ≥5 次**、且所有有结论的任务里**一次都没回收** → 该规则的建议**降一级**
  （high→medium、medium→low），并在 `detail` 末尾写明「过去 N 次执行、M 个有结论的任务里 0 个回收，已自动降低优先级」；
- **只降不升**：自动机制永远不会把规则提回来；
- 一旦出现回收（回收率 > 0），降级立即解除——说明规则又有用了；
- 降级只影响排序与视觉优先级，**动作仍然保留**（不因为历史差就把功能删掉）。

实现：`advisor.apply_effect_penalty()` + `effect.rule_stats()`；效果数据取不到时
（例如旧库还没有审计表）会 fail-soft：只记日志，建议保持原样，不会让简报整体失败。

---

## 5. 安全边界

- **白名单**：`ALLOWED_ACTION_TYPES = {"retry_tasks"}`，其他类型一律 409。
- **执行前重算**：`apply` 不信任前端传来的参数，重新跑一遍简报并比对 suggestion id；
  状态变了就 409（`intel_suggestion_stale`），不会执行过期建议。
- **状态复核**：重试前逐个检查任务仍在 `FAILED/TIMED_OUT`；已完成的任务绝不会被复活。
- **队列不可用即拒绝**：`arq` 为空时返回 503（`intel_action_unavailable`），
  而不是把任务置为 PENDING 让它永远卡住。
- **审计只写一条**：`apply` 写业务级 `AuditEvent(action="INTEL_APPLY")`，
  并设置 `request.state.audit_written`，中间件不再补写通用行（agent 工具同理）。

---

## 6. 自动化与推送

`backend/app/worker.py` 通过 `generate_daily_intel_reports` 在每天 **北京时间 08:00** 出报，并以北京时间的日期判断当天是否已生成日报。

- 每个工作区写一份 24 小时日报（`intel_report` 表，含 Markdown 与结构化 payload）。
- **幂等**：当天已有报告就跳过；`run_at_startup=False`，重启不会补写。
- 生成后立即尝试推送到 `INTEL_DIGEST_WEBHOOK`，把投递结论写回
  `payload_json.delivery`（`sent` / `skipped` / `failed` + 原因）。
- 失败不会影响渲染任务：它是独立 cron，异常只记日志。

### 6.1 投递规则（`app/intel/digest.py`）

| 情形 | 行为 |
|---|---|
| 未配置 `INTEL_DIGEST_WEBHOOK` | 返回 `skipped / intel_digest_webhook_not_configured`，**不假装成功** |
| `http://` 且非 loopback | 直接拒绝 `intel_digest_webhook_https_required`，不发任何请求 |
| 平台返回 2xx | `sent` |
| 平台返回非 2xx | `failed / http_error` + 状态码 + 响应片段 |
| 超时/断连/DNS/TLS | `failed / delivery_error`，**不重试、不抛异常** |
| 已成功投递过的日报再次手动推送 | `already_sent: true`，不重发；`force=true` 才重发 |

自动投递**只尝试一次**：重复的早报比漏发更烦人，而报告本身已经落库，随时可以在面板上重推。

配置（`.env`）：

```bash
INTEL_DIGEST_WEBHOOK=https://hooks.example.com/ecomflow
INTEL_DIGEST_TOKEN=              # 可选，作为 Bearer 发送
INTEL_DIGEST_TIMEOUT_SECONDS=10
```

---

## 7. 部署（一次）

```bash
# 1. 迁移（新增 intel_report 表）
cd /opt/ecomflow/backend && .venv/bin/alembic upgrade head   # -> 20261130_0018

# 2. 重启（新路由 + 新 cron）
systemctl restart ecom-api ecom-worker

# 3. 验证
curl -s localhost:8000/api/intel/brief | python3 -m json.tool | head -30
curl -s localhost:8000/api/agent/tools | python3 -m json.tool | head -20
curl -s localhost:8000/api/ready
```

> 需要登录态：`/api/intel/*` 与 `/api/agent/*` 都走全局会话鉴权，匿名返回 401（这是预期）。
> 用浏览器 Cookie 或登录取 token 后再调。

回滚：`alembic downgrade 20261130_0017`，然后 `git revert` 本次提交。

### 7.1 本次部署记录（2026-12-01 19:53，已上线）

部署到 `192.168.3.101`（PVE 虚拟机），**没有改任何密码、没有重装**，用现有 `~/.ssh/pve_ed25519` 密钥登录。

| 步骤 | 结果 |
|---|---|
| 备份 | `/root/predeploy-intel-.tgz`（5.3MB，含 backend/app、frontend/src、frontend/dist、迁移） |
| 覆盖范围 | 只传 6 个后端文件（main/models/worker/config/authz）+ `intel/`、`agent/` 两个新目录 + 迁移 0018 + 6 个前端文件；上传前逐文件 `git diff --no-index` 确认与线上版本**只差本次新增行** |
| 迁移 | `0017 → 0018` 成功，`intel_report` 建表 |
| 重启 | ecom-api / ecom-worker active；worker 日志确认注册 6 个函数，含 `cron:generate_daily_intel_reports` |
| 前端 | `/opt/node20` 下重建，产出 `OpsIntelPanel-DptLsbf3.js`（21.28 kB），首页与新 chunk 均 200 |
| 就绪 | `/api/ready` → database / redis / object_storage 全 true |

功能实测（真实数据，不是空库）：

```
GET  /api/intel/brief      -> 8 条建议；throughput completed=48 failed=4 pass_rate=0.9231 avg=8.49
GET  /api/agent/tools      -> 7 个工具
POST /api/mcp initialize   -> protocolVersion=2025-06-18, server=ecomflow-studio
POST /api/mcp tools/call   -> intel.effect isError=false；system.health 200 且写审计
GET  /api/intel/effect     -> totals.applies=0（还没人点过执行，符合预期）
POST /api/intel/reports    -> 报告 b321d1be…（Markdown 1251 字符，含真实建议）
POST /api/intel/reports/…/push -> skipped / intel_digest_webhook_not_configured（未配置即明说）
匿名访问 intel / agent / mcp -> 全部 401
```

审计核验（线上库）：`/api/mcp:system.health 200`、`/api/mcp:commerce.unit_economics 400` 各一条，
说明 MCP 调用与拒绝都留痕。演练用的临时 admin 已删除，`/tmp` 脚本已清理。

---

## 8. 验证

```bash
cd backend
.venv/Scripts/python.exe -m pytest tests -q            # 332 passed（含 MCP 18、效果回流 7、推送 14、降级 6、趋势 6、采集 9、经营 8、毛利 15）
.venv/Scripts/python.exe scripts/intel_preview.py      # 无数据库预览（合成数据）
cd ../frontend && npm test && npm run build            # 55 passed / build ok
```

预览输出见 [INTEL_SAMPLE_BRIEF.md](INTEL_SAMPLE_BRIEF.md)。

面板（`frontend/src/components/OpsIntelPanel.tsx`）覆盖：四张数字卡、建议列表与一键执行、
**执行效果（近 7 天，含按规则回收率）**、日报历史与**逐条推送**（已推送/已推送过/未配置/失败原因）。

### 8.1 真实数据库冒烟（`backend/scripts/intel_smoke.py`）

在一次性 PostgreSQL 16（Docker）上跑过，不是纸面结论：

```bash
docker run -d --name ecomflow-intel-pg -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=ecom_visual -p 127.0.0.1:15432:5432 postgres:16-alpine
cd backend
export DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:15432/ecom_visual
.venv/Scripts/python.exe -m alembic upgrade head      # -> 20261130_0018, 22 张表
.venv/Scripts/python.exe scripts/intel_smoke.py       # 造数 -> 简报 -> 执行 -> 复核 -> 清理
```

实测输出（2026-12-01）：

```
PASS  brief counts completed  [{'completed': 1, 'failed': 2, 'in_flight': 1, 'pass_rate': 0.3333, 'avg_score': 8.6}]
PASS  queue sees the stalled pending task
PASS  quality near miss counted
PASS  data gap: sku without source images
PASS  advice rule near_miss / retry_failed / missing_source_images / stalled_queue
      / stale_frozen_release / collection_stalled
PASS  apply retried exactly the near-miss task  [{'retried': ['t_near'], 'skipped': []}]
PASS  arq got one execute_render_task
PASS  task went back to PENDING
PASS  queue generation advanced
PASS  business audit row written once  [1 -> 2]
PASS  second apply refused as stale  [intel_suggestion_stale]
PASS  report persisted with markdown / report listed
SMOKE OK
```

### 8.2 HTTP 层（uvicorn + 同一数据库）

| 请求 | 结果 |
|---|---|
| `POST /api/auth/claim-admin` | 200，拿到 token |
| `GET /api/intel/brief`（带 token） | 200，无数据时数字为 0、比率为 `null` |
| `GET /api/intel/brief`（匿名） | **401** |
| `GET /api/agent/tools` | 6 个工具 |
| `POST /api/agent/tools/commerce.unit_economics` | 200，`total_cost=21.18`、`contribution=8.72`（与既有 Decimal 用例一致） |
| `POST /api/agent/tools/intel.brief` | 200，`status=ok`、`window_hours=24` |
| `POST /api/intel/reports` | 201，返回 id 与 Markdown |
| `POST /api/intel/suggestions/不存在/apply` | **409**（建议失效，不猜） |
| 审计行 | 每个 agent 调用 **只有 1 行**（`POST`），不再与中间件重复 |

### 8.3 推送演练（真发了一次）

起一个本地 sink（`POST /hook`，记录 body 与 Authorization），把 `INTEL_DIGEST_WEBHOOK`
指过去，用真实 API 走一遍：

```
report: fa0652b5…  markdown_len=520
push (首次)     -> ok=True  already_sent=False status=sent  | sink 0 -> 1
push (再点一次) -> ok=True  already_sent=True  status=sent  | sink 1 -> 1   ← 没有重复刷屏
push (force)    -> ok=True  already_sent=False status=sent  | sink 1 -> 2   ← 明确重发
sink 收到: path=/hook  auth=Bearer sink-token  body_len=633
           标题 "EcomFlow 运营日报"，正文以 "# 运营简报 · …" 开头
payload.delivery.status = sent（已写回报告行）
```

### 8.4 规则降级演练（`backend/scripts/intel_effect_drill.py`）

真库上把同一个失败任务重试 5 次、每次都失败，观察规则是否会被降级：

```
PASS  a fresh near-miss rule is high priority
PASS  five applications recorded  [{applies: 5, recovered: 0, failed: 10, recovery_rate: 0.0}]
PASS  useless rule is demoted to medium
PASS  demotion explains itself  (... 过去 5 次执行、10 个有结论的任务里 0 个回收，已自动降低优先级)
PASS  action is kept, only priority drops
PASS  a recovery shows up in the effect report  [{recovered: 5, recovery_rate: 0.5}]
PASS  a recovery restores priority  [high]
DRILL OK
```

注意统计口径：`tasks` 是「每次 apply 判定一次」，同一个任务重试 5 次就算 5 条判定，
所以 5 次 apply × 2 个任务 = 10 条结论；这样回收率反映的是「尝试的成功率」，不是「任务的存活率」。

### 8.4.1 线上浏览器走查（2026-12-01 23:12）

用服务器上的 Playwright + Chromium 登录部署实例，点进「运营智能」并截图
（[intel-panel-2026-12-01.png](intel-panel-2026-12-01.png)）：

- 数字卡：完成 48 / 失败 0 / 进行中 4；通过率 100%，均分 8.49；
- 趋势行：完成 ▲+48、失败 0、通过率与均分「—」（上一窗口无样本）；
- **配置就绪条**：待配置 3 项（真实上架、日报推送、经营数据），可展开看环境变量与影响；
- 风险条：上架结果未知 1、长期冻结 0、采集中断 0、缺货源图 SKU 5、未评分任务 0；
- 建议 7 条：1 条高优先级（unknown_release）、5 条缺货源图（**标题带 SKU 编码**，不再重名）、
  1 条经营未接入；
- **执行效果**：4 个重试任务、回收 0、回收率「—」（4 个仍在进行中，不计入分母）；
- **经营卡**：经营数据未接入（未配置数据网关）；
- **成本档案区**：6 个 SKU 显示「未填」，录价后立刻出现毛利率与毛利建议（后端 + 面板均已上线）。

下半屏（[intel-cost-2026-12-02.png](intel-cost-2026-12-02.png)）：执行效果 4 个重试任务 / 回收 0 / 回收率 0.0%、
经营未接入、成本档案 7 个 SKU 全部「未填」、运营日报可推送。

成本档案已支持 CSV 往返（[intel-cost-csv-2026-12-02.png](intel-cost-csv-2026-12-02.png) 右上角「导出 / 导入 CSV」）。

### 8.4.2 第一次无人值守日报（2026-12-02 08:00，自动）

worker 日志：`08:00:00 → cron:generate_daily_intel_reports()` / `0.19s ←`。
库中新增 `by=system` 报告（2080 字符，`delivery=skipped`，因为未配置 webhook）：

```
# 运营简报 · 2026-12-02 00:00
- 完成 6 / 失败 4 / 进行中 0
- 质检通过率 60%（阈值 7.5）· 平均分 7.536 · 低于阈值 4 个
- 较前 24 小时：完成 -36 · 失败 +4 · 通过率 -40.0pp
- 上架：冻结 4 / 待审超 24h 2 / 未知 1 / 拒绝 3
- 经营：未接入（缺 sales_snapshot、inventory_snapshot）
- 今日建议 13 条
```

这是"观察 → 建议"链路第一次**在没有人触发的情况下**自己跑完并落库。

同一次走查还手跑了部署环境的日报 cron：删除旧报告后执行
`generate_daily_intel_reports`，写回 1 份 `created_by=system`、24 小时、1500 字符的报告，
`delivery={status: skipped, reason: intel_digest_webhook_not_configured}`——无人值守链路是通的。

### 8.5 采集建议演练（`backend/scripts/intel_collection_drill.py`）

第一次实现时我以为「卡住的 RUNNING 任务」可以直接重试，演练立刻推翻了它：

1. `CollectionService.retry` 只接受 `FAILED / UNKNOWN / CANCELLED` 的 `retry_of`，
   RUNNING 直接抛 `collection_retry_state_invalid`；
2. 退一步先 `cancel` 也不行——对 RUNNING 的取消只是写入 `cancel_requested_at`，
   要等 worker 执行时才转 CANCELLED，而 worker 正是挂掉的那一个。

所以最终按系统真实语义拆成两条规则，并写了演练钉住：

```
PASS  stuck RUNNING job is reported
PASS  ...but as information, not an action  [None]
PASS  ...at low priority / ...explaining the recovery cron
PASS  failed job offers a retry
PASS  action is retry_collection  [{'type': 'retry_collection', ...}]
PASS  retry produced a new job / retry was enqueued / arq got execute_collection_job
PASS  new job records retry_of / new job is QUEUED
PASS  idempotency key is derived from the job  [intel-retry-job_failed_…]
PASS  original job is untouched / second click reuses the retry job
COLLECTION DRILL OK
```

### 8.6 经营域演练（`backend/scripts/intel_commerce_drill.py`）

把真实销售/库存快照写进库，看简报会不会据此给库存建议：

```
PASS  no data is reported as not connected          -> commerce_not_connected（HOLD）
PASS  commerce block is READY                        -> 净销售 1189.00，缺货 1，低覆盖 1
PASS  out-of-stock becomes a high suggestion         -> SKU-A 已缺货（high，无动作）
PASS  low cover becomes a medium suggestion          -> SKU-B 库存仅够 3.0 天（medium，无动作）
PASS  advice never auto-executes purchasing
PASS  stale snapshot is flagged                      -> commerce_snapshot_stale
PASS  ...and no stock claim is made from stale data   -> 只剩"过期"这一条
PASS  commerce block stays HOLD
COMMERCE DRILL OK
```

要点：**没有快照时只说"没接入"，绝不用默认库存编造覆盖天数**；快照过期时撤掉库存结论而不是继续用旧数。

### 8.6.1 成本档案与毛利建议演练（`backend/scripts/intel_cost_drill.py`）

```
PASS  without a cost profile the brief says so      -> cost_not_configured
PASS  profile saved and computed                    -> CALCULATED
PASS  negative contribution detected                -> contribution -2.0
PASS  margin advice appears                         -> low_margin:<sku>
PASS  negative margin is high priority              -> high
PASS  advice carries price and rate                 -> price 10.0 / rate -0.2
PASS  invalid numbers are refused                   -> 400
PASS  profile can be cleared
PASS  cleared profile falls back to not-configured
COST DRILL OK
```

演练抓到一个真实漏洞：`unit_economics` 在字段不全时**先返回 HOLD、不校验数值**，
所以半填的成本档案可以存进 `price=-1`。修法是新增 `operations.validate_partial()`，
保存前只校验"填了的字段"，不要求完整（`test_cost_profile_validation.py` 9 个用例）。

### 8.7 冒烟发现并修掉的真实缺陷

| 缺陷 | 后果 | 修法 |
|---|---|---|
| `RenderTask` 没有 `created_at` 列，但 collect 里按它查询/映射 | 首次真实连接即 500 | 改用 `started_at or updated_at`（队列时间语义），并加 `test_intel_rows.py` 防回归 |
| `apply` 依赖请求上下文取工作区 | 从脚本/cron 调用时按默认工作区找任务 → 全部 skip | `apply` 内部显式 `set_workspace_context(workspace_id)` |
| 无队列时仍把任务置 PENDING | 任务静默卡死 | `arq is None` 直接 503 `intel_action_unavailable` |
| 审计双写（中间件 + 业务层） | 每次调用两行 | `request.state.audit_written` 抑制通用行 |
| MCP 审计记录缺字段（`KeyError: 'target'`） | **只在部署后从日志里发现**：MCP 工具调用一条审计都没落库 | MCP 的审计记录补齐 target/status_code/duration_ms，写入器也改为取值兜底；加回归测试 |

---

## 9. 已知限制（不粉饰）

| 限制 | 说明 |
|---|---|
| 只能自动重试 | v1 只开放 `retry_tasks`；补图、审批、采集重试都留给人 |
| 无 LLM 叙事 | 日报是确定性模板，不是模型写的总结；好处是可复现、可断言 |
| 单工作区窗口 | 快照按工作区聚合，跨工作区对比未做 |
| 任务回看 7 天 | 最近 7 天 + 所有进行中任务，更早的历史不进快照（避免全表扫） |
| 前端未做窗口切换 | 面板固定 24 小时；`apply` 已支持 `window_hours`，接入时保持一致即可 |
| 效果回流只看重试 | 只统计 `apply` 重试过的任务；人工在矩阵里点的重试不进入回收率 |
| 经营建议依赖快照 | 没有销售/库存快照（`COMMERCE_DATA_GATEWAY_URL` 未配置）时只有一条"未接入"，不产生库存结论 |
| 成本靠手工录入 | 每个 SKU 一条档案；没有批量导入，也没有币种换算（缺少成本就只能是 HOLD） |
| MCP 无推送 | 只做请求/响应，没有 SSE 流；需要服务端主动通知时要补 |
| 推送是全局单通道 | `INTEL_DIGEST_WEBHOOK` 一个环境变量，所有工作区共用；按工作区配渠道要另做 |
| 推送不做重试 | 自动投递只试一次（避免重复早报）；需要更强送达保证时应接队列而不是内联发送 |
| 推送体是纯文本 | `text` 字段是 Markdown；Slack 的 blocks / 企业微信的 markdown 卡片需要各自适配 |
| 旧连接器探测未升级 | 设置页那条 `conn_mcp_local` 仍只做一次 JSON-RPC 握手的探活（`status<500` 即算通），
不代表契约通过；真正的 MCP 调用走 `/api/mcp` |
| 生产未验证 | 已在一次性 PostgreSQL 16 + uvicorn 上验证迁移、接口与冒烟；线上首跑仍要按第 7 节走一遍（真实数据量、真实会话） |

---

## 10. 下一步

1. **P1** 把「补图」「采集显式重试」也做成可执行动作（需要先有对应的幂等服务）。
2. **P1** 日报推送到通知渠道（Alertmanager / 企业微信），而不是等人打开面板。
3. **P2** 建议效果回流：记录 apply 后 24 小时的恢复率，用来淘汰无效规则。
4. **P2** 跨工作区对比与周报。
