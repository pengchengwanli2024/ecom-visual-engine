"""sku cost profile for unit economics advice

Revision ID: 20261201_0019
Revises: 20261130_0018
"""
from alembic import op
import sqlalchemy as sa

revision = "20261201_0019"
down_revision = "20261130_0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("sku_projects", sa.Column("cost_profile", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("sku_projects", "cost_profile")
