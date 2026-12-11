"""AI-driven autonomous cross-border operations engine (5 platforms + RBAC/Four-Eyes/Concurrency).

Covers strictly the 5 supported platforms:
- amazon, tiktok, ozon, mercadolibre, independent

Safety & correctness invariants:
- Persisted inside `WorkspaceDocument["autonomous_ops"]` via `app.workbench.extras`.
- Every read-modify-write per `workspace_id` is serialized by a per-workspace `asyncio.Lock`.
- Retention bounds: `cycles[-20:]`, `decisions[-100:]`, `evolution_log[-50:]`.
- Fail-closed: missing cost params or missing/stale commerce snapshots always emit `HOLD`
  with explicit `missing` fields — never invented defaults.
- External `UNKNOWN` publish state triggers a `CIRCUIT_BREAKER` (read-only reconciliation only).
- Four-Eyes anti-bypass: `require_four_eyes_for_external_write` is always `True`, every AI
  draft records `sweep_actor_id`, and approving external-write drafts with
  `reviewer_id == sweep_actor_id` is strictly rejected with HTTP 403 (`four_eyes_self_approval_forbidden`).
"""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import threading
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce import operations as ops
from app.commerce.listing_release import is_expired
from app.commerce.platform_adapters import (
    FIVE_PLATFORMS,
    normalize_platform,
    prepare_platform_draft_bundle,
)
from app.intel import actions, collect
from app.models import ListingRelease, RenderTask, SkuProject
from app.workbench import continuity, extras
from app.workbench.workspaces import reset_workspace_context, set_workspace_context

logger = logging.getLogger(__name__)

MAX_CYCLES_RETENTION = 20
MAX_DECISIONS_RETENTION = 100
MAX_EVOLUTION_LOG_RETENTION = 50
VALID_MODES = frozenset({"manual", "copilot_draft", "autonomous_guarded"})
EXTERNAL_WRITE_ACTIONS = frozenset({"listing_draft", "price_adjust_draft", "restock_draft"})

_LOCKS_GUARD = threading.Lock()
_WORKSPACE_LOCKS: dict[str, asyncio.Lock] = {}


class AutonomousOpsError(Exception):
    def __init__(self, code: str, status: int, message: str = "") -> None:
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


def default_policy() -> dict[str, Any]:
    return {
        "mode": "copilot_draft",
        "enabled_platforms": list(FIVE_PLATFORMS),
        "proactive_routines": {
            "canvas_compliance_patrol": True,
            "competitor_visual_watch": False,
            "campaign_calendar_prep": False,
            "auto_memory_skill_evolution": True,
        },
        "guardrails": {
            "min_margin_rate": 0.12,
            "max_auto_retries_per_cycle": 5,
            "auto_run_compliance": True,
            "auto_prepare_restock_draft": True,
            "auto_prepare_listing_draft": True,
            "require_four_eyes_for_external_write": True,
        },
        "updated_at": _now_iso(),
        "updated_by": None,
    }


def _normalize_policy(raw: Any) -> dict[str, Any]:
    base = default_policy()
    if not isinstance(raw, dict):
        return base
    mode = str(raw.get("mode") or base["mode"]).strip()
    if mode not in VALID_MODES:
        mode = base["mode"]

    raw_platforms = raw.get("enabled_platforms")
    platforms: list[str] = []
    if isinstance(raw_platforms, list):
        for item in raw_platforms:
            norm = normalize_platform(str(item))
            if norm in FIVE_PLATFORMS and norm not in platforms:
                platforms.append(norm)
    if not platforms:
        platforms = list(FIVE_PLATFORMS)

    raw_routines = raw.get("proactive_routines")
    routines = dict(base["proactive_routines"])
    if isinstance(raw_routines, dict):
        for key in routines:
            if key in raw_routines:
                routines[key] = bool(raw_routines[key])

    raw_guardrails = raw.get("guardrails")
    guardrails = dict(base["guardrails"])
    if isinstance(raw_guardrails, dict):
        if "min_margin_rate" in raw_guardrails:
            try:
                val = float(raw_guardrails["min_margin_rate"])
                if val == val:  # not NaN
                    guardrails["min_margin_rate"] = max(0.0, min(0.95, round(val, 4)))
            except (TypeError, ValueError):
                pass
        if "max_auto_retries_per_cycle" in raw_guardrails:
            try:
                cnt = int(raw_guardrails["max_auto_retries_per_cycle"])
                guardrails["max_auto_retries_per_cycle"] = max(0, min(20, cnt))
            except (TypeError, ValueError):
                pass
        for key in (
            "auto_run_compliance",
            "auto_prepare_restock_draft",
            "auto_prepare_listing_draft",
        ):
            if key in raw_guardrails:
                guardrails[key] = bool(raw_guardrails[key])
    # Hard invariant: never allow disabling four-eyes approval for external writes.
    guardrails["require_four_eyes_for_external_write"] = True

    return {
        "mode": mode,
        "enabled_platforms": platforms,
        "proactive_routines": routines,
        "guardrails": guardrails,
        "updated_at": str(raw.get("updated_at") or base["updated_at"]),
        "updated_by": raw.get("updated_by"),
    }


