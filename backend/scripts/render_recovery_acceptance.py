"""Verify stale render recovery, saved plans, and exhausted recovery timeouts."""

from __future__ import annotations

import asyncio
from datetime import timedelta
import uuid

import httpx

from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.models import RenderTask, SkuProject, utc_now
from app.worker import execute_render_task, recover_stale_render_tasks
from auth_test_client import authenticate_test_editor
from workflow_acceptance import BASE_URL, _SOURCE_IMAGE, cleanup, require


class FakeRedis:
    def __init__(self) -> None:
        self.events: list[dict] = []

    async def publish(self, channel: str, payload: str) -> None:
        self.events.append({"channel": channel, "payload": payload})

    async def enqueue_job(self, function: str, task_id: str, **kwargs) -> None:
        self.events.append(
            {
                "function": function,
                "task_id": task_id,
                "job_id": kwargs.get("_job_id"),
            }
        )


async def mutate_task(task_id: str, *, stale: bool, retry_count: int) -> None:
    async with AsyncSessionLocal() as session:
        task = await session.get(RenderTask, task_id)
        if task is None:
            raise RuntimeError("temporary render task disappeared")
        task.status = "RENDERING"
        task.started_at = utc_now() - timedelta(minutes=10)
        task.heartbeat_at = utc_now() - timedelta(minutes=5 if stale else 0)
        task.retry_count = retry_count
        task.cancel_requested_at = None
        await session.commit()


async def run_recovery_scenarios(task_id: str) -> tuple[str, str]:
    try:
        async with AsyncSessionLocal() as session:
            draft = await session.get(RenderTask, task_id)
            if draft is None or draft.status != "PENDING" or draft.queue_generation != 0:
                raise RuntimeError("expected an unsubmitted plan task")
            draft.updated_at = utc_now() - timedelta(seconds=get_settings().render_stale_pending_seconds + 60)
            await session.commit()
        fake = FakeRedis()
        context = {"redis_pubsub": fake, "redis": fake}
        await recover_stale_render_tasks(context)
        await execute_render_task(context, task_id)
        async with AsyncSessionLocal() as session:
            draft = await session.get(RenderTask, task_id)
            if draft is None or draft.queue_generation != 0 or draft.status != "PENDING":
                raise RuntimeError("recovery queued a render that was never submitted")
        if any(event.get("task_id") == task_id for event in fake.events):
            raise RuntimeError("plan-only render entered the queue")

        await mutate_task(task_id, stale=True, retry_count=0)
        await recover_stale_render_tasks(
            {"redis_pubsub": fake, "redis": fake}
        )

        async with AsyncSessionLocal() as session:
            recovered = await session.get(RenderTask, task_id)
            if recovered is None:
                raise RuntimeError("recovery task disappeared")
            recovered_status = recovered.status
            recovered_retry = recovered.retry_count
            recovered_generation = recovered.queue_generation
            session.expunge(recovered)
        if (
            recovered_status != "PENDING"
            or recovered_retry != 1
            or recovered_generation < 1
        ):
            raise RuntimeError(
                f"stale task was not requeued: {recovered_status}"
            )
        if not any(item.get("task_id") == task_id for item in fake.events):
            raise RuntimeError("recovered task was not sent to ARQ")

        await mutate_task(
            task_id,
            stale=True,
            retry_count=get_settings().qa_max_retries,
        )
        await recover_stale_render_tasks(
            {"redis_pubsub": fake, "redis": fake}
        )
        async with AsyncSessionLocal() as session:
            exhausted = await session.get(RenderTask, task_id)
            if exhausted is None:
                raise RuntimeError("recovery task disappeared after timeout")
            exhausted_status = exhausted.status
            session.expunge(exhausted)
        if exhausted_status != "TIMED_OUT":
            raise RuntimeError(
                f"exhausted recovery was not timed out: {exhausted_status}"
            )
        return recovered_status, exhausted_status
    finally:
        await engine.dispose()


def main() -> int:
    suffix = uuid.uuid4().hex[:8].upper()
    sku_id = ""
    task_id = ""
    media_urls: list[str] = []
    cleanup_auth = None
    try:
        with httpx.Client(base_url=BASE_URL, timeout=30.0) as client:
            cleanup_auth = authenticate_test_editor(client)
            created = require(
                client.post(
                    "/api/skus/batch",
                    json={
                        "items": [
                            {
                                "sku_code": f"RECOVER-{suffix}",
                                "product_name": "恢复验收商品",
                                "selling_points": ["恢复"],
                                "source_image_url": _SOURCE_IMAGE,
                            }
                        ]
                    },
                ),
                201,
                "create recovery SKU",
            )
            sku = created["created"][0]["sku"]
            sku_id = sku["id"]
            media_urls.extend(sku.get("source_images") or [])
            task_result = require(
                client.post(
                    f"/api/skus/{sku_id}/tasks",
                    json={"task_type": "scene", "title": "恢复测试"},
                ),
                201,
                "create recovery task",
            )
            task_id = task_result["task"]["id"]

        recovered_status, exhausted_status = asyncio.run(
            run_recovery_scenarios(task_id)
        )
        print(
            "render recovery acceptance: "
            f"plan_only=held, requeued={recovered_status}, exhausted={exhausted_status}"
        )
        return 0
    finally:
        if sku_id:
            asyncio.run(cleanup(sku_id, media_urls))
        if cleanup_auth:
            cleanup_auth()


if __name__ == "__main__":
    raise SystemExit(main())
