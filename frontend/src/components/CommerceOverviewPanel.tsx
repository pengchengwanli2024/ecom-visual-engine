import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  Clock3,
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
  type CollectionStore,
  type OperatingOverview,
  type RestockSnapshotBasis,
} from '../api/client';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import {
  Badge,
  Button,
  EmptyState,
  MetricTile,
  SectionHeader,
  Select,
  SurfaceCard,
  type BadgeDot,
} from './ui';

const JOB_LABELS: Record<CollectionJobStatus, string> = {
  QUEUED: '排队中',
  RUNNING: '采集中',
  SUCCEEDED: '已完成',
  FAILED: '未派发',
  UNKNOWN: '结果未知',
  CANCELLED: '已取消',
};

const JOB_DOTS: Record<CollectionJobStatus, BadgeDot> = {
  QUEUED: 'accent',
  RUNNING: 'accent',
  SUCCEEDED: 'verified',
  FAILED: 'blocked',
  UNKNOWN: 'blocked',
  CANCELLED: 'muted',
};

const STOCK_LABELS = {
  HEALTHY: '库存正常',
  LOW_COVER: '覆盖不足',
  OUT_OF_STOCK: '缺货',
  INCOMPLETE: '数据不完整',
} as const;

const OVERVIEW_MISSING_LABELS: Record<string, string> = {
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

const COLLECTION_ERROR_LABELS: Record<string, string> = {
  commerce_data_gateway_source_ref_invalid: '网关返回的快照缺少有效来源编号，请核对后重新采集',
  commerce_data_gateway_scope_mismatch: '网关回执的工作区、店铺或快照类型不符',
  commerce_snapshot_sku_namespace_invalid: '网关声明的商品标识类型无效',
  commerce_snapshot_observed_at_invalid: '网关未返回有效的采集时间和时区',
  commerce_snapshot_observed_at_future: '网关返回的采集时间晚于接收时间，请核对时钟和时区',
  sales_snapshot_period_invalid: '网关返回的销售观察期无效',
  sales_snapshot_period_after_observation: '销售观察期结束时间晚于采集时间，请核对后重新采集',
  commerce_data_gateway_not_configured: '只读经营数据网关尚未配置',
  commerce_data_gateway_scopes_invalid: '经营数据网关的店铺授权配置无效',
  collection_store_not_authorized: '当前工作区无权采集此店铺',
};

const PLATFORM_LABELS: Record<string, string> = {
  ozon: 'Ozon',
  amazon: 'Amazon',
  tiktok: 'TikTok Shop',
};

function storeKey({ platform, store_ref }: CollectionStore): string {
  return JSON.stringify([platform, store_ref]);
}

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
  retryAuthorized,
  onCancel,
  onRetry,
}: {
  job: CollectionJob;
  busy: string;
  retryAuthorized: boolean;
  onCancel: (job: CollectionJob) => void;
  onRetry: (job: CollectionJob) => void;
}) {
  const canCancel = job.status === 'QUEUED' || job.status === 'RUNNING';
  const canRetry = retryAuthorized && ['FAILED', 'UNKNOWN', 'CANCELLED'].includes(job.status);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)]">
        {job.kind === 'sales' ? (
          <ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-medium text-[var(--ef-ink)]">
          {job.kind === 'sales' ? '销售快照' : '库存快照'} · {job.store_ref}
        </span>
        <span className="mt-0.5 block font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          尝试 {job.attempts}/{job.max_attempts} ·{' '}
          {new Date(job.updated_at).toLocaleTimeString('zh-CN')}
          {job.error_code ? ` · ${COLLECTION_ERROR_LABELS[job.error_code] ?? job.error_code}` : ''}
        </span>
      </span>
      <Badge dot={JOB_DOTS[job.status]} className="bg-[var(--ef-surface)] text-[10px]">
        {JOB_LABELS[job.status]}
      </Badge>
      {canCancel && (
        <Button
          variant="outline"
          size="xs"
          disabled={Boolean(busy)}
          leftIcon={<X className="h-3 w-3" aria-hidden="true" />}
          onClick={() => onCancel(job)}
        >
          取消
        </Button>
      )}
      {canRetry && (
        <Button
          variant="outline"
          size="xs"
          loading={busy === `retry:${job.id}`}
          disabled={Boolean(busy)}
          leftIcon={<RotateCcw className="h-3 w-3" aria-hidden="true" />}
          onClick={() => onRetry(job)}
        >
          显式重试
        </Button>
      )}
    </div>
  );
}

