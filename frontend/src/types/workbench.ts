export type TaskType = 'main' | 'scene' | 'detail' | 'video';

export type WorkflowKey =
  | 'wf_relight_main'
  | 'wf_scene_style'
  | 'wf_macro_detail'
  | 'wf_i2v_video';

export type SafeAreaPosition = 'left' | 'right' | 'top' | 'bottom' | 'none';

export type TaskStatus =
  | 'PENDING'
  | 'RENDERING'
  | 'QA_CHECK'
  | 'PAUSED_FOR_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'TIMED_OUT';

export type SkuStatus =
  | 'DRAFT'
  | 'PLANNING'
  | 'RUNNING'
  | 'AWAITING_VIDEO'
  | 'COMPLETED'
  | 'FAILED';

export type AssetType = 'source' | 'cutout' | 'competitor' | 'generated' | 'video' | 'logo';

export type ExecutionEngine = 'gemini_cloud' | 'comfyui_api';

export type ProductionMode = 'image_only' | 'video_only' | 'image_and_video';
export type MarketplaceProfile = 'general' | 'ozon_product_image';

export interface ProductImageBrief {
  profile: MarketplaceProfile;
  aspect_ratio: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
  product_coverage_min: number;
  product_coverage_max: number;
  single_subject: boolean;
  copy_mode: 'safe_area_overlay';
  background: string;
  reference_roles: Array<{
    slot: number;
    role: 'product_identity' | 'layout_reference';
    usage: string;
  }>;
  claims: ProductClaimEvidence[];
  delivery_checks: string[];
}
export interface ReferenceBoardRule {
  url: string;
  role: 'subject_lock' | 'lighting_palette' | 'layout_reference' | 'selling_point';
  attach_when: string;
  never_use_for: string;
}

export type VideoStoryboardPlatform =
  | 'tiktok'
  | 'reels'
  | 'ozon_video'
  | 'douyin'
  | 'amazon_video';

export interface VideoHookVariant {
  id: string;
  variant?: 'A' | 'B' | 'C' | string;
  label: string;
  angle: string;
  duration_sec: number;
  opening_visual: string;
  voiceover: string;
  on_screen_text: string;
  expected_ctr_lift: string;
  reuse_middle_shots: boolean;
}

export type VideoStoryboardShotPhase =
  | 'hook'
  | 'proof'
  | 'demo'
  | 'bridge'
  | 'cta'
  | string;

export interface VideoStoryboardShot {
  id: string;
  shot_no: number;
  phase: VideoStoryboardShotPhase;
  duration_sec: number;
  shot_size: string;
  camera_movement: string;
  camera_body: string;
  lens: string;
  aperture?: string;
  lighting_kelvin: number;
  visual_prompt: string;
  voiceover: string;
  subtitle_safe_zone: string;
  status: 'ready' | 'deduced' | 'reshoot_done' | string;
  reshoot_count: number;
  director_note?: string;
}

export interface VideoStoryboardAssetLock {
  role: string;
  label: string;
  rule: string;
  never_use_for?: string;
}

export interface VideoStoryboard {
  id: string;
  platform: VideoStoryboardPlatform;
  aspect_ratio: string;
  duration_sec: number;
  camera_body: string;
  lens: string;
  lighting_kelvin: number;
  custom_brief?: string;
  active_hook_id: string;
  hooks_ab: VideoHookVariant[];
  shots: VideoStoryboardShot[];
  asset_locks: VideoStoryboardAssetLock[];
  updated_at?: string;
}

export interface GridSliceCell {
  index: number;
  row: number;
  col: number;
  url: string;
  width: number;
  height: number;
  sha256: string;
}

export interface ProductClaimEvidence {
  claim: string;
  evidence: string;
  localized_claim: string;
  status: 'model_checked' | 'manual_review';
}

