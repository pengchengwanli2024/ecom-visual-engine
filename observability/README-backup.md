# 备份与恢复（原生部署）

## 组成

| 文件 | 作用 |
|---|---|
| `backend/scripts/backup.sh` | 备份脚本：PG 逻辑备份 + 媒体 + 对象存储 + 配置，含校验与轮转 |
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
  env.backup         .env（权限 600）
  MANIFEST.txt       清单与恢复提示
`@

默认保留 7 份（`KEEP` 环境变量可改），自动删除更旧的。

## 恢复演练（已实测）

`@bash
BK=$(ls -1dt /var/backups/ecomflow/*/ | head -1)
sudo -u postgres createdb ecom_visual_restore
sudo -u postgres pg_restore -d ecom_visual_restore "$BK/ecom_visual.dump"
sudo -u postgres psql -d ecom_visual_restore -c \
  "select (select count(*) from sku_projects) skus, (select count(*) from render_tasks) tasks"
`@

2026-12-01 实测：还原出 6 SKU / 50 任务 / 11 发布记录，抽样数据正确，媒体包可读。

**恢复到生产前务必停 ecom-api / ecom-worker**，否则会出现半写入状态。
