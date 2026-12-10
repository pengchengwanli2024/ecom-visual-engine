"""Validate direct Ozon receipts against the browser-reviewed SKU and isolated HTTPS Seller API."""

from __future__ import annotations

import asyncio
import copy
import json
import os
import ssl
import sys
from datetime import datetime, timedelta
from functools import partial
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import HTTPException

from app.commerce import collection_routes, listing_routes as routes, ozon_price_routes as price_routes, public_listing_media
from app.commerce.collection_pg import PgSnapshotStore
from app.commerce.collection_scope import CollectionScope
from app.commerce.collection_service import CollectionService, HTTPCollector
from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import utc_now
from app.commerce.ozon_publisher import OzonSellerPublisher
from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.models import SkuArtifact, SkuProject
from app.services.storage import MEDIA_PROXY_PREFIX, load_binary_ref, managed_object_key
from app.workbench.workspaces import DEFAULT_WORKSPACE_ID
from scripts.listing_submission_acceptance import loopback_https, request_json, wait_for_recovery


class SellerFixture:
    def __init__(self):
        self.imports = {}
        self.lookups = []
        self.sale_mode = "in_sale"
        self.sale_queries = []
        self.polling = asyncio.Event()
        self.allow_poll_reply = asyncio.Event()
        self.wrong_product = True
        self.lookup_mode = "normal"
        self.catalog_offer = ""
        self.catalog_namespace = "seller_offer_id"
        self.product_id = "9007199254740993"
        self.card_id = self.product_id
        self.picture_mode = "matching"
        self.picture_reads = []
        self.price = "1299.00"
        self.price_imports = []
        self.price_received = asyncio.Event()
        self.finish_price = asyncio.Event()
        self.drop_price_receipt = False

    def snapshot(self, headers, request):
        assert headers["authorization"] == "Bearer isolated-collection-key"
        assert request["platform"] == "ozon" and request["workspace_id"] == DEFAULT_WORKSPACE_ID
        assert request["store_ref"] in {"acceptance-ozon", "acceptance-ozon-other"}
        kind = request["kind"]
        identity = {key: request[key] for key in ("workspace_id", "platform", "store_ref", "kind")}
        now = utc_now()
        sku = self.catalog_offer if self.catalog_namespace == "seller_offer_id" else "341"
        values = {"available": 12, "inbound": 0, "reserved": 0}
        payload = {"sku_namespace": self.catalog_namespace}
        if kind == "sales":
            values = {"units": 30, "orders": 24, "gross_revenue": "1299.00", "refunds": "0.00"}
            payload.update(currency="RUB", period_start=(now - timedelta(days=10)).isoformat(), period_end=now.isoformat())
        payload["rows"] = [{"sku": sku, **values}]
        return {"scope": identity, "observed_at": now.isoformat(), "source_ref": f"fixture-catalog:{kind}", "payload": payload}

    async def receive(self, reader, writer):
        try:
            path, headers, payload = await request_json(reader)
            if path != "/snapshots":
                assert headers["client-id"] == "isolated-ozon-client"
                assert headers["api-key"] == "isolated-ozon-key"
            response_status = "200 OK"
            if path == "/snapshots":
                reply = self.snapshot(headers, payload)
            elif path == "/v5/product/info/prices":
                assert payload["filter"] == {"product_id": [self.product_id], "visibility": "ALL"}
                reply = {"items": [{"offer_id": self.catalog_offer, "product_id": int(self.product_id),
                                    "price": {"price": self.price, "currency_code": "RUB", "marketing_seller_price": 899}}]}
            elif path == "/v1/product/import/prices":
                [price] = payload["prices"]
                assert price["product_id"] == int(self.product_id) and price["currency_code"] == "RUB"
                assert set(price) == {"product_id", "price", "currency_code"}
                self.price_imports.append(price)
                self.price_received.set()
                if self.drop_price_receipt:
                    writer.transport.abort()
                    return
                await self.finish_price.wait()
                reply = {"result": [{"offer_id": self.catalog_offer, "product_id": int(self.product_id),
                                     "updated": True, "errors": []}]}
            elif path == "/v3/product/import":
                [draft] = payload["items"]
                assert draft["currency_code"] == "RUB" and draft["price"] == "1299.00"
                assert draft["dimension_unit"] == "mm" and draft["weight_unit"] == "g"
                assert "images" not in draft
                task_id = 701 + len(self.imports)
                self.imports[task_id] = draft["offer_id"]
                reply = {"result": {"task_id": task_id}}
            elif path == "/v1/product/import/info":
                offer = self.imports[payload["task_id"]]
                self.polling.set()
                await self.allow_poll_reply.wait()
                status = "imported" if offer.endswith("DIRECT-POSITIVE") else "failed"
                row = {"offer_id": offer, "status": status}
                if status == "imported":
                    row["product_id"] = int(self.product_id)
                reply = {"result": {"items": [row]}}
            elif path == "/v3/product/list":
                assert payload == {"filter": {"product_id": [self.product_id], "visibility": "IN_SALE"},
                                   "limit": 2, "last_id": ""}
                self.sale_queries.append(payload["filter"]["product_id"][0])
                item = {"offer_id": self.imports[701], "product_id": int(self.product_id), "archived": False}
                rows = [] if self.sale_mode in {"reviewing", "pagination"} else [item]
                result = {"items": rows, "last_id": "", "total_items": len(rows)}
                if self.sale_mode == "unavailable":
                    response_status = "503 Service Unavailable"
                elif self.sale_mode == "wrong_product":
                    item["product_id"] -= 1
                elif self.sale_mode == "pagination":
                    result["last_id"] = "has-next-page"
                reply = {"result": result}
            elif path == "/v4/product/info/attributes":
                [offer] = payload["filter"]["offer_id"]
                assert offer in self.imports.values()
                reply = {"result": [{"offer_id": offer, "id": int(self.card_id),
                                    "primary_image": "https://media.acceptance.test/primary.png",
                                    "images": ["https://media.acceptance.test/detail.png"],
                                    "height": 2, "depth": 3, "width": 4, "weight": 50}]}
            elif path == "/v2/product/pictures/info":
                assert payload == {"product_id": [self.product_id]}
                self.picture_reads.append(payload["product_id"][0])
                primary = "https://media.acceptance.test/published.png"
                pictures = {"product_id": int(self.product_id), "primary_photo": [primary],
                            "photo": [primary], "errors": []}
                if self.picture_mode == "wrong_product":
                    pictures["product_id"] -= 1
                elif self.picture_mode == "errors":
                    pictures["errors"] = [{"message": "fixture denied", "url": f"{primary}?fixture-do-not-return"}]
                elif self.picture_mode == "empty":
                    pictures["primary_photo"], pictures["photo"] = [], []
                elif self.picture_mode == "count_mismatch":
                    pictures["photo"] = [primary, "https://media.acceptance.test/extra.png"]
                reply = {"items": [pictures]}
            else:
                assert path == "/v3/product/info/list"
                [offer] = payload["offer_id"]
                assert offer in self.imports.values()
                self.lookups.append(offer)
                items = []
                if self.lookup_mode == "unavailable":
                    response_status = "502 Bad Gateway"
                if offer.endswith("DIRECT-POSITIVE") and self.lookup_mode == "normal":
                    items = [{"offer_id": offer, "id": int(self.product_id) - self.wrong_product, "sku": 341,
                              "statuses": {"moderate_status": "moderating" if self.sale_mode == "reviewing" else "approved"},
                              "visibility_details": {"has_price": True, "has_stock": self.sale_mode != "stock_conflict"}}]
                reply = {"items": items}
            data = json.dumps(reply).encode()
            writer.write(f"HTTP/1.1 {response_status}\r\nContent-Type: application/json\r\nContent-Length: {len(data)}\r\nConnection: close\r\n\r\n".encode() + data)
            try:
                await writer.drain()
            except (BrokenPipeError, ConnectionResetError):
                # The interruption scenario deliberately closes the first poll before its reply.
                if path != "/v1/product/import/info" or not offer.endswith("DIRECT-NEGATIVE"):
                    raise
        finally:
            writer.close()


