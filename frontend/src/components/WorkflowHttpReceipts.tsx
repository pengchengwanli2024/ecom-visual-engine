import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { RotateCcw } from 'lucide-react';
import { fetchWorkflowHttpReceipts, recordWorkflowHttpNotApplied, type WorkflowHttpReceipt } from '../api/client';
import { formatWorkflowTimestamp } from '../utils/workflowRun';

function ReceiptReview({ receipt, onReviewed }: {
  receipt: WorkflowHttpReceipt;
  onReviewed: (id: string, resumeReady: boolean) => void;
}) {
  const formId = useId();
  const evidenceField = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [emptyEvidence, setEmptyEvidence] = useState(false);

  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const evidence = evidenceField.current?.value.trim() ?? '';
    if (!evidence) {
      setEmptyEvidence(true);
      setError('请填写接收端的证据编号。');
      evidenceField.current?.focus();
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await recordWorkflowHttpNotApplied(receipt.request_id, evidence, controller.signal, receipt.restored_hold);
      if (!controller.signal.aborted) onReviewed(receipt.request_id, result.resume_ready);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '保存核对结果失败，请再试。');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <button type="button" aria-expanded={expanded} aria-controls={formId} disabled={busy}
        onClick={() => setExpanded(!expanded)}
        className="mt-3 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]">
        记录未写入
      </button>
      <form hidden={!expanded} id={formId} onSubmit={(event) => void submit(event)} className="mt-3 space-y-2.5 border-t border-[var(--ef-border)] pt-3">
        <label className="block max-w-sm text-xs text-[var(--ef-ink-secondary)]">
          接收端证据编号
          <input ref={evidenceField} required maxLength={200} readOnly={busy} autoComplete="off" spellCheck={false}
            aria-invalid={emptyEvidence} aria-describedby={emptyEvidence ? `${formId}-error` : undefined}
            onChange={() => { setError(''); setEmptyEvidence(false); }}
            className="mt-1.5 block w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2.5 py-2 leading-4 text-[var(--ef-ink)] outline-offset-2 focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none aria-[invalid=true]:border-[var(--ef-blocked)]" />
        </label>
        <label className="flex items-start gap-2 text-xs leading-5 text-[var(--ef-ink-secondary)]">
          <input type="checkbox" required disabled={busy} className="mt-1 h-3.5 w-3.5 shrink-0" />
          {receipt.restored_hold
            ? '我已核对接收端原请求和备份之后的同一业务动作，确认未写入。'
            : '我已核对原请求编号，接收端明确确认未写入。'}
        </label>
        <p id={`${formId}-error`} role="alert" className={error ? 'text-xs text-[var(--ef-blocked)]' : 'sr-only'}>{error}</p>
        <button type="submit" disabled={busy}
          className="rounded-full bg-[var(--ef-primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50">
          {busy ? '正在保存…' : '提交核对结果'}
        </button>
      </form>
    </>
  );
}

export function WorkflowHttpReceipts({ skuId, onShowRun }: { skuId: string; onShowRun: (id: string) => void }) {
  const [receipts, setReceipts] = useState<WorkflowHttpReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reviewed, setReviewed] = useState('');
  const successFeedback = useRef<HTMLParagraphElement>(null);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async (showLoading: boolean) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (showLoading) setLoading(true);
    setError('');
    try {
      const next = await fetchWorkflowHttpReceipts(skuId, controller.signal);
      if (!controller.signal.aborted) setReceipts(next);
    } catch {
      if (!controller.signal.aborted) setError('未能读取 HTTP 回执，请刷新后重试。');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [skuId]);

  useEffect(() => {
    void refresh(true);
    return () => request.current?.abort();
  }, [refresh]);

  useEffect(() => {
    if (error || loading || !receipts.some((receipt) => receipt.awaiting_response)) return;
    const timer = setTimeout(() => void refresh(false), 4500);
    return () => clearTimeout(timer);
  }, [receipts, error, loading, refresh]);

  useEffect(() => {
    if (reviewed) successFeedback.current?.focus();
  }, [reviewed]);

  function markReviewed(id: string, resumeReady: boolean) {
    setReceipts((current) => resumeReady
      ? current.map((receipt) => receipt.request_id === id
        ? { ...receipt, resume_ready: true, can_review: false }
        : receipt)
      : current.filter((receipt) => receipt.request_id !== id));
    setReviewed(resumeReady
      ? '已记录未写入。打开原运行后可选择「断点续跑」。'
      : '已记录未写入。后续操作前请核对已完成的节点。');
    void refresh(false);
  }

  return (
    <div className="max-h-[min(55dvh,420px)] space-y-2.5 overflow-y-auto px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-[var(--ef-ink)]">待核对的 HTTP 写入</h3>
        <button type="button" disabled={loading} onClick={() => void refresh(true)}
          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50">
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          刷新回执
        </button>
      </div>
      <p role="status" tabIndex={-1} ref={successFeedback} className={reviewed ? 'rounded-lg border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-2.5 py-2 text-xs text-[var(--ef-verified)]' : 'sr-only'}>
        {reviewed}
      </p>
      {error && <p role="alert" className="text-xs text-[var(--ef-blocked)]">{error}</p>}
      {receipts.length === 0 && !error && !reviewed && (
        <p className="py-2 text-xs text-[var(--ef-ink-muted)]">{loading ? '正在读取回执…' : '当前商品没有待核对的 HTTP 写入。'}</p>
      )}
      {receipts.map((receipt) => (
        <article key={receipt.request_id} className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
            <h4 className="min-w-0 font-mono text-[11px] text-[var(--ef-ink)] [overflow-wrap:anywhere]">
              {receipt.method} {receipt.target_host}
            </h4>
            <span className={receipt.resume_ready
              ? 'rounded-full border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-2 py-0.5 text-[10px] text-[var(--ef-verified)]'
              : 'rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] text-[var(--ef-ink-secondary)]'}>
              {receipt.restored_hold ? '备份恢复待复核' : receipt.resume_ready ? '已核对，可断点续跑'
                : receipt.awaiting_response ? '等待接收端回执' : '结果待核对'}
            </span>
          </div>
          <p className="mt-2 text-[11px] text-[var(--ef-ink-muted)]">原请求编号</p>
          <code className="mt-0.5 block select-all text-xs text-[var(--ef-ink)] [overflow-wrap:anywhere]">{receipt.request_id}</code>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ef-ink-muted)]">
            <time dateTime={receipt.started_at}>{formatWorkflowTimestamp(receipt.started_at)}</time>
            {receipt.run_id && (
              <button type="button" onClick={() => onShowRun(receipt.run_id!)} className="text-[var(--ef-accent)] hover:underline">
                查看原运行
              </button>
            )}
          </div>
          {receipt.restored_hold && (
            <p className="mt-2 text-[11px] leading-4 text-[var(--ef-ink-muted)]">请核对备份之后接收端的写入记录。</p>
          )}
          {!receipt.awaiting_response && !receipt.resume_ready && (receipt.can_review
            ? <ReceiptReview receipt={receipt} onReviewed={markReviewed} />
            : <p className="mt-2 text-[11px] leading-4 text-[var(--ef-ink-muted)]">请由另一位工作区管理员核对接收端记录。</p>)}
        </article>
      ))}
    </div>
  );
}
