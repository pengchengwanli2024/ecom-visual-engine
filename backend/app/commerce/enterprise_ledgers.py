"""Workspace-isolated enterprise commerce ledgers adapted from phone-lab.

Provides PostgreSQL-backed (via WorkspaceDocument / extras) durable ledgers with
per-workspace locking, idempotency replay/conflict detection, optimistic SHA-256
concurrency checks, exact Decimal arithmetic, and fail-closed invariants:
- Compliance Certificate Vault + dynamic pre-listing gate + 30-day expiry alerts
- Multi-Site Canonical Product Catalog (1 Canonical SKU -> N site listings)
- Multi-Warehouse FIFO Lots + Inbound Shipments + FBA 28-day low-inventory health
- Reconciled Multi-Platform Settlement Batches ledger
- Read-only 8 North-Star KPIs & M1/M2/M3 Go/No-Go Scorecard
"""
from __future__ import annotations

import asyncio
from collections import defaultdict
import copy
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import hashlib
import hmac
import json
import re
import threading
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce import market_profiles
from app.commerce.settlement_parser import parse_settlement_payload
from app.models import ListingRelease, RenderTask, SkuProject
from app.workbench import extras
from app.workbench.workspaces import reset_workspace_context, set_workspace_context

SECTION_KEY = "commerce_enterprise"
_LOCKS_GUARD = threading.Lock()
_WORKSPACE_LOCKS: dict[str, asyncio.Lock] = {}

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_CERT_TYPE_RE = re.compile(r"^[A-Z0-9][A-Z0-9_.-]{0,63}$")
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")
_SKU_RE = re.compile(r"^[A-Za-z0-9._:/-]{1,128}$")
_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{2,80}$")
_HS_RE = re.compile(r"^[0-9][0-9.\s-]{4,19}[0-9]$")
_FORBIDDEN_META_TOKENS = (
    "secret",
    "password",
    "passwd",
    "token",
    "api_key",
    "apikey",
    "private_key",
    "authorization",
    "cookie",
    "credential",
)

CERT_CATALOG: tuple[dict[str, Any], ...] = (
    {"code": "HTS_10", "label": "美国 10 位 HTS 关税编码", "region": "NA", "aliases": (), "expiry_recommended": False},
    {"code": "HS_CODE", "label": "国际 HS / TN VED 海关编码 (6-10位)", "region": "GLOBAL", "aliases": (), "expiry_recommended": False},
    {"code": "RU_LABELING", "label": "俄罗斯包装与俄语安全标签档案", "region": "RU", "aliases": (), "expiry_recommended": False},
    {"code": "EAC", "label": "欧亚联盟 EAC 合格证/声明", "region": "RU", "aliases": (), "expiry_recommended": True},
    {"code": "CHESTNY_ZNAK", "label": "俄罗斯诚实标签 (CRPT Data Matrix)", "region": "RU", "aliases": (), "expiry_recommended": True},
    {"code": "EU_VAT", "label": "欧盟/英国 VAT 或 IOSS 税务登记", "region": "EU", "aliases": ("UK_VAT", "IOSS"), "expiry_recommended": False},
    {"code": "GPSR_EU_RP", "label": "欧盟 GPSR 欧代与安全文件", "region": "EU", "aliases": ("GPSR",), "expiry_recommended": True},
    {"code": "EPR_PACKAGING", "label": "欧盟包装法 EPR (DE LUCID / FR CITEO)", "region": "EU", "aliases": ("EPR_LUCID", "LUCID"), "expiry_recommended": True},
    {"code": "EPR_WEEE", "label": "欧盟电子电器 WEEE EPR 注册", "region": "EU", "aliases": ("WEEE",), "expiry_recommended": True},
    {"code": "EPR_BATTERY", "label": "欧盟电池法规 EPR 注册", "region": "EU", "aliases": ("BATTERY_EPR",), "expiry_recommended": True},
    {"code": "CE_UKCA", "label": "CE (欧盟) / UKCA (英国) 符合性声明", "region": "EU", "aliases": ("CE", "UKCA"), "expiry_recommended": True},
    {"code": "EU_CPNP", "label": "欧盟 CPNP / 英国 SCPN 化妆品通报", "region": "EU", "aliases": ("UK_SCPN",), "expiry_recommended": True},
    {"code": "FCC", "label": "美国 FCC SDoC / FCC ID 射频电磁认证", "region": "NA", "aliases": (), "expiry_recommended": True},
    {"code": "UL_UN38_3", "label": "UL 安规测试 + UN38.3 锂电运输报告", "region": "NA", "aliases": ("UL", "UN38_3"), "expiry_recommended": True},
    {"code": "FDA", "label": "美国 FDA 产品/工厂注册", "region": "NA", "aliases": (), "expiry_recommended": True},
    {"code": "CPSC_CPC", "label": "美国 CPSC / CPC 儿童产品证书", "region": "NA", "aliases": ("CPSC", "CPC"), "expiry_recommended": True},
    {"code": "ME_VAT", "label": "阿联酋 VAT (5%) / 沙特 ZATCA VAT (15%)", "region": "ME", "aliases": ("UAE_VAT", "KSA_VAT", "ZATCA_VAT"), "expiry_recommended": False},
    {"code": "SABER_SASO", "label": "沙特 SABER/SASO 或阿联酋 ESMA 认证", "region": "ME", "aliases": ("SABER", "SASO", "ESMA", "SABER_SASO_ESMA"), "expiry_recommended": True},
    {"code": "SFDA", "label": "沙特 SFDA 健康/美妆准入", "region": "ME", "aliases": (), "expiry_recommended": True},
    {"code": "MX_RFC", "label": "墨西哥 RFC 税号与 IOR 正式进口资质", "region": "LATAM", "aliases": ("RFC",), "expiry_recommended": False},
    {"code": "NOM_CERT", "label": "墨西哥 NOM 安规认证", "region": "LATAM", "aliases": (), "expiry_recommended": True},
    {"code": "BR_CNPJ", "label": "巴西本地 CNPJ 与 RADAR 清关资质", "region": "LATAM", "aliases": ("CNPJ", "BR_REMESSA_CONFORME"), "expiry_recommended": False},
    {"code": "ANATEL", "label": "巴西 ANATEL 射频/蓝牙/Wi-Fi 认证", "region": "LATAM", "aliases": (), "expiry_recommended": True},
    {"code": "DTC_PRIVACY_TERMS", "label": "独立站隐私政策/退换条款与支付 KYC (GDPR/CCPA)", "region": "GLOBAL", "aliases": ("DTC_STOREFRONT",), "expiry_recommended": False},
)

_CERT_ALIAS_TO_CANONICAL: dict[str, str] = {}
for _item in CERT_CATALOG:
    _CERT_ALIAS_TO_CANONICAL[_item["code"]] = _item["code"]
    for _alias in _item["aliases"]:
        _CERT_ALIAS_TO_CANONICAL[_alias] = _item["code"]

PRODUCT_STATUSES = ("draft", "active", "paused", "archived")
LISTING_STATES = ("draft", "ready", "active", "paused", "blocked")
CHANNEL_TOPOLOGIES = (
    "single_site",
    "amazon_pan_eu",
    "tiktok_sell_across_europe",
    "mercado_cbt",
)
MARKET_SITE_CODES: dict[str, tuple[str, ...]] = {
    "ozon_ru": ("RU",),
    "amazon_us": ("US", "CA"),
    "amazon_eu": ("DE", "UK", "FR", "IT", "ES"),
    "amazon_me": ("AE", "SA"),
    "tiktok_us": ("US",),
    "tiktok_eu": ("UK", "DE", "FR", "IT", "ES", "IE", "AT", "BE", "NL", "PL"),
    "tiktok_me": ("SA", "AE"),
    "mercado_mx": ("MLM",),
    "mercado_br": ("MLB",),
    "mercado_cl": ("MLC",),
    "mercado_co": ("MCO",),
    "independent_dtc": ("GLOBAL", "US", "EU", "UK", "AU", "JP"),
    "sea_deferred": ("SG", "MY", "TH", "VN", "PH", "ID"),
}