async def expect_http(operation, status, code):
    try:
        await operation
    except HTTPException as exc:
        assert (exc.status_code, exc.detail) == (status, code), (exc.status_code, exc.detail)
    else:
        raise AssertionError(f"Expected HTTP {status}: {code}")


async def verify_public_listing_images(fixture, owner, reviewer, call, submit):
    """Run the production route against a TLS fixture and a privately stored browser-approved image."""
    workspace = fixture.workspace_id
    pack = fixture.preparation["input"]
    [artifact_id] = pack["artifact_ids"]
    candidate_id = pack["candidate"]["sku_id"]
    async with AsyncSessionLocal.begin() as session:
        sku = await session.get(SkuProject, candidate_id)
        image = await session.get(SkuArtifact, artifact_id)
        original_sources, original_image_ref = sku.source_images, image.url
        source_key, image_key = map(managed_object_key, (original_sources[0], original_image_ref))
        assert source_key and image_key
        content, mime, _ = await load_binary_ref(image.url)
        sku.source_images = [f"{MEDIA_PROXY_PREFIX}{source_key}", *original_sources[1:]]
        image.url = f"{MEDIA_PROXY_PREFIX}{image_key}"

    mode = "forbidden"
    media_requests, imports = [], []
    media_path = f"/images/{image_key}"

    async def receive(reader, writer):
        try:
            header = await reader.readuntil(b"\r\n\r\n")
            request_line = header.split(b"\r\n", 1)[0]
            status, content_type, extra = "200 OK", mime, b""
            if request_line.startswith(b"GET "):
                media_requests.append(request_line.decode("ascii"))
                assert request_line == f"GET {media_path} HTTP/1.1".encode()
                headers = header.lower()
                assert b"accept-encoding: identity" in headers
                assert all(name not in headers for name in (b"authorization:", b"cookie:", b"api-key:", b"client-id:"))
                body = content
                if mode == "forbidden":
                    status, body = "403 Forbidden", b""
                elif mode == "redirect":
                    status, body, extra = "307 Temporary Redirect", b"", b"Location: /unapproved\r\n"
                elif mode == "changed":
                    body = content[:-1] + bytes([content[-1] ^ 1])
            else:
                headers = {key.lower(): value for key, value in (
                    line.split(b": ", 1) for line in header.split(b"\r\n")[1:] if line
                )}
                assert headers[b"client-id"] == b"isolated-media-client"
                assert headers[b"api-key"] == b"isolated-media-key"
                data = json.loads(await reader.readexactly(int(headers[b"content-length"])))
                if request_line.startswith(b"POST /v3/product/import "):
                    [item] = data["items"]
                    imports.append(item)
                    reply = {"result": {"task_id": len(imports)}}
                else:
                    assert request_line.startswith(b"POST /v1/product/import/info ")
                    item = imports[data["task_id"] - 1]
                    reply = {"result": {"items": [{"offer_id": item["offer_id"], "status": "imported", "product_id": 123}]}}
                content_type, body = "application/json", json.dumps(reply).encode()
            writer.write(f"HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {len(body)}\r\nConnection: close\r\n".encode()
                         + extra + b"\r\n" + body)
            await writer.drain()
        finally:
            writer.close()

    def freeze_body(suffix, images, manual=False):
        draft, evidence = copy.deepcopy(fixture.frozen), copy.deepcopy(pack)
        draft.update(images=images, images_manual=manual)
        draft["offer_id"] = evidence["offer_id"] = f"{draft['sku']}-{suffix}"
        return routes.FreezeBody(platform="ozon", store_ref=fixture.store_ref, market="RU", draft=draft,
                                 preparation=evidence, idempotency_key=f"freeze-{suffix}")

    async def approve(body):
        row = await call(routes.freeze, body, owner)
        return await call(routes.approve, row["id"], routes.ApproveBody(
            expected_sha=row["preview_sha256"], reviewed_preparation=True, idempotency_key=f"approve-{row['id']}",
        ), reviewer)

    try:
        async with loopback_https(receive) as origin:
            settings = get_settings()
            public_url = origin + media_path
            tls = ssl.create_default_context(cafile=os.environ["SSL_CERT_FILE"])

            def allow_fixture(url):
                assert url == public_url

            with patch.multiple(
                settings, app_env="production", s3_public_base_url=f"{origin}/images", listing_writes_enabled=True,
                listing_ozon_client_id="isolated-media-client", listing_ozon_api_key="isolated-media-key",
                listing_ozon_base_url=origin, listing_ozon_currency="RUB", listing_write_workspace_id=workspace,
                listing_write_platform="ozon", listing_write_market="RU", listing_write_store_ref=fixture.store_ref,
                listing_write_authorization_version="isolated-media-v1",
            ), patch.multiple(
                public_listing_media, assert_public_http_url=allow_fixture, AsyncClient=partial(httpx.AsyncClient, verify=tls),
            ):
                invalid = await call(routes.preflight_preparation, freeze_body("SIGNED-CDN", [public_url + "?preview=1"]), owner)
                assert invalid["status"] == "HOLD" and invalid["issues"] == ["listing_ozon_public_image_url_invalid"]
                linked = await approve(freeze_body("PUBLIC-CDN", [public_url]))
                assert media_requests == [] and imports == []
                with patch.object(settings, "listing_write_authorization_version", "isolated-media-v2"):
                    await expect_http(submit(linked), 403, "listing_write_not_authorized")
                assert media_requests == []
                for mode, status, code in (
                    ("forbidden", 503, "listing_ozon_public_image_unavailable"),
                    ("redirect", 503, "listing_ozon_public_image_unavailable"),
                    ("changed", 409, "listing_ozon_public_image_bytes_changed"),
                ):
                    await expect_http(submit(linked), status, code)
                    active = await call(routes.get_release, linked["id"], owner)
                    assert active["status"] == "APPROVED" and active["attempts"] == 0 and imports == []
                mode = "matching"
                sent = await submit(linked)
                assert sent["status"] == "UNKNOWN" and sent["attempts"] == 1
                assert imports[0]["images"] == [public_url]
                assert (await submit(linked))["attempts"] == 1
                manual = await approve(freeze_body("MANUAL-CDN", [], manual=True))
                assert (await submit(manual))["attempts"] == 1 and "images" not in imports[1]
                assert len(media_requests) == 4 and len(imports) == 2
    finally:
        async with AsyncSessionLocal.begin() as session:
            sku = await session.get(SkuProject, candidate_id)
            image = await session.get(SkuArtifact, artifact_id)
            sku.source_images, image.url = original_sources, original_image_ref

    return {"signed_url_hold": True, "changed_authorization_http": 403, "forbidden_http": 503,
            "redirect_http": 503, "wrong_bytes_http": 409, "anonymous_https_gets": len(media_requests),
            "linked_test_imports": 1, "manual_test_imports": 1, "attempts_after_retry": sent["attempts"]}


