import type { Edge } from '@xyflow/react';
import type {
  CanvasNodeType,
  NodeModuleDefinition,
} from '../types/workbench';

interface NodeHandles {
  inputs: string[];
  outputs: string[];
}

const NODE_HANDLES: Record<CanvasNodeType, NodeHandles> = {
  triggerNode: { inputs: [], outputs: ['flow-out'] },
  sourceNode: { inputs: [], outputs: ['image-out'] },
  brandNode: { inputs: [], outputs: ['brand-out'] },
  llmNode: { inputs: ['flow-in'], outputs: ['llm-out'] },
  plannerNode: { inputs: ['image-in', 'brand-in'], outputs: ['plan-out'] },
  promptNode: { inputs: ['flow-in'], outputs: ['prompt-out'] },
  translateNode: { inputs: ['translate-in'], outputs: ['translate-out'] },
  conditionNode: {
    inputs: ['flow-in'],
    outputs: ['true-out', 'false-out'],
  },
  codeNode: { inputs: ['flow-in'], outputs: ['code-out'] },
  mergeNode: { inputs: ['branch-a', 'branch-b'], outputs: ['merge-out'] },
  renderNode: { inputs: ['plan-in'], outputs: ['render-out'] },
  httpNode: { inputs: ['flow-in'], outputs: ['http-out'] },
  exportNode: { inputs: ['export-in'], outputs: [] },
  customNode: { inputs: ['flow-in'], outputs: ['flow-out'] },
};

const PORT_KIND_ALIASES: Record<string, string> = {
  translate: 'plan',
  true: 'flow',
  false: 'flow',
  branch: 'flow',
  merge: 'flow',
  http: 'flow',
  llm: 'text',
  code: 'text',
  render: 'asset',
  export: 'asset',
};

export function handlePortKind(handle?: string | null): string {
  const prefix = String(handle || '').split('-', 1)[0];
  return PORT_KIND_ALIASES[prefix] || prefix;
}

export function handlesAreCompatible(
  sourceHandle?: string | null,
  targetHandle?: string | null,
): boolean {
  const sourceKind = handlePortKind(sourceHandle);
  const targetKind = handlePortKind(targetHandle);
  return Boolean(sourceKind && targetKind && sourceKind === targetKind);
}

export function insertionHandles(
  nodeType: CanvasNodeType,
  edge: Edge,
): { inputHandle: string; outputHandle: string } | null {
  const handles = NODE_HANDLES[nodeType];
  if (!handles) return null;
  const sourceKind = handlePortKind(edge.sourceHandle);
  const targetKind = handlePortKind(edge.targetHandle);
  const inputHandle = handles.inputs.find(
    (handle) => handlePortKind(handle) === sourceKind,
  );
  const outputHandle = handles.outputs.find(
    (handle) => handlePortKind(handle) === targetKind,
  );
  if (!inputHandle || !outputHandle) return null;
  return { inputHandle, outputHandle };
}

export function insertableModulesForEdge(
  edge: Edge,
  modules: NodeModuleDefinition[],
): NodeModuleDefinition[] {
  return modules.filter((module) => insertionHandles(module.nodeType, edge));
}
