"""listing release external ref and rejection reason

Revision ID: 20261130_0017
Revises: 20261130_0016
"""
from alembic import op
import sqlalchemy as sa

revision = "20261130_0017"
down_revision = "20261130_0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    existing = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("listing_release")
    }
    if "external_ref" not in existing:
        op.add_column(
            "listing_release",
            sa.Column(
                "external_ref",
                sa.String(200),
                nullable=False,
                server_default="",
            ),
        )
    if "rejection_reason" not in existing:
        op.add_column(
            "listing_release",
            sa.Column(
                "rejection_reason",
                sa.Text(),
                nullable=False,
                server_default="",
            ),
        )


def downgrade() -> None:
    # These fields are part of the 0014 baseline and may contain platform
    # receipts. Downgrading this reconciliation migration must be non-destructive.
    pass
