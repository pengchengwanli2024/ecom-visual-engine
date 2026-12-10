"""Digest delivery: fail closed, never pretend a push happened."""
import asyncio
import hashlib
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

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


TARGET = digest.DeliveryTarget("https://hooks.example.com/x", "operations", "approved-v1", "test-token", 3)


def test_payload_carries_markdown_and_counts():
    payload = digest.build_payload(SAMPLE, "attempt", TARGET.channel_ref)
    assert payload["text"].startswith("# 运营简报")
    assert payload["summary"]["completed"] == 3
    assert payload["delivery_id"] == "attempt"
    assert payload["report_id"] == "rep-1"
    assert payload["channel_ref"] == "operations"


def test_report_dict_handles_orm_like_objects():
    row = SimpleNamespace(
        id="rep-2", window_hours=24, markdown="# x", summary_json={"completed": 1},
        generated_at=datetime(2026, 12, 1, 8, tzinfo=timezone.utc),
    )
    report = digest.report_dict(row)
    assert report["id"] == "rep-2"
    assert report["generated_at"].startswith("2026-12-01T08:00:00")
    assert report["summary"] == {"completed": 1}


def test_webhook_scheme_rules():
    assert digest.check_webhook("https://hooks.example.com/x") is None
    assert digest.check_webhook("http://127.0.0.1:9000/hook") is None
    assert digest.check_webhook("http://127.0.0.1:9000/hook", production=True) == "intel_digest_webhook_https_required"
    assert digest.check_webhook("http://hooks.example.com/x") == "intel_digest_webhook_https_required"
    assert digest.check_webhook("ftp://hooks.example.com/x") == "intel_digest_webhook_invalid"
    assert digest.check_webhook("https://") == "intel_digest_webhook_invalid"
    assert digest.check_webhook("https://[invalid") == "intel_digest_webhook_invalid"


def test_target_requires_workspace_authorization(monkeypatch):
    settings = SimpleNamespace(
        app_env="production",
        intel_digest_delivery_enabled=True,
        intel_digest_webhook="",
        intel_digest_token="test-token",
        intel_digest_timeout_seconds=3,
        intel_digest_workspace_id="owner",
        intel_digest_channel_ref="operations",
        intel_digest_authorization_version="",
    )
    monkeypatch.setattr(digest, "get_settings", lambda: settings)
    assert digest.configured_target("owner") == (None, "intel_digest_webhook_not_configured")
    settings.intel_digest_webhook = "https://hooks.example.com/x"
    assert digest.configured_target("owner") == (None, "intel_digest_authorization_missing")
    settings.intel_digest_authorization_version = "approved-v1"
    assert digest.configured_target("second") == (None, "intel_digest_workspace_not_authorized")
    assert digest.configured_target("owner") == (TARGET, None)
    settings.intel_digest_delivery_enabled = False
    assert digest.configured_target("owner") == (None, "intel_digest_delivery_paused")


def receipt(**overrides):
    return json.dumps({
        "status": "delivered", "report_id": "rep-1", "delivery_id": "attempt",
        "receipt_id": "channel-123", "channel_ref": TARGET.channel_ref, **overrides,
    }).encode()


def test_verified_push_records_source_and_authenticates_without_exposing_the_token():
    received = receipt()

    async def sender(url, payload, headers, timeout):
        assert url == TARGET.url
        assert payload["report_id"] == "rep-1"
        assert payload["delivery_id"] == headers["Idempotency-Key"] == "attempt"
        assert headers["Authorization"] == "Bearer test-token"
        assert timeout == 3
        return 200, received

    result = asyncio.run(digest.push_digest(SAMPLE, "attempt", TARGET, sender=sender))
    assert result == {
        "status": "sent", "http_status": 200, "message_delivered": True,
        "receipt_id": "channel-123", "receipt_sha256": hashlib.sha256(received).hexdigest(),
    }


@pytest.mark.parametrize(("status", "body", "expected"), [
    (202, receipt(), "unknown"),
    (204, b"", "unknown"),
    (200, receipt(delivery_id="other"), "unknown"),
    (200, receipt(report_id="other"), "unknown"),
    (200, receipt(channel_ref="other"), "unknown"),
    (200, receipt(receipt_id="bad id"), "unknown"),
    (422, receipt(status="rejected"), "failed"),
    (503, receipt(status="rejected"), "unknown"),
    (500, b"internal failure", "unknown"),
])
def test_success_requires_a_final_matching_receipt(status, body, expected):
    async def sender(url, payload, headers, timeout):
        return status, body

    result = asyncio.run(digest.push_digest(SAMPLE, "attempt", TARGET, sender=sender))
    assert result["status"] == expected
    assert result["http_status"] == status
    assert result["message_delivered"] is False
    assert "detail" not in result


