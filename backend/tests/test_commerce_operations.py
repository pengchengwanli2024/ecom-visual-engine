from app.commerce import operations as ops
from app.commerce.routes import RestockBody, UnitEconomicsBody
from app.workbench.authz import required_write_role


def test_missing_inputs_hold_instead_of_zero():
    r = ops.unit_economics({"currency": "EUR", "price": 29.9})
    assert r["status"] == "HOLD"
    assert r["review_required"] is True
    assert r["marketplace_writes"] is False
    assert "purchase_cost" in r["missing"]
    assert r["contribution"] is None


def test_unit_economics_decimal_rounding():
    r = ops.unit_economics({
        "currency": "EUR", "price": 29.9,
        "purchase_cost": 8.0, "domestic_shipping": 1.5, "packaging": 0.4,
        "fulfillment_cost": 2.0, "electronic_fee": 0.3,
        "commission_rate": 0.15, "payment_rate": 0.02,
        "return_rate": 0.03, "ad_rate": 0.1,
    })
    assert r["status"] == "CALCULATED"
    # 每个费率项先各自四舍五入，再求和：
    #   固定成本 8.00+1.50+0.40+2.00+0.30 = 12.20
    #   佣金 4.485->4.49 支付 0.598->0.60 退货 0.897->0.90 广告 2.99
    #   合计 21.18，贡献 8.72，贡献率 0.291639
    assert r["total_cost"] == 21.18
    assert r["contribution"] == 8.72
    assert round(r["contribution_rate"], 4) == 0.2916


def test_invalid_values_raise():
    for bad in ({"price": "29.9"}, {"price": True}, {"price": -1}):
        payload = {
            "currency": "EUR", "price": 10, "purchase_cost": 1,
            "domestic_shipping": 0, "packaging": 0, "fulfillment_cost": 0,
            "electronic_fee": 0, "commission_rate": 0, "payment_rate": 0,
            "return_rate": 0, "ad_rate": 0,
        }
        payload.update(bad)
        try:
            ops.unit_economics(payload)
        except ValueError:
            continue
        raise AssertionError(f"expected ValueError for {bad}")


def test_rate_out_of_range_rejected():
    payload = {
        "currency": "EUR", "price": 10, "purchase_cost": 1, "domestic_shipping": 0,
        "packaging": 0, "fulfillment_cost": 0, "electronic_fee": 0,
        "commission_rate": 1.5, "payment_rate": 0, "return_rate": 0, "ad_rate": 0,
    }
    try:
        ops.unit_economics(payload)
    except ValueError as exc:
        assert "commission_rate" in str(exc)
    else:
        raise AssertionError("rate > 1 must be rejected")


def test_zero_sales_is_not_zero_restock():
    r = ops.restock_plan({"available": 10, "sold_units": 0, "window_days": 30,
                          "lead_time_days": 14, "safety_days": 7, "pack_size": 6})
    assert r["reason"] == "no_demand_observed"
    assert r["suggested_qty"] == 0
    assert r["days_of_cover"] is None


def test_restock_rounds_up_to_pack():
    r = ops.restock_plan({"available": 20, "sold_units": 300, "window_days": 30,
                          "lead_time_days": 14, "safety_days": 7, "pack_size": 12})
    # velocity=10/日, target=10*21=210, qty=190 -> ceil(190/12)=16 -> 192
    assert r["velocity"] == 10.0
    assert r["days_of_cover"] == 2.0
    assert r["target_units"] == 210
    assert r["suggested_qty"] == 192
    assert r["urgency"] == "P0"


def test_restock_missing_fields_hold():
    r = ops.restock_plan({"available": 20})
    assert r["status"] == "HOLD"
    assert "sold_units" in r["missing"]


def test_api_models_reject_unknown_and_coerced_fields():
    try:
        UnitEconomicsBody.model_validate({"price": "29.9"})
    except ValueError:
        pass
    else:
        raise AssertionError("numeric strings must not be silently coerced")

    try:
        UnitEconomicsBody.model_validate({"price": 10, "unknown_cost": 1})
    except ValueError:
        pass
    else:
        raise AssertionError("unknown fields must be rejected")

    try:
        RestockBody.model_validate({"available": True})
    except ValueError:
        pass
    else:
        raise AssertionError("boolean stock counts must be rejected")


def test_commerce_calculation_endpoints_are_viewer_operations():
    assert required_write_role("POST", "/api/commerce/unit-economics") == "viewer"
    assert required_write_role("POST", "/api/commerce/restock-plan") == "viewer"
    assert required_write_role("POST", "/api/commerce/restock-plan/from-snapshots") == "viewer"


def test_public_schema_does_not_invite_defaults():
    schema = ops.input_schema(ops.UNIT_FIELDS)
    assert schema["additionalProperties"] is False
    assert schema["properties"]["commission_rate"]["maximum"] == 1
    assert schema["properties"]["price"]["minimum"] == 0.01
