"""Keep restored render dispatches out of automatic recovery."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0035"
down_revision = "20261209_0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("comfy_render_dispatches", sa.Column("restore_held_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("comfy_render_dispatches", "restore_held_at")
