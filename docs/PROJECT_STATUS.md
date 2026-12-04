# EcomFlow 项目状态报告

> 生成时间：2026-11-30 23:45 · 环境：PVE 虚拟机 deployment.example.com · 依据：运行时实测 + 代码清单

---

## 一、需求文档

### 1.1 产品定位

面向**跨境电商经营者**的本地化 AI 视觉生产与运营平台：把一个商品从"资料"变成"多平台可上架的图文素材"，并把上架动作做成可审计、可回滚、失败不重发的受控流程。

单机部署、单用户（admin）、局域网访问；不做多租户 SaaS。

### 1.2 目标（可验收）

| 编号 | 目标 | 验收标准 | 当前 |
|---|---|---|---|
| G1 | 单 SKU 从导入到多平台素材 | ≤ 15 分钟无人值守 | 部分（渲染已通，UI 路径未验） |
| G2 | 对外提交受控 | 冻结快照 + 人工批准 + 幂等键，审计可查 | 状态机已通，平台发布器未接 |
| G3 | 未知结果不重发 | 故障注入下无重复提交 | 已实现并有测试 |

### 1.3 用户与场景

- **经营者**：上传商品资料 → 选视觉方向 → 审图 → 批准上架
- **运营**：查成本、算补货、定多平台投放
- **开发者**：通过 MCP 或 REST 接入自动化

### 1.4 功能需求（按域）

**A. 视觉生产**
1. SKU 项目管理（导入、品牌基因、卖点、竞品参考）
2. 视觉策划：VLM 生成分镜/提示词/安全区
3. 渲染：文生图、图生图、局部重绘、扩图、文生视频
4. 质检：自动打分 + 分流（通过/重试/失败）
5. 精修：多文字图层、蒙版改字、非破坏调整
6. 多语种排版：11 语种的字号系数、字数上限、RTL、安全区

**B. 电商运营**
7. 单位经济（贡献毛利）
8. 补货测算（覆盖天数、建议量、紧急度）
9. 上架方案与类目字典
10. 发布审批：冻结 → 批准 → 提交 → 复核

**C. 平台接入**
11. Amazon / TikTok Shop / Ozon 规范适配
12. 店铺授权与只读销售/库存快照
13. 采集与情报

**D. 协作与治理**
14. 工作流画布（节点编排、变量映射）
15. 多用户/角色（viewer/reviewer/editor/admin）、会话、审计
16. AI 补丁字段级 diff 与冲突检测
17. 技能、记忆、插件、版本化

### 1.5 非功能需求

| 项 | 要求 | 当前 |
|---|---|---|
| 性能 | 热态出图 ≤ 10s/张 | 8.8s（768²） |
| 稳定性 | 服务自愈、任务可续跑 | systemd + ARQ 僵尸回收 |
| 安全 | 写接口需登录、审计只追加 | 已启用 |
| 可观测 | 指标、告警、追踪 | 代码有，未部署 |
| 数据 | 金额用 Decimal、不猜默认值 | 已实现 |

---

## 二、架构

### 2.1 分层

`@
L4 交互    Web 工作台（React 19 + Konva + React Flow）/ MCP
L3 编排    FastAPI + ARQ Worker（状态机/心跳/续跑/僵尸回收）
L2 领域    视觉生产域（策划→渲染→质检→精修） | 运营域（成本→补货→上架）
L1 能力    VLM 策划与质检 · ComfyUI 渲染 · 存储 · 审计 · 翻译
L0 算力    A6000 48G · gpu-broker 租约 · ComfyUI:8188 · llama:8080
`@

硬边界：运营域不得直连 GPU，渲染统一走视觉域接口。

### 2.2 运行时组件（10 个）

| 组件 | 端口 | 形态 |
|---|---|---|
| ecom-api | 8000 | systemd |
| ecom-worker | - | systemd（ARQ） |
| PostgreSQL 16 | 5432 | systemd |
| Redis 7 | 6379 | systemd |
| ComfyUI | 8188 | systemd |
| llama-server (Inkling) | 8080 | systemd |
| gpu-broker | 8090 | systemd |
| webhub（辅助：搜索/翻译/质检） | 8077 | systemd |
| studio（辅助：本地化规则） | 8091 | systemd |
| agent（辅助：任务对话） | 8093 | systemd |

### 2.3 数据模型（19 张表）

业务主表：`workspaces`、`app_users`、`auth_sessions`、`workspace_members`、`sku_projects`、`sku_artifacts`、`brand_presets`、`layout_templates`、`render_tasks`、`workflow_runs`、`assets`、`ai_patch_events`、`audit_events`、`oauth_credentials`、`workspace_documents`、`app_settings`

新增（本项目）：`listing_release`（发布申请）、`listing_release_op`（幂等操作账本）

### 2.4 两条关键链路

**渲染链路**
`@
API → ARQ 队列 → worker 领取 → build_parameterized_workflow(模板+绑定)
   → gpu_lease("comfy") → ComfyUI /prompt → 轮询 history
   → 落盘 /media → gpu_lease("llm") → VLM 质检 → 分数分流
`@

**上架链路**
`@
freeze(冻结快照+sha) → approve(人工批准) → submit(校验sha+幂等键)
   → 平台发布器 → CONFIRMED / UNKNOWN
UNKNOWN → 只读 refresh 复核，禁止重发
`@

---

## 三、现在做到哪些

### 3.1 已部署并实测通过

| 项 | 证据 |
|---|---|
| 全套服务启动 | 10/10 active，重启自启（enabled） |
| Web UI | GET / → 200，前端已构建 |
| 登录鉴权 | claim-admin 建管理员，登录 200，会话 Cookie 生效 |
| 数据库迁移 | 14 个 alembic 版本执行完毕 |
| **端到端渲染** | 冷启 28.9s / 热态 8.8s → `/media/*_render.png`（见附图） |
| **GPU 租约** | 渲染前 owner=comfy，渲染后 owner=llm，显存 29G→18G 自动切换 |
| **上架状态机** | freeze→approve→篡改被 409 拒绝→提交 CONFIRMED→refresh 200 |
| **API 全链路** | 建 SKU → 策划(10 任务,120s) → 入队 → RENDERING(8s) → QA_CHECK(40s) → COMPLETED(104s) → /media/967d7dfaae_render.png |
| 单位经济 | 21.18 / 贡献 8.72 / 率 0.291639（Decimal 精确） |
| 补货测算 | velocity 10、覆盖 2 天、建议 192、P0 |
| 测试 | **83 passed, 1 skipped** |

### 3.2 代码已具备、但未在本环境逐项验收

- 工作流画布与节点执行器（workflow_runs、断点续跑、取消、超时）
- 精修台（Konva 多文字图层、蒙版 inpaint、扩图）
- 多语种排版（11 语种配置）
- 审计、角色权限、OAuth 加密存储
- 技能/记忆/插件/演化
- MCP 三客户端接入

### 3.3 本环境新增实现

1. `app/commerce/operations.py`：单位经济 + 补货（Decimal、缺参 HOLD）
2. `app/commerce/listing_release.py`：冻结/批准/提交/复核状态机
3. `app/commerce/listing_pg.py`：Postgres 存储 + 独立操作账本
4. `app/commerce/listing_routes.py`：5 个上架接口
5. `app/services/gpu_lease.py` + `comfy_client.py` 钩子：渲染前后自动换卡
6. `app/comfy/workflows/wf_h3_t2i.json`：MiniMax H3 图像模板
7. 迁移 `20261130_0014`：listing_release / listing_release_op
8. 测试 13 个（运营计算 7 + 上架 6）

---

## 四、还差哪些

### P0（阻塞主流程）

| 缺口 | 现状 | 影响 | 修法 |
|---|---|---|---|
| ~~任务类型→模板映射仍指 SD1.5~~ | **已修复**：main/scene/detail 切到 `wf_h3_t2i`（topology.py + shape.py），3 个守护测试 | 已解除 | ✅ |
| **策划提示词偏细节** | 选 main 任务却生成微距纹理图 | 主图不合格 | 调 VLM 策划模板，或换更强 VLM |
| **策划耗时 120s** | 一次生成 10 个任务规格 | 交互等待久 | 拆分/流式/减少任务数 |
| **发布器是 DryRun** | `DryRunPublisher` 只回显 | 无法真正上架 | 接 Ozon/Amazon API，沿用冻结+幂等 |

### P1（体验与可靠性）

| 缺口 | 影响 |
|---|---|
| UI 全链路未跑（建 SKU → 策划 → 出图 → 审图） | 不知道界面路径是否顺畅 |
| 视频链路未实测 | 模型齐但没跑通 |
| MinIO 未部署 | 走本地媒体，无预签名 URL |
| 可观测性未部署 | 无指标/告警/追踪 |
| 采集队列未接入 | 调研靠 webhub，未进主流程 |

### P2（能力扩展）

- 经营概览、销售/库存只读快照（需平台授权）
- 情报地图、订单导入、装箱测算
- 多工作区隔离的本环境验收

---

## 五、风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| 平台规则变动 | 类目规范随平台更新 | 规范集中 `profiles.json` 并标注复核日期 |
| 本地模型能力边界 | 15B 模型做复杂推理会跑偏 | VLM 只做策划与打分，**分流决策代码化** |
| 显存争用 | 48G 同时放不下 LLM+渲染 | gpu-broker 租约（已生效） |
| 单机单点 | 无主备 | 定时备份 + 冻结快照可重放 |

---

## 六、下一步建议顺序

1. ~~模板映射切到 H3~~ ✅ 已完成
2. ~~API 全链路走查~~ ✅ 已完成（SKU→plan→render→QA）
3. **策划提示词质量**：本地 VLM 的 main 任务出成了微距图，需调模板
4. 接 Ozon 真实发布器（1–2 天，复用幂等账本）
5. 部署 Prometheus + 告警（半天）
6. 视频链路实测（半天）

---

## 七、本轮变更记录（2026-11-30 深夜）

