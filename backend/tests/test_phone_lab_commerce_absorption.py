"""Comprehensive tests for phone-lab e-commerce modules absorbed into EcomFlow Studio."""
from __future__ import annotations

import asyncio
from datetime import date, timedelta
from decimal import Decimal
import pytest

from app.agent import tools as agent_tools
from app.commerce import (
    enterprise_ledgers as ledgers,
    market_profiles,
    settlement_parser,
    shipping_models,
    shipping_packing,
    supply_quotes,
)
from app.workbench.authz import required_write_role


def test_market_profiles_includes_all_five_platforms_and_independent_dtc():
    res = market_profiles.list_markets(include_deferred=True)
    mids = {m["market_id"] for m in res["markets"]}
    assert {
        "ozon_ru",
        "amazon_us",
        "amazon_eu",
        "amazon_me",
        "tiktok_us",
        "tiktok_eu",
        "tiktok_me",
        "mercado_mx",
        "mercado_br",
        "mercado_cl",
        "mercado_co",
        "independent_dtc",
        "sea_deferred",
    } <= mids

    # Independent DTC compliance gate checks HS_CODE & DTC_PRIVACY_TERMS
    hold_res = market_profiles.compliance_preflight("independent_dtc", "electronics", "3PL", declared_certs=[])
    assert hold_res["status"] == "HOLD"
    assert "HS_CODE" in hold_res["missing_certifications"]
    assert "DTC_PRIVACY_TERMS" in hold_res["missing_certifications"]

    ready_res = market_profiles.compliance_preflight(
        "independent_dtc",
        "electronics",
        "3PL",
        declared_certs=["HS_CODE", "DTC_PRIVACY_TERMS", "CE"],
        entity_type="cross_border",
    )
    assert ready_res["status"] == "READY"


def test_market_unit_economics_brazil_icms_por_dentro_and_no_silent_fx():
    # Missing fx_rate when currencies differ -> fail-closed HOLD
    hold = market_profiles.calculate_unit_economics({
        "market_id": "amazon_us",
        "currency": "USD",
        "cogs_currency": "CNY",
        "gross_price": "39.99",
        "cogs": "55.00",
        "referral_fee_rate": "0.15",
        "fulfillment_fee": "4.50",
        "storage_fee": "0.40",
        "ad_rate": "0.10",
        "return_rate": "0.05",
        "return_loss_per_return": "4.50",
    })
    assert hold["status"] == "HOLD"
    assert "fx_rate" in hold["missing_fields"]

    # Brazil ICMS por dentro cascading tax calculation
    br = market_profiles.calculate_unit_economics({
        "market_id": "mercado_br",
        "currency": "USD",
        "cogs_currency": "USD",
        "gross_price": "40.00",
        "cogs": "10.00",
        "referral_fee_rate": "0.16",
        "fulfillment_fee": "4.00",
        "storage_fee": "0.20",
        "ad_rate": "0.05",
        "return_rate": "0.04",
        "return_loss_per_return": "3.00",
        "import_duty_rate": "0.20",
        "icms_rate": "0.20",
    })
    assert br["status"] == "CALCULATED"
    # 20% federal duty + 20% por dentro ICMS => 50% effective tax rate (20.00 on 40.00)
    assert Decimal(br["tax_or_withholding"]) == Decimal("20.00")


def test_3d_shipping_packing_and_supplier_tiered_quotes():
    cartons = [shipping_models.model_payload(m) for m in ("carton-s", "carton-m", "carton-l")]
    plans = shipping_packing.candidates(
        [
            {"sku": "GRINDER-1", "quantity": 20, "length_cm": 18, "width_cm": 10, "height_cm": 10, "weight_kg": 0.65},
        ],
        cartons,
        max_boxes=10,
    )
    assert len(plans) >= 1
    assert plans[0]["complete"] is True
    assert plans[0]["placed_units"] == 20
    assert plans[0]["box_count"] >= 1

    quotes_res = supply_quotes.compare_quotes(
        [
            {
                "quote_id": "Q1",
                "supplier": "Factory A",
                "currency": "CNY",
                "purchase_cost": "50.00",
                "lead_time_days": 10,
                "moq": 100,
                "source_ref": "ref-a",
                "valid_until": "2028-01-01",
                "packaging": {"length_cm": 18, "width_cm": 10, "height_cm": 10, "weight_kg": 0.6, "units_per_pack": 20},
                "price_tiers": [{"min_units": 500, "purchase_cost": "42.00"}],
            },
            {
                "quote_id": "Q2",
                "supplier": "Factory B",
                "currency": "CNY",
                "purchase_cost": "45.00",
                "lead_time_days": 14,
                "moq": 100,
                "source_ref": "ref-b",
                "valid_until": "2028-01-01",
                "packaging": {"length_cm": 18, "width_cm": 10, "height_cm": 10, "weight_kg": 0.6, "units_per_pack": 25},
                "price_tiers": [],
            },
        ],
        500,
    )
    assert quotes_res["single_currency_comparable"] is True
    assert quotes_res["recommended_quote_id"] == "Q1"
    q1 = next(i for i in quotes_res["items"] if i["quote_id"] == "Q1")
    assert q1["unit_price"] == "42.00"
    assert q1["goods_subtotal"] == "21000.00"


