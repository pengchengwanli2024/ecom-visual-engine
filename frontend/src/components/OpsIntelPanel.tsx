import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  CircleDollarSign,
  ChevronDown,
  ChevronRight,
  FileText,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  applySuggestion,
  createReport,
  fetchAgentTools,
  fetchBrief,
  fetchEffect,
  fetchReadiness,
  fetchReport,
  fetchReports,
  fetchSuggestions,
  pushReport,
  type AgentToolDescriptor,
  type Brief,
  type BriefCommerce,
  type EffectReport,
  type ReadinessReport,
  type ReportDelivery,
  type ReportSummary,
  type Suggestion,
  type SuggestionSeverity,
} from '../api/intel';
import {
  deleteSkuCost,
  exportSkuCostsCsv,
  importSkuCostsCsv,
  listSkuCosts,
  saveSkuCost,
  type SkuCostImportResult,
  type SkuCostItem,
  type SkuCostProfile,
} from '../api/commerce';
import { useWorkbenchStore, type CommerceReleaseKind } from '../store/useWorkbenchStore';

const WINDOW_HOURS = 24;
const REPORT_PAGE_SIZE = 20;
const EFFECT_DAYS = 7;
const EFFECT_LIMIT = 100;
const RELEASE_LABELS = { listing: '上架', ozon_price: '改价', ozon_fbs: 'FBS 备货' };

function releaseTarget(evidence: unknown): { kind: CommerceReleaseKind; id: string; label: string; context: string } | undefined {
  if (!evidence || typeof evidence !== 'object') return undefined;
  const { operation_kind: kind, release_id: id, store_ref: store } = evidence as Record<string, unknown>;
  if (kind !== 'listing' && kind !== 'ozon_price' && kind !== 'ozon_fbs') return undefined;
  if (typeof id !== 'string' || !id) return undefined;
  const label = RELEASE_LABELS[kind];
  return { kind, id, label, context: [typeof store === 'string' ? store : '', id.slice(0, 8)].filter(Boolean).join(' · ') };
}

type SeverityMeta = {
  label: string;
  badge: string;
  dot: string;
  card: string;
};

const SEVERITY_META: Record<SuggestionSeverity, SeverityMeta> = {
  high: {
    label: '高',
    badge: 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] decoration-[#EF4444]',
    dot: 'bg-[#DC2626]',
    card: 'border-[var(--ef-border)]',
  },
  medium: {
    label: '中',
    badge: 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] decoration-[#F59E0B]',
    dot: 'bg-[#2563EB]',
    card: 'border-[var(--ef-border)]',
  },
  low: {
    label: '低',
    badge: 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)] decoration-[#9CA3AF]',
    dot: 'bg-[var(--ef-ink-muted)]',
    card: 'border-[var(--ef-border)]',
  },
};

function severityMeta(severity: SuggestionSeverity): SeverityMeta {
  return SEVERITY_META[severity] ?? SEVERITY_META.low;
}

/** 缺失或非数字一律显示 —，不用 0 冒充“没有发生”。 */
function formatCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return String(value);
}

/** pass_rate 是 0–1 的比率，分母为 0 时后端返回 null。 */
function formatPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

function formatScore(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toFixed(2);
}

function formatDateTime(value?: string): string {
  if (!value) return '—';
  const stamp = new Date(value);
  return Number.isNaN(stamp.getTime()) ? '—' : stamp.toLocaleString('zh-CN');
}

/** evidence/result 的形态由后端决定，渲染前统一转成可读文本，避免对象直接进 JSX。 */
function asText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 后端 retry_tasks 返回 {retried:[...], skipped:[...]}；把常见形态折叠成一句人话。 */
function describeActionResult(result: unknown): string {
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    const retried = Array.isArray(record.retried) ? record.retried.length : undefined;
    const skipped = Array.isArray(record.skipped) ? record.skipped.length : undefined;
    if (retried !== undefined || skipped !== undefined) {
      const parts: string[] = [];
      if (retried !== undefined) parts.push(`已重试 ${retried} 个任务`);
      if (skipped) parts.push(`跳过 ${skipped} 个`);
      if (typeof record.pending_dispatch === 'number' && record.pending_dispatch > 0) {
        parts.push(`${record.pending_dispatch} 个等待队列恢复`);
      }
      return parts.join('，');
    }
    // 采集重试：{job_id, enqueued}
    if (typeof record.job_id === 'string' && typeof record.enqueued === 'boolean') {
      if (record.reused === true) return '已记录同一次采集重试';
      return record.enqueued ? '已重新入队采集任务' : '采集重试已记录，等待队列处理';
    }
  }
  return asText(result);
}

/** 日报 summary 可能是字符串或 {completed, pass_rate, ...} 结构，统一转成一行可读摘要。 */
function formatReportSummary(summary: unknown): string {
  if (summary && typeof summary === 'object' && !Array.isArray(summary)) {
    const record = summary as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof record.completed === 'number') parts.push(`完成 ${record.completed}`);
    if (typeof record.failed === 'number') parts.push(`失败 ${record.failed}`);
    if (typeof record.pass_rate === 'number') {
      parts.push(`通过率 ${(record.pass_rate * 100).toFixed(1)}%`);
    }
    if (typeof record.stalled === 'number') parts.push(`队列停滞 ${record.stalled}`);
    if (typeof record.suggestions === 'number') parts.push(`建议 ${record.suggestions}`);
    if (parts.length) return parts.join(' · ');
  }
  return asText(summary);
}

const ACTION_LABELS: Record<string, string> = {
  retry_tasks: '重试任务',
  retry_collection: '重试采集',
};

/** 执行效果按建议规则聚合；未知规则原样展示，避免把新规则藏起来。 */
const RULE_LABELS: Record<string, string> = {
  near_miss: '近失重试',
  retry_failed: '失败重试',
  collection_retry: '采集重试',
};

function ruleLabel(rule: string): string {
  return RULE_LABELS[rule] ?? rule;
}

function actionLabel(type: string | undefined): string {
  if (!type) return '执行动作';
  return ACTION_LABELS[type] ?? type;
}

type TrendTone = 'good' | 'bad' | 'flat' | 'missing';

const TREND_TONES: Record<TrendTone, string> = {
  good: 'text-[#16A34A] dark:text-[#86EFAC]',
  bad: 'text-[#DC2626] dark:text-[#FCA5A5]',
  flat: 'text-[var(--ef-ink-muted)]',
  missing: 'text-[var(--ef-ink-subtle)]',
};

type TrendSegment = {
  key: string;
  label?: string;
  tone: TrendTone;
  arrow: string;
  text: string;
};

type TrendDeltaLike = { delta: number | null } | undefined | null;

function formatSignedDelta(value: number, digits: number, suffix = ''): string {
  const rounded = Number(value.toFixed(digits));
  if (rounded === 0) return `${(0).toFixed(digits)}${suffix}`;
  const sign = rounded > 0 ? '+' : '-';
  return `${sign}${Math.abs(rounded).toFixed(digits)}${suffix}`;
}

/**
 * 把趋势字段转成一行可渲染的片段：升降好坏由 upIsGood 决定；
 * delta 缺失（上一窗口无样本）一律显示「—」，绝不用 0 冒充。
 */
function describeTrendSegment(
  key: string,
  label: string,
  delta: TrendDeltaLike,
  options: { upIsGood: boolean; digits: number; suffix?: string; scale?: number }
): TrendSegment {
  const value = delta?.delta;
  if (value == null || !Number.isFinite(value)) {
    return { key, label, tone: 'missing', arrow: '', text: '—' };
  }
  const scaled = Number((value * (options.scale ?? 1)).toFixed(options.digits));
  const text = formatSignedDelta(scaled, options.digits, options.suffix ?? '');
  if (scaled === 0) return { key, label, tone: 'flat', arrow: '', text };
  const up = scaled > 0;
  const good = up === options.upIsGood;
  return { key, label, tone: good ? 'good' : 'bad', arrow: up ? '▲' : '▼', text };
}

