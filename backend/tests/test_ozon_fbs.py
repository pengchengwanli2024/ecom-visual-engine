import asyncio
import json

import httpx
import pytest

from app.commerce.listing_release import ReleaseError, STATUS_UNKNOWN
from app.commerce.ozon_fbs import (
    FbsPackage, FbsPackageItem, OzonFbsPublisher, freeze_fbs_packages, observe_fbs_packages,
)

POSTING = "89491381-0072-1"
CHILD = "89491381-0072-2"
OTHER = "89491381-0072-9"
SKU = "9007199254740993"
ACT = "9007199254740995"


def document(posting=POSTING, *, quantity=2, status="awaiting_packaging", related=(), **changes):
    return {"result": {
        "posting_number": posting, "order_id": 4202, "status": status, "substatus": "posting_created",
        "tpl_integration_type": "ozon", "is_express": False,
        "delivery_method": {"id": 100, "warehouse_id": 200}, "requirements": {},
        "related_postings": {"related_posting_numbers": list(related)},
        "products": [{"sku": int(SKU), "offer_id": "MUG-A", "name": "Coffee mug", "quantity": quantity}],
        "customer": {"name": "private", "address": {"city": "private"}},
        **changes,
    }}


def restrictions():
    return {"result": {
        "posting_number": POSTING, "length": 30, "width": 20, "height": 15, "min_posting_weight": 100,
        "max_posting_weight": 2000, "max_posting_price": 5000, "min_posting_price": 0,
    }}


def package(quantity=1, **measurements):
    return FbsPackage(
        products=[FbsPackageItem(sku=SKU, quantity=quantity)],
        **{"length_mm": 150, "width_mm": 100, "height_mm": 80, "weight_g": 600, **measurements},
    )


def with_seller(handler, action):
    async def main():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await action(OzonFbsPublisher("fixture-seller", "fixture-key", "https://seller.test", client=client))
    return asyncio.run(main())


def test_handover_checks_membership_and_only_keeps_the_release_postings():
    def handler(request):
        assert json.loads(request.content) == {"id": int(ACT)}
        if request.url.path.endswith("/check-status"):
            return httpx.Response(200, json={"result": {
                "status": "ready", "added_to_act": [POSTING, OTHER], "removed_from_act": [CHILD],
            }})
        assert request.url.path.endswith("/get-postings")
        return httpx.Response(200, json={"result": [
            {"id": int(ACT), "posting_number": number, "scanit": "private-fixture"}
            for number in (POSTING, CHILD, OTHER)
        ]})

    proof = with_seller(handler, lambda seller: seller.read_handover(ACT, {POSTING, CHILD}))
    assert proof["act_id"] == ACT and proof["document_status"] == "ready"
    assert proof["included_postings"] == [POSTING] and proof["missing_postings"] == [CHILD]
    assert all(len(value) == 64 for value in proof["source_sha256"].values())
    assert OTHER not in str(proof) and "private-fixture" not in str(proof)


@pytest.mark.parametrize("rows", [
    [{"id": int(ACT), "posting_number": OTHER}],
    [{"id": int(ACT) + 1, "posting_number": POSTING}],
    [{"id": int(ACT), "posting_number": POSTING}] * 2,
])
def test_handover_rejects_unrelated_or_ambiguous_seller_documents(rows):
    def handler(request):
        return httpx.Response(200, json={"result": {"status": "in_process"} if
            request.url.path.endswith("/check-status") else rows})

    with pytest.raises(ReleaseError, match="ozon_fbs_handover_mismatch"):
        with_seller(handler, lambda seller: seller.read_handover(ACT, {POSTING}))


def test_package_totals_use_platform_sku_and_record_only_auditable_shipping_fields():
    def handler(request):
        body = json.loads(request.content)
        assert body["posting_number"] == POSTING
        if request.url.path.endswith("/get"):
            assert body["with"]["related_postings"] is True
            return httpx.Response(200, json=document())
        assert request.url.path.endswith("/restrictions")
        return httpx.Response(200, json=restrictions())

    async def freeze(seller):
        snapshot = await seller.read_packaging(POSTING)
        assert "customer" not in snapshot and "private" not in str(snapshot)
        return freeze_fbs_packages(snapshot, [package(), package()])

    payload = with_seller(handler, freeze)
    assert payload == {"request": {"posting_number": POSTING, "packages": [
        {"products": [{"product_id": int(SKU), "quantity": 1}]},
        {"products": [{"product_id": int(SKU), "quantity": 1}]},
    ]}}


@pytest.mark.parametrize(("packages", "code"), [
    ([package()], "ozon_fbs_quantities_mismatch"),
    ([package(3)], "ozon_fbs_quantities_mismatch"),
    ([package(2, length_mm=301)], "ozon_fbs_limits_exceeded"),
    ([package(2, weight_g=2001)], "ozon_fbs_limits_exceeded"),
    ([package(2, weight_g=99)], "ozon_fbs_limits_exceeded"),
])
def test_wrong_totals_and_measurements_cannot_freeze(packages, code):
    async def freeze(seller):
        return freeze_fbs_packages(await seller.read_packaging(POSTING), packages)

    with pytest.raises(ReleaseError, match=code):
        with_seller(
            lambda request: httpx.Response(200, json=document() if request.url.path.endswith("/get") else restrictions()),
            freeze,
        )


