"""合同与准备包夹具。通过只说明规则被执行，不等于一店一商品可运营。"""

import asyncio
import json
from pathlib import Path

import pytest

from app.commerce.listing_prep import PrepError, evaluate_listing_prep
from app.commerce.listing_release import (
    DryRunPublisher,
    ListingReleaseService,
    MemoryStore,
    ReleaseError,
    STATUS_SIMULATED,
)
from app.commerce.operating_contract import (
    automatic_resend_allowed,
    collection_explicit_retry_allowed,
    failed_page_keeps_evidence,
    failed_read_keeps_snapshot,
    gate_error_codes,
    import_offers_confirmation,
    listing_new_key_resend_allowed,
    notification_visibility,
    offer_copied_from_candidate,
    source_version_record,
    transition_attention,
)
from app.commerce.ozon_publisher import OzonSellerPublisher
from app.commerce.operations import unit_economics

FIXTURES = Path(__file__).parent / "fixtures"
SKU = {"id": "sku-matrix-1", "sku_code": "CAND-SCARF-1", "workspace_id": "ws-1"}
ARTIFACTS = [
    {
        "id": "artifact-scarf-main",
        "sku_id": "sku-matrix-1",
        "artifact_type": "main",
        "url": "https://cdn.example.test/scarf-main.jpg",
        "label": "main",
        "meta_json": {"role": "main"},
    }
]


