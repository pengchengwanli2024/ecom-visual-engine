import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  ActivityLogItem,
  AgentCanvasAction,
  AgentConfig,
  AgentSkill,
  AIPatchEvent,
  Asset,
  BrandPreset,
  CanonicalWorkbenchView,
  CanvasCheckupIssue,
  CanvasJson,
  CollabComment,
  ComfyEngineConfig,
  ComfyWorkflowTemplate,
  ConnectorItem,
  ConnectorType,
  CopyStyleKey,
  CopilotStudioAction,
  CountryLocalePreset,
  DesignElement,
  EvolutionCycleRecord,
  EvolutionProposal,
  ExtractedMediaItem,
  ExtractedPageResult,
  EditableTextLayer,
  GeneratedWorkflowSpec,
  ImageTransform,
  LayoutTemplate,
  LegacyWorkbenchView,
  MarketplaceProfile,
  MemoryItem,
  MemoryScope,
  MemoryTier,
  NodeModuleDefinition,
  OAuthProviderConfig,
  ReferenceBoardRule,
  OAuthProviderId,
  OcrTextResult,
  OnlinePresence,
  ProductClaimEvidence,
  ProductVariant,
  ProductionMode,
  QueueStats,
  RenderTask,
  ResearchReport,
  SafeAreaPosition,
  SkillCategory,
  SkuProject,
  SkuArtifact,
  StatePagination,
  SupportedLanguageCode,
  TaskType,
  TranslatedLayerItem,
  TranslateLayerInput,
  TranslateLayersResult,
  UserRole,
  WorkbenchStatePayload,
  WorkbenchView,
  WorkflowRun,
  WorkflowValidationResult,
  WorkflowArchitectTurnResponse,
  WorkflowKey,
  WorkspaceSubTab,
  WorkspaceSummary,
  WorkspaceUser,
} from '../types/workbench';
import {
  DEFAULT_COUNTRY_LOCALE_PRESETS,
  getCopyStyleConfig,
  getLanguageConfig,
} from '../constants/localization';
import {
  createDefaultAgentConfig,
  createDefaultEngineConfig,
} from '../constants/models';
import { BUILTIN_NODE_MODULES } from '../constants/nodeModules';
import type { NodeModuleDefinition as NodeModuleDefinitionForMerge } from '../types/workbench';
import {
  applyTaskPatchDelta,
  expectedVideoPlanIds,
  mergePaginatedStateDelta,
  mergeQueueSnapshot,
  mergeRefreshedSkusDelta,
} from '../utils/board';

function mergeNodeModules(remote: NodeModuleDefinitionForMerge[]): NodeModuleDefinitionForMerge[] {
  const map = new Map(BUILTIN_NODE_MODULES.map((item) => [item.key, item]));
  for (const item of remote) map.set(item.key, item);
  return [...map.values()];
}

export type {
  CanonicalWorkbenchView,
  LegacyWorkbenchView,
  WorkbenchView,
  WorkspaceSubTab,
};

export type SmartOpsTab =
  | 'ops'
  | 'economics'
  | 'release'
  | 'growth-skills'
  | 'autonomous'
  | 'global-suite';
export type VideoDirectorTab =
  | 'script'
  | 'continuity'
  | 'optics-reshoot'
  | 'timeline-proposal'
  | 'whitebox-previs';

export interface NormalizedViewTarget {
  view: CanonicalWorkbenchView;
  workspaceSubTab?: WorkspaceSubTab;
  smartOpsTab?: SmartOpsTab;
}

const CANONICAL_VIEWS = new Set<CanonicalWorkbenchView>([
  'home',
  'smart-ops',
  'batch',
  'brands',
  'workflow',
  'studio',
  'video',
  'marketplace',
  'research',
  'settings',
]);

const WORKSPACE_SUB_TABS = new Set<WorkspaceSubTab>([
  'batch',
  'brands',
  'workflow',
  'studio',
  'video',
]);

function isWorkspaceSubTab(value: unknown): value is WorkspaceSubTab {
  return (
    typeof value === 'string' &&
    WORKSPACE_SUB_TABS.has(value as WorkspaceSubTab)
  );
}

export function normalizeView(
  view?: string | null,
  fallbackSubTab?: unknown
): NormalizedViewTarget {
  switch (view) {
    case 'workspace': {
      const targetTab = isWorkspaceSubTab(fallbackSubTab)
        ? fallbackSubTab
        : 'batch';
      return { view: targetTab, workspaceSubTab: targetTab };
    }
    case 'matrix':
    case 'batch':
      return { view: 'batch', workspaceSubTab: 'batch' };
    case 'brands':
      return { view: 'brands', workspaceSubTab: 'brands' };
    case 'canvas':
    case 'workflow':
      return { view: 'workflow', workspaceSubTab: 'workflow' };
    case 'studio':
      return { view: 'studio', workspaceSubTab: 'studio' };
    case 'video':
      return { view: 'video', workspaceSubTab: 'video' };
    case 'assets':
      return { view: 'research' };
    case 'commerce':
      return { view: 'smart-ops', smartOpsTab: 'economics' };
    case 'intel':
      return { view: 'smart-ops', smartOpsTab: 'ops' };
    default:
      if (view && CANONICAL_VIEWS.has(view as CanonicalWorkbenchView)) {
        return { view: view as CanonicalWorkbenchView };
      }
      return { view: 'home' };
  }
}

export type AssetHubTab = 'folders' | 'library' | 'research' | 'extractor';
export type CommerceReleaseKind = 'listing' | 'ozon_price' | 'ozon_fbs';
export type EngineDrawerTab =
  | 'members'
  | 'nodes'
  | 'skills'
  | 'memory'
  | 'engine'
  | 'workflows'
  | 'oauth'
  | 'connectors';

const CLIENT_SESSION_ID = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const STATE_PAGE_SIZE = 50;
const STATE_MAX_PAGE_SIZE = 200;
const STATE_TASK_LIMIT = 2000;
const canvasSaveQueues = new Map<string, Promise<void>>();
const workspacePageReads = new Map<string | null, Promise<void>>();

function queueWorkspacePageRead(workspaceId: string | null, read: () => Promise<void>): Promise<void> {
  const previous = workspacePageReads.get(workspaceId) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(read);
  workspacePageReads.set(workspaceId, pending);
  return pending.finally(() => {
    if (workspacePageReads.get(workspaceId) === pending) workspacePageReads.delete(workspaceId);
  });
}

function statePageUrl({
  offset, limit, taskLimit, before, through, minimal,
}: {
  offset: number;
  limit: number;
  taskLimit: number;
  before?: string | null;
  through?: string | null;
  minimal?: boolean;
}): string {
  const query = new URLSearchParams({
    sku_offset: String(offset), sku_limit: String(limit), task_limit: String(taskLimit),
  });
  if (before) query.set('sku_before', before);
  if (through) query.set('sku_through', through);
  if (minimal) query.set('minimal', 'true');
  return `/api/state?${query}`;
}

interface WorkbenchStore {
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
  adminClaimAllowed: boolean;
  skills: AgentSkill[];
  memories: MemoryItem[];
  evolutionProposals: EvolutionProposal[];
  evolutionHistory: EvolutionCycleRecord[];

  currentUser: WorkspaceUser | null;
  authToken: string | null;
  authReady: boolean;
  authError: string | null;
  clientId: string;
  currentWorkspaceId: string | null;
  workspaces: WorkspaceSummary[];
  statePagination: StatePagination | null;

  activeView: WorkbenchView;
  workspaceSubTab: WorkspaceSubTab;
  smartOpsTab: SmartOpsTab;
  videoDirectorTab: VideoDirectorTab;
  commerceReleaseTarget: { kind: CommerceReleaseKind; id: string; workspaceId: string | null } | null;
  assetHubTab: AssetHubTab;
  pendingExtractUrls: string[];
  pendingResearchContext: {
    keyword?: string;
    sellingPoints?: string[];
  } | null;
  engineDrawerTab: EngineDrawerTab;
  selectedSkuId: string | null;
  selectedTaskId: string | null;
  isNewSkuModalOpen: boolean;
  editingSkuId: string | null;
  isEngineDrawerOpen: boolean;
  isCollabDrawerOpen: boolean;
  collabTargetNodeId: string | null;
  isAuthModalOpen: boolean;
  isListingModalOpen: boolean;
  listingModalSkuId: string | null;
  isCopilotOpen: boolean;
  copilotSeedPrompt: string | null;
  copilotContextNodeId: string | null;
  pendingStudioAction: CopilotStudioAction | null;
  pendingVideoAction: { type: 'open_frame_deconstruct'; skuId?: string; result?: unknown } | null;
  pendingAutonomousSweep: { trigger?: boolean; platform?: string } | null;
  studioCanvasBg: string;
  workflowPickReferenceActive: boolean;
  workflowPickReferenceTargetNodeId: string | null;

  loading: boolean;
  sseConnected: boolean;
  sseConnectionVersion: number;
  mediaReviewVersions: Record<string, number>;
  listingReleaseVersion: number;
  notice: { type: 'info' | 'error'; text: string } | null;

  setActiveView: (view: WorkbenchView) => void;
  setWorkspaceSubTab: (tab: WorkspaceSubTab) => void;
  openWorkspaceTab: (tab: WorkspaceSubTab, skuId?: string | null) => void;
  setSmartOpsTab: (tab: SmartOpsTab) => void;
  setVideoDirectorTab: (tab: VideoDirectorTab) => void;
  openCommerceRelease: (kind: CommerceReleaseKind, id: string) => void;
  setAssetHubTab: (tab: AssetHubTab) => void;
  openExtractorWithUrls: (
    urls: string[],
    context?: { keyword?: string; sellingPoints?: string[] }
  ) => void;
  clearPendingExtractUrls: () => void;
  setSelectedSkuId: (skuId: string | null) => void;
  openCanvasForSku: (skuId: string) => void;
  openStudioForTask: (taskId: string) => void;
  openVideoDirector: (tab?: VideoDirectorTab, skuId?: string | null) => void;
  openVideoDirectorForSku: (skuId?: string | null) => void;
  openProductFolder: (skuId: string) => void;
  setNewSkuModalOpen: (open: boolean) => void;
  setEditingSkuId: (skuId: string | null) => void;
  setEngineDrawerOpen: (open: boolean, tab?: EngineDrawerTab) => void;
  setEngineDrawerTab: (tab: EngineDrawerTab) => void;
  setCollabDrawerOpen: (open: boolean, nodeId?: string | null) => void;
  setAuthModalOpen: (open: boolean) => void;
  setListingModalOpen: (open: boolean) => void;
  openListingModal: (skuId?: string | null) => void;
  setCopilotOpen: (open: boolean) => void;
  openCopilot: (options?: { prompt?: string; nodeId?: string | null }) => void;
  clearCopilotSeedPrompt: () => void;
  dispatchStudioAction: (action: CopilotStudioAction) => void;
  clearPendingStudioAction: () => void;
  setPendingVideoAction: (
    action: { type: 'open_frame_deconstruct'; skuId?: string; result?: unknown } | null
  ) => void;
  setPendingAutonomousSweep: (
    sweep: { trigger?: boolean; platform?: string } | null
  ) => void;
  setStudioCanvasBg: (bg: string) => void;
  setWorkflowPickReference: (active: boolean, targetNodeId?: string | null) => void;
  setCurrentWorkspace: (workspaceId: string) => Promise<void>;
  createWorkspace: (name: string) => Promise<boolean>;
  setNotice: (notice: { type: 'info' | 'error'; text: string } | null) => void;

  fetchState: (options?: { skuLimit?: number; taskLimit?: number }) => Promise<void>;
  loadMoreSkus: () => Promise<void>;
  refreshSkus: (skuIds: string[]) => Promise<boolean>;
  invalidateMediaReviews: (skuIds: string[]) => void;
  connectEvents: () => () => void;

  updateEngineConfig: (
    patch: Partial<Omit<ComfyEngineConfig, 'workflows'>>
  ) => Promise<void>;
  testComfyServer: (serverUrlOverride?: string) => Promise<boolean>;
  updateComfyWorkflow: (
    workflowKey: WorkflowKey,
    patch: Partial<Omit<ComfyWorkflowTemplate, 'workflow_key'>>
  ) => Promise<void>;
  resetComfyWorkflow: (workflowKey: WorkflowKey) => Promise<void>;

  updateAgentConfig: (patch: Partial<AgentConfig>) => Promise<void>;
  sendCanvasAgentChat: (
    skuId: string,
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>
  ) => Promise<{ reply: string; actions: AgentCanvasAction[] } | null>;
  applyCanvasAgentActions: (
    skuId: string,
    actions: AgentCanvasAction[]
  ) => Promise<boolean>;
  runCanvasCheckup: (skuId: string) => Promise<{
    score: number;
    summary: string;
    issues: CanvasCheckupIssue[];
  } | null>;

  createConnector: (input: {
    name: string;
    type: ConnectorType;
    provider: string;
    description: string;
    endpoint_url?: string;
    transport?: 'streamable-http' | 'sse' | 'http-post';
    auth_env_var?: string;
  }) => Promise<ConnectorItem | null>;
  updateConnector: (
    id: string,
    patch: Partial<Omit<ConnectorItem, 'id'>>
  ) => Promise<void>;
  deleteConnector: (id: string) => Promise<void>;
  testConnector: (id: string) => Promise<{ ok: boolean; message: string }>;

  updateOAuthConfig: (
    provider: OAuthProviderId,
    patch: Partial<Omit<OAuthProviderConfig, 'provider'>>
  ) => Promise<OAuthProviderConfig | null>;
  disconnectOAuth: (provider: OAuthProviderId) => Promise<boolean>;
  syncOAuthAssets: (
    provider: OAuthProviderId,
    skuId?: string
  ) => Promise<{ ok: boolean; message: string; syncedUrl?: string }>;

