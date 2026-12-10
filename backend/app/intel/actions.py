"""Guarded executables for advice the platform may carry out itself.

Only an explicit allow-list runs, and every executable re-checks the live state
before acting: advice is a hint from a previous read, never an approval.
"""
from __future__ import annotations

from typing import Any
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import IntelCollectionRetry, IntelRenderRetryAttempt, RenderTask, SkuProject
from app.services.task_control import render_job_id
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


async def retry_tasks(session: AsyncSession, task_ids: list[str], arq: Any) -> dict[str, Any]:
    """Prepare eligible retries using row locks until the caller commits their audit."""
    from app.workbench.service import WorkbenchError, prepare_individual_enqueue

    if arq is None:
        # 没有队列就把任务置为 PENDING 等于让它永远卡住，宁可拒绝。
        raise ActionError("intel_action_unavailable", 503, "任务队列未就绪，暂不能自动重试")

    task_ids = list(dict.fromkeys(task_ids[:MAX_TASKS_PER_ACTION]))
    workspace_id = current_workspace_id()
    tasks = {
        task.id: task for task in (
            await session.scalars(
                select(RenderTask)
                .join(SkuProject, SkuProject.id == RenderTask.sku_id)
                .where(RenderTask.id.in_(task_ids), SkuProject.workspace_id == workspace_id)
                .order_by(RenderTask.id)
                .with_for_update(of=RenderTask)
                .execution_options(populate_existing=True)
            )
        )
    }
    attempts: dict[str, str] = {}
    render_jobs: list[tuple[str, str]] = []
    skipped: list[dict[str, str]] = []
    threshold = get_settings().qa_pass_score
    for task_id in task_ids:
        task = tasks.get(task_id)
        if task is None:
            skipped.append({"task_id": task_id, "reason": "task_not_found"})
            continue
        if str(task.status) not in RETRYABLE_STATUSES:
            skipped.append({"task_id": task_id, "reason": f"not_retryable:{task.status}"})
            continue
        try:
            prepare_individual_enqueue(task, reset=True)
        except WorkbenchError as exc:
            skipped.append({"task_id": task_id, "reason": f"enqueue_refused:{exc.message}"})
            continue
        attempt_id = str(uuid4())
        task.intel_retry_attempt = IntelRenderRetryAttempt(
            id=attempt_id, workspace_id=workspace_id, task_id=task_id, qa_threshold=threshold,
        )
        attempts[task_id] = attempt_id
        render_jobs.append((task_id, render_job_id(task)))
    return {"retried": list(attempts), "skipped": skipped, "retry_attempt_ids": attempts, "render_jobs": render_jobs}


async def retry_collection(session: AsyncSession, job_id: str, arq: Any) -> dict[str, Any]:
    """Prepare a collection retry and serialize replays of the same suggestion."""
    from app.commerce.collection_pg import PgSnapshotStore
    from app.commerce.collection_service import CollectionError, CollectionService
    from app.workbench.workspaces import current_user_id, current_workspace_id

    if arq is None:
        raise ActionError("intel_action_unavailable", 503, "任务队列未就绪，暂不能重试采集")

    workspace_id = current_workspace_id()
    key = f"intel-retry-{job_id}"
    store = PgSnapshotStore(session, commit_creation=False)
    try:
        if await store.get_job(workspace_id, job_id, for_update=True) is None:
            raise CollectionError("collection_job_not_found")
        existing = await store.find_job_by_idempotency(workspace_id, key)
        if existing is not None and existing.retry_of != job_id:
            raise CollectionError("collection_idempotency_conflict")
        job = await CollectionService(store).retry(
            workspace_id,
            job_id,
            actor_id=existing.requested_by if existing is not None else current_user_id() or "system",
            idempotency_key=key,
        )
    except CollectionError as exc:
        raise ActionError("intel_action_refused", 409, f"采集任务无法重试：{exc}") from exc
    recorded = await session.get(IntelCollectionRetry, job.id)
    return {
        "job_id": job.id, "original_job_id": job_id, "enqueued": False,
        "reused_audit_id": recorded.audit_id if recorded is not None else None,
        "collection_job": job,
    }


async def execute(session: AsyncSession, action: dict[str, Any], arq: Any) -> dict[str, Any]:
    action_type = validate(action)
    if action_type == "retry_tasks":
        return await retry_tasks(session, list(action["params"]["task_ids"]), arq)
    if action_type == "retry_collection":
        return await retry_collection(session, str(action["params"]["job_id"]), arq)
    raise ActionError("intel_action_unknown", 409, f"未实现的动作：{action_type}")
