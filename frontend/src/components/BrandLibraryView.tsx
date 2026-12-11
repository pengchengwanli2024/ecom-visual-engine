import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  ImagePlus,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { BrandPreset } from '../types/workbench';
import { SafeImage } from './SafeImage';

const DISPLAY_FONTS = [
  'Plus Jakarta Sans',
  'Outfit',
  'Playfair Display',
  'Cormorant Garamond',
  'Manrope',
];

const BODY_FONTS = [
  'DM Sans',
  'Plus Jakarta Sans',
  'IBM Plex Sans',
  'Noto Sans SC',
  'Manrope',
];

const REF_AXIS_SLOTS = [
  { tag: '光影', en: 'Lighting' },
  { tag: '构图', en: 'Composition' },
  { tag: '主体锁', en: 'Product Lock' },
  { tag: '材质', en: 'Material' },
] as const;

function parseHexRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return null;
}

function relativeLuminance(rgb: [number, number, number]): number {
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const [r, g, b] = rgb;
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function computeContrastRatio(hexA: string, hexB: string): number | null {
  const rgbA = parseHexRgb(hexA);
  const rgbB = parseHexRgb(hexB);
  if (!rgbA || !rgbB) return null;
  const lumA = relativeLuminance(rgbA);
  const lumB = relativeLuminance(rgbB);
  return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05);
}

function evaluateSwatchWcag(
  key: 'primary' | 'accent' | 'bg' | 'secondary' | 'text',
  value: string,
  palette: { primary: string; accent: string; bg: string; secondary: string; text: string }
): { ratio: number; grade: 'AAA' | 'AA' | 'AA+' | 'LOW' } | null {
  const partnerHex =
    key === 'primary'
      ? palette.bg || '#FFFFFF'
      : key === 'bg'
      ? palette.primary || '#111315'
      : key === 'text'
      ? palette.primary || '#111315'
      : key === 'accent'
      ? (computeContrastRatio(value, '#FFFFFF') ?? 0) >=
        (computeContrastRatio(value, '#111315') ?? 0)
        ? '#FFFFFF'
        : '#111315'
      : (computeContrastRatio(value, palette.bg || '#FFFFFF') ?? 0) >=
        (computeContrastRatio(value, palette.text || '#FFFFFF') ?? 0)
      ? palette.bg || '#FFFFFF'
      : palette.text || '#FFFFFF';

  const ratio = computeContrastRatio(value, partnerHex);
  if (ratio === null) return null;
  if (ratio >= 7) return { ratio, grade: 'AAA' };
  if (ratio >= 4.5) return { ratio, grade: 'AA' };
  if (ratio >= 3) return { ratio, grade: 'AA+' };
  return { ratio, grade: 'LOW' };
}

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
  if (!cleaned) return 'EF';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

