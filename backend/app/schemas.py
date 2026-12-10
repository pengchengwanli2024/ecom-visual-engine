from datetime import datetime
from typing import Any, Literal
import re

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

_BANNED_PROMPT = re.compile(r"\b(text|logos?|watermarks?)\b", re.IGNORECASE)
_QUOTED = re.compile(r"[\"'“”‘’]")

TaskType = Literal["main", "scene", "detail", "video"]
SafeAreaSide = Literal["left", "right", "top", "bottom", "none"]
MarketplaceProfile = Literal["general", "ozon_product_image"]
AspectRatio = Literal["1:1", "4:3", "3:4", "16:9", "9:16"]
TaskStatus = Literal[
    "PENDING",
    "RENDERING",
    "QA_CHECK",
    "PAUSED_FOR_APPROVAL",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
    "TIMED_OUT",
]
PortKind = Literal["image", "brand", "plan", "video"]


class ColorPalette(BaseModel):
    primary: str = Field(pattern=r"^#[0-9A-Fa-f]{6}$")
    accent: str = Field(pattern=r"^#[0-9A-Fa-f]{6}$")
    bg: str = Field(pattern=r"^#[0-9A-Fa-f]{6}$")


class BrandPresetCreate(BaseModel):
    name: str
    color_palette: ColorPalette
    lighting_style: str = "soft diffused studio lighting, 5200K"
    camera_lens: str = "85mm f/2.8 macro, shallow depth of field"
    negative_prompts: str = "text, watermark, logo, letters, digits, deformed product, extra fingers"
    moodboard_urls: list[str] = Field(default_factory=list)


class BrandPresetRead(BrandPresetCreate):
    model_config = ConfigDict(from_attributes=True)
    id: str


class ReferenceImageBrief(BaseModel):
    slot: int = Field(ge=1)
    role: Literal["product_identity", "layout_reference"]
    usage: str


class ProductClaimEvidence(BaseModel):
    claim: str
    evidence: str = ""
    localized_claim: str = ""
    status: Literal["model_checked", "manual_review"] = "manual_review"


class ProductImageBrief(BaseModel):
    profile: MarketplaceProfile = "general"
    aspect_ratio: AspectRatio = "1:1"
    product_coverage_min: int = Field(default=0, ge=0, le=100)
    product_coverage_max: int = Field(default=100, ge=0, le=100)
    single_subject: bool = True
    copy_mode: Literal["safe_area_overlay"] = "safe_area_overlay"
    background: str = ""
    reference_roles: list[ReferenceImageBrief] = Field(default_factory=list)
    claims: list[ProductClaimEvidence] = Field(default_factory=list)
    delivery_checks: list[str] = Field(default_factory=list)


class TextLayer(BaseModel):
    id: str
    role: Literal["title", "subtitle", "badge", "callout", "custom"] = "custom"
    text: str = ""
    x: float = 48
    y: float = 48
    width: float = 280
    font_size: float = Field(default=28, ge=8, le=160)
    font_weight: int = Field(default=700, ge=100, le=900)
    fill: str = Field(default="#F8FAFC", pattern=r"^#[0-9A-Fa-f]{6}$")
    align: Literal["left", "center", "right"] = "left"
    rotation: float = 0
    locked: bool = False


class ImageTransform(BaseModel):
    offset_x: float = 0
    offset_y: float = 0
    zoom: float = Field(default=1, ge=0.5, le=3)
    rotation: float = Field(default=0, ge=-360, le=360)
    flip_x: bool = False
    flip_y: bool = False
    brightness: float = Field(default=0, ge=-1, le=1)
    contrast: float = Field(default=0, ge=-100, le=100)
    saturation: float = Field(default=0, ge=-1, le=1)


class TaskSpec(BaseModel):
    task_type: TaskType
    title: str = Field(description="该图的电商定位，如：高点击主图、客厅使用场景")
    positive_prompt: str = Field(description="纯英文生图/视频提示词，严禁包含任何文字、Logo或数字")
    camera_movement: str | None = Field(default=None, description="仅 video 类型填写英文运镜词")
    safe_area: SafeAreaSide = Field(description="预留给文字排版的纯色/虚化留白方位")
    overlay_copy_title: str = Field(description="叠加在留白区的主标题卖点")
    overlay_copy_sub: str = Field(description="叠加在留白区的副标题或参数卖点")
    marketplace_profile: MarketplaceProfile = "general"
    aspect_ratio: AspectRatio | None = None
    product_brief: ProductImageBrief | None = None
    text_layers: list[TextLayer] = Field(default_factory=list)
    image_transform: ImageTransform | None = None

    @field_validator("positive_prompt")
    @classmethod
    def positive_prompt_must_be_text_free(cls, value: str) -> str:
        if _QUOTED.search(value) or _BANNED_PROMPT.search(value):
            raise ValueError("positive_prompt 禁止包含引号文案或 text/logo/watermark")
        return value


class SkuVisualPlan(BaseModel):
    competitor_layout_analysis: str = Field(description="对竞品图的构图、光源方向、色彩占比拆解")
    product_material_features: str = Field(description="从货源图提取的产品材质、颜色与结构特征")
    tasks: list[TaskSpec] = Field(description="严格包含 1主图 + 4场景 + 3细节 + 2视频 共 10 个任务")
    marketplace_profile: MarketplaceProfile = "general"
    claim_evidence: list[ProductClaimEvidence] = Field(default_factory=list)
    delivery_checks: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_exact_matrix_counts(self) -> "SkuVisualPlan":
        counts = {"main": 0, "scene": 0, "detail": 0, "video": 0}
        for t in self.tasks:
            counts[t.task_type] += 1
        expected = {"main": 1, "scene": 4, "detail": 3, "video": 2}
        if counts != expected:
            raise ValueError(f"任务配比必须严格满足 {expected}，当前为 {counts}")
        return self