export function CommerceOverviewPanel({
  initialStore,
  onRestock,
}: {
  initialStore?: CollectionStore;
  onRestock: (basis: RestockSnapshotBasis) => void;
}) {
  const setNotice = useWorkbenchStore((state) => state.setNotice);
  const openProductFolder = useWorkbenchStore((state) => state.openProductFolder);
  const [stores, setStores] = useState<CollectionStore[]>([]);
  const [selectedKey, setSelectedKey] = useState(() => (initialStore ? storeKey(initialStore) : ''));
  const [jobs, setJobs] = useState<CollectionJob[]>([]);
  const [gatewayConfigured, setGatewayConfigured] = useState(false);
  const [overview, setOverview] = useState<OperatingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const unresolved = jobs.some((job) => job.status === 'QUEUED' || job.status === 'RUNNING');
  const selectedStore = stores.find((store) => storeKey(store) === selectedKey);

  const requestSeqRef = useRef(0);
  const selectionRef = useRef(selectedKey);

  const load = useCallback(async (targetKey = selectionRef.current) => {
    const seq = ++requestSeqRef.current;
    if (targetKey !== selectionRef.current) {
      selectionRef.current = targetKey;
      setSelectedKey(targetKey);
      setOverview(null);
      setLoading(true);
    }
    setError('');
    try {
      const jobList = await fetchCollectionJobs();
      if (seq !== requestSeqRef.current) return;
      setJobs(jobList.items);
      setGatewayConfigured(jobList.gateway_configured);
      setStores(jobList.authorized_stores);
      const store =
        jobList.authorized_stores.find((item) => storeKey(item) === targetKey) ??
        jobList.authorized_stores[0];
      const nextKey = store ? storeKey(store) : '';
      selectionRef.current = nextKey;
      setSelectedKey(nextKey);
      if (nextKey !== targetKey || !store) setOverview(null);
      if (!store) return;
      const nextOverview = await fetchOperatingOverview(store.platform, store.store_ref);
      if (seq === requestSeqRef.current) setOverview(nextOverview);
    } catch (reason) {
      if (seq !== requestSeqRef.current) return;
      setOverview(null);
      const code = reason instanceof Error ? reason.message : '';
      setError(COLLECTION_ERROR_LABELS[code] ?? (code || '经营数据加载失败'));
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!unresolved || busy) return;
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, [unresolved, busy, load]);

  const collect = async (kind: 'sales' | 'inventory') => {
    if (!selectedStore || !gatewayConfigured) return;
    setBusy(`collect:${kind}`);
    setError('');
    try {
      const job = await createCollectionJob({
        ...selectedStore,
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
      const updated = await cancelCollectionJob(job.id, operationKey('cancel-collection'));
      setJobs((current) => current.map((item) => (item.id === updated.id ? updated : item)));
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
      const next = await retryCollectionJob(job.id, operationKey('retry-collection'));
      setJobs((current) => [next, ...current.filter((item) => item.id !== next.id)]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '重试失败');
    } finally {
      setBusy('');
    }
  };

  const missingOverviewFields = (overview?.missing ?? []).map(
    (item) => OVERVIEW_MISSING_LABELS[item] ?? item
  );
  const snapshotSources = overview?.snapshot_sources;
  const openRestock = (item: NonNullable<OperatingOverview['items']>[number]) => {
    if (!selectedStore || !snapshotSources || !overview?.period_start || !overview.period_end) return;
    onRestock({
      ...selectedStore,
      sku: item.sku,
      sku_namespace: overview.sku_namespace,
      sold_units: item.units,
      available: item.available,
      period_start: overview.period_start,
      period_end: overview.period_end,
      snapshot_sources: snapshotSources,
    });
  };

  return (
    <div className="space-y-4">
      <SurfaceCard padding="sm" className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              授权店铺
            </span>
            <Select
              value={selectedKey}
              onChange={(event) => void load(event.target.value)}
              disabled={!stores.length || Boolean(busy)}
              className="max-w-[min(15rem,70vw)]"
            >
              {!stores.length && (
                <option value="">{loading ? '读取授权中…' : '无授权店铺'}</option>
              )}
              {stores.map((store) => (
                <option key={storeKey(store)} value={storeKey(store)}>
                  {PLATFORM_LABELS[store.platform] ?? store.platform} · {store.store_ref}
                </option>
              ))}
            </Select>
          </label>
          <Button
            variant="outline"
            size="md"
            disabled={loading || Boolean(busy)}
            leftIcon={
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            }
            onClick={() => void load()}
          >
            刷新
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge dot={gatewayConfigured ? 'verified' : 'muted'} className="text-[10px]">
            {gatewayConfigured ? '只读网关在线' : '离线模式'}
          </Badge>
          <Button
            variant="primary"
            size="md"
            loading={busy === 'collect:sales'}
            disabled={loading || Boolean(busy) || !gatewayConfigured || !selectedStore}
            leftIcon={<ShoppingCart className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void collect('sales')}
          >
            采集销售
          </Button>
          <Button
            variant="outline"
            size="md"
            loading={busy === 'collect:inventory'}
            disabled={loading || Boolean(busy) || !gatewayConfigured || !selectedStore}
            leftIcon={<Boxes className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void collect('inventory')}
          >
            采集库存
          </Button>
        </div>
      </SurfaceCard>

      {!loading && (!gatewayConfigured || !stores.length) && (
        <SurfaceCard
          variant="subtle"
          padding="sm"
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs text-[var(--ef-ink-secondary)]"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
            <span>
              {gatewayConfigured
                ? '当前工作区还没有授权店铺。'
                : '只读经营数据网关尚未完成配置，仍可使用离线毛利测算与补货试算。'}
            </span>
          </div>
          <Badge variant="outline" mono className="text-[10px]">
            READ-ONLY GATEWAY
          </Badge>
        </SurfaceCard>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2.5 text-xs text-[var(--ef-blocked)]"
        >
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <SurfaceCard as="section">
          <SectionHeader title="经营概览" icon={BarChart3} />
          {loading ? (
            <div className="mt-4 flex min-h-60 items-center justify-center text-xs text-[var(--ef-ink-muted)]">
              正在读取授权店铺快照…
            </div>
          ) : !overview || overview.status === 'HOLD' ? (
            <div className="mt-4">
              <EmptyState
                icon={PackageOpen}
                title="暂不生成经营结论"
                description={
                  missingOverviewFields.length > 0
                    ? `缺少${missingOverviewFields.join('、')}，请核对并重新采集。`
                    : overview?.stale
                      ? '快照已过期，请重新采集。'
                      : selectedStore
                        ? '等待销售与库存快照。'
                        : '取得店铺授权后可采集经营数据。'
                }
              />
            </div>
          ) : (
            <>
              <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <MetricTile
                  label="净销售额"
                  dot="verified"
                  value={`${overview.currency} ${overview.totals?.net_revenue}`}
                  className="bg-[var(--ef-surface-subtle)] shadow-none"
                />
                <MetricTile
                  label="售出件数"
                  dot="accent"
                  value={overview.totals?.units ?? '—'}
                  className="bg-[var(--ef-surface-subtle)] shadow-none"
                />
                <MetricTile
                  label="订单数"
                  dot="muted"
                  value={overview.totals?.orders ?? '—'}
                  className="bg-[var(--ef-surface-subtle)] shadow-none"
                />
                <MetricTile
                  label="退款"
                  dot="blocked"
                  value={`${overview.currency} ${overview.totals?.refunds}`}
                  className="bg-[var(--ef-surface-subtle)] shadow-none"
                />
              </div>

              <div
                tabIndex={0}
                role="region"
                aria-label="商品经营明细"
                className="mt-4 overflow-auto rounded-xl border border-[var(--ef-border)]"
              >
                <table className="w-full min-w-[680px] text-left text-[11px]">
                  <thead className="bg-[var(--ef-surface-subtle)] text-[10px] uppercase tracking-wider text-[var(--ef-ink-muted)]">
                    <tr>
                      <th scope="col" className="px-3 py-2.5 font-medium">
                        {overview.sku_namespace === 'seller_offer_id'
                          ? '商家货号'
                          : overview.sku_namespace === 'platform_sku'
                            ? '平台 SKU'
                            : 'SKU'}
                      </th>
                      <th className="px-3 py-2.5 text-right font-medium">销量</th>
                      <th className="px-3 py-2.5 text-right font-medium">销售额</th>
                      <th className="px-3 py-2.5 text-right font-medium">可用</th>
                      <th className="px-3 py-2.5 text-right font-medium">在途</th>
                      <th className="px-3 py-2.5 text-right font-medium">覆盖</th>
                      <th className="px-3 py-2.5 font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ef-divider)]">
                    {overview.items?.map((item) => (
                      <tr key={item.sku} className="text-[var(--ef-ink-secondary)]">
                        <th
                          scope="row"
                          className="max-w-44 break-all px-3 py-2 font-normal text-[var(--ef-ink)]"
                        >
                          <span className="block font-mono-tabular font-medium">{item.sku}</span>
                          {item.catalog_product && (
                            <button
                              type="button"
                              className="mt-1 block min-h-6 max-w-full break-all text-left text-[10px] font-medium text-[var(--ef-accent)] hover:underline"
                              onClick={() => openProductFolder(item.catalog_product!.sku_id)}
                            >
                              商品档案 · {item.catalog_product.sku_code}
                            </button>
                          )}
                          {item.catalog_identity_review_required && (
                            <span className="mt-1 block break-words text-[10px] font-medium text-[var(--ef-ink-muted)]">
                              商品档案待复核
                            </span>
                          )}
                          {item.stock_state !== 'INCOMPLETE' &&
                            snapshotSources?.sales.snapshot_id &&
                            snapshotSources.inventory.snapshot_id && (
                              <Button
                                variant="outline"
                                size="xs"
                                aria-label={`测算补货 ${item.sku}`}
                                className="mt-1"
                                onClick={() => openRestock(item)}
                              >
                                测算补货
                              </Button>
                            )}
                        </th>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">{item.units}</td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.gross_revenue}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.available}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">{item.inbound}</td>
                        <td className="px-3 py-2.5 text-right font-mono-tabular">
                          {item.days_of_cover != null ? `${item.days_of_cover.toFixed(1)} 天` : '—'}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge
                            dot={
                              item.stock_state === 'HEALTHY'
                                ? 'verified'
                                : item.stock_state === 'INCOMPLETE'
                                  ? 'muted'
                                  : 'blocked'
                            }
                            className="text-[10px]"
                          >
                            {STOCK_LABELS[item.stock_state]}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {snapshotSources && (
                <dl className="mt-3 grid gap-1 text-[10px] leading-4 text-[var(--ef-ink-muted)]">
                  {(['sales', 'inventory'] as const).map((kind) => {
                    const source = snapshotSources[kind];
                    const observedAt =
                      kind === 'sales' ? overview.sales_observed_at : overview.inventory_observed_at;
                    return (
                      <div key={kind} className="flex min-w-0 flex-wrap gap-x-2">
                        <dt>{kind === 'sales' ? '销售来源' : '库存来源'}</dt>
                        <dd
                          className="min-w-0 break-all font-mono-tabular"
                          title={`SHA-256 ${source.source_sha256}`}
                        >
                          {source.source_ref}
                          {observedAt && ` · ${new Date(observedAt).toLocaleString('zh-CN')}`}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              )}
            </>
          )}
        </SurfaceCard>

        <SurfaceCard as="section" padding="sm">
          <SectionHeader
            title="采集任务"
            icon={Clock3}
            meta={<span className="font-mono-tabular">{jobs.length} 条</span>}
          />
          <div className="mt-3 max-h-[500px] space-y-2 overflow-auto">
            {!jobs.length ? (
              <EmptyState compact title="尚未采集销售或库存快照" />
            ) : (
              jobs.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  busy={busy}
                  retryAuthorized={
                    gatewayConfigured && stores.some((store) => storeKey(store) === storeKey(job))
                  }
                  onCancel={(item) => void cancel(item)}
                  onRetry={(item) => void retry(item)}
                />
              ))
            )}
          </div>
        </SurfaceCard>
      </div>
    </div>
  );
}