  runKeywordResearch: (
    keyword: string,
    market: string,
    platform: string
  ) => Promise<ResearchReport | null>;
  deleteResearchReport: (id: string) => Promise<void>;
  extractMediaFromUrls: (urls: string[]) => Promise<ExtractedPageResult[]>;
  importExtractedMedia: (payload: {
    items: ExtractedMediaItem[];
    mode:
      | 'assets_only'
      | 'attach_source'
      | 'attach_competitor'
      | 'create_sku'
      | 'auto_roles';
    skuId?: string;
    skuCode?: string;
    productName?: string;
    brandId?: string;
    sellingPoints?: string[];
  }) => Promise<{
    importedCount: number;
    skuId?: string;
    unresolvedCount?: number;
    roleCounts?: Record<string, number>;
  } | null>;

  createSkusBatch: (
    items: Array<{
      sku_code: string;
      brand_id: string;
      product_name: string;
      model_number?: string;
      category?: string;
      supplier_url?: string;
      notes?: string;
      variants?: ProductVariant[];
      selling_points: string[];
      target_lang?: SupportedLanguageCode;
      copy_style?: CopyStyleKey;
      marketplace_profile?: MarketplaceProfile;
      production_mode?: ProductionMode;
      image_model?: string;
      video_model?: string;
      source_image_url?: string;
      source_images?: string[];
      competitor_image_url?: string;
      competitor_images?: string[];
    }>,
    autoPlan?: boolean
  ) => Promise<{ created: number; skuIds: string[] } | null>;

  approveVideosForSku: (skuId: string, sceneTaskIds: string[]) => Promise<number>;
  bindSkuBrand: (skuId: string, brandId: string) => Promise<boolean>;
  updateSkuProduction: (
    skuId: string,
    patch: {
      production_mode?: ProductionMode;
      image_model?: string;
      video_model?: string;
    }
  ) => Promise<void>;
  updateSkuLocalization: (
    skuId: string,
    targetLang: SupportedLanguageCode,
    copyStyle: CopyStyleKey
  ) => Promise<void>;
  localizeSku: (
    skuId: string,
    targetLang: SupportedLanguageCode,
    copyStyle: CopyStyleKey
  ) => Promise<boolean>;
  runVlmPlan: (
    skuId: string,
    autoEnqueueImages?: boolean,
    enqueueMode?: 'none' | 'image_only' | 'video_only' | 'image_and_video'
  ) => Promise<void>;
  enqueueTask: (taskId: string) => Promise<void>;
  cancelTask: (taskId: string) => Promise<boolean>;
  retryAllFailed: (skuId?: string) => Promise<void>;
  triggerVideos: (skuId?: string) => Promise<void>;
  saveCanvasJson: (skuId: string, canvasJson: CanvasJson) => Promise<void>;
  saveRefinedArtifact: (
    skuId: string,
    dataUrl: string,
    fileName: string,
    metadata?: Record<string, unknown>,
    expectedUpdatedAt?: string
  ) => Promise<SkuArtifact | null>;
  validateWorkflow: (skuId: string) => Promise<WorkflowValidationResult | null>;
  publishWorkflow: (skuId: string) => Promise<WorkflowValidationResult | null>;
  discardWorkflowDraft: (skuId: string) => Promise<boolean>;
  startWorkflowRun: (
    skuId: string,
    options?: {
      idempotencyKey?: string;
      timeoutSeconds?: number;
      resumeFromRunId?: string;
      source?: 'draft' | 'published';
    }
  ) => Promise<WorkflowRun | null>;
  getWorkflowRun: (runId: string) => Promise<WorkflowRun | null>;
  cancelWorkflowRun: (runId: string) => Promise<WorkflowRun | null>;
  listWorkflowRuns: (skuId: string, limit?: number) => Promise<WorkflowRun[] | null>;
  updateWorkflowRun: (
    runId: string,
    patch: Partial<
      Pick<
        WorkflowRun,
        | 'status'
        | 'node_count'
        | 'success_count'
        | 'error_count'
        | 'skipped_count'
        | 'trace'
        | 'checkpoint'
        | 'last_node_id'
      >
    > & {
      heartbeat?: boolean;
    }
  ) => Promise<WorkflowRun | null>;
  recordAiPatch: (
    skuId: string,
    payload: {
      node_id: string;
      patch_id: string;
      action: 'APPLIED' | 'REVERTED';
      source_type?: string;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    }
  ) => Promise<AIPatchEvent | null>;
  listAiPatches: (
    skuId: string,
    nodeId?: string
  ) => Promise<AIPatchEvent[] | null>;
  createTaskNode: (
    skuId: string,
    input: {
      task_type: TaskType;
      title?: string;
      positive_prompt?: string;
      camera_movement?: string | null;
      safe_area?: RenderTask['prompt_payload']['safe_area'];
      aspect_ratio?: RenderTask['prompt_payload']['aspect_ratio'];
      overlay_copy_title?: string;
      overlay_copy_sub?: string;
      position?: { x: number; y: number };
      source_node_id?: string;
      source_handle?: string;
    }
  ) => Promise<{ task: RenderTask; nodeId: string } | null>;
  deleteTaskNode: (skuId: string, taskId: string) => Promise<boolean>;
  applyWorkflowBlueprint: (
    skuId: string,
    blueprintId: string,
    mode?: 'replace' | 'append',
    autoEnqueue?: boolean
  ) => Promise<{ workflow_name: string; summary: string; createdCount: number } | null>;
  generateWorkflowByPrompt: (
    skuId: string,
    prompt: string,
    mode?: 'replace' | 'append',
    autoEnqueue?: boolean
  ) => Promise<{ workflow_name: string; summary: string; createdCount: number } | null>;
  sendWorkflowArchitectChat: (
    skuId: string,
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    mode?: 'replace' | 'append'
  ) => Promise<WorkflowArchitectTurnResponse | null>;
  commitWorkflowSpec: (
    skuId: string,
    spec: GeneratedWorkflowSpec,
    mode?: 'replace' | 'append',
    autoEnqueue?: boolean
  ) => Promise<{
    workflow_name: string;
    summary: string;
    createdCount: number;
    nodesCount: number;
    edgesCount: number;
  } | null>;
  updateTask: (
    taskId: string,
    patch: {
      title?: string;
      task_type?: TaskType;
      workflow_key?: WorkflowKey;
      positive_prompt?: string;
      camera_movement?: string | null;
      safe_area?: RenderTask['prompt_payload']['safe_area'];
      overlay_copy_title?: string;
      overlay_copy_sub?: string;
      copy_lang?: SupportedLanguageCode;
      copy_style?: CopyStyleKey;
      text_direction?: 'ltr' | 'rtl';
      back_translation_zh?: string;
      model_id?: string;
      aspect_ratio?: RenderTask['prompt_payload']['aspect_ratio'];
      image_size?: RenderTask['prompt_payload']['image_size'];
      video_duration?: RenderTask['prompt_payload']['video_duration'];
      seed?: number;
      text_layers?: EditableTextLayer[];
      design_elements?: DesignElement[];
      image_transform?: ImageTransform | null;
    }
  ) => Promise<boolean>;
  updateTaskChecked: (
    taskId: string,
    patch: Parameters<WorkbenchStore['updateTask']>[1],
    expectedUpdatedAt: string,
    workspaceId: string | null
  ) => Promise<RenderTask>;
  inpaintTask: (
    taskId: string,
    baseImageUrl: string,
    maskDataUrl: string,
    instruction: string
  ) => Promise<string | null>;
  outpaintTask: (
    taskId: string,
    baseImageUrl: string,
    aspectRatio: '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
  ) => Promise<boolean>;
  ocrTask: (
    taskId: string,
    baseImageUrl: string,
    language?: string
  ) => Promise<OcrTextResult | null>;
  translateCopy: (
    title: string,
    sub: string,
    targetLang: SupportedLanguageCode,
    copyStyle?: CopyStyleKey,
    productContext?: string
  ) => Promise<{
    title: string;
    sub: string;
    lang: SupportedLanguageCode;
    style: CopyStyleKey;
    direction: 'ltr' | 'rtl';
    back_translation_zh: string;
    layout_check: string;
    layers?: TranslatedLayerItem[];
    translated?: boolean;
    engine?: string;
  } | null>;
  translateLayers: (
    layers: TranslateLayerInput[],
    targetLang: SupportedLanguageCode,
    copyStyle?: CopyStyleKey,
    productContext?: string
  ) => Promise<TranslateLayersResult | null>;
  createBrand: (input: Omit<BrandPreset, 'id'>) => Promise<BrandPreset | null>;
  updateBrand: (
    id: string,
    patch: Partial<Omit<BrandPreset, 'id'>>
  ) => Promise<BrandPreset | null>;
  deleteBrand: (id: string) => Promise<boolean>;
  generateAiBrand: (brief: string, category: string) => Promise<BrandPreset | null>;

  createTemplate: (
    input: Omit<LayoutTemplate, 'id' | 'updated_at'>
  ) => Promise<LayoutTemplate | null>;
  updateTemplate: (
    id: string,
    patch: Partial<Omit<LayoutTemplate, 'id'>>
  ) => Promise<LayoutTemplate | null>;
  deleteTemplate: (id: string) => Promise<boolean>;

  updateLocalePreset: (
    code: SupportedLanguageCode,
    patch: Partial<Omit<CountryLocalePreset, 'code'>>
  ) => Promise<CountryLocalePreset | null>;
  resetLocalePreset: (code: SupportedLanguageCode) => Promise<CountryLocalePreset | null>;

  updateSkuProfile: (
    skuId: string,
    patch: {
      sku_code?: string;
      product_name?: string;
      brand_id?: string;
      target_lang?: SupportedLanguageCode;
      copy_style?: CopyStyleKey;
      production_mode?: ProductionMode;
      image_model?: string;
      video_model?: string;
      source_image_url?: string;
      model_number?: string;
      category?: string;
      supplier_url?: string;
      notes?: string;
      selling_points?: string[];
      variants?: ProductVariant[];
      reference_rules?: ReferenceBoardRule[];
      cutout_image_url?: string;
      marketplace_profile?: MarketplaceProfile;
      claim_evidence?: ProductClaimEvidence[];
    }
  ) => Promise<SkuProject | null>;
  deleteSku: (skuId: string) => Promise<boolean>;
  batchDeleteSkus: (skuIds: string[]) => Promise<boolean>;
  uploadSkuFolderMedia: (
    skuId: string,
    folderType: 'source' | 'competitor' | 'logo' | 'video',
    dataUrlOrUrl: string,
    label?: string
  ) => Promise<string | null>;
  removeSkuFolderMedia: (
    skuId: string,
    folderType: 'source' | 'competitor' | 'logo' | 'video',
    url: string
  ) => Promise<void>;
  uploadMediaFile: (dataUrl: string, prefix?: string) => Promise<string | null>;

  // Node-Scoped TapNow/Lovart AI Dialog
  sendNodeChat: (payload: {
    skuId: string;
    nodeId: string;
    nodeType: string;
    label: string;
    nodeData: Record<string, unknown>;
    taskId?: string | null;
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
  }) => Promise<{
    reply: string;
    summary: string | null;
    task_patch: {
      positive_prompt?: string;
      camera_movement?: string | null;
      safe_area?: SafeAreaPosition;
      aspect_ratio?: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
      overlay_copy_title?: string;
      overlay_copy_sub?: string;
      enqueue?: boolean;
    } | null;
    node_data_patch: Record<string, unknown> | null;
  } | null>;

  // Single-Node / Workflow Step Execution
  executeNode: (
    payload: {
      skuId: string;
      nodeId: string;
      nodeType: string;
      label: string;
      nodeData: Record<string, unknown>;
      upstreamOutputs?: Record<string, unknown>;
      upstreamOutputsById?: Record<string, unknown>;
    },
    options?: { signal?: AbortSignal; runId?: string }
  ) => Promise<{
    nodeId: string;
    nodeType: string;
    status: 'ok' | 'error';
    durationMs: number;
    summary: string;
    output: unknown;
    branch?: 'true-out' | 'false-out';
    error?: string;
    ranAt: string;
  } | null>;

  // Custom Node Module Library CRUD
  createNodeModule: (
    input: Omit<NodeModuleDefinition, 'key' | 'updated_at'>
  ) => Promise<NodeModuleDefinition | null>;
  updateNodeModule: (
    key: string,
    patch: Partial<Omit<NodeModuleDefinition, 'key'>>
  ) => Promise<NodeModuleDefinition | null>;
  deleteNodeModule: (key: string) => Promise<boolean>;
  resetBuiltinNodeModules: () => Promise<boolean>;

  // Multi-User Auth, RBAC & Real-Time Collaboration
  fetchAuthMe: () => Promise<void>;
  claimAdminPassword: (password: string, email?: string) => Promise<boolean>;
  loginUser: (email: string, password: string) => Promise<boolean>;
  changePassword: (
    currentPassword: string,
    newPassword: string,
    confirmPassword: string
  ) => Promise<boolean>;
  logoutUser: () => Promise<void>;
  createWorkspaceUser: (input: {
    email: string;
    name: string;
    role: UserRole;
    title?: string;
    avatar_color?: string;
    password?: string;
  }) => Promise<WorkspaceUser | null>;
  updateWorkspaceUser: (
    id: string,
    patch: {
      name?: string;
      role?: UserRole;
      title?: string;
      avatar_color?: string;
      status?: 'active' | 'invited' | 'disabled';
      password?: string;
    }
  ) => Promise<WorkspaceUser | null>;
  deleteWorkspaceUser: (id: string) => Promise<boolean>;
  reportPresence: (viewOverride?: WorkbenchView, skuOverride?: string | null) => Promise<void>;
  addCollabComment: (input: {
    sku_id: string;
    task_id?: string | null;
    node_id?: string | null;
    content: string;
  }) => Promise<CollabComment | null>;
  toggleCommentResolved: (id: string) => Promise<void>;
  deleteCollabComment: (id: string) => Promise<void>;

