"""Deployment-owned authorization for the read-only operations gateway."""

import json
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class CollectionScope:
    workspace_id: str
    platform: str
    store_ref: str

    def gateway_identity(self, kind: str) -> dict[str, str]:
        return {
            "workspace_id": self.workspace_id,
            "platform": self.platform,
            "store_ref": self.store_ref,
            "kind": kind,
        }


def parse_collection_scopes(value: str) -> tuple[CollectionScope, ...]:
    if not value.strip():
        return ()
    try:
        rows = json.loads(value)
    except ValueError as exc:
        raise ValueError("Invalid collection scope JSON") from exc
    if not isinstance(rows, list):
        raise ValueError("Collection scopes must be a JSON array")

    scopes = set()
    for row in rows:
        if not isinstance(row, dict) or row.keys() != {"workspace_id", "platform", "store_ref"}:
            raise ValueError("Incomplete collection scope")
        workspace_id, platform, store_ref = (row[key] for key in ("workspace_id", "platform", "store_ref"))
        if not all(isinstance(part, str) and part == part.strip() for part in (workspace_id, platform, store_ref)):
            raise ValueError("Invalid collection scope text")
        if (
            not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", workspace_id)
            or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", platform)
            or not 1 <= len(store_ref) <= 120 or not store_ref.isprintable() or "*" in store_ref
        ):
            raise ValueError("Invalid collection scope identity")
        scope = CollectionScope(workspace_id, platform, store_ref)
        if scope in scopes:
            raise ValueError("Duplicate collection scope")
        scopes.add(scope)
    return tuple(sorted(scopes, key=lambda scope: (scope.workspace_id, scope.platform, scope.store_ref)))
