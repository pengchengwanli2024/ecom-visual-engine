#!/usr/bin/env bash
# EcomFlow backup of PostgreSQL, filesystem uploads, and the configured S3 bucket.
set -euo pipefail
umask 077

ROOT=${ROOT:-/opt/ecomflow}
DEST=${DEST:-/var/backups/ecomflow}
KEEP=${KEEP:-7}
BACKUP_MODE=${BACKUP_MODE:-auto}
BACKUP_S3=${BACKUP_S3:-auto}
BACKUP_PYTHON=${BACKUP_PYTHON:-"$ROOT/backend/.venv/bin/python"}
if [ -z "${ENV_FILE:-}" ]; then
  if [ -f "$ROOT/.env.production" ]; then
    ENV_FILE="$ROOT/.env.production"
  else
    ENV_FILE="$ROOT/.env"
  fi
fi

log() { printf '[backup] %s\n' "$*" >&2; }
fail() { log "$*"; exit 1; }

case "$KEEP" in
  ''|*[!0-9]*|0*) fail "KEEP must be a positive integer" ;;
esac
case "$BACKUP_S3" in
  auto|required|skip) ;;
  *) fail "BACKUP_S3 must be auto, required, or skip" ;;
esac
case "$BACKUP_MODE" in
  docker) ;;
  native) ;;
  auto)
    if id -u postgres >/dev/null 2>&1 && command -v pg_dump >/dev/null 2>&1; then
      BACKUP_MODE=native
    else
      BACKUP_MODE=docker
    fi
    ;;
  *) fail "BACKUP_MODE must be auto, native, or docker" ;;
esac

if [ -n "${COMPOSE_FILES:-}" ]; then
  read -r -a compose_files <<< "$COMPOSE_FILES"
else
  compose_files=(-f "$ROOT/docker-compose.yml" -f "$ROOT/docker-compose.production.yml")
fi

compose() { docker compose --env-file "$ENV_FILE" "${compose_files[@]}" "$@"; }

STAMP=$(date +%Y%m%d-%H%M%S)
WORK="$DEST/$STAMP.incomplete"
FINAL="$DEST/$STAMP"
mkdir -p "$DEST"
[ ! -e "$FINAL" ] || fail "backup already exists for $STAMP"
mkdir "$WORK"
cleanup() { if [ -d "$WORK" ]; then rm -rf -- "$WORK"; fi; }
trap cleanup EXIT
[ ! -e "$FINAL" ] || fail "backup already exists for $STAMP"

if id -u postgres >/dev/null 2>&1; then
  chgrp postgres "$DEST" 2>/dev/null || true
  chmod 750 "$DEST" 2>/dev/null || true
fi

files=(ecom_visual.dump)
log "dumping postgres ($BACKUP_MODE)"
if [ "$BACKUP_MODE" = docker ]; then
  compose exec -T postgres sh -ec 'exec pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' \
    > "$WORK/ecom_visual.dump"
  compose exec -T postgres pg_restore --list < "$WORK/ecom_visual.dump" > /dev/null
  PG_DB=$(compose exec -T postgres sh -ec 'printf "%s" "$POSTGRES_DB"')
  log "archiving the Compose media volume"
  compose exec -T api tar -C /app/data -czf - uploads > "$WORK/uploads.tgz"
  tar tzf "$WORK/uploads.tgz" > /dev/null
  files+=(uploads.tgz)
else
  PG_DB=$(
    if [ -f "$ENV_FILE" ]; then
      awk -F= '$1 == "POSTGRES_DB" { sub(/^[^=]*=/, ""); sub(/\r$/, ""); print; exit }' "$ENV_FILE"
    fi
  )
  PG_DB=${PG_DB:-ecom_visual}
  sudo -u postgres pg_dump -Fc "$PG_DB" > "$WORK/ecom_visual.dump"
  pg_restore --list "$WORK/ecom_visual.dump" > /dev/null
  chown root:postgres "$WORK/ecom_visual.dump"
  chmod 640 "$WORK/ecom_visual.dump"
  if [ -d "$ROOT/backend/data/uploads" ]; then
    log "archiving native uploads"
    tar -C "$ROOT/backend/data" -czf "$WORK/uploads.tgz" uploads
    tar tzf "$WORK/uploads.tgz" > /dev/null
    files+=(uploads.tgz)
  fi
