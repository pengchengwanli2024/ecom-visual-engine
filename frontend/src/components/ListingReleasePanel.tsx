import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Clock3,
  FileLock2,
  Loader2,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  approveListingRelease,
  fetchListingReleases,
  freezeListingRelease,
  refreshListingRelease,
  rejectListingRelease,
  resolveListingRelease,
  submitListingRelease,
  type ListingRelease,
  type ListingReleaseList,
  type ListingReleaseStatus,
  type ListingResolutionStatus,
} from '../api/client';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

const RESOLVE_ERROR_LABELS: Record<string, string> = {
  listing_release_external_ref_required: '已创建必须填平台商品 ID',
  listing_release_rejection_reason_required: '未创建必须填核对到的原因',
  listing_release_resolution_status_invalid: '核对结果只能是「已创建」或「未创建」',
  listing_release_state_invalid: '这份申请已不是「结果未知」，请刷新后重试',
  listing_release_conflict: '该申请已被其他人处理，请刷新后重试',
  listing_release_not_found: '找不到这份上架申请，请刷新列表',
  listing_release_idempotency_conflict: '请求重复或参数冲突，请刷新后重试',
  invalid_note: '备注太长或格式不正确',
  invalid_idempotency_key: '幂等键不合法，请重试',
};

/** 把后端错误码/403 JSON 折叠成运营能看懂的中文。 */
function resolveErrorMessage(message: string): string {
  const text = message.trim();
  const direct = RESOLVE_ERROR_LABELS[text];
  if (direct) return direct;
  const matched = Object.keys(RESOLVE_ERROR_LABELS).find((code) => text.includes(code));
  if (matched) return RESOLVE_ERROR_LABELS[matched];
  if (text.includes('required_role') || text.includes('"error"')) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown; required_role?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.required_role
          ? `${parsed.error}（需要 ${String(parsed.required_role)} 及以上角色）`
          : parsed.error;
      }
    } catch {
      /* not JSON */
    }
  }
  return text;
}

const STATUS_LABELS: Record<ListingReleaseStatus, string> = {
  FROZEN: '已冻结，待批准',
  APPROVED: '已批准，待提交',
  SUBMITTING: '提交结果待确认',
  CONFIRMED: '平台已确认',
  SIMULATED: '本地模拟完成',
  UNKNOWN: '结果未知，仅可复核',
  REJECTED: '已驳回',
};

const STATUS_TONES: Record<ListingReleaseStatus, string> = {
  FROZEN: 'border-[#60A5FA]/25 bg-[#60A5FA]/10 text-[#BFDBFE]',
  APPROVED: 'border-[#E5A93C]/25 bg-[#E5A93C]/10 text-[#FCD34D]',
  SUBMITTING: 'border-[#F59E0B]/25 bg-[#F59E0B]/10 text-[#FCD34D]',
  CONFIRMED: 'border-[#22C55E]/25 bg-[#22C55E]/10 text-[#86EFAC]',
  SIMULATED: 'border-[#A78BFA]/25 bg-[#A78BFA]/10 text-[#DDD6FE]',
  UNKNOWN: 'border-[#EF4444]/25 bg-[#EF4444]/10 text-[#FCA5A5]',
  REJECTED: 'border-white/[0.12] bg-white/[0.04] text-[#9CA3AF]',
};

