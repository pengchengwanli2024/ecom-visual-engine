"""Keep the identity of local render submissions across worker restarts."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0031"
down_revision = "20261209_0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "comfy_render_dispatches",
        sa.Column("task_id", sa.String(36), primary_key=True),
        sa.Column("queue_generation", sa.Integer(), nullable=False),
        sa.Column("client_id", sa.String(36), nullable=False),
        sa.Column("prompt_id", sa.String(36), nullable=True),
        sa.Column("origin_sha256", sa.String(64), nullable=False),
        sa.Column("next_check_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_comfy_render_dispatches_next_check_at", "comfy_render_dispatches", ["next_check_at"])


def downgrade() -> None:
    op.drop_index("ix_comfy_render_dispatches_next_check_at", table_name="comfy_render_dispatches")
    op.drop_table("comfy_render_dispatches")
