import asyncio
import json
from dataclasses import replace
from datetime import timedelta

import httpx
import pytest

from app.commerce.collection_scope import CollectionScope, parse_collection_scopes
from app.commerce.collection_service import (
    CollectionError,
    CollectionResult,
    CollectionService,
    HTTPCollector,
    JOB_CANCELLED,
    JOB_FAILED,
    JOB_SUCCEEDED,
    JOB_UNKNOWN,
    MemorySnapshotStore,
    build_operating_overview,
    build_snapshot_restock,
    digest,
    utc_now,
    validate_snapshot,
)

WORKSPACE = "workspace-commerce"
ACTOR = "editor-commerce"


class FakeCollector:
    def __init__(self, payload, *, fail=False, source_ref="fixture://authorized-store", observed_at=None):
        self.payload = payload
        self.fail = fail
        self.source_ref = source_ref
        self.observed_at = observed_at
        self.calls = 0

    async def collect(self, job, *, idempotency_key):
        self.calls += 1
        if self.fail:
            raise TimeoutError("gateway timeout")
        return CollectionResult(
            observed_at=self.observed_at or utc_now(),
            payload=self.payload,
            source_ref=self.source_ref,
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


async def create_and_run(service, idempotency_key="job-sales-1"):
    job = await service.create(
        workspace_id=WORKSPACE,
        requested_by=ACTOR,
        platform="ozon",
        store_ref="store-1",
        kind="sales",
        idempotency_key=idempotency_key,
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


@pytest.mark.parametrize("problem", ["future_observation", "period_after_observation"])
def test_an_invalid_snapshot_time_cannot_displace_the_verified_snapshot(problem):
    async def flow():
        store = MemorySnapshotStore()
        collector = FakeCollector(SALES)
        service = CollectionService(store, collector)
        good = await create_and_run(service)
        assert good.status == JOB_SUCCEEDED
        now = utc_now()
        if problem == "future_observation":
            collector.observed_at = now + timedelta(days=1)
            reason = "commerce_snapshot_observed_at_future"
        else:
            collector.payload = {**SALES, "period_end": (now + timedelta(hours=1)).isoformat()}
            reason = "sales_snapshot_period_after_observation"
        rejected = await create_and_run(service, idempotency_key="bad-time")
        assert rejected.status == JOB_UNKNOWN and rejected.error_code == reason
        assert len(store.snapshots) == 1
        latest = await store.latest_snapshot(WORKSPACE, "ozon", "store-1", "sales")
        assert latest.id == good.result["snapshot_id"]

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


@pytest.mark.parametrize("source_ref", ["", " \t ", None, "a" * 501])
def test_untraceable_collection_keeps_last_traceable_snapshot(source_ref):
    store = MemorySnapshotStore()

    async def flow():
        valid = CollectionService(store, FakeCollector(SALES))
        completed = await create_and_run(valid)
        invalid = CollectionService(store, FakeCollector(SALES, source_ref=source_ref))
        rejected = await create_and_run(invalid, "job-untraceable")
        assert rejected.status == JOB_UNKNOWN
        assert rejected.error_code == "commerce_data_gateway_source_ref_invalid"
        snapshot = await store.latest_snapshot(WORKSPACE, "ozon", "store-1", "sales")
        assert snapshot.id == completed.result["snapshot_id"]

    asyncio.run(flow())


def test_overview_holds_when_legacy_snapshot_has_no_source_reference():
    async def flow():
        sales = replace(await _snapshot("sales", SALES), source_ref=" ")
        inventory = await _snapshot("inventory", INVENTORY)
        report = build_operating_overview(sales, inventory)
        assert report["status"] == "HOLD"
        assert report["missing"] == ["sales_snapshot_source_ref"]
        assert "totals" not in report

    asyncio.run(flow())


def test_overview_keeps_identical_sku_strings_separate_across_namespaces():
    async def flow():
        sales = await _snapshot("sales", {**SALES, "sku_namespace": "seller_offer_id"})
        inventory = await _snapshot("inventory", {**INVENTORY, "sku_namespace": "platform_sku"})
        mixed = build_operating_overview(sales, inventory)
        assert mixed["status"] == "HOLD"
        assert mixed["missing"] == ["snapshot_sku_namespace_mismatch"]
        assert "totals" not in mixed
        legacy_inventory = await _snapshot("inventory", INVENTORY)
        assert build_operating_overview(sales, legacy_inventory)["missing"] == ["snapshot_sku_namespace_mismatch"]
        consistent_inventory = await _snapshot("inventory", {**INVENTORY, "sku_namespace": "seller_offer_id"})
        ready = build_operating_overview(sales, consistent_inventory)
        assert ready["status"] == "READY"
        assert ready["sku_namespace"] == "seller_offer_id"
    asyncio.run(flow())


@pytest.mark.parametrize("value", [None, [], "", "catalog_candidate"])
def test_collection_rejects_invalid_sku_namespace(value):
    with pytest.raises(CollectionError, match="commerce_snapshot_sku_namespace_invalid"):
        validate_snapshot("sales", {**SALES, "sku_namespace": value})


@pytest.mark.parametrize("value", [
    "{}",
    '[{"workspace_id":"workspace-commerce","platform":"ozon","store_ref":"*"}]',
    '[{"workspace_id":"workspace-commerce","platform":"ozon","store_ref":"store-1","kind":"sales"}]',
])
def test_collection_grants_reject_wildcards_and_invalid_shapes(value):
    with pytest.raises(ValueError):
        parse_collection_scopes(value)


def test_gateway_enforces_grants_at_creation_and_dispatch(monkeypatch):
    authorized = CollectionScope(WORKSPACE, "ozon", "store-1")
    calls = []

    def send(request):
        calls.append(request)
        raise AssertionError("A revoked job reached the gateway")

    async_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: async_client(
        transport=httpx.MockTransport(send), **kwargs
    ))

    async def flow():
        store = MemorySnapshotStore()
        service = CollectionService(store, HTTPCollector("https://gateway.test/", "token", (authorized,)))
        with pytest.raises(CollectionError, match="collection_store_not_authorized"):
            await service.create(
                workspace_id="workspace-other", requested_by=ACTOR,
                platform="ozon", store_ref="store-1", kind="sales", idempotency_key="unauthorized-1",
            )
        assert not await store.list_jobs("workspace-other", 10)
        job = await service.create(
            workspace_id=WORKSPACE, requested_by=ACTOR,
            platform="ozon", store_ref="store-1", kind="sales", idempotency_key="revoked-1",
        )
        other_store = CollectionScope(WORKSPACE, "ozon", "store-2")
        worker = CollectionService(store, HTTPCollector("https://gateway.test/", "token", (other_store,)))
        result = await worker.execute_claimed(await worker.claim(job.id))
        assert result.status == JOB_FAILED
        assert result.error_code == "collection_store_not_authorized"
        assert result.progress["stage"] == "not_dispatched"

    asyncio.run(flow())
    assert calls == []


def test_http_gateway_requires_matching_scope_and_retains_the_last_verified_snapshot(monkeypatch):
    scope = CollectionScope(WORKSPACE, "ozon", "store-1")
    sent = []

    def send(request):
        body = json.loads(request.content)
        kind = body["kind"]
        expected_scope = scope.gateway_identity(kind)
        assert body == {**expected_scope, "idempotency_key": request.headers["Idempotency-Key"]}
        sent.append((body["idempotency_key"], kind))
        receipt_scope = (
            {**expected_scope, "store_ref": "store-2"}
            if body["idempotency_key"] == "wrong-scope-1" else expected_scope
        )
        return httpx.Response(200, json={
            "scope": receipt_scope,
            "observed_at": utc_now().isoformat(),
            "source_ref": f"verified-{kind}",
            "payload": SALES if kind == "sales" else INVENTORY,
        })

    async_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: async_client(
        transport=httpx.MockTransport(send), **kwargs
    ))

    async def flow():
        store = MemorySnapshotStore()
        service = CollectionService(store, HTTPCollector("https://gateway.test/", "token", (scope,)))
        sales_job = await create_and_run(service)
        inventory_job = await service.create(
            workspace_id=WORKSPACE, requested_by=ACTOR,
            platform="ozon", store_ref="store-1", kind="inventory", idempotency_key="inventory-1",
        )
        assert (await service.execute_claimed(await service.claim(inventory_job.id))).status == JOB_SUCCEEDED
        rejected = await create_and_run(service, "wrong-scope-1")
        assert rejected.status == JOB_UNKNOWN
        assert rejected.error_code == "commerce_data_gateway_scope_mismatch"
        sales = await store.latest_snapshot(WORKSPACE, "ozon", "store-1", "sales")
        inventory = await store.latest_snapshot(WORKSPACE, "ozon", "store-1", "inventory")
        assert sales.id == sales_job.result["snapshot_id"]
        assert sales.payload["gateway_scope"] == scope.gateway_identity("sales")
        assert sales.source_sha256 == digest(sales.payload)
        ready = build_operating_overview(sales, inventory, require_gateway_scope=True)
        assert ready["status"] == "READY"
        assert ready["snapshot_sources"]["sales"]["source_ref"] == "verified-sales"
        legacy = await _snapshot("sales", SALES)
        hold = build_operating_overview(legacy, inventory, require_gateway_scope=True)
        assert hold["missing"] == ["sales_snapshot_gateway_scope"]
        assert "totals" not in hold

    asyncio.run(flow())
    assert len(sent) == 3


