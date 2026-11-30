"""Persistent AI patch audit history."""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AIPatchEvent, SkuProject, utc_now
from app.workbench.service import WorkbenchError
from app.workbench.workspaces import current_workspace_id


def _stamp(value: Any) -> str:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value or "")


def ai_patch_event_to_dict(event: AIPatchEvent) -> dict:
    return {
        "id": event.id,
        "sku_id": event.sku_id,
        "node_id": event.node_id,
        "patch_id": event.patch_id,
        "action": event.action,
        "source_type": event.source_type,
        "before": dict(event.before_json or {}),
        "after": dict(event.after_json or {}),
        "actor_id": event.actor_id,
        "created_at": _stamp(event.created_at),
    }


async def _require_sku(
    session: AsyncSession,
    sku_id: str,
) -> SkuProject:
    sku = (
        await session.execute(
            select(SkuProject).where(
                SkuProject.id == sku_id,
                SkuProject.workspace_id == current_workspace_id(),
            )
        )
    ).scalar_one_or_none()
    if not sku:
        raise WorkbenchError(404, "SKU 不存在")
    return sku


async def record_ai_patch_event(
    session: AsyncSession,
    sku_id: str,
    body: dict,
    actor: dict | None,
) -> dict:
    sku = await _require_sku(session, sku_id)
    node_id = str(body.get("node_id") or "").strip()
    patch_id = str(body.get("patch_id") or "").strip()
    action = str(body.get("action") or "").strip().upper()
    source_type = str(body.get("source_type") or "node").strip()[:30]
    before = body.get("before")
    after = body.get("after")
    if not node_id or len(node_id) > 120:
        raise WorkbenchError(400, "补丁事件缺少有效的节点 ID")
    if not patch_id or len(patch_id) > 128:
        raise WorkbenchError(400, "补丁事件缺少有效的补丁 ID")
    if action not in {"APPLIED", "REVERTED"}:
        raise WorkbenchError(400, "补丁动作必须是 APPLIED 或 REVERTED")
    if not isinstance(before, dict) or not isinstance(after, dict):
        raise WorkbenchError(400, "补丁事件必须提供结构化 before/after")

    predicate = (
        AIPatchEvent.workspace_id == current_workspace_id(),
        AIPatchEvent.sku_id == sku.id,
        AIPatchEvent.node_id == node_id,
        AIPatchEvent.patch_id == patch_id,
        AIPatchEvent.action == action,
    )
    existing = (
        await session.execute(select(AIPatchEvent).where(*predicate))
    ).scalar_one_or_none()
    if existing:
        return {**ai_patch_event_to_dict(existing), "reused": True}

    event = AIPatchEvent(
        workspace_id=sku.workspace_id,
        sku_id=sku.id,
        node_id=node_id,
        patch_id=patch_id,
        action=action,
        source_type=source_type or "node",
        before_json=before,
        after_json=after,
        actor_id=(str(actor.get("id") or "") or None) if actor else None,
        created_at=utc_now(),
    )
    session.add(event)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        existing = (
            await session.execute(select(AIPatchEvent).where(*predicate))
        ).scalar_one_or_none()
        if not existing:
            raise
        return {**ai_patch_event_to_dict(existing), "reused": True}
    return {**ai_patch_event_to_dict(event), "reused": False}


async def list_ai_patch_events(
    session: AsyncSession,
    sku_id: str,
    *,
    node_id: str | None = None,
    limit: int = 100,
) -> list[dict]:
    await _require_sku(session, sku_id)
    stmt = select(AIPatchEvent).where(
        AIPatchEvent.workspace_id == current_workspace_id(),
        AIPatchEvent.sku_id == sku_id,
    )
    if node_id:
        stmt = stmt.where(AIPatchEvent.node_id == node_id)
    rows = (
        await session.execute(
            stmt.order_by(AIPatchEvent.created_at.desc()).limit(
                max(1, min(limit, 200))
            )
        )
    ).scalars()
    return [ai_patch_event_to_dict(row) for row in rows]
