import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { verifyRenderReceipt, type RenderReceipt } from '../api/client';

interface Props {
  receipt: RenderReceipt;
  canVerify: boolean;
  verified: boolean;
  onVerified: () => void;
}

export function RenderReceiptReview({ receipt, canVerify, verified, onVerified }: Props) {
  const formId = useId();
  const [expanded, setExpanded] = useState(false);
  const [enteredRunId, setRunId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const runId = receipt.run_id || enteredRunId;
  const canQuery = canVerify && receipt.can_query !== false;

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (verified && expanded) feedback.current?.focus();
  }, [verified, expanded]);

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const value = runId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(value)) {
      setError('请输入有效的远端任务号');
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      await verifyRenderReceipt(receipt, value, controller.signal);
      if (!controller.signal.aborted) onVerified();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '读取渲染服务回执失败');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded-md border border-[#E5A93C]/25 bg-[#E5A93C]/5 px-2.5 py-2 text-xs">
      {!verified && (
        <>
          {canQuery ? (
            <button type="button" id={`${formId}-label`} aria-expanded={expanded} aria-controls={formId}
              disabled={busy} onClick={() => setExpanded(!expanded)}
              className="font-medium text-[#F3C969] hover:underline disabled:opacity-60">
              {receipt.restored ? '恢复后核对远端回执' : '核对远端回执'}
            </button>
          ) : <span className="font-medium text-[#F3C969]">{receipt.restored ? '恢复后待核对' : '远端回执待核对'}</span>}
          <p className="mt-1 text-[#A6ADBC]">原请求编号</p>
          <code className="block select-all [overflow-wrap:anywhere] text-[11px] text-[#E5E7EB]">{receipt.request_id}</code>
          {receipt.can_query === false && <p className="mt-1 text-[#A6ADBC]">恢复原渲染服务配置后即可查询。</p>}
          {canQuery && (
            <form id={formId} aria-labelledby={`${formId}-label`} hidden={!expanded}
              onSubmit={(event) => void verify(event)} className="mt-2">
              <label htmlFor={`${formId}-run`} className="block text-[#E5E7EB]">远端任务号</label>
              <input id={`${formId}-run`} name="run_id" value={runId} spellCheck={false} autoComplete="off"
                autoCapitalize="none" autoCorrect="off" enterKeyHint="done"
                maxLength={256} required readOnly={busy || Boolean(receipt.run_id)} aria-invalid={Boolean(error)}
                aria-describedby={error ? `${formId}-error` : undefined}
                onChange={(event) => { setRunId(event.currentTarget.value); setError(''); }}
                className="mt-1 block w-full rounded border border-white/15 bg-[#11131A] px-2 py-1.5 text-[#F3F4F6] outline-offset-2 aria-[invalid=true]:border-[#FCA5A5]" />
              <p id={`${formId}-error`} role="alert" className={error ? 'mt-1 text-[#FCA5A5]' : 'sr-only'}>{error}</p>
              <button type="submit" disabled={busy}
                className="mt-2 rounded border border-[#E5A93C]/40 px-2 py-1 text-[#F3C969] hover:bg-[#E5A93C]/10 disabled:opacity-60">
                {busy ? '正在查询回执…' : '查询并确认已结束'}
              </button>
            </form>
          )}
        </>
      )}
      <p role="status" ref={feedback} tabIndex={-1} className={verified ? 'text-[#86EFAC]' : 'sr-only'}>
        {verified ? '已核对远端任务结束。' : ''}
      </p>
    </div>
  );
}
