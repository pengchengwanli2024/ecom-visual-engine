"""上架准备包：证据、报价、翻译出处、文案血缘和待核项。

采购下单不在本包内。任一待核项未关闭时状态为 HOLD，且 ``write_allowed``
保持为假。准备包挂在既有 ``listing_release.frozen`` 上，不另建任务账本。
视觉产物只按 ``sku_projects`` / ``sku_artifacts`` 的现有身份核对哈希。
"""

from __future__ import annotations

import re
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_release import digest
from app.commerce.operating_contract import (
    CONTRACT_VERSION,
    attention_view,
    capability,
    gate_error_codes,
    notification_visibility,
    source_version_record,
)
from app.models import SkuArtifact, SkuProject

PREP_SCHEMA = "ecomflow-listing-prep-v1"
_SHA256 = re.compile(r"^[a-f0-9]{64}$")
_CURRENCY = re.compile(r"^[A-Z]{3}$")
_KNOWN_KEYS = frozenset(
    {
        "schema",
        "candidate",
        "offer_id",
        "platform_sku",
        "platform_observation",
        "evidence",
        "supplier_quotes",
        "translations",
        "lineage",
        "pending_verification",
        "authorization",
        "artifacts",
    }
)
_PROVENANCE = ("source_id", "source_version", "content_sha256", "observed_at")


class PrepError(ValueError):
    """准备包无法解释时的稳定错误码。缺业务项不走这里，而是 HOLD。"""


def artifact_record_sha(record: dict[str, Any]) -> str:
    """视觉产物哈希。输入是 ``sku_artifacts`` 行的身份字段，不是新的资产表。"""
    return digest(
        {
            "id": record.get("id") or "",
            "sku_id": record.get("sku_id") or "",
            "artifact_type": record.get("artifact_type") or "",
            "url": record.get("url") or "",
            "label": record.get("label") or "",
            "meta_json": record.get("meta_json") or {},
        }
    )


def artifact_dict(row: SkuArtifact) -> dict[str, Any]:
    return {
        "id": row.id,
        "sku_id": row.sku_id,
        "artifact_type": row.artifact_type,
        "url": row.url,
        "label": row.label or "",
        "meta_json": row.meta_json or {},
    }


