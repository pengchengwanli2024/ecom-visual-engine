"""MCP-shaped agent tool registry.

Every v1 tool wraps an existing pure capability instead of re-implementing
business logic:

- commerce.unit_economics -> app.commerce.operations.unit_economics
- commerce.restock_plan   -> app.commerce.operations.restock_plan
- commerce.input_schema   -> app.commerce.operations.input_schema
- listing.preflight       -> app.commerce.ozon_publisher.ozon_preflight_errors
- intel.brief             -> app.intel.collect.build_brief_for_workspace (lazy)
- system.health           -> local placeholder, never touches the database

Design constraints:
- v1 tools are read-only; no marketplace writes, no DB writes.
- missing inputs stay HOLD (delegated to the commerce pure functions);
- handler exceptions are mapped by the router, never by the tool itself;
- every registered tool must declare a known minimum role.
"""
from __future__ import annotations

import inspect
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Callable

from app.commerce import operations as ops
from app.commerce.ozon_publisher import ozon_preflight_errors

Handler = Callable[[dict[str, Any]], Any]

VALID_ROLES = frozenset({"viewer", "reviewer", "editor", "admin"})
_TOOL_NAME = re.compile(r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$")


@dataclass(frozen=True)
class AgentTool:
    """One invocable tool; `handler` stays server-side and is never serialized."""

    name: str
    title: str
    description: str
    input_schema: dict[str, Any]
    required_role: str
    readonly: bool
    handler: Handler

    def __post_init__(self) -> None:
        if not _TOOL_NAME.match(self.name):
            raise ValueError(f"invalid_tool_name:{self.name}")
        if self.required_role not in VALID_ROLES:
            # Fail closed at registration time: no tool may bypass the role policy.
            raise ValueError(f"invalid_tool_role:{self.required_role}")
        if not isinstance(self.readonly, bool):
            raise ValueError(f"invalid_tool_readonly:{self.name}")
        if not isinstance(self.input_schema, dict) or self.input_schema.get("type") != "object":
            raise ValueError(f"invalid_tool_schema:{self.name}")

    def definition(self) -> dict[str, Any]:
        """Public, JSON-serializable descriptor; excludes the handler."""
        return {
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "input_schema": self.input_schema,
            "required_role": self.required_role,
            "readonly": self.readonly,
        }


def _listing_preflight(payload: dict[str, Any]) -> dict[str, Any]:
    """Mirror the /api/commerce/listing/preflight contract without any network."""
    platform = str(payload.get("platform") or "ozon")
    draft = payload.get("draft")
    if not isinstance(draft, dict):
        draft = {}
    if platform != "ozon":
        return {
            "ok": False,
            "platform": platform,
            "errors": ["listing_publisher_platform_unsupported"],
        }
    errors = ozon_preflight_errors(draft)
    return {"ok": not errors, "platform": platform, "errors": errors}


def _commerce_input_schema(payload: dict[str, Any]) -> dict[str, Any]:
    schemas = {
        "unit_economics": ops.input_schema(ops.UNIT_FIELDS),
        "restock_plan": ops.input_schema(ops.STOCK_FIELDS),
    }
    domain = payload.get("domain")
    if domain:
        return {"domain": domain, "schema": schemas[str(domain)]}
    return {"schemas": schemas}


async def _intel_brief(payload: dict[str, Any]) -> dict[str, Any]:
    """Operations brief for the caller's workspace (read-only, workspace-scoped)."""
    try:
        from app.database import AsyncSessionLocal
        from app.intel.collect import build_brief
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "intel_module_not_available"}

    from app.workbench.workspaces import current_workspace_id

    window_hours = int(payload.get("window_hours") or 24)
    async with AsyncSessionLocal() as session:
        brief = await build_brief(
            session,
            workspace_id=current_workspace_id(),
            window_hours=window_hours,
        )
    return {
        "status": "ok",
        "workspace_id": brief.get("workspace_id"),
        "window_hours": brief.get("window_hours"),
        "throughput": brief.get("throughput"),
        "quality": brief.get("quality"),
        "queue": brief.get("queue"),
        "release": brief.get("release"),
        "collection": brief.get("collection"),
        "suggestions": brief.get("suggestions") or [],
    }


async def _intel_effect(payload: dict[str, Any]) -> dict[str, Any]:
    """Recovery rate of past advice; read-only and workspace-scoped."""
    try:
        from app.database import AsyncSessionLocal
        from app.intel.collect import effect_report
    except (ImportError, AttributeError):
        return {"status": "not_ready", "reason": "intel_module_not_available"}

    from app.workbench.workspaces import current_workspace_id

    days = int(payload.get("days") or 7)
    async with AsyncSessionLocal() as session:
        return await effect_report(
            session,
            workspace_id=current_workspace_id(),
            days=days,
        )


def _app_version() -> str:
    try:
        from importlib.metadata import version

        return version("ecom-visual-backend")
    except Exception:
        return "0.1.0"


def _system_health(payload: dict[str, Any]) -> dict[str, Any]:
    """Local health placeholder: no DB, Redis or network probe is performed."""
    return {
        "status": "ok",
        "version": _app_version(),
        "time": datetime.now(timezone.utc).isoformat(),
        "database": "not_checked",
        "tool_count": len(TOOLS),
    }