fi

if [ "$BACKUP_S3" != skip ]; then
  object_options=()
  if [ "$BACKUP_S3" = auto ]; then
    object_options+=(--if-configured)
  fi
  log "archiving objects via S3"
  if [ "$BACKUP_MODE" = docker ]; then
    # Run the current checkout's helper with the API container's installed SDK and S3 environment.
    compose exec -T api python - snapshot ${object_options[@]+"${object_options[@]}"} \
      < "$ROOT/backend/scripts/object_backup.py" > "$WORK/objects.tgz"
  else
    [ -x "$BACKUP_PYTHON" ] || fail "backup Python unavailable at $BACKUP_PYTHON"
    "$BACKUP_PYTHON" "$ROOT/backend/scripts/object_backup.py" snapshot --env-file "$ENV_FILE" \
      ${object_options[@]+"${object_options[@]}"} > "$WORK/objects.tgz"
  fi
  if [ -s "$WORK/objects.tgz" ]; then
    tar tzf "$WORK/objects.tgz" > /dev/null
    files+=(objects.tgz)
  else
    rm "$WORK/objects.tgz"
  fi
fi

if [ "$BACKUP_MODE" = native ] && [ ! -f "$WORK/objects.tgz" ] && [ -d /var/lib/seaweed ]; then
  log "archiving the legacy SeaweedFS data directory"
  tar -C /var/lib -czf "$WORK/seaweed.tgz" seaweed
  tar tzf "$WORK/seaweed.tgz" > /dev/null
  files+=(seaweed.tgz)
fi

if [ -f "$ENV_FILE" ]; then
  sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' "$ENV_FILE" | sort -u > "$WORK/config.keys"
  files+=(config.keys)
fi

{
  printf 'stamp=%s\nmode=%s\npostgres_database=%s\n' "$STAMP" "$BACKUP_MODE" "$PG_DB"
  printf 'file=%s\n' "${files[@]}"
  printf 'post_restore=python -m scripts.prepare_restored_database\n'
} > "$WORK/MANIFEST.txt"
files+=(MANIFEST.txt)

if command -v sha256sum >/dev/null 2>&1; then
  checksum=(sha256sum)
else
  checksum=(shasum -a 256)
fi
(
  cd "$WORK"
  "${checksum[@]}" "${files[@]}" > SHA256SUMS
  "${checksum[@]}" -c SHA256SUMS > /dev/null
)
if id -u postgres >/dev/null 2>&1; then
  chgrp postgres "$WORK" 2>/dev/null || true
fi
chmod 750 "$WORK"
mv "$WORK" "$FINAL"

shopt -s nullglob
snapshots=()
for candidate in "$DEST"/20??????-??????; do
  if [ -d "$candidate" ] && [ ! -L "$candidate" ]; then
    snapshots+=("$candidate")
  fi
done
for (( i=0; i < ${#snapshots[@]} - KEEP; i++ )); do
  log "pruning ${snapshots[i]}"
  rm -rf -- "${snapshots[i]}"
done

TEXTFILE_DIR=${TEXTFILE_DIR:-/var/lib/node_exporter/textfile}
if [ -d "$TEXTFILE_DIR" ] && [ -w "$TEXTFILE_DIR" ]; then
  metric_size=0
  for file in "${files[@]}" SHA256SUMS; do
    metric_size=$((metric_size + $(wc -c < "$FINAL/$file")))
  done
  metric_tmp=$(mktemp "$TEXTFILE_DIR/.ecomflow_backup.XXXXXX")
  {
    printf '# TYPE ecomflow_backup_last_success_timestamp_seconds gauge\n'
    printf 'ecomflow_backup_last_success_timestamp_seconds %s\n' "$(date +%s)"
    printf '# TYPE ecomflow_backup_duration_seconds gauge\n'
    printf 'ecomflow_backup_duration_seconds %s\n' "$SECONDS"
    printf '# TYPE ecomflow_backup_size_bytes gauge\n'
    printf 'ecomflow_backup_size_bytes %s\n' "$metric_size"
  } > "$metric_tmp"
  chmod 644 "$metric_tmp"
  mv "$metric_tmp" "$TEXTFILE_DIR/ecomflow_backup.prom"
fi

log "completed $FINAL"
printf '%s\n' "$FINAL"