class QACheckResult(BaseModel):
    geometry_fidelity: float = Field(ge=0.0, le=4.0, description="产品几何保真度，满分 4")
    lighting_blend: float = Field(ge=0.0, le=3.0, description="光影融合自然度，满分 3")
    safe_area_cleanliness: float = Field(ge=0.0, le=3.0, description="留白区干净无乱码文字，满分 3")
    qa_feedback: str = Field(description="质检扣分原因；若通过则简述亮点")
    qa_score: float = Field(default=0.0, ge=0.0, le=10.0, description="三项之和，满分 10")

    @model_validator(mode="after")
    def compose_score(self) -> "QACheckResult":
        self.qa_score = round(
            self.geometry_fidelity + self.lighting_blend + self.safe_area_cleanliness,
            2,
        )
        return self


class VisualQAReport(QACheckResult):
    product_identity: Literal["same", "changed", "uncertain"]


class ImageQAResult(QACheckResult):
    image_check: dict[str, Any]


class CanvasNodePosition(BaseModel):
    x: float
    y: float


class CanvasNodeTopology(BaseModel):
    """仅存储纯拓扑坐标与引用键，绝不冗余存储任务状态或出图 URL"""

    model_config = ConfigDict(extra="forbid")

    id: str
    type: Literal["sourceNode", "brandNode", "plannerNode", "renderNode"]
    position: CanvasNodePosition
    ref_id: str | None = None


class CanvasEdgeTopology(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    source: str
    sourceHandle: PortKind
    target: str
    targetHandle: PortKind

    @model_validator(mode="after")
    def validate_port_compatibility(self) -> "CanvasEdgeTopology":
        if self.sourceHandle != self.targetHandle:
            raise ValueError(
                f"端口类型不兼容：{self.sourceHandle} 输出口不能连接至 {self.targetHandle} 输入口"
            )
        return self


class CanvasGraphTopology(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nodes: list[CanvasNodeTopology] = Field(default_factory=list)
    edges: list[CanvasEdgeTopology] = Field(default_factory=list)


class SkuProjectCreate(BaseModel):
    sku_code: str
    brand_id: str | None = None
    product_name: str
    selling_points: list[str] = Field(default_factory=list)
    source_images: list[str] = Field(default_factory=list)
    competitor_images: list[str] = Field(default_factory=list)


class ApproveVideoRequest(BaseModel):
    approved_scene_task_ids: list[str] = Field(
        default_factory=list, description="人工勾选通过、用作图生视频首帧的场景图任务 ID 列表"
    )
    composite_artifact_id: str | None = Field(default=None, min_length=1)
    scene_artifact_id: str | None = Field(default=None, min_length=1)
    video_task_id: str | None = Field(default=None, min_length=1)
    expected_scene_review_id: str | None = Field(default=None, min_length=1)
    expected_video_plan_ids: dict[str, str | None] | None = None

    @model_validator(mode="after")
    def select_frame_source(self) -> "ApproveVideoRequest":
        artifact_id = self.scene_artifact_id or self.composite_artifact_id
        if self.approved_scene_task_ids and not any((artifact_id, self.video_task_id, self.expected_scene_review_id)):
            return self
        if (
            artifact_id and self.video_task_id and not self.approved_scene_task_ids
            and not (self.scene_artifact_id and self.composite_artifact_id)
            and (self.composite_artifact_id or self.expected_scene_review_id)
        ):
            return self
        raise ValueError("请选择场景任务，或为一条待审批视频选择一张已审校的图片")


class RenderTaskRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    sku_id: str
    node_id: str
    slot_index: int
    task_type: TaskType
    workflow_key: str
    prompt_payload: dict[str, Any]
    status: TaskStatus
    retry_count: int
    qa_score: float | None
    qa_feedback: str | None
    image_check: dict[str, Any] | None = None
    media_review: dict[str, Any] | None = None
    output_url: str | None
    timeout_seconds: int
    queue_generation: int
    cancel_requested_at: datetime | None
    started_at: datetime | None
    heartbeat_at: datetime | None
    finished_at: datetime | None
    updated_at: datetime


class LayoutTemplateRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    safe_area_box: dict[str, Any]
    konva_schema: dict[str, Any]


class BrandBindRequest(BaseModel):
    brand_id: str | None = None


class InpaintRequest(BaseModel):
    mask_data_url: str = Field(min_length=32, max_length=8_000_000)


class OverlayCopyUpdate(BaseModel):
    overlay_copy_title: str = Field(max_length=200)
    overlay_copy_sub: str = Field(max_length=400)


class TranslateRequest(BaseModel):
    title: str = Field(max_length=200)
    sub: str = Field(max_length=400)
    lang: Literal["zh", "en", "ja", "de"]


class TranslateResponse(BaseModel):
    title: str
    sub: str


class WsTaskEvent(BaseModel):
    """ARQ Worker -> Redis Pub/Sub -> FastAPI WebSocket 实时增量载荷"""

    event_type: Literal["SKU_PLANNED", "TASK_UPDATED"] = "TASK_UPDATED"
    sku_id: str
    sku_status: str | None = None
    task_id: str | None = None
    node_id: str | None = None
    status: TaskStatus | None = None
    retry_count: int = 0
    qa_score: float | None = None
    qa_feedback: str | None = None
    output_url: str | None = None
    video_check: dict[str, Any] | None = None
    image_check: dict[str, Any] | None = None
