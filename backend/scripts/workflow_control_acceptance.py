"""Exercise workflow idempotency, heartbeat, cancellation and timeout over HTTP."""

from __future__ import annotations

import asyncio
import time
import uuid

import httpx

from auth_test_client import authenticate_test_editor
from workflow_acceptance import BASE_URL, _SOURCE_IMAGE, cleanup, require


def main() -> int:
    suffix = uuid.uuid4().hex[:8].upper()
    sku_id = ""
    media_urls: list[str] = []
    cleanup_auth = None
    try:
        with httpx.Client(base_url=BASE_URL, timeout=30.0) as client:
            cleanup_auth = authenticate_test_editor(client)
            state = require(client.get("/api/state"), 200, "state")
            brand_id = state["brands"][0]["id"] if state.get("brands") else None
            created = require(
                client.post(
                    "/api/skus/batch",
                    json={
                        "items": [
                            {
                                "sku_code": f"RUNCTRL-{suffix}",
                                "product_name": "运行控制验收",
                                "brand_id": brand_id,
                                "selling_points": ["可取消", "可追踪"],
                                "source_image_url": _SOURCE_IMAGE,
                                "competitor_image_url": _SOURCE_IMAGE,
                                "production_mode": "image_only",
                            }
                        ]
                    },
                ),
                201,
                "create control SKU",
            )
            sku = created["created"][0]["sku"]
            sku_id = str(sku["id"])
            media_urls.extend(sku.get("source_images") or [])
            media_urls.extend(sku.get("competitor_images") or [])

            key = f"acceptance-{suffix}"
            start_payload = {
                "idempotency_key": key,
                "timeout_seconds": 300,
            }
            first = require(
                client.post(
                    f"/api/skus/{sku_id}/workflow/runs",
                    headers={"Idempotency-Key": key},
                    json=start_payload,
                ),
                201,
                "first idempotent run",
            )
            repeated = require(
                client.post(
                    f"/api/skus/{sku_id}/workflow/runs",
                    headers={"Idempotency-Key": key},
                    json=start_payload,
                ),
                200,
                "repeated idempotent run",
            )
            if repeated["id"] != first["id"] or not repeated["idempotency_reused"]:
                raise RuntimeError("idempotency key did not return the original run")

            heartbeat = require(
                client.patch(
                    f"/api/workflow/runs/{first['id']}",
                    json={
                        "status": "RUNNING",
                        "heartbeat": True,
                        "last_node_id": "source-1",
                        "checkpoint": {"completed_node_ids": ["source-1"]},
                    },
                ),
                200,
                "heartbeat checkpoint",
            )
            if (
                heartbeat["last_node_id"] != "source-1"
                or heartbeat["checkpoint"].get("completed_node_ids")
                != ["source-1"]
            ):
                raise RuntimeError("run heartbeat or checkpoint was not persisted")

            cancelled = require(
                client.post(f"/api/workflow/runs/{first['id']}/cancel"),
                200,
                "cancel run",
            )
            if (
                cancelled["status"] != "CANCELLED"
                or not cancelled["cancel_requested_at"]
            ):
                raise RuntimeError(f"cancel did not produce a terminal state: {cancelled}")
            rejected = client.patch(
                f"/api/workflow/runs/{first['id']}",
                json={"status": "COMPLETED"},
            )
            if rejected.status_code != 409:
                raise RuntimeError(
                    f"terminal cancellation was overwritten: {rejected.status_code}"
                )
            final_cancel = require(
                client.patch(
                    f"/api/workflow/runs/{first['id']}",
                    json={
                        "status": "CANCELLED",
                        "trace": [
                            {
                                "nodeId": "source-1",
                                "status": "skipped",
                                "summary": "cancelled by acceptance",
                            }
                        ],
                    },
                ),
                200,
                "persist cancelled trace",
            )
            if final_cancel["status"] != "CANCELLED":
                raise RuntimeError("cancelled trace changed the terminal status")

            timeout_run = require(
                client.post(
                    f"/api/skus/{sku_id}/workflow/runs",
                    headers={"Idempotency-Key": f"{key}-timeout"},
                    json={"timeout_seconds": 1},
                ),
                201,
                "start timeout run",
            )
            time.sleep(1.2)
            timed_out = require(
                client.get(f"/api/workflow/runs/{timeout_run['id']}"),
                200,
                "read timed out run",
            )
            if timed_out["status"] != "TIMED_OUT" or not timed_out["finished_at"]:
                raise RuntimeError(f"timeout was not reconciled: {timed_out}")
            timeout_override = client.patch(
                f"/api/workflow/runs/{timeout_run['id']}",
                json={"status": "COMPLETED"},
            )
            if timeout_override.status_code != 409:
                raise RuntimeError(
                    f"terminal timeout was overwritten: {timeout_override.status_code}"
                )

            resume_source = require(
                client.post(
                    f"/api/skus/{sku_id}/workflow/runs",
                    headers={"Idempotency-Key": f"{key}-resume-source"},
                    json={"timeout_seconds": 300},
                ),
                201,
                "start resume source run",
            )
            require(
                client.patch(
                    f"/api/workflow/runs/{resume_source['id']}",
                    json={
                        "status": "FAILED",
                        "node_count": 3,
                        "success_count": 1,
                        "error_count": 1,
                        "checkpoint": {
                            "completed_node_ids": ["source-1"],
                            "outputs": {
                                "source-1": {"product_name": "Resume Cup"}
                            },
                        },
                    },
                ),
                200,
                "finish resume source",
            )
            resumed = require(
                client.post(
                    f"/api/skus/{sku_id}/workflow/runs",
                    headers={"Idempotency-Key": f"{key}-resumed"},
                    json={
                        "timeout_seconds": 300,
                        "resume_from_run_id": resume_source["id"],
                    },
                ),
                201,
                "resume workflow run",
            )
            if (
                resumed["resumed_from_run_id"] != resume_source["id"]
                or resumed["checkpoint"]["completed_node_ids"] != ["source-1"]
                or resumed["checkpoint"]["outputs"]["source-1"]["product_name"]
                != "Resume Cup"
            ):
                raise RuntimeError("workflow resume checkpoint was not copied")
            require(
                client.post(f"/api/workflow/runs/{resumed['id']}/cancel"),
                200,
                "cancel resumed run",
            )

            print(
                "workflow control acceptance: "
                f"idempotency=yes, heartbeat=yes, cancel={final_cancel['status']}, "
                f"timeout={timed_out['status']}, resume=yes"
            )
            return 0
    finally:
        if sku_id:
            asyncio.run(cleanup(sku_id, media_urls))
        if cleanup_auth:
            cleanup_auth()


if __name__ == "__main__":
    raise SystemExit(main())
