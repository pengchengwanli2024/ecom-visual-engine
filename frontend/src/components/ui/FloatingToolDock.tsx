import type React from 'react';

export interface FloatingToolItem<T extends string = string> {
  id: T;
  label: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number | string;
  disabled?: boolean;
  testId?: string;
}

export interface FloatingToolPrimaryAction {
  label: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  active?: boolean;
  testId?: string;
}

export interface FloatingToolDockProps<T extends string = string> {
  items: ReadonlyArray<FloatingToolItem<T>>;
  activeId: T | null;
  onSelect: (id: T) => void;
  /** Optional TapNow-style circular primary CTA rendered at the top of the floating dock */
  primaryAction?: FloatingToolPrimaryAction;
  ariaLabel?: string;
  /** When true, floats vertically centered on the left side of a `relative` parent on desktop */
  floating?: boolean;
  className?: string;
}

export function FloatingToolDock<T extends string = string>({
  items,
  activeId,
  onSelect,
  primaryAction,
  ariaLabel = '工具栏',
  floating = false,
  className = '',
}: FloatingToolDockProps<T>) {
  const PrimaryIcon = primaryAction?.icon;

  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
      data-floating-tool-dock="true"
      className={`ef-glass-pill inline-flex w-fit max-w-full flex-row flex-wrap items-center gap-1 rounded-full p-1.5 lg:flex-col lg:flex-nowrap lg:overflow-visible ${
        floating
          ? 'lg:absolute lg:left-4 lg:top-1/2 lg:z-30 lg:-translate-y-1/2'
          : ''
      } ${className}`.trim()}
    >
      {primaryAction && PrimaryIcon && (
        <>
          <div className="group/dock relative flex items-center justify-center">
            <button
              type="button"
              aria-label={primaryAction.label}
              aria-pressed={primaryAction.active}
              data-testid={primaryAction.testId}
              onClick={primaryAction.onClick}
              className="ef-spring relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] hover:bg-[var(--ef-primary-hover)] active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
            >
              <PrimaryIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>
            <span
              role="tooltip"
              className="pointer-events-none absolute left-full top-1/2 z-50 ml-2.5 hidden -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] opacity-0 shadow-[var(--ef-shadow-float)] transition-opacity duration-150 group-hover/dock:opacity-100 group-focus-within/dock:opacity-100 lg:inline-flex"
            >
              <span>{primaryAction.label}</span>
              {primaryAction.shortcut && (
                <kbd className="font-mono-tabular rounded border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-1 py-0.5 text-[9px] text-[var(--ef-ink-muted)]">
                  {primaryAction.shortcut}
                </kbd>
              )}
            </span>
          </div>
          <span
            aria-hidden="true"
            className="mx-0.5 h-5 w-px bg-[var(--ef-divider)] lg:mx-0 lg:my-0.5 lg:h-px lg:w-5"
          />
        </>
      )}

      {items.map((item) => {
        const Icon = item.icon;
        const active = activeId === item.id;
        const showBadge =
          item.badge !== undefined &&
          item.badge !== null &&
          item.badge !== '' &&
          item.badge !== 0;

        return (
          <div
            key={item.id}
            className="group/dock relative flex items-center justify-center"
          >
            <button
              type="button"
              aria-label={item.label}
              aria-pressed={active}
              disabled={item.disabled}
              data-testid={item.testId}
              onClick={() => onSelect(item.id)}
              className={`ef-spring relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] disabled:pointer-events-none disabled:opacity-40 ${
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
            <span
              role="tooltip"
              className="pointer-events-none absolute left-full top-1/2 z-50 ml-2.5 hidden -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] opacity-0 shadow-[var(--ef-shadow-float)] transition-opacity duration-150 group-hover/dock:opacity-100 group-focus-within/dock:opacity-100 lg:inline-flex"
            >
              <span>{item.label}</span>
              {item.shortcut && (
                <kbd className="font-mono-tabular rounded border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-1 py-0.5 text-[9px] text-[var(--ef-ink-muted)]">
                  {item.shortcut}
                </kbd>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
