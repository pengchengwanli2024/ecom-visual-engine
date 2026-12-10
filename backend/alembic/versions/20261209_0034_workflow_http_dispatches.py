"""Persist unresolved workflow HTTP writes independently of run records."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0034"
down_revision = "20261209_0033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workflow_http_dispatches",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("sku_id", sa.String(36), nullable=False),
        sa.Column("run_id", sa.String(36)),
        sa.Column("actor_id", sa.String(36)),
        sa.Column("node_id", sa.String(120), nullable=False),
        sa.Column("target_sha256", sa.String(64), nullable=False),
        sa.Column("target_host", sa.String(253), nullable=False),
        sa.Column("method", sa.String(5), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("returned_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("workspace_id", "sku_id", "target_sha256", name="uq_workflow_http_dispatch_target"),
    )


def downgrade() -> None:
    op.drop_table("workflow_http_dispatches")
