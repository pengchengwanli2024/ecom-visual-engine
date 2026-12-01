"""Guarded executables for advice the platform may carry out itself.

Only an explicit allow-list runs, and every executable re-checks the live state
before acting: advice is a hint from a previous read, never an approval.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import RenderTask, SkuProject
from app.workbench.workspaces import current_workspace_id

ALLOWED_ACTION_TYPES = {"retry_tasks", "retry_collection"}
RETRYABLE_STATUSES = {"FAILED", "TIMED_OUT"}
MAX_TASKS_PER_ACTION = 25


class ActionError(Exception):
    """Refusal that the API must translate into a 4xx, never a 500."""

    def __init__(self, code: str, status: int, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code
        self.status = status
        self.message = message or code


def validate(action: dict[str, Any] | None) -> str:
    """Return the action type after checking shape; raise ActionError otherwise."""
    if not isinstance(action, dict):
        raise ActionError("intel_action_missing", 409, "这条建议需要人工处理，不能自动执行")
    action_type = str(action.get("type") or "")
    if action_type not in ALLOWED_ACTION_TYPES:
        raise ActionError("intel_action_unknown", 409, f"未授权的动作类型：{action_type or '空'}")
    if action_type == "retry_tasks":
        params = action.get("params") or {}
        task_ids = params.get("task_ids")
        if not isinstance(task_ids, list) or not task_ids:
            raise ActionError("intel_action_invalid", 400, "retry_tasks 需要 task_ids")
        if not all(isinstance(tid, str) and tid for tid in task_ids):
            raise ActionError("intel_action_invalid", 400, "task_ids 必须是非空字符串")
        if len(task_ids) > MAX_TASKS_PER_ACTION:
            raise ActionError("intel_action_too_large", 400, f"一次最多重试 {MAX_TASKS_PER_ACTION} 个任务")
    if action_type == "retry_collection":
        params = action.get("params") or {}
        job_id = params.get("job_id")
        if not isinstance(job_id, str) or not job_id:
            raise ActionError("intel_action_invalid", 400, "retry_collection 需要 job_id")
    return action_type


async def _workspace_task(session: AsyncSession, task_id: str) -> RenderTask | None:
    return (
        await session.execute(
            select(RenderTask)
            .join(SkuProject, SkuProject.id == RenderTask.sku_id)
            .where(
                RenderTask.id == task_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()


async def retry_tasks(session: AsyncSession, task_ids: list[str], arq: Any) -> dict[str, Any]:
    """Re-queue failed tasks. Completed tasks are skipped, never resurrected."""
    from app.workbench.service import WorkbenchError, enqueue_task

    if arq is None:
        # 没有队列就把任务置为 PENDING 等于让它永远卡住，宁可拒绝。
        raise ActionError("intel_action_unavailable", 503, "任务队列未就绪，暂不能自动重试")

    retried: list[str] = []
    skipped: list[dict[str, str]] = []
    for task_id in task_ids[:MAX_TASKS_PER_ACTION]:
        task = await _workspace_task(session, task_id)
        if task is None:
            skipped.append({"task_id": task_id, "reason": "task_not_found"})
            continue
        if str(task.status) not in RETRYABLE_STATUSES:
            skipped.append({"task_id": task_id, "reason": f"not_retryable:{task.status}"})
            continue
        try:
            await enqueue_task(session, task_id, arq, reset=True)
        except WorkbenchError as exc:
            skipped.append({"task_id": task_id, "reason": f"enqueue_refused:{exc.message}"})
            continue
        retried.append(task_id)
    return {"retried": retried, "skipped": skipped}


async def retry_collection(session: AsyncSession, job_id: str, arq: Any) -> dict[str, Any]:
    """Retry a *terminal* collection job through the existing explicit-retry path.

    The collection service only accepts `retry_of` for FAILED/UNKNOWN/CANCELLED
    jobs. A RUNNING job with an expired lease is not retried here: the recovery
    cron marks it UNKNOWN first (that is the platform's own sweep), and the next
    brief then offers this retry. The idempotency key is derived from the job id,
    so a double click reuses the same retry job instead of hitting the gateway
    twice.
    """
    from app.commerce.collection_pg import PgSnapshotStore
    from app.commerce.collection_service import CollectionError, CollectionService
    from app.workbench.workspaces import current_user_id, current_workspace_id

    if arq is None:
        raise ActionError("intel_action_unavailable", 503, "任务队列未就绪，暂不能重试采集")

    try:
        job = await CollectionService(PgSnapshotStore(session)).retry(
            current_workspace_id(),
            job_id,
            actor_id=current_user_id() or "system",
            idempotency_key=f"intel-retry-{job_id}",
        )
    except CollectionError as exc:
        raise ActionError("intel_action_refused", 409, f"采集任务无法重试：{exc}") from exc
    queued = await arq.enqueue_job(
        "execute_collection_job", job.id, _job_id=f"collection-{job.id}"
    )
    return {"job_id": job.id, "original_job_id": job_id, "enqueued": queued is not None}


async def execute(session: AsyncSession, action: dict[str, Any], arq: Any) -> dict[str, Any]:
    action_type = validate(action)
    if action_type == "retry_tasks":
        return await retry_tasks(session, list(action["params"]["task_ids"]), arq)
    if action_type == "retry_collection":
        return await retry_collection(session, str(action["params"]["job_id"]), arq)
    raise ActionError("intel_action_unknown", 409, f"未实现的动作：{action_type}")
