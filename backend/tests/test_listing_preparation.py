from __future__ import annotations

import asyncio
import io
from collections.abc import Mapping
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from PIL import Image
from pydantic import ValidationError

from app.commerce import listing_preparation, listing_routes
from app.commerce.listing_preparation import ListingPreparation, preparation_issues
from app.commerce.listing_release import HTTPPublisher, MemoryStore, PublishResult, digest
from app.models import SkuProject


def document() -> dict:
    source = {
        "source_id": "dossier-a", "source_ref": "dossier-a/page-2", "source_version": "2026.12",
        "content_sha256": "a" * 64, "observed_at": "2026-12-08T07:00:00Z",
    }
    other = {**source, "source_id": "dossier-b", "source_ref": "dossier-b/receipt", "content_sha256": "b" * 64}
    return {
        "schema": "ecomflow-listing-prep-v1",
        "candidate": {"sku_id": "row-1", "candidate_sku": "SKU-1"},
        "offer_id": "OFFER-1",
        "evidence": [
            {**source, "id": "E1", "statement": "Product has one compartment."},
            {**other, "id": "E2", "statement": "Photo license covers marketplace store."},
        ],
        "supplier_quotes": [
            {**source, "id": "Q1", "supplier_ref": "Company A", "currency": "CNY", "unit_price": "9.90"},
            {**other, "id": "Q2", "supplier_ref": "Company B", "currency": "CNY", "unit_price": "11.00"},
        ],
        "translations": [],
        "lineage": {
            "facts": [{"id": "F1", "statement": "One compartment", "evidence_ids": ["E1"]}],
            "claims": [{"id": "C1", "statement": "Single compartment", "fact_ids": ["F1"]}],
            "fields": [
                {"id": "title", "text": "Pencil case", "claim_ids": ["C1"]},
                {"id": "description", "text": "With one compartment.", "claim_ids": ["C1"]},
            ],
        },
        "verification": {
            "rights": {"status": "verified", "evidence_ids": ["E2"]},
            "physical_goods": {"status": "verified", "evidence_ids": ["E1"]},
        },
        "artifact_ids": ["artifact-1"],
    }


def draft() -> dict:
    return {
        "sku": "SKU-1", "offer_id": "OFFER-1", "title": "Pencil case",
        "description": "With one compartment.", "images": ["/media/pencil.png"], "price": 12,
    }


def test_preparation_matches_fields_and_requires_independent_evidence() -> None:
    pack = document()
    assert preparation_issues(ListingPreparation.model_validate(pack), draft(), platform="generic") == []
    pack["evidence"][1]["content_sha256"] = pack["evidence"][0]["content_sha256"]
    pack["verification"]["rights"]["status"] = "pending"
    changed = {**draft(), "title": "Unbacked title", "offer_id": "NEW-OFFER", "platform_sku": "123"}
    assert set(preparation_issues(ListingPreparation.model_validate(pack), changed, platform="generic")) == {
        "offer_id_mismatch", "platform_sku_unverified", "independent_evidence_required",
        "field_unverified:title", "verification_pending:rights",
    }
    pack["authorization"] = {"write_scope": True}
    with pytest.raises(ValidationError):
        ListingPreparation.model_validate(pack)


@pytest.mark.parametrize(("artifact_type", "url", "issue"), [
    ("external_image", "https://unmanaged.example.test/pencil.png", "artifact_unavailable"),
    ("render_history", "/media/pencil.png", "artifact_historical"),
])
def test_preparation_does_not_fetch_unmanaged_or_retired_artifacts(monkeypatch, artifact_type, url, issue) -> None:
    class Session:
        async def scalar(self, statement):
            return SimpleNamespace(sku_code="SKU-1", source_images=[])

        async def scalars(self, statement):
            return [
                SimpleNamespace(id="artifact-1", url=url, artifact_type=artifact_type)
            ]

    async def load(*args, **kwargs):
        pytest.fail("The preparation checker must not fetch an ineligible artifact")

    monkeypatch.setattr(listing_preparation, "load_binary_ref", load)
    issues, prepared = asyncio.run(listing_preparation.inspect_listing_preparation(
        Session(), workspace_id="ws-1", platform="generic", store_ref="s1", market="US",
        draft=draft(), pack=ListingPreparation.model_validate(document()), authorization_version=None,
    ))
    assert f"{issue}:artifact-1" in issues
    assert not prepared


