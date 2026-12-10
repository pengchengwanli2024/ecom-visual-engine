import type {
  CountryLocalePreset,
  LayoutTemplate,
  SafeAreaPosition,
  SupportedLanguageCode,
} from '../types/workbench';

export function fitArtboardSize(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth = 640
): { width: number; height: number } {
  const safeWidth = Math.max(1, sourceWidth);
  const safeHeight = Math.max(1, sourceHeight);
  return {
    width: targetWidth,
    height: Math.max(
      360,
      Math.min(1200, Math.round((targetWidth * safeHeight) / safeWidth))
    ),
  };
}

export function requestedArtboardSize(
  aspectRatio: string | undefined,
  maxEdge: number,
): { width: number; height: number } | null {
  const match = aspectRatio?.match(/^([1-9]\d?):([1-9]\d?)$/);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  const unit = Math.max(1, Math.floor(maxEdge / Math.max(width, height)));
  return { width: width * unit, height: height * unit };
}

export function normalizedSafeAreaBox(
  box: LayoutTemplate['safe_area_box'],
): LayoutTemplate['safe_area_box'] {
  const { x, y, w, h } = box;
  // Earlier templates stored pixel coordinates on a 640 by 640 canvas.
  if (Math.max(x, y, w, h) <= 1) return box;
  return { x: x / 640, y: y / 640, w: w / 640, h: h / 640 };
}

export interface KonvaLocaleDefaultSpec {
  safeAreaBox: { x: number; y: number; w: number; h: number };
  scrim: 'none' | 'dark_left' | 'dark_right' | 'dark_bottom' | 'light_soft';
  titleLineHeight: number;
  subLineHeight: number;
  letterSpacing: number;
  logoCorner: 'top-left' | 'top-right';
  badgeLabel: string;
}

/**
 * Per-language Konva default layout geometry & typographic rhythm
 * for English, Chinese, Japanese, French, German, Arabic (RTL), and Russian.
 */
export const KONVA_LOCALE_LAYOUT_DEFAULTS: Record<
  SupportedLanguageCode,
  KonvaLocaleDefaultSpec
> = {
  en: {
    safeAreaBox: { x: 0.04, y: 0.14, w: 0.38, h: 0.72 },
    scrim: 'dark_left',
    titleLineHeight: 1.18,
    subLineHeight: 1.42,
    letterSpacing: 0,
    logoCorner: 'top-right',
    badgeLabel: '左文右图 · LTR',
  },
  zh: {
    safeAreaBox: { x: 0.05, y: 0.12, w: 0.36, h: 0.74 },
    scrim: 'dark_left',
    titleLineHeight: 1.24,
    subLineHeight: 1.5,
    letterSpacing: 0.8,
    logoCorner: 'top-right',
    badgeLabel: '主副层次 · LTR',
  },
  ja: {
    safeAreaBox: { x: 0.05, y: 0.11, w: 0.39, h: 0.76 },
    scrim: 'dark_left',
    titleLineHeight: 1.26,
    subLineHeight: 1.52,
    letterSpacing: 0.6,
    logoCorner: 'top-right',
    badgeLabel: '日系克制 · 0.94x',
  },
  fr: {
    safeAreaBox: { x: 0.06, y: 0.16, w: 0.42, h: 0.68 },
    scrim: 'light_soft',
    titleLineHeight: 1.32,
    subLineHeight: 1.52,
    letterSpacing: 0.4,
    logoCorner: 'top-right',
    badgeLabel: '法式留白 · LTR',
  },
  de: {
    safeAreaBox: { x: 0.04, y: 0.1, w: 0.44, h: 0.8 },
    scrim: 'dark_left',
    titleLineHeight: 1.2,
    subLineHeight: 1.42,
    letterSpacing: 0,
    logoCorner: 'top-right',
    badgeLabel: '德式宽栏 · 0.88x',
  },
  ar: {
    safeAreaBox: { x: 0.54, y: 0.12, w: 0.42, h: 0.76 },
    scrim: 'dark_right',
    titleLineHeight: 1.48,
    subLineHeight: 1.62,
    letterSpacing: 0,
    logoCorner: 'top-left',
    badgeLabel: '右向排版 · RTL',
  },
  ru: {
    safeAreaBox: { x: 0.04, y: 0.68, w: 0.92, h: 0.28 },
    scrim: 'dark_bottom',
    titleLineHeight: 1.18,
    subLineHeight: 1.38,
    letterSpacing: 0,
    logoCorner: 'top-right',
    badgeLabel: '底部通栏 · 0.86x',
  },
};

