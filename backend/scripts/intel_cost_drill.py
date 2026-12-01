"""Cost profile -> margin advice drill (needs PostgreSQL).

Entering price/cost on a SKU must produce a margin suggestion, clearing it must
fall back to "no cost entered", and invalid numbers must be refused instead of
stored. All three go through the real API handlers and the real brief.

    DATABASE_URL=postgresql+asyncpg://... python scripts/intel_cost_drill.py
"""
from __future__ import annotations

import asyncio
import os
import sys
import uuid
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

RUN = uuid.uuid4().hex[:8]
WORKSPACE = f"workspace_cost_drill_{RUN}"
SKU = f"sku_cost_drill_{RUN}"


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"drill failed: {label}")


async def seed(session) -> None:
    from app.models import RenderTask, SkuProject, Workspace, utc_now

    now = utc_now()
    session.add(Workspace(id=WORKSPACE, name="cost drill", slug=f"cost-drill-{RUN}", created_at=now))
    await session.flush()
    session.add(SkuProject(id=SKU, workspace_id=WORKSPACE, sku_code="COST-1",
                           product_name="Cost Drill 围巾", source_images=["/a.png"],
                           status="DRAFT", created_at=now))
    session.add(RenderTask(id=f"task_{RUN}", sku_id=SKU, node_id="n1", task_type="main",
                           workflow_key="wf_h3_t2i", prompt_payload={}, status="COMPLETED",
                           qa_score=8.0, output_url="/media/x.png",
                           updated_at=now - timedelta(minutes=20),
                           started_at=now - timedelta(minutes=20),
                           finished_at=now - timedelta(minutes=10)))
    await session.commit()


async def cleanup(session) -> None:
    from sqlalchemy import delete

    from app.models import RenderTask, SkuProject, Workspace

    await session.execute(delete(RenderTask).where(RenderTask.sku_id == SKU))
    await session.execute(delete(SkuProject).where(SkuProject.id == SKU))
    await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
    await session.commit()


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    from fastapi import HTTPException

    from app.commerce.routes import UnitEconomicsBody, delete_sku_cost, put_sku_cost
    from app.database import AsyncSessionLocal
    from app.intel import collect
    from app.workbench.workspaces import reset_workspace_context, set_workspace_context

    tokens = set_workspace_context("drill", WORKSPACE, "editor")
    try:
        async with AsyncSessionLocal() as session:
            await cleanup(session)
            await seed(session)

            brief = await collect.build_brief(session, workspace_id=WORKSPACE)
            by_id = {item["id"]: item for item in brief["suggestions"]}
            check("without a cost profile the brief says so", "cost_not_configured" in by_id,
                  str(sorted(by_id)))

            saved = await put_sku_cost(
                SKU,
                UnitEconomicsBody(
                    currency="EUR", price=10.0, purchase_cost=9.0,
                    domestic_shipping=0.0, packaging=0.0, fulfillment_cost=0.0,
                    electronic_fee=0.0, commission_rate=0.3, payment_rate=0.0,
                    return_rate=0.0, ad_rate=0.0,
                ),
                session,
            )
            check("profile saved and computed", saved["economics"]["status"] == "CALCULATED",
                  str(saved["economics"]["status"]))
            check("negative contribution detected", saved["economics"]["contribution"] < 0,
                  str(saved["economics"]["contribution"]))

            brief = await collect.build_brief(session, workspace_id=WORKSPACE)
            by_id = {item["id"]: item for item in brief["suggestions"]}
            margin = by_id.get(f"low_margin:{SKU}")
            check("margin advice appears", margin is not None, str(sorted(by_id)))
            check("negative margin is high priority", margin["severity"] == "high",
                  margin["severity"])
            check("advice carries price and rate",
                  margin["evidence"]["price"] == 10.0 and margin["evidence"]["contribution_rate"] < 0,
                  str(margin["evidence"]))

            try:
                await put_sku_cost(
                    SKU,
                    UnitEconomicsBody(currency="EUR", price=-1.0, purchase_cost=1.0),
                    session,
                )
            except HTTPException as exc:
                check("invalid numbers are refused", exc.status_code == 400, str(exc.status_code))
            else:
                check("invalid numbers are refused", False, "no error raised")

            removed = await delete_sku_cost(SKU, session)
            check("profile can be cleared", removed["deleted"] is True)
            brief = await collect.build_brief(session, workspace_id=WORKSPACE)
            by_id = {item["id"]: item for item in brief["suggestions"]}
            check("cleared profile falls back to not-configured",
                  "cost_not_configured" in by_id and f"low_margin:{SKU}" not in by_id,
                  str(sorted(by_id)))

            await cleanup(session)
            print("CLEANUP done")
    finally:
        reset_workspace_context(tokens)
    print("COST DRILL OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