def _pack(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def _eval(pack: dict):
    return evaluate_listing_prep(pack, sku_row=SKU, artifacts=ARTIFACTS)


def test_ready_fixture_keeps_identities_and_gates_separate():
    result = _eval(_pack("listing_prep_ready.json"))
    assert result["status"] == "READY"
    assert result["missing"] == []
    assert result["marketplace_writes"] is False
    assert result["purchase_order"] == "out_of_scope"
    identities = result["identities"]
    assert identities["candidate_sku"] == "CAND-SCARF-1"
    assert identities["offer_id"] == "OFFER-SCARF-1"
    assert identities["platform_sku"] == "OZON-999"
    assert identities["platform_sku_observed"] is True
    assert identities["kinds_collapsed"] is False
    gates = result["capability"]
    assert gates["configured"] is True
    assert gates["authorized"] is True
    assert gates["read_success"] is True
    assert gates["write_allowed"] is True
    assert gates["message_delivered"] is False
    assert result["attention"]["resolved"] is False


def test_matching_identifier_text_does_not_collapse_kinds():
    pack = _pack("listing_prep_ready.json")
    pack["platform_observation"]["platform_sku"] = pack["candidate"]["candidate_sku"]
    result = _eval(pack)
    assert result["identities"]["candidate_sku"] == result["identities"]["platform_sku"]
    assert result["identities"]["kinds_collapsed"] is False
    assert result["identities"]["platform_sku_observed"] is True


def test_pending_verification_holds_and_blocks_write():
    result = _eval(_pack("listing_prep_rights_pending.json"))
    assert result["status"] == "HOLD"
    assert "rights_pending_verification" in result["missing"]
    assert "physical_goods_pending_verification" in result["missing"]
    assert result["lineage"]["status"] == "PASS"
    assert result["capability"]["configured"] is True
    assert result["capability"]["write_allowed"] is False
    assert result["capability"]["message_delivered"] is False
    assert result["rules"]["pending_verification_holds"] is True
    assert result["rules"]["pending_verification_blocks_write_allowed"] is True
    assert result["notification"]["rule"] == "failure_visible_ne_notification_reachable"
    assert result["notification"]["notification_reachable"] is False
    assert result["notification"]["adapter_implemented"] is False


def test_single_source_and_single_supplier_hold():
    result = _eval(_pack("listing_prep_single_source.json"))
    assert result["status"] == "HOLD"
    assert "evidence_source_diversity" in result["missing"]
    assert "supplier_quote_diversity" in result["missing"]
    assert result["capability"]["write_allowed"] is False


def test_configuration_alone_is_not_write_allowed():
    pack = _pack("listing_prep_ready.json")
    pack["authorization"] = {
        "configured": True,
        "authorized": False,
        "write_scope": False,
    }
    result = _eval(pack)
    assert result["status"] == "READY"
    assert result["capability"]["configured"] is True
    assert result["capability"]["authorized"] is False
    assert result["capability"]["write_allowed"] is False


def test_unbound_matrix_hash_holds():
    pack = _pack("listing_prep_ready.json")
    pack["artifacts"][0]["artifact_sha256"] = "0" * 64
    result = _eval(pack)
    assert result["status"] == "HOLD"
    assert "artifacts[0].artifact_sha256" in result["missing"]
    assert result["sku_matrix"]["bound"] is False
    assert result["capability"]["write_allowed"] is False


def test_purchase_order_is_rejected():
    pack = _pack("listing_prep_ready.json")
    pack["purchase_order"] = {"supplier_ref": "supplier-a"}
    with pytest.raises(PrepError, match="purchase_order_out_of_scope"):
        _eval(pack)


def test_missing_economics_stay_hold_without_source_version():
    result = unit_economics({"currency": "EUR", "price": 29.9})
    assert result["status"] == "HOLD"
    assert result["contract"]["source"]["versioned"] is False
    assert result["contract"]["capability"]["write_allowed"] is False
    assert result["contract"]["automatic_resend"] is False


def test_unknown_cannot_be_automatically_resent():
    assert automatic_resend_allowed("UNKNOWN") is False
    assert automatic_resend_allowed("SUBMITTING") is False
    assert automatic_resend_allowed("APPROVED") is True
    assert collection_explicit_retry_allowed("UNKNOWN") is True
    assert (
        listing_new_key_resend_allowed("UNKNOWN", new_idempotency_key=True) is False
    )


def test_read_and_acknowledge_are_not_resolved():
    read = transition_attention("unread", "read")
    assert read["state"] == "read"
    assert read["resolved"] is False
    acknowledged = transition_attention("read", "acknowledge")
    assert acknowledged["state"] == "acknowledged"
    assert acknowledged["resolved"] is False
    held = transition_attention("acknowledged", "resolve")
    assert held["status"] == "HOLD"
    assert held["resolved"] is False
    assert "actor_id" in held["missing"]
    assert "reason" in held["missing"]
    resolved = transition_attention(
        "acknowledged",
        "resolve",
        actor_id="reviewer-1",
        reason="核对过平台拒绝原因",
    )
    assert resolved["state"] == "resolved"
    assert resolved["resolved"] is True
    assert resolved["message_delivered"] is False
    assert read["read_equals_resolved"] is False
    assert acknowledged["acknowledged_equals_resolved"] is False


def test_explicit_rules_fixture():
    rules = _pack("kf1_kf5_explicit_rules.json")

    offers = rules["candidate_ne_platform_and_offers_not_synthesized"]
    decision = import_offers_confirmation(offers["offers"])
    assert decision == offers["expect"]
    assert decision["platform_sku"] != offers["candidate_sku"]

    copied = rules["offer_id_copied_from_sku_code"]
    for draft in copied["drafts"]:
        assert offer_copied_from_candidate(draft) == copied["expect_code"]
    incomplete = rules["imported_rows_missing_offer_id_are_not_confirmed"]
    assert import_offers_confirmation(incomplete["offers"]) == incomplete["expect"]

    attention = rules["read_acknowledged_not_resolved"]
    for action in attention["actions"]:
        moved = transition_attention("unread", action)
        assert moved["resolved"] is attention["expect_resolved"]
        assert moved["read_equals_resolved"] is attention["expect_read_equals_resolved"]
        assert (
            moved["acknowledged_equals_resolved"]
            is attention["expect_acknowledged_equals_resolved"]
        )

    gates = rules["five_gate_error_codes"]
    codes = gate_error_codes(gates["capability"])
    assert codes == gates["expect_codes"]
    assert len(codes) == len(set(codes)) == 5
    assert gates["forbidden_shared_code"] not in codes

    page = rules["pagination_failure_keeps_evidence"]
    kept_page = failed_page_keeps_evidence(page["existing"], page["page"])
    assert kept_page["code"] == page["expect_code"]
    assert kept_page["protection"] == page["expect_protection"]
    assert kept_page["overwrite"] is False
    assert [item["source_id"] for item in kept_page["evidence"]] == page["expect_source_ids"]

    snap = rules["failed_read_keeps_snapshot"]
    kept_snap = failed_read_keeps_snapshot(snap["previous"], read_ok=snap["read_ok"])
    assert kept_snap["code"] == snap["expect_code"]
    assert kept_snap["protection"] == snap["expect_protection"]
    assert kept_snap["overwrite"] is snap["expect_overwrite"]
    assert kept_snap["snapshot"]["id"] == snap["expect_snapshot_id"]
    assert kept_snap["code"] != kept_page["code"]
    assert kept_snap["protection"] != kept_page["protection"]

    pending = rules["pending_verification_hold"]
    evaluated = _eval(_pack(pending["fixture"]))
    assert evaluated["status"] == pending["expect_status"]
    assert evaluated["capability"]["write_allowed"] is pending["expect_write_allowed"]
    assert (
        evaluated["rules"]["pending_verification_holds"]
        is pending["expect_pending_verification_holds"]
    )
    assert (
        evaluated["rules"]["pending_verification_blocks_write_allowed"]
        is pending["expect_pending_verification_blocks_write_allowed"]
    )

    notice = rules["notification_not_delivered_is_kf2"]
    assert notification_visibility(
        failure_visible=notice["failure_visible"]
    ) == notice["expect"]

    retry = rules["collection_retry_ne_listing_resend"]
    assert (
        collection_explicit_retry_allowed(retry["status"])
        is retry["expect_collection_explicit_retry"]
    )
    assert (
        listing_new_key_resend_allowed(
            retry["status"], new_idempotency_key=retry["new_idempotency_key"]
        )
        is retry["expect_listing_new_key_resend"]
    )
    blank_observed = source_version_record("fixture-ref", "a" * 64, "")
    assert blank_observed["status"] == "HOLD"
    assert "observed_at" in blank_observed["missing"]


def test_freeze_rejects_offer_id_copied_from_sku_code():
    service = ListingReleaseService(MemoryStore(), DryRunPublisher())

    async def flow():
        with pytest.raises(ReleaseError, match="offer_id_copied_from_candidate_sku"):
            await service.freeze(
                workspace_id="ws-1",
                actor_id="editor-1",
                platform="ozon",
                store_ref="store-1",
                market="RU",
                draft={"offer_id": "CAND-1", "sku": "CAND-1", "sku_code": "CAND-1"},
                idempotency_key="freeze-merge",
            )

    asyncio.run(flow())


def test_differing_imported_offers_are_not_confirmed():
    import httpx

    def handler(request):
        if request.url.path == "/v3/product/import":
            return httpx.Response(200, json={"result": {"task_id": 9}})
        return httpx.Response(
            200,
            json={
                "result": {
                    "items": [
                        {"offer_id": "OFFER-A", "status": "imported"},
                        {"offer_id": "OFFER-B", "status": "imported"},
                    ]
                }
            },
        )

    transport = httpx.MockTransport(handler)
    publisher = OzonSellerPublisher(
        "client-id",
        "api-key",
        "http://ozon.test",
        client=httpx.AsyncClient(transport=transport),
        poll_interval=0,
        poll_timeout=1,
    )
    result = asyncio.run(
        publisher.publish(
            {
                "sku": "SCARF-01",
                "title": "Wool scarf",
                "price": 19.9,
                "currency": "RUB",
                "description_category_id": 17028922,
                "type_id": 937,
                "images": ["https://cdn.example.com/scarf.jpg"],
            },
            idempotency_key="k-two-offers",
        )
    )
    assert result.status == "UNKNOWN"
    assert result.detail["contract_code"] == "offer_ids_not_synthesized_to_confirmed"


class _BoomPublisher:
    async def publish(self, payload, *, idempotency_key: str):
        raise AssertionError("publisher must not run while prep is HOLD")


def test_submit_stops_before_publish_when_prep_is_hold():
    service = ListingReleaseService(MemoryStore(), _BoomPublisher())

    async def flow():
        pack = _pack("listing_prep_rights_pending.json")
        release = await service.freeze(
            workspace_id="ws-1",
            actor_id="editor-1",
            platform="ozon",
            store_ref="store-1",
            market="RU",
            draft={"title": "fixture", "listing_prep": pack},
            idempotency_key="freeze-prep",
        )
        approved = await service.approve(
            "ws-1",
            release.id,
            actor_id="reviewer-1",
            expected_sha=release.preview_sha256,
            idempotency_key="approve-prep",
        )
        with pytest.raises(ReleaseError, match="listing_prep_hold"):
            await service.submit(
                "ws-1",
                approved.id,
                actor_id="editor-2",
                expected_sha=approved.preview_sha256,
                payload={"title": "fixture", "listing_prep": pack},
                idempotency_key="submit-prep",
            )
        stored = await service.refresh("ws-1", approved.id)
        assert stored.status == "APPROVED"
        assert stored.public()["contract"]["capability"]["write_allowed"] is False

    asyncio.run(flow())


def test_ready_fixture_can_pass_the_gate_without_a_live_write():
    service = ListingReleaseService(MemoryStore(), DryRunPublisher())

    async def _load(_prep):
        return SKU, ARTIFACTS

    service.matrix_loader = _load

    async def flow():
        pack = _pack("listing_prep_ready.json")
        draft = {"title": "fixture", "listing_prep": pack}
        release = await service.freeze(
            workspace_id="ws-1",
            actor_id="editor-1",
            platform="ozon",
            store_ref="store-1",
            market="RU",
            draft=draft,
            idempotency_key="freeze-ready",
        )
        approved = await service.approve(
            "ws-1",
            release.id,
            actor_id="reviewer-1",
            expected_sha=release.preview_sha256,
            idempotency_key="approve-ready",
        )
        done = await service.submit(
            "ws-1",
            approved.id,
            actor_id="editor-2",
            expected_sha=approved.preview_sha256,
            payload=draft,
            idempotency_key="submit-ready",
        )
        assert done.status == STATUS_SIMULATED
        assert done.public()["marketplace_writes"] is False
        assert done.public()["contract"]["capability"]["write_allowed"] is False
        assert done.public()["contract"]["capability"]["message_delivered"] is False

    asyncio.run(flow())
