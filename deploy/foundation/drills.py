"""Isolated drills for KF-2a, KF-2b, and KF-2c.

Exit 0 means the stand-in hooks ran. It does not mean production is hardened,
a notification channel is reachable, or a formal certificate was accepted.

    PYTHONPATH=deploy python3 -m foundation.drills all --workdir /tmp/ecomflow-foundation-drill
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from foundation.notifications import DrillSink, deliver_feishu, rehearse
from foundation.retention import restore_drill
from foundation.secret_custody import (
    assert_metadata_has_no_secrets,
    browser_projection,
    put_secret,
    rotate,
)
from foundation.tls_custody import (
    SELF_SIGNED_IS_FORMAL_ACCEPTANCE,
    assess_tls,
    write_chained_stand_in,
    write_self_signed_stand_in,
)

CANARY_V1 = "drill-stand-in-secret-value-kf2a"
CANARY_V2 = "drill-stand-in-secret-value-kf2a-v2"
DRILL_MESSAGE = "foundation notification drill stand-in"


def _tls(workdir: Path) -> dict:
    self_signed_dir = workdir / "tls-self-signed"
    chained_dir = workdir / "tls-chained"
    self_signed = write_self_signed_stand_in(self_signed_dir)
    chained = write_chained_stand_in(chained_dir, drill=True)
    self_assessment = assess_tls(
        mode="mounted",
        cert_path=self_signed["cert"],
        key_path=self_signed["key"],
        chain_path=None,
    )
    chained_assessment = assess_tls(
        mode="mounted",
        cert_path=chained["cert"],
        key_path=chained["key"],
        chain_path=chained["chain"],
    )
    if self_assessment.formal_acceptance or chained_assessment.formal_acceptance:
        raise SystemExit("drill stand-in was incorrectly marked as formal acceptance")
    if SELF_SIGNED_IS_FORMAL_ACCEPTANCE:
        raise SystemExit("self-signed formal acceptance flag was enabled")
    blob = json.dumps(
        {
            "self_signed": self_assessment.public_dict(),
            "chained": chained_assessment.public_dict(),
        },
        ensure_ascii=False,
    )
    key_text = Path(self_signed["key"]).read_text(encoding="utf-8")
    if "PRIVATE KEY" in blob or any(line and line in blob for line in key_text.splitlines() if len(line) > 40):
        raise SystemExit("TLS assessment included private key material")
    return {
        "self_signed_formal_acceptance": self_assessment.formal_acceptance,
        "chained_formal_acceptance": chained_assessment.formal_acceptance,
        "self_signed_classification": self_assessment.classification,
        "chained_classification": chained_assessment.classification,
        "verified": "mounted stand-in paths are classified and rejected as formal acceptance",
    }


def _custody(workdir: Path) -> dict:
    root = workdir / "custody"
    root.mkdir(parents=True, exist_ok=True)
    (root / "DRILL_STAND_IN").write_text("secret drill stand-in\n", encoding="utf-8")
    put_secret(root, "metrics_token", CANARY_V1.encode("utf-8"))
    dry = rotate(root, "metrics_token", CANARY_V2.encode("utf-8"), apply=False)
    projection_path = root / "browser-projection.json"
    projection_path.write_text(
        json.dumps(browser_projection(root), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    assert_metadata_has_no_secrets(root, [CANARY_V1, CANARY_V2])
    if dry["applied"] is not False or (root / "secrets" / "metrics_token.v2").exists():
        raise SystemExit("rotation dry-run wrote a new secret")
    applied = rotate(root, "metrics_token", CANARY_V2.encode("utf-8"), apply=True)
    projection_path.write_text(
        json.dumps(browser_projection(root), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    assert_metadata_has_no_secrets(root, [CANARY_V1, CANARY_V2])
    if applied["applied"] is not True:
        raise SystemExit("drill rotation apply did not swap the stand-in pointer")
    return {
        "dry_run_applied": False,
        "drill_apply_pointer_only": True,
        "database_store": False,
        "browser_projection_has_secret": False,
        "verified": "rotation dry-run and drill apply kept secret bytes out of metadata",
    }


def _notify(workdir: Path) -> dict:
    memory = DrillSink(kind="drill-memory")
    missing = rehearse(DRILL_MESSAGE, DrillSink(kind="drill-memory", configured=False))
    failed = rehearse(DRILL_MESSAGE, DrillSink(kind="drill-memory", fail_next=True))
    captured = rehearse(DRILL_MESSAGE, memory)
    logfile = workdir / "notify" / "drill.jsonl"
    filed = rehearse(DRILL_MESSAGE, DrillSink(kind="drill-file", path=logfile))
    refused = None
    try:
        deliver_feishu(DRILL_MESSAGE, "https://open.feishu.cn/open-apis/bot/v2/hook/drill")
    except Exception as exc:
        refused = str(exc)
    if missing["channel_configured"] or missing["delivered"]:
        raise SystemExit("unconfigured drill was treated as configured or delivered")
    if failed["channel_configured"] is not True or failed["delivered"] is not False:
        raise SystemExit("configured drill failure did not stay visible")
    if not failed["trace_id"] or not failed["failure"]:
        raise SystemExit("drill failure lost its trace id or error")
    if captured["delivered"] is not True or captured["delivery_state"] != "drill_captured":
        raise SystemExit("drill capture did not record an isolated delivery")
    if captured["live_delivery"] or captured["live_channel_reachable"]:
        raise SystemExit("drill capture was labeled as a live channel")
    if refused is None or "待确认" not in refused:
        raise SystemExit("Feishu candidate was not refused")
    if "open.feishu.cn" in refused:
        raise SystemExit("Feishu refusal echoed the webhook URL")
    if not logfile.is_file():
        raise SystemExit("drill file sink wrote nothing")
    return {
        "unconfigured_delivered": missing["delivered"],
        "configured_failure_visible": failed["delivery_state"] == "failed",
        "failure_trace_id": failed["trace_id"],
        "drill_captured": captured["delivery_state"],
        "file_sink": str(logfile),
        "feishu_connected": False,
        "feishu_refused": True,
        "live_channel_reachable": False,
        "verified": "drill transport separated configuration from delivery; Feishu was not contacted",
    }


def _retention(workdir: Path) -> dict:
    report = restore_drill(workdir / "retention")
    if not report["checksums_match"] or report["long_term_complete"]:
        raise SystemExit("retention drill checksums failed or over-claimed long-term storage")
    if report["second_database_created"]:
        raise SystemExit("retention drill created a second database")
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="isolated production-foundation drills")
    parser.add_argument("command", choices=("all", "tls", "custody", "notify", "retention"))
    parser.add_argument("--workdir", type=Path, required=True)
    args = parser.parse_args(argv)
    workdir = args.workdir.resolve()
    workdir.mkdir(parents=True, exist_ok=True)
    report: dict = {
        "isolated_drill_ok": False,
        "production_ready": False,
        "production_hardened": False,
        "formal_tls_accepted": False,
        "notifications_reachable": False,
        "long_term_storage_complete": False,
        "channel_confirmation": "待确认",
    }
    if args.command in {"all", "tls"}:
        report["tls"] = _tls(workdir)
    if args.command in {"all", "custody"}:
        report["custody"] = _custody(workdir)
    if args.command in {"all", "notify"}:
        report["notify"] = _notify(workdir)
    if args.command in {"all", "retention"}:
        report["retention"] = _retention(workdir)
    report["isolated_drill_ok"] = True
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
