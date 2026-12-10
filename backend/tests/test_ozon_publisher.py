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
from app.commerce.ozon_publisher import (
    OzonSellerPublisher,
    fetch_attribute_values,
    fetch_category_attributes,
    fetch_ozon_product_card,
)

PAYLOAD = {
    "sku": "CANDIDATE-01",
    "offer_id": "SCARF-01",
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


@pytest.mark.parametrize("code", [408, 409, 425, 429])
def test_ambiguous_http_client_errors_keep_offer_held(code):
    result = run(_pub(lambda _: httpx.Response(code)).publish(PAYLOAD, idempotency_key="k"))
    assert result.status == STATUS_UNKNOWN


def test_server_error_is_unknown():
    def handler(request):
        return httpx.Response(503)

    assert run(_pub(handler).publish(PAYLOAD, idempotency_key="k")).status == STATUS_UNKNOWN


def test_network_error_is_unknown():
    def handler(request):
        raise httpx.ConnectError("boom", request=request)

    assert run(_pub(handler).publish(PAYLOAD, idempotency_key="k")).status == STATUS_UNKNOWN


def test_candidate_sku_cannot_substitute_for_offer_id():
    def handler(_request):
        pytest.fail("a draft without an offer ID must never reach Ozon")

    draft = {key: value for key, value in PAYLOAD.items() if key != "offer_id"}
    with pytest.raises(ReleaseError, match="listing_ozon_offer_id_missing"):
        run(_pub(handler).publish(draft, idempotency_key="k"))


@pytest.mark.parametrize("offers", [["OTHER-01"], ["SCARF-01", "OTHER-01"]])
def test_unrelated_or_ambiguous_receipt_remains_unknown(offers):
    def handler(request):
        if request.url.path == "/v3/product/import":
            assert json.loads(request.content)["items"][0]["offer_id"] == "SCARF-01"
            return httpx.Response(200, json={"result": {"task_id": 42}})
        return httpx.Response(200, json={"result": {"items": [
            {"offer_id": offer_id, "status": "imported"} for offer_id in offers
        ]}})

    result = run(_pub(handler).publish(PAYLOAD, idempotency_key="k"))
    assert (result.status, result.external_ref) == (STATUS_UNKNOWN, "42")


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
    assert "dimensions" not in item
    assert (item["depth"], item["width"], item["height"], item["dimension_unit"]) == (40, 300, 300, "mm")
    assert (item["weight"], item["weight_unit"]) == (450, "g")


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


def test_fetch_category_attributes_success_and_error():
    def ok_handler(request):
        assert request.url.path == "/v1/description-category/attribute"
        body = json.loads(request.content)
        assert body["description_category_id"] == 41777465
        assert body["type_id"] == 93263
        return httpx.Response(
            200,
            json={
                "result": [
                    {"id": 9048, "name": "Модель", "is_required": False},
                    {"id": 85, "name": "Бренд", "is_required": True, "dictionary_id": 28732849},
                ]
            },
        )

    rows = run(
        fetch_category_attributes(
            "cid",
            "key",
            41777465,
            93263,
            "http://ozon.test",
            required_only=True,
            client=httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)),
        )
    )
    assert [row["id"] for row in rows] == [85]

    err_client = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(500)))
    with pytest.raises(ReleaseError, match="listing_ozon_attributes_unavailable"):
        run(fetch_category_attributes("cid", "key", 41777465, 93263, "http://ozon.test", client=err_client))


def test_fetch_attribute_values_uses_search_or_list_endpoint():
    seen_paths: list[str] = []

    def handler(request):
        seen_paths.append(request.url.path)
        return httpx.Response(
            200,
            json={"result": [{"id": 61576, "value": "серый", "info": "Grey"}]},
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    found = run(
        fetch_attribute_values(
            "cid", "key", 41777465, 93263, 10096, query="сер", base_url="http://ozon.test", client=client
        )
    )
    listed = run(
        fetch_attribute_values(
            "cid", "key", 41777465, 93263, 10096, query="", base_url="http://ozon.test", client=client
        )
    )
    assert seen_paths == [
        "/v1/description-category/attribute/values/search",
        "/v1/description-category/attribute/values",
    ]
    assert found[0]["id"] == 61576
    assert listed[0]["value"] == "серый"


def test_fetch_ozon_product_card_parses_and_fails_closed():
    def handler(request):
        assert request.url.path == "/v4/product/info/attributes"
        return httpx.Response(
            200,
            json={
                "result": [
                    {
                        "id": 123456789,
                        "offer_id": "SKU-EXAMPLE-01",
                        "images": [{"file_name": "https://cdn.example.com/1.jpg"}],
                        "depth": 0,
                        "width": 0,
                        "height": 0,
                        "weight": 0,
                    }
                ]
            },
        )

    card = run(
        fetch_ozon_product_card(
            "cid",
            "key",
            "SKU-EXAMPLE-01",
            base_url="http://ozon.test",
            client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        )
    )
    assert card["found"] is True
    assert card["product_id"] == 123456789
    assert card["images_count"] == 1
    assert card["missing_on_card"] == ["dimensions", "weight"]

    def fail_handler(request):
        raise httpx.ConnectError("offline", request=request)

    with pytest.raises(ReleaseError, match="listing_ozon_card_unavailable"):
        run(
            fetch_ozon_product_card(
                "cid",
                "key",
                "SKU-EXAMPLE-01",
                base_url="http://ozon.test",
                client=httpx.AsyncClient(transport=httpx.MockTransport(fail_handler)),
            )
        )

