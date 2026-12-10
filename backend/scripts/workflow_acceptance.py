"""End-to-end acceptance for a temporary SKU using the configured renderer."""

from __future__ import annotations

import asyncio
import base64
import copy
from io import BytesIO
import json
import os
import time
import uuid
import zipfile
from pathlib import Path

import httpx
from sqlalchemy import delete, select

from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.models import RenderTask, SkuProject
from app.services.preview import PREVIEW_NOTE
from app.services.storage import MEDIA_ROOT
from app.workbench.extras import load, save
from auth_test_client import authenticate_test_editor


BASE_URL = os.environ.get("ECOMFLOW_ACCEPTANCE_BASE_URL", "http://127.0.0.1:8001")
_SOURCE_FILE = Path(os.environ["ECOMFLOW_ACCEPTANCE_SOURCE"]) if "ECOMFLOW_ACCEPTANCE_SOURCE" in os.environ else (
    Path(__file__).resolve().parents[2]
    / "frontend"
    / "src"
    / "assets"
    / "images"
    / "sku_grinder_source_1795855429829.jpg"
)
_SOURCE_IMAGE = (
    "data:image/jpeg;base64,"
    + base64.b64encode(_SOURCE_FILE.read_bytes()).decode("ascii")
)


def require(response: httpx.Response, status: int, label: str) -> dict | list:
    if response.status_code != status:
        raise RuntimeError(
            f"{label} returned HTTP {response.status_code}: {response.text[:500]}"
        )
    return response.json()


async def cleanup(sku_id: str, media_urls: list[str]) -> None:
    async with AsyncSessionLocal() as session:
        await session.execute(delete(RenderTask).where(RenderTask.sku_id == sku_id))
        await session.execute(delete(SkuProject).where(SkuProject.id == sku_id))
        await session.commit()
    await engine.dispose()

    document = load()
    document["sku_meta"].pop(sku_id, None)
    save(document)

    root = MEDIA_ROOT.resolve()
    for url in media_urls:
        if not url.startswith("/media/"):
            continue
        path = (MEDIA_ROOT / Path(url).name).resolve()
        if path.parent == root and path.is_file():
            path.unlink(missing_ok=True)


