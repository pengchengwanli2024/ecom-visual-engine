import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Download,
  ExternalLink,
  FileJson,
  Film,
  Folder,
  FolderOpen,
  GitBranch,
  Grid3X3,
  Image as ImageIcon,
  Loader2,
  PackageCheck,
  Plus,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { getLanguageConfig } from '../constants/localization';
import { RENDER_HISTORY_ARTIFACT } from '../constants/models';
import {
  downloadSkuZip, EXTERNAL_MEDIA_PROVIDER_LABEL, fetchListingArtifacts, importExternalMedia,
  type DeliveryProfileId, type ExternalMediaProvider, type MediaReviewTarget,
} from '../api/client';
import { sliceGridImage } from '../api/creative';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  MediaReview,
  ProductVariant,
  ReferenceBoardRule,
  RenderTask,
  SkuArtifact,
  SkuProject,
} from '../types/workbench';
import { ArtifactVideoDialog } from './ArtifactVideoDialog';
import { MediaReviewDialog } from './MediaReviewDialog';
import { ProductCompositeDialog } from './ProductCompositeDialog';
import { SafeImage } from './SafeImage';
import { VideoStoryboardPanel } from './VideoStoryboardPanel';

type FolderFilter = 'all' | 'sources' | 'competitors' | 'outputs' | 'videos' | 'logos' | 'history';
type UploadSubfolder = 'source' | 'competitor' | 'logo' | 'video' | 'external';

interface FolderMediaEntry {
  id: string;
  folder: Exclude<FolderFilter, 'all'>;
  folderLabel: string;
  url: string;
  label: string;
  isVideo: boolean;
  removableType?: Exclude<UploadSubfolder, 'external'>;
  taskId?: string;
  supportsVideoFrame?: boolean;
  sourceChanged?: boolean;
  reviewTarget?: MediaReviewTarget;
  mediaReview?: MediaReview | null;
  archivedAt?: string;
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

const REFERENCE_ROLE_OPTIONS: Array<{
  value: ReferenceBoardRule['role'];
  label: string;
}> = [
  { value: 'subject_lock', label: '主商品几何锁真' },
  { value: 'lighting_palette', label: '布光与色温参考' },
  { value: 'layout_reference', label: '构图版式参考' },
  { value: 'selling_point', label: '卖点视觉参考' },
];

function buildDefaultReferenceRules(sku: SkuProject): ReferenceBoardRule[] {
  const rules: ReferenceBoardRule[] = [];
  const sourceList =
    sku.source_images && sku.source_images.length > 0
      ? sku.source_images
      : sku.cutout_image_url
      ? [sku.cutout_image_url]
      : [];
  sourceList.slice(0, 6).forEach((url, idx) => {
    rules.push({
      url,
      role: idx === 0 ? 'subject_lock' : 'selling_point',
      attach_when:
        idx === 0
          ? '所有 AI 生图、场景合成与视频首帧必挂，严格锁定外观比例与材质'
          : '细节特写与多角度卖点出图时挂载参考',
      never_use_for: '禁止随意变形、替换结构或改变原商品硬件接口',
    });
  });
  (sku.competitor_images || []).slice(0, 6).forEach((url) => {
    rules.push({
      url,
      role: 'layout_reference',
      attach_when: '仅用于景别构图、光线氛围与留白节奏参考',
      never_use_for: '严禁抄袭原图竞品文案、价格、水印与品牌 Logo',
    });
  });
  return rules;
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
    currentUser,
    mediaReviewVersions,
    sseConnectionVersion,
    invalidateMediaReviews,
    fetchState,
    setSelectedSkuId,
    openCanvasForSku,
    openStudioForTask,
    openListingModal,
    setNewSkuModalOpen,
    updateSkuProfile,
    uploadSkuFolderMedia,
    removeSkuFolderMedia,
    setNotice,
  } = useWorkbenchStore();

