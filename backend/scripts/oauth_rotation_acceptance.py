"""Exercise OAuth key rotation with separate processes and an isolated PostgreSQL database."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from datetime import datetime, timezone
from unittest.mock import patch

from cryptography.fernet import Fernet
from sqlalchemy import delete, select

from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.models import OAuthCredential, Workspace
from app.workbench.oauth_flow import sync_provider
from app.workbench.secure_tokens import decrypt_external_token, encrypt_external_token
from app.workbench.workspaces import reset_workspace_context, set_workspace_context


async def invoke(primary: str, fallback: str, *args: str, succeeds: bool = True) -> dict:
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "scripts.rotate_oauth_credentials", *args,
        env={**os.environ, "OAUTH_TOKEN_ENCRYPTION_KEY": primary, "OAUTH_TOKEN_DECRYPTION_KEYS": fallback},
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await process.communicate()
    assert ((process.returncode == 0) == succeeds) and not stderr
    assert all(value.encode("ascii") not in stdout for value in [primary, fallback] if value)
    assert b"fixture-token" not in stdout
    return json.loads(stdout)


async def read_credentials() -> list:
    async with AsyncSessionLocal() as session:
        return list(await session.scalars(select(OAuthCredential).order_by(OAuthCredential.id)))


async def assert_sync(workspace_id: str, expected_account: str) -> None:
    tokens = set_workspace_context("rotation-acceptance", workspace_id, "editor")
    try:
        async with AsyncSessionLocal() as session:
            result = await sync_provider(session, "notion", {}, [])
        assert result["ok"] is True and expected_account in result["message"]
    finally:
        reset_workspace_context(tokens)


async def exercise() -> dict:
    settings = get_settings()
    if settings.app_env != "development" or await read_credentials():
        raise SystemExit("Use an isolated development database without OAuth credentials.")
    old, new, unknown = [Fernet.generate_key().decode("ascii") for _ in range(3)]
    workspaces = ("oauth-rotation-source", "oauth-rotation-extra")
    updated_at = datetime(2026, 1, 1, tzinfo=timezone.utc)
    old_cipher = Fernet(old).encrypt_at_time(b"fixture-token-existing", 1700000000).decode("ascii")
    new_cipher = Fernet(new).encrypt(b"fixture-token-fresh").decode("ascii")

    async with AsyncSessionLocal.begin() as session:
        session.add_all([Workspace(id=workspace, slug=workspace, name=workspace) for workspace in workspaces])
        await session.flush()
        session.add_all([
            OAuthCredential(id="oauth-1-existing", workspace_id=workspaces[0], provider="notion",
                            encrypted_token=old_cipher, account_label="existing account", updated_at=updated_at),
            OAuthCredential(id="oauth-2-fresh", workspace_id=workspaces[1], provider="notion",
                            encrypted_token=new_cipher, account_label="fresh account", updated_at=updated_at),
            OAuthCredential(id="oauth-3-unreadable", workspace_id=workspaces[1], provider="shopify",
                            encrypted_token=Fernet(unknown).encrypt(b"fixture-token-unknown").decode("ascii")),
        ])

    before = [row.encrypted_token for row in await read_credentials()]
    failure = await invoke(new, old, "--apply", succeeds=False)
    assert not failure["ready"] and failure["unreadable"] == 1 and failure["rotated"] == 0
    assert [row.encrypted_token for row in await read_credentials()] == before
    async with AsyncSessionLocal.begin() as session:
        await session.execute(delete(OAuthCredential).where(OAuthCredential.id == "oauth-3-unreadable"))

    with patch.multiple(settings, oauth_token_encryption_key=old, oauth_token_decryption_keys=new):
        assert decrypt_external_token(new_cipher) == "fixture-token-fresh"
        assert Fernet(old).decrypt(encrypt_external_token("fixture-token-stage").encode()) == b"fixture-token-stage"
    with patch.multiple(settings, oauth_token_encryption_key=new, oauth_token_decryption_keys=old):
        await assert_sync(workspaces[0], "existing account")
        await assert_sync(workspaces[1], "fresh account")
    assert (await invoke(new, "", succeeds=False))["unreadable"] == 1
    preview = await invoke(new, old)
    assert preview["needs_rotation"] == 1 and preview["rotated"] == 0
    assert [row.encrypted_token for row in await read_credentials()] == before[:2]
    assert (await invoke(new, old, "--require-primary", succeeds=False))["needs_rotation"] == 1
    applied = await invoke(new, old, "--apply")
    assert applied["rotated"] == 1 and applied["needs_rotation"] == 0
    final = await read_credentials()
    assert [item.updated_at for item in final] == [updated_at, updated_at] and final[1].encrypted_token == new_cipher
    reencrypted = final[0].encrypted_token.encode("ascii")
    assert Fernet(new).decrypt(reencrypted) == b"fixture-token-existing"
    assert Fernet(new).extract_timestamp(reencrypted) == 1700000000
    assert (await invoke(new, "", "--require-primary"))["primary"] == 2
    assert (await invoke(new, old, "--apply"))["rotated"] == 0
    with patch.multiple(settings, oauth_token_encryption_key=new, oauth_token_decryption_keys=""):
        await assert_sync(workspaces[0], "existing account")
        await assert_sync(workspaces[1], "fresh account")

    async with AsyncSessionLocal.begin() as session:
        await session.execute(delete(Workspace).where(Workspace.id.in_(workspaces)))
    return {"verified_credentials": 2, "rolled_back_on_unreadable": True, "preview_read_only": True,
            "old_key_removed": True, "unchanged_metadata": True, "idempotent_apply": True, "external_calls": 0}


async def main() -> None:
    try:
        print(json.dumps(await exercise(), indent=2))
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
