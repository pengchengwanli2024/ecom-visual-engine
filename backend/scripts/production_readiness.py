"""Fail closed on incomplete production configuration."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urlparse

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / "deploy") not in sys.path:
    sys.path.insert(0, str(ROOT / "deploy"))

from foundation.readiness import foundation_report  # noqa: E402


def _present(values: dict[str, str | None], key: str) -> bool:
    value = str(values.get(key) or "").strip()
    lowered = value.lower()
    return bool(value) and "change_me" not in lowered and "your_" not in lowered


def _public_host(host: str) -> bool:
    return bool(host) and host not in {"localhost", "127.0.0.1", "0.0.0.0"}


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

    if values.get("APP_ENV", "").strip().lower() != "production":
        errors.append("APP_ENV 必须为 production")
    domain = str(values.get("APP_DOMAIN") or "").strip()
    public_url = str(values.get("APP_PUBLIC_URL") or "").strip()
    parsed_public = urlparse(public_url)
    if not _public_host(domain):
        errors.append("APP_DOMAIN 必须是正式公网域名")
    if domain.lower().endswith((".example.com", ".example.org", ".example.net")):
        errors.append("APP_DOMAIN 仍是示例域名")
    if parsed_public.scheme != "https" or parsed_public.hostname != domain:
        errors.append("APP_PUBLIC_URL 必须是与 APP_DOMAIN 一致的 HTTPS 地址")
    acme_email = str(values.get("ACME_EMAIL") or "").strip()
    if "@" not in acme_email or acme_email.lower().endswith(
        (".example.com", ".example.org", ".example.net")
    ):
        errors.append("ACME_EMAIL 未配置")

    for key in (
        "OAUTH_TOKEN_ENCRYPTION_KEY",
        "METRICS_TOKEN",
        "GRAFANA_ADMIN_PASSWORD",
        "DEEPSEEK_API_KEY",
    ):
        if not _present(values, key):
            errors.append(f"{key} 未设置有效值")

    s3_key = str(values.get("S3_ACCESS_KEY") or "").lower()
    s3_secret = str(values.get("S3_SECRET_KEY") or "").lower()
    if (
        not _present(values, "S3_ACCESS_KEY")
        or not _present(values, "S3_SECRET_KEY")
        or s3_key in {"minioadmin", "admin"}
        or s3_secret in {"minioadmin", "admin"}
    ):
        errors.append("对象存储仍使用空值或默认凭据")
    if "change_me" in str(values.get("DATABASE_URL") or "").lower():
        errors.append("DATABASE_URL 仍包含 CHANGE_ME 占位符")

    origins = [
        item.strip()
        for item in str(values.get("CORS_ORIGINS") or "").split(",")
        if item.strip()
    ]
    if not origins or any(
        urlparse(origin).hostname in {"localhost", "127.0.0.1"} for origin in origins
    ):
        errors.append("CORS_ORIGINS 仍包含开发地址")

    visual_qa = str(values.get("LOCAL_VLM_QA_ENABLED") or "").lower() == "true"
    cloud_visual = (
        values.get("VLM_PROVIDER", "").lower() in {"openai", "gemini"}
        and _present(values, "OPENAI_API_KEY" if values.get("VLM_PROVIDER") == "openai" else "GEMINI_API_KEY")
    )
    if not visual_qa and not cloud_visual:
        errors.append("未配置语义视觉 QA：启用 LOCAL_VLM_QA 或配置 OpenAI/Gemini 视觉模型")

    video_mode = str(values.get("COMFYUI_VIDEO_MODE") or "").lower()
    video_url = str(values.get("COMFYUI_VIDEO_SERVERLESS_URL") or "").strip()
    if video_mode != "serverless":
        errors.append("COMFYUI_VIDEO_MODE 必须为 serverless")
    if urlparse(video_url).scheme != "https":
        errors.append("COMFYUI_VIDEO_SERVERLESS_URL 必须是 HTTPS 地址")
    if not _present(values, "COMFYUI_VIDEO_API_KEY"):
        errors.append("COMFYUI_VIDEO_API_KEY 未配置")

    listing_publisher = str(values.get("LISTING_PUBLISHER_URL") or "").strip()
    gateway_ready = (
        urlparse(listing_publisher).scheme == "https"
        and _present(values, "LISTING_PUBLISHER_TOKEN")
    )
    if listing_publisher and urlparse(listing_publisher).scheme != "https":
        errors.append("LISTING_PUBLISHER_URL 必须是 HTTPS 上架提交网关")
    ozon_client = _present(values, "LISTING_OZON_CLIENT_ID")
    ozon_key = _present(values, "LISTING_OZON_API_KEY")
    if ozon_client != ozon_key:
        errors.append("Ozon 直连必须同时配置 CLIENT_ID 和 API_KEY")
    if ozon_client:
        if urlparse(str(values.get("LISTING_OZON_BASE_URL") or "")).scheme != "https":
            errors.append("LISTING_OZON_BASE_URL 必须是 HTTPS 地址")
        currency = str(values.get("LISTING_OZON_CURRENCY") or "").strip().upper()
        if len(currency) != 3 or not currency.isalpha():
            errors.append("LISTING_OZON_CURRENCY 必须是 ISO 4217 币种")
    if not gateway_ready and not (ozon_client and ozon_key):
        errors.append("必须配置上架网关或 Ozon Seller 直连凭据")
    commerce_gateway = str(values.get("COMMERCE_DATA_GATEWAY_URL") or "").strip()
    if urlparse(commerce_gateway).scheme != "https":
        errors.append("COMMERCE_DATA_GATEWAY_URL 必须是 HTTPS 只读数据网关")
    if not _present(values, "COMMERCE_DATA_GATEWAY_TOKEN"):
        errors.append("COMMERCE_DATA_GATEWAY_TOKEN 未配置")
    if str(values.get("GPU_LEASE_ENABLED") or "").lower() != "true":
        errors.append("GPU_LEASE_ENABLED 必须为 true，避免本地模型与渲染争用显存")

    alert_url = str(values.get("ALERT_WEBHOOK_URL") or "").strip()
    if urlparse(alert_url).scheme != "https" or "host.docker.internal" in alert_url:
        errors.append("ALERT_WEBHOOK_URL 必须是外部 HTTPS 地址")
    if not str(values.get("OTEL_EXPORTER_OTLP_ENDPOINT") or "").startswith(("http://", "https://")):
        errors.append("OTEL_EXPORTER_OTLP_ENDPOINT 未配置")

    network: dict[str, str] = {}
    if not args.skip_network:
        checks = (
            ("video", video_url, "COMFYUI_VIDEO_API_KEY", "视频服务"),
            ("listing", listing_publisher, "LISTING_PUBLISHER_TOKEN", "上架网关"),
            ("commerce_data", commerce_gateway, "COMMERCE_DATA_GATEWAY_TOKEN", "只读数据网关"),
        )
        for label, endpoint, token_key, display_name in checks:
            parsed = urlparse(endpoint)
            if parsed.scheme != "https" or not parsed.netloc:
                continue
            health_url = f"{parsed.scheme}://{parsed.netloc}/health"
            try:
                response = httpx.get(
                    health_url,
                    headers={"Authorization": f"Bearer {values.get(token_key) or ''}"},
                    timeout=8.0,
                )
                network[label] = str(response.status_code)
                if response.status_code >= 400:
                    errors.append(
                        f"{display_name}健康检查返回 {response.status_code}"
                    )
            except Exception as exc:
                network[label] = f"error: {exc}"
                errors.append(f"{display_name}无法连接: {exc}")

    foundation = foundation_report(values)
    foundation_errors = list(foundation["errors"])
    report = {
        "ready": not errors and not foundation_errors,
        "business_ready": not errors,
        "foundation_ready": not foundation_errors,
        "errors": errors + foundation_errors,
        "warnings": warnings,
        "network": network,
        "public_url": public_url,
        "foundation": foundation["status"],
        "blocked_on": foundation["blocked_on"],
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["ready"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
