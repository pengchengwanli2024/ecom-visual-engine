"""Durable label generation and checked PDF downloads for confirmed packages."""

from __future__ import annotations

import asyncio
import ipaddress
import socket
from datetime import timedelta
from io import BytesIO
from typing import Any
from zipfile import ZIP_STORED, ZipFile

import httpx
from httpx import AsyncClient as LabelHttpClient
from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_release import Release, ReleaseError, digest, utc_now
from app.commerce.ozon_fbs import OzonFbsPublisher
from app.models import OzonFbsLabelBatch

LABEL_PDF_MAX_BYTES = 10 * 1024 * 1024
CREATION_DEADLINE = timedelta(seconds=20)


async def _public_address(host: str) -> str:
    resolved = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    addresses = {ipaddress.ip_address(entry[4][0]) for entry in resolved}
    if not addresses or any(not address.is_global or address.is_multicast for address in addresses):
        raise ValueError("Seller label URL must resolve to public addresses")
    return str(min(addresses, key=lambda address: (address.version, int(address))))


async def download_label_pdf(url: str) -> bytes:
    try:
        original = httpx.URL(url)
        if original.scheme != "https" or not original.host or original.userinfo or original.fragment or original.port not in (None, 443):
            raise ValueError("Invalid Seller label URL")
        async with asyncio.timeout(12), LabelHttpClient(timeout=8, trust_env=False, follow_redirects=False) as client:
            address = await _public_address(original.host)
            # Connect to the verified address and validate TLS for the Seller-provided hostname.
            request = httpx.Request(
                "GET", original.copy_with(host=address),
                headers={"Host": original.netloc.decode("ascii"), "Accept-Encoding": "identity"},
                extensions={"sni_hostname": original.host},
            )
            response = await client.send(request, stream=True)
            data = bytearray()
            try:
                if response.status_code != 200 or response.headers.get("content-encoding", "identity").lower() != "identity":
                    raise ValueError("Seller label download failed")
                async for chunk in response.aiter_raw(chunk_size=64 * 1024):
                    if len(data) + len(chunk) > LABEL_PDF_MAX_BYTES:
                        raise ValueError("Seller label file is too large")
                    data.extend(chunk)
            finally:
                await response.aclose()
        if not data.startswith(b"%PDF-") or not data.rstrip().endswith(b"%%EOF"):
            raise ValueError("Invalid Seller label PDF")
        return bytes(data)
    except (httpx.HTTPError, httpx.InvalidURL, OSError, ValueError) as exc:
        raise ReleaseError("ozon_fbs_labels_unavailable") from exc


def _count(value: Any) -> int:
    if type(value) is not int or not 0 <= value <= 20:
        raise ReleaseError("ozon_fbs_labels_unavailable")
    return value


async def _read_files(
    seller: OzonFbsPublisher, tasks: dict[str, str], numbers: list[str],
) -> tuple[str, list[str], dict[str, bytes]]:
    missing: set[str] = set()
    files: dict[str, str] = {}
    requested = 0
    pending = False
    failed = False
    for kind, task_id in sorted(tasks.items()):
        receipt = await seller.read_label_task(task_id)
        status = receipt["status"]
        code = status.get("code")
        if code in ("pending", "in_progress", "processing"):
            pending = True
            continue
        if code == "error" or receipt.get("error"):
            failed = True
            continue
        if code != "completed":
            raise ReleaseError("ozon_fbs_labels_unavailable")
        count = _count(status.get("postings_count"))
        printed = _count(status.get("printed_postings_count"))
        skipped = status.get("unprinted_postings")
        if not isinstance(skipped, list) or printed + len(skipped) != count:
            raise ReleaseError("ozon_fbs_labels_unavailable")
        for posting in skipped:
            number = posting.get("posting_number") if isinstance(posting, dict) else posting
            if not isinstance(number, str) or number not in numbers or number in missing:
                raise ReleaseError("ozon_fbs_labels_unavailable")
            missing.add(number)
        requested += count
        url = receipt.get("file_url")
        if printed and (not isinstance(url, str) or not url):
            raise ReleaseError("ozon_fbs_labels_unavailable")
        if printed:
            files[kind] = url
    if pending:
        return "PENDING", [], {}
    if failed or missing or requested != len(numbers):
        return "FAILED", sorted(missing), {}
    return "READY", [], {kind: await download_label_pdf(url) for kind, url in files.items()}


