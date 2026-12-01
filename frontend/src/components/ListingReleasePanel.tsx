import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, FileLock2, Loader2, RefreshCw, Send, X } from 'lucide-react';
import {
  approveListingRelease,
  capabilityGateRows,
  catalogueFootnote,
  fetchListingReleases,
  fetchOperatingContract,
  freezeListingRelease,
  identityColumnEntries,
  identitiesForRelease,
  listingDisplayBadge,
  listingUnknownNotes,
  outcomeRaw,
  refreshListingRelease,
  rejectListingRelease,
  submitListingRelease,
  writeAllowed,
  type ListingRelease,
  type ListingReleaseList,
  type OperatingContractCatalogue,
} from '../api/client';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

const BADGE_TONE = 'border-white/[0.12] bg-white/[0.04] text-[#D1D5DB]';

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

function noticeText(
  release: ListingRelease,
  catalogue: OperatingContractCatalogue | null
): string {
  const badge = listingDisplayBadge(release.status, catalogue);
  return badge ? `${release.id} ${badge}` : release.id;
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
  const [catalogue, setCatalogue] = useState<OperatingContractCatalogue | null>(null);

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
    void fetchOperatingContract().then(setCatalogue);
    // Initial load only; subsequent actions refresh explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!skuId && skus[0]) setSkuId(skus[0].id);
  }, [skuId, skus]);

  useEffect(() => {
    if (sku) setTitle(sku.product_name);
  }, [sku]);

  const run = async (name: string, operation: () => Promise<ListingRelease>) => {
    setBusy(name);
    setError('');
    try {
      const result = await operation();
      setSelectedId(result.id);
      await load(true);
      setNotice?.({
        type: 'info',
        text: noticeText(result, catalogue),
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
    // unclassified sku only. offer_id must not be copied from sku_code.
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
    // Local refresh is not read_success. The gate stays whatever the payload says.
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
              <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">unclassified_sku</span>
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

          {data?.publisher_mode && (
            <p className="mt-4 font-mono text-[11px] text-[#9CA3AF]">
              publisher_mode={data.publisher_mode}
            </p>
          )}
          {data && (
            <p className="mt-1 font-mono text-[11px] text-[#9CA3AF]">
              external_execution_allowed={String(data.external_execution_allowed)}
            </p>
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
              freeze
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
              reload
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
                    <IdentityColumns release={release} />
                    <span className="mt-0.5 block text-[10px] text-[#6B7280]">
                      {release.platform.toUpperCase()} · {release.market} ·{' '}
                      {new Date(release.created_at).toLocaleString('zh-CN')}
                    </span>
                  </span>
                  <StatusBadge status={release.status} catalogue={catalogue} />
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      <section className="rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-[#F3F4F6]">listing_popup</h2>
        </div>
        <CatalogueNote catalogue={catalogue} />
        {!selected ? (
          <div className="mt-4 flex min-h-72 items-center justify-center rounded-xl border border-dashed border-white/[0.08] px-6 text-center text-[11px] leading-6 text-[#596273]">
            wizard_steps=freeze,approve,submit,refresh
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <IdentityColumns release={selected} />
                  <p className="mt-1 text-[10px] text-[#6B7280]">
                    {selected.platform.toUpperCase()} / {selected.store_ref} /{' '}
                    {selected.market}
                  </p>
                </div>
                <StatusBadge status={selected.status} catalogue={catalogue} />
              </div>
              <CapabilityGates contract={selected.contract} />
              <p className="mt-3 font-mono text-[10px] text-[#9CA3AF]">
                marketplace_writes={String(selected.marketplace_writes)}
              </p>
              <p className="mt-1 font-mono text-[10px] text-[#9CA3AF]">
                external_ref={selected.external_ref}
              </p>
              {outcomeRaw(selected.result) && (
                <p className="mt-1 font-mono text-[10px] text-[#9CA3AF]">
                  outcome={outcomeRaw(selected.result)}
                </p>
              )}
              {listingUnknownNotes(selected.status, catalogue).map((line) => (
                <p key={line} className="mt-1 font-mono text-[10px] text-[#D1D5DB]">
                  {line}
                </p>
              ))}
              <dl className="mt-4 grid grid-cols-2 gap-2 text-[10px]">
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">preview_sha256</dt>
                  <dd className="mt-1 font-mono-tabular text-[#D1D5DB]">
                    {shortSha(selected.preview_sha256)}
                  </dd>
                </div>
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">attempts</dt>
                  <dd className="mt-1 font-mono-tabular text-[#D1D5DB]">
                    {selected.attempts}
                  </dd>
                </div>
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">approved_by</dt>
                  <dd className="mt-1 truncate text-[#D1D5DB]">
                    {selected.approved_by || ''}
                  </dd>
                </div>
                <div className="rounded-lg bg-white/[0.035] p-2.5">
                  <dt className="text-[#6B7280]">approval_expires_at</dt>
                  <dd className="mt-1 text-[#D1D5DB]">
                    {selected.approval_expires_at
                      ? new Date(selected.approval_expires_at).toLocaleString('zh-CN')
                      : '—'}
                  </dd>
                </div>
              </dl>
              <details className="mt-3 rounded-lg border border-white/[0.06] px-3 py-2">
                <summary className="cursor-pointer text-[10px] text-[#9CA3AF]">
                  pre_listing_value=frozen_draft
                </summary>
                <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all text-[10px] leading-5 text-[#7C8496]">
                  {JSON.stringify(selected.frozen, null, 2)}
                </pre>
              </details>
              {selected.note && (
                <p className="mt-3 text-[11px] leading-5 text-[#9CA3AF]">
                  note={selected.note}
                </p>
              )}
              {selected.rejection_reason && (
                <p className="mt-3 rounded-lg border border-[#EF4444]/20 bg-[#EF4444]/[0.06] px-3 py-2 text-[11px] text-[#FCA5A5]">
                  rejection_reason={selected.rejection_reason}
                </p>
              )}
            </div>

            {selected.status === 'FROZEN' && (
              <div className="space-y-2.5">
                <label className="block">
                  <span className="mb-1.5 block text-[11px] text-[#AEB5C2]">note</span>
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
                    approve
                  </button>
                  <button
                    type="button"
                    onClick={reject}
                    disabled={busy === 'reject'}
                    className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#EF4444]/30 px-3 text-xs text-[#FCA5A5] hover:bg-[#EF4444]/10 disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    reject
                  </button>
                </div>
                <input
                  aria-label="rejection_reason"
                  value={rejectReason}
                  onChange={(event) => setRejectReason(event.target.value)}
                  placeholder="驳回时必须填写原因"
                  className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none placeholder:text-[#4B5563] focus:border-[#EF4444]/50"
                />
              </div>
            )}

            <div className="flex flex-wrap gap-2 border-t border-white/[0.06] pt-4">
              {selected.status === 'APPROVED' && writeAllowed(selected.contract) === true && (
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
                  submit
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
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                refresh
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function StatusBadge({
  status,
  catalogue,
}: {
  status: string;
  catalogue: OperatingContractCatalogue | null;
}) {
  const text = listingDisplayBadge(status, catalogue);
  if (!text) return null;
  return (
    <span
      data-testid="listing-status-badge"
      className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[9px] ${BADGE_TONE}`}
    >
      {text}
    </span>
  );
}

function IdentityColumns({ release }: { release: ListingRelease }) {
  const entries = identityColumnEntries(identitiesForRelease(release));
  return (
    <span className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[10px] text-[#D1D5DB]">
      {entries.map((entry) => (
        <span key={entry.key} data-testid={`identity-${entry.key}`}>
          {entry.key}={entry.value}
        </span>
      ))}
      <span data-testid="identity-candidate_is_platform_sku">
        candidate_is_platform_sku=false
      </span>
    </span>
  );
}

function CapabilityGates({ contract }: { contract: unknown }) {
  return (
    <div className="mt-3 grid gap-1">
      {capabilityGateRows(contract).map((row) => (
        <p
          key={row.gate}
          data-testid={`gate-${row.gate}`}
          className="font-mono text-[10px] text-[#D1D5DB]"
        >
          {row.gate}={row.value}
          {row.error ? ` ${row.error}` : ''}
        </p>
      ))}
    </div>
  );
}

function CatalogueNote({ catalogue }: { catalogue: OperatingContractCatalogue | null }) {
  return (
    <div className="mt-3 space-y-0.5 font-mono text-[10px] text-[#6B7280]">
      {catalogueFootnote(catalogue).map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
