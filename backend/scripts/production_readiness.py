"""Fail closed on incomplete production configuration."""

from __future__ import annotations

import argparse
import ipaddress
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

import httpx
from dotenv import dotenv_values
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.commerce.collection_scope import parse_collection_scopes
from app.config import oauth_fernet_keys

DOMAIN_NAME = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}")


def _present(values: dict[str, str | None], key: str) -> bool:
    value = str(values.get(key) or "").strip()
    lowered = value.lower()
    return bool(value) and "change_me" not in lowered and "your_" not in lowered


def _web_url(value: str | None, *, https_only: bool = True) -> bool:
    try:
        url = urlparse(value or "")
        if url.scheme not in ({"https"} if https_only else {"http", "https"}):
            return False
        host = url.hostname
        if (
            not host
            or host == "localhost"
            or _example_host(host.lower())
            or url.username
            or url.password
            or url.port == 0
        ):
            return False
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            return not any(character.isspace() for character in host)
        return not (address.is_loopback or address.is_unspecified)
    except ValueError:
        return False


def _example_host(host: str) -> bool:
    return any(host == domain or host.endswith(f".{domain}") for domain in ("example.com", "example.org", "example.net"))


def _check_database(values: dict[str, str | None], errors: list[str]) -> None:
    if not _present(values, "POSTGRES_PASSWORD") or values["POSTGRES_PASSWORD"] in {"postgres", "password"}:
        errors.append("POSTGRES_PASSWORD 须配置有效的生产密码")
    try:
        database = make_url(values.get("DATABASE_URL") or "")
    except (ArgumentError, ValueError):
        errors.append("DATABASE_URL 须为有效的 PostgreSQL asyncpg 连接串")
        return
    if (
        database.drivername != "postgresql+asyncpg"
        or not database.host
        or database.host in {"localhost", "127.0.0.1", "::1"}
        or not database.username
        or not database.database
        or not database.password
        or "change_me" in database.password.lower()
    ):
        errors.append("DATABASE_URL 须为容器可访问的 PostgreSQL asyncpg 连接串")
    elif database.host == "postgres" and (
        database.username != (values.get("POSTGRES_USER") or "ecom_user")
        or database.database != (values.get("POSTGRES_DB") or "ecom_visual")
        or database.password != values.get("POSTGRES_PASSWORD")
        or database.port not in {None, 5432}
    ):
        errors.append("DATABASE_URL 与 Compose PostgreSQL 初始化配置不一致")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--env-file", default=str(ROOT / ".env.production"))
    parser.add_argument("--skip-network", action="store_true")
    args = parser.parse_args()

    env_path = Path(args.env_file)
    if not env_path.is_file():
        print(json.dumps({"ready": False, "errors": [f"缺少 {env_path}"]}, ensure_ascii=False))
        return 1
    values = {
        str(key): str(value) if value is not None else None
        for key, value in dotenv_values(env_path).items()
    }
    errors: list[str] = []
    warnings: list[str] = []

    if (values.get("APP_ENV") or "").strip().lower() != "production":
        errors.append("APP_ENV 必须为 production")
    domain = (values.get("APP_DOMAIN") or "").strip().lower()
    public_url = str(values.get("APP_PUBLIC_URL") or "").strip()
    if not DOMAIN_NAME.fullmatch(domain):
        errors.append("APP_DOMAIN 必须是正式公网域名")
    if _example_host(domain):
        errors.append("APP_DOMAIN 仍是示例域名")
    if public_url.rstrip("/").lower() != f"https://{domain}" or not _web_url(public_url):
        errors.append("APP_PUBLIC_URL 必须是与 APP_DOMAIN 一致的 HTTPS 地址")
    acme_email = str(values.get("ACME_EMAIL") or "").strip()
    if "@" not in acme_email or _example_host(acme_email.lower().rsplit("@", 1)[-1]):
        errors.append("ACME_EMAIL 未配置")

    for key in (
        "OAUTH_TOKEN_ENCRYPTION_KEY",
        "METRICS_TOKEN",
        "GRAFANA_ADMIN_PASSWORD",
    ):
        if not _present(values, key):
            errors.append(f"{key} 未设置有效值")

    provider = (values.get("VLM_PROVIDER") or "deepseek").strip().lower()
    provider_key_map = {
        "deepseek": "DEEPSEEK_API_KEY",
        "openai": "OPENAI_API_KEY",
        "gemini": "GEMINI_API_KEY",
    }
    if provider not in provider_key_map:
        errors.append("VLM_PROVIDER 生产环境必须为 deepseek、openai 或 gemini")
    elif not _present(values, provider_key_map[provider]):
        errors.append(f"{provider_key_map[provider]} 未设置有效值")
    if _present(values, "OAUTH_TOKEN_ENCRYPTION_KEY"):
        try:
            oauth_fernet_keys(str(values["OAUTH_TOKEN_ENCRYPTION_KEY"]), values.get("OAUTH_TOKEN_DECRYPTION_KEYS") or "")
        except ValueError as exc:
            errors.append(str(exc))

    s3_key = str(values.get("S3_ACCESS_KEY") or "").lower()
    s3_secret = str(values.get("S3_SECRET_KEY") or "").lower()
    if (
        not _present(values, "S3_ACCESS_KEY")
        or not _present(values, "S3_SECRET_KEY")
        or s3_key in {"minioadmin", "admin"}
        or s3_secret in {"minioadmin", "admin"}
    ):
        errors.append("对象存储仍使用空值或默认凭据")
    for key in ("S3_ENDPOINT_URL", "S3_PUBLIC_BASE_URL"):
        if not _web_url(values.get(key), https_only=False):
            errors.append(f"{key} 须为有效的 HTTP(S) 地址")
    if not _present(values, "S3_BUCKET_NAME"):
        errors.append("S3_BUCKET_NAME 未配置")
    _check_database(values, errors)
    try:
        redis_url = urlparse(values.get("REDIS_URL") or "")
        redis_configured = redis_url.scheme in {"redis", "rediss"} and redis_url.hostname not in {
            None, "localhost", "127.0.0.1", "::1", "0.0.0.0",
        }
    except ValueError:
        redis_configured = False
    if not redis_configured:
        errors.append("REDIS_URL 须为容器可访问的 Redis 地址")

    origins = [
        item.strip()
        for item in str(values.get("CORS_ORIGINS") or "").split(",")
        if item.strip()
    ]
    if public_url.rstrip("/") not in origins or any(
        not _web_url(origin) or urlparse(origin).path or urlparse(origin).query or urlparse(origin).fragment
        for origin in origins
    ):
        errors.append("CORS_ORIGINS 必须包含 APP_PUBLIC_URL，并仅使用 HTTPS 源")

    visual_qa = str(values.get("LOCAL_VLM_QA_ENABLED") or "").lower() == "true"
    cloud_visual = provider in {"openai", "gemini"} and _present(values, f"{provider.upper()}_API_KEY")
    if visual_qa and not _web_url(values.get("LOCAL_VLM_BASE_URL"), https_only=False):
        errors.append("启用本地视觉 QA 时，LOCAL_VLM_BASE_URL 须为容器可访问的地址")
    if not visual_qa and not cloud_visual:
        errors.append("未配置语义视觉 QA：启用 LOCAL_VLM_QA 或配置 OpenAI/Gemini 视觉模型")

    video_mode = str(values.get("COMFYUI_VIDEO_MODE") or "").lower()
    video_url = str(values.get("COMFYUI_VIDEO_SERVERLESS_URL") or "").strip()
    image_mode = (values.get("COMFYUI_MODE") or "").strip().lower()
    image_url = (values.get("COMFYUI_SERVERLESS_URL") or "").strip()
    if image_mode == "serverless":
        if not _web_url(image_url):
            errors.append("COMFYUI_SERVERLESS_URL 必须是有效的 HTTPS 地址")
        if not _present(values, "COMFYUI_API_KEY"):
            errors.append("COMFYUI_API_KEY 未配置")
    elif image_mode != "local":
        errors.append("COMFYUI_MODE 必须为 serverless 或 local")
    if video_mode == "serverless":
        if not _web_url(video_url):
            errors.append("COMFYUI_VIDEO_SERVERLESS_URL 必须是 HTTPS 地址")
        if not _present(values, "COMFYUI_VIDEO_API_KEY"):
            errors.append("COMFYUI_VIDEO_API_KEY 未配置")
    elif video_mode != "local":
        errors.append("COMFYUI_VIDEO_MODE 必须为 serverless 或 local")
    if "local" in {image_mode, video_mode} and not _web_url(values.get("COMFYUI_BASE_URL"), https_only=False):
        errors.append("COMFYUI_BASE_URL 须为容器可访问的 ComfyUI 地址")

    listing_mode = str(values.get("LISTING_WRITES_ENABLED", "true") or "").strip().lower()
    if listing_mode not in {"true", "false"}:
        errors.append("LISTING_WRITES_ENABLED 须为 true 或 false")
    listing_writes_enabled = listing_mode == "true"
    if listing_mode == "false":
        warnings.append("上架写入已暂停，仍可通过已配置的 Seller 凭据核对 Ozon 台账。")
    listing_publisher = str(values.get("LISTING_PUBLISHER_URL") or "").strip()
    gateway_ready = (
        _web_url(listing_publisher)
        and _present(values, "LISTING_PUBLISHER_TOKEN")
    )
    if listing_publisher and not _web_url(listing_publisher):
        errors.append("LISTING_PUBLISHER_URL 必须是 HTTPS 上架提交网关")
    if listing_writes_enabled and listing_publisher and not _present(values, "LISTING_PUBLISHER_TOKEN"):
        errors.append("已配置 LISTING_PUBLISHER_URL，必须同时填写有效的 LISTING_PUBLISHER_TOKEN")
    ozon_client = _present(values, "LISTING_OZON_CLIENT_ID")
    ozon_key = _present(values, "LISTING_OZON_API_KEY")
    if ozon_client != ozon_key:
        errors.append("Ozon 直连必须同时配置 CLIENT_ID 和 API_KEY")
    if ozon_client:
        if not _web_url(values.get("LISTING_OZON_BASE_URL") or "https://api-seller.ozon.ru"):
            errors.append("LISTING_OZON_BASE_URL 必须是 HTTPS 地址")
        currency = str(values.get("LISTING_OZON_CURRENCY") or "RUB").strip().upper()
        if len(currency) != 3 or not currency.isascii() or not currency.isalpha():
            errors.append("LISTING_OZON_CURRENCY 必须是 ISO 4217 币种")
        if not _web_url(values.get("S3_PUBLIC_BASE_URL"), https_only=True):
            warnings.append(
                "S3_PUBLIC_BASE_URL 非公网 HTTPS：Ozon 自动传图无法通过预检，仅可使用手动传图模式"
            )
    if listing_writes_enabled and not gateway_ready and not (ozon_client and ozon_key):
        errors.append("必须配置上架网关或 Ozon Seller 直连凭据")
    listing_platform = str(values.get("LISTING_WRITE_PLATFORM") or "").strip().lower()
    if listing_platform == "ozon" and (gateway_ready or not listing_writes_enabled) and not (ozon_client and ozon_key):
        errors.append("Ozon 上架网关需要同一店铺的 Seller 读取凭据，才能独立回读商品。")
    for name in (
        "LISTING_WRITE_WORKSPACE_ID", "LISTING_WRITE_PLATFORM", "LISTING_WRITE_STORE_REF", "LISTING_WRITE_MARKET",
    ):
        if not _present(values, name):
            errors.append(f"{name} 未配置，平台写入需要明确的店铺授权范围")
    if listing_writes_enabled and not _present(values, "LISTING_WRITE_AUTHORIZATION_VERSION"):
        errors.append("LISTING_WRITE_AUTHORIZATION_VERSION 未配置，平台写入需要明确的授权版本")
    market = str(values.get("LISTING_WRITE_MARKET") or "").strip().upper()
    if (listing_platform == "ozon" and market != "RU") or (
        listing_writes_enabled and not listing_publisher and ozon_client and ozon_key and listing_platform != "ozon"
    ):
        errors.append("Ozon 上架和独立回读的授权范围必须为 ozon / RU")
    price_mode = str(values.get("LISTING_OZON_PRICE_WRITES_ENABLED", "false") or "").strip().lower()
    if price_mode not in {"true", "false"}:
        errors.append("LISTING_OZON_PRICE_WRITES_ENABLED 须为 true 或 false")
    ozon_price_writes_enabled = listing_writes_enabled and price_mode == "true"
    if ozon_price_writes_enabled:
        if not _present(values, "LISTING_OZON_PRICE_AUTHORIZATION_VERSION"):
            errors.append("启用改价须配置 LISTING_OZON_PRICE_AUTHORIZATION_VERSION")
        if not (ozon_client and ozon_key and (listing_platform, market) == ("ozon", "RU")):
            errors.append("Ozon 改价需要直连 Seller 凭据和 ozon / RU 授权范围")
    fbs_mode = str(values.get("LISTING_OZON_FBS_WRITES_ENABLED", "false") or "").strip().lower()
    if fbs_mode not in {"true", "false"}:
        errors.append("LISTING_OZON_FBS_WRITES_ENABLED 须为 true 或 false")
    ozon_fbs_writes_enabled = listing_writes_enabled and fbs_mode == "true"
    if ozon_fbs_writes_enabled:
        if not _present(values, "LISTING_OZON_FBS_AUTHORIZATION_VERSION"):
            errors.append("启用 FBS 发货须配置 LISTING_OZON_FBS_AUTHORIZATION_VERSION")
        if not (ozon_client and ozon_key and (listing_platform, market) == ("ozon", "RU")):
            errors.append("Ozon FBS 发货需要直连 Seller 凭据和 ozon / RU 授权范围")
    commerce_gateway = str(values.get("COMMERCE_DATA_GATEWAY_URL") or "").strip()
    if not _web_url(commerce_gateway):
        errors.append("COMMERCE_DATA_GATEWAY_URL 必须是 HTTPS 只读数据网关")
    if not _present(values, "COMMERCE_DATA_GATEWAY_TOKEN"):
        errors.append("COMMERCE_DATA_GATEWAY_TOKEN 未配置")
    try:
        scopes = parse_collection_scopes(values.get("COMMERCE_DATA_GATEWAY_SCOPES") or "")
    except ValueError:
        scopes = ()
    if not scopes or not _present(values, "COMMERCE_DATA_GATEWAY_SCOPES"):
        errors.append("COMMERCE_DATA_GATEWAY_SCOPES 必须配置有效的工作区及店铺授权")
    if str(values.get("GPU_LEASE_ENABLED") or "").lower() != "true":
        errors.append("GPU_LEASE_ENABLED 必须为 true，避免本地模型与渲染争用显存")

    alert_url = str(values.get("ALERT_WEBHOOK_URL") or "").strip()
    if not _web_url(alert_url) or urlparse(alert_url).hostname == "host.docker.internal":
        errors.append("ALERT_WEBHOOK_URL 必须是外部 HTTPS 地址")
    metrics_url = str(values.get("PROMETHEUS_REMOTE_WRITE_URL") or "").strip()
    if not _web_url(metrics_url) or not re.fullmatch(r"[!-~]+", metrics_url) or any(
        char in "@?#" for char in metrics_url
    ):
        errors.append("PROMETHEUS_REMOTE_WRITE_URL 须为不含凭据、查询或片段的 HTTPS 指标接收地址")
    if not _present(values, "PROMETHEUS_REMOTE_WRITE_TOKEN") or not re.fullmatch(
        r"[!-~]+", values.get("PROMETHEUS_REMOTE_WRITE_TOKEN") or ""
    ):
        errors.append("PROMETHEUS_REMOTE_WRITE_TOKEN 未配置有效令牌")
    digest_mode = str(values.get("INTEL_DIGEST_DELIVERY_ENABLED", "true") or "").strip().lower()
    digest_delivery_enabled = digest_mode == "true"
    digest_url = str(values.get("INTEL_DIGEST_WEBHOOK") or "").strip()
    if digest_mode not in {"true", "false"}:
        errors.append("INTEL_DIGEST_DELIVERY_ENABLED 须为 true 或 false")
    elif not digest_delivery_enabled:
        warnings.append("运营日报推送已暂停，日报仍保存在工作区。")
    elif digest_url:
        if not _web_url(digest_url):
            errors.append("INTEL_DIGEST_WEBHOOK 必须是支持送达回执的 HTTPS 中继")
        for name in ("INTEL_DIGEST_WORKSPACE_ID", "INTEL_DIGEST_CHANNEL_REF", "INTEL_DIGEST_AUTHORIZATION_VERSION"):
            if not _present(values, name):
                errors.append(f"{name} 未配置，运营日报需要明确的渠道和发送授权")
    else:
        warnings.append("运营日报中继未配置，日报将保存在工作区。")
    if not _web_url(values.get("OTEL_EXPORTER_OTLP_ENDPOINT"), https_only=False):
        errors.append("OTEL_EXPORTER_OTLP_ENDPOINT 未配置")

    network: dict[str, str] = {}
    if not args.skip_network and not errors:
        checks = (
            ("image", image_url if image_mode == "serverless" else "", "COMFYUI_API_KEY", "图片服务"),
            ("video", video_url if video_mode == "serverless" else "", "COMFYUI_VIDEO_API_KEY", "视频服务"),
            ("listing", listing_publisher if listing_writes_enabled else "", "LISTING_PUBLISHER_TOKEN", "上架网关"),
            ("commerce_data", commerce_gateway, "COMMERCE_DATA_GATEWAY_TOKEN", "只读数据网关"),
        )
        for label, endpoint, token_key, display_name in checks:
            parsed = urlparse(endpoint)
            if not _web_url(endpoint) or not _present(values, token_key):
                continue
            health_url = f"{parsed.scheme}://{parsed.netloc}/health"
            try:
                response = httpx.get(
                    health_url,
                    headers={"Authorization": f"Bearer {values.get(token_key) or ''}"},
                    timeout=8.0,
                )
                network[label] = str(response.status_code)
                if not response.is_success:
                    errors.append(
                        f"{display_name}健康检查返回 {response.status_code}"
                    )
            except httpx.HTTPError as exc:
                network[label] = type(exc).__name__
                errors.append(f"{display_name}无法连接: {type(exc).__name__}")

    report = {
        "ready": not errors,
        "errors": errors,
        "warnings": warnings,
        "network": network,
        "public_url": public_url,
        "listing_writes_enabled": listing_writes_enabled,
        "ozon_price_writes_enabled": ozon_price_writes_enabled,
        "ozon_fbs_writes_enabled": ozon_fbs_writes_enabled,
        "digest_delivery_enabled": digest_delivery_enabled,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["ready"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
