"""Workspace membership, request context and tenant resolution."""

from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass
import re
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Workspace, WorkspaceMember, utc_now
from app.workbench.authz import ROLE_RANK

DEFAULT_WORKSPACE_ID = "workspace_default"
DEFAULT_WORKSPACE_NAME = "默认工作区"
WORKSPACE_HEADER = "X-Workspace-Id"

_workspace_id: ContextVar[str | None] = ContextVar(
    "workbench_workspace_id", default=None
)
_user_id: ContextVar[str | None] = ContextVar("workbench_user_id", default=None)
_workspace_role: ContextVar[str | None] = ContextVar(
    "workbench_workspace_role", default=None
)


@dataclass(frozen=True)
class WorkspaceAccess:
    workspace: Workspace
    member: WorkspaceMember


def current_workspace_id(default: str | None = DEFAULT_WORKSPACE_ID) -> str:
    return _workspace_id.get() or default or DEFAULT_WORKSPACE_ID


def current_user_id() -> str | None:
    return _user_id.get()


def current_workspace_role() -> str | None:
    return _workspace_role.get()


def set_workspace_context(user_id: str, workspace_id: str, role: str):
    user_token = _user_id.set(user_id)
    workspace_token = _workspace_id.set(workspace_id)
    role_token = _workspace_role.set(role)
    return user_token, workspace_token, role_token


def reset_workspace_context(tokens) -> None:
    user_token, workspace_token, role_token = tokens
    _workspace_role.reset(role_token)
    _workspace_id.reset(workspace_token)
    _user_id.reset(user_token)


async def ensure_default_workspace(session: AsyncSession) -> Workspace:
    workspace = await session.get(Workspace, DEFAULT_WORKSPACE_ID)
    if workspace:
        return workspace
    workspace = Workspace(
        id=DEFAULT_WORKSPACE_ID,
        name=DEFAULT_WORKSPACE_NAME,
        slug="default",
        created_at=utc_now(),
    )
    session.add(workspace)
    await session.flush()
    return workspace


async def has_any_workspace(session: AsyncSession, user_id: str) -> bool:
    row = (
        await session.execute(
            select(WorkspaceMember.id)
            .where(WorkspaceMember.user_id == user_id)
            .limit(1)
        )
    ).first()
    return row is not None


async def ensure_workspace_member(
    session: AsyncSession,
    workspace_id: str,
    user_id: str,
    role: str,
) -> WorkspaceMember:
    result = await session.execute(
        select(WorkspaceMember).where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.user_id == user_id,
        )
    )
    member = result.scalar_one_or_none()
    if member:
        return member
    member = WorkspaceMember(
        id=f"member_{uuid.uuid4().hex[:24]}",
        workspace_id=workspace_id,
        user_id=user_id,
        role=role if role in ROLE_RANK else "viewer",
        created_at=utc_now(),
    )
    session.add(member)
    await session.flush()
    return member


async def seed_legacy_memberships(
    session: AsyncSession, users: list[dict]
) -> Workspace:
    """仅为尚未归属任何工作区的历史遗留账号补挂默认工作区，避免重启后跨租户提权。"""
    workspace = await ensure_default_workspace(session)
    for user in users:
        user_id = str(user.get("id") or "").strip()
        if not user_id:
            continue
        if await has_any_workspace(session, user_id):
            continue
        await ensure_workspace_member(
            session,
            workspace.id,
            user_id,
            str(user.get("role") or "viewer"),
        )
    await session.commit()
    return workspace


async def resolve_workspace_access(
    session: AsyncSession,
    user_id: str,
    requested_workspace_id: str | None = None,
) -> WorkspaceAccess | None:
    stmt = (
        select(Workspace, WorkspaceMember)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .where(WorkspaceMember.user_id == user_id)
    )
    if requested_workspace_id:
        stmt = stmt.where(Workspace.id == requested_workspace_id)
    stmt = stmt.order_by(Workspace.created_at.asc(), Workspace.id.asc()).limit(1)
    row = (await session.execute(stmt)).first()
    if not row:
        return None
    workspace, member = row
    return WorkspaceAccess(workspace=workspace, member=member)


async def list_workspace_access(
    session: AsyncSession, user_id: str
) -> list[WorkspaceAccess]:
    result = await session.execute(
        select(Workspace, WorkspaceMember)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .where(WorkspaceMember.user_id == user_id)
        .order_by(Workspace.created_at.asc(), Workspace.id.asc())
    )
    return [
        WorkspaceAccess(workspace=workspace, member=member)
        for workspace, member in result.all()
    ]


async def create_workspace(
    session: AsyncSession,
    *,
    name: str,
    owner_user_id: str,
    owner_role: str = "admin",
) -> WorkspaceAccess:
    clean_name = name.strip()[:120] or "未命名工作区"
    slug_base = re.sub(r"[^a-z0-9]+", "-", clean_name.lower()).strip("-")
    if not slug_base or not re.search(r"[a-z]", slug_base):
        slug_base = "workspace"
    workspace = Workspace(
        name=clean_name,
        slug=f"{slug_base[:90]}-{uuid.uuid4().hex[:8]}",
        created_at=utc_now(),
    )
    session.add(workspace)
    await session.flush()
    member = await ensure_workspace_member(
        session,
        workspace.id,
        owner_user_id,
        owner_role,
    )
    await session.commit()
    return WorkspaceAccess(workspace=workspace, member=member)
