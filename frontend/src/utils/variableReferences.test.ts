import { describe, expect, it } from 'vitest';
import type { Node } from '@xyflow/react';
import type { CustomNodeData } from '../components/CanvasExtraNodes';
import {
  buildNextVariableBinding,
  collectUpstreamNodes,
  flattenVariablePaths,
  supportsNodeVariableBindings,
  variableBindingKey,
  variableReferenceToken,
} from './variableReferences';

describe('variable references', () => {
  it('flattens nested object and array paths', () => {
    expect(
      flattenVariablePaths({
        product: { name: 'Cup', tags: ['travel', 'steel'] },
        score: 8.7,
      })
    ).toEqual([
      'product.name',
      'product.tags[0]',
      'product.tags[1]',
      'score',
    ]);
  });

  it('creates executable keys and template tokens', () => {
    expect(variableBindingKey('tasks[0].prompt')).toBe('tasks_0_prompt');
    expect(variableBindingKey('8-score')).toBe('value_8_score');
    expect(variableReferenceToken('product_title')).toBe('{{product_title}}');
  });

  it('collects transitive upstream nodes safely across multi-hop and cyclic edges', () => {
    const nodes = [
      { id: 'source' },
      { id: 'brand' },
      { id: 'planner' },
      { id: 'prompt' },
      { id: 'downstream' },
    ];
    const edges = [
      { source: 'source', target: 'planner' },
      { source: 'brand', target: 'planner' },
      { source: 'planner', target: 'prompt' },
      { source: 'prompt', target: 'planner' },
      { source: 'prompt', target: 'downstream' },
    ];
    expect(
      collectUpstreamNodes('prompt', nodes, edges).map((item) => item.id)
    ).toEqual(['source', 'brand', 'planner']);
    expect(supportsNodeVariableBindings('promptNode')).toBe(true);
    expect(supportsNodeVariableBindings('renderNode')).toBe(false);
  });

  it('generates collision-free variable bindings from the first upstream node', () => {
    const sourceNode: Node<CustomNodeData> = {
      id: 'src-1',
      type: 'sourceNode',
      position: { x: 0, y: 0 },
      data: { skuId: 'sku-1' },
    };
    const first = buildNextVariableBinding([], [sourceNode], () => 'bind-1');
    expect(first).toEqual({
      id: 'bind-1',
      key: 'sku_code',
      sourceNodeId: 'src-1',
      path: 'sku_code',
      required: true,
    });
    const second = buildNextVariableBinding(
      [first!],
      [sourceNode],
      () => 'bind-2'
    );
    expect(second?.key).toBe('sku_code_2');
    expect(buildNextVariableBinding([], [])).toBeNull();
  });
});
