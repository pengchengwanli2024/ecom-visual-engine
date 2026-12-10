"""Web search + page fetching for Inkling Hub.

Tool shapes follow the web tools in hermes-agent (MIT) and the tool-result
contract in deepseek-harness; see docs/AGENT_ABSORPTION.md.

Server egress notes (verified 2026-12-01): Sogou reachable and returns good
e-commerce results; Bing CN returns low-quality localised results; Google,
DuckDuckGo, Brave and Wikipedia are unreachable from this network; Ozon and
Amazon answer with bot walls. So: Sogou first, Bing as a fallback, and every
fetch reports whether the page was actually readable.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import socket
from html import unescape
from typing import Any, Optional
from urllib.parse import urlparse, urljoin

import httpx

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
}
BLOCK_MARKERS = (
    "antibot captcha",
    "verify you are human",
    "confirm you are not a robot",
    "error 1020",
    "access denied",
    "unusual traffic",
    "请完成安全验证",
    "滑动验证",
    "人机验证",
)
SKIP_HOSTS = ("sogou.com", "sm.cn")
MAX_BYTES = 3 * 1024 * 1024


class FetchError(RuntimeError):
    pass


def _text(fragment: str) -> str:
    value = re.sub(r"<!--.*?-->", "", fragment or "")
    value = re.sub(r"<[^>]+>", "", value)
    return re.sub(r"\s+", " ", unescape(value)).strip()


def _decode_js(value: str) -> str:
    if "\\u" not in value:
        return value
    try:
        return json.loads('"' + value.replace('"', '\\"') + '"')
    except Exception:
        return re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), value)


async def _public_host(host: str) -> bool:
    """Reject private / loopback / link-local targets (SSRF guard)."""
    if not host:
        return False
    if host.lower() in ("localhost",):
        return False
    try:
        infos = await asyncio.get_running_loop().run_in_executor(
            None, lambda: socket.getaddrinfo(host, None)
        )
    except Exception:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            return False
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return False
    return True


async def assert_public_url(url: str) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https"):
        raise FetchError("只支持 http/https 链接")
    if not await _public_host(parsed.hostname or ""):
        raise FetchError("拒绝访问内网地址")
    return url.strip()


def _clean_result_url(raw: str) -> Optional[str]:
    value = unescape(raw).strip().replace("\\/", "/")
    if value.startswith("//"):
        value = "https:" + value
    if not value.startswith("http"):
        return None
    host = urlparse(value).hostname or ""
    if any(host.endswith(h) for h in SKIP_HOSTS):
        return None
    return value


def _row(title: str, url: str, snippet: str, engine: str) -> dict[str, Any]:
    return {
        "title": title[:120],
        "url": url,
        "snippet": snippet[:260],
        "domain": urlparse(url).hostname or "",
        "engine": engine,
    }


async def _search_baidu(client: httpx.AsyncClient, query: str, limit: int) -> list[dict[str, Any]]:
    resp = await client.get("https://www.baidu.com/s", params={"wd": query[:180]})
    html = resp.text
    snippets = [_text(item) for item in re.findall(
        r'<div[^>]+class="[^"]*c-abstract[^"]*"[^>]*>(.*?)</div>', html, re.S)]
    rows: list[dict[str, Any]] = []
    pattern = re.compile(r'<h3[^>]*class="[^"]*t[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>(.*?)</a>', re.S)
    for index, match in enumerate(pattern.finditer(html)):
        url = _clean_result_url(match.group(1))
        title = _text(match.group(2))
        if not url or not title:
            continue
        snippet = snippets[index] if index < len(snippets) else ""
        rows.append(_row(title, url, snippet, "baidu"))
        if len(rows) >= limit:
            break
    return rows


async def _search_so(client: httpx.AsyncClient, query: str, limit: int) -> list[dict[str, Any]]:
    resp = await client.get("https://www.so.com/s", params={"q": query[:180]})
    html = resp.text
    snippets = [_text(item) for item in re.findall(
        r'<p[^>]+class="[^"]*res-desc[^"]*"[^>]*>(.*?)</p>', html, re.S)]
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    pattern = re.compile(r'<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>(.*?)</a>', re.S)
    for index, match in enumerate(pattern.finditer(html)):
        title = _text(match.group(2))
        if not title:
            continue
        # 360 wraps links; the real target sits in data-mdurl inside the result card.
        window = html[match.end(): match.end() + 6000]
        real = re.search(r'data-mdurl="(https?://[^"]+)"', window)
        url = _clean_result_url(real.group(1)) if real else None
        if not url:
            url = _clean_result_url(match.group(1))
        if not url or url in seen:
            continue
        if any((urlparse(url).hostname or "").endswith(h) for h in SKIP_HOSTS):
            continue
        seen.add(url)
        snippet = snippets[index] if index < len(snippets) else ""
        rows.append(_row(title, url, snippet, "so"))
        if len(rows) >= limit:
            break
    return rows


async def _search_sogou(client: httpx.AsyncClient, query: str, limit: int) -> list[dict[str, Any]]:
    resp = await client.get("https://www.sogou.com/web", params={"query": query[:180]})
    html = resp.text
    if len(html) < 20000:
        raise FetchError("sogou 反爬验证页")
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    pattern = re.compile(r'\{"url":"(.*?)","title":"(.*?)","content":"(.*?)"')
    for match in pattern.finditer(html):
        url = _clean_result_url(match.group(1))
        if not url or url in seen:
            continue
        title = _text(_decode_js(match.group(2)))
        snippet = _text(_decode_js(match.group(3)))
        if not title:
            continue
        seen.add(url)
        rows.append(_row(title, url, snippet, "sogou"))
        if len(rows) >= limit:
            break
    return rows


async def _search_bing(client: httpx.AsyncClient, query: str, limit: int) -> list[dict[str, Any]]:
    resp = await client.get("https://cn.bing.com/search",
                            params={"q": query[:180], "ensearch": "1", "setlang": "en"})
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for match in re.finditer(r'<h2[^>]*><a[^>]*href="([^"]+)"[^>]*>(.*?)</a>', resp.text, re.S):
        url = _clean_result_url(match.group(1))
        title = _text(match.group(2))
        if not url or not title or url in seen:
            continue
        seen.add(url)
        rows.append(_row(title, url, "", "bing"))
        if len(rows) >= limit:
            break
    return rows


async def _resolve(client: httpx.AsyncClient, url: str) -> str:
    """Baidu/360 wrap results in redirect links; resolve them safely to the real public page."""
    from urllib.parse import urljoin

    host = urlparse(url).hostname or ""
    if not any(host.endswith(h) for h in ("baidu.com", "so.com", "bing.com")):
        return url
    current = url
    try:
        for _ in range(5):
            safe_url = await assert_public_url(current)
            resp = await client.get(safe_url, follow_redirects=False, timeout=10)
            if resp.is_redirect and resp.headers.get("location"):
                current = urljoin(safe_url, resp.headers["location"])
                continue
            final = str(resp.url)
            if final and not any((urlparse(final).hostname or "").endswith(h) for h in SKIP_HOSTS):
                return await assert_public_url(final)
            break
    except Exception:
        pass
    return url


def rank_results(rows: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
    tokens = [t for t in re.findall(r"[A-Za-z0-9\u4e00-\u9fa5]{2,}", query.lower()) if len(t) > 1]
    if not tokens:
        return rows

    def score(row: dict[str, Any]) -> float:
        blob = (row["title"] + " " + row["snippet"]).lower()
        return sum(1 for t in tokens if t in blob) / len(tokens)

    scored = [(score(r), r) for r in rows]
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [r for s, r in scored]


PORTALS = (
    ("1688", "1688.com"),
    ("阿里巴巴", "alibaba.com"),
    ("alibaba", "alibaba.com"),
    ("中国制造", "made-in-china.com"),
    ("made-in-china", "made-in-china.com"),
    ("亚马逊", "amazon.com"),
    ("amazon", "amazon.com"),
    ("ozon", "ozon.ru"),
    ("tiktok", "tiktok.com"),
    ("雨果", "cifnews.com"),
    ("36氪", "36kr.com"),
    ("知乎", "zhihu.com"),
)


async def search(query: str, limit: int = 8) -> dict[str, Any]:
    query = (query or "").strip()
    if not query:
        raise FetchError("查询词为空")
    errors: list[str] = []
    rows: list[dict[str, Any]] = []
    timeout = httpx.Timeout(connect=8.0, read=15.0, write=8.0, pool=5.0)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True, headers=HEADERS) as client:
        for engine in (_search_baidu, _search_so, _search_sogou):
            try:
                part = await engine(client, query, limit)
            except Exception as exc:
                errors.append("%s: %s" % (engine.__name__, exc))
                continue
            rows.extend(part)
            if len(rows) >= limit * 2:
                break
        if not rows:
            try:
                rows = await _search_bing(client, query, limit)
            except Exception as exc:
                errors.append("bing: %s" % exc)
        # 门户定向取数：用户提到具体平台时，追加 site: 检索
        lowered = query.lower()
        targets: list[str] = []
        for word, domain in PORTALS:
            if word in lowered or word in query:
                if domain not in targets:
                    targets.append(domain)
        for domain in targets[:2]:
            try:
                extra = await _search_so(client, "%s site:%s" % (query, domain), max(2, limit // 2))
            except Exception:
                continue
            for row in extra:
                row["engine"] = "portal"
            rows.extend(extra)
        rows = rank_results(rows, query)[: limit * 2]
        if rows:
            resolved = await asyncio.gather(*[_resolve(client, row["url"]) for row in rows])
            for row, url in zip(rows, resolved):
                if url != row["url"]:
                    row["url"] = url
                    row["domain"] = urlparse(url).hostname or ""
    unique: list[dict[str, Any]] = []
    seen: set[str] = set()
    per_domain: dict[str, int] = {}
    blocked_hosts = ("so.com", "baidu.com", "sogou.com", "bing.com", "360.cn")
    for row in rows:
        host = urlparse(row["url"]).hostname or ""
        if any(host == h or host.endswith("." + h) for h in blocked_hosts):
            continue
        key = row["url"].split("?")[0].split("#")[0].rstrip("/")
        if key in seen:
            continue
        count = per_domain.get(host, 0)
        if count >= 2:
            continue
        per_domain[host] = count + 1
        seen.add(key)
        unique.append(row)
    return {"query": query, "count": len(unique), "results": unique, "errors": errors}


def _readable(html: str, base_url: str) -> tuple[str, str, str]:
    """Return (title, text, description) using a small readability heuristic."""
    title = ""
    match = re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I)
    if match:
        title = _text(match.group(1))[:200]
    og = re.search(r'<meta[^>]+property="og:title"[^>]+content="([^"]*)"', html, re.I)
    if og:
        title = _text(og.group(1))[:200] or title
    desc = ""
    for pattern in (
        r'<meta[^>]+name="description"[^>]+content="([^"]*)"',
        r'<meta[^>]+property="og:description"[^>]+content="([^"]*)"',
    ):
        found = re.search(pattern, html, re.I)
        if found:
            desc = _text(found.group(1))[:400]
            break
    body = re.sub(r"<(script|style|noscript|svg|iframe)[^>]*>.*?</\1>", " ", html, flags=re.S | re.I)
    body = re.sub(r"<!--.*?-->", " ", body, flags=re.S)
    main = None
    for pattern in (r"<article[^>]*>(.*?)</article>", r"<main[^>]*>(.*?)</main>"):
        found = re.search(pattern, body, re.S | re.I)
        if found and len(found.group(1)) > 400:
            main = found.group(1)
            break
    if main is None:
        main = body
    main = re.sub(r"<(nav|header|footer|aside|form)[^>]*>.*?</\1>", " ", main, flags=re.S | re.I)
    main = re.sub(r"</(p|div|li|h[1-6]|tr|br)>", "\n", main, flags=re.I)
    main = re.sub(r"<br\s*/?>", "\n", main, flags=re.I)
    main = re.sub(r"<[^>]+>", " ", main)
    lines = [re.sub(r"[ \t\u00a0]+", " ", line).strip() for line in unescape(main).splitlines()]
    lines = [line for line in lines if line and len(line) > 1]
    deduped: list[str] = []
    for line in lines:
        if deduped and line == deduped[-1]:
            continue
        deduped.append(line)
    text = "\n".join(deduped)
    return title, text, desc


def detect_block(html: str, text: str) -> bool:
    low = (html[:200000] + " " + text[:2000]).lower()
    return any(marker in low for marker in BLOCK_MARKERS)


async def fetch(url: str, max_chars: int = 12000) -> dict[str, Any]:
    from urllib.parse import urljoin

    current_url = await assert_public_url(url)
    result: dict[str, Any] = {"url": current_url, "engine": "httpx", "blocked": False, "chars": 0}
    status = 0
    html = ""
    final_url = current_url
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=20.0, write=10.0, pool=5.0),
            follow_redirects=False, headers=HEADERS,
        ) as client:
            for _ in range(5):
                safe_url = await assert_public_url(current_url)
                async with client.stream("GET", safe_url) as resp:
                    if resp.is_redirect and resp.headers.get("location"):
                        current_url = urljoin(safe_url, resp.headers["location"])
                        continue
                    status = resp.status_code
                    chunks: list[bytes] = []
                    size = 0
                    async for chunk in resp.aiter_bytes():
                        size += len(chunk)
                        if size > MAX_BYTES:
                            break
                        chunks.append(chunk)
                    html = b"".join(chunks).decode(resp.encoding or "utf-8", "replace")
                    final_url = str(resp.url)
                    break
            else:
                raise FetchError("重定向次数过多")
    except FetchError:
        raise
    except Exception as exc:
        raise FetchError("抓取失败：%s" % exc) from exc
    result["status"] = status
    result["final_url"] = final_url
    result["title"], text, desc = _readable(html, url)
    result["description"] = desc
    result["blocked"] = detect_block(html, text) or (status >= 400 and not text)
    result["text"] = text[:max_chars]
    result["chars"] = len(text)
    result["ok"] = 200 <= status < 300 and not result["blocked"] and len(text) >= 300
    return result


def extract_product(html: str) -> dict[str, Any]:
    data: dict[str, Any] = {}
    for match in re.finditer(r'<script[^>]+type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S | re.I):
        try:
            payload = json.loads(match.group(1).strip())
        except Exception:
            continue
        items = payload if isinstance(payload, list) else [payload]
        for item in items:
            if isinstance(item, dict) and str(item.get("@type", "")).lower() == "product":
                data.setdefault("name", item.get("name"))
                offers = item.get("offers") or {}
                if isinstance(offers, list) and offers:
                    offers = offers[0]
                if isinstance(offers, dict):
                    data.setdefault("price", offers.get("price"))
                    data.setdefault("currency", offers.get("priceCurrency"))
                data.setdefault("brand", (item.get("brand") or {}).get("name") if isinstance(item.get("brand"), dict) else item.get("brand"))
                agg = item.get("aggregateRating") or {}
                if isinstance(agg, dict):
                    data.setdefault("rating", agg.get("ratingValue"))
                    data.setdefault("reviews", agg.get("reviewCount"))
                images = item.get("image")
                if isinstance(images, list) and images:
                    data.setdefault("image", images[0])
                elif isinstance(images, str):
                    data.setdefault("image", images)
    if not data:
        return {}
    return {k: v for k, v in data.items() if v not in (None, "", [])}
