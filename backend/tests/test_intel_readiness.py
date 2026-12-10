"""Readiness: blocked capabilities must name the exact env vars to fill."""
from app.intel import readiness


def test_everything_missing_is_reported_with_env_names():
    result = readiness.evaluate({})
    assert result["blocked_count"] == 5
    assert result["configured_count"] == 0
    ids = [item["id"] for item in result["blocked"]]
    assert ids == [
        "listing_publish", "ozon_media_https", "digest_delivery", "ai_bridge", "commerce_data"
    ]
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


def test_valid_digest_target_is_reported_as_paused_when_delivery_is_disabled():
    result = readiness.evaluate({
        "INTEL_DIGEST_WEBHOOK": "https://hooks.example.com/x",
        "INTEL_DIGEST_WORKSPACE_ID": "workspace-1",
        "INTEL_DIGEST_CHANNEL_REF": "operations",
        "INTEL_DIGEST_AUTHORIZATION_VERSION": "approved-v1",
    }, digest_delivery_enabled=False)
    assert not result["configured"]
    delivery = next(item for item in result["blocked"] if item["id"] == "digest_delivery")
    assert delivery["env"] == ["INTEL_DIGEST_DELIVERY_ENABLED"]
    assert delivery["reason"] == "paused"


def test_blank_values_are_not_configured():
    result = readiness.evaluate({"INTEL_DIGEST_WEBHOOK": "   ", "COMMERCE_DATA_GATEWAY_URL": ""})
    assert result["blocked_count"] == 5


def test_settings_adapter_reads_lowercase_fields():
    class Settings:
        intel_digest_delivery_enabled = True
        listing_ozon_client_id = "id"
        listing_ozon_api_key = "key"
        listing_publisher_url = ""
        listing_publisher_token = ""
        intel_digest_webhook = "https://hooks.example.com/x"
        intel_digest_workspace_id = "workspace-1"
        intel_digest_channel_ref = "operations"
        intel_digest_authorization_version = "approved-v1"
        ai_bridge_token = ""
        commerce_data_gateway_url = ""
        commerce_data_gateway_token = ""
        s3_public_base_url = "http://10.0.0.3:9000/ecom-assets"

    result = readiness.evaluate_settings(Settings())
    assert {item["id"] for item in result["configured"]} == {"listing_publish", "digest_delivery"}
    assert [item["id"] for item in result["blocked"]] == [
        "ozon_media_https", "ai_bridge", "commerce_data"
    ]
    media = next(item for item in result["blocked"] if item["id"] == "ozon_media_https")
    assert media["reason"] == "requires_https"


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

def test_https_media_url_satisfies_the_capability():
    result = readiness.evaluate({
        "LISTING_OZON_CLIENT_ID": "1",
        "LISTING_OZON_API_KEY": "k",
        "S3_PUBLIC_BASE_URL": "https://cdn.example.com/assets",
    })
    ids = [item["id"] for item in result["configured"]]
    assert "ozon_media_https" in ids
    assert "ozon_media_https" not in [
        item["id"] for item in result["blocked"]
    ]


def test_http_media_url_is_reported_as_filled_but_wrong():
    result = readiness.evaluate({
        "S3_PUBLIC_BASE_URL": "http://10.0.0.3:9000/ecom-assets",
    })
    media = next(item for item in result["blocked"] if item["id"] == "ozon_media_https")
    assert media["reason"] == "requires_https"
    assert media["env"] == ["S3_PUBLIC_BASE_URL"]
