"""PostgreSQL implementation of the workspace-scoped release ledger."""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.listing_release import Release

_COLUMNS = (
    "id, workspace_id, platform, store_ref, market, status, frozen_json,"
    " preview_sha256, freeze_key, created_by, note, attempts, approved_by,"
    " approved_at, approval_expires_at, rejection_reason, external_ref,"
    " result_json, created_at, updated_at"
)


class PgStore:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get(self, workspace_id: str, release_id: str) -> Release | None:
        row = (
            await self.session.execute(
                text(
                    f"SELECT {_COLUMNS} FROM listing_release"
                    " WHERE workspace_id = :workspace_id AND id = :id"
                ),
                {"workspace_id": workspace_id, "id": release_id},
            )
        ).mappings().first()
        return self._to_release(row) if row else None

    async def list(self, workspace_id: str, limit: int = 50) -> list[Release]:
        rows = (
            await self.session.execute(
                text(
                    f"SELECT {_COLUMNS} FROM listing_release"
                    " WHERE workspace_id = :workspace_id"
                    " ORDER BY created_at DESC, id DESC LIMIT :limit"
                ),
                {"workspace_id": workspace_id, "limit": limit},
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
                    " AND preview_sha256 = :preview_sha256"
                    " AND status IN :statuses"
                    " ORDER BY created_at DESC, id DESC LIMIT 1"
                ).bindparams(__import__("sqlalchemy").bindparam("statuses", expanding=True)),
                {
                    "workspace_id": workspace_id,
                    "platform": platform,
                    "store_ref": store_ref,
                    "market": market,
                    "preview_sha256": preview_sha256,
                    "statuses": list(statuses),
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

    async def create(self, release: Release, key: str, operation_sha: str) -> bool:
        try:
            await self.session.execute(
                text(
                    "INSERT INTO listing_release (id, workspace_id, platform,"
                    " store_ref, market, status, frozen_json, preview_sha256,"
                    " freeze_key, created_by, note, attempts, result_json)"
                    " VALUES (:id, :workspace_id, :platform, :store_ref, :market,"
                    " :status, :frozen_json, :preview_sha256, :freeze_key,"
                    " :created_by, :note, :attempts, :result_json)"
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
            await self.session.commit()
            return True
        except IntegrityError:
            await self.session.rollback()
            return False

    async def update(
        self,
        release: Release,
        *,
        expected_status: str,
        op_key: str | None = None,
        op_sha: str | None = None,
    ) -> bool:
        try:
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
                    " AND status = :expected_status"
                ),
                {**self._row(release), "expected_status": expected_status},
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
            await self.session.commit()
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
            "frozen_json": json.dumps(
                release.frozen, ensure_ascii=False, separators=(",", ":")
            ),
            "preview_sha256": release.preview_sha256,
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
        )


class _TransitionConflict(Exception):
    pass
