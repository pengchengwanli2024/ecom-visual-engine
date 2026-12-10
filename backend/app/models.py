from datetime import datetime, timezone
from typing import Any
import uuid

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def gen_id() -> str:
    return str(uuid.uuid4())


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class Workspace(Base):
    __tablename__ = "workspaces"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    slug: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

    members: Mapped[list["WorkspaceMember"]] = relationship(
        back_populates="workspace", cascade="all, delete-orphan"
    )


class WorkspaceMember(Base):
    __tablename__ = "workspace_members"
    __table_args__ = (
        UniqueConstraint("workspace_id", "user_id", name="uq_workspace_member_user"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(String(36), index=True, nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="editor")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

    workspace: Mapped[Workspace] = relationship(back_populates="members")


class AppUser(Base):
    __tablename__ = "app_users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    email: Mapped[str] = mapped_column(String(255), nullable=False, unique=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="viewer")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="active")
    title: Mapped[str | None] = mapped_column(String(120), nullable=True)
    avatar_color: Mapped[str | None] = mapped_column(String(20), nullable=True)
    password_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("app_users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class WorkspaceDocument(Base):
    __tablename__ = "workspace_documents"

    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        primary_key=True,
    )
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )


class OAuthCredential(Base):
    __tablename__ = "oauth_credentials"
    __table_args__ = (
        UniqueConstraint(
            "workspace_id", "provider", name="uq_oauth_workspace_provider"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
    )
    provider: Mapped[str] = mapped_column(String(40), nullable=False)
    encrypted_token: Mapped[str] = mapped_column(Text, nullable=False)
    account_label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )


class BrandPreset(Base):
    """品牌基因库：保证跨 SKU 视觉风格统一（SQLAlchemy 2.0 Async 声明式）"""

    __tablename__ = "brand_presets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
        default="workspace_default",
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    color_palette: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False)
    lighting_style: Mapped[str | None] = mapped_column(String(255), nullable=True)
    camera_lens: Mapped[str | None] = mapped_column(String(100), nullable=True)
    negative_prompts: Mapped[str | None] = mapped_column(Text, nullable=True)
    moodboard_urls: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

    skus: Mapped[list["SkuProject"]] = relationship(back_populates="brand")


class SkuProject(Base):
    """商品批次表：对应矩阵看板的一行 & 画布视图的一个工程。
    canvas_json 保存拓扑、节点配置和字段映射；任务状态以 render_tasks 表为唯一真实源。
    """

    __tablename__ = "sku_projects"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
        default="workspace_default",
    )
    sku_code: Mapped[str] = mapped_column(String(100), index=True, nullable=False)
    brand_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("brand_presets.id", ondelete="SET NULL"), nullable=True
    )
    product_name: Mapped[str] = mapped_column(String(200), nullable=False)
    selling_points: Mapped[list[str]] = mapped_column(JSON, default=list)
    source_images: Mapped[list[str]] = mapped_column(JSON, default=list)
    cutout_image_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    competitor_images: Mapped[list[str]] = mapped_column(JSON, default=list)
    competitor_analysis: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Cost/price inputs for unit economics; None means "not entered yet" (HOLD),
    # never "zero cost".
    cost_profile: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    canvas_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    published_canvas_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSON, nullable=True
    )
    published_workflow_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    canvas_version: Mapped[int] = mapped_column(Integer, default=0)
    canvas_revision: Mapped[int] = mapped_column(Integer, default=0)
    canvas_published_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    status: Mapped[str] = mapped_column(String(30), default="DRAFT", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

    brand: Mapped[BrandPreset | None] = relationship(back_populates="skus")
    render_tasks: Mapped[list["RenderTask"]] = relationship(
        back_populates="sku_project", cascade="all, delete-orphan"
    )


class RenderTask(Base):
    """子任务队列：矩阵每个单元格 & React Flow 每个 RenderNode 的唯一状态源"""

    __tablename__ = "render_tasks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    sku_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("sku_projects.id", ondelete="CASCADE"), index=True
    )
    node_id: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    slot_index: Mapped[int] = mapped_column(Integer, default=0)
    task_type: Mapped[str] = mapped_column(String(30), nullable=False)
    workflow_key: Mapped[str] = mapped_column(String(50), nullable=False)
    prompt_payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    queued_inputs_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(String(30), default="PENDING", index=True)
    retry_count: Mapped[int] = mapped_column(Integer, default=0)
    qa_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    qa_feedback: Mapped[str | None] = mapped_column(Text, nullable=True)
    image_check: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    media_review: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    source_frame_task_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    video_approval: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    video_check: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    output_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    timeout_seconds: Mapped[int] = mapped_column(Integer, default=600)
    queue_generation: Mapped[int] = mapped_column(Integer, default=0)
    intel_retry_attempt_id: Mapped[str | None] = mapped_column(
        ForeignKey("intel_render_retry_attempts.id", name="fk_render_tasks_intel_retry_attempt", ondelete="SET NULL"),
        nullable=True,
    )
    cancel_requested_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    heartbeat_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )

    sku_project: Mapped[SkuProject] = relationship(back_populates="render_tasks")
    intel_retry_attempt: Mapped["IntelRenderRetryAttempt | None"] = relationship()


