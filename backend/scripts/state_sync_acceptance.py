"""Verify paginated state reads and targeted SKU refresh contracts."""

from __future__ import annotations

import httpx

from auth_test_client import authenticate_test_editor
from workflow_acceptance import BASE_URL, require


def main() -> int:
    cleanup_auth = None
    try:
        with httpx.Client(base_url=BASE_URL, timeout=30.0) as client:
            cleanup_auth = authenticate_test_editor(client)
            first_page = require(
                client.get(
                    "/api/state?sku_offset=0&sku_limit=1&task_limit=1&minimal=true"
                ),
                200,
                "minimal first page",
            )
            pagination = first_page["pagination"]
            if pagination["limit"] != 1 or pagination["total"] < 1:
                raise RuntimeError(f"invalid pagination metadata: {pagination}")
            if len(first_page["skus"]) > 1 or len(first_page["tasks"]) > 1:
                raise RuntimeError("state page ignored requested limits")
            if "brands" in first_page or "workspaces" in first_page:
                raise RuntimeError("minimal page included configuration payload")

            second_page = require(
                client.get(
                    "/api/state?sku_offset=1&sku_limit=1&task_limit=1&minimal=true"
                ),
                200,
                "minimal second page",
            )
            if (
                first_page["skus"]
                and second_page["skus"]
                and first_page["skus"][0]["id"]
                == second_page["skus"][0]["id"]
            ):
                raise RuntimeError("pagination offset returned a duplicate SKU")

            sku_id = first_page["skus"][0]["id"]
            targeted = require(
                client.get(
                    f"/api/state?ids={sku_id}&minimal=true&task_limit=100"
                ),
                200,
                "targeted SKU state",
            )
            if [sku["id"] for sku in targeted["skus"]] != [sku_id]:
                raise RuntimeError("targeted state returned a different SKU")
            if any(task["sku_id"] != sku_id for task in targeted["tasks"]):
                raise RuntimeError("targeted state returned tasks from another SKU")

            print(
                "state sync acceptance: "
                f"total={pagination['total']}, page_skus={len(first_page['skus'])}, "
                f"page_tasks={len(first_page['tasks'])}, targeted={sku_id}"
            )
            return 0
    finally:
        if cleanup_auth:
            cleanup_auth()


if __name__ == "__main__":
    raise SystemExit(main())
