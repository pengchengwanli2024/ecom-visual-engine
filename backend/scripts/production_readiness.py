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
from cryptography.fernet import Fernet
from dotenv import dotenv_values
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

ROOT = Path(__file__).resolve().parents[2]
_DEPLOY = ROOT / "deploy"
if str(_DEPLOY) not in sys.path:
    sys.path.insert(0, str(_DEPLOY))

from foundation.readiness import webhook_readiness  # noqa: E402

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
        if not host or host == "localhost" or url.username or url.password or url.port == 0:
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
        print(json.dumps({
            "ready": False,
            "errors": [f"缺少 {env_path}"],
            "formal_acceptance": False,
            "foundation_ready": False,
            "long_term_complete": False,
            "webhook_readiness": webhook_readiness({}),
        }, ensure_ascii=False))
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
        "DEEPSEEK_API_KEY",
    ):
        if not _present(values, key):
            errors.append(f"{key} 未设置有效值")
    if _present(values, "OAUTH_TOKEN_ENCRYPTION_KEY"):
        try:
            Fernet(str(values["OAUTH_TOKEN_ENCRYPTION_KEY"]).strip().encode("ascii"))
        except ValueError:
            errors.append("OAUTH_TOKEN_ENCRYPTION_KEY 须为有效的 Fernet 密钥")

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
    provider = (values.get("VLM_PROVIDER") or "").strip().lower()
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

    listing_publisher = str(values.get("LISTING_PUBLISHER_URL") or "").strip()
    gateway_ready = (
        _web_url(listing_publisher)
        and _present(values, "LISTING_PUBLISHER_TOKEN")
    )
    if listing_publisher and not _web_url(listing_publisher):
        errors.append("LISTING_PUBLISHER_URL 必须是 HTTPS 上架提交网关")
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
    if not gateway_ready and not (ozon_client and ozon_key):
        errors.append("必须配置上架网关或 Ozon Seller 直连凭据")
    commerce_gateway = str(values.get("COMMERCE_DATA_GATEWAY_URL") or "").strip()
    if not _web_url(commerce_gateway):
        errors.append("COMMERCE_DATA_GATEWAY_URL 必须是 HTTPS 只读数据网关")
    if not _present(values, "COMMERCE_DATA_GATEWAY_TOKEN"):
        errors.append("COMMERCE_DATA_GATEWAY_TOKEN 未配置")
    if str(values.get("GPU_LEASE_ENABLED") or "").lower() != "true":
        errors.append("GPU_LEASE_ENABLED 必须为 true，避免本地模型与渲染争用显存")

    alert_url = str(values.get("ALERT_WEBHOOK_URL") or "").strip()
    if not _web_url(alert_url) or urlparse(alert_url).hostname == "host.docker.internal":
        errors.append("ALERT_WEBHOOK_URL 必须是外部 HTTPS 地址")
    if not _web_url(values.get("OTEL_EXPORTER_OTLP_ENDPOINT"), https_only=False):
        errors.append("OTEL_EXPORTER_OTLP_ENDPOINT 未配置")

    network: dict[str, str] = {}
    if not args.skip_network and not errors:
        checks = (
            ("image", image_url if image_mode == "serverless" else "", "COMFYUI_API_KEY", "图片服务"),
            ("video", video_url if video_mode == "serverless" else "", "COMFYUI_VIDEO_API_KEY", "视频服务"),
            ("listing", listing_publisher, "LISTING_PUBLISHER_TOKEN", "上架网关"),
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

    hooks = webhook_readiness(values)
    if hooks["formal_acceptance"] or hooks["foundation_ready"] or hooks["long_term_complete"]:
        raise SystemExit("readiness flag was set")
    report = {
        "ready": not errors,
        "errors": errors,
        "warnings": warnings,
        "network": network,
        "public_url": public_url,
        # Business preflight only. These three flags stay false and do not change `ready`.
        "formal_acceptance": False,
        "foundation_ready": False,
        "long_term_complete": False,
        "webhook_readiness": hooks,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["ready"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
