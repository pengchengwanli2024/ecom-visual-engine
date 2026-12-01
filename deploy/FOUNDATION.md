# 生产基础演练（KF-2a / KF-2b / KF-2c）

这里记录的是隔离钩子，不是生产加固完成，也不是通知渠道已经可达。

业务预检可以单独通过。`foundation_ready` 在正式证书、外部密钥库、渠道确认和异地存储都落地之前保持失败。`deploy_production.py` 会跟着失败，因此这条分支不能被当成已经可以上线。

## KF-2a 正式证书与密钥托管

开发自签路径：

- `scripts/generate-dev-cert.ps1`
- `docker-compose.tls.yml`
- `frontend/nginx.tls.conf` 里的 `dev.crt` / `dev.key`

这些文件能让本机 HTTPS 返回 200。那不是正式证书验收。

正式路径只接受两种声明：

| `TLS_MODE` | 含义 |
|---|---|
| `mounted` | 使用 `docker-compose.tls-mounted.yml` 和 `deploy/Caddyfile.mounted`，把操作员提供的 `fullchain.pem` / `privkey.pem` 挂进容器 |
| `acme` | `docker-compose.production.yml` 里的 Caddy 可以去申请证书。邮箱和域名配好，不等于证书已经签发 |

分类规则写在 `deploy/foundation/tls_custody.py`。自签、`dev.crt`、带 `EcomFlow-Drill-Stand-In` 的演练替身，都不会变成 `formal_acceptance`。正式验收还要求平台信任库（`openssl verify`）通过。单元测试里注入的信任结果只打开 `hook_would_open`，不会把演练证书标成已验收。

密钥托管写在 `deploy/foundation/secret_custody.py`：

- 密钥只放在挂载文件里。清单和审计记录只有名称、版本和 SHA-256。
- 拒绝 `postgres` / `sqlite` 这类存储目标。
- 浏览器投影只有指纹前缀，没有密钥字节。
- 轮换默认是 dry-run，不落新文件。
- `apply` 只允许带 `DRILL_STAND_IN` 标记的演练目录，避免这个工具改写真实密钥。

外部 KMS 或独立密钥库还没有接入。文件挂载钩子因此不算托管完成。

## KF-2b 通知

渠道确认状态固定为 `pending`（待确认）。Feishu 只是候选，`connected` 为 false。环境变量不能把它改成已接通。

`deploy/foundation/notifications.py` 把两件事分开：

- `channel_configured`：演练传输是否准备好
- `delivered`：这次尝试有没有被演练汇聚

未配置时两者都是 false。已配置但失败时，`delivered` 仍是 false，并且保留 `trace_id` 和 `failure`。演练汇聚成功时 `delivery_state` 是 `drill_captured`，同时 `live_channel_reachable` 是 false。

允许的传输只有 `drill-memory`、`drill-file`、`drill-log`。`deliver_feishu()` 在任何网络调用之前拒绝，异常文本不回显 webhook。`observability/alertmanager.drill.yml` 只指向本机文件 sink。`observability/alert_sink.py` 的记录带 `external_delivery: false`。

## KF-2c 保留与恢复

`deploy/retention-profile.json` 记录四类数据的目标：证据、快照、账本、监控/追踪。账本演练只复制替身文件，不新建第二套数据库，也不另建任务账本。`render_tasks` 仍是任务状态的唯一真实来源。

本地 Prometheus 30 天、Jaeger Badger、以及 `backup.sh` 默认保留 7 份，都不是长期存储完成。把本地窗口改成 90 天或 365 天也同样不是。

`backend/scripts/backup.sh` 在 `DRILL=1` 时不调用 `pg_dump`。它归档 `DRILL_SOURCE`，写出校验和，再恢复到 `DEST/restore-<stamp>` 并执行 `sha256sum -c`。清单里的 `long_term_complete=false` 保持不变。

还缺的部分：

- 异地对象存储客户端
- 本机磁盘之外的保留窗口
- 针对异地副本实际执行过的恢复手册

## 命令

在仓库根目录执行。这些命令不读取生产密钥，不连接真实通知渠道，也不恢复生产库。

```bash
PYTHONPATH=deploy python3 -m foundation.drills all --workdir /tmp/ecomflow-foundation-drill
```

```bash
cd backend
python3 -m pytest -q tests/test_production_foundation.py tests/test_production_readiness.py tests/test_prepare_production_env.py tests/test_deploy_production.py
```

只跑备份脚本的隔离演练时，先放一个不含 `.env`、`.key` 的替身目录：

```bash
DRILL=1 DRILL_SOURCE=/tmp/ecomflow-drill-source DEST=/tmp/ecomflow-drill-backups \
  bash backend/scripts/backup.sh
```

## 预检会失败，直到外部条件补齐

`backend/scripts/production_readiness.py` 在业务配置完整时仍会因为下面几项返回非 0：

1. 没有通过平台信任库的正式证书。自签通过不算。
2. 外部密钥库或 KMS 未接入。演练目录和空的 `/run/ecomflow/secrets` 占位都不算完成。
3. 通知渠道待确认。Feishu 未接通，禁止真实发送。
4. 没有异地长期存储。声明一个 URI 也不会被当成备份已经完成。

报告里的 `business_ready` 和 `foundation_ready` 是分开的。`ready` 要两者都为真。当前这个仓库做不到 `foundation_ready=true`。
