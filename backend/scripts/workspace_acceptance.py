"""Verify authentication, workspace isolation and protected media end to end."""

from __future__ import annotations

import asyncio
import os
import uuid
from pathlib import Path

import httpx
from sqlalchemy import delete, select

from app.database import AsyncSessionLocal, engine
from app.models import AuthSession, Workspace
from app.services.storage import MEDIA_ROOT
from app.workbench import extras
from app.workbench.extras import delete_workspace_document
from app.workbench.sessions import hash_session_token
from auth_test_client import authenticate_test_user


BASE_URL = os.environ.get("ECOMFLOW_API_BASE", "http://127.0.0.1:8001")
DEFAULT_WORKSPACE_ID = "workspace_default"
_PNG = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8"
    "/x8AAusB9Wl2ZQAAAABJRU5ErkJggg=="
)


def require(response: httpx.Response, status: int, label: str):
    if response.status_code != status:
        raise RuntimeError(
            f"{label} returned HTTP {response.status_code}: {response.text[:500]}"
        )
    return response.json() if response.content else None


async def cleanup(workspace_id: str, media_urls: list[str]) -> None:
    async with AsyncSessionLocal() as session:
        await session.execute(delete(Workspace).where(Workspace.id == workspace_id))
        await session.commit()
    await engine.dispose()
    delete_workspace_document(workspace_id)

    media_root = MEDIA_ROOT.resolve()
    for url in media_urls:
        if not url.startswith("/media/"):
            continue
        path = (MEDIA_ROOT / Path(url).name).resolve()
        if path.parent == media_root and path.is_file():
            path.unlink(missing_ok=True)


def main() -> int:
    workspace_id = ""
    media_urls: list[str] = []
    cleanup_auth = None
    suffix = uuid.uuid4().hex[:8].upper()
    try:
        with httpx.Client(base_url=BASE_URL, timeout=30.0) as anonymous:
            require(anonymous.get("/api/state"), 401, "anonymous state")

        with httpx.Client(base_url=BASE_URL, timeout=30.0) as client:
            cleanup_auth = authenticate_test_user(client, "admin")
            raw_token = client.headers["Authorization"].removeprefix("Bearer ")
            with extras._SYNC_SESSION() as sync_session:
                stored_session = sync_session.get(
                    AuthSession,
                    hash_session_token(raw_token),
                )
                if stored_session is None:
                    raise RuntimeError("shared auth session was not persisted")
                raw_session = (
                    sync_session.execute(
                        select(AuthSession).where(
                            AuthSession.token_hash == raw_token
                        )
                    )
                    .scalars()
                    .first()
                )
                if raw_session is not None:
                    raise RuntimeError("raw session token was stored in PostgreSQL")

            state = require(client.get("/api/state"), 200, "authenticated state")
            if state["currentWorkspaceId"] != DEFAULT_WORKSPACE_ID:
                raise RuntimeError("legacy data was not mapped to default workspace")
            if not any(item["id"] == DEFAULT_WORKSPACE_ID for item in state["workspaces"]):
                raise RuntimeError("default workspace membership is missing")

            created_workspace = require(
                client.post(
                    "/api/workspaces",
                    json={"name": f"隔离验收 {suffix}"},
                ),
                201,
                "create workspace",
            )
            workspace_id = str(created_workspace["id"])
            client.cookies.set("ecom_workspace_id", workspace_id)

            isolated = require(client.get("/api/state"), 200, "isolated state")
            if isolated["currentWorkspaceId"] != workspace_id:
                raise RuntimeError("workspace cookie did not select the new workspace")
            if isolated["skus"]:
                raise RuntimeError("new workspace unexpectedly contains SKUs")

            created = require(
                client.post(
                    "/api/skus/batch",
                    json={
                        "items": [
                            {
                                "sku_code": f"TENANT-{suffix}",
                                "product_name": "工作区隔离验收商品",
                                "selling_points": ["租户隔离"],
                                "source_image_url": _PNG,
                            }
                        ]
                    },
                ),
                201,
                "create isolated SKU",
            )
            sku = created["created"][0]["sku"]
            sku_id = str(sku["id"])
            media_urls.extend(sku.get("source_images") or [])

            isolated = require(client.get("/api/state"), 200, "isolated state after create")
            if [item["id"] for item in isolated["skus"]] != [sku_id]:
                raise RuntimeError("isolated SKU was not visible in its workspace")

            planned = require(
                client.post(
                    f"/api/skus/{sku_id}/plan",
                    json={"autoEnqueueImages": False, "enqueueMode": "none"},
                ),
                200,
                "isolated plan",
            )
            if planned.get("task_count") != 10:
                raise RuntimeError(f"isolated plan returned {planned}")
            isolated = require(
                client.get("/api/state"), 200, "isolated state after plan"
            )
            isolated_tasks = [
                task for task in isolated["tasks"] if task["sku_id"] == sku_id
            ]
            if len(isolated_tasks) != 10:
                raise RuntimeError("isolated workspace task list is incomplete")

            client.cookies.set("ecom_workspace_id", DEFAULT_WORKSPACE_ID)
            default_state = require(
                client.get("/api/state"), 200, "default state after create"
            )
            if any(item["id"] == sku_id for item in default_state["skus"]):
                raise RuntimeError("workspace SKU leaked into default state")
            require(
                client.get(f"/api/skus/{sku_id}/workflow/runs"),
                404,
                "cross-workspace workflow history",
            )
            require(
                client.get(f"/api/skus/{sku_id}/export"),
                404,
                "cross-workspace export",
            )
            require(
                client.patch(
                    f"/api/tasks/{isolated_tasks[0]['id']}",
                    json={"overlay_copy_title": "must not cross"},
                ),
                404,
                "cross-workspace task update",
            )

            media_url = media_urls[0]
            with httpx.Client(base_url=BASE_URL, timeout=30.0) as anonymous:
                require(anonymous.get(media_url), 401, "anonymous media")
                require(
                    anonymous.get("/api/events?clientId=anonymous-probe"),
                    401,
                    "anonymous SSE",
                )
            auth_header = client.headers.pop("Authorization")
            require(client.get("/api/state"), 200, "cookie-only state")
            with client.stream(
                "GET", "/api/events?clientId=workspace-acceptance"
            ) as response:
                if response.status_code != 200:
                    raise RuntimeError(
                        f"cookie-only SSE returned {response.status_code}"
                    )
                first_event = next(response.iter_lines(), "")
                if "connected" not in first_event:
                    raise RuntimeError("authenticated SSE did not send connected event")
            media_response = client.get(media_url)
            if media_response.status_code != 200:
                raise RuntimeError(
                    f"authenticated media returned {media_response.status_code}"
                )
            client.headers["Authorization"] = auth_header
            client.headers.pop("Authorization")
            require(client.post("/api/auth/logout"), 200, "logout")
            require(client.get("/api/state"), 401, "state after logout")
            with extras._SYNC_SESSION() as sync_session:
                revoked = sync_session.get(
                    AuthSession,
                    hash_session_token(raw_token),
                )
                if not revoked or revoked.revoked_at is None:
                    raise RuntimeError("logout did not revoke the database session")

            print(
                "workspace acceptance: "
                f"default_skus={len(default_state['skus'])}, "
                f"isolated_skus=1, workspace={workspace_id}, media=protected"
            )
    finally:
        if workspace_id:
            asyncio.run(cleanup(workspace_id, [url for url in media_urls if url]))
        if cleanup_auth:
            cleanup_auth()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