function MetricCard({
  testId,
  label,
  value,
  hint,
  tone = 'text-[var(--ef-ink)]',
  trendWindowHours,
  trends,
}: {
  testId: string;
  label: string;
  value: string;
  hint: string;
  tone?: string;
  trendWindowHours?: number;
  trends?: TrendSegment[];
}) {
  return (
    <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)]">
      <p className="text-[11px] font-medium text-[var(--ef-ink-muted)]">{label}</p>
      <p
        data-testid={testId}
        className={`mt-1.5 font-mono-tabular text-2xl font-semibold tracking-tight ${tone}`}
      >
        {value}
      </p>
      <p className="mt-1 text-[11px] leading-4 text-[var(--ef-ink-muted)]">{hint}</p>
      {trends && trends.length > 0 && (
        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] leading-4">
          <span className="text-[var(--ef-ink-muted)]">
            较前 {trendWindowHours ?? WINDOW_HOURS} 小时
          </span>
          {trends.map((segment) => (
            <span key={segment.key} className="inline-flex items-center gap-1">
              {segment.label && (
                <span className="text-[var(--ef-ink-muted)]">{segment.label}</span>
              )}
              <span
                data-testid={`intel-trend-${segment.key}`}
                className={`font-mono-tabular font-semibold ${TREND_TONES[segment.tone]}`}
              >
                {segment.arrow ? `${segment.arrow} ` : ''}
                {segment.text}
              </span>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function RiskChip({ label, value }: { label: string; value: string }) {
  const numeric = Number(value);
  const flagged = Number.isFinite(numeric) && numeric > 0;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
        flagged
          ? 'border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)]'
          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]'
      }`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${flagged ? 'bg-[#DC2626]' : 'bg-[var(--ef-ink-subtle)]'}`}
        aria-hidden="true"
      />
      {label}
      <strong
        className={`font-mono-tabular font-semibold ${
          flagged ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-secondary)]'
        }`}
      >
        {value}
      </strong>
    </span>
  );
}

const SUGGESTION_RULE_LABELS: Record<string, string> = {
  commerce_not_connected: '经营数据接入',
  cost_not_configured: '成本档案补全',
  qa_retry_available: '质检失败可重试',
  collection_failed: '采集任务中断',
  listing_unknown: '上架回执待核对',
  listing_stale_frozen: '上架审批超期',
  listing_approval_expired: '上架批准已过期',
  missing_source_image: '缺少货源底图',
};