async def _save_state(
    session: AsyncSession, key: str, generation: int, current: str, state: str, **values: Any,
) -> None:
    await session.execute(update(OzonFbsLabelBatch).where(
        OzonFbsLabelBatch.key == key, OzonFbsLabelBatch.generation == generation, OzonFbsLabelBatch.state == current,
    ).values(state=state, updated_at=utc_now(), **values))
    await session.commit()


async def get_fbs_label_batch(
    session: AsyncSession, release: Release, seller: OzonFbsPublisher, posting_numbers: list[str],
    retry_generation: int | None,
) -> tuple[dict[str, Any], dict[str, bytes]]:
    numbers = sorted(posting_numbers)
    if len(set(numbers)) != len(numbers):
        raise ReleaseError("ozon_fbs_labels_batch")
    key = digest([release.workspace_id, release.id, release.preview_sha256, seller.seller_scope, numbers])
    if retry_generation is None:
        claim = insert(OzonFbsLabelBatch).values(
            key=key, release_id=release.id, posting_numbers=numbers, state="CREATING", generation=1,
            tasks={}, missing_postings=[], updated_at=utc_now(),
        ).on_conflict_do_nothing(index_elements=[OzonFbsLabelBatch.key])
    else:
        claim = update(OzonFbsLabelBatch).where(
            OzonFbsLabelBatch.key == key, OzonFbsLabelBatch.state == "FAILED",
            OzonFbsLabelBatch.generation == retry_generation,
        ).values(state="CREATING", generation=retry_generation + 1, tasks={}, missing_postings=[], updated_at=utc_now())
    generation = await session.scalar(claim.returning(OzonFbsLabelBatch.generation))
    await session.commit()

    if generation is not None:
        try:
            tasks = await seller.create_label_tasks(numbers)
        except ReleaseError as exc:
            rejected = str(exc) == "ozon_fbs_labels_create_rejected"
            await _save_state(session, key, generation, "CREATING", "FAILED" if rejected else "UNKNOWN")
            if rejected:
                return {"status": "FAILED", "generation": generation, "missing_postings": []}, {}
            raise
        await _save_state(session, key, generation, "CREATING", "ACTIVE", tasks=tasks)
    else:
        batch = await session.get(OzonFbsLabelBatch, key)
        if batch is None:
            raise ReleaseError("ozon_fbs_labels_unavailable")
        generation, state, started = batch.generation, batch.state, batch.updated_at
        tasks, missing = batch.tasks, batch.missing_postings
        await session.commit()
        if state == "CREATING" and utc_now() - started < CREATION_DEADLINE:
            return {"status": "PENDING", "generation": generation}, {}
        if state in {"CREATING", "UNKNOWN"}:
            raise ReleaseError("ozon_fbs_labels_create_unknown")
        if state == "FAILED":
            return {"status": "FAILED", "generation": generation, "missing_postings": missing}, {}

    status, missing, files = await _read_files(seller, tasks, numbers)
    if status == "FAILED":
        await _save_state(session, key, generation, "ACTIVE", status, missing_postings=missing)
    return {"status": status, "generation": generation, "missing_postings": missing}, files


def label_attachment(files: dict[str, bytes]) -> tuple[bytes, str, str]:
    if len(files) == 1:
        kind, pdf = next(iter(files.items()))
        return pdf, "application/pdf", f"{kind}.pdf"
    data = BytesIO()
    with ZipFile(data, mode="w", compression=ZIP_STORED) as archive:
        for kind, pdf in files.items():
            archive.writestr(f"{kind}.pdf", pdf)
    return data.getvalue(), "application/zip", "labels.zip"
