import type React from 'react';

export type BadgeDot = 'verified' | 'blocked' | 'accent' | 'muted';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: 'neutral' | 'outline' | 'accent' | 'solid';
  dot?: BadgeDot;
  mono?: boolean;
}

const VARIANT_CLASSES: Record<NonNullable<BadgeProps['variant']>, string> = {
  neutral:
    'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]',
  outline:
    'border-[var(--ef-border-strong)] bg-transparent text-[var(--ef-ink-secondary)]',
  accent:
    'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]',
  solid:
    'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]',
};

const DOT_CLASSES: Record<BadgeDot, string> = {
  verified: 'bg-[var(--ef-verified)]',
  blocked: 'bg-[var(--ef-blocked)]',
  accent: 'bg-[var(--ef-accent)]',
  muted: 'bg-[var(--ef-ink-muted)]',
};

export function Badge({
  variant = 'neutral',
  dot,
  mono = false,
  className = '',
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight ${
        VARIANT_CLASSES[variant]
      } ${mono ? 'font-mono-tabular' : ''} ${className}`.trim()}
      {...rest}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASSES[dot]}`}
        />
      )}
      {children}
    </span>
  );
}
