import json
import socket
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "deploy"))

from foundation.drills import main as drills_main
from foundation.notifications import DrillSink, deliver_feishu, rehearse
from foundation.retention import assess_configured_retention, retention_gate
from foundation.secret_custody import CustodyError, put_secret, rotate
from foundation.tls_custody import (
    SELF_SIGNED_IS_FORMAL_ACCEPTANCE,
    assess_tls,
    write_chained_stand_in,
    write_self_signed_stand_in,
)


def test_self_signed_stand_in_is_not_formal_acceptance(tmp_path):
    material = write_self_signed_stand_in(tmp_path / "dev")
    assessment = assess_tls(
        mode="mounted",
        cert_path=material["cert"],
        key_path=material["key"],
        chain_path=None,
        trust_verifier=lambda *_args: True,
    )
    assert SELF_SIGNED_IS_FORMAL_ACCEPTANCE is False
    assert assessment.self_signed is True
    assert assessment.development_path is True
    assert assessment.formal_acceptance is False
    assert assessment.hook_would_open is False
    assert assessment.self_signed_is_formal_acceptance is False
    blob = json.dumps(assessment.public_dict(), ensure_ascii=False)
    key_lines = [
        line
        for line in Path(material["key"]).read_text(encoding="utf-8").splitlines()
        if len(line) > 40
    ]
    assert "PRIVATE KEY" not in blob
    assert all(line not in blob for line in key_lines)


def test_drill_chain_is_not_formal_and_clean_chain_hook_stays_injected(tmp_path):
    drill = write_chained_stand_in(tmp_path / "drill", drill=True)
    drill_assessment = assess_tls(
        mode="mounted",
        cert_path=drill["cert"],
        key_path=drill["key"],
        chain_path=drill["chain"],
    )
    assert drill_assessment.drill_stand_in is True
    assert drill_assessment.formal_acceptance is False
    assert drill_assessment.public_trust is False
    assert "不是正式证书验收" in drill_assessment.reason

    clean = write_chained_stand_in(tmp_path / "clean", drill=False)
    hooked = assess_tls(
        mode="mounted",
        cert_path=clean["cert"],
        key_path=clean["key"],
        chain_path=clean["chain"],
        trust_verifier=lambda *_args: True,
    )
    assert hooked.hook_would_open is True
    assert hooked.formal_acceptance is False
    assert hooked.acceptance_basis == "injected_verifier"


def test_dev_self_signed_mode_is_rejected_without_reading_a_key():
    assessment = assess_tls(
        mode="dev-self-signed",
        cert_path=None,
        key_path=None,
        chain_path=None,
    )
    assert assessment.formal_acceptance is False
    assert assessment.classification == "development_self_signed_mode"


def test_secret_custody_rejects_database_and_hides_stand_ins(tmp_path):
    with pytest.raises(CustodyError, match="database"):
        put_secret(tmp_path, "metrics_token", b"drill-stand-in", store="postgres")
    assert not any(tmp_path.rglob("manifest.json"))

    root = tmp_path / "custody"
    root.mkdir()
    (root / "DRILL_STAND_IN").write_text("drill\n", encoding="utf-8")
    canary = "drill-stand-in-secret-value"
    rotated = "drill-stand-in-secret-value-next"
    put_secret(root, "metrics_token", canary.encode("utf-8"))
    dry = rotate(root, "metrics_token", rotated.encode("utf-8"), apply=False)
    assert dry["applied"] is False
    assert not (root / "secrets" / "metrics_token.v2").exists()
    metadata = "\n".join(
        path.read_text(encoding="utf-8")
        for path in (root / "manifest.json", root / "audit.jsonl")
    )
    assert canary not in metadata
    assert rotated not in metadata
    real = tmp_path / "real"
    put_secret(real, "metrics_token", b"current-stand-in")
    with pytest.raises(CustodyError, match="drill stand-in"):
        rotate(real, "metrics_token", b"next-value", apply=True)


def test_notification_states_stay_split_and_feishu_does_not_connect(tmp_path, monkeypatch):
    def refuse_socket(*_args, **_kwargs):
        raise AssertionError("notification drill opened a socket")

    monkeypatch.setattr(socket, "socket", refuse_socket)
    unconfigured = rehearse("stand-in", DrillSink(kind="drill-memory", configured=False))
    failed = rehearse(
        "stand-in",
        DrillSink(kind="drill-memory", failure_message="sink rejected the drill"),
        fail=True,
    )
    captured = rehearse("stand-in", DrillSink(kind="drill-file", path=tmp_path / "drill.jsonl"))
    assert unconfigured["channel_configured"] is False
    assert unconfigured["delivered"] is False
    assert failed["channel_configured"] is True
    assert failed["delivered"] is False
    assert failed["failure"] == "sink rejected the drill"
    assert failed["trace_id"]
    assert captured["channel_configured"] is True
    assert captured["delivered"] is True
    assert captured["delivery_state"] == "drill_captured"
    assert captured["live_channel_reachable"] is False
    assert "不能说明通知渠道可达" in captured["note"]
    with pytest.raises(Exception, match="待确认"):
        deliver_feishu("stand-in", "https://open.feishu.cn/open-apis/bot/v2/hook/secret-token")
    log_sink = DrillSink(kind="drill-log", path=tmp_path / "drill.log")
    logged = rehearse("stand-in-body", log_sink)
    log_text = (tmp_path / "drill.log").read_text(encoding="utf-8")
    assert logged["delivered"] is True
    assert "stand-in-body" not in log_text
    assert logged["trace_id"] in log_text


