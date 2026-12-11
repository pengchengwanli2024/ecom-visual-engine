"""Standalone FastAPI router for TapNow Workflow Group runs and Selection Gate releases."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db_session
from app.workbench.authz import role_allows
from app.workbench.service import WorkbenchError
from app.workbench.workflow_runs import (
    enqueue_background_workflow,
    select_workflow_gate,
    start_group_workflow_run,
)

router = APIRouter(tags=["workflow-gates"])


def _fail(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message, "detail": message}, status_code=status)


def _arq(request: Request) -> Any:
    return getattr(request.app.state, "arq_pool", None)


def _check_editor_role(request: Request) -> JSONResponse | None:
    role = getattr(request.state, "workspace_role", None)
    if role is not None and not role_allows(role, "editor"):
        return _fail(403, f"当前角色「{role}」无权执行工作流操作")
    return None


class GroupRunRequest(BaseModel):
    node_ids: list[str] | None = None
    mode: str | None = None
    idempotency_key: str | None = Field(default=None, max_length=128)
    background: bool = True


class GateSelectRequest(BaseModel):
    selected_node_ids: list[str] = Field(default_factory=list)
    selected_task_ids: list[str] = Field(default_factory=list)


@router.post("/api/skus/{sku_id}/workflow/groups/{group_id}/run")
async def run_workflow_group_route(
    sku_id: str,
    group_id: str,
    request: Request,
    body: GroupRunRequest = Body(default_factory=GroupRunRequest),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    denied = _check_editor_role(request)
    if denied is not None:
        return denied
    try:
        result = await start_group_workflow_run(
            session,
            sku_id,
            group_id,
            getattr(request.state, "workbench_user", None),
            node_ids=body.node_ids,
            mode=body.mode,
            idempotency_key=body.idempotency_key,
            background=body.background,
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    if result.get("execution_runner") == "worker" and result.get("status") == "RUNNING":
        await enqueue_background_workflow(_arq(request), result["id"])
    return JSONResponse(
        result,
        status_code=200 if result.get("idempotency_reused") else 201,
    )


@router.post("/api/workflow/runs/{run_id}/gates/{node_id}/select")
async def select_workflow_gate_route(
    run_id: str,
    node_id: str,
    request: Request,
    body: GateSelectRequest = Body(...),
    session: AsyncSession = Depends(get_db_session),
) -> JSONResponse:
    denied = _check_editor_role(request)
    if denied is not None:
        return denied
    try:
        result = await select_workflow_gate(
            session,
            run_id,
            node_id,
            getattr(request.state, "workbench_user", None),
            selected_node_ids=body.selected_node_ids,
            selected_task_ids=body.selected_task_ids,
            arq=_arq(request),
        )
    except WorkbenchError as exc:
        return _fail(exc.status, exc.message)
    return JSONResponse(result, status_code=200)
