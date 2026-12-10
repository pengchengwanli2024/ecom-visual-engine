"""Contract tests for the agent tool plane (registry + /api/agent routes).

Style follows tests/test_commerce_operations.py: pure registry/handler calls with
no database. Audit persistence is replaced by a recorder; the only HTTP-level
tests use a throwaway FastAPI app that mounts just the agent router.
"""
import asyncio
import builtins
import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.agent.router import invoke_tool, router
from app.agent.tools import TOOLS, AgentTool, list_tool_definitions, validate_arguments
from app.workbench.workspaces import reset_workspace_context, set_workspace_context

FULL_UNIT = {
    "currency": "EUR",
    "price": 29.9,
    "purchase_cost": 8.0,
    "domestic_shipping": 1.5,
    "packaging": 0.4,
    "fulfillment_cost": 2.0,
    "electronic_fee": 0.3,
    "commission_rate": 0.15,
    "payment_rate": 0.02,
    "return_rate": 0.03,
    "ad_rate": 0.1,
}

STOCK_ZERO_SALES = {
    "available": 10,
    "sold_units": 0,
    "window_days": 30,
    "lead_time_days": 14,
    "safety_days": 7,
    "pack_size": 6,
}

VALID_ROLES = {"viewer", "reviewer", "editor", "admin"}


def run(coro):
    return asyncio.run(coro)


def _stub(payload):
    return {"echo": True}


def _make_tool(name: str, *, handler=_stub, required_role: str = "viewer") -> AgentTool:
    return AgentTool(
        name=name,
        title="probe",
        description="test-only probe tool",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
        required_role=required_role,
        readonly=True,
        handler=handler,
    )


def _app() -> FastAPI:
    app = FastAPI()
    app.include_router(router)
    return app


@pytest.fixture(autouse=True)
def workspace_context():
    tokens = set_workspace_context("user-1", "workspace_test", "editor")
    yield
    reset_workspace_context(tokens)


@pytest.fixture()
def audit_calls(monkeypatch):
    calls: list[dict] = []

    async def _record(record):
        calls.append(record)

    monkeypatch.setattr("app.agent.router._write_audit", _record)
    return calls


def _set_role(role: str):
    return set_workspace_context("user-1", "workspace_test", role)


# ---------------------------------------------------------------------------
# registry shape
# ---------------------------------------------------------------------------


def test_tool_catalog_is_non_empty_and_schemas_are_valid():
    definitions = list_tool_definitions()
    assert len(definitions) >= 6
    names = {item["name"] for item in definitions}
    assert {
        "commerce.unit_economics",
        "commerce.restock_plan",
        "commerce.input_schema",
        "listing.preflight",
        "intel.brief",
        "system.health",
    } <= names
    for item in definitions:
        assert set(item) == {
            "name",
            "title",
            "description",
            "input_schema",
            "required_role",
            "readonly",
        }
        schema = item["input_schema"]
        assert schema["type"] == "object"
        assert isinstance(schema["properties"], dict)
        assert schema["additionalProperties"] is False
        assert isinstance(item["readonly"], bool)
        # The public payload must be JSON-serializable and hide the handler.
        json.dumps(item)
        assert "handler" not in item


def test_tool_catalog_route_lists_definitions(monkeypatch):
    monkeypatch.setattr("app.agent.router._write_audit", _noop_audit)
    client = TestClient(_app())
    response = client.get("/api/agent/tools")
    assert response.status_code == 200
    tools = response.json()["tools"]
    assert len(tools) >= 6
    assert all("handler" not in item for item in tools)


async def _noop_audit(record):
    return None


def test_single_tool_route_and_not_found_detail(monkeypatch):
    monkeypatch.setattr("app.agent.router._write_audit", _noop_audit)
    client = TestClient(_app())
    found = client.get("/api/agent/tools/commerce.unit_economics")
    assert found.status_code == 200
    assert found.json()["name"] == "commerce.unit_economics"
    missing = client.get("/api/agent/tools/commerce.nope")
    assert missing.status_code == 404
    assert missing.json() == {"detail": "agent_tool_not_found"}


