"""Exercise private media through isolated reverse proxies using a test session."""

from __future__ import annotations

import hashlib
import json
import sys

import httpx


def verify(origin: str, email: str, password: str) -> dict:
    headers = {
        "Referer": "https://preview.test/media?marker=ecomflow-log-referrer-canary",
        "X-Log-Privacy-Probe": "ecomflow-log-header-canary",
    }
    with httpx.Client(base_url=origin, timeout=10, trust_env=False) as client:
        assert client.post("/api/auth/login", json={"email": email, "password": password}).status_code == 200
        assert client.get("/api/state", params={"sku_limit": "ecomflow-log-query-canary"}, headers=headers).status_code == 422
        state = client.get("/api/state")
        state.raise_for_status()
        source = next(url for sku in state.json()["skus"] for url in sku.get("source_images", [])
                      if url.startswith("/api/media/raw/"))
        signed = httpx.URL(source).copy_merge_params({"probe": "ecomflow-log-signature-canary"})
        callback = client.get("/api/oauth/callback", params={
            "code": "ecomflow-log-oauth-code-canary", "state": "ecomflow-log-oauth-state-canary",
        }, headers=headers)
        assert callback.status_code == 200 and "OAUTH_AUTH_ERROR" in callback.text
        partial = client.get(signed, headers={**headers, "Range": "bytes=0-7"})
        assert partial.status_code == 206 and len(partial.content) == 8
        assert partial.headers["Content-Range"].startswith("bytes 0-7/")
        assert partial.headers["Cache-Control"] == "private, no-store"
        client.cookies.clear()
        assert client.get(signed, headers=headers).status_code == 401
    return {"origin": origin, "invalid_query_http": 422, "oauth_rejected": True, "anonymous_http": 401,
            "range_http": 206, "range_sha256": hashlib.sha256(partial.content).hexdigest()}


if __name__ == "__main__":
    origins = sys.argv[1:]
    if not origins or any(origin not in {"http://frontend", "http://privacy_proxy"} for origin in origins):
        raise SystemExit("Use the isolated acceptance proxies.")
    email, password = (sys.stdin.readline().rstrip("\r\n") for _ in range(2))
    receipts = [verify(origin, email, password) for origin in origins]
    assert len({item["range_sha256"] for item in receipts}) == 1
    print(json.dumps(receipts, indent=2))
