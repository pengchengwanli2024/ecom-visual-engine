import { describe, expect, it } from 'vitest';
import type { EditableTextLayer } from '../types/workbench';
import { applyQuickTextCommand } from './textEditRules';

const base: EditableTextLayer = {
  id: 'title',
  role: 'title',
  text: '冬季新品',
  x: 20,
  y: 30,
  width: 260,
  font_size: 30,
  font_weight: 600,
  fill: '#F8FAFC',
  align: 'left',
  rotation: 0,
  locked: false,
};

describe('quick text edit rules', () => {
  it('combines sizing, weight, alignment and color commands', () => {
    const next = applyQuickTextCommand(base, '放大 加粗 居中 金色');

    expect(next.font_size).toBe(36);
    expect(next.font_weight).toBe(800);
    expect(next.align).toBe('center');
    expect(next.fill).toBe('#D4A72C');
    expect(next.text).toBe('冬季新品');
  });

  it('reduces size and supports right alignment', () => {
    const next = applyQuickTextCommand(base, '缩小 右对齐');

    expect(next.font_size).toBe(25);
    expect(next.align).toBe('right');
  });
});
