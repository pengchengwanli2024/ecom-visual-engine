"""Workspace-scoped listing releases with frozen snapshots and safe replay.

The release ledger is intentionally separate from marketplace credentials. A
configured publisher may submit the exact frozen payload once; without one the
development environment produces an explicit SIMULATED result. Production must
provide a publisher and never falls back to a dry-run confirmation.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import uuid
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Protocol
from urllib.parse import urlparse

import httpx

from app.config import get_settings

STATUS_FROZEN = "FROZEN"
STATUS_APPROVED = "APPROVED"
STATUS_SUBMITTING = "SUBMITTING"
STATUS_CONFIRMED = "CONFIRMED"
STATUS_SIMULATED = "SIMULATED"

# 仍占用"该内容"的状态：这些状态下重复冻结视为同一次发布。
_LIVE_STATUSES = (
    "FROZEN",
    "APPROVED",
    "SUBMITTING",
    "UNKNOWN",
    # 已经在平台侧创建成功的商品同样占用该内容；漏掉它会让"发布成功后再冻结同内容"
    # 绕过内容幂等，最终在平台上生成重复商品。
    "CONFIRMED",
)
STATUS_UNKNOWN = "UNKNOWN"
STATUS_REJECTED = "REJECTED"
LISTING_OPERATION = "listing"
OZON_PRICE_OPERATION = "ozon_price"
OZON_FBS_OPERATION = "ozon_fbs"
OZON_IDENTITY_CONFLICTS = {"MISMATCH", "NOT_FOUND", "AMBIGUOUS"}

RESULT_STATUSES = {
    STATUS_CONFIRMED,
    STATUS_SIMULATED,
    STATUS_UNKNOWN,
    STATUS_REJECTED,
}
APPROVAL_TTL = timedelta(hours=24)
DEFAULT_SUBMISSION_TIMEOUT_SECONDS = 30.0
SUBMISSION_RESULT_GRACE_SECONDS = 5.0
INTERRUPTED_SUBMISSION_RESULT = {"outcome": "unknown_after_interruption", "automatic_retry": False}
RESTORED_SUBMISSION_OUTCOME = "unknown_after_restore"
IDEMPOTENCY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$")


class ReleaseError(ValueError):
    """Stable business error returned by the API."""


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


def is_expired(value: datetime | str | None, *, now: datetime | None = None) -> bool:
    if not value:
        return True
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return True
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value <= (now or utc_now())


def _required_text(value: str, code: str, max_length: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > max_length:
        raise ReleaseError(code)
    return value.strip()


def _idempotency_key(value: str) -> str:
    if not isinstance(value, str) or not IDEMPOTENCY_PATTERN.fullmatch(value):
        raise ReleaseError("invalid_idempotency_key")
    return value


@dataclass
class Release:
    id: str
    workspace_id: str
    platform: str
    store_ref: str
    market: str
    status: str
    frozen: dict[str, Any]
    preview_sha256: str
    freeze_key: str
    created_by: str
    note: str = ""
    attempts: int = 0
    approved_by: str | None = None
    approved_at: datetime | None = None
    approval_expires_at: datetime | None = None
    rejection_reason: str = ""
    external_ref: str = ""
    result: dict[str, Any] = field(default_factory=dict)
    created_at: datetime = field(default_factory=utc_now)
    updated_at: datetime = field(default_factory=utc_now)
    preparation: dict[str, Any] | None = None
    payload_sha256: str | None = None
    readback: dict[str, Any] | None = None
    operation_kind: str = LISTING_OPERATION

    @property
    def payload_digest(self) -> str:
        return self.payload_sha256 or self.preview_sha256

    @property
    def offer_id(self) -> str:
        offer = self.frozen.get("offer_id")
        return offer.strip() if isinstance(offer, str) else ""

    @property
    def price_product_id(self) -> str:
        if self.operation_kind == OZON_PRICE_OPERATION and self.preparation:
            return self.preparation.get("product_id", "")
        return ""

    @property
    def fbs_posting_number(self) -> str:
        if self.operation_kind == OZON_FBS_OPERATION:
            return self.frozen["request"]["posting_number"]
        return ""

    def integrity_sha(self, payload_sha: str) -> str:
        if self.preparation:
            return digest({"payload_sha256": payload_sha, "preparation": self.preparation})
        return payload_sha

    @property
    def submission_in_progress(self) -> bool:
        return self.status == STATUS_SUBMITTING and not is_expired(self.result.get("reconcile_after"))

    @property
    def effective_status(self) -> str:
        if self.status == STATUS_SUBMITTING and not self.submission_in_progress:
            return STATUS_UNKNOWN
        return self.status

    @property
    def restored_submission_pending(self) -> bool:
        return self.status == STATUS_UNKNOWN and self.result.get("outcome") == RESTORED_SUBMISSION_OUTCOME

    def public(self) -> dict[str, Any]:
        value = asdict(self)
        effective_status = self.effective_status
        # A process can stop after dispatch intent but before recording its
        # outcome. Once the response window closes, permit manual reconciliation.
        if self.status == STATUS_SUBMITTING and effective_status == STATUS_UNKNOWN:
            value["status"] = STATUS_UNKNOWN
            value["result"] = {**self.result, **INTERRUPTED_SUBMISSION_RESULT}
        value["approval_expired"] = (
            self.status == STATUS_APPROVED and is_expired(self.approval_expires_at)
        )
        value["external_submission"] = self.attempts > 0 and effective_status in {
            STATUS_CONFIRMED,
            STATUS_REJECTED,
            STATUS_SUBMITTING,
            STATUS_UNKNOWN,
        }
        value["marketplace_writes"] = value["external_submission"]
        return value


class ReleaseStore(Protocol):
    async def get(self, workspace_id: str, release_id: str) -> Release | None: ...
    async def list(self, workspace_id: str, limit: int = 50) -> list[Release]: ...
    async def find_op(self, workspace_id: str, key: str) -> tuple[str, str] | None: ...
    async def create(self, release: Release, key: str, operation_sha: str) -> bool: ...
    async def find_live_by_content(
        self, workspace_id: str, *, platform: str, store_ref: str, market: str,
        preview_sha256: str, statuses: tuple[str, ...],
    ) -> Release | None: ...
    async def find_submitted(self, release: Release) -> Release | None: ...
    async def record_readback(self, release: Release, observation: dict[str, Any]) -> Release | None: ...
    async def update(
        self,
        release: Release,
        *,
        expected_status: str,
        op_key: str | None = None,
        op_sha: str | None = None,
        expected_readback: str | None = None,
    ) -> bool: ...


def merge_readback(release: Release, observation: dict[str, Any]) -> dict[str, Any]:
    previous = release.readback or {}
    if release.operation_kind == OZON_FBS_OPERATION:
        if observation.get("kind") == "ozon_fbs_handover":
            return {**previous, "handover": observation}
        if observation.get("kind") == "ozon_fbs_label_scan":
            number = observation["posting_number"]
            scans = previous.get("label_scans") or {}
            if scans.get(number, {}).get("observed_at", "") > observation["observed_at"]:
                return previous
            return {**previous, "label_scans": {**scans, number: observation}}
    last_match = previous.get("last_match")
    latest_identity = previous.get("latest_identity") or previous.get("latest") or {}
    conclusive = OZON_IDENTITY_CONFLICTS | {"MATCHED"}
    if observation["status"] in conclusive:
        latest_identity = observation
    if observation["status"] == "MATCHED":
        last_match = observation
    result = {"latest": observation, "last_match": last_match}
    for key in ("handover", "label_scans"):
        if key in previous:
            result[key] = previous[key]
    if latest_identity.get("status") in conclusive:
        result["latest_identity"] = latest_identity
    return result


class MemoryStore:
    """Thread-safe-enough test ledger; PostgreSQL is the runtime store."""

    def __init__(self) -> None:
        self.items: dict[tuple[str, str], Release] = {}
        self.ops: dict[tuple[str, str], tuple[str, str]] = {}

    async def get(self, workspace_id: str, release_id: str) -> Release | None:
        return self.items.get((workspace_id, release_id))

    async def list(self, workspace_id: str, limit: int = 50) -> list[Release]:
        values = [
            item
            for (workspace, _), item in self.items.items()
            if workspace == workspace_id
        ]
        return sorted(values, key=lambda item: item.created_at, reverse=True)[:limit]

    async def find_live_by_content(
        self,
        workspace_id: str,
        *,
        platform: str,
        store_ref: str,
        market: str,
        preview_sha256: str,
        statuses: tuple[str, ...],
    ):
        candidates = [
            item
            for (workspace, _), item in self.items.items()
            if workspace == workspace_id
            and item.platform == platform
            and item.store_ref == store_ref
            and item.market == market
            and item.preview_sha256 == preview_sha256
            and item.status in statuses
            and not (
                item.status == STATUS_APPROVED
                and is_expired(item.approval_expires_at)
            )
        ]
        return max(candidates, key=lambda item: item.created_at) if candidates else None

    async def find_op(self, workspace_id: str, key: str):
        return self.ops.get((workspace_id, key))

    async def find_submitted(self, release: Release) -> Release | None:
        for current in self.items.values():
            if current.id == release.id or (
                current.workspace_id, current.platform, current.store_ref, current.market
            ) != (release.workspace_id, release.platform, release.store_ref, release.market):
                continue
            same_payload = (
                current.operation_kind == release.operation_kind == LISTING_OPERATION
                and current.payload_digest == release.payload_digest
            )
            same_offer = bool(release.offer_id and current.offer_id == release.offer_id)
            same_product = bool(release.price_product_id and current.price_product_id == release.price_product_id)
            same_posting = bool(release.fbs_posting_number and current.fbs_posting_number == release.fbs_posting_number)
            if (
                ((same_payload or same_posting) and current.status == STATUS_CONFIRMED)
                or ((same_payload or same_offer or same_product or same_posting)
                    and current.status in {STATUS_SUBMITTING, STATUS_UNKNOWN})
            ):
                return current
        return None

    async def create(self, release: Release, key: str, operation_sha: str) -> bool:
        index = (release.workspace_id, key)
        if index in self.ops:
            return False
        self.items[(release.workspace_id, release.id)] = release
        self.ops[index] = (release.id, operation_sha)
        return True

    async def record_readback(self, release: Release, observation: dict[str, Any]) -> Release | None:
        index = (release.workspace_id, release.id)
        current = self.items.get(index)
        if current is None or (
            current.status, current.preview_sha256, current.readback
        ) != (release.status, release.preview_sha256, release.readback):
            return None
        saved = replace(current, readback=merge_readback(current, observation))
        self.items[index] = saved
        return saved

    async def update(
        self,
        release: Release,
        *,
        expected_status: str,
        op_key: str | None = None,
        op_sha: str | None = None,
        expected_readback: str | None = None,
    ) -> bool:
        current = self.items.get((release.workspace_id, release.id))
        if current is None or current.status != expected_status:
            return False
        if expected_readback is not None and canonical(current.readback) != expected_readback:
            return False
        if release.status == STATUS_SUBMITTING and expected_status != STATUS_SUBMITTING:
            submitted = await self.find_submitted(release)
            if submitted is not None:
                raise ReleaseError(
                    "listing_release_conflict" if submitted.status == STATUS_CONFIRMED
                    else "listing_release_unknown_requires_refresh"
                )
        if op_key:
            index = (release.workspace_id, op_key)
            existing = self.ops.get(index)
            if existing and existing != (release.id, op_sha or ""):
                return False
            self.ops[index] = (release.id, op_sha or "")
        release.updated_at = utc_now()
        release.readback = current.readback
        self.items[(release.workspace_id, release.id)] = release
        return True


@dataclass(frozen=True)
class PublishResult:
    status: str
    external_ref: str = ""
    detail: dict[str, Any] = field(default_factory=dict)
    ozon_import_task_id: str | None = None


def _summarize_rejection(detail: dict[str, Any]) -> str:
    """把平台返回的拒绝详情压成一行可读文本（最多 500 字）。"""
    if not isinstance(detail, dict):
        return str(detail)[:500]
    parts: list[str] = []
    status_code = detail.get("status_code")
    if status_code:
        parts.append(f"HTTP {status_code}")
    # 网关模式下响应在 detail["body"]；直连 Ozon 时 detail 本身就是响应体
    candidates = [detail]
    if isinstance(detail.get("body"), dict):
        candidates.append(detail["body"])
    for body in candidates:
        result = body.get("result")
        items = result.get("items") if isinstance(result, dict) else None
        if isinstance(items, list):
            for item in items:
                errors = item.get("errors") if isinstance(item, dict) else None
                if isinstance(errors, list):
                    for err in errors:
                        code = (err.get("code") or err.get("message")) if isinstance(err, dict) else None
                        if code:
                            parts.append(str(code))
        for key in ("message", "error", "detail"):
            if body.get(key) and not isinstance(body[key], dict):
                parts.append(str(body[key]))
    if not parts and detail.get("error"):
        parts.append(str(detail["error"]))
    return "; ".join(parts)[:500] or "platform_rejected_without_reason"


class Publisher(Protocol):
    async def publish(
        self, payload: dict[str, Any], *, idempotency_key: str
    ) -> PublishResult: ...


class DryRunPublisher:
    """Explicit local simulation; never labels an external write as confirmed."""

    async def publish(
        self, payload: dict[str, Any], *, idempotency_key: str
    ) -> PublishResult:
        return PublishResult(
            status=STATUS_SIMULATED,
            detail={
                "echo_sha256": digest(payload),
                "idempotency_key": idempotency_key,
                "dry_run": True,
            },
        )


class UnavailablePublisher:
    async def publish(
        self, payload: dict[str, Any], *, idempotency_key: str
    ) -> PublishResult:
        raise ReleaseError("listing_publisher_not_configured")


class HTTPPublisher:
    """Sends once to the operator-configured gateway and trusts only its receipt."""

    def __init__(self, url: str, token: str, timeout_seconds: float = 30.0) -> None:
        parsed = urlparse(url)
        if parsed.scheme != "https":
            raise ReleaseError("listing_publisher_https_required")
        self.url = url
        self.token = token
        self.timeout_seconds = timeout_seconds

    async def publish(
        self, payload: dict[str, Any], *, idempotency_key: str
    ) -> PublishResult:
        headers = {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotency_key,
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            response = await client.post(self.url, json=payload, headers=headers)
            response.raise_for_status()
            body = response.json()
        if not isinstance(body, dict):
            raise ReleaseError("listing_publisher_response_invalid")
        status = str(body.get("status") or "").upper()
        if status not in {STATUS_CONFIRMED, STATUS_REJECTED, STATUS_UNKNOWN}:
            raise ReleaseError("listing_publisher_response_invalid")
        external_ref = body.get("external_ref")
        if external_ref is not None and not isinstance(external_ref, str):
            raise ReleaseError("listing_publisher_response_invalid")
        detail = body.get("detail")
        return PublishResult(
            status=status,
            external_ref=external_ref or "",
            detail=detail if isinstance(detail, dict) else {},
        )


def configured_publisher() -> Publisher:
    settings = get_settings()
    url = str(getattr(settings, "listing_publisher_url", "") or "").strip()
    if url:
        return HTTPPublisher(
            url,
            str(getattr(settings, "listing_publisher_token", "") or "").strip(),
            float(getattr(settings, "listing_publisher_timeout_seconds", 30)),
        )
    # 没有网关时，看是否配了 Ozon 卖家凭据（直连官方 API）
    from app.commerce.ozon_publisher import ozon_publisher_from_settings

    ozon = ozon_publisher_from_settings()
    if ozon is not None:
        return ozon
    if settings.app_env == "production":
        return UnavailablePublisher()
    return DryRunPublisher()


class ListingReleaseService:
    def __init__(
        self, store: ReleaseStore, publisher: Publisher | None = None,
        *, validate_preparation: Callable[[Release], Awaitable[None]] | None = None,
        validate_resolution: Callable[[Release, str, str], Awaitable[dict[str, Any] | None]] | None = None,
        operation_kind: str = LISTING_OPERATION,
    ) -> None:
        self.store = store
        self.publisher = publisher or configured_publisher()
        self.validate_preparation = validate_preparation
        self.validate_resolution = validate_resolution
        self.operation_kind = operation_kind

    @staticmethod
    def _op_sha(action: str, *values: Any) -> str:
        return digest([action, *values])

    async def _require(self, workspace_id: str, release_id: str) -> Release:
        release = await self.store.get(workspace_id, release_id)
        if release is None or release.operation_kind != self.operation_kind:
            raise ReleaseError("listing_release_not_found")
        payload_sha = digest(release.frozen)
        if release.payload_digest != payload_sha or release.integrity_sha(payload_sha) != release.preview_sha256:
            raise ReleaseError("listing_release_integrity_failed")
        return release

    async def _replay(
        self, workspace_id: str, key: str, operation_sha: str
    ) -> Release | None:
        operation = await self.store.find_op(workspace_id, key)
        if operation is None:
            return None
        release_id, previous_sha = operation
        if previous_sha != operation_sha:
            raise ReleaseError("listing_release_idempotency_conflict")
        return await self._require(workspace_id, release_id)

    async def freeze(
        self,
        *,
        workspace_id: str,
        actor_id: str,
        platform: str,
        store_ref: str,
        market: str,
        draft: dict[str, Any],
        idempotency_key: str,
        note: str = "",
        preparation_input: dict[str, Any] | None = None,
        prepare: Callable[[], Awaitable[dict[str, Any]]] | None = None,
    ) -> Release:
        workspace_id = _required_text(workspace_id, "workspace_required", 64)
        actor_id = _required_text(actor_id, "actor_required", 64)
        platform = _required_text(platform, "invalid_platform", 32).lower()
        store_ref = _required_text(store_ref, "invalid_store_ref", 120)
        market = _required_text(market, "invalid_market", 16).upper()
        key = _idempotency_key(idempotency_key)
        if len(note) > 2000:
            raise ReleaseError("invalid_note")
        if not isinstance(draft, dict) or not draft:
            raise ReleaseError("invalid_draft")
        try:
            frozen_json = canonical(draft)
        except (TypeError, ValueError) as exc:
            raise ReleaseError("invalid_draft") from exc
        if len(frozen_json.encode("utf-8")) > 1_000_000:
            raise ReleaseError("listing_draft_too_large")
        payload_sha = hashlib.sha256(frozen_json.encode("utf-8")).hexdigest()
        requested_sha = (
            digest({"payload_sha256": payload_sha, "preparation_input": preparation_input})
            if preparation_input is not None else payload_sha
        )
        operation_sha = self._op_sha(
            "freeze" if self.operation_kind == LISTING_OPERATION else f"freeze:{self.operation_kind}",
            workspace_id,
            actor_id,
            platform,
            store_ref,
            market,
            requested_sha,
            note,
        )
        replayed = await self._replay(workspace_id, key, operation_sha)
        if replayed:
            return replayed
        preparation = await prepare() if prepare else None
        preview_sha = (
            digest({"payload_sha256": payload_sha, "preparation": preparation})
            if preparation else payload_sha
        )
        # 内容级幂等：同一份内容仍在生效态（含 UNKNOWN）时返回既有记录。
        # 既避免重复点「冻结」堆记录，也避免用新 release 绕过 UNKNOWN 不得重发。
        existing = await self.store.find_live_by_content(
            workspace_id,
            platform=platform,
            store_ref=store_ref,
            market=market,
            preview_sha256=preview_sha,
            statuses=_LIVE_STATUSES,
        )
        if existing is not None and existing.operation_kind == self.operation_kind:
            return existing
        release = Release(
            id=str(uuid.uuid4()),
            workspace_id=workspace_id,
            platform=platform,
            store_ref=store_ref,
            market=market,
            status=STATUS_FROZEN,
            frozen=json.loads(frozen_json),
            preview_sha256=preview_sha,
            freeze_key=key,
            created_by=actor_id,
            note=note,
            preparation=preparation,
            payload_sha256=payload_sha if preparation else None,
            operation_kind=self.operation_kind,
        )
        submitted = await self.store.find_submitted(release)
        if submitted is not None:
            if submitted.operation_kind == release.operation_kind and submitted.payload_digest == payload_sha:
                return submitted
            raise ReleaseError("listing_release_unknown_requires_refresh")
        if not await self.store.create(release, key, operation_sha):
            replayed = await self._replay(workspace_id, key, operation_sha)
            if replayed:
                return replayed
            raise ReleaseError("listing_release_idempotency_conflict")
        return release

    async def approve(
        self,
        workspace_id: str,
        release_id: str,
        *,
        actor_id: str,
        expected_sha: str,
        idempotency_key: str,
        note: str = "",
        reviewed_preparation: bool = False,
    ) -> Release:
        actor_id = _required_text(actor_id, "actor_required", 64)
        key = _idempotency_key(idempotency_key)
        if len(note) > 2000:
            raise ReleaseError("invalid_note")
        approval_values = (workspace_id, release_id, actor_id, expected_sha, note)
        if reviewed_preparation:
            approval_values += ("reviewed_preparation",)
        operation_sha = self._op_sha("approve", *approval_values)
        replayed = await self._replay(workspace_id, key, operation_sha)
        if replayed:
            return replayed
        release = await self._require(workspace_id, release_id)
        if release.preview_sha256 != expected_sha:
            raise ReleaseError("listing_release_integrity_failed")
        if release.status != STATUS_FROZEN:
            raise ReleaseError("listing_release_state_invalid")
        if release.created_by == actor_id:
            raise ReleaseError("listing_release_self_approval")
        if release.preparation:
            if not reviewed_preparation:
                raise ReleaseError("listing_preparation_review_required")
            if self.validate_preparation is not None:
                await self.validate_preparation(release)
        now = utc_now()
        updated = replace(
            release,
            status=STATUS_APPROVED,
            note=note or release.note,
            approved_by=actor_id,
            approved_at=now,
            approval_expires_at=now + APPROVAL_TTL,
            rejection_reason="",
        )
        if not await self.store.update(
            updated,
            expected_status=STATUS_FROZEN,
            op_key=key,
            op_sha=operation_sha,
        ):
            replayed = await self._replay(workspace_id, key, operation_sha)
            if replayed:
                return replayed
            raise ReleaseError("listing_release_conflict")
        return updated

    async def reject(
        self,
        workspace_id: str,
        release_id: str,
        *,
        actor_id: str,
        expected_sha: str,
        idempotency_key: str,
        reason: str,
    ) -> Release:
        actor_id = _required_text(actor_id, "actor_required", 64)
        reason = _required_text(reason, "listing_release_rejection_reason_required", 1000)
        key = _idempotency_key(idempotency_key)
        operation_sha = self._op_sha(
            "reject", workspace_id, release_id, actor_id, expected_sha, reason
        )
        replayed = await self._replay(workspace_id, key, operation_sha)
        if replayed:
            return replayed
        release = await self._require(workspace_id, release_id)
        if release.preview_sha256 != expected_sha:
            raise ReleaseError("listing_release_integrity_failed")
        if release.status not in {STATUS_FROZEN, STATUS_APPROVED}:
            raise ReleaseError("listing_release_state_invalid")
        rejected_at = utc_now()
        updated = replace(
            release,
            status=STATUS_REJECTED,
            rejection_reason=reason,
            approved_by=release.approved_by or actor_id,
            approved_at=release.approved_at or rejected_at,
            result={
                **release.result,
                "rejected_by": actor_id,
                "rejected_at": rejected_at.isoformat(),
            },
        )
        if not await self.store.update(
            updated,
            expected_status=release.status,
            op_key=key,
            op_sha=operation_sha,
        ):
            replayed = await self._replay(workspace_id, key, operation_sha)
            if replayed:
                return replayed
            raise ReleaseError("listing_release_conflict")
        return updated

    async def submit(
        self,
        workspace_id: str,
        release_id: str,
        *,
        actor_id: str,
        expected_sha: str,
        payload: dict[str, Any],
        idempotency_key: str,
    ) -> Release:
        actor_id = _required_text(actor_id, "actor_required", 64)
        key = _idempotency_key(idempotency_key)
        try:
            payload_sha = digest(payload)
        except (TypeError, ValueError) as exc:
            raise ReleaseError("invalid_draft") from exc
        operation_sha = self._op_sha(
            "submit", workspace_id, release_id, actor_id, expected_sha, payload_sha
        )
        replayed = await self._replay(workspace_id, key, operation_sha)
        if replayed:
            return replayed
        release = await self._require(workspace_id, release_id)
        if release.submission_in_progress:
            raise ReleaseError("listing_release_submission_in_progress")
        if release.effective_status == STATUS_UNKNOWN:
            raise ReleaseError("listing_release_unknown_requires_refresh")
        if release.status != STATUS_APPROVED:
            raise ReleaseError("listing_release_state_invalid")
        if release.preview_sha256 != expected_sha or payload_sha != release.payload_digest:
            raise ReleaseError("listing_release_integrity_failed")
        if is_expired(release.approval_expires_at):
            raise ReleaseError("listing_release_approval_expired")
        if isinstance(self.publisher, UnavailablePublisher):
            raise ReleaseError("listing_publisher_not_configured")
        if self.validate_preparation is not None:
            await self.validate_preparation(release)
        from app.commerce.ozon_publisher import OzonSellerPublisher
        from app.commerce.ozon_readback import seller_scope_sha256

        timeout = DEFAULT_SUBMISSION_TIMEOUT_SECONDS
        submission_identity: dict[str, str] = {}
        if isinstance(self.publisher, HTTPPublisher):
            timeout = self.publisher.timeout_seconds
        if isinstance(self.publisher, OzonSellerPublisher):
            if release.platform != "ozon" or release.market != "RU":
                raise ReleaseError("listing_publisher_platform_unsupported")
            self.publisher.preflight(release.frozen)
            # Include the import call, polling interval, and the last status request.
            timeout = 2 * self.publisher.timeout_seconds + self.publisher.poll_timeout + self.publisher.poll_interval
            submission_identity["ozon_seller_scope_sha256"] = seller_scope_sha256(
                self.publisher.client_id, self.publisher.base_url,
            )

        if is_expired(release.approval_expires_at):
            raise ReleaseError("listing_release_approval_expired")

        response_deadline = utc_now() + timedelta(seconds=timeout)
        reconcile_after = response_deadline + timedelta(seconds=SUBMISSION_RESULT_GRACE_SECONDS)
        submitting = replace(
            release,
            status=STATUS_SUBMITTING,
            attempts=release.attempts + 1,
            result={**submission_identity, "outcome": "submission_started", "reconcile_after": reconcile_after.isoformat()},
        )
        if not await self.store.update(
            submitting,
            expected_status=STATUS_APPROVED,
            op_key=key,
            op_sha=operation_sha,
        ):
            replayed = await self._replay(workspace_id, key, operation_sha)
            if replayed:
                return replayed
            raise ReleaseError("listing_release_conflict")

        async def remember_import_task(task_id: str) -> None:
            submission_identity["ozon_import_task_id"] = task_id
            accepted = replace(submitting, result={**submitting.result, **submission_identity})
            if not await self.store.update(accepted, expected_status=STATUS_SUBMITTING):
                raise ReleaseError("listing_release_result_persist_failed")

        try:
            remaining = (response_deadline - utc_now()).total_seconds()
            if remaining <= 0:
                raise TimeoutError("Dispatch window expired before the publisher started")
            async with asyncio.timeout(remaining):
                if isinstance(self.publisher, OzonSellerPublisher):
                    published = await self.publisher.publish(
                        release.frozen, idempotency_key=key, on_import_accepted=remember_import_task,
                    )
                else:
                    published = await self.publisher.publish(release.frozen, idempotency_key=key)
            result_status = (
                published.status
                if published.status in RESULT_STATUSES
                else STATUS_UNKNOWN
            )
            external_ref = published.external_ref
            detail = {
                key: value for key, value in published.detail.items()
                if key not in {"ozon_import_task_id", "ozon_submission_receipt", "ozon_seller_scope_sha256", "resolution_evidence"}
            }
            if published.ozon_import_task_id:
                detail["ozon_import_task_id"] = published.ozon_import_task_id
            if release.platform == "ozon" and release.operation_kind == LISTING_OPERATION and (
                result_status in {STATUS_CONFIRMED, STATUS_UNKNOWN}
                or (result_status == STATUS_REJECTED and published.ozon_import_task_id)
            ):
                detail["ozon_submission_receipt"] = {
                    "status": result_status,
                    "reference": external_ref,
                    "reason": _summarize_rejection(detail) if result_status == STATUS_REJECTED else "",
                }
                # A submission receipt and an independently identified product are separate facts.
                result_status = STATUS_UNKNOWN
                external_ref = ""
        except Exception:  # timeout/disconnect means the remote outcome is unknown
            result_status = STATUS_UNKNOWN
            external_ref = ""
            detail = {
                "outcome": "unknown_after_publish_error",
                "automatic_retry": False,
            }
        final = replace(
            submitting,
            status=result_status,
            external_ref=external_ref,
            result={**detail, **submission_identity},
            # 平台拒绝时把原因摘要存下来，运营在列表里能直接看到为什么被拒
            rejection_reason=(
                _summarize_rejection(detail)
                if result_status == STATUS_REJECTED
                else ""
            ),
        )
        if not await self.store.update(final, expected_status=STATUS_SUBMITTING):
            # The persisted SUBMITTING row becomes UNKNOWN on read and remains
            # ineligible for automatic resubmission.
            raise ReleaseError("listing_release_result_persist_failed")
        return final

    async def resolve(
        self,
        workspace_id: str,
        release_id: str,
        *,
        actor_id: str,
        resolved_status: str,
        idempotency_key: str,
        external_ref: str = "",
        note: str = "",
    ) -> Release:
        """人工核实后把 UNKNOWN 落成确定结果。

        UNKNOWN 表示"平台侧结果未知"，系统绝不自动重发；但人工去后台核对后，
        必须能把结论记回来（否则这条内容会被 UNKNOWN 永久锁死）。这里只记录
        事实：确认已创建要带平台商品 ID，确认被拒要写原因。
        """
        actor_id = _required_text(actor_id, "actor_required", 64)
        key = _idempotency_key(idempotency_key)
        status_normalized = str(resolved_status or "").strip().upper()
        if status_normalized not in {STATUS_CONFIRMED, STATUS_REJECTED}:
            raise ReleaseError("listing_release_resolution_status_invalid")
        if len(note) > 1000:
            raise ReleaseError("invalid_note")
        external_ref = str(external_ref or "").strip()[:200]
        if status_normalized == STATUS_CONFIRMED and not external_ref:
            raise ReleaseError("listing_release_external_ref_required")
        if status_normalized == STATUS_REJECTED and not note.strip():
            raise ReleaseError("listing_release_rejection_reason_required")
        operation_sha = self._op_sha(
            "resolve",
            workspace_id,
            release_id,
            actor_id,
            status_normalized,
            external_ref,
            note,
        )
        replayed = await self._replay(workspace_id, key, operation_sha)
        if replayed:
            return replayed
        release = await self._require(workspace_id, release_id)
        if release.submission_in_progress:
            raise ReleaseError("listing_release_submission_in_progress")
        if release.status not in {STATUS_UNKNOWN, STATUS_SUBMITTING}:
            raise ReleaseError("listing_release_state_invalid")
        evidence = (
            await self.validate_resolution(release, status_normalized, external_ref)
            if self.validate_resolution else None
        )
        if release.platform == "ozon" and not evidence:
            raise ReleaseError("listing_ozon_readback_required")
        resolved_at = utc_now()
        updated = replace(
            release,
            status=status_normalized,
            external_ref=external_ref or release.external_ref,
            rejection_reason=(
                note.strip()
                if status_normalized == STATUS_REJECTED
                else release.rejection_reason
            ),
            approved_by=release.approved_by or actor_id,
            approved_at=release.approved_at or resolved_at,
            result={
                **release.result,
                "outcome": "resolved_by_operator",
                "note": note.strip(),
                "resolved_by": actor_id,
                "resolved_at": resolved_at.isoformat(),
                "automatic_retry": False,
                **({"resolution_evidence": evidence} if evidence else {}),
            },
        )
        if not await self.store.update(
            updated,
            expected_status=release.status,
            op_key=key,
            op_sha=operation_sha,
            expected_readback=canonical(release.readback) if evidence else None,
        ):
            replayed = await self._replay(workspace_id, key, operation_sha)
            if replayed:
                return replayed
            raise ReleaseError("listing_release_conflict")
        return updated

    async def refresh(self, workspace_id: str, release_id: str) -> Release:
        return await self._require(workspace_id, release_id)

    async def list(self, workspace_id: str, limit: int = 50, *, focus_id: str | None = None) -> list[Release]:
        workspace_id = _required_text(workspace_id, "workspace_required", 64)
        if limit < 1 or limit > 100:
            raise ReleaseError("listing_release_invalid_page")
        rows = await self.store.list(workspace_id, limit)
        if focus_id and all(row.id != focus_id for row in rows):
            focus = await self.store.get(workspace_id, focus_id)
            if focus is not None and focus.operation_kind == self.operation_kind:
                rows = [focus, *rows]
        return rows
