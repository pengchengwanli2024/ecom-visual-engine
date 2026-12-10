"""Store independent Ozon identity evidence on the listing release."""

import sqlalchemy as sa
from alembic import op

revision = "20261208_0024"
down_revision = "20261208_0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("listing_release", sa.Column("readback_json", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("listing_release", "readback_json")
