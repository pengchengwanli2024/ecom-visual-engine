from functools import lru_cache

from cryptography.fernet import Fernet
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.commerce.collection_scope import parse_collection_scopes


def oauth_fernet_keys(primary: str, decryption_keys: str = "") -> list[Fernet]:
    """Build the keyring in write-key order without exposing configuration values."""
    try:
        keys = [Fernet(primary.strip().encode("ascii"))]
    except ValueError:
        raise ValueError("OAUTH_TOKEN_ENCRYPTION_KEY must be a Fernet key") from None
    additional = dict.fromkeys(key.strip() for key in decryption_keys.split(",") if key.strip())
    additional.pop(primary.strip(), None)
    try:
        keys.extend(Fernet(key.encode("ascii")) for key in additional)
    except ValueError:
        raise ValueError("OAUTH_TOKEN_DECRYPTION_KEYS must contain only Fernet keys") from None
    return keys


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", hide_input_in_errors=True,
    )

    app_env: str = "development"
    app_domain: str = ""
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/ecom_visual"
    redis_url: str = "redis://localhost:6379/0"
    redis_pubsub_channel: str = "ecom:task_events"
    metrics_token: str = ""
    grafana_admin_password: str = ""
    otel_exporter_otlp_endpoint: str = ""
    login_rate_limit_attempts: int = 5
    login_rate_limit_window_seconds: int = 900
    # 只有部署在会覆盖 X-Forwarded-For 的反向代理之后才应打开；
    # 直连暴露时打开它等于让客户端自定义限流桶。
    trust_forwarded_for: bool = False
    # 请求体上限（字节）：超过直接在读入内存前拒绝，避免单请求打爆进程。
    max_request_bytes: int = 32 * 1024 * 1024
    cors_origins: str = (
        "http://127.0.0.1:5173,http://127.0.0.1:4173,"
        "http://127.0.0.1:8001,http://localhost:5173,http://localhost:8000"
    )

    s3_endpoint_url: str = "http://localhost:9000"
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket_name: str = "ecom-assets"
    s3_public_base_url: str = "http://localhost:9000/ecom-assets"
    s3_signed_url_ttl_seconds: int = 3600
    oauth_token_encryption_key: str = Field(default="", repr=False)
    oauth_token_decryption_keys: str = Field(default="", repr=False)
    # 允许 HTTP 节点与自定义 OAuth 引用的环境变量白名单（逗号分隔）；未列入且不匹配安全前缀的环境变量一律拒绝读取。
    http_node_allowed_env_vars: str = ""
    workflow_http_writes_enabled: bool = True
    oauth_allowed_secret_env_vars: str = ""

    vlm_provider: str = "gemini"
    gemini_api_key: str = ""
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_planner_model: str = "gpt-4o"
    openai_qa_model: str = "gpt-4o-mini"
    deepseek_api_key: str = ""
    deepseek_base_url: str = "https://api.deepseek.com/v1"
    deepseek_planner_model: str = "deepseek-chat"
    deepseek_qa_model: str = "deepseek-chat"
    local_vlm_api_key: str = "local"
    local_vlm_base_url: str = "http://127.0.0.1:1234/v1"
    local_vlm_model: str = "qwen3-1.7b"
    local_vlm_planner_supports_images: bool = False
    local_vlm_qa_model: str = "qwen2.5-vl-3b-instruct"
    local_vlm_qa_enabled: bool = True
    vlm_planner_model: str = "gemini-2.5-pro"
    vlm_qa_model: str = "gemini-2.5-flash"

    comfyui_mode: str = "local"
    comfyui_base_url: str = "http://127.0.0.1:8188"
    # 部署环境专属：外部 gpu-broker 换卡 + 无 SD1.5 时的模板覆盖
    gpu_broker_url: str = ""
    image_workflow_key: str = ""
    gpu_lease_enabled: bool = True
    gpu_lease_wait_seconds: int = 600
    comfyui_video_mode: str = "serverless"
    comfyui_video_serverless_url: str = ""
    comfyui_video_api_key: str = ""
    comfyui_serverless_url: str = ""
    comfyui_api_key: str = ""
    # Multi-Engine Cloud Media & Hybrid Compute Routing (Additive; local stays first-class)
    compute_routing_policy: str = "local_batch"  # local_batch | cloud_flagship | hybrid_draft_local_final_cloud
    nano_banana_model: str = "gemini-nano-banana-3"  # gemini-nano-banana-3 | gemini-nano-banana-2.1 | gemini-3.1-flash-image
    gemini_video_model: str = "gemini-omni-1.2-flash"  # or veo-2.0-generate-001 / veo-3.0-generate-preview
    kling_api_base_url: str = "https://api.klingai.com"
    kling_api_key: str = Field(default="", repr=False)
    kling_video_model: str = "kling-v2-master"
    seedance_api_base_url: str = ""
    seedance_api_key: str = Field(default="", repr=False)
    seedance_video_model: str = "seedance-2.0"
    listing_publisher_url: str = ""
    listing_publisher_token: str = ""
    listing_publisher_timeout_seconds: float = 30
    listing_writes_enabled: bool = True
    listing_write_workspace_id: str = ""
    listing_write_platform: str = ""
    listing_write_store_ref: str = ""
    listing_write_market: str = ""
    listing_write_authorization_version: str = ""
    # 直连 Ozon Seller API（不走中间网关）：填 Client-Id / Api-Key 即启用
    listing_ozon_client_id: str = ""
    listing_ozon_api_key: str = ""
    listing_ozon_base_url: str = "https://api-seller.ozon.ru"
    listing_ozon_currency: str = "RUB"
    listing_ozon_price_writes_enabled: bool = False
    listing_ozon_price_authorization_version: str = ""
    listing_ozon_fbs_writes_enabled: bool = False
    listing_ozon_fbs_authorization_version: str = ""
    commerce_data_gateway_url: str = ""
    commerce_data_gateway_token: str = ""
    commerce_data_gateway_scopes: str = ""
    commerce_data_gateway_timeout_seconds: float = 45
    # 运营日报推送：留空则显式跳过（不是静默成功），生产要求 https
    intel_digest_delivery_enabled: bool = True
    intel_digest_webhook: str = ""
    intel_digest_token: str = ""
    intel_digest_timeout_seconds: float = Field(default=10, gt=0, le=60)
    intel_digest_workspace_id: str = ""
    intel_digest_channel_ref: str = ""
    intel_digest_authorization_version: str = ""
    # 共享记忆/技能桥：chat hub 用这个 token 读写同一套数据
    ai_bridge_token: str = ""
    arq_max_jobs: int = 1
    qa_pass_score: float = 7.5
    qa_max_retries: int = 2
    render_stale_heartbeat_seconds: int = 180
    render_stale_pending_seconds: int = 600
    render_image_timeout_seconds: int = 600
    render_video_timeout_seconds: int = 1800

    @model_validator(mode="after")
    def validate_production_secrets(self) -> "Settings":
        production = self.app_env.strip().lower() == "production"
        if production and not usable_secret(self.oauth_token_encryption_key):
            raise ValueError("production requires OAUTH_TOKEN_ENCRYPTION_KEY")
        if self.oauth_token_encryption_key.strip() or self.oauth_token_decryption_keys.strip():
            oauth_fernet_keys(self.oauth_token_encryption_key, self.oauth_token_decryption_keys)
        if not production:
            return self
        if (
            not usable_secret(self.s3_access_key)
            or self.s3_access_key.strip().lower() in {"minioadmin", "admin"}
        ):
            raise ValueError("production must not use the default S3 access key")
        if (
            not usable_secret(self.s3_secret_key)
            or self.s3_secret_key.strip().lower() in {"minioadmin", "admin"}
        ):
            raise ValueError("production must not use the default S3 secret")
        if "change_me" in self.database_url.lower():
            raise ValueError("production DATABASE_URL still contains a placeholder")
        if not usable_secret(self.metrics_token):
            raise ValueError("production requires METRICS_TOKEN")
        if not usable_secret(self.grafana_admin_password):
            raise ValueError("production requires GRAFANA_ADMIN_PASSWORD")
        if not self.otel_exporter_otlp_endpoint.strip():
            raise ValueError("production requires OTEL_EXPORTER_OTLP_ENDPOINT")
        gateway_ready = self.listing_publisher_url.strip().startswith(
            "https://"
        ) and usable_secret(self.listing_publisher_token)
        ozon_client = usable_secret(self.listing_ozon_client_id)
        ozon_key = usable_secret(self.listing_ozon_api_key)
        if ozon_client != ozon_key:
            raise ValueError(
                "production requires both LISTING_OZON_CLIENT_ID and LISTING_OZON_API_KEY"
            )
        if ozon_client:
            if not self.listing_ozon_base_url.strip().startswith("https://"):
                raise ValueError("production LISTING_OZON_BASE_URL must use HTTPS")
            currency = self.listing_ozon_currency.strip().upper()
            if len(currency) != 3 or not currency.isalpha():
                raise ValueError("production LISTING_OZON_CURRENCY must be ISO 4217")
        if not gateway_ready and not (ozon_client and ozon_key):
            raise ValueError(
                "production requires either the listing gateway or direct Ozon credentials"
            )
        if self.listing_writes_enabled and self.listing_ozon_price_writes_enabled and (
            not ozon_client or not ozon_key
            or not usable_secret(self.listing_ozon_price_authorization_version)
            or not self.listing_write_workspace_id.strip() or not self.listing_write_store_ref.strip()
            or self.listing_write_platform.strip().lower() != "ozon" or self.listing_write_market.strip().upper() != "RU"
        ):
            raise ValueError("production Ozon price changes require direct credentials and explicit price authorization")
        if self.listing_writes_enabled and self.listing_ozon_fbs_writes_enabled and (
            not ozon_client or not ozon_key
            or not usable_secret(self.listing_ozon_fbs_authorization_version)
            or not self.listing_write_workspace_id.strip() or not self.listing_write_store_ref.strip()
            or self.listing_write_platform.strip().lower() != "ozon" or self.listing_write_market.strip().upper() != "RU"
        ):
            raise ValueError("production Ozon FBS writes require direct credentials and explicit shipping authorization")
        if not self.gpu_lease_enabled:
            raise ValueError("production requires GPU_LEASE_ENABLED=true")
        if not self.commerce_data_gateway_url.strip().startswith("https://"):
            raise ValueError("production requires COMMERCE_DATA_GATEWAY_URL")
        if not usable_secret(self.commerce_data_gateway_token):
            raise ValueError("production requires COMMERCE_DATA_GATEWAY_TOKEN")
        if not parse_collection_scopes(self.commerce_data_gateway_scopes):
            raise ValueError("production requires explicit COMMERCE_DATA_GATEWAY_SCOPES")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()


def usable_secret(value: str) -> bool:
    """空值和示例占位符都视为未配置，避免拿假密钥去请求模型。"""
    token = value.strip().lower()
    if not token:
        return False
    return (
        "your_" not in token
        and "changeme" not in token
        and "change_me" not in token
        and not token.endswith("_here")
    )
