import type {
  GridSliceCell,
  VideoStoryboard,
  VideoStoryboardPlatform,
  VideoStoryboardShot,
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
}

export interface SliceGridResponse {
  rows: number;
  cols: number;
  total: number;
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
