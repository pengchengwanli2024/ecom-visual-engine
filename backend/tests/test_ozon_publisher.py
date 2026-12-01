import json
import asyncio

import httpx
import pytest

from app.commerce.listing_release import (
    ReleaseError,
    STATUS_CONFIRMED,
    STATUS_REJECTED,
    STATUS_UNKNOWN,
)
from app.commerce.ozon_publisher import OzonSellerPublisher

PAYLOAD = {
    "sku": "SCARF-01",
    "title": "Wool scarf",
    "price": 19.9,
    "currency": "RUB",
    "description_category_id": 17028922,
    "type_id": 937,
    "images": ["https://cdn.example.com/scarf.jpg"],
}


def run(coro):
    return asyncio.run(coro)


def _pub(handler) -> OzonSellerPublisher:
    transport = httpx.MockTransport(handler)
    return OzonSellerPublisher(
        "client-id",
        "api-key",
        "http://ozon.test",
        client=httpx.AsyncClient(transport=transport),
        poll_interval=0,
        poll_timeout=1,
    )


def test_imported_is_confirmed():
    def handler(request):
        if request.url.path == "/v3/product/import":
            return httpx.Response(200, json={"result": {"task_id": 42}})
        return httpx.Response(200, json={"result": {"items": [
            {"offer_id": "SCARF-01", "status": "imported"}]}})

    result = run(_pub(handler).publish(PAYLOAD, idempotency_key="k1"))
    assert result.status == STATUS_CONFIRMED
    assert result.external_ref == "42"


def test_failed_import_is_rejected():
    def handler(request):
        if request.url.path == "/v3/product/import":
            return httpx.Response(200, json={"result": {"task_id": 7}})
        return httpx.Response(200, json={"result": {"items": [
            {"offer_id": "SCARF-01", "status": "failed",
             "errors": [{"code": "price_too_low"}]}]}})

    result = run(_pub(handler).publish(PAYLOAD, idempotency_key="k"))
    assert result.status == STATUS_REJECTED
    assert "price_too_low" in str(result.detail)


def test_bad_request_is_rejected():
    def handler(request):
        return httpx.Response(400, json={"message": "invalid offer_id"})

    result = run(_pub(handler).publish(PAYLOAD, idempotency_key="k"))
    assert result.status == STATUS_REJECTED
    assert result.detail["status_code"] == 400


def test_server_error_is_unknown():
    def handler(request):
        return httpx.Response(503)

    assert run(_pub(handler).publish(PAYLOAD, idempotency_key="k")).status == STATUS_UNKNOWN


def test_network_error_is_unknown():
    def handler(request):
        raise httpx.ConnectError("boom", request=request)

    assert run(_pub(handler).publish(PAYLOAD, idempotency_key="k")).status == STATUS_UNKNOWN


def test_missing_offer_id_rejects():
    from app.commerce.listing_release import ReleaseError

    pub = _pub(lambda r: httpx.Response(200, json={"result": {"task_id": 1}}))
    with pytest.raises(ReleaseError):
        run(pub.publish({"title": "no sku"}, idempotency_key="k"))


def test_preflight_rejects_missing_category_before_dispatch():
    pub = _pub(lambda r: httpx.Response(500))
    with pytest.raises(ReleaseError, match="description_category_id"):
        pub.preflight({**PAYLOAD, "description_category_id": ""})


def test_credentials_required():
    from app.commerce.listing_release import ReleaseError

    with pytest.raises(ReleaseError):
        OzonSellerPublisher("", "", "http://ozon.test")

def test_dimensions_and_weight_are_sent_when_provided():
    captured = {}

    def handler(request):
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, json={"result": {"task_id": 7}})

    payload = dict(PAYLOAD, dimensions={"depth": 40, "width": 300, "height": 300}, weight=450)
    pub = _pub(handler)
    item = pub._item(payload)
    assert item["dimensions"] == {"depth": 40, "width": 300, "height": 300}
    assert item["weight"] == 450


def test_invalid_dimensions_are_rejected_before_dispatch():
    pub = _pub(lambda request: httpx.Response(200, json={}))
    for bad in ({"depth": 0, "width": 1, "height": 1}, {"depth": "x", "width": 1, "height": 1}, "nope"):
        with pytest.raises(ReleaseError) as exc:
            pub.preflight(dict(PAYLOAD, dimensions=bad))
        assert "dimensions" in str(exc.value)


def test_invalid_weight_is_rejected_before_dispatch():
    pub = _pub(lambda request: httpx.Response(200, json={}))
    for bad in (0, -5, "heavy"):
        with pytest.raises(ReleaseError) as exc:
            pub.preflight(dict(PAYLOAD, weight=bad))
        assert "weight" in str(exc.value)

