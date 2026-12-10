"""Cost CSV: parsing, validation and round-trip."""
import pytest

from app.commerce.cost_csv import HEADER, CostCsvError, merge_profile, parse_rows, to_csv

GOOD = (
    "sku_code,currency,price,purchase_cost,domestic_shipping,packaging,fulfillment_cost,"
    "electronic_fee,commission_rate,payment_rate,return_rate,ad_rate\n"
    "SKU-1,EUR,19.9,8,1.5,0.4,2,0.3,0.15,0.02,0.03,0.1\n"
)


def test_header_only_is_no_rows():
    assert parse_rows("sku_code,price\n") == []


def test_missing_sku_code_column_is_rejected():
    with pytest.raises(CostCsvError) as caught:
        parse_rows("price,purchase_cost\n10,5\n")
    assert "sku_code" in str(caught.value)


def test_unknown_columns_are_rejected():
    with pytest.raises(CostCsvError) as caught:
        parse_rows("sku_code,prise\nSKU-1,10\n")
    assert "csv_unknown_columns" in str(caught.value)


def test_duplicate_columns_are_rejected_after_header_normalization():
    with pytest.raises(CostCsvError, match="csv_duplicate_columns"):
        parse_rows("sku_code,price, price\nSKU-1,10,5\n")


def test_no_cost_columns_is_rejected():
    with pytest.raises(CostCsvError):
        parse_rows("sku_code,note\nSKU-1,hello\n")


def test_valid_row_is_parsed():
    rows = parse_rows(GOOD)
    assert len(rows) == 1
    row = rows[0]
    assert row["line"] == 2
    assert row["sku_code"] == "SKU-1"
    assert row["error"] is None
    assert row["profile"]["price"] == 19.9
    assert row["profile"]["commission_rate"] == 0.15


def test_empty_cells_are_omitted_not_zero():
    rows = parse_rows("sku_code,currency,price,purchase_cost\nSKU-1,EUR,10,\n")
    assert rows[0]["profile"] == {"currency": "EUR", "price": 10.0}


def test_sparse_import_preserves_existing_costs_and_accepts_explicit_zero():
    current = {"currency": "EUR", "price": 19.9, "purchase_cost": 8, "packaging": 0.4}
    changes = parse_rows("sku_code,price,purchase_cost,packaging\nSKU-1,20,,0\n")[0]["profile"]

    assert merge_profile(current, changes) == {"currency": "EUR", "price": 20, "purchase_cost": 8, "packaging": 0}
    assert merge_profile(current, {}) == current


def test_currency_change_requires_all_known_amounts_and_preserves_rates():
    current = {"currency": "EUR", "price": 19.9, "purchase_cost": 0, "commission_rate": 0.15}

    with pytest.raises(CostCsvError, match="csv_currency_change_requires_amounts"):
        merge_profile(current, {"currency": "USD", "price": 25})

    assert merge_profile(current, {"currency": "USD", "price": 25, "purchase_cost": 0}) == {
        "currency": "USD", "price": 25, "purchase_cost": 0, "commission_rate": 0.15,
    }


def test_bad_number_only_fails_that_row():
    text = (
        "sku_code,price,purchase_cost\n"
        "SKU-1,10,5\n"
        "SKU-2,abc,5\n"
        "SKU-3,10,5\n"
    )
    rows = parse_rows(text)
    assert [row["error"] for row in rows] == [None, "invalid_price", None]


def test_negative_price_is_rejected_by_the_same_rules():
    rows = parse_rows("sku_code,price\nSKU-1,-1\n")
    assert rows[0]["error"] == "invalid_price"
    assert rows[0]["profile"] is None


def test_missing_sku_code_cell_is_reported():
    rows = parse_rows("sku_code,price\n,10\n")
    assert rows[0]["error"] == "csv_missing_sku_code"


def test_csv_round_trip():
    items = [
        {"sku_code": "SKU-1", "cost_profile": {"currency": "EUR", "price": 19.9}},
        {"sku_code": "SKU-2", "cost_profile": {}},
    ]
    text = to_csv(items)
    assert text.splitlines()[0] == ",".join(HEADER)
    rows = parse_rows(text)
    assert [row["sku_code"] for row in rows] == ["SKU-1", "SKU-2"]
    assert rows[0]["profile"]["price"] == 19.9
    assert rows[1]["profile"] == {}
