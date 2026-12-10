import asyncio
from dataclasses import replace
from datetime import timedelta

import pytest
import httpx

from app.commerce.listing_release import (
    DryRunPublisher,
    ListingReleaseService,
    MemoryStore,
    PublishResult,
    ReleaseError,
    STATUS_APPROVED,
    STATUS_CONFIRMED,
    STATUS_FROZEN,
    STATUS_REJECTED,
    STATUS_SIMULATED,
    STATUS_SUBMITTING,
    STATUS_UNKNOWN,
    digest,
    utc_now,
)
from app.commerce.ozon_publisher import OzonSellerPublisher

DRAFT = {"sku": "SKU-1", "title": "Wool scarf", "price": 19.9}
WORKSPACE = "workspace-1"
CREATOR = "editor-1"
APPROVER = "reviewer-1"
OPERATOR = "editor-2"


def make(publisher=None):
    return ListingReleaseService(MemoryStore(), publisher or DryRunPublisher())


async def frozen(svc):
    return await svc.freeze(
        workspace_id=WORKSPACE,
        actor_id=CREATOR,
        platform="amazon",
        store_ref="store-1",
        market="DE",
        draft=DRAFT,
        idempotency_key="freeze-1",
    )


def test_freeze_approve_simulate_happy_path():
    svc = make()

    async def flow():
        release = await frozen(svc)
        assert release.status == STATUS_FROZEN
        assert release.preview_sha256 == digest(DRAFT)
        approved = await svc.approve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            expected_sha=release.preview_sha256,
            idempotency_key="approve-1",
        )
        assert approved.status == STATUS_APPROVED
        done = await svc.submit(
            WORKSPACE,
            release.id,
            actor_id=OPERATOR,
            expected_sha=release.preview_sha256,
            payload=DRAFT,
            idempotency_key="submit-1",
        )
        assert done.status == STATUS_SIMULATED
        assert done.public()["marketplace_writes"] is False

    asyncio.run(flow())


def test_self_approval_is_rejected():
    svc = make()

    async def flow():
        release = await frozen(svc)
        with pytest.raises(ReleaseError, match="self_approval"):
            await svc.approve(
                WORKSPACE,
                release.id,
                actor_id=CREATOR,
                expected_sha=release.preview_sha256,
                idempotency_key="self",
            )

    asyncio.run(flow())


def test_workspace_scope_hides_release():
    svc = make()

    async def flow():
        release = await frozen(svc)
        with pytest.raises(ReleaseError, match="not_found"):
            await svc.refresh("workspace-2", release.id)

    asyncio.run(flow())


def test_submit_payload_mismatch_rejected():
    svc = make()

    async def flow():
        release = await frozen(svc)
        await svc.approve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            expected_sha=release.preview_sha256,
            idempotency_key="a2",
        )
        with pytest.raises(ReleaseError, match="integrity"):
            await svc.submit(
                WORKSPACE,
                release.id,
                actor_id=OPERATOR,
                expected_sha=release.preview_sha256,
                payload={**DRAFT, "price": 0.1},
                idempotency_key="a3",
            )

    asyncio.run(flow())


def test_idempotency_conflict_on_different_content():
    svc = make()

    async def flow():
        await frozen(svc)
        with pytest.raises(ReleaseError, match="conflict"):
            await svc.freeze(
                workspace_id=WORKSPACE,
                actor_id=CREATOR,
                platform="amazon",
                store_ref="store-1",
                market="DE",
                draft={**DRAFT, "price": 9.9},
                idempotency_key="freeze-1",
            )

    asyncio.run(flow())


def test_idempotent_replay_returns_same_release():
    svc = make()

    async def flow():
        first = await frozen(svc)
        second = await frozen(svc)
        assert first.id == second.id

    asyncio.run(flow())


class UnknownPublisher:
    async def publish(self, payload, *, idempotency_key):
        raise TimeoutError("network")


class RejectingPublisher:
    async def publish(self, payload, *, idempotency_key):
        return PublishResult(STATUS_REJECTED, "", {"reason": "price_too_low"})


class ConfirmedPublisher:
    def __init__(self):
        self.calls = 0

    async def publish(self, payload, *, idempotency_key):
        self.calls += 1
        return PublishResult(STATUS_CONFIRMED, external_ref="job-1")


