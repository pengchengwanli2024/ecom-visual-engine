"""Isolated notification drills.

Exit 0 means the stand-in transport ran inside the given workdir.
It does not mean a notification channel is reachable.

    PYTHONPATH=deploy python3 -m foundation.drills notify --workdir /tmp/ecomflow-notify-drill
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from foundation.notifications import DrillSink, deliver_feishu, rehearse
from foundation.readiness import (
    FORMAL_ACCEPTANCE,
    FOUNDATION_READY,
    LONG_TERM_COMPLETE,
    webhook_readiness,
)

DRILL_MESSAGE = "notification drill stand-in"


def _notify(workdir: Path) -> dict:
    memory = DrillSink(kind="drill-memory")
    missing = rehearse(DRILL_MESSAGE, DrillSink(kind="drill-memory", configured=False))
    failed = rehearse(DRILL_MESSAGE, DrillSink(kind="drill-memory", fail_next=True))
    captured = rehearse(DRILL_MESSAGE, memory)
    logfile = workdir / "notify" / "drill.jsonl"
    filed = rehearse(DRILL_MESSAGE, DrillSink(kind="drill-file", path=logfile))
    log_path = workdir / "notify" / "drill.log"
    logged = rehearse(DRILL_MESSAGE, DrillSink(kind="drill-log", path=log_path))
    refused = None
    stand_in_url = "https://hooks.example.invalid/drill-stand-in"
    try:
        deliver_feishu(DRILL_MESSAGE, stand_in_url)
    except Exception as exc:
        refused = str(exc)
    if missing["channel_configured"] or missing["delivered"] or missing["drill_captured"]:
        raise SystemExit("unconfigured drill was treated as configured or delivered")
    if failed["channel_configured"] is not True or failed["delivered"] is not False:
        raise SystemExit("configured drill failure was treated as delivered")
    if not failed["trace_id"] or not failed["failure"]:
        raise SystemExit("drill failure lost its trace id or error")
    if captured["delivered"] is not False or captured["delivery_state"] != "drill_captured":
        raise SystemExit("drill capture was labeled as message delivery")
    if captured["drill_captured"] is not True:
        raise SystemExit("drill capture did not stay inside the stand-in")
    if captured["live_delivery"] or captured["live_channel_reachable"]:
        raise SystemExit("drill capture was labeled as a live channel")
    if filed["delivered"] or logged["delivered"]:
        raise SystemExit("file or log drill was labeled as delivered")
    if refused is None or "待确认" not in refused:
        raise SystemExit("Feishu candidate was not refused")
    if "example.invalid" in refused or "drill-stand-in" in refused:
        raise SystemExit("Feishu refusal echoed the webhook URL")
    if not logfile.is_file() or not log_path.is_file():
        raise SystemExit("drill file sink wrote nothing")
    log_text = log_path.read_text(encoding="utf-8")
    if DRILL_MESSAGE in log_text:
        raise SystemExit("drill log kept the message body")
    return {
        "unconfigured_delivered": missing["delivered"],
        "configured_failure_visible": failed["delivery_state"] == "failed",
        "configured_means_delivered": False,
        "failure_trace_id": failed["trace_id"],
        "drill_captured": captured["delivery_state"],
        "drill_delivered": captured["delivered"],
        "file_sink": str(logfile),
        "feishu_connected": False,
        "feishu_refused": True,
        "live_channel_reachable": False,
        "verified": "stand-in separated configuration from delivery; Feishu was not contacted",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="isolated notification drills")
    parser.add_argument("command", choices=("notify",))
    parser.add_argument("--workdir", type=Path, required=True)
    args = parser.parse_args(argv)
    workdir = args.workdir.resolve()
    workdir.mkdir(parents=True, exist_ok=True)
    report: dict = {
        "isolated_drill_ok": False,
        "formal_acceptance": FORMAL_ACCEPTANCE,
        "foundation_ready": FOUNDATION_READY,
        "long_term_complete": LONG_TERM_COMPLETE,
        "notifications_reachable": False,
        "production_ready": False,
        "channel_confirmation": "待确认",
        "webhook_readiness": webhook_readiness(
            {
                "NOTIFY_CHANNEL_CANDIDATE": "feishu",
                "NOTIFY_CHANNEL_CONFIRMATION": "pending",
                "NOTIFY_TRANSPORT": "drill-file",
                "ALERT_WEBHOOK_URL": "https://alerts.example.com/ecomflow",
                "INTEL_DIGEST_WEBHOOK": "https://hooks.example.com/ecomflow",
            }
        ),
    }
    if report["formal_acceptance"] or report["foundation_ready"] or report["long_term_complete"]:
        raise SystemExit("readiness flag was set")
    report["notify"] = _notify(workdir)
    report["isolated_drill_ok"] = True
    rendered = json.dumps(report, ensure_ascii=False, indent=2)
    if any(
        token in rendered
        for token in ("example.invalid", "drill-stand-in", "alerts.example.com", "hooks.example.com")
    ):
        raise SystemExit("drill report echoed a webhook URL")
    print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
