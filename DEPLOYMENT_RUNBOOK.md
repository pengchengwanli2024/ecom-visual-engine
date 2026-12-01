# EcomFlow Studio 上线运行手册

## 必需输入

| 配置 | 说明 |
|---|---|
| `APP_DOMAIN` | 指向服务器公网 IP 的正式域名 |
| `ACME_EMAIL` | Let's Encrypt 通知邮箱 |
| `COMFYUI_VIDEO_SERVERLESS_URL` | 视频 Serverless 服务地址 |
| `COMFYUI_VIDEO_API_KEY` | 视频服务密钥 |
| `DEEPSEEK_API_KEY` | Planner、对话和翻译密钥 |
| `LISTING_PUBLISHER_URL` | 只接受冻结 JSON 与幂等键的 HTTPS 上架提交网关 |
| `LISTING_PUBLISHER_TOKEN` | 上架提交网关鉴权令牌 |
| `LISTING_OZON_CLIENT_ID` | Ozon Seller API Client-Id；与网关二选一 |
| `LISTING_OZON_API_KEY` | Ozon Seller API Key；必须与 Client-Id 同时配置 |
| `COMMERCE_DATA_GATEWAY_URL` | 只读销售/库存快照网关 HTTPS 地址 |
| `COMMERCE_DATA_GATEWAY_TOKEN` | 只读数据网关鉴权令牌 |
| `GPU_LEASE_ENABLED` | Redis GPU 分布式租约开关，生产必须为 `true` |
| `S3_*` | 生产对象存储，禁止使用默认 MinIO 凭据 |
| `OAUTH_TOKEN_ENCRYPTION_KEY` | Fernet 密钥 |
| `METRICS_TOKEN` | `/api/metrics` 抓取令牌 |
| `GRAFANA_ADMIN_PASSWORD` | Grafana 管理员密码 |
| `ALERT_WEBHOOK_URL` | 外部告警接收地址 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP 追踪出口 |

## DNS 与证书

1. 为 `APP_DOMAIN` 添加 A/AAAA 记录，指向生产服务器。
2. 放行 TCP 80、TCP 443 和 UDP 443。
3. 正式证书有两条路径，都不能用开发自签代替：
   - `docker-compose.production.yml` 里的 Caddy ACME 只表示准备申请证书。配置通过不等于证书已经签发，更不是正式验收。
   - 已有正式证书时，用 `docker-compose.tls-mounted.yml` 把目录挂到 `/etc/ecomflow/tls`（`fullchain.pem` 与 `privkey.pem`）。挂载成功仍然要等平台信任库校验，见 `deploy/FOUNDATION.md`。
4. `docker-compose.tls.yml` 和 `frontend/nginx.tls.conf` 只服务开发自签证书（`dev.crt` / `dev.key`）。自签 HTTPS 返回 200 不是正式证书验收。
5. 前端、API、PostgreSQL、Redis、MinIO 不直接暴露公网端口。

## 生成生产环境文件

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\prepare_production_env.py
```

脚本会从 `.env.production.example` 创建 `.env.production`，自动生成
OAuth Fernet、指标和 Grafana 密钥，并列出仍需人工提供的域名、云存储、
视频服务和电商网关字段。不会覆盖已有文件，确需重建时显式使用 `--force`。

## 启动前校验

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py --check-only
```

预检必须全部通过后才可启动：

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\deploy_production.py
```

部署脚本会先执行生产预检和 Compose 配置校验，再启动完整栈，并以
`APP_PUBLIC_URL/` 与 `/api/ready` 均返回 200 作为启动成功条件。

## 上线验收

1. `https://${APP_DOMAIN}/` 返回 200，证书链有效。
2. `https://${APP_DOMAIN}/api/ready` 的数据库、Redis、对象存储均为 true。
3. 使用真实 SKU 完成图片链路和本地视觉 QA。
4. 使用视频服务 URL/Key 放行一条真实视频，确认服务器成片、进度、导出和重试。
5. 触发一次外部告警测试，确认 Webhook 收到通知。
6. 重启 API、Worker、Jaeger，确认会话、任务和追踪数据仍存在。
7. 执行备份并在隔离数据库恢复；媒体 SHA-256 清单必须一致。

恢复数据库后必须立即执行以下会话吊销语句，再启动 API/Worker。备份会包含
`auth_sessions` 表，若不吊销，灾备恢复可能让备份时刻的有效浏览器会话重新生效：

```sql
UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL;
```

## 账号凭据维护

首次初始化管理员后，可在工作台“账号与会话”弹窗中自助修改密码。修改成功后，
当前浏览器会获得新的会话，该账号在其他设备上的旧会话立即失效。

仅在管理员遗失密码、无法进入工作台时使用本机应急脚本：

```powershell
.\backend\.venv\Scripts\python.exe .\backend\scripts\reset_admin_password.py
```

脚本要求新密码至少 8 位，并会吊销该管理员已有的全部会话。

登录防暴力尝试默认限制为同一邮箱/IP 在 15 分钟内失败 5 次。生产入口必须保持
Caddy 为唯一反向代理，让 `X-Forwarded-For` 最后一跳携带真实客户端 IP；
`LOGIN_RATE_LIMIT_ATTEMPTS` 和 `LOGIN_RATE_LIMIT_WINDOW_SECONDS` 可调整阈值。

## 不可直接上线的情况

- `APP_ENV` 不是 `production`。
- 仍使用 `minioadmin` 或空密钥。
- 视频 Serverless 未配置或健康检查失败。
- CORS 仍包含开发地址。
- 证书域名与 `APP_DOMAIN` 不一致，或仍走开发自签证书。
- 告警 Webhook 已填写。填写只表示目标已配置，不是消息已送达。
- 通知渠道仍是待确认。Feishu 只是候选，未接通。
- 密钥还没有外部托管；文件挂载钩子不等于 KMS 已接入。
- 监控仍只在本地卷上保留。本地 30 天或更长的本地窗口都不是长期存储完成。

隔离演练命令和未完成项写在 [deploy/FOUNDATION.md](./deploy/FOUNDATION.md)。演练通过不能当成生产加固或通知可达。