async def _snapshot(kind, payload):
    from app.commerce.collection_service import Snapshot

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


def test_snapshot_restock_uses_exact_period_and_detects_a_changed_or_incomplete_basis():
    async def flow():
        now = utc_now()
        sales = await _snapshot("sales", {
            **SALES,
            "period_start": (now - timedelta(days=3, hours=12)).isoformat(),
            "period_end": (now - timedelta(days=1)).isoformat(),
            "rows": [{**SALES["rows"][0], "units": 12}],
        })
        inventory = await _snapshot("inventory", {
            "rows": [{"sku": "SKU-1", "available": 0}],
        })
        scope = CollectionScope(WORKSPACE, "ozon", "store-1")
        sales = replace(sales, observed_at=now, payload={
            **sales.payload, "gateway_scope": scope.gateway_identity("sales"),
        })
        inventory = replace(inventory, observed_at=now, payload={
            **inventory.payload, "gateway_scope": scope.gateway_identity("inventory"),
        })
        context = {
            "sales_snapshot_id": sales.id,
            "inventory_snapshot_id": inventory.id,
            "parameters": {"lead_time_days": 2, "safety_days": 1, "pack_size": 6},
            "sku": "SKU-1",
            "now": now,
        }
        result = build_snapshot_restock(sales, inventory, **context)
        assert result["status"] == "CALCULATED"
        assert result["target_units"] == 15
        assert result["velocity"] == 4.8
        assert result["suggested_qty"] == 18
        assert result["snapshot_basis"]["snapshot_sources"]["sales"]["snapshot_id"] == sales.id
        assert result["marketplace_writes"] is False
        with pytest.raises(CollectionError, match="restock_snapshot_changed"):
            build_snapshot_restock(sales, replace(inventory, id="latest"), **context)
        with pytest.raises(CollectionError, match="restock_sku_incomplete"):
            build_snapshot_restock(sales, replace(inventory, payload={**inventory.payload, "rows": []}), **context)
        with pytest.raises(CollectionError, match="restock_snapshot_unavailable"):
            build_snapshot_restock(sales, replace(inventory, observed_at=now - timedelta(hours=25)), **context)
        with pytest.raises(CollectionError, match="restock_snapshot_period_invalid"):
            build_snapshot_restock(
                sales, replace(inventory, observed_at=now + timedelta(seconds=1)), **context,
            )

    asyncio.run(flow())
