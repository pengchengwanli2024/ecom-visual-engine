"""Non-destructive contract smoke test against a running local workbench."""

from __future__ import annotations

import asyncio
import sys
import zipfile
from io import BytesIO
from pathlib import Path

import httpx
from sqlalchemy import delete

from app.database import AsyncSessionLocal, engine
from app.models import Asset
from app.services.storage import MEDIA_ROOT
from auth_test_client import authenticate_test_editor


BASE_URL = "http://127.0.0.1:8001"
_TEMP_PNG = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8"
    "/x8AAusB9Wl2ZQAAAABJRU5ErkJggg=="
)


def require_status(response: httpx.Response, expected: int, label: str) -> dict | list:
    if response.status_code != expected:
        raise RuntimeError(
            f"{label} returned HTTP {response.status_code}: {response.text[:500]}"
        )
    return response.json()


def main() -> int:
    cleanup_auth = None
    with httpx.Client(base_url=BASE_URL, timeout=180.0) as client:
        cleanup_auth = authenticate_test_editor(client)
        state = require_status(client.get("/api/state"), 200, "state")
        skus = state.get("skus") or []
        tasks = state.get("tasks") or []
        if not skus or not tasks:
            raise RuntimeError("contract smoke needs at least one SKU and render task")

        sku = skus[0]
        task = next((item for item in tasks if item["sku_id"] == sku["id"]), None)
        if task is None:
            raise RuntimeError("contract smoke could not find a task for the first SKU")

        checks: list[tuple[str, int]] = []

        response = client.patch(
            f"/api/skus/{sku['id']}/brand",
            json={"brand_id": sku.get("brand_id") or None},
        )
        checks.append(("brand bind", response.status_code))

        response = client.patch(
            f"/api/skus/{sku['id']}/production",
            json={
                "production_mode": sku.get("production_mode") or "image_and_video",
                "image_model": sku.get("image_model") or "",
                "video_model": sku.get("video_model") or "",
            },
        )
        checks.append(("production mode", response.status_code))

        response = client.patch(
            f"/api/skus/{sku['id']}/localization",
            json={
                "target_lang": sku.get("target_lang") or "zh",
                "copy_style": sku.get("copy_style") or "luxury_minimal",
            },
        )
        checks.append(("target locale", response.status_code))

        payload = task.get("prompt_payload") or {}
        response = client.patch(
            f"/api/tasks/{task['id']}",
            json={
                "title": task.get("title") or task.get("task_type"),
                "positive_prompt": payload.get("positive_prompt") or "",
                "safe_area": payload.get("safe_area") or "left",
                "overlay_copy_title": payload.get("overlay_copy_title") or "",
                "overlay_copy_sub": payload.get("overlay_copy_sub") or "",
            },
        )
        checks.append(("task update", response.status_code))

        response = client.patch(
            f"/api/skus/{sku['id']}/canvas",
            json=sku.get("canvas_json") or {"nodes": [], "edges": []},
            headers={"X-Canvas-Revision": str(sku.get("canvas_revision", 0))},
        )
        checks.append(("canvas save", response.status_code))
        stale = client.patch(
            f"/api/skus/{sku['id']}/canvas",
            json=sku.get("canvas_json") or {"nodes": [], "edges": []},
            headers={"X-Canvas-Revision": str(sku.get("canvas_revision", 0))},
        )
        assert stale.status_code == 409, (
            f"stale canvas revision returned {stale.status_code}: {stale.text[:300]}"
        )

        uploaded_url = ""
        try:
            response = client.post(
                f"/api/skus/{sku['id']}/folder-media",
                json={
                    "folderType": "source",
                    "dataUrl": _TEMP_PNG,
                    "label": "contract-smoke",
                },
            )
            checks.append(("source image upload", response.status_code))
            if response.status_code == 201:
                uploaded_url = str(response.json()["url"])
                assert uploaded_url in (response.json()["sku"].get("source_images") or [])

            response = client.request(
                "DELETE",
                f"/api/skus/{sku['id']}/folder-media",
                json={"folderType": "source", "url": uploaded_url},
            )
            checks.append(("source image remove", response.status_code))
            if response.status_code == 200:
                assert uploaded_url not in (response.json().get("source_images") or [])
        finally:
            if uploaded_url:
                async def cleanup() -> None:
                    async with AsyncSessionLocal() as session:
                        await session.execute(delete(Asset).where(Asset.url == uploaded_url))
                        await session.commit()
                    await engine.dispose()
                    if uploaded_url.startswith("/media/"):
                        root = MEDIA_ROOT.resolve()
                        path = (MEDIA_ROOT / Path(uploaded_url).name).resolve()
                        if path.parent == root and path.is_file():
                            path.unlink(missing_ok=True)

                asyncio.run(cleanup())

        response = client.post(
            "/api/nodes/execute",
            json={
                "skuId": sku["id"],
                "nodeType": "conditionNode",
                "nodeData": {"field": "qa_score", "operator": ">=", "value": "7.5"},
            },
        )
        checks.append(("node execute", response.status_code))

        variable_bindings = [
            {
                "id": "binding-title",
                "key": "product_title",
                "sourceNodeId": "source-variable",
                "path": "product.name",
                "required": True,
            },
            {
                "id": "binding-score",
                "key": "qa_result",
                "sourceNodeId": "qa-variable",
                "path": "scores[0]",
                "required": True,
            },
        ]
        variable_outputs = {
            "source-variable": {"product": {"name": "Variable Cup"}},
            "qa-variable": {"scores": [8.8]},
        }
        response = client.post(
            "/api/nodes/execute",
            json={
                "skuId": sku["id"],
                "nodeType": "codeNode",
                "nodeData": {
                    "codeBody": "return { title: input.product_title, score: input.qa_result };",
                    "variableBindings": variable_bindings,
                },
                "upstreamOutputsById": variable_outputs,
            },
        )
        checks.append(("variable reference code", response.status_code))
        if response.status_code == 200:
            result = response.json()
            assert result["status"] == "ok", result
            assert result["output"]["title"] == "Variable Cup"
            assert result["output"]["score"] == 8.8

        response = client.post(
            "/api/nodes/execute",
            json={
                "skuId": sku["id"],
                "nodeType": "llmNode",
                "nodeData": {
                    "userTemplate": "Title: {{product_title}} / Score: {{qa_result}}",
                    "variableBindings": variable_bindings,
                },
                "upstreamOutputsById": variable_outputs,
            },
        )
        checks.append(("variable prompt template", response.status_code))
        if response.status_code == 200:
            result = response.json()
            assert result["status"] == "ok", result
            base_output = result.get("base_output") or result["output"]
            assert "Variable Cup" in base_output["prompt"]
            assert "8.8" in base_output["prompt"]

        response = client.post(
            "/api/nodes/execute",
            json={
                "skuId": sku["id"],
                "nodeType": "codeNode",
                "nodeData": {
                    "codeBody": "return input;",
                    "variableBindings": [
                        {
                            "key": "missing",
                            "sourceNodeId": "missing-source",
                            "path": "name",
                            "required": True,
                        }
                    ],
                },
                "upstreamOutputsById": variable_outputs,
            },
        )
        checks.append(("variable missing guard", response.status_code))
        if response.status_code == 200:
            assert response.json()["status"] == "error"
            assert "来源节点" in response.json()["error"]

        brand = next(
            (
                item
                for item in state.get("brands", [])
                if item["id"] == sku.get("brand_id")
            ),
            state.get("brands", [{}])[0] if state.get("brands") else {},
        )
        response = client.post(
            "/api/nodes/execute",
            json={
                "skuId": sku["id"],
                "nodeType": "plannerNode",
                "upstreamOutputs": {
                    "source": {
                        "contract_version": 1,
                        "port_kind": "image",
                        "source_images": sku.get("source_images") or [],
                        "competitor_images": sku.get("competitor_images") or [],
                    },
                    "brand": {
                        "contract_version": 1,
                        "port_kind": "brand",
                        "brand_id": brand.get("id"),
                        "name": brand.get("name"),
                        "palette": brand.get("color_palette") or {},
                    },
                },
            },
        )
        checks.append(("planner port contract", response.status_code))
        if response.status_code == 200:
            planner = response.json()
            assert planner["status"] == "ok"
            assert planner["output"]["port_kind"] == "plan"
            expected_task_count = len(
                [item for item in tasks if item.get("sku_id") == sku["id"]]
            )
            assert len(planner["output"]["tasks"]) == expected_task_count

        response = client.post("/api/agent/checkup", json={"skuId": sku["id"]})
        checks.append(("agent checkup", response.status_code))

        response = client.get("/api/connectors")
        checks.append(("connector list", response.status_code))

        response = client.get(f"/api/skus/{sku['id']}/export")
        checks.append(("media zip export", response.status_code))
        if response.status_code == 200:
            with zipfile.ZipFile(BytesIO(response.content)) as archive:
                names = archive.namelist()
                assert "manifest.json" in names
                assert any(name.startswith("media/") for name in names)

        denied = client.post(
            "/api/users",
            json={
                "email": "forbidden@local.test",
                "name": "Should not be created",
                "role": "admin",
            },
        )
        assert denied.status_code == 403, (
            f"editor accessed admin route: {denied.status_code} {denied.text[:300]}"
        )

        failed = [
            f"{label}={status}"
            for label, status in checks
            if status not in {200, 201}
        ]
        print("contract checks:", ", ".join(f"{label}={status}" for label, status in checks))
        if failed:
            raise RuntimeError("contract smoke failures: " + ", ".join(failed))
    if cleanup_auth:
        cleanup_auth()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"contract smoke failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