function actionKey(action: string): string {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${action}:${suffix}`;
}

function shortSha(value: string): string {
  return value ? `${value.slice(0, 10)}…${value.slice(-6)}` : '—';
}

function releaseSku(release: ListingRelease): string {
  return String(release.frozen.sku || release.frozen.offer_id || '未命名 SKU');
}

function releaseTitle(release: ListingRelease): string {
  return String(release.frozen.title || release.frozen.name || releaseSku(release));
}

export function ListingReleasePanel() {
  const skus = useWorkbenchStore((state) => state.skus);
  const currentUser = useWorkbenchStore((state) => state.currentUser);
  const setNotice = useWorkbenchStore((state) => state.setNotice);
  const [data, setData] = useState<ListingReleaseList | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [skuId, setSkuId] = useState(skus[0]?.id || '');
  const [title, setTitle] = useState(skus[0]?.product_name || '');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState('EUR');
  const [platform, setPlatform] = useState('ozon');
  const [storeRef, setStoreRef] = useState('primary-store');
  const [market, setMarket] = useState('RU');
  const [ozonCategoryId, setOzonCategoryId] = useState('');
  const [ozonTypeId, setOzonTypeId] = useState('');
  const [note, setNote] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolveStatus, setResolveStatus] =
    useState<ListingResolutionStatus>('CONFIRMED');
  const [resolveExternalRef, setResolveExternalRef] = useState('');
  const [resolveReason, setResolveReason] = useState('');
  const [resolveNote, setResolveNote] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState('');

  const sku = useMemo(
    () => skus.find((item) => item.id === skuId) || skus[0] || null,
    [skuId, skus]
  );
  const releases = data?.items || [];
  const selected =
    releases.find((item) => item.id === selectedId) || releases[0] || null;

  const load = async (keepSelection = true) => {
    setLoading(true);
    setError('');
    try {
      const next = await fetchListingReleases();
      setData(next);
      if (!keepSelection || !next.items.some((item) => item.id === selectedId)) {
        setSelectedId(next.items[0]?.id || '');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '上架申请加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(false);
    // Initial load only; subsequent actions refresh explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!skuId && skus[0]) setSkuId(skus[0].id);
  }, [skuId, skus]);

  useEffect(() => {
    if (sku) setTitle(sku.product_name);
  }, [sku]);

  useEffect(() => {
    // 切换申请时收起并清空上一次的核对结论草稿。
    setResolveOpen(false);
    setResolveStatus('CONFIRMED');
    setResolveExternalRef('');
    setResolveReason('');
    setResolveNote('');
    setResolveError('');
  }, [selectedId]);

  const run = async (name: string, operation: () => Promise<ListingRelease>) => {
    setBusy(name);
    setError('');
    try {
      const result = await operation();
      setSelectedId(result.id);
      await load(true);
      setNotice?.({
        type: 'info',
        text: `${releaseSku(result)}：${STATUS_LABELS[result.status]}`,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '操作失败');
    } finally {
      setBusy('');
    }
  };

  const freeze = async (event: FormEvent) => {
    event.preventDefault();
    if (!sku) {
      setError('请先选择 SKU');
      return;
    }
    const numericPrice = Number(price);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setError('请填写大于 0 的售价');
      return;
    }
    const draft = {
      schema: 'listing-draft-v1',
      sku: sku.sku_code,
      title: title.trim(),
      description: sku.selling_points.join('\n'),
      price: numericPrice,
      currency,
      images: sku.source_images,
      selling_points: sku.selling_points,
      target_language: sku.target_lang || 'en',
      brand_id: sku.brand_id || null,
      ...(platform === 'ozon'
        ? {
            description_category_id: ozonCategoryId.trim(),
            type_id: ozonTypeId.trim(),
          }
        : {}),
    };
    await run('freeze', () =>
      freezeListingRelease({
        platform,
        store_ref: storeRef,
        market: market.toUpperCase(),
        draft,
        idempotency_key: actionKey('freeze'),
        note,
      })
    );
  };

  const approve = () => {
    if (!selected) return;
    void run('approve', () =>
      approveListingRelease(selected.id, {
        expected_sha: selected.preview_sha256,
        idempotency_key: actionKey('approve'),
        note: reviewNote,
      })
    );
  };

  const reject = () => {
    if (!selected) return;
    if (!rejectReason.trim()) {
      setError('请填写驳回原因');
      return;
    }
    void run('reject', () =>
      rejectListingRelease(selected.id, {
        expected_sha: selected.preview_sha256,
        idempotency_key: actionKey('reject'),
        reason: rejectReason.trim(),
      })
    );
  };

  const recordResolution = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || selected.status !== 'UNKNOWN') return;
    const externalRef = resolveExternalRef.trim();
    const reason = resolveReason.trim();
    const extraNote = resolveNote.trim();
    if (resolveStatus === 'CONFIRMED' && !externalRef) {
      setResolveError('已创建必须填平台商品 ID');
      return;
    }
    if (resolveStatus === 'REJECTED' && !reason) {
      setResolveError('未创建必须填核对到的原因');
      return;
    }
    // 后端 REJECTED 的 note 就是拒绝原因；选填备注拼在后面。
    const notePayload =
      resolveStatus === 'REJECTED'
        ? extraNote
          ? `${reason}\n备注：${extraNote}`
          : reason
        : extraNote;
    setResolving(true);
    setResolveError('');
    try {
      const result = await resolveListingRelease(selected.id, {
        status: resolveStatus,
        idempotency_key: actionKey('resolve'),
        ...(resolveStatus === 'CONFIRMED' ? { external_ref: externalRef } : {}),
        ...(notePayload ? { note: notePayload.slice(0, 1000) } : {}),
      });
      setResolveOpen(false);
      setResolveExternalRef('');
      setResolveReason('');
      setResolveNote('');
      setSelectedId(result.id);
      await load(true);
      setNotice?.({
        type: 'info',
        text: `${releaseSku(result)}：${STATUS_LABELS[result.status]}`,
      });
    } catch (reason) {
      setResolveError(
        resolveErrorMessage(
          reason instanceof Error ? reason.message : '记录核对结果失败'
        )
      );
    } finally {
      setResolving(false);
    }
  };

  const canRecordResolution =
    resolveStatus === 'CONFIRMED'
      ? resolveExternalRef.trim().length > 0
      : resolveReason.trim().length > 0;

  const submit = () => {
    if (!selected) return;
    void run('submit', () =>
      submitListingRelease(selected.id, {
        expected_sha: selected.preview_sha256,
        payload: selected.frozen,
        idempotency_key: actionKey('submit'),
      })
    );
  };

  const refresh = () => {
    if (!selected) return;
    void run('refresh', () => refreshListingRelease(selected.id));
  };

  const isCreator = Boolean(
    selected && currentUser && selected.created_by === currentUser.id
  );

  return (
    <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,0.95fr)_minmax(420px,1.05fr)]">
      <div className="space-y-4">
        <form
          onSubmit={freeze}
          className="rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5"
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F3F4F6]">创建上架申请</h2>
              <p className="mt-1 text-[11px] leading-5 text-[#7C8496]">
                先冻结完整内容，再由另一名成员批准；冻结后任何字段变化都会被拒绝。
              </p>
            </div>
            <FileLock2 className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">商品 SKU</span>
              <select
                value={sku?.id || ''}
                onChange={(event) => setSkuId(event.target.value)}
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
              >
                {skus.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.sku_code} · {item.product_name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">上架标题</span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">售价</span>
              <input
                aria-label="上架售价"
                type="number"
                min="0.01"
                step="0.01"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
                placeholder="必填"
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#E5A93C]/60"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">币种</span>
              <input
                value={currency}
                maxLength={3}
                onChange={(event) => setCurrency(event.target.value.toUpperCase())}
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 font-mono-tabular text-xs uppercase text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">平台</span>
              <select
                value={platform}
                onChange={(event) => setPlatform(event.target.value)}
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
              >
                <option value="ozon">Ozon</option>
                <option value="amazon">Amazon</option>
                <option value="tiktok">TikTok Shop</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">市场</span>
              <input
                value={market}
                maxLength={16}
                onChange={(event) => setMarket(event.target.value.toUpperCase())}
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 font-mono-tabular text-xs uppercase text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">店铺引用</span>
              <input
                value={storeRef}
                onChange={(event) => setStoreRef(event.target.value)}
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
              />
            </label>
            {platform === 'ozon' && (
              <>
                <label className="block">
                  <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">
                    Ozon 类目 ID
                  </span>
                  <input
                    aria-label="Ozon 类目 ID"
                    inputMode="numeric"
                    value={ozonCategoryId}
                    onChange={(event) => setOzonCategoryId(event.target.value)}
                    placeholder="直连提交时必填"
                    className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 font-mono-tabular text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#E5A93C]/60"
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">
                    Ozon 类型 ID
                  </span>
                  <input
                    aria-label="Ozon 类型 ID"
                    inputMode="numeric"
                    value={ozonTypeId}
                    onChange={(event) => setOzonTypeId(event.target.value)}
                    placeholder="直连提交时必填"
                    className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 font-mono-tabular text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#E5A93C]/60"
                  />
                </label>
              </>
            )}
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">申请备注</span>
              <input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="为什么现在上架"
                className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#E5A93C]/60"
              />
            </label>
          </div>

          {data?.publisher_mode === 'ozon' && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-[#22C55E]/20 bg-[#22C55E]/[0.07] px-3 py-2.5 text-[11px] leading-5 text-[#86EFAC]">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              已配置 Ozon Seller 直连。提交仍会先校验冻结哈希与人工批准，未知结果不会重发。
            </div>
          )}
          {data?.publisher_mode !== 'external' &&
            data?.publisher_mode !== 'ozon' && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-[#A78BFA]/20 bg-[#A78BFA]/[0.07] px-3 py-2.5 text-[11px] leading-5 text-[#DDD6FE]">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {data?.publisher_mode === 'unavailable'
                ? '生产提交网关未配置，提交会返回 503，不会自动改走模拟。'
                : '当前为本地模拟：冻结、批准、幂等与未知态完整可用，但不会写入真实平台。'}
            </div>
          )}

          <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-4">
            <p className="text-[10px] text-[#6B7280]">冻结的是完整草稿及其 SHA-256</p>
            <button
              type="submit"
              disabled={busy === 'freeze' || !sku}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#E5A93C] px-4 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:cursor-wait disabled:opacity-60"
            >
              {busy === 'freeze' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FileLock2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              冻结上架草稿
            </button>
          </div>
        </form>

        {error && (
          <p
            role="alert"
            className="rounded-xl border border-[#EF4444]/25 bg-[#EF4444]/10 px-3 py-2.5 text-xs text-[#FCA5A5]"
          >
            {error}
          </p>
        )}

        <div className="rounded-2xl border border-white/[0.08] bg-[#11141B]">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
            <h2 className="text-xs font-semibold text-[#E5E7EB]">最近申请</h2>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 text-[10px] text-[#7C8496] hover:text-white"
            >
              <RefreshCw
                className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              刷新
            </button>
          </div>
          <div className="max-h-64 overflow-auto p-2">
            {loading && !releases.length ? (
              <p className="px-2 py-6 text-center text-[11px] text-[#6B7280]">
                正在读取上架申请…
              </p>
            ) : !releases.length ? (
              <p className="px-2 py-6 text-center text-[11px] text-[#6B7280]">
                暂无上架申请
              </p>
            ) : (
              releases.map((release) => (
                <button
                  key={release.id}
                  type="button"
                  onClick={() => setSelectedId(release.id)}
                  className={`mb-1 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                    selected?.id === release.id
                      ? 'bg-white/[0.07]'
                      : 'hover:bg-white/[0.035]'
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium text-[#E5E7EB]">
                      {releaseSku(release)} · {releaseTitle(release)}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-[#6B7280]">
                      {release.platform.toUpperCase()} · {release.market} ·{' '}
                      {new Date(release.created_at).toLocaleString('zh-CN')}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[9px] ${STATUS_TONES[release.status]}`}
                  >
                    {STATUS_LABELS[release.status]}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      <section className="rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F3F4F6]">审批与提交</h2>
        </div>
        {!selected ? (
          <div className="mt-4 flex min-h-72 items-center justify-center rounded-xl border border-dashed border-white/[0.08] px-6 text-center text-[11px] leading-6 text-[#596273]">
            选择或创建一份申请后，在这里完成独立批准、拒绝、提交和未知态复核。
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-[#F3F4F6]">
                    {releaseSku(selected)} · {releaseTitle(selected)}
                  </p>
                  <p className="mt-1 text-[10px] text-[#6B7280]">
                    {selected.platform.toUpperCase()} / {selected.store_ref} /{' '}
                    {selected.market}
                  </p>
                </div>
                <span
                  className={`rounded-md border px-2 py-1 text-[10px] ${STATUS_TONES[selected.status]}`}
                >
                  {STATUS_LABELS[selected.status]}
                </span>
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-2 text-[10px]">
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">冻结哈希</dt>
                  <dd className="mt-1 font-mono-tabular text-[#D1D5DB]">
                    {shortSha(selected.preview_sha256)}
                  </dd>
                </div>
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">提交尝试</dt>
                  <dd className="mt-1 font-mono-tabular text-[#D1D5DB]">
                    {selected.attempts} 次
                  </dd>
                </div>
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">批准人</dt>
                  <dd className="mt-1 truncate text-[#D1D5DB]">
                    {selected.approved_by || '尚未批准'}
                  </dd>
                </div>
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">批准有效期</dt>
                  <dd className="mt-1 text-[#D1D5DB]">
                    {selected.approval_expires_at
                      ? new Date(selected.approval_expires_at).toLocaleString('zh-CN')
                      : '—'}
                  </dd>
                </div>
              </dl>
              <details className="mt-3 rounded-lg border border-white/[0.06] px-3 py-2">
                <summary className="cursor-pointer text-[10px] text-[#9CA3AF]">
                  查看冻结内容
                </summary>
                <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all text-[10px] leading-5 text-[#7C8496]">
                  {JSON.stringify(selected.frozen, null, 2)}
                </pre>
              </details>
              {selected.note && (
                <p className="mt-3 text-[11px] leading-5 text-[#9CA3AF]">
                  备注：{selected.note}
                </p>
              )}
              {selected.rejection_reason && (
                <p className="mt-3 rounded-lg border border-[#EF4444]/20 bg-[#EF4444]/[0.06] px-3 py-2 text-[11px] text-[#FCA5A5]">
                  驳回原因：{selected.rejection_reason}
                </p>
              )}
              {selected.status === 'UNKNOWN' && (
                <div className="mt-3 space-y-3">
                  <div className="flex gap-2 rounded-lg border border-[#EF4444]/20 bg-[#EF4444]/[0.06] px-3 py-2 text-[11px] leading-5 text-[#FCA5A5]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      平台结果未知。请先查询原申请或平台任务，系统禁止用新幂等键自动重发；
                      核对后可以把结论记回来，避免内容被永久冻结。
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setResolveError('');
                        setResolveOpen((current) => !current);
                      }}
                      aria-expanded={resolveOpen}
                      className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#E5A93C]/30 bg-[#E5A93C]/10 px-3 text-xs font-semibold text-[#FCD34D] transition-colors hover:bg-[#E5A93C]/15"
                    >
                      {resolveOpen ? (
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      记录核对结果
                    </button>
                    <span className="text-[10px] leading-4 text-[#6B7280]">
                      系统不会重发；这里只记录你在平台后台核对到的事实。
                    </span>
                  </div>
                  {resolveOpen && (
                    <form
                      onSubmit={recordResolution}
                      className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0D1016] p-3.5"
                    >
                      <fieldset>
                        <legend className="text-[11px] text-[#AEB5C2]">核对结果</legend>
                        <div className="mt-2 flex flex-wrap gap-3">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#E5E7EB]">
                            <input
                              type="radio"
                              name="listing-resolve-status"
                              value="CONFIRMED"
                              aria-label="已创建"
                              checked={resolveStatus === 'CONFIRMED'}
                              onChange={() => setResolveStatus('CONFIRMED')}
                              className="accent-[#E5A93C]"
                            />
                            已创建（平台有商品 ID）
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#E5E7EB]">
                            <input
                              type="radio"
                              name="listing-resolve-status"
                              value="REJECTED"
                              aria-label="未创建"
                              checked={resolveStatus === 'REJECTED'}
                              onChange={() => setResolveStatus('REJECTED')}
                              className="accent-[#E5A93C]"
                            />
                            未创建（平台没有这份商品）
                          </label>
                        </div>
                      </fieldset>
                      {resolveStatus === 'CONFIRMED' ? (
                        <label className="block">
                          <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">
                            平台商品 ID（必填）
                          </span>
                          <input
                            aria-label="平台商品 ID"
                            value={resolveExternalRef}
                            maxLength={200}
                            onChange={(event) => setResolveExternalRef(event.target.value)}
                            placeholder="例如 Ozon product_id / 平台商品编号"
                            className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#E5A93C]/60"
                          />
                          {!resolveExternalRef.trim() && (
                            <span className="mt-1 block text-[10px] text-[#F59E0B]">
                              已创建必须填平台商品 ID
                            </span>
                          )}
                        </label>
                      ) : (
                        <label className="block">
                          <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">
                            核对到的事实 / 拒绝原因（必填）
                          </span>
                          <textarea
                            aria-label="未创建原因"
                            rows={2}
                            maxLength={800}
                            value={resolveReason}
                            onChange={(event) => setResolveReason(event.target.value)}
                            placeholder="例如平台返回库存同步失败，未创建商品"
                            className="w-full resize-none rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 py-2 text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#E5A93C]/60"
                          />
                          {!resolveReason.trim() && (
                            <span className="mt-1 block text-[10px] text-[#F59E0B]">
                              未创建必须填原因
                            </span>
                          )}
                        </label>
                      )}
                      <label className="block">
                        <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">
                          备注（选填）
                        </span>
                        <input
                          aria-label="核对备注"
                          value={resolveNote}
                          maxLength={200}
                          onChange={(event) => setResolveNote(event.target.value)}
                          className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
                        />
                      </label>
                      {resolveError && (
                        <p
                          role="alert"
                          data-testid="listing-resolve-error"
                          className="rounded-lg border border-[#EF4444]/25 bg-[#EF4444]/10 px-3 py-2 text-[11px] text-[#FCA5A5]"
                        >
                          {resolveError}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={!canRecordResolution || resolving}
                          className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#E5A93C] px-4 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {resolving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {resolving ? '提交中…' : '提交核对结果'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setResolveOpen(false)}
                          disabled={resolving}
                          className="inline-flex h-9 items-center rounded-lg border border-white/[0.1] px-3 text-xs text-[#D1D5DB] transition-colors hover:bg-white/[0.05] disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

            {selected.status === 'FROZEN' && (
              <div className="space-y-2.5">
                <label className="block">
                  <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">
                    批准备注
                  </span>
                  <textarea
                    value={reviewNote}
                    onChange={(event) => setReviewNote(event.target.value)}
                    rows={2}
                    className="w-full resize-none rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 py-2 text-xs text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={approve}
                    disabled={isCreator || busy === 'approve'}
                    title={isCreator ? '申请人不能批准自己的申请' : undefined}
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#22C55E] px-4 text-xs font-semibold text-[#07140A] hover:bg-[#4ADE80] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy === 'approve' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    {isCreator ? '申请人不可自批' : '独立批准'}
                  </button>
                  <button
                    type="button"
                    onClick={reject}
                    disabled={busy === 'reject'}
                    className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#EF4444]/30 px-3 text-xs text-[#FCA5A5] hover:bg-[#EF4444]/10 disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    驳回
                  </button>
                </div>
                <input
                  aria-label="驳回原因"
                  value={rejectReason}
                  onChange={(event) => setRejectReason(event.target.value)}
                  placeholder="驳回时必须填写原因"
                  className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#EF4444]/50"
                />
              </div>
            )}

            <div className="flex flex-wrap gap-2 border-t border-white/[0.06] pt-4">
              {selected.status === 'APPROVED' && (
                <button
                  type="button"
                  onClick={submit}
                  disabled={busy === 'submit'}
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#E5A93C] px-4 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:cursor-wait disabled:opacity-60"
                >
                  {busy === 'submit' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  提交冻结内容
                </button>
              )}
              <button
                type="button"
                onClick={refresh}
                disabled={busy === 'refresh'}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/[0.1] px-3 text-xs text-[#D1D5DB] hover:bg-white/[0.05] disabled:opacity-50"
              >
                {busy === 'refresh' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Clock3 className="h-3.5 w-3.5" />
                )}
                只读复核
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
