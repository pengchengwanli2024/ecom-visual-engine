"""listing release external ref and rejection reason

Revision ID: 20261130_0017
Revises: 20261130_0016
"""
from alembic import op
import sqlalchemy as sa

revision = "20261130_0017"
down_revision = "20261130_0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("listing_release", sa.Column("external_ref", sa.String(200), nullable=False, server_default=""))
    op.add_column("listing_release", sa.Column("rejection_reason", sa.Text(), nullable=False, server_default=""))


def downgrade() -> None:
    op.drop_column("listing_release", "rejection_reason")
    op.drop_column("listing_release", "external_ref")