function SuggestionRow({
  suggestion,
  busy,
  disabled,
  onApply,
  onOpenRelease,
  onManualJump,
}: {
  suggestion: Suggestion;
  busy: boolean;
  disabled: boolean;
  onApply: (suggestion: Suggestion) => void;
  onOpenRelease: (kind: CommerceReleaseKind, id: string) => void;
  onManualJump?: (rule: string) => void;
}) {
  const meta = severityMeta(suggestion.severity);
  const canApply = Boolean(suggestion.action);
  const impact = asText(suggestion.impact);
  const target = releaseTarget(suggestion.evidence);
  const jumpLabel =
    suggestion.rule === 'commerce_not_connected'
      ? '去经营测算'
      : suggestion.rule === 'cost_not_configured'
      ? '去录成本'
      : suggestion.rule === 'missing_source_image'
      ? '去批量矩阵'
      : null;
  return (
    <article
      data-severity={suggestion.severity}
      className={`rounded-xl border bg-[var(--ef-surface-subtle)] p-3.5 ${meta.card}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid={`intel-severity-${suggestion.severity}`}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium ${meta.badge}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden="true" />
              {meta.label}优先级
            </span>
            <span
              title={suggestion.rule}
              className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] text-[var(--ef-ink-muted)]"
            >
              {SUGGESTION_RULE_LABELS[suggestion.rule] ?? suggestion.rule}
            </span>
          </div>
          <h3 className="mt-1.5 text-xs font-semibold text-[var(--ef-ink)]">{suggestion.title}</h3>
          {target && <p className="mt-1 break-words font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">{target.context}</p>}
          {suggestion.detail && (
            <p className="mt-1 text-[11px] leading-5 text-[var(--ef-ink-secondary)]">
              {suggestion.detail
                .replace(/sales_snapshot/g, '销售快照')
                .replace(/inventory_snapshot/g, '库存快照')}
            </p>
          )}
          {impact && (
            <p className="mt-1.5 text-[10px] leading-4 text-[var(--ef-ink-muted)]">影响：{impact}</p>
          )}
        </div>
        {canApply ? (
          <button
            type="button"
            onClick={() => onApply(suggestion)}
            disabled={disabled}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-wait disabled:opacity-50"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {busy ? '执行中…' : '执行'}
          </button>
        ) : target ? (
          <button type="button" onClick={() => onOpenRelease(target.kind, target.id)}
            aria-label={`查看申请 ${target.label} ${target.context}`}
            className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] focus-visible:outline focus-visible:outline-[var(--ef-accent)]">
            查看申请 <ChevronRight className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            {jumpLabel && onManualJump && (
              <button
                type="button"
                onClick={() => onManualJump(suggestion.rule)}
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
              >
                {jumpLabel}
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
            <span
              className="inline-flex h-8 shrink-0 items-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 text-[11px] text-[var(--ef-ink-muted)]"
              title="该建议需要人工判断，系统不会自动执行"
            >
              需人工
            </span>
          </div>
        )}
      </div>
    </article>
  );
}

function EffectSummary({ effect, error }: { effect: EffectReport | null; error: string }) {
  const totals = effect?.totals;
  const applies = totals?.applies ?? 0;
  return (
    <section className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">
            执行效果（近 {EFFECT_DAYS} 天）
          </h2>
        </div>
        <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
          {effect == null ? '—' : `${applies} 次执行`}
        </span>
      </div>
      {error ? (
        <p
          data-testid="intel-effect-error"
          className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2.5 text-[11px] text-[var(--ef-blocked)]"
        >
          效果数据加载失败：{error}
        </p>
      ) : effect == null ? (
        <p className="mt-3 rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-8 text-center text-xs text-[var(--ef-ink-muted)]">
          正在统计执行效果…
        </p>
      ) : applies === 0 ? (
        <p
          data-testid="intel-effect-empty"
          className="mt-3 rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-8 text-center text-xs text-[var(--ef-ink-muted)]"
        >
          还没有执行记录，执行建议后这里会出现回收率
        </p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2.5 lg:grid-cols-3">
            <MetricCard
              testId="intel-effect-tasks"
              label="任务重试次数"
              value={formatCount(totals?.tasks)}
              hint={`近 ${effect.window_days ?? EFFECT_DAYS} 天共 ${applies} 次执行`}
            />
            <MetricCard
              testId="intel-effect-recovered"
              label="恢复成功"
              value={formatCount(totals?.recovered)}
              hint={`失败 ${formatCount(totals?.failed)} · 进行中 ${formatCount(
                totals?.in_flight
              )}`}
              tone="text-[#16A34A] dark:text-[#86EFAC]"
            />
            <MetricCard
              testId="intel-effect-rate"
              label="回收率"
              value={formatPercent(totals?.recovery_rate)}
              hint={`结果未确认 ${formatCount(totals?.unknown)}`}
              tone="text-[var(--ef-ink)]"
            />
          </div>
          <div className="mt-3 space-y-1.5">
            {Object.entries(effect.by_rule ?? {}).map(([rule, bucket]) => (
              <div
                key={rule}
                data-testid={`intel-effect-rule-${rule}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px]"
              >
                <span className="font-medium text-[var(--ef-ink)]">{ruleLabel(rule)}</span>
                <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  执行 {formatCount(bucket?.applies)} 次
                </span>
                <span className="font-mono-tabular text-[10px] font-medium text-[var(--ef-ink)]">
                  回收率 {formatPercent(bucket?.recovery_rate)}
                </span>
                <p className="w-full font-mono-tabular leading-5 text-[var(--ef-ink-muted)]">
                  恢复 {formatCount(bucket?.recovered)} · 失败 {formatCount(bucket?.failed)} · 未确认 {formatCount(bucket?.unknown)} · 进行中 {formatCount(bucket?.in_flight)}
                </p>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function ReadinessBar({
  readiness,
  error,
}: {
  readiness: ReadinessReport | null;
  error: string;
}) {
  const [expanded, setExpanded] = useState(false);

  if (error) {
    return (
      <div
        data-testid="intel-readiness-error"
        className="flex items-center gap-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2.5 text-[11px] text-[var(--ef-blocked)]"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        配置状态加载失败：{error}
      </div>
    );
  }
  if (readiness == null) {
    return (
      <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2 text-[11px] text-[var(--ef-ink-muted)]">
        正在检查能力配置…
      </div>
    );
  }

  const blocked = Array.isArray(readiness.blocked) ? readiness.blocked : [];
  const blockedCount = readiness.blocked_count ?? blocked.length;
  if (blockedCount === 0) {
    return (
      <div
        data-testid="intel-readiness-ok"
        className="flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2 text-[11px] text-[var(--ef-ink-secondary)]"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#16A34A]" aria-hidden="true" />
        全部能力已配置
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)]">
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        data-testid="intel-readiness-toggle"
        className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3.5 py-2.5 text-left text-[11px] text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#DC2626]" aria-hidden="true" />
        <span className="font-semibold">待配置 {blockedCount} 项</span>
        <span className="min-w-0 flex-1 truncate text-[var(--ef-ink-muted)]">
          {blocked.slice(0, 3).map((item) => item.title).join('、')}
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
        )}
      </button>
      {expanded && (
        <div className="space-y-2.5 border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
          {blocked.map((item) => (
            <div key={item.id} data-testid={`intel-readiness-item-${item.id}`}>
              <p className="text-[11px] font-medium text-[var(--ef-ink)]">{item.title}</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {(item.env ?? []).map((name) => (
                  <code
                    key={name}
                    className="rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]"
                  >
                    {name}
                  </code>
                ))}
              </div>
              <p className="mt-1 text-[10px] leading-4 text-[var(--ef-ink-muted)]">
                现在的影响：{item.effect}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AgentToolPlaneBar({
  tools,
  error,
}: {
  tools: AgentToolDescriptor[] | null;
  error: string;
}) {
  const [expanded, setExpanded] = useState(false);

  if (error) {
    return (
      <div
        data-testid="intel-mcp-tools-error"
        className="flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2 text-[11px] text-[var(--ef-ink-muted)]"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--ef-blocked)]" aria-hidden="true" />
        MCP / Agent 工具目录加载失败：{error}
      </div>
    );
  }
  if (tools == null) {
    return (
      <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2 text-[11px] text-[var(--ef-ink-muted)]">
        正在加载 MCP / Agent 只读工具目录…
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)]">
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        data-testid="intel-mcp-tools-toggle"
        className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3.5 py-2.5 text-left text-[11px] text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
      >
        <Zap className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink)]" aria-hidden="true" />
        <span className="font-semibold text-[var(--ef-ink)]">MCP / Agent 工具面</span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#2563EB]" aria-hidden="true" />
          {tools.length} 个只读工具
        </span>
        <span className="min-w-0 flex-1 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          POST /api/mcp · GET /api/agent/tools
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
        )}
      </button>
      {expanded && (
        <div
          data-testid="intel-mcp-tools-list"
          className="grid gap-2 border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5 sm:grid-cols-2"
        >
          {tools.map((tool) => (
            <div
              key={tool.name}
              className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <code className="font-mono-tabular text-[10px] font-semibold text-[var(--ef-accent)]">
                  {tool.name}
                </code>
                <span className="text-[11px] font-medium text-[var(--ef-ink)]">{tool.title}</span>
                <span className="ml-auto rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[9px] text-[var(--ef-ink-muted)]">
                  {tool.required_role}
                </span>
                {tool.readonly && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[9px] text-[var(--ef-ink-secondary)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" aria-hidden="true" />
                    只读
                  </span>
                )}
              </div>
              <p className="mt-1 text-[10px] leading-4 text-[var(--ef-ink-muted)]">
                {tool.description}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const SNAPSHOT_LABELS: Record<string, string> = {
  sales_snapshot: '销售快照',
  inventory_snapshot: '库存快照',
  sales_snapshot_source_ref: '销售快照的来源编号',
  inventory_snapshot_source_ref: '库存快照的来源编号',
  sales_snapshot_gateway_scope: '销售快照的店铺核验记录',
  inventory_snapshot_gateway_scope: '库存快照的店铺核验记录',
  commerce_snapshot_observed_at_invalid: '有效的快照采集时间和时区',
  commerce_snapshot_observed_at_future: '早于接收时间的快照采集记录',
  sales_snapshot_period_invalid: '有效的销售观察期',
  sales_snapshot_period_after_observation: '在采集时已结束的销售观察期',
  snapshot_store_mismatch: '同一店铺的销售和库存快照',
  snapshot_sku_namespace_mismatch: '使用同一商品标识的销售和库存快照',
};

function formatCommerceNumber(value: string | number | null | undefined): string {
  if (value == null || value === '') return '—';
  return String(value);
}

function CommerceStat({ testId, label, value }: { testId: string; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
      <p className="text-[11px] text-[var(--ef-ink-muted)]">{label}</p>
      <p
        data-testid={testId}
        className="mt-1 font-mono-tabular text-lg font-semibold text-[var(--ef-ink)]"
      >
        {value}
      </p>
    </div>
  );
}

function CommerceCard({ commerce }: { commerce: BriefCommerce }) {
  const totals = commerce.totals;
  const currency = commerce.currency || '';
  const netRevenue = formatCommerceNumber(totals?.net_revenue);
  const netRevenueText =
    netRevenue === '—' ? '—' : `${netRevenue}${currency ? ` ${currency}` : ''}`;
  const missingLabels = (commerce.missing ?? []).map(
    (key) => SNAPSHOT_LABELS[key] ?? key
  );
  const isReady = commerce.status === 'READY';

  return (
    <section
      data-testid="intel-commerce-card"
      className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">经营</h2>
          {commerce.store && (
            <span className="min-w-0 break-all font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
              {commerce.store.platform} · {commerce.store.store_ref}
            </span>
          )}
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
          <span
            className={`h-1.5 w-1.5 rounded-full ${isReady ? 'bg-[#16A34A]' : 'bg-[var(--ef-ink-muted)]'}`}
            aria-hidden="true"
          />
          {isReady ? '数据就绪' : '未就绪'}
        </span>
      </div>
      {isReady ? (
        <div className="mt-3 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
            <p className="text-[11px] text-[var(--ef-ink-muted)]">净销售</p>
            <p
              data-testid="intel-commerce-net-revenue"
              className="mt-1 font-mono-tabular text-lg font-semibold text-[var(--ef-ink)]"
            >
              {netRevenueText}
            </p>
          </div>
          <CommerceStat
            testId="intel-commerce-out-of-stock"
            label="缺货"
            value={formatCount(commerce.out_of_stock)}
          />
          <CommerceStat
            testId="intel-commerce-low-cover"
            label="低覆盖"
            value={formatCount(commerce.low_cover)}
          />
          <CommerceStat
            testId="intel-commerce-incomplete"
            label="数据不全"
            value={formatCount(commerce.incomplete)}
          />
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {missingLabels.length > 0 && (
            <div
              data-testid="intel-commerce-hold"
              className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5 text-[11px] leading-5 text-[var(--ef-ink)]"
            >
              <p className="font-semibold">经营数据未接入</p>
              <p className="mt-1 text-[10px] text-[var(--ef-ink-muted)]">
                缺少：{missingLabels.join('、')}
              </p>
            </div>
          )}
          {commerce.stale && (
            <div
              data-testid="intel-commerce-stale"
              className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5 text-[11px] leading-5 text-[var(--ef-ink)]"
            >
              销售/库存快照已过期，请先只读采集最新数据。
            </div>
          )}
          {missingLabels.length === 0 && !commerce.stale && (
            <div
              data-testid="intel-commerce-hold"
              className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5 text-[11px] leading-5 text-[var(--ef-ink)]"
            >
              <p className="font-semibold">经营数据未接入</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

const COST_FIELD_LABELS: Record<string, string> = {
  currency: '币种',
  price: '售价',
  purchase_cost: '采购成本',
  domestic_shipping: '国内运费',
  packaging: '包装成本',
  fulfillment_cost: '履约成本',
  electronic_fee: '电子交易费',
  commission_rate: '平台佣金率',
  payment_rate: '支付费率',
  return_rate: '退货损耗率',
  ad_rate: '广告费率',
};

const COST_CSV_MESSAGES: Record<string, string> = {
  csv_currency_change_requires_amounts: '更改币种时，请一并填写档案已有的全部金额项',
  csv_duplicate_columns: 'CSV 表头有重复列，请保留一列后重试',
  csv_duplicate_sku: 'CSV 中同一 SKU 填写了多行，请合并后重试',
  csv_missing_sku_code: '请填写 SKU 编号',
  sku_not_found: '当前工作区找不到该 SKU',
  sku_code_ambiguous: '当前工作区有多个同编号 SKU，请分别打开对应的成本档案编辑',
};

function costCsvMessage(error: string): string {
  const field = error.startsWith('invalid_') ? COST_FIELD_LABELS[error.slice(8)] : undefined;
  return COST_CSV_MESSAGES[error] ?? (field ? `${field}格式或数值不符合要求` : error);
}

const COST_CURRENCIES = ['EUR', 'USD', 'CNY', 'RUB'];
const COST_MONEY_FIELDS = [
  'price',
  'purchase_cost',
  'domestic_shipping',
  'packaging',
  'fulfillment_cost',
  'electronic_fee',
] as const;
const COST_RATE_FIELDS = [
  'commission_rate',
  'payment_rate',
  'return_rate',
  'ad_rate',
] as const;
const COST_FIELD_ORDER = ['currency', ...COST_MONEY_FIELDS, ...COST_RATE_FIELDS];

type CostForm = Record<string, string>;

function costProfileToForm(profile: SkuCostProfile | null | undefined): CostForm {
  const form: CostForm = {};
  if (!profile) return form;
  for (const key of COST_FIELD_ORDER) {
    const value = profile[key as keyof SkuCostProfile];
    if (value != null && value !== '') form[key] = String(value);
  }
  return form;
}

function costMissingLabels(missing: string[] | undefined): string[] {
  return (missing ?? []).map((key) => COST_FIELD_LABELS[key] ?? key);
}

function costStatusMeta(item: SkuCostItem): { label: string; dot: string } {
  if (!item.economics) {
    return {
      label: '未填',
      dot: 'bg-[var(--ef-ink-subtle)]',
    };
  }
  if (item.economics.status === 'CALCULATED') {
    return {
      label: '已测算',
      dot: 'bg-[#16A34A]',
    };
  }
  if (item.economics.status === 'INVALID') {
    return {
      label: '数值非法',
      dot: 'bg-[#DC2626]',
    };
  }
  return {
    label: '缺参数',
    dot: 'bg-[#2563EB]',
  };
}

function costPriceText(item: SkuCostItem): string {
  const price = item.economics?.price ?? item.cost_profile?.price;
  if (price == null) return '—';
  const currency = item.economics?.currency ?? item.cost_profile?.currency ?? '';
  return `${price}${currency ? ` ${currency}` : ''}`;
}

/** 毛利率语义色：负红、低于 15% 偏薄、其余绿。 */
function costRateView(item: SkuCostItem): { text: string; tone: string } {
  const rate = item.economics?.contribution_rate;
  if (item.economics?.status !== 'CALCULATED' || rate == null || !Number.isFinite(rate)) {
    return { text: '—', tone: 'text-[var(--ef-ink-muted)]' };
  }
  const text = `${(rate * 100).toFixed(1)}%`;
  if (rate < 0) return { text, tone: 'text-[#DC2626] dark:text-[#FCA5A5]' };
  if (rate < 0.15) return { text, tone: 'text-[var(--ef-ink-secondary)] dark:text-[#FCD34D]' };
  return { text, tone: 'text-[#16A34A] dark:text-[#86EFAC]' };
}

/** 浏览器有 File.text()（jsdom 没有），统一兜底到 FileReader。 */
function readCsvFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('读取 CSV 文件失败'));
    reader.readAsText(file);
  });
}

function SkuCostSection({
  items,
  error,
  onItemChange,
  onReload,
}: {
  items: SkuCostItem[] | null;
  error: string;
  onItemChange: (item: SkuCostItem) => void;
  onReload: () => void;
}) {
  const [expandedId, setExpandedId] = useState('');
  const [form, setForm] = useState<CostForm>({});
  const [savingId, setSavingId] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [saveError, setSaveError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [fileError, setFileError] = useState('');
  const [importResult, setImportResult] = useState<SkuCostImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const updateForm = (key: string, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const toggleRow = (item: SkuCostItem) => {
    setSaveError('');
    if (expandedId === item.sku_id) {
      setExpandedId('');
      return;
    }
    setExpandedId(item.sku_id);
    setForm(costProfileToForm(item.cost_profile));
  };

  const save = async (item: SkuCostItem) => {
    const payload: SkuCostProfile = {};
    const mutable = payload as Record<string, string | number>;
    for (const key of COST_FIELD_ORDER) {
      const raw = (form[key] ?? '').trim();
      if (!raw) continue;
      if (key === 'currency') {
        mutable.currency = raw;
        continue;
      }
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        setSaveError(`${COST_FIELD_LABELS[key]} 不是合法数字`);
        return;
      }
      mutable[key] = value;
    }
    setSavingId(item.sku_id);
    setSaveError('');
    try {
      const updated = await saveSkuCost(item.sku_id, payload);
      onItemChange(updated);
      setForm(costProfileToForm(updated.cost_profile));
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setSavingId('');
    }
  };

  const clear = async (item: SkuCostItem) => {
    const confirmed =
      typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(`清除 ${item.sku_code} 的成本档案？清除后毛利会回到「未填」。`)
        : true;
    if (!confirmed) return;
    setDeletingId(item.sku_id);
    setSaveError('');
    try {
      await deleteSkuCost(item.sku_id);
      onItemChange({ ...item, cost_profile: null, economics: null });
      setForm({});
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : '清除失败');
    } finally {
      setDeletingId('');
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    setFileError('');
    setImportResult(null);
    try {
      const csvText = await exportSkuCostsCsv();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
      const objectUrl =
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(blob)
          : '';
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = 'sku-costs.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    } catch (reason) {
      setFileError(reason instanceof Error ? reason.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const pickCsvFile = () => {
    setFileError('');
    fileInputRef.current?.click();
  };

  const importCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setImporting(true);
    setFileError('');
    setImportResult(null);
    try {
      const csv = await readCsvFileText(file);
      const result = await importSkuCostsCsv(csv);
      setImportResult(result);
      onReload();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '导入失败';
      setFileError(costCsvMessage(message));
    } finally {
      setImporting(false);
    }
  };

  const fileBusy = exporting || importing;
  const importFailures = (importResult?.rows ?? []).filter((row) => !row.ok);

  return (
    <section
      id="intel-cost-profiles-section"
      className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CircleDollarSign className="h-4 w-4 shrink-0 text-[var(--ef-ink)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">成本档案</h2>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span className="mr-1 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
            {items == null ? '—' : `${items.length} 个 SKU`}
          </span>
          <button
            type="button"
            data-testid="intel-cost-export"
            onClick={() => void exportCsv()}
            disabled={fileBusy}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:cursor-wait disabled:opacity-50"
          >
            {exporting ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : null}
            {exporting ? '导出中…' : '导出 CSV'}
          </button>
          <button
            type="button"
            data-testid="intel-cost-import"
            onClick={pickCsvFile}
            disabled={fileBusy}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:cursor-wait disabled:opacity-50"
          >
            {importing ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : null}
            {importing ? '导入中…' : '导入 CSV'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            aria-label="选择成本 CSV 文件"
            className="hidden"
            onChange={(event) => void importCsv(event)}
          />
        </div>
      </div>

      {fileError && (
        <p
          data-testid="intel-cost-file-error"
          role="alert"
          className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2.5 text-[11px] text-[var(--ef-blocked)]"
        >
          {fileError}
        </p>
      )}

      {importResult && (
        <div
          data-testid="intel-cost-import-result"
          className="mt-3 rounded-xl border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-3.5 py-2.5 text-[11px] leading-5 text-[var(--ef-verified)]"
        >
          <p className="font-semibold">
            已应用 {importResult.applied} / 共 {importResult.total} 行
            {!!importResult.skipped && `，${importResult.skipped} 行无变更`}
          </p>
          {importFailures.length > 0 && (
            <ul aria-label="导入失败的行" tabIndex={importFailures.length > 3 ? 0 : undefined}
              className="mt-1 max-h-36 space-y-1 overflow-y-auto break-words text-[11px] text-[var(--ef-blocked)]">
              {importFailures.map((row) => (
                <li key={`${row.line}-${row.sku_code}`}>
                  第 {row.line} 行 {row.sku_code} · {costCsvMessage(row.error ?? '未知错误')}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {error ? (
        <p
          data-testid="intel-cost-error"
          role="alert"
          className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2.5 text-[11px] text-[var(--ef-blocked)]"
        >
          成本档案加载失败：{error}
        </p>
      ) : items == null ? (
        <p className="mt-3 rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-8 text-center text-xs text-[var(--ef-ink-muted)]">
          正在读取成本档案…
        </p>
      ) : items.length === 0 ? (
        <p
          data-testid="intel-cost-empty"
          className="mt-3 rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-8 text-center text-xs text-[var(--ef-ink-muted)]"
        >
          还没有 SKU 或成本档案。
        </p>
      ) : (
        <div className="mt-3 overflow-auto rounded-xl border border-[var(--ef-border)]">
          <table className="w-full min-w-[720px] text-left text-[11px]">
            <thead className="bg-[var(--ef-surface-subtle)] text-[10px] uppercase tracking-wider text-[var(--ef-ink-muted)]">
              <tr>
                <th className="px-3 py-2.5 font-medium">SKU 编码</th>
                <th className="px-3 py-2.5 font-medium">商品名</th>
                <th className="px-3 py-2.5 text-right font-medium">售价</th>
                <th className="px-3 py-2.5 text-right font-medium">贡献毛利率</th>
                <th className="px-3 py-2.5 font-medium">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ef-divider)]">
              {items.map((item) => {
                const meta = costStatusMeta(item);
                const rate = costRateView(item);
                const missing = costMissingLabels(item.economics?.missing);
                const expanded = expandedId === item.sku_id;
                return (
                  <Fragment key={item.sku_id}>
                    <tr
                      data-testid={`intel-cost-row-${item.sku_id}`}
                      data-expanded={expanded}
                      onClick={() => toggleRow(item)}
                      className="cursor-pointer text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                    >
                      <td className="px-3 py-2.5 font-mono-tabular font-medium text-[var(--ef-ink)]">
                        {item.sku_code}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--ef-ink)]">{item.product_name}</td>
                      <td
                        data-testid={`intel-cost-price-${item.sku_id}`}
                        className="px-3 py-2.5 text-right font-mono-tabular"
                      >
                        {costPriceText(item)}
                      </td>
                      <td
                        data-testid={`intel-cost-rate-${item.sku_id}`}
                        className={`px-3 py-2.5 text-right font-mono-tabular font-semibold ${rate.tone}`}
                      >
                        {rate.text}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span
                              data-testid={`intel-cost-status-${item.sku_id}`}
                              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]"
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden="true" />
                              {meta.label}
                            </span>
                            {missing.length > 0 && (
                              <span className="mt-0.5 block text-[10px] leading-4 text-[var(--ef-ink-muted)]">
                                缺少：{missing.join('、')}
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                            {expanded ? '收起' : item.cost_profile ? '编辑成本' : '录入成本'}
                          </span>
                        </div>
                      </td>
                    </tr>
                    {expanded && (
                      <tr>
                        <td colSpan={5} className="bg-[var(--ef-surface-subtle)] px-3.5 py-3">
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              void save(item);
                            }}
                          >
                            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                              <label className="block">
                                <span className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                                  币种
                                </span>
                                <select
                                  aria-label="币种"
                                  value={form.currency ?? ''}
                                  onChange={(event) => updateForm('currency', event.target.value)}
                                  className="h-8 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 text-[11px] text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
                                >
                                  <option value="">不填</option>
                                  {COST_CURRENCIES.map((code) => (
                                    <option key={code} value={code}>
                                      {code}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {[...COST_MONEY_FIELDS, ...COST_RATE_FIELDS].map((key) => (
                                <label key={key} className="block">
                                  <span className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                                    {COST_FIELD_LABELS[key]}
                                  </span>
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    max={
                                      (COST_RATE_FIELDS as readonly string[]).includes(key)
                                        ? '1'
                                        : undefined
                                    }
                                    aria-label={COST_FIELD_LABELS[key]}
                                    value={form[key] ?? ''}
                                    onChange={(event) => updateForm(key, event.target.value)}
                                    placeholder="留空不填"
                                    className="h-8 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 font-mono-tabular text-[11px] text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                                  />
                                </label>
                              ))}
                            </div>
                            {saveError && (
                              <p
                                data-testid="intel-cost-save-error"
                                role="alert"
                                className="mt-2.5 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] text-[var(--ef-blocked)]"
                              >
                                {saveError}
                              </p>
                            )}
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <button
                                type="submit"
                                disabled={savingId === item.sku_id}
                                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-wait disabled:opacity-60"
                              >
                                {savingId === item.sku_id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : null}
                                {savingId === item.sku_id ? '保存中…' : '保存成本'}
                              </button>
                              {item.cost_profile && (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void clear(item);
                                  }}
                                  disabled={deletingId === item.sku_id}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)] disabled:cursor-wait disabled:opacity-50"
                                >
                                  {deletingId === item.sku_id ? '清除中…' : '清除档案'}
                                </button>
                              )}
                            </div>
                          </form>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

type PushFeedback = {
  tone: 'success' | 'muted' | 'error';
  text: string;
  awaitingRefresh?: boolean;
};

const RESTORED_REPORT_NOTICE = '恢复的日报已停发，请重新生成日报';

const DELIVERY_REASONS: Record<string, string> = {
  intel_digest_webhook_not_configured: '未配置推送渠道',
  intel_digest_webhook_invalid: '推送渠道地址无效',
  intel_digest_webhook_https_required: '推送渠道须配置有效的 HTTPS 地址',
  intel_digest_authorization_missing: '缺少渠道或发送授权记录',
  intel_digest_workspace_not_authorized: '此工作区未获发送授权',
  intel_digest_store_not_authorized: '日报中的店铺已不在当前授权范围，请重新生成日报',
  intel_digest_store_unverified: '无法核对历史日报中的店铺来源，请重新生成日报',
  intel_digest_delivery_paused: '日报推送已暂停',
  intel_digest_restored_report_held: RESTORED_REPORT_NOTICE,
  delivery_has_no_verified_receipt: '日报尚无已送达回执',
  receipt_missing_or_mismatched: '接收端未返回与本次推送匹配的回执',
  delivery_uncertain: '连接中断或超时',
  delivery_interrupted: '投递中断且未保存回执',
  delivery_not_confirmed: '接收端未确认送达',
  legacy_receipt_unverified: '历史记录缺少可核对的回执',
  recipient_rejected: '接收端明确拒绝',
};

/** 把后端 delivery 判定折叠成一行中文提示；失败时带 reason / http_status。 */
function describeDelivery(
  delivery: ReportDelivery | undefined,
  options: { successText: string; failurePrefix: string }
): PushFeedback {
  if (delivery?.status === 'sent') {
    return { tone: 'success', text: options.successText };
  }
  const reason = delivery?.reason && (DELIVERY_REASONS[delivery.reason] ?? delivery.reason);
  if (delivery?.status === 'skipped') {
    return { tone: 'muted', text: reason || '已跳过推送' };
  }
  if (delivery?.status === 'sending') {
    return { tone: 'muted', text: '已发起推送，等待接收回执。' };
  }
  if (delivery?.status === 'unknown') {
    return { tone: 'error', text: ['送达待核实', reason].filter(Boolean).join(' · ') };
  }
  const parts: string[] = [];
  if (reason) parts.push(reason);
  if (delivery?.http_status != null) parts.push(`HTTP ${delivery.http_status}`);
  if (!parts.length && delivery?.detail) parts.push(delivery.detail);
  return {
    tone: 'error',
    text: `${options.failurePrefix}：${parts.join(' · ') || '未知原因'}`,
  };
}

function ReportRow({
  report,
  expanded,
  busy,
  pushing,
  forceBusy,
  feedback,
  markdown,
  onToggle,
  onPush,
  onForcePush,
}: {
  report: ReportSummary;
  expanded: boolean;
  busy: boolean;
  pushing: boolean;
  forceBusy: boolean;
  feedback?: PushFeedback;
  markdown?: string;
  onToggle: (report: ReportSummary) => void;
  onPush: (report: ReportSummary) => void;
  onForcePush: (report: ReportSummary) => void;
}) {
  const restoreHeld = Boolean(report.restore_held_at);
  const holdStatusId = `intel-report-hold-${report.id}`;
  const result = feedback ?? (report.delivery && describeDelivery(report.delivery, {
    successText: '已送达',
    failurePrefix: '推送失败',
  }));
  const feedbackTone =
    result?.tone === 'success'
      ? 'text-[var(--ef-verified)]'
      : result?.tone === 'error'
      ? 'text-[var(--ef-blocked)]'
      : 'text-[var(--ef-ink-muted)]';
  const canForceResend = !restoreHeld && report.already_sent === true
    && Boolean(report.delivery?.delivery_id) && !result?.awaitingRefresh;
  const dispatchUncertain = report.delivery?.status === 'sending'
    || report.delivery?.status === 'unknown' || result?.awaitingRefresh;
  return (
    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
      <div className="flex items-center gap-1 pr-2">
        <button
          type="button"
          onClick={() => onToggle(report)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-[var(--ef-surface-hover)]"
        >
          <div className="min-w-0 flex-1">
            <p className="font-mono-tabular text-[11px] font-medium text-[var(--ef-ink)]">
              {formatDateTime(report.generated_at)} · 最近 {report.window_hours} 小时
            </p>
            <p className="mt-0.5 truncate text-[10px] text-[var(--ef-ink-muted)]">
              {formatReportSummary(report.summary) || '（无摘要）'}
            </p>
          </div>
          <span className="shrink-0 text-[10px] text-[var(--ef-ink-muted)]">
            {report.created_by || '系统'}
          </span>
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--ef-ink-muted)]" aria-hidden="true" />
          ) : expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          onClick={() => onPush(report)}
          disabled={pushing || forceBusy || dispatchUncertain || restoreHeld}
          aria-label={`推送日报 ${report.id}`}
          aria-describedby={restoreHeld ? holdStatusId : undefined}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)] disabled:cursor-wait disabled:opacity-50"
        >
          {pushing ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-3 w-3" aria-hidden="true" />
          )}
          {pushing ? '推送中…' : '推送'}
        </button>
      </div>
      {(result || restoreHeld) && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-2 text-[10px]">
          {result && (
            <span role="status" data-testid={`intel-push-feedback-${report.id}`} className={feedbackTone}>
              {result.text}
            </span>
          )}
          {restoreHeld && (
            <span id={holdStatusId} className="text-[var(--ef-ink-secondary)]">{RESTORED_REPORT_NOTICE}</span>
          )}
          {report.delivery?.receipt_id && (
            <span className="break-all font-mono-tabular text-[var(--ef-ink-muted)]">
              回执 {report.delivery.receipt_id}
              {report.delivery.channel_ref && ` · ${report.delivery.channel_ref}`}
            </span>
          )}
          {canForceResend && (
            <button
              type="button"
              onClick={() => onForcePush(report)}
              disabled={forceBusy || pushing}
              data-testid={`intel-force-resend-${report.id}`}
              className="inline-flex h-6 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 text-[10px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:cursor-wait disabled:opacity-50"
            >
              {forceBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
              )}
              {forceBusy ? '重发中…' : '强制重发'}
            </button>
          )}
        </div>
      )}
      {expanded && (
        <pre
          data-testid="intel-report-markdown"
          className="mx-3 mb-3 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 font-sans text-[11px] leading-5 text-[var(--ef-ink-secondary)]"
        >
          {markdown ?? '正在读取日报…'}
        </pre>
      )}
    </div>
  );
}

export function OpsIntelPanel() {
  const openCommerceRelease = useWorkbenchStore((state) => state.openCommerceRelease);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [reports, setReports] = useState<ReportSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [expandedReportId, setExpandedReportId] = useState('');
  const [reportMarkdown, setReportMarkdown] = useState<Record<string, string>>({});
  const [reportBusyId, setReportBusyId] = useState('');
  const [creatingReport, setCreatingReport] = useState(false);
  const [effect, setEffect] = useState<EffectReport | null>(null);
  const [effectError, setEffectError] = useState('');
  const [pushingReportId, setPushingReportId] = useState('');
  const [forcingReportId, setForcingReportId] = useState('');
  const [pushFeedback, setPushFeedback] = useState<Record<string, PushFeedback>>({});
  const [readiness, setReadiness] = useState<ReadinessReport | null>(null);
  const [readinessError, setReadinessError] = useState('');
  const [agentTools, setAgentTools] = useState<AgentToolDescriptor[] | null>(null);
  const [agentToolsError, setAgentToolsError] = useState('');
  const [costItems, setCostItems] = useState<SkuCostItem[] | null>(null);
  const [costError, setCostError] = useState('');

  const loadEffect = useCallback(async () => {
    try {
      setEffect(await fetchEffect(EFFECT_DAYS, EFFECT_LIMIT));
      setEffectError('');
    } catch (reason) {
      setEffectError(reason instanceof Error ? reason.message : '未知错误');
    }
  }, []);

  const loadReadiness = useCallback(async () => {
    try {
      setReadiness(await fetchReadiness());
      setReadinessError('');
    } catch (reason) {
      setReadinessError(reason instanceof Error ? reason.message : '未知错误');
    }
  }, []);

  const loadAgentTools = useCallback(async () => {
    try {
      const data = await fetchAgentTools();
      setAgentTools(Array.isArray(data?.tools) ? data.tools : []);
      setAgentToolsError('');
    } catch (reason) {
      setAgentToolsError(reason instanceof Error ? reason.message : '未知错误');
    }
  }, []);

  const loadSkuCosts = useCallback(async () => {
    try {
      const data = await listSkuCosts();
      setCostItems(Array.isArray(data?.items) ? data.items : []);
      setCostError('');
    } catch (reason) {
      setCostError(reason instanceof Error ? reason.message : '未知错误');
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    // 效果统计 / 配置就绪 / 工具目录 / 成本档案与简报并行请求；它们失败只影响自己的区块，不阻塞首屏。
    const effectPromise = loadEffect();
    const readinessPromise = loadReadiness();
    const agentToolsPromise = loadAgentTools();
    const costPromise = loadSkuCosts();
    try {
      const [nextBrief, suggestionList, reportList] = await Promise.all([
        fetchBrief(WINDOW_HOURS),
        fetchSuggestions(WINDOW_HOURS),
        fetchReports(REPORT_PAGE_SIZE),
      ]);
      setBrief(nextBrief);
      setSuggestions(Array.isArray(suggestionList?.items) ? suggestionList.items : null);
      setReports(Array.isArray(reportList?.items) ? reportList.items : null);
      setPushFeedback({});
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '运营简报加载失败');
    } finally {
      setLoading(false);
    }
    await Promise.all([effectPromise, readinessPromise, agentToolsPromise, costPromise]);
  }, [loadAgentTools, loadEffect, loadReadiness, loadSkuCosts]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshAfterAction = useCallback(async () => {
    try {
      const [nextBrief, suggestionList] = await Promise.all([
        fetchBrief(WINDOW_HOURS),
        fetchSuggestions(WINDOW_HOURS),
      ]);
      setBrief(nextBrief);
      if (Array.isArray(suggestionList?.items)) setSuggestions(suggestionList.items);
      void loadEffect();
    } catch {
      // 刷新失败不覆盖已经展示的执行结果，下次手动刷新会纠正。
    }
  }, [loadEffect]);

  const runSuggestion = async (suggestion: Suggestion) => {
    if (!suggestion.action) return;
    setBusyId(suggestion.id);
    setNotice(null);
    try {
      const applied = await applySuggestion(suggestion.id, WINDOW_HOURS);
      const resultText = describeActionResult(applied.result);
      setNotice({
        type: 'success',
        text: `${actionLabel(applied.action?.type ?? suggestion.action.type)}执行成功${
          resultText ? `：${resultText}` : ''
        }${applied.audit_id ? `（审计号 ${applied.audit_id}）` : ''}`,
      });
      await refreshAfterAction();
    } catch (reason) {
      setNotice({
        type: 'error',
        text: reason instanceof Error ? reason.message : '执行建议失败',
      });
    } finally {
      setBusyId('');
    }
  };

  const toggleReport = async (report: ReportSummary) => {
    if (expandedReportId === report.id) {
      setExpandedReportId('');
      return;
    }
    setExpandedReportId(report.id);
    if (reportMarkdown[report.id] != null) return;
    setReportBusyId(report.id);
    try {
      const detail = await fetchReport(report.id);
      setReportMarkdown((current) => ({ ...current, [report.id]: detail.markdown ?? '' }));
    } catch (reason) {
      setReportMarkdown((current) => ({
        ...current,
        [report.id]: `日报读取失败：${reason instanceof Error ? reason.message : '未知错误'}`,
      }));
    } finally {
      setReportBusyId('');
    }
  };

  const sendReport = async (report: ReportSummary, force = false) => {
    if (force && !window.confirm('强制重发这份日报？已配置的渠道可能收到重复消息。')) return;
    const setPending = force ? setForcingReportId : setPushingReportId;
    setPending(report.id);
    try {
      const result = await pushReport(report.id, force, report.delivery?.delivery_id);
      if (result.delivery.delivery_id || !report.delivery?.delivery_id) {
        setReports((current) => current?.map((item) => item.id === report.id ? {
          ...item, delivery: result.delivery, already_sent: result.delivery.status === 'sent',
        } : item) ?? null);
      }
      const feedback = describeDelivery(result.delivery, {
        successText: force && !result.already_sent ? '已重新送达' : '已送达',
        failurePrefix: force ? '重发失败' : '推送失败',
      });
      setPushFeedback((current) => ({ ...current, [report.id]: feedback }));
    } catch (reason) {
      setPushFeedback((current) => ({
        ...current,
        [report.id]: {
          tone: 'error',
          text: `暂时无法确认送达，请刷新日报 · ${reason instanceof Error ? reason.message : '连接异常'}`,
          awaitingRefresh: true,
        },
      }));
    } finally {
      setPending('');
    }
  };

  const generateReport = async () => {
    setCreatingReport(true);
    setNotice(null);
    try {
      const created = await createReport(WINDOW_HOURS);
      setReports((current) => [
        {
          id: created.id,
          generated_at: created.generated_at,
          window_hours: created.window_hours ?? WINDOW_HOURS,
          created_by: '',
          summary: created.summary,
        },
        ...(current ?? []).filter((item) => item.id !== created.id),
      ]);
      setReportMarkdown((current) => ({ ...current, [created.id]: created.markdown ?? '' }));
      setExpandedReportId(created.id);
      setNotice({ type: 'success', text: '运营日报已生成' });
    } catch (reason) {
      setNotice({
        type: 'error',
        text: reason instanceof Error ? reason.message : '生成运营日报失败',
      });
    } finally {
      setCreatingReport(false);
    }
  };

  const suggestionCount = suggestions ? suggestions.length : undefined;
  const highCount = suggestions
    ? suggestions.filter((item) => item.severity === 'high').length
    : undefined;
  const trendWindowHours = brief?.trend?.window_hours ?? WINDOW_HOURS;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto bg-[var(--ef-bg)]">
      <div className="border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-base font-semibold tracking-tight text-[var(--ef-ink)]">
              运营智能
            </h1>
            <span className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--ef-ink-muted)]">
              最近 {WINDOW_HOURS} 小时
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                useWorkbenchStore.getState().openCopilot({
                  prompt: `帮我解读今日运营智能面板（近 ${WINDOW_HOURS} 小时完成 ${formatCount(brief?.throughput?.completed)}、质检通过率 ${formatPercent(brief?.throughput?.pass_rate)}、待处理建议 ${suggestionCount ?? 0} 条），列出最应优先落地的 3 项运营动作。`,
                })
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--ef-accent)]" aria-hidden="true" />
              AI 经营诊断
            </button>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              刷新
            </button>
            <button
              type="button"
              onClick={() => void generateReport()}
              disabled={creatingReport}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3.5 text-xs font-semibold text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-wait disabled:opacity-60"
            >
              {creatingReport ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              生成日报
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1480px] flex-1 space-y-5 p-4 sm:p-6">
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2.5 text-xs text-[var(--ef-blocked)]"
          >
            <span className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {error}
            </span>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-current/25 px-2.5 font-medium transition-opacity hover:opacity-80 disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              重试
            </button>
          </div>
        )}

        {loading ? (
          <div className="flex min-h-72 items-center justify-center rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-xs text-[var(--ef-ink-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--ef-ink)]" aria-hidden="true" />
            正在读取运营简报…
          </div>
        ) : brief ? (
          <>
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              <MetricCard
                testId="intel-metric-completed"
                label="完成数"
                value={formatCount(brief.throughput?.completed)}
                hint={`失败 ${formatCount(brief.throughput?.failed)} · 进行中 ${formatCount(
                  brief.throughput?.in_flight
                )}`}
                trendWindowHours={trendWindowHours}
                trends={[
                  describeTrendSegment('completed', '完成', brief.trend?.completed, {
                    upIsGood: true,
                    digits: 0,
                  }),
                  describeTrendSegment('failed', '失败', brief.trend?.failed, {
                    upIsGood: false,
                    digits: 0,
                  }),
                ]}
              />
              <MetricCard
                testId="intel-metric-pass-rate"
                label="质检通过率"
                value={formatPercent(brief.throughput?.pass_rate)}
                hint={`均分 ${formatScore(brief.throughput?.avg_score)} · 低于阈值 ${formatCount(
                  brief.quality?.below_threshold
                )}`}
                tone="text-[var(--ef-ink)]"
                trendWindowHours={trendWindowHours}
                trends={[
                  describeTrendSegment('pass_rate', '通过率', brief.trend?.pass_rate, {
                    upIsGood: true,
                    digits: 1,
                    suffix: '%',
                    scale: 100,
                  }),
                  describeTrendSegment('avg_score', '均分', brief.trend?.avg_score, {
                    upIsGood: true,
                    digits: 1,
                  }),
                ]}
              />
              <MetricCard
                testId="intel-metric-queue"
                label="队列积压"
                value={formatCount(brief.queue?.pending)}
                hint={`渲染中 ${formatCount(brief.queue?.rendering)} · 卡住 ${formatCount(
                  brief.queue?.stalled
                )}`}
                trendWindowHours={trendWindowHours}
                trends={[{ key: 'queue', tone: 'missing', arrow: '', text: '—' }]}
              />
              <MetricCard
                testId="intel-metric-suggestions"
                label="待处理建议"
                value={formatCount(suggestionCount)}
                hint={`高优先级 ${formatCount(highCount)}`}
                trendWindowHours={trendWindowHours}
                trends={[{ key: 'suggestions', tone: 'missing', arrow: '', text: '—' }]}
              />
            </div>

            <ReadinessBar readiness={readiness} error={readinessError} />

            <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2.5">
              <ShieldCheck className="mr-0.5 h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
              <RiskChip label="平台结果待核对" value={formatCount(brief.release?.unknown)} />
              <RiskChip label="长期冻结" value={formatCount(brief.release?.stale_frozen)} />
              <RiskChip label="批准已过期" value={formatCount(brief.release?.expired_approved)} />
              <RiskChip label="采集中断" value={formatCount(brief.collection?.stalled)} />
              <RiskChip
                label="缺货源图 SKU"
                value={formatCount(brief.data_gaps?.skus_without_source_images)}
              />
              <RiskChip
                label="未评分任务"
                value={formatCount(brief.data_gaps?.tasks_without_score)}
              />
              <span className="ml-auto font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                生成于 {formatDateTime(brief.generated_at)}
              </span>
            </div>

            <section className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-[var(--ef-ink)]">待处理建议</h2>
                </div>
                <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                  {suggestions == null ? '—' : `${suggestions.length} 条`}
                </span>
              </div>

              {notice && (
                <div
                  role={notice.type === 'error' ? 'alert' : 'status'}
                  className={`mt-3 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[11px] leading-5 ${
                    notice.type === 'error'
                      ? 'border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)]'
                      : 'border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] text-[var(--ef-verified)]'
                  }`}
                >
                  {notice.type === 'error' ? (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="break-words">{notice.text}</span>
                </div>
              )}

              <div className="mt-3 space-y-2.5">
                {suggestions == null ? (
                  <p className="rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-8 text-center text-xs text-[var(--ef-ink-muted)]">
                    建议数据暂不可用，请稍后刷新。
                  </p>
                ) : suggestions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-10 text-center">
                    <CheckCircle2
                      className="mx-auto h-6 w-6 text-[#16A34A]"
                      aria-hidden="true"
                    />
                    <p className="mt-2 text-xs font-medium text-[var(--ef-ink)]">
                      今天没有需要处理的事
                    </p>
                  </div>
                ) : (
                  suggestions.map((suggestion) => (
                    <SuggestionRow
                      key={suggestion.id}
                      suggestion={suggestion}
                      busy={busyId === suggestion.id}
                      disabled={Boolean(busyId)}
                      onApply={(item) => void runSuggestion(item)}
                      onOpenRelease={openCommerceRelease}
                      onManualJump={(rule) => {
                        if (rule === 'commerce_not_connected') {
                          useWorkbenchStore.getState().setActiveView('commerce');
                        } else if (rule === 'cost_not_configured') {
                          document
                            .getElementById('intel-cost-profiles-section')
                            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        } else if (rule === 'missing_source_image') {
                          useWorkbenchStore.getState().setActiveView('matrix');
                        }
                      }}
                    />
                  ))
                )}
              </div>
            </section>

            <EffectSummary effect={effect} error={effectError} />

            {brief.commerce ? <CommerceCard commerce={brief.commerce} /> : null}

            <SkuCostSection
              items={costItems}
              error={costError}
              onItemChange={(updated) => {
                setCostItems((current) =>
                  current
                    ? current.map((row) => (row.sku_id === updated.sku_id ? updated : row))
                    : current
                );
                void refreshAfterAction();
              }}
              onReload={() => {
                void loadSkuCosts();
                void refreshAfterAction();
              }}
            />

            <section className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-[var(--ef-ink)]">运营日报</h2>
                </div>
                <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                  {reports == null ? '—' : `${reports.length} 篇`}
                </span>
              </div>
              <div className="mt-3 space-y-2">
                {reports == null ? (
                  <p className="rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-8 text-center text-xs text-[var(--ef-ink-muted)]">
                    日报列表暂不可用，请稍后刷新。
                  </p>
                ) : reports.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[var(--ef-border-strong)] px-4 py-8 text-center text-xs text-[var(--ef-ink-muted)]">
                    还没有生成过运营日报。
                  </p>
                ) : (
                  reports.map((report) => (
                    <ReportRow
                      key={report.id}
                      report={report}
                      expanded={expandedReportId === report.id}
                      busy={reportBusyId === report.id}
                      pushing={pushingReportId === report.id}
                      forceBusy={forcingReportId === report.id}
                      feedback={pushFeedback[report.id]}
                      markdown={reportMarkdown[report.id]}
                      onToggle={(item) => void toggleReport(item)}
                      onPush={(item) => void sendReport(item)}
                      onForcePush={(item) => void sendReport(item, true)}
                    />
                  ))
                )}
              </div>
            </section>

            <AgentToolPlaneBar tools={agentTools} error={agentToolsError} />
          </>
        ) : null}
      </div>
    </div>
  );
}
