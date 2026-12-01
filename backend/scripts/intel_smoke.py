"""End-to-end smoke for the operations intelligence layer (needs PostgreSQL).

Seeds a throwaway workspace, asks for a brief, applies the near-miss advice,
checks the task really went back to PENDING, writes a report and verifies the
second apply is refused as stale. Then removes everything it created.

    DATABASE_URL=postgresql+asyncpg://... python scripts/intel_smoke.py
"""
from __future__ import annotations

import asyncio
import os
import sys
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

WORKSPACE = "workspace_intel_smoke"
SKU = "sku_intel_smoke"


class RecordingArq:
    """Minimal stand-in for the ARQ pool: records enqueued jobs."""

    def __init__(self) -> None:
        self.jobs: list[tuple[str, str]] = []

    async def enqueue_job(self, name: str, *args, **kwargs):
        self.jobs.append((name, str(args[0]) if args else ""))
        return None


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"smoke failed: {label}")


async def seed(session) -> None:
    from app.models import (
        CollectionJob,
        ListingRelease,
        RenderTask,
        SkuProject,
        Workspace,
        utc_now,
    )

    now = utc_now()
    if await session.get(Workspace, WORKSPACE) is None:
        session.add(Workspace(id=WORKSPACE, name="intel smoke", slug="intel-smoke", created_at=now))
        await session.flush()  # SkuProject has no relationship(), so order explicitly
    sku = SkuProject(
        id=SKU, workspace_id=WORKSPACE, sku_code="SMOKE-1", product_name="Smoke 围巾",
        source_images=[], status="DRAFT", created_at=now,
    )
    session.add(sku)
    tasks = [
        RenderTask(id="t_done", sku_id=SKU, node_id="n1", task_type="main", workflow_key="wf_h3_t2i",
                   prompt_payload={}, status="COMPLETED", qa_score=8.6, output_url="/media/a.png",
                   updated_at=now - timedelta(minutes=25), started_at=now - timedelta(minutes=24),
                   heartbeat_at=now - timedelta(minutes=23), finished_at=now - timedelta(minutes=20)),
        RenderTask(id="t_near", sku_id=SKU, node_id="n2", task_type="scene", workflow_key="wf_h3_t2i",
                   prompt_payload={}, status="FAILED", qa_score=7.48, qa_feedback="顶部留白被占",
                   output_url="/media/b.png", updated_at=now - timedelta(minutes=55),
                   started_at=now - timedelta(minutes=54), finished_at=now - timedelta(minutes=50)),
        RenderTask(id="t_hard", sku_id=SKU, node_id="n3", task_type="detail", workflow_key="wf_h3_t2i",
                   prompt_payload={}, status="FAILED", qa_score=6.2, qa_feedback="光影偏暗",
                   output_url="/media/c.png", updated_at=now - timedelta(minutes=85),
                   started_at=now - timedelta(minutes=84), finished_at=now - timedelta(minutes=80)),
        RenderTask(id="t_pending", sku_id=SKU, node_id="n4", task_type="video", workflow_key="wf_i2v_video",
                   prompt_payload={}, status="PENDING", updated_at=now - timedelta(minutes=45)),
    ]
    session.add_all(tasks)
    session.add(ListingRelease(
        id="rel_smoke", workspace_id=WORKSPACE, platform="ozon", store_ref="shop-1", market="RU",
        status="FROZEN", frozen_json="{}", preview_sha256="0" * 64, freeze_key="k1",
        created_by="smoke", created_at=now - timedelta(hours=30), updated_at=now - timedelta(hours=30),
    ))
    session.add(CollectionJob(
        id="col_smoke", workspace_id=WORKSPACE, platform="ozon", store_ref="shop-1", kind="sales",
        status="RUNNING", idempotency_key="i1", operation_sha256="1" * 64, requested_by="smoke",
        lease_expires_at=now - timedelta(minutes=5), created_at=now - timedelta(minutes=20),
    ))
    await session.commit()


