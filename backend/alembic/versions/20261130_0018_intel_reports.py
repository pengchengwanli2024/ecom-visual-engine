"""operations intelligence reports

Revision ID: 20261130_0018
Revises: 20261130_0017
"""
from alembic import op
import sqlalchemy as sa

revision = "20261130_0018"
down_revision = "20261130_0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "intel_report",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("window_hours", sa.Integer(), nullable=False, server_default="24"),
        sa.Column(
            "generated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("created_by", sa.String(64), nullable=False, server_default=""),
        sa.Column("summary_json", sa.JSON(), nullable=True),
        sa.Column("payload_json", sa.JSON(), nullable=True),
        sa.Column("markdown", sa.Text(), nullable=False, server_default=""),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index(
        "ix_intel_report_workspace_created",
        "intel_report",
        ["workspace_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_intel_report_workspace_created", table_name="intel_report")
    op.drop_table("intel_report")
