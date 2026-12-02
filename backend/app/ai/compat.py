"""Compatibility views: the workbench settings UI speaks the old document shape.

The canonical rows live in `ai_skill` / `ai_memory`; these mappers keep the
existing frontend payloads unchanged so both UIs read one store.
"""
from __future__ import annotations

from typing import Any

BUILTIN_SOURCES = {"workbench-default", "hub-backfill"}


def skill_view(skill: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": skill["id"],
        "slug": skill["slug"],
        "name": skill["name"],
        "category": "visual",
        "version": "1.0.0",
        "description": skill.get("description") or "",
        "instructions": skill.get("body") or "",
        "trigger_keywords": list(skill.get("tags") or []),
        "enabled": bool(skill.get("enabled", True)),
        "isBuiltin": str(skill.get("source") or "") in BUILTIN_SOURCES,
        "usage_count": 0,
        "optimized_count": 0,
        "updated_at": skill.get("updated_at"),
    }


def skill_payload(body: dict[str, Any]) -> dict[str, Any]:
    return {
        "slug": body.get("slug"),
        "name": body.get("name") or "未命名技能",
        "description": body.get("description") or "",
        "body": body.get("instructions") or body.get("body") or "",
        "tags": body.get("trigger_keywords") or body.get("tags") or [],
        "enabled": bool(body.get("enabled", True)),
        "source": "workbench",
    }


def memory_view(memory: dict[str, Any]) -> dict[str, Any]:
    content = str(memory.get("content") or "")
    return {
        "id": memory["id"],
        "tier": "semantic",
        "scope": "global",
        "scope_label": "",
        # The shared store keeps one content string; the old UI wants a title row.
        "title": content[:60],
        "content": content,
        "confidence": 0.7,
        "source": memory.get("source") or "workbench",
        "pinned": False,
        "created_at": memory.get("created_at"),
        "updated_at": memory.get("created_at"),
    }


def memory_content(body: dict[str, Any]) -> str:
    return str(body.get("content") or body.get("title") or "").strip()
