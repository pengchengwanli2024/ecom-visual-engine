import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { EXTERNAL_MEDIA_PROVIDER_LABEL, saveProductComposite, type ExternalMediaProvider } from '../api/client';
import type { SkuArtifact } from '../types/workbench';
import { SafeImage } from './SafeImage';

interface Props {
  skuId: string;
  sourceRef: string;
  onClose: () => void;
  onSaved: (artifact: SkuArtifact) => void;
}

const fileInputClass = 'mt-1.5 block w-full min-w-0 rounded-lg border border-white/15 bg-[#090A0D] p-2 text-xs file:mr-2 file:rounded file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-[#F3F4F6]';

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
    if (mask.size > 20_000_000 || background.size > 20_000_000 || mask.size + background.size > 30_000_000) {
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
    <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={instructionsId}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      onClose={() => { if (!dialog.current?.open) onClose(); }}
      className="max-h-[90dvh] w-[min(calc(100vw_-_2rem),440px)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[#141821] p-5 text-[#F3F4F6] shadow-2xl backdrop:bg-black/75 backdrop:overscroll-contain backdrop:overflow-hidden sm:p-6">
      <h2 id={titleId} className="text-base font-semibold">合成商品场景</h2>
      <div className="mt-3 flex items-center gap-3">
        <SafeImage src={sourceRef} alt="用于合成的货源原图" className="h-20 w-16 shrink-0 rounded-lg border border-white/10 object-contain" />
        <p id={instructionsId} className="text-sm leading-relaxed text-[#D1D5DB]">
          使用当前货源原图的主体和独立背景，合成 1200×1600 PNG。成图入库后等待素材审校。
        </p>
      </div>
      <form onSubmit={(event) => void submit(event)} onChange={() => setError('')} className="mt-4 space-y-4">
        <div>
          <label className="block text-sm text-[#D1D5DB]">
            主体遮罩
            <input ref={maskInput} type="file" accept="image/png,.png" required disabled={saving}
              aria-describedby={maskHelpId} className={fileInputClass} />
          </label>
          <p id={maskHelpId} className="mt-1.5 text-xs leading-relaxed text-[#9CA3AF]">
            PNG 须与原图同尺寸并对齐。灰度遮罩中白色保留、黑色替换，也可使用透明 PNG 的透明度。
          </p>
        </div>
        <label className="block text-sm text-[#D1D5DB]">
          背景图
          <input ref={backgroundInput} type="file" accept="image/png,image/jpeg,image/webp" required disabled={saving}
            className={fileInputClass} />
        </label>
        <label className="block text-sm text-[#D1D5DB]">
          背景来源
          <select value={provider} disabled={saving} onChange={(event) => setProvider(event.target.value as ExternalMediaProvider)}
            className="mt-1.5 block w-full rounded-lg border border-white/15 bg-[#090A0D] px-2.5 py-2 text-[#F3F4F6]">
            {Object.entries(EXTERNAL_MEDIA_PROVIDER_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <p role="alert" className={error ? 'text-sm text-[#FCA5A5]' : 'sr-only'}>{error}</p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}
            className="rounded-lg border border-white/15 px-3 py-2 text-sm text-[#D1D5DB] disabled:opacity-50">取消</button>
          <button type="submit" disabled={saving}
            className="rounded-lg bg-[#E5A93C] px-3 py-2 text-sm font-semibold text-[#090A0D] disabled:opacity-50">
            {saving ? '正在合成…' : '合成并入库'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