def test_network_error_is_uncertain_and_hides_raw_exception():
    async def sender(url, payload, headers, timeout):
        raise TimeoutError("test-token")

    assert asyncio.run(digest.push_digest(SAMPLE, "attempt", TARGET, sender=sender)) == {
        "status": "unknown", "reason": "delivery_uncertain", "message_delivered": False,
    }


def test_interrupted_and_legacy_deliveries_do_not_become_sendable():
    now = datetime.now(timezone.utc)
    pending = {
        "status": "sending", "delivery_id": "attempt", "message_delivered": False,
        "result_due_at": (now + timedelta(seconds=5)).isoformat(),
    }
    assert digest.public_delivery(pending, now)["status"] == "sending"
    assert digest.public_delivery(pending, now + timedelta(seconds=6))["reason"] == "delivery_interrupted"
    for legacy in ({"status": "sent", "http_status": 204}, {"status": "failed", "reason": "http_error"}):
        assert digest.public_delivery(legacy, now)["reason"] == "legacy_receipt_unverified"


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


READY_COMMERCE = {
    "status": "READY",
    "store": {"platform": "ozon", "store_ref": "seller-a"},
    "totals": {"net_revenue": "170.00"},
}
SELLER_A = {"workspace_id": "w", "platform": "ozon", "store_ref": "seller-a"}
SENT_DELIVERY = {"status": "sent", "receipt_id": "first", "receipt_sha256": "a" * 64, "delivery_id": "old"}


def test_create_report_serializes_snapshot_source_times_in_saved_advice(monkeypatch):
    from app.intel import collect

    observed = datetime(2026, 12, 8, 22, tzinfo=timezone.utc)
    brief = {
        "commerce": READY_COMMERCE,
        "suggestions": [{
            "id": "stock_out:SKU-1",
            "title": "SKU-1 已缺货",
            "evidence": {"snapshot_sources": {"sales": {"observed_at": observed}}},
        }],
    }

    class Session:
        def add(self, report):
            self.report = report

        async def commit(self):
            self.saved_payload = json.loads(json.dumps(self.report.payload_json))

        async def refresh(self, _report):
            pass

    async def build_brief(*_args, **_kwargs):
        return brief

    monkeypatch.setattr(collect, "build_brief", build_brief)
    session = Session()
    report = asyncio.run(collect.create_report(session, workspace_id="w", window_hours=24, created_by="u"))
    source = session.saved_payload["brief"]["suggestions"][0]["evidence"]["snapshot_sources"]["sales"]
    assert source["observed_at"] == observed.isoformat()
    assert report.payload_json["brief"]["commerce"]["store"] == READY_COMMERCE["store"]
    assert "SKU-1 已缺货" in report.markdown


@pytest.mark.parametrize(("commerce", "scopes", "stored", "force", "reason"), [
    (READY_COMMERCE, [], None, False, "intel_digest_store_not_authorized"),
    (READY_COMMERCE, [
        {**SELLER_A, "workspace_id": "other"},
        {**SELLER_A, "platform": "amazon"},
        {**SELLER_A, "store_ref": "seller-b"},
    ], None, False, "intel_digest_store_not_authorized"),
    (READY_COMMERCE, [], SENT_DELIVERY, True, "intel_digest_store_not_authorized"),
    (READY_COMMERCE, [], SENT_DELIVERY, False, None),
    (READY_COMMERCE, [SELLER_A], None, False, None),
    ({"status": "READY", "totals": {"net_revenue": "170.00"}}, [SELLER_A], None, False,
     "intel_digest_store_unverified"),
    ({"status": "HOLD", "missing": ["sales_snapshot", "inventory_snapshot"]}, [], None, False, None),
    (None, [], None, False, None),
])
def test_saved_commerce_digest_revalidates_store_scope_before_transport(
    monkeypatch, commerce, scopes, stored, force, reason,
):
    from app.commerce import collection_service
    from app.intel import collect

    brief = {"commerce": commerce}
    payload = {"brief": brief}
    if stored:
        payload["delivery"] = stored
    row = SimpleNamespace(id="rep-1", payload_json=payload, generated_at=None, restore_held_at=None,
                          window_hours=24, markdown=collect.render_markdown(brief), summary_json={})
    original_markdown = row.markdown
    calls = []
    audit = []

    class Session:
        def add(self, event):
            audit.append(event)

        async def commit(self):
            pass

        async def rollback(self):
            pass

    async def fake_get(*_args, **_kwargs):
        return row

    async def fake_push(report, delivery_id, _target):
        calls.append(report["markdown"])
        return {"status": "sent", "receipt_id": "new", "receipt_sha256": "b" * 64, "message_delivered": True}

    monkeypatch.setattr(collect, "get_report", fake_get)
    monkeypatch.setattr(digest, "push_digest", fake_push)
    monkeypatch.setattr(digest, "configured_target", lambda _: (TARGET, None))
    monkeypatch.setattr(collection_service, "get_settings", lambda: SimpleNamespace(
        commerce_data_gateway_scopes=json.dumps(scopes),
    ))
    result = asyncio.run(collect.push_report_digest(
        Session(), "rep-1", workspace_id="w", actor_id="u", actor_role="editor",
        force=force, expected_delivery_id=stored["delivery_id"] if force else None,
    ))
    assert row.payload_json["brief"] == brief
    assert row.markdown == original_markdown
    if reason:
        assert calls == []
        assert result["delivery"] == {"status": "skipped", "reason": reason, "message_delivered": False}
        assert len(audit) == 1
        assert audit[0].status_code == 409
        if stored:
            assert row.payload_json["delivery"] == stored
    elif stored:
        assert calls == []
        assert result["already_sent"] is True
        assert result["delivery"] == stored
    else:
        assert calls == [original_markdown]
        assert result["message_delivered"] is True


