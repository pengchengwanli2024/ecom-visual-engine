"""initial business tables

Revision ID: 20241128_0001
Revises:
Create Date: 2026-11-28
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20241128_0001"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "brand_presets",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("color_palette", sa.JSON(), nullable=False),
        sa.Column("lighting_style", sa.String(length=255), nullable=True),
        sa.Column("camera_lens", sa.String(length=100), nullable=True),
        sa.Column("negative_prompts", sa.Text(), nullable=True),
        sa.Column("moodboard_urls", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "layout_templates",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("safe_area_box", sa.JSON(), nullable=False),
        sa.Column("konva_schema", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "assets",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("asset_type", sa.String(length=30), nullable=False),
        sa.Column("url", sa.String(length=500), nullable=False),
        sa.Column("tags", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_assets_asset_type", "assets", ["asset_type"])
    op.create_table(
        "sku_projects",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("sku_code", sa.String(length=100), nullable=False),
        sa.Column("brand_id", sa.String(length=36), nullable=True),
        sa.Column("product_name", sa.String(length=200), nullable=False),
        sa.Column("selling_points", sa.JSON(), nullable=False),
        sa.Column("source_images", sa.JSON(), nullable=False),
        sa.Column("cutout_image_url", sa.String(length=500), nullable=True),
        sa.Column("competitor_images", sa.JSON(), nullable=False),
        sa.Column("competitor_analysis", sa.Text(), nullable=True),
        sa.Column("canvas_json", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=30), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["brand_id"], ["brand_presets.id"], ondelete="SET NULL"),
    )
    op.create_index("ix_sku_projects_sku_code", "sku_projects", ["sku_code"])
    op.create_index("ix_sku_projects_status", "sku_projects", ["status"])
    op.create_table(
        "render_tasks",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("sku_id", sa.String(length=36), nullable=False),
        sa.Column("node_id", sa.String(length=100), nullable=False),
        sa.Column("slot_index", sa.Integer(), nullable=False),
        sa.Column("task_type", sa.String(length=30), nullable=False),
        sa.Column("workflow_key", sa.String(length=50), nullable=False),
        sa.Column("prompt_payload", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=30), nullable=False),
        sa.Column("retry_count", sa.Integer(), nullable=False),
        sa.Column("qa_score", sa.Float(), nullable=True),
        sa.Column("qa_feedback", sa.Text(), nullable=True),
        sa.Column("source_frame_task_id", sa.String(length=36), nullable=True),
        sa.Column("output_url", sa.String(length=500), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["sku_id"], ["sku_projects.id"], ondelete="CASCADE"),
    )
    op.create_index("ix_render_tasks_sku_id", "render_tasks", ["sku_id"])
    op.create_index("ix_render_tasks_node_id", "render_tasks", ["node_id"])
    op.create_index("ix_render_tasks_status", "render_tasks", ["status"])


def downgrade() -> None:
    op.drop_table("render_tasks")
    op.drop_table("sku_projects")
    op.drop_index("ix_assets_asset_type", table_name="assets")
    op.drop_table("assets")
    op.drop_table("layout_templates")
    op.drop_table("brand_presets")