  // Installable / Optimizable Skills & Plugins
  createSkill: (input: {
    name: string;
    slug?: string;
    category?: SkillCategory;
    version?: string;
    description?: string;
    instructions: string;
    trigger_keywords?: string[];
  }) => Promise<AgentSkill | null>;
  updateSkill: (
    id: string,
    patch: Partial<
      Pick<
        AgentSkill,
        'name' | 'category' | 'version' | 'description' | 'instructions' | 'trigger_keywords' | 'enabled'
      >
    >
  ) => Promise<AgentSkill | null>;
  deleteSkill: (id: string) => Promise<boolean>;
  optimizeSkill: (
    id: string,
    goal?: string
  ) => Promise<{ skill: AgentSkill; changelog: string } | null>;

  // Layered Memory & Claude Dream / Hermes Self-Evolution
  createMemory: (input: {
    tier?: MemoryTier;
    scope?: MemoryScope;
    scope_label?: string;
    title: string;
    content: string;
    pinned?: boolean;
  }) => Promise<MemoryItem | null>;
  updateMemory: (
    id: string,
    patch: Partial<Pick<MemoryItem, 'tier' | 'scope' | 'title' | 'content' | 'pinned'>>
  ) => Promise<MemoryItem | null>;
  deleteMemory: (id: string) => Promise<boolean>;
  runDreamEvolution: (
    mode: 'dream_consolidation' | 'hermes_evolution'
  ) => Promise<{
    cycle: EvolutionCycleRecord;
    createdMemories: MemoryItem[];
    createdProposals: EvolutionProposal[];
  } | null>;
  applyEvolutionProposal: (id: string) => Promise<boolean>;
  dismissEvolutionProposal: (id: string) => Promise<boolean>;
}

