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

from app.commerce import operations
from app.commerce.collection_scope import CollectionScope, parse_collection_scopes
from app.config import get_settings, usable_secret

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
SKU_NAMESPACES = {"seller_offer_id", "platform_sku"}
LEGACY_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$")
CURRENCY_PATTERN = re.compile(r"^[A-Z]{3}$")


class CollectionError(ValueError):
    """Stable commerce collection error."""


SNAPSHOT_TIME_ERRORS = frozenset({
    "commerce_snapshot_observed_at_invalid",
    "commerce_snapshot_observed_at_future",
    "sales_snapshot_period_invalid",
    "sales_snapshot_period_after_observation",
})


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
    try:
        return parsed.astimezone(timezone.utc)
    except (OverflowError, ValueError) as exc:
        raise CollectionError(code) from exc


def _validate_observation_time(
    kind: str, payload: dict[str, Any], observed_at: datetime, latest_possible: datetime,
) -> datetime:
    observed = _time(observed_at, "commerce_snapshot_observed_at_invalid")
    if observed > latest_possible:
        raise CollectionError("commerce_snapshot_observed_at_future")
    if kind == "sales":
        start = _time(payload.get("period_start"), "sales_snapshot_period_invalid")
        end = _time(payload.get("period_end"), "sales_snapshot_period_invalid")
        if end < start:
            raise CollectionError("sales_snapshot_period_invalid")
        if end > observed:
            raise CollectionError("sales_snapshot_period_after_observation")
    return observed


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
    if "sku_namespace" in payload:
        namespace = payload["sku_namespace"]
        if not isinstance(namespace, str) or namespace not in SKU_NAMESPACES:
            raise CollectionError("commerce_snapshot_sku_namespace_invalid")
        result["sku_namespace"] = namespace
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
        return asdict(self)

    def verified_observed_at(self, now: datetime) -> datetime:
        return _validate_observation_time(self.kind, self.payload, self.observed_at, min(now, self.created_at))


@dataclass(frozen=True)
class CollectionResult:
    observed_at: datetime
    payload: dict[str, Any]
    source_ref: str
    gateway_scope: dict[str, str] | None = None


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
        now = utc_now()

        def rank(item: Snapshot):
            try:
                observed = item.verified_observed_at(now)
            except CollectionError:
                return False, item.created_at, item.created_at, item.id
            return True, observed, item.created_at, item.id

        return max(values, key=rank, default=None)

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
    def __init__(self, reason: str = "commerce_data_gateway_not_configured") -> None:
        self.reason = reason

    def require_scope(self, scope: CollectionScope) -> None:
        raise CollectionError(self.reason)

    async def collect(self, job: CollectionJob, *, idempotency_key: str) -> CollectionResult:
        raise CollectionError(self.reason)


class HTTPCollector:
    def __init__(
        self,
        url: str,
        token: str,
        scopes: tuple[CollectionScope, ...],
        timeout_seconds: float = 45.0,
    ) -> None:
        try:
            parsed_url = urlparse(url)
            https_url = parsed_url.scheme == "https" and parsed_url.hostname and not parsed_url.username
        except ValueError:
            https_url = False
        if not https_url:
            raise CollectionError("commerce_data_gateway_https_required")
        self.url = url
        self.token = token
        self.scopes = frozenset(scopes)
        self.timeout_seconds = timeout_seconds

    def require_scope(self, scope: CollectionScope) -> None:
        if scope not in self.scopes:
            raise CollectionError("collection_store_not_authorized")

    async def collect(self, job: CollectionJob, *, idempotency_key: str) -> CollectionResult:
        scope = CollectionScope(job.workspace_id, job.platform, job.store_ref)
        self.require_scope(scope)
        identity = scope.gateway_identity(job.kind)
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
                json={**identity, "idempotency_key": idempotency_key},
            )
            response.raise_for_status()
            body = response.json()
        if not isinstance(body, dict):
            raise CollectionError("commerce_data_gateway_response_invalid")
        if body.get("scope") != identity:
            raise CollectionError("commerce_data_gateway_scope_mismatch")
        observed_at = _time(
            body.get("observed_at"), "commerce_snapshot_observed_at_invalid"
        )
        source_ref = _text(
            body.get("source_ref"), "commerce_data_gateway_source_ref_invalid", 500
        )
        payload = body.get("payload")
        return CollectionResult(
            observed_at=observed_at,
            payload=validate_snapshot(job.kind, payload),
            source_ref=source_ref,
            gateway_scope=identity,
        )


