"""Check snapshot time guards and legacy data selection with PostgreSQL and HTTPS."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import delete, func, select

from app.commerce import collection_routes as routes
from app.commerce.collection_pg import PgSnapshotStore
from app.commerce.collection_scope import CollectionScope
from app.commerce.collection_service import CollectionService, HTTPCollector, Snapshot, digest, utc_now
from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.intel.advisor import _commerce_suggestions
from app.intel.collect import load_commerce_overview
from app.models import CollectionJob, CommerceSnapshot
from scripts.listing_submission_acceptance import loopback_https, request_json


async def main() -> None:
    settings = get_settings()
    if settings.app_env != "development":
        raise SystemExit("Run this drill only in the isolated development Compose project.")
    workspace = f"snapshot-time-test-{uuid4().hex[:12]}"
    scope = CollectionScope(workspace, "ozon", "clock-test-store")
    request = SimpleNamespace(state=SimpleNamespace(workspace_id=workspace, workbench_user={"id": "acceptance-editor"}))
    now = utc_now()
    observed = now - timedelta(minutes=8)
    sales = {
        "currency": "RUB", "period_start": (observed - timedelta(days=10)).isoformat(),
        "period_end": observed.isoformat(),
        "rows": [{"sku": "SKU-CLOCK", "units": 30, "orders": 24, "gross_revenue": "1299.00"}],
    }
    inventory = {"rows": [{"sku": "SKU-CLOCK", "available": 2}]}
    replies = {
        "sales": ("sales", observed, sales),
        "inventory": ("inventory", observed, inventory),
        "future": ("inventory", now + timedelta(days=1), {"rows": [{"sku": "SKU-CLOCK", "available": 0}]}),
        "unfinished-period": ("sales", now - timedelta(minutes=2), {**sales, "period_end": now.isoformat()}),
        "late-sales": ("sales", observed - timedelta(days=1), {
            **sales, "period_end": (observed - timedelta(days=1)).isoformat(),
            "rows": [{**sales["rows"][0], "units": 100}],
        }),
    }

    async def receive(reader, writer):
        try:
            path, headers, body = await request_json(reader)
            assert path == "/snapshots" and headers["authorization"] == "Bearer isolated-clock-key"
            case = body.pop("idempotency_key")
            kind, source_time, payload = replies[case]
            assert body == scope.gateway_identity(kind)
            result = json.dumps({"scope": body, "observed_at": source_time.isoformat(),
                                 "source_ref": f"isolated-clock:{case}", "payload": payload}).encode()
            writer.write(f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(result)}\r\nConnection: close\r\n\r\n".encode() + result)
            await writer.drain()
        finally:
            writer.close()

    async def collect(collector, case):
        async with AsyncSessionLocal() as session:
            service = CollectionService(PgSnapshotStore(session), collector)
            job = await service.create(workspace_id=workspace, requested_by="acceptance-editor", platform=scope.platform,
                                       store_ref=scope.store_ref, kind=replies[case][0], idempotency_key=case)
            claimed = await service.claim(job.id)
            assert claimed is not None
            return await service.execute_claimed(claimed)

    async def save_legacy(template: Snapshot, tag, captured_at, source_time, payload_changes):
        payload = {**template.payload, **payload_changes}
        legacy = replace(template, id=str(uuid4()), observed_at=source_time, created_at=captured_at, payload=payload,
                         source_ref=f"legacy-clock:{tag}", source_sha256=digest(payload))
        async with AsyncSessionLocal.begin() as session:
            session.add(CommerceSnapshot(**PgSnapshotStore._snapshot_row(legacy)))

    scope_config = json.dumps([{"workspace_id": workspace, "platform": scope.platform, "store_ref": scope.store_ref}])
    try:
        async with loopback_https(receive) as origin:
            with patch.object(settings, "commerce_data_gateway_scopes", scope_config):
                collector = HTTPCollector(f"{origin}/snapshots", "isolated-clock-key", scopes=(scope,))
                verified_sales = await collect(collector, "sales")
                verified_inventory = await collect(collector, "inventory")
                late = await collect(collector, "late-sales")
                assert {verified_sales.status, verified_inventory.status, late.status} == {"SUCCEEDED"}
                future = await collect(collector, "future")
                impossible_period = await collect(collector, "unfinished-period")
                assert (future.status, future.error_code) == ("UNKNOWN", "commerce_snapshot_observed_at_future")
                assert (impossible_period.status, impossible_period.error_code) == ("UNKNOWN", "sales_snapshot_period_after_observation")

                async with AsyncSessionLocal() as session:
                    count = await session.scalar(select(func.count()).select_from(CommerceSnapshot).where(CommerceSnapshot.workspace_id == workspace))
                    assert count == 3
                    sale, stock = await PgSnapshotStore(session).latest_pair(workspace, scope.platform, scope.store_ref)
                    assert sale and sale.id == verified_sales.result["snapshot_id"]
                    assert stock and stock.id == verified_inventory.result["snapshot_id"]
                await save_legacy(sale, "unfinished", now - timedelta(minutes=1), now - timedelta(minutes=2),
                                  {"period_end": now.isoformat()})
                await save_legacy(stock, "future-at-receipt", now - timedelta(minutes=3), now - timedelta(minutes=1), {})

                basis = routes.SnapshotRestockBody(platform=scope.platform, store_ref=scope.store_ref, sku="SKU-CLOCK",
                                                   sales_snapshot_id=sale.id, inventory_snapshot_id=stock.id,
                                                   lead_time_days=2, safety_days=1, pack_size=6)
                async with AsyncSessionLocal() as session:
                    overview = await routes.operating_overview(request, scope.platform, scope.store_ref, session)
                    intelligence = await load_commerce_overview(session, workspace, now=utc_now())
                    assert overview["totals"]["units"] == 30
                    assert overview["snapshot_sources"] == intelligence["snapshot_sources"]
                    restock = await routes.snapshot_restock_plan(basis, request, session)
                    assert restock["suggested_qty"] == 12

                async with AsyncSessionLocal.begin() as session:
                    await session.execute(delete(CommerceSnapshot).where(
                        CommerceSnapshot.workspace_id == workspace,
                        CommerceSnapshot.source_ref.like("isolated-clock:%"),
                    ))
                async with AsyncSessionLocal() as session:
                    held = await routes.operating_overview(request, scope.platform, scope.store_ref, session)
                    intelligence = await load_commerce_overview(session, workspace, now=utc_now())
                    assert held["status"] == intelligence["status"] == "HOLD"
                    assert set(held["missing"]) == set(intelligence["missing"]) == {
                        "commerce_snapshot_observed_at_future", "sales_snapshot_period_after_observation",
                    }
                    assert [item["rule"] for item in _commerce_suggestions(intelligence)] == ["commerce_snapshot_time_invalid"]
                    try:
                        await routes.snapshot_restock_plan(basis, request, session)
                    except HTTPException as exc:
                        assert (exc.status_code, exc.detail) == (409, "restock_snapshot_period_invalid")
                    else:
                        raise AssertionError("Restock used the invalid legacy snapshots")

        print(json.dumps({"future_job": future.status, "future_error": future.error_code,
                          "unfinished_period_job": impossible_period.status, "unfinished_period_error": impossible_period.error_code,
                          "late_valid_job": late.status, "stable_sales_units": overview["totals"]["units"],
                          "restock_units": restock["suggested_qty"], "used_same_sources_in_intelligence": True,
                          "legacy_only_status": held["status"], "legacy_errors": held["missing"],
                          "legacy_restock_http": 409, "marketplace_writes": 0}, indent=2))
    finally:
        async with AsyncSessionLocal.begin() as session:
            await session.execute(delete(CollectionJob).where(CollectionJob.workspace_id == workspace))
            await session.execute(delete(CommerceSnapshot).where(CommerceSnapshot.workspace_id == workspace))
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
