import type React from 'react';

export interface FloatingToolItem<T extends string = string> {
  id: T;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number | string;
  disabled?: boolean;
  testId?: string;
}

export interface FloatingToolDockProps<T extends string = string> {
  items: ReadonlyArray<FloatingToolItem<T>>;
  activeId: T | null;
  onSelect: (id: T) => void;
  ariaLabel?: string;
  /** When true, floats vertically centered on the left side of a `relative` parent on desktop */
  floating?: boolean;
  className?: string;
}

export function FloatingToolDock<T extends string = string>({
  items,
  activeId,
  onSelect,
  ariaLabel = '工具栏',
  floating = false,
  className = '',
}: FloatingToolDockProps<T>) {
  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
      data-floating-tool-dock="true"
      className={`inline-flex w-fit max-w-full flex-row flex-wrap items-center gap-1 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-glass-strong)] p-1.5 backdrop-blur-md shadow-[var(--ef-shadow-float)] lg:flex-col lg:flex-nowrap lg:overflow-visible ${
        floating
          ? 'lg:absolute lg:left-4 lg:top-1/2 lg:z-30 lg:-translate-y-1/2'
          : ''
      } ${className}`.trim()}
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = activeId === item.id;
        const showBadge =
          item.badge !== undefined &&
          item.badge !== null &&
          item.badge !== '' &&
          item.badge !== 0;

        return (
          <button
            key={item.id}
            type="button"
            title={item.label}
            aria-label={item.label}
            aria-pressed={active}
            disabled={item.disabled}
            data-testid={item.testId}
            onClick={() => onSelect(item.id)}
            className={`ef-spring relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] disabled:pointer-events-none disabled:opacity-40 ${
              active
                ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)]'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {showBadge && (
              <span className="font-mono-tabular pointer-events-none absolute right-0.5 top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[var(--ef-accent)] px-1 text-[9px] font-semibold leading-none text-white">
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
