"""Exercise collection jobs, snapshots and the overview against PostgreSQL."""
from __future__ import annotations

import asyncio
import uuid

from sqlalchemy import text

from app.commerce.collection_pg import PgSnapshotStore
from app.commerce.collection_service import (
    CollectionResult,
    CollectionService,
    JOB_SUCCEEDED,
    build_operating_overview,
    utc_now,
)
from app.database import AsyncSessionLocal


class FixtureCollector:
    def __init__(self, payload):
        self.payload = payload

    async def collect(self, job, *, idempotency_key):
        return CollectionResult(
            observed_at=utc_now(),
            payload=self.payload,
            source_ref="fixture://authorized-store",
        )


SALES = {
    "currency": "EUR",
    "period_start": "2026-11-01T00:00:00+00:00",
    "period_end": "2026-11-30T00:00:00+00:00",
    "rows": [
        {
            "sku": "ACCEPTANCE-SKU",
            "units": 290,
            "orders": 240,
            "gross_revenue": "5800.10",
            "refunds": "120.00",
        }
    ],
}
INVENTORY = {
    "warehouse": "acceptance",
    "rows": [
        {
            "sku": "ACCEPTANCE-SKU",
            "available": 20,
            "inbound": 12,
            "reserved": 3,
        }
    ],
}


async def main() -> None:
    workspace = f"acceptance-commerce-{uuid.uuid4().hex}"
    job_ids: list[str] = []
    try:
        for kind, payload in (("sales", SALES), ("inventory", INVENTORY)):
            async with AsyncSessionLocal() as session:
                store = PgSnapshotStore(session)
                service = CollectionService(store, FixtureCollector(payload))
                job = await service.create(
                    workspace_id=workspace,
                    requested_by="acceptance-editor",
                    platform="ozon",
                    store_ref="acceptance-store",
                    kind=kind,
                    idempotency_key=f"acceptance-{kind}",
                )
                job_ids.append(job.id)
                claimed = await service.claim(job.id)
                assert claimed is not None
                completed = await service.execute_claimed(claimed)
                assert completed.status == JOB_SUCCEEDED

        async with AsyncSessionLocal() as session:
            store = PgSnapshotStore(session)
            sales = await store.latest_snapshot(
                workspace, "ozon", "acceptance-store", "sales"
            )
            inventory = await store.latest_snapshot(
                workspace, "ozon", "acceptance-store", "inventory"
            )
            overview = build_operating_overview(sales, inventory)
            assert overview["status"] == "READY"
            assert overview["totals"]["net_revenue"] == "5680.10"
            assert overview["items"][0]["available"] == 20
            print(
                "commerce collection acceptance passed:",
                {
                    "jobs": len(job_ids),
                    "net_revenue": overview["totals"]["net_revenue"],
                    "sku": overview["items"][0]["sku"],
                    "marketplace_writes": overview["marketplace_writes"],
                },
            )
    finally:
        async with AsyncSessionLocal() as session:
            await session.execute(
                text("DELETE FROM commerce_snapshot WHERE workspace_id = :workspace"),
                {"workspace": workspace},
            )
            await session.execute(
                text("DELETE FROM collection_job WHERE workspace_id = :workspace"),
                {"workspace": workspace},
            )
            await session.commit()


if __name__ == "__main__":
    asyncio.run(main())
