import type {
  AutonomousCycleSummary,
  AutonomousDecisionItem,
  AutonomousOpsState,
  AutonomyPolicy,
  CommercePlatform,
} from "../types/workbench";

const base = import.meta.env.VITE_API_BASE ?? "";

async function readError(res: Response): Promise<string> {
  const raw = await res.text();
  try {
    const data = JSON.parse(raw) as { detail?: unknown; error?: unknown };
    if (typeof data.detail === "string" && data.detail) return data.detail;
    if (typeof data.error === "string" && data.error) return data.error;
    if (data.detail) return JSON.stringify(data.detail);
  } catch {
    /* ignore */
  }
  return raw || res.statusText || "请求失败 " + res.status;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(base + path, { credentials: "include", ...init });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type SuggestionSeverity = "high" | "medium" | "low";

/** 白名单动作；目前后端只会下发 retry_tasks，其余建议 action 为 null（需人工）。 */
export type SuggestionAction = {
  type: string;
  params?: Record<string, unknown>;
};

export type Suggestion = {
  id: string;
  rule: string;
  severity: SuggestionSeverity;
  title: string;
  detail: string;
  evidence: unknown;
  action: SuggestionAction | null;
  impact: string;
  auto_applicable: boolean;
};

export type BriefThroughput = {
  completed: number | null;
  failed: number | null;
  in_flight: number | null;
  /** 0–1 的比率；分母为 0 时后端返回 null。 */
  pass_rate: number | null;
  avg_score: number | null;
};

export type BriefQuality = {
  scored: number | null;
  below_threshold: number | null;
  avg_score: number | null;
  threshold: number | null;
  near_miss: number | null;
  top_feedback: Array<{ keyword: string; count: number }>;
};

export type BriefQueue = {
  pending: number | null;
  rendering: number | null;
  stalled: number | null;
  oldest_pending_minutes: number | null;
};

export type BriefRelease = {
  frozen: number | null;
  approved: number | null;
  simulated: number | null;
  unknown: number | null;
  rejected: number | null;
  stale_frozen: number | null;
  expired_approved?: number | null;
};

export type BriefCollection = {
  running: number | null;
  failed: number | null;
  stalled: number | null;
};

export type BriefDataGaps = {
  skus_without_source_images: number | null;
  tasks_without_score: number | null;
};

/** 经营快照摘要；status=HOLD 时 totals 可能为 null，数字缺失一律按「—」展示。 */
export type BriefCommerceTotals = {
  gross_revenue?: string | number | null;
  refunds?: string | number | null;
  net_revenue?: string | number | null;
  units?: number | null;
  orders?: number | null;
};

export type BriefCommerce = {
  status: 'READY' | 'HOLD';
  missing: string[];
  stale: boolean;
  currency: string | null;
  store?: { platform: string; store_ref: string } | null;
  totals: BriefCommerceTotals | null;
  out_of_stock: number | null;
  low_cover: number | null;
  incomplete: number | null;
  healthy: number | null;
};

/** 与前一个同长窗口比较的单指标趋势；delta 为 null 表示上一窗口没有可比样本。 */
export type BriefTrendDelta = {
  now: number | null;
  previous: number | null;
  delta: number | null;
};

export type BriefTrend = {
  window_hours: number;
  completed: BriefTrendDelta;
  failed: BriefTrendDelta;
  pass_rate: BriefTrendDelta;
  avg_score: BriefTrendDelta;
};

export type Brief = {
  generated_at: string;
  window_hours: number;
  workspace_id: string;
  throughput: BriefThroughput;
  quality: BriefQuality;
  queue: BriefQueue;
  release: BriefRelease;
  collection: BriefCollection;
  data_gaps: BriefDataGaps;
  /** 旧版后端可能没有这个字段，缺失时按「无趋势」处理。 */
  trend?: BriefTrend;
  /** 经营快照摘要；未接入或读取失败时为 null，此时不渲染经营卡片。 */
  commerce?: BriefCommerce | null;
  suggestions: Suggestion[];
};

export type SuggestionList = {
  generated_at: string;
  window_hours: number;
  items: Suggestion[];
};

export type ApplySuggestionResult = {
  ok: boolean;
  suggestion_id: string;
  action: { type: string };
  result: unknown;
  audit_id: string;
};

/** 日报列表项（GET /api/intel/reports）。summary 可能是字符串或结构化摘要对象，展示前统一格式化。 */
export type ReportSummary = {
  id: string;
  generated_at: string;
  window_hours: number;
  created_by: string;
  summary: unknown;
  /** 最近一次投递状态；旧响应可能没有这个字段。 */
  delivery?: ReportDelivery | null;
  /** 最近一次投递已取得可核对的回执。 */
  already_sent?: boolean;
  restore_held_at?: string | null;
};

/** 单篇日报全文（GET /api/intel/reports/{id}）。 */
export type Report = {
  id: string;
  generated_at: string;
  window_hours: number;
  markdown: string;
  summary: unknown;
  payload: unknown;
  restore_held_at?: string | null;
};

/** 新建日报的 201 响应（POST /api/intel/reports）。 */
export type CreatedReport = {
  id: string;
  generated_at: string;
  window_hours: number;
  markdown: string;
  summary: unknown;
};

export type ReportList = {
  items: ReportSummary[];
};

/** 一项已配置能力（GET /api/intel/readiness）。 */
export type ReadinessCapability = {
  id: string;
  title: string;
  configured_by: string[];
};

/** 一项被缺配置挡住的能力；env 是完整变量名，effect 是现在的影响。 */
export type ReadinessBlockedCapability = {
  id: string;
  title: string;
  env: string[];
  effect: string;
  blocked_effect: string;
  unlocks: string;
};

export type ReadinessReport = {
  configured: ReadinessCapability[];
  blocked: ReadinessBlockedCapability[];
  blocked_count: number;
  configured_count: number;
};

export function fetchReadiness(): Promise<ReadinessReport> {
  return request<ReadinessReport>("/api/intel/readiness");
}

/** GET /api/agent/tools 返回的单个 MCP / Agent 工具描述。 */
export type AgentToolDescriptor = {
  name: string;
  title: string;
  description: string;
  required_role: string;
  readonly: boolean;
};

export type AgentToolCatalog = {
  tools: AgentToolDescriptor[];
};

export function fetchAgentTools(): Promise<AgentToolCatalog> {
  return request<AgentToolCatalog>("/api/agent/tools");
}

export function fetchBrief(windowHours = 24): Promise<Brief> {
  const query = new URLSearchParams({ window_hours: String(windowHours) });
  return request<Brief>("/api/intel/brief?" + query);
}

export function fetchSuggestions(windowHours = 24): Promise<SuggestionList> {
  const query = new URLSearchParams({ window_hours: String(windowHours) });
  return request<SuggestionList>("/api/intel/suggestions?" + query);
}

export function applySuggestion(
  id: string,
  windowHours = 24
): Promise<ApplySuggestionResult> {
  return post<ApplySuggestionResult>(
    "/api/intel/suggestions/" + encodeURIComponent(id) + "/apply",
    { window_hours: windowHours }
  );
}

export function fetchReports(limit = 20): Promise<ReportList> {
  const query = new URLSearchParams({ limit: String(limit) });
  return request<ReportList>("/api/intel/reports?" + query);
}

export function createReport(windowHours = 24): Promise<CreatedReport> {
  return post<CreatedReport>("/api/intel/reports", { window_hours: windowHours });
}

export function fetchReport(id: string): Promise<Report> {
  return request<Report>("/api/intel/reports/" + encodeURIComponent(id));
}

/** 单个规则/汇总的执行效果计数；recovery_rate 分母是 recovered + failed，in_flight 不进分母。 */
export type EffectTotals = {
  applies: number;
  tasks: number;
  recovered: number;
  failed: number;
  in_flight: number;
  unknown: number;
  recovery_rate: number | null;
};

export type EffectApply = {
  id: string;
  suggestion_id: string;
  rule: string;
  applied_at: string;
  recovered: number;
  failed: number;
  in_flight: number;
  unknown: number;
  tasks: number;
  recovery_rate: number | null;
};

/** 过去 N 天「执行建议」的回收效果（GET /api/intel/effect）。 */
export type EffectReport = {
  generated_at: string;
  window_days: number;
  threshold: number;
  totals: EffectTotals;
  by_rule: Record<string, EffectTotals>;
  applies: EffectApply[];
};

export type ReportDeliveryStatus = "sent" | "skipped" | "failed" | "sending" | "unknown";

export type ReportDelivery = {
  status: ReportDeliveryStatus;
  reason?: string;
  http_status?: number;
  detail?: string;
  delivery_id?: string;
  receipt_id?: string;
  channel_ref?: string;
};

export type PushReportResult = {
  ok: boolean;
  report_id: string;
  already_sent: boolean;
  delivery: ReportDelivery;
};

export function fetchEffect(days = 7, limit = 100): Promise<EffectReport> {
  const query = new URLSearchParams({ days: String(days), limit: String(limit) });
  return request<EffectReport>("/api/intel/effect?" + query);
}

export function pushReport(reportId: string, force = false, expectedDeliveryId?: string): Promise<PushReportResult> {
  const query = new URLSearchParams({ force: force ? "true" : "false" });
  return post<PushReportResult>(
    "/api/intel/reports/" + encodeURIComponent(reportId) + "/push?" + query,
    expectedDeliveryId ? { expected_delivery_id: expectedDeliveryId } : {}
  );
}

export type AutonomousSweepResponse = {
  reused: boolean;
  dry_run?: boolean;
  cycle: AutonomousCycleSummary;
  state: AutonomousOpsState;
};

export type AutonomousDecisionActionResponse = {
  ok: boolean;
  decision: AutonomousDecisionItem;
  state: AutonomousOpsState;
};

export type AutonomyPolicyPatch = {
  mode?: AutonomyPolicy["mode"];
  enabled_platforms?: CommercePlatform[];
  proactive_routines?: Partial<AutonomyPolicy["proactive_routines"]>;
  guardrails?: Partial<AutonomyPolicy["guardrails"]>;
};

export function fetchAutonomousState(): Promise<AutonomousOpsState> {
  return request<AutonomousOpsState>("/api/intel/autonomous/state");
}

export function updateAutonomousPolicy(patch: AutonomyPolicyPatch): Promise<AutonomousOpsState> {
  return request<AutonomousOpsState>("/api/intel/autonomous/policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function runAutonomousSweep(payload?: {
  platforms?: CommercePlatform[];
  idempotency_key?: string;
}): Promise<AutonomousSweepResponse> {
  return post<AutonomousSweepResponse>("/api/intel/autonomous/sweep", payload ?? {});
}

export function approveAutonomousDecision(
  decisionId: string,
  note = ""
): Promise<AutonomousDecisionActionResponse> {
  return post<AutonomousDecisionActionResponse>(
    "/api/intel/autonomous/decisions/" + encodeURIComponent(decisionId) + "/approve",
    { note }
  );
}

export function rejectAutonomousDecision(
  decisionId: string,
  reason = ""
): Promise<AutonomousDecisionActionResponse> {
  return post<AutonomousDecisionActionResponse>(
    "/api/intel/autonomous/decisions/" + encodeURIComponent(decisionId) + "/reject",
    { reason }
  );
}
