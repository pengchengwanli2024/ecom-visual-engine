"""Minimal MCP (Model Context Protocol) server over JSON-RPC 2.0.

An MCP client only needs four things from us: `initialize`, `tools/list`,
`tools/call` and `ping` (plus the `notifications/initialized` notification).
This module implements exactly that subset on top of the existing tool registry,
so the platform stops advertising an MCP connector that only answers a handshake.

Transport: one JSON-RPC message per POST, JSON responses (no SSE stream). That is
the "streamable HTTP" shape without server pushes: the client sends a request and
gets a single JSON body back.
"""
from __future__ import annotations

import json
from typing import Any, Awaitable, Callable

import inspect
import time

from app.agent.tools import TOOLS, AgentTool, get_tool, validate_arguments
from app.workbench.authz import role_allows

SERVER_NAME = "ecomflow-studio"
SUPPORTED_PROTOCOL_VERSIONS = ("2024-11-05", "2025-03-26", "2025-06-18")
LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[-1]

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603

AuditFn = Callable[[dict[str, Any]], Awaitable[None]]


def _server_version() -> str:
    try:
        from importlib.metadata import version

        return version("ecom-visual-backend")
    except Exception:
        return "0.1.0"


def _error(rpc_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": code, "message": message}}


def _result(rpc_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rpc_id, "result": result}


def parse_error(message: str = "parse error") -> dict[str, Any]:
    return _error(None, PARSE_ERROR, message)


def tool_descriptor(tool: AgentTool) -> dict[str, Any]:
    """MCP uses `inputSchema` (camelCase) and read-only hints for annotations."""
    return {
        "name": tool.name,
        "title": tool.title,
        "description": tool.description,
        "inputSchema": tool.input_schema,
        "annotations": {"readOnlyHint": bool(tool.readonly)},
    }


def initialize_result(params: dict[str, Any] | None) -> dict[str, Any]:
    requested = str((params or {}).get("protocolVersion") or "")
    version = requested if requested in SUPPORTED_PROTOCOL_VERSIONS else LATEST_PROTOCOL_VERSION
    return {
        "protocolVersion": version,
        "capabilities": {"tools": {"listChanged": False}},
        "serverInfo": {"name": SERVER_NAME, "version": _server_version()},
        "instructions": (
            "EcomFlow Studio 工具面：只读的运营简报、自主巡检预演、经营测算、创意模型契约/预编排"
            "与 5 平台（Amazon/TikTok/Ozon/美客多/独立站）上架预检。"
            "不会向任何平台写入，也不会修改任务状态。"
        ),
    }


def _text_content(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, str):
        text = payload
    else:
        text = json.dumps(payload, ensure_ascii=False, default=str)
    return [{"type": "text", "text": text}]


async def _run_tool(
    tool: AgentTool,
    arguments: dict[str, Any],
    *,
    role: str | None,
    audit: AuditFn,
) -> dict[str, Any]:
    """Execute one tool and always answer with a `tools/call` result shape."""
    started = time.perf_counter()
    target = f"/api/mcp:{tool.name}"

    def _record(ok: bool, status_code: int, error: str | None = None) -> dict[str, Any]:
        record: dict[str, Any] = {
            "tool": tool.name,
            "target": target,
            "ok": ok,
            "status_code": status_code,
            "duration_ms": int((time.perf_counter() - started) * 1000),
        }
        if error:
            record["error"] = error
        return record

    if not role_allows(role, tool.required_role):
        # Refusals are audited too: "who tried to call what" matters for a tool plane.
        await audit(_record(False, 403, "forbidden"))
        return {
            "content": _text_content(f"forbidden: 需要 {tool.required_role} 角色"),
            "isError": True,
        }
    problems = validate_arguments(tool.input_schema, arguments)
    if problems:
        await audit(_record(False, 400, "invalid_arguments"))
        return {
            "content": _text_content("invalid_arguments: " + "; ".join(problems)),
            "isError": True,
        }
    try:
        result = tool.handler(arguments)
        if inspect.isawaitable(result):
            result = await result
    except ValueError as exc:
        # Business input errors are the caller's fault and stay tool-level.
        await audit(_record(False, 400, str(exc)))
        return {"content": _text_content(f"tool_error: {exc}"), "isError": True}
    except Exception:
        await audit(_record(False, 500, "internal"))
        return {"content": _text_content("tool_internal_error"), "isError": True}
    await audit(_record(True, 200))
    return {"content": _text_content(result), "isError": False}


async def dispatch(
    message: Any,
    *,
    role: str | None,
    workspace_id: str | None,
    audit: AuditFn,
) -> tuple[dict[str, Any] | None, int]:
    """Handle one JSON-RPC message.

    Returns `(body, http_status)`; `body is None` means "accepted, no content"
    (notifications), which the HTTP layer turns into a 202.
    """
    if not isinstance(message, dict):
        return _error(None, INVALID_REQUEST, "request must be a single JSON-RPC object"), 400
    if message.get("jsonrpc") != "2.0":
        return _error(message.get("id"), INVALID_REQUEST, "jsonrpc must be '2.0'"), 400
    method = message.get("method")
    if not isinstance(method, str) or not method:
        return _error(message.get("id"), INVALID_REQUEST, "method is required"), 400

    rpc_id = message.get("id")
    raw_params = message.get("params")
    if raw_params is None:
        params: dict[str, Any] = {}
    elif isinstance(raw_params, dict):
        params = raw_params
    else:
        return _error(rpc_id, INVALID_PARAMS, "params must be an object"), 400

    # Notifications (no id) are acknowledged without a body.
    if method.startswith("notifications/"):
        return None, 202

    if method == "initialize":
        return _result(rpc_id, initialize_result(params)), 200
    if method == "ping":
        return _result(rpc_id, {}), 200
    if method == "tools/list":
        return _result(rpc_id, {"tools": [tool_descriptor(t) for t in _tools()]}), 200
    if method == "tools/call":
        name = params.get("name")
        if not isinstance(name, str) or not name:
            return _error(rpc_id, INVALID_PARAMS, "tools/call requires a tool name"), 200
        tool = get_tool(name)
        if tool is None:
            return _error(rpc_id, INVALID_PARAMS, f"unknown tool: {name}"), 200
        raw_arguments = params.get("arguments")
        if raw_arguments is None:
            arguments: dict[str, Any] = {}
        elif isinstance(raw_arguments, dict):
            arguments = raw_arguments
        else:
            return _error(rpc_id, INVALID_PARAMS, "arguments must be an object"), 200
        payload = await _run_tool(tool, arguments, role=role, audit=audit)
        return _result(rpc_id, payload), 200
    return _error(rpc_id, METHOD_NOT_FOUND, f"unknown method: {method}"), 200


def _tools() -> list[AgentTool]:
    return list(TOOLS.values())
