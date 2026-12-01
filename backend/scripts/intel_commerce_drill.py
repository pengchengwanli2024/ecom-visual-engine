"""Commerce-domain advice drill (needs PostgreSQL).

Feeds real commerce snapshot rows through the brief and checks that stock advice
is derived from data, that a stale snapshot is called stale, and that "no data"
is reported as no data instead of invented stock.

    DATABASE_URL=postgresql+asyncpg://... python scripts/intel_commerce_drill.py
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
WORKSPACE = f"workspace_commerce_drill_{RUN}"


def check(label: str, condition: bool, detail: str = "") -> None:
    print(("PASS  " if condition else "FAIL  ") + label + (f"  [{detail}]" if detail else ""))
    if not condition:
        raise SystemExit(f"drill failed: {label}")


def _payloads(now):
    from app.commerce.collection_service import validate_snapshot

    period_end = now
    period_start = now - timedelta(days=10)
    sales = validate_snapshot("sales", {
        "currency": "EUR",
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "rows": [
            {"sku": "SKU-A", "units": 10, "orders": 5, "gross_revenue": "199.00", "refunds": "0.00"},
            {"sku": "SKU-B", "units": 100, "orders": 40, "gross_revenue": "999.00", "refunds": "9.00"},
        ],
    })
    inventory = validate_snapshot("inventory", {
        "warehouse": "main",
        "rows": [
            {"sku": "SKU-A", "available": 0, "inbound": 0, "reserved": 0},
            {"sku": "SKU-B", "available": 30, "inbound": 0, "reserved": 0},
        ],
    })
    return sales, inventory


async def seed(session, *, observed_hours_ago: float = 1.0) -> None:
    from app.models import CommerceSnapshot, Workspace, utc_now

    now = utc_now()
    sales, inventory = _payloads(now)
    observed = now - timedelta(hours=observed_hours_ago)
    session.add(Workspace(id=WORKSPACE, name="commerce drill", slug=f"commerce-drill-{RUN}",
                          created_at=now))
    await session.flush()
    for kind, payload in (("sales", sales), ("inventory", inventory)):
        session.add(CommerceSnapshot(
            id=f"{kind}_{RUN}", workspace_id=WORKSPACE, platform="ozon", store_ref="shop-1",
            kind=kind, observed_at=observed, source_ref="drill", source_sha256="c" * 64,
            payload_json=json.dumps(payload, ensure_ascii=False), created_by="drill",
            created_at=now,
        ))
    await session.commit()


async def cleanup(session) -> None:
    from sqlalchemy import delete

    from app.models import CommerceSnapshot, Workspace

    await session.execute(delete(CommerceSnapshot).where(CommerceSnapshot.workspace_id == WORKSPACE))
    await session.execute(delete(Workspace).where(Workspace.id == WORKSPACE))
    await session.commit()


async def main() -> int:
    if "DATABASE_URL" not in os.environ:
        print("DATABASE_URL is required (point it at a throwaway database)")
        return 2
    from app.database import AsyncSessionLocal
    from app.intel import collect

    async with AsyncSessionLocal() as session:
        await cleanup(session)

        # 1) no snapshots at all
        brief = await collect.build_brief(session, workspace_id=WORKSPACE)
        by_id = {item["id"]: item for item in brief["suggestions"]}
        check("no data is reported as not connected", "commerce_not_connected" in by_id,
              str(sorted(by_id)))
        check("...and the brief carries a HOLD commerce block",
              (brief.get("commerce") or {}).get("status") == "HOLD",
              str(brief.get("commerce")))

        # 2) fresh snapshots
        await seed(session)
        brief = await collect.build_brief(session, workspace_id=WORKSPACE)
        by_id = {item["id"]: item for item in brief["suggestions"]}
        check("commerce block is READY", (brief.get("commerce") or {}).get("status") == "READY",
              str(brief.get("commerce")))
        check("out-of-stock becomes a high suggestion",
              by_id.get("stock_out:SKU-A", {}).get("severity") == "high",
              str(by_id.get("stock_out:SKU-A")))
        check("low cover becomes a medium suggestion",
              by_id.get("low_cover:SKU-B", {}).get("severity") == "medium",
              str(by_id.get("low_cover:SKU-B")))
        check("advice never auto-executes purchasing",
              all(item["action"] is None for item in brief["suggestions"]
                  if item["rule"] in {"stock_out", "low_cover", "inventory_incomplete"}))
        summary = brief.get("commerce") or {}
        check("summary counts are derived from rows",
              summary.get("out_of_stock") == 1 and summary.get("low_cover") == 1, str(summary))

        # 3) snapshots older than 24h
        await cleanup(session)
        await seed(session, observed_hours_ago=30)
        brief = await collect.build_brief(session, workspace_id=WORKSPACE)
        by_id = {item["id"]: item for item in brief["suggestions"]}
        check("stale snapshot is flagged", "commerce_snapshot_stale" in by_id, str(sorted(by_id)))
        check("...and no stock claim is made from stale data",
              not [key for key in by_id if key.startswith(("stock_out:", "low_cover:"))],
              str(sorted(by_id)))
        check("commerce block stays HOLD", (brief.get("commerce") or {}).get("status") == "HOLD")

        await cleanup(session)
        print("CLEANUP done")
    print("COMMERCE DRILL OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
