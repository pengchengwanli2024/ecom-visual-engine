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
            source_id = next(
                node["id"] for node in first["execution_canvas"]["nodes"]
                if node["type"] == "sourceNode"
            )

            heartbeat = require(
                client.patch(
                    f"/api/workflow/runs/{first['id']}",
                    json={
                        "status": "RUNNING",
                        "heartbeat": True,
                        "last_node_id": source_id,
                        "checkpoint": {"completed_node_ids": [source_id]},
                    },
                ),
                200,
                "heartbeat checkpoint",
            )
            if (
                heartbeat["last_node_id"] != source_id
                or heartbeat["checkpoint"].get("completed_node_ids")
            ):
                raise RuntimeError("run heartbeat was lost or client checkpoint was accepted")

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

            source_node = next(node for node in first["execution_canvas"]["nodes"] if node["id"] == source_id)
            require(
                client.patch(
                    f"/api/skus/{sku_id}/canvas",
                    json={
                        "nodes": [
                            source_node,
                            {
                                "id": "condition", "type": "conditionNode",
                                "data": {"field": "product_name", "operator": "==", "value": "运行控制验收"},
                            },
                            {"id": "true-path", "type": "mergeNode"},
                            {"id": "false-path", "type": "mergeNode"},
                            {"id": "join", "type": "mergeNode"},
                        ],
                        "edges": [
                            {"id": "source-to-condition", "source": source_id, "target": "condition"},
                            {"id": "true", "source": "condition", "sourceHandle": "true-out", "target": "true-path"},
                            {"id": "false", "source": "condition", "sourceHandle": "false-out", "target": "false-path"},
                            {"id": "true-to-join", "source": "true-path", "target": "join"},
                            {"id": "false-to-join", "source": "false-path", "target": "join"},
                        ],
                    },
                ),
                200,
                "save conditional draft",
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
            executed_source = require(
                client.post(f"/api/workflow/runs/{resume_source['id']}/nodes/{source_id}/execute"),
                200,
                "execute source node",
            )
            if executed_source["status"] != "ok":
                raise RuntimeError(f"source did not execute: {executed_source}")
            require(
                client.patch(
                    f"/api/workflow/runs/{resume_source['id']}",
                    json={
                        "status": "FAILED",
                        "node_count": 3,
                        "success_count": 1,
                        "error_count": 1,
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
                or resumed["input_sha256"] != resume_source["input_sha256"]
                or resumed["checkpoint"]["completed_node_ids"] != [source_id]
                or resumed["checkpoint"]["outputs"][source_id] != executed_source["output"]
            ):
                raise RuntimeError("workflow resume checkpoint was not copied")
            require(
                client.post(f"/api/workflow/runs/{resumed['id']}/cancel"),
                200,
                "cancel resumed run",
            )

            background = require(
                client.post(
                    f"/api/skus/{sku_id}/workflow/runs",
                    json={"background": True, "resume_from_run_id": resume_source["id"]},
                ),
                201,
                "start background continuation",
            )
            if background["execution_runner"] != "worker" or background["success_count"] != 1:
                raise RuntimeError("background continuation did not load its checkpoint")
            background_path = f"/api/workflow/runs/{background['id']}"
            require(
                client.post(f"{background_path}/nodes/{source_id}/execute"),
                409,
                "reject browser dispatch for a background run",
            )
            require(
                client.patch(background_path, json={"status": "COMPLETED"}),
                409,
                "reject browser progress for a background run",
            )
            deadline = time.monotonic() + 30
            while background["status"] == "RUNNING" and time.monotonic() < deadline:
                time.sleep(0.25)
                background = require(client.get(background_path), 200, "poll background run")
            if (
                background["status"] != "COMPLETED"
                or background["success_count"] != 4
                or background["skipped_count"] != 1
                or background["checkpoint"]["branches"].get("condition") != "true-out"
                or background["checkpoint"]["outputs"]["join"]["branch_count"] != 1
                or background["input_sha256"] != resume_source["input_sha256"]
                or background["checkpoint"]["outputs"][source_id] != executed_source["output"]
            ):
                raise RuntimeError(f"background continuation did not complete: {background['trace']}")

            print(
                "workflow control acceptance: "
                f"idempotency=yes, heartbeat=yes, cancel={final_cancel['status']}, "
                f"timeout={timed_out['status']}, resume=yes, background={background['status']}"
            )
            return 0
    finally:
        if sku_id:
            asyncio.run(cleanup(sku_id, media_urls))
        if cleanup_auth:
            cleanup_auth()


if __name__ == "__main__":
    raise SystemExit(main())
