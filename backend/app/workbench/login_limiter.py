"""Redis-backed login throttling with a bounded process-local fallback."""

from __future__ import annotations

import hashlib
import time
from collections import defaultdict
from collections.abc import Callable

from fastapi import Request
from redis.exceptions import RedisError


_INCREMENT_SCRIPT = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
"""


def client_ip(request: Request, *, trust_forwarded_for: bool = False) -> str:
    """真实对端地址。

    默认**忽略** X-Forwarded-For：直连部署时任何客户端都能伪造它，
    换一个值就换一个限流桶，等于没有限流。只有部署在会覆盖该头的
    反向代理之后，才把 TRUST_FORWARDED_FOR 打开。
    """
    peer = (request.client.host if request.client else "") or "unknown"
    if not trust_forwarded_for:
        return peer
    forwarded = request.headers.get("x-forwarded-for", "")
    return forwarded.rsplit(",", 1)[-1].strip() or peer


def login_rate_keys(
    request: Request,
    email: str,
    *,
    trust_forwarded_for: bool = False,
) -> tuple[str, str, str]:
    address = client_ip(request, trust_forwarded_for=trust_forwarded_for)
    normalized_email = email.strip().lower()
    identity = hashlib.sha256(
        f"{address}:{normalized_email}".encode("utf-8")
    ).hexdigest()
    ip_digest = hashlib.sha256(address.encode("utf-8")).hexdigest()
    return (
        address,
        f"ecom:auth:login:identity:{identity}",
        f"ecom:auth:login:ip:{ip_digest}",
    )


def login_email_key(email: str) -> str:
    normalized_email = email.strip().lower()
    email_digest = hashlib.sha256(normalized_email.encode("utf-8")).hexdigest()
    return f"ecom:auth:login:email:{email_digest}"


class LoginRateLimiter:
    def __init__(
        self,
        attempts: int = 5,
        window_seconds: int = 900,
        *,
        clock: Callable[[], float] = time.monotonic,
        max_fallback_keys: int = 10_000,
    ) -> None:
        self.attempts = max(1, attempts)
        self.window_seconds = max(1, window_seconds)
        self._clock = clock
        self._max_fallback_keys = max(100, max_fallback_keys)
        self._fallback: dict[str, list[float]] = defaultdict(list)

    def _evict_if_full(self) -> None:
        if len(self._fallback) < self._max_fallback_keys:
            return
        cutoff = self._clock() - self.window_seconds
        expired = [k for k, vals in self._fallback.items() if not vals or vals[-1] <= cutoff]
        for k in expired:
            self._fallback.pop(k, None)
        while len(self._fallback) >= self._max_fallback_keys:
            oldest = next(iter(self._fallback))
            self._fallback.pop(oldest, None)

    def _prune(self, key: str) -> list[float]:
        cutoff = self._clock() - self.window_seconds
        values = [value for value in self._fallback[key] if value > cutoff]
        if values:
            self._fallback[key] = values
        else:
            self._fallback.pop(key, None)
        return values

    @staticmethod
    async def _redis_count(redis_client, key: str) -> int | None:
        if redis_client is None:
            return None
        try:
            return int(await redis_client.get(key) or 0)
        except (OSError, RedisError):
            return None

    async def check(
        self, redis_client, identity_key: str, ip_key: str, *extra_keys: str
    ) -> tuple[bool, int]:
        retry_after = 0
        for key in (identity_key, ip_key, *extra_keys):
            if not key:
                continue
            count = await self._redis_count(redis_client, key)
            if count is None:
                values = self._prune(key)
                blocked = len(values) >= self.attempts
                if blocked and values:
                    retry_after = max(
                        retry_after,
                        max(
                            1,
                            int(
                                values[0]
                                + self.window_seconds
                                - self._clock()
                            ),
                        ),
                    )
            else:
                blocked = count >= self.attempts
                if blocked:
                    try:
                        ttl = await redis_client.ttl(key)
                        ttl_seconds = int(ttl or -1)
                        retry_after = max(
                            retry_after,
                            ttl_seconds if ttl_seconds > 0 else self.window_seconds,
                        )
                    except (OSError, RedisError):
                        retry_after = max(retry_after, self.window_seconds)
            if blocked:
                return True, max(1, retry_after)
        return False, 0

    async def record_failure(
        self, redis_client, identity_key: str, ip_key: str, *extra_keys: str
    ) -> None:
        for key in (identity_key, ip_key, *extra_keys):
            if not key:
                continue
            if redis_client is not None:
                try:
                    await redis_client.eval(
                        _INCREMENT_SCRIPT,
                        1,
                        key,
                        self.window_seconds,
                    )
                    continue
                except (OSError, RedisError):
                    pass
            now = self._clock()
            self._prune(key)
            self._evict_if_full()
            self._fallback[key].append(now)

    async def clear(
        self, redis_client, identity_key: str, ip_key: str = "", *extra_keys: str
    ) -> None:
        for key in (identity_key, ip_key, *extra_keys):
            if not key:
                continue
            self._fallback.pop(key, None)
            if redis_client is not None:
                try:
                    await redis_client.delete(key)
                except (OSError, RedisError):
                    pass
