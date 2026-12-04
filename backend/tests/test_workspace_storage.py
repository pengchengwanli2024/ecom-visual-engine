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


def test_retention_classifier_protects_active_and_resumed_parent_runs() -> None:
    from datetime import datetime, timedelta, timezone
    from types import SimpleNamespace

    from app.services.asset_lifecycle import (
        classify_retention_candidates,
        normalize_retention_targets,
    )

    now = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)
    cutoff = now - timedelta(days=30)

    runs = [
        SimpleNamespace(
            id="run-expired-completed",
            status="COMPLETED",
            started_at=now - timedelta(days=45),
            finished_at=now - timedelta(days=45),
            resumed_from_run_id=None,
        ),
        SimpleNamespace(
            id="run-expired-parent-of-active",
            status="FAILED",
            started_at=now - timedelta(days=40),
            finished_at=now - timedelta(days=40),
            resumed_from_run_id=None,
        ),
        SimpleNamespace(
            id="run-active-child",
            status="RUNNING",
            started_at=now - timedelta(minutes=10),
            finished_at=None,
            resumed_from_run_id="run-expired-parent-of-active",
        ),
        SimpleNamespace(
            id="run-recent-failed",
            status="FAILED",
            started_at=now - timedelta(days=5),
            finished_at=now - timedelta(days=5),
            resumed_from_run_id=None,
        ),
    ]
    jobs = [
        SimpleNamespace(
            id="job-expired",
            status="SUCCEEDED",
            created_at=now - timedelta(days=60),
            updated_at=now - timedelta(days=60),
        ),
        SimpleNamespace(
            id="job-running",
            status="RUNNING",
            created_at=now - timedelta(days=60),
            updated_at=now - timedelta(days=60),
        ),
    ]

    result = classify_retention_candidates(
        workflow_runs=runs,
        collection_jobs=jobs,
        cutoff=cutoff,
    )
    assert result["prunable_workflow_run_ids"] == ["run-expired-completed"]
    assert result["prunable_collection_job_ids"] == ["job-expired"]
    assert result["active_workflow_runs"] == 1
    assert result["active_collection_jobs"] == 1
    assert result["total_workflow_runs"] == 4
    assert result["total_collection_jobs"] == 2

    assert normalize_retention_targets(None) == ["workflow_runs", "collection_jobs"]
    assert normalize_retention_targets(["collection_jobs", "collection_jobs"]) == [
        "collection_jobs"
    ]
    for protected in ("audit_events", "ai_patch_events", "commerce_snapshots"):
        try:
            normalize_retention_targets([protected])
        except ValueError as exc:
            assert "禁止清理" in str(exc)
        else:
            raise AssertionError(f"Expected ValueError for {protected}")


def test_retention_routes_enforce_admin_and_confirm_guard(monkeypatch) -> None:
    import asyncio
    import json
    from types import SimpleNamespace

    from app.workbench import routes
    from app.workbench.workspaces import reset_workspace_context, set_workspace_context

    viewer_req = SimpleNamespace(state=SimpleNamespace(workspace_role="viewer"))
    admin_req = SimpleNamespace(state=SimpleNamespace(workspace_role="admin"))

    denied = asyncio.run(
        routes.preview_retention_route(viewer_req, older_than_days=30, session=None)
    )
    assert denied.status_code == 403

    denied_orphans = asyncio.run(
        routes.preview_orphan_assets(
            viewer_req, older_than_hours=24, prefix="", session=None
        )
    )
    assert denied_orphans.status_code == 403

    async def fake_preview(session, *, workspace_id: str, older_than_days: int):
        return {
            "workspace_id": workspace_id,
            "older_than_days": older_than_days,
            "prunable": {"workflow_runs": 3, "collection_jobs": 2, "total": 5},
            "protected": {"audit_events": 12, "ai_patch_events": 4},
        }

    monkeypatch.setattr(routes, "preview_data_retention", fake_preview)
    tokens = set_workspace_context("admin_1", "workspace_alpha", "admin")
    try:
        allowed = asyncio.run(
            routes.preview_retention_route(admin_req, older_than_days=45, session=None)
        )
        assert allowed.status_code == 200
        payload = json.loads(allowed.body.decode("utf-8"))
        assert payload["workspace_id"] == "workspace_alpha"
        assert payload["older_than_days"] == 45
        assert payload["prunable"]["total"] == 5

        missing_confirm = asyncio.run(
            routes.cleanup_retention_route({"olderThanDays": 30}, session=None)
        )
        assert missing_confirm.status_code == 400

        audit_rejected = asyncio.run(
            routes.cleanup_retention_route(
                {"confirm": True, "olderThanDays": 30, "targets": ["audit_events"]},
                session=None,
            )
        )
        assert audit_rejected.status_code == 400
        assert "禁止清理" in json.loads(audit_rejected.body.decode("utf-8"))["error"]
    finally:
        reset_workspace_context(tokens)
