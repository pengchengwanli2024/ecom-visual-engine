"""Keep unresolved ComfyUI submissions from being sent twice after a crash."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Protocol

from sqlalchemy import delete, exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import AsyncSessionLocal
from app.models import ComfyRenderDispatch, RenderTask, SkuProject, utc_now
from app.services.task_control import QUEUED_RENDER_STATUSES, stale_render_heartbeat, sync_sku_render_status

logger = logging.getLogger(__name__)
RECHECK_INTERVAL = timedelta(seconds=30)
UNRESOLVED_RENDER_DETAIL = "远端渲染结果待核对，暂不能重跑"
UNRESOLVED_COMFY_DISPATCH = exists().where(ComfyRenderDispatch.task_id == RenderTask.id)


async def has_unresolved_dispatch(session: AsyncSession, task_id: str) -> bool:
    return await session.get(ComfyRenderDispatch, task_id) is not None


async def hold_restored_render_dispatches(session: AsyncSession) -> int:
    """Freeze the copied remote receipts before starting the restored worker."""
    restored_at = utc_now()
    marked = await session.execute(
        update(ComfyRenderDispatch)
        .where(ComfyRenderDispatch.restore_held_at.is_(None))
        .values(restore_held_at=restored_at)
    )
    if not marked.rowcount:
        return 0
    affected = set(await session.scalars(
        update(RenderTask)
        .where(
            RenderTask.status.in_(QUEUED_RENDER_STATUSES),
            exists().where(
                ComfyRenderDispatch.task_id == RenderTask.id,
                ComfyRenderDispatch.queue_generation == RenderTask.queue_generation,
                ComfyRenderDispatch.restore_held_at == restored_at,
            ),
        )
        .values(
            status="TIMED_OUT",
            qa_feedback="备份恢复已暂停此任务，请核对原渲染服务回执",
            finished_at=restored_at,
        )
        .returning(RenderTask.sku_id)
    ))
    if affected:
        for sku in await session.scalars(select(SkuProject).where(SkuProject.id.in_(affected))):
            await sync_sku_render_status(session, sku)
    return marked.rowcount


class DispatchRecoveryClient(Protocol):
    base_url: str

    async def reconcile_dispatch(self, dispatch: ComfyDispatch, run_id: str | None) -> None: ...


def origin_digest(base_url: str) -> str:
    return hashlib.sha256(base_url.encode()).hexdigest()


@dataclass(frozen=True)
class ComfyDispatch:
    task_id: str
    generation: int
    client_id: str = field(default_factory=lambda: str(uuid.uuid4()))

    async def begin(self, base_url: str) -> bool:
        async with AsyncSessionLocal.begin() as session:
            task = await session.get(RenderTask, self.task_id, with_for_update=True)
            if (
                task is None or task.queue_generation != self.generation
                or task.status != "RENDERING" or task.cancel_requested_at
                or await session.get(ComfyRenderDispatch, self.task_id)
            ):
                return False
            session.add(ComfyRenderDispatch(
                task_id=self.task_id,
                queue_generation=self.generation,
                client_id=self.client_id,
                origin_sha256=origin_digest(base_url),
                next_check_at=utc_now() + RECHECK_INTERVAL,
            ))
            return True

    async def accepted(self, prompt_id: str) -> None:
        async with AsyncSessionLocal.begin() as session:
            await session.execute(update(ComfyRenderDispatch).where(
                ComfyRenderDispatch.task_id == self.task_id,
                ComfyRenderDispatch.client_id == self.client_id,
            ).values(prompt_id=prompt_id))

    async def clear(self) -> None:
        async with AsyncSessionLocal.begin() as session:
            await session.execute(delete(ComfyRenderDispatch).where(
                ComfyRenderDispatch.task_id == self.task_id,
                ComfyRenderDispatch.client_id == self.client_id,
            ))


async def reconcile_comfy_dispatches(
    client: DispatchRecoveryClient, stale_before: datetime, *, origin: str | None = None,
) -> None:
    """Claim a bounded batch, then query the renderer outside the database transaction."""
    now = utc_now()
    async with AsyncSessionLocal.begin() as session:
        due = list(await session.scalars(select(ComfyRenderDispatch).outerjoin(
            RenderTask, RenderTask.id == ComfyRenderDispatch.task_id,
        ).where(
            ComfyRenderDispatch.origin_sha256 == origin_digest(origin or client.base_url),
            ComfyRenderDispatch.restore_held_at.is_(None),
            ComfyRenderDispatch.next_check_at <= now,
            or_(
                RenderTask.id.is_(None),
                RenderTask.queue_generation != ComfyRenderDispatch.queue_generation,
                RenderTask.status != "RENDERING",
                stale_render_heartbeat(stale_before),
            ),
        ).order_by(ComfyRenderDispatch.next_check_at).limit(10).with_for_update(
            of=ComfyRenderDispatch, skip_locked=True,
        )))
        for row in due:
            row.next_check_at = now + RECHECK_INTERVAL

    async def reconcile(row: ComfyRenderDispatch) -> None:
        dispatch = ComfyDispatch(row.task_id, row.queue_generation, row.client_id)
        try:
            await client.reconcile_dispatch(dispatch, row.prompt_id)
        except Exception as exc:
            logger.warning("Unable to reconcile ComfyUI dispatch for task %s (%s)", row.task_id, type(exc).__name__)

    await asyncio.gather(*(reconcile(row) for row in due))
