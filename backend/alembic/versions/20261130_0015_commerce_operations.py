"""commerce snapshots, collection jobs and read-only operating overview

Revision ID: 20261130_0015
Revises: 20261130_0014
"""
from alembic import op
import sqlalchemy as sa

revision = "20261130_0015"
down_revision = "20261130_0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "commerce_snapshot",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("platform", sa.String(32), nullable=False),
        sa.Column("store_ref", sa.String(120), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("observed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source_ref", sa.String(500), nullable=False, server_default=""),
        sa.Column("source_sha256", sa.String(64), nullable=False),
        sa.Column("payload_json", sa.Text(), nullable=False),
        sa.Column("created_by", sa.String(64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index(
        "ix_commerce_snapshot_lookup",
        "commerce_snapshot",
        ["workspace_id", "platform", "store_ref", "kind", "observed_at"],
    )
    op.create_table(
        "collection_job",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("platform", sa.String(32), nullable=False),
        sa.Column("store_ref", sa.String(120), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("idempotency_key", sa.String(160), nullable=False),
        sa.Column("operation_sha256", sa.String(64), nullable=False),
        sa.Column("requested_by", sa.String(64), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("cancel_requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("error_code", sa.String(160), nullable=False, server_default=""),
        sa.Column("progress_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("result_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("retry_of", sa.String(36), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.UniqueConstraint(
            "workspace_id",
            "idempotency_key",
            name="uq_collection_job_workspace_idempotency",
        ),
    )
    op.create_index(
        "ix_collection_job_workspace_status",
        "collection_job",
        ["workspace_id", "status", "created_at"],
    )
    op.create_index(
        "ix_collection_job_lease",
        "collection_job",
        ["status", "lease_expires_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_collection_job_lease", table_name="collection_job")
    op.drop_index("ix_collection_job_workspace_status", table_name="collection_job")
    op.drop_table("collection_job")
    op.drop_index("ix_commerce_snapshot_lookup", table_name="commerce_snapshot")
    op.drop_table("commerce_snapshot")