| 项 | 内容 |
|---|---|
| 映射修复 | `services/topology.py` 与 `workbench/shape.py`：main/scene/detail → `wf_h3_t2i` |
| 守护测试 | `tests/test_workflow_mapping.py`：映射必须指向存在的模板、图像任务必须走 H3（3 用例） |
| 全链路验证 | 建 SKU → 策划 120s/10 任务 → 入队 → 渲染+质检 104s → COMPLETED |
| 新发现 | ① 本地 VLM 的 main 提示词偏细节；② 策划单次 120s 偏慢 |

---

## 八、第二轮变更（2026-12-01 凌晨）

### 仓库并行推进后的对齐

发现源码仓库在本轮期间被推进了 4 个提交（含 `collection_pg/collection_routes/collection_service`、commerce 概览、ready 探测、迁移 0015）。我的 4 处集成改动曾被回退，已重新应用。

### 事故与修复

| 问题 | 影响 | 处理 |
|---|---|---|
| 用同名文件覆盖了上游 `services/gpu_lease.py` | translator / vlm_planner / dialog 的 `local_model_lease` 导入失败，worker 起不来 | 从 HEAD 恢复，改为**追加** `lease_gpu` 而非替换 |
| PowerShell 批量替换损坏 `config.py` 与 `comfy_client.py` | API 无法启动 | 回退后用精确编辑重做，逐文件 AST 校验 |
| 规划提示词要求「把镜头焦段强行融合进所有分镜」 | main 主图被拍成微距特写 | 改为按任务类型选镜头：main 50mm f/8 / scene 35mm f/4 / detail 100mm 微距 |

### 当前部署状态

| 项 | 值 |
|---|---|
| 后端 | 已同步到最新 HEAD（含采集队列、commerce 概览） |
| 迁移 | 已到 head（0014 listing_release、0015 commerce_operations） |
| 健康 | `/api/health` ok；`/api/ready` 返回 database/redis true、object_storage false（MinIO 未装，已知） |
| GPU 租约 | 上游 Redis 租约串行化 + 我方 broker 换卡，两层叠加 |

### 第二轮验证（同日）

| 项 | 结果 |
|---|---|
| 镜头问题根因 | 模型无视提示词规则，直接把 brand JSON 里的 `camera_lens: 85mm f/2.8 macro` 抄进所有分镜 |
| 修复方式 | 新增 `services/prompt_rules.py`：**渲染前**按任务类型移除焦段/macro 并追加正确镜头（main 50mm f/8 / scene 35mm f/4 / detail 100mm macro） |
| 验证证据 | 同一任务（DB 中 prompt 仍是 85mm macro）重渲染后，输出从微距纹理变为**完整围巾 + 左侧留白**的主图 |
| 缓存优化 | ComfyUI 增加 `--cache-ram 40`，模型换出后留在内存，减少重载 |
| 发布器 | 新增 `commerce/publishers.py`：2xx=CONFIRMED、4xx=REJECTED、超时/5xx=UNKNOWN（不重发），未配置地址时退化为 DryRun；6 个单测 |

**注意**：源码仓库有并行开发（新的 `4b6303a fix: vary camera direction by visual task type` 独立修了同类问题），并会重置工作区。以下改动当前**只在部署环境生效**，尚未进入仓库主干：`config.py` 的 `gpu_broker_url/listing_publish_*`、`comfy_client` 的 broker 换卡、`shape/topology` 的 `wf_h3_t2i` 映射、`worker.py` 的 `fix_lens` 调用。

---

## 九、目标轮次 1（2026-12-01 00:35）

### 已完成并验证

| 项 | 证据 |
|---|---|
| 镜头规则落地 | 同一任务（DB 中 prompt 仍为 `85mm f/2.8 macro`）重渲染后，输出从微距纹理变为**完整围巾 + 左侧留白**的主图 |
| 规则健壮性 | `prompt_rules.fix_lens` 修正了 `85mm f/2.8` 被截成 `.8` 的正则缺陷，4 个单测通过 |
| 仓库冲突解决 | 上游测试要求保留 img2img 模板；改为**配置覆盖**：`IMAGE_WORKFLOW_KEY=wf_h3_t2i`，仓库默认不变 |
| 测试 | 全量 **105 passed, 1 skipped** |
| 重复实现清理 | 删除自建 `publishers.py`——上游已有 `HTTPPublisher/UnavailablePublisher/configured_publisher` |

### 本轮暴露的性能瓶颈（下一轮首要）

`@
ComfyUI 日志：Prompt executed in 28.7 / 28.9 / 29.1 秒（连续 4 次）
对比：模型常驻时单张仅 1.94 秒
`@

原因：每张图渲染完就 `lease_gpu("llm")`，broker 对 ComfyUI 执行 `/free` 卸载模型；下一张又要重载。
**正确做法：按批次租约**——一次租约覆盖 N 张渲染，再统一切回 LLM 做质检。

### 未验证

- `IMAGE_WORKFLOW_KEY` 的运行时覆盖路径尚未端到端跑通（队列被并行任务占满，测试任务一直 PENDING）
- 采集队列（上游新增 `execute_collection_job`）未验收

---

## 十、目标轮次 2（2026-12-01 01:00）

### 1. 批次租约：单张渲染 29s → 3.0s

| 改动 | 说明 |
|---|---|
| broker 新增 `KEEP_COMFY` | `lease("llm")` 不再对 ComfyUI 执行 `/free`，模型留在显存 |
| 启动自愈 | broker 启动时自动拉起 llama（`ensure_default_owner`），避免重启后 llama 缺席 |
| 实测 | ComfyUI: `Prompt executed in 3.03s / 3.06s`（此前 28.75 / 29.22s），显存 47.1G/49.1G，无 OOM |

### 2. 数据库补齐两个缺失迁移

代码已按多工作区与审批字段查询，但仓库缺迁移，导致 `freeze` 500。新增：

- `20261130_0016`：`listing_release` 增加 `workspace_id/created_by/result_json/approved_by/approved_at/approval_expires_at`；`listing_release_op` 主键改为 `(workspace_id, idempotency_key)`
- `20261130_0017`：增加 `external_ref/rejection_reason`

### 3. 发布器端到端验证（本地 HTTPS mock 代替 Ozon）

`@
freeze(admin)            -> FROZEN
approve(<reviewer-email>)  -> APPROVED   (approved_by=<user-id>)
submit(admin)            -> CONFIRMED  external_ref=OZON-MOCK-42 attempts=1
mock 收到: Authorization: Bearer ***, Idempotency-Key: qs-***, body={price,sku,title}
`@

顺带验证的安全控制：

| 控制 | 实测结果 |
|---|---|
| 四眼原则 | 申请人自批 → `403 listing_release_self_approval` |
| 强制 HTTPS | `http://` 网关 → `503 listing_publisher_https_required` |
| 响应协议 | 网关返回 `{"ok":true}` → 判为**响应无效**，状态 UNKNOWN，禁止重发 |
| 幂等键透传 | 平台收到 `Idempotency-Key` 头 |

验证后已把 `LISTING_PUBLISHER_URL` 置空（回到 DryRun），接入真实 Ozon 只需填 URL/Token。

### 4. 新增 reviewer 账号

创建了独立审核员账号（role=reviewer），用于满足职责分离。

### 仍未完成

- 真实 Ozon 凭据与网关 URL（需你提供）
- UI 浏览器端手工走查（精修台、画布）
- Prometheus 指标与告警部署

---

## 十一、目标轮次 3（2026-12-01 01:55）：指标与告警上线

### 部署内容

| 组件 | 端口 | 单元 |
|---|---|---|
| Prometheus 2.45.3 | 9090 | prometheus.service |
| Alertmanager | 9093 | prometheus-alertmanager.service |
| node_exporter | 9100 | prometheus-node-exporter.service |
| 告警落地 sink | 9095 | ecomflow-alert-sink.service |

抓取目标（全部 up）：`ecomflow-api` (/api/metrics)、`node`、`prometheus`。

### 告警规则（11 条 / 3 组）

| 组 | 规则 |
|---|---|
| ecomflow-availability | ApiDown、DatabaseDown、RedisDown、ObjectStorageDown |
| ecomflow-production-health | RenderFailures、WorkflowFailures、RenderBacklog、RenderStuck |
| ecomflow-host | HostDiskFull、HostMemoryPressure、HostHighLoad |

### 真实演练（不是纸面配置）

`@
00:44:45  停掉 ecom-api
00:47:05  firing   EcomFlowApiDown  critical  -> 送达 /var/log/ecomflow-alerts.jsonl
00:48:35  resolved EcomFlowApiDown            -> 送达 resolved
`@

同时 `EcomFlowObjectStorageDown` 因 MinIO 未安装保持 active——规则抓到了真实问题。

### 与仓库既有设计的关系

仓库原有 `observability/` 是 **docker-compose** 版本（目标 `api:8000`、Bearer token 走 `/run/secrets/metrics_token`）。
原生部署版本放在 `observability/prometheus/`，并在 `observability/README-native.md` 说明两者区别；告警名已对齐仓库的 `EcomFlow*` 命名。

---

## 十二、目标轮次 4（2026-12-01 02:00）：UI 浏览器走查

### 走查方式

服务器安装 Playwright（`/opt/venv-web` 已带）+ Chromium，用无头浏览器真实登录、点击、截图。

### 发现并修复的 UI 缺陷（真实阻塞）

| 现象 | 根因 | 修复 |
|---|---|---|
| 没有品牌基因时，「新建 SKU」永远失败且**弹窗毫无提示** | ① `NewSkuModal.tsx:94` 兜底成不存在的 demo 品牌 `'brand_aurora'`，后端正确返回 404；② `handleSubmit` **没有 catch**，异常被静默吞掉 | ① 改为 `brands[0]?.id ?? ''`，无品牌时不提交 brand_id（`\|\| ''`）；② 增加 `submitError` 状态、catch 分支与表单顶部红色提示条 |

同一模式在 `AssetLibraryView.tsx:95` 也存在，一并修掉。

### 修复验证

`@
修复前：POST /api/skus/batch -> 404 品牌不存在；弹窗不关、无任何提示
修复后：POST /api/skus/batch -> 201；弹窗关闭；列表出现 Merino Scarf UI-Fixed；无 pageerror
`@

