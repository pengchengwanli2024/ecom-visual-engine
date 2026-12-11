import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import { Check, Loader2, Upload, X } from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  getLanguageConfig,
} from '../constants/localization';
import {
  IMAGE_MODEL_OPTIONS,
  PRODUCTION_MODE_OPTIONS,
  VIDEO_MODEL_OPTIONS,
} from '../constants/models';
import sampleSourceImage from '../assets/images/sku_grinder_source_1795855429829.jpg';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  CopyStyleKey,
  MarketplaceProfile,
  ProductVariant,
  ProductionMode,
  SupportedLanguageCode,
} from '../types/workbench';

const PRODUCTION_RECIPES: Array<{
  key: string;
  label: string;
  description: string;
  targetLang: SupportedLanguageCode;
  profile: MarketplaceProfile;
  copyStyle: CopyStyleKey;
  productionMode: ProductionMode;
}> = [
  {
    key: 'ozon',
    label: 'Ozon 商品图',
    description: '俄语 · 3:4 · 产品锁真',
    targetLang: 'ru',
    profile: 'ozon_product_image',
    copyStyle: 'direct_conversion',
    productionMode: 'image_only',
  },
  {
    key: 'amazon',
    label: 'Amazon 主图套图',
    description: '英语 · 卖点直击 · 静态图',
    targetLang: 'en',
    profile: 'general',
    copyStyle: 'direct_conversion',
    productionMode: 'image_only',
  },
  {
    key: 'tiktok',
    label: 'TikTok 商品视频',
    description: '英语 · 9:16 首帧与短视频',
    targetLang: 'en',
    profile: 'general',
    copyStyle: 'social_trendy',
    productionMode: 'image_and_video',
  },
  {
    key: 'domestic_brand',
    label: '国内品牌上新',
    description: '中文 · 品牌叙事 · 图+视频',
    targetLang: 'zh',
    profile: 'general',
    copyStyle: 'luxury_minimal',
    productionMode: 'image_and_video',
  },
];

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const SOURCE_REQUIRED = '请上传货源图，或选择示例磨豆机图。';

