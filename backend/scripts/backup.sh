#!/usr/bin/env bash
# EcomFlow 本机备份：PG 逻辑备份 + 媒体/对象存储 + 配置
set -euo pipefail

ROOT=${ROOT:-/opt/ecomflow}
DEST=${DEST:-/var/backups/ecomflow}
KEEP=${KEEP:-7}
STAMP=$(date +%Y%m%d-%H%M%S)
WORK="$DEST/$STAMP"

mkdir -p "$WORK"
log() { echo "[backup] $*"; }

# 1) PostgreSQL
log "dumping postgres"
sudo -u postgres pg_dump -Fc ecom_visual > "$WORK/ecom_visual.dump"

# 2) 媒体（本地回退产物）与对象存储数据
if [ -d "$ROOT/backend/data/uploads" ]; then
  log "archiving local media"
  tar czf "$WORK/uploads.tgz" -C "$ROOT/backend/data" uploads
fi
if [ -d /var/lib/seaweed ]; then
  log "archiving object storage"
  tar czf "$WORK/seaweed.tgz" -C /var/lib seaweed
fi

# 3) 配置（含密钥，权限收紧）
log "copying env"
cp "$ROOT/.env" "$WORK/env.backup"
chmod 600 "$WORK/env.backup"

# 4) 清单
{
  echo "stamp=$STAMP"
  echo "host=$(hostname)"
  echo "pg_restore_hint=pg_restore -d ecom_visual ecom_visual.dump"
  ls -lh "$WORK"
} > "$WORK/MANIFEST.txt"

# 5) 校验：dump 可列出内容、tar 可读
log "verifying"
pg_restore --list "$WORK/ecom_visual.dump" > /dev/null
[ -f "$WORK/uploads.tgz" ] && tar tzf "$WORK/uploads.tgz" > /dev/null
[ -f "$WORK/seaweed.tgz" ] && tar tzf "$WORK/seaweed.tgz" > /dev/null

# 6) 轮转
cd "$DEST"
ls -1dt */ | tail -n +$((KEEP + 1)) | while read -r old; do
  log "pruning $old"
  rm -rf -- "$old"
done

log "done: $WORK ($(du -sh "$WORK" | cut -f1))"
echo "$WORK"
