"""Exercise the listing release ledger against the configured PostgreSQL database."""
from __future__ import annotations

import asyncio
import uuid

from sqlalchemy import text

from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import (
    DryRunPublisher,
    ListingReleaseService,
    STATUS_APPROVED,
    STATUS_FROZEN,
    STATUS_SIMULATED,
)
from app.database import AsyncSessionLocal


async def main() -> None:
    workspace = f"acceptance-listing-{uuid.uuid4().hex}"
    release_id = ""
    try:
        async with AsyncSessionLocal() as session:
            service = ListingReleaseService(PgStore(session), DryRunPublisher())
            draft = {
                "sku": "ACCEPTANCE-SKU",
                "title": "Listing release acceptance",
                "price": 19.90,
                "currency": "EUR",
            }
            release = await service.freeze(
                workspace_id=workspace,
                actor_id="acceptance-editor",
                platform="ozon",
                store_ref="acceptance-store",
                market="RU",
                draft=draft,
                idempotency_key="acceptance-freeze",
                note="temporary acceptance record",
            )
            release_id = release.id
            assert release.status == STATUS_FROZEN
            assert (await service.refresh(workspace, release_id)).id == release.id

            approved = await service.approve(
                workspace,
                release_id,
                actor_id="acceptance-reviewer",
                expected_sha=release.preview_sha256,
                idempotency_key="acceptance-approve",
                note="approved for local simulation",
            )
            assert approved.status == STATUS_APPROVED
            simulated = await service.submit(
                workspace,
                release_id,
                actor_id="acceptance-operator",
                expected_sha=release.preview_sha256,
                payload=draft,
                idempotency_key="acceptance-submit",
            )
            assert simulated.status == STATUS_SIMULATED
            assert simulated.public()["marketplace_writes"] is False

            replay = await service.submit(
                workspace,
                release_id,
                actor_id="acceptance-operator",
                expected_sha=release.preview_sha256,
                payload=draft,
                idempotency_key="acceptance-submit",
            )
            assert replay.id == release.id and replay.attempts == 1
            print(
                "listing release acceptance passed:",
                {
                    "workspace": workspace,
                    "release_id": release.id,
                    "status": simulated.status,
                    "attempts": simulated.attempts,
                },
            )
    finally:
        if release_id:
            async with AsyncSessionLocal() as session:
                await session.execute(
                    text("DELETE FROM listing_release WHERE id = :id"),
                    {"id": release_id},
                )
                await session.commit()


if __name__ == "__main__":
    asyncio.run(main())
