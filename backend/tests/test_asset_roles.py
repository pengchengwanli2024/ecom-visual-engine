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


def test_extract_html_media_items_deduplicates_and_detects_video():
    from app.workbench.research_search import extract_html_media_items

    html = """
    <html>
      <head><title>  Wool Scarf   Store </title></head>
      <body>
        <img src="/media/a.jpg" data-src="https://cdn.shop.test/media/a.jpg"
             srcset="/media/a.jpg 1x, https://cdn.shop.test/media/b.webp 2x" />
        <img src="data:image/png;base64,AAAA" />
        <video poster="/media/b.webp" src="/videos/demo.mp4?v=1"></video>
      </body>
    </html>
    """
    page = extract_html_media_items(
        "https://cdn.shop.test/products/scarf",
        html,
        allow_url_fn=lambda u: u,
    )
    assert page["page_title"] == "Wool Scarf Store"
    assert page["suggested_role"] == "competitor"
    urls = [(item["url"], item["media_type"]) for item in page["items"]]
    assert urls == [
        ("https://cdn.shop.test/media/a.jpg", "image"),
        ("https://cdn.shop.test/media/b.webp", "image"),
        ("https://cdn.shop.test/videos/demo.mp4?v=1", "video"),
    ]

