"""optimistic canvas draft revisions

Revision ID: 20261130_0012
Revises: 20261130_0011
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0012"
down_revision: Union[str, Sequence[str], None] = "20261130_0011"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "sku_projects",
        sa.Column("canvas_revision", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("sku_projects", "canvas_revision")
