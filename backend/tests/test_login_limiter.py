import asyncio

from starlette.requests import Request

from app.workbench.login_limiter import LoginRateLimiter, login_rate_keys


def test_login_limiter_blocks_after_configured_failures() -> None:
    now = [1000.0]
    limiter = LoginRateLimiter(
        attempts=3,
        window_seconds=60,
        clock=lambda: now[0],
    )

    async def exercise() -> None:
        identity = "identity"
        ip = "ip"
        assert await limiter.check(None, identity, ip) == (False, 0)
        for _ in range(3):
            await limiter.record_failure(None, identity, ip)
        blocked, retry_after = await limiter.check(None, identity, ip)
        assert blocked is True
        assert retry_after == 60

        now[0] += 61
        assert await limiter.check(None, identity, ip) == (False, 0)

    asyncio.run(exercise())


def test_successful_login_clears_identity_and_ip_failures() -> None:
    limiter = LoginRateLimiter(attempts=2, window_seconds=60)

    async def exercise() -> None:
        await limiter.record_failure(None, "identity", "ip")
        await limiter.clear(None, "identity", "ip")
        assert await limiter.check(None, "identity", "ip") == (False, 0)

    asyncio.run(exercise())


def test_login_rate_uses_last_trusted_proxy_hop_and_hashes_identity() -> None:
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/auth/login",
            "scheme": "http",
            "server": ("testserver", 80),
            "client": ("127.0.0.1", 12345),
            "headers": [
                (
                    b"x-forwarded-for",
                    b"198.51.100.2, 203.0.113.9",
                )
            ],
            "query_string": b"",
        }
    )
    # 信任代理时才采信 X-Forwarded-For（默认关闭，见 test_login_limiter_keys.py）
    ip, identity_key, ip_key = login_rate_keys(
        request, " Admin@Example.com ", trust_forwarded_for=True
    )
    assert ip == "203.0.113.9"
    assert "admin@example.com" not in identity_key
    assert "203.0.113.9" not in ip_key

def test_login_rate_ignores_forwarded_for_by_default() -> None:
    """直连部署时，伪造 X-Forwarded-For 不能换到新的限流桶。"""
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/auth/login",
            "scheme": "http",
            "server": ("testserver", 80),
            "client": ("127.0.0.1", 12345),
            "headers": [(b"x-forwarded-for", b"198.51.100.2")],
            "query_string": b"",
        }
    )
    ip, identity_key, _ = login_rate_keys(request, "admin@example.com")
    assert ip == "127.0.0.1"
