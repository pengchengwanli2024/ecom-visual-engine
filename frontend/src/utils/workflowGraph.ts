export interface WorkflowGraphNode {
  id: string;
}

export interface WorkflowGraphEdge {
  source: string;
  target: string;
}

export interface TopologicalWorkflowResult {
  order: string[];
  cycleNodeIds: string[];
}

/**
 * Stable topological order for executable workflow nodes.
 * Disconnected nodes stay runnable, while edges to unknown nodes are ignored.
 */
export function topologicalWorkflowOrder(
  nodes: WorkflowGraphNode[],
  edges: WorkflowGraphEdge[],
): TopologicalWorkflowResult {
  const ids = new Set(nodes.map((node) => node.id));
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of nodes) {
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue;
    outgoing.get(edge.source)?.push(edge.target);
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  }

  const queue = nodes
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
    cycleNodeIds: nodes
      .filter((node) => !order.includes(node.id))
      .map((node) => node.id),
  };
}
