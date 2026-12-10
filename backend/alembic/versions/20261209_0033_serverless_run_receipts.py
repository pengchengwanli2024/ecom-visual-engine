"""Allow opaque Serverless run IDs in durable render receipts."""

from alembic import op
from sqlalchemy import String

revision = "20261209_0033"
down_revision = "20261209_0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("comfy_render_dispatches", "prompt_id", existing_type=String(36), type_=String(256))


def downgrade() -> None:
    op.alter_column("comfy_render_dispatches", "prompt_id", existing_type=String(256), type_=String(36))
