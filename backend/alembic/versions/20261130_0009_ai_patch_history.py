"""persistent AI patch application history

Revision ID: 20261130_0009
Revises: 20261130_0008
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0009"
down_revision: Union[str, Sequence[str], None] = "20261130_0008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ai_patch_events",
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
        sa.Column("node_id", sa.String(length=120), nullable=False),
        sa.Column("patch_id", sa.String(length=128), nullable=False),
        sa.Column("action", sa.String(length=20), nullable=False),
        sa.Column("source_type", sa.String(length=30), nullable=False),
        sa.Column("before_json", sa.JSON(), nullable=False),
        sa.Column("after_json", sa.JSON(), nullable=False),
        sa.Column("actor_id", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "sku_id",
            "node_id",
            "patch_id",
            "action",
            name="uq_ai_patch_event_action",
        ),
    )
    op.create_index(
        "ix_ai_patch_events_workspace_id",
        "ai_patch_events",
        ["workspace_id"],
    )
    op.create_index(
        "ix_ai_patch_events_sku_id",
        "ai_patch_events",
        ["sku_id"],
    )
    op.create_index(
        "ix_ai_patch_events_node_id",
        "ai_patch_events",
        ["node_id"],
    )
    op.create_index(
        "ix_ai_patch_events_patch_id",
        "ai_patch_events",
        ["patch_id"],
    )
    op.create_index(
        "ix_ai_patch_events_action",
        "ai_patch_events",
        ["action"],
    )


def downgrade() -> None:
    op.drop_index("ix_ai_patch_events_action", table_name="ai_patch_events")
    op.drop_index("ix_ai_patch_events_patch_id", table_name="ai_patch_events")
    op.drop_index("ix_ai_patch_events_node_id", table_name="ai_patch_events")
    op.drop_index("ix_ai_patch_events_sku_id", table_name="ai_patch_events")
    op.drop_index("ix_ai_patch_events_workspace_id", table_name="ai_patch_events")
    op.drop_table("ai_patch_events")