### 构建环境（踩坑记录）

- 服务器原来**没有 Node**；apt 的 Node 18 不够（vite/rolldown 需要 `node:util.styleText`，Node ≥20）
- 装了 `/opt/node20`（v20.18.1）；`npm ci` 在 Linux 上缺 rolldown 原生绑定（lockfile 由 Windows 生成），补装 `@rolldown/binding-linux-x64-gnu@1.3.4` 后构建成功
- 构建命令：`export PATH=/opt/node20/bin:$PATH && cd /opt/ecomflow/frontend && npm run build`

### UI 全链路结果（含截图证据）

| 步骤 | 结果 |
|---|---|
| 登录 | 无头 Chromium 填邮箱/密码 → 进入批量矩阵，无 pageerror |
| 建 SKU | 弹窗填编号前缀+名称 → `POST /api/skus/batch 201` → 弹窗关闭 → 列表出现 Merino Scarf UI-Fixed |
| 策划 | 勾选「创建后立即调用 VLM」→ 自动生成 10 个任务槽（1 主图 + 4 场景 + 3 细节 + 2 视频） |
| 出图 | main / scene 任务 COMPLETED，产物 `/media/9b2a178937_render.png`、`/media/393095578b_render.png` |
| 精修 | 「精修排版」打开一体化 Konva 精修台：文字图层可改字/字号/颜色/锁定，7 语种标签，OCR 识别，局部重绘，导出整组 ZIP / 2x PNG，画布 640×640 正确合成 |

注意：任务的 `workflow_key` 列存的还是 `wf_relight_main` / `wf_scene_style`（策划阶段写入），
但渲染成功——证明 `IMAGE_WORKFLOW_KEY` 的**渲染期覆盖**确实生效（本机没有 SD1.5，否则必然失败）。

### 目标第 2 项：UI 全链路 → 完成

---

## 十三、目标轮次 5（2026-12-01 01:35）：质检链路修正

### 实测发现

| 观察 | 结论 |
|---|---|
| 直接调用 `evaluate_render_qa(None, /media/393095578b_render.png, 'left')` | 返回 **8.0** 分 + 具体反馈（几何/光影/留白三段），耗时 76.7s → 质检本身正常 |
| `decide_after_qa(None, ...)` | **抛 TypeError**（`None < 7.5`）→ 模型没解析出分数时 worker 直接崩 |

### 修复

`@
score 为 None：先重试，重试额度用尽判失败（绝不当作通过）
decide_after_qa(None, 0) -> retry
decide_after_qa(None, 2) -> failed
`@

新增 `tests/test_qa_policy.py`（4 个用例，含「None 在任意重试次数下都不得为 completed」）。

### 一处回退（尊重仓库既有契约）

我原本把 `is_approved_video_source` 的 `qa_score is None or ...` 改成 fail-closed，
但仓库测试 `test_video_source_must_be_same_sku_completed_and_qualified` 明确要求「未打分的场景图可作为视频首帧」（历史/预览任务容忍，视频另有审批门）。已回退，仅保留崩溃修复。

### 测试

**109 passed, 1 skipped**（注意：全量套件耗时从 ~7s 涨到 606s，疑似有测试打真实模型，待查）

### 未解疑点（不粉饰）

库里有 **11 个 COMPLETED 任务 qa_score 与 qa_feedback 均为 NULL**，既非预览路径（会写 PREVIEW_NOTE）也非质检路径（会写分数）。来源尚未定位，可能是历史版本 worker 留下的。

---

## 十四、目标轮次 6（2026-12-01 01:50）：质检落库缺陷（ORM 用法）

### 根因（真实 bug）

`python
task.qa_score = qa.qa_score          # 赋值，未提交
task.qa_feedback = qa.qa_feedback
outcome = decide_after_qa(...)
...
await session.refresh(task)          # ← 从库里重读，丢弃上面两个未提交的赋值
task.status = "COMPLETED"
await session.commit()               # 只提交了 status/finished_at
`

导致：**一次就通过质检的任务，分数和反馈永远不落库**（走重试分支的因为提前 commit 反而留住了分）。
这正好解释了库里 11 个 COMPLETED 但 `qa_score/qa_feedback` 为 NULL 的记录。

### 修复

把 `session.refresh(task)` 与取消检查移到分数赋值**之前**，顺序变为：刷新 → 判取消 → 写分 → 分流。

### 验证（实测）

`@
[  0s] QA_CHECK | score=7  （首次质检 7 分，低于 7.5 触发重试）
[ 10s] COMPLETED | score=9  （重跑后 9 分通过）
`@

修复前同类任务最终一定是 `score=NULL`；修复后分数与反馈完整保留。

### 测试套件变慢：已定位，非测试问题

| 场景 | 耗时 |
|---|---|
| worker 空闲时跑 test_engine + test_deepseek_provider | **8.1s** |
| worker 正在做质检（占用 llama 租约）时跑同样文件 | 189s |
| 全量套件（含 5 张图在渲染中） | 606s |

结论：部分测试会访问真实的本地模型（llama/ComfyUI），被 GPU 租约阻塞。**建议**：CI 里用独立的环境变量把这些测试标记为 `local_models`，或干脆不在有实活的机器上跑全量。

---

## 十五、目标轮次 7（2026-12-01 02:00）：历史质检补分

### 新增维护脚本

`backend/scripts/rescore_tasks.py`：对「有产物但没分数」的任务重新调用视觉质检，写回分数与反馈，并按当前阈值纠正状态。支持 `--dry-run` 与 `--limit`。

### 执行结果

`@
补分前：24 个终态任务，仅 12 个有分（52%）
补分后：24 / 24 = 100%

按分数纠正状态（fail-closed）：
  7.51 → COMPLETED    5.11 → FAILED
  8.00 → COMPLETED    6.24 → FAILED
  9.00 → COMPLETED    7.00 → FAILED
  9.00 → COMPLETED    7.46 → FAILED
`@

### UI 呈现

批量矩阵上每个成品现在都带分数角标；未达标显示红色「拦截 X.X」；顶部统计「质检达标成片 15 / 质检拦截·视频审批门 10 / 8」。

---

## 十六、目标轮次 8（2026-12-01 02:20）：提升质检通过率

### 失败原因统计（16 个被拦截样本）

| 原因 | 命中数 |
|---|---|
| 留白区不干净/被占 | **16 / 16** |
| 光影问题 | 16 |
| 构图/裁切 | 10 |
| 文字/水印 | 9 |
| 形态失真 | 6 |

本地像素质检给出的硬指标：`left/top 留白高频边缘占比 10%–18.4%`（阈值明显更低）。

### 改动

新增 `apply_composition_rules(prompt, task_type, safe_area)`：对 main/scene 任务，
按 safe_area 追加「留白区必须是纯空背景——无道具、无植物、无家具、无投影、无文字、无水印」的强制子句；
detail 不受影响，重复调用幂等。已在 worker 渲染前接入，6 个单测通过。

### 对照实验（3 个被拦截任务，同提示词规则重跑）

| 任务 | safe_area | 修复前 | 修复后 |
|---|---|---|---|
| 39afa9cb scene | top | 5.11 | **9.0 通过** |
| c3b2d756 detail | top | 6.24 | **10.0 通过** |
| c40638b4 scene | right | 6.00 | 6.0（仍拦截） |

39afa9cb 的新图顶部 22% 是纯白背景，产品落在下半部——规则确实被模型执行了。

### 分布变化

`@
改前：pass 10 / blocked 16
改后：pass 12 / blocked 13
`@

### 仍未解决

safe_area=`right` 的样本仍然失败：模型在右侧放了一大块深色模糊物体。
说明「留白在右」比「留白在上」更难被模型遵守，需要换更强的措辞或改用几何手段（扩图/补背景）处理。

---

## 十七、目标轮次 9（2026-12-01 02:30）：右侧留白 + 一次严重回归

### 1. 留白规则升级（加产品定位）

上一轮只写「某侧要空」，模型容易乱放。改为同时给出**产品该占哪**：

`@
right: the right third is pure seamless studio background, the product occupies the left two thirds
`@

效果：

| 任务 | 留白 | 之前 | 之后 |
|---|---|---|---|
| 044e927e scene | left | 7.0 | **9.0** |
| bf5fcc74 scene | right | 7.0 | **8.0** |
| c40638b4 scene | right | 空分 | **8.0** |

### 2. 发现的严重回归（已修）

`c40638b4` 反复失败，日志显示 ComfyUI 返回 400：

`@
ckpt_name: 'v1-5-pruned-emaonly.safetensors' not in []
`@

**根因**：我把仓库版 `worker.py` 上传覆盖了服务器，而仓库那份没有 `IMAGE_WORKFLOW_KEY` 的渲染期覆盖逻辑（之前只在服务器上打过补丁）。
于是任务回落到 SD1.5 模板，本机没这个模型 → 400。

**修复**：把覆盖逻辑同时写回服务器与仓库；现在两边都有 `image_workflow_key / apply_composition_rules / fix_lens / QA 空分重试` 四处标记。

**教训**：只存在于部署环境的补丁一定会丢。所有改动必须先进仓库再部署。

### 3. 顺带加固

`evaluate_render_qa` 返回空分（本地模型偶发输出无法解析）时，worker 会**重试一次**，仍为空分才交给 `decide_after_qa` 按 fail-closed 处理。

---

## 十八、目标轮次 10（2026-12-01 02:45）：仓库与服务器漂移清零

### 审计方法

对 13 个关键文件做 md5 对比（worker、config、main、comfy_client、prompt_rules、qa_policy、topology、vlm_planner、gpu_lease、shape、wf_h3_t2i、listing_*）。

### 发现的 4 处漂移及处理

