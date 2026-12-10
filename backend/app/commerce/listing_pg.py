"""PostgreSQL implementation of the workspace-scoped release ledger."""
from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_release import (
    INTERRUPTED_SUBMISSION_RESULT, OZON_IDENTITY_CONFLICTS, RESTORED_SUBMISSION_OUTCOME,
    LISTING_OPERATION, OZON_FBS_OPERATION, OZON_PRICE_OPERATION,
    STATUS_CONFIRMED, STATUS_SUBMITTING, STATUS_UNKNOWN,
    Release, ReleaseError, canonical, merge_readback,
)
from app.workbench.sse import hub

_COLUMNS = (
    "id, workspace_id, platform, store_ref, market, status, frozen_json,"
    " preview_sha256, freeze_key, created_by, note, attempts, approved_by,"
    " approved_at, approval_expires_at, rejection_reason, external_ref,"
    " result_json, created_at, updated_at, preparation_json, payload_sha256, readback_json, operation_kind"
)


def _observed_at(observation: dict) -> datetime | None:
    try:
        observed = datetime.fromisoformat(observation.get("observed_at"))
    except (TypeError, ValueError):
        return None
    return observed if observed.tzinfo is not None else None


class PgStore:
    def __init__(self, session: AsyncSession, *, operation_kind: str = LISTING_OPERATION) -> None:
        self.session = session
        self.operation_kind = operation_kind

    async def lock_dispatch_scope(self, workspace_id: str, platform: str, store_ref: str, market: str) -> None:
        await self.session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:scope, 0))"),
            {"scope": canonical([workspace_id, platform, store_ref, market])},
        )

    async def _commit_release_change(self, workspace_id: str) -> None:
        await self.session.commit()
        await hub.publish_invalidate(workspace_id, reason="listing_release")

    async def mark_interrupted_submissions(self) -> set[str]:
        result = await self.session.execute(
            text("""
                WITH expired AS (
                    SELECT release.id
                    FROM listing_release AS release
                    CROSS JOIN LATERAL (
                        SELECT CAST(release.result_json AS jsonb) ->> 'reconcile_after' AS deadline
                    ) AS response
                    WHERE release.status = 'SUBMITTING'
                      AND CASE WHEN pg_input_is_valid(response.deadline, 'timestamp with time zone')
                               THEN CAST(response.deadline AS timestamptz) <= now()
                               ELSE true END
                    ORDER BY release.updated_at, release.id
                    LIMIT 100
                    FOR UPDATE OF release SKIP LOCKED
                )
                UPDATE listing_release AS release
                SET status = :status,
                    result_json = CAST(CAST(release.result_json AS jsonb) || CAST(:verdict AS jsonb) AS text),
                    updated_at = now()
                FROM expired
                WHERE release.id = expired.id
                RETURNING release.workspace_id
            """),
            {"status": STATUS_UNKNOWN, "verdict": canonical(INTERRUPTED_SUBMISSION_RESULT)},
        )
        workspaces = set(result.scalars())
        await self.session.commit()
        return workspaces

    async def hold_restored_submissions(self) -> int:
        """Preserve attempts and receipts while holding approvals restored from backup."""
        result = await self.session.execute(text("""
            UPDATE listing_release
            SET status = :unknown,
                result_json = CAST(
                    CAST(result_json AS jsonb) || jsonb_build_object(
                        'outcome', CAST(:outcome AS text),
                        'restore_source_status', status,
                        'automatic_retry', false
                    ) AS text
                ),
                updated_at = now()
            WHERE status = 'SUBMITTING'
               OR (status = 'APPROVED'
                   AND NULLIF(btrim(CAST(preparation_json AS jsonb) ->> 'authorization_version'), '') IS NOT NULL)
        """), {"unknown": STATUS_UNKNOWN, "outcome": RESTORED_SUBMISSION_OUTCOME})
        return result.rowcount

    async def ozon_catalog_associations(
        self, workspace_id: str, store_ref: str, namespace: str, report_skus: list[str],
    ) -> tuple[dict[str, dict[str, str]], set[str]]:
        if not report_skus:
            return {}, set()
        rows = (
            await self.session.execute(
                text("""
                    WITH confirmed AS (
                        SELECT id, workspace_id, platform, store_ref, market, preview_sha256, created_at,
                            external_ref AS platform_product_id,
                            btrim(CAST(frozen_json AS jsonb) ->> 'offer_id') AS seller_offer_id,
                            CAST(preparation_json AS jsonb) -> 'scope' AS preparation_scope,
                            CAST(preparation_json AS jsonb) #>> '{input,candidate,sku_id}' AS candidate_id,
                            CAST(result_json AS jsonb) #> '{resolution_evidence,identity}' AS identity,
                            COALESCE(CAST(readback_json AS jsonb) -> 'latest_identity',
                                     CAST(readback_json AS jsonb) -> 'latest') AS latest_identity
                        FROM listing_release
                        WHERE workspace_id = :workspace_id AND platform = 'ozon'
                          AND market = 'RU' AND store_ref = :store_ref AND status = 'CONFIRMED'
                          AND operation_kind = 'listing'
                          AND preparation_json IS NOT NULL
                    )
                    SELECT record.id AS release_id, sku.id AS sku_id, sku.sku_code,
                        record.seller_offer_id, record.platform_product_id,
                        record.identity ->> 'platform_sku' AS platform_sku, record.identity,
                        record.latest_identity, record.preview_sha256, record.created_at,
                        CASE WHEN :namespace = 'seller_offer_id' THEN record.seller_offer_id
                             ELSE record.identity ->> 'platform_sku' END AS report_sku
                    FROM confirmed AS record
                    JOIN sku_projects AS sku ON sku.id = record.candidate_id
                                           AND sku.workspace_id = record.workspace_id
                    WHERE record.preparation_scope ->> 'workspace_id' = record.workspace_id
                      AND record.preparation_scope ->> 'platform' = record.platform
                      AND record.preparation_scope ->> 'store_ref' = record.store_ref
                      AND record.preparation_scope ->> 'market' = record.market
                      AND record.identity ->> 'status' = 'MATCHED'
                      AND record.identity ->> 'release_id' = record.id
                      AND record.identity ->> 'preview_sha256' = record.preview_sha256
                      AND record.identity ->> 'requested_offer_id' = record.seller_offer_id
                      AND record.identity ->> 'offer_id' = record.seller_offer_id
                      AND record.identity ->> 'product_id' = record.platform_product_id
                      AND record.identity ->> 'source_sha256' ~ '^[a-f0-9]{64}$'
                      AND record.platform_product_id <> ''
                      AND record.seller_offer_id <> ''
                      AND (CASE WHEN :namespace = 'seller_offer_id' THEN record.seller_offer_id
                                ELSE record.identity ->> 'platform_sku' END) = ANY(CAST(:report_skus AS text[]))
                    ORDER BY record.created_at DESC, record.id DESC
                """),
                {
                    "workspace_id": workspace_id, "store_ref": store_ref,
                    "namespace": namespace, "report_skus": report_skus,
                },
            )
        ).mappings()
        matches: dict[str, dict[tuple[str, ...], tuple[datetime, bool, dict[str, str]]]] = {}
        for row in rows:
            evidence = row["identity"]
            latest = row["latest_identity"] if isinstance(row["latest_identity"], dict) else {}
            observed_at = _observed_at(evidence) or row["created_at"]
            latest_at = _observed_at(latest)
            source_sha = latest.get("source_sha256")
            blocked = False
            if (
                latest_at is not None and latest_at >= observed_at
                and latest.get("release_id") == row["release_id"]
                and latest.get("preview_sha256") == row["preview_sha256"]
                and latest.get("requested_offer_id") == row["seller_offer_id"]
                and isinstance(source_sha, str) and re.fullmatch(r"[a-f0-9]{64}", source_sha)
                and (not evidence.get("seller_scope_sha256")
                     or latest.get("seller_scope_sha256") == evidence["seller_scope_sha256"])
            ):
                status = latest.get("status")
                if status in OZON_IDENTITY_CONFLICTS or status == "MATCHED":
                    observed_at = latest_at
                    blocked = status in OZON_IDENTITY_CONFLICTS or any(
                        latest.get(field) != evidence.get(field) for field in ("offer_id", "product_id", "platform_sku")
                    )
            identity = (row["sku_id"], row["seller_offer_id"], row["platform_product_id"], row["platform_sku"])
            candidates = matches.setdefault(row["report_sku"], {})
            previous = candidates.get(identity)
            if previous is not None and (observed_at, blocked) <= previous[:2]:
                continue
            candidates[identity] = (observed_at, blocked, {
                "sku_id": row["sku_id"], "sku_code": row["sku_code"], "release_id": row["release_id"],
                "seller_offer_id": row["seller_offer_id"], "platform_product_id": row["platform_product_id"],
                "platform_sku": row["platform_sku"],
            })
        links = {}
        requires_review = set()
        for report_sku, candidates in matches.items():
            _, blocked, product = next(iter(candidates.values()))
            if blocked or len(candidates) != 1:
                requires_review.add(report_sku)
            else:
                links[report_sku] = product
        return links, requires_review

    async def get(self, workspace_id: str, release_id: str) -> Release | None:
        row = (
            await self.session.execute(
                text(
                    f"SELECT {_COLUMNS} FROM listing_release"
                    " WHERE workspace_id = :workspace_id AND id = :id AND operation_kind = :kind"
                ),
                {"workspace_id": workspace_id, "id": release_id, "kind": self.operation_kind},
            )
        ).mappings().first()
        return self._to_release(row) if row else None

    async def list(self, workspace_id: str, limit: int = 50) -> list[Release]:
        rows = (
            await self.session.execute(
                text(
                    f"SELECT {_COLUMNS} FROM listing_release"
                    " WHERE workspace_id = :workspace_id AND operation_kind = :kind"
                    " ORDER BY created_at DESC, id DESC LIMIT :limit"
                ),
                {"workspace_id": workspace_id, "limit": limit, "kind": self.operation_kind},
            )
        ).mappings().all()
        return [self._to_release(row) for row in rows]

    async def find_live_by_content(
        self,
        workspace_id: str,
        *,
        platform: str,
        store_ref: str,
        market: str,
        preview_sha256: str,
        statuses: tuple[str, ...],
    ) -> Release | None:
        """同一内容仍在生效态时返回既有记录，避免账本堆重复。"""
        rows = (
            await self.session.execute(
                text(
                    f"SELECT {_COLUMNS} FROM listing_release"
                    " WHERE workspace_id = :workspace_id AND platform = :platform"
                    " AND store_ref = :store_ref AND market = :market"
                    " AND preview_sha256 = :preview_sha256 AND operation_kind = :kind"
                    " AND status IN :statuses"
                    " AND NOT (status = 'APPROVED' AND (approval_expires_at IS NULL OR approval_expires_at <= now()))"
                    " ORDER BY created_at DESC, id DESC LIMIT 1"
                ).bindparams(__import__("sqlalchemy").bindparam("statuses", expanding=True)),
                {
                    "workspace_id": workspace_id,
                    "platform": platform,
                    "store_ref": store_ref,
                    "market": market,
                    "preview_sha256": preview_sha256,
                    "statuses": list(statuses),
                    "kind": self.operation_kind,
                },
            )
        ).mappings().all()
        return self._to_release(rows[0]) if rows else None

    async def find_op(self, workspace_id: str, key: str) -> tuple[str, str] | None:
        row = (
            await self.session.execute(
                text(
                    "SELECT release_id, operation_sha256 FROM listing_release_op"
                    " WHERE workspace_id = :workspace_id"
                    " AND idempotency_key = :idempotency_key"
                ),
                {"workspace_id": workspace_id, "idempotency_key": key},
            )
        ).first()
        return (row[0], row[1]) if row else None

    async def find_submitted(self, release: Release) -> Release | None:
        row = (
            await self.session.execute(
                text(
                    f"SELECT {_COLUMNS} FROM listing_release"
                    " WHERE workspace_id = :workspace_id AND platform = :platform"
                    " AND store_ref = :store_ref AND market = :market AND id <> :id"
                    " AND ("
                    " (status IN ('CONFIRMED', 'SUBMITTING', 'UNKNOWN') AND operation_kind = 'listing' AND :kind = 'listing'"
                    " AND COALESCE(payload_sha256, preview_sha256) = :payload_digest)"
                    " OR (status IN ('CONFIRMED', 'SUBMITTING', 'UNKNOWN') AND operation_kind = :fbs_kind"
                    " AND :posting_number <> '' AND CAST(frozen_json AS jsonb) #>> '{request,posting_number}' = :posting_number)"
                    " OR (status IN ('SUBMITTING', 'UNKNOWN') AND ("
                    " (:offer_id <> '' AND btrim(CAST(frozen_json AS jsonb) ->> 'offer_id') = :offer_id)"
                    " OR (:product_id <> '' AND operation_kind = :price_kind"
                    " AND CAST(preparation_json AS jsonb) ->> 'product_id' = :product_id))))"
                    " ORDER BY CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END, created_at DESC LIMIT 1"
                ),
                {
                    "workspace_id": release.workspace_id, "platform": release.platform,
                    "store_ref": release.store_ref, "market": release.market, "id": release.id,
                    "payload_digest": release.payload_digest, "offer_id": release.offer_id,
                    "kind": release.operation_kind, "product_id": release.price_product_id,
                    "price_kind": OZON_PRICE_OPERATION,
                    "fbs_kind": OZON_FBS_OPERATION, "posting_number": release.fbs_posting_number,
                },
            )
        ).mappings().first()
        return self._to_release(row) if row else None

    async def create(self, release: Release, key: str, operation_sha: str) -> bool:
        try:
            await self.session.execute(
                text(
                    "INSERT INTO listing_release (id, workspace_id, platform,"
                    " store_ref, market, status, frozen_json, preview_sha256,"
                    " freeze_key, created_by, note, attempts, result_json, preparation_json, payload_sha256, operation_kind)"
                    " VALUES (:id, :workspace_id, :platform, :store_ref, :market,"
                    " :status, :frozen_json, :preview_sha256, :freeze_key,"
                    " :created_by, :note, :attempts, :result_json, :preparation_json, :payload_sha256, :operation_kind)"
                ),
                self._row(release),
            )
            await self.session.execute(
                text(
                    "INSERT INTO listing_release_op"
                    " (workspace_id, idempotency_key, release_id, operation_sha256)"
                    " VALUES (:workspace_id, :idempotency_key, :release_id,"
                    " :operation_sha256)"
                ),
                {
                    "workspace_id": release.workspace_id,
                    "idempotency_key": key,
                    "release_id": release.id,
                    "operation_sha256": operation_sha,
                },
            )
            await self._commit_release_change(release.workspace_id)
            return True
        except IntegrityError:
            await self.session.rollback()
            return False

    async def record_readback(self, release: Release, observation: dict[str, Any]) -> Release | None:
        result = await self.session.execute(
            text(
                "UPDATE listing_release SET readback_json = :readback"
                " WHERE workspace_id = :workspace_id AND id = :id AND operation_kind = :kind"
                " AND status = :status AND preview_sha256 = :preview_sha256"
                " AND readback_json IS NOT DISTINCT FROM CAST(:previous AS text)"
                f" RETURNING {_COLUMNS}"
            ),
            {
                "workspace_id": release.workspace_id,
                "id": release.id,
                "kind": self.operation_kind,
                "status": release.status,
                "preview_sha256": release.preview_sha256,
                "readback": canonical(merge_readback(release, observation)),
                "previous": canonical(release.readback) if release.readback is not None else None,
            },
        )
        row = result.mappings().one_or_none()
        if row is None:
            await self.session.rollback()
            return None
        await self._commit_release_change(release.workspace_id)
        return self._to_release(row)

    async def update(
        self,
        release: Release,
        *,
        expected_status: str,
        op_key: str | None = None,
        op_sha: str | None = None,
        expected_readback: str | None = None,
    ) -> bool:
        try:
            if release.status == STATUS_SUBMITTING and expected_status != STATUS_SUBMITTING:
                # Serialize dispatch intent across prepared drafts for the same store.
                await self.lock_dispatch_scope(release.workspace_id, release.platform, release.store_ref, release.market)
                submitted = await self.find_submitted(release)
                if submitted is not None:
                    await self.session.rollback()
                    raise ReleaseError(
                        "listing_release_conflict" if submitted.status == STATUS_CONFIRMED
                        else "listing_release_unknown_requires_refresh"
                    )
            result = await self.session.execute(
                text(
                    "UPDATE listing_release SET status = :status, note = :note,"
                    " attempts = :attempts, approved_by = :approved_by,"
                    " approved_at = :approved_at,"
                    " approval_expires_at = :approval_expires_at,"
                    " rejection_reason = :rejection_reason,"
                    " external_ref = :external_ref, result_json = :result_json,"
                    " updated_at = now()"
                    " WHERE workspace_id = :workspace_id AND id = :id"
                    " AND status = :expected_status AND operation_kind = :operation_kind"
                    " AND (CAST(:expected_readback AS text) IS NULL OR readback_json = :expected_readback)"
                ),
                {**self._row(release), "expected_status": expected_status, "expected_readback": expected_readback},
            )
            if result.rowcount != 1:
                raise _TransitionConflict
            if op_key is not None:
                await self.session.execute(
                    text(
                        "INSERT INTO listing_release_op"
                        " (workspace_id, idempotency_key, release_id,"
                        " operation_sha256)"
                        " VALUES (:workspace_id, :idempotency_key, :release_id,"
                        " :operation_sha256)"
                    ),
                    {
                        "workspace_id": release.workspace_id,
                        "idempotency_key": op_key,
                        "release_id": release.id,
                        "operation_sha256": op_sha or "",
                    },
                )
            await self._commit_release_change(release.workspace_id)
            return True
        except _TransitionConflict:
            await self.session.rollback()
            return False
        except IntegrityError:
            await self.session.rollback()
            return False

    @staticmethod
    def _row(release: Release) -> dict[str, Any]:
        return {
            "id": release.id,
            "workspace_id": release.workspace_id,
            "platform": release.platform,
            "store_ref": release.store_ref,
            "market": release.market,
            "status": release.status,
            "operation_kind": release.operation_kind,
            "frozen_json": json.dumps(
                release.frozen, ensure_ascii=False, separators=(",", ":")
            ),
            "preview_sha256": release.preview_sha256,
            "preparation_json": canonical(release.preparation) if release.preparation is not None else None,
            "payload_sha256": release.payload_sha256,
            "freeze_key": release.freeze_key,
            "created_by": release.created_by,
            "note": release.note,
            "attempts": release.attempts,
            "approved_by": release.approved_by,
            "approved_at": release.approved_at,
            "approval_expires_at": release.approval_expires_at,
            "rejection_reason": release.rejection_reason,
            "external_ref": release.external_ref,
            "result_json": json.dumps(
                release.result, ensure_ascii=False, separators=(",", ":")
            ),
        }

    @staticmethod
    def _to_release(row) -> Release:
        return Release(
            id=row["id"],
            workspace_id=row["workspace_id"],
            platform=row["platform"],
            store_ref=row["store_ref"],
            market=row["market"],
            status=row["status"],
            frozen=json.loads(row["frozen_json"]),
            preview_sha256=row["preview_sha256"],
            freeze_key=row["freeze_key"],
            created_by=row["created_by"],
            note=row["note"] or "",
            attempts=row["attempts"] or 0,
            approved_by=row["approved_by"],
            approved_at=row["approved_at"],
            approval_expires_at=row["approval_expires_at"],
            rejection_reason=row["rejection_reason"] or "",
            external_ref=row["external_ref"] or "",
            result=json.loads(row["result_json"] or "{}"),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            preparation=json.loads(row["preparation_json"]) if row["preparation_json"] is not None else None,
            payload_sha256=row["payload_sha256"],
            readback=json.loads(row["readback_json"]) if row["readback_json"] is not None else None,
            operation_kind=row["operation_kind"],
        )


class _TransitionConflict(Exception):
    pass
