export interface EngineRuntimeStatus {
  app_env: string;
  preview_only: boolean;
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

export async function fetchEngineRuntimeStatus(
  signal?: AbortSignal
): Promise<EngineRuntimeStatus | null> {
  try {
    const response = await fetch('/api/engine/runtime-status', {
      credentials: 'same-origin',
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
    const response = await fetch('/api/engine/vlm/test', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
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
