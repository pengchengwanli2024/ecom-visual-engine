import type {
  MarketplaceItem,
  MarketplaceKind,
  MarketplaceLaunchResponse,
  MarketplaceLaunchTarget,
  MarketplaceListResponse,
  MarketplaceSource,
  WorkbenchView,
} from '../types/workbench';

export type {
  MarketplaceItem,
  MarketplaceKind,
  MarketplaceLaunchResponse,
  MarketplaceLaunchTarget,
  MarketplaceListResponse,
  MarketplaceSource,
  WorkbenchView,
};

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

export interface ListMarketplaceParams {
  source?: MarketplaceSource | 'all';
  kind?: MarketplaceKind | 'all';
  q?: string;
}

export async function listMarketplaceItems(
  params: ListMarketplaceParams = {},
  signal?: AbortSignal
): Promise<MarketplaceListResponse> {
  const query = new URLSearchParams();
  if (params.source && params.source !== 'all') query.set('source', params.source);
  if (params.kind && params.kind !== 'all') query.set('kind', params.kind);
  if (params.q && params.q.trim()) query.set('q', params.q.trim());
  const qs = query.toString();
  const res = await fetch(`${API_BASE}/api/marketplace/items${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    credentials: 'include',
    headers: getAuthHeaders(false),
    signal,
  });
  return parseJsonResponse<MarketplaceListResponse>(res, '加载应用市场目录失败');
}

export async function toggleMarketplaceItem(
  itemId: string,
  enabled: boolean
): Promise<MarketplaceItem> {
  const res = await fetch(
    `${API_BASE}/api/marketplace/items/${encodeURIComponent(itemId)}`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers: getAuthHeaders(),
      body: JSON.stringify({ enabled }),
    }
  );
  return parseJsonResponse<MarketplaceItem>(res, '更新技能启用状态失败');
}

export async function launchMarketplaceItem(
  itemId: string
): Promise<MarketplaceLaunchResponse> {
  const res = await fetch(
    `${API_BASE}/api/marketplace/items/${encodeURIComponent(itemId)}/launch`,
    {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders(false),
    }
  );
  return parseJsonResponse<MarketplaceLaunchResponse>(res, '启动应用市场技能失败');
}
