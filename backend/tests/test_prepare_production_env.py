from pathlib import Path

from scripts.prepare_production_env import GENERATED_KEYS, build_environment


def test_generated_keys_replace_placeholders_only():
    template = "\n".join(
        [
            "APP_ENV=production",
            "APP_DOMAIN=studio.example.com",
            "OAUTH_TOKEN_ENCRYPTION_KEY=CHANGE_ME_FERNET_KEY",
            "METRICS_TOKEN=CHANGE_ME",
            "GRAFANA_ADMIN_PASSWORD=CHANGE_ME",
            "DEEPSEEK_API_KEY=",
        ]
    )
    content, remaining = build_environment(template)
    values = dict(
        line.split("=", 1)
        for line in content.splitlines()
        if "=" in line and not line.startswith("#")
    )
    assert set(GENERATED_KEYS) <= set(values)
    assert all("CHANGE_ME" not in values[key] for key in GENERATED_KEYS)
    assert values["APP_DOMAIN"] == "studio.example.com"
    assert remaining == ["APP_DOMAIN", "DEEPSEEK_API_KEY"]


def test_same_template_generates_independent_secrets():
    template = "\n".join(
        f"{key}=CHANGE_ME" for key in sorted(GENERATED_KEYS)
    )
    first, _ = build_environment(template)
    second, _ = build_environment(template)
    assert first != second


def test_production_example_has_known_remaining_operator_fields():
    root = Path(__file__).resolve().parents[2]
    content, remaining = build_environment(
        (root / ".env.production.example").read_text(encoding="utf-8")
    )
    assert "OAUTH_TOKEN_ENCRYPTION_KEY=" in content
    assert "DEEPSEEK_API_KEY" in remaining
    assert "APP_DOMAIN" in remaining
    assert "COMFYUI_VIDEO_SERVERLESS_URL" in remaining
    assert "LISTING_PUBLISHER_TOKEN" in remaining
    assert "COMMERCE_DATA_GATEWAY_TOKEN" in remaining
    assert "TLS_CERT_PATH" in remaining
    assert "TLS_KEY_PATH" in remaining
    assert "SECRET_CUSTODY_ROOT" in remaining
    assert "NOTIFY_CHANNEL_CONFIRMATION" in remaining
    assert "RETENTION_BACKEND" in remaining
    assert "RETENTION_OFFBOX_URI" in remaining
