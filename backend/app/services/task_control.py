"""Shared constants and queue identity for render task control."""

from __future__ import annotations

from app.models import RenderTask

ACTIVE_RENDER_STATUSES = {"PENDING", "RENDERING", "QA_CHECK", "PAUSED_FOR_APPROVAL"}
TERMINAL_RENDER_STATUSES = {"COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"}


def render_job_id(task: RenderTask) -> str:
    generation = max(0, int(task.queue_generation or 0))
    return f"render-{task.id}-g{generation}"
