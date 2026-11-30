import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  CircleDollarSign,
  Clock3,
  Loader2,
  PackageOpen,
  RefreshCw,
  RotateCcw,
  ShoppingCart,
  X,
} from 'lucide-react';
import {
  cancelCollectionJob,
  createCollectionJob,
  fetchCollectionJobs,
  fetchOperatingOverview,
  retryCollectionJob,
  type CollectionJob,
  type CollectionJobStatus,
  type OperatingOverview,
} from '../api/client';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

const JOB_LABELS: Record<CollectionJobStatus, string> = {
  QUEUED: '排队中',
  RUNNING: '采集中',
  SUCCEEDED: '已完成',
  FAILED: '未派发',
  UNKNOWN: '结果未知',
  CANCELLED: '已取消',
};

const JOB_TONES: Record<CollectionJobStatus, string> = {
  QUEUED: 'border-[#60A5FA]/20 bg-[#60A5FA]/10 text-[#BFDBFE]',
  RUNNING: 'border-[#E5A93C]/20 bg-[#E5A93C]/10 text-[#FCD34D]',
  SUCCEEDED: 'border-[#22C55E]/20 bg-[#22C55E]/10 text-[#86EFAC]',
  FAILED: 'border-[#EF4444]/20 bg-[#EF4444]/10 text-[#FCA5A5]',
  UNKNOWN: 'border-[#F59E0B]/20 bg-[#F59E0B]/10 text-[#FCD34D]',
  CANCELLED: 'border-white/[0.1] bg-white/[0.04] text-[#9CA3AF]',
};

const STOCK_LABELS = {
  HEALTHY: '库存正常',
  LOW_COVER: '覆盖不足',
  OUT_OF_STOCK: '缺货',
  INCOMPLETE: '数据不完整',
} as const;

