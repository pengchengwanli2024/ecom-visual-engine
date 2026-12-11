import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, CircleDollarSign } from 'lucide-react';
import {
  changeOzonPriceRelease, fetchOzonPriceReleases, fetchReleases, freezeOzonPrice, quoteOzonPrice,
  translateOzonError, type ListingRelease, type OzonPriceQuote, type OzonPriceRelease,
} from '../api/listing';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

const panel = 'min-w-0 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5';
const field = 'mt-1.5 min-h-10 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none disabled:opacity-50';
const primary = 'min-h-10 rounded-xl bg-[var(--ef-primary)] px-3.5 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45';
const secondary = 'min-h-10 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-45';
const muted = 'text-xs leading-5 text-[var(--ef-ink-muted)]';

const statusLabels: Record<string, string> = {
  FROZEN: '待独立审批', APPROVED: '已批准', SUBMITTING: '等待 Ozon 回执',
  UNKNOWN: '待核对售价', CONFIRMED: '已核对新价', REJECTED: '已驳回',
};

const priceErrors: Record<string, string> = {
  ozon_price_catalog_unverified: '商品身份尚未独立核对。请先在上架台账核对 Ozon 卡片。',
  ozon_price_writes_not_authorized: '当前店铺的改价授权未启用或已变更。',
  ozon_price_read_unavailable: '暂时无法读取 Ozon 售价，请稍后重新读取。',
  ozon_price_read_mismatch: 'Ozon 返回的商品身份或币种与申请不一致。',
  ozon_price_baseline_changed: 'Ozon 当前售价已变化，请重新读取并冻结新申请。',
  ozon_price_invalid: '请输入大于 0、最多两位小数的售价。',
  ozon_price_unchanged: '新售价与当前售价相同。',
  ozon_price_readback_required: '请先读取并核对与冻结新价一致的 Ozon 售价。',
  listing_release_self_approval: '请由申请人以外的成员批准或确认。',
  listing_preparation_review_required: '请核对商品身份、原价和新价后再批准。',
  listing_release_unknown_requires_refresh: '该商品有一笔结果未知的提交。请先核对原记录。',
};

function message(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  return priceErrors[code] || translateOzonError(error, '操作失败，请刷新后重试。');
}

function priceLabel(release: OzonPriceRelease): string {
  return release.approval_expired ? '批准已过期' : statusLabels[release.status] ?? release.status;
}

function PricePair({ before, after, currency }: { before: string; after: string; currency: string }) {
  return (
    <div className="relative rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
      <ArrowRight aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 text-[var(--ef-ink-muted)]" />
      <dl className="grid grid-cols-2 gap-8">
        <div>
          <dt className={muted}>原售价</dt>
          <dd className="mt-1 break-words font-mono-tabular text-sm text-[var(--ef-ink-secondary)]">{before} {currency}</dd>
        </div>
        <div>
          <dt className={muted}>冻结新售价</dt>
          <dd className="mt-1 break-words font-mono-tabular text-sm font-semibold text-[var(--ef-ink)]">{after} {currency}</dd>
        </div>
      </dl>
    </div>
  );
}

type PriceAction = Parameters<typeof changeOzonPriceRelease>[1];
const actionMessages: Record<PriceAction, string> = {
  approve: '已记录批准。', reject: '已记录驳回。', submit: '已提交冻结售价。',
  'price-readback': '已记录 Ozon 售价回读。', resolve: '已记录核对结论。',
};

