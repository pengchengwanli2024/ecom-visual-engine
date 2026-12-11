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
  Aperture,
  AtSign,
  Blocks,
  BookmarkPlus,
  Bot,
  Check,
  Clapperboard,
  Clock,
  Cloud,
  CloudUpload,
  Cpu,
  Eye,
  EyeOff,
  FileJson,
  FileText,
  Film,
  Filter,
  FolderKanban,
  Grid3X3,
  GripVertical,
  Group,
  History,
  Languages,
  Layers,
  LayoutGrid,
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  Paintbrush,
  Pencil,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Server,
  ShieldCheck,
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
  CanvasPinColor,
  CopyStyleKey,
  NodeModuleCategory,
  NodeModuleDefinition,
  OAuthProviderId,
  RenderTask,
  SelectionGateCandidate,
  SupportedLanguageCode,
  WorkflowRun,
  WorkflowValidationResult,
} from '../types/workbench';
import { AutoLinkPromptInput } from './Canvas/AutoLinkPromptInput';
import { CinemaOpticsPanel } from './Canvas/CinemaOpticsPanel';
import { GroupNode } from './Canvas/GroupNode';
import { SelectionGateNode } from './Canvas/SelectionGateNode';
import { CanvasAgentPanel } from './CanvasAgentPanel';
import {
  runWorkflowGroup,
  selectWorkflowGate,
  sliceGridImage,
} from '../api/creative';
import { isValidTypedConnection } from '../utils/connectionGuard';
import { GridSliceModal } from './DetailEditor/GridSliceModal';
import {
  FloatingActionPill,
  FloatingPillDivider,
  FloatingToolDock,
  type FloatingToolItem,
} from './ui';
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
import { NodeModuleEditorModal } from './NodeModuleEditorModal';
import { SafeImage } from './SafeImage';
import { StoryboardTableView } from './StoryboardTableView';
import { WorkflowArchitectModal } from './WorkflowArchitectModal';
import { WorkflowTraceList } from './WorkflowTraceList';
import { WorkflowHttpReceipts } from './WorkflowHttpReceipts';
import {
  buildEdgeLabelProps,
  cloneCanvasSnapshot as cloneSnapshot,
  defaultEdgeColor,
  serializeCanvasJson,
  topologicalWorkflowOrder,
  type CanvasHistorySnapshot as HistorySnapshot,
} from '../utils/workflowGraph';
import {
  insertableModulesForEdge,
  insertionHandles,
} from '../utils/edgeInsertion';
import {
  formatWorkflowDuration,
  formatWorkflowTimestamp,
  workflowRunStatusLabel,
  workflowRunDurationMs,
  workflowTraceFromRun,
  type WorkflowTraceEntry,
} from '../utils/workflowRun';

import {
  BrandNode,
  ExportNode,
  PlannerNode,
  PromptNode,
  RenderNode,
  SourceNode,
  TranslateNode,
} from './CanvasProductionNodes';

const nodeTypes = {
  sourceNode: SourceNode,
  brandNode: BrandNode,
  plannerNode: PlannerNode,
  renderNode: RenderNode,
  promptNode: PromptNode,
  translateNode: TranslateNode,
  exportNode: ExportNode,
  triggerNode: TriggerNode,
  llmNode: LlmNode,
  conditionNode: ConditionNode,
  codeNode: CodeNode,
  mergeNode: MergeNode,
  httpNode: HttpNode,
  customNode: CustomModuleNode,
  groupNode: GroupNode,
  selectionGateNode: SelectionGateNode,
};

const MAX_HISTORY = 40;

const CANVAS_FIT_VIEW_OPTIONS = {
  padding: {
    top: '124px',
    bottom: '116px',
    left: '84px',
    right: '84px',
  },
} as const;

type DryRunMode = 'manual_preview' | 'auto_execute';

interface DryRunPreviewPlan {
  order: string[];
  valid: boolean;
  errorCount: number;
  warningCount: number;
  totalCredits: number;
  totalSeconds: number;
  perNode: Record<
    string,
    { step: number; credits: number; seconds: number; label: string }
  >;
  ranAt: string;
}

const NODE_TYPE_LABELS: Record<string, string> = {
  sourceNode: '货源底图',
  brandNode: '品牌套件',
  plannerNode: 'VLM 策划',
  renderNode: 'AI 渲染',
  promptNode: '创意指令',
  translateNode: '多语本地化',
  exportNode: '导出同步',
  triggerNode: '触发器',
  llmNode: 'LLM 推理',
  conditionNode: '条件分支',
  codeNode: '代码转换',
  mergeNode: '数据汇合',
  httpNode: 'HTTP 接口',
  customNode: '自定义模块',
  groupNode: '节点组',
  selectionGateNode: '选优暂停',
};

function estimateNodeResource(
  node: Node<CustomNodeData>,
  taskMap: Map<string, RenderTask>
): { credits: number; seconds: number } {
  if (node.type === 'renderNode') {
    const task = node.data.taskId ? taskMap.get(node.data.taskId) : undefined;
    if (task?.task_type === 'video') {
      return { credits: 6, seconds: 22 };
    }
    return { credits: 2, seconds: 8 };
  }
  if (
    node.type === 'plannerNode' ||
    node.type === 'llmNode' ||
    node.type === 'translateNode'
  ) {
    return { credits: 1, seconds: 4 };
  }
  if (node.type === 'exportNode' || node.type === 'httpNode') {
    return { credits: 0, seconds: 2 };
  }
  return { credits: 0, seconds: 1 };
}

function mergeOpticsIntoPrompt(
  existing: string | undefined,
  compiledPrompt: string
): string {
  const cleaned = (existing || '')
    .replace(/\n?\[Cinema Optics:[\s\S]*?\]/g, '')
    .trim();
  const block = `[Cinema Optics: ${compiledPrompt}]`;
  return cleaned ? `${cleaned}\n${block}` : block;
}

const LEGACY_AMBER_STROKES = new Set(['#E5A93C', '#C88318', '#F59E0B', '#D97706']);

function monochromeCanvasStroke(
  sourceHandle?: string | null,
  explicitStroke?: string | null,
  isActive = false
): string {
  if (isActive) return '#2563EB';
  if (explicitStroke && !LEGACY_AMBER_STROKES.has(explicitStroke.toUpperCase())) {
    return explicitStroke;
  }
  if (sourceHandle === 'image-out') return '#3B82F6';
  if (sourceHandle === 'false-out') return '#DC2626';
  return '#868C98';
}

function deoverlapStackedRenderNodes(
  nodes: Node<CustomNodeData>[]
): Node<CustomNodeData>[] {
  const MIN_RENDER_ROW_PITCH = 286;
  const colBuckets = new Map<number, Node<CustomNodeData>[]>();
  for (const node of nodes) {
    if (node.type !== 'renderNode') continue;
    const colKey = Math.round(node.position.x / 260);
    const list = colBuckets.get(colKey) || [];
    list.push(node);
    colBuckets.set(colKey, list);
  }
  const adjustedY = new Map<string, number>();
  for (const colNodes of colBuckets.values()) {
    if (colNodes.length < 2) continue;
    const sorted = [...colNodes].sort((a, b) => a.position.y - b.position.y);
    let hasOverlap = false;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].position.y - sorted[i - 1].position.y < 262) {
        hasOverlap = true;
        break;
      }
    }
    if (!hasOverlap) continue;
    let cursorY = sorted[0].position.y;
    for (let i = 0; i < sorted.length; i++) {
      const targetY = i === 0 ? cursorY : Math.max(sorted[i].position.y, cursorY + MIN_RENDER_ROW_PITCH);
      adjustedY.set(sorted[i].id, targetY);
      cursorY = targetY;
    }
  }
  if (adjustedY.size === 0) return nodes;
  return nodes.map((node) =>
    adjustedY.has(node.id)
      ? { ...node, position: { ...node.position, y: adjustedY.get(node.id)! } }
      : node
  );
}

