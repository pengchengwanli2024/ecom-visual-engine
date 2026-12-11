import { useEffect } from 'react';
import type React from 'react';
import { X } from 'lucide-react';

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  mode?: 'dialog' | 'drawer';
  maxWidthClass?: string;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  ariaLabel?: string;
}

export function ModalShell({
  open,
  onClose,
  title,
  subtitle,
  mode = 'dialog',
  maxWidthClass,
  headerActions,
  footer,
  children,
  ariaLabel,
}: ModalShellProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isDrawer = mode === 'drawer';
  const widthClass = maxWidthClass || (isDrawer ? 'max-w-lg' : 'max-w-xl');

  return (
    <div
      className={`fixed inset-0 z-50 flex bg-black/45 backdrop-blur-sm ${
        isDrawer ? 'justify-end' : 'items-center justify-center p-4'
      }`}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel || title}
        onClick={(event) => event.stopPropagation()}
        className={`flex w-full flex-col border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] ${widthClass} ${
          isDrawer
            ? 'ef-drawer-enter h-full border-l'
            : 'ef-modal-enter max-h-[88vh] overflow-hidden rounded-2xl border'
        }`}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--ef-border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-display truncate text-sm font-semibold text-[var(--ef-ink)]">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                {subtitle}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {headerActions}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {children}
        </div>

        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
