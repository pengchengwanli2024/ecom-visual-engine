"""render task cancellation, heartbeat and timeout controls

Revision ID: 20261130_0010
Revises: 20261130_0009
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0010"
down_revision: Union[str, Sequence[str], None] = "20261130_0009"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "render_tasks",
        sa.Column(
            "timeout_seconds",
            sa.Integer(),
            nullable=False,
            server_default="600",
        ),
    )
    op.add_column(
        "render_tasks",
        sa.Column(
            "queue_generation",
            sa.Integer(),
            nullable=False,
            server_default="0",
        ),
    )
    op.add_column(
        "render_tasks",
        sa.Column("cancel_requested_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "render_tasks",
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "render_tasks",
        sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "render_tasks",
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("render_tasks", "finished_at")
    op.drop_column("render_tasks", "heartbeat_at")
    op.drop_column("render_tasks", "started_at")
    op.drop_column("render_tasks", "cancel_requested_at")
    op.drop_column("render_tasks", "queue_generation")
    op.drop_column("render_tasks", "timeout_seconds")
