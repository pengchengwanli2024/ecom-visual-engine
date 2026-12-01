"""Retention and isolated recovery rehearsal.

Local Prometheus/Jaeger volumes and the on-host backup rotation are not
long-term storage. This module restores stand-in evidence, snapshots, ledgers,
and trace samples. It does not create a second database or a second task ledger.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

PROFILE_PATH = Path(__file__).resolve().parents[1] / "retention-profile.json"
CLASSES = ("evidence", "snapshots", "ledgers", "monitoring_traces")

# A local volume window, including the historical 30-day default, is not completion.
LOCAL_VOLUME_IS_LONG_TERM_COMPLETE = False


def load_profile() -> dict:
    return json.loads(PROFILE_PATH.read_text(encoding="utf-8"))


def retention_gate(
    *,
    backend: str,
    offbox_uri: str,
    receipt: dict | None,
) -> bool:
    """Future off-box condition. Drill receipts and file URIs do not pass."""
    if LOCAL_VOLUME_IS_LONG_TERM_COMPLETE:
        raise RuntimeError("local volume retention must not count as long-term storage")
    if (backend or "").strip().lower() != "off-box":
        return False
    uri = (offbox_uri or "").strip()
    if not uri or uri.startswith("file:"):
        return False
    if not receipt or receipt.get("drill") is True:
        return False
    return (
        receipt.get("backend") == "off-box"
        and receipt.get("restore_verified") is True
        and receipt.get("uri") == uri
    )


def assess_configured_retention(
    *,
    backend: str | None,
    offbox_uri: str | None,
    prometheus_retention: str | None,
    jaeger_ttl: str | None,
    backup_keep: int | None,
) -> dict:
    """Deployment view. This build has no off-box client, so completion stays false."""
    profile = load_profile()
    normalized = (backend or profile["defaults"]["backend"]).strip().lower()
    return {
        "backend": normalized or "local-volume",
        "offbox_uri_declared": bool((offbox_uri or "").strip()),
        "offbox_client_implemented": False,
        "long_term_complete": False,
        "local_volume_30d_is_long_term_complete": False,
        "local_volume_is_long_term_complete": LOCAL_VOLUME_IS_LONG_TERM_COMPLETE,
        "prometheus_retention": prometheus_retention or profile["defaults"]["prometheus_retention"],
        "jaeger_trace_ttl": jaeger_ttl or profile["defaults"]["jaeger_trace_ttl"],
        "backup_keep": backup_keep if backup_keep is not None else profile["defaults"]["backup_keep"],
        "classes": profile["classes"],
        "missing": list(profile["missing"]),
        "reason": "本地卷保留（含默认 30 天，以及更长的本地窗口）不是长期存储完成。本构建没有异地对象存储客户端。",
    }


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    digest.update(path.read_bytes())
    return digest.hexdigest()


def write_stand_in_tree(source: Path) -> dict[str, str]:
    """Create rehearsal files. These are not production evidence or a second ledger."""
    files = {
        "evidence/qa-note.txt": "drill evidence stand-in\n",
        "snapshots/commerce-snapshot.json": json.dumps(
            {"drill": True, "kind": "snapshot", "rows": 0}, ensure_ascii=False
        ),
        "ledgers/idempotency-ledger.json": json.dumps(
            {
                "drill": True,
                "kind": "ledger",
                "note": "rehearsal copy only; render_tasks remains the task ledger",
            },
            ensure_ascii=False,
        ),
        "monitoring_traces/trace-sample.json": json.dumps(
            {"drill": True, "kind": "trace", "trace_id": "drill-trace"},
            ensure_ascii=False,
        ),
    }
    hashes: dict[str, str] = {}
    for relative, body in files.items():
        path = source / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body, encoding="utf-8")
        hashes[relative] = _sha256(path)
    return hashes


def run_backup_script_drill(source: Path, dest: Path) -> dict:
    """Call the existing backup.sh in DRILL=1 mode. No database and no secrets."""
    script = Path(__file__).resolve().parents[2] / "backend" / "scripts" / "backup.sh"
    env = os.environ.copy()
    env.update(
        {
            "DRILL": "1",
            "DRILL_SOURCE": str(source),
            "DEST": str(dest),
            "KEEP": "2",
        }
    )
    result = subprocess.run(
        ["bash", str(script)],
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )
    if result.returncode != 0:
        raise RuntimeError(f"backup drill failed with status {result.returncode}")
    archives = sorted(path for path in dest.iterdir() if path.is_dir() and path.name[:2].isdigit())
    restores = sorted(path for path in dest.iterdir() if path.name.startswith("restore-"))
    if not archives or not restores:
        raise RuntimeError("backup drill did not produce an archive and a restore directory")
    manifest = (archives[-1] / "MANIFEST.txt").read_text(encoding="utf-8")
    if "long_term_complete=false" not in manifest:
        raise RuntimeError("backup drill manifest must keep long_term_complete false")
    return {
        "archive": str(archives[-1]),
        "restore": str(restores[-1]),
        "stdout_has_secret_markers": "BEGIN PRIVATE KEY" in result.stdout,
        "long_term_complete": False,
        "isolated": True,
    }


def restore_drill(workspace: Path) -> dict:
    """Rehearse backup.sh against stand-in evidence, snapshots, ledgers, and traces."""
    source = workspace / "source"
    dest = workspace / "backups"
    if source.exists():
        shutil.rmtree(source)
    if dest.exists():
        shutil.rmtree(dest)
    expected = write_stand_in_tree(source)
    script_result = run_backup_script_drill(source, dest)
    restored_root = Path(script_result["restore"])
    actual = {
        relative: _sha256(restored_root / relative) for relative in expected
    }
    databases = list(workspace.rglob("*.db")) + list(workspace.rglob("*.sqlite")) + list(
        workspace.rglob("*.sqlite3")
    )
    return {
        "checksums_match": actual == expected,
        "classes": list(CLASSES),
        "isolated": True,
        "long_term_complete": False,
        "local_volume_30d_is_long_term_complete": False,
        "second_database_created": bool(databases),
        "verified": "isolated restore rehearsal of stand-in evidence, snapshot, ledger, and trace files",
        "not_verified": [
            "off-box object storage",
            "retention windows enforced outside the local volume",
            "restore of a production database or real monitoring store",
        ],
        "script": script_result,
    }
