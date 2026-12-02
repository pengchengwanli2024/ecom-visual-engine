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
    "/api/auth/change-password",
    "/api/commerce/unit-economics",
    "/api/commerce/restock-plan",
}

VIEWER_WRITE_PREFIXES = (
    "/api/collab/presence",
    # Agent tools carry their own required_role; the path-level gate must not
    # upgrade every tool to "editor" before the tool can decide.
    "/api/agent/tools",
)

ADMIN_WRITE_PREFIXES = (
    "/api/workspaces",
    "/api/engine",
    "/api/brands",
    "/api/templates",
    "/api/locales",
    "/api/users",
    "/api/skills",
    "/api/memories",
    "/api/evolution",
    "/api/connectors",
    "/api/oauth",
    "/api/node-modules",
    "/api/maintenance",
)

REVIEWER_WRITE_PREFIXES = (
    "/api/collab/comments",
)
REVIEWER_WRITE_SUFFIXES = (
    "/approve",
    "/reject",
    "/resolve",
)


def required_write_role(method: str, path: str) -> Role | None:
    """Return the minimum role for a mutating API request."""
    if method.upper() not in {"POST", "PUT", "PATCH", "DELETE"}:
        return None
    if path in PUBLIC_WRITE_PATHS:
        return None
    if path in VIEWER_WRITE_PATHS or path.startswith(VIEWER_WRITE_PREFIXES):
        return "viewer"
    if path.startswith("/api/commerce/listing/") and path.endswith(
        REVIEWER_WRITE_SUFFIXES
    ):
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
