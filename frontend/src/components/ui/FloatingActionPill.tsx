import type React from 'react';

export interface FloatingActionPillProps {
  children: React.ReactNode;
  ariaLabel?: string;
  nowrap?: boolean;
  className?: string;
  testId?: string;
}

/**
 * Lovart × TapNow frosted floating action pill bar for canvas overlays and selected objects.
 */
export function FloatingActionPill({
  children,
  ariaLabel,
  nowrap = false,
  className = '',
  testId,
}: FloatingActionPillProps) {
  return (
    <div
      role={ariaLabel ? 'toolbar' : undefined}
      aria-label={ariaLabel}
      data-testid={testId}
      className={`ef-glass-pill inline-flex max-w-full items-center gap-1 rounded-full px-1.5 py-1 text-xs text-[var(--ef-ink)] ${
        nowrap ? 'no-scrollbar flex-nowrap overflow-x-auto' : 'flex-wrap'
      } ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export function FloatingPillDivider() {
  return (
    <span
      aria-hidden="true"
      className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--ef-divider)]"
    />
  );
}