async def verify_catalog_identity(origin, seller, row, reviewer, observe, call):
    store_ref = row["store_ref"]
    other_store = f"{store_ref}-other"
    scopes = [CollectionScope(row["workspace_id"], "ozon", store) for store in (store_ref, other_store)]
    collector = HTTPCollector(f"{origin}/snapshots", "isolated-collection-key", scopes=scopes)
    seller.catalog_offer = row["frozen"]["offer_id"]

    async def collect(store):
        for kind in ("sales", "inventory"):
            async with AsyncSessionLocal() as session:
                service = CollectionService(PgSnapshotStore(session), collector)
                job = await service.create(workspace_id=row["workspace_id"], requested_by=row["approved_by"],
                                           platform="ozon", store_ref=store, kind=kind,
                                           idempotency_key=f"catalog-{store}-{seller.catalog_namespace}-{kind}")
                result = await service.execute_claimed(await service.claim(job.id))
                assert result.status == "SUCCEEDED", result.error_code

    async def overview(store):
        async with AsyncSessionLocal() as session:
            result = await collection_routes.operating_overview(reviewer, "ozon", store, session)
        assert result["status"] == "READY" and result["totals"]["units"] == 30
        [item] = result["items"]
        assert item["available"] == 12
        return item

    scope_json = json.dumps([{"workspace_id": item.workspace_id, "platform": item.platform, "store_ref": item.store_ref} for item in scopes])
    with patch.object(get_settings(), "commerce_data_gateway_scopes", scope_json):
        await collect(store_ref)
        await collect(other_store)
        linked = await overview(store_ref)
        assert linked["catalog_product"]["release_id"] == row["id"]
        other = await overview(other_store)
        assert other["sku"] == linked["sku"] and "catalog_product" not in other
        assert "catalog_identity_review_required" not in other

        seller.wrong_product = True
        assert (await observe(row))["readback"]["latest"]["status"] == "MISMATCH"
        held = await overview(store_ref)
        assert held["catalog_identity_review_required"] and "catalog_product" not in held
        seller.lookup_mode = "unavailable"
        assert (await observe(row))["readback"]["latest"]["status"] == "UNKNOWN"
        assert (await overview(store_ref))["catalog_identity_review_required"]

        seller.lookup_mode = "normal"
        seller.wrong_product = False
        assert (await observe(row))["readback"]["latest"]["status"] == "MATCHED"
        assert (await overview(store_ref))["catalog_product"] == linked["catalog_product"]

        seller.catalog_namespace = "platform_sku"
        await collect(store_ref)
        assert (await overview(store_ref))["catalog_product"] == linked["catalog_product"]
        seller.lookup_mode = "not_found"
        assert (await observe(row))["readback"]["latest"]["status"] == "NOT_FOUND"
        held = await overview(store_ref)
        assert held["sku"] == "341" and held["catalog_identity_review_required"] and "catalog_product" not in held
        unchanged = await call(routes.get_release, row["id"], reviewer)
        assert unchanged["status"] == "CONFIRMED" and unchanged["result"]["resolution_evidence"] == row["result"]["resolution_evidence"]

    return {"store_ref": store_ref, "report_sku": held["sku"], "sales_units": held["units"],
            "available_inventory": held["available"], "other_store_same_offer_unlinked": True,
            "outage_kept_review_required": True, "matching_readback_restored_link": True,
            "missing_product_paused_platform_sku_link": True, "original_confirmation_retained": True}


