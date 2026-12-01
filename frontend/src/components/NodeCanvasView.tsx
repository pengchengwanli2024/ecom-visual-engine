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
  handlesAreCompatible,
  insertableModulesForEdge,
  insertionHandles,
} from '../utils/edgeInsertion';
import {
  formatWorkflowDuration,
  formatWorkflowTimestamp,
  workflowLastNodeId,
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

function defaultEdgeColor(sourceHandle?: string | null): string {
  if (
    sourceHandle === 'brand-out' ||
    sourceHandle === 'translate-out' ||
    sourceHandle === 'llm-out'
  ) {
    return '#E5A93C';
  }
  if (
    sourceHandle === 'image-out' ||
    sourceHandle === 'merge-out' ||
    sourceHandle === 'http-out'
  ) {
    return '#38BDF8';
  }
  if (sourceHandle === 'prompt-out' || sourceHandle === 'code-out') {
    return '#A78BFA';
  }
  if (
    sourceHandle === 'render-out' ||
    sourceHandle === 'flow-out' ||
    sourceHandle === 'true-out'
  ) {
    return '#22C55E';
  }
  if (sourceHandle === 'false-out') {
    return '#EF4444';
  }
  return '#4B5563';
}

function buildEdgeLabelProps(label?: string) {
  if (!label) return {};
  return {
    label,
    labelStyle: { fill: '#F3F4F6', fontSize: 11, fontWeight: 500 },
    labelBgStyle: {
      fill: '#13151C',
      fillOpacity: 0.94,
      stroke: 'rgba(255,255,255,0.14)',
      strokeWidth: 1,
    },
    labelBgPadding: [6, 4] as [number, number],
    labelBgBorderRadius: 6,
  };
}

type HistorySnapshot = {
  nodes: Node<CustomNodeData>[];
  edges: Edge[];
};

const MAX_HISTORY = 40;

function cloneSnapshot(
  nodes: Node<CustomNodeData>[],
  edges: Edge[]
): HistorySnapshot {
  return {
    nodes: nodes.map((n) => ({
      ...n,
      position: { ...n.position },
      data: { ...n.data },
    })),
    edges: edges.map((e) => ({
      ...e,
      style: e.style ? { ...e.style } : undefined,
    })),
  };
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
    updateWorkflowRun,
    createTaskNode,
    deleteTaskNode,
    createNodeModule,
    updateNodeModule,
    deleteNodeModule,
    applyWorkflowBlueprint,
    triggerVideos,
    openStudioForTask,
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

  const [canvasViewMode, setCanvasViewMode] = useState<'canvas' | 'storyboard'>('canvas');
  const [isAgentPanelOpen, setIsAgentPanelOpen] = useState(false);

  // Unified Lovart / TapNow selection state: any node OR any edge
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [inspectorInitialTab, setInspectorInitialTab] = useState<
    'params' | 'chat' | 'comfy'
  >('params');
  const [planning, setPlanning] = useState(false);
  const [runningFlow, setRunningFlow] = useState(false);
  const [cancellingFlow, setCancellingFlow] = useState(false);
  const [workflowTrace, setWorkflowTrace] = useState<WorkflowTraceEntry[]>([]);
  const [workflowTraceOpen, setWorkflowTraceOpen] = useState(false);
  const [workflowTraceVersion, setWorkflowTraceVersion] = useState<number | null>(
    null
  );
  const [workflowTraceMode, setWorkflowTraceMode] = useState<'current' | 'history'>(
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
  const runAbortRef = useRef<AbortController | null>(null);
  const runTerminationRef = useRef<'cancelled' | 'timeout' | null>(null);
  const activeWorkflowRunIdRef = useRef<string | null>(null);
  const workflowTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
          completedNodeIds.length > 0 &&
          activeSku &&
          selectedWorkflowRun.workflow_version === activeSku.workflow_version
      ),
    };
  }, [activeSku, selectedWorkflowRun]);

  const selectNodeHandler = useCallback(
    (nodeId: string, tab: 'params' | 'chat' = 'params') => {
      setIsAgentPanelOpen(false);
      setSelectedEdgeId(null);
      setSelectedNodeId(nodeId);
      setInspectorInitialTab(tab);
    },
    []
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
        setInspectorInitialTab('params');
      }
    },
    [getNodes, tasks]
  );

  const loadWorkflowHistory = useCallback(async () => {
    const skuId = activeSku?.id;
    if (!skuId) return;
    setWorkflowHistoryLoading(true);
    try {
      const runs = await listWorkflowRuns(skuId, 30);
      if (!runs) return;
      setWorkflowHistory(runs);
      setSelectedWorkflowRunId((current) =>
        current && runs.some((run) => run.id === current)
          ? current
          : runs[0]?.id ?? null
      );
    } finally {
      setWorkflowHistoryLoading(false);
    }
  }, [activeSku?.id, listWorkflowRuns]);

  useEffect(() => {
    if (workflowTraceOpen) void loadWorkflowHistory();
  }, [activeSku?.id, loadWorkflowHistory, workflowTraceOpen]);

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
    ): CanvasJson => ({
      nodes: nodeList.map((n) => ({
        id: n.id,
        type: (n.type as CanvasJson['nodes'][number]['type']) || 'renderNode',
        position: {
          x: Math.round(n.position.x * 100) / 100,
          y: Math.round(n.position.y * 100) / 100,
        },
        data: {
          skuId,
          ...(n.data.taskId ? { taskId: n.data.taskId } : {}),
          ...(n.data.label ? { label: n.data.label } : {}),
          ...(n.data.badge ? { badge: n.data.badge } : {}),
          ...(n.data.accentColor ? { accentColor: n.data.accentColor } : {}),
          ...(n.data.moduleKey ? { moduleKey: n.data.moduleKey } : {}),
          ...(n.data.promptText !== undefined ? { promptText: n.data.promptText } : {}),
          ...(n.data.targetLang ? { targetLang: n.data.targetLang } : {}),
          ...(n.data.copyStyle ? { copyStyle: n.data.copyStyle } : {}),
          ...(n.data.exportProvider ? { exportProvider: n.data.exportProvider } : {}),
          ...(n.data.planMapping
            ? { planMapping: n.data.planMapping }
            : {}),
          ...(n.data.triggerMode ? { triggerMode: n.data.triggerMode } : {}),
          ...(n.data.cronExpr ? { cronExpr: n.data.cronExpr } : {}),
          ...(n.data.modelId ? { modelId: n.data.modelId } : {}),
          ...(n.data.systemPrompt !== undefined ? { systemPrompt: n.data.systemPrompt } : {}),
          ...(n.data.userTemplate !== undefined ? { userTemplate: n.data.userTemplate } : {}),
          ...(n.data.field !== undefined ? { field: n.data.field } : {}),
          ...(n.data.operator !== undefined ? { operator: n.data.operator } : {}),
          ...(n.data.value !== undefined ? { value: n.data.value } : {}),
          ...(n.data.codeBody !== undefined ? { codeBody: n.data.codeBody } : {}),
          ...(n.data.mergeMode ? { mergeMode: n.data.mergeMode } : {}),
          ...(n.data.method ? { method: n.data.method } : {}),
          ...(n.data.endpointUrl !== undefined ? { endpointUrl: n.data.endpointUrl } : {}),
          ...(n.data.authEnvVar !== undefined ? { authEnvVar: n.data.authEnvVar } : {}),
          ...(n.data.customFields ? { customFields: n.data.customFields } : {}),
          ...(n.data.variableBindings
            ? { variableBindings: n.data.variableBindings }
            : {}),
        },
      })),
      edges: edgeList.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle ?? null,
        targetHandle: e.targetHandle ?? null,
        label: typeof e.label === 'string' && e.label.trim() ? e.label : undefined,
        strokeColor:
          typeof e.style?.stroke === 'string' ? e.style.stroke : undefined,
        type: e.type ?? 'smoothstep',
        animated: Boolean(e.animated),
      })),
    }),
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

  const handleCancelWorkflowGraph = useCallback(async () => {
    const runId = activeWorkflowRunIdRef.current;
    runTerminationRef.current = 'cancelled';
    setCancellingFlow(true);
    runAbortRef.current?.abort();
    if (!runId) {
      setNotice({ type: 'info', text: '工作流已停止，尚未创建运行记录' });
      return;
    }
    const cancelled = await cancelWorkflowRun(runId);
    if (cancelled) {
      setWorkflowHistory((current) => [
        cancelled,
        ...current.filter((run) => run.id !== cancelled.id),
      ]);
      setSelectedWorkflowRunId(cancelled.id);
      setNotice({
        type: 'info',
        text: '工作流已取消，后续节点将不再执行',
      });
    }
  }, [cancelWorkflowRun, setNotice]);

  const handleRunWorkflowGraph = useCallback(async (resumeRun?: WorkflowRun) => {
    if (!activeSku || runningFlow) return;
    const currentNodes = getNodes();
    const currentEdges = getEdges();
    if (currentNodes.length === 0) {
      setNotice({
        type: 'info',
        text: '当前画布为空，请先添加或通过 AI 创建节点。',
      });
      return;
    }
    if (
      resumeRun &&
      resumeRun.workflow_version !== activeSku.workflow_version
    ) {
      setNotice({
        type: 'error',
        text: '运行版本与当前已发布工作流不一致，不能安全续跑',
      });
      return;
    }
    const resumeCheckpoint = resumeRun?.checkpoint || {};
    const resumeCompletedIds = new Set(
      Array.isArray(resumeCheckpoint.completed_node_ids)
        ? resumeCheckpoint.completed_node_ids.filter(
            (value): value is string => typeof value === 'string'
          )
        : []
    );
    const checkpointOutputs =
      resumeCheckpoint.outputs &&
      typeof resumeCheckpoint.outputs === 'object' &&
      !Array.isArray(resumeCheckpoint.outputs)
        ? { ...(resumeCheckpoint.outputs as Record<string, unknown>) }
        : {};
    const checkpointBranches =
      resumeCheckpoint.branches &&
      typeof resumeCheckpoint.branches === 'object' &&
      !Array.isArray(resumeCheckpoint.branches)
        ? { ...(resumeCheckpoint.branches as Record<string, string>) }
        : {};
    const checkpointBlockedIds = new Set(
      Array.isArray(resumeCheckpoint.blocked_node_ids)
        ? resumeCheckpoint.blocked_node_ids.filter(
            (value): value is string => typeof value === 'string'
          )
        : []
    );

    const { order, cycleNodeIds } = topologicalWorkflowOrder(
      currentNodes,
      currentEdges
    );
    if (cycleNodeIds.length > 0) {
      setWorkflowTraceVersion(activeSku.workflow_version);
      setWorkflowTrace(
        currentNodes.map((node) => ({
          nodeId: node.id,
          label: node.data.label || node.type || '节点',
          nodeType: node.type || 'customNode',
          status: cycleNodeIds.includes(node.id) ? 'error' : 'pending',
          startedAt: 0,
          error: cycleNodeIds.includes(node.id) ? '检测到循环依赖' : undefined,
        }))
      );
      setWorkflowTraceMode('current');
      setWorkflowTraceOpen(true);
      setNotice({
        type: 'error',
        text: `工作流存在循环依赖，涉及 ${cycleNodeIds.length} 个节点。请移除环路后重试。`,
      });
      return;
    }

    setRunningFlow(true);
    setCancellingFlow(false);
    setWorkflowTraceOpen(true);
    setWorkflowTraceMode('current');
    setWorkflowValidationOpen(false);
    setWorkflowTraceVersion(activeSku.workflow_version);
    let traceEntries: WorkflowTraceEntry[] = order.map((nodeId) => {
      const node = currentNodes.find((item) => item.id === nodeId);
      const resumed = resumeCompletedIds.has(nodeId);
      return {
        nodeId,
        label: node?.data.label || node?.type || '节点',
        nodeType: node?.type || 'customNode',
        status: resumed ? 'ok' : 'pending',
        startedAt: 0,
        summary: resumed ? '断点续跑，已跳过已完成节点' : undefined,
      };
    });
    setWorkflowTrace(traceEntries);

    const controller = new AbortController();
    runAbortRef.current = controller;
    runTerminationRef.current = null;
    activeWorkflowRunIdRef.current = null;
    const idempotencyKey = `workflow-${
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    }`;
    const persistedRun = await startWorkflowRun(activeSku.id, {
      idempotencyKey,
      timeoutSeconds: 300,
      resumeFromRunId: resumeRun?.id,
    });
    if (!persistedRun) {
      setRunningFlow(false);
      runAbortRef.current = null;
      return;
    }

    activeWorkflowRunIdRef.current = persistedRun.id;
    setWorkflowHistory((current) => [
      persistedRun,
      ...current.filter((run) => run.id !== persistedRun.id),
    ]);
    setSelectedWorkflowRunId(persistedRun.id);

    const timeoutSeconds = persistedRun.timeout_seconds ?? 300;
    const deadline =
      Date.parse(persistedRun.started_at) +
      Math.max(1, timeoutSeconds) * 1000;
    workflowTimeoutRef.current = setTimeout(() => {
      if (runTerminationRef.current || controller.signal.aborted) return;
      runTerminationRef.current = 'timeout';
      setNotice({
        type: 'error',
        text: `工作流超过 ${timeoutSeconds} 秒，正在终止执行`,
      });
      controller.abort();
      void getWorkflowRun(persistedRun.id).then((run) => {
        if (!run) return;
        setWorkflowHistory((current) => [
          run,
          ...current.filter((item) => item.id !== run.id),
        ]);
      });
    }, Math.max(0, deadline - Date.now()));

    const outputsById: Record<string, unknown> = { ...checkpointOutputs };
    const branchById: Record<string, string> = { ...checkpointBranches };
    const blockedIds = new Set<string>(checkpointBlockedIds);
    let okCount = order.filter((nodeId) =>
      resumeCompletedIds.has(nodeId)
    ).length;
    let errCount = 0;
    let skippedCount = 0;

    try {
      const updateTrace = (
        nodeId: string,
        patch: Partial<WorkflowTraceEntry>
      ) => {
        traceEntries = traceEntries.map((entry) =>
          entry.nodeId === nodeId ? { ...entry, ...patch } : entry
        );
        setWorkflowTrace(traceEntries);
      };

      for (const nid of order) {
        if (controller.signal.aborted) break;
        if (resumeCompletedIds.has(nid)) {
          const resumedBranch = branchById[nid];
          if (resumedBranch) {
            for (const outEdge of currentEdges.filter(
              (edge) => edge.source === nid
            )) {
              if (
                outEdge.sourceHandle &&
                outEdge.sourceHandle !== resumedBranch
              ) {
                blockedIds.add(outEdge.target);
              }
            }
          }
          continue;
        }
        const incomingEdges = currentEdges.filter((edge) => edge.target === nid);
        if (incomingEdges.some((edge) => blockedIds.has(edge.source))) {
          blockedIds.add(nid);
          skippedCount += 1;
          updateTrace(nid, {
            status: 'skipped',
            summary: '上游节点失败或未执行，已跳过',
          });
          continue;
        }

        const node = currentNodes.find((item) => item.id === nid);
        const startedAt = performance.now();
        updateTrace(nid, { status: 'running', startedAt: Date.now() });
        await updateWorkflowRun(persistedRun.id, {
          status: 'RUNNING',
          heartbeat: true,
          last_node_id: nid,
          checkpoint: {
            completed_node_ids: traceEntries
              .filter((entry) => entry.status === 'ok')
              .map((entry) => entry.nodeId),
            outputs: outputsById,
            branches: branchById,
            blocked_node_ids: [...blockedIds],
          },
        });

        const upstreamMap: Record<string, unknown> = {};
        const upstreamMapById: Record<string, unknown> = {};
        for (const edge of incomingEdges) {
          if (edge.source in outputsById) {
            const sourceNode = currentNodes.find(
              (item) => item.id === edge.source
            );
            upstreamMap[sourceNode?.data.label || edge.source] =
              outputsById[edge.source];
            upstreamMapById[edge.source] = outputsById[edge.source];
          }
        }
        const res = await handleExecuteSingleNode(
          nid,
          upstreamMap,
          controller.signal,
          upstreamMapById
        );
        if (controller.signal.aborted) break;
        if (res && res.status === 'ok') {
          okCount += 1;
          outputsById[nid] = res.output;
          if (res.branch) {
            branchById[nid] = res.branch;
            for (const outEdge of currentEdges.filter(
              (edge) => edge.source === nid
            )) {
              if (
                outEdge.sourceHandle &&
                outEdge.sourceHandle !== res.branch
              ) {
                blockedIds.add(outEdge.target);
              }
            }
          }
          updateTrace(nid, {
            status: 'ok',
            durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
            summary: res.summary || '节点执行成功',
          });
        } else {
          errCount += 1;
          blockedIds.add(nid);
          updateTrace(nid, {
            status: 'error',
            durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
            summary: '节点执行失败',
            error:
              res?.error ||
              node?.data.runState?.error ||
              (res ? '节点返回失败状态' : '节点执行服务没有返回结果'),
          });
        }
      }

      if (controller.signal.aborted) {
        const reason =
          runTerminationRef.current === 'timeout'
            ? '工作流超时，未开始或正在执行的节点已停止'
            : '用户取消，未开始或正在执行的节点已停止';
        traceEntries = traceEntries.map((entry) =>
          entry.status === 'pending' || entry.status === 'running'
            ? { ...entry, status: 'skipped', summary: reason }
            : entry
        );
        setWorkflowTrace(traceEntries);
        skippedCount = traceEntries.filter(
          (entry) => entry.status === 'skipped'
        ).length;
      }

      const serverRun = await getWorkflowRun(persistedRun.id);
      const terminalStatus =
        serverRun &&
        ['CANCELLED', 'TIMED_OUT'].includes(serverRun.status)
          ? serverRun.status
          : runTerminationRef.current === 'timeout'
            ? 'TIMED_OUT'
            : runTerminationRef.current === 'cancelled'
              ? 'CANCELLED'
              : errCount > 0
                ? 'FAILED'
                : 'COMPLETED';
      const finishedRun = await updateWorkflowRun(persistedRun.id, {
        status: terminalStatus,
        node_count: traceEntries.length,
        success_count: okCount,
        error_count: errCount,
        skipped_count: skippedCount,
        trace: traceEntries as unknown as Array<Record<string, unknown>>,
        checkpoint: {
          completed_node_ids: Object.keys(outputsById),
          outputs: outputsById,
          branches: branchById,
          blocked_node_ids: [...blockedIds],
          last_node_id: workflowLastNodeId(traceEntries),
        },
        last_node_id: workflowLastNodeId(traceEntries),
      });
      if (finishedRun) {
        setWorkflowHistory((current) => [
          finishedRun,
          ...current.filter((run) => run.id !== finishedRun.id),
        ]);
        setSelectedWorkflowRunId(finishedRun.id);
      }
      setNotice({
        type:
          terminalStatus === 'COMPLETED'
            ? 'info'
            : terminalStatus === 'CANCELLED'
              ? 'info'
              : 'error',
        text:
          terminalStatus === 'CANCELLED'
            ? `工作流已取消：${okCount} 个成功，${skippedCount} 个跳过`
            : terminalStatus === 'TIMED_OUT'
              ? `工作流已超时：${okCount} 个成功，${skippedCount} 个跳过`
              : `工作流运行结束：${okCount} 个成功${
                  errCount > 0 ? `，${errCount} 个失败` : ''
                }${skippedCount > 0 ? `，${skippedCount} 个跳过` : ''}`,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : '工作流运行时发生未知错误';
      if (!controller.signal.aborted) {
        setNotice({ type: 'error', text: `工作流运行中断：${message}` });
      }
      const serverRun = await getWorkflowRun(persistedRun.id);
      const failedStatus =
        serverRun &&
        ['CANCELLED', 'TIMED_OUT'].includes(serverRun.status)
          ? serverRun.status
          : 'FAILED';
      const failedRun = await updateWorkflowRun(persistedRun.id, {
        status: failedStatus,
        node_count: traceEntries.length,
        success_count: traceEntries.filter((entry) => entry.status === 'ok')
          .length,
        error_count: traceEntries.filter((entry) => entry.status === 'error')
          .length,
        skipped_count: traceEntries.filter(
          (entry) => entry.status === 'skipped'
        ).length,
        trace: traceEntries as unknown as Array<Record<string, unknown>>,
        checkpoint: {
          completed_node_ids: traceEntries
            .filter((entry) => entry.status === 'ok')
            .map((entry) => entry.nodeId),
          outputs: outputsById,
          branches: branchById,
          blocked_node_ids: [...blockedIds],
          last_node_id: workflowLastNodeId(traceEntries),
        },
      });
      if (failedRun) {
        setWorkflowHistory((current) => [
          failedRun,
          ...current.filter((run) => run.id !== failedRun.id),
        ]);
      }
    } finally {
      if (workflowTimeoutRef.current) {
        clearTimeout(workflowTimeoutRef.current);
        workflowTimeoutRef.current = null;
      }
      runAbortRef.current = null;
      activeWorkflowRunIdRef.current = null;
      setRunningFlow(false);
      setCancellingFlow(false);
    }
  }, [
    activeSku,
    runningFlow,
    getNodes,
    getEdges,
    handleExecuteSingleNode,
    setNotice,
    startWorkflowRun,
    getWorkflowRun,
    updateWorkflowRun,
  ]);

  const attachNodeCallbacks = useCallback(
    (node: Node<CustomNodeData>): Node<CustomNodeData> => ({
      ...node,
      data: {
        ...node.data,
        isSelected: node.id === selectedNodeId,
        commentCount: commentCountByNode[node.id] || 0,
        onSelectNode: selectNodeHandler,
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
      selectedNodeId,
      commentCountByNode,
      selectNodeHandler,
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


  const activeSkuTasks = useMemo(
    () => (activeSku ? tasks.filter((t) => t.sku_id === activeSku.id) : []),
    [tasks, activeSku]
  );

  if (!activeSku) {
    return (
      <div className="flex h-full items-center justify-center bg-[#090A0D] text-sm text-[#8B92A1]">
        暂无 SKU 工程，请先在批量矩阵新建 SKU。
      </div>
    );
  }

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[#090A0D]">
      {/* Infinite TapNow React Flow Canvas OR YingCe Structured Storyboard Table */}
      {canvasViewMode === 'canvas' ? (
        <div
          className="h-full w-full"
          onDragOver={handleCanvasDragOver}
          onDrop={handleCanvasDrop}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onBeforeDelete={handleBeforeDelete}
            onNodeDragStart={handleNodeDragStart}
            onNodeDragStop={handleNodeDragStop}
            onNodeClick={(_, node) => {
              setSelectedEdgeId(null);
              setSelectedNodeId(node.id);
              setInspectorInitialTab('params');
              setIsAgentPanelOpen(false);
            }}
            onEdgeClick={(_, edge) => {
              setSelectedNodeId(null);
              setSelectedEdgeId(edge.id);
              setIsAgentPanelOpen(false);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
            }}
            onConnect={onConnect}
            onReconnect={onReconnect}
            isValidConnection={isValidConnection}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.14 }}
            style={{ background: '#090A0D' }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              color="#1E2330"
              gap={22}
              size={1.2}
            />
            <Controls position="bottom-right" style={{ marginBottom: 96 }} />
            <MiniMap
              position="bottom-right"
              style={{ marginBottom: 96 }}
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
      ) : (
        <StoryboardTableView
          sku={activeSku}
          brand={activeBrand}
          tasks={activeSkuTasks}
          selectedTaskId={inspectorTask?.id || null}
          onSelectTask={selectTaskHandler}
        />
      )}

      {/* Top-Left Floating Context Strip + Canvas/Storyboard Switch */}
      <div className="pointer-events-none absolute left-4 top-4 z-20 flex flex-wrap items-center gap-2">
        <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#13151C]/90 px-2.5 py-1.5 backdrop-blur-md">
          <button
            type="button"
            onClick={() => setActiveView('matrix')}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            矩阵
          </button>

          <span className="h-3.5 w-[1px] bg-white/[0.1]" aria-hidden="true" />

          <select
            aria-label="切换画布 SKU 工程"
            value={activeSku.id}
            onChange={(e) => setSelectedSkuId(e.target.value)}
            className="bg-transparent text-xs font-medium text-[#F3F4F6] focus:outline-none"
          >
            {skus.map((s) => (
              <option key={s.id} value={s.id} className="bg-[#13151C]">
                {s.sku_code} · {s.product_name}
              </option>
            ))}
          </select>
        </div>

        <div className="pointer-events-auto flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#13151C]/90 p-1 backdrop-blur-md">
          <span
            className={`inline-flex items-center gap-1 px-2 py-1 font-mono-tabular text-[10px] ${
              !activeSku.workflow_version
                ? 'text-[#FDE68A]'
                : activeSku.workflow_has_unpublished_changes
                ? 'text-[#F59E0B]'
                : 'text-[#86EFAC]'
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
              ? `草稿 · 基于 v${activeSku.workflow_version}`
              : `已发布 v${activeSku.workflow_version}`}
          </span>
          <button
            type="button"
            disabled={workflowPublishing}
            onClick={() => void handleWorkflowValidation(false)}
            className="rounded-lg px-2.5 py-1 text-[11px] text-[#D1D5DB] hover:bg-white/[0.06] hover:text-white disabled:opacity-40"
          >
            校验
          </button>
          <button
            type="button"
            disabled={workflowPublishing}
            onClick={() => void handleWorkflowValidation(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#E5A93C] px-2.5 py-1 text-[11px] font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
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
                className="rounded-lg px-2 py-1 text-[10px] text-[#9CA3AF] hover:bg-[#EF4444]/10 hover:text-[#FCA5A5]"
              >
                放弃修改
              </button>
            )}
        </div>

        <div
          role="group"
          aria-label="画布与分镜表视图切换"
          className="pointer-events-auto flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#13151C]/90 p-1 backdrop-blur-md"
        >
          <button
            type="button"
            onClick={() => setCanvasViewMode('canvas')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              canvasViewMode === 'canvas'
                ? 'bg-[#E5A93C] text-[#090A0D]'
                : 'text-[#9CA3AF] hover:text-white'
            }`}
          >
            <Workflow className="h-3.5 w-3.5" />
            节点画布
          </button>
          <button
            type="button"
            onClick={() => setCanvasViewMode('storyboard')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              canvasViewMode === 'storyboard'
                ? 'bg-[#E5A93C] text-[#090A0D]'
                : 'text-[#9CA3AF] hover:text-white'
            }`}
          >
            <Table2 className="h-3.5 w-3.5" />
            分镜剧本表
          </button>
        </div>
      </div>

      {/* Top-Right Design Agent Trigger */}
      {!selectedNode && !selectedEdge && !isAgentPanelOpen && (
        <div className="pointer-events-none absolute right-4 top-4 z-20 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
              setIsAgentPanelOpen(true);
            }}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl border border-[#E5A93C]/45 bg-[#13151C]/94 px-3.5 py-2 text-xs font-semibold text-[#FDE68A] backdrop-blur-md shadow-[0_12px_32px_rgba(0,0,0,0.45)] transition-colors hover:bg-[#E5A93C]/20"
          >
            <Bot className="h-3.5 w-3.5 text-[#E5A93C]" />
            Design Agent
          </button>
        </div>
      )}

      {/* Left Floating Rail + Modular Node Library Drawer */}
      {canvasViewMode === 'canvas' && (
      <div className="pointer-events-none absolute left-4 top-[4.5rem] z-20 flex items-start gap-2.5">
        <div className="pointer-events-auto flex flex-col gap-1 rounded-2xl border border-white/[0.08] bg-[#13151C]/92 p-1.5 backdrop-blur-md">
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
      <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex flex-col items-center gap-2 px-4">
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
                    : `${workflowHistory.length} 条持久化记录`}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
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
                </button>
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
            </div>

            {workflowTraceMode === 'current' ? (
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
                              {run.workflow_version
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
                            {selectedWorkflowRun.workflow_version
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
          className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-2xl border border-white/[0.1] bg-[#13151C]/94 p-1.5 backdrop-blur-md shadow-[0_18px_48px_rgba(0,0,0,0.6)]"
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
            disabled={runningFlow}
            onClick={() => void handleRunWorkflowGraph()}
            title="按拓扑顺序试运行画布中的触发器 / LLM / 条件 / 代码 / 聚合 / HTTP 节点"
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/40 bg-[#22C55E]/12 px-3 py-1.5 text-xs font-medium text-[#86EFAC] whitespace-nowrap shrink-0 transition-colors hover:bg-[#22C55E]/22 disabled:opacity-50"
          >
            {runningFlow ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            试运行工作流
          </button>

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
              : 'VLM 策划出图'}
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

      {/* Right Floating TapNow / Lovart Node Inspector & Interactive Edge Editor */}
      {(selectedNode || selectedEdge) && (
        <CanvasInspectorPanel
          sku={activeSku}
          selectedNode={selectedNode}
          selectedEdge={selectedEdge}
          allNodes={nodes}
          allEdges={edges}
          inspectorTask={inspectorTask}
          initialTab={inspectorInitialTab}
          onClose={() => {
            setSelectedNodeId(null);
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

      {/* Right Floating Lovart / Jaaz ChatCanvas Design Agent & Checkup Panel */}
      {isAgentPanelOpen && !selectedNode && !selectedEdge && (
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