@pytest.mark.parametrize(("size", "fmt", "manual", "expected_issue"), [
    ((90, 120), "PNG", False, None),
    ((90, 120), "JPEG", True, None),
    ((120, 120), "PNG", False, "artifact_ozon_format_invalid:artifact-1"),
    ((120, 120), "PNG", True, "artifact_ozon_format_invalid:artifact-1"),
    ((90, 120), "WEBP", True, "artifact_ozon_format_invalid:artifact-1"),
])
def test_ozon_preparation_requires_delivery_spec(monkeypatch, size, fmt, manual, expected_issue) -> None:
    buffer = io.BytesIO()
    Image.new("RGB", size).save(buffer, format=fmt)
    content = buffer.getvalue()
    approved = {
        "id": "approved-ozon", "status": "APPROVED", "reviewed_by": "reviewer",
        "reviewed_at": "2026-12-08T10:00:00Z", "source_sha256": "a" * 64,
        "output_sha256": listing_preparation._sha(content),
    }

    class Session:
        async def scalar(self, statement):
            return SimpleNamespace(sku_code="SKU-1", source_images=["/media/original.png"])

        async def scalars(self, statement):
            return [SimpleNamespace(
                id="artifact-1", url="/media/pencil.png", artifact_type="external_image",
                media_review=approved, meta_json={"submitted_by": "author"},
            )]

    async def load_image(*args, **kwargs):
        return content, Image.MIME[fmt], "pencil.png"

    async def reference_hash(*args, **kwargs):
        return "a" * 64

    monkeypatch.setattr(listing_preparation, "load_binary_ref", load_image)
    monkeypatch.setattr(listing_preparation, "reference_sha256", reference_hash)
    payload = {**draft(), "target_language": "ru", "title": "Пенал", "description": "С одним отделением."}
    if manual:
        payload.update(images_manual=True, images=[])
    pack = document()
    for field in pack["lineage"]["fields"]:
        name = field["id"]
        source_text = field["text"]
        field.update(text=payload[name], translation_ids=[name])
        pack["translations"].append({
            **{k: pack["evidence"][0][k] for k in ("source_id", "source_ref", "source_version", "content_sha256", "observed_at")},
            "id": name, "target_lang": "ru", "text": field["text"], "source_text": source_text,
            "source_text_sha256": listing_preparation._sha(source_text.encode()),
        })

    issues, prepared = asyncio.run(listing_preparation.inspect_listing_preparation(
        Session(), workspace_id="ws-1", platform="ozon", store_ref="s1", market="RU",
        draft=payload, pack=ListingPreparation.model_validate(pack), authorization_version=None,
    ))
    if expected_issue:
        assert issues == [expected_issue]
        assert not prepared
    else:
        assert issues == []
        assert prepared["media"][0]["content_sha256"] == approved["output_sha256"]


