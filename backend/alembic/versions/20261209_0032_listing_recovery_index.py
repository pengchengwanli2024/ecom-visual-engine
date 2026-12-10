"""Index listing submissions awaiting receipts for the worker's recovery scan."""

from alembic import op
from sqlalchemy import text

revision = "20261209_0032"
down_revision = "20261209_0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_listing_release_submitting", "listing_release", ["updated_at", "id"],
        postgresql_where=text("status = 'SUBMITTING'"),
    )


def downgrade() -> None:
    op.drop_index("ix_listing_release_submitting", table_name="listing_release")
