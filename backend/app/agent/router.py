"""Authenticated MCP-shaped agent tool API.

- GET  /api/agent/tools        -> tool catalog (descriptors only, no handlers)
- GET  /api/agent/tools/{name} -> one descriptor, 404 agent_tool_not_found
- POST /api/agent/tools/{name} -> invoke one tool

The route enforces the per-tool `required_role` (the global middleware only knows
static paths) and writes exactly one AuditEvent per invocation. Audit failure is
logged and swallowed so it can never change the tool response.
"""
from __future__ import annotations

import inspect
import logging
import time
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from app.agent import mcp

from app.agent.tools import (
    AgentTool,
    get_tool,
    list_tool_definitions,
    validate_arguments,
)
from app.workbench.authz import role_allows
from app.workbench.workspaces import (
    current_user_id,
    current_workspace_id,
    current_workspace_role,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/agent", tags=["agent"])

AUDIT_ACTION = "POST"


async def _write_audit(record: dict[str, Any]) -> None:
    """Persist one audit row; may raise (callers go through _audit_safely)."""
    from app.database import AsyncSessionLocal
    from app.models import AuditEvent

    workspace_id = current_workspace_id()
    async with AsyncSessionLocal() as session:
        session.add(
            AuditEvent(
                workspace_id=workspace_id,
                actor_id=current_user_id(),
                actor_role=current_workspace_role() or "viewer",
                action=AUDIT_ACTION,
                # MCP calls audit through the same writer but carry slightly
                # different fields; default instead of KeyError-ing away the row.
                target=str(
                    record.get("target") or f"/api/agent/tools/{record.get('tool', 'unknown')}"
                )[:500],
                status_code=int(record.get("status_code", 200)),
                metadata_json={
                    "tool": record.get("tool"),
                    "ok": bool(record.get("ok")),
                    "duration_ms": int(record.get("duration_ms", 0)),
                    **({"error": record["error"]} if record.get("error") else {}),
                },
            )
        )
        await session.commit()


async def _audit_safely(record: dict[str, Any]) -> None:
    try:
        await _write_audit(record)
    except Exception:  # audit must never break the tool response
        logger.exception("agent tool audit write failed")


def _elapsed_ms(started: float) -> int:
    return int(round((time.perf_counter() - started) * 1000))


def _require_role(tool: AgentTool) -> None:
    role = current_workspace_role()
    if not role_allows(role, tool.required_role):
        raise HTTPException(status_code=403, detail="agent_tool_forbidden")


async def _invoke_handler(tool: AgentTool, payload: dict[str, Any]) -> Any:
    result = tool.handler(payload)
    if inspect.isawaitable(result):
        result = await result
    return result


async def invoke_tool(name: str, payload: Any) -> dict[str, Any]:
    """Run one tool end to end (404 / 403 / 400 / 500 mapping + one audit row)."""
    started = time.perf_counter()
    status_code = 500
    ok = False
    try:
        tool = get_tool(name)
        if tool is None:
            status_code = 404
            raise HTTPException(status_code=404, detail="agent_tool_not_found")
        _require_role(tool)
        problems = validate_arguments(tool.input_schema, payload)
        if problems:
            status_code = 400
            raise HTTPException(
                status_code=400,
                detail="invalid_arguments: " + "; ".join(problems),
            )
        result = await _invoke_handler(tool, payload)
        status_code = 200
        ok = True
        return {
            "ok": True,
            "tool": tool.name,
            "result": result,
            "duration_ms": _elapsed_ms(started),
        }
    except HTTPException as exc:
        status_code = exc.status_code
        raise
    except ValueError as exc:
        # Invalid business input is the caller's fault, not a server fault.
        status_code = 400
        raise HTTPException(status_code=400, detail=f"tool_error: {exc}") from exc
    except Exception as exc:
        # Never leak the traceback or the exception text to the caller.
        status_code = 500
        logger.exception("agent tool %s raised", name)
        raise HTTPException(status_code=500, detail="tool_internal_error") from exc
    finally:
        duration_ms = _elapsed_ms(started)
        await _audit_safely(
            {
                "tool": name,
                "target": f"/api/agent/tools/{name}",
                "status_code": status_code,
                "ok": ok,
                "duration_ms": duration_ms,
            }
        )


async def _read_payload(request: Request) -> dict[str, Any]:
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_arguments: body_must_be_json_object",
        ) from exc
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail="invalid_arguments: body_must_be_json_object",
        )
    return payload


@router.get("/tools")
async def list_agent_tools() -> dict[str, Any]:
    """Catalog of every registered tool; handlers are never exposed."""
    return {"tools": list_tool_definitions()}


@router.get("/tools/{name}")
async def get_agent_tool(name: str) -> dict[str, Any]:
    tool = get_tool(name)
    if tool is None:
        raise HTTPException(status_code=404, detail="agent_tool_not_found")
    return tool.definition()


@router.post("/tools/{name}")
async def call_agent_tool(name: str, request: Request) -> dict[str, Any]:
    """Invoke one tool with a JSON-object body of tool arguments."""
    payload = await _read_payload(request)
    try:
        return await invoke_tool(name, payload)
    finally:
        # `invoke_tool` already wrote a richer row (tool name, ok, duration) than
        # the generic request audit; tell the middleware not to duplicate it.
        request.state.audit_written = True


# --------------------------------------------------------------------------- MCP
# A real Model Context Protocol endpoint: an MCP client can point at
# `POST /api/mcp` and discover/call the same tools through JSON-RPC 2.0.
mcp_router = APIRouter(tags=["mcp"])


@mcp_router.post("/api/mcp")
async def mcp_endpoint(request: Request) -> Response:
    try:
        message = await request.json()
    except Exception:
        return JSONResponse(mcp.parse_error("body must be a JSON-RPC object"), status_code=400)

    body, status = await mcp.dispatch(
        message,
        role=current_workspace_role(),
        workspace_id=current_workspace_id(),
        audit=_audit_safely,
    )
    # Handshake and notification traffic is not a business action; tool calls are
    # audited by `_audit_safely` above. Either way the middleware must not add a
    # second generic row for the same request.
    request.state.audit_written = True
    if body is None:
        return Response(status_code=status)
    return JSONResponse(body, status_code=status)
