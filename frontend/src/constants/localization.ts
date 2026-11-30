import type {
  CopyStyleKey,
  CountryLocalePreset,
  SupportedLanguageCode,
} from '../types/workbench';

export type LanguageConfig = CountryLocalePreset;

export interface CopyStyleConfig {
  key: CopyStyleKey;
  label: string;
  shortDesc: string;
  promptRule: string;
}

/**
 * Built-in country-specific localization, typography, layout & visual habit presets.
 * Users can edit and persist overrides per country in the workbench store.
 */
export const DEFAULT_COUNTRY_LOCALE_PRESETS: CountryLocalePreset[] = [
  {
    code: 'en',
    nameZh: '英语',
    nativeName: 'English',
    region: 'US / UK · Amazon & DTC',
    direction: 'ltr',
    preferredSafeArea: 'left',
    preferredAlign: 'left',
    recommendedStyle: 'direct_conversion',
    defaultTemplateId: 'tpl_left_hero',
    fontFamily: '"Plus Jakarta Sans", "DM Sans", sans-serif',
    fontScale: 1.0,
    maxTitleChars: 28,
    maxSubChars: 64,
    layoutHabitTitle: '欧美 2 秒扫描 · 左文右图黄金三分构图',
    layoutHabitSummary:
      '核心卖点置于画布左侧留白区，标题采用 Title Case 大写节奏，副标题用短竖线或中点列出硬核规格参数，留白面积 ≥ 32%。',
    visualPreference:
      '自然冷暖平衡棚拍、高对比材质细节、干净中性石材或实木背景，拒绝杂乱促销贴纸。',
    culturalNotes:
      '避免中式直译与夸大词汇（如 Best/No.1），计量单位优先兼顾公制与英制（mm/inch、oz/ml）。',
    promptRule:
      'Use crisp, native US/UK e-commerce English (Amazon/DTC brand level). Avoid Chinglish, keep headlines punchy in Title Case, and preserve exact metric/technical specs.',
  },
  {
    code: 'zh',
    nameZh: '中文',
    nativeName: '简体中文',
    region: 'CN · 天猫 / 京东 / 独立品牌',
    direction: 'ltr',
    preferredSafeArea: 'left',
    preferredAlign: 'left',
    recommendedStyle: 'luxury_minimal',
    defaultTemplateId: 'tpl_left_hero',
    fontFamily: '"PingFang SC", "Noto Sans SC", "Plus Jakarta Sans", sans-serif',
    fontScale: 1.0,
    maxTitleChars: 14,
    maxSubChars: 30,
    layoutHabitTitle: '国内品牌主图 · 强主副层次与卖点短句',
    layoutHabitSummary:
      '主标题控制在 6–12 字高识别短句，副标题以中点「·」串联 2 个核心差异化参数，配合品牌角标强化信任感。',
    visualPreference:
      '高质感材质微距、温润暖调或极简暗调高级感，主图视觉主体居中偏右并保持干净留白区。',
    culturalNotes:
      '遵守广告法禁用极限词（如“第一/最/国家级”），突出工艺参数、材质等级与生活场景仪式感。',
    promptRule:
      '使用凝练有张力的品牌电商简体中文，主标题控制在 6–12 字，副标题用中点「·」分隔核心卖点，避免冗长口水话与极限违禁词。',
  },
  {
    code: 'ja',
    nameZh: '日语',
    nativeName: '日本語',
    region: 'JP · Amazon Japan / 楽天 / DTC',
    direction: 'ltr',
    preferredSafeArea: 'left',
    preferredAlign: 'left',
    recommendedStyle: 'luxury_minimal',
    defaultTemplateId: 'tpl_left_hero',
    fontFamily: '"Noto Sans JP", "Yu Gothic", "Hiragino Sans", sans-serif',
    fontScale: 0.94,
    maxTitleChars: 24,
    maxSubChars: 52,
    layoutHabitTitle: '日系商品详情页 · 克制呼吸感与高信息密度',
    layoutHabitSummary:
      '标题保持短句与礼貌克制语气，副标题用中点或竖线排列材质、尺寸和使用场景，避免拥挤促销贴纸。',
    visualPreference:
      '柔和自然光、低饱和木色与米白色场景，强调收纳、尺寸、材质触感和日常使用细节。',
    culturalNotes:
      '使用自然的现代商业日语，避免直译中文口号；数字与单位清晰分隔，敬语程度保持统一。',
    promptRule:
      'Write natural Japanese e-commerce copy for Amazon Japan and Rakuten. Keep the tone concise, polite, and product-led, with clear material, size, and usage details while avoiding literal Chinese-style slogans.',
  },
  {
    code: 'fr',
    nameZh: '法语',
    nativeName: 'Français',
    region: 'FR / EU · 法式轻奢与生活美学',
    direction: 'ltr',
    preferredSafeArea: 'left',
    preferredAlign: 'left',
    recommendedStyle: 'luxury_minimal',
    defaultTemplateId: 'tpl_fr_editorial',
    fontFamily: '"Plus Jakarta Sans", "DM Sans", sans-serif',
    fontScale: 0.94,
    maxTitleChars: 30,
    maxSubChars: 68,
    layoutHabitTitle: '法式杂志编辑感 · 大面积呼吸留白',
    layoutHabitSummary:
      '偏好克制的低饱和优雅构图，左置或居中对称留白，行距偏宽（1.35x），强调工艺叙事与材质质感而非硬广叫卖。',
    visualPreference:
      '柔光自然窗影、暖石灰/米白/陶土低饱和中性色调，强调法式生活松弛感与设计品味。',
    culturalNotes:
      '严格校验法语重音符号（é, è, ê, à, ç, ô）及阴阳性单复数一致，文案偏长时适当精简短语防溢出。',
    promptRule:
      'Write natural, idiomatic French e-commerce copy with 100% accurate diacritics (é, è, ê, à, ç, ô) and gender/number agreement. Keep phrasing elegant and compact to prevent line-wrap overflow.',
  },
  {
    code: 'de',
    nameZh: '德语',
    nativeName: 'Deutsch',
    region: 'DE / DACH · 精密工程与理性数据',
    direction: 'ltr',
    preferredSafeArea: 'left',
    preferredAlign: 'left',
    recommendedStyle: 'tech_precision',
    defaultTemplateId: 'tpl_de_precision',
    fontFamily: '"Plus Jakarta Sans", "DM Sans", sans-serif',
    fontScale: 0.88,
    maxTitleChars: 26,
    maxSubChars: 60,
    layoutHabitTitle: '德式工业网格 · 理性参数与左对齐规范',
    layoutHabitSummary:
      '德语复合词较长，字号自动按 0.88 系数微缩防止断词；左侧模块化留白对齐，强调精确公差、质保与环保材质指标。',
    visualPreference:
      '精准中性 5400K 影棚布光、冷灰石材/阳极金属细节，克制理性、极少情绪化装饰。',
    culturalNotes:
      '所有德语名词首字母必须大写，严格保留变音符（ä, ö, ü, ß）；避免空洞形容词与感叹号。',
    promptRule:
      'Write precise, trustworthy German e-commerce copy with accurate noun capitalization and umlauts (ä, ö, ü, ß). Prefer concise words over overly long compound nouns so headlines never clip inside narrow layout safe areas.',
  },
  {
    code: 'ar',
    nameZh: '阿拉伯语',
    nativeName: 'العربية',
    region: 'MENA / GCC · 阿联酋与沙特高端市场',
    direction: 'rtl',
    preferredSafeArea: 'right',
    preferredAlign: 'right',
    recommendedStyle: 'luxury_minimal',
    defaultTemplateId: 'tpl_ar_rtl_luxury',
    fontFamily: '"Noto Sans Arabic", "Tahoma", "Arial", sans-serif',
    fontScale: 0.96,
    maxTitleChars: 26,
    maxSubChars: 58,
    layoutHabitTitle: '中东 RTL 右向尊享构图 · 右文左图黑金视觉',
    layoutHabitSummary:
      '严格遵循从右向左（RTL）阅读习惯：产品主体置于画面左侧，品牌徽标与文案安全区默认居右并右对齐，行高加宽至 1.45 保证连笔清晰不粘连。',
    visualPreference:
      '中东高净值消费者偏爱深黑/沙金/暖岩质感、金属光泽与礼盒尊享氛围，高对比金色/象牙白字体醒目且具仪式感。',
    culturalNotes:
      '使用现代标准商业阿拉伯语（العربية الفصحى），数字与英文型号保持清晰隔离；注意文化禁忌，避免含酒精或不当人物元素。',
    promptRule:
      'Write fluent, modern standard commercial Arabic (العربية الفصحى المعاصرة) tailored for GCC/MENA luxury & e-commerce shoppers. Keep RTL reading flow natural, ensure accurate spelling and connected script integrity, and keep numeric measurements clear.',
  },
  {
    code: 'ru',
    nameZh: '俄语',
    nativeName: 'Русский',
    region: 'RU / CIS · Ozon & Wildberries 实战排版',
    direction: 'ltr',
    preferredSafeArea: 'bottom',
    preferredAlign: 'left',
    recommendedStyle: 'direct_conversion',
    defaultTemplateId: 'tpl_ru_ozon_strip',
    fontFamily: '"Plus Jakarta Sans", "PT Sans", "Arial", sans-serif',
    fontScale: 0.86,
    maxTitleChars: 28,
    maxSubChars: 62,
    layoutHabitTitle: '俄语 Ozon 信息卡片 · 紧凑字号 + 底部/左侧高对比条',
    layoutHabitSummary:
      '西里尔字母平均比英文长 25%，采用 0.86 自适应字号系数与底部通栏（或左侧宽留白）高对比深色衬底，确保核心参数与卖点一眼可见。',
    visualPreference:
      '高清晰度实物细节 + 明确结构剖面/耐用性展示，偏好高对比深色信息条或冷暖分明的实景应用图。',
    culturalNotes:
      '确保俄语格变（падежи）语法 100% 准确，优先突出材质强度、低温/长期耐用性与完整配件清单。',
    promptRule:
      'Write authentic, grammatically accurate Russian e-commerce copy (Ozon / Wildberries / premium DTC grade) with correct Cyrillic cases and natural phrasing. Keep character count compact so Cyrillic strings stay balanced inside the safe area.',
  },
];

