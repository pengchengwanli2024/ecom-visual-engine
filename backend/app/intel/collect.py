"""Database adapter for the intelligence layer.

This is the only module here that touches SQLAlchemy: everything above it takes
plain dictionaries so the decision rules stay testable without a database.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

from fastapi.encoders import jsonable_encoder
from redis.exceptions import RedisError
from sqlalchemy import case, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.commerce.collection_pg import PgSnapshotStore
from app.commerce.collection_scope import CollectionScope
from app.commerce.collection_service import Snapshot, authorized_collection_stores, build_operating_overview
from app.commerce.listing_release import LISTING_OPERATION, OZON_FBS_OPERATION, OZON_PRICE_OPERATION, is_expired
from app.config import get_settings
from app.intel import actions, advisor, digest, effect
from app.intel.brief import render_markdown
from app.intel.signals import ACTIVE_STATUSES, aware, build_snapshot, build_trend
from app.models import (
    AuditEvent,
    CollectionJob,
    IntelCollectionRetry,
    IntelRenderRetryAttempt,
    IntelReport,
    ListingRelease,
    RenderTask,
    SkuProject,
    utc_now,
)
from app.workbench.workspaces import reset_workspace_context, set_workspace_context

logger = logging.getLogger(__name__)

TASK_LOOKBACK_DAYS = 14
EFFECT_LOOKBACK_DAYS = 30
MAX_TASKS = 5000
MAX_SKUS = 2000
MAX_RELEASES = 1000
MAX_COLLECTIONS = 1000
REPORT_STATUSES = {
    "FROZEN",
    "APPROVED",
    "SUBMITTING",
    "CONFIRMED",
    "SIMULATED",
    "UNKNOWN",
    "REJECTED",
}
COLLECTION_REPORT_STATUSES = {"QUEUED", "RUNNING", "FAILED", "UNKNOWN"}


def _task_row(task: RenderTask) -> dict[str, Any]:
    return {
        "id": task.id,
        "sku_id": task.sku_id,
        "task_type": task.task_type,
        "status": task.status,
        "qa_score": task.qa_score,
        "qa_feedback": task.qa_feedback,
        "output_url": task.output_url,
        "retry_count": task.retry_count,
        # RenderTask has no created_at column: a queued task is "as old as" its
        # last queueing (updated_at), and a running one is anchored at started_at.
        "created_at": task.started_at or task.updated_at,
        "started_at": task.started_at,
        "heartbeat_at": task.heartbeat_at,
        "finished_at": task.finished_at,
    }


def _sku_row(sku: SkuProject) -> dict[str, Any]:
    return {
        "id": sku.id,
        "sku_code": sku.sku_code,
        "product_name": sku.product_name,
        "status": sku.status,
        "source_images": list(sku.source_images or []),
        "cost_profile": dict(sku.cost_profile) if sku.cost_profile else None,
    }


def _release_row(release: ListingRelease, *, now: datetime | None = None) -> dict[str, Any]:
    status = release.status
    if status == "SUBMITTING":
        try:
            receipt = json.loads(release.result_json or "{}")
        except ValueError:
            receipt = None
        if not isinstance(receipt, dict) or is_expired(receipt.get("reconcile_after"), now=now):
            status = "UNKNOWN"
    return {
        "id": release.id,
        "status": status,
        "operation_kind": release.operation_kind or LISTING_OPERATION,
        "platform": release.platform,
        "store_ref": release.store_ref,
        "attempts": release.attempts,
        "created_at": release.created_at,
        "updated_at": release.updated_at,
        "approved_at": release.approved_at,
        "approval_expires_at": release.approval_expires_at,
    }


async def load_commerce_overview(
    session: AsyncSession,
    workspace_id: str,
    *,
    now: datetime,
) -> dict[str, Any] | None:
    """Return the most recent usable store overview, or the latest available hold."""
    rows = await PgSnapshotStore(session).latest_store_snapshots(workspace_id, authorized_collection_stores(workspace_id), now=now)
    if not rows:
        return build_operating_overview(None, None, now=now)
    pairs: dict[tuple[str, str], dict[str, Snapshot]] = {}
    for row in rows:
        pairs.setdefault((row.platform, row.store_ref), {})[row.kind] = row

    first_hold = None
    for pair in sorted(
        pairs.values(),
        key=lambda pair: aware((pair.get("sales") or pair["inventory"]).observed_at),
        reverse=True,
    ):
        try:
            overview = build_operating_overview(
                pair.get("sales"),
                pair.get("inventory"),
                now=now,
                require_gateway_scope=True,
            )
        except (KeyError, TypeError, ValueError):
            logger.exception("commerce snapshot unavailable")
            continue
        if overview["status"] == "READY":
            return overview
        if first_hold is None:
            first_hold = overview
    return first_hold


def _collection_row(job: CollectionJob) -> dict[str, Any]:
    return {
        "id": job.id,
        "status": job.status,
        "kind": job.kind,
        "platform": job.platform,
        "attempts": job.attempts,
        "max_attempts": job.max_attempts,
        "retry_of": job.retry_of,
        "lease_expires_at": job.lease_expires_at,
        "heartbeat_at": job.heartbeat_at,
        "created_at": job.created_at,
    }


async def load_rows(session: AsyncSession, workspace_id: str, *, now: datetime) -> dict[str, list[dict[str, Any]]]:
    since = now - timedelta(days=TASK_LOOKBACK_DAYS)
    tasks = (
        await session.execute(
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                SkuProject.workspace_id == workspace_id,
                # RenderTask has no created_at; updated_at is the queue-time proxy.
                or_(RenderTask.updated_at >= since, RenderTask.status.in_(ACTIVE_STATUSES)),
            )
            .order_by(RenderTask.updated_at.desc())
            .limit(MAX_TASKS)
        )
    ).scalars()
    skus = (
        await session.execute(
            select(SkuProject).where(SkuProject.workspace_id == workspace_id).limit(MAX_SKUS)
        )
    ).scalars()
    releases = (
        await session.execute(
            select(ListingRelease)
            .where(ListingRelease.workspace_id == workspace_id, ListingRelease.status.in_(REPORT_STATUSES),
                   ListingRelease.operation_kind.in_((LISTING_OPERATION, OZON_PRICE_OPERATION, OZON_FBS_OPERATION)))
            .order_by(case(
                (ListingRelease.status.in_(("UNKNOWN", "SUBMITTING")), 0),
                (ListingRelease.status.in_(("FROZEN", "APPROVED")), 1), else_=2,
            ), ListingRelease.created_at.desc(), ListingRelease.id)
            .limit(MAX_RELEASES)
        )
    ).scalars()
    retry_job = aliased(CollectionJob)
    retried = or_(
        select(retry_job.id).where(
            retry_job.workspace_id == workspace_id, retry_job.retry_of == CollectionJob.id,
        ).exists(),
        select(IntelCollectionRetry.job_id).where(
            IntelCollectionRetry.workspace_id == workspace_id, IntelCollectionRetry.original_job_id == CollectionJob.id,
        ).exists(),
    ).label("retry_submitted")
    collections = (
        await session.execute(
            select(CollectionJob, retried)
            .where(
                CollectionJob.workspace_id == workspace_id,
                CollectionJob.status.in_(COLLECTION_REPORT_STATUSES),
            )
            .order_by(CollectionJob.created_at.desc())
            .limit(MAX_COLLECTIONS)
        )
    ).all()
    return {
        "tasks": [_task_row(t) for t in tasks],
        "skus": [_sku_row(s) for s in skus],
        "releases": [_release_row(r, now=now) for r in releases],
        "collections": [{**_collection_row(job), "retry_submitted": submitted} for job, submitted in collections],
    }


async def build_brief(
    session: AsyncSession,
    *,
    workspace_id: str,
    window_hours: int = 24,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = aware(now) or datetime.now(timezone.utc)
    threshold = float(get_settings().qa_pass_score)
    rows = await load_rows(session, workspace_id, now=now)
    snapshot = build_snapshot(
        tasks=rows["tasks"],
        skus=rows["skus"],
        releases=rows["releases"],
        collections=rows["collections"],
        now=now,
        threshold=threshold,
        window_hours=window_hours,
    )
    # Same rows, previous period: one in-memory pass, no extra query.
    previous = build_snapshot(
        tasks=rows["tasks"],
        skus=rows["skus"],
        releases=rows["releases"],
        collections=rows["collections"],
        now=now - timedelta(hours=window_hours),
        threshold=threshold,
        window_hours=window_hours,
    )
    snapshot["trend"] = build_trend(snapshot, previous)
    try:
        commerce = await load_commerce_overview(session, workspace_id, now=now)
    except Exception:  # commerce is enrichment; a bad snapshot must not break the brief
        logger.exception("commerce overview unavailable")
        commerce = None
    snapshot["commerce"] = _commerce_summary(commerce)
    snapshot["workspace_id"] = workspace_id
    # Advice quality feedback: a rule that keeps getting applied and keeps
    # recovering nothing loses priority. Enrichment only — never break the brief.
    try:
        recent = await effect_report(session, workspace_id=workspace_id, days=EFFECT_LOOKBACK_DAYS, now=now)
        stats = effect.rule_stats(recent)
    except Exception:  # pragma: no cover - advisory path, must not fail the read
        logger.exception("effect stats unavailable; suggestions stay unpenalised")
        stats = {}
    snapshot["suggestions"] = advisor.build_suggestions(
        tasks=rows["tasks"],
        skus=rows["skus"],
        releases=rows["releases"],
        collections=rows["collections"],
        now=now,
        threshold=threshold,
        window_hours=window_hours,
        rule_stats=stats,
        commerce=commerce,
    )
    return snapshot


async def apply_suggestion(
    session: AsyncSession,
    suggestion_id: str,
    *,
    workspace_id: str,
    window_hours: int,
    arq: Any,
    actor_id: str | None,
    actor_role: str | None,
) -> dict[str, Any]:
    snapshot = await build_brief(session, workspace_id=workspace_id, window_hours=window_hours)
    match = next((item for item in snapshot["suggestions"] if item["id"] == suggestion_id), None)
    if match is None:
        raise actions.ActionError(
            "intel_suggestion_stale", 409, "这条建议已经失效（相关任务状态已变化），请刷新后再试"
        )
    action = match.get("action")
    action_type = actions.validate(action)
    # Downstream services (enqueue_task, audit) resolve the workspace from the
    # request context. Bind it here so `apply` behaves the same when it is called
    # from a job or a script instead of an HTTP request.
    tokens = set_workspace_context(actor_id or "system", workspace_id, actor_role or "editor")
    try:
        result = await actions.execute(session, action, arq)
    finally:
        reset_workspace_context(tokens)
    retried_ids = list(result.get("retried") or [])
    retry_attempt_ids = result.pop("retry_attempt_ids", {})
    jobs = [("execute_render_task", task_id, job_id) for task_id, job_id in result.pop("render_jobs", [])]
    collection_job = result.pop("collection_job", None)
    reused_audit_id = result.pop("reused_audit_id", None)
    if reused_audit_id:
        await session.commit()
        return {
            "ok": True, "suggestion_id": suggestion_id, "action": {"type": action_type},
            "result": {**result, "reused": True}, "audit_id": reused_audit_id,
        }
    if action_type == "retry_tasks" and not retried_ids:
        raise actions.ActionError("intel_suggestion_stale", 409, "相关任务已处理或当前无法重试，请刷新后再试")
    if not retried_ids and result.get("job_id"):
        retried_ids = [str(result["job_id"])]
    audit = AuditEvent(
        id=str(uuid4()),
        workspace_id=workspace_id,
        actor_id=actor_id,
        actor_role=actor_role or "editor",
        action="INTEL_APPLY",
        target=suggestion_id[:500],
        status_code=200,
        metadata_json={
            "action": action_type,
            "params": action.get("params") or {},
            # Keep the ids that were actually re-queued: the effect report judges
            # those, not the ones the advice merely suggested.
            "retried_ids": retried_ids,
            "retry_attempt_ids": retry_attempt_ids,
            "retried": len(retried_ids),
            "skipped": len(result.get("skipped") or []),
        },
    )
    session.add(audit)
    if collection_job is not None:
        session.add(IntelCollectionRetry(
            job_id=collection_job.id, workspace_id=workspace_id,
            original_job_id=collection_job.retry_of, audit_id=audit.id,
            status=collection_job.status, snapshot_id=collection_job.result.get("snapshot_id"),
        ))
        if collection_job.status == "QUEUED":
            jobs.append(("execute_collection_job", collection_job.id, f"collection-{collection_job.id}"))
    await session.commit()
    pending_dispatch = 0
    for function, task_id, job_id in jobs:
        try:
            queued = await arq.enqueue_job(function, task_id, _job_id=job_id)
            if collection_job is not None:
                result["enqueued"] = queued is not None
        except (RedisError, OSError) as exc:
            # A committed job remains visible to its recovery sweep.
            pending_dispatch += 1
            logger.warning("deferred Intel dispatch for %s: %s", task_id, type(exc).__name__)
    if pending_dispatch:
        result["pending_dispatch"] = pending_dispatch
    return {
        "ok": True,
        "suggestion_id": suggestion_id,
        "action": {"type": action_type},
        "result": result,
        "audit_id": audit.id,
    }


async def effect_report(
    session: AsyncSession,
    *,
    workspace_id: str,
    days: int = 7,
    limit: int = 200,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Recovery rate of past `apply` calls, using recorded retry attempts."""
    now = aware(now) or datetime.now(timezone.utc)
    since = now - timedelta(days=days)
    threshold = float(get_settings().qa_pass_score)

    audit_rows = (
        await session.execute(
            select(AuditEvent)
            .where(
                AuditEvent.workspace_id == workspace_id,
                AuditEvent.action == "INTEL_APPLY",
                AuditEvent.created_at >= since,
            )
            .order_by(AuditEvent.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()

    collection_ids = {
        str(job_id) for row in audit_rows if (row.metadata_json or {}).get("action") == "retry_collection"
        for job_id in ((row.metadata_json or {}).get("retried_ids") or [])
    }
    collection_retries: dict[str, IntelCollectionRetry] = {}
    results: dict[str, dict[str, Any]] = {}
    if collection_ids:
        saved_collection = await session.execute(
            select(IntelCollectionRetry, CollectionJob.status, CollectionJob.lease_expires_at)
            .outerjoin(CollectionJob, (CollectionJob.id == IntelCollectionRetry.job_id)
                       & (CollectionJob.workspace_id == IntelCollectionRetry.workspace_id))
            .where(IntelCollectionRetry.job_id.in_(collection_ids), IntelCollectionRetry.workspace_id == workspace_id)
        )
        for retry, live_status, expires_at in saved_collection:
            collection_retries[retry.job_id] = retry
            status = retry.status
            if status in {"QUEUED", "RUNNING"}:
                status = live_status or "UNKNOWN"
                if status == "RUNNING" and expires_at and aware(expires_at) <= now:
                    status = "UNKNOWN"
            results[f"collection:{retry.job_id}"] = {"collection_status": status, "snapshot_id": retry.snapshot_id}

    applies: list[dict[str, Any]] = []
    attempt_ids: set[str] = set()
    counted_collections: set[str] = set()
    for row in audit_rows:
        meta = row.metadata_json or {}
        ids = meta.get("retried_ids", (meta.get("params") or {}).get("task_ids")) or []
        tracked = meta.get("retry_attempt_ids") or {}
        evidence_keys: list[str] = []
        for task_id in ids:
            if meta.get("action") == "retry_collection":
                job_id = str(task_id)
                retry = collection_retries.get(job_id)
                if job_id in counted_collections or (retry is not None and retry.audit_id != row.id):
                    continue
                counted_collections.add(job_id)
                evidence_keys.append(f"collection:{job_id}")
                continue
            attempt_id = tracked.get(str(task_id))
            if attempt_id:
                attempt_ids.add(attempt_id)
                evidence_keys.append(f"{attempt_id}:{task_id}")
            else:
                evidence_keys.append(f"untracked:{task_id}")
        if meta.get("action") == "retry_collection" and not evidence_keys:
            continue
        applies.append({
            "id": row.id,
            "suggestion_id": row.target,
            "rule": str(row.target or "").split(":", 1)[0] or "unknown",
            "applied_at": row.created_at.isoformat() if row.created_at else None,
            "task_ids": evidence_keys,
        })

    if attempt_ids:
        saved = await session.scalars(select(IntelRenderRetryAttempt).where(
            IntelRenderRetryAttempt.id.in_(attempt_ids),
            IntelRenderRetryAttempt.workspace_id == workspace_id,
        ))
        results.update({
            f"{attempt.id}:{attempt.task_id}": {
                "status": attempt.status, "qa_score": attempt.qa_score, "qa_threshold": attempt.qa_threshold,
            }
            for attempt in saved
        })

    return effect.summarize_effect(
        applies, results, threshold=threshold, days=days, now=now
    )


def _commerce_summary(overview: dict[str, Any] | None) -> dict[str, Any] | None:
    """Keep the brief payload small: counts and headline numbers, not every SKU."""
    if overview is None:
        return None
    items = overview.get("items") or []
    return {
        "status": overview.get("status"),
        "missing": overview.get("missing") or [],
        "stale": bool(overview.get("stale")),
        "currency": overview.get("currency"),
        "store": overview.get("store"),
        "totals": overview.get("totals"),
        "out_of_stock": sum(1 for item in items if item.get("stock_state") == "OUT_OF_STOCK"),
        "low_cover": sum(1 for item in items if item.get("stock_state") == "LOW_COVER"),
        "incomplete": sum(1 for item in items if item.get("stock_state") == "INCOMPLETE"),
        "healthy": sum(1 for item in items if item.get("stock_state") == "HEALTHY"),
    }


def summarize(snapshot: dict[str, Any]) -> dict[str, Any]:
    suggestions = snapshot.get("suggestions") or []
    return {
        "completed": (snapshot.get("throughput") or {}).get("completed"),
        "failed": (snapshot.get("throughput") or {}).get("failed"),
        "pass_rate": (snapshot.get("throughput") or {}).get("pass_rate"),
        "avg_score": (snapshot.get("quality") or {}).get("avg_score"),
        "stalled": (snapshot.get("queue") or {}).get("stalled"),
        "suggestions": len(suggestions),
        "high": sum(1 for s in suggestions if s.get("severity") == "high"),
    }


async def create_report(
    session: AsyncSession,
    *,
    workspace_id: str,
    window_hours: int,
    created_by: str | None,
) -> IntelReport:
    snapshot = await build_brief(session, workspace_id=workspace_id, window_hours=window_hours)
    report = IntelReport(
        workspace_id=workspace_id,
        window_hours=window_hours,
        generated_at=utc_now(),
        created_by=created_by or "system",
        summary_json=summarize(snapshot),
        payload_json={"brief": jsonable_encoder(snapshot)},
        markdown=render_markdown(snapshot),
    )
    session.add(report)
    await session.commit()
    await session.refresh(report)
    return report


def _report_store_refusal(payload: dict[str, Any], workspace_id: str) -> str | None:
    commerce = (payload.get("brief") or {}).get("commerce")
    if not commerce or commerce.get("status") == "HOLD":
        return None
    store = commerce.get("store")
    if not isinstance(store, dict):
        return "intel_digest_store_unverified"
    platform, store_ref = store.get("platform"), store.get("store_ref")
    if not isinstance(platform, str) or not isinstance(store_ref, str) or not platform or not store_ref:
        return "intel_digest_store_unverified"
    if CollectionScope(workspace_id, platform, store_ref) not in authorized_collection_stores(workspace_id):
        return "intel_digest_store_not_authorized"
    return None


async def push_report_digest(
    session: AsyncSession,
    report_id: str,
    *,
    workspace_id: str,
    actor_id: str | None,
    actor_role: str | None,
    force: bool = False,
    expected_delivery_id: str | None = None,
) -> dict[str, Any] | None:
    """Reserve a delivery before the network call and commit the receipt separately."""
    report = await get_report(session, report_id, workspace_id=workspace_id, lock=True)
    if report is None:
        return None
    payload = dict(report.payload_json or {})
    now = utc_now()
    previous = digest.public_delivery(payload.get("delivery"), now) or {}
    status = previous.get("status")
    previous_id = previous.get("delivery_id")
    sent = digest.verified_delivery(previous)
    if (
        status in {"sending", "unknown"}
        or (sent and not force)
        or (previous_id and expected_delivery_id != previous_id)
    ):
        await session.rollback()
        return _delivery_result(report_id, previous, already_sent=sent)
    if force and not sent:
        await session.rollback()
        return _delivery_result(report_id, {
            "status": "skipped", "reason": "delivery_has_no_verified_receipt", "message_delivered": False,
        })

    def audit(event: str, status_code: int, delivery: dict[str, Any]) -> None:
        session.add(AuditEvent(
            workspace_id=workspace_id,
            actor_id=actor_id,
            actor_role=actor_role or "system",
            action=event,
            target=report_id[:500],
            status_code=status_code,
            metadata_json={"delivery": delivery},
        ))

    if report.restore_held_at is not None:
        target, refusal = None, "intel_digest_restored_report_held"
    else:
        target, refusal = digest.configured_target(workspace_id)
        if target is not None:
            refusal = _report_store_refusal(payload, workspace_id)
    if target is None or refusal is not None:
        skipped = {"status": "skipped", "reason": refusal, "message_delivered": False}
        if not previous_id and report.restore_held_at is None:
            report.payload_json = {**payload, "delivery": skipped}
        audit("INTEL_PUSH", 409, skipped)
        await session.commit()
        return _delivery_result(report_id, skipped)

    delivery_id = str(uuid4())
    reservation = {
        "status": "sending",
        "message_delivered": False,
        "delivery_id": delivery_id,
        "channel_ref": target.channel_ref,
        "authorization_version": target.authorization_version,
        "attempted_at": now.isoformat(),
        "result_due_at": (now + timedelta(seconds=target.timeout + 10)).isoformat(),
    }
    message = digest.report_dict(report)
    if sent:
        payload["last_delivered"] = previous
    report.payload_json = {**payload, "delivery": reservation}
    audit("INTEL_PUSH_STARTED", 202, reservation)
    await session.commit()

    verdict = await digest.push_digest(message, delivery_id, target)
    report = await get_report(session, report_id, workspace_id=workspace_id, lock=True)
    if report is None:
        return None
    payload = dict(report.payload_json or {})
    current = payload.get("delivery") or {}
    if current.get("delivery_id") != delivery_id:
        await session.rollback()
        return _delivery_result(report_id, digest.public_delivery(current, utc_now()) or {})
    delivery = {**reservation, **verdict, "observed_at": utc_now().isoformat()}
    report.payload_json = {**payload, "delivery": delivery}
    audit("INTEL_PUSH", 200 if digest.verified_delivery(delivery) else 409, delivery)
    await session.commit()
    return _delivery_result(report_id, delivery)


def _delivery_result(report_id: str, delivery: dict[str, Any], *, already_sent: bool = False) -> dict[str, Any]:
    delivered = digest.verified_delivery(delivery)
    return {
        "ok": delivered,
        "report_id": report_id,
        "already_sent": already_sent,
        "message_delivered": delivered,
        "delivery": delivery,
    }


async def list_reports(session: AsyncSession, *, workspace_id: str, limit: int) -> list[IntelReport]:
    return list(
        (
            await session.execute(
                select(IntelReport)
                .where(IntelReport.workspace_id == workspace_id)
                .order_by(IntelReport.created_at.desc())
                .limit(limit)
            )
        ).scalars()
    )


async def get_report(
    session: AsyncSession, report_id: str, *, workspace_id: str, lock: bool = False,
) -> IntelReport | None:
    query = select(IntelReport).where(IntelReport.id == report_id, IntelReport.workspace_id == workspace_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    return (await session.execute(query)).scalar_one_or_none()
