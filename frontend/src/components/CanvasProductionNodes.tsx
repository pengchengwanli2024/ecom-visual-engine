import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Handle,
  Position,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  CloudUpload,
  FileText,
  Film,
  Languages,
  Loader2,
  Paintbrush,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  SUPPORTED_LANGUAGES,
  getLanguageConfig,
} from '../constants/localization';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  CopyStyleKey,
  OAuthProviderId,
  SupportedLanguageCode,
} from '../types/workbench';
import {
  LovartNodeToolbar,
  NodeExecutionFooter,
  pinColorMeta,
  type CustomNodeData,
} from './CanvasExtraNodes';
import { SafeImage } from './SafeImage';

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function activateNodeFromKeyboard(
  event: ReactKeyboardEvent<HTMLDivElement>,
  activate: () => void
) {
  if (event.target !== event.currentTarget) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  event.stopPropagation();
  activate();
}

function nodeFrameClass(selected: boolean): string {
  return selected
    ? 'border-[var(--ef-accent)] ring-2 ring-[#2563EB]/20'
    : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]';
}

export function SourceNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const sku = useWorkbenchStore((s) => s.skus.find((x) => x.id === data.skuId));
  const uploadSkuFolderMedia = useWorkbenchStore((s) => s.uploadSkuFolderMedia);
  const setNotice = useWorkbenchStore((s) => s.setNotice);
  const sourceInputRef = useRef<HTMLInputElement | null>(null);
  const competitorInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingSlot, setUploadingSlot] = useState<'source' | 'competitor' | null>(
    null
  );
  if (!sku) return null;

  const uploadImage = async (
    file: File | undefined,
    folderType: 'source' | 'competitor'
  ) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setNotice({ type: 'error', text: '请选择 PNG、JPG、WebP 或 GIF 图片。' });
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setNotice({ type: 'error', text: '单张图片不能超过 15MB。' });
      return;
    }
    setUploadingSlot(folderType);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      await uploadSkuFolderMedia(
        sku.id,
        folderType,
        dataUrl,
        `${sku.sku_code} · ${file.name}`
      );
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '图片上传失败',
      });
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleDrop = (
    event: DragEvent<HTMLButtonElement>,
    folderType: 'source' | 'competitor'
  ) => {
    event.preventDefault();
    event.stopPropagation();
    void uploadImage(event.dataTransfer.files[0], folderType);
  };

  const hasSource = Boolean(sku.source_images[0] || sku.cutout_image_url);
  const pinMeta = pinColorMeta(data.pinColor);
  const pickRing = data.isReferencePicked
    ? 'border-[#2563EB] ring-2 ring-[#2563EB]/35'
    : data.isPickReferenceMode
    ? 'hover:border-[#3B82F6] hover:ring-2 hover:ring-[#3B82F6]/25'
    : '';

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '货源与竞品输入'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className="w-[248px] text-[var(--ef-ink)] focus:outline-none"
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />

      {/* Minimal External Top Edge: Status Dot + Title + 6-Color Pin Tag */}
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              hasSource ? 'bg-[#16A34A]' : 'bg-[var(--ef-border-strong)]'
            }`}
          />
          <span className="truncate text-[11.5px] font-semibold text-[var(--ef-ink)]">
            {data.label || '货源与竞品输入'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {pinMeta && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--ef-ink-secondary)]">
              <span className={`h-1.5 w-1.5 rounded-full ${pinMeta.dotClass}`} />
              Pin
            </span>
          )}
          {data.isReferencePicked && (
            <span className="rounded-full bg-[#2563EB] px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
              已选参考
            </span>
          )}
        </div>
      </div>

      {/* Pure Image-First Full-Bleed Card */}
      <div
        className={`relative overflow-hidden rounded-2xl border bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] transition-all ${nodeFrameClass(
          Boolean(selected)
        )} ${pickRing}`}
      >
        <div className="relative h-[204px] w-full overflow-hidden">
          <button
            type="button"
            aria-label="上传或替换货源底图"
            disabled={uploadingSlot !== null}
            onClick={(event) => {
              if (data.isPickReferenceMode) {
                event.stopPropagation();
                data.onPickReferenceCandidate?.(id);
                return;
              }
              event.stopPropagation();
              sourceInputRef.current?.click();
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDrop={(event) => handleDrop(event, 'source')}
            className="nodrag group relative h-full w-full overflow-hidden ef-checkerboard text-left disabled:opacity-70"
          >
            <SafeImage
              src={sku.source_images[0] || sku.cutout_image_url}
              alt={sku.product_name}
              fallbackLabel="货源图"
              className="ef-media-zoom h-full w-full object-contain"
            />
            {!data.isPickReferenceMode && (
              <span
                data-photo-scrim="true"
                className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/50 text-[10.5px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              >
                {uploadingSlot === 'source' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CloudUpload className="h-4 w-4" />
                )}
                {uploadingSlot === 'source' ? '上传中' : '替换原图'}
              </span>
            )}
          </button>
          <input
            ref={sourceInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(event) => {
              void uploadImage(event.target.files?.[0], 'source');
              event.target.value = '';
            }}
          />

          {/* Compact Corner Competitor Reference Upload Slot */}
          <button
            type="button"
            aria-label="上传或替换竞品参考图"
            disabled={uploadingSlot !== null}
            onClick={(event) => {
              event.stopPropagation();
              competitorInputRef.current?.click();
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDrop={(event) => handleDrop(event, 'competitor')}
            title="上传或替换竞品参考图"
            className="nodrag group absolute bottom-2 right-2 h-12 w-12 overflow-hidden rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)]/95 shadow-md backdrop-blur-sm transition-transform hover:scale-105 disabled:opacity-70"
          >
            <SafeImage
              src={sku.competitor_images[0]}
              alt="竞品参考"
              fallbackLabel="参考"
              className="h-full w-full object-cover"
            />
            <span
              data-photo-scrim="true"
              className="absolute inset-0 flex items-center justify-center bg-black/55 text-[9px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            >
              {uploadingSlot === 'competitor' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <CloudUpload className="h-3 w-3" />
              )}
            </span>
          </button>
          <input
            ref={competitorInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(event) => {
              void uploadImage(event.target.files?.[0], 'competitor');
              event.target.value = '';
            }}
          />
        </div>
      </div>

      <Handle
        id="image-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
        title="图像输出端口 (image-out)"
      />
    </div>
  );
}

export function BrandNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const sku = useWorkbenchStore((s) => s.skus.find((x) => x.id === data.skuId));
  const brands = useWorkbenchStore((s) => s.brands);
  const bindSkuBrand = useWorkbenchStore((s) => s.bindSkuBrand);
  const brand = brands.find((b) => b.id === sku?.brand_id);

  if (!sku || !brand) return null;

  const rawLabel = (data.label || '').trim();
  const brandNodeLabel =
    !rawLabel ||
    rawLabel === '品牌基因' ||
    rawLabel === '品牌基因库' ||
    rawLabel === '品牌基因约束'
      ? '品牌套件'
      : rawLabel.replace(/品牌基因库?/g, '品牌套件');

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${brandNodeLabel}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[248px] overflow-hidden rounded-2xl border bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] transition-all ${nodeFrameClass(
        Boolean(selected)
      )}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />

      <div className="flex items-center justify-between px-3.5 py-2.5">
        <span className="truncate text-xs font-semibold text-[var(--ef-ink)]">
          {brandNodeLabel}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          套件
        </span>
      </div>

      <div className="space-y-2 px-3 pb-3">
        <select
          aria-label="节点品牌套件选择"
          value={brand.id}
          onChange={(e) => void bindSkuBrand(sku.id, e.target.value)}
          className="nodrag w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
        >
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>

        <div className="flex items-center justify-between rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5">
          <span className="truncate text-[10px] text-[var(--ef-ink-muted)]">
            {brand.camera_lens}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {[
              brand.color_palette.primary,
              brand.color_palette.accent,
              brand.color_palette.bg,
            ].map((hex, i) => (
              <span
                key={`${hex}-${i}`}
                className="h-3.5 w-3.5 rounded-full border border-[var(--ef-border-strong)]"
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
        </div>
      </div>

      <Handle
        id="brand-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]"
        title="品牌套件输出端口 (brand-out)"
      />
    </div>
  );
}

export function PlannerNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const sku = useWorkbenchStore((s) => s.skus.find((x) => x.id === data.skuId));
  const runVlmPlan = useWorkbenchStore((s) => s.runVlmPlan);
  const updateSkuLocalization = useWorkbenchStore((s) => s.updateSkuLocalization);
  const localizeSku = useWorkbenchStore((s) => s.localizeSku);
  const [busy, setBusy] = useState(false);
  const [localizing, setLocalizing] = useState(false);

  if (!sku) return null;
  const isPlanning = busy || sku.status === 'PLANNING';
  const targetLang: SupportedLanguageCode = sku.target_lang || 'zh';
  const copyStyle: CopyStyleKey = sku.copy_style || 'luxury_minimal';
  const langCfg = getLanguageConfig(targetLang);

  const handleRun = async (autoEnqueue: boolean) => {
    setBusy(true);
    try {
      await runVlmPlan(sku.id, autoEnqueue);
    } finally {
      setBusy(false);
    }
  };

  const handleLocalize = async () => {
    setLocalizing(true);
    try {
      await localizeSku(sku.id, targetLang, copyStyle);
    } finally {
      setLocalizing(false);
    }
  };

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || 'AI 视觉策划'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[296px] overflow-hidden rounded-2xl border bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] transition-all ${nodeFrameClass(
        Boolean(selected)
      )}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="image-in"
        type="target"
        position={Position.Left}
        style={{ top: '34%' }}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
        title="图像输入端口 (image-in)"
      />
      <Handle
        id="brand-in"
        type="target"
        position={Position.Left}
        style={{ top: '70%' }}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]"
        title="品牌套件输入端口 (brand-in)"
      />

      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-3.5 py-2.5">
        <span className="text-xs font-semibold text-[var(--ef-ink)]">
          AI 视觉策划
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          {langCfg.code.toUpperCase()} · {langCfg.direction.toUpperCase()}
        </span>
      </div>

      <div className="nodrag space-y-2 p-3">
        <div className="grid grid-cols-2 gap-1.5">
          <select
            aria-label="选择目标市场语种"
            value={targetLang}
            onChange={(e) =>
              void updateSkuLocalization(
                sku.id,
                e.target.value as SupportedLanguageCode,
                copyStyle
              )
            }
            className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.nameZh}
              </option>
            ))}
          </select>

          <select
            aria-label="选择目标文案风格"
            value={copyStyle}
            onChange={(e) =>
              void updateSkuLocalization(
                sku.id,
                targetLang,
                e.target.value as CopyStyleKey
              )
            }
            className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
          >
            {COPY_STYLE_PRESETS.map((st) => (
              <option key={st.key} value={st.key}>
                {st.label.split(' · ')[0]}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          disabled={localizing}
          onClick={() => void handleLocalize()}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] disabled:opacity-50"
        >
          {localizing ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Languages className="h-3 w-3" />
          )}
          {localizing ? '转译中…' : '多语锁定'}
        </button>

        <div className="flex items-center gap-1.5 pt-0.5">
          <button
            type="button"
            disabled={isPlanning}
            onClick={() => void handleRun(false)}
            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:opacity-50"
          >
            {isPlanning ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            仅规划
          </button>
          <button
            type="button"
            disabled={isPlanning}
            onClick={() => void handleRun(true)}
            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
          >
            <Play className="h-3 w-3" />
            规划出图
          </button>
        </div>
      </div>

      <Handle
        id="plan-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
        title="分镜输出端口 (plan-out)"
      />
    </div>
  );
}

export function RenderNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const task = useWorkbenchStore((s) =>
    s.tasks.find((t) => t.id === data.taskId || t.node_id === data.taskId)
  );
  const enqueueTask = useWorkbenchStore((s) => s.enqueueTask);
  const cancelTask = useWorkbenchStore((s) => s.cancelTask);
  const openStudioForTask = useWorkbenchStore((s) => s.openStudioForTask);

  if (!task) return null;

  const isBusy =
    task.status === 'PENDING' ||
    task.status === 'RENDERING' ||
    task.status === 'QA_CHECK';
  const isFailed =
    task.status === 'FAILED' || task.status === 'TIMED_OUT';
  const isVideoGate =
    task.task_type === 'video' && task.status === 'PAUSED_FOR_APPROVAL';
  const isActive = Boolean(selected || data.isSelected);

  const statusDotColor = isFailed
    ? 'bg-[#DC2626]'
    : isBusy || isActive
    ? 'bg-[var(--ef-accent)]'
    : task.status === 'COMPLETED'
    ? 'bg-[#16A34A]'
    : 'bg-[var(--ef-border-strong)]';
  const pinMeta = pinColorMeta(data.pinColor);
  const pickRing = data.isReferencePicked
    ? 'border-[#2563EB] ring-2 ring-[#2563EB]/35'
    : data.isPickReferenceMode
    ? 'hover:border-[#3B82F6] hover:ring-2 hover:ring-[#3B82F6]/25'
    : '';

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${task.title}生成节点，按 Enter 打开属性面板`}
      onClick={(event) => {
        if (data.isPickReferenceMode) {
          event.stopPropagation();
          data.onPickReferenceCandidate?.(id);
          return;
        }
        data.onSelectTask?.(task.id);
      }}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectTask?.(task.id))
      }
      onDoubleClick={() => {
        if (!data.isPickReferenceMode && task.output_url) {
          openStudioForTask(task.id);
        }
      }}
      className="group w-[248px] text-[var(--ef-ink)] focus:outline-none"
    >
      <LovartNodeToolbar
        nodeId={id}
        selected={Boolean(selected)}
        data={{
          ...data,
          taskId: task.id,
          canRun: !isBusy,
          hasOutput: Boolean(task.output_url),
          outputUrl: task.output_url,
        }}
      />
      <Handle
        id="plan-in"
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]"
        title="分镜输入端口 (plan-in)"
      />

      {/* Minimal External Top Edge: Status Dot + Title + QA + 6-Color Pin Tag */}
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotColor}`} />
          <span className="truncate text-[11.5px] font-semibold text-[var(--ef-ink)]">
            {task.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {task.qa_score !== null && (
            <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              {task.qa_score.toFixed(1)}
            </span>
          )}
          {pinMeta && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--ef-ink-secondary)]">
              <span className={`h-1.5 w-1.5 rounded-full ${pinMeta.dotClass}`} />
              Pin
            </span>
          )}
          {data.isReferencePicked && (
            <span className="rounded-full bg-[#2563EB] px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
              已选参考
            </span>
          )}
        </div>
      </div>

      {/* Pure Image-First Full-Bleed Card */}
      <div
        className={`relative overflow-hidden rounded-2xl border bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] transition-all ${nodeFrameClass(
          isActive
        )} ${pickRing}`}
      >
        <div
          className={`relative h-[204px] w-full overflow-hidden ${
            task.output_url ? 'ef-checkerboard' : 'bg-[var(--ef-surface-subtle)]'
          }`}
        >
          {task.output_url ? (
            <SafeImage
              src={task.output_url}
              alt={task.title}
              className="ef-media-zoom h-full w-full object-contain"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[var(--ef-ink-muted)]">
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--ef-accent)]" />
              ) : task.task_type === 'video' ? (
                <Film className="h-4 w-4" />
              ) : (
                <Workflow className="h-4 w-4 opacity-50" />
              )}
              <span className="text-[11px]">
                {isBusy
                  ? '渲染中'
                  : isVideoGate
                  ? '待审批'
                  : isFailed
                  ? '失败'
                  : '待渲染'}
              </span>
            </div>
          )}

          {/* Subtle Hover Corner Quick Action */}
          {!data.isPickReferenceMode && (
            <div className="nodrag absolute bottom-2 right-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              {isBusy || isVideoGate ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void cancelTask(task.id);
                  }}
                  title="取消"
                  className="inline-flex h-6 items-center gap-1 rounded-full bg-black/75 px-2 text-[10px] font-medium text-white backdrop-blur-md hover:bg-[#DC2626]"
                >
                  <X className="h-3 w-3" />
                  取消
                </button>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void enqueueTask(task.id);
                  }}
                  title={task.output_url ? '重跑' : '渲染'}
                  className="inline-flex h-6 items-center gap-1 rounded-full bg-black/75 px-2 text-[10px] font-medium text-white backdrop-blur-md hover:bg-black"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  {task.output_url ? '重跑' : '渲染'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Ultra-slim Status Strip ONLY when running / error / paused */}
        {(isBusy || isFailed || isVideoGate) && (
          <div
            className={`flex items-center justify-between border-t px-2.5 py-1 text-[10px] ${
              isFailed
                ? 'border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)]'
                : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-accent)]'
            }`}
          >
            <span className="truncate font-medium">
              {isBusy
                ? '正在渲染…'
                : isFailed
                ? task.qa_feedback || '执行失败'
                : '等待首帧放行'}
            </span>
            <span className="font-mono-tabular uppercase">{task.task_type}</span>
          </div>
        )}
      </div>

      <Handle
        id="render-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
        title="产出串联端口 (render-out)"
      />
    </div>
  );
}

export function PromptNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const [text, setText] = useState(
    data.promptText || ''
  );

  useEffect(() => {
    if (typeof data.promptText === 'string' && data.promptText !== text) {
      setText(data.promptText);
    }
  }, [data.promptText]);

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '创意指令'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[264px] overflow-hidden rounded-2xl border bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] transition-all ${nodeFrameClass(
        Boolean(selected)
      )}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <FileText className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
          {data.label || '创意指令'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          {text.length}
        </span>
      </div>

      <div className="nodrag p-2.5">
        <textarea
          rows={3}
          value={text}
          onChange={(e) => {
            const val = e.target.value;
            setText(val);
            data.onUpdateNodeData?.(id, { promptText: val });
          }}
          placeholder="输入提示词..."
          className="w-full resize-none rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 text-[11px] leading-relaxed text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
        />
      </div>

      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="prompt-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
        title="创意指令输出端口 (prompt-out)"
      />
    </div>
  );
}

export function TranslateNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const sku = useWorkbenchStore((s) => s.skus.find((x) => x.id === data.skuId));
  const updateSkuLocalization = useWorkbenchStore((s) => s.updateSkuLocalization);
  const localizeSku = useWorkbenchStore((s) => s.localizeSku);
  const [busy, setBusy] = useState(false);

  if (!sku) return null;
  const targetLang: SupportedLanguageCode =
    data.targetLang || sku.target_lang || 'en';
  const copyStyle: CopyStyleKey =
    data.copyStyle || sku.copy_style || 'luxury_minimal';
  const langCfg = getLanguageConfig(targetLang);

  const handleLangChange = (nextLang: SupportedLanguageCode) => {
    data.onUpdateNodeData?.(id, { targetLang: nextLang });
    void updateSkuLocalization(sku.id, nextLang, copyStyle);
  };

  const handleStyleChange = (nextStyle: CopyStyleKey) => {
    data.onUpdateNodeData?.(id, { copyStyle: nextStyle });
    void updateSkuLocalization(sku.id, targetLang, nextStyle);
  };

  const handleRunTranslate = async () => {
    setBusy(true);
    try {
      await localizeSku(sku.id, targetLang, copyStyle);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '多语种转译'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[276px] overflow-hidden rounded-2xl border bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] transition-all ${nodeFrameClass(
        Boolean(selected)
      )}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="translate-in"
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]"
        title="分镜输入端口 (translate-in)"
      />

      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <Languages className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
          {data.label || '多语转译'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          {langCfg.code.toUpperCase()}
        </span>
      </div>

      <div className="nodrag space-y-2 p-3">
        <div className="grid grid-cols-2 gap-1.5">
          <select
            aria-label="转译节点语种"
            value={targetLang}
            onChange={(e) =>
              handleLangChange(e.target.value as SupportedLanguageCode)
            }
            className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.nameZh}
              </option>
            ))}
          </select>

          <select
            aria-label="转译节点风格"
            value={copyStyle}
            onChange={(e) => handleStyleChange(e.target.value as CopyStyleKey)}
            className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
          >
            {COPY_STYLE_PRESETS.map((st) => (
              <option key={st.key} value={st.key}>
                {st.label.split(' · ')[0]}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleRunTranslate()}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--ef-primary)] px-3 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Languages className="h-3 w-3" />
          )}
          {busy ? '转译中…' : '执行转译'}
        </button>
      </div>

      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="translate-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
        title="多语分镜输出端口 (translate-out)"
      />
    </div>
  );
}

export function ExportNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const sku = useWorkbenchStore((s) => s.skus.find((x) => x.id === data.skuId));
  const tasks = useWorkbenchStore((s) => s.tasks);
  const oauthConfigs = useWorkbenchStore((s) => s.oauthConfigs);
  const syncOAuthAssets = useWorkbenchStore((s) => s.syncOAuthAssets);
  const setEngineDrawerOpen = useWorkbenchStore((s) => s.setEngineDrawerOpen);
  const [syncing, setSyncing] = useState(false);

  if (!sku) return null;
  const provider: OAuthProviderId = data.exportProvider || 'shopify';
  const cfg = oauthConfigs.find((c) => c.provider === provider);
  const completedCount = tasks.filter(
    (t) => t.sku_id === sku.id && Boolean(t.output_url)
  ).length;

  const handleSync = async () => {
    setSyncing(true);
    try {
      await syncOAuthAssets(provider, sku.id);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '导出同步'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[256px] overflow-hidden rounded-2xl border bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] transition-all ${nodeFrameClass(
        Boolean(selected)
      )}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="export-in"
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]"
        title="资产汇入端口 (export-in)"
      />

      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <CloudUpload className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
          {data.label || '导出同步'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          {completedCount} 项
        </span>
      </div>

      <div className="nodrag space-y-2 p-3">
        <select
          aria-label="选择 OAuth 同步目标"
          value={provider}
          onChange={(e) =>
            data.onUpdateNodeData?.(id, {
              exportProvider: e.target.value as OAuthProviderId,
            })
          }
          className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
        >
          <option value="shopify">Shopify</option>
          <option value="github">GitHub</option>
          <option value="notion">Notion</option>
          <option value="custom">自定义 OAuth</option>
        </select>

        {cfg?.sync_target && (
          <div className="truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
            {cfg.sync_target}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
          >
            {syncing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <CloudUpload className="h-3 w-3" />
            )}
            {syncing ? '同步中…' : '同步'}
          </button>
          <button
            type="button"
            onClick={() => setEngineDrawerOpen(true, 'oauth')}
            className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            配置
          </button>
        </div>
      </div>
      <NodeExecutionFooter runState={data.runState} />
    </div>
  );
}
