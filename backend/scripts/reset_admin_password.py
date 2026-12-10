"""Reset one administrator password locally and revoke existing sessions."""
from __future__ import annotations

import argparse
import asyncio
import getpass
import os
import sys
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import select, update

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


def _load_env_file(env_file: str | None) -> None:
    if not env_file:
        return
    path = Path(env_file)
    if not path.is_file():
        raise SystemExit(f"env file not found: {path}")
    load_dotenv(path, override=True)


def read_password() -> str:
    value = os.environ.get("ECOMFLOW_NEW_ADMIN_PASSWORD", "")
    if value:
        return value
    first = getpass.getpass("New admin password (min 8 chars): ")
    second = getpass.getpass("Repeat new admin password: ")
    if first != second:
        raise SystemExit("passwords do not match")
    return first


async def reset(email: str | None) -> str:
    from app.database import AsyncSessionLocal
    from app.models import AppSetting, AppUser, AuthSession, utc_now
    from app.workbench.extras import _hash_password, load

    password = read_password()
    if len(password) < 8:
        raise SystemExit("password must contain at least 8 characters")
    await asyncio.to_thread(load)
    async with AsyncSessionLocal() as session:
        users = list((await session.execute(select(AppUser))).scalars())
        if email:
            user = next(
                (item for item in users if item.role == "admin" and item.email.lower() == email.lower()),
                None,
            )
        else:
            user = next(
                (item for item in users if item.role == "admin"),
                None,
            )
        if user is None:
            raise SystemExit("administrator account not found")
        user.password_hash = _hash_password(password)
        user.status = "active"
        setting = await session.get(AppSetting, "adminClaimed")
        if setting is None:
            session.add(AppSetting(key="adminClaimed", value=True, updated_at=utc_now()))
        else:
            setting.value = True
            setting.updated_at = utc_now()
        await session.execute(
            update(AuthSession)
            .where(
                AuthSession.user_id == user.id,
                AuthSession.revoked_at.is_(None),
            )
            .values(revoked_at=utc_now())
        )
        await session.commit()
        return user.email


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--email")
    parser.add_argument("--env-file", help="Path to .env / .env.production file")
    args = parser.parse_args()
    _load_env_file(args.env_file)
    email = asyncio.run(reset(args.email))
    print(f"administrator password reset: {email}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
