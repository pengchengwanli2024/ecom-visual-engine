"""Isolated notification drills. A pass is not notification reachability."""

from __future__ import annotations

import importlib.util
import json
import socket
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "deploy"))

from foundation.notifications import (  # noqa: E402
    DrillSink,
    NotificationRefused,
    deliver_feishu,
    rehearse,
)
from foundation.readiness import (  # noqa: E402
    FORMAL_ACCEPTANCE,
    FOUNDATION_READY,
    LONG_TERM_COMPLETE,
    webhook_readiness,
)

_FORBIDDEN = ("通知已可达", "正式生产", "长期存储完成", "KF-QA", "一店一商品可运营")


def _load_alert_sink():
    spec = importlib.util.spec_from_file_location(
        "alert_sink_under_test",
        ROOT / "observability" / "alert_sink.py",
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_readiness_flags_are_constants():
    assert FORMAL_ACCEPTANCE is False
    assert FOUNDATION_READY is False
    assert LONG_TERM_COMPLETE is False
    text = "\n".join(
        path.read_text(encoding="utf-8")
        for path in (ROOT / "deploy" / "foundation").glob("*.py")
    )
    for flag in ("formal_acceptance", "foundation_ready", "long_term_complete"):
        assert f'"{flag}": True' not in text
        assert f"'{flag}': True" not in text


def test_webhook_hook_ignores_env_and_hides_urls():
    secret_url = "https://alerts.example.com/hook/stand-in-token-9f3c"
    digest_url = "https://hooks.example.com/digest/stand-in-token-9f3c"
    report = webhook_readiness(
        {
            "ALERT_WEBHOOK_URL": secret_url,
            "INTEL_DIGEST_WEBHOOK": digest_url,
            "NOTIFY_CHANNEL_CONFIRMATION": "confirmed",
            "NOTIFY_TRANSPORT": secret_url,
            "METRICS_TOKEN": "stand-in-metrics-token-9f3c",
        }
    )
    rendered = json.dumps(report, ensure_ascii=False)
    assert report["formal_acceptance"] is False
    assert report["foundation_ready"] is False
    assert report["long_term_complete"] is False
    assert report["notifications_reachable"] is False
    assert report["live_sends_allowed"] is False
    assert report["connected"] is False
    assert report["confirmation"] == "pending"
    assert report["env_confirmation_ignored"] is True
    assert report["alert_webhook_configured"] is True
    assert report["digest_webhook_configured"] is True
    assert report["configured_means_delivered"] is False
    assert report["digest_gate_is_notification_reachability"] is False
    assert report["notify_transport"] == "not-a-drill-transport"
    assert "stand-in-token-9f3c" not in rendered
    assert "stand-in-metrics-token-9f3c" not in rendered
    assert "alerts.example.com" not in rendered
    for phrase in _FORBIDDEN:
        assert phrase not in rendered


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
    assert "通道已配置不是消息已送达" in failed["note"]
    assert captured["channel_configured"] is True
    assert captured["delivered"] is False
    assert captured["drill_captured"] is True
    assert captured["delivery_state"] == "drill_captured"
    assert captured["live_channel_reachable"] is False
    assert "不是消息已送达" in captured["note"]
    with pytest.raises(NotificationRefused, match="待确认"):
        deliver_feishu("stand-in", "https://open.feishu.cn/open-apis/bot/v2/hook/secret-token")
    log_sink = DrillSink(kind="drill-log", path=tmp_path / "drill.log")
    logged = rehearse("stand-in-body", log_sink)
    log_text = (tmp_path / "drill.log").read_text(encoding="utf-8")
    assert logged["delivered"] is False
    assert logged["drill_captured"] is True
    assert "stand-in-body" not in log_text
    assert logged["trace_id"] in log_text
    with pytest.raises(NotificationRefused):
        DrillSink(kind="https://hooks.example.com/live")


def test_notify_drill_command_stays_inside_workdir(tmp_path):
    workdir = tmp_path / "drill"
    completed = subprocess.run(
        [sys.executable, "-m", "foundation.drills", "notify", "--workdir", str(workdir)],
        cwd=ROOT,
        env={**dict(**{k: v for k, v in __import__("os").environ.items()}), "PYTHONPATH": str(ROOT / "deploy")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    payload = json.loads(completed.stdout)
    assert payload["isolated_drill_ok"] is True
    assert payload["formal_acceptance"] is False
    assert payload["foundation_ready"] is False
    assert payload["long_term_complete"] is False
    assert payload["notifications_reachable"] is False
    assert payload["production_ready"] is False
    assert payload["notify"]["drill_delivered"] is False
    assert payload["notify"]["feishu_connected"] is False
    assert payload["notify"]["live_channel_reachable"] is False
    assert payload["webhook_readiness"]["configured_means_delivered"] is False
    assert "example.invalid" not in completed.stdout
    assert "drill-stand-in" not in completed.stdout
    assert "alerts.example.com" not in completed.stdout
    assert "hooks.example.com" not in completed.stdout
    for phrase in _FORBIDDEN:
        assert phrase not in completed.stdout
    assert (workdir / "notify" / "drill.jsonl").is_file()
    assert str(workdir) in payload["notify"]["file_sink"]


def test_alert_sink_record_is_local_capture_only(tmp_path, monkeypatch):
    module = _load_alert_sink()
    target = tmp_path / "alerts.jsonl"
    monkeypatch.setattr(module, "LOG", str(target))
    record = module.capture_record(
        {"alerts": [{"status": "firing", "labels": {"alertname": "Drill", "severity": "info"}}]}
    )
    rendered = json.dumps(record, ensure_ascii=False)
    assert record["external_delivery"] is False
    assert record["delivered"] is False
    assert record["channel_configured_means_delivered"] is False
    assert record["channel_confirmation"] == "pending"
    assert "不是消息已送达" in record["note"]
    assert "通道已配置也不是消息已送达" in record["note"]
    assert "验证告警送达" not in Path(module.__file__).read_text(encoding="utf-8")
    source = (ROOT / "observability" / "alert_sink.py").read_text(encoding="utf-8")
    assert "验证告警送达" not in source
    assert "不是消息已送达" in source
    for phrase in _FORBIDDEN:
        assert phrase not in rendered
