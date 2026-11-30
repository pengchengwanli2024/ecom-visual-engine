import copy

from app.workbench import extras
from app.workbench.workspaces import (
    DEFAULT_WORKSPACE_ID,
    reset_workspace_context,
    set_workspace_context,
)


def test_workspace_documents_are_isolated_while_users_remain_global(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(extras, "DATA_PATH", tmp_path / "workbench.json")
    storage = {"value": extras._legacy_storage_unlocked()}
    monkeypatch.setattr(
        extras, "_read_storage_unlocked", lambda: copy.deepcopy(storage["value"])
    )
    monkeypatch.setattr(
        extras,
        "_write_storage_unlocked",
        lambda value: storage.update(value=copy.deepcopy(value)),
    )

    tokens = set_workspace_context("user_owner", DEFAULT_WORKSPACE_ID, "admin")
    try:
        default_document = extras.load()
        default_document["sku_meta"]["sku-default"] = {"notes": "default only"}
        default_document["comments"].append({"id": "comment-default"})
        default_document["users"].append(
            {
                "id": "user_shared",
                "email": "shared@example.com",
                "name": "Shared",
                "role": "editor",
                "status": "active",
            }
        )
        extras.save(default_document)
    finally:
        reset_workspace_context(tokens)

    tokens = set_workspace_context("user_owner", "workspace_secondary", "admin")
    try:
        secondary_document = extras.load()
        assert secondary_document["sku_meta"] == {}
        assert secondary_document["comments"] == []
        assert any(
            user["id"] == "user_shared" for user in secondary_document["users"]
        )
        secondary_document["sku_meta"]["sku-secondary"] = {"notes": "secondary"}
        secondary_document["activityLog"].append({"id": "activity-secondary"})
        extras.save(secondary_document)
    finally:
        reset_workspace_context(tokens)

    tokens = set_workspace_context("user_owner", DEFAULT_WORKSPACE_ID, "admin")
    try:
        default_document = extras.load()
        assert "sku-default" in default_document["sku_meta"]
        assert "sku-secondary" not in default_document["sku_meta"]
        assert default_document["comments"][0]["id"] == "comment-default"
        assert default_document["activityLog"] == []
    finally:
        reset_workspace_context(tokens)
