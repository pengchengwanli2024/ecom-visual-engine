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
  ShieldCheck,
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
import { runComplianceAudit } from '../api/creative';
import { fetchEngineRuntimeStatus, type EngineRuntimeStatus } from '../api/engine';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import {
  canApproveScene,
  filesFromDataTransfer,
  groupApprovedScenesBySku,
} from '../utils/board';
import type {
  BrandPreset,
  ComplianceAuditResult,
  ComputeRoutingPolicy,
  CopyStyleKey,
  ProductionMode,
  RenderTask,
  SkuProject,
  SupportedLanguageCode,
} from '../types/workbench';
import { SafeImage } from './SafeImage';
import { MediaReviewDialog } from './MediaReviewDialog';
import { ExternalVideoDialog } from './ExternalVideoDialog';
import {
  EXTERNAL_MEDIA_PROVIDER_LABEL,
  downloadSkuZip,
  fetchRenderReceipts,
  type DeliveryProfileId,
  type MediaReviewTarget,
  type RenderReceipt,
} from '../api/client';
import { RenderReceiptReview } from './RenderReceiptReview';
import { BatchFolderImportModal } from './BatchFolderImportModal';
import { EditSkuModal } from './EditSkuModal';
import { taskStatusLabel } from '../utils/statusLabel';
import { calculateVirtualWindow } from '../utils/virtualWindow';
import { Badge, Button, EmptyState, Input, Select, SurfaceCard } from './ui';

export interface MatrixBoardViewProps {
  /** When embedded inside WorkspaceHubView, renders a slim toolbar without duplicating page title chrome */
  embedded?: boolean;
}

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

const ROUTING_OPTIONS: Array<{
  id: ComputeRoutingPolicy;
  label: string;
}> = [
  { id: 'local_batch', label: '本地免费' },
  { id: 'hybrid_draft_local_final_cloud', label: '本地+云端' },
  { id: 'cloud_flagship', label: '云端旗舰' },
];

const columnHelper = createColumnHelper<MatrixRow>();

function hasPassedImageQa(task: RenderTask): boolean {
  return (
    task.task_type !== 'video' &&
    task.status === 'COMPLETED' &&
    Boolean(task.output_url) &&
    task.image_check?.status === 'PASSED' &&
    task.image_check.method === 'vision'
  );
}

function getScoreScrimTone(task: RenderTask): string {
  if (task.status === 'FAILED' || task.status === 'TIMED_OUT') {
    return 'text-[#FCA5A5]';
  }
  if (task.status === 'CANCELLED') return 'text-[#9CA3AF]';
  if (task.task_type === 'video' && task.status === 'PAUSED_FOR_APPROVAL') {
    return 'text-[#93C5FD]';
  }
  if (
    task.status === 'RENDERING' ||
    task.status === 'QA_CHECK' ||
    task.status === 'PENDING'
  ) {
    return 'text-[#E5E7EB]';
  }
  if (task.qa_score !== null && task.qa_score >= 8) return 'text-[#86EFAC]';
  return 'text-[#E5E7EB]';
}

function getEmptyTileStatusTone(task: RenderTask): string {
  if (task.status === 'FAILED' || task.status === 'TIMED_OUT') {
    return 'text-[var(--ef-blocked)]';
  }
  if (task.task_type === 'video' && task.status === 'PAUSED_FOR_APPROVAL') {
    return 'text-[var(--ef-accent)]';
  }
  return 'text-[var(--ef-ink-muted)]';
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
      return '失败格';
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
      if (task.video_check?.status === 'STALE') return '参数变更';
      if (task.video_check?.status === 'DECODED') return '待复核';
      if (
        task.video_check?.status === 'PREVIEW' ||
        task.image_check?.status === 'PREVIEW'
      ) {
        return '本地预览';
      }
      if (task.image_check?.status === 'HOLD') return '待质检';
      return task.qa_score !== null ? `${task.qa_score.toFixed(1)}` : '完成';
    case 'FAILED':
      if (task.video_check?.format_errors?.length) return '规格不符';
      if (task.image_check?.identity === 'changed') return '主体偏移';
      if (task.image_check?.status === 'HOLD') return '待核实';
      if (task.image_check?.ratio_matches === false) return '比例不符';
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
    return (
      task.video_check?.origin === 'external_upload' &&
      task.media_review?.status !== 'APPROVED'
    );
  }
  if (task.status === 'PENDING') return !task.queue_generation;
  return ['PAUSED_FOR_APPROVAL', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(
    task.status
  );
}

function complianceMeta(verdict: ComplianceAuditResult['verdict']): {
  label: string;
  dotClass: string;
} {
  if (verdict === 'PASS') {
    return { label: '通过', dotClass: 'bg-[var(--ef-verified)]' };
  }
  if (verdict === 'BLOCKED') {
    return { label: '拦截', dotClass: 'bg-[var(--ef-blocked)]' };
  }
  return { label: '待证', dotClass: 'bg-[var(--ef-accent)]' };
}

