"""Revoke restored sessions and hold external writes before starting services."""

from __future__ import annotations

import asyncio
import json

from sqlalchemy import or_, select, update

from app.commerce.listing_pg import PgStore
from app.database import AsyncSessionLocal
from app.models import AuthSession, IntelReport, WorkflowRun, utc_now
from app.services.comfy_dispatch import hold_restored_render_dispatches
from app.workbench.workflow_runs import pause_restored_http_writes


async def prepare() -> dict[str, int]:
    async with AsyncSessionLocal.begin() as session:
        sessions = await session.execute(update(AuthSession).where(AuthSession.revoked_at.is_(None)).values(revoked_at=utc_now()))
        runs = await session.scalars(select(WorkflowRun).where(
            or_(WorkflowRun.status.in_(("RUNNING", "CANCELLING")),
                WorkflowRun.checkpoint_json["http_retry"].as_string().is_not(None)),
            WorkflowRun.execution_json.is_not(None),
        ).order_by(WorkflowRun.id).with_for_update())
        paused = sum(pause_restored_http_writes(run) for run in runs)
        listing_holds = await PgStore(session).hold_restored_submissions()
        render_holds = await hold_restored_render_dispatches(session)
        # The backup can precede a delivery that already reached the relay.
        digests = await session.execute(
            update(IntelReport).where(IntelReport.restore_held_at.is_(None)).values(restore_held_at=utc_now())
        )
        return {
            "sessions_revoked": sessions.rowcount,
            "http_workflows_paused": paused,
            "listing_holds": listing_holds,
            "render_holds": render_holds,
            "digest_holds": digests.rowcount,
        }


if __name__ == "__main__":
    print(json.dumps(asyncio.run(prepare())))
