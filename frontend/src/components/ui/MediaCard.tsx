import type React from 'react';
import { Image as ImageIcon } from 'lucide-react';

export interface MediaCardProps {
  src?: string | null;
  alt: string;
  title: string;
  subtitle?: string;
  metaRight?: React.ReactNode;
  topLeftOverlay?: React.ReactNode;
  topRightOverlay?: React.ReactNode;
  bottomLeftOverlay?: React.ReactNode;
  footer?: React.ReactNode;
  aspectClass?: string;
  checkerboard?: boolean;
  imageFit?: 'cover' | 'contain';
  selected?: boolean;
  onMediaClick?: () => void;
  testId?: string;
  className?: string;
}

/**
 * Lovart-inspired image-first gallery card:
 * full-bleed product photography with optional RGBA checkerboard, frosted corner pills,
 * subtle hover zoom, and minimal caption + action bar.
 */
export function MediaCard({
  src,
  alt,
  title,
  subtitle,
  metaRight,
  topLeftOverlay,
  topRightOverlay,
  bottomLeftOverlay,
  footer,
  aspectClass = 'aspect-[16/10]',
  checkerboard = false,
  imageFit,
  selected = false,
  onMediaClick,
  testId,
  className = '',
}: MediaCardProps) {
  const fitClass =
    (imageFit ?? (checkerboard ? 'contain' : 'cover')) === 'contain'
      ? 'object-contain'
      : 'object-cover';

  const mediaSurface = (
    <div
      className={`relative flex w-full items-center justify-center overflow-hidden border-b border-[var(--ef-border)] ${
        checkerboard ? 'ef-checkerboard' : 'bg-[var(--ef-surface-subtle)]'
      } ${aspectClass}`}
    >
      {src ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          className={`ef-media-zoom h-full w-full ${fitClass}`}
        />
      ) : (
        <ImageIcon
          className="h-5 w-5 text-[var(--ef-ink-muted)]"
          aria-hidden="true"
        />
      )}
      {topLeftOverlay && (
        <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
          {topLeftOverlay}
        </div>
      )}
      {topRightOverlay && (
        <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
          {topRightOverlay}
        </div>
      )}
      {bottomLeftOverlay && (
        <div className="absolute bottom-2.5 left-2.5 flex items-center gap-1.5">
          {bottomLeftOverlay}
        </div>
      )}
    </div>
  );

  return (
    <article
      data-testid={testId}
      className={`ef-spring group flex flex-col overflow-hidden rounded-2xl border bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] hover:-translate-y-0.5 hover:shadow-[var(--ef-shadow-float)] ${
        selected
          ? 'border-[var(--ef-accent)] ring-2 ring-[var(--ef-accent-border)]'
          : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
      } ${className}`.trim()}
    >
      {onMediaClick ? (
        <button
          type="button"
          onClick={onMediaClick}
          className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ef-accent)]"
        >
          {mediaSurface}
        </button>
      ) : (
        mediaSurface
      )}

      <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="truncate text-[13.5px] font-semibold text-[var(--ef-ink)]">
              {title}
            </h3>
            {metaRight && (
              <span className="font-mono-tabular shrink-0 text-[11px] text-[var(--ef-ink-muted)]">
                {metaRight}
              </span>
            )}
          </div>
          {subtitle && (
            <p className="mt-0.5 truncate text-xs text-[var(--ef-ink-muted)]">
              {subtitle}
            </p>
          )}
        </div>
        {footer && (
          <div className="border-t border-[var(--ef-divider)] pt-2.5">
            {footer}
          </div>
        )}
      </div>
    </article>
  );
}