export interface EditableTextLayer {
  id: string;
  role: 'title' | 'subtitle' | 'badge' | 'callout' | 'custom';
  text: string;
  x: number;
  y: number;
  width: number;
  font_size: number;
  font_weight: number;
  fill: string;
  align: 'left' | 'center' | 'right';
  rotation: number;
  locked: boolean;
  font_family?: string;
  italic?: boolean;
  stroke?: string;
  stroke_width?: number;
  shadow_color?: string;
  shadow_blur?: number;
  background_fill?: string;
  background_radius?: number;
  background_padding?: number;
  letter_spacing?: number;
  line_height?: number;
  opacity?: number;
  visible?: boolean;
  z_index?: number;
}

export type DesignElementKind =
  | 'badge'
  | 'price_tag'
  | 'shape'
  | 'callout'
  | 'sticker';

export type DesignShapeVariant =
  | 'rect'
  | 'pill'
  | 'circle'
  | 'starburst'
  | 'line'
  | 'gradient_bar';

export interface DesignElement {
  id: string;
  kind: DesignElementKind;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  locked: boolean;
  visible: boolean;
  z_index?: number;
  // Colors & borders
  fill?: string;
  fill_secondary?: string;
  stroke?: string;
  stroke_width?: number;
  corner_radius?: number;
  // Text inside badge / price_tag / callout
  text?: string;
  sub_text?: string;
  original_price?: string;
  currency?: string;
  text_color?: string;
  font_size?: number;
  font_weight?: number;
  font_family?: string;
  // Shape / callout / sticker specifics
  shape_variant?: DesignShapeVariant;
  callout_direction?: 'left' | 'right';
  image_url?: string;
}

export interface CopilotStudioAction {
  id: string;
  type: 'add_element' | 'add_text' | 'update_title' | 'apply_preset';
  payload: Record<string, unknown>;
}

export interface ImageTransform {
  offset_x: number;
  offset_y: number;
  zoom: number;
  rotation: number;
  flip_x: boolean;
  flip_y: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
}

export interface OcrTextLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrTextResult {
  engine_language: string;
  available_languages: string[];
  lines: OcrTextLine[];
  warning: string;
}

export interface ComfyWorkflowTemplate {
  workflow_key: WorkflowKey;
  name: string;
  mode: 'image' | 'video';
  pipeline: string;
  description: string;
  default_model: string;
  steps: number;
  cfg: number;
  sampler_name: string;
  width: number;
  height: number;
  custom_json?: Record<string, unknown> | null;
  updated_at: string;
}

export interface ComfyEngineConfig {
  execution_engine: ExecutionEngine;
  server_url: string;
  client_id: string;
  max_concurrent_jobs: number;
  default_vlm_model: string;
  default_image_model: string;
  default_video_model: string;
  default_image_size: '1K' | '2K' | '4K';
  default_video_duration: '5s' | '8s' | '10s';
  default_video_aspect: '16:9' | '9:16';
  last_ping_ok?: boolean | null;
  last_ping_message?: string;
  last_ping_at?: string;
  workflows: ComfyWorkflowTemplate[];
}

export type SupportedLanguageCode = 'en' | 'zh' | 'ja' | 'fr' | 'de' | 'ar' | 'ru';

export type CopyStyleKey =
  | 'luxury_minimal'
  | 'direct_conversion'
  | 'lifestyle_warm'
  | 'tech_precision'
  | 'social_trendy';

export interface CountryLocalePreset {
  code: SupportedLanguageCode;
  nameZh: string;
  nativeName: string;
  region: string;
  direction: 'ltr' | 'rtl';
  preferredSafeArea: SafeAreaPosition;
  preferredAlign: 'left' | 'right' | 'center';
  recommendedStyle: CopyStyleKey;
  defaultTemplateId: string;
  fontFamily: string;
  fontScale: number;
  maxTitleChars: number;
  maxSubChars: number;
  layoutHabitTitle: string;
  layoutHabitSummary: string;
  visualPreference: string;
  culturalNotes: string;
  promptRule: string;
  updated_at?: string;
}

export interface LocalizedCopyEntry {
  lang: SupportedLanguageCode;
  style: CopyStyleKey;
  direction: 'ltr' | 'rtl';
  product_name: string;
  selling_points: string[];
  glossary_notes?: string;
  back_translation_summary?: string;
  layout_safe_verified: boolean;
  updated_at: string;
}

