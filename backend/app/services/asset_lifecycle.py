"""Find and selectively remove media objects no longer referenced by business data."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import (
    Asset,
    BrandPreset,
    RenderTask,
    SkuArtifact,
    SkuProject,
    WorkspaceDocument,
    WorkflowRun,
    utc_now,
)
from app.services.storage import MEDIA_ROOT, object_storage_reachable

settings = get_settings()


@dataclass(frozen=True)
class OrphanObject:
    key: str
    storage: str
    url: str
    size: int
    modified_at: str | None


def _collect_strings(value: Any, output: set[str]) -> None:
    if isinstance(value, str):
        if value.startswith(("/media/", "http://", "https://")):
            output.add(value)
    elif isinstance(value, list):
        for item in value:
            _collect_strings(item, output)
    elif isinstance(value, dict):
        for item in value.values():
            _collect_strings(item, output)


def _object_key(url: str) -> str | None:
    if not url:
        return None
    if url.startswith("/media/"):
        name = Path(unquote(url)).name
        return f"media/{name}" if name else None
    parsed = urlparse(url)
    public = urlparse(settings.s3_public_base_url)
    prefix = public.path.rstrip("/") + "/"
    if (
        parsed.hostname
        and parsed.hostname == public.hostname
        and parsed.port == public.port
        and parsed.path.startswith(prefix)
    ):
        return unquote(parsed.path[len(prefix) :])
    return None


async def referenced_object_keys(session: AsyncSession) -> set[str]:
    urls: set[str] = set()
    for sku in (await session.execute(select(SkuProject))).scalars():
        _collect_strings(sku.source_images or [], urls)
        _collect_strings(sku.competitor_images or [], urls)
        _collect_strings(sku.cutout_image_url, urls)
    for brand in (await session.execute(select(BrandPreset))).scalars():
        _collect_strings(brand.moodboard_urls or [], urls)
    for task in (await session.execute(select(RenderTask))).scalars():
        _collect_strings(task.output_url, urls)
    for artifact in (await session.execute(select(SkuArtifact))).scalars():
        _collect_strings(artifact.url, urls)
    for asset in (await session.execute(select(Asset))).scalars():
        _collect_strings(asset.url, urls)
    for document in (await session.execute(select(WorkspaceDocument))).scalars():
        payload = document.payload or {}
        for section in ("brand_meta", "sku_meta", "asset_meta"):
            _collect_strings(payload.get(section) or {}, urls)
    for run in (await session.execute(select(WorkflowRun))).scalars():
        _collect_strings(run.trace_json or [], urls)
        _collect_strings(run.checkpoint_json or {}, urls)
    return {key for url in urls if (key := _object_key(url))}


async def find_orphan_objects(
    session: AsyncSession,
    *,
    older_than_hours: int = 24,
    key_prefix: str = "",
) -> list[OrphanObject]:
    referenced = await referenced_object_keys(session)
    cutoff = utc_now() - timedelta(hours=max(1, older_than_hours))
    orphans: list[OrphanObject] = []
    root = MEDIA_ROOT.resolve()
    if root.is_dir():
        for path in root.iterdir():
            if not path.is_file():
                continue
            resolved = path.resolve()
            if resolved.parent != root:
                continue
            key = f"media/{path.name}"
            modified = path.stat().st_mtime
            modified_at = __import__("datetime").datetime.fromtimestamp(
                modified, tz=timezone.utc
            )
            if (
                key in referenced
                or modified_at >= cutoff
                or (key_prefix and not key.startswith(key_prefix))
            ):
                continue
            orphans.append(
                OrphanObject(
                    key=key,
                    storage="local",
                    url=f"/media/{path.name}",
                    size=path.stat().st_size,
                    modified_at=modified_at.isoformat(),
                )
            )
    if object_storage_reachable():
        try:
            import aioboto3
            from botocore.config import Config

            session_s3 = aioboto3.Session()
            async with session_s3.client(
                "s3",
                endpoint_url=settings.s3_endpoint_url,
                aws_access_key_id=settings.s3_access_key,
                aws_secret_access_key=settings.s3_secret_key,
                region_name="us-east-1",
                config=Config(connect_timeout=2, read_timeout=10),
            ) as client:
                paginator = client.get_paginator("list_objects_v2")
                async for page in paginator.paginate(Bucket=settings.s3_bucket_name):
                    for item in page.get("Contents", []):
                        key = str(item.get("Key") or "")
                        modified = item.get("LastModified")
                        if (
                            not key
                            or key in referenced
                            or (key_prefix and not key.startswith(key_prefix))
                            or (modified is not None and modified >= cutoff)
                        ):
                            continue
                        orphans.append(
                            OrphanObject(
                                key=key,
                                storage="s3",
                                url=f"{settings.s3_public_base_url.rstrip('/')}/{key}",
                                size=int(item.get("Size") or 0),
                                modified_at=(
                                    modified.isoformat() if modified is not None else None
                                ),
                            )
                        )
        except Exception:
            pass
    return sorted(orphans, key=lambda item: (item.storage, item.key))


async def delete_orphan_objects(
    session: AsyncSession,
    *,
    older_than_hours: int = 24,
    key_prefix: str = "",
) -> dict[str, Any]:
    candidates = await find_orphan_objects(
        session,
        older_than_hours=older_than_hours,
        key_prefix=key_prefix,
    )
    deleted: list[str] = []
    errors: list[dict[str, str]] = []
    local_root = MEDIA_ROOT.resolve()
    local_keys = [
        item.key.removeprefix("media/")
        for item in candidates
        if item.storage == "local"
    ]
    for name in local_keys:
        path = (local_root / name).resolve()
        if path.parent != local_root or not path.is_file():
            continue
        try:
            path.unlink()
            deleted.append(f"media/{name}")
        except OSError as exc:
            errors.append({"key": f"media/{name}", "error": str(exc)})
    s3_keys = [item.key for item in candidates if item.storage == "s3"]
    if s3_keys and object_storage_reachable():
        try:
            import aioboto3
            from botocore.config import Config

            session_s3 = aioboto3.Session()
            async with session_s3.client(
                "s3",
                endpoint_url=settings.s3_endpoint_url,
                aws_access_key_id=settings.s3_access_key,
                aws_secret_access_key=settings.s3_secret_key,
                region_name="us-east-1",
                config=Config(connect_timeout=2, read_timeout=10),
            ) as client:
                for start in range(0, len(s3_keys), 1000):
                    batch = [
                        {"Key": key} for key in s3_keys[start : start + 1000]
                    ]
                    response = await client.delete_objects(
                        Bucket=settings.s3_bucket_name,
                        Delete={"Objects": batch, "Quiet": True},
                    )
                    for item in response.get("Deleted", []):
                        deleted.append(str(item.get("Key")))
                    for item in response.get("Errors", []):
                        errors.append(
                            {
                                "key": str(item.get("Key") or ""),
                                "error": str(item.get("Message") or "S3 delete failed"),
                            }
                        )
        except Exception as exc:
            errors.append({"key": "s3", "error": str(exc)})
    return {
        "scanned": len(candidates),
        "deleted": deleted,
        "deleted_count": len(deleted),
        "errors": errors,
        "older_than_hours": max(1, older_than_hours),
        "key_prefix": key_prefix,
    }
