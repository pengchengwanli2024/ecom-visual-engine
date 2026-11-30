import { describe, expect, it } from 'vitest';
import {
  flattenVariablePaths,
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
});