@pytest.mark.parametrize(("status", "import_task"), [(STATUS_CONFIRMED, None), (STATUS_REJECTED, "42")])
def test_ozon_retains_receipt_and_holds_offer_until_independent_readback(status, import_task):
    class Publisher:
        async def publish(self, payload, *, idempotency_key):
            return PublishResult(status, "42", {"message": "seller receipt"}, ozon_import_task_id=import_task)

    async def flow():
        svc = make(Publisher())
        draft = {**DRAFT, "offer_id": "SAME-OFFER"}
        release = await svc.freeze(
            workspace_id=WORKSPACE, actor_id=CREATOR, platform="ozon", store_ref="store-1", market="RU",
            draft=draft, idempotency_key="freeze-ozon",
        )
        await svc.approve(
            WORKSPACE, release.id, actor_id=APPROVER, expected_sha=release.preview_sha256,
            idempotency_key="approve-ozon",
        )
        pending = await svc.submit(
            WORKSPACE, release.id, actor_id=OPERATOR, expected_sha=release.preview_sha256,
            payload=draft, idempotency_key="send-ozon",
        )
        assert pending.status == STATUS_UNKNOWN
        assert pending.external_ref == ""
        assert pending.result["ozon_submission_receipt"]["status"] == status
        assert pending.result["ozon_submission_receipt"]["reference"] == "42"
        assert pending.result.get("ozon_import_task_id") == import_task
        with pytest.raises(ReleaseError, match="listing_ozon_readback_required"):
            await svc.resolve(
                WORKSPACE, pending.id, actor_id=APPROVER, resolved_status=STATUS_CONFIRMED,
                external_ref="42", idempotency_key="resolve-ozon",
            )
        with pytest.raises(ReleaseError, match="listing_release_unknown_requires_refresh"):
            await svc.freeze(
                workspace_id=WORKSPACE, actor_id=CREATOR, platform="ozon", store_ref="store-1", market="RU",
                draft={**draft, "price": 20}, idempotency_key="freeze-repriced",
            )

    asyncio.run(flow())


def test_unknown_blocks_resubmit_and_refresh_is_read_only():
    svc = make(UnknownPublisher())

    async def flow():
        release = await frozen(svc)
        await svc.approve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            expected_sha=release.preview_sha256,
            idempotency_key="u2",
        )
        result = await svc.submit(
            WORKSPACE,
            release.id,
            actor_id=OPERATOR,
            expected_sha=release.preview_sha256,
            payload=DRAFT,
            idempotency_key="u3",
        )
        assert result.status == STATUS_UNKNOWN
        with pytest.raises(ReleaseError, match="unknown"):
            await svc.submit(
                WORKSPACE,
                release.id,
                actor_id=OPERATOR,
                expected_sha=release.preview_sha256,
                payload=DRAFT,
                idempotency_key="u4",
            )
        assert (await svc.refresh(WORKSPACE, release.id)).status == STATUS_UNKNOWN

    asyncio.run(flow())


def test_submitting_row_is_surfaced_as_unknown_after_interruption():
    release = replace(
        asyncio.run(frozen(make())),
        status=STATUS_SUBMITTING,
    )
    assert release.public()["status"] == STATUS_UNKNOWN
    assert release.public()["result"]["automatic_retry"] is False


def test_an_active_gateway_attempt_cannot_be_manually_rejected():
    async def flow():
        entered, finish = asyncio.Event(), asyncio.Event()

        class SlowPublisher:
            async def publish(self, draft, *, idempotency_key):
                entered.set()
                await finish.wait()
                raise TimeoutError("gateway closed before responding")

        svc = make(SlowPublisher())
        release = await frozen(svc)
        await svc.approve(
            WORKSPACE, release.id, actor_id=APPROVER,
            expected_sha=release.preview_sha256, idempotency_key="approve-1",
        )
        submission = asyncio.create_task(svc.submit(
            WORKSPACE, release.id, actor_id=OPERATOR, expected_sha=release.preview_sha256,
            payload=DRAFT, idempotency_key="submit-1",
        ))
        await asyncio.wait_for(entered.wait(), timeout=3)
        try:
            with pytest.raises(ReleaseError, match="listing_release_submission_in_progress"):
                await svc.resolve(
                    WORKSPACE, release.id, actor_id=APPROVER, resolved_status="REJECTED",
                    idempotency_key="resolve-1", note="刚才未找到此商品",
                )
            assert (await svc.refresh(WORKSPACE, release.id)).public()["status"] == STATUS_SUBMITTING
        finally:
            finish.set()
            [unknown] = await asyncio.gather(submission, return_exceptions=True)
        assert not isinstance(unknown, BaseException), str(unknown)
        assert unknown.status == STATUS_UNKNOWN
        assert (await svc.resolve(
            WORKSPACE, release.id, actor_id=APPROVER, resolved_status="REJECTED",
            idempotency_key="resolve-1", note="平台后台明确确认未创建",
        )).status == STATUS_REJECTED

    asyncio.run(flow())


