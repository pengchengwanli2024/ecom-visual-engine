"""Effect backflow: did the advice actually recover anything?"""
import asyncio
from datetime import datetime, timezone

from app.intel.effect import classify, summarize_effect

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def test_classify_outcomes():
    assert classify({"status": "COMPLETED", "qa_score": 8.0}, 7.5) == "recovered"
    assert classify({"status": "COMPLETED", "qa_score": 6.0}, 7.5) == "failed"
    assert classify({"status": "COMPLETED", "qa_score": None}, 7.5) == "failed"
    assert classify({"status": "FAILED", "qa_score": 6.0}, 7.5) == "failed"
    assert classify({"status": "TIMED_OUT", "qa_score": None}, 7.5) == "failed"
    assert classify({"status": "RENDERING", "qa_score": None}, 7.5) == "in_flight"
    assert classify({"status": "PENDING", "qa_score": None}, 7.5) == "in_flight"
    assert classify(None, 7.5) == "unknown"


def test_summary_counts_and_rate():
    applies = [{"id": "a1", "suggestion_id": "near_miss:sku1", "rule": "near_miss",
                "applied_at": NOW.isoformat(), "task_ids": ["t1", "t2", "t3", "t4"]}]
    tasks = {
        "t1": {"status": "COMPLETED", "qa_score": 8.4},
        "t2": {"status": "COMPLETED", "qa_score": 7.9},
        "t3": {"status": "COMPLETED", "qa_score": 6.0},
        "t4": {"status": "RENDERING", "qa_score": None},
    }
    report = summarize_effect(applies, tasks, threshold=7.5, days=7, now=NOW)
    totals = report["totals"]
    assert totals["applies"] == 1
    assert totals["tasks"] == 4
    assert totals["recovered"] == 2
    assert totals["failed"] == 1
    assert totals["in_flight"] == 1
    # 未完成的不算进分母，避免「刚点完就判定失败」
    assert totals["recovery_rate"] == round(2 / 3, 4)


def test_missing_tasks_are_unknown_not_failed():
    applies = [{"id": "a1", "suggestion_id": "near_miss:sku1", "rule": "near_miss",
                "task_ids": ["gone"]}]
    report = summarize_effect(applies, {}, threshold=7.5, days=7, now=NOW)
    assert report["totals"]["unknown"] == 1
    assert report["totals"]["failed"] == 0
    assert report["totals"]["recovery_rate"] is None


def test_by_rule_groups_applies():
    applies = [
        {"id": "a1", "suggestion_id": "near_miss:sku1", "rule": "near_miss", "task_ids": ["t1"]},
        {"id": "a2", "suggestion_id": "retry_failed:sku2", "rule": "retry_failed", "task_ids": ["t2"]},
    ]
    tasks = {"t1": {"status": "COMPLETED", "qa_score": 9.0},
             "t2": {"status": "FAILED", "qa_score": 5.0}}
    report = summarize_effect(applies, tasks, threshold=7.5, days=7, now=NOW)
    assert report["by_rule"]["near_miss"]["recovered"] == 1
    assert report["by_rule"]["retry_failed"]["failed"] == 1
    assert report["totals"]["recovery_rate"] == 0.5


def test_empty_history_is_not_an_error():
    report = summarize_effect([], {}, threshold=7.5, days=7, now=NOW)
    assert report["totals"]["applies"] == 0
    assert report["totals"]["recovery_rate"] is None
    assert report["by_rule"] == {}


def test_route_returns_report(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.database import get_db_session
    from app.intel import routes as intel_routes

    async def fake_effect(session, *, workspace_id, days=7, limit=200):
        assert days == 7
        return {"totals": {"applies": 1, "recovered": 2, "recovery_rate": 0.66}, "by_rule": {}}

    monkeypatch.setattr(intel_routes.collect, "effect_report", fake_effect)
    app = FastAPI()
    app.include_router(intel_routes.router)
    app.dependency_overrides[get_db_session] = lambda: object()
    response = TestClient(app).get("/api/intel/effect")
    assert response.status_code == 200
    assert response.json()["totals"]["recovered"] == 2


def test_route_validates_window(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.database import get_db_session
    from app.intel import routes as intel_routes

    app = FastAPI()
    app.include_router(intel_routes.router)
    app.dependency_overrides[get_db_session] = lambda: object()
    client = TestClient(app)
    assert client.get("/api/intel/effect?days=0").status_code == 422
    assert client.get("/api/intel/effect?days=400").status_code == 422