def test_readonly_flags_match_v1_contract():
    read_only = {name for name, tool in TOOLS.items() if tool.readonly}
    assert {
        "commerce.unit_economics",
        "commerce.restock_plan",
        "commerce.input_schema",
        "listing.preflight",
        "intel.brief",
        "system.health",
    } <= read_only
    # v1 is read-only on purpose: no tool advertises marketplace writes.
    assert all(tool.readonly for tool in TOOLS.values())


# ---------------------------------------------------------------------------
# invocation: 404 / 400 / 500 mapping
# ---------------------------------------------------------------------------


def test_unknown_tool_is_404(audit_calls):
    with pytest.raises(HTTPException) as exc:
        run(invoke_tool("commerce.nope", {}))
    assert exc.value.status_code == 404
    assert exc.value.detail == "agent_tool_not_found"
    assert len(audit_calls) == 1
    assert audit_calls[0]["status_code"] == 404


def test_unknown_tool_post_route_is_404(monkeypatch):
    monkeypatch.setattr("app.agent.router._write_audit", _noop_audit)
    response = TestClient(_app()).post("/api/agent/tools/commerce.nope", json={})
    assert response.status_code == 404
    assert response.json() == {"detail": "agent_tool_not_found"}


def test_invalid_arguments_are_400(audit_calls):
    with pytest.raises(HTTPException) as exc:
        run(invoke_tool("commerce.unit_economics", {"price": "29.9"}))
    assert exc.value.status_code == 400
    assert str(exc.value.detail).startswith("invalid_arguments:")

    with pytest.raises(HTTPException) as extra:
        run(invoke_tool("commerce.unit_economics", {**FULL_UNIT, "unknown_cost": 1}))
    assert extra.value.status_code == 400
    assert "unexpected_property" in str(extra.value.detail)

    with pytest.raises(HTTPException) as non_object:
        run(invoke_tool("system.health", ["not", "an", "object"]))
    assert non_object.value.status_code == 400
    assert non_object.value.detail.startswith("invalid_arguments:")


def test_value_error_maps_to_400_tool_error(monkeypatch, audit_calls):
    def _bad(payload):
        raise ValueError("invalid_analysis_input")

    monkeypatch.setitem(TOOLS, "qa.bad_input", _make_tool("qa.bad_input", handler=_bad))
    with pytest.raises(HTTPException) as exc:
        run(invoke_tool("qa.bad_input", {}))
    assert exc.value.status_code == 400
    assert exc.value.detail == "tool_error: invalid_analysis_input"
    assert audit_calls[-1]["status_code"] == 400


def test_unexpected_exception_maps_to_500_without_leaking(monkeypatch, audit_calls):
    def _crash(payload):
        raise RuntimeError("secret internal boom")

    monkeypatch.setitem(TOOLS, "qa.crash", _make_tool("qa.crash", handler=_crash))
    with pytest.raises(HTTPException) as exc:
        run(invoke_tool("qa.crash", {}))
    assert exc.value.status_code == 500
    assert exc.value.detail == "tool_internal_error"
    assert "boom" not in str(exc.value.detail)
    assert "Traceback" not in str(exc.value.detail)
    assert audit_calls[-1]["status_code"] == 500


# ---------------------------------------------------------------------------
# real business results re-used from the commerce pure functions
# ---------------------------------------------------------------------------


def test_unit_economics_tool_runs_real_calculation(audit_calls):
    response = run(invoke_tool("commerce.unit_economics", FULL_UNIT))
    assert response["ok"] is True
    assert response["tool"] == "commerce.unit_economics"
    assert isinstance(response["duration_ms"], int)
    result = response["result"]
    assert result["status"] == "CALCULATED"
    assert result["review_required"] is True
    assert result["marketplace_writes"] is False
    assert result["total_cost"] == 21.18
    assert result["contribution"] == 8.72
    assert len(audit_calls) == 1
    assert audit_calls[0]["tool"] == "commerce.unit_economics"
    assert audit_calls[0]["status_code"] == 200


def test_unit_economics_missing_inputs_stay_hold(audit_calls):
    result = run(invoke_tool("commerce.unit_economics", {"currency": "EUR", "price": 29.9}))
    assert result["result"]["status"] == "HOLD"
    assert "purchase_cost" in result["result"]["missing"]
    assert result["result"]["contribution"] is None


