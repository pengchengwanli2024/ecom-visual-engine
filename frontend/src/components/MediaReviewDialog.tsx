import { Fragment, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { inspectMediaReview, reviewMedia, type MediaReviewDetail, type MediaReviewTarget } from '../api/client';
import type { MediaReview } from '../types/workbench';

interface Props {
  target: MediaReviewTarget;
  canReview: boolean;
  onClose: () => void;
  onReviewed: (review: MediaReview) => void;
}

export function MediaReviewDialog({ target, canReview, onClose, onReviewed }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<MediaReviewDetail | null>(null);
  const [sourceReady, setSourceReady] = useState(false);
  const [outputReady, setOutputReady] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    setSourceReady(false);
    setOutputReady(false);
    setError('');
    void inspectMediaReview(target, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setDetail(loaded);
      })
      .catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [target, readAttempt]);

  const save = async (decision: MediaReview['status']) => {
    if (!detail || !sourceReady || !outputReady || saving || error) return;
    setError('');
    setSaving(true);
    try {
      const result = await reviewMedia(target, detail, decision, note.trim());
      if (result.review) onReviewed(result.review);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const imageClass = 'h-full w-full object-contain';
  const frameClass = 'flex h-[30vh] min-h-32 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] sm:h-[47vh]';
  const unavailable = () => setError('无法读取本次核对的素材，请重新读取。');
  const disabled = saving || !sourceReady || !outputReady || Boolean(error);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="media-review-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
      className="w-[min(96vw,860px)] max-w-none rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 text-[var(--ef-ink)] shadow-2xl backdrop:bg-slate-900/45 backdrop:backdrop-blur-xs sm:p-6"
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 id="media-review-title" className="text-base font-semibold">商品素材审校</h2>
          <p className="mt-1 text-sm text-[#9CA3AF]">{target.label}</p>
        </div>
        <button type="button" aria-label="关闭素材审校" disabled={saving} onClick={onClose} className="rounded-md p-2 text-[#D1D5DB] hover:bg-white/10">
          <X className="h-4 w-4" />
        </button>
      </div>
      {error && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm text-[#FCA5A5]">{error}</p>
          <button
            type="button"
            disabled={saving}
            onClick={() => setReadAttempt((attempt) => attempt + 1)}
            className="rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-[#F3F4F6] hover:bg-white/10 disabled:opacity-45"
          >
            重新读取素材
          </button>
        </div>
      )}
      {!detail && !error && <p role="status" className="text-sm text-[#9CA3AF]">正在读取原图和成品…</p>}
      {detail && (
        <Fragment key={`${target.id}:${readAttempt}`}>
          <div className="grid grid-cols-2 gap-3">
            <figure>
              <figcaption className="mb-1.5 text-xs text-[#9CA3AF]">货源原图</figcaption>
              <a href={detail.source_url} target="_blank" rel="noopener" className={frameClass} aria-label="放大货源原图">
                <img src={detail.source_url} alt="货源原图" className={imageClass} onLoad={() => setSourceReady(true)} onError={unavailable} />
              </a>
            </figure>
            <figure>
              <figcaption className="mb-1.5 text-xs text-[#9CA3AF]">待审成品</figcaption>
              <div className={frameClass}>
                {detail.is_video ? (
                  <video src={detail.output_url} onLoadedData={() => setOutputReady(true)} onError={unavailable}
                    controls playsInline preload="auto" aria-label="待审成品视频" className={imageClass} />
                ) : (
                  <a href={detail.output_url} target="_blank" rel="noopener" className="h-full w-full" aria-label="放大待审成品">
                    <img src={detail.output_url} alt="待审成品" className={imageClass} onLoad={() => setOutputReady(true)} onError={unavailable} />
                  </a>
                )}
              </div>
            </figure>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-[#D1D5DB]">
            核对商品轮廓、部件、标识、材质和文字。{detail.review
              ? `当前结论为${detail.review.status === 'APPROVED' ? '通过' : '退回'}。${detail.review.note ? ` ${detail.review.note}` : ''}`
              : detail.can_approve === false ? '请由另一位成员通过这份素材的审校。' : '通过后可纳入正式交付包。'}
          </p>
          {canReview && (
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <label className="w-full text-xs text-[#D1D5DB] sm:min-w-48 sm:flex-1">
                审校备注
                <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={1000}
                  placeholder="退回时请写明需要修正的细节"
                  className="mt-1 block w-full rounded-lg border border-white/15 bg-[#090A0D] px-2.5 py-2 text-sm" />
              </label>
              <div className="flex shrink-0 justify-end gap-2">
                <button type="button" disabled={disabled || !note.trim()} onClick={() => void save('REJECTED')}
                  className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/[0.06] px-3 py-2 text-xs font-medium text-[#FCA5A5] disabled:opacity-65">
                  退回
                </button>
                {detail.can_approve !== false && (
                  <button type="button" disabled={disabled} onClick={() => void save('APPROVED')}
                    className="rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#090A0D] disabled:opacity-65">
                    {saving ? '正在保存…' : '通过审校'}
                  </button>
                )}
              </div>
            </div>
          )}
        </Fragment>
      )}
    </dialog>
  );
}
