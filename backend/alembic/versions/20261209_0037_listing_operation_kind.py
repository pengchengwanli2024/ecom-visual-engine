"""Separate existing listing records from price changes in the dispatch ledger."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0037"
down_revision = "20261209_0036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "listing_release",
        sa.Column("operation_kind", sa.String(20), server_default="listing", nullable=False),
    )


def downgrade() -> None:
    kinds = op.get_bind().execute(sa.text(
        "SELECT 1 FROM listing_release WHERE operation_kind <> 'listing' LIMIT 1"
    ))
    if kinds.scalar() is not None:
        raise RuntimeError("Price release evidence cannot be preserved by this downgrade.")
    op.drop_column("listing_release", "operation_kind")
