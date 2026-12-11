import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Film,
  ImagePlus,
  Layers,
  Link2,
  Loader2,
  Lock,
  Palette,
  Plus,
  Rocket,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { BrandPreset, ReferenceBoardRule } from '../types/workbench';
import { LogoMaterialPreview } from './Brand/LogoMaterialPreview';
import { ContinuityLedgerPanel } from './ContinuityLedgerPanel';
import { SafeImage } from './SafeImage';
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  Textarea,
} from './ui';

export interface BrandLibraryViewProps {
  /** When embedded inside WorkspaceHubView, hides duplicate top-level page chrome */
  embedded?: boolean;
}

type BrandSectionTab = 'dna' | 'continuity';
type BrandKitCategory = 'brand_kit' | 'character' | 'product' | 'custom';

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

const REFERENCE_ROLE_OPTIONS: ReadonlyArray<{
  value: ReferenceBoardRule['role'];
  label: string;
}> = [
  { value: 'subject_lock', label: '主体锁 (@Image1)' },
  { value: 'lighting_palette', label: '光影与色板' },
  { value: 'layout_reference', label: '构图与版式' },
  { value: 'selling_point', label: '卖点细节参考' },
];

function referenceRoleLabel(role: ReferenceBoardRule['role']): string {
  return (
    REFERENCE_ROLE_OPTIONS.find((item) => item.value === role)?.label || role
  );
}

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
  palette: {
    primary: string;
    accent: string;
    bg: string;
    secondary: string;
    text: string;
  }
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

const DEFAULT_ATTACH_WHEN = '棚拍主图 / 3C 详情页';
const DEFAULT_NEVER_USE_FOR = '高饱和促销海报 / 卡通插画';

function parseGuidelineRules(raw?: string): {
  cleanGuidelines: string;
  attachWhen: string;
  neverUseFor: string;
} {
  let attachWhen = DEFAULT_ATTACH_WHEN;
  let neverUseFor = DEFAULT_NEVER_USE_FOR;
  const remaining: string[] = [];
  for (const line of (raw || '').split('\n')) {
    const trimmed = line.trim();
    const attachMatch = trimmed.match(/^-?\s*attach_when\s*:\s*(.+)$/i);
    if (attachMatch) {
      attachWhen = attachMatch[1].trim() || DEFAULT_ATTACH_WHEN;
      continue;
    }
    const neverMatch = trimmed.match(/^-?\s*never_use_for\s*:\s*(.+)$/i);
    if (neverMatch) {
      neverUseFor = neverMatch[1].trim() || DEFAULT_NEVER_USE_FOR;
      continue;
    }
    remaining.push(line);
  }
  return {
    cleanGuidelines: remaining.join('\n').trim(),
    attachWhen,
    neverUseFor,
  };
}

function serializeGuidelineRules(
  cleanGuidelines: string,
  attachWhen: string,
  neverUseFor: string
): string {
  const base = parseGuidelineRules(cleanGuidelines).cleanGuidelines;
  const lines: string[] = [];
  if (base) lines.push(base);
  const attach = attachWhen.trim();
  const never = neverUseFor.trim();
  if (attach) lines.push(`attach_when: ${attach}`);
  if (never) lines.push(`never_use_for: ${never}`);
  return lines.join('\n');
}

function toDraft(brand: BrandPreset): BrandDraft {
  const parsed = parseGuidelineRules(brand.visual_guidelines);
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
    visual_guidelines: parsed.cleanGuidelines,
    negative_prompts: brand.negative_prompts || '',
    moodboard_urls: [...(brand.moodboard_urls || [])],
  };
}

