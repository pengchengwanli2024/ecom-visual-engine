import { describe, expect, it } from 'vitest';
import { fitArtboardSize } from './artboard';

describe('artboard sizing', () => {
  it('preserves square output', () => {
    expect(fitArtboardSize(768, 768)).toEqual({ width: 640, height: 640 });
  });

  it('preserves 3:4 output used by Ozon tasks', () => {
    expect(fitArtboardSize(768, 1024)).toEqual({ width: 640, height: 853 });
  });
});
