import asyncio
import json

from app.workbench.sse import SseHub


def test_sse_publishes_invalidation_and_task_patch() -> None:
    async def scenario() -> None:
        hub = SseHub()
        queue = hub.subscribe("client-1", "workspace-1")

        await hub.publish_invalidate(
            "workspace-1",
            reason="unit",
            sku_ids={"sku-1"},
        )
        invalidation = await asyncio.wait_for(queue.get(), timeout=1)
        assert "event: state_invalidate" in invalidation
        invalidation_data = json.loads(invalidation.split("data: ", 1)[1])
        assert invalidation_data["skuIds"] == ["sku-1"]
        assert invalidation_data["revision"] == 1

        await hub.publish_task_patch(
            "workspace-1",
            {
                "event_type": "TASK_UPDATED",
                "task_id": "task-1",
                "sku_id": "sku-1",
                "node_id": "render-1",
                "status": "RENDERING",
                "retry_count": 0,
                "qa_score": None,
                "qa_feedback": None,
                "output_url": None,
                "sku_status": "RUNNING",
            },
        )
        task_patch = await asyncio.wait_for(queue.get(), timeout=1)
        assert "event: task_patch" in task_patch
        task_data = json.loads(task_patch.split("data: ", 1)[1])
        assert task_data["task"]["id"] == "task-1"
        assert task_data["task"]["status"] == "RENDERING"
        assert task_data["revision"] == 2

    asyncio.run(scenario())


def test_redis_backed_invalidation_is_distributed() -> None:
    class FakeRedis:
        def __init__(self) -> None:
            self.messages: list[tuple[str, str]] = []

        async def publish(self, channel: str, payload: str) -> None:
            self.messages.append((channel, payload))

    async def scenario() -> None:
        hub = SseHub()
        redis = FakeRedis()
        hub.set_redis_client(redis)
        await hub.publish_invalidate(
            "workspace-1",
            reason="multi-instance",
            sku_ids={"sku-2", "sku-1"},
        )
        assert len(redis.messages) == 1
        payload = json.loads(redis.messages[0][1])
        assert payload["event_type"] == "STATE_INVALIDATE"
        assert payload["workspace_id"] == "workspace-1"
        assert payload["sku_ids"] == ["sku-1", "sku-2"]

    asyncio.run(scenario())
