import { useEffect, useMemo, useRef, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';
import {
  ArrowLeftRight,
  Braces,
  Check,
  CheckCircle2,
  CloudUpload,
  Code2,
  Copy,
  FolderOpen,
  History,
  Languages,
  Loader2,
  MessageSquare,
  MessageSquareText,
  Play,
  Plus,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  SUPPORTED_LANGUAGES,
  getLanguageConfig,
} from '../constants/localization';
import {
  IMAGE_MODEL_OPTIONS,
  VIDEO_MODEL_OPTIONS,
  VLM_MODEL_OPTIONS,
} from '../constants/models';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  CopyStyleKey,
  AIPatchEvent,
  MarketplaceProfile,
  NodeModuleDefinition,
  OAuthProviderId,
  RenderTask,
  SafeAreaPosition,
  SkuProject,
  SupportedLanguageCode,
  TaskType,
} from '../types/workbench';
import type { CustomNodeData } from './CanvasExtraNodes';
import type { NodeVariableBinding } from './CanvasExtraNodes';
import { AutoLinkPromptInput } from './Canvas/AutoLinkPromptInput';
import { SafeImage } from './SafeImage';
import { taskStatusLabel } from '../utils/statusLabel';
import {
  buildNextVariableBinding,
  collectUpstreamNodes,
  supportsNodeVariableBindings,
  variablePathOptions,
  variableReferenceToken,
} from '../utils/variableReferences';
import {
  TASK_PATCH_FIELDS,
  buildAiPatchRecordInput,
  captureAiPatchBaseline,
  detectAiPatchConflicts,
  splitHistoryRevertPatch,
} from '../utils/workflowGraph';

const EDGE_COLORS = [
  '#2563EB',
  '#111315',
  '#64748B',
  '#16A34A',
  '#6366F1',
  '#DC2626',
];

const EDGE_TYPES: Array<{ id: string; label: string }> = [
  { id: 'smoothstep', label: '折线圆角' },
  { id: 'default', label: '贝塞尔曲线' },
  { id: 'straight', label: '直线' },
  { id: 'step', label: '直角折线' },
];

type NodeChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  summary?: string | null;
  task_patch?: {
    positive_prompt?: string;
    camera_movement?: string | null;
    safe_area?: SafeAreaPosition;
    aspect_ratio?: '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
    overlay_copy_title?: string;
    overlay_copy_sub?: string;
    enqueue?: boolean;
  } | null;
  node_data_patch?: Record<string, unknown> | null;
  node_data_before?: Record<string, unknown>;
  task_before?: Record<string, unknown>;
  patch_id?: string;
  patch_state?: 'pending' | 'applied' | 'reverted' | 'conflict';
};

