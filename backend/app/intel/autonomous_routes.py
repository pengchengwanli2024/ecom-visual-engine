"""Standalone FastAPI router for AI Autonomous Operations (/api/intel/autonomous/*)."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db_session
from app.intel import autonomous
from app.workbench.workspaces import current_user_id, current_workspace_id, current_workspace_role

router = APIRouter(prefix="/api/intel/autonomous", tags=["intel-autonomous"])


class PolicyUpdateBody(BaseModel):
    model_config = ConfigDict(extra="allow")

    mode: str | None = None
    enabled_platforms: list[str] | None = None
    proactive_routines: dict[str, Any] | None = None
    guardrails: dict[str, Any] | None = None


class SweepBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platforms: list[str] | None = None
    idempotency_key: str | None = Field(default=None, max_length=160)


class ApproveDecisionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str = Field(default="", max_length=500)


class RejectDecisionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(default="", max_length=500)


@router.get("/state")
async def get_autonomous_state() -> dict[str, Any]:
    return await autonomous.get_state(current_workspace_id())


@router.put("/policy")
async def put_autonomous_policy(body: PolicyUpdateBody) -> dict[str, Any]:
    try:
        return await autonomous.update_policy(
            current_workspace_id(),
            body.model_dump(exclude_none=True),
            actor_id=current_user_id(),
        )
    except autonomous.AutonomousOpsError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.code) from exc


@router.post("/sweep")
async def post_autonomous_sweep(
    request: Request,
    body: SweepBody | None = None,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    arq = getattr(request.app.state, "arq_pool", None)
    try:
        return await autonomous.run_autonomous_sweep(
            session,
            workspace_id=current_workspace_id(),
            actor_id=current_user_id() or "system",
            actor_role=current_workspace_role() or "editor",
            platforms=body.platforms if body else None,
            idempotency_key=body.idempotency_key if body else None,
            arq=arq,
        )
    except autonomous.AutonomousOpsError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.code) from exc


@router.post("/decisions/{decision_id}/approve")
async def post_approve_decision(
    decision_id: str,
    body: ApproveDecisionBody | None = None,
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, Any]:
    try:
        return await autonomous.approve_decision(
            session,
            workspace_id=current_workspace_id(),
            decision_id=decision_id,
            reviewer_id=current_user_id(),
            note=body.note if body else "",
        )
    except autonomous.AutonomousOpsError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.code) from exc


@router.post("/decisions/{decision_id}/reject")
async def post_reject_decision(
    decision_id: str,
    body: RejectDecisionBody | None = None,
) -> dict[str, Any]:
    try:
        return await autonomous.reject_decision(
            workspace_id=current_workspace_id(),
            decision_id=decision_id,
            reviewer_id=current_user_id(),
            reason=body.reason if body else "",
        )
    except autonomous.AutonomousOpsError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.code) from exc