export function NewSkuModal() {
  const {
    isNewSkuModalOpen,
    setNewSkuModalOpen,
    brands,
    localePresets,
    engineConfig,
    createSkusBatch,
  } = useWorkbenchStore();

  const [skuCode, setSkuCode] = useState(`SKU-NEW-${Math.floor(100 + Math.random() * 899)}`);
  const [productName, setProductName] = useState('');
  const [modelNumber, setModelNumber] = useState('');
  const [variantSpec, setVariantSpec] = useState('');
  const [variantColorName, setVariantColorName] = useState('');
  const [variantColorHex, setVariantColorHex] = useState('#1E2026');
  const [brandId, setBrandId] = useState(brands[0]?.id ?? '');
  const [sellingPointsText, setSellingPointsText] = useState('');
  const [targetLang, setTargetLang] = useState<SupportedLanguageCode>('en');
  const [marketplaceProfile, setMarketplaceProfile] =
    useState<MarketplaceProfile>('general');
  const [copyStyle, setCopyStyle] = useState<CopyStyleKey>('luxury_minimal');
  const [productionMode, setProductionMode] =
    useState<ProductionMode>('image_and_video');
  const [imageModel, setImageModel] = useState(engineConfig.default_image_model);
  const [videoModel, setVideoModel] = useState(engineConfig.default_video_model);
  const [uploadedFiles, setUploadedFiles] = useState<Array<{ name: string; dataUrl: string }>>([]);
  const [useExamplePhoto, setUseExamplePhoto] = useState(false);
  const [filesReading, setFilesReading] = useState(0);
  const sourceGroupRef = useRef<HTMLDivElement>(null);
  const sourceInputRef = useRef<HTMLInputElement>(null);
  const [autoPlan, setAutoPlan] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [activeRecipe, setActiveRecipe] = useState('');

  useEffect(() => {
    if (!isNewSkuModalOpen) return;
    setImageModel(engineConfig.default_image_model);
    setVideoModel(engineConfig.default_video_model);
    if (!brandId && brands.length > 0) {
      setBrandId(brands[0].id);
    }
  }, [
    isNewSkuModalOpen,
    engineConfig.default_image_model,
    engineConfig.default_video_model,
    brandId,
    brands,
  ]);

  useEffect(() => {
    if (!isNewSkuModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setNewSkuModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isNewSkuModalOpen, setNewSkuModalOpen]);

  if (!isNewSkuModalOpen) return null;

  const activeLocale = getLanguageConfig(targetLang, localePresets);

  const availableImageModels = IMAGE_MODEL_OPTIONS.filter(
    (m) => m.engine === engineConfig.execution_engine
  );
  const availableVideoModels = VIDEO_MODEL_OPTIONS.filter(
    (m) => m.engine === engineConfig.execution_engine
  );

  const handleFiles = async (files: FileList | null) => {
    if (!files?.length || submitting) return;
    const images = Array.from(files).filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) {
      setSubmitError('请选择图片文件。');
      return;
    }
    setSubmitError('');
    setUseExamplePhoto(false);
    setFilesReading((count) => count + 1);
    try {
      const list: Array<{ name: string; dataUrl: string }> = [];
      for (const file of images) {
        list.push({ name: file.name, dataUrl: await readFileAsDataUrl(file) });
      }
      setUploadedFiles((prev) => [...prev, ...list]);
      setProductName((name) => name || list[0].name.replace(/\.[^.]+$/, ''));
    } catch {
      setSubmitError('无法读取所选图片，请重新选择。');
    } finally {
      setFilesReading((count) => count - 1);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    void handleFiles(e.dataTransfer.files);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || filesReading > 0) return;
    if (!uploadedFiles.length && !useExamplePhoto) {
      setSubmitError(SOURCE_REQUIRED);
      sourceInputRef.current?.focus({ preventScroll: true });
      sourceGroupRef.current?.scrollIntoView({ block: 'center' });
      return;
    }
    setSubmitError('');
    setSubmitting(true);
    try {
      const sellingPoints = sellingPointsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);

      const initialVariants: ProductVariant[] =
        modelNumber.trim() || variantSpec.trim() || variantColorName.trim()
          ? [
              {
                id: `var_${Date.now().toString(36)}`,
                model_no: modelNumber.trim() || skuCode.trim(),
                spec: variantSpec.trim() || '标准规格',
                color_name: variantColorName.trim() || '默认色',
                color_hex: variantColorHex,
              },
            ]
          : [];

      if (uploadedFiles.length > 1) {
        const items = uploadedFiles.map((f, idx) => ({
          sku_code: `${skuCode}-${idx + 1}`,
          brand_id: (brandId || brands[0]?.id) || '',
          product_name: f.name.replace(/\.[^.]+$/, '') || `${productName} ${idx + 1}`,
          model_number: modelNumber.trim() ? `${modelNumber.trim()}-${idx + 1}` : undefined,
          variants: initialVariants,
          selling_points: sellingPoints,
          target_lang: targetLang,
          copy_style: copyStyle,
          marketplace_profile: marketplaceProfile,
          production_mode: productionMode,
          image_model: imageModel,
          video_model: videoModel,
          source_image_url: f.dataUrl,
        }));
        const created = await createSkusBatch(items, autoPlan);
        if (!created) {
          setSubmitError(
            useWorkbenchStore.getState().notice?.text || '批量创建失败，请检查表单或重试'
          );
        }
      } else {
        let sourceImage = uploadedFiles[0]?.dataUrl;
        if (!sourceImage) {
          const example = await fetch(sampleSourceImage);
          if (!example.ok) throw new Error('无法读取示例磨豆机图，请重试或上传货源图。');
          sourceImage = await readFileAsDataUrl(await example.blob());
        }
        const created = await createSkusBatch(
          [
            {
              sku_code: skuCode.trim() || `SKU-${Date.now().toString().slice(-4)}`,
              brand_id: (brandId || brands[0]?.id) || '',
              product_name: productName.trim() || uploadedFiles[0]?.name.replace(/\.[^.]+$/, '') || '示例磨豆机',
              model_number: modelNumber.trim() || undefined,
              variants: initialVariants,
              selling_points: sellingPoints,
              target_lang: targetLang,
              copy_style: copyStyle,
              marketplace_profile: marketplaceProfile,
              production_mode: productionMode,
              image_model: imageModel,
              video_model: videoModel,
              source_image_url: sourceImage,
            },
          ],
          autoPlan
        );
        if (!created) {
          setSubmitError(
            useWorkbenchStore.getState().notice?.text || '创建失败，请检查表单或重试'
          );
        }
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '创建失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-sku-modal-title"
      onClick={() => setNewSkuModalOpen(false)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setNewSkuModalOpen(false);
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--ef-border)] px-5 py-4">
          <h2 id="new-sku-modal-title" className="text-sm font-semibold text-[var(--ef-ink)]">
            批量创建 SKU 视觉生产批次
          </h2>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={() => setNewSkuModalOpen(false)}
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {submitError && submitError !== SOURCE_REQUIRED && (
            <div role="alert" className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]">
              {submitError}
            </div>
          )}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="text-xs font-medium text-[var(--ef-ink-secondary)]">
                生产配方
              </div>
              {activeRecipe && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" aria-hidden="true" />
                  已应用
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PRODUCTION_RECIPES.map((recipe) => (
                <button
                  key={recipe.key}
                  type="button"
                  onClick={() => {
                    setActiveRecipe(recipe.key);
                    setTargetLang(recipe.targetLang);
                    setMarketplaceProfile(recipe.profile);
                    setCopyStyle(recipe.copyStyle);
                    setProductionMode(recipe.productionMode);
                  }}
                  className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    activeRecipe === recipe.key
                      ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] hover:border-[var(--ef-border-strong)]'
                  }`}
                >
                  <div className="text-[11px] font-semibold text-[var(--ef-ink)]">
                    {recipe.label}
                  </div>
                  <div className="mt-1 text-[10px] leading-relaxed text-[var(--ef-ink-muted)]">
                    {recipe.description}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div
            ref={sourceGroupRef}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-4 py-6 text-center transition-colors hover:border-[var(--ef-ink-muted)]"
          >
            <Upload className="h-5 w-5 text-[var(--ef-ink-muted)]" />
            <p className="mt-2 text-xs font-medium text-[var(--ef-ink)]">
              拖拽商品货源图到此处
            </p>
            <p id="new-sku-source-help" className="mt-0.5 text-[11px] text-[var(--ef-ink-muted)]">
              每张货源图创建一个 SKU。
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <label className="relative cursor-pointer rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] focus-within:ring-2 focus-within:ring-[var(--ef-accent)]">
                选择图片文件
                <input
                  ref={sourceInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={submitting}
                  aria-invalid={submitError === SOURCE_REQUIRED || undefined}
                  aria-describedby={submitError === SOURCE_REQUIRED ? 'new-sku-source-help new-sku-error' : 'new-sku-source-help'}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => void handleFiles(e.target.files)}
                  className="sr-only"
                />
              </label>
              {!uploadedFiles.length && (
                <button
                  type="button"
                  aria-pressed={useExamplePhoto}
                  disabled={submitting || filesReading > 0}
                  onClick={() => {
                    setUseExamplePhoto(!useExamplePhoto);
                    setSubmitError('');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:text-[var(--ef-ink)] aria-pressed:border-[var(--ef-accent)] aria-pressed:bg-[var(--ef-accent-tint)] aria-pressed:text-[var(--ef-accent)]"
                >
                  {useExamplePhoto && <Check className="h-3 w-3" aria-hidden="true" />}
                  使用示例磨豆机图
                </button>
              )}
            </div>
            {submitError === SOURCE_REQUIRED && (
              <p id="new-sku-error" role="alert" className="mt-2 text-xs text-[var(--ef-blocked)]">{submitError}</p>
            )}

            {uploadedFiles.length > 0 && (
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {uploadedFiles.map((f, idx) => (
                  <div
                    key={`${f.name}_${idx}`}
                    className="flex items-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[11px] text-[var(--ef-ink-secondary)]"
                  >
                    <img
                      src={f.dataUrl}
                      alt={f.name}
                      className="h-5 w-5 rounded object-cover"
                    />
                    <span className="max-w-[120px] truncate">{f.name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="new-sku-product" className="mb-1 block text-xs font-medium text-[var(--ef-ink-secondary)]">商品名称</label>
              <input
                id="new-sku-product"
                type="text"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="例如：Aurora Pro 便携浓缩咖啡壶"
                className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="new-sku-code" className="mb-1 block text-xs font-medium text-[var(--ef-ink-secondary)]">SKU 编号前缀</label>
              <input
                id="new-sku-code"
                type="text"
                required
                value={skuCode}
                onChange={(e) => setSkuCode(e.target.value)}
                className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="new-sku-brand" className="mb-1 block text-xs font-medium text-[var(--ef-ink-secondary)]">绑定品牌基因包</label>
              <select
                id="new-sku-brand"
                value={brandId}
                onChange={(e) => setBrandId(e.target.value)}
                className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="new-sku-selling-points" className="mb-1 block text-xs font-medium text-[var(--ef-ink-secondary)]">
                核心卖点（逗号分隔）
              </label>
              <input
                id="new-sku-selling-points"
                type="text"
                value={sellingPointsText}
                onChange={(e) => setSellingPointsText(e.target.value)}
                placeholder="例如：便携机身，可调研磨"
                className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
            </div>
          </div>

          <details className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
            <summary className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium text-[var(--ef-ink-secondary)]">
              <span>高级规格与渲染设置</span>
              <span className="font-mono-tabular text-[10px] font-normal text-[var(--ef-ink-muted)]">
                {activeLocale.nameZh} · {marketplaceProfile === 'ozon_product_image' ? 'Ozon 3:4' : '通用图'} ·{' '}
                {productionMode === 'image_only' ? '仅静图' : productionMode === 'video_only' ? '仅视频' : '图+视频'}
              </span>
            </summary>

            <div className="mt-3 space-y-3 border-t border-[var(--ef-border)] pt-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[var(--ef-ink-secondary)]">
                    产品型号
                  </label>
                  <input
                    type="text"
                    value={modelNumber}
                    onChange={(e) => setModelNumber(e.target.value)}
                    placeholder="例如：AUR-G42-PRO"
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-[var(--ef-ink-secondary)]">
                    主规格参数
                  </label>
                  <input
                    type="text"
                    value={variantSpec}
                    onChange={(e) => setVariantSpec(e.target.value)}
                    placeholder="例如：38mm 七芯磨盘 / 35g 豆仓"
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[var(--ef-ink-secondary)]">
                  主配色与色卡
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={variantColorHex}
                    onChange={(e) => setVariantColorHex(e.target.value)}
                    className="h-8 w-9 shrink-0 cursor-pointer rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-0.5"
                  />
                  <input
                    type="text"
                    value={variantColorName}
                    onChange={(e) => setVariantColorName(e.target.value)}
                    placeholder="例如：曜石黑"
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[var(--ef-ink-secondary)]">
                    目标国家与语种
                  </label>
                  <select
                    value={targetLang}
                    onChange={(e) => {
                      const code = e.target.value as SupportedLanguageCode;
                      setTargetLang(code);
                      if (code !== 'ru' && marketplaceProfile === 'ozon_product_image') {
                        setMarketplaceProfile('general');
                      }
                      const preset = getLanguageConfig(code, localePresets);
                      setCopyStyle(preset.recommendedStyle);
                    }}
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  >
                    {localePresets.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.nameZh} · {lang.nativeName} ({lang.region}
                        {lang.direction === 'rtl' ? ' · RTL' : ''})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-[var(--ef-ink-secondary)]">文案风格</label>
                  <select
                    value={copyStyle}
                    onChange={(e) => setCopyStyle(e.target.value as CopyStyleKey)}
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  >
                    {COPY_STYLE_PRESETS.map((style) => (
                      <option key={style.key} value={style.key}>
                        {style.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[var(--ef-ink-secondary)]">商品图规范</label>
                <select
                  value={marketplaceProfile}
                  onChange={(e) => {
                    const profile = e.target.value as MarketplaceProfile;
                    setMarketplaceProfile(profile);
                    if (profile === 'ozon_product_image') {
                      setTargetLang('ru');
                      setCopyStyle('direct_conversion');
                    }
                  }}
                  className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                >
                  <option value="general">通用商品图</option>
                  <option value="ozon_product_image">Ozon 商品图 · 俄语合规规范</option>
                </select>
                {marketplaceProfile === 'ozon_product_image' && (
                  <p className="mt-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                    3:4 构图 · 产品占 65%–80% · 俄文底部安全区后贴
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2 text-[11px] text-[var(--ef-ink-muted)]">
                <span className="font-medium text-[var(--ef-ink)]">{activeLocale.layoutHabitTitle}</span>
                <span className="mx-1.5 text-[var(--ef-ink-subtle)]">·</span>
                <span className="font-mono-tabular">
                  {activeLocale.preferredSafeArea.toUpperCase()} / {activeLocale.direction.toUpperCase()}
                </span>
              </div>

              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[var(--ef-ink-secondary)]">内容类型与模型</span>
                  <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#2563EB]" aria-hidden="true" />
                    {engineConfig.execution_engine === 'comfyui_api' ? 'ComfyUI API' : '云端引擎'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {PRODUCTION_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setProductionMode(opt.value)}
                      className={`rounded-xl border px-2.5 py-2 text-left transition-colors ${
                        productionMode === opt.value
                          ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      <div className="text-xs font-medium">{opt.shortLabel}</div>
                      <div className="mt-0.5 truncate text-[10px] text-[var(--ef-ink-muted)]">
                        {opt.value === 'image_only'
                          ? '8 格静态图'
                          : opt.value === 'video_only'
                          ? '2 格短视频'
                          : '8 图 + 2 视频'}
                      </div>
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {productionMode !== 'video_only' && (
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-secondary)]">生图模型</label>
                      <select
                        value={imageModel}
                        onChange={(e) => setImageModel(e.target.value)}
                        className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                      >
                        {availableImageModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {productionMode !== 'image_only' && (
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-secondary)]">生视频模型</label>
                      <select
                        value={videoModel}
                        onChange={(e) => setVideoModel(e.target.value)}
                        className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                      >
                        {availableVideoModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </details>

          <label className="flex items-center gap-2 text-xs text-[var(--ef-ink-secondary)]">
            <input
              type="checkbox"
              checked={autoPlan}
              onChange={(e) => setAutoPlan(e.target.checked)}
              className="h-4 w-4 rounded border-[var(--ef-border-strong)] bg-[var(--ef-surface)] accent-[var(--ef-primary)]"
            />
            {productionMode === 'video_only'
              ? '创建后生成视频分镜，等待首帧审批'
              : '创建后生成分镜并将图片加入渲染队列'}
          </label>
          </div>

          <div className="flex shrink-0 justify-end gap-2 border-t border-[var(--ef-border)] bg-[var(--ef-surface)] px-5 py-3.5">
            <button
              type="button"
              onClick={() => setNewSkuModalOpen(false)}
              className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-4 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || filesReading > 0}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {submitting ? '正在创建...' : filesReading > 0 ? '正在读取货源图...' : '确认创建批次'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
