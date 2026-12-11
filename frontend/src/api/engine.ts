import type {
  CloudVideoProvider,
  ComfyEngineConfig,
  ComputeCostTransparency,
  ComputeRoutingPolicy,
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

function getEngineHeaders(includeJson = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  const workspaceId = readWorkspaceCookie();
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  return headers;
}

export interface EngineRuntimeStatus {
  app_env: string;
  preview_only: boolean;
  routing_policy?: ComputeRoutingPolicy;
  cost_transparency?: ComputeCostTransparency;
  vlm: {
    provider: string;
    configured: boolean;
    planner_model: string;
    qa_model: string;
    local_qa_enabled: boolean;
    base_url: string;
    label: string;
  };
  image_renderer: {
    mode: string;
    configured: boolean;
    endpoint: string;
    label: string;
  };
  video_renderer: {
    mode: string;
    configured: boolean;
    endpoint: string;
    label: string;
  };
  storage: {
    mode: 's3' | 'local';
    configured: boolean;
  };
  ozon_configured: boolean;
  guidance: string[];
}

export interface EngineHealthResponse {
  status: string;
  app_env: string;
  routing_policy: ComputeRoutingPolicy;
  local_first_class: {
    local_vlm: {
      configured: boolean;
      active: boolean;
      base_url: string;
      model: string;
      qa_model: string;
      qa_enabled: boolean;
      cost_tier: 'local_free' | string;
    };
    local_comfyui: {
      configured: boolean;
      active: boolean;
      base_url: string;
      gpu_lease_enabled: boolean;
      gpu_broker_configured: boolean;
      last_ping_ok: boolean | null;
      cost_tier: 'local_free' | string;
    };
    offline_preview: {
      available: boolean;
      active: boolean;
      cost_tier: 'local_free' | string;
    };
  };
  cloud_engines: {
    nano_banana: {
      configured: boolean;
      active: boolean;
      model: string;
      supported_models: string[];
      cost_tier: 'cloud_metered' | string;
    };
    gemini_video: {
      configured: boolean;
      active: boolean;
      model: string;
      cost_tier: 'cloud_metered' | string;
    };
    kling_api: {
      configured: boolean;
      active: boolean;
      model: string;
      cost_tier: 'cloud_metered' | string;
    };
    seedance_api: {
      configured: boolean;
      active: boolean;
      model: string;
      cost_tier: 'cloud_metered' | string;
    };
    serverless: {
      image_configured: boolean;
      video_configured: boolean;
      cost_tier: 'cloud_metered' | string;
    };
  };
  cost_transparency: ComputeCostTransparency;
  runtime: EngineRuntimeStatus;
}

export type CloudTestProvider = 'nano_banana' | CloudVideoProvider;

export interface CloudEngineTestResponse {
  ok: boolean;
  provider: string;
  message: string;
  metered_warning?: string;
}

export async function fetchEngineRuntimeStatus(
  signal?: AbortSignal
): Promise<EngineRuntimeStatus | null> {
  try {
    const response = await fetch(`${API_BASE}/api/engine/runtime-status`, {
      credentials: 'include',
      headers: getEngineHeaders(false),
      signal,
    });
    if (!response.ok) return null;
    return (await response.json()) as EngineRuntimeStatus;
  } catch {
    return null;
  }
}

export async function testVlmConnection(): Promise<{
  ok: boolean;
  provider: string;
  message: string;
}> {
  try {
    const response = await fetch(`${API_BASE}/api/engine/vlm/test`, {
      method: 'POST',
      credentials: 'include',
      headers: getEngineHeaders(true),
      body: '{}',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        provider: 'unknown',
        message: String(data?.error || data?.detail || `HTTP ${response.status}`),
      };
    }
    return {
      ok: Boolean(data?.ok),
      provider: String(data?.provider || 'unknown'),
      message: String(data?.message || (data?.ok ? '连通成功' : '连通失败')),
    };
  } catch (error) {
    return {
      ok: false,
      provider: 'unknown',
      message: error instanceof Error ? error.message : '连接测试失败',
    };
  }
}

export async function fetchEngineConfig(
  signal?: AbortSignal
): Promise<ComfyEngineConfig | null> {
  try {
    const response = await fetch(`${API_BASE}/api/engine/config`, {
      method: 'GET',
      credentials: 'include',
      headers: getEngineHeaders(false),
      signal,
    });
    if (!response.ok) return null;
    return (await response.json()) as ComfyEngineConfig;
  } catch {
    return null;
  }
}

export async function updateEngineConfig(
  payload: Partial<ComfyEngineConfig>
): Promise<ComfyEngineConfig> {
  const response = await fetch(`${API_BASE}/api/engine/config`, {
    method: 'PATCH',
    credentials: 'include',
    headers: getEngineHeaders(true),
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      String(data?.error || data?.detail || `保存引擎路由配置失败 (HTTP ${response.status})`)
    );
  }
  return data as ComfyEngineConfig;
}

export async function fetchEngineHealth(
  signal?: AbortSignal
): Promise<EngineHealthResponse | null> {
  try {
    const response = await fetch(`${API_BASE}/api/engine/health`, {
      method: 'GET',
      credentials: 'include',
      headers: getEngineHeaders(false),
      signal,
    });
    if (!response.ok) return null;
    return (await response.json()) as EngineHealthResponse;
  } catch {
    return null;
  }
}

export async function testCloudEngineConnection(
  provider: CloudTestProvider
): Promise<CloudEngineTestResponse> {
  try {
    const response = await fetch(`${API_BASE}/api/engine/cloud/test`, {
      method: 'POST',
      credentials: 'include',
      headers: getEngineHeaders(true),
      body: JSON.stringify({ provider }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        provider,
        message: String(data?.error || data?.detail || `HTTP ${response.status}`),
      };
    }
    return {
      ok: Boolean(data?.ok),
      provider: String(data?.provider || provider),
      message: String(data?.message || (data?.ok ? '配置就绪' : '配置未就绪')),
      metered_warning:
        typeof data?.metered_warning === 'string' ? data.metered_warning : undefined,
    };
  } catch (error) {
    return {
      ok: false,
      provider,
      message: error instanceof Error ? error.message : '云端引擎连通测试失败',
    };
  }
}
