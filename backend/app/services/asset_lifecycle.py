"""Find and selectively remove media objects no longer referenced by business data."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import (
    AIPatchEvent,
    Asset,
    AuditEvent,
    BrandPreset,
    CollectionJob,
    CommerceSnapshot,
    IntelReport,
    RenderTask,
    SkuArtifact,
    SkuProject,
    WorkspaceDocument,
    WorkflowRun,
    utc_now,
)
from app.services.storage import (
    MEDIA_PROXY_PREFIX,
    MEDIA_ROOT,
    WORKSPACE_OBJECT_PREFIX,
    managed_object_key,
    object_storage_reachable,
    workspace_object_prefix,
)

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
        if value.startswith(("/media/", MEDIA_PROXY_PREFIX, "http://", "https://")):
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
    return managed_object_key(url)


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
        _collect_strings(task.prompt_payload or {}, urls)
        _collect_strings(task.video_approval or {}, urls)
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


def _effective_s3_prefix(workspace_id: str | None, key_prefix: str) -> str | None:
    """将 S3 扫描前缀严格限定在当前工作区命名空间下，防止跨租户枚举或删除。"""
    cleaned = key_prefix.lstrip("/")
    if not workspace_id:
        return cleaned
    ws_prefix = workspace_object_prefix(workspace_id)
    if not cleaned:
        return ws_prefix
    if cleaned.startswith(ws_prefix):
        return cleaned
    if cleaned.startswith(WORKSPACE_OBJECT_PREFIX):
        return None
    return f"{ws_prefix}{cleaned}"


async def find_orphan_objects(
    session: AsyncSession,
    *,
    older_than_hours: int = 24,
    key_prefix: str = "",
    workspace_id: str | None = None,
) -> list[OrphanObject]:
    referenced = await referenced_object_keys(session)
    cutoff = utc_now() - timedelta(hours=max(1, older_than_hours))
    orphans: list[OrphanObject] = []
    # 当限定工作区时，仅默认工作区（或未限定时）允许扫描全局本地 MEDIA_ROOT；
    # 防止非默认租户管理员枚举/删除共享本地目录中的其他工作区历史文件。
    include_local = workspace_id is None or workspace_id == "workspace_default"
    root = MEDIA_ROOT.resolve()
    if include_local and root.is_dir():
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
    s3_prefix = _effective_s3_prefix(workspace_id, key_prefix)
    if s3_prefix is not None and object_storage_reachable():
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
                paginate_kwargs: dict[str, Any] = {"Bucket": settings.s3_bucket_name}
                if s3_prefix:
                    paginate_kwargs["Prefix"] = s3_prefix
                async for page in paginator.paginate(**paginate_kwargs):
                    for item in page.get("Contents", []):
                        key = str(item.get("Key") or "")
                        modified = item.get("LastModified")
                        if (
                            not key
                            or key in referenced
                            or (s3_prefix and not key.startswith(s3_prefix))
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
    workspace_id: str | None = None,
) -> dict[str, Any]:
    candidates = await find_orphan_objects(
        session,
        older_than_hours=older_than_hours,
        key_prefix=key_prefix,
        workspace_id=workspace_id,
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
                        Delete={"Objects": batch, "Quiet": False},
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


PRUNABLE_RETENTION_TARGETS = ("workflow_runs", "collection_jobs")
APPEND_ONLY_RETENTION_TARGETS = (
    "audit_events",
    "ai_patch_events",
    "commerce_snapshots",
)
TERMINAL_WORKFLOW_RUN_STATUSES = frozenset(
    {"COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"}
)
TERMINAL_COLLECTION_JOB_STATUSES = frozenset(
    {"SUCCEEDED", "FAILED", "CANCELLED"}
)


def _ensure_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def normalize_retention_targets(
    targets: Iterable[str] | None,
) -> list[str]:
    """Validate requested retention cleanup targets; fail closed on audit tables."""
    if targets is None:
        return list(PRUNABLE_RETENTION_TARGETS)
    normalized: list[str] = []
    for raw in targets:
        key = str(raw or "").strip()
        if not key:
            continue
        if key in APPEND_ONLY_RETENTION_TARGETS:
            raise ValueError(f"{key} 为追加式审计或不可变快照，禁止清理")
        if key not in PRUNABLE_RETENTION_TARGETS:
            raise ValueError(f"不支持的数据保留目标：{key}")
        if key not in normalized:
            normalized.append(key)
    if not normalized:
        raise ValueError("请至少选择一项可清理的历史记录类型")
    return normalized


def classify_retention_candidates(
    *,
    workflow_runs: Iterable[Any],
    collection_jobs: Iterable[Any],
    cutoff: datetime,
) -> dict[str, Any]:
    """Pure classifier separating expired terminal records from active/protected ones."""
    cutoff_utc = _ensure_utc(cutoff) or utc_now()
    run_list = list(workflow_runs)
    job_list = list(collection_jobs)

    protected_parent_run_ids = {
        str(parent_id)
        for run in run_list
        if str(getattr(run, "status", "")) not in TERMINAL_WORKFLOW_RUN_STATUSES
        and (parent_id := getattr(run, "resumed_from_run_id", None))
    }

    prunable_workflow_run_ids: list[str] = []
    active_workflow_runs = 0
    for run in run_list:
        status = str(getattr(run, "status", ""))
        if status not in TERMINAL_WORKFLOW_RUN_STATUSES:
            active_workflow_runs += 1
            continue
        run_id = str(getattr(run, "id", ""))
        if not run_id or run_id in protected_parent_run_ids or (getattr(run, "checkpoint_json", None) or {}).get("http_retry"):
            continue
        stamp = _ensure_utc(
            getattr(run, "finished_at", None) or getattr(run, "started_at", None)
        )
        if stamp is not None and stamp < cutoff_utc:
            prunable_workflow_run_ids.append(run_id)

    prunable_collection_job_ids: list[str] = []
    active_collection_jobs = 0
    for job in job_list:
        status = str(getattr(job, "status", ""))
        if status not in TERMINAL_COLLECTION_JOB_STATUSES:
            active_collection_jobs += 1
            continue
        job_id = str(getattr(job, "id", ""))
        if not job_id:
            continue
        stamp = _ensure_utc(
            getattr(job, "updated_at", None) or getattr(job, "created_at", None)
        )
        if stamp is not None and stamp < cutoff_utc:
            prunable_collection_job_ids.append(job_id)

    return {
        "prunable_workflow_run_ids": prunable_workflow_run_ids,
        "prunable_collection_job_ids": prunable_collection_job_ids,
        "active_workflow_runs": active_workflow_runs,
        "active_collection_jobs": active_collection_jobs,
        "total_workflow_runs": len(run_list),
        "total_collection_jobs": len(job_list),
    }


async def _workspace_count(
    session: AsyncSession, model: Any, workspace_id: str
) -> int:
    result = await session.execute(
        select(func.count()).select_from(model).where(model.workspace_id == workspace_id)
    )
    return int(result.scalar_one() or 0)


async def preview_data_retention(
    session: AsyncSession,
    *,
    workspace_id: str,
    older_than_days: int = 30,
) -> dict[str, Any]:
    days = max(1, min(3650, int(older_than_days)))
    cutoff = utc_now() - timedelta(days=days)
    runs = (
        await session.execute(
            select(WorkflowRun).where(WorkflowRun.workspace_id == workspace_id)
        )
    ).scalars()
    jobs = (
        await session.execute(
            select(CollectionJob).where(CollectionJob.workspace_id == workspace_id)
        )
    ).scalars()
    classified = classify_retention_candidates(
        workflow_runs=runs,
        collection_jobs=jobs,
        cutoff=cutoff,
    )
    audit_count = await _workspace_count(session, AuditEvent, workspace_id)
    ai_patch_count = await _workspace_count(session, AIPatchEvent, workspace_id)
    snapshot_count = await _workspace_count(session, CommerceSnapshot, workspace_id)
    report_count = await _workspace_count(session, IntelReport, workspace_id)
    prunable_runs = len(classified["prunable_workflow_run_ids"])
    prunable_jobs = len(classified["prunable_collection_job_ids"])
    return {
        "workspace_id": workspace_id,
        "older_than_days": days,
        "cutoff_at": cutoff.isoformat(),
        "prunable": {
            "workflow_runs": prunable_runs,
            "collection_jobs": prunable_jobs,
            "total": prunable_runs + prunable_jobs,
        },
        "totals": {
            "workflow_runs": classified["total_workflow_runs"],
            "collection_jobs": classified["total_collection_jobs"],
        },
        "protected": {
            "active_workflow_runs": classified["active_workflow_runs"],
            "active_collection_jobs": classified["active_collection_jobs"],
            "audit_events": audit_count,
            "ai_patch_events": ai_patch_count,
            "commerce_snapshots": snapshot_count,
            "intel_reports": report_count,
        },
    }


async def cleanup_expired_records(
    session: AsyncSession,
    *,
    workspace_id: str,
    older_than_days: int = 30,
    targets: Iterable[str] | None = None,
) -> dict[str, Any]:
    normalized_targets = normalize_retention_targets(targets)
    days = max(1, min(3650, int(older_than_days)))
    cutoff = utc_now() - timedelta(days=days)
    runs = (
        await session.execute(
            select(WorkflowRun).where(WorkflowRun.workspace_id == workspace_id)
        )
    ).scalars()
    jobs = (
        await session.execute(
            select(CollectionJob).where(CollectionJob.workspace_id == workspace_id)
        )
    ).scalars()
    classified = classify_retention_candidates(
        workflow_runs=runs,
        collection_jobs=jobs,
        cutoff=cutoff,
    )

    deleted_workflow_runs = 0
    deleted_collection_jobs = 0
    run_ids = classified["prunable_workflow_run_ids"]
    job_ids = classified["prunable_collection_job_ids"]

    if "workflow_runs" in normalized_targets and run_ids:
        await session.execute(
            update(WorkflowRun)
            .where(
                WorkflowRun.workspace_id == workspace_id,
                WorkflowRun.resumed_from_run_id.in_(run_ids),
            )
            .values(resumed_from_run_id=None)
        )
        await session.execute(
            delete(WorkflowRun).where(
                WorkflowRun.workspace_id == workspace_id,
                WorkflowRun.id.in_(run_ids),
            )
        )
        deleted_workflow_runs = len(run_ids)

    if "collection_jobs" in normalized_targets and job_ids:
        await session.execute(
            delete(CollectionJob).where(
                CollectionJob.workspace_id == workspace_id,
                CollectionJob.id.in_(job_ids),
            )
        )
        deleted_collection_jobs = len(job_ids)

    if deleted_workflow_runs or deleted_collection_jobs:
        await session.commit()

    return {
        "workspace_id": workspace_id,
        "older_than_days": days,
        "cutoff_at": cutoff.isoformat(),
        "targets": normalized_targets,
        "deleted": {
            "workflow_runs": deleted_workflow_runs,
            "collection_jobs": deleted_collection_jobs,
            "total": deleted_workflow_runs + deleted_collection_jobs,
        },
    }
