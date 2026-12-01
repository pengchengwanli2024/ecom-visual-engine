from app.workbench.service import infer_asset_role


def test_supplier_platform_is_source():
    result = infer_asset_role("https://detail.1688.com/offer/123.html")
    assert result["role"] == "source"
    assert result["confidence"] >= 0.9


def test_retail_product_platform_is_competitor():
    result = infer_asset_role("https://www.amazon.de/dp/B012345")
    assert result["role"] == "competitor"
    assert "amazon" in result["reason"]


def test_wholesale_url_signal_is_source():
    result = infer_asset_role(
        "https://example-manufacturer.test/wholesale/ceramic-cup",
        title="Ceramic cup OEM factory",
    )
    assert result["role"] == "source"


def test_product_path_without_domain_evidence_is_competitor_suggestion():
    result = infer_asset_role("https://brand.test/products/ceramic-cup")
    assert result["role"] == "competitor"
    assert result["confidence"] < 0.8


def test_ambiguous_url_stays_unknown():
    result = infer_asset_role("https://brand.test/about")
    assert result["role"] == "unknown"
    assert result["confidence"] == 0


def test_structured_product_page_suggests_competitor():
    result = infer_asset_role(
        "https://unknown-brand.test/about",
        html='<script type="application/ld+json">{"@type":"Product"}</script>',
    )
    assert result["role"] == "competitor"
    assert "Product" in result["reason"]


def test_structured_minimum_order_suggests_source():
    result = infer_asset_role(
        "https://unknown-brand.test/about",
        html='{"minimumOrderQuantity": 100}',
    )
    assert result["role"] == "source"
    assert "最小起订量" in result["reason"]

def test_moq_text_wins_over_generic_retail_url():
    """最小起订量是明确证据，不能被 /item/ 这类通用 URL 词压过。"""
    result = infer_asset_role(
        "https://factory.test/item/9527",
        html="<div>Minimum order: 500 pieces. OEM/ODM available.</div>",
    )
    assert result["role"] == "unknown"
    assert "冲突" in result["reason"]
    assert result["confidence"] == 0


def test_moq_text_on_clean_url_is_source():
    result = infer_asset_role(
        "https://factory.test/scarf",
        html="<div>Minimum order: 500 pieces. OEM/ODM available.</div>",
    )
    assert result["role"] == "source"


def test_structured_moq_is_source():
    result = infer_asset_role(
        "https://factory.test/scarf",
        html='{"minimumOrderQuantity": 500}',
    )
    assert result["role"] == "source"
    assert result["confidence"] >= 0.7