def test_frozen_evidence_authorization_and_unknown_guard_before_dispatch(monkeypatch) -> None:
    class RecordingPublisher(HTTPPublisher):
        sent: list[Mapping] = []

        async def publish(self, payload, *, idempotency_key):
            self.sent.append(payload)
            return PublishResult(status="UNKNOWN")

    class Session:
        async def scalar(self, statement):
            return SimpleNamespace(sku_code="SKU-1", source_images=["/media/original.png"])

        async def scalars(self, statement):
            return [SimpleNamespace(
                id="artifact-1", url="/media/pencil.png", media_review=dict(review), artifact_type="external_image",
                meta_json={"submitted_by": "author"},
            )]

        async def execute(self, statement):
            if statement.column_descriptions[0]["entity"] is SkuProject:
                return SimpleNamespace(one_or_none=lambda: ("SKU-1", ["/media/original.png"]))
            return SimpleNamespace(all=lambda: [
                ("artifact-1", "external_image", "/media/pencil.png", review, {"submitted_by": "author"}),
            ])

    review = {
        "id": "approval", "status": "APPROVED", "reviewed_by": "reviewer",
        "reviewed_at": "2026-12-08T10:00:00Z", "source_sha256": "a" * 64,
        "output_sha256": listing_preparation._sha(b"first version"),
    }

    async def run() -> None:
        publisher = RecordingPublisher("https://gateway.example.test/listings", "token")
        store = MemoryStore()
        rights_version = "shop-approval-1"
        media = b"first version"
        revoke_during_read = False

        async def load_image(*args, **kwargs):
            if revoke_during_read:
                review["status"] = "REJECTED"
            return media, "image/png", "pencil.png"

        async def reference_hash(*args, **kwargs):
            return "a" * 64

        def settings():
            return SimpleNamespace(
                listing_write_workspace_id="ws-1", listing_write_platform="generic",
                listing_write_store_ref="s1", listing_write_market="US",
                listing_write_authorization_version=rights_version,
                listing_publisher_token=publisher.token,
            )

        def request(actor):
            return SimpleNamespace(state=SimpleNamespace(workspace_id="ws-1", workbench_user={"id": actor}))

        monkeypatch.setattr(listing_routes, "PgStore", lambda _: store)
        monkeypatch.setattr(listing_routes, "configured_publisher", lambda: publisher)
        monkeypatch.setattr(listing_routes, "get_settings", settings)
        monkeypatch.setattr(listing_preparation, "load_binary_ref", load_image)
        monkeypatch.setattr(listing_preparation, "reference_sha256", reference_hash)
        session = Session()
        author, reviewer = request("author"), request("reviewer")
        body = {
            "platform": "generic", "store_ref": "s1", "market": "US",
            "draft": draft(), "preparation": document(),
        }
        review["reviewed_by"] = "author"
        self_review = await listing_routes.preflight_preparation(
            listing_routes.ListingDraftBody(**body), author, session,
        )
        assert "artifact_review_required:artifact-1" in self_review["issues"]
        review["reviewed_by"] = "reviewer"
        preflight = await listing_routes.preflight_preparation(
            listing_routes.ListingDraftBody(**body), author, session
        )
        assert preflight["status"] == "READY_FOR_REVIEW"
        assert preflight["marketplace_writes"] is False
        revoke_during_read = True
        with pytest.raises(HTTPException, match="listing_preparation_changed") as changed_freeze:
            await listing_routes.freeze(listing_routes.FreezeBody(**body, idempotency_key="freeze"), author, session)
        assert changed_freeze.value.status_code == 409
        revoke_during_read = False
        review["status"] = "APPROVED"
        release = await listing_routes.freeze(
            listing_routes.FreezeBody(**body, idempotency_key="freeze"), author, session
        )
        assert release["frozen"] == draft()
        assert release["payload_sha256"] == digest(draft()) != release["preview_sha256"]
        approval = dict(expected_sha=release["preview_sha256"], idempotency_key="approve")
        with pytest.raises(HTTPException, match="listing_preparation_review_required"):
            await listing_routes.approve(
                release["id"], listing_routes.ApproveBody(**approval), reviewer, session,
            )
        review["status"] = "REJECTED"
        with pytest.raises(HTTPException, match="listing_preparation_changed") as blocked:
            await listing_routes.approve(
                release["id"], listing_routes.ApproveBody(**approval, reviewed_preparation=True), reviewer, session,
            )
        assert blocked.value.status_code == 409
        assert (await store.get("ws-1", release["id"])).status == "FROZEN"
        assert await store.find_op("ws-1", approval["idempotency_key"]) is None
        review["status"] = "APPROVED"
        rights_version = "shop-approval-2"
        with pytest.raises(HTTPException, match="listing_write_not_authorized") as unauthorized:
            await listing_routes.approve(
                release["id"], listing_routes.ApproveBody(**approval, reviewed_preparation=True), reviewer, session,
            )
        assert unauthorized.value.status_code == 403
        rights_version = "shop-approval-1"
        revoke_during_read = True
        with pytest.raises(HTTPException, match="listing_preparation_changed"):
            await listing_routes.approve(
                release["id"], listing_routes.ApproveBody(**approval, reviewed_preparation=True), reviewer, session,
            )
        assert (await store.get("ws-1", release["id"])).status == "FROZEN"
        revoke_during_read = False
        review["status"] = "APPROVED"
        await listing_routes.approve(
            release["id"], listing_routes.ApproveBody(**approval, reviewed_preparation=True), reviewer, session,
        )
        submission = listing_routes.SubmitBody(
            expected_sha=release["preview_sha256"], payload=draft(), idempotency_key="submit"
        )
        review["status"] = "REJECTED"
        with pytest.raises(HTTPException, match="listing_preparation_changed"):
            await listing_routes.submit(release["id"], submission, author, session)
        review["status"] = "APPROVED"
        rights_version = "shop-approval-2"
        with pytest.raises(HTTPException, match="listing_write_not_authorized"):
            await listing_routes.submit(release["id"], submission, author, session)
        rights_version = "shop-approval-1"
        media = b"changed bytes"
        replayed_freeze = await listing_routes.freeze(
            listing_routes.FreezeBody(**body, idempotency_key="freeze"), author, session,
        )
        assert replayed_freeze["preview_sha256"] == release["preview_sha256"]
        with pytest.raises(HTTPException, match="listing_preparation_changed"):
            await listing_routes.submit(release["id"], submission, author, session)
        assert (await store.get("ws-1", release["id"])).attempts == 0
        assert publisher.sent == []
        media = b"first version"
        submitted = await listing_routes.submit(release["id"], submission, author, session)
        assert submitted["status"] == "UNKNOWN"
        assert publisher.sent == [draft()]
        replay = await listing_routes.submit(release["id"], submission, author, session)
        assert replay["id"] == release["id"]
        changed = {**body, "draft": {**draft(), "price": 13}}
        with pytest.raises(HTTPException, match="listing_release_unknown_requires_refresh"):
            await listing_routes.freeze(
                listing_routes.FreezeBody(**changed, idempotency_key="another-key"), author, session,
            )
        assert len(publisher.sent) == 1

    asyncio.run(run())
