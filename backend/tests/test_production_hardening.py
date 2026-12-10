"""Regression tests covering production security, state machines, and readiness gates."""

from __future__ import annotations

import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from cryptography.fernet import Fernet

import app.config as app_config
from app.agent.mcp import dispatch as mcp_dispatch
from app.ai.core import rank
from app.commerce.cost_csv import parse_rows, to_csv
from app.commerce.listing_release import (
    ListingReleaseService,
    MemoryStore,
    STATUS_CONFIRMED,
    STATUS_REJECTED,
    STATUS_SUBMITTING,
)
from app.commerce.ozon_publisher import OzonSellerPublisher, ozon_preflight_errors
from app.intel import advisor, readiness
from app.services import asset_lifecycle, ozon_product_image, storage, vlm_planner
from app.telemetry import _traces_endpoint
from app.workbench import authz, login_limiter, node_exec, oauth_flow
from scripts import production_readiness


def test_authz_covers_mcp_listing_readonly_and_ai_admin_routes() -> None:
    assert authz.required_write_role("POST", "/api/mcp") == "viewer"
    assert authz.required_write_role("POST", "/api/commerce/listing/preflight") == "viewer"
    assert authz.required_write_role("POST", "/api/commerce/listing/ozon/lookup") == "viewer"
    assert authz.required_write_role("POST", "/api/commerce/listing/ozon/attributes") == "viewer"
    assert authz.required_write_role("POST", "/api/commerce/listing/ozon/attribute-values") == "viewer"
    assert authz.required_write_role("POST", "/api/commerce/ozon-fbs/rel-1/label-readback") == "reviewer"
    assert authz.required_write_role("POST", "/api/ai/skills") == "admin"
    assert authz.required_write_role("DELETE", "/api/ai/memories/mem-1") == "admin"
    assert authz.required_write_role("PATCH", "/api/agent/config") == "admin"


def test_http_node_auth_env_allowlist_blocks_sensitive_secrets(monkeypatch) -> None:
    monkeypatch.setattr(
        app_config,
        "get_settings",
        lambda: SimpleNamespace(http_node_allowed_env_vars="PARTNER_ERP_TOKEN"),
    )
    assert node_exec.is_allowed_http_auth_env("CUSTOM_WEBHOOK_TOKEN")
    assert node_exec.is_allowed_http_auth_env("ECOMFLOW_NODE_SECRET_OMS")
    assert node_exec.is_allowed_http_auth_env("CUSTOM_WEBHOOK_SLACK")
    assert node_exec.is_allowed_http_auth_env("PARTNER_ERP_TOKEN")
    assert not node_exec.is_allowed_http_auth_env("DATABASE_URL")
    assert not node_exec.is_allowed_http_auth_env("DEEPSEEK_API_KEY")
    assert not node_exec.is_allowed_http_auth_env("S3_SECRET_KEY")


def test_oauth_secret_env_allowlist_and_safe_origin(monkeypatch) -> None:
    monkeypatch.setattr(
        oauth_flow,
        "get_settings",
        lambda: SimpleNamespace(
            app_env="production",
            app_domain="studio.acme.test",
            cors_origins="https://studio.acme.test,https://ops.acme.test",
            oauth_allowed_secret_env_vars="ERP_OAUTH_SECRET",
        ),
    )
    assert oauth_flow.is_allowed_oauth_secret_env("GITHUB_CLIENT_SECRET")
    assert oauth_flow.is_allowed_oauth_secret_env("OAUTH_CUSTOM_SECRET_OZON")
    assert oauth_flow.is_allowed_oauth_secret_env("ERP_OAUTH_SECRET")
    assert not oauth_flow.is_allowed_oauth_secret_env("DATABASE_URL")
    assert not oauth_flow.is_allowed_oauth_secret_env("OAUTH_TOKEN_ENCRYPTION_KEY")

    assert oauth_flow.safe_app_origin("https://studio.acme.test") == "https://studio.acme.test"
    assert oauth_flow.safe_app_origin("https://ops.acme.test/") == "https://ops.acme.test"
    with pytest.raises(ValueError):
        oauth_flow.safe_app_origin("http://studio.acme.test")
    with pytest.raises(ValueError):
        oauth_flow.safe_app_origin("https://evil.attacker.test")


def test_storage_key_normalization_and_ssrf_redirect_guard(monkeypatch) -> None:
    assert storage.managed_object_key("/api/media/raw//workspaces/ws-1/a.png") == "workspaces/ws-1/a.png"
    assert storage.managed_object_key("/api/media/raw/workspaces/ws-1/a.png") == "workspaces/ws-1/a.png"
    assert storage.managed_object_key("/media/../../etc/passwd") is None

    # Direct loopback URL is rejected before any HTTP call.
    assert asyncio.run(storage.load_binary_ref("http://127.0.0.1:8000/api/state")) is None

    requested_urls: list[str] = []

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            assert kwargs.get("follow_redirects") is False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def stream(self, method: str, url: str):
            requested_urls.append(url)

            async def _iter():
                if False:
                    yield b""

            resp = SimpleNamespace(
                status_code=302,
                is_redirect=True,
                headers={"location": "http://127.0.0.1:8000/internal"},
                raise_for_status=lambda: None,
                aiter_bytes=lambda: _iter(),
            )

            class _Ctx:
                async def __aenter__(self):
                    return resp

                async def __aexit__(self, *args):
                    return False

            return _Ctx()

    def selective_ssrf(url: str) -> str:
        if "127.0.0.1" in url:
            raise ValueError("blocked loopback")
        return url

    from app.workbench import shape as workbench_shape

    monkeypatch.setattr(workbench_shape, "assert_public_http_url", selective_ssrf)
    monkeypatch.setattr(storage.httpx, "AsyncClient", FakeAsyncClient)
    assert asyncio.run(storage.load_binary_ref("https://public.acme.test/start.png")) is None
    assert requested_urls == ["https://public.acme.test/start.png"]


def test_ai_rank_supports_single_char_cjk() -> None:
    items = [
        {"id": "1", "title": "茶具套装", "content": "耐高温玻璃茶壶"},
        {"id": "2", "title": "蓝牙耳机", "content": "降噪长续航"},
    ]
    ranked = rank("茶", items, text_of=lambda item: f"{item['title']} {item['content']}", limit=5)
    assert len(ranked) == 1
    assert ranked[0]["title"] == "茶具套装"


def test_login_limiter_email_key_and_bounded_fallback() -> None:
    assert login_limiter.login_email_key(" Admin@Acme.Test ") == login_limiter.login_email_key(
        "admin@acme.test"
    )
    assert login_limiter.login_email_key("admin@acme.test").startswith("ecom:auth:login:email:")
    now = [100.0]
    limiter = login_limiter.LoginRateLimiter(
        attempts=3, window_seconds=60, clock=lambda: now[0], max_fallback_keys=100
    )
    async def _fill() -> None:
        for i in range(130):
            await limiter.record_failure(None, f"id-{i}", f"ip-{i}")

    asyncio.run(_fill())
    assert len(limiter._fallback) <= 100


def test_listing_release_expired_approval_allows_refreeze_and_submitting_can_resolve() -> None:
    async def _run() -> None:
        store = MemoryStore()
        service = ListingReleaseService(store)
        draft = {"sku": "SKU-1", "offer_id": "OFFER-1", "title": "Test"}

        first = await service.freeze(
            workspace_id="ws-1",
            actor_id="creator",
            platform="ozon",
            store_ref="store-a",
            market="RU",
            draft=draft,
            idempotency_key="freeze-k1",
        )
        approved_first = await service.approve(
            "ws-1",
            first.id,
            actor_id="reviewer",
            expected_sha=first.preview_sha256,
            idempotency_key="approve-k1",
        )
        # Simulate approval TTL expiration in store.
        expired_copy = store.items[("ws-1", approved_first.id)]
        expired_copy.approval_expires_at = datetime(2020, 1, 1, tzinfo=timezone.utc)

        assert expired_copy.public()["approval_expired"] is True

        # Expired approval must not deadlock re-freezing the same content.
        second = await service.freeze(
            workspace_id="ws-1",
            actor_id="creator",
            platform="ozon",
            store_ref="store-a",
            market="RU",
            draft=draft,
            idempotency_key="freeze-k2",
        )
        assert second.id != first.id

        # Rejecting an APPROVED release must keep approved_by/approved_at audit trail.
        approved_second = await service.approve(
            "ws-1",
            second.id,
            actor_id="reviewer-2",
            expected_sha=second.preview_sha256,
            idempotency_key="approve-k2",
        )
        rejected = await service.reject(
            "ws-1",
            approved_second.id,
            actor_id="reviewer-3",
            expected_sha=approved_second.preview_sha256,
            idempotency_key="reject-k2",
            reason="price_update",
        )
        assert rejected.status == STATUS_REJECTED
        assert rejected.approved_by == "reviewer-2"
        assert rejected.approved_at is not None

        # Crash-interrupted SUBMITTING release must be resolvable.
        third = await service.freeze(
            workspace_id="ws-1",
            actor_id="creator",
            platform="amazon",
            store_ref="store-a",
            market="DE",
            draft=draft,
            idempotency_key="freeze-k3",
        )
        approved_third = await service.approve(
            "ws-1",
            third.id,
            actor_id="reviewer-4",
            expected_sha=third.preview_sha256,
            idempotency_key="approve-k3",
        )
        store.items[("ws-1", approved_third.id)].status = STATUS_SUBMITTING
        resolved = await service.resolve(
            "ws-1",
            approved_third.id,
            actor_id="reviewer-5",
            resolved_status=STATUS_CONFIRMED,
            external_ref="OZON-999",
            note="verified in seller portal",
            idempotency_key="resolve-k3",
        )
        assert resolved.status == STATUS_CONFIRMED
        assert resolved.external_ref == "OZON-999"
        assert resolved.approved_by == "reviewer-4"

    asyncio.run(_run())


def test_ozon_preflight_validation_and_empty_items_polling() -> None:
    bad_draft = {
        "offer_id": "OFFER-BAD",
        "title": "Scarf",
        "price": 0.004,
        "description_category_id": True,
        "type_id": 12.5,
        "vat": "0",
        "images": ["/api/media/raw/secret.jpg"],
    }
    errors = ozon_preflight_errors(bad_draft, currency="RUB", production=True)
    assert "listing_ozon_price_invalid" in errors
    assert "listing_ozon_description_category_id_missing" in errors
    assert "listing_ozon_type_id_missing" in errors
    assert "listing_ozon_https_images_required" in errors

    calls = {"info": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v3/product/import":
            return httpx.Response(200, json={"result": {"task_id": 777}})
        if request.url.path == "/v1/product/import/info":
            calls["info"] += 1
            if calls["info"] == 1:
                return httpx.Response(200, json={"result": {"items": []}})
            return httpx.Response(
                200,
                json={
                    "result": {
                        "items": [
                            {
                                "offer_id": "OFFER-OK",
                                "product_id": 55501,
                                "status": "imported",
                                "errors": [],
                            }
                        ]
                    }
                },
            )
        raise AssertionError(f"unexpected {request.url.path}")

    publisher = OzonSellerPublisher(
        client_id="cid",
        api_key="akey",
        currency="RUB",
        poll_interval=0.0,
        poll_timeout=5.0,
        client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )
    outcome = asyncio.run(
        publisher.publish(
            {
                "offer_id": "OFFER-OK",
                "title": "Test Scarf",
                "price": 1990,
                "description_category_id": 41777465,
                "type_id": 93263,
                "vat": "0",
                "images_manual": True,
            },
            idempotency_key="submit:1",
        )
    )
    assert outcome.status == "CONFIRMED"
    assert outcome.external_ref == "777"
    assert calls["info"] == 2


def test_cost_csv_handles_bom_whitespace_and_formula_injection() -> None:
    raw = "\ufeff sku_code , currency , price \nSKU-1,RUB,120.5\n"
    rows = parse_rows(raw)
    assert len(rows) == 1
    assert rows[0]["sku_code"] == "SKU-1"
    assert rows[0]["profile"] == {"currency": "RUB", "price": 120.5}

    csv_out = to_csv(
        [
            {"sku_code": "=CMD|' /C calc'!A0", "cost_profile": {"currency": "RUB", "price": 10}},
            {"sku_code": "+SUM(A1:A2)", "cost_profile": {}},
            {"sku_code": "@HYPERLINK", "cost_profile": {}},
        ]
    )
    lines = csv_out.splitlines()
    assert lines[1].startswith("'=CMD")
    assert lines[2].startswith("'+SUM")
    assert lines[3].startswith("'@HYPERLINK")


def test_ozon_product_image_handles_extra_model_claims_and_blank_points(monkeypatch) -> None:
    async def fake_translate(title: str, _sub: str, _lang: str) -> tuple[str, str]:
        return f"RU:{title}", ""

    monkeypatch.setattr(ozon_product_image, "translate_overlay", fake_translate)
    base = vlm_planner.build_offline_visual_plan("杯子", ["耐高温", " ", "易清洗"], {})
    base.claim_evidence = [
        ozon_product_image.ProductClaimEvidence(
            claim="耐高温", evidence="实拍标签", status="model_checked"
        ),
        ozon_product_image.ProductClaimEvidence(
            claim="额外识别卖点", evidence="材质说明", status="model_checked"
        ),
    ]
    plan = asyncio.run(
        ozon_product_image.apply_ozon_profile(
            base,
            product_name="杯子",
            selling_points=["耐高温", " ", "易清洗"],
            source_count=1,
            competitor_count=0,
        )
    )
    assert len(plan.claim_evidence) == 3
    by_claim = {item.claim: item for item in plan.claim_evidence}
    assert "额外识别卖点" in by_claim
    assert by_claim["额外识别卖点"].localized_claim == "RU:额外识别卖点"
    assert by_claim["易清洗"].localized_claim == "RU:易清洗"


def test_mcp_rejects_falsy_non_dict_params_and_arguments() -> None:
    async def noop_audit(_record: dict) -> None:
        return None

    resp1, status1 = asyncio.run(
        mcp_dispatch(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": []},
            role="admin",
            workspace_id="ws-1",
            audit=noop_audit,
        )
    )
    assert status1 == 400
    assert resp1 is not None
    assert resp1["error"]["code"] == -32602

    resp2, _status2 = asyncio.run(
        mcp_dispatch(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": "list_skus", "arguments": []},
            },
            role="admin",
            workspace_id="ws-1",
            audit=noop_audit,
        )
    )
    assert resp2 is not None
    assert resp2["error"]["code"] == -32602


