"""Temporary authenticated client for local acceptance scripts."""

from __future__ import annotations

import uuid
import asyncio
from collections.abc import Callable

import httpx
from sqlalchemy import delete

from app.database import AsyncSessionLocal, engine
from app.models import AppUser, WorkspaceMember
from app.workbench.extras import load, save, set_password
from app.workbench.shape import now_iso


def authenticate_test_user(
    client: httpx.Client, role: str = "editor"
) -> Callable[[], None]:
    document = load()
    suffix = uuid.uuid4().hex[:8]
    user_id = f"user_accept_{suffix}"
    email = f"accept-{suffix}@local.test"
    password = f"accept-{suffix}-pass"
    user = {
        "id": user_id,
        "email": email,
        "name": "验收临时账号",
        "role": role,
        "title": "automated acceptance",
        "avatar_color": "#38BDF8",
        "status": "active",
        "created_at": now_iso(),
    }
    document["users"].append(user)
    set_password(document, user_id, password)
    save(document)

    response = client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    if response.status_code != 200:
        cleanup_test_user(user_id)
        raise RuntimeError(
            f"test login failed: HTTP {response.status_code} {response.text[:300]}"
        )
    token = str(response.json()["token"])
    client.headers["Authorization"] = f"Bearer {token}"

    def cleanup() -> None:
        cleanup_test_user(user_id)

    return cleanup


def authenticate_test_editor(client: httpx.Client) -> Callable[[], None]:
    return authenticate_test_user(client, "editor")


def cleanup_test_user(user_id: str) -> None:
    async def remove_membership() -> None:
        async with AsyncSessionLocal() as session:
            await session.execute(
                delete(WorkspaceMember).where(WorkspaceMember.user_id == user_id)
            )
            await session.execute(delete(AppUser).where(AppUser.id == user_id))
            await session.commit()
        await engine.dispose()

    asyncio.run(remove_membership())
    document = load()
    document["users"] = [
        user for user in document["users"] if user.get("id") != user_id
    ]
    document["password_hashes"].pop(user_id, None)
    save(document)
