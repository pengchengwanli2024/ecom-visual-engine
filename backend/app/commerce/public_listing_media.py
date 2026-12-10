"""Verify the exact anonymous HTTPS image URLs that will leave the listing ledger."""

from __future__ import annotations

import asyncio
import hashlib
from contextlib import aclosing
from urllib.parse import quote

import httpx
from httpx import AsyncClient

from app.commerce.listing_release import ReleaseError
from app.services.storage import join_public_url
from app.workbench.shape import assert_public_http_url

LISTING_IMAGE_MAX_BYTES = 15 * 1024 * 1024


def is_canonical_public_image(url: str, base: str, key: str) -> bool:
    try:
        origin = httpx.URL(base)
    except httpx.InvalidURL:
        return False
    if origin.scheme != "https" or not origin.host or origin.userinfo or "?" in base or "#" in base:
        return False
    return url == join_public_url(base, quote(key))


async def verify_public_images(images: list[tuple[str, str]]) -> None:
    """Compare public responses with the independently approved private object bytes."""
    limit = asyncio.Semaphore(4)

    async def check(client: AsyncClient, url: str, expected_sha: str) -> str | None:
        async with limit:
            try:
                # A fresh request carries no cookies, even when the CDN set one on another image.
                request = httpx.Request("GET", url, headers={"Accept-Encoding": "identity"})
                response = await client.send(request, stream=True)
                async with aclosing(response):
                    if (
                        response.status_code != 200
                        or not response.headers.get("content-type", "").lower().startswith("image/")
                        or response.headers.get("content-encoding", "identity").lower() != "identity"
                    ):
                        return "listing_ozon_public_image_unavailable"
                    size = 0
                    sha = hashlib.sha256()
                    async for chunk in response.aiter_raw(chunk_size=64 * 1024):
                        size += len(chunk)
                        if size > LISTING_IMAGE_MAX_BYTES:
                            return "listing_ozon_public_image_unavailable"
                        sha.update(chunk)
            except httpx.HTTPError:
                return "listing_ozon_public_image_unavailable"
        if size == 0:
            return "listing_ozon_public_image_unavailable"
        if sha.hexdigest() != expected_sha:
            return "listing_ozon_public_image_bytes_changed"
        return None

    try:
        async with asyncio.timeout(15), AsyncClient(
            timeout=httpx.Timeout(5), follow_redirects=False, trust_env=False,
        ) as client:
            # The caller only passes canonical URLs under a single configured image origin.
            await asyncio.to_thread(assert_public_http_url, images[0][0])
            failures = await asyncio.gather(*(check(client, url, sha) for url, sha in images))
    except (TimeoutError, ValueError) as exc:
        raise ReleaseError("listing_ozon_public_image_unavailable") from exc
    for failure in failures:
        if failure:
            raise ReleaseError(failure)
