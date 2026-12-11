import type {
  AuditMarketplace,
  ComplianceAuditResult,
  ContinuityLedger,
  ContinuityLedgerResponse,
  ContinuitySceneTwin,
  DirectPolishRequest,
  DirectPolishResult,
  FrameDeconstructResult,
  GridSliceCell,
  RippleCheckRequest,
  RippleCheckResponse,
  SkuArtifact,
  SupportedLanguageCode,
  TimelineExportResult,
  VideoBreakdownResult,
  VideoStoryboard,
  VideoStoryboardPlatform,
  VideoStoryboardShot,
  VideoTimelineConfig,
  WorkflowRun,
} from '../types/workbench';

const API_BASE = import.meta.env.VITE_API_BASE ?? '';

function readWorkspaceCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith('ecom_workspace_id='));
  return match ? decodeURIComponent(match.slice('ecom_workspace_id='.length)) : null;
}

function getAuthHeaders(includeJson = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  const workspaceId = readWorkspaceCookie();
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  return headers;
}

async function parseJsonResponse<T>(res: Response, fallbackError: string): Promise<T> {
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const detailObj =
      data.detail && typeof data.detail === 'object' && !Array.isArray(data.detail)
        ? (data.detail as Record<string, unknown>)
        : null;
    const statusLabel =
      (typeof data.status === 'string' && data.status.trim()) ||
      (detailObj && typeof detailObj.status === 'string' && detailObj.status.trim()) ||
      '';
    const reasonLabel =
      (typeof data.reason === 'string' && data.reason.trim()) ||
      (detailObj && typeof detailObj.reason === 'string' && detailObj.reason.trim()) ||
      '';
    const reasonMessage =
      statusLabel && reasonLabel
        ? `${statusLabel}: ${reasonLabel}`
        : reasonLabel || statusLabel;
    const detail =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.detail === 'string' && data.detail) ||
      reasonMessage ||
      (data.detail ? JSON.stringify(data.detail) : '') ||
      fallbackError;
    throw new Error(detail);
  }
  return data as unknown as T;
}

export interface SliceGridRequest {
  image_url: string;
  rows: 2 | 3 | 4 | 5;
  cols: 2 | 3 | 4 | 5;
  sku_id?: string | null;
  save_to_folder?: 'output' | 'source' | null;
  padding_px?: number;
  row_splits?: number[];
  col_splits?: number[];
  auto_trim_borders?: boolean;
}

export interface SliceGridResponse {
  rows: number;
  cols: number;
  total: number;
  row_splits?: number[];
  col_splits?: number[];
  auto_trim_borders?: boolean;
  cells: GridSliceCell[];
}

export async function sliceGridImage(
  payload: SliceGridRequest
): Promise<SliceGridResponse> {
  const res = await fetch(`${API_BASE}/api/media/slice-grid`, {
    method: 'POST',
    credentials: 'include',
    headers: getAuthHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<SliceGridResponse>(res, '九宫格切分失败');
}

export interface VideoStoryboardResponse {
  sku_id: string;
  storyboard: VideoStoryboard | null;
}

export interface GenerateVideoStoryboardRequest {
  platform?: VideoStoryboardPlatform;
  duration_sec?: 15 | 30;
  camera_body?: string;
  lens?: string;
  lighting_kelvin?: number;
  custom_brief?: string;
  storyboard?: VideoStoryboard;
}

export async function fetchVideoStoryboard(
  skuId: string,
  signal?: AbortSignal
): Promise<VideoStoryboardResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard`,
    {
      method: 'GET',
      credentials: 'include',
      headers: getAuthHeaders(false),
      signal,
    }
  );
  return parseJsonResponse<VideoStoryboardResponse>(res, '读取短视频分镜失败');
}

export async function saveOrGenerateVideoStoryboard(
  skuId: string,
  payload: GenerateVideoStoryboardRequest
): Promise<{ sku_id: string; storyboard: VideoStoryboard }> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<{ sku_id: string; storyboard: VideoStoryboard }>(
    res,
    '生成或保存短视频分镜失败'
  );
}

export interface DeduceShotRequest {
  anchor_shot_id: string;
  direction: 'before' | 'after';
  director_hint?: string;
}

export interface DeduceShotResponse {
  sku_id: string;
  storyboard: VideoStoryboard;
  deduced_shot: VideoStoryboardShot;
}

export async function deduceVideoStoryboardShot(
  skuId: string,
  payload: DeduceShotRequest
): Promise<DeduceShotResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard/deduce`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<DeduceShotResponse>(res, '剧情推演补镜失败');
}

export interface ReshootShotRequest {
  shot_id: string;
  director_note: string;
  camera_body?: string;
  lens?: string;
  lighting_kelvin?: number;
}

export interface ReshootShotResponse {
  sku_id: string;
  storyboard: VideoStoryboard;
  updated_shot: VideoStoryboardShot;
}

export async function reshootVideoStoryboardShot(
  skuId: string,
  payload: ReshootShotRequest
): Promise<ReshootShotResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard/reshoot`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<ReshootShotResponse>(res, '单镜重拍失败');
}

export async function directPolishImage(
  payload: DirectPolishRequest
): Promise<DirectPolishResult> {
  const res = await fetch(`${API_BASE}/api/media/direct-polish`, {
    method: 'POST',
    credentials: 'include',
    headers: getAuthHeaders(),
    body: JSON.stringify({
      ...payload,
      ...(payload.replace_task_output !== undefined
        ? { replace_task_output: payload.replace_task_output }
        : {}),
    }),
  });
  return parseJsonResponse<DirectPolishResult>(res, '2D 图像一键精修失败');
}

export async function fetchContinuityLedger(
  skuId: string,
  signal?: AbortSignal
): Promise<ContinuityLedgerResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/continuity-ledger`,
    {
      method: 'GET',
      credentials: 'include',
      headers: getAuthHeaders(false),
      signal,
    }
  );
  return parseJsonResponse<ContinuityLedgerResponse>(res, '读取四维连续性资产账本失败');
}