export interface BrandColorPalette {
  primary: string;
  accent: string;
  bg: string;
  secondary?: string;
  text?: string;
}

export interface BrandPreset {
  id: string;
  name: string;
  tagline?: string;
  target_audience?: string;
  voice_tone?: string[];
  logo_url?: string;
  logo_dark_url?: string;
  display_font?: string;
  body_font?: string;
  color_palette: BrandColorPalette;
  lighting_style: string;
  camera_lens: string;
  material_keywords?: string[];
  visual_guidelines?: string;
  negative_prompts: string;
  moodboard_urls: string[];
  updated_at?: string;
}

export interface ProductVariant {
  id: string;
  model_no: string;
  spec: string;
  color_name: string;
  color_hex: string;
  price?: string;
  notes?: string;
}

export type CanvasNodeType =
  | 'triggerNode'
  | 'sourceNode'
  | 'brandNode'
  | 'llmNode'
  | 'plannerNode'
  | 'promptNode'
  | 'translateNode'
  | 'conditionNode'
  | 'codeNode'
  | 'mergeNode'
  | 'renderNode'
  | 'httpNode'
  | 'exportNode'
  | 'customNode';

export type NodeModuleCategory =
  | 'trigger'
  | 'ai'
  | 'logic'
  | 'generate'
  | 'integration';

export interface NodeModuleFieldSpec {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'number';
  options?: string[];
  placeholder?: string;
}

export interface NodeModuleDefinition {
  key: string;
  nodeType: CanvasNodeType;
  category: NodeModuleCategory;
  name: string;
  subtitle: string;
  description: string;
  badge: string;
  accentColor?: string;
  isBuiltin?: boolean;
  taskType?: TaskType;
  aspectRatio?: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
  inputs?: string[];
  outputs?: string[];
  fields?: NodeModuleFieldSpec[];
  defaultData?: Record<string, unknown>;
  updated_at?: string;
}

export interface CanvasNodeSerialized {
  id: string;
  type: CanvasNodeType;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}

export interface CanvasEdgeSerialized {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  type?: string;
  animated?: boolean;
  label?: string;
  strokeColor?: string;
}

export interface CanvasJson {
  nodes: CanvasNodeSerialized[];
  edges: CanvasEdgeSerialized[];
}

export interface WorkflowValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  node_id?: string | null;
  edge_id?: string | null;
}

export interface WorkflowValidationResult {
  valid: boolean;
  issues: WorkflowValidationIssue[];
  workflow_version: number;
  published_at?: string | null;
}

export interface WorkflowRun {
  id: string;
  sku_id: string;
  workflow_version: number;
  execution_source?: 'draft' | 'published' | 'legacy';
  execution_runner?: 'worker' | 'client';
  input_sha256?: string | null;
  execution_canvas?: CanvasJson;
  resumed_from_run_id?: string | null;
  status:
    | 'RUNNING'
    | 'CANCELLING'
    | 'COMPLETED'
    | 'FAILED'
    | 'CANCELLED'
    | 'TIMED_OUT';
  node_count: number;
  success_count: number;
  error_count: number;
  skipped_count: number;
  trace: Array<Record<string, unknown>>;
  checkpoint?: Record<string, unknown>;
  idempotency_key?: string | null;
  timeout_seconds?: number;
  heartbeat_at?: string | null;
  cancel_requested_at?: string | null;
  last_node_id?: string | null;
  started_at: string;
  finished_at: string | null;
  idempotency_reused?: boolean;
}

export interface AIPatchEvent {
  id: string;
  sku_id: string;
  node_id: string;
  patch_id: string;
  action: 'APPLIED' | 'REVERTED';
  source_type: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  actor_id: string | null;
  created_at: string;
  reused?: boolean;
}

export interface SkuArtifact {
  id: string;
  sku_id: string;
  artifact_type: string;
  url: string;
  label: string;
  metadata: Record<string, unknown>;
  source_current?: boolean;
  media_review?: MediaReview | null;
  created_at: string;
}