export function OzonPriceReleasePanel({ initialListingId, initialReleaseId }: {
  initialListingId?: string;
  initialReleaseId?: string;
}) {
  const user = useWorkbenchStore((state) => state.currentUser);
  const ledgerVersion = useWorkbenchStore((state) => state.listingReleaseVersion);
  const connectionVersion = useWorkbenchStore((state) => state.sseConnectionVersion);
  const canWrite = user?.role === 'admin' || user?.role === 'editor';
  const canReview = Boolean(user && user.role !== 'viewer');
  const fieldId = useId();
  const operationKeys = useRef(new Map<string, string>());
  const inFlight = useRef(false);
  const dataVersion = useRef(0);
  const [listings, setListings] = useState<ListingRelease[]>([]);
  const [items, setItems] = useState<OzonPriceRelease[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [listingId, setListingId] = useState(initialListingId ?? '');
  const [selectedId, setSelectedId] = useState(initialReleaseId ?? '');
  const [quote, setQuote] = useState<OzonPriceQuote | null>(null);
  const [newPrice, setNewPrice] = useState('');
  const [reviewedId, setReviewedId] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [feedbackArea, setFeedbackArea] = useState<'form' | 'ledger'>('form');
  const [listError, setListError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const selected = items.find((release) => release.id === selectedId);

  useEffect(() => {
    const controller = new AbortController();
    const started = dataVersion.current;
    void Promise.all([fetchOzonPriceReleases(controller.signal, initialReleaseId), fetchReleases(100, controller.signal)])
      .then(([ledger, catalog]) => {
        if (controller.signal.aborted) return;
        setListings(catalog.items.filter((item) =>
          item.platform === 'ozon' && item.market === 'RU' && item.status === 'CONFIRMED' && item.external_ref));
        if (started === dataVersion.current) {
          setItems(ledger.items);
          setEnabled(ledger.writes_enabled);
        }
        setListError('');
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setListError(message(failure));
      })
      .finally(() => { if (!controller.signal.aborted) setInitialLoading(false); });
    return () => controller.abort();
  }, [ledgerVersion, connectionVersion, reload, initialReleaseId]);

  const operationKey = (scope: string) => {
    const existing = operationKeys.current.get(scope);
    if (existing) return existing;
    const key = crypto.randomUUID();
    operationKeys.current.set(scope, key);
    return key;
  };

  const run = async (area: 'form' | 'ledger', action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedbackArea(area);
    setError('');
    setStatus('');
    try {
      await action();
    } catch (failure) {
      setError(message(failure));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const save = (release: OzonPriceRelease) => {
    dataVersion.current += 1;
    setItems((values) => values.some((item) => item.id === release.id)
      ? values.map((item) => item.id === release.id ? release : item)
      : [release, ...values]);
    setSelectedId(release.id);
  };

  const readQuote = () => run('form', async () => {
    setQuote(null);
    const result = await quoteOzonPrice(listingId);
    setQuote(result);
    setStatus('已读取 Ozon 当前基础售价。');
  });

  const freeze = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!quote || !enabled || !canWrite) return;
    void run('form', async () => {
      const proposal = { listing_id: quote.listing_id, expected_price: quote.price, new_price: newPrice };
      const scope = JSON.stringify(proposal);
      save(await freezeOzonPrice({ ...proposal, idempotency_key: operationKey(scope) }));
      operationKeys.current.delete(scope);
      setNewPrice('');
      setStatus('改价申请已冻结，请由另一位成员独立审批。');
    });
  };

  const change = (action: PriceAction) => {
    if (!selected) return;
    void run('ledger', async () => {
      const payload = action === 'price-readback' ? undefined : {
        expected_sha: selected.preview_sha256,
        idempotency_key: operationKey(`${selected.id}:${action}`),
        ...(action === 'approve' ? { reviewed_preparation: reviewedId === selected.id } : {}),
        ...(action === 'reject' ? { reason: rejectReason.trim() } : {}),
      };
      const saved = await changeOzonPriceRelease(selected.id, action, payload);
      save(saved);
      if (action === 'submit' && quote?.product_id === saved.product_id) {
        setQuote(null);
        setNewPrice('');
      }
      setRejectReason('');
      setStatus(actionMessages[action]);
    });
  };

  const feedback = (area: 'form' | 'ledger') => feedbackArea === area && (
    <>
      <div role="status" className="mt-3 text-xs leading-5 text-[var(--ef-ink-secondary)]">{busy ? '正在处理…' : status}</div>
      {error && <p role="alert" className="mt-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]">{error}</p>}
    </>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section className={panel} aria-labelledby={fieldId + '-heading'}>
        <h2 id={fieldId + '-heading'} className="flex items-center gap-2 text-sm font-semibold text-[var(--ef-ink)]">
          <CircleDollarSign className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" /> Ozon 改价申请
        </h2>
        {!initialLoading && !enabled && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs leading-5 text-[var(--ef-ink-secondary)]">
            <span>当前工作区未启用 Ozon 改价写入。</span>
            <button
              type="button"
              onClick={() => useWorkbenchStore.getState().setActiveView('settings')}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
            >
              前往设置配置
            </button>
          </div>
        )}
        <form onSubmit={freeze} className="mt-4 space-y-4">
          <label className="block text-xs font-medium text-[var(--ef-ink-secondary)]" htmlFor={fieldId + '-listing'}>
            已核对的 Ozon 商品
          </label>
          <select id={fieldId + '-listing'} value={listingId} disabled={busy} className={field + ' !mt-0'}
            onChange={(event) => { setListingId(event.target.value); setQuote(null); setNewPrice(''); setError(''); }}>
            <option value="">选择商品</option>
            {initialListingId && !listings.some((item) => item.id === initialListingId) &&
              <option value={initialListingId}>上架台账选中的商品</option>}
            {listings.map((item) => (
              <option value={item.id} key={item.id}>
                {String(item.frozen.offer_id ?? item.external_ref)} · {item.store_ref}
              </option>
            ))}
          </select>
          {!initialLoading && !listings.length && !initialListingId &&
            <p className={muted}>请先通过上架台账确认 Ozon 商品身份。</p>}
          <button type="button" className={secondary} disabled={busy || !listingId} onClick={() => void readQuote()}>
            读取 Ozon 售价
          </button>
          {quote && (
            <div className="space-y-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
              <div>
                <p className="text-xs text-[var(--ef-ink-secondary)]">基础售价 <strong className="ml-1 font-mono-tabular text-sm text-[var(--ef-ink)]">{quote.price} {quote.currency_code}</strong></p>
                <p className={`mt-1 break-all font-mono-tabular ${muted}`}>商品 ID {quote.product_id} · {quote.store_ref}</p>
                <p className={`mt-1 font-mono-tabular ${muted}`}>{new Date(quote.observed_at).toLocaleString('zh-CN')} 读取</p>
              </div>
              {canWrite && enabled && (
                <>
                  <label htmlFor={fieldId + '-new'} className="block text-xs font-medium text-[var(--ef-ink-secondary)]">新售价（{quote.currency_code}）</label>
                  <input id={fieldId + '-new'} type="text" inputMode="decimal" required maxLength={15}
                    pattern="[0-9]{1,12}([.][0-9]{1,2})?" className={field + ' !mt-1 font-mono-tabular'} value={newPrice} disabled={busy}
                    aria-describedby={fieldId + '-price-help'} onChange={(event) => setNewPrice(event.target.value)} />
                  <p id={fieldId + '-price-help'} className={muted}>大于 0，最多两位小数</p>
                  <button type="submit" className={primary} disabled={busy}>冻结改价申请</button>
                </>
              )}
            </div>
          )}
        </form>
        {feedback('form')}
      </section>

      <section className={panel} aria-labelledby={fieldId + '-ledger'}>
        <div className="flex items-center justify-between gap-3">
          <h2 id={fieldId + '-ledger'} className="text-sm font-semibold text-[var(--ef-ink)]">改价台账</h2>
          <button type="button" className={secondary} onClick={() => setReload((count) => count + 1)}>刷新台账</button>
        </div>
        {listError && <p role="alert" className="mt-3 text-xs leading-5 text-[var(--ef-blocked)]">{listError}</p>}
        {initialReleaseId && selectedId === initialReleaseId && !initialLoading && !listError && !selected && (
          <p role="status" className="mt-3 text-xs text-[var(--ef-ink-secondary)]">找不到原申请。请返回运营智能刷新建议。</p>
        )}
        {initialLoading && <p role="status" className={`mt-3 ${muted}`}>正在读取改价台账…</p>}
        {!initialLoading && !items.length && !listError && <p className={`mt-3 ${muted}`}>暂无改价申请。</p>}
        {items.length > 0 && (
          <ul className="mt-3 max-h-54 space-y-1.5 overflow-auto">
            {items.map((release) => (
              <li key={release.id}>
                <button type="button" disabled={busy} aria-pressed={release.id === selectedId}
                  onClick={() => { setSelectedId(release.id); setReviewedId(''); setRejectReason(''); setError(''); }}
                  className="flex min-h-10 w-full items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2 text-left text-xs text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] aria-pressed:border-[var(--ef-accent)] aria-pressed:bg-[var(--ef-accent-tint)]">
                  <span className="min-w-0 break-words font-mono-tabular font-medium">{release.offer_id} · {release.new_price} {release.currency_code}</span>
                  <span className="shrink-0 text-[var(--ef-ink-muted)]">{priceLabel(release)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {selected && (
          <article aria-label="改价申请详情" className="mt-4 space-y-3 border-t border-[var(--ef-border)] pt-4">
            <h3 className="break-words font-mono-tabular text-sm font-semibold text-[var(--ef-ink)]">{selected.offer_id}</h3>
            <p className={`break-all font-mono-tabular ${muted}`}>商品 ID {selected.product_id} · {selected.store_ref} · {selected.market}</p>
            <PricePair before={selected.preparation.before.price} after={selected.new_price} currency={selected.currency_code} />
            <p className={muted}>{priceLabel(selected)} · 提交 {selected.attempts} 次</p>
            {selected.rejection_reason && <p className={muted}>驳回原因 {selected.rejection_reason}</p>}
            {selected.readback?.latest && (
              <p className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)]">
                最近回读 <span className="font-mono-tabular font-medium">{selected.readback.latest.price} {selected.currency_code}</span> ·
                {' '}{selected.readback.latest.status === 'MATCHED' ? '与冻结新价一致' : '尚未匹配冻结新价'}
              </p>
            )}
            <details className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-[var(--ef-ink-secondary)]">查看冻结与审计记录</summary>
              <dl className="mt-2 grid gap-2 break-all font-mono-tabular text-xs leading-5 text-[var(--ef-ink-secondary)]">
                <div><dt className={muted}>冻结摘要</dt><dd>{selected.preview_sha256}</dd></div>
                <div><dt className={muted}>申请人</dt><dd>{selected.created_by}</dd></div>
                {selected.approved_by && <div><dt className={muted}>审批人</dt><dd>{selected.approved_by}</dd></div>}
                {selected.result.resolved_by && <div><dt className={muted}>核对人</dt><dd>{selected.result.resolved_by}</dd></div>}
                {selected.readback?.latest && <div><dt className={muted}>最近回读摘要</dt><dd>{selected.readback.latest.source_sha256}</dd></div>}
              </dl>
            </details>
            {selected.status === 'FROZEN' && canReview && (
              user?.id === selected.created_by ? <p className={muted}>请由另一位成员独立批准。</p> : (
                <label className="flex items-start gap-2 text-xs leading-5 text-[var(--ef-ink-secondary)]">
                  <input type="checkbox" className="mt-1 accent-[var(--ef-primary)]" checked={reviewedId === selected.id}
                    onChange={(event) => setReviewedId(event.target.checked ? selected.id : '')} />
                  已核对店铺、商品 ID、原售价和冻结新售价
                </label>
              )
            )}
            {canReview && ['FROZEN', 'APPROVED'].includes(selected.status) && (
              <label className="block text-xs font-medium text-[var(--ef-ink-secondary)]">驳回原因
                <input type="text" value={rejectReason} maxLength={1000} disabled={busy}
                  className={field} onChange={(event) => setRejectReason(event.target.value)} />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              {selected.status === 'FROZEN' && canReview && user?.id !== selected.created_by &&
                <button type="button" className={primary} disabled={busy || !enabled || reviewedId !== selected.id}
                  onClick={() => change('approve')}>批准冻结售价</button>}
              {canReview && ['FROZEN', 'APPROVED'].includes(selected.status) &&
                <button type="button" className={secondary} disabled={busy || !rejectReason.trim()}
                  onClick={() => change('reject')}>驳回申请</button>}
              {selected.status === 'APPROVED' && canWrite &&
                <button type="button" className={primary} disabled={busy || !enabled || selected.approval_expired}
                  onClick={() => change('submit')}>提交冻结售价到 Ozon</button>}
              {selected.status === 'UNKNOWN' && canReview &&
                <button type="button" className={secondary} disabled={busy}
                  onClick={() => change('price-readback')}>回读 Ozon 售价</button>}
              {selected.status === 'UNKNOWN' && selected.readback?.latest?.status === 'MATCHED' &&
                canReview && user?.id !== selected.created_by &&
                <button type="button" className={primary} disabled={busy}
                  onClick={() => change('resolve')}>确认已核对新价</button>}
            </div>
            {feedback('ledger')}
          </article>
        )}
      </section>
    </div>
  );
}