def test_expired_approval_cannot_submit():
    svc = make()

    async def flow():
        release = await frozen(svc)
        approved = await svc.approve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            expected_sha=release.preview_sha256,
            idempotency_key="expired-approval",
        )
        approved.approval_expires_at = utc_now() - timedelta(seconds=1)
        with pytest.raises(ReleaseError, match="expired"):
            await svc.submit(
                WORKSPACE,
                release.id,
                actor_id=OPERATOR,
                expected_sha=release.preview_sha256,
                payload=DRAFT,
                idempotency_key="expired-submit",
            )

    asyncio.run(flow())


def test_cannot_submit_before_approve():
    svc = make()

    async def flow():
        release = await frozen(svc)
        with pytest.raises(ReleaseError, match="state"):
            await svc.submit(
                WORKSPACE,
                release.id,
                actor_id=OPERATOR,
                expected_sha=release.preview_sha256,
                payload=DRAFT,
                idempotency_key="s2",
            )

    asyncio.run(flow())


def test_same_operational_key_can_be_used_in_another_workspace():
    svc = make()

    async def flow():
        first = await frozen(svc)
        second = await svc.freeze(
            workspace_id="workspace-2",
            actor_id=CREATOR,
            platform="amazon",
            store_ref="store-1",
            market="DE",
            draft=DRAFT,
            idempotency_key="freeze-1",
        )
        assert first.id != second.id

    asyncio.run(flow())


def test_direct_ozon_publisher_rejects_other_platforms_before_dispatch():
    publisher = OzonSellerPublisher(
        "client",
        "key",
        "http://ozon.test",
        client=httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda request: pytest.fail("network must not be called")
            )
        ),
    )
    svc = ListingReleaseService(MemoryStore(), publisher)

    async def flow():
        release = await svc.freeze(
            workspace_id=WORKSPACE,
            actor_id=CREATOR,
            platform="amazon",
            store_ref="store-1",
            market="DE",
            draft=DRAFT,
            idempotency_key="platform-freeze",
        )
        await svc.approve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            expected_sha=release.preview_sha256,
            idempotency_key="platform-approve",
        )
        with pytest.raises(ReleaseError, match="platform_unsupported"):
            await svc.submit(
                WORKSPACE,
                release.id,
                actor_id=OPERATOR,
                expected_sha=release.preview_sha256,
                payload=DRAFT,
                idempotency_key="platform-submit",
            )
        unchanged = await svc.refresh(WORKSPACE, release.id)
        assert unchanged.status == STATUS_APPROVED
        assert unchanged.attempts == 0

    asyncio.run(flow())


def test_ozon_publisher_mode_is_not_reported_as_local_simulation(monkeypatch):
    from app.commerce import listing_routes

    publisher = OzonSellerPublisher(
        "client",
        "key",
        "http://ozon.test",
        client=httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={})
            )
        ),
    )
    monkeypatch.setattr(
        listing_routes, "configured_publisher", lambda: publisher
    )
    assert listing_routes._publisher_mode() == "ozon"


def test_ozon_task_id_is_durable_before_polling_and_survives_interruption():
    async def scenario():
        polling = asyncio.Event()

        async def seller(request):
            if request.url.path == "/v3/product/import":
                return httpx.Response(200, json={"result": {"task_id": 481}})
            assert request.url.path == "/v1/product/import/info"
            polling.set()
            await asyncio.Future()

        async with httpx.AsyncClient(transport=httpx.MockTransport(seller)) as client:
            publisher = OzonSellerPublisher("fixture-seller", "test-key", "https://seller.test",
                                            client=client, poll_interval=0)
            service = make(publisher)
            draft = {**DRAFT, "offer_id": "SKU-1", "currency": "RUB", "images_manual": True,
                     "description_category_id": 10, "type_id": 11}
            row = await service.freeze(workspace_id=WORKSPACE, actor_id=CREATOR, platform="ozon",
                                       store_ref="store-1", market="RU", draft=draft, idempotency_key="freeze-ozon")
            await service.approve(WORKSPACE, row.id, actor_id=APPROVER, expected_sha=row.preview_sha256,
                                  idempotency_key="approve-ozon")
            sender = asyncio.create_task(service.submit(
                WORKSPACE, row.id, actor_id=OPERATOR, expected_sha=row.preview_sha256, payload=draft,
                idempotency_key="submit-ozon",
            ))
            try:
                await asyncio.wait_for(polling.wait(), timeout=2)
                active = await service.refresh(WORKSPACE, row.id)
                assert active.submission_in_progress
                assert active.result["ozon_import_task_id"] == "481"
            finally:
                sender.cancel()
                await asyncio.gather(sender, return_exceptions=True)
            assert (await service.refresh(WORKSPACE, row.id)).result["ozon_import_task_id"] == "481"

    asyncio.run(scenario())


