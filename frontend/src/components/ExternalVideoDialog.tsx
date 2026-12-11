import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { EXTERNAL_MEDIA_PROVIDER_LABEL, importTaskVideo, type ExternalVideoProvider } from '../api/client';
import type { RenderTask } from '../types/workbench';
import { videoPlanLabel } from '../utils/board';

interface Props {
  task: RenderTask;
  ratio: string;
  duration: string;
  onClose: () => void;
  onImported: (task: RenderTask) => void;
}

export function ExternalVideoDialog({ task, ratio, duration, onClose, onImported }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const providerSelect = useRef<HTMLSelectElement>(null);
  const titleId = useId();
  const formatId = useId();
  const [provider, setProvider] = useState<ExternalVideoProvider>(task.video_check?.provider ?? 'lovart');
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    providerSelect.current?.focus();
    return () => element?.close();
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file || saving) return;
    if (file.size > 20_000_000 || file.size === 0) {
      setError('请选择不超过 20 MB 的视频');
      return;
    }
    setError('');
    setSaving(true);
    try {
      onImported(await importTaskVideo(task, file, provider));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '成片导入失败');
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={formatId}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      onClose={() => { if (!dialog.current?.open) onClose(); }}
      className="max-h-[90dvh] w-[min(calc(100vw_-_2rem),440px)] overflow-y-auto overscroll-contain rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-5 text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] backdrop:bg-black/55 backdrop:overscroll-contain backdrop:overflow-hidden sm:p-6"
    >
      <h2 id={titleId} className="text-base font-semibold">{task.video_check?.origin ? '替换外部成片' : '导入外部成片'}</h2>
      <p className="mt-1 break-words text-sm text-[var(--ef-ink-secondary)]">{task.title}</p>
      <p id={formatId} className="mt-2 text-sm text-[var(--ef-ink-muted)]">
        {task.video_plan && `${videoPlanLabel(task.video_plan)} · `}
        {ratio} · {duration.replace('s', ' 秒')} · MP4 或 WebM · ≤20 MB
      </p>
      <form onSubmit={(event) => void submit(event)} className="mt-4 space-y-4">
        <label className="block text-sm text-[var(--ef-ink-secondary)]">
          成片来源
          <select ref={providerSelect} value={provider} disabled={saving}
            onChange={(event) => setProvider(event.target.value as ExternalVideoProvider)}
            className="mt-1.5 block w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2.5 py-2 text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none">
            <option value="lovart">{EXTERNAL_MEDIA_PROVIDER_LABEL.lovart}</option>
            <option value="other">{EXTERNAL_MEDIA_PROVIDER_LABEL.other}</option>
          </select>
        </label>
        <label className="block text-sm text-[var(--ef-ink-secondary)]">
          视频文件
          <input type="file" accept="video/mp4,video/webm,.mp4,.webm" required disabled={saving}
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(''); }}
            className="mt-1.5 block w-full min-w-0 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] p-2 text-xs text-[var(--ef-ink)] file:mr-2 file:rounded-lg file:border-0 file:bg-[var(--ef-surface-subtle)] file:px-2 file:py-1 file:text-[var(--ef-ink)]" />
        </label>
        {error && <p role="alert" className="text-sm text-[var(--ef-blocked)]">{error}</p>}
        <p className="text-xs leading-relaxed text-[var(--ef-ink-muted)]">导入后可审校并纳入交付包。</p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}
            className="rounded-full border border-[var(--ef-border)] px-3.5 py-2 text-sm text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)] disabled:opacity-50">
            取消
          </button>
          <button type="submit" disabled={saving || !file}
            className="rounded-full bg-[var(--ef-primary)] px-4 py-2 text-sm font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50">
            {saving ? '正在检查成片…' : '导入成片'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
