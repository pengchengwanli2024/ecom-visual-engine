import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  AtSign,
  BookMarked,
  Camera,
  Layers,
  Palette,
  ShieldCheck,
  X,
} from 'lucide-react';

export interface AutoLinkTokenOption {
  id: string;
  token: string;
  label: string;
  aliases: string[];
  hint: string;
}

export interface AutoLinkPromptInputProps {
  value: string;
  onChange: (nextValue: string) => void;
  onBlur?: () => void;
  rows?: number;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  skuCode?: string | null;
  brandName?: string | null;
  showAntiTextLeakToggle?: boolean;
  className?: string;
  textareaClassName?: string;
  extraOptions?: AutoLinkTokenOption[];
}

export const ANTI_TEXT_LEAK_TOKEN = '@防文字串染锁';

const DEFAULT_AUTOLINK_OPTIONS: AutoLinkTokenOption[] = [
  {
    id: 'sku_photo',
    token: '@SKU实拍图',
    label: 'SKU 实拍图',
    aliases: ['@SKU实拍', '@Image1', 'sku', 'product', '实拍', '主图'],
    hint: '锁定主体几何',
  },
  {
    id: 'brand_dna',
    token: '@品牌基因',
    label: '品牌基因',
    aliases: ['@Brand-DNA', 'brand', '基因', '色板', '风格'],
    hint: '色板与布光',
  },
  {
    id: 'ref_rules',
    token: '@参考规则板',
    label: '参考规则板',
    aliases: ['ref', 'rule', '参考', '规则', '情绪板'],
    hint: '参考图约束',
  },
  {
    id: 'anti_text_leak',
    token: ANTI_TEXT_LEAK_TOKEN,
    label: '防文字串染锁',
    aliases: ['text', 'lock', '防串染', '文字', '无杂字', 'logo'],
    hint: '禁止背景杂字',
  },
  {
    id: 'continuity_assets',
    token: '@连续性资产',
    label: '连续性资产',
    aliases: ['continuity', 'ledger', '连续性', '手模', '空景', '资产'],
    hint: '跨镜一致性',
  },
];

function TokenIcon({ id }: { id: string }) {
  switch (id) {
    case 'sku_photo':
      return <Camera className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case 'brand_dna':
      return <Palette className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case 'ref_rules':
      return <BookMarked className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case 'anti_text_leak':
      return <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />;
    default:
      return <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />;
  }
}

interface MentionTrigger {
  start: number;
  end: number;
  query: string;
}