def test_restock_plan_zero_sales_keeps_no_demand_semantics(audit_calls):
    response = run(invoke_tool("commerce.restock_plan", STOCK_ZERO_SALES))
    result = response["result"]
    assert result["reason"] == "no_demand_observed"
    assert result["suggested_qty"] == 0
    assert result["days_of_cover"] is None
    assert result["status"] == "CALCULATED"


def test_commerce_input_schema_tool_reuses_pure_schema(audit_calls):
    result = run(invoke_tool("commerce.input_schema", {"domain": "unit_economics"}))
    schema = result["result"]["schema"]
    assert schema["additionalProperties"] is False
    assert schema["properties"]["commission_rate"]["maximum"] == 1
    assert schema["properties"]["price"]["minimum"] == 0.01

    all_schemas = run(invoke_tool("commerce.input_schema", {}))["result"]["schemas"]
    assert set(all_schemas) == {"unit_economics", "restock_plan"}


def test_listing_preflight_reports_missing_field_codes(audit_calls):
    response = run(invoke_tool("listing.preflight", {"platform": "ozon", "draft": {}}))
    result = response["result"]
    assert result["ok"] is False
    for code in (
        "listing_ozon_offer_id_missing",
        "listing_ozon_title_missing",
        "listing_ozon_price_invalid",
        "listing_ozon_description_category_id_missing",
        "listing_ozon_type_id_missing",
        "listing_ozon_images_required",
    ):
        assert code in result["errors"], code


def test_listing_preflight_complete_draft_passes(audit_calls):
    draft = {
        "offer_id": "S1",
        "name": "Wool scarf",
        "price": 19.9,
        "currency": "RUB",
        "description_category_id": 1,
        "type_id": 2,
        "images": ["https://cdn.example.com/a.jpg"],
        "dimensions": {"depth": 40, "width": 300, "height": 300},
        "weight": 450,
    }
    result = run(invoke_tool("listing.preflight", {"platform": "ozon", "draft": draft}))["result"]
    assert result["ok"] is True
    assert result["errors"] == []


# ---------------------------------------------------------------------------
# audit semantics
# ---------------------------------------------------------------------------


def test_exactly_one_audit_row_per_call(audit_calls):
    run(invoke_tool("system.health", {}))
    assert len(audit_calls) == 1
    with pytest.raises(HTTPException) as exc:
        run(invoke_tool("system.health", {"unexpected": 1}))
    assert exc.value.status_code == 400
    assert len(audit_calls) == 2
    assert audit_calls[1]["status_code"] == 400
    assert audit_calls[0]["target"] == "/api/agent/tools/system.health"


def test_audit_failure_does_not_change_response(monkeypatch):
    async def _explode(record):
        raise RuntimeError("audit db down")

    monkeypatch.setattr("app.agent.router._write_audit", _explode)
    response = run(invoke_tool("system.health", {}))
    assert response["ok"] is True
    assert response["result"]["status"] == "ok"


# ---------------------------------------------------------------------------
# role policy cannot be bypassed
# ---------------------------------------------------------------------------


def test_every_tool_declares_a_known_role():
    for tool in TOOLS.values():
        assert tool.required_role in VALID_ROLES
    with pytest.raises(ValueError):
        _make_tool("qa.root_only", required_role="root")


def test_tool_required_role_is_enforced(monkeypatch, audit_calls):
    monkeypatch.setitem(
        TOOLS,
        "qa.admin_only",
        _make_tool("qa.admin_only", required_role="admin"),
    )
    with pytest.raises(HTTPException) as exc:
        run(invoke_tool("qa.admin_only", {}))
    assert exc.value.status_code == 403
    assert exc.value.detail == "agent_tool_forbidden"

    tokens = _set_role("admin")
    try:
        response = run(invoke_tool("qa.admin_only", {}))
    finally:
        reset_workspace_context(tokens)
    assert response["ok"] is True
    assert response["result"] == {"echo": True}


# ---------------------------------------------------------------------------
# optional intel + health placeholders
# ---------------------------------------------------------------------------


