"""listing release workspace scope and approval fields

Revision ID: 20261130_0016
Revises: 20261130_0015

代码（app/commerce/listing_pg.py）已按多工作区与审批字段查询，但仓库缺少对应迁移；
此处补列并把操作账本主键改为 (workspace_id, idempotency_key)。
"""
from alembic import op
import sqlalchemy as sa

revision = "20261130_0016"
down_revision = "20261130_0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    release_columns = {
        column["name"] for column in inspector.get_columns("listing_release")
    }
    additions = (
        (
            "workspace_id",
            sa.Column(
                "workspace_id",
                sa.String(36),
                nullable=False,
                server_default="workspace_default",
            ),
        ),
        (
            "created_by",
            sa.Column(
                "created_by", sa.String(36), nullable=False, server_default=""
            ),
        ),
        (
            "result_json",
            sa.Column(
                "result_json", sa.Text(), nullable=False, server_default="{}"
            ),
        ),
        (
            "approved_by",
            sa.Column(
                "approved_by", sa.String(36), nullable=False, server_default=""
            ),
        ),
        (
            "approved_at",
            sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        ),
        (
            "approval_expires_at",
            sa.Column(
                "approval_expires_at",
                sa.DateTime(timezone=True),
                nullable=True,
            ),
        ),
    )
    for name, column in additions:
        if name not in release_columns:
            op.add_column("listing_release", column)
    index_names = {
        index["name"] for index in inspector.get_indexes("listing_release")
    }
    if "ix_listing_release_workspace" not in index_names:
        op.create_index(
            "ix_listing_release_workspace",
            "listing_release",
            ["workspace_id"],
        )

    op_columns = {
        column["name"] for column in inspector.get_columns("listing_release_op")
    }
    if "workspace_id" not in op_columns:
        op.add_column(
            "listing_release_op",
            sa.Column(
                "workspace_id",
                sa.String(36),
                nullable=False,
                server_default="workspace_default",
            ),
        )
    primary_key = inspector.get_pk_constraint("listing_release_op")
    current_columns = tuple(primary_key.get("constrained_columns") or ())
    desired_columns = ("workspace_id", "idempotency_key")
    if current_columns != desired_columns:
        constraint_name = primary_key.get("name")
        if constraint_name:
            op.drop_constraint(
                constraint_name,
                "listing_release_op",
                type_="primary",
            )
        op.create_primary_key(
            "listing_release_op_pkey",
            "listing_release_op",
            list(desired_columns),
        )


def downgrade() -> None:
    # These columns are part of the 0014 baseline in this repository. A
    # downgrade must not remove data-bearing fields that may predate 0016.
    pass