interface CanvasInspectorPanelProps {
  sku: SkuProject;
  selectedNode: Node<CustomNodeData> | null;
  selectedEdge: Edge | null;
  allNodes: Node<CustomNodeData>[];
  allEdges: Edge[];
  inspectorTask: RenderTask | null;
  initialTab: 'params' | 'chat' | 'comfy';
  onClose: () => void;
  onUpdateNodeData: (nodeId: string, patch: Partial<CustomNodeData>) => void;
  onPersistNow: () => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onCommentNode: (nodeId: string) => void;
  onExecuteNode: (nodeId: string) => void;
  onUpdateEdge: (
    edgeId: string,
    patch: {
      label?: string;
      type?: string;
      animated?: boolean;
      strokeColor?: string;
      source?: string;
      target?: string;
    }
  ) => void;
  onReverseEdge: (edgeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  insertableModules: NodeModuleDefinition[];
  onInsertNodeOnEdge: (edgeId: string, moduleKey: string) => Promise<void>;
}

export function CanvasInspectorPanel({
  sku,
  selectedNode,
  selectedEdge,
  allNodes,
  allEdges,
  inspectorTask,
  initialTab,
  onClose,
  onUpdateNodeData,
  onPersistNow,
  onDuplicateNode,
  onDeleteNode,
  onCommentNode,
  onExecuteNode,
  onUpdateEdge,
  onReverseEdge,
  onDeleteEdge,
  insertableModules,
  onInsertNodeOnEdge,
}: CanvasInspectorPanelProps) {
  const {
    brands,
    engineConfig,
    updateTask,
    enqueueTask,
    openStudioForTask,
    openProductFolder,
    translateCopy,
    sendNodeChat,
    recordAiPatch,
    listAiPatches,
    uploadSkuFolderMedia,
    bindSkuBrand,
    updateSkuLocalization,
    updateSkuProfile,
    runVlmPlan,
    setEngineDrawerOpen,
    setNotice,
  } = useWorkbenchStore();

  const activeBrand = useMemo(
    () => brands.find((item) => item.id === sku.brand_id) ?? brands[0] ?? null,
    [brands, sku.brand_id]
  );

  const [tab, setTab] = useState<'params' | 'chat' | 'comfy'>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, selectedNode?.id]);

  // --- RenderTask draft state ---
  const [draftTaskType, setDraftTaskType] = useState<TaskType>('main');
  const [draftModelId, setDraftModelId] = useState('');
  const [draftAspectRatio, setDraftAspectRatio] = useState<
    '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
  >('1:1');
  const [draftImageSize, setDraftImageSize] = useState<'1K' | '2K' | '4K'>('1K');
  const [draftVideoDuration, setDraftVideoDuration] = useState<'5s' | '8s' | '10s'>('5s');
  const customVideo = engineConfig.workflows?.some((workflow) =>
    workflow.workflow_key === 'wf_i2v_video' && workflow.custom_json && Object.keys(workflow.custom_json).length > 0,
  );
  const [draftPrompt, setDraftPrompt] = useState('');
  const [draftCamera, setDraftCamera] = useState('');
  const [draftSafeArea, setDraftSafeArea] = useState<SafeAreaPosition>('left');
  const [draftCopyTitle, setDraftCopyTitle] = useState('');
  const [draftCopySub, setDraftCopySub] = useState('');
  const [draftCopyLang, setDraftCopyLang] = useState<SupportedLanguageCode>('zh');
  const [draftCopyStyle, setDraftCopyStyle] = useState<CopyStyleKey>('luxury_minimal');
  const [draftBackTrans, setDraftBackTrans] = useState('');
  const [draftSeed, setDraftSeed] = useState(42100);
  const [translating, setTranslating] = useState(false);

  // --- Node-scoped TapNow chat state keyed by nodeId ---
  const [chatByNode, setChatByNode] = useState<Record<string, NodeChatMessage[]>>({});
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [patchHistory, setPatchHistory] = useState<AIPatchEvent[]>([]);
  const [patchHistoryLoading, setPatchHistoryLoading] = useState(false);
  const sourceInspectorInputRef = useRef<HTMLInputElement | null>(null);
  const competitorInspectorInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingInspectorSlot, setUploadingInspectorSlot] = useState<
    'source' | 'competitor' | null
  >(null);
  const [planningFromInspector, setPlanningFromInspector] = useState(false);
  const [insertModuleKey, setInsertModuleKey] = useState('');
  const [insertingNode, setInsertingNode] = useState(false);
  const insertableModuleKeys = insertableModules
    .map((module) => module.key)
    .join('|');

  useEffect(() => {
    setInsertModuleKey('');
    setInsertingNode(false);
  }, [selectedEdge?.id]);

  useEffect(() => {
    if (
      insertModuleKey &&
      !insertableModuleKeys.split('|').includes(insertModuleKey)
    ) {
      setInsertModuleKey('');
    }
  }, [insertModuleKey, insertableModuleKeys]);

  useEffect(() => {
    if (!selectedNode?.id) {
      setPatchHistory([]);
      return;
    }
    let cancelled = false;
    setPatchHistoryLoading(true);
    void listAiPatches(sku.id, selectedNode.id)
      .then((events) => {
        if (!cancelled) setPatchHistory(events || []);
      })
      .finally(() => {
        if (!cancelled) setPatchHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [listAiPatches, selectedNode?.id, sku.id]);

  useEffect(() => {
    if (!inspectorTask) return;
    const isVid = inspectorTask.task_type === 'video';
    setDraftTaskType(inspectorTask.task_type);
    const storedAspect = inspectorTask.prompt_payload.aspect_ratio;
    const configuredModel = inspectorTask.prompt_payload.model_id || (
      isVid ? sku.video_model || engineConfig.default_video_model : sku.image_model || engineConfig.default_image_model
    );
    setDraftModelId(isVid && engineConfig.execution_engine === 'comfyui_api' && !customVideo
      ? 'minimax-h3-i2v' : configuredModel);
    setDraftAspectRatio(isVid
      ? (storedAspect === '16:9' || storedAspect === '9:16' ? storedAspect : engineConfig.default_video_aspect)
      : (storedAspect || (inspectorTask.task_type === 'scene' ? '4:3' : '1:1')));
    setDraftImageSize(
      inspectorTask.prompt_payload.image_size || engineConfig.default_image_size
    );
    setDraftVideoDuration(
      inspectorTask.prompt_payload.video_duration || engineConfig.default_video_duration
    );
    setDraftPrompt(inspectorTask.prompt_payload.positive_prompt);
    setDraftCamera(inspectorTask.prompt_payload.camera_movement || '');
    setDraftSafeArea(inspectorTask.prompt_payload.safe_area);
    setDraftCopyTitle(inspectorTask.prompt_payload.overlay_copy_title);
    setDraftCopySub(inspectorTask.prompt_payload.overlay_copy_sub);
    setDraftCopyLang(inspectorTask.prompt_payload.copy_lang || sku.target_lang || 'zh');
    setDraftCopyStyle(
      inspectorTask.prompt_payload.copy_style || sku.copy_style || 'luxury_minimal'
    );
    setDraftBackTrans(inspectorTask.prompt_payload.back_translation_zh || '');
    setDraftSeed(inspectorTask.prompt_payload.seed);
  }, [inspectorTask?.id, inspectorTask?.updated_at]);

  const uploadInspectorImage = async (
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
    setUploadingInspectorSlot(folderType);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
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
      setUploadingInspectorSlot(null);
    }
  };

  const incomingConnections = selectedNode
    ? allEdges.filter((edge) => edge.target === selectedNode.id)
    : [];
  const upstreamNodes = useMemo(
    () => collectUpstreamNodes(selectedNode?.id, allNodes, allEdges),
    [allEdges, allNodes, selectedNode?.id]
  );

  // --- Edge Inspector Mode ---
  if (selectedEdge && !selectedNode) {
    const strokeColor =
      typeof selectedEdge.style?.stroke === 'string'
        ? selectedEdge.style.stroke
        : '#2563EB';
    const edgeLabel = typeof selectedEdge.label === 'string' ? selectedEdge.label : '';
    const edgeType = selectedEdge.type || 'smoothstep';

    return (
      <aside className="absolute inset-x-2 bottom-16 top-16 z-30 flex w-auto flex-col overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] sm:left-auto sm:bottom-24 sm:right-4 sm:top-[4.5rem] sm:w-[328px]">
        <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-3">
          <div>
            <div className="text-xs font-semibold text-[var(--ef-ink)]">编辑连线</div>
            <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              {selectedEdge.id}
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭连线检查器"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          <div>
            <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">连线标签</label>
            <input
              type="text"
              value={edgeLabel}
              onChange={(e) =>
                onUpdateEdge(selectedEdge.id, { label: e.target.value })
              }
              placeholder="如：通过质检 / 首帧串联"
              className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">起点节点</label>
              <select
                value={selectedEdge.source}
                onChange={(e) =>
                  onUpdateEdge(selectedEdge.id, { source: e.target.value })
                }
                className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
              >
                {allNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.data.label || n.type}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">终点节点</label>
              <select
                value={selectedEdge.target}
                onChange={(e) =>
                  onUpdateEdge(selectedEdge.id, { target: e.target.value })
                }
                className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
              >
                {allNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.data.label || n.type}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--ef-ink)]">
              <Plus className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
              在连线中插入节点
            </div>
            {insertableModules.length > 0 ? (
              <>
                <select
                  aria-label="选择插入连线的节点"
                  value={insertModuleKey}
                  onChange={(event) => setInsertModuleKey(event.target.value)}
                  className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-2 text-[11px] text-[var(--ef-ink)]"
                >
                  <option value="">选择兼容节点…</option>
                  {insertableModules.map((module) => (
                    <option key={module.key} value={module.key}>
                      {module.name} · {module.subtitle}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!insertModuleKey || insertingNode}
                  onClick={async () => {
                    setInsertingNode(true);
                    try {
                      await onInsertNodeOnEdge(
                        selectedEdge.id,
                        insertModuleKey
                      );
                    } finally {
                      setInsertingNode(false);
                    }
                  }}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--ef-primary)] px-3 py-2 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {insertingNode ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  拆分连线并插入
                </button>
              </>
            ) : (
              <p className="text-[10px] text-[var(--ef-ink-muted)]">
                无兼容直通节点
              </p>
            )}
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[var(--ef-ink-muted)]">曲线样式</label>
            <div className="grid grid-cols-2 gap-1.5">
              {EDGE_TYPES.map((et) => (
                <button
                  key={et.id}
                  type="button"
                  onClick={() => onUpdateEdge(selectedEdge.id, { type: et.id })}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    edgeType === et.id
                      ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {et.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[var(--ef-ink-muted)]">连线颜色</label>
            <div className="flex items-center gap-2">
              {EDGE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => onUpdateEdge(selectedEdge.id, { strokeColor: c })}
                  className={`h-6 w-6 rounded-full border-2 transition-transform ${
                    strokeColor === c ? 'scale-110 border-[var(--ef-accent)]' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5">
            <span className="text-xs text-[var(--ef-ink)]">流动数据动画</span>
            <input
              type="checkbox"
              checked={Boolean(selectedEdge.animated)}
              onChange={(e) =>
                onUpdateEdge(selectedEdge.id, { animated: e.target.checked })
              }
              className="accent-[#2563EB]"
            />
          </label>
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--ef-border)] p-3.5">
          <button
            type="button"
            onClick={() => onReverseEdge(selectedEdge.id)}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            反转方向
          </button>
          <button
            type="button"
            onClick={() => onDeleteEdge(selectedEdge.id)}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-3 py-2 text-xs font-medium text-[#DC2626] hover:bg-[#DC2626]/15"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除
          </button>
        </div>
      </aside>
    );
  }

  if (!selectedNode) return null;

  const nodeTitle =
    inspectorTask?.title || selectedNode.data.label || selectedNode.type || '节点';
  const nodeMessages = chatByNode[selectedNode.id] || [];
  const variableBindings = selectedNode.data.variableBindings || [];
  const supportsVariableBindings = supportsNodeVariableBindings(
    selectedNode.type
  );
  const updateVariableBindings = (next: NodeVariableBinding[]) => {
    onUpdateNodeData(selectedNode.id, { variableBindings: next });
  };
  const addVariableBinding = () => {
    const nextBinding = buildNextVariableBinding(
      variableBindings,
      upstreamNodes
    );
    if (!nextBinding) return;
    updateVariableBindings([...variableBindings, nextBinding]);
  };

  const quickChips =
    selectedNode.type === 'renderNode'
      ? ['强化金属高光质感', '切换阿语右侧留白', '精炼卖点标题']
      : selectedNode.type === 'conditionNode'
      ? ['按 QA>=8.5 分流', '按语种为 ar 分流']
      : selectedNode.type === 'llmNode' || selectedNode.type === 'promptNode'
      ? ['改写为高端摄影指令', '增加零文字防错字约束']
      : ['优化当前节点配置', '给一个最佳实践参数'];
  const revertedPatchIds = new Set(
    patchHistory
      .filter((event) => event.action === 'REVERTED')
      .map((event) => event.patch_id)
  );

  const handleTranslateRenderTask = async () => {
    if (!inspectorTask) return;
    setTranslating(true);
    try {
      const nextCfg = getLanguageConfig(draftCopyLang);
      const res = await translateCopy(
        draftCopyTitle,
        draftCopySub,
        draftCopyLang,
        draftCopyStyle,
        `${sku.product_name} (${sku.selling_points.join(', ')})`
      );
      if (res) {
        setDraftCopyTitle(res.title);
        setDraftCopySub(res.sub);
        setDraftBackTrans(res.back_translation_zh);
        if (nextCfg.direction === 'rtl' && draftSafeArea === 'left') {
          setDraftSafeArea('right');
        }
      }
    } finally {
      setTranslating(false);
    }
  };

  const handleSaveRenderTask = async (andRerun: boolean) => {
    if (!inspectorTask) return;
    const langCfg = getLanguageConfig(draftCopyLang);
    const saved = await updateTask(inspectorTask.id, {
      task_type: draftTaskType,
      model_id: draftModelId || undefined,
      aspect_ratio: draftAspectRatio,
      image_size: draftTaskType === 'video' ? undefined : draftImageSize,
      video_duration: draftTaskType === 'video' ? draftVideoDuration : undefined,
      positive_prompt: draftPrompt,
      camera_movement: draftTaskType === 'video' ? draftCamera : null,
      safe_area: draftSafeArea,
      overlay_copy_title: draftCopyTitle,
      overlay_copy_sub: draftCopySub,
      copy_lang: draftCopyLang,
      copy_style: draftCopyStyle,
      text_direction: langCfg.direction,
      back_translation_zh: draftBackTrans || undefined,
      seed: Number(draftSeed) || 42100,
    });
    if (saved && andRerun) {
      await enqueueTask(inspectorTask.id);
    }
  };

  const handleSendChat = async (textOverride?: string) => {
    const text = (textOverride ?? chatInput).trim();
    if (!text || chatBusy) return;
    const userMsg: NodeChatMessage = {
      id: `m_${Date.now().toString(36)}`,
      role: 'user',
      content: text,
    };
    const nextHistory = [...nodeMessages, userMsg];
    setChatByNode((prev) => ({ ...prev, [selectedNode.id]: nextHistory }));
    setChatInput('');
    setChatBusy(true);
    try {
      const res = await sendNodeChat({
        skuId: sku.id,
        nodeId: selectedNode.id,
        nodeType: selectedNode.type || 'customNode',
        label: nodeTitle,
        nodeData: {
          label: selectedNode.data.label,
          promptText: selectedNode.data.promptText,
          triggerMode: selectedNode.data.triggerMode,
          cronExpr: selectedNode.data.cronExpr,
          modelId: selectedNode.data.modelId,
          systemPrompt: selectedNode.data.systemPrompt,
          userTemplate: selectedNode.data.userTemplate,
          field: selectedNode.data.field,
          operator: selectedNode.data.operator,
          value: selectedNode.data.value,
          codeBody: selectedNode.data.codeBody,
          mergeMode: selectedNode.data.mergeMode,
          method: selectedNode.data.method,
          endpointUrl: selectedNode.data.endpointUrl,
          targetLang: selectedNode.data.targetLang,
          copyStyle: selectedNode.data.copyStyle,
          exportProvider: selectedNode.data.exportProvider,
        },
        taskId: inspectorTask?.id || null,
        message: text,
        history: nextHistory.map((m) => ({ role: m.role, content: m.content })),
      });
      if (res) {
        const nodePatch = res.node_data_patch || null;
        const taskPatch = res.task_patch || null;
        const { nodeBefore, taskBefore } = captureAiPatchBaseline(
          selectedNode.data,
          inspectorTask?.prompt_payload,
          nodePatch,
          taskPatch
        );
        const botMsg: NodeChatMessage = {
          id: `b_${Date.now().toString(36)}`,
          role: 'assistant',
          content: res.reply,
          summary: res.summary,
          task_patch: taskPatch,
          node_data_patch: nodePatch,
          node_data_before: nodeBefore,
          task_before: taskBefore,
          patch_id:
            typeof crypto !== 'undefined' && 'randomUUID' in crypto
              ? `ai-${crypto.randomUUID()}`
              : `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          patch_state: 'pending',
        };
        setChatByNode((prev) => ({
          ...prev,
          [selectedNode.id]: [...nextHistory, botMsg],
        }));
      }
    } finally {
      setChatBusy(false);
    }
  };

  const recordChatPatchEvent = async (
    msg: NodeChatMessage,
    action: 'APPLIED' | 'REVERTED'
  ) => {
    const payload = buildAiPatchRecordInput({
      nodeId: selectedNode.id,
      patchId: msg.patch_id,
      action,
      taskPatch: msg.task_patch,
      nodeDataPatch: msg.node_data_patch,
      taskBefore: msg.task_before,
      nodeDataBefore: msg.node_data_before,
    });
    if (!payload) return null;
    const event = await recordAiPatch(sku.id, payload);
    if (event) {
      setPatchHistory((current) => [
        event,
        ...current.filter(
          (item) =>
            !(
              item.patch_id === event.patch_id &&
              item.action === event.action
            )
        ),
      ]);
    }
    return event;
  };

  const handleApplyChatPatch = async (
    msg: NodeChatMessage,
    rerun = false,
    force = false
  ) => {
    if (!force && msg.patch_state !== 'applied') {
      const conflicts = detectAiPatchConflicts({
        taskBefore: msg.task_before,
        nodeBefore: msg.node_data_before,
        currentTaskPayload: inspectorTask?.prompt_payload,
        currentNodeData: selectedNode.data,
      });
      if (conflicts.length > 0) {
        setChatByNode((prev) => ({
          ...prev,
          [selectedNode.id]: (prev[selectedNode.id] || []).map((item) =>
            item.id === msg.id
              ? { ...item, patch_state: 'conflict' }
              : item
          ),
        }));
        setNotice({
          type: 'error',
          text: `补丁生成后字段已变化：${conflicts.join('、')}。请重新请求 AI 建议或明确覆盖。`,
        });
        return;
      }
    }
    if (msg.task_patch && inspectorTask) {
      const taskUpdate: Record<string, unknown> = {};
      for (const key of TASK_PATCH_FIELDS) {
        const value = msg.task_patch[key];
        if (value !== undefined) taskUpdate[key] = value;
      }
      if (Object.keys(taskUpdate).length > 0) {
        await updateTask(
          inspectorTask.id,
          taskUpdate as Parameters<typeof updateTask>[1]
        );
      }
      if (rerun || msg.task_patch.enqueue) {
        await enqueueTask(inspectorTask.id);
      }
    }
    if (msg.node_data_patch) {
      onUpdateNodeData(selectedNode.id, msg.node_data_patch as Partial<CustomNodeData>);
      setTimeout(() => onPersistNow(), 60);
    }
    setChatByNode((prev) => ({
      ...prev,
      [selectedNode.id]: (prev[selectedNode.id] || []).map((m) =>
        m.id === msg.id ? { ...m, patch_state: 'applied' } : m
      ),
    }));
    const event = await recordChatPatchEvent(msg, 'APPLIED');
    setNotice({
      type: event ? 'info' : 'error',
      text: event
        ? '已将对话修改应用至当前节点，并写入补丁历史'
        : '修改已应用，但补丁历史保存失败',
    });
  };

  const handleRevertChatPatch = async (msg: NodeChatMessage) => {
    if (msg.patch_state !== 'applied') return;
    if (msg.task_before && inspectorTask && Object.keys(msg.task_before).length > 0) {
      await updateTask(
        inspectorTask.id,
        msg.task_before as Parameters<typeof updateTask>[1]
      );
    }
    if (
      msg.node_data_before &&
      Object.keys(msg.node_data_before).length > 0
    ) {
      onUpdateNodeData(
        selectedNode.id,
        msg.node_data_before as Partial<CustomNodeData>
      );
      setTimeout(() => onPersistNow(), 60);
    }
    setChatByNode((prev) => ({
      ...prev,
      [selectedNode.id]: (prev[selectedNode.id] || []).map((item) =>
        item.id === msg.id ? { ...item, patch_state: 'reverted' } : item
      ),
    }));
    const event = await recordChatPatchEvent(msg, 'REVERTED');
    setNotice({
      type: event ? 'info' : 'error',
      text: event
        ? '已撤销本次 AI 节点修改，并写入补丁历史'
        : '修改已撤销，但补丁历史保存失败',
    });
  };

  const handleRevertHistoryEvent = async (event: AIPatchEvent) => {
    const { taskUpdate, nodeUpdate } = splitHistoryRevertPatch(event.before);
    if (inspectorTask && Object.keys(taskUpdate).length > 0) {
      await updateTask(
        inspectorTask.id,
        taskUpdate as Parameters<typeof updateTask>[1]
      );
    }
    if (Object.keys(nodeUpdate).length > 0) {
      onUpdateNodeData(
        selectedNode.id,
        nodeUpdate as Partial<CustomNodeData>
      );
      setTimeout(() => onPersistNow(), 60);
    }
    const reverted = await recordAiPatch(sku.id, {
      node_id: selectedNode.id,
      patch_id: event.patch_id,
      action: 'REVERTED',
      source_type: event.source_type,
      before: event.after,
      after: event.before,
    });
    if (reverted) {
      setPatchHistory((current) => [
        reverted,
        ...current.filter(
          (item) =>
            !(
              item.patch_id === reverted.patch_id &&
              item.action === reverted.action
            )
        ),
      ]);
      setChatByNode((prev) => ({
        ...prev,
        [selectedNode.id]: (prev[selectedNode.id] || []).map((item) =>
          item.patch_id === event.patch_id
            ? { ...item, patch_state: 'reverted' }
            : item
        ),
      }));
      setNotice({
        type: 'info',
        text: '已从持久化补丁历史恢复修改前字段',
      });
    }
  };

  return (
    <aside className="absolute inset-x-2 bottom-16 top-16 z-30 flex w-auto flex-col overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] sm:left-auto sm:bottom-24 sm:right-4 sm:top-[4.5rem] sm:w-[356px]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-[var(--ef-ink)]">{nodeTitle}</div>
          <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
            {selectedNode.type}
            {inspectorTask ? ` · #${inspectorTask.slot_index}` : ''}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => onCommentNode(selectedNode.id)}
            title="节点协作批注"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <MessageSquareText className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDuplicateNode(selectedNode.id)}
            title="复制节点"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteNode(selectedNode.id)}
            title="删除节点"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[#DC2626]/10 hover:text-[#DC2626]"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="关闭节点检查器"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Preview for RenderTask nodes */}
      {inspectorTask && (
        <div className="relative h-40 w-full shrink-0 overflow-hidden border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
          <SafeImage
            src={inspectorTask.output_url}
            alt={inspectorTask.title}
            fallbackLabel="尚未出图"
            videoControls
          />
          <div data-photo-scrim="true" className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 via-black/35 to-transparent px-3.5 pb-2 pt-5 text-xs">
            <span className="text-white/90">{taskStatusLabel(inspectorTask.status)}</span>
            {inspectorTask.qa_score !== null && (
              <span className="font-mono-tabular font-semibold text-white">
                QA {inspectorTask.qa_score.toFixed(1)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Tabs: Params | Node Chat | ComfyUI JSON */}
      <div className="flex border-b border-[var(--ef-border)] px-4">
        <button
          type="button"
          onClick={() => setTab('params')}
          className={`relative mr-5 inline-flex items-center gap-1 py-2.5 text-xs font-medium transition-colors ${
            tab === 'params' ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          参数设置
          {tab === 'params' && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--ef-ink)]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab('chat')}
          className={`relative mr-5 inline-flex items-center gap-1 py-2.5 text-xs font-medium transition-colors ${
            tab === 'chat' ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          节点对话
          {tab === 'chat' && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--ef-ink)]" />
          )}
        </button>
        {inspectorTask && (
          <button
            type="button"
            onClick={() => setTab('comfy')}
            className={`relative inline-flex items-center gap-1 py-2.5 text-xs font-medium transition-colors ${
              tab === 'comfy' ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            JSON
            {tab === 'comfy' && (
              <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--ef-ink)]" />
            )}
          </button>
        )}
      </div>

      {/* Tab Body */}
      {tab === 'chat' ? (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5 text-xs">
            {(patchHistoryLoading || patchHistory.length > 0) && (
              <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--ef-ink)]">
                    <History className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
                    AI 补丁历史
                  </span>
                  <span className="font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                    {patchHistoryLoading ? '加载中' : patchHistory.length}
                  </span>
                </div>
                {patchHistory.length > 0 && (
                  <div className="mt-1.5 space-y-1">
                    {patchHistory.slice(0, 6).map((event) => (
                      <div
                        key={event.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1"
                      >
                        <span
                          className={`text-[9px] font-medium ${
                            event.action === 'APPLIED'
                              ? 'text-[#16A34A]'
                              : 'text-[#DC2626]'
                          }`}
                        >
                          {event.action === 'APPLIED' ? '已应用' : '已撤销'}
                        </span>
                        <span
                          className="truncate font-mono-tabular text-[8px] text-[var(--ef-ink-muted)]"
                          title={event.patch_id}
                        >
                          {event.patch_id}
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[8px] text-[var(--ef-ink-muted)]">
                          {new Date(event.created_at).toLocaleTimeString(
                            'zh-CN',
                            { hour: '2-digit', minute: '2-digit' }
                          )}
                        </span>
                        {event.action === 'APPLIED' &&
                          !revertedPatchIds.has(event.patch_id) && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleRevertHistoryEvent(event)
                              }
                              className="shrink-0 rounded border border-[#DC2626]/30 px-1.5 py-0.5 text-[8px] text-[#DC2626] hover:bg-[#DC2626]/10"
                            >
                              撤销
                            </button>
                          )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {nodeMessages.length === 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {quickChips.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void handleSendChat(chip)}
                    className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            )}

            {nodeMessages.map((m) => {
              const patchEntries = [
                ...Object.entries(m.task_patch || {})
                  .filter(([key]) => key !== 'enqueue')
                  .map(([key, after]) => ({
                    key,
                    label: `task.${key}`,
                    before: m.task_before?.[key],
                    after,
                  })),
                ...Object.entries(m.node_data_patch || {}).map(
                  ([key, after]) => ({
                    key,
                    label: `node.${key}`,
                    before: m.node_data_before?.[key],
                    after,
                  })
                ),
              ];
              return (
                <div
                  key={m.id}
                  className={`rounded-xl p-3 text-xs leading-relaxed ${
                    m.role === 'user'
                      ? 'ml-6 bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'mr-3 border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                  }`}
                >
                  <div>{m.content}</div>
                  {m.role === 'assistant' && patchEntries.length > 0 && (
                    <div className="mt-2.5 space-y-2 border-t border-[var(--ef-border)] pt-2">
                      {m.summary && (
                        <div className="text-[11px] text-[var(--ef-ink-secondary)]">{m.summary}</div>
                      )}
                      <div className="space-y-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="inline-flex items-center gap-1 font-medium text-[var(--ef-ink)]">
                            <Braces className="h-3 w-3 text-[var(--ef-accent)]" />
                            变更预览
                          </span>
                          <span className="font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                            {patchEntries.length} 字段
                          </span>
                        </div>
                        {patchEntries.map((entry) => (
                          <div
                            key={entry.label}
                            className="rounded-md bg-[var(--ef-surface-subtle)] px-2 py-1.5"
                          >
                            <div className="font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                              {entry.label}
                            </div>
                            <div className="mt-1 grid grid-cols-[1fr_auto_1fr] items-start gap-1 text-[10px] leading-relaxed">
                              <span className="break-words text-[#DC2626] line-through">
                                {String(entry.before ?? '∅')}
                              </span>
                              <span className="text-[var(--ef-ink-muted)]">→</span>
                              <span className="break-words text-[#16A34A]">
                                {String(entry.after ?? '∅')}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                      {m.patch_state === 'conflict' && (
                        <div className="rounded-md border border-[#DC2626]/30 bg-[#DC2626]/10 px-2 py-1.5 text-[10px] text-[#DC2626]">
                          字段已变化，请重新生成或点击“确认覆盖”。
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={m.patch_state === 'applied'}
                          onClick={() =>
                            void handleApplyChatPatch(
                              m,
                              false,
                              m.patch_state === 'conflict'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                        >
                          {m.patch_state === 'applied' ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          {m.patch_state === 'applied'
                            ? '已应用'
                            : m.patch_state === 'conflict'
                            ? '确认覆盖'
                            : m.patch_state === 'reverted'
                            ? '重新应用'
                            : '应用变更'}
                        </button>
                        {m.task_patch &&
                          m.patch_state !== 'applied' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleApplyChatPatch(
                                  m,
                                  true,
                                  m.patch_state === 'conflict'
                                )
                              }
                              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                            >
                              应用并重跑
                            </button>
                          )}
                        {m.patch_state === 'applied' && (
                          <button
                            type="button"
                            onClick={() => void handleRevertChatPatch(m)}
                            className="rounded-lg border border-[#DC2626]/30 bg-[#DC2626]/10 px-2.5 py-1 text-[11px] text-[#DC2626] hover:bg-[#DC2626]/15"
                          >
                            撤销修改
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {chatBusy && (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] text-[var(--ef-ink-secondary)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-accent)]" />
                分析中...
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 border-t border-[var(--ef-border)] p-3">
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendChat();
                }
              }}
              placeholder="输入调整指令..."
              className="flex-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder-[var(--ef-ink-muted)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
            />
            <button
              type="button"
              disabled={!chatInput.trim() || chatBusy}
              onClick={() => void handleSendChat()}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : tab === 'comfy' && inspectorTask ? (
        <div className="flex-1 space-y-2 overflow-y-auto p-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(
                  JSON.stringify(
                    inspectorTask.prompt_payload.comfy_workflow_json ||
                      inspectorTask.prompt_payload,
                    null,
                    2
                  )
                );
                setNotice({ type: 'info', text: '已复制 JSON' });
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
            >
              <Copy className="h-3 w-3" />
              复制 JSON
            </button>
          </div>
          <pre className="overflow-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 font-mono-tabular text-[11px] leading-relaxed text-[var(--ef-ink)]">
            {JSON.stringify(
              inspectorTask.prompt_payload.comfy_workflow_json || {
                workflow_key: inspectorTask.workflow_key,
                prompt: inspectorTask.prompt_payload.positive_prompt,
                seed: inspectorTask.prompt_payload.seed,
                safe_area: inspectorTask.prompt_payload.safe_area,
              },
              null,
              2
            )}
          </pre>
        </div>
      ) : (
        /* Params Tab */
        <>
          <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
            {inspectorTask ? (
              <>
                {inspectorTask.qa_feedback && (
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                    {inspectorTask.qa_feedback}
                  </div>
                )}

                {selectedNode.type === 'renderNode' && (
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--ef-ink)]">
                        Planner 字段映射
                      </span>
                      <span className="font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                        plan → render
                      </span>
                    </div>
                    <div className="mt-2 space-y-1.5">
                      {(
                        [
                          ['prompt', '提示词 positive_prompt'],
                          ['safeArea', '留白区 safe_area'],
                          ['copy', '主副标题 overlay_copy'],
                        ] as const
                      ).map(([key, label]) => {
                        const mapping = selectedNode.data.planMapping || {
                          prompt: true,
                          safeArea: true,
                          copy: true,
                        };
                        return (
                          <label
                            key={key}
                            className="flex cursor-pointer items-center justify-between rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[10px] text-[var(--ef-ink)]"
                          >
                            <span>{label}</span>
                            <input
                              type="checkbox"
                              checked={mapping[key] !== false}
                              onChange={(event) =>
                                onUpdateNodeData(selectedNode.id, {
                                  planMapping: {
                                    ...(selectedNode.data.planMapping || {}),
                                    [key]: event.target.checked,
                                  },
                                })
                              }
                              className="accent-[#2563EB]"
                            />
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[var(--ef-ink)]">类型与模型</span>
                    <button
                      type="button"
                      onClick={() => setEngineDrawerOpen(true, 'engine')}
                      className="text-[10px] font-medium text-[var(--ef-accent)] hover:underline"
                    >
                      {engineConfig.execution_engine === 'comfyui_api'
                        ? 'ComfyUI'
                        : '云端引擎'}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={draftTaskType}
                      onChange={(e) => {
                        const nextType = e.target.value as TaskType;
                        setDraftTaskType(nextType);
                        setDraftModelId(nextType === 'video' && engineConfig.execution_engine === 'comfyui_api' && !customVideo
                          ? 'minimax-h3-i2v'
                          : nextType === 'video'
                            ? sku.video_model || engineConfig.default_video_model
                            : sku.image_model || engineConfig.default_image_model);
                        setDraftAspectRatio(
                          nextType === 'video'
                            ? engineConfig.default_video_aspect
                            : nextType === 'scene'
                            ? '4:3'
                            : '1:1'
                        );
                      }}
                      className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
                    >
                      <option value="main">主图重打光</option>
                      <option value="scene">场景图</option>
                      <option value="detail">微距细节</option>
                      <option value="video">动态视频</option>
                    </select>
                    <select
                      value={draftAspectRatio}
                      aria-label="画面比例"
                      onChange={(e) =>
                        setDraftAspectRatio(
                          e.target.value as '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
                        )
                      }
                      className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink)]"
                    >
                      {draftTaskType === 'video' ? (
                        <>
                          <option value="16:9">16:9 横屏</option>
                          <option value="9:16">9:16 竖屏</option>
                        </>
                      ) : (
                        <>
                          <option value="1:1">1:1</option>
                          <option value="4:3">4:3</option>
                          <option value="3:4">3:4</option>
                          <option value="16:9">16:9</option>
                          <option value="9:16">9:16</option>
                        </>
                      )}
                    </select>
                  </div>
                  <select
                    value={draftModelId}
                    onChange={(e) => setDraftModelId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
                  >
                    {(draftTaskType === 'video'
                      ? VIDEO_MODEL_OPTIONS
                      : IMAGE_MODEL_OPTIONS
                    )
                      .filter((m) => m.engine === engineConfig.execution_engine)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                  </select>
                  {draftTaskType === 'video' ? (
                    <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5">
                      <div className="text-[11px] text-[var(--ef-ink-muted)]">
                        {engineConfig.execution_engine === 'comfyui_api'
                          ? (customVideo ? '自定义工作流'
                            : draftAspectRatio === '9:16' ? '576 × 1024' : '1024 × 576')
                          : '时长'}
                      </div>
                      <div className="flex gap-1" role="group" aria-label="视频时长">
                        {(['5s', '8s', '10s'] as const).map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => setDraftVideoDuration(d)}
                            aria-pressed={draftVideoDuration === d}
                            className={`rounded-md border px-2 py-0.5 font-mono-tabular text-[10px] font-medium transition-colors ${
                              draftVideoDuration === d
                                ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)]'
                            }`}
                          >
                            {d}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[11px] text-[var(--ef-ink-muted)]">画质</span>
                      <div className="flex gap-1">
                        {(['1K', '2K', '4K'] as const).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => setDraftImageSize(sz)}
                            className={`rounded-md border px-2 py-0.5 font-mono-tabular text-[10px] font-medium transition-colors ${
                              draftImageSize === sz
                                ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)]'
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                    提示词 (支持 @ 引用)
                  </label>
                  <AutoLinkPromptInput
                    rows={3}
                    value={draftPrompt}
                    onChange={setDraftPrompt}
                    skuCode={sku.sku_code}
                    brandName={activeBrand?.name}
                    ariaLabel="英文视觉提示词"
                  />
                </div>

                {draftTaskType === 'video' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">运镜</label>
                    <input
                      type="text"
                      aria-label="运镜"
                      value={draftCamera}
                      onChange={(e) => setDraftCamera(e.target.value)}
                      className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">留白区</label>
                    <select
                      value={draftSafeArea}
                      onChange={(e) =>
                        setDraftSafeArea(e.target.value as SafeAreaPosition)
                      }
                      className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-xs text-[var(--ef-ink)]"
                    >
                      <option value="left">左侧</option>
                      <option value="right">右侧</option>
                      <option value="top">顶部</option>
                      <option value="bottom">底部</option>
                      <option value="none">无</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">Seed</label>
                    <input
                      type="number"
                      value={draftSeed}
                      onChange={(e) => setDraftSeed(Number(e.target.value))}
                      className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 font-mono-tabular text-xs text-[var(--ef-ink)]"
                    />
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={draftCopyLang}
                      onChange={(e) => {
                        const code = e.target.value as SupportedLanguageCode;
                        setDraftCopyLang(code);
                        if (
                          getLanguageConfig(code).direction === 'rtl' &&
                          draftSafeArea === 'left'
                        ) {
                          setDraftSafeArea('right');
                        }
                      }}
                      className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
                    >
                      {SUPPORTED_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.nameZh}
                        </option>
                      ))}
                    </select>
                    <select
                      value={draftCopyStyle}
                      onChange={(e) => setDraftCopyStyle(e.target.value as CopyStyleKey)}
                      className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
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
                    disabled={translating}
                    onClick={() => void handleTranslateRenderTask()}
                    className="flex w-full items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                  >
                    {translating ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Languages className="h-3 w-3" />
                    )}
                    AI 转译文案
                  </button>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">主标题</label>
                  <input
                    type="text"
                    dir={getLanguageConfig(draftCopyLang).direction}
                    value={draftCopyTitle}
                    onChange={(e) => setDraftCopyTitle(e.target.value)}
                    className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">副标题</label>
                  <input
                    type="text"
                    dir={getLanguageConfig(draftCopyLang).direction}
                    value={draftCopySub}
                    onChange={(e) => setDraftCopySub(e.target.value)}
                    className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                  />
                </div>
                {draftBackTrans && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 text-[11px] text-[var(--ef-ink-secondary)]">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#16A34A]" />
                    <span>{draftBackTrans}</span>
                  </div>
                )}
              </>
            ) : (
              /* Non-RenderNode Dify/LangFlow/n8n/Custom Parameters */
              <>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">节点名称</label>
                  <input
                    type="text"
                    value={selectedNode.data.label || ''}
                    onChange={(e) =>
                      onUpdateNodeData(selectedNode.id, { label: e.target.value })
                    }
                    className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                  />
                </div>

                <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[var(--ef-ink)]">输入变量契约</span>
                    <span className="font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                      {incomingConnections.length} 上游
                    </span>
                  </div>
                  {incomingConnections.length > 0 ? (
                    <div className="mt-2 space-y-1.5">
                      {incomingConnections.map((edge) => {
                        const source = allNodes.find(
                          (node) => node.id === edge.source
                        );
                        return (
                          <div
                            key={edge.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 font-mono-tabular text-[10px]"
                          >
                            <span className="truncate text-[var(--ef-ink)]">
                              {source?.data.label ||
                                source?.type ||
                                edge.source}
                            </span>
                            <span className="shrink-0 text-[#16A34A]">
                              {edge.sourceHandle || 'out'} →{' '}
                              {edge.targetHandle || 'in'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : selectedNode.type === 'sourceNode' ? (
                    <p className="mt-1.5 text-[10px] text-[var(--ef-ink-muted)]">
                      画布起点
                    </p>
                  ) : (
                    <p className="mt-1.5 text-[10px] text-[var(--ef-ink-muted)]">
                      未连接上游节点
                    </p>
                  )}
                </div>

                {selectedNode.type === 'sourceNode' && (
                  <>
                    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--ef-ink)]">货源与竞品素材</span>
                        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {sku.source_images.length} 原图 · {sku.competitor_images.length} 竞品
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={uploadingInspectorSlot !== null}
                          onClick={() => sourceInspectorInputRef.current?.click()}
                          className="group relative aspect-square overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] text-left hover:border-[var(--ef-accent)] disabled:opacity-60"
                        >
                          <SafeImage
                            src={sku.source_images[0] || sku.cutout_image_url}
                            alt="货源底图"
                            fallbackLabel="上传货源图"
                          />
                          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/65 text-[10px] text-white opacity-0 group-hover:opacity-100">
                            {uploadingInspectorSlot === 'source' ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <CloudUpload className="h-4 w-4" />
                            )}
                            替换货源图
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={uploadingInspectorSlot !== null}
                          onClick={() => competitorInspectorInputRef.current?.click()}
                          className="group relative aspect-square overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] text-left hover:border-[var(--ef-accent)] disabled:opacity-60"
                        >
                          <SafeImage
                            src={sku.competitor_images[0]}
                            alt="竞品参考图"
                            fallbackLabel="上传竞品图"
                          />
                          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/65 text-[10px] text-white opacity-0 group-hover:opacity-100">
                            {uploadingInspectorSlot === 'competitor' ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <CloudUpload className="h-4 w-4" />
                            )}
                            替换竞品图
                          </span>
                        </button>
                      </div>
                      <input
                        ref={sourceInspectorInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={(event) => {
                          void uploadInspectorImage(event.target.files?.[0], 'source');
                          event.target.value = '';
                        }}
                      />
                      <input
                        ref={competitorInspectorInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={(event) => {
                          void uploadInspectorImage(
                            event.target.files?.[0],
                            'competitor'
                          );
                          event.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => openProductFolder(sku.id)}
                        className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        打开完整产品素材目录
                      </button>
                    </div>

                    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 text-[11px]">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--ef-ink)]">{sku.product_name}</span>
                        <span className="font-mono-tabular text-[var(--ef-ink-muted)]">{sku.sku_code}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[var(--ef-ink-secondary)]">
                        {sku.selling_points.join(' · ') || '暂无卖点'}
                      </p>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        目标市场语种
                      </label>
                      <select
                        value={sku.target_lang}
                        onChange={(event) =>
                          void updateSkuLocalization(
                            sku.id,
                            event.target.value as SupportedLanguageCode,
                            sku.copy_style || 'luxury_minimal'
                          )
                        }
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                      >
                        {SUPPORTED_LANGUAGES.map((language) => (
                          <option key={language.code} value={language.code}>
                            {language.nameZh} · {language.nativeName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        商品图规范
                      </label>
                      <select
                        value={sku.marketplace_profile || 'general'}
                        onChange={(event) => {
                          const profile = event.target.value as MarketplaceProfile;
                          void (async () => {
                            await updateSkuProfile(sku.id, {
                              marketplace_profile: profile,
                            });
                            if (profile === 'ozon_product_image') {
                              await updateSkuLocalization(
                                sku.id,
                                'ru',
                                'direct_conversion'
                              );
                            }
                          })();
                        }}
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                      >
                        <option value="general">通用商品图</option>
                        <option value="ozon_product_image">
                          Ozon 商品图 · 俄语合规规范
                        </option>
                      </select>
                      {sku.marketplace_profile === 'ozon_product_image' && (
                        <p className="mt-1 text-[10px] text-[var(--ef-accent)]">
                          3:4 主体构图 · 底部安全区后贴俄语
                        </p>
                      )}
                    </div>
                  </>
                )}

                {selectedNode.type === 'brandNode' && (
                  <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--ef-ink)]">品牌基因</span>
                      <button
                        type="button"
                        onClick={() => setEngineDrawerOpen(true, 'engine')}
                        className="text-[10px] font-medium text-[var(--ef-accent)] hover:underline"
                      >
                        管理品牌库
                      </button>
                    </div>
                    <select
                      value={sku.brand_id}
                      onChange={(event) => void bindSkuBrand(sku.id, event.target.value)}
                      className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                    >
                      {brands.map((brand) => (
                        <option key={brand.id} value={brand.id}>
                          {brand.name}
                        </option>
                      ))}
                    </select>
                    {(() => {
                      const brand = brands.find((item) => item.id === sku.brand_id);
                      if (!brand) return null;
                      return (
                        <>
                          <div className="flex gap-2">
                            {[
                              brand.color_palette.primary,
                              brand.color_palette.accent,
                              brand.color_palette.bg,
                            ].map((color) => (
                              <span
                                key={color}
                                className="h-7 flex-1 rounded-md border border-black/10"
                                style={{ backgroundColor: color }}
                              />
                            ))}
                          </div>
                          <p className="text-[10px] text-[var(--ef-ink-secondary)]">
                            {brand.lighting_style} · {brand.camera_lens}
                          </p>
                          <p className="line-clamp-2 text-[10px] text-[var(--ef-ink-muted)]">
                            {brand.negative_prompts}
                          </p>
                        </>
                      );
                    })()}
                  </div>
                )}

                {selectedNode.type === 'plannerNode' && (
                  <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--ef-ink)]">VLM 策划控制</span>
                      <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        {getLanguageConfig(sku.target_lang).code.toUpperCase()}
                      </span>
                    </div>
                    {sku.competitor_layout_analysis && (
                      <p className="line-clamp-3 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                        {sku.competitor_layout_analysis}
                      </p>
                    )}
                    {sku.marketplace_profile === 'ozon_product_image' && (
                      <>
                        <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[10px] text-[var(--ef-ink-secondary)]">
                          Ozon 规范 · 3:4 无字底图 · 65%–80% 主体占比
                        </div>
                        {(sku.claim_evidence?.length || 0) > 0 && (
                          <div className="space-y-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2">
                            {sku.claim_evidence?.map((claim, index) => (
                              <div
                                key={`${claim.claim}_${index}`}
                                className="flex items-start justify-between gap-2 rounded-md border border-[var(--ef-border)] px-2 py-1.5"
                              >
                                <div className="min-w-0">
                                  <p className="truncate text-[10px] text-[var(--ef-ink)]">
                                    {claim.claim}
                                  </p>
                                  <p className="mt-0.5 text-[9px] text-[var(--ef-ink-muted)]">
                                    {claim.status === 'model_checked'
                                      ? `依据：${claim.evidence || '已核对'}`
                                      : '待人工核对'}
                                  </p>
                                </div>
                                {claim.status !== 'model_checked' && (
                                  <button
                                    type="button"
                                    title="确认卖点依据"
                                    onClick={() => {
                                      const claims = (sku.claim_evidence || []).map(
                                        (item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                evidence: '用户已对照货源图人工确认',
                                                status: 'model_checked' as const,
                                              }
                                            : item
                                      );
                                      void updateSkuProfile(sku.id, {
                                        claim_evidence: claims,
                                      });
                                    }}
                                    className="shrink-0 text-[#16A34A] hover:opacity-80"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={planningFromInspector}
                        onClick={async () => {
                          setPlanningFromInspector(true);
                          try {
                            await runVlmPlan(sku.id, false);
                          } finally {
                            setPlanningFromInspector(false);
                          }
                        }}
                        className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                      >
                        仅规划 10 格
                      </button>
                      <button
                        type="button"
                        disabled={planningFromInspector}
                        onClick={async () => {
                          setPlanningFromInspector(true);
                          try {
                            await runVlmPlan(
                              sku.id,
                              true,
                              sku.production_mode || 'image_and_video'
                            );
                          } finally {
                            setPlanningFromInspector(false);
                          }
                        }}
                        className="inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-2 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                      >
                        {planningFromInspector ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Play className="h-3 w-3" />
                        )}
                        规划并出图
                      </button>
                    </div>
                  </div>
                )}

                {selectedNode.type === 'triggerNode' && (
                  <>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">触发方式</label>
                      <select
                        value={selectedNode.data.triggerMode || 'manual'}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, {
                            triggerMode: e.target.value as 'manual' | 'webhook' | 'schedule',
                          })
                        }
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                      >
                        <option value="manual">手动触发</option>
                        <option value="webhook">Webhook 触发</option>
                        <option value="schedule">定时任务 (Cron)</option>
                      </select>
                    </div>
                    {selectedNode.data.triggerMode === 'schedule' && (
                      <div>
                        <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">Cron 表达式</label>
                        <input
                          type="text"
                          value={selectedNode.data.cronExpr || '0 9 * * *'}
                          onChange={(e) =>
                            onUpdateNodeData(selectedNode.id, { cronExpr: e.target.value })
                          }
                          className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)]"
                        />
                      </div>
                    )}
                  </>
                )}

                {selectedNode.type === 'llmNode' && (
                  <>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">推理模型</label>
                      <select
                        value={selectedNode.data.modelId || VLM_MODEL_OPTIONS[0].id}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, { modelId: e.target.value })
                        }
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                      >
                        {VLM_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        System Prompt (@ 引用)
                      </label>
                      <AutoLinkPromptInput
                        rows={3}
                        value={selectedNode.data.systemPrompt || ''}
                        onChange={(nextVal) =>
                          onUpdateNodeData(selectedNode.id, { systemPrompt: nextVal })
                        }
                        skuCode={sku.sku_code}
                        brandName={activeBrand?.name}
                        ariaLabel="LLM System Prompt"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">User Template</label>
                      <textarea
                        rows={3}
                        value={selectedNode.data.userTemplate || ''}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, { userTemplate: e.target.value })
                        }
                        placeholder="{{sku.product_name}} ..."
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                      />
                    </div>
                  </>
                )}

                {selectedNode.type === 'conditionNode' && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">判断字段</label>
                      <input
                        type="text"
                        value={selectedNode.data.field || 'qa_score'}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, { field: e.target.value })
                        }
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">运算符</label>
                        <select
                          value={selectedNode.data.operator || '>='}
                          onChange={(e) =>
                            onUpdateNodeData(selectedNode.id, { operator: e.target.value })
                          }
                          className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 font-mono-tabular text-xs text-[var(--ef-ink)]"
                        >
                          <option value=">=">&gt;=</option>
                          <option value="<=">&lt;=</option>
                          <option value="==">==</option>
                          <option value="!=">!=</option>
                          <option value="contains">contains</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">阈值</label>
                        <input
                          type="text"
                          value={selectedNode.data.value || '8.0'}
                          onChange={(e) =>
                            onUpdateNodeData(selectedNode.id, { value: e.target.value })
                          }
                          className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)]"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {selectedNode.type === 'codeNode' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      转换脚本 (JavaScript)
                    </label>
                    <textarea
                      rows={7}
                      value={selectedNode.data.codeBody || 'return { ...input };'}
                      onChange={(e) =>
                        onUpdateNodeData(selectedNode.id, { codeBody: e.target.value })
                      }
                      className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 font-mono text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                    />
                  </div>
                )}

                {selectedNode.type === 'mergeNode' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">聚合策略</label>
                    <select
                      value={selectedNode.data.mergeMode || 'combine'}
                      onChange={(e) =>
                        onUpdateNodeData(selectedNode.id, {
                          mergeMode: e.target.value as 'append' | 'combine' | 'wait_all',
                        })
                      }
                      className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                    >
                      <option value="combine">Combine 合并字段</option>
                      <option value="append">Append 追加列表</option>
                      <option value="wait_all">Wait All 等待全部上游</option>
                    </select>
                  </div>
                )}

                {selectedNode.type === 'httpNode' && (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={selectedNode.data.method || 'POST'}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, {
                            method: e.target.value as 'GET' | 'POST' | 'PUT' | 'PATCH',
                          })
                        }
                        className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-2 font-mono-tabular text-xs text-[var(--ef-ink)]"
                      >
                        <option value="GET">GET</option>
                        <option value="POST">POST</option>
                        <option value="PUT">PUT</option>
                        <option value="PATCH">PATCH</option>
                      </select>
                      <input
                        type="url"
                        value={selectedNode.data.endpointUrl || ''}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, { endpointUrl: e.target.value })
                        }
                        placeholder="https://..."
                        className="col-span-2 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 font-mono-tabular text-xs text-[var(--ef-ink)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        鉴权环境变量名
                      </label>
                      <input
                        type="text"
                        value={selectedNode.data.authEnvVar || ''}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, { authEnvVar: e.target.value })
                        }
                        placeholder="N8N_WEBHOOK_TOKEN"
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)]"
                      />
                    </div>
                  </>
                )}

                {(selectedNode.type === 'promptNode' ||
                  selectedNode.type === 'customNode') && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      指令内容 (@ 引用)
                    </label>
                    <AutoLinkPromptInput
                      rows={5}
                      value={selectedNode.data.promptText || ''}
                      onChange={(nextVal) =>
                        onUpdateNodeData(selectedNode.id, { promptText: nextVal })
                      }
                      skuCode={sku.sku_code}
                      brandName={activeBrand?.name}
                      ariaLabel="节点指令配置内容"
                    />
                  </div>
                )}

                {selectedNode.type === 'translateNode' && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">目标语种</label>
                      <select
                        value={selectedNode.data.targetLang || sku.target_lang || 'en'}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, {
                            targetLang: e.target.value as SupportedLanguageCode,
                          })
                        }
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                      >
                        {SUPPORTED_LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.nameZh}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">文案风格</label>
                      <select
                        value={selectedNode.data.copyStyle || sku.copy_style || 'luxury_minimal'}
                        onChange={(e) =>
                          onUpdateNodeData(selectedNode.id, {
                            copyStyle: e.target.value as CopyStyleKey,
                          })
                        }
                        className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                      >
                        {COPY_STYLE_PRESETS.map((st) => (
                          <option key={st.key} value={st.key}>
                            {st.label.split(' · ')[0]}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {selectedNode.type === 'exportNode' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">同步目标</label>
                    <select
                      value={selectedNode.data.exportProvider || 'shopify'}
                      onChange={(e) =>
                        onUpdateNodeData(selectedNode.id, {
                          exportProvider: e.target.value as OAuthProviderId,
                        })
                      }
                      className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)]"
                    >
                      <option value="shopify">Shopify</option>
                      <option value="github">GitHub</option>
                      <option value="notion">Notion</option>
                      <option value="custom">自定义 OAuth</option>
                    </select>
                  </div>
                )}

                {supportsVariableBindings && (
                  <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ef-ink)]">
                        <Braces className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        变量引用
                      </span>
                      <button
                        type="button"
                        disabled={upstreamNodes.length === 0}
                        onClick={addVariableBinding}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-40"
                      >
                        <Plus className="h-3 w-3" />
                        添加上游字段
                      </button>
                    </div>

                    {upstreamNodes.length === 0 ? (
                      <p className="rounded-lg bg-[var(--ef-surface)] px-2.5 py-2 text-[10px] text-[var(--ef-ink-muted)]">
                        请先连接上游节点
                      </p>
                    ) : variableBindings.length === 0 ? (
                      <p className="rounded-lg bg-[var(--ef-surface)] px-2.5 py-2 text-[10px] text-[var(--ef-ink-muted)]">
                        暂无变量绑定
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {variableBindings.map((binding, index) => {
                          const source = upstreamNodes.find(
                            (node) => node.id === binding.sourceNodeId
                          );
                          const options = variablePathOptions(source);
                          const listId = `variable-paths-${selectedNode.id}-${binding.id}`;
                          return (
                            <div
                              key={binding.id}
                              className="space-y-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2"
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                                  {String(index + 1).padStart(2, '0')}
                                </span>
                                <input
                                  aria-label={`变量 ${index + 1} 名称`}
                                  value={binding.key}
                                  onChange={(event) => {
                                    const next = variableBindings.map((item) =>
                                      item.id === binding.id
                                        ? {
                                            ...item,
                                            key: event.target.value.replace(
                                              /[^A-Za-z0-9_]/g,
                                              '_'
                                            ),
                                          }
                                        : item
                                    );
                                    updateVariableBindings(next);
                                  }}
                                  className="min-w-0 flex-1 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 font-mono-tabular text-[10px] text-[var(--ef-ink)]"
                                  placeholder="变量名"
                                />
                                <label className="flex shrink-0 items-center gap-1 text-[9px] text-[var(--ef-ink-muted)]">
                                  <input
                                    type="checkbox"
                                    checked={binding.required}
                                    onChange={(event) =>
                                      updateVariableBindings(
                                        variableBindings.map((item) =>
                                          item.id === binding.id
                                            ? {
                                                ...item,
                                                required: event.target.checked,
                                              }
                                            : item
                                        )
                                      )
                                    }
                                    className="accent-[#2563EB]"
                                  />
                                  必填
                                </label>
                                <button
                                  type="button"
                                  title="复制模板引用"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(
                                      variableReferenceToken(binding.key)
                                    );
                                    setNotice({
                                      type: 'info',
                                      text: `已复制 ${variableReferenceToken(binding.key)}`,
                                    });
                                  }}
                                  className="rounded p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                                >
                                  <Copy className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="删除变量"
                                  onClick={() =>
                                    updateVariableBindings(
                                      variableBindings.filter(
                                        (item) => item.id !== binding.id
                                      )
                                    )
                                  }
                                  className="rounded p-1 text-[var(--ef-ink-muted)] hover:bg-[#DC2626]/10 hover:text-[#DC2626]"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>

                              <select
                                aria-label={`变量 ${index + 1} 来源节点`}
                                value={binding.sourceNodeId}
                                onChange={(event) => {
                                  const nextSource = upstreamNodes.find(
                                    (node) => node.id === event.target.value
                                  );
                                  const nextPath =
                                    variablePathOptions(nextSource)[0]?.value ||
                                    '';
                                  updateVariableBindings(
                                    variableBindings.map((item) =>
                                      item.id === binding.id
                                        ? {
                                            ...item,
                                            sourceNodeId: event.target.value,
                                            path: nextPath,
                                          }
                                        : item
                                    )
                                  );
                                }}
                                className="w-full rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[10px] text-[var(--ef-ink)]"
                              >
                                {upstreamNodes.map((node) => (
                                  <option key={node.id} value={node.id}>
                                    {node.data.label ||
                                      node.type ||
                                      '上游节点'}
                                  </option>
                                ))}
                              </select>

                              <input
                                aria-label={`变量 ${index + 1} 字段路径`}
                                list={listId}
                                value={binding.path}
                                onChange={(event) =>
                                  updateVariableBindings(
                                    variableBindings.map((item) =>
                                      item.id === binding.id
                                        ? { ...item, path: event.target.value }
                                        : item
                                    )
                                  )
                                }
                                className="w-full rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 font-mono-tabular text-[10px] text-[var(--ef-ink)]"
                                placeholder="tasks[0].prompt_payload.positive_prompt"
                              />
                              <datalist id={listId}>
                                {options.map((option) => (
                                  <option
                                    key={option.value}
                                    value={option.value}
                                  >
                                    {option.label}
                                  </option>
                                ))}
                              </datalist>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Live Execution Output Panel */}
                {selectedNode.data.runState &&
                  selectedNode.data.runState.status !== 'idle' && (
                    <div className="space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          className={`font-medium ${
                            selectedNode.data.runState.status === 'error'
                              ? 'text-[#DC2626]'
                              : selectedNode.data.runState.status === 'running'
                              ? 'text-[var(--ef-accent)]'
                              : 'text-[#16A34A]'
                          }`}
                        >
                          {selectedNode.data.runState.status === 'running'
                            ? '执行中...'
                            : selectedNode.data.runState.status === 'error'
                            ? '执行失败'
                            : `最近运行 · ${selectedNode.data.runState.durationMs ?? 0}ms`}
                        </span>
                        {selectedNode.data.runState.output !== undefined &&
                          selectedNode.data.runState.output !== null && (
                            <button
                              type="button"
                              onClick={() => {
                                const text =
                                  typeof selectedNode.data.runState?.output === 'string'
                                    ? selectedNode.data.runState.output
                                    : JSON.stringify(
                                        selectedNode.data.runState?.output,
                                        null,
                                        2
                                      );
                                void navigator.clipboard.writeText(text);
                                setNotice({ type: 'info', text: '已复制节点运行输出' });
                              }}
                              className="inline-flex items-center gap-1 text-[10px] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                            >
                              <Copy className="h-3 w-3" />
                              复制输出
                            </button>
                          )}
                      </div>
                      {selectedNode.data.runState.error && (
                        <div className="text-[11px] text-[#DC2626]">
                          {selectedNode.data.runState.error}
                        </div>
                      )}
                      {selectedNode.data.runState.output !== undefined &&
                        selectedNode.data.runState.output !== null && (
                          <pre className="max-h-44 overflow-auto rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2 font-mono-tabular text-[10px] leading-relaxed text-[var(--ef-ink)] whitespace-pre-wrap break-words">
                            {typeof selectedNode.data.runState.output === 'string'
                              ? selectedNode.data.runState.output
                              : JSON.stringify(selectedNode.data.runState.output, null, 2)}
                          </pre>
                        )}
                    </div>
                  )}
              </>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center gap-2 border-t border-[var(--ef-border)] p-3.5">
            {inspectorTask ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleSaveRenderTask(false)}
                  className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveRenderTask(true)}
                  className="flex-1 rounded-lg bg-[var(--ef-primary)] px-3 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                >
                  保存并重跑
                </button>
                {inspectorTask.output_url && (
                  <button
                    type="button"
                    onClick={() => openStudioForTask(inspectorTask.id)}
                    className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    精修台
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={selectedNode.data.runState?.status === 'running'}
                  onClick={() => onExecuteNode(selectedNode.id)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                >
                  {selectedNode.data.runState?.status === 'running' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  测试运行
                </button>
                <button
                  type="button"
                  onClick={onPersistNow}
                  className="flex-1 rounded-lg bg-[var(--ef-primary)] px-3 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                >
                  保存节点到画布
                </button>
              </>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
