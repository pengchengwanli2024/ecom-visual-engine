"""Store immutable listing preparation separately from the marketplace payload."""

import sqlalchemy as sa
from alembic import op

revision = "20261208_0022"
down_revision = "20261203_0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("listing_release", sa.Column("preparation_json", sa.Text(), nullable=True))
    op.add_column("listing_release", sa.Column("payload_sha256", sa.String(64), nullable=True))


def downgrade() -> None:
    prepared = op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM listing_release WHERE preparation_json IS NOT NULL)"))
    if prepared:
        raise RuntimeError("Restore the pre-upgrade database snapshot to preserve listing approval integrity")
    op.drop_column("listing_release", "payload_sha256")
    op.drop_column("listing_release", "preparation_json")
