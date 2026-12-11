import type React from 'react';

export interface EmptyStateProps {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  actions?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  actions,
  compact = false,
  className = '',
}: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-center ${
        compact ? 'px-4 py-6' : 'px-6 py-10'
      } ${className}`.trim()}
    >
      {Icon && (
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] shadow-[var(--ef-shadow-sm)]">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>
      )}
      <h3 className="text-sm font-semibold text-[var(--ef-ink)]">{title}</h3>
      {description && (
        <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--ef-ink-muted)]">
          {description}
        </p>
      )}
      {actions && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {actions}
        </div>
      )}
    </div>
  );
}