def test_settlement_parser_formula_neutralization_ozon_accrual_and_price_guard():
    csv_text = (
        "entry_id,order_id,sku,category,amount,currency,occurred_at\n"
        "=CMD,ORD-1,SKU-1,sale,100.00,USD,2026-12-01\n"
        "E2,ORD-1,SKU-1,commission,-15.00,USD,2026-12-01\n"
        "E3,ORD-1,SKU-1,fulfillment,-10.00,USD,2026-12-01\n"
    )
    parsed = settlement_parser.parse_settlement_payload("amazon", csv_text)
    assert parsed["formula_injection_neutralized"] is True
    assert parsed["sample_lines"][0]["entry_id"] == "'=CMD"
    assert parsed["by_currency"]["USD"]["net_contribution"] == "75.00"
    assert parsed["completeness"] == "COMPLETE"

    # Ozon 2026 /v1/finance/accrual/* JSON projection
    ozon_json = '[{"accrual_id":"AC-1","posting_number":"P-1","offer_id":"SKU-OZ","operation_type":"OperationAgentDeliveredToCustomer","amount":"2500.00","currency_code":"RUB","services":[{"name":"MarketplaceServiceItemFulfillment","price":"-320.00"}]}]'
    ozon_parsed = settlement_parser.parse_settlement_payload("ozon", ozon_json)
    assert ozon_parsed["line_count"] == 2
    assert ozon_parsed["by_currency"]["RUB"]["net_contribution"] == "2180.00"

    # Ozon anti-auto-action price floor guard
    guard = settlement_parser.evaluate_ozon_price_guard([
        {"offer_id": "SAFE", "price": "2490", "min_price": "2190", "currency_code": "RUB", "auto_action_enabled": "DISABLED"},
        {"offer_id": "RISKY", "price": "2490", "min_price": "2600", "currency_code": "RUB", "auto_action_enabled": "ENABLED"},
    ])
    assert guard["status"] == "RISK_DETECTED"
    assert guard["protected_count"] == 1
    assert guard["at_risk_count"] == 1


