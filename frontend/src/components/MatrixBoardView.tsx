import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  useReactTable,
} from '@tanstack/react-table';
import {
  Activity,
  ChevronDown,
  Download,
  Film,
  FolderOpen,
  FolderUp,
  GitBranch,
  Languages,
  Loader2,
  PackageCheck,
  Pencil,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  SUPPORTED_LANGUAGES,
  getLanguageConfig,
} from '../constants/localization';
import { PRODUCTION_MODE_OPTIONS } from '../constants/models';
import { fetchEngineRuntimeStatus, type EngineRuntimeStatus } from '../api/engine';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import {
  canApproveScene,
  filesFromDataTransfer,
  groupApprovedScenesBySku,
} from '../utils/board';
import type {
  BrandPreset,
  CopyStyleKey,
  ProductionMode,
  RenderTask,
  SkuProject,
  SupportedLanguageCode,
} from '../types/workbench';
import { SafeImage } from './SafeImage';
import { MediaReviewDialog } from './MediaReviewDialog';
import { ExternalVideoDialog } from './ExternalVideoDialog';
import { EXTERNAL_MEDIA_PROVIDER_LABEL, fetchRenderReceipts, type MediaReviewTarget, type RenderReceipt } from '../api/client';
import { RenderReceiptReview } from './RenderReceiptReview';
import { BatchFolderImportModal } from './BatchFolderImportModal';
import { EditSkuModal } from './EditSkuModal';
import { taskStatusLabel } from '../utils/statusLabel';
import { calculateVirtualWindow } from '../utils/virtualWindow';

interface MatrixRow {
  sku: SkuProject;
  brand: BrandPreset | undefined;
  slots: Array<RenderTask | undefined>;
}

const SLOT_HEADERS = [
  '主图',
  '场景 1',
  '场景 2',
  '场景 3',
  '场景 4',
  '细节 1',
  '细节 2',
  '细节 3',
  '视频 1',
  '视频 2',
];

const columnHelper = createColumnHelper<MatrixRow>();

function hasPassedImageQa(task: RenderTask): boolean {
  return task.task_type !== 'video' && task.status === 'COMPLETED' && Boolean(task.output_url)
    && task.image_check?.status === 'PASSED' && task.image_check.method === 'vision';
}

function getScoreScrimTone(task: RenderTask): string {
  if (task.status === 'FAILED' || task.status === 'TIMED_OUT') {
    return 'text-[#FCA5A5]';
  }
  if (task.status === 'CANCELLED') return 'text-[#9CA3AF]';
  if (task.task_type === 'video' && task.status === 'PAUSED_FOR_APPROVAL') {
    return 'text-[#C7D2FE]';
  }
  if (task.status === 'RENDERING' || task.status === 'QA_CHECK' || task.status === 'PENDING') {
    return 'text-[#FDE68A]';
  }
  if (task.qa_score !== null && task.qa_score >= 8) return 'text-[#86EFAC]';
  if (task.qa_score !== null && task.qa_score >= 6) return 'text-[#FDE68A]';
  return 'text-[#E5E7EB]';
}

function skuStatusLabel(status: string): string {
  switch (status) {
    case 'DRAFT':
      return '草稿';
    case 'PLANNING':
      return '策划中';
    case 'RUNNING':
      return '渲染中';
    case 'COMPLETED':
      return '已完成';
    case 'FAILED':
      return '有失败格';
    case 'AWAITING_VIDEO':
      return '待视频';
    default:
      return status;
  }
}

function getStatusText(task: RenderTask): string {
  switch (task.status) {
    case 'PENDING':
      return task.queue_generation ? '排队中' : '未提交';
    case 'RENDERING':
      return '渲染中';
    case 'QA_CHECK':
      return '质检中';
    case 'PAUSED_FOR_APPROVAL':
      return '待审批';
    case 'COMPLETED':
      if (task.video_check?.status === 'STALE') return '参数已变更';
      if (task.video_check?.status === 'DECODED') return '已解码 · 待复核';
      if (task.video_check?.status === 'PREVIEW' || task.image_check?.status === 'PREVIEW') return '本地预览';
      if (task.image_check?.status === 'HOLD') return '待重新质检';
      return task.qa_score !== null ? `${task.qa_score.toFixed(1)} 分` : '完成';
    case 'FAILED':
      if (task.video_check?.format_errors?.length) return '成片规格不符';
      if (task.image_check?.identity === 'changed') return '商品身份不符';
      if (task.image_check?.status === 'HOLD') return '质检待核实';
      if (task.image_check?.ratio_matches === false) return '比例未达标';
      return task.qa_score !== null ? `拦截 ${task.qa_score.toFixed(1)}` : '失败';
    case 'CANCELLED':
      return '已取消';
    case 'TIMED_OUT':
      return '已超时';
  }
}