def test_intel_brief_is_not_ready_when_intel_is_missing(monkeypatch, audit_calls):
    real_import = builtins.__import__

    def _blocked_import(name, *args, **kwargs):
        if name == "app.intel" or name.startswith("app.intel."):
            raise ImportError(name)
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _blocked_import)
    response = run(invoke_tool("intel.brief", {}))
    assert response["ok"] is True
    assert response["result"]["status"] == "not_ready"
    assert response["result"]["reason"] == "intel_module_not_available"


def test_system_health_does_not_touch_database(monkeypatch, audit_calls):
    def _forbidden(*args, **kwargs):
        raise AssertionError("system.health must not open a database session")

    monkeypatch.setattr("app.database.AsyncSessionLocal", _forbidden)
    result = run(invoke_tool("system.health", {}))["result"]
    assert result["status"] == "ok"
    assert isinstance(result["version"], str) and result["version"]
    assert result["database"] == "not_checked"
    assert result["tool_count"] >= 6
    assert result["time"]


def test_validate_arguments_helper_reports_required_and_enum():
    schema = {
        "type": "object",
        "properties": {
            "mode": {"type": "string", "enum": ["a", "b"]},
            "count": {"type": "integer", "minimum": 1},
        },
        "required": ["mode"],
        "additionalProperties": False,
    }
    assert validate_arguments(schema, {}) == ["$.mode: required"]
    assert "value_not_allowed" in " ".join(validate_arguments(schema, {"mode": "c"}))
    assert "below_minimum" in " ".join(validate_arguments(schema, {"mode": "a", "count": 0}))


def test_readiness_and_ozon_tools_are_registered_and_fail_closed(monkeypatch, audit_calls):
    from types import SimpleNamespace

    names = {item["name"] for item in list_tool_definitions()}
    assert {
        "intel.readiness",
        "listing.ozon_lookup",
        "listing.ozon_attributes",
        "listing.ozon_card",
    } <= names
    for tool_name in ("intel.readiness", "listing.ozon_lookup", "listing.ozon_attributes", "listing.ozon_card"):
        assert TOOLS[tool_name].readonly is True
        assert TOOLS[tool_name].required_role == "viewer"

    readiness_res = run(invoke_tool("intel.readiness", {}))
    assert readiness_res["ok"] is True
    assert readiness_res["result"]["marketplace_writes"] is False
    assert isinstance(readiness_res["result"]["configured"], list)
    assert isinstance(readiness_res["result"]["blocked"], list)

    monkeypatch.setattr(
        "app.config.get_settings",
        lambda: SimpleNamespace(listing_ozon_client_id="", listing_ozon_api_key="", listing_ozon_base_url=""),
    )
    for name, args in (
        ("listing.ozon_lookup", {"query": "шарф"}),
        ("listing.ozon_attributes", {"description_category_id": 41777465, "type_id": 93263}),
        ("listing.ozon_card", {"offer_id": "SKU-EXAMPLE-01"}),
    ):
        res = run(invoke_tool(name, args))
        assert res["ok"] is True
        assert res["result"]["status"] == "not_ready"
        assert res["result"]["reason"] == "listing_ozon_credentials_missing"
        assert res["result"]["marketplace_writes"] is False


