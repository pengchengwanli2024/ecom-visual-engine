"""Database adapter for the intelligence layer.

This is the only module here that touches SQLAlchemy: everything above it takes
plain dictionaries so the decision rules stay testable without a database.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.intel import actions, advisor, digest, effect
from app.intel.brief import render_markdown
from app.intel.signals import ACTIVE_STATUSES, aware, build_snapshot, build_trend
from app.models import (
    AuditEvent,
    CollectionJob,
    CommerceSnapshot,
    IntelReport,
    ListingRelease,
    RenderTask,
    SkuProject,
    utc_now,
)
from app.workbench.workspaces import reset_workspace_context, set_workspace_context

logger = logging.getLogger(__name__)

TASK_LOOKBACK_DAYS = 7
EFFECT_LOOKBACK_DAYS = 30
MAX_TASKS = 5000
MAX_SKUS = 2000
MAX_RELEASES = 1000
MAX_COLLECTIONS = 1000
REPORT_STATUSES = {"FROZEN", "APPROVED", "CONFIRMED", "SIMULATED", "UNKNOWN", "REJECTED"}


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


def _release_row(release: ListingRelease) -> dict[str, Any]:
    return {
        "id": release.id,
        "status": release.status,
        "platform": release.platform,
        "store_ref": release.store_ref,
        "attempts": release.attempts,
        "created_at": release.created_at,
        "updated_at": release.updated_at,
        "approved_at": release.approved_at,
        "approval_expires_at": release.approval_expires_at,
    }


def _snapshot_object(row: CommerceSnapshot):
    """Rebuild the pure `Snapshot` the overview builder expects from a DB row."""
    import json as _json

    from app.commerce.collection_service import Snapshot

    payload = _json.loads(row.payload_json or "{}")
    return Snapshot(
        id=row.id,
        workspace_id=row.workspace_id,
        platform=row.platform,
        store_ref=row.store_ref,
        kind=row.kind,
        observed_at=row.observed_at,
        source_ref=row.source_ref or "",
        source_sha256=row.source_sha256,
        payload=payload,
        created_by=row.created_by,
    )


async def load_commerce_overview(
    session: AsyncSession,
    workspace_id: str,
    *,
    now: datetime,
) -> dict[str, Any] | None:
    """Latest sales/inventory snapshot pair for the workspace, or None if unreadable."""
    from app.commerce.collection_service import build_operating_overview

    rows = (
        await session.execute(
            select(CommerceSnapshot)
            .where(CommerceSnapshot.workspace_id == workspace_id)
            .order_by(CommerceSnapshot.observed_at.desc())
            .limit(50)
        )
    ).scalars().all()
    if not rows:
        return build_operating_overview(None, None, now=now)
    try:
        sales_row = next((row for row in rows if row.kind == "sales"), None)
        if sales_row is not None:
            inventory_row = next(
                (
                    row for row in rows
                    if row.kind == "inventory"
                    and row.platform == sales_row.platform
                    and row.store_ref == sales_row.store_ref
                ),
                None,
            )
        else:
            inventory_row = next((row for row in rows if row.kind == "inventory"), None)
        return build_operating_overview(
            _snapshot_object(sales_row) if sales_row else None,
            _snapshot_object(inventory_row) if inventory_row else None,
            now=now,
        )
    except Exception:
        # A corrupt snapshot payload must not break the whole brief.
        logger.exception("commerce overview unavailable")
        return None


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
            .where(ListingRelease.workspace_id == workspace_id, ListingRelease.status.in_(REPORT_STATUSES))
            .order_by(ListingRelease.created_at.desc())
            .limit(MAX_RELEASES)
        )
    ).scalars()
    collections = (
        await session.execute(
            select(CollectionJob)
            .where(
                CollectionJob.workspace_id == workspace_id,
                CollectionJob.status.in_({"PENDING", "RUNNING", "FAILED", "TIMED_OUT"}),
            )
            .order_by(CollectionJob.created_at.desc())
            .limit(MAX_COLLECTIONS)
        )
    ).scalars()
    return {
        "tasks": [_task_row(t) for t in tasks],
        "skus": [_sku_row(s) for s in skus],
        "releases": [_release_row(r) for r in releases],
        "collections": [_collection_row(c) for c in collections],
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
    audit = AuditEvent(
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
            "retried_ids": list(result.get("retried") or []),
            "retried": len(result.get("retried") or []),
            "skipped": len(result.get("skipped") or []),
        },
    )
    session.add(audit)
    await session.commit()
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
    """Recovery rate of past `apply` calls, judged by the tasks they retried."""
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

    applies: list[dict[str, Any]] = []
    task_ids: list[str] = []
    for row in audit_rows:
        meta = row.metadata_json or {}
        ids = list(meta.get("retried_ids") or (meta.get("params") or {}).get("task_ids") or [])
        applies.append({
            "id": row.id,
            "suggestion_id": row.target,
            "rule": str(row.target or "").split(":", 1)[0] or "unknown",
            "applied_at": row.created_at.isoformat() if row.created_at else None,
            "task_ids": ids,
        })
        task_ids.extend(str(tid) for tid in ids)

    tasks_by_id: dict[str, dict[str, Any]] = {}
    unique_ids = sorted(set(task_ids))
    if unique_ids:
        rows = (
            await session.execute(
                select(RenderTask)
                .join(SkuProject, SkuProject.id == RenderTask.sku_id)
                .where(RenderTask.id.in_(unique_ids), SkuProject.workspace_id == workspace_id)
            )
        ).scalars()
        tasks_by_id = {task.id: {"status": task.status, "qa_score": task.qa_score} for task in rows}

    return effect.summarize_effect(
        applies, tasks_by_id, threshold=threshold, days=days, now=now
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
        payload_json={"brief": snapshot},
        markdown=render_markdown(snapshot),
    )
    session.add(report)
    await session.commit()
    await session.refresh(report)
    return report


async def push_report_digest(
    session: AsyncSession,
    report_id: str,
    *,
    workspace_id: str,
    actor_id: str | None,
    actor_role: str | None,
    force: bool = False,
) -> dict[str, Any] | None:
    """Push one stored report to the configured channel and record the verdict.

    Returns None when the report does not belong to this workspace (the route
    turns that into a 404); a delivery refusal is data, not an exception.

    A report already delivered successfully is not sent twice unless `force` is
    set: a duplicated morning digest is worse than none.
    """
    report = await get_report(session, report_id, workspace_id=workspace_id)
    if report is None:
        return None
    previous = (report.payload_json or {}).get("delivery") or {}
    if previous.get("status") == "sent" and not force:
        return {
            "ok": True,
            "report_id": report.id,
            "already_sent": True,
            "delivery": previous,
        }
    delivery = await digest.push_digest(digest.report_dict(report))
    payload = dict(report.payload_json or {})
    payload["delivery"] = delivery
    report.payload_json = payload
    session.add(
        AuditEvent(
            workspace_id=workspace_id,
            actor_id=actor_id,
            actor_role=actor_role or "editor",
            action="INTEL_PUSH",
            target=report_id[:500],
            status_code=200 if delivery.get("status") == "sent" else 409,
            metadata_json={"delivery": delivery},
        )
    )
    await session.commit()
    return {
        "ok": delivery.get("status") == "sent",
        "report_id": report.id,
        "already_sent": False,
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


async def get_report(session: AsyncSession, report_id: str, *, workspace_id: str) -> IntelReport | None:
    return (
        await session.execute(
            select(IntelReport).where(
                IntelReport.id == report_id,
                IntelReport.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
