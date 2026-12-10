export interface CopilotRationaleItem {
  title: string;
  detail: string;
  metric?: string;
  tone?: 'info' | 'warn' | 'good';
}

export type CopilotActionKind =
  | 'navigate'
  | 'open_new_sku'
  | 'open_edit_sku'
  | 'open_engine_settings'
  | 'studio_add_element'
  | 'studio_add_text'
  | 'studio_update_title'
  | 'studio_apply_preset'
  | 'plan_sku';

export interface CopilotActionItem {
  id: string;
  label: string;
  kind: CopilotActionKind;
  payload: Record<string, unknown>;
}

export interface CopilotChatResponse {
  reply: string;
  rationale: CopilotRationaleItem[];
  actions: CopilotActionItem[];
  follow_ups: string[];
  mode: 'live-llm' | 'local-advisor';
  context_label: string;
}

export async function sendCopilotChat(payload: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  context: {
    active_view: string;
    sku_id?: string | null;
    task_id?: string | null;
    selected_node_id?: string | null;
  };
}): Promise<CopilotChatResponse> {
  const res = await fetch('/api/copilot/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || data.detail || 'AI 副驾驶请求失败');
  }
  return data as CopilotChatResponse;
}