WAREHOUSE_TYPES: tuple[str, ...] = (
    "cn_staging",
    "us_3pl",
    "fba",
    "fbt",
    "ml_full",
    "eu_3pl",
    "mena_3pl",
    "ozon_ogl",
    "ozon_fbp",
    "independent_3pl",
)
SHIPMENT_STATUSES = ("planned", "in_transit", "received", "cancelled")
FBA_LOW_INVENTORY_THRESHOLD_DAYS = Decimal("28")


class EnterpriseLedgerError(Exception):
    def __init__(self, code: str, status: int = 400, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code
        self.status = status
        self.message = message or code


def _workspace_lock(workspace_id: str) -> asyncio.Lock:
    with _LOCKS_GUARD:
        lock = _WORKSPACE_LOCKS.get(workspace_id)
        if lock is None:
            lock = asyncio.Lock()
            _WORKSPACE_LOCKS[workspace_id] = lock
        return lock


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _canonical_sha256(obj: Any) -> str:
    encoded = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _clean_text(value: Any, field: str, *, max_len: int = 160, required: bool = True) -> str:
    if value is None:
        if required:
            raise EnterpriseLedgerError(f"invalid_{field}", 400)
        return ""
    if type(value) is not str or len(value) > max_len or _CONTROL_RE.search(value):
        raise EnterpriseLedgerError(f"invalid_{field}", 400)
    cleaned = value.strip()
    if required and not cleaned:
        raise EnterpriseLedgerError(f"invalid_{field}", 400)
    return cleaned


def _clean_date(value: Any, field: str, *, required: bool = False) -> str | None:
    if value is None or value == "":
        if required:
            raise EnterpriseLedgerError(f"invalid_{field}", 400)
        return None
    if type(value) is not str or not _DATE_RE.fullmatch(value.strip()):
        raise EnterpriseLedgerError(f"invalid_{field}", 400)
    raw = value.strip()
    try:
        date.fromisoformat(raw)
    except ValueError as exc:
        raise EnterpriseLedgerError(f"invalid_{field}", 400) from exc
    return raw


def _clean_decimal_str(value: Any, field: str, *, required: bool = False, allow_zero: bool = True) -> str | None:
    if value is None or value == "":
        if required:
            raise EnterpriseLedgerError(f"invalid_{field}", 400)
        return None
    if type(value) is bool or type(value) not in (int, str, Decimal):
        # Strictly reject Python float to preserve exact Decimal financial contract
        raise EnterpriseLedgerError(f"invalid_{field}_exact_decimal_required", 400)
    try:
        dec = Decimal(str(value).strip())
    except (InvalidOperation, ValueError) as exc:
        raise EnterpriseLedgerError(f"invalid_{field}", 400) from exc
    if not dec.is_finite() or dec < 0 or (not allow_zero and dec == 0) or dec > Decimal("1000000000000"):
        raise EnterpriseLedgerError(f"invalid_{field}", 400)
    return format(dec, "f")


def _clean_metadata(meta: Any) -> dict[str, Any]:
    if meta is None:
        return {}
    if type(meta) is not dict or len(meta) > 20:
        raise EnterpriseLedgerError("invalid_metadata", 400)
    cleaned: dict[str, Any] = {}
    for k, v in meta.items():
        if type(k) is not str or not k.strip() or len(k) > 64:
            raise EnterpriseLedgerError("invalid_metadata_key", 400)
        low = k.lower()
        if any(tok in low for tok in _FORBIDDEN_META_TOKENS):
            raise EnterpriseLedgerError("forbidden_secret_key_in_metadata", 400)
        if type(v) not in (str, int, bool, type(None)):
            raise EnterpriseLedgerError("invalid_metadata_value", 400)
        if type(v) is str and (len(v) > 300 or _CONTROL_RE.search(v)):
            raise EnterpriseLedgerError("invalid_metadata_value", 400)
        cleaned[k] = v
    if len(json.dumps(cleaned, ensure_ascii=False).encode("utf-8")) > 4096:
        raise EnterpriseLedgerError("metadata_too_large", 400)
    return cleaned


def _default_bucket() -> dict[str, Any]:
    return {
        "certificates": {},
        "canonical_products": {},
        "market_listings": {},
        "warehouse_lots": {},
        "inbound_shipments": {},
        "settlement_batches": [],
        "idempotency": {},
    }


def _load_bucket(workspace_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    tokens = set_workspace_context("system", workspace_id, "admin")
    try:
        doc = extras.load()
    finally:
        reset_workspace_context(tokens)
    raw = doc.get(SECTION_KEY)
    bucket = _default_bucket()
    if isinstance(raw, dict):
        for k, default_val in bucket.items():
            val = raw.get(k)
            if type(val) is type(default_val):
                bucket[k] = copy.deepcopy(val)
    return doc, bucket


def _save_bucket(workspace_id: str, doc: dict[str, Any], bucket: dict[str, Any]) -> None:
    doc[SECTION_KEY] = bucket
    tokens = set_workspace_context("system", workspace_id, "admin")
    try:
        extras.save(doc)
    finally:
        reset_workspace_context(tokens)


def _check_idempotency(
    bucket: dict[str, Any],
    scope: str,
    idempotency_key: str,
    request_hash: str,
) -> dict[str, Any] | None:
    key = f"{scope}:{idempotency_key}"
    existing = bucket["idempotency"].get(key)
    if not existing:
        return None
    if not hmac.compare_digest(existing["request_hash"], request_hash):
        raise EnterpriseLedgerError("idempotency_key_conflict", 409)
    return copy.deepcopy(existing["response"])


def _store_idempotency(
    bucket: dict[str, Any],
    scope: str,
    idempotency_key: str,
    request_hash: str,
    response: dict[str, Any],
) -> None:
    key = f"{scope}:{idempotency_key}"
    idem_map: dict[str, Any] = bucket["idempotency"]
    idem_map[key] = {"request_hash": request_hash, "response": copy.deepcopy(response), "saved_at": _now_iso()}
    if len(idem_map) > 500:
        oldest = sorted(idem_map.items(), key=lambda kv: kv[1].get("saved_at", ""))[: len(idem_map) - 400]
        for old_k, _ in oldest:
            idem_map.pop(old_k, None)


# ============================================================================
# 1. Compliance Certificate Vault & Pre-Listing Gate + Expiry Alerts
# ============================================================================

def _cert_status(cert: dict[str, Any], as_of: date) -> tuple[str, int | None]:
    if cert.get("revoked_at"):
        return "REVOKED", None
    eff = cert.get("effective_date")
    if eff and date.fromisoformat(eff) > as_of:
        return "NOT_YET_EFFECTIVE", None
    exp = cert.get("expiry_date")
    if exp:
        exp_date = date.fromisoformat(exp)
        days_left = (exp_date - as_of).days
        if days_left < 0:
            return "EXPIRED", days_left
        if days_left <= 30:
            return "EXPIRING_SOON", days_left
        return "ACTIVE", days_left
    return "ACTIVE", None


def _cert_record_sha(cert: dict[str, Any]) -> str:
    payload = {k: v for k, v in cert.items() if k != "record_sha256"}
    return _canonical_sha256(payload)


async def list_certificates(
    workspace_id: str,
    *,
    sku_code: str | None = None,
    market_id: str | None = None,
    within_days: int = 30,
    as_of_date: str | None = None,
) -> dict[str, Any]:
    as_of = date.fromisoformat(_clean_date(as_of_date, "as_of_date") or date.today().isoformat())
    _, bucket = _load_bucket(workspace_id)
    rows: list[dict[str, Any]] = []
    expiring_alerts: list[dict[str, Any]] = []
    for cert in bucket["certificates"].values():
        if sku_code and cert["sku_code"] != sku_code:
            continue
        if market_id and cert["market_id"] != market_id:
            continue
        status, days_left = _cert_status(cert, as_of)
        row = {**cert, "computed_status": status, "days_until_expiry": days_left}
        rows.append(row)
        if status == "EXPIRED" or (days_left is not None and 0 <= days_left <= within_days and status != "REVOKED"):
            expiring_alerts.append({
                "cert_key": cert["cert_key"],
                "sku_code": cert["sku_code"],
                "market_id": cert["market_id"],
                "cert_type": cert["cert_type"],
                "certificate_no": cert["certificate_no"],
                "expiry_date": cert["expiry_date"],
                "status": "EXPIRED" if status == "EXPIRED" else "EXPIRING_SOON",
                "days_until_expiry": days_left,
                "severity": "critical" if status == "EXPIRED" else "warning",
            })
    rows.sort(key=lambda r: (r["sku_code"], r["market_id"], r["cert_type"]))
    expiring_alerts.sort(key=lambda r: (r["days_until_expiry"] if r["days_until_expiry"] is not None else 9999))
    return {
        "schema": "commerce-compliance-vault-list-v1",
        "as_of_date": as_of.isoformat(),
        "within_days": within_days,
        "catalog": list(CERT_CATALOG),
        "certificates": rows,
        "expiring_alerts": expiring_alerts,
        "summary": {
            "total": len(rows),
            "active": sum(1 for r in rows if r["computed_status"] == "ACTIVE"),
            "expiring_soon": sum(1 for r in rows if r["computed_status"] == "EXPIRING_SOON"),
            "expired": sum(1 for r in rows if r["computed_status"] == "EXPIRED"),
            "revoked": sum(1 for r in rows if r["computed_status"] == "REVOKED"),
        },
        "external_execution_allowed": False,
    }


async def upsert_certificate(
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str,
) -> dict[str, Any]:
    if payload.get("confirmed") is not True:
        raise EnterpriseLedgerError("confirmation_required", 400)
    idem = _clean_text(payload.get("idempotency_key"), "idempotency_key", max_len=160)
    sku_code = _clean_text(payload.get("sku_code"), "sku_code", max_len=128)
    if not _SKU_RE.fullmatch(sku_code):
        raise EnterpriseLedgerError("invalid_sku_code", 400)
    mid = _clean_text(payload.get("market_id"), "market_id", max_len=64)
    if mid not in market_profiles.MARKETS:
        raise EnterpriseLedgerError("unknown_market_id", 400)
    raw_cert = _clean_text(payload.get("cert_type"), "cert_type", max_len=64).upper()
    if not _CERT_TYPE_RE.fullmatch(raw_cert):
        raise EnterpriseLedgerError("invalid_cert_type", 400)
    cert_type = _CERT_ALIAS_TO_CANONICAL.get(raw_cert, raw_cert)
    certificate_no = _clean_text(payload.get("certificate_no"), "certificate_no", max_len=160)
    if cert_type in ("HTS_10", "HS_CODE") and not _HS_RE.fullmatch(certificate_no):
        raise EnterpriseLedgerError("invalid_hs_code_format", 400)
    issuer = _clean_text(payload.get("issuer"), "issuer", max_len=160, required=False)
    effective_date = _clean_date(payload.get("effective_date"), "effective_date")
    expiry_date = _clean_date(payload.get("expiry_date"), "expiry_date")
    if effective_date and expiry_date and date.fromisoformat(expiry_date) < date.fromisoformat(effective_date):
        raise EnterpriseLedgerError("expiry_before_effective_date", 400)
    evidence_ref = _clean_text(payload.get("evidence_ref"), "evidence_ref", max_len=300, required=False)
    metadata = _clean_metadata(payload.get("metadata"))
    expected_sha = payload.get("expected_record_sha256")
    if expected_sha is not None and (type(expected_sha) is not str or not _SHA256_RE.fullmatch(expected_sha)):
        raise EnterpriseLedgerError("invalid_expected_record_sha256", 400)

    req_hash = _canonical_sha256({
        "sku_code": sku_code,
        "market_id": mid,
        "cert_type": cert_type,
        "certificate_no": certificate_no,
        "issuer": issuer,
        "effective_date": effective_date,
        "expiry_date": expiry_date,
        "evidence_ref": evidence_ref,
        "metadata": metadata,
    })

    async with _workspace_lock(workspace_id):
        doc, bucket = _load_bucket(workspace_id)
        replayed = _check_idempotency(bucket, "cert_upsert", idem, req_hash)
        if replayed is not None:
            return {**replayed, "replayed": True}

        cert_key = f"{sku_code}|{mid}|{cert_type}"
        existing = bucket["certificates"].get(cert_key)
        if existing is not None:
            if not expected_sha or not hmac.compare_digest(existing["record_sha256"], expected_sha):
                raise EnterpriseLedgerError("optimistic_concurrency_conflict", 409)
        now = _now_iso()
        record = {
            "cert_key": cert_key,
            "sku_code": sku_code,
            "market_id": mid,
            "cert_type": cert_type,
            "certificate_no": certificate_no,
            "issuer": issuer,
            "effective_date": effective_date,
            "expiry_date": expiry_date,
            "evidence_ref": evidence_ref,
            "metadata": metadata,
            "revoked_at": None,
            "revoke_reason": None,
            "updated_by": actor_id,
            "updated_at": now,
            "created_at": existing["created_at"] if existing else now,
        }
        record["record_sha256"] = _cert_record_sha(record)
        bucket["certificates"][cert_key] = record
        status, days_left = _cert_status(record, date.today())
        response = {
            "schema": "commerce-compliance-vault-upsert-v1",
            "action": "updated" if existing else "created",
            "certificate": {**record, "computed_status": status, "days_until_expiry": days_left},
            "replayed": False,
            "external_execution_allowed": False,
        }
        _store_idempotency(bucket, "cert_upsert", idem, req_hash, response)
        _save_bucket(workspace_id, doc, bucket)
        return response


async def revoke_certificate(
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str,
) -> dict[str, Any]:
    if payload.get("confirmed") is not True:
        raise EnterpriseLedgerError("confirmation_required", 400)
    idem = _clean_text(payload.get("idempotency_key"), "idempotency_key", max_len=160)
    cert_key = _clean_text(payload.get("cert_key"), "cert_key", max_len=260)
    reason = _clean_text(payload.get("reason"), "reason", max_len=300)
    expected_sha = payload.get("expected_record_sha256")
    if type(expected_sha) is not str or not _SHA256_RE.fullmatch(expected_sha):
        raise EnterpriseLedgerError("invalid_expected_record_sha256", 400)

    req_hash = _canonical_sha256({"cert_key": cert_key, "reason": reason})
    async with _workspace_lock(workspace_id):
        doc, bucket = _load_bucket(workspace_id)
        replayed = _check_idempotency(bucket, "cert_revoke", idem, req_hash)
        if replayed is not None:
            return {**replayed, "replayed": True}
        existing = bucket["certificates"].get(cert_key)
        if existing is None:
            raise EnterpriseLedgerError("certificate_not_found", 404)
        if not hmac.compare_digest(existing["record_sha256"], expected_sha):
            raise EnterpriseLedgerError("optimistic_concurrency_conflict", 409)
        now = _now_iso()
        updated = {**existing, "revoked_at": now, "revoke_reason": reason, "updated_by": actor_id, "updated_at": now}
        updated["record_sha256"] = _cert_record_sha(updated)
        bucket["certificates"][cert_key] = updated
        response = {
            "schema": "commerce-compliance-vault-upsert-v1",
            "action": "revoked",
            "certificate": {**updated, "computed_status": "REVOKED", "days_until_expiry": None},
            "replayed": False,
            "external_execution_allowed": False,
        }
        _store_idempotency(bucket, "cert_revoke", idem, req_hash, response)
        _save_bucket(workspace_id, doc, bucket)
        return response


def _evaluate_gate_from_bucket(
    bucket: dict[str, Any],
    *,
    sku_code: str,
    market_id: str,
    category: str,
    fulfillment_mode: str,
    as_of: date,
    entity_type: str | None = None,
    reputation_level: str | None = None,
) -> dict[str, Any]:
    active_certs: list[str] = []
    expired_or_revoked: list[dict[str, Any]] = []
    expiring_soon: list[dict[str, Any]] = []
    for cert in bucket["certificates"].values():
        if cert["sku_code"] != sku_code or cert["market_id"] != market_id:
            continue
        status, days_left = _cert_status(cert, as_of)
        if status in ("ACTIVE", "EXPIRING_SOON"):
            active_certs.append(cert["cert_type"])
            # Also add aliases for market_profiles compatibility
            for cat_item in CERT_CATALOG:
                if cat_item["code"] == cert["cert_type"]:
                    active_certs.extend(cat_item["aliases"])
            if status == "EXPIRING_SOON":
                expiring_soon.append({
                    "cert_type": cert["cert_type"],
                    "expiry_date": cert["expiry_date"],
                    "days_until_expiry": days_left,
                })
        else:
            expired_or_revoked.append({
                "cert_type": cert["cert_type"],
                "status": status,
                "expiry_date": cert.get("expiry_date"),
            })

    preflight = market_profiles.compliance_preflight(
        market_id,
        category,
        fulfillment_mode,
        declared_certs=sorted(set(active_certs)),
        entity_type=entity_type,
        reputation_level=reputation_level,
    )
    gate_passed = preflight["status"] == "READY"
    return {
        "schema": "commerce-compliance-gate-v1",
        "sku_code": sku_code,
        "market_id": market_id,
        "category": category,
        "fulfillment_mode": fulfillment_mode,
        "as_of_date": as_of.isoformat(),
        "gate_passed": gate_passed,
        "verdict": "PASS" if gate_passed else ("BLOCKED" if preflight["status"] == "STOP" else "HOLD"),
        "active_cert_codes": sorted(set(active_certs)),
        "missing_certs": preflight["missing_certifications"],
        "expired_or_revoked": expired_or_revoked,
        "expiring_soon": expiring_soon,
        "preflight": preflight,
        "external_execution_allowed": False,
    }


async def evaluate_compliance_gate(
    workspace_id: str,
    *,
    sku_code: str,
    market_id: str,
    category: str,
    fulfillment_mode: str,
    as_of_date: str | None = None,
    entity_type: str | None = None,
    reputation_level: str | None = None,
) -> dict[str, Any]:
    as_of = date.fromisoformat(_clean_date(as_of_date, "as_of_date") or date.today().isoformat())
    _, bucket = _load_bucket(workspace_id)
    try:
        return _evaluate_gate_from_bucket(
            bucket,
            sku_code=_clean_text(sku_code, "sku_code", max_len=128),
            market_id=_clean_text(market_id, "market_id", max_len=64),
            category=_clean_text(category, "category", max_len=64),
            fulfillment_mode=_clean_text(fulfillment_mode, "fulfillment_mode", max_len=64),
            as_of=as_of,
            entity_type=entity_type,
            reputation_level=reputation_level,
        )
    except ValueError as exc:
        raise EnterpriseLedgerError(str(exc), 400) from exc


# ============================================================================
# 2. Multi-Site Canonical Product Catalog (1 SKU -> N Markets/Sites)
# ============================================================================

async def get_canonical_catalog(
    workspace_id: str,
    *,
    canonical_sku: str | None = None,
    market_id: str | None = None,
    as_of_date: str | None = None,
) -> dict[str, Any]:
    as_of = date.fromisoformat(_clean_date(as_of_date, "as_of_date") or date.today().isoformat())
    _, bucket = _load_bucket(workspace_id)
    products = list(bucket["canonical_products"].values())
    if canonical_sku:
        products = [p for p in products if p["canonical_sku"] == canonical_sku]

    listings_by_sku: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for lst in bucket["market_listings"].values():
        if canonical_sku and lst["canonical_sku"] != canonical_sku:
            continue
        if market_id and lst["market_id"] != market_id:
            continue
        prod = bucket["canonical_products"].get(lst["canonical_sku"])
        category = (prod or {}).get("category") or "general"
        gate = _evaluate_gate_from_bucket(
            bucket,
            sku_code=lst["canonical_sku"],
            market_id=lst["market_id"],
            category=category,
            fulfillment_mode=lst["fulfillment_mode"],
            as_of=as_of,
            entity_type=lst.get("entity_type") or "cross_border",
        )
        listings_by_sku[lst["canonical_sku"]].append({
            **lst,
            "compliance_verdict": gate["verdict"],
            "missing_certs": gate["missing_certs"],
        })

    items = []
    for prod in sorted(products, key=lambda p: p["canonical_sku"]):
        sku_listings = sorted(listings_by_sku.get(prod["canonical_sku"], []), key=lambda x: (x["market_id"], x["site_code"]))
        items.append({**prod, "listings": sku_listings, "listing_count": len(sku_listings)})

    return {
        "schema": "commerce-canonical-catalog-v1",
        "as_of_date": as_of.isoformat(),
        "product_count": len(items),
        "listing_count": sum(len(x["listings"]) for x in items),
        "products": items,
        "supported_topologies": list(CHANNEL_TOPOLOGIES),
        "market_site_codes": MARKET_SITE_CODES,
        "external_execution_allowed": False,
    }


async def upsert_canonical_product(
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str,
) -> dict[str, Any]:
    if payload.get("confirmed") is not True:
        raise EnterpriseLedgerError("confirmation_required", 400)
    idem = _clean_text(payload.get("idempotency_key"), "idempotency_key", max_len=160)
    sku = _clean_text(payload.get("canonical_sku"), "canonical_sku", max_len=128)
    if not _SKU_RE.fullmatch(sku):
        raise EnterpriseLedgerError("invalid_canonical_sku", 400)
    title = _clean_text(payload.get("title"), "title", max_len=200)
    category = _clean_text(payload.get("category") or "general", "category", max_len=64).lower()
    if category not in market_profiles.RECOGNIZED_CATEGORIES:
        raise EnterpriseLedgerError("invalid_category", 400)
    hs_code = _clean_text(payload.get("hs_code"), "hs_code", max_len=24, required=False)
    if hs_code and not _HS_RE.fullmatch(hs_code):
        raise EnterpriseLedgerError("invalid_hs_code", 400)
    weight_g = payload.get("weight_g")
    if weight_g is not None and (type(weight_g) is not int or not 1 <= weight_g <= 1_000_000):
        raise EnterpriseLedgerError("invalid_weight_g", 400)
    unit_cost_cny = _clean_decimal_str(payload.get("unit_cost_cny"), "unit_cost_cny", required=False, allow_zero=False)
    status = _clean_text(payload.get("status") or "active", "status", max_len=32).lower()
    if status not in PRODUCT_STATUSES:
        raise EnterpriseLedgerError("invalid_status", 400)
    metadata = _clean_metadata(payload.get("metadata"))
    expected_sha = payload.get("expected_record_sha256")

    req_hash = _canonical_sha256({
        "canonical_sku": sku,
        "title": title,
        "category": category,
        "hs_code": hs_code,
        "weight_g": weight_g,
        "unit_cost_cny": unit_cost_cny,
        "status": status,
        "metadata": metadata,
    })

    async with _workspace_lock(workspace_id):
        doc, bucket = _load_bucket(workspace_id)
        replayed = _check_idempotency(bucket, "canon_prod", idem, req_hash)
        if replayed is not None:
            return {**replayed, "replayed": True}
        existing = bucket["canonical_products"].get(sku)
        if existing is not None and expected_sha and not hmac.compare_digest(existing["record_sha256"], expected_sha):
            raise EnterpriseLedgerError("optimistic_concurrency_conflict", 409)
        now = _now_iso()
        rec = {
            "canonical_sku": sku,
            "title": title,
            "category": category,
            "hs_code": hs_code or None,
            "weight_g": weight_g,
            "unit_cost_cny": unit_cost_cny,
            "status": status,
            "metadata": metadata,
            "updated_by": actor_id,
            "updated_at": now,
            "created_at": existing["created_at"] if existing else now,
        }
        rec["record_sha256"] = _canonical_sha256(rec)
        bucket["canonical_products"][sku] = rec
        resp = {
            "schema": "commerce-canonical-product-upsert-v1",
            "action": "updated" if existing else "created",
            "product": rec,
            "replayed": False,
            "external_execution_allowed": False,
        }
        _store_idempotency(bucket, "canon_prod", idem, req_hash, resp)
        _save_bucket(workspace_id, doc, bucket)
        return resp


async def upsert_market_listing(
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str,
) -> dict[str, Any]:
    if payload.get("confirmed") is not True:
        raise EnterpriseLedgerError("confirmation_required", 400)
    idem = _clean_text(payload.get("idempotency_key"), "idempotency_key", max_len=160)
    sku = _clean_text(payload.get("canonical_sku"), "canonical_sku", max_len=128)
    mid = _clean_text(payload.get("market_id"), "market_id", max_len=64)
    if mid not in market_profiles.MARKETS:
        raise EnterpriseLedgerError("unknown_market_id", 400)
    profile = market_profiles.MARKETS[mid]
    site_code = _clean_text(payload.get("site_code") or MARKET_SITE_CODES[mid][0], "site_code", max_len=16).upper()
    if site_code not in MARKET_SITE_CODES[mid]:
        raise EnterpriseLedgerError("invalid_site_code_for_market", 400)
    topology = _clean_text(payload.get("channel_topology") or "single_site", "channel_topology", max_len=40)
    if topology not in CHANNEL_TOPOLOGIES:
        raise EnterpriseLedgerError("invalid_channel_topology", 400)
    fulfillment_mode = _clean_text(payload.get("fulfillment_mode") or profile["fulfillment_modes"][0], "fulfillment_mode", max_len=32)
    if fulfillment_mode not in profile["fulfillment_modes"]:
        raise EnterpriseLedgerError("invalid_fulfillment_mode_for_market", 400)
    listing_state = _clean_text(payload.get("listing_state") or "draft", "listing_state", max_len=24).lower()
    if listing_state not in LISTING_STATES:
        raise EnterpriseLedgerError("invalid_listing_state", 400)
    if mid == "sea_deferred" and listing_state in ("ready", "active"):
        raise EnterpriseLedgerError("deferred_tier4_sea_activation_blocked", 400)
    currency = _clean_text(payload.get("currency") or profile["default_currency"], "currency", max_len=3).upper()
    if currency not in profile["currencies"]:
        raise EnterpriseLedgerError("invalid_currency_for_market", 400)
    price = _clean_decimal_str(payload.get("price"), "price", required=False, allow_zero=False)
    external_offer_id = _clean_text(payload.get("external_offer_id"), "external_offer_id", max_len=128, required=False)

    req_hash = _canonical_sha256({
        "canonical_sku": sku,
        "market_id": mid,
        "site_code": site_code,
        "channel_topology": topology,
        "fulfillment_mode": fulfillment_mode,
        "listing_state": listing_state,
        "currency": currency,
        "price": price,
        "external_offer_id": external_offer_id,
    })

    async with _workspace_lock(workspace_id):
        doc, bucket = _load_bucket(workspace_id)
        replayed = _check_idempotency(bucket, "canon_listing", idem, req_hash)
        if replayed is not None:
            return {**replayed, "replayed": True}
        if sku not in bucket["canonical_products"]:
            raise EnterpriseLedgerError("canonical_product_not_found", 404)
        listing_key = f"{sku}|{mid}|{site_code}"
        existing = bucket["market_listings"].get(listing_key)
        now = _now_iso()
        rec = {
            "listing_key": listing_key,
            "canonical_sku": sku,
            "market_id": mid,
            "platform": profile["platform"],
            "site_code": site_code,
            "channel_topology": topology,
            "fulfillment_mode": fulfillment_mode,
            "listing_state": listing_state,
            "currency": currency,
            "price": price,
            "external_offer_id": external_offer_id or None,
            "updated_by": actor_id,
            "updated_at": now,
            "created_at": existing["created_at"] if existing else now,
        }
        rec["record_sha256"] = _canonical_sha256(rec)
        bucket["market_listings"][listing_key] = rec
        resp = {
            "schema": "commerce-market-listing-upsert-v1",
            "action": "updated" if existing else "created",
            "listing": rec,
            "replayed": False,
            "external_execution_allowed": False,
        }
        _store_idempotency(bucket, "canon_listing", idem, req_hash, resp)
        _save_bucket(workspace_id, doc, bucket)
        return resp


# ============================================================================
# 3. Multi-Warehouse FIFO Lots, Inbound Shipments & FBA 28d Health
# ============================================================================

def _compute_lot_landed(lot: dict[str, Any]) -> dict[str, Any]:
    components = ("unit_purchase_cost", "unit_freight_cost", "unit_duty_cost", "unit_prep_cost")
    missing = [c for c in components if lot.get(c) is None]
    if missing:
        return {
            **lot,
            "landed_unit_cost": None,
            "landed_cost_status": "incomplete",
            "missing_cost_fields": missing,
            "remaining_value": None,
        }
    total_unit = sum((Decimal(str(lot[c])) for c in components), Decimal("0")).quantize(
        Decimal("0.0001"), rounding=ROUND_HALF_UP
    )
    rem_val = (total_unit * Decimal(int(lot["quantity_remaining"]))).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )
    return {
        **lot,
        "landed_unit_cost": format(total_unit, "f"),
        "landed_cost_status": "complete",
        "missing_cost_fields": [],
        "remaining_value": format(rem_val, "f"),
    }


def preview_fifo_allocation(lots: list[dict[str, Any]], sku: str, quantity: int) -> dict[str, Any]:
    if type(quantity) is not int or quantity <= 0:
        raise EnterpriseLedgerError("invalid_fifo_preview_qty", 400)
    sku_lots = sorted(
        [l for l in lots if l["canonical_sku"] == sku and int(l["quantity_remaining"]) > 0],
        key=lambda l: (l.get("received_date") or "9999-12-31", l["lot_id"]),
    )
    need = quantity
    slices: list[dict[str, Any]] = []
    by_currency: dict[str, Decimal] = defaultdict(Decimal)
    incomplete_lots: list[str] = []
    for lot in sku_lots:
        if need <= 0:
            break
        take = min(need, int(lot["quantity_remaining"]))
        need -= take
        enriched = _compute_lot_landed(lot)
        if enriched["landed_unit_cost"] is None:
            incomplete_lots.append(lot["lot_id"])
            slice_cost = None
        else:
            cost_dec = (Decimal(enriched["landed_unit_cost"]) * Decimal(take)).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            by_currency[lot["cost_currency"]] += cost_dec
            slice_cost = format(cost_dec, "f")
        slices.append({
            "lot_id": lot["lot_id"],
            "warehouse_code": lot["warehouse_code"],
            "warehouse_type": lot["warehouse_type"],
            "received_date": lot["received_date"],
            "allocated_qty": take,
            "cost_currency": lot["cost_currency"],
            "landed_unit_cost": enriched["landed_unit_cost"],
            "slice_total_cost": slice_cost,
        })

    currencies = sorted(by_currency.keys())
    return {
        "schema": "commerce-warehouse-fifo-allocation-v1",
        "canonical_sku": sku,
        "requested_qty": quantity,
        "allocated_qty": quantity - need,
        "shortfall_qty": need,
        "status": (
            "INCOMPLETE_COST"
            if incomplete_lots
            else ("SHORTFALL" if need > 0 else "ALLOCATED")
        ),
        "incomplete_lot_ids": incomplete_lots,
        "cost_currency": currencies[0] if len(currencies) == 1 else ("MULTI_CURRENCY" if currencies else None),
        "total_allocated_cost": (
            format(by_currency[currencies[0]].quantize(Decimal("0.01")), "f")
            if len(currencies) == 1 and not incomplete_lots
            else None
        ),
        "by_currency": {c: format(v.quantize(Decimal("0.01")), "f") for c, v in sorted(by_currency.items())},
        "slices": slices,
        "external_execution_allowed": False,
    }


async def get_warehouse_report(
    workspace_id: str,
    *,
    canonical_sku: str | None = None,
    market_id: str | None = None,
    daily_sales_velocity: str | None = None,
    fifo_preview_sku: str | None = None,
    fifo_preview_qty: int | None = None,
) -> dict[str, Any]:
    _, bucket = _load_bucket(workspace_id)
    lots_raw = list(bucket["warehouse_lots"].values())
    if canonical_sku:
        lots_raw = [l for l in lots_raw if l["canonical_sku"] == canonical_sku]
    if market_id:
        lots_raw = [l for l in lots_raw if l["market_id"] == market_id]
    lots = [_compute_lot_landed(l) for l in sorted(lots_raw, key=lambda x: (x["received_date"], x["lot_id"]))]

    shipments = list(bucket["inbound_shipments"].values())
    if canonical_sku:
        shipments = [s for s in shipments if s["canonical_sku"] == canonical_sku]
    if market_id:
        shipments = [s for s in shipments if s["market_id"] == market_id]
    shipments.sort(key=lambda s: s["updated_at"], reverse=True)

    # Currency-isolated inventory value rollup + FBA 28-day low-inventory health
    val_by_currency: dict[str, Decimal] = defaultdict(Decimal)
    units_by_sku_wh: dict[tuple[str, str], int] = defaultdict(int)
    for lot in lots:
        units_by_sku_wh[(lot["canonical_sku"], lot["warehouse_type"])] += int(lot["quantity_remaining"])
        if lot["remaining_value"] is not None:
            val_by_currency[lot["cost_currency"]] += Decimal(lot["remaining_value"])

    vel_dec: Decimal | None = None
    if daily_sales_velocity is not None and daily_sales_velocity != "":
        vel_str = _clean_decimal_str(daily_sales_velocity, "daily_sales_velocity", allow_zero=False)
        vel_dec = Decimal(vel_str) if vel_str else None

    health_rows: list[dict[str, Any]] = []
    for (sku_k, wh_type), qty in sorted(units_by_sku_wh.items()):
        if vel_dec is None:
            health_rows.append({
                "canonical_sku": sku_k,
                "warehouse_type": wh_type,
                "units_on_hand": qty,
                "days_of_supply": None,
                "health_status": "unmeasured",
                "unmeasured_reason": "daily_sales_velocity_missing",
                "fba_low_inventory_risk": False,
            })
        else:
            dos = (Decimal(qty) / vel_dec).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            fba_risk = wh_type == "fba" and dos < FBA_LOW_INVENTORY_THRESHOLD_DAYS
            status = "fba_low_inventory_fee_risk" if fba_risk else ("low_stock" if dos < Decimal("14") else "healthy")
            health_rows.append({
                "canonical_sku": sku_k,
                "warehouse_type": wh_type,
                "units_on_hand": qty,
                "days_of_supply": format(dos, "f"),
                "health_status": status,
                "unmeasured_reason": None,
                "fba_low_inventory_risk": fba_risk,
            })

    fifo_preview = None
    if fifo_preview_sku and fifo_preview_qty is not None:
        fifo_preview = preview_fifo_allocation(lots_raw, fifo_preview_sku, fifo_preview_qty)

    currencies = sorted(val_by_currency.keys())
    return {
        "schema": "commerce-warehouse-lots-get-v1",
        "lots": lots,
        "inbound_shipments": shipments,
        "inventory_health": health_rows,
        "fifo_preview": fifo_preview,
        "summary": {
            "lot_count": len(lots),
            "total_units_remaining": sum(int(l["quantity_remaining"]) for l in lots),
            "incomplete_cost_lots": sum(1 for l in lots if l["landed_cost_status"] == "incomplete"),
            "in_transit_shipments": sum(1 for s in shipments if s["status"] == "in_transit"),
            "cost_currency": currencies[0] if len(currencies) == 1 else ("MULTI_CURRENCY" if currencies else None),
            "value_by_currency": {c: format(v.quantize(Decimal("0.01")), "f") for c, v in sorted(val_by_currency.items())},
        },
        "external_execution_allowed": False,
    }


async def upsert_warehouse_lot(
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str,
) -> dict[str, Any]:
    if payload.get("confirmed") is not True:
        raise EnterpriseLedgerError("confirmation_required", 400)
    idem = _clean_text(payload.get("idempotency_key"), "idempotency_key", max_len=160)
    lot_id = _clean_text(payload.get("lot_id"), "lot_id", max_len=80)
    if not _ID_RE.fullmatch(lot_id):
        raise EnterpriseLedgerError("invalid_lot_id", 400)
    sku = _clean_text(payload.get("canonical_sku"), "canonical_sku", max_len=128)
    if not _SKU_RE.fullmatch(sku):
        raise EnterpriseLedgerError("invalid_canonical_sku", 400)
    mid = _clean_text(payload.get("market_id"), "market_id", max_len=64)
    if mid == "sea_deferred" or (mid != "cn_origin" and mid not in market_profiles.MARKETS):
        raise EnterpriseLedgerError("invalid_market_id", 400)
    wh_code = _clean_text(payload.get("warehouse_code"), "warehouse_code", max_len=64)
    wh_type = _clean_text(payload.get("warehouse_type"), "warehouse_type", max_len=32)
    if wh_type not in WAREHOUSE_TYPES:
        raise EnterpriseLedgerError("invalid_warehouse_type", 400)
    qty_init = payload.get("quantity_initial")
    qty_rem = payload.get("quantity_remaining", qty_init)
    if type(qty_init) is not int or type(qty_rem) is not int or qty_init < 1 or not 0 <= qty_rem <= qty_init:
        raise EnterpriseLedgerError("invalid_lot_quantity", 400)
    ccy = _clean_text(payload.get("cost_currency"), "cost_currency", max_len=3).upper()
    if not _CURRENCY_RE.fullmatch(ccy):
        raise EnterpriseLedgerError("invalid_cost_currency", 400)
    received_date = _clean_date(payload.get("received_date"), "received_date", required=True)
    purchase = _clean_decimal_str(payload.get("unit_purchase_cost"), "unit_purchase_cost")
    freight = _clean_decimal_str(payload.get("unit_freight_cost"), "unit_freight_cost")
    duty = _clean_decimal_str(payload.get("unit_duty_cost"), "unit_duty_cost")
    prep = _clean_decimal_str(payload.get("unit_prep_cost"), "unit_prep_cost")

    req_hash = _canonical_sha256({
        "lot_id": lot_id,
        "canonical_sku": sku,
        "market_id": mid,
        "warehouse_code": wh_code,
        "warehouse_type": wh_type,
        "quantity_initial": qty_init,
        "quantity_remaining": qty_rem,
        "cost_currency": ccy,
        "received_date": received_date,
        "unit_purchase_cost": purchase,
        "unit_freight_cost": freight,
        "unit_duty_cost": duty,
        "unit_prep_cost": prep,
    })

    async with _workspace_lock(workspace_id):
        doc, bucket = _load_bucket(workspace_id)
        replayed = _check_idempotency(bucket, "wh_lot", idem, req_hash)
        if replayed is not None:
            return {**replayed, "replayed": True}
        existing = bucket["warehouse_lots"].get(lot_id)
        now = _now_iso()
        rec = {
            "lot_id": lot_id,
            "canonical_sku": sku,
            "market_id": mid,
            "warehouse_code": wh_code,
            "warehouse_type": wh_type,
            "quantity_initial": qty_init,
            "quantity_remaining": qty_rem,
            "cost_currency": ccy,
            "received_date": received_date,
            "unit_purchase_cost": purchase,
            "unit_freight_cost": freight,
            "unit_duty_cost": duty,
            "unit_prep_cost": prep,
            "updated_by": actor_id,
            "updated_at": now,
            "created_at": existing["created_at"] if existing else now,
        }
        rec["record_sha256"] = _canonical_sha256(rec)
        bucket["warehouse_lots"][lot_id] = rec
        resp = {
            "schema": "commerce-warehouse-lot-upsert-v1",
            "action": "updated" if existing else "created",
            "lot": _compute_lot_landed(rec),
            "replayed": False,
            "external_execution_allowed": False,
        }
        _store_idempotency(bucket, "wh_lot", idem, req_hash, resp)
        _save_bucket(workspace_id, doc, bucket)
        return resp


async def upsert_inbound_shipment(
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str,
) -> dict[str, Any]:
    if payload.get("confirmed") is not True:
        raise EnterpriseLedgerError("confirmation_required", 400)
    idem = _clean_text(payload.get("idempotency_key"), "idempotency_key", max_len=160)
    shipment_id = _clean_text(payload.get("shipment_id"), "shipment_id", max_len=80)
    if not _ID_RE.fullmatch(shipment_id):
        raise EnterpriseLedgerError("invalid_shipment_id", 400)
    sku = _clean_text(payload.get("canonical_sku"), "canonical_sku", max_len=128)
    mid = _clean_text(payload.get("market_id"), "market_id", max_len=64)
    if mid == "sea_deferred" or mid not in market_profiles.MARKETS:
        raise EnterpriseLedgerError("invalid_market_id", 400)
    dest_wh = _clean_text(payload.get("destination_warehouse"), "destination_warehouse", max_len=64)
    qty = payload.get("quantity")
    if type(qty) is not int or qty < 1 or qty > 10_000_000:
        raise EnterpriseLedgerError("invalid_shipment_quantity", 400)
    status = _clean_text(payload.get("status") or "planned", "status", max_len=24).lower()
    if status not in SHIPMENT_STATUSES:
        raise EnterpriseLedgerError("invalid_shipment_status", 400)
    ccy = _clean_text(payload.get("cost_currency") or "USD", "cost_currency", max_len=3).upper()
    total_freight = _clean_decimal_str(payload.get("total_freight_cost"), "total_freight_cost")
    total_duty = _clean_decimal_str(payload.get("total_duty_cost"), "total_duty_cost")
    eta_date = _clean_date(payload.get("eta_date"), "eta_date")

    prorated_freight = (
        format((Decimal(total_freight) / Decimal(qty)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP), "f")
        if total_freight is not None
        else None
    )
    prorated_duty = (
        format((Decimal(total_duty) / Decimal(qty)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP), "f")
        if total_duty is not None
        else None
    )

    req_hash = _canonical_sha256({
        "shipment_id": shipment_id,
        "canonical_sku": sku,
        "market_id": mid,
        "destination_warehouse": dest_wh,
        "quantity": qty,
        "status": status,
        "cost_currency": ccy,
        "total_freight_cost": total_freight,
        "total_duty_cost": total_duty,
        "eta_date": eta_date,
    })

    async with _workspace_lock(workspace_id):
        doc, bucket = _load_bucket(workspace_id)
        replayed = _check_idempotency(bucket, "wh_ship", idem, req_hash)
        if replayed is not None:
            return {**replayed, "replayed": True}
        existing = bucket["inbound_shipments"].get(shipment_id)
        now = _now_iso()
        rec = {
            "shipment_id": shipment_id,
            "canonical_sku": sku,
            "market_id": mid,
            "destination_warehouse": dest_wh,
            "quantity": qty,
            "status": status,
            "cost_currency": ccy,
            "total_freight_cost": total_freight,
            "total_duty_cost": total_duty,
            "prorated_unit_freight": prorated_freight,
            "prorated_unit_duty": prorated_duty,
            "eta_date": eta_date,
            "updated_by": actor_id,
            "updated_at": now,
            "created_at": existing["created_at"] if existing else now,
        }
        rec["record_sha256"] = _canonical_sha256(rec)
        bucket["inbound_shipments"][shipment_id] = rec
        resp = {
            "schema": "commerce-inbound-shipment-upsert-v1",
            "action": "updated" if existing else "created",
            "shipment": rec,
            "replayed": False,
            "external_execution_allowed": False,
        }
        _store_idempotency(bucket, "wh_ship", idem, req_hash, resp)
        _save_bucket(workspace_id, doc, bucket)
        return resp


# ============================================================================
# 4. Reconciled Settlement Batches Ledger
# ============================================================================

async def list_settlement_batches(workspace_id: str) -> dict[str, Any]:
    _, bucket = _load_bucket(workspace_id)
    batches = list(bucket["settlement_batches"])
    net_by_currency: dict[str, Decimal] = defaultdict(Decimal)
    sales_by_currency: dict[str, Decimal] = defaultdict(Decimal)
    total_orders = 0
    for b in batches:
        for ccy, info in (b.get("by_currency") or {}).items():
            net_by_currency[ccy] += Decimal(str(info.get("net_contribution") or "0"))
            sales_by_currency[ccy] += Decimal(str(info.get("gross_sales") or "0"))
            total_orders += int(info.get("order_count") or 0)
    return {
        "schema": "commerce-settlement-ledger-v1",
        "batch_count": len(batches),
        "total_orders": total_orders,
        "net_contribution_by_currency": {
            c: format(v.quantize(Decimal("0.01")), "f") for c, v in sorted(net_by_currency.items())
        },
        "gross_sales_by_currency": {
            c: format(v.quantize(Decimal("0.01")), "f") for c, v in sorted(sales_by_currency.items())
        },
        "batches": batches,
        "external_execution_allowed": False,
    }


async def import_settlement_batch(
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str,
) -> dict[str, Any]:
    if payload.get("confirmed") is not True:
        raise EnterpriseLedgerError("confirmation_required", 400)
    try:
        parsed = parse_settlement_payload(
            str(payload.get("platform") or ""),
            str(payload.get("raw_text") or ""),
            fmt=str(payload.get("format") or "auto"),
            default_currency=payload.get("default_currency"),
            store_ref=str(payload.get("store_ref") or "default-store"),
        )
    except ValueError as exc:
        raise EnterpriseLedgerError(str(exc), 400) from exc

    async with _workspace_lock(workspace_id):
        doc, bucket = _load_bucket(workspace_id)
        for existing in bucket["settlement_batches"]:
            if (
                existing["platform"] == parsed["platform"]
                and existing["store_ref"] == parsed["store_ref"]
                and existing["payload_sha256"] == parsed["payload_sha256"]
            ):
                return {"batch": existing, "replayed": True, "external_execution_allowed": False}

        batch_id = f"stl_{parsed['payload_sha256'][:12]}"
        record = {
            "batch_id": batch_id,
            **parsed,
            "imported_by": actor_id,
            "imported_at": _now_iso(),
        }
        bucket["settlement_batches"].insert(0, record)
        bucket["settlement_batches"] = bucket["settlement_batches"][:100]
        _save_bucket(workspace_id, doc, bucket)
        return {"batch": record, "replayed": False, "external_execution_allowed": False}


# ============================================================================
# 5. Read-Only 8 North-Star KPIs & M1/M2/M3 Go/No-Go Scorecard
# ============================================================================

async def compute_north_star_scorecard(
    session: AsyncSession,
    workspace_id: str,
    *,
    window_days: int = 30,
) -> dict[str, Any]:
    """Strictly read-only North-Star KPI scorecard (adapted from phone-lab/commerce/north_star_kpis.py)."""
    doc, bucket = _load_bucket(workspace_id)
    auto_bucket = doc.get("autonomous_ops") if isinstance(doc.get("autonomous_ops"), dict) else {}
    decisions = list(auto_bucket.get("decisions") or [])

    # Query PostgreSQL workspace operational counts (strictly read-only)
    releases = (
        await session.execute(
            select(ListingRelease).where(ListingRelease.workspace_id == workspace_id)
        )
    ).scalars().all()
    sku_count = int(
        (await session.execute(select(func.count(SkuProject.id)).where(SkuProject.workspace_id == workspace_id))).scalar() or 0
    )
    task_total = int(
        (
            await session.execute(
                select(func.count(RenderTask.id))
                .join(SkuProject, RenderTask.sku_id == SkuProject.id)
                .where(SkuProject.workspace_id == workspace_id)
            )
        ).scalar()
        or 0
    )
    task_completed = int(
        (
            await session.execute(
                select(func.count(RenderTask.id))
                .join(SkuProject, RenderTask.sku_id == SkuProject.id)
                .where(
                    SkuProject.workspace_id == workspace_id,
                    RenderTask.status == "COMPLETED",
                )
            )
        ).scalar()
        or 0
    )

    # 1. Net contribution after settlement (strictly currency-isolated)
    settlements = await list_settlement_batches(workspace_id)
    has_settlement = settlements["batch_count"] > 0
    kpi_1 = {
        "id": "net_contribution_after_settlement",
        "rank": 1,
        "label": "结算后真实净贡献",
        "status": "measured" if has_settlement else "unmeasured",
        "value": settlements["net_contribution_by_currency"] if has_settlement else None,
        "unmeasured_reason": None if has_settlement else "no_confirmed_settlement_batches_imported",
        "veto": False,
    }

    # 2. Cash tied up (warehouse inventory value by currency)
    wh_report = await get_warehouse_report(workspace_id)
    val_map = wh_report["summary"]["value_by_currency"]
    has_cash = bool(val_map)
    kpi_2 = {
        "id": "cash_tied_up",
        "rank": 2,
        "label": "库存与头程资金占用",
        "status": "measured" if has_cash else "unmeasured",
        "value": val_map if has_cash else None,
        "unmeasured_reason": None if has_cash else "no_complete_landed_cost_warehouse_lots",
        "veto": False,
    }

    # 3. E2E automation rate (auto_executed / total autonomous decisions)
    total_dec = len(decisions)
    auto_dec = sum(1 for d in decisions if d.get("status") == "auto_executed")
    auto_rate = (
        format((Decimal(auto_dec) / Decimal(total_dec) * Decimal("100")).quantize(Decimal("0.01")), "f")
        if total_dec > 0
        else None
    )
    kpi_3 = {
        "id": "e2e_automation_rate",
        "rank": 3,
        "label": "端到端自动化率",
        "status": "measured" if auto_rate is not None else "unmeasured",
        "value": f"{auto_rate}%" if auto_rate is not None else None,
        "unmeasured_reason": None if auto_rate is not None else "no_autonomous_decisions_recorded",
        "veto": False,
    }

    # 4. Human decisions per 100 actions/shipments
    human_dec = sum(1 for d in decisions if d.get("status") in ("approved", "rejected", "pending_approval"))
    human_per_100 = (
        format((Decimal(human_dec) / Decimal(total_dec) * Decimal("100")).quantize(Decimal("0.01")), "f")
        if total_dec > 0
        else None
    )
    kpi_4 = {
        "id": "human_decisions_per_100_shipments",
        "rank": 4,
        "label": "每百次决策人工介入",
        "status": "measured" if human_per_100 is not None else "unmeasured",
        "value": human_per_100,
        "unmeasured_reason": None if human_per_100 is not None else "no_autonomous_decisions_recorded",
        "veto": False,
    }

    # 5. Duplicate external actions (hard redline: 0 allowed!)
    seen_hashes: set[tuple[str, str]] = set()
    dup_count = 0
    for rel in releases:
        if rel.status in ("SUBMITTED", "CONFIRMED"):
            sig = (str(rel.platform or ""), str(rel.payload_sha256 or rel.preview_sha256 or ""))
            if sig in seen_hashes:
                dup_count += 1
            else:
                seen_hashes.add(sig)
    kpi_5 = {
        "id": "duplicate_external_actions",
        "rank": 5,
        "label": "重复外部动作数（硬红线）",
        "status": "breached" if dup_count > 0 else "measured",
        "value": dup_count,
        "unmeasured_reason": None,
        "veto": True,
    }

    # 6. Compliance expiry & alert posture (MTTD/MTTR proxy)
    cert_view = await list_certificates(workspace_id, within_days=30)
    expired_certs = cert_view["summary"]["expired"]
    kpi_6 = {
        "id": "mttd_mttr",
        "rank": 6,
        "label": "合规证照到期预警健康度",
        "status": "breached" if expired_certs > 0 else ("measured" if cert_view["summary"]["total"] > 0 else "unmeasured"),
        "value": (
            f"过期 {expired_certs} / 30天预警 {cert_view['summary']['expiring_soon']}"
            if cert_view["summary"]["total"] > 0
            else None
        ),
        "unmeasured_reason": None if cert_view["summary"]["total"] > 0 else "no_compliance_certificates_registered",
        "veto": False,
    }

    # 7. Visual & delivery readiness rate
    visual_rate = (
        format((Decimal(task_completed) / Decimal(task_total) * Decimal("100")).quantize(Decimal("0.01")), "f")
        if task_total > 0
        else None
    )
    kpi_7 = {
        "id": "fulfillment_on_time_and_returns_recovery",
        "rank": 7,
        "label": "视觉与交付任务达标率",
        "status": "measured" if visual_rate is not None else "unmeasured",
        "value": f"{visual_rate}% ({task_completed}/{task_total})" if visual_rate is not None else None,
        "unmeasured_reason": None if visual_rate is not None else "no_render_tasks_in_workspace",
        "veto": False,
    }

    # 8. AI cost per order (fail-closed until order billing telemetry is connected)
    kpi_8 = {
        "id": "ai_token_cost_per_order",
        "rank": 8,
        "label": "单单 AI 算力与 Token 成本",
        "status": "unmeasured",
        "value": None,
        "unmeasured_reason": "order_level_token_metering_not_connected",
        "veto": False,
    }

    kpis = [kpi_1, kpi_2, kpi_3, kpi_4, kpi_5, kpi_6, kpi_7, kpi_8]

    # Deterministic M1 / M2 / M3 release gates with one-vote veto
    veto_breached = dup_count > 0
    m1_checks = [
        {"id": "zero_duplicate_external_actions", "label": "零重复外部提交（一票否决）", "status": "FAIL" if veto_breached else "PASS"},
        {"id": "workspace_sku_present", "label": "已建立至少 1 个商品档案", "status": "PASS" if sku_count > 0 else "FAIL"},
        {"id": "zero_expired_certificates", "label": "无已过期合规证照", "status": "FAIL" if expired_certs > 0 else "PASS"},
    ]
    m1_status = "NO_GO" if any(c["status"] == "FAIL" for c in m1_checks) else "GO"

    m2_checks = [
        {"id": "confirmed_settlement_reconciled", "label": "已导入并核对确认结算账单", "status": "PASS" if has_settlement else "UNMEASURED"},
        {"id": "warehouse_fifo_landed_cost", "label": "已建立完整到岸成本仓库批次", "status": "PASS" if has_cash else "UNMEASURED"},
        {"id": "zero_duplicate_external_actions", "label": "零重复外部提交（一票否决）", "status": "FAIL" if veto_breached else "PASS"},
    ]
    m2_status = (
        "NO_GO"
        if any(c["status"] == "FAIL" for c in m2_checks)
        else ("UNMEASURED" if any(c["status"] == "UNMEASURED" for c in m2_checks) else "GO")
    )

    m3_checks = [
        {"id": "e2e_automation_ge_85", "label": "端到端自动化率 >= 85%", "status": "UNMEASURED" if auto_rate is None else ("PASS" if Decimal(auto_rate) >= Decimal("85") else "FAIL")},
        {"id": "ai_cost_metered", "label": "单单 AI 成本已计量且 <= 2% GMV", "status": "UNMEASURED"},
        {"id": "zero_duplicate_external_actions", "label": "零重复外部提交（一票否决）", "status": "FAIL" if veto_breached else "PASS"},
    ]
    m3_status = (
        "NO_GO"
        if any(c["status"] == "FAIL" for c in m3_checks)
        else ("UNMEASURED" if any(c["status"] == "UNMEASURED" for c in m3_checks) else "GO")
    )

    return {
        "schema": "commerce-north-star-scorecard-v1",
        "window_days": window_days,
        "computed_at": _now_iso(),
        "read_only": True,
        "currency_conversion": False,
        "external_execution_allowed": False,
        "kpis": kpis,
        "summary": {
            "measured": sum(1 for k in kpis if k["status"] == "measured"),
            "unmeasured": sum(1 for k in kpis if k["status"] == "unmeasured"),
            "breached": sum(1 for k in kpis if k["status"] == "breached"),
        },
        "gates": {
            "M1": {"label": "M1 试卖放行门禁", "status": m1_status, "checks": m1_checks},
            "M2": {"label": "M2 财务与履约放行门禁", "status": m2_status, "checks": m2_checks},
            "M3": {"label": "M3 全自动规模化门禁", "status": m3_status, "checks": m3_checks},
        },
    }
