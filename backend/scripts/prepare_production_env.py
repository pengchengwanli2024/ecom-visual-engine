"""Create a production environment file with generated local-only secrets."""
from __future__ import annotations

import argparse
import os
import secrets
from pathlib import Path

from cryptography.fernet import Fernet

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TEMPLATE = ROOT / ".env.production.example"
DEFAULT_OUTPUT = ROOT / ".env.production"
GENERATED_KEYS = {
    "OAUTH_TOKEN_ENCRYPTION_KEY",
    "METRICS_TOKEN",
    "GRAFANA_ADMIN_PASSWORD",
}


def _line_value(line: str) -> tuple[str, str] | None:
    stripped = line.strip()
    if not stripped or stripped.startswith("#") or "=" not in stripped:
        return None
    key, value = stripped.split("=", 1)
    return key, value


def generate_secret(key: str) -> str:
    if key == "OAUTH_TOKEN_ENCRYPTION_KEY":
        return Fernet.generate_key().decode("ascii")
    if key == "METRICS_TOKEN":
        return secrets.token_urlsafe(32)
    if key == "GRAFANA_ADMIN_PASSWORD":
        return secrets.token_urlsafe(24)
    raise KeyError(key)


def needs_foundation_operator(key: str, value: str) -> bool:
    """Placeholders that still block KF-2a/2b/2c. Pending is not confirmation."""
    lowered = value.strip().lower()
    if key == "TLS_MODE" and lowered in {"", "dev-self-signed", "self-signed", "self_signed"}:
        return True
    if key in {"TLS_CERT_PATH", "TLS_KEY_PATH", "TLS_CHAIN_PATH", "SECRET_CUSTODY_ROOT"} and (
        not lowered or lowered.startswith("/run/ecomflow/")
    ):
        return True
    if key == "NOTIFY_CHANNEL_CONFIRMATION" and lowered in {"", "pending", "待确认"}:
        return True
    if key == "RETENTION_BACKEND" and lowered in {"", "local-volume", "local"}:
        return True
    if key == "RETENTION_OFFBOX_URI" and not lowered:
        return True
    return False


def build_environment(template: str) -> tuple[str, list[str]]:
    remaining: list[str] = []
    output: list[str] = []
    for line in template.splitlines():
        parsed = _line_value(line)
        if parsed is None:
            output.append(line)
            continue
        key, value = parsed
        if key in GENERATED_KEYS:
            output.append(f"{key}={generate_secret(key)}")
            continue
        lowered = value.strip().lower()
        if (
            not lowered
            or "change_me" in lowered
            or ".example.com" in lowered
            or ".example.org" in lowered
            or ".example.net" in lowered
            or "host.docker.internal" in lowered
            or lowered in {"minioadmin", "admin"}
            or needs_foundation_operator(key, value)
        ):
            if key not in remaining:
                remaining.append(key)
        output.append(line)
    return "\n".join(output) + "\n", remaining


def _write_private(path: Path, content: str) -> None:
    path.write_text(content, encoding="utf-8", newline="\n")
    if os.name != "nt":
        path.chmod(0o600)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--template", type=Path, default=DEFAULT_TEMPLATE)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    template = args.template.resolve()
    output = args.output.resolve()
    if not template.is_file():
        raise SystemExit(f"template not found: {template}")
    if output.exists() and not args.force:
        raise SystemExit(f"refusing to overwrite existing {output}; use --force")

    content, remaining = build_environment(template.read_text(encoding="utf-8"))
    _write_private(output, content)
    print(f"created {output}")
    print("generated secrets: " + ", ".join(sorted(GENERATED_KEYS)))
    if remaining:
        print("still requires operator input:")
        for key in remaining:
            print(f"- {key}")
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
