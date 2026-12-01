"""Digest delivery: fail closed, never pretend a push happened."""
import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.intel import digest
from app.intel.routes import router as intel_router
from app.database import get_db_session

SAMPLE = {
    "id": "rep-1",
    "generated_at": "2026-12-01T08:00:00+00:00",
    "window_hours": 24,
    "markdown": "# 运营简报\n\n完成 3 / 失败 1",
    "summary": {"completed": 3, "failed": 1, "pass_rate": 0.75, "suggestions": 2, "high": 1},
}


class Settings:
    intel_digest_webhook = ""
    intel_digest_token = ""
    intel_digest_timeout_seconds = 10


@pytest.fixture(autouse=True)
def stub_settings(monkeypatch):
    monkeypatch.setattr(digest, "get_settings", lambda: Settings())


def test_payload_carries_markdown_and_counts():
    payload = digest.build_payload(SAMPLE)
    assert payload["text"].startswith("# 运营简报")
    assert payload["summary"]["completed"] == 3
    assert payload["report_id"] == "rep-1"
    assert payload["title"]


def test_report_dict_handles_orm_like_objects():
    class Row:
        id = "rep-2"
        window_hours = 24
        markdown = "# x"
        summary_json = {"completed": 1}

        class _Stamp:
            def isoformat(self):
                return "2026-12-01T08:00:00+00:00"

        generated_at = _Stamp()

    row = digest.report_dict(Row())
    assert row["id"] == "rep-2"
    assert row["generated_at"].startswith("2026-12-01")
    assert row["summary"] == {"completed": 1}


def test_webhook_scheme_rules():
    assert digest.check_webhook("https://hooks.example.com/x") is None
    assert digest.check_webhook("http://127.0.0.1:9000/hook") is None
    assert digest.check_webhook("http://hooks.example.com/x") == "intel_digest_webhook_https_required"
    assert digest.check_webhook("ftp://hooks.example.com/x") == "intel_digest_webhook_invalid"
    assert digest.check_webhook("https://") == "intel_digest_webhook_invalid"


def test_unconfigured_push_is_skipped_not_silent_success():
    result = asyncio.run(digest.push_digest(SAMPLE))
    assert result == {"status": "skipped", "reason": "intel_digest_webhook_not_configured"}


def test_insecure_webhook_is_refused_before_any_network_call():
    async def boom(url, payload, headers):
        raise AssertionError("must not be called")

    result = asyncio.run(digest.push_digest(
        SAMPLE, webhook="http://hooks.example.com/x", sender=boom))
    assert result["status"] == "failed"
    assert result["reason"] == "intel_digest_webhook_https_required"


def test_successful_push_records_status():
    seen = {}

    async def sender(url, payload, headers):
        seen["url"] = url
        seen["payload"] = payload
        return 200, "ok"

    result = asyncio.run(digest.push_digest(
        SAMPLE, webhook="https://hooks.example.com/x", sender=sender))
    assert result == {"status": "sent", "http_status": 200}
    assert seen["payload"]["report_id"] == "rep-1"


def test_http_error_is_reported_with_status_and_body():
    async def sender(url, payload, headers):
        return 500, "boom"

    result = asyncio.run(digest.push_digest(
        SAMPLE, webhook="https://hooks.example.com/x", sender=sender))
    assert result["status"] == "failed"
    assert result["reason"] == "http_error"
    assert result["http_status"] == 500
    assert result["detail"] == "boom"


def test_network_error_never_raises():
    async def sender(url, payload, headers):
        raise TimeoutError("timed out")

    result = asyncio.run(digest.push_digest(
        SAMPLE, webhook="https://hooks.example.com/x", sender=sender))
    assert result["status"] == "failed"
    assert result["reason"] == "delivery_error"


def test_token_becomes_bearer_header(monkeypatch):
    class WithToken(Settings):
        intel_digest_token = "secret-token"

    monkeypatch.setattr(digest, "get_settings", lambda: WithToken())
    captured = {}

    async def sender(url, payload, headers):
        captured.update(headers)
        return 204, ""

    asyncio.run(digest.push_digest(SAMPLE, webhook="https://hooks.example.com/x", sender=sender))
    assert captured["Authorization"] == "Bearer secret-token"


# --------------------------------------------------------------------- route
def _client(monkeypatch, result):
    from app.intel import routes as intel_routes

    async def fake_push(session, report_id, **kwargs):
        return result

    monkeypatch.setattr(intel_routes.collect, "push_report_digest", fake_push)
    app = FastAPI()
    app.include_router(intel_router)
    app.dependency_overrides[get_db_session] = lambda: object()
    return TestClient(app)


def test_push_route_returns_delivery(monkeypatch):
    client = _client(monkeypatch, {"ok": True, "report_id": "rep-1",
                                   "delivery": {"status": "sent", "http_status": 200}})
    response = client.post("/api/intel/reports/rep-1/push")
    assert response.status_code == 200
    assert response.json()["delivery"]["status"] == "sent"


def test_push_route_surfaces_skipped(monkeypatch):
    client = _client(monkeypatch, {"ok": False, "report_id": "rep-1",
                                   "delivery": {"status": "skipped",
                                                "reason": "intel_digest_webhook_not_configured"}})
    body = client.post("/api/intel/reports/rep-1/push").json()
    assert body["ok"] is False
    assert body["delivery"]["reason"].endswith("not_configured")


def test_push_unknown_report_is_404(monkeypatch):
    client = _client(monkeypatch, None)
    response = client.post("/api/intel/reports/nope/push")
    assert response.status_code == 404
    assert response.json()["detail"] == "intel_report_not_found"

def test_already_sent_report_is_not_pushed_twice(monkeypatch):
    from app.intel import collect

    class Report:
        id = "rep-1"
        payload_json = {"delivery": {"status": "sent", "http_status": 200}}

    pushed = []

    async def fake_get(session, report_id, *, workspace_id):
        return Report()

    async def fake_push(report, **kwargs):
        pushed.append(report)
        return {"status": "sent"}

    monkeypatch.setattr(collect, "get_report", fake_get)
    monkeypatch.setattr(collect.digest, "push_digest", fake_push)
    result = asyncio.run(collect.push_report_digest(
        object(), "rep-1", workspace_id="w", actor_id="u", actor_role="editor"))
    assert result["already_sent"] is True
    assert pushed == []


def test_force_resends_an_already_sent_report(monkeypatch):
    from app.intel import collect

    class Report:
        id = "rep-1"
        payload_json = {"delivery": {"status": "sent", "http_status": 200}}
        generated_at = None
        window_hours = 24
        markdown = "# x"
        summary_json = {}

    pushed = []

    class Session:
        def add(self, _row):
            pass

        async def commit(self):
            pass

    async def fake_get(session, report_id, *, workspace_id):
        return Report()

    async def fake_push(report, **kwargs):
        pushed.append(report)
        return {"status": "sent", "http_status": 200}

    monkeypatch.setattr(collect, "get_report", fake_get)
    monkeypatch.setattr(collect.digest, "push_digest", fake_push)
    result = asyncio.run(collect.push_report_digest(
        Session(), "rep-1", workspace_id="w", actor_id="u", actor_role="editor", force=True))
    assert result["already_sent"] is False
    assert result["delivery"]["status"] == "sent"
    assert len(pushed) == 1
