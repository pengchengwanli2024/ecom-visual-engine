"""workflow run idempotency, cancellation and timeout controls

Revision ID: 20261130_0008
Revises: 20261130_0007
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0008"
down_revision: Union[str, Sequence[str], None] = "20261130_0007"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "workflow_runs",
        sa.Column("checkpoint_json", sa.JSON(), nullable=False, server_default="{}"),
    )
    op.add_column(
        "workflow_runs",
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
    )
    op.add_column(
        "workflow_runs",
        sa.Column(
            "timeout_seconds",
            sa.Integer(),
            nullable=False,
            server_default="300",
        ),
    )
    op.add_column(
        "workflow_runs",
        sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "workflow_runs",
        sa.Column("cancel_requested_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "workflow_runs",
        sa.Column("last_node_id", sa.String(length=120), nullable=True),
    )
    op.create_index(
        "ix_workflow_runs_idempotency_key",
        "workflow_runs",
        ["idempotency_key"],
    )
    op.create_unique_constraint(
        "uq_workflow_run_sku_idempotency",
        "workflow_runs",
        ["sku_id", "idempotency_key"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_workflow_run_sku_idempotency",
        "workflow_runs",
        type_="unique",
    )
    op.drop_index(
        "ix_workflow_runs_idempotency_key",
        table_name="workflow_runs",
    )
    op.drop_column("workflow_runs", "last_node_id")
    op.drop_column("workflow_runs", "cancel_requested_at")
    op.drop_column("workflow_runs", "heartbeat_at")
    op.drop_column("workflow_runs", "timeout_seconds")
    op.drop_column("workflow_runs", "idempotency_key")
    op.drop_column("workflow_runs", "checkpoint_json")
