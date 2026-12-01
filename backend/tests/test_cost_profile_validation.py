"""Partial cost profile validation: incomplete is fine, invalid is not."""
import pytest

from app.commerce import operations as ops


def test_empty_profile_is_allowed():
    ops.validate_partial({})


def test_partial_profile_is_allowed():
    ops.validate_partial({"currency": "EUR", "price": 10.0})


@pytest.mark.parametrize("payload", [
    {"price": -1},
    {"price": 0},
    {"purchase_cost": -0.01},
    {"commission_rate": 1.5},
    {"currency": "eur"},
    {"currency": "EURO"},
    {"price": "10"},
    {"purchase_cost": True},
])
def test_invalid_values_are_rejected(payload):
    with pytest.raises(ValueError):
        ops.validate_partial(payload)


def test_valid_full_profile_passes():
    ops.validate_partial({
        "currency": "EUR", "price": 19.9, "purchase_cost": 8, "domestic_shipping": 1.5,
        "packaging": 0.4, "fulfillment_cost": 2, "electronic_fee": 0.3,
        "commission_rate": 0.15, "payment_rate": 0.02, "return_rate": 0.03, "ad_rate": 0.1,
    })
