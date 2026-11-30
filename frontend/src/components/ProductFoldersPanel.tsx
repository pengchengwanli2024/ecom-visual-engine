import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Download,
  ExternalLink,
  FileJson,
  Film,
  Folder,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { getLanguageConfig } from '../constants/localization';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { ProductVariant, RenderTask, SkuProject } from '../types/workbench';
import { SafeImage } from './SafeImage';

type FolderFilter = 'all' | 'sources' | 'competitors' | 'outputs' | 'videos' | 'logos';
type UploadSubfolder = 'source' | 'competitor' | 'logo' | 'video';

interface FolderMediaEntry {
  id: string;
  folder: Exclude<FolderFilter, 'all'>;
  folderLabel: string;
  url: string;
  label: string;
  isVideo: boolean;
  removableType?: UploadSubfolder;
  taskId?: string;
  qaScore?: number | null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function isVideoUrl(url: string): boolean {
  return /\.(mp4|webm|mov)(\?.*)?$/i.test(url) || url.startsWith('data:video/');
}

interface ProfileDraft {
  sku_code: string;
  product_name: string;
  model_number: string;
  category: string;
  supplier_url: string;
  notes: string;
  selling_points_text: string;
  variants: ProductVariant[];
}

function skuToDraft(sku: SkuProject): ProfileDraft {
  return {
    sku_code: sku.sku_code,
    product_name: sku.product_name,
    model_number: sku.model_number || '',
    category: sku.category || '',
    supplier_url: sku.supplier_url || '',
    notes: sku.notes || '',
    selling_points_text: (sku.selling_points || []).join(', '),
    variants: (sku.variants || []).map((v) => ({ ...v })),
  };
}

export function ProductFoldersPanel() {
  const {
    skus,
    tasks,
    brands,
    localePresets,
    selectedSkuId,
    setSelectedSkuId,
    openCanvasForSku,
    openStudioForTask,
    setNewSkuModalOpen,
    updateSkuProfile,
    uploadSkuFolderMedia,
    removeSkuFolderMedia,
    setNotice,
  } = useWorkbenchStore();

  const [folderQuery, setFolderQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<FolderFilter>('all');
  const [uploadTarget, setUploadTarget] = useState<UploadSubfolder>('source');
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const filteredSkus = useMemo(() => {
    const q = folderQuery.trim().toLowerCase();
    if (!q) return skus;
    return skus.filter(
      (s) =>
        s.sku_code.toLowerCase().includes(q) ||
        s.product_name.toLowerCase().includes(q) ||
        (s.model_number || '').toLowerCase().includes(q) ||
        (s.category || '').toLowerCase().includes(q) ||
        (s.variants || []).some(
          (v) =>
            v.model_no.toLowerCase().includes(q) ||
            v.color_name.toLowerCase().includes(q) ||
            v.spec.toLowerCase().includes(q)
        )
    );
  }, [skus, folderQuery]);

  const activeSku = useMemo(
    () => skus.find((s) => s.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );
  const [draftFor, setDraftFor] = useState<string | null>(null);
  if (activeSku && draftFor !== activeSku.id) {
    setDraftFor(activeSku.id);
    setDraft(skuToDraft(activeSku));
    setIsDirty(false);
  }

  useEffect(() => {
    if (!activeSku) {
      setDraft(null);
      setIsDirty(false);
      return;
    }
    if (selectedSkuId !== activeSku.id) {
      setSelectedSkuId(activeSku.id);
    }
    setDraft(skuToDraft(activeSku));
    setIsDirty(false);
  }, [activeSku?.id, activeSku?.created_at, activeSku?.folder_path]);

  const skuTasks = useMemo<RenderTask[]>(() => {
    if (!activeSku) return [];
    return tasks
      .filter((t) => t.sku_id === activeSku.id)
      .sort((a, b) => a.slot_index - b.slot_index);
  }, [tasks, activeSku?.id]);

  const activeBrand = useMemo(
    () => brands.find((b) => b.id === activeSku?.brand_id),
    [brands, activeSku?.brand_id]
  );

  const activeLocale = useMemo(
    () => getLanguageConfig(activeSku?.target_lang || 'en', localePresets),
    [activeSku?.target_lang, localePresets]
  );

  const folderEntries = useMemo<FolderMediaEntry[]>(() => {
    if (!activeSku) return [];
    const entries: FolderMediaEntry[] = [];

    (activeSku.source_images || []).forEach((url, idx) => {
      entries.push({
        id: `src_${idx}_${url}`,
        folder: 'sources',
        folderLabel: 'sources/',
        url,
        label: `货源原图 #${idx + 1}`,
        isVideo: isVideoUrl(url),
        removableType: 'source',
      });
    });

    (activeSku.competitor_images || []).forEach((url, idx) => {
      entries.push({
        id: `comp_${idx}_${url}`,
        folder: 'competitors',
        folderLabel: 'competitors/',
        url,
        label: `竞品参考 #${idx + 1}`,
        isVideo: isVideoUrl(url),
        removableType: 'competitor',
      });
    });

    (activeSku.logo_urls || []).forEach((url, idx) => {
      entries.push({
        id: `logo_${idx}_${url}`,
        folder: 'logos',
        folderLabel: 'logos/',
        url,
        label: `Logo / 贴图 #${idx + 1}`,
        isVideo: false,
        removableType: 'logo',
      });
    });

    (activeSku.extra_videos || []).forEach((url, idx) => {
      entries.push({
        id: `extvid_${idx}_${url}`,
        folder: 'videos',
        folderLabel: 'videos/',
        url,
        label: `产品实拍视频 #${idx + 1}`,
        isVideo: true,
        removableType: 'video',
      });
    });

    skuTasks.forEach((t) => {
      if (!t.output_url) return;
      const vid = t.task_type === 'video' || isVideoUrl(t.output_url);
      entries.push({
        id: `task_${t.id}`,
        folder: vid ? 'videos' : 'outputs',
        folderLabel: vid ? 'videos/' : 'outputs/',
        url: t.output_url,
        label: `${t.title} (${t.workflow_key.replace('wf_', '')})`,
        isVideo: vid,
        taskId: t.id,
        qaScore: t.qa_score,
      });
    });

    return entries;
  }, [activeSku, skuTasks]);

  const visibleEntries = useMemo(() => {
    if (mediaFilter === 'all') return folderEntries;
    return folderEntries.filter((e) => e.folder === mediaFilter);
  }, [folderEntries, mediaFilter]);

  const folderCounts = useMemo(() => {
    const counts: Record<FolderFilter, number> = {
      all: folderEntries.length,
      sources: 0,
      competitors: 0,
      outputs: 0,
      videos: 0,
      logos: 0,
    };
    for (const item of folderEntries) {
      counts[item.folder] += 1;
    }
    return counts;
  }, [folderEntries]);

  const countFilesForSku = (sku: SkuProject) => {
    const generatedCount = tasks.filter(
      (t) => t.sku_id === sku.id && Boolean(t.output_url)
    ).length;
    return (
      (sku.source_images?.length || 0) +
      (sku.competitor_images?.length || 0) +
      (sku.logo_urls?.length || 0) +
      (sku.extra_videos?.length || 0) +
      generatedCount
    );
  };

  const patchDraft = (partial: Partial<ProfileDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...partial } : prev));
    setIsDirty(true);
  };

