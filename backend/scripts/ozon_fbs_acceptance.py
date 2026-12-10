"""Exercise FBS frozen packages against PostgreSQL and a loopback Seller endpoint."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import ssl
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch
from zipfile import ZipFile

import httpx
from fastapi import HTTPException
from PIL import Image

from app.commerce import ozon_fbs_labels, ozon_fbs_routes as routes
from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import OZON_FBS_OPERATION
from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.workbench.workspaces import DEFAULT_WORKSPACE_ID
from scripts.listing_submission_acceptance import loopback_https, request_json

ROOT = "89491381-0072-1"
SPLIT = "89491381-0072-2"
SKU = "9007199254740993"
ACT = "9007199254740995"
OUTSIDE_POSTING = "89491381-0072-9"
LABEL_IDS = ("9007199254740993", "9007199254740994")
LABEL_URL = "https://127.0.0.1/labels"
SCAN_ROOT = "II4202 1001"
SCAN_ROOT_NORM = "ii42021001"
SCAN_SPLIT = "FBS-LOW-89491381-2"
SCAN_OUTSIDE = "FBS-OUTSIDE-9"
SCAN_PRODUCT_EAN = "4600000000001"
OWNER = SimpleNamespace(state=SimpleNamespace(workbench_user={"id": "fbs-owner"}, workspace_id=DEFAULT_WORKSPACE_ID))
REVIEWER = SimpleNamespace(state=SimpleNamespace(workbench_user={"id": "fbs-reviewer"}, workspace_id=DEFAULT_WORKSPACE_ID))
OTHER = SimpleNamespace(state=SimpleNamespace(workbench_user={"id": "fbs-reviewer"}, workspace_id="fbs-other-space"))


class SellerFixture:
    def __init__(self):
        self.received = asyncio.Event()
        self.finish = asyncio.Event()
        self.writes = []
        self.partial = False
        self.packed = False
        self.drop_receipt = True
        self.third_product = False
        self.act_partial = True
        self.act_reads = 0
        self.label_scans = []
        self.label_creates = []
        self.label_queries = []
        self.file_downloads = []
        self.label_entered = asyncio.Event()
        self.label_release = asyncio.Event()
        self.label_status = "pending"
        image = BytesIO()
        Image.new("RGB", (100, 60), "white").save(image, "PDF")
        self.pdf = image.getvalue()

    async def receive(self, reader, writer):
        try:
            path, headers, payload = await request_json(reader)
            assert headers["client-id"] == "fbs-fixture-seller"
            if path == "/v4/posting/fbs/ship":
                assert payload["posting_number"] == ROOT
                assert payload["packages"] == [{"products": [{"product_id": int(SKU), "quantity": 1}]}] * 2
                self.writes.append(payload)
                self.received.set()
                await self.finish.wait()
                if self.drop_receipt:
                    writer.transport.abort()
                    return
                reply = {"result": [ROOT, SPLIT]}
            elif path == "/v3/posting/fbs/get":
                posting = payload["posting_number"]
                assert posting in {ROOT, SPLIT}
                assert payload["with"] in ({"related_postings": True}, {"barcodes": True})
                status = "awaiting_deliver" if self.packed and (posting == ROOT or not self.partial) else "awaiting_packaging"
                quantity = 1 if self.packed else 3 if self.third_product else 2
                extra = (
                    {
                        "scanit": SCAN_ROOT if posting == ROOT else None,
                        "barcodes": {
                            "upper_barcode": f"FBS-UP-{posting}",
                            "lower_barcode": SCAN_SPLIT if posting == SPLIT else f"FBS-LOW-{posting}",
                        },
                    }
                    if payload["with"] == {"barcodes": True}
                    else {}
                )
                reply = {"result": {
                    "posting_number": posting, "order_id": 4202, "status": status,
                    "substatus": "posting_created", "tpl_integration_type": "ozon", "is_express": False,
                    "delivery_method": {"id": 100, "warehouse_id": 200}, "requirements": {},
                    "related_postings": {"related_posting_numbers": [SPLIT] if self.packed and posting == ROOT else []},
                    "products": [{"sku": int(SKU), "offer_id": "MUG-A", "quantity": quantity}],
                    "customer": {"name": "not-public-fixture"},
                    **extra,
                }}
            elif path == "/v2/posting/fbs/get-by-barcode":
                barcode = payload["barcode"]
                self.label_scans.append(barcode)
                if barcode == SCAN_ROOT_NORM:
                    reply = {"result": {"posting_number": ROOT, "order_id": 4202, "customer": {"name": "not-public-fixture"}}}
                elif barcode == SCAN_SPLIT:
                    reply = {"result": {"posting_number": SPLIT, "order_id": 4202}}
                elif barcode == SCAN_OUTSIDE:
                    reply = {"result": {"posting_number": OUTSIDE_POSTING, "order_id": 4202}}
                elif barcode == SCAN_PRODUCT_EAN:
                    reply = {"result": {"posting_number": ROOT, "order_id": 4202}}
                else:
                    not_found = json.dumps({"message": "not found"}).encode()
                    writer.write(f"HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {len(not_found)}\r\nConnection: close\r\n\r\n".encode() + not_found)
                    await writer.drain()
                    return
            elif path == "/v1/posting/fbs/restrictions":
                reply = {"result": {"posting_number": ROOT, "length": 30, "width": 20, "height": 15,
                                    "min_posting_weight": 100, "max_posting_weight": 2000}}
            elif path == "/v2/posting/fbs/act/get-postings":
                self.act_reads += 1
                numbers = [ROOT, SPLIT, OUTSIDE_POSTING] if payload["id"] == int(ACT) else [OUTSIDE_POSTING]
                reply = {"result": [
                    {"id": payload["id"], "posting_number": number, "scanit": "private-scanit"} for number in numbers
                ]}
            elif path == "/v2/posting/fbs/act/check-status":
                self.act_reads += 1
                assert payload == {"id": int(ACT)}
                reply = {"result": {"status": "ready", "removed_from_act": [SPLIT] if self.act_partial else []}}
            elif path == "/v3/posting/fbs/package-label/create":
                numbers = payload["posting_numbers"]
                self.label_creates.append(numbers)
                if numbers == [ROOT]:
                    writer.transport.abort()
                    return
                assert payload == {"posting_numbers": [ROOT, SPLIT]}
                self.label_entered.set()
                await self.label_release.wait()
                ids = LABEL_IDS[:1] if len(self.label_creates) == 1 else LABEL_IDS
                reply = {"tasks": [{"task_type": kind, "task_id": int(task)} for kind, task in zip(("small_label", "big_label"), ids)]}
            else:
                assert path == "/v2/posting/fbs/package-label/get"
                task_id = str(payload["task_id"])
                assert task_id in LABEL_IDS
                self.label_queries.append(task_id)
                count = 1 if self.label_status == "completed" else 2
                skipped = [{"posting_number": SPLIT, "error": "fixture"}] if self.label_status == "partial" else []
                reply = {"file_url": f"{LABEL_URL}/{task_id}.pdf?private-fixture=1", "error": None, "status": {
                    "code": "completed" if skipped else self.label_status, "postings_count": count,
                    "printed_postings_count": count - len(skipped), "unprinted_postings": skipped,
                }}
            encoded = json.dumps(reply).encode()
            writer.write(f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(encoded)}\r\nConnection: close\r\n\r\n".encode() + encoded)
            await writer.drain()
        finally:
            writer.close()

    async def receive_pdf(self, reader, writer):
        try:
            header = await reader.readuntil(b"\r\n\r\n")
            assert header.startswith(b"GET /labels/") and b"?private-fixture=1 " in header
            assert b"host: 127.0.0.1\r\n" in header.lower()
            assert all(name not in header.lower() for name in (b"api-key:", b"client-id:", b"authorization:", b"cookie:"))
            self.file_downloads.append(header.split(b" ")[1])
            writer.write(f"HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: {len(self.pdf)}\r\nConnection: close\r\n\r\n".encode()
                         + self.pdf)
            await writer.drain()
        finally:
            writer.close()


async def call(route, *args):
    async with AsyncSessionLocal() as session:
        return await route(*args, session)


async def expect_failure(operation, status, rule):
    try:
        await operation
    except HTTPException as exc:
        assert (exc.status_code, exc.detail) == (status, rule), (exc.status_code, exc.detail)
    else:
        raise AssertionError(f"Expected HTTP {status} {rule}")


async def verify_labels(seller, release_id):
    async def labels(numbers=(ROOT, SPLIT), retry=None, actor=OWNER):
        return await call(routes.fbs_labels, release_id, routes.FbsLabelsBody(
            posting_numbers=list(numbers), retry_generation=retry,
        ), actor)

    await expect_failure(labels((OUTSIDE_POSTING,)), 409, "ozon_fbs_posting_mismatch")
    await expect_failure(labels(actor=OTHER), 404, "listing_release_not_found")
    assert seller.label_creates == []
    creating = asyncio.create_task(labels())
    try:
        await asyncio.wait_for(seller.label_entered.wait(), timeout=8)
        current = await labels((SPLIT, ROOT))
        assert current.status_code == 202 and json.loads(current.body)["status"] == "PENDING"
    finally:
        seller.label_release.set()
    pending = await creating
    assert pending.status_code == 202 and len(seller.label_creates) == 1
    assert (await labels()).status_code == 202 and seller.label_queries == [LABEL_IDS[0]] * 2
    seller.label_status = "partial"
    failed = await labels()
    failure = json.loads(failed.body)
    assert failure == {"status": "FAILED", "generation": 1, "missing_postings": [SPLIT]}
    assert not seller.file_downloads and json.loads((await labels()).body) == failure
    seller.label_status = "completed"
    ready = await labels(retry=1)
    assert ready.headers["content-type"] == "application/zip" and ready.headers["cache-control"] == "private, no-store"
    with ZipFile(BytesIO(ready.body)) as archive:
        assert set(archive.namelist()) == {"small_label.pdf", "big_label.pdf"}
        assert all(archive.read(name) == seller.pdf for name in archive.namelist())
    assert (await labels(retry=1)).status_code == 200
    assert len(seller.label_creates) == 2 and len(seller.file_downloads) == 4
    for retry in (None, None, 1):
        await expect_failure(labels((ROOT,), retry), 409, "ozon_fbs_labels_create_unknown")
    assert seller.label_creates == [[ROOT, SPLIT], [ROOT, SPLIT], [ROOT]]
    return {"release_id": release_id, "pending": json.loads(pending.body), "failed": failure,
            "create_requests": len(seller.label_creates), "unknown_create_held": True,
            "zip_base64": base64.b64encode(ready.body).decode(), "zip_sha256": hashlib.sha256(ready.body).hexdigest(),
            "zip_filename": f"{ROOT}-labels.zip",
            "scoped_requests": True, "zip_verified": True, "pdf_gets_without_credentials": len(seller.file_downloads)}


async def verify(seller):
    quote = await routes.quote_fbs(routes.PostingBody(posting_number=ROOT), OWNER)
    assert "not-public-fixture" not in str(quote)
    package = routes.FbsPackage(products=[{"sku": SKU, "quantity": 1}], length_mm=150, width_mm=100, height_mm=80, weight_g=600)
    proposal = routes.FreezeFbsBody(
        posting_number=ROOT, packages=[package, package], measured_packages=True,
        expected_snapshot_sha256=quote["snapshot_sha256"], idempotency_key="fbs-freeze",
    )
    seller.third_product = True
    await expect_failure(call(routes.freeze_fbs, proposal, OWNER), 409, "ozon_fbs_snapshot_changed")
    seller.third_product = False
    frozen = await call(routes.freeze_fbs, proposal, OWNER)
    other_draft = proposal.model_copy(update={"idempotency_key": "fbs-freeze-other-batch", "packages": [
        package, package.model_copy(update={"weight_g": 650}),
    ]})
    second = await call(routes.freeze_fbs, other_draft, OWNER)
    key = frozen["id"]
    approval = routes.ApproveBody(expected_sha=frozen["preview_sha256"], idempotency_key="fbs-approve", reviewed_preparation=True)
    submission = routes.FbsActionBody(expected_sha=frozen["preview_sha256"], idempotency_key="fbs-submit")
    resolution = routes.ResolveFbsBody(expected_sha=frozen["preview_sha256"], idempotency_key="fbs-resolve", status="CONFIRMED")
    await expect_failure(call(routes.approve_fbs, key, approval, OWNER), 403, "listing_release_self_approval")
    await expect_failure(call(routes.approve_fbs, key, approval, OTHER), 404, "listing_release_not_found")
    approved = await call(routes.approve_fbs, key, approval, REVIEWER)
    assert approved["status"] == "APPROVED"
    second_approval = approval.model_copy(update={"expected_sha": second["preview_sha256"], "idempotency_key": "fbs-approve-2"})
    assert (await call(routes.approve_fbs, second["id"], second_approval, REVIEWER))["status"] == "APPROVED"
    settings = get_settings()
    with patch.object(settings, "listing_ozon_fbs_authorization_version", "fbs-other-version"):
        await expect_failure(call(routes.submit_fbs, key, submission, OWNER), 403, "ozon_fbs_writes_not_authorized")
    sending = asyncio.create_task(call(routes.submit_fbs, key, submission, OWNER))
    try:
        await asyncio.wait_for(seller.received.wait(), timeout=8)
        further = submission.model_copy(update={"expected_sha": second["preview_sha256"], "idempotency_key": "fbs-submit-2"})
        await expect_failure(call(routes.submit_fbs, second["id"], further, OWNER), 409, "listing_release_unknown_requires_refresh")
        await expect_failure(call(routes.read_fbs_release, key, REVIEWER), 409, "listing_release_submission_in_progress")
    finally:
        seller.finish.set()
    pending = await sending
    assert pending["status"] == "UNKNOWN" and pending["attempts"] == 1
    assert (await call(routes.submit_fbs, key, submission, OWNER))["attempts"] == 1
    assert (await call(routes.read_fbs_release, key, REVIEWER))["readback"]["latest"]["status"] == "PENDING"
    document = routes.FbsHandoverBody(act_id=ACT)
    await expect_failure(call(routes.read_fbs_handover, key, document, REVIEWER), 409, "ozon_fbs_readback_required")
    await expect_failure(call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode=SCAN_ROOT), REVIEWER), 409, "ozon_fbs_readback_required")
    assert seller.act_reads == 0 and seller.label_scans == []
    seller.packed = seller.partial = True
    assert (await call(routes.read_fbs_release, key, REVIEWER))["readback"]["latest"]["status"] == "PENDING"
    await expect_failure(call(routes.resolve_fbs, key, resolution, REVIEWER), 409, "ozon_fbs_readback_required")
    seller.partial = False
    matched = await call(routes.read_fbs_release, key, REVIEWER)
    assert matched["readback"]["latest"]["status"] == "MATCHED"
    finalized = await call(routes.resolve_fbs, key, resolution, REVIEWER)
    assert finalized["status"] == "CONFIRMED"
    assert finalized["attempts"] == 1 and len(seller.writes) == 1
    labels = await verify_labels(seller, key)
    await expect_failure(call(routes.read_fbs_handover, key, document, OTHER), 404, "listing_release_not_found")
    assert seller.act_reads == 0
    with patch.object(get_settings(), "listing_ozon_fbs_writes_enabled", False):
        await expect_failure(call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode="   "), REVIEWER), 422, "ozon_fbs_scan_invalid")
        await expect_failure(call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode="MISSING-404"), REVIEWER), 404, "ozon_fbs_scan_not_found")
        await expect_failure(call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode=SCAN_OUTSIDE), REVIEWER), 409, "ozon_fbs_scan_outside_release")
        await expect_failure(call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode=SCAN_PRODUCT_EAN), REVIEWER), 409, "ozon_fbs_scan_not_package_label")
        await expect_failure(call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode=SCAN_ROOT), OTHER), 404, "listing_release_not_found")
        scan_first = await call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode=SCAN_ROOT), REVIEWER)
        assert scan_first.headers["cache-control"] == "private, no-store"
        first_body = json.loads(scan_first.body)
        assert first_body["posting_number"] == ROOT
        assert set(first_body["release"]["readback"]["label_scans"]) == {ROOT}
        assert SCAN_ROOT_NORM not in str(first_body) and "not-public-fixture" not in str(first_body)
        scan_second = await call(routes.read_fbs_label, key, routes.FbsLabelScanBody(barcode=SCAN_SPLIT), REVIEWER)
        second_body = json.loads(scan_second.body)
        assert second_body["posting_number"] == SPLIT
        assert set(second_body["release"]["readback"]["label_scans"]) == {ROOT, SPLIT}
        assert SCAN_SPLIT not in str(second_body)

        partial = await call(routes.read_fbs_handover, key, document, REVIEWER)
        proof = partial["readback"]["handover"]
        assert proof["included_postings"] == [ROOT] and proof["missing_postings"] == [SPLIT]
        assert proof["document_status"] == "ready" and proof["observed_by"] == "fbs-reviewer"
        assert OUTSIDE_POSTING not in str(partial) and "private-scanit" not in str(partial)
        assert partial["readback"]["latest"]["status"] == "MATCHED" and partial["attempts"] == 1
        assert set(partial["readback"]["label_scans"]) == {ROOT, SPLIT}
        unrelated = routes.FbsHandoverBody(act_id="901")
        await expect_failure(call(routes.read_fbs_handover, key, unrelated, REVIEWER), 409, "ozon_fbs_handover_mismatch")
        refreshed_after = await call(routes.read_fbs_release, key, REVIEWER)
        assert refreshed_after["readback"]["handover"] == proof
        assert set(refreshed_after["readback"]["label_scans"]) == {ROOT, SPLIT}
        seller.act_partial = False
        both = await call(routes.read_fbs_handover, key, document, REVIEWER)
        assert both["readback"]["handover"]["included_postings"] == [ROOT, SPLIT]
        assert both["readback"]["handover"]["missing_postings"] == []
    async with AsyncSessionLocal() as session:
        assert await PgStore(session).hold_restored_submissions() >= 1
        held = await PgStore(session, operation_kind=OZON_FBS_OPERATION).get(DEFAULT_WORKSPACE_ID, second["id"])
        assert held is not None and held.restored_submission_pending and held.attempts == 0
        await session.rollback()
    return {"posting": ROOT, "verified_postings": [ROOT, SPLIT], "test_seller_writes": len(seller.writes),
            "external_writes": 0, "lost_receipt_reconciled": True, "labels": labels, "restore_held": True,
            "label_scans": {
                "release_id": key, "scanned_postings": [ROOT, SPLIT],
                "first_response": first_body, "second_response": second_body,
                "raw_barcodes_omitted": True, "read_with_writes_off": True,
                "seller_lookups": len(seller.label_scans),
            },
            "handover": {"partial_then_full": True, "public_postings": [ROOT, SPLIT], "unrelated_act_refused": True,
                         "workspace_isolated": True, "read_with_writes_off": True, "seller_reads": seller.act_reads}}


async def main():
    settings = get_settings()
    if settings.app_env != "development" or settings.listing_ozon_fbs_writes_enabled:
        raise SystemExit("Use an isolated development stack without FBS writes configured.")
    seller = SellerFixture()
    try:
        async with loopback_https(seller.receive) as origin:
            seller_ca = os.environ["SSL_CERT_FILE"]
            async with loopback_https(seller.receive_pdf) as file_origin:
                file_tls = ssl.create_default_context(cafile=os.environ["SSL_CERT_FILE"])
                file_port = httpx.URL(file_origin).port

                class FixtureTransport(httpx.AsyncHTTPTransport):
                    async def handle_async_request(self, request):
                        assert request.url.host == "127.0.0.1" and request.extensions["sni_hostname"] == "127.0.0.1"
                        request.url = request.url.copy_with(port=file_port)
                        return await super().handle_async_request(request)

                async def resolve_fixture(host):
                    assert host == "127.0.0.1"
                    return host

                def fixture_client(**kwargs):
                    return httpx.AsyncClient(transport=FixtureTransport(verify=file_tls), **kwargs)

                with patch.dict(os.environ, {"SSL_CERT_FILE": seller_ca}), patch.multiple(
                    ozon_fbs_labels, LabelHttpClient=fixture_client, _public_address=resolve_fixture,
                ), patch.multiple(
                    settings, listing_ozon_client_id="fbs-fixture-seller", listing_ozon_api_key="fbs-fixture-key",
                    listing_ozon_base_url=origin, listing_write_workspace_id=DEFAULT_WORKSPACE_ID,
                    listing_write_platform="ozon", listing_write_market="RU", listing_write_store_ref="fbs-acceptance-store",
                    listing_ozon_fbs_writes_enabled=True, listing_ozon_fbs_authorization_version="fbs-v1",
                ):
                    print(json.dumps(await verify(seller), indent=2))
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
