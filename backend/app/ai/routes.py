"""Shared AI endpoints: workbench CRUD plus the hub bridge.

Two audiences, one store:
- `/api/ai/*`        — cookie session, used by the workbench UI;
- `/api/ai/bridge/*` — `X-Bridge-Token`, used by the chat hub (no user session).
The bridge fails closed: without a configured token every bridge call is 503.
"""
from __future__ import annotations

import hmac
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import core, service
from app.config import get_settings, usable_secret
from app.database import get_db_session
from app.models import AiSkill, Workspace, utc_now
from app.workbench.workspaces import (
    DEFAULT_WORKSPACE_ID,
    WORKSPACE_HEADER,
    current_user_id,
    current_workspace_id,
)

router = APIRouter(prefix="/api/ai", tags=["ai"])
bridge_router = APIRouter(prefix="/api/ai/bridge", tags=["ai-bridge"])


class SkillBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str | None = Field(default=None, max_length=80)
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    when_to_use: str = ""
    body: str = ""
    tags: list[str] = []
    enabled: bool = True
    source: str = "workbench"


class SkillPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    when_to_use: str | None = None
    body: str | None = None
    tags: list[str] | None = None
    enabled: bool | None = None


class MemoryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: str = "fact"
    content: str
    source: str = "workbench"


class BridgeMemoryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str
    kind: str = "fact"
    source: str = "hub"


def require_bridge_token(request: Request) -> None:
    expected = (get_settings().ai_bridge_token or "").strip()
    if not usable_secret(expected):
        raise HTTPException(status_code=503, detail="ai_bridge_not_configured")
    provided = (request.headers.get("x-bridge-token") or "").strip()
    if not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="ai_bridge_unauthorized")


async def _resolve_bridge_workspace_id(request: Request, session: AsyncSession) -> str:
    """尊重 bridge 请求头的 X-Workspace-Id，防止多工作区记忆/技能串写入 workspace_default。"""
    requested = (request.headers.get(WORKSPACE_HEADER) or "").strip()
    if not requested:
        return current_workspace_id(DEFAULT_WORKSPACE_ID)
    if requested == DEFAULT_WORKSPACE_ID:
        return DEFAULT_WORKSPACE_ID
    exists = await session.scalar(select(Workspace.id).where(Workspace.id == requested).limit(1))
    if not exists:
        raise HTTPException(status_code=404, detail="workspace_not_found")
    return requested


# ------------------------------------------------------------------ workbench
@router.get("/skills")
async def list_skills(session: AsyncSession = Depends(get_db_session)) -> dict[str, Any]:
    rows = await service.list_skills(session, current_workspace_id())
    return {"items": [service.skill_to_dict(row) for row in rows]}


@router.post("/skills")
async def save_skill(
    body: SkillBody,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    skill = await service.upsert_skill(
        session,
        current_workspace_id(),
        body.model_dump(exclude_none=True),
        actor_id=current_user_id(),
    )
    return service.skill_to_dict(skill)


@router.patch("/skills/{skill_id}")
async def patch_skill(
    skill_id: str,
    body: SkillPatch,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    skill = (
        await session.execute(
            select(AiSkill).where(
                AiSkill.workspace_id == current_workspace_id(), AiSkill.id == skill_id
            )
        )
    ).scalar_one_or_none()
    if skill is None:
        raise HTTPException(status_code=404, detail="ai_skill_not_found")
    for field, value in body.model_dump(exclude_none=True).items():
        setattr(skill, field, value)
    skill.updated_at = utc_now()
    await session.commit()
    await session.refresh(skill)
    return service.skill_to_dict(skill)


@router.delete("/skills/{skill_id}")
async def delete_skill(skill_id: str, session: AsyncSession = Depends(get_db_session)) -> dict[str, Any]:
    if not await service.delete_skill(session, current_workspace_id(), skill_id):
        raise HTTPException(status_code=404, detail="ai_skill_not_found")
    return {"deleted": True, "id": skill_id}


@router.get("/memories")
async def list_memories(
    query: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=200),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    fetch_limit = 500 if query.strip() else limit
    rows = await service.list_memories(session, current_workspace_id(), fetch_limit)
    items = [service.memory_to_dict(row) for row in rows]
    if query.strip():
        items = core.pick_memories(query, items, limit)
    return {"items": items}


@router.post("/memories")
async def add_memory(
    body: MemoryBody,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    try:
        memory, created = await service.add_memory(
            session,
            current_workspace_id(),
            body.content,
            kind=body.kind,
            source=body.source,
            actor_id=current_user_id(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"created": created, "memory": service.memory_to_dict(memory)}


@router.delete("/memories/{memory_id}")
async def delete_memory(memory_id: str, session: AsyncSession = Depends(get_db_session)) -> dict[str, Any]:
    if not await service.delete_memory(session, current_workspace_id(), memory_id):
        raise HTTPException(status_code=404, detail="ai_memory_not_found")
    return {"deleted": True, "id": memory_id}


# --------------------------------------------------------------------- bridge
@bridge_router.get("/context")
async def bridge_context(
    request: Request,
    query: str = Query(min_length=1, max_length=2000),
    skills: int = Query(default=2, ge=0, le=5),
    memories: int = Query(default=5, ge=0, le=20),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """What the hub injects into a turn: applicable skills + relevant memories."""
    require_bridge_token(request)
    workspace_id = await _resolve_bridge_workspace_id(request, session)
    return await service.build_context(
        session,
        workspace_id,
        query,
        skills_limit=skills,
        memories_limit=memories,
    )


@bridge_router.post("/memory")
async def bridge_memory(
    request: Request,
    body: BridgeMemoryBody,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    require_bridge_token(request)
    workspace_id = await _resolve_bridge_workspace_id(request, session)
    try:
        memory, created = await service.add_memory(
            session,
            workspace_id,
            body.content,
            kind=body.kind,
            source=body.source,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"created": created, "memory": service.memory_to_dict(memory)}


class BridgeSkillBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    when_to_use: str = ""
    body: str = ""
    tags: list[str] = []
    enabled: bool = True


@bridge_router.post("/skills")
async def bridge_upsert_skill(
    request: Request,
    body: BridgeSkillBody,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """Push one skill from the hub's markdown files into the shared store."""
    require_bridge_token(request)
    workspace_id = await _resolve_bridge_workspace_id(request, session)
    payload = body.model_dump()
    payload["source"] = "hub"
    skill = await service.upsert_skill(session, workspace_id, payload)
    return service.skill_to_dict(skill)


@bridge_router.delete("/memory/{memory_id}")
async def bridge_delete_memory(
    request: Request,
    memory_id: str,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    """Let the hub delete the shared row too (its own table may be the mirror)."""
    require_bridge_token(request)
    workspace_id = await _resolve_bridge_workspace_id(request, session)
    if not await service.delete_memory(session, workspace_id, memory_id):
        raise HTTPException(status_code=404, detail="ai_memory_not_found")
    return {"deleted": True, "id": memory_id}


@bridge_router.get("/skills")
async def bridge_skills(
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    require_bridge_token(request)
    workspace_id = await _resolve_bridge_workspace_id(request, session)
    rows = await service.list_skills(session, workspace_id)
    return {"items": [service.skill_to_dict(row) for row in rows if row.enabled]}
