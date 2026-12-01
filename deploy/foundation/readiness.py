"""Redacted production-foundation gate used by the deploy preflight.

Business configuration can be complete while this gate is still blocked.
The report never copies secret values, certificate PEM, or webhook URLs.
"""

from __future__ import annotations

from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from foundation.notifications import channel_status
from foundation.retention import assess_configured_retention
from foundation.secret_custody import audit_mount
from foundation.tls_custody import assess_tls

_PATH_KEYS = ("TLS_CERT_PATH", "TLS_KEY_PATH", "TLS_CHAIN_PATH", "SECRET_CUSTODY_ROOT")


def _text(values: dict, key: str) -> str:
    raw = values.get(key)
    return "" if raw is None else str(raw).strip()


def _path_or_blank(value: str) -> str | None:
    if not value:
        return None
    path = Path(value)
    if not path.is_absolute():
        return None
    return str(path)


def redact_uri(uri: str) -> str:
    if not uri:
        return ""
    parts = urlsplit(uri)
    if not parts.scheme or not parts.netloc:
        return ""
    host = parts.hostname or ""
    netloc = f"[{host}]" if ":" in host and not host.startswith("[") else host
    if parts.port:
        netloc = f"{netloc}:{parts.port}"
    return urlunsplit((parts.scheme, netloc, parts.path, "", ""))


def foundation_report(values: dict) -> dict:
    errors: list[str] = []
    mode = _text(values, "TLS_MODE")
    cert = _path_or_blank(_text(values, "TLS_CERT_PATH"))
    key = _path_or_blank(_text(values, "TLS_KEY_PATH"))
    chain = _path_or_blank(_text(values, "TLS_CHAIN_PATH"))
    if _text(values, "TLS_CERT_PATH") and cert is None:
        errors.append("正式证书未验收：TLS_CERT_PATH 不是绝对路径，已忽略其原值。")
    if _text(values, "TLS_KEY_PATH") and key is None:
        errors.append("正式证书未验收：TLS_KEY_PATH 不是绝对路径，已忽略其原值。")
    tls = assess_tls(mode=mode, cert_path=cert, key_path=key, chain_path=chain)
    if not tls.formal_acceptance:
        errors.append(f"正式证书未验收：{tls.reason}")

    custody_mode = _text(values, "SECRET_CUSTODY_MODE") or "unset"
    custody_root = _path_or_blank(_text(values, "SECRET_CUSTODY_ROOT"))
    custody_reasons: list[str] = []
    custody_view = {
        "store": custody_mode,
        "database_store": False,
        "browser_returns_secrets": False,
        "kms_backed": False,
        "production_complete": False,
        "mounted": False,
        "drill_stand_in": False,
        "plaintext_in_metadata": False,
    }
    if custody_mode != "file-mount":
        custody_reasons.append("SECRET_CUSTODY_MODE 必须为 file-mount，禁止把密钥写入数据库")
    elif custody_root is None:
        custody_reasons.append("SECRET_CUSTODY_ROOT 未设置为已挂载的绝对路径")
    else:
        custody_view = audit_mount(Path(custody_root))
        if not custody_view["mounted"]:
            custody_reasons.append("密钥目录未挂载")
        elif custody_view["plaintext_in_metadata"]:
            custody_reasons.append("清单或审计记录含有密钥材料")
        elif custody_view["drill_stand_in"]:
            custody_reasons.append("当前挂载是演练替身，不是生产密钥")
        elif custody_view["entry_count"] == 0:
            custody_reasons.append("文件挂载清单还没有密钥条目")
    custody_reasons.append("外部密钥库/KMS 未接入，文件挂载不能视为托管完成")
    errors.append("密钥托管未完成：" + "；".join(custody_reasons))

    confirmation = _text(values, "NOTIFY_CHANNEL_CONFIRMATION") or "pending"
    if confirmation.lower() not in {"pending", "待确认"}:
        errors.append("通知渠道待确认：环境变量不能把未确认的渠道改成已接通。")
    errors.append(
        "通知渠道待确认：Feishu 只是候选，未接通。通道已配置不等于消息已送达，当前禁止真实发送。"
    )

    backend = _text(values, "RETENTION_BACKEND") or "local-volume"
    offbox = _text(values, "RETENTION_OFFBOX_URI")
    retention = assess_configured_retention(
        backend=backend,
        offbox_uri=offbox,
        prometheus_retention=_text(values, "PROMETHEUS_RETENTION") or None,
        jaeger_ttl=_text(values, "JAEGER_TRACE_TTL") or None,
        backup_keep=None,
    )
    errors.append(
        "不是长期存储完成："
        + retention["reason"]
        + " 已声明的异地地址不会被当成已经完成备份。"
    )

    blocked_on = [
        "正式 TLS 证书（挂载路径或已观察到的 ACME 签发）并通过平台信任库校验；自签通过不算验收",
        "外部密钥库或 KMS；当前只实现了文件挂载钩子，密钥不入库、不返回浏览器",
        "通知渠道确认（待确认）。Feishu 未被接通，禁止真实发送",
        "异地/对象存储长期保留，以及针对该后端的恢复运行手册",
    ]
    status = {
        "tls": tls.public_dict(),
        "custody": custody_view,
        "notifications": {
            **channel_status(),
            "configured_means_delivered": False,
            "alert_webhook_means_delivered": False,
            "env_confirmation": "pending",
        },
        "retention": {
            key: value
            for key, value in retention.items()
            if key != "classes"
        },
        "retention_classes": retention["classes"],
        "offbox_uri_redacted": redact_uri(offbox),
        "claims": {
            "production_hardened": False,
            "notifications_reachable": False,
            "formal_certificate_accepted": tls.formal_acceptance,
            "long_term_storage_complete": False,
        },
    }
    return {"errors": errors, "blocked_on": blocked_on, "status": status, "path_keys": list(_PATH_KEYS)}
