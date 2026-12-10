"""用公开搜索页收集真实链接。搜不到就留空，不编造店铺地址。"""

from __future__ import annotations

import base64
import hashlib
import re
from html import unescape
from typing import Any, Callable
from urllib.parse import parse_qs, urljoin, urlparse

import httpx

from app.workbench.shape import assert_public_http_url, now_iso

_LINK = re.compile(r'class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', re.I | re.S)
_SNIPPET = re.compile(r'class="result__snippet"[^>]*>(.*?)</(?:a|td|span|div)>', re.I | re.S)
_TAG = re.compile(r"<[^>]+>")
_PRICE = re.compile(r"(?:[$€£¥]\s?\d+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?\s?(?:USD|EUR|GBP|元))")
_BING_RESULT = re.compile(
    r'<li class="b_algo".*?<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>(.*?)</a>'
    r"(.*?)</li>",
    re.I | re.S,
)
_BING_SNIPPET = re.compile(r"<p[^>]*>(.*?)</p>", re.I | re.S)


def unwrap_search_href(href: str) -> str | None:
    raw = unescape(href).strip()
    if raw.startswith("//"):
        raw = f"https:{raw}"
    parsed = urlparse(raw)
    if "uddg" in parse_qs(parsed.query):
        return parse_qs(parsed.query)["uddg"][0]
    bing_target = parse_qs(parsed.query).get("u", [""])[0]
    if parsed.netloc.endswith("bing.com") and bing_target.startswith("a1"):
        encoded = bing_target[2:]
        try:
            return base64.b64decode(encoded + "=" * (-len(encoded) % 4)).decode()
        except Exception:
            return None
    if parsed.netloc.endswith("duckduckgo.com"):
        return None
    return raw or None


def public_result_url(href: str) -> str | None:
    target = unwrap_search_href(href)
    if not target:
        return None
    try:
        return assert_public_http_url(target)
    except ValueError:
        return None


def _text(fragment: str) -> str:
    return re.sub(r"\s+", " ", unescape(_TAG.sub(" ", fragment))).strip()


def parse_search_html(html: str) -> list[dict]:
    snippets = [_text(item) for item in _SNIPPET.findall(html)]
    found: list[dict] = []
    seen: set[str] = set()
    for index, match in enumerate(_LINK.finditer(html)):
        url = public_result_url(match.group(1))
        title = _text(match.group(2))[:140]
        if not url or not title or url in seen:
            continue
        seen.add(url)
        snippet = snippets[index] if index < len(snippets) else ""
        found.append({"title": title, "url": url, "snippet": snippet[:240]})
        if len(found) >= 8:
            break
    return found


def parse_bing_html(html: str) -> list[dict]:
    found: list[dict] = []
    seen: set[str] = set()
    for match in _BING_RESULT.finditer(html):
        url = public_result_url(match.group(1))
        title = _text(match.group(2))[:140]
        if not url or not title or url in seen:
            continue
        snippet_match = _BING_SNIPPET.search(match.group(3))
        snippet = _text(snippet_match.group(1))[:240] if snippet_match else ""
        seen.add(url)
        found.append({"title": title, "url": url, "snippet": snippet})
        if len(found) >= 8:
            break
    return found


def _prices(rows: list[dict]) -> str:
    hits: list[str] = []
    for row in rows:
        hits.extend(_PRICE.findall(f"{row['title']} {row['snippet']}"))
    unique = list(dict.fromkeys(hits))[:4]
    return "、".join(unique) if unique else "公开摘要里没有标价"


def report_from_rows(keyword: str, market: str, platform: str, rows: list[dict], note: str = "") -> dict:
    titles = [row["title"] for row in rows]
    snippets = [row["snippet"] for row in rows if row["snippet"]]
    trends = [f"公开标题：{title}" for title in titles[:3]] or ["这次检索没有返回可引用的标题"]
    pains = [item for item in snippets if re.search(r"差评|问题|complaint|issue|problem", item, re.I)][:3]
    if not pains:
        pains = ["公开摘要里没有差评原文，打开链接后再核对"]
    points = [keyword]
    for title in titles[:2]:
        if title not in points:
            points.append(title[:40])
    summary = note or (
        f"按「{keyword}」检索到 {len(rows)} 条公开页面。"
        if rows
        else f"没有检索到「{keyword}」的公开页面，链接留空。"
    )
    return {
        "keyword": keyword,
        "market": market,
        "platform": platform,
        "summary": summary,
        "price_band": _prices(rows),
        "visual_trends": trends,
        "pain_points": pains,
        "selling_points": points[:4],
        "recommendations": [
            "勾选下面的真实链接，再送进提图",
            "主图留白只放一个卖点，字不要进底图",
        ]
        if rows
        else ["换一个更具体的型号或品牌词再检索"],
        "links": [
            {
                "title": row["title"],
                "url": row["url"],
                "snippet": row["snippet"],
                "source": "public-search",
            }
            for row in rows
        ],
        "created_at": now_iso(),
    }