class ComfyRenderDispatch(Base):
    """Unresolved render submission, retained even if its task is removed."""

    __tablename__ = "comfy_render_dispatches"

    task_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    queue_generation: Mapped[int] = mapped_column(Integer, nullable=False)
    client_id: Mapped[str] = mapped_column(String(36), nullable=False)
    prompt_id: Mapped[str | None] = mapped_column(String(256), nullable=True)
    origin_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    next_check_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    restore_held_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class IntelRenderRetryAttempt(Base):
    """A render retry requested by an operations suggestion."""

    __tablename__ = "intel_render_retry_attempts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    # Keep the result when the task is removed or replaced.
    task_id: Mapped[str] = mapped_column(String(36), nullable=False)
    status: Mapped[str] = mapped_column(String(30), default="PENDING")
    qa_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    qa_threshold: Mapped[float] = mapped_column(Float, nullable=False)


class LayoutTemplate(Base):
    """详情页无损文字排版模板（Konva.js Schema）"""

    __tablename__ = "layout_templates"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
        default="workspace_default",
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    safe_area_box: Mapped[dict[str, float]] = mapped_column(JSON, nullable=False)
    konva_schema: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class Asset(Base):
    """全局素材资产库"""

    __tablename__ = "assets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
        default="workspace_default",
    )
    asset_type: Mapped[str] = mapped_column(String(30), index=True, nullable=False)
    url: Mapped[str] = mapped_column(String(500), nullable=False)
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class SkuArtifact(Base):
    __tablename__ = "sku_artifacts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
        default="workspace_default",
    )
    sku_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("sku_projects.id", ondelete="CASCADE"), index=True
    )
    artifact_type: Mapped[str] = mapped_column(String(40), index=True)
    url: Mapped[str] = mapped_column(String(500), nullable=False)
    label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    meta_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    media_review: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class WorkflowRun(Base):
    """Persistent execution trace for one workflow invocation."""

    __tablename__ = "workflow_runs"
    __table_args__ = (
        UniqueConstraint(
            "sku_id",
            "idempotency_key",
            name="uq_workflow_run_sku_idempotency",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
        default="workspace_default",
    )
    sku_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("sku_projects.id", ondelete="CASCADE"), index=True
    )
    workflow_version: Mapped[int] = mapped_column(Integer, default=0)
    execution_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    resumed_from_run_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("workflow_runs.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    status: Mapped[str] = mapped_column(String(30), default="RUNNING", index=True)
    node_count: Mapped[int] = mapped_column(Integer, default=0)
    success_count: Mapped[int] = mapped_column(Integer, default=0)
    error_count: Mapped[int] = mapped_column(Integer, default=0)
    skipped_count: Mapped[int] = mapped_column(Integer, default=0)
    trace_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    checkpoint_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    idempotency_key: Mapped[str | None] = mapped_column(
        String(128), nullable=True, index=True
    )
    timeout_seconds: Mapped[int] = mapped_column(Integer, default=300)
    heartbeat_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    cancel_requested_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_node_id: Mapped[str | None] = mapped_column(
        String(120), nullable=True
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class WorkflowHttpDispatch(Base):
    """An unresolved outgoing write, independent of workflow history retention."""

    __tablename__ = "workflow_http_dispatches"
    __table_args__ = (UniqueConstraint(
        "workspace_id", "sku_id", "target_sha256", name="uq_workflow_http_dispatch_target",
    ),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(String(36), ForeignKey("workspaces.id", ondelete="CASCADE"))
    sku_id: Mapped[str] = mapped_column(String(36))
    run_id: Mapped[str | None] = mapped_column(String(36))
    actor_id: Mapped[str | None] = mapped_column(String(36))
    node_id: Mapped[str] = mapped_column(String(120))
    target_sha256: Mapped[str] = mapped_column(String(64))
    target_host: Mapped[str] = mapped_column(String(253))
    method: Mapped[str] = mapped_column(String(5))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    returned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AIPatchEvent(Base):
    """Append-only audit trail for AI-proposed node changes."""

    __tablename__ = "ai_patch_events"
    __table_args__ = (
        UniqueConstraint(
            "sku_id",
            "node_id",
            "patch_id",
            "action",
            name="uq_ai_patch_event_action",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
        default="workspace_default",
    )
    sku_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("sku_projects.id", ondelete="CASCADE"), index=True
    )
    node_id: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    patch_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    action: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(String(30), default="node")
    before_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    after_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    actor_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class AuditEvent(Base):
    """Append-only request-level audit trail; updates and deletes are blocked in DB."""

    __tablename__ = "audit_events"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(
        String(36),
        index=True,
    )
    actor_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    actor_role: Mapped[str] = mapped_column(String(20), nullable=False)
    action: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    target: Mapped[str] = mapped_column(String(500), nullable=False, index=True)
    status_code: Mapped[int] = mapped_column(Integer, nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, index=True
    )


class IntelCollectionRetry(Base):
    """One operations recommendation retry, including after job retention cleanup."""

    __tablename__ = "intel_collection_retries"
    __table_args__ = (Index("ix_intel_collection_retries_workspace_original", "workspace_id", "original_job_id"),)

    job_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"))
    original_job_id: Mapped[str] = mapped_column(String(36))
    audit_id: Mapped[str] = mapped_column(String(36))
    status: Mapped[str] = mapped_column(String(20))
    snapshot_id: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ListingRelease(Base):
    """Frozen external submission and approval state used by raw SQL commerce stores."""

    __tablename__ = "listing_release"
    __table_args__ = (
        Index("ix_listing_release_workspace_status", "workspace_id", "status"),
        Index("ix_listing_release_workspace_created", "workspace_id", "created_at"),
        Index("ix_listing_release_workspace", "workspace_id"),
        Index("ix_listing_release_submitting", "updated_at", "id", postgresql_where=text("status = 'SUBMITTING'")),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(64), nullable=False)
    platform: Mapped[str] = mapped_column(String(32), nullable=False)
    store_ref: Mapped[str] = mapped_column(String(120), nullable=False)
    market: Mapped[str] = mapped_column(String(16), nullable=False)
    operation_kind: Mapped[str] = mapped_column(String(20), nullable=False, server_default="listing")
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    frozen_json: Mapped[str] = mapped_column(Text, nullable=False)
    preparation_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    payload_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    preview_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    freeze_key: Mapped[str] = mapped_column(String(160), nullable=False)
    created_by: Mapped[str] = mapped_column(String(64), nullable=False)
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    approved_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    approved_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    approval_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    rejection_reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    external_ref: Mapped[str] = mapped_column(String(240), nullable=False, default="")
    result_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    readback_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )


class ListingReleaseOperation(Base):
    """Workspace-scoped idempotency ledger for frozen listing releases."""

    __tablename__ = "listing_release_op"
    __table_args__ = (
        Index("ix_listing_release_op_release_id", "release_id"),
    )

    workspace_id: Mapped[str] = mapped_column(
        String(64), primary_key=True
    )
    idempotency_key: Mapped[str] = mapped_column(
        String(160), primary_key=True
    )
    release_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("listing_release.id", ondelete="CASCADE"),
        nullable=False,
    )
    operation_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )


