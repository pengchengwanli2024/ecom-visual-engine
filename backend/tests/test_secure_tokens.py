import pytest
from cryptography.fernet import Fernet, InvalidToken

from app.config import Settings
from app.workbench import secure_tokens


def test_external_tokens_round_trip_with_fernet(monkeypatch) -> None:
    key = Fernet.generate_key().decode("utf-8")
    monkeypatch.setattr(
        secure_tokens.settings, "oauth_token_encryption_key", key
    )
    encrypted = secure_tokens.encrypt_external_token("provider-secret")
    assert encrypted != "provider-secret"
    assert secure_tokens.decrypt_external_token(encrypted) == "provider-secret"


def test_external_tokens_read_previous_key_and_write_with_primary(monkeypatch) -> None:
    old = Fernet.generate_key()
    new = Fernet.generate_key()
    settings = Settings(_env_file=None, oauth_token_encryption_key=new.decode(), oauth_token_decryption_keys=old.decode())
    monkeypatch.setattr(secure_tokens, "settings", settings)
    saved = Fernet(old).encrypt(b"old-token").decode()

    recovered = None
    try:
        recovered = secure_tokens.decrypt_external_token(saved)
    except ValueError:
        pass
    assert recovered == "old-token"
    fresh = secure_tokens.encrypt_external_token("new-token").encode()
    assert Fernet(new).decrypt(fresh) == b"new-token"
    with pytest.raises(InvalidToken):
        Fernet(old).decrypt(fresh)


def test_invalid_decryption_key_is_rejected_without_printing_credentials() -> None:
    additional = "sensitive-malformed-key"
    with pytest.raises(ValueError, match="OAUTH_TOKEN_DECRYPTION_KEYS") as error:
        Settings(_env_file=None, oauth_token_encryption_key=Fernet.generate_key().decode(), oauth_token_decryption_keys=additional)
    assert additional not in str(error.value)


def test_production_rejects_missing_or_default_secrets() -> None:
    with pytest.raises(ValueError, match="OAUTH_TOKEN_ENCRYPTION_KEY"):
        Settings(
            _env_file=None,
            app_env="production",
            oauth_token_encryption_key="",
            s3_access_key="strong-access",
            s3_secret_key="strong-secret",
        )

    with pytest.raises(ValueError, match="Fernet"):
        Settings(
            _env_file=None,
            app_env="production",
            oauth_token_encryption_key="invalid-key",
            s3_access_key="strong-access",
            s3_secret_key="strong-secret",
        )

    with pytest.raises(ValueError, match="default S3 access key"):
        Settings(
            _env_file=None,
            app_env="production",
            oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
            s3_access_key="minioadmin",
            s3_secret_key="minioadmin",
        )

    with pytest.raises(ValueError, match="default S3 access key"):
        Settings(
            _env_file=None,
            app_env="production",
            oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
            s3_access_key="CHANGE_ME",
            s3_secret_key="strong-secret",
        )

    with pytest.raises(ValueError, match="DATABASE_URL"):
        Settings(
            _env_file=None,
            app_env="production",
            database_url="postgresql+asyncpg://u:CHANGE_ME@db/app",
            oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
            s3_access_key="strong-access",
            s3_secret_key="strong-secret",
        )

    with pytest.raises(ValueError, match="METRICS_TOKEN"):
        Settings(
            _env_file=None,
            app_env="production",
            oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
            s3_access_key="strong-access",
            s3_secret_key="strong-secret",
            metrics_token="",
        )

    production = Settings(
        _env_file=None,
        app_env="production",
        oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
        s3_access_key="strong-access",
        s3_secret_key="strong-secret",
        metrics_token="strong-metrics-token",
        grafana_admin_password="strong-grafana-password",
        otel_exporter_otlp_endpoint="http://jaeger:4318",
        listing_publisher_url="https://commerce.example.com/v1/listings/submit",
        listing_publisher_token="strong-publisher-token",
        commerce_data_gateway_url="https://commerce.example.com/v1/store-snapshots",
        commerce_data_gateway_token="strong-data-token",
        commerce_data_gateway_scopes='[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"approved-store"}]',
    )
    assert production.app_env == "production"

    with pytest.raises(ValueError, match="either the listing gateway"):
        Settings(
            _env_file=None,
            app_env="production",
            oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
            s3_access_key="strong-access",
            s3_secret_key="strong-secret",
            metrics_token="strong-metrics-token",
            grafana_admin_password="strong-grafana-password",
            otel_exporter_otlp_endpoint="http://jaeger:4318",
            listing_publisher_url="",
            listing_publisher_token="strong-publisher-token",
            commerce_data_gateway_url="https://commerce.example.com/v1/store-snapshots",
            commerce_data_gateway_token="strong-data-token",
            commerce_data_gateway_scopes='[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"approved-store"}]',
        )

    direct_ozon = Settings(
        _env_file=None,
        app_env="production",
        oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
        s3_access_key="strong-access",
        s3_secret_key="strong-secret",
        metrics_token="strong-metrics-token",
        grafana_admin_password="strong-grafana-password",
        otel_exporter_otlp_endpoint="http://jaeger:4318",
        listing_publisher_url="",
        listing_publisher_token="",
        listing_ozon_client_id="strong-ozon-client",
        listing_ozon_api_key="strong-ozon-key",
        commerce_data_gateway_url="https://commerce.example.com/v1/store-snapshots",
        commerce_data_gateway_token="strong-data-token",
        commerce_data_gateway_scopes='[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"approved-store"}]',
    )
    assert direct_ozon.listing_ozon_client_id == "strong-ozon-client"

    with pytest.raises(ValueError, match="both LISTING_OZON"):
        Settings(
            _env_file=None,
            app_env="production",
            oauth_token_encryption_key=Fernet.generate_key().decode("utf-8"),
            s3_access_key="strong-access",
            s3_secret_key="strong-secret",
            metrics_token="strong-metrics-token",
            grafana_admin_password="strong-grafana-password",
            otel_exporter_otlp_endpoint="http://jaeger:4318",
            listing_ozon_client_id="strong-ozon-client",
            listing_ozon_api_key="",
            commerce_data_gateway_url="https://commerce.example.com/v1/store-snapshots",
            commerce_data_gateway_token="strong-data-token",
            commerce_data_gateway_scopes='[{"workspace_id":"workspace_default","platform":"ozon","store_ref":"approved-store"}]',
        )
