"""PostgreSQL store for commerce collection jobs and immutable snapshots."""
from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.commerce.collection_scope import CollectionScope
from app.commerce.collection_service import CollectionJob, Snapshot, utc_now

_JOB_COLUMNS = (
    "id, workspace_id, platform, store_ref, kind, status, idempotency_key,"
    " operation_sha256, requested_by, attempts, max_attempts,"
    " cancel_requested_at, lease_expires_at, heartbeat_at, error_code,"
    " progress_json, result_json, retry_of, created_at, updated_at"
)
_SNAPSHOT_COLUMNS = (
    "id, workspace_id, platform, store_ref, kind, observed_at, source_ref,"
    " source_sha256, payload_json, created_by, created_at"
)


class PgSnapshotStore:
    def __init__(self, session: AsyncSession, *, commit_creation: bool = True) -> None:
        self.session = session
        self.commit_creation = commit_creation

    async def create_job(self, job: CollectionJob) -> bool:
        result = await self.session.execute(
            text(
                "INSERT INTO collection_job (id, workspace_id, platform,"
                " store_ref, kind, status, idempotency_key, operation_sha256,"
                " requested_by, attempts, max_attempts, progress_json,"
                " result_json, retry_of)"
                " VALUES (:id, :workspace_id, :platform, :store_ref, :kind,"
                " :status, :idempotency_key, :operation_sha256, :requested_by,"
                " :attempts, :max_attempts, :progress_json, :result_json, :retry_of)"
                " ON CONFLICT (workspace_id, idempotency_key) DO NOTHING"
            ),
            self._job_row(job),
        )
        if self.commit_creation:
            await self.session.commit()
        return result.rowcount == 1

    async def get_job(self, workspace_id: str, job_id: str, *, for_update: bool = False) -> CollectionJob | None:
        row = (
            await self.session.execute(
                text(
                    f"SELECT {_JOB_COLUMNS} FROM collection_job"
                    " WHERE workspace_id = :workspace_id AND id = :id"
                    + (" FOR UPDATE" if for_update else "")
                ),
                {"workspace_id": workspace_id, "id": job_id},
            )
        ).mappings().first()
        return self._to_job(row) if row else None

    async def find_job_by_idempotency(
        self, workspace_id: str, idempotency_key: str
    ) -> CollectionJob | None:
        row = (
            await self.session.execute(
                text(
                    f"SELECT {_JOB_COLUMNS} FROM collection_job"
                    " WHERE workspace_id = :workspace_id"
                    " AND idempotency_key = :idempotency_key"
                ),
                {
                    "workspace_id": workspace_id,
                    "idempotency_key": idempotency_key,
                },
            )
        ).mappings().first()
        return self._to_job(row) if row else None

    async def list_jobs(
        self, workspace_id: str, limit: int = 50
    ) -> list[CollectionJob]:
        rows = (
            await self.session.execute(
                text(
                    f"SELECT {_JOB_COLUMNS} FROM collection_job"
                    " WHERE workspace_id = :workspace_id"
                    " ORDER BY created_at DESC, id DESC LIMIT :limit"
                ),
                {"workspace_id": workspace_id, "limit": limit},
            )
        ).mappings().all()
        return [self._to_job(row) for row in rows]

    async def update_job(
        self,
        job: CollectionJob,
        *,
        expected_statuses: set[str],
        expected_cancel: bool | None = None,
    ) -> bool:
        status_params = {
            f"status_{index}": status
            for index, status in enumerate(sorted(expected_statuses))
        }
        where = [
            "workspace_id = :workspace_id",
            "id = :id",
            "status IN ("
            + ", ".join(f":{key}" for key in status_params)
            + ")",
        ]
        if expected_cancel is True:
            where.append("cancel_requested_at IS NOT NULL")
        elif expected_cancel is False:
            where.append("cancel_requested_at IS NULL")
        result = await self.session.execute(
            text(
                "UPDATE collection_job SET status = :status, attempts = :attempts,"
                " cancel_requested_at = :cancel_requested_at,"
                " lease_expires_at = :lease_expires_at,"
                " heartbeat_at = :heartbeat_at, error_code = :error_code,"
                " progress_json = :progress_json, result_json = :result_json,"
                " updated_at = now() WHERE " + " AND ".join(where)
            ),
            {**self._job_row(job), **status_params},
        )
        await self.session.commit()
        return result.rowcount == 1

    async def claim_job(
        self, job_id: str, lease_seconds: int
    ) -> CollectionJob | None:
        row = (
            await self.session.execute(
                text(
                    "UPDATE collection_job SET status = 'RUNNING',"
                    " attempts = attempts + 1, heartbeat_at = now(),"
                    " lease_expires_at = now() + (:lease_seconds * interval '1 second'),"
                    " progress_json = :progress_json, updated_at = now()"
                    " WHERE id = :id AND status = 'QUEUED'"
                    " RETURNING " + _JOB_COLUMNS
                ),
                {
                    "id": job_id,
                    "lease_seconds": lease_seconds,
                    "progress_json": json.dumps(
                        {"percent": 5, "stage": "running"}
                    ),
                },
            )
        ).mappings().first()
        await self.session.commit()
        return self._to_job(row) if row else None

    async def complete_job(self, job: CollectionJob, snapshot: Snapshot) -> bool:
        result = await self.session.execute(
            text(
                "UPDATE collection_job SET status = 'SUCCEEDED', error_code = '',"
                " progress_json = :progress_json, result_json = :result_json,"
                " updated_at = now() WHERE workspace_id = :workspace_id"
                " AND id = :id AND status = 'RUNNING'"
                " AND cancel_requested_at IS NULL"
            ),
            {
                "workspace_id": job.workspace_id,
                "id": job.id,
                "progress_json": json.dumps(job.progress),
                "result_json": json.dumps(job.result),
            },
        )
        if result.rowcount != 1:
            await self.session.rollback()
            return False
        await self.session.execute(
            text(
                "INSERT INTO commerce_snapshot (id, workspace_id, platform,"
                " store_ref, kind, observed_at, source_ref, source_sha256,"
                " payload_json, created_by, created_at)"
                " VALUES (:id, :workspace_id, :platform, :store_ref, :kind,"
                " :observed_at, :source_ref, :source_sha256, :payload_json,"
                " :created_by, :created_at)"
            ),
            self._snapshot_row(snapshot),
        )
        await self.session.commit()
        return True

    async def latest_snapshot(
        self, workspace_id: str, platform: str, store_ref: str, kind: str
    ) -> Snapshot | None:
        scope = CollectionScope(workspace_id, platform, store_ref)
        snapshots = await self.latest_store_snapshots(workspace_id, (scope,))
        return next((snapshot for snapshot in snapshots if snapshot.kind == kind), None)

    async def latest_pair(
        self, workspace_id: str, platform: str, store_ref: str, *, now: datetime | None = None,
    ) -> tuple[Snapshot | None, Snapshot | None]:
        scope = CollectionScope(workspace_id, platform, store_ref)
        snapshots = await self.latest_store_snapshots(workspace_id, (scope,), now=now)
        by_kind = {snapshot.kind: snapshot for snapshot in snapshots}
        return by_kind.get("sales"), by_kind.get("inventory")

    async def latest_store_snapshots(
        self, workspace_id: str, stores: tuple[CollectionScope, ...], *, now: datetime | None = None,
    ) -> list[Snapshot]:
        scopes = [
            {"platform": store.platform, "store_ref": store.store_ref}
            for store in stores if store.workspace_id == workspace_id
        ]
        if not scopes:
            return []
        # Prefer timestamp-consistent records, but return an invalid record if
        # it is all we have so callers can explain why the store is on hold.
        rows = (
            await self.session.execute(
                text(f"""
                    WITH scoped AS (
                        SELECT {_SNAPSHOT_COLUMNS},
                            CAST(payload_json AS jsonb) ->> 'period_start' AS period_start,
                            CAST(payload_json AS jsonb) ->> 'period_end' AS period_end
                        FROM commerce_snapshot
                        JOIN jsonb_to_recordset(CAST(:scopes AS jsonb)) AS allowed(platform text, store_ref text)
                          USING (platform, store_ref)
                        WHERE workspace_id = :workspace_id AND kind IN ('sales', 'inventory')
                    )
                    SELECT DISTINCT ON (platform, store_ref, kind) {_SNAPSHOT_COLUMNS}
                    FROM scoped
                    ORDER BY platform, store_ref, kind,
                        CASE
                            WHEN observed_at > LEAST(created_at, CAST(:now AS timestamptz)) THEN FALSE
                            WHEN kind = 'inventory' THEN TRUE
                            WHEN period_start ~ '(Z|[+-][0-9]{{2}}:[0-9]{{2}})$'
                             AND period_end ~ '(Z|[+-][0-9]{{2}}:[0-9]{{2}})$'
                             AND pg_input_is_valid(period_start, 'timestamp with time zone')
                             AND pg_input_is_valid(period_end, 'timestamp with time zone')
                            THEN CAST(period_end AS timestamptz) BETWEEN CAST(period_start AS timestamptz) AND observed_at
                            ELSE FALSE
                        END DESC,
                        observed_at DESC, created_at DESC, id DESC
                """),
                {"workspace_id": workspace_id, "scopes": json.dumps(scopes), "now": now or utc_now()},
            )
        ).mappings()
        return [self._to_snapshot(row) for row in rows]

    async def recover_stale(self, workspace_id: str | None = None) -> int:
        where = "status = 'RUNNING' AND lease_expires_at <= now()"
        params: dict[str, Any] = {}
        if workspace_id:
            where += " AND workspace_id = :workspace_id"
            params["workspace_id"] = workspace_id
        result = await self.session.execute(
            text(
                "UPDATE collection_job SET status = 'UNKNOWN',"
                " error_code = 'collection_worker_interrupted',"
                " progress_json = :progress_json, updated_at = now() WHERE " + where
            ),
            {
                **params,
                "progress_json": json.dumps(
                    {"percent": 0, "stage": "outcome_unknown"}
                ),
            },
        )
        await self.session.commit()
        return int(result.rowcount or 0)

    async def queued_job_ids(self, limit: int = 100) -> list[str]:
        rows = (
            await self.session.execute(
                text(
                    "SELECT id FROM collection_job WHERE status = 'QUEUED'"
                    " ORDER BY created_at, id LIMIT :limit"
                ),
                {"limit": limit},
            )
        ).all()
        return [str(row[0]) for row in rows]

    @staticmethod
    def _job_row(job: CollectionJob) -> dict[str, Any]:
        return {
            "id": job.id,
            "workspace_id": job.workspace_id,
            "platform": job.platform,
            "store_ref": job.store_ref,
            "kind": job.kind,
            "status": job.status,
            "idempotency_key": job.idempotency_key,
            "operation_sha256": job.operation_sha256,
            "requested_by": job.requested_by,
            "attempts": job.attempts,
            "max_attempts": job.max_attempts,
            "cancel_requested_at": job.cancel_requested_at,
            "lease_expires_at": job.lease_expires_at,
            "heartbeat_at": job.heartbeat_at,
            "error_code": job.error_code,
            "progress_json": json.dumps(job.progress, ensure_ascii=False),
            "result_json": json.dumps(job.result, ensure_ascii=False),
            "retry_of": job.retry_of,
            "created_at": job.created_at,
            "updated_at": job.updated_at,
        }

    @staticmethod
    def _snapshot_row(snapshot: Snapshot) -> dict[str, Any]:
        return {
            "id": snapshot.id,
            "workspace_id": snapshot.workspace_id,
            "platform": snapshot.platform,
            "store_ref": snapshot.store_ref,
            "kind": snapshot.kind,
            "observed_at": snapshot.observed_at,
            "source_ref": snapshot.source_ref,
            "source_sha256": snapshot.source_sha256,
            "payload_json": json.dumps(
                snapshot.payload, ensure_ascii=False, separators=(",", ":")
            ),
            "created_by": snapshot.created_by,
            "created_at": snapshot.created_at,
        }

    @staticmethod
    def _to_job(row) -> CollectionJob:
        return CollectionJob(
            id=row["id"],
            workspace_id=row["workspace_id"],
            platform=row["platform"],
            store_ref=row["store_ref"],
            kind=row["kind"],
            status=row["status"],
            idempotency_key=row["idempotency_key"],
            operation_sha256=row["operation_sha256"],
            requested_by=row["requested_by"],
            attempts=row["attempts"] or 0,
            max_attempts=row["max_attempts"] or 2,
            cancel_requested_at=row["cancel_requested_at"],
            lease_expires_at=row["lease_expires_at"],
            heartbeat_at=row["heartbeat_at"],
            error_code=row["error_code"] or "",
            progress=json.loads(row["progress_json"] or "{}"),
            result=json.loads(row["result_json"] or "{}"),
            retry_of=row["retry_of"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _to_snapshot(row) -> Snapshot:
        return Snapshot(
            id=row["id"],
            workspace_id=row["workspace_id"],
            platform=row["platform"],
            store_ref=row["store_ref"],
            kind=row["kind"],
            observed_at=row["observed_at"],
            source_ref=row["source_ref"] or "",
            source_sha256=row["source_sha256"],
            payload=json.loads(row["payload_json"]),
            created_by=row["created_by"],
            created_at=row["created_at"],
        )
