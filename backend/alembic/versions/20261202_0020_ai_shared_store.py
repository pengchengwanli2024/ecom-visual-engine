"""shared ai memory and skills

Revision ID: 20261202_0020
Revises: 20261201_0019
"""
from alembic import op
import sqlalchemy as sa

revision = "20261202_0020"
down_revision = "20261201_0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_skill",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("slug", sa.String(80), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("when_to_use", sa.Text(), nullable=False, server_default=""),
        sa.Column("body", sa.Text(), nullable=False, server_default=""),
        sa.Column("tags", sa.JSON(), nullable=True),
        sa.Column("source", sa.String(40), nullable=False, server_default="local"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_by", sa.String(64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.UniqueConstraint("workspace_id", "slug", name="uq_ai_skill_workspace_slug"),
    )
    op.create_index("ix_ai_skill_workspace", "ai_skill", ["workspace_id"])

    op.create_table(
        "ai_memory",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False, server_default="fact"),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("content_hash", sa.String(64), nullable=False),
        sa.Column("source", sa.String(40), nullable=False, server_default="local"),
        sa.Column("use_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.String(64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.UniqueConstraint("workspace_id", "content_hash", name="uq_ai_memory_workspace_hash"),
    )
    op.create_index("ix_ai_memory_workspace_created", "ai_memory", ["workspace_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_ai_memory_workspace_created", table_name="ai_memory")
    op.drop_table("ai_memory")
    op.drop_index("ix_ai_skill_workspace", table_name="ai_skill")
    op.drop_table("ai_skill")
