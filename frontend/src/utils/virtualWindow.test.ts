import { describe, expect, it } from 'vitest';
import { calculateVirtualWindow } from './virtualWindow';

describe('virtual window', () => {
  it('renders only viewport rows plus overscan', () => {
    expect(
      calculateVirtualWindow({
        rowCount: 1000,
        scrollTop: 5000,
        viewportHeight: 800,
        rowHeight: 100,
        overscan: 3,
      })
    ).toEqual({
      start: 47,
      end: 62,
      topPadding: 4700,
      bottomPadding: 93800,
      totalHeight: 100000,
    });
  });

  it('clamps an oversized viewport to the row count', () => {
    expect(
      calculateVirtualWindow({
        rowCount: 5,
        scrollTop: 0,
        viewportHeight: 2000,
        rowHeight: 120,
        overscan: 4,
      })
    ).toEqual({
      start: 0,
      end: 5,
      topPadding: 0,
      bottomPadding: 0,
      totalHeight: 600,
    });
  });
});
