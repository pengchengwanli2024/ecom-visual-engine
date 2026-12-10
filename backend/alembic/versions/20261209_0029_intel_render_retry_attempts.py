"""Bind operations retry results to the execution that produced them."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0029"
down_revision = "20261208_0028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "intel_render_retry_attempts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("task_id", sa.String(36), nullable=False),
        sa.Column("status", sa.String(30), nullable=False),
        sa.Column("qa_score", sa.Float(), nullable=True),
        sa.Column("qa_threshold", sa.Float(), nullable=False),
    )
    op.create_index("ix_intel_render_retry_attempts_workspace_id", "intel_render_retry_attempts", ["workspace_id"])
    op.add_column("render_tasks", sa.Column("intel_retry_attempt_id", sa.String(36), nullable=True))
    op.create_foreign_key(
        "fk_render_tasks_intel_retry_attempt", "render_tasks", "intel_render_retry_attempts",
        ["intel_retry_attempt_id"], ["id"], ondelete="SET NULL",
    )
    # Render completion can come from an ORM write, a SQL update, or recovery.
    # Record the first terminal result in the same transaction as the task.
    op.execute("""
        CREATE FUNCTION record_intel_render_retry_result() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF TG_OP = 'DELETE' OR NEW.intel_retry_attempt_id IS DISTINCT FROM OLD.intel_retry_attempt_id THEN
                IF OLD.intel_retry_attempt_id IS NOT NULL THEN
                    UPDATE intel_render_retry_attempts SET status = 'SUPERSEDED'
                    WHERE id = OLD.intel_retry_attempt_id AND task_id = OLD.id AND status = 'PENDING';
                END IF;
            END IF;

            IF TG_OP = 'UPDATE' AND NEW.intel_retry_attempt_id IS NOT NULL
                AND NEW.status IN ('COMPLETED', 'FAILED', 'TIMED_OUT', 'CANCELLED') THEN
                UPDATE intel_render_retry_attempts SET status = NEW.status, qa_score = NEW.qa_score
                WHERE id = NEW.intel_retry_attempt_id AND task_id = NEW.id AND status = 'PENDING';
            END IF;
            RETURN NULL;
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER intel_render_retry_result
        AFTER UPDATE OF status, qa_score, intel_retry_attempt_id OR DELETE ON render_tasks
        FOR EACH ROW EXECUTE FUNCTION record_intel_render_retry_result()
    """)


def downgrade() -> None:
    op.execute("DROP TRIGGER intel_render_retry_result ON render_tasks")
    op.execute("DROP FUNCTION record_intel_render_retry_result()")
    op.drop_constraint("fk_render_tasks_intel_retry_attempt", "render_tasks", type_="foreignkey")
    op.drop_column("render_tasks", "intel_retry_attempt_id")
    op.drop_index("ix_intel_render_retry_attempts_workspace_id", table_name="intel_render_retry_attempts")
    op.drop_table("intel_render_retry_attempts")
