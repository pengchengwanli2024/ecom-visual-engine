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
      className="max-h-[90dvh] w-[min(calc(100vw_-_2rem),440px)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[#141821] p-5 text-[#F3F4F6] shadow-2xl backdrop:bg-black/75 backdrop:overscroll-contain backdrop:overflow-hidden sm:p-6"
    >
      <h2 id={titleId} className="text-base font-semibold">{task.video_check?.origin ? '替换外部成片' : '导入外部成片'}</h2>
      <p className="mt-1 break-words text-sm text-[#D1D5DB]">{task.title}</p>
      <p id={formatId} className="mt-2 text-sm text-[#9CA3AF]">
        {task.video_plan && `${videoPlanLabel(task.video_plan)} · `}
        {ratio} · {duration.replace('s', ' 秒')} · MP4 或 WebM · ≤20 MB
      </p>
      <form onSubmit={(event) => void submit(event)} className="mt-4 space-y-4">
        <label className="block text-sm text-[#D1D5DB]">
          成片来源
          <select ref={providerSelect} value={provider} disabled={saving}
            onChange={(event) => setProvider(event.target.value as ExternalVideoProvider)}
            className="mt-1.5 block w-full rounded-lg border border-white/15 bg-[#090A0D] px-2.5 py-2 text-[#F3F4F6]">
            <option value="lovart">{EXTERNAL_MEDIA_PROVIDER_LABEL.lovart}</option>
            <option value="other">{EXTERNAL_MEDIA_PROVIDER_LABEL.other}</option>
          </select>
        </label>
        <label className="block text-sm text-[#D1D5DB]">
          视频文件
          <input type="file" accept="video/mp4,video/webm,.mp4,.webm" required disabled={saving}
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(''); }}
            className="mt-1.5 block w-full min-w-0 rounded-lg border border-white/15 bg-[#090A0D] p-2 text-xs file:mr-2 file:rounded file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-[#F3F4F6]" />
        </label>
        {error && <p role="alert" className="text-sm text-[#FCA5A5]">{error}</p>}
        <p className="text-xs leading-relaxed text-[#9CA3AF]">导入后可在此视频格审校，通过后纳入正式交付包。</p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}
            className="rounded-lg border border-white/15 px-3 py-2 text-sm text-[#D1D5DB] disabled:opacity-50">
            取消
          </button>
          <button type="submit" disabled={saving || !file}
            className="rounded-lg bg-[#E5A93C] px-3 py-2 text-sm font-semibold text-[#090A0D] disabled:opacity-50">
            {saving ? '正在检查成片…' : '导入成片'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
