"""workspace-scoped listing release and idempotency ledger

Revision ID: 20261130_0014
Revises: 20261130_0013
"""
from alembic import op
import sqlalchemy as sa

revision = "20261130_0014"
down_revision = "20261130_0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "listing_release",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("platform", sa.String(32), nullable=False),
        sa.Column("store_ref", sa.String(120), nullable=False),
        sa.Column("market", sa.String(16), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("frozen_json", sa.Text(), nullable=False),
        sa.Column("preview_sha256", sa.String(64), nullable=False),
        sa.Column("freeze_key", sa.String(160), nullable=False),
        sa.Column("created_by", sa.String(64), nullable=False),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("approved_by", sa.String(64), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approval_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("rejection_reason", sa.Text(), nullable=False, server_default=""),
        sa.Column("external_ref", sa.String(240), nullable=False, server_default=""),
        sa.Column("result_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
    )
    op.create_index(
        "ix_listing_release_workspace_status",
        "listing_release",
        ["workspace_id", "status"],
    )
    op.create_index(
        "ix_listing_release_workspace_created",
        "listing_release",
        ["workspace_id", "created_at"],
    )
    op.create_table(
        "listing_release_op",
        sa.Column("workspace_id", sa.String(64), primary_key=True),
        sa.Column("idempotency_key", sa.String(160), primary_key=True),
        sa.Column(
            "release_id",
            sa.String(36),
            sa.ForeignKey("listing_release.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("operation_sha256", sa.String(64), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
    )


def downgrade() -> None:
    op.drop_table("listing_release_op")
    op.drop_index("ix_listing_release_workspace_created", table_name="listing_release")
    op.drop_index("ix_listing_release_workspace_status", table_name="listing_release")
    op.drop_table("listing_release")
