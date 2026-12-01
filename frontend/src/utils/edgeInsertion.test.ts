import { describe, expect, it } from 'vitest';
import type { Edge } from '@xyflow/react';
import {
  handlePortKind,
  handlesAreCompatible,
  insertableModulesForEdge,
  insertionHandles,
} from './edgeInsertion';
import type { NodeModuleDefinition } from '../types/workbench';

function edge(
  sourceHandle: string,
  targetHandle: string,
): Edge {
  return {
    id: 'edge-1',
    source: 'source',
    target: 'target',
    sourceHandle,
    targetHandle,
  };
}

const modules: NodeModuleDefinition[] = [
  {
    key: 'condition',
    nodeType: 'conditionNode',
    category: 'logic',
    name: '条件分支',
    subtitle: 'Condition',
    description: '',
    badge: 'IF',
  },
  {
    key: 'translate',
    nodeType: 'translateNode',
    category: 'ai',
    name: '多语转译',
    subtitle: 'Translate',
    description: '',
    badge: 'I18N',
  },
  {
    key: 'render',
    nodeType: 'renderNode',
    category: 'generate',
    name: '生成任务',
    subtitle: 'Render',
    description: '',
    badge: 'IMG',
  },
];

describe('edge insertion', () => {
  it('normalizes semantic aliases without hiding incompatible types', () => {
    expect(handlePortKind('translate-in')).toBe('plan');
    expect(handlePortKind('merge-out')).toBe('flow');
    expect(handlePortKind('render-out')).toBe('asset');
    expect(handlesAreCompatible('plan-out', 'translate-in')).toBe(true);
    expect(handlesAreCompatible('image-out', 'brand-in')).toBe(false);
  });

  it('finds handles that preserve both sides of the original edge', () => {
    expect(insertionHandles('conditionNode', edge('flow-out', 'flow-in'))).toEqual(
      {
        inputHandle: 'flow-in',
        outputHandle: 'true-out',
      },
    );
    expect(
      insertionHandles('translateNode', edge('plan-out', 'plan-in')),
    ).toEqual({
      inputHandle: 'translate-in',
      outputHandle: 'translate-out',
    });
    expect(
      insertionHandles('renderNode', edge('plan-out', 'plan-in')),
    ).toBeNull();
  });

  it('only offers modules that preserve the edge port kinds', () => {
    expect(
      insertableModulesForEdge(edge('flow-out', 'flow-in'), modules).map(
        (module) => module.key,
      ),
    ).toEqual(['condition']);
    expect(
      insertableModulesForEdge(edge('plan-out', 'plan-in'), modules).map(
        (module) => module.key,
      ),
    ).toEqual(['translate']);
  });
});