async def verify_price_releases(seller, row, owner, reviewer, call):
    seller.catalog_offer = row["frozen"]["offer_id"]
    quote_body = price_routes.QuoteBody(listing_id=row["id"])
    lookup = await call(price_routes.quote_price, quote_body, owner)
    assert lookup["price"] == "1299.00" and lookup["product_id"] == seller.product_id

    async def freeze(price, before, *, key=None):
        return await call(price_routes.freeze_price, price_routes.FreezePriceBody(
            listing_id=row["id"], new_price=price, expected_price=before,
            idempotency_key=key or f"price-freeze-{price}",
        ), owner)

    def approval(release, actor):
        return call(price_routes.approve_price, release["id"], routes.ApproveBody(
            expected_sha=release["preview_sha256"], reviewed_preparation=True,
            idempotency_key=f'price-approve-{release["id"]}',
        ), actor)

    def submit(release, key=None):
        return call(price_routes.submit_price, release["id"], price_routes.SubmitPriceBody(
            expected_sha=release["preview_sha256"], idempotency_key=key or f'price-submit-{release["id"]}',
        ), owner)

    def readback(release):
        return call(price_routes.read_price_release, release["id"], reviewer)

    def resolve(release, actor=reviewer):
        return call(price_routes.resolve_price, release["id"], price_routes.ResolvePriceBody(
            expected_sha=release["preview_sha256"], idempotency_key=f'price-resolve-{release["id"]}',
        ), actor)

    settings = get_settings()
    await expect_http(freeze("1301.05", "1299.00"), 403, "ozon_price_writes_not_authorized")
    with patch.multiple(settings, listing_ozon_price_writes_enabled=True,
                        listing_ozon_price_authorization_version="isolated-price-v1"):
        await expect_http(freeze("1301.05", "1298.00"), 409, "ozon_price_baseline_changed")
        first = await freeze("1301.05", "1299.00")
        second = await freeze("1302.06", "1299.00")
        assert (await freeze("1301.05", "1299.00"))["id"] == first["id"]
        assert first["operation_kind"] == "ozon_price" and "frozen" not in first
        assert first["preparation"]["before"]["source_sha256"] == lookup["source_sha256"]
        await expect_http(call(routes.get_release, first["id"], owner), 404, "listing_release_not_found")
        await expect_http(approval(first, owner), 403, "listing_release_self_approval")
        first = await approval(first, reviewer)
        second = await approval(second, reviewer)

        with patch.object(settings, "listing_ozon_price_authorization_version", "isolated-price-v2"):
            await expect_http(submit(first), 403, "ozon_price_writes_not_authorized")
        with patch.object(settings, "listing_ozon_client_id", "other-isolated-client"):
            await expect_http(submit(first), 403, "listing_ozon_seller_scope_changed")
        seller.price = "1298.00"
        await expect_http(submit(first), 409, "ozon_price_baseline_changed")
        assert seller.price_imports == []
        seller.price = "1299.00"

        sending = asyncio.create_task(submit(first))
        try:
            await asyncio.wait_for(seller.price_received.wait(), timeout=6)
            await expect_http(submit(second), 409, "listing_release_unknown_requires_refresh")
            await expect_http(readback(first), 409, "listing_release_submission_in_progress")
        finally:
            seller.finish_price.set()
        pending = await sending
        assert pending["status"] == "UNKNOWN" and pending["attempts"] == 1
        assert pending["result"]["outcome"] == "ozon_price_receipt_accepted"
        assert (await submit(first))["id"] == pending["id"]
        await expect_http(submit(first, key="price-replay-different-key"), 409, "listing_release_unknown_requires_refresh")
        assert (await readback(first))["readback"]["latest"]["status"] == "MISMATCH"
        await expect_http(resolve(first), 409, "ozon_price_readback_required")
        seller.price = "1301.05"
        assert (await readback(first))["readback"]["latest"]["status"] == "MATCHED"
        await expect_http(resolve(first, owner), 403, "listing_release_self_approval")
        confirmed = await resolve(first)
        assert confirmed["status"] == "CONFIRMED"
        assert confirmed["external_ref"] == seller.product_id
        assert confirmed["result"]["resolution_evidence"]["price"]["price"] == seller.price

        seller.drop_price_receipt = True
        no_receipt = await approval(await freeze("1303.07", "1301.05"), reviewer)
        unknown = await submit(no_receipt)
        assert unknown["status"] == "UNKNOWN" and unknown["result"]["automatic_retry"] is False
        assert (await submit(no_receipt))["attempts"] == 1
        await expect_http(freeze("1304.08", "1301.05"), 409, "listing_release_unknown_requires_refresh")
        assert (await readback(no_receipt))["readback"]["latest"]["status"] == "MISMATCH"
        seller.price = "1303.07"
        assert (await readback(no_receipt))["readback"]["latest"]["status"] == "MATCHED"
        assert (await resolve(no_receipt))["status"] == "CONFIRMED"

        async with AsyncSessionLocal() as session:
            assert await PgStore(session).hold_restored_submissions() >= 1
            restored = await PgStore(session, operation_kind="ozon_price").get(row["workspace_id"], second["id"])
            assert restored is not None and restored.restored_submission_pending and restored.attempts == 0
            await session.rollback()

    assert [price["price"] for price in seller.price_imports] == ["1301.05", "1303.07"]
    return {
        "before": lookup["price"], "first_confirmed": confirmed["new_price"],
        "seller_test_writes": len(seller.price_imports), "lost_receipt_confirmed": seller.price,
        "parallel_dispatch_blocked": True, "changed_baseline_blocked": True,
        "restored_approval_held": True, "marketplace_writes": 0,
    }


