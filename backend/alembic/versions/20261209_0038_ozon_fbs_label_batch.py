"""Persist asynchronous Seller label task IDs for confirmed packages."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0038"
down_revision = "20261209_0037"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ozon_fbs_label_batch",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("release_id", sa.String(36), sa.ForeignKey("listing_release.id", ondelete="CASCADE"), nullable=False),
        sa.Column("posting_numbers", sa.JSON(), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("tasks", sa.JSON(), nullable=False),
        sa.Column("missing_postings", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_ozon_fbs_label_batch_release_id", "ozon_fbs_label_batch", ["release_id"])


def downgrade() -> None:
    if op.get_bind().execute(sa.text("SELECT 1 FROM ozon_fbs_label_batch LIMIT 1")).scalar():
        raise RuntimeError("Seller label task records cannot be preserved by this downgrade.")
    op.drop_table("ozon_fbs_label_batch")
