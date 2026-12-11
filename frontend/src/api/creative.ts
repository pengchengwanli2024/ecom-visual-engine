import type {
  ComplianceAuditResult,
  ContinuityLedger,
  ContinuityLedgerResponse,
  DirectPolishRequest,
  DirectPolishResult,
  GridSliceCell,
  RippleCheckRequest,
  RippleCheckResponse,
  SupportedLanguageCode,
  VideoBreakdownResult,
  VideoStoryboard,
  VideoStoryboardPlatform,
  VideoStoryboardShot,
  VideoTimelineConfig,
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
    const detail =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.detail === 'string' && data.detail) ||
      (data.detail ? JSON.stringify(data.detail) : '') ||
      fallbackError;
    throw new Error(detail);
  }
  return data as unknown as T;
}

export interface SliceGridRequest {
  image_url: string;
  rows: 2 | 3 | 4;
  cols: 2 | 3 | 4;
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
  marketplace?: 'ozon' | 'amazon' | 'tiktok' | 'auto' | string;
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
