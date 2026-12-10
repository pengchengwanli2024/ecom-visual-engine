"""Record one collection retry outcome per job, independent of job retention."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0030"
down_revision = "20261209_0029"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "intel_collection_retries",
        sa.Column("job_id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("original_job_id", sa.String(36), nullable=False),
        sa.Column("audit_id", sa.String(36), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("snapshot_id", sa.String(36), nullable=True),
    )
    op.create_index("ix_intel_collection_retries_workspace_original", "intel_collection_retries", ["workspace_id", "original_job_id"])
    op.create_index("ix_collection_job_workspace_retry_of", "collection_job", ["workspace_id", "retry_of"])
    op.execute("""
        INSERT INTO intel_collection_retries (job_id, workspace_id, original_job_id, audit_id, status, snapshot_id)
        SELECT DISTINCT ON (j.id) j.id, j.workspace_id, j.retry_of, a.id, j.status, s.id
        FROM audit_events a
        CROSS JOIN LATERAL jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(a.metadata_json::jsonb -> 'retried_ids') = 'array'
                THEN a.metadata_json::jsonb -> 'retried_ids' ELSE '[]'::jsonb END
        ) retry(job_id)
        JOIN collection_job j ON j.id = retry.job_id AND j.workspace_id = a.workspace_id
        JOIN workspaces w ON w.id = j.workspace_id
        LEFT JOIN commerce_snapshot s ON s.id = j.result_json::jsonb ->> 'snapshot_id'
            AND s.workspace_id = j.workspace_id AND s.platform = j.platform
            AND s.store_ref = j.store_ref AND s.kind = j.kind AND j.status = 'SUCCEEDED'
        WHERE a.action = 'INTEL_APPLY' AND a.metadata_json::jsonb ->> 'action' = 'retry_collection'
            AND j.retry_of = a.metadata_json::jsonb #>> '{params,job_id}'
        ORDER BY j.id, a.created_at, a.id
    """)
    op.execute("""
        CREATE FUNCTION record_intel_collection_retry_result() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.status IN ('SUCCEEDED', 'FAILED', 'UNKNOWN', 'CANCELLED') THEN
                UPDATE intel_collection_retries
                SET status = NEW.status, snapshot_id = CASE WHEN NEW.status = 'SUCCEEDED'
                    THEN NEW.result_json::jsonb ->> 'snapshot_id' ELSE NULL END
                WHERE job_id = NEW.id AND workspace_id = NEW.workspace_id
                    AND status IN ('QUEUED', 'RUNNING');
            END IF;
            RETURN NULL;
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER intel_collection_retry_result AFTER UPDATE OF status ON collection_job
        FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION record_intel_collection_retry_result()
    """)


def downgrade() -> None:
    op.execute("DROP TRIGGER intel_collection_retry_result ON collection_job")
    op.execute("DROP FUNCTION record_intel_collection_retry_result()")
    op.drop_index("ix_collection_job_workspace_retry_of", table_name="collection_job")
    op.drop_index("ix_intel_collection_retries_workspace_original", table_name="intel_collection_retries")
    op.drop_table("intel_collection_retries")
