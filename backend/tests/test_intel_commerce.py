"""经营域建议：库存与快照状态（纯函数，不连库）。"""
from dataclasses import replace
from datetime import datetime, timedelta, timezone

from app.commerce.collection_service import Snapshot, build_operating_overview, validate_snapshot
from app.intel.advisor import build_suggestions

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def _sales(payload, observed_hours_ago=1):
    return Snapshot(
        id="s1", workspace_id="w", platform="ozon", store_ref="shop-1", kind="sales",
        observed_at=NOW - timedelta(hours=observed_hours_ago), source_ref="fixture-sales",
        source_sha256="0" * 64,
        payload=validate_snapshot("sales", payload), created_by="t",
    )


def _inventory(payload, observed_hours_ago=1):
    return Snapshot(
        id="i1", workspace_id="w", platform="ozon", store_ref="shop-1", kind="inventory",
        observed_at=NOW - timedelta(hours=observed_hours_ago), source_ref="fixture-inventory",
        source_sha256="0" * 64,
        payload=validate_snapshot("inventory", payload), created_by="t",
    )


def _overview(sales_rows, inventory_rows, *, observed_hours_ago=1, traceable=True):
    period_end = NOW - timedelta(hours=observed_hours_ago)
    period_start = period_end - timedelta(days=10)
    sales = _sales({
        "currency": "EUR",
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "rows": [
            {"sku": sku, "units": units, "orders": 1, "gross_revenue": "100.00", "refunds": "0.00"}
            for sku, units in sales_rows
        ],
    }, observed_hours_ago)
    inventory = _inventory({
        "warehouse": "main",
        "rows": [{"sku": sku, "available": available, "inbound": 0, "reserved": 0}
                 for sku, available in inventory_rows],
    }, observed_hours_ago)
    if not traceable:
        sales = replace(sales, source_ref="")
    return build_operating_overview(sales, inventory, now=NOW)


def suggest_commerce(overview):
    return build_suggestions(
        tasks=[], skus=[], releases=[], collections=[],
        now=NOW, threshold=7.5, window_hours=24, commerce=overview,
    )


def by_id(items):
    return {item["id"]: item for item in items}


def test_missing_snapshots_say_so_instead_of_inventing_stock():
    items = suggest_commerce(build_operating_overview(None, None, now=NOW))
    item = by_id(items)["commerce_not_connected"]
    assert item["severity"] == "low"
    assert item["action"] is None
    assert "sales_snapshot" in item["detail"]


def test_stale_snapshot_is_flagged():
    overview = _overview([("A", 10)], [("A", 99)], observed_hours_ago=30)
    items = suggest_commerce(overview)
    assert "commerce_snapshot_stale" in by_id(items)


def test_future_inventory_snapshot_cannot_generate_a_stock_recommendation():
    overview = _overview([("A", 10)], [("A", 0)], observed_hours_ago=-1)
    assert overview["status"] == "HOLD"
    assert "commerce_snapshot_observed_at_future" in overview["missing"]
    items = suggest_commerce(overview)
    assert list(by_id(items)) == ["commerce_snapshot_time_invalid"]
    assert items[0]["action"] is None


def test_untraceable_snapshot_only_produces_review_advice():
    items = suggest_commerce(_overview([("A", 10)], [("A", 0)], traceable=False))
    assert list(by_id(items)) == ["commerce_snapshot_source_missing"]
    assert items[0]["action"] is None


def test_out_of_stock_is_high_priority():
    overview = _overview([("A", 10)], [("A", 0)])
    item = by_id(suggest_commerce(overview))["stock_out:A"]
    assert item["severity"] == "high"
    assert item["action"] is None


def test_low_cover_mentions_days():
    # 10 天卖 10 件 = 1 件/天；库存 3 件 -> 覆盖 3 天
    overview = _overview([("B", 10)], [("B", 3)])
    item = by_id(suggest_commerce(overview))["low_cover:B"]
    assert item["severity"] == "medium"
    assert "3.0" in item["detail"] or "3 天" in item["detail"]


def test_incomplete_sku_is_low_priority():
    overview = _overview([("C", 5)], [])
    item = by_id(suggest_commerce(overview))["inventory_incomplete:C"]
    assert item["severity"] == "low"


def test_stock_advice_is_capped_to_avoid_flooding():
    sales_rows = [(f"SKU{i}", 10) for i in range(12)]
    inventory_rows = [(f"SKU{i}", 0) for i in range(12)]
    items = [item for item in suggest_commerce(_overview(sales_rows, inventory_rows))
             if item["rule"] == "stock_out"]
    assert len(items) == 5


def test_healthy_stock_produces_no_advice():
    overview = _overview([("D", 1)], [("D", 500)])
    assert not [item for item in suggest_commerce(overview) if item["rule"] in
                {"stock_out", "low_cover", "inventory_incomplete"}]


def test_no_overview_means_no_commerce_advice():
    items = build_suggestions(tasks=[], skus=[], releases=[], collections=[],
                              now=NOW, threshold=7.5, window_hours=24)
    assert not [item for item in items if item["rule"].startswith(("commerce_", "stock_", "low_cover", "inventory_"))]
