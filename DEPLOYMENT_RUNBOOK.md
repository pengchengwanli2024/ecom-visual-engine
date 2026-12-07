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
| `DEEPSEEK_API_KEY` | Planner、对话和翻译密钥 |
| `LOCAL_VLM_QA_ENABLED`、`LOCAL_VLM_BASE_URL` 或视觉模型 API 密钥 | 至少配置一路语义视觉质检，自建模型地址必须能从容器访问 |
| `LISTING_PUBLISHER_URL` | 只接受冻结 JSON 与幂等键的 HTTPS 上架提交网关 |
| `LISTING_PUBLISHER_TOKEN` | 上架提交网关鉴权令牌 |
| `LISTING_OZON_CLIENT_ID` | Ozon Seller API Client-Id；与网关二选一 |
| `LISTING_OZON_API_KEY` | Ozon Seller API Key；必须与 Client-Id 同时配置 |
| `COMMERCE_DATA_GATEWAY_URL` | 只读销售/库存快照网关 HTTPS 地址 |
| `COMMERCE_DATA_GATEWAY_TOKEN` | 只读数据网关鉴权令牌 |
| `GPU_LEASE_ENABLED` | Redis GPU 分布式租约开关，生产必须为 `true` |
| `S3_*` | 预先创建的私有 S3 桶。应用凭据需要访问、读写与列出所配置的桶。应在生产主机与恢复环境使用相同的对象 URL 基址 |
| `OAUTH_TOKEN_ENCRYPTION_KEY` | Fernet 密钥 |
| `METRICS_TOKEN` | `/api/metrics` 抓取令牌 |
| `GRAFANA_ADMIN_PASSWORD` | Grafana 管理员密码 |
| `ALERT_WEBHOOK_URL` | 外部告警接收地址。填写只表示目标已配置，不是「消息已送达」 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP 追踪出口 |
| `NOTIFY_CHANNEL_CANDIDATE` | 通知渠道候选。当前只有 `feishu`，且尚未确认 |
| `NOTIFY_CHANNEL_CONFIRMATION` | 固定为 `pending`（待确认）。环境变量不能改成已接通 |
| `NOTIFY_TRANSPORT` | 隔离演练传输，示例为 `drill-file`。不是真实发送 |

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

## 通知演练（隔离替身）

下面这条命令只在临时目录里跑替身传输。退出码 0 只表示演练脚本跑完，不能当作通知渠道已经可达，也不能当作生产验收。Feishu 仍待确认，演练不会向外发送。`ALERT_WEBHOOK_URL` 或 `INTEL_DIGEST_WEBHOOK` 已填写、以及「通道已配置」，都不是「消息已送达」。`formal_acceptance`、`foundation_ready`、`long_term_complete` 保持为 false。

```bash
PYTHONPATH=deploy python3 -m foundation.drills notify --workdir /tmp/ecomflow-notify-drill
```

## 启动前校验

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py --check-only
```

预检必须全部通过后才可启动：

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py
```

部署脚本先检查配置和外部 Serverless 或电商网关的 `/health`，再启动 Compose 栈。它等待迁移成功、API 就绪及 ARQ Worker 健康，然后通过正式 HTTPS 地址校验首页及 `/api/ready` 的数据库、Redis 和对象存储检查。`--skip-network` 仅适用于 `--check-only`。

生产环境首次使用时，从部署主机的项目根目录初始化管理员。以下是 PowerShell 命令，其他 Shell 同样需要将 `ENV_FILE` 指向选定的生产环境文件。

```powershell
$env:ENV_FILE = (Resolve-Path .env.production).Path
docker compose --env-file $env:ENV_FILE -f docker-compose.yml -f docker-compose.production.yml `
  run --rm --no-deps api python -m scripts.reset_admin_password
```

脚本交互读取密码并输出管理员邮箱。用该邮箱登录，随后建立运营和审校账号，在实际工作区分配权限。

## 上线验收

1. `https://${APP_DOMAIN}/` 返回 200，证书链有效。
2. `https://${APP_DOMAIN}/api/ready` 的数据库、Redis、对象存储均为 true。
3. 使用真实 SKU 完成图片链路和本地视觉 QA。
4. 审批一条视频并核对成片、进度、导出和重试。
5. 用正式店铺凭据验证类目与只读销售库存。由运营与审校人员在授权测试商品上走完冻结、独立审批、提交和回执核对。Ozon 自动上传图片需要平台能抓取的 HTTPS 图链，也可以在建卡后由运营手动上传图片和补齐尺寸重量。
6. 触发一次外部告警，确认 Webhook 收到通知，并核对追踪和指标的留存。
7. 重启 API、Worker、Redis 和 Jaeger，确认会话、任务和追踪仍可访问。
8. 对数据库执行 `pg_dump -Fc`，对私有桶启用独立备份或版本保留，并纳入历史 `media_data` 卷。用隔离数据库与对象桶恢复演练，比较媒体 SHA-256 和数据库记录。

恢复数据库后必须立即执行以下会话吊销语句，再启动 API/Worker。备份会包含
`auth_sessions` 表，若不吊销，灾备恢复可能让备份时刻的有效浏览器会话重新生效：

```sql
UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL;
```

## 账号凭据维护

初始化管理员后，可在工作台“账号与会话”弹窗中自助修改密码。修改成功后，
当前浏览器会获得新的会话，该账号在其他设备上的旧会话立即失效。

仅在管理员遗失密码、无法进入工作台时使用本机应急脚本：

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\reset_admin_password.py
```

脚本要求新密码至少 8 位，并会吊销该管理员已有的全部会话。

登录防暴力尝试默认限制为同一邮箱/IP 在 15 分钟内失败 5 次。生产入口必须保持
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
