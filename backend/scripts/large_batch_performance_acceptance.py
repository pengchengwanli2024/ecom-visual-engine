"""Temporary large-batch pagination and targeted refresh acceptance."""

from __future__ import annotations

import asyncio
import time
import uuid

import httpx
from sqlalchemy import delete

from app.database import AsyncSessionLocal, engine
from app.models import RenderTask, SkuProject, utc_now
from auth_test_client import authenticate_test_editor
from workflow_acceptance import BASE_URL, require


SKU_COUNT = 100
TASKS_PER_SKU = 10


async def seed(suffix: str) -> list[str]:
    ids: list[str] = []
    async with AsyncSessionLocal() as session:
        for index in range(SKU_COUNT):
            sku = SkuProject(
                workspace_id="workspace_default",
                sku_code=f"LOAD-{suffix}-{index:03d}",
                product_name=f"批量性能商品 {index:03d}",
                selling_points=["分页", "增量"],
                source_images=[],
                competitor_images=[],
                canvas_json={"nodes": [], "edges": []},
                status="DRAFT",
                created_at=utc_now(),
            )
            session.add(sku)
            await session.flush()
            ids.append(sku.id)
            for slot in range(TASKS_PER_SKU):
                session.add(
                    RenderTask(
                        sku_id=sku.id,
                        node_id=f"load-{index:03d}-{slot:02d}",
                        slot_index=slot,
                        task_type="scene",
                        workflow_key="wf_scene_style",
                        prompt_payload={
                            "title": f"任务 {slot}",
                            "positive_prompt": "clean product",
                            "safe_area": "left",
                            "overlay_copy_title": "",
                            "overlay_copy_sub": "",
                            "seed": slot,
                        },
                        status="PAUSED_FOR_APPROVAL",
                    )
                )
        await session.commit()
    await engine.dispose()
    return ids


async def cleanup(ids: list[str]) -> None:
    if not ids:
        return
    async with AsyncSessionLocal() as session:
        await session.execute(delete(SkuProject).where(SkuProject.id.in_(ids)))
        await session.commit()
    await engine.dispose()


def timed_page(client: httpx.Client, url: str) -> tuple[dict, float, int]:
    started = time.perf_counter()
    response = client.get(url)
    elapsed = (time.perf_counter() - started) * 1000
    body = require(response, 200, url)
    return body, elapsed, len(response.content)


def main() -> int:
    suffix = uuid.uuid4().hex[:6].upper()
    ids: list[str] = []
    cleanup_auth = None
    try:
        with httpx.Client(base_url=BASE_URL, timeout=30.0) as client:
            cleanup_auth = authenticate_test_editor(client)
            ids = asyncio.run(seed(suffix))
            total_with_existing = None

            first, first_ms, first_bytes = timed_page(
                client,
                "/api/state?sku_offset=0&sku_limit=50&task_limit=500&minimal=true",
            )
            total_with_existing = first["pagination"]["total"]
            last_offset = max(0, total_with_existing - 50)
            last, last_ms, last_bytes = timed_page(
                client,
                f"/api/state?sku_offset={last_offset}&sku_limit=50&task_limit=500&minimal=true",
            )
            target, target_ms, target_bytes = timed_page(
                client,
                f"/api/state?ids={ids[0]}&minimal=true&task_limit=500",
            )

            if len(first["skus"]) > 50 or len(first["tasks"]) > 500:
                raise RuntimeError("first page exceeded requested limits")
            if len(last["skus"]) > 50:
                raise RuntimeError("last page exceeded requested limits")
            if [sku["id"] for sku in target["skus"]] != [ids[0]]:
                raise RuntimeError("targeted response returned the wrong SKU")
            if len(target["tasks"]) != TASKS_PER_SKU:
                raise RuntimeError("targeted response lost tasks")

            print(
                "large batch acceptance: "
                f"temporary_skus={SKU_COUNT}, temporary_tasks={SKU_COUNT * TASKS_PER_SKU}, "
                f"total={total_with_existing}, first={first_ms:.0f}ms/{first_bytes}B, "
                f"last={last_ms:.0f}ms/{last_bytes}B, "
                f"targeted={target_ms:.0f}ms/{target_bytes}B"
            )
            return 0
    finally:
        if ids:
            asyncio.run(cleanup(ids))
        if cleanup_auth:
            cleanup_auth()


if __name__ == "__main__":
    raise SystemExit(main())
