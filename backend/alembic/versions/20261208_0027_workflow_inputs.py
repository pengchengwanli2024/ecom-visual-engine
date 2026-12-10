"""Store immutable run inputs and pin the media job to its input generation."""

import sqlalchemy as sa
from alembic import op

revision = "20261208_0027"
down_revision = "20261208_0026"
branch_labels = None
depends_on = None

_FIELDS = (
    ("sku_projects", "published_workflow_json"),
    ("workflow_runs", "execution_json"),
    ("render_tasks", "queued_inputs_json"),
)


def upgrade() -> None:
    for table, name in _FIELDS:
        op.add_column(table, sa.Column(name, sa.JSON(), nullable=True))


def downgrade() -> None:
    for table, name in reversed(_FIELDS):
        op.drop_column(table, name)