def test_local_retention_window_is_not_long_term_and_drill_restores(tmp_path):
    for window in ("30d", "90d", "365d"):
        report = assess_configured_retention(
            backend="local-volume",
            offbox_uri="",
            prometheus_retention=window,
            jaeger_ttl="720h",
            backup_keep=7,
        )
        assert report["long_term_complete"] is False
        assert report["local_volume_30d_is_long_term_complete"] is False
    assert retention_gate(backend="local-volume", offbox_uri="", receipt=None) is False
    assert (
        retention_gate(
            backend="off-box",
            offbox_uri="s3://example-bucket/ecomflow",
            receipt={"drill": True, "backend": "off-box", "restore_verified": True},
        )
        is False
    )
    completed = subprocess.run(
        [sys.executable, "-m", "foundation.drills", "retention", "--workdir", str(tmp_path / "drill")],
        cwd=ROOT,
        env={**dict(**{k: v for k, v in __import__("os").environ.items()}), "PYTHONPATH": str(ROOT / "deploy")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    payload = json.loads(completed.stdout)
    assert payload["isolated_drill_ok"] is True
    assert payload["production_ready"] is False
    assert payload["long_term_storage_complete"] is False
    assert payload["retention"]["checksums_match"] is True
    assert payload["retention"]["second_database_created"] is False


def test_backup_drill_refuses_symlinks(tmp_path):
    source = tmp_path / "src"
    source.mkdir()
    (source / "note.txt").write_text("stand-in\n", encoding="utf-8")
    (source / "linked").symlink_to(source / "note.txt")
    completed = subprocess.run(
        ["bash", str(ROOT / "backend" / "scripts" / "backup.sh")],
        env={
            **__import__("os").environ,
            "DRILL": "1",
            "DRILL_SOURCE": str(source),
            "DEST": str(tmp_path / "dest"),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 3
    assert "symlink" in completed.stderr.lower()


def test_env_cannot_mark_feishu_connected():
    from foundation.readiness import foundation_report

    report = foundation_report(
        {
            "TLS_MODE": "mounted",
            "NOTIFY_CHANNEL_CONFIRMATION": "confirmed",
            "SECRET_CUSTODY_MODE": "file-mount",
            "RETENTION_BACKEND": "off-box",
            "RETENTION_OFFBOX_URI": "s3://user:secret@bucket.example/ecomflow",
        }
    )
    status = report["status"]
    assert status["notifications"]["connected"] is False
    assert status["notifications"]["live_sends_allowed"] is False
    assert status["retention"]["long_term_complete"] is False
    assert status["offbox_uri_redacted"] == "s3://bucket.example/ecomflow"
    assert "secret" not in status["offbox_uri_redacted"]
    assert any("环境变量不能" in item for item in report["errors"])


def test_compose_files_keep_self_signed_distinct_from_mounted_tls():
    dev_compose = (ROOT / "docker-compose.tls.yml").read_text(encoding="utf-8")
    dev_nginx = (ROOT / "frontend" / "nginx.tls.conf").read_text(encoding="utf-8")
    mounted = (ROOT / "deploy" / "Caddyfile.mounted").read_text(encoding="utf-8")
    production = (ROOT / "docker-compose.production.yml").read_text(encoding="utf-8")
    assert "dev.crt" in dev_nginx
    assert "not formal certificate acceptance" in dev_compose.lower() or "not formal acceptance" in dev_compose.lower()
    assert "tls /etc/ecomflow/tls/fullchain.pem /etc/ecomflow/tls/privkey.pem" in mounted
    assert "ssl_certificate /etc/nginx/certs/dev.crt" not in mounted
    assert ".local/certs" not in production


def test_all_drills_command_stays_isolated(tmp_path):
    completed = subprocess.run(
        [sys.executable, "-m", "foundation.drills", "all", "--workdir", str(tmp_path / "all")],
        cwd=ROOT,
        env={**__import__("os").environ, "PYTHONPATH": str(ROOT / "deploy")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    payload = json.loads(completed.stdout)
    assert payload["isolated_drill_ok"] is True
    assert payload["production_hardened"] is False
    assert payload["formal_tls_accepted"] is False
    assert payload["notifications_reachable"] is False
    assert payload["channel_confirmation"] == "待确认"
    assert "drill-stand-in-secret-value" not in completed.stdout
    drills_main(["tls", "--workdir", str(tmp_path / "tls-only")])
