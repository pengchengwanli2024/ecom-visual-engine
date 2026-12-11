import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  Check,
  Clock,
  Eye,
  Lock,
  Play,
  Radar,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  approveAutonomousDecision,
  fetchAutonomousState,
  rejectAutonomousDecision,
  runAutonomousSweep,
  updateAutonomousPolicy,
} from '../../api/intel';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import type {
  AutonomousDecisionItem,
  AutonomousOpsState,
  AutonomyMode,
  CommercePlatform,
  ProactiveRoutinesConfig,
} from '../../types/workbench';
import { Badge, Button, EmptyState, SurfaceCard } from '../ui';

type PlatformFilter = 'all' | CommercePlatform;

const FIVE_PLATFORM_PILLS: ReadonlyArray<{ id: PlatformFilter; label: string }> = [
  { id: 'all', label: '全部平台' },
  { id: 'amazon', label: 'Amazon' },
  { id: 'tiktok', label: 'TikTok Shop' },
  { id: 'ozon', label: 'Ozon' },
  { id: 'mercadolibre', label: 'MercadoLibre 美客多' },
  { id: 'independent', label: 'Independent 独立站' },
];

const AUTONOMY_MODES: ReadonlyArray<{ id: AutonomyMode; label: string }> = [
  { id: 'manual', label: '人工确认' },
  { id: 'copilot_draft', label: 'AI 备单待批' },
  { id: 'autonomous_guarded', label: '护栏自主运行' },
];

