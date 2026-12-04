"""MCP endpoint: JSON-RPC 2.0 handshake, discovery and tool calls."""
import asyncio
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.agent import mcp, router as agent_router

AUDIT: list[dict] = []


async def _fake_audit(record):
    AUDIT.append(record)


def run_rpc(message, role="editor"):
    return asyncio.run(
        mcp.dispatch(message, role=role, workspace_id="workspace_default", audit=_fake_audit)
    )


# --------------------------------------------------------------------- protocol
def test_initialize_echoes_a_supported_version():
    body, status = run_rpc({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-03-26", "capabilities": {},
                   "clientInfo": {"name": "t", "version": "1"}},
    })
    assert status == 200
    assert body["result"]["protocolVersion"] == "2025-03-26"
    assert body["result"]["serverInfo"]["name"] == mcp.SERVER_NAME
    assert body["result"]["capabilities"]["tools"]["listChanged"] is False


def test_initialize_falls_back_to_latest_version():
    body, _ = run_rpc({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                       "params": {"protocolVersion": "1999-01-01"}})
    assert body["result"]["protocolVersion"] == mcp.LATEST_PROTOCOL_VERSION


def test_notification_is_accepted_without_a_body():
    body, status = run_rpc({"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert body is None
    assert status == 202


def test_ping_returns_empty_result():
    body, status = run_rpc({"jsonrpc": "2.0", "id": 9, "method": "ping"})
    assert status == 200
    assert body["result"] == {}


def test_unknown_method_is_method_not_found():
    body, _ = run_rpc({"jsonrpc": "2.0", "id": 2, "method": "resources/list"})
    assert body["error"]["code"] == mcp.METHOD_NOT_FOUND


def test_bad_jsonrpc_version_is_invalid_request():
    body, status = run_rpc({"jsonrpc": "1.0", "id": 1, "method": "ping"})
    assert status == 400
    assert body["error"]["code"] == mcp.INVALID_REQUEST


def test_array_payload_is_rejected():
    body, status = run_rpc([{"jsonrpc": "2.0", "id": 1, "method": "ping"}])
    assert status == 400
    assert body["error"]["code"] == mcp.INVALID_REQUEST


# ------------------------------------------------------------------ tools/list
def test_tools_list_exposes_schemas_not_handlers():
    body, _ = run_rpc({"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
    tools = {tool["name"]: tool for tool in body["result"]["tools"]}
    assert "commerce.unit_economics" in tools
    assert "intel.brief" in tools
    descriptor = tools["commerce.unit_economics"]
    assert descriptor["inputSchema"]["type"] == "object"
    assert descriptor["annotations"]["readOnlyHint"] is True
    assert "handler" not in descriptor


# ------------------------------------------------------------------ tools/call
def test_tools_call_runs_unit_economics():
    body, _ = run_rpc({
        "jsonrpc": "2.0", "id": 4, "method": "tools/call",
        "params": {"name": "commerce.unit_economics", "arguments": {
            "currency": "EUR", "price": 29.9, "purchase_cost": 8.0,
            "domestic_shipping": 1.5, "packaging": 0.4, "fulfillment_cost": 2.0,
            "electronic_fee": 0.3, "commission_rate": 0.15, "payment_rate": 0.02,
            "return_rate": 0.03, "ad_rate": 0.1,
        }},
    })
    payload = body["result"]
    assert payload["isError"] is False
    text = payload["content"][0]["text"]
    assert "21.18" in text and "8.72" in text


def test_tools_call_unknown_tool_is_invalid_params():
    body, _ = run_rpc({"jsonrpc": "2.0", "id": 5, "method": "tools/call",
                       "params": {"name": "commerce.nope", "arguments": {}}})
    assert body["error"]["code"] == mcp.INVALID_PARAMS


def test_tools_call_invalid_arguments_is_tool_level_error():
    body, _ = run_rpc({"jsonrpc": "2.0", "id": 6, "method": "tools/call",
                       "params": {"name": "commerce.unit_economics",
                                  "arguments": {"price": "not-a-number"}}})
    assert body["result"]["isError"] is True
    assert "invalid_arguments" in body["result"]["content"][0]["text"]


def test_tools_call_without_role_is_forbidden_but_not_a_crash():
    body, _ = run_rpc({"jsonrpc": "2.0", "id": 7, "method": "tools/call",
                       "params": {"name": "system.health", "arguments": {}}},
                      role=None)
    assert body["result"]["isError"] is True
    assert "forbidden" in body["result"]["content"][0]["text"]


def test_audit_is_written_for_successful_and_failed_calls():
    AUDIT.clear()
    run_rpc({"jsonrpc": "2.0", "id": 8, "method": "tools/call",
             "params": {"name": "system.health", "arguments": {}}})
    run_rpc({"jsonrpc": "2.0", "id": 9, "method": "tools/call",
             "params": {"name": "commerce.unit_economics",
                        "arguments": {"price": -1}}})
    assert [item["ok"] for item in AUDIT] == [True, False]


# ------------------------------------------------------------------------ HTTP
@pytest.fixture
def client(monkeypatch):
    from app.workbench import workspaces

    monkeypatch.setattr(agent_router, "current_workspace_role", lambda: "admin")
    monkeypatch.setattr(agent_router, "current_workspace_id", lambda: "workspace_default")
    monkeypatch.setattr(agent_router, "_audit_safely", _fake_audit)
    app = FastAPI()
    app.include_router(agent_router.mcp_router)
    return TestClient(app)


def test_http_initialize(client):
    response = client.post("/api/mcp", json={
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": mcp.LATEST_PROTOCOL_VERSION},
    })
    assert response.status_code == 200
    assert response.json()["result"]["serverInfo"]["name"] == mcp.SERVER_NAME


def test_http_notification_returns_202(client):
    response = client.post("/api/mcp", json={
        "jsonrpc": "2.0", "method": "notifications/initialized",
    })
    assert response.status_code == 202
    assert response.content == b""


def test_http_malformed_json_returns_parse_error(client):
    response = client.post("/api/mcp", content=b"{not json",
                           headers={"Content-Type": "application/json"})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == mcp.PARSE_ERROR


def test_http_tools_call_round_trip(client):
    response = client.post("/api/mcp", json={
        "jsonrpc": "2.0", "id": 11, "method": "tools/call",
        "params": {"name": "commerce.input_schema", "arguments": {}},
    })
    body = response.json()
    assert body["result"]["isError"] is False
    assert "unit_economics" in body["result"]["content"][0]["text"]

def test_audit_records_carry_the_fields_the_writer_needs():
    """Regression: MCP used to emit records without target/status_code, so the
    writer raised KeyError and the call was never audited (found on the server)."""
    AUDIT.clear()
    run_rpc({"jsonrpc": "2.0", "id": 31, "method": "tools/call",
             "params": {"name": "system.health", "arguments": {}}})
    run_rpc({"jsonrpc": "2.0", "id": 32, "method": "tools/call",
             "params": {"name": "system.health", "arguments": {}}}, role=None)
    assert len(AUDIT) == 2
    for record in AUDIT:
        assert record["target"].startswith("/api/mcp:")
        assert isinstance(record["status_code"], int)
        assert isinstance(record["duration_ms"], int)
        assert "tool" in record
    assert [r["status_code"] for r in AUDIT] == [200, 403]


def test_http_mcp_lists_and_calls_readiness_and_ozon_card(client, monkeypatch):
    from types import SimpleNamespace

    list_resp = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 41, "method": "tools/list"})
    tool_names = {tool["name"] for tool in list_resp.json()["result"]["tools"]}
    assert {"intel.readiness", "listing.ozon_lookup", "listing.ozon_attributes", "listing.ozon_card"} <= tool_names

    readiness_resp = client.post("/api/mcp", json={
        "jsonrpc": "2.0", "id": 42, "method": "tools/call",
        "params": {"name": "intel.readiness", "arguments": {}},
    })
    readiness_payload = readiness_resp.json()["result"]
    assert readiness_payload["isError"] is False
    assert "marketplace_writes" in readiness_payload["content"][0]["text"]

    monkeypatch.setattr(
        "app.config.get_settings",
        lambda: SimpleNamespace(listing_ozon_client_id="", listing_ozon_api_key="", listing_ozon_base_url=""),
    )
    card_resp = client.post("/api/mcp", json={
        "jsonrpc": "2.0", "id": 43, "method": "tools/call",
        "params": {"name": "listing.ozon_card", "arguments": {"offer_id": "SKU-1"}},
    })
    card_payload = card_resp.json()["result"]
    assert card_payload["isError"] is False
    assert "listing_ozon_credentials_missing" in card_payload["content"][0]["text"]
