"""Match required report and skill JSON fields to their ORM definitions."""

import sqlalchemy as sa
from alembic import op

revision = "20261203_0021"
down_revision = "20261202_0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE ai_skill SET tags = '[]'::json WHERE tags IS NULL OR json_typeof(tags) = 'null'")
    op.execute(
        "UPDATE intel_report SET summary_json = '{}'::json "
        "WHERE summary_json IS NULL OR json_typeof(summary_json) = 'null'"
    )
    op.execute(
        "UPDATE intel_report SET payload_json = '{}'::json "
        "WHERE payload_json IS NULL OR json_typeof(payload_json) = 'null'"
    )
    op.alter_column("ai_skill", "tags", existing_type=sa.JSON(), nullable=False)
    op.alter_column("intel_report", "summary_json", existing_type=sa.JSON(), nullable=False)
    op.alter_column("intel_report", "payload_json", existing_type=sa.JSON(), nullable=False)


def downgrade() -> None:
    op.alter_column("intel_report", "payload_json", existing_type=sa.JSON(), nullable=True)
    op.alter_column("intel_report", "summary_json", existing_type=sa.JSON(), nullable=True)
    op.alter_column("ai_skill", "tags", existing_type=sa.JSON(), nullable=True)
