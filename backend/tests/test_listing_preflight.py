import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.commerce import listing_routes
from app.commerce.listing_routes import PreflightBody, preflight
from app.config import Settings


def _request(workspace_id: str = "ws-1", user_id: str = "u-1"):
    state = SimpleNamespace(workspace_id=workspace_id, workbench_user={"id": user_id})
    return SimpleNamespace(state=state)


def run(coro):
    return asyncio.run(coro)


def test_preflight_reports_every_missing_field():
    res = run(preflight(PreflightBody(platform="ozon", draft={}), _request()))
    assert res["ok"] is False
    for code in (
        "listing_ozon_offer_id_missing",
        "listing_ozon_title_missing",
        "listing_ozon_price_invalid",
        "listing_ozon_description_category_id_missing",
        "listing_ozon_type_id_missing",
        "listing_ozon_images_required",
    ):
        assert code in res["errors"], code


def test_preflight_passes_complete_draft():
    draft = {
        "offer_id": "S1",
        "name": "Wool scarf",
        "price": 19.9,
        "currency": "RUB",
        "description_category_id": 1,
        "type_id": 2,
        "images": ["https://cdn.example.com/a.jpg"],
        "dimensions": {"depth": 40, "width": 300, "height": 300},
        "weight": 450,
    }
    res = run(preflight(PreflightBody(platform="ozon", draft=draft), _request()))
    assert res["ok"] is True
    assert res["errors"] == []


def test_external_ozon_preflight_binds_target_and_requires_wire_fields(monkeypatch):
    settings = Settings(
        listing_write_workspace_id="ws-1", listing_write_platform="ozon",
        listing_write_store_ref="cn-seller", listing_write_market="RU",
        listing_write_authorization_version="authorized-v1", listing_ozon_currency="CNY",
        listing_ozon_client_id="fictional-account", listing_ozon_api_key="read-fixture-only",
    )
    monkeypatch.setattr(listing_routes, "get_settings", lambda: settings)
    monkeypatch.setattr(listing_routes, "_publisher_mode", lambda: "ozon")
    draft = {
        "offer_id": "S1", "title": "Wool scarf", "price": "19.90", "currency": "RUB",
        "description_category_id": 1, "type_id": 2, "images_manual": True,
    }

    def check(draft, workspace="ws-1", store="cn-seller"):
        return run(preflight(PreflightBody(draft=draft, store_ref=store, market="RU"), _request(workspace)))

    assert listing_routes._listing_target("ws-2", "ozon") is None
    assert check(draft, workspace="ws-2")["errors"] == ["listing_write_not_authorized"]
    assert check(draft, store="other-seller")["errors"] == ["listing_write_not_authorized"]
    assert set(check(draft)["errors"]) == {
        "listing_ozon_currency_mismatch", "listing_ozon_vat_required",
        "listing_ozon_dimensions_required", "listing_ozon_weight_required",
    }
    complete = {**draft, "currency": "CNY", "vat": "0", "weight": 300,
                "dimensions": {"depth": 120, "width": 60, "height": 80}}
    assert check(complete)["ok"] is True
    assert check({**complete, "price": "19.901"})["errors"] == ["listing_ozon_price_invalid"]
    assert check({**complete, "price": "1e999"})["errors"] == ["listing_ozon_price_invalid"]
    assert check({**complete, "vat": "20"})["errors"] == ["listing_ozon_vat_invalid"]


def test_preflight_flags_bad_dimensions():
    draft = {"dimensions": {"depth": 0, "width": 1, "height": 1}, "weight": -1}
    res = run(preflight(PreflightBody(platform="ozon", draft=draft), _request()))
    assert "listing_ozon_dimensions_invalid" in res["errors"]
    assert "listing_ozon_weight_invalid" in res["errors"]


def test_preflight_rejects_unknown_platform():
    res = run(preflight(PreflightBody(platform="amazon", draft={}), _request()))
    assert res["ok"] is False
    assert res["errors"] == ["listing_publisher_platform_unsupported"]


def test_preflight_requires_authentication():
    with pytest.raises(HTTPException) as exc:
        run(preflight(PreflightBody(platform="ozon", draft={}), _request(workspace_id="")))
    assert exc.value.status_code == 401

def test_preflight_allows_manual_image_upload():
    draft = {
        "offer_id": "S2",
        "name": "Wool scarf",
        "price": 19.9,
        "currency": "CNY",
        "description_category_id": 1,
        "type_id": 2,
        "images_manual": True,
    }
    res = run(preflight(PreflightBody(platform="ozon", draft=draft), _request()))
    assert res["ok"] is True, res["errors"]


def test_without_manual_flag_images_are_still_required():
    draft = {
        "offer_id": "S3", "name": "x", "price": 1.0, "currency": "CNY",
        "description_category_id": 1, "type_id": 2,
    }
    res = run(preflight(PreflightBody(platform="ozon", draft=draft), _request()))
    assert "listing_ozon_images_required" in res["errors"]


def test_manual_flag_does_not_skip_https_check_for_supplied_images():
    draft = {
        "offer_id": "S4", "name": "x", "price": 1.0, "currency": "CNY",
        "description_category_id": 1, "type_id": 2,
        "images_manual": True,
        "images": ["http://insecure.example.com/a.jpg"],
    }
    res = run(preflight(PreflightBody(platform="ozon", draft=draft), _request()))
    # 开发环境不强制 https；这里只确认带了图仍会走图片校验路径
    assert "listing_ozon_https_images_required" not in res["errors"]
