"""Store byte-bound semantic image inspection on render tasks."""

import sqlalchemy as sa
from alembic import op

revision = "20261208_0025"
down_revision = "20261208_0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("render_tasks", sa.Column("image_check", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("render_tasks", "image_check")
