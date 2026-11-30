"""workflow draft and published versions

Revision ID: 20261130_0002
Revises: 20241128_0001
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0002"
down_revision: Union[str, Sequence[str], None] = "20241128_0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "sku_projects",
        sa.Column("published_canvas_json", sa.JSON(), nullable=True),
    )
    op.add_column(
        "sku_projects",
        sa.Column(
            "canvas_version",
            sa.Integer(),
            nullable=False,
            server_default="0",
        ),
    )
    op.add_column(
        "sku_projects",
        sa.Column("canvas_published_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("sku_projects", "canvas_published_at")
    op.drop_column("sku_projects", "canvas_version")
    op.drop_column("sku_projects", "published_canvas_json")
