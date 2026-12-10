import json
import sys
from pathlib import Path
import pytest

from cryptography.fernet import Fernet

from scripts import production_readiness


VALID = {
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
    "DEEPSEEK_API_KEY": "strong-deepseek",
    "S3_ACCESS_KEY": "strong-s3-access",
    "S3_SECRET_KEY": "strong-s3-secret",
    "S3_ENDPOINT_URL": "https://storage.acme.test",
    "S3_BUCKET_NAME": "ecom-assets",
    "S3_PUBLIC_BASE_URL": "https://storage.acme.test/ecom-assets",
    "LOCAL_VLM_QA_ENABLED": "true",
    "LOCAL_VLM_BASE_URL": "http://qa.acme.test/v1",
    "COMFYUI_MODE": "serverless",
    "COMFYUI_SERVERLESS_URL": "https://image.acme.test",
    "COMFYUI_API_KEY": "strong-image",
    "COMFYUI_VIDEO_MODE": "serverless",
    "COMFYUI_VIDEO_SERVERLESS_URL": "https://video.acme.test",
    "COMFYUI_VIDEO_API_KEY": "strong-video",
    "LISTING_PUBLISHER_URL": "https://listing.acme.test/v1/listings/submit",
    "LISTING_PUBLISHER_TOKEN": "strong-listing",
    "LISTING_WRITE_WORKSPACE_ID": "workspace-acme",
    "LISTING_WRITE_PLATFORM": "ozon",
    "LISTING_WRITE_STORE_REF": "acme-ozon",
    "LISTING_WRITE_MARKET": "RU",
    "LISTING_WRITE_AUTHORIZATION_VERSION": "auth-acme-001",
    "LISTING_OZON_CLIENT_ID": "acme-ozon-client",
    "LISTING_OZON_API_KEY": "strong-ozon-key",
    "COMMERCE_DATA_GATEWAY_URL": "https://data.acme.test/v1/store-snapshots",
    "COMMERCE_DATA_GATEWAY_TOKEN": "strong-data",
    "COMMERCE_DATA_GATEWAY_SCOPES": '[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"approved-store"}]',
    "GPU_LEASE_ENABLED": "true",
    "ALERT_WEBHOOK_URL": "https://alerts.acme.test/ecomflow",
    "PROMETHEUS_REMOTE_WRITE_URL": "https://metrics.acme.test/api/v1/write",
    "PROMETHEUS_REMOTE_WRITE_TOKEN": "strong-write-token",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "https://otlp.acme.test",
}


def _env_file(path: Path, overrides: dict[str, str | None] | None = None) -> Path:
    values = dict(VALID)
    for key, value in (overrides or {}).items():
        if value is None:
            values.pop(key, None)
        else:
            values[key] = value
    path.write_text(
        "\n".join(f"{key}={value}" for key, value in values.items()) + "\n",
        encoding="utf-8",
    )
    return path


def test_offline_production_readiness_rejects_malformed_oauth_decryption_key(tmp_path, monkeypatch, capsys):
    invalid = "sensitive-invalid-candidate-key"
    env_file = _env_file(tmp_path / "rotate.env", {"OAUTH_TOKEN_DECRYPTION_KEYS": invalid})
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])

    assert production_readiness.main() == 1
    output = capsys.readouterr().out
    assert "OAUTH_TOKEN_DECRYPTION_KEYS" in output
    assert invalid not in output


def test_complete_production_configuration_passes_offline(
    tmp_path, monkeypatch, capsys
):
    env_file = _env_file(tmp_path / "complete.env")
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "production_readiness.py",
            "--env-file",
            str(env_file),
            "--skip-network",
        ],
    )
    assert production_readiness.main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ready"] is True
    assert report["errors"] == []
    assert not any("Ozon" in item for item in report["warnings"])


def test_ozon_gateway_requires_independent_read_credentials(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "no-seller-read.env", {
        "LISTING_OZON_CLIENT_ID": None, "LISTING_OZON_API_KEY": None,
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])
    assert production_readiness.main() == 1
    errors = json.loads(capsys.readouterr().out)["errors"]
    assert any("Seller 读取凭据" in error for error in errors)


def test_listing_gateway_cannot_borrow_direct_ozon_mode_in_preflight(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "missing-gateway-token.env", {
        "LISTING_PUBLISHER_TOKEN": None, "LISTING_WRITE_MARKET": "US",
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])
    assert production_readiness.main() == 1
    errors = json.loads(capsys.readouterr().out)["errors"]
    assert any("LISTING_PUBLISHER_TOKEN" in error for error in errors)
    assert any("ozon / RU" in error for error in errors)


def test_read_only_listing_recovery_keeps_authorized_ozon_readback_available(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "restored.env", {
        "LISTING_WRITES_ENABLED": "false", "LISTING_WRITE_AUTHORIZATION_VERSION": None,
        "LISTING_PUBLISHER_URL": None, "LISTING_PUBLISHER_TOKEN": None,
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])
    assert production_readiness.main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["listing_writes_enabled"] is False


@pytest.mark.parametrize("operation", ["PRICE", "FBS"])
def test_ozon_operation_requires_separate_authorization_and_stops_on_restore(tmp_path, monkeypatch, capsys, operation):
    env_file = tmp_path / "seller.env"
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])
    overrides = {f"LISTING_OZON_{operation}_WRITES_ENABLED": "true"}
    authorization = f"LISTING_OZON_{operation}_AUTHORIZATION_VERSION"
    enabled = f"ozon_{operation.lower()}_writes_enabled"
    _env_file(env_file, overrides)
    assert production_readiness.main() == 1
    assert any(authorization in error for error in json.loads(capsys.readouterr().out)["errors"])

    _env_file(env_file, {**overrides, authorization: "seller-scope-v1"})
    assert production_readiness.main() == 0
    assert json.loads(capsys.readouterr().out)[enabled] is True

    _env_file(env_file, {**overrides, "LISTING_WRITES_ENABLED": "false"})
    assert production_readiness.main() == 0
    assert json.loads(capsys.readouterr().out)[enabled] is False


def test_missing_commerce_gateway_fails_closed(tmp_path, monkeypatch, capsys):
    env_file = _env_file(
        tmp_path / "missing.env",
        {"COMMERCE_DATA_GATEWAY_TOKEN": None},
    )
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "production_readiness.py",
            "--env-file",
            str(env_file),
            "--skip-network",
        ],
    )
    assert production_readiness.main() == 1
    report = json.loads(capsys.readouterr().out)
    assert report["ready"] is False
    assert any("COMMERCE_DATA_GATEWAY_TOKEN" in item for item in report["errors"])


def test_digest_relay_requires_approved_workspace_and_channel(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "digest.env", {
        "INTEL_DIGEST_WEBHOOK": "https://notify.acme.test/digest",
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])
    assert production_readiness.main() == 1
    report = json.loads(capsys.readouterr().out)
    for name in ("INTEL_DIGEST_WORKSPACE_ID", "INTEL_DIGEST_CHANNEL_REF", "INTEL_DIGEST_AUTHORIZATION_VERSION"):
        assert any(name in error for error in report["errors"])


def test_paused_digest_delivery_does_not_require_relay_secrets(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "digest-paused.env", {
        "INTEL_DIGEST_WEBHOOK": "https://notify.acme.test/digest",
        "INTEL_DIGEST_DELIVERY_ENABLED": "false",
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])
    assert production_readiness.main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["digest_delivery_enabled"] is False
    assert any("运营日报推送已暂停" in item for item in report["warnings"])


def test_production_requires_authenticated_https_remote_metrics(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "metrics.env", {
        "PROMETHEUS_REMOTE_WRITE_URL": "https://metrics.acme.test/write?token=private",
        "PROMETHEUS_REMOTE_WRITE_TOKEN": None,
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])
    assert production_readiness.main() == 1
    output = capsys.readouterr().out
    errors = json.loads(output)["errors"]
    assert any("PROMETHEUS_REMOTE_WRITE_URL" in item for item in errors)
    assert any("PROMETHEUS_REMOTE_WRITE_TOKEN" in item for item in errors)
    assert "private" not in output


def test_direct_ozon_credentials_replace_listing_gateway(
    tmp_path, monkeypatch, capsys
):
    env_file = _env_file(
        tmp_path / "ozon.env",
        {
            "LISTING_PUBLISHER_URL": None,
            "LISTING_PUBLISHER_TOKEN": None,
            "LISTING_OZON_CLIENT_ID": "acme-ozon-client",
            "LISTING_OZON_API_KEY": "strong-ozon-key",
            "LISTING_OZON_BASE_URL": "https://api-seller.ozon.ru",
            "LISTING_OZON_CURRENCY": "RUB",
        },
    )
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "production_readiness.py",
            "--env-file",
            str(env_file),
            "--skip-network",
        ],
    )
    assert production_readiness.main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ready"] is True


def test_preflight_rejects_configuration_that_cannot_run_in_compose(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "invalid.env", {
        "DATABASE_URL": "postgresql+asyncpg://user:wrong@postgres/app",
        "S3_ENDPOINT_URL": None,
        "COMFYUI_API_KEY": None,
        "COMFYUI_SERVERLESS_URL": "https://",
        "LOCAL_VLM_BASE_URL": "http://127.0.0.1:1234/v1",
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])

    assert production_readiness.main() == 1
    errors = json.loads(capsys.readouterr().out)["errors"]
    for field in ("DATABASE_URL", "S3_ENDPOINT_URL", "COMFYUI_SERVERLESS_URL", "COMFYUI_API_KEY", "LOCAL_VLM_BASE_URL"):
        assert any(field in error for error in errors)


def test_local_comfyui_is_valid_for_images_and_video(tmp_path, monkeypatch, capsys):
    env_file = _env_file(tmp_path / "local.env", {
        "COMFYUI_MODE": "local",
        "COMFYUI_VIDEO_MODE": "local",
        "COMFYUI_BASE_URL": "http://gpu.internal:8188",
        "COMFYUI_SERVERLESS_URL": None,
        "COMFYUI_API_KEY": None,
        "COMFYUI_VIDEO_SERVERLESS_URL": None,
        "COMFYUI_VIDEO_API_KEY": None,
    })
    monkeypatch.setattr(sys, "argv", ["production_readiness.py", "--env-file", str(env_file), "--skip-network"])

    assert production_readiness.main() == 0
    assert json.loads(capsys.readouterr().out)["ready"] is True
