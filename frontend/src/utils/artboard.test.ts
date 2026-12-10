import { describe, expect, it } from 'vitest';
import type { CountryLocalePreset, LayoutTemplate } from '../types/workbench';
import {
  fitArtboardSize,
  formatKonvaTextForDirection,
  getBoxForSafeArea,
  getScrimForSafeArea,
  normalizedSafeAreaBox,
  requestedArtboardSize,
  resolveKonvaLayoutForLocale,
} from './artboard';

describe('artboard sizing and locale layout', () => {
  it('preserves square output', () => {
    expect(fitArtboardSize(768, 768)).toEqual({ width: 640, height: 640 });
  });

  it('preserves 3:4 output used by Ozon tasks', () => {
    expect(fitArtboardSize(768, 1024)).toEqual({ width: 640, height: 853 });
  });

  it('uses exact integer dimensions for an explicit portrait or landscape ratio', () => {
    expect(requestedArtboardSize('3:4', 520)).toEqual({ width: 390, height: 520 });
    expect(requestedArtboardSize('16:9', 640)).toEqual({ width: 640, height: 360 });
    expect(requestedArtboardSize(undefined, 520)).toBeNull();
    expect(requestedArtboardSize('0:4', 520)).toBeNull();
  });

  it('maps legacy template pixels to the same safe area as a normalized template', () => {
    const normalized = { x: 0.05, y: 0.1, w: 0.4, h: 0.85 };
    expect(normalizedSafeAreaBox({ x: 32, y: 64, w: 256, h: 544 })).toEqual(normalized);
    expect(normalizedSafeAreaBox(normalized)).toEqual(normalized);
  });

  it('wraps RTL text in Unicode embedding markers and leaves LTR untouched', () => {
    expect(formatKonvaTextForDirection('38mm طحن دقيق', 'rtl')).toBe(
      '\u202B38mm طحن دقيق\u202C'
    );
    expect(formatKonvaTextForDirection('Precision 38mm', 'ltr')).toBe(
      'Precision 38mm'
    );
    expect(formatKonvaTextForDirection('', 'rtl')).toBe('');
  });

  it('resolves Arabic RTL right-side safe area and Russian bottom bar with overrides', () => {
    const baseTemplate: LayoutTemplate = {
      id: 'tpl-1',
      name: '默认左文',
      description: '',
      safe_area: 'left',
      safe_area_box: { x: 0.04, y: 0.14, w: 0.38, h: 0.72 },
      locale_code: 'en',
      konva_schema: {
        titleFontSize: 44,
        subFontSize: 22,
        titleColor: '#FFFFFF',
        subColor: '#E5E7EB',
        badgeBg: '#13151C',
        accentColor: '#E5A93C',
        fontFamily: '"Plus Jakarta Sans", sans-serif',
        align: 'left',
        overlayScrim: 'dark_left',
      },
      updated_at: '2026-12-03T00:00:00Z',
    };

    const arLocale: CountryLocalePreset = {
      code: 'ar',
      nameZh: '阿拉伯语',
      nativeName: 'العربية',
      region: '中东',
      direction: 'rtl',
      preferredSafeArea: 'right',
      preferredAlign: 'right',
      recommendedStyle: 'luxury_minimal',
      defaultTemplateId: 'tpl-ar',
      fontFamily: '"Noto Sans Arabic", sans-serif',
      fontScale: 0.92,
      maxTitleChars: 24,
      maxSubChars: 60,
      layoutHabitTitle: '右向排版',
      layoutHabitSummary: '',
      visualPreference: '',
      culturalNotes: '',
      promptRule: '',
    };

    const arLayout = resolveKonvaLayoutForLocale(arLocale, baseTemplate, true);
    expect(arLayout.isRtl).toBe(true);
    expect(arLayout.effectiveSafeArea).toBe('right');
    expect(arLayout.align).toBe('right');
    expect(arLayout.scrim).toBe('dark_right');
    expect(arLayout.logoCorner).toBe('top-left');
    expect(arLayout.safeAreaBox).toEqual(getBoxForSafeArea('right', 'ar'));

    expect(getScrimForSafeArea('left', 'light_soft')).toBe('light_soft');
    expect(getScrimForSafeArea('bottom', 'dark_left')).toBe('dark_bottom');
  });
});