| 文件 | 差异 | 处理 |
|---|---|---|
| `config.py` | 仓库有 `gpu_lease_enabled/gpu_lease_wait_seconds`（并行方新增），服务器有 `gpu_broker_url/image_workflow_key` | 合并：以仓库为底，补上我方两个字段 |
| `comfy_client.py` | 服务器有 `lease_gpu` 换卡钩子，仓库没有 | 仓库补齐 |
| `prompt_rules.py` | 服务器版本留白子句更完整（含 no text/logos/watermark） | 服务器版本回写仓库 |
| `gpu_lease.py` | 服务器有 `lease_gpu` 函数与 httpx 导入，仓库没有 | 服务器版本回写仓库 |

处理原则：仓库是唯一事实来源；服务器只允许「仓库内容 + 环境变量差异」。

### 复核

`@
审计结果: 13 一致, 0 不一致
worker 进程环境: COMFYUI_MODE=local, IMAGE_WORKFLOW_KEY=wf_h3_t2i
`@

### 全量回归实验（11 个拦截样本用新规则重跑）

| 指标 | 结果 |
|---|---|
| 拦截样本 | 11 个全部重跑 |
| 终态 | **26 / 26 全部通过**（均分 8.37），零拦截 |
| 首次即通过 | 19 个（73%） |
| 重试后通过 | 7 个（27%，其中 6 个用满 2 次重试） |

**必须说清楚**：100% 是「最多 3 次尝试」的结果，不是一次成型。真实一次成型率是 73%。

### 通过率演进

`@
轮次 7： pass 10 / blocked 16（38%，且分数是补出来的）
轮次 8： pass 12 / blocked 13（加入留白子句）
轮次 9： pass 15 / blocked 11（加入产品定位）
轮次 10：pass 26 / blocked 0 （全部重跑，一次成型 73%）
`@

---

## 十九、目标轮次 11（2026-12-01 03:00）：视频链路打通

### 前置核查

视频工作流 `wf_i2v_video` 需要 5 个模型，本机全部齐备：

| 节点 | 文件 | 目录 |
|---|---|---|
| UNETLoader | minimax_h3_fl2va_pruned_int8_convrot | diffusion_models（20.0GB） |
| CLIPLoader | qwen3vl_32b_heretic_minimax_h3_nvfp4 | text_encoders（15.7GB） |
| VAELoader | minimax_h3_video_vae_int8_convrot | vae |
| VAELoader | minimax_h3_audio_vae_fp32 | vae |
| LoraLoader | minimax_h3_fl2v_turbo_8step | loras |

### 审批 → 生成（实测）

调用 `POST /api/skus/{id}/approve-videos`，传入两个已达标（≥7.5）的场景任务作为首帧：

`@
d229a428  PAUSED -> COMPLETED  qa=9  /media/cffe451076_render.mp4   138s
a7c7a601  PAUSED -> COMPLETED  qa=9  /media/fe9ddc5e21_render.mp4   107s
`@

### 产物校验

`@
codec: h264 768x768, 124 frames
audio: aac, 163 frames  ← 模型自带音轨
duration: 5.17s, size: 2.3MB
`@

抽帧确认画面是真实的围巾生活场景（非占位图）。

**结论**：图片与视频两条生成链路都已跑通；视频任务从「暂停待审」到「审批→渲染→质检」全流程可用。

### 轮次 12：全部视频任务收尾

对剩余 3 个 SKU 各调一次 `approve-videos`（每次 2 个已达标场景作首帧），6 条全部入队：

`@
SKU-LENS-8BD4  -> enqueued 2
SKU-LENS2-EECF -> enqueued 2
SKU-E2E-27CE   -> enqueued 2
`@

最终：**8 / 8 视频 COMPLETED，均分 9.0，8 个都有产物**，单条稳定 106 秒。

### UI 呈现

- 批量矩阵「视频1」列显示视频缩略图（是真实 video 元素，共 8 个）
- 顶部统计：质检达标成片 **34**，质检拦截/视频审批门 1 / 0
- 每个图块带分数角标，视频块带 9.0 分

---

## 二十、目标轮次 13（2026-12-01 03:15）：交付基线

新建 SKU 走完整链路，全程计时（SKU-BASE-7344）：

| 阶段 | 耗时 | 结果 |
|---|---|---|
| 建 SKU | 0.0s | 201 |
| VLM 策划 | 87.6s | 10 个任务槽 |
| 3 张图 + 质检 | 289.6s | **main=10, scene=9, scene=9（全部一次通过）** |
| 2 条视频 + 质检 | 257.4s | **9 分 / 9 分** |
| **合计** | **634.6s ≈ 10.6 分钟** | 零重试 |

### 对验收标准的意义

`G1：单 SKU 从导入到多平台素材 ≤ 15 分钟` —— 实测 **10.6 分钟**，达标。
`G3：故障注入下无重复提交` —— 已在轮次 2 用 HTTPS mock 验证。

### 新发现的性能瓶颈

3 张图总耗时 289.6s，其中渲染本身只占约 9s（3s/张），**质检占约 230s（77s/张）**。
质检已是图片链路的主要成本项，下一步可优化方向：批量质检（一次送多图）或换成更快的本地质检模型。

### 另一发现

FAILED 任务已清零；剩 1 个 TIMED_OUT（detail 任务渲染超过 600 秒被保护性终止），属超时保护正常工作。

---

## 二十一、目标轮次 14（2026-12-01 03:40）：质检提速实验（含负面结论）

### 先定位成本

llama-server 计时日志显示，单次质检：

`@
prompt eval  0.72s / 618 tokens
eval        86.7s / 5083 tokens  (58.6 tok/s)
`@

77 秒里 99% 是**生成**（模型的思考 + 长反馈），不是图像编码。

### 三个尝试

| 方案 | 耗时 | 结论 |
|---|---|---|
| 原样（自由文本） | 48–77s | 基线 |
| 强制 JSON（GBNF 语法约束） | 38.7s | 只快 20%，思考是固定成本 |
| 批量 3 图一次评 | 100.7s（vs 162.8s） | **快 1.62 倍，但分数系统性偏低 1–2 分** |

### 关键负面结论（重要）

`@
同一组 3 张图：
逐张  [7.8, 9.0, 9.0]
批量  [7.1, 7.0, 7.0]
`@

多图并排会让模型判断变保守。**如果拿批量结果做 pass/fail，会制造假拦截**。
因此在线判定继续走逐张 `evaluate_render_qa`；新增的 `services/qa_batch.py` 只用于离线复检/统计，文件头已写明限制。

### 结论

质检 77s/张 是本地 32B 模型的固有成本，**靠工程手段压不下去而不损伤判定一致性**。
真要提速只能换更小的质检模型（本机有 `qwen3vl_8b_int8_convrot`，但它是 ComfyUI 文本编码器格式，不能直接给 llama-server 用）。

---

## 二十二、目标轮次 15（2026-12-01 03:40）：交付验收报告 + 提交固化

### 产出

新增 `docs/DELIVERY_ACCEPTANCE.md`：结论、性能基线、质量指标、功能验收矩阵、已知限制、复现步骤、运维要点、待办。

### 第三次仓库重置 → 已用提交固化

并行提交（`e2f8397` 等）把我尚未提交的改动再次清掉，但这次发现规律：

- 我方**通用改进**（留白规则、QA 重试）会被并行方提交进主干
- 我方**部署专属改动**（模板覆盖、broker 换卡）不在他们的视野里，每次都丢

处理：重新应用后**直接提交**，不再以未提交状态留在工作区：

`@
7f1f32e feat(deploy): local H3 workflow override and GPU broker swap   5 files
2b85982 ops(observability): native systemd prometheus stack          6 files
184940e docs: delivery acceptance report and batch QA helper          3 files
`@

工作区已干净，`git status` 无输出。

### 复核

`@
AST OK
112 passed, 1 skipped in 11.14s
ecom-api / ecom-worker / llama-inkling 全 active
`@

---

## 二十三、目标轮次 16（2026-12-01 04:10）：对象存储上线

### 为什么最后用 SeaweedFS

MinIO 走不通：

| 尝试 | 结果 |
|---|---|
| `dl.min.io/server/.../minio` | HTTP 410（社区版停止分发） |
| GitHub releases 二进制 | 404 |
| `dl.min.io/aistor/.../minio` | 能下载，但运行时报 **No license is installed**，建桶被拒 |

改用 **SeaweedFS 3.80**（单二进制、S3 兼容、无许可）。

### 部署中踩的坑

volume 默认监听 **8080**，与 llama-server 冲突 → 服务起来后立刻 panic。改成 8380 后正常。

### 验证

`@
S3 根路径          200
put_bytes          -> http://deployment.example.com:9000/ecom-assets/probe/hello.txt
load_media_bytes   -> b'hello-ecomflow'
公共读             200（内容正确）
/api/ready         {"database":true,"redis":true,"object_storage":true}
ecomflow_s3_up     1
`@

### 真实渲染验证

开启后新的渲染产物直接写入 S3：

`@
output_url = http://deployment.example.com:9000/ecom-assets/renders/<hash>.png
`@

质检能直接读回该 URL 打分，公开访问返回 200 且图片内容正确（1024×1024 灰色围巾）。
历史 `/media` 产物与新的 S3 产物并存，读取逻辑自动兼容。

### 限制（README-storage.md 已写明）

- 未配置 S3 认证，SeaweedFS 默认匿名可写，仅适合内网
- 未做生命周期与备份策略

---

## 二十四、目标轮次 17（2026-12-01 14:50）：Ozon 直连发布器

### 背景

等不到中间网关凭据，改为直接对接 **Ozon Seller API**（用卖家账号的 Client-Id + Api-Key），不再依赖第三方网关。

### 实现

`backend/app/commerce/ozon_publisher.py`：

`@
POST {base}/v3/product/import      -> {"result":{"task_id":N}}
POST {base}/v1/product/import/info -> {"result":{"items":[{offer_id,status,errors}]}}
status=imported -> CONFIRMED
status=failed   -> REJECTED（错误码存进 rejection_reason）
超时/5xx/网络错 -> UNKNOWN（不猜成功、不自动重发）
`@

配置：`LISTING_OZON_CLIENT_ID` / `LISTING_OZON_API_KEY` / `LISTING_OZON_BASE_URL`（默认官方地址）。
填了凭据即自动启用，无需网关；生产环境强制 https。

