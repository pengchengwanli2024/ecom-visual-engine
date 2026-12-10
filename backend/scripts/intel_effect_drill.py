"""Effect-driven rule demotion drill (needs PostgreSQL).

Repeats the same failing task through five advice applications. A rule that keeps
getting applied and keeps recovering nothing must lose priority instead of being
trusted forever; once a retry finally succeeds, the demotion lifts.

    DATABASE_URL=postgresql+asyncpg://... python scripts/intel_effect_drill.py
"""
from __future__ import annotations

import asyncio
import os
import sys
import uuid
from datetime import timedelta
from pathlib import Path

from redis.exceptions import ConnectionError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# audit_events is append-only, so every run gets its own workspace: a rerun must
# start from "no execution history", not inherit the previous drill's applies.
RUN = uuid.uuid4().hex[:8]
WORKSPACE = f"workspace_intel_drill_{RUN}"
SKU = f"sku_intel_drill_{RUN}"
TASK = f"task_intel_drill_{RUN}"
TASK2 = f"task_intel_drill_b_{RUN}"


class NoopArq:
    def __init__(self) -> None:
        self.jobs = 0
        self.offline = False

    async def enqueue_job(self, name, *args, **kwargs):
        self.jobs += 1
        if self.offline:
            raise ConnectionError("isolated fixture stopped accepting enqueue requests")
        return None


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"drill failed: {label}")


async def seed(session) -> None:
    from app.models import RenderTask, SkuProject, Workspace, utc_now

    now = utc_now()
    if await session.get(Workspace, WORKSPACE) is None:
        session.add(Workspace(id=WORKSPACE, name="intel drill", slug=f"intel-drill-{RUN}", created_at=now))
        await session.flush()
    session.add(SkuProject(id=SKU, workspace_id=WORKSPACE, sku_code="DRILL-1",
                           product_name="Drill 围巾", source_images=["/a.png"], status="DRAFT",
                           created_at=now))
    for task_id, node in ((TASK, "n1"), (TASK2, "n2")):
        session.add(RenderTask(id=task_id, sku_id=SKU, node_id=node, task_type="main",
                               workflow_key="wf_h3_t2i", prompt_payload={}, status="FAILED",
                               qa_score=7.48, qa_feedback="顶部留白被占", output_url="/media/x.png",
                               updated_at=now - timedelta(minutes=30),
                               started_at=now - timedelta(minutes=30),
                               finished_at=now - timedelta(minutes=20)))
    await session.commit()


async def cleanup(session) -> None:
    from sqlalchemy import delete

    from app.models import IntelReport, RenderTask, SkuProject, Workspace

    await session.execute(delete(IntelReport).where(IntelReport.workspace_id == WORKSPACE))
    await session.execute(delete(RenderTask).where(RenderTask.sku_id == SKU))
    await session.execute(delete(SkuProject).where(SkuProject.id == SKU))
    await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
    await session.commit()


def severity_of(brief, rule):
    return next(item["severity"] for item in brief["suggestions"] if item["rule"] == rule)


def detail_of(brief, rule):
    return next(item["detail"] for item in brief["suggestions"] if item["rule"] == rule)


async def reset_to_failed(session, *task_ids: str, score: float = 7.48) -> None:
    from app.models import RenderTask, utc_now

    for task_id in task_ids or (TASK, TASK2):
        task = await session.get(RenderTask, task_id)
        task.status = "FAILED"
        task.qa_score = score
        task.finished_at = utc_now()
    await session.commit()


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    from app.database import AsyncSessionLocal
    from app.intel import collect

    arq = NoopArq()
    async with AsyncSessionLocal() as session:
        await cleanup(session)
        await seed(session)

        brief = await collect.build_brief(session, workspace_id=WORKSPACE)
        check("a fresh near-miss rule is high priority", severity_of(brief, "near_miss") == "high")

        for attempt in range(5):
            await collect.apply_suggestion(
                session, f"near_miss:{SKU}", workspace_id=WORKSPACE, window_hours=24,
                arq=arq, actor_id="drill", actor_role="editor",
            )
            if attempt < 4:
                await reset_to_failed(session)
        await reset_to_failed(session)

        effect = await collect.effect_report(session, workspace_id=WORKSPACE, days=30)
        check("five applications recorded", effect["totals"]["applies"] == 5,
              str(effect["totals"]))
        check("nothing recovered yet", effect["totals"]["recovered"] == 0)
        check("recovery rate is zero", effect["totals"]["recovery_rate"] == 0.0)

        brief = await collect.build_brief(session, workspace_id=WORKSPACE)
        check("useless rule is demoted to medium", severity_of(brief, "near_miss") == "medium",
              severity_of(brief, "near_miss"))
        check("demotion explains itself", "已自动降低优先级" in detail_of(brief, "near_miss"),
              detail_of(brief, "near_miss")[-40:])
        near = next(item for item in brief["suggestions"] if item["rule"] == "near_miss")
        check("action is kept, only priority drops", near["action"]["type"] == "retry_tasks")

        # A new attempt can lift the demotion without reclassifying old failures.
        from app.models import RenderTask, utc_now

        arq.offline = True
        delayed = await collect.apply_suggestion(
            session, f"near_miss:{SKU}", workspace_id=WORKSPACE, window_hours=24,
            arq=arq, actor_id="drill", actor_role="editor",
        )
        check("failed enqueue preserves attempts for queue recovery", delayed["result"]["pending_dispatch"] == 2)
        waiting = await collect.effect_report(session, workspace_id=WORKSPACE, days=30)
        check("deferred attempts appear once and stay in flight", waiting["totals"]["in_flight"] == 2)
        await reset_to_failed(session, TASK)
        recovered = await session.get(RenderTask, TASK2)
        recovered.status = "COMPLETED"
        recovered.qa_score = 8.4
        recovered.finished_at = utc_now()
        await session.commit()

        effect = await collect.effect_report(session, workspace_id=WORKSPACE, days=30)
        check("a recovery preserves the eleven previous failures",
              effect["totals"]["recovered"] == 1 and effect["totals"]["failed"] == 11, str(effect["totals"]))

        brief = await collect.build_brief(session, workspace_id=WORKSPACE)
        check("a recovery restores priority", severity_of(brief, "near_miss") == "high",
              severity_of(brief, "near_miss"))

        await session.delete(recovered)
        await session.commit()
        after_delete = await collect.effect_report(session, workspace_id=WORKSPACE, days=30)
        check("recorded results survive deleting the render task", after_delete["totals"] == effect["totals"])

        await cleanup(session)
        print("CLEANUP done")
    print("DRILL OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
