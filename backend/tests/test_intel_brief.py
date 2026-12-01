"""build_brief wiring: effect stats must actually reach the rules (and never break them)."""
import asyncio
from datetime import datetime, timedelta, timezone

from app.intel import collect

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def _failed_task():
    return {
        "id": "t1", "sku_id": "sku1", "task_type": "main", "status": "FAILED",
        "qa_score": 7.48, "qa_feedback": "留白", "output_url": "/media/x.png",
        "retry_count": 1,
        "created_at": NOW - timedelta(minutes=40),
        "started_at": NOW - timedelta(minutes=39),
        "heartbeat_at": NOW - timedelta(minutes=38),
        "finished_at": NOW - timedelta(minutes=30),
    }


def _patch_rows(monkeypatch):
    async def fake_rows(session, workspace_id, *, now):
        return {"tasks": [_failed_task()], "skus": [], "releases": [], "collections": []}

    monkeypatch.setattr(collect, "load_rows", fake_rows)


def test_brief_applies_rule_penalty_from_effect(monkeypatch):
    _patch_rows(monkeypatch)

    async def fake_effect(session, *, workspace_id, days=7, limit=200, now=None):
        return {"by_rule": {"near_miss": {"applies": 6, "recovered": 0, "failed": 6,
                                          "recovery_rate": 0.0}}}

    monkeypatch.setattr(collect, "effect_report", fake_effect)
    brief = asyncio.run(collect.build_brief(object(), workspace_id="w", now=NOW))
    near = next(item for item in brief["suggestions"] if item["rule"] == "near_miss")
    assert near["severity"] == "medium"
    assert near["effect"]["downgraded"] is True


def test_brief_keeps_priority_when_effect_is_unavailable(monkeypatch):
    _patch_rows(monkeypatch)

    async def broken(session, **kwargs):
        raise RuntimeError("audit table missing")

    monkeypatch.setattr(collect, "effect_report", broken)
    brief = asyncio.run(collect.build_brief(object(), workspace_id="w", now=NOW))
    near = next(item for item in brief["suggestions"] if item["rule"] == "near_miss")
    assert near["severity"] == "high"
    assert "effect" not in near


def test_brief_still_returns_numbers_when_effect_is_empty(monkeypatch):
    _patch_rows(monkeypatch)

    async def empty(session, *, workspace_id, days=7, limit=200, now=None):
        return {"by_rule": {}}

    monkeypatch.setattr(collect, "effect_report", empty)
    brief = asyncio.run(collect.build_brief(object(), workspace_id="w", now=NOW))
    assert brief["throughput"]["failed"] == 1
    near = next(item for item in brief["suggestions"] if item["rule"] == "near_miss")
    assert near["severity"] == "high"