### 验证（本地 mock Ozon 服务，走真实 API 链路）

`@
freeze(admin)           -> FROZEN
approve(reviewer)       -> APPROVED
submit(admin)           -> CONFIRMED  external_ref=99
mock 收到: Client-Id=test-client, Api-Key 已设置,
           {"items":[{"offer_id":"SCARF-01","name":"Wool scarf","price":"19.9","currency_code":"RUB"}]}
`@

失败路径：

`@
mock 返回 status=failed + errors=[{code:price_too_low}]
submit -> REJECTED，数据库中 rejection_reason = price_too_low
`@

### 顺带修的问题

平台拒绝时 `rejection_reason` 一直是空的（detail 只进了 result_json）。
新增 `_summarize_rejection`：从平台响应里提取错误码写进该列，运营在列表能直接看到「为什么被拒」。

### 测试

`tests/test_ozon_publisher.py` 7 个用例：imported→CONFIRMED、failed→REJECTED、400→REJECTED、503→UNKNOWN、网络错→UNKNOWN、缺 offer_id、缺凭据。

全量 `119 passed, 1 skipped`。

### 说明

验证完已清空测试凭据并停掉 mock，当前 `configured_publisher()` 仍返回 DryRun——不会误把本地模拟当成真实上架。

### 附：告警规则修正

`EcomFlowRenderFailures` 原本是 `failed > 0` —— 只要有历史失败就永久 firing，久了必然被无视。
改为分级：

| 规则 | 表达式 | 语义 |
|---|---|---|
| EcomFlowRenderFailures | `delta(...failed[30m]) > 0` | 30 分钟内**新出现**失败 → warning |
| EcomFlowRenderFailuresChronic | `failed > 2` | 长期积压 → info，与「刚坏」分开 |

重跑两个失败任务确认：**6.87 / 6.62 分，确实不达标**，不是误判——QA 门是对的。

### 新增：上架发布界面

此前整个上架流程只有 API，运营在界面上无法操作。新增顶部「上架」入口 + 面板：

| 组件 | 作用 |
|---|---|
| `api/listing.ts` | 类型化客户端（列表/冻结/批准/拒绝/提交/复核），`draftFromSku` 从 SKU 生成草稿（offer_id + 标题 + 已完成主图/场景图） |
| `components/ListingReleaseModal.tsx` | 面板：发布器状态、冻结表单、记录表（状态/回执/拒绝原因）、按状态启用的操作 |

### 浏览器实测

`@
上架按钮 1 个，面板可打开
发布器标记: simulated（DryRun 未接真实平台）
表格含「回执」「拒绝原因」列
SKU 下拉 7 个选项
冻结 → 行状态变为 FROZEN ✓
自批 → 界面显示 listing_release_self_approval（四眼原则拦截）✓
无 pageerror
`@

面板底部明确提示：申请人不能自批，需换成员账号；只有平台明确回执才算 CONFIRMED。

### 界面全链路验证（双账号）

`@
管理员 <admin-email>   : 选择 SKU -> 冻结快照 -> 4 条 FROZEN
审核人 <reviewer-email>: 看到同一批 FROZEN -> 点批准 -> APPROVED（无报错）
管理员 <admin-email>   : 刷新后看到 APPROVED -> 点提交 -> CONFIRMED
`@

这是第 3 项从「只有 API」到「运营可完整操作」的关键一步，四眼原则在界面上真实生效。

---

## 二十五、目标轮次 19（2026-12-01 15:00）：备份与恢复演练

单机无备份是验收报告里列出的风险，这轮补上并做了恢复演练。

### 备份内容（一次 178MB / 5.7 秒）

`@
ecom_visual.dump   129K   PG 自定义格式
uploads.tgz        165M   本地媒体 97 个文件
seaweed.tgz         13M   对象存储数据
env.backup         1.1K   配置（权限 600）
MANIFEST.txt              清单与恢复提示
`@

脚本自带校验：`pg_restore --list` 与 `tar tzf` 任一失败即退出；默认保留 7 份自动轮转。

### 定时

`ecomflow-backup.timer`：每天 03:30（带 5 分钟随机延迟，Persistent=true 补跑漏掉的）。
已确认 `systemctl list-timers` 显示下次触发时间，手动 `systemctl start` 也成功。

### 恢复演练（关键）

`@
从最近备份 pg_restore 到临时库 ecom_visual_restore：
  skus=6  tasks=50  releases=11
抽样: SKU-BASE-7344 | Merino Wool Scarf Baseline
      UIFIX | Merino Scarf UI-Fixed
媒体包抽样: uploads/1f79f4b531_render.png ...
演练后已 dropdb 清理
`@

结论：备份不只是「跑过一次」，而是**验证过能还原**。

---

## 二十六、目标轮次 20（2026-12-01 15:15）：最终核验

### 全项核验结果

| 项 | 结果 |
|---|---|
| 服务 | 12 / 12 active，0 failed |
| 健康 | `/api/health` ok；`/api/ready` database/redis/object_storage 全 true |
| 后端测试 | 119 passed, 1 skipped |
| 前端测试 | 10 文件 / 29 用例通过 |
| 前端产物 | assets/index-mSTRFS5d.js |
| 告警规则 | 12 条 / 3 组；活跃告警 0 |
| 备份 | 2 份快照；timer enabled，下次 2026-12-02 03:34 |
| 数据 | 6 SKU / 50 任务 / 11 发布记录 |
| 质量 | 42 达标（≥7.5）/ 2 拦截 |

### 一次失败的同步尝试（已回滚）

核验发现 4 个文件「仓库版本比部署新」（并行方扩展了 Ozon 发布器：Decimal 价格、平台校验、更多错误码）。
尝试把仓库版本部署上去：

`@
AST 通过，但 pytest: 6 failed, 113 passed
失败项：test_ozon_publisher 的 503/网络错用例、test_secure_tokens 的生产密钥用例
`@

说明仓库里的 Ozon 改造**尚未与当前部署的协议/配置对齐**（很可能他们还在同一次改造中，
或者还依赖其他未合入的文件）。立即从 `/root/predeploy` 回滚：

`@
119 passed, 1 skipped
ecom-api active，/api/ready 全 true
`@

**结论**：部署保持最后一版已知可用代码；仓库中较新的 Ozon 改造待其自洽后再同步。
这比「为了对齐仓库而在最后一轮破坏可运行系统」更符合交付要求。

---

## 二十七、同步外部开发成果（2026-12-01 15:45）

外部开发方报告「角色识别」能力已上线（提交 17dfaae，后端 141 / 前端 33 测试）。核对结果：

| 声明 | 实测 |
|---|---|
| 最新提交 17dfaae | 该提交存在，但后面还有 5 个（最新 21fc0f5）；主干工作区有未提交的画布改动 |
| 已部署可用 | **未部署到本机**：前端产物无「链接角色识别」字样、后端无 `infer_asset_role` |
| 后端 141 测试 | 部署后实测 **145 passed, 1 skipped**（后续提交又加了用例） |
| 前端 33 测试 | 部署后实测 **11 文件 / 39 用例** |

### 处理

1. 发现并修复：`20261130_0016` / `0017` 两个迁移**只存在于服务器**，仓库缺失 → 已补入并提交（`ec974dc`）。否则克隆仓库重建数据库会失败。
2. 把仓库 HEAD 的 `backend/{app,tests,alembic,scripts}` 与 `frontend/src` 同步到服务器（同步前整包备份到 `/root/predeploy-*.tgz`）。
3. 首次解包后 2 个测试因缺 `scripts/` 模块无法收集，补传后恢复；另有 1 个测试依赖 `.env.production.example` 的新字段，同步后通过。

### 同步后验证

`@
后端  145 passed, 1 skipped
前端  11 文件 / 39 用例通过
构建  dist/index-Dx2lx_2R.js
就绪  database / redis / object_storage 全 true
补丁  image_workflow_key、lease_gpu、OzonSellerPublisher 均仍在
`@

### 角色推断实测（10 个用例，直接调 `infer_asset_role`）

`@
detail.1688.com/offer/...        -> source     0.96
www.alibaba.com/product-detail   -> source     0.96
www.amazon.com/dp/...            -> competitor 0.92
www.ozon.ru/product/...          -> competitor 0.92
www.wildberries.ru/catalog/...   -> competitor 0.92
example.com/wholesale/scarf      -> source     0.82
example.com/product/1/reviews    -> competitor 0.68
shop.example.com/collections/... -> competitor 0.68
example.com/random-page          -> unknown    0.00（提示人工确认）
正文含 minimum order / OEM       -> source     0.65
`@

与「自动建议 + 人工确认」的设计一致：证据不足时给 unknown 而不是硬猜。

---

## 二十八、外部成果核对与角色判定修正（2026-12-01 16:10）

### 核对：报告状态落后于远端

| 报告 | 实际 |
|---|---|
| 远端 main = `ebb6418` | `origin/main` = **`eaf5c87`**（已包含你之后的提交与我补的迁移修复） |
| Alembic `0015 (head)` | 仓库与部署均为 `20261130_0017 (head)` |
| 后端 143 / 前端 34 | 部署实测 **148 passed** / **11 文件 39 用例** |

### 核对属实的部分

- 备份脱敏：`backup.sh` 只导出 `.env` 的**键名**，且先写临时目录再 `mv` 原子完成（比我原版本更安全）
- JSON-LD / OpenGraph Product 识别已实现（`"@type":"Product"`、`og:type=product` 正则）
- 结构化最小起订量（`minimumOrderQuantity`）识别已实现

### 修正了一个实质 bug

原实现顺序是「URL 货源词 → **URL 竞品词(return)** → 正文信号」，导致：

`@
https://factory.test/item/9527
  + "Minimum order: 500 pieces. OEM/ODM available."
  => competitor 0.68   ← 明确供应商页面被误判为竞品
`@

即「最小起订量 → 货源」这条只在 URL 不含零售词时成立，与报告描述不完全一致。

