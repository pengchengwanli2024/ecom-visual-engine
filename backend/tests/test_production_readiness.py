import json
import sys
from pathlib import Path

from scripts import production_readiness


VALID = {
    "APP_ENV": "production",
    "APP_DOMAIN": "studio.acme.test",
    "APP_PUBLIC_URL": "https://studio.acme.test",
    "ACME_EMAIL": "ops@acme.test",
    "DATABASE_URL": "postgresql+asyncpg://user:strong@postgres/app",
    "CORS_ORIGINS": "https://studio.acme.test",
    "OAUTH_TOKEN_ENCRYPTION_KEY": "strong-fernet-equivalent",
    "METRICS_TOKEN": "strong-metrics",
    "GRAFANA_ADMIN_PASSWORD": "strong-grafana",
    "DEEPSEEK_API_KEY": "strong-deepseek",
    "S3_ACCESS_KEY": "strong-s3-access",
    "S3_SECRET_KEY": "strong-s3-secret",
    "LOCAL_VLM_QA_ENABLED": "true",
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
    "TLS_MODE": "mounted",
    "TLS_CERT_PATH": "/no-such-ecomflow-drill/fullchain.pem",
    "TLS_KEY_PATH": "/no-such-ecomflow-drill/privkey.pem",
    "TLS_CHAIN_PATH": "/no-such-ecomflow-drill/chain.pem",
    "SECRET_CUSTODY_MODE": "file-mount",
    "SECRET_CUSTODY_ROOT": "/no-such-ecomflow-custody",
    "NOTIFY_CHANNEL_CANDIDATE": "feishu",
    "NOTIFY_CHANNEL_CONFIRMATION": "pending",
    "NOTIFY_TRANSPORT": "drill-file",
    "RETENTION_BACKEND": "local-volume",
    "PROMETHEUS_RETENTION": "30d",
}


def _assert_foundation_blocked(report: dict) -> None:
    assert report["foundation_ready"] is False
    assert report["ready"] is False
    text = "\n".join(report["errors"])
    assert "正式证书未验收" in text
    assert "密钥托管未完成" in text
    assert "通知渠道待确认" in text
    assert "不是长期存储完成" in text
    assert report["foundation"]["claims"]["production_hardened"] is False
    assert report["foundation"]["claims"]["notifications_reachable"] is False
    assert report["foundation"]["notifications"]["connected"] is False
    assert report["foundation"]["retention"]["long_term_complete"] is False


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


def test_business_complete_configuration_stays_foundation_blocked(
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
    assert production_readiness.main() == 1
    captured = capsys.readouterr().out
    report = json.loads(captured)
    assert report["business_ready"] is True
    _assert_foundation_blocked(report)
    assert "strong-s3-secret" not in captured
    assert "strong-metrics" not in captured
    assert "strong-listing" not in captured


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
    assert report["business_ready"] is False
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
    assert production_readiness.main() == 1
    report = json.loads(capsys.readouterr().out)
    assert report["business_ready"] is True
    assert not any("Ozon" in item or "上架" in item for item in report["errors"])
    _assert_foundation_blocked(report)
