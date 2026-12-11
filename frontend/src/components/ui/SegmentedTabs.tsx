import type React from 'react';
import type { BadgeDot } from './Badge';

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
  icon?: React.ComponentType<{ className?: string }>;
  dot?: BadgeDot;
  testId?: string;
}

export interface SegmentedTabsProps<T extends string> {
  items: ReadonlyArray<SegmentedTabItem<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}

const DOT_CLASSES: Record<BadgeDot, string> = {
  verified: 'bg-[var(--ef-verified)]',
  blocked: 'bg-[var(--ef-blocked)]',
  accent: 'bg-[var(--ef-accent)]',
  muted: 'bg-[var(--ef-ink-muted)]',
};

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  size = 'sm',
  className = '',
}: SegmentedTabsProps<T>) {
  const itemSizeClass =
    size === 'md'
      ? 'h-8 px-3 text-xs gap-1.5'
      : 'h-7 px-2.5 text-[11px] gap-1.5';

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1 ${className}`.trim()}
    >
      {items.map((item) => {
        const active = item.id === value;
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={item.testId}
            onClick={() => onChange(item.id)}
            className={`ef-spring inline-flex shrink-0 items-center whitespace-nowrap rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] ${itemSizeClass} ${
              active
                ? 'bg-[var(--ef-surface)] font-semibold text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)]'
                : 'font-medium text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
            }`}
          >
            {item.dot && (
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASSES[item.dot]}`}
              />
            )}
            {Icon && (
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{item.label}</span>
            {typeof item.count === 'number' && (
              <span
                className={`font-mono-tabular rounded-full px-1.5 py-0.5 text-[10px] leading-none ${
                  active
                    ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                    : 'bg-[var(--ef-surface)] text-[var(--ef-ink-muted)]'
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
