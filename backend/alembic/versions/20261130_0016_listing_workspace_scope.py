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
    # listing_release 补列
    op.add_column("listing_release", sa.Column("workspace_id", sa.String(36), nullable=False, server_default="workspace_default"))
    op.add_column("listing_release", sa.Column("created_by", sa.String(36), nullable=False, server_default=""))
    op.add_column("listing_release", sa.Column("result_json", sa.Text(), nullable=False, server_default="{}"))
    op.add_column("listing_release", sa.Column("approved_by", sa.String(36), nullable=False, server_default=""))
    op.add_column("listing_release", sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("listing_release", sa.Column("approval_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_listing_release_workspace", "listing_release", ["workspace_id"])

    # listing_release_op 补列 + 复合主键
    op.add_column("listing_release_op", sa.Column("workspace_id", sa.String(36), nullable=False, server_default="workspace_default"))
    op.drop_constraint("listing_release_op_pkey", "listing_release_op", type_="primary")
    op.create_primary_key("listing_release_op_pkey", "listing_release_op", ["workspace_id", "idempotency_key"])


def downgrade() -> None:
    op.drop_constraint("listing_release_op_pkey", "listing_release_op", type_="primary")
    op.create_primary_key("listing_release_op_pkey", "listing_release_op", ["idempotency_key"])
    op.drop_column("listing_release_op", "workspace_id")
    op.drop_index("ix_listing_release_workspace", table_name="listing_release")
    for col in ("approval_expires_at", "approved_at", "approved_by", "result_json", "created_by", "workspace_id"):
        op.drop_column("listing_release", col)
