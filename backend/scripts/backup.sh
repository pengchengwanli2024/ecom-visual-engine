#!/usr/bin/env bash
# EcomFlow 本机备份：PG 逻辑备份 + 媒体/对象存储 + 配置
# DRILL=1 只演练 DRILL_SOURCE 的归档和校验恢复，不调用 pg_dump，也不读取密钥。
# 演练成功不等于长期存储完成；本地卷默认保留窗口（含 30 天）同样不是。
set -euo pipefail
umask 077

ROOT=${ROOT:-/opt/ecomflow}
DEST=${DEST:-/var/backups/ecomflow}
KEEP=${KEEP:-7}
STAMP=$(date +%Y%m%d-%H%M%S)
WORK="$DEST/$STAMP.incomplete"
FINAL="$DEST/$STAMP"

log() { echo "[backup] $*"; }

run_isolated_drill() {
  if [ -z "${DRILL_SOURCE:-}" ] || [ ! -d "$DRILL_SOURCE" ]; then
    echo "[backup] DRILL=1 requires an existing DRILL_SOURCE directory" >&2
    exit 2
  fi
  if find "$DRILL_SOURCE" -type l | grep -q .; then
    echo "[backup] DRILL_SOURCE contains symlinks; refusing" >&2
    exit 3
  fi
  if find "$DRILL_SOURCE" -type f \( -name '*.env' -o -name '*.key' -o -name 'privkey.pem' -o -name 'id_rsa' \) | grep -q .; then
    echo "[backup] DRILL_SOURCE contains secret-like filenames; refusing" >&2
    exit 3
  fi
  mkdir -p "$WORK/payload"
  cp -a "$DRILL_SOURCE"/. "$WORK/payload"/
  (
    cd "$WORK/payload"
    find . -type f | sort | while IFS= read -r file; do
      sha256sum "$file"
    done
  ) > "$WORK/SHA256SUMS"
  {
    echo "stamp=$STAMP"
    echo "drill=1"
    echo "long_term_complete=false"
    echo "local_volume_retention_is_not_long_term_storage=true"
    echo "note=isolated rehearsal only; off-box object storage is not configured"
  } > "$WORK/MANIFEST.txt"
  rm -rf "$FINAL"
  mv "$WORK" "$FINAL"
  restore="$DEST/restore-$STAMP"
  rm -rf "$restore"
  mkdir -p "$restore"
  cp -a "$FINAL/payload"/. "$restore"/
  (
    cd "$restore"
    sha256sum -c "$FINAL/SHA256SUMS"
  )
  log "drill restore matched checksums: $restore"
  log "long_term_complete=false"
  echo "$FINAL"
}

if [ "${DRILL:-0}" = "1" ]; then
  run_isolated_drill
  exit 0
fi

mkdir -p "$WORK"
# 目录也要让 postgres 组可进入，否则 pg_restore 读不到里面的 dump。
if id -u postgres >/dev/null 2>&1; then
  chgrp postgres "$DEST" 2>/dev/null || true
  chmod 750 "$DEST" 2>/dev/null || true
fi
trap 'rm -rf -- "$WORK"' ERR

# 1) PostgreSQL
log "dumping postgres"
sudo -u postgres pg_dump -Fc ecom_visual > "$WORK/ecom_visual.dump"
# umask 077 会让 dump 只对 root 可读，导致 pg_restore 以 postgres 身份跑时读不到。
# 只把 dump 放宽到 640 并交给 postgres 组，其余文件维持 600。
if id -u postgres >/dev/null 2>&1; then
  chown root:postgres "$WORK/ecom_visual.dump"
  chmod 640 "$WORK/ecom_visual.dump"
fi

# 2) 媒体（本地回退产物）与对象存储数据
if [ -d "$ROOT/backend/data/uploads" ]; then
  log "archiving local media"
  tar czf "$WORK/uploads.tgz" -C "$ROOT/backend/data" uploads
fi
if [ -d /var/lib/seaweed ]; then
  log "archiving object storage"
  tar czf "$WORK/seaweed.tgz" -C /var/lib seaweed
fi

# 3) 配置只记录键名，不复制明文密钥；恢复时由密钥托管重新注入
log "recording configuration keys"
sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' "$ROOT/.env" \
  | sort -u > "$WORK/config.keys"

# 4) 清单。本地 pg_dump 成功也不是长期存储完成。
{
  echo "stamp=$STAMP"
  echo "host=$(hostname)"
  echo "long_term_complete=false"
  echo "local_volume_retention_is_not_long_term_storage=true"
  echo "note=local pg_dump only; off-box object storage is not configured"
  echo "pg_restore_hint=pg_restore -d ecom_visual ecom_visual.dump"
  echo "post_restore_sessions=UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL;"
  ls -lh "$WORK"
} > "$WORK/MANIFEST.txt"

# 5) 校验：dump 可列出内容、tar 可读
log "verifying"
pg_restore --list "$WORK/ecom_visual.dump" > /dev/null
[ -f "$WORK/uploads.tgz" ] && tar tzf "$WORK/uploads.tgz" > /dev/null
[ -f "$WORK/seaweed.tgz" ] && tar tzf "$WORK/seaweed.tgz" > /dev/null
if id -u postgres >/dev/null 2>&1; then
  chgrp postgres "$WORK" 2>/dev/null || true
fi
chmod 750 "$WORK" 2>/dev/null || true
mv "$WORK" "$FINAL"
trap - ERR

# 6) 轮转
mapfile -t OLD < <(
  find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20??????-??????' \
    -printf '%T@ %p\n' | sort -nr | tail -n +$((KEEP + 1)) | cut -d' ' -f2-
)
for old in "${OLD[@]}"; do
  [[ "$old" == "$DEST"/20??????-?????? ]] || continue
  log "pruning $old"
  rm -rf -- "$old"
done


# 7) 上报指标：备份成功时间 / 耗时 / 体积（node_exporter textfile collector）
#    告警规则靠这个发现「备份静默失败」，不要依赖人工查看日志。
TEXTFILE_DIR=${TEXTFILE_DIR:-/var/lib/node_exporter/textfile}
if [ -d "$TEXTFILE_DIR" ] && [ -w "$TEXTFILE_DIR" ]; then
  TMP="$TEXTFILE_DIR/ecomflow_backup.prom.tmp"
  {
    echo "# TYPE ecomflow_backup_last_success_timestamp_seconds gauge"
    echo "ecomflow_backup_last_success_timestamp_seconds $(date +%s)"
    echo "# TYPE ecomflow_backup_duration_seconds gauge"
    echo "ecomflow_backup_duration_seconds $SECONDS"
    echo "# TYPE ecomflow_backup_size_bytes gauge"
    echo "ecomflow_backup_size_bytes $(du -sb "$FINAL" | cut -f1)"
  } > "$TMP"
  chmod 644 "$TMP"
  mv "$TMP" "$TEXTFILE_DIR/ecomflow_backup.prom"
  log "metrics written to $TEXTFILE_DIR/ecomflow_backup.prom"
fi
log "done: $FINAL ($(du -sh "$FINAL" | cut -f1))"
echo "$FINAL"