interface RoutineCardDef {
  key: keyof ProactiveRoutinesConfig;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PROACTIVE_ROUTINES: ReadonlyArray<RoutineCardDef> = [
  { key: 'canvas_compliance_patrol', title: '画布 / 合规巡检', icon: ShieldCheck },
  { key: 'competitor_visual_watch', title: '每周电商竞品图追踪', icon: Eye },
  { key: 'campaign_calendar_prep', title: '每日营销节点筹备', icon: CalendarClock },
  { key: 'auto_memory_skill_evolution', title: '自动更新记忆 / 自进化技能', icon: Sparkles },
];

const DEFAULT_FALLBACK_STATE: AutonomousOpsState = {
  policy: {
    mode: 'copilot_draft',
    enabled_platforms: ['amazon', 'tiktok', 'ozon', 'mercadolibre', 'independent'],
    proactive_routines: {
      canvas_compliance_patrol: true,
      competitor_visual_watch: false,
      campaign_calendar_prep: false,
      auto_memory_skill_evolution: true,
    },
    guardrails: {
      min_margin_rate: 0.12,
      max_auto_retries_per_cycle: 5,
      auto_run_compliance: true,
      auto_prepare_restock_draft: true,
      auto_prepare_listing_draft: true,
      require_four_eyes_for_external_write: true,
    },
  },
  cycles: [],
  decisions: [],
  evolution_log: [],
};

function formatClockTime(iso?: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function relativeTimeLabel(iso?: string | null): string {
  if (!iso) return '尚未巡检';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '尚未巡检';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return '刚刚巡检';
  if (diffMin < 60) return `上次巡检 ${diffMin} 分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `上次巡检 ${diffHours} 小时前`;
  return `上次巡检 ${Math.floor(diffHours / 24)} 天前`;
}

function sweepIdempotencyKey(): string {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `sweep:${suffix}`;
}

export function AutonomousOpsPanel() {
  const currentUser = useWorkbenchStore((s) => s.currentUser);
  const setNotice = useWorkbenchStore((s) => s.setNotice);
  const pendingAutonomousSweep = useWorkbenchStore((s) => s.pendingAutonomousSweep);
  const setPendingAutonomousSweep = useWorkbenchStore((s) => s.setPendingAutonomousSweep);

  const [state, setState] = useState<AutonomousOpsState>(DEFAULT_FALLBACK_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('all');
  const [minMarginInput, setMinMarginInput] = useState('12');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [busyDecisionId, setBusyDecisionId] = useState<string | null>(null);

  const isAdmin = currentUser?.role === 'admin';
  const canSweep = currentUser?.role === 'admin' || currentUser?.role === 'editor' || !currentUser;
  const canReview = currentUser?.role !== 'viewer';

  const loadState = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await fetchAutonomousState();
      setState(next);
      setMinMarginInput(String(Math.round((next.policy.guardrails.min_margin_rate ?? 0.12) * 100)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '自主运营状态加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const handleUpdatePolicy = async (
    patch: Parameters<typeof updateAutonomousPolicy>[0],
    successText?: string
  ) => {
    setSavingPolicy(true);
    setError('');
    try {
      const next = await updateAutonomousPolicy(patch);
      setState(next);
      setMinMarginInput(String(Math.round((next.policy.guardrails.min_margin_rate ?? 0.12) * 100)));
      if (successText) {
        setNotice({ type: 'info', text: successText });
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '更新自主策略失败（需管理员权限）';
      setError(msg);
      setNotice({ type: 'error', text: msg });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleSaveMarginGuardrail = () => {
    const num = Number(minMarginInput);
    if (!Number.isFinite(num) || num < 0 || num > 95) {
      setError('最低毛利警戒须在 0% 到 95% 之间');
      return;
    }
    void handleUpdatePolicy(
      { guardrails: { min_margin_rate: Number((num / 100).toFixed(4)) } },
      `已将最低毛利警戒更新为 ${num}%`
    );
  };

  const executeSweep = useCallback(
    async (overridePlatform?: PlatformFilter, enabledPlatformsOverride?: CommercePlatform[]) => {
      if (sweeping) return;
      setSweeping(true);
      setError('');
      try {
        const activeFilter = overridePlatform ?? platformFilter;
        const basePlatforms = enabledPlatformsOverride ?? state.policy.enabled_platforms;
        const platforms = activeFilter === 'all' ? basePlatforms : [activeFilter];
        const res = await runAutonomousSweep({
          platforms,
          idempotency_key: sweepIdempotencyKey(),
        });
        setState(res.state);
        setNotice({
          type: res.cycle.held_count > 0 ? 'error' : 'info',
          text: `自主巡检完成：扫描 ${res.cycle.scanned_skus} 个 SKU · 自动执行 ${res.cycle.auto_executed_count} · 待审草案 ${res.cycle.drafts_created_count} · 熔断 ${res.cycle.held_count}`,
        });
      } catch (reason) {
        const msg = reason instanceof Error ? reason.message : '自主巡检失败';
        setError(msg);
        setNotice({ type: 'error', text: msg });
      } finally {
        setSweeping(false);
      }
    },
    [platformFilter, setNotice, state.policy.enabled_platforms, sweeping]
  );

  const handleRunSweep = () => {
    void executeSweep();
  };

  useEffect(() => {
    if (!pendingAutonomousSweep || loading) return;
    const rawPlat = String(pendingAutonomousSweep.platform || '')
      .trim()
      .toLowerCase();
    const validPlat = (
      ['amazon', 'tiktok', 'ozon', 'mercadolibre', 'independent'] as const
    ).includes(rawPlat as CommercePlatform)
      ? (rawPlat as CommercePlatform)
      : undefined;
    if (validPlat) {
      setPlatformFilter(validPlat);
    }
    const shouldTrigger = pendingAutonomousSweep.trigger !== false;
    setPendingAutonomousSweep(null);
    if (shouldTrigger && canSweep) {
      void executeSweep(validPlat ?? 'all', state.policy.enabled_platforms);
    }
  }, [
    canSweep,
    executeSweep,
    loading,
    pendingAutonomousSweep,
    setPendingAutonomousSweep,
    state.policy.enabled_platforms,
  ]);

  const handleApprove = async (decision: AutonomousDecisionItem) => {
    setBusyDecisionId(decision.id);
    setError('');
    try {
      const res = await approveAutonomousDecision(decision.id, '四眼复核通过');
      setState(res.state);
      setNotice({ type: 'info', text: `已批准：${decision.title}` });
    } catch (reason) {
      const raw = reason instanceof Error ? reason.message : '审批失败';
      const friendly = raw.includes('four_eyes_self_approval_forbidden')
        ? '严禁自审自批：巡检发起人不可批准自己的外部写操作草案'
        : raw;
      setError(friendly);
      setNotice({ type: 'error', text: friendly });
    } finally {
      setBusyDecisionId(null);
    }
  };

  const handleReject = async (decision: AutonomousDecisionItem) => {
    setBusyDecisionId(decision.id);
    setError('');
    try {
      const res = await rejectAutonomousDecision(decision.id, '人工驳回');
      setState(res.state);
      setNotice({ type: 'info', text: `已驳回：${decision.title}` });
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '驳回失败';
      setError(msg);
      setNotice({ type: 'error', text: msg });
    } finally {
      setBusyDecisionId(null);
    }
  };

  const latestCycle = state.cycles[state.cycles.length - 1] ?? null;

  const autoExecutedItems = useMemo(() => {
    const items = latestCycle?.auto_executed_items ?? [];
    if (platformFilter === 'all') return items;
    return items.filter(
      (item) => !item.platform || String(item.platform).toLowerCase() === platformFilter
    );
  }, [latestCycle, platformFilter]);

  const pendingDrafts = useMemo(() => {
    return (state.decisions ?? []).filter((item) => {
      if (item.status !== 'pending') return false;
      if (platformFilter !== 'all' && String(item.platform).toLowerCase() !== platformFilter) {
        return false;
      }
      return true;
    });
  }, [state.decisions, platformFilter]);

  const heldItems = useMemo(() => {
    const items = latestCycle?.held_items ?? [];
    if (platformFilter === 'all') return items;
    return items.filter(
      (item) =>
        !('platform' in item) ||
        !(item as { platform?: string }).platform ||
        String((item as { platform?: string }).platform).toLowerCase() === platformFilter
    );
  }, [latestCycle, platformFilter]);

  const evolutionCount = state.evolution_log?.length ?? 0;

  return (
    <div className="space-y-4" data-testid="smartops-panel-autonomous">
      {/* Top Control Pill Bar */}
      <SurfaceCard padding="sm" className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="五大跨境平台筛选"
        >
          {FIVE_PLATFORM_PILLS.map((pill) => {
            const active = platformFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                data-testid={`autonomous-platform-${pill.id}`}
                onClick={() => setPlatformFilter(pill.id)}
                className={`h-8 rounded-full px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[var(--ef-ink)] text-[var(--ef-surface)]'
                    : 'border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Mode Segmented Toggle */}
          <div
            className="inline-flex max-w-full flex-wrap items-center rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5 sm:flex-nowrap"
            role="group"
            aria-label="自主运营模式"
          >
            {AUTONOMY_MODES.map((mode) => {
              const active = state.policy.mode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  data-testid={`autonomous-mode-${mode.id}`}
                  disabled={savingPolicy || (currentUser ? !isAdmin : false)}
                  title={!isAdmin && currentUser ? '切换自主策略需管理员权限' : undefined}
                  onClick={() =>
                    void handleUpdatePolicy({ mode: mode.id }, `已切换至「${mode.label}」模式`)
                  }
                  className={`h-7 rounded-full px-2.5 text-[11px] font-medium transition-colors disabled:opacity-60 ${
                    active
                      ? 'border border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB] dark:border-[#1D4ED8] dark:bg-[#1E3A8A]/40 dark:text-[#93C5FD]'
                      : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>

          {/* Min Margin Guardrail */}
          <div className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 text-[11px] text-[var(--ef-ink-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" aria-hidden="true" />
            <span>最低毛利警戒</span>
            <input
              type="number"
              min={0}
              max={95}
              aria-label="最低毛利警戒百分比"
              data-testid="autonomous-min-margin-input"
              value={minMarginInput}
              disabled={savingPolicy || (currentUser ? !isAdmin : false)}
              onChange={(e) => setMinMarginInput(e.target.value)}
              onBlur={handleSaveMarginGuardrail}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveMarginGuardrail();
              }}
              className="w-10 bg-transparent text-right font-mono-tabular font-semibold text-[var(--ef-ink)] outline-none"
            />
            <span className="font-mono-tabular">%</span>
          </div>

          {/* Run Autonomous Sweep CTA */}
          <Button
            variant="primary"
            size="sm"
            pill
            data-testid="autonomous-run-sweep"
            loading={sweeping}
            disabled={sweeping || !canSweep}
            leftIcon={<Radar className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void handleRunSweep()}
          >
            {sweeping ? '巡检中…' : '立即自主巡检'}
          </Button>
        </div>
      </SurfaceCard>

      {error && (
        <div
          role="alert"
          data-testid="autonomous-error"
          className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2 text-xs text-[var(--ef-blocked)]"
        >
          {error}
        </div>
      )}

      {/* 4 Lovart Arti / 设计委托 Proactive Routine Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {PROACTIVE_ROUTINES.map((routine) => {
          const Icon = routine.icon;
          const enabled = Boolean(state.policy.proactive_routines[routine.key]);
          const isEvolution = routine.key === 'auto_memory_skill_evolution';
          return (
            <SurfaceCard
              key={routine.key}
              padding="sm"
              data-testid={`autonomous-routine-${routine.key}`}
              className="flex items-center justify-between gap-3"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                    {routine.title}
                  </p>
                  {isEvolution && (
                    <p className="mt-0.5 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                      已沉淀 {evolutionCount} 条规则
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={routine.title}
                data-testid={`autonomous-toggle-${routine.key}`}
                disabled={savingPolicy || (currentUser ? !isAdmin : false)}
                onClick={() =>
                  void handleUpdatePolicy({
                    proactive_routines: { [routine.key]: !enabled },
                  })
                }
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors disabled:opacity-50 ${
                  enabled
                    ? 'border-[var(--ef-ink)] bg-[var(--ef-ink)]'
                    : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)]'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                    enabled
                      ? 'translate-x-4 bg-[var(--ef-surface)]'
                      : 'translate-x-0.5 bg-[var(--ef-ink-muted)]'
                  }`}
                />
              </button>
            </SurfaceCard>
          );
        })}
      </div>

      {/* Schedule & Last Sweep Strip */}
      <SurfaceCard
        padding="sm"
        className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ef-ink-muted)]"
      >
        <div className="flex items-center gap-2">
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="font-mono-tabular">
            每日 09:00 竞品视觉雷达 · 大促前 72h 合规扫描
          </span>
        </div>
        <span className="font-mono-tabular" data-testid="autonomous-last-sweep">
          {loading ? '状态加载中…' : relativeTimeLabel(latestCycle?.finished_at)}
        </span>
      </SurfaceCard>

      {/* 3-Column Tiered Ledger: L1 Auto-Executed / L2 Four-Eyes Pending / L3 HOLD Circuit-Breaker */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Column L1: Auto Executed */}
        <SurfaceCard as="section" data-testid="autonomous-col-l1" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge variant="outline" mono className="text-[10px]">
                L1
              </Badge>
              <h3 className="text-xs font-semibold text-[var(--ef-ink)]">自动执行</h3>
            </div>
            <span
              className="font-mono-tabular text-xs font-semibold text-[var(--ef-ink-muted)]"
              data-testid="autonomous-l1-count"
            >
              {autoExecutedItems.length}
            </span>
          </div>

          {autoExecutedItems.length === 0 ? (
            <EmptyState
              compact
              icon={Play}
              title={
                state.policy.mode === 'autonomous_guarded'
                  ? '暂无 L1 自动动作'
                  : '护栏自主模式下自动执行低风险巡检'
              }
            />
          ) : (
            <div className="divide-y divide-[var(--ef-divider)] rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
              {autoExecutedItems.map((item, idx) => (
                <div
                  key={`${String(item.sku_id ?? idx)}-${idx}`}
                  className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ef-verified)]"
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium text-[var(--ef-ink)]">
                      {String(item.title || item.action_type || '自动执行完成')}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                    {formatClockTime(item.timestamp ? String(item.timestamp) : undefined)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>

        {/* Column L2: Four-Eyes Pending Drafts */}
        <SurfaceCard as="section" data-testid="autonomous-col-l2" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge variant="outline" mono className="text-[10px]">
                L2
              </Badge>
              <h3 className="text-xs font-semibold text-[var(--ef-ink)]">待四眼审批草案</h3>
            </div>
            <span
              className="font-mono-tabular text-xs font-semibold text-[var(--ef-ink-muted)]"
              data-testid="autonomous-l2-count"
            >
              {pendingDrafts.length}
            </span>
          </div>

          {pendingDrafts.length === 0 ? (
            <EmptyState compact icon={Lock} title="暂无待审批草案" />
          ) : (
            <div className="space-y-2.5">
              {pendingDrafts.map((decision) => {
                const isSelfSweep =
                  Boolean(currentUser?.id) && currentUser?.id === decision.sweep_actor_id;
                const isBusy = busyDecisionId === decision.id;
                return (
                  <div
                    key={decision.id}
                    data-testid={`autonomous-decision-${decision.id}`}
                    className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                          {decision.title}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--ef-ink-muted)]">
                          {decision.summary}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        #{decision.id.slice(-6).toUpperCase()}
                      </span>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span
                        data-testid={`autonomous-four-eyes-badge-${decision.id}`}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] text-[var(--ef-ink-muted)]"
                      >
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        严禁自审自批
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="ghost"
                          size="xs"
                          data-testid={`autonomous-reject-${decision.id}`}
                          disabled={!canReview || isBusy}
                          leftIcon={<X className="h-3 w-3" aria-hidden="true" />}
                          onClick={() => void handleReject(decision)}
                        >
                          驳回
                        </Button>
                        <Button
                          variant="outline"
                          size="xs"
                          data-testid={`autonomous-approve-${decision.id}`}
                          loading={isBusy}
                          disabled={!canReview || isBusy || isSelfSweep}
                          title={
                            isSelfSweep
                              ? '严禁自审自批：巡检发起人不可批准自己的外部写操作草案'
                              : '四眼复核批准'
                          }
                          leftIcon={<Check className="h-3 w-3" aria-hidden="true" />}
                          onClick={() => void handleApprove(decision)}
                        >
                          批准
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SurfaceCard>

        {/* Column L3: HOLD / Circuit-Breaker */}
        <SurfaceCard as="section" data-testid="autonomous-col-l3" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge
                variant="outline"
                mono
                className="border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] text-[10px] text-[var(--ef-blocked)]"
              >
                L3
              </Badge>
              <h3 className="text-xs font-semibold text-[var(--ef-ink)]">HOLD 熔断项</h3>
            </div>
            <span
              className="font-mono-tabular text-xs font-semibold text-[var(--ef-ink-muted)]"
              data-testid="autonomous-l3-count"
            >
              {heldItems.length}
            </span>
          </div>

          {heldItems.length === 0 ? (
            <EmptyState compact icon={ShieldCheck} title="暂无熔断阻断项" />
          ) : (
            <div className="divide-y divide-[var(--ef-divider)] rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
              {heldItems.map((item, idx) => (
                <div
                  key={`${item.sku_id}-${idx}`}
                  className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ef-blocked)]"
                      aria-hidden="true"
                    />
                    <span className="truncate text-[var(--ef-ink)]">{item.reason}</span>
                  </div>
                  <Badge variant="outline" mono className="shrink-0 text-[10px]">
                    {item.status}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      </div>

      {/* Evolution Log (when present) */}
      {(state.evolution_log?.length ?? 0) > 0 && (
        <SurfaceCard padding="sm" data-testid="autonomous-evolution-log">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--ef-ink)]">自进化规则日志</span>
            <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
              {state.evolution_log?.length} 条
            </span>
          </div>
          <div className="space-y-1">
            {(state.evolution_log ?? []).slice(-4).reverse().map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between gap-2 text-[11px] text-[var(--ef-ink-secondary)]"
              >
                <span className="truncate">{entry.summary}</span>
                <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  {formatClockTime(entry.created_at)}
                </span>
              </div>
            ))}
          </div>
        </SurfaceCard>
      )}
    </div>
  );
}
