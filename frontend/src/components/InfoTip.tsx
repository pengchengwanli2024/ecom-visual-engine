import { useEffect, useRef, useState } from 'react';
import { HelpCircle } from 'lucide-react';

interface InfoTipProps {
  content: string;
  title?: string;
  align?: 'left' | 'right' | 'center';
  className?: string;
}

/**
 * Progressive-disclosure info icon:
 * Keeps studio surfaces crisp by hiding non-essential explanations behind a subtle
 * hover / click icon trigger.
 */
export function InfoTip({
  content,
  title,
  align = 'left',
  className = '',
}: InfoTipProps) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  const open = pinned || hovered;

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setPinned(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinned(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [pinned]);

  const posClass =
    align === 'right'
      ? 'right-0'
      : align === 'center'
      ? 'left-1/2 -translate-x-1/2'
      : 'left-0';

  return (
    <span
      ref={rootRef}
      className={`relative inline-flex items-center align-middle ${className}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label={title || '查看说明'}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setPinned((v) => !v);
        }}
        className={`inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ef-accent)] ${
          open ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
        }`}
      >
        <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="tooltip"
          onClick={(e) => e.stopPropagation()}
          className={`absolute top-full z-50 mt-1.5 w-64 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-3 text-left shadow-[var(--ef-shadow-float)] ${posClass}`}
        >
          {title && (
            <div className="mb-1 text-[11px] font-semibold text-[var(--ef-ink)]">
              {title}
            </div>
          )}
          <div className="text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
            {content}
          </div>
        </div>
      )}
    </span>
  );
}
