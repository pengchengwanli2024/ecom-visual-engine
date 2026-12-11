export interface CopilotRationaleItem {
  title: string;
  detail: string;
  metric?: string;
  tone?: 'info' | 'warn' | 'good';
}

export interface CopilotTraceStep {
  label: string;
  detail: string;
  status?: 'done' | 'warn';
}

export interface CopilotPinnedRef {
  kind:
    | 'sku'
    | 'studio_task'
    | 'canvas_node'
    | 'brand'
    | 'reference_board'
    | 'continuity_ledger'
    | 'compliance_audit';
  label: string;
  id?: string;
}

export interface CopilotWizardAnswers {
  channel: string;
  visual_mode: string;
  delivery_mode: string;
}

export type CopilotActionKind =
  | 'navigate'
  | 'open_new_sku'
  | 'open_edit_sku'
  | 'open_engine_settings'
  | 'open_listing_modal'
  | 'open_video_storyboard'
  | 'open_continuity_ledger'
  | 'run_compliance_audit'
  | 'run_ripple_check'
  | 'export_proposal_html'
  | 'open_proposal_html'
  | 'direct_polish'
  | 'slice_grid'
  | 'distill_brand_skill'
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
  trace_steps?: CopilotTraceStep[];
  placeholder_facts?: string[];
  skill_used?: { id: string; label: string } | null;
  mode: 'live-llm' | 'local-advisor';
  context_label: string;
}

function readWorkspaceCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith('ecom_workspace_id='));
  return match ? decodeURIComponent(match.slice('ecom_workspace_id='.length)) : null;
}

export async function sendCopilotChat(payload: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  skill_id?: string | null;
  pinned_refs?: CopilotPinnedRef[];
  wizard_answers?: CopilotWizardAnswers | null;
  context: {
    active_view: string;
    sku_id?: string | null;
    task_id?: string | null;
    selected_node_id?: string | null;
    skill_id?: string | null;
    pinned_refs?: CopilotPinnedRef[];
    wizard_answers?: CopilotWizardAnswers | null;
  };
}): Promise<CopilotChatResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const workspaceId = readWorkspaceCookie();
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  const res = await fetch('/api/copilot/chat', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || data.detail || 'AI 副驾驶请求失败');
  }
  return data as CopilotChatResponse;
}
