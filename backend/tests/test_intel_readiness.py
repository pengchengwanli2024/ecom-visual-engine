"""Readiness: blocked capabilities must name the exact env vars to fill."""
from app.intel import readiness


def test_everything_missing_is_reported_with_env_names():
    result = readiness.evaluate({})
    assert result["blocked_count"] == 4
    assert result["configured_count"] == 0
    ids = [item["id"] for item in result["blocked"]]
    assert ids == ["listing_publish", "digest_delivery", "ai_bridge", "commerce_data"]
    ozon = next(item for item in result["blocked"] if item["id"] == "listing_publish")
    assert "LISTING_OZON_CLIENT_ID" in ozon["env"]
    assert "LISTING_PUBLISHER_URL" in ozon["env"]  # 两条路径都列出来
    assert ozon["effect"]
    assert ozon["unlocks"]


def test_any_configured_path_satisfies_listing():
    result = readiness.evaluate({
        "LISTING_PUBLISHER_URL": "https://gw.example.com/publish",
        "LISTING_PUBLISHER_TOKEN": "t",
    })
    assert [item["id"] for item in result["configured"]] == ["listing_publish"]
    configured = result["configured"][0]
    assert configured["configured_by"] == ["LISTING_PUBLISHER_URL", "LISTING_PUBLISHER_TOKEN"]


def test_partial_group_does_not_count():
    result = readiness.evaluate({"LISTING_OZON_CLIENT_ID": "client"})
    assert not result["configured"]
    assert "listing_publish" in [item["id"] for item in result["blocked"]]


def test_blank_values_are_not_configured():
    result = readiness.evaluate({"INTEL_DIGEST_WEBHOOK": "   ", "COMMERCE_DATA_GATEWAY_URL": ""})
    assert result["blocked_count"] == 4


def test_settings_adapter_reads_lowercase_fields():
    class Settings:
        listing_ozon_client_id = "id"
        listing_ozon_api_key = "key"
        listing_publisher_url = ""
        listing_publisher_token = ""
        intel_digest_webhook = "https://hooks.example.com/x"
        ai_bridge_token = ""
        commerce_data_gateway_url = ""
        commerce_data_gateway_token = ""

    result = readiness.evaluate_settings(Settings())
    assert {item["id"] for item in result["configured"]} == {"listing_publish", "digest_delivery"}
    assert [item["id"] for item in result["blocked"]] == ["ai_bridge", "commerce_data"]


def test_readiness_route_returns_report(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.intel import routes as intel_routes

    monkeypatch.setattr(
        intel_routes,
        "get_readiness",
        intel_routes.get_readiness,
    )
    app = FastAPI()
    app.include_router(intel_routes.router)
    client = TestClient(app)
    response = client.get("/api/intel/readiness")
    assert response.status_code == 200
    body = response.json()
    assert set(body) >= {"configured", "blocked", "blocked_count"}