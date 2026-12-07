import json
import sys
from pathlib import Path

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
    "COMMERCE_DATA_GATEWAY_URL": "https://data.acme.test/v1/store-snapshots",
    "COMMERCE_DATA_GATEWAY_TOKEN": "strong-data",
    "GPU_LEASE_ENABLED": "true",
    "ALERT_WEBHOOK_URL": "https://alerts.acme.test/ecomflow",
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
    assert report["formal_acceptance"] is False
    assert report["foundation_ready"] is False
    assert report["long_term_complete"] is False
    hooks = report["webhook_readiness"]
    assert hooks["formal_acceptance"] is False
    assert hooks["foundation_ready"] is False
    assert hooks["long_term_complete"] is False
    assert hooks["notifications_reachable"] is False
    assert hooks["configured_means_delivered"] is False
    assert "alerts.acme.test" not in json.dumps(hooks)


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