def _clean_search_query(keyword: str, market: str, platform: str) -> str:
    """从下拉选项中提炼简洁的检索词，避免把斜杠/加号说明整段塞进搜索引擎。"""
    kw = re.sub(r"\s+", " ", (keyword or "").strip())
    extras: list[str] = []
    combined = f"{market} {platform}"
    for brand_token in ("Ozon", "Amazon", "TikTok", "Wildberries", "Shopify", "Temu", "AliExpress", "1688"):
        if brand_token.lower() in combined.lower() and brand_token.lower() not in kw.lower():
            extras.append(brand_token)
            if len(extras) >= 1:
                break
    return " ".join([kw, *extras]).strip()[:160]


async def search_public(keyword: str, market: str, platform: str) -> dict:
    query = _clean_search_query(keyword, market, platform)
    user_agent = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 Chrome/143.0 Safari/537.36"
    )
    last_error = ""
    # 优先使用国内外均通常可达的 Bing 公开搜索页，再回退 DuckDuckGo，避免国内服务器长时间卡死。
    for bing_url in ("https://cn.bing.com/search", "https://www.bing.com/search"):
        try:
            assert_public_http_url(bing_url)
            async with httpx.AsyncClient(timeout=5, follow_redirects=True) as client:
                response = await client.get(
                    bing_url,
                    params={"q": query},
                    headers={"User-Agent": user_agent, "Accept": "text/html"},
                )
            if response.status_code < 400:
                rows = parse_bing_html(response.text)
                if rows:
                    return report_from_rows(keyword, market, platform, rows)
            last_error = f"HTTP {response.status_code}"
        except Exception as exc:
            last_error = str(exc)
    try:
        assert_public_http_url("https://html.duckduckgo.com/html/")
        async with httpx.AsyncClient(timeout=4, follow_redirects=False) as client:
            response = await client.post(
                "https://html.duckduckgo.com/html/",
                data={"q": query},
                headers={"User-Agent": user_agent, "Accept": "text/html"},
            )
        rows = parse_search_html(response.text) if response.status_code < 400 else []
        if rows:
            return report_from_rows(keyword, market, platform, rows)
    except Exception as exc:
        if not last_error:
            last_error = str(exc)
    note = (
        f"当前服务器网络未能从公开搜索源抓取到「{keyword}」的结果（{last_error or '无匹配结果'}）。"
        "你可以直接切换到「链接提图/视频」粘贴 1688 / Amazon / Ozon 商品页链接，或在「产品文件夹」直接上传本地图。"
    )
    return report_from_rows(keyword, market, platform, [], note)


_MEDIA_TAG = re.compile(r"<(img|source|video)\b[^>]*>", re.I | re.S)
_MEDIA_SRC = re.compile(
    r"""(?:src|data-src|poster)\s*=\s*["']([^"']+)["']""",
    re.I,
)
_MEDIA_SRCSET = re.compile(r"""srcset\s*=\s*["']([^"']+)["']""", re.I)
_PAGE_TITLE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)

_SUPPLIER_HOST_SUFFIXES = (
    "1688.com",
    "alibaba.com",
    "aliexpress.com",
    "made-in-china.com",
    "globalsources.com",
    "taobao.com",
)
_COMPETITOR_HOST_SUFFIXES = (
    "amazon.",
    "ozon.ru",
    "wildberries.ru",
    "temu.com",
    "etsy.com",
    "ebay.",
    "shopify.com",
)
_SOURCE_URL_WORDS = (
    "wholesale",
    "supplier",
    "factory",
    "manufacturer",
    "oem",
    "odm",
    "bulk",
    "1688",
    "批发",
    "货源",
    "工厂",
)
_COMPETITOR_URL_WORDS = (
    "/product/",
    "/products/",
    "/item/",
    "/dp/",
    "/collections/",
    "review",
    "rating",
)


