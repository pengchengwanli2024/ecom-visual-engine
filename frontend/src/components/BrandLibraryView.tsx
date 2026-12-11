import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Check,
  Copy,
  ImagePlus,
  Loader2,
  Palette,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Type,
  Upload,
  WandSparkles,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { BrandPreset } from '../types/workbench';
import { InfoTip } from './InfoTip';
import { SafeImage } from './SafeImage';

const DISPLAY_FONTS = [
  'Plus Jakarta Sans',
  'Outfit',
  'Playfair Display',
  'Cormorant Garamond',
  'Manrope',
];

const BODY_FONTS = [
  'Inter',
  'Plus Jakarta Sans',
  'IBM Plex Sans',
  'Noto Sans SC',
  'DM Sans',
];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function getBrandInitials(name: string): string {
  const cleaned = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (!cleaned) return 'JZ';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

interface BrandDraft {
  name: string;
  tagline: string;
  target_audience: string;
  voice_tone_text: string;
  logo_url: string;
  logo_dark_url: string;
  primary: string;
  accent: string;
  bg: string;
  secondary: string;
  text: string;
  display_font: string;
  body_font: string;
  lighting_style: string;
  camera_lens: string;
  material_keywords_text: string;
  visual_guidelines: string;
  negative_prompts: string;
  moodboard_urls: string[];
}

function toDraft(brand: BrandPreset): BrandDraft {
  return {
    name: brand.name,
    tagline: brand.tagline || '',
    target_audience: brand.target_audience || '',
    voice_tone_text: (brand.voice_tone || []).join(', '),
    logo_url: brand.logo_url || '',
    logo_dark_url: brand.logo_dark_url || '',
    primary: brand.color_palette.primary || '#14161B',
    accent: brand.color_palette.accent || '#E5A93C',
    bg: brand.color_palette.bg || '#EFECE6',
    secondary: brand.color_palette.secondary || '#2E323D',
    text: brand.color_palette.text || '#F4F5F7',
    display_font: brand.display_font || 'Plus Jakarta Sans',
    body_font: brand.body_font || 'Inter',
    lighting_style: brand.lighting_style || '',
    camera_lens: brand.camera_lens || '',
    material_keywords_text: (brand.material_keywords || []).join(', '),
    visual_guidelines: brand.visual_guidelines || '',
    negative_prompts: brand.negative_prompts || '',
    moodboard_urls: [...(brand.moodboard_urls || [])],
  };
}

export function BrandLibraryView() {
  const {
    brands,
    skus,
    createBrand,
    updateBrand,
    deleteBrand,
    generateAiBrand,
    createSkill,
    uploadMediaFile,
    setNotice,
  } = useWorkbenchStore();

  const [selectedBrandId, setSelectedBrandId] = useState<string>(brands[0]?.id || '');
  const [draft, setDraft] = useState<BrandDraft | null>(
    brands[0] ? toDraft(brands[0]) : null
  );
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [distillingSkill, setDistillingSkill] = useState(false);
  const [distilledOk, setDistilledOk] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedHex, setCopiedHex] = useState<string | null>(null);

  // AI Brand Generator panel
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [aiBrief, setAiBrief] = useState('');
  const [aiCategory, setAiCategory] = useState('轻奢桌面与精品生活电器');
  const [generatingAi, setGeneratingAi] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState<
    null | 'logo_light' | 'logo_dark' | 'moodboard'
  >(null);

  const logoLightInputRef = useRef<HTMLInputElement>(null);
  const logoDarkInputRef = useRef<HTMLInputElement>(null);
  const moodboardInputRef = useRef<HTMLInputElement>(null);

  const activeBrand = useMemo(
    () => brands.find((b) => b.id === selectedBrandId) ?? brands[0] ?? null,
    [brands, selectedBrandId]
  );

  useEffect(() => {
    if (!activeBrand) {
      setDraft(null);
      setIsDirty(false);
      return;
    }
    if (selectedBrandId !== activeBrand.id) {
      setSelectedBrandId(activeBrand.id);
    }
    setDraft(toDraft(activeBrand));
    setIsDirty(false);
    setConfirmDelete(false);
    setDistilledOk(false);
  }, [activeBrand?.id, activeBrand?.updated_at]);

  const skuCountByBrand = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of skus) {
      map[s.brand_id] = (map[s.brand_id] || 0) + 1;
    }
    return map;
  }, [skus]);

  const patchDraft = (partial: Partial<BrandDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...partial } : prev));
    setIsDirty(true);
  };

  const handleSave = async () => {
    if (!activeBrand || !draft) return;
    if (!draft.name.trim()) {
      setNotice({ type: 'error', text: '品牌名称不能为空' });
      return;
    }
    setSaving(true);
    try {
      const updated = await updateBrand(activeBrand.id, {
        name: draft.name.trim(),
        tagline: draft.tagline.trim(),
        target_audience: draft.target_audience.trim(),
        voice_tone: draft.voice_tone_text
          .split(/[,，、/]/)
          .map((s) => s.trim())
          .filter(Boolean),
        logo_url: draft.logo_url || undefined,
        logo_dark_url: draft.logo_dark_url || undefined,
        color_palette: {
          primary: draft.primary,
          accent: draft.accent,
          bg: draft.bg,
          secondary: draft.secondary,
          text: draft.text,
        },
        display_font: draft.display_font,
        body_font: draft.body_font,
        lighting_style: draft.lighting_style.trim(),
        camera_lens: draft.camera_lens.trim(),
        material_keywords: draft.material_keywords_text
          .split(/[,，、/]/)
          .map((s) => s.trim())
          .filter(Boolean),
        visual_guidelines: draft.visual_guidelines.trim(),
        negative_prompts: draft.negative_prompts.trim(),
        moodboard_urls: draft.moodboard_urls,
      });
      if (updated) {
        setIsDirty(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDistillBrandSkill = async () => {
    if (!activeBrand || !draft) return;
    setDistillingSkill(true);
    try {
      const brandName = draft.name.trim() || activeBrand.name;
      const tone = draft.voice_tone_text.trim() || '克制专业、高转化商业质感';
      const materials = draft.material_keywords_text.trim() || '细腻真实材质';
      const instructions = [
        `# ${brandName} 品牌视觉规范技能（Lovart Skill Distiller 蒸馏）`,
        `- 品牌口号：${draft.tagline.trim() || '（待补充）'}`,
        `- 目标人群：${draft.target_audience.trim() || '跨境中高端消费客群'}`,
        `- 语气调性：${tone}`,
        `- 严格色板（HEX）：主色 ${draft.primary} · 强调色 ${draft.accent} · 画布底色 ${draft.bg} · 辅助色 ${draft.secondary} · 文字色 ${draft.text}`,
        `- 字体搭配：标题 ${draft.display_font} / 正文 ${draft.body_font}`,
        `- 摄影布光与镜头：${draft.lighting_style.trim() || '自然柔光 5200K'}；${draft.camera_lens.trim() || '50mm f/2.8 静物微距'}`,
        `- 材质关键词：${materials}`,
        `- 构图与排版红线：${draft.visual_guidelines.trim() || '主体占比 55%-65%，预留干净留白区，禁止把价格与促销文字烤死在 AI 底图上'}`,
        `- 负向禁词（Negative）：${draft.negative_prompts.trim() || 'text, watermark, cheap plastic sheen, cluttered props'}`,
        ...(draft.moodboard_urls.length > 0
          ? [`- 已绑定情绪板参考：${draft.moodboard_urls.length} 张（仅吸收光影与构图节奏，禁止复刻参考图商标或文字）`]
          : []),
      ].join('\n');

      const created = await createSkill({
        name: `${brandName} · 视觉风格技能`,
        category: 'visual',
        version: '1.0.0',
        description: `由品牌基因「${brandName}」一键蒸馏的团队可复用 AI 视觉技能（含 5 色 HEX、字体、布光与负向红线）。`,
        instructions,
        trigger_keywords: [
          brandName,
          ...tone
            .split(/[,，、/]/)
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, 3),
          '视觉规范',
        ],
      });
      if (created) {
        setDistilledOk(true);
        setNotice({
          type: 'info',
          text: `已将「${brandName}」蒸馏保存至「设置 → 技能与插件」，团队可在副驾驶 /brand-vi-distill 与新批次中一键复用。`,
        });
      }
    } finally {
      setDistillingSkill(false);
    }
  };

  const handleCreateBlankBrand = async () => {
    const created = await createBrand({
      name: `新品牌基因 ${brands.length + 1}`,
      tagline: 'Crafted with Quiet Precision',
      target_audience: '北美与欧洲中高端消费人群',
      voice_tone: ['克制', '精准', '现代质感'],
      color_palette: {
        primary: '#16181F',
        accent: '#E5A93C',
        bg: '#F2EFE9',
        secondary: '#2B303C',
        text: '#F5F6F8',
      },
      display_font: 'Plus Jakarta Sans',
      body_font: 'Inter',
      lighting_style: 'soft diffused studio lighting, 5200K, gentle rim highlight',
      camera_lens: '85mm f/2.8 macro, clean architectural perspective',
      material_keywords: ['阳极氧化铝', '温润哑光漆', '天然胡桃木'],
      visual_guidelines:
        '主体占比 55%-65%，预留干净留白区承载无损排版文字，杜绝杂乱道具与高饱和塑料光。',
      negative_prompts: 'text, watermark, cluttered props, cheap plastic sheen',
      moodboard_urls: [],
    });
    if (created) {
      setSelectedBrandId(created.id);
    }
  };

  const handleGenerateAiBrand = async () => {
    if (!aiBrief.trim()) {
      setNotice({ type: 'error', text: '请先输入品牌定位或目标产品简述' });
      return;
    }
    setGeneratingAi(true);
    try {
      const created = await generateAiBrand(aiBrief.trim(), aiCategory.trim());
      if (created) {
        setSelectedBrandId(created.id);
        setAiBrief('');
        setShowAiPanel(false);
      }
    } finally {
      setGeneratingAi(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!activeBrand) return;
    const ok = await deleteBrand(activeBrand.id);
    if (ok) {
      setConfirmDelete(false);
      const next = brands.find((b) => b.id !== activeBrand.id);
      setSelectedBrandId(next?.id || '');
    }
  };

  const handleUploadImage = async (
    slot: 'logo_light' | 'logo_dark' | 'moodboard',
    e: ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
      setNotice({
        type: 'error',
        text: '请上传 PNG / JPG / WEBP 格式的高清位图文件',
      });
      return;
    }
    setUploadingSlot(slot);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const savedUrl = await uploadMediaFile(dataUrl, `brand_${slot}`);
      if (!savedUrl) return;
      if (slot === 'logo_light') {
        patchDraft({ logo_url: savedUrl });
      } else if (slot === 'logo_dark') {
        patchDraft({ logo_dark_url: savedUrl });
      } else {
        setDraft((prev) =>
          prev
            ? { ...prev, moodboard_urls: [...prev.moodboard_urls, savedUrl] }
            : prev
        );
        setIsDirty(true);
      }
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleCopyHex = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedHex(hex);
      setTimeout(() => setCopiedHex(null), 1400);
    } catch {
      setNotice({ type: 'info', text: `色值：${hex}` });
    }
  };

  const initials = draft ? getBrandInitials(draft.name) : 'JZ';
  const swatchItems = draft
    ? [
        { key: 'primary' as const, label: '主色 Primary', value: draft.primary },
        { key: 'accent' as const, label: '强调色 Accent', value: draft.accent },
        { key: 'bg' as const, label: '画布底色 BG', value: draft.bg },
        { key: 'secondary' as const, label: '辅助色 Secondary', value: draft.secondary },
        { key: 'text' as const, label: '文字色 Text', value: draft.text },
      ]
    : [];

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--ef-bg)]">
      {/* Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold text-[var(--ef-ink)]">品牌基因库</h1>
          <InfoTip
            align="left"
            content="管理 Logo 标识、五色体系、字体层级、摄影布光基因与情绪板，保存后自动注入全站生图提示词与精修排版台。"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAiPanel((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              showAiPanel
                ? 'border-[#E5A93C] bg-[#E5A93C]/15 text-[#E5A93C]'
                : 'border-white/[0.1] bg-[#181B24] text-[#F3F4F6] hover:border-[#E5A93C]/60'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-[#E5A93C]" />
            AI 一键生成品牌基因
          </button>
          <button
            type="button"
            onClick={() => void handleCreateBlankBrand()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 hover:bg-[#EEB854]"
          >
            <Plus className="h-3.5 w-3.5" />
            新建空白品牌
          </button>
        </div>
      </div>

      {/* Inline AI Brand Generator Drawer */}
      {showAiPanel && (
        <div className="border-b border-[#E5A93C]/30 bg-[#12141C] px-6 py-4">
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-3 md:grid-cols-12">
            <div className="md:col-span-6">
              <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                描述你的品牌气质、核心人群或产品理念
              </label>
              <input
                type="text"
                value={aiBrief}
                onChange={(e) => setAiBrief(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !generatingAi) void handleGenerateAiBrand();
                }}
                placeholder="例如：面向中东高端用户的黑金香氛扩香仪品牌，强调沙丘暖光与雕塑建筑感"
                className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>
            <div className="md:col-span-3">
              <label className="mb-1 block text-[11px] text-[#9CA3AF]">主营品类</label>
              <input
                type="text"
                value={aiCategory}
                onChange={(e) => setAiCategory(e.target.value)}
                className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
              />
            </div>
            <div className="flex items-end gap-2 md:col-span-3">
              <button
                type="button"
                disabled={generatingAi}
                onClick={() => void handleGenerateAiBrand()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-50"
              >
                {generatingAi ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {generatingAi ? '生成品牌全案...' : '生成完整品牌基因'}
              </button>
              <button
                type="button"
                onClick={() => setShowAiPanel(false)}
                className="rounded-lg border border-white/[0.1] p-2 text-[#9CA3AF] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left Brand Selector Sidebar */}
        <aside className="hidden w-[272px] shrink-0 flex-col border-r border-white/[0.08] bg-[#0D0F14] lg:flex">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3 text-[11px] text-[#7C8496]">
            <span>已建档品牌基因</span>
            <span className="font-mono-tabular text-[#D1D5DB]">{brands.length} 套</span>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
            {brands.map((brand) => {
              const selected = activeBrand?.id === brand.id;
              const skuCount = skuCountByBrand[brand.id] || 0;
              return (
                <button
                  key={brand.id}
                  type="button"
                  onClick={() => setSelectedBrandId(brand.id)}
                  className={`w-full rounded-xl border p-3 text-left transition-colors ${
                    selected
                      ? 'border-[#E5A93C] bg-[#E5A93C]/10'
                      : 'border-white/[0.07] bg-[#11131A] hover:border-white/20'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/15 text-xs font-bold tracking-wider"
                      style={{
                        backgroundColor: brand.color_palette.primary,
                        color: brand.color_palette.accent,
                      }}
                    >
                      {brand.logo_url ? (
                        <img
                          src={brand.logo_url}
                          alt={brand.name}
                          className="h-full w-full object-contain p-1"
                        />
                      ) : (
                        getBrandInitials(brand.name)
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-[#F3F4F6]">
                        {brand.name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[#7C8496]">
                        {brand.tagline || '品牌视觉基因预设'}
                      </div>
                    </div>
                  </div>

                  {/* 5-color signature strip */}
                  <div className="mt-2.5 flex h-1.5 w-full overflow-hidden rounded-full border border-white/10">
                    {[
                      brand.color_palette.primary,
                      brand.color_palette.accent,
                      brand.color_palette.bg,
                      brand.color_palette.secondary || '#2E323D',
                      brand.color_palette.text || '#F4F5F7',
                    ].map((c, idx) => (
                      <span
                        key={`${brand.id}_c_${idx}`}
                        className="flex-1"
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>

                  <div className="mt-2 flex items-center justify-between text-[10px] text-[#7C8496]">
                    <span>{brand.display_font || 'Plus Jakarta Sans'}</span>
                    <span className="font-mono-tabular">
                      {skuCount} SKU · {brand.moodboard_urls.length} 情绪图
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Interactive Lovart Brand Identity Canvas */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* Mobile Brand Picker */}
          <div className="mb-4 lg:hidden">
            <select
              value={activeBrand?.id || ''}
              onChange={(e) => setSelectedBrandId(e.target.value)}
              className="w-full rounded-lg border border-white/[0.1] bg-[#13151C] px-3 py-2 text-xs text-[#F3F4F6]"
            >
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          {!activeBrand || !draft ? (
            <div className="flex h-72 flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.1] bg-[#11131A] text-center">
              <Palette className="h-7 w-7 text-[#E5A93C]" />
              <p className="mt-3 text-sm font-medium text-[#F3F4F6]">暂无品牌基因</p>
              <button
                type="button"
                onClick={() => void handleCreateBlankBrand()}
                className="mt-3 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#090A0D]"
              >
                创建首个品牌基因
              </button>
            </div>
          ) : (
            <div className="mx-auto max-w-5xl space-y-6 pb-10">
              {/* Sticky Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#11131A] px-5 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#F3F4F6]">
                    <span className="truncate">{draft.name || '未命名品牌'}</span>
                    {isDirty && (
                      <span className="text-[11px] font-normal text-[#E5A93C]">
                        · 有未保存修改
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-xs text-[#7C8496]">
                    关联 {skuCountByBrand[activeBrand.id] || 0} 个 SKU 批次 · 修改后立即应用于新策划分镜与精修排版台
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {brands.length > 1 &&
                    (confirmDelete ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDeleteCurrent()}
                          className="rounded-lg bg-[#EF4444] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#DC2626]"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(false)}
                          className="rounded-lg border border-white/[0.1] px-2.5 py-1.5 text-xs text-[#9CA3AF] hover:text-white"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs text-[#9CA3AF] hover:border-[#EF4444]/50 hover:text-[#FCA5A5]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除品牌
                      </button>
                    ))}

                  <button
                    type="button"
                    disabled={distillingSkill}
                    onClick={() => void handleDistillBrandSkill()}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-45 ${
                      distilledOk
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-500'
                        : 'border-[#E5A93C]/45 bg-[#181B24] text-[#E5A93C] hover:bg-[#E5A93C]/15'
                    }`}
                  >
                    {distillingSkill ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : distilledOk ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <WandSparkles className="h-3.5 w-3.5" />
                    )}
                    {distillingSkill
                      ? '蒸馏技能中…'
                      : distilledOk
                      ? '已蒸馏至团队技能库'
                      : '蒸馏为团队 AI 技能'}
                  </button>

                  <button
                    type="button"
                    disabled={saving || !isDirty}
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                  >
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    保存品牌基因
                  </button>
                </div>
              </div>

              {/* 01 · Brand Identity & Logo System */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5">
                <div className="mb-4 flex items-center gap-2 border-b border-white/[0.06] pb-3">
                  <h2 className="text-xs font-semibold tracking-wide text-[#F3F4F6]">
                    01 · 标识与定位
                  </h2>
                  <InfoTip
                    align="left"
                    content="上传透明 PNG Logo 后，可在精修排版台一键置入并自由缩放旋转。"
                  />
                </div>

                <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                  {/* Light & Dark Logo Slots */}
                  <div className="grid grid-cols-2 gap-3 lg:col-span-5">
                    {/* Dark BG Logo */}
                    <div className="flex flex-col rounded-xl border border-white/[0.08] bg-[#090A0D] p-3">
                      <div className="flex items-center justify-between text-[11px] text-[#7C8496]">
                        <span>深底主 Logo</span>
                        {draft.logo_url && (
                          <button
                            type="button"
                            onClick={() => patchDraft({ logo_url: '' })}
                            className="text-[#9CA3AF] hover:text-[#FCA5A5]"
                            title="移除 Logo"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div
                        className="mt-2 flex h-24 items-center justify-center overflow-hidden rounded-lg border border-white/[0.06]"
                        style={{ backgroundColor: draft.primary }}
                      >
                        {draft.logo_url ? (
                          <img
                            src={draft.logo_url}
                            alt="深底 Logo"
                            className="max-h-16 max-w-[80%] object-contain"
                          />
                        ) : (
                          <div
                            className="text-center"
                            style={{
                              color: draft.accent,
                              fontFamily: draft.display_font,
                            }}
                          >
                            <div className="text-xl font-bold tracking-[0.2em]">
                              {initials}
                            </div>
                            <div className="mt-0.5 text-[9px] uppercase tracking-widest opacity-70">
                              MONOGRAM
                            </div>
                          </div>
                        )}
                      </div>
                      <input
                        ref={logoLightInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={(e) => void handleUploadImage('logo_light', e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={uploadingSlot === 'logo_light'}
                        onClick={() => logoLightInputRef.current?.click()}
                        className="mt-2 inline-flex items-center justify-center gap-1 rounded-md border border-white/[0.1] bg-[#161923] px-2 py-1.5 text-[10px] text-[#D1D5DB] hover:border-[#E5A93C]/60 hover:text-white sm:text-[11px]"
                      >
                        {uploadingSlot === 'logo_light' ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                        ) : (
                          <Upload className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">上传透明 PNG</span>
                      </button>
                    </div>

                    {/* Light BG Logo */}
                    <div className="flex flex-col rounded-xl border border-white/[0.08] bg-[#090A0D] p-3">
                      <div className="flex items-center justify-between text-[11px] text-[#7C8496]">
                        <span>浅底反色 Logo</span>
                        {draft.logo_dark_url && (
                          <button
                            type="button"
                            onClick={() => patchDraft({ logo_dark_url: '' })}
                            className="text-[#9CA3AF] hover:text-[#FCA5A5]"
                            title="移除反色 Logo"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div
                        className="mt-2 flex h-24 items-center justify-center overflow-hidden rounded-lg border border-black/10"
                        style={{ backgroundColor: draft.bg }}
                      >
                        {draft.logo_dark_url || draft.logo_url ? (
                          <img
                            src={draft.logo_dark_url || draft.logo_url}
                            alt="浅底 Logo"
                            className="max-h-16 max-w-[80%] object-contain"
                          />
                        ) : (
                          <div
                            className="text-center"
                            style={{
                              color: draft.primary,
                              fontFamily: draft.display_font,
                            }}
                          >
                            <div className="text-xl font-bold tracking-[0.2em]">
                              {initials}
                            </div>
                            <div className="mt-0.5 text-[9px] uppercase tracking-widest opacity-60">
                              LIGHT BG
                            </div>
                          </div>
                        )}
                      </div>
                      <input
                        ref={logoDarkInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={(e) => void handleUploadImage('logo_dark', e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={uploadingSlot === 'logo_dark'}
                        onClick={() => logoDarkInputRef.current?.click()}
                        className="mt-2 inline-flex items-center justify-center gap-1 rounded-md border border-white/[0.1] bg-[#161923] py-1.5 text-[11px] text-[#D1D5DB] hover:border-[#E5A93C]/60 hover:text-white"
                      >
                        {uploadingSlot === 'logo_dark' ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Upload className="h-3 w-3" />
                        )}
                        上传浅底版本
                      </button>
                    </div>
                  </div>

                  {/* Core Metadata Fields */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-7">
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                        品牌名称
                      </label>
                      <input
                        type="text"
                        value={draft.name}
                        onChange={(e) => patchDraft({ name: e.target.value })}
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                        品牌标语（Tagline）
                      </label>
                      <input
                        type="text"
                        value={draft.tagline}
                        onChange={(e) => patchDraft({ tagline: e.target.value })}
                        placeholder="Precision Rituals for Modern Living"
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                        目标受众画像
                      </label>
                      <input
                        type="text"
                        value={draft.target_audience}
                        onChange={(e) => patchDraft({ target_audience: e.target.value })}
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                        品牌语气词（逗号分隔）
                      </label>
                      <input
                        type="text"
                        value={draft.voice_tone_text}
                        onChange={(e) => patchDraft({ voice_tone_text: e.target.value })}
                        placeholder="克制, 专业, 工业雕塑感"
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* 02 · Five-Color Palette Matrix */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5">
                <div className="mb-4 flex items-center gap-2 border-b border-white/[0.06] pb-3">
                  <h2 className="text-xs font-semibold tracking-wide text-[#F3F4F6]">
                    02 · 五色视觉体系
                  </h2>
                  <InfoTip
                    align="left"
                    content="点击色块调色或点击复制 HEX，自动同步至 VLM 策划与排版配色。"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  {swatchItems.map((sw) => (
                    <div
                      key={sw.key}
                      className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]"
                    >
                      <label className="relative block h-20 cursor-pointer">
                        <div
                          className="h-full w-full"
                          style={{ backgroundColor: sw.value }}
                        />
                        <input
                          type="color"
                          value={sw.value}
                          onChange={(e) => patchDraft({ [sw.key]: e.target.value })}
                          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                        />
                      </label>
                      <div className="p-2.5">
                        <div className="text-[11px] font-medium text-[#D1D5DB]">
                          {sw.label}
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-1">
                          <input
                            type="text"
                            value={sw.value}
                            onChange={(e) => patchDraft({ [sw.key]: e.target.value })}
                            className="w-20 bg-transparent font-mono-tabular text-[11px] uppercase text-[#9CA3AF] focus:text-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleCopyHex(sw.value)}
                            className="rounded p-1 text-[#7C8496] hover:text-white"
                            title="复制色值"
                          >
                            {copiedHex === sw.value ? (
                              <Check className="h-3 w-3 text-[#22C55E]" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* 03 · Typography System + Live Specimen */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5">
                <div className="mb-4 flex items-center justify-between border-b border-white/[0.06] pb-3">
                  <div className="flex items-center gap-2">
                    <Type className="h-3.5 w-3.5 text-[#E5A93C]" />
                    <h2 className="text-xs font-semibold tracking-wide text-[#F3F4F6]">
                      03 · 字体层级与版式规范（Typography Pairing）
                    </h2>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                  <div className="space-y-3 lg:col-span-4">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                        展示标题字体（Display Font）
                      </label>
                      <select
                        value={draft.display_font}
                        onChange={(e) => patchDraft({ display_font: e.target.value })}
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      >
                        {DISPLAY_FONTS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                        正文与参数字体（Body Font）
                      </label>
                      <select
                        value={draft.body_font}
                        onChange={(e) => patchDraft({ body_font: e.target.value })}
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      >
                        {BODY_FONTS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="rounded-xl border border-white/[0.07] bg-[#090A0D] p-3 text-[11px] leading-relaxed text-[#7C8496]">
                      <div>主标题字号建议：36–46px · 字重 700</div>
                      <div className="mt-1">副卖点字号建议：14–18px · 字重 400/500</div>
                      <div className="mt-1">数值参数统一采用等宽数字（Tabular Nums）</div>
                    </div>
                  </div>

                  {/* Live Typography Specimen */}
                  <div
                    className="flex flex-col justify-between rounded-xl border border-white/[0.08] p-6 lg:col-span-8"
                    style={{ backgroundColor: draft.primary, color: draft.text }}
                  >
                    <div className="flex items-center justify-between text-[11px] uppercase tracking-[0.18em] opacity-75">
                      <span style={{ color: draft.accent }}>{draft.display_font}</span>
                      <span className="font-mono-tabular">Aa Bb Cc · 0123456789</span>
                    </div>

                    <div className="my-4">
                      <div
                        className="text-2xl font-bold leading-tight tracking-tight sm:text-3xl"
                        style={{ fontFamily: draft.display_font }}
                      >
                        {draft.tagline || 'Designed for Timeless Daily Rituals'}
                      </div>
                      <p
                        className="mt-2.5 max-w-xl text-xs leading-relaxed opacity-80"
                        style={{ fontFamily: draft.body_font }}
                      >
                        {draft.visual_guidelines ||
                          '采用克制而精准的工业视觉语言，保证不同电商渠道与多语种落地页在主图、详情页与包装物料上的高度统一。'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 border-t border-white/15 pt-3 text-[11px] opacity-80">
                      <span>语气：{draft.voice_tone_text || '极简 · 克制'}</span>
                      <span aria-hidden="true">·</span>
                      <span>材质：{draft.material_keywords_text || 'CNC 铝合金 · 哑光'}</span>
                    </div>
                  </div>
                </div>
              </section>

              {/* 04 · Photography DNA & Moodboard */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5">
                <div className="mb-4 flex items-center justify-between border-b border-white/[0.06] pb-3">
                  <h2 className="text-xs font-semibold tracking-wide text-[#F3F4F6]">
                    04 · 摄影布光基因、材质规范与情绪板（Photography DNA & Moodboard）
                  </h2>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                      布光方案（Lighting Style）
                    </label>
                    <input
                      type="text"
                      value={draft.lighting_style}
                      onChange={(e) => patchDraft({ lighting_style: e.target.value })}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {[
                        ['自然柔光', 'soft north window daylight, 5200K, airy gentle shadows'],
                        ['暗调金属', 'dramatic rim light, brushed metal specular highlight, dark studio'],
                        ['暖调居家', 'warm golden hour sunlight, cozy lifestyle ambience, 3800K'],
                      ].map(([label, val]) => (
                        <button
                          key={label}
                          type="button"
                          onClick={() => patchDraft({ lighting_style: val })}
                          className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-[#9CA3AF] transition-colors hover:border-[#E5A93C]/50 hover:text-[#F3F4F6]"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                      镜头焦段（Camera Lens）
                    </label>
                    <input
                      type="text"
                      value={draft.camera_lens}
                      onChange={(e) => patchDraft({ camera_lens: e.target.value })}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {[
                        ['35mm 场景感', '35mm f/2.0 lifestyle wide perspective, natural depth'],
                        ['50mm 静物标准', '50mm f/2.8 clean commercial studio perspective'],
                        ['85mm 微距细节', '85mm f/2.8 macro detail shot, crisp texture bokeh'],
                      ].map(([label, val]) => (
                        <button
                          key={label}
                          type="button"
                          onClick={() => patchDraft({ camera_lens: val })}
                          className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-[#9CA3AF] transition-colors hover:border-[#E5A93C]/50 hover:text-[#F3F4F6]"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                      核心材质关键词（逗号分隔）
                    </label>
                    <input
                      type="text"
                      value={draft.material_keywords_text}
                      onChange={(e) =>
                        patchDraft({ material_keywords_text: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                      品牌禁用词（Negative Prompts）
                    </label>
                    <input
                      type="text"
                      value={draft.negative_prompts}
                      onChange={(e) => patchDraft({ negative_prompts: e.target.value })}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-[11px] text-[#9CA3AF]">
                      视觉构图与留白规范（Visual Guidelines）
                    </label>
                    <textarea
                      rows={2}
                      value={draft.visual_guidelines}
                      onChange={(e) => patchDraft({ visual_guidelines: e.target.value })}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs leading-relaxed text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Moodboard Grid */}
                <div className="mt-5 border-t border-white/[0.06] pt-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-xs font-medium text-[#D1D5DB]">
                      Flux Redux 情绪板参考图 ({draft.moodboard_urls.length})
                    </span>
                    <input
                      ref={moodboardInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={(e) => void handleUploadImage('moodboard', e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploadingSlot === 'moodboard'}
                      onClick={() => moodboardInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs text-[#D1D5DB] hover:border-[#E5A93C]/60 hover:text-white"
                    >
                      {uploadingSlot === 'moodboard' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ImagePlus className="h-3.5 w-3.5 text-[#E5A93C]" />
                      )}
                      上传情绪参考图
                    </button>
                  </div>

                  {draft.moodboard_urls.length === 0 ? (
                    <div className="flex h-28 items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#090A0D] text-xs text-[#6B7280]">
                      尚未上传情绪板图片，上传后将作为跨 SKU 统一质感参考
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      {draft.moodboard_urls.map((url, idx) => (
                        <div
                          key={`${url}_${idx}`}
                          className="group relative aspect-[4/3] overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]"
                        >
                          <SafeImage src={url} alt={`情绪板 ${idx + 1}`} />
                          <button
                            type="button"
                            onClick={() => {
                              patchDraft({
                                moodboard_urls: draft.moodboard_urls.filter(
                                  (_, i) => i !== idx
                                ),
                              });
                            }}
                            className="absolute right-1.5 top-1.5 rounded bg-black/75 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[#EF4444]"
                            title="移除此情绪图"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* 05 · Lovart Live Brand Touchpoints Preview */}
              <section className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5">
                <div className="mb-4 flex items-center justify-between border-b border-white/[0.06] pb-3">
                  <h2 className="text-xs font-semibold tracking-wide text-[#F3F4F6]">
                    05 · 品牌应用延展实时预览（Lovart Live Brand Touchpoints）
                  </h2>
                  <span className="text-[11px] text-[#7C8496]">
                    随上方色板、Logo 与字体实时联动
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* Mockup 1: E-Commerce Hero Spec */}
                  <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]">
                    <div
                      className="relative h-48 overflow-hidden p-5"
                      style={{ backgroundColor: draft.primary }}
                    >
                      {draft.moodboard_urls[0] && (
                        <img
                          src={draft.moodboard_urls[0]}
                          alt="电商主图视觉参考"
                          className="absolute inset-0 h-full w-full object-cover opacity-55"
                        />
                      )}
                      <div
                        className="absolute inset-0"
                        style={{
                          background: `linear-gradient(90deg, ${draft.primary}E8 0%, ${draft.primary}99 48%, transparent 100%)`,
                        }}
                      />
                      <div className="relative flex h-full flex-col justify-between">
                        <div className="flex items-center gap-2">
                          {draft.logo_url ? (
                            <img
                              src={draft.logo_url}
                              alt="Logo"
                              className="h-6 max-w-[90px] object-contain"
                            />
                          ) : (
                            <span
                              className="text-xs font-bold tracking-[0.2em]"
                              style={{
                                color: draft.accent,
                                fontFamily: draft.display_font,
                              }}
                            >
                              {initials}
                            </span>
                          )}
                        </div>
                        <div className="max-w-[65%]">
                          <div
                            className="text-lg font-bold leading-snug"
                            style={{
                              color: draft.text,
                              fontFamily: draft.display_font,
                            }}
                          >
                            {draft.name.split('·')[0].trim()}
                          </div>
                          <div
                            className="mt-1 text-[11px] opacity-85"
                            style={{
                              color: draft.accent,
                              fontFamily: draft.body_font,
                            }}
                          >
                            {draft.tagline || 'Flagship Edition'}
                          </div>
                        </div>
                      </div>
                    </div>
                    <div className="px-3.5 py-2 text-[11px] text-[#7C8496]">
                      电商高点击主图与留白角标规范
                    </div>
                  </div>

                  {/* Mockup 2: Luxury Packaging Box */}
                  <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]">
                    <div
                      className="flex h-48 items-center justify-center p-5"
                      style={{ backgroundColor: draft.bg }}
                    >
                      <div
                        className="flex h-32 w-56 flex-col items-center justify-center rounded-lg border shadow-xl"
                        style={{
                          backgroundColor: draft.primary,
                          borderColor: `${draft.accent}55`,
                        }}
                      >
                        {draft.logo_url ? (
                          <img
                            src={draft.logo_url}
                            alt="包装 Logo"
                            className="max-h-10 max-w-[120px] object-contain"
                          />
                        ) : (
                          <span
                            className="text-lg font-bold tracking-[0.26em]"
                            style={{
                              color: draft.accent,
                              fontFamily: draft.display_font,
                            }}
                          >
                            {initials}
                          </span>
                        )}
                        <div
                          className="mt-2 h-px w-12"
                          style={{ backgroundColor: draft.accent }}
                        />
                        <div
                          className="mt-2 text-[9px] uppercase tracking-[0.22em]"
                          style={{
                            color: draft.text,
                            fontFamily: draft.body_font,
                          }}
                        >
                          {draft.name.split('·')[0].trim()}
                        </div>
                      </div>
                    </div>
                    <div className="px-3.5 py-2 text-[11px] text-[#7C8496]">
                      硬质礼盒包装与金属烫印延展
                    </div>
                  </div>

                  {/* Mockup 3: Storefront / Social Banner */}
                  <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]">
                    <div
                      className="flex h-44 flex-col justify-between p-5"
                      style={{
                        backgroundColor: draft.secondary,
                        color: draft.text,
                      }}
                    >
                      <div className="flex items-center justify-between text-[10px] uppercase tracking-widest">
                        <span style={{ color: draft.accent }}>OFFICIAL COLLECTION</span>
                        <span className="font-mono-tabular opacity-70">2026 SERIES</span>
                      </div>
                      <div>
                        <div
                          className="text-xl font-bold leading-tight"
                          style={{ fontFamily: draft.display_font }}
                        >
                          {draft.tagline || 'Precision Craftsmanship'}
                        </div>
                        <div className="mt-3 flex items-center gap-3">
                          <span
                            className="rounded px-3 py-1 text-[10px] font-semibold"
                            style={{
                              backgroundColor: draft.accent,
                              color: draft.primary,
                            }}
                          >
                            EXPLORE LINEUP
                          </span>
                          <span className="text-[10px] opacity-75">
                            {draft.target_audience || 'Global Flagship Store'}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="px-3.5 py-2 text-[11px] text-[#7C8496]">
                      独立站首屏与社媒推广横幅
                    </div>
                  </div>

                  {/* Mockup 4: Unboxing Warranty Card */}
                  <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]">
                    <div
                      className="flex h-44 items-center justify-center p-5"
                      style={{ backgroundColor: draft.primary }}
                    >
                      <div
                        className="flex h-32 w-full max-w-[290px] flex-col justify-between rounded-lg p-4 shadow-lg"
                        style={{
                          backgroundColor: draft.bg,
                          color: draft.primary,
                        }}
                      >
                        <div className="flex items-center justify-between">
                          {draft.logo_dark_url || draft.logo_url ? (
                            <img
                              src={draft.logo_dark_url || draft.logo_url}
                              alt="感谢卡 Logo"
                              className="h-5 max-w-[80px] object-contain"
                            />
                          ) : (
                            <span
                              className="text-xs font-bold tracking-[0.2em]"
                              style={{ fontFamily: draft.display_font }}
                            >
                              {initials}
                            </span>
                          )}
                          <span className="font-mono-tabular text-[9px] opacity-60">
                            WARRANTY CARD
                          </span>
                        </div>
                        <div>
                          <div
                            className="text-xs font-semibold"
                            style={{ fontFamily: draft.display_font }}
                          >
                            Thank you for choosing {draft.name.split('·')[0].trim()}
                          </div>
                          <div
                            className="mt-1 text-[10px] opacity-75"
                            style={{ fontFamily: draft.body_font }}
                          >
                            {draft.lighting_style.slice(0, 48)}
                          </div>
                        </div>
                      </div>
                    </div>
                    <div className="px-3.5 py-2 text-[11px] text-[#7C8496]">
                      开箱感谢卡与品牌质保卡视觉
                    </div>
                  </div>
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
