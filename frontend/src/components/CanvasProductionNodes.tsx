import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  reconnectEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  Activity,
  ArrowLeft,
  Blocks,
  Bot,
  Check,
  Clock,
  CloudUpload,
  FileJson,
  FileText,
  Film,
  FolderKanban,
  GripVertical,
  History,
  Languages,
  Layers,
  LayoutGrid,
  Loader2,
  MessageSquarePlus,
  Paintbrush,
  Pencil,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Square,
  Table2,
  Trash2,
  Undo2,
  Upload,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  SUPPORTED_LANGUAGES,
  getLanguageConfig,
} from '../constants/localization';
import {
  BUILTIN_WORKFLOW_BLUEPRINTS,
  NODE_MODULE_CATEGORIES,
} from '../constants/nodeModules';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  CanvasJson,
  CopyStyleKey,
  NodeModuleCategory,
  NodeModuleDefinition,
  OAuthProviderId,
  SupportedLanguageCode,
  WorkflowRun,
  WorkflowValidationResult,
} from '../types/workbench';
import { CanvasAgentPanel } from './CanvasAgentPanel';
import {
  CodeNode,
  ConditionNode,
  CustomModuleNode,
  HttpNode,
  LlmNode,
  LovartNodeToolbar,
  MergeNode,
  NodeExecutionFooter,
  TriggerNode,
  type CustomNodeData,
  type NodeVariableBinding,
} from './CanvasExtraNodes';
import { CanvasInspectorPanel } from './CanvasInspectorPanel';
import { InfoTip } from './InfoTip';
import { NodeModuleEditorModal } from './NodeModuleEditorModal';
import { SafeImage } from './SafeImage';
import { StoryboardTableView } from './StoryboardTableView';
import { WorkflowArchitectModal } from './WorkflowArchitectModal';
import { WorkflowTraceList } from './WorkflowTraceList';
import { topologicalWorkflowOrder } from '../utils/workflowGraph';
import {
  formatWorkflowDuration,
  formatWorkflowTimestamp,
  workflowLastNodeId,
  workflowRunStatusLabel,
  workflowRunDurationMs,
  workflowTraceFromRun,
  type WorkflowTraceEntry,
} from '../utils/workflowRun';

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

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '货源与竞品输入'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[280px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_40px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#38BDF8] ring-1 ring-[#38BDF8]/40' : 'border-white/[0.1]'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-2.5">
        <span className="text-xs font-semibold text-[#F3F4F6]">
          {data.label || '货源与竞品输入'}
        </span>
        <span className="font-mono-tabular text-[11px] text-[#7C8496]">
          {sku.sku_code}
        </span>
      </div>

      <div className="space-y-3 p-3.5">
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#7C8496]">
              <span>货源底图</span>
              <span className="font-mono-tabular text-[9px]">
                {sku.source_images.length} 张
              </span>
            </div>
            <button
              type="button"
              aria-label="上传或替换货源底图"
              disabled={uploadingSlot !== null}
              onClick={(event) => {
                event.stopPropagation();
                sourceInputRef.current?.click();
              }}
              onDragOver={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onDrop={(event) => handleDrop(event, 'source')}
              className="nodrag group relative aspect-square w-full overflow-hidden rounded-xl border border-white/[0.07] bg-[#090A0D] text-left transition-colors hover:border-[#38BDF8]/60 disabled:opacity-70"
            >
              <SafeImage
                src={sku.source_images[0] || sku.cutout_image_url}
                alt={sku.product_name}
                fallbackLabel="点击上传货源图"
              />
              <span data-photo-scrim="true" className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/65 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                {uploadingSlot === 'source' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CloudUpload className="h-4 w-4" />
                )}
                {uploadingSlot === 'source' ? '上传中' : '点击或拖入替换'}
              </span>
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
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#7C8496]">
              <span>竞品参考</span>
              <span className="font-mono-tabular text-[9px]">
                {sku.competitor_images.length} 张
              </span>
            </div>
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
              className="nodrag group relative aspect-square w-full overflow-hidden rounded-xl border border-white/[0.07] bg-[#090A0D] text-left transition-colors hover:border-[#E5A93C]/60 disabled:opacity-70"
            >
              <SafeImage
                src={sku.competitor_images[0]}
                alt="竞品参考"
                fallbackLabel="点击上传竞品图"
              />
              <span data-photo-scrim="true" className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/65 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                {uploadingSlot === 'competitor' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CloudUpload className="h-4 w-4" />
                )}
                {uploadingSlot === 'competitor' ? '上传中' : '点击或拖入替换'}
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

        <div className="border-t border-white/[0.06] pt-2.5">
          <div className="truncate text-xs font-medium text-[#F3F4F6]">
            {sku.product_name}
          </div>
          <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[#7C8496]">
            {sku.selling_points.join(' · ')}
          </div>
        </div>
      </div>

      <Handle
        id="image-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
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

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '品牌基因'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[280px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_40px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#E5A93C] ring-1 ring-[#E5A93C]/40' : 'border-white/[0.1]'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-2.5">
        <span className="text-xs font-semibold text-[#F3F4F6]">
          {data.label || '品牌基因约束'}
        </span>
        <span className="font-mono-tabular text-[11px] text-[#E5A93C]">
          Brand DNA
        </span>
      </div>

      <div className="space-y-3 p-3.5">
        <select
          aria-label="节点品牌基因选择"
          value={brand.id}
          onChange={(e) => void bindSkuBrand(sku.id, e.target.value)}
          className="nodrag w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
        >
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>

        <div className="flex items-center justify-between rounded-lg bg-[#090A0D] px-3 py-2">
          <span className="text-[11px] text-[#7C8496]">主色 / 辅色 / 底色</span>
          <div className="flex items-center gap-1.5">
            <span
              className="h-4 w-4 rounded border border-white/15"
              style={{ backgroundColor: brand.color_palette.primary }}
            />
            <span
              className="h-4 w-4 rounded border border-white/15"
              style={{ backgroundColor: brand.color_palette.accent }}
            />
            <span
              className="h-4 w-4 rounded border border-white/15"
              style={{ backgroundColor: brand.color_palette.bg }}
            />
          </div>
        </div>

        <div className="space-y-1 text-[11px] leading-relaxed text-[#8B92A1]">
          <div className="truncate">布光：{brand.lighting_style}</div>
          <div className="truncate">镜头：{brand.camera_lens}</div>
        </div>
      </div>

      <Handle
        id="brand-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#E5A93C]"
        title="品牌基因输出端口 (brand-out)"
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
  const localizedEntry = sku.localized_copy?.[targetLang];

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
      aria-label={`${data.label || 'VLM 视觉策划'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[344px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_16px_44px_rgba(0,0,0,0.5)] transition-colors ${
        selected ? 'border-[#E5A93C] ring-1 ring-[#E5A93C]/45' : 'border-[#E5A93C]/40'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="image-in"
        type="target"
        position={Position.Left}
        style={{ top: '34%' }}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
        title="图像输入端口 (image-in)"
      />
      <Handle
        id="brand-in"
        type="target"
        position={Position.Left}
        style={{ top: '70%' }}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#E5A93C]"
        title="品牌基因输入端口 (brand-in)"
      />

      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-4 py-2.5">
        <span className="text-xs font-semibold text-[#E5A93C]">
          VLM 视觉与多语文案大脑
        </span>
        <span className="font-mono-tabular text-[11px] text-[#7C8496]">
          {langCfg.code.toUpperCase()} · {langCfg.direction.toUpperCase()}
        </span>
      </div>

      <div className="space-y-2.5 p-3.5">
        {/* Extracted copy -> Target Language & Style Localization before image/video */}
        <div className="nodrag space-y-2 rounded-xl border border-white/[0.07] bg-[#090A0D] p-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1 font-medium text-[#E5E7EB]">
              <Languages className="h-3.5 w-3.5 text-[#E5A93C]" />
              多语种与风格锁定
            </span>
            <span className="text-[10px] text-[#7C8496]">
              {localizedEntry?.layout_safe_verified ? '已校对防错字' : '待转译锁定'}
            </span>
          </div>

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
              className="rounded-lg border border-white/[0.1] bg-[#13151C] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nameZh} · {l.nativeName}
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
              className="rounded-lg border border-white/[0.1] bg-[#13151C] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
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
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#E5A93C]/40 bg-[#E5A93C]/10 px-2.5 py-1.5 text-[11px] font-medium text-[#FDE68A] transition-colors hover:bg-[#E5A93C]/20 disabled:opacity-50"
          >
            {localizing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Languages className="h-3.5 w-3.5" />
            )}
            {localizing ? '正在转译并校对全链路文案...' : 'AI 转译并锁定 10 格文案'}
          </button>

          {localizedEntry?.glossary_notes && (
            <p className="line-clamp-2 text-[10px] leading-relaxed text-[#86EFAC]">
              {localizedEntry.glossary_notes}
            </p>
          )}
        </div>

        <div className="rounded-xl bg-[#090A0D] p-2.5 text-[11px] leading-relaxed text-[#D1D5DB]">
          <div className="text-[#7C8496]">竞品拉片拆解</div>
          <p className="mt-1 line-clamp-2">
            {sku.competitor_layout_analysis ||
              '点击下方规划分镜，VLM 将拆解竞品网格与光源并生成 10 格生产清单。'}
          </p>
        </div>

        <div className="rounded-xl bg-[#090A0D] p-2.5 text-[11px] leading-relaxed text-[#D1D5DB]">
          <div className="text-[#7C8496]">货源材质与零错字留白规范</div>
          <p className="mt-1 line-clamp-2">
            {sku.product_material_features ||
              '提取货源产品材质特征，严格屏蔽生图画面文字，按语种预留安全区。'}
          </p>
        </div>

        <div className="nodrag flex items-center gap-2">
          <button
            type="button"
            disabled={isPlanning}
            onClick={() => void handleRun(false)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#191C26] px-3 py-2 text-xs font-medium text-[#E5E7EB] transition-colors hover:border-white/25 disabled:opacity-50"
          >
            {isPlanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#E5A93C]" />
            )}
            仅规划分镜
          </button>
          <button
            type="button"
            disabled={isPlanning}
            onClick={() => void handleRun(true)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            规划并出图
          </button>
        </div>
      </div>

      <Handle
        id="plan-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#22C55E]"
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

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${task.title}生成节点，按 Enter 打开属性面板`}
      onClick={() => data.onSelectTask?.(task.id)}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectTask?.(task.id))
      }
      onDoubleClick={() => {
        if (task.output_url) openStudioForTask(task.id);
      }}
      className={`w-[248px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors ${
        selected || data.isSelected
          ? 'border-[#E5A93C] ring-1 ring-[#E5A93C]/40'
          : isFailed
          ? 'border-[#EF4444]/50'
          : isVideoGate
          ? 'border-[#6366F1]/50'
          : isBusy
          ? 'border-[#E5A93C]/60'
          : 'border-white/[0.09] hover:border-white/25'
      }`}
    >
      <LovartNodeToolbar
        nodeId={id}
        selected={Boolean(selected)}
        data={{
          ...data,
          taskId: task.id,
          canRun: !isBusy,
          hasOutput: Boolean(task.output_url),
        }}
      />
      <Handle
        id="plan-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#22C55E]"
        title="分镜输入端口 (plan-in)"
      />

      {/* Node Header */}
      <div className="flex items-center justify-between border-b border-white/[0.06] px-3.5 py-2">
        <span className="truncate text-xs font-medium text-[#F3F4F6]">
          {task.title}
        </span>
        <span className="ml-2 shrink-0 font-mono-tabular text-[10px] text-[#7C8496]">
          {task.workflow_key.replace('wf_', '')}
        </span>
      </div>

      {/* TapNow Edge-to-Edge Media Preview */}
      <div className="relative h-[142px] w-full overflow-hidden bg-[#090A0D]">
        {task.output_url ? (
          <SafeImage src={task.output_url} alt={task.title} />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[#6B7280]">
            {isBusy ? (
              <Loader2 className="h-5 w-5 animate-spin text-[#E5A93C]" />
            ) : task.task_type === 'video' ? (
              <Film className="h-5 w-5 text-[#818CF8]" />
            ) : (
              <Workflow className="h-5 w-5 opacity-45" />
            )}
            <span className="text-[11px]">
              {isBusy
                ? task.status === 'QA_CHECK'
                  ? 'VLM 质检中'
                  : '渲染生成中'
                : isVideoGate
                ? '等待场景图审批后触发'
                : '待执行渲染'}
            </span>
          </div>
        )}

        {/* Bottom status bar: dark photo scrim on outputs, clean light bar when empty/loading */}
        {task.output_url ? (
          <div data-photo-scrim="true" className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3 pb-2 pt-6 text-[11px]">
            <span
              className={`font-medium ${
                isFailed
                  ? 'text-[#FCA5A5]'
                  : isVideoGate
                  ? 'text-[#C7D2FE]'
                  : task.status === 'COMPLETED'
                  ? 'text-[#86EFAC]'
                  : 'text-[#FDE68A]'
              }`}
            >
              {task.status === 'COMPLETED'
                ? '质检通过'
                : task.status === 'FAILED'
                ? '质检拦截'
                : task.status === 'TIMED_OUT'
                ? '执行超时'
                : task.status === 'CANCELLED'
                ? '已取消'
                : task.status === 'PAUSED_FOR_APPROVAL'
                ? '高算力审批'
                : task.status === 'RENDERING'
                ? '渲染中'
                : task.status === 'QA_CHECK'
                ? '质检中'
                : '排队中'}
            </span>
            {task.qa_score !== null && (
              <span className="font-mono-tabular font-semibold text-white">
                {task.qa_score.toFixed(1)} 分
              </span>
            )}
          </div>
        ) : (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between border-t border-[var(--ef-divider)] bg-[var(--ef-surface)]/85 px-3 py-1.5 text-[11px] backdrop-blur-sm">
            <span
              className={`font-medium ${
                isFailed
                  ? 'text-[#FCA5A5]'
                  : isVideoGate
                  ? 'text-[#C7D2FE]'
                  : task.status === 'COMPLETED'
                  ? 'text-[#86EFAC]'
                  : 'text-[#FDE68A]'
              }`}
            >
              {task.status === 'COMPLETED'
                ? '质检通过'
                : task.status === 'FAILED'
                ? '质检拦截'
                : task.status === 'TIMED_OUT'
                ? '执行超时'
                : task.status === 'CANCELLED'
                ? '已取消'
                : task.status === 'PAUSED_FOR_APPROVAL'
                ? '高算力审批'
                : task.status === 'RENDERING'
                ? '渲染中'
                : task.status === 'QA_CHECK'
                ? '质检中'
                : '排队中'}
            </span>
            {task.qa_score !== null && (
              <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
                {task.qa_score.toFixed(1)} 分
              </span>
            )}
          </div>
        )}
      </div>

      {/* Node Footer Controls */}
      <div className="nodrag flex items-center justify-between gap-1 px-2.5 py-2">
        <button
          type="button"
          disabled={isBusy}
          onClick={(e) => {
            e.stopPropagation();
            void enqueueTask(task.id);
          }}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#191C26] px-2 py-1 text-[11px] font-medium text-[#D1D5DB] transition-colors hover:text-white disabled:opacity-50"
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          {isVideoGate ? '触发' : task.output_url ? '重跑' : '渲染'}
        </button>

        {(isBusy || isVideoGate) && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void cancelTask(task.id);
            }}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#EF4444]/35 bg-[#EF4444]/10 px-2 py-1 text-[11px] font-medium text-[#FCA5A5]"
          >
            <X className="h-3 w-3 shrink-0" />
            取消
          </button>
        )}

        {task.output_url ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openStudioForTask(task.id);
            }}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[#E5A93C]/15 px-2 py-1 text-[11px] font-medium text-[#E5A93C] transition-colors hover:bg-[#E5A93C]/25"
          >
            <Paintbrush className="h-3 w-3 shrink-0" />
            精修排版
          </button>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onSelectTask?.(task.id);
            }}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] text-[#8B92A1] hover:text-white"
          >
            <SlidersHorizontal className="h-3 w-3 shrink-0" />
            检查参数
          </button>
        )}
      </div>
      <Handle
        id="render-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#22C55E]"
        title="产出串联端口 (render-out，可连至视频节点或导出同步节点)"
      />
    </div>
  );
}