export function MatrixBoardView({ embedded = false }: MatrixBoardViewProps = {}) {
  const {
    skus,
    brands,
    tasks,
    localePresets,
    queue,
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
    updateEngineConfig,
    localizeSku,
    runVlmPlan,
    enqueueTask,
    cancelTask,
    approveVideosForSku,
    retryAllFailed,
    fetchState,
    refreshSkus,
    setNewSkuModalOpen,
    editingSkuId,
    setEditingSkuId,
    deleteSku,
    batchDeleteSkus,
    setEngineDrawerOpen,
    openVideoDirectorForSku,
    openListingModal,
    setNotice,
  } = useWorkbenchStore();

  const [runtimeStatus, setRuntimeStatus] = useState<EngineRuntimeStatus | null>(null);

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
  const [videoImport, setVideoImport] = useState<{
    task: RenderTask;
    workspaceId: string | null;
  } | null>(null);
  const canUploadMedia =
    currentUser?.role === 'editor' || currentUser?.role === 'admin';
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'active' | 'failed' | 'imagesPassed'
  >('all');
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
  const [routingBusy, setRoutingBusy] = useState(false);
  const [auditingSkuId, setAuditingSkuId] = useState<string | null>(null);
  const [batchAuditing, setBatchAuditing] = useState(false);
  const [complianceBySku, setComplianceBySku] = useState<
    Record<string, ComplianceAuditResult>
  >({});
  const [complianceDrawerSkuId, setComplianceDrawerSkuId] = useState<string | null>(
    null
  );
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [zipPurpose, setZipPurpose] = useState<'delivery' | 'review'>('delivery');
  const [zipProfile, setZipProfile] = useState<DeliveryProfileId | ''>('');
  const [exportingZip, setExportingZip] = useState(false);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const matrixScrollRef = useRef<HTMLDivElement>(null);
  const [virtualScrollTop, setVirtualScrollTop] = useState(0);
  const [virtualViewportHeight, setVirtualViewportHeight] = useState(800);
  const [virtualRowHeight, setVirtualRowHeight] = useState(132);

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
            canApproveScene(
              task.status,
              task.image_check,
              task.qa_feedback,
              task.media_review
            )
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
            (task): task is RenderTask =>
              task !== undefined && task.task_type !== 'video'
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
  const imagePreviewCount = tasks.filter(
    (task) =>
      task.task_type !== 'video' &&
      task.status === 'COMPLETED' &&
      task.image_check?.status === 'PREVIEW'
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

  const resolvedComplianceMap = useMemo(() => {
    const map: Record<string, ComplianceAuditResult> = {};
    for (const sku of skus) {
      if (sku.compliance_audit) {
        map[sku.id] = sku.compliance_audit;
      }
    }
    for (const [skuId, result] of Object.entries(complianceBySku)) {
      map[skuId] = result;
    }
    return map;
  }, [skus, complianceBySku]);

  const overallAuditDotClass = useMemo(() => {
    const audits = Object.values(resolvedComplianceMap);
    if (audits.some((a) => a.verdict === 'BLOCKED')) return 'bg-[var(--ef-blocked)]';
    if (audits.some((a) => a.verdict === 'WARN')) return 'bg-[var(--ef-accent)]';
    if (audits.length > 0) return 'bg-[var(--ef-verified)]';
    return 'bg-[var(--ef-ink-subtle)]';
  }, [resolvedComplianceMap]);

  const activeRoutingPolicy: ComputeRoutingPolicy =
    engineConfig.routing_policy ||
    runtimeStatus?.routing_policy ||
    'local_batch';

  const handleSelectRoutingPolicy = async (policy: ComputeRoutingPolicy) => {
    if (policy === activeRoutingPolicy || routingBusy) return;
    if (!currentUser || currentUser.role !== 'admin') {
      setEngineDrawerOpen(true, 'engine');
      setNotice({
        type: 'info',
        text: '需管理员在设置中切换路由',
      });
      return;
    }
    setRoutingBusy(true);
    try {
      await updateEngineConfig({ routing_policy: policy });
    } finally {
      setRoutingBusy(false);
    }
  };

  const handleAuditSingleSku = async (sku: SkuProject, openDrawer = true) => {
    setAuditingSkuId(sku.id);
    try {
      const marketplace =
        sku.marketplace_profile === 'ozon_product_image' ? 'ozon' : 'auto';
      const result = await runComplianceAudit(sku.id, {
        marketplace,
        target_lang: sku.target_lang || 'zh',
      });
      setComplianceBySku((prev) => ({ ...prev, [sku.id]: result }));
      if (openDrawer) {
        setComplianceDrawerSkuId(sku.id);
      }
      const verdictText =
        result.verdict === 'PASS'
          ? '合规通过'
          : result.verdict === 'BLOCKED'
          ? `红线拦截 (${result.claim_counts.blocked})`
          : `待核验 (${result.claim_counts.pending})`;
      setNotice({
        type: result.verdict === 'BLOCKED' ? 'error' : 'info',
        text: `${sku.sku_code} · ${verdictText}`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '合规体检失败',
      });
    } finally {
      setAuditingSkuId(null);
    }
  };

  const handleBatchComplianceAudit = async () => {
    const targets =
      selectedSkuIds.length > 0
        ? skus.filter((item) => selectedSkuIds.includes(item.id))
        : rows.length > 0
        ? [rows[0].sku]
        : skus.slice(0, 1);

    if (targets.length === 0) {
      setNotice({ type: 'error', text: '暂无可体检的 SKU' });
      return;
    }

    setBatchAuditing(true);
    let lastSkuId: string | null = null;
    let passed = 0;
    let warned = 0;
    let blocked = 0;
    let failedReq = 0;

    try {
      for (const sku of targets) {
        try {
          const marketplace =
            sku.marketplace_profile === 'ozon_product_image' ? 'ozon' : 'auto';
          const result = await runComplianceAudit(sku.id, {
            marketplace,
            target_lang: sku.target_lang || 'zh',
          });
          setComplianceBySku((prev) => ({ ...prev, [sku.id]: result }));
          lastSkuId = sku.id;
          if (result.verdict === 'PASS') passed += 1;
          else if (result.verdict === 'BLOCKED') blocked += 1;
          else warned += 1;
        } catch {
          failedReq += 1;
        }
      }
      if (lastSkuId) {
        setComplianceDrawerSkuId(lastSkuId);
      }
      if (failedReq === targets.length) {
        setNotice({ type: 'error', text: '合规体检请求失败' });
      } else {
        setNotice({
          type: blocked > 0 ? 'error' : 'info',
          text: `合规体检完成：通过 ${passed} · 待证 ${warned} · 拦截 ${blocked}`,
        });
      }
    } finally {
      setBatchAuditing(false);
    }
  };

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
    .filter((task) =>
      ['CANCELLED', 'FAILED', 'TIMED_OUT', 'PAUSED_FOR_APPROVAL'].includes(
        task.status
      )
    )
    .map((task) => `${task.id}:${task.status}`)
    .sort()
    .join(',');

  useEffect(() => {
    if (!queueDrawerOpen || !currentWorkspaceId || !receiptQueueKey) return;
    const controller = new AbortController();
    void fetchRenderReceipts(controller.signal)
      .then((receipts) => {
        if (controller.signal.aborted) return;
        setReceiptState((previous) => ({
          workspaceId: currentWorkspaceId,
          entries: Object.fromEntries(
            receipts
              .filter(
                (receipt) =>
                  previous?.workspaceId !== currentWorkspaceId ||
                  previous.entries[receipt.task_id]?.request_id !==
                    receipt.request_id ||
                  !previous.entries[receipt.task_id]?.verified
              )
              .map((receipt) => [receipt.task_id, receipt])
          ),
        }));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setReceiptState((previous) => ({
          workspaceId: currentWorkspaceId,
          entries:
            previous?.workspaceId === currentWorkspaceId
              ? previous.entries
              : {},
          error: true,
        }));
      });
    return () => controller.abort();
  }, [currentWorkspaceId, queueDrawerOpen, receiptQueueKey]);

  const visibleReceipts =
    receiptState?.workspaceId === currentWorkspaceId ? receiptState : null;

  const stageFolderFiles = (files: File[]) => {
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) {
      setNotice({
        type: 'error',
        text: '未找到图片，请拖入 SKU 文件夹',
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
        text: '请先勾选 SKU 并选择品牌套件',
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
            ? `品牌应用完成：成功 ${applied}，失败 ${failed}`
            : `已将品牌套件应用到 ${applied} 个 SKU`,
      });
    } finally {
      setApplyingBatchBrand(false);
    }
  };

  const handleApproveSelectedVideos = async () => {
    if (selectedSceneTaskIds.length === 0) {
      setNotice({
        type: 'error',
        text: '请勾选已达标场景图',
      });
      return;
    }
    const approvalGroups = groupApprovedScenesBySku(
      tasks,
      selectedSceneTaskIds
    );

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
      await runVlmPlan(
        sku.id,
        true,
        sku.production_mode || 'image_and_video'
      );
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
      compliance_audit: resolvedComplianceMap[r.sku.id] ?? null,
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
    a.download = `ecomflow_matrix_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportSkuZips = async (targetSkus?: SkuProject[]) => {
    if (exportingZip) return;
    const targets =
      targetSkus && targetSkus.length > 0
        ? targetSkus
        : selectedSkuIds.length > 0
        ? skus.filter((s) => selectedSkuIds.includes(s.id))
        : rows.length > 0
        ? [rows[0].sku]
        : [];
    if (targets.length === 0) {
      setNotice({ type: 'error', text: '暂无可导出的 SKU 批次' });
      return;
    }

    setExportingZip(true);
    let exported = 0;
    let lastError = '';
    try {
      const effectiveProfile =
        zipPurpose === 'delivery' && zipProfile ? zipProfile : undefined;
      for (const sku of targets) {
        try {
          await downloadSkuZip(
            sku.id,
            sku.sku_code,
            zipPurpose,
            effectiveProfile
          );
          exported += 1;
        } catch (err) {
          lastError =
            err instanceof Error
              ? err.message
              : 'ZIP 导出被拦截，请确认素材已通过审校与规格校验';
        }
      }
      if (exported > 0 && !lastError) {
        setNotice({
          type: 'info',
          text:
            exported === 1
              ? `已导出 ${targets[0].sku_code} ${zipPurpose === 'review' ? '审校包' : '正式交付 ZIP'}`
              : `已导出 ${exported} 个 SKU 交付 ZIP`,
        });
        setExportMenuOpen(false);
      } else if (exported > 0 && lastError) {
        setNotice({
          type: 'error',
          text: `已导出 ${exported}/${targets.length} 个 SKU；其余受阻：${lastError}`,
        });
      } else {
        setNotice({
          type: 'error',
          text: lastError || 'ZIP 导出失败，请检查素材审校与交付规范',
        });
      }
    } finally {
      setExportingZip(false);
    }
  };

  const columns = useMemo(
    () => [
      columnHelper.display({
        id: 'sku_info',
        header: 'SKU / 产品',
        cell: (info) => {
          const { sku } = info.row.original;
          const isPlanning =
            planningSkuId === sku.id || sku.status === 'PLANNING';
          const isLocalizing = localizingSkuId === sku.id;
          const isAuditing = auditingSkuId === sku.id;
          const langCfg = getLanguageConfig(
            sku.target_lang || 'zh',
            localePresets
          );
          const styleKey: CopyStyleKey =
            sku.copy_style || langCfg.recommendedStyle;
          const brandName = info.row.original.brand?.name || '未绑定';
          const configOpen = expandedConfigSkuIds.includes(sku.id);
          const audit = resolvedComplianceMap[sku.id];
          const auditBadge = audit ? complianceMeta(audit.verdict) : null;

          return (
            <div className="flex w-[312px] flex-col gap-2 py-0.5">
              <div>
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                  <input
                    type="checkbox"
                    checked={selectedSkuIds.includes(sku.id)}
                    onChange={() => toggleSkuSelection(sku.id)}
                    aria-label={`选择 ${sku.sku_code} 用于批量操作`}
                    className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded accent-[var(--ef-primary)]"
                  />
                  <span className="truncate font-mono-tabular text-xs font-semibold text-[var(--ef-ink)]">
                    {sku.sku_code}
                  </span>
                  <span className="ml-auto shrink-0 font-mono-tabular text-[10px] uppercase text-[var(--ef-ink-muted)]">
                    {langCfg.code}
                  </span>
                  {canUploadMedia && (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => setEditingSkuId(sku.id)}
                        title={`编辑 ${sku.sku_code}`}
                        aria-label={`编辑 ${sku.sku_code}`}
                        className="rounded p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeletingTarget({ mode: 'single', sku })
                        }
                        title={`删除 ${sku.sku_code}`}
                        aria-label={`删除 ${sku.sku_code}`}
                        className="rounded p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-blocked-bg)] hover:text-[var(--ef-blocked)]"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                <div
                  title={
                    sku.localized_copy?.[langCfg.code]?.product_name ||
                    sku.product_name
                  }
                  className="mt-1 truncate text-[13px] font-medium text-[var(--ef-ink)]"
                >
                  {sku.localized_copy?.[langCfg.code]?.product_name ||
                    sku.product_name}
                </div>

                {/* Quiet 1-line dot status + config toggle */}
                <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--ef-ink-muted)]">
                  {auditBadge ? (
                    <button
                      type="button"
                      onClick={() => setComplianceDrawerSkuId(sku.id)}
                      className="inline-flex items-center gap-1.5 text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                    >
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${auditBadge.dotClass}`}
                      />
                      <span>{auditBadge.label}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isAuditing}
                      onClick={() => void handleAuditSingleSku(sku, true)}
                      aria-label={`为 ${sku.sku_code} 执行合规体检`}
                      className="inline-flex items-center gap-1.5 hover:text-[var(--ef-ink)] disabled:opacity-50"
                    >
                      {isAuditing ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full bg-[var(--ef-ink-subtle)]"
                        />
                      )}
                      <span>{skuStatusLabel(sku.status)}</span>
                    </button>
                  )}
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    aria-expanded={configOpen}
                    onClick={() => toggleSkuConfig(sku.id)}
                    className="inline-flex min-w-0 items-center gap-1 truncate hover:text-[var(--ef-ink)]"
                  >
                    <SlidersHorizontal
                      className="h-2.5 w-2.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">{brandName}</span>
                    <ChevronDown
                      className={`h-2.5 w-2.5 shrink-0 transition-transform ${
                        configOpen ? 'rotate-180' : ''
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>

              {configOpen && (
                <div className="space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2">
                  <select
                    aria-label={`为 ${sku.sku_code} 选择品牌套件`}
                    value={sku.brand_id}
                    onChange={(e) => void bindSkuBrand(sku.id, e.target.value)}
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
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
                      className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-1.5 py-1 text-[10px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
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
                      className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-1.5 py-1 text-[10px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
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
                      className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                    >
                      {PRODUCTION_MODE_OPTIONS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.shortLabel}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={isLocalizing}
                    onClick={async () => {
                      setLocalizingSkuId(sku.id);
                      try {
                        await localizeSku(sku.id, langCfg.code, styleKey);
                      } finally {
                        setLocalizingSkuId(null);
                      }
                    }}
                    className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                  >
                    {isLocalizing ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Languages className="h-3 w-3" />
                    )}
                    多语转译 ({langCfg.nameZh})
                  </button>
                </div>
              )}

              <div
                data-testid={`sku-row-actions-${sku.id}`}
                className="flex flex-nowrap items-center gap-1 pt-0.5"
              >
                <button
                  type="button"
                  onClick={() => openCanvasForSku(sku.id)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <GitBranch className="h-3 w-3" aria-hidden="true" />
                  画布
                </button>
                <button
                  type="button"
                  onClick={() => openProductFolder(sku.id)}
                  title={`素材目录：${sku.folder_path || sku.sku_code}`}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <FolderOpen className="h-3 w-3" aria-hidden="true" />
                  目录
                </button>
                <button
                  type="button"
                  title="视频导演"
                  onClick={() => openVideoDirectorForSku(sku.id)}
                  className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-transparent px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <Film className="h-3 w-3" aria-hidden="true" />
                  导演
                </button>
                <button
                  type="button"
                  title="上架发布"
                  onClick={() => openListingModal(sku.id)}
                  className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-transparent px-1.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <PackageCheck className="h-3 w-3" aria-hidden="true" />
                  上架
                </button>
                <button
                  type="button"
                  disabled={exportingZip}
                  title={`导出 ${sku.sku_code} ZIP`}
                  aria-label={`导出 ${sku.sku_code} ZIP`}
                  onClick={() => void handleExportSkuZips([sku])}
                  className="inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent p-1 text-[var(--ef-ink-muted)] transition-colors hover:border-[var(--ef-border)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-45"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={isPlanning}
                  onClick={() => void handlePlanAndRun(sku)}
                  className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--ef-primary)] px-2 py-1 text-[11px] font-medium text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                >
                  {isPlanning ? (
                    <Loader2
                      className="h-3 w-3 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                  )}
                  {isPlanning
                    ? '策划中'
                    : sku.production_mode === 'video_only'
                    ? '生视频'
                    : '生图'}
                </button>
              </div>
            </div>
          );
        },
      }),
      columnHelper.display({
        id: 'source_image',
        header: '原图',
        cell: (info) => {
          const { sku } = info.row.original;
          return (
            <div className="py-0.5">
              <div className="ef-checkerboard relative h-[104px] w-[94px] overflow-hidden rounded-xl border border-[var(--ef-border)]">
                <SafeImage
                  src={sku.cutout_image_url || sku.source_images[0]}
                  alt={`${sku.product_name} 货源原图`}
                  className="ef-media-zoom h-full w-full object-contain"
                  fallbackLabel="原图"
                />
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
              if (slotIdx >= 8) {
                return (
                  <button
                    type="button"
                    onClick={() => openVideoDirectorForSku(sku.id)}
                    title={`打开 ${sku.sku_code} 视频导演台`}
                    className="group flex h-[104px] w-[94px] flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[10px] text-[var(--ef-ink-muted)] transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
                  >
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] transition-colors group-hover:border-[var(--ef-ink)] group-hover:text-[var(--ef-ink)]">
                      <Play className="ml-0.5 h-2.5 w-2.5" aria-hidden="true" />
                    </span>
                    <span className="text-[10px] font-medium">导演台</span>
                  </button>
                );
              }
              return (
                <div className="flex h-[104px] w-[94px] items-center justify-center rounded-xl border border-dashed border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[10px] text-[var(--ef-ink-subtle)]">
                  —
                </div>
              );
            }

            const isBusy =
              task.status === 'RENDERING' ||
              task.status === 'QA_CHECK' ||
              task.status === 'PENDING';
            const isVideoGate =
              task.task_type === 'video' &&
              task.status === 'PAUSED_FOR_APPROVAL';
            const hasExternalVideo =
              task.video_check?.origin === 'external_upload';
            const canCancel =
              task.status === 'PENDING' ||
              task.status === 'RENDERING' ||
              task.status === 'QA_CHECK' ||
              task.status === 'PAUSED_FOR_APPROVAL';
            const sceneSelectable =
              task.task_type === 'scene' &&
              Boolean(task.output_url) &&
              canApproveScene(
                task.status,
                task.image_check,
                task.qa_feedback,
                task.media_review
              );
            const sceneSelected = selectedSceneTaskIds.includes(task.id);
            const canInspectMedia = Boolean(
              task.output_url &&
                task.status === 'COMPLETED' &&
                (task.task_type === 'video'
                  ? task.video_check?.status === 'DECODED'
                  : task.image_check?.status === 'PASSED')
            );
            const approvedScene = tasks
              .filter(
                (candidate) =>
                  candidate.sku_id === sku.id &&
                  candidate.task_type === 'scene' &&
                  Boolean(candidate.output_url) &&
                  canApproveScene(
                    candidate.status,
                    candidate.image_check,
                    candidate.qa_feedback,
                    candidate.media_review
                  )
              )
              .sort((a, b) => (b.qa_score ?? 0) - (a.qa_score ?? 0))[0];

            const hasOutputPreview = Boolean(
              task.output_url && task.task_type !== 'video'
            );
            const statusText = canInspectMedia
              ? task.media_review?.status === 'APPROVED'
                ? '已审校'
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
                  className={`group relative h-[104px] w-[94px] overflow-hidden rounded-xl border transition-all ${
                    hasOutputPreview
                      ? 'ef-checkerboard'
                      : 'bg-[var(--ef-surface-subtle)]'
                  } ${
                    task.status === 'FAILED'
                      ? 'border-[var(--ef-blocked-border)]'
                      : sceneSelected
                      ? 'border-[var(--ef-accent)] ring-2 ring-[var(--ef-accent-border)]'
                      : task.status === 'RENDERING' ||
                        task.status === 'QA_CHECK'
                      ? 'border-[var(--ef-ink)]'
                      : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                  }`}
                >
                  {hasOutputPreview ? (
                    <SafeImage
                      src={task.output_url}
                      alt={task.title}
                      className="ef-media-zoom h-full w-full object-contain"
                      fallbackLabel={label}
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 pb-4 text-center text-[var(--ef-ink-muted)]">
                      {task.status === 'RENDERING' ||
                      task.status === 'QA_CHECK' ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--ef-ink)]" />
                      ) : task.task_type === 'video' ? (
                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] shadow-[var(--ef-shadow-sm)]">
                          <Play className="ml-0.5 h-3 w-3" aria-hidden="true" />
                        </span>
                      ) : (
                        <Wand2 className="h-3.5 w-3.5 opacity-35" />
                      )}
                      {(task.video_plan || task.video_check?.provider) && (
                        <span className="w-full truncate font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                          {task.video_plan
                            ? `${task.video_plan.aspect_ratio} · ${task.video_plan.video_duration}`
                            : task.video_check?.provider
                            ? EXTERNAL_MEDIA_PROVIDER_LABEL[
                                task.video_check.provider
                              ]
                            : ''}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Whisper-quiet status overlay (minimal corner badge, preserves full product photography) */}
                  {hasOutputPreview ? (
                    <div
                      data-photo-scrim="true"
                      className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-center justify-between gap-1 text-[9px]"
                    >
                      <span
                        className={`truncate rounded-md bg-black/55 px-1.5 py-0.5 font-mono-tabular font-medium backdrop-blur-sm ${getScoreScrimTone(
                          task
                        )}`}
                      >
                        {statusText}
                      </span>
                      {task.retry_count > 0 && (
                        <span className="rounded-md bg-black/55 px-1 py-0.5 font-mono-tabular text-white/80 backdrop-blur-sm">
                          r{task.retry_count}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between px-1.5 pb-1.5 text-[10px]">
                      <span
                        className={`truncate font-mono-tabular font-medium ${getEmptyTileStatusTone(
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

                  {/* Clean Monochrome Hover Action Overlay */}
                  <div
                    data-photo-scrim="true"
                    className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/70 opacity-0 backdrop-blur-[2px] transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    {canInspectMedia && (
                      <button
                        type="button"
                        onClick={() =>
                          setReviewTarget({
                            skuId: sku.id,
                            id: task.id,
                            kind: 'task',
                            label: task.title,
                          })
                        }
                        className="w-16 rounded-md border border-white/25 bg-white/15 py-1 text-[10px] font-medium text-white hover:bg-white/25"
                      >
                        素材审校
                      </button>
                    )}
                    {task.output_url && task.task_type !== 'video' && (
                      <button
                        type="button"
                        onClick={() => openStudioForTask(task.id)}
                        className="w-16 rounded-md bg-white py-1 text-[10px] font-semibold text-[#111315] hover:bg-white/90"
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
                            void approveVideosForSku(sku.id, [
                              approvedScene.id,
                            ]);
                            return;
                          }
                          void enqueueTask(task.id);
                        }}
                        className="w-16 rounded-md border border-white/25 bg-white/15 py-1 text-[10px] font-medium text-white hover:bg-white/25 disabled:opacity-50"
                      >
                        {isVideoGate
                          ? approvedScene
                            ? '首帧放行'
                            : '缺场景图'
                          : task.output_url
                          ? '重跑'
                          : '生成'}
                      </button>
                    )}
                    {canCancel && (
                      <button
                        type="button"
                        onClick={() => void cancelTask(task.id)}
                        className="inline-flex w-16 items-center justify-center gap-1 rounded-md border border-white/25 bg-black/40 py-1 text-[10px] font-medium text-white/90 hover:bg-black/65"
                      >
                        <X className="h-2.5 w-2.5" />
                        取消
                      </button>
                    )}
                  </div>

                  {canUploadMedia && canImportVideo(task) && (
                    <button
                      type="button"
                      onClick={() =>
                        setVideoImport({ task, workspaceId: currentWorkspaceId })
                      }
                      aria-label={`${hasExternalVideo ? '替换' : '导入'} ${
                        task.title
                      } 成片`}
                      className="absolute right-1 top-1 z-10 min-h-5 rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-glass-strong)] px-1.5 text-[9px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ef-accent)]"
                    >
                      {hasExternalVideo ? '替换' : '导入'}
                    </button>
                  )}

                  {sceneSelectable && (
                    <label
                      title="勾选为视频首帧"
                      className={`absolute left-1.5 top-1.5 z-20 flex h-5 w-5 cursor-pointer items-center justify-center rounded-md border backdrop-blur-sm transition-all ${
                        sceneSelected
                          ? 'border-[var(--ef-accent)] bg-[var(--ef-accent)] text-white opacity-100'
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
      auditingSkuId,
      selectedSkuIds,
      expandedConfigSkuIds,
      selectedSceneTaskIds,
      resolvedComplianceMap,
      tasks,
      approveVideosForSku,
      enqueueTask,
      cancelTask,
      canUploadMedia,
      currentWorkspaceId,
      openVideoDirectorForSku,
      exportingZip,
      zipPurpose,
      zipProfile,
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

  const complianceDrawerSku = useMemo(
    () =>
      complianceDrawerSkuId
        ? skus.find((item) => item.id === complianceDrawerSkuId) ?? null
        : null,
    [complianceDrawerSkuId, skus]
  );
  const complianceDrawerAudit = complianceDrawerSku
    ? resolvedComplianceMap[complianceDrawerSku.id] ?? null
    : null;

  return (
    <div
      className="relative flex h-full flex-col overflow-hidden bg-[var(--ef-bg)]"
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

      {/* Single Clean Monochrome Filter & Action Bar */}
      <div
        className={`flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 sm:px-6 ${
          embedded
            ? 'min-h-11 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] py-2'
            : 'pt-4 pb-2'
        }`}
      >
        <div className="flex min-w-0 w-full flex-wrap items-center gap-2 lg:w-auto">
          <div className="w-full min-w-0 sm:w-52">
            <Input
              inputSize="sm"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索 SKU / 名称..."
              leftIcon={<Search className="h-3.5 w-3.5" />}
              className="rounded-full"
            />
          </div>

          <div
            role="group"
            aria-label="矩阵状态筛选"
            className="flex max-w-full flex-wrap items-center gap-1"
          >
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'active', label: '执行中' },
                { id: 'failed', label: `失败 (${failedCount})` },
                { id: 'imagesPassed', label: '已达标' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={statusFilter === tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`h-8 shrink-0 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors ${
                  statusFilter === tab.id
                    ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                    : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Quiet Inline Batch Brand Selector */}
          <div className="flex max-w-full flex-wrap items-center gap-1 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-1 sm:rounded-full sm:py-0.5">
            {selectedSkuIds.length > 0 && (
              <span className="pl-1.5 font-mono-tabular text-[11px] font-medium text-[var(--ef-ink)]">
                {selectedSkuIds.length}
              </span>
            )}
            <select
              aria-label="批量品牌套件"
              value={batchBrandId}
              onChange={(event) => setBatchBrandId(event.target.value)}
              className="h-6 max-w-36 rounded-full bg-transparent px-2 text-[11px] text-[var(--ef-ink-secondary)] focus:outline-none"
            >
              <option value="">批量品牌套件</option>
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
              className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--ef-primary)] px-2.5 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:bg-[var(--ef-surface-subtle)] disabled:text-[var(--ef-ink-muted)]"
            >
              {applyingBatchBrand && (
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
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
                        text: `已启动 ${selectedSkuIds.length} 个 SKU 批量出图`,
                      });
                    } finally {
                      setBatchPlanning(false);
                    }
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-50"
                >
                  {batchPlanning && (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  )}
                  批量生图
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
                  className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-[var(--ef-blocked)] hover:bg-[var(--ef-blocked-bg)]"
                >
                  删除
                </button>
              </>
            )}
          </div>
        </div>

        {/* Right Compact Monochrome Actions & Preserved Image QA Stat */}
        <div className="flex max-w-full flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="图片质检统计"
            className="inline-flex items-baseline gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-muted)]"
          >
            <span>视觉质检通过</span>
            <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
              {passedImageCount}
            </span>
            <span>本地预览 {imagePreviewCount}</span>
          </div>

          {/* Quiet Monochrome Routing Selector */}
          <label className="relative inline-flex h-8 items-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 text-xs text-[var(--ef-ink-secondary)]">
            <span
              aria-hidden="true"
              className={`mr-1.5 h-1.5 w-1.5 rounded-full ${
                activeRoutingPolicy === 'local_batch'
                  ? 'bg-[var(--ef-verified)]'
                  : 'bg-[var(--ef-accent)]'
              }`}
            />
            <select
              aria-label="算力路由预设"
              disabled={routingBusy}
              value={activeRoutingPolicy}
              onChange={(event) =>
                void handleSelectRoutingPolicy(
                  event.target.value as ComputeRoutingPolicy
                )
              }
              className="appearance-none bg-transparent pr-3 text-xs font-medium text-[var(--ef-ink-secondary)] focus:outline-none"
            >
              {ROUTING_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none -ml-2.5 h-3 w-3 text-[var(--ef-ink-muted)]"
              aria-hidden="true"
            />
          </label>

          {/* 1-Click Compliance Audit */}
          <Button
            variant="outline"
            size="sm"
            loading={batchAuditing}
            disabled={batchAuditing || skus.length === 0}
            onClick={() => void handleBatchComplianceAudit()}
            leftIcon={
              !batchAuditing ? (
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${overallAuditDotClass}`}
                />
              ) : undefined
            }
          >
            合规体检
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => folderInputRef.current?.click()}
            title="导入 SKU 文件夹"
            leftIcon={<FolderUp className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            <span className="hidden sm:inline">导入</span>
          </Button>

          <Button
            variant={queueDrawerOpen ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setQueueDrawerOpen((v) => !v)}
            title={`渲染队列 (${queue.activeJobs}/${queue.maxJobs})`}
            leftIcon={<Activity className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            <span className="hidden sm:inline">队列</span>
            {(queue.activeJobs > 0 || queue.queuedJobs > 0) && (
              <span className="font-mono-tabular text-[10px]">
                {queue.activeJobs + queue.queuedJobs}
              </span>
            )}
          </Button>

          {(selectedSceneTaskIds.length > 0 || pausedVideoCount > 0) && (
            <Button
              variant="outline"
              size="sm"
              loading={approvingVideos}
              disabled={selectedSceneTaskIds.length === 0 || approvingVideos}
              onClick={() => void handleApproveSelectedVideos()}
              leftIcon={
                !approvingVideos ? (
                  <Play className="h-3 w-3" aria-hidden="true" />
                ) : undefined
              }
            >
              {selectedSceneTaskIds.length > 0
                ? `转视频 (${selectedSceneTaskIds.length})`
                : `待审视频 (${pausedVideoCount})`}
            </Button>
          )}

          {failedCount > 0 && (
            <Button
              variant="danger"
              size="sm"
              onClick={() => void retryAllFailed()}
              title="重跑所有失败格"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              重跑 ({failedCount})
            </Button>
          )}

          <div className="relative">
            <Button
              variant="outline"
              size="sm"
              aria-expanded={exportMenuOpen}
              aria-label="ZIP 交付与清单导出"
              onClick={() => setExportMenuOpen((v) => !v)}
              leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
              rightIcon={<ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />}
            >
              ZIP 交付
            </Button>

            {exportMenuOpen && (
              <div
                role="dialog"
                aria-label="交付导出选项"
                className="ef-float fixed inset-x-3 top-24 z-40 mx-auto w-auto max-w-[320px] rounded-2xl p-3.5 sm:inset-x-auto sm:absolute sm:left-auto sm:right-0 sm:top-10 sm:mx-0 sm:w-[280px]"
              >
                <div className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--ef-ink)]">导出交付包</span>
                    <button
                      type="button"
                      aria-label="关闭导出选项"
                      onClick={() => setExportMenuOpen(false)}
                      className="rounded p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-[var(--ef-ink-muted)]">导出用途</span>
                    <Select
                      inputSize="sm"
                      aria-label="ZIP 导出用途"
                      value={zipPurpose}
                      onChange={(e) => {
                        const nextPurpose = e.target.value as 'delivery' | 'review';
                        setZipPurpose(nextPurpose);
                        if (nextPurpose === 'review') {
                          setZipProfile('');
                        }
                      }}
                    >
                      <option value="delivery">正式交付 (delivery)</option>
                      <option value="review">审校包 (review)</option>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-[var(--ef-ink-muted)]">平台规格</span>
                    <Select
                      inputSize="sm"
                      aria-label="ZIP 平台规格"
                      disabled={zipPurpose === 'review'}
                      value={zipPurpose === 'review' ? '' : zipProfile}
                      onChange={(e) =>
                        setZipProfile(e.target.value as DeliveryProfileId | '')
                      }
                    >
                      <option value="">
                        {zipPurpose === 'review' ? '审校包无平台规格' : '通用打包'}
                      </option>
                      <option value="amazon_images">Amazon 商品图</option>
                      <option value="ozon_images">Ozon 3:4 规范</option>
                      <option value="tiktok_video">TikTok 9:16 视频</option>
                    </Select>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={exportingZip}
                    disabled={exportingZip || rows.length === 0}
                    className="w-full"
                    leftIcon={<Download className="h-3.5 w-3.5" />}
                    onClick={() => void handleExportSkuZips()}
                  >
                    {selectedSkuIds.length > 0
                      ? `导出已选 ZIP (${selectedSkuIds.length})`
                      : '导出当前 ZIP'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="w-full"
                    onClick={() => {
                      handleExportBundle();
                      setExportMenuOpen(false);
                    }}
                  >
                    导出 JSON 清单
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Gallery-First Matrix Table or Minimalist Empty Studio */}
      <div
        ref={matrixScrollRef}
        className="flex-1 overflow-auto px-4 pb-5 pt-3 sm:px-6"
      >
        {rows.length === 0 ? (
          skus.length === 0 ? (
            <SurfaceCard
              padding="none"
              className="mx-auto mt-4 grid max-w-4xl grid-cols-1 overflow-hidden md:grid-cols-12"
            >
              <div className="relative min-h-[220px] bg-[var(--ef-surface-subtle)] md:col-span-6 md:min-h-[300px]">
                <img
                  src="/studio-assets/ecomflow-empty-studio.png"
                  alt="EcomFlow 棚拍工作台"
                  className="h-full w-full object-cover"
                />
              </div>

              <div className="flex flex-col justify-center p-8 text-left md:col-span-6">
                <h2 className="font-display text-lg font-semibold text-[var(--ef-ink)]">
                  新建首个 SKU
                </h2>

                {(!currentUser ||
                  currentUser.role === 'admin' ||
                  currentUser.role === 'editor') && (
                  <div className="mt-6 flex flex-wrap items-center gap-2.5">
                    <Button
                      variant="primary"
                      size="md"
                      pill
                      disabled={!currentUser}
                      title={!currentUser ? '请先登录' : undefined}
                      onClick={() => setNewSkuModalOpen(true)}
                    >
                      新建 SKU
                    </Button>
                    {currentUser && (
                      <Button
                        variant="outline"
                        size="md"
                        pill
                        onClick={() => folderInputRef.current?.click()}
                      >
                        导入文件夹
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </SurfaceCard>
          ) : (
            <EmptyState
              icon={Search}
              title="暂无匹配批次"
              actions={
                <Button
                  variant="primary"
                  size="sm"
                  pill
                  onClick={() => {
                    setStatusFilter('all');
                    setSearchQuery('');
                  }}
                >
                  重置筛选 ({skus.length})
                </Button>
              }
              className="mx-auto mt-4 max-w-xl"
            />
          )
        ) : (
          <>
            {/* Mobile Stacked Cards (< md, zero horizontal overflow at 390px) */}
            <div className="space-y-3 md:hidden" data-testid="matrix-mobile-cards">
              {rows.map(({ sku, brand, slots }) => {
                const isPlanning =
                  planningSkuId === sku.id || sku.status === 'PLANNING';
                const langCfg = getLanguageConfig(
                  sku.target_lang || 'zh',
                  localePresets
                );
                const styleKey: CopyStyleKey =
                  sku.copy_style || langCfg.recommendedStyle;
                const audit = resolvedComplianceMap[sku.id];
                const auditBadge = audit ? complianceMeta(audit.verdict) : null;
                const isSelected = selectedSkuIds.includes(sku.id);
                const configOpen = expandedConfigSkuIds.includes(sku.id);

                return (
                  <SurfaceCard key={sku.id} padding="sm" className="min-w-0 space-y-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="ef-checkerboard relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-[var(--ef-border)]">
                        <SafeImage
                          src={sku.cutout_image_url || sku.source_images[0]}
                          alt={`${sku.product_name} 货源原图`}
                          className="h-full w-full object-contain"
                          fallbackLabel="原图"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleSkuSelection(sku.id)}
                            aria-pressed={isSelected}
                            className={`inline-flex h-5 items-center rounded-full border px-2 font-mono-tabular text-[10px] font-semibold transition-colors ${
                              isSelected
                                ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                                : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                            }`}
                          >
                            {sku.sku_code}
                          </button>
                          <Badge variant="outline" mono className="text-[10px] uppercase">
                            {langCfg.code}
                          </Badge>
                          <Badge
                            variant="neutral"
                            dot={
                              auditBadge
                                ? audit?.verdict === 'PASS'
                                  ? 'verified'
                                  : audit?.verdict === 'BLOCKED'
                                    ? 'blocked'
                                    : 'accent'
                                : 'muted'
                            }
                            className="text-[10px]"
                          >
                            {auditBadge ? auditBadge.label : skuStatusLabel(sku.status)}
                          </Badge>
                        </div>
                        <div className="mt-1 truncate text-sm font-medium text-[var(--ef-ink)]">
                          {sku.localized_copy?.[langCfg.code]?.product_name ||
                            sku.product_name}
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--ef-ink-muted)]">
                          <button
                            type="button"
                            onClick={() => toggleSkuConfig(sku.id)}
                            className="inline-flex min-w-0 items-center gap-1 truncate hover:text-[var(--ef-ink)]"
                          >
                            <SlidersHorizontal className="h-3 w-3 shrink-0" />
                            <span className="truncate">{brand?.name || '未绑定'}</span>
                          </button>
                          {canUploadMedia && (
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingSkuId(sku.id)}
                                className="rounded p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                                title={`编辑 ${sku.sku_code}`}
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingTarget({ mode: 'single', sku })}
                                className="rounded p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-blocked-bg)] hover:text-[var(--ef-blocked)]"
                                title={`删除 ${sku.sku_code}`}
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {configOpen && (
                      <div className="space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                        <Select
                          inputSize="sm"
                          value={sku.brand_id}
                          onChange={(e) => void bindSkuBrand(sku.id, e.target.value)}
                        >
                          {brands.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </Select>
                        <div className="grid grid-cols-3 gap-1.5">
                          <Select
                            inputSize="sm"
                            value={langCfg.code}
                            onChange={(e) =>
                              void updateSkuLocalization(
                                sku.id,
                                e.target.value as SupportedLanguageCode,
                                styleKey
                              )
                            }
                          >
                            {SUPPORTED_LANGUAGES.map((l) => (
                              <option key={l.code} value={l.code}>
                                {l.nameZh}
                              </option>
                            ))}
                          </Select>
                          <Select
                            inputSize="sm"
                            value={styleKey}
                            onChange={(e) =>
                              void updateSkuLocalization(
                                sku.id,
                                langCfg.code,
                                e.target.value as CopyStyleKey
                              )
                            }
                          >
                            {COPY_STYLE_PRESETS.map((st) => (
                              <option key={st.key} value={st.key}>
                                {st.label.split(' · ')[0]}
                              </option>
                            ))}
                          </Select>
                          <Select
                            inputSize="sm"
                            value={sku.production_mode || 'image_and_video'}
                            onChange={(e) =>
                              void updateSkuProduction(sku.id, {
                                production_mode: e.target.value as ProductionMode,
                              })
                            }
                          >
                            {PRODUCTION_MODE_OPTIONS.map((m) => (
                              <option key={m.value} value={m.value}>
                                {m.shortLabel}
                              </option>
                            ))}
                          </Select>
                        </div>
                      </div>
                    )}

                    {/* Horizontal 10-slot preview strip */}
                    <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
                      {SLOT_HEADERS.map((slotLabel, slotIdx) => {
                        const task = slots[slotIdx];
                        if (!task) {
                          return (
                            <div
                              key={slotLabel}
                              className="flex h-20 w-[72px] shrink-0 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1 text-center text-[10px] text-[var(--ef-ink-muted)]"
                            >
                              <span>{slotLabel}</span>
                              <span className="mt-1 opacity-60">
                                {slotIdx >= 8 ? '导演台' : '—'}
                              </span>
                            </div>
                          );
                        }
                        const hasOutputPreview = Boolean(
                          task.output_url && task.task_type !== 'video'
                        );
                        const canInspect = Boolean(
                          task.output_url &&
                            task.status === 'COMPLETED' &&
                            (task.task_type === 'video'
                              ? task.video_check?.status === 'DECODED'
                              : task.image_check?.status === 'PASSED')
                        );
                        return (
                          <button
                            key={task.id}
                            type="button"
                            onClick={() => {
                              if (canInspect) {
                                setReviewTarget({
                                  skuId: sku.id,
                                  id: task.id,
                                  kind: 'task',
                                  label: task.title,
                                });
                              } else if (hasOutputPreview) {
                                openStudioForTask(task.id);
                              } else if (canUploadMedia && canImportVideo(task)) {
                                setVideoImport({
                                  task,
                                  workspaceId: currentWorkspaceId,
                                });
                              } else {
                                void enqueueTask(task.id);
                              }
                            }}
                            className={`relative h-20 w-[72px] shrink-0 overflow-hidden rounded-xl border text-left ${
                              hasOutputPreview
                                ? 'ef-checkerboard'
                                : 'bg-[var(--ef-surface-subtle)]'
                            } border-[var(--ef-border)]`}
                          >
                            {hasOutputPreview ? (
                              <SafeImage
                                src={task.output_url}
                                alt={task.title}
                                className="h-full w-full object-contain"
                                fallbackLabel={slotLabel}
                              />
                            ) : (
                              <div className="flex h-full w-full flex-col items-center justify-center p-1 text-center text-[10px] text-[var(--ef-ink-muted)]">
                                <span>{slotLabel}</span>
                                <span className="mt-0.5 font-mono-tabular text-[9px]">
                                  {getStatusText(task)}
                                </span>
                              </div>
                            )}
                            <span
                              data-photo-scrim="true"
                              className="absolute bottom-1 left-1 right-1 truncate rounded bg-black/60 px-1 py-0.5 text-center font-mono-tabular text-[9px] text-white"
                            >
                              {slotLabel}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--ef-divider)] pt-2.5">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => openCanvasForSku(sku.id)}
                      >
                        画布
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => openProductFolder(sku.id)}
                      >
                        目录
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => openVideoDirectorForSku(sku.id)}
                      >
                        导演
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => openListingModal(sku.id)}
                      >
                        上架
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        loading={exportingZip}
                        onClick={() => void handleExportSkuZips([sku])}
                      >
                        ZIP
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        loading={isPlanning}
                        className="ml-auto"
                        onClick={() => void handlePlanAndRun(sku)}
                      >
                        {isPlanning
                          ? '策划中'
                          : sku.production_mode === 'video_only'
                            ? '生视频'
                            : '生图'}
                      </Button>
                    </div>
                  </SurfaceCard>
                );
              })}

              {statePagination?.has_more && (
                <div className="flex items-center justify-between rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-[11px] text-[var(--ef-ink-muted)]">
                  <Badge mono variant="neutral">
                    {skus.length} / {statePagination.total}
                  </Badge>
                  <Button
                    variant="outline"
                    size="xs"
                    pill
                    onClick={() => void loadMoreSkus()}
                  >
                    加载更多
                  </Button>
                </div>
              )}
            </div>

            {/* Desktop Virtualized Matrix Table */}
            <SurfaceCard padding="none" className="hidden overflow-x-auto md:block">
              <table
                className="w-max min-w-full border-collapse text-left"
                aria-rowcount={tableRows.length}
              >
                <thead>
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr
                      key={headerGroup.id}
                      className="border-b border-[var(--ef-border)] bg-[var(--ef-surface)]"
                    >
                      {headerGroup.headers.map((header) => (
                        <th
                          key={header.id}
                          className={`px-2.5 py-3 text-[11px] font-medium text-[var(--ef-ink-muted)] whitespace-nowrap ${
                            header.column.id === 'sku_info'
                              ? 'bg-[var(--ef-surface)] pl-4 pr-4 sm:sticky sm:left-0 sm:z-20 sm:shadow-[var(--ef-shadow-sticky)]'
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
                      className="group transition-colors hover:bg-[var(--ef-bg)]"
                    >
                      {row.getVisibleCells().map((cell) => (
                        <td
                          key={cell.id}
                          className={`px-2 py-3.5 align-top ${
                            cell.column.id === 'sku_info'
                              ? 'bg-[var(--ef-surface)] pl-4 pr-4 group-hover:bg-[var(--ef-bg)] sm:sticky sm:left-0 sm:z-10 sm:shadow-[var(--ef-shadow-sticky)]'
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
                        style={{
                          height: virtualWindow.bottomPadding,
                          padding: 0,
                        }}
                      />
                    </tr>
                  )}
                </tbody>
              </table>
              {statePagination?.has_more && (
                <div className="flex items-center justify-between border-t border-[var(--ef-border)] px-4 py-3 text-[11px] text-[var(--ef-ink-muted)]">
                  <Badge mono variant="neutral">
                    {skus.length} / {statePagination.total}
                  </Badge>
                  <Button
                    variant="outline"
                    size="xs"
                    pill
                    onClick={() => void loadMoreSkus()}
                  >
                    加载更多
                  </Button>
                </div>
              )}
            </SurfaceCard>
          </>
        )}
      </div>

      {/* Right Slide-Over Compliance & Evidence Drawer (Opened On Demand Only) */}
      {complianceDrawerSku && (
        <aside
          aria-labelledby="matrix-compliance-title"
          className="ef-float absolute bottom-0 right-0 top-0 z-30 flex w-full sm:max-w-[380px] flex-col border-l border-[var(--ef-border)]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--ef-divider)] px-5 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="matrix-compliance-title"
                  className="font-mono-tabular truncate text-sm font-semibold text-[var(--ef-ink)]"
                >
                  {complianceDrawerSku.sku_code}
                </h2>
                {complianceDrawerAudit && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ef-ink-secondary)]">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${
                        complianceMeta(complianceDrawerAudit.verdict).dotClass
                      }`}
                    />
                    {complianceMeta(complianceDrawerAudit.verdict).label}
                  </span>
                )}
              </div>
              <p className="mt-0.5 truncate text-xs text-[var(--ef-ink-muted)]">
                {complianceDrawerSku.product_name}
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭合规体检面板"
              onClick={() => setComplianceDrawerSkuId(null)}
              className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-5">
            {complianceDrawerAudit ? (
              <>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    {
                      label: 'Verified',
                      count: complianceDrawerAudit.claim_counts.verified,
                      dot: 'bg-[var(--ef-verified)]',
                    },
                    {
                      label: 'Pending',
                      count: complianceDrawerAudit.claim_counts.pending,
                      dot: 'bg-[var(--ef-accent)]',
                    },
                    {
                      label: 'Blocked',
                      count: complianceDrawerAudit.claim_counts.blocked,
                      dot: 'bg-[var(--ef-blocked)]',
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2.5 py-2 text-center"
                    >
                      <div className="font-mono-tabular text-base font-semibold text-[var(--ef-ink)]">
                        {item.count}
                      </div>
                      <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-[var(--ef-ink-muted)]">
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${item.dot}`}
                        />
                        {item.label}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  {complianceDrawerAudit.checks.map((chk) => {
                    const dotClass =
                      chk.severity === 'pass'
                        ? 'bg-[var(--ef-verified)]'
                        : chk.severity === 'blocked'
                        ? 'bg-[var(--ef-blocked)]'
                        : 'bg-[var(--ef-accent)]';
                    return (
                      <div
                        key={chk.id}
                        className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-medium text-[var(--ef-ink)]">
                            <span
                              aria-hidden="true"
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
                            />
                            <span>{chk.title}</span>
                          </div>
                          <span className="font-mono-tabular text-[10px] uppercase text-[var(--ef-ink-muted)]">
                            {chk.severity}
                          </span>
                        </div>
                        <p className="mt-1 pl-3.5 text-[11px] leading-relaxed text-[var(--ef-ink-muted)]">
                          {chk.detail}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-bg)] p-6 text-center text-xs text-[var(--ef-ink-muted)]">
                暂无体检记录
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 border-t border-[var(--ef-divider)] bg-[var(--ef-surface)] px-5 py-3">
            <button
              type="button"
              disabled={auditingSkuId === complianceDrawerSku.id}
              onClick={() =>
                void handleAuditSingleSku(complianceDrawerSku, true)
              }
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-50"
            >
              {auditingSkuId === complianceDrawerSku.id ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              重新体检
            </button>
            <button
              type="button"
              onClick={() => {
                const targetId = complianceDrawerSku.id;
                setComplianceDrawerSkuId(null);
                openCanvasForSku(targetId);
              }}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-3 py-1.5 text-xs font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
            >
              <GitBranch className="h-3.5 w-3.5" />
              打开画布
            </button>
          </div>
        </aside>
      )}

      {/* Right Slide-Over Async Queue Monitor Drawer */}
      {queueDrawerOpen && (
        <aside
          aria-labelledby="matrix-queue-title"
          className="ef-float absolute bottom-0 right-0 top-0 z-30 flex w-full sm:max-w-[380px] flex-col border-l border-[var(--ef-border)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--ef-divider)] px-4 py-3.5">
            <div>
              <h2
                id="matrix-queue-title"
                className="font-display text-xs font-semibold text-[var(--ef-ink)]"
              >
                渲染队列
              </h2>
              <p className="mt-0.5 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                {queue.activeJobs}/{queue.maxJobs} · 排队 {queue.queuedJobs}
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭任务队列"
              onClick={() => setQueueDrawerOpen(false)}
              className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 divide-y divide-[var(--ef-divider)] overflow-y-auto">
            {visibleReceipts?.error && (
              <p
                role="status"
                className="px-4 py-2 text-xs text-[var(--ef-blocked)]"
              >
                未能读取待核对回执
              </p>
            )}
            {queueFeed.length === 0 && (
              <div className="px-4 py-10 text-center text-xs text-[var(--ef-ink-muted)]">
                暂无队列任务
              </div>
            )}
            {queueFeed.map((t) => {
              const sku = skus.find((s) => s.id === t.sku_id);
              const isBusy = t.status === 'RENDERING' || t.status === 'QA_CHECK';
              const hasExternalVideo =
                t.video_check?.origin === 'external_upload';
              const receipt = visibleReceipts?.entries[t.id];
              const awaitingReceipt = Boolean(receipt && !receipt.verified);
              const unsubmitted = t.status === 'PENDING' && !t.queue_generation;
              const queueStatus =
                awaitingReceipt && receipt?.restored
                  ? '待核对'
                  : unsubmitted
                  ? '未提交'
                  : taskStatusLabel(t.status);
              return (
                <div key={t.id} className="flex items-start gap-3 p-3.5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
                    {t.task_type === 'video' ? (
                      <Film className="h-4 w-4 text-[var(--ef-ink-muted)]" />
                    ) : (
                      <SafeImage src={t.output_url} alt={t.title} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-[var(--ef-ink)]">
                        {t.title}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            t.status === 'FAILED'
                              ? 'bg-[var(--ef-blocked)]'
                              : t.status === 'COMPLETED'
                              ? 'bg-[var(--ef-verified)]'
                              : 'bg-[var(--ef-accent)]'
                          }`}
                        />
                        {queueStatus}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                      <span className="font-mono-tabular">{sku?.sku_code}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{t.workflow_key}</span>
                    </div>
                    {t.qa_feedback && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-[var(--ef-ink-secondary)]">
                        {t.qa_feedback}
                      </p>
                    )}
                    {receipt &&
                      !isBusy &&
                      t.status !== 'PENDING' &&
                      t.status !== 'COMPLETED' && (
                        <RenderReceiptReview
                          key={receipt.request_id}
                          receipt={receipt}
                          canVerify={canUploadMedia}
                          verified={Boolean(receipt.verified)}
                          onVerified={() =>
                            setReceiptState((state) => {
                              if (
                                state?.workspaceId !== currentWorkspaceId ||
                                state.entries[t.id]?.request_id !==
                                  receipt.request_id
                              ) {
                                return state;
                              }
                              return {
                                ...state,
                                entries: {
                                  ...state.entries,
                                  [t.id]: { ...receipt, verified: true },
                                },
                              };
                            })
                          }
                        />
                      )}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {canUploadMedia && canImportVideo(t) && (
                        <button
                          type="button"
                          onClick={() =>
                            setVideoImport({
                              task: t,
                              workspaceId: currentWorkspaceId,
                            })
                          }
                          className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-0.5 text-[11px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                        >
                          {hasExternalVideo ? '替换' : '导入'}
                        </button>
                      )}
                      {hasExternalVideo && t.video_check?.status === 'DECODED' && (
                        <button
                          type="button"
                          onClick={() =>
                            setReviewTarget({
                              skuId: t.sku_id,
                              id: t.id,
                              kind: 'task',
                              label: t.title,
                            })
                          }
                          className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-0.5 text-[11px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                        >
                          审校
                        </button>
                      )}
                      {!hasExternalVideo &&
                        (t.task_type === 'video' &&
                        t.status === 'PAUSED_FOR_APPROVAL' ? (
                          <button
                            type="button"
                            disabled={isBusy || awaitingReceipt}
                            onClick={() => {
                              const bestScene = tasks
                                .filter(
                                  (item) =>
                                    item.sku_id === t.sku_id &&
                                    item.task_type === 'scene' &&
                                    item.status === 'COMPLETED' &&
                                    Boolean(item.output_url)
                                )
                                .sort(
                                  (a, b) => (b.qa_score ?? 0) - (a.qa_score ?? 0)
                                )[0];
                              if (bestScene) {
                                void approveVideosForSku(t.sku_id, [
                                  bestScene.id,
                                ]);
                              } else {
                                setNotice({
                                  type: 'error',
                                  text: '请先生成达标场景图',
                                });
                              }
                            }}
                            className="rounded-lg bg-[var(--ef-primary)] px-2 py-0.5 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                          >
                            首帧放行
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy || awaitingReceipt}
                            onClick={() => void enqueueTask(t.id)}
                            className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                          >
                            {unsubmitted ? '提交' : '重跑'}
                          </button>
                        ))}
                      <button
                        type="button"
                        onClick={() => openCanvasForSku(t.sku_id)}
                        className="rounded-lg px-2 py-0.5 text-[11px] text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                      >
                        画布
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
          <div className="w-full max-w-md rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-5 text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)]">
                <Trash2 className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-sm font-semibold text-[var(--ef-ink)]">
                  {deletingTarget.mode === 'single'
                    ? `删除「${deletingTarget.sku.sku_code}」？`
                    : `删除 ${deletingTarget.skus.length} 个 SKU？`}
                </h3>
                <p className="mt-1 text-xs text-[var(--ef-ink-muted)]">
                  关联分镜、画布与精修记录将一并移除。
                </p>
                {deletingTarget.mode === 'batch' && (
                  <div className="mt-2 max-h-28 overflow-y-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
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
                className="rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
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
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-blocked)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60"
              >
                {deletingBusy && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
      {videoImport && videoImport.workspaceId === currentWorkspaceId && (
        <ExternalVideoDialog
          task={videoImport.task}
          ratio={
            videoImport.task.video_plan?.aspect_ratio ??
            (['16:9', '9:16'].includes(
              videoImport.task.prompt_payload.aspect_ratio ?? ''
            )
              ? videoImport.task.prompt_payload.aspect_ratio!
              : engineConfig.default_video_aspect)
          }
          duration={
            videoImport.task.video_plan?.video_duration ??
            videoImport.task.prompt_payload.video_duration ??
            engineConfig.default_video_duration
          }
          onClose={() => setVideoImport(null)}
          onImported={(task) => {
            if (
              videoImport.workspaceId !==
              useWorkbenchStore.getState().currentWorkspaceId
            ) {
              return;
            }
            setVideoImport(null);
            setNotice({ type: 'info', text: '成片已导入，等待素材审校' });
            void refreshSkus([task.sku_id]);
          }}
        />
      )}
      {reviewTarget && (
        <MediaReviewDialog
          target={reviewTarget}
          canReview={Boolean(currentUser && currentUser.role !== 'viewer')}
          onClose={() => setReviewTarget(null)}
          onReviewed={(review) => {
            setReviewTarget(null);
            setNotice({
              type: 'info',
              text:
                review.status === 'APPROVED' ? '素材审校已通过' : '素材已退回',
            });
            void fetchState();
          }}
        />
      )}

      {dragActive && (
        <div className="pointer-events-none absolute inset-3 z-[60] flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[var(--ef-accent)] bg-[var(--ef-glass-strong)] text-center backdrop-blur-sm">
          <FolderUp className="h-8 w-8 text-[var(--ef-ink)]" />
          <p className="font-display mt-2.5 text-sm font-semibold text-[var(--ef-ink)]">
            松开导入 SKU 文件夹
          </p>
        </div>
      )}
    </div>
  );
}
