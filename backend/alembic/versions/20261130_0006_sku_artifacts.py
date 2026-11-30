"""persisted SKU artifacts

Revision ID: 20261130_0006
Revises: 20261130_0005
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0006"
down_revision: Union[str, Sequence[str], None] = "20261130_0005"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "sku_artifacts",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "workspace_id",
            sa.String(length=36),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "sku_id",
            sa.String(length=36),
            sa.ForeignKey("sku_projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("artifact_type", sa.String(length=40), nullable=False),
        sa.Column("url", sa.String(length=500), nullable=False),
        sa.Column("label", sa.String(length=200), nullable=True),
        sa.Column("meta_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_sku_artifacts_workspace_id", "sku_artifacts", ["workspace_id"]
    )
    op.create_index("ix_sku_artifacts_sku_id", "sku_artifacts", ["sku_id"])
    op.create_index(
        "ix_sku_artifacts_artifact_type", "sku_artifacts", ["artifact_type"]
    )


def downgrade() -> None:
    op.drop_index("ix_sku_artifacts_artifact_type", table_name="sku_artifacts")
    op.drop_index("ix_sku_artifacts_sku_id", table_name="sku_artifacts")
    op.drop_index("ix_sku_artifacts_workspace_id", table_name="sku_artifacts")
    op.drop_table("sku_artifacts")
