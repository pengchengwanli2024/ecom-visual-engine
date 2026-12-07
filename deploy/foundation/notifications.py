"""Stand-in notification drills for an unconfirmed channel.

Feishu is only a candidate. Channel confirmation stays pending (待确认).
This module never opens a socket. A configured drill transport is not
「消息已送达」, and a drill capture is not a live channel.
Live webhooks, including a Feishu webhook, are refused.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field
from pathlib import Path

# Authoritative until the operator confirms a channel in a reviewed change.
# An environment variable must not flip this to connected or delivered.
CHANNEL_CONFIRMATION = "pending"
CHANNEL_CONFIRMATION_LABEL = "待确认"
PREFERRED_CANDIDATE = "feishu"
CANDIDATE_CONNECTED = False
LIVE_SENDS_ALLOWED = False

_DRILL_TRANSPORTS = {"drill-memory", "drill-file", "drill-log"}


class NotificationRefused(Exception):
    """Real delivery was refused. The message must not echo webhook URLs."""


@dataclass
class DrillSink:
    """Isolated stand-in transport. Captures stay inside the process or a local file."""

    kind: str
    path: Path | None = None
    configured: bool = True
    fail_next: bool = False
    failure_message: str = "drill transport failed"
    captures: list[dict] = field(default_factory=list)
    failures: list[dict] = field(default_factory=list)
    attempts: list[dict] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.kind not in _DRILL_TRANSPORTS:
            raise NotificationRefused(
                "only drill-memory, drill-file, and drill-log transports are available"
            )
        if self.kind == "drill-memory":
            self.path = None
        elif self.path is None:
            raise NotificationRefused("file and log drill sinks require a local path")

    def record(self, attempt: dict) -> None:
        persisted = dict(attempt)
        if self.kind == "drill-log":
            persisted.pop("body", None)
        self.attempts.append(persisted)
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as handle:
            if self.kind == "drill-log":
                handle.write(
                    "[drill] trace_id={trace_id} configured={channel_configured} "
                    "delivered={delivered} state={delivery_state} failure={failure}\n".format(
                        trace_id=persisted.get("trace_id"),
                        channel_configured=persisted.get("channel_configured"),
                        delivered=persisted.get("delivered"),
                        delivery_state=persisted.get("delivery_state"),
                        failure=persisted.get("failure"),
                    )
                )
            else:
                handle.write(json.dumps(persisted, ensure_ascii=False) + "\n")


def channel_status() -> dict:
    return {
        "candidate": PREFERRED_CANDIDATE,
        "preferred_candidate_only": True,
        "confirmation": CHANNEL_CONFIRMATION,
        "confirmation_label": CHANNEL_CONFIRMATION_LABEL,
        "connected": CANDIDATE_CONNECTED,
        "configured": False,
        "delivered": False,
        "live_sends_allowed": LIVE_SENDS_ALLOWED,
        "note": "Feishu 是待确认的候选渠道，未接通，也没有可发送的正式通道。",
    }


def deliver_feishu(message: str, webhook_url: str = "") -> dict:
    """Refuse Feishu delivery. `webhook_url` is ignored and not echoed."""
    del message, webhook_url
    raise NotificationRefused("Feishu 只是待确认的候选渠道，尚未接通，禁止真实发送")


def rehearse(message: str, sink: DrillSink | None, *, fail: bool = False) -> dict:
    """Run one drill attempt. Configuration, capture, and delivery stay separate."""
    trace_id = str(uuid.uuid4())
    base = {
        "trace_id": trace_id,
        "candidate": PREFERRED_CANDIDATE,
        "confirmation": CHANNEL_CONFIRMATION,
        "confirmation_label": CHANNEL_CONFIRMATION_LABEL,
        "connected": False,
        "live_delivery": False,
        "live_channel_reachable": False,
        "delivered": False,
        "transport": None if sink is None else sink.kind,
    }
    if sink is None or not sink.configured:
        result = {
            **base,
            "channel_configured": False,
            "drill_captured": False,
            "delivery_state": "not_attempted",
            "failure": None,
            "note": "传输未配置，因此没有送达。通道已配置也不是消息已送达。",
        }
        if sink is not None:
            sink.record({**result, "label": "drill"})
        return result

    should_fail = fail or sink.fail_next
    if should_fail:
        failure = sink.failure_message
        result = {
            **base,
            "channel_configured": True,
            "drill_captured": False,
            "delivery_state": "failed",
            "failure": failure,
            "label": "drill",
            "note": (
                "演练传输已配置，但这条消息失败了。"
                "通道已配置不是消息已送达。"
                "失败保留 trace_id，可见、可追踪。这不能说明通知渠道可达。"
            ),
        }
        sink.failures.append(result)
        sink.record(result)
        return result

    result = {
        **base,
        "channel_configured": True,
        "drill_captured": True,
        "delivery_state": "drill_captured",
        "failure": None,
        "label": "drill",
        "body": message,
        "note": "演练替身留下了本地记录。这不是消息已送达，也不能说明通知渠道可达。",
    }
    sink.captures.append(result)
    sink.record(result)
    return result
