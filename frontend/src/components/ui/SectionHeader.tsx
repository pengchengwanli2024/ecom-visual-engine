import type React from 'react';

export interface SectionHeaderProps {
  title: string;
  meta?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  actions?: React.ReactNode;
  borderBottom?: boolean;
  className?: string;
}

export function SectionHeader({
  title,
  meta,
  icon: Icon,
  actions,
  borderBottom = false,
  className = '',
}: SectionHeaderProps) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 ${
        borderBottom ? 'border-b border-[var(--ef-border)] pb-3' : ''
      } ${className}`.trim()}
    >
      <div className="flex min-w-0 items-center gap-2">
        {Icon && (
          <Icon
            className="h-4 w-4 shrink-0 text-[var(--ef-ink-secondary)]"
            aria-hidden="true"
          />
        )}
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          <h2 className="truncate text-sm font-semibold tracking-tight text-[var(--ef-ink)]">
            {title}
          </h2>
          {meta && (
            <span className="text-xs text-[var(--ef-ink-muted)]">{meta}</span>
          )}
        </div>
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
}