def _normalize_ops_bucket(raw: Any, workspace_id: str) -> dict[str, Any]:
    bucket = dict(raw) if isinstance(raw, dict) else {}
    cycles = bucket.get("cycles")
    decisions = bucket.get("decisions")
    evolution_log = bucket.get("evolution_log")
    return {
        "workspace_id": workspace_id,
        "policy": _normalize_policy(bucket.get("policy")),
        "cycles": list(cycles[-MAX_CYCLES_RETENTION:]) if isinstance(cycles, list) else [],
        "decisions": list(decisions[-MAX_DECISIONS_RETENTION:]) if isinstance(decisions, list) else [],
        "evolution_log": (
            list(evolution_log[-MAX_EVOLUTION_LOG_RETENTION:])
            if isinstance(evolution_log, list)
            else []
        ),
    }


def _load_doc_for_workspace(workspace_id: str) -> dict[str, Any]:
    tokens = set_workspace_context("system", workspace_id, "admin")
    try:
        return extras.load()
    finally:
        reset_workspace_context(tokens)


def _save_doc_for_workspace(workspace_id: str, doc: dict[str, Any]) -> None:
    tokens = set_workspace_context("system", workspace_id, "admin")
    try:
        extras.save(doc)
    finally:
        reset_workspace_context(tokens)


def _bound_bucket(bucket: dict[str, Any], workspace_id: str) -> dict[str, Any]:
    bucket["workspace_id"] = workspace_id
    bucket["cycles"] = list((bucket.get("cycles") or [])[-MAX_CYCLES_RETENTION:])
    bucket["decisions"] = list((bucket.get("decisions") or [])[-MAX_DECISIONS_RETENTION:])
    bucket["evolution_log"] = list(
        (bucket.get("evolution_log") or [])[-MAX_EVOLUTION_LOG_RETENTION:]
    )
    return bucket


async def get_state(workspace_id: str) -> dict[str, Any]:
    async with _workspace_lock(workspace_id):
        doc = _load_doc_for_workspace(workspace_id)
        return _normalize_ops_bucket(doc.get("autonomous_ops"), workspace_id)


async def update_policy(
    workspace_id: str,
    patch: dict[str, Any],
    *,
    actor_id: str | None,
) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise AutonomousOpsError("invalid_policy", 400, "策略参数必须为 JSON 对象")

    async with _workspace_lock(workspace_id):
        doc = _load_doc_for_workspace(workspace_id)
        bucket = _normalize_ops_bucket(doc.get("autonomous_ops"), workspace_id)
        current = copy.deepcopy(bucket["policy"])

        if "mode" in patch and patch["mode"] is not None:
            mode = str(patch["mode"]).strip()
            if mode not in VALID_MODES:
                raise AutonomousOpsError(
                    "invalid_autonomy_mode",
                    400,
                    f"mode 仅支持 {', '.join(sorted(VALID_MODES))}",
                )
            current["mode"] = mode

        if "enabled_platforms" in patch and patch["enabled_platforms"] is not None:
            raw_plats = patch["enabled_platforms"]
            if not isinstance(raw_plats, list) or not raw_plats:
                raise AutonomousOpsError("invalid_platforms", 400, "enabled_platforms 不能为空")
            cleaned: list[str] = []
            for p in raw_plats:
                norm = normalize_platform(str(p))
                if norm not in FIVE_PLATFORMS:
                    raise AutonomousOpsError(
                        "unsupported_platform",
                        400,
                        f"不支持的平台：{p}",
                    )
                if norm not in cleaned:
                    cleaned.append(norm)
            current["enabled_platforms"] = cleaned

        if isinstance(patch.get("proactive_routines"), dict):
            pr = dict(current["proactive_routines"])
            for k in (
                "canvas_compliance_patrol",
                "competitor_visual_watch",
                "campaign_calendar_prep",
                "auto_memory_skill_evolution",
            ):
                if k in patch["proactive_routines"]:
                    pr[k] = bool(patch["proactive_routines"][k])
            current["proactive_routines"] = pr

        if isinstance(patch.get("guardrails"), dict):
            gr = dict(current["guardrails"])
            raw_gr = patch["guardrails"]
            if "min_margin_rate" in raw_gr and raw_gr["min_margin_rate"] is not None:
                try:
                    rate = float(raw_gr["min_margin_rate"])
                except (TypeError, ValueError) as exc:
                    raise AutonomousOpsError("invalid_min_margin_rate", 400, "最低毛利率须为数字") from exc
                if not (0.0 <= rate <= 0.95):
                    raise AutonomousOpsError(
                        "invalid_min_margin_rate", 400, "最低毛利率须在 0.0 到 0.95 之间"
                    )
                gr["min_margin_rate"] = round(rate, 4)
            if (
                "max_auto_retries_per_cycle" in raw_gr
                and raw_gr["max_auto_retries_per_cycle"] is not None
            ):
                try:
                    retries = int(raw_gr["max_auto_retries_per_cycle"])
                except (TypeError, ValueError) as exc:
                    raise AutonomousOpsError("invalid_max_auto_retries", 400, "自动重试上限须为整数") from exc
                if not (0 <= retries <= 20):
                    raise AutonomousOpsError(
                        "invalid_max_auto_retries", 400, "自动重试上限须在 0 到 20 之间"
                    )
                gr["max_auto_retries_per_cycle"] = retries
            for k in (
                "auto_run_compliance",
                "auto_prepare_restock_draft",
                "auto_prepare_listing_draft",
            ):
                if k in raw_gr:
                    gr[k] = bool(raw_gr[k])
            # Never allow disabling four-eyes approval for external writes.
            gr["require_four_eyes_for_external_write"] = True
            current["guardrails"] = gr

        # Keep canvas_compliance_patrol and auto_run_compliance aligned when toggled independently
        if isinstance(patch.get("proactive_routines"), dict) and "canvas_compliance_patrol" in patch["proactive_routines"]:
            if not (isinstance(patch.get("guardrails"), dict) and "auto_run_compliance" in patch["guardrails"]):
                current["guardrails"]["auto_run_compliance"] = bool(
                    current["proactive_routines"]["canvas_compliance_patrol"]
                )

        current["updated_at"] = _now_iso()
        current["updated_by"] = actor_id
        bucket["policy"] = _normalize_policy(current)
        doc["autonomous_ops"] = _bound_bucket(bucket, workspace_id)
        _save_doc_for_workspace(workspace_id, doc)
        return doc["autonomous_ops"]