export async function saveContinuityLedger(
  skuId: string,
  ledger: Partial<ContinuityLedger>
): Promise<ContinuityLedgerResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/continuity-ledger`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify({ ledger }),
    }
  );
  return parseJsonResponse<ContinuityLedgerResponse>(res, '保存四维连续性资产账本失败');
}

export async function runRippleCheck(
  skuId: string,
  payload: RippleCheckRequest = {}
): Promise<RippleCheckResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/ripple-check`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<RippleCheckResponse>(res, '跨镜一致性 Ripple 校验失败');
}

export interface VideoBreakdownRequest {
  source_ref: string;
  notes?: string;
  duration_sec?: number;
  merge_into_storyboard?: boolean;
}

export interface VideoBreakdownResponse {
  sku_id: string;
  breakdown: VideoBreakdownResult;
  merged: boolean;
  storyboard: VideoStoryboard | null;
}

export async function breakdownVideoStoryboard(
  skuId: string,
  payload: VideoBreakdownRequest
): Promise<VideoBreakdownResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard/breakdown`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<VideoBreakdownResponse>(res, '竞品四维拉片解析失败');
}

export interface VideoTimelineResponse {
  sku_id: string;
  timeline: VideoTimelineConfig;
  storyboard: VideoStoryboard | null;
}

export async function saveVideoStoryboardTimeline(
  skuId: string,
  payload: Partial<VideoTimelineConfig>
): Promise<VideoTimelineResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard/timeline`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<VideoTimelineResponse>(res, '保存四轨时间线配置失败');
}

export interface ComplianceAuditRequest {
  marketplace?: AuditMarketplace | string;
  target_lang?: SupportedLanguageCode | string;
}

export async function runComplianceAudit(
  skuId: string,
  payload: ComplianceAuditRequest = {}
): Promise<ComplianceAuditResult> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/compliance-audit`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<ComplianceAuditResult>(res, '跨平台上新合规体检失败');
}

export function getProposalHtmlUrl(skuId: string): string {
  return `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/proposal-html`;
}

export interface ExtractVideoFramesRequest {
  source_ref: string;
  mode?: 'scene' | 'uniform';
  max_frames?: number;
  timestamps?: number[];
}

export async function extractVideoFrames(
  skuId: string,
  payload: ExtractVideoFramesRequest
): Promise<FrameDeconstructResult> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard/extract-frames`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<FrameDeconstructResult>(res, '逐帧拉片抽帧失败');
}

export async function exportTimelineVideo(
  skuId: string,
  payload: Record<string, unknown>
): Promise<TimelineExportResult> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard/export-video`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<TimelineExportResult>(res, '时间轴混音视频导出失败');
}

export interface SetVideoFallbackFrameRequest {
  frame_url: string;
  label?: string;
}

export interface SetVideoFallbackFrameResponse {
  ok?: boolean;
  sku_id: string;
  artifact: SkuArtifact;
}

export async function setVideoFallbackFrame(
  skuId: string,
  payload: SetVideoFallbackFrameRequest
): Promise<SetVideoFallbackFrameResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/video-storyboard/set-fallback-frame`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<SetVideoFallbackFrameResponse>(res, '设为同源封面失败');
}

export interface GenerateSceneTwinView2Request {
  view1_url: string;
  camera_angle?: string;
  prompt?: string;
}

export interface GenerateSceneTwinView2Response {
  sku_id: string;
  view2_url: string;
  scene_twin?: ContinuitySceneTwin;
  ledger?: ContinuityLedger;
}

export async function generateSceneTwinView2(
  skuId: string,
  payload: GenerateSceneTwinView2Request
): Promise<GenerateSceneTwinView2Response> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/continuity-ledger/scene-twin-view2`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<GenerateSceneTwinView2Response>(
    res,
    '生成空景互补视角 2 失败'
  );
}

export interface CheckCharacterTurnaroundRequest {
  character_name: string;
  traits?: string;
  reference_urls?: string[];
}

export interface CheckCharacterTurnaroundResponse {
  sku_id: string;
  compliant: boolean;
  verdict?: string;
  issues?: string[];
  suggestion?: string;
}

export async function checkCharacterTurnaroundCompliance(
  skuId: string,
  payload: CheckCharacterTurnaroundRequest
): Promise<CheckCharacterTurnaroundResponse> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/continuity-ledger/character-turnaround-check`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<CheckCharacterTurnaroundResponse>(
    res,
    '角色三视图肖像合规校验失败'
  );
}

export interface RunWorkflowGroupRequest {
  node_ids?: string[];
  mode?: string;
}

export async function runWorkflowGroup(
  skuId: string,
  groupId: string,
  payload: RunWorkflowGroupRequest = {}
): Promise<WorkflowRun> {
  const res = await fetch(
    `${API_BASE}/api/skus/${encodeURIComponent(skuId)}/workflow/groups/${encodeURIComponent(groupId)}/run`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<WorkflowRun>(res, '工作流节点组执行失败');
}

export interface SelectWorkflowGateRequest {
  selected_node_ids: string[];
  selected_task_ids?: string[];
}

export async function selectWorkflowGate(
  runId: string,
  nodeId: string,
  payload: SelectWorkflowGateRequest
): Promise<WorkflowRun> {
  const res = await fetch(
    `${API_BASE}/api/workflow/runs/${encodeURIComponent(runId)}/gates/${encodeURIComponent(nodeId)}/select`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<WorkflowRun>(res, 'Selection Gate 放行失败');
}