def main() -> int:
    sku_id = ""
    media_urls: list[str] = []
    suffix = uuid.uuid4().hex[:8].upper()
    sku_code = f"ACCEPT-{suffix}"
    cleanup_auth = None
    try:
        with httpx.Client(base_url=BASE_URL, timeout=180.0) as client:
            cleanup_auth = authenticate_test_editor(client)
            state = require(client.get("/api/state"), 200, "state")
            brand_id = state["brands"][0]["id"] if state.get("brands") else None

            created = require(
                client.post(
                    "/api/skus/batch",
                    json={
                        "items": [
                            {
                                "sku_code": sku_code,
                                "product_name": "验收测试商品",
                                "brand_id": brand_id,
                                "selling_points": ["稳定生产", "质检闭环"],
                                "source_image_url": _SOURCE_IMAGE,
                                "competitor_image_url": _SOURCE_IMAGE,
                                "production_mode": "image_and_video",
                            }
                        ]
                    },
                ),
                201,
                "create SKU",
            )
            sku_id = str(created["created"][0]["sku"]["id"])
            media_urls.extend(created["created"][0]["sku"].get("source_images") or [])
            media_urls.extend(
                created["created"][0]["sku"].get("competitor_images") or []
            )

            planned = require(
                client.post(
                    f"/api/skus/{sku_id}/plan",
                    json={"autoEnqueueImages": False, "enqueueMode": "none"},
                ),
                200,
                "offline VLM plan",
            )
            if planned.get("task_count") != 10:
                raise RuntimeError(f"expected 10 tasks, got {planned}")

            state = require(client.get("/api/state"), 200, "state after plan")
            tasks = [
                item for item in state["tasks"] if item.get("sku_id") == sku_id
            ]
            counts = {
                task_type: sum(1 for item in tasks if item["task_type"] == task_type)
                for task_type in ("main", "scene", "detail", "video")
            }
            if counts != {"main": 1, "scene": 4, "detail": 3, "video": 2}:
                raise RuntimeError(f"unexpected task matrix: {counts}")
            videos = [item for item in tasks if item["task_type"] == "video"]
            if any(item["status"] != "PAUSED_FOR_APPROVAL" for item in videos):
                raise RuntimeError("video tasks were auto-enqueued without approval")
            if any(item.get("timeout_seconds", 0) < 1200 for item in videos):
                raise RuntimeError("video tasks do not have the extended render timeout")

            validation = require(
                client.post(f"/api/skus/{sku_id}/workflow/validate"),
                200,
                "workflow validation",
            )
            if not validation["valid"]:
                raise RuntimeError(f"workflow did not validate: {validation}")

            published = require(
                client.post(f"/api/skus/{sku_id}/workflow/publish"),
                200,
                "workflow publish",
            )
            if published["workflow_version"] != 1:
                raise RuntimeError(f"unexpected published version: {published}")

            refined = require(
                client.post(
                    f"/api/skus/{sku_id}/artifacts/refined",
                    json={
                        "dataUrl": _SOURCE_IMAGE,
                        "fileName": f"{sku_code}_zh_main_2x.png",
                        "metadata": {"taskType": "main", "pixelRatio": 2},
                    },
                ),
                200,
                "persist refined PNG",
            )
            media_urls.append(str(refined["url"]))
            artifact_list = require(
                client.get(f"/api/skus/{sku_id}/artifacts"),
                200,
                "list refined artifacts",
            )
            if not artifact_list or artifact_list[0]["id"] != refined["id"]:
                raise RuntimeError("refined artifact was not persisted")

            state = require(client.get("/api/state"), 200, "state after publish")
            current_sku = next(
                item for item in state["skus"] if item["id"] == sku_id
            )
            if current_sku["workflow_has_unpublished_changes"]:
                raise RuntimeError("freshly published workflow is marked dirty")

            run_record = require(
                client.post(f"/api/skus/{sku_id}/workflow/runs"),
                201,
                "start workflow run record",
            )
            source_id = next(
                node["id"] for node in run_record["execution_canvas"]["nodes"]
                if node["type"] == "sourceNode"
            )
            source_result = require(
                client.post(f"/api/workflow/runs/{run_record['id']}/nodes/{source_id}/execute"),
                200,
                "execute frozen source node",
            )
            if source_result["status"] != "ok":
                raise RuntimeError(f"source execution failed: {source_result}")
            early_finish = client.patch(
                f"/api/workflow/runs/{run_record['id']}", json={"status": "COMPLETED"},
            )
            if early_finish.status_code != 409:
                raise RuntimeError("workflow completed without executing all required nodes")
            require(
                client.post(f"/api/workflow/runs/{run_record['id']}/cancel"),
                200,
                "cancel source-only workflow run",
            )
            run_history = require(
                client.get(f"/api/skus/{sku_id}/workflow/runs"),
                200,
                "workflow run history",
            )
            if not run_history or run_history[0]["id"] != run_record["id"]:
                raise RuntimeError("workflow run history was not persisted")
            if run_history[0]["workflow_version"] != 1 or run_history[0]["execution_source"] != "published":
                raise RuntimeError("workflow run was not bound to published v1")

            main_task = next(item for item in tasks if item["task_type"] == "main")
            edited = require(
                client.patch(
                    f"/api/tasks/{main_task['id']}",
                    json={"positive_prompt": "draft prompt pending review"},
                ),
                200,
                "edit the draft render prompt",
            )
            if edited["prompt_payload"]["positive_prompt"] != "draft prompt pending review":
                raise RuntimeError("draft prompt change did not persist")

            patch_payload = {
                "node_id": "draft-only-node",
                "patch_id": f"accept-patch-{suffix}",
                "action": "APPLIED",
                "source_type": "node",
                "before": {"codeBody": "return { ...input };"},
                "after": {"codeBody": "return { accepted: true };"},
            }
            patch_event = require(
                client.post(
                    f"/api/skus/{sku_id}/ai-patches",
                    json=patch_payload,
                ),
                201,
                "record AI patch",
            )
            repeated_patch = require(
                client.post(
                    f"/api/skus/{sku_id}/ai-patches",
                    json=patch_payload,
                ),
                200,
                "repeat AI patch event",
            )
            if (
                repeated_patch["id"] != patch_event["id"]
                or not repeated_patch["reused"]
            ):
                raise RuntimeError("AI patch event was not idempotent")
            patch_history = require(
                client.get(
                    f"/api/skus/{sku_id}/ai-patches?node_id=draft-only-node"
                ),
                200,
                "AI patch history",
            )
            if not patch_history or patch_history[0]["id"] != patch_event["id"]:
                raise RuntimeError("AI patch history was not persisted")

            modified_canvas = copy.deepcopy(current_sku["canvas_json"])
            modified_canvas["nodes"].append(
                {
                    "id": "draft-only-node",
                    "type": "customNode",
                    "position": {"x": 1600, "y": 1000},
                    "data": {"label": "draft only"},
                }
            )
            require(
                client.patch(
                    f"/api/skus/{sku_id}/canvas",
                    json=modified_canvas,
                    headers={
                        "X-Canvas-Revision": str(current_sku["canvas_revision"])
                    },
                ),
                200,
                "save draft change",
            )
            state = require(client.get("/api/state"), 200, "state after draft edit")
            current_sku = next(
                item for item in state["skus"] if item["id"] == sku_id
            )
            if not current_sku["workflow_has_unpublished_changes"]:
                raise RuntimeError("draft edit was not detected")

            require(
                client.post(f"/api/skus/{sku_id}/workflow/discard"),
                200,
                "discard workflow draft",
            )
            state = require(client.get("/api/state"), 200, "state after discard")
            current_sku = next(
                item for item in state["skus"] if item["id"] == sku_id
            )
            if current_sku["workflow_has_unpublished_changes"]:
                raise RuntimeError("discard did not restore the published workflow")
            if any(
                node["id"] == "draft-only-node"
                for node in current_sku["canvas_json"]["nodes"]
            ):
                raise RuntimeError("discarded node is still present")

            restored_task = next(item for item in state["tasks"] if item["id"] == main_task["id"])
            if restored_task["prompt_payload"] != main_task["prompt_payload"]:
                raise RuntimeError("discard did not restore the published render parameters")
            require(
                client.post(f"/api/tasks/{main_task['id']}/enqueue", json={}),
                200,
                "enqueue main image",
            )

            final_task = None
            deadline = time.monotonic() + max(
                45,
                int(main_task.get("timeout_seconds") or 180),
            )
            while time.monotonic() < deadline:
                state = require(client.get("/api/state"), 200, "state while rendering")
                final_task = next(
                    (
                        item
                        for item in state["tasks"]
                        if item["id"] == main_task["id"]
                    ),
                    None,
                )
                if final_task and final_task["status"] in {"COMPLETED", "FAILED"}:
                    break
                time.sleep(1)
            if not final_task or final_task["status"] != "COMPLETED":
                raise RuntimeError(f"render did not complete: {final_task}")
            check = final_task.get("image_check") or {}
            if get_settings().comfyui_mode.lower() == "offline":
                if (
                    check.get("status") != "PREVIEW" or check.get("method") != "placeholder"
                    or final_task.get("qa_score") is not None
                    or final_task.get("qa_feedback") != PREVIEW_NOTE
                ):
                    raise RuntimeError(f"placeholder was not labeled as a preview: {final_task}")
            elif (
                check.get("status") != "PASSED" or check.get("method") != "vision"
                or not isinstance(final_task.get("qa_score"), (int, float))
            ):
                raise RuntimeError(f"render is missing passing visual QA: {final_task}")
            if not str(final_task.get("qa_feedback") or "").strip():
                raise RuntimeError("completed render lost its QA feedback")

            media_urls.extend(
                item.get("output_url")
                for item in state["tasks"]
                if item.get("sku_id") == sku_id and item.get("output_url")
            )
            archive_response = client.get(f"/api/skus/{sku_id}/export")
            if archive_response.status_code != 200:
                raise RuntimeError("SKU archive export failed")
            with zipfile.ZipFile(BytesIO(archive_response.content)) as archive:
                refined_files = [
                    name for name in archive.namelist() if name.startswith("refined/")
                ]
                manifest = json.loads(archive.read("manifest.json"))
                if not refined_files:
                    raise RuntimeError("refined PNG is missing from SKU archive")
                main_record = next(
                    (item for item in manifest["tasks"] if item["task_type"] == "main"),
                    None,
                )
                if not main_record or main_record.get("image_check") != check:
                    raise RuntimeError("main image QA is missing from the SKU archive")
                if not any(
                    item.get("archive_path") == refined_files[0]
                    for item in manifest.get("artifacts", [])
                ):
                    raise RuntimeError("refined artifact manifest is incomplete")

            cancellable_video = videos[0]
            cancelled_task = require(
                client.post(f"/api/tasks/{cancellable_video['id']}/cancel"),
                200,
                "cancel render task",
            )
            if cancelled_task["status"] != "CANCELLED":
                raise RuntimeError("render task was not cancelled")
            repeated_cancel = require(
                client.post(f"/api/tasks/{cancellable_video['id']}/cancel"),
                200,
                "repeat render task cancel",
            )
            if not repeated_cancel["cancel_reused"]:
                raise RuntimeError("render task cancellation was not idempotent")
            completed_cancel = client.post(
                f"/api/tasks/{main_task['id']}/cancel"
            )
            if completed_cancel.status_code != 409:
                raise RuntimeError(
                    f"completed task cancellation returned {completed_cancel.status_code}"
                )
            print(
                "workflow acceptance: "
                f"sku={sku_code}, tasks=10, matrix={counts}, "
                f"workflow=v{current_sku['workflow_version']}, "
                f"main={final_task['status']}, videos=paused, task_cancel=CANCELLED"
            )
    finally:
        if sku_id:
            asyncio.run(cleanup(sku_id, [url for url in media_urls if url]))
        if cleanup_auth:
            cleanup_auth()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
