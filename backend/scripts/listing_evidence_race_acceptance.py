"""Exercise the listing ledger while PostgreSQL media evidence changes concurrently."""

from __future__ import annotations

import asyncio
import copy
import json
import sys
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException, Request
from sqlalchemy import select

from app.commerce import listing_preparation, listing_routes
from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import DryRunPublisher
from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.models import SkuArtifact, SkuProject
from app.routes import review_sku_media
from app.services.media_review import MediaReviewDecision
from app.workbench.service import add_folder_media, remove_folder_media
from app.workbench.workspaces import DEFAULT_WORKSPACE_ID, reset_workspace_context, set_workspace_context


class RecordingPublisher(DryRunPublisher):
    def __init__(self) -> None:
        self.calls = 0

    async def publish(self, payload: dict, *, idempotency_key: str):
        self.calls += 1
        return await super().publish(payload, idempotency_key=idempotency_key)


async def expect_conflict(operation, code: str) -> None:
    try:
        await operation
    except HTTPException as exc:
        assert (exc.status_code, exc.detail) == (409, code), (exc.status_code, exc.detail)
    else:
        raise AssertionError(f"Expected HTTP 409: {code}")


async def change_after_reads(reference: str, operations: list, mutate) -> None:
    """Pause after the real object reads and release the requests after the mutation commits."""
    read_original = listing_preparation.load_binary_ref
    all_read = asyncio.Event()
    resume = asyncio.Event()
    pending = len(operations)

    async def pause_after_read(ref, **kwargs):
        nonlocal pending
        loaded = await read_original(ref, **kwargs)
        if ref == reference:
            assert loaded and loaded[0]
            pending -= 1
            if pending == 0:
                all_read.set()
            await asyncio.wait_for(resume.wait(), timeout=15)
        return loaded

    with patch.object(listing_preparation, "load_binary_ref", pause_after_read):
        async with asyncio.TaskGroup() as group:
            for operation in operations:
                group.create_task(expect_conflict(operation, "listing_preparation_changed"))
            await asyncio.wait_for(all_read.wait(), timeout=15)
            await mutate()
            resume.set()


async def main(receipt: dict) -> None:
    if get_settings().app_env != "development" or listing_routes._publisher_mode() != "simulated":
        raise SystemExit("Run this drill only in the isolated development Compose project.")
    workspace = DEFAULT_WORKSPACE_ID
    async with AsyncSessionLocal() as session:
        fixture = await PgStore(session).get(workspace, receipt["renewed_release_id"])
        assert fixture and fixture.status == "SIMULATED" and fixture.store_ref == "acceptance-ozon"
        assert receipt["sku"].startswith("E2E-") and fixture.frozen["sku"] == receipt["sku"]
        pack = fixture.preparation["input"]
        sku = await session.get(SkuProject, pack["candidate"]["sku_id"])
        asset = await session.get(SkuArtifact, pack["artifact_ids"][0])
        assert sku and asset and asset.sku_id == sku.id and asset.workspace_id == workspace
        assert asset.media_review["id"] == receipt["renewed_review_id"]
        sku_id, asset_id, output_ref, source_ref = sku.id, asset.id, asset.url, sku.source_images[0]
        owner, reviewer = fixture.created_by, fixture.approved_by
        assert reviewer and owner != reviewer

    def request(actor: str):
        return SimpleNamespace(state=SimpleNamespace(workspace_id=workspace, workbench_user={"id": actor}))

    async def freeze(label: str):
        draft, evidence = copy.deepcopy(fixture.frozen), copy.deepcopy(pack)
        draft["offer_id"] = evidence["offer_id"] = f'{receipt["sku"]}-{label}'
        async with AsyncSessionLocal() as session:
            return await listing_routes.freeze(listing_routes.FreezeBody(
                platform="ozon", store_ref=fixture.store_ref, market="RU", draft=draft,
                preparation=evidence, idempotency_key=f'{receipt["sku"]}-freeze-{label}',
            ), request(owner), session)

    async def approve(release):
        async with AsyncSessionLocal() as session:
            return await listing_routes.approve(release["id"], listing_routes.ApproveBody(
                expected_sha=release["preview_sha256"], reviewed_preparation=True,
                idempotency_key=f'approve-{release["id"]}',
            ), request(reviewer), session)

    async def submit(release):
        async with AsyncSessionLocal() as session:
            return await listing_routes.submit(release["id"], listing_routes.SubmitBody(
                expected_sha=release["preview_sha256"], payload=release["frozen"],
                idempotency_key=f'submit-{release["id"]}',
            ), request(owner), session)

    async def change_review(decision):
        review_path = f"/api/skus/{sku_id}/media-review/artifact/{asset_id}"
        tokens = set_workspace_context(reviewer, workspace, "reviewer")
        try:
            async with AsyncSessionLocal() as session:
                current = await session.get(SkuArtifact, asset_id)
                review = current.media_review
                result = await review_sku_media(
                    Request({"type": "http", "method": "POST", "path": review_path, "headers": []}),
                    sku_id, "artifact", asset_id, MediaReviewDecision(
                        decision=decision, source_sha256=review["source_sha256"], output_sha256=review["output_sha256"],
                        previous_review_id=review["id"], note="隔离并发验收",
                    ), session,
                )
                assert result["review"]["status"] == decision
        finally:
            reset_workspace_context(tokens)

    async def replace_source():
        tokens = set_workspace_context(owner, workspace, "admin")
        try:
            async with AsyncSessionLocal() as session:
                await add_folder_media(session, sku_id, {"folderType": "source", "url": output_ref})
                changed = await remove_folder_media(session, sku_id, {"folderType": "source", "url": source_ref})
                assert changed["source_images"][0] == output_ref
        finally:
            reset_workspace_context(tokens)

    publisher = RecordingPublisher()
    with patch.object(listing_routes, "configured_publisher", return_value=publisher):
        editing = await freeze("editing")
        async with AsyncSessionLocal.begin() as writer:
            await writer.scalar(select(SkuArtifact.id).where(SkuArtifact.id == asset_id).with_for_update())
            await asyncio.wait_for(expect_conflict(approve(editing), "listing_preparation_busy"), timeout=10)

        pending = await freeze("pending")
        approved = await approve(await freeze("approved"))
        await change_after_reads(output_ref, [approve(pending), submit(approved)], lambda: change_review("REJECTED"))

        await change_review("APPROVED")
        source_case = await approve(await freeze("source"))
        await change_after_reads(output_ref, [submit(source_case)], replace_source)

    async with AsyncSessionLocal() as session:
        states = {}
        for original in (editing, pending, approved, source_case):
            row = await PgStore(session).get(workspace, original["id"])
            assert row and row.attempts == 0 and row.status == original["status"]
            states[row.offer_id] = {"status": row.status, "attempts": row.attempts}
    assert publisher.calls == 0
    print(json.dumps({
        "sku": receipt["sku"], "writer_holding_artifact_lock": 409,
        "review_committed_between_read_and_approval": 409,
        "review_committed_between_read_and_submission": 409,
        "source_committed_between_read_and_submission": 409,
        "publisher_calls": publisher.calls, "ledger": states,
    }, indent=2))


if __name__ == "__main__":
    async def run() -> None:
        try:
            await main(json.load(sys.stdin))
        finally:
            await engine.dispose()

    asyncio.run(run())
