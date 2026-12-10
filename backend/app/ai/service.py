"""Database side of the shared AI store (memory + skills)."""
from __future__ import annotations

from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import core
from app.models import AiMemory, AiSkill, utc_now

SKILL_FIELDS = ("slug", "name", "description", "when_to_use", "body", "tags", "enabled")


def skill_to_dict(skill: AiSkill) -> dict[str, Any]:
    return {
        "id": skill.id,
        "slug": skill.slug,
        "name": skill.name,
        "description": skill.description,
        "when_to_use": skill.when_to_use,
        "body": skill.body,
        "tags": list(skill.tags or []),
        "source": skill.source,
        "enabled": bool(skill.enabled),
        "updated_at": skill.updated_at.isoformat() if skill.updated_at else None,
    }


def memory_to_dict(memory: AiMemory) -> dict[str, Any]:
    return {
        "id": memory.id,
        "kind": memory.kind,
        "content": memory.content,
        "source": memory.source,
        "use_count": memory.use_count,
        "created_at": memory.created_at.isoformat() if memory.created_at else None,
    }


async def list_skills(session: AsyncSession, workspace_id: str) -> list[AiSkill]:
    return list(
        (
            await session.execute(
                select(AiSkill)
                .where(AiSkill.workspace_id == workspace_id)
                .order_by(AiSkill.updated_at.desc())
            )
        ).scalars()
    )


async def upsert_skill(
    session: AsyncSession,
    workspace_id: str,
    payload: dict[str, Any],
    *,
    actor_id: str | None = None,
) -> AiSkill:
    slug = str(payload.get("slug") or "").strip()[:80]
    if not slug:
        slug = core.content_hash(str(payload.get("name") or "skill"))[:12]
    existing = (
        await session.execute(
            select(AiSkill).where(AiSkill.workspace_id == workspace_id, AiSkill.slug == slug)
        )
    ).scalar_one_or_none()
    skill = existing or AiSkill(workspace_id=workspace_id, slug=slug, created_by=actor_id or "")
    for field in ("name", "description", "when_to_use", "body"):
        if field in payload and payload[field] is not None:
            value = str(payload[field])
            if field == "name":
                value = value.strip()[:120]
            setattr(skill, field, value)
    if "tags" in payload and payload["tags"] is not None:
        skill.tags = [str(tag) for tag in payload["tags"]]
    if "enabled" in payload and payload["enabled"] is not None:
        skill.enabled = bool(payload["enabled"])
    if "source" in payload and payload["source"]:
        skill.source = str(payload["source"])[:40]
    skill.updated_at = utc_now()
    session.add(skill)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        existing = (
            await session.execute(
                select(AiSkill).where(AiSkill.workspace_id == workspace_id, AiSkill.slug == slug)
            )
        ).scalar_one_or_none()
        if existing is None:
            raise
        for field in ("name", "description", "when_to_use", "body"):
            if field in payload and payload[field] is not None:
                value = str(payload[field])
                if field == "name":
                    value = value.strip()[:120]
                setattr(existing, field, value)
        if "tags" in payload and payload["tags"] is not None:
            existing.tags = [str(tag) for tag in payload["tags"]]
        if "enabled" in payload and payload["enabled"] is not None:
            existing.enabled = bool(payload["enabled"])
        existing.updated_at = utc_now()
        await session.commit()
        await session.refresh(existing)
        return existing
    await session.refresh(skill)
    return skill


async def delete_skill(session: AsyncSession, workspace_id: str, skill_id: str) -> bool:
    skill = (
        await session.execute(
            select(AiSkill).where(AiSkill.workspace_id == workspace_id, AiSkill.id == skill_id)
        )
    ).scalar_one_or_none()
    if skill is None:
        return False
    await session.delete(skill)
    await session.commit()
    return True


async def add_memory(
    session: AsyncSession,
    workspace_id: str,
    content: str,
    *,
    kind: str = "fact",
    source: str = "local",
    actor_id: str | None = None,
) -> tuple[AiMemory, bool]:
    """Insert or return the existing row with the same normalised content."""
    normalized = core.normalize_content(content)
    if not normalized:
        raise ValueError("memory_content_required")
    digest = core.content_hash(normalized)
    existing = (
        await session.execute(
            select(AiMemory).where(
                AiMemory.workspace_id == workspace_id, AiMemory.content_hash == digest
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing, False
    memory = AiMemory(
        workspace_id=workspace_id,
        kind=(kind or "fact")[:20],
        content=normalized,
        content_hash=digest,
        source=(source or "local")[:40],
        created_by=actor_id or "",
    )
    session.add(memory)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        existing = (
            await session.execute(
                select(AiMemory).where(
                    AiMemory.workspace_id == workspace_id, AiMemory.content_hash == digest
                )
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing, False
        raise
    await session.refresh(memory)
    return memory, True


async def list_memories(session: AsyncSession, workspace_id: str, limit: int = 100) -> list[AiMemory]:
    return list(
        (
            await session.execute(
                select(AiMemory)
                .where(AiMemory.workspace_id == workspace_id)
                .order_by(AiMemory.created_at.desc())
                .limit(limit)
            )
        ).scalars()
    )


async def delete_memory(session: AsyncSession, workspace_id: str, memory_id: str) -> bool:
    memory = (
        await session.execute(
            select(AiMemory).where(AiMemory.workspace_id == workspace_id, AiMemory.id == memory_id)
        )
    ).scalar_one_or_none()
    if memory is None:
        return False
    await session.delete(memory)
    await session.commit()
    return True


async def build_context(
    session: AsyncSession,
    workspace_id: str,
    query: str,
    *,
    skills_limit: int = 2,
    memories_limit: int = 5,
) -> dict[str, Any]:
    """Retrieval used by the chat hub: applicable skills + relevant memories."""
    skills = [skill_to_dict(skill) for skill in await list_skills(session, workspace_id)]
    memories = [memory_to_dict(memory) for memory in await list_memories(session, workspace_id, 500)]
    picked_skills = core.pick_skills(query, skills, skills_limit)
    picked_memories = core.pick_memories(query, memories, memories_limit)
    if picked_memories:
        ids = {item["id"] for item in picked_memories}
        now = utc_now()
        await session.execute(
            update(AiMemory)
            .where(AiMemory.workspace_id == workspace_id, AiMemory.id.in_(ids))
            .values(use_count=AiMemory.use_count + 1, last_used_at=now)
        )
        await session.commit()
        rows = list(
            (
                await session.execute(
                    select(AiMemory).where(
                        AiMemory.workspace_id == workspace_id, AiMemory.id.in_(ids)
                    )
                )
            ).scalars()
        )
        # Reflect the bumped counters in the response, not just in the database.
        refreshed = {row.id: memory_to_dict(row) for row in rows}
        picked_memories = [refreshed.get(item["id"], item) for item in picked_memories]
    return {"skills": picked_skills, "memories": picked_memories}
