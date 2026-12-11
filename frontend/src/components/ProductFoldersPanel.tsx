import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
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
  X,
} from 'lucide-react';
import { getLanguageConfig } from '../constants/localization';
import { RENDER_HISTORY_ARTIFACT } from '../constants/models';
import {
  downloadSkuZip,
  EXTERNAL_MEDIA_PROVIDER_LABEL,
  fetchListingArtifacts,
  importExternalMedia,
  type DeliveryProfileId,
  type ExternalMediaProvider,
  type MediaReviewTarget,
} from '../api/client';
import { runComplianceAudit, sliceGridImage } from '../api/creative';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  ComplianceAuditResult,
  MediaReview,
  ProductVariant,
  ReferenceBoardRule,
  RenderTask,
  SkuArtifact,
  SkuProject,
} from '../types/workbench';
import { ArtifactVideoDialog } from './ArtifactVideoDialog';
import { ContinuityLedgerPanel } from './ContinuityLedgerPanel';
import { MediaReviewDialog } from './MediaReviewDialog';
import { ProductCompositeDialog } from './ProductCompositeDialog';
import { SafeImage } from './SafeImage';
import { VideoStoryboardPanel } from './VideoStoryboardPanel';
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

type FolderFilter =
  | 'all'
  | 'sources'
  | 'competitors'
  | 'outputs'
  | 'videos'
  | 'logos'
  | 'history';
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
  shortLabel: string;
}> = [
  { value: 'subject_lock', label: '主商品几何锁真', shortLabel: '主体锁' },
  { value: 'lighting_palette', label: '布光与色温参考', shortLabel: '光影' },
  { value: 'layout_reference', label: '构图版式参考', shortLabel: '构图' },
  { value: 'selling_point', label: '卖点视觉参考', shortLabel: '材质' },
];

