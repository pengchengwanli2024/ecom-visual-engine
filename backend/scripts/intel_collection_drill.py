"""Collection advice drill: informational vs actionable (needs PostgreSQL).

Two different states need two different answers:
- RUNNING with an expired lease  -> the recovery cron owns it; advice is informational;
- FAILED / UNKNOWN under max attempts -> a one-click retry through the existing
  explicit-retry path, idempotent by construction.

    DATABASE_URL=postgresql+asyncpg://... python scripts/intel_collection_drill.py
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import uuid
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

RUN = uuid.uuid4().hex[:8]
WORKSPACE = f"workspace_collection_drill_{RUN}"
FAILED_JOB = f"job_failed_{RUN}"
STUCK_JOB = f"job_stuck_{RUN}"


class RecordingArq:
    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple, dict]] = []

    async def enqueue_job(self, name, *args, **kwargs):
        self.calls.append((name, args, kwargs))
        return "queued"


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"drill failed: {label}")


async def seed(session) -> None:
    from app.models import CollectionJob, Workspace, utc_now

    now = utc_now()
    session.add(Workspace(id=WORKSPACE, name="collection drill", slug=f"collection-drill-{RUN}",
                          created_at=now))
    await session.flush()
    session.add(CollectionJob(
        id=FAILED_JOB, workspace_id=WORKSPACE, platform="ozon", store_ref="shop-1", kind="sales",
        status="FAILED", idempotency_key=f"seed-failed-{RUN}", operation_sha256="a" * 64,
        requested_by="drill", attempts=1, max_attempts=2,
        created_at=now - timedelta(hours=1), updated_at=now - timedelta(hours=1),
    ))
    session.add(CollectionJob(
        id=STUCK_JOB, workspace_id=WORKSPACE, platform="ozon", store_ref="shop-1", kind="sales",
        status="RUNNING", idempotency_key=f"seed-stuck-{RUN}", operation_sha256="b" * 64,
        requested_by="drill", attempts=1, max_attempts=2,
        lease_expires_at=now - timedelta(minutes=5),
        created_at=now - timedelta(minutes=20), updated_at=now - timedelta(minutes=20),
    ))
    await session.commit()


async def cleanup(session) -> None:
    from sqlalchemy import delete

    from app.models import CollectionJob, Workspace

    await session.execute(delete(CollectionJob).where(CollectionJob.workspace_id == WORKSPACE))
    await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
    await session.commit()


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    os.environ["COMMERCE_DATA_GATEWAY_URL"] = "https://collection-drill.example.test/snapshots"
    os.environ["COMMERCE_DATA_GATEWAY_TOKEN"] = "isolated-collection-drill-token"
    os.environ["COMMERCE_DATA_GATEWAY_SCOPES"] = json.dumps([
        {"workspace_id": WORKSPACE, "platform": "ozon", "store_ref": "shop-1"},
    ])
    from sqlalchemy import select

    from app.database import AsyncSessionLocal
    from app.intel import actions, collect
    from app.models import CollectionJob

    arq = RecordingArq()
    async with AsyncSessionLocal() as session:
        await cleanup(session)
        await seed(session)

        brief = await collect.build_brief(session, workspace_id=WORKSPACE)
        by_id = {item["id"]: item for item in brief["suggestions"]}

        stalled = by_id.get(f"collection_stalled:{STUCK_JOB}")
        check("stuck RUNNING job is reported", stalled is not None)
        check("...but as information, not an action", stalled["action"] is None, str(stalled["action"]))
        check("...at low priority", stalled["severity"] == "low", stalled["severity"])
        check("...explaining the recovery cron", "守护进程" in stalled["detail"])

        retry = by_id.get(f"collection_retry:{FAILED_JOB}")
        check("failed job offers a retry", retry is not None)
        check("action is retry_collection",
              retry["action"] == {"type": "retry_collection", "params": {"job_id": FAILED_JOB}},
              str(retry["action"]))
        check("failed job is medium priority", retry["severity"] == "medium", retry["severity"])

        applied = await collect.apply_suggestion(
            session, retry["id"], workspace_id=WORKSPACE, window_hours=24,
            arq=arq, actor_id="drill", actor_role="editor",
        )
        retry_job_id = applied["result"]["job_id"]
        check("retry produced a new job", retry_job_id != FAILED_JOB, retry_job_id)
        check("retry was enqueued", applied["result"]["enqueued"] is True)
        check("arq got execute_collection_job", arq.calls and arq.calls[0][0] == "execute_collection_job",
              str([call[0] for call in arq.calls]))

        created = (await session.execute(
            select(CollectionJob).where(CollectionJob.id == retry_job_id)
        )).scalar_one()
        check("new job records retry_of", created.retry_of == FAILED_JOB, str(created.retry_of))
        check("new job is QUEUED", created.status == "QUEUED", created.status)
        check("idempotency key is derived from the job",
              created.idempotency_key == f"intel-retry-{FAILED_JOB}", created.idempotency_key)

        original = (await session.execute(
            select(CollectionJob).where(CollectionJob.id == FAILED_JOB)
        )).scalar_one()
        await session.refresh(original)
        check("original job is untouched", original.status == "FAILED", original.status)

        try:
            await collect.apply_suggestion(
                session, retry["id"], workspace_id=WORKSPACE, window_hours=24,
                arq=arq, actor_id="drill", actor_role="editor",
            )
        except actions.ActionError as exc:
            check("already applied advice is stale", exc.status == 409 and len(arq.calls) == 1)
        else:
            check("already applied advice is stale", False)
        effect = await collect.effect_report(session, workspace_id=WORKSPACE)
        check("pending retry is counted once", effect["totals"]["applies"] == 1 and effect["totals"]["in_flight"] == 1)
        rows = (await session.execute(
            select(CollectionJob).where(CollectionJob.workspace_id == WORKSPACE)
        )).scalars().all()
        check("exactly three jobs exist", len(rows) == 3, str(len(rows)))

        await cleanup(session)
        print("CLEANUP done")
    print("COLLECTION DRILL OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
