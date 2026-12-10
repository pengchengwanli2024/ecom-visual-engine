"""Send a stored operations brief and verify a receipt from its configured relay."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Awaitable, Callable
from urllib.parse import urlsplit

import httpx

from app.config import get_settings

Sender = Callable[[str, dict[str, Any], dict[str, str], float], Awaitable[tuple[int, bytes]]]
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
RECEIPT_LIMIT = 16 * 1024
RECEIPT_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}")


@dataclass(frozen=True)
class DeliveryTarget:
    url: str
    channel_ref: str
    authorization_version: str
    token: str
    timeout: float


def report_dict(report: Any) -> dict[str, Any]:
    return {
        "id": report.id,
        "generated_at": report.generated_at.isoformat() if report.generated_at else None,
        "window_hours": report.window_hours,
        "markdown": report.markdown or "",
        "summary": report.summary_json or {},
    }


def build_payload(report: dict[str, Any], delivery_id: str, channel_ref: str) -> dict[str, Any]:
    return {
        "title": "EcomFlow 运营日报",
        "report_id": report["id"],
        "delivery_id": delivery_id,
        "channel_ref": channel_ref,
        "generated_at": report.get("generated_at"),
        "window_hours": report.get("window_hours"),
        "summary": report.get("summary") or {},
        "text": report.get("markdown") or "",
    }


def check_webhook(url: str, *, production: bool = False) -> str | None:
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username is not None or parsed.fragment:
            return "intel_digest_webhook_invalid"
        if parsed.scheme == "http" and (production or parsed.hostname not in LOOPBACK_HOSTS):
            return "intel_digest_webhook_https_required"
        # Access the port so an invalid value is rejected before dispatch.
        _ = parsed.port
    except ValueError:
        return "intel_digest_webhook_invalid"
    return None


def configured_target(workspace_id: str) -> tuple[DeliveryTarget | None, str | None]:
    settings = get_settings()
    if not settings.intel_digest_delivery_enabled:
        return None, "intel_digest_delivery_paused"
    url = settings.intel_digest_webhook.strip()
    if not url:
        return None, "intel_digest_webhook_not_configured"
    owner = settings.intel_digest_workspace_id.strip()
    channel = settings.intel_digest_channel_ref.strip()
    authorization = settings.intel_digest_authorization_version.strip()
    if not owner or not channel or not authorization:
        return None, "intel_digest_authorization_missing"
    if workspace_id != owner:
        return None, "intel_digest_workspace_not_authorized"
    problem = check_webhook(url, production=settings.app_env.strip().lower() == "production")
    if problem:
        return None, problem
    return DeliveryTarget(url, channel, authorization, settings.intel_digest_token.strip(), settings.intel_digest_timeout_seconds), None


def verified_delivery(delivery: dict[str, Any] | None) -> bool:
    return bool(
        delivery and delivery.get("status") == "sent" and delivery.get("delivery_id")
        and delivery.get("receipt_id") and delivery.get("receipt_sha256")
    )


def public_delivery(delivery: dict[str, Any] | None, now: datetime) -> dict[str, Any] | None:
    if not delivery:
        return None
    status = delivery.get("status")
    if (
        (status == "sent" and not verified_delivery(delivery))
        or (status == "failed" and delivery.get("reason") in {"http_error", "delivery_error"})
    ):
        return {
            "status": "unknown", "reason": "legacy_receipt_unverified",
            "http_status": delivery.get("http_status"), "message_delivered": False,
        }
    if status == "sending":
        deadline = datetime.fromisoformat(delivery["result_due_at"])
        if now >= deadline:
            return {**delivery, "status": "unknown", "reason": "delivery_interrupted"}
    return delivery


async def _httpx_sender(
    url: str, payload: dict[str, Any], headers: dict[str, str], timeout: float,
) -> tuple[int, bytes]:
    async with httpx.AsyncClient(timeout=timeout) as client:
        async with client.stream("POST", url, json=payload, headers=headers, follow_redirects=False) as response:
            body = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=RECEIPT_LIMIT):
                body.extend(chunk)
                if len(body) > RECEIPT_LIMIT:
                    return response.status_code, b""
            return response.status_code, bytes(body)


def _interpret_receipt(
    report_id: str, delivery_id: str, channel_ref: str, http_status: int, body: bytes,
) -> dict[str, Any]:
    try:
        receipt = json.loads(body) if body else None
    except (ValueError, RecursionError):
        receipt = None
    outcome: dict[str, Any] = {"http_status": http_status, "message_delivered": False}
    if (
        not isinstance(receipt, dict)
        or receipt.get("report_id") != report_id or receipt.get("delivery_id") != delivery_id
        or receipt.get("channel_ref") != channel_ref
        or not isinstance(receipt.get("receipt_id"), str) or not RECEIPT_ID.fullmatch(receipt["receipt_id"])
    ):
        return {**outcome, "status": "unknown", "reason": "receipt_missing_or_mismatched"}
    outcome.update(receipt_id=receipt["receipt_id"], receipt_sha256=hashlib.sha256(body).hexdigest())
    if http_status in {200, 201} and receipt.get("status") == "delivered":
        return {**outcome, "status": "sent", "message_delivered": True}
    if (http_status in {200, 201} or 400 <= http_status < 500) and receipt.get("status") == "rejected":
        return {**outcome, "status": "failed", "reason": "recipient_rejected"}
    return {**outcome, "status": "unknown", "reason": "delivery_not_confirmed"}


async def push_digest(
    report: dict[str, Any], delivery_id: str, target: DeliveryTarget, *, sender: Sender | None = None,
) -> dict[str, Any]:
    headers = {"Content-Type": "application/json", "Idempotency-Key": delivery_id}
    if target.token:
        headers["Authorization"] = f"Bearer {target.token}"
    try:
        async with asyncio.timeout(target.timeout):
            status, body = await (sender or _httpx_sender)(
                target.url, build_payload(report, delivery_id, target.channel_ref), headers, target.timeout,
            )
    except (OSError, TimeoutError, httpx.HTTPError):
        return {"status": "unknown", "reason": "delivery_uncertain", "message_delivered": False}
    return _interpret_receipt(report["id"], delivery_id, target.channel_ref, status, body)