  const [folderQuery, setFolderQuery] = useState('');
  const [mediaFilter, setMediaFilter] = useState<FolderFilter>('all');
  const [uploadTarget, setUploadTarget] = useState<UploadSubfolder>('source');
  const [deliveryProfile, setDeliveryProfile] = useState<DeliveryProfileId | ''>('');
  const [exportingDelivery, setExportingDelivery] = useState(false);
  const [provider, setProvider] = useState<ExternalMediaProvider>('imagegen');
  const [archive, setArchive] = useState<{ skuId: string; rows: SkuArtifact[]; revision?: string; failed?: boolean } | null>(null);
  const [reviewTarget, setReviewTarget] = useState<MediaReviewTarget | null>(null);
  const [compositeFor, setCompositeFor] = useState<{ skuId: string; sourceRef: string } | null>(null);
  const [videoFrame, setVideoFrame] = useState<{ artifact: MediaReviewTarget; imageUrl: string; reviewId: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [refRules, setRefRules] = useState<ReferenceBoardRule[]>([]);
  const [refRulesDirty, setRefRulesDirty] = useState(false);
  const [savingRefRules, setSavingRefRules] = useState(false);
  const [slicingItemId, setSlicingItemId] = useState<string | null>(null);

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
  const activeSkuId = activeSku?.id;
  const activeSourcePath = activeSku?.source_images[0]?.split('?')[0];
  const [draftFor, setDraftFor] = useState<string | null>(null);
  if (activeSku && draftFor !== activeSku.id) {
    setDraftFor(activeSku.id);
    setDraft(skuToDraft(activeSku));
    setIsDirty(false);
    setRefRules((activeSku.reference_rules || []).map((rule) => ({ ...rule })));
    setRefRulesDirty(false);
  }

  useEffect(() => {
    if (!activeSku) {
      setDraft(null);
      setIsDirty(false);
      setRefRules([]);
      setRefRulesDirty(false);
      return;
    }
    if (selectedSkuId !== activeSku.id) {
      setSelectedSkuId(activeSku.id);
    }
    setDraft(skuToDraft(activeSku));
    setIsDirty(false);
    setRefRules((activeSku.reference_rules || []).map((rule) => ({ ...rule })));
    setRefRulesDirty(false);
  }, [activeSku?.id, activeSku?.created_at, activeSku?.folder_path]);

  const skuTasks = useMemo<RenderTask[]>(() => {
    if (!activeSku) return [];
    return tasks
      .filter((t) => t.sku_id === activeSku.id)
      .sort((a, b) => a.slot_index - b.slot_index);
  }, [tasks, activeSku?.id]);
  const pausedVideos = skuTasks.filter((task) => task.task_type === 'video' && task.status === 'PAUSED_FOR_APPROVAL');
  const externalVideoRevision = skuTasks
    .filter((task) => task.video_check?.origin === 'external_upload')
    .map((task) => task.updated_at).join(',');
  const archiveRevision = JSON.stringify([
    activeSkuId, activeSourcePath, activeSku?.canvas_revision, externalVideoRevision,
    sseConnectionVersion, mediaReviewVersions[activeSkuId ?? ''],
  ]);
  const archiveCurrent = archive?.revision === archiveRevision && !archive.failed;
  let frameBlockedReason = '';
  if (videoFrame && videoFrame.artifact.skuId === activeSkuId) {
    if (!archiveCurrent) {
      frameBlockedReason = archive?.failed ? '无法读取最新素材审校。' : '正在核对最新素材审校…';
    } else {
      const latest = archive.rows.find((artifact) => artifact.id === videoFrame.artifact.id);
      if (latest?.source_current === false) {
        frameBlockedReason = latest.artifact_type === 'product_composite'
          ? '货源原图已变更，请重新合成并审校。'
          : '货源原图已变更，请按新原图重新审校。';
      } else if (latest?.media_review?.status === 'REJECTED') {
        frameBlockedReason = '素材已被退回，当前首帧审批已失效。';
      } else if (latest?.media_review?.status !== 'APPROVED' || latest.media_review.id !== videoFrame.reviewId) {
        frameBlockedReason = '素材审校已更新，请重新选择首帧。';
      }
    }
  }
  useEffect(() => {
    if (!activeSkuId) return;
    const controller = new AbortController();
    void fetchListingArtifacts(activeSkuId, controller.signal).then((rows) => {
      if (!controller.signal.aborted) setArchive({ skuId: activeSkuId, revision: archiveRevision, rows });
    }).catch((error: Error) => {
      if (controller.signal.aborted) return;
      setArchive((previous) => ({
        skuId: activeSkuId, revision: archiveRevision, failed: true,
        rows: previous?.skuId === activeSkuId ? previous.rows : [],
      }));
      setNotice({ type: 'error', text: error.message });
    });
    return () => controller.abort();
  }, [activeSkuId, archiveRevision, setNotice]);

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
        folderLabel: '货源原图',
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
        folderLabel: '竞品参考',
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
        folderLabel: 'Logo 贴图',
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
        folderLabel: '产品视频',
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
        folderLabel: vid ? '视频成片' : 'AI 产出',
        url: t.output_url,
        label: `${t.title} (${t.video_check?.provider
          ? EXTERNAL_MEDIA_PROVIDER_LABEL[t.video_check.provider]
          : t.workflow_key.replace('wf_', '')})`,
        isVideo: vid,
        taskId: t.id,
        reviewTarget: t.status === 'COMPLETED' && (
          vid ? t.video_check?.status === 'DECODED' : t.image_check?.status === 'PASSED'
        ) ? { skuId: activeSku.id, kind: 'task', id: t.id, label: t.title } : undefined,
        mediaReview: t.media_review,
        qaScore: t.qa_score,
      });
    });
    if (archive?.skuId === activeSku.id) {
      archive.rows.forEach((artifact) => {
        const historical = artifact.artifact_type === RENDER_HISTORY_ARTIFACT;
        const video = artifact.artifact_type === 'external_video'
          || (historical && (artifact.metadata.task_type === 'video' || isVideoUrl(artifact.url)));
        const composite = artifact.artifact_type === 'product_composite';
        const providerLabel = composite ? artifact.metadata.background_provider : artifact.metadata.provider;
        const origin = typeof providerLabel === 'string' && Object.hasOwn(EXTERNAL_MEDIA_PROVIDER_LABEL, providerLabel)
          ? EXTERNAL_MEDIA_PROVIDER_LABEL[providerLabel as ExternalMediaProvider] : null;
        entries.push({
          id: `artifact_${artifact.id}`,
          folder: historical ? 'history' : video ? 'videos' : 'outputs',
          folderLabel: historical ? '历史素材' : composite
            ? origin ? `合成 · ${origin} 背景` : '场景合成'
            : origin || '精修成品',
          label: artifact.label,
          url: artifact.url,
          isVideo: video,
          supportsVideoFrame: composite || artifact.artifact_type === 'external_image',
          sourceChanged: artifact.source_current === false,
          mediaReview: artifact.media_review,
          archivedAt: historical ? artifact.created_at : undefined,
          reviewTarget: historical
            ? undefined : { skuId: activeSku.id, kind: 'artifact', id: artifact.id, label: artifact.label },
        });
      });
    }

    return entries;
  }, [activeSku, skuTasks, archive]);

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
      history: 0,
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

  const handleAutoPopulateRefRules = () => {
    if (!activeSku) return;
    const generated = buildDefaultReferenceRules(activeSku);
    const existingUrls = new Set(refRules.map((r) => r.url));
    const additions = generated.filter((r) => !existingUrls.has(r.url));
    if (additions.length === 0 && refRules.length === 0) {
      setRefRules([
        {
          url: `sku://${activeSku.sku_code}/hero-ref`,
          role: 'subject_lock',
          attach_when: '所有 AI 生图与精修出图时作为主体结构锚点',
          never_use_for: '严禁抄袭竞品文案、价格标与无关水印',
        },
      ]);
      setRefRulesDirty(true);
      return;
    }
    if (additions.length > 0) {
      setRefRules([...refRules, ...additions]);
      setRefRulesDirty(true);
    } else {
      setNotice({ type: 'info', text: '当前所有货源原图与竞品图均已建立参考规则契约' });
    }
  };

  const handleAddEmptyRefRule = () => {
    const candidateUrl =
      activeSku?.source_images?.[0] ||
      activeSku?.competitor_images?.[0] ||
      `sku://${activeSku?.sku_code || 'default'}/ref-${refRules.length + 1}`;
    setRefRules([
      ...refRules,
      {
        url: candidateUrl,
        role: 'lighting_palette',
        attach_when: '主图与场景图生成时参考色温与高光层次',
        never_use_for: '严禁复刻原图文字、商标与价格标签',
      },
    ]);
    setRefRulesDirty(true);
  };

  const handlePatchRefRule = (
    idx: number,
    patch: Partial<ReferenceBoardRule>
  ) => {
    setRefRules((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item))
    );
    setRefRulesDirty(true);
  };

  const handleRemoveRefRule = (idx: number) => {
    setRefRules((prev) => prev.filter((_, i) => i !== idx));
    setRefRulesDirty(true);
  };

  const handleSaveRefRules = async () => {
    if (!activeSku) return;
    setSavingRefRules(true);
    try {
      const sanitized: ReferenceBoardRule[] = refRules
        .map((rule): ReferenceBoardRule => ({
          url: rule.url.trim(),
          role: rule.role || 'layout_reference',
          attach_when: rule.attach_when.trim(),
          never_use_for: rule.never_use_for.trim(),
        }))
        .filter((rule) => Boolean(rule.url));
      const updated = await updateSkuProfile(activeSku.id, {
        reference_rules: sanitized,
      });
      if (updated) {
        setRefRules((updated.reference_rules || sanitized).map((r) => ({ ...r })));
        setRefRulesDirty(false);
        setNotice({
          type: 'info',
          text: `已保存 ${sanitized.length} 条参考规则板契约，AI 副驾驶 @参考规则板 已同步生效。`,
        });
      }
    } finally {
      setSavingRefRules(false);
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
    const files = Array.from(e.currentTarget.files ?? []);
    e.target.value = '';
    if (!files.length || !activeSku) return;

    setUploading(true);
    try {
      if (uploadTarget === 'external') {
        for (const file of files) {
          const artifact = await importExternalMedia(activeSku.id, file, provider);
          setArchive((previous) => ({
            ...(previous?.skuId === activeSku.id ? previous : {}),
            skuId: activeSku.id,
            rows: [artifact, ...(previous?.skuId === activeSku.id ? previous.rows.filter((row) => row.id !== artifact.id) : [])],
          }));
        }
        setMediaFilter('all');
        setNotice({ type: 'info', text: '外部素材已归档，等待人工审校' });
        return;
      }
      for (const file of files) {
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
    } catch (failure) {
      setNotice({ type: 'error', text: (failure as Error).message });
    } finally {
      setUploading(false);
    }
  };

  const handleExportDelivery = async () => {
    if (!activeSku || exportingDelivery) return;
    setExportingDelivery(true);
    try {
      await downloadSkuZip(activeSku.id, activeSku.sku_code, 'delivery', deliveryProfile || undefined);
      setNotice({ type: 'info', text: '正式交付包已导出' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : '正式交付包导出失败' });
    } finally {
      setExportingDelivery(false);
    }
  };

  const handleSliceMediaCard = async (item: FolderMediaEntry) => {
    if (!activeSku || item.isVideo || slicingItemId) return;
    setSlicingItemId(item.id);
    try {
      const result = await sliceGridImage({
        image_url: item.url,
        rows: 3,
        cols: 3,
        sku_id: activeSku.id,
        save_to_folder: 'output',
      });
      await fetchState();
      invalidateMediaReviews([activeSku.id]);
      setMediaFilter('outputs');
      setNotice({
        type: 'info',
        text: `九宫格切分完成：已切出 ${result.total} 张独立单图并归档至「AI 产出」目录`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '九宫格切分失败',
      });
    } finally {
      setSlicingItemId(null);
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
                  onClick={() => openListingModal(activeSku.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs text-[#D1D5DB] hover:border-[#E5A93C]/50 hover:text-white"
                >
                  <PackageCheck className="h-3.5 w-3.5 text-[#E5A93C]" />
                  发起上架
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
                  产品档案资料（自动同步保存）
                </h2>
                <span className="text-[11px] text-[#7C8496]">
                  自动归类：货源原图 · 竞品参考 · AI 产出 · 视频 · Logo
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
                      { id: 'history', label: `历史素材 (${folderCounts.history})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={mediaFilter === tab.id}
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
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex max-w-full flex-wrap items-end gap-2">
                    <div className="min-w-0">
                      <label htmlFor="sku-delivery-profile" className="mb-1 block text-[10px] text-[#9CA3AF]">交付规格</label>
                      <select
                        id="sku-delivery-profile"
                        value={deliveryProfile}
                        disabled={exportingDelivery}
                        aria-describedby={deliveryProfile === 'amazon_images' ? 'amazon-delivery-help' : undefined}
                        onChange={(event) => setDeliveryProfile(event.target.value as DeliveryProfileId | '')}
                        className="h-8 max-w-full rounded-lg border border-white/10 bg-[#090A0D] px-2 text-[11px] text-[#D1D5DB] focus-visible:border-[#E5A93C]"
                      >
                        <option value="">通用 · 已审校素材</option>
                        <option value="amazon_images">Amazon 商品图</option>
                        <option value="ozon_images">Ozon 商品图 · 3:4</option>
                        <option value="tiktok_video">TikTok 竖版视频 · 9:16</option>
                      </select>
                    </div>
                    <button
                      type="button"
                      disabled={exportingDelivery}
                      onClick={() => void handleExportDelivery()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-[11px] text-[#F3F4F6] hover:bg-white/10 disabled:opacity-60"
                    >
                      {exportingDelivery && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                      {exportingDelivery ? '正在打包…' : '导出正式交付包'}
                    </button>
                  </div>
                  <select
                    value={uploadTarget}
                    aria-label="素材入库目录"
                    onChange={(e) => setUploadTarget(e.target.value as UploadSubfolder)}
                    className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
                  >
                    <option value="source">归类至：货源原图</option>
                    <option value="competitor">归类至：竞品参考</option>
                    <option value="logo">归类至：Logo / 贴图</option>
                    <option value="video">归类至：产品视频</option>
                    <option value="external">导入外部生成素材</option>
                  </select>
                  {uploadTarget === 'external' && (
                    <select aria-label="外部素材来源" value={provider}
                      onChange={(event) => setProvider(event.target.value as ExternalMediaProvider)}
                      className="rounded-lg border border-white/10 bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-[#D1D5DB]">
                      {Object.entries(EXTERNAL_MEDIA_PROVIDER_LABEL).map(([value, label]) =>
                        <option key={value} value={value}>{label}</option>)}
                    </select>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={
                      uploadTarget === 'video'
                        ? 'video/mp4,video/webm'
                        : uploadTarget === 'external'
                          ? 'image/png,image/jpeg,image/webp,video/mp4,video/webm'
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
                  {(currentUser?.role === 'editor' || currentUser?.role === 'admin') && activeSku.source_images[0] && (
                    <button type="button"
                      onClick={() => setCompositeFor({ skuId: activeSku.id, sourceRef: activeSku.source_images[0] })}
                      className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-[11px] text-[#F3F4F6] hover:bg-white/10">
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      合成商品场景
                    </button>
                  )}
                </div>
                {deliveryProfile === 'amazon_images' && (
                  <p id="amazon-delivery-help" className="mt-2 text-xs text-[#9CA3AF]">
                    主图上传前，请核对纯白背景、商品占比和类目要求。
                  </p>
                )}
              </div>

              {visibleEntries.length === 0 ? (
                <div className="mt-4 flex h-44 flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#090A0D] text-center text-xs text-[#6B7280]">
                  <ImageIcon className="h-6 w-6 opacity-50" />
                  <p className="mt-2">{mediaFilter === 'history' ? '暂无历史素材' : '当前子目录暂无文件'}</p>
                  <p className="mt-0.5 text-[11px]">
                    {mediaFilter === 'history' ? '重新策划或移除节点时，已有成品会保留在这里。'
                      : '可通过右上角直接上传本地图片、Logo 或视频，AI 渲染产出也会自动归档到此目录'}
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
                        <div
                          data-photo-scrim="true"
                          className="pointer-events-none absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#F3F4F6]"
                        >
                          {item.isVideo ? (
                            <span className="inline-flex items-center gap-1">
                              <Film className="h-2.5 w-2.5 text-[#A5B4FC]" />
                              {item.folderLabel}
                            </span>
                          ) : (
                            item.folderLabel
                          )}
                        </div>

                        <div
                          data-photo-scrim="true"
                          className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
                        >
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

                      <div className="flex flex-col gap-2 p-2.5">
                        <div className="min-w-0">
                          <div className="truncate text-[11px] font-medium text-[#F3F4F6]">
                            {item.label}
                          </div>
                          {item.reviewTarget && (
                            <div className="mt-0.5 text-[10px] text-[#D1D5DB]">
                            {item.sourceChanged ? '货源原图已变更' : item.mediaReview?.status === 'APPROVED' ? '审校通过'
                                : item.mediaReview?.status === 'REJECTED' ? '已退回' : '待审校'}
                            </div>
                          )}
                          {item.archivedAt && (
                            <div className="mt-0.5 text-[10px] text-[#9CA3AF]">
                              {item.mediaReview?.status === 'APPROVED' ? '历史审校通过'
                                : item.mediaReview?.status === 'REJECTED' ? '历史审校退回' : '归档时无审校'}
                              {' · '}<time dateTime={item.archivedAt}>{new Date(item.archivedAt).toLocaleDateString('zh-CN')}</time>
                            </div>
                          )}
                          {!item.reviewTarget && item.qaScore !== undefined && item.qaScore !== null && (
                            <div className="mt-0.5 font-mono-tabular text-[10px] text-[#86EFAC]">
                              QA {item.qaScore.toFixed(1)} 分
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!item.isVideo && (
                            <button
                              type="button"
                              disabled={Boolean(slicingItemId)}
                              onClick={() => void handleSliceMediaCard(item)}
                              title="将该图按 3×3 九宫格切分为 9 张独立单图并归档"
                              className="inline-flex shrink-0 items-center gap-1 rounded border border-white/10 bg-[#181B24] px-2 py-1 text-[10px] font-medium text-[#D1D5DB] hover:border-[#E5A93C]/60 hover:text-white disabled:opacity-50"
                            >
                              {slicingItemId === item.id ? (
                                <Loader2 className="h-2.5 w-2.5 animate-spin text-[#E5A93C]" />
                              ) : (
                                <Grid3X3 className="h-2.5 w-2.5 text-[#E5A93C]" />
                              )}
                              {slicingItemId === item.id ? '切分中…' : '切分 3×3'}
                            </button>
                          )}
                          {item.reviewTarget && (
                            <button type="button" onClick={() => setReviewTarget(item.reviewTarget!)}
                              className="shrink-0 rounded border border-white/10 px-2 py-1 text-[10px] text-[#D1D5DB] hover:text-white">
                              素材审校
                            </button>
                          )}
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
                      {item.supportsVideoFrame && !item.sourceChanged && item.mediaReview?.status === 'APPROVED' && item.reviewTarget
                        && pausedVideos.length > 0 && (currentUser?.role === 'admin' || currentUser?.role === 'editor') && (
                          <div className="px-2.5 pb-2.5">
                            <button type="button" disabled={!archiveCurrent}
                              onClick={() => {
                                if (item.reviewTarget && item.mediaReview?.id) {
                                  setVideoFrame({ artifact: item.reviewTarget, imageUrl: item.url, reviewId: item.mediaReview.id });
                                }
                              }}
                              className="min-h-8 w-full rounded border border-white/10 px-2 text-[11px] text-[#D1D5DB] hover:bg-white/10 hover:text-white disabled:opacity-50">
                              用作视频首帧
                            </button>
                          </div>
                        )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Panel C: Lovart-Style Rule-Annotated Reference Board */}
            <section
              data-testid="reference-rules-board"
              className="rounded-2xl border border-white/[0.08] bg-[#11131A] p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3.5">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#F3F4F6]">
                    <ShieldCheck className="h-4 w-4 text-[#E5A93C]" />
                    <span>参考规则板（Lovart 风格使用契约）</span>
                    <span className="rounded-full bg-[#E5A93C]/15 px-2 py-0.5 font-mono-tabular text-[10px] text-[#E5A93C]">
                      {refRules.length} 条契约
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#8B92A1]">
                    为每张货源图或竞品参考图声明「角色、何时挂载、严禁复制边界」，防止 AI 盲抄竞品文字与 Logo；保存后自动注入 AI 副驾驶 <span className="font-mono-tabular text-[#E5A93C]">@参考规则板</span>。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAutoPopulateRefRules}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-2.5 py-1.5 text-[11px] font-medium text-[#D1D5DB] hover:border-[#E5A93C]/60 hover:text-white"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[#E5A93C]" />
                    按素材自动建规
                  </button>
                  <button
                    type="button"
                    onClick={handleAddEmptyRefRule}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-2.5 py-1.5 text-[11px] font-medium text-[#D1D5DB] hover:border-[#E5A93C]/60 hover:text-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增规则
                  </button>
                  <button
                    type="button"
                    disabled={savingRefRules || !refRulesDirty}
                    onClick={() => void handleSaveRefRules()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-1.5 text-[11px] font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                  >
                    {savingRefRules ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    保存参考规则板
                  </button>
                </div>
              </div>

              {refRules.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-white/[0.1] bg-[#090A0D] px-4 py-6 text-center text-xs text-[#7C8496]">
                  尚未给当前 SKU 建立参考规则契约。点击右上角「按素材自动建规」即可一键为所有货源图/竞品图生成防侵权、防变形的使用规则。
                </div>
              ) : (
                <div className="mt-4 space-y-2.5">
                  {refRules.map((rule, idx) => (
                    <div
                      key={`${rule.url}_${idx}`}
                      className="grid grid-cols-1 gap-2.5 rounded-xl border border-white/[0.08] bg-[#090A0D] p-3 lg:grid-cols-12 lg:items-center"
                    >
                      <div className="flex items-center gap-2.5 lg:col-span-3">
                        <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-white/[0.1] bg-[#141720]">
                          {/^https?:\/\/|^\/|^data:image\//i.test(rule.url) ? (
                            <SafeImage
                              src={rule.url}
                              alt={rule.role}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[#7C8496]">
                              <ImageIcon className="h-4 w-4" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <label className="mb-1 block text-[10px] text-[#8B92A1]">
                            参考角色
                          </label>
                          <select
                            aria-label={`参考规则角色 ${idx + 1}`}
                            value={rule.role}
                            onChange={(e) =>
                              handlePatchRefRule(idx, {
                                role: e.target.value as ReferenceBoardRule['role'],
                              })
                            }
                            className="w-full rounded-lg border border-white/[0.1] bg-[#11131A] px-2 py-1 text-[11px] font-medium text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                          >
                            {REFERENCE_ROLE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="lg:col-span-4">
                        <label className="mb-1 block text-[10px] text-[#8B92A1]">
                          允许何时挂载（Attach When）
                        </label>
                        <input
                          type="text"
                          aria-label={`允许挂载场景 ${idx + 1}`}
                          value={rule.attach_when}
                          onChange={(e) =>
                            handlePatchRefRule(idx, { attach_when: e.target.value })
                          }
                          placeholder="例：所有生图任务必挂以锁真主体几何"
                          className="w-full rounded-lg border border-white/[0.1] bg-[#11131A] px-2.5 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                        />
                      </div>

                      <div className="lg:col-span-4">
                        <label className="mb-1 block text-[10px] font-medium text-rose-500">
                          严禁复制边界（Never Use For）
                        </label>
                        <input
                          type="text"
                          aria-label={`严禁复制边界 ${idx + 1}`}
                          value={rule.never_use_for}
                          onChange={(e) =>
                            handlePatchRefRule(idx, { never_use_for: e.target.value })
                          }
                          placeholder="例：严禁抄袭竞品价格、文案与商标"
                          className="w-full rounded-lg border border-rose-500/25 bg-[#11131A] px-2.5 py-1.5 text-[11px] text-[#F3F4F6] focus:border-rose-400 focus:outline-none"
                        />
                      </div>

                      <div className="flex justify-end lg:col-span-1">
                        <button
                          type="button"
                          onClick={() => handleRemoveRefRule(idx)}
                          title="删除该参考规则"
                          className="rounded-lg border border-white/[0.08] p-1.5 text-[#7C8496] hover:border-rose-500/40 hover:text-[#FCA5A5]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Panel D: LibTV + TapNow Video Storyboard & 3s Hook A/B Lab */}
            <section data-testid="product-video-storyboard-section">
              <VideoStoryboardPanel
                sku={activeSku}
                brand={activeBrand}
                onNotice={setNotice}
                onStoryboardChange={() => void fetchState()}
              />
            </section>
          </>
        )}
      </div>
      {compositeFor && (
        <ProductCompositeDialog {...compositeFor}
          onClose={() => setCompositeFor(null)}
          onSaved={(artifact) => {
            setCompositeFor(null);
            if (artifact.sku_id !== activeSkuId) return;
            setArchive((previous) => ({
              ...(previous?.skuId === artifact.sku_id ? previous : {}),
              skuId: artifact.sku_id,
              rows: [artifact, ...(previous?.skuId === artifact.sku_id ? previous.rows.filter((row) => row.id !== artifact.id) : [])],
            }));
            setMediaFilter('outputs');
            setNotice({ type: 'info', text: '合成图已入库，等待素材审校' });
          }}
        />
      )}
      {videoFrame && videoFrame.artifact.skuId === activeSkuId && (
        <ArtifactVideoDialog {...videoFrame} videos={pausedVideos} blockedReason={frameBlockedReason}
          onClose={() => setVideoFrame(null)}
          onApproved={() => {
            setVideoFrame(null);
            void fetchState();
            setNotice({ type: 'info', text: '视频首帧已批准，任务已入队' });
          }}
        />
      )}
      {reviewTarget && (
        <MediaReviewDialog target={reviewTarget}
          canReview={Boolean(currentUser && currentUser.role !== 'viewer')}
          onClose={() => setReviewTarget(null)}
          onReviewed={() => {
            setReviewTarget(null);
            if (reviewTarget.kind === 'artifact') {
              invalidateMediaReviews([reviewTarget.skuId]);
            } else {
              void fetchState();
            }
          }}
        />
      )}
    </div>
  );
}
