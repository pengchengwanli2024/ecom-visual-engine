"""UNKNOWN release resolution drill against real PostgreSQL.

    DATABASE_URL=postgresql+asyncpg://... python scripts/listing_resolve_drill.py
"""
from __future__ import annotations

import asyncio
import os
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

RUN = uuid.uuid4().hex[:8]
WORKSPACE = f"workspace_resolve_{RUN}"


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"drill failed: {label}")


class UnknownPublisher:
    async def publish(self, draft, *, idempotency_key=""):
        raise RuntimeError("simulated network loss after send")


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    from sqlalchemy import delete, text

    from app.commerce.listing_pg import PgStore
    from app.commerce.listing_release import (
        STATUS_CONFIRMED,
        STATUS_REJECTED,
        STATUS_UNKNOWN,
        ListingReleaseService,
        ReleaseError,
    )
    from app.database import AsyncSessionLocal
    from app.models import Workspace, utc_now

    draft = {"sku": "R-1", "title": "Resolve drill", "price": 9.9}
    async with AsyncSessionLocal() as session:
        await session.execute(
            text("delete from listing_release_op where workspace_id = :ws"), {"ws": WORKSPACE}
        )
        await session.execute(
            text("delete from listing_release where workspace_id = :ws"), {"ws": WORKSPACE}
        )
        await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
        await session.commit()
        session.add(Workspace(id=WORKSPACE, name="resolve drill", slug=f"resolve-{RUN}",
                              created_at=utc_now()))
        await session.commit()

        svc = ListingReleaseService(PgStore(session), UnknownPublisher())
        release = await svc.freeze(
            workspace_id=WORKSPACE, actor_id="editor-1", platform="amazon",
            store_ref="store-1", market="DE", draft=draft, idempotency_key="f1",
        )
        await svc.approve(
            WORKSPACE, release.id, actor_id="reviewer-1",
            expected_sha=release.preview_sha256, idempotency_key="a1",
        )
        submitted = await svc.submit(
            WORKSPACE, release.id, actor_id="editor-1",
            expected_sha=release.preview_sha256, payload=draft, idempotency_key="s1",
        )
        check("submit with lost response becomes UNKNOWN", submitted.status == STATUS_UNKNOWN,
              submitted.status)

        resolved = await svc.resolve(
            WORKSPACE, release.id, actor_id="reviewer-1",
            resolved_status="CONFIRMED", idempotency_key="r1",
            external_ref="ozon-item-987", note="后台已见商品",
        )
        check("resolved to CONFIRMED", resolved.status == STATUS_CONFIRMED, resolved.status)

        reloaded = await svc.refresh(WORKSPACE, release.id)
        check("external_ref persisted", reloaded.external_ref == "ozon-item-987",
              reloaded.external_ref)
        check("outcome persisted", reloaded.result.get("outcome") == "resolved_by_operator",
              str(reloaded.result.get("outcome")))
        check("no dead-end: CONFIRMED content still blocks duplicates",
              (await svc.freeze(
                  workspace_id=WORKSPACE, actor_id="editor-1", platform="amazon",
                  store_ref="store-1", market="DE", draft=draft,
                  idempotency_key="f2")).id == release.id)

        # 第二张单：走 REJECTED 路径，验证解冻后可以重新冻结
        release2 = await svc.freeze(
            workspace_id=WORKSPACE, actor_id="editor-1", platform="amazon",
            store_ref="store-2", market="DE", draft={**draft, "title": "Second"}, 
            idempotency_key="f3",
        )
        await svc.approve(
            WORKSPACE, release2.id, actor_id="reviewer-1",
            expected_sha=release2.preview_sha256, idempotency_key="a3",
        )
        await svc.submit(
            WORKSPACE, release2.id, actor_id="editor-1",
            expected_sha=release2.preview_sha256, payload={**draft, "title": "Second"},
            idempotency_key="s3",
        )
        rejected = await svc.resolve(
            WORKSPACE, release2.id, actor_id="reviewer-1",
            resolved_status="REJECTED", idempotency_key="r3",
            note="后台确认没有该商品",
        )
        check("resolved to REJECTED", rejected.status == STATUS_REJECTED, rejected.status)
        check("rejection note recorded", "后台确认" in rejected.rejection_reason,
              rejected.rejection_reason)
        again = await svc.freeze(
            workspace_id=WORKSPACE, actor_id="editor-1", platform="amazon",
            store_ref="store-2", market="DE", draft={**draft, "title": "Second"},
            idempotency_key="f4",
        )
        check("rejected release unblocks a new freeze", again.id != release2.id, again.id)

        try:
            await svc.resolve(
                WORKSPACE, release.id, actor_id="reviewer-1",
                resolved_status="REJECTED", idempotency_key="r9", note="x",
            )
        except ReleaseError as exc:
            check("non-UNKNOWN cannot be resolved twice", str(exc) == "listing_release_state_invalid",
                  str(exc))
        else:
            check("non-UNKNOWN cannot be resolved twice", False, "no error")

        await session.execute(
            text("delete from listing_release_op where workspace_id = :ws"), {"ws": WORKSPACE}
        )
        await session.execute(
            text("delete from listing_release where workspace_id = :ws"), {"ws": WORKSPACE}
        )
        await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
        await session.commit()
        print("CLEANUP done")
    print("RESOLVE DRILL OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
