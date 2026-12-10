"""Seed operation histories for the isolated browser acceptance suite."""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from uuid import uuid4

from app.commerce.listing_release import LISTING_OPERATION, OZON_FBS_OPERATION, OZON_PRICE_OPERATION, digest
from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.models import ListingRelease, utc_now
from app.workbench.workspaces import DEFAULT_WORKSPACE_ID


def frozen_operation(kind: str, *, target: bool) -> tuple[dict, dict | None]:
    if kind == OZON_PRICE_OPERATION:
        offer = "INBOX-PRICE" if target else "history-price"
        return {
            "offer_id": offer, "request": {"prices": [{"price": "299.00", "currency_code": "RUB"}]},
        }, {"product_id": "9007199254740993", "before": {"price": "280.00"}}
    if kind == OZON_FBS_OPERATION:
        posting = "90090101-0001-2" if target else "90090101-0001-1"
        return {"request": {"posting_number": posting, "packages": []}}, {"packages": [], "before": {"products": []}}
    offer = "INBOX-LISTING" if target else "history-listing"
    return {"offer_id": offer, "title": "上架待回读商品" if target else "历史申请"}, None


async def seed() -> dict:
    settings = get_settings()
    if settings.app_env != "development" or settings.listing_write_workspace_id or settings.listing_ozon_api_key:
        raise SystemExit("Use an isolated development stack without a Seller connection.")
    now = utc_now()
    types = (LISTING_OPERATION, OZON_PRICE_OPERATION, OZON_FBS_OPERATION)

    def row(kind: str, *, target: bool = False, workspace: str = DEFAULT_WORKSPACE_ID, waiting: bool = False):
        frozen, preparation = frozen_operation(kind, target=target)
        receipt = {"reconcile_after": (now + timedelta(minutes=15)).isoformat()} if waiting else {}
        return ListingRelease(
            id=str(uuid4()), workspace_id=workspace, platform="ozon", store_ref="inbox-acceptance-store", market="RU",
            operation_kind=kind, status="SUBMITTING" if waiting else "UNKNOWN" if target else "CONFIRMED",
            frozen_json=json.dumps(frozen), preparation_json=json.dumps(preparation) if preparation is not None else None,
            result_json=json.dumps(receipt), preview_sha256=digest(frozen), created_by="intel-inbox-fixture",
            freeze_key=str(uuid4()), attempts=1, created_at=now - timedelta(days=2) if target else now,
        )

    targets = [row(kind, target=True) for kind in types]
    foreign = row(OZON_PRICE_OPERATION, target=True, workspace="other-inbox-fixture")
    waiting = row(OZON_FBS_OPERATION, waiting=True)
    async with AsyncSessionLocal.begin() as session:
        session.add_all([*targets, foreign, waiting, *(row(kind) for kind in types for _ in range(51))])
    return {"targets": {item.operation_kind: item.id for item in targets}, "foreign_id": foreign.id,
            "waiting_id": waiting.id, "history_per_kind": 51}


async def main() -> None:
    try:
        print(json.dumps(await seed(), indent=2))
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
