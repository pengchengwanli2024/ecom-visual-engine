"""Workspace-scoped listing releases with frozen snapshots and safe replay.

The release ledger is intentionally separate from marketplace credentials. A
configured publisher may submit the exact frozen payload once; without one the
development environment produces an explicit SIMULATED result. Production must
provide a publisher and never falls back to a dry-run confirmation.
"""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol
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

RESULT_STATUSES = {
    STATUS_CONFIRMED,
    STATUS_SIMULATED,
    STATUS_UNKNOWN,
    STATUS_REJECTED,
}
APPROVAL_TTL = timedelta(hours=24)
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

    def public(self) -> dict[str, Any]:
        value = asdict(self)
        effective_status = (
            STATUS_UNKNOWN if self.status == STATUS_SUBMITTING else self.status
        )
        # A process can stop after dispatch intent but before recording its
        # outcome. Surface that persisted state as UNKNOWN and never replay it.
        if self.status == STATUS_SUBMITTING:
            value["status"] = STATUS_UNKNOWN
            value["result"] = {
                **self.result,
                "outcome": "unknown_after_interruption",
                "automatic_retry": False,
            }
        value["external_submission"] = effective_status in {
            STATUS_CONFIRMED,
            STATUS_REJECTED,
            STATUS_UNKNOWN,
        }
        value["marketplace_writes"] = effective_status in {
            STATUS_CONFIRMED,
            STATUS_REJECTED,
            STATUS_UNKNOWN,
        }
        return value


class ReleaseStore(Protocol):
    async def get(self, workspace_id: str, release_id: str) -> Release | None: ...
    async def list(self, workspace_id: str, limit: int = 50) -> list[Release]: ...
    async def find_op(self, workspace_id: str, key: str) -> tuple[str, str] | None: ...
    async def create(self, release: Release, key: str, operation_sha: str) -> bool: ...
    async def update(
        self,
        release: Release,
        *,
        expected_status: str,
        op_key: str | None = None,
        op_sha: str | None = None,
    ) -> bool: ...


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
        ]
        return max(candidates, key=lambda item: item.created_at) if candidates else None

    async def find_op(self, workspace_id: str, key: str):
        return self.ops.get((workspace_id, key))

    async def create(self, release: Release, key: str, operation_sha: str) -> bool:
        index = (release.workspace_id, key)
        if index in self.ops:
            return False
        self.items[(release.workspace_id, release.id)] = release
        self.ops[index] = (release.id, operation_sha)
        return True

    async def update(
        self,
        release: Release,
        *,
        expected_status: str,
        op_key: str | None = None,
        op_sha: str | None = None,
    ) -> bool:
        current = self.items.get((release.workspace_id, release.id))
        if current is None or current.status != expected_status:
            return False
        if op_key:
            index = (release.workspace_id, op_key)
            existing = self.ops.get(index)
            if existing and existing != (release.id, op_sha or ""):
                return False
            self.ops[index] = (release.id, op_sha or "")
        release.updated_at = utc_now()
        self.items[(release.workspace_id, release.id)] = release
        return True


@dataclass(frozen=True)
class PublishResult:
    status: str
    external_ref: str = ""
    detail: dict[str, Any] = field(default_factory=dict)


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
        items = ((body.get("result") or {}).get("items") or [])
        for item in items:
            for err in item.get("errors") or []:
                code = err.get("code") or err.get("message") or ""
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
    def __init__(self, store: ReleaseStore, publisher: Publisher | None = None) -> None:
        self.store = store
        self.publisher = publisher or configured_publisher()

    @staticmethod
    def _op_sha(action: str, *values: Any) -> str:
        return digest([action, *values])

    async def _require(self, workspace_id: str, release_id: str) -> Release:
        release = await self.store.get(workspace_id, release_id)
        if release is None:
            raise ReleaseError("listing_release_not_found")
        if digest(release.frozen) != release.preview_sha256:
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
        preview_sha = hashlib.sha256(frozen_json.encode("utf-8")).hexdigest()
        operation_sha = self._op_sha(
            "freeze",
            workspace_id,
            actor_id,
            platform,
            store_ref,
            market,
            preview_sha,
            note,
        )
        replayed = await self._replay(workspace_id, key, operation_sha)
        if replayed:
            return replayed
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
        if existing is not None:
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
        )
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
    ) -> Release:
        actor_id = _required_text(actor_id, "actor_required", 64)
        key = _idempotency_key(idempotency_key)
        if len(note) > 2000:
            raise ReleaseError("invalid_note")
        operation_sha = self._op_sha(
            "approve", workspace_id, release_id, actor_id, expected_sha, note
        )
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
        updated = replace(
            release,
            status=STATUS_REJECTED,
            rejection_reason=reason,
            approved_by=actor_id,
            approved_at=utc_now(),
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
        if release.status == STATUS_UNKNOWN:
            raise ReleaseError("listing_release_unknown_requires_refresh")
        if release.status != STATUS_APPROVED:
            raise ReleaseError("listing_release_state_invalid")
        if release.preview_sha256 != expected_sha or payload_sha != release.preview_sha256:
            raise ReleaseError("listing_release_integrity_failed")
        if is_expired(release.approval_expires_at):
            raise ReleaseError("listing_release_approval_expired")
        if isinstance(self.publisher, UnavailablePublisher):
            raise ReleaseError("listing_publisher_not_configured")
        from app.commerce.ozon_publisher import OzonSellerPublisher

        if isinstance(self.publisher, OzonSellerPublisher):
            if release.platform != "ozon" or release.market != "RU":
                raise ReleaseError("listing_publisher_platform_unsupported")
            self.publisher.preflight(release.frozen)

        submitting = replace(
            release,
            status=STATUS_SUBMITTING,
            attempts=release.attempts + 1,
            result={"outcome": "submission_started"},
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

        try:
            published = await self.publisher.publish(
                release.frozen, idempotency_key=key
            )
            result_status = (
                published.status
                if published.status in RESULT_STATUSES
                else STATUS_UNKNOWN
            )
            external_ref = published.external_ref
            detail = published.detail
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
            result=detail,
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
        if release.status != STATUS_UNKNOWN:
            raise ReleaseError("listing_release_state_invalid")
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
            approved_by=actor_id,
            approved_at=resolved_at,
            result={
                "outcome": "resolved_by_operator",
                "note": note.strip(),
                "resolved_by": actor_id,
                "resolved_at": resolved_at.isoformat(),
                "automatic_retry": False,
            },
        )
        if not await self.store.update(
            updated,
            expected_status=STATUS_UNKNOWN,
            op_key=key,
            op_sha=operation_sha,
        ):
            replayed = await self._replay(workspace_id, key, operation_sha)
            if replayed:
                return replayed
            raise ReleaseError("listing_release_conflict")
        return updated

    async def refresh(self, workspace_id: str, release_id: str) -> Release:
        return await self._require(workspace_id, release_id)

    async def list(self, workspace_id: str, limit: int = 50) -> list[Release]:
        workspace_id = _required_text(workspace_id, "workspace_required", 64)
        if limit < 1 or limit > 100:
            raise ReleaseError("listing_release_invalid_page")
        return await self.store.list(workspace_id, limit)