def authorized_collection_stores(workspace_id: str) -> tuple[CollectionScope, ...]:
    try:
        scopes = parse_collection_scopes(get_settings().commerce_data_gateway_scopes)
    except ValueError:
        return ()
    return tuple(scope for scope in scopes if scope.workspace_id == workspace_id)


def configured_collector() -> Collector:
    settings = get_settings()
    url = str(getattr(settings, "commerce_data_gateway_url", "") or "").strip()
    token = settings.commerce_data_gateway_token.strip()
    if not url or not usable_secret(token):
        return UnavailableCollector()
    try:
        scopes = parse_collection_scopes(settings.commerce_data_gateway_scopes)
    except ValueError:
        return UnavailableCollector("commerce_data_gateway_scopes_invalid")
    if not scopes:
        return UnavailableCollector("commerce_data_gateway_scopes_invalid")
    try:
        return HTTPCollector(url, token, scopes, settings.commerce_data_gateway_timeout_seconds)
    except CollectionError as exc:
        return UnavailableCollector(str(exc))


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
        if isinstance(self.collector, (HTTPCollector, UnavailableCollector)):
            self.collector.require_scope(CollectionScope(workspace_id, platform, store_ref))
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
            effective_status = original.public()["status"]
            if effective_status not in {JOB_FAILED, JOB_UNKNOWN, JOB_CANCELLED}:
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
            source_ref = _text(
                result.source_ref, "commerce_data_gateway_source_ref_invalid", 500
            )
            payload = validate_snapshot(job.kind, result.payload)
            received_at = utc_now()
            observed_at = _validate_observation_time(job.kind, payload, result.observed_at, received_at)
            if result.gateway_scope is not None:
                payload["gateway_scope"] = result.gateway_scope
        except CollectionError as exc:
            code = str(exc)
            before_dispatch = code in {
                "commerce_data_gateway_not_configured",
                "commerce_data_gateway_https_required",
                "commerce_data_gateway_scopes_invalid",
                "collection_store_not_authorized",
            }
            updated = replace(
                job,
                status=JOB_FAILED if before_dispatch else JOB_UNKNOWN,
                error_code=code,
                progress={
                    "percent": 0,
                    "stage": "not_dispatched" if before_dispatch else "outcome_unknown",
                },
            )
            saved = await self.store.update_job(
                updated,
                expected_statuses={JOB_RUNNING},
                expected_cancel=False,
            )
            if not saved:
                current = await self.store.get_job(job.workspace_id, job.id)
                if current and current.cancel_requested_at:
                    cancelled = replace(
                        current,
                        status=JOB_CANCELLED,
                        error_code=code,
                        progress={"percent": 0, "stage": "cancelled_during_error"},
                    )
                    await self.store.update_job(
                        cancelled,
                        expected_statuses={JOB_RUNNING},
                        expected_cancel=True,
                    )
                    return cancelled
            return updated
        except Exception:
            updated = replace(
                job,
                status=JOB_UNKNOWN,
                error_code="collection_outcome_unknown",
                progress={"percent": 0, "stage": "outcome_unknown"},
            )
            saved = await self.store.update_job(
                updated,
                expected_statuses={JOB_RUNNING},
                expected_cancel=False,
            )
            if not saved:
                current = await self.store.get_job(job.workspace_id, job.id)
                if current and current.cancel_requested_at:
                    cancelled = replace(
                        current,
                        status=JOB_CANCELLED,
                        error_code="collection_outcome_unknown",
                        progress={"percent": 0, "stage": "cancelled_during_error"},
                    )
                    await self.store.update_job(
                        cancelled,
                        expected_statuses={JOB_RUNNING},
                        expected_cancel=True,
                    )
                    return cancelled
            return updated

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
            observed_at=observed_at,
            source_ref=source_ref,
            source_sha256=digest(payload),
            payload=payload,
            created_by=job.requested_by,
            created_at=received_at,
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
    require_gateway_scope: bool = False,
) -> dict[str, Any]:
    missing: list[str] = []
    observations: list[datetime] = []
    current = now or utc_now()
    for kind, snapshot in (("sales", sales), ("inventory", inventory)):
        if snapshot is None:
            missing.append(f"{kind}_snapshot")
        elif not snapshot.source_ref.strip():
            missing.append(f"{kind}_snapshot_source_ref")
        elif require_gateway_scope and snapshot.payload.get("gateway_scope") != CollectionScope(
            snapshot.workspace_id, snapshot.platform, snapshot.store_ref,
        ).gateway_identity(kind):
            missing.append(f"{kind}_snapshot_gateway_scope")
        if snapshot is not None:
            try:
                observations.append(snapshot.verified_observed_at(current))
            except CollectionError as exc:
                if str(exc) not in missing:
                    missing.append(str(exc))
    if sales and inventory and (
        (sales.workspace_id, sales.platform, sales.store_ref) !=
        (inventory.workspace_id, inventory.platform, inventory.store_ref)
    ):
        missing.append("snapshot_store_mismatch")
    if sales and inventory and sales.payload.get("sku_namespace") != inventory.payload.get("sku_namespace"):
        missing.append("snapshot_sku_namespace_mismatch")
    stale = any(
        (current - observed).total_seconds() > stale_after_hours * 3600
        for observed in observations
    )
    if missing or stale:
        return {
            "status": "HOLD",
            "missing": missing,
            "stale": stale,
            "marketplace_writes": False,
            "review_required": True,
            "data_source": "authorized_store_snapshots",
        }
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
            }
        )
    return {
        "status": "READY",
        "missing": [],
        "stale": False,
        "review_required": True,
        "marketplace_writes": False,
        "data_source": "authorized_store_snapshots",
        "store": {"platform": sales.platform, "store_ref": sales.store_ref},
        "sku_namespace": sales.payload.get("sku_namespace"),
        "currency": sales.payload["currency"],
        "period_start": sales.payload["period_start"],
        "period_end": sales.payload["period_end"],
        "sales_observed_at": sales.observed_at,
        "inventory_observed_at": inventory.observed_at,
        "snapshot_sources": {
            kind: {
                "snapshot_id": snapshot.id,
                "source_ref": snapshot.source_ref,
                "source_sha256": snapshot.source_sha256,
                "observed_at": snapshot.observed_at,
            }
            for kind, snapshot in (("sales", sales), ("inventory", inventory))
        },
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


def build_snapshot_restock(
    sales: Snapshot | None,
    inventory: Snapshot | None,
    *,
    sku: str,
    sales_snapshot_id: str,
    inventory_snapshot_id: str,
    parameters: dict[str, Any],
    now: datetime | None = None,
) -> dict[str, Any]:
    current = now or utc_now()
    overview = build_operating_overview(
        sales, inventory, now=current, require_gateway_scope=True,
    )
    if overview["status"] != "READY":
        if SNAPSHOT_TIME_ERRORS.intersection(overview["missing"]):
            raise CollectionError("restock_snapshot_period_invalid")
        raise CollectionError("restock_snapshot_unavailable")
    assert sales is not None and inventory is not None
    if (sales.id, inventory.id) != (sales_snapshot_id, inventory_snapshot_id):
        raise CollectionError("restock_snapshot_changed")

    item = next((row for row in overview["items"] if row["sku"] == sku), None)
    if item is None or item["stock_state"] == "INCOMPLETE":
        raise CollectionError("restock_sku_incomplete")

    start = _time(overview["period_start"], "restock_snapshot_period_invalid")
    end = _time(overview["period_end"], "restock_snapshot_period_invalid")
    span = end - start
    window_days = Decimal(span.days) + (
        Decimal(span.seconds) + Decimal(span.microseconds).scaleb(-6)
    ) / Decimal(86400)
    if not 1 <= window_days <= 365:
        raise CollectionError("restock_snapshot_period_invalid")

    result = operations.restock_plan(
        {**parameters, "available": item["available"], "sold_units": item["units"]},
        snapshot_window_days=window_days,
    )
    return {
        **result,
        "data_source": "authorized_store_snapshots",
        "snapshot_basis": {
            **overview["store"],
            "sku": sku,
            "sku_namespace": overview["sku_namespace"],
            "available": item["available"],
            "sold_units": item["units"],
            "period_start": overview["period_start"],
            "period_end": overview["period_end"],
            "snapshot_sources": overview["snapshot_sources"],
        },
    }
