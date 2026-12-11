import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  actOnFbs, downloadFbsLabels, freezeFbs, readFbsHandover, readFbsLabel, readFbsLedger, readFbsQuote,
  type FbsAction, type FbsBox, type FbsLabelResult, type FbsProduct, type FbsQuote, type FbsRelease,
} from '../api/ozonFbs';
import { translateOzonError } from '../api/listing';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

const surface = 'min-w-0 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5';
const input = 'min-h-10 w-full min-w-0 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none disabled:opacity-50';
const button = 'min-h-10 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-45';
const mainButton = 'min-h-10 rounded-xl bg-[var(--ef-primary)] px-3.5 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45';
const muted = 'text-xs leading-5 text-[var(--ef-ink-muted)]';
const statusLabels: Record<string, string> = {
  FROZEN: '待独立审批', APPROVED: '已批准', SUBMITTING: '等待 Ozon 回执', UNKNOWN: '待核对备货结果',
  CONFIRMED: '已核对备货', REJECTED: '已驳回或备货失败',
};
const postingLabels: Record<string, string> = {
  awaiting_packaging: '待备货', awaiting_deliver: '待交运', acceptance_in_progress: '平台验收中',
  delivering: '配送中', delivered: '已送达', cancelled: '已取消',
};
const documentLabels = {
  ready: '单据已生成', in_process: '单据生成中', error: '单据生成失败', cancelled: '单据已取消', unknown: '单据状态待核对',
};
const errors: Record<string, string> = {
  ozon_fbs_writes_not_authorized: '当前工作区的 FBS 发货授权未启用或已变更。',
  ozon_fbs_posting_unsupported: '货件需要特殊处理。请在 Seller 后台核对物流方式、称重、申报或商品标识要求。',
  ozon_fbs_read_unavailable: '暂时无法读取 Seller 货件，请稍后重新读取。',
  ozon_fbs_posting_mismatch: 'Seller 返回的货件身份或包裹编号不匹配。',
  ozon_fbs_not_awaiting_packaging: '该货件已离开待备货状态，请在台账回读结果。',
  ozon_fbs_limits_unavailable: 'Seller 未返回可核验的收货点限制。',
  ozon_fbs_limits_exceeded: '至少一个包裹的实测尺寸或重量超出收货点限制。',
  ozon_fbs_quantities_mismatch: '各包裹的商品与数量必须与订单明细相符。',
  ozon_fbs_snapshot_changed: '货件、商品数量或收货点限制已变化，请重新读取并冻结。',
  ozon_fbs_readback_required: '请先回读，核对全部包裹的备货结果。',
  ozon_fbs_labels_unavailable: '暂时无法读取包裹标签，请稍后重试。',
  ozon_fbs_labels_create_unknown: 'Seller 未返回标签任务编号。请在 Seller 后台核对或下载标签。',
  ozon_fbs_scan_invalid: '请重新扫描或输入 Ozon 标签码。',
  ozon_fbs_scan_not_found: 'Seller 未查到这个标签码，请核对标签后重扫。',
  ozon_fbs_scan_outside_release: '这个标签不属于本申请的包裹。',
  ozon_fbs_scan_not_package_label: '扫描内容与 Seller 的包裹标签不符，请扫描外包装标签。',
  ozon_fbs_scan_mismatch: '包裹资料与已确认的申请不符，请先回读货件状态。',
  ozon_fbs_act_id_invalid: '请输入 Seller 单据编号，确认编号在有效范围内。',
  ozon_fbs_handover_mismatch: 'Seller 暂未返回可核对的本申请包裹，请核对单据编号和 Seller 单据明细。',
  listing_release_self_approval: '请由申请人以外的成员批准或确认。',
  listing_preparation_review_required: '请核对全部包裹的货品、数量和实测数据。',
};

const measurements = [
  ['length_mm', '长（mm）'], ['width_mm', '宽（mm）'], ['height_mm', '高（mm）'], ['weight_g', '重量（g）'],
] as const;
type Measure = (typeof measurements)[number][0];
type BoxDraft = { id: string; dimensions: Record<Measure, string>; counts: Record<string, string> };
type FeedbackArea = 'form' | 'ledger' | 'labels' | 'scan';

function boxFor(products: FbsProduct[] = []): BoxDraft {
  return {
    id: crypto.randomUUID(), dimensions: { length_mm: '', width_mm: '', height_mm: '', weight_g: '' },
    counts: Object.fromEntries(products.map(({ sku, quantity }) => [sku, String(quantity)])),
  };
}

