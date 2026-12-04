import type { Node } from '@xyflow/react';
import type {
  CustomNodeData,
  NodeVariableBinding,
} from '../components/CanvasExtraNodes';

export const VARIABLE_BINDING_NODE_TYPES = [
  'llmNode',
  'promptNode',
  'customNode',
  'conditionNode',
  'codeNode',
  'mergeNode',
  'httpNode',
  'translateNode',
] as const;

export type VariablePathOption = {
  value: string;
  label: string;
};

const COMMON_NODE_PATHS: Record<string, string[]> = {
  triggerNode: ['sku_code', 'product_name', 'trigger_mode', 'triggered_at'],
  sourceNode: [
    'sku_code',
    'product_name',
    'selling_points',
    'source_images',
    'competitor_images',
    'target_lang',
  ],
  brandNode: [
    'name',
    'palette.primary',
    'palette.accent',
    'lighting_style',
    'camera_lens',
    'negative_prompts',
  ],
  plannerNode: [
    'sku.product_name',
    'brand.name',
    'tasks[0].title',
    'tasks[0].prompt_payload.positive_prompt',
    'tasks[0].prompt_payload.safe_area',
  ],
  translateNode: ['title', 'sub', 'lang', 'direction'],
  codeNode: ['variables', 'upstream'],
  mergeNode: ['merged', 'branch_count', 'mode'],
  httpNode: ['status', 'body', 'ok'],
};

function pathLabel(path: string): string {
  return path.replace(/\./g, ' → ').replace(/\[(\d+)\]/g, ' [$1]');
}

export function variableBindingKey(value: string): string {
  const normalized = value
    .trim()
    .replace(/\[(\d+)\]/g, '_$1')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  if (!normalized) return 'upstream_value';
  return /^[A-Za-z_]/.test(normalized) ? normalized : `value_${normalized}`;
}

export function flattenVariablePaths(
  value: unknown,
  prefix = '',
  depth = 0,
  limit = 40
): string[] {
  if (limit <= 0 || depth > 5) return [];
  if (value === null || value === undefined || typeof value !== 'object') {
    return prefix ? [prefix] : [];
  }
  if (Array.isArray(value)) {
    const paths: string[] = [];
    for (let index = 0; index < value.length && paths.length < limit; index += 1) {
      const child = `${prefix}[${index}]`;
      paths.push(
        ...flattenVariablePaths(
          value[index],
          child,
          depth + 1,
          limit - paths.length
        )
      );
    }
    return paths;
  }
  const paths: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (paths.length >= limit) break;
    const childPath = prefix ? `${prefix}.${key}` : key;
    const nested = flattenVariablePaths(
      child,
      childPath,
      depth + 1,
      limit - paths.length
    );
    if (nested.length > 0) paths.push(...nested);
    else paths.push(childPath);
  }
  return paths;
}

export function variablePathOptions(
  node: Node<CustomNodeData> | undefined
): VariablePathOption[] {
  if (!node) return [];
  const runtimePaths = flattenVariablePaths(node.data.runState?.output);
  const commonPaths = COMMON_NODE_PATHS[node.type || 'customNode'] ?? [];
  return Array.from(new Set([...runtimePaths, ...commonPaths])).map((value) => ({
    value,
    label: pathLabel(value),
  }));
}

export function variableReferenceToken(key: string): string {
  return `{{${key}}}`;
}

export function supportsNodeVariableBindings(
  nodeType?: string | null
): boolean {
  return Boolean(
    nodeType &&
      (VARIABLE_BINDING_NODE_TYPES as readonly string[]).includes(nodeType)
  );
}

export function collectUpstreamNodes<T extends { id: string }>(
  targetNodeId: string | null | undefined,
  allNodes: T[],
  allEdges: Array<{ source: string; target: string }>
): T[] {
  if (!targetNodeId) return [];
  const found = new Set<string>();
  const stack = allEdges
    .filter((edge) => edge.target === targetNodeId)
    .map((edge) => edge.source);
  while (stack.length > 0) {
    const sourceId = stack.pop();
    if (!sourceId || sourceId === targetNodeId || found.has(sourceId)) continue;
    found.add(sourceId);
    stack.push(
      ...allEdges
        .filter((edge) => edge.target === sourceId)
        .map((edge) => edge.source)
    );
  }
  return allNodes.filter((node) => found.has(node.id));
}

export function buildNextVariableBinding(
  existingBindings: NodeVariableBinding[],
  upstreamNodes: Node<CustomNodeData>[],
  idFactory?: (sequence: number) => string
): NodeVariableBinding | null {
  const source = upstreamNodes[0];
  if (!source) return null;
  const path = variablePathOptions(source)[0]?.value || '';
  const existingKeys = new Set(existingBindings.map((binding) => binding.key));
  const baseKey = variableBindingKey(
    path || `upstream_${existingBindings.length + 1}`
  );
  let key = baseKey;
  let suffix = 2;
  while (existingKeys.has(key)) {
    key = `${variableBindingKey(path || 'upstream')}_${suffix}`;
    suffix += 1;
  }
  const sequence = existingBindings.length + 1;
  const id = idFactory
    ? idFactory(sequence)
    : typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `binding-${Date.now()}-${sequence}`;
  return {
    id,
    key,
    sourceNodeId: source.id,
    path,
    required: true,
  };
}
