"""Cost CSV import/export drill against real PostgreSQL.

    DATABASE_URL=postgresql+asyncpg://... python scripts/intel_cost_csv_drill.py
"""
from __future__ import annotations

import asyncio
import os
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

RUN = uuid.uuid4().hex[:8]
WORKSPACE = f"workspace_csv_drill_{RUN}"
SKU_A = f"sku_csv_a_{RUN}"
SKU_B = f"sku_csv_b_{RUN}"


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"drill failed: {label}")


async def seed(session) -> None:
    from app.models import SkuProject, Workspace, utc_now

    now = utc_now()
    session.add(Workspace(id=WORKSPACE, name="csv drill", slug=f"csv-drill-{RUN}", created_at=now))
    await session.flush()
    for sku_id, code in ((SKU_A, f"CSV-A-{RUN}"), (SKU_B, f"CSV-B-{RUN}")):
        session.add(SkuProject(id=sku_id, workspace_id=WORKSPACE, sku_code=code,
                               product_name=f"Product {code}", source_images=["/a.png"],
                               status="DRAFT", created_at=now))
    await session.commit()


async def cleanup(session) -> None:
    from sqlalchemy import delete

    from app.models import SkuProject, Workspace

    await session.execute(delete(SkuProject).where(SkuProject.workspace_id == WORKSPACE))
    await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
    await session.commit()


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    from app.commerce.routes import CostCsvBody, export_sku_costs, import_sku_costs
    from app.database import AsyncSessionLocal
    from app.workbench.workspaces import reset_workspace_context, set_workspace_context

    tokens = set_workspace_context("drill", WORKSPACE, "editor")
    try:
        async with AsyncSessionLocal() as session:
            await cleanup(session)
            await seed(session)

            exported = await export_sku_costs(session)
            text = exported.body.decode("utf-8")
            check("export has header", text.splitlines()[0].startswith("sku_code,currency,price"),
                  text.splitlines()[0][:40])
            check("export lists both SKUs",
                  f"CSV-A-{RUN}" in text and f"CSV-B-{RUN}" in text)

            csv_body = (
                "sku_code,currency,price,purchase_cost,commission_rate\n"
                f"CSV-A-{RUN},EUR,19.9,8,0.15\n"
                f"CSV-B-{RUN},EUR,-5,8,0.15\n"
                f"CSV-MISSING-{RUN},EUR,10,5,0.1\n"
            )
            result = await import_sku_costs(CostCsvBody(csv=csv_body), session)
            check("one row applied", result["applied"] == 1, str(result["applied"]))
            errors = {row["sku_code"]: row["error"] for row in result["rows"]}
            check("bad price reported", errors[f"CSV-B-{RUN}"] == "invalid_price", str(errors))
            check("unknown sku reported", errors[f"CSV-MISSING-{RUN}"] == "sku_not_found")

            exported = await export_sku_costs(session)
            text = exported.body.decode("utf-8")
            line = next(line for line in text.splitlines() if line.startswith(f"CSV-A-{RUN}"))
            check("applied profile shows up in export", "19.9" in line, line)

            from fastapi import HTTPException
            try:
                await import_sku_costs(CostCsvBody(csv="sku_code,prise\nX,1\n"), session)
            except HTTPException as exc:
                check("bad header is a 400", exc.status_code == 400)
            else:
                check("bad header is a 400", False, "no error")

            await cleanup(session)
            print("CLEANUP done")
    finally:
        reset_workspace_context(tokens)
    print("COST CSV DRILL OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
