"""Verify or re-encrypt stored OAuth credentials using the configured keyring."""

from __future__ import annotations

import argparse
import asyncio
import json

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from sqlalchemy import select, text, update
from sqlalchemy.exc import SQLAlchemyError


async def rotate(keys: list[Fernet], *, apply: bool, require_primary: bool) -> dict[str, int | bool]:
    from app.database import AsyncSessionLocal
    from app.models import OAuthCredential

    primary = keys[0]
    keyring = MultiFernet(keys)
    counts = {"primary": 0, "fallback": 0, "unreadable": 0, "rotated": 0}
    async with AsyncSessionLocal.begin() as session:
        if apply:
            await session.execute(text("SET LOCAL lock_timeout = '5s'"))
            # Keep credential inserts, refreshes and other rotations outside this transaction.
            await session.execute(text("LOCK TABLE oauth_credentials IN SHARE ROW EXCLUSIVE MODE"))
        records = await session.stream(select(OAuthCredential.id, OAuthCredential.encrypted_token).order_by(
            OAuthCredential.id,
        ).execution_options(yield_per=100))
        try:
            async for record_id, value in records:
                ciphertext = value.encode("utf-8")
                try:
                    primary.decrypt(ciphertext)
                except InvalidToken:
                    pass
                else:
                    counts["primary"] += 1
                    continue
                try:
                    rotated = keyring.rotate(ciphertext)
                except InvalidToken:
                    counts["unreadable"] += 1
                    continue
                counts["fallback"] += 1
                if apply:
                    await session.execute(update(OAuthCredential).where(OAuthCredential.id == record_id).values(
                        encrypted_token=rotated.decode("ascii"), updated_at=OAuthCredential.updated_at,
                    ))
                    counts["rotated"] += 1
        finally:
            await records.close()
        if apply and counts["unreadable"]:
            await session.rollback()
            counts["rotated"] = 0
    needs_rotation = counts["fallback"] - counts["rotated"]
    return {
        **counts, "needs_rotation": needs_rotation,
        "ready": counts["unreadable"] == 0 and (not require_primary or needs_rotation == 0),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="Re-encrypt stored credentials in one transaction.")
    mode.add_argument("--require-primary", action="store_true", help="Verify the primary key can read every credential.")
    args = parser.parse_args()
    try:
        from app.config import get_settings, oauth_fernet_keys

        settings = get_settings()
        keys = oauth_fernet_keys(settings.oauth_token_encryption_key, settings.oauth_token_decryption_keys)
    except ValueError:
        print(json.dumps({"ready": False, "error": "Set valid OAuth primary and decryption keys before checking."}))
        return 1
    try:
        report = asyncio.run(rotate(keys, apply=args.apply, require_primary=args.require_primary))
    except (SQLAlchemyError, OSError):
        print(json.dumps({"ready": False, "error": "OAuth credential database check failed or the lock timed out."}))
        return 1
    print(json.dumps(report))
    return 0 if report["ready"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
