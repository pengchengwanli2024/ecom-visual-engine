#!/bin/bash
# Inkling Hub backup: SQLite online backup -> gzip, keep 14 days.
set -euo pipefail
DEST=/var/backups/inkling-hub
mkdir -p "$DEST"
STAMP=$(date +%Y%m%d-%H%M%S)
/opt/inkling-hub/venv/bin/python - "$STAMP" "$DEST" <<'PY'
import gzip, os, shutil, sqlite3, sys
stamp, dest = sys.argv[1], sys.argv[2]
src = sqlite3.connect('/opt/inkling-hub/data/hub.sqlite3', timeout=30)
tmp = '/tmp/hub-%s.sqlite3' % stamp
dst = sqlite3.connect(tmp)
src.backup(dst)
dst.close()
src.close()
out = os.path.join(dest, 'hub-%s.sqlite3.gz' % stamp)
with open(tmp, 'rb') as f, gzip.open(out, 'wb') as g:
    shutil.copyfileobj(f, g)
os.remove(tmp)
print(out, os.path.getsize(out))
PY
find "$DEST" -name 'hub-*.sqlite3.gz' -mtime +14 -delete