def test_ozon_tools_return_ok_with_mocked_client(monkeypatch, audit_calls):
    from types import SimpleNamespace
    from app.commerce import ozon_publisher

    monkeypatch.setattr(
        "app.config.get_settings",
        lambda: SimpleNamespace(
            listing_ozon_client_id="cid",
            listing_ozon_api_key="key",
            listing_ozon_base_url="http://ozon.test",
            listing_write_workspace_id="workspace_test",
            listing_write_platform="ozon",
            listing_write_store_ref="primary-store",
            listing_write_market="RU",
        ),
    )

    async def fake_rows(cid, key, base):
        return [{"description_category_id": 41777465, "type_id": 93263, "type_name": "Шарф", "path": ["Аксессуары", "Шарф"]}]

    async def fake_attrs(cid, key, cat_id, type_id, base, *, required_only=True):
        return [{"id": 10096, "name": "Цвет", "is_required": True, "dictionary_id": 4388}]

    async def fake_card(cid, key, offer_id, *, base_url="https://api-seller.ozon.ru"):
        return {"found": True, "offer_id": offer_id, "product_id": 123456789, "images_count": 4}

    monkeypatch.setattr(ozon_publisher, "fetch_type_rows", fake_rows)
    monkeypatch.setattr(ozon_publisher, "fetch_category_attributes", fake_attrs)
    monkeypatch.setattr(ozon_publisher, "fetch_ozon_product_card", fake_card)

    lookup = run(invoke_tool("listing.ozon_lookup", {"query": "шарф", "limit": 5}))["result"]
    assert lookup["status"] == "ok"
    assert lookup["count"] == 1
    assert lookup["items"][0]["type_id"] == 93263

    attrs = run(invoke_tool("listing.ozon_attributes", {"description_category_id": 41777465, "type_id": 93263}))["result"]
    assert attrs["status"] == "ok"
    assert attrs["items"][0]["id"] == 10096

    card = run(invoke_tool("listing.ozon_card", {"offer_id": "SKU-EXAMPLE-01"}))["result"]
    assert card["status"] == "ok"
    assert card["card"]["product_id"] == 123456789

    tokens = set_workspace_context("viewer-user", "another-workspace", "viewer")
    try:
        denied = run(invoke_tool("listing.ozon_card", {"offer_id": "SKU-EXAMPLE-01"}))["result"]
    finally:
        reset_workspace_context(tokens)
    assert denied["status"] == "not_ready"
    assert denied["reason"] == "listing_ozon_read_not_authorized"


def test_queue_capacity_and_admin_retention_preview_tools(monkeypatch, audit_calls):
    from contextlib import asynccontextmanager
    from app.agent.tools import _evaluate_queue_capacity

    assert TOOLS["system.queue_capacity"].readonly is True
    assert TOOLS["system.queue_capacity"].required_role == "viewer"
    assert TOOLS["maintenance.retention_preview"].readonly is True
    assert TOOLS["maintenance.retention_preview"].required_role == "admin"

    assert _evaluate_queue_capacity(
        active_jobs=0,
        queued_jobs=0,
        active_workflow_runs=0,
        active_collection_jobs=0,
        configured_max_jobs=2,
    )["capacity_level"] == "idle"
    assert _evaluate_queue_capacity(
        active_jobs=1,
        queued_jobs=1,
        active_workflow_runs=1,
        active_collection_jobs=0,
        configured_max_jobs=2,
    )["capacity_level"] == "healthy"
    saturated = _evaluate_queue_capacity(
        active_jobs=2,
        queued_jobs=4,
        active_workflow_runs=1,
        active_collection_jobs=1,
        configured_max_jobs=2,
    )
    assert saturated["capacity_level"] == "saturated"
    assert saturated["utilization_ratio"] == 1.0

    # Editor cannot invoke admin-only retention preview tool.
    with pytest.raises(HTTPException) as exc:
        run(invoke_tool("maintenance.retention_preview", {"older_than_days": 30}))
    assert exc.value.status_code == 403
    assert exc.value.detail == "agent_tool_forbidden"

    @asynccontextmanager
    async def fake_session_cm():
        yield object()

    async def fake_preview(session, *, workspace_id: str, older_than_days: int):
        return {
            "workspace_id": workspace_id,
            "older_than_days": older_than_days,
            "prunable": {"workflow_runs": 4, "collection_jobs": 1, "total": 5},
            "protected": {"audit_events": 9},
        }

    monkeypatch.setattr("app.database.AsyncSessionLocal", fake_session_cm)
    monkeypatch.setattr(
        "app.services.asset_lifecycle.preview_data_retention", fake_preview
    )

    tokens = _set_role("admin")
    try:
        res = run(invoke_tool("maintenance.retention_preview", {"older_than_days": 60}))
        assert res["ok"] is True
        assert res["result"]["status"] == "ok"
        assert res["result"]["older_than_days"] == 60
        assert res["result"]["prunable"]["total"] == 5
        assert res["result"]["marketplace_writes"] is False
    finally:
        reset_workspace_context(tokens)