function detectMentionTrigger(text: string, caret: number): MentionTrigger | null {
  const before = text.slice(0, caret);
  const match = before.match(/(?:^|[\s,，。(（[【+])(@[^\s@]{0,24})$/);
  if (!match) return null;
  const rawMention = match[1];
  const start = caret - rawMention.length;
  return {
    start,
    end: caret,
    query: rawMention.slice(1).toLowerCase(),
  };
}

export function extractAutoLinkTokens(
  text: string,
  options: AutoLinkTokenOption[]
): AutoLinkTokenOption[] {
  if (!text) return [];
  const found: AutoLinkTokenOption[] = [];
  const seen = new Set<string>();
  for (const opt of options) {
    const matched =
      text.includes(opt.token) ||
      opt.aliases.some(
        (alias) => alias.startsWith('@') && text.includes(alias)
      );
    if (matched && !seen.has(opt.id)) {
      seen.add(opt.id);
      found.push(opt);
    }
  }
  return found;
}

export function AutoLinkPromptInput({
  value,
  onChange,
  onBlur,
  rows = 3,
  placeholder = '输入提示词，键入 @ 绑定资产...',
  ariaLabel = '支持 AutoLink @ 绑定的提示词输入框',
  disabled = false,
  compact = false,
  skuCode,
  brandName,
  showAntiTextLeakToggle = true,
  className = '',
  textareaClassName = '',
  extraOptions,
}: AutoLinkPromptInputProps) {
  const listboxId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const [manualMenuOpen, setManualMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const options = useMemo<AutoLinkTokenOption[]>(() => {
    const customized = DEFAULT_AUTOLINK_OPTIONS.map((item) => {
      if (item.id === 'sku_photo' && skuCode) {
        return {
          ...item,
          label: `${skuCode}`,
          aliases: [...item.aliases, `@${skuCode}`],
        };
      }
      if (item.id === 'brand_dna' && brandName) {
        return {
          ...item,
          label: `${brandName}`,
        };
      }
      return item;
    });
    return extraOptions && extraOptions.length > 0
      ? [...customized, ...extraOptions]
      : customized;
  }, [skuCode, brandName, extraOptions]);

  const menuOpen = !disabled && (trigger !== null || manualMenuOpen);

  const filteredOptions = useMemo(() => {
    const query = trigger?.query ?? '';
    if (!query) return options;
    return options.filter((opt) => {
      const haystack = [opt.token, opt.label, opt.hint, ...opt.aliases]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [options, trigger]);

  useEffect(() => {
    if (activeIndex >= filteredOptions.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, filteredOptions.length]);

  useEffect(() => {
    if (!menuOpen || typeof document === 'undefined') return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setTrigger(null);
        setManualMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [menuOpen]);

  const boundTokens = useMemo(
    () => extractAutoLinkTokens(value, options),
    [value, options]
  );

  const hasAntiTextLeak = value.includes(ANTI_TEXT_LEAK_TOKEN);

  const insertToken = useCallback(
    (option: AutoLinkTokenOption) => {
      const el = textareaRef.current;
      let nextValue: string;
      let nextCaret: number;

      if (trigger) {
        const before = value.slice(0, trigger.start);
        const after = value.slice(trigger.end);
        nextValue = `${before}${option.token} ${after.replace(/^ /, '')}`;
        nextCaret = before.length + option.token.length + 1;
      } else if (el && typeof el.selectionStart === 'number') {
        const start = el.selectionStart;
        const end = el.selectionEnd ?? start;
        const before = value.slice(0, start);
        const after = value.slice(end);
        const leadSpace = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
        const trailSpace = after.length > 0 && !/^\s/.test(after) ? ' ' : ' ';
        nextValue = `${before}${leadSpace}${option.token}${trailSpace}${after}`;
        nextCaret = before.length + leadSpace.length + option.token.length + 1;
      } else {
        const sep = value.trim().length > 0 ? ' ' : '';
        nextValue = `${value.trimEnd()}${sep}${option.token} `;
        nextCaret = nextValue.length;
      }

      onChange(nextValue);
      setTrigger(null);
      setManualMenuOpen(false);
      setActiveIndex(0);

      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          if (textareaRef.current) {
            textareaRef.current.focus();
            textareaRef.current.setSelectionRange(nextCaret, nextCaret);
          }
        });
      }
    },
    [onChange, trigger, value]
  );

  const removeToken = useCallback(
    (option: AutoLinkTokenOption) => {
      const escaped = [option.token, ...option.aliases.filter((a) => a.startsWith('@'))]
        .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('|');
      const cleaned = value
        .replace(new RegExp(`(?:^|\\s)(?:${escaped})(?=\\s|$)`, 'g'), ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
      onChange(cleaned);
    },
    [onChange, value]
  );

  const toggleAntiTextLeak = useCallback(() => {
    const antiOpt = options.find((o) => o.id === 'anti_text_leak');
    if (!antiOpt) return;
    if (hasAntiTextLeak) {
      removeToken(antiOpt);
    } else {
      const sep = value.trim().length > 0 ? ' ' : '';
      onChange(`${value.trimEnd()}${sep}${ANTI_TEXT_LEAK_TOKEN}`);
    }
  }, [hasAntiTextLeak, onChange, options, removeToken, value]);

  const handleInputChange = (nextText: string, caretPos: number) => {
    onChange(nextText);
    const detected = detectMentionTrigger(nextText, caretPos);
    setTrigger(detected);
    if (detected) {
      setManualMenuOpen(false);
      setActiveIndex(0);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (!menuOpen || filteredOptions.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((idx) => (idx + 1) % filteredOptions.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(
        (idx) => (idx - 1 + filteredOptions.length) % filteredOptions.length
      );
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const picked = filteredOptions[activeIndex] ?? filteredOptions[0];
      if (picked) insertToken(picked);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setTrigger(null);
      setManualMenuOpen(false);
    }
  };

  return (
    <div
      ref={containerRef}
      data-testid="autolink-prompt-input"
      className={`relative space-y-1.5 ${className}`}
    >
      {/* Subtle Studio Blue AutoLink Reference Chips (Lovart × TapNow) */}
      {boundTokens.length > 0 && (
        <div
          data-testid="autolink-active-chips"
          className="flex flex-wrap items-center gap-1"
        >
          {boundTokens.map((item) => (
            <span
              key={item.id}
              data-testid={`autolink-chip-${item.id}`}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-accent)]"
            >
              <TokenIcon id={item.id} />
              <span>{item.token}</span>
              {!disabled && (
                <button
                  type="button"
                  aria-label={`移除 ${item.token}`}
                  onClick={() => removeToken(item)}
                  className="ml-0.5 rounded-sm p-0.5 opacity-65 transition-opacity hover:opacity-100"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      {/* Prompt Textarea */}
      <div className="relative">
        <textarea
          ref={textareaRef}
          rows={rows}
          value={value}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-autocomplete="list"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? listboxId : undefined}
          placeholder={placeholder}
          onChange={(event) =>
            handleInputChange(
              event.target.value,
              event.target.selectionStart ?? event.target.value.length
            )
          }
          onClick={(event) => {
            const target = event.currentTarget;
            const detected = detectMentionTrigger(
              target.value,
              target.selectionStart ?? target.value.length
            );
            setTrigger(detected);
          }}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            onBlur?.();
          }}
          className={
            textareaClassName ||
            `w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 leading-relaxed text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none ${
              compact ? 'text-[11px]' : 'text-xs'
            }`
          }
        />

        {/* Crisp Monochrome AutoLink @ Popover */}
        {menuOpen && (
          <div
            id={listboxId}
            role="listbox"
            data-testid="autolink-mention-menu"
            aria-label="AutoLink 资产引用菜单"
            className="absolute left-0 right-0 top-full z-50 mt-1 overflow-hidden rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-1 shadow-[var(--ef-shadow-float)]"
          >
            {filteredOptions.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-[var(--ef-ink-muted)]">
                无匹配资产
              </div>
            ) : (
              <div className="max-h-52 space-y-0.5 overflow-y-auto">
                {filteredOptions.map((opt, idx) => {
                  const isActive = idx === activeIndex;
                  const alreadyBound = value.includes(opt.token);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-testid={`autolink-option-${opt.id}`}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        insertToken(opt);
                      }}
                      onMouseEnter={() => setActiveIndex(idx)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                        isActive
                          ? 'bg-[var(--ef-surface-hover)]'
                          : 'hover:bg-[var(--ef-surface-subtle)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-accent)]">
                          <TokenIcon id={opt.id} />
                          {opt.token}
                        </span>
                        <span className="truncate text-[11px] text-[var(--ef-ink-secondary)]">
                          {opt.hint}
                        </span>
                      </span>
                      {alreadyBound && (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#16A34A]" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quiet Monochrome Helper Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="autolink-trigger-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setManualMenuOpen((open) => !open);
              setTrigger(null);
              setActiveIndex(0);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] disabled:opacity-45"
          >
            <AtSign className="h-3 w-3 text-[var(--ef-accent)]" />
            引用
          </button>

          {!compact &&
            options.slice(0, 2).map((opt) => {
              const bound = value.includes(opt.token);
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => (bound ? removeToken(opt) : insertToken(opt))}
                  className={`rounded-lg border px-1.5 py-0.5 font-mono-tabular text-[10px] transition-colors disabled:opacity-45 ${
                    bound
                      ? 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] font-medium text-[var(--ef-accent)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {opt.token}
                </button>
              );
            })}
        </div>

        {showAntiTextLeakToggle && (
          <button
            type="button"
            disabled={disabled}
            data-testid="autolink-anti-text-leak-toggle"
            aria-pressed={hasAntiTextLeak}
            onMouseDown={(event) => event.preventDefault()}
            onClick={toggleAntiTextLeak}
            className={`inline-flex items-center gap-1 rounded-lg border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-45 ${
              hasAntiTextLeak
                ? 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                hasAntiTextLeak ? 'bg-[#16A34A]' : 'bg-[var(--ef-border-strong)]'
              }`}
            />
            防文字串染
          </button>
        )}
      </div>
    </div>
  );
}