def test_enterprise_ledgers_compliance_catalog_warehouse_and_rbac(monkeypatch):
    store: dict[str, dict] = {}

    def fake_load(ws_id: str):
        doc = store.setdefault(ws_id, {})
        raw = doc.get(ledgers.SECTION_KEY)
        bucket = ledgers._default_bucket()
        if isinstance(raw, dict):
            for k, v in bucket.items():
                if type(raw.get(k)) is type(v):
                    bucket[k] = raw[k]
        return doc, bucket

    def fake_save(ws_id: str, doc: dict, bucket: dict):
        doc[ledgers.SECTION_KEY] = bucket
        store[ws_id] = doc

    monkeypatch.setattr(ledgers, "_load_bucket", fake_load)
    monkeypatch.setattr(ledgers, "_save_bucket", fake_save)

    async def _scenario():
        ws = "ws-enterprise-test"
        # 1. Secret metadata rejected fail-closed
        with pytest.raises(ledgers.EnterpriseLedgerError) as exc:
            await ledgers.upsert_certificate(
                ws,
                {
                    "sku_code": "SKU-A",
                    "market_id": "amazon_us",
                    "cert_type": "HTS_10",
                    "certificate_no": "8509.40.0040",
                    "metadata": {"api_key": "leaked"},
                    "confirmed": True,
                    "idempotency_key": "k-secret",
                },
                actor_id="u1",
            )
        assert exc.value.code == "forbidden_secret_key_in_metadata"

        # 2. Compliance gate starts HOLD, becomes PASS after HTS_10 + FCC upserts
        g0 = await ledgers.evaluate_compliance_gate(
            ws, sku_code="SKU-A", market_id="amazon_us", category="electronics", fulfillment_mode="FBA"
        )
        assert g0["verdict"] == "HOLD"
        assert "HTS_10" in g0["missing_certs"]

        exp_soon = (date.today() + timedelta(days=10)).isoformat()
        await ledgers.upsert_certificate(
            ws,
            {
                "sku_code": "SKU-A",
                "market_id": "amazon_us",
                "cert_type": "HTS_10",
                "certificate_no": "8509.40.0040",
                "confirmed": True,
                "idempotency_key": "k-hts",
            },
            actor_id="u1",
        )
        c_fcc = await ledgers.upsert_certificate(
            ws,
            {
                "sku_code": "SKU-A",
                "market_id": "amazon_us",
                "cert_type": "FCC",
                "certificate_no": "FCC-2026-991",
                "expiry_date": exp_soon,
                "confirmed": True,
                "idempotency_key": "k-fcc",
            },
            actor_id="u1",
        )
        # Idempotency replay returns same record
        c_fcc_replay = await ledgers.upsert_certificate(
            ws,
            {
                "sku_code": "SKU-A",
                "market_id": "amazon_us",
                "cert_type": "FCC",
                "certificate_no": "FCC-2026-991",
                "expiry_date": exp_soon,
                "confirmed": True,
                "idempotency_key": "k-fcc",
            },
            actor_id="u1",
        )
        assert c_fcc_replay["replayed"] is True

        g1 = await ledgers.evaluate_compliance_gate(
            ws,
            sku_code="SKU-A",
            market_id="amazon_us",
            category="electronics",
            fulfillment_mode="FBA",
            entity_type="cross_border",
        )
        assert g1["verdict"] == "PASS"
        assert len(g1["expiring_soon"]) == 1

        # 3. Canonical catalog rejects sea_deferred active fail-closed
        await ledgers.upsert_canonical_product(
            ws,
            {
                "canonical_sku": "SKU-A",
                "title": "Grinder Pro",
                "category": "electronics",
                "hs_code": "8509.40.0040",
                "unit_cost_cny": "55.00",
                "confirmed": True,
                "idempotency_key": "p-1",
            },
            actor_id="u1",
        )
        with pytest.raises(ledgers.EnterpriseLedgerError) as sea_exc:
            await ledgers.upsert_market_listing(
                ws,
                {
                    "canonical_sku": "SKU-A",
                    "market_id": "sea_deferred",
                    "listing_state": "active",
                    "confirmed": True,
                    "idempotency_key": "l-sea",
                },
                actor_id="u1",
            )
        assert sea_exc.value.code == "deferred_tier4_sea_activation_blocked"

        await ledgers.upsert_market_listing(
            ws,
            {
                "canonical_sku": "SKU-A",
                "market_id": "amazon_us",
                "site_code": "US",
                "fulfillment_mode": "FBA",
                "price": "39.99",
                "confirmed": True,
                "idempotency_key": "l-us",
            },
            actor_id="u1",
        )
        cat = await ledgers.get_canonical_catalog(ws)
        assert cat["product_count"] == 1
        assert cat["products"][0]["listings"][0]["compliance_verdict"] == "PASS"

        # 4. Warehouse FIFO lots & FBA 28-day low inventory fee risk
        await ledgers.upsert_warehouse_lot(
            ws,
            {
                "lot_id": "LOT-01",
                "canonical_sku": "SKU-A",
                "market_id": "amazon_us",
                "warehouse_code": "FBA-ONT8",
                "warehouse_type": "fba",
                "quantity_initial": 100,
                "quantity_remaining": 100,
                "cost_currency": "USD",
                "received_date": "2026-11-01",
                "unit_purchase_cost": "8.00",
                "unit_freight_cost": "1.50",
                "unit_duty_cost": "1.00",
                "unit_prep_cost": "0.50",
                "confirmed": True,
                "idempotency_key": "wh-1",
            },
            actor_id="u1",
        )
        # Missing velocity -> unmeasured (never fabricated)
        wh_unmeasured = await ledgers.get_warehouse_report(ws)
        assert wh_unmeasured["inventory_health"][0]["health_status"] == "unmeasured"

        # Velocity 10/day on 100 units => 10 days < 28d FBA threshold -> risk flagged
        wh_risk = await ledgers.get_warehouse_report(
            ws, daily_sales_velocity="10", fifo_preview_sku="SKU-A", fifo_preview_qty=40
        )
        assert wh_risk["inventory_health"][0]["fba_low_inventory_risk"] is True
        assert wh_risk["fifo_preview"]["total_allocated_cost"] == "440.00"

        # Revoke cert restores HOLD
        await ledgers.revoke_certificate(
            ws,
            {
                "cert_key": c_fcc["certificate"]["cert_key"],
                "reason": "replaced",
                "expected_record_sha256": c_fcc["certificate"]["record_sha256"],
                "confirmed": True,
                "idempotency_key": "rev-1",
            },
            actor_id="u1",
        )
        g2 = await ledgers.evaluate_compliance_gate(
            ws, sku_code="SKU-A", market_id="amazon_us", category="electronics", fulfillment_mode="FBA"
        )
        assert g2["verdict"] == "HOLD"

    asyncio.run(_scenario())

    # RBAC & MCP registration checks
    assert required_write_role("POST", "/api/commerce/enterprise/packing/plan") == "viewer"
    assert required_write_role("POST", "/api/commerce/enterprise/compliance/upsert") == "editor"
    for tool_name in (
        "commerce.market_profiles",
        "commerce.compliance_gate",
        "commerce.canonical_catalog",
        "commerce.warehouse_lots",
        "commerce.packing_plan",
        "commerce.north_star_scorecard",
    ):
        assert agent_tools.get_tool(tool_name) is not None