// Backward-compatible export used across components
export const SUPPORTED_LANGUAGES: CountryLocalePreset[] = DEFAULT_COUNTRY_LOCALE_PRESETS;

export const COPY_STYLE_PRESETS: CopyStyleConfig[] = [
  {
    key: 'luxury_minimal',
    label: '高端极简 · 杂志风',
    shortDesc: '克制留白、材质叙事、轻奢编辑感',
    promptRule:
      'Tone: Quiet luxury & editorial minimalism. Focus on craftsmanship, tactile materials, and restrained poetic clarity. Zero hype exclamation marks.',
  },
  {
    key: 'direct_conversion',
    label: '高转化电商 · 卖点直击',
    shortDesc: '核心利益前置、数据清晰、适合主图点击',
    promptRule:
      'Tone: High-conversion marketplace copy (Amazon/Ozon/Shopify). Lead with tangible benefit and hard numbers/specs for instant 2-second comprehension.',
  },
  {
    key: 'lifestyle_warm',
    label: '温暖生活 · 场景氛围',
    shortDesc: '日常仪式感、亲切松弛、拉近情绪距离',
    promptRule:
      'Tone: Warm lifestyle storytelling. Emphasize daily ritual, sensory comfort, and effortless home ambiance.',
  },
  {
    key: 'tech_precision',
    label: '硬核科技 · 精密参数',
    shortDesc: '工业工程语言、精度数据、专业权威背书',
    promptRule:
      'Tone: Precision engineering & studio-grade hardware authority. Highlight tolerances, acoustic/mechanical architecture, and durability metrics.',
  },
  {
    key: 'social_trendy',
    label: '社媒种草 · 潮流短平快',
    shortDesc: '节奏轻快、高记忆钩子、适合短视频字幕',
    promptRule:
      'Tone: Energetic social commerce (TikTok/Reels). Short rhythmic hooks, modern colloquial polish, instantly memorable.',
  },
];

export function createDefaultLocalePresets(): CountryLocalePreset[] {
  const now = new Date().toISOString();
  return DEFAULT_COUNTRY_LOCALE_PRESETS.map((p) => ({ ...p, updated_at: now }));
}

export function getLanguageConfig(
  code?: string,
  customPresets?: CountryLocalePreset[]
): CountryLocalePreset {
  const list =
    customPresets && customPresets.length > 0
      ? customPresets
      : DEFAULT_COUNTRY_LOCALE_PRESETS;
  return list.find((l) => l.code === code) ?? list[1] ?? DEFAULT_COUNTRY_LOCALE_PRESETS[0];
}

export function getCopyStyleConfig(key?: string): CopyStyleConfig {
  return (
    COPY_STYLE_PRESETS.find((s) => s.key === key) ?? COPY_STYLE_PRESETS[0]
  );
}
