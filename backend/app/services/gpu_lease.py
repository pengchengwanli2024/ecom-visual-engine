"""Cross-process GPU work serialization backed by Redis.

The broker is a distributed lease, not a scheduler that can unload a model.
Local VLM and ComfyUI calls therefore acquire the same lease so they do not
overlap. If Redis is unavailable, development falls back to a process-local
lock; production fails closed.
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator
from urllib.parse import urlparse

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.config import get_settings

logger = logging.getLogger(__name__)
LOCK_KEY = "ecom:gpu:lease"
RELEASE_SCRIPT = """
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
"""
_local_lock = asyncio.Lock()

# 租约用「短 TTL + 定期续期」而不是一次给足 30 分钟：
# 持有者被强杀后，锁最多 90 秒自然过期，后续渲染不会长时间排队。
LEASE_TTL_SECONDS = 90
LEASE_RENEW_INTERVAL = 30.0
RENEW_SCRIPT = """
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
end
return 0
"""


async def _renew_lease(client: Redis, token: str) -> None:
    while True:
        await asyncio.sleep(LEASE_RENEW_INTERVAL)
        try:
            renewed = await client.eval(
                RENEW_SCRIPT, 1, LOCK_KEY, token, LEASE_TTL_SECONDS * 1000
            )
        except (OSError, ConnectionError, RedisError):
            return
        if not renewed:
            return


class GpuLeaseTimeout(TimeoutError):
    pass


@asynccontextmanager
async def gpu_lease(owner: str, ttl_seconds: int = 1800) -> AsyncIterator[None]:
    settings = get_settings()
    if not settings.gpu_lease_enabled:
        yield
        return
    token = f"{owner}:{uuid.uuid4().hex}"
    client = Redis.from_url(settings.redis_url, decode_responses=True)
    acquired = False
    renew_task: asyncio.Task | None = None
    try:
        try:
            deadline = time.monotonic() + settings.gpu_lease_wait_seconds
            while time.monotonic() < deadline:
                acquired = bool(
                    await client.set(
                        LOCK_KEY,
                        token,
                        nx=True,
                        px=LEASE_TTL_SECONDS * 1000,
                    )
                )
                if acquired:
                    break
                await asyncio.sleep(0.2)
            if not acquired:
                raise GpuLeaseTimeout(
                    f"GPU 租约等待超时 ({settings.gpu_lease_wait_seconds}s)"
                )
            renew_task = asyncio.create_task(_renew_lease(client, token))
        except (OSError, ConnectionError, RedisError) as exc:
            if settings.app_env.strip().lower() == "production":
                raise RuntimeError("GPU lease backend unavailable") from exc
            logger.warning(
                "GPU lease Redis unavailable; using process-local lock: %s",
                exc,
            )
            try:
                await asyncio.wait_for(
                    _local_lock.acquire(),
                    timeout=settings.gpu_lease_wait_seconds,
                )
            except TimeoutError as timeout_exc:
                raise GpuLeaseTimeout("本地 GPU 租约等待超时") from timeout_exc
            try:
                yield
            finally:
                _local_lock.release()
            return
        yield
    finally:
        if acquired:
            if renew_task is not None:
                renew_task.cancel()
                try:
                    await renew_task
                except (asyncio.CancelledError, Exception):
                    pass
            try:
                await client.eval(RELEASE_SCRIPT, 1, LOCK_KEY, token)
            except Exception as exc:
                logger.warning("GPU lease release failed (lease will expire naturally): %s", exc)
            finally:
                try:
                    await client.aclose()
                except Exception:
                    pass
        else:
            try:
                await client.aclose()
            except Exception:
                pass


@asynccontextmanager
async def local_model_lease(
    base_url: str, timeout_seconds: float = 180.0
) -> AsyncIterator[None]:
    """Serialize only calls to a model server running on this host."""
    host = (urlparse(base_url).hostname or "").lower()
    if host not in {"127.0.0.1", "localhost", "::1"}:
        yield
        return
    async with gpu_lease("llm", max(600, int(timeout_seconds) + 120)):
        yield


async def lease_gpu(owner: str, ttl: int = 1800) -> dict[str, Any]:
    """Ask the external gpu-broker to swap the resident model (llama <-> comfy)."""
    base = (getattr(get_settings(), "gpu_broker_url", "") or "").rstrip("/")
    if not base:
        return {"notes": ["gpu broker disabled"]}
    try:
        async with httpx.AsyncClient(timeout=180) as client:
            resp = await client.post(f"{base}/lease", json={"owner": owner, "ttl": ttl})
            resp.raise_for_status()
            payload = resp.json()
            logger.info("gpu broker lease -> %s: %s", owner, payload.get("notes"))
            return payload
    except Exception as exc:
        logger.warning("gpu broker lease %s failed: %s", owner, exc)
        return {"notes": [f"gpu lease failed: {exc}"]}