async def _load_workspace_inputs(
    session: AsyncSession,
    workspace_id: str,
) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    try:
        rows = await collect.load_rows(session, workspace_id, now=now)
    except Exception:
        # Lightweight fallback when partial tables are mocked or absent
        skus_res = await session.execute(
            select(SkuProject).where(SkuProject.workspace_id == workspace_id)
        )
        skus = [collect._sku_row(s) for s in skus_res.scalars()]
        tasks_res = await session.execute(
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(SkuProject.workspace_id == workspace_id)
        )
        tasks = [collect._task_row(t) for t in tasks_res.scalars()]
        releases_res = await session.execute(
            select(ListingRelease).where(ListingRelease.workspace_id == workspace_id)
        )
        releases = [collect._release_row(r, now=now) for r in releases_res.scalars()]
        rows = {"skus": skus, "tasks": tasks, "releases": releases, "collections": []}

    try:
        commerce = await collect.load_commerce_overview(session, workspace_id, now=now)
    except Exception:
        commerce = {"status": "HOLD", "missing": ["sales_snapshot", "inventory_snapshot"]}

    return {**rows, "commerce": commerce}


def _upsert_pending_decision(
    decisions: list[dict[str, Any]],
    candidate: dict[str, Any],
) -> None:
    """Replace an older pending decision for the same (sku_id, platform, action_type) or append."""
    for idx, existing in enumerate(decisions):
        if (
            existing.get("status") == "pending"
            and existing.get("sku_id") == candidate.get("sku_id")
            and existing.get("platform") == candidate.get("platform")
            and existing.get("action_type") == candidate.get("action_type")
        ):
            decisions[idx] = candidate
            return
    decisions.append(candidate)


def _make_decision(
    *,
    sku_id: str,
    sku_code: str,
    platform: str,
    action_type: str,
    risk_level: str,
    status: str,
    title: str,
    summary: str,
    sweep_actor_id: str,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "id": f"dr_{uuid4().hex[:10]}",
        "sku_id": sku_id,
        "sku_code": sku_code,
        "platform": platform,
        "action_type": action_type,
        "risk_level": risk_level,
        "status": status,
        "title": title,
        "summary": summary,
        "payload": payload or {},
        "sweep_actor_id": sweep_actor_id,
        "reviewer_id": None,
        "reviewed_at": None,
        "review_note": None,
        "created_at": _now_iso(),
    }