function canImportVideo(task: RenderTask): boolean {
  if (task.task_type !== 'video') return false;
  if (task.status === 'COMPLETED') {
    return task.video_check?.origin === 'external_upload' && task.media_review?.status !== 'APPROVED';
  }
  if (task.status === 'PENDING') return !task.queue_generation;
  return ['PAUSED_FOR_APPROVAL', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(task.status);
}

export function MatrixBoardView() {
  const {
    skus,
    brands,
    tasks,
    localePresets,
    queue,
    sseConnected,
    statePagination,
    currentUser,
    currentWorkspaceId,
    engineConfig,
    loadMoreSkus,
    openCanvasForSku,
    openStudioForTask,
    openProductFolder,
    bindSkuBrand,
    updateSkuProduction,
    updateSkuLocalization,
    localizeSku,
    runVlmPlan,
    enqueueTask,
    cancelTask,
    approveVideosForSku,
    retryAllFailed,
    fetchState,
    refreshSkus,
    triggerVideos,
    setNewSkuModalOpen,
    editingSkuId,
    setEditingSkuId,
    deleteSku,
    batchDeleteSkus,
    setEngineDrawerOpen,
    openListingModal,
    openCopilot,
    setNotice,
  } = useWorkbenchStore();

  const [runtimeStatus, setRuntimeStatus] = useState<EngineRuntimeStatus | null>(null);
  const [previewBannerDismissed, setPreviewBannerDismissed] = useState(false);

  useEffect(() => {
    if (!currentUser) {
      setRuntimeStatus(null);
      return;
    }
    const controller = new AbortController();
    void fetchEngineRuntimeStatus(controller.signal).then((status) => {
      if (!controller.signal.aborted && status) {
        setRuntimeStatus(status);
      }
    });
    return () => controller.abort();
  }, [currentUser?.id]);

  const [searchQuery, setSearchQuery] = useState('');
  const [reviewTarget, setReviewTarget] = useState<MediaReviewTarget | null>(null);
  const [videoImport, setVideoImport] = useState<{ task: RenderTask; workspaceId: string | null } | null>(null);
  const canUploadMedia = currentUser?.role === 'editor' || currentUser?.role === 'admin';
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'failed' | 'imagesPassed'>('all');
  const [planningSkuId, setPlanningSkuId] = useState<string | null>(null);
  const [batchPlanning, setBatchPlanning] = useState(false);
  const [localizingSkuId, setLocalizingSkuId] = useState<string | null>(null);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);
  const [receiptState, setReceiptState] = useState<{
    workspaceId: string;
    entries: Record<string, RenderReceipt & { verified?: boolean }>;
    error?: boolean;
  } | null>(null);
  const [selectedSceneTaskIds, setSelectedSceneTaskIds] = useState<string[]>([]);
  const [approvingVideos, setApprovingVideos] = useState(false);
  const [selectedSkuIds, setSelectedSkuIds] = useState<string[]>([]);
  const [expandedConfigSkuIds, setExpandedConfigSkuIds] = useState<string[]>([]);
  const [batchBrandId, setBatchBrandId] = useState('');
  const [applyingBatchBrand, setApplyingBatchBrand] = useState(false);
  const [deletingTarget, setDeletingTarget] = useState<
    | { mode: 'single'; sku: SkuProject }
    | { mode: 'batch'; skus: SkuProject[] }
    | null
  >(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [batchImportOpen, setBatchImportOpen] = useState(false);
  const [batchImportFiles, setBatchImportFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const matrixScrollRef = useRef<HTMLDivElement>(null);
  const [virtualScrollTop, setVirtualScrollTop] = useState(0);
  const [virtualViewportHeight, setVirtualViewportHeight] = useState(800);
  const [virtualRowHeight, setVirtualRowHeight] = useState(128);

  useEffect(() => {
    folderInputRef.current?.setAttribute('webkitdirectory', '');
    folderInputRef.current?.setAttribute('directory', '');
  }, []);

  useEffect(() => {
    setSelectedSceneTaskIds((current) =>
      current.filter((taskId) => {
        const task = tasks.find((item) => item.id === taskId);
        return Boolean(
          task &&
            task.task_type === 'scene' &&
            canApproveScene(task.status, task.image_check, task.qa_feedback, task.media_review)
        );
      })
    );
  }, [tasks]);

  useEffect(() => {
    setSelectedSkuIds((current) =>
      current.filter((skuId) => skus.some((sku) => sku.id === skuId))
    );
  }, [skus]);

  const rows = useMemo<MatrixRow[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    return skus
      .map((sku) => {
        const skuTasks = tasks
          .filter((t) => t.sku_id === sku.id)
          .sort((a, b) => a.slot_index - b.slot_index);
        const slots = Array.from({ length: 10 }, (_, idx) =>
          skuTasks.find((t) => t.slot_index === idx)
        );
        const brand = brands.find((b) => b.id === sku.brand_id);
        return { sku, brand, slots };
      })
      .filter(({ sku, slots }) => {
        if (q) {
          const hit =
            sku.sku_code.toLowerCase().includes(q) ||
            sku.product_name.toLowerCase().includes(q);
          if (!hit) return false;
        }
        if (statusFilter === 'failed') {
          return slots.some(
            (t) => t?.status === 'FAILED' || t?.status === 'TIMED_OUT'
          );
        }
        if (statusFilter === 'imagesPassed') {
          const images = slots.filter(
            (task): task is RenderTask => task !== undefined && task.task_type !== 'video'
          );
          return images.length > 0 && images.every(hasPassedImageQa);
        }
        if (statusFilter === 'active') {
          return slots.some(
            (t) =>
              t?.status === 'RENDERING' ||
              t?.status === 'QA_CHECK' ||
              t?.status === 'PENDING'
          );
        }
        return true;
      });
  }, [skus, tasks, brands, searchQuery, statusFilter]);

  const passedImageCount = tasks.filter(hasPassedImageQa).length;
  const imagePreviewCount = tasks.filter((task) =>
    task.task_type !== 'video' && task.status === 'COMPLETED' && task.image_check?.status === 'PREVIEW'
  ).length;
  const failedCount = useMemo(
    () =>
      tasks.filter(
        (t) => t.status === 'FAILED' || t.status === 'TIMED_OUT'
      ).length,
    [tasks]
  );
  const pausedVideoCount = useMemo(
    () =>
      tasks.filter(
        (t) => t.task_type === 'video' && t.status === 'PAUSED_FOR_APPROVAL'
      ).length,
    [tasks]
  );

  const queueFeed = useMemo(() => {
    const priority: Record<RenderTask['status'], number> = {
      RENDERING: 0,
      QA_CHECK: 1,
      PENDING: 2,
      FAILED: 3,
      TIMED_OUT: 3,
      PAUSED_FOR_APPROVAL: 4,
      CANCELLED: 4,
      COMPLETED: 5,
    };
    return [...tasks].sort((a, b) => priority[a.status] - priority[b.status]);
  }, [tasks]);

  const receiptQueueKey = tasks
    .filter((task) => ['CANCELLED', 'FAILED', 'TIMED_OUT', 'PAUSED_FOR_APPROVAL'].includes(task.status))
    .map((task) => `${task.id}:${task.status}`)
    .sort()
    .join(',');

  useEffect(() => {
    if (!queueDrawerOpen || !currentWorkspaceId || !receiptQueueKey) return;
    const controller = new AbortController();
    void fetchRenderReceipts(controller.signal).then((receipts) => {
      if (controller.signal.aborted) return;
      setReceiptState((previous) => ({
        workspaceId: currentWorkspaceId,
        entries: Object.fromEntries(receipts
          .filter((receipt) => previous?.workspaceId !== currentWorkspaceId
            || previous.entries[receipt.task_id]?.request_id !== receipt.request_id
            || !previous.entries[receipt.task_id]?.verified)
          .map((receipt) => [receipt.task_id, receipt])),
      }));
    }).catch(() => {
      if (controller.signal.aborted) return;
      setReceiptState((previous) => ({
        workspaceId: currentWorkspaceId,
        entries: previous?.workspaceId === currentWorkspaceId ? previous.entries : {},
        error: true,
      }));
    });
    return () => controller.abort();
  }, [currentWorkspaceId, queueDrawerOpen, receiptQueueKey]);

  const visibleReceipts = receiptState?.workspaceId === currentWorkspaceId ? receiptState : null;

  const stageFolderFiles = (files: File[]) => {
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) {
      setNotice({
        type: 'error',
        text: '未找到图片。请拖入按 SKU 子目录整理的文件夹。',
      });
      return;
    }
    setBatchImportFiles(images);
    setBatchImportOpen(true);
  };

  const handleFolderDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const files = await filesFromDataTransfer(event.dataTransfer);
    stageFolderFiles(files);
  };

  const toggleSceneTask = (taskId: string) => {
    setSelectedSceneTaskIds((current) =>
      current.includes(taskId)
        ? current.filter((id) => id !== taskId)
        : [...current, taskId]
    );
  };

  const toggleSkuSelection = (skuId: string) => {
    setSelectedSkuIds((current) =>
      current.includes(skuId)
        ? current.filter((id) => id !== skuId)
        : [...current, skuId]
    );
  };

  const toggleSkuConfig = (skuId: string) => {
    setExpandedConfigSkuIds((current) =>
      current.includes(skuId)
        ? current.filter((id) => id !== skuId)
        : [...current, skuId]
    );
  };

  const applyBatchBrand = async () => {
    if (selectedSkuIds.length === 0 || !batchBrandId) {
      setNotice({
        type: 'error',
        text: '请先勾选 SKU 并选择要应用的品牌基因。',
      });
      return;
    }
    setApplyingBatchBrand(true);
    try {
      let applied = 0;
      for (const skuId of selectedSkuIds) {
        if (await bindSkuBrand(skuId, batchBrandId)) applied += 1;
      }
      const failed = selectedSkuIds.length - applied;
      setNotice({
        type: failed > 0 ? 'error' : 'info',
        text:
          failed > 0
            ? `品牌应用完成：成功 ${applied} 个，失败 ${failed} 个`
            : `已将品牌基因应用到 ${applied} 个 SKU`,
      });
    } finally {
      setApplyingBatchBrand(false);
    }
  };

  const handleApproveSelectedVideos = async () => {
    if (selectedSceneTaskIds.length === 0) {
      setNotice({
        type: 'error',
        text: '请先勾选至少一张已达标场景图，作为视频首帧。',
      });
      return;
    }
    const approvalGroups = groupApprovedScenesBySku(tasks, selectedSceneTaskIds);

    setApprovingVideos(true);
    try {
      let enqueued = 0;
      for (const { skuId, sceneTaskIds: sceneIds } of approvalGroups) {
        enqueued += await approveVideosForSku(skuId, sceneIds);
      }
      if (enqueued > 0) setSelectedSceneTaskIds([]);
    } finally {
      setApprovingVideos(false);
    }
  };

  const handlePlanAndRun = async (sku: SkuProject) => {
    setPlanningSkuId(sku.id);
    try {
      await runVlmPlan(sku.id, true, sku.production_mode || 'image_and_video');
    } finally {
      setPlanningSkuId(null);
    }
  };

  const handleExportBundle = () => {
    const bundle = rows.map((r) => ({
      sku_code: r.sku.sku_code,
      product_name: r.sku.product_name,
      brand: r.brand?.name,
      competitor_layout_analysis: r.sku.competitor_layout_analysis,
      tasks: r.slots
        .filter((t): t is RenderTask => Boolean(t))
        .map((t) => ({
          slot: t.slot_index,
          type: t.task_type,
          workflow: t.workflow_key,
          status: t.status,
          qa_score: t.qa_score,
          output_url: t.output_url,
          overlay_copy_title: t.prompt_payload.overlay_copy_title,
          overlay_copy_sub: t.prompt_payload.overlay_copy_sub,
        })),
    }));
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jaaz_sku_matrix_bundle_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns = useMemo(
    () => [
      columnHelper.display({
        id: 'sku_info',
        header: 'SKU 批次与品牌基因',
        cell: (info) => {
          const { sku } = info.row.original;
          const isPlanning = planningSkuId === sku.id || sku.status === 'PLANNING';
          const isLocalizing = localizingSkuId === sku.id;
          const langCfg = getLanguageConfig(sku.target_lang || 'zh', localePresets);
          const styleKey: CopyStyleKey = sku.copy_style || langCfg.recommendedStyle;
          const styleLabel =
            COPY_STYLE_PRESETS.find((st) => st.key === styleKey)?.label.split(' · ')[0] ||
            styleKey;
          const modeLabel =
            PRODUCTION_MODE_OPTIONS.find(
              (m) => m.value === (sku.production_mode || 'image_and_video')
            )?.shortLabel || '图+视频';
          const brandName = info.row.original.brand?.name || '未绑定品牌';
          const configOpen = expandedConfigSkuIds.includes(sku.id);
          return (
            <div className="flex w-[248px] flex-col gap-2 py-0.5">
              <div>
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                  <input
                    type="checkbox"
                    checked={selectedSkuIds.includes(sku.id)}
                    onChange={() => toggleSkuSelection(sku.id)}
                    aria-label={`选择 ${sku.sku_code} 用于批量操作`}
                    className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded accent-[#E5A93C]"
                  />
                  <span className="truncate font-mono-tabular font-semibold text-[var(--ef-ink)]">
                    {sku.sku_code}
                  </span>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <span className="shrink-0">{skuStatusLabel(sku.status)}</span>
                  <span className="ml-auto shrink-0 rounded bg-[var(--ef-accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ef-accent)]">
                    {langCfg.nameZh}
                    {langCfg.direction === 'rtl' ? ' RTL' : ''}
                  </span>
                  {canUploadMedia && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => setEditingSkuId(sku.id)}
                        title={`编辑批次 ${sku.sku_code}`}
                        aria-label={`编辑 ${sku.sku_code}`}
                        className="rounded p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingTarget({ mode: 'single', sku })}
                        title={`删除批次 ${sku.sku_code}`}
                        aria-label={`删除 ${sku.sku_code}`}
                        className="rounded p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[#EF4444]/15 hover:text-[#DC2626] dark:hover:text-[#FCA5A5]"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
                <div
                  title={sku.localized_copy?.[langCfg.code]?.product_name || sku.product_name}
                  className="mt-1 truncate text-[13px] font-semibold text-[var(--ef-ink)]"
                >
                  {sku.localized_copy?.[langCfg.code]?.product_name || sku.product_name}
                </div>
              </div>

              <button
                type="button"
                aria-expanded={configOpen}
                onClick={() => toggleSkuConfig(sku.id)}
                className="flex w-full items-center justify-between gap-1.5 rounded-lg border border-transparent bg-[var(--ef-surface-subtle)] px-2 py-1 text-left text-[11px] text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)]"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <SlidersHorizontal className="h-3 w-3 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
                  <span className="truncate">
                    {brandName} · {styleLabel} · {modeLabel}
                  </span>
                </span>
                <ChevronDown
                  className={`h-3 w-3 shrink-0 text-[var(--ef-ink-muted)] transition-transform ${
                    configOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {configOpen && (
                <div className="space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2">
                  <select
                    aria-label={`为 ${sku.sku_code} 选择品牌基因`}
                    value={sku.brand_id}
                    onChange={(e) => void bindSkuBrand(sku.id, e.target.value)}
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                  >
                    {brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>

                  <div className="grid grid-cols-3 gap-1">
                    <select
                      aria-label={`为 ${sku.sku_code} 选择目标语种`}
                      value={langCfg.code}
                      onChange={(e) =>
                        void updateSkuLocalization(
                          sku.id,
                          e.target.value as SupportedLanguageCode,
                          styleKey
                        )
                      }
                      className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-1.5 py-1 text-[10px] text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                    >
                      {SUPPORTED_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.nameZh} ({l.code.toUpperCase()})
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`为 ${sku.sku_code} 选择文案风格`}
                      value={styleKey}
                      onChange={(e) =>
                        void updateSkuLocalization(
                          sku.id,
                          langCfg.code,
                          e.target.value as CopyStyleKey
                        )
                      }
                      className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-1.5 py-1 text-[10px] text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                    >
                      {COPY_STYLE_PRESETS.map((st) => (
                        <option key={st.key} value={st.key}>
                          {st.label.split(' · ')[0]}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`为 ${sku.sku_code} 选择生成类型`}
                      value={sku.production_mode || 'image_and_video'}
                      onChange={(e) =>
                        void updateSkuProduction(sku.id, {
                          production_mode: e.target.value as ProductionMode,
                        })
                      }
                      className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--ef-accent)] focus:border-[#E5A93C] focus:outline-none"
                    >
                      {PRODUCTION_MODE_OPTIONS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.shortLabel}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => openCanvasForSku(sku.id)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
                >
                  <GitBranch className="h-3 w-3" aria-hidden="true" />
                  画布
                </button>
                <button
                  type="button"
                  onClick={() => openProductFolder(sku.id)}
                  title={`打开产品专属文件夹：${sku.folder_path || sku.sku_code}`}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-accent-border)] hover:text-[var(--ef-ink)]"
                >
                  <FolderOpen className="h-3 w-3 text-[var(--ef-accent)]" aria-hidden="true" />
                  目录
                </button>
                <button
                  type="button"
                  disabled={isLocalizing}
                  title="按当前所选语言与风格翻译并校对全链路文案"
                  onClick={async () => {
                    setLocalizingSkuId(sku.id);
                    try {
                      await localizeSku(sku.id, langCfg.code, styleKey);
                    } finally {
                      setLocalizingSkuId(null);
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                >
                  {isLocalizing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Languages className="h-3 w-3 text-[var(--ef-accent)]" />
                  )}
                  转译
                </button>
                <button
                  type="button"
                  title="打开该 SKU 的上架发布弹窗"
                  onClick={() => openListingModal(sku.id)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <PackageCheck className="h-3 w-3 text-[var(--ef-accent)]" aria-hidden="true" />
                  上架
                </button>
                <button
                  type="button"
                  disabled={isPlanning}
                  onClick={() => void handlePlanAndRun(sku)}
                  className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--ef-accent-tint)] px-2 py-1 text-[11px] font-semibold text-[var(--ef-accent)] transition-colors hover:bg-[#E5A93C]/25 disabled:opacity-50"
                >
                  {isPlanning ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                  )}
                  {isPlanning
                    ? '策划中...'
                    : sku.production_mode === 'video_only'
                    ? 'AI 生视频'
                    : 'AI 出图'}
                </button>
              </div>
            </div>
          );
        },
      }),
      columnHelper.display({
        id: 'source_image',
        header: '货源底图',
        cell: (info) => {
          const { sku } = info.row.original;
          return (
            <div className="py-0.5">
              <div className="relative h-[94px] w-[84px] overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] shadow-[var(--ef-shadow-sm)]">
                <SafeImage
                  src={sku.cutout_image_url || sku.source_images[0]}
                  alt={`${sku.product_name} 货源原图`}
                  fallbackLabel="待上传"
                />
                <div
                  data-photo-scrim="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-1.5 pb-1 pt-4 text-[10px] font-medium text-white/95"
                >
                  原图
                </div>
              </div>
            </div>
          );
        },
      }),
      ...SLOT_HEADERS.map((label, slotIdx) =>
        columnHelper.display({
          id: `slot_${slotIdx}`,
          header: label,
          cell: (info) => {
            const { sku } = info.row.original;
            const task = info.row.original.slots[slotIdx];
            if (!task) {
              return (
                <div className="flex h-[94px] w-[84px] items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)]/50 text-[10px] text-[var(--ef-ink-subtle)]">
                  未分配
                </div>
              );
            }

            const isBusy =
              task.status === 'RENDERING' ||
              task.status === 'QA_CHECK' ||
              task.status === 'PENDING';
            const isVideoGate =
              task.task_type === 'video' && task.status === 'PAUSED_FOR_APPROVAL';
            const hasExternalVideo = task.video_check?.origin === 'external_upload';
            const canCancel =
              task.status === 'PENDING' ||
              task.status === 'RENDERING' ||
              task.status === 'QA_CHECK' ||
              task.status === 'PAUSED_FOR_APPROVAL';
            const sceneSelectable =
              task.task_type === 'scene' &&
              Boolean(task.output_url) &&
              canApproveScene(task.status, task.image_check, task.qa_feedback, task.media_review);
            const sceneSelected = selectedSceneTaskIds.includes(task.id);
            const canInspectMedia = Boolean(task.output_url && task.status === 'COMPLETED' && (
              task.task_type === 'video' ? task.video_check?.status === 'DECODED' : task.image_check?.status === 'PASSED'
            ));
            const approvedScene = tasks
              .filter(
                (candidate) =>
                  candidate.sku_id === sku.id &&
                  candidate.task_type === 'scene' &&
                  Boolean(candidate.output_url) &&
                  canApproveScene(candidate.status, candidate.image_check, candidate.qa_feedback, candidate.media_review)
              )
              .sort((a, b) => (b.qa_score ?? 0) - (a.qa_score ?? 0))[0];

            const hasOutputPreview = Boolean(task.output_url && task.task_type !== 'video');
            const statusText = canInspectMedia
              ? task.media_review?.status === 'APPROVED'
                ? '审校通过'
                : task.media_review?.status === 'REJECTED'
                ? '已退回'
                : '待审校'
              : getStatusText(task);

            return (
              <div className="py-0.5">
                <div
                  onDoubleClick={() => {
                    if (task.output_url && task.task_type !== 'video') {
                      openStudioForTask(task.id);
                    }
                  }}
                  title={task.qa_feedback || task.title}
                  className={`group relative h-[94px] w-[84px] overflow-hidden rounded-xl border transition-all ${
                    hasOutputPreview
                      ? 'bg-[#0D1017] shadow-[var(--ef-shadow-sm)]'
                      : 'bg-[var(--ef-surface-subtle)]'
                  } ${
                    task.status === 'FAILED'
                      ? 'border-[#EF4444]/55'
                      : sceneSelected
                      ? 'border-[#6366F1] ring-2 ring-[#6366F1]/30'
                      : isVideoGate
                      ? 'border-[#6366F1]/35'
                      : task.status === 'RENDERING' || task.status === 'QA_CHECK'
                      ? 'border-[#E5A93C]/70'
                      : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                  }`}
                >
                  {hasOutputPreview ? (
                    <SafeImage
                      src={task.output_url}
                      alt={task.title}
                      fallbackLabel={label}
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 pb-4 text-center text-[var(--ef-ink-muted)]">
                      {task.status === 'RENDERING' || task.status === 'QA_CHECK' ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--ef-accent)]" />
                      ) : task.task_type === 'video' ? (
                        <Film className="h-4 w-4 text-[#6366F1]" />
                      ) : (
                        <Wand2 className="h-3.5 w-3.5 opacity-40" />
                      )}
                      {(task.video_plan || task.video_check?.provider) && (
                        <span className="w-full truncate font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                          {task.video_plan
                            ? `${task.video_plan.aspect_ratio} · ${task.video_plan.video_duration}`
                            : task.video_check?.provider
                            ? EXTERNAL_MEDIA_PROVIDER_LABEL[task.video_check.provider]
                            : ''}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Bottom status badge: dark photo scrim on outputs, clean light footer on empty tiles */}
                  {hasOutputPreview ? (
                    <div
                      data-photo-scrim="true"
                      className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 via-black/40 to-transparent px-1.5 pb-1 pt-4 text-[10px]"
                    >
                      <span
                        className={`truncate font-mono-tabular font-medium ${getScoreScrimTone(
                          task
                        )}`}
                      >
                        {statusText}
                      </span>
                      {task.retry_count > 0 && (
                        <span className="font-mono-tabular text-white/75">
                          r{task.retry_count}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between px-1.5 pb-1.5 text-[10px]">
                      <span
                        className={`truncate font-mono-tabular font-medium ${getScoreScrimTone(
                          task
                        )}`}
                      >
                        {statusText}
                      </span>
                      {task.retry_count > 0 && (
                        <span className="font-mono-tabular text-[var(--ef-ink-muted)]">
                          r{task.retry_count}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Hover / Focus Action Overlay */}
                  <div
                    data-photo-scrim="true"
                    className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-slate-950/78 opacity-0 backdrop-blur-[2px] transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    {canInspectMedia && (
                      <button
                        type="button"
                        onClick={() => setReviewTarget({ skuId: sku.id, id: task.id, kind: 'task', label: task.title })}
                        className="w-16 rounded-md border border-white/25 bg-white/15 py-1 text-[10px] font-medium text-white hover:bg-white/25"
                      >
                        素材审校
                      </button>
                    )}
                    {task.output_url && task.task_type !== 'video' && (
                      <button
                        type="button"
                        onClick={() => openStudioForTask(task.id)}
                        className="w-16 rounded-md bg-[#E5A93C] py-1 text-[10px] font-semibold text-[#111827] hover:bg-[#EEB854]"
                      >
                        精修排版
                      </button>
                    )}
                    {!hasExternalVideo && (
                      <button
                        type="button"
                        disabled={
                          (isBusy && task.status !== 'PENDING') ||
                          (isVideoGate && !approvedScene)
                        }
                        onClick={() => {
                          if (isVideoGate && approvedScene) {
                            void approveVideosForSku(sku.id, [approvedScene.id]);
                            return;
                          }
                          void enqueueTask(task.id);
                        }}
                        className="w-16 rounded-md border border-white/25 bg-white/15 py-1 text-[10px] font-medium text-white hover:bg-white/25 disabled:opacity-50"
                      >
                        {isVideoGate
                          ? approvedScene
                            ? '最佳首帧放行'
                            : '缺少场景图'
                          : task.output_url
                          ? '重跑'
                          : '生成'}
                      </button>
                    )}
                    {canCancel && (
                      <button
                        type="button"
                        onClick={() => void cancelTask(task.id)}
                        className="inline-flex w-16 items-center justify-center gap-1 rounded-md border border-[#EF4444]/50 bg-[#EF4444]/25 py-1 text-[10px] font-medium text-[#FEE2E2] hover:bg-[#EF4444]/35"
                      >
                        <X className="h-2.5 w-2.5" />
                        取消
                      </button>
                    )}
                  </div>

                  {canUploadMedia && canImportVideo(task) && (
                    <button
                      type="button"
                      onClick={() => setVideoImport({ task, workspaceId: currentWorkspaceId })}
                      aria-label={`${hasExternalVideo ? '替换' : '导入'} ${task.title} 成片`}
                      className="absolute right-1 top-1 z-10 min-h-5 rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface)]/95 px-1.5 text-[9px] font-medium text-[var(--ef-ink-secondary)] shadow-[var(--ef-shadow-sm)] hover:text-[var(--ef-ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                    >
                      {hasExternalVideo ? '替换成片' : '导入成片'}
                    </button>
                  )}

                  {sceneSelectable && (
                    <label
                      title="勾选为视频首帧"
                      className={`absolute left-1.5 top-1.5 z-20 flex h-5 w-5 cursor-pointer items-center justify-center rounded-md border backdrop-blur-sm transition-all ${
                        sceneSelected
                          ? 'border-[#A5B4FC] bg-[#6366F1] text-white opacity-100'
                          : 'border-white/40 bg-black/50 text-transparent opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-white'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={sceneSelected}
                        onChange={() => toggleSceneTask(task.id)}
                        aria-label={`选择 ${task.title} 作为视频首帧`}
                        className="sr-only"
                      />
                      <span aria-hidden="true" className="text-[11px] font-bold">
                        ✓
                      </span>
                    </label>
                  )}
                </div>
              </div>
            );
          },
        })
      ),
    ],
    [
      brands,
      localePresets,
      planningSkuId,
      localizingSkuId,
      selectedSkuIds,
      expandedConfigSkuIds,
      selectedSceneTaskIds,
      tasks,
      approveVideosForSku,
      enqueueTask,
      cancelTask,
      canUploadMedia,
      currentWorkspaceId,
    ]
  );

  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });
  const tableRows = table.getRowModel().rows;

  useEffect(() => {
    const element = matrixScrollRef.current;
    if (!element) return;
    const update = () => {
      setVirtualScrollTop(element.scrollTop);
      setVirtualViewportHeight(element.clientHeight || 800);
      const firstRow = element.querySelector<HTMLElement>(
        'tbody tr[data-matrix-row="true"]'
      );
      const measured = firstRow?.getBoundingClientRect().height ?? 0;
      if (measured >= 72 && measured <= 260) {
        setVirtualRowHeight(Math.ceil(measured));
      }
    };
    element.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    const frame = requestAnimationFrame(update);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [tableRows.length, statePagination?.has_more]);

  const virtualWindow = calculateVirtualWindow({
    rowCount: tableRows.length,
    scrollTop: virtualScrollTop,
    viewportHeight: virtualViewportHeight,
    rowHeight: virtualRowHeight,
    overscan: 4,
  });
  const virtualRows = tableRows.slice(
    virtualWindow.start,
    virtualWindow.end
  );

  return (
    <div
      className="relative flex h-full flex-col overflow-hidden bg-[#090A0D]"
      onDragEnter={(event) => {
        if (event.dataTransfer.types.includes('Files')) setDragActive(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragActive(false);
        }
      }}
      onDrop={(event) => void handleFolderDrop(event)}
    >
      <input
        ref={folderInputRef}
        type="file"
        multiple
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          stageFolderFiles(
            event.target.files ? Array.from(event.target.files) : []
          );
          event.target.value = '';
        }}
      />
      {/* Unified Executive Telemetry Bar (KPIs + Inline Engine Pill + AI Triage) */}
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
          <div className="flex items-baseline gap-2">
            <span className="text-[11px] text-[var(--ef-ink-muted)]">SKU 批次</span>
            <span className="font-mono-tabular text-base font-semibold text-[var(--ef-ink)]">
              {statePagination?.total ?? skus.length}
            </span>
          </div>
          <span className="hidden h-3.5 w-px bg-[var(--ef-border-strong)] sm:inline-block" aria-hidden="true" />
          <div className="flex items-baseline gap-2">
            <span className="text-[11px] text-[var(--ef-ink-muted)]">队列并发</span>
            <span className="font-mono-tabular text-base font-semibold text-[var(--ef-ink)]">
              {queue.activeJobs}/{queue.maxJobs}
            </span>
            <span className="text-[11px] text-[var(--ef-ink-muted)]">
              排队 {queue.queuedJobs}
            </span>
          </div>
          <span className="hidden h-3.5 w-px bg-[var(--ef-border-strong)] sm:inline-block" aria-hidden="true" />
          <div role="group" aria-label="图片质检统计" className="flex items-baseline gap-2">
            <span className="text-[11px] text-[var(--ef-ink-muted)]">视觉质检通过</span>
            <span className="font-mono-tabular text-base font-semibold text-[#15803D] dark:text-[#22C55E]">
              {passedImageCount}
            </span>
            <span className="text-[11px] text-[var(--ef-ink-muted)]">
              本地预览 {imagePreviewCount}
            </span>
          </div>
          <span className="hidden h-3.5 w-px bg-[var(--ef-border-strong)] sm:inline-block" aria-hidden="true" />
          <div className="flex items-baseline gap-2">
            <span className="text-[11px] text-[var(--ef-ink-muted)]">拦截 / 待审视频</span>
            <span className="font-mono-tabular text-base font-semibold">
              <span className={failedCount > 0 ? 'text-[#B91C1C] dark:text-[#EF4444]' : 'text-[var(--ef-ink-muted)]'}>
                {failedCount}
              </span>
              <span className="mx-1 text-xs font-normal text-[var(--ef-ink-subtle)]">/</span>
              <span className={pausedVideoCount > 0 ? 'text-[#4338CA] dark:text-[#818CF8]' : 'text-[var(--ef-ink-muted)]'}>
                {pausedVideoCount}
              </span>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {runtimeStatus?.preview_only && !previewBannerDismissed && (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#F59E0B]/30 bg-[#F59E0B]/[0.09] px-2.5 py-1 text-[11px] text-[#B45309] dark:text-[#FCD34D]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" aria-hidden="true" />
              <span>本地预览模式</span>
              <button
                type="button"
                onClick={() => setEngineDrawerOpen(true, 'engine')}
                className="font-semibold underline decoration-current/40 underline-offset-2 hover:decoration-current"
              >
                接入云端引擎
              </button>
              <button
                type="button"
                aria-label="忽略离线预览提示"
                onClick={() => setPreviewBannerDismissed(true)}
                className="ml-0.5 rounded-full p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() =>
              openCopilot({
                prompt: `帮我诊断当前批量矩阵的 ${skus.length} 个 SKU 生产进度（通过 ${passedImageCount}、预览 ${imagePreviewCount}、失败 ${failedCount}、待审视频 ${pausedVideoCount}），给出最优先的下一步动作`,
              })
            }
            className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-accent-border)] hover:text-[var(--ef-ink)]"
          >
            <Sparkles className="h-3 w-3 text-[#E5A93C]" aria-hidden="true" />
            AI 诊断矩阵
          </button>
        </div>
      </div>

      {/* Airy Workspace Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3.5 pb-1 sm:px-6">
        <div className="flex w-full flex-wrap items-center gap-2.5 sm:w-auto">
          <div className="relative w-full sm:w-auto">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ef-ink-muted)]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索 SKU 或商品名称..."
              className="h-8 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] pl-8 pr-3 text-xs text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[#E5A93C] focus:outline-none sm:w-52"
            />
          </div>

          <div
            role="group"
            aria-label="矩阵状态筛选"
            className="flex items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-0.5 shadow-[var(--ef-shadow-sm)]"
          >
            {(
              [
                { id: 'all', label: '全部批次' },
                { id: 'active', label: '队列执行中' },
                { id: 'failed', label: `失败格 (${failedCount})` },
                { id: 'imagesPassed', label: '图片已达标' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={statusFilter === tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)]'
                    : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            className={`flex items-center gap-1.5 rounded-xl border px-1.5 py-0.5 transition-all ${
              selectedSkuIds.length > 0
                ? 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)]'
                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-sm)]'
            }`}
          >
            {selectedSkuIds.length > 0 && (
              <span className="px-1 text-[11px] font-medium text-[var(--ef-accent)]">
                已选 {selectedSkuIds.length}
              </span>
            )}
            <select
              aria-label="批量品牌基因"
              value={batchBrandId}
              onChange={(event) => setBatchBrandId(event.target.value)}
              className="h-7 max-w-36 rounded-lg border border-transparent bg-transparent px-2 text-[11px] text-[var(--ef-ink-secondary)] focus:border-[#E5A93C] focus:outline-none"
            >
              <option value="">批量品牌基因</option>
              {brands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={
                selectedSkuIds.length === 0 ||
                !batchBrandId ||
                applyingBatchBrand
              }
              onClick={() => void applyBatchBrand()}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#E5A93C] px-2.5 text-[11px] font-semibold text-[#111827] hover:bg-[#EEB854] disabled:cursor-not-allowed disabled:border disabled:border-[var(--ef-border-strong)] disabled:bg-[var(--ef-surface-subtle)] disabled:text-[var(--ef-ink-secondary)] disabled:opacity-75"
            >
              {applyingBatchBrand && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              批量应用
            </button>
            {canUploadMedia && selectedSkuIds.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={batchPlanning}
                  onClick={async () => {
                    setBatchPlanning(true);
                    try {
                      for (const id of selectedSkuIds) {
                        const target = skus.find((item) => item.id === id);
                        if (target) await handlePlanAndRun(target);
                      }
                      setNotice({
                        type: 'info',
                        text: `已为选中的 ${selectedSkuIds.length} 个 SKU 启动 AI 策划与出图`,
                      });
                    } finally {
                      setBatchPlanning(false);
                    }
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-accent-border)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-semibold text-[var(--ef-accent)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                >
                  {batchPlanning ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                  )}
                  批量 AI 出图
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targets = skus.filter((item) =>
                      selectedSkuIds.includes(item.id)
                    );
                    if (targets.length > 0) {
                      setDeletingTarget({ mode: 'batch', skus: targets });
                    }
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-2.5 text-[11px] font-semibold text-[#DC2626] hover:bg-[#EF4444]/15 dark:text-[#FCA5A5]"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  批量删除 ({selectedSkuIds.length})
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-3 text-xs font-medium text-[var(--ef-accent)] transition-colors hover:bg-[#E5A93C]/20"
          >
            <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
            导入 SKU 文件夹
          </button>

          <button
            type="button"
            onClick={() => setQueueDrawerOpen((v) => !v)}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-xs font-medium transition-colors ${
              queueDrawerOpen
                ? 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] shadow-[var(--ef-shadow-sm)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            渲染队列
          </button>

          <button
            type="button"
            disabled={selectedSceneTaskIds.length === 0 || approvingVideos}
            title={
              selectedSceneTaskIds.length > 0
                ? `使用已勾选的 ${selectedSceneTaskIds.length} 张场景图放行视频`
                : '请先在场景图格左上角勾选达标图片'
            }
            onClick={() => void handleApproveSelectedVideos()}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed ${
              selectedSceneTaskIds.length > 0
                ? 'border-[#6366F1]/40 bg-[#6366F1]/15 text-[#4338CA] hover:bg-[#6366F1]/25 dark:text-[#C7D2FE]'
                : pausedVideoCount > 0
                ? 'border-[#6366F1]/25 bg-[#6366F1]/[0.06] text-[#4338CA] dark:text-[#C7D2FE] disabled:opacity-80'
                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] disabled:opacity-75'
            }`}
          >
            {approvingVideos ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {selectedSceneTaskIds.length > 0
              ? `用所选首帧转视频 (${selectedSceneTaskIds.length})`
              : `待审批视频 (${pausedVideoCount})`}
          </button>

          <button
            type="button"
            onClick={() => void retryAllFailed()}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-xs font-medium transition-colors ${
              failedCount > 0
                ? 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#B91C1C] hover:bg-[#EF4444]/15 dark:text-[#FCA5A5]'
                : 'border-transparent text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            仅重跑失败格 ({failedCount})
          </button>

          <button
            type="button"
            onClick={handleExportBundle}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-xs font-medium text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            导出清单
          </button>
        </div>
      </div>

      {/* Main Matrix Table */}
      <div
        ref={matrixScrollRef}
        className="flex-1 overflow-auto px-4 py-3 sm:px-6"
      >
        {rows.length === 0 ? (
          <div className="flex min-h-[300px] flex-col items-center justify-center rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-6 py-8 text-center shadow-[var(--ef-shadow-card)]">
            <p className="text-sm font-semibold text-[var(--ef-ink)]">
              {skus.length === 0 ? '从第一件商品开始视觉生产' : '当前筛选条件下暂无 SKU 批次'}
            </p>
            <p className="mt-1 text-xs text-[var(--ef-ink-muted)]">
              {skus.length === 0
                ? '支持上传单张货源图或拖入整个 SKU 文件夹，按目标市场配方自动规划 10 格分镜。'
                : '可切换上方状态筛选或清空搜索关键词查看全部批次。'}
            </p>
            {skus.length === 0 && (
              <div className="mt-5 grid w-full max-w-xl grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
                {[
                  ['01 建品录图', '上传货源实拍图并选 Ozon / Amazon / TikTok 配方'],
                  ['02 出图精修', 'AI 生成分镜后在精修台调色、改字、多语转译'],
                  ['03 审校出海', '双人对照原图审校，一键导出合规套图或提交上架'],
                ].map(([stepTitle, stepDesc]) => (
                  <div
                    key={stepTitle}
                    className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3"
                  >
                    <div className="text-xs font-semibold text-[var(--ef-ink)]">{stepTitle}</div>
                    <div className="mt-1 text-[11px] leading-relaxed text-[var(--ef-ink-muted)]">
                      {stepDesc}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {skus.length > 0 ? (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all');
                    setSearchQuery('');
                  }}
                  className="rounded-xl bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111827] shadow-[var(--ef-shadow-sm)] hover:bg-[#EEB854]"
                >
                  重置筛选，查看全部 {skus.length} 个批次
                </button>
              </div>
            ) : (
              (!currentUser || currentUser.role === 'admin' || currentUser.role === 'editor') && (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    disabled={!currentUser}
                    title={!currentUser ? '请先登录后再新建批次' : undefined}
                    onClick={() => setNewSkuModalOpen(true)}
                    className="rounded-xl bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111827] shadow-[var(--ef-shadow-sm)] hover:bg-[#EEB854] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    新建首个 SKU 批次
                  </button>
                  {currentUser && (
                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-4 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                    >
                      批量导入 SKU 文件夹
                    </button>
                  )}
                </div>
              )
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)]">
            <table
              className="w-max min-w-full border-collapse text-left"
              aria-rowcount={tableRows.length}
            >
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr
                    key={headerGroup.id}
                    className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]/75"
                  >
                    {headerGroup.headers.map((header) => (
                      <th
                        key={header.id}
                        className={`px-2.5 py-2.5 text-[11px] font-medium text-[var(--ef-ink-muted)] whitespace-nowrap ${
                          header.column.id === 'sku_info'
                            ? 'bg-[var(--ef-surface-subtle)] pl-4 pr-3 sm:sticky sm:left-0 sm:z-20 sm:shadow-[var(--ef-shadow-sticky)]'
                            : ''
                        }`}
                      >
                        {header.isPlaceholder
                          ? null
                          : flexRender(
                              header.column.columnDef.header,
                              header.getContext()
                            )}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-[var(--ef-divider)]">
                {virtualWindow.topPadding > 0 && (
                  <tr aria-hidden="true">
                    <td
                      colSpan={table.getVisibleLeafColumns().length}
                      style={{ height: virtualWindow.topPadding, padding: 0 }}
                    />
                  </tr>
                )}
                {virtualRows.map((row) => (
                  <tr
                    key={row.id}
                    data-matrix-row="true"
                    className="group transition-colors hover:bg-[var(--ef-surface-subtle)]/55"
                  >
                    {row.getVisibleCells().map((cell) => (
                      <td
                        key={cell.id}
                        className={`px-2 py-3 align-top ${
                          cell.column.id === 'sku_info'
                            ? 'bg-[var(--ef-surface)] pl-4 pr-3 group-hover:bg-[var(--ef-surface-subtle)] sm:sticky sm:left-0 sm:z-10 sm:shadow-[var(--ef-shadow-sticky)]'
                            : ''
                        }`}
                      >
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext()
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
                {virtualWindow.bottomPadding > 0 && (
                  <tr aria-hidden="true">
                    <td
                      colSpan={table.getVisibleLeafColumns().length}
                      style={{ height: virtualWindow.bottomPadding, padding: 0 }}
                    />
                  </tr>
                )}
              </tbody>
            </table>
            {statePagination?.has_more && (
              <div className="flex items-center justify-between border-t border-[var(--ef-border)] px-4 py-3 text-[11px] text-[var(--ef-ink-muted)]">
                <span>
                  已加载 {skus.length}/{statePagination.total} 个 SKU
                </span>
                <button
                  type="button"
                  onClick={() => void loadMoreSkus()}
                  className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 font-medium text-[var(--ef-ink-secondary)] hover:border-[var(--ef-accent-border)] hover:text-[var(--ef-ink)]"
                >
                  加载更多
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* YingCe Right Slide-Over Async Queue Monitor Drawer */}
      {queueDrawerOpen && (
        <aside aria-labelledby="matrix-queue-title" className="absolute bottom-0 right-0 top-0 z-30 flex w-full max-w-[360px] flex-col border-l border-white/[0.09] bg-[#11131A]/96 backdrop-blur-md shadow-[-20px_0_50px_rgba(0,0,0,0.55)]">
          <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3.5">
            <div>
              <h2 id="matrix-queue-title" className="text-xs font-semibold text-[#F3F4F6]">
                渲染任务队列
              </h2>
              <p className="mt-0.5 font-mono-tabular text-[11px] text-[#7C8496]">
                并发 {queue.activeJobs}/{queue.maxJobs} · 排队 {queue.queuedJobs}
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭任务队列"
              onClick={() => setQueueDrawerOpen(false)}
              className="rounded-lg p-1 text-[#7C8496] hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 divide-y divide-white/[0.06] overflow-y-auto">
            {visibleReceipts?.error && (
              <p role="status" className="px-4 py-2 text-xs text-[#FCA5A5]">未能读取待核对回执，请重新打开任务队列。</p>
            )}
            {queueFeed.length === 0 && (
              <div className="px-4 py-10 text-center text-xs text-[#7C8496]">
                队列里还没有任务。在矩阵里策划或重跑后，进度会显示在这里。
              </div>
            )}
            {queueFeed.map((t) => {
              const sku = skus.find((s) => s.id === t.sku_id);
              const isBusy = t.status === 'RENDERING' || t.status === 'QA_CHECK';
              const hasExternalVideo = t.video_check?.origin === 'external_upload';
              const receipt = visibleReceipts?.entries[t.id];
              const awaitingReceipt = Boolean(receipt && !receipt.verified);
              const unsubmitted = t.status === 'PENDING' && !t.queue_generation;
              const queueStatus = awaitingReceipt && receipt?.restored
                ? '待核对'
                : unsubmitted ? '未提交' : taskStatusLabel(t.status);
              return (
                <div key={t.id} className="flex items-start gap-3 p-3.5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/[0.08] bg-[#090A0D]">
                    {t.task_type === 'video' ? <Film className="h-4 w-4 text-[#818CF8]" /> : <SafeImage src={t.output_url} alt={t.title} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-[#F3F4F6]">
                        {t.title}
                      </span>
                      <span
                        className={`shrink-0 font-mono-tabular text-[11px] font-medium ${
                          t.status === 'FAILED'
                            ? 'text-[#EF4444]'
                            : t.status === 'COMPLETED'
                            ? 'text-[#22C55E]'
                            : t.status === 'PAUSED_FOR_APPROVAL'
                            ? 'text-[#818CF8]'
                            : 'text-[#E5A93C]'
                        }`}
                      >
                        {queueStatus}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#7C8496]">
                      <span className="font-mono-tabular">{sku?.sku_code}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{t.workflow_key}</span>
                    </div>
                    {t.qa_feedback && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-[#9CA3AF]">
                        {t.qa_feedback}
                      </p>
                    )}
                    {receipt && !isBusy && t.status !== 'PENDING' && t.status !== 'COMPLETED' && (
                      <RenderReceiptReview key={receipt.request_id} receipt={receipt}
                        canVerify={canUploadMedia} verified={Boolean(receipt.verified)}
                        onVerified={() => setReceiptState((state) => {
                          if (state?.workspaceId !== currentWorkspaceId || state.entries[t.id]?.request_id !== receipt.request_id) return state;
                          return { ...state, entries: { ...state.entries, [t.id]: { ...receipt, verified: true } } };
                        })} />
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {canUploadMedia && canImportVideo(t) && (
                        <button type="button" onClick={() => setVideoImport({ task: t, workspaceId: currentWorkspaceId })}
                          className="rounded border border-white/15 bg-[#181B24] px-2 py-1 text-xs text-[#E5E7EB] hover:text-white">
                          {hasExternalVideo ? '替换成片' : '导入成片'}
                        </button>
                      )}
                      {hasExternalVideo && t.video_check?.status === 'DECODED' && (
                        <button type="button" onClick={() => setReviewTarget({ skuId: t.sku_id, id: t.id, kind: 'task', label: t.title })}
                          className="rounded border border-white/15 bg-[#181B24] px-2 py-1 text-xs text-[#E5E7EB] hover:text-white">
                          素材审校
                        </button>
                      )}
                      {!hasExternalVideo && (t.task_type === 'video' && t.status === 'PAUSED_FOR_APPROVAL' ? (
                        <button
                          type="button"
                          disabled={isBusy || awaitingReceipt}
                          title="在矩阵中勾选达标场景图作为首帧后放行视频"
                          onClick={() => {
                            const bestScene = tasks
                              .filter(
                                (item) =>
                                  item.sku_id === t.sku_id &&
                                  item.task_type === 'scene' &&
                                  item.status === 'COMPLETED' &&
                                  Boolean(item.output_url)
                              )
                              .sort((a, b) => (b.qa_score ?? 0) - (a.qa_score ?? 0))[0];
                            if (bestScene) {
                              void approveVideosForSku(t.sku_id, [bestScene.id]);
                            } else {
                              setNotice({
                                type: 'error',
                                text: '请先生成并达标至少一张场景图，再放行视频任务',
                              });
                            }
                          }}
                          className="rounded border border-[#6366F1]/40 bg-[#6366F1]/15 px-2 py-0.5 text-[11px] text-[#C7D2FE] hover:bg-[#6366F1]/25 disabled:opacity-50"
                        >
                          首帧放行
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy || awaitingReceipt}
                          onClick={() => void enqueueTask(t.id)}
                          className="rounded border border-white/[0.1] bg-[#181B24] px-2 py-0.5 text-[11px] text-[#D1D5DB] hover:text-white disabled:opacity-50"
                        >
                          {unsubmitted ? '加入队列' : '重跑'}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => openCanvasForSku(t.sku_id)}
                        className="rounded px-2 py-0.5 text-[11px] text-[#7C8496] hover:text-white"
                      >
                        定位节点
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </aside>
      )}

      <BatchFolderImportModal
        open={batchImportOpen}
        initialFiles={batchImportFiles}
        brands={brands}
        onClose={() => {
          setBatchImportOpen(false);
          setBatchImportFiles([]);
        }}
      />
      {editingSkuId &&
        (() => {
          const targetSku = skus.find((item) => item.id === editingSkuId);
          if (!targetSku) return null;
          return (
            <EditSkuModal
              sku={targetSku}
              onClose={() => setEditingSkuId(null)}
              onRequestDelete={
                canUploadMedia
                  ? (sku) => {
                      setEditingSkuId(null);
                      setDeletingTarget({ mode: 'single', sku });
                    }
                  : undefined
              }
            />
          );
        })()}
      {deletingTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="确认删除 SKU 批次"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deletingBusy) {
              setDeletingTarget(null);
            }
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-5 text-[var(--ef-ink)] shadow-[0_24px_64px_rgba(0,0,0,0.45)]">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EF4444]/12 text-[#DC2626] dark:text-[#FCA5A5]">
                <Trash2 className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-[var(--ef-ink)]">
                  {deletingTarget.mode === 'single'
                    ? `删除批次「${deletingTarget.sku.sku_code}」？`
                    : `批量删除 ${deletingTarget.skus.length} 个 SKU 批次？`}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ef-ink-muted)]">
                  {deletingTarget.mode === 'single'
                    ? `将同时移除「${deletingTarget.sku.product_name}」关联的 10 格分镜任务、画布草稿与精修记录，操作不可恢复。`
                    : `将同时移除以下批次及其关联分镜与精修记录，操作不可恢复：`}
                </p>
                {deletingTarget.mode === 'batch' && (
                  <div className="mt-2 max-h-28 overflow-y-auto rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                    {deletingTarget.skus
                      .map((item) => `${item.sku_code} · ${item.product_name}`)
                      .join('\n')}
                  </div>
                )}
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={deletingBusy}
                onClick={() => setDeletingTarget(null)}
                className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deletingBusy}
                onClick={async () => {
                  setDeletingBusy(true);
                  try {
                    const ok =
                      deletingTarget.mode === 'single'
                        ? await deleteSku(deletingTarget.sku.id)
                        : await batchDeleteSkus(
                            deletingTarget.skus.map((item) => item.id)
                          );
                    if (ok) {
                      if (deletingTarget.mode === 'batch') {
                        setSelectedSkuIds([]);
                      } else {
                        setSelectedSkuIds((prev) =>
                          prev.filter((id) => id !== deletingTarget.sku.id)
                        );
                      }
                      setDeletingTarget(null);
                    }
                  } finally {
                    setDeletingBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#EF4444] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#DC2626] disabled:opacity-60"
              >
                {deletingBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
      {videoImport && videoImport.workspaceId === currentWorkspaceId && (
        <ExternalVideoDialog
          task={videoImport.task}
          ratio={videoImport.task.video_plan?.aspect_ratio ?? (['16:9', '9:16'].includes(videoImport.task.prompt_payload.aspect_ratio ?? '')
            ? videoImport.task.prompt_payload.aspect_ratio! : engineConfig.default_video_aspect)}
          duration={videoImport.task.video_plan?.video_duration ?? videoImport.task.prompt_payload.video_duration ?? engineConfig.default_video_duration}
          onClose={() => setVideoImport(null)}
          onImported={(task) => {
            if (videoImport.workspaceId !== useWorkbenchStore.getState().currentWorkspaceId) return;
            setVideoImport(null);
            setNotice({ type: 'info', text: '成片已导入，等待素材审校' });
            void refreshSkus([task.sku_id]);
          }}
        />
      )}
      {reviewTarget && (
        <MediaReviewDialog target={reviewTarget} canReview={Boolean(currentUser && currentUser.role !== 'viewer')}
          onClose={() => setReviewTarget(null)}
          onReviewed={(review) => {
            setReviewTarget(null);
            setNotice({ type: 'info', text: review.status === 'APPROVED' ? '素材审校已通过' : '素材已退回' });
            void fetchState();
          }}
        />
      )}

      {dragActive && (
        <div className="pointer-events-none absolute inset-3 z-[60] flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#E5A93C] bg-[#090A0D]/88 text-center backdrop-blur-sm">
          <FolderUp className="h-9 w-9 text-[#E5A93C]" />
          <p className="mt-3 text-sm font-semibold text-[#F3F4F6]">
            松开以解析 SKU 文件夹
          </p>
          <p className="mt-1 text-xs text-[#9CA3AF]">
            每个子目录生成一行，竞品目录自动识别
          </p>
        </div>
      )}
    </div>
  );
}
