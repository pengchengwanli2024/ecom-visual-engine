"""workflow run resume lineage

Revision ID: 20261130_0011
Revises: 20261130_0010
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0011"
down_revision: Union[str, Sequence[str], None] = "20261130_0010"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "workflow_runs",
        sa.Column("resumed_from_run_id", sa.String(length=36), nullable=True),
    )
    op.create_foreign_key(
        "fk_workflow_runs_resumed_from",
        "workflow_runs",
        "workflow_runs",
        ["resumed_from_run_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_workflow_runs_resumed_from_run_id",
        "workflow_runs",
        ["resumed_from_run_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_workflow_runs_resumed_from_run_id",
        table_name="workflow_runs",
    )
    op.drop_constraint(
        "fk_workflow_runs_resumed_from",
        "workflow_runs",
        type_="foreignkey",
    )
    op.drop_column("workflow_runs", "resumed_from_run_id")
