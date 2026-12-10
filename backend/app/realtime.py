import asyncio
import json
import logging
from fastapi import WebSocket
import redis.asyncio as aioredis

from app.config import get_settings
from app.schemas import WsTaskEvent

logger = logging.getLogger(__name__)
settings = get_settings()


async def publish_task_event(redis_conn: aioredis.Redis, event: WsTaskEvent) -> None:
    """供 ARQ Worker 调用：将状态流转或质检结果广播到 Redis Pub/Sub 频道"""
    payload = event.model_dump_json()
    await redis_conn.publish(settings.redis_pubsub_channel, payload)


async def publish_workspace_invalidation(
    redis_conn: aioredis.Redis, workspace_id: str, *, reason: str, sku_ids: set[str] | None = None,
) -> None:
    await redis_conn.publish(
        settings.redis_pubsub_channel,
        json.dumps({
            "event_type": "STATE_INVALIDATE", "workspace_id": workspace_id,
            "reason": reason, "sku_ids": sorted(sku_ids or set()),
        }, ensure_ascii=False),
    )


class WebSocketHub:
    """FastAPI 进程内连接池 + Redis Pub/Sub 订阅转发器"""

    def __init__(self) -> None:
        self._global_clients: set[WebSocket] = set()
        self._sku_rooms: dict[str, set[WebSocket]] = {}
        self._listener_task: asyncio.Task[None] | None = None
        self._listeners: list = []

    def add_listener(self, callback) -> None:
        if callback not in self._listeners:
            self._listeners.append(callback)

    def remove_listener(self, callback) -> None:
        if callback in self._listeners:
            self._listeners.remove(callback)

    async def connect(self, ws: WebSocket, sku_id: str | None = None) -> None:
        await ws.accept()
        if sku_id:
            self._sku_rooms.setdefault(sku_id, set()).add(ws)
        else:
            self._global_clients.add(ws)

    def disconnect(self, ws: WebSocket, sku_id: str | None = None) -> None:
        if sku_id and sku_id in self._sku_rooms:
            self._sku_rooms[sku_id].discard(ws)
            if not self._sku_rooms[sku_id]:
                self._sku_rooms.pop(sku_id, None)
        self._global_clients.discard(ws)

    async def broadcast(self, raw_message: str) -> None:
        try:
            data = json.loads(raw_message)
        except json.JSONDecodeError:
            return
        sku_id = data.get("sku_id")
        targets = set(self._global_clients)
        if sku_id and sku_id in self._sku_rooms:
            targets |= self._sku_rooms[sku_id]

        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_text(raw_message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self.disconnect(ws, sku_id)
        for callback in list(self._listeners):
            try:
                result = callback(data)
                if asyncio.iscoroutine(result):
                    await result
            except Exception:
                logger.exception("workbench listener failed")

    async def start_redis_listener(self) -> None:
        backoff = 0.5
        while True:
            redis_client = aioredis.from_url(settings.redis_url, decode_responses=True)
            pubsub = redis_client.pubsub()
            try:
                await pubsub.subscribe(settings.redis_pubsub_channel)
                logger.info(
                    "Subscribed to Redis Pub/Sub channel: %s",
                    settings.redis_pubsub_channel,
                )
                backoff = 0.5
                async for msg in pubsub.listen():
                    if msg.get("type") == "message" and msg.get("data"):
                        await self.broadcast(str(msg["data"]))
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception(
                    "Redis Pub/Sub listener error; retrying in %.1fs", backoff
                )
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 15.0)
            finally:
                try:
                    await pubsub.unsubscribe(settings.redis_pubsub_channel)
                except Exception:
                    pass
                try:
                    await pubsub.close()
                except Exception:
                    pass
                try:
                    await redis_client.aclose()
                except Exception:
                    pass


ws_hub = WebSocketHub()
