# EcomFlow Studio 上线运行手册

## 必需输入

| 配置 | 说明 |
|---|---|
| `APP_DOMAIN` | 指向服务器公网 IP 的正式域名 |
| `ACME_EMAIL` | Let's Encrypt 通知邮箱 |
| `POSTGRES_*`、`DATABASE_URL`、`REDIS_URL` | Compose 内部数据库与队列。新库使用生成的 PostgreSQL 密码，已有数据卷使用现有数据库凭据 |
| `COMFYUI_MODE`、`COMFYUI_VIDEO_MODE` | 分别选择图片和视频的渲染模式。自建服务使用容器可访问的 `COMFYUI_BASE_URL` |
| `COMFYUI_SERVERLESS_URL`、`COMFYUI_API_KEY` | 图片使用 Serverless 时的服务地址和密钥 |
| `COMFYUI_VIDEO_SERVERLESS_URL`、`COMFYUI_VIDEO_API_KEY` | 视频使用 Serverless 时的服务地址和密钥 |
| `VLM_PROVIDER`、`DEEPSEEK_API_KEY`（或 `OPENAI_API_KEY` / `GEMINI_API_KEY`） | Planner、对话与翻译所选服务商密钥（生产环境不可为 `offline`） |
| `LOCAL_VLM_QA_ENABLED`、`LOCAL_VLM_BASE_URL` 或视觉模型 API 密钥 | 至少配置一路语义视觉质检，自建模型地址必须能从容器访问 |
| `LISTING_PUBLISHER_URL` | 只接受冻结 JSON 与幂等键的 HTTPS 上架提交网关 |
| `LISTING_PUBLISHER_TOKEN` | 上架提交网关鉴权令牌 |
| `LISTING_OZON_CLIENT_ID` | Ozon Seller API Client-Id。经网关提交时填入同一授权店铺的 Client-Id，用于独立回读 |
| `LISTING_OZON_API_KEY` | 与 Client-Id 配对的 Ozon Seller API Key。经网关提交时可使用具备商品读取权限的 Key |
| `LISTING_OZON_CURRENCY` | 授权 Ozon 店铺在 Seller 后台使用的结算币种。表单以配置值初始化，提交前会重新核对冻结币种 |
| `LISTING_WRITE_WORKSPACE_ID`、`LISTING_WRITE_PLATFORM`、`LISTING_WRITE_STORE_REF`、`LISTING_WRITE_MARKET` | 核实并授权的工作区、平台、店铺和市场。Ozon 提交和读取使用同一范围，平台与市场为 `ozon` / `RU` |
| `LISTING_WRITE_AUTHORIZATION_VERSION` | 店铺写入授权记录的版本。变更、撤回或转移授权时同步更新，已有待提交申请需按新版本重新冻结审批 |
| `LISTING_WRITES_ENABLED` | 正常运营为 `true`。灾备复核时设为 `false`，暂停上架、改价和 FBS 发货写入。台账和已授权的只读回读仍可使用 |
| `LISTING_OZON_PRICE_WRITES_ENABLED`、`LISTING_OZON_PRICE_AUTHORIZATION_VERSION` | 独立改价默认关闭。全套 API 与 Worker 升级后，为获准店铺配置直连售价权限及改价授权版本，授权变更时同步更新版本 |
| `LISTING_OZON_FBS_WRITES_ENABLED`、`LISTING_OZON_FBS_AUTHORIZATION_VERSION` | FBS 发货默认关闭。仅为获准店铺启用直连 FBS 写入，并同步记录授权版本 |
| `INTEL_DIGEST_DELIVERY_ENABLED` | 正常运营为 `true`。灾备复核时设为 `false`，日报仍可生成和查阅 |
| `COMMERCE_DATA_GATEWAY_URL` | 只读销售/库存快照网关 HTTPS 地址 |
| `COMMERCE_DATA_GATEWAY_TOKEN` | 只读数据网关鉴权令牌 |
| `COMMERCE_DATA_GATEWAY_SCOPES` | 只读网关授权的工作区、平台和店铺 JSON 列表，API 与 Worker 使用相同配置 |
| `GPU_LEASE_ENABLED` | Redis GPU 分布式租约开关，生产必须为 `true` |
| `S3_*` | 预先创建的私有 S3 桶。应用凭据需要访问、读写与列出所配置的桶。应在生产主机与恢复环境使用相同的对象 URL 基址 |
| `OAUTH_TOKEN_ENCRYPTION_KEY` | 加密 OAuth 授权令牌的主 Fernet 密钥 |
| `OAUTH_TOKEN_DECRYPTION_KEYS` | 可选，逗号分隔的备用 Fernet 密钥，供轮换或恢复备份时读取已有令牌 |
| `METRICS_TOKEN` | `/api/metrics` 抓取令牌 |
| `PROMETHEUS_REMOTE_WRITE_URL`、`PROMETHEUS_REMOTE_WRITE_TOKEN` | 长期指标存储的 HTTPS Remote Write 完整地址和 Bearer 写入令牌。写入样本附带 `ecomflow_deployment=APP_DOMAIN` 标签 |
| `GRAFANA_ADMIN_PASSWORD` | Grafana 管理员密码 |
| `ALERT_WEBHOOK_URL` | 外部告警接收地址 |
| `INTEL_DIGEST_WEBHOOK`、`INTEL_DIGEST_TOKEN` | 运营日报 HTTPS 中继与可选鉴权令牌。中继须返回含消息标识的最终送达回执。见 [运营日报通知](docs/COMMERCE_INTEGRATIONS.md#运营日报通知) |
| `INTEL_DIGEST_WORKSPACE_ID`、`INTEL_DIGEST_CHANNEL_REF`、`INTEL_DIGEST_AUTHORIZATION_VERSION` | 明确批准发送的工作区、渠道标识和批准记录编号 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP 追踪出口 |

## DNS 与证书

1. 为 `APP_DOMAIN` 添加 A/AAAA 记录，指向生产服务器。
2. 放行 TCP 80、TCP 443 和 UDP 443。
3. 使用 `docker-compose.production.yml` 启动 Caddy；Caddy 自动申请并续期证书。
4. Caddy 直接转发 API、媒体、事件流和 WebSocket，并将页面交给前端容器。生产 Compose 只发布 Caddy 的端口，使用外部或独立部署的私有 S3。

## 生成生产环境文件

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\prepare_production_env.py
```

脚本从 `.env.production.example` 创建 `.env.production`，生成 PostgreSQL、OAuth Fernet、指标和 Grafana 密钥。根据上表填写环境对应的地址和凭据。将 `.env.production` 保存在生产主机或密钥管理系统，现有部署继续使用原有的 PostgreSQL 密码和 Fernet 密钥。

## OAuth 令牌加密密钥轮换

在密钥管理系统生成新的 Fernet 密钥，并保留与备份对应的历史密钥。预检和迁移命令从 API 容器的环境读取密钥，输出可读取、待轮换和无法读取的条目数。

1. 保持当前主密钥，把新密钥加入 `OAUTH_TOKEN_DECRYPTION_KEYS`，更新所有 API 实例。版本升级时先让所有实例支持双密钥。
2. 将新密钥设为 `OAUTH_TOKEN_ENCRYPTION_KEY`，把旧密钥保留在 `OAUTH_TOKEN_DECRYPTION_KEYS` 中。更新所有 API 实例，等待旧实例退出。此后新授权使用新主密钥写入，旧授权仍可读取。
3. 在生产堆栈先运行只读检查。确认 `unreadable` 为零后再执行 `--apply`。命令在 PostgreSQL 事务内重新加密，遇到无法读取的记录则整批回滚。它保留授权的更新时间和 Fernet 时间戳。
4. 使用 `--require-primary` 验证所有凭据均可用新主密钥读取，再从服务环境移除旧密钥并重新部署。需要恢复此前的数据库备份时，先从密钥管理系统取得该备份所需的密钥，并在隔离恢复环境验证读取。

```powershell
$env:ENV_FILE = (Resolve-Path .env.production).Path
$composeFiles = @('--env-file', $env:ENV_FILE, '-f', 'docker-compose.yml', '-f', 'docker-compose.production.yml')
docker compose @composeFiles exec -T api python -m scripts.rotate_oauth_credentials
docker compose @composeFiles exec -T api python -m scripts.rotate_oauth_credentials --apply
docker compose @composeFiles exec -T api python -m scripts.rotate_oauth_credentials --require-primary
```

旧备份中的令牌仍依赖写入时使用的密钥。需要回退应用版本时，应先核对该版本是否能读取当前数据库中的两代令牌。 [Fernet 密钥轮换](https://cryptography.io/en/latest/fernet/#cryptography.fernet.MultiFernet)

## 启动前校验

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py --check-only
```

预检必须全部通过后才可启动：

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py
```

部署脚本先检查配置和外部 Serverless 或电商网关的 `/health`，再启动 Compose 栈。迁移成功且 API 和 ARQ Worker 就绪后，脚本从 Worker 内检查 `ffprobe`、自建 ComfyUI 中实际配置的主图、场景图、细节图和视频工作流，以及启用的本地视觉质检模型。此检查只读取节点定义和模型列表。随后从 API 容器只读核对已保存的 OAuth 令牌，检查正式 HTTPS 首页、`/api/ready` 的三项依赖、Prometheus 当前抓取状态及最近一次远端写入。`--check-only` 在启动前停止，`--skip-network` 仅适用于 `--check-only`。

Worker 检查失败时，部署命令返回非零状态，并列出缺失的节点、输入、权重或模型。使用原来的生产环境文件可单独复查。已配置云端视觉质检回退时，本地模型检查失败会显示警告，正式验收仍须验证实际使用的云端模型。

```powershell
$env:ENV_FILE = (Resolve-Path .env.production).Path
docker compose --env-file $env:ENV_FILE -f docker-compose.yml -f docker-compose.production.yml `
  exec -T arq_worker python -m scripts.check_worker_render_readiness
```

接收端需要支持 Prometheus Remote Write 1.0 和 Bearer 鉴权，并使用 Prometheus 容器信任的证书。配置检查验证 HTTPS 地址和令牌格式，部署完成后需在实际接收端核对样本和保留期。[Prometheus Remote Write 配置](https://prometheus.io/docs/prometheus/2.55/configuration/configuration/#remote_write)

访问日志使用请求方法、路径和状态码排查问题。Caddy 和 Nginx 还保留耗时，Nginx 同时记录上游状态与耗时。查询参数和请求头的原值不会进入这些访问日志，OAuth 回调和私有媒体预览仍按原参数处理。Nginx 的请求错误以结构化访问日志为准，进程启动和配置错误由主进程日志记录。HTTP 追踪保留路由、状态和父子调用关系，URL 字段在导出前去掉签名等查询参数。 [Caddy 日志过滤](https://caddyserver.com/docs/caddyfile/directives/log) · [Nginx 访问日志](https://nginx.org/en/docs/http/ngx_http_log_module.html)

工作流失败告警观察过去 30 分钟内结束的失败及超时，历史记录仍可在运行台账和指标中查询。渲染积压只统计已提交且等待开始的任务。渲染卡住告警按照 Worker 的 `RENDER_STALE_HEARTBEAT_SECONDS` 判断，在发现失联两分钟后通知。旧任务缺心跳时依次使用开始和更新时间。当前指标回到正常值后，Alertmanager 发送解除通知。

生产环境首次使用时，从部署主机的项目根目录初始化管理员。以下是 PowerShell 命令，其他 Shell 同样需要将 `ENV_FILE` 指向选定的生产环境文件。

```powershell
$env:ENV_FILE = (Resolve-Path .env.production).Path
docker compose --env-file $env:ENV_FILE -f docker-compose.yml -f docker-compose.production.yml `
  run --rm --no-deps api python -m scripts.reset_admin_password
```

脚本交互读取密码并输出管理员邮箱。用该邮箱登录，随后建立运营和审校账号，在实际工作区分配权限。

## 上线验收

原生部署的渲染 Worker 需要 `ffprobe`。Docker 镜像已包含它。视频完成后核对首帧审批记录、解码证据和 ZIP 中的同一份成片，再人工检查画面。历史分数不能代替成片检查。

Serverless 使用兼容网关的 `POST /api/run` 和 `GET /api/run/{id}`。取消及中断恢复可使用 `POST /api/run/{id}/cancel`，Worker 会查询原任务，收到明确的结束状态后才解除重派限制。网关应保留 `X-Request-ID`，用于查询响应中断且尚未记录任务号的提交。任务号缺失时保留原提交记录，需向网关核对该编号。更换网关或密钥前仍有未决任务时，先用原配置复核。第三方的直接接入路径以各自的接口文档为准。[ComfyDeploy 查询任务](https://docs.comfydeploy.com/docs/api/getRun) · [ComfyDeploy 取消任务](https://docs.comfydeploy.com/docs/api/cancelRun)

升级时使用同一版本的前端、API 和 ARQ Worker。画布整图由 Worker 调度，画布 HTTP 节点所需的专用密钥需配置在 Worker 环境。备份前让整图运行与其派发的生成任务到达终态，避免恢复旧检查点后重复外部写入。遇到「HTTP 写入结果待核对」时，先查接收端，再决定是否发起新的运行。

1. `https://${APP_DOMAIN}/` 返回 200，证书链有效。
2. `https://${APP_DOMAIN}/api/ready` 的数据库、Redis、对象存储均为 true。
3. 使用真实 SKU 完成图片链路和本地视觉 QA。
4. 审批一条视频并核对成片、进度、导出和重试。
5. 用正式店铺凭据验证类目与只读销售库存。运营为授权测试商品整理准备包，审校人员核对实物、素材权利和实际外发文案，再由运营提交并独立核对回执。Ozon 自动上传图片需要平台能抓取的 HTTPS 图链。手动传图流程使用同一份准备包内的已归档图片，并核对平台上的图片和包装尺寸重量。
6. 触发一次外部基础设施告警，确认 Webhook 收到通知。在长期指标后端查询 `ecomflow_db_up{ecomflow_deployment="正式域名"}`，核对样本时间和留存策略，并核对追踪。经授权推送一份运营日报，对照接收渠道回执和日报台账中的回执编号。
7. 重启 API、Worker、Redis 和 Jaeger，确认会话、任务和追踪仍可访问。
8. 在停止写入和任务消费后运行数据库与媒体备份。恢复到隔离数据库、空对象桶和空媒体卷，核对源端与恢复端的台账和媒体 SHA-256。[备份与恢复手册](observability/README-backup.md)

恢复数据库后，先升级到当前 Alembic 版本，再运行 `python -m scripts.prepare_restored_database`。该命令吊销旧会话、暂停旧运行未完成的 HTTP 写入，并将已派发和带授权的已批准上架、改价及 FBS 发货申请转为待核对。核对备份后可能已送达的接收端记录期间，API 与 Worker 使用 `WORKFLOW_HTTP_WRITES_ENABLED=false`、`LISTING_WRITES_ENABLED=false` 和 `INTEL_DIGEST_DELIVERY_ENABLED=false`。检查输出的 `render_holds` 和 `digest_holds`，确认快照里的未结算渲染回执及恢复的日报已暂停发送。[恢复步骤](observability/README-backup.md#在独立-compose-项目恢复)

## 工作流 HTTP 写入回执核对

工作流和单节点试跑共用发送台账。向接收端提交时携带 `Idempotency-Key`。有待核对记录时，同一工作区、商品项目、站点和 URL 路径的写入保持锁定。查询参数、提交方法和节点编号不改变这一范围。接收端的只读查询仍可执行。

使用已登入同一工作区的会话读取 `GET /api/workflow/http-writes?sku_id=<商品项目 ID>`，找到原请求编号和运行记录。接收端须按原编号明确确认未写入。若接收端显示仍在处理、已写入或无法核实，保留原记录。

在工作台选中商品，打开「节点画布 → 运行记录 → HTTP 回执」。页面显示原请求编号、接收主机和关联运行。另一名工作区管理员在接收端查到明确结论后，点击「记录未写入」，填写证据编号并确认。若显示「已核对，可断点续跑」，打开原运行并选择「断点续跑」。后台按原冻结输入复用已完成的节点，对该待重试节点登记新编号。

由另一名工作区管理员向 `POST /api/workflow/http-writes/<原请求编号>/not-applied` 提交 `{"evidence_reference":"接收端明确确认未写入的记录编号"}`。系统写入 `audit_events` 的 `WORKFLOW_HTTP_REVIEW`。响应的 `resume_ready` 表示该原运行是否可续跑。单节点试跑、旧运行和恢复后的已暂停运行需要先核对已完成的节点，再单独处理未完成操作。

从备份恢复后，旧断点的续跑许可暂停。管理员须按原请求和业务标识核查备份之后是否有过同一动作的提交。确认仍未写入后，使用备份恢复确认框，或在 API 请求体中添加 `"post_backup_verified": true`，记录证据并解除该地址的待核对限制。恢复前的原运行继续保持暂停。

## 恢复后的渲染回执

恢复准备保留原渲染请求编号、已知任务号、服务标识和队列代次。Worker 跳过这些回执的自动取消和重派。运营在「批量矩阵 → 异步队列监控」打开「恢复后核对远端回执」，使用原 ComfyUI 历史或原 Serverless 网关确认任务已结束。已知任务号会自动填入。历史缺失、原请求编号不匹配或仍在运行时，工作台保留待核对状态。[ComfyUI 历史查询接口](https://github.com/Comfy-Org/ComfyUI/blob/v0.47.0/server.py#L1039-L1042)

已核对的回执写入 `RENDER_RECEIPT` 审计。需要重跑时，由运营手动提交新队列代次。已删除节点的恢复回执保留在数据库，工作台的核对入口需要原节点和队列代次。

## 账号凭据维护

初始化管理员后，可在工作台“账号与会话”弹窗中自助修改密码。修改成功后，
当前浏览器会获得新的会话，该账号在其他设备上的旧会话立即失效。

仅在管理员遗失密码、无法进入工作台时使用本机应急脚本（支持 `--env-file` 指定 `.env.production`）：

```bash
./backend/.venv/bin/python ./backend/scripts/reset_admin_password.py --env-file ./.env.production
```

脚本要求新密码至少 8 位，并会吊销该管理员已有的全部会话。

## 环境变量白名单与备份

- **HTTP 节点 / 自定义 OAuth 密钥白名单**：画布 HTTP 节点与自定义 OAuth 默认只允许读取专用环境变量（`CUSTOM_WEBHOOK_TOKEN`、`ECOMFLOW_NODE_SECRET_*`、`CUSTOM_WEBHOOK_*`、`*_CLIENT_SECRET`、`OAUTH_CUSTOM_SECRET_*`），防止读取 `DATABASE_URL`、`S3_SECRET_KEY` 等系统密钥；如需额外开放，可通过 `HTTP_NODE_ALLOWED_ENV_VARS` 与 `OAUTH_ALLOWED_SECRET_ENV_VARS`（逗号分隔）显式声明。
- **备份脚本** 支持原生模式和 Docker Compose 模式，默认优先读取 `.env.production`。它转储 PostgreSQL，备份上传卷和 S3 对象，生成 `SHA256SUMS` 后原子发布，并向 `node_exporter` 上报指标。正式部署使用 `BACKUP_S3=required`。

登录防暴力尝试默认限制为同一邮箱/IP 在 15 分钟内失败 5 次（含按邮箱维度独立限流与有界内存兜底）。生产入口必须保持
Caddy 为唯一反向代理，让 `X-Forwarded-For` 最后一跳携带真实客户端 IP；
`LOGIN_RATE_LIMIT_ATTEMPTS` 和 `LOGIN_RATE_LIMIT_WINDOW_SECONDS` 可调整阈值。

## 媒体与历史数据保留治理

管理员可在后台「团队与工作区」页执行两类受控治理（预览与清理接口均限 `admin` 角色，且写操作强制要求 `confirm=true`）：

- **孤立媒体对象清理**：`GET /api/maintenance/orphan-assets` 预览超过指定小时数且未被任何工作区 SKU、任务、品牌、精修或工作流轨迹引用的本地/S3 对象，`POST /api/maintenance/orphan-assets/cleanup` 执行删除。
- **终态历史运行保留策略**：`GET /api/maintenance/retention?older_than_days=30` 统计当前工作区超过保留窗口的终态工作流运行（`workflow_runs`）与电商采集任务（`collection_jobs`），同时保护活跃运行及其断点续跑父记录；`POST /api/maintenance/retention/cleanup` 执行受控清理，并对 `audit_events`、`ai_patch_events`、`commerce_snapshots` 等追加式审计或不可变快照强制拒绝删除（Fail-Closed）。

## 不可直接上线的情况

- `APP_ENV` 不是 `production`。
- 仍使用 `minioadmin` 或空密钥。
- 图片、视频或语义质检中任一生产能力缺少配置或真实样本验收。
- CORS 仍包含开发地址。
- 证书域名与 `APP_DOMAIN` 不一致。
- 告警 Webhook 或远端监控存储未配置。

## 2026-12-03 验收记录

隔离环境使用生产配置、Caddy 本地 CA、独立 S3 桶与离线渲染器。已验证空库启动、`20261203_0021` 旧数据补齐、`alembic check`、管理员初始化、私有媒体上传和跨工作区隔离、Worker 渲染、ZIP 导出、浏览器桌面与移动端，以及 PostgreSQL 备份恢复和 Redis 重启持久化。Docker Desktop 的镜像代理不可用，本次容器联调以缓存运行镜像加载当前源码和前端构建产物。镜像重建及正式环境验收仍是上线门槛。

## 2026-12-07 生产加固与全链路验收记录

在 `codex/local-workbench` 分支完成全仓安全审计、状态机修复、前端校验一致性与部署加固，并通过以下真实环境验证：

- **自动化回归测试**：后端 + Inkling Hub 共 `421 passed, 1 skipped`（Windows 专用 OCR 用例跳过），前端 Vitest 14 套件 `107 passed`，`tsc --noEmit && vite build`、SSR Smoke（10 视图/弹窗）与 `npm audit --audit-level=low`（0 漏洞）全部通过。
- **数据库迁移与真实链路**：在隔离 PostgreSQL 16 + Redis 7 容器上完成全部 21 步 Alembic 空库迁移与 `alembic check`（零漂移）；端到端实测健康/就绪/带令牌指标、管理员初始化与防未认证首登劫持、RBAC（含 `/api/mcp`、`/api/commerce/listing/*`、`/api/ai/*`、`/api/agent/config`）、SKU 策划与视频人工审批卡点、Ozon 四眼发布台账、BOM 成本 CSV 导入导出、运营智能简报与就绪检查、AI 共享记忆桥接跨工作区隔离、MCP JSON-RPC 2.0 协议及 `reset_admin_password.py --env-file`。
- **容器构建与部署配置**：完成新 `backend/Dockerfile`（`python:3.12-slim` + 非 root `app` 用户）与 `frontend/Dockerfile`（Nginx `32m` 与转发头）真实镜像构建，并跑通全栈 Compose 冒烟验证（`database` / `redis` / `object_storage` 三项探活全部为 `true`，ARQ Worker `--check` 健康）；`docker-compose.production.yml`（含 `observability` profile 与锁定版本镜像）、`docker-compose.local.yml`、`nginx.conf` / `nginx.tls.conf` 与可观测性 YAML/JSON（含 Grafana `prometheus` 数据源 UID 对齐及 Alertmanager 无损 `awk` 模板替换）均已校验通过。
- **上线前仍需运维方注入的外部生产输入**：正式公网域名 DNS 解析与 TLS 证书、生产私有 S3 / 公网 HTTPS 图床（Ozon 自动传图用，未配置时可走 `images_manual=true` 手动传图）、真实 VLM/渲染/Ozon/只读数据网关凭据，以及生产告警接收 Webhook。

## 2026-12-09 接管收口与全栈门禁验收记录

在 `codex/local-workbench` 分支完成 Ozon FBS 标签扫码核对收口与全仓验收门禁验证：

- **自动化回归与安全扫描**：后端 + Inkling Hub `668 passed, 1 skipped`（Windows OCR），前端 Vitest 15 套件 `125 passed`，`tsc --noEmit && vite build` 与 SSR Smoke（10/10）全通；`pip-audit`（`backend/requirements.lock`）与 `npm audit --audit-level=low` 均为 0 漏洞。
- **数据库迁移与零漂移**：在全新 PostgreSQL 16 完成全部 38 步 Alembic 迁移（`20241128_0001` → `20261209_0038`）、回退重升与 `alembic check` 零漂移校验。
- **配置、告警与全栈容器浏览器验收**：`deploy/Caddyfile`（`caddy validate`）、两套 Prometheus 告警规则（`promtool test rules` 与 `promtool check config`）、四份 Compose（含 `docker-compose.restore.yml` 内部隔离网络校验）全部通过；完整容器化真实 Chrome 验收 `scripts/accept-browser.sh` 全绿通过（覆盖桌面与 390 px 移动端、多平台交付 ZIP 回读、Ozon 上架/配图/在售/FBS 异步标签与扫码回读、运营智能跨页跳转、MinIO 故障恢复、OAuth 双密钥轮换及 `api`/`frontend`/`privacy_proxy` 零敏感参数日志与追踪脱敏）。
- **待运维与业务方现场签收的外部项**：公网 `APP_DOMAIN` DNS 与正式 TLS 证书、生产私有 S3 与公网 HTTPS 配图源（或采用手动传图）、真实 VLM/渲染/Ozon/经营数据网关/Alertmanager/日报中继/Prometheus Remote Write 凭据、Windows 台式机 MiniMax H3 真实视频成片与 G1 实测计时、授权店铺实单签收。