export interface MediaReview {
  id: string;
  status: 'APPROVED' | 'REJECTED';
  source_sha256: string;
  output_sha256: string;
  reviewed_by: string;
  reviewed_at: string;
  note: string;
}

export interface SkuProject {
  id: string;
  sku_code: string;
  brand_id: string;
  product_name: string;
  model_number?: string;
  category?: string;
  supplier_url?: string;
  notes?: string;
  folder_path?: string;
  variants?: ProductVariant[];
  logo_urls?: string[];
  extra_videos?: string[];
  selling_points: string[];
  target_lang?: SupportedLanguageCode;
  copy_style?: CopyStyleKey;
  marketplace_profile?: MarketplaceProfile;
  claim_evidence?: ProductClaimEvidence[];
  delivery_checks?: string[];
  production_mode?: ProductionMode;
  image_model?: string;
  video_model?: string;
  localized_copy?: Partial<Record<SupportedLanguageCode, LocalizedCopyEntry>>;
  source_images: string[];
  cutout_image_url: string;
  competitor_images: string[];
  reference_rules?: ReferenceBoardRule[];
  video_storyboard?: VideoStoryboard | null;
  competitor_layout_analysis?: string;
  product_material_features?: string;
  canvas_json: CanvasJson;
  canvas_revision: number;
  workflow_version: number;
  workflow_has_published_inputs?: boolean;
  workflow_published_at: string | null;
  workflow_has_unpublished_changes: boolean;
  status: SkuStatus;
  created_at: string;
}

export interface TaskPromptPayload {
  positive_prompt: string;
  camera_movement?: string | null;
  safe_area: SafeAreaPosition;
  overlay_copy_title: string;
  overlay_copy_sub: string;
  copy_lang?: SupportedLanguageCode;
  copy_style?: CopyStyleKey;
  text_direction?: 'ltr' | 'rtl';
  back_translation_zh?: string;
  model_id?: string;
  aspect_ratio?: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
  image_size?: '1K' | '2K' | '4K';
  video_duration?: '5s' | '8s' | '10s';
  marketplace_profile?: MarketplaceProfile;
  product_brief?: ProductImageBrief | null;
  text_layers?: EditableTextLayer[];
  text_layers_edited?: boolean;
  design_elements?: DesignElement[];
  image_transform?: ImageTransform | null;
  seed: number;
  comfy_workflow_json?: Record<string, unknown>;
}

export interface ImageCheck {
  status: 'PREVIEW' | 'PASSED' | 'REJECTED' | 'HOLD';
  method: 'placeholder' | 'pixel' | 'vision' | 'unavailable';
  identity?: 'same' | 'changed' | 'uncertain';
  ratio_matches?: boolean;
  output_sha256?: string;
}

export interface RenderTask {
  id: string;
  sku_id: string;
  node_id: string;
  task_type: TaskType;
  slot_index: number;
  title: string;
  workflow_key: WorkflowKey;
  prompt_payload: TaskPromptPayload;
  status: TaskStatus;
  retry_count: number;
  qa_score: number | null;
  qa_feedback: string | null;
  output_url: string | null;
  source_frame_task_id?: string | null;
  video_plan?: {
    run_id: string;
    input_sha256: string;
    execution_source: 'published' | 'draft';
    workflow_version: number;
    aspect_ratio: '16:9' | '9:16';
    video_duration: '5s' | '8s' | '10s';
  } | null;
  video_check?: {
    status: 'PREVIEW' | 'DECODED' | 'FAILED' | 'STALE';
    format_errors?: string[];
    origin?: 'external_upload';
    provider?: 'lovart' | 'other';
  } | null;
  image_check?: ImageCheck | null;
  media_review?: MediaReview | null;
  timeout_seconds?: number;
  queue_generation?: number;
  cancel_requested_at?: string | null;
  started_at?: string | null;
  heartbeat_at?: string | null;
  finished_at?: string | null;
  updated_at: string;
}