function boxToRequest(draft: BoxDraft): FbsBox {
  return {
    length_mm: Number(draft.dimensions.length_mm), width_mm: Number(draft.dimensions.width_mm),
    height_mm: Number(draft.dimensions.height_mm), weight_g: Number(draft.dimensions.weight_g),
    products: Object.entries(draft.counts).filter(([, quantity]) => Number(quantity) > 0)
      .map(([sku, quantity]) => ({ sku, quantity: Number(quantity) })),
  };
}

function Counts({ products }: { products: FbsProduct[] }) {
  return (
    <ul className="space-y-1">
      {products.map((row) => <li key={row.sku} className="flex justify-between gap-2 text-xs text-[var(--ef-ink-secondary)]">
        <span className="min-w-0 break-words">{row.name || row.offer_id || `SKU ${row.sku}`}</span>
        <span className="shrink-0 font-mono-tabular text-[var(--ef-ink)]">{row.quantity} 件</span>
      </li>)}
    </ul>
  );
}

const actionMessages: Record<FbsAction, string> = {
  approve: '已记录批准。', reject: '已记录驳回。', submit: '已提交冻结包裹。',
  'shipment-readback': '已更新货件回读。', resolve: '已记录核对结论。',
};

export function OzonFbsPanel({ initialReleaseId }: { initialReleaseId?: string }) {
  const user = useWorkbenchStore((state) => state.currentUser);
  const revision = useWorkbenchStore((state) => state.listingReleaseVersion);
  const connection = useWorkbenchStore((state) => state.sseConnectionVersion);
  const canWrite = user?.role === 'admin' || user?.role === 'editor';
  const canReview = Boolean(user && user.role !== 'viewer');
  const [items, setItems] = useState<FbsRelease[]>([]);
  const [posting, setPosting] = useState('');
  const [quote, setQuote] = useState<FbsQuote | null>(null);
  const [boxes, setBoxes] = useState<BoxDraft[]>([]);
  const [measured, setMeasured] = useState(false);
  const [selectedId, setSelectedId] = useState(initialReleaseId ?? '');
  const [checkedId, setCheckedId] = useState('');
  const [reason, setReason] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [labelBatches, setLabelBatches] = useState<Record<string, FbsLabelResult>>({});
  const [reload, setReload] = useState(0);
  const busy = useRef(false);
  const operationKeys = useRef(new Map<string, string>());
  const version = useRef(0);
  const [feedback, setFeedback] = useState<{ area: FeedbackArea; text: string; error: boolean; working?: boolean }>();
  const selected = items.find((item) => item.id === selectedId);
  const latest = selected?.readback?.latest;
  const handover = selected?.readback?.handover;
  const labelScans = selected?.readback?.label_scans;
  const matchedPostings = selected?.result.resolution_evidence?.shipment.postings ?? [];

  useEffect(() => {
    const abort = new AbortController();
    const started = version.current;
    void readFbsLedger(abort.signal, initialReleaseId)
      .then((data) => {
        if (abort.signal.aborted) return;
        if (started === version.current) {
          setItems(data.items);
          setEnabled(data.writes_enabled);
        }
        setListError('');
      })
      .catch(() => { if (!abort.signal.aborted) setListError('发货台账暂时无法读取。'); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [revision, connection, reload, initialReleaseId]);

  function key(scope: string) {
    const existing = operationKeys.current.get(scope);
    if (existing) return existing;
    const created = crypto.randomUUID();
    operationKeys.current.set(scope, created);
    return created;
  }

  async function run(area: FeedbackArea, task: () => Promise<string>) {
    if (busy.current) return;
    busy.current = true;
    setFeedback({ area, text: '正在处理…', error: false, working: true });
    try {
      setFeedback({ area, text: await task(), error: false });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setFeedback({ area, text: errors[code] || translateOzonError(error, '操作失败，请刷新后重试。'), error: true });
    } finally {
      busy.current = false;
    }
  }

  function downloadLabelBatch(release: FbsRelease, batch: number) {
    const batchKey = `${release.id}/${batch}`;
    const previous = labelBatches[batchKey];
    const numbers = matchedPostings.slice(batch * 20, batch * 20 + 20).map((item) => item.posting_number);
    void run('labels', async () => {
      const result = await downloadFbsLabels(release, numbers, previous?.status === 'FAILED' ? previous.generation : undefined);
      setLabelBatches((current) => ({ ...current, [batchKey]: result }));
      if (result.status === 'PENDING') return 'Seller 正在生成标签。稍后可查询同一任务。';
      if (result.status === 'FAILED') {
        if (!result.missing_postings.length) return 'Seller 未生成完整标签，可重新生成。';
        return `以下包裹缺少标签，可重新生成。${result.missing_postings.join('、')}`;
      }
      return '已下载 Ozon 标签。';
    });
  }

  function save(item: FbsRelease) {
    version.current += 1;
    setItems((old) => old.some((entry) => entry.id === item.id)
      ? old.map((entry) => entry.id === item.id ? item : entry) : [item, ...old]);
    setSelectedId(item.id);
  }

  function readQuote(event: FormEvent) {
    event.preventDefault();
    void run('form', async () => {
      setQuote(null);
      setMeasured(false);
      const result = await readFbsQuote(posting.trim());
      setQuote(result);
      setBoxes([boxFor(result.products)]);
      return '已读取货件和收货点限制。';
    });
  }

  function freeze(event: FormEvent) {
    event.preventDefault();
    if (!enabled || !canWrite || !quote || !measured) return;
    void run('form', async () => {
      const packages = boxes.map(boxToRequest);
      if (packages.some((item) => !item.products.length) || quote.products.some((row) => {
        const total = packages.flatMap((item) => item.products).filter((product) => product.sku === row.sku)
          .reduce((sum, product) => sum + product.quantity, 0);
        return total !== row.quantity;
      })) throw new Error('ozon_fbs_quantities_mismatch');
      const proposal = { posting_number: quote.posting_number, expected_snapshot_sha256: quote.snapshot_sha256,
        measured_packages: true as const, packages };
      const scope = JSON.stringify(proposal);
      save(await freezeFbs({ ...proposal, idempotency_key: key(scope) }));
      operationKeys.current.delete(scope);
      setMeasured(false);
      return '包裹已冻结，请由另一位成员独立审批。';
    });
  }

  function act(action: FbsAction, extras: Record<string, unknown> = {}) {
    if (!selected) return;
    void run('ledger', async () => {
      const payload = action === 'shipment-readback' ? {} : {
        expected_sha: selected.preview_sha256, idempotency_key: key(`${selected.id}:${action}`), ...extras,
      };
      const saved = await actOnFbs(selected.id, action, payload);
      save(saved);
      setReason('');
      if (action === 'submit' && quote?.posting_number === saved.posting_number) setQuote(null);
      return actionMessages[action];
    });
  }

  function readHandover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const actId = String(new FormData(event.currentTarget).get('act_id') ?? '').trim();
    void run('ledger', async () => {
      save(await readFbsHandover(selected.id, actId));
      return '已更新交运单据核对记录。';
    });
  }

  function scanLabel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || busy.current) return;
    const field = event.currentTarget.elements.namedItem('barcode');
    if (!(field instanceof HTMLInputElement)) return;
    if (!field.value.trim()) {
      field.value = '';
      field.focus();
      setFeedback({ area: 'scan', text: errors.ozon_fbs_scan_invalid, error: true });
      return;
    }
    const barcode = field.value;
    field.value = '';
    field.focus();
    void run('scan', async () => {
      const result = await readFbsLabel(selected.id, barcode);
      save(result.release);
      const status = result.release.readback?.label_scans?.[result.posting_number]?.posting_status;
      return `标签对应包裹 ${result.posting_number}${status ? ` · ${postingLabels[status] ?? status}` : ''}`;
    });
  }

  function updateBox(id: string, next: (box: BoxDraft) => BoxDraft) {
    setBoxes((old) => old.map((box) => box.id === id ? next(box) : box));
    setMeasured(false);
  }

  function feedbackFor(area: FeedbackArea) {
    if (feedback?.area !== area) return null;
    const isWarning = !feedback.error && feedback.text.includes('缺少标签');
    return (
      <p
        role={feedback.error ? 'alert' : 'status'}
        className={
          isWarning
            ? 'mt-3 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs leading-5 text-[var(--ef-ink)]'
            : `mt-3 text-xs leading-5 ${feedback.error ? 'text-[var(--ef-blocked)]' : 'text-[var(--ef-ink-secondary)]'}`
        }
      >
        {feedback.text}
      </p>
    );
  }

  const working = Boolean(feedback?.working);

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <section className={surface} aria-label="Ozon FBS 备货申请">
        <h2 className="text-sm font-semibold text-[var(--ef-ink)]">Ozon FBS 备货申请</h2>
        {!loading && !enabled && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink-secondary)]">
            <span>本工作区的发货写入未启用。</span>
            <button
              type="button"
              onClick={() => useWorkbenchStore.getState().setActiveView('settings')}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
            >
              前往设置配置
            </button>
          </div>
        )}
        <form onSubmit={readQuote} className="mt-4 space-y-2.5">
          <label className="block text-xs font-medium text-[var(--ef-ink-secondary)]">
            Ozon 货件编号
            <input className={`mt-1.5 font-mono-tabular ${input}`} value={posting} autoComplete="off" required
              onChange={(event) => { setPosting(event.target.value); setQuote(null); }} disabled={working} />
          </label>
          <button className={button} disabled={working} type="submit">读取货件与限制</button>
        </form>
        {quote && (
          <div className="mt-4 space-y-3">
            <p className={`break-words font-mono-tabular ${muted}`}>货件 {quote.posting_number} · {quote.store_ref}</p>
            <Counts products={quote.products} />
            <dl className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-xs text-[var(--ef-ink)]">
              <div><dt className={muted}>包裹尺寸上限</dt><dd className="font-mono-tabular">{quote.limits.length_mm} × {quote.limits.width_mm} × {quote.limits.height_mm} mm</dd></div>
              <div><dt className={muted}>包裹重量范围</dt><dd className="font-mono-tabular">{quote.limits.min_weight_g}–{quote.limits.max_weight_g} g</dd></div>
              {quote.limits.max_posting_price_rub !== undefined && <div><dt className={muted}>收货点货值上限</dt><dd className="font-mono-tabular">{quote.limits.max_posting_price_rub} RUB</dd></div>}
              {quote.limits.min_posting_price_rub !== undefined && <div><dt className={muted}>收货点货值下限</dt><dd className="font-mono-tabular">{quote.limits.min_posting_price_rub} RUB</dd></div>}
            </dl>
            {canWrite && enabled && (
              <form onSubmit={freeze} className="space-y-3">
                {boxes.map((box, index) => (
                  <fieldset key={box.id} className="min-w-0 space-y-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3" disabled={working}>
                    <legend className="px-1 text-xs font-semibold text-[var(--ef-ink)]">包裹 {index + 1}</legend>
                    <div className="grid grid-cols-2 gap-3">
                      {measurements.map(([field, label]) => (
                        <label className={muted} key={field}>{label}
                          <input className={`mt-1 font-mono-tabular ${input}`} type="number" inputMode="numeric" min="1" step="1" required
                            value={box.dimensions[field]} onChange={(event) => updateBox(box.id, (current) => ({
                              ...current, dimensions: { ...current.dimensions, [field]: event.target.value },
                            }))} />
                        </label>
                      ))}
                    </div>
                    {quote.products.map((row) => (
                      <label key={row.sku} className="grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-2 text-xs text-[var(--ef-ink-secondary)]">
                        <span className="break-words">{row.name || row.offer_id || row.sku} 数量</span>
                        <input type="number" inputMode="numeric" min="0" max={row.quantity} step="1" className={`font-mono-tabular ${input}`}
                          value={box.counts[row.sku] ?? ''} onChange={(event) => updateBox(box.id, (current) => ({
                            ...current, counts: { ...current.counts, [row.sku]: event.target.value },
                          }))} />
                      </label>
                    ))}
                    {boxes.length > 1 && <button className={button} type="button" onClick={() => {
                      setBoxes((old) => old.filter((item) => item.id !== box.id)); setMeasured(false);
                    }}>移除包裹 {index + 1}</button>}
                  </fieldset>
                ))}
                <button className={button} disabled={working || boxes.length >= 100} type="button" onClick={() => {
                  setBoxes((old) => [...old, boxFor()]); setMeasured(false);
                }}>添加包裹</button>
                <label className="flex min-h-10 items-center gap-2 text-xs text-[var(--ef-ink-secondary)]">
                  <input type="checkbox" className="accent-[var(--ef-primary)]" checked={measured}
                    onChange={(event) => setMeasured(event.target.checked)} />
                  已按实物核对各包裹尺寸、重量、数量及收货点限制
                </label>
                <button className={mainButton} type="submit" disabled={working || !measured}>冻结包裹申请</button>
              </form>
            )}
          </div>
        )}
        {feedbackFor('form')}
      </section>

      <section className={surface} aria-label="FBS 发货台账">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">FBS 发货台账</h2>
          <button type="button" className={button} onClick={() => setReload((value) => value + 1)}>刷新台账</button>
        </div>
        {listError && <p role="alert" className="mt-2 text-xs text-[var(--ef-blocked)]">{listError}</p>}
        {initialReleaseId && selectedId === initialReleaseId && !loading && !listError && !selected && (
          <p role="status" className="mt-3 text-xs text-[var(--ef-ink-secondary)]">找不到原申请。请返回运营智能刷新建议。</p>
        )}
        {!items.length && !listError && <p className={`mt-3 ${muted}`}>{loading ? '正在读取台账…' : '暂无发货申请。'}</p>}
        {items.length > 0 && <ul className="my-3 max-h-64 space-y-2 overflow-auto">
          {items.map((item) => <li key={item.id}>
            <button type="button" aria-pressed={selectedId === item.id} className={`${button} w-full text-left aria-pressed:border-[var(--ef-accent)] aria-pressed:bg-[var(--ef-accent-tint)]`}
              disabled={working} onClick={() => { setSelectedId(item.id); setCheckedId(''); setReason(''); setFeedback(undefined); }}>
              <span className="block break-words font-medium text-[var(--ef-ink)]">{item.posting_number} · {statusLabels[item.status] ?? item.status}</span>
              <time className={`font-mono-tabular ${muted}`} dateTime={item.created_at}>{new Date(item.created_at).toLocaleString('zh-CN')}</time>
            </button>
          </li>)}
        </ul>}
        {selected && <article aria-label="冻结包裹详情" className="space-y-3 border-t border-[var(--ef-border)] pt-4">
          <h3 className="break-words font-mono-tabular text-sm font-semibold text-[var(--ef-ink)]">{selected.posting_number} · {selected.store_ref}</h3>
          <p className={muted}>{selected.approval_expired ? '批准已过期' : statusLabels[selected.status]} · 提交 {selected.attempts} 次</p>
          {selected.preparation.packages.map((box, index) => (
            <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3" key={index}>
              <p className="mb-2 font-mono-tabular text-xs font-medium text-[var(--ef-ink)]">包裹 {index + 1} · {box.length_mm} × {box.width_mm} × {box.height_mm} mm · {box.weight_g} g</p>
              <Counts products={box.products.map((item) => ({
                ...(selected.preparation.before.products.find((row) => row.sku === item.sku) ?? { offer_id: '', name: '' }),
                ...item,
              }))} />
            </div>
          ))}
          {(latest?.postings ?? matchedPostings).map((item) => (
            <p key={item.posting_number} className={`break-words font-mono-tabular ${muted}`}>
              {item.posting_number} · {postingLabels[item.status] ?? item.status}
              {labelScans?.[item.posting_number] && <span className="text-[var(--ef-verified)]"> · 标签已核对</span>}
            </p>
          ))}
          {selected.rejection_reason && <p className={muted}>记录原因 {selected.rejection_reason}</p>}
          <details className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium text-[var(--ef-ink-secondary)]">查看冻结摘要与审批人</summary>
            <p className={`mt-2 break-all font-mono-tabular ${muted}`}>{selected.preview_sha256}</p>
            <p className={muted}>申请人 {selected.created_by}</p>
            {selected.approved_by && <p className={muted}>审批人 {selected.approved_by}</p>}
            {selected.result.resolved_by && <p className={muted}>核对人 {selected.result.resolved_by}</p>}
          </details>
          {selected.status === 'FROZEN' && canReview && (user?.id === selected.created_by
            ? <p className={muted}>请由另一位成员独立批准。</p>
            : <label className="flex min-h-10 items-center gap-2 text-xs text-[var(--ef-ink-secondary)]">
              <input type="checkbox" checked={checkedId === selected.id} className="accent-[var(--ef-primary)]"
                onChange={(event) => setCheckedId(event.target.checked ? selected.id : '')} />
              已核对每个包裹的货品、数量和实测数据
            </label>)}
          {canReview && ['FROZEN', 'APPROVED'].includes(selected.status) && (
            <label className={muted}>驳回原因<input className={`mt-1 ${input}`} value={reason} maxLength={1000}
              onChange={(event) => setReason(event.target.value)} /></label>
          )}
          <div className="flex flex-wrap gap-2">
            {selected.status === 'FROZEN' && canReview && user?.id !== selected.created_by &&
              <button className={mainButton} disabled={working || !enabled || checkedId !== selected.id} type="button"
                onClick={() => act('approve', { reviewed_preparation: true })}>批准冻结包裹</button>}
            {canReview && ['FROZEN', 'APPROVED'].includes(selected.status) &&
              <button className={button} disabled={working || !reason.trim()} type="button"
                onClick={() => act('reject', { reason: reason.trim() })}>驳回申请</button>}
            {selected.status === 'APPROVED' && canWrite &&
              <button className={mainButton} disabled={working || !enabled || selected.approval_expired} type="button"
                onClick={() => act('submit')}>向 Ozon 提交备货</button>}
            {canReview && ['UNKNOWN', 'CONFIRMED'].includes(selected.status) &&
              <button className={button} disabled={working} type="button" onClick={() => act('shipment-readback')}>回读货件状态</button>}
            {selected.status === 'UNKNOWN' && canReview && user?.id !== selected.created_by && latest?.status === 'MATCHED' &&
              <button className={mainButton} disabled={working} type="button" onClick={() => act('resolve', { status: 'CONFIRMED' })}>确认备货已核对</button>}
            {selected.status === 'UNKNOWN' && canReview && user?.id !== selected.created_by && latest?.status === 'FAILED' &&
              <button className={button} disabled={working} type="button" onClick={() => act('resolve', { status: 'REJECTED' })}>记录 Seller 备货失败</button>}
            {selected.status === 'CONFIRMED' && canWrite && matchedPostings.length > 0 &&
              Array.from({ length: Math.ceil(matchedPostings.length / 20) }, (_, batch) => {
                const state = labelBatches[`${selected.id}/${batch}`]?.status;
                const label = state === 'PENDING' ? '查询 Ozon 标签进度'
                  : state === 'FAILED' ? '重新生成 Ozon 标签' : '下载 Ozon 标签';
                return <button className={button} disabled={working} type="button" key={batch}
                  onClick={() => downloadLabelBatch(selected, batch)}>
                  {label}{matchedPostings.length > 20 ? `（第 ${batch + 1} 批）` : ''}
                </button>;
              })}
          </div>
          {feedbackFor('labels')}
          {canReview && selected.status === 'CONFIRMED' && matchedPostings.length > 0 && (
            <form key={selected.id} aria-label="Ozon 包裹标签核对" onSubmit={scanLabel}
              className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
              <label className={`block ${muted}`}>Ozon 包裹标签码
                <input className={`mt-1 font-mono-tabular ${input}`} name="barcode" required maxLength={100} readOnly={working}
                  autoComplete="off" autoCapitalize="none" spellCheck={false} />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button className={button} type="submit" disabled={working}>核对包裹标签</button>
                <p className={`font-mono-tabular ${muted}`}>标签已核对 {matchedPostings.filter((item) => labelScans?.[item.posting_number]).length} / {matchedPostings.length}</p>
              </div>
              {feedbackFor('scan')}
            </form>
          )}
          {selected.status === 'UNKNOWN' && <p className={muted}>等待核对全组包裹，台账会拦截重复提交。</p>}
          {selected.status === 'CONFIRMED' && matchedPostings.length > 0 && (
            <section className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3" aria-label="Seller 交运单据">
              <h3 className="text-xs font-semibold text-[var(--ef-ink)]">Seller 交运单据</h3>
              {canReview && (
                <form key={selected.id} aria-label="回读交运单据" onSubmit={readHandover} className="space-y-2">
                  <label className={`block ${muted}`}>Seller 单据编号
                    <input className={`mt-1 font-mono-tabular ${input}`} name="act_id" defaultValue={handover?.act_id} required
                      inputMode="numeric" autoComplete="off" maxLength={19} pattern="[1-9][0-9]{0,18}" disabled={working} />
                  </label>
                  <button className={button} type="submit" disabled={working}>回读 Seller 交运单据</button>
                </form>
              )}
              {handover && (
                <div className={muted}>
                  <p className="break-all font-mono-tabular">{handover.act_id} · {documentLabels[handover.document_status]}</p>
                  <p className="font-mono-tabular">本单据覆盖 {handover.included_postings.length} / {matchedPostings.length} 个包裹</p>
                  {handover.missing_postings.length > 0 && (
                    <p className="break-words text-[var(--ef-blocked)]">未覆盖包裹 {handover.missing_postings.join('、')}</p>
                  )}
                  <p className="font-mono-tabular">核对时间 <time dateTime={handover.observed_at}>{new Date(handover.observed_at).toLocaleString()}</time></p>
                </div>
              )}
            </section>
          )}
          {feedbackFor('ledger')}
        </article>}
      </section>
    </div>
  );
}