def test_intel_advisor_deduplicates_already_retried_collection_jobs() -> None:
    now = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
    suggestions = advisor.build_suggestions(
        tasks=[],
        skus=[],
        releases=[],
        collections=[
            {
                "id": "job-old",
                "platform": "ozon",
                "store_ref": "store-1",
                "market": "RU",
                "kind": "sales_snapshot",
                "status": "FAILED",
                "attempts": 1,
                "max_attempts": 3,
                "retry_of": None,
            },
            {
                "id": "job-child",
                "platform": "ozon",
                "store_ref": "store-1",
                "market": "RU",
                "kind": "sales_snapshot",
                "status": "QUEUED",
                "attempts": 0,
                "max_attempts": 3,
                "retry_of": "job-old",
            },
        ],
        now=now,
        threshold=7.0,
        window_hours=24,
    )
    assert not any(s.get("rule") == "collection_retry" for s in suggestions)


def test_intel_readiness_requires_https_for_url_capabilities() -> None:
    result = readiness.evaluate(
        {
            "LISTING_PUBLISHER_URL": "http://insecure-listing.acme.test",
            "LISTING_PUBLISHER_TOKEN": "real-token",
            "S3_PUBLIC_BASE_URL": "http://10.0.0.2:9000/ecom-assets",
            "INTEL_DIGEST_WEBHOOK": "http://insecure-hook.acme.test/digest",
            "COMMERCE_DATA_GATEWAY_URL": "http://insecure-data.acme.test",
            "COMMERCE_DATA_GATEWAY_TOKEN": "real-token",
            "COMMERCE_DATA_GATEWAY_SCOPES": '[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"approved-store"}]',
            "AI_BRIDGE_TOKEN": "bridge-secret",
        }
    )
    blocked = {item["id"]: item for item in result["blocked"]}
    assert blocked["listing_publish"]["reason"] == "requires_https"
    assert blocked["ozon_media_https"]["reason"] == "requires_https"
    assert blocked["digest_delivery"]["reason"] == "requires_https"
    assert blocked["commerce_data"]["reason"] == "requires_https"


def test_telemetry_traces_endpoint_avoids_duplicate_suffix() -> None:
    assert _traces_endpoint("https://otlp.acme.test") == "https://otlp.acme.test/v1/traces"
    assert _traces_endpoint("https://otlp.acme.test/") == "https://otlp.acme.test/v1/traces"
    assert (
        _traces_endpoint("https://otlp.acme.test/v1/traces")
        == "https://otlp.acme.test/v1/traces"
    )