@pytest.mark.parametrize(("stored", "expected_id", "force", "restored", "provider_calls", "reason"), [
    (SENT_DELIVERY, None, False, False, 0, None),
    (SENT_DELIVERY, "old", True, False, 1, None),
    (SENT_DELIVERY, "stale", True, False, 0, None),
    ({"status": "unknown", "delivery_id": "old"}, "old", True, False, 0, None),
    ({"status": "failed", "receipt_id": "reject", "delivery_id": "old"}, "old", False, False, 1, None),
    (None, None, False, True, 0, "intel_digest_restored_report_held"),
    (SENT_DELIVERY, "old", True, True, 0, "intel_digest_restored_report_held"),
    (SENT_DELIVERY, None, False, True, 0, None),
    ({"status": "failed", "receipt_id": "reject", "delivery_id": "old"}, "old", False, True, 0,
     "intel_digest_restored_report_held"),
])
def test_retry_and_force_use_current_delivery_and_reserve_before_network(
    monkeypatch, stored, expected_id, force, restored, provider_calls, reason,
):
    from app.intel import collect

    held_at = datetime(2026, 12, 9, 2, tzinfo=timezone.utc) if restored else None
    row = SimpleNamespace(id="rep-1", payload_json={"delivery": stored}, generated_at=None, restore_held_at=held_at,
                          window_hours=24, markdown="# x", summary_json={})
    calls = []

    class Session:
        count = 0

        def add(self, _row):
            pass

        async def commit(self):
            self.count += 1

        async def rollback(self):
            pass

    session = Session()

    async def fake_get(_session, report_id, *, workspace_id, lock=False):
        assert report_id == "rep-1" and workspace_id == "w" and lock
        return row

    async def fake_push(report, delivery_id, target):
        assert session.count == 1
        assert row.payload_json["delivery"]["status"] == "sending"
        assert row.payload_json["delivery"]["delivery_id"] == delivery_id
        calls.append(delivery_id)
        return {"status": "sent", "receipt_id": "second", "receipt_sha256": "b" * 64, "message_delivered": True}

    monkeypatch.setattr(collect, "get_report", fake_get)
    monkeypatch.setattr(digest, "push_digest", fake_push)
    monkeypatch.setattr(digest, "configured_target", lambda _: (TARGET, None))
    result = asyncio.run(collect.push_report_digest(
        session, "rep-1", workspace_id="w", actor_id="u", actor_role="editor",
        force=force, expected_delivery_id=expected_id,
    ))
    assert len(calls) == provider_calls
    if reason:
        assert result["delivery"] == {"status": "skipped", "reason": reason, "message_delivered": False}
        assert row.payload_json["delivery"] == stored
        assert session.count == 1
    if restored and stored == SENT_DELIVERY and not force:
        assert result["already_sent"] is True and result["delivery"] == stored
    if calls:
        assert result["delivery"]["status"] == "sent"
        assert result["delivery"]["receipt_id"] == "second"
        assert session.count == 2
        assert result["message_delivered"] is True
        if force:
            assert row.payload_json["last_delivered"] == stored