@pytest.mark.parametrize("metadata", [
    {"requirements": {"products_requiring_gtd": [int(SKU)]}},
    {"requirements": {"products_requiring_weight": [int(SKU)]}},
    {"optional": {"products_with_possible_mandatory_mark": [int(SKU)]}},
    {"tpl_integration_type": "aggregator"},
    {"is_express": True},
    {"substatus": "posting_awaiting_passport_data"},
])
def test_special_requirements_hold_before_packaging(metadata):
    with pytest.raises(ReleaseError, match="ozon_fbs_posting_unsupported"):
        with_seller(lambda _: httpx.Response(200, json=document(**metadata)), lambda seller: seller.read_packaging(POSTING))


def test_one_attempt_on_lost_receipt_and_success_still_needs_readback():
    calls = []
    payload = {"request": {"posting_number": POSTING, "packages": [{"products": [{"product_id": int(SKU), "quantity": 2}]}]}}

    def lost_receipt(request):
        calls.append(json.loads(request.content))
        raise httpx.ReadTimeout("lost Seller receipt", request=request)

    pending = with_seller(lost_receipt, lambda seller: seller.publish(payload, idempotency_key="local-op"))
    assert pending.status == STATUS_UNKNOWN and calls == [payload["request"]]
    accepted = with_seller(
        lambda _: httpx.Response(200, json={"result": [POSTING]}),
        lambda seller: seller.publish(payload, idempotency_key="local-op"),
    )
    assert accepted.status == STATUS_UNKNOWN and accepted.detail["receipt_postings"] == [POSTING]


def test_split_readback_requires_each_package_and_does_not_use_preexisting_siblings():
    payload = {"request": {"posting_number": POSTING, "packages": [
        {"products": [{"product_id": int(SKU), "quantity": 1}]},
        {"products": [{"product_id": int(SKU), "quantity": 1}]},
    ]}}
    baseline = {"order_id": "4202", "related_postings": [OTHER]}

    def run(child_status, child_quantity=1):
        def handler(request):
            posting = json.loads(request.content)["posting_number"]
            if posting == POSTING:
                return httpx.Response(200, json=document(
                    status="awaiting_deliver", quantity=1, related=(OTHER, CHILD),
                ))
            assert posting == CHILD
            return httpx.Response(200, json=document(CHILD, status=child_status, quantity=child_quantity))
        return with_seller(handler, lambda seller: observe_fbs_packages(seller, payload, baseline, []))

    assert run("awaiting_packaging")["status"] == "PENDING"
    assert run("awaiting_deliver", 2)["status"] == "MISMATCH"
    matched = run("delivered")
    assert matched["status"] == "MATCHED"
    assert {item["posting_number"] for item in matched["postings"]} == {POSTING, CHILD}


def test_an_old_ship_failed_marker_never_unlocks_an_unknown_new_attempt():
    payload = {"request": {"posting_number": POSTING, "packages": [
        {"products": [{"product_id": int(SKU), "quantity": 2}]},
    ]}}

    def observe(preexisting_substatus):
        baseline = {"order_id": "4202", "related_postings": [], "substatus": preexisting_substatus,
                    "products": [{"sku": SKU, "quantity": 2, "offer_id": "MUG-A"}]}
        return with_seller(
            lambda _: httpx.Response(200, json=document(substatus="ship_failed")),
            lambda seller: observe_fbs_packages(seller, payload, baseline, []),
        )

    assert observe("posting_created")["status"] == "FAILED"
    assert observe("ship_failed")["status"] == "PENDING"


def test_label_creation_rejects_an_ambiguous_seller_task_and_oversized_batches():
    def handler(request):
        assert request.url.path == "/v3/posting/fbs/package-label/create"
        assert json.loads(request.content) == {"posting_numbers": [POSTING]}
        return httpx.Response(200, json={"tasks": [{"task_type": "small_label", "task_id": True}]})

    with pytest.raises(ReleaseError, match="ozon_fbs_labels_create_unknown"):
        with_seller(handler, lambda seller: seller.create_label_tasks([POSTING]))
    with pytest.raises(ReleaseError, match="ozon_fbs_labels_batch"):
        with_seller(handler, lambda seller: seller.create_label_tasks([f"89491381-0072-{i}" for i in range(21)]))


