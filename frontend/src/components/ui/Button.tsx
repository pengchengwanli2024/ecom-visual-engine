import { forwardRef } from 'react';
import type React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type ButtonShape = 'default' | 'pill' | 'circle';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  pill?: boolean;
  shape?: ButtonShape;
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] hover:bg-[var(--ef-primary-hover)]',
  secondary:
    'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)] hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)]',
  outline:
    'border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]',
  ghost:
    'border-transparent bg-transparent text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]',
  danger:
    'border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)] hover:opacity-90',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-[11px] gap-1',
  sm: 'h-8 px-3 text-xs gap-1.5',
  md: 'h-9 px-3.5 text-xs gap-1.5',
  lg: 'h-10 px-4 text-sm gap-2',
};

const CIRCLE_SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-7 w-7 p-0 text-[11px]',
  sm: 'h-8 w-8 p-0 text-xs',
  md: 'h-9 w-9 p-0 text-xs',
  lg: 'h-10 w-10 p-0 text-sm',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'sm',
    pill = false,
    shape,
    loading = false,
    leftIcon,
    rightIcon,
    type = 'button',
    disabled,
    className = '',
    children,
    ...rest
  },
  ref
) {
  const effectiveShape: ButtonShape = shape ?? (pill ? 'pill' : 'default');
  const radiusClass =
    effectiveShape === 'circle' || effectiveShape === 'pill'
      ? 'rounded-full'
      : size === 'xs'
        ? 'rounded-lg'
        : 'rounded-xl';
  const sizeClass =
    effectiveShape === 'circle' ? CIRCLE_SIZE_CLASSES[size] : SIZE_CLASSES[size];

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={`ef-spring inline-flex shrink-0 items-center justify-center whitespace-nowrap border font-medium active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] disabled:pointer-events-none disabled:opacity-45 ${VARIANT_CLASSES[variant]} ${sizeClass} ${radiusClass} ${className}`.trim()}
      {...rest}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
      ) : (
        leftIcon
      )}
      {children}
      {!loading && rightIcon}
    </button>
  );
});
