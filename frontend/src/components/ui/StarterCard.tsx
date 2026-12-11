import type React from 'react';
import { ArrowRight } from 'lucide-react';

export interface StarterCardProps {
  title: string;
  cue?: string;
  badge?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  onClick?: () => void;
  footer?: React.ReactNode;
  testId?: string;
  compact?: boolean;
  className?: string;
}

/**
 * TapNow-inspired proactive starter / suggestion card:
 * clean hairline surface, subtle icon mark, single-line cue, and hover-sliding arrow.
 */
export function StarterCard({
  title,
  cue,
  badge,
  icon: Icon,
  onClick,
  footer,
  testId,
  compact = false,
  className = '',
}: StarterCardProps) {
  const paddingClass = compact ? 'p-3' : 'p-3.5';

  if (onClick && !footer) {
    return (
      <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        className={`ef-spring group flex w-full items-start justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-left shadow-[var(--ef-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--ef-border-strong)] hover:shadow-[var(--ef-shadow-float)] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] ${paddingClass} ${className}`.trim()}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          {Icon && (
            <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)] transition-colors group-hover:border-[var(--ef-border-strong)]">
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-semibold text-[var(--ef-ink)]">
                {title}
              </span>
              {badge}
            </div>
            {cue && (
              <p className="mt-0.5 line-clamp-1 text-[11.5px] text-[var(--ef-ink-muted)]">
                {cue}
              </p>
            )}
          </div>
        </div>
        <ArrowRight
          aria-hidden="true"
          className="mt-1 h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-[var(--ef-ink)]"
        />
      </button>
    );
  }

  return (
    <div
      data-testid={testId}
      className={`ef-spring group flex flex-col justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--ef-border-strong)] hover:shadow-[var(--ef-shadow-float)] ${paddingClass} ${className}`.trim()}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <div className="w-full min-w-0 space-y-2">
          <div className="flex w-full items-center justify-between gap-2">
            {Icon && (
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            )}
            {badge}
          </div>
          <div>
            <h2 className="truncate text-sm font-semibold text-[var(--ef-ink)]">
              {title}
            </h2>
            {cue && (
              <p className="mt-0.5 truncate text-xs text-[var(--ef-ink-muted)]">
                {cue}
              </p>
            )}
          </div>
        </div>
      </div>
      {footer && <div>{footer}</div>}
    </div>
  );
}
