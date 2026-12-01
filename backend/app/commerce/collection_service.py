"""Read-only commerce collection jobs and validated operating snapshots."""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Protocol
from urllib.parse import urlparse

import httpx

from app.commerce.operating_contract import (
    CONTRACT_VERSION,
    attention_view,
    capability,
    collection_explicit_retry_allowed,
    failed_read_keeps_snapshot,
    gate_error_codes,
    listing_new_key_resend_allowed,
    notification_visibility,
    source_version_record,
)
from app.config import get_settings

JOB_QUEUED = "QUEUED"
JOB_RUNNING = "RUNNING"
JOB_SUCCEEDED = "SUCCEEDED"
JOB_FAILED = "FAILED"
JOB_UNKNOWN = "UNKNOWN"
JOB_CANCELLED = "CANCELLED"
TERMINAL_JOB_STATUSES = {
    JOB_SUCCEEDED,
    JOB_FAILED,
    JOB_UNKNOWN,
    JOB_CANCELLED,
}
SNAPSHOT_KINDS = {"sales", "inventory"}
LEGACY_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$")
CURRENCY_PATTERN = re.compile(r"^[A-Z]{3}$")


class CollectionError(ValueError):
    """Stable commerce collection error."""


def canonical(value: Any) -> str:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _text(value: str, code: str, max_length: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > max_length:
        raise CollectionError(code)
    return value.strip()


def _time(value: Any, code: str) -> datetime:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError as exc:
            raise CollectionError(code) from exc
    else:
        raise CollectionError(code)
    if parsed.tzinfo is None:
        raise CollectionError(code)
    return parsed.astimezone(timezone.utc)


def _int(value: Any, code: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise CollectionError(code)
    if value < minimum:
        raise CollectionError(code)
    return value


def _money(value: Any, code: str) -> str:
    if isinstance(value, bool):
        raise CollectionError(code)
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise CollectionError(code) from exc
    if not amount.is_finite() or amount < 0:
        raise CollectionError(code)
    return str(amount.quantize(Decimal("0.01")))


def _rows(payload: dict[str, Any], kind: str) -> list[dict[str, Any]]:
    rows = payload.get("rows")
    if not isinstance(rows, list):
        raise CollectionError(f"{kind}_snapshot_rows_required")
    if len(rows) > 10_000:
        raise CollectionError(f"{kind}_snapshot_rows_too_many")
    seen: set[str] = set()
    clean: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            raise CollectionError(f"{kind}_snapshot_row_invalid")
        sku = _text(row.get("sku"), f"{kind}_snapshot_sku_required", 160)
        if sku in seen:
            raise CollectionError(f"{kind}_snapshot_duplicate_sku")
        seen.add(sku)
        if kind == "sales":
            clean.append(
                {
                    "sku": sku,
                    "units": _int(
                        row.get("units"), "sales_snapshot_units_invalid"
                    ),
                    "orders": _int(
                        row.get("orders"), "sales_snapshot_orders_invalid"
                    ),
                    "gross_revenue": _money(
                        row.get("gross_revenue"),
                        "sales_snapshot_revenue_invalid",
                    ),
                    "refunds": _money(
                        row.get("refunds", 0), "sales_snapshot_refunds_invalid"
                    ),
                }
            )
        else:
            clean.append(
                {
                    "sku": sku,
                    "available": _int(
                        row.get("available"), "inventory_snapshot_available_invalid"
                    ),
                    "inbound": _int(
                        row.get("inbound", 0), "inventory_snapshot_inbound_invalid"
                    ),
                    "reserved": _int(
                        row.get("reserved", 0), "inventory_snapshot_reserved_invalid"
                    ),
                }
            )
    return clean


def validate_snapshot(kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    if kind not in SNAPSHOT_KINDS:
        raise CollectionError("collection_kind_invalid")
    if not isinstance(payload, dict):
        raise CollectionError(f"{kind}_snapshot_payload_invalid")
    rows = _rows(payload, kind)
    result: dict[str, Any] = {"rows": rows}
    if kind == "sales":
        currency = str(payload.get("currency") or "").upper()
        if not CURRENCY_PATTERN.fullmatch(currency):
            raise CollectionError("sales_snapshot_currency_invalid")
        start = _time(payload.get("period_start"), "sales_snapshot_period_invalid")
        end = _time(payload.get("period_end"), "sales_snapshot_period_invalid")
        if end < start:
            raise CollectionError("sales_snapshot_period_invalid")
        result.update(
            currency=currency,
            period_start=start.isoformat(),
            period_end=end.isoformat(),
        )
    else:
        result["warehouse"] = str(payload.get("warehouse") or "").strip()[:160]
    return result


@dataclass
class CollectionJob:
    id: str
    workspace_id: str
    platform: str
    store_ref: str
    kind: str
    status: str
    idempotency_key: str
    operation_sha256: str
    requested_by: str
    attempts: int = 0
    max_attempts: int = 2
    cancel_requested_at: datetime | None = None
    lease_expires_at: datetime | None = None
    heartbeat_at: datetime | None = None
    error_code: str = ""
    progress: dict[str, Any] = field(default_factory=dict)
    result: dict[str, Any] = field(default_factory=dict)
    retry_of: str | None = None
    created_at: datetime = field(default_factory=utc_now)
    updated_at: datetime = field(default_factory=utc_now)

    def public(self) -> dict[str, Any]:
        value = asdict(self)
        if (
            self.status == JOB_RUNNING
            and self.lease_expires_at
            and self.lease_expires_at <= utc_now()
        ):
            value["status"] = JOB_UNKNOWN
            value["error_code"] = "collection_worker_interrupted"
        value["automatic_retry"] = False
        value["marketplace_writes"] = False
        value["attention"] = attention_view(None)
        flags = capability(
            configured=False,
            authorized=False,
            read_success=value["status"] == JOB_SUCCEEDED,
            write_allowed=False,
            message_delivered=False,
        )
        value["contract"] = {
            "version": CONTRACT_VERSION,
            "unknown_actions": {
                "collection_explicit_retry_allowed": collection_explicit_retry_allowed(
                    JOB_UNKNOWN
                ),
                "listing_new_key_resend_allowed": listing_new_key_resend_allowed(
                    JOB_UNKNOWN, new_idempotency_key=True
                ),
            },
            "explicit_retry_creates_new_job": True,
            "capability": flags,
            "gate_errors": gate_error_codes(flags),
            "notification": notification_visibility(
                failure_visible=value["status"] in {JOB_FAILED, JOB_UNKNOWN}
            ),
        }
        return value


@dataclass
class Snapshot:
    id: str
    workspace_id: str
    platform: str
    store_ref: str
    kind: str
    observed_at: datetime
    source_ref: str
    source_sha256: str
    payload: dict[str, Any]
    created_by: str
    created_at: datetime = field(default_factory=utc_now)

    def public(self) -> dict[str, Any]:
        value = asdict(self)
        value["row_identity_kind"] = "platform_sku"
        value["source_version"] = source_version_record(
            self.source_ref,
            self.source_sha256,
            self.observed_at,
        )
        return value


@dataclass(frozen=True)
class CollectionResult:
    observed_at: datetime
    payload: dict[str, Any]
    source_ref: str = ""


class SnapshotStore(Protocol):
    async def create_job(self, job: CollectionJob) -> bool: ...
    async def find_job_by_idempotency(
        self, workspace_id: str, idempotency_key: str
    ) -> CollectionJob | None: ...
    async def get_job(self, workspace_id: str, job_id: str) -> CollectionJob | None: ...
    async def list_jobs(self, workspace_id: str, limit: int = 50) -> list[CollectionJob]: ...
    async def update_job(
        self,
        job: CollectionJob,
        *,
        expected_statuses: set[str],
        expected_cancel: bool | None = None,
    ) -> bool: ...
    async def claim_job(self, job_id: str, lease_seconds: int) -> CollectionJob | None: ...
    async def complete_job(
        self, job: CollectionJob, snapshot: Snapshot
    ) -> bool: ...
    async def latest_snapshot(
        self, workspace_id: str, platform: str, store_ref: str, kind: str
    ) -> Snapshot | None: ...
    async def recover_stale(self, workspace_id: str | None = None) -> int: ...
    async def queued_job_ids(self, limit: int = 100) -> list[str]: ...


class MemorySnapshotStore:
    def __init__(self) -> None:
        self.jobs: dict[tuple[str, str], CollectionJob] = {}
        self.keys: dict[tuple[str, str], str] = {}
        self.snapshots: list[Snapshot] = []

    async def create_job(self, job: CollectionJob) -> bool:
        key = (job.workspace_id, job.idempotency_key)
        if key in self.keys:
            return False
        self.keys[key] = job.id
        self.jobs[(job.workspace_id, job.id)] = job
        return True

    async def get_job(self, workspace_id: str, job_id: str) -> CollectionJob | None:
        return self.jobs.get((workspace_id, job_id))

    async def find_job_by_idempotency(
        self, workspace_id: str, idempotency_key: str
    ) -> CollectionJob | None:
        job_id = self.keys.get((workspace_id, idempotency_key))
        return self.jobs.get((workspace_id, job_id)) if job_id else None

    async def list_jobs(self, workspace_id: str, limit: int = 50) -> list[CollectionJob]:
        values = [job for (ws, _), job in self.jobs.items() if ws == workspace_id]
        return sorted(values, key=lambda item: item.created_at, reverse=True)[:limit]

    async def update_job(
        self,
        job: CollectionJob,
        *,
        expected_statuses: set[str],
        expected_cancel: bool | None = None,
    ) -> bool:
        current = self.jobs.get((job.workspace_id, job.id))
        if current is None or current.status not in expected_statuses:
            return False
        if expected_cancel is not None and bool(current.cancel_requested_at) != expected_cancel:
            return False
        job.updated_at = utc_now()
        self.jobs[(job.workspace_id, job.id)] = job
        return True

    async def claim_job(self, job_id: str, lease_seconds: int) -> CollectionJob | None:
        current = next(
            (job for (_, rid), job in self.jobs.items() if rid == job_id),
            None,
        )
        if current is None or current.status != JOB_QUEUED:
            return None
        now = utc_now()
        current.status = JOB_RUNNING
        current.attempts += 1
        current.heartbeat_at = now
        current.lease_expires_at = now + timedelta(seconds=lease_seconds)
        current.updated_at = now
        return current

    async def complete_job(self, job: CollectionJob, snapshot: Snapshot) -> bool:
        current = self.jobs.get((job.workspace_id, job.id))
        if current is None or current.status != JOB_RUNNING:
            return False
        snapshot_id = snapshot.id
        self.snapshots.append(snapshot)
        job.result = {"snapshot_id": snapshot_id}
        job.progress = {"percent": 100, "stage": "completed"}
        job.updated_at = utc_now()
        self.jobs[(job.workspace_id, job.id)] = job
        return True

    async def latest_snapshot(
        self, workspace_id: str, platform: str, store_ref: str, kind: str
    ) -> Snapshot | None:
        values = [
            item
            for item in self.snapshots
            if item.workspace_id == workspace_id
            and item.platform == platform
            and item.store_ref == store_ref
            and item.kind == kind
        ]
        return max(values, key=lambda item: item.observed_at) if values else None

    async def recover_stale(self, workspace_id: str | None = None) -> int:
        count = 0
        now = utc_now()
        for (ws, _), job in self.jobs.items():
            if workspace_id and ws != workspace_id:
                continue
            if (
                job.status == JOB_RUNNING
                and job.lease_expires_at
                and job.lease_expires_at <= now
            ):
                job.status = JOB_UNKNOWN
                job.error_code = "collection_worker_interrupted"
                job.updated_at = now
                count += 1
        return count

    async def queued_job_ids(self, limit: int = 100) -> list[str]:
        return [
            job.id
            for job in sorted(
                self.jobs.values(), key=lambda item: item.created_at
            )
            if job.status == JOB_QUEUED
        ][:limit]


class Collector(Protocol):
    async def collect(
        self, job: CollectionJob, *, idempotency_key: str
    ) -> CollectionResult: ...


class UnavailableCollector:
    async def collect(self, job: CollectionJob, *, idempotency_key: str) -> CollectionResult:
        raise CollectionError("commerce_data_gateway_not_configured")


class HTTPCollector:
    def __init__(self, url: str, token: str, timeout_seconds: float = 45.0) -> None:
        if urlparse(url).scheme != "https":
            raise CollectionError("commerce_data_gateway_https_required")
        self.url = url
        self.token = token
        self.timeout_seconds = timeout_seconds

    async def collect(self, job: CollectionJob, *, idempotency_key: str) -> CollectionResult:
        headers = {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotency_key,
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            response = await client.post(
                self.url,
                headers=headers,
                json={
                    "platform": job.platform,
                    "store_ref": job.store_ref,
                    "kind": job.kind,
                    "idempotency_key": idempotency_key,
                },
            )
            response.raise_for_status()
            body = response.json()
        if not isinstance(body, dict):
            raise CollectionError("commerce_data_gateway_response_invalid")
        observed_at = _time(
            body.get("observed_at"), "commerce_snapshot_observed_at_invalid"
        )
        source_ref = body.get("source_ref", "")
        if not isinstance(source_ref, str) or len(source_ref) > 500:
            raise CollectionError("commerce_data_gateway_source_ref_invalid")
        payload = body.get("payload")
        return CollectionResult(
            observed_at=observed_at,
            payload=validate_snapshot(job.kind, payload),
            source_ref=source_ref,
        )


def configured_collector() -> Collector:
    settings = get_settings()
    url = str(getattr(settings, "commerce_data_gateway_url", "") or "").strip()
    if url:
        return HTTPCollector(
            url,
            str(getattr(settings, "commerce_data_gateway_token", "") or "").strip(),
            float(getattr(settings, "commerce_data_gateway_timeout_seconds", 45)),
        )
    if settings.app_env.strip().lower() == "production":
        return UnavailableCollector()
    return UnavailableCollector()


class CollectionService:
    def __init__(
        self,
        store: SnapshotStore,
        collector: Collector | None = None,
        *,
        lease_seconds: int = 300,
    ) -> None:
        self.store = store
        self.collector = collector or configured_collector()
        self.lease_seconds = lease_seconds

    async def _job(self, workspace_id: str, job_id: str) -> CollectionJob:
        job = await self.store.get_job(workspace_id, job_id)
        if job is None:
            raise CollectionError("collection_job_not_found")
        return job

    async def create(
        self,
        *,
        workspace_id: str,
        requested_by: str,
        platform: str,
        store_ref: str,
        kind: str,
        idempotency_key: str,
        retry_of: str | None = None,
    ) -> CollectionJob:
        workspace_id = _text(workspace_id, "workspace_required", 64)
        requested_by = _text(requested_by, "actor_required", 64)
        platform = _text(platform, "collection_platform_invalid", 32).lower()
        store_ref = _text(store_ref, "collection_store_ref_invalid", 120)
        kind = _text(kind, "collection_kind_invalid", 20).lower()
        if kind not in SNAPSHOT_KINDS:
            raise CollectionError("collection_kind_invalid")
        if not LEGACY_ID_PATTERN.fullmatch(idempotency_key):
            raise CollectionError("invalid_idempotency_key")
        operation_sha = digest(
            [
                "collection",
                workspace_id,
                requested_by,
                platform,
                store_ref,
                kind,
                retry_of or "",
            ]
        )
        existing = await self.store.find_job_by_idempotency(
            workspace_id, idempotency_key
        )
        if existing:
            if existing.operation_sha256 != operation_sha:
                raise CollectionError("collection_idempotency_conflict")
            return existing
        if retry_of:
            original = await self._job(workspace_id, retry_of)
            if not collection_explicit_retry_allowed(original.status):
                raise CollectionError("collection_retry_state_invalid")
            if (
                original.platform != platform
                or original.store_ref != store_ref
                or original.kind != kind
            ):
                raise CollectionError("collection_retry_scope_mismatch")
        job = CollectionJob(
            id=str(uuid.uuid4()),
            workspace_id=workspace_id,
            platform=platform,
            store_ref=store_ref,
            kind=kind,
            status=JOB_QUEUED,
            idempotency_key=idempotency_key,
            operation_sha256=operation_sha,
            requested_by=requested_by,
            retry_of=retry_of,
            progress={"percent": 0, "stage": "queued"},
        )
        if not await self.store.create_job(job):
            existing = await self.store.find_job_by_idempotency(
                workspace_id, idempotency_key
            )
            if existing and existing.operation_sha256 == operation_sha:
                return existing
            raise CollectionError("collection_idempotency_conflict")
        return job

    async def get(self, workspace_id: str, job_id: str) -> CollectionJob:
        return await self._job(workspace_id, job_id)

    async def list(self, workspace_id: str, limit: int = 50) -> list[CollectionJob]:
        if limit < 1 or limit > 100:
            raise CollectionError("collection_page_invalid")
        return await self.store.list_jobs(workspace_id, limit)

    async def cancel(
        self,
        workspace_id: str,
        job_id: str,
        *,
        actor_id: str,
        idempotency_key: str,
    ) -> CollectionJob:
        _text(actor_id, "actor_required", 64)
        if not LEGACY_ID_PATTERN.fullmatch(idempotency_key):
            raise CollectionError("invalid_idempotency_key")
        job = await self._job(workspace_id, job_id)
        if job.status in TERMINAL_JOB_STATUSES:
            return job
        now = utc_now()
        if job.status == JOB_QUEUED:
            updated = replace(
                job,
                status=JOB_CANCELLED,
                cancel_requested_at=now,
                progress={"percent": 0, "stage": "cancelled"},
            )
            expected = {JOB_QUEUED}
        else:
            updated = replace(job, cancel_requested_at=now)
            expected = {JOB_RUNNING}
            updated.progress = {
                **job.progress,
                "stage": "cancel_requested",
            }
        if not await self.store.update_job(
            updated, expected_statuses=expected, expected_cancel=False
        ):
            current = await self._job(workspace_id, job_id)
            if current.status in TERMINAL_JOB_STATUSES or current.cancel_requested_at:
                return current
            raise CollectionError("collection_job_conflict")
        return updated

    async def retry(
        self,
        workspace_id: str,
        job_id: str,
        *,
        actor_id: str,
        idempotency_key: str,
    ) -> CollectionJob:
        original = await self._job(workspace_id, job_id)
        return await self.create(
            workspace_id=workspace_id,
            requested_by=actor_id,
            platform=original.platform,
            store_ref=original.store_ref,
            kind=original.kind,
            idempotency_key=idempotency_key,
            retry_of=original.id,
        )

    async def claim(self, job_id: str) -> CollectionJob | None:
        return await self.store.claim_job(job_id, self.lease_seconds)

    async def _keep_snapshot_on_failed_read(
        self,
        job: CollectionJob,
        *,
        status: str,
        error_code: str,
        stage: str,
    ) -> CollectionJob:
        """读失败只改任务状态。已有快照原样留下，不写新快照。

        这是快照保护。证据翻页失败由 ``failed_page_keeps_evidence`` 单独处理，
        不会走到这里。
        """
        previous = await self.store.latest_snapshot(
            job.workspace_id, job.platform, job.store_ref, job.kind
        )
        kept = failed_read_keeps_snapshot(previous, read_ok=False)
        updated = replace(
            job,
            status=status,
            error_code=error_code,
            progress={"percent": 0, "stage": stage},
            result={
                "snapshot_protection": kept["code"],
                "snapshot_overwrite": kept["overwrite"],
                "snapshot_id": previous.id if previous is not None else "",
            },
        )
        await self.store.update_job(
            updated,
            expected_statuses={JOB_RUNNING},
            expected_cancel=False,
        )
        return updated

    async def execute_claimed(self, job: CollectionJob) -> CollectionJob:
        if job.status != JOB_RUNNING:
            raise CollectionError("collection_job_not_claimed")
        if job.cancel_requested_at:
            updated = replace(
                job,
                status=JOB_CANCELLED,
                progress={"percent": 0, "stage": "cancelled"},
            )
            await self.store.update_job(
                updated,
                expected_statuses={JOB_RUNNING},
                expected_cancel=True,
            )
            return updated
        try:
            result = await self.collector.collect(
                job, idempotency_key=job.idempotency_key
            )
            payload = validate_snapshot(job.kind, result.payload)
        except CollectionError as exc:
            code = str(exc)
            before_dispatch = code in {
                "commerce_data_gateway_not_configured",
                "commerce_data_gateway_https_required",
            }
            return await self._keep_snapshot_on_failed_read(
                job,
                status=JOB_FAILED if before_dispatch else JOB_UNKNOWN,
                error_code=code,
                stage="not_dispatched" if before_dispatch else "outcome_unknown",
            )
        except Exception:
            return await self._keep_snapshot_on_failed_read(
                job,
                status=JOB_UNKNOWN,
                error_code="collection_outcome_unknown",
                stage="outcome_unknown",
            )

        current = await self.store.get_job(job.workspace_id, job.id)
        if current and current.cancel_requested_at:
            updated = replace(
                current,
                status=JOB_CANCELLED,
                progress={"percent": 0, "stage": "cancelled_after_read"},
            )
            await self.store.update_job(
                updated,
                expected_statuses={JOB_RUNNING},
                expected_cancel=True,
            )
            return updated

        snapshot_id = str(uuid.uuid4())
        snapshot = Snapshot(
            id=snapshot_id,
            workspace_id=job.workspace_id,
            platform=job.platform,
            store_ref=job.store_ref,
            kind=job.kind,
            observed_at=result.observed_at,
            source_ref=result.source_ref,
            source_sha256=digest(payload),
            payload=payload,
            created_by=job.requested_by,
        )
        completed = replace(
            job,
            status=JOB_SUCCEEDED,
            error_code="",
            result={"snapshot_id": snapshot_id},
            progress={"percent": 100, "stage": "completed"},
        )
        if not await self.store.complete_job(completed, snapshot):
            raise CollectionError("collection_job_conflict")
        return completed

    async def recover_stale(self, workspace_id: str | None = None) -> int:
        return await self.store.recover_stale(workspace_id)


def _period_days(start: str, end: str) -> Decimal:
    delta = _time(end, "sales_snapshot_period_invalid") - _time(
        start, "sales_snapshot_period_invalid"
    )
    return max(Decimal(1), Decimal(delta.total_seconds()) / Decimal(86400))


def build_operating_overview(
    sales: Snapshot | None,
    inventory: Snapshot | None,
    *,
    now: datetime | None = None,
    stale_after_hours: int = 24,
) -> dict[str, Any]:
    missing: list[str] = []
    if sales is None:
        missing.append("sales_snapshot")
    if inventory is None:
        missing.append("inventory_snapshot")
    observations = [item.observed_at for item in (sales, inventory) if item]
    current = now or utc_now()
    stale = any(
        (current - observed).total_seconds() > stale_after_hours * 3600
        for observed in observations
    )
    if missing or stale:
        return _annotate_overview(
            {
                "status": "HOLD",
                "missing": missing,
                "stale": stale,
                "marketplace_writes": False,
                "review_required": True,
                "data_source": "authorized_store_snapshots",
            },
            sales,
            inventory,
        )
    assert sales is not None and inventory is not None
    sales_rows = {row["sku"]: row for row in sales.payload["rows"]}
    inventory_rows = {row["sku"]: row for row in inventory.payload["rows"]}
    days = _period_days(sales.payload["period_start"], sales.payload["period_end"])
    total_gross = sum(
        (Decimal(row["gross_revenue"]) for row in sales_rows.values()),
        Decimal(0),
    )
    total_refunds = sum(
        (Decimal(row["refunds"]) for row in sales_rows.values()),
        Decimal(0),
    )
    total_units = sum(row["units"] for row in sales_rows.values())
    total_orders = sum(row["orders"] for row in sales_rows.values())
    items: list[dict[str, Any]] = []
    for sku in sorted(set(sales_rows) | set(inventory_rows)):
        sale = sales_rows.get(sku, {})
        stock = inventory_rows.get(sku, {})
        units = int(sale.get("units", 0))
        available = int(stock.get("available", 0))
        velocity = Decimal(units) / days
        cover = (Decimal(available) / velocity) if velocity > 0 else None
        if sku not in inventory_rows or sku not in sales_rows:
            state = "INCOMPLETE"
        elif available <= 0:
            state = "OUT_OF_STOCK"
        elif cover is not None and cover < Decimal(7):
            state = "LOW_COVER"
        else:
            state = "HEALTHY"
        items.append(
            {
                "sku": sku,
                "units": units,
                "orders": int(sale.get("orders", 0)),
                "gross_revenue": str(sale.get("gross_revenue", "0.00")),
                "refunds": str(sale.get("refunds", "0.00")),
                "available": available,
                "inbound": int(stock.get("inbound", 0)),
                "reserved": int(stock.get("reserved", 0)),
                "velocity_per_day": float(velocity.quantize(Decimal("0.0001"))),
                "days_of_cover": (
                    float(cover.quantize(Decimal("0.01"))) if cover is not None else None
                ),
                "stock_state": state,
                "identity_kind": "platform_sku",
            }
        )
    report = {
        "status": "READY",
        "missing": [],
        "stale": False,
        "review_required": True,
        "marketplace_writes": False,
        "data_source": "authorized_store_snapshots",
        "currency": sales.payload["currency"],
        "period_start": sales.payload["period_start"],
        "period_end": sales.payload["period_end"],
        "sales_observed_at": sales.observed_at,
        "inventory_observed_at": inventory.observed_at,
        "totals": {
            "gross_revenue": str(total_gross.quantize(Decimal("0.01"))),
            "refunds": str(total_refunds.quantize(Decimal("0.01"))),
            "net_revenue": str(
                (total_gross - total_refunds).quantize(Decimal("0.01"))
            ),
            "units": total_units,
            "orders": total_orders,
        },
        "items": items,
        "assumptions": [
            "销售额和库存只来自已授权店铺快照，不用于推断未提供的成本或利润。",
            "可覆盖天数按观察期销量外推；库存为零直接标记缺货。",
            "低于 7 天覆盖仅用于提示复核，不自动采购或修改平台库存。",
        ],
    }
    return _annotate_overview(report, sales, inventory)


def _annotate_overview(
    report: dict[str, Any],
    sales: Snapshot | None,
    inventory: Snapshot | None,
) -> dict[str, Any]:
    """快照标签不是授权记录。读成功只在概览 READY 时为真。"""
    sources: dict[str, Any] = {}
    extra: list[str] = []
    for name, snap in (("sales", sales), ("inventory", inventory)):
        if snap is None:
            continue
        record = source_version_record(
            snap.source_ref, snap.source_sha256, snap.observed_at
        )
        sources[name] = record
        if record["status"] == "HOLD":
            extra.extend(f"{name}_{item}" for item in record["missing"])
    if extra:
        report = {
            **report,
            "status": "HOLD",
            "missing": [*report.get("missing", []), *extra],
            "marketplace_writes": False,
            "review_required": True,
        }
    flags = capability(
        configured=False,
        authorized=False,
        read_success=report["status"] == "READY",
        write_allowed=False,
        message_delivered=False,
    )
    report["contract"] = {
        "version": CONTRACT_VERSION,
        "row_identity_kind": "platform_sku",
        "sources": sources,
        "authorization_record": False,
        "capability": flags,
        "gate_errors": gate_error_codes(flags),
        "protections": {
            "snapshot": "read_failed_snapshot_kept",
            "evidence_page": "pagination_failed_evidence_kept",
        },
        "notification": notification_visibility(
            failure_visible=report["status"] == "HOLD"
        ),
        "automatic_resend": False,
    }
    return report
