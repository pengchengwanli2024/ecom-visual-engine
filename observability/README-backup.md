# 备份与恢复

## 组成

| 文件 | 作用 |
|---|---|
| `backend/scripts/backup.sh` | 备份 PostgreSQL、上传卷、S3 对象，校验后原子发布并轮转 |
| `backend/scripts/object_backup.py` | 校验对象清单和 SHA-256，在空桶中恢复对象与内容元数据 |
| `observability/ecomflow-backup.service` | oneshot 服务 |
| `observability/ecomflow-backup.timer` | 每天 03:30（带 5 分钟随机延迟，Persistent） |

## 安装

```bash
install -m755 backend/scripts/backup.sh /opt/ecomflow/backend/scripts/backup.sh
cp observability/ecomflow-backup.{service,timer} /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now ecomflow-backup.timer
systemctl list-timers ecomflow-backup.timer
```

Docker Compose 部署用 `BACKUP_MODE=docker`。脚本在运行中的 PostgreSQL 容器读取库名和用户名，在 API 容器导出 `/app/data/uploads` 和已配置的 S3 桶。默认读取 `.env.production`。如使用不同的 Compose 文件或项目名，传入相同的 `COMPOSE_FILES` 和 `COMPOSE_PROJECT_NAME`。正式备份用 `BACKUP_S3=required`，让对象存储故障导致整次备份失败。原生环境从 `BACKUP_PYTHON` 指定的应用 Python 环境调用 S3 工具，默认是 `backend/.venv/bin/python`。

需要数据库与媒体一致的恢复点时，先停止写入入口、Worker 和媒体清理，保留 API 容器供备份命令读取。脚本按数据库、上传卷、对象桶的顺序读取，分别形成快照。

## 产物

```text
/var/backups/ecomflow/<YYYYmmdd-HHMMSS>/
  ecom_visual.dump   PG 自定义格式（pg_restore 可读）
  uploads.tgz        文件系统媒体（原生目录或 Compose 媒体卷）
  objects.tgz        S3 当前对象字节、键、元数据及逐对象 SHA-256
  seaweed.tgz        旧原生配置的 SeaweedFS 原始目录备份（如适用）
  config.keys        环境变量键名清单（不含密钥值）
  MANIFEST.txt       本次备份的清单和恢复后准备命令
  SHA256SUMS         各备份文件的 SHA-256
```

默认保留 7 份（`KEEP` 环境变量可改），自动删除更旧的。
备份先写入 `.incomplete` 目录，PostgreSQL dump 与所有 tar 包校验通过后才原子改名。

配置文件只保存键名。恢复时从密钥托管重新注入环境变量，沿用数据库内已保存的对象 URL 基址。备份包含业务数据，应按正式业务数据的权限保存。

## 在独立 Compose 项目恢复

以下使用本地 Compose 配置和 `docker-compose.restore.yml` 验证恢复。`BACKUP_DIR` 指向已经完成的快照目录。独立项目应拥有空数据库、空上传卷和空对象桶。恢复期间保持 API 和 Worker 停止。恢复配置将 API、Worker、数据库和对象存储放在内部网络，前端通过本机回环端口提供预览。API 和 Worker 均暂停 HTTP 写入，仍可演练只读工作流和内部队列恢复。

```bash
export ENV_FILE=.env.example ECOMFLOW_LOCAL_PORT=5191
restore_compose() {
  docker compose --env-file "$ENV_FILE" -p ecomflow-restore-check \
    -f docker-compose.yml -f docker-compose.local.yml -f docker-compose.restore.yml "$@"
}
(cd "$BACKUP_DIR" && shasum -a 256 -c SHA256SUMS)
restore_compose up --wait postgres redis minio
restore_compose run --rm -T --no-deps minio-init
restore_compose build api migrate
test "$(restore_compose exec -T postgres psql -U postgres -d ecom_visual -Atqc \
  "SELECT count(*) FROM pg_tables WHERE schemaname = 'public';")" = 0
restore_compose run --rm -T --no-deps api sh -ec 'test -z "$(ls -A /app/data/uploads)"'
restore_compose run --rm -T --no-deps api sh -ec '
  archive=$(mktemp)
  cat > "$archive"
  exec python scripts/object_backup.py restore "$archive" --bucket ecom-assets
' < "$BACKUP_DIR/objects.tgz"
restore_compose run --rm -T --no-deps api sh -ec '
  test -z "$(ls -A /app/data/uploads)"
  archive=$(mktemp)
  cat > "$archive"
  exec python -m tarfile --filter data -e "$archive" /app/data
' < "$BACKUP_DIR/uploads.tgz"
restore_compose exec -T postgres pg_restore --exit-on-error --single-transaction \
  --no-owner --no-privileges -U postgres -d ecom_visual < "$BACKUP_DIR/ecom_visual.dump"
restore_compose run --rm -T --no-deps migrate
restore_compose run --rm -T --no-deps api python -m scripts.prepare_restored_database
restore_compose up --build --wait frontend arq_worker
curl -fsS http://127.0.0.1:5191/api/ready
```

