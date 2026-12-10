"""Keep restored operations reports out of outbound delivery."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0036"
down_revision = "20261209_0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("intel_report", sa.Column("restore_held_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("intel_report", "restore_held_at")
