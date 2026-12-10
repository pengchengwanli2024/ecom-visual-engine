"""Row mapping must only touch columns that actually exist on the models."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from app.intel.collect import _collection_row, _release_row, _sku_row, _task_row
from app.models import CollectionJob, ListingRelease, RenderTask, SkuProject

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


@pytest.mark.parametrize(("receipt", "status"), [
    ({"reconcile_after": (NOW + timedelta(seconds=1)).isoformat()}, "SUBMITTING"),
    ({"reconcile_after": NOW.isoformat()}, "UNKNOWN"),
    ({}, "UNKNOWN"),
    (None, "UNKNOWN"),
])
def test_release_waits_for_the_current_response_window(receipt, status):
    row = ListingRelease(status="SUBMITTING", operation_kind="ozon_fbs", result_json=json.dumps(receipt))
    assert _release_row(row, now=NOW)["status"] == status
    assert _release_row(row, now=NOW)["operation_kind"] == "ozon_fbs"


def test_task_row_uses_existing_columns_only():
    # RenderTask has no created_at; the mapping must not require one.
    task = RenderTask(
        id="t1", sku_id="sku1", node_id="n1", task_type="main",
        workflow_key="wf_h3_t2i", prompt_payload={}, status="PENDING",
        updated_at=NOW,
    )
    row = _task_row(task)
    assert row["id"] == "t1"
    assert row["created_at"] == NOW  # falls back to updated_at
    assert row["status"] == "PENDING"


def test_task_row_prefers_started_at_over_updated_at():
    task = RenderTask(
        id="t1", sku_id="sku1", node_id="n1", task_type="main",
        workflow_key="wf_h3_t2i", prompt_payload={}, status="RENDERING",
        started_at=NOW, updated_at=NOW,
    )
    assert _task_row(task)["created_at"] == NOW


def test_sku_release_and_collection_rows_are_plain_dicts():
    sku = SkuProject(id="s1", workspace_id="w", sku_code="C1", product_name="P",
                     source_images=["a.png"], created_at=NOW)
    sku_row = _sku_row(sku)
    assert sku_row["source_images"] == ["a.png"]
    assert sku_row["product_name"] == "P"

    release = ListingRelease(
        id="r1", workspace_id="w", platform="ozon", store_ref="s", market="RU",
        status="FROZEN", frozen_json="{}", preview_sha256="0" * 64, freeze_key="k",
        created_by="u", attempts=0, created_at=NOW, updated_at=NOW,
    )
    release_row = _release_row(release)
    assert release_row["status"] == "FROZEN"
    assert release_row["attempts"] == 0
    assert "approval_expires_at" in release_row

    job = CollectionJob(
        id="c1", workspace_id="w", platform="ozon", store_ref="s", kind="sales",
        status="RUNNING", idempotency_key="i", operation_sha256="1" * 64,
        requested_by="u", created_at=NOW, updated_at=NOW,
    )
    collection_row = _collection_row(job)
    assert collection_row["kind"] == "sales"
    assert collection_row["lease_expires_at"] is None