  const handleSaveProfile = async () => {
    if (!activeSku || !draft) return;
    setSaving(true);
    try {
      const updated = await updateSkuProfile(activeSku.id, {
        sku_code: draft.sku_code.trim() || activeSku.sku_code,
        product_name: draft.product_name.trim() || activeSku.product_name,
        model_number: draft.model_number.trim(),
        category: draft.category.trim(),
        supplier_url: draft.supplier_url.trim(),
        notes: draft.notes.trim(),
        selling_points: draft.selling_points_text
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        variants: draft.variants,
      });
      if (updated) {
        setDraft(skuToDraft(updated));
        setIsDirty(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleAddVariant = () => {
    if (!draft) return;
    const nextIdx = draft.variants.length + 1;
    const nextVariant: ProductVariant = {
      id: `var_${Date.now().toString(36)}_${nextIdx}`,
      model_no: `${draft.model_number || draft.sku_code}-V${nextIdx}`,
      spec: '标准规格',
      color_name: '默认色',
      color_hex: '#E5A93C',
      price: '',
      notes: '',
    };
    patchDraft({ variants: [...draft.variants, nextVariant] });
  };

  const handleUpdateVariant = (
    id: string,
    patch: Partial<Omit<ProductVariant, 'id'>>
  ) => {
    if (!draft) return;
    patchDraft({
      variants: draft.variants.map((v) => (v.id === id ? { ...v, ...patch } : v)),
    });
  };

  const handleRemoveVariant = (id: string) => {
    if (!draft) return;
    patchDraft({ variants: draft.variants.filter((v) => v.id !== id) });
  };

  const handleUploadFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    e.target.value = '';
    if (!files || !activeSku) return;

    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const isImg = file.type.startsWith('image/') && file.type !== 'image/svg+xml';
        const isVid = file.type.startsWith('video/');
        if (uploadTarget === 'video' && !isVid && !isImg) {
          setNotice({ type: 'error', text: '视频目录仅支持 MP4 / WebM 视频文件' });
          continue;
        }
        if (uploadTarget !== 'video' && !isImg) {
          setNotice({
            type: 'error',
            text: '图片目录请上传 PNG / JPG / WEBP 格式文件',
          });
          continue;
        }
        const dataUrl = await readFileAsDataUrl(file);
        await uploadSkuFolderMedia(
          activeSku.id,
          uploadTarget,
          dataUrl,
          file.name.replace(/\.[^.]+$/, '')
        );
      }
    } finally {
      setUploading(false);
    }
  };

  const handleExportDossier = () => {
    if (!activeSku) return;
    const dossier = {
      folder_path: activeSku.folder_path || `products/${activeSku.sku_code}`,
      sku_code: activeSku.sku_code,
      product_name: activeSku.product_name,
      model_number: activeSku.model_number,
      category: activeSku.category,
      supplier_url: activeSku.supplier_url,
      brand: activeBrand?.name,
      target_lang: activeSku.target_lang,
      selling_points: activeSku.selling_points,
      notes: activeSku.notes,
      variants: activeSku.variants || [],
      files: {
        sources: activeSku.source_images,
        competitors: activeSku.competitor_images,
        logos: activeSku.logo_urls || [],
        extra_videos: activeSku.extra_videos || [],
        ai_outputs: skuTasks
          .filter((t) => Boolean(t.output_url))
          .map((t) => ({
            slot: t.slot_index,
            title: t.title,
            type: t.task_type,
            qa_score: t.qa_score,
            url: t.output_url,
            overlay_title: t.prompt_payload.overlay_copy_title,
            overlay_sub: t.prompt_payload.overlay_copy_sub,
          })),
      },
    };
    const blob = new Blob([JSON.stringify(dossier, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeSku.sku_code}_dossier.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto grid w-full max-w-7xl grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left Product Folder Tree */}
      <aside className="flex flex-col rounded-2xl border border-white/[0.08] bg-[#11131A] lg:col-span-3">
        <div className="border-b border-white/[0.07] p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#F3F4F6]">
              产品自动目录树
            </span>
            <button
              type="button"
              onClick={() => setNewSkuModalOpen(true)}
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#181B24] px-2 py-1 text-[11px] text-[#E5A93C] hover:border-[#E5A93C]/50"
            >
              <Plus className="h-3 w-3" />
              新建产品
            </button>
          </div>

          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7280]" />
            <input
              type="text"
              value={folderQuery}
              onChange={(e) => setFolderQuery(e.target.value)}
              placeholder="搜 SKU / 型号 / 颜色..."
              className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] py-1.5 pl-8 pr-2.5 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>
        </div>

        <div className="max-h-[70vh] space-y-1 overflow-y-auto p-2.5">
          {filteredSkus.map((sku) => {
            const active = activeSku?.id === sku.id;
            const variantCount = sku.variants?.length || 0;
            const fileCount = countFilesForSku(sku);
            return (
              <button
                key={sku.id}
                type="button"
                onClick={() => setSelectedSkuId(sku.id)}
                className={`w-full rounded-xl border p-2.5 text-left transition-colors ${
                  active
                    ? 'border-[#E5A93C] bg-[#E5A93C]/10'
                    : 'border-transparent bg-transparent hover:border-white/[0.08] hover:bg-white/[0.02]'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {active ? (
                    <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-[#E5A93C]" />
                  ) : (
                    <Folder className="mt-0.5 h-4 w-4 shrink-0 text-[#7C8496]" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono-tabular text-xs font-semibold text-[#F3F4F6]">
                      {sku.sku_code}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[#9CA3AF]">
                      {sku.product_name}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 font-mono-tabular text-[10px] text-[#6B7280]">
                      <span>{sku.model_number || '未设型号'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{variantCount} 规格</span>
                      <span aria-hidden="true">·</span>
                      <span>{fileCount} 文件</span>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Right Product Directory Workspace */}
      <div className="space-y-5 lg:col-span-9">
        {!activeSku || !draft ? (
          <div className="flex h-72 flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.1] bg-[#11131A] text-center">
            <FolderOpen className="h-7 w-7 text-[#E5A93C]" />
            <p className="mt-3 text-sm font-medium text-[#F3F4F6]">
              尚未选择或创建产品目录
            </p>
            <button
              type="button"
              onClick={() => setNewSkuModalOpen(true)}
              className="mt-3 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#090A0D]"
            >
              创建首个 SKU 产品目录
            </button>
          </div>
        ) : (
          <>
            {/* Directory Breadcrumb & Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#11131A] px-5 py-3.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 font-mono-tabular text-xs text-[#7C8496]">
                  <FolderOpen className="h-3.5 w-3.5 text-[#E5A93C]" />
                  <span>{activeSku.folder_path || `products/${activeSku.sku_code}`}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#D1D5DB]">{activeBrand?.name || '默认品牌'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#E5A93C]">
                    {activeLocale.nameZh} ({activeLocale.direction.toUpperCase()})
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2 text-sm font-semibold text-[#F3F4F6]">
                  <span className="truncate">{draft.product_name}</span>
                  {isDirty && (
                    <span className="text-[11px] font-normal text-[#E5A93C]">
                      · 档案有未保存改动
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openCanvasForSku(activeSku.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs text-[#D1D5DB] hover:border-white/25 hover:text-white"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  打开节点画布
                </button>
                <button
                  type="button"
                  onClick={handleExportDossier}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs text-[#D1D5DB] hover:border-white/25 hover:text-white"
                >
                  <FileJson className="h-3.5 w-3.5" />
                  导出档案 JSON
                </button>
                <button
                  type="button"
                  disabled={saving || !isDirty}
                  onClick={() => void handleSaveProfile()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存资料修改
                </button>
              </div>
            </div>

            {/* Panel A: Product Dossier & Variants (Model / Spec / Color) */}
            <section className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5">
              <div className="mb-4 flex items-center justify-between border-b border-white/[0.06] pb-3">
                <h2 className="text-xs font-semibold text-[#F3F4F6]">
                  产品档案资料（dossier.json 自动落盘同步）
                </h2>
                <span className="font-mono-tabular text-[11px] text-[#7C8496]">
                  子目录：sources / competitors / outputs / videos / logos
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label
                    htmlFor="product-sku-code"
                    className="mb-1 block text-[11px] text-[#9CA3AF]"
                  >
                    SKU 编号
                  </label>
                  <input
                    id="product-sku-code"
                    type="text"
                    value={draft.sku_code}
                    onChange={(e) => patchDraft({ sku_code: e.target.value })}
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 font-mono-tabular text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="product-model-number"
                    className="mb-1 block text-[11px] text-[#9CA3AF]"
                  >
                    产品型号（Model No.）
                  </label>
                  <input
                    id="product-model-number"
                    type="text"
                    value={draft.model_number}
                    onChange={(e) => patchDraft({ model_number: e.target.value })}
                    placeholder="例如：AUR-G42-PRO"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 font-mono-tabular text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="product-category"
                    className="mb-1 block text-[11px] text-[#9CA3AF]"
                  >
                    类目归属
                  </label>
                  <input
                    id="product-category"
                    type="text"
                    value={draft.category}
                    onChange={(e) => patchDraft({ category: e.target.value })}
                    placeholder="例如：精品咖啡器具"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="product-supplier-url"
                    className="mb-1 block text-[11px] text-[#9CA3AF]"
                  >
                    货源 / 供应链链接
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      id="product-supplier-url"
                      type="text"
                      value={draft.supplier_url}
                      onChange={(e) => patchDraft({ supplier_url: e.target.value })}
                      placeholder="https://..."
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 font-mono-tabular text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                    {/^https?:\/\//i.test(draft.supplier_url) && (
                      <a
                        href={draft.supplier_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-lg border border-white/[0.1] bg-[#090A0D] p-1.5 text-[#7C8496] hover:text-white"
                        title="访问货源链接"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="product-name"
                    className="mb-1 block text-[11px] text-[#9CA3AF]"
                  >
                    商品名称
                  </label>
                  <input
                    id="product-name"
                    type="text"
                    value={draft.product_name}
                    onChange={(e) => patchDraft({ product_name: e.target.value })}
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="product-selling-points"
                    className="mb-1 block text-[11px] text-[#9CA3AF]"
                  >
                    核心卖点（逗号分隔）
                  </label>
                  <input
                    id="product-selling-points"
                    type="text"
                    value={draft.selling_points_text}
                    onChange={(e) =>
                      patchDraft({ selling_points_text: e.target.value })
                    }
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2 lg:col-span-4">
                  <label
                    htmlFor="product-notes"
                    className="mb-1 block text-[11px] text-[#9CA3AF]"
                  >
                    产品备注与拍摄注意事项
                  </label>
                  <textarea
                    id="product-notes"
                    rows={2}
                    value={draft.notes}
                    onChange={(e) => patchDraft({ notes: e.target.value })}
                    placeholder="记录包装配件、材质工艺、竞品规避点或认证标示..."
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-1.5 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
              </div>

              {/* Variants Table: Model / Spec / Color Swatch / Price */}
              <div className="mt-5 border-t border-white/[0.06] pt-4">
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="text-xs font-medium text-[#D1D5DB]">
                    型号 / 规格 / 颜色变体清单 ({draft.variants.length})
                  </div>
                  <button
                    type="button"
                    onClick={handleAddVariant}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-2.5 py-1 text-[11px] text-[#E5A93C] hover:border-[#E5A93C]/50"
                  >
                    <Plus className="h-3 w-3" />
                    添加规格/颜色
                  </button>
                </div>

                {draft.variants.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/[0.09] bg-[#090A0D] py-5 text-center text-xs text-[#6B7280]">
                    暂无细分规格，点击右上角「添加规格/颜色」记录不同型号、容量与色卡
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#090A0D]">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-white/[0.07] bg-[#141720] text-[11px] text-[#8B92A1]">
                          <th className="px-3 py-2 font-medium">型号编码</th>
                          <th className="px-3 py-2 font-medium">规格尺寸/参数</th>
                          <th className="px-3 py-2 font-medium">配色名称与色卡</th>
                          <th className="px-3 py-2 font-medium">参考售价</th>
                          <th className="w-10 px-2 py-2 text-right font-medium">删</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {draft.variants.map((v) => (
                          <tr key={v.id}>
                            <td className="px-2.5 py-2">
                              <input
                                type="text"
                                value={v.model_no}
                                onChange={(e) =>
                                  handleUpdateVariant(v.id, {
                                    model_no: e.target.value,
                                  })
                                }
                                className="w-32 rounded border border-white/[0.08] bg-[#11131A] px-2 py-1 font-mono-tabular text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                              />
                            </td>
                            <td className="px-2.5 py-2">
                              <input
                                type="text"
                                value={v.spec}
                                onChange={(e) =>
                                  handleUpdateVariant(v.id, { spec: e.target.value })
                                }
                                className="w-full min-w-[150px] rounded border border-white/[0.08] bg-[#11131A] px-2 py-1 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                              />
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="color"
                                  value={v.color_hex || '#1E2026'}
                                  onChange={(e) =>
                                    handleUpdateVariant(v.id, {
                                      color_hex: e.target.value,
                                    })
                                  }
                                  className="h-6 w-7 shrink-0 cursor-pointer rounded border border-white/15 bg-transparent p-0"
                                />
                                <input
                                  type="text"
                                  value={v.color_name}
                                  onChange={(e) =>
                                    handleUpdateVariant(v.id, {
                                      color_name: e.target.value,
                                    })
                                  }
                                  className="w-24 rounded border border-white/[0.08] bg-[#11131A] px-2 py-1 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                                />
                              </div>
                            </td>
                            <td className="px-2.5 py-2">
                              <input
                                type="text"
                                value={v.price || ''}
                                onChange={(e) =>
                                  handleUpdateVariant(v.id, { price: e.target.value })
                                }
                                placeholder="$49.90"
                                className="w-24 rounded border border-white/[0.08] bg-[#11131A] px-2 py-1 font-mono-tabular text-[11px] text-[#E5A93C] focus:border-[#E5A93C] focus:outline-none"
                              />
                            </td>
                            <td className="px-2 py-2 text-right">
                              <button
                                type="button"
                                onClick={() => handleRemoveVariant(v.id)}
                                className="rounded p-1 text-[#6B7280] hover:text-[#FCA5A5]"
                                title="删除规格行"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>

            {/* Panel B: Categorized Folder Media Browser & Upload */}
            <section className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3.5">
                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#090A0D] p-1">
                  {(
                    [
                      { id: 'all', label: `全部 (${folderCounts.all})` },
                      { id: 'sources', label: `货源原图 (${folderCounts.sources})` },
                      {
                        id: 'competitors',
                        label: `竞品参考 (${folderCounts.competitors})`,
                      },
                      { id: 'outputs', label: `AI 产出 (${folderCounts.outputs})` },
                      { id: 'videos', label: `视频 (${folderCounts.videos})` },
                      { id: 'logos', label: `Logo 贴图 (${folderCounts.logos})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setMediaFilter(tab.id)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                        mediaFilter === tab.id
                          ? 'bg-[#1F2430] text-[#F3F4F6]'
                          : 'text-[#7C8496] hover:text-[#D1D5DB]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Upload into Sub-folder */}
                <div className="flex items-center gap-2">
                  <select
                    value={uploadTarget}
                    onChange={(e) => setUploadTarget(e.target.value as UploadSubfolder)}
                    className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
                  >
                    <option value="source">上传至 sources/（货源图）</option>
                    <option value="competitor">上传至 competitors/（竞品图）</option>
                    <option value="logo">上传至 logos/（Logo/贴图）</option>
                    <option value="video">上传至 videos/（产品视频）</option>
                  </select>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={
                      uploadTarget === 'video'
                        ? 'video/mp4,video/webm'
                        : 'image/png,image/jpeg,image/webp,image/gif'
                    }
                    onChange={(e) => void handleUploadFiles(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-1.5 text-[11px] font-semibold text-[#090A0D] whitespace-nowrap hover:bg-[#EEB854] disabled:opacity-50"
                  >
                    {uploading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                    {uploading ? '写入目录中...' : '上传文件入库'}
                  </button>
                </div>
              </div>

              {visibleEntries.length === 0 ? (
                <div className="mt-4 flex h-44 flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#090A0D] text-center text-xs text-[#6B7280]">
                  <ImageIcon className="h-6 w-6 opacity-50" />
                  <p className="mt-2">当前子目录暂无文件</p>
                  <p className="mt-0.5 text-[11px]">
                    可通过右上角直接上传本地图片、Logo 或视频，AI 渲染产出也会自动归档到此目录
                  </p>
                </div>
              ) : (
                <div className="mt-4 grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4">
                  {visibleEntries.map((item) => (
                    <div
                      key={item.id}
                      className="group overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]"
                    >
                      <div className="relative aspect-square overflow-hidden bg-[#0D0F14]">
                        <SafeImage
                          src={item.url}
                          alt={item.label}
                          videoControls={item.isVideo}
                        />
                        <div className="pointer-events-none absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#E5E7EB]">
                          {item.isVideo ? (
                            <span className="inline-flex items-center gap-1">
                              <Film className="h-2.5 w-2.5 text-[#818CF8]" />
                              {item.folderLabel}
                            </span>
                          ) : (
                            item.folderLabel
                          )}
                        </div>

                        <div className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                          <a
                            href={item.url}
                            download={`${activeSku.sku_code}_${item.folder}`}
                            className="rounded bg-black/80 p-1 text-white hover:bg-[#E5A93C] hover:text-[#090A0D]"
                            title="下载原文件"
                          >
                            <Download className="h-3 w-3" />
                          </a>
                          {item.removableType && (
                            <button
                              type="button"
                              onClick={() =>
                                void removeSkuFolderMedia(
                                  activeSku.id,
                                  item.removableType!,
                                  item.url
                                )
                              }
                              className="rounded bg-black/80 p-1 text-white hover:bg-[#EF4444]"
                              title="从文件夹移除"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 p-2.5">
                        <div className="min-w-0">
                          <div className="truncate text-[11px] font-medium text-[#F3F4F6]">
                            {item.label}
                          </div>
                          {item.qaScore !== undefined && item.qaScore !== null && (
                            <div className="mt-0.5 font-mono-tabular text-[10px] text-[#86EFAC]">
                              QA {item.qaScore.toFixed(1)} 分
                            </div>
                          )}
                        </div>
                        {item.taskId && !item.isVideo && (
                          <button
                            type="button"
                            onClick={() => openStudioForTask(item.taskId!)}
                            className="inline-flex shrink-0 items-center gap-1 rounded bg-[#E5A93C]/15 px-2 py-1 text-[10px] font-medium text-[#E5A93C] hover:bg-[#E5A93C]/25"
                          >
                            <Sparkles className="h-2.5 w-2.5" />
                            精修
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
