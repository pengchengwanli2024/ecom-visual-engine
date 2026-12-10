#!/bin/bash
# Inkling Hub backup: SQLite online backup -> gzip, keep 14 days.
set -euo pipefail
umask 077
HUB_ROOT="${HUB_ROOT:-/opt/inkling-hub}"
HUB_DATA_DIR="${HUB_DATA_DIR:-$HUB_ROOT/data}"
PYTHON_BIN="${PYTHON_BIN:-$HUB_ROOT/venv/bin/python}"
if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BIN="$(command -v python3)"
fi
DEST="${BACKUP_DEST:-/var/backups/inkling-hub}"
mkdir -p "$DEST"
chmod 700 "$DEST"
STAMP=$(date +%Y%m%d-%H%M%S)
"$PYTHON_BIN" - "$STAMP" "$DEST" "$HUB_DATA_DIR/hub.sqlite3" <<'PY'
import gzip, os, shutil, sqlite3, sys, tempfile
stamp, dest, db_path = sys.argv[1], sys.argv[2], sys.argv[3]
src = sqlite3.connect(db_path, timeout=30)
fd, tmp = tempfile.mkstemp(prefix=f"hub-{stamp}-", suffix=".sqlite3", dir=dest)
os.close(fd)
try:
    dst = sqlite3.connect(tmp)
    try:
        src.backup(dst)
    finally:
        dst.close()
    src.close()
    out = os.path.join(dest, f"hub-{stamp}.sqlite3.gz")
    with open(tmp, "rb") as f, gzip.open(out, "wb") as g:
        shutil.copyfileobj(f, g)
    os.chmod(out, 0o600)
    print(out, os.path.getsize(out))
finally:
    if os.path.exists(tmp):
        os.remove(tmp)
PY
find "$DEST" -name 'hub-*.sqlite3.gz' -mtime +14 -delete