export interface LayoutTemplate {
  id: string;
  name: string;
  description?: string;
  locale_code?: SupportedLanguageCode | 'all';
  is_builtin?: boolean;
  safe_area: SafeAreaPosition;
  safe_area_box: { x: number; y: number; w: number; h: number };
  konva_schema: {
    titleFontSize: number;
    subFontSize: number;
    titleColor: string;
    subColor: string;
    badgeBg: string;
    accentColor: string;
    align: 'left' | 'right' | 'center';
    fontFamily?: string;
    showBrandChip?: boolean;
    overlayScrim?: 'none' | 'dark_left' | 'dark_right' | 'dark_bottom' | 'light_soft';
    logoSlot?: {
      enabled: boolean;
      x: number;
      y: number;
      width: number;
      opacity: number;
    };
  };
  updated_at?: string;
}

export interface Asset {
  id: string;
  asset_type: AssetType;
  url: string;
  label: string;
  sku_code?: string;
  tags: string[];
  created_at: string;
}

export interface TaskSpec {
  task_type: TaskType;
  title: string;
  positive_prompt: string;
  camera_movement?: string | null;
  safe_area: SafeAreaPosition;
  overlay_copy_title: string;
  overlay_copy_sub: string;
  marketplace_profile?: MarketplaceProfile;
  aspect_ratio?: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
  product_brief?: ProductImageBrief | null;
  text_layers?: EditableTextLayer[];
  image_transform?: ImageTransform | null;
}

export interface SkuVisualPlan {
  competitor_layout_analysis: string;
  product_material_features: string;
  tasks: TaskSpec[];
  marketplace_profile: MarketplaceProfile;
  claim_evidence: ProductClaimEvidence[];
  delivery_checks: string[];
}

export type AgentThinkingLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export type AgentPersonaKey =
  | 'creative_director'
  | 'conversion_optimizer'
  | 'storyboard_director'
  | 'localization_qa';

export interface AgentConfig {
  persona: AgentPersonaKey;
  model_id: string;
  thinking_level: AgentThinkingLevel;
  system_prompt: string;
  enable_search_grounding: boolean;
  enable_mcp_tools: boolean;
  custom_llm_base_url: string;
  custom_llm_model: string;
  custom_llm_env_key_name: string;
  updated_at: string;
}

export interface GeneratedWorkflowTaskSpec {
  task_type: TaskType;
  title: string;
  positive_prompt: string;
  camera_movement?: string | null;
  safe_area: SafeAreaPosition;
  aspect_ratio?: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
  overlay_copy_title: string;
  overlay_copy_sub: string;
  chain_from_index?: number | null;
}

export interface GeneratedWorkflowSpec {
  workflow_name: string;
  summary: string;
  target_lang?: SupportedLanguageCode;
  copy_style?: CopyStyleKey;
  include_source?: boolean;
  include_brand?: boolean;
  include_planner?: boolean;
  include_translate?: boolean;
  include_export?: boolean;
  export_provider?: OAuthProviderId;
  prompt_note?: string;
  tasks: GeneratedWorkflowTaskSpec[];
}

export type WorkflowDialogStage =
  | 'clarifying'
  | 'confirming'
  | 'capability_gap'
  | 'ready';

export interface SocraticQuestion {
  id: string;
  question: string;
  why_it_matters: string;
  options: string[];
}

export interface WorkflowCapabilityGap {
  requested_feature: string;
  reason: string;
  workaround: string;
  recommended_entry?: 'comfy' | 'mcp' | 'oauth' | 'studio' | 'extractor' | null;
}

export interface WorkflowChecklistItem {
  dimension: string;
  status: 'confirmed' | 'unclear' | 'unsupported';
  detail: string;
}

export interface WorkflowArchitectTurnResponse {
  stage: WorkflowDialogStage;
  assistant_message: string;
  checklist: WorkflowChecklistItem[];
  questions: SocraticQuestion[];
  capability_gaps: WorkflowCapabilityGap[];
  proposed_spec?: GeneratedWorkflowSpec | null;
  ready_to_build: boolean;
}

