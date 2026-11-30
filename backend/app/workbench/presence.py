from datetime import datetime, timezone

from app.workbench.workspaces import current_workspace_id

ONLINE: dict[str, dict] = {}


def touch(client_id: str, user: dict | None, active_view: str, sku_id: str | None) -> None:
    actor = user or {}
    ONLINE[client_id] = {
        "client_id": client_id,
        "user_id": actor.get("id") or "guest",
        "name": actor.get("name") or "访客",
        "role": actor.get("role") or "viewer",
        "avatar_color": actor.get("avatar_color") or "#E5A93C",
        "active_view": active_view or "matrix",
        "sku_id": sku_id,
        "workspace_id": current_workspace_id(),
        "last_seen_at": datetime.now(timezone.utc).isoformat(),
    }


def drop(client_id: str) -> None:
    ONLINE.pop(client_id, None)


def snapshot(workspace_id: str | None = None) -> list[dict]:
    target = workspace_id or current_workspace_id()
    return [
        item for item in ONLINE.values() if item.get("workspace_id") == target
    ]
