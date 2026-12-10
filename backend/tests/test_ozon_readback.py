import asyncio
import hashlib
import json
from dataclasses import replace
from types import SimpleNamespace

import httpx
import pytest

from app.commerce.listing_release import (
    DryRunPublisher,
    ListingReleaseService,
    MemoryStore,
    Release,
    ReleaseError,
    canonical,
    digest,
    merge_readback,
)
from app.commerce.ozon_readback import (
    match_identity,
    observe,
    read_credentials,
    read_release_credentials,
    seller_scope_sha256,
    validate_resolution,
    verify_failed_import,
)
from app.workbench.authz import required_write_role


def release(**changes):
    frozen = {"sku": "CANDIDATE-01", "offer_id": "Offer/01"}
    base = Release(
        "release-1", "workspace-1", "ozon", "store-1", "RU", "UNKNOWN",
        frozen, digest(frozen), "freeze-1", "operator", attempts=1,
    )
    return replace(base, **changes)


def seller_settings():
    return SimpleNamespace(
        listing_ozon_client_id="fixture",
        listing_ozon_api_key="local-only",
        listing_ozon_base_url="https://seller.test",
        listing_write_workspace_id="workspace-1",
        listing_write_platform="ozon",
        listing_write_store_ref="store-1",
        listing_write_market="RU",
        listing_write_authorization_version="",
    )


def test_read_scope_applies_even_when_marketplace_writes_are_disabled():
    settings = seller_settings()
    assert read_credentials("workspace-1", store_ref="store-1", market="RU", settings=settings) == (
        "fixture", "local-only", "https://seller.test",
    )
    for workspace, store, market in (
        ("workspace-2", "store-1", "RU"),
        ("workspace-1", "store-2", "RU"),
        ("workspace-1", "store-1", "KZ"),
    ):
        with pytest.raises(ReleaseError, match="listing_ozon_read_not_authorized"):
            read_credentials(workspace, store_ref=store, market=market, settings=settings)
    assert required_write_role("POST", "/api/commerce/listing/release-1/ozon-readback") == "reviewer"


def test_restored_approval_requires_the_frozen_seller_even_with_zero_attempts(monkeypatch):
    settings = seller_settings()
    monkeypatch.setattr("app.commerce.ozon_readback.get_settings", lambda: settings)
    restored = release(attempts=0, result={"outcome": "unknown_after_restore", "restore_source_status": "APPROVED"})
    with pytest.raises(ReleaseError, match="listing_ozon_restored_seller_scope_unknown"):
        read_release_credentials(restored)
    frozen = replace(restored, preparation={"ozon_seller_scope_sha256": seller_scope_sha256("fixture", "https://seller.test")})
    assert read_release_credentials(frozen)[0] == "fixture"
    settings.listing_ozon_client_id = "different-seller"
    with pytest.raises(ReleaseError, match="listing_ozon_seller_scope_changed"):
        read_release_credentials(frozen)


@pytest.mark.parametrize(("document", "status", "reason"), [
    ({"result": {"items": []}}, "NOT_FOUND", "offer_not_returned"),
    ({}, "UNKNOWN", "unexpected_response"),
    ({"items": [None]}, "UNKNOWN", "missing_offer_id"),
    ({"items": [{"id": 1, "offer_id": "offer/01", "sku": 2}]}, "MISMATCH", "offer_id_mismatch"),
    ({"items": [{"id": 1}, {"id": 1}]}, "AMBIGUOUS", "multiple_products_returned"),
    ({"items": [{"id": 1, "product_id": 2, "offer_id": "Offer/01", "sku": 3}]},
     "AMBIGUOUS", "product_id_missing_or_conflicting"),
    ({"items": [{"id": 1, "offer_id": "Offer/01", "sku": 2, "sources": [{"sku": 3}]}]},
     "AMBIGUOUS", "platform_sku_missing_or_ambiguous"),
])
def test_readback_requires_one_exact_independent_identity(document, status, reason):
    result = match_identity(document, release())
    assert (result["status"], result["reason"]) == (status, reason)


def test_readback_keeps_identity_conflict_during_a_later_gateway_outage():
    matched = {"status": "MATCHED", "product_id": "71", "platform_sku": "62"}
    conflict = {"status": "MISMATCH", "product_id": "72", "reason": "product_id_mismatch"}
    unknown = {"status": "UNKNOWN", "reason": "seller_api_unavailable"}
    row = release(readback={"latest": conflict, "last_match": matched})
    after_failure = merge_readback(row, unknown)
    assert after_failure == {"latest": unknown, "last_match": matched, "latest_identity": conflict}
    after_match = merge_readback(replace(row, readback=after_failure), matched)
    assert after_match["latest_identity"] == matched


def test_confirmed_identity_is_checked_even_when_older_readback_history_is_missing():
    row = release(status="CONFIRMED", external_ref="71", result={
        "resolution_evidence": {"identity": {"product_id": "71", "platform_sku": "62"}},
    })
    assert match_identity({"items": [{"offer_id": row.offer_id, "id": 72, "sku": 62}]}, row)["reason"] == "product_id_mismatch"
    assert match_identity({"items": [{"offer_id": row.offer_id, "id": 71, "sku": 63}]}, row)["reason"] == "platform_sku_mismatch"


