"""Verify two uncertain listing outcomes against PostgreSQL and a loopback HTTPS receiver."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import os
import signal
import ssl
import sys
import tempfile
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from redis.asyncio import Redis
from sqlalchemy import delete

from app.commerce.listing_pg import PgStore
from app.commerce.listing_release import HTTPPublisher, ListingReleaseService, ReleaseError, digest, utc_now
from app.config import get_settings
from app.database import AsyncSessionLocal, engine
from app.models import ListingRelease, ListingReleaseOperation, Workspace


@asynccontextmanager
async def loopback_https(receive):
    with tempfile.TemporaryDirectory(prefix="ecomflow-listing-tls-") as directory:
        key = ec.generate_private_key(ec.SECP256R1())
        now = datetime.now(timezone.utc)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "EcomFlow isolated listing receiver")])
        cert = (
            x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.IPv4Address("127.0.0.1"))]), critical=False)
            .sign(key, hashes.SHA256())
        )
        key_path, cert_path = Path(directory) / "key.pem", Path(directory) / "cert.pem"
        key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert_path, key_path)
        async with await asyncio.start_server(receive, "127.0.0.1", 0, ssl=context) as server:
            port = server.sockets[0].getsockname()[1]
            with patch.dict(os.environ, {"SSL_CERT_FILE": str(cert_path), "NO_PROXY": "127.0.0.1"}):
                yield f"https://127.0.0.1:{port}"


async def request_json(reader):
    head = (await reader.readuntil(b"\r\n\r\n")).decode("ascii").split("\r\n")
    headers = dict(line.split(": ", 1) for line in head[1:] if line)
    headers = {key.lower(): value for key, value in headers.items()}
    payload = json.loads(await reader.readexactly(int(headers["content-length"])))
    method, path, _ = head[0].split()
    assert method == "POST"
    return path, headers, payload


@asynccontextmanager
async def receive_without_reply():
    received = asyncio.Queue()
    finish = asyncio.Event()

    async def receive(reader, writer):
        try:
            path, headers, payload = await request_json(reader)
            assert path == "/listing"
            await received.put({"key": headers["idempotency-key"], "sha256": digest(payload)})
            await finish.wait()
        finally:
            writer.transport.abort()

    async with loopback_https(receive) as origin:
        try:
            yield HTTPPublisher(f"{origin}/listing", "", timeout_seconds=3), received
        finally:
            finish.set()


async def expect_error(operation, code):
    try:
        await operation
    except ReleaseError as exc:
        assert str(exc) == code, str(exc)
    else:
        raise AssertionError(f"Expected {code}")


async def wait_for_recovery(workspace: str, deadline: datetime) -> None:
    settings = get_settings()
    stop_at = deadline + timedelta(seconds=15)
    async with Redis.from_url(settings.redis_url, decode_responses=True) as redis, redis.pubsub() as subscriber:
        await subscriber.subscribe(settings.redis_pubsub_channel)
        while (remaining := (stop_at - utc_now()).total_seconds()) > 0:
            message = await subscriber.get_message(ignore_subscribe_messages=True, timeout=min(remaining, 1))
            if message:
                event = json.loads(message["data"])
                if event.get("workspace_id") == workspace and event.get("reason") == "listing_release":
                    return
    raise AssertionError("Worker did not notify the workspace after the frozen response deadline")


async def send_interrupted_submission() -> None:
    envelope = json.load(sys.stdin)
    publisher = HTTPPublisher(envelope["endpoint"], "", timeout_seconds=envelope["timeout"])
    async with AsyncSessionLocal() as session:
        await ListingReleaseService(PgStore(session), publisher).submit(**envelope["submission"])


async def verify_run(workspace: str, interrupt: bool) -> dict:
    draft = {"sku": "ACCEPTANCE-GATEWAY", "offer_id": "TEST-INTERRUPT" if interrupt else "TEST-TIMEOUT", "title": "Isolated HTTPS fixture"}
    async with receive_without_reply() as (publisher, received), AsyncSessionLocal() as observer:
        service = ListingReleaseService(PgStore(observer), publisher)
        suffix = draft["offer_id"].lower()
        freeze_body = dict(workspace_id=workspace, actor_id="operator-acceptance", platform="generic", store_ref="local-fixture", market="US")
        row = await service.freeze(**freeze_body, draft=draft, idempotency_key=f"freeze-{suffix}")
        await service.approve(workspace, row.id, actor_id="reviewer-acceptance", expected_sha=row.preview_sha256,
                              idempotency_key=f"approve-{suffix}")

        def submission(key: str) -> dict:
            return dict(workspace_id=workspace, release_id=row.id, actor_id="operator-acceptance",
                        expected_sha=row.preview_sha256, payload=draft, idempotency_key=key)

        async def submit(key: str):
            async with AsyncSessionLocal() as session:
                return await ListingReleaseService(PgStore(session), publisher).submit(**submission(key))

        def resolve():
            return service.resolve(workspace, row.id, actor_id="reviewer-acceptance", resolved_status="CONFIRMED",
                                   external_ref="verified-fixture-item", idempotency_key=f"resolve-{suffix}")

        send_key = f"submit-{suffix}"
        process = None
        submitting = None
        if interrupt:
            process = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "scripts.listing_submission_acceptance", "--send-interruption",
                stdin=asyncio.subprocess.PIPE,
            )
            assert process.stdin is not None
            envelope = {"endpoint": publisher.url, "timeout": publisher.timeout_seconds, "submission": submission(send_key)}
            process.stdin.write(json.dumps(envelope).encode())
            await process.stdin.drain()
            process.stdin.close()
        else:
            submitting = asyncio.create_task(submit(send_key))
        try:
            receipt = await asyncio.wait_for(received.get(), timeout=5)
            assert receipt == {"key": send_key, "sha256": digest(draft)}
            active = (await service.refresh(workspace, row.id)).public()
            assert active["status"] == "SUBMITTING" and active["attempts"] == 1
            await expect_error(resolve(), "listing_release_submission_in_progress")
            await expect_error(submit(f"different-{send_key}"), "listing_release_submission_in_progress")
            replay = await submit(send_key)
            assert replay.id == row.id and replay.public()["status"] == "SUBMITTING"
            await expect_error(service.freeze(**freeze_body, draft={**draft, "title": "Updated during submission"},
                                              idempotency_key=f"repriced-{suffix}"), "listing_release_unknown_requires_refresh")

            if process is not None:
                process.kill()
                assert await process.wait() == -signal.SIGKILL
                assert (await service.refresh(workspace, row.id)).public()["status"] == "SUBMITTING"
                deadline = datetime.fromisoformat(active["result"]["reconcile_after"])
                await wait_for_recovery(workspace, deadline)
            else:
                assert submitting is not None
                assert (await submitting).status == "UNKNOWN"

            durable = await service.refresh(workspace, row.id)
            assert durable.status == "UNKNOWN"
            unknown = durable.public()
            assert unknown["status"] == "UNKNOWN" and unknown["attempts"] == 1
            expected_outcome = "unknown_after_interruption" if interrupt else "unknown_after_publish_error"
            assert unknown["result"]["outcome"] == expected_outcome
            assert (await submit(send_key)).public()["status"] == "UNKNOWN"
            await expect_error(submit(f"retry-{send_key}"), "listing_release_unknown_requires_refresh")
            resolved = await resolve()
            assert resolved.status == "CONFIRMED" and resolved.attempts == 1
            assert received.empty()
            return {"while_waiting": active["status"], "after_loss": unknown["status"],
                    "outcome": expected_outcome, "after_review": resolved.status,
                    **({"sender_exit_code": -signal.SIGKILL, "worker_notified": True} if interrupt else {}),
                    "https_requests": 1, "frozen_payload_sha256": receipt["sha256"]}
        finally:
            if submitting is not None and not submitting.done():
                submitting.cancel()
                await asyncio.gather(submitting, return_exceptions=True)
            if process is not None and process.returncode is None:
                process.kill()
                await process.wait()


async def main() -> None:
    if get_settings().app_env != "development":
        raise SystemExit("Run this drill only in the isolated development Compose project.")
    if sys.argv[1:] == ["--send-interruption"]:
        await send_interrupted_submission()
        return
    workspace = f"listing-gateway-test-{uuid.uuid4().hex[:12]}"
    try:
        async with AsyncSessionLocal.begin() as session:
            session.add(Workspace(id=workspace, name="Listing gateway acceptance", slug=workspace))
        proof = {"timeout": await verify_run(workspace, interrupt=False),
                 "interrupted_sender": await verify_run(workspace, interrupt=True),
                 "marketplace_writes": 0}
        print(json.dumps(proof, indent=2))
    finally:
        async with AsyncSessionLocal.begin() as session:
            await session.execute(delete(ListingReleaseOperation).where(ListingReleaseOperation.workspace_id == workspace))
            await session.execute(delete(ListingRelease).where(ListingRelease.workspace_id == workspace))
            await session.execute(delete(Workspace).where(Workspace.id == workspace))
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