async def main(receipt):
    settings = get_settings()
    if settings.app_env != "development" or routes._publisher_mode() != "simulated":
        raise SystemExit("Run this drill only in the isolated development Compose project.")
    workspace = DEFAULT_WORKSPACE_ID
    async with AsyncSessionLocal() as session:
        fixture = await PgStore(session).get(workspace, receipt["renewed_release_id"])
    assert fixture and fixture.status == "SIMULATED" and fixture.store_ref == "acceptance-ozon"
    assert receipt["sku"].startswith("E2E-") and fixture.frozen["sku"] == receipt["sku"]
    assert fixture.preparation["media"][0]["content_sha256"] == receipt["media_sha256"]
    assert fixture.approved_by and fixture.created_by != fixture.approved_by

    def principal(actor):
        return SimpleNamespace(state=SimpleNamespace(workspace_id=workspace, workbench_user={"id": actor}))

    owner, reviewer = principal(fixture.created_by), principal(fixture.approved_by)

    async def call(route, *args):
        async with AsyncSessionLocal() as session:
            return await route(*args, session)

    async def approve_new(suffix):
        draft, pack = copy.deepcopy(fixture.frozen), copy.deepcopy(fixture.preparation["input"])
        draft["offer_id"] = pack["offer_id"] = f'{receipt["sku"]}-{suffix}'
        frozen = await call(routes.freeze, routes.FreezeBody(
            platform="ozon", store_ref=fixture.store_ref, market="RU", draft=draft,
            preparation=pack, idempotency_key=f"freeze-{suffix}",
        ), owner)
        assert frozen["preparation"]["media"][0]["content_sha256"] == receipt["media_sha256"]
        return await call(routes.approve, frozen["id"], routes.ApproveBody(
            expected_sha=frozen["preview_sha256"], reviewed_preparation=True, idempotency_key=f"approve-{suffix}",
        ), reviewer)

    def submit(row):
        return call(routes.submit, row["id"], routes.SubmitBody(
            expected_sha=row["preview_sha256"], payload=row["frozen"], idempotency_key=f'submit-{row["id"]}',
        ), owner)

    def observe(row):
        return call(routes.ozon_readback, row["id"], reviewer)

    def resolve(row, status, ref=""):
        return call(routes.resolve, row["id"], routes.ResolveBody(
            status=status, external_ref=ref, note="Verified isolated Seller response", idempotency_key=f'resolve-{row["id"]}',
        ), reviewer)

    fixture_server = SellerFixture()
    async with loopback_https(fixture_server.receive) as origin:
        with patch.multiple(
            settings, listing_ozon_client_id="isolated-ozon-client", listing_ozon_api_key="isolated-ozon-key",
            listing_ozon_base_url=origin, listing_ozon_currency="RUB", listing_write_workspace_id=workspace,
            listing_write_platform="ozon", listing_write_market="RU", listing_write_store_ref=fixture.store_ref,
            listing_write_authorization_version="isolated-seller-v1",
        ):
            # Exercise the configured publisher while bounding the drill's wait for an interrupted response.
            publisher = routes.configured_publisher()
            assert isinstance(publisher, OzonSellerPublisher)
            publisher.timeout_seconds = 2
            publisher.poll_timeout = 1
            publisher.poll_interval = 0.05

            with patch.object(routes, "configured_publisher", return_value=publisher):
                positive = await approve_new("DIRECT-POSITIVE")
                with patch.object(settings, "listing_ozon_client_id", "other-isolated-client"):
                    await expect_http(submit(positive), 403, "listing_ozon_seller_scope_changed")
                assert fixture_server.imports == {}

                sending = asyncio.create_task(submit(positive))
                try:
                    await asyncio.wait_for(fixture_server.polling.wait(), timeout=4)
                    active = await call(routes.get_release, positive["id"], owner)
                    assert active["status"] == "SUBMITTING" and active["result"]["ozon_import_task_id"] == "701"
                    await expect_http(observe(positive), 409, "listing_release_submission_in_progress")
                    assert fixture_server.lookups == []
                finally:
                    fixture_server.allow_poll_reply.set()
                    imported = await sending
                assert imported["status"] == "UNKNOWN" and not imported["external_ref"]
                before_identity = await call(routes.ozon_card, positive["id"], reviewer)
                assert before_identity["pictures"]["status"] == "IDENTITY_REQUIRED" and not fixture_server.picture_reads
                with patch.object(settings, "listing_ozon_client_id", "other-isolated-client"):
                    await expect_http(observe(positive), 403, "listing_ozon_seller_scope_changed")
                mismatch = (await observe(positive))["readback"]["latest"]
                assert mismatch["reason"] == "product_id_mismatch" and "availability" not in mismatch
                assert fixture_server.sale_queries == []
                await expect_http(resolve(positive, "CONFIRMED", mismatch["product_id"]), 409, "listing_ozon_readback_required")
                fixture_server.wrong_product = False
                sale = {}
                for mode, expected, reason in (
                    ("reviewing", "NOT_IN_SALE", None), ("wrong_product", "UNKNOWN", "product_identity_mismatch"),
                    ("unavailable", "UNKNOWN", "seller_api_error"), ("pagination", "UNKNOWN", "incomplete_list"),
                    ("stock_conflict", "UNKNOWN", "seller_signals_conflict"), ("in_sale", "IN_SALE", None),
                ):
                    fixture_server.sale_mode = mode
                    response = await observe(positive)
                    observation = response["readback"]["latest"]
                    availability = observation["availability"]
                    assert observation["status"] == "MATCHED" and observation["product_id"] == fixture_server.product_id
                    assert (availability["status"], availability.get("reason")) == (expected, reason)
                    assert len(availability["source_sha256"]) == 64 and "visibility=IN_SALE" in availability["source_ref"]
                    saved = await call(routes.get_release, positive["id"], reviewer)
                    assert saved["status"] == "UNKNOWN" and saved["attempts"] == 1 and len(fixture_server.imports) == 1
                    assert saved["readback"]["latest"] == observation
                    sale[mode] = response
                assert sale["reviewing"]["readback"]["latest"]["availability"]["moderation_status"] == "moderating"
                assert fixture_server.sale_queries == [fixture_server.product_id] * len(sale)
                matched = sale["in_sale"]["readback"]["latest"]
                fixture_server.card_id = str(int(fixture_server.product_id) - 1)
                wrong_card = await call(routes.ozon_card, positive["id"], reviewer)
                assert wrong_card["pictures"]["status"] == "IDENTITY_MISMATCH" and not fixture_server.picture_reads
                fixture_server.card_id = fixture_server.product_id
                pictures = {}
                for mode, expected_status, counts in (
                    ("wrong_product", "UNAVAILABLE", (None, None)), ("errors", "ERRORS", (1, 1)),
                    ("empty", "NO_PHOTOS", (0, 0)), ("count_mismatch", "COUNT_MISMATCH", (2, 0)),
                    ("matching", "COUNT_MATCHED", (1, 0)),
                ):
                    fixture_server.picture_mode = mode
                    response = await call(routes.ozon_card, positive["id"], reviewer)
                    observation = response["pictures"]
                    assert observation["status"] == expected_status and observation["expected_count"] == 1
                    assert (observation["actual_count"], observation["error_count"]) == counts
                    assert observation["product_id"] == response["card"]["product_id_exact"] == fixture_server.product_id
                    assert response["card"]["images_count"] == 2 and not response["marketplace_writes"]
                    assert len(observation["source_sha256"]) == 64 and "fixture-do-not-return" not in json.dumps(response)
                    assert len(fixture_server.imports) == 1
                    pictures[mode] = response
                assert fixture_server.picture_reads == [fixture_server.product_id] * len(pictures)
                with patch.object(settings, "listing_ozon_client_id", "other-isolated-client"):
                    await expect_http(resolve(positive, "CONFIRMED", matched["product_id"]), 403, "listing_ozon_seller_scope_changed")
                confirmed = await resolve(positive, "CONFIRMED", fixture_server.product_id)
                assert confirmed["status"] == "CONFIRMED" and confirmed["external_ref"] == fixture_server.product_id
                assert confirmed["result"]["resolution_evidence"]["identity"] == matched
                assert (await submit(positive))["attempts"] == 1

                negative = await approve_new("DIRECT-NEGATIVE")
                fixture_server.polling.clear()
                fixture_server.allow_poll_reply.clear()
                sending = asyncio.create_task(submit(negative))
                try:
                    await asyncio.wait_for(fixture_server.polling.wait(), timeout=4)
                    active = await call(routes.get_release, negative["id"], owner)
                    assert active["status"] == "SUBMITTING" and active["result"]["ozon_import_task_id"] == "702"
                finally:
                    sending.cancel()
                    [interrupted] = await asyncio.gather(sending, return_exceptions=True)
                    fixture_server.allow_poll_reply.set()
                assert isinstance(interrupted, asyncio.CancelledError)
                deadline = datetime.fromisoformat(active["result"]["reconcile_after"])
                await wait_for_recovery(workspace, deadline)
                async with AsyncSessionLocal() as observer:
                    recovered = await PgStore(observer).get(workspace, negative["id"])
                assert recovered is not None and recovered.status == "UNKNOWN"
                assert recovered.result["ozon_import_task_id"] == "702"
                assert (await submit(negative))["status"] == "UNKNOWN"
                missing = (await observe(negative))["readback"]["latest"]
                assert missing["status"] == "NOT_FOUND"
                rejected = await resolve(negative, "REJECTED")
                assert rejected["status"] == "REJECTED" and rejected["attempts"] == 1
                assert rejected["result"]["resolution_evidence"]["failed_import"]["source_ref"].endswith("task_id=702")
                price_changes = await verify_price_releases(fixture_server, confirmed, owner, reviewer, call)
                catalog = await verify_catalog_identity(origin, fixture_server, confirmed, reviewer, observe, call)

    assert fixture_server.imports == {701: positive["frozen"]["offer_id"], 702: negative["frozen"]["offer_id"]}
    public_images = await verify_public_listing_images(fixture, owner, reviewer, call, submit)
    print(json.dumps({"sku": receipt["sku"], "reviewed_image_sha256": receipt["media_sha256"],
                      "fixture_imports": fixture_server.imports, "fixture_product_lookups": len(fixture_server.lookups),
                      "early_readback_http": 409, "changed_seller_http": 403,
                      "confirmed_product_id": confirmed["external_ref"],
                      "interrupted_import_task_id": rejected["result"]["ozon_import_task_id"],
                      "interrupted_import_worker_notified": True,
                      "interrupted_import_review_status": rejected["status"], "catalog": catalog,
                      "price_changes": price_changes, "public_images": public_images,
                      "sale_readback": sale,
                      "picture_readback": {"before_identity": before_identity, "wrong_card": wrong_card, **pictures},
                      "marketplace_writes": 0}, indent=2))


if __name__ == "__main__":
    async def run():
        try:
            await main(json.load(sys.stdin))
        finally:
            await engine.dispose()

    asyncio.run(run())
