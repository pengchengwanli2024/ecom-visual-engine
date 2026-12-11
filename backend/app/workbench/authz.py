"""Role policy shared by the API middleware and tests."""

from __future__ import annotations

from typing import Literal

Role = Literal["admin", "editor", "reviewer", "viewer"]

ROLE_RANK: dict[str, int] = {
    "viewer": 1,
    "reviewer": 2,
    "editor": 3,
    "admin": 4,
}

PUBLIC_WRITE_PATHS = {
    "/api/auth/login",
    "/api/auth/claim-admin",
    "/api/auth/logout",
}

VIEWER_WRITE_PATHS = {
    "/api/translate",
    "/api/copilot/chat",
    "/api/auth/change-password",
    "/api/commerce/unit-economics",
    "/api/commerce/restock-plan",
    "/api/commerce/restock-plan/from-snapshots",
    # MCP 工具面由 mcp.py / tools.py 按单个工具的 required_role 二次鉴权，
    # 放行 viewer 后只读工具与 initialize/tools/list 不再误被中间件升级为 editor。
    "/api/mcp",
    # 预检与 Ozon 类目/属性查询均为只读操作，允许 viewer/reviewer 调用。
    "/api/commerce/listing/preflight",
    "/api/commerce/listing/preparation",
    "/api/commerce/listing/ozon/lookup",
    "/api/commerce/listing/ozon/attributes",
    "/api/commerce/listing/ozon/attribute-values",
    "/api/commerce/ozon-prices/quote",
    "/api/commerce/ozon-fbs/quote",
    # phone-lab 吸收的企业级只读测算/合规预检/装箱/比价/底价检查接口（无写库、无外部提交）
    "/api/commerce/enterprise/markets/evaluate",
    "/api/commerce/enterprise/compliance/gate",
    "/api/commerce/enterprise/packing/plan",
    "/api/commerce/enterprise/quotes/compare",
    "/api/commerce/enterprise/ozon/price-guard",
}

VIEWER_WRITE_PREFIXES = (
    "/api/collab/presence",
    # Agent tools carry their own required_role; the path-level gate must not
    # upgrade every tool to "editor" before the tool can decide.
    "/api/agent/tools",
)

ADMIN_WRITE_PREFIXES = (
    "/api/workspaces",
    "/api/workflow/http-writes/",
    "/api/engine",
    "/api/brands",
    "/api/templates",
    "/api/locales",
    "/api/users",
    "/api/skills",
    "/api/memories",
    "/api/ai/skills",
    "/api/ai/memories",
    "/api/agent/config",
    "/api/evolution",
    "/api/connectors",
    "/api/oauth",
    "/api/node-modules",
    "/api/maintenance",
    "/api/intel/autonomous/policy",
)

REVIEWER_WRITE_PREFIXES = (
    "/api/collab/comments",
)
REVIEWER_WRITE_SUFFIXES = (
    "/approve",
    "/reject",
    "/resolve",
    "/ozon-readback",
    "/price-readback",
    "/shipment-readback",
    "/handover-readback",
)


def required_write_role(method: str, path: str) -> Role | None:
    """Return the minimum role for a mutating API request."""
    if method.upper() not in {"POST", "PUT", "PATCH", "DELETE"}:
        return None
    if path in PUBLIC_WRITE_PATHS:
        return None
    if path in VIEWER_WRITE_PATHS or path.startswith(VIEWER_WRITE_PREFIXES):
        return "viewer"
    if path.startswith("/api/commerce/ozon-fbs/") and path.endswith("/label-readback"):
        return "reviewer"
    if path.startswith(("/api/commerce/listing/", "/api/commerce/ozon-prices/", "/api/commerce/ozon-fbs/")) and path.endswith(
        REVIEWER_WRITE_SUFFIXES
    ):
        return "reviewer"
    if path.startswith("/api/skus/") and "/media-review/" in path:
        return "reviewer"
    if path.startswith("/api/intel/autonomous/decisions/") and path.endswith(("/approve", "/reject")):
        return "reviewer"
    if path.startswith(ADMIN_WRITE_PREFIXES):
        return "admin"
    if path.startswith(REVIEWER_WRITE_PREFIXES):
        return "reviewer"
    return "editor"


def role_allows(role: str | None, required: Role | None) -> bool:
    if required is None:
        return True
    if not role:
        return False
    return ROLE_RANK.get(role, 0) >= ROLE_RANK[required]