**修复**：显式页面证据（正文起订量/批发/OEM、结构化 MOQ）优先于通用 URL 词；
两者同时出现时返回 `unknown` 并说明「证据冲突，请人工确认」，不硬猜。

复核：

`@
MOQ 文本 + /item/ URL   -> unknown 0.00（冲突，人工确认）
MOQ 文本 + 干净 URL     -> source  0.65
结构化 MOQ              -> source  0.72
JSON-LD / OG Product    -> competitor
无信号                  -> unknown 0.00
`@

新增 3 个回归测试；全量 **148 passed, 1 skipped**；已提交并推送（`eaf5c87`）。

### 提取 → 角色面板：已验证（此前未做）

之前我只验证了 `infer_asset_role` 逻辑和打包产物，**没跑过界面链路**。这次在真实浏览器里跑通了：

| 步骤 | 结果 |
|---|---|
| 打开「调研素材」→「链接提图/视频」 | 标签命中 1 |
| 粘贴真实 URL 并点「开始批量提取图片与视频」 | 按钮命中 1 |
| 等提取完成 | **「链接角色识别」面板出现** |
| 面板内容 | 页面行 + 原因「没有足够证据自动判断，请人工确认 0%」+ 待确认下拉 |
| 素材 | 图片带 `待确认` 角色标签 |
| 导入区 | 「按已确认角色自动分货源/竞品并绑定指定 SKU」+ SKU 选择 |
| 页面错误 | 无 |

用的样本是 `books.toscrape.com` 的商品页（对爬虫友好）：抓图成功、角色如实给 `unknown`，没有硬猜。

### 部署已追平仓库

`@
同步 backend/app + tests + alembic + scripts、frontend/src、env 示例
后端 151 passed, 1 skipped
前端构建通过，alembic 0017 head
ecom-api / ecom-worker active，/api/ready 三项全 true
`@

---

## 二十九、服务器部署核验与运行测试（2026-12-01 16:50）

### 部署一致性

对 9 个关键文件做 md5 比对（main/routes/worker/workbench.service/workbench.routes/qa_policy/listing_release/ozon_publisher/AssetLibraryView）：

`9 / 9 SAME` —— 服务器运行的就是当前仓库 HEAD（`3d34217`）的代码。

### 服务状态

`@
服务 11 / 11 active（含 seaweedfs、prometheus、alertmanager、alert-sink）
/api/health  ok
/api/ready   database=true, redis=true, object_storage=true
后端测试     151 passed, 1 skipped
Alembic      20261130_0017 (head)
前端产物     assets/index-Dx2lx_2R.js
`@

### 运行测试（真实跑一遍全链路）

| 阶段 | 耗时 | 结果 |
|---|---|---|
| 建 SKU | 0.0s | 201 |
| VLM 策划 | 112.9s | 10 个任务槽 |
| 主图 + 场景渲染与质检 | 136.7s | main=**7.58 通过**，scene=6.47（重试用尽仍不达标） |
| 上架状态机 | 0.1s | freeze→FROZEN，reviewer approve→APPROVED，submit→**SIMULATED** |

合计 249.8s。

### 一个语义变化（上游改进）

提交结果现在是显式 `SIMULATED`，而不是之前的 CONFIRMED：

`@python
class DryRunPublisher:
    """Explicit local simulation; never labels an external write as confirmed."""
`@

即本地模拟不再伪装成「平台已确认」，与 fail-closed 原则一致。

---

## 三十、告警归零与失败原因可操作化（2026-12-01 17:05）

### 处理积压

| 动作 | 数量 | 说明 |
|---|---|---|
| 取消空转 PENDING | 7 | 只建了计划未入队的任务，会占队列并触发「待办堆积」 |
| 重试 FAILED | 3 | 用当前镜头/留白规则重跑 |

重试结果：

`@
b23b7172  detail  6.62 -> 7.50  COMPLETED
8f67c101  main    6.87 -> 7.51  COMPLETED
b9af8083  scene   6.47 -> 7.48  FAILED（差 0.02）
`@

即重试确实能把大部分「差一点」的样本救回来。

### 7.48 的根因不是渲染质量

反馈里写着「货源图不可读，几何保真度仅给中性分」。查库确认：该 SKU（`SKU-EXAMPLE`，运行测试时用 API 直建）
`sku_projects.source_images` 为空。没有货源图时本地像素质检给几何中性分 2.0/4，
按 0.65/0.35 混合后天花板正好落在 ~7.5，于是永远差一点点。

对比：有货源图的 SKU 均分 8.26~8.75，无图的 7.53 —— 差距来自「无法评估」，不是「画得差」。

### 修复：失败原因要能直接指导下一步

新增 `failure_feedback()`（`app/worker.py`）：失败时在原有评语后补上

`@
货源图不可读 ｜ 总评 7.48，低于通过线 7.50（差 0.02） ｜ 该 SKU 未提供货源图，几何保真度无法校验；补图后重试可复检
`@

3 个单测覆盖（有差距、缺货源图、未知分数）。已部署，服务器 **154 passed, 1 skipped**，worker 已重启。

### 告警

处理前 2 条（新失败 delta + 慢性失败），处理后 **0 条**。
慢性规则 `failed > 2` 现在只有 1 条真实失败，符合预期；不是靠调阈值掩盖。

---

## 三十一、精修环节实测验收（2026-12-01 17:20）

目标 2 的「精修」此前只确认过入口存在，这轮把两条能力都跑通了。

### 接口层

| 操作 | 结果 |
|---|---|
| `PATCH /api/tasks/{id}/copy` 改留白文案 | 200，库里 `prompt_payload.overlay_copy_title` 已更新 |
| `POST /api/skus/{id}/artifacts/refined` 保存精修图 | 200，真实 1024×1024 PNG（1.05MB）→ SeaweedFS，返回 URL 可访问（HTTP 200） |
| `GET /api/skus/{id}/artifacts` | 列表含 `refined_png`，DB 计数一致 |

### 界面层

「精修排版」打开的是**一体化 Konva 精修台**，四个模式：

`@
文字图层   多语言（中/EN/RU/日/DE/FR/AR）、识别文字、字号/颜色/锁定位置、快捷指令
图像调整   亮度等参数调节
底图改字   在成品底图上替换文案
局部重绘   局部重绘
`@

画布上文字图层可直接拖拽缩放（截图可见控制柄），底部状态为 `画布 640×640 · 文字独立图层`，
并支持导出 SKU ZIP 与 2x PNG。无页面错误。

### 结论

目标 2 的五个环节（建 SKU → 策划 → 出图 → 质检 → 精修）现在全部有实测证据。

### 附带：Ozon 报文补齐尺寸/重量

第 3 项目前的阻塞是凭据，但报文本身此前缺 `dimensions` / `weight` —— Ozon 对多数实物类目要求这两项，
缺少会在**首次真实提交时**被平台拒绝。现在：

`@
preflight  dimensions={depth,width,height} 必须为正整数，否则 listing_ozon_dimensions_invalid
preflight  weight 必须为正整数，否则 listing_ozon_weight_invalid
_item      两者存在时原样写入 items[0]
`@

3 个新单测（正常写入、非法尺寸、非法重量）。服务器 **157 passed, 1 skipped**，API 已重启。

---

## 三十二、上架预检（2026-12-01 17:35）

等凭据期间先解决一个必然踩的坑：**提交后才被平台告知缺字段**。现在冻结前就能看到。

### 后端

| 变更 | 说明 |
|---|---|
| `ozon_preflight_errors(payload)` | 纯函数，不联网、不需要凭据，逐项返回**全部**问题码 |
| `OzonSellerPublisher.preflight` | 改为复用该函数，仍抛第一个错误（保持原有契约） |
| `POST /api/commerce/listing/preflight` | 需登录；返回 `{ok, platform, errors}` |

覆盖项：offer_id、标题、价格、币种、类目 ID、类型 ID、图片、尺寸、重量、生产环境 https 图片。

### 前端

「冻结快照」点击时先调预检，不通过则在面板顶部显示可读提示，例如：

`@
⚠ 平台预检未通过（提交会被平台拒绝）：缺少类目 ID；缺少类型 ID；缺少图片
`@

仍允许冻结（冻结是内容快照，与平台要求无关），只是提前把问题摆出来。

### 实测

`@
接口：空草稿 -> ok=false，6 个问题码全部返回
      完整草稿 -> ok=true
      platform=amazon -> listing_publisher_platform_unsupported
界面：点冻结 -> POST /preflight 200 -> POST /freeze 200 -> GET 列表 200
      面板显示「平台预检未通过…缺少类目 ID；缺少类型 ID；缺少图片」，无页面错误
`@

测试：后端 **162 passed, 1 skipped**（新增 5 个预检测试），前端构建通过。

---

## 三十三、冻结的内容级幂等（2026-12-01 18:05）

### 发现的问题

账本里出现了同内容的重复记录：

`@
d09ac402  FROZEN   2 条（00:40、00:41 各一次）
4fb59166  REJECTED 3 条
`@

原因：界面每次点「冻结」都生成新的 idempotency_key，而服务端只按 key 去重，
所以同一份内容会不断新增记录。更严重的是——**可以用新冻结绕过「UNKNOWN 不得重发」**：
UNKNOWN 记录被状态机挡住，但重新冻结会得到一个新的可提交记录。

### 修复

冻结前增加内容级判定：同一 `(workspace, platform, store_ref, market, preview_sha256)` 若已存在
**FROZEN / APPROVED / SUBMITTING / UNKNOWN** 记录，直接返回该记录，不新建。

REJECTED / CONFIRMED / SIMULATED 不阻止新冻结——被拒后同样内容重走一轮是合法流程。

### 实测（服务器）

`@
同一内容冻结 3 次（3 个不同 idempotency_key）
  ids: d5e52347 / d5e52347 / d5e52347   同一 id
  记录数 13 -> 14，只新增 1 条
改动内容后再冻结 -> 新 id 5c146874，记录 +1（符合预期）

UNKNOWN 防绕过：插入一条同内容的 UNKNOWN 记录后冻结同内容
  -> 返回该 UNKNOWN 记录本身（id 一致）
  -> 该 sha 只有 1 条记录
`@

