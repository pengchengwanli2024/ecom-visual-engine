import type React from 'react';

export interface MetricTileProps {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  delta?: React.ReactNode;
  dot?: 'verified' | 'blocked' | 'accent' | 'muted';
  valueClassName?: string;
  testId?: string;
  onClick?: () => void;
  className?: string;
}

const DOT_CLASSES: Record<NonNullable<MetricTileProps['dot']>, string> = {
  verified: 'bg-[var(--ef-verified)]',
  blocked: 'bg-[var(--ef-blocked)]',
  accent: 'bg-[var(--ef-accent)]',
  muted: 'bg-[var(--ef-ink-muted)]',
};

export function MetricTile({
  label,
  value,
  hint,
  delta,
  dot,
  valueClassName = '',
  testId,
  onClick,
  className = '',
}: MetricTileProps) {
  const baseClass =
    'flex w-full flex-col justify-between rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-left shadow-[var(--ef-shadow-card)]';
  const interactiveClass = onClick
    ? 'ef-spring cursor-pointer hover:border-[var(--ef-border-strong)] hover:shadow-[var(--ef-shadow-float)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]'
    : '';

  const content = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-[var(--ef-ink-muted)]">
          {dot && (
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASSES[dot]}`}
            />
          )}
          <span className="truncate">{label}</span>
        </span>
        {delta && (
          <span className="font-mono-tabular shrink-0 text-[11px] font-medium text-[var(--ef-ink-secondary)]">
            {delta}
          </span>
        )}
      </div>
      <div
        className={`font-mono-tabular mt-2 text-2xl font-semibold tracking-tight text-[var(--ef-ink)] ${valueClassName}`.trim()}
      >
        {value}
      </div>
      {hint && (
        <div className="mt-1 truncate text-[11px] text-[var(--ef-ink-muted)]">
          {hint}
        </div>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        className={`${baseClass} ${interactiveClass} ${className}`.trim()}
      >
        {content}
      </button>
    );
  }

  return (
    <div data-testid={testId} className={`${baseClass} ${className}`.trim()}>
      {content}
    </div>
  );
}
