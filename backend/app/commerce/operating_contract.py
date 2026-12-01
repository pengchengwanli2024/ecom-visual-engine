"""EcomFlow 运营/商务语义合同。

沿用已经落在账本和接口上的词，不另起一套状态机：

- 测算：``HOLD`` / ``CALCULATED``
- 快照与准备包：``HOLD`` / ``READY``
- 上架账本：``FROZEN`` / ``APPROVED`` / ``SUBMITTING`` / ``CONFIRMED`` /
  ``SIMULATED`` / ``UNKNOWN`` / ``REJECTED``

本模块只补这些词还没有分开的判断：来源版本、未知不得自动重发、
缺必填即 HOLD、候选 SKU 与平台 SKU、已读/已知晓与已解决、以及
已配置、已授权、读成功、允许写入、消息送达五道门。

下面六条是合同正文，不靠调用方自己推断：

1. 候选 SKU 与平台 SKU 是两种标识。全部 offer 都已导入时，不同的
   ``offer_id`` 也不能合成一条 ``CONFIRMED``。``offer_id = sku_code``
   这个合并仍然禁止。
2. 已读、已知晓都不是已解决。
3. 五道门各有自己的错误码，不能收成一个共享失败。
4. 翻页失败不得覆盖已有证据。读失败不得覆盖旧快照。这是两条保护。
5. 准备包里待核的项必须 HOLD，并且不能进入允许写入。
6. 消息未送达归 KF-2。失败可见不等于通知可达。本模块不实现通知适配器。
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any

CONTRACT_VERSION = "ecomflow-operating-contract-v1"
ATTENTION_SCHEMA = "ecomflow-attention-v1"

IDENTITY_CANDIDATE_SKU = "candidate_sku"
IDENTITY_OFFER_ID = "offer_id"
IDENTITY_PLATFORM_SKU = "platform_sku"
IDENTITY_UNCLASSIFIED_SKU = "unclassified_sku"

ATTENTION_UNREAD = "unread"
ATTENTION_READ = "read"
ATTENTION_ACKNOWLEDGED = "acknowledged"
ATTENTION_RESOLVED = "resolved"
ATTENTION_STATES = frozenset(
    {
        ATTENTION_UNREAD,
        ATTENTION_READ,
        ATTENTION_ACKNOWLEDGED,
        ATTENTION_RESOLVED,
    }
)
ATTENTION_ACTIONS = frozenset({"read", "acknowledge", "resolve"})

# 提交已经发出但结果不能当成失败关闭时，禁止用同一次操作自动重发。
AUTOMATIC_RESEND_BLOCKED = frozenset({"UNKNOWN", "SUBMITTING"})

# 采集任务上由人发起的显式重试。与上架账本的新幂等键重发不是同一个动作。
COLLECTION_EXPLICIT_RETRY = frozenset({"FAILED", "UNKNOWN", "CANCELLED"})

GATE_ERROR_NOT_CONFIGURED = "gate_not_configured"
GATE_ERROR_NOT_AUTHORIZED = "gate_not_authorized"
GATE_ERROR_READ_UNSUCCESSFUL = "gate_read_unsuccessful"
GATE_ERROR_WRITE_NOT_ALLOWED = "gate_write_not_allowed"
GATE_ERROR_MESSAGE_NOT_DELIVERED = "gate_message_not_delivered"
GATE_ERROR_CODES = (
    GATE_ERROR_NOT_CONFIGURED,
    GATE_ERROR_NOT_AUTHORIZED,
    GATE_ERROR_READ_UNSUCCESSFUL,
    GATE_ERROR_WRITE_NOT_ALLOWED,
    GATE_ERROR_MESSAGE_NOT_DELIVERED,
)

OFFER_MERGE_FORBIDDEN = "offer_id_copied_from_candidate_sku"
OFFERS_NOT_SYNTHESIZED = "offer_ids_not_synthesized_to_confirmed"
READ_FAILED_SNAPSHOT_KEPT = "read_failed_snapshot_kept"
PAGINATION_FAILED_EVIDENCE_KEPT = "pagination_failed_evidence_kept"
FAILURE_VISIBLE_NE_NOTIFICATION = "failure_visible_ne_notification_reachable"

_SHA256 = re.compile(r"^[a-f0-9]{64}$")


def automatic_resend_allowed(status: str) -> bool:
    """同一次上架操作的自动重发。

    这个判断不描述采集任务的显式重试。采集 ``UNKNOWN`` 能不能由人新建
    一次任务，看 ``collection_explicit_retry_allowed``。
    """
    return status not in AUTOMATIC_RESEND_BLOCKED


def collection_explicit_retry_allowed(status: str) -> bool:
    """采集任务可由人显式重试。重试会新建任务，并使用新的幂等键。

    ``UNKNOWN`` 在这里允许。这不是上架账本用新幂等键自动重发。
    """
    return status in COLLECTION_EXPLICIT_RETRY


def listing_new_key_resend_allowed(status: str, *, new_idempotency_key: bool) -> bool:
    """新幂等键不能让上架 ``UNKNOWN`` 或中断中的 ``SUBMITTING`` 自动重发。

    ``new_idempotency_key`` 必须由调用方传入。即便它为真，上述两个状态
    仍然返回假。已批准的首次提交才返回真。
    """
    if status in AUTOMATIC_RESEND_BLOCKED:
        return False
    return new_idempotency_key is True and status == "APPROVED"


def capability(
    *,
    configured: bool,
    authorized: bool,
    read_success: bool,
    write_allowed: bool,
    message_delivered: bool,
) -> dict[str, bool]:
    """五道门各自取值。调用方必须逐项传入，不能由其中一项推导另一项。"""
    return {
        "configured": bool(configured),
        "authorized": bool(authorized),
        "read_success": bool(read_success),
        "write_allowed": bool(write_allowed),
        "message_delivered": bool(message_delivered),
    }


def gate_error_codes(flags: dict[str, bool]) -> list[str]:
    """五道门各失败各记一个码。列表里不会出现一个共享的 ``failed``。"""
    ordered = (
        ("configured", GATE_ERROR_NOT_CONFIGURED),
        ("authorized", GATE_ERROR_NOT_AUTHORIZED),
        ("read_success", GATE_ERROR_READ_UNSUCCESSFUL),
        ("write_allowed", GATE_ERROR_WRITE_NOT_ALLOWED),
        ("message_delivered", GATE_ERROR_MESSAGE_NOT_DELIVERED),
    )
    return [code for key, code in ordered if flags.get(key) is not True]


def notification_visibility(*, failure_visible: bool) -> dict[str, Any]:
    """失败可见不等于通知可达。未送达归 KF-2，这里不实现通知适配器。"""
    return {
        "owner": "KF-2",
        "adapter_implemented": False,
        "failure_visible": bool(failure_visible),
        "notification_reachable": False,
        "message_delivered": False,
        "rule": FAILURE_VISIBLE_NE_NOTIFICATION,
    }


def failed_read_keeps_snapshot(previous: Any, *, read_ok: bool) -> dict[str, Any]:
    """读失败不得覆盖旧快照。这个函数不接收、也不改证据列表。"""
    if read_ok:
        return {
            "code": "read_succeeded",
            "overwrite": True,
            "protection": "snapshot",
            "snapshot": previous,
        }
    return {
        "code": READ_FAILED_SNAPSHOT_KEPT,
        "overwrite": False,
        "protection": "snapshot",
        "snapshot": previous,
    }


def failed_page_keeps_evidence(existing: Any, page: Any) -> dict[str, Any]:
    """翻页失败不得覆盖已有证据。这个函数不接收、也不改快照。"""
    kept = list(existing) if isinstance(existing, list) else []
    failed = (
        not isinstance(page, dict)
        or page.get("ok") is False
        or page.get("pagination_failed") is True
    )
    if failed:
        return {
            "code": PAGINATION_FAILED_EVIDENCE_KEPT,
            "overwrite": False,
            "protection": "evidence_page",
            "evidence": kept,
        }
    incoming = page.get("items") if isinstance(page.get("items"), list) else []
    return {
        "code": "evidence_page_appended",
        "overwrite": False,
        "protection": "evidence_page",
        "evidence": kept + incoming,
    }


def _offer_and_candidate_texts(node: Any) -> tuple[set[str], set[str]]:
    """收集这一层以及嵌套准备包里的 offer 与候选标识。"""
    offers: set[str] = set()
    sources: set[str] = set()
    if not isinstance(node, dict):
        return offers, sources
    offer = _text(node.get("offer_id"))
    if offer:
        offers.add(offer)
    for key in ("sku", "sku_code", "candidate_sku"):
        text = _text(node.get(key))
        if text:
            sources.add(text)
    candidate = node.get("candidate")
    if isinstance(candidate, dict):
        nested_offer, nested_source = _offer_and_candidate_texts(candidate)
        offers |= nested_offer
        sources |= nested_source
    prep = node.get("listing_prep")
    if isinstance(prep, dict) and prep is not node:
        nested_offer, nested_source = _offer_and_candidate_texts(prep)
        offers |= nested_offer
        sources |= nested_source
    return offers, sources


def offer_copied_from_candidate(draft: Any) -> str:
    """任一 ``offer_id`` 等于任一候选 SKU / ``sku`` / ``sku_code`` 时返回禁止码。

    顶层和 ``listing_prep`` 里的值都算。只填了 ``sku``、没有 ``offer_id`` 时
    不在这里判合并；Ozon 适配器仍有单字段回退，新草稿不能靠把两边写成
    同一个值来通过冻结。
    """
    offers, sources = _offer_and_candidate_texts(draft)
    if offers & sources:
        return OFFER_MERGE_FORBIDDEN
    return ""


def import_offers_confirmation(items: Any) -> dict[str, Any]:
    """导入回执不能把不同的 ``offer_id`` 合成一条 ``CONFIRMED``。

    全部条目都是 ``imported`` 也不够。平台 SKU 不会从这些 offer 里合成。
    只有恰好一个 ``offer_id`` 且全部为 ``imported`` 时，才是单条导入回执。
    """
    rows = [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []
    offer_ids: list[str] = []
    statuses: list[str] = []
    for item in rows:
        offer_id = item.get("offer_id")
        if isinstance(offer_id, str) and offer_id.strip():
            offer_ids.append(offer_id.strip())
        statuses.append(str(item.get("status") or "").lower())
    distinct = set(offer_ids)
    all_imported = bool(statuses) and set(statuses) <= {"imported"}
    every_row_has_offer = len(rows) > 0 and len(offer_ids) == len(rows)
    if all_imported and every_row_has_offer and len(distinct) == 1 and len(rows) == 1:
        return {
            "confirmed": True,
            "platform_sku": "",
            "candidate_is_platform_sku": False,
            "code": "single_offer_import_receipt",
        }
    if all_imported and len(rows) > 1 and (
        not every_row_has_offer or len(distinct) != 1
    ):
        return {
            "confirmed": False,
            "platform_sku": "",
            "candidate_is_platform_sku": False,
            "code": OFFERS_NOT_SYNTHESIZED,
        }
    return {
        "confirmed": False,
        "platform_sku": "",
        "candidate_is_platform_sku": False,
        "code": "import_not_confirmed",
    }


def source_version_record(
    source_ref: Any,
    source_sha256: Any,
    observed_at: datetime | str | None,
    *,
    source_id: str = "",
) -> dict[str, Any]:
    """来源版本 = 来源引用 + 内容 SHA-256 + 带时区的观察时间。缺一则 HOLD。"""
    missing: list[str] = []
    ref = source_ref.strip() if isinstance(source_ref, str) else ""
    digest = source_sha256 if isinstance(source_sha256, str) else ""
    observed = _observed_at(observed_at)
    if not ref:
        missing.append("source_ref")
    if not _SHA256.fullmatch(digest):
        missing.append("source_sha256")
    if not observed:
        missing.append("observed_at")
    version = digest if "source_sha256" not in missing else ""
    return {
        "status": "HOLD" if missing else "VERSIONED",
        "source_id": source_id,
        "source_ref": ref,
        "source_version": version,
        "source_sha256": digest if "source_sha256" not in missing else "",
        "observed_at": observed,
        "missing": missing,
    }


def caller_input_contract() -> dict[str, Any]:
    """调用方手填测算没有来源版本，也没有平台读写或消息送达。"""
    result = {
        "version": CONTRACT_VERSION,
        "source": {
            "kind": "caller_input",
            "versioned": False,
            "missing": ["source_version"],
        },
        "capability": capability(
            configured=False,
            authorized=False,
            read_success=False,
            write_allowed=False,
            message_delivered=False,
        ),
        "automatic_resend": False,
    }
    flags = result["capability"]
    result["gate_errors"] = gate_error_codes(flags)
    return result


def attention_view(record: Any) -> dict[str, Any]:
    """没有合法注意力记录时保持未读。已读和已知晓都不是已解决。"""
    base = {
        "schema": ATTENTION_SCHEMA,
        "state": ATTENTION_UNREAD,
        "resolved": False,
        "read_equals_resolved": False,
        "acknowledged_equals_resolved": False,
        "actor_id": "",
        "reason": "",
    }
    if not isinstance(record, dict) or record.get("schema") != ATTENTION_SCHEMA:
        return base
    state = record.get("state")
    if state not in ATTENTION_STATES:
        return base
    actor = record.get("actor_id") if isinstance(record.get("actor_id"), str) else ""
    reason = record.get("reason") if isinstance(record.get("reason"), str) else ""
    if state == ATTENTION_RESOLVED and (not actor.strip() or not reason.strip()):
        base["state"] = ATTENTION_ACKNOWLEDGED
        return base
    return {
        "schema": ATTENTION_SCHEMA,
        "state": state,
        "resolved": state == ATTENTION_RESOLVED,
        "actor_id": actor.strip(),
        "reason": reason.strip(),
    }


def transition_attention(
    state: str,
    action: str,
    *,
    actor_id: str | None = None,
    reason: str | None = None,
) -> dict[str, Any]:
    """推进注意力。``read`` / ``acknowledge`` 不能把事项标成已解决。"""
    if state not in ATTENTION_STATES:
        raise ValueError("attention_state_invalid")
    if action not in ATTENTION_ACTIONS:
        raise ValueError("attention_action_invalid")
    actor = actor_id.strip() if isinstance(actor_id, str) else ""
    why = reason.strip() if isinstance(reason, str) else ""
    if action == "resolve" and (not actor or not why):
        missing = [name for name, value in (("actor_id", actor), ("reason", why)) if not value]
        current = attention_view(
            {"schema": ATTENTION_SCHEMA, "state": state, "actor_id": actor, "reason": why}
        )
        return {
            "schema": ATTENTION_SCHEMA,
            "status": "HOLD",
            "state": current["state"],
            "resolved": current["resolved"],
            "read_equals_resolved": False,
            "acknowledged_equals_resolved": False,
            "missing": missing,
            "marketplace_writes": False,
            "message_delivered": False,
            "notification": notification_visibility(failure_visible=True),
        }
    if action == "read":
        new_state = state if state in {ATTENTION_ACKNOWLEDGED, ATTENTION_RESOLVED} else ATTENTION_READ
    elif action == "acknowledge":
        new_state = ATTENTION_RESOLVED if state == ATTENTION_RESOLVED else ATTENTION_ACKNOWLEDGED
    else:
        new_state = ATTENTION_RESOLVED
    return {
        "schema": ATTENTION_SCHEMA,
        "status": new_state,
        "state": new_state,
        "resolved": new_state == ATTENTION_RESOLVED,
        "read_equals_resolved": False,
        "acknowledged_equals_resolved": False,
        "missing": [],
        "actor_id": actor if new_state == ATTENTION_RESOLVED else "",
        "reason": why if new_state == ATTENTION_RESOLVED else "",
        "marketplace_writes": False,
        "message_delivered": False,
        "notification": notification_visibility(
            failure_visible=new_state != ATTENTION_RESOLVED
        ),
    }


def classify_listing_identities(frozen: Any) -> dict[str, Any]:
    """冻结草稿里的标识按种类分开。同文案不合并种类。"""
    body = frozen if isinstance(frozen, dict) else {}
    prep = body.get("listing_prep") if isinstance(body.get("listing_prep"), dict) else {}
    candidate_box = prep.get("candidate") if isinstance(prep.get("candidate"), dict) else {}
    candidate = _text(candidate_box.get("candidate_sku") or body.get("candidate_sku"))
    sku_id = _text(candidate_box.get("sku_id") or body.get("sku_id"))
    offer = _text(prep.get("offer_id") or body.get("offer_id"))
    unclassified = _text(body.get("sku")) if "sku" in body else ""
    observation = prep.get("platform_observation")
    platform = ""
    observed = False
    if isinstance(observation, dict):
        version = source_version_record(
            observation.get("source_ref") or observation.get("source_id"),
            observation.get("content_sha256") or observation.get("source_sha256"),
            observation.get("observed_at"),
            source_id=_text(observation.get("source_id")),
        )
        if version["status"] == "VERSIONED":
            platform = _text(observation.get("platform_sku"))
            observed = bool(platform)
    return {
        "sku_id": sku_id,
        "candidate_sku": candidate,
        "offer_id": offer,
        "unclassified_sku": unclassified,
        "platform_sku": platform if observed else "",
        "platform_sku_observed": observed,
        "candidate_is_platform_sku": False,
        "same_text_merges_kinds": False,
        "offer_merge": offer_copied_from_candidate(body) or offer_copied_from_candidate(prep),
        "kinds": {
            "candidate_sku": IDENTITY_CANDIDATE_SKU,
            "offer_id": IDENTITY_OFFER_ID,
            "platform_sku": IDENTITY_PLATFORM_SKU,
            "sku": IDENTITY_UNCLASSIFIED_SKU,
        },
        "kinds_collapsed": False,
    }


def listing_release_contract(
    frozen: Any,
    *,
    publisher_configured: bool,
    status: str = "",
) -> dict[str, Any]:
    """发布行的合同投影。本地刷新不是平台读成功，批准也不是允许写入。"""
    identities = classify_listing_identities(frozen)
    prep = frozen.get("listing_prep") if isinstance(frozen, dict) else None
    auth = prep.get("authorization") if isinstance(prep, dict) else None
    authorized = isinstance(auth, dict) and auth.get("authorized") is True
    flags = capability(
        configured=publisher_configured,
        authorized=authorized,
        read_success=False,
        write_allowed=False,
        message_delivered=False,
    )
    return {
        "version": CONTRACT_VERSION,
        "ledger": "listing_release",
        "automatic_resend": False,
        "unknown_actions": {
            "collection_explicit_retry_allowed": collection_explicit_retry_allowed(
                "UNKNOWN"
            ),
            "listing_new_key_resend_allowed": listing_new_key_resend_allowed(
                "UNKNOWN", new_idempotency_key=True
            ),
        },
        "identities": identities,
        "capability": flags,
        "gate_errors": gate_error_codes(flags),
        "notification": notification_visibility(
            failure_visible=status in {"UNKNOWN", "REJECTED"}
        ),
    }


def catalogue() -> dict[str, Any]:
    """供前端与调用方读取的唯一词表。值的权威在后端。"""
    return {
        "version": CONTRACT_VERSION,
        "calculation_status": ["HOLD", "CALCULATED"],
        "prep_status": ["HOLD", "READY"],
        "listing_status": [
            "FROZEN",
            "APPROVED",
            "SUBMITTING",
            "CONFIRMED",
            "SIMULATED",
            "UNKNOWN",
            "REJECTED",
        ],
        "identity_kinds": [
            IDENTITY_CANDIDATE_SKU,
            IDENTITY_OFFER_ID,
            IDENTITY_PLATFORM_SKU,
            IDENTITY_UNCLASSIFIED_SKU,
        ],
        "attention_states": [
            ATTENTION_UNREAD,
            ATTENTION_READ,
            ATTENTION_ACKNOWLEDGED,
            ATTENTION_RESOLVED,
        ],
        "capability_gates": [
            "configured",
            "authorized",
            "read_success",
            "write_allowed",
            "message_delivered",
        ],
        "automatic_resend_blocked": sorted(AUTOMATIC_RESEND_BLOCKED),
        "gate_error_codes": list(GATE_ERROR_CODES),
        "shared_vocabulary": {
            "surfaces": ["commerce_calculation", "listing_popup"],
            "preparation_pack": ["HOLD", "READY"],
            "calculation": ["HOLD", "CALCULATED"],
            "wizard_steps": ["freeze", "approve", "submit", "refresh"],
            "blocking_reasons": [
                *GATE_ERROR_CODES,
                OFFER_MERGE_FORBIDDEN,
                OFFERS_NOT_SYNTHESIZED,
                "listing_prep_hold",
                "listing_release_unknown_requires_refresh",
            ],
            "source_version": ["source_ref", "source_sha256", "observed_at"],
            "identity_columns": ["candidate_sku", "platform_sku"],
            "identity_columns_merged": False,
            "attention": [
                ATTENTION_UNREAD,
                ATTENTION_READ,
                ATTENTION_ACKNOWLEDGED,
                ATTENTION_RESOLVED,
            ],
            "read_equals_resolved": False,
            "acknowledged_equals_resolved": False,
            "pre_listing_value": "frozen_draft",
            "platform_accepted": "CONFIRMED",
            "synthesized_offers_are_platform_accepted": False,
            "terminal": ["CONFIRMED", "REJECTED", "SIMULATED"],
            "not_terminal": ["FROZEN", "APPROVED", "SUBMITTING", "UNKNOWN"],
        },
        "unknown_actions": {
            "collection_explicit_retry": {
                "status": "UNKNOWN",
                "user_initiated": True,
                "new_job": True,
                "new_idempotency_key": True,
                "allowed": True,
            },
            "listing_automatic_resend": {
                "status": "UNKNOWN",
                "new_idempotency_key": True,
                "allowed": False,
            },
        },
        "legacy_publisher_fallback": {
            "location": "backend/app/commerce/ozon_publisher.py",
            "behavior": "offer_id or sku when offer_id is absent",
            "drafts_that_set_offer_id_from_sku_code": "rejected_at_freeze",
        },
        "listing_client": {
            "sole_client": "frontend/src/api/client.ts",
            "module_to_merge_then_deprecate": "frontend/src/api/listing.ts",
            "forbidden_merge": {
                "function": "draftFromSku",
                "assignment": "offer_id = sku.sku_code",
                "code": OFFER_MERGE_FORBIDDEN,
            },
        },
        "protections": [
            {
                "id": "failed_read_keeps_snapshot",
                "code": READ_FAILED_SNAPSHOT_KEPT,
                "touches": "snapshot",
            },
            {
                "id": "pagination_failure_keeps_evidence",
                "code": PAGINATION_FAILED_EVIDENCE_KEPT,
                "touches": "evidence",
            },
        ],
        "notification": {
            "not_delivered_owner": "KF-2",
            "adapter_implemented": False,
            "rule": FAILURE_VISIBLE_NE_NOTIFICATION,
        },
        "ledger": "listing_release",
        "write_adapters": ["generic_gateway", "ozon_direct"],
        "purchase_order": "out_of_scope",
    }


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _observed_at(value: datetime | str | None) -> str:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return ""
        return value.astimezone(timezone.utc).isoformat()
    if not isinstance(value, str) or not value.strip():
        return ""
    try:
        parsed = datetime.fromisoformat(value.strip())
    except ValueError:
        return ""
    if parsed.tzinfo is None:
        return ""
    return parsed.astimezone(timezone.utc).isoformat()