export function PromptNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const [text, setText] = useState(
    data.promptText ||
      '重点强化产品材质高光与轮廓对比，保持干净留白区域，严禁在画面内渲染文字。'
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
      className={`w-[280px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_40px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#A78BFA] ring-1 ring-[#A78BFA]/45' : 'border-[#A78BFA]/45'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-4 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DDD6FE]">
          <FileText className="h-3.5 w-3.5 text-[#A78BFA]" />
          {data.label || '创意指令 / 剧本模块'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#7C8496]">BRIEF</span>
      </div>

      <div className="nodrag space-y-2 p-3">
        <textarea
          rows={4}
          value={text}
          onChange={(e) => {
            const val = e.target.value;
            setText(val);
            data.onUpdateNodeData?.(id, { promptText: val });
          }}
          placeholder="输入针对本条工作流的布光、场景或构图约束..."
          className="w-full resize-none rounded-xl border border-white/[0.08] bg-[#090A0D] p-2.5 text-[11px] leading-relaxed text-[#E5E7EB] placeholder-[#6B7280] focus:border-[#A78BFA] focus:outline-none"
        />
        <div className="flex items-center justify-between text-[10px] text-[#7C8496]">
          <span>可连至 VLM 策划或任意生成节点</span>
          <span className="font-mono-tabular">{text.length} 字</span>
        </div>
      </div>

      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="prompt-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#A78BFA]"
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
  const localizedEntry = sku.localized_copy?.[targetLang];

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
      className={`w-[300px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_40px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#E5A93C] ring-1 ring-[#E5A93C]/45' : 'border-[#E5A93C]/45'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="translate-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#22C55E]"
        title="分镜输入端口 (translate-in)"
      />

      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-4 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FDE68A]">
          <Languages className="h-3.5 w-3.5 text-[#E5A93C]" />
          {data.label || '多语种转译与排版锁定'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#E5A93C]">
          {langCfg.code.toUpperCase()} · {langCfg.direction.toUpperCase()}
        </span>
      </div>

      <div className="nodrag space-y-2.5 p-3">
        <div className="grid grid-cols-2 gap-1.5">
          <select
            aria-label="转译节点语种"
            value={targetLang}
            onChange={(e) =>
              handleLangChange(e.target.value as SupportedLanguageCode)
            }
            className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.nameZh} ({l.nativeName})
              </option>
            ))}
          </select>

          <select
            aria-label="转译节点风格"
            value={copyStyle}
            onChange={(e) => handleStyleChange(e.target.value as CopyStyleKey)}
            className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
          >
            {COPY_STYLE_PRESETS.map((st) => (
              <option key={st.key} value={st.key}>
                {st.label.split(' · ')[0]}
              </option>
            ))}
          </select>
        </div>

        <div className="rounded-lg bg-[#090A0D] px-2.5 py-2 text-[10px] leading-relaxed text-[#9CA3AF]">
          <div className="flex items-center justify-between text-[#D1D5DB]">
            <span>排版规则：{langCfg.layoutHabitTitle}</span>
            <span className="font-mono-tabular text-[#E5A93C]">
              ≤{langCfg.maxTitleChars}字
            </span>
          </div>
          {localizedEntry?.glossary_notes && (
            <div className="mt-1 line-clamp-2 text-[#86EFAC]">
              {localizedEntry.glossary_notes}
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleRunTranslate()}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-1.5 text-[11px] font-semibold text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Languages className="h-3.5 w-3.5" />
          )}
          {busy ? '正在转译并校对...' : '执行全链路多语转译'}
        </button>
      </div>

      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="translate-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#E5A93C]"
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
      className={`w-[276px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_40px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#38BDF8] ring-1 ring-[#38BDF8]/45' : 'border-[#38BDF8]/45'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="export-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
        title="资产汇入端口 (export-in)"
      />

      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-4 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#BAE6FD]">
          <CloudUpload className="h-3.5 w-3.5 text-[#38BDF8]" />
          {data.label || '资产归档与 OAuth 同步'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#38BDF8]">SYNC</span>
      </div>

      <div className="nodrag space-y-2.5 p-3">
        <select
          aria-label="选择 OAuth 同步目标"
          value={provider}
          onChange={(e) =>
            data.onUpdateNodeData?.(id, {
              exportProvider: e.target.value as OAuthProviderId,
            })
          }
          className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#38BDF8] focus:outline-none"
        >
          <option value="shopify">Shopify Store · 商品媒体同步</option>
          <option value="github">GitHub Repo · 仓库目录归档</option>
          <option value="notion">Notion · 数据库图文归档</option>
          <option value="custom">自定义 OAuth 2.0 同步接口</option>
        </select>

        <div className="rounded-lg bg-[#090A0D] px-2.5 py-2 text-[10px] text-[#9CA3AF]">
          <div className="flex items-center justify-between">
            <span>可同步成品资产</span>
            <span className="font-mono-tabular font-medium text-[#F3F4F6]">
              {completedCount} 项
            </span>
          </div>
          <div className="mt-1 truncate text-[#7C8496]">
            {cfg?.sync_target
              ? `目标：${cfg.sync_target}`
              : '尚未配置目标仓库/店铺，可前往 OAuth 设置'}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#38BDF8] px-2.5 py-1.5 text-[11px] font-semibold text-[#090A0D] transition-colors hover:bg-[#7DD3FC] disabled:opacity-50"
          >
            {syncing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <CloudUpload className="h-3 w-3" />
            )}
            {syncing ? '同步中...' : '立即同步'}
          </button>
          <button
            type="button"
            onClick={() => setEngineDrawerOpen(true, 'oauth')}
            className="rounded-lg border border-white/[0.1] bg-[#191C26] px-2.5 py-1.5 text-[11px] text-[#D1D5DB] hover:text-white"
          >
            配置
          </button>
        </div>
      </div>
      <NodeExecutionFooter runState={data.runState} />
    </div>
  );
}
