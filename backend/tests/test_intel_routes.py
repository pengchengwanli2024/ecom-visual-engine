"""Operations intelligence: HTTP contract (router mounted standalone)."""
from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.database import get_db_session
from app.intel import actions, routes as intel_routes

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def brief_payload():
    return {
        "generated_at": NOW.isoformat(),
        "window_hours": 24,
        "workspace_id": "workspace_default",
        "throughput": {"completed": 3, "failed": 1, "in_flight": 0, "pass_rate": 0.75, "avg_score": 8.4},
        "quality": {"scored": 3, "below_threshold": 1, "avg_score": 8.4, "threshold": 7.5,
                    "near_miss": 1, "top_feedback": [{"keyword": "留白", "count": 2}]},
        "queue": {"pending": 0, "rendering": 0, "stalled": 0, "oldest_pending_minutes": None},
        "release": {"frozen": 0, "approved": 0, "confirmed": 0, "simulated": 0,
                    "unknown": 0, "rejected": 0, "stale_frozen": 0},
        "collection": {"running": 0, "failed": 0, "stalled": 0},
        "data_gaps": {"skus_without_source_images": 0, "tasks_without_score": 0},
        "suggestions": [{
            "id": "near_miss:sku1", "rule": "near_miss", "severity": "high",
            "title": "差 0.02 分", "detail": "可救", "evidence": {"sku_id": "sku1"},
            "action": {"type": "retry_tasks", "params": {"task_ids": ["t1"]}},
            "impact": "回收 1 个成品", "auto_applicable": True,
        }],
    }


@pytest.fixture
def client(monkeypatch):
    app = FastAPI()
    app.include_router(intel_routes.router)
    app.dependency_overrides[get_db_session] = lambda: object()
    return TestClient(app)


def test_brief_returns_snapshot_and_suggestions(client, monkeypatch):
    async def fake_brief(session, *, workspace_id, window_hours=24, now=None):
        payload = brief_payload()
        payload["workspace_id"] = workspace_id
        return payload

    monkeypatch.setattr(intel_routes.collect, "build_brief", fake_brief)
    response = client.get("/api/intel/brief")
    assert response.status_code == 200
    body = response.json()
    assert body["throughput"]["pass_rate"] == 0.75
    assert body["suggestions"][0]["id"] == "near_miss:sku1"


def test_window_hours_is_validated(client):
    assert client.get("/api/intel/brief?window_hours=0").status_code == 422
    assert client.get("/api/intel/brief?window_hours=999").status_code == 422


def test_suggestions_endpoint_returns_items(client, monkeypatch):
    async def fake_brief(session, *, workspace_id, window_hours=24, now=None):
        return brief_payload()

    monkeypatch.setattr(intel_routes.collect, "build_brief", fake_brief)
    body = client.get("/api/intel/suggestions").json()
    assert body["items"][0]["rule"] == "near_miss"


def test_apply_returns_audit_id(client, monkeypatch):
    async def fake_apply(session, suggestion_id, **kwargs):
        return {"ok": True, "suggestion_id": suggestion_id, "action": {"type": "retry_tasks"},
                "result": {"retried": ["t1"], "skipped": []}, "audit_id": "audit-1"}

    monkeypatch.setattr(intel_routes.collect, "apply_suggestion", fake_apply)
    response = client.post("/api/intel/suggestions/near_miss:sku1/apply")
    assert response.status_code == 200
    assert response.json()["audit_id"] == "audit-1"


def test_apply_reports_stale_suggestion_as_conflict(client, monkeypatch):
    async def stale(session, suggestion_id, **kwargs):
        raise actions.ActionError("intel_suggestion_stale", 409, "建议已失效")

    monkeypatch.setattr(intel_routes.collect, "apply_suggestion", stale)
    response = client.post("/api/intel/suggestions/near_miss:sku1/apply")
    assert response.status_code == 409
    assert response.json()["detail"] == "建议已失效"


def test_apply_rejects_action_that_needs_a_human(client, monkeypatch):
    async def manual(session, suggestion_id, **kwargs):
        actions.validate(None)

    monkeypatch.setattr(intel_routes.collect, "apply_suggestion", manual)
    response = client.post("/api/intel/suggestions/stalled_queue/apply")
    assert response.status_code == 409


def test_reports_list_is_paginated(client, monkeypatch):
    class Row:
        id = "rep-1"
        generated_at = NOW
        restore_held_at = NOW
        window_hours = 24
        created_by = "user_1"
        summary_json = {"completed": 3}
        payload_json = {"delivery": {
            "status": "sent", "http_status": 200,
            "delivery_id": "delivery-1", "receipt_id": "receipt-1", "receipt_sha256": "a" * 64,
        }}

    async def fake_list(session, *, workspace_id, limit):
        return [Row()] if limit == 20 else []

    monkeypatch.setattr(intel_routes.collect, "list_reports", fake_list)
    body = client.get("/api/intel/reports").json()
    assert body["items"][0]["id"] == "rep-1"
    assert body["items"][0]["already_sent"] is True
    assert body["items"][0]["delivery"]["status"] == "sent"
    assert body["items"][0]["restore_held_at"] == NOW.isoformat()
    assert client.get("/api/intel/reports?limit=1").json()["items"] == []


def test_report_create_returns_markdown(client, monkeypatch):
    class Row:
        id = "rep-2"
        generated_at = NOW
        window_hours = 24
        markdown = "# 运营简报"
        summary_json = {"completed": 3}

    async def fake_create(session, *, workspace_id, window_hours, created_by):
        return Row()

    monkeypatch.setattr(intel_routes.collect, "create_report", fake_create)
    response = client.post("/api/intel/reports", json={"window_hours": 24})
    assert response.status_code == 201
    assert response.json()["markdown"].startswith("# 运营简报")


def test_unknown_report_is_404(client, monkeypatch):
    async def none(session, report_id, *, workspace_id):
        return None

    monkeypatch.setattr(intel_routes.collect, "get_report", none)
    response = client.get("/api/intel/reports/missing")
    assert response.status_code == 404
    assert response.json()["detail"] == "intel_report_not_found"
