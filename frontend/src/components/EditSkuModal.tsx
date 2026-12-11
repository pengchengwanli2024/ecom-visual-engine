import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CloudUpload, Loader2, Save, Trash2, X } from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  SUPPORTED_LANGUAGES,
} from '../constants/localization';
import { PRODUCTION_MODE_OPTIONS } from '../constants/models';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  CopyStyleKey,
  MarketplaceProfile,
  ProductionMode,
  SkuProject,
  SupportedLanguageCode,
} from '../types/workbench';
import { SafeImage } from './SafeImage';

interface EditSkuModalProps {
  sku: SkuProject;
  onClose: () => void;
  onRequestDelete?: (sku: SkuProject) => void;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

export function EditSkuModal({
  sku,
  onClose,
  onRequestDelete,
}: EditSkuModalProps) {
  const { brands, updateSkuProfile, setNotice } = useWorkbenchStore();
  const [skuCode, setSkuCode] = useState(sku.sku_code);
  const [productName, setProductName] = useState(sku.product_name);
  const [brandId, setBrandId] = useState(sku.brand_id || brands[0]?.id || '');
  const [sellingPointsText, setSellingPointsText] = useState(
    (sku.selling_points || []).join('，')
  );
  const [targetLang, setTargetLang] = useState<SupportedLanguageCode>(
    sku.target_lang || 'zh'
  );
  const [copyStyle, setCopyStyle] = useState<CopyStyleKey>(
    sku.copy_style || 'luxury_minimal'
  );
  const [productionMode, setProductionMode] = useState<ProductionMode>(
    sku.production_mode || 'image_and_video'
  );
  const [marketplaceProfile, setMarketplaceProfile] =
    useState<MarketplaceProfile>(sku.marketplace_profile || 'general');
  const [category, setCategory] = useState(sku.category || '');
  const [notes, setNotes] = useState(sku.notes || '');
  const [newSourceDataUrl, setNewSourceDataUrl] = useState<string | null>(null);
  const [newSourceFileName, setNewSourceFileName] = useState<string | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setNotice({ type: 'error', text: '请选择 PNG、JPG、WebP 或 GIF 图片。' });
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setNotice({ type: 'error', text: '单张图片大小不能超过 15MB。' });
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setNewSourceDataUrl(dataUrl);
      setNewSourceFileName(file.name);
    } catch {
      setNotice({ type: 'error', text: '读取本地图片失败，请重试。' });
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!skuCode.trim()) {
      setNotice({ type: 'error', text: 'SKU 编号不能为空。' });
      return;
    }
    if (!productName.trim()) {
      setNotice({ type: 'error', text: '商品名称不能为空。' });
      return;
    }
    setSaving(true);
    try {
      const sellingPoints = sellingPointsText
        .split(/[\n,，、；;]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      const updated = await updateSkuProfile(sku.id, {
        sku_code: skuCode.trim(),
        product_name: productName.trim(),
        brand_id: brandId || undefined,
        selling_points: sellingPoints,
        target_lang: targetLang,
        copy_style: copyStyle,
        production_mode: productionMode,
        marketplace_profile: marketplaceProfile,
        category: category.trim(),
        notes: notes.trim(),
        ...(newSourceDataUrl ? { source_image_url: newSourceDataUrl } : {}),
      });
      if (updated) {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const previewUrl =
    newSourceDataUrl || sku.cutout_image_url || sku.source_images[0] || '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`编辑 SKU 批次 ${sku.sku_code}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]">
        <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">
            编辑 SKU 视觉批次
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭编辑弹窗"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex-1 space-y-4 overflow-y-auto px-5 py-4"
        >
          {/* Top row: photo preview + core identifiers */}
          <div className="flex flex-col gap-4 sm:flex-row">
            <div className="shrink-0">
              <div className="mb-1 text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                货源主图
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="group relative h-28 w-28 overflow-hidden rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-left"
                title="点击替换货源主图"
              >
                <SafeImage
                  src={previewUrl}
                  alt={productName || sku.sku_code}
                  fallbackLabel="点击上传"
                />
                <span
                  data-photo-scrim="true"
                  className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/60 text-[10px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100"
                >
                  <CloudUpload className="h-4 w-4" />
                  替换底图
                </span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={(event) => {
                  void handleFileChange(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
              {newSourceFileName && (
                <div className="mt-1 max-w-28 truncate text-[10px] text-[var(--ef-accent)]">
                  已选：{newSourceFileName}
                </div>
              )}
            </div>

            <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                商品名称
                <input
                  type="text"
                  required
                  value={productName}
                  onChange={(event) => setProductName(event.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </label>

              <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                SKU 编号
                <input
                  type="text"
                  required
                  value={skuCode}
                  onChange={(event) => setSkuCode(event.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </label>

              <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                绑定品牌基因包
                <select
                  value={brandId}
                  onChange={(event) => setBrandId(event.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                >
                  {brands.map((brand) => (
                    <option key={brand.id} value={brand.id}>
                      {brand.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                品类 / 标签（选填）
                <input
                  type="text"
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  placeholder="例如：厨房小家电 / 咖啡器具"
                  className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </label>
            </div>
          </div>

          <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
            核心卖点（用逗号或换行分隔）
            <textarea
              rows={2}
              value={sellingPointsText}
              onChange={(event) => setSellingPointsText(event.target.value)}
              placeholder="例如：航空铝一体机身，38mm 精密磨芯，36 档精准调节"
              className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              目标语种
              <select
                value={targetLang}
                onChange={(event) =>
                  setTargetLang(event.target.value as SupportedLanguageCode)
                }
                className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.nameZh} ({lang.code.toUpperCase()})
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              文案风格
              <select
                value={copyStyle}
                onChange={(event) =>
                  setCopyStyle(event.target.value as CopyStyleKey)
                }
                className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                {COPY_STYLE_PRESETS.map((preset) => (
                  <option key={preset.key} value={preset.key}>
                    {preset.label.split(' · ')[0]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              生产类型
              <select
                value={productionMode}
                onChange={(event) =>
                  setProductionMode(event.target.value as ProductionMode)
                }
                className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                {PRODUCTION_MODE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.shortLabel}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              平台规格
              <select
                value={marketplaceProfile}
                onChange={(event) =>
                  setMarketplaceProfile(
                    event.target.value as MarketplaceProfile
                  )
                }
                className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                <option value="general">通用跨境电商</option>
                <option value="ozon_product_image">Ozon 3:4 规范</option>
              </select>
            </label>
          </div>

          <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
            批次备注（选填）
            <input
              type="text"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="如：大促主推色、需要保留英文卖点角标等"
              className="mt-1 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border)] pt-3.5">
            {onRequestDelete ? (
              <button
                type="button"
                onClick={() => onRequestDelete(sku)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs font-medium text-[var(--ef-blocked)] transition-opacity hover:opacity-85"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除此批次
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-4 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-60"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                保存修改
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