class OzonFbsLabelBatch(Base):
    """Seller label task identity for a confirmed set of packages."""

    __tablename__ = "ozon_fbs_label_batch"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    release_id: Mapped[str] = mapped_column(ForeignKey("listing_release.id", ondelete="CASCADE"), index=True)
    posting_numbers: Mapped[list[str]] = mapped_column(JSON)
    state: Mapped[str] = mapped_column(String(16))
    generation: Mapped[int] = mapped_column(Integer)
    tasks: Mapped[dict[str, str]] = mapped_column(JSON)
    missing_postings: Mapped[list[str]] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CollectionJob(Base):
    """Durable commerce read job with leases, cancellation and explicit retry."""

    __tablename__ = "collection_job"
    __table_args__ = (
        UniqueConstraint(
            "workspace_id",
            "idempotency_key",
            name="uq_collection_job_workspace_idempotency",
        ),
        Index(
            "ix_collection_job_workspace_status",
            "workspace_id",
            "status",
            "created_at",
        ),
        Index("ix_collection_job_lease", "status", "lease_expires_at"),
        Index("ix_collection_job_workspace_retry_of", "workspace_id", "retry_of"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(64), nullable=False)
    platform: Mapped[str] = mapped_column(String(32), nullable=False)
    store_ref: Mapped[str] = mapped_column(String(120), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(160), nullable=False)
    operation_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    requested_by: Mapped[str] = mapped_column(String(64), nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    cancel_requested_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    lease_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    heartbeat_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    error_code: Mapped[str] = mapped_column(String(160), nullable=False, default="")
    progress_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    result_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    retry_of: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )


class CommerceSnapshot(Base):
    """Immutable authorized sales or inventory observation."""

    __tablename__ = "commerce_snapshot"
    __table_args__ = (
        Index(
            "ix_commerce_snapshot_lookup",
            "workspace_id",
            "platform",
            "store_ref",
            "kind",
            "observed_at",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(64), nullable=False)
    platform: Mapped[str] = mapped_column(String(32), nullable=False)
    store_ref: Mapped[str] = mapped_column(String(120), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    observed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    source_ref: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    source_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )


class AiSkill(Base):
    """Shared skill: one markdown procedure both the workbench and the hub read."""

    __tablename__ = "ai_skill"
    __table_args__ = (
        UniqueConstraint("workspace_id", "slug", name="uq_ai_skill_workspace_slug"),
        Index("ix_ai_skill_workspace", "workspace_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(String(64), nullable=False)
    slug: Mapped[str] = mapped_column(String(80), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    when_to_use: Mapped[str] = mapped_column(Text, nullable=False, default="")
    body: Mapped[str] = mapped_column(Text, nullable=False, default="")
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    source: Mapped[str] = mapped_column(String(40), nullable=False, default="local")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class AiMemory(Base):
    """Shared long-term memory; content_hash dedupes identical facts per workspace."""

    __tablename__ = "ai_memory"
    __table_args__ = (
        UniqueConstraint("workspace_id", "content_hash", name="uq_ai_memory_workspace_hash"),
        Index("ix_ai_memory_workspace_created", "workspace_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(String(64), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="fact")
    content: Mapped[str] = mapped_column(Text, nullable=False)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    source: Mapped[str] = mapped_column(String(40), nullable=False, default="local")
    use_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)


class IntelReport(Base):
    """Persisted operations brief: numbers, advice and the rendered Markdown."""

    __tablename__ = "intel_report"
    __table_args__ = (
        Index("ix_intel_report_workspace_created", "workspace_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=gen_id)
    workspace_id: Mapped[str] = mapped_column(String(64), nullable=False)
    window_hours: Mapped[int] = mapped_column(Integer, nullable=False, default=24)
    generated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )
    restore_held_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    summary_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    markdown: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )
