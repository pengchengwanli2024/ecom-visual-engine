"""Run the production preflight and start the hardened Compose stack."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[2]


def compose_command(env_file: Path, *args: str) -> list[str]:
    return [
        "docker",
        "compose",
        "--env-file",
        str(env_file),
        "-f",
        str(ROOT / "docker-compose.yml"),
        "-f",
        str(ROOT / "docker-compose.production.yml"),
        "--profile",
        "observability",
        *args,
    ]


def compose_environment(env_file: Path) -> dict[str, str]:
    configured = dotenv_values(env_file, interpolate=False)
    environment = {
        key: value for key, value in os.environ.items() if key not in configured
    }
    environment["ENV_FILE"] = str(env_file)
    return environment


def run_checked(command: list[str], *, env: dict[str, str] | None = None) -> None:
    subprocess.run(command, cwd=ROOT, check=True, env=env)


def wait_for_public_url(base_url: str, timeout_seconds: int = 180) -> None:
    deadline = time.monotonic() + timeout_seconds
    last_error = ""
    with httpx.Client(timeout=10.0) as client:
        while time.monotonic() < deadline:
            try:
                home = client.get(f"{base_url.rstrip('/')}/")
                ready = client.get(f"{base_url.rstrip('/')}/api/ready")
                last_error = f"home={home.status_code}, ready={ready.status_code}"
                if home.status_code == 200 and ready.status_code == 200:
                    payload = ready.json()
                    checks = payload.get("checks") if isinstance(payload, dict) else None
                    if (
                        "text/html" in home.headers.get("content-type", "")
                        and isinstance(checks, dict)
                        and payload.get("ready") is True
                        and all(checks.get(name) is True for name in ("database", "redis", "object_storage"))
                    ):
                        return
                    last_error += ", invalid readiness response"
            except (httpx.HTTPError, ValueError) as exc:
                last_error = str(exc)
            time.sleep(3)
    raise RuntimeError(f"production URL did not become ready: {last_error}")


def wait_for_remote_metrics(
    env_file: Path, environment: dict[str, str], endpoint: str, timeout_seconds: int,
) -> None:
    remote = f'{{remote_name="ecomflow-long-term",url={json.dumps(endpoint)}}}'
    probe_started = int(time.time())
    # Prometheus 2.55 advances the queue timestamp even after a permanent write rejection.
    query = (
        f'prometheus_remote_storage_queue_highest_sent_timestamp_seconds{remote} > time() - 120 '
        f'and prometheus_remote_storage_queue_highest_sent_timestamp_seconds{remote} > {probe_started} '
        f'and increase(prometheus_remote_storage_samples_total{remote}[60s]) > 0 '
        f'and increase(prometheus_remote_storage_samples_failed_total{remote}[60s]) == 0 '
        f'and increase(prometheus_remote_storage_samples_retried_total{remote}[60s]) == 0 '
        'and on() (up{job="ecomflow-api"} == 1)'
    )
    probe_url = "http://127.0.0.1:9090/api/v1/query?" + urlencode({"query": query})
    command = compose_command(env_file, "exec", "-T", "prometheus", "wget", "-qO-", probe_url)
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        try:
            response = subprocess.run(
                command, cwd=ROOT, env=environment, check=True,
                capture_output=True, text=True, timeout=10,
            )
            payload = json.loads(response.stdout)
            if payload.get("status") == "success" and payload["data"]["result"]:
                return
        except (subprocess.SubprocessError, ValueError, AttributeError, KeyError, TypeError):
            pass
        time.sleep(3)
    raise RuntimeError("Prometheus did not confirm a recent remote write and an active API scrape")


def check_worker_render_readiness(env_file: Path, environment: dict[str, str], timeout_seconds: int) -> None:
    command = compose_command(
        env_file, "exec", "-T", "arq_worker", "python", "-m", "scripts.check_worker_render_readiness",
    )
    try:
        response = subprocess.run(
            command, cwd=ROOT, env=environment, capture_output=True, text=True, timeout=timeout_seconds,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("Worker render readiness probe timed out") from exc
    try:
        report = json.loads(response.stdout)
    except ValueError as exc:
        raise RuntimeError(f"Worker render readiness probe returned no report (exit {response.returncode})") from exc
    if not isinstance(report, dict):
        raise RuntimeError("Worker render readiness probe returned an invalid report")
    if response.returncode != 0 or report.get("ready") is not True or report.get("ffprobe") is not True:
        print(json.dumps(report, ensure_ascii=False, indent=2), file=sys.stderr)
        raise RuntimeError("Worker render dependencies did not pass preflight")
    for warning in report.get("warnings", []):
        print(f"Worker render warning: {warning}", file=sys.stderr)
    print("Worker render dependencies passed preflight")


def check_oauth_credentials(env_file: Path, environment: dict[str, str], timeout_seconds: int) -> None:
    command = compose_command(env_file, "exec", "-T", "api", "python", "-m", "scripts.rotate_oauth_credentials")
    try:
        response = subprocess.run(
            command, cwd=ROOT, env=environment, capture_output=True, text=True, timeout=timeout_seconds,
        )
        report = json.loads(response.stdout)
    except (subprocess.TimeoutExpired, ValueError) as exc:
        raise RuntimeError("OAuth credential check returned no result") from exc
    if response.returncode != 0 or not isinstance(report, dict) or report.get("ready") is not True:
        raise RuntimeError("OAuth credential check failed; check the configured keyring in the API container")
    print("Stored OAuth credentials are readable")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--env-file",
        type=Path,
        default=ROOT / ".env.production",
    )
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--skip-network", action="store_true")
    parser.add_argument("--timeout", type=int, default=180)
    args = parser.parse_args()
    if args.timeout < 1:
        parser.error("--timeout must be a positive number of seconds")

    env_file = args.env_file.resolve()
    if not env_file.is_file():
        raise SystemExit(f"missing production env file: {env_file}")

    readiness = [
        sys.executable,
        str(ROOT / "backend" / "scripts" / "production_readiness.py"),
        "--env-file",
        str(env_file),
    ]
    if args.skip_network and not args.check_only:
        parser.error("--skip-network requires --check-only")
    if args.skip_network:
        readiness.append("--skip-network")
    environment = compose_environment(env_file)
    try:
        run_checked(readiness)
    except subprocess.CalledProcessError as exc:
        print("production preflight failed", file=sys.stderr)
        return exc.returncode or 1
    try:
        run_checked(compose_command(env_file, "config", "--quiet"), env=environment)
    except subprocess.CalledProcessError as exc:
        print("production Compose validation failed", file=sys.stderr)
        return exc.returncode or 1
    if args.check_only:
        print("production checks passed; stack not started")
        return 0

    values = dotenv_values(env_file)
    public_url = str(values.get("APP_PUBLIC_URL") or "").strip()
    if not public_url.startswith("https://"):
        raise SystemExit("APP_PUBLIC_URL must be HTTPS")
    try:
        run_checked(
            compose_command(env_file, "up", "--build", "--wait", "--wait-timeout", str(args.timeout)),
            env=environment,
        )
        check_worker_render_readiness(env_file, environment, args.timeout)
        check_oauth_credentials(env_file, environment, args.timeout)
        wait_for_public_url(public_url, args.timeout)
        wait_for_remote_metrics(
            env_file, environment, str(values["PROMETHEUS_REMOTE_WRITE_URL"]).strip(), args.timeout,
        )
    except (subprocess.CalledProcessError, RuntimeError) as exc:
        print(f"production stack failed verification: {exc}", file=sys.stderr)
        return 1
    print(f"production infrastructure ready: {public_url}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