def test_production_readiness_rejects_example_domains_and_supports_openai_provider(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    base = {
        "APP_ENV": "production",
        "APP_DOMAIN": "studio.acme.test",
        "APP_PUBLIC_URL": "https://studio.acme.test",
        "ACME_EMAIL": "ops@acme.test",
        "POSTGRES_USER": "user",
        "POSTGRES_DB": "app",
        "POSTGRES_PASSWORD": "strong-database-password",
        "DATABASE_URL": "postgresql+asyncpg://user:strong-database-password@postgres/app",
        "REDIS_URL": "redis://redis:6379/0",
        "CORS_ORIGINS": "https://studio.acme.test",
        "OAUTH_TOKEN_ENCRYPTION_KEY": Fernet.generate_key().decode("ascii"),
        "METRICS_TOKEN": "strong-metrics",
        "GRAFANA_ADMIN_PASSWORD": "strong-grafana",
        "VLM_PROVIDER": "openai",
        "OPENAI_API_KEY": "strong-openai",
        "S3_ACCESS_KEY": "strong-s3-access",
        "S3_SECRET_KEY": "strong-s3-secret",
        "S3_ENDPOINT_URL": "https://storage.acme.test",
        "S3_BUCKET_NAME": "ecom-assets",
        "S3_PUBLIC_BASE_URL": "http://storage.acme.test/ecom-assets",
        "COMFYUI_MODE": "serverless",
        "COMFYUI_SERVERLESS_URL": "https://image.acme.test",
        "COMFYUI_API_KEY": "strong-image",
        "COMFYUI_VIDEO_MODE": "serverless",
        "COMFYUI_VIDEO_SERVERLESS_URL": "https://video.acme.test",
        "COMFYUI_VIDEO_API_KEY": "strong-video",
        "LISTING_OZON_CLIENT_ID": "ozon-client",
        "LISTING_OZON_API_KEY": "ozon-key",
        "LISTING_OZON_BASE_URL": "https://api-seller.ozon.ru",
        "LISTING_OZON_CURRENCY": "RUB",
        "LISTING_WRITE_WORKSPACE_ID": "workspace-acme",
        "LISTING_WRITE_PLATFORM": "ozon",
        "LISTING_WRITE_STORE_REF": "acme-ozon",
        "LISTING_WRITE_MARKET": "RU",
        "LISTING_WRITE_AUTHORIZATION_VERSION": "auth-acme-001",
        "COMMERCE_DATA_GATEWAY_URL": "https://data.acme.test/v1/store-snapshots",
        "COMMERCE_DATA_GATEWAY_TOKEN": "strong-data",
        "COMMERCE_DATA_GATEWAY_SCOPES": '[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"approved-store"}]',
        "GPU_LEASE_ENABLED": "true",
        "ALERT_WEBHOOK_URL": "https://alerts.acme.test/ecomflow",
        "PROMETHEUS_REMOTE_WRITE_URL": "https://metrics.acme.test/api/v1/write",
        "PROMETHEUS_REMOTE_WRITE_TOKEN": "test-long-term-metrics-token",
        "OTEL_EXPORTER_OTLP_ENDPOINT": "https://otlp.acme.test",
    }
    openai_env = tmp_path / "openai.env"
    openai_env.write_text("\n".join(f"{k}={v}" for k, v in base.items()) + "\n", encoding="utf-8")
    monkeypatch.setattr(
        sys, "argv", ["production_readiness.py", "--env-file", str(openai_env), "--skip-network"]
    )
    assert production_readiness.main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ready"] is True
    assert any("S3_PUBLIC_BASE_URL" in w for w in report["warnings"])

    example_vals = dict(base)
    example_vals["S3_ENDPOINT_URL"] = "https://s3.example.com"
    example_vals["ALERT_WEBHOOK_URL"] = "https://alerts.example.org/hook"
    example_vals["OTEL_EXPORTER_OTLP_ENDPOINT"] = "https://otlp.example.net"
    example_env = tmp_path / "example.env"
    example_env.write_text(
        "\n".join(f"{k}={v}" for k, v in example_vals.items()) + "\n", encoding="utf-8"
    )
    monkeypatch.setattr(
        sys, "argv", ["production_readiness.py", "--env-file", str(example_env), "--skip-network"]
    )
    assert production_readiness.main() == 1
    errors = json.loads(capsys.readouterr().out)["errors"]
    assert any("S3_ENDPOINT_URL" in e for e in errors)
    assert any("ALERT_WEBHOOK_URL" in e for e in errors)
    assert any("OTEL_EXPORTER_OTLP_ENDPOINT" in e for e in errors)


def test_asset_lifecycle_prefix_scoping_blocks_cross_workspace_access() -> None:
    assert asset_lifecycle._effective_s3_prefix("ws-a", "") == "workspaces/ws-a/"
    assert asset_lifecycle._effective_s3_prefix("ws-a", "uploads/") == "workspaces/ws-a/uploads/"
    assert asset_lifecycle._effective_s3_prefix("ws-a", "workspaces/ws-a/hero.png") == "workspaces/ws-a/hero.png"
    assert asset_lifecycle._effective_s3_prefix("ws-a", "workspaces/ws-b/secret.png") is None
