"""M6 Acceptance & Regression Tests: 5-Platform Support, Autonomous Ops RBAC, Four-Eyes & Fail-Closed Guardrails."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from app.agent.tools import TOOLS as AGENT_TOOL_REGISTRY
from app.commerce import listing_routes
from app.commerce.listing_preparation import prepare_five_platform_drafts
from app.commerce.listing_routes import PreflightBody, preflight as legacy_ozon_preflight
from app.commerce.platform_adapters import FIVE_PLATFORMS, preflight_platform_draft
from app.database import get_db_session
from app.intel import autonomous, autonomous_routes
from app.workbench.authz import required_write_role, role_allows
from app.workbench.extras import default_document
from app.workbench.workspaces import (
    DEFAULT_WORKSPACE_ID,
    reset_workspace_context,
    set_workspace_context,
)


class _DummySession:
    async def scalars(self, _stmt: Any) -> list[Any]:
        return []

    async def execute(self, _stmt: Any) -> Any:
        return SimpleNamespace(scalars=lambda: [])

    async def commit(self) -> None:
        return None


def _run(coro: Any) -> Any:
    return asyncio.run(coro)


def test_five_platforms_adapters_listing_preparation_and_ozon_preflight_preserved() -> None:
    assert FIVE_PLATFORMS == ("amazon", "tiktok", "ozon", "mercadolibre", "independent")

    # 1. Fail-closed HOLD on missing required params across all 5 platforms
    for plat in FIVE_PLATFORMS:
        hold_res = preflight_platform_draft(plat, {})
        assert hold_res["ok"] is False
        assert hold_res["status"] == "HOLD"
        assert hold_res["marketplace_writes"] is False
        assert {"sku_code", "title", "price", "currency", "images"}.issubset(
            set(hold_res["missing"])
        )

    # 2. Complete drafts across all 5 platforms via listing_preparation.prepare_five_platform_drafts
    bundles = prepare_five_platform_drafts(
        sku_id="sku-5p-1",
        sku_code="KJF-5P-01",
        product_name="无线便携研磨咖啡机",
        images=["https://cdn.example.com/hero.jpg"],
        price="39.90",
        currency="USD",
        selling_points=["36档CNC精调", "40小时续航"],
        extra_by_platform={
            "ozon": {
                "currency": "RUB",
                "description_category_id": 100,
                "type_id": 200,
            }
        },
    )
    assert [b["platform"] for b in bundles] == list(FIVE_PLATFORMS)
    for b in bundles:
        assert b["preflight"]["ok"] is True
        assert b["preflight"]["status"] == "READY_FOR_REVIEW"
        assert b["preflight"]["mode"] == "SIMULATED"
        assert b["preflight"]["marketplace_writes"] is False

    # 3. Legacy Ozon-strict /api/commerce/listing/preflight remains strictly Ozon-only
    req = SimpleNamespace(
        state=SimpleNamespace(workspace_id=DEFAULT_WORKSPACE_ID, workbench_user={"id": "u-1"})
    )
    for non_ozon in ("amazon", "tiktok", "mercadolibre", "independent"):
        res = _run(legacy_ozon_preflight(PreflightBody(platform=non_ozon, draft={}), req))
        assert res["ok"] is False
        assert res["errors"] == ["listing_publisher_platform_unsupported"]

    # 4. Agent MCP commerce.platform_preflight covers all 5 platforms
    tool = AGENT_TOOL_REGISTRY["commerce.platform_preflight"]
    for plat in FIVE_PLATFORMS:
        draft = {
            "sku": "KJF-5P-01",
            "title": "Portable Espresso Grinder",
            "price": "29.99",
            "currency": "RUB" if plat == "ozon" else "USD",
            "images": ["https://cdn.example.com/hero.jpg"],
        }
        if plat == "ozon":
            draft.update(
                {"offer_id": "KJF-5P-01", "description_category_id": 1, "type_id": 2}
            )
        out = tool.handler({"platform": plat, "draft": draft})
        assert out["ok"] is True
        assert out["platform"] == plat
        assert out["marketplace_writes"] is False


def test_autonomous_authz_policy_admin_and_four_eyes_approval(monkeypatch) -> None:
    assert required_write_role("PUT", "/api/intel/autonomous/policy") == "admin"
    assert required_write_role("POST", "/api/intel/autonomous/decisions/d1/approve") == "reviewer"
    assert required_write_role("POST", "/api/intel/autonomous/decisions/d1/reject") == "reviewer"
    assert required_write_role("POST", "/api/intel/autonomous/sweep") == "editor"

    docs: dict[str, dict[str, Any]] = {DEFAULT_WORKSPACE_ID: default_document()}
    monkeypatch.setattr(
        autonomous, "_load_doc_for_workspace", lambda ws: docs.setdefault(ws, default_document())
    )
    monkeypatch.setattr(
        autonomous, "_save_doc_for_workspace", lambda ws, doc: docs.__setitem__(ws, doc)
    )

    # Seed workspace inputs with 1 valid SKU that produces L2 listing_drafts
    async def fake_inputs(_session: Any, _ws: str) -> dict[str, Any]:
        return {
            "skus": [
                {
                    "id": "sku-fe-1",
                    "sku_code": "FE-01",
                    "product_name": "钛金属手冲壶",
                    "source_images": ["https://cdn.example.com/kettle.jpg"],
                    "cost_profile": {
                        "currency": "USD",
                        "price": 59.0,
                        "purchase_cost": 12.0,
                        "domestic_shipping": 2.0,
                        "packaging": 1.0,
                        "fulfillment_cost": 5.0,
                        "electronic_fee": 0.5,
                        "commission_rate": 0.15,
                        "payment_rate": 0.02,
                        "return_rate": 0.03,
                        "ad_rate": 0.10,
                    },
                }
            ],
            "tasks": [],
            "releases": [],
            "commerce": {"status": "HOLD", "missing": ["sales_snapshot"]},
        }

    monkeypatch.setattr(autonomous, "_load_workspace_inputs", fake_inputs)

    async def fake_audit(_session: Any, sku_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return {
            "sku_id": sku_id,
            "marketplace": payload.get("marketplace", "amazon"),
            "verdict": "PASS",
            "checks": [],
        }

    monkeypatch.setattr(autonomous.continuity, "run_compliance_audit", fake_audit)

    app = FastAPI()
    actor_state = {"id": "user-editor-1", "role": "editor"}

    @app.middleware("http")
    async def authz_mw(request: Request, call_next):
        required = required_write_role(request.method, request.url.path)
        if not role_allows(actor_state["role"], required):
            return JSONResponse(
                {"error": "forbidden", "required_role": required},
                status_code=403,
            )
        tokens = set_workspace_context(
            actor_state["id"], DEFAULT_WORKSPACE_ID, actor_state["role"]
        )
        try:
            return await call_next(request)
        finally:
            reset_workspace_context(tokens)

    app.include_router(autonomous_routes.router)
    app.dependency_overrides[get_db_session] = lambda: _DummySession()
    client = TestClient(app)

    # Editor cannot PUT /policy -> 403
    actor_state.update({"id": "user-editor-1", "role": "editor"})
    assert (
        client.put(
            "/api/intel/autonomous/policy",
            json={"mode": "autonomous_guarded"},
        ).status_code
        == 403
    )

    # Admin can PUT /policy -> 200, and require_four_eyes_for_external_write stays locked True
    actor_state.update({"id": "user-admin-1", "role": "admin"})
    pol_resp = client.put(
        "/api/intel/autonomous/policy",
        json={
            "mode": "autonomous_guarded",
            "enabled_platforms": ["amazon", "tiktok", "ozon", "mercadolibre", "independent"],
            "guardrails": {"require_four_eyes_for_external_write": False, "min_margin_rate": 0.12},
        },
    )
    assert pol_resp.status_code == 200
    assert pol_resp.json()["policy"]["guardrails"]["require_four_eyes_for_external_write"] is True

    # Editor triggers sweep (creates L2 listing drafts with sweep_actor_id="user-editor-1")
    actor_state.update({"id": "user-editor-1", "role": "editor"})
    sweep_resp = client.post(
        "/api/intel/autonomous/sweep",
        json={"idempotency_key": "sweep-authz-1"},
    )
    assert sweep_resp.status_code == 200
    decisions = sweep_resp.json()["state"]["decisions"]
    listing_decisions = [d for d in decisions if d["action_type"] == "listing_draft"]
    assert len(listing_decisions) >= 4
    first_dec_id = listing_decisions[0]["id"]
    second_dec_id = listing_decisions[1]["id"]
    assert listing_decisions[0]["sweep_actor_id"] == "user-editor-1"

    # Self-approval by sweep_actor_id must return 403 four_eyes_self_approval_forbidden
    actor_state.update({"id": "user-editor-1", "role": "editor"})
    self_approve = client.post(
        f"/api/intel/autonomous/decisions/{first_dec_id}/approve",
        json={"note": "self"},
    )
    assert self_approve.status_code == 403
    assert self_approve.json()["detail"] == "four_eyes_self_approval_forbidden"

    # Independent reviewer CAN approve & reject
    actor_state.update({"id": "user-reviewer-2", "role": "reviewer"})
    ok_approve = client.post(
        f"/api/intel/autonomous/decisions/{first_dec_id}/approve",
        json={"note": "verified by reviewer"},
    )
    assert ok_approve.status_code == 200
    assert ok_approve.json()["decision"]["status"] == "approved"
    assert ok_approve.json()["decision"]["reviewer_id"] == "user-reviewer-2"

    ok_reject = client.post(
        f"/api/intel/autonomous/decisions/{second_dec_id}/reject",
        json={"reason": "wait for updated hero"},
    )
    assert ok_reject.status_code == 200
    assert ok_reject.json()["decision"]["status"] == "rejected"


def test_autonomous_sweep_l1_l2_l3_hold_unknown_breaker_idempotency_and_retention(
    monkeypatch,
) -> None:
    docs: dict[str, dict[str, Any]] = {DEFAULT_WORKSPACE_ID: default_document()}
    monkeypatch.setattr(
        autonomous, "_load_doc_for_workspace", lambda ws: docs.setdefault(ws, default_document())
    )
    monkeypatch.setattr(
        autonomous, "_save_doc_for_workspace", lambda ws, doc: docs.__setitem__(ws, doc)
    )

    async def fake_audit(_session: Any, sku_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return {
            "sku_id": sku_id,
            "marketplace": payload.get("marketplace", "amazon"),
            "verdict": "PASS",
            "checks": [],
        }

    monkeypatch.setattr(autonomous.continuity, "run_compliance_audit", fake_audit)

    # Seed 2 SKUs + 1 UNKNOWN release + low-stock commerce snapshot
    # SKU-1: missing cost_profile -> L3 HOLD
    # SKU-2: valid cost_profile with healthy margin + LOW_COVER -> L1 compliance & unit_economics + L2 restock & listing drafts
    # Release: Ozon UNKNOWN -> L3 CIRCUIT_BREAKER & Ozon skipped from auto listing drafts
    async def fake_inputs(_session: Any, _ws: str) -> dict[str, Any]:
        return {
            "skus": [
                {
                    "id": "sku-hold-1",
                    "sku_code": "HOLD-01",
                    "product_name": "缺成本商品",
                    "source_images": ["https://cdn.example.com/a.jpg"],
                    "cost_profile": {},
                },
                {
                    "id": "sku-ok-2",
                    "sku_code": "OK-02",
                    "product_name": "无线手持吸尘器",
                    "source_images": ["https://cdn.example.com/b.jpg"],
                    "cost_profile": {
                        "currency": "USD",
                        "price": 79.0,
                        "purchase_cost": 16.0,
                        "domestic_shipping": 2.5,
                        "packaging": 1.2,
                        "fulfillment_cost": 6.5,
                        "electronic_fee": 0.5,
                        "commission_rate": 0.15,
                        "payment_rate": 0.02,
                        "return_rate": 0.03,
                        "ad_rate": 0.10,
                    },
                },
            ],
            "tasks": [],
            "releases": [
                {"id": "rel-unk-1", "platform": "ozon", "store_ref": "ozon-ru", "status": "UNKNOWN"}
            ],
            "commerce": {
                "status": "READY",
                "items": [
                    {"sku": "OK-02", "stock_state": "LOW_COVER", "available": 12, "days_of_cover": 5}
                ],
            },
        }

    monkeypatch.setattr(autonomous, "_load_workspace_inputs", fake_inputs)

    async def fake_audit(_session: Any, sku_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return {
            "sku_id": sku_id,
            "marketplace": payload.get("marketplace", "amazon"),
            "verdict": "PASS",
            "checks": [],
        }

    monkeypatch.setattr(autonomous.continuity, "run_compliance_audit", fake_audit)

    _run(
        autonomous.update_policy(
            DEFAULT_WORKSPACE_ID,
            {
                "mode": "autonomous_guarded",
                "enabled_platforms": list(FIVE_PLATFORMS),
                "proactive_routines": {
                    "canvas_compliance_patrol": True,
                    "competitor_visual_watch": True,
                    "campaign_calendar_prep": True,
                    "auto_memory_skill_evolution": True,
                },
            },
            actor_id="user-admin-1",
        )
    )

    res1 = _run(
        autonomous.run_autonomous_sweep(
            _DummySession(),
            workspace_id=DEFAULT_WORKSPACE_ID,
            actor_id="user-editor-1",
            actor_role="editor",
            idempotency_key="idem-sweep-1",
        )
    )
    assert res1["reused"] is False
    cycle = res1["cycle"]
    # L1 auto-executed items present
    l1_types = {item["action_type"] for item in cycle["auto_executed_items"]}
    assert {"compliance_audit", "unit_economics", "competitor_visual_watch", "campaign_calendar_prep"}.issubset(
        l1_types
    )
    # L3 HOLD for missing cost_profile + CIRCUIT_BREAKER for UNKNOWN Ozon release
    l3_statuses = {item["status"] for item in cycle["held_items"]}
    assert "HOLD" in l3_statuses
    assert "CIRCUIT_BREAKER" in l3_statuses
    # L2 drafts include restock_draft and non-UNKNOWN platforms (Ozon skipped due to UNKNOWN breaker)
    pending_decisions = [d for d in res1["state"]["decisions"] if d["status"] == "pending"]
    assert any(d["action_type"] == "restock_draft" and d["sku_code"] == "OK-02" for d in pending_decisions)
    listing_plats = {d["platform"] for d in pending_decisions if d["action_type"] == "listing_draft"}
    assert "ozon" not in listing_plats
    assert {"amazon", "tiktok", "mercadolibre", "independent"}.issubset(listing_plats)

    # Idempotency key deduplication
    res_dup = _run(
        autonomous.run_autonomous_sweep(
            _DummySession(),
            workspace_id=DEFAULT_WORKSPACE_ID,
            actor_id="user-editor-1",
            actor_role="editor",
            idempotency_key="idem-sweep-1",
        )
    )
    assert res_dup["reused"] is True
    assert res_dup["cycle"]["id"] == cycle["id"]

    # Retention cap: 25 sweeps must retain only cycles[-20:]
    for i in range(24):
        _run(
            autonomous.run_autonomous_sweep(
                _DummySession(),
                workspace_id=DEFAULT_WORKSPACE_ID,
                actor_id="user-editor-1",
                actor_role="editor",
                idempotency_key=f"idem-ret-{i}",
            )
        )
    final_state = _run(autonomous.get_state(DEFAULT_WORKSPACE_ID))
    assert len(final_state["cycles"]) == 20
    assert final_state["cycles"][-1]["idempotency_key"] == "idem-ret-23"


def test_autonomous_sweep_preserves_compliance_audit_and_blocks_expired_submitting_and_compliance_self_approval(
    monkeypatch,
) -> None:
    from datetime import datetime, timedelta, timezone
    import json
    from app.models import ListingRelease

    docs: dict[str, dict[str, Any]] = {DEFAULT_WORKSPACE_ID: default_document()}
    monkeypatch.setattr(
        autonomous, "_load_doc_for_workspace", lambda ws: docs.setdefault(ws, default_document())
    )
    monkeypatch.setattr(
        autonomous, "_save_doc_for_workspace", lambda ws, doc: docs.__setitem__(ws, doc)
    )

    async def fake_audit_persisting(_session: Any, sku_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        # Simulate continuity.run_compliance_audit persisting compliance_audit to WorkspaceDocument during sweep
        doc = docs[DEFAULT_WORKSPACE_ID]
        audit_payload = {
            "sku_id": sku_id,
            "marketplace": payload.get("marketplace", "amazon"),
            "verdict": "WARN",
            "checks": [{"id": "claim_redlines", "severity": "warn"}],
        }
        doc.setdefault("sku_meta", {}).setdefault(sku_id, {})["compliance_audit"] = audit_payload
        return audit_payload

    monkeypatch.setattr(autonomous.continuity, "run_compliance_audit", fake_audit_persisting)

    async def fake_inputs(_session: Any, _ws: str) -> dict[str, Any]:
        return {
            "skus": [
                {
                    "id": "sku-comp-1",
                    "sku_code": "COMP-01",
                    "product_name": "测试合规 SKU",
                    "source_images": ["https://cdn.example.com/a.jpg"],
                    "cost_profile": {
                        "currency": "USD",
                        "price": 59.0,
                        "purchase_cost": 12.0,
                        "domestic_shipping": 2.0,
                        "packaging": 1.0,
                        "fulfillment_cost": 5.0,
                        "electronic_fee": 0.5,
                        "commission_rate": 0.15,
                        "payment_rate": 0.02,
                        "return_rate": 0.03,
                        "ad_rate": 0.10,
                    },
                }
            ],
            "tasks": [],
            "releases": [],
            "commerce": {"status": "HOLD", "missing": ["sales_snapshot"]},
        }

    monkeypatch.setattr(autonomous, "_load_workspace_inputs", fake_inputs)

    _run(
        autonomous.update_policy(
            DEFAULT_WORKSPACE_ID,
            {"mode": "autonomous_guarded", "enabled_platforms": ["amazon"]},
            actor_id="user-admin-1",
        )
    )

    sweep_res = _run(
        autonomous.run_autonomous_sweep(
            _DummySession(),
            workspace_id=DEFAULT_WORKSPACE_ID,
            actor_id="user-editor-1",
            actor_role="editor",
            idempotency_key="idem-preserve-audit",
        )
    )

    # 1. compliance_audit persisted during sweep must NOT be clobbered by autonomous_ops save
    persisted_audit = docs[DEFAULT_WORKSPACE_ID]["sku_meta"]["sku-comp-1"].get("compliance_audit")
    assert persisted_audit is not None
    assert persisted_audit["verdict"] == "WARN"

    decisions = sweep_res["state"]["decisions"]
    comp_dec = next(d for d in decisions if d["action_type"] == "compliance_fix")
    listing_dec = next(d for d in decisions if d["action_type"] == "listing_draft")

    # 2. Self-approval on compliance_fix must ALSO be rejected with 403 four_eyes_self_approval_forbidden
    with pytest.raises(autonomous.AutonomousOpsError) as self_exc:
        _run(
            autonomous.approve_decision(
                _DummySession(),
                workspace_id=DEFAULT_WORKSPACE_ID,
                decision_id=comp_dec["id"],
                reviewer_id="user-editor-1",
            )
        )
    assert self_exc.value.status == 403
    assert self_exc.value.code == "four_eyes_self_approval_forbidden"

    # 3. Approving a listing_draft fails closed (409) when a SUBMITTING release is past reconcile_after
    expired_reconcile = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    submitting_rel = ListingRelease(
        id="rel-sub-expired",
        workspace_id=DEFAULT_WORKSPACE_ID,
        platform="amazon",
        store_ref="amz-us",
        market="US",
        status="SUBMITTING",
        frozen_json="{}",
        preview_sha256="a" * 64,
        freeze_key="fk-sub-expired",
        created_by="user-editor-1",
        result_json=json.dumps({"reconcile_after": expired_reconcile}),
    )

    class _SessionWithSubmittingRelease:
        async def scalars(self, _stmt: Any) -> list[Any]:
            return [submitting_rel]

    with pytest.raises(autonomous.AutonomousOpsError) as cb_exc:
        _run(
            autonomous.approve_decision(
                _SessionWithSubmittingRelease(),
                workspace_id=DEFAULT_WORKSPACE_ID,
                decision_id=listing_dec["id"],
                reviewer_id="user-reviewer-2",
            )
        )
    assert cb_exc.value.status == 409
    assert cb_exc.value.code == "unknown_release_circuit_breaker"
