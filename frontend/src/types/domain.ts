import type { ImageCheck, MediaReview } from "./workbench";

export type TaskType = "main" | "scene" | "detail" | "video";
export type SafeAreaSide = "left" | "right" | "top" | "bottom" | "none";
export type TaskStatus =
  | "PENDING"
  | "RENDERING"
  | "QA_CHECK"
  | "PAUSED_FOR_APPROVAL"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "TIMED_OUT";

export type PortKind = "image" | "brand" | "plan" | "video";
export type Locale = "zh" | "en" | "ja" | "de" | "fr" | "ar" | "ru";
export type TextAlign = "left" | "center" | "right";

export interface RenderTask {
  id: string;
  sku_id: string;
  node_id: string;
  slot_index: number;
  task_type: TaskType;
  workflow_key: string;
  prompt_payload: {
    title?: string;
    positive_prompt?: string;
    camera_movement?: string | null;
    safe_area: SafeAreaSide;
    overlay_copy_title: string;
    overlay_copy_sub: string;
    mask_path?: string;
    aspect_ratio?: "1:1" | "4:3" | "3:4" | "16:9" | "9:16";
    marketplace_profile?: "general" | "ozon_product_image";
  };
  status: TaskStatus;
  retry_count: number;
  qa_score: number | null;
  qa_feedback: string | null;
  image_check?: ImageCheck | null;
  media_review?: MediaReview | null;
  output_url: string | null;
}

export interface CanvasTopology {
  nodes: Array<{
    id: string;
    type: "sourceNode" | "brandNode" | "plannerNode" | "renderNode";
    position: { x: number; y: number };
    ref_id?: string | null;
  }>;
  edges: Array<{
    id: string;
    source: string;
    sourceHandle: PortKind;
    target: string;
    targetHandle: PortKind;
  }>;
}

export interface BrandPreset {
  id: string;
  name: string;
  color_palette: { primary: string; accent: string; bg: string };
  lighting_style: string;
  camera_lens: string;
  negative_prompts: string;
  moodboard_urls: string[];
}

export interface TextStyle {
  fontSize: number;
  fontWeight: number;
  align: TextAlign;
}

export interface KonvaSchema {
  canvas: { width: number; height: number };
  safe_area: { side: SafeAreaSide; ratio: number; x: number; y: number; width: number; height: number };
  title: TextStyle;
  subtitle: TextStyle;
}

export interface LayoutTemplate {
  id: string;
  name: string;
  safe_area_box: KonvaSchema["safe_area"];
  konva_schema: KonvaSchema;
}

export interface SkuRow {
  id: string;
  sku_code: string;
  brand_id: string | null;
  product_name: string;
  selling_points: string[];
  source_images: string[];
  cutout_image_url: string | null;
  competitor_images: string[];
  competitor_analysis: string | null;
  canvas_json: Partial<CanvasTopology>;
  canvas_revision?: number;
  status: string;
  tasks: RenderTask[];
}
