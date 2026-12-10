"""Record the approved source frame and decoded video evidence."""

import sqlalchemy as sa
from alembic import op

revision = "20261208_0023"
down_revision = "20261208_0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("render_tasks", sa.Column("video_approval", sa.JSON(), nullable=True))
    op.add_column("render_tasks", sa.Column("video_check", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("render_tasks", "video_check")
    op.drop_column("render_tasks", "video_approval")