_V1_TOOLS: tuple[AgentTool, ...] = (
    AgentTool(
        name="commerce.unit_economics",
        title="单位经济测算",
        description=(
            "按调用方提供的售价与成本项计算贡献毛利草稿。缺参数返回 HOLD + missing，"
            "不填默认值，也不写平台。"
        ),
        input_schema=ops.input_schema(ops.UNIT_FIELDS),
        required_role="viewer",
        readonly=True,
        handler=ops.unit_economics,
    ),
    AgentTool(
        name="commerce.restock_plan",
        title="补货测算",
        description=(
            "基于观察窗口的库存覆盖与补货量草稿。零销量返回 no_demand_observed，"
            "不创建采购单。"
        ),
        input_schema=ops.input_schema(ops.STOCK_FIELDS),
        required_role="viewer",
        readonly=True,
        handler=ops.restock_plan,
    ),
    AgentTool(
        name="commerce.input_schema",
        title="运营计算输入 schema",
        description="暴露单位经济/补货测算的 JSON Schema，供 agent 或表单生成器构造参数。",
        input_schema={
            "type": "object",
            "properties": {
                "domain": {
                    "type": "string",
                    "enum": ["unit_economics", "restock_plan"],
                    "description": "只取一个域的 schema；省略则返回全部。",
                }
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_commerce_input_schema,
    ),
    AgentTool(
        name="listing.preflight",
        title="上架预检",
        description=(
            "按目标平台必填项逐条预检上架草稿，不联网、不需要凭据；返回全部问题码，"
            "ok=false 表示未通过。"
        ),
        input_schema={
            "type": "object",
            "properties": {
                "platform": {
                    "type": "string",
                    "enum": ["ozon"],
                    "description": "目标平台，目前只支持 ozon。",
                },
                "draft": {
                    "type": "object",
                    "additionalProperties": True,
                    "description": "待预检的上架草稿（offer_id/title/price/...）。",
                },
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_listing_preflight,
    ),
    AgentTool(
        name="intel.brief",
        title="运营简报",
        description=(
            "工作区运营简报：产能/质量/队列/上架/采集数字与建议列表。只读，"
            "不执行任何建议；未装配 intel 时返回 not_ready 而不是抛异常。"
        ),
        input_schema={
            "type": "object",
            "properties": {
                "window_hours": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 168,
                    "description": "统计窗口（小时），默认 24。",
                }
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_intel_brief,
    ),
    AgentTool(
        name="intel.effect",
        title="建议效果",
        description=(
            "过去 N 天每次执行建议后的回收率（按规则聚合）：多少被重试的任务重新达标。"
            "只读，用来判断哪条建议值得继续信。"
        ),
        input_schema={
            "type": "object",
            "properties": {
                "days": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 90,
                    "description": "回看窗口（天），默认 7。",
                }
            },
            "additionalProperties": False,
        },
        required_role="viewer",
        readonly=True,
        handler=_intel_effect,
    ),
    AgentTool(
        name="system.health",
        title="工具面健康",
        description="本工具面的版本、时间与数据库占位状态；不做真实探活，不写库。",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
        required_role="viewer",
        readonly=True,
        handler=_system_health,
    ),
)

TOOLS: dict[str, AgentTool] = {tool.name: tool for tool in _V1_TOOLS}


def get_tool(name: str) -> AgentTool | None:
    return TOOLS.get(name)


def list_tool_definitions() -> list[dict[str, Any]]:
    return [tool.definition() for tool in TOOLS.values()]


def _is_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        return False
    if isinstance(value, Decimal):
        return value.is_finite()
    if isinstance(value, float):
        return value == value and value not in (float("inf"), float("-inf"))
    return True


def _is_integer(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    if isinstance(value, Decimal):
        return value.is_finite() and value == value.to_integral_value()
    if isinstance(value, float):
        return value.is_integer()
    return False


def _matches_type(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "integer":
        return _is_integer(value)
    if expected == "number":
        return _is_number(value)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "null":
        return value is None
    return True


def _validate_value(
    value: Any,
    schema: dict[str, Any],
    path: str,
    errors: list[str],
) -> None:
    expected = schema.get("type")
    if isinstance(expected, str) and not _matches_type(value, expected):
        errors.append(f"{path}: expected_{expected}")
        return

    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: value_not_allowed")
        return

    if isinstance(value, str):
        pattern = schema.get("pattern")
        if isinstance(pattern, str) and not re.fullmatch(pattern, value):
            errors.append(f"{path}: pattern_mismatch")
            return
        minimum_length = schema.get("minLength")
        if isinstance(minimum_length, int) and len(value) < minimum_length:
            errors.append(f"{path}: too_short")
        maximum_length = schema.get("maxLength")
        if isinstance(maximum_length, int) and len(value) > maximum_length:
            errors.append(f"{path}: too_long")

    if expected in {"number", "integer"}:
        minimum = schema.get("minimum")
        if minimum is not None and value < minimum:
            errors.append(f"{path}: below_minimum")
        maximum = schema.get("maximum")
        if maximum is not None and value > maximum:
            errors.append(f"{path}: above_maximum")

    if expected == "object":
        properties = schema.get("properties")
        if not isinstance(properties, dict):
            properties = {}
        for key in schema.get("required") or []:
            if key not in value:
                errors.append(f"{path}.{key}: required")
        for key, property_schema in properties.items():
            if key in value and isinstance(property_schema, dict):
                _validate_value(value[key], property_schema, f"{path}.{key}", errors)
        if schema.get("additionalProperties") is False:
            for key in sorted(value):
                if key not in properties:
                    errors.append(f"{path}.{key}: unexpected_property")

    if expected == "array":
        items = schema.get("items")
        if isinstance(items, dict):
            for index, item in enumerate(value):
                _validate_value(item, items, f"{path}[{index}]", errors)


def validate_arguments(schema: dict[str, Any], payload: Any) -> list[str]:
    """Minimal JSON-Schema gate (v1 schemas only); returns human-readable problems."""
    errors: list[str] = []
    if not isinstance(payload, dict):
        return ["$: expected_object"]
    _validate_value(payload, schema, "$", errors)
    return errors
