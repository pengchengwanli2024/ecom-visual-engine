"""visual artifact hash and rights columns

Revision ID: 20261201_0018
Revises: 20261130_0017

Hash and rights stay on sku_artifacts, the existing artifact store.
Nullable so refined PNG rows written before this contract remain valid.
"""

from alembic import op
import sqlalchemy as sa

revision = "20261201_0018"
down_revision = "20261130_0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    existing = {
        column["name"] for column in sa.inspect(op.get_bind()).get_columns("sku_artifacts")
    }
    additions = (
        ("content_sha256", sa.String(64)),
        ("rights_status", sa.String(32)),
        ("rights_evidence", sa.Text()),
        ("media_role", sa.String(32)),
        ("evidence_class", sa.String(40)),
    )
    for name, column_type in additions:
        if name not in existing:
            op.add_column("sku_artifacts", sa.Column(name, column_type, nullable=True))
    indexes = {index["name"] for index in sa.inspect(op.get_bind()).get_indexes("sku_artifacts")}
    if "ix_sku_artifacts_evidence_class" not in indexes:
        op.create_index(
            "ix_sku_artifacts_evidence_class",
            "sku_artifacts",
            ["evidence_class"],
        )


def downgrade() -> None:
    op.drop_index("ix_sku_artifacts_evidence_class", table_name="sku_artifacts")
    op.drop_column("sku_artifacts", "evidence_class")
    op.drop_column("sku_artifacts", "media_role")
    op.drop_column("sku_artifacts", "rights_evidence")
    op.drop_column("sku_artifacts", "rights_status")
    op.drop_column("sku_artifacts", "content_sha256")
