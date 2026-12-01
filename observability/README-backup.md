# 备份与恢复（原生部署）

## 组成

| 文件 | 作用 |
|---|---|
| `backend/scripts/backup.sh` | 备份脚本：PG + 媒体 + 对象存储，含校验、原子完成标记与轮转 |
| `observability/ecomflow-backup.service` | oneshot 服务 |
| `observability/ecomflow-backup.timer` | 每天 03:30（带 5 分钟随机延迟，Persistent） |

## 安装

`@bash
install -m755 backend/scripts/backup.sh /opt/ecomflow/backend/scripts/backup.sh
cp observability/ecomflow-backup.{service,timer} /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now ecomflow-backup.timer
systemctl list-timers ecomflow-backup.timer
`@

## 产物

`@
/var/backups/ecomflow/<YYYYmmdd-HHMMSS>/
  ecom_visual.dump   PG 自定义格式（pg_restore 可读）
  uploads.tgz        本地媒体（/opt/ecomflow/backend/data/uploads）
  seaweed.tgz        对象存储数据（/var/lib/seaweed）
  config.keys        环境变量键名清单（不含密钥值）
  MANIFEST.txt       清单与恢复提示
`@

默认保留 7 份（`KEEP` 环境变量可改），自动删除更旧的。
备份先写入 `.incomplete` 目录，PostgreSQL dump 与所有 tar 包校验通过后才原子改名。

**密钥不进入备份**。恢复时从正式密钥托管重新注入 `.env`；这样备份泄露不会直接泄露
Ozon、S3、DeepSeek、Metrics 或 OAuth 加密密钥。

## 这不是长期存储完成

本脚本默认把快照留在本机 `/var/backups/ecomflow`，并只保留 `KEEP` 份（默认 7）。
Prometheus 本地卷的 30 天、以及把这个窗口改长，都只覆盖本机磁盘。
异地对象存储、异地保留窗口、以及针对异地副本的恢复手册都还没有。

不触碰生产库的演练：

```bash
DRILL=1 DRILL_SOURCE=/tmp/ecomflow-drill-source DEST=/tmp/ecomflow-drill-backups \
  bash backend/scripts/backup.sh
```

`DRILL=1` 只归档 `DRILL_SOURCE` 里的替身文件并在 `DEST/restore-<stamp>` 做校验恢复。
它不调用 `pg_dump`。看到校验通过，只说明这次隔离演练的校验和一致。
`DRILL=1` 和本机 `pg_dump` 两条路径的 `MANIFEST.txt` 都会写 `long_term_complete=false`。本地备份成功不是长期存储完成。

## 本机 dump 的隔离核对步骤

下面是本机 `pg_restore` 的步骤，不是异地恢复，也不是长期存储完成。

`@bash
BK=$(ls -1dt /var/backups/ecomflow/*/ | head -1)
sudo -u postgres createdb ecom_visual_restore
sudo -u postgres pg_restore -d ecom_visual_restore "$BK/ecom_visual.dump"
sudo -u postgres psql -d ecom_visual_restore -c \
  "select (select count(*) from sku_projects) skus, (select count(*) from render_tasks) tasks"
`@

2026-12-01 曾在本机隔离库读回 6 SKU / 50 任务 / 11 发布记录，媒体包当时可读。这只说明那份本机 dump 可以读回，不是异地副本恢复。

**恢复到生产前务必停 ecom-api / ecom-worker**，否则会出现半写入状态。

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
