"""Webhook readiness hook.

A filled ALERT_WEBHOOK_URL or INTEL_DIGEST_WEBHOOK is only a configuration
string. It is not 「消息已送达」, and the digest webhook gate is not
notification reachability. Feishu stays an unconfirmed candidate.

This module never opens a socket and never copies webhook URLs, tokens,
or other secret values into the report.

formal_acceptance, foundation_ready, and long_term_complete stay false.
"""

from __future__ import annotations

FORMAL_ACCEPTANCE = False
FOUNDATION_READY = False
LONG_TERM_COMPLETE = False

_DRILL_TRANSPORTS = {"drill-memory", "drill-file", "drill-log"}


def _filled(values: dict, key: str) -> bool:
    raw = values.get(key)
    if raw is None:
        return False
    return bool(str(raw).strip())


def webhook_readiness(values: dict | None = None) -> dict:
    """Report notification-hook status. The three readiness flags are constants."""
    values = values or {}
    raw_confirmation = str(values.get("NOTIFY_CHANNEL_CONFIRMATION") or "").strip()
    env_tried_to_confirm = raw_confirmation.lower() not in {"", "pending", "待确认"}
    transport = str(values.get("NOTIFY_TRANSPORT") or "").strip()
    if transport in _DRILL_TRANSPORTS:
        transport_label = transport
    elif transport:
        transport_label = "not-a-drill-transport"
    else:
        transport_label = "unset"
    return {
        "formal_acceptance": FORMAL_ACCEPTANCE,
        "foundation_ready": FOUNDATION_READY,
        "long_term_complete": LONG_TERM_COMPLETE,
        "notifications_reachable": False,
        "live_sends_allowed": False,
        "candidate": "feishu",
        "preferred_candidate_only": True,
        "confirmation": "pending",
        "confirmation_label": "待确认",
        "connected": False,
        "env_confirmation_ignored": env_tried_to_confirm,
        "alert_webhook_configured": _filled(values, "ALERT_WEBHOOK_URL"),
        "digest_webhook_configured": _filled(values, "INTEL_DIGEST_WEBHOOK"),
        "configured_means_delivered": False,
        "digest_gate_is_notification_reachability": False,
        "notify_transport": transport_label,
        "note": (
            "通道已配置不是消息已送达。"
            "INTEL_DIGEST_WEBHOOK 只是日报是否跳过的门闩，不是通知可达。"
            "Feishu 仍是待确认的候选，当前禁止真实发送。"
        ),
        "blocked_on": [
            "通知渠道待确认。Feishu 只是候选，未接通，禁止真实发送",
            "告警 webhook 或日报 webhook 已填写不等于消息已送达",
        ],
    }