### 测试

新增 3 个用例：内容幂等、被拒后可重新冻结、UNKNOWN 不可被洗白。
服务器 **165 passed, 1 skipped**。

测试产生的探针记录已清理（18 → 13 条），历史重复对（d09ac402 两条）保留作为修复前数据。

---

## 三十四、视频链路回归（2026-12-01 18:40）

代码这轮改动不少（质检反馈、上架幂等、预检），视频自早前验证后没再跑过，做一次回归。

### 路径

`@
场景图质检 7.48（不达标）→ 重试 7.12（更低）→ 再重试 7.58（达标）
POST /api/skus/{id}/approve-videos  -> 两个待审视频入队
视频渲染完成
`@

### 产物校验（ffprobe）

| 项 | 值 |
|---|---|
| 编码 | h264 768×768，124 帧 |
| 音频 | aac，163 帧 |
| 时长 | 5.17s |
| 大小 | 1.73 MB |
| 质检 | 9.0 |

### 一个正向副作用

此前 2 个视频长期停在 `PAUSED_FOR_APPROVAL`（原本用于演示审批门）。这次审批放行后都渲染完成，
审批门的证明改由测试本身承担：**场景图 7.48 时接口拒绝放行，7.58 时才放行**——这就是门在起作用。

### 当前状态

`@
任务  COMPLETED=48, CANCELLED=11, TIMED_OUT=1（无 FAILED）
视频  12 个已完成，均分 9.00
告警  0（渲染中的 EcomFlowRenderStuck 随完成自动消解）
`@

---

## 三十五、备份静默失败的可见性（2026-12-01 19:25）

上一轮修掉了「备份跑不了」和「备份恢复不了」，但那两个问题都是**我手工发现的**。
如果定时任务再静默失败，仍然没人知道。这轮把监控补上。

### 链路

`@
backup.sh 成功后写出指标
  -> /var/lib/node_exporter/textfile/ecomflow_backup.prom
  -> node_exporter textfile collector
  -> Prometheus 抓取（job=node）
  -> ecomflow-backup 规则组
  -> Alertmanager -> 本地 sink（jsonl）
`@

指标：`ecomflow_backup_last_success_timestamp_seconds` / `_duration_seconds` / `_size_bytes`。

### 规则

| 告警 | 条件 | 级别 |
|---|---|---|
| `EcomFlowBackupStale` | `time() - last_success > 93600`（26h），持续 5m | critical |
| `EcomFlowBackupMissing` | `absent(...)`，持续 30m | warning |

### 实测演练

`@
写入 27.8 小时前的时间戳
[  20s] EcomFlowBackupStale pending
[ 320s] EcomFlowBackupStale FIRING（与 for: 5m 一致）
运行真实备份 -> 指标刷新
[  15s] 告警消解
sink 记录：17:19:55 firing / 17:20:25 resolved
  描述："最后一次成功备份距今 1d 3h 52m 5s（阈值 26h）"
`@

### 顺带对齐的一处配置漂移

服务器实际的规则文件是 `/etc/prometheus/rules/ecomflow.yml`，而仓库里是 `observability/prometheus/ecomflow.rules.yml`，
两者内容已经不同步。已用服务器版本覆盖仓库副本（4 组 / 14 条规则），保持单一事实来源。

---

## 三十六、登录限流可被绕过（2026-12-01 19:55）

### 发现

登录限流按 `X-Forwarded-For` 计算 IP，而 uvicorn **默认开启 `proxy-headers`** 且信任来自本机 127.0.0.1 的该头，
直接把客户端可控的值写进了 `request.client`。

实测（修复前）：

`@
不带该头：401 ×5 -> 429（第 6 次被拦）
每次换一个该头：401 ×12 -> 全程无 429（完全绕过）
`@

即暴力破解保护对任何能设置请求头的客户端无效。

### 修复（两层）

| 层 | 改动 | 作用 |
|---|---|---|
| uvicorn | `--no-proxy-headers` | 直连部署时不再采信该头，`request.client` 恢复为真实对端 |
| 应用 | `trust_forwarded_for`（默认 false） | 即使前面有代理，也要显式开启才采信；开启时仍取最后一跳 |

同时把此前只存在于服务器的 `ecom-api.service` 纳入仓库（含 `--no-proxy-headers` 与说明），
并修正 `docker-compose.yml` 的启动命令。

### 修复后实测

`@
每次换一个该头：401 ×5 -> 429,429,429（第 6 次起被拦）
限流键归属：sha256(127.0.0.1) —— 真实对端
清空键后 admin 登录：200
`@

### 测试

新增 `test_login_limiter_keys.py`（4 个用例：默认忽略该头、轮换该头不换桶、显式信任时采信、缺失 client 兜底），
并更新原有「采信最后一跳」用例为显式信任。本地 **171 passed**，服务器 **170 passed, 1 skipped**。

---

## 三十七、多工作区隔离被登录自动入组破坏（2026-12-01 20:20）

### 验证方法

创建第二个工作区 B 和一个只属于 B 的用户，然后用该用户访问默认工作区的资源。

### 发现

首次测试时，用 `X-Workspace-Id: workspace_default` 请求竟然返回 **200 和该工作区的 SKU 列表**。
查成员表：该用户同时属于 B 和 `workspace_default`。

根因在登录处理：**每次登录都会无条件把用户加进默认工作区**——

`@python
await ensure_workspace_member(session, DEFAULT_WORKSPACE_ID, user["id"], role)
`@

所以任何工作区的用户，只要登录一次，就自动获得默认工作区的访问权，隔离形同虚设。

### 修复

只在用户**还没有任何工作区**时才兜底加入默认工作区（新增 `has_any_workspace()`）：

`@python
if not await has_any_workspace(session, user["id"]):
    await ensure_workspace_member(session, DEFAULT_WORKSPACE_ID, ...)
`@

### 修复后实测

`@
指定别人的工作区            -> 403
读别人的 SKU               -> 404
导出别人的 SKU              -> 404
读别人的发布记录            -> 404
自己的 SKU 列表             -> 200（0 条）
`@

### 顺带发现的两个小问题

1. `DELETE /api/users/{id}` **只移除成员资格**，不删账号，但路径与返回让人以为账号已删；
   实测删除后该用户仍能登录。已用 `PATCH status=disabled` 禁用测试账号（登录返回 403）。
2. `POST /api/tasks/{id}/retry` 对空 id 返回 405 而非 404（路由匹配问题，非安全问题）。

测试数据已清理：测试工作区删除、成员关系清空、账号禁用。

---

## 三十八、并发提交与媒体暴露面（2026-12-01 20:45）

### 并发提交：通过

8 线程同时对同一条 APPROVED 记录提交：

`@
200 SIMULATED × 1
409 listing_release_state_invalid × 5
409 listing_release_conflict × 2
release attempts=1（只发布一次）
`@

说明 `expected_status=APPROVED` 的 CAS 有效，重复提交被挡在发布之前。

### 审计日志：通过

同一批请求在 `audit_events` 中留下了完整记录（actor / role / action / target / status_code / 时间），
包括 7 条 409 失败请求——失败也被审计，不是只记成功。

### 媒体访问控制：发现暴露面

`@
后端 /media 代理（无凭据）      -> 401  ✓
对象存储直链（无任何凭据）      -> 200，返回完整 1.73MB 文件  ✗
SeaweedFS 监听                  -> deployment.example.com:9000（局域网可达）
`@

即：数据库里存的是对象存储**绝对 URL**，前端直接用它加载图片，绕过了带鉴权的 `/media` 代理。
任何能访问 9000 端口、拿到 URL 的人都能读取任意租户的成品图。

**当前实际风险**：仅在局域网内；URL 含 128 位 UUID 不易猜；但无过期、无撤销、无租户校验。

**未在本轮修复的原因**：正确做法是改成「存对象键 + 由后端签发短时 URL 或走鉴权代理」，
涉及存量 URL 迁移与前端改造，属于设计变更，不适合在验证轮里顺手做。

**建议的修复路径**（按投入排序）：

1. SeaweedFS filer 开启 `jwt signing`，后端签发带过期时间的 URL（改动集中，兼容现有存法）
2. 或把 SeaweedFS 只监听 127.0.0.1，所有媒体经 `/media` 代理（需前端与存量 URL 迁移）
3. 临时缓解：防火墙限制 9000 只允许应用服务器与本机访问

---

## 三十九、会话安全与大请求体（2026-12-01 21:10）

### 会话安全：四项全通过

| 场景 | 结果 |
|---|---|
| 改密后旧会话 | 401（新会话 200） |
| 登出后旧会话 | 401 |
| 强制过期（库中改为 1 小时前） | 401 |
| 过期后重新登录 | 200 |

说明 `expires_at > now()` 与 `revoked_at is null` 两个条件都真正生效，不是只写在查询里。

### 大请求体：两处缺陷

**① 没有请求体上限**

`@
13.3MB 请求体 -> 200（正常）
40.0MB 请求体 -> 500，API RSS 194MB -> 312MB
`@

单请求即可让进程内存翻倍，重复请求可打爆进程；且超大请求返回 500 而不是拒绝。

修复：中间件按 `Content-Length` 在**读入内存之前**拒绝，上限 `max_request_bytes`（默认 32MB）。

**② 内容超限返回 500 而不是 413**

`materialize_url` 本来有 15MB 上限并抛 `WorkbenchError(413)`，但 `/artifacts/refined` 没接住，
而且我第一版补的 `except WorkbenchError` **因为 routes.py 没导入该类**，直接变成 NameError → 仍是 500。

修复：补导入 + 转换异常。

### 修复后实测

`@
16MB 内容 -> 413 {"detail":"文件超过 15MB"}   （修复前 500）
RSS 129MB -> 130MB                            （修复前 194MB -> 312MB）
正常请求 -> 200
40MB 请求体 -> 连接被重置（服务端在读取前拒绝）
`@

