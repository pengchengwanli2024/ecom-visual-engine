import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  EXTERNAL_MEDIA_PROVIDER_LABEL,
  saveProductComposite,
  type ExternalMediaProvider,
} from '../api/client';
import type { SkuArtifact } from '../types/workbench';
import { SafeImage } from './SafeImage';
import { Button, Select } from './ui';

interface Props {
  skuId: string;
  sourceRef: string;
  onClose: () => void;
  onSaved: (artifact: SkuArtifact) => void;
}

const fileInputClass =
  'mt-1.5 block w-full min-w-0 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] p-2 text-xs text-[var(--ef-ink)] file:mr-2 file:rounded-lg file:border-0 file:bg-[var(--ef-surface-subtle)] file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-[var(--ef-ink)]';

export function ProductCompositeDialog({ skuId, sourceRef, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const maskInput = useRef<HTMLInputElement>(null);
  const backgroundInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const instructionsId = useId();
  const maskHelpId = useId();
  const [provider, setProvider] = useState<ExternalMediaProvider>('imagegen');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    maskInput.current?.focus();
    return () => element?.close();
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const mask = maskInput.current?.files?.[0];
    const background = backgroundInput.current?.files?.[0];
    if (saving || !mask || !background) return;
    if (
      mask.size > 20_000_000 ||
      background.size > 20_000_000 ||
      mask.size + background.size > 30_000_000
    ) {
      setError('单个文件不得超过 20 MB，合计不得超过 30 MB');
      return;
    }
    setError('');
    setSaving(true);
    try {
      onSaved(await saveProductComposite(skuId, sourceRef, mask, background, provider));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '商品场景合成失败');
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={instructionsId}
      onCancel={(event) => {
        if (saving) event.preventDefault();
      }}
      onClose={() => {
        if (!dialog.current?.open) onClose();
      }}
      className="max-h-[90dvh] w-[min(calc(100vw-1.5rem),440px)] overflow-y-auto overscroll-contain rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] backdrop:bg-black/50 backdrop:backdrop-blur-xs backdrop:overscroll-contain backdrop:overflow-hidden sm:p-6"
    >
      <h2 id={titleId} className="font-display text-base font-semibold text-[var(--ef-ink)]">
        合成商品场景
      </h2>
      <div className="mt-3 flex items-center gap-3">
        <div className="ef-checkerboard h-20 w-16 shrink-0 overflow-hidden rounded-xl border border-[var(--ef-border)]">
          <SafeImage
            src={sourceRef}
            alt="用于合成的货源原图"
            className="h-full w-full object-contain"
          />
        </div>
        <p id={instructionsId} className="min-w-0 text-sm leading-relaxed text-[var(--ef-ink-secondary)]">
          使用当前货源主体与独立背景合成 1200×1600 PNG。
        </p>
      </div>
      <form
        onSubmit={(event) => void submit(event)}
        onChange={() => setError('')}
        className="mt-4 space-y-4"
      >
        <div>
          <label className="block text-xs font-medium text-[var(--ef-ink-secondary)]">
            主体遮罩
            <input
              ref={maskInput}
              type="file"
              accept="image/png,.png"
              required
              disabled={saving}
              aria-describedby={maskHelpId}
              className={fileInputClass}
            />
          </label>
          <p id={maskHelpId} className="mt-1.5 text-xs leading-relaxed text-[var(--ef-ink-muted)]">
            PNG 与原图同尺寸对齐（白色保留、黑色替换或透明通道）。
          </p>
        </div>
        <label className="block text-xs font-medium text-[var(--ef-ink-secondary)]">
          背景图
          <input
            ref={backgroundInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            required
            disabled={saving}
            className={fileInputClass}
          />
        </label>
        <label className="block text-xs font-medium text-[var(--ef-ink-secondary)]">
          背景来源
          <Select
            value={provider}
            disabled={saving}
            onChange={(event) => setProvider(event.target.value as ExternalMediaProvider)}
            className="mt-1.5"
          >
            {Object.entries(EXTERNAL_MEDIA_PROVIDER_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        <p role="alert" className={error ? 'text-sm text-[var(--ef-blocked)]' : 'sr-only'}>
          {error}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            size="md"
            pill
            disabled={saving}
            onClick={() => dialog.current?.close()}
          >
            取消
          </Button>
          <Button type="submit" variant="primary" size="md" pill disabled={saving}>
            {saving ? '正在合成…' : '合成并入库'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
