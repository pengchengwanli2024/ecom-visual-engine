import { forwardRef } from 'react';
import type React from 'react';

export interface SurfaceCardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'subtle' | 'dashed' | 'interactive' | 'glass' | 'canvas';
  padding?: 'none' | 'sm' | 'md' | 'lg';
  as?: 'div' | 'section' | 'article';
}

const VARIANT_CLASSES: Record<NonNullable<SurfaceCardProps['variant']>, string> = {
  default:
    'rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)]',
  subtle:
    'rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]',
  dashed:
    'rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)]',
  interactive:
    'ef-spring rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--ef-border-strong)] hover:shadow-[var(--ef-shadow-float)]',
  glass:
    'ef-glass-pill rounded-2xl',
  canvas:
    'studio-artboard-bg rounded-3xl border border-[var(--ef-border)] shadow-[var(--ef-shadow-card)]',
};

const PADDING_CLASSES: Record<NonNullable<SurfaceCardProps['padding']>, string> = {
  none: '',
  sm: 'p-3.5',
  md: 'p-4 sm:p-5',
  lg: 'p-5 sm:p-6',
};

export const SurfaceCard = forwardRef<HTMLDivElement, SurfaceCardProps>(
  function SurfaceCard(
    {
      variant = 'default',
      padding = 'md',
      as = 'div',
      className = '',
      children,
      ...rest
    },
    ref
  ) {
    const Component = as;
    return (
      <Component
        ref={ref}
        className={`${VARIANT_CLASSES[variant]} ${PADDING_CLASSES[padding]} ${className}`.trim()}
        {...rest}
      >
        {children}
      </Component>
    );
  }
);
