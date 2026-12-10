from datetime import datetime, timedelta, timezone

from app.workbench.workspaces import current_workspace_id

ONLINE: dict[tuple[str, str], dict] = {}
_TTL = timedelta(minutes=5)
_MAX_ENTRIES = 2000


def _prune() -> None:
    cutoff = datetime.now(timezone.utc) - _TTL
    stale = []
    for key, item in ONLINE.items():
        try:
            seen = datetime.fromisoformat(str(item.get("last_seen_at") or ""))
            if seen.tzinfo is None:
                seen = seen.replace(tzinfo=timezone.utc)
            if seen < cutoff:
                stale.append(key)
        except ValueError:
            stale.append(key)
    for key in stale:
        ONLINE.pop(key, None)
    while len(ONLINE) >= _MAX_ENTRIES:
        oldest = next(iter(ONLINE))
        ONLINE.pop(oldest, None)


def touch(client_id: str, user: dict | None, active_view: str, sku_id: str | None) -> None:
    _prune()
    actor = user or {}
    workspace_id = current_workspace_id()
    ONLINE[(workspace_id, client_id)] = {
        "client_id": client_id,
        "user_id": actor.get("id") or "guest",
        "name": actor.get("name") or "访客",
        "role": actor.get("role") or "viewer",
        "avatar_color": actor.get("avatar_color") or "#E5A93C",
        "active_view": active_view or "matrix",
        "sku_id": sku_id,
        "workspace_id": workspace_id,
        "last_seen_at": datetime.now(timezone.utc).isoformat(),
    }


def drop(client_id: str, workspace_id: str | None = None) -> None:
    if workspace_id is not None:
        ONLINE.pop((workspace_id, client_id), None)
        return
    for key in [k for k in ONLINE if k[1] == client_id]:
        ONLINE.pop(key, None)


def snapshot(workspace_id: str | None = None) -> list[dict]:
    _prune()
    target = workspace_id or current_workspace_id()
    return [
        item for (ws_id, _), item in ONLINE.items() if ws_id == target
    ]