function buildAuthHeaders(token: string | null, json = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function workspaceReadHeaders(token: string | null, workspaceId: string | null): Record<string, string> {
  const headers = buildAuthHeaders(token, false);
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  return headers;
}

const WORKSPACE_COOKIE = 'ecom_workspace_id';

function readWorkspaceCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${WORKSPACE_COOKIE}=`));
  return match ? decodeURIComponent(match.slice(WORKSPACE_COOKIE.length + 1)) : null;
}

function writeWorkspaceCookie(workspaceId: string | null): void {
  if (typeof document === 'undefined') return;
  const value = workspaceId ? encodeURIComponent(workspaceId) : '';
  const secure =
    typeof window !== 'undefined' && window.location?.protocol === 'https:'
      ? '; Secure'
      : '';
  document.cookie = `${WORKSPACE_COOKIE}=${value}; Path=/; SameSite=Lax${secure}; Max-Age=${
    workspaceId ? 31536000 : 0
  }`;
}

async function responseError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.clone().json()) as {
      error?: unknown;
      detail?: unknown;
    };
    if (typeof data.error === 'string' && data.error.trim()) return data.error;
    if (typeof data.detail === 'string' && data.detail.trim()) return data.detail;
    if (Array.isArray(data.detail)) {
      const messages = data.detail
        .map((item) =>
          item && typeof item === 'object' && 'msg' in item
            ? String((item as { msg?: unknown }).msg || '')
            : ''
        )
        .filter(Boolean);
      if (messages.length > 0) return messages.join('；');
    }
  } catch {
    // Fall back to a stable human-readable message.
  }
  return fallback;
}

async function patchTask(
  taskId: string,
  patch: Parameters<WorkbenchStore['updateTask']>[1] & { expected_updated_at?: string },
  headers: Record<string, string> = {}
): Promise<RenderTask> {
  const res = await fetch(`/api/tasks/${taskId}`, {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(await responseError(res, '保存节点参数失败'));
  return (await res.json()) as RenderTask;
}

function showError(
  set: (partial: Partial<WorkbenchStore>) => void,
  error: unknown,
  fallback: string
) {
  set({
    notice: {
      type: 'error',
      text: error instanceof Error ? error.message : fallback,
    },
  });
}

function setValidationNotice(
  set: (partial: Partial<WorkbenchStore>) => void,
  result: WorkflowValidationResult
) {
  const issues = Array.isArray(result.issues) ? result.issues : [];
  const errors = issues.filter((issue) => issue.severity === 'error').length;
  const warnings = issues.filter(
    (issue) => issue.severity === 'warning'
  ).length;
  set({
    notice: {
      type: result.valid ? 'info' : 'error',
      text: result.valid
        ? `工作流校验通过${warnings > 0 ? `，有 ${warnings} 条提示` : ''}`
        : `工作流校验未通过：${errors} 个错误，${warnings} 个提示`,
    },
  });
}

export const useWorkbenchStore = create<WorkbenchStore>()(
  persist(
    (set, get) => ({
  brands: [],
  skus: [],
  tasks: [],
  templates: [],
  assets: [],
  queue: { activeJobs: 0, queuedJobs: 0, maxJobs: 2 },
  engineConfig: createDefaultEngineConfig(),
  agentConfig: createDefaultAgentConfig(),
  connectors: [],
  oauthConfigs: [],
  researchReports: [],
  localePresets: DEFAULT_COUNTRY_LOCALE_PRESETS,
  nodeModules: BUILTIN_NODE_MODULES,
  users: [],
  onlinePresence: [],
  comments: [],
  activityLog: [],
  adminClaimed: false,
  adminClaimAllowed: true,
  skills: [],
  memories: [],
  evolutionProposals: [],
  evolutionHistory: [],

  currentUser: null,
  authToken: null,
  authReady: false,
  authError: null,
  clientId: CLIENT_SESSION_ID,
  currentWorkspaceId: readWorkspaceCookie(),
  workspaces: [],
  statePagination: null,

  activeView: 'home',
  workspaceSubTab: 'batch',
  smartOpsTab: 'ops',
  videoDirectorTab: 'script',
  commerceReleaseTarget: null,
  assetHubTab: 'folders',
  pendingExtractUrls: [],
  pendingResearchContext: null,
  engineDrawerTab: 'members',
  selectedSkuId: null,
  selectedTaskId: null,
  isNewSkuModalOpen: false,
  editingSkuId: null,
  isEngineDrawerOpen: false,
  isCollabDrawerOpen: false,
  collabTargetNodeId: null,
  isAuthModalOpen: false,
  isListingModalOpen: false,
  listingModalSkuId: null,
  isCopilotOpen: false,
  copilotSeedPrompt: null,
  copilotContextNodeId: null,
  pendingStudioAction: null,
  pendingVideoAction: null,
  pendingAutonomousSweep: null,
  studioCanvasBg: '#F5F5F5',
  workflowPickReferenceActive: false,
  workflowPickReferenceTargetNodeId: null,

  loading: true,
  sseConnected: false,
  sseConnectionVersion: 0,
  mediaReviewVersions: {},
  listingReleaseVersion: 0,
  notice: null,

  setActiveView: (view) => {
    const normalized = normalizeView(view, get().workspaceSubTab);
    set((state) => ({
      activeView: normalized.view,
      workspaceSubTab: normalized.workspaceSubTab ?? state.workspaceSubTab,
      smartOpsTab: normalized.smartOpsTab ?? state.smartOpsTab,
      commerceReleaseTarget: null,
    }));
    void get().reportPresence(normalized.view, get().selectedSkuId);
  },
  setWorkspaceSubTab: (tab) => set({ workspaceSubTab: tab }),
  openWorkspaceTab: (tab, skuId) => {
    const nextSkuId =
      skuId ?? get().selectedSkuId ?? get().skus[0]?.id ?? null;
    set({
      activeView: tab,
      workspaceSubTab: tab,
      selectedSkuId: nextSkuId,
      commerceReleaseTarget: null,
    });
    void get().reportPresence(tab, nextSkuId);
  },
  setSmartOpsTab: (tab) => set({ smartOpsTab: tab }),
  setVideoDirectorTab: (tab) => set({ videoDirectorTab: tab }),
  openCommerceRelease: (kind, id) => {
    set({
      activeView: 'smart-ops',
      smartOpsTab: 'release',
      commerceReleaseTarget: { kind, id, workspaceId: get().currentWorkspaceId },
    });
    void get().reportPresence('smart-ops', get().selectedSkuId);
  },
  setAssetHubTab: (tab) => set({ assetHubTab: tab }),
  openExtractorWithUrls: (urls, context) =>
    set({
      activeView: 'research',
      assetHubTab: 'extractor',
      pendingExtractUrls: urls,
      pendingResearchContext: context || null,
    }),
  clearPendingExtractUrls: () => set({ pendingExtractUrls: [] }),
  setSelectedSkuId: (skuId) => {
    set({ selectedSkuId: skuId });
    void get().reportPresence(get().activeView, skuId);
  },
  openCanvasForSku: (skuId) => {
    set({
      selectedSkuId: skuId,
      activeView: 'workflow',
      workspaceSubTab: 'workflow',
      commerceReleaseTarget: null,
    });
    void get().reportPresence('workflow', skuId);
  },
  openStudioForTask: (taskId) => {
    const task = get().tasks.find((t) => t.id === taskId);
    const nextSkuId = task ? task.sku_id : get().selectedSkuId;
    set({
      selectedTaskId: taskId,
      selectedSkuId: nextSkuId,
      activeView: 'studio',
      workspaceSubTab: 'studio',
      commerceReleaseTarget: null,
    });
    void get().reportPresence('studio', nextSkuId);
  },
  openVideoDirector: (tab, skuId) => {
    const nextSkuId = skuId ?? get().selectedSkuId ?? get().skus[0]?.id ?? null;
    set((state) => ({
      selectedSkuId: nextSkuId,
      activeView: 'video',
      workspaceSubTab: 'video',
      videoDirectorTab: tab ?? state.videoDirectorTab,
      commerceReleaseTarget: null,
    }));
    void get().reportPresence('video', nextSkuId);
  },
  openVideoDirectorForSku: (skuId) => {
    get().openVideoDirector(undefined, skuId);
  },
  openProductFolder: (skuId) => {
    set({
      selectedSkuId: skuId,
      activeView: 'research',
      assetHubTab: 'folders',
    });
    void get().reportPresence('research', skuId);
  },
  setNewSkuModalOpen: (open) => set({ isNewSkuModalOpen: open }),
  setEditingSkuId: (skuId) => set({ editingSkuId: skuId }),
  setEngineDrawerOpen: (open, tab) =>
    set((state) => ({
      isEngineDrawerOpen: open,
      activeView: open ? 'settings' : state.activeView,
      engineDrawerTab: tab || state.engineDrawerTab,
    })),
  setEngineDrawerTab: (tab) => set({ engineDrawerTab: tab }),
  setCollabDrawerOpen: (open, nodeId) =>
    set({
      isCollabDrawerOpen: open,
      collabTargetNodeId: open ? nodeId ?? null : null,
    }),
  setAuthModalOpen: (open) => set({ isAuthModalOpen: open }),
  setListingModalOpen: (open) =>
    set((state) => ({
      isListingModalOpen: open,
      listingModalSkuId: open ? state.listingModalSkuId : null,
    })),
  openListingModal: (skuId) =>
    set((state) => ({
      isListingModalOpen: true,
      listingModalSkuId: skuId ?? state.selectedSkuId ?? null,
    })),
  setCopilotOpen: (open) =>
    set((state) => ({
      isCopilotOpen: open,
      copilotContextNodeId: open ? state.copilotContextNodeId : null,
    })),
  openCopilot: (options) =>
    set({
      isCopilotOpen: true,
      copilotSeedPrompt: options?.prompt ?? null,
      copilotContextNodeId: options?.nodeId ?? null,
    }),
  clearCopilotSeedPrompt: () => set({ copilotSeedPrompt: null }),
  dispatchStudioAction: (action) => set({ pendingStudioAction: action }),
  clearPendingStudioAction: () => set({ pendingStudioAction: null }),
  setPendingVideoAction: (action) => set({ pendingVideoAction: action }),
  setPendingAutonomousSweep: (sweep) => set({ pendingAutonomousSweep: sweep }),
  setStudioCanvasBg: (bg) => set({ studioCanvasBg: bg }),
  setWorkflowPickReference: (active, targetNodeId) =>
    set({
      workflowPickReferenceActive: active,
      workflowPickReferenceTargetNodeId: active ? targetNodeId ?? null : null,
    }),
  setCurrentWorkspace: async (workspaceId) => {
    if (!workspaceId || workspaceId === get().currentWorkspaceId) return;
    writeWorkspaceCookie(workspaceId);
    set({
      currentWorkspaceId: workspaceId,
      commerceReleaseTarget: null,
      brands: [],
      skus: [],
      tasks: [],
      templates: [],
      assets: [],
      statePagination: null,
      queue: { activeJobs: 0, queuedJobs: 0, maxJobs: 2 },
      selectedSkuId: null,
      selectedTaskId: null,
      mediaReviewVersions: {},
      listingReleaseVersion: 0,
      notice: { type: 'info', text: '正在切换工作区…' },
    });
    await get().fetchState();
    void get().reportPresence();
  },
  createWorkspace: async (name) => {
    try {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('请填写工作区名称');
      const res = await fetch('/api/workspaces', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) throw new Error(await responseError(res, '创建工作区失败'));
      const workspace = (await res.json()) as WorkspaceSummary;
      set((state) => ({
        workspaces: [...state.workspaces, workspace],
        notice: { type: 'info', text: `工作区「${workspace.name}」已创建` },
      }));
      await get().setCurrentWorkspace(workspace.id);
      return true;
    } catch (error) {
      showError(set, error, '创建工作区失败');
      return false;
    }
  },
  setNotice: (notice) => set({ notice }),

  fetchState: (options) => {
    const requestedWorkspaceId = get().currentWorkspaceId;
    return queueWorkspacePageRead(requestedWorkspaceId, async () => {
      const isCurrent = () => get().currentWorkspaceId === requestedWorkspaceId;
      if (!isCurrent()) return;
      const previous = get().statePagination;
      let through = previous?.cursor ?? null;
      const skuLimit = Math.max(
        STATE_PAGE_SIZE,
        options?.skuLimit ?? Math.min((previous?.offset ?? 0) + (previous?.count ?? previous?.limit ?? 0), previous?.total ?? 0)
      );
      const taskLimit = Math.max(
        STATE_TASK_LIMIT,
        Math.min(options?.taskLimit ?? skuLimit * 10, 5000)
      );
      const handleDenied = async (res: Response) => {
        if (res.status === 401) {
          const hadSession = Boolean(get().authToken || get().currentUser);
          writeWorkspaceCookie(null);
          set({
            loading: false,
            currentUser: null,
            authToken: null,
            currentWorkspaceId: null,
            workspaces: [],
            brands: [],
            skus: [],
            tasks: [],
            templates: [],
            assets: [],
            statePagination: null,
            queue: { activeJobs: 0, queuedJobs: 0, maxJobs: 2 },
            isAuthModalOpen: true,
            notice: {
              type: 'error',
              text: hadSession
                ? '登录会话已失效，请重新登录'
                : '请登录后继续',
            },
          });
          await get().fetchAuthMe();
          return true;
        }
        if (res.status === 403 && requestedWorkspaceId) {
          writeWorkspaceCookie(null);
          set({
            currentWorkspaceId: null, statePagination: null,
            brands: [], skus: [], tasks: [], templates: [], assets: [],
            queue: { activeJobs: 0, queuedJobs: 0, maxJobs: 2 },
          });
          await get().fetchState();
          return true;
        }
        return false;
      };
      try {
        let res = await fetch(statePageUrl({ offset: 0, limit: Math.min(skuLimit, STATE_MAX_PAGE_SIZE), taskLimit, through }), {
          headers: workspaceReadHeaders(get().authToken, requestedWorkspaceId),
        });
        if (!isCurrent() || await handleDenied(res)) return;
        if (!res.ok) throw new Error('无法拉取工作台数据');
        let data = (await res.json()) as WorkbenchStatePayload;
        if (!isCurrent()) return;
        if (data.pagination?.cursor === undefined) through = null;
        // The old boundary may have been deleted along with everything before it.
        if (through && data.skus.length === 0 && (data.pagination?.total ?? 0) > 0) {
          through = null;
          res = await fetch(statePageUrl({ offset: 0, limit: STATE_PAGE_SIZE, taskLimit }), {
            headers: workspaceReadHeaders(get().authToken, data.currentWorkspaceId),
          });
          if (!isCurrent() || await handleDenied(res)) return;
          if (!res.ok) throw new Error('无法重新加载工作台分页');
          data = (await res.json()) as WorkbenchStatePayload;
        }
        while (data.pagination?.has_more && (through !== null || data.skus.length < skuLimit)) {
          const page = data.pagination;
          const offset = page.offset + (page.count ?? page.limit ?? 0);
          const limit = through ? STATE_PAGE_SIZE : Math.min(STATE_PAGE_SIZE, skuLimit - data.skus.length);
          if (!isCurrent()) return;
          const response = await fetch(statePageUrl({
            offset, limit, taskLimit, before: page.cursor, through, minimal: true,
          }), { headers: workspaceReadHeaders(get().authToken, data.currentWorkspaceId) });
          if (!isCurrent() || await handleDenied(response)) return;
          if (!response.ok) throw new Error('无法恢复已加载的 SKU，原列表已保留');
          const next = (await response.json()) as WorkbenchStatePayload;
          if (next.currentWorkspaceId !== data.currentWorkspaceId || !next.pagination ||
              (next.pagination.has_more && next.skus.length === 0)) {
            throw new Error('分页已变化，无法恢复已加载的 SKU');
          }
          const { statePagination: pagination, ...merged } =
            mergePaginatedStateDelta({ ...data, statePagination: data.pagination ?? null }, next);
          data = { ...data, ...merged, pagination };
        }
        if (!isCurrent()) return;
        if (through && data.pagination) {
          data.pagination = { ...data.pagination, has_more: data.skus.length < data.pagination.total };
        }
        writeWorkspaceCookie(data.currentWorkspaceId || null);
        set((state) => ({
          brands: data.brands,
          skus: data.skus,
          tasks: data.tasks,
          templates: data.templates,
          assets: data.assets,
          queue: data.currentWorkspaceId === state.currentWorkspaceId
            ? mergeQueueSnapshot(state.queue, data.queue)
            : data.queue,
          engineConfig: data.engineConfig || state.engineConfig,
          agentConfig: data.agentConfig || state.agentConfig,
          connectors: Array.isArray(data.connectors) ? data.connectors : state.connectors,
          oauthConfigs: Array.isArray(data.oauthConfigs)
            ? data.oauthConfigs
            : state.oauthConfigs,
          researchReports: Array.isArray(data.researchReports)
            ? data.researchReports
            : state.researchReports,
          localePresets:
            Array.isArray(data.localePresets) && data.localePresets.length > 0
              ? data.localePresets
              : state.localePresets,
          nodeModules: mergeNodeModules(Array.isArray(data.nodeModules) ? data.nodeModules : []),
          users: Array.isArray(data.users) ? data.users : state.users,
          onlinePresence: Array.isArray(data.onlinePresence)
            ? data.onlinePresence
            : state.onlinePresence,
          comments: Array.isArray(data.comments) ? data.comments : state.comments,
          activityLog: Array.isArray(data.activityLog) ? data.activityLog : state.activityLog,
          adminClaimed: Boolean(data.adminClaimed),
          skills: Array.isArray(data.skills) ? data.skills : state.skills,
          memories: Array.isArray(data.memories) ? data.memories : state.memories,
          evolutionProposals: Array.isArray(data.evolutionProposals)
            ? data.evolutionProposals
            : state.evolutionProposals,
          evolutionHistory: Array.isArray(data.evolutionHistory)
            ? data.evolutionHistory
            : state.evolutionHistory,
          currentWorkspaceId:
            data.currentWorkspaceId || state.currentWorkspaceId || null,
          workspaces: Array.isArray(data.workspaces)
            ? data.workspaces
            : state.workspaces,
          statePagination: data.pagination ?? null,
          currentUser:
            state.currentUser && Array.isArray(data.users)
              ? data.users.find((u) => u.id === state.currentUser?.id) ?? null
              : null,
          selectedSkuId:
            state.selectedSkuId && data.skus.some((sku) => sku.id === state.selectedSkuId)
              ? state.selectedSkuId
              : data.skus[0]?.id || null,
          selectedTaskId:
            state.selectedTaskId && data.tasks.some((task) => task.id === state.selectedTaskId)
              ? state.selectedTaskId
              : data.tasks.find((task) => Boolean(task.output_url))?.id ||
                data.tasks[0]?.id ||
                null,
          loading: false,
          notice: null,
        }));
        void get().fetchAuthMe();
      } catch (err) {
        if (get().currentWorkspaceId !== requestedWorkspaceId) return;
        set({
          loading: false,
          notice: {
            type: 'error',
            text: err instanceof Error ? err.message : '加载工作台失败',
          },
        });
      }
    });
  },

  loadMoreSkus: () => {
    const workspaceId = get().currentWorkspaceId;
    return queueWorkspacePageRead(workspaceId, async () => {
      if (get().currentWorkspaceId !== workspaceId) return;
      const pagination = get().statePagination;
      if (!pagination?.has_more || !pagination.limit) return;
      try {
        const offset = pagination.offset + (pagination.count ?? pagination.limit);
        const res = await fetch(
          statePageUrl({ offset, limit: STATE_PAGE_SIZE, taskLimit: STATE_TASK_LIMIT, before: pagination.cursor, minimal: true }),
          { headers: workspaceReadHeaders(get().authToken, workspaceId) }
        );
        if (!res.ok) throw new Error(await responseError(res, '加载更多 SKU 失败'));
        const data = (await res.json()) as WorkbenchStatePayload;
        const state = get();
        if (state.currentWorkspaceId !== workspaceId || data.currentWorkspaceId !== workspaceId) return;
        set((state) => mergePaginatedStateDelta(state, data));
        if (data.queue.asOf && state.queue.asOf && data.queue.asOf < state.queue.asOf) {
          await get().refreshSkus(data.skus.map((sku) => sku.id));
        }
      } catch (error) {
        if (get().currentWorkspaceId === workspaceId) showError(set, error, '加载更多 SKU 失败');
      }
    });
  },

  refreshSkus: async (skuIds) => {
    const workspaceId = get().currentWorkspaceId;
    const ids = Array.from(
      new Set(skuIds.map((id) => id.trim()).filter(Boolean))
    ).slice(0, 100);
    if (ids.length === 0) return false;
    try {
      const res = await fetch(
        `/api/state?ids=${encodeURIComponent(ids.join(','))}&minimal=true&task_limit=${STATE_TASK_LIMIT}`,
        { headers: workspaceReadHeaders(get().authToken, workspaceId) }
      );
      if (!res.ok) throw new Error(await responseError(res, '刷新 SKU 失败'));
      const data = (await res.json()) as WorkbenchStatePayload;
      if (get().currentWorkspaceId !== workspaceId || data.currentWorkspaceId !== workspaceId) return false;
      set((state) => mergeRefreshedSkusDelta(state, ids, data));
      return true;
    } catch (error) {
      if (get().currentWorkspaceId === workspaceId) showError(set, error, '刷新 SKU 失败');
      return false;
    }
  },

  invalidateMediaReviews: (skuIds) => set((state) => {
    const versions = { ...state.mediaReviewVersions };
    for (const id of skuIds) versions[id] = (versions[id] ?? 0) + 1;
    return { mediaReviewVersions: versions };
  }),

  connectEvents: () => {
    const workspaceId = get().currentWorkspaceId;
    const cid = get().clientId;
    const uid = get().currentUser?.id || '';
    const view = normalizeView(get().activeView).view;
    const sku = get().selectedSkuId || '';
    const query = new URLSearchParams({ clientId: cid, userId: uid, view, skuId: sku });
    if (workspaceId) query.set('workspaceId', workspaceId);
    const es = new EventSource(`/api/events?${query}`);
    let closed = false;
    let connectedOnce = false;
    const isCurrent = () => !closed && get().currentWorkspaceId === workspaceId;
    let invalidationTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingFullRefresh = false;
    const pendingSkuIds = new Set<string>();
    const scheduleInvalidation = (skuIds: string[], refreshAll: boolean) => {
      for (const skuId of skuIds) pendingSkuIds.add(skuId);
      pendingFullRefresh ||= refreshAll;
      if (invalidationTimer !== null) return;
      invalidationTimer = setTimeout(() => {
        if (!isCurrent()) return;
        const ids = [...pendingSkuIds];
        const refreshAll = pendingFullRefresh;
        pendingSkuIds.clear();
        pendingFullRefresh = false;
        invalidationTimer = null;
        if (refreshAll) {
          void get().fetchState();
        } else {
          for (let start = 0; start < ids.length; start += 100) {
            void get().refreshSkus(ids.slice(start, start + 100));
          }
        }
      }, 120);
    };

    let queueTimer: ReturnType<typeof setTimeout> | null = null;
    let queueRequest: AbortController | null = null;
    let queueRefreshPending = false;
    const scheduleQueueRefresh = () => {
      queueRefreshPending = true;
      if (queueTimer !== null || queueRequest || !isCurrent()) return;
      queueTimer = setTimeout(() => void refreshQueue(), 120);
    };
    const refreshQueue = async () => {
      queueTimer = null;
      if (!isCurrent()) return;
      queueRefreshPending = false;
      const controller = new AbortController();
      queueRequest = controller;
      try {
        const response = await fetch('/api/state/queue', {
          headers: workspaceReadHeaders(get().authToken, workspaceId),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) return;
        const data = (await response.json()) as { workspaceId: string; queue: QueueStats };
        if (isCurrent() && data.workspaceId === workspaceId) {
          set((state) => ({ queue: mergeQueueSnapshot(state.queue, data.queue) }));
        }
      } catch {
        // The next task event or reconnect can refresh the counters.
      } finally {
        queueRequest = null;
        if (queueRefreshPending) scheduleQueueRefresh();
      }
    };

    const safeParse = <T,>(raw: string): T | null => {
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    };

    es.addEventListener('connected', (e) => {
      const data = safeParse<{ workspaceId?: string }>((e as MessageEvent).data);
      if (!isCurrent() || (data?.workspaceId && data.workspaceId !== workspaceId)) return;
      set((state) => ({ sseConnected: true, sseConnectionVersion: state.sseConnectionVersion + 1 }));
      scheduleQueueRefresh();
      if (connectedOnce) scheduleInvalidation([], true);
      connectedOnce = true;
      void get().reportPresence();
    });

    es.addEventListener('state_sync', (e) => {
      if (!isCurrent()) return;
      const data = safeParse<WorkbenchStatePayload>((e as MessageEvent).data);
      if (!data) return;
      set((state) => {
        if (
          state.currentWorkspaceId &&
          data.currentWorkspaceId &&
          state.currentWorkspaceId !== data.currentWorkspaceId
        ) {
          return state;
        }
        return {
        brands: data.brands,
        skus: data.skus,
        tasks: data.tasks,
        templates: data.templates,
        assets: data.assets,
        queue: mergeQueueSnapshot(state.queue, data.queue),
        engineConfig: data.engineConfig || state.engineConfig,
        agentConfig: data.agentConfig || state.agentConfig,
        connectors: Array.isArray(data.connectors) ? data.connectors : state.connectors,
        oauthConfigs: Array.isArray(data.oauthConfigs)
          ? data.oauthConfigs
          : state.oauthConfigs,
        researchReports: Array.isArray(data.researchReports)
          ? data.researchReports
          : state.researchReports,
        localePresets:
          Array.isArray(data.localePresets) && data.localePresets.length > 0
            ? data.localePresets
            : state.localePresets,
        nodeModules: mergeNodeModules(Array.isArray(data.nodeModules) ? data.nodeModules : []),
        users: Array.isArray(data.users) ? data.users : state.users,
        onlinePresence: Array.isArray(data.onlinePresence)
          ? data.onlinePresence
          : state.onlinePresence,
        comments: Array.isArray(data.comments) ? data.comments : state.comments,
        activityLog: Array.isArray(data.activityLog) ? data.activityLog : state.activityLog,
        adminClaimed: Boolean(data.adminClaimed),
        skills: Array.isArray(data.skills) ? data.skills : state.skills,
        memories: Array.isArray(data.memories) ? data.memories : state.memories,
        evolutionProposals: Array.isArray(data.evolutionProposals)
          ? data.evolutionProposals
          : state.evolutionProposals,
        evolutionHistory: Array.isArray(data.evolutionHistory)
          ? data.evolutionHistory
          : state.evolutionHistory,
        currentWorkspaceId:
          data.currentWorkspaceId || state.currentWorkspaceId || null,
        workspaces: Array.isArray(data.workspaces)
          ? data.workspaces
          : state.workspaces,
        statePagination: data.pagination ?? state.statePagination,
        };
      });
    });

    es.addEventListener('task_patch', (e) => {
      if (!isCurrent()) return;
      const data = safeParse<{
        workspaceId?: string;
        eventType?: string;
        task?: Partial<RenderTask> & { id?: string | null; sku_id?: string };
        skuStatus?: string | null;
      }>((e as MessageEvent).data);
      if (!data) return;
      const patch = data.task;
      if (!patch?.id || !patch.sku_id || (data.workspaceId && data.workspaceId !== workspaceId)) return;
      const state = get();
      const nextDelta = applyTaskPatchDelta(
        state,
        { ...patch, id: patch.id, sku_id: patch.sku_id },
        data.skuStatus
      );
      if (nextDelta) {
        set(nextDelta);
      } else if (state.skus.some((item) => item.id === patch.sku_id)) {
        scheduleInvalidation([patch.sku_id], false);
      }
      scheduleQueueRefresh();
    });

    es.addEventListener('state_invalidate', (e) => {
      if (!isCurrent()) return;
      const data = safeParse<{
        workspaceId?: string;
        skuIds?: string[];
        reason?: string;
      }>((e as MessageEvent).data);
      if (!data) return;
      if (
        get().currentWorkspaceId &&
        data.workspaceId &&
        get().currentWorkspaceId !== data.workspaceId
      ) {
        return;
      }
      if (data.reason === 'listing_release') {
        if (data.workspaceId && data.workspaceId === get().currentWorkspaceId) {
          set((state) => ({ listingReleaseVersion: state.listingReleaseVersion + 1 }));
        }
        return;
      }
      const skuIds = Array.isArray(data.skuIds)
        ? data.skuIds.filter((id): id is string => typeof id === 'string')
        : [];
      if (data.reason === 'media_review' && skuIds.length > 0) get().invalidateMediaReviews(skuIds);
      if (data.reason === 'worker_invalidate' && skuIds.length > 0) {
        const loadedIds = new Set(get().skus.map((item) => item.id));
        scheduleInvalidation(skuIds.filter((id) => loadedIds.has(id)), false);
        scheduleQueueRefresh();
      } else {
        scheduleInvalidation(skuIds, skuIds.length === 0);
      }
    });

    es.addEventListener('presence_updated', (e) => {
      const presence = safeParse<OnlinePresence[]>((e as MessageEvent).data);
      if (Array.isArray(presence)) {
        set({ onlinePresence: presence });
      }
    });

    es.addEventListener('comments_updated', (e) => {
      const comments = safeParse<CollabComment[]>((e as MessageEvent).data);
      if (Array.isArray(comments)) {
        set({ comments });
      }
    });

    es.addEventListener('task_updated', (e) => {
      const updated = safeParse<RenderTask>((e as MessageEvent).data);
      if (!updated?.id) return;
      set((state) => ({
        tasks: state.tasks.map((t) => (t.id === updated.id ? updated : t)),
      }));
    });

    es.addEventListener('sku_updated', (e) => {
      const updated = safeParse<SkuProject>((e as MessageEvent).data);
      if (!updated?.id) return;
      set((state) => ({
        skus: state.skus.map((s) => (s.id === updated.id ? updated : s)),
      }));
    });

    es.addEventListener('queue_stats', (e) => {
      if (!isCurrent()) return;
      const stats = safeParse<QueueStats>((e as MessageEvent).data);
      if (stats) {
        set((state) => ({ queue: mergeQueueSnapshot(state.queue, stats) }));
      }
    });

    es.addEventListener('error', (e) => {
      const msgEvent = e as MessageEvent;
      if (msgEvent.data) {
        try {
          const payload = JSON.parse(msgEvent.data) as { message?: string };
          if (payload.message) {
            set({ notice: { type: 'error', text: payload.message } });
          }
        } catch {
          // ignore non-JSON SSE connection error
        }
      }
    });

    es.onerror = () => {
      if (isCurrent()) set({ sseConnected: false });
    };

    return () => {
      closed = true;
      es.close();
      if (invalidationTimer) clearTimeout(invalidationTimer);
      if (queueTimer !== null) clearTimeout(queueTimer);
      queueRequest?.abort();
      set({ sseConnected: false });
    };
  },

  updateEngineConfig: async (patch) => {
    try {
      const res = await fetch('/api/engine/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存渲染引擎配置失败');
      set({
        engineConfig: data as ComfyEngineConfig,
        notice: { type: 'info', text: '已更新渲染引擎与默认模型配置' },
      });
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '更新引擎配置失败',
        },
      });
    }
  },

  testComfyServer: async (serverUrlOverride) => {
    try {
      const res = await fetch('/api/engine/comfy/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ server_url: serverUrlOverride }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        message: string;
        engineConfig?: ComfyEngineConfig;
      };
      if (data.engineConfig) {
        set({ engineConfig: data.engineConfig });
      }
      set({
        notice: {
          type: data.ok ? 'info' : 'error',
          text: data.message,
        },
      });
      return Boolean(data.ok);
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '测试 ComfyUI 连接失败',
        },
      });
      return false;
    }
  },

  updateComfyWorkflow: async (workflowKey, patch) => {
    try {
      const res = await fetch(`/api/engine/workflows/${workflowKey}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新 ComfyUI 工作流失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已保存工作流模板「${data.name || workflowKey}」`,
        },
      });
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '保存工作流失败',
        },
      });
    }
  },

  resetComfyWorkflow: async (workflowKey) => {
    try {
      const res = await fetch(`/api/engine/workflows/${workflowKey}/reset`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(await responseError(res, '恢复工作流模板失败'));
      await get().fetchState();
      set({
        notice: { type: 'info', text: `已恢复工作流 ${workflowKey} 默认节点模板` },
      });
    } catch (error) {
      showError(set, error, '恢复工作流模板失败');
    }
  },

  createSkusBatch: async (items, autoPlan = false) => {
    try {
      const res = await fetch('/api/skus/batch', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify({ items }),
      });
      if (!res.ok) throw new Error(await responseError(res, '新建 SKU 失败'));
      const data = await res.json();

      await get().fetchState();
      const createdItems = Array.isArray(data.created) ? data.created : [];
      const skuIds = createdItems
        .map((item: { sku?: { id?: string } }) => item.sku?.id)
        .filter((id: string | undefined): id is string => Boolean(id));
      const firstSkuId = skuIds[0];
      if (firstSkuId) {
        set({ selectedSkuId: firstSkuId });
      }
      set({
        isNewSkuModalOpen: false,
        notice: {
          type: 'info',
          text: `已创建 ${createdItems.length || items.length} 个 SKU 生产批次`,
        },
      });

      if (autoPlan && createdItems.length > 0) {
        for (const item of createdItems) {
          const mode = (item.sku.production_mode || 'image_and_video') as ProductionMode;
          await get().runVlmPlan(item.sku.id, true, mode);
        }
      }
      return { created: createdItems.length || items.length, skuIds };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '建档失败',
        },
      });
      return null;
    }
  },

  approveVideosForSku: async (skuId, sceneTaskIds) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/approve-videos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approved_scene_task_ids: sceneTaskIds,
          expected_video_plan_ids: expectedVideoPlanIds(get().tasks, skuId),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 409) void get().fetchState();
        throw new Error(data.error || data.detail || '视频任务放行失败');
      }
      const count = Array.isArray(data.enqueued_video_task_ids)
        ? data.enqueued_video_task_ids.length
        : 0;
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: count > 0 ? `已用所选场景图放行 ${count} 条视频任务` : '没有待放行的视频任务',
        },
      });
      return count;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '视频任务放行失败',
        },
      });
      return 0;
    }
  },

  bindSkuBrand: async (skuId, brandId) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/brand`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand_id: brandId }),
      });
      if (!res.ok) throw new Error(await responseError(res, '切换品牌套件失败'));
      const updated = (await res.json()) as SkuProject;
      set((state) => ({
        skus: state.skus.map((s) => (s.id === skuId ? updated : s)),
        notice: { type: 'info', text: `已更新 ${updated.sku_code} 品牌套件` },
      }));
      return true;
    } catch (error) {
      showError(set, error, '切换品牌套件失败');
      return false;
    }
  },

  updateSkuProduction: async (skuId, patch) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/production`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(await responseError(res, '切换生产策略失败'));
      await get().fetchState();
      const label =
        patch.production_mode === 'image_only'
          ? '仅生图'
          : patch.production_mode === 'video_only'
          ? '仅生视频'
          : patch.production_mode === 'image_and_video'
          ? '生图 + 生视频'
          : '模型参数';
      set({
        notice: { type: 'info', text: `已切换生产策略：${label}` },
      });
    } catch (error) {
      showError(set, error, '切换生产策略失败');
    }
  },

  updateSkuLocalization: async (skuId, targetLang, copyStyle) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/localization`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_lang: targetLang, copy_style: copyStyle }),
      });
      if (!res.ok) throw new Error(await responseError(res, '切换目标语种失败'));
      await get().fetchState();
      const lang = getLanguageConfig(targetLang);
      const style = getCopyStyleConfig(copyStyle);
      set({
        notice: {
          type: 'info',
          text: `已切换目标语种：${lang.nameZh}（${lang.direction.toUpperCase()}）· ${style.label}`,
        },
      });
    } catch (error) {
      showError(set, error, '切换目标语种失败');
    }
  },

  localizeSku: async (skuId, targetLang, copyStyle) => {
    const lang = getLanguageConfig(targetLang);
    const style = getCopyStyleConfig(copyStyle);
    try {
      set({
        notice: {
          type: 'info',
          text: `正在按「${lang.nameZh} · ${style.label}」翻译并校对全链路产品文案...`,
        },
      });
      const res = await fetch(`/api/skus/${skuId}/localize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_lang: targetLang, copy_style: copyStyle }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '全链路文案翻译失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已完成 ${lang.nameZh}（${lang.direction.toUpperCase()}）文案翻译与防错字排版锁定`,
        },
      });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '全链路文案翻译失败',
        },
      });
      return false;
    }
  },

  runVlmPlan: async (skuId, autoEnqueueImages = false, enqueueMode) => {
    try {
      set({
        notice: {
          type: 'info',
          text: '正在分析竞品并注入品牌套件…',
        },
      });
      const res = await fetch(`/api/skus/${skuId}/plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoEnqueueImages, enqueueMode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'VLM 策划失败');

      await get().fetchState();
      const dispatched =
        enqueueMode === 'video_only'
          ? '已完成视频分镜规划，等待首帧审批'
          : autoEnqueueImages || (enqueueMode && enqueueMode !== 'none')
          ? '已完成 10 格分镜规划并按生产模式派发队列'
          : '已完成竞品拉片与 10 格提示词规划';
      set({
        notice: {
          type: 'info',
          text: dispatched,
        },
      });
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : 'VLM 策划请求失败',
        },
      });
    }
  },

  enqueueTask: async (taskId) => {
    try {
      const res = await fetch(`/api/tasks/${taskId}/enqueue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetRetry: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '入队失败');
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '任务入队失败',
        },
      });
    }
  },

  cancelTask: async (taskId) => {
    try {
      const res = await fetch(`/api/tasks/${taskId}/cancel`, {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken, false),
      });
      if (!res.ok) throw new Error(await responseError(res, '取消任务失败'));
      const updated = (await res.json()) as RenderTask;
      set((state) => ({
        tasks: state.tasks.map((task) =>
          task.id === taskId ? updated : task
        ),
        notice: {
          type: 'info',
          text: `已取消「${updated.title}」，队列中的旧任务会被安全忽略`,
        },
      }));
      await get().fetchState();
      return true;
    } catch (error) {
      showError(set, error, '取消任务失败');
      return false;
    }
  },

  retryAllFailed: async (skuId) => {
    try {
      const res = await fetch('/api/tasks/retry-failed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku_id: skuId }),
      });
      if (!res.ok) throw new Error(await responseError(res, '重跑失败任务失败'));
      const data = await res.json();
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text:
            data.retried > 0
              ? `已重新入队 ${data.retried} 个失败格`
              : '当前没有失败格需要重跑',
        },
      });
    } catch (error) {
      showError(set, error, '重跑失败任务失败');
    }
  },

  triggerVideos: async (skuId) => {
    try {
      const res = await fetch('/api/tasks/trigger-videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku_id: skuId,
          expected_video_plan_ids: skuId ? expectedVideoPlanIds(get().tasks, skuId) : undefined,
        }),
      });
      if (!res.ok) throw new Error(await responseError(res, '触发视频任务失败'));
      const data = await res.json();
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text:
            data.triggered > 0
              ? `已解锁并触发 ${data.triggered} 个视频任务`
              : '没有待审批的视频节点',
        },
      });
    } catch (error) {
      showError(set, error, '触发视频任务失败');
    }
  },

  saveCanvasJson: async (skuId, canvasJson) => {
    const previous = canvasSaveQueues.get(skuId) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      const revision =
        get().skus.find((sku) => sku.id === skuId)?.canvas_revision ?? 0;
      const res = await fetch(`/api/skus/${skuId}/canvas`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Canvas-Revision': String(revision),
        },
        body: JSON.stringify(canvasJson),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const text = data.error || '保存画布失败';
        set({ notice: { type: 'error', text } });
        if (res.status === 409) {
          void get().fetchState();
        }
        throw new Error(text);
      }
      const data = (await res.json()) as {
        ok: boolean;
        canvas_revision: number;
      };
      set((state) => ({
        skus: state.skus.map((s) =>
          s.id === skuId
            ? {
                ...s,
                canvas_json: canvasJson,
                canvas_revision: data.canvas_revision,
              }
            : s
        ),
      }));
    });
    canvasSaveQueues.set(skuId, task);
    try {
      await task;
    } finally {
      if (canvasSaveQueues.get(skuId) === task) {
        canvasSaveQueues.delete(skuId);
      }
    }
  },

  saveRefinedArtifact: async (skuId, dataUrl, fileName, metadata = {}, expectedUpdatedAt) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/artifacts/refined`, {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify({
          dataUrl,
          fileName,
          label: fileName,
          metadata,
          expected_updated_at: expectedUpdatedAt,
        }),
      });
      if (!res.ok) {
        throw new Error(await responseError(res, '保存精修 PNG 失败'));
      }
      const artifact = (await res.json()) as SkuArtifact;
      set({
        notice: {
          type: 'info',
          text: `精修 PNG 已归档：${fileName}。另一位成员通过审校后可正式交付。`,
        },
      });
      return artifact;
    } catch (error) {
      showError(set, error, '保存精修 PNG 失败');
      return null;
    }
  },

  validateWorkflow: async (skuId) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/workflow/validate`, {
        method: 'POST',
      });
      const data = (await res.json()) as WorkflowValidationResult;
      if (!res.ok) {
        throw new Error(
          (data as unknown as { error?: string }).error || '工作流校验失败'
        );
      }
      setValidationNotice(set, data);
      return data;
    } catch (error) {
      showError(set, error, '工作流校验失败');
      return null;
    }
  },

  publishWorkflow: async (skuId) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/workflow/publish`, {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken, false),
      });
      let data: Partial<WorkflowValidationResult> | null = null;
      try {
        data = (await res.clone().json()) as Partial<WorkflowValidationResult>;
      } catch {
        data = null;
      }
      if (!res.ok) {
        if (data && Array.isArray(data.issues)) {
          setValidationNotice(set, data as WorkflowValidationResult);
          return data as WorkflowValidationResult;
        }
        throw new Error(await responseError(res, '发布工作流失败'));
      }
      if (!data || !data.valid) {
        setValidationNotice(set, (data || { valid: false, issues: [] }) as WorkflowValidationResult);
        return (data || null) as WorkflowValidationResult | null;
      }
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `工作流 v${data.workflow_version} 已发布`,
        },
      });
      return data as WorkflowValidationResult;
    } catch (error) {
      showError(set, error, '发布工作流失败');
      return null;
    }
  },

  discardWorkflowDraft: async (skuId) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/workflow/discard`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(await responseError(res, '放弃草稿失败'));
      await get().fetchState();
      set({ notice: { type: 'info', text: '已恢复最近发布的画布和生成参数' } });
      return true;
    } catch (error) {
      showError(set, error, '放弃草稿失败');
      return false;
    }
  },

  startWorkflowRun: async (skuId, options) => {
    try {
      const idempotencyKey =
        options?.idempotencyKey ||
        `ui-${skuId}-${Date.now().toString(36)}-${Math.random()
          .toString(36)
          .slice(2, 10)}`;
      const res = await fetch(`/api/skus/${skuId}/workflow/runs`, {
        method: 'POST',
        headers: {
          ...buildAuthHeaders(get().authToken),
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          timeout_seconds: options?.timeoutSeconds ?? 300,
          background: true,
          source: options?.source,
          ...(options?.resumeFromRunId
            ? { resume_from_run_id: options.resumeFromRunId }
            : {}),
        }),
      });
      if (!res.ok) throw new Error(await responseError(res, '创建运行记录失败'));
      return (await res.json()) as WorkflowRun;
    } catch (error) {
      showError(set, error, '创建运行记录失败');
      return null;
    }
  },

  getWorkflowRun: async (runId) => {
    try {
      const res = await fetch(`/api/workflow/runs/${runId}`, {
        headers: buildAuthHeaders(get().authToken, false),
      });
      if (!res.ok) throw new Error(await responseError(res, '刷新运行状态失败'));
      return (await res.json()) as WorkflowRun;
    } catch (error) {
      showError(set, error, '刷新运行状态失败');
      return null;
    }
  },

  cancelWorkflowRun: async (runId) => {
    try {
      const res = await fetch(`/api/workflow/runs/${runId}/cancel`, {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken, false),
      });
      if (!res.ok) throw new Error(await responseError(res, '取消工作流失败'));
      return (await res.json()) as WorkflowRun;
    } catch (error) {
      showError(set, error, '取消工作流失败');
      return null;
    }
  },

  listWorkflowRuns: async (skuId, limit = 20) => {
    try {
      const res = await fetch(
        `/api/skus/${skuId}/workflow/runs?limit=${Math.max(1, Math.min(limit, 100))}`,
        {
          headers: buildAuthHeaders(get().authToken, false),
        }
      );
      if (res.status === 401) {
        set({
          authToken: null,
          currentUser: null,
          isAuthModalOpen: true,
        });
      }
      if (!res.ok) throw new Error(await responseError(res, '加载运行历史失败'));
      return (await res.json()) as WorkflowRun[];
    } catch (error) {
      showError(set, error, '加载运行历史失败');
      return null;
    }
  },

  updateWorkflowRun: async (runId, patch) => {
    try {
      const res = await fetch(`/api/workflow/runs/${runId}`, {
        method: 'PATCH',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(await responseError(res, '保存运行记录失败'));
      return (await res.json()) as WorkflowRun;
    } catch (error) {
      showError(set, error, '保存运行记录失败');
      return null;
    }
  },

  recordAiPatch: async (skuId, payload) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/ai-patches`, {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(await responseError(res, '记录 AI 补丁失败'));
      return (await res.json()) as AIPatchEvent;
    } catch (error) {
      showError(set, error, '记录 AI 补丁失败');
      return null;
    }
  },

  listAiPatches: async (skuId, nodeId) => {
    try {
      const query = nodeId
        ? `?node_id=${encodeURIComponent(nodeId)}&limit=50`
        : '?limit=50';
      const res = await fetch(`/api/skus/${skuId}/ai-patches${query}`, {
        headers: buildAuthHeaders(get().authToken, false),
      });
      if (!res.ok) throw new Error(await responseError(res, '加载 AI 补丁历史失败'));
      return (await res.json()) as AIPatchEvent[];
    } catch (error) {
      showError(set, error, '加载 AI 补丁历史失败');
      return null;
    }
  },

  updateTask: async (taskId, patch) => {
    try {
      const updated = await patchTask(taskId, patch);
      set((state) => ({
        tasks: state.tasks.map((t) => (t.id === taskId ? updated : t)),
        notice: { type: 'info', text: `已保存节点「${updated.title}」参数` },
      }));
      return true;
    } catch (error) {
      showError(set, error, '保存节点参数失败');
      return false;
    }
  },

  updateTaskChecked: async (taskId, patch, expectedUpdatedAt, workspaceId) => {
    const headers = workspaceReadHeaders(get().authToken, workspaceId);
    const updated = await patchTask(taskId, { ...patch, expected_updated_at: expectedUpdatedAt }, headers);
    if (get().currentWorkspaceId === workspaceId) {
      set((state) => ({
        tasks: state.tasks.map((task) => task.id === taskId && task.updated_at <= updated.updated_at ? updated : task),
      }));
    }
    return updated;
  },

  inpaintTask: async (taskId, baseImageUrl, maskDataUrl, instruction) => {
    try {
      const res = await fetch(`/api/tasks/${taskId}/inpaint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseImageUrl, maskDataUrl, instruction }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '局部重绘失败');
      await get().fetchState();
      set({
        notice: { type: 'info', text: '局部重绘已入队，底图会在渲染完成后更新' },
      });
      return data.output_url as string;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '局部重绘失败',
        },
      });
      return null;
    }
  },

  outpaintTask: async (taskId, baseImageUrl, aspectRatio) => {
    try {
      const res = await fetch(`/api/tasks/${taskId}/outpaint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseImageUrl, aspectRatio }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '扩图任务提交失败');
      set({
        notice: {
          type: 'info',
          text: `扩图任务已入队，目标比例 ${aspectRatio}，完成后画板会自动更新`,
        },
      });
      return true;
    } catch (error) {
      showError(set, error, '扩图任务提交失败');
      return false;
    }
  },

  ocrTask: async (taskId, baseImageUrl, language = 'auto') => {
    try {
      const res = await fetch(`/api/tasks/${taskId}/ocr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseImageUrl, language }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '文字识别失败');
      return data as OcrTextResult;
    } catch (error) {
      showError(set, error, '文字识别失败');
      return null;
    }
  },

  translateCopy: async (
    title,
    sub,
    targetLang,
    copyStyle = 'luxury_minimal',
    productContext
  ) => {
    try {
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          sub,
          lang: targetLang,
          targetLang,
          copyStyle,
          productContext,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '多语言翻译失败');
      return data as {
        title: string;
        sub: string;
        lang: SupportedLanguageCode;
        style: CopyStyleKey;
        direction: 'ltr' | 'rtl';
        back_translation_zh: string;
        layout_check: string;
        layers?: TranslatedLayerItem[];
        translated?: boolean;
        engine?: string;
      };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '翻译请求失败',
        },
      });
      return null;
    }
  },

  translateLayers: async (
    layers,
    targetLang,
    copyStyle = 'luxury_minimal',
    productContext
  ) => {
    try {
      const titleInput = layers[0]?.text ?? '';
      const subInput = layers[1]?.text ?? '';
      const res = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: titleInput,
          sub: subInput,
          layers,
          lang: targetLang,
          targetLang,
          copyStyle,
          productContext,
        }),
      });
      const data = (await res.json()) as Partial<TranslateLayersResult> & {
        error?: string;
        detail?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || data.detail || '多图层翻译失败');
      }

      const fallbackLayers: TranslatedLayerItem[] = layers.map((layer, idx) => {
        const nextText =
          idx === 0
            ? (data.title ?? layer.text)
            : idx === 1
              ? (data.sub ?? layer.text)
              : layer.text;
        return {
          id: layer.id,
          original: layer.text,
          text: nextText,
          translated: nextText.trim() !== layer.text.trim(),
        };
      });

      const resolvedLayers =
        Array.isArray(data.layers) && data.layers.length > 0
          ? data.layers
          : fallbackLayers;
      const anyTranslated =
        typeof data.translated === 'boolean'
          ? data.translated
          : resolvedLayers.some((item) => item.translated);

      return {
        title: data.title ?? resolvedLayers[0]?.text ?? titleInput,
        sub: data.sub ?? resolvedLayers[1]?.text ?? subInput,
        lang: (data.lang ?? targetLang) as SupportedLanguageCode,
        style: (data.style ?? copyStyle) as CopyStyleKey,
        direction: data.direction ?? (targetLang === 'ar' ? 'rtl' : 'ltr'),
        back_translation_zh: data.back_translation_zh ?? '',
        layout_check: data.layout_check ?? '',
        layers: resolvedLayers,
        translated: anyTranslated,
        engine: data.engine ?? 'offline_lexicon',
      };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '多图层翻译失败',
        },
      });
      return null;
    }
  },

  createBrand: async (input) => {
    try {
      const res = await fetch('/api/brands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建品牌套件失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已创建品牌套件「${data.name}」` } });
      return data as BrandPreset;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '创建品牌失败',
        },
      });
      return null;
    }
  },

  updateBrand: async (id, patch) => {
    try {
      const res = await fetch(`/api/brands/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存品牌套件失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已保存品牌套件「${data.name}」` } });
      return data as BrandPreset;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '保存品牌失败',
        },
      });
      return null;
    }
  },

  deleteBrand: async (id) => {
    try {
      const res = await fetch(`/api/brands/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除品牌失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已删除品牌套件' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '删除品牌失败',
        },
      });
      return false;
    }
  },

  generateAiBrand: async (brief, category) => {
    try {
      set({
        notice: { type: 'info', text: '正在生成品牌套件规范…' },
      });
      const res = await fetch('/api/brands/ai-generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brief, category }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI 生成品牌套件失败');
      await get().fetchState();
      set({
        notice: { type: 'info', text: `已生成品牌套件「${data.name}」` },
      });
      return data as BrandPreset;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : 'AI 生成品牌套件失败',
        },
      });
      return null;
    }
  },

  createTemplate: async (input) => {
    try {
      const res = await fetch('/api/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建排版模板失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已保存新排版模板「${data.name}」` } });
      return data as LayoutTemplate;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '创建排版模板失败',
        },
      });
      return null;
    }
  },

  updateTemplate: async (id, patch) => {
    try {
      const res = await fetch(`/api/templates/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存模板修改失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已更新模板「${data.name}」布局与样式` } });
      return data as LayoutTemplate;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '更新模板失败',
        },
      });
      return null;
    }
  },

  deleteTemplate: async (id) => {
    try {
      const res = await fetch(`/api/templates/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除模板失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已删除排版模板' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '删除模板失败',
        },
      });
      return false;
    }
  },

  updateLocalePreset: async (code, patch) => {
    try {
      const res = await fetch(`/api/locales/${code}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存国家排版预设失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已保存「${data.nameZh}」国家排版布局与风格规范`,
        },
      });
      return data as CountryLocalePreset;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '保存国家排版预设失败',
        },
      });
      return null;
    }
  },

  resetLocalePreset: async (code) => {
    try {
      const res = await fetch(`/api/locales/${code}/reset`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '恢复默认失败');
      await get().fetchState();
      set({
        notice: { type: 'info', text: `已恢复「${data.nameZh}」出厂国家排版预设` },
      });
      return data as CountryLocalePreset;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '恢复默认国家预设失败',
        },
      });
      return null;
    }
  },

  updateSkuProfile: async (skuId, patch) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存产品目录资料失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已更新产品文件夹「${data.sku_code}」型号、规格与资料档案`,
        },
      });
      return data as SkuProject;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '保存产品档案失败',
        },
      });
      return null;
    }
  },

  deleteSku: async (skuId) => {
    try {
      const res = await fetch(`/api/skus/${skuId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.detail || '删除 SKU 批次失败');
      set((state) => ({
        selectedSkuId: state.selectedSkuId === skuId ? null : state.selectedSkuId,
        editingSkuId: state.editingSkuId === skuId ? null : state.editingSkuId,
      }));
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已删除 SKU 批次「${data.sku_code || skuId}」及其关联渲染任务`,
        },
      });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '删除 SKU 批次失败',
        },
      });
      return false;
    }
  },

  batchDeleteSkus: async (skuIds) => {
    if (skuIds.length === 0) return false;
    try {
      const res = await fetch('/api/skus/batch-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku_ids: skuIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.detail || '批量删除 SKU 失败');
      const deletedSet = new Set<string>(data.deleted_ids || skuIds);
      set((state) => ({
        selectedSkuId:
          state.selectedSkuId && deletedSet.has(state.selectedSkuId)
            ? null
            : state.selectedSkuId,
        editingSkuId:
          state.editingSkuId && deletedSet.has(state.editingSkuId)
            ? null
            : state.editingSkuId,
      }));
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已批量删除 ${data.count ?? skuIds.length} 个 SKU 批次`,
        },
      });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '批量删除 SKU 失败',
        },
      });
      return false;
    }
  },

  uploadSkuFolderMedia: async (skuId, folderType, dataUrlOrUrl, label) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/folder-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderType,
          dataUrl: dataUrlOrUrl.startsWith('data:') ? dataUrlOrUrl : undefined,
          url: dataUrlOrUrl.startsWith('data:') ? undefined : dataUrlOrUrl,
          label,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '上传至产品文件夹失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已归档至该产品专属文件夹' } });
      return String(data.url || '');
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '上传产品目录素材失败',
        },
      });
      return null;
    }
  },

  removeSkuFolderMedia: async (skuId, folderType, url) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/folder-media`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderType, url }),
      });
      if (!res.ok) throw new Error('移除素材失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已从产品文件夹移除该素材' } });
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '移除素材失败',
        },
      });
    }
  },

  uploadMediaFile: async (dataUrl, prefix = 'logo') => {
    try {
      const res = await fetch('/api/uploads/media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl, prefix }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '上传文件失败');
      return String(data.url || '');
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '上传文件失败',
        },
      });
      return null;
    }
  },

  updateAgentConfig: async (patch) => {
    try {
      const res = await fetch('/api/agent/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存 Agent 配置失败');
      set({
        agentConfig: data as AgentConfig,
        notice: { type: 'info', text: '已保存 Agent 角色与大模型配置' },
      });
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '保存 Agent 配置失败',
        },
      });
    }
  },

  sendCanvasAgentChat: async (skuId, message, history) => {
    try {
      const res = await fetch('/api/agent/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuId, message, history }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '画布 Agent 调用失败');
      return data as { reply: string; actions: AgentCanvasAction[] };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '画布 Agent 响应失败',
        },
      });
      return null;
    }
  },

  applyCanvasAgentActions: async (skuId, actions) => {
    try {
      for (const action of actions) {
        if (action.type === 'update_task_prompt' && action.task_ids?.length) {
          for (const taskId of action.task_ids) {
            await get().updateTask(taskId, {
              ...(action.positive_prompt ? { positive_prompt: action.positive_prompt } : {}),
              ...(action.camera_movement !== undefined
                ? { camera_movement: action.camera_movement }
                : {}),
              ...(action.safe_area ? { safe_area: action.safe_area } : {}),
              ...(action.overlay_copy_title
                ? { overlay_copy_title: action.overlay_copy_title }
                : {}),
              ...(action.overlay_copy_sub
                ? { overlay_copy_sub: action.overlay_copy_sub }
                : {}),
            });
          }
        } else if (action.type === 'switch_task_type' && action.task_ids?.length && action.task_type) {
          for (const taskId of action.task_ids) {
            await get().updateTask(taskId, {
              task_type: action.task_type,
              ...(action.camera_movement !== undefined
                ? { camera_movement: action.camera_movement }
                : {}),
            });
          }
        } else if (action.type === 'enqueue_tasks' && action.task_ids?.length) {
          for (const taskId of action.task_ids) {
            await get().enqueueTask(taskId);
          }
        } else if (action.type === 'trigger_videos') {
          await get().triggerVideos(skuId);
        } else if (action.type === 'localize_sku' && action.target_lang) {
          await get().localizeSku(
            skuId,
            action.target_lang,
            action.copy_style || 'luxury_minimal'
          );
        } else if (action.type === 'build_workflow' && action.workflow_prompt) {
          await get().generateWorkflowByPrompt(
            skuId,
            action.workflow_prompt,
            action.workflow_mode || 'append',
            false
          );
        }
      }
      set({
        notice: { type: 'info', text: `已将 ${actions.length} 项 Agent 指令应用到当前画布` },
      });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '应用 Agent 画布指令失败',
        },
      });
      return false;
    }
  },

  createTaskNode: async (skuId, input) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '新建画布节点失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已新增画布节点「${data.task?.title || '生成节点'}」`,
        },
      });
      return { task: data.task as RenderTask, nodeId: String(data.node?.id || data.task?.node_id) };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '新建画布节点失败',
        },
      });
      return null;
    }
  },

  deleteTaskNode: async (skuId, taskId) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/tasks/${taskId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除节点失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已删除该生成节点与连线' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '删除节点失败',
        },
      });
      return false;
    }
  },

  applyWorkflowBlueprint: async (skuId, blueprintId, mode = 'replace', autoEnqueue = false) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/workflow/blueprint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blueprintId, mode, autoEnqueue }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '应用工作流模板失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已${mode === 'append' ? '追加' : '构建'}「${data.workflow_name}」（新增 ${data.createdCount} 个生成节点）`,
        },
      });
      return {
        workflow_name: String(data.workflow_name || ''),
        summary: String(data.summary || ''),
        createdCount: Number(data.createdCount || 0),
      };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '应用工作流模板失败',
        },
      });
      return null;
    }
  },

  generateWorkflowByPrompt: async (skuId, prompt, mode = 'replace', autoEnqueue = false) => {
    try {
      set({
        notice: {
          type: 'info',
          text: '正在根据自然语言描述编排模块化工作流与节点连线...',
        },
      });
      const res = await fetch(`/api/skus/${skuId}/workflow/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, mode, autoEnqueue }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '自然语言创建工作流失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已生成「${data.workflow_name}」：共编排 ${data.nodesCount} 个节点、${data.edgesCount} 条连线`,
        },
      });
      return {
        workflow_name: String(data.workflow_name || ''),
        summary: String(data.summary || ''),
        createdCount: Number(data.createdCount || 0),
      };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '自然语言创建工作流失败',
        },
      });
      return null;
    }
  },

  sendWorkflowArchitectChat: async (skuId, messages, mode = 'replace') => {
    try {
      const res = await fetch(`/api/skus/${skuId}/workflow/architect-chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages, mode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '苏格拉底式工作流对话失败');
      return data as WorkflowArchitectTurnResponse;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '工作流架构师对话失败',
        },
      });
      return null;
    }
  },

  commitWorkflowSpec: async (skuId, spec, mode = 'replace', autoEnqueue = false) => {
    try {
      const res = await fetch(`/api/skus/${skuId}/workflow/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec, mode, autoEnqueue }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '提交创建工作流失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已按确认方案创建「${data.workflow_name}」：共编排 ${data.nodesCount} 个节点、${data.edgesCount} 条连线`,
        },
      });
      return {
        workflow_name: String(data.workflow_name || ''),
        summary: String(data.summary || ''),
        createdCount: Number(data.createdCount || 0),
        nodesCount: Number(data.nodesCount || 0),
        edgesCount: Number(data.edgesCount || 0),
      };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '提交创建工作流失败',
        },
      });
      return null;
    }
  },

  runCanvasCheckup: async (skuId) => {
    try {
      const res = await fetch('/api/agent/checkup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '画布体检失败');
      return data as {
        score: number;
        summary: string;
        issues: CanvasCheckupIssue[];
      };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '画布体检失败',
        },
      });
      return null;
    }
  },

  createConnector: async (input) => {
    try {
      const res = await fetch('/api/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '新建连接器失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已添加连接器「${data.name}」` } });
      return data as ConnectorItem;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '新建连接器失败',
        },
      });
      return null;
    }
  },

  updateConnector: async (id, patch) => {
    try {
      const res = await fetch(`/api/connectors/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新连接器失败');
      await get().fetchState();
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '更新连接器失败',
        },
      });
    }
  },

  deleteConnector: async (id) => {
    try {
      const res = await fetch(`/api/connectors/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await responseError(res, '移除连接器失败'));
      await get().fetchState();
      set({ notice: { type: 'info', text: '已移除连接器' } });
    } catch (error) {
      showError(set, error, '移除连接器失败');
    }
  },

  testConnector: async (id) => {
    try {
      const res = await fetch(`/api/connectors/${id}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { ok: boolean; message: string };
      await get().fetchState();
      set({
        notice: {
          type: data.ok ? 'info' : 'error',
          text: data.message,
        },
      });
      return data;
    } catch (err) {
      const message = err instanceof Error ? err.message : '测试连接失败';
      set({ notice: { type: 'error', text: message } });
      return { ok: false, message };
    }
  },

  updateOAuthConfig: async (provider, patch) => {
    try {
      const res = await fetch(`/api/oauth/${provider}/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存 OAuth 凭据配置失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已保存 ${data.config?.display_name || provider} 客户端配置与同步策略`,
        },
      });
      return data.config as OAuthProviderConfig;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '保存 OAuth 配置失败',
        },
      });
      return null;
    }
  },

  disconnectOAuth: async (provider) => {
    try {
      const res = await fetch(`/api/oauth/${provider}/disconnect`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('断开 OAuth 授权失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已断开 ${provider.toUpperCase()} 授权会话并清除服务端内存令牌`,
        },
      });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '断开 OAuth 授权失败',
        },
      });
      return false;
    }
  },

  syncOAuthAssets: async (provider, skuId) => {
    try {
      const res = await fetch(`/api/oauth/${provider}/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuId }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
        syncedUrl?: string;
      };
      await get().fetchState();
      const ok = Boolean(res.ok && data.ok);
      const message = data.message || data.error || (ok ? '资产同步完成' : '资产同步失败');
      set({
        notice: {
          type: ok ? 'info' : 'error',
          text: message,
        },
      });
      return { ok, message, syncedUrl: data.syncedUrl };
    } catch (err) {
      const message = err instanceof Error ? err.message : '资产同步请求失败';
      set({ notice: { type: 'error', text: message } });
      return { ok: false, message };
    }
  },

  runKeywordResearch: async (keyword, market, platform) => {
    try {
      set({
        notice: {
          type: 'info',
          text: `正在实时检索「${keyword}」竞品与货源并提炼视觉建议...`,
        },
      });
      const res = await fetch('/api/research/keyword', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keyword, market, platform }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '关键词调研失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `已完成「${keyword}」竞品与货源调研，共提取 ${data.links?.length ?? 0} 条真实参考链接`,
        },
      });
      return data as ResearchReport;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '关键词调研失败',
        },
      });
      return null;
    }
  },

  deleteResearchReport: async (id) => {
    try {
      const res = await fetch(`/api/research/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await responseError(res, '删除调研报告失败'));
      await get().fetchState();
      set({ notice: { type: 'info', text: '已删除调研报告' } });
    } catch (error) {
      showError(set, error, '删除调研报告失败');
    }
  },

  extractMediaFromUrls: async (urls) => {
    try {
      const res = await fetch('/api/extract/media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '提取链接媒体失败');
      const pages = (data.pages || []) as ExtractedPageResult[];
      const total = pages.reduce((acc, p) => acc + p.items.length, 0);
      set({
        notice: {
          type: total > 0 ? 'info' : 'error',
          text:
            total > 0
              ? `已从 ${pages.length} 个链接中提取 ${total} 个图片/视频素材`
              : pages[0]?.error || '未从指定链接解析到可公开读取的媒体文件',
        },
      });
      return pages;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '批量提取链接媒体失败',
        },
      });
      return [];
    }
  },

  importExtractedMedia: async (payload) => {
    try {
      const res = await fetch('/api/extract/import-assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '导入素材失败');
      await get().fetchState();
      if (data.sku?.id) {
        set({ selectedSkuId: data.sku.id });
      }
      set({
        notice: {
          type: 'info',
          text:
            payload.mode === 'create_sku' && data.sku
              ? `已下载 ${data.importedCount} 个素材并新建 SKU 批次「${data.sku.sku_code}」`
              : payload.mode === 'attach_source'
              ? `已导入 ${data.importedCount} 个素材并设为 SKU 货源图`
              : payload.mode === 'attach_competitor'
              ? `已导入 ${data.importedCount} 个素材并设为 SKU 竞品参考图`
              : payload.mode === 'auto_roles'
              ? `已导入 ${data.importedCount} 个素材：货源 ${
                  data.roleCounts?.source ?? 0
                }，竞品 ${data.roleCounts?.competitor ?? 0}，待确认 ${
                  data.unresolvedCount ?? 0
                }`
              : `已下载并入库 ${data.importedCount} 个素材至资产库`,
        },
      });
      return {
        importedCount: Number(data.importedCount || 0),
        skuId: data.sku?.id,
        unresolvedCount: Number(data.unresolvedCount || 0),
        roleCounts: data.roleCounts,
      };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '导入提取素材失败',
        },
      });
      return null;
    }
  },

  sendNodeChat: async (payload) => {
    try {
      const res = await fetch('/api/nodes/chat', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '节点对话失败');
      return data;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '节点对话失败',
        },
      });
      return null;
    }
  },

  executeNode: async (payload, options) => {
    try {
      const path = options?.runId
        ? `/api/workflow/runs/${encodeURIComponent(options.runId)}/nodes/${encodeURIComponent(payload.nodeId)}/execute`
        : '/api/nodes/execute';
      const res = await fetch(path, {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(payload),
        signal: options?.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '节点执行失败');
      return data;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return null;
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '节点执行失败',
        },
      });
      return null;
    }
  },

  createNodeModule: async (input) => {
    try {
      const res = await fetch('/api/node-modules', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建节点模块失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已创建节点模块「${data.name}」` } });
      return data as NodeModuleDefinition;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '创建节点模块失败',
        },
      });
      return null;
    }
  },

  updateNodeModule: async (key, patch) => {
    try {
      const res = await fetch(`/api/node-modules/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新节点模块失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已保存节点模块「${data.name}」` } });
      return data as NodeModuleDefinition;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '更新节点模块失败',
        },
      });
      return null;
    }
  },

  deleteNodeModule: async (key) => {
    try {
      const res = await fetch(`/api/node-modules/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: buildAuthHeaders(get().authToken, false),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除节点模块失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已删除该节点模块' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '删除节点模块失败',
        },
      });
      return false;
    }
  },

  resetBuiltinNodeModules: async () => {
    try {
      const res = await fetch('/api/node-modules/reset-builtin', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken, false),
      });
      if (!res.ok) throw new Error('恢复默认节点库失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已恢复系统默认节点模块库' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '恢复默认节点库失败',
        },
      });
      return false;
    }
  },

  fetchAuthMe: async () => {
    const workspaceId = get().currentWorkspaceId;
    try {
      set({ authError: null });
      const res = await fetch('/api/auth/me', {
        headers: workspaceReadHeaders(get().authToken, workspaceId),
      });
      if (get().currentWorkspaceId !== workspaceId) return;
      if (!res.ok) {
        set({
          currentUser: null,
          authToken: null,
          authReady: true,
          authError: '无法确认当前登录状态，请检查认证服务',
        });
        return;
      }
      const data = (await res.json()) as {
        user: WorkspaceUser | null;
        adminClaimed: boolean;
        adminClaimAllowed?: boolean;
        workspaces: WorkspaceSummary[];
        currentWorkspaceId: string | null;
      };
      if (get().currentWorkspaceId !== workspaceId) return;
      set((state) => ({
        currentUser: data.user ?? null,
        adminClaimed: Boolean(data.adminClaimed),
        adminClaimAllowed: data.adminClaimAllowed !== false,
        authToken: data.user ? state.authToken : null,
        workspaces: Array.isArray(data.workspaces)
          ? data.workspaces
          : state.workspaces,
        currentWorkspaceId:
          data.currentWorkspaceId || state.currentWorkspaceId || null,
        authReady: true,
        authError: null,
      }));
    } catch {
      if (get().currentWorkspaceId !== workspaceId) return;
      set({
        authReady: true,
        authError: '认证服务暂时不可用，请稍后重试',
      });
    }
  },

  claimAdminPassword: async (password, email) => {
    try {
      const res = await fetch('/api/auth/claim-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '设置管理员密码失败');
      set({
        authToken: data.token,
        currentUser: data.user,
        authReady: true,
        authError: null,
        adminClaimed: true,
        isAuthModalOpen: false,
        notice: { type: 'info', text: '已完成管理员密码认领并登录' },
      });
      await get().fetchState();
      void get().reportPresence();
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '设置管理员密码失败',
        },
      });
      return false;
    }
  },

  loginUser: async (email, password) => {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '登录失败');
      set({
        authToken: data.token,
        currentUser: data.user,
        authReady: true,
        authError: null,
        isAuthModalOpen: false,
        notice: { type: 'info', text: `已登录为 ${data.user.name}` },
      });
      await get().fetchState();
      void get().reportPresence();
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '登录失败',
        },
      });
      return false;
    }
  },

  changePassword: async (currentPassword, newPassword, confirmPassword) => {
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '修改密码失败');
      set((state) => ({
        authToken: data.token || state.authToken,
        currentUser: data.user || state.currentUser,
        authReady: true,
        authError: null,
        notice: { type: 'info', text: '密码已更新，其他设备的登录会话已失效' },
      }));
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '修改密码失败',
        },
      });
      return false;
    }
  },

  logoutUser: async () => {
    const token = get().authToken;
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: buildAuthHeaders(token, false),
    }).catch(() => {});
    writeWorkspaceCookie(null);
    set({
      authToken: null,
      currentUser: null,
      authReady: true,
      authError: null,
      currentWorkspaceId: null,
      workspaces: [],
      mediaReviewVersions: {},
      listingReleaseVersion: 0,
      brands: [],
      skus: [],
      tasks: [],
      templates: [],
      assets: [],
      statePagination: null,
      queue: { activeJobs: 0, queuedJobs: 0, maxJobs: 2 },
      selectedSkuId: null,
      selectedTaskId: null,
      activeView: 'home',
      workspaceSubTab: 'batch',
      isAuthModalOpen: true,
      notice: { type: 'info', text: '已退出当前登录会话' },
    });
  },

  createWorkspaceUser: async (input) => {
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '添加成员失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已邀请成员「${data.name}」` } });
      return data as WorkspaceUser;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '添加成员失败',
        },
      });
      return null;
    }
  },

  updateWorkspaceUser: async (id, patch) => {
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新成员失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已更新成员「${data.name}」` } });
      return data as WorkspaceUser;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '更新成员失败',
        },
      });
      return null;
    }
  },

  deleteWorkspaceUser: async (id) => {
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: buildAuthHeaders(get().authToken, false),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '移除成员失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已移除团队成员' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '移除成员失败',
        },
      });
      return false;
    }
  },

  reportPresence: async (viewOverride, skuOverride) => {
    try {
      const state = get();
      if (!state.currentUser) return;
      await fetch('/api/collab/presence', {
        method: 'POST',
        headers: { ...workspaceReadHeaders(state.authToken, state.currentWorkspaceId), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: state.clientId,
          activeView: normalizeView(viewOverride ?? state.activeView).view,
          skuId: skuOverride !== undefined ? skuOverride : state.selectedSkuId,
        }),
      });
    } catch {
      // ignore non-fatal presence update error
    }
  },

  addCollabComment: async (input) => {
    try {
      const res = await fetch('/api/collab/comments', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '发布批注失败');
      return data as CollabComment;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '发布批注失败',
        },
      });
      return null;
    }
  },

  toggleCommentResolved: async (id) => {
    const res = await fetch(`/api/collab/comments/${encodeURIComponent(id)}/resolve`, {
      method: 'PATCH',
      headers: buildAuthHeaders(get().authToken, false),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      set({ notice: { type: 'error', text: data.error || '更新批注状态失败' } });
    }
  },

  deleteCollabComment: async (id) => {
    const res = await fetch(`/api/collab/comments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: buildAuthHeaders(get().authToken, false),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      set({ notice: { type: 'error', text: data.error || '删除批注失败' } });
    }
  },

  createSkill: async (input) => {
    try {
      const res = await fetch('/api/skills', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '安装技能失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已安装技能「${data.name}」` } });
      return data as AgentSkill;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '安装技能失败',
        },
      });
      return null;
    }
  },

  updateSkill: async (id, patch) => {
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新技能失败');
      await get().fetchState();
      return data as AgentSkill;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '更新技能失败',
        },
      });
      return null;
    }
  },

  deleteSkill: async (id) => {
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: buildAuthHeaders(get().authToken, false),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '卸载技能失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已卸载技能' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '卸载技能失败',
        },
      });
      return false;
    }
  },

  optimizeSkill: async (id, goal) => {
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(id)}/optimize`, {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify({ goal }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI 优化技能失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `技能已优化升级至 v${data.skill?.version || ''}`,
        },
      });
      return data as { skill: AgentSkill; changelog: string };
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : 'AI 优化技能失败',
        },
      });
      return null;
    }
  },

  createMemory: async (input) => {
    try {
      const res = await fetch('/api/memories', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '写入记忆失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: `已写入记忆「${data.title}」` } });
      return data as MemoryItem;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '写入记忆失败',
        },
      });
      return null;
    }
  },

  updateMemory: async (id, patch) => {
    try {
      const res = await fetch(`/api/memories/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新记忆失败');
      await get().fetchState();
      return data as MemoryItem;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '更新记忆失败',
        },
      });
      return null;
    }
  },

  deleteMemory: async (id) => {
    try {
      const res = await fetch(`/api/memories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: buildAuthHeaders(get().authToken, false),
      });
      if (!res.ok) throw new Error('删除记忆失败');
      await get().fetchState();
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '删除记忆失败',
        },
      });
      return false;
    }
  },

  runDreamEvolution: async (mode) => {
    try {
      set({
        notice: {
          type: 'info',
          text:
            mode === 'dream_consolidation'
              ? '正在执行做梦记忆整理 (Dream)...'
              : '正在执行 Hermes 自我进化复盘...',
        },
      });
      const res = await fetch('/api/evolution/dream', {
        method: 'POST',
        headers: buildAuthHeaders(get().authToken),
        body: JSON.stringify({ mode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '自我进化执行失败');
      await get().fetchState();
      set({
        notice: {
          type: 'info',
          text: `完成：沉淀 ${data.createdMemories?.length ?? 0} 条长期记忆，生成 ${
            data.createdProposals?.length ?? 0
          } 条进化提案`,
        },
      });
      return data;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '自我进化执行失败',
        },
      });
      return null;
    }
  },

  applyEvolutionProposal: async (id) => {
    try {
      const res = await fetch(
        `/api/evolution/proposals/${encodeURIComponent(id)}/apply`,
        {
          method: 'POST',
          headers: buildAuthHeaders(get().authToken, false),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '应用进化提案失败');
      await get().fetchState();
      set({ notice: { type: 'info', text: '已采纳进化提案并同步至技能库' } });
      return true;
    } catch (err) {
      set({
        notice: {
          type: 'error',
          text: err instanceof Error ? err.message : '应用进化提案失败',
        },
      });
      return false;
    }
  },

  dismissEvolutionProposal: async (id) => {
    try {
      const res = await fetch(
        `/api/evolution/proposals/${encodeURIComponent(id)}/dismiss`,
        {
          method: 'POST',
          headers: buildAuthHeaders(get().authToken, false),
        }
      );
      if (!res.ok) throw new Error('忽略提案失败');
      await get().fetchState();
      return true;
    } catch {
      return false;
    }
  },
    }),
    {
      name: 'jaaz-studio-workbench-v1',
      version: 4,
      migrate: (persistedState: unknown) => {
        const raw =
          persistedState && typeof persistedState === 'object'
            ? (persistedState as Record<string, unknown>)
            : {};
        const rawView =
          typeof raw.activeView === 'string' ? raw.activeView : undefined;
        const normalized = normalizeView(rawView, raw.workspaceSubTab);
        const workspaceSubTab: WorkspaceSubTab =
          normalized.workspaceSubTab ??
          (isWorkspaceSubTab(raw.workspaceSubTab)
            ? raw.workspaceSubTab
            : 'batch');
        const smartOpsTab =
          normalized.smartOpsTab ??
          (raw.smartOpsTab === 'economics' ||
          raw.smartOpsTab === 'release' ||
          raw.smartOpsTab === 'growth-skills' ||
          raw.smartOpsTab === 'autonomous'
            ? raw.smartOpsTab
            : 'ops');
        const videoDirectorTab =
          raw.videoDirectorTab === 'continuity' ||
          raw.videoDirectorTab === 'optics-reshoot' ||
          raw.videoDirectorTab === 'timeline-proposal' ||
          raw.videoDirectorTab === 'whitebox-previs'
            ? raw.videoDirectorTab
            : 'script';

        return {
          ...raw,
          activeView: normalized.view,
          workspaceSubTab,
          smartOpsTab,
          videoDirectorTab,
        };
      },
      merge: (persistedState, currentState) => {
        const raw =
          persistedState && typeof persistedState === 'object'
            ? (persistedState as Partial<WorkbenchStore>)
            : {};
        const normalized = normalizeView(
          typeof raw.activeView === 'string'
            ? raw.activeView
            : currentState.activeView,
          raw.workspaceSubTab ?? currentState.workspaceSubTab
        );
        const persistedSubTab = isWorkspaceSubTab(raw.workspaceSubTab)
          ? raw.workspaceSubTab
          : undefined;
        return {
          ...currentState,
          ...raw,
          activeView: normalized.view,
          workspaceSubTab:
            normalized.workspaceSubTab ??
            persistedSubTab ??
            currentState.workspaceSubTab,
          smartOpsTab:
            normalized.smartOpsTab ??
            raw.smartOpsTab ??
            currentState.smartOpsTab,
          videoDirectorTab:
            raw.videoDirectorTab ?? currentState.videoDirectorTab,
        };
      },
      partialize: (state) => ({
        // 不把原始会话令牌写入 localStorage（防 XSS 窃取），认证依靠服务端 HttpOnly Cookie 与内存态令牌。
        currentWorkspaceId: state.currentWorkspaceId,
        activeView: normalizeView(state.activeView, state.workspaceSubTab).view,
        workspaceSubTab: state.workspaceSubTab,
        smartOpsTab: state.smartOpsTab,
        videoDirectorTab: state.videoDirectorTab,
        assetHubTab: state.assetHubTab,
        engineDrawerTab: state.engineDrawerTab,
        selectedSkuId: state.selectedSkuId,
        selectedTaskId: state.selectedTaskId,
      }),
    }
  )
);