function normalizeBodyFont(font?: string): string {
  if (!font || font.trim().toLowerCase() === 'inter') return 'DM Sans';
  return BODY_FONTS.includes(font) ? font : 'DM Sans';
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
    primary: brand.color_palette.primary || '#111315',
    accent: brand.color_palette.accent || '#2563EB',
    bg: brand.color_palette.bg || '#F6F7F9',
    secondary: brand.color_palette.secondary || '#525866',
    text: brand.color_palette.text || '#FFFFFF',
    display_font: brand.display_font || 'Plus Jakarta Sans',
    body_font: normalizeBodyFont(brand.body_font),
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
  const [specOpen, setSpecOpen] = useState(false);

  // AI Brand Generator bar
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [aiBrief, setAiBrief] = useState('');
  const [aiCategory, setAiCategory] = useState('精品生活电器');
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
      const tone = draft.voice_tone_text.trim() || '克制精准';
      const materials = draft.material_keywords_text.trim() || '真实材质';
      const instructions = [
        `# ${brandName} 品牌视觉规范技能`,
        `- 口号：${draft.tagline.trim() || '—'}`,
        `- 受众：${draft.target_audience.trim() || '跨境消费客群'}`,
        `- 语调：${tone}`,
        `- 色板：${draft.primary} / ${draft.accent} / ${draft.bg} / ${draft.secondary} / ${draft.text}`,
        `- 字体：${draft.display_font} / ${draft.body_font}`,
        `- 布光与镜头：${draft.lighting_style.trim() || '5200K 柔光'}；${draft.camera_lens.trim() || '50mm f/2.8'}`,
        `- 材质：${materials}`,
        `- 构图规范：${draft.visual_guidelines.trim() || '主体 60%，留白清晰'}`,
        `- 禁用词：${draft.negative_prompts.trim() || 'text, watermark, cluttered props'}`,
        `- 防文字串染锁（@Image1）：Strictly lock product logo/text to @Image1 product surface only.`,
      ].join('\n');

      const created = await createSkill({
        name: `${brandName} · 视觉规范`,
        category: 'visual',
        version: '1.0.0',
        description: `${brandName} 品牌基因视觉规范技能`,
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
        setNotice({ type: 'info', text: `已蒸馏「${brandName}」至团队技能库` });
      }
    } finally {
      setDistillingSkill(false);
    }
  };

  const handleCreateBlankBrand = async () => {
    const created = await createBrand({
      name: `品牌基因 ${brands.length + 1}`,
      tagline: 'Precision Craft',
      target_audience: '北美与欧洲消费客群',
      voice_tone: ['克制', '精准', '极简'],
      color_palette: {
        primary: '#111315',
        accent: '#2563EB',
        bg: '#F6F7F9',
        secondary: '#525866',
        text: '#FFFFFF',
      },
      display_font: 'Plus Jakarta Sans',
      body_font: 'DM Sans',
      lighting_style: 'soft north window daylight, 5200K',
      camera_lens: '50mm f/2.8 studio',
      material_keywords: ['拉丝不锈钢', '哑光石材'],
      visual_guidelines: '主体占比 60%，预留干净留白区。',
      negative_prompts: 'text, watermark, cluttered props',
      moodboard_urls: [],
    });
    if (created) {
      setSelectedBrandId(created.id);
    }
  };

  const handleGenerateAiBrand = async () => {
    if (!aiBrief.trim()) {
      setNotice({ type: 'error', text: '请输入品牌定位简述' });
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
      setNotice({ type: 'error', text: '请上传 PNG / JPG / WEBP 图片' });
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
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(hex);
      }
      setCopiedHex(hex);
      setTimeout(() => setCopiedHex(null), 1400);
    } catch {
      setNotice({ type: 'info', text: hex });
    }
  };

  const initials = draft ? getBrandInitials(draft.name) : 'EF';
  const swatchItems = useMemo(
    () =>
      draft
        ? [
            { key: 'primary' as const, label: '主色', value: draft.primary },
            { key: 'bg' as const, label: '画布', value: draft.bg },
            { key: 'text' as const, label: '反白', value: draft.text },
            { key: 'secondary' as const, label: '中性', value: draft.secondary },
            { key: 'accent' as const, label: '强调', value: draft.accent },
          ].map((item) => ({
            ...item,
            wcag: evaluateSwatchWcag(item.key, item.value, draft),
          }))
        : [],
    [draft]
  );

  const inputClass =
    'w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none transition-colors';

  return (
    <div className="flex h-full overflow-hidden bg-[var(--ef-bg)]">
      {/* Slim Monochrome Left Brand Rail (05_brand_monochrome.png) */}
      <aside className="hidden w-[220px] shrink-0 flex-col border-r border-[var(--ef-border)] bg-[var(--ef-surface)] lg:flex">
        <div className="flex items-center justify-between px-4 py-3.5">
          <h1 className="font-display text-sm font-semibold text-[var(--ef-ink)]">
            品牌基因库
          </h1>
          <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
            {brands.length}
          </span>
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
          {brands.map((brand) => {
            const selected = activeBrand?.id === brand.id;
            return (
              <button
                key={brand.id}
                type="button"
                onClick={() => setSelectedBrandId(brand.id)}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                  selected
                    ? 'bg-[var(--ef-surface-subtle)] font-semibold text-[var(--ef-ink)]'
                    : 'font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-bg)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    selected ? 'bg-[var(--ef-ink)]' : 'bg-[var(--ef-ink-subtle)]'
                  }`}
                />
                <span className="min-w-0 flex-1 truncate">{brand.name}</span>
                {(skuCountByBrand[brand.id] || 0) > 0 && (
                  <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {skuCountByBrand[brand.id]}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="border-t border-[var(--ef-divider)] p-2.5">
          <button
            type="button"
            onClick={() => void handleCreateBlankBrand()}
            className="inline-flex w-full items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <Plus className="h-3.5 w-3.5" />
            新建
          </button>
        </div>
      </aside>

      {/* Right Gallery Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Clean Minimal Action Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-bg)] px-5 py-3 sm:px-7">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="font-display text-sm font-semibold text-[var(--ef-ink)] lg:hidden">
              品牌基因库
            </h1>
            {brands.length > 0 && (
              <select
                aria-label="选择品牌基因"
                value={activeBrand?.id || ''}
                onChange={(e) => setSelectedBrandId(e.target.value)}
                className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-xs font-medium text-[var(--ef-ink)] lg:hidden"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            {draft && (
              <div className="hidden items-center gap-2 lg:flex">
                <span className="font-display text-sm font-semibold text-[var(--ef-ink)]">
                  {draft.name || '未命名'}
                </span>
                {isDirty && (
                  <span
                    aria-label="有未保存修改"
                    className="h-1.5 w-1.5 rounded-full bg-[var(--ef-accent)]"
                  />
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAiPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              AI 生成
            </button>

            {activeBrand && draft && (
              <>
                <button
                  type="button"
                  disabled={distillingSkill}
                  onClick={() => void handleDistillBrandSkill()}
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)] disabled:opacity-45"
                >
                  {distillingSkill ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : distilledOk ? (
                    <Check className="h-3.5 w-3.5 text-[var(--ef-verified)]" />
                  ) : null}
                  {distilledOk ? '已蒸馏' : '蒸馏技能'}
                </button>

                {brands.length > 1 &&
                  (confirmDelete ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleDeleteCurrent()}
                        className="rounded-full bg-[var(--ef-blocked)] px-3 py-1.5 text-xs font-medium text-white"
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="rounded-full px-2.5 py-1.5 text-xs text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      aria-label="删除品牌"
                      title="删除品牌"
                      className="rounded-full p-1.5 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-blocked-bg)] hover:text-[var(--ef-blocked)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ))}

                <button
                  type="button"
                  disabled={saving || !isDirty}
                  onClick={() => void handleSave()}
                  className="ef-spring inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-1.5 text-xs font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-40"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  保存
                </button>
              </>
            )}
          </div>
        </div>

        {/* Inline Compact AI Brand Generator */}
        {showAiPanel && (
          <div className="border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-6 py-3">
            <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-2">
              <input
                type="text"
                value={aiBrief}
                onChange={(e) => setAiBrief(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !generatingAi) void handleGenerateAiBrand();
                }}
                placeholder="输入品牌定位或核心品类（如：极简德系不锈钢磨豆机）"
                className="min-w-[240px] flex-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-bg)] px-4 py-1.5 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
              <input
                type="text"
                value={aiCategory}
                onChange={(e) => setAiCategory(e.target.value)}
                placeholder="品类"
                className="w-36 rounded-full border border-[var(--ef-border)] bg-[var(--ef-bg)] px-3.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
              <button
                type="button"
                disabled={generatingAi}
                onClick={() => void handleGenerateAiBrand()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-1.5 text-xs font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
              >
                {generatingAi && <Loader2 className="h-3 w-3 animate-spin" />}
                生成
              </button>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setShowAiPanel(false)}
                className="rounded-full p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Spacious Monochrome Brand Gallery (05_brand_monochrome.png) */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-7">
          {!activeBrand || !draft ? (
            <div className="ef-card mx-auto flex h-64 max-w-md flex-col items-center justify-center text-center">
              <p className="text-sm font-medium text-[var(--ef-ink)]">暂无品牌基因</p>
              <button
                type="button"
                onClick={() => void handleCreateBlankBrand()}
                className="mt-4 rounded-full bg-[var(--ef-primary)] px-4 py-2 text-xs font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
              >
                新建品牌
              </button>
            </div>
          ) : (
            <div className="mx-auto max-w-6xl space-y-6 pb-10">
              {/* Row 1: 5 Architectural Swatch Cards + Typography Specimen Card */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 xl:col-span-8">
                  {swatchItems.map((sw) => (
                    <div
                      key={sw.key}
                      className="ef-card flex flex-col p-2.5 transition-colors hover:border-[var(--ef-border-strong)]"
                    >
                      <label className="relative block aspect-square w-full cursor-pointer overflow-hidden rounded-xl border border-[var(--ef-border)]">
                        <div
                          data-brand-swatch="true"
                          className="h-full w-full"
                          style={{ backgroundColor: sw.value }}
                        />
                        <input
                          type="color"
                          aria-label={`调整 ${sw.label} 颜色`}
                          value={parseHexRgb(sw.value) ? sw.value : '#111315'}
                          onChange={(e) => patchDraft({ [sw.key]: e.target.value })}
                          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                        />
                      </label>

                      <div className="mt-2.5 flex items-center justify-between gap-1 px-0.5">
                        <div className="flex min-w-0 items-center gap-1">
                          <input
                            type="text"
                            aria-label={`${sw.label} 色值`}
                            value={sw.value}
                            onChange={(e) => patchDraft({ [sw.key]: e.target.value })}
                            className="w-[62px] bg-transparent font-mono-tabular text-[11px] font-semibold uppercase text-[var(--ef-ink)] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleCopyHex(sw.value)}
                            title="复制色值"
                            className="text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                          >
                            {copiedHex === sw.value ? (
                              <Check className="h-2.5 w-2.5 text-[var(--ef-verified)]" />
                            ) : (
                              <Copy className="h-2.5 w-2.5" />
                            )}
                          </button>
                        </div>
                        {sw.wcag && (
                          <span
                            title={`WCAG 2.1 ${sw.wcag.ratio.toFixed(1)}:1`}
                            className="font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-muted)]"
                          >
                            {sw.wcag.grade}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Clean Bilingual Typography Specimen Card */}
                <div className="ef-card flex flex-col justify-between p-5 xl:col-span-4">
                  <div
                    className="text-xl font-semibold leading-snug tracking-tight text-[var(--ef-ink)] sm:text-2xl"
                    style={{ fontFamily: `"${draft.display_font}", var(--font-display)` }}
                  >
                    {draft.tagline || 'Precision'} · {draft.name.split('·')[0].trim()}
                  </div>
                  <div className="mt-6 flex items-center justify-between border-t border-[var(--ef-divider)] pt-3 text-xs text-[var(--ef-ink-muted)]">
                    <span className="truncate">
                      {draft.display_font} / {draft.body_font}
                    </span>
                    <span className="font-mono-tabular shrink-0 text-[11px]">
                      600 / 400
                    </span>
                  </div>
                </div>
              </div>

              {/* Row 2: 4-Axis Reference Rules Photo Gallery (05_brand_monochrome.png) */}
              <div>
                <input
                  ref={moodboardInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => void handleUploadImage('moodboard', e)}
                  className="hidden"
                />
                <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                  {Array.from({
                    length: Math.max(4, draft.moodboard_urls.length + 1),
                  }).map((_, idx) => {
                    const url = draft.moodboard_urls[idx];
                    const axis = REF_AXIS_SLOTS[idx % REF_AXIS_SLOTS.length];
                    if (url) {
                      return (
                        <div
                          key={`${url}_${idx}`}
                          className="group relative aspect-[3/4] overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)]"
                        >
                          <SafeImage src={url} alt={`参考图 ${idx + 1}`} />
                          <span className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-[var(--ef-glass-strong)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)] backdrop-blur-sm">
                            {axis.tag}
                          </span>
                          <button
                            type="button"
                            data-photo-scrim="true"
                            onClick={() => {
                              patchDraft({
                                moodboard_urls: draft.moodboard_urls.filter(
                                  (_, i) => i !== idx
                                ),
                              });
                            }}
                            title="移除"
                            className="absolute right-2.5 top-2.5 rounded-lg bg-black/65 p-1.5 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black/85"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    }
                    return (
                      <button
                        key={`ref-slot-${idx}`}
                        type="button"
                        disabled={uploadingSlot === 'moodboard'}
                        onClick={() => moodboardInputRef.current?.click()}
                        className="group relative flex aspect-[3/4] flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 text-center transition-colors hover:border-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        {uploadingSlot === 'moodboard' ? (
                          <Loader2 className="h-5 w-5 animate-spin text-[var(--ef-ink-muted)]" />
                        ) : (
                          <ImagePlus className="h-5 w-5 text-[var(--ef-ink-muted)] transition-colors group-hover:text-[var(--ef-ink)]" />
                        )}
                        <span className="text-xs font-medium text-[var(--ef-ink-secondary)] group-hover:text-[var(--ef-ink)]">
                          {idx < 4 ? `上传${axis.tag}参考` : '添加参考图'}
                        </span>
                        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {axis.en}
                        </span>
                        <span className="pointer-events-none absolute bottom-3 left-3 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                          {axis.tag}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Row 3: Compact Continuity & Identity Quick Strip */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="ef-card flex items-center gap-3 px-4 py-3">
                  <div
                    data-brand-swatch="true"
                    className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--ef-border)] text-xs font-semibold"
                    style={{
                      backgroundColor: draft.primary,
                      color: draft.text,
                    }}
                  >
                    {draft.logo_url ? (
                      <img
                        src={draft.logo_url}
                        alt="Logo"
                        className="h-full w-full object-contain p-1"
                      />
                    ) : (
                      initials
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                      品牌标识
                    </div>
                    <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                      {draft.logo_url ? '已上传 PNG' : '默认字母标'}
                    </div>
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
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] p-1.5 text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                    title="上传深底 Logo"
                  >
                    {uploadingSlot === 'logo_light' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                <div className="ef-card flex items-center gap-3 px-4 py-3">
                  <div
                    data-brand-swatch="true"
                    className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--ef-border)] text-xs font-semibold"
                    style={{
                      backgroundColor: draft.bg,
                      color: draft.primary,
                    }}
                  >
                    {draft.logo_dark_url || draft.logo_url ? (
                      <img
                        src={draft.logo_dark_url || draft.logo_url}
                        alt="反色 Logo"
                        className="h-full w-full object-contain p-1"
                      />
                    ) : (
                      initials
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                      光学定调
                    </div>
                    <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                      {draft.camera_lens || '50mm f/2.8'} · {draft.lighting_style || '5200K'}
                    </div>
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
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] p-1.5 text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                    title="上传浅底反色 Logo"
                  >
                    {uploadingSlot === 'logo_dark' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setSpecOpen((v) => !v)}
                  className="ef-card flex items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:border-[var(--ef-border-strong)]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                      单品防串锁 @Image1
                    </div>
                    <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                      {specOpen ? '收起参数编辑' : '编辑字体、布光与禁词'}
                    </div>
                  </div>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-[var(--ef-ink-muted)] transition-transform ${
                      specOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              </div>

              {/* Collapsible Specification Editor */}
              {specOpen && (
                <section className="ef-card grid grid-cols-1 gap-4 p-5 md:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      品牌名称
                    </label>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) => patchDraft({ name: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      标语
                    </label>
                    <input
                      type="text"
                      value={draft.tagline}
                      onChange={(e) => patchDraft({ tagline: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      标题字体
                    </label>
                    <select
                      value={draft.display_font}
                      onChange={(e) => patchDraft({ display_font: e.target.value })}
                      className={inputClass}
                    >
                      {DISPLAY_FONTS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      正文字体
                    </label>
                    <select
                      value={draft.body_font}
                      onChange={(e) => patchDraft({ body_font: e.target.value })}
                      className={inputClass}
                    >
                      {BODY_FONTS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      布光方案
                    </label>
                    <input
                      type="text"
                      value={draft.lighting_style}
                      onChange={(e) => patchDraft({ lighting_style: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      镜头焦段
                    </label>
                    <input
                      type="text"
                      value={draft.camera_lens}
                      onChange={(e) => patchDraft({ camera_lens: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      目标受众
                    </label>
                    <input
                      type="text"
                      value={draft.target_audience}
                      onChange={(e) => patchDraft({ target_audience: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      语气词
                    </label>
                    <input
                      type="text"
                      value={draft.voice_tone_text}
                      onChange={(e) => patchDraft({ voice_tone_text: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      材质关键词
                    </label>
                    <input
                      type="text"
                      value={draft.material_keywords_text}
                      onChange={(e) =>
                        patchDraft({ material_keywords_text: e.target.value })
                      }
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      禁用词（Negative）
                    </label>
                    <input
                      type="text"
                      value={draft.negative_prompts}
                      onChange={(e) => patchDraft({ negative_prompts: e.target.value })}
                      className={`${inputClass} font-mono-tabular`}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      构图规范
                    </label>
                    <textarea
                      rows={2}
                      value={draft.visual_guidelines}
                      onChange={(e) => patchDraft({ visual_guidelines: e.target.value })}
                      className={inputClass}
                    />
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