async def cleanup(session) -> None:
    from sqlalchemy import delete

    from app.models import (
        CollectionJob,
        IntelReport,
        ListingRelease,
        RenderTask,
        SkuProject,
        Workspace,
    )

    # audit_events is append-only by DB trigger: never try to delete it here.
    await session.execute(delete(IntelReport).where(IntelReport.workspace_id == WORKSPACE))
    await session.execute(delete(CollectionJob).where(CollectionJob.workspace_id == WORKSPACE))
    await session.execute(delete(ListingRelease).where(ListingRelease.workspace_id == WORKSPACE))
    await session.execute(delete(RenderTask).where(RenderTask.sku_id == SKU))
    await session.execute(delete(SkuProject).where(SkuProject.id == SKU))
    await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
    await session.commit()


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    from sqlalchemy import select

    from app.database import AsyncSessionLocal
    from app.intel import actions, collect
    from app.models import AuditEvent, IntelReport, RenderTask

    arq = RecordingArq()
    async with AsyncSessionLocal() as session:
        await cleanup(session)
        await seed(session)

        brief = await collect.build_brief(session, workspace_id=WORKSPACE, window_hours=24)
        check("brief counts completed", brief["throughput"]["completed"] == 1, str(brief["throughput"]))
        check("brief counts failed", brief["throughput"]["failed"] == 2)
        check("queue sees the stalled pending task", brief["queue"]["stalled"] == 1)
        check("quality near miss counted", brief["quality"]["near_miss"] == 1)
        check("below threshold counts scored failures", brief["quality"]["below_threshold"] == 2)
        check("data gap: sku without source images",
              brief["data_gaps"]["skus_without_source_images"] == 1)
        rules = {item["rule"] for item in brief["suggestions"]}
        for expected in ("near_miss", "retry_failed", "missing_source_images", "stalled_queue",
                         "stale_frozen_release", "collection_stalled"):
            check(f"advice rule {expected}", expected in rules, ",".join(sorted(rules)))

        async def audit_count() -> int:
            rows = (await session.execute(
                select(AuditEvent).where(AuditEvent.workspace_id == WORKSPACE,
                                         AuditEvent.action == "INTEL_APPLY")
            )).scalars().all()
            return len(rows)

        audit_before = await audit_count()
        applied = await collect.apply_suggestion(
            session, f"near_miss:{SKU}", workspace_id=WORKSPACE, window_hours=24,
            arq=arq, actor_id="smoke-user", actor_role="editor",
        )
        check("apply retried exactly the near-miss task", applied["result"]["retried"] == ["t_near"],
              str(applied["result"]))
        check("arq got one execute_render_task", arq.jobs and arq.jobs[0][0] == "execute_render_task",
              str(arq.jobs))
        revived = (await session.execute(select(RenderTask).where(RenderTask.id == "t_near"))).scalar_one()
        await session.refresh(revived)
        check("task went back to PENDING", revived.status == "PENDING", revived.status)
        check("queue generation advanced", int(revived.queue_generation or 0) >= 1)
        audit_after = await audit_count()
        check("business audit row written once", audit_after - audit_before == 1,
              f"{audit_before} -> {audit_after}")

        try:
            await collect.apply_suggestion(
                session, f"near_miss:{SKU}", workspace_id=WORKSPACE, window_hours=24,
                arq=arq, actor_id="smoke-user", actor_role="editor",
            )
        except actions.ActionError as exc:
            check("second apply refused as stale", exc.status == 409 and exc.code == "intel_suggestion_stale",
                  exc.code)
        else:
            check("second apply refused as stale", False, "no error raised")

        report = await collect.create_report(session, workspace_id=WORKSPACE, window_hours=24,
                                             created_by="smoke")
        check("report persisted with markdown", report.markdown.startswith("# 运营简报"))
        reports = await collect.list_reports(session, workspace_id=WORKSPACE, limit=10)
        check("report listed", len(reports) == 1)
        stored = (await session.execute(
            select(IntelReport).where(IntelReport.workspace_id == WORKSPACE)
        )).scalars().all()
        check("report row in table", len(stored) == 1)

        await cleanup(session)
        print("CLEANUP done")
    print("SMOKE OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))