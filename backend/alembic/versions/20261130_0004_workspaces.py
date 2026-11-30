"""workspace and tenant isolation

Revision ID: 20261130_0004
Revises: 20261130_0003
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0004"
down_revision: Union[str, Sequence[str], None] = "20261130_0003"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

DEFAULT_WORKSPACE_ID = "workspace_default"
TENANT_TABLES = (
    "brand_presets",
    "sku_projects",
    "layout_templates",
    "assets",
    "workflow_runs",
)


def upgrade() -> None:
    op.create_table(
        "workspaces",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("slug", sa.String(length=120), nullable=False, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "workspace_members",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "workspace_id",
            sa.String(length=36),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("role", sa.String(length=20), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "workspace_id", "user_id", name="uq_workspace_member_user"
        ),
    )
    op.create_index(
        "ix_workspace_members_workspace_id",
        "workspace_members",
        ["workspace_id"],
    )
    op.create_index(
        "ix_workspace_members_user_id", "workspace_members", ["user_id"]
    )
    op.execute(
        sa.text(
            """
            INSERT INTO workspaces (id, name, slug, created_at)
            VALUES (:id, '默认工作区', 'default', CURRENT_TIMESTAMP)
            """
        ).bindparams(id=DEFAULT_WORKSPACE_ID)
    )
    op.execute(
        sa.text(
            """
            INSERT INTO workspace_members
                (id, workspace_id, user_id, role, created_at)
            VALUES
                ('member_owner_default', :workspace_id, 'user_owner', 'admin',
                 CURRENT_TIMESTAMP)
            """
        ).bindparams(workspace_id=DEFAULT_WORKSPACE_ID)
    )

    for table in TENANT_TABLES:
        op.add_column(
            table,
            sa.Column(
                "workspace_id",
                sa.String(length=36),
                sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
                nullable=True,
            ),
        )
        op.execute(
            sa.text(
                f"UPDATE {table} SET workspace_id = :workspace_id "
                "WHERE workspace_id IS NULL"
            ).bindparams(workspace_id=DEFAULT_WORKSPACE_ID)
        )
        op.alter_column(table, "workspace_id", nullable=False)
        op.create_index(
            f"ix_{table}_workspace_id", table, ["workspace_id"]
        )


def downgrade() -> None:
    for table in reversed(TENANT_TABLES):
        op.drop_index(f"ix_{table}_workspace_id", table_name=table)
        op.drop_column(table, "workspace_id")
    op.drop_index("ix_workspace_members_user_id", table_name="workspace_members")
    op.drop_index(
        "ix_workspace_members_workspace_id", table_name="workspace_members"
    )
    op.drop_table("workspace_members")
    op.drop_table("workspaces")