function NodeCanvasInner() {
  const {
    skus,
    brands,
    tasks,
    comments,
    skills,
    nodeModules,
    engineConfig,
    selectedSkuId,
    currentWorkspaceId,
    workflowPickReferenceActive,
    workflowPickReferenceTargetNodeId,
    setWorkflowPickReference,
    setSelectedSkuId,
    setEngineDrawerOpen,
    setCollabDrawerOpen,
    runVlmPlan,
    enqueueTask,
    updateTask,
    executeNode,
    saveCanvasJson,
    validateWorkflow,
    publishWorkflow,
    discardWorkflowDraft,
    startWorkflowRun,
    getWorkflowRun,
    cancelWorkflowRun,
    listWorkflowRuns,
    createTaskNode,
    deleteTaskNode,
    createNodeModule,
    updateNodeModule,
    deleteNodeModule,
    applyWorkflowBlueprint,
    triggerVideos,
    openStudioForTask,
    openCopilot,
    createSkill,
    updateSkill,
    refreshSkus,
    invalidateMediaReviews,
    setNotice,
  } = useWorkbenchStore();

  const {
    getNodes,
    getEdges,
    setNodes: rfSetNodes,
    setEdges: rfSetEdges,
    fitView,
    getViewport,
    screenToFlowPosition,
  } = useReactFlow<Node<CustomNodeData>, Edge>();

  const activeSku = useMemo(
    () => skus.find((s) => s.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );

  const activeBrand = useMemo(
    () => brands.find((b) => b.id === activeSku?.brand_id) ?? brands[0],
    [brands, activeSku]
  );

  const [leftDockTab, setLeftDockTab] = useState<
    'nodes' | 'assets' | 'workflows' | 'skus' | null
  >(null);
  const [nodeLibSubTab, setNodeLibSubTab] = useState<'modules' | 'blueprints'>('modules');
  const [nodeSearch, setNodeSearch] = useState('');
  const [nodeCategory, setNodeCategory] = useState<NodeModuleCategory | 'all'>('all');
  const [addingModuleKey, setAddingModuleKey] = useState<string | null>(null);
  const [applyingBlueprintId, setApplyingBlueprintId] = useState<string | null>(null);
  const [editingNodeModule, setEditingNodeModule] = useState<
    NodeModuleDefinition | 'new' | null
  >(null);

  // Socratic multi-turn conversational workflow architect panel toggle
  const [isNlBuilderOpen, setIsNlBuilderOpen] = useState(false);

  const [canvasViewMode, setCanvasViewMode] = useState<
    'canvas' | 'agent_storyboard' | 'storyboard'
  >('canvas');
  const [hideEdges, setHideEdges] = useState(false);
  const [dryRunMode, setDryRunMode] = useState<DryRunMode>('auto_execute');
  const [dryRunPlan, setDryRunPlan] = useState<DryRunPreviewPlan | null>(null);
  const [dryRunRunning, setDryRunRunning] = useState(false);
  const [opticsPanelOpen, setOpticsPanelOpen] = useState(false);
  const [autoLinkComposerOpen, setAutoLinkComposerOpen] = useState(false);
  const [autoLinkDraft, setAutoLinkDraft] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [isAgentPanelOpen, setIsAgentPanelOpen] = useState(false);
  const [gridSliceTarget, setGridSliceTarget] = useState<{
    taskId: string;
    imageUrl: string;
    title: string;
  } | null>(null);
  const [slicingGrid, setSlicingGrid] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [groupTemplateModalGroupId, setGroupTemplateModalGroupId] = useState<string | null>(null);
  const [groupTemplateTab, setGroupTemplateTab] = useState<'create' | 'update'>('create');
  const [groupTemplateName, setGroupTemplateName] = useState('');
  const [groupTemplateTargetSkillId, setGroupTemplateTargetSkillId] = useState('');
  const [pausedGateRunId, setPausedGateRunId] = useState<string | null>(null);

  // Unified Lovart / TapNow selection state: inline node quick-edit by default, right inspector strictly on demand
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorInitialTab, setInspectorInitialTab] = useState<
    'params' | 'chat' | 'comfy'
  >('params');
  const [planning, setPlanning] = useState(false);
  const [startingFlow, setStartingFlow] = useState(false);
  const [observedRunId, setObservedRunId] = useState<string | null>(null);
  const runningFlow = startingFlow || observedRunId !== null;
  const [cancellingFlow, setCancellingFlow] = useState(false);
  const [workflowTrace, setWorkflowTrace] = useState<WorkflowTraceEntry[]>([]);
  const [workflowTraceOpen, setWorkflowTraceOpen] = useState(false);
  const [workflowTraceVersion, setWorkflowTraceVersion] = useState<number | null>(
    null
  );
  const [workflowTraceMode, setWorkflowTraceMode] = useState<'current' | 'history' | 'httpReceipts'>(
    'current'
  );
  const [workflowHistory, setWorkflowHistory] = useState<WorkflowRun[]>([]);
  const [workflowHistoryLoading, setWorkflowHistoryLoading] = useState(false);
  const [selectedWorkflowRunId, setSelectedWorkflowRunId] = useState<string | null>(
    null
  );
  const [workflowValidation, setWorkflowValidation] =
    useState<WorkflowValidationResult | null>(null);
  const [workflowValidationOpen, setWorkflowValidationOpen] = useState(false);
  const [workflowPublishing, setWorkflowPublishing] = useState(false);
  const startRequestRef = useRef<{ cancelled: boolean } | null>(null);
  const activeWorkflowRunIdRef = useRef<string | null>(null);
  const scope = JSON.stringify([currentWorkspaceId, activeSku?.id]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const importJsonInputRef = useRef<HTMLInputElement | null>(null);

  // Undo / Redo history stacks managed with useReactFlow state
  const [past, setPast] = useState<HistorySnapshot[]>([]);
  const [future, setFuture] = useState<HistorySnapshot[]>([]);
  const dragStartRef = useRef<HistorySnapshot | null>(null);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<CustomNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  );
  const selectedEdge = useMemo(
    () => edges.find((e) => e.id === selectedEdgeId) ?? null,
    [edges, selectedEdgeId]
  );
  const insertableModules = useMemo(
    () =>
      selectedEdge
        ? insertableModulesForEdge(selectedEdge, nodeModules)
        : [],
    [nodeModules, selectedEdge]
  );

  const inspectorTask = useMemo(() => {
    const tid = selectedNode?.data.taskId;
    if (!tid) return null;
    return tasks.find((t) => t.id === tid || t.node_id === tid) ?? null;
  }, [tasks, selectedNode?.data.taskId]);
  const selectedWorkflowRun = useMemo(
    () =>
      workflowHistory.find((run) => run.id === selectedWorkflowRunId) ??
      workflowHistory[0] ??
      null,
    [selectedWorkflowRunId, workflowHistory]
  );
  const displayedWorkflowTrace = useMemo(
    () =>
      workflowTraceMode === 'history' && selectedWorkflowRun
        ? workflowTraceFromRun(selectedWorkflowRun)
        : workflowTrace,
    [selectedWorkflowRun, workflowTrace, workflowTraceMode]
  );
  const selectedRunResumeInfo = useMemo(() => {
    const checkpoint = selectedWorkflowRun?.checkpoint || {};
    const completedNodeIds = Array.isArray(checkpoint.completed_node_ids)
      ? checkpoint.completed_node_ids.filter(
          (value): value is string => typeof value === 'string'
        )
      : [];
    return {
      completedNodeIds,
      canResume: Boolean(
        selectedWorkflowRun &&
          ['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(
            selectedWorkflowRun.status
          ) &&
          !checkpoint.uncertain_http_node_id &&
          !checkpoint.restore_http_review_required &&
          (completedNodeIds.length > 0 || Boolean(checkpoint.http_retry)) &&
          activeSku &&
          selectedWorkflowRun.input_sha256
      ),
    };
  }, [activeSku, selectedWorkflowRun]);

  const selectNodeHandler = useCallback(
    (nodeId: string, tab: 'params' | 'chat' = 'params') => {
      setIsAgentPanelOpen(false);
      setSelectedEdgeId(null);
      setSelectedNodeId(nodeId);
      setInspectorOpen(false);
      setInspectorInitialTab(tab);
    },
    []
  );

  const openInspectorHandler = useCallback(
    (nodeId: string, tab: 'params' | 'chat' | 'comfy' = 'params') => {
      setIsAgentPanelOpen(false);
      setOpticsPanelOpen(false);
      setAutoLinkComposerOpen(false);
      setSelectedEdgeId(null);
      setSelectedNodeId(nodeId);
      setInspectorInitialTab(tab);
      setInspectorOpen(true);
    },
    []
  );

  const askCopilotFromNode = useCallback(
    (nodeId: string, label: string) => {
      openCopilot({
        nodeId,
        prompt: `帮我分析并优化当前工作流中的「${label}」节点，告诉我为什么这样配置以及还能怎么提升出图/转化效果`,
      });
    },
    [openCopilot]
  );

  const selectTaskHandler = useCallback(
    (taskId: string) => {
      setIsAgentPanelOpen(false);
      setSelectedEdgeId(null);
      const targetTask = tasks.find(
        (task) => task.id === taskId || task.node_id === taskId
      );
      const targetNode = getNodes().find(
        (node) =>
          node.data.taskId === taskId ||
          (targetTask && node.data.taskId === targetTask.id) ||
          (targetTask && node.data.taskId === targetTask.node_id)
      );
      if (targetNode) {
        setSelectedNodeId(targetNode.id);
        setInspectorOpen(false);
        setInspectorInitialTab('params');
      }
    },
    [getNodes, tasks]
  );

  const loadWorkflowHistory = useCallback(async () => {
    const skuId = activeSku?.id;
    if (!skuId) return;
    const requestedScope = scopeRef.current;
    setWorkflowHistoryLoading(true);
    try {
      const runs = await listWorkflowRuns(skuId, 30);
      if (!runs || scopeRef.current !== requestedScope) return;
      setWorkflowHistory(runs);
      setSelectedWorkflowRunId((current) =>
        current && runs.some((run) => run.id === current)
          ? current
          : runs[0]?.id ?? null
      );
    } finally {
      if (scopeRef.current === requestedScope) setWorkflowHistoryLoading(false);
    }
  }, [activeSku?.id, listWorkflowRuns]);

  useEffect(() => {
    if (workflowTraceOpen) void loadWorkflowHistory();
  }, [activeSku?.id, loadWorkflowHistory, workflowTraceOpen]);

  const showReceiptRun = useCallback(async (runId: string) => {
    const requestedScope = scopeRef.current;
    const run = await getWorkflowRun(runId);
    if (!run || scopeRef.current !== requestedScope || run.sku_id !== activeSku?.id) return;
    setWorkflowHistory((runs) => runs.some((item) => item.id === run.id)
      ? runs.map((item) => item.id === run.id ? run : item)
      : [run, ...runs]);
    setSelectedWorkflowRunId(run.id);
    setWorkflowTraceMode('history');
  }, [getWorkflowRun, activeSku?.id]);

  const selectTraceNode = useCallback(
    (nodeId: string) => {
      if (!nodes.some((node) => node.id === nodeId)) {
        setNotice({
          type: 'error',
          text: '该历史节点已不在当前草稿中，无法定位',
        });
        return;
      }
      selectNodeHandler(nodeId);
    },
    [nodes, selectNodeHandler, setNotice]
  );

  // Clear selection & undo/redo history when switching SKU
  useEffect(() => {
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setInspectorOpen(false);
    setDryRunPlan(null);
    setPast([]);
    setFuture([]);
    dragStartRef.current = null;
  }, [activeSku?.id]);

  const updateNodeDataHandler = useCallback(
    (nodeId: string, patch: Partial<CustomNodeData>) => {
      setNodes((nds) =>
        nds.map((n) =>
          n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n
        )
      );
    },
    [setNodes]
  );

  const pushSnapshot = useCallback((snapshot: HistorySnapshot) => {
    setPast((prev) => [...prev.slice(-(MAX_HISTORY - 1)), snapshot]);
    setFuture([]);
  }, []);

  const takeSnapshot = useCallback(() => {
    pushSnapshot(cloneSnapshot(getNodes(), getEdges()));
  }, [getNodes, getEdges, pushSnapshot]);

  const serializeCanvasSnapshot = useCallback(
    (
      skuId: string,
      nodeList: Node<CustomNodeData>[],
      edgeList: Edge[]
    ): CanvasJson => serializeCanvasJson(skuId, nodeList, edgeList),
    []
  );

  const persistCurrentCanvas = useCallback(
    async (silent = false) => {
      if (!activeSku) return false;
      const currentNodes = getNodes();
      const currentEdges = getEdges();
      const payload = serializeCanvasSnapshot(activeSku.id, currentNodes, currentEdges);
      try {
        await saveCanvasJson(activeSku.id, payload);
      } catch {
        return false;
      }
      if (!silent) {
        setNotice({ type: 'info', text: '已保存当前节点画布拓扑' });
      }
      return true;
    },
    [activeSku, getNodes, getEdges, serializeCanvasSnapshot, saveCanvasJson, setNotice]
  );

  const handleWorkflowValidation = useCallback(
    async (publish = false) => {
      if (!activeSku || workflowPublishing) return;
      const saved = await persistCurrentCanvas(true);
      if (!saved) return;
      setWorkflowPublishing(true);
      try {
        const result = publish
          ? await publishWorkflow(activeSku.id)
          : await validateWorkflow(activeSku.id);
        if (!result) return;
        setWorkflowValidation(result);
        setWorkflowValidationOpen(true);
        setWorkflowTraceOpen(false);
      } finally {
        setWorkflowPublishing(false);
      }
    },
    [
      activeSku,
      workflowPublishing,
      persistCurrentCanvas,
      publishWorkflow,
      validateWorkflow,
    ]
  );

  const handleDiscardWorkflowDraft = useCallback(async () => {
    if (
      !activeSku ||
      !activeSku.workflow_version ||
      !activeSku.workflow_has_unpublished_changes
    ) {
      return;
    }
    if (
      !window.confirm(
        `放弃当前草稿并恢复到已发布工作流 v${activeSku.workflow_version}？`
      )
    ) {
      return;
    }
    const discarded = await discardWorkflowDraft(activeSku.id);
    if (discarded) {
      setWorkflowValidation(null);
      setWorkflowValidationOpen(false);
      setTimeout(() => {
        void fitView({ ...CANVAS_FIT_VIEW_OPTIONS, duration: 260 });
      }, 120);
    }
  }, [activeSku, discardWorkflowDraft, fitView]);

  const handleDuplicateNode = useCallback(
    async (nodeId: string) => {
      if (!activeSku) return;
      const currentNodes = getNodes();
      const currentEdges = getEdges();
      const target = currentNodes.find((n) => n.id === nodeId);
      if (!target) return;

      if (target.type === 'renderNode' && target.data.taskId) {
        const origTask = tasks.find(
          (t) => t.id === target.data.taskId || t.node_id === target.data.taskId
        );
        takeSnapshot();
        const created = await createTaskNode(activeSku.id, {
          task_type: origTask?.task_type || 'scene',
          aspect_ratio: origTask?.prompt_payload.aspect_ratio || '1:1',
          position: { x: target.position.x + 48, y: target.position.y + 48 },
        });
        if (created) {
          setSelectedNodeId(created.nodeId);
        }
        return;
      }

      takeSnapshot();
      const uid = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const clonedId = `${(target.type || 'node').replace('Node', '')}_${activeSku.id}_${uid}`;
      const cloned: Node<CustomNodeData> = {
        ...target,
        id: clonedId,
        selected: true,
        position: { x: target.position.x + 48, y: target.position.y + 48 },
        data: {
          ...target.data,
          label: target.data.label ? `${target.data.label} (副本)` : undefined,
        },
      };
      const nextNodes = [...currentNodes.map((n) => ({ ...n, selected: false })), cloned];
      rfSetNodes(nextNodes);
      setSelectedNodeId(clonedId);
      await saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, currentEdges)
      );
      setNotice({ type: 'info', text: '已复制节点' });
    },
    [
      activeSku,
      getNodes,
      getEdges,
      tasks,
      takeSnapshot,
      createTaskNode,
      rfSetNodes,
      saveCanvasJson,
      serializeCanvasSnapshot,
      setNotice,
    ]
  );

  const handleDeleteNode = useCallback(
    async (nodeId: string) => {
      if (!activeSku) return;
      const currentNodes = getNodes();
      const currentEdges = getEdges();
      const target = currentNodes.find((n) => n.id === nodeId);
      if (!target) return;

      if (target.type === 'renderNode' && target.data.taskId) {
        const renderTask = tasks.find(
          (t) => t.id === target.data.taskId || t.node_id === target.data.taskId
        );
        if (!renderTask) return;
        takeSnapshot();
        await deleteTaskNode(activeSku.id, renderTask.id);
        if (selectedNodeId === nodeId) setSelectedNodeId(null);
        return;
      }

      takeSnapshot();
      const nextNodes = currentNodes.filter((n) => n.id !== nodeId);
      const nextEdges = currentEdges.filter(
        (e) => e.source !== nodeId && e.target !== nodeId
      );
      rfSetNodes(nextNodes);
      rfSetEdges(nextEdges);
      if (selectedNodeId === nodeId) setSelectedNodeId(null);
      await saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, nextEdges)
      );
      setNotice({ type: 'info', text: '已删除节点' });
    },
    [
      activeSku,
      getNodes,
      getEdges,
      takeSnapshot,
      deleteTaskNode,
      selectedNodeId,
      rfSetNodes,
      rfSetEdges,
      saveCanvasJson,
      serializeCanvasSnapshot,
      setNotice,
    ]
  );

  const handleCommentNode = useCallback(
    (nodeId: string) => {
      setCollabDrawerOpen(true, nodeId);
    },
    [setCollabDrawerOpen]
  );

  const handleUpdateEdge = useCallback(
    (
      edgeId: string,
      patch: {
        label?: string;
        type?: string;
        animated?: boolean;
        strokeColor?: string;
        source?: string;
        target?: string;
      }
    ) => {
      if (!activeSku) return;
      takeSnapshot();
      const nextEdges = getEdges().map((e) => {
        if (e.id !== edgeId) return e;
        const nextStroke =
          patch.strokeColor ??
          (typeof e.style?.stroke === 'string'
            ? e.style.stroke
            : defaultEdgeColor(e.sourceHandle));
        const nextLabel =
          patch.label !== undefined
            ? patch.label
            : typeof e.label === 'string'
            ? e.label
            : '';
        const nextAnimated =
          patch.animated !== undefined ? patch.animated : Boolean(e.animated);
        return {
          ...e,
          source: patch.source ?? e.source,
          target: patch.target ?? e.target,
          type: patch.type ?? e.type ?? 'smoothstep',
          animated: nextAnimated,
          label: nextLabel || undefined,
          ...buildEdgeLabelProps(nextLabel || undefined),
          style: { ...(e.style || {}), stroke: nextStroke },
          data: {
            ...(e.data || {}),
            userStrokeColor: nextStroke,
            userAnimated: nextAnimated,
          },
        };
      });
      rfSetEdges(nextEdges);
      void saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, getNodes(), nextEdges)
      );
    },
    [activeSku, takeSnapshot, getEdges, getNodes, rfSetEdges, saveCanvasJson, serializeCanvasSnapshot]
  );

  const handleReverseEdge = useCallback(
    (edgeId: string) => {
      if (!activeSku) return;
      takeSnapshot();
      const nextEdges = getEdges().map((e) =>
        e.id === edgeId
          ? {
              ...e,
              source: e.target,
              target: e.source,
              sourceHandle: undefined,
              targetHandle: undefined,
            }
          : e
      );
      rfSetEdges(nextEdges);
      void saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, getNodes(), nextEdges)
      );
      setNotice({ type: 'info', text: '已反转连线方向' });
    },
    [activeSku, takeSnapshot, getEdges, getNodes, rfSetEdges, saveCanvasJson, serializeCanvasSnapshot, setNotice]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      if (!activeSku) return;
      takeSnapshot();
      const nextEdges = getEdges().filter((e) => e.id !== edgeId);
      rfSetEdges(nextEdges);
      if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
      void saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, getNodes(), nextEdges)
      );
      setNotice({ type: 'info', text: '已删除连线' });
    },
    [
      activeSku,
      takeSnapshot,
      getEdges,
      getNodes,
      rfSetEdges,
      selectedEdgeId,
      saveCanvasJson,
      serializeCanvasSnapshot,
      setNotice,
    ]
  );

  const commentCountByNode = useMemo(() => {
    const map: Record<string, number> = {};
    if (!activeSku) return map;
    for (const c of comments) {
      if (c.sku_id === activeSku.id && c.node_id && !c.resolved) {
        map[c.node_id] = (map[c.node_id] || 0) + 1;
      }
    }
    return map;
  }, [comments, activeSku]);

  const handleExecuteSingleNode = useCallback(
    async (
      nodeId: string,
      explicitUpstream?: Record<string, unknown>,
      signal?: AbortSignal,
      explicitUpstreamById?: Record<string, unknown>
    ): Promise<{
      status: 'ok' | 'error';
      output: unknown;
      branch?: 'true-out' | 'false-out';
      summary?: string;
      error?: string;
    } | null> => {
      if (!activeSku) return null;
      if (signal?.aborted) return null;
      const currentNodes = getNodes();
      const currentEdges = getEdges();
      const target = currentNodes.find((n) => n.id === nodeId);
      if (!target) return null;

      const upstreamOutputs: Record<string, unknown> = {
        ...(explicitUpstream || {}),
      };
      const upstreamOutputsById: Record<string, unknown> = {
        ...(explicitUpstreamById || {}),
      };
      const incoming = currentEdges.filter((e) => e.target === nodeId);
      for (const edge of incoming) {
        const src = currentNodes.find((n) => n.id === edge.source);
        if (
          src?.data.runState?.output !== undefined &&
          !(src.id in upstreamOutputs)
        ) {
          upstreamOutputs[src.data.label || src.id] = src.data.runState.output;
        }
        if (
          src?.data.runState?.output !== undefined &&
          !(src.id in upstreamOutputsById)
        ) {
          upstreamOutputsById[src.id] = src.data.runState.output;
        }
      }

      if (target.type === 'renderNode' && target.data.taskId) {
        const renderTask = tasks.find(
          (t) => t.id === target.data.taskId || t.node_id === target.data.taskId
        );
        if (!renderTask) return null;
        const plan = Object.values(upstreamOutputs).find(
          (value): value is {
            contract_version?: number;
            port_kind?: string;
            tasks?: Array<Record<string, unknown>>;
          } =>
            Boolean(
              value &&
                typeof value === 'object' &&
                (value as Record<string, unknown>).port_kind === 'plan'
            )
        );
        if (!plan?.tasks) {
          return {
            status: 'error',
            output: {},
            error: 'Render 节点没有收到 Planner 的 plan 契约',
          };
        }
        const planTask = plan.tasks.find(
          (item) =>
            item.task_id === renderTask.id ||
            item.node_id === renderTask.node_id ||
            item.task_id === target.data.taskId ||
            item.node_id === target.data.taskId
        );
        if (!planTask) {
          return {
            status: 'error',
            output: {},
            error: `Planner 输出中没有任务 ${renderTask.id}`,
          };
        }
        const payload = (planTask.prompt_payload || {}) as Record<string, unknown>;
        const mapping = target.data.planMapping || {
          prompt: true,
          safeArea: true,
          copy: true,
        };
        const mappedPatch: Record<string, unknown> = {};
        if (mapping.prompt && typeof payload.positive_prompt === 'string') {
          mappedPatch.positive_prompt = payload.positive_prompt;
        }
        if (mapping.safeArea && typeof payload.safe_area === 'string') {
          mappedPatch.safe_area = payload.safe_area;
        }
        if (mapping.copy) {
          if (typeof payload.overlay_copy_title === 'string') {
            mappedPatch.overlay_copy_title = payload.overlay_copy_title;
          }
          if (typeof payload.overlay_copy_sub === 'string') {
            mappedPatch.overlay_copy_sub = payload.overlay_copy_sub;
          }
        }
        if (Object.keys(mappedPatch).length > 0) {
          const updated = await updateTask(renderTask.id, mappedPatch);
          if (!updated) {
            return {
              status: 'error',
              output: {},
              error: '上游字段无法写入 Render 任务',
            };
          }
        }
        if (signal?.aborted) return null;
        await enqueueTask(renderTask.id);
        return {
          status: 'ok',
          output: {
            enqueued_task_id: renderTask.id,
            mapped_fields: Object.keys(mappedPatch),
          },
          summary: `已映射 ${Object.keys(mappedPatch).length} 个上游字段并入队`,
        };
      }

      setNodes((prev) =>
        prev.map((n) =>
          n.id === nodeId
            ? { ...n, data: { ...n.data, runState: { status: 'running' } } }
            : n
        )
      );

      const res = await executeNode(
        {
          skuId: activeSku.id,
          nodeId,
          nodeType: target.type || 'customNode',
          label: target.data.label || target.type || '节点',
          nodeData: {
            label: target.data.label,
            promptText: target.data.promptText,
            triggerMode: target.data.triggerMode,
            cronExpr: target.data.cronExpr,
            modelId: target.data.modelId,
            systemPrompt: target.data.systemPrompt,
            userTemplate: target.data.userTemplate,
            field: target.data.field,
            operator: target.data.operator,
            value: target.data.value,
            codeBody: target.data.codeBody,
            mergeMode: target.data.mergeMode,
            method: target.data.method,
            endpointUrl: target.data.endpointUrl,
            authEnvVar: target.data.authEnvVar,
            targetLang: target.data.targetLang,
            copyStyle: target.data.copyStyle,
            exportProvider: target.data.exportProvider,
          variableBindings: target.data.variableBindings,
          },
          upstreamOutputs,
        upstreamOutputsById,
        },
        { signal }
      );

      if (!res) {
        setNodes((prev) =>
          prev.map((n) =>
            n.id === nodeId
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    runState: { status: 'error', error: '请求节点执行服务失败' },
                  },
                }
              : n
          )
        );
        return null;
      }

      setNodes((prev) =>
        prev.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                data: {
                  ...n.data,
                  runState: {
                    status: res.status,
                    durationMs: res.durationMs,
                    summary: res.summary,
                    output: res.output,
                    branch: res.branch,
                    error: res.error,
                    ranAt: res.ranAt,
                  },
                },
              }
            : n
        )
      );

      if (res.branch) {
        setEdges((prev) =>
          prev.map((e) => {
            if (e.source !== nodeId) return e;
            const matchedHandle = e.sourceHandle === res.branch;
            return {
              ...e,
              animated: matchedHandle,
              style: {
                ...(e.style || {}),
                opacity: matchedHandle ? 1 : 0.3,
              },
            };
          })
        );
      }

      setNotice({
        type: res.status === 'ok' ? 'info' : 'error',
        text: `节点「${target.data.label || target.type}」${
          res.status === 'ok' ? `运行完成 (${res.durationMs}ms)` : `失败：${res.error || ''}`
        }`,
      });

      return {
        status: res.status,
        output: res.output,
        branch: res.branch,
        summary: res.summary,
        error: res.error,
      };
    },
    [
      activeSku,
      tasks,
      getNodes,
      getEdges,
      enqueueTask,
      updateTask,
      setNodes,
      setEdges,
      executeNode,
      setNotice,
    ]
  );

  const applyWorkflowRun = useCallback((run: WorkflowRun) => {
    const trace = workflowTraceFromRun(run);
    setWorkflowTrace(trace);
    setWorkflowTraceVersion(run.workflow_version);
    setWorkflowHistory((current) => [run, ...current.filter((item) => item.id !== run.id)]);
    const active = run.status === 'RUNNING' || run.status === 'CANCELLING';
    activeWorkflowRunIdRef.current = active ? run.id : null;
    setObservedRunId(activeWorkflowRunIdRef.current);
    setPausedGateRunId(run.status === 'PAUSED_FOR_SELECTION' ? run.id : null);

    const entries = new Map(trace.map((entry) => [entry.nodeId, entry]));
    const outputs = run.checkpoint?.outputs as Record<string, unknown> | undefined;
    const gateCandidates = (run.checkpoint?.gate_candidates || {}) as Record<
      string,
      SelectionGateCandidate[]
    >;
    const gateSelections = (run.checkpoint?.gate_selections || {}) as Record<
      string,
      { selected_node_ids?: string[]; selected_task_ids?: string[] }
    >;
    const pausedGateNodeId =
      typeof run.checkpoint?.paused_gate_node_id === 'string'
        ? run.checkpoint.paused_gate_node_id
        : null;

    setNodes((current) => current.map((node) => {
      if (node.type === 'selectionGateNode') {
        const candidates = gateCandidates[node.id] ?? node.data.candidates;
        const sel = gateSelections[node.id];
        const isPausedHere =
          run.status === 'PAUSED_FOR_SELECTION' &&
          (pausedGateNodeId === node.id || Boolean(gateCandidates[node.id]));
        const nextSelectedNodes = sel?.selected_node_ids?.length
          ? sel.selected_node_ids
          : node.data.selectedNodeIds?.length
          ? node.data.selectedNodeIds
          : candidates?.[0]?.node_id
          ? [candidates[0].node_id]
          : [];
        const nextSelectedTasks = sel?.selected_task_ids?.length
          ? sel.selected_task_ids
          : node.data.selectedTaskIds?.length
          ? node.data.selectedTaskIds
          : candidates?.[0]?.task_id
          ? [candidates[0].task_id]
          : [];
        return {
          ...node,
          data: {
            ...node.data,
            runId: run.id,
            candidates,
            selectedNodeIds: nextSelectedNodes,
            selectedTaskIds: nextSelectedTasks,
            gateStatus: sel
              ? 'passed'
              : isPausedHere
              ? 'paused'
              : node.data.gateStatus || 'idle',
          },
        };
      }
      const entry = entries.get(node.id);
      if (!entry || entry.nodeType !== node.type) return node;
      if (entry.status === 'pending' || entry.status === 'skipped') {
        return node.data.runState ? { ...node, data: { ...node.data, runState: undefined } } : node;
      }
      const { status, summary, error, durationMs } = entry;
      return {
        ...node,
        data: { ...node.data, runState: { status, summary, error, durationMs, output: outputs?.[node.id] } },
      };
    }));
  }, [setNodes]);

  const skuId = activeSku?.id;
  useEffect(() => {
    let disposed = false;
    setWorkflowHistory([]);
    setSelectedWorkflowRunId(null);
    setWorkflowTrace([]);
    setWorkflowTraceVersion(null);
    setWorkflowHistoryLoading(false);
    setWorkflowTraceOpen(false);
    setObservedRunId(null);
    setPausedGateRunId(null);
    setStartingFlow(false);
    setCancellingFlow(false);
    activeWorkflowRunIdRef.current = null;
    if (skuId) {
      void listWorkflowRuns(skuId, 30).then((runs) => {
        if (disposed || startRequestRef.current || activeWorkflowRunIdRef.current) return;
        const active = runs?.find((run) => run.execution_runner === 'worker'
          && (run.status === 'RUNNING' || run.status === 'CANCELLING'));
        if (!active) return;
        applyWorkflowRun(active);
        setSelectedWorkflowRunId(active.id);
        setWorkflowTraceMode('current');
        setWorkflowTraceOpen(true);
      });
    }
    return () => {
      disposed = true;
      startRequestRef.current = null;
      activeWorkflowRunIdRef.current = null;
    };
  }, [skuId, scope, listWorkflowRuns, applyWorkflowRun]);

  useEffect(() => {
    if (!observedRunId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const run = await getWorkflowRun(observedRunId);
      if (stopped || scopeRef.current !== scope || activeWorkflowRunIdRef.current !== observedRunId) return;
      if (run) {
        applyWorkflowRun(run);
        if (activeWorkflowRunIdRef.current === null) {
          setNotice({
            type: run.status === 'FAILED' || run.status === 'TIMED_OUT' ? 'error' : 'info',
            text:
              run.status === 'PAUSED_FOR_SELECTION'
                ? '工作流已暂停在 Selection Gate，请选优后放行下游（0 下游积分消耗）'
                : run.checkpoint?.uncertain_http_node_id
                ? 'HTTP 写入结果待核对，请打开运行记录中的「HTTP 回执」'
                : `工作流${workflowRunStatusLabel(run.status)}，${run.success_count}/${run.node_count} 个节点成功`,
          });
          return;
        }
      }
      timer = setTimeout(() => void poll(), 1500);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [observedRunId, scope, getWorkflowRun, applyWorkflowRun, setNotice]);

  const handleCancelWorkflowGraph = useCallback(async () => {
    setCancellingFlow(true);
    if (startRequestRef.current) {
      startRequestRef.current.cancelled = true;
      return;
    }
    const runId = activeWorkflowRunIdRef.current;
    if (!runId) {
      setCancellingFlow(false);
      return;
    }
    const cancelled = await cancelWorkflowRun(runId);
    if (scopeRef.current !== scope) return;
    setCancellingFlow(false);
    if (cancelled && activeWorkflowRunIdRef.current === runId) {
      applyWorkflowRun(cancelled);
      setNotice({ type: 'info', text: `工作流${workflowRunStatusLabel(cancelled.status)}` });
    }
  }, [scope, cancelWorkflowRun, applyWorkflowRun, setNotice]);

  const activeSkuTasks = useMemo(
    () => (activeSku ? tasks.filter((t) => t.sku_id === activeSku.id) : []),
    [tasks, activeSku]
  );

  const skuTaskMap = useMemo(() => {
    const map = new Map<string, RenderTask>();
    for (const task of activeSkuTasks) {
      map.set(task.id, task);
      if (task.node_id) map.set(task.node_id, task);
    }
    return map;
  }, [activeSkuTasks]);

  const workflowEstimate = useMemo(() => {
    let credits = 0;
    let seconds = 0;
    for (const node of nodes) {
      const est = estimateNodeResource(node, skuTaskMap);
      credits += est.credits;
      seconds += est.seconds;
    }
    return { credits, seconds, nodeCount: nodes.length };
  }, [nodes, skuTaskMap]);

  const renderedEdges = useMemo(
    () => (hideEdges ? edges.map((e) => ({ ...e, hidden: true })) : edges),
    [edges, hideEdges]
  );

  const storyboardOrderedNodes = useMemo(() => {
    if (nodes.length === 0) return [];
    const { order, cycleNodeIds } = topologicalWorkflowOrder(nodes, edges);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const orderedIds = [...order, ...cycleNodeIds];
    const seen = new Set(orderedIds);
    for (const n of nodes) {
      if (!seen.has(n.id)) orderedIds.push(n.id);
    }
    return orderedIds
      .map((id) => byId.get(id))
      .filter((n): n is Node<CustomNodeData> => Boolean(n));
  }, [nodes, edges]);

  const opticsTargetNode = useMemo(
    () =>
      selectedNode ??
      nodes.find((n) => n.type === 'renderNode') ??
      nodes.find((n) => n.type === 'promptNode') ??
      nodes[0] ??
      null,
    [selectedNode, nodes]
  );

  const opticsTargetLabel = useMemo(() => {
    if (!opticsTargetNode) return null;
    if (opticsTargetNode.type === 'renderNode' && opticsTargetNode.data.taskId) {
      const linked = skuTaskMap.get(opticsTargetNode.data.taskId);
      if (linked?.title) return linked.title;
    }
    return (
      opticsTargetNode.data.label ||
      NODE_TYPE_LABELS[opticsTargetNode.type || ''] ||
      opticsTargetNode.id
    );
  }, [opticsTargetNode, skuTaskMap]);

  const computeBadge = useMemo(() => {
    const policy = engineConfig.routing_policy;
    const imgMode = (
      engineConfig.effective_image_mode ||
      engineConfig.image_mode_preference ||
      ''
    ).toLowerCase();
    const vidMode = (
      engineConfig.effective_video_mode ||
      engineConfig.video_mode_preference ||
      ''
    ).toLowerCase();
    const isCloudImg =
      imgMode === 'nano_banana' ||
      imgMode === 'gemini_image' ||
      imgMode === 'serverless' ||
      ((imgMode === '' || imgMode === 'inherit') &&
        engineConfig.execution_engine === 'gemini_cloud');
    const isCloudVid =
      vidMode === 'gemini_video' ||
      vidMode === 'kling_api' ||
      vidMode === 'seedance_api' ||
      vidMode === 'serverless';

    if (policy === 'hybrid_draft_local_final_cloud') {
      return {
        tier: 'hybrid' as const,
        shortLabel: 'ComfyUI 本地 ¥0 · 云端终渲',
        detailLabel:
          engineConfig.cost_transparency?.active_summary ||
          `混合路由：初稿 ComfyUI 本地 ¥0，终渲 ${engineConfig.nano_banana_model || 'Nano Banana'} / ${engineConfig.cloud_video_provider || 'Kling'} 云端`,
        localTag: 'ComfyUI 本地 ¥0',
        cloudTag: 'Nano Banana / Kling 云端',
      };
    }
    if (policy === 'cloud_flagship' || isCloudImg) {
      return {
        tier: 'cloud' as const,
        shortLabel: 'Nano Banana / Kling 云端',
        detailLabel:
          engineConfig.cost_transparency?.active_summary ||
          `云端按量计费：${engineConfig.nano_banana_model || engineConfig.default_image_model || 'Nano Banana'} · 视频 ${engineConfig.cloud_video_provider || 'Kling'}`,
        localTag: 'ComfyUI 本地待命 ¥0',
        cloudTag: 'Nano Banana / Kling 云端',
      };
    }
    return {
      tier: 'local' as const,
      shortLabel: 'ComfyUI 本地 ¥0',
      detailLabel:
        engineConfig.cost_transparency?.active_summary ||
        (isCloudVid
          ? '图像 ComfyUI 本地 ¥0 · 视频云端按量计费'
          : '本地免费算力：ComfyUI 本地 ¥0 · 零云端扣费'),
      localTag: 'ComfyUI 本地 ¥0',
      cloudTag: isCloudVid ? 'Kling / 云端视频按量' : 'Nano Banana / Kling 云端待命',
    };
  }, [engineConfig]);

  const handleOpenAutoLinkComposer = useCallback(() => {
    const nextOpen = !autoLinkComposerOpen;
    if (nextOpen) {
      let seed = '';
      if (opticsTargetNode?.type === 'renderNode' && opticsTargetNode.data.taskId) {
        const linked = skuTaskMap.get(opticsTargetNode.data.taskId);
        seed = linked?.prompt_payload.positive_prompt || '';
      } else if (opticsTargetNode) {
        seed =
          opticsTargetNode.data.promptText ||
          opticsTargetNode.data.systemPrompt ||
          '';
      }
      setAutoLinkDraft(seed);
      setOpticsPanelOpen(false);
      setIsAgentPanelOpen(false);
      setInspectorOpen(false);
      setSelectedEdgeId(null);
    }
    setAutoLinkComposerOpen(nextOpen);
  }, [autoLinkComposerOpen, opticsTargetNode, skuTaskMap]);

  const handleApplyAutoLinkDraft = useCallback(async () => {
    if (!activeSku) return;
    const target = opticsTargetNode;
    if (!target) {
      setNotice({
        type: 'error',
        text: '当前画布为空，请先添加生成或提示词节点',
      });
      return;
    }
    const trimmed = autoLinkDraft.trim();
    if (!trimmed) return;
    takeSnapshot();
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    let targetLabel =
      target.data.label || NODE_TYPE_LABELS[target.type || ''] || target.id;

    if (target.type === 'renderNode' && target.data.taskId) {
      const linked = skuTaskMap.get(target.data.taskId);
      if (linked) {
        targetLabel = linked.title || targetLabel;
        await updateTask(linked.id, { positive_prompt: trimmed });
      }
    }

    const nextNodes = currentNodes.map((n) => {
      if (n.id !== target.id) return n;
      if (n.type === 'llmNode') {
        return {
          ...n,
          data: { ...n.data, promptText: trimmed, systemPrompt: trimmed },
        };
      }
      return { ...n, data: { ...n.data, promptText: trimmed } };
    });

    rfSetNodes(nextNodes);
    await saveCanvasJson(
      activeSku.id,
      serializeCanvasSnapshot(activeSku.id, nextNodes, currentEdges)
    );
    setAutoLinkComposerOpen(false);
    setNotice({
      type: 'info',
      text: `已通过 AutoLink @ 将提示词与资产锁写入节点「${targetLabel}」`,
    });
  }, [
    activeSku,
    autoLinkDraft,
    getEdges,
    getNodes,
    opticsTargetNode,
    rfSetNodes,
    saveCanvasJson,
    serializeCanvasSnapshot,
    setNotice,
    skuTaskMap,
    takeSnapshot,
    updateTask,
  ]);

  const handleDryRunPreview = useCallback(async () => {
    if (!activeSku || dryRunRunning) return;
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    if (currentNodes.length === 0) {
      setNotice({ type: 'info', text: '当前画布为空，请先添加节点' });
      return;
    }
    setDryRunRunning(true);
    try {
      await persistCurrentCanvas(true);
      const validation = await validateWorkflow(activeSku.id);
      const { order, cycleNodeIds } = topologicalWorkflowOrder(
        currentNodes,
        currentEdges
      );
      const fullOrder = [...order, ...cycleNodeIds];
      const byId = new Map(currentNodes.map((n) => [n.id, n]));
      const perNode: DryRunPreviewPlan['perNode'] = {};
      let totalCredits = 0;
      let totalSeconds = 0;

      fullOrder.forEach((id, idx) => {
        const node = byId.get(id);
        if (!node) return;
        const est = estimateNodeResource(node, skuTaskMap);
        const linkedTask =
          node.type === 'renderNode' && node.data.taskId
            ? skuTaskMap.get(node.data.taskId)
            : undefined;
        totalCredits += est.credits;
        totalSeconds += est.seconds;
        perNode[id] = {
          step: idx + 1,
          credits: est.credits,
          seconds: est.seconds,
          label:
            linkedTask?.title ||
            node.data.label ||
            NODE_TYPE_LABELS[node.type || ''] ||
            node.id,
        };
      });

      const issues = validation?.issues || [];
      const errorCount = issues.filter((i) => i.severity === 'error').length;
      const warningCount = issues.filter((i) => i.severity === 'warning').length;
      const valid = validation ? validation.valid && errorCount === 0 : cycleNodeIds.length === 0;

      if (validation) {
        setWorkflowValidation(validation);
      }
      setDryRunPlan({
        order: fullOrder,
        valid,
        errorCount,
        warningCount,
        totalCredits,
        totalSeconds,
        perNode,
        ranAt: new Date().toISOString(),
      });

      if (!valid && errorCount > 0) {
        setWorkflowValidationOpen(true);
        setNotice({
          type: 'error',
          text: `预演发现 ${errorCount} 项错误（0 扣费）`,
        });
      } else {
        setWorkflowValidationOpen(false);
        setNotice({
          type: 'info',
          text: `预演通过：${currentNodes.length} 节点（0 扣费）`,
        });
      }
    } finally {
      setDryRunRunning(false);
    }
  }, [
    activeSku,
    dryRunRunning,
    getNodes,
    getEdges,
    persistCurrentCanvas,
    validateWorkflow,
    skuTaskMap,
    setNotice,
  ]);

  const handleInjectCinemaOptics = useCallback(
    async (compiledPrompt: string, opticsSummary: string) => {
      if (!activeSku) return;
      const currentNodes = getNodes();
      const currentEdges = getEdges();
      const target =
        currentNodes.find((n) => n.id === selectedNodeId) ??
        currentNodes.find((n) => n.type === 'renderNode') ??
        currentNodes.find((n) => n.type === 'promptNode') ??
        currentNodes[0] ??
        null;

      if (!target) {
        setNotice({
          type: 'error',
          text: '当前画布为空，请先添加节点后再注入电影光学参数',
        });
        return;
      }

      takeSnapshot();
      let targetLabel =
        target.data.label || NODE_TYPE_LABELS[target.type || ''] || target.id;
      let nextPrompt = mergeOpticsIntoPrompt(target.data.promptText, compiledPrompt);

      if (target.type === 'renderNode' && target.data.taskId) {
        const linkedTask = skuTaskMap.get(target.data.taskId);
        if (linkedTask) {
          targetLabel = linkedTask.title || targetLabel;
          nextPrompt = mergeOpticsIntoPrompt(
            linkedTask.prompt_payload.positive_prompt,
            compiledPrompt
          );
          await updateTask(linkedTask.id, { positive_prompt: nextPrompt });
        }
      }

      const nextNodes = currentNodes.map((n) => {
        if (n.id !== target.id) return n;
        const nextCustomFields = {
          ...(n.data.customFields || {}),
          opticsSummary,
        };
        if (n.type === 'llmNode') {
          return {
            ...n,
            data: {
              ...n.data,
              promptText: nextPrompt,
              systemPrompt: mergeOpticsIntoPrompt(
                n.data.systemPrompt,
                compiledPrompt
              ),
              customFields: nextCustomFields,
            },
          };
        }
        return {
          ...n,
          data: {
            ...n.data,
            promptText: nextPrompt,
            customFields: nextCustomFields,
          },
        };
      });

      rfSetNodes(
        nextNodes.map((n) => (n.selected ? { ...n, selected: false } : n))
      );
      await saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, currentEdges)
      );
      setNotice({
        type: 'info',
        text: `已将电影光学参数（${opticsSummary}）注入节点「${targetLabel}」提示词`,
      });
    },
    [
      activeSku,
      getNodes,
      getEdges,
      selectedNodeId,
      takeSnapshot,
      skuTaskMap,
      updateTask,
      rfSetNodes,
      saveCanvasJson,
      serializeCanvasSnapshot,
      setNotice,
    ]
  );

  const handleSaveAsTemplate = useCallback(async () => {
    if (!activeSku || savingTemplate) return;
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    if (currentNodes.length === 0) {
      setNotice({
        type: 'error',
        text: '当前画布为空，请先编排节点再存为流程模板',
      });
      return;
    }
    setSavingTemplate(true);
    try {
      const snapshot = serializeCanvasSnapshot(
        activeSku.id,
        currentNodes,
        currentEdges
      );
      const templateName = `${
        activeSku.product_name || activeSku.sku_code
      } · 流程模板`;
      const nodeListSummary = currentNodes
        .map(
          (n, idx) =>
            `${idx + 1}. ${
              n.data.label || NODE_TYPE_LABELS[n.type || ''] || n.type || '节点'
            } (${n.type})`
        )
        .join('\n');
      const instructions = [
        `来源工程：${activeSku.sku_code} · ${activeSku.product_name}`,
        `节点拓扑：${snapshot.nodes.length} 节点 / ${snapshot.edges.length} 连线`,
        nodeListSummary,
        '',
        '```json',
        JSON.stringify(
          { nodes: snapshot.nodes, edges: snapshot.edges },
          null,
          2
        ),
        '```',
      ].join('\n');

      try {
        const storageKey = 'ef_canvas_workflow_templates_v1';
        const raw = window.localStorage.getItem(storageKey);
        const existing = raw ? (JSON.parse(raw) as unknown[]) : [];
        const entry = {
          id: `tpl_${Date.now().toString(36)}`,
          name: templateName,
          sku_code: activeSku.sku_code,
          node_count: snapshot.nodes.length,
          edge_count: snapshot.edges.length,
          canvas_json: snapshot,
          saved_at: new Date().toISOString(),
        };
        window.localStorage.setItem(
          storageKey,
          JSON.stringify([entry, ...(Array.isArray(existing) ? existing.slice(0, 19) : [])])
        );
      } catch {
        // Ignore storage quota / SSR restrictions
      }

      const created = await createSkill({
        name: templateName,
        category: 'workflow',
        version: '1.0.0',
        description: `${activeSku.sku_code}（${snapshot.nodes.length} 节点 / ${snapshot.edges.length} 连线）`,
        instructions,
        trigger_keywords: [activeSku.sku_code, 'workflow-template', '流程模板'],
      });

      if (created) {
        setNotice({
          type: 'info',
          text: `已将当前画布（${snapshot.nodes.length} 节点 / ${snapshot.edges.length} 连线）存为团队流程模板「${created.name}」`,
        });
      } else {
        setNotice({
          type: 'info',
          text: `已将当前画布（${snapshot.nodes.length} 节点 / ${snapshot.edges.length} 连线）保存为本地流程模板「${templateName}」`,
        });
      }
    } finally {
      setSavingTemplate(false);
    }
  }, [
    activeSku,
    savingTemplate,
    getNodes,
    getEdges,
    serializeCanvasSnapshot,
    createSkill,
    setNotice,
  ]);

  const handleRunWorkflowGraph = useCallback(async (
    resumeRun?: WorkflowRun,
    source: 'draft' | 'published' = 'draft',
    bypassDryRun = false,
  ) => {
    if (!skuId || startRequestRef.current || activeWorkflowRunIdRef.current) return;
    const draft = !resumeRun && source === 'draft';
    if (draft && getNodes().length === 0) {
      setNotice({ type: 'info', text: '当前画布为空，请先添加节点' });
      return;
    }
    if (draft && dryRunMode === 'manual_preview' && !bypassDryRun) {
      await handleDryRunPreview();
      return;
    }
    const request = { cancelled: false };
    startRequestRef.current = request;
    setStartingFlow(true);
    try {
      if (draft) {
        await saveCanvasJson(skuId, serializeCanvasSnapshot(skuId, getNodes(), getEdges()));
      }
      if (request.cancelled || startRequestRef.current !== request) return;
      const run = await startWorkflowRun(skuId, { resumeFromRunId: resumeRun?.id, source });
      if (!run) return;
      const result = request.cancelled ? await cancelWorkflowRun(run.id) ?? run : run;
      if (startRequestRef.current !== request) return;
      applyWorkflowRun(result);
      setSelectedWorkflowRunId(result.id);
      setWorkflowTraceMode('current');
      setWorkflowTraceOpen(true);
      setWorkflowValidationOpen(false);
    } catch (error) {
      if (startRequestRef.current === request) {
        setNotice({ type: 'error', text: error instanceof Error ? error.message : '启动工作流失败' });
      }
    } finally {
      if (startRequestRef.current === request) {
        startRequestRef.current = null;
        setStartingFlow(false);
        setCancellingFlow(false);
      }
    }
  }, [skuId, getNodes, getEdges, setNotice, dryRunMode, handleDryRunPreview, saveCanvasJson,
    serializeCanvasSnapshot, startWorkflowRun, cancelWorkflowRun, applyWorkflowRun]);

  const handleOpenGridSliceForTask = useCallback(
    (taskId: string) => {
      const targetTask = tasks.find(
        (task) => task.id === taskId || task.node_id === taskId
      );
      if (!targetTask?.output_url) {
        setNotice({ type: 'error', text: '该渲染节点尚未产出图像，无法执行九宫格切分' });
        return;
      }
      if (
        targetTask.task_type === 'video' &&
        /\.(mp4|webm|mov|m4v)(\?|$)/i.test(targetTask.output_url)
      ) {
        setNotice({ type: 'error', text: '仅支持对图像输出执行九宫格切分' });
        return;
      }
      setGridSliceTarget({
        taskId: targetTask.id,
        imageUrl: targetTask.output_url,
        title: targetTask.title || targetTask.id,
      });
    },
    [tasks, setNotice]
  );

  const handleSetPinColor = useCallback(
    (nodeId: string, color: CanvasPinColor | undefined) => {
      if (!activeSku) return;
      takeSnapshot();
      const nextNodes = getNodes().map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, pinColor: color } } : n
      );
      rfSetNodes(nextNodes);
      void saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, getEdges())
      );
    },
    [activeSku, takeSnapshot, getNodes, getEdges, rfSetNodes, saveCanvasJson, serializeCanvasSnapshot]
  );

  const handleTogglePickReference = useCallback(
    (nodeId: string) => {
      if (workflowPickReferenceActive && workflowPickReferenceTargetNodeId === nodeId) {
        setWorkflowPickReference(false, null);
        return;
      }
      setWorkflowPickReference(true, nodeId);
      setNotice({
        type: 'info',
        text: '请点击画布上的图片/渲染节点作为参考（最多 20 张），按 ESC 退出',
      });
    },
    [workflowPickReferenceActive, workflowPickReferenceTargetNodeId, setWorkflowPickReference, setNotice]
  );

  const handlePickReferenceCandidate = useCallback(
    (candidateNodeId: string) => {
      if (!activeSku || !workflowPickReferenceActive || !workflowPickReferenceTargetNodeId) return;
      if (candidateNodeId === workflowPickReferenceTargetNodeId) {
        setNotice({ type: 'error', text: '不能将节点自身选为参考图' });
        return;
      }
      const currentNodes = getNodes();
      const targetNode = currentNodes.find((n) => n.id === workflowPickReferenceTargetNodeId);
      if (!targetNode) return;
      const existingRefs = Array.isArray(targetNode.data.referenceNodeIds)
        ? targetNode.data.referenceNodeIds
        : [];
      const already = existingRefs.includes(candidateNodeId);
      if (!already && existingRefs.length >= 20) {
        setNotice({ type: 'error', text: '最多只能从画布选择 20 张参考图' });
        return;
      }
      const nextRefs = already
        ? existingRefs.filter((rid) => rid !== candidateNodeId)
        : [...existingRefs, candidateNodeId];
      takeSnapshot();
      const nextNodes = currentNodes.map((n) =>
        n.id === targetNode.id
          ? { ...n, data: { ...n.data, referenceNodeIds: nextRefs } }
          : n
      );
      rfSetNodes(nextNodes);
      void saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, getEdges())
      );
    },
    [
      activeSku,
      workflowPickReferenceActive,
      workflowPickReferenceTargetNodeId,
      getNodes,
      getEdges,
      takeSnapshot,
      rfSetNodes,
      saveCanvasJson,
      serializeCanvasSnapshot,
      setNotice,
    ]
  );

  const handleRemoveReferenceNode = useCallback(
    (nodeId: string, refNodeId: string) => {
      if (!activeSku) return;
      const currentNodes = getNodes();
      takeSnapshot();
      const nextNodes = currentNodes.map((n) => {
        if (n.id !== nodeId) return n;
        const nextRefs = (n.data.referenceNodeIds || []).filter((id) => id !== refNodeId);
        return { ...n, data: { ...n.data, referenceNodeIds: nextRefs } };
      });
      rfSetNodes(nextNodes);
      void saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, getEdges())
      );
    },
    [activeSku, getNodes, getEdges, takeSnapshot, rfSetNodes, saveCanvasJson, serializeCanvasSnapshot]
  );

  const handleCreateGroupFromSelection = useCallback(async () => {
    if (!activeSku) return;
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    const selectedMembers = currentNodes.filter(
      (n) => (n.selected || n.id === selectedNodeId) && n.type !== 'groupNode'
    );
    const members =
      selectedMembers.length >= 2
        ? selectedMembers
        : currentNodes.filter((n) => n.type === 'renderNode');
    if (members.length < 2) {
      setNotice({
        type: 'info',
        text: '请先按住 Shift 多选或框选至少 2 个节点后再打组',
      });
      return;
    }
    takeSnapshot();
    const minX = Math.min(...members.map((n) => n.position.x));
    const minY = Math.min(...members.map((n) => n.position.y));
    const maxX = Math.max(...members.map((n) => n.position.x + 260));
    const maxY = Math.max(...members.map((n) => n.position.y + 240));
    const groupId = `group_${activeSku.id}_${Date.now().toString(36)}`;
    const groupCount = currentNodes.filter((n) => n.type === 'groupNode').length;
    const groupNode: Node<CustomNodeData> = {
      id: groupId,
      type: 'groupNode',
      zIndex: -1,
      selected: true,
      position: { x: Math.round(minX - 32), y: Math.round(minY - 56) },
      data: {
        skuId: activeSku.id,
        label: `Stage ${groupCount + 1} 节点组`,
        nodeIds: members.map((m) => m.id),
        color: 'blue',
        width: Math.max(360, Math.round(maxX - minX + 64)),
        height: Math.max(260, Math.round(maxY - minY + 96)),
      },
    };
    const nextNodes = [
      groupNode,
      ...currentNodes.map((n) => ({ ...n, selected: false })),
    ];
    rfSetNodes(nextNodes);
    setSelectedNodeId(groupId);
    await saveCanvasJson(
      activeSku.id,
      serializeCanvasSnapshot(activeSku.id, nextNodes, currentEdges)
    );
    setNotice({
      type: 'info',
      text: `已将 ${members.length} 个节点打组为「${groupNode.data.label}」`,
    });
  }, [
    activeSku,
    getNodes,
    getEdges,
    selectedNodeId,
    takeSnapshot,
    rfSetNodes,
    saveCanvasJson,
    serializeCanvasSnapshot,
    setNotice,
  ]);

  const handleUngroup = useCallback(
    async (groupId: string) => {
      if (!activeSku) return;
      takeSnapshot();
      const nextNodes = getNodes().filter((n) => n.id !== groupId);
      rfSetNodes(nextNodes);
      if (selectedNodeId === groupId) setSelectedNodeId(null);
      await saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, getEdges())
      );
      setNotice({ type: 'info', text: '已解散节点组' });
    },
    [activeSku, takeSnapshot, getNodes, getEdges, rfSetNodes, selectedNodeId, saveCanvasJson, serializeCanvasSnapshot, setNotice]
  );

  const handleArrangeGroup = useCallback(
    async (groupId: string) => {
      if (!activeSku) return;
      const currentNodes = getNodes();
      const groupNode = currentNodes.find((n) => n.id === groupId);
      const memberIds = new Set(groupNode?.data.nodeIds || []);
      if (!groupNode || memberIds.size === 0) return;
      takeSnapshot();
      const members = currentNodes.filter((n) => memberIds.has(n.id));
      const cols = members.length > 2 ? 2 : members.length;
      const startX = groupNode.position.x + 28;
      const startY = groupNode.position.y + 56;
      const posById = new Map<string, { x: number; y: number }>();
      members.forEach((m, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        posById.set(m.id, { x: startX + col * 284, y: startY + row * 268 });
      });
      const rows = Math.ceil(members.length / cols);
      const nextWidth = Math.max(340, cols * 284 + 40);
      const nextHeight = Math.max(260, rows * 268 + 80);
      const nextNodes = currentNodes.map((n) => {
        if (n.id === groupId) {
          return {
            ...n,
            data: { ...n.data, width: nextWidth, height: nextHeight },
          };
        }
        const pos = posById.get(n.id);
        return pos ? { ...n, position: pos } : n;
      });
      rfSetNodes(nextNodes);
      await saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, getEdges())
      );
      setNotice({ type: 'info', text: '已自动整理组内节点' });
    },
    [activeSku, getNodes, getEdges, takeSnapshot, rfSetNodes, saveCanvasJson, serializeCanvasSnapshot, setNotice]
  );

  const handleRunGroup = useCallback(
    async (groupId: string) => {
      if (!activeSku) return;
      const groupNode = getNodes().find((n) => n.id === groupId);
      if (!groupNode) return;
      const saved = await persistCurrentCanvas(true);
      if (!saved) return;
      try {
        const run = await runWorkflowGroup(activeSku.id, groupId, {
          node_ids: groupNode.data.nodeIds || [],
          mode: 'group_only',
        });
        applyWorkflowRun(run);
        setSelectedWorkflowRunId(run.id);
        setWorkflowTraceMode('current');
        setWorkflowTraceOpen(true);
        setNotice({
          type: 'info',
          text: `已启动整组执行「${groupNode.data.label || groupId}」`,
        });
      } catch (error) {
        setNotice({
          type: 'error',
          text: error instanceof Error ? error.message : '整组执行失败',
        });
      }
    },
    [activeSku, getNodes, persistCurrentCanvas, applyWorkflowRun, setNotice]
  );

  const handleDownloadGroup = useCallback(
    (groupId: string) => {
      if (!activeSku) return;
      const currentNodes = getNodes();
      const groupNode = currentNodes.find((n) => n.id === groupId);
      if (!groupNode) return;
      const memberSet = new Set(groupNode.data.nodeIds || []);
      const members = currentNodes.filter((n) => memberSet.has(n.id));
      const payload = {
        group_id: groupId,
        label: groupNode.data.label || '节点组',
        sku_code: activeSku.sku_code,
        nodes: members.map((m) => {
          const t = m.data.taskId ? skuTaskMap.get(m.data.taskId) : undefined;
          return {
            id: m.id,
            type: m.type,
            label: t?.title || m.data.label || m.id,
            output_url: t?.output_url || null,
          };
        }),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${activeSku.sku_code}_${groupId}_bundle.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice({ type: 'info', text: '已打包下载节点组清单' });
    },
    [activeSku, getNodes, skuTaskMap, setNotice]
  );

  const handleOpenGroupTemplateModal = useCallback(
    (groupId: string) => {
      const groupNode = getNodes().find((n) => n.id === groupId);
      if (!groupNode) return;
      setGroupTemplateModalGroupId(groupId);
      setGroupTemplateTab(groupNode.data.templateId ? 'update' : 'create');
      setGroupTemplateName(groupNode.data.templateName || groupNode.data.label || '阶段模板');
      setGroupTemplateTargetSkillId(
        groupNode.data.templateId ||
          skills.find((s) => s.category === 'workflow')?.id ||
          skills[0]?.id ||
          ''
      );
    },
    [getNodes, skills]
  );

  const handleSaveGroupTemplate = useCallback(async () => {
    if (!activeSku || !groupTemplateModalGroupId) return;
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    const groupNode = currentNodes.find((n) => n.id === groupTemplateModalGroupId);
    if (!groupNode) return;
    const memberSet = new Set(groupNode.data.nodeIds || []);
    const groupMembers = currentNodes.filter((n) => memberSet.has(n.id));
    const groupEdges = currentEdges.filter(
      (e) => memberSet.has(e.source) && memberSet.has(e.target)
    );
    const snapshot = serializeCanvasSnapshot(activeSku.id, groupMembers, groupEdges);
    const tplName = groupTemplateName.trim() || groupNode.data.label || '阶段模板';
    const instructions = [
      `节点组模板：${tplName}`,
      `包含 ${snapshot.nodes.length} 个节点 / ${snapshot.edges.length} 条连线`,
      '',
      '```json',
      JSON.stringify(snapshot, null, 2),
      '```',
    ].join('\n');

    setSavingTemplate(true);
    try {
      let templateId = groupNode.data.templateId || `tpl_${Date.now().toString(36)}`;
      if (groupTemplateTab === 'update' && groupTemplateTargetSkillId) {
        const updated = await updateSkill(groupTemplateTargetSkillId, {
          name: tplName,
          instructions,
          description: `${activeSku.sku_code} 节点组（${snapshot.nodes.length} 节点）`,
        });
        if (updated) templateId = updated.id;
      } else {
        const created = await createSkill({
          name: tplName,
          category: 'workflow',
          version: '1.0.0',
          description: `${activeSku.sku_code} 节点组（${snapshot.nodes.length} 节点）`,
          instructions,
          trigger_keywords: [activeSku.sku_code, 'group-template', '节点组模板'],
        });
        if (created) templateId = created.id;
      }

      const nextNodes = currentNodes.map((n) =>
        n.id === groupNode.id
          ? { ...n, data: { ...n.data, templateId, templateName: tplName } }
          : n
      );
      rfSetNodes(nextNodes);
      await saveCanvasJson(
        activeSku.id,
        serializeCanvasSnapshot(activeSku.id, nextNodes, currentEdges)
      );
      setGroupTemplateModalGroupId(null);
      setNotice({
        type: 'info',
        text:
          groupTemplateTab === 'update'
            ? `已更新历史模板「${tplName}」`
            : `已创建节点组新模板「${tplName}」`,
      });
    } finally {
      setSavingTemplate(false);
    }
  }, [
    activeSku,
    groupTemplateModalGroupId,
    groupTemplateTab,
    groupTemplateName,
    groupTemplateTargetSkillId,
    getNodes,
    getEdges,
    serializeCanvasSnapshot,
    createSkill,
    updateSkill,
    rfSetNodes,
    saveCanvasJson,
    setNotice,
  ]);

  const handleAddSelectionGate = useCallback(async () => {
    if (!activeSku) return;
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    const renderNodes = currentNodes.filter((n) => n.type === 'renderNode');
    const imageNodes = renderNodes.filter((n) => {
      const t = n.data.taskId ? skuTaskMap.get(n.data.taskId) : undefined;
      return t?.task_type !== 'video';
    });
    const videoNodes = renderNodes.filter((n) => {
      const t = n.data.taskId ? skuTaskMap.get(n.data.taskId) : undefined;
      return t?.task_type === 'video';
    });

    const avgX =
      imageNodes.length > 0
        ? Math.max(...imageNodes.map((n) => n.position.x)) + 320
        : 620;
    const avgY =
      imageNodes.length > 0
        ? Math.round(
            imageNodes.reduce((sum, n) => sum + n.position.y, 0) / imageNodes.length
          )
        : 220;

    takeSnapshot();
    const gateId = `gate_${activeSku.id}_${Date.now().toString(36)}`;
    const initialCandidates: SelectionGateCandidate[] = imageNodes.map((n) => {
      const t = n.data.taskId ? skuTaskMap.get(n.data.taskId) : undefined;
      return {
        node_id: n.id,
        task_id: t?.id ?? null,
        label: t?.title || n.data.label || n.id,
        image_url: t?.output_url ?? null,
        output_url: t?.output_url ?? null,
        score: t?.qa_score ?? null,
      };
    });
    const gateNode: Node<CustomNodeData> = {
      id: gateId,
      type: 'selectionGateNode',
      selected: true,
      position: { x: avgX, y: avgY },
      data: {
        skuId: activeSku.id,
        label: 'Selection Gate 选优暂停',
        topK: 1,
        gateStatus: 'idle',
        candidates: initialCandidates,
        selectedNodeIds: initialCandidates[0] ? [initialCandidates[0].node_id] : [],
        selectedTaskIds: initialCandidates[0]?.task_id
          ? [initialCandidates[0].task_id]
          : [],
      },
    };
    const autoEdges: Edge[] = [
      ...imageNodes.slice(0, 4).map((imgNode) => ({
        id: `e_${imgNode.id}_${gateId}`,
        source: imgNode.id,
        sourceHandle: 'render-out',
        target: gateId,
        targetHandle: 'render-in',
        type: 'smoothstep',
        style: { stroke: '#2563EB' },
      })),
      ...videoNodes.slice(0, 4).map((vidNode) => ({
        id: `e_${gateId}_${vidNode.id}`,
        source: gateId,
        sourceHandle: 'plan-out',
        target: vidNode.id,
        targetHandle: 'plan-in',
        type: 'smoothstep',
        style: { stroke: '#64748B' },
      })),
    ];
    const nextNodes = [...currentNodes, gateNode];
    const nextEdges = [...currentEdges, ...autoEdges];
    rfSetNodes(nextNodes);
    rfSetEdges(nextEdges);
    setSelectedNodeId(gateId);
    await saveCanvasJson(
      activeSku.id,
      serializeCanvasSnapshot(activeSku.id, nextNodes, nextEdges)
    );
    setNotice({
      type: 'info',
      text: '已插入 Selection Gate 选优暂停节点（下游默认 0 积分消耗）',
    });
  }, [
    activeSku,
    getNodes,
    getEdges,
    skuTaskMap,
    takeSnapshot,
    rfSetNodes,
    rfSetEdges,
    saveCanvasJson,
    serializeCanvasSnapshot,
    setNotice,
  ]);

  const handleToggleGateCandidate = useCallback(
    (
      gateNodeId: string,
      candidateNodeId: string,
      candidateTaskId?: string | null
    ) => {
      setNodes((nds) =>
        nds.map((n) => {
          if (n.id !== gateNodeId) return n;
          const topK = Math.max(1, Number(n.data.topK || 1));
          const currentSelected = Array.isArray(n.data.selectedNodeIds)
            ? n.data.selectedNodeIds
            : [];
          const currentTasks = Array.isArray(n.data.selectedTaskIds)
            ? n.data.selectedTaskIds
            : [];
          const exists = currentSelected.includes(candidateNodeId);
          let nextNodesSel: string[];
          let nextTasksSel: string[];
          if (exists) {
            nextNodesSel = currentSelected.filter((id) => id !== candidateNodeId);
            nextTasksSel = candidateTaskId
              ? currentTasks.filter((id) => id !== candidateTaskId)
              : currentTasks;
          } else if (topK === 1) {
            nextNodesSel = [candidateNodeId];
            nextTasksSel = candidateTaskId ? [candidateTaskId] : [];
          } else {
            nextNodesSel = [...currentSelected.slice(-(topK - 1)), candidateNodeId];
            nextTasksSel = candidateTaskId
              ? [...currentTasks.slice(-(topK - 1)), candidateTaskId]
              : currentTasks;
          }
          return {
            ...n,
            data: {
              ...n.data,
              selectedNodeIds: nextNodesSel,
              selectedTaskIds: nextTasksSel,
            },
          };
        })
      );
    },
    [setNodes]
  );

  const handleReleaseGate = useCallback(
    async (
      gateNodeId: string,
      selectedNodeIds: string[],
      selectedTaskIds: string[]
    ) => {
      if (!activeSku) return;
      const gateNode = getNodes().find((n) => n.id === gateNodeId);
      const activePausedRunId = pausedGateRunId || gateNode?.data.runId || null;
      if (activePausedRunId) {
        try {
          const updatedRun = await selectWorkflowGate(
            activePausedRunId,
            gateNodeId,
            {
              selected_node_ids: selectedNodeIds,
              selected_task_ids: selectedTaskIds,
            }
          );
          applyWorkflowRun(updatedRun);
          setNotice({
            type: 'info',
            text: `Selection Gate 已放行 ${selectedNodeIds.length} 项优胜结果至下游`,
          });
          return;
        } catch (error) {
          setNotice({
            type: 'error',
            text: error instanceof Error ? error.message : 'Selection Gate 放行失败',
          });
          return;
        }
      }

      // Local interactive pass when not inside a paused backend run
      setNodes((nds) =>
        nds.map((n) =>
          n.id === gateNodeId
            ? {
                ...n,
                data: {
                  ...n.data,
                  gateStatus: 'passed',
                  selectedNodeIds,
                  selectedTaskIds,
                },
              }
            : n
        )
      );
      await persistCurrentCanvas(true);
      setNotice({
        type: 'info',
        text: `已选定 ${selectedNodeIds.length} 项优胜结果并放行下游`,
      });
    },
    [activeSku, getNodes, pausedGateRunId, applyWorkflowRun, setNodes, persistCurrentCanvas, setNotice]
  );

  const pickedReferenceIds = useMemo(() => {
    if (!workflowPickReferenceActive || !workflowPickReferenceTargetNodeId) {
      return [] as string[];
    }
    const target = nodes.find((x) => x.id === workflowPickReferenceTargetNodeId);
    return Array.isArray(target?.data.referenceNodeIds)
      ? target.data.referenceNodeIds
      : [];
  }, [workflowPickReferenceActive, workflowPickReferenceTargetNodeId, nodes]);
  const pickedReferenceKey = pickedReferenceIds.join(',');

  const attachNodeCallbacks = useCallback(
    (node: Node<CustomNodeData>): Node<CustomNodeData> => {
      const linkedRenderTask =
        node.type === 'renderNode' && node.data.taskId
          ? skuTaskMap.get(node.data.taskId)
          : undefined;
      const canSliceGrid = Boolean(
        linkedRenderTask?.output_url &&
          !(
            linkedRenderTask.task_type === 'video' &&
            /\.(mp4|webm|mov|m4v)(\?|$)/i.test(linkedRenderTask.output_url)
          )
      );
      const pickedSet = new Set(
        pickedReferenceKey ? pickedReferenceKey.split(',').filter(Boolean) : []
      );
      return {
        ...node,
        ...(node.type === 'groupNode' ? { zIndex: -1 } : {}),
        data: {
          ...node.data,
          nodeType: node.type,
          inspectorOpen: inspectorOpen || opticsPanelOpen || autoLinkComposerOpen,
          isSelected: !opticsPanelOpen && !autoLinkComposerOpen && node.id === selectedNodeId,
          commentCount: commentCountByNode[node.id] || 0,
          canSliceGrid,
          isPickReferenceMode: workflowPickReferenceActive,
          isPickReferenceTarget:
            workflowPickReferenceActive &&
            workflowPickReferenceTargetNodeId === node.id,
          isReferencePicked:
            workflowPickReferenceActive && pickedSet.has(node.id),
          onSelectNode: selectNodeHandler,
          onOpenInspector: openInspectorHandler,
          onAskCopilot: askCopilotFromNode,
          onPersistCanvas: () => void persistCurrentCanvas(true),
          onSelectTask: selectTaskHandler,
          onUpdateNodeData: updateNodeDataHandler,
          onDuplicateNode: (nid) => void handleDuplicateNode(nid),
          onDeleteNode: (nid) => void handleDeleteNode(nid),
          onCommentNode: handleCommentNode,
          onEnqueueTask: (tid) => void enqueueTask(tid),
          onExecuteNode: (nid) => void handleExecuteSingleNode(nid),
          onOpenStudio: openStudioForTask,
          onSliceGrid: handleOpenGridSliceForTask,
          onSetPinColor: handleSetPinColor,
          onTogglePickReference: handleTogglePickReference,
          onRemoveReferenceNode: handleRemoveReferenceNode,
          onPickReferenceCandidate: handlePickReferenceCandidate,
          onRunGroup: (gid) => void handleRunGroup(gid),
          onArrangeGroup: (gid) => void handleArrangeGroup(gid),
          onOpenGroupTemplateModal: handleOpenGroupTemplateModal,
          onUngroup: (gid) => void handleUngroup(gid),
          onDownloadGroup: handleDownloadGroup,
          onReleaseGate: (nid, selNodes, selTasks) =>
            void handleReleaseGate(nid, selNodes, selTasks),
          onToggleGateCandidate: handleToggleGateCandidate,
        },
      };
    },
    [
      skuTaskMap,
      inspectorOpen,
      opticsPanelOpen,
      autoLinkComposerOpen,
      selectedNodeId,
      commentCountByNode,
      workflowPickReferenceActive,
      workflowPickReferenceTargetNodeId,
      pickedReferenceKey,
      selectNodeHandler,
      openInspectorHandler,
      askCopilotFromNode,
      persistCurrentCanvas,
      selectTaskHandler,
      updateNodeDataHandler,
      handleDuplicateNode,
      handleDeleteNode,
      handleCommentNode,
      enqueueTask,
      handleExecuteSingleNode,
      openStudioForTask,
      handleOpenGridSliceForTask,
      handleSetPinColor,
      handleTogglePickReference,
      handleRemoveReferenceNode,
      handlePickReferenceCandidate,
      handleRunGroup,
      handleArrangeGroup,
      handleOpenGroupTemplateModal,
      handleUngroup,
      handleDownloadGroup,
      handleReleaseGate,
      handleToggleGateCandidate,
    ]
  );

  // Rehydrate nodes & edges whenever SKU or persisted node/edge IDs change
  const serializedNodeKey = activeSku
    ? `${activeSku.id}:${activeSku.workflow_version}:${JSON.stringify(
        activeSku.canvas_json
      )}`
    : '';

  useEffect(() => {
    if (!activeSku) {
      setNodes([]);
      setEdges([]);
      return;
    }

    const hydratedNodes: Node<CustomNodeData>[] = activeSku.canvas_json.nodes.map((n) =>
      attachNodeCallbacks({
        id: n.id,
        type: n.type,
        position: n.position,
        data: {
          skuId: activeSku.id,
          taskId: typeof n.data.taskId === 'string' ? n.data.taskId : undefined,
          label: typeof n.data.label === 'string' ? n.data.label : undefined,
          badge: typeof n.data.badge === 'string' ? n.data.badge : undefined,
          accentColor:
            typeof n.data.accentColor === 'string' ? n.data.accentColor : undefined,
          moduleKey: typeof n.data.moduleKey === 'string' ? n.data.moduleKey : undefined,
          promptText:
            typeof n.data.promptText === 'string' ? n.data.promptText : undefined,
          targetLang:
            typeof n.data.targetLang === 'string'
              ? (n.data.targetLang as SupportedLanguageCode)
              : undefined,
          copyStyle:
            typeof n.data.copyStyle === 'string'
              ? (n.data.copyStyle as CopyStyleKey)
              : undefined,
          exportProvider:
            typeof n.data.exportProvider === 'string'
              ? (n.data.exportProvider as OAuthProviderId)
              : undefined,
          planMapping:
            n.data.planMapping && typeof n.data.planMapping === 'object'
              ? (n.data.planMapping as CustomNodeData['planMapping'])
              : undefined,
          triggerMode:
            typeof n.data.triggerMode === 'string'
              ? (n.data.triggerMode as 'manual' | 'webhook' | 'schedule')
              : undefined,
          cronExpr: typeof n.data.cronExpr === 'string' ? n.data.cronExpr : undefined,
          modelId: typeof n.data.modelId === 'string' ? n.data.modelId : undefined,
          systemPrompt:
            typeof n.data.systemPrompt === 'string' ? n.data.systemPrompt : undefined,
          userTemplate:
            typeof n.data.userTemplate === 'string' ? n.data.userTemplate : undefined,
          field: typeof n.data.field === 'string' ? n.data.field : undefined,
          operator: typeof n.data.operator === 'string' ? n.data.operator : undefined,
          value: typeof n.data.value === 'string' ? n.data.value : undefined,
          codeBody: typeof n.data.codeBody === 'string' ? n.data.codeBody : undefined,
          mergeMode:
            typeof n.data.mergeMode === 'string'
              ? (n.data.mergeMode as 'append' | 'combine' | 'wait_all')
              : undefined,
          method:
            typeof n.data.method === 'string'
              ? (n.data.method as 'GET' | 'POST' | 'PUT' | 'PATCH')
              : undefined,
          endpointUrl:
            typeof n.data.endpointUrl === 'string' ? n.data.endpointUrl : undefined,
          authEnvVar:
            typeof n.data.authEnvVar === 'string' ? n.data.authEnvVar : undefined,
          customFields:
            n.data.customFields && typeof n.data.customFields === 'object'
              ? (n.data.customFields as Record<string, string>)
              : undefined,
          pinColor:
            typeof n.data.pinColor === 'string'
              ? (n.data.pinColor as CanvasPinColor)
              : undefined,
          referenceNodeIds: Array.isArray(n.data.referenceNodeIds)
            ? (n.data.referenceNodeIds as string[]).filter((x) => typeof x === 'string')
            : undefined,
          nodeIds: Array.isArray(n.data.nodeIds)
            ? (n.data.nodeIds as string[]).filter((x) => typeof x === 'string')
            : undefined,
          color:
            typeof n.data.color === 'string'
              ? (n.data.color as CanvasPinColor)
              : undefined,
          width: typeof n.data.width === 'number' ? n.data.width : undefined,
          height: typeof n.data.height === 'number' ? n.data.height : undefined,
          templateId:
            typeof n.data.templateId === 'string' ? n.data.templateId : undefined,
          templateName:
            typeof n.data.templateName === 'string' ? n.data.templateName : undefined,
          collapsed:
            typeof n.data.collapsed === 'boolean' ? n.data.collapsed : undefined,
          summary: typeof n.data.summary === 'string' ? n.data.summary : undefined,
          topK: typeof n.data.topK === 'number' ? n.data.topK : undefined,
          selectedNodeIds: Array.isArray(n.data.selectedNodeIds)
            ? (n.data.selectedNodeIds as string[]).filter((x) => typeof x === 'string')
            : undefined,
          selectedTaskIds: Array.isArray(n.data.selectedTaskIds)
            ? (n.data.selectedTaskIds as string[]).filter((x) => typeof x === 'string')
            : undefined,
          note: typeof n.data.note === 'string' ? n.data.note : undefined,
          variableBindings: Array.isArray(n.data.variableBindings)
            ? (n.data.variableBindings as NodeVariableBinding[]).filter(
                (binding) =>
                  binding &&
                  typeof binding === 'object' &&
                  typeof binding.key === 'string' &&
                  typeof binding.sourceNodeId === 'string'
              )
            : undefined,
        },
      })
    );

    const skuTaskMap = new Map(
      tasks.filter((t) => t.sku_id === activeSku.id).map((t) => [t.node_id, t])
    );

    const hydratedEdges: Edge[] = activeSku.canvas_json.edges.map((e) => {
      const targetTask = skuTaskMap.get(e.target);
      const isActive =
        targetTask?.status === 'RENDERING' || targetTask?.status === 'QA_CHECK';
      const stroke = monochromeCanvasStroke(e.sourceHandle, e.strokeColor, isActive);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? undefined,
        targetHandle: e.targetHandle ?? undefined,
        type: e.type || 'smoothstep',
        animated: isActive || Boolean(e.animated),
        ...buildEdgeLabelProps(e.label),
        style: { stroke },
        data: {
          userStrokeColor: e.strokeColor,
          userAnimated: Boolean(e.animated),
        },
      };
    });

    setNodes(deoverlapStackedRenderNodes(hydratedNodes));
    setEdges(hydratedEdges);
  }, [serializedNodeKey, setNodes, setEdges]);

  // Keep node selection ring & callbacks synced without resetting positions or undo history
  useEffect(() => {
    setNodes((nds) => nds.map((n) => attachNodeCallbacks(n)));
  }, [attachNodeCallbacks, setNodes]);

  // Keep edge live animation synced with SSE task states without wiping user edge edits
  useEffect(() => {
    if (!activeSku) return;
    const skuTaskMap = new Map(
      tasks.filter((t) => t.sku_id === activeSku.id).map((t) => [t.node_id, t])
    );
    setEdges((eds) =>
      eds.map((e) => {
        const targetTask = skuTaskMap.get(e.target);
        const isActive =
          targetTask?.status === 'RENDERING' || targetTask?.status === 'QA_CHECK';
        const userStroke = (e.data as { userStrokeColor?: string } | undefined)
          ?.userStrokeColor;
        const userAnim = (e.data as { userAnimated?: boolean } | undefined)
          ?.userAnimated;
        return {
          ...e,
          animated: isActive || Boolean(userAnim),
          style: {
            ...(e.style || {}),
            stroke: monochromeCanvasStroke(e.sourceHandle, userStroke, isActive),
          },
        };
      })
    );
  }, [activeSku?.id, tasks, setEdges]);

  const rehydrateSnapshot = useCallback(
    (snap: HistorySnapshot): HistorySnapshot => ({
      nodes: snap.nodes.map((n) => attachNodeCallbacks(n)),
      edges: snap.edges,
    }),
    [attachNodeCallbacks]
  );

  const handleUndo = useCallback(() => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    const current = cloneSnapshot(getNodes(), getEdges());
    const hydrated = rehydrateSnapshot(previous);
    setPast((prev) => prev.slice(0, -1));
    setFuture((prev) => [current, ...prev.slice(0, MAX_HISTORY - 1)]);
    rfSetNodes(hydrated.nodes);
    rfSetEdges(hydrated.edges);
  }, [past, getNodes, getEdges, rehydrateSnapshot, rfSetNodes, rfSetEdges]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    const current = cloneSnapshot(getNodes(), getEdges());
    const hydrated = rehydrateSnapshot(next);
    setFuture((prev) => prev.slice(1));
    setPast((prev) => [...prev.slice(-(MAX_HISTORY - 1)), current]);
    rfSetNodes(hydrated.nodes);
    rfSetEdges(hydrated.edges);
  }, [future, getNodes, getEdges, rehydrateSnapshot, rfSetNodes, rfSetEdges]);

  // Canvas keyboard shortcuts: Undo/Redo, Duplicate (Cmd/Ctrl+D), Delete, Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      if (e.key === 'Escape') {
        if (workflowPickReferenceActive) {
          setWorkflowPickReference(false, null);
          return;
        }
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        setLeftDockTab(null);
        setMoreMenuOpen(false);
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedEdgeId && !selectedNodeId) {
          e.preventDefault();
          handleDeleteEdge(selectedEdgeId);
        }
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'n' || lower === '1') {
          e.preventDefault();
          setLeftDockTab((current) => (current === 'nodes' ? null : 'nodes'));
          return;
        }
        if (lower === '2') {
          e.preventDefault();
          setLeftDockTab((current) => (current === 'assets' ? null : 'assets'));
          return;
        }
        if (lower === '3') {
          e.preventDefault();
          setLeftDockTab((current) => (current === 'workflows' ? null : 'workflows'));
          return;
        }
        if (lower === '4') {
          e.preventDefault();
          setLeftDockTab((current) => (current === 'skus' ? null : 'skus'));
          return;
        }
        return;
      }
      if (!mod) return;

      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if (e.key.toLowerCase() === 'd' && selectedNodeId) {
        e.preventDefault();
        void handleDuplicateNode(selectedNodeId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    selectedNodeId,
    selectedEdgeId,
    handleDuplicateNode,
    handleDeleteEdge,
    workflowPickReferenceActive,
    setWorkflowPickReference,
  ]);

  const handleBeforeDelete = useCallback(async () => {
    takeSnapshot();
    return true;
  }, [takeSnapshot]);

  const handleNodeDragStart = useCallback(() => {
    dragStartRef.current = cloneSnapshot(getNodes(), getEdges());
  }, [getNodes, getEdges]);

  const handleNodeDragStop = useCallback(() => {
    const before = dragStartRef.current;
    dragStartRef.current = null;
    if (!before) return;
    const afterNodes = getNodes();
    const moved = afterNodes.some((n) => {
      const prev = before.nodes.find((p) => p.id === n.id);
      return (
        prev &&
        (Math.abs(prev.position.x - n.position.x) > 0.5 ||
          Math.abs(prev.position.y - n.position.y) > 0.5)
      );
    });
    if (moved) {
      pushSnapshot(before);
    }
  }, [getNodes, pushSnapshot]);

  const isValidConnection = useCallback((connection: Connection | Edge) => {
    if (!connection.source || !connection.target) return false;
    if (connection.source === connection.target) return false;
    return isValidTypedConnection(connection);
  }, []);

  const onConnect = useCallback(
    (params: Connection) => {
      if (!isValidConnection(params)) return;
      takeSnapshot();
      const stroke = defaultEdgeColor(params.sourceHandle);
      setEdges((eds) =>
        addEdge(
          {
            ...params,
            type: 'smoothstep',
            style: { stroke },
            data: { userStrokeColor: stroke, userAnimated: false },
          },
          eds
        )
      );
    },
    [isValidConnection, setEdges, takeSnapshot]
  );

  const onReconnect = useCallback(
    (oldEdge: Edge, newConnection: Connection) => {
      if (!isValidConnection(newConnection)) return;
      takeSnapshot();
      setEdges((eds) => reconnectEdge(oldEdge, newConnection, eds));
    },
    [isValidConnection, setEdges, takeSnapshot]
  );

  const handleAddBuiltInModule = useCallback(
    async (mod: NodeModuleDefinition, dropPosition?: { x: number; y: number }) => {
      if (!activeSku) return;
      setAddingModuleKey(mod.key);
      try {
        const currentNodes = getNodes();
        const currentEdges = getEdges();
        const position =
          dropPosition ||
          (() => {
            if (currentNodes.length === 0) return { x: 180, y: 160 };
            const maxX = Math.max(...currentNodes.map((n) => n.position.x));
            const avgY =
              currentNodes.reduce((sum, n) => sum + n.position.y, 0) /
              currentNodes.length;
            if (mod.category === 'trigger') {
              return { x: 40, y: Math.max(...currentNodes.map((n) => n.position.y)) + 240 };
            }
            if (mod.category === 'ai' || mod.category === 'logic') {
              return { x: 420, y: Math.round(avgY) + 180 };
            }
            if (mod.category === 'integration') {
              return { x: maxX + 360, y: Math.round(avgY) };
            }
            const renderCount = currentNodes.filter((n) => n.type === 'renderNode').length;
            return {
              x: 860 + (renderCount % 2) * 380,
              y: 40 + Math.floor(renderCount / 2) * 320,
            };
          })();

        // Generative modules create real persisted RenderTask records
        if (mod.nodeType === 'renderNode' && mod.taskType) {
          takeSnapshot();
          const created = await createTaskNode(activeSku.id, {
            task_type: mod.taskType,
            aspect_ratio: mod.aspectRatio,
            position,
          });
          if (created) {
            setSelectedNodeId(created.nodeId);
            setSelectedEdgeId(null);
            requestAnimationFrame(() => {
              void fitView({ ...CANVAS_FIT_VIEW_OPTIONS, duration: 260 });
            });
          }
          return;
        }

        // Non-task Dify/LangFlow/n8n/Custom modules insert into React Flow + persist
        takeSnapshot();
        const uid = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
        const newNodeId = `${mod.nodeType.replace('Node', '')}_${activeSku.id}_${uid}`;
        const newNode: Node<CustomNodeData> = attachNodeCallbacks({
          id: newNodeId,
          type: mod.nodeType,
          position,
          data: {
            skuId: activeSku.id,
            label: mod.name,
            badge: mod.badge,
            accentColor: mod.accentColor,
            moduleKey: mod.key,
            ...(mod.defaultData || {}),
          },
        });

        const autoEdges: Edge[] = [];
        const plannerNode = currentNodes.find((n) => n.type === 'plannerNode');
        const renderNodes = currentNodes.filter((n) => n.type === 'renderNode');

        if (mod.nodeType === 'promptNode' && plannerNode) {
          autoEdges.push({
            id: `e_${newNodeId}_${plannerNode.id}`,
            source: newNodeId,
            sourceHandle: 'prompt-out',
            target: plannerNode.id,
            targetHandle: 'image-in',
            type: 'smoothstep',
            style: { stroke: '#A78BFA' },
          });
        } else if (mod.nodeType === 'sourceNode' && plannerNode) {
          autoEdges.push({
            id: `e_${newNodeId}_${plannerNode.id}`,
            source: newNodeId,
            sourceHandle: 'image-out',
            target: plannerNode.id,
            targetHandle: 'image-in',
            type: 'smoothstep',
            style: { stroke: '#38BDF8' },
          });
        } else if (mod.nodeType === 'brandNode' && plannerNode) {
          autoEdges.push({
            id: `e_${newNodeId}_${plannerNode.id}`,
            source: newNodeId,
            sourceHandle: 'brand-out',
            target: plannerNode.id,
            targetHandle: 'brand-in',
            type: 'smoothstep',
            style: { stroke: '#64748B' },
          });
        } else if (mod.nodeType === 'triggerNode' && plannerNode) {
          autoEdges.push({
            id: `e_${newNodeId}_${plannerNode.id}`,
            source: newNodeId,
            sourceHandle: 'flow-out',
            target: plannerNode.id,
            targetHandle: 'image-in',
            type: 'smoothstep',
            style: { stroke: '#22C55E' },
          });
        } else if (mod.nodeType === 'translateNode' && plannerNode) {
          autoEdges.push({
            id: `e_${plannerNode.id}_${newNodeId}`,
            source: plannerNode.id,
            sourceHandle: 'plan-out',
            target: newNodeId,
            targetHandle: 'translate-in',
            type: 'smoothstep',
            style: { stroke: '#64748B' },
          });
        } else if (
          (mod.nodeType === 'exportNode' || mod.nodeType === 'httpNode') &&
          renderNodes.length > 0
        ) {
          renderNodes.slice(0, 4).forEach((rn) => {
            autoEdges.push({
              id: `e_${rn.id}_${newNodeId}`,
              source: rn.id,
              sourceHandle: 'render-out',
              target: newNodeId,
              targetHandle: mod.nodeType === 'exportNode' ? 'export-in' : 'flow-in',
              type: 'smoothstep',
              style: { stroke: '#22C55E' },
            });
          });
        }

        const nextNodes = [...currentNodes, newNode];
        const nextEdges = [...currentEdges, ...autoEdges];
        rfSetNodes(nextNodes);
        rfSetEdges(nextEdges);
        setSelectedNodeId(newNodeId);
        setSelectedEdgeId(null);
        await saveCanvasJson(
          activeSku.id,
          serializeCanvasSnapshot(activeSku.id, nextNodes, nextEdges)
        );
        setNotice({
          type: 'info',
          text: `已添加节点「${mod.name}」${autoEdges.length > 0 ? '并自动连线' : ''}`,
        });
        requestAnimationFrame(() => {
          void fitView({ ...CANVAS_FIT_VIEW_OPTIONS, duration: 240 });
        });
      } finally {
        setAddingModuleKey(null);
      }
    },
    [
      activeSku,
      getNodes,
      getEdges,
      takeSnapshot,
      createTaskNode,
      attachNodeCallbacks,
      rfSetNodes,
      rfSetEdges,
      saveCanvasJson,
      serializeCanvasSnapshot,
      setNotice,
      fitView,
    ]
  );

  const handleInsertModuleOnEdge = useCallback(
    async (edgeId: string, moduleKey: string) => {
      if (!activeSku) return;
      const currentNodes = getNodes();
      const currentEdges = getEdges();
      const edge = currentEdges.find((item) => item.id === edgeId);
      const module = nodeModules.find((item) => item.key === moduleKey);
      if (!edge || !module) return;
      const ports = insertionHandles(module.nodeType, edge);
      const sourceNode = currentNodes.find((node) => node.id === edge.source);
      const targetNode = currentNodes.find((node) => node.id === edge.target);
      if (!ports || !sourceNode || !targetNode) {
        setNotice({
          type: 'error',
          text: '该节点无法保持当前连线的输入输出类型',
        });
        return;
      }

      const previousNodes = getNodes();
      const previousEdges = getEdges();
      takeSnapshot();
      const uid = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const newNodeId = `${module.nodeType.replace('Node', '')}_${activeSku.id}_${uid}`;
      const newNode: Node<CustomNodeData> = attachNodeCallbacks({
        id: newNodeId,
        type: module.nodeType,
        position: {
          x: Math.round((sourceNode.position.x + targetNode.position.x) / 2),
          y: Math.round((sourceNode.position.y + targetNode.position.y) / 2),
        },
        data: {
          skuId: activeSku.id,
          label: module.name,
          badge: module.badge,
          accentColor: module.accentColor,
          moduleKey: module.key,
          ...(module.defaultData || {}),
        },
      });
      const edgeData = {
        type: edge.type || 'smoothstep',
        style: edge.style,
        label: edge.label,
        animated: Boolean(edge.animated),
        data: edge.data,
      };
      const nextEdges: Edge[] = [
        ...currentEdges.filter((item) => item.id !== edge.id),
        {
          ...edgeData,
          id: `e_${edge.source}_${newNodeId}_insert`,
          source: edge.source,
          sourceHandle: edge.sourceHandle,
          target: newNodeId,
          targetHandle: ports.inputHandle,
        },
        {
          ...edgeData,
          id: `e_${newNodeId}_${edge.target}_insert`,
          source: newNodeId,
          sourceHandle: ports.outputHandle,
          target: edge.target,
          targetHandle: edge.targetHandle,
        },
      ];
      const nextNodes = [...currentNodes, newNode];
      rfSetNodes(nextNodes);
      rfSetEdges(nextEdges);
      setSelectedNodeId(newNodeId);
      setSelectedEdgeId(null);
      try {
        await saveCanvasJson(
          activeSku.id,
          serializeCanvasSnapshot(activeSku.id, nextNodes, nextEdges)
        );
        setNotice({
          type: 'info',
          text: `已在连线中插入「${module.name}」并重新连接两端`,
        });
      } catch {
        rfSetNodes(previousNodes);
        rfSetEdges(previousEdges);
        setSelectedNodeId(null);
        setSelectedEdgeId(edgeId);
      }
    },
    [
      activeSku,
      attachNodeCallbacks,
      getEdges,
      getNodes,
      nodeModules,
      rfSetEdges,
      rfSetNodes,
      saveCanvasJson,
      serializeCanvasSnapshot,
      setNotice,
      takeSnapshot,
    ]
  );

  const handleModuleDragStart = useCallback(
    (e: DragEvent<HTMLDivElement>, mod: NodeModuleDefinition) => {
      e.dataTransfer.setData('application/jaaz-node-module', mod.key);
      e.dataTransfer.effectAllowed = 'move';
    },
    []
  );

  const handleCanvasDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes('application/jaaz-node-module')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    }
  }, []);

  const handleCanvasDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      const moduleKey = e.dataTransfer.getData('application/jaaz-node-module');
      if (!moduleKey) return;
      e.preventDefault();
      const mod = nodeModules.find((m) => m.key === moduleKey);
      if (!mod) return;
      const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      void handleAddBuiltInModule(mod, pos);
    },
    [nodeModules, screenToFlowPosition, handleAddBuiltInModule]
  );

  const handleApplyBlueprint = useCallback(
    async (blueprintId: string, mode: 'replace' | 'append') => {
      if (!activeSku) return;
      setApplyingBlueprintId(blueprintId);
      try {
        const res = await applyWorkflowBlueprint(activeSku.id, blueprintId, mode, false);
        if (res) {
          setSelectedNodeId(null);
          setSelectedEdgeId(null);
          setTimeout(() => {
            void fitView({ ...CANVAS_FIT_VIEW_OPTIONS, duration: 300 });
          }, 120);
        }
      } finally {
        setApplyingBlueprintId(null);
      }
    },
    [activeSku, applyWorkflowBlueprint, fitView]
  );

  const handleAutoArrange = useCallback(() => {
    if (!activeSku) return;
    const currentNodes = getNodes();
    if (currentNodes.length === 0) {
      setNotice({ type: 'info', text: '当前画布为空' });
      return;
    }
    takeSnapshot();
    let col0 = 0;
    let col1 = 0;
    let renderIdx = 0;
    let col3 = 0;
    const renderNodesCount = currentNodes.filter((n) => n.type === 'renderNode').length;
    const renderCols = renderNodesCount > 4 ? 2 : 1;
    const arranged = currentNodes.map((node) => {
      if (
        node.type === 'triggerNode' ||
        node.type === 'sourceNode' ||
        node.type === 'brandNode' ||
        node.type === 'promptNode'
      ) {
        const pos = { x: 40, y: 60 + col0 * 280 };
        col0 += 1;
        return { ...node, position: pos };
      }
      if (
        node.type === 'plannerNode' ||
        node.type === 'llmNode' ||
        node.type === 'translateNode' ||
        node.type === 'conditionNode' ||
        node.type === 'codeNode' ||
        node.type === 'mergeNode' ||
        node.type === 'customNode'
      ) {
        const pos = { x: 420, y: 80 + col1 * 290 };
        col1 += 1;
        return { ...node, position: pos };
      }
      if (node.type === 'exportNode' || node.type === 'httpNode') {
        const pos = {
          x: 840 + renderCols * 360 + 40,
          y: 160 + col3 * 250,
        };
        col3 += 1;
        return { ...node, position: pos };
      }
      const col = renderIdx % 2;
      const row = Math.floor(renderIdx / 2);
      renderIdx += 1;
      return {
        ...node,
        position: { x: 840 + col * 340, y: 40 + row * 285 },
      };
    });
    rfSetNodes(arranged);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void fitView({ ...CANVAS_FIT_VIEW_OPTIONS, duration: 240 });
      });
    });
    setNotice({ type: 'info', text: '已自动对齐全部节点' });
  }, [activeSku, getNodes, takeSnapshot, rfSetNodes, fitView, setNotice]);

  const handleClearCanvas = useCallback(() => {
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    if (currentNodes.length === 0 && currentEdges.length === 0) return;
    takeSnapshot();
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    rfSetNodes([]);
    rfSetEdges([]);
    setNotice({ type: 'info', text: '已清空画布' });
  }, [getNodes, getEdges, takeSnapshot, rfSetNodes, rfSetEdges, setNotice]);

  const handleExportCanvasJson = useCallback(() => {
    if (!activeSku) return;
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    const skuTasks = tasks.filter((t) => t.sku_id === activeSku.id);
    const exportPayload = {
      schema_version: '1.2',
      exported_at: new Date().toISOString(),
      sku: {
        id: activeSku.id,
        sku_code: activeSku.sku_code,
        product_name: activeSku.product_name,
        brand_id: activeSku.brand_id,
      },
      viewport: getViewport(),
      canvas_json: serializeCanvasSnapshot(activeSku.id, currentNodes, currentEdges),
      tasks: skuTasks.map((t) => ({
        id: t.id,
        node_id: t.node_id,
        task_type: t.task_type,
        workflow_key: t.workflow_key,
        title: t.title,
        prompt_payload: t.prompt_payload,
      })),
    };

    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeCode = activeSku.sku_code.replace(/[^a-zA-Z0-9_-]/g, '_');
    link.href = url;
    link.download = `${safeCode}_canvas_config.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice({
      type: 'info',
      text: `已导出 ${activeSku.sku_code} 配置 JSON`,
    });
  }, [activeSku, getNodes, getEdges, getViewport, serializeCanvasSnapshot, tasks, setNotice]);

  const handleImportCanvasJson = useCallback(
    async (file: File) => {
      if (!activeSku) return;
      try {
        const raw = await file.text();
        const parsed = JSON.parse(raw) as {
          canvas_json?: CanvasJson;
          nodes?: CanvasJson['nodes'];
          edges?: CanvasJson['edges'];
        };
        const canvas = parsed.canvas_json || (parsed.nodes ? { nodes: parsed.nodes, edges: parsed.edges || [] } : null);
        if (!canvas || !Array.isArray(canvas.nodes)) {
          throw new Error('JSON 文件缺少有效的 canvas_json.nodes 字段');
        }
        takeSnapshot();
        const hydratedNodes: Node<CustomNodeData>[] = canvas.nodes.map((n) =>
          attachNodeCallbacks({
            id: n.id,
            type: n.type,
            position: n.position || { x: 120, y: 120 },
            data: {
              ...n.data,
              skuId: activeSku.id,
            },
          })
        );
        const hydratedEdges: Edge[] = (canvas.edges || []).map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle ?? undefined,
          targetHandle: e.targetHandle ?? undefined,
          label: e.label || undefined,
          ...buildEdgeLabelProps(e.label),
          type: e.type || 'smoothstep',
          animated: Boolean(e.animated),
          style: { stroke: e.strokeColor || defaultEdgeColor(e.sourceHandle) },
          data: {
            userStrokeColor: e.strokeColor,
            userAnimated: e.animated,
          },
        }));
        rfSetNodes(hydratedNodes);
        rfSetEdges(hydratedEdges);
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        await saveCanvasJson(
          activeSku.id,
          serializeCanvasSnapshot(activeSku.id, hydratedNodes, hydratedEdges)
        );
        requestAnimationFrame(() => {
          void fitView({ ...CANVAS_FIT_VIEW_OPTIONS, duration: 280 });
        });
        setNotice({
          type: 'info',
          text: `已导入画布配置（${hydratedNodes.length} 个节点，${hydratedEdges.length} 条连线）`,
        });
      } catch (err) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : '导入 JSON 失败，请检查文件格式',
        });
      }
    },
    [
      activeSku,
      takeSnapshot,
      attachNodeCallbacks,
      rfSetNodes,
      rfSetEdges,
      saveCanvasJson,
      serializeCanvasSnapshot,
      fitView,
      setNotice,
    ]
  );

  const handlePersistCanvas = () => persistCurrentCanvas(false);


  if (!activeSku) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--ef-bg)] text-sm text-[var(--ef-ink-muted)]">
        暂无 SKU，请先在批量任务新建。
      </div>
    );
  }

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[var(--ef-canvas-bg)]">
      {/* Infinite TapNow React Flow Canvas OR Wire-Free Agent Storyboard OR Structured Storyboard Table */}
      {canvasViewMode === 'canvas' ? (
        <div
          className="h-full w-full"
          onDragOver={handleCanvasDragOver}
          onDrop={handleCanvasDrop}
        >
          {/* Sky-blue Pick-Reference Banner when picking canvas refs (N/20) */}
          {workflowPickReferenceActive && (
            <div
              data-testid="pick-reference-banner"
              className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center px-3"
            >
              <div className="pointer-events-auto flex items-center gap-2.5 rounded-full border border-[#38BDF8]/60 bg-[#0EA5E9] px-4 py-1.5 text-xs font-semibold text-white shadow-lg">
                <span>
                  从画布选择参考{' '}
                  <span className="font-mono-tabular">
                    {pickedReferenceIds.length}/20
                  </span>
                </span>
                <span className="text-[11px] font-normal text-white/85">
                  点击画布任意出图/素材节点添加或取消
                </span>
                <button
                  type="button"
                  data-testid="pick-reference-done-btn"
                  onClick={() => setWorkflowPickReference(false, null)}
                  className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#0284C7] hover:bg-white/90"
                >
                  完成
                </button>
                <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-medium">
                  ESC 退出
                </span>
              </div>
            </div>
          )}

          <ReactFlow
            nodes={nodes}
            edges={renderedEdges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onBeforeDelete={handleBeforeDelete}
            onNodeDragStart={handleNodeDragStart}
            onNodeDragStop={handleNodeDragStop}
            multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
            selectionKeyCode="Shift"
            onNodeClick={(_, node) => {
              if (workflowPickReferenceActive) {
                if (node.type === 'sourceNode' || node.type === 'renderNode') {
                  handlePickReferenceCandidate(node.id);
                }
                return;
              }
              setSelectedEdgeId(null);
              setSelectedNodeId(node.id);
              setInspectorOpen(false);
              setInspectorInitialTab('params');
              setIsAgentPanelOpen(false);
            }}
            onEdgeClick={(_, edge) => {
              setSelectedNodeId(null);
              setSelectedEdgeId(edge.id);
              setInspectorOpen(true);
              setIsAgentPanelOpen(false);
              setOpticsPanelOpen(false);
              setAutoLinkComposerOpen(false);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setInspectorOpen(false);
            }}
            onConnect={onConnect}
            onReconnect={onReconnect}
            isValidConnection={isValidConnection}
            nodeTypes={nodeTypes}
            proOptions={{ hideAttribution: true }}
            fitView
            fitViewOptions={CANVAS_FIT_VIEW_OPTIONS}
            style={{ background: 'var(--ef-canvas-bg)' }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              color="var(--ef-canvas-dot)"
              gap={24}
              size={1.25}
            />
            <Controls
              position="bottom-left"
              fitViewOptions={CANVAS_FIT_VIEW_OPTIONS}
              className="hidden sm:flex"
              style={{ marginBottom: 16, marginLeft: 12 }}
            />
            {!inspectorOpen &&
              !selectedEdge &&
              !opticsPanelOpen &&
              !isAgentPanelOpen &&
              !autoLinkComposerOpen && (
                <MiniMap
                  position="bottom-right"
                  className="hidden lg:block"
                  style={{ width: 148, height: 88, marginBottom: 68, marginRight: 16 }}
                  bgColor="var(--ef-surface)"
                  maskColor="var(--ef-minimap-mask)"
                  maskStrokeColor="var(--ef-border-strong)"
                  nodeColor={(n) => {
                    if (n.type === 'plannerNode' || n.type === 'llmNode') return '#2563EB';
                    if (n.type === 'translateNode' || n.type === 'conditionNode') return '#64748B';
                    if (n.type === 'brandNode') return '#475569';
                    if (n.type === 'promptNode' || n.type === 'codeNode') return '#6366F1';
                    if (n.type === 'triggerNode') return '#16A34A';
                    if (
                      n.type === 'exportNode' ||
                      n.type === 'sourceNode' ||
                      n.type === 'httpNode' ||
                      n.type === 'mergeNode'
                    ) {
                      return '#717784';
                    }
                    return 'var(--ef-minimap-node)';
                  }}
                />
              )}
          </ReactFlow>

          {nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
              <div className="pointer-events-auto flex flex-col items-center gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-6 py-5 text-center shadow-[var(--ef-shadow-float)]">
                <div className="text-sm font-semibold text-[var(--ef-ink)]">画布为空</div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsNlBuilderOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-primary-hover)]"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    AI 对话建流
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLeftDockTab('nodes');
                      setNodeLibSubTab('modules');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--ef-ink)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    节点库
                  </button>
                  {past.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUndo}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] px-3 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] whitespace-nowrap shrink-0 hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      撤销
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : canvasViewMode === 'agent_storyboard' ? (
        <div
          data-testid="agent-storyboard-view"
          className="h-full w-full overflow-y-auto bg-[var(--ef-bg)] px-4 pb-28 pt-20 sm:px-6"
        >
          <div className="mx-auto max-w-[1360px] space-y-4">
            {/* Wire-Free Agent Storyboard Compact Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-2.5 shadow-[var(--ef-shadow-card)]">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--ef-ink)]">
                  {activeSku.sku_code}
                </span>
                <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                  {storyboardOrderedNodes.length} 节点
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      computeBadge.tier === 'local'
                        ? 'bg-[#16A34A]'
                        : computeBadge.tier === 'cloud'
                        ? 'bg-[#2563EB]'
                        : 'bg-[#64748B]'
                    }`}
                  />
                  {computeBadge.shortLabel}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsAgentPanelOpen(false);
                    setInspectorOpen(false);
                    setOpticsPanelOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Aperture className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                  光学
                </button>
                <button
                  type="button"
                  onClick={() => setCanvasViewMode('canvas')}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)]"
                >
                  <Workflow className="h-3.5 w-3.5" />
                  DAG
                </button>
              </div>
            </div>

            {storyboardOrderedNodes.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] py-16 text-center">
                <p className="text-sm font-medium text-[var(--ef-ink)]">暂无节点</p>
                <button
                  type="button"
                  onClick={() => setIsNlBuilderOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  AI 对话生成分镜流
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {storyboardOrderedNodes.map((node, idx) => {
                  const linkedTask =
                    node.type === 'renderNode' && node.data.taskId
                      ? skuTaskMap.get(node.data.taskId)
                      : undefined;
                  const est = estimateNodeResource(node, skuTaskMap);
                  const dryStep = dryRunPlan?.perNode[node.id];
                  const isSelected = node.id === selectedNodeId;
                  const nodeTitle =
                    linkedTask?.title ||
                    node.data.label ||
                    NODE_TYPE_LABELS[node.type || ''] ||
                    node.id;
                  const typeBadge =
                    NODE_TYPE_LABELS[node.type || ''] || node.data.badge || '节点';
                  const modelBadge =
                    linkedTask?.prompt_payload.model_id ||
                    node.data.modelId ||
                    (node.type === 'renderNode'
                      ? linkedTask?.task_type === 'video'
                        ? engineConfig.default_video_model
                        : engineConfig.default_image_model
                      : node.type === 'plannerNode'
                      ? 'VLM Director'
                      : '');
                  const opticsBadge = node.data.customFields?.opticsSummary;
                  const previewUrl =
                    linkedTask?.output_url ||
                    (node.type === 'sourceNode'
                      ? activeSku.source_images[0] || activeSku.cutout_image_url
                      : null);

                  return (
                    <article
                      key={node.id}
                      data-testid={`storyboard-card-${node.id}`}
                      onClick={() => setSelectedNodeId(node.id)}
                      className={`group flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] transition-all ${
                        isSelected
                          ? 'border-[var(--ef-accent)] ring-2 ring-[#2563EB]/20'
                          : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      {/* Clean 1-Line Card Header */}
                      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`inline-flex h-5 min-w-[24px] shrink-0 items-center justify-center rounded-md px-1.5 font-mono-tabular text-[10px] font-semibold ${
                              isSelected
                                ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                                : 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                            }`}
                          >
                            #{dryStep?.step ?? idx + 1}
                          </span>
                          <span className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                            {nodeTitle}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {typeBadge}
                        </span>
                      </div>

                      {/* Image-First Visual Preview */}
                      <div className="relative mx-2.5 h-44 overflow-hidden rounded-xl bg-[var(--ef-surface-subtle)]">
                        {previewUrl ? (
                          <SafeImage src={previewUrl} alt={nodeTitle} />
                        ) : node.type === 'brandNode' && activeBrand ? (
                          <div className="flex h-full flex-col items-center justify-center gap-2 p-3">
                            <div className="flex items-center gap-2">
                              {[
                                activeBrand.color_palette.primary,
                                activeBrand.color_palette.accent,
                                activeBrand.color_palette.bg,
                              ].map((hex, cIdx) => (
                                <span
                                  key={`${hex}-${cIdx}`}
                                  className="h-8 w-8 rounded-xl border border-black/10 shadow-sm"
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                            </div>
                            <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                              {activeBrand.name} · {activeBrand.camera_lens}
                            </span>
                          </div>
                        ) : (
                          <div className="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-[var(--ef-ink-muted)]">
                            {linkedTask?.task_type === 'video' ? (
                              <Film className="h-5 w-5" />
                            ) : node.type === 'plannerNode' || node.type === 'llmNode' ? (
                              <Sparkles className="h-5 w-5" />
                            ) : (
                              <Workflow className="h-5 w-5 opacity-55" />
                            )}
                            <span className="text-[11px]">
                              {linkedTask ? '待渲染' : typeBadge}
                            </span>
                          </div>
                        )}

                        {linkedTask?.qa_score != null && (
                          <span
                            data-photo-scrim="true"
                            className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-white"
                          >
                            QA {linkedTask.qa_score.toFixed(1)}
                          </span>
                        )}
                      </div>

                      {/* Minimal Metadata + Footer Actions */}
                      <div className="flex flex-1 flex-col gap-2 p-2.5">
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="truncate font-mono-tabular text-[var(--ef-ink-muted)]">
                            {opticsBadge || modelBadge || `~${est.seconds}s`}
                          </span>
                          <span className="shrink-0 font-mono-tabular text-[var(--ef-ink-muted)]">
                            ~{est.credits}分/{est.seconds}s
                          </span>
                        </div>

                        <div
                          className="flex items-center gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedNodeId(node.id);
                              setCanvasViewMode('canvas');
                              setInspectorOpen(true);
                              setInspectorInitialTab('params');
                              setOpticsPanelOpen(false);
                            }}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
                          >
                            <SlidersHorizontal className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
                            编辑
                          </button>
                          {linkedTask?.output_url ? (
                            <>
                              {linkedTask.task_type !== 'video' && (
                                <button
                                  type="button"
                                  data-testid={`storyboard-grid-slice-${linkedTask.id}`}
                                  title="九宫格切分"
                                  onClick={() => handleOpenGridSliceForTask(linkedTask.id)}
                                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
                                >
                                  <Grid3X3 className="h-3 w-3" />
                                  切分
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openStudioForTask(linkedTask.id)}
                                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)]"
                              >
                                <Paintbrush className="h-3 w-3" />
                                精修
                              </button>
                            </>
                          ) : linkedTask ? (
                            <button
                              type="button"
                              onClick={() => void enqueueTask(linkedTask.id)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)]"
                            >
                              <Play className="h-3 w-3" />
                              运行
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleExecuteSingleNode(node.id)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                            >
                              <Zap className="h-3 w-3" />
                              试跑
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <StoryboardTableView
          sku={activeSku}
          brand={activeBrand}
          tasks={activeSkuTasks}
          selectedTaskId={inspectorTask?.id || null}
          onSelectTask={selectTaskHandler}
        />
      )}

      {/* Monochrome Floating Canvas Header (2 crisp pills — no redundant back arrow inside WorkspaceHubView) */}
      <div className="no-scrollbar pointer-events-none absolute inset-x-3 top-2.5 z-10 flex items-center justify-between gap-2 overflow-x-auto pb-1 sm:pb-0">
        {/* Left Floating Pill: SKU Selector + Mode Segmented Control */}
        <FloatingActionPill
          nowrap
          className="pointer-events-auto shrink-0 p-1"
        >
          <select
            aria-label="切换画布 SKU 工程"
            value={activeSku.id}
            onChange={(e) => setSelectedSkuId(e.target.value)}
            className="max-w-[144px] truncate bg-transparent pl-2 pr-1 text-[11px] font-medium text-[var(--ef-ink)] focus:outline-none xl:max-w-[180px]"
          >
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.sku_code} · {s.product_name}
              </option>
            ))}
          </select>

          <FloatingPillDivider />

          <div
            role="group"
            aria-label="画布与分镜表视图切换"
            className="flex shrink-0 items-center gap-0.5"
          >
            <button
              type="button"
              data-testid="mode-dag-btn"
              aria-pressed={canvasViewMode === 'canvas'}
              title="DAG 节点图"
              onClick={() => setCanvasViewMode('canvas')}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                canvasViewMode === 'canvas'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <Workflow className="h-3 w-3" />
              DAG
            </button>
            <button
              type="button"
              data-testid="mode-agent-storyboard-btn"
              aria-pressed={canvasViewMode === 'agent_storyboard'}
              onClick={() => setCanvasViewMode('agent_storyboard')}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                canvasViewMode === 'agent_storyboard'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <Clapperboard className="h-3 w-3" />
              故事板
            </button>
            <button
              type="button"
              aria-pressed={canvasViewMode === 'storyboard'}
              title="分镜剧本表"
              onClick={() => setCanvasViewMode('storyboard')}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                canvasViewMode === 'storyboard'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <Table2 className="h-3 w-3" />
              分镜表
            </button>
          </div>

          {canvasViewMode === 'canvas' && (
            <>
              <FloatingPillDivider />
              <button
                type="button"
                data-testid="canvas-group-selection-btn"
                onClick={() => void handleCreateGroupFromSelection()}
                title="将框选的节点打组"
                className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <Group className="h-3 w-3" />
                打组
              </button>
              <button
                type="button"
                data-testid="canvas-add-gate-btn"
                onClick={() => void handleAddSelectionGate()}
                title="在出图节点与视频节点之间插入 Selection Gate（暂停选优后再耗积分生成视频）"
                className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <Filter className="h-3 w-3" />
                选优Gate
              </button>
            </>
          )}
        </FloatingActionPill>

        {/* Right Floating Pill: Compute + Safety Valve + Optics + Publish */}
        <FloatingActionPill
          nowrap
          className="pointer-events-auto shrink-0 p-1"
        >
          <button
            type="button"
            data-testid="canvas-compute-transparency-badge"
            onClick={() => setEngineDrawerOpen(true, 'engine')}
            title={`${computeBadge.detailLabel}（点击切换算力通道）`}
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-secondary)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                computeBadge.tier === 'local'
                  ? 'bg-[#16A34A]'
                  : computeBadge.tier === 'cloud'
                  ? 'bg-[#2563EB]'
                  : 'bg-[#64748B]'
              }`}
            />
            {computeBadge.tier === 'cloud' ? (
              <Cloud className="h-3 w-3 shrink-0 text-[var(--ef-ink-muted)]" />
            ) : (
              <Cpu className="h-3 w-3 shrink-0 text-[var(--ef-ink-muted)]" />
            )}
            <span className="hidden xl:inline">{computeBadge.shortLabel}</span>
            <span
              data-testid="workflow-cost-estimate"
              className="text-[var(--ef-ink-muted)]"
              title={`共 ${workflowEstimate.nodeCount} 节点：~${workflowEstimate.credits} 积分 / ~${workflowEstimate.seconds}s`}
            >
              {computeBadge.tier === 'local'
                ? `~${workflowEstimate.seconds}s`
                : `~${workflowEstimate.credits}分`}
            </span>
          </button>

          <span className="h-3.5 w-[1px] bg-[var(--ef-border)]" aria-hidden="true" />

          <button
            type="button"
            data-testid="dry-run-toggle"
            aria-pressed={dryRunMode === 'manual_preview'}
            title={
              dryRunMode === 'manual_preview'
                ? '手动预演（0 扣费）'
                : '自动执行'
            }
            onClick={() => {
              const next: DryRunMode =
                dryRunMode === 'manual_preview' ? 'auto_execute' : 'manual_preview';
              setDryRunMode(next);
              if (next === 'auto_execute') {
                setDryRunPlan(null);
              }
            }}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              dryRunMode === 'manual_preview'
                ? 'bg-[var(--ef-accent-tint)] text-[var(--ef-accent)] font-semibold'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {dryRunMode === 'manual_preview' ? '手动预演' : '自动'}
          </button>

          {canvasViewMode === 'canvas' && (
            <button
              type="button"
              data-testid="toggle-hide-edges"
              aria-pressed={hideEdges}
              onClick={() => setHideEdges((v) => !v)}
              title={hideEdges ? '显示连线' : '隐藏连线'}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                hideEdges
                  ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)] font-semibold'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              {hideEdges ? (
                <Eye className="h-3.5 w-3.5" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" />
              )}
              <span className="hidden xl:inline">{hideEdges ? '显线' : '隐线'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="toggle-cinema-optics"
            aria-pressed={opticsPanelOpen}
            onClick={() => {
              const next = !opticsPanelOpen;
              setOpticsPanelOpen(next);
              if (next) {
                setAutoLinkComposerOpen(false);
                setIsAgentPanelOpen(false);
                setInspectorOpen(false);
                setSelectedEdgeId(null);
                rfSetNodes((nds) =>
                  nds.map((n) => (n.selected ? { ...n, selected: false } : n))
                );
              }
            }}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              opticsPanelOpen
                ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Aperture className="h-3.5 w-3.5" />
            光学
          </button>

          <span className="h-3.5 w-[1px] bg-[var(--ef-border)]" aria-hidden="true" />

          <span
            className="hidden items-center gap-1.5 px-2 py-1 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)] whitespace-nowrap xl:inline-flex"
            title={
              activeSku.workflow_published_at
                ? `最近发布于 ${new Date(
                    activeSku.workflow_published_at
                  ).toLocaleString()}`
                : '尚未发布'
            }
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                !activeSku.workflow_version
                  ? 'bg-[#868C98]'
                  : activeSku.workflow_has_unpublished_changes
                  ? 'bg-[#2563EB]'
                  : 'bg-[#16A34A]'
              }`}
            />
            {!activeSku.workflow_version
              ? '未发布'
              : activeSku.workflow_has_unpublished_changes
              ? `v${activeSku.workflow_version}·草稿`
              : `v${activeSku.workflow_version}`}
          </span>

          <button
            type="button"
            disabled={workflowPublishing}
            onClick={() => void handleWorkflowValidation(false)}
            className="rounded-full px-2 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] whitespace-nowrap transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-40"
          >
            校验
          </button>

          <button
            type="button"
            disabled={workflowPublishing}
            onClick={() => void handleWorkflowValidation(true)}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--ef-primary)] px-3 py-1 text-[11px] font-semibold text-[var(--ef-primary-ink)] whitespace-nowrap transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
          >
            {workflowPublishing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Check className="h-3 w-3" />
            )}
            发布
          </button>

          {activeSku.workflow_version > 0 &&
            activeSku.workflow_has_unpublished_changes && (
              <button
                type="button"
                onClick={() => void handleDiscardWorkflowDraft()}
                className="rounded-full px-2 py-1 text-[10px] text-[var(--ef-ink-muted)] hover:bg-[#DC2626]/10 hover:text-[#DC2626]"
              >
                放弃修改
              </button>
            )}
        </FloatingActionPill>
      </div>

      {/* Bottom-Right Floating Design Agent Trigger */}
      {canvasViewMode === 'canvas' &&
        !selectedNode &&
        !selectedEdge &&
        !isAgentPanelOpen &&
        !opticsPanelOpen &&
        !autoLinkComposerOpen && (
        <div className="pointer-events-none absolute bottom-4 right-4 z-20">
          <button
            type="button"
            title="Design Agent"
            aria-label="打开 Design Agent"
            onClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setOpticsPanelOpen(false);
              setAutoLinkComposerOpen(false);
              setIsAgentPanelOpen(true);
            }}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs font-semibold text-[var(--ef-ink)] whitespace-nowrap shadow-[var(--ef-shadow-float)] transition-colors hover:bg-[var(--ef-surface-subtle)] xl:px-3"
          >
            <Bot className="h-4 w-4 text-[var(--ef-ink)]" />
            <span className="hidden xl:inline">Design Agent</span>
          </button>
        </div>
      )}

      {/* TapNow Centered Vertical Left Floating Tool Dock + Contextual Drawer */}
      {canvasViewMode === 'canvas' && (
        <>
          <FloatingToolDock
            floating
            ariaLabel="工作流左侧工具栏"
            primaryAction={{
              icon: Plus,
              label: '添加节点',
              shortcut: 'N',
              active: leftDockTab === 'nodes',
              testId: 'workflow-dock-add-node',
              onClick: () =>
                setLeftDockTab((current) => (current === 'nodes' ? null : 'nodes')),
            }}
            items={
              [
                {
                  id: 'nodes',
                  icon: Blocks,
                  label: '节点模块库',
                  shortcut: '1',
                  testId: 'workflow-dock-nodes',
                },
                {
                  id: 'assets',
                  icon: Layers,
                  label: '资产与情绪板',
                  shortcut: '2',
                  testId: 'workflow-dock-assets',
                },
                {
                  id: 'workflows',
                  icon: Workflow,
                  label: 'ComfyUI 模版',
                  shortcut: '3',
                  testId: 'workflow-dock-workflows',
                },
                {
                  id: 'skus',
                  icon: FolderKanban,
                  label: 'SKU 工程',
                  shortcut: '4',
                  testId: 'workflow-dock-skus',
                },
              ] as ReadonlyArray<
                FloatingToolItem<'nodes' | 'assets' | 'workflows' | 'skus'>
              >
            }
            activeId={leftDockTab}
            onSelect={(id) =>
              setLeftDockTab((current) => (current === id ? null : id))
            }
            className="pointer-events-auto absolute left-3 top-[4.25rem] z-30 lg:left-4 lg:top-1/2"
          />

          {leftDockTab && (
            <aside className="pointer-events-auto absolute left-3 top-[7.5rem] z-30 flex max-h-[calc(100vh-204px)] w-[292px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] lg:left-[74px] lg:top-[4.5rem] lg:max-h-[calc(100vh-176px)]">
            <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-3.5 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-[var(--ef-ink)]">
                  {leftDockTab === 'nodes'
                    ? '节点模块库'
                    : leftDockTab === 'assets'
                    ? '货源与情绪板'
                    : leftDockTab === 'workflows'
                    ? 'ComfyUI 模版'
                    : 'SKU 工程'}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {leftDockTab === 'nodes' && (
                  <button
                    type="button"
                    onClick={() => setEditingNodeModule('new')}
                    className="inline-flex items-center gap-0.5 rounded-full bg-[var(--ef-primary)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                    title="新建自定义节点模块"
                  >
                    <Plus className="h-3 w-3" />
                    新建
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLeftDockTab(null)}
                  className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
              {leftDockTab === 'nodes' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1">
                    <button
                      type="button"
                      onClick={() => setNodeLibSubTab('modules')}
                      className={`rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                        nodeLibSubTab === 'modules'
                          ? 'bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-sm'
                          : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                      }`}
                    >
                      节点 ({nodeModules.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setNodeLibSubTab('blueprints')}
                      className={`rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                        nodeLibSubTab === 'blueprints'
                          ? 'bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-sm'
                          : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                      }`}
                    >
                      模板 ({BUILTIN_WORKFLOW_BLUEPRINTS.length})
                    </button>
                  </div>

                  {nodeLibSubTab === 'modules' ? (
                    <>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCreateGroupFromSelection()}
                          className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface)]"
                        >
                          <Group className="h-3 w-3 text-[#2563EB]" />
                          节点组
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleAddSelectionGate()}
                          className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface)]"
                        >
                          <Filter className="h-3 w-3 text-[#2563EB]" />
                          选优 Gate
                        </button>
                      </div>

                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                        <input
                          type="text"
                          value={nodeSearch}
                          onChange={(e) => setNodeSearch(e.target.value)}
                          placeholder="搜索节点..."
                          className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 pl-8 pr-2.5 text-[11px] text-[var(--ef-ink)] placeholder-[var(--ef-ink-muted)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                        />
                      </div>

                      <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                        <button
                          type="button"
                          onClick={() => setNodeCategory('all')}
                          className={`rounded-full px-2.5 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                            nodeCategory === 'all'
                              ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                              : 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                          }`}
                        >
                          全部
                        </button>
                        {NODE_MODULE_CATEGORIES.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => setNodeCategory(cat.id)}
                            className={`rounded-full px-2.5 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                              nodeCategory === cat.id
                                ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                                : 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                            }`}
                          >
                            {cat.shortLabel}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-1.5">
                        {nodeModules
                          .filter((m) => {
                            if (nodeCategory !== 'all' && m.category !== nodeCategory) {
                              return false;
                            }
                            if (!nodeSearch.trim()) return true;
                            const q = nodeSearch.trim().toLowerCase();
                            return (
                              m.name.toLowerCase().includes(q) ||
                              m.subtitle.toLowerCase().includes(q) ||
                              m.description.toLowerCase().includes(q) ||
                              m.badge.toLowerCase().includes(q)
                            );
                          })
                          .map((mod) => {
                            const busy = addingModuleKey === mod.key;
                            return (
                              <div
                                key={mod.key}
                                draggable
                                onDragStart={(e) => handleModuleDragStart(e, mod)}
                                className="group rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface)] cursor-grab active:cursor-grabbing"
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="truncate font-medium text-[var(--ef-ink)]">
                                          {mod.name}
                                        </span>
                                        <span className="shrink-0 font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                                          {mod.badge}
                                        </span>
                                      </div>
                                      <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
                                        {mod.subtitle}
                                      </div>
                                    </div>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-0.5">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setEditingNodeModule(mod);
                                      }}
                                      title="编辑模块"
                                      className="hidden h-6 w-6 items-center justify-center rounded-md text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)] group-hover:flex"
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void deleteNodeModule(mod.key);
                                      }}
                                      title="删除模块"
                                      className="hidden h-6 w-6 items-center justify-center rounded-md text-[var(--ef-ink-muted)] hover:bg-[#DC2626]/10 hover:text-[#DC2626] group-hover:flex"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      title={`添加「${mod.name}」到画布`}
                                      onClick={() => void handleAddBuiltInModule(mod)}
                                      className="flex h-6 w-6 items-center justify-center rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-primary)] hover:text-[var(--ef-primary-ink)] hover:border-transparent disabled:opacity-50"
                                    >
                                      {busy ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Plus className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    </>
                  ) : (
                    <div className="space-y-2">
                      {BUILTIN_WORKFLOW_BLUEPRINTS.map((bp) => {
                        const busy = applyingBlueprintId === bp.id;
                        return (
                          <div
                            key={bp.id}
                            className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate font-medium text-[var(--ef-ink)]">
                                {bp.name}
                              </span>
                              <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                                {bp.badge}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleApplyBlueprint(bp.id, 'replace')}
                                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                              >
                                {busy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Workflow className="h-3 w-3" />
                                )}
                                替换
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleApplyBlueprint(bp.id, 'append')}
                                className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:text-[var(--ef-ink)] disabled:opacity-50"
                              >
                                <Plus className="h-3 w-3" />
                                追加
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {leftDockTab === 'assets' && (
                <>
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      商品货源原图
                    </div>
                    <div className="aspect-square overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
                      <SafeImage
                        src={activeSku.cutout_image_url || activeSku.source_images[0]}
                        alt={activeSku.product_name}
                      />
                    </div>
                  </div>
                  {activeBrand && activeBrand.moodboard_urls.length > 0 && (
                    <div>
                      <div className="mb-1.5 text-[11px] font-medium text-[var(--ef-ink-muted)]">
                        品牌情绪板
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {activeBrand.moodboard_urls.map((url, idx) => (
                          <div
                            key={`${activeBrand.id}_dock_${idx}`}
                            className="aspect-square overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]"
                          >
                            <SafeImage src={url} alt={`情绪板 ${idx + 1}`} />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {leftDockTab === 'workflows' && (
                <div className="space-y-2.5">
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[var(--ef-ink)]">当前渲染引擎</span>
                      <span className="font-mono-tabular text-[10px] font-semibold text-[var(--ef-accent)]">
                        {engineConfig.execution_engine === 'comfyui_api'
                          ? 'ComfyUI API'
                          : '云端引擎'}
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {engineConfig.execution_engine === 'comfyui_api'
                        ? engineConfig.server_url
                        : `${engineConfig.default_image_model}`}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEngineDrawerOpen(true)}
                      className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                    >
                      <Server className="h-3 w-3" />
                      配置 ComfyUI 与模型
                    </button>
                  </div>

                  {engineConfig.workflows.map((wf) => (
                    <div
                      key={wf.workflow_key}
                      className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-medium text-[var(--ef-ink)]">
                          {wf.name}
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {wf.mode === 'video' ? '视频' : '生图'}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                        <span>{wf.workflow_key}</span>
                        {wf.custom_json && (
                          <span className="text-[#16A34A]">自定义 JSON</span>
                        )}
                      </div>
                      <div className="mt-1 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        {wf.default_model}
                      </div>
                      <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        {wf.width}×{wf.height} · {wf.steps} steps · CFG {wf.cfg}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {leftDockTab === 'skus' &&
                skus.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedSkuId(s.id)}
                    className={`flex w-full items-center gap-2.5 rounded-xl border p-2 text-left transition-colors ${
                      s.id === activeSku.id
                        ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] hover:border-[var(--ef-border-strong)]'
                    }`}
                  >
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-[var(--ef-border)]">
                      <SafeImage
                        src={s.cutout_image_url || s.source_images[0]}
                        alt={s.product_name}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-mono-tabular text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                        {s.sku_code}
                      </div>
                      <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                        {s.product_name}
                      </div>
                    </div>
                  </button>
                ))}
            </div>
            </aside>
          )}
        </>
      )}

      {/* Bottom Floating Panels + Monochrome Command Dock */}
      <div className="pointer-events-none absolute inset-x-0 bottom-2 z-20 flex flex-col items-center gap-2 px-2 sm:bottom-4 sm:px-4">
        {/* Socratic Multi-Turn Workflow Architect Panel */}
        {isNlBuilderOpen && (
          <WorkflowArchitectModal
            sku={activeSku}
            onCommitted={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setTimeout(() => {
                void fitView({ ...CANVAS_FIT_VIEW_OPTIONS, duration: 320 });
              }, 140);
            }}
            onClose={() => setIsNlBuilderOpen(false)}
          />
        )}

        {workflowValidationOpen && workflowValidation && (
          <section
            aria-label="工作流发布校验"
            className="pointer-events-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${
                    workflowValidation.valid ? 'bg-[#16A34A]' : 'bg-[#DC2626]'
                  }`}
                />
                <span className="text-xs font-semibold text-[var(--ef-ink)]">
                  {workflowValidation.valid ? '工作流校验通过' : '工作流发布校验'}
                </span>
                <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  {workflowValidation.issues.filter(
                    (issue) => issue.severity === 'error'
                  ).length}{' '}
                  错误 ·{' '}
                  {workflowValidation.issues.filter(
                    (issue) => issue.severity === 'warning'
                  ).length}{' '}
                  提示
                </span>
              </div>
              <button
                type="button"
                onClick={() => setWorkflowValidationOpen(false)}
                aria-label="关闭发布校验"
                className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {workflowValidation.issues.length > 0 ? (
              <div className="max-h-52 overflow-y-auto p-2">
                {workflowValidation.issues.map((issue, index) => (
                  <button
                    key={`${issue.code}-${issue.node_id || issue.edge_id || index}`}
                    type="button"
                    disabled={!issue.node_id}
                    onClick={() => {
                      if (issue.node_id) selectNodeHandler(issue.node_id);
                    }}
                    className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-[var(--ef-surface-subtle)] disabled:cursor-default"
                  >
                    <span
                      className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                        issue.severity === 'error'
                          ? 'bg-[#DC2626]'
                          : 'bg-[#2563EB]'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block text-[11px] ${
                          issue.severity === 'error'
                            ? 'text-[#DC2626]'
                            : 'text-[var(--ef-ink)]'
                        }`}
                      >
                        {issue.message}
                      </span>
                      <span className="mt-0.5 block font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                        {issue.code}
                        {issue.node_id ? ` · ${issue.node_id}` : ''}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-4 py-3.5 text-[11px] text-[#16A34A]">
                节点、端口、数据依赖和生成任务均已通过发布前检查。
              </div>
            )}
          </section>
        )}

        {workflowTraceOpen && (
          <section
            aria-label="工作流运行记录"
            className="pointer-events-auto w-full max-w-3xl overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[var(--ef-border)] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-secondary)]" />
                <span className="text-xs font-semibold text-[var(--ef-ink)]">
                  工作流运行记录
                </span>
                <span className="truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  {workflowTraceMode === 'current'
                    ? `${workflowTrace.filter((entry) => entry.status === 'ok').length}/${
                        workflowTrace.length
                      } 成功 · ${
                        workflowTraceVersion ? `v${workflowTraceVersion}` : '草稿'
                      }`
                    : workflowTraceMode === 'history' ? `${workflowHistory.length} 条记录` : ''}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {workflowTraceMode !== 'httpReceipts' && <button
                  type="button"
                  disabled={workflowHistoryLoading}
                  onClick={() => void loadWorkflowHistory()}
                  title="刷新运行历史"
                  className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-40"
                >
                  <RotateCcw
                    className={`h-3.5 w-3.5 ${
                      workflowHistoryLoading ? 'animate-spin' : ''
                    }`}
                  />
                </button>}
                <button
                  type="button"
                  onClick={() => setWorkflowTraceOpen(false)}
                  aria-label="关闭运行记录"
                  className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex border-b border-[var(--ef-border)] px-2 pt-1">
              <button
                type="button"
                aria-pressed={workflowTraceMode === 'current'}
                onClick={() => setWorkflowTraceMode('current')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-[11px] font-medium transition-colors ${
                  workflowTraceMode === 'current'
                    ? 'border-[var(--ef-ink)] text-[var(--ef-ink)]'
                    : 'border-transparent text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <Zap className="h-3 w-3" />
                本次运行
              </button>
              <button
                type="button"
                aria-pressed={workflowTraceMode === 'history'}
                onClick={() => setWorkflowTraceMode('history')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-[11px] font-medium transition-colors ${
                  workflowTraceMode === 'history'
                    ? 'border-[var(--ef-ink)] text-[var(--ef-ink)]'
                    : 'border-transparent text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <History className="h-3 w-3" />
                历史运行
                {workflowHistory.length > 0 && (
                  <span className="rounded-full bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 font-mono-tabular text-[9px] text-[var(--ef-ink-secondary)]">
                    {workflowHistory.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-pressed={workflowTraceMode === 'httpReceipts'}
                onClick={() => setWorkflowTraceMode('httpReceipts')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-[11px] font-medium transition-colors ${
                  workflowTraceMode === 'httpReceipts'
                    ? 'border-[var(--ef-ink)] text-[var(--ef-ink)]'
                    : 'border-transparent text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <FileText className="h-3 w-3" aria-hidden="true" />
                HTTP 回执
              </button>
            </div>

            {workflowTraceMode === 'httpReceipts' ? (
              <WorkflowHttpReceipts key={scope} skuId={activeSku.id} onShowRun={(id) => void showReceiptRun(id)} />
            ) : workflowTraceMode === 'current' ? (
              workflowTrace.length > 0 ? (
                <WorkflowTraceList
                  entries={workflowTrace}
                  onSelect={selectTraceNode}
                />
              ) : (
                <div className="px-4 py-8 text-center text-[11px] text-[var(--ef-ink-muted)]">
                  暂无运行轨迹
                </div>
              )
            ) : (
              <div className="grid min-h-48 grid-cols-1 sm:grid-cols-[220px_minmax(0,1fr)]">
                <div className="max-h-52 overflow-y-auto border-b border-[var(--ef-border)] p-1.5 sm:max-h-64 sm:border-b-0 sm:border-r">
                  {workflowHistoryLoading && workflowHistory.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 px-3 py-8 text-[10px] text-[var(--ef-ink-muted)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      加载中
                    </div>
                  ) : workflowHistory.length === 0 ? (
                    <div className="px-3 py-8 text-center text-[10px] text-[var(--ef-ink-muted)]">
                      暂无持久化运行记录
                    </div>
                  ) : (
                    workflowHistory.map((run) => {
                      const active = selectedWorkflowRun?.id === run.id;
                      return (
                        <button
                          key={run.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedWorkflowRunId(run.id)}
                          className={`mb-1 w-full rounded-lg border px-2.5 py-2 text-left transition-colors ${
                            active
                              ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                              : 'border-transparent hover:bg-[var(--ef-surface-subtle)]'
                          }`}
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[10px] font-medium text-[var(--ef-ink)]">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  run.status === 'COMPLETED'
                                    ? 'bg-[#16A34A]'
                                    : run.status === 'FAILED'
                                    ? 'bg-[#DC2626]'
                                    : 'bg-[#2563EB]'
                                }`}
                              />
                              {workflowRunStatusLabel(run.status)}
                            </span>
                            <span className="font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                              {run.execution_source === 'legacy' ? '历史记录' : run.workflow_version
                                ? `v${run.workflow_version}`
                                : '草稿'}
                            </span>
                          </span>
                          <span className="mt-1 flex items-center justify-between gap-2 font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                            <span>{formatWorkflowTimestamp(run.started_at)}</span>
                            <span>{formatWorkflowDuration(workflowRunDurationMs(run))}</span>
                          </span>
                          <span className="mt-1 block text-[9px] text-[var(--ef-ink-muted)]">
                            {run.success_count}/{run.node_count} 成功
                            {run.error_count > 0 ? ` · ${run.error_count} 失败` : ''}
                            {run.skipped_count > 0
                              ? ` · ${run.skipped_count} 跳过`
                              : ''}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
                <div className="min-w-0">
                  {selectedWorkflowRun ? (
                    <>
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--ef-border)] px-3 py-2">
                        <div className="min-w-0">
                          <div className="truncate text-[10px] font-medium text-[var(--ef-ink)]">
                            {workflowRunStatusLabel(selectedWorkflowRun.status)} ·{' '}
                            {selectedWorkflowRun.execution_source === 'legacy' ? '历史运行' : selectedWorkflowRun.workflow_version
                              ? `工作流 v${selectedWorkflowRun.workflow_version}`
                              : '草稿运行'}
                          </div>
                          <div className="mt-0.5 truncate font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                            {formatWorkflowTimestamp(selectedWorkflowRun.started_at)}
                            {' → '}
                            {formatWorkflowTimestamp(selectedWorkflowRun.finished_at)}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {selectedRunResumeInfo.canResume && (
                            <button
                              type="button"
                              disabled={runningFlow}
                              onClick={() =>
                                void handleRunWorkflowGraph(
                                  selectedWorkflowRun
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--ef-primary)] px-2.5 py-1 text-[10px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-40"
                              title={`跳过 ${selectedRunResumeInfo.completedNodeIds.length} 个已完成节点`}
                            >
                              <Play className="h-2.5 w-2.5" />
                              断点续跑
                            </button>
                          )}
                          <span className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[9px] text-[var(--ef-ink-secondary)]">
                            {selectedWorkflowRun.success_count}/
                            {selectedWorkflowRun.node_count}
                          </span>
                        </div>
                      </div>
                      {displayedWorkflowTrace.length > 0 ? (
                        <WorkflowTraceList
                          entries={displayedWorkflowTrace}
                          onSelect={selectTraceNode}
                        />
                      ) : (
                        <div className="px-4 py-8 text-center text-[10px] text-[var(--ef-ink-muted)]">
                          暂无节点轨迹
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="px-4 py-8 text-center text-[10px] text-[var(--ef-ink-muted)]">
                      选择左侧记录查看轨迹
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        {/* TapNow Dry-Run Pre-Flight Execution Plan Ribbon */}
        {dryRunPlan && (
          <section
            data-testid="dry-run-preview-banner"
            aria-label="手动预演执行顺序与消耗预估"
            className="pointer-events-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-float)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--ef-accent)]" />
                <span className="font-semibold text-[var(--ef-ink)]">
                  手动预演
                </span>
                <span
                  data-testid="dry-run-compute-split"
                  className="inline-flex items-center gap-1.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]"
                >
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 font-medium">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                    {computeBadge.localTag}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 font-medium">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#2563EB]" />
                    {computeBadge.cloudTag}
                  </span>
                </span>
                <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  {dryRunPlan.order.length} 节点 · ~{dryRunPlan.totalCredits}分/{dryRunPlan.totalSeconds}s
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setDryRunMode('auto_execute');
                    setDryRunPlan(null);
                    void handleRunWorkflowGraph(undefined, 'draft', true);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--ef-primary)] px-3 py-1 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                >
                  <Zap className="h-3 w-3" />
                  立即执行
                </button>
                <button
                  type="button"
                  aria-label="关闭手动预演预览"
                  onClick={() => setDryRunPlan(null)}
                  className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto px-3.5 py-2">
              {dryRunPlan.order.map((nid, idx) => {
                const info = dryRunPlan.perNode[nid];
                if (!info) return null;
                return (
                  <button
                    key={nid}
                    type="button"
                    onClick={() => selectNodeHandler(nid)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ef-ink)] transition-colors hover:border-[var(--ef-accent)]"
                  >
                    <span className="rounded bg-[var(--ef-primary)] px-1 font-mono-tabular text-[10px] font-bold text-[var(--ef-primary-ink)]">
                      #{info.step}
                    </span>
                    <span className="max-w-[120px] truncate font-medium">
                      {info.label}
                    </span>
                    <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {info.credits}分/{info.seconds}s
                    </span>
                    {idx < dryRunPlan.order.length - 1 && (
                      <span className="text-[var(--ef-ink-muted)]" aria-hidden="true">
                        →
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Hidden JSON import file picker */}
        <input
          ref={importJsonInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportCanvasJson(file);
            e.target.value = '';
          }}
        />

        {/* Sleek Monochrome Floating Command Dock (DAG Canvas Only — 6 Primary Actions + More) */}
        {canvasViewMode === 'canvas' && (
        <div className="pointer-events-auto relative max-w-full">
          {moreMenuOpen && (
            <div
              data-testid="canvas-more-actions-menu"
              className="absolute bottom-full right-0 mb-2 w-52 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-1.5 shadow-[var(--ef-shadow-float)]"
            >
              <button
                type="button"
                data-testid="toggle-autolink-composer"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleOpenAutoLinkComposer();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              >
                <AtSign className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                AutoLink @ 提示词编排
              </button>
              <button
                type="button"
                data-testid="save-as-template-btn"
                disabled={savingTemplate || nodes.length === 0}
                onClick={() => {
                  setMoreMenuOpen(false);
                  void handleSaveAsTemplate();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-40"
              >
                <BookmarkPlus className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                存为流程模板
              </button>
              <button
                type="button"
                disabled={planning}
                onClick={async () => {
                  setMoreMenuOpen(false);
                  setPlanning(true);
                  try {
                    await runVlmPlan(
                      activeSku.id,
                      true,
                      activeSku.production_mode || 'image_and_video'
                    );
                  } finally {
                    setPlanning(false);
                  }
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                {activeSku.production_mode === 'video_only'
                  ? 'VLM 策划生视频'
                  : 'AI 策划出图'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  void triggerVideos(activeSku.id);
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              >
                <Play className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                批量生成视频
              </button>
              {selectedNode?.type === 'renderNode' &&
                inspectorTask?.output_url &&
                !(
                  inspectorTask.task_type === 'video' &&
                  /\.(mp4|webm|mov|m4v)(\?|$)/i.test(inspectorTask.output_url)
                ) && (
                  <button
                    type="button"
                    data-testid="dock-render-grid-slice-btn"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleOpenGridSliceForTask(inspectorTask.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--ef-accent)] hover:bg-[var(--ef-accent-tint)]"
                  >
                    <Grid3X3 className="h-3.5 w-3.5" />
                    九宫格切分
                  </button>
                )}
              <div className="my-1 h-[1px] bg-[var(--ef-border)]" />
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  importJsonInputRef.current?.click();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              >
                <Upload className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                导入画布 JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleExportCanvasJson();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              >
                <FileJson className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                导出画布 JSON
              </button>
              <button
                type="button"
                disabled={nodes.length === 0 && edges.length === 0}
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleClearCanvas();
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[#DC2626] hover:bg-[#DC2626]/10 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空画布
              </button>
            </div>
          )}

          <FloatingActionPill
            ariaLabel="画布快捷操作栏"
            nowrap
            className="px-2 py-1.5 sm:flex-wrap sm:overflow-visible"
          >
            <button
              type="button"
              onClick={() => {
                setLeftDockTab('nodes');
                setNodeLibSubTab('modules');
              }}
              title="节点模块库"
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                leftDockTab === 'nodes'
                  ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              节点库
            </button>

            <button
              type="button"
              onClick={() => setIsNlBuilderOpen((v) => !v)}
              title="AI 对话建流"
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                isNlBuilderOpen
                  ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] font-semibold'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              AI 建流
            </button>

            <span className="mx-0.5 h-4 w-[1px] bg-[var(--ef-border)]" aria-hidden="true" />

            <button
              type="button"
              disabled={past.length === 0}
              onClick={handleUndo}
              title="撤销 (Ctrl/Cmd + Z)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={future.length === 0}
              onClick={handleRedo}
              title="重做 (Ctrl/Cmd + Shift + Z)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={nodes.length === 0}
              onClick={handleAutoArrange}
              title="自动整理对齐画布节点"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>

            <span className="mx-0.5 h-4 w-[1px] bg-[var(--ef-border)]" aria-hidden="true" />

            <button
              type="button"
              disabled={runningFlow || dryRunRunning}
              onClick={() => void handleRunWorkflowGraph()}
              title={
                dryRunMode === 'manual_preview'
                  ? '手动预演'
                  : '运行工作流'
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                dryRunMode === 'manual_preview'
                  ? 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                  : 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]'
              }`}
            >
              {runningFlow || dryRunRunning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : dryRunMode === 'manual_preview' ? (
                <ShieldCheck className="h-3.5 w-3.5" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              {dryRunMode === 'manual_preview' ? '手动预演' : '运行'}
            </button>

            {activeSku.workflow_has_published_inputs && (
              <button
                type="button"
                disabled={runningFlow}
                onClick={() => void handleRunWorkflowGraph(undefined, 'published')}
                className="rounded-full border border-[var(--ef-border)] px-3 py-1 text-xs text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
              >
                运行发布版
              </button>
            )}

            {runningFlow && (
              <button
                type="button"
                disabled={cancellingFlow}
                onClick={() => void handleCancelWorkflowGraph()}
                title="停止运行"
                className="inline-flex items-center gap-1 rounded-full border border-[#DC2626]/30 bg-[#DC2626]/10 px-2.5 py-1 text-xs font-medium text-[#DC2626] whitespace-nowrap shrink-0 transition-colors hover:bg-[#DC2626]/15 disabled:opacity-50"
              >
                {cancellingFlow ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Square className="h-3 w-3 fill-current" />
                )}
                {cancellingFlow ? '取消中' : '取消运行'}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (!workflowTraceOpen && workflowTrace.length === 0) {
                  setWorkflowTraceMode('history');
                }
                setWorkflowTraceOpen((value) => !value);
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                workflowTraceOpen
                  ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
              title="运行记录"
            >
              <Activity className="h-3.5 w-3.5" />
              运行记录
              {workflowTrace.length > 0 && (
                <span className="font-mono-tabular text-[10px] text-[#16A34A]">
                  {workflowTrace.filter((entry) => entry.status === 'ok').length}/
                  {workflowTrace.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handlePersistCanvas()}
              title="保存画布"
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-[var(--ef-ink-secondary)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <Save className="h-3.5 w-3.5" />
              保存
            </button>

            <button
              type="button"
              data-testid="canvas-more-actions-btn"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="更多画布操作"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                moreMenuOpen
                  ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </FloatingActionPill>
        </div>
        )}
      </div>

      {/* Right Floating Advanced Node Inspector (opened on demand via "高级" or Edge click) */}
      {(selectedEdge || (selectedNode && inspectorOpen)) && (
        <CanvasInspectorPanel
          sku={activeSku}
          selectedNode={selectedNode}
          selectedEdge={selectedEdge}
          allNodes={nodes}
          allEdges={edges}
          inspectorTask={inspectorTask}
          initialTab={inspectorInitialTab}
          onClose={() => {
            setInspectorOpen(false);
            setSelectedEdgeId(null);
          }}
          onUpdateNodeData={updateNodeDataHandler}
          onPersistNow={() => void persistCurrentCanvas(true)}
          onDuplicateNode={(nid) => void handleDuplicateNode(nid)}
          onDeleteNode={(nid) => void handleDeleteNode(nid)}
          onCommentNode={handleCommentNode}
          onExecuteNode={(nid) => void handleExecuteSingleNode(nid)}
          onUpdateEdge={handleUpdateEdge}
          onReverseEdge={handleReverseEdge}
          onDeleteEdge={handleDeleteEdge}
          insertableModules={insertableModules}
          onInsertNodeOnEdge={handleInsertModuleOnEdge}
        />
      )}

      {/* Right Floating TapNow Cinema Optics & 3D Lighting Panel (guaranteed zero overlap with Dry-Run banner & bottom dock) */}
      {opticsPanelOpen && (
        <div
          className={`pointer-events-none absolute right-4 top-[4.5rem] z-30 flex w-[332px] max-w-[calc(100vw-24px)] flex-col ${
            dryRunPlan || workflowValidationOpen || workflowTraceOpen || isNlBuilderOpen
              ? 'bottom-[13.5rem]'
              : 'bottom-[5.5rem]'
          }`}
        >
          <CinemaOpticsPanel
            targetNodeLabel={opticsTargetLabel}
            onInjectPrompt={(compiledPrompt, opticsSummary) =>
              void handleInjectCinemaOptics(compiledPrompt, opticsSummary)
            }
            onClose={() => setOpticsPanelOpen(false)}
            className="pointer-events-auto max-h-full w-full"
          />
        </div>
      )}

      {/* Right Floating AutoLink @ Quick Prompt Composer (overflow-visible so @ mention popover never clips above footer) */}
      {autoLinkComposerOpen && !opticsPanelOpen && (
        <section
          data-testid="canvas-autolink-composer"
          aria-label="画布 AutoLink @ 智能提示词面板"
          className="pointer-events-auto absolute right-4 top-[4.5rem] z-30 flex w-[348px] max-w-[calc(100vw-24px)] flex-col overflow-visible rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        >
          <div className="flex items-center justify-between gap-2 rounded-t-2xl border-b border-[var(--ef-border)] px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
                <AtSign className="h-3.5 w-3.5 text-[var(--ef-accent)]" />
                AutoLink @
              </div>
              <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
                {opticsTargetLabel || '首个生成节点'}
              </div>
            </div>
            <button
              type="button"
              aria-label="关闭 AutoLink 面板"
              onClick={() => setAutoLinkComposerOpen(false)}
              className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="space-y-2.5 overflow-visible p-3.5">
            <AutoLinkPromptInput
              value={autoLinkDraft}
              onChange={setAutoLinkDraft}
              rows={4}
              skuCode={activeSku.sku_code}
              brandName={activeBrand?.name}
              ariaLabel="画布 AutoLink 提示词输入"
            />
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[10px]">
              <span className="text-[var(--ef-ink-muted)]">算力</span>
              <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
                {computeBadge.shortLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 rounded-b-2xl border-t border-[var(--ef-border)] px-3.5 py-2.5">
            <button
              type="button"
              onClick={() => setAutoLinkComposerOpen(false)}
              className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="canvas-autolink-apply-btn"
              disabled={!autoLinkDraft.trim()}
              onClick={() => void handleApplyAutoLinkDraft()}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--ef-primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5" />
              写入节点
            </button>
          </div>
        </section>
      )}

      {/* Right Floating Lovart / Jaaz ChatCanvas Design Agent & Checkup Panel */}
      {isAgentPanelOpen && !selectedEdge && !inspectorOpen && !opticsPanelOpen && !autoLinkComposerOpen && (
        <CanvasAgentPanel
          sku={activeSku}
          onSelectTask={selectTaskHandler}
          onClose={() => setIsAgentPanelOpen(false)}
        />
      )}

      {/* RenderNode Quick Grid-Slice Modal (2x2 / 3x3 / 4x4) */}
      {gridSliceTarget && (
        <GridSliceModal
          open={Boolean(gridSliceTarget)}
          imageUrl={gridSliceTarget.imageUrl}
          busy={slicingGrid}
          onClose={() => {
            if (!slicingGrid) setGridSliceTarget(null);
          }}
          onConfirmSlice={async (rows, cols, rowSplits, colSplits, autoTrim) => {
            setSlicingGrid(true);
            try {
              const result = await sliceGridImage({
                image_url: gridSliceTarget.imageUrl,
                rows,
                cols,
                sku_id: activeSku.id,
                save_to_folder: 'output',
                row_splits: rowSplits,
                col_splits: colSplits,
                auto_trim_borders: autoTrim,
              });
              await refreshSkus([activeSku.id]);
              invalidateMediaReviews([activeSku.id]);
              setNotice({
                type: 'info',
                text: `「${gridSliceTarget.title}」宫格切分完成（${result.rows}×${result.cols}${
                  result.auto_trim_borders ? ' · 已自动裁黑边' : ''
                }）：已生成 ${result.total} 张独立单图并回写 SKU 目录`,
              });
            } catch (error) {
              setNotice({
                type: 'error',
                text: error instanceof Error ? error.message : '九宫格切分失败',
              });
            } finally {
              setSlicingGrid(false);
            }
          }}
        />
      )}

      {/* Custom Node Module Create / Edit Modal */}
      {editingNodeModule && (
        <NodeModuleEditorModal
          initial={editingNodeModule === 'new' ? null : editingNodeModule}
          onSave={async (data, existingKey) => {
            if (existingKey) {
              await updateNodeModule(existingKey, data);
            } else {
              await createNodeModule(data);
            }
          }}
          onClose={() => setEditingNodeModule(null)}
        />
      )}

      {/* Group Template Modal (Create New Template / Update Historical Template) */}
      {groupTemplateModalGroupId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm">
          <div
            data-testid="group-template-modal"
            className="w-full max-w-md rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-5 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ef-ink)]">
                <BookmarkPlus className="h-4 w-4 text-[#2563EB]" />
                节点组存为复用模板
              </div>
              <button
                type="button"
                onClick={() => setGroupTemplateModalGroupId(null)}
                className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1">
              <button
                type="button"
                data-testid="group-template-tab-create"
                onClick={() => setGroupTemplateTab('create')}
                className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                  groupTemplateTab === 'create'
                    ? 'bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-sm'
                    : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                }`}
              >
                创建新模板
              </button>
              <button
                type="button"
                data-testid="group-template-tab-update"
                onClick={() => setGroupTemplateTab('update')}
                className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                  groupTemplateTab === 'update'
                    ? 'bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-sm'
                    : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                }`}
              >
                更新历史模板
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  模板名称
                </label>
                <input
                  type="text"
                  value={groupTemplateName}
                  onChange={(e) => setGroupTemplateName(e.target.value)}
                  placeholder="例如：主图精修流水线 Stage 1"
                  className="w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                />
              </div>

              {groupTemplateTab === 'update' && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    选择要覆盖更新的历史模板
                  </label>
                  <select
                    value={groupTemplateTargetSkillId}
                    onChange={(e) => setGroupTemplateTargetSkillId(e.target.value)}
                    className="w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                  >
                    {skills.length === 0 ? (
                      <option value="">暂无历史模板（将自动新建）</option>
                    ) : (
                      skills.map((sk) => (
                        <option key={sk.id} value={sk.id}>
                          {sk.name} · v{sk.version}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setGroupTemplateModalGroupId(null)}
                className="rounded-full border border-[var(--ef-border)] px-3.5 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="group-template-save-btn"
                disabled={savingTemplate}
                onClick={() => void handleSaveGroupTemplate()}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--ef-primary)] px-4 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
              >
                {savingTemplate ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                {groupTemplateTab === 'update' ? '确认更新' : '创建模板'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function NodeCanvasView() {
  return (
    <ReactFlowProvider>
      <NodeCanvasInner />
    </ReactFlowProvider>
  );
}
