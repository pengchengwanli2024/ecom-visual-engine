import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { approveArtifactVideo, type MediaReviewTarget } from '../api/client';
import type { RenderTask } from '../types/workbench';
import { videoPlanLabel } from '../utils/board';
import { SafeImage } from './SafeImage';

interface Props {
  artifact: MediaReviewTarget;
  imageUrl: string;
  reviewId: string;
  videos: RenderTask[];
  blockedReason: string;
  onClose: () => void;
  onApproved: () => void;
}

export function ArtifactVideoDialog({ artifact, imageUrl, reviewId, videos, blockedReason, onClose, onApproved }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const selector = useRef<HTMLSelectElement>(null);
  const titleId = useId();
  const helpId = useId();
  const selectorId = useId();
  const [selected, setSelected] = useState(videos[0]?.id ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const selectedTask = videos.find(video => selected === video.id);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    selector.current?.focus();
    return () => dialog?.close();
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedTask || saving || blockedReason) return;
    setSaving(true);
    setError('');
    try {
      await approveArtifactVideo(artifact.skuId, artifact.id, selectedTask, reviewId);
      onApproved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '首帧审批失败');
      setSaving(false);
    }
  };

  return (
    <dialog ref={ref} aria-labelledby={titleId} aria-describedby={helpId}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      onClose={() => { if (!ref.current?.open) onClose(); }}
      className="max-h-[90dvh] w-[min(calc(100vw_-_2rem),440px)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[#141821] p-5 text-[#F3F4F6] shadow-2xl backdrop:bg-black/75 backdrop:overscroll-contain backdrop:overflow-hidden sm:p-6">
      <h2 id={titleId} className="text-base font-semibold">批准视频首帧</h2>
      <div className="mt-3 flex items-center gap-3">
        <SafeImage src={imageUrl} alt="待批准的首帧" className="h-20 w-16 shrink-0 rounded-lg border border-white/10 object-contain" />
        <p id={helpId} className="break-words text-sm leading-relaxed text-[#D1D5DB]">
          这张图将作为所选视频的首帧。批准后，按该视频任务保存的比例和时长入队。
        </p>
      </div>
      <form onSubmit={(event) => void submit(event)} className="mt-4 space-y-4">
        <div>
          <label htmlFor={selectorId} className="block text-sm text-[#D1D5DB]">待审批视频</label>
          <select id={selectorId} ref={selector} value={selectedTask ? selected : ''} disabled={saving || Boolean(blockedReason) || videos.length === 0}
            onChange={(event) => { setSelected(event.target.value); setError(''); }}
            className="mt-1.5 block w-full min-w-0 rounded-lg border border-white/15 bg-[#090A0D] px-2.5 py-2 text-[#F3F4F6]">
            {!selectedTask && <option value="">{videos.length ? '请选择视频' : '当前没有待审批的视频'}</option>}
            {videos.map((video) => (
              <option key={video.id} value={video.id}>
                {[video.title, (video.video_plan ?? video.prompt_payload).aspect_ratio,
                  (video.video_plan ?? video.prompt_payload).video_duration?.replace('s', ' 秒')]
                  .filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
          {selectedTask?.video_plan && <p className="mt-2 text-xs text-[#D1D5DB]">{videoPlanLabel(selectedTask.video_plan)}</p>}
        </div>
        <p role="status" className={blockedReason ? 'text-sm text-[#FCD34D]' : 'sr-only'}>{blockedReason}</p>
        <p role="alert" className={error && !blockedReason ? 'text-sm text-[#FCA5A5]' : 'sr-only'}>{blockedReason ? '' : error}</p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={saving} onClick={() => ref.current?.close()}
            className="rounded-lg border border-white/15 px-3 py-2 text-sm text-[#D1D5DB] disabled:opacity-50">{blockedReason ? '关闭' : '取消'}</button>
          <button type="submit" disabled={!selectedTask || saving || Boolean(blockedReason)}
            className="rounded-lg bg-[#E5A93C] px-3 py-2 text-sm font-semibold text-[#090A0D] disabled:opacity-50">
            {saving ? '正在批准…' : '批准并入队'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
