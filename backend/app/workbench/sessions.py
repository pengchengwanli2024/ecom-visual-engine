"""Browser session cookie helpers shared by auth routes and middleware."""

from datetime import timedelta
import hashlib
import secrets

from fastapi import Request, Response
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.workbench.extras import SESSION_TTL_SECONDS
from app.models import AuthSession, utc_now

SESSION_COOKIE_NAME = "ecom_session"
WORKSPACE_COOKIE_NAME = "ecom_workspace_id"


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def issue_session(
    session: AsyncSession,
    user_id: str,
    ttl_seconds: int = SESSION_TTL_SECONDS,
) -> str:
    await session.execute(
        delete(AuthSession).where(AuthSession.expires_at <= utc_now())
    )
    token = secrets.token_urlsafe(32)
    row = AuthSession(
        token_hash=hash_session_token(token),
        user_id=user_id,
        created_at=utc_now(),
        expires_at=utc_now() + timedelta(seconds=ttl_seconds),
    )
    session.add(row)
    await session.commit()
    return token


async def user_for_token(
    session: AsyncSession,
    token: str | None,
    document: dict,
) -> dict | None:
    if not token:
        return None
    row = (
        await session.execute(
            select(AuthSession).where(
                AuthSession.token_hash == hash_session_token(token),
                AuthSession.revoked_at.is_(None),
                AuthSession.expires_at > utc_now(),
            )
        )
    ).scalar_one_or_none()
    if not row:
        return None
    return next(
        (user for user in document.get("users", []) if user["id"] == row.user_id),
        None,
    )


async def revoke_session(session: AsyncSession, token: str | None) -> None:
    if not token:
        return
    row = await session.get(AuthSession, hash_session_token(token))
    if row and row.revoked_at is None:
        row.revoked_at = utc_now()
        await session.commit()


async def replace_user_sessions(session: AsyncSession, user_id: str) -> str:
    """Revoke every session for a user and return one fresh replacement token."""
    await session.execute(
        update(AuthSession)
        .where(
            AuthSession.user_id == user_id,
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=utc_now())
    )
    return await issue_session(session, user_id)


def set_session_cookie(response: Response, request: Request, token: str) -> None:
    secure = request.url.scheme == "https" or (
        request.headers.get("x-forwarded-proto") or ""
    ).lower() == "https"
    response.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")


def response_sets_session_cookie(response: Response) -> bool:
    return any(
        header.strip().lower().startswith(f"{SESSION_COOKIE_NAME}=")
        for header in response.headers.getlist("set-cookie")
    )