先核对数据库和上传卷为空，再开始恢复对象。对象恢复会核对目标桶为空，并在写入前校验逐对象摘要。通过标准输入交给临时容器，宿主机备份文件可保留原有访问权限。数据库准备命令在同一事务中吊销旧会话，暂停包含未完成 HTTP 写入的旧运行，并保留原发送台账。原生部署可用 `object_backup.py verify` 核对对象归档，再用 `restore --env-file` 指向已配置的恢复环境。原生恢复同样先迁移并执行数据库准备命令，再以 `WORKFLOW_HTTP_WRITES_ENABLED=false` 启动 API 和 Worker。

正式切换复核期间，API 和 Worker 使用 `WORKFLOW_HTTP_WRITES_ENABLED=false` 与 `LISTING_WRITES_ENABLED=false`，`LISTING_WRITE_AUTHORIZATION_VERSION` 可留空。保留原店铺的授权范围和 Seller 只读凭据。恢复准备会把已派发和带授权的已批准申请转为待核对，并保留冻结内容、原批准人、已记录的提交次数及导入任务号。

同一次准备保留快照中的未结算渲染回执，报告 `render_holds`。有原回执的任务暂停自动取消和重派。未提交的规划与可恢复的内部队列仍按原状态处理。原服务已确认结束时，可以在队列抽屉核对后手动重跑。[恢复后的渲染回执](../DEPLOYMENT_RUNBOOK.md#恢复后的渲染回执)

准备命令还会标记备份中的运营日报，输出 `digest_holds`。日报及其送达、拒绝或待核实记录可继续查阅。复核期间 API 和 Worker 均使用 `INTEL_DIGEST_DELIVERY_ENABLED=false`。切换完成并关闭旧环境的投递后，在新环境恢复该设置。新生成的日报可按当前授权推送，备份中恢复出来的日报仍保持停发。

逐条核对备份时间之后可能已经提交的工作流请求、上架申请和各自的接收端回执。旧断点的续跑许可在恢复时暂停。由独立管理员核对原请求和备份后同一业务动作，并仅对仍未完成的操作安排补发。Ozon 只读回读需匹配原卖家和货号。查询无商品且缺少原导入失败回执时，申请继续待核对。上架写入用新的店铺授权版本恢复，切回 `LISTING_WRITES_ENABLED=true`。切换验证包含重新登录、刷新上架台账、下载 SKU 导出包、对比媒体 SHA-256，以及重启后复查。

2026-12-08 隔离实测恢复 1 个 SKU、10 个渲染任务、2 条素材记录、1 条未知上架台账和 3 条操作记录。两份 S3 对象与一份卷内精修图通过应用导出后逐一核对字节。旧会话在恢复端失效，重新登录后可查数据。

重启恢复端的 API、Redis 和 Worker 后，再核对已提交渲染与仅保存的规划。演练中的已提交任务重新进入 Redis，未提交的规划保留原状，媒体与未知上架台账仍可读取。

2026-12-09 用候选 `635d58137ee7` 复测合成图和视频审批。恢复 7 个 S3 对象及一份卷内精修图。重启后，5 份同口径导出包的清单与 11 个媒体条目的摘要均与源端一致。旧会话失效，跨工作区访问仍被拦截。合成图重新通过审校后，之前退回过的首帧审批仍无效。损坏的对象包和对非空桶的重复恢复均被拒绝。

2026-12-09 使用隔离配置备份和恢复 PostgreSQL 16、MinIO 对象和上传卷。恢复端拒绝旧会话并接受重新登录。Redis 为空时，ARQ 找回快照中的运行并完成两个节点，来源端的运行状态仍为 `RUNNING`。恢复端的 API 和 Worker 均无法经容器地址或宿主机入口连接来源端。经本机前端回读的归档图片与来源端 SHA-256 一致，上传卷文件通过字节核对。

同日追加已派发和未派发的 HTTP 写入恢复测试。恢复端保留已派发请求的原始编号，暂停两条旧运行，测试接收端收到零次写入。来自同一快照的 GET 工作流能继续完成，私有对象回读摘要相符。重复执行数据库准备命令未产生额外变更。[验收记录](../docs/ACCEPTANCE_PLAN.md)

## 备份失败的可见性（告警）

备份最危险的失败是**静默失败**：脚本报错、定时任务没跑、或权限问题导致恢复不可行，而没人知道。

因此备份成功后会把指标写进 node_exporter 的 textfile collector：

```
/var/lib/node_exporter/textfile/ecomflow_backup.prom
  ecomflow_backup_last_success_timestamp_seconds   # 上次成功时间（epoch）
  ecomflow_backup_duration_seconds                 # 本次耗时
  ecomflow_backup_size_bytes                       # 快照体积
```

需要 node_exporter 启用 collector：

```bash
install -d -o root -g prometheus -m 755 /var/lib/node_exporter/textfile
sed -i 's#^ARGS=".*"#ARGS="--collector.textfile.directory=/var/lib/node_exporter/textfile"#' \
  /etc/default/prometheus-node-exporter
systemctl restart prometheus-node-exporter
```

对应告警（`ecomflow-backup` 组）：

| 告警 | 表达式 | 含义 |
|---|---|---|
| `EcomFlowBackupStale` | `time() - last_success > 93600` | 超过 26 小时未成功（critical） |
| `EcomFlowBackupMissing` | `absent(...)` | 指标缺失：collector 未启用或从未成功（warning） |
