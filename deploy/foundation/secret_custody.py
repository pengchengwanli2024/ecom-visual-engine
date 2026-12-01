"""File-mount secret custody.

Secrets stay in mounted files. Metadata records names, versions, and SHA-256
fingerprints only. Nothing in this module writes a database, and the browser
projection has no secret value. Rotation apply is locked to directories marked
as drill stand-ins so this tool cannot rotate real production secrets.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

_NAME = re.compile(r"^[a-z][a-z0-9_]{1,63}$")
_PRIVATE_MARKER = "-----BEGIN PRIVATE KEY-----"


class CustodyError(Exception):
    """Custody rule violation. Messages must not echo secret values."""


def reject_database_store(store: str) -> None:
    lowered = store.strip().lower()
    if lowered in {"database", "postgres", "postgresql", "sqlite", "mysql"} or lowered.startswith(
        ("postgres://", "postgresql://", "sqlite:", "mysql://")
    ):
        raise CustodyError("secrets must not be stored in the database")


def _checked_name(name: str) -> str:
    if not _NAME.fullmatch(name):
        raise CustodyError("secret name is not a single path-safe identifier")
    return name


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _manifest_path(root: Path) -> Path:
    return root / "manifest.json"


def _audit_path(root: Path) -> Path:
    return root / "audit.jsonl"


def _read_manifest(root: Path) -> dict:
    path = _manifest_path(root)
    if not path.is_file():
        return {"store": "file-mount", "database": False, "entries": []}
    return json.loads(path.read_text(encoding="utf-8"))


def _write_manifest(root: Path, manifest: dict) -> None:
    if manifest.get("database") is not False or manifest.get("store") != "file-mount":
        raise CustodyError("manifest must record file-mount custody only")
    for entry in manifest.get("entries", []):
        if "value" in entry or "secret" in entry or "plaintext" in entry:
            raise CustodyError("manifest must not contain a secret value")
    path = _manifest_path(root)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    path.chmod(0o600)


def _append_audit(root: Path, event: dict) -> None:
    blob = json.dumps(event, ensure_ascii=False)
    if _PRIVATE_MARKER in blob or "BEGIN CERTIFICATE" in blob:
        raise CustodyError("audit event contained key material")
    with _audit_path(root).open("a", encoding="utf-8") as handle:
        handle.write(blob + "\n")
    _audit_path(root).chmod(0o600)


def _fingerprint(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _entry(manifest: dict, name: str) -> dict | None:
    for item in manifest.get("entries", []):
        if item.get("name") == name:
            return item
    return None


def put_secret(root: Path, name: str, value: bytes, *, store: str = "file-mount") -> dict:
    """Create version 1 of a secret file. Refuses any database store."""
    reject_database_store(store)
    if store != "file-mount":
        raise CustodyError("the only implemented custody store is file-mount")
    if not isinstance(value, bytes) or not value:
        raise CustodyError("secret value must be non-empty bytes and is not logged")
    checked = _checked_name(name)
    root.mkdir(parents=True, exist_ok=True)
    (root / "secrets").mkdir(mode=0o700, exist_ok=True)
    (root / "current").mkdir(mode=0o700, exist_ok=True)
    version = 1
    secret_path = root / "secrets" / f"{checked}.v{version}"
    fd = os.open(secret_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(value)
    pointer = root / "current" / checked
    pointer.write_text(f"{version}\n", encoding="utf-8")
    pointer.chmod(0o600)
    manifest = _read_manifest(root)
    manifest["entries"] = [
        item for item in manifest.get("entries", []) if item.get("name") != checked
    ]
    record = {
        "name": checked,
        "version": version,
        "sha256": _fingerprint(value),
        "byte_length": len(value),
        "updated_at": _now(),
        "store": "file-mount",
    }
    manifest["entries"].append(record)
    _write_manifest(root, manifest)
    _append_audit(
        root,
        {
            "action": "put",
            "name": checked,
            "version": version,
            "sha256": record["sha256"],
            "store": "file-mount",
            "database": False,
            "at": record["updated_at"],
        },
    )
    return {
        "name": checked,
        "version": version,
        "sha256": record["sha256"],
        "store": "file-mount",
    }


def browser_projection(root: Path) -> list[dict]:
    """Metadata safe to show outside the custody host. No secret bytes."""
    manifest = _read_manifest(root)
    view = []
    for entry in manifest.get("entries", []):
        digest = str(entry.get("sha256") or "")
        view.append(
            {
                "name": entry.get("name"),
                "mounted": True,
                "version": entry.get("version"),
                "fingerprint_prefix": digest[:12],
                "rotated_at": entry.get("updated_at"),
                "store": "file-mount",
            }
        )
    return view


def rotate(root: Path, name: str, new_value: bytes, *, apply: bool) -> dict:
    """Dry-run by default. Apply writes only inside a drill stand-in root."""
    checked = _checked_name(name)
    if not isinstance(new_value, bytes) or not new_value:
        raise CustodyError("secret value must be non-empty bytes and is not logged")
    manifest = _read_manifest(root)
    current = _entry(manifest, checked)
    if current is None:
        raise CustodyError("cannot rotate a secret that is not in the file-mount manifest")
    candidate = _fingerprint(new_value)
    if candidate == current["sha256"] and apply:
        raise CustodyError("refusing to rotate to an identical secret fingerprint")
    plan = {
        "action": "rotate",
        "mode": "apply" if apply else "dry_run",
        "name": checked,
        "from_version": current["version"],
        "to_version": int(current["version"]) + 1,
        "candidate_sha256": candidate,
        "applied": False,
        "database": False,
        "at": _now(),
    }
    if not apply:
        _append_audit(root, plan)
        return plan
    if not (root / "DRILL_STAND_IN").is_file():
        raise CustodyError(
            "rotation apply is refused outside a drill stand-in root"
        )
    version = plan["to_version"]
    secret_path = root / "secrets" / f"{checked}.v{version}"
    fd = os.open(secret_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(new_value)
    pointer = root / "current" / checked
    pointer.write_text(f"{version}\n", encoding="utf-8")
    pointer.chmod(0o600)
    current["version"] = version
    current["sha256"] = candidate
    current["byte_length"] = len(new_value)
    current["updated_at"] = plan["at"]
    _write_manifest(root, manifest)
    plan["applied"] = True
    _append_audit(root, plan)
    return {key: value for key, value in plan.items() if key != "candidate_secret"}


def metadata_text(root: Path) -> str:
    parts: list[str] = []
    for name in ("manifest.json", "audit.jsonl"):
        path = root / name
        if path.is_file():
            parts.append(path.read_text(encoding="utf-8"))
    projection = root / "browser-projection.json"
    if projection.is_file():
        parts.append(projection.read_text(encoding="utf-8"))
    parts.append(json.dumps(browser_projection(root), ensure_ascii=False))
    return "\n".join(parts)


def assert_metadata_has_no_secrets(root: Path, canaries: list[str]) -> None:
    text = metadata_text(root)
    if _PRIVATE_MARKER in text or "BEGIN CERTIFICATE" in text:
        raise CustodyError("custody metadata contains key or certificate material")
    for canary in canaries:
        if canary and canary in text:
            raise CustodyError("custody metadata leaked a secret stand-in")


def audit_mount(root: Path) -> dict:
    """Redacted view of a custody directory. Does not read secret files."""
    present = root.is_dir()
    manifest = _read_manifest(root) if present else {"entries": []}
    plaintext = False
    if present:
        text = metadata_text(root)
        plaintext = _PRIVATE_MARKER in text or "BEGIN CERTIFICATE" in text
        for entry in manifest.get("entries", []):
            if any(key in entry for key in ("value", "secret", "plaintext")):
                plaintext = True
    return {
        "store": "file-mount",
        "database_store": False,
        "browser_returns_secrets": False,
        "kms_backed": False,
        "production_complete": False,
        "mounted": present,
        "drill_stand_in": present and (root / "DRILL_STAND_IN").is_file(),
        "entry_count": len(manifest.get("entries", [])),
        "plaintext_in_metadata": plaintext,
        "rotation_dry_run_implemented": True,
        "rotation_apply_requires_drill_marker": True,
    }