export function BrandLibraryView({
  embedded = false,
}: BrandLibraryViewProps = {}) {
  const {
    brands,
    skus,
    selectedSkuId,
    setSelectedSkuId,
    createBrand,
    updateBrand,
    deleteBrand,
    generateAiBrand,
    createSkill,
    uploadMediaFile,
    updateSkuProfile,
    refreshSkus,
    openVideoDirector,
    openWorkspaceTab,
    setNewSkuModalOpen,
    setNotice,
  } = useWorkbenchStore();

  const [selectedBrandId, setSelectedBrandId] = useState<string>(
    brands[0]?.id || ''
  );
  const [kitCategory, setKitCategory] = useState<BrandKitCategory>('brand_kit');
  const [sectionTab, setSectionTab] = useState<BrandSectionTab>('dna');
  const [assetUrlInput, setAssetUrlInput] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [attachWhenTag, setAttachWhenTag] = useState('棚拍主图 / 3C 详情页');
  const [neverUseForTag, setNeverUseForTag] = useState('高饱和促销海报 / 卡通插画');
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

  // Reference Board Rule quick-add state
  const [continuitySkuOverride, setContinuitySkuOverride] = useState<string>('');
  const [ruleRole, setRuleRole] =
    useState<ReferenceBoardRule['role']>('lighting_palette');
  const [ruleUrl, setRuleUrl] = useState('');
  const [ruleAttachWhen, setRuleAttachWhen] = useState('场景图 / 视频首帧');
  const [ruleNeverUseFor, setRuleNeverUseFor] = useState(
    '禁改 @Image1 主体'
  );
  const [savingRule, setSavingRule] = useState(false);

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
      setAttachWhenTag(DEFAULT_ATTACH_WHEN);
      setNeverUseForTag(DEFAULT_NEVER_USE_FOR);
      setIsDirty(false);
      return;
    }
    if (selectedBrandId !== activeBrand.id) {
      setSelectedBrandId(activeBrand.id);
    }
    const parsedRules = parseGuidelineRules(activeBrand.visual_guidelines);
    setDraft(toDraft(activeBrand));
    setAttachWhenTag(parsedRules.attachWhen);
    setNeverUseForTag(parsedRules.neverUseFor);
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

  const brandBoundSkus = useMemo(
    () =>
      activeBrand
        ? skus.filter((item) => item.brand_id === activeBrand.id)
        : [],
    [skus, activeBrand]
  );

  const continuitySku = useMemo(() => {
    if (continuitySkuOverride) {
      const explicit = skus.find((item) => item.id === continuitySkuOverride);
      if (explicit) return explicit;
    }
    if (selectedSkuId) {
      const globalMatch = brandBoundSkus.find((item) => item.id === selectedSkuId);
      if (globalMatch) return globalMatch;
    }
    if (brandBoundSkus.length > 0) return brandBoundSkus[0];
    if (selectedSkuId) {
      const fallbackSelected = skus.find((item) => item.id === selectedSkuId);
      if (fallbackSelected) return fallbackSelected;
    }
    return skus[0] ?? null;
  }, [continuitySkuOverride, selectedSkuId, brandBoundSkus, skus]);

  const candidateRuleUrls = useMemo(() => {
    const urls = [
      ...(draft?.moodboard_urls || []),
      ...(continuitySku?.source_images || []),
      ...(continuitySku?.cutout_image_url
        ? [continuitySku.cutout_image_url]
        : []),
      ...(continuitySku?.competitor_images || []),
    ].filter(Boolean);
    return Array.from(new Set(urls));
  }, [
    draft?.moodboard_urls,
    continuitySku?.source_images,
    continuitySku?.cutout_image_url,
    continuitySku?.competitor_images,
  ]);

  useEffect(() => {
    if (!ruleUrl && candidateRuleUrls[0]) {
      setRuleUrl(candidateRuleUrls[0]);
    }
  }, [candidateRuleUrls, ruleUrl]);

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
        visual_guidelines: serializeGuidelineRules(
          draft.visual_guidelines,
          attachWhenTag,
          neverUseForTag
        ),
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
        `- 布光与镜头：${draft.lighting_style.trim() || '5200K 柔光'}；${
          draft.camera_lens.trim() || '50mm f/2.8'
        }`,
        `- 材质：${materials}`,
        `- 构图规范：${draft.visual_guidelines.trim() || '主体 60%，留白清晰'}`,
        `- 禁用词：${draft.negative_prompts.trim() || 'text, watermark, cluttered props'}`,
        `- attach_when: ${attachWhenTag.trim() || DEFAULT_ATTACH_WHEN}`,
        `- never_use_for: ${neverUseForTag.trim() || DEFAULT_NEVER_USE_FOR}`,
        `- 防文字串染锁（@Image1）：Strictly lock product logo/text to @Image1 product surface only.`,
      ].join('\n');

      const created = await createSkill({
        name: `${brandName} · 视觉规范`,
        category: 'visual',
        version: '1.0.0',
        description: `${brandName} 品牌套件规范`,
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
      name: `品牌套件 ${brands.length + 1}`,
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
      setNotice({ type: 'error', text: '请输入品牌定位' });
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

  const handleImportAssetUrl = () => {
    const cleaned = assetUrlInput.trim();
    if (!cleaned || !draft) return;
    if (!/^https?:\/\/|^\/media\/|^\/studio-assets\/|^data:image\//i.test(cleaned)) {
      setNotice({ type: 'error', text: '请输入有效的图片 URL 或受控媒体路径' });
      return;
    }
    patchDraft({ moodboard_urls: [...draft.moodboard_urls, cleaned] });
    setAssetUrlInput('');
    setNotice({ type: 'info', text: '已导入品牌参考素材，请记得保存套件' });
  };

  const handleDropAssets = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropActive(false);
    if (!draft) return;
    const files = Array.from(event.dataTransfer.files || []).filter(
      (f) => f.type.startsWith('image/') && f.type !== 'image/svg+xml'
    );
    if (files.length === 0) return;
    setUploadingSlot('moodboard');
    try {
      const added: string[] = [];
      for (const file of files.slice(0, 4)) {
        const dataUrl = await readFileAsDataUrl(file);
        const savedUrl = await uploadMediaFile(dataUrl, 'brand_moodboard');
        if (savedUrl) added.push(savedUrl);
      }
      if (added.length > 0) {
        patchDraft({ moodboard_urls: [...draft.moodboard_urls, ...added] });
        setNotice({ type: 'info', text: `已上传 ${added.length} 张品牌参考素材` });
      }
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleSaveMaterialReference = async (
    dataUrl: string,
    materialLabel: string
  ) => {
    if (!draft) return;
    const savedUrl = await uploadMediaFile(dataUrl, 'brand_material');
    if (savedUrl) {
      patchDraft({ moodboard_urls: [...draft.moodboard_urls, savedUrl] });
      setNotice({
        type: 'info',
        text: `已保存「${materialLabel}」样机预览至参考图廊`,
      });
    }
  };

  const handleUseAssetsCreateProject = () => {
    if (continuitySku) {
      setSelectedSkuId(continuitySku.id);
      openWorkspaceTab('studio', continuitySku.id);
      setNotice({
        type: 'info',
        text: `已载入「${activeBrand?.name || '品牌套件'}」与 ${continuitySku.sku_code} 至精修工作台`,
      });
      return;
    }
    setNewSkuModalOpen(true);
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

  const handleAddReferenceRule = async () => {
    if (!continuitySku) return;
    const targetUrl = (ruleUrl || candidateRuleUrls[0] || '').trim();
    if (!targetUrl) {
      setNotice({ type: 'error', text: '请选择参考图' });
      return;
    }
    setSavingRule(true);
    try {
      const existing = continuitySku.reference_rules || [];
      const nextRules: ReferenceBoardRule[] = [
        ...existing,
        {
          url: targetUrl,
          role: ruleRole,
          attach_when: ruleAttachWhen.trim() || '全部生图与分镜',
          never_use_for:
            ruleNeverUseFor.trim() || '禁改 @Image1 主体',
        },
      ];
      const updated = await updateSkuProfile(continuitySku.id, {
        reference_rules: nextRules,
      });
      if (updated) {
        setNotice({
          type: 'info',
          text: `已写入 ${continuitySku.sku_code} 参考规则`,
        });
      }
    } finally {
      setSavingRule(false);
    }
  };

  const handleRemoveReferenceRule = async (index: number) => {
    if (!continuitySku) return;
    const existing = continuitySku.reference_rules || [];
    const nextRules = existing.filter((_, idx) => idx !== index);
    setSavingRule(true);
    try {
      await updateSkuProfile(continuitySku.id, { reference_rules: nextRules });
    } finally {
      setSavingRule(false);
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

  const subTabs = useMemo(
    () =>
      [
        {
          id: 'dna' as BrandSectionTab,
          label: '视觉套件',
          icon: Palette,
          testId: 'brand-subtab-dna',
        },
        {
          id: 'continuity' as BrandSectionTab,
          label: '连续性资产',
          count: continuitySku?.reference_rules?.length ?? 0,
          icon: Layers,
          testId: 'brand-subtab-continuity',
        },
      ] as const,
    [continuitySku?.reference_rules?.length]
  );

  const renderContinuityAndReferenceSection = () => (
    <section
      data-testid="brand-continuity-reference-section"
      aria-label="连续性资产与参考规则板"
      className="space-y-4"
    >
      <SurfaceCard padding="md" className="space-y-4">
        <SectionHeader
          icon={Layers}
          title="连续性资产"
          borderBottom
          actions={
            continuitySku ? (
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  aria-label="选择连续性资产目标 SKU"
                  inputSize="sm"
                  value={continuitySku.id}
                  onChange={(e) => {
                    setContinuitySkuOverride(e.target.value);
                    setSelectedSkuId(e.target.value);
                  }}
                  className="w-full min-w-0 sm:w-auto sm:min-w-[180px] sm:max-w-[260px]"
                >
                  {skus.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.sku_code} · {item.product_name}
                      {activeBrand && item.brand_id === activeBrand.id
                        ? '（当前品牌）'
                        : ''}
                    </option>
                  ))}
                </Select>
                {activeBrand && continuitySku.brand_id === activeBrand.id && (
                  <Badge dot="verified" variant="neutral">
                    当前品牌
                  </Badge>
                )}
                <Button
                  variant="outline"
                  size="xs"
                  leftIcon={<Film className="h-3 w-3" aria-hidden="true" />}
                  onClick={() =>
                    openVideoDirector('continuity', continuitySku.id)
                  }
                >
                  视频导演
                </Button>
              </div>
            ) : undefined
          }
        />

        {!continuitySku ? (
          <EmptyState
            compact
            icon={Layers}
            title="暂无 SKU"
            actions={
              <Button
                variant="primary"
                size="sm"
                pill
                leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => setNewSkuModalOpen(true)}
              >
                新建 SKU
              </Button>
            }
          />
        ) : (
          <div className="space-y-4">
            <ContinuityLedgerPanel
              key={continuitySku.id}
              sku={continuitySku}
              brand={activeBrand}
              onNotice={setNotice}
              onLedgerChange={() => void refreshSkus([continuitySku.id])}
            />

            {/* Reference Rules Board */}
            <div
              data-testid="brand-reference-rules-board"
              className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-4"
            >
              <SectionHeader
                icon={Lock}
                title="参考规则板"
                actions={
                  <Badge mono variant="outline">
                    {(continuitySku.reference_rules || []).length} 条
                  </Badge>
                }
              />

              {(continuitySku.reference_rules || []).length === 0 ? (
                <p className="rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-4 py-3 text-center text-xs text-[var(--ef-ink-muted)]">
                  暂无参考规则
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {(continuitySku.reference_rules || []).map((rule, idx) => (
                    <div
                      key={`${rule.url}_${rule.role}_${idx}`}
                      className="flex items-start gap-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5"
                    >
                      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
                        <SafeImage src={rule.url} alt={referenceRoleLabel(rule.role)} />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <Badge
                            variant={
                              rule.role === 'subject_lock' ? 'accent' : 'neutral'
                            }
                            dot={
                              rule.role === 'subject_lock' ? 'verified' : 'muted'
                            }
                          >
                            {referenceRoleLabel(rule.role)}
                          </Badge>
                          <button
                            type="button"
                            disabled={savingRule}
                            aria-label="移除参考规则"
                            onClick={() => void handleRemoveReferenceRule(idx)}
                            className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-blocked-bg)] hover:text-[var(--ef-blocked)] disabled:opacity-45"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="text-[11px] text-[var(--ef-ink)]">
                          <span className="text-[var(--ef-ink-muted)]">适用：</span>
                          {rule.attach_when}
                        </div>
                        <div className="text-[11px] text-[var(--ef-ink-secondary)]">
                          <span className="text-[var(--ef-ink-muted)]">禁止：</span>
                          {rule.never_use_for}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 md:grid-cols-12">
                <div className="md:col-span-3">
                  <Field label="角色">
                    <Select
                      inputSize="sm"
                      aria-label="参考图角色"
                      value={ruleRole}
                      onChange={(e) =>
                        setRuleRole(e.target.value as ReferenceBoardRule['role'])
                      }
                    >
                      {REFERENCE_ROLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <div className="md:col-span-3">
                  <Field label="参考图">
                    {candidateRuleUrls.length > 0 ? (
                      <Select
                        inputSize="sm"
                        aria-label="选择参考图素材"
                        value={ruleUrl}
                        onChange={(e) => setRuleUrl(e.target.value)}
                      >
                        {candidateRuleUrls.map((url, idx) => (
                          <option key={url} value={url}>
                            参考图 #{idx + 1}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        inputSize="sm"
                        value={ruleUrl}
                        onChange={(e) => setRuleUrl(e.target.value)}
                        placeholder="图片 URL"
                      />
                    )}
                  </Field>
                </div>
                <div className="md:col-span-3">
                  <Field label="适用范围">
                    <Input
                      inputSize="sm"
                      value={ruleAttachWhen}
                      onChange={(e) => setRuleAttachWhen(e.target.value)}
                      placeholder="适用场景"
                    />
                  </Field>
                </div>
                <div className="flex items-end gap-2 md:col-span-3">
                  <Field label="禁改红线" className="min-w-0 flex-1">
                    <Input
                      inputSize="sm"
                      value={ruleNeverUseFor}
                      onChange={(e) => setRuleNeverUseFor(e.target.value)}
                      placeholder="禁改范围"
                    />
                  </Field>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={savingRule}
                    onClick={() => void handleAddReferenceRule()}
                  >
                    添加
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </SurfaceCard>
    </section>
  );

  const categoryStats = useMemo(() => {
    const charCount = skus.reduce(
      (sum, item) => sum + (item.continuity_ledger?.characters?.length || 0),
      0
    );
    const customCount = brands.reduce(
      (sum, b) => sum + (b.moodboard_urls?.length || 0),
      0
    );
    return {
      brand_kit: brands.length,
      character: charCount,
      product: skus.length,
      custom: customCount,
    };
  }, [brands, skus]);

  const characterSetItems = useMemo(() => {
    const items: Array<{
      id: string;
      name: string;
      role: string;
      skuId: string;
      skuCode: string;
      thumb?: string;
    }> = [];
    for (const s of skus) {
      for (const ch of s.continuity_ledger?.characters || []) {
        items.push({
          id: `${s.id}:${ch.id}`,
          name: ch.name,
          role: ch.role || '角色',
          skuId: s.id,
          skuCode: s.sku_code,
          thumb: ch.three_view_urls?.[0],
        });
      }
    }
    return items;
  }, [skus]);

  return (
    <div
      data-testid="brand-library-view"
      className="flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--ef-bg)]"
    >
      {/* Column 1: Lovart Asset Category Rail */}
      <aside
        data-testid="brand-category-rail"
        className="hidden w-[168px] shrink-0 flex-col justify-between border-r border-[var(--ef-border)] bg-[var(--ef-surface)] md:flex"
      >
        <div className="space-y-1 p-3">
          <div className="px-2 pb-1.5 text-[11px] font-medium text-[var(--ef-ink-muted)]">
            资产分类
          </div>
          {(
            [
              { id: 'brand_kit' as const, label: '品牌套件', count: categoryStats.brand_kit },
              { id: 'character' as const, label: '角色', count: categoryStats.character },
              { id: 'product' as const, label: '产品', count: categoryStats.product },
              { id: 'custom' as const, label: '自定义', count: categoryStats.custom },
            ] as const
          ).map((cat) => {
            const active = kitCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                data-testid={`brand-category-${cat.id}`}
                aria-pressed={active}
                onClick={() => {
                  setKitCategory(cat.id);
                  if (cat.id === 'character') {
                    setSectionTab('continuity');
                  } else if (cat.id === 'brand_kit') {
                    setSectionTab('dna');
                  }
                }}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs transition-colors ${
                  active
                    ? 'bg-[var(--ef-surface-subtle)] font-semibold text-[var(--ef-ink)]'
                    : 'font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-bg)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <span>{cat.label}</span>
                <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                  {cat.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="border-t border-[var(--ef-divider)] p-3">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void handleCreateBlankBrand()}
            className="w-full justify-center"
          >
            新建套件
          </Button>
        </div>
      </aside>

      {/* Column 2: Middle Set List (Brand Kits / Characters / Products / Custom) */}
      <aside
        data-testid="brand-set-list"
        className="hidden w-[240px] shrink-0 flex-col border-r border-[var(--ef-border)] bg-[var(--ef-surface)] lg:flex"
      >
        <div className="flex items-center justify-between border-b border-[var(--ef-divider)] px-4 py-3">
          <h1 className="font-display text-xs font-semibold text-[var(--ef-ink)]">
            {kitCategory === 'brand_kit'
              ? '品牌套件库'
              : kitCategory === 'character'
                ? '角色主体库'
                : kitCategory === 'product'
                  ? '产品视觉库'
                  : '自定义参考'}
          </h1>
          <Badge mono variant="neutral">
            {kitCategory === 'brand_kit'
              ? `${brands.length} 套件`
              : kitCategory === 'character'
                ? `${characterSetItems.length} 角色`
                : `${skus.length} 产品`}
          </Badge>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {(kitCategory === 'brand_kit' || kitCategory === 'custom') &&
            brands.map((brand) => {
              const selected = activeBrand?.id === brand.id;
              const assetCount =
                (brand.moodboard_urls?.length || 0) +
                (skuCountByBrand[brand.id] || 0) +
                (brand.logo_url ? 1 : 0) +
                5;
              return (
                <button
                  key={brand.id}
                  type="button"
                  data-testid={`brand-set-card-${brand.id}`}
                  onClick={() => setSelectedBrandId(brand.id)}
                  className={`flex w-full flex-col gap-2 rounded-2xl border p-3 text-left transition-all ${
                    selected
                      ? 'border-[var(--ef-accent)] bg-[var(--ef-surface)] shadow-sm ring-1 ring-[var(--ef-accent)]/20'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface)] hover:border-[var(--ef-border-strong)]'
                  }`}
                >
                  <div className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                    {brand.name}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      {[
                        brand.color_palette.primary,
                        brand.color_palette.bg,
                        brand.color_palette.secondary || '#525866',
                        brand.color_palette.accent,
                      ].map((hex, i) => (
                        <span
                          key={`${brand.id}_dot_${i}`}
                          className="h-2.5 w-2.5 rounded-full border border-black/10"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    <span className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                      {assetCount} 资产
                    </span>
                  </div>
                </button>
              );
            })}

          {kitCategory === 'product' &&
            skus.map((item) => {
              const selected = continuitySku?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setContinuitySkuOverride(item.id);
                    setSelectedSkuId(item.id);
                    if (item.brand_id) setSelectedBrandId(item.brand_id);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-2xl border p-2.5 text-left transition-colors ${
                    selected
                      ? 'border-[var(--ef-accent)] bg-[var(--ef-surface-subtle)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface)] hover:border-[var(--ef-border-strong)]'
                  }`}
                >
                  <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
                    {item.source_images?.[0] ? (
                      <SafeImage src={item.source_images[0]} alt={item.product_name} />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                      {item.sku_code}
                    </div>
                    <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                      {item.product_name}
                    </div>
                  </div>
                </button>
              );
            })}

          {kitCategory === 'character' &&
            (characterSetItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--ef-border)] p-4 text-center text-xs text-[var(--ef-ink-muted)]">
                暂无角色主体，请在连续性资产中添加
              </div>
            ) : (
              characterSetItems.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => {
                    setContinuitySkuOverride(ch.skuId);
                    setSelectedSkuId(ch.skuId);
                    setSectionTab('continuity');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5 text-left hover:border-[var(--ef-border-strong)]"
                >
                  <div className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
                    {ch.thumb ? <SafeImage src={ch.thumb} alt={ch.name} /> : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                      {ch.name}
                    </div>
                    <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
                      {ch.skuCode} · {ch.role}
                    </div>
                  </div>
                </button>
              ))
            ))}
        </div>
      </aside>

      {/* Column 3: Right Detail Editor & Continuity Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Clean Minimal Action & Sub-Tab Header */}
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-2 sm:px-6">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            {!embedded && (
              <h1 className="font-display text-sm font-semibold text-[var(--ef-ink)] lg:hidden">
                品牌套件
              </h1>
            )}
            {brands.length > 0 && (
              <Select
                aria-label="选择品牌套件"
                inputSize="sm"
                value={activeBrand?.id || ''}
                onChange={(e) => setSelectedBrandId(e.target.value)}
                className="w-auto max-w-[180px] lg:hidden"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
            {draft && (
              <div className="hidden items-center gap-2 lg:flex">
                <span className="font-display text-sm font-semibold text-[var(--ef-ink)]">
                  {draft.name || '未命名'}
                </span>
                {isDirty && (
                  <Badge variant="accent" dot="accent">
                    未保存
                  </Badge>
                )}
              </div>
            )}

            <SegmentedTabs
              items={subTabs}
              value={sectionTab}
              onChange={setSectionTab}
              ariaLabel="品牌套件视图切换"
              size="sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              pill
              leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => setShowAiPanel((v) => !v)}
            >
              AI 生成
            </Button>

            {activeBrand && draft && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  pill
                  loading={distillingSkill}
                  leftIcon={
                    distilledOk ? (
                      <Check
                        className="h-3.5 w-3.5 text-[var(--ef-verified)]"
                        aria-hidden="true"
                      />
                    ) : undefined
                  }
                  onClick={() => void handleDistillBrandSkill()}
                >
                  {distilledOk ? '已蒸馏' : '蒸馏技能'}
                </Button>

                {brands.length > 1 &&
                  (confirmDelete ? (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="danger"
                        size="xs"
                        pill
                        onClick={() => void handleDeleteCurrent()}
                      >
                        确认删除
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        pill
                        onClick={() => setConfirmDelete(false)}
                      >
                        取消
                      </Button>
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

                <Button
                  variant="primary"
                  size="sm"
                  pill
                  loading={saving}
                  disabled={!isDirty}
                  onClick={() => void handleSave()}
                >
                  保存
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Inline Compact AI Brand Generator */}
        {showAiPanel && (
          <div className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-3 sm:px-6">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2">
              <Input
                inputSize="sm"
                value={aiBrief}
                onChange={(e) => setAiBrief(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !generatingAi) {
                    void handleGenerateAiBrand();
                  }
                }}
                placeholder="输入品牌定位..."
                className="min-w-0 w-full sm:w-auto sm:min-w-[240px] flex-1"
              />
              <Input
                inputSize="sm"
                value={aiCategory}
                onChange={(e) => setAiCategory(e.target.value)}
                placeholder="品类"
                className="w-36"
              />
              <Button
                variant="primary"
                size="sm"
                pill
                loading={generatingAi}
                onClick={() => void handleGenerateAiBrand()}
              >
                生成
              </Button>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setShowAiPanel(false)}
                className="rounded-full p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Spacious Monochrome Brand Gallery & Continuity Workspace */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {!activeBrand || !draft ? (
            <EmptyState
              icon={Palette}
              title="暂无品牌套件"
              actions={
                <Button
                  variant="primary"
                  size="sm"
                  pill
                  leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => void handleCreateBlankBrand()}
                >
                  新建品牌套件
                </Button>
              }
              className="mx-auto mt-6 max-w-md"
            />
          ) : sectionTab === 'continuity' ? (
            <div className="mx-auto max-w-6xl space-y-6 pb-10">
              {renderContinuityAndReferenceSection()}
            </div>
          ) : (
            <div className="mx-auto max-w-6xl space-y-5 pb-10">
              {/* Top Dropzone / URL Import + 使用此素材创建项目 CTA */}
              <div
                data-testid="brand-asset-dropzone"
                onDragOver={(e) => {
                  e.preventDefault();
                  setDropActive(true);
                }}
                onDragLeave={() => setDropActive(false)}
                onDrop={(e) => void handleDropAssets(e)}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 transition-colors ${
                  dropActive
                    ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                    : 'border-[var(--ef-border)] bg-[var(--ef-surface)]'
                }`}
              >
                <div className="flex min-w-0 w-full sm:w-auto sm:min-w-[240px] flex-1 items-center gap-2">
                  <Link2 className="h-4 w-4 shrink-0 text-[var(--ef-ink-muted)]" />
                  <input
                    type="text"
                    value={assetUrlInput}
                    onChange={(e) => setAssetUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleImportAssetUrl();
                      }
                    }}
                    placeholder="拖拽素材或粘贴 URL 导入品牌资产…"
                    className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:outline-none"
                  />
                  {assetUrlInput.trim() && (
                    <Button variant="outline" size="xs" onClick={handleImportAssetUrl}>
                      导入 URL
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() => moodboardInputRef.current?.click()}
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                  >
                    选择文件
                  </button>
                </div>

                <Button
                  variant="primary"
                  size="sm"
                  pill
                  data-testid="brand-create-project-cta"
                  leftIcon={<Rocket className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={handleUseAssetsCreateProject}
                >
                  使用此素材创建项目
                </Button>
              </div>

              {/* Markdown 设计指南 (SKILL.md) Card */}
              <SurfaceCard
                data-testid="brand-design-guidelines-card"
                padding="md"
                className="space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-[var(--ef-ink)]" />
                    <span className="text-xs font-semibold text-[var(--ef-ink)]">
                      设计指南
                    </span>
                  </div>
                  <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                    SKILL.md
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                    <div className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                      视觉基调
                    </div>
                    <div className="mt-1 text-xs text-[var(--ef-ink)]">
                      {draft.voice_tone_text || '极简工业美学 · 高对比单色光影'} ·{' '}
                      {draft.material_keywords_text || '真实材质'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                    <div className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                      构图规范
                    </div>
                    <div className="mt-1 text-xs text-[var(--ef-ink)]">
                      {draft.visual_guidelines || '居中留白 30% · 45° 侧逆光轮廓，禁止杂乱背景'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <label className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px]">
                    <span className="shrink-0 font-mono-tabular text-[var(--ef-ink-muted)]">
                      attach_when:
                    </span>
                    <input
                      type="text"
                      aria-label="attach_when 适用规则"
                      value={attachWhenTag}
                      onChange={(e) => {
                        setAttachWhenTag(e.target.value);
                        setIsDirty(true);
                      }}
                      className="min-w-0 flex-1 bg-transparent text-[11px] text-[var(--ef-ink)] focus:outline-none sm:w-40"
                    />
                  </label>
                  <label className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-2.5 py-1 text-[11px]">
                    <span className="shrink-0 font-mono-tabular text-[var(--ef-blocked)]">
                      never_use_for:
                    </span>
                    <input
                      type="text"
                      aria-label="never_use_for 禁用规则"
                      value={neverUseForTag}
                      onChange={(e) => {
                        setNeverUseForTag(e.target.value);
                        setIsDirty(true);
                      }}
                      className="min-w-0 flex-1 bg-transparent text-[11px] text-[var(--ef-blocked)] focus:outline-none sm:w-44"
                    />
                  </label>
                </div>
              </SurfaceCard>

              {/* Lovart 3D Logo Material Explorer & Mockup Preview */}
              <LogoMaterialPreview
                brandName={draft.name}
                initials={initials}
                logoUrl={draft.logo_url}
                logoDarkUrl={draft.logo_dark_url}
                primaryColor={draft.primary}
                accentColor={draft.accent}
                onSaveMaterialReference={handleSaveMaterialReference}
              />

              {/* Row 1: 5 Architectural Swatch Cards + Typography Specimen Card */}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 xl:col-span-8">
                  {swatchItems.map((sw) => (
                    <SurfaceCard
                      key={sw.key}
                      padding="none"
                      className="flex flex-col p-2.5 transition-colors hover:border-[var(--ef-border-strong)]"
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
                          onChange={(e) =>
                            patchDraft({ [sw.key]: e.target.value })
                          }
                          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                        />
                      </label>

                      <div className="mt-2.5 flex items-center justify-between gap-1 px-0.5">
                        <div className="flex min-w-0 items-center gap-1">
                          <input
                            type="text"
                            aria-label={`${sw.label} 色值`}
                            value={sw.value}
                            onChange={(e) =>
                              patchDraft({ [sw.key]: e.target.value })
                            }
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
                    </SurfaceCard>
                  ))}
                </div>

                {/* Clean Bilingual Typography Specimen Card */}
                <SurfaceCard
                  padding="md"
                  className="flex flex-col justify-between xl:col-span-4"
                >
                  <div
                    className="text-xl font-semibold leading-snug tracking-tight text-[var(--ef-ink)] sm:text-2xl"
                    style={{
                      fontFamily: `"${draft.display_font}", var(--font-display)`,
                    }}
                  >
                    {draft.tagline || 'Precision'} ·{' '}
                    {draft.name.split('·')[0].trim()}
                  </div>
                  <div className="mt-6 flex items-center justify-between border-t border-[var(--ef-divider)] pt-3 text-xs text-[var(--ef-ink-muted)]">
                    <span className="truncate">
                      {draft.display_font} / {draft.body_font}
                    </span>
                    <span className="font-mono-tabular shrink-0 text-[11px]">
                      600 / 400
                    </span>
                  </div>
                </SurfaceCard>
              </div>

              {/* Row 2: 4-Axis Reference Rules Photo Gallery */}
              <div className="space-y-3">
                <SectionHeader
                  title="视觉情绪板"
                  actions={
                    <Badge mono variant="neutral">
                      {draft.moodboard_urls.length}
                    </Badge>
                  }
                />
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
                          className="ef-spring group relative aspect-[4/3] overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] hover:border-[var(--ef-border-strong)] hover:shadow-[var(--ef-shadow-float)]"
                        >
                          <SafeImage
                            src={url}
                            alt={`参考图 ${idx + 1}`}
                            className="ef-media-zoom h-full w-full object-cover"
                          />
                          <span className="pointer-events-none absolute bottom-2.5 left-2.5 rounded-full bg-[var(--ef-glass-strong)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)] backdrop-blur-md">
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
                        className="ef-spring group relative flex aspect-[4/3] flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 text-center hover:-translate-y-0.5 hover:border-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        {uploadingSlot === 'moodboard' ? (
                          <Loader2 className="h-5 w-5 animate-spin text-[var(--ef-ink-muted)]" />
                        ) : (
                          <ImagePlus className="h-5 w-5 text-[var(--ef-ink-muted)] transition-colors group-hover:text-[var(--ef-ink)]" />
                        )}
                        <span className="text-xs font-medium text-[var(--ef-ink-secondary)] group-hover:text-[var(--ef-ink)]">
                          {idx < 4 ? axis.tag : '添加'}
                        </span>
                        <span className="pointer-events-none absolute bottom-3 left-3 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                          {axis.en}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Row 3: Compact Continuity & Identity Quick Strip */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <SurfaceCard
                  padding="none"
                  className="flex items-center gap-3 px-4 py-3"
                >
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
                      {draft.logo_url ? 'PNG' : '字母标'}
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
                </SurfaceCard>

                <SurfaceCard
                  padding="none"
                  className="flex items-center gap-3 px-4 py-3"
                >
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
                      {draft.camera_lens || '50mm f/2.8'} ·{' '}
                      {draft.lighting_style || '5200K'}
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
                </SurfaceCard>

                <button
                  type="button"
                  onClick={() => setSpecOpen((v) => !v)}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-left shadow-[var(--ef-shadow-card)] transition-colors hover:border-[var(--ef-border-strong)]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                      单品防串锁 @Image1
                    </div>
                    <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                      {specOpen ? '收起参数' : '编辑参数'}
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
                <SurfaceCard
                  as="section"
                  padding="md"
                  className="grid grid-cols-1 gap-4 md:grid-cols-2"
                >
                  <Field label="品牌名称">
                    <Input
                      value={draft.name}
                      onChange={(e) => patchDraft({ name: e.target.value })}
                    />
                  </Field>
                  <Field label="标语">
                    <Input
                      value={draft.tagline}
                      onChange={(e) => patchDraft({ tagline: e.target.value })}
                    />
                  </Field>
                  <Field label="标题字体">
                    <Select
                      value={draft.display_font}
                      onChange={(e) =>
                        patchDraft({ display_font: e.target.value })
                      }
                    >
                      {DISPLAY_FONTS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="正文字体">
                    <Select
                      value={draft.body_font}
                      onChange={(e) =>
                        patchDraft({ body_font: e.target.value })
                      }
                    >
                      {BODY_FONTS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="布光方案">
                    <Input
                      value={draft.lighting_style}
                      onChange={(e) =>
                        patchDraft({ lighting_style: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="镜头焦段">
                    <Input
                      value={draft.camera_lens}
                      onChange={(e) =>
                        patchDraft({ camera_lens: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="目标受众">
                    <Input
                      value={draft.target_audience}
                      onChange={(e) =>
                        patchDraft({ target_audience: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="语气词">
                    <Input
                      value={draft.voice_tone_text}
                      onChange={(e) =>
                        patchDraft({ voice_tone_text: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="材质关键词">
                    <Input
                      value={draft.material_keywords_text}
                      onChange={(e) =>
                        patchDraft({ material_keywords_text: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="禁用词">
                    <Input
                      mono
                      value={draft.negative_prompts}
                      onChange={(e) =>
                        patchDraft({ negative_prompts: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="构图规范" className="md:col-span-2">
                    <Textarea
                      rows={2}
                      value={draft.visual_guidelines}
                      onChange={(e) =>
                        patchDraft({ visual_guidelines: e.target.value })
                      }
                    />
                  </Field>
                </SurfaceCard>
              )}

              {/* Integrated Continuity & Reference Board Section */}
              {renderContinuityAndReferenceSection()}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