export interface WorkflowArchitectChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  turn?: WorkflowArchitectTurnResponse;
  committed?: boolean;
  created_at: string;
}

export interface AgentCanvasAction {
  type:
    | 'update_task_prompt'
    | 'switch_task_type'
    | 'enqueue_tasks'
    | 'trigger_videos'
    | 'localize_sku'
    | 'build_workflow';
  task_ids?: string[];
  positive_prompt?: string;
  camera_movement?: string | null;
  safe_area?: SafeAreaPosition;
  overlay_copy_title?: string;
  overlay_copy_sub?: string;
  task_type?: TaskType;
  target_lang?: SupportedLanguageCode;
  copy_style?: CopyStyleKey;
  workflow_prompt?: string;
  workflow_mode?: 'replace' | 'append';
  summary: string;
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: AgentCanvasAction[];
  applied?: boolean;
  created_at: string;
}

export interface CanvasCheckupIssue {
  id: string;
  severity: 'high' | 'medium' | 'low';
  task_id?: string | null;
  category: 'consistency' | 'layout' | 'copy' | 'qa' | 'video';
  issue: string;
  suggestion: string;
  auto_fix?: {
    positive_prompt?: string;
    safe_area?: SafeAreaPosition;
    camera_movement?: string | null;
    enqueue?: boolean;
  } | null;
}

export type ConnectorType = 'oauth' | 'mcp' | 'webhook';

export type OAuthProviderId = 'github' | 'notion' | 'shopify' | 'custom';

export interface OAuthProviderConfig {
  provider: OAuthProviderId;
  display_name: string;
  client_id: string;
  secret_env_var: string; // Server-side env var name only (never raw secret)
  scopes: string;
  shop_domain?: string; // Shopify *.myshopify.com
  auth_url?: string; // Custom OAuth authorize endpoint
  token_url?: string; // Custom OAuth token endpoint
  sync_target?: string; // GitHub owner/repo | Notion Parent DB/Page ID | Custom Sync URL
  sync_branch?: string; // GitHub branch (default 'main')
  sync_path?: string; // GitHub path prefix (default 'jaaz-assets')
  auto_sync: boolean;
  last_sync_at?: string;
  last_sync_ok?: boolean | null;
  last_sync_message?: string;
  updated_at?: string;
}

export interface McpToolInfo {
  name: string;
  description?: string;
}

export interface ConnectorItem {
  id: string;
  name: string;
  type: ConnectorType;
  provider: string; // e.g., 'github' | 'notion' | 'shopify' | 'n8n' | 'dify' | 'mcp_http' | 'webhook'
  description: string;
  enabled: boolean;
  endpoint_url?: string;
  transport?: 'streamable-http' | 'sse' | 'http-post';
  auth_env_var?: string; // Server env var name only (never raw secret)
  scopes?: string[];
  status: 'connected' | 'disconnected' | 'error' | 'unconfigured';
  account_label?: string;
  last_tested_at?: string;
  last_message?: string;
  discovered_tools?: McpToolInfo[];
  updated_at: string;
}

export interface ExtractedMediaItem {
  id: string;
  url: string;
  media_type: 'image' | 'video';
  source_page: string;
  alt?: string;
  width_hint?: number;
  height_hint?: number;
  role?: 'source' | 'competitor' | 'unknown';
  role_confidence?: number;
  role_reason?: string;
}

export interface ExtractedPageResult {
  source_url: string;
  page_title: string;
  suggested_role?: 'source' | 'competitor' | 'unknown';
  role_confidence?: number;
  role_reason?: string;
  items: ExtractedMediaItem[];
  error?: string;
}

export interface ResearchLinkItem {
  url: string;
  title: string;
  category: 'competitor' | 'supplier' | 'reference';
  reason?: string;
}

export interface ResearchReport {
  id: string;
  keyword: string;
  market: string;
  platform: string;
  summary: string;
  price_band: string;
  visual_trends: string[];
  pain_points: string[];
  selling_points: string[];
  recommendations: string[];
  links: ResearchLinkItem[];
  created_at: string;
}