function operationKey(action: string): string {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${action}:${suffix}`;
}

function JobRow({
  job,
  busy,
  onCancel,
  onRetry,
}: {
  job: CollectionJob;
  busy: string;
  onCancel: (job: CollectionJob) => void;
  onRetry: (job: CollectionJob) => void;
}) {
  const canCancel = job.status === 'QUEUED' || job.status === 'RUNNING';
  const canRetry = ['FAILED', 'UNKNOWN', 'CANCELLED'].includes(job.status);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.06] bg-[#0D1016] px-3 py-2.5">
      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/[0.04] text-[#9CA3AF]">
        {job.kind === 'sales' ? (
          <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-medium text-[#E5E7EB]">
          {job.kind === 'sales' ? '销售快照' : '库存快照'} · {job.store_ref}
        </span>
        <span className="mt-0.5 block text-[9px] text-[#6B7280]">
          尝试 {job.attempts}/{job.max_attempts} ·{' '}
          {new Date(job.updated_at).toLocaleTimeString('zh-CN')}
          {job.error_code ? ` · ${job.error_code}` : ''}
        </span>
      </span>
      <span className={`rounded-md border px-1.5 py-0.5 text-[9px] ${JOB_TONES[job.status]}`}>
        {JOB_LABELS[job.status]}
      </span>
      {canCancel && (
        <button
          type="button"
          onClick={() => onCancel(job)}
          disabled={busy === `cancel:${job.id}`}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.09] px-2 text-[9px] text-[#9CA3AF] hover:text-white disabled:opacity-50"
        >
          <X className="h-3 w-3" aria-hidden="true" />
          取消
        </button>
      )}
      {canRetry && (
        <button
          type="button"
          onClick={() => onRetry(job)}
          disabled={busy === `retry:${job.id}`}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.09] px-2 text-[9px] text-[#D1D5DB] hover:bg-white/[0.05] disabled:opacity-50"
        >
          {busy === `retry:${job.id}` ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
          )}
          显式重试
        </button>
      )}
    </div>
  );
}

export function CommerceOverviewPanel() {
  const setNotice = useWorkbenchStore((state) => state.setNotice);
  const [platform, setPlatform] = useState('ozon');
  const [storeRef, setStoreRef] = useState('primary-store');
  const [jobs, setJobs] = useState<CollectionJob[]>([]);
  const [gatewayConfigured, setGatewayConfigured] = useState(false);
  const [overview, setOverview] = useState<OperatingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const unresolved = useMemo(
    () => jobs.some((job) => job.status === 'QUEUED' || job.status === 'RUNNING'),
    [jobs]
  );

  const load = async () => {
    setError('');
    try {
      const [jobList, nextOverview] = await Promise.all([
        fetchCollectionJobs(),
        fetchOperatingOverview(platform, storeRef),
      ]);
      setJobs(jobList.items);
      setGatewayConfigured(jobList.gateway_configured);
      setOverview(nextOverview);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '经营数据加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // Reload when the selected authorized store scope changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform, storeRef]);

  useEffect(() => {
    if (!unresolved) return;
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unresolved, platform, storeRef]);

  const collect = async (kind: 'sales' | 'inventory') => {
    setBusy(`collect:${kind}`);
    setError('');
    try {
      const job = await createCollectionJob({
        platform,
        store_ref: storeRef,
        kind,
        idempotency_key: operationKey(`collect-${kind}`),
      });
      setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]);
      setNotice?.({
        type: 'info',
        text: `${kind === 'sales' ? '销售' : '库存'}采集已入队，结果未知时不会自动重放`,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '采集任务创建失败');
    } finally {
      setBusy('');
    }
  };

  const cancel = async (job: CollectionJob) => {
    setBusy(`cancel:${job.id}`);
    setError('');
    try {
      const updated = await cancelCollectionJob(
        job.id,
        operationKey('cancel-collection')
      );
      setJobs((current) =>
        current.map((item) => (item.id === updated.id ? updated : item))
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '取消失败');
    } finally {
      setBusy('');
    }
  };

  const retry = async (job: CollectionJob) => {
    setBusy(`retry:${job.id}`);
    setError('');
    try {
      const next = await retryCollectionJob(
        job.id,
        operationKey('retry-collection')
      );
      setJobs((current) => [next, ...current.filter((item) => item.id !== next.id)]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '重试失败');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#11141B] p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1.5 block text-[10px] text-[#7C8496]">授权平台</span>
            <select
              value={platform}
              onChange={(event) => setPlatform(event.target.value)}
              className="h-9 min-w-32 rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
            >
              <option value="ozon">Ozon</option>
              <option value="amazon">Amazon</option>
              <option value="tiktok">TikTok Shop</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[10px] text-[#7C8496]">店铺引用</span>
            <input
              aria-label="经营数据店铺引用"
              value={storeRef}
              onChange={(event) => setStoreRef(event.target.value)}
              className="h-9 min-w-44 rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
            />
          </label>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/[0.09] px-3 text-xs text-[#D1D5DB] hover:bg-white/[0.05] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            刷新
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void collect('sales')}
            disabled={busy === 'collect:sales' || !gatewayConfigured}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#E5A93C] px-3.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy === 'collect:sales' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShoppingCart className="h-3.5 w-3.5" />
            )}
            采集销售
          </button>
          <button
            type="button"
            onClick={() => void collect('inventory')}
            disabled={busy === 'collect:inventory' || !gatewayConfigured}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-3.5 text-xs font-semibold text-[#FCD34D] hover:bg-[#E5A93C]/15 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy === 'collect:inventory' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Boxes className="h-3.5 w-3.5" />
            )}
            采集库存
          </button>
        </div>
      </div>

      {!gatewayConfigured && (
        <div className="flex items-start gap-2 rounded-xl border border-[#F59E0B]/25 bg-[#F59E0B]/[0.08] px-3 py-2.5 text-[11px] leading-5 text-[#FCD34D]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          只读经营数据网关尚未配置。生产环境会失败关闭，不会生成模拟销售或库存。
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[#EF4444]/25 bg-[#EF4444]/10 px-3 py-2.5 text-xs text-[#FCA5A5]"
        >
          {error}
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#F3F4F6]">经营概览</h2>
          </div>
          {loading ? (
            <div className="mt-4 flex min-h-64 items-center justify-center text-xs text-[#6B7280]">
              正在读取授权店铺快照…
            </div>
          ) : !overview || overview.status === 'HOLD' ? (
            <div className="mt-4 flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.09] px-6 text-center">
              <PackageOpen className="h-7 w-7 text-[#4B5563]" aria-hidden="true" />
              <p className="mt-3 text-xs font-medium text-[#D1D5DB]">
                暂不生成经营结论
              </p>
              <p className="mt-1 max-w-md text-[11px] leading-5 text-[#6B7280]">
                {overview?.missing?.length
                  ? `缺少：${overview.missing
                      .map((item) =>
                        item === 'sales_snapshot' ? '销售快照' : '库存快照'
                      )
                      .join('、')}`
                  : '快照已过期，请先只读采集最新数据。'}
              </p>
            </div>
          ) : (
            <>
              <div className="mt-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-3">
                  <p className="text-[10px] text-[#6B7280]">净销售额</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-[#F3F4F6]">
                    {overview.currency} {overview.totals?.net_revenue}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-3">
                  <p className="text-[10px] text-[#6B7280]">售出件数</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-[#F3F4F6]">
                    {overview.totals?.units}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-3">
                  <p className="text-[10px] text-[#6B7280]">订单数</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-[#F3F4F6]">
                    {overview.totals?.orders}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-3">
                  <p className="text-[10px] text-[#6B7280]">退款</p>
                  <p className="mt-1 font-mono-tabular text-lg font-semibold text-[#F3F4F6]">
                    {overview.currency} {overview.totals?.refunds}
                  </p>
                </div>
              </div>

              <div className="mt-4 overflow-auto rounded-xl border border-white/[0.07]">
                <table className="w-full min-w-[680px] text-left text-[11px]">
                  <thead className="bg-white/[0.035] text-[9px] uppercase tracking-wider text-[#6B7280]">
                    <tr>
                      <th className="px-3 py-2.5 font-medium">SKU</th>
                      <th className="px-3 py-2.5 text-right font-medium">销量</th>
                      <th className="px-3 py-2.5 text-right font-medium">销售额</th>
                      <th className="px-3 py-2.5 text-right font-medium">可用</th>
                      <th className="px-3 py-2.5 text-right font-medium">在途</th>
                      <th className="px-3 py-2.5 text-right font-medium">覆盖</th>
                      <th className="px-3 py-2.5 font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {overview.items?.map((item) => (
                      <tr key={item.sku} className="text-[#B8BFCB]">
                        <td className="px-3 py-2.5 font-mono-tabular text-[#E5E7EB]">
                          {item.sku}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.units}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.gross_revenue}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.available}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.inbound}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.days_of_cover != null
                            ? `${item.days_of_cover.toFixed(1)} 天`
                            : '—'}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[9px] ${
                              item.stock_state === 'HEALTHY'
                                ? 'bg-[#22C55E]/10 text-[#86EFAC]'
                                : item.stock_state === 'INCOMPLETE'
                                ? 'bg-white/[0.06] text-[#9CA3AF]'
                                : 'bg-[#EF4444]/10 text-[#FCA5A5]'
                            }`}
                          >
                            {STOCK_LABELS[item.stock_state]}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-[9px] leading-4 text-[#596273]">
                只读快照：{new Date(overview.sales_observed_at || '').toLocaleString('zh-CN')}
                {' · '}不修改价格、库存或订单。
              </p>
            </>
          )}
        </section>

        <section className="rounded-2xl border border-white/[0.08] bg-[#11141B] p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock3 className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-[#F3F4F6]">采集任务</h2>
            </div>
            <span className="text-[9px] text-[#6B7280]">{jobs.length} 条</span>
          </div>
          <div className="mt-3 max-h-[500px] space-y-2 overflow-auto">
            {!jobs.length ? (
              <p className="rounded-xl border border-dashed border-white/[0.08] px-4 py-10 text-center text-[10px] leading-5 text-[#596273]">
                尚未采集销售或库存快照。
              </p>
            ) : (
              jobs.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  busy={busy}
                  onCancel={(item) => void cancel(item)}
                  onRetry={(item) => void retry(item)}
                />
              ))
            )}
          </div>
          <div className="mt-3 flex items-start gap-2 rounded-lg bg-white/[0.03] px-3 py-2 text-[9px] leading-4 text-[#6B7280]">
            <CircleDollarSign className="mt-0.5 h-3 w-3 shrink-0 text-[#E5A93C]" />
            采集中断会进入 UNKNOWN；系统不会自动再次请求外部网关。
          </div>
        </section>
      </div>
    </div>
  );
}