def test_freeze_is_content_idempotent_while_live():
    """重复点冻结不该在账本里堆出多条 FROZEN。"""
    svc = make()

    async def flow():
        first = await frozen(svc)
        second = await svc.freeze(
            workspace_id=WORKSPACE,
            actor_id=CREATOR,
            platform="amazon",
            store_ref="store-1",
            market="DE",
            draft=DRAFT,
            idempotency_key="freeze-2",
        )
        assert second.id == first.id
        assert len(await svc.store.list(WORKSPACE)) == 1

    asyncio.run(flow())


def test_freeze_after_rejection_creates_a_new_release():
    """被平台拒绝后，同样内容允许重新冻结走新一轮。"""
    svc = make(RejectingPublisher())

    async def flow():
        release = await frozen(svc)
        await svc.approve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            expected_sha=release.preview_sha256,
            idempotency_key="r-1",
        )
        rejected = await svc.submit(
            WORKSPACE,
            release.id,
            actor_id=OPERATOR,
            expected_sha=release.preview_sha256,
            payload=DRAFT,
            idempotency_key="r-2",
        )
        assert rejected.status == STATUS_REJECTED
        again = await svc.freeze(
            workspace_id=WORKSPACE,
            actor_id=CREATOR,
            platform="amazon",
            store_ref="store-1",
            market="DE",
            draft=DRAFT,
            idempotency_key="r-3",
        )
        assert again.id != release.id
        assert again.status == STATUS_FROZEN

    asyncio.run(flow())


def test_freeze_cannot_launder_an_unknown_result():
    """UNKNOWN 未复核前，不能靠重新冻结换一条可以提交的新记录。"""
    svc = make(UnknownPublisher())

    async def flow():
        release = await frozen(svc)
        await svc.approve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            expected_sha=release.preview_sha256,
            idempotency_key="k-1",
        )
        await svc.submit(
            WORKSPACE,
            release.id,
            actor_id=OPERATOR,
            expected_sha=release.preview_sha256,
            payload=DRAFT,
            idempotency_key="k-2",
        )
        again = await svc.freeze(
            workspace_id=WORKSPACE,
            actor_id=CREATOR,
            platform="amazon",
            store_ref="store-1",
            market="DE",
            draft=DRAFT,
            idempotency_key="k-3",
        )
        assert again.id == release.id
        assert again.public()["status"] == STATUS_UNKNOWN

    asyncio.run(flow())


class UnknownPublisher:
    async def publish(self, draft, *, idempotency_key=""):
        raise RuntimeError("network down after send")


async def _unknown_release(svc):
    release = await frozen(svc)
    await svc.approve(
        WORKSPACE,
        release.id,
        actor_id=APPROVER,
        expected_sha=release.preview_sha256,
        idempotency_key="u-approve",
    )
    result = await svc.submit(
        WORKSPACE,
        release.id,
        actor_id=OPERATOR,
        expected_sha=release.preview_sha256,
        payload=DRAFT,
        idempotency_key="u-submit",
    )
    assert result.status == STATUS_UNKNOWN
    return result


def test_unknown_can_be_resolved_after_manual_check():
    svc = make(UnknownPublisher())

    async def flow():
        release = await _unknown_release(svc)
        resolved = await svc.resolve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            resolved_status="confirmed",
            idempotency_key="u-resolve-1",
            external_ref="ozon-123456",
            note="后台已见该商品",
        )
        assert resolved.status == STATUS_CONFIRMED
        assert resolved.external_ref == "ozon-123456"
        assert resolved.result["outcome"] == "resolved_by_operator"
        assert resolved.result["resolved_by"] == APPROVER
        # 解析后不能再解析（状态已不是 UNKNOWN）
        with pytest.raises(ReleaseError, match="state_invalid"):
            await svc.resolve(
                WORKSPACE,
                release.id,
                actor_id=APPROVER,
                resolved_status="rejected",
                idempotency_key="u-resolve-2",
                note="x",
            )

    asyncio.run(flow())


