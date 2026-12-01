"""Deliver the daily operations brief to an external channel.

Design rules borrowed from the publisher layer: fail closed, never guess success,
never retry automatically (a duplicated morning digest is worse than a missing
one — the report is still in the database either way).

Configuration:
    INTEL_DIGEST_WEBHOOK   http(s) endpoint; empty means "explicitly skipped"
    INTEL_DIGEST_TOKEN     optional bearer token sent as Authorization

Loopback http URLs are allowed for local drills; every other host must be https.
"""
from __future__ import annotations

from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

from app.config import get_settings

Sender = Callable[[str, dict[str, Any], dict[str, str]], Awaitable[tuple[int, str]]]

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}


def report_dict(report: Any) -> dict[str, Any]:
    """Project a persisted report (ORM row or dict) onto the webhook payload."""
    if isinstance(report, dict):
        return {
            "id": report.get("id"),
            "generated_at": report.get("generated_at"),
            "window_hours": report.get("window_hours"),
            "markdown": report.get("markdown") or "",
            "summary": report.get("summary") or report.get("summary_json") or {},
        }
    generated = getattr(report, "generated_at", None)
    return {
        "id": getattr(report, "id", None),
        "generated_at": generated.isoformat() if hasattr(generated, "isoformat") else generated,
        "window_hours": getattr(report, "window_hours", None),
        "markdown": getattr(report, "markdown", "") or "",
        "summary": getattr(report, "summary_json", {}) or {},
    }


def build_payload(report: dict[str, Any]) -> dict[str, Any]:
    summary = report.get("summary") or {}
    return {
        "title": "EcomFlow 运营日报",
        "report_id": report.get("id"),
        "generated_at": report.get("generated_at"),
        "window_hours": report.get("window_hours"),
        "summary": summary,
        "text": report.get("markdown") or "",
    }


def check_webhook(url: str) -> str | None:
    """Return a refusal reason, or None when the URL is acceptable."""
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return "intel_digest_webhook_invalid"
    if parsed.scheme == "http" and parsed.hostname not in LOOPBACK_HOSTS:
        return "intel_digest_webhook_https_required"
    return None


def _headers() -> dict[str, str]:
    token = (get_settings().intel_digest_token or "").strip()
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


async def _httpx_sender(url: str, payload: dict[str, Any], headers: dict[str, str]) -> tuple[int, str]:
    import httpx

    timeout = float(get_settings().intel_digest_timeout_seconds or 10)
    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.post(url, json=payload, headers=headers)
        return response.status_code, response.text[:500]


async def push_digest(
    report: dict[str, Any],
    *,
    webhook: str | None = None,
    sender: Sender | None = None,
) -> dict[str, Any]:
    """Try once to deliver the report. Always returns a verdict, never raises."""
    url = (webhook if webhook is not None else get_settings().intel_digest_webhook or "").strip()
    if not url:
        return {"status": "skipped", "reason": "intel_digest_webhook_not_configured"}
    refusal = check_webhook(url)
    if refusal:
        return {"status": "failed", "reason": refusal}

    payload = build_payload(report)
    try:
        status_code, body = await (sender or _httpx_sender)(url, payload, _headers())
    except Exception as exc:  # network, timeout, DNS, TLS...
        return {"status": "failed", "reason": "delivery_error", "detail": str(exc)[:200]}
    if 200 <= int(status_code) < 300:
        return {"status": "sent", "http_status": int(status_code)}
    return {
        "status": "failed",
        "reason": "http_error",
        "http_status": int(status_code),
        "detail": body,
    }