export const KONVA_FONT_PRESETS = [
  { label: 'Plus Jakarta Sans（欧美/通用）', value: '"Plus Jakarta Sans", "DM Sans", sans-serif' },
  { label: 'PingFang / Noto Sans SC（中文）', value: '"PingFang SC", "Noto Sans SC", "Plus Jakarta Sans", sans-serif' },
  { label: 'Noto Sans JP / Yu Gothic（日语）', value: '"Noto Sans JP", "Yu Gothic", "Hiragino Sans", sans-serif' },
  { label: 'Noto Sans Arabic（阿拉伯语 RTL）', value: '"Noto Sans Arabic", "Tahoma", "Arial", sans-serif' },
  { label: 'PT Sans / Cyrillic（俄语西里尔）', value: '"Plus Jakarta Sans", "PT Sans", "Arial", sans-serif' },
  { label: 'Playfair Display（法式衬线编辑）', value: '"Playfair Display", Georgia, serif' },
];

export function getBoxForSafeArea(
  area: SafeAreaPosition,
  code: SupportedLanguageCode
): { x: number; y: number; w: number; h: number } {
  const langDefault = KONVA_LOCALE_LAYOUT_DEFAULTS[code];
  if (area === 'right') {
    return code === 'ar'
      ? langDefault.safeAreaBox
      : { x: 0.56, y: 0.12, w: 0.4, h: 0.76 };
  }
  if (area === 'bottom') {
    return code === 'ru'
      ? langDefault.safeAreaBox
      : { x: 0.04, y: 0.68, w: 0.92, h: 0.28 };
  }
  if (area === 'top') {
    return { x: 0.05, y: 0.05, w: 0.9, h: 0.26 };
  }
  return code === 'en' || code === 'zh' || code === 'ja' || code === 'fr' || code === 'de'
    ? langDefault.safeAreaBox
    : { x: 0.04, y: 0.14, w: 0.38, h: 0.72 };
}

export function getScrimForSafeArea(
  area: SafeAreaPosition,
  fallback: KonvaLocaleDefaultSpec['scrim']
): KonvaLocaleDefaultSpec['scrim'] {
  if (area === 'right') return 'dark_right';
  if (area === 'bottom') return 'dark_bottom';
  if (area === 'left') return fallback === 'light_soft' ? 'light_soft' : 'dark_left';
  return fallback;
}

/**
 * Wrap Arabic/RTL text with Unicode Right-to-Left Embedding markers so mixed
 * Arabic words and Latin/numeric specs (e.g. 38mm) flow cleanly in Konva Text.
 */
export function formatKonvaTextForDirection(
  text: string,
  direction: 'ltr' | 'rtl'
): string {
  if (!text) return '';
  if (direction === 'rtl') {
    return `\u202B${text}\u202C`;
  }
  return text;
}

export function resolveKonvaLayoutForLocale(
  locale: CountryLocalePreset,
  template: LayoutTemplate,
  useLocaleOverrides: boolean
) {
  const spec = KONVA_LOCALE_LAYOUT_DEFAULTS[locale.code] ?? KONVA_LOCALE_LAYOUT_DEFAULTS.en;
  const isRtl = locale.direction === 'rtl';

  const effectiveSafeArea: SafeAreaPosition = useLocaleOverrides
    ? locale.preferredSafeArea
    : isRtl && template.safe_area === 'left'
    ? 'right'
    : template.safe_area;

  const safeAreaBox =
    useLocaleOverrides && template.safe_area !== effectiveSafeArea
      ? getBoxForSafeArea(effectiveSafeArea, locale.code)
      : useLocaleOverrides && template.locale_code !== locale.code
      ? getBoxForSafeArea(effectiveSafeArea, locale.code)
      : normalizedSafeAreaBox(template.safe_area_box);

  const align: 'left' | 'right' | 'center' = isRtl
    ? 'right'
    : useLocaleOverrides
    ? locale.preferredAlign
    : template.konva_schema.align;

  const scrim =
    template.konva_schema.overlayScrim && template.konva_schema.overlayScrim !== 'none'
      ? useLocaleOverrides && template.safe_area !== effectiveSafeArea
        ? getScrimForSafeArea(effectiveSafeArea, spec.scrim)
        : template.konva_schema.overlayScrim
      : useLocaleOverrides
      ? getScrimForSafeArea(effectiveSafeArea, spec.scrim)
      : 'none';

  const fontFamily = useLocaleOverrides
    ? locale.fontFamily || template.konva_schema.fontFamily || '"Plus Jakarta Sans", sans-serif'
    : template.konva_schema.fontFamily || locale.fontFamily;

  return {
    isRtl,
    effectiveSafeArea,
    safeAreaBox,
    align,
    scrim,
    fontFamily,
    titleLineHeight: isRtl ? Math.max(1.42, spec.titleLineHeight) : spec.titleLineHeight,
    subLineHeight: isRtl ? Math.max(1.55, spec.subLineHeight) : spec.subLineHeight,
    letterSpacing: spec.letterSpacing,
    logoCorner: isRtl ? ('top-left' as const) : spec.logoCorner,
  };
}
