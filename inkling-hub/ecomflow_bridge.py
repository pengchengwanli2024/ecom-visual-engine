"""Bridge the hub's memory to the EcomFlow shared store.

One backend for both apps: EcomFlow owns `ai_memory` / `ai_skill`, the hub is a
chat front-end that reads and writes the same rows. Configured by three env vars
(see `inkling-hub.service`); when they are absent, or EcomFlow is unreachable,
every call falls back to the hub's own SQLite so chat keeps working.

The hub's `app.py` is owned by another workstream, so this module is wired in by
`hub_main.py` (a wrapper that imports `app` and patches its module globals)
instead of editing that file.
"""
from __future__ import annotations

import os
from typing import Any, Optional

BASE = os.environ.get("ECOMFLOW_BASE_URL", "").rstrip("/")
TOKEN = os.environ.get("ECOMFLOW_BRIDGE_TOKEN", "").strip()
WORKSPACE = os.environ.get("ECOMFLOW_WORKSPACE_ID", "workspace_default").strip() or "workspace_default"
TIMEOUT = float(os.environ.get("ECOMFLOW_BRIDGE_TIMEOUT", "6"))


def enabled() -> bool:
    return bool(BASE and TOKEN)


def _headers() -> dict[str, str]:
    return {"X-Bridge-Token": TOKEN, "X-Workspace-Id": WORKSPACE}


async def _get_context(query: str, skills: int, memories: int) -> dict[str, Any]:
    import httpx

    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        response = await client.get(
            f"{BASE}/api/ai/bridge/context",
            params={"query": query, "skills": skills, "memories": memories},
            headers=_headers(),
        )
        response.raise_for_status()
        return response.json()


async def _post_memory(content: str, kind: str, source: str) -> Optional[str]:
    import httpx

    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        response = await client.post(
            f"{BASE}/api/ai/bridge/memory",
            json={"content": content, "kind": kind, "source": source},
            headers=_headers(),
        )
    if response.status_code != 200:
        return None
    payload = response.json()
    memory = payload.get("memory") or {}
    return memory.get("id")


async def _delete_memory(memory_id: str) -> bool:
    import httpx

    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        response = await client.delete(
            f"{BASE}/api/ai/bridge/memory/{memory_id}",
            headers=_headers(),
        )
    return response.status_code == 200


def install(target: dict[str, Any]) -> dict[str, Any]:
    """Patch the hub module's globals in place; returns a status dict for logs."""
    original_retrieve = target.get("retrieve_context")
    original_insert = target.get("insert_memory")
    original_delete = target.get("delete_memory")
    if original_retrieve is None or original_insert is None:
        return {"installed": False, "reason": "hub functions not found"}
    if not enabled():
        return {"installed": False, "reason": "bridge not configured"}

    async def retrieve_context_with_bridge(user_id: str, query: str):
        local_memories, chunks = await original_retrieve(user_id, query)
        try:
            payload = await _get_context(query, skills=2, memories=5)
        except Exception:
            return local_memories, chunks
        remote_memories = [
            {"content": item.get("content", ""), "kind": item.get("kind", "fact")}
            for item in (payload.get("memories") or [])
        ]
        return (remote_memories or local_memories), chunks

    async def insert_memory_with_bridge(user_id: str, kind: str, content: str, source: str):
        # Dual write on purpose: the shared store is canonical for retrieval, but the
        # hub's "记忆" panel still lists its own table, so a local mirror keeps the two
        # views from disagreeing during the migration.
        local_id = None
        try:
            local_id = await original_insert(user_id, kind, content, source)
        except Exception:
            local_id = None
        try:
            memory_id = await _post_memory(content, kind or "fact", f"hub:{source}"[:40])
        except Exception:
            memory_id = None
        return memory_id or local_id

    target["retrieve_context"] = retrieve_context_with_bridge
    target["insert_memory"] = insert_memory_with_bridge
    if callable(original_delete):
        async def delete_memory_with_bridge(user_id: str, memory_id: str):
            res = original_delete(user_id, memory_id)
            if hasattr(res, "__await__"):
                res = await res
            try:
                await _delete_memory(memory_id)
            except Exception:
                pass
            return res

        target["delete_memory"] = delete_memory_with_bridge
    return {"installed": True, "base": BASE, "workspace": WORKSPACE}
