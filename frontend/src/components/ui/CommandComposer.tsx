import type React from 'react';
import { ArrowUp, Loader2, X } from 'lucide-react';

export interface ComposerContextChip {
  id: string;
  label: string;
  thumbnailUrl?: string | null;
  icon?: React.ComponentType<{ className?: string }>;
  onRemove?: () => void;
}

export interface CommandComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  placeholder?: string;
  ariaLabel?: string;
  inputTestId?: string;
  submitTestId?: string;
  submitLabel?: string;
  /** Render iconic Lovart/TapNow circular ↑ button alongside or instead of text CTA */
  compactSubmit?: boolean;
  submitting?: boolean;
  disabled?: boolean;
  rows?: number;
  contextChips?: ReadonlyArray<ComposerContextChip>;
  headerRight?: React.ReactNode;
  footerLeft?: React.ReactNode;
  footerRight?: React.ReactNode;
  className?: string;
}

export function CommandComposer({
  value,
  onChange,
  onSubmit,
  placeholder = '输入需求或 / 技能指令…',
  ariaLabel = '指令输入框',
  inputTestId,
  submitTestId,
  submitLabel = '发送',
  compactSubmit = false,
  submitting = false,
  disabled = false,
  rows = 2,
  contextChips = [],
  headerRight,
  footerLeft,
  footerRight,
  className = '',
}: CommandComposerProps) {
  const showTopRow = contextChips.length > 0 || Boolean(headerRight);

  return (
    <div
      data-command-composer="true"
      className={`ef-composer-shell rounded-[22px] p-3 ${className}`.trim()}
    >
      {showTopRow && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {contextChips.map((chip) => {
              const Icon = chip.icon;
              return (
                <span
                  key={chip.id}
                  className="inline-flex max-w-[220px] items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-0.5 pl-1 pr-2 text-[11px] font-medium text-[var(--ef-ink)]"
                >
                  {chip.thumbnailUrl ? (
                    <img
                      src={chip.thumbnailUrl}
                      alt=""
                      aria-hidden="true"
                      className="ef-checkerboard h-5 w-5 shrink-0 rounded-md object-contain ring-1 ring-[var(--ef-border)]"
                    />
                  ) : Icon ? (
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)]">
                      <Icon className="h-3 w-3" aria-hidden="true" />
                    </span>
                  ) : null}
                  <span className="truncate">{chip.label}</span>
                  {chip.onRemove && (
                    <button
                      type="button"
                      onClick={chip.onRemove}
                      aria-label={`移除引用 ${chip.label}`}
                      className="ml-0.5 rounded-full p-0.5 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
                    >
                      <X className="h-2.5 w-2.5" aria-hidden="true" />
                    </button>
                  )}
                </span>
              );
            })}
          </div>
          {headerRight && (
            <div className="flex shrink-0 items-center gap-1.5">{headerRight}</div>
          )}
        </div>
      )}

      <textarea
        data-testid={inputTestId}
        aria-label={ariaLabel}
        rows={rows}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            onSubmit();
          }
        }}
        placeholder={placeholder}
        className="w-full resize-none bg-transparent px-1 text-[13.5px] leading-relaxed text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:outline-none disabled:opacity-50"
      />

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-divider)] pt-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {footerLeft}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {footerRight}
          <button
            type="button"
            disabled={disabled || submitting}
            data-testid={submitTestId}
            aria-label={submitLabel}
            onClick={onSubmit}
            className={`ef-spring inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[var(--ef-primary)] font-medium text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] hover:bg-[var(--ef-primary-hover)] active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] disabled:pointer-events-none disabled:opacity-45 ${
              compactSubmit ? 'h-8 w-8 p-0' : 'h-8 px-3.5 text-xs'
            }`}
          >
            {!compactSubmit && <span>{submitLabel}</span>}
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