def infer_asset_role(
    url: str,
    *,
    title: str = "",
    html: str = "",
) -> dict[str, Any]:
    """Suggest source vs competitor without treating the guess as authoritative."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    path = f"{parsed.path}?{parsed.query}".lower()
    text = f"{title}\n{html[:500_000]}".lower()
    if any(host == suffix or host.endswith("." + suffix) for suffix in _SUPPLIER_HOST_SUFFIXES):
        return {
            "role": "source",
            "confidence": 0.96,
            "reason": f"{host} 是常见货源/批发平台域名",
        }
    if any(host == suffix.rstrip(".") or suffix in host for suffix in _COMPETITOR_HOST_SUFFIXES):
        return {
            "role": "competitor",
            "confidence": 0.92,
            "reason": f"{host} 是常见零售/竞品平台域名",
        }
    path_source_hits = [word for word in _SOURCE_URL_WORDS if word in path]
    if path_source_hits:
        return {
            "role": "source",
            "confidence": 0.82,
            "reason": "URL 出现货源信号：" + "、".join(path_source_hits[:3]),
        }
    source_hits = [
        word
        for word in ("minimum order", "min. order", "wholesale", "oem", "odm", "起订量", "批发")
        if word in text
    ]
    moq_structured = bool(
        re.search(r'"minimum(?:OrderQuantity|_order_quantity)"\s*:', html, re.I)
    )
    competitor_hits = [word for word in _COMPETITOR_URL_WORDS if word in path]
    structured_product = bool(
        re.search(r'"@type"\s*:\s*"Product"', html, re.I)
        or re.search(r'<meta\b[^>]*property=["\']og:type["\'][^>]*content=["\']product["\']', html, re.I)
        or re.search(r'<meta\b[^>]*content=["\']product["\'][^>]*property=["\']og:type["\']', html, re.I)
    )
    if (source_hits or moq_structured) and competitor_hits:
        return {
            "role": "unknown",
            "confidence": 0.0,
            "reason": (
                "URL 呈零售结构（" + "、".join(competitor_hits[:2]) + "），"
                "但页面出现起订量/批发信号（"
                + "、".join((source_hits or ["最小起订量"])[:2])
                + "），证据冲突，请人工确认"
            ),
        }
    if source_hits:
        return {
            "role": "source",
            "confidence": 0.65,
            "reason": "页面正文出现货源信号：" + "、".join(source_hits[:3]),
        }
    if moq_structured:
        return {
            "role": "source",
            "confidence": 0.72,
            "reason": "页面结构化数据包含最小起订量",
        }
    if competitor_hits:
        return {
            "role": "competitor",
            "confidence": 0.68,
            "reason": "URL 呈商品详情/零售结构：" + "、".join(competitor_hits[:3]),
        }
    if structured_product:
        return {
            "role": "competitor",
            "confidence": 0.62,
            "reason": "页面包含结构化商品/OpenGraph Product 信号",
        }
    return {
        "role": "unknown",
        "confidence": 0.0,
        "reason": "没有足够证据自动判断，请人工确认",
    }


def extract_html_media_items(
    url: str,
    html: str,
    *,
    allow_url_fn: Callable[[str], str] = assert_public_http_url,
    max_items: int = 24,
) -> dict[str, Any]:
    """从单页 HTML 提取并去重媒体资源，附带货源/竞品建议角色。"""
    clipped = html[:1_500_000]
    title_match = _PAGE_TITLE.search(clipped)
    title = re.sub(r"\s+", " ", title_match.group(1)).strip()[:120] if title_match else url
    role = infer_asset_role(url, title=title, html=clipped)
    items: list[dict[str, Any]] = []
    seen_media: set[str] = set()
    for tag_match in _MEDIA_TAG.finditer(clipped):
        tag_name = tag_match.group(1).lower()
        tag = tag_match.group(0)
        sources = [*_MEDIA_SRC.findall(tag)]
        for srcset in _MEDIA_SRCSET.findall(tag):
            sources.extend(
                part.strip().split(" ", 1)[0]
                for part in srcset.split(",")
                if part.strip()
            )
        for src in sources:
            if src.startswith("data:"):
                continue
            absolute = urljoin(url, src)
            if absolute in seen_media:
                continue
            try:
                allow_url_fn(absolute)
            except ValueError:
                continue
            is_video = tag_name == "video" or bool(
                re.search(r"\.(mp4|webm|m3u8)(\?|$)", absolute, re.I)
            )
            kind = "video" if is_video else "image"
            seen_media.add(absolute)
            items.append(
                {
                    "id": hashlib.sha256(absolute.encode()).hexdigest()[:12],
                    "url": absolute,
                    "media_type": kind,
                    "source_page": url,
                    "alt": "",
                    "role": role["role"],
                    "role_confidence": role["confidence"],
                    "role_reason": role["reason"],
                }
            )
            if len(items) >= max_items:
                break
        if len(items) >= max_items:
            break
    return {
        "source_url": url,
        "page_title": title,
        "suggested_role": role["role"],
        "role_confidence": role["confidence"],
        "role_reason": role["reason"],
        "items": items,
    }


async def extract_media(urls: list[str]) -> dict:
    pages = []
    async with httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
        for raw in urls[:8]:
            try:
                url = assert_public_http_url(str(raw))
                response = await client.get(url, headers={"User-Agent": "JaazStudio/1.0"})
                if response.status_code >= 400:
                    raise ValueError(f"页面返回 {response.status_code}")
                pages.append(extract_html_media_items(url, response.text))
            except Exception as exc:
                pages.append({"source_url": str(raw), "page_title": "", "items": [], "error": str(exc)})
    return {"pages": pages}
