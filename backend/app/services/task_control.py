"""Shared constants and queue identity for render task control."""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import ColumnElement

from app.models import RenderTask, SkuProject, utc_now
from app.services.qa_policy import project_status_after_render

ACTIVE_RENDER_STATUSES = {"PENDING", "RENDERING", "QA_CHECK", "PAUSED_FOR_APPROVAL"}
TERMINAL_RENDER_STATUSES = {"COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"}
QUEUED_RENDER_STATUSES = {"PENDING", "RENDERING", "QA_CHECK"}
RUNNING_RENDER_STATUSES = QUEUED_RENDER_STATUSES - {"PENDING"}


def render_heartbeat_cutoff(now: datetime, stale_seconds: int) -> datetime:
    return now - timedelta(seconds=max(30, stale_seconds))


def stale_render_heartbeat(cutoff: datetime) -> ColumnElement[bool]:
    return func.coalesce(RenderTask.heartbeat_at, RenderTask.started_at, RenderTask.updated_at) <= cutoff


def render_job_id(task: RenderTask) -> str:
    generation = max(0, int(task.queue_generation or 0))
    return f"render-{task.id}-g{generation}"


def invalidate_video_frame(task: RenderTask, reason: str, *, review_id: str | None = None) -> bool:
    approval = {**(task.video_approval or {}), "frame_invalidated_reason": reason}
    if review_id:
        approval["frame_rejected_review_id"] = review_id
    task.video_approval = approval
    if task.status not in QUEUED_RENDER_STATUSES:
        return False
    task.status = "PAUSED_FOR_APPROVAL"
    task.qa_feedback = reason
    task.queue_generation = int(task.queue_generation or 0) + 1
    task.intel_retry_attempt = None
    task.finished_at = utc_now()
    return True


async def sync_sku_render_status(session: AsyncSession, sku: SkuProject | None) -> str | None:
    if sku is None:
        return None
    statuses = set(await session.scalars(
        select(RenderTask.status).where(RenderTask.sku_id == sku.id).distinct()
    ))
    incoming = project_status_after_render(
        active=bool(statuses & QUEUED_RENDER_STATUSES),
        paused="PAUSED_FOR_APPROVAL" in statuses,
        failed=bool(statuses & {"FAILED", "TIMED_OUT"}),
    )
    if incoming:
        sku.status = incoming
    return incoming
