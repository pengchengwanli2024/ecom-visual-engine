"""encrypted workspace OAuth credentials

Revision ID: 20261130_0007
Revises: 20261130_0006
Create Date: 2026-11-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261130_0007"
down_revision: Union[str, Sequence[str], None] = "20261130_0006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "oauth_credentials",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "workspace_id",
            sa.String(length=36),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("provider", sa.String(length=40), nullable=False),
        sa.Column("encrypted_token", sa.Text(), nullable=False),
        sa.Column("account_label", sa.String(length=200), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "workspace_id", "provider", name="uq_oauth_workspace_provider"
        ),
    )
    op.create_index(
        "ix_oauth_credentials_workspace_id",
        "oauth_credentials",
        ["workspace_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_oauth_credentials_workspace_id", table_name="oauth_credentials"
    )
    op.drop_table("oauth_credentials")
