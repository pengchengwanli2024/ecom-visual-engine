import type React from 'react';

export interface PageShellProps {
  title?: string;
  subtitle?: string;
  badge?: React.ReactNode;
  tabs?: React.ReactNode;
  actions?: React.ReactNode;
  subHeader?: React.ReactNode;
  children: React.ReactNode;
  maxWidth?: '6xl' | '7xl' | 'full';
  /** When true, children receive full flex-1 overflow-hidden (e.g. split sidebar layouts) */
  fullHeight?: boolean;
  /** When true, omits the sticky top header (used when embedded inside WorkspaceHub/SmartOps) */
  embedded?: boolean;
  /** Slimmer 44px single-row header bar for sub-navigation toolbars */
  compact?: boolean;
  /** Header surface appearance ('solid' default or Lovart/TapNow frosted 'glass') */
  headerVariant?: 'solid' | 'glass';
  /** Accessible label when omitting a visible heading */
  ariaLabel?: string;
  className?: string;
  bodyClassName?: string;
}

const MAX_WIDTH_MAP: Record<NonNullable<PageShellProps['maxWidth']>, string> = {
  '6xl': 'max-w-6xl',
  '7xl': 'max-w-[1440px]',
  full: 'max-w-none',
};

export function PageShell({
  title,
  subtitle,
  badge,
  tabs,
  actions,
  subHeader,
  children,
  maxWidth = '7xl',
  fullHeight = false,
  embedded = false,
  compact = false,
  headerVariant = 'solid',
  ariaLabel,
  className = '',
  bodyClassName = '',
}: PageShellProps) {
  const widthClass = MAX_WIDTH_MAP[maxWidth];
  const hasTitleGroup = Boolean(title || badge || subtitle);
  const showHeader = !embedded && Boolean(hasTitleGroup || tabs || actions);

  return (
    <div
      aria-label={ariaLabel}
      className={`flex min-h-0 flex-col text-[var(--ef-ink)] ${
        embedded ? 'flex-1' : 'h-full bg-[var(--ef-bg)]'
      } ${className}`.trim()}
    >
      {showHeader && (
        <header
          className={`shrink-0 border-b border-[var(--ef-border)] ${
            headerVariant === 'glass'
              ? 'bg-[var(--ef-glass)] backdrop-blur-xl'
              : 'bg-[var(--ef-surface)]'
          } ${
            compact
              ? 'flex min-h-[42px] items-center px-4 py-1 sm:px-5'
              : 'px-4 py-2 sm:px-6'
          }`}
        >
          <div
            className={`mx-auto flex w-full flex-wrap items-center justify-between gap-2.5 ${
              compact ? 'min-h-[36px]' : 'min-h-[36px]'
            } ${widthClass}`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              {(title || badge) && (
                <div className="flex min-w-0 items-center gap-2">
                  {title && (
                    <h1 className="font-display truncate text-base font-semibold tracking-tight text-[var(--ef-ink)]">
                      {title}
                    </h1>
                  )}
                  {badge}
                </div>
              )}
              {subtitle && (
                <span className="truncate text-xs text-[var(--ef-ink-muted)]">
                  {subtitle}
                </span>
              )}
              {tabs && <div className="flex items-center">{tabs}</div>}
            </div>
            {actions && (
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {actions}
              </div>
            )}
          </div>
        </header>
      )}

      {subHeader && (
        <div className="shrink-0 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-2 sm:px-6">
          <div className={`mx-auto w-full ${widthClass}`}>{subHeader}</div>
        </div>
      )}

      {fullHeight ? (
        <div
          className={`flex min-h-0 flex-1 flex-col overflow-hidden ${bodyClassName}`.trim()}
        >
          {children}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div
            className={`mx-auto w-full space-y-6 ${widthClass} ${
              embedded ? '' : 'px-4 py-5 sm:px-6 sm:py-6'
            } ${bodyClassName}`.trim()}
          >
            {children}
          </div>
        </div>
      )}
    </div>
  );
}
