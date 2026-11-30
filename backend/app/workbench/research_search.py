"""用公开搜索页收集真实链接。搜不到就留空，不编造店铺地址。"""

from __future__ import annotations

import base64
import re
from html import unescape
from urllib.parse import parse_qs, urlparse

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


async def search_public(keyword: str, market: str, platform: str) -> dict:
    query = " ".join(part for part in (keyword, market, platform) if part).strip()
    user_agent = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 Chrome/143.0 Safari/537.36"
    )
    try:
        assert_public_http_url("https://html.duckduckgo.com/html/")
        async with httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
            response = await client.post(
                "https://html.duckduckgo.com/html/",
                data={"q": query[:180]},
                headers={"User-Agent": user_agent, "Accept": "text/html"},
            )
        rows = parse_search_html(response.text) if response.status_code < 400 else []
        if rows:
            return report_from_rows(keyword, market, platform, rows)
    except Exception:
        pass
    try:
        assert_public_http_url("https://www.bing.com/search")
        async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
            response = await client.get(
                "https://www.bing.com/search",
                params={"q": query[:180]},
                headers={"User-Agent": user_agent, "Accept": "text/html"},
            )
        if response.status_code < 400:
            rows = parse_bing_html(response.text)
            tokens = {
                token.lower()
                for token in re.findall(r"[A-Za-z0-9]{3,}", query)
            }
            rows = [
                row
                for row in rows
                if not tokens
                or any(
                    token
                    in f"{row['title']} {row['snippet']}".lower()
                    for token in tokens
                )
            ]
            if rows:
                return report_from_rows(keyword, market, platform, rows)
        note = f"公开搜索源返回 {response.status_code}，链接留空。"
    except Exception as exc:
        note = f"公开检索没有完成：{exc}"
    return report_from_rows(keyword, market, platform, [], note)
