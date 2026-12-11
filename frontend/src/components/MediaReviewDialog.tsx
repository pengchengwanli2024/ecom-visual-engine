import { Fragment, useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import {
  inspectMediaReview,
  reviewMedia,
  type MediaReviewDetail,
  type MediaReviewTarget,
} from '../api/client';
import type { MediaReview } from '../types/workbench';
import { Badge, Button } from './ui';

interface Props {
  target: MediaReviewTarget;
  canReview: boolean;
  onClose: () => void;
  onReviewed: (review: MediaReview) => void;
}

interface MediaDimensions {
  width: number;
  height: number;
}

const FIDELITY_CHECKS = [
  { id: 'contour', label: '轮廓' },
  { id: 'parts', label: '部件' },
  { id: 'logo', label: '标识' },
  { id: 'material', label: '材质' },
  { id: 'copy', label: '文字' },
] as const;

type FidelityCheckId = (typeof FIDELITY_CHECKS)[number]['id'];

function defaultChecklist(): Record<FidelityCheckId, boolean> {
  return {
    contour: true,
    parts: true,
    logo: true,
    material: true,
    copy: true,
  };
}

function formatAspectRatio(width: number, height: number): string {
  if (!width || !height) return '';
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(Math.round(width), Math.round(height));
  const w = Math.round(width / divisor);
  const h = Math.round(height / divisor);
  if (w <= 32 && h <= 32) return `${w}:${h}`;
  return `${(width / height).toFixed(2)}:1`;
}

function shortSha256(hash: string | null | undefined): string {
  const clean = (hash || '').trim();
  if (!clean) return '—';
  if (clean.length <= 12) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

export function MediaReviewDialog({ target, canReview, onClose, onReviewed }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<MediaReviewDetail | null>(null);
  const [sourceReady, setSourceReady] = useState(false);
  const [outputReady, setOutputReady] = useState(false);
  const [sourceDims, setSourceDims] = useState<MediaDimensions | null>(null);
  const [outputDims, setOutputDims] = useState<MediaDimensions | null>(null);
  const [checklist, setChecklist] = useState<Record<FidelityCheckId, boolean>>(defaultChecklist);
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
    setSourceDims(null);
    setOutputDims(null);
    setChecklist(defaultChecklist());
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

  const toggleCheck = (id: FidelityCheckId) => {
    setChecklist((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const imageClass = 'h-full w-full object-contain';
  const frameClass =
    'ef-checkerboard flex h-[28vh] min-h-32 w-full items-center justify-center overflow-hidden rounded-xl border border-[var(--ef-border)] sm:h-[44vh]';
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
      className="max-h-[92dvh] w-[min(calc(100vw-1.5rem),860px)] max-w-none overflow-y-auto overscroll-contain rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] backdrop:bg-black/50 backdrop:backdrop-blur-xs sm:p-6"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="media-review-title"
            className="font-display truncate text-base font-semibold text-[var(--ef-ink)]"
          >
            商品素材审校
          </h2>
          <p className="mt-1 truncate text-sm text-[var(--ef-ink-muted)]">{target.label}</p>
        </div>
        <button
          type="button"
          aria-label="关闭素材审校"
          disabled={saving}
          onClick={onClose}
          className="shrink-0 rounded-lg p-2 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-45"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {error && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2">
          <p role="alert" className="text-sm text-[var(--ef-blocked)]">
            {error}
          </p>
          <Button
            variant="outline"
            size="xs"
            disabled={saving}
            onClick={() => setReadAttempt((attempt) => attempt + 1)}
          >
            重新读取素材
          </Button>
        </div>
      )}

      {!detail && !error && (
        <p role="status" className="py-6 text-center text-sm text-[var(--ef-ink-muted)]">
          正在读取原图和成品…
        </p>
      )}

      {detail && (
        <Fragment key={`${target.id}:${readAttempt}`}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <figure className="min-w-0">
              <figcaption className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 text-xs text-[var(--ef-ink-muted)]">
                <span className="font-medium text-[var(--ef-ink-secondary)]">货源原图</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {sourceDims && sourceDims.width > 0 && (
                    <Badge variant="neutral" mono className="text-[10px]">
                      {sourceDims.width}×{sourceDims.height} ·{' '}
                      {formatAspectRatio(sourceDims.width, sourceDims.height)}
                    </Badge>
                  )}
                  <Badge
                    variant="outline"
                    mono
                    title={detail.source_sha256}
                    className="text-[10px]"
                  >
                    SHA {shortSha256(detail.source_sha256)}
                  </Badge>
                </div>
              </figcaption>
              <a
                href={detail.source_url}
                target="_blank"
                rel="noopener"
                className={frameClass}
                aria-label="放大货源原图"
              >
                <img
                  src={detail.source_url}
                  alt="货源原图"
                  className={imageClass}
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setSourceDims({ width: img.naturalWidth, height: img.naturalHeight });
                    }
                    setSourceReady(true);
                  }}
                  onError={unavailable}
                />
              </a>
            </figure>

            <figure className="min-w-0">
              <figcaption className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 text-xs text-[var(--ef-ink-muted)]">
                <span className="font-medium text-[var(--ef-ink-secondary)]">待审成品</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {outputDims && outputDims.width > 0 && (
                    <Badge variant="neutral" mono className="text-[10px]">
                      {outputDims.width}×{outputDims.height} ·{' '}
                      {formatAspectRatio(outputDims.width, outputDims.height)}
                    </Badge>
                  )}
                  <Badge
                    variant="outline"
                    mono
                    title={detail.output_sha256}
                    className="text-[10px]"
                  >
                    SHA {shortSha256(detail.output_sha256)}
                  </Badge>
                </div>
              </figcaption>
              <div className={frameClass}>
                {detail.is_video ? (
                  <video
                    src={detail.output_url}
                    onLoadedMetadata={(e) => {
                      const vid = e.currentTarget;
                      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
                        setOutputDims({ width: vid.videoWidth, height: vid.videoHeight });
                      }
                    }}
                    onLoadedData={(e) => {
                      const vid = e.currentTarget;
                      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
                        setOutputDims({ width: vid.videoWidth, height: vid.videoHeight });
                      }
                      setOutputReady(true);
                    }}
                    onError={unavailable}
                    controls
                    playsInline
                    preload="auto"
                    aria-label="待审成品视频"
                    className={imageClass}
                  />
                ) : (
                  <a
                    href={detail.output_url}
                    target="_blank"
                    rel="noopener"
                    className="flex h-full w-full items-center justify-center"
                    aria-label="放大待审成品"
                  >
                    <img
                      src={detail.output_url}
                      alt="待审成品"
                      className={imageClass}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          setOutputDims({ width: img.naturalWidth, height: img.naturalHeight });
                        }
                        setOutputReady(true);
                      }}
                      onError={unavailable}
                    />
                  </a>
                )}
              </div>
            </figure>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2">
            <div
              role="group"
              aria-label="视觉一致性核对项"
              className="flex flex-wrap items-center gap-1.5"
            >
              {FIDELITY_CHECKS.map((item) => {
                const checked = checklist[item.id];
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => toggleCheck(item.id)}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      checked
                        ? 'border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] text-[var(--ef-verified)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    <Check
                      className={`h-3 w-3 ${checked ? 'opacity-100' : 'opacity-30'}`}
                      aria-hidden="true"
                    />
                    {item.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
              {detail.review
                ? `当前结论为${detail.review.status === 'APPROVED' ? '通过' : '退回'}。${
                    detail.review.note ? ` ${detail.review.note}` : ''
                  }`
                : detail.can_approve === false
                  ? '请由另一位成员通过这份素材的审校。'
                  : '通过后可纳入正式交付包。'}
            </p>
          </div>

          {canReview && (
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <label className="w-full min-w-0 text-xs text-[var(--ef-ink-secondary)] sm:flex-1">
                审校备注
                <textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={2}
                  maxLength={1000}
                  placeholder="退回时请写明需要修正的细节"
                  className="mt-1 block w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2.5 py-2 text-sm text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                />
              </label>
              <div className="flex shrink-0 flex-wrap justify-end gap-2">
                <Button
                  variant="danger"
                  size="md"
                  pill
                  disabled={disabled || !note.trim()}
                  onClick={() => void save('REJECTED')}
                >
                  退回
                </Button>
                {detail.can_approve !== false && (
                  <Button
                    variant="primary"
                    size="md"
                    pill
                    disabled={disabled}
                    onClick={() => void save('APPROVED')}
                  >
                    {saving ? '正在保存…' : '通过审校'}
                  </Button>
                )}
              </div>
            </div>
          )}
        </Fragment>
      )}
    </dialog>
  );
}