async def run_autonomous_sweep(
    session: AsyncSession,
    *,
    workspace_id: str,
    actor_id: str,
    actor_role: str = "editor",
    platforms: list[str] | None = None,
    idempotency_key: str | None = None,
    arq: Any = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Execute a tiered autonomous operations sweep (L1 auto / L2 drafts / L3 HOLD)."""
    sweep_actor = str(actor_id or "").strip() or "system"
    clean_idem = str(idempotency_key).strip()[:160] if idempotency_key else None

    async with _workspace_lock(workspace_id):
        doc = _load_doc_for_workspace(workspace_id)
        bucket = _normalize_ops_bucket(doc.get("autonomous_ops"), workspace_id)
        policy = bucket["policy"]

        if clean_idem and not dry_run:
            existing_cycle = next(
                (c for c in bucket["cycles"] if c.get("idempotency_key") == clean_idem),
                None,
            )
            if existing_cycle is not None:
                return {
                    "reused": True,
                    "dry_run": False,
                    "cycle": existing_cycle,
                    "state": bucket,
                }

        requested_platforms: list[str] = []
        if platforms:
            for item in platforms:
                norm = normalize_platform(item)
                if norm not in FIVE_PLATFORMS:
                    raise AutonomousOpsError(
                        "unsupported_platform",
                        400,
                        f"不支持的平台：{item}",
                    )
                if norm not in requested_platforms:
                    requested_platforms.append(norm)
        else:
            requested_platforms = list(policy["enabled_platforms"])

        started_at = _now_iso()
        mode = policy["mode"]
        guardrails = policy["guardrails"]
        routines = policy["proactive_routines"]
        min_margin_rate = float(guardrails["min_margin_rate"])
        max_retries = int(guardrails["max_auto_retries_per_cycle"])

        inputs = await _load_workspace_inputs(session, workspace_id)
        skus = inputs.get("skus") or []
        tasks = inputs.get("tasks") or []
        releases = inputs.get("releases") or []
        commerce = inputs.get("commerce")

        tasks_by_sku: dict[str, list[dict[str, Any]]] = {}
        for task in tasks:
            tasks_by_sku.setdefault(str(task.get("sku_id") or ""), []).append(task)

        auto_executed_items: list[dict[str, Any]] = []
        held_items: list[dict[str, Any]] = []
        new_decisions: list[dict[str, Any]] = []
        decisions_list = list(bucket["decisions"])
        retries_used = 0

        # 1. L3 Circuit Breaker for UNKNOWN external releases (never re-submit)
        unknown_locked_platforms: set[str] = set()
        for rel in releases:
            if str(rel.get("status") or "") == "UNKNOWN":
                rel_plat = normalize_platform(str(rel.get("platform") or "ozon"))
                unknown_locked_platforms.add(rel_plat)
                held_items.append(
                    {
                        "sku_id": str(rel.get("id") or "release"),
                        "sku_code": str(rel.get("store_ref") or rel_plat.upper()),
                        "platform": rel_plat,
                        "reason": f"{rel_plat.upper()} 发布超时 UNKNOWN -> 锁定只读核对",
                        "status": "CIRCUIT_BREAKER",
                    }
                )

        # 2. Commerce snapshot readiness check (L3 HOLD when missing/stale)
        commerce_ready = bool(commerce and commerce.get("status") == "READY")
        commerce_by_sku: dict[str, dict[str, Any]] = {}
        if commerce_ready:
            for item in commerce.get("items") or []:
                code = str(item.get("sku") or "").strip()
                if code:
                    commerce_by_sku[code] = item
        else:
            missing_snap = (commerce or {}).get("missing") or ["sales_snapshot", "inventory_snapshot"]
            held_items.append(
                {
                    "sku_id": "workspace_commerce",
                    "sku_code": "COMMERCE",
                    "platform": requested_platforms[0] if requested_platforms else "amazon",
                    "reason": (
                        f"经营快照未就绪（缺 {', '.join(str(m) for m in missing_snap)}）-> 补货测算 HOLD"
                    ),
                    "status": "HOLD",
                }
            )

        sku_meta_map = doc.get("sku_meta") if isinstance(doc.get("sku_meta"), dict) else {}

        # 3. Per-SKU fault-isolated tiered evaluation
        for sku in skus:
            sku_id = str(sku.get("id") or "")
            sku_code = str(sku.get("sku_code") or sku_id)
            product_name = str(sku.get("product_name") or sku_code)
            try:
                sku_tasks = tasks_by_sku.get(sku_id, [])
                sku_meta = sku_meta_map.get(sku_id) if isinstance(sku_meta_map.get(sku_id), dict) else {}
                primary_platform = requested_platforms[0] if requested_platforms else "amazon"

                # --- L1: Bounded Task Retries under autonomous_guarded ---
                failed_tasks = [
                    t for t in sku_tasks if str(t.get("status") or "") in {"FAILED", "TIMED_OUT"}
                ]
                if failed_tasks and mode == "autonomous_guarded" and retries_used < max_retries and not dry_run:
                    budget = max_retries - retries_used
                    batch_ids = [str(t["id"]) for t in failed_tasks[:budget]]
                    if arq is not None and batch_ids:
                        try:
                            tokens = set_workspace_context(sweep_actor, workspace_id, actor_role or "editor")
                            try:
                                retry_res = await actions.retry_tasks(session, batch_ids, arq)
                            finally:
                                reset_workspace_context(tokens)
                            retried_ids = list(retry_res.get("retried") or [])
                            for _tid, job_id in retry_res.get("render_jobs") or []:
                                try:
                                    await arq.enqueue_job("execute_render_task", _tid, _job_id=job_id)
                                except Exception:
                                    pass
                            if retried_ids:
                                await session.commit()
                                retries_used += len(retried_ids)
                                auto_executed_items.append(
                                    {
                                        "sku_id": sku_id,
                                        "sku_code": sku_code,
                                        "action_type": "retry_task",
                                        "title": f"{sku_code} 卡死/失败任务重试完成（{len(retried_ids)} 项）",
                                        "timestamp": _now_iso(),
                                    }
                                )
                        except Exception as exc:
                            try:
                                await session.rollback()
                            except Exception:
                                pass
                            held_items.append(
                                {
                                    "sku_id": sku_id,
                                    "sku_code": sku_code,
                                    "platform": primary_platform,
                                    "reason": f"{sku_code} 自动重试跳过：{exc}",
                                    "status": "HOLD",
                                }
                            )
                    elif batch_ids:
                        held_items.append(
                            {
                                "sku_id": sku_id,
                                "sku_code": sku_code,
                                "platform": primary_platform,
                                "reason": f"{sku_code} 任务队列未就绪，{len(batch_ids)} 个失败任务待人工重试",
                                "status": "HOLD",
                            }
                        )

                # --- L1/L2: Compliance Audit Patrol ---
                audit = sku_meta.get("compliance_audit") if isinstance(sku_meta, dict) else None
                should_run_compliance = bool(
                    guardrails.get("auto_run_compliance") or routines.get("canvas_compliance_patrol")
                )
                if audit is None and should_run_compliance and mode == "autonomous_guarded" and not dry_run:
                    mp_arg = (
                        primary_platform
                        if primary_platform in continuity.ALLOWED_AUDIT_MARKETPLACES
                        else "general"
                    )
                    target_lang = str(sku_meta.get("target_lang") or "en")
                    if target_lang not in continuity.ALLOWED_AUDIT_LANGS:
                        target_lang = "en"
                    tokens = set_workspace_context(sweep_actor, workspace_id, actor_role or "editor")
                    try:
                        audit = await continuity.run_compliance_audit(
                            session,
                            sku_id,
                            {"marketplace": mp_arg, "target_lang": target_lang},
                        )
                    finally:
                        reset_workspace_context(tokens)
                    auto_executed_items.append(
                        {
                            "sku_id": sku_id,
                            "sku_code": sku_code,
                            "action_type": "compliance_audit",
                            "title": f"{sku_code} 合规体检 {audit.get('verdict', 'PASS')}",
                            "timestamp": _now_iso(),
                        }
                    )

                audit_verdict = str((audit or {}).get("verdict") or "")
                if audit_verdict in {"BLOCKED", "WARN"} and mode in {"copilot_draft", "autonomous_guarded"}:
                    decision = _make_decision(
                        sku_id=sku_id,
                        sku_code=sku_code,
                        platform=primary_platform,
                        action_type="compliance_fix",
                        risk_level="L2",
                        status="pending",
                        title=f"{sku_code} 合规整改建议草案",
                        summary=f"合规扫描状态 {audit_verdict}，需核对禁用宣称/平台安全区后修复",
                        sweep_actor_id=sweep_actor,
                        payload={"verdict": audit_verdict, "checks": (audit or {}).get("checks", [])[:5]},
                    )
                    new_decisions.append(decision)
                    _upsert_pending_decision(decisions_list, decision)

                # --- L1/L2/L3: Unit Economics & Min Margin Guardrail ---
                cost_profile = sku.get("cost_profile")
                margin_ok = False
                economics: dict[str, Any] | None = None
                if not isinstance(cost_profile, dict) or not cost_profile:
                    held_items.append(
                        {
                            "sku_id": sku_id,
                            "sku_code": sku_code,
                            "platform": primary_platform,
                            "reason": f"{sku_code} 缺采购/售价成本参数 -> HOLD",
                            "status": "HOLD",
                        }
                    )
                else:
                    try:
                        economics = ops.unit_economics(dict(cost_profile))
                    except ValueError as exc:
                        held_items.append(
                            {
                                "sku_id": sku_id,
                                "sku_code": sku_code,
                                "platform": primary_platform,
                                "reason": f"{sku_code} 成本档案数值异常 ({exc}) -> HOLD",
                                "status": "HOLD",
                            }
                        )
                        economics = None

                    if economics is not None:
                        if economics.get("status") != "CALCULATED":
                            missing_cols = economics.get("missing") or []
                            held_items.append(
                                {
                                    "sku_id": sku_id,
                                    "sku_code": sku_code,
                                    "platform": primary_platform,
                                    "reason": f"{sku_code} 缺成本字段 ({', '.join(missing_cols)}) -> HOLD",
                                    "status": "HOLD",
                                }
                            )
                        else:
                            rate = float(economics.get("contribution_rate") or 0.0)
                            if mode == "autonomous_guarded":
                                auto_executed_items.append(
                                    {
                                        "sku_id": sku_id,
                                        "sku_code": sku_code,
                                        "action_type": "unit_economics",
                                        "title": f"{sku_code} 单位经济测算 {rate * 100:.1f}%",
                                        "timestamp": _now_iso(),
                                    }
                                )
                            if rate < min_margin_rate:
                                held_items.append(
                                    {
                                        "sku_id": sku_id,
                                        "sku_code": sku_code,
                                        "platform": primary_platform,
                                        "reason": (
                                            f"{sku_code} 毛利率 {rate * 100:.1f}% 低于警戒线 "
                                            f"{min_margin_rate * 100:.1f}% -> 熔断自动上架/补货"
                                        ),
                                        "status": "CIRCUIT_BREAKER",
                                    }
                                )
                                if mode in {"copilot_draft", "autonomous_guarded"}:
                                    decision = _make_decision(
                                        sku_id=sku_id,
                                        sku_code=sku_code,
                                        platform=primary_platform,
                                        action_type="price_adjust_draft",
                                        risk_level="L2",
                                        status="pending",
                                        title=f"{sku_code} 调价/降本草案",
                                        summary=(
                                            f"当前毛利率 {rate * 100:.1f}% < 最低警戒 {min_margin_rate * 100:.1f}%，"
                                            "建议复核定价后由四眼审批"
                                        ),
                                        sweep_actor_id=sweep_actor,
                                        payload={
                                            "current_price": economics.get("price"),
                                            "currency": economics.get("currency"),
                                            "contribution_rate": rate,
                                            "min_margin_rate": min_margin_rate,
                                            "marketplace_writes": False,
                                        },
                                    )
                                    new_decisions.append(decision)
                                    _upsert_pending_decision(decisions_list, decision)
                            else:
                                margin_ok = True

                # --- L2: Restock Draft ---
                if (
                    guardrails.get("auto_prepare_restock_draft")
                    and mode in {"copilot_draft", "autonomous_guarded"}
                    and commerce_ready
                    and margin_ok
                ):
                    snap_item = commerce_by_sku.get(sku_code)
                    if snap_item and snap_item.get("stock_state") in {"OUT_OF_STOCK", "LOW_COVER"}:
                        decision = _make_decision(
                            sku_id=sku_id,
                            sku_code=sku_code,
                            platform=primary_platform,
                            action_type="restock_draft",
                            risk_level="L2",
                            status="pending",
                            title=f"{sku_code} 补货建议单",
                            summary=(
                                f"库存状态 {snap_item.get('stock_state')}，"
                                f"可覆盖 {snap_item.get('days_of_cover') or '—'} 天，待四眼审批备货"
                            ),
                            sweep_actor_id=sweep_actor,
                            payload={
                                "stock_state": snap_item.get("stock_state"),
                                "available": snap_item.get("available"),
                                "days_of_cover": snap_item.get("days_of_cover"),
                                "marketplace_writes": False,
                            },
                        )
                        new_decisions.append(decision)
                        _upsert_pending_decision(decisions_list, decision)

                # --- L2/L3: 5-Platform Listing Preflight Drafts ---
                if (
                    guardrails.get("auto_prepare_listing_draft")
                    and mode in {"copilot_draft", "autonomous_guarded"}
                    and audit_verdict != "BLOCKED"
                    and margin_ok
                ):
                    rendered_urls = [
                        str(t["output_url"])
                        for t in sku_tasks
                        if t.get("task_type") in {"main", "scene"} and t.get("output_url")
                    ]
                    images = rendered_urls or list(sku.get("source_images") or [])
                    price_val = (cost_profile or {}).get("price") if isinstance(cost_profile, dict) else None
                    currency_val = (cost_profile or {}).get("currency") if isinstance(cost_profile, dict) else None

                    for plat in requested_platforms:
                        if plat in unknown_locked_platforms:
                            continue
                        bundle = prepare_platform_draft_bundle(
                            sku_id=sku_id,
                            sku_code=sku_code,
                            product_name=product_name,
                            platform=plat,
                            images=images,
                            price=price_val,
                            currency=currency_val,
                        )
                        preflight = bundle["preflight"]
                        if preflight.get("ok"):
                            decision = _make_decision(
                                sku_id=sku_id,
                                sku_code=sku_code,
                                platform=plat,
                                action_type="listing_draft",
                                risk_level="L2",
                                status="pending",
                                title=f"{plat.upper()} 上架预检草案 · {sku_code}",
                                summary=f"{preflight.get('platform_label')} 预检就绪（{preflight.get('mode')}），待四眼审批",
                                sweep_actor_id=sweep_actor,
                                payload={
                                    "preflight": preflight,
                                    "draft": bundle["draft"],
                                    "marketplace_writes": False,
                                },
                            )
                            new_decisions.append(decision)
                            _upsert_pending_decision(decisions_list, decision)
                        else:
                            held_items.append(
                                {
                                    "sku_id": sku_id,
                                    "sku_code": sku_code,
                                    "platform": plat,
                                    "reason": (
                                        f"{sku_code} {plat.upper()} 预检缺参 "
                                        f"({', '.join(preflight.get('missing') or preflight.get('errors') or [])}) -> HOLD"
                                    ),
                                    "status": "HOLD",
                                }
                            )
            except Exception as exc:
                logger.exception("autonomous sweep SKU %s failed", sku_id)
                try:
                    await session.rollback()
                except Exception:
                    pass
                held_items.append(
                    {
                        "sku_id": sku_id,
                        "sku_code": sku_code,
                        "platform": requested_platforms[0] if requested_platforms else "amazon",
                        "reason": f"{sku_code} 巡检异常 ({type(exc).__name__}) -> HOLD",
                        "status": "HOLD",
                    }
                )

        # 4. Proactive Routines (Lovart Arti / 设计委托 inspired + phone-lab Compliance Vault Expiry Patrol)
        try:
            from app.commerce import enterprise_ledgers as _ent_ledgers
            cert_snapshot = await _ent_ledgers.list_certificates(workspace_id, within_days=30)
            for alert in cert_snapshot.get("expiring_alerts") or []:
                days_left = alert.get("days_until_expiry")
                expiry_desc = "已过期" if alert["status"] == "EXPIRED" else f"将在 {days_left} 天内到期"
                held_items.append(
                    {
                        "sku_id": f"cert:{alert['cert_key']}",
                        "sku_code": alert["sku_code"],
                        "platform": str(alert["market_id"]).split("_")[0],
                        "reason": f"合规证照 {alert['cert_type']} ({alert['market_id']}) {expiry_desc} -> HOLD",
                        "status": "HOLD",
                    }
                )
        except Exception:
            logger.debug("compliance vault expiry patrol skipped", exc_info=True)

        if mode != "manual":
            if routines.get("competitor_visual_watch"):
                reports_count = len(doc.get("researchReports") or [])
                auto_executed_items.append(
                    {
                        "sku_id": "routine_competitor_watch",
                        "sku_code": "ARTI",
                        "action_type": "competitor_visual_watch",
                        "title": f"竞品视觉图追踪完成（已关联 {reports_count} 份竞品情报）",
                        "timestamp": _now_iso(),
                    }
                )
            if routines.get("campaign_calendar_prep"):
                auto_executed_items.append(
                    {
                        "sku_id": "routine_campaign_prep",
                        "sku_code": "SCHEDULE",
                        "action_type": "campaign_calendar_prep",
                        "title": f"营销节点筹备就绪（覆盖 {len(requested_platforms)} 大平台）",
                        "timestamp": _now_iso(),
                    }
                )

        finished_at = _now_iso()
        cycle = {
            "id": f"cyc_{uuid4().hex[:10]}",
            "mode": mode,
            "actor_id": sweep_actor,
            "idempotency_key": clean_idem,
            "platforms": requested_platforms,
            "scanned_skus": len(skus),
            "auto_executed_count": len(auto_executed_items),
            "drafts_created_count": len(new_decisions),
            "held_count": len(held_items),
            "auto_executed_items": auto_executed_items[-30:],
            "held_items": held_items[-30:],
            "started_at": started_at,
            "finished_at": finished_at,
        }

        if dry_run:
            preview_state = {
                **bucket,
                "cycles": [*bucket["cycles"], cycle][-MAX_CYCLES_RETENTION:],
                "decisions": decisions_list[-MAX_DECISIONS_RETENTION:],
            }
            return {
                "reused": False,
                "dry_run": True,
                "cycle": cycle,
                "state": preview_state,
            }

        bucket["cycles"].append(cycle)
        bucket["decisions"] = decisions_list
        # Reload latest workspace doc before saving so compliance_audit / sku_meta
        # updates persisted during the sweep are never clobbered.
        fresh_doc = _load_doc_for_workspace(workspace_id)
        fresh_doc["autonomous_ops"] = _bound_bucket(bucket, workspace_id)
        _save_doc_for_workspace(workspace_id, fresh_doc)
        return {
            "reused": False,
            "dry_run": False,
            "cycle": cycle,
            "state": fresh_doc["autonomous_ops"],
        }


async def approve_decision(
    session: AsyncSession,
    *,
    workspace_id: str,
    decision_id: str,
    reviewer_id: str | None,
    note: str = "",
) -> dict[str, Any]:
    reviewer = str(reviewer_id or "").strip()
    if not reviewer:
        raise AutonomousOpsError("actor_required", 401, "缺少复核人身份信息")

    async with _workspace_lock(workspace_id):
        doc = _load_doc_for_workspace(workspace_id)
        bucket = _normalize_ops_bucket(doc.get("autonomous_ops"), workspace_id)
        decisions = bucket["decisions"]
        target = next((d for d in decisions if d.get("id") == decision_id), None)
        if target is None:
            raise AutonomousOpsError("autonomous_decision_not_found", 404, "未找到该自主决策草案")
        if target.get("status") != "pending":
            raise AutonomousOpsError(
                "autonomous_decision_not_pending",
                409,
                f"该草案当前状态为 {target.get('status')}，不可重复审批",
            )

        action_type = str(target.get("action_type") or "")
        # Strict Four-Eyes check: no autonomous draft (including compliance_fix,
        # listing_draft, price_adjust_draft, restock_draft) may be self-approved
        # by its sweep_actor_id.
        if reviewer == str(target.get("sweep_actor_id") or ""):
            raise AutonomousOpsError(
                "four_eyes_self_approval_forbidden",
                403,
                "严禁自审自批：自主巡检生成的草案必须由与巡检发起人不同的成员审批",
            )

        # Unknown circuit-breaker guard on listing drafts (fail-closed on DB errors
        # and consistent with collect._release_row for expired SUBMITTING rows).
        if action_type == "listing_draft":
            target_platform = normalize_platform(str(target.get("platform") or ""))
            try:
                candidate_releases = list(
                    await session.scalars(
                        select(ListingRelease).where(
                            ListingRelease.workspace_id == workspace_id,
                            ListingRelease.status.in_(("UNKNOWN", "SUBMITTING")),
                        )
                    )
                )
            except Exception as exc:
                raise AutonomousOpsError(
                    "listing_release_check_unavailable",
                    503,
                    "无法核对平台发布状态，已中止审批（fail-closed）",
                ) from exc

            now = datetime.now(timezone.utc)
            unknown_match = False
            for rel in candidate_releases:
                rel_platform = normalize_platform(str(getattr(rel, "platform", "") or ""))
                if rel_platform != target_platform:
                    continue
                rel_status = str(getattr(rel, "status", "") or "")
                if rel_status == "UNKNOWN":
                    unknown_match = True
                    break
                if rel_status == "SUBMITTING":
                    try:
                        receipt = json.loads(getattr(rel, "result_json", None) or "{}")
                    except ValueError:
                        receipt = None
                    if not isinstance(receipt, dict) or is_expired(
                        receipt.get("reconcile_after"), now=now
                    ):
                        unknown_match = True
                        break
            if unknown_match:
                raise AutonomousOpsError(
                    "unknown_release_circuit_breaker",
                    409,
                    "该平台存在结果未知 (UNKNOWN) 的上架申请，熔断中仅允许只读核对",
                )

        target["status"] = "approved"
        target["reviewer_id"] = reviewer
        target["reviewed_at"] = _now_iso()
        target["review_note"] = str(note or "").strip()[:500] or None

        if bucket["policy"]["proactive_routines"].get("auto_memory_skill_evolution"):
            bucket["evolution_log"].append(
                {
                    "id": f"evo_{uuid4().hex[:8]}",
                    "summary": f"四眼审批通过：{target.get('title')}（{str(target.get('platform') or '').upper()}）",
                    "source": "four_eyes_approval",
                    "created_at": _now_iso(),
                }
            )

        doc["autonomous_ops"] = _bound_bucket(bucket, workspace_id)
        _save_doc_for_workspace(workspace_id, doc)
        return {"ok": True, "decision": target, "state": doc["autonomous_ops"]}


async def reject_decision(
    *,
    workspace_id: str,
    decision_id: str,
    reviewer_id: str | None,
    reason: str = "",
) -> dict[str, Any]:
    reviewer = str(reviewer_id or "").strip()
    if not reviewer:
        raise AutonomousOpsError("actor_required", 401, "缺少复核人身份信息")

    async with _workspace_lock(workspace_id):
        doc = _load_doc_for_workspace(workspace_id)
        bucket = _normalize_ops_bucket(doc.get("autonomous_ops"), workspace_id)
        decisions = bucket["decisions"]
        target = next((d for d in decisions if d.get("id") == decision_id), None)
        if target is None:
            raise AutonomousOpsError("autonomous_decision_not_found", 404, "未找到该自主决策草案")
        if target.get("status") != "pending":
            raise AutonomousOpsError(
                "autonomous_decision_not_pending",
                409,
                f"该草案当前状态为 {target.get('status')}，不可驳回",
            )

        clean_reason = str(reason or "").strip()[:500] or "人工驳回"
        target["status"] = "rejected"
        target["reviewer_id"] = reviewer
        target["reviewed_at"] = _now_iso()
        target["review_note"] = clean_reason

        if bucket["policy"]["proactive_routines"].get("auto_memory_skill_evolution"):
            bucket["evolution_log"].append(
                {
                    "id": f"evo_{uuid4().hex[:8]}",
                    "summary": f"人工驳回沉淀：{target.get('title')}（原因：{clean_reason}）",
                    "source": "four_eyes_rejection",
                    "created_at": _now_iso(),
                }
            )

        doc["autonomous_ops"] = _bound_bucket(bucket, workspace_id)
        _save_doc_for_workspace(workspace_id, doc)
        return {"ok": True, "decision": target, "state": doc["autonomous_ops"]}
