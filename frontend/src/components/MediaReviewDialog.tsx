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
          <h2 id="media-review-title" className="text-base font-semibold text-[var(--ef-ink)]">商品素材审校</h2>
          <p className="mt-1 text-sm text-[var(--ef-ink-muted)]">{target.label}</p>
        </div>
        <button type="button" aria-label="关闭素材审校" disabled={saving} onClick={onClose} className="rounded-lg p-2 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]">
          <X className="h-4 w-4" />
        </button>
      </div>
      {error && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm text-[var(--ef-blocked)]">{error}</p>
          <button
            type="button"
            disabled={saving}
            onClick={() => setReadAttempt((attempt) => attempt + 1)}
            className="rounded-lg border border-[var(--ef-border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
          >
            重新读取素材
          </button>
        </div>
      )}
      {!detail && !error && <p role="status" className="text-sm text-[var(--ef-ink-muted)]">正在读取原图和成品…</p>}
      {detail && (
        <Fragment key={`${target.id}:${readAttempt}`}>
          <div className="grid grid-cols-2 gap-3">
            <figure>
              <figcaption className="mb-1.5 text-xs text-[var(--ef-ink-muted)]">货源原图</figcaption>
              <a href={detail.source_url} target="_blank" rel="noopener" className={frameClass} aria-label="放大货源原图">
                <img src={detail.source_url} alt="货源原图" className={imageClass} onLoad={() => setSourceReady(true)} onError={unavailable} />
              </a>
            </figure>
            <figure>
              <figcaption className="mb-1.5 text-xs text-[var(--ef-ink-muted)]">待审成品</figcaption>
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
          <p className="mt-3 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
            核对商品轮廓、部件、标识、材质和文字。{detail.review
              ? `当前结论为${detail.review.status === 'APPROVED' ? '通过' : '退回'}。${detail.review.note ? ` ${detail.review.note}` : ''}`
              : detail.can_approve === false ? '请由另一位成员通过这份素材的审校。' : '通过后可纳入正式交付包。'}
          </p>
          {canReview && (
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <label className="w-full text-xs text-[var(--ef-ink-secondary)] sm:min-w-48 sm:flex-1">
                审校备注
                <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={1000}
                  placeholder="退回时请写明需要修正的细节"
                  className="mt-1 block w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2.5 py-2 text-sm text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none" />
              </label>
              <div className="flex shrink-0 justify-end gap-2">
                <button type="button" disabled={disabled || !note.trim()} onClick={() => void save('REJECTED')}
                  className="rounded-full border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3.5 py-2 text-xs font-medium text-[var(--ef-blocked)] disabled:opacity-65">
                  退回
                </button>
                {detail.can_approve !== false && (
                  <button type="button" disabled={disabled} onClick={() => void save('APPROVED')}
                    className="rounded-full bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-65">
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