export type UserRole = 'admin' | 'editor' | 'reviewer' | 'viewer';

export interface WorkspaceUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  title?: string;
  avatar_color: string;
  status: 'active' | 'invited' | 'disabled';
  has_password?: boolean;
  created_at: string;
  last_active_at?: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  role: UserRole;
}

export interface OnlinePresence {
  client_id: string;
  user_id: string;
  name: string;
  role: UserRole;
  avatar_color: string;
  active_view: string;
  sku_id?: string | null;
  last_seen_at: string;
}

export interface CollabComment {
  id: string;
  sku_id: string;
  task_id?: string | null;
  node_id?: string | null;
  author_id: string;
  author_name: string;
  author_role: UserRole;
  author_color: string;
  content: string;
  resolved: boolean;
  created_at: string;
}

export interface ActivityLogItem {
  id: string;
  actor_id: string;
  actor_name: string;
  actor_role: UserRole;
  action: string;
  target_type: 'sku' | 'canvas' | 'node_module' | 'user' | 'comment' | 'settings';
  target_label: string;
  created_at: string;
}

export type SkillCategory =
  | 'visual'
  | 'copywriting'
  | 'localization'
  | 'workflow'
  | 'qa'
  | 'plugin';

export interface AgentSkill {
  id: string;
  slug: string;
  name: string;
  category: SkillCategory;
  version: string;
  description: string;
  instructions: string;
  trigger_keywords: string[];
  enabled: boolean;
  isBuiltin?: boolean;
  usage_count: number;
  optimized_count: number;
  updated_at: string;
}

export type MemoryTier = 'episodic' | 'semantic' | 'procedural';
export type MemoryScope = 'global' | 'brand' | 'sku' | 'locale';

export interface MemoryItem {
  id: string;
  tier: MemoryTier;
  scope: MemoryScope;
  scope_label?: string;
  title: string;
  content: string;
  confidence: number;
  source: 'user' | 'qa_auto' | 'dream_consolidation' | 'hermes_evolution';
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export interface EvolutionProposal {
  id: string;
  kind: 'upgrade_skill' | 'new_skill' | 'consolidate_memory';
  target_skill_id?: string | null;
  title: string;
  rationale: string;
  proposed_instructions?: string;
  proposed_category?: SkillCategory;
  proposed_memory?: {
    tier: MemoryTier;
    scope: MemoryScope;
    title: string;
    content: string;
  } | null;
  status: 'pending' | 'applied' | 'dismissed';
  created_at: string;
}

export interface EvolutionCycleRecord {
  id: string;
  mode: 'dream_consolidation' | 'hermes_evolution';
  summary: string;
  signals_analyzed: number;
  memories_created: number;
  proposals_created: number;
  created_at: string;
}

export interface QueueStats {
  activeJobs: number;
  queuedJobs: number;
  maxJobs: number;
  asOf?: string;
}

export interface StatePagination {
  offset: number;
  limit: number | null;
  count?: number;
  total: number;
  has_more: boolean;
  cursor?: string | null;
}

export interface WorkbenchStatePayload {
  brands: BrandPreset[];
  skus: SkuProject[];
  tasks: RenderTask[];
  templates: LayoutTemplate[];
  assets: Asset[];
  queue: QueueStats;
  engineConfig: ComfyEngineConfig;
  agentConfig: AgentConfig;
  connectors: ConnectorItem[];
  oauthConfigs: OAuthProviderConfig[];
  researchReports: ResearchReport[];
  localePresets: CountryLocalePreset[];
  nodeModules: NodeModuleDefinition[];
  users: WorkspaceUser[];
  onlinePresence: OnlinePresence[];
  comments: CollabComment[];
  activityLog: ActivityLogItem[];
  adminClaimed: boolean;
  skills: AgentSkill[];
  memories: MemoryItem[];
  evolutionProposals: EvolutionProposal[];
  evolutionHistory: EvolutionCycleRecord[];
  currentWorkspaceId: string;
  workspaces: WorkspaceSummary[];
  pagination?: StatePagination | null;
  revision?: number;
}
