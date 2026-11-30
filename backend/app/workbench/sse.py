"""把任务状态推给工作室界面。"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator

from app.config import get_settings
from app.workbench.presence import drop

settings = get_settings()
logger = logging.getLogger(__name__)


class SseHub:
    def __init__(self) -> None:
        self._queues: dict[str, tuple[str, asyncio.Queue[str]]] = {}
        self._refreshing: set[str] = set()
        self._revisions: dict[str, int] = {}
        self._redis = None

    def set_redis_client(self, redis_client) -> None:
        self._redis = redis_client

    def subscribe(self, client_id: str, workspace_id: str) -> asyncio.Queue[str]:
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=8)
        self._queues[client_id] = (workspace_id, queue)
        return queue

    def unsubscribe(self, client_id: str) -> None:
        self._queues.pop(client_id, None)
        drop(client_id)

    def _next_revision(self, workspace_id: str) -> int:
        revision = self._revisions.get(workspace_id, 0) + 1
        self._revisions[workspace_id] = revision
        return revision

    async def _publish(
        self,
        workspace_id: str,
        event: str,
        data: dict,
    ) -> None:
        payload = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
        stale: list[str] = []
        for client_id, (client_workspace_id, queue) in self._queues.items():
            if client_workspace_id != workspace_id:
                continue
            if queue.full():
                try:
                    queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                queue.put_nowait(payload)
            except asyncio.QueueFull:
                stale.append(client_id)
        for client_id in stale:
            self.unsubscribe(client_id)

    async def publish_state(self, state: dict, workspace_id: str) -> None:
        await self._publish(
            workspace_id,
            "state_sync",
            {
                **state,
                "revision": self._next_revision(workspace_id),
            },
        )

    async def publish_invalidate(
        self,
        workspace_id: str,
        *,
        reason: str,
        sku_ids: set[str] | None = None,
    ) -> None:
        if self._redis is not None:
            try:
                await self._redis.publish(
                    settings.redis_pubsub_channel,
                    json.dumps(
                        {
                            "event_type": "STATE_INVALIDATE",
                            "workspace_id": workspace_id,
                            "reason": reason,
                            "sku_ids": sorted(sku_ids or set()),
                        },
                        ensure_ascii=False,
                    ),
                )
                return
            except Exception:
                logger.exception(
                    "Redis invalidation failed; falling back to local SSE"
                )
        await self.publish_invalidate_local(
            workspace_id,
            reason=reason,
            sku_ids=sku_ids,
        )

    async def publish_invalidate_local(
        self,
        workspace_id: str,
        *,
        reason: str,
        sku_ids: set[str] | None = None,
    ) -> None:
        await self._publish(
            workspace_id,
            "state_invalidate",
            {
                "workspaceId": workspace_id,
                "reason": reason,
                "skuIds": sorted(sku_ids or set()),
                "revision": self._next_revision(workspace_id),
            },
        )

    async def publish_task_patch(
        self,
        workspace_id: str,
        event: dict,
    ) -> None:
        from app.services.storage import sign_media_refs

        output_url = event.get("output_url")
        if isinstance(output_url, str) and output_url:
            signed = await sign_media_refs({"url": output_url})
            output_url = signed.get("url") or output_url
        await self._publish(
            workspace_id,
            "task_patch",
            {
                "workspaceId": workspace_id,
                "revision": self._next_revision(workspace_id),
                "eventType": event.get("event_type") or "TASK_UPDATED",
                "task": {
                    "id": event.get("task_id"),
                    "sku_id": event.get("sku_id"),
                    "node_id": event.get("node_id"),
                    "status": event.get("status"),
                    "retry_count": event.get("retry_count"),
                    "qa_score": event.get("qa_score"),
                    "qa_feedback": event.get("qa_feedback"),
                    "output_url": output_url,
                },
                "skuStatus": event.get("sku_status"),
            },
        )

    async def schedule_refresh(self, workspace_id: str) -> None:
        if workspace_id in self._refreshing:
            return
        self._refreshing.add(workspace_id)
        try:
            await asyncio.sleep(0.2)
            await self.publish_invalidate(
                workspace_id,
                reason="worker_refresh",
            )
        finally:
            self._refreshing.discard(workspace_id)


hub = SseHub()


async def event_stream(client_id: str, workspace_id: str) -> AsyncIterator[str]:
    queue = hub.subscribe(client_id, workspace_id)
    try:
        yield f"event: connected\ndata: {json.dumps({'ok': True, 'clientId': client_id})}\n\n"
        while True:
            try:
                yield await asyncio.wait_for(queue.get(), timeout=20)
            except TimeoutError:
                yield ": heartbeat\n\n"
    finally:
        hub.unsubscribe(client_id)
