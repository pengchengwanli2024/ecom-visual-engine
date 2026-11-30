"""Workflow run lifecycle, checkpoints, idempotency and resume."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.models import SkuProject, WorkflowRun, utc_now
from app.workbench.service import (
    WorkbenchError,
    _log,
    _require_sku,
    load,
    save,
)
from app.workbench.workspaces import current_workspace_id

_ACTIVE_WORKFLOW_STATUSES = {"RUNNING", "CANCELLING"}
_TERMINAL_WORKFLOW_STATUSES = {"COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"}
_WORKFLOW_STATUSES = _ACTIVE_WORKFLOW_STATUSES | _TERMINAL_WORKFLOW_STATUSES


def _stamp(value: Any) -> str:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value or "")


def _aware_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def workflow_run_to_dict(run: WorkflowRun) -> dict:
    return {
        "id": run.id,
        "sku_id": run.sku_id,
        "workflow_version": int(run.workflow_version or 0),
        "resumed_from_run_id": run.resumed_from_run_id,
        "status": run.status,
        "node_count": run.node_count,
        "success_count": run.success_count,
        "error_count": run.error_count,
        "skipped_count": run.skipped_count,
        "trace": list(run.trace_json or []),
        "checkpoint": dict(run.checkpoint_json or {}),
        "idempotency_key": run.idempotency_key,
        "timeout_seconds": int(run.timeout_seconds or 300),
        "heartbeat_at": _stamp(run.heartbeat_at) if run.heartbeat_at else None,
        "cancel_requested_at": (
            _stamp(run.cancel_requested_at) if run.cancel_requested_at else None
        ),
        "last_node_id": run.last_node_id,
        "started_at": _stamp(run.started_at),
        "finished_at": _stamp(run.finished_at) if run.finished_at else None,
    }


def _workflow_run_timed_out(run: WorkflowRun) -> bool:
    if run.status not in _ACTIVE_WORKFLOW_STATUSES:
        return False
    timeout_seconds = max(1, min(int(run.timeout_seconds or 300), 86_400))
    return utc_now() >= _aware_utc(run.started_at) + timedelta(
        seconds=timeout_seconds
    )


def _reconcile_workflow_run_timeout(run: WorkflowRun) -> bool:
    if not _workflow_run_timed_out(run):
        return False
    run.status = "TIMED_OUT"
    run.finished_at = utc_now()
    return True


async def _workflow_run_for_workspace(
    session: AsyncSession,
    run_id: str,
) -> WorkflowRun:
    run = (
        await session.execute(
            select(WorkflowRun).where(
                WorkflowRun.id == run_id,
                WorkflowRun.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not run:
        raise WorkbenchError(404, "运行记录不存在")
    if _reconcile_workflow_run_timeout(run):
        await session.commit()
    return run


async def start_workflow_run(
    session: AsyncSession,
    sku_id: str,
    actor: dict | None,
    *,
    idempotency_key: str | None = None,
    timeout_seconds: int = 300,
    resume_from_run_id: str | None = None,
) -> dict:
    sku = await _require_sku(session, sku_id)
    key = (idempotency_key or f"run-{uuid.uuid4().hex}").strip()
    if not key or len(key) > 128:
        raise WorkbenchError(400, "幂等键长度必须为 1-128 个字符")
    try:
        timeout = max(1, min(int(timeout_seconds), 86_400))
    except (TypeError, ValueError):
        raise WorkbenchError(400, "无效的工作流超时时间")

    existing = (
        await session.execute(
            select(WorkflowRun).where(
                WorkflowRun.sku_id == sku.id,
                WorkflowRun.workspace_id == current_workspace_id(),
                WorkflowRun.idempotency_key == key,
            )
        )
    ).scalar_one_or_none()
    if existing:
        if _reconcile_workflow_run_timeout(existing):
            await session.commit()
        return {**workflow_run_to_dict(existing), "idempotency_reused": True}

    resume_source: WorkflowRun | None = None
    checkpoint: dict[str, Any] = {}
    if resume_from_run_id:
        resume_source = (
            await session.execute(
                select(WorkflowRun).where(
                    WorkflowRun.id == resume_from_run_id,
                    WorkflowRun.workspace_id == current_workspace_id(),
                    WorkflowRun.sku_id == sku.id,
                )
            )
        ).scalar_one_or_none()
        if not resume_source:
            raise WorkbenchError(404, "要续跑的运行记录不存在")
        if resume_source.status not in _TERMINAL_WORKFLOW_STATUSES:
            raise WorkbenchError(409, "只有已结束的运行才能从断点续跑")
        checkpoint = dict(resume_source.checkpoint_json or {})

    now = utc_now()
    run = WorkflowRun(
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        workflow_version=int(sku.canvas_version or 0),
        resumed_from_run_id=resume_source.id if resume_source else None,
        status="RUNNING",
        node_count=len((sku.canvas_json or {}).get("nodes") or []),
        trace_json=[],
        checkpoint_json=checkpoint,
        idempotency_key=key,
        timeout_seconds=timeout,
        heartbeat_at=now,
        started_at=now,
    )
    session.add(run)
    document = load()
    _log(document, "启动工作流运行", "sku", sku.sku_code, actor)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        existing = (
            await session.execute(
                select(WorkflowRun).where(
                    WorkflowRun.sku_id == sku.id,
                    WorkflowRun.workspace_id == current_workspace_id(),
                    WorkflowRun.idempotency_key == key,
                )
            )
        ).scalar_one_or_none()
        if not existing:
            raise
        return {**workflow_run_to_dict(existing), "idempotency_reused": True}
    save(document)
    return {**workflow_run_to_dict(run), "idempotency_reused": False}


async def get_workflow_run(session: AsyncSession, run_id: str) -> dict:
    return workflow_run_to_dict(await _workflow_run_for_workspace(session, run_id))


async def cancel_workflow_run(
    session: AsyncSession,
    run_id: str,
    actor: dict | None,
) -> dict:
    run = await _workflow_run_for_workspace(session, run_id)
    if run.status in _TERMINAL_WORKFLOW_STATUSES:
        return {**workflow_run_to_dict(run), "cancel_reused": True}
    now = utc_now()
    run.cancel_requested_at = now
    run.status = "CANCELLED"
    run.finished_at = now
    document = load()
    sku = await session.get(SkuProject, run.sku_id)
    _log(
        document,
        "取消工作流运行",
        "sku",
        sku.sku_code if sku else run.sku_id,
        actor,
    )
    await session.commit()
    save(document)
    return {**workflow_run_to_dict(run), "cancel_reused": False}


async def update_workflow_run(
    session: AsyncSession,
    run_id: str,
    body: dict,
) -> dict:
    run = await _workflow_run_for_workspace(session, run_id)
    requested_status = str(body.get("status") or run.status).upper()
    if requested_status not in _WORKFLOW_STATUSES:
        raise WorkbenchError(400, f"无效的工作流运行状态：{requested_status}")
    if (
        run.status in _TERMINAL_WORKFLOW_STATUSES
        and requested_status != run.status
    ):
        raise WorkbenchError(
            409,
            f"运行已结束为 {run.status}，不能再改为 {requested_status}",
        )
    if run.status in _ACTIVE_WORKFLOW_STATUSES:
        run.status = requested_status
    for key in ("status", "node_count", "success_count", "error_count", "skipped_count"):
        if key in body:
            value = body[key]
            try:
                setattr(run, key, int(value) if key != "status" else str(value))
            except (TypeError, ValueError):
                raise WorkbenchError(400, f"无效的运行字段：{key}")
    if isinstance(body.get("trace"), list):
        run.trace_json = body["trace"][:500]
        flag_modified(run, "trace_json")
    if isinstance(body.get("checkpoint"), dict):
        run.checkpoint_json = body["checkpoint"]
        flag_modified(run, "checkpoint_json")
    if isinstance(body.get("last_node_id"), str):
        run.last_node_id = body["last_node_id"][:120]
    if body.get("heartbeat") or run.status in _ACTIVE_WORKFLOW_STATUSES:
        run.heartbeat_at = utc_now()
    if run.status in _TERMINAL_WORKFLOW_STATUSES and not run.finished_at:
        run.finished_at = utc_now()
    await session.commit()
    return workflow_run_to_dict(run)


async def list_workflow_runs(
    session: AsyncSession,
    sku_id: str,
    *,
    limit: int = 20,
) -> list[dict]:
    await _require_sku(session, sku_id)
    result = await session.execute(
        select(WorkflowRun)
        .where(
            WorkflowRun.sku_id == sku_id,
            WorkflowRun.workspace_id == current_workspace_id(),
        )
        .order_by(WorkflowRun.started_at.desc())
        .limit(max(1, min(limit, 100)))
    )
    runs = list(result.scalars().all())
    timed_out = [run for run in runs if _reconcile_workflow_run_timeout(run)]
    if timed_out:
        await session.commit()
    return [workflow_run_to_dict(run) for run in runs]
