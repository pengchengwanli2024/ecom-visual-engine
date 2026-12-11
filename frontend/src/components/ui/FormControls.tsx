import { forwardRef } from 'react';
import type React from 'react';

export interface FieldProps {
  id?: string;
  label: string;
  hint?: string;
  error?: string;
  suffix?: string;
  required?: boolean;
  children: React.ReactNode;
  className?: string;
}

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  inputSize?: 'sm' | 'md';
  mono?: boolean;
  leftIcon?: React.ReactNode;
}

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  inputSize?: 'sm' | 'md';
  mono?: boolean;
}

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
}

const CONTROL_BASE =
  'rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] transition-colors hover:border-[var(--ef-border-strong)] focus:border-[var(--ef-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ef-accent-border)] disabled:cursor-not-allowed disabled:opacity-50';

function defaultWidthClass(className: string): string {
  return /(?:^|\s)(?:[a-z0-9-]+:)*w-/.test(className) ? '' : 'w-full';
}

export function Field({
  id,
  label,
  hint,
  error,
  suffix,
  required = false,
  children,
  className = '',
}: FieldProps) {
  return (
    <div className={`space-y-1.5 ${className}`.trim()}>
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="text-xs font-medium text-[var(--ef-ink-secondary)]"
        >
          {label}
          {required && (
            <span className="ml-0.5 text-[var(--ef-blocked)]" aria-hidden="true">
              *
            </span>
          )}
        </label>
        {suffix && (
          <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
            {suffix}
          </span>
        )}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-[11px] text-[var(--ef-blocked)]">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[11px] text-[var(--ef-ink-muted)]">{hint}</p>
      ) : null}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { inputSize = 'md', mono = false, leftIcon, className = '', ...rest },
  ref
) {
  const sizeClass =
    inputSize === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3 text-xs';
  const widthClass = defaultWidthClass(className);

  if (leftIcon) {
    return (
      <div
        className={`relative items-center ${
          widthClass ? 'flex w-full' : 'inline-flex'
        }`.trim()}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 inline-flex items-center text-[var(--ef-ink-muted)]"
        >
          {leftIcon}
        </span>
        <input
          ref={ref}
          className={`${CONTROL_BASE} ${widthClass} ${sizeClass} pl-8 ${
            mono ? 'font-mono-tabular' : ''
          } ${className}`.trim()}
          {...rest}
        />
      </div>
    );
  }

  return (
    <input
      ref={ref}
      className={`${CONTROL_BASE} ${widthClass} ${sizeClass} ${
        mono ? 'font-mono-tabular' : ''
      } ${className}`.trim()}
      {...rest}
    />
  );
});

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { inputSize = 'md', mono = false, className = '', children, ...rest },
  ref
) {
  const sizeClass =
    inputSize === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3 text-xs';
  const widthClass = defaultWidthClass(className);

  return (
    <select
      ref={ref}
      className={`${CONTROL_BASE} ${widthClass} ${sizeClass} ${
        mono ? 'font-mono-tabular' : ''
      } ${className}`.trim()}
      {...rest}
    >
      {children}
    </select>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea({ mono = false, className = '', ...rest }, ref) {
    const widthClass = defaultWidthClass(className);
    return (
      <textarea
        ref={ref}
        className={`${CONTROL_BASE} ${widthClass} px-3 py-2 text-xs leading-relaxed ${
          mono ? 'font-mono-tabular' : ''
        } ${className}`.trim()}
        {...rest}
      />
    );
  }
);