async def load_sku_matrix(
    session: AsyncSession,
    workspace_id: str,
    prep: dict[str, Any],
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """按工作区读取矩阵行和视觉产物。读不到就交给评估函数 HOLD。"""
    candidate = prep.get("candidate") if isinstance(prep, dict) else None
    sku_id = candidate.get("sku_id") if isinstance(candidate, dict) else None
    if not isinstance(sku_id, str) or not sku_id.strip():
        return None, []
    sku = (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id.strip(),
                SkuProject.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if sku is None:
        return None, []
    rows = (
        await session.execute(
            select(SkuArtifact).where(
                SkuArtifact.sku_id == sku.id,
                SkuArtifact.workspace_id == workspace_id,
            )
        )
    ).scalars().all()
    return (
        {"id": sku.id, "sku_code": sku.sku_code, "workspace_id": sku.workspace_id},
        [artifact_dict(row) for row in rows],
    )


def evaluate_listing_prep(
    pack: Any,
    *,
    sku_row: dict[str, Any] | None = None,
    artifacts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """评估准备包。缺必填、待核项或矩阵绑定失败时 HOLD，且不允许写入。"""
    if not isinstance(pack, dict):
        raise PrepError("invalid_listing_prep")
    if "purchase_order" in pack or "purchase_orders" in pack:
        raise PrepError("purchase_order_out_of_scope")
    unknown = sorted(set(pack) - _KNOWN_KEYS)
    if unknown:
        raise PrepError("invalid_listing_prep")
    if pack.get("schema") != PREP_SCHEMA:
        raise PrepError("invalid_listing_prep")

    missing: list[str] = []
    candidate = pack.get("candidate")
    if not isinstance(candidate, dict):
        missing.append("candidate")
        candidate = {}
    sku_id = _text(candidate.get("sku_id"))
    candidate_sku = _text(candidate.get("candidate_sku"))
    if not sku_id:
        missing.append("candidate.sku_id")
    if not candidate_sku:
        missing.append("candidate.candidate_sku")
    offer_id = _text(pack.get("offer_id"))
    if not offer_id:
        missing.append("offer_id")
    offer_merge = bool(offer_id and candidate_sku and offer_id == candidate_sku)
    if offer_merge:
        missing.append("offer_id_copied_from_candidate_sku")

    platform_sku, platform_observed = _platform_observation(
        pack.get("platform_observation"), missing
    )
    if pack.get("platform_sku") not in (None, "", platform_sku):
        # 顶层平台 SKU 不能代替带版本的观察记录。
        missing.append("platform_sku_source_version")
        platform_observed = False
        platform_sku = ""

    evidence = _collection(pack.get("evidence"), "evidence", missing, limit=50)
    quotes = _collection(pack.get("supplier_quotes"), "supplier_quotes", missing, limit=20)
    translations = _collection(pack.get("translations"), "translations", missing, limit=50)
    _provenance(evidence, "evidence", missing)
    _provenance(quotes, "supplier_quotes", missing)
    _provenance(translations, "translations", missing)
    _quote_money(quotes, missing)

    evidence_sources = {_text(item.get("source_id")) for item in evidence if _text(item.get("source_id"))}
    suppliers = {_text(item.get("supplier_ref")) for item in quotes if _text(item.get("supplier_ref"))}
    if len(evidence_sources) < 2:
        missing.append("evidence_source_diversity")
    if len(suppliers) < 2:
        missing.append("supplier_quote_diversity")
    if not translations:
        missing.append("translation_provenance")

    lineage_status, blocked = _lineage(pack.get("lineage"), evidence, missing)
    rights, physical = _pending(pack.get("pending_verification"), missing)
    authorized, write_scope, configured = _authorization(pack.get("authorization"), missing)
    bound, bound_count = _bind_matrix(
        sku_id, candidate_sku, pack.get("artifacts"), sku_row, artifacts or [], missing
    )

    pending_blocks_write = rights != "verified" or physical != "verified"
    held = bool(missing) or lineage_status != "PASS" or pending_blocks_write
    write_allowed = (
        not held
        and bound
        and authorized
        and write_scope
        and not pending_blocks_write
    )
    status = "HOLD" if held or not bound else "READY"
    if status != "READY" or pending_blocks_write:
        status = "HOLD"
        write_allowed = False
    flags = capability(
        configured=configured,
        authorized=authorized,
        read_success=platform_observed,
        write_allowed=write_allowed,
        message_delivered=False,
    )
    return {
        "schema": PREP_SCHEMA,
        "contract_version": CONTRACT_VERSION,
        "status": status,
        "missing": _unique(missing),
        "marketplace_writes": False,
        "review_required": True,
        "purchase_order": "out_of_scope",
        "identities": {
            "sku_id": sku_id,
            "candidate_sku": candidate_sku,
            "offer_id": offer_id,
            "platform_sku": platform_sku if platform_observed else "",
            "platform_sku_observed": platform_observed,
            "candidate_is_platform_sku": False,
            "same_text_merges_kinds": False,
            "offer_id_copied_from_candidate_sku": offer_merge,
            "kinds_collapsed": False,
        },
        "sources": {
            "evidence": len(evidence_sources),
            "suppliers": len(suppliers),
            "translations": len(translations),
        },
        "lineage": {"status": lineage_status, "blocked_fields": blocked},
        "pending_verification": {"rights": rights, "physical_goods": physical},
        "rules": {
            "pending_verification_holds": pending_blocks_write,
            "pending_verification_blocks_write_allowed": pending_blocks_write,
        },
        "sku_matrix": {"bound": bound, "artifact_count": bound_count},
        "capability": flags,
        "gate_errors": gate_error_codes(flags),
        "notification": notification_visibility(failure_visible=status == "HOLD"),
        "attention": attention_view(None),
        "automatic_resend": False,
    }


def _platform_observation(value: Any, missing: list[str]) -> tuple[str, bool]:
    if value is None:
        return "", False
    if not isinstance(value, dict):
        missing.append("platform_observation")
        return "", False
    version = source_version_record(
        value.get("source_ref") or value.get("source_id"),
        value.get("content_sha256") or value.get("source_sha256"),
        value.get("observed_at"),
        source_id=_text(value.get("source_id")),
    )
    if version["status"] != "VERSIONED":
        missing.extend(f"platform_observation.{item}" for item in version["missing"])
        return "", False
    platform_sku = _text(value.get("platform_sku"))
    if not platform_sku:
        missing.append("platform_observation.platform_sku")
        return "", False
    return platform_sku, True


def _collection(value: Any, name: str, missing: list[str], *, limit: int) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        missing.append(name)
        return []
    if len(value) > limit:
        missing.append(f"{name}_too_many")
        return []
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, item in enumerate(value):
        if not isinstance(item, dict):
            missing.append(f"{name}[{index}]")
            continue
        item_id = _text(item.get("id"))
        if not item_id or item_id in seen:
            missing.append(f"{name}[{index}].id")
        seen.add(item_id)
        items.append(item)
    return items


def _provenance(items: list[dict[str, Any]], name: str, missing: list[str]) -> None:
    for index, item in enumerate(items):
        prefix = f"{name}[{index}]"
        for key in _PROVENANCE:
            if key not in item or item.get(key) in (None, ""):
                missing.append(f"{prefix}.{key}")
        digest = item.get("content_sha256")
        if isinstance(digest, str) and digest and not _SHA256.fullmatch(digest):
            missing.append(f"{prefix}.content_sha256")
        if item.get("observed_at") not in (None, "") and not _tz_ok(item.get("observed_at")):
            missing.append(f"{prefix}.observed_at")
        if "source_version" in item and not _text(item.get("source_version")):
            missing.append(f"{prefix}.source_version")


def _quote_money(quotes: list[dict[str, Any]], missing: list[str]) -> None:
    for index, item in enumerate(quotes):
        prefix = f"supplier_quotes[{index}]"
        if not _text(item.get("supplier_ref")):
            missing.append(f"{prefix}.supplier_ref")
        currency = item.get("currency")
        if not isinstance(currency, str) or not _CURRENCY.fullmatch(currency):
            missing.append(f"{prefix}.currency")
        price = item.get("unit_price")
        if not isinstance(price, str) or not _money_ok(price):
            missing.append(f"{prefix}.unit_price")


def _lineage(
    value: Any,
    evidence: list[dict[str, Any]],
    missing: list[str],
) -> tuple[str, list[str]]:
    if not isinstance(value, dict):
        missing.append("lineage")
        return "HOLD", []
    lineage_start = len(missing)
    facts = value.get("facts")
    claims = value.get("claims")
    fields = value.get("fields")
    if not isinstance(facts, list) or not facts:
        missing.append("lineage.facts")
        facts = []
    if not isinstance(claims, list) or not claims:
        missing.append("lineage.claims")
        claims = []
    if not isinstance(fields, list) or not fields:
        missing.append("lineage.fields")
        fields = []
    evidence_ids = {_text(item.get("id")) for item in evidence}
    fact_ids: set[str] = set()
    proven: set[str] = set()
    for index, fact in enumerate(facts):
        if not isinstance(fact, dict):
            missing.append(f"lineage.facts[{index}]")
            continue
        fact_id = _text(fact.get("id"))
        refs = fact.get("evidence_ids")
        if not fact_id:
            missing.append(f"lineage.facts[{index}].id")
            continue
        fact_ids.add(fact_id)
        if not isinstance(refs, list) or not refs or any(ref not in evidence_ids for ref in refs):
            missing.append(f"lineage.facts[{index}].evidence_ids")
        else:
            proven.add(fact_id)
    passed: set[str] = set()
    for index, claim in enumerate(claims):
        if not isinstance(claim, dict):
            missing.append(f"lineage.claims[{index}]")
            continue
        claim_id = _text(claim.get("id"))
        refs = claim.get("fact_ids")
        if not claim_id:
            missing.append(f"lineage.claims[{index}].id")
            continue
        if (
            not isinstance(refs, list)
            or not refs
            or any(ref not in fact_ids for ref in refs)
            or any(ref not in proven for ref in refs)
        ):
            missing.append(f"lineage.claims[{index}].fact_ids")
        else:
            passed.add(claim_id)
    blocked: list[str] = []
    for index, field in enumerate(fields):
        if not isinstance(field, dict):
            missing.append(f"lineage.fields[{index}]")
            blocked.append(str(index))
            continue
        field_id = _text(field.get("id")) or str(index)
        refs = field.get("claim_ids")
        if not isinstance(refs, list) or not refs or any(ref not in passed for ref in refs):
            missing.append(f"lineage.fields[{index}].claim_ids")
            blocked.append(field_id)
    if blocked or missing[lineage_start:]:
        return "HOLD", blocked
    return "PASS", []


def _pending(value: Any, missing: list[str]) -> tuple[str, str]:
    if not isinstance(value, dict):
        missing.append("pending_verification")
        return "pending", "pending"
    rights = value.get("rights")
    physical = value.get("physical_goods")
    if rights not in {"pending", "verified"}:
        missing.append("rights_state_invalid" if rights is not None else "rights_pending_verification")
        rights = "pending"
    elif rights != "verified":
        missing.append("rights_pending_verification")
    if physical not in {"pending", "verified"}:
        missing.append(
            "physical_goods_state_invalid"
            if physical is not None
            else "physical_goods_pending_verification"
        )
        physical = "pending"
    elif physical != "verified":
        missing.append("physical_goods_pending_verification")
    return str(rights), str(physical)


def _authorization(value: Any, missing: list[str]) -> tuple[bool, bool, bool]:
    if not isinstance(value, dict):
        missing.append("authorization")
        return False, False, False
    flags: dict[str, bool] = {}
    for key in ("configured", "authorized", "write_scope"):
        flag = value.get(key)
        if not isinstance(flag, bool):
            missing.append(f"authorization.{key}")
            flags[key] = False
        else:
            flags[key] = flag
    return flags["authorized"], flags["write_scope"], flags["configured"]


def _bind_matrix(
    sku_id: str,
    candidate_sku: str,
    declared: Any,
    sku_row: dict[str, Any] | None,
    artifacts: list[dict[str, Any]],
    missing: list[str],
) -> tuple[bool, int]:
    if not isinstance(declared, list) or not declared:
        missing.append("artifacts")
        return False, 0
    if sku_row is None:
        missing.append("sku_matrix_binding")
        return False, 0
    if sku_row.get("id") != sku_id or sku_row.get("sku_code") != candidate_sku:
        missing.append("candidate_sku_mismatch")
        return False, 0
    by_id = {item.get("id"): item for item in artifacts}
    matched = 0
    for index, item in enumerate(declared):
        if not isinstance(item, dict):
            missing.append(f"artifacts[{index}]")
            continue
        artifact_id = _text(item.get("artifact_id"))
        expected = item.get("artifact_sha256")
        row = by_id.get(artifact_id)
        if row is None or row.get("sku_id") != sku_id:
            missing.append(f"artifacts[{index}].artifact_id")
            continue
        actual = artifact_record_sha(row)
        if not isinstance(expected, str) or expected != actual:
            missing.append(f"artifacts[{index}].artifact_sha256")
            continue
        matched += 1
    return matched == len(declared) and matched > 0, matched


def _money_ok(value: str) -> bool:
    try:
        amount = Decimal(value)
    except (InvalidOperation, ValueError):
        return False
    return amount.is_finite() and amount > 0


def _tz_ok(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return False
    return parsed.tzinfo is not None


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _unique(items: list[str]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for item in items:
        if item not in seen:
            seen.add(item)
            ordered.append(item)
    return ordered
