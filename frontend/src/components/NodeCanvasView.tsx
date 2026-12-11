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
  ArrowLeft,
  Blocks,
  BookmarkPlus,
  Bot,
  Check,
  Clapperboard,
  Clock,
  CloudUpload,
  Eye,
  EyeOff,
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
  CopyStyleKey,
  NodeModuleCategory,
  NodeModuleDefinition,
  OAuthProviderId,
  RenderTask,
  SupportedLanguageCode,
  WorkflowRun,
  WorkflowValidationResult,
} from '../types/workbench';
import { CinemaOpticsPanel } from './Canvas/CinemaOpticsPanel';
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
  handlesAreCompatible,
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
};

const MAX_HISTORY = 40;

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
  brandNode: '品牌基因',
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

function NodeCanvasInner() {
  const {
    skus,
    brands,
    tasks,
    comments,
    nodeModules,
    engineConfig,
    selectedSkuId,
    currentWorkspaceId,
    setSelectedSkuId,
    setActiveView,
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
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [isAgentPanelOpen, setIsAgentPanelOpen] = useState(false);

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
        void fitView({ padding: 0.14, duration: 260 });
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

    const entries = new Map(trace.map((entry) => [entry.nodeId, entry]));
    const outputs = run.checkpoint?.outputs as Record<string, unknown> | undefined;
    setNodes((current) => current.map((node) => {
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
            text: run.checkpoint?.uncertain_http_node_id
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
          text: `手动预演发现 ${errorCount} 项拓扑错误，未触发扣费，请修复后再执行`,
        });
      } else {
        setWorkflowValidationOpen(false);
        setNotice({
          type: 'info',
          text: `手动预演模式已就绪：全图 ${currentNodes.length} 节点校验通过，未触发扣费，确认后切换自动执行或点击单节点运行`,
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
        description: `封装自画布 ${activeSku.sku_code}（${snapshot.nodes.length} 节点 / ${snapshot.edges.length} 连线），可在团队流程模板与技能库复用。`,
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

  const attachNodeCallbacks = useCallback(
    (node: Node<CustomNodeData>): Node<CustomNodeData> => ({
      ...node,
      data: {
        ...node.data,
        nodeType: node.type,
        inspectorOpen: inspectorOpen || opticsPanelOpen,
        isSelected: !opticsPanelOpen && node.id === selectedNodeId,
        commentCount: commentCountByNode[node.id] || 0,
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
      },
    }),
    [
      inspectorOpen,
      opticsPanelOpen,
      selectedNodeId,
      commentCountByNode,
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
      const stroke = isActive
        ? '#E5A93C'
        : e.strokeColor || defaultEdgeColor(e.sourceHandle);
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

    setNodes(hydratedNodes);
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
            stroke: isActive
              ? '#E5A93C'
              : userStroke || defaultEdgeColor(e.sourceHandle),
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
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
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
    return handlesAreCompatible(
      connection.sourceHandle,
      connection.targetHandle,
    );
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
              void fitView({ padding: 0.16, duration: 260 });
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
            style: { stroke: '#E5A93C' },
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
            style: { stroke: '#E5A93C' },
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
          void fitView({ padding: 0.16, duration: 240 });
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
            void fitView({ padding: 0.16, duration: 300 });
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
        void fitView({ padding: 0.16, duration: 240 });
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
    setNotice({ type: 'info', text: '已清空画布（支持 Ctrl/Cmd + Z 撤销）' });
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
          void fitView({ padding: 0.16, duration: 280 });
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
      <div className="flex h-full items-center justify-center bg-[#090A0D] text-sm text-[#8B92A1]">
        暂无 SKU 工程，请先在批量矩阵新建 SKU。
      </div>
    );
  }

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[#090A0D]">
      {/* Infinite TapNow React Flow Canvas OR Wire-Free Agent Storyboard OR Structured Storyboard Table */}
      {canvasViewMode === 'canvas' ? (
        <div
          className="h-full w-full"
          onDragOver={handleCanvasDragOver}
          onDrop={handleCanvasDrop}
        >
          <ReactFlow
            nodes={nodes}
            edges={renderedEdges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onBeforeDelete={handleBeforeDelete}
            onNodeDragStart={handleNodeDragStart}
            onNodeDragStop={handleNodeDragStop}
            onNodeClick={(_, node) => {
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
            fitView
            fitViewOptions={{ padding: 0.24 }}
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
              className="hidden sm:flex"
              style={{ marginBottom: 16, marginLeft: 12 }}
            />
            <MiniMap
              position="bottom-right"
              className="hidden lg:block"
              style={{ width: 148, height: 92, marginBottom: 80, marginRight: 12 }}
              nodeColor={(n) => {
                if (n.type === 'plannerNode' || n.type === 'llmNode') return '#E5A93C';
                if (n.type === 'translateNode' || n.type === 'conditionNode') return '#F59E0B';
                if (n.type === 'brandNode') return '#D97706';
                if (n.type === 'promptNode' || n.type === 'codeNode') return '#A78BFA';
                if (n.type === 'triggerNode') return '#22C55E';
                if (
                  n.type === 'exportNode' ||
                  n.type === 'sourceNode' ||
                  n.type === 'httpNode' ||
                  n.type === 'mergeNode'
                ) {
                  return '#38BDF8';
                }
                return '#2A303E';
              }}
            />
          </ReactFlow>

          {nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
              <div className="pointer-events-auto flex flex-col items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#13151C]/92 px-6 py-5 text-center backdrop-blur-md shadow-[0_18px_48px_rgba(0,0,0,0.45)]">
                <div className="text-sm font-medium text-[#F3F4F6]">画布为空</div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsNlBuilderOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 transition-colors hover:bg-[#EEB854]"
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
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.12] bg-[#191C26] px-3.5 py-2 text-xs font-medium text-[#E5E7EB] whitespace-nowrap shrink-0 transition-colors hover:border-white/25"
                  >
                    <Plus className="h-3.5 w-3.5 text-[#E5A93C]" />
                    节点库
                  </button>
                  {past.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUndo}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.1] px-3 py-2 text-xs font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 hover:bg-white/[0.06]"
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
            {/* Wire-Free Agent Storyboard Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-5 py-3.5 shadow-[var(--ef-shadow-card)]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--ef-ink)]">
                    <Clapperboard className="h-4 w-4 text-[#E5A93C]" />
                    Agent 故事板 · 无连线视觉分镜流
                  </span>
                  <span className="rounded-md bg-[var(--ef-accent-tint)] px-2 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--ef-accent)]">
                    {activeSku.sku_code}
                  </span>
                  <span className="rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                    预估 ~{workflowEstimate.credits} 积分 / ~{workflowEstimate.seconds}s
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  按执行拓扑自动排布 {storyboardOrderedNodes.length} 个创作节点，屏蔽复杂连线，选中任意卡片即可一键注入光学布光或跳转精修台。
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsAgentPanelOpen(false);
                    setInspectorOpen(false);
                    setOpticsPanelOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-3 py-1.5 text-xs font-medium text-[var(--ef-accent)] transition-colors hover:bg-[#E5A93C]/20"
                >
                  <Aperture className="h-3.5 w-3.5" />
                  调镜头与布光
                </button>
                <button
                  type="button"
                  onClick={() => setCanvasViewMode('canvas')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:border-[#E5A93C]"
                >
                  <Workflow className="h-3.5 w-3.5 text-[#E5A93C]" />
                  返回 DAG 节点图
                </button>
              </div>
            </div>

            {storyboardOrderedNodes.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] py-16 text-center">
                <p className="text-sm font-medium text-[var(--ef-ink)]">当前工程尚无工作流节点</p>
                <button
                  type="button"
                  onClick={() => setIsNlBuilderOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111827]"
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
                  const promptSnippet =
                    linkedTask?.prompt_payload.positive_prompt ||
                    node.data.promptText ||
                    node.data.systemPrompt ||
                    node.data.codeBody ||
                    (node.type === 'sourceNode'
                      ? `主商品：${activeSku.product_name}（${activeSku.source_images.length} 张货源图）`
                      : node.type === 'brandNode'
                      ? `${activeBrand?.name || 'BrandDNA'} · ${activeBrand?.lighting_style || '棚拍柔光'} · ${activeBrand?.camera_lens || '50mm'}`
                      : '点击「切换节点精修」微调参数与上游绑定');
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
                          ? 'border-[#E5A93C] ring-2 ring-[#E5A93C]/30'
                          : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      {/* Card Header */}
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="inline-flex h-5 min-w-[26px] shrink-0 items-center justify-center rounded-md bg-[#E5A93C] px-1.5 font-mono-tabular text-[10px] font-bold text-[#111827]">
                            #{dryStep?.step ?? idx + 1}
                          </span>
                          <span className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                            {nodeTitle}
                          </span>
                        </div>
                        <span className="shrink-0 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                          {typeBadge}
                        </span>
                      </div>

                      {/* Visual Preview Thumbnail */}
                      <div className="relative h-36 w-full overflow-hidden bg-[var(--ef-surface-subtle)]">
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
                                  className="h-8 w-8 rounded-xl border border-black/10 shadow-xs"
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
                              <Film className="h-6 w-6 text-[#6366F1]" />
                            ) : node.type === 'plannerNode' || node.type === 'llmNode' ? (
                              <Sparkles className="h-6 w-6 text-[#E5A93C]" />
                            ) : (
                              <Workflow className="h-6 w-6 opacity-55" />
                            )}
                            <span className="text-[11px]">
                              {linkedTask ? '待渲染或生成中' : typeBadge}
                            </span>
                          </div>
                        )}

                        {/* Estimated Cost & QA Overlay */}
                        <div className="absolute right-2 top-2 flex items-center gap-1">
                          <span className="rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-ink)] shadow-xs">
                            ~{est.credits} 积分 · ~{est.seconds}s
                          </span>
                        </div>
                        {linkedTask?.qa_score != null && (
                          <span
                            data-photo-scrim="true"
                            className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-white"
                          >
                            QA {linkedTask.qa_score.toFixed(1)}
                          </span>
                        )}
                      </div>

                      {/* Badges + Inline Prompt Snippet */}
                      <div className="flex flex-1 flex-col gap-2 p-3">
                        <div className="flex flex-wrap items-center gap-1">
                          {modelBadge && (
                            <span className="max-w-full truncate rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                              {modelBadge}
                            </span>
                          )}
                          {opticsBadge && (
                            <span className="max-w-full truncate rounded-md border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ef-accent)]">
                              {opticsBadge}
                            </span>
                          )}
                        </div>
                        <p className="line-clamp-3 flex-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                          {promptSnippet}
                        </p>

                        {/* Card Footer Actions */}
                        <div
                          className="flex items-center gap-1.5 pt-1"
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
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:border-[#E5A93C]"
                          >
                            <SlidersHorizontal className="h-3 w-3 text-[#E5A93C]" />
                            切换节点精修
                          </button>
                          {linkedTask?.output_url ? (
                            <button
                              type="button"
                              onClick={() => openStudioForTask(linkedTask.id)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#E5A93C] px-2.5 py-1.5 text-[11px] font-semibold text-[#111827] transition-colors hover:bg-[#EEB854]"
                            >
                              <Paintbrush className="h-3 w-3" />
                              去精修台
                            </button>
                          ) : linkedTask ? (
                            <button
                              type="button"
                              onClick={() => void enqueueTask(linkedTask.id)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#22C55E]/40 bg-[#22C55E]/12 px-2.5 py-1.5 text-[11px] font-medium text-[#22C55E] transition-colors hover:bg-[#22C55E]/20"
                            >
                              <Play className="h-3 w-3" />
                              单节点运行
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleExecuteSingleNode(node.id)}
                              className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                            >
                              <Zap className="h-3 w-3 text-[#E5A93C]" />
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

      {/* TapNow Airy Top Canvas Control Bar */}
      <div className="pointer-events-none absolute inset-x-2 top-2 z-20 flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-1 sm:left-4 sm:right-36 sm:top-3 sm:pb-0">
        {/* Group 1: Back to Matrix + SKU Switcher */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 shadow-[var(--ef-shadow-float)]">
          <button
            type="button"
            onClick={() => setActiveView('matrix')}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-xs font-medium text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            矩阵
          </button>

          <span className="h-3.5 w-[1px] bg-[var(--ef-border-strong)]" aria-hidden="true" />

          <select
            aria-label="切换画布 SKU 工程"
            value={activeSku.id}
            onChange={(e) => setSelectedSkuId(e.target.value)}
            className="max-w-[132px] truncate bg-transparent text-xs font-medium text-[var(--ef-ink)] focus:outline-none sm:max-w-[164px]"
          >
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.sku_code} · {s.product_name}
              </option>
            ))}
          </select>
        </div>

        {/* Group 2: TapNow Dual-Mode Switch (经典 DAG 节点图 ↔ Agent 故事板 + 分镜表) */}
        <div
          role="group"
          aria-label="画布与分镜表视图切换"
          className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-1 shadow-[var(--ef-shadow-float)]"
        >
          <button
            type="button"
            data-testid="mode-dag-btn"
            aria-pressed={canvasViewMode === 'canvas'}
            onClick={() => setCanvasViewMode('canvas')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              canvasViewMode === 'canvas'
                ? 'bg-[#E5A93C] font-semibold text-[#111827]'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Workflow className="h-3.5 w-3.5" />
            经典 DAG 节点图
          </button>
          <button
            type="button"
            data-testid="mode-agent-storyboard-btn"
            aria-pressed={canvasViewMode === 'agent_storyboard'}
            onClick={() => setCanvasViewMode('agent_storyboard')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              canvasViewMode === 'agent_storyboard'
                ? 'bg-[#E5A93C] font-semibold text-[#111827]'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Clapperboard className="h-3.5 w-3.5" />
            Agent 故事板
          </button>
          <button
            type="button"
            aria-pressed={canvasViewMode === 'storyboard'}
            title="分镜剧本表"
            onClick={() => setCanvasViewMode('storyboard')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              canvasViewMode === 'storyboard'
                ? 'bg-[#E5A93C] font-semibold text-[#111827]'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Table2 className="h-3.5 w-3.5" />
            分镜表
          </button>
        </div>

        {/* Group 3: TapNow Dry-Run Safety Valve + Live Estimated Cost Badge */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-1 shadow-[var(--ef-shadow-float)]">
          <button
            type="button"
            data-testid="dry-run-toggle"
            aria-pressed={dryRunMode === 'manual_preview'}
            title={
              dryRunMode === 'manual_preview'
                ? '已开启手动预演安全阀：运行工作流仅校验拓扑与预估消耗，0 扣费'
                : '当前为自动执行模式，点击可切换为手动预演（Dry-Run 0 扣费）'
            }
            onClick={() => {
              const next: DryRunMode =
                dryRunMode === 'manual_preview' ? 'auto_execute' : 'manual_preview';
              setDryRunMode(next);
              if (next === 'auto_execute') {
                setDryRunPlan(null);
              }
            }}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors ${
              dryRunMode === 'manual_preview'
                ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]'
                : 'border-[#22C55E]/40 bg-[#22C55E]/12 text-[#22C55E]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {dryRunMode === 'manual_preview' ? '手动预演 · 0 扣费' : '自动执行'}
          </button>
          <span
            data-testid="workflow-cost-estimate"
            className="whitespace-nowrap px-1.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-secondary)]"
            title={`共 ${workflowEstimate.nodeCount} 个节点实时预估`}
          >
            预估 ~{workflowEstimate.credits} 积分 / ~{workflowEstimate.seconds}s
          </span>
        </div>

        {/* Group 4: TapNow Canvas Tools (Edge Visibility + Cinema Optics + Save as Template) */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-1 shadow-[var(--ef-shadow-float)]">
          {canvasViewMode === 'canvas' && (
            <button
              type="button"
              data-testid="toggle-hide-edges"
              aria-pressed={hideEdges}
              onClick={() => setHideEdges((v) => !v)}
              title={hideEdges ? '恢复显示节点连线' : '暂时隐藏连线以获得清爽画布视野'}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                hideEdges
                  ? 'bg-[var(--ef-accent-tint)] text-[var(--ef-accent)] font-semibold'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              {hideEdges ? (
                <Eye className="h-3.5 w-3.5" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" />
              )}
              {hideEdges ? '显示连线' : '隐藏连线'}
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
                setIsAgentPanelOpen(false);
                setInspectorOpen(false);
                setSelectedEdgeId(null);
                rfSetNodes((nds) =>
                  nds.map((n) => (n.selected ? { ...n, selected: false } : n))
                );
              }
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              opticsPanelOpen
                ? 'bg-[#E5A93C] font-semibold text-[#111827]'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Aperture className="h-3.5 w-3.5" />
            镜头与 3D 布光
          </button>

          <button
            type="button"
            data-testid="save-as-template-btn"
            disabled={savingTemplate || nodes.length === 0}
            onClick={() => void handleSaveAsTemplate()}
            title="将当前画布节点与连线打包保存为可复用流程模板"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-40"
          >
            {savingTemplate ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <BookmarkPlus className="h-3.5 w-3.5 text-[#E5A93C]" />
            )}
            存为流程模板
          </button>
        </div>

        {/* Group 5: Workflow Publish & Validation Strip */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-1 shadow-[var(--ef-shadow-float)]">
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-1 font-mono-tabular text-[10px] ${
              !activeSku.workflow_version
                ? 'text-[#F59E0B]'
                : activeSku.workflow_has_unpublished_changes
                ? 'text-[#F59E0B]'
                : 'text-[#22C55E]'
            }`}
            title={
              activeSku.workflow_published_at
                ? `最近发布于 ${new Date(
                    activeSku.workflow_published_at
                  ).toLocaleString()}`
                : '该工作流尚未发布'
            }
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                !activeSku.workflow_version
                  ? 'bg-[#E5A93C]'
                  : activeSku.workflow_has_unpublished_changes
                  ? 'bg-[#F59E0B]'
                  : 'bg-[#22C55E]'
              }`}
            />
            {!activeSku.workflow_version
              ? '未发布'
              : activeSku.workflow_has_unpublished_changes
              ? `草稿 · v${activeSku.workflow_version}`
              : `已发布 v${activeSku.workflow_version}`}
          </span>
          <button
            type="button"
            disabled={workflowPublishing}
            onClick={() => void handleWorkflowValidation(false)}
            className="rounded-lg px-2 py-1 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-40"
          >
            校验
          </button>
          <button
            type="button"
            disabled={workflowPublishing}
            onClick={() => void handleWorkflowValidation(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#E5A93C] px-2 py-1 text-[11px] font-semibold text-[#111827] hover:bg-[#EEB854] disabled:opacity-45"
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
                className="rounded-lg px-2 py-1 text-[10px] text-[var(--ef-ink-muted)] hover:bg-[#EF4444]/10 hover:text-[#EF4444]"
              >
                放弃修改
              </button>
            )}
        </div>

        {!selectedNode && !selectedEdge && !isAgentPanelOpen && !opticsPanelOpen && (
          <button
            type="button"
            onClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setOpticsPanelOpen(false);
              setIsAgentPanelOpen(true);
            }}
            className="pointer-events-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--ef-accent)] shadow-[var(--ef-shadow-float)] transition-colors hover:bg-[var(--ef-accent-tint)] sm:hidden"
          >
            <Bot className="h-3.5 w-3.5 text-[#E5A93C]" />
            Design Agent
          </button>
        )}
      </div>

      {/* Top-Right Design Agent Trigger (Desktop) */}
      {!selectedNode && !selectedEdge && !isAgentPanelOpen && !opticsPanelOpen && (
        <div className="pointer-events-none absolute right-4 top-3 z-20 hidden items-center gap-2 sm:flex">
          <button
            type="button"
            onClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setOpticsPanelOpen(false);
              setIsAgentPanelOpen(true);
            }}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--ef-accent)] shadow-[var(--ef-shadow-float)] transition-colors hover:bg-[var(--ef-accent-tint)]"
          >
            <Bot className="h-3.5 w-3.5 text-[#E5A93C]" />
            Design Agent
          </button>
        </div>
      )}

      {/* Left Floating Rail + Modular Node Library Drawer */}
      {canvasViewMode === 'canvas' && (
      <div className="pointer-events-none absolute inset-x-2 top-14 z-30 flex items-start gap-2.5 md:inset-x-auto md:left-4 md:top-[4.5rem] md:z-20">
        <div className="pointer-events-auto hidden flex-col gap-1 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-glass-strong)] p-1.5 shadow-[var(--ef-shadow-float)] backdrop-blur-md md:flex">
          {(
            [
              { id: 'nodes', icon: Blocks, label: '节点模块库' },
              { id: 'assets', icon: Layers, label: '资产与情绪板' },
              { id: 'workflows', icon: Workflow, label: 'ComfyUI 模版' },
              { id: 'skus', icon: FolderKanban, label: 'SKU 工程' },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = leftDockTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                onClick={() => setLeftDockTab(active ? null : item.id)}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                  active
                    ? 'bg-[#E5A93C] text-[#090A0D]'
                    : 'text-[#8B92A1] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4" />
              </button>
            );
          })}
        </div>

        {leftDockTab && (
          <aside className="pointer-events-auto flex max-h-[calc(100vh-190px)] w-[288px] flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#13151C]/94 backdrop-blur-md shadow-[0_18px_48px_rgba(0,0,0,0.5)]">
            <div className="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  {leftDockTab === 'nodes'
                    ? '节点模块库'
                    : leftDockTab === 'assets'
                    ? '货源与情绪板'
                    : leftDockTab === 'workflows'
                    ? 'ComfyUI 模版'
                    : 'SKU 工程'}
                </span>
                {leftDockTab === 'nodes' && (
                  <InfoTip
                    align="left"
                    content="拖拽模块到画布任意位置或点「+」快速接入。选中节点可唤出 Lovart 浮栏与 TapNow 右侧对话/参数面板；点击连线可编辑颜色、曲线与流向。"
                  />
                )}
              </div>
              <div className="flex items-center gap-1">
                {leftDockTab === 'nodes' && (
                  <button
                    type="button"
                    onClick={() => setEditingNodeModule('new')}
                    className="inline-flex items-center gap-0.5 rounded-md border border-[#E5A93C]/40 bg-[#E5A93C]/12 px-2 py-0.5 text-[10px] font-medium text-[#FDE68A] hover:bg-[#E5A93C]/22"
                    title="新建自定义节点模块"
                  >
                    <Plus className="h-3 w-3" />
                    新建
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLeftDockTab(null)}
                  className="rounded p-0.5 text-[#7C8496] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
              {leftDockTab === 'nodes' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.07] bg-[#090A0D] p-1">
                    <button
                      type="button"
                      onClick={() => setNodeLibSubTab('modules')}
                      className={`rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                        nodeLibSubTab === 'modules'
                          ? 'bg-[#191C26] text-[#F3F4F6]'
                          : 'text-[#7C8496] hover:text-[#D1D5DB]'
                      }`}
                    >
                      节点 ({nodeModules.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setNodeLibSubTab('blueprints')}
                      className={`rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                        nodeLibSubTab === 'blueprints'
                          ? 'bg-[#191C26] text-[#F3F4F6]'
                          : 'text-[#7C8496] hover:text-[#D1D5DB]'
                      }`}
                    >
                      模板 ({BUILTIN_WORKFLOW_BLUEPRINTS.length})
                    </button>
                  </div>

                  {nodeLibSubTab === 'modules' ? (
                    <>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#6B7280]" />
                        <input
                          type="text"
                          value={nodeSearch}
                          onChange={(e) => setNodeSearch(e.target.value)}
                          placeholder="搜索节点..."
                          className="w-full rounded-lg border border-white/[0.08] bg-[#090A0D] py-1.5 pl-8 pr-2.5 text-[11px] text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#E5A93C] focus:outline-none"
                        />
                      </div>

                      <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                        <button
                          type="button"
                          onClick={() => setNodeCategory('all')}
                          className={`rounded-md px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                            nodeCategory === 'all'
                              ? 'bg-[#E5A93C] text-[#090A0D]'
                              : 'bg-[#090A0D] text-[#8B92A1] hover:text-white'
                          }`}
                        >
                          全部
                        </button>
                        {NODE_MODULE_CATEGORIES.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => setNodeCategory(cat.id)}
                            className={`rounded-md px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                              nodeCategory === cat.id
                                ? 'bg-[#E5A93C] text-[#090A0D]'
                                : 'bg-[#090A0D] text-[#8B92A1] hover:text-white'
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
                                className="group rounded-xl border border-white/[0.08] bg-[#090A0D] p-2 transition-colors hover:border-[#E5A93C]/50 cursor-grab active:cursor-grabbing"
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-[#4B5563] group-hover:text-[#9CA3AF]" />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="truncate font-medium text-[#F3F4F6]">
                                          {mod.name}
                                        </span>
                                        <span
                                          className="shrink-0 font-mono-tabular text-[9px]"
                                          style={{ color: mod.accentColor || '#E5A93C' }}
                                        >
                                          {mod.badge}
                                        </span>
                                      </div>
                                      <div className="truncate text-[10px] text-[#7C8496]">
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
                                      className="hidden h-6 w-6 items-center justify-center rounded-md text-[#7C8496] hover:bg-white/[0.08] hover:text-white group-hover:flex"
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
                                      className="hidden h-6 w-6 items-center justify-center rounded-md text-[#7C8496] hover:bg-[#EF4444]/15 hover:text-[#FCA5A5] group-hover:flex"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      title={`添加「${mod.name}」到画布`}
                                      onClick={() => void handleAddBuiltInModule(mod)}
                                      className="flex h-6 w-6 items-center justify-center rounded-lg border border-white/[0.1] bg-[#191C26] text-[#E5A93C] transition-colors hover:bg-[#E5A93C] hover:text-[#090A0D] disabled:opacity-50"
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
                            className="space-y-2 rounded-xl border border-white/[0.08] bg-[#090A0D] p-2.5"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="flex min-w-0 items-center gap-1">
                                <span className="truncate font-medium text-[#F3F4F6]">
                                  {bp.name}
                                </span>
                                <InfoTip content={bp.description} />
                              </div>
                              <span className="shrink-0 font-mono-tabular text-[10px] text-[#E5A93C]">
                                {bp.badge}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleApplyBlueprint(bp.id, 'replace')}
                                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[#E5A93C] px-2 py-1.5 text-[11px] font-semibold text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:opacity-50"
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
                                className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/[0.1] bg-[#191C26] px-2.5 py-1.5 text-[11px] font-medium text-[#D1D5DB] transition-colors hover:text-white disabled:opacity-50"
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
                    <div className="mb-1.5 text-[11px] text-[#7C8496]">
                      当前商品货源原图
                    </div>
                    <div className="aspect-square overflow-hidden rounded-xl border border-white/[0.08] bg-[#090A0D]">
                      <SafeImage
                        src={activeSku.cutout_image_url || activeSku.source_images[0]}
                        alt={activeSku.product_name}
                      />
                    </div>
                  </div>
                  {activeBrand && activeBrand.moodboard_urls.length > 0 && (
                    <div>
                      <div className="mb-1.5 text-[11px] text-[#7C8496]">
                        Flux Redux 品牌情绪板
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {activeBrand.moodboard_urls.map((url, idx) => (
                          <div
                            key={`${activeBrand.id}_dock_${idx}`}
                            className="aspect-square overflow-hidden rounded-lg border border-white/[0.08] bg-[#090A0D]"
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
                  <div className="rounded-xl border border-[#E5A93C]/35 bg-[#E5A93C]/8 p-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[#F3F4F6]">当前渲染引擎</span>
                      <span className="font-mono-tabular text-[10px] text-[#E5A93C]">
                        {engineConfig.execution_engine === 'comfyui_api'
                          ? 'ComfyUI API'
                          : '云端引擎'}
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono-tabular text-[10px] text-[#9CA3AF]">
                      {engineConfig.execution_engine === 'comfyui_api'
                        ? engineConfig.server_url
                        : `${engineConfig.default_image_model}`}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEngineDrawerOpen(true)}
                      className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-2.5 py-1.5 text-[11px] font-semibold text-[#090A0D] hover:bg-[#EEB854]"
                    >
                      <Server className="h-3 w-3" />
                      配置 ComfyUI 与模型
                    </button>
                  </div>

                  {engineConfig.workflows.map((wf) => (
                    <div
                      key={wf.workflow_key}
                      className="rounded-xl border border-white/[0.07] bg-[#090A0D] p-2.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-medium text-[#F3F4F6]">
                          {wf.name}
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[#7C8496]">
                          {wf.mode === 'video' ? '视频' : '生图'}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between font-mono-tabular text-[10px] text-[#E5A93C]">
                        <span>{wf.workflow_key}</span>
                        {wf.custom_json && (
                          <span className="text-[#86EFAC]">自定义 JSON</span>
                        )}
                      </div>
                      <div className="mt-1 truncate font-mono-tabular text-[10px] text-[#9CA3AF]">
                        {wf.default_model}
                      </div>
                      <div className="mt-0.5 font-mono-tabular text-[10px] text-[#6B7280]">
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
                        ? 'border-[#E5A93C]/60 bg-[#E5A93C]/10'
                        : 'border-white/[0.07] bg-[#090A0D] hover:border-white/20'
                    }`}
                  >
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-white/[0.08]">
                      <SafeImage
                        src={s.cutout_image_url || s.source_images[0]}
                        alt={s.product_name}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-mono-tabular text-[11px] text-[#E5A93C]">
                        {s.sku_code}
                      </div>
                      <div className="truncate text-xs text-[#F3F4F6]">
                        {s.product_name}
                      </div>
                    </div>
                  </button>
                ))}
            </div>
          </aside>
        )}
      </div>
      )}

      {/* TapNow Bottom Floating Socratic Multi-Turn Workflow Architect + Mini Toolbar & Command Dock */}
      <div className="pointer-events-none absolute inset-x-0 bottom-2 z-20 flex flex-col items-center gap-2 px-2 sm:bottom-4 sm:px-4">
        {/* Socratic Multi-Turn Workflow Architect Panel */}
        {isNlBuilderOpen && (
          <WorkflowArchitectModal
            sku={activeSku}
            onCommitted={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setTimeout(() => {
                void fitView({ padding: 0.16, duration: 320 });
              }, 140);
            }}
            onClose={() => setIsNlBuilderOpen(false)}
          />
        )}

        {workflowValidationOpen && workflowValidation && (
          <section
            aria-label="工作流发布校验"
            className="pointer-events-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-white/[0.1] bg-[#11141B]/96 backdrop-blur-md shadow-[0_20px_60px_rgba(0,0,0,0.62)]"
          >
            <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full ${
                    workflowValidation.valid
                      ? 'bg-[#22C55E]/15 text-[#86EFAC]'
                      : 'bg-[#EF4444]/15 text-[#FCA5A5]'
                  }`}
                >
                  {workflowValidation.valid ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <X className="h-3 w-3" />
                  )}
                </span>
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  {workflowValidation.valid ? '工作流校验通过' : '工作流发布校验'}
                </span>
                <span className="font-mono-tabular text-[10px] text-[#7C8496]">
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
                className="rounded-md p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-white"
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
                    className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-white/[0.04] disabled:cursor-default"
                  >
                    <span
                      className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                        issue.severity === 'error'
                          ? 'bg-[#EF4444]'
                          : 'bg-[#E5A93C]'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block text-[11px] ${
                          issue.severity === 'error'
                            ? 'text-[#FCA5A5]'
                            : 'text-[#FDE68A]'
                        }`}
                      >
                        {issue.message}
                      </span>
                      <span className="mt-0.5 block font-mono-tabular text-[9px] text-[#6B7280]">
                        {issue.code}
                        {issue.node_id ? ` · ${issue.node_id}` : ''}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-4 py-4 text-[11px] text-[#86EFAC]">
                节点、端口、数据依赖和生成任务均已通过发布前检查。
              </div>
            )}
          </section>
        )}

        {workflowTraceOpen && (
          <section
            aria-label="工作流运行记录"
            className="pointer-events-auto w-full max-w-3xl overflow-hidden rounded-2xl border border-white/[0.1] bg-[#11141B]/96 backdrop-blur-md shadow-[0_20px_60px_rgba(0,0,0,0.62)]"
          >
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Activity className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                <span className="text-xs font-semibold text-[#F3F4F6]">
                  工作流运行记录
                </span>
                <span className="truncate font-mono-tabular text-[10px] text-[#7C8496]">
                  {workflowTraceMode === 'current'
                    ? `${workflowTrace.filter((entry) => entry.status === 'ok').length}/${
                        workflowTrace.length
                      } 成功 · ${
                        workflowTraceVersion ? `v${workflowTraceVersion}` : '草稿'
                      }`
                    : workflowTraceMode === 'history' ? `${workflowHistory.length} 条持久化记录` : ''}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {workflowTraceMode !== 'httpReceipts' && <button
                  type="button"
                  disabled={workflowHistoryLoading}
                  onClick={() => void loadWorkflowHistory()}
                  title="刷新持久化运行历史"
                  className="rounded-md p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-white disabled:opacity-40"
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
                  className="rounded-md p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex border-b border-white/[0.07] px-2 pt-1.5">
              <button
                type="button"
                aria-pressed={workflowTraceMode === 'current'}
                onClick={() => setWorkflowTraceMode('current')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-[11px] font-medium transition-colors ${
                  workflowTraceMode === 'current'
                    ? 'border-[#22C55E] text-[#F3F4F6]'
                    : 'border-transparent text-[#7C8496] hover:text-[#D1D5DB]'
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
                    ? 'border-[#38BDF8] text-[#F3F4F6]'
                    : 'border-transparent text-[#7C8496] hover:text-[#D1D5DB]'
                }`}
              >
                <History className="h-3 w-3" />
                历史运行
                {workflowHistory.length > 0 && (
                  <span className="rounded-full bg-white/[0.07] px-1.5 py-0.5 font-mono-tabular text-[9px] text-[#9CA3AF]">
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
                    ? 'border-[#E5A93C] text-[#F3F4F6]'
                    : 'border-transparent text-[#7C8496] hover:text-[#D1D5DB]'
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
                <div className="px-4 py-8 text-center text-[11px] text-[#7C8496]">
                  当前还没有运行轨迹。执行“试运行工作流”后，这里会展示节点状态与耗时。
                </div>
              )
            ) : (
              <div className="grid min-h-48 grid-cols-[220px_minmax(0,1fr)]">
                <div className="max-h-64 overflow-y-auto border-r border-white/[0.07] p-1.5">
                  {workflowHistoryLoading && workflowHistory.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 px-3 py-8 text-[10px] text-[#7C8496]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      正在加载
                    </div>
                  ) : workflowHistory.length === 0 ? (
                    <div className="px-3 py-8 text-center text-[10px] leading-5 text-[#7C8496]">
                      暂无持久化运行记录
                      <br />
                      完成一次试运行后会自动保存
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
                              ? 'border-[#38BDF8]/35 bg-[#38BDF8]/10'
                              : 'border-transparent hover:bg-white/[0.04]'
                          }`}
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1 text-[10px] font-medium ${
                                run.status === 'COMPLETED'
                                  ? 'text-[#86EFAC]'
                                  : run.status === 'FAILED'
                                  ? 'text-[#FCA5A5]'
                                  : 'text-[#FDE68A]'
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  run.status === 'COMPLETED'
                                    ? 'bg-[#22C55E]'
                                    : run.status === 'FAILED'
                                    ? 'bg-[#EF4444]'
                                    : 'bg-[#E5A93C]'
                                }`}
                              />
                              {workflowRunStatusLabel(run.status)}
                            </span>
                            <span className="font-mono-tabular text-[9px] text-[#6B7280]">
                              {run.execution_source === 'legacy' ? '历史记录' : run.workflow_version
                                ? `v${run.workflow_version}`
                                : '草稿'}
                            </span>
                          </span>
                          <span className="mt-1 flex items-center justify-between gap-2 font-mono-tabular text-[9px] text-[#7C8496]">
                            <span>{formatWorkflowTimestamp(run.started_at)}</span>
                            <span>{formatWorkflowDuration(workflowRunDurationMs(run))}</span>
                          </span>
                          <span className="mt-1 block text-[9px] text-[#6B7280]">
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
                      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2">
                        <div className="min-w-0">
                          <div className="truncate text-[10px] font-medium text-[#E5E7EB]">
                            {workflowRunStatusLabel(selectedWorkflowRun.status)} ·{' '}
                            {selectedWorkflowRun.execution_source === 'legacy' ? '历史运行' : selectedWorkflowRun.workflow_version
                              ? `工作流 v${selectedWorkflowRun.workflow_version}`
                              : '草稿运行'}
                          </div>
                          <div className="mt-0.5 truncate font-mono-tabular text-[9px] text-[#6B7280]">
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
                              className="inline-flex items-center gap-1 rounded-md border border-[#22C55E]/30 bg-[#22C55E]/10 px-2 py-1 text-[9px] font-medium text-[#86EFAC] hover:bg-[#22C55E]/18 disabled:opacity-40"
                              title={`跳过 ${selectedRunResumeInfo.completedNodeIds.length} 个已完成节点`}
                            >
                              <Play className="h-2.5 w-2.5" />
                              断点续跑
                            </button>
                          )}
                          <span className="rounded-full border border-white/[0.07] bg-white/[0.04] px-2 py-0.5 font-mono-tabular text-[9px] text-[#9CA3AF]">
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
                        <div className="px-4 py-8 text-center text-[10px] leading-5 text-[#7C8496]">
                          该运行尚未保存节点轨迹
                          {selectedWorkflowRun.status === 'RUNNING'
                            ? '，工作流可能仍在执行'
                            : ''}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="px-4 py-8 text-center text-[10px] text-[#7C8496]">
                      选择左侧运行记录查看节点轨迹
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
            className="pointer-events-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--ef-accent-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-float)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2">
              <div className="flex items-center gap-2 text-xs">
                <ShieldCheck className="h-4 w-4 text-[#F59E0B]" />
                <span className="font-semibold text-[var(--ef-ink)]">
                  手动预演就绪（0 扣费）
                </span>
                <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                  全图 {dryRunPlan.order.length} 节点 · 预估 ~{dryRunPlan.totalCredits} 积分 / ~{dryRunPlan.totalSeconds}s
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
                  className="inline-flex items-center gap-1 rounded-lg bg-[#E5A93C] px-2.5 py-1 text-[11px] font-semibold text-[#111827] hover:bg-[#EEB854]"
                >
                  <Zap className="h-3 w-3" />
                  切换自动执行并开跑
                </button>
                <button
                  type="button"
                  aria-label="关闭手动预演预览"
                  onClick={() => setDryRunPlan(null)}
                  className="rounded-md p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto px-3.5 py-2.5">
              {dryRunPlan.order.map((nid, idx) => {
                const info = dryRunPlan.perNode[nid];
                if (!info) return null;
                return (
                  <button
                    key={nid}
                    type="button"
                    onClick={() => selectNodeHandler(nid)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ef-ink)] transition-colors hover:border-[#E5A93C]"
                  >
                    <span className="rounded bg-[#E5A93C] px-1 font-mono-tabular text-[10px] font-bold text-[#111827]">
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

        {/* Compact Unified Command Dock */}
        <div
          role="toolbar"
          aria-label="画布快捷操作栏"
          className="pointer-events-auto flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-2xl border border-white/[0.1] bg-[#13151C]/94 p-1.5 backdrop-blur-md shadow-[0_18px_48px_rgba(0,0,0,0.6)] sm:flex-wrap sm:overflow-visible"
        >
          <button
            type="button"
            onClick={() => {
              setLeftDockTab('nodes');
              setNodeLibSubTab('modules');
            }}
            title="打开内置节点模块库"
            className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              leftDockTab === 'nodes'
                ? 'bg-[#E5A93C]/18 text-[#FDE68A]'
                : 'text-[#D1D5DB] hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            <Plus className="h-3.5 w-3.5 text-[#E5A93C]" />
            节点库
          </button>

          <button
            type="button"
            onClick={() => setIsNlBuilderOpen((v) => !v)}
            title="苏格拉底式多轮对话创建工作流"
            className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              isNlBuilderOpen
                ? 'bg-[#E5A93C] text-[#090A0D] font-semibold'
                : 'text-[#FDE68A] hover:bg-[#E5A93C]/15'
            }`}
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            AI 建流
          </button>

          <span className="mx-0.5 h-4 w-[1px] bg-white/[0.09]" aria-hidden="true" />

          <button
            type="button"
            disabled={past.length === 0}
            onClick={handleUndo}
            title="撤销 (Ctrl/Cmd + Z)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D1D5DB] transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={future.length === 0}
            onClick={handleRedo}
            title="重做 (Ctrl/Cmd + Shift + Z)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D1D5DB] transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={nodes.length === 0}
            onClick={handleAutoArrange}
            title="自动整理对齐画布节点"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D1D5DB] transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-[#E5A93C]" />
          </button>
          <button
            type="button"
            onClick={() => importJsonInputRef.current?.click()}
            title="导入画布 JSON 配置"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D1D5DB] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <Upload className="h-3.5 w-3.5 text-[#38BDF8]" />
          </button>
          <button
            type="button"
            onClick={handleExportCanvasJson}
            title="导出画布 JSON 配置"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D1D5DB] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <FileJson className="h-3.5 w-3.5 text-[#38BDF8]" />
          </button>
          <button
            type="button"
            disabled={nodes.length === 0 && edges.length === 0}
            onClick={handleClearCanvas}
            title="清空画布（可撤销）"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#FCA5A5] transition-colors hover:bg-[#EF4444]/15 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>

          <span className="mx-0.5 h-4 w-[1px] bg-white/[0.09]" aria-hidden="true" />

          <button
            type="button"
            disabled={runningFlow || dryRunRunning}
            onClick={() => void handleRunWorkflowGraph()}
            title={
              dryRunMode === 'manual_preview'
                ? '手动预演模式：仅校验拓扑与展示顺序消耗，0 扣费'
                : '在后台运行当前草稿，可在运行记录中查看进度'
            }
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
              dryRunMode === 'manual_preview'
                ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B] hover:bg-[#F59E0B]/25'
                : 'border-[#22C55E]/40 bg-[#22C55E]/12 text-[#86EFAC] hover:bg-[#22C55E]/22'
            }`}
          >
            {runningFlow || dryRunRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : dryRunMode === 'manual_preview' ? (
              <ShieldCheck className="h-3.5 w-3.5" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            试运行工作流
          </button>

          {activeSku.workflow_has_published_inputs && (
            <button type="button" disabled={runningFlow}
              onClick={() => void handleRunWorkflowGraph(undefined, 'published')}
              className="rounded-xl border border-white/10 px-3 py-1.5 text-xs text-[#D1D5DB] hover:bg-white/10 disabled:opacity-50">
              运行发布版
            </button>
          )}

          {runningFlow && (
            <button
              type="button"
              disabled={cancellingFlow}
              onClick={() => void handleCancelWorkflowGraph()}
              title="停止调度后续节点，并保存当前运行轨迹"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#F97316]/35 bg-[#F97316]/10 px-2.5 py-1.5 text-xs font-medium text-[#FDBA74] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F97316]/18 disabled:opacity-50"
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
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              workflowTraceOpen
                ? 'bg-white/[0.08] text-[#F3F4F6]'
                : 'text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white'
            }`}
            title="查看本轮节点执行顺序、耗时和失败原因"
          >
            <Activity className="h-3.5 w-3.5" />
            运行记录
            {workflowTrace.length > 0 && (
              <span className="font-mono-tabular text-[10px] text-[#86EFAC]">
                {workflowTrace.filter((entry) => entry.status === 'ok').length}/
                {workflowTrace.length}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={planning}
            onClick={async () => {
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
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 transition-colors hover:bg-[#EEB854] disabled:opacity-50"
          >
            {planning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {activeSku.production_mode === 'video_only'
              ? 'VLM 策划生视频'
              : 'AI 策划出图'}
          </button>

          <button
            type="button"
            onClick={() => void triggerVideos(activeSku.id)}
            className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-[#A5B4FC] whitespace-nowrap shrink-0 transition-colors hover:bg-[#6366F1]/15"
          >
            <Play className="h-3.5 w-3.5" />
            视频
          </button>

          <button
            type="button"
            onClick={() => void handlePersistCanvas()}
            title="保存画布拓扑到服务端"
            className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <Save className="h-3.5 w-3.5" />
            保存
          </button>
        </div>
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

      {/* Right Floating TapNow Cinema Optics & 3D Lighting Panel */}
      {opticsPanelOpen && (
        <div
          className={`pointer-events-none absolute right-4 top-[4.25rem] z-30 flex w-[324px] max-w-[calc(100vw-24px)] flex-col ${
            dryRunPlan || workflowValidationOpen || workflowTraceOpen
              ? 'bottom-[11.25rem]'
              : 'bottom-[5.25rem]'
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

      {/* Right Floating Lovart / Jaaz ChatCanvas Design Agent & Checkup Panel */}
      {isAgentPanelOpen && !selectedEdge && !inspectorOpen && !opticsPanelOpen && (
        <CanvasAgentPanel
          sku={activeSku}
          onSelectTask={selectTaskHandler}
          onClose={() => setIsAgentPanelOpen(false)}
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
