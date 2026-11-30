import asyncio

import pytest

from app.commerce.collection_service import (
    CollectionError,
    CollectionResult,
    CollectionService,
    JOB_CANCELLED,
    JOB_SUCCEEDED,
    JOB_UNKNOWN,
    MemorySnapshotStore,
    build_operating_overview,
    utc_now,
    validate_snapshot,
)

WORKSPACE = "workspace-commerce"
ACTOR = "editor-commerce"


class FakeCollector:
    def __init__(self, payload, *, fail=False):
        self.payload = payload
        self.fail = fail
        self.calls = 0

    async def collect(self, job, *, idempotency_key):
        self.calls += 1
        if self.fail:
            raise TimeoutError("gateway timeout")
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
            "sku": "SKU-1",
            "units": 290,
            "orders": 240,
            "gross_revenue": "5800.10",
            "refunds": "120.00",
        }
    ],
}
INVENTORY = {
    "warehouse": "primary",
    "rows": [
        {"sku": "SKU-1", "available": 20, "inbound": 12, "reserved": 3}
    ],
}


async def create_and_run(service):
    job = await service.create(
        workspace_id=WORKSPACE,
        requested_by=ACTOR,
        platform="ozon",
        store_ref="store-1",
        kind="sales",
        idempotency_key="job-sales-1",
    )
    claimed = await service.claim(job.id)
    assert claimed is not None
    return await service.execute_claimed(claimed)


def test_collection_job_success_persists_snapshot_and_idempotent_replay():
    store = MemorySnapshotStore()
    collector = FakeCollector(SALES)
    service = CollectionService(store, collector)

    async def flow():
        completed = await create_and_run(service)
        assert completed.status == JOB_SUCCEEDED
        assert completed.result["snapshot_id"]
        replayed = await service.create(
            workspace_id=WORKSPACE,
            requested_by=ACTOR,
            platform="ozon",
            store_ref="store-1",
            kind="sales",
            idempotency_key="job-sales-1",
        )
        assert replayed.id == completed.id
        assert collector.calls == 1
        snapshot = await store.latest_snapshot(WORKSPACE, "ozon", "store-1", "sales")
        assert snapshot and snapshot.payload["rows"][0]["units"] == 290

    asyncio.run(flow())


def test_collection_idempotency_conflict_is_rejected():
    service = CollectionService(MemorySnapshotStore(), FakeCollector(SALES))

    async def flow():
        await service.create(
            workspace_id=WORKSPACE,
            requested_by=ACTOR,
            platform="ozon",
            store_ref="store-1",
            kind="sales",
            idempotency_key="same-key",
        )
        with pytest.raises(CollectionError, match="idempotency_conflict"):
            await service.create(
                workspace_id=WORKSPACE,
                requested_by=ACTOR,
                platform="ozon",
                store_ref="other-store",
                kind="sales",
                idempotency_key="same-key",
            )

    asyncio.run(flow())


def test_collection_timeout_is_unknown_and_requires_explicit_retry():
    store = MemorySnapshotStore()
    collector = FakeCollector(SALES, fail=True)
    service = CollectionService(store, collector)

    async def flow():
        timed_out = await create_and_run(service)
        assert timed_out.status == JOB_UNKNOWN
        assert timed_out.error_code == "collection_outcome_unknown"
        retried = await service.retry(
            WORKSPACE,
            timed_out.id,
            actor_id=ACTOR,
            idempotency_key="retry-explicit",
        )
        assert retried.retry_of == timed_out.id
        assert retried.id != timed_out.id

    asyncio.run(flow())


def test_queued_collection_can_be_cancelled_without_dispatch():
    store = MemorySnapshotStore()
    service = CollectionService(store, FakeCollector(SALES))

    async def flow():
        job = await service.create(
            workspace_id=WORKSPACE,
            requested_by=ACTOR,
            platform="ozon",
            store_ref="store-1",
            kind="sales",
            idempotency_key="cancel-me",
        )
        cancelled = await service.cancel(
            WORKSPACE,
            job.id,
            actor_id=ACTOR,
            idempotency_key="cancel-operation",
        )
        assert cancelled.status == JOB_CANCELLED
        assert await service.claim(job.id) is None

    asyncio.run(flow())


def test_snapshot_validation_rejects_duplicate_sku_and_bad_money():
    duplicate = {**SALES, "rows": [SALES["rows"][0], SALES["rows"][0]]}
    with pytest.raises(CollectionError, match="duplicate_sku"):
        validate_snapshot("sales", duplicate)
    with pytest.raises(CollectionError, match="revenue_invalid"):
        validate_snapshot(
            "sales",
            {**SALES, "rows": [{**SALES["rows"][0], "gross_revenue": "NaN"}]},
        )


def test_overview_holds_when_snapshot_missing_or_stale():
    empty = build_operating_overview(None, None)
    assert empty["status"] == "HOLD"
    assert empty["missing"] == ["sales_snapshot", "inventory_snapshot"]

    async def flow():
        store = MemorySnapshotStore()
        service = CollectionService(store, FakeCollector(SALES))
        await create_and_run(service)
        sales = await store.latest_snapshot(WORKSPACE, "ozon", "store-1", "sales")
        inventory = None
        report = build_operating_overview(sales, inventory)
        assert report["status"] == "HOLD"
        assert report["missing"] == ["inventory_snapshot"]

    asyncio.run(flow())


def test_overview_reconciles_sales_and_inventory_without_float_error():
    async def flow():
        sales = await _snapshot("sales", SALES)
        inventory = await _snapshot("inventory", INVENTORY)
        report = build_operating_overview(sales, inventory)
        assert report["status"] == "READY"
        assert report["totals"]["gross_revenue"] == "5800.10"
        assert report["totals"]["net_revenue"] == "5680.10"
        assert report["items"][0]["available"] == 20
        assert report["items"][0]["stock_state"] in {"LOW_COVER", "HEALTHY"}

    asyncio.run(flow())


async def _snapshot(kind, payload):
    from app.commerce.collection_service import Snapshot, digest

    clean = validate_snapshot(kind, payload)
    return Snapshot(
        id=f"snapshot-{kind}",
        workspace_id=WORKSPACE,
        platform="ozon",
        store_ref="store-1",
        kind=kind,
        observed_at=utc_now(),
        source_ref="fixture",
        source_sha256=digest(clean),
        payload=clean,
        created_by=ACTOR,
    )
