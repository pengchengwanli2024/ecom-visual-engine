"""Record a human review against exact source and delivery media."""

import sqlalchemy as sa
from alembic import op

revision = "20261208_0026"
down_revision = "20261208_0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("render_tasks", "sku_artifacts"):
        op.add_column(table, sa.Column("media_review", sa.JSON(), nullable=True))


def downgrade() -> None:
    for table in ("sku_artifacts", "render_tasks"):
        op.drop_column(table, "media_review")
