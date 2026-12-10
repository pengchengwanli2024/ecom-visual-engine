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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-white/[0.12] bg-[#13161D]"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div>
            <h2 id="new-sku-modal-title" className="text-sm font-semibold text-[#F1F3F5]">
              批量创建 SKU 视觉生产批次
            </h2>
            <p className="mt-0.5 text-xs text-[#8B92A1]">
              支持拖拽单张或多张货源图，自动生成 10 格分镜（1主图 + 4场景 + 3细节 + 2视频）
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={() => setNewSkuModalOpen(false)}
            className="rounded-md p-1 text-[#8B92A1] hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {submitError && submitError !== SOURCE_REQUIRED && (
            <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {submitError}
            </div>
          )}
          <div>
            <div className="mb-2 flex items-end justify-between">
              <div>
                <div className="text-xs font-medium text-[#E5E7EB]">
                  生产配方
                </div>
                <div className="mt-0.5 text-[10px] text-[#7C8496]">
                  一键预填目标市场、视觉规范和内容类型，后续仍可手动调整
                </div>
              </div>
              {activeRecipe && (
                <span className="rounded-md border border-[#E5A93C]/25 bg-[#E5A93C]/10 px-2 py-1 text-[10px] text-[#FDE68A]">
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
                  className={`rounded-xl border px-2.5 py-2.5 text-left transition-colors ${
                    activeRecipe === recipe.key
                      ? 'border-[#E5A93C]/70 bg-[#E5A93C]/10'
                      : 'border-white/[0.08] bg-[#0B0D11] hover:border-white/20'
                  }`}
                >
                  <div className="text-[11px] font-semibold text-[#F1F3F5]">
                    {recipe.label}
                  </div>
                  <div className="mt-1 text-[9px] leading-relaxed text-[#7C8496]">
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
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/20 bg-[#0B0D11] px-4 py-6 text-center transition-colors hover:border-[#E5A93C]/60"
          >
            <Upload className="h-6 w-6 text-[#E5A93C]" />
            <p className="mt-2 text-xs font-medium text-[#F1F3F5]">
              拖拽商品货源图到此处
            </p>
            <p id="new-sku-source-help" className="mt-0.5 text-[11px] text-[#8B92A1]">
              每张货源图创建一个 SKU。
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <label className="relative cursor-pointer rounded-md border border-white/[0.12] bg-[#191D26] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:text-white focus-within:ring-2 focus-within:ring-[#E5A93C]">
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
                  className="inline-flex items-center gap-1 rounded-md border border-white/[0.12] px-3 py-1.5 text-xs text-[#D1D5DB] hover:text-white aria-pressed:border-[#E5A93C] aria-pressed:text-[#FDE68A]"
                >
                  {useExamplePhoto && <Check className="h-3 w-3" aria-hidden="true" />}
                  使用示例磨豆机图
                </button>
              )}
            </div>
            {submitError === SOURCE_REQUIRED && (
              <p id="new-sku-error" role="alert" className="mt-2 text-xs text-red-300">{submitError}</p>
            )}

            {uploadedFiles.length > 0 && (
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {uploadedFiles.map((f, idx) => (
                  <div
                    key={`${f.name}_${idx}`}
                    className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#13161D] px-2 py-1 text-[11px] text-[#D1D5DB]"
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
              <label htmlFor="new-sku-product" className="mb-1 block text-xs text-[#9CA3AF]">商品名称</label>
              <input
                id="new-sku-product"
                type="text"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="例如：Aurora Pro 便携浓缩咖啡壶"
                className="w-full rounded-lg border border-white/[0.1] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="new-sku-code" className="mb-1 block text-xs text-[#9CA3AF]">SKU 编号前缀</label>
              <input
                id="new-sku-code"
                type="text"
                required
                value={skuCode}
                onChange={(e) => setSkuCode(e.target.value)}
                className="w-full rounded-lg border border-white/[0.1] bg-[#0B0D11] px-3 py-2 font-mono-tabular text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="new-sku-brand" className="mb-1 block text-xs text-[#9CA3AF]">绑定品牌基因包</label>
              <select
                id="new-sku-brand"
                value={brandId}
                onChange={(e) => setBrandId(e.target.value)}
                className="w-full rounded-lg border border-white/[0.1] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="new-sku-selling-points" className="mb-1 block text-xs text-[#9CA3AF]">
                核心卖点列表（逗号分隔）
              </label>
              <input
                id="new-sku-selling-points"
                type="text"
                value={sellingPointsText}
                onChange={(e) => setSellingPointsText(e.target.value)}
                placeholder="例如：便携机身，可调研磨"
                className="w-full rounded-lg border border-white/[0.1] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>
          </div>

          <details className="rounded-xl border border-white/[0.08] bg-[#0B0D11] px-3.5 py-2.5">
            <summary className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium text-[#D1D5DB]">
              <span>高级规格、语种与渲染模型设置（已按配方预填）</span>
              <span className="font-mono-tabular text-[10px] font-normal text-[#7C8496]">
                {activeLocale.nameZh} · {marketplaceProfile === 'ozon_product_image' ? 'Ozon 3:4' : '通用图'} ·{' '}
                {productionMode === 'image_only' ? '仅静图' : productionMode === 'video_only' ? '仅视频' : '图+视频'}
              </span>
            </summary>

            <div className="mt-3 space-y-3 border-t border-white/[0.06] pt-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[#9CA3AF]">
                    产品型号（自动写入产品文件夹档案）
                  </label>
                  <input
                    type="text"
                    value={modelNumber}
                    onChange={(e) => setModelNumber(e.target.value)}
                    placeholder="例如：AUR-G42-PRO"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-3 py-2 font-mono-tabular text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-[#9CA3AF]">
                    主规格参数（选填）
                  </label>
                  <input
                    type="text"
                    value={variantSpec}
                    onChange={(e) => setVariantSpec(e.target.value)}
                    placeholder="例如：38mm 七芯磨盘 / 35g 豆仓"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[#9CA3AF]">
                  主配色与色卡（选填）
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={variantColorHex}
                    onChange={(e) => setVariantColorHex(e.target.value)}
                    className="h-8 w-9 shrink-0 cursor-pointer rounded border border-white/[0.12] bg-[#13161D] p-0.5"
                  />
                  <input
                    type="text"
                    value={variantColorName}
                    onChange={(e) => setVariantColorName(e.target.value)}
                    placeholder="例如：曜石黑"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[#9CA3AF]">
                    目标国家与语种（自动匹配排版习惯）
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
                    className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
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
                  <label className="mb-1 block text-xs text-[#9CA3AF]">文案风格喜好</label>
                  <select
                    value={copyStyle}
                    onChange={(e) => setCopyStyle(e.target.value as CopyStyleKey)}
                    className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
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
                <label className="mb-1 block text-xs text-[#9CA3AF]">商品图规范</label>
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
                  className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-3 py-2 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
                >
                  <option value="general">通用商品图</option>
                  <option value="ozon_product_image">Ozon 商品图 · 俄语合规规范</option>
                </select>
                {marketplaceProfile === 'ozon_product_image' && (
                  <p className="mt-1 text-[10px] leading-relaxed text-[#E5A93C]">
                    3:4 构图、单一主体、产品占 65%–80%；底图不写字，俄文在底部安全区后贴。卖点需人工核对货源依据。
                  </p>
                )}
              </div>

              <div className="rounded-lg border border-white/[0.07] bg-[#13161D] px-3 py-2 text-[11px] text-[#9CA3AF]">
                <span className="font-medium text-[#E5A93C]">{activeLocale.layoutHabitTitle}</span>
                <span className="mx-1.5 text-[#4B5563]">·</span>
                <span>
                  留白 {activeLocale.preferredSafeArea.toUpperCase()} / {activeLocale.direction.toUpperCase()} · {activeLocale.layoutHabitSummary}
                </span>
              </div>

              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#9CA3AF]">生成内容类型与渲染模型</span>
                  <span className="font-mono-tabular text-[11px] text-[#E5A93C]">
                    {engineConfig.execution_engine === 'comfyui_api' ? 'ComfyUI API' : '云端引擎'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {PRODUCTION_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setProductionMode(opt.value)}
                      className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        productionMode === opt.value
                          ? 'border-[#E5A93C] bg-[#E5A93C]/12 text-[#F3F4F6]'
                          : 'border-white/[0.08] bg-[#13161D] text-[#9CA3AF] hover:border-white/20'
                      }`}
                    >
                      <div className="text-xs font-medium">{opt.shortLabel}</div>
                      <div className="mt-0.5 truncate text-[10px] text-[#7C8496]">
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
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">生图模型</label>
                      <select
                        value={imageModel}
                        onChange={(e) => setImageModel(e.target.value)}
                        className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-2.5 py-1.5 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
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
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">生视频模型</label>
                      <select
                        value={videoModel}
                        onChange={(e) => setVideoModel(e.target.value)}
                        className="w-full rounded-lg border border-white/[0.1] bg-[#13161D] px-2.5 py-1.5 text-xs text-[#F1F3F5] focus:border-[#E5A93C] focus:outline-none"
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

          <label className="flex items-center gap-2 text-xs text-[#D1D5DB]">
            <input
              type="checkbox"
              checked={autoPlan}
              onChange={(e) => setAutoPlan(e.target.checked)}
              className="h-4 w-4 rounded border-white/20 bg-[#0B0D11] accent-[#E5A93C]"
            />
            {productionMode === 'video_only'
              ? '创建后生成视频分镜，等待首帧审批'
              : '创建后生成分镜并将图片加入渲染队列'}
          </label>
          </div>

          <div className="flex shrink-0 justify-end gap-2 border-t border-white/[0.08] bg-[#13161D] px-5 py-3.5">
            <button
              type="button"
              onClick={() => setNewSkuModalOpen(false)}
              className="rounded-lg border border-white/[0.1] px-4 py-2 text-xs text-[#D1D5DB] hover:text-white"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || filesReading > 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#0B0D11] hover:bg-[#EEB854] disabled:opacity-50"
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
