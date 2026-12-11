import type { Edge, Node } from '@xyflow/react';
import type { CustomNodeData } from '../components/CanvasExtraNodes';
import type { CanvasJson, RenderTask } from '../types/workbench';

export const TASK_PATCH_FIELDS = [
  'positive_prompt',
  'camera_movement',
  'safe_area',
  'aspect_ratio',
  'overlay_copy_title',
  'overlay_copy_sub',
] as const;

export type TaskPatchField = (typeof TASK_PATCH_FIELDS)[number];

export interface WorkflowGraphNode {
  id: string;
  type?: string;
}

export interface WorkflowGraphEdge {
  source: string;
  target: string;
}

export interface TopologicalWorkflowResult {
  order: string[];
  cycleNodeIds: string[];
}

export interface CanvasHistorySnapshot {
  nodes: Node<CustomNodeData>[];
  edges: Edge[];
}

export function defaultEdgeColor(sourceHandle?: string | null): string {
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

export function buildEdgeLabelProps(label?: string) {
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

export function cloneCanvasSnapshot(
  nodes: Node<CustomNodeData>[],
  edges: Edge[],
): CanvasHistorySnapshot {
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

/**
 * Single-Source-of-Truth serializer: persists node positions, edge topology,
 * node configuration, and variable mappings while stripping runtime task status,
 * QA scores, and output URLs.
 */
export function serializeCanvasJson(
  skuId: string,
  nodeList: Node<CustomNodeData>[],
  edgeList: Edge[],
): CanvasJson {
  return {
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
        ...(n.data.planMapping ? { planMapping: n.data.planMapping } : {}),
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
        ...(n.data.pinColor ? { pinColor: n.data.pinColor } : {}),
        ...(Array.isArray(n.data.referenceNodeIds) && n.data.referenceNodeIds.length > 0
          ? { referenceNodeIds: n.data.referenceNodeIds.slice(0, 20) }
          : {}),
        ...(Array.isArray(n.data.nodeIds)
          ? { nodeIds: n.data.nodeIds }
          : {}),
        ...(n.data.color ? { color: n.data.color } : {}),
        ...(typeof n.data.width === 'number' ? { width: n.data.width } : {}),
        ...(typeof n.data.height === 'number' ? { height: n.data.height } : {}),
        ...(n.data.templateId !== undefined ? { templateId: n.data.templateId } : {}),
        ...(n.data.templateName !== undefined ? { templateName: n.data.templateName } : {}),
        ...(n.data.collapsed !== undefined ? { collapsed: n.data.collapsed } : {}),
        ...(n.data.summary !== undefined ? { summary: n.data.summary } : {}),
        ...(typeof n.data.topK === 'number' ? { topK: n.data.topK } : {}),
        ...(Array.isArray(n.data.selectedNodeIds) && n.data.selectedNodeIds.length > 0
          ? { selectedNodeIds: n.data.selectedNodeIds }
          : {}),
        ...(Array.isArray(n.data.selectedTaskIds) && n.data.selectedTaskIds.length > 0
          ? { selectedTaskIds: n.data.selectedTaskIds }
          : {}),
        ...(n.data.note !== undefined ? { note: n.data.note } : {}),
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
  };
}

/**
 * Stable topological order for executable workflow nodes.
 * Disconnected nodes stay runnable, while edges to unknown nodes are ignored.
 */
export function topologicalWorkflowOrder(
  nodes: WorkflowGraphNode[],
  edges: WorkflowGraphEdge[],
): TopologicalWorkflowResult {
  const executableNodes = nodes.filter((node) => node.type !== 'groupNode');
  const ids = new Set(executableNodes.map((node) => node.id));
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of executableNodes) {
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue;
    outgoing.get(edge.source)?.push(edge.target);
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  }

  const queue = executableNodes
    .filter((node) => (indegree.get(node.id) ?? 0) === 0)
    .map((node) => node.id);
  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    order.push(current);
    for (const target of outgoing.get(current) ?? []) {
      const nextDegree = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, nextDegree);
      if (nextDegree === 0) queue.push(target);
    }
  }

  return {
    order,
    cycleNodeIds: executableNodes
      .filter((node) => !order.includes(node.id))
      .map((node) => node.id),
  };
}