def test_resolve_to_rejected_unblocks_the_next_freeze():
    svc = make(UnknownPublisher())

    async def flow():
        release = await _unknown_release(svc)
        resolved = await svc.resolve(
            WORKSPACE,
            release.id,
            actor_id=APPROVER,
            resolved_status="REJECTED",
            idempotency_key="u-resolve-reject",
            note="后台确认没有该商品，是提交前就断线",
        )
        assert resolved.status == STATUS_REJECTED
        assert resolved.rejection_reason.startswith("后台确认")
        again = await svc.freeze(
            workspace_id=WORKSPACE,
            actor_id=CREATOR,
            platform="amazon",
            store_ref="store-1",
            market="DE",
            draft=DRAFT,
            idempotency_key="freeze-after-resolve",
        )
        assert again.id != release.id
        assert again.status == STATUS_FROZEN

    asyncio.run(flow())


def test_resolve_requires_evidence():
    svc = make(UnknownPublisher())

    async def flow():
        release = await _unknown_release(svc)
        with pytest.raises(ReleaseError, match="external_ref_required"):
            await svc.resolve(
                WORKSPACE, release.id, actor_id=APPROVER,
                resolved_status="CONFIRMED", idempotency_key="r1",
            )
        with pytest.raises(ReleaseError, match="rejection_reason_required"):
            await svc.resolve(
                WORKSPACE, release.id, actor_id=APPROVER,
                resolved_status="REJECTED", idempotency_key="r2",
            )
        with pytest.raises(ReleaseError, match="resolution_status_invalid"):
            await svc.resolve(
                WORKSPACE, release.id, actor_id=APPROVER,
                resolved_status="MAYBE", idempotency_key="r3",
            )

    asyncio.run(flow())


def test_resolve_is_idempotent():
    svc = make(UnknownPublisher())

    async def flow():
        release = await _unknown_release(svc)
        first = await svc.resolve(
            WORKSPACE, release.id, actor_id=APPROVER,
            resolved_status="CONFIRMED", idempotency_key="same-key",
            external_ref="ozon-1",
        )
        second = await svc.resolve(
            WORKSPACE, release.id, actor_id=APPROVER,
            resolved_status="CONFIRMED", idempotency_key="same-key",
            external_ref="ozon-1",
        )
        assert first.id == second.id == release.id
        assert second.status == STATUS_CONFIRMED

    asyncio.run(flow())


def test_resolve_only_accepts_unknown():
    svc = make()

    async def flow():
        release = await frozen(svc)
        with pytest.raises(ReleaseError, match="state_invalid"):
            await svc.resolve(
                WORKSPACE, release.id, actor_id=APPROVER,
                resolved_status="CONFIRMED", idempotency_key="r-only",
                external_ref="x-1",
            )

    asyncio.run(flow())

def test_confirmed_content_blocks_a_duplicate_freeze():
    """平台侧已创建成功的内容再冻结同一份，必须返回既有 release 而不是新建。"""
    svc = make()

    async def flow():
        release = await frozen(svc)
        await svc.approve(
            WORKSPACE, release.id, actor_id=APPROVER,
            expected_sha=release.preview_sha256, idempotency_key="c-approve",
        )
        done = await svc.submit(
            WORKSPACE, release.id, actor_id=OPERATOR,
            expected_sha=release.preview_sha256, payload=DRAFT, idempotency_key="c-submit",
        )
        assert done.status == STATUS_SIMULATED
        # 用 CONFIRMED 模拟真实发布成功
        from dataclasses import replace as _replace

        confirmed = _replace(done, status=STATUS_CONFIRMED, external_ref="ozon-1")
        assert await svc.store.update(confirmed, expected_status=STATUS_SIMULATED)
        again = await svc.freeze(
            workspace_id=WORKSPACE, actor_id=CREATOR, platform="amazon",
            store_ref="store-1", market="DE", draft=DRAFT,
            idempotency_key="c-refreeze",
        )
        assert again.id == release.id
        assert again.status == STATUS_CONFIRMED

    asyncio.run(flow())
