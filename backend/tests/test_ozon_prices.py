import asyncio
import hashlib
import json

import httpx
import pytest

from app.commerce.listing_release import ReleaseError, STATUS_REJECTED, STATUS_UNKNOWN
from app.commerce.ozon_prices import OzonPricePublisher, freeze_ozon_price


PRODUCT_ID = "9007199254740993"
OFFER_ID = "Offer-A01"


def run_with_seller(handler, operation):
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            publisher = OzonPricePublisher("seller-01", "test-key", "https://seller.test", "CNY", client=client)
            return await operation(publisher)
    return asyncio.run(run())


def publish(handler):
    payload = freeze_ozon_price(OFFER_ID, PRODUCT_ID, "123.4", "CNY")
    return run_with_seller(handler, lambda publisher: publisher.publish(payload, idempotency_key="price-1"))


def readback(handler):
    return run_with_seller(handler, lambda publisher: publisher.read_price(OFFER_ID, PRODUCT_ID))


def test_read_matches_both_identifiers_and_uses_base_price():
    body = (
        b'{"items":[{"offer_id":"Offer-A01","product_id":9007199254740993,'
        b'"price":{"price":123.40,"currency_code":"CNY","marketing_seller_price":98}}]}'
    )

    def handler(request):
        assert request.url.path == "/v5/product/info/prices"
        assert request.headers["Client-Id"] == "seller-01"
        assert json.loads(request.content) == {
            "cursor": "", "limit": 2, "filter": {"product_id": [PRODUCT_ID], "visibility": "ALL"},
        }
        return httpx.Response(200, content=body)

    observed = readback(handler)
    assert observed["product_id"] == PRODUCT_ID
    assert observed["offer_id"] == OFFER_ID
    assert observed["price"] == "123.40"
    assert observed["currency_code"] == "CNY"
    assert observed["source_sha256"] == hashlib.sha256(body).hexdigest()
    assert observed["observed_at"].endswith("+00:00")


@pytest.mark.parametrize("offer, product, currency", [
    ("offer-a01", PRODUCT_ID, "CNY"),
    (OFFER_ID, "9007199254740992", "CNY"),
    (OFFER_ID, PRODUCT_ID, "RUB"),
])
def test_read_rejects_another_offer_product_or_currency(offer, product, currency):
    row = {"offer_id": offer, "product_id": product, "price": {"price": "123.40", "currency_code": currency}}
    with pytest.raises(ReleaseError, match="ozon_price_read_mismatch"):
        readback(lambda _: httpx.Response(200, json={"items": [row]}))


def test_read_rejects_ambiguous_results():
    row = {"offer_id": OFFER_ID, "product_id": PRODUCT_ID, "price": {"price": "123.40", "currency_code": "CNY"}}
    for items in ([], [row, row]):
        with pytest.raises(ReleaseError, match="ozon_price_read_mismatch"):
            readback(lambda _: httpx.Response(200, json={"items": items}))


@pytest.mark.parametrize("price", [0, "0", "-1", "1.001", "NaN", "Infinity", True, "1e8", 45.30])
def test_freeze_rejects_inexact_or_non_positive_money(price):
    with pytest.raises(ReleaseError, match="ozon_price_invalid"):
        freeze_ozon_price(OFFER_ID, PRODUCT_ID, price, "CNY")


def test_write_sends_exact_price_and_stable_product_identity_with_no_other_fields():
    def handler(request):
        assert request.url.path == "/v1/product/import/prices"
        assert json.loads(request.content) == {
            "prices": [{"product_id": int(PRODUCT_ID), "price": "123.40", "currency_code": "CNY"}],
        }
        return httpx.Response(200, json={"result": [
            {"offer_id": OFFER_ID, "product_id": int(PRODUCT_ID), "updated": True, "errors": []},
        ]})

    receipt = publish(handler)
    assert receipt.status == STATUS_UNKNOWN
    assert receipt.detail["outcome"] == "ozon_price_receipt_accepted"
    assert len(receipt.detail["source_sha256"]) == 64


def test_only_explicit_match_with_errors_is_a_rejection():
    row = {"offer_id": OFFER_ID, "product_id": PRODUCT_ID, "updated": False, "errors": [{"code": "PRICE_TOO_LOW"}]}
    rejected = publish(lambda _: httpx.Response(200, json={"result": [row]}))
    assert rejected.status == STATUS_REJECTED
    assert rejected.detail["errors"] == [{"code": "PRICE_TOO_LOW"}]
    for ambiguous in (
        [],
        [row, row],
        [{**row, "offer_id": "OTHER"}],
        [{**row, "product_id": 12}],
        [{**row, "errors": []}],
        [{**row, "updated": True}],
    ):
        assert publish(lambda _: httpx.Response(200, json={"result": ambiguous})).status == STATUS_UNKNOWN


def test_timeout_sends_once_and_stays_unknown():
    calls = []

    def handler(request):
        calls.append(request.url.path)
        raise httpx.ReadTimeout("receipt lost", request=request)

    assert publish(handler).status == STATUS_UNKNOWN
    assert calls == ["/v1/product/import/prices"]
