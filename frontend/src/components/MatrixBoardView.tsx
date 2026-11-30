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
  Download,
  Film,
  FolderOpen,
  FolderUp,
  GitBranch,
  Languages,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  SUPPORTED_LANGUAGES,
  getLanguageConfig,
} from '../constants/localization';
import { PRODUCTION_MODE_OPTIONS } from '../constants/models';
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
import { BatchFolderImportModal } from './BatchFolderImportModal';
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
      return '排队中';
    case 'RENDERING':
      return '渲染中';
    case 'QA_CHECK':
      return '质检中';
    case 'PAUSED_FOR_APPROVAL':
      return '待审批';
    case 'COMPLETED':
      return task.qa_score !== null ? `${task.qa_score.toFixed(1)} 分` : '完成';
    case 'FAILED':
      return task.qa_score !== null ? `拦截 ${task.qa_score.toFixed(1)}` : '失败';
    case 'CANCELLED':
      return '已取消';
    case 'TIMED_OUT':
      return '已超时';
  }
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
    triggerVideos,
    setNewSkuModalOpen,
    setNotice,
  } = useWorkbenchStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'failed' | 'completed'>('all');
  const [planningSkuId, setPlanningSkuId] = useState<string | null>(null);
  const [localizingSkuId, setLocalizingSkuId] = useState<string | null>(null);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);
  const [selectedSceneTaskIds, setSelectedSceneTaskIds] = useState<string[]>([]);
  const [approvingVideos, setApprovingVideos] = useState(false);
  const [selectedSkuIds, setSelectedSkuIds] = useState<string[]>([]);
  const [batchBrandId, setBatchBrandId] = useState('');
  const [applyingBatchBrand, setApplyingBatchBrand] = useState(false);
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
            canApproveScene(task.status, task.qa_score)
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
        if (statusFilter === 'completed') {
          const assigned = slots.filter(
            (task): task is RenderTask => Boolean(task)
          );
          return (
            assigned.length > 0 &&
            assigned.every(
              (task) =>
                task.status === 'COMPLETED' ||
                task.status === 'PAUSED_FOR_APPROVAL'
            )
          );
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

  const completedCount = useMemo(
    () => tasks.filter((t) => t.status === 'COMPLETED').length,
    [tasks]
  );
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
          return (
            <div className="flex min-w-[260px] flex-col gap-2 py-1">
              <label className="flex w-fit cursor-pointer items-center gap-1.5 text-[10px] text-[#7C8496]">
                <input
                  type="checkbox"
                  checked={selectedSkuIds.includes(sku.id)}
                  onChange={() => toggleSkuSelection(sku.id)}
                  aria-label={`选择 ${sku.sku_code} 用于批量操作`}
                  className="accent-[#E5A93C]"
                />
                批量选择
              </label>
              <div>
                <div className="flex items-center gap-2 text-xs text-[#7C8496]">
                  <span className="font-mono-tabular font-semibold text-[#F3F4F6]">
                    {sku.sku_code}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{skuStatusLabel(sku.status)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#E5A93C]">
                    {langCfg.nameZh}
                    {langCfg.direction === 'rtl' ? ' RTL' : ''}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-[13px] font-medium text-[#F3F4F6]">
                  {sku.localized_copy?.[langCfg.code]?.product_name || sku.product_name}
                </div>
              </div>

              <select
                aria-label={`为 ${sku.sku_code} 选择品牌基因`}
                value={sku.brand_id}
                onChange={(e) => void bindSkuBrand(sku.id, e.target.value)}
                className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-1.5 text-xs text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>

              <div className="grid grid-cols-3 gap-1.5">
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
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-1 text-[11px] text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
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
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-1 text-[11px] text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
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
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-1 text-[11px] text-[#E5A93C] focus:border-[#E5A93C] focus:outline-none"
                >
                  {PRODUCTION_MODE_OPTIONS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.shortLabel}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openCanvasForSku(sku.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-2 py-1.5 text-[11px] font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 transition-colors hover:border-white/25 hover:text-white"
                >
                  <GitBranch className="h-3 w-3" aria-hidden="true" />
                  画布
                </button>
                <button
                  type="button"
                  onClick={() => openProductFolder(sku.id)}
                  title={`打开产品专属文件夹：${sku.folder_path || sku.sku_code}`}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-2 py-1.5 text-[11px] font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 transition-colors hover:border-[#E5A93C]/50 hover:text-white"
                >
                  <FolderOpen className="h-3 w-3 text-[#E5A93C]" aria-hidden="true" />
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
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-2 py-1.5 text-[11px] font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 transition-colors hover:border-[#E5A93C]/50 hover:text-white disabled:opacity-50"
                >
                  {isLocalizing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Languages className="h-3 w-3 text-[#E5A93C]" />
                  )}
                  转译文案
                </button>
                <button
                  type="button"
                  disabled={isPlanning}
                  onClick={() => void handlePlanAndRun(sku)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#E5A93C]/15 px-2.5 py-1.5 text-[11px] font-medium text-[#E5A93C] whitespace-nowrap shrink-0 transition-colors hover:bg-[#E5A93C]/25 disabled:opacity-50"
                >
                  {isPlanning ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                  )}
                  {isPlanning
                    ? '策划中...'
                    : sku.production_mode === 'video_only'
                    ? 'VLM 生视频'
                    : 'VLM 策划出图'}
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
            <div className="py-1">
              <div className="relative h-[106px] w-[96px] overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]">
                <SafeImage
                  src={sku.cutout_image_url || sku.source_images[0]}
                  alt={`${sku.product_name} 货源原图`}
                  fallbackLabel="待上传"
                />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2 pb-1.5 pt-4 text-[10px] text-[#D1D5DB]">
                  原图 / 抠图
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
                <div className="flex h-[106px] w-[96px] items-center justify-center rounded-xl border border-dashed border-white/[0.08] text-[11px] text-[#6B7280]">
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
            const canCancel =
              task.status === 'PENDING' ||
              task.status === 'RENDERING' ||
              task.status === 'QA_CHECK' ||
              task.status === 'PAUSED_FOR_APPROVAL';
            const sceneSelectable =
              task.task_type === 'scene' &&
              Boolean(task.output_url) &&
              canApproveScene(task.status, task.qa_score);
            const sceneSelected = selectedSceneTaskIds.includes(task.id);
            const approvedScene = tasks
              .filter(
                (candidate) =>
                  candidate.sku_id === sku.id &&
                  candidate.task_type === 'scene' &&
                  Boolean(candidate.output_url) &&
                  canApproveScene(candidate.status, candidate.qa_score)
              )
              .sort((a, b) => (b.qa_score ?? 0) - (a.qa_score ?? 0))[0];

            return (
              <div className="py-1">
                <div
                  onDoubleClick={() => {
                    if (task.output_url) openStudioForTask(task.id);
                  }}
                  title={task.qa_feedback || task.title}
                  className={`group relative h-[106px] w-[96px] overflow-hidden rounded-xl border bg-[#090A0D] transition-colors ${
                    task.status === 'FAILED'
                      ? 'border-[#EF4444]/50'
                      : sceneSelected
                      ? 'border-[#818CF8] ring-1 ring-[#818CF8]/45'
                      : isVideoGate
                      ? 'border-[#6366F1]/45'
                      : task.status === 'RENDERING' || task.status === 'QA_CHECK'
                      ? 'border-[#E5A93C]/60'
                      : 'border-white/[0.08] hover:border-white/25'
                  }`}
                >
                  {task.output_url ? (
                    <SafeImage
                      src={task.output_url}
                      alt={task.title}
                      fallbackLabel={task.workflow_key}
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 text-center text-[#6B7280]">
                      {task.status === 'RENDERING' || task.status === 'QA_CHECK' ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[#E5A93C]" />
                      ) : task.task_type === 'video' ? (
                        <Film className="h-4 w-4 text-[#818CF8]" />
                      ) : (
                        <Wand2 className="h-4 w-4 opacity-45" />
                      )}
                      <span className="w-full truncate font-mono-tabular text-[10px]">
                        {task.workflow_key.replace('wf_', '')}
                      </span>
                    </div>
                  )}

                  {/* Measured Bottom Scrim */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/90 via-black/45 to-transparent px-2 pb-1.5 pt-5 text-[10px]">
                    <span
                      className={`truncate font-mono-tabular font-medium ${getScoreScrimTone(
                        task
                      )}`}
                    >
                      {getStatusText(task)}
                    </span>
                    {task.retry_count > 0 && (
                      <span className="font-mono-tabular text-[#9CA3AF]">
                        r{task.retry_count}
                      </span>
                    )}
                  </div>

                  {/* Hover Action Overlay */}
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/75 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                    {task.output_url && (
                      <button
                        type="button"
                        onClick={() => openStudioForTask(task.id)}
                        className="w-16 rounded-md bg-[#E5A93C] py-1 text-[10px] font-semibold text-[#090A0D] hover:bg-[#EEB854]"
                      >
                        精修排版
                      </button>
                    )}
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
                      className="w-16 rounded-md border border-white/20 bg-[#181B24] py-1 text-[10px] font-medium text-white hover:bg-[#232836] disabled:opacity-50"
                    >
                      {isVideoGate
                        ? approvedScene
                          ? '最佳首帧放行'
                          : '缺少场景图'
                        : task.output_url
                        ? '重跑'
                        : '生成'}
                    </button>
                    {canCancel && (
                      <button
                        type="button"
                        onClick={() => void cancelTask(task.id)}
                        className="inline-flex w-16 items-center justify-center gap-1 rounded-md border border-[#EF4444]/35 bg-[#EF4444]/12 py-1 text-[10px] font-medium text-[#FCA5A5] hover:bg-[#EF4444]/20"
                      >
                        <X className="h-2.5 w-2.5" />
                        取消
                      </button>
                    )}
                  </div>

                  {sceneSelectable && (
                    <label
                      title="勾选为视频首帧"
                      className={`absolute left-1.5 top-1.5 z-20 flex h-5 w-5 cursor-pointer items-center justify-center rounded-md border backdrop-blur-sm transition-colors ${
                        sceneSelected
                          ? 'border-[#A5B4FC] bg-[#6366F1] text-white'
                          : 'border-white/25 bg-black/60 text-transparent hover:text-white'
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
      selectedSceneTaskIds,
      tasks,
      approveVideosForSku,
      enqueueTask,
      cancelTask,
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
      {/* Real Data Summary Strip */}
      <div className="grid grid-cols-2 border-b border-white/[0.07] bg-[#0D0F14] sm:grid-cols-4">
        <div className="border-b border-r border-white/[0.06] px-6 py-3 sm:border-b-0">
          <div className="text-[11px] text-[#7C8496]">SKU 生产批次</div>
          <div className="mt-0.5 font-mono-tabular text-lg font-semibold text-[#F3F4F6]">
            {skus.length}
          </div>
        </div>
        <div className="border-b border-white/[0.06] px-6 py-3 sm:border-b-0 sm:border-r">
          <div className="text-[11px] text-[#7C8496]">ARQ 异步并发与排队</div>
          <div className="mt-0.5 flex items-baseline gap-2 font-mono-tabular text-lg font-semibold text-[#F3F4F6]">
            <span>
              {queue.activeJobs}/{queue.maxJobs}
            </span>
            <span className="text-xs font-normal text-[#7C8496]">
              排队 {queue.queuedJobs} · {sseConnected ? '实时同步' : '重连中'}
            </span>
          </div>
        </div>
        <div className="border-r border-white/[0.06] px-6 py-3">
          <div className="text-[11px] text-[#7C8496]">质检达标成片</div>
          <div className="mt-0.5 font-mono-tabular text-lg font-semibold text-[#22C55E]">
            {completedCount}
          </div>
        </div>
        <div className="px-6 py-3">
          <div className="text-[11px] text-[#7C8496]">质检拦截 / 视频审批门</div>
          <div className="mt-0.5 flex items-baseline gap-2 font-mono-tabular text-lg font-semibold">
            <span className="text-[#EF4444]">{failedCount}</span>
            <span className="text-xs font-normal text-[#7C8496]">/</span>
            <span className="text-[#818CF8]">{pausedVideoCount}</span>
          </div>
        </div>
      </div>

      {/* Workspace Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] bg-[#11131A] px-6 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7C8496]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索 SKU 编号或商品名称..."
              className="w-56 rounded-lg border border-white/[0.09] bg-[#090A0D] py-1.5 pl-8 pr-3 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#E5A93C] focus:outline-none"
            />
          </div>

          <div
            role="group"
            aria-label="矩阵状态筛选"
            className="flex items-center gap-1 rounded-lg bg-[#090A0D] p-1"
          >
            {(
              [
                { id: 'all', label: '全部批次' },
                { id: 'active', label: '队列执行中' },
                { id: 'failed', label: `失败格 (${failedCount})` },
                { id: 'completed', label: '已达标' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-md px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-[#181B24] text-[#F3F4F6]'
                    : 'text-[#7C8496] hover:text-[#D1D5DB]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#090A0D] p-1">
            <span className="px-1.5 text-[10px] text-[#7C8496]">
              已选 {selectedSkuIds.length}
            </span>
            <select
              aria-label="批量品牌基因"
              value={batchBrandId}
              onChange={(event) => setBatchBrandId(event.target.value)}
              className="max-w-40 rounded-md border border-white/[0.08] bg-[#141720] px-2 py-1 text-[11px] text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
            >
              <option value="">选择品牌基因</option>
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
              className="inline-flex items-center gap-1 rounded-md bg-[#E5A93C]/15 px-2 py-1 text-[11px] font-medium text-[#FDE68A] hover:bg-[#E5A93C]/25 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {applyingBatchBrand && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              批量应用
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-3 py-1.5 text-xs font-medium text-[#FDE68A] whitespace-nowrap shrink-0 transition-colors hover:bg-[#E5A93C]/20"
          >
            <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
            导入 SKU 文件夹
          </button>

          <button
            type="button"
            onClick={() => setQueueDrawerOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              queueDrawerOpen
                ? 'border-[#E5A93C]/50 bg-[#E5A93C]/15 text-[#E5A93C]'
                : 'border-white/[0.1] bg-[#181B24] text-[#D1D5DB] hover:text-white'
            }`}
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            异步队列监控
          </button>

          <button
            type="button"
            onClick={() => void retryAllFailed()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs font-medium text-[#F3F4F6] whitespace-nowrap shrink-0 transition-colors hover:border-[#EF4444]/50"
          >
            <RotateCcw className="h-3.5 w-3.5 text-[#EF4444]" aria-hidden="true" />
            仅重跑失败格 ({failedCount})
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/15 px-3 py-1.5 text-xs font-medium text-[#A5B4FC] whitespace-nowrap shrink-0 transition-colors hover:bg-[#6366F1]/25 disabled:cursor-not-allowed disabled:opacity-40"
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
            onClick={handleExportBundle}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 transition-colors hover:border-white/25 hover:text-white"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            打包导出清单
          </button>
        </div>
      </div>

      {/* Main Matrix Table */}
      <div
        ref={matrixScrollRef}
        className="flex-1 overflow-auto px-6 py-4"
      >
        {rows.length === 0 ? (
          <div className="flex h-72 flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#11131A] text-center">
            <p className="text-sm font-medium text-[#F3F4F6]">
              当前筛选条件下暂无 SKU 批次
            </p>
            <p className="mt-1 text-xs text-[#7C8496]">
              拖拽货源图批量建档，或切换状态筛选条件查看全部队列。
            </p>
            <button
              type="button"
              onClick={() => setNewSkuModalOpen(true)}
              className="mt-4 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854]"
            >
              新建首个 SKU 批次
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#11131A]">
            <table
              className="w-max min-w-full border-collapse text-left"
              aria-rowcount={tableRows.length}
            >
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr
                    key={headerGroup.id}
                    className="border-b border-white/[0.07] bg-[#151821]"
                  >
                    {headerGroup.headers.map((header) => (
                      <th
                        key={header.id}
                        className={`px-3 py-3 text-xs font-medium text-[#9CA3AF] whitespace-nowrap ${
                          header.column.id === 'sku_info'
                            ? 'sticky left-0 z-20 bg-[#151821] shadow-[8px_0_16px_rgba(0,0,0,0.28)]'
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
              <tbody className="divide-y divide-white/[0.06]">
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
                    className="group transition-colors hover:bg-[#161923]"
                  >
                    {row.getVisibleCells().map((cell) => (
                      <td
                        key={cell.id}
                        className={`px-3 py-3 align-top ${
                          cell.column.id === 'sku_info'
                            ? 'sticky left-0 z-10 bg-[#11131A] shadow-[8px_0_16px_rgba(0,0,0,0.28)] group-hover:bg-[#161923]'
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
              <div className="flex items-center justify-between border-t border-white/[0.07] px-4 py-3 text-[11px] text-[#7C8496]">
                <span>
                  已加载 {skus.length}/{statePagination.total} 个 SKU
                </span>
                <button
                  type="button"
                  onClick={() => void loadMoreSkus()}
                  className="rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 font-medium text-[#D1D5DB] hover:border-[#E5A93C]/40 hover:text-white"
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
        <aside className="absolute bottom-0 right-0 top-0 z-30 flex w-[360px] flex-col border-l border-white/[0.09] bg-[#11131A]/96 backdrop-blur-md shadow-[-20px_0_50px_rgba(0,0,0,0.55)]">
          <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3.5">
            <div>
              <h2 className="text-xs font-semibold text-[#F3F4F6]">
                ARQ 异步任务状态机监控
              </h2>
              <p className="mt-0.5 font-mono-tabular text-[11px] text-[#7C8496]">
                并发 {queue.activeJobs}/{queue.maxJobs} · 排队 {queue.queuedJobs}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setQueueDrawerOpen(false)}
              className="rounded-lg p-1 text-[#7C8496] hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 divide-y divide-white/[0.06] overflow-y-auto">
            {queueFeed.length === 0 && (
              <div className="px-4 py-10 text-center text-xs text-[#7C8496]">
                队列里还没有任务。在矩阵里策划或重跑后，进度会显示在这里。
              </div>
            )}
            {queueFeed.map((t) => {
              const sku = skus.find((s) => s.id === t.sku_id);
              const isBusy = t.status === 'RENDERING' || t.status === 'QA_CHECK';
              return (
                <div key={t.id} className="flex items-start gap-3 p-3.5">
                  <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#090A0D]">
                    <SafeImage src={t.output_url} alt={t.title} />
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
                        {taskStatusLabel(t.status)}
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
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void enqueueTask(t.id)}
                        className="rounded border border-white/[0.1] bg-[#181B24] px-2 py-0.5 text-[11px] text-[#D1D5DB] hover:text-white disabled:opacity-50"
                      >
                        {t.status === 'PAUSED_FOR_APPROVAL' ? '触发' : '重跑'}
                      </button>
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