注：超过 Content-Length 上限时客户端看到的是连接重置而非 413——
这是「不读完请求体就拒绝」的固有行为，浏览器侧表现为网络错误。

---

## 四十、媒体访问控制修复（2026-12-01 21:50）

上一轮记录的暴露面（对象存储直链无鉴权）本轮修掉了。

### 做法

| 层 | 改动 |
|---|---|
| 响应 | 中间件把对象存储绝对地址改写为同源代理路径 `/api/media/raw/<key>` |
| 代理 | 新增 `GET /api/media/raw/{key}`：需登录，按工作区校验对象归属后再流式返回 |
| 存储 | SeaweedFS 全部端口改为只监听 `127.0.0.1` |
| 内部读取 | `load_object_bytes` 走 `S3_ENDPOINT_URL`（本机），不再用公网基址 |

浏览器请求代理路径时会自动带上同站 Cookie，因此鉴权天然生效；前端无需改动。

### 实测

`@
响应中的媒体地址        原来是 http://deployment.example.com:9000/...，现在是 /api/media/raw/...
代理（带 Cookie）        200，1,035,853 / 1,417,198 字节（与源文件一致）
代理（无 Cookie）        401
跨工作区访问             404（对象不存在）
从局域网直取 9000        无法连接（端口已收回 127.0.0.1）
界面 37 张图             全部加载成功（naturalWidth > 0）
`@

### 过程中踩的四个坑（都靠实测发现）

1. 中间件里 `call_next` 返回的是流式响应，没有 `.body` —— 改写必须消费 `body_iterator` 再重建；
2. 改写后 URL 仍带 S3 预签名查询串，代理端点需先剥掉 `?X-Amz-...`；
3. 改写时剥掉了 bucket 前缀，取对象 404；
4. 存储收回本机后，取对象仍用公网基址 `deployment.example.com:9000`，连接被拒。

### 已知取舍

- 代理每次请求都要查一次归属（两个 LIKE 查询），当前数据量下无感；大目录时应加对象键索引表。
- 代理不做 Range 分片，视频拖动可能不如直连顺滑；如需优化可在代理里透传 Range。

### 附带修复：对象存储探针的永久闩锁

收窄监听后 `/api/ready` 一度报 `object_storage=false`、并触发 `EcomFlowObjectStorageDown`。

根因不是存储不可用，而是探针的失败标记是**永久布尔闩锁**：一次瞬时失败之后，进程再也不重试，
就绪检查长期误报。改为带 30 秒冷却的时间戳，恢复后自动转好。

实测：重启后 `{"ready":true,"checks":{"database":true,"redis":true,"object_storage":true}}`，告警回到 0。

---

## 四十一、全站回归与失败告警漏报（2026-12-01 21:55）

### 回归（媒体改写中间件影响所有 JSON 响应，必须验证）

| 项 | 结果 |
|---|---|
| 读接口 5 个 | 全 200 |
| 上架状态机 | freeze / approve / submit 全 200，终态 SIMULATED |
| 真实渲染 → 落库 → 改写 → 代理 | 任务走完 PENDING→RENDERING→QA_CHECK，落库为绝对 URL，响应为 `/api/media/raw/...`，代理取回 200（1,382,131 字节） |
| 90 分钟日志 | 全站 5xx 仅 2 条，均为修复超大请求体之前的记录 |
| media/raw | 24 次 200、2 次 401（无 Cookie 探针）、无 5xx |

### 发现的漏报

回归里那次渲染未达通过线（6.97）被判失败，但**告警没响**。

规则是 `delta(ecomflow_render_tasks{status="failed"}[30m]) > 0`，而该指标是「当前各状态条数」的 gauge。
查时序发现窗口内只有**一个采样点**——服务重启后 Prometheus 的窗口基线没了，`delta` 恒为 0。

即：**只要在失败前后重启过 API，新失败就不会报警。**

### 修复

不再依赖 delta 基线，改为从数据库直接算窗口内失败数：

`@
ecomflow_render_failed_recent_30m
  = count(render_tasks where status='FAILED' and finished_at > now()-30m)

规则：ecomflow_render_failed_recent_30m > 0，持续 5m
`@

### 实测

`@
指标上报 1
17:45:16 EcomFlowRenderFailures FIRING（失败发生后约 5 分钟，符合 for: 5m）
`@

告警会在失败发生 30 分钟后自动消解（窗口滑出），不需要人工干预。

### 附带：媒体代理支持 Range

文档里原本记着「代理不做 Range 分片，视频拖动可能略慢」。本轮补上：

```
全量        200，1,730,708 字节，Accept-Ranges: bytes
Range 0-1023 206，1,024 字节，Content-Range: bytes 0-1023/1730708
越界 Range   416，Content-Range: bytes */1730708
```

视频拖动不再需要整包下载。

---

## 四十二、资源与告警生命周期验证（2026-12-01 22:15）

### 告警确实会自己消解

`@
18:09 - 18:13  EcomFlowRenderFailures pending（metric=1，等 for: 5m）
18:13:34       firing
18:14:14       none（metric=0，30 分钟窗口滑出后自动消解）
`@

上一轮只验证了「会响」，这一轮验证了「会停」——两者都实测过，不是按预期推断。

### 资源：不是泄漏，是分配器保留

| 阶段 | RSS | fds | pg 连接 |
|---|---|---|---|
| 基线 | 137MB | 19 | 5 |
| 200 次请求后 | 301MB | 30 | 14 |
| 静置 60s | 301MB | 30 | 14 |
| 再压 3×200 次 | 294MB | — | — |

若为泄漏，后三轮应继续线性上涨；实际停在 294-300MB 并略微回落，说明是 Python 分配器保留而非泄漏。
连接数稳定在池上限附近（5 + 15 overflow），不随请求累积。

### 并发与连接池

`30 并发 × 5 次 /api/state → 150 / 150 全部 200`，耗时 88.7s（单请求约 590ms）。
连接池打满时是排队而非报错，未出现 5xx 或超时。

顺带确认：/api/state 返回 125KB JSON 时单请求约 0.6s，是当前最重的读接口。

---

## 四十三、Worker 崩溃恢复与 GPU 租约缺陷（2026-12-01 22:45）

### 恢复机制本身是好的

渲染中 `SIGKILL` worker：

`@
15s   RENDERING
18s   杀掉 worker（systemd 5 秒后自动拉起）
228s  gen 0 -> 1，retry 0 -> 1  ← 心跳 180s 超时后由 cron 重新入队
`@

### 但发现一个真实缺陷：陈旧 GPU 租约

被杀的 worker 持有 `ecom:gpu:lease`（当时 TTL 1800s），重入队的任务**在租约上等了 13 分钟**：
ComfyUI 队列空、GPU 0%、worker 有心跳但没有任何日志。

即：**任何一次 worker 崩溃或发版重启中的渲染，都会让后续渲染最多阻塞 30 分钟。**

### 修复

租约改为「短 TTL + 定期续期」：

| 项 | 改前 | 改后 |
|---|---|---|
| TTL | 调用方传 900~1800s | 固定 90s |
| 续期 | 无 | 每 30s `pexpire`，token 不匹配即停止 |
| 崩溃后占用 | 最多 30 分钟 | 最多 90 秒 |

### 实测

`@
清除旧租约后，任务获取到的新租约 TTL = 88s（≈90）
崩溃测试：任务经 gen=2 走完 渲染→质检→重试→终态，总耗时约 4 分钟，无长卡
`@

注：那次终态是 FAILED（qa 5.77），属于**真实质量不达标**，不是系统错误——
反馈写明「顶部安全区被帽子占据、top 留白高频边缘占比 15.7%」。

---

## 四十四、异常态验证（2026-12-01 23:10）

### 前端：接口故障时的表现

| 场景 | 结果 |
|---|---|
| 核心接口返回 500 | 顶部红色横幅「无法拉取工作台数据」+「重试同步」按钮，内容区保留空态引导，无页面异常 |
| 会话失效（401） | 自动回到登录页 |

这是产品历史上出过问题的地方（曾因缺少 `catch` 导致建 SKU 静默失败），现在有明确提示与重试入口。

### 发布器：异常必须落到 UNKNOWN

`ListingReleaseService.submit` 用 `except Exception` 兜住发布器的一切异常（超时、断连、5xx），
统一置为 `UNKNOWN` 且 `automatic_retry: false`——即**宁可不确定，也不猜成功**。
已有 UnknownPublisher 用例覆盖。

注：网关式发布器 `HTTPPublisher` 强制 https，本地无法指向 http mock 做端到端验证；
其异常路径由服务层的兜底逻辑保证。

### 数据库重启：连接池自愈

`@
重启前 /api/skus -> 200
systemctl restart postgresql 后每 3 秒探测，连续 6 次：ready=200 skus=200
就绪：database / redis / object_storage 全 true
`@

没有出现连接失效导致的 5xx。

---

## 四十五、交付说明（2026-12-02 00:00）

最终交付说明见 `docs/DELIVERY_HANDOFF.md`（状态、验证命令、缺口、运维、文档索引）。

本文件保留为**逐轮工作日志**，用于追溯每个结论的实测过程。

---

## 四十六、目标收尾（2026-12-02 00:05）

40 轮目标执行结束。最终状态：

| 项 | 值 |
|---|---|
| 服务 | 12 / 12 active |
| 就绪 | database / redis / object_storage 全 true |
| 后端测试 | 172 passed, 1 skipped |
| 前端测试 | 39 passed |
| 告警 | 2 条（真实失败，窗口内；会自行消解） |
| 数据 | 7 SKU / 60 任务 / 13 发布记录 |
| 备份 | 7 份快照，定时 03:30 |
| 代码 | 与仓库 HEAD 一致（9/9） |

**目标 1、2、4 完成；目标 3 仅缺业务凭据，未闭环。**

工程侧已就绪到「填入凭据即可发起真实提交」：发布器（直连 Ozon / 网关二选一）、
冻结快照、四眼审批、幂等账本、拒绝原因落库、提交前预检、运营界面，全部实现并验证。
缺的只有卖家凭据——这不是工程能自行获得的东西。