def test_readback_binds_source_and_keeps_previous_match_during_conflict(monkeypatch):
    monkeypatch.setattr("app.commerce.ozon_readback.get_settings", seller_settings)

    async def scenario():
        original = release()
        store = MemoryStore()
        assert await store.create(original, "freeze-1", "frozen")
        product_id = "9007199254740993"
        response = httpx.Response(200, json={"items": [
            {"offer_id": "Offer/01", "id": int(product_id), "sources": [{"sku": 654}]},
        ]})
        sale_response = httpx.Response(200, json={"result": {"items": [{"offer_id": "Offer/01", "product_id": product_id}],
                                                              "total_items": 1, "last_id": ""}})

        def response_for(request):
            if request.url.path == "/v3/product/list":
                assert json.loads(request.content) == {"filter": {"product_id": [product_id], "visibility": "IN_SALE"},
                                                        "limit": 2, "last_id": ""}
                return sale_response
            assert request.url.path == "/v3/product/info/list"
            assert json.loads(request.content) == {"offer_id": ["Offer/01"]}
            return response

        async with httpx.AsyncClient(transport=httpx.MockTransport(response_for)) as client:
            credentials = read_credentials("workspace-1")
            proof = await observe(original, credentials, "reviewer", client=client)
        assert proof["status"] == "MATCHED"
        assert proof["product_id"] == product_id
        assert proof["platform_sku"] == "654"
        assert proof["source_ref"].endswith("Offer%2F01")
        assert proof["source_sha256"] == hashlib.sha256(response.content).hexdigest()
        assert proof["preview_sha256"] == original.preview_sha256
        assert proof["availability"]["status"] == "IN_SALE"
        assert proof["availability"]["source_sha256"] == hashlib.sha256(sale_response.content).hexdigest()

        saved = await store.record_readback(original, proof)
        assert saved.status == "UNKNOWN"
        mismatch = match_identity({"items": [{"offer_id": "Offer/01", "id": 999, "sku": 654}]}, saved)
        assert mismatch["reason"] == "product_id_mismatch"
        mismatch = {**proof, **mismatch}
        assert await store.record_readback(original, mismatch) is None
        changed = await store.record_readback(saved, mismatch)
        assert changed.readback == {"latest": mismatch, "last_match": proof, "latest_identity": mismatch}
        unverified = replace(changed, readback=saved.readback, status="CONFIRMED")
        assert not await store.update(
            unverified, expected_status="UNKNOWN", expected_readback=canonical(saved.readback),
        )

        service = ListingReleaseService(store, DryRunPublisher(), validate_resolution=validate_resolution)
        args = {"actor_id": "reviewer", "resolved_status": "CONFIRMED", "idempotency_key": "review-1"}
        with pytest.raises(ReleaseError, match="listing_ozon_readback_required"):
            await service.resolve(original.workspace_id, original.id, external_ref=product_id, **args)
        assert await store.record_readback(changed, proof)
        with pytest.raises(ReleaseError, match="listing_ozon_product_id_mismatch"):
            await service.resolve(original.workspace_id, original.id, external_ref="999", **args)
        result = await service.resolve(original.workspace_id, original.id, external_ref=product_id, **args)
        assert result.status == "CONFIRMED"
        assert result.result["resolution_evidence"] == {"identity": proof}
        assert result.attempts == 1

    asyncio.run(scenario())


def test_resolution_rejects_identity_observed_before_conflicting_import_receipt(monkeypatch):
    monkeypatch.setattr("app.commerce.ozon_readback.get_settings", seller_settings)

    async def scenario():
        observed = release()
        reply = {"items": [{"offer_id": observed.offer_id, "id": 71, "sku": 62}]}
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200, json=reply))) as client:
            proof = await observe(observed, read_credentials(observed.workspace_id), "reviewer", client=client)
        received = replace(observed, readback={"latest": proof, "last_match": proof}, result={
            "ozon_import_task_id": "481",
            "result": {"items": [{"offer_id": observed.offer_id, "status": "imported", "product_id": 72}]},
        })
        with pytest.raises(ReleaseError, match="listing_ozon_product_id_mismatch"):
            await validate_resolution(received, "CONFIRMED", "71")

    asyncio.run(scenario())


def test_direct_submission_stays_bound_to_seller_after_api_key_rotation(monkeypatch):
    settings = seller_settings()
    monkeypatch.setattr("app.commerce.ozon_readback.get_settings", lambda: settings)
    row = release(result={"ozon_seller_scope_sha256": seller_scope_sha256("fixture", "https://seller.test")})
    settings.listing_ozon_api_key = "rotated-test-key"
    assert read_release_credentials(row) == ("fixture", "rotated-test-key", "https://seller.test")
    settings.listing_ozon_client_id = "another-seller"
    with pytest.raises(ReleaseError, match="listing_ozon_seller_scope_changed"):
        read_release_credentials(row)


@pytest.mark.parametrize("row", [
    {"offer_id": "Other", "status": "failed"},
    {"offer_id": "Offer/01", "status": "failed", "product_id": 937},
    {"offer_id": "Offer/01", "status": "failed", "product_id": True},
    {"offer_id": "Offer/01", "status": "imported", "product_id": 937},
])
def test_failed_import_requires_matching_offer_and_no_product_id(row):
    async def scenario():
        def reply(request):
            assert request.url.path == "/v1/product/import/info"
            assert json.loads(request.content) == {"task_id": 637}
            return httpx.Response(200, json={"result": {"items": [row]}})

        record = release(result={"ozon_import_task_id": "637"})
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            with pytest.raises(ReleaseError, match="listing_ozon_failed_receipt_required"):
                await verify_failed_import(record, read_credentials("workspace-1", settings=seller_settings()), client=client)

    asyncio.run(scenario())