export function samePatchValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

export function captureAiPatchBaseline(
  nodeData: CustomNodeData,
  taskPayload: RenderTask['prompt_payload'] | null | undefined,
  nodePatch?: Record<string, unknown> | null,
  taskPatch?: Record<string, unknown> | null,
): {
  nodeBefore?: Record<string, unknown>;
  taskBefore?: Record<string, unknown>;
} {
  const nodeBefore = nodePatch
    ? Object.fromEntries(
        Object.keys(nodePatch).map((key) => [
          key,
          nodeData[key as keyof CustomNodeData],
        ]),
      )
    : undefined;
  const taskBefore =
    taskPatch && taskPayload
      ? Object.fromEntries(
          TASK_PATCH_FIELDS.filter((key) => key in taskPatch).map((key) => [
            key,
            taskPayload[key],
          ]),
        )
      : undefined;
  return { nodeBefore, taskBefore };
}

export function detectAiPatchConflicts(params: {
  taskBefore?: Record<string, unknown>;
  nodeBefore?: Record<string, unknown>;
  currentTaskPayload?: RenderTask['prompt_payload'] | null;
  currentNodeData: CustomNodeData;
}): string[] {
  const conflicts: string[] = [];
  for (const [key, original] of Object.entries(params.taskBefore || {})) {
    if (
      params.currentTaskPayload &&
      !samePatchValue(
        params.currentTaskPayload[
          key as keyof RenderTask['prompt_payload']
        ],
        original,
      )
    ) {
      conflicts.push(`task.${key}`);
    }
  }
  for (const [key, original] of Object.entries(params.nodeBefore || {})) {
    if (
      !samePatchValue(
        params.currentNodeData[key as keyof CustomNodeData],
        original,
      )
    ) {
      conflicts.push(`node.${key}`);
    }
  }
  return conflicts;
}

export function buildAiPatchRecordInput(params: {
  nodeId: string;
  patchId?: string;
  action: 'APPLIED' | 'REVERTED';
  taskPatch?: Record<string, unknown> | null;
  nodeDataPatch?: Record<string, unknown> | null;
  taskBefore?: Record<string, unknown>;
  nodeDataBefore?: Record<string, unknown>;
}): {
  node_id: string;
  patch_id: string;
  action: 'APPLIED' | 'REVERTED';
  source_type: 'node_and_task' | 'task' | 'node';
  before: Record<string, unknown>;
  after: Record<string, unknown>;
} | null {
  if (!params.patchId) return null;
  const before = {
    ...(params.taskBefore || {}),
    ...(params.nodeDataBefore || {}),
  };
  const after = {
    ...Object.fromEntries(
      Object.entries(params.taskPatch || {}).filter(([key]) => key !== 'enqueue'),
    ),
    ...(params.nodeDataPatch || {}),
  };
  if (Object.keys(before).length === 0 && Object.keys(after).length === 0) {
    return null;
  }
  return {
    node_id: params.nodeId,
    patch_id: params.patchId,
    action: params.action,
    source_type:
      params.taskPatch && params.nodeDataPatch
        ? 'node_and_task'
        : params.taskPatch
          ? 'task'
          : 'node',
    before,
    after,
  };
}

export function splitHistoryRevertPatch(before: Record<string, unknown>): {
  taskUpdate: Record<string, unknown>;
  nodeUpdate: Record<string, unknown>;
} {
  const taskUpdate: Record<string, unknown> = {};
  const nodeUpdate: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(before)) {
    if ((TASK_PATCH_FIELDS as readonly string[]).includes(key)) {
      taskUpdate[key] = value;
    } else {
      nodeUpdate[key] = value;
    }
  }
  return { taskUpdate, nodeUpdate };
}
