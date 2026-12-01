import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.commerce.listing_routes import PreflightBody, preflight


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
