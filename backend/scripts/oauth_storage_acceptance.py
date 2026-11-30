"""Verify encrypted OAuth credential persistence without contacting providers."""

from __future__ import annotations

import asyncio

from sqlalchemy import select

from app.database import AsyncSessionLocal, engine
from app.models import OAuthCredential
from app.workbench.oauth_flow import disconnect, session_snapshot
from app.workbench.secure_tokens import decrypt_external_token, encrypt_external_token
from app.workbench.workspaces import (
    DEFAULT_WORKSPACE_ID,
    reset_workspace_context,
    set_workspace_context,
)


async def main() -> None:
    tokens = set_workspace_context("oauth-acceptance", DEFAULT_WORKSPACE_ID, "admin")
    try:
        async with AsyncSessionLocal() as session:
            await disconnect(session, "github")
            plaintext = "provider-token-that-must-not-be-stored"
            encrypted = encrypt_external_token(plaintext)
            if plaintext in encrypted or decrypt_external_token(encrypted) != plaintext:
                raise RuntimeError("OAuth token encryption round-trip failed")
            session.add(
                OAuthCredential(
                    workspace_id=DEFAULT_WORKSPACE_ID,
                    provider="github",
                    encrypted_token=encrypted,
                    account_label="@acceptance",
                )
            )
            await session.commit()

            row = (
                await session.execute(
                    select(OAuthCredential).where(
                        OAuthCredential.workspace_id == DEFAULT_WORKSPACE_ID,
                        OAuthCredential.provider == "github",
                    )
                )
            ).scalar_one()
            if row.encrypted_token == plaintext:
                raise RuntimeError("OAuth token was stored as plaintext")
            status = await session_snapshot(session, "github")
            if not status["hasActiveSession"]:
                raise RuntimeError("encrypted OAuth credential was not discoverable")
            await disconnect(session, "github")
            remaining = (
                await session.execute(
                    select(OAuthCredential).where(
                        OAuthCredential.workspace_id == DEFAULT_WORKSPACE_ID,
                        OAuthCredential.provider == "github",
                    )
                )
            ).scalar_one_or_none()
            if remaining:
                raise RuntimeError("OAuth credential disconnect did not persist")
            print("oauth storage acceptance: encrypted=yes persisted=yes revoked=yes")
    finally:
        reset_workspace_context(tokens)
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