def test_label_download_rejects_private_or_non_pdf_sources(monkeypatch):
    from app.commerce import ozon_fbs_labels as labels

    with pytest.raises(ReleaseError, match="ozon_fbs_labels_unavailable"):
        asyncio.run(labels.download_label_pdf("https://127.0.0.1/label.pdf"))

    async def resolve_public(host):
        assert host == "labels.test"
        return "8.8.8.8"

    def read_file(request):
        assert request.url.host == "8.8.8.8" and request.extensions["sni_hostname"] == "labels.test"
        assert request.headers["Host"] == "labels.test"
        return httpx.Response(200, stream=httpx.ByteStream(b"not a PDF"))

    monkeypatch.setattr(labels, "_public_address", resolve_public)
    monkeypatch.setattr(labels, "LabelHttpClient", lambda **kwargs: httpx.AsyncClient(
        transport=httpx.MockTransport(read_file), **kwargs,
    ))
    with pytest.raises(ReleaseError, match="ozon_fbs_labels_unavailable"):
        asyncio.run(labels.download_label_pdf("https://labels.test/label.pdf"))


def test_label_scan_normalizes_scanit_and_excludes_raw_barcodes_from_proof():
    confirmed = {
        POSTING: {
            "posting_number": POSTING, "order_id": "4202", "status": "awaiting_deliver",
            "products": [{"sku": SKU, "offer_id": "MUG-A", "quantity": 1}],
        },
    }

    def handler(request):
        body = json.loads(request.content)
        if request.url.path.endswith("/get-by-barcode"):
            assert body == {"barcode": "ii1234567890"}
            return httpx.Response(200, json={"result": {
                "posting_number": POSTING, "order_id": 4202,
                "customer": {"name": "private-scan-buyer"},
            }})
        assert request.url.path.endswith("/v3/posting/fbs/get")
        assert body == {"posting_number": POSTING, "with": {"barcodes": True}}
        return httpx.Response(200, json=document(
            POSTING, quantity=1, status="awaiting_deliver",
            scanit="II1234 5678 90",
            barcodes={"upper_barcode": "%UPPER-1", "lower_barcode": "LOWER-1"},
        ))

    proof = with_seller(handler, lambda seller: seller.read_package_label("  II1234 5678 90 ", confirmed))
    assert proof["posting_number"] == POSTING
    assert proof["posting_status"] == "awaiting_deliver"
    assert set(proof["source_sha256"]) == {"barcode_lookup", "posting"}
    assert all(len(digest_hex) == 64 for digest_hex in proof["source_sha256"].values())
    serialized = str(proof)
    assert "1234567890" not in serialized and "1234 5678" not in serialized
    assert "private-scan-buyer" not in serialized and "LOWER-1" not in serialized


@pytest.mark.parametrize(("barcode", "lookup_resp", "get_resp", "expected_error"), [
    ("   ", None, None, "ozon_fbs_scan_invalid"),
    ("bad barcode!", None, None, "ozon_fbs_scan_invalid"),
    ("x" * 101, None, None, "ozon_fbs_scan_invalid"),
    ("LOWER-404", httpx.Response(404, json={"message": "not found"}), None, "ozon_fbs_scan_not_found"),
    ("LOWER-500", httpx.Response(503, json={"message": "busy"}), None, "ozon_fbs_read_unavailable"),
    ("LOWER-OUT", httpx.Response(200, json={"result": {"posting_number": OTHER, "order_id": 4202}}), None, "ozon_fbs_scan_outside_release"),
    ("LOWER-BAD", httpx.Response(200, json={"result": {"posting_number": "not-a-posting", "order_id": 4202}}), None, "ozon_fbs_scan_mismatch"),
    ("LOWER-ORD", httpx.Response(200, json={"result": {"posting_number": POSTING, "order_id": 9999}}), None, "ozon_fbs_scan_mismatch"),
    (
        "EAN-PRODUCT-1",
        httpx.Response(200, json={"result": {"posting_number": POSTING, "order_id": 4202}}),
        httpx.Response(200, json=document(POSTING, quantity=1, status="awaiting_deliver", barcodes={"upper_barcode": "UP-1", "lower_barcode": "LOW-1"})),
        "ozon_fbs_scan_not_package_label",
    ),
    (
        "LOW-1",
        httpx.Response(200, json={"result": {"posting_number": POSTING, "order_id": 4202}}),
        httpx.Response(200, json=document(POSTING, quantity=2, status="awaiting_deliver", barcodes={"upper_barcode": "UP-1", "lower_barcode": "LOW-1"})),
        "ozon_fbs_scan_mismatch",
    ),
])
def test_label_scan_rejects_invalid_unrelated_non_package_and_mismatched_barcodes(
    barcode, lookup_resp, get_resp, expected_error,
):
    confirmed = {
        POSTING: {
            "posting_number": POSTING, "order_id": "4202", "status": "awaiting_deliver",
            "products": [{"sku": SKU, "offer_id": "MUG-A", "quantity": 1}],
        },
    }

    def handler(request):
        if request.url.path.endswith("/get-by-barcode"):
            assert lookup_resp is not None
            return lookup_resp
        assert get_resp is not None
        return get_resp

    with pytest.raises(ReleaseError, match=expected_error):
        with_seller(handler, lambda seller: seller.read_package_label(barcode, confirmed))
