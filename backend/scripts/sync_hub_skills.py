"""Push the hub's markdown skills into the shared store (idempotent).

Usage (on the server, token read from /opt/ecomflow/.env by the caller):
    AI_BRIDGE_TOKEN=... python scripts/sync_hub_skills.py --skills-dir /opt/inkling-hub/skills
    python scripts/sync_hub_skills.py --dry-run

The hub's skill page still writes markdown files; this keeps the shared store in
step with them without editing the hub's own app.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.ai import core  # noqa: E402


def _post(base: str, token: str, payload: dict) -> dict:
    request = urllib.request.Request(
        f"{base}/api/ai/bridge/skills",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-Bridge-Token": token},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="sync hub markdown skills into the shared store")
    parser.add_argument("--skills-dir", default="/opt/inkling-hub/skills")
    parser.add_argument("--base-url", default=os.environ.get("ECOMFLOW_BASE_URL", "http://127.0.0.1:8000"))
    parser.add_argument("--token", default=os.environ.get("AI_BRIDGE_TOKEN", ""))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    directory = Path(args.skills_dir)
    if not directory.is_dir():
        print(f"skills dir not found: {directory}")
        return 2
    files = sorted(directory.glob("*.md"))
    if not files:
        print("no markdown skills found")
        return 0
    if not args.token and not args.dry_run:
        print("AI_BRIDGE_TOKEN is required")
        return 2

    synced = 0
    for path in files:
        parsed = core.parse_skill_markdown(path.read_text(encoding="utf-8"), path.stem)
        if args.dry_run:
            print(f"would sync {parsed['slug']}: {parsed['name']} "
                  f"({len(parsed['tags'])} triggers, {len(parsed['body'])} chars)")
            continue
        result = _post(args.base_url, args.token, parsed)
        synced += 1
        print(f"synced {result['slug']}: {result['name']}")
    print(f"{'would sync' if args.dry_run else 'synced'} {len(files) if args.dry_run else synced} skills")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