function roleShortLabel(role: ReferenceBoardRule['role']): string {
  return REFERENCE_ROLE_OPTIONS.find((r) => r.value === role)?.shortLabel ?? '参考';
}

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
        idx === 0 ? '所有生图与视频首帧必挂，锁定外形比例' : '细节与材质特写挂载',
      never_use_for: '禁止变形或改动硬件结构',
    });
  });
  (sku.competitor_images || []).slice(0, 6).forEach((url) => {
    rules.push({
      url,
      role: 'layout_reference',
      attach_when: '仅参考构图、光影与留白节奏',
      never_use_for: '严禁抄袭竞品文案、价格与 Logo',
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
  const [archive, setArchive] = useState<{
    skuId: string;
    rows: SkuArtifact[];
    revision?: string;
    failed?: boolean;
  } | null>(null);
  const [reviewTarget, setReviewTarget] = useState<MediaReviewTarget | null>(null);
  const [compositeFor, setCompositeFor] = useState<{
    skuId: string;
    sourceRef: string;
  } | null>(null);
  const [videoFrame, setVideoFrame] = useState<{
    artifact: MediaReviewTarget;
    imageUrl: string;
    reviewId: string;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [dossierOpen, setDossierOpen] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [refRules, setRefRules] = useState<ReferenceBoardRule[]>([]);
  const [refRulesDirty, setRefRulesDirty] = useState(false);
  const [savingRefRules, setSavingRefRules] = useState(false);
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [slicingItemId, setSlicingItemId] = useState<string | null>(null);
  const [complianceResult, setComplianceResult] = useState<ComplianceAuditResult | null>(null);
  const [complianceMarket, setComplianceMarket] = useState<'auto' | 'ozon' | 'amazon' | 'tiktok'>(
    'auto'
  );
  const [runningCompliance, setRunningCompliance] = useState(false);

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
    setEditingRuleIdx(null);
  }

  useEffect(() => {
    if (!activeSku) {
      setDraft(null);
      setIsDirty(false);
      setRefRules([]);
      setRefRulesDirty(false);
      setComplianceResult(null);
      return;
    }
    if (selectedSkuId !== activeSku.id) {
      setSelectedSkuId(activeSku.id);
    }
    setDraft(skuToDraft(activeSku));
    setIsDirty(false);
    setRefRules((activeSku.reference_rules || []).map((rule) => ({ ...rule })));
    setRefRulesDirty(false);
    setEditingRuleIdx(null);
    setComplianceResult(activeSku.compliance_audit ?? null);
  }, [activeSku?.id, activeSku?.created_at, activeSku?.folder_path]);

  const skuTasks = useMemo<RenderTask[]>(() => {
    if (!activeSku) return [];
    return tasks
      .filter((t) => t.sku_id === activeSku.id)
      .sort((a, b) => a.slot_index - b.slot_index);
  }, [tasks, activeSku?.id]);

  const pausedVideos = skuTasks.filter(
    (task) => task.task_type === 'video' && task.status === 'PAUSED_FOR_APPROVAL'
  );
  const externalVideoRevision = skuTasks
    .filter((task) => task.video_check?.origin === 'external_upload')
    .map((task) => task.updated_at)
    .join(',');
  const archiveRevision = JSON.stringify([
    activeSkuId,
    activeSourcePath,
    activeSku?.canvas_revision,
    externalVideoRevision,
    sseConnectionVersion,
    mediaReviewVersions[activeSkuId ?? ''],
  ]);
  const archiveCurrent = archive?.revision === archiveRevision && !archive.failed;
  let frameBlockedReason = '';
  if (videoFrame && videoFrame.artifact.skuId === activeSkuId) {
    if (!archiveCurrent) {
      frameBlockedReason = archive?.failed ? '无法读取最新素材审校。' : '正在核对最新素材审校…';
    } else {
      const latest = archive.rows.find((artifact) => artifact.id === videoFrame.artifact.id);
      if (latest?.source_current === false) {
        frameBlockedReason =
          latest.artifact_type === 'product_composite'
            ? '货源原图已变更，请重新合成并审校。'
            : '货源原图已变更，请按新原图重新审校。';
      } else if (latest?.media_review?.status === 'REJECTED') {
        frameBlockedReason = '素材已被退回，当前首帧审批已失效。';
      } else if (
        latest?.media_review?.status !== 'APPROVED' ||
        latest.media_review.id !== videoFrame.reviewId
      ) {
        frameBlockedReason = '素材审校已更新，请重新选择首帧。';
      }
    }
  }

  useEffect(() => {
    if (!activeSkuId) return;
    const controller = new AbortController();
    void fetchListingArtifacts(activeSkuId, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setArchive({ skuId: activeSkuId, revision: archiveRevision, rows });
        }
      })
      .catch((error: Error) => {
        if (controller.signal.aborted) return;
        setArchive((previous) => ({
          skuId: activeSkuId,
          revision: archiveRevision,
          failed: true,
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
        folderLabel: '货源',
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
        folderLabel: '竞品',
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
        folderLabel: 'Logo',
        url,
        label: `Logo #${idx + 1}`,
        isVideo: false,
        removableType: 'logo',
      });
    });

    (activeSku.extra_videos || []).forEach((url, idx) => {
      entries.push({
        id: `extvid_${idx}_${url}`,
        folder: 'videos',
        folderLabel: '视频',
        url,
        label: `实拍视频 #${idx + 1}`,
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
        folderLabel: vid ? '视频' : '产出',
        url: t.output_url,
        label: t.title,
        isVideo: vid,
        taskId: t.id,
        reviewTarget:
          t.status === 'COMPLETED' &&
          (vid ? t.video_check?.status === 'DECODED' : t.image_check?.status === 'PASSED')
            ? { skuId: activeSku.id, kind: 'task', id: t.id, label: t.title }
            : undefined,
        mediaReview: t.media_review,
        qaScore: t.qa_score,
      });
    });

    if (archive?.skuId === activeSku.id) {
      archive.rows.forEach((artifact) => {
        const historical = artifact.artifact_type === RENDER_HISTORY_ARTIFACT;
        const video =
          artifact.artifact_type === 'external_video' ||
          (historical && (artifact.metadata.task_type === 'video' || isVideoUrl(artifact.url)));
        const composite = artifact.artifact_type === 'product_composite';
        const providerLabel = composite
          ? artifact.metadata.background_provider
          : artifact.metadata.provider;
        const origin =
          typeof providerLabel === 'string' &&
          Object.hasOwn(EXTERNAL_MEDIA_PROVIDER_LABEL, providerLabel)
            ? EXTERNAL_MEDIA_PROVIDER_LABEL[providerLabel as ExternalMediaProvider]
            : null;
        entries.push({
          id: `artifact_${artifact.id}`,
          folder: historical ? 'history' : video ? 'videos' : 'outputs',
          folderLabel: historical ? '历史' : composite ? '合成' : origin || '精修',
          label: artifact.label,
          url: artifact.url,
          isVideo: video,
          supportsVideoFrame: composite || artifact.artifact_type === 'external_image',
          sourceChanged: artifact.source_current === false,
          mediaReview: artifact.media_review,
          archivedAt: historical ? artifact.created_at : undefined,
          reviewTarget: historical
            ? undefined
            : {
                skuId: activeSku.id,
                kind: 'artifact',
                id: artifact.id,
                label: artifact.label,
              },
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
    const generatedCount = tasks.filter((t) => t.sku_id === sku.id && Boolean(t.output_url)).length;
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
          attach_when: '所有生图任务必挂以锁真主体几何',
          never_use_for: '严禁抄袭竞品文案与水印',
        },
      ]);
      setRefRulesDirty(true);
      return;
    }
    if (additions.length > 0) {
      setRefRules([...refRules, ...additions]);
      setRefRulesDirty(true);
    } else {
      setNotice({ type: 'info', text: '所有参考素材均已建规' });
    }
  };

  const handleAddEmptyRefRule = () => {
    const candidateUrl =
      activeSku?.source_images?.[0] ||
      activeSku?.competitor_images?.[0] ||
      `sku://${activeSku?.sku_code || 'default'}/ref-${refRules.length + 1}`;
    const nextIdx = refRules.length;
    setRefRules([
      ...refRules,
      {
        url: candidateUrl,
        role: 'lighting_palette',
        attach_when: '参考色温与高光层次',
        never_use_for: '严禁复刻原图文字与商标',
      },
    ]);
    setEditingRuleIdx(nextIdx);
    setRefRulesDirty(true);
  };

  const handlePatchRefRule = (idx: number, patch: Partial<ReferenceBoardRule>) => {
    setRefRules((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
    setRefRulesDirty(true);
  };

  const handleRemoveRefRule = (idx: number) => {
    setRefRules((prev) => prev.filter((_, i) => i !== idx));
    setEditingRuleIdx(null);
    setRefRulesDirty(true);
  };

  const handleSaveRefRules = async () => {
    if (!activeSku) return;
    setSavingRefRules(true);
    try {
      const sanitized: ReferenceBoardRule[] = refRules
        .map(
          (rule): ReferenceBoardRule => ({
            url: rule.url.trim(),
            role: rule.role || 'layout_reference',
            attach_when: rule.attach_when.trim(),
            never_use_for: rule.never_use_for.trim(),
          })
        )
        .filter((rule) => Boolean(rule.url));
      const updated = await updateSkuProfile(activeSku.id, {
        reference_rules: sanitized,
      });
      if (updated) {
        setRefRules((updated.reference_rules || sanitized).map((r) => ({ ...r })));
        setRefRulesDirty(false);
        setNotice({ type: 'info', text: `已保存 ${sanitized.length} 条参考规则` });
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
      color_hex: '#111315',
      price: '',
      notes: '',
    };
    patchDraft({ variants: [...draft.variants, nextVariant] });
  };

  const handleUpdateVariant = (id: string, patch: Partial<Omit<ProductVariant, 'id'>>) => {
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
            rows: [
              artifact,
              ...(previous?.skuId === activeSku.id
                ? previous.rows.filter((row) => row.id !== artifact.id)
                : []),
            ],
          }));
        }
        setMediaFilter('all');
        setNotice({ type: 'info', text: '外部素材已归档' });
        return;
      }
      for (const file of files) {
        const isImg = file.type.startsWith('image/') && file.type !== 'image/svg+xml';
        const isVid = file.type.startsWith('video/');
        if (uploadTarget === 'video' && !isVid && !isImg) {
          setNotice({ type: 'error', text: '仅支持 MP4 / WebM 视频' });
          continue;
        }
        if (uploadTarget !== 'video' && !isImg) {
          setNotice({ type: 'error', text: '请上传 PNG / JPG / WEBP 图片' });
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
      await downloadSkuZip(
        activeSku.id,
        activeSku.sku_code,
        'delivery',
        deliveryProfile || undefined
      );
      setNotice({ type: 'info', text: '交付包已导出' });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '交付包导出失败',
      });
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
        text: `已切出 ${result.total} 张单图并归档`,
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

  const handleRunComplianceAudit = async () => {
    if (!activeSku || runningCompliance) return;
    setRunningCompliance(true);
    try {
      const result = await runComplianceAudit(activeSku.id, {
        marketplace: complianceMarket,
        target_lang: activeSku.target_lang || 'de',
      });
      setComplianceResult(result);
      await fetchState();
      setNotice({
        type: result.verdict === 'BLOCKED' ? 'error' : 'info',
        text: `合规体检：${result.verdict}（通过 ${result.claim_counts.verified} · 待核 ${result.claim_counts.pending} · 拦截 ${result.claim_counts.blocked}）`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '合规体检失败',
      });
    } finally {
      setRunningCompliance(false);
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

  const activeRule = editingRuleIdx !== null ? refRules[editingRuleIdx] ?? null : null;

  return (
    <div className="grid w-full min-w-0 grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Slim Monochrome Left Rail */}
      <SurfaceCard padding="none" className="flex min-w-0 flex-col lg:col-span-3">
        <div className="border-b border-[var(--ef-border)] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--ef-ink)]">产品目录</span>
            <Button
              variant="outline"
              size="xs"
              leftIcon={<Plus className="h-3 w-3" aria-hidden="true" />}
              onClick={() => setNewSkuModalOpen(true)}
            >
              新建
            </Button>
          </div>

          <div className="mt-2.5">
            <Input
              inputSize="sm"
              value={folderQuery}
              onChange={(e) => setFolderQuery(e.target.value)}
              placeholder="搜 SKU / 型号..."
              leftIcon={<Search className="h-3.5 w-3.5" />}
            />
          </div>
        </div>

        <div className="max-h-[70vh] space-y-1 overflow-y-auto p-2">
          {filteredSkus.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-[var(--ef-ink-muted)]">
              无匹配目录
            </div>
          ) : (
            filteredSkus.map((sku) => {
              const active = activeSku?.id === sku.id;
              const fileCount = countFilesForSku(sku);
              return (
                <button
                  key={sku.id}
                  type="button"
                  onClick={() => setSelectedSkuId(sku.id)}
                  className={`w-full rounded-xl px-2.5 py-2 text-left transition-colors ${
                    active
                      ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                      : 'bg-transparent text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        active ? 'bg-[var(--ef-accent)]' : 'bg-[var(--ef-border-strong)]'
                      }`}
                    />
                    {active ? (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink)]" />
                    ) : (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-mono-tabular text-xs font-semibold text-[var(--ef-ink)]">
                          {sku.sku_code}
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {fileCount}
                        </span>
                      </div>
                      <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                        {sku.product_name}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </SurfaceCard>

      {/* Right Gallery Workspace */}
      <div className="min-w-0 space-y-4 lg:col-span-9">
        {!activeSku || !draft ? (
          <EmptyState
            icon={FolderOpen}
            title="暂无产品目录"
            actions={
              <Button variant="primary" size="sm" onClick={() => setNewSkuModalOpen(true)}>
                新建 SKU
              </Button>
            }
          />
        ) : (
          <>
            {/* Compact Directory Header Bar */}
            <SurfaceCard padding="sm" className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" mono>
                    {activeSku.sku_code}
                  </Badge>
                  <span className="truncate text-sm font-semibold text-[var(--ef-ink)]">
                    {draft.product_name}
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                    {activeBrand?.name || '默认品牌'} · {activeLocale.nameZh}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  aria-expanded={dossierOpen}
                  rightIcon={
                    dossierOpen ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )
                  }
                  onClick={() => setDossierOpen((v) => !v)}
                >
                  档案
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<GitBranch className="h-3.5 w-3.5" />}
                  onClick={() => openCanvasForSku(activeSku.id)}
                >
                  工作流
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<PackageCheck className="h-3.5 w-3.5" />}
                  onClick={() => openListingModal(activeSku.id)}
                >
                  上架
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  title="导出档案 JSON"
                  leftIcon={<FileJson className="h-3.5 w-3.5" />}
                  onClick={handleExportDossier}
                >
                  JSON
                </Button>
                {isDirty && (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={saving}
                    leftIcon={<Save className="h-3.5 w-3.5" />}
                    onClick={() => void handleSaveProfile()}
                  >
                    保存
                  </Button>
                )}
              </div>
            </SurfaceCard>

            {/* Collapsible Product Dossier & Variants Editor */}
            {dossierOpen && (
              <SurfaceCard as="section" padding="sm" className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field id="product-sku-code" label="SKU">
                    <Input
                      id="product-sku-code"
                      inputSize="sm"
                      mono
                      value={draft.sku_code}
                      onChange={(e) => patchDraft({ sku_code: e.target.value })}
                    />
                  </Field>
                  <Field id="product-model-number" label="型号">
                    <Input
                      id="product-model-number"
                      inputSize="sm"
                      mono
                      value={draft.model_number}
                      onChange={(e) => patchDraft({ model_number: e.target.value })}
                    />
                  </Field>
                  <Field id="product-category" label="类目">
                    <Input
                      id="product-category"
                      inputSize="sm"
                      value={draft.category}
                      onChange={(e) => patchDraft({ category: e.target.value })}
                    />
                  </Field>
                  <Field id="product-supplier-url" label="货源链接">
                    <div className="flex items-center gap-1">
                      <Input
                        id="product-supplier-url"
                        inputSize="sm"
                        mono
                        value={draft.supplier_url}
                        onChange={(e) => patchDraft({ supplier_url: e.target.value })}
                      />
                      {/^https?:\/\//i.test(draft.supplier_url) && (
                        <a
                          href={draft.supplier_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg border border-[var(--ef-border)] p-1.5 text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                          title="访问货源链接"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </Field>

                  <Field id="product-name" label="商品名称" className="sm:col-span-2">
                    <Input
                      id="product-name"
                      inputSize="sm"
                      value={draft.product_name}
                      onChange={(e) => patchDraft({ product_name: e.target.value })}
                    />
                  </Field>
                  <Field id="product-selling-points" label="核心卖点" className="sm:col-span-2">
                    <Input
                      id="product-selling-points"
                      inputSize="sm"
                      value={draft.selling_points_text}
                      onChange={(e) => patchDraft({ selling_points_text: e.target.value })}
                    />
                  </Field>
                  <Field id="product-notes" label="备注" className="sm:col-span-2 lg:col-span-4">
                    <Textarea
                      id="product-notes"
                      rows={2}
                      value={draft.notes}
                      onChange={(e) => patchDraft({ notes: e.target.value })}
                    />
                  </Field>
                </div>

                {/* Variants */}
                <div className="border-t border-[var(--ef-border)] pt-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--ef-ink-secondary)]">
                      规格变体 ({draft.variants.length})
                    </span>
                    <Button
                      variant="outline"
                      size="xs"
                      leftIcon={<Plus className="h-3 w-3" />}
                      onClick={handleAddVariant}
                    >
                      规格
                    </Button>
                  </div>
                  {draft.variants.length > 0 && (
                    <div className="overflow-x-auto rounded-xl border border-[var(--ef-border)]">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[11px] text-[var(--ef-ink-muted)]">
                            <th className="px-3 py-1.5 font-medium">型号</th>
                            <th className="px-3 py-1.5 font-medium">规格</th>
                            <th className="px-3 py-1.5 font-medium">配色</th>
                            <th className="px-3 py-1.5 font-medium">售价</th>
                            <th className="w-8 px-2 py-1.5 text-right font-medium" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--ef-border)]">
                          {draft.variants.map((v) => (
                            <tr key={v.id}>
                              <td className="px-2.5 py-1.5">
                                <Input
                                  inputSize="sm"
                                  mono
                                  value={v.model_no}
                                  onChange={(e) =>
                                    handleUpdateVariant(v.id, { model_no: e.target.value })
                                  }
                                  className="w-28"
                                />
                              </td>
                              <td className="px-2.5 py-1.5">
                                <Input
                                  inputSize="sm"
                                  value={v.spec}
                                  onChange={(e) =>
                                    handleUpdateVariant(v.id, { spec: e.target.value })
                                  }
                                  className="min-w-[120px]"
                                />
                              </td>
                              <td className="px-2.5 py-1.5">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="color"
                                    value={v.color_hex || '#111315'}
                                    onChange={(e) =>
                                      handleUpdateVariant(v.id, { color_hex: e.target.value })
                                    }
                                    className="h-6 w-6 cursor-pointer rounded border border-[var(--ef-border)] bg-transparent p-0"
                                  />
                                  <Input
                                    inputSize="sm"
                                    value={v.color_name}
                                    onChange={(e) =>
                                      handleUpdateVariant(v.id, { color_name: e.target.value })
                                    }
                                    className="w-20"
                                  />
                                </div>
                              </td>
                              <td className="px-2.5 py-1.5">
                                <Input
                                  inputSize="sm"
                                  mono
                                  value={v.price || ''}
                                  onChange={(e) =>
                                    handleUpdateVariant(v.id, { price: e.target.value })
                                  }
                                  placeholder="$49.90"
                                  className="w-24"
                                />
                              </td>
                              <td className="px-2 py-1.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveVariant(v.id)}
                                  className="text-[var(--ef-ink-muted)] hover:text-[var(--ef-blocked)]"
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
              </SurfaceCard>
            )}

            {/* Gallery-First Folder Media Grid */}
            <SurfaceCard as="section" padding="sm" className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--ef-border)] pb-3">
                <SegmentedTabs<FolderFilter>
                  ariaLabel="目录素材分类"
                  value={mediaFilter}
                  onChange={setMediaFilter}
                  size="sm"
                  items={[
                    { id: 'all', label: '全部', count: folderCounts.all },
                    { id: 'sources', label: '货源', count: folderCounts.sources },
                    { id: 'competitors', label: '竞品', count: folderCounts.competitors },
                    { id: 'outputs', label: '产出', count: folderCounts.outputs },
                    { id: 'videos', label: '视频', count: folderCounts.videos },
                    { id: 'logos', label: 'Logo', count: folderCounts.logos },
                    { id: 'history', label: '历史', count: folderCounts.history },
                  ]}
                />

                <div className="flex min-w-0 w-full flex-wrap items-center gap-1.5 sm:w-auto">
                  <Select
                    id="sku-delivery-profile"
                    inputSize="sm"
                    aria-label="交付规格"
                    value={deliveryProfile}
                    disabled={exportingDelivery}
                    onChange={(event) =>
                      setDeliveryProfile(event.target.value as DeliveryProfileId | '')
                    }
                    className="w-auto"
                  >
                    <option value="">通用交付</option>
                    <option value="amazon_images">Amazon</option>
                    <option value="ozon_images">Ozon 3:4</option>
                    <option value="tiktok_video">TikTok 9:16</option>
                  </Select>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={exportingDelivery}
                    onClick={() => void handleExportDelivery()}
                  >
                    导出
                  </Button>
                  <Select
                    inputSize="sm"
                    value={uploadTarget}
                    aria-label="素材入库目录"
                    onChange={(e) => setUploadTarget(e.target.value as UploadSubfolder)}
                    className="w-auto"
                  >
                    <option value="source">货源原图</option>
                    <option value="competitor">竞品参考</option>
                    <option value="logo">Logo</option>
                    <option value="video">产品视频</option>
                    <option value="external">外部素材</option>
                  </Select>
                  {uploadTarget === 'external' && (
                    <Select
                      inputSize="sm"
                      aria-label="外部素材来源"
                      value={provider}
                      onChange={(event) => setProvider(event.target.value as ExternalMediaProvider)}
                      className="w-auto"
                    >
                      {Object.entries(EXTERNAL_MEDIA_PROVIDER_LABEL).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </Select>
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
                  <Button
                    variant="primary"
                    size="sm"
                    loading={uploading}
                    leftIcon={<Upload className="h-3.5 w-3.5" />}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    上传
                  </Button>
                  {(currentUser?.role === 'editor' || currentUser?.role === 'admin') &&
                    activeSku.source_images[0] && (
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<ImageIcon className="h-3.5 w-3.5" />}
                        onClick={() =>
                          setCompositeFor({
                            skuId: activeSku.id,
                            sourceRef: activeSku.source_images[0],
                          })
                        }
                      >
                        合成
                      </Button>
                    )}
                </div>
              </div>

              {visibleEntries.length === 0 ? (
                <div className="mt-4">
                  <EmptyState compact icon={ImageIcon} title="暂无素材" />
                </div>
              ) : (
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {visibleEntries.map((item) => (
                    <div
                      key={item.id}
                      className="group overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] transition-colors hover:border-[var(--ef-border-strong)]"
                    >
                      <div className="ef-checkerboard relative aspect-square overflow-hidden">
                        <SafeImage
                          src={item.url}
                          alt={item.label}
                          className="ef-media-zoom h-full w-full object-contain"
                          videoControls={item.isVideo}
                        />
                        <div
                          data-photo-scrim="true"
                          className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white"
                        >
                          {item.isVideo ? (
                            <span className="inline-flex items-center gap-1">
                              <Film className="h-2.5 w-2.5" />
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
                            className="rounded-md bg-black/75 p-1 text-white hover:bg-black"
                            title="下载"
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
                              className="rounded-md bg-black/75 p-1 text-white hover:bg-[var(--ef-blocked)]"
                              title="移除"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-1.5 p-2">
                        <span className="truncate text-[11px] font-medium text-[var(--ef-ink)]">
                          {item.label}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {!item.isVideo && (
                            <button
                              type="button"
                              disabled={Boolean(slicingItemId)}
                              onClick={() => void handleSliceMediaCard(item)}
                              title="3×3 切分"
                              className="inline-flex h-6 items-center gap-0.5 rounded-md border border-[var(--ef-border)] px-1.5 text-[10px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                            >
                              {slicingItemId === item.id ? (
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              ) : (
                                <Grid3X3 className="h-2.5 w-2.5" />
                              )}
                              切分
                            </button>
                          )}
                          {item.reviewTarget && (
                            <button
                              type="button"
                              onClick={() => setReviewTarget(item.reviewTarget!)}
                              className="h-6 rounded-md border border-[var(--ef-border)] px-1.5 text-[10px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
                            >
                              审校
                            </button>
                          )}
                          {item.taskId && !item.isVideo && (
                            <button
                              type="button"
                              onClick={() => openStudioForTask(item.taskId!)}
                              className="inline-flex h-6 items-center gap-0.5 rounded-md bg-[var(--ef-primary)] px-1.5 text-[10px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                            >
                              精修
                            </button>
                          )}
                        </div>
                      </div>

                      {item.supportsVideoFrame &&
                        !item.sourceChanged &&
                        item.mediaReview?.status === 'APPROVED' &&
                        item.reviewTarget &&
                        pausedVideos.length > 0 &&
                        (currentUser?.role === 'admin' || currentUser?.role === 'editor') && (
                          <div className="px-2 pb-2">
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={!archiveCurrent}
                              className="w-full"
                              onClick={() => {
                                if (item.reviewTarget && item.mediaReview?.id) {
                                  setVideoFrame({
                                    artifact: item.reviewTarget,
                                    imageUrl: item.url,
                                    reviewId: item.mediaReview.id,
                                  });
                                }
                              }}
                            >
                              用作视频首帧
                            </Button>
                          </div>
                        )}
                    </div>
                  ))}
                </div>
              )}
            </SurfaceCard>

            {/* Quiet Single-Line Pre-Listing Compliance Bar */}
            <SurfaceCard as="section" padding="sm" data-testid="sku-compliance-audit-section">
              <SectionHeader
                title="合规体检"
                icon={ShieldCheck}
                meta={
                  complianceResult ? (
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Badge
                        data-testid="folder-compliance-verdict"
                        dot={
                          complianceResult.verdict === 'PASS'
                            ? 'verified'
                            : complianceResult.verdict === 'BLOCKED'
                              ? 'blocked'
                              : 'accent'
                        }
                        mono
                        className="text-[10px]"
                      >
                        {complianceResult.verdict}
                      </Badge>
                      <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                        已验真 {complianceResult.claim_counts.verified} · 待核{' '}
                        {complianceResult.claim_counts.pending} · 拦截{' '}
                        {complianceResult.claim_counts.blocked}
                      </span>
                    </span>
                  ) : undefined
                }
                actions={
                  <>
                    <Select
                      inputSize="sm"
                      aria-label="合规体检目标平台"
                      value={complianceMarket}
                      onChange={(e) =>
                        setComplianceMarket(
                          e.target.value as 'auto' | 'ozon' | 'amazon' | 'tiktok'
                        )
                      }
                      className="w-auto"
                    >
                      <option value="auto">自动</option>
                      <option value="amazon">Amazon</option>
                      <option value="ozon">Ozon 3:4</option>
                      <option value="tiktok">TikTok</option>
                    </Select>
                    <Button
                      variant="primary"
                      size="xs"
                      data-testid="folder-run-compliance-btn"
                      loading={runningCompliance}
                      leftIcon={<ShieldCheck className="h-3 w-3" />}
                      onClick={() => void handleRunComplianceAudit()}
                    >
                      体检
                    </Button>
                  </>
                }
              />

              {complianceResult && complianceResult.checks.length > 0 && (
                <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
                  {complianceResult.checks.map((chk) => (
                    <div
                      key={chk.id}
                      className="flex items-start gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px]"
                    >
                      <span
                        className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                          chk.severity === 'pass'
                            ? 'bg-[var(--ef-verified)]'
                            : chk.severity === 'blocked'
                              ? 'bg-[var(--ef-blocked)]'
                              : 'bg-[var(--ef-accent)]'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--ef-ink)]">{chk.title}</div>
                        <div className="mt-0.5 text-[10px] text-[var(--ef-ink-muted)]">
                          {chk.detail}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </SurfaceCard>

            {/* Reference Rules Board */}
            <SurfaceCard
              as="section"
              padding="sm"
              data-testid="reference-rules-board"
              className="space-y-3"
            >
              <SectionHeader
                title="参考规则板"
                meta={<span className="font-mono-tabular">{refRules.length} 条</span>}
                actions={
                  <>
                    <Button
                      variant="outline"
                      size="xs"
                      leftIcon={<Sparkles className="h-3 w-3" />}
                      onClick={handleAutoPopulateRefRules}
                    >
                      自动建规
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      leftIcon={<Plus className="h-3 w-3" />}
                      onClick={handleAddEmptyRefRule}
                    >
                      新增
                    </Button>
                    <Button
                      variant="primary"
                      size="xs"
                      loading={savingRefRules}
                      disabled={savingRefRules || !refRulesDirty}
                      leftIcon={<Save className="h-3 w-3" />}
                      onClick={() => void handleSaveRefRules()}
                    >
                      保存
                    </Button>
                  </>
                }
              />

              {refRules.length === 0 ? (
                <EmptyState compact title="暂无参考规则" />
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {refRules.map((rule, idx) => {
                      const selected = editingRuleIdx === idx;
                      return (
                        <button
                          key={`${rule.url}_${idx}`}
                          type="button"
                          onClick={() => setEditingRuleIdx(selected ? null : idx)}
                          className={`group relative aspect-[4/5] overflow-hidden rounded-xl border bg-[var(--ef-surface-subtle)] text-left transition-colors ${
                            selected
                              ? 'border-[1.5px] border-[var(--ef-accent)]'
                              : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                          }`}
                        >
                          {/^https?:\/\/|^\/|^data:image\//i.test(rule.url) ? (
                            <SafeImage
                              src={rule.url}
                              alt={rule.role}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[var(--ef-ink-muted)]">
                              <ImageIcon className="h-5 w-5" />
                            </div>
                          )}
                          <span className="absolute bottom-2 left-2 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)]">
                            {roleShortLabel(rule.role)}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {activeRule && editingRuleIdx !== null && (
                    <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 lg:grid-cols-12 lg:items-end">
                      <div className="min-w-0 lg:col-span-3">
                        <Field label="参考角色">
                          <Select
                            inputSize="sm"
                            aria-label={`参考规则角色 ${editingRuleIdx + 1}`}
                            value={activeRule.role}
                            onChange={(e) =>
                              handlePatchRefRule(editingRuleIdx, {
                                role: e.target.value as ReferenceBoardRule['role'],
                              })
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
                      <div className="min-w-0 lg:col-span-4">
                        <Field label="允许挂载">
                          <Input
                            inputSize="sm"
                            aria-label={`允许挂载场景 ${editingRuleIdx + 1}`}
                            value={activeRule.attach_when}
                            onChange={(e) =>
                              handlePatchRefRule(editingRuleIdx, {
                                attach_when: e.target.value,
                              })
                            }
                          />
                        </Field>
                      </div>
                      <div className="min-w-0 lg:col-span-4">
                        <Field label="严禁边界">
                          <Input
                            inputSize="sm"
                            aria-label={`严禁复制边界 ${editingRuleIdx + 1}`}
                            value={activeRule.never_use_for}
                            onChange={(e) =>
                              handlePatchRefRule(editingRuleIdx, {
                                never_use_for: e.target.value,
                              })
                            }
                          />
                        </Field>
                      </div>
                      <div className="flex items-center justify-end gap-1 lg:col-span-1">
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => handleRemoveRefRule(editingRuleIdx)}
                          title="删除规则"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="outline"
                          size="xs"
                          aria-label="关闭规则编辑"
                          onClick={() => setEditingRuleIdx(null)}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </SurfaceCard>

            {/* LibTV 4-Axis Continuity Ledger */}
            <section data-testid="product-continuity-ledger-section">
              <ContinuityLedgerPanel
                sku={activeSku}
                brand={activeBrand}
                onNotice={setNotice}
                onLedgerChange={() => void fetchState()}
              />
            </section>

            {/* Video Director & 4-Track Timeline */}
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
        <ProductCompositeDialog
          {...compositeFor}
          onClose={() => setCompositeFor(null)}
          onSaved={(artifact) => {
            setCompositeFor(null);
            if (artifact.sku_id !== activeSkuId) return;
            setArchive((previous) => ({
              ...(previous?.skuId === artifact.sku_id ? previous : {}),
              skuId: artifact.sku_id,
              rows: [
                artifact,
                ...(previous?.skuId === artifact.sku_id
                  ? previous.rows.filter((row) => row.id !== artifact.id)
                  : []),
              ],
            }));
            setMediaFilter('outputs');
            setNotice({ type: 'info', text: '合成图已入库' });
          }}
        />
      )}
      {videoFrame && videoFrame.artifact.skuId === activeSkuId && (
        <ArtifactVideoDialog
          {...videoFrame}
          videos={pausedVideos}
          blockedReason={frameBlockedReason}
          onClose={() => setVideoFrame(null)}
          onApproved={() => {
            setVideoFrame(null);
            void fetchState();
            setNotice({ type: 'info', text: '视频首帧已批准' });
          }}
        />
      )}
      {reviewTarget && (
        <MediaReviewDialog
          target={reviewTarget}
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
