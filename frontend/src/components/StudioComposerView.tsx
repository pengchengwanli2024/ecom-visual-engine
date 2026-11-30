import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import Konva from 'konva';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  CopyPlus,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Globe,
  Hand,
  ImagePlus,
  Languages,
  Layers,
  Loader2,
  Paintbrush,
  Redo2,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  getCopyStyleConfig,
  getLanguageConfig,
} from '../constants/localization';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { UnifiedKonvaWorkbench } from './UnifiedKonvaWorkbench';
import type {
  CopyStyleKey,
  CountryLocalePreset,
  LayoutTemplate,
  SafeAreaPosition,
  SupportedLanguageCode,
} from '../types/workbench';

const CANVAS_SIZE = 520;
const MAX_MASK_HISTORY = 30;

interface OverlayImageLayer {
  id: string;
  label: string;
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
}

interface KonvaLocaleDefaultSpec {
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
const KONVA_LOCALE_LAYOUT_DEFAULTS: Record<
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

const KONVA_FONT_PRESETS = [
  { label: 'Plus Jakarta Sans（欧美/通用）', value: '"Plus Jakarta Sans", "DM Sans", sans-serif' },
  { label: 'PingFang / Noto Sans SC（中文）', value: '"PingFang SC", "Noto Sans SC", "Plus Jakarta Sans", sans-serif' },
  { label: 'Noto Sans JP / Yu Gothic（日语）', value: '"Noto Sans JP", "Yu Gothic", "Hiragino Sans", sans-serif' },
  { label: 'Noto Sans Arabic（阿拉伯语 RTL）', value: '"Noto Sans Arabic", "Tahoma", "Arial", sans-serif' },
  { label: 'PT Sans / Cyrillic（俄语西里尔）', value: '"Plus Jakarta Sans", "PT Sans", "Arial", sans-serif' },
  { label: 'Playfair Display（法式衬线编辑）', value: '"Playfair Display", Georgia, serif' },
];

function getBoxForSafeArea(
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

function getScrimForSafeArea(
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
function formatKonvaTextForDirection(text: string, direction: 'ltr' | 'rtl'): string {
  if (!text) return '';
  if (direction === 'rtl') {
    return `\u202B${text}\u202C`;
  }
  return text;
}

function resolveKonvaLayoutForLocale(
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
      : template.safe_area_box;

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

function KonvaLocaleMiniWireframe({
  preset,
}: {
  preset: Pick<CountryLocalePreset, 'code' | 'direction' | 'preferredSafeArea' | 'preferredAlign'>;
}) {
  const box = getBoxForSafeArea(preset.preferredSafeArea, preset.code);
  const align = preset.direction === 'rtl' ? 'right' : preset.preferredAlign;
  const alignClass =
    align === 'right'
      ? 'items-end'
      : align === 'center'
      ? 'items-center'
      : 'items-start';

  return (
    <div
      aria-hidden="true"
      className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-white/[0.12] bg-[#090A0D]"
    >
      {/* Product subject dot opposite to text safe area */}
      <div
        className="absolute h-4 w-4 rounded-full bg-white/[0.12]"
        style={{
          left:
            preset.preferredSafeArea === 'right'
              ? '14%'
              : preset.preferredSafeArea === 'left'
              ? '62%'
              : '40%',
          top:
            preset.preferredSafeArea === 'bottom'
              ? '20%'
              : preset.preferredSafeArea === 'top'
              ? '56%'
              : '38%',
        }}
      />
      {/* Safe area rectangle + text alignment bars */}
      <div
        className={`absolute flex flex-col justify-center gap-0.5 rounded-[3px] border border-dashed border-[#E5A93C]/80 bg-[#E5A93C]/12 p-1 ${alignClass}`}
        style={{
          left: `${Math.round(box.x * 100)}%`,
          top: `${Math.round(box.y * 100)}%`,
          width: `${Math.round(box.w * 100)}%`,
          height: `${Math.round(box.h * 100)}%`,
        }}
      >
        <span className="h-[2px] w-4/5 rounded-full bg-[#FDE68A]" />
        <span className="h-[2px] w-3/5 rounded-full bg-white/55" />
      </div>
    </div>
  );
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function StudioComposerAdvanced({
  onOpenUnified,
}: {
  onOpenUnified: () => void;
}) {
  const {
    skus,
    tasks,
    templates,
    brands,
    localePresets,
    selectedSkuId,
    selectedTaskId,
    openStudioForTask,
    setActiveView,
    inpaintTask,
    translateCopy,
    updateTask,
    saveRefinedArtifact,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    updateLocalePreset,
    resetLocalePreset,
    uploadSkuFolderMedia,
    uploadMediaFile,
    setNotice,
  } = useWorkbenchStore();

  const availableTasks = useMemo(
    () =>
      tasks.filter(
        (t) => Boolean(t.output_url) && (!selectedSkuId || t.sku_id === selectedSkuId)
      ),
    [tasks, selectedSkuId]
  );

  const activeTask = useMemo(
    () =>
      tasks.find((t) => t.id === selectedTaskId) ??
      availableTasks[0] ??
      tasks.find((t) => Boolean(t.output_url)) ??
      tasks[0] ??
      null,
    [tasks, selectedTaskId, availableTasks]
  );

  const activeSku = useMemo(
    () => skus.find((s) => s.id === activeTask?.sku_id) ?? skus[0] ?? null,
    [skus, activeTask]
  );

  const activeBrand = useMemo(
    () => brands.find((b) => b.id === activeSku?.brand_id) ?? brands[0],
    [brands, activeSku]
  );

  // =========================================================================
  // LEFT ARTBOARD: Magic Canvas Local Inpainting + Undo/Redo + Pan/Zoom
  // =========================================================================
  const taskOriginalImageUrl =
    activeTask?.output_url ||
    activeSku?.cutout_image_url ||
    activeSku?.source_images[0] ||
    '';

  const [inpaintVersions, setInpaintVersions] = useState<string[]>([]);
  const [inpaintVersionIdx, setInpaintVersionIdx] = useState(0);

  useEffect(() => {
    if (taskOriginalImageUrl) {
      setInpaintVersions([taskOriginalImageUrl]);
      setInpaintVersionIdx(0);
    } else {
      setInpaintVersions([]);
      setInpaintVersionIdx(0);
    }
  }, [activeTask?.id, taskOriginalImageUrl]);

  const baseImageUrl = inpaintVersions[inpaintVersionIdx] || taskOriginalImageUrl;

  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const isPanningRef = useRef(false);
  const panStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(
    null
  );

  const [maskTool, setMaskTool] = useState<'brush' | 'eraser' | 'pan'>('brush');
  const [spacePressed, setSpacePressed] = useState(false);
  const [brushSize, setBrushSize] = useState(28);
  const [zoom, setZoom] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [maskHistory, setMaskHistory] = useState<string[]>([]);
  const [maskHistoryIdx, setMaskHistoryIdx] = useState(-1);
  const [instruction, setInstruction] = useState('移除背景杂物并增强产品金属轮廓高光');
  const [inpainting, setInpainting] = useState(false);

  const effectiveTool = spacePressed ? 'pan' : maskTool;
  const hasMaskStrokes = maskHistoryIdx > 0;
  const canMaskUndo = maskHistoryIdx > 0;
  const canMaskRedo = maskHistoryIdx >= 0 && maskHistoryIdx < maskHistory.length - 1;

  const restoreMaskFromDataUrl = useCallback((dataUrl: string) => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!dataUrl) return;
    const img = new window.Image();
    img.onload = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = dataUrl;
  }, []);

  const resetMaskCanvas = useCallback(() => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const blank = canvas.toDataURL('image/png');
    setMaskHistory([blank]);
    setMaskHistoryIdx(0);
  }, []);

  const pushMaskSnapshot = useCallback(() => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const snap = canvas.toDataURL('image/png');
    setMaskHistory((prev) => {
      const sliced = prev.slice(0, maskHistoryIdx + 1);
      const next = [...sliced, snap].slice(-MAX_MASK_HISTORY);
      setMaskHistoryIdx(next.length - 1);
      return next;
    });
  }, [maskHistoryIdx]);

  const handleMaskUndo = useCallback(() => {
    if (maskHistoryIdx <= 0) return;
    const nextIdx = maskHistoryIdx - 1;
    setMaskHistoryIdx(nextIdx);
    restoreMaskFromDataUrl(maskHistory[nextIdx]);
  }, [maskHistory, maskHistoryIdx, restoreMaskFromDataUrl]);

  const handleMaskRedo = useCallback(() => {
    if (maskHistoryIdx >= maskHistory.length - 1) return;
    const nextIdx = maskHistoryIdx + 1;
    setMaskHistoryIdx(nextIdx);
    restoreMaskFromDataUrl(maskHistory[nextIdx]);
  }, [maskHistory, maskHistoryIdx, restoreMaskFromDataUrl]);

  useEffect(() => {
    resetMaskCanvas();
    setZoom(1);
    setPanOffset({ x: 0, y: 0 });
  }, [activeTask?.id, baseImageUrl, resetMaskCanvas]);

  // Keyboard shortcuts: Space for temporary Pan, Ctrl/Cmd+Z for Mask Undo, Ctrl/Cmd+Shift+Z or Ctrl+Y for Redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.code === 'Space' && !inInput) {
        e.preventDefault();
        setSpacePressed(true);
      }
      if ((e.metaKey || e.ctrlKey) && !inInput) {
        if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleMaskUndo();
        } else if (
          (e.key.toLowerCase() === 'z' && e.shiftKey) ||
          e.key.toLowerCase() === 'y'
        ) {
          e.preventDefault();
          handleMaskRedo();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleMaskUndo, handleMaskRedo]);

  const getCanvasPoint = (clientX: number, clientY: number) => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const paintStroke = (
    from: { x: number; y: number },
    to: { x: number; y: number },
    mode: 'brush' | 'eraser'
  ) => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSize;
    if (mode === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = 'rgba(229, 169, 60, 0.52)';
    }
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  };

  const handleMaskPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (effectiveTool === 'pan' || e.button === 1) {
      isPanningRef.current = true;
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        origX: panOffset.x,
        origY: panOffset.y,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    const pt = getCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;
    isDrawingRef.current = true;
    lastPointRef.current = pt;
    paintStroke(pt, { x: pt.x + 0.1, y: pt.y + 0.1 }, effectiveTool);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleMaskPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (isPanningRef.current && panStartRef.current) {
      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      setPanOffset({
        x: Math.max(-240, Math.min(240, panStartRef.current.origX + dx)),
        y: Math.max(-240, Math.min(240, panStartRef.current.origY + dy)),
      });
      return;
    }

    if (!isDrawingRef.current || !lastPointRef.current) return;
    const pt = getCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;
    paintStroke(
      lastPointRef.current,
      pt,
      effectiveTool === 'eraser' ? 'eraser' : 'brush'
    );
    lastPointRef.current = pt;
  };

  const handleMaskPointerUp = () => {
    if (isPanningRef.current) {
      isPanningRef.current = false;
      panStartRef.current = null;
    }
    if (isDrawingRef.current) {
      isDrawingRef.current = false;
      lastPointRef.current = null;
      pushMaskSnapshot();
    }
  };

  const handleMaskWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey && zoom === 1 && e.deltaY > 0) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.15 : -0.15;
    setZoom((prev) => {
      const next = Math.max(1, Math.min(3, Number((prev + delta).toFixed(2))));
      if (next === 1) setPanOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const handleInpaint = async () => {
    if (!activeTask || !baseImageUrl) return;
    if (!instruction.trim()) {
      setNotice({ type: 'error', text: '请先输入局部精修指令' });
      return;
    }
    setInpainting(true);
    try {
      const maskDataUrl =
        hasMaskStrokes && maskCanvasRef.current
          ? maskCanvasRef.current.toDataURL('image/png')
          : '';
      const updatedUrl = await inpaintTask(
        activeTask.id,
        baseImageUrl,
        maskDataUrl,
        instruction.trim()
      );
      if (updatedUrl) {
        setInpaintVersions((prev) => {
          const sliced = prev.slice(0, inpaintVersionIdx + 1);
          const next = [...sliced, updatedUrl];
          setInpaintVersionIdx(next.length - 1);
          return next;
        });
        resetMaskCanvas();
      }
    } finally {
      setInpainting(false);
    }
  };

  // =========================================================================
  // RIGHT ARTBOARD: Konva.js Non-Destructive Composer + Logo/Image + Template CRUD + Country Locale Editor
  // =========================================================================
  const konvaContainerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const overlayLayerRef = useRef<Konva.Layer | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);
  const safeRectRef = useRef<Konva.Rect | null>(null);
  const titleNodeRef = useRef<Konva.Text | null>(null);
  const subNodeRef = useRef<Konva.Text | null>(null);
  const imageNodeMapRef = useRef<Map<string, Konva.Image>>(new Map());

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    templates[0]?.id || 'tpl_left_hero'
  );
  const [editingTemplate, setEditingTemplate] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<LayoutTemplate | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);

  const [overlayLayers, setOverlayLayers] = useState<OverlayImageLayer[]>([]);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [showAssetPicker, setShowAssetPicker] = useState(false);
  const [uploadingOverlay, setUploadingOverlay] = useState(false);

  const [copyTitle, setCopyTitle] = useState('');
  const [copySub, setCopySub] = useState('');
  const [activeLang, setActiveLang] = useState<SupportedLanguageCode>('zh');
  const [copyStyle, setCopyStyle] = useState<CopyStyleKey>('luxury_minimal');
  const [autoApplyLocaleLayout, setAutoApplyLocaleLayout] = useState(true);
  const [backTranslation, setBackTranslation] = useState('');
  const [layoutCheckNote, setLayoutCheckNote] = useState('');
  const [showSafeGuide, setShowSafeGuide] = useState(true);
  const [translating, setTranslating] = useState(false);
  const [savingCopy, setSavingCopy] = useState(false);

  // Multilingual Konva Preset Configuration Panel State
  const [localePanelOpen, setLocalePanelOpen] = useState(false);
  const [localeDraft, setLocaleDraft] = useState<CountryLocalePreset | null>(null);
  const [savingLocale, setSavingLocale] = useState(false);

  const storedLangCfg = useMemo(
    () => getLanguageConfig(activeLang, localePresets),
    [activeLang, localePresets]
  );

  // Live preview: when editing the currently active language inside the panel, reflect Konva changes immediately
  const langCfg: CountryLocalePreset = useMemo(() => {
    if (localePanelOpen && localeDraft && localeDraft.code === activeLang) {
      return localeDraft;
    }
    return storedLangCfg;
  }, [localePanelOpen, localeDraft, activeLang, storedLangCfg]);

  const styleCfg = useMemo(() => getCopyStyleConfig(copyStyle), [copyStyle]);

  const storedTemplate: LayoutTemplate = useMemo(
    () => templates.find((t) => t.id === selectedTemplateId) ?? templates[0],
    [templates, selectedTemplateId]
  );

  const openLocaleConfigPanel = (code: SupportedLanguageCode = activeLang) => {
    const target = getLanguageConfig(code, localePresets);
    setLocaleDraft({ ...target });
    setLocalePanelOpen(true);
  };

  // Live preview template: uses templateDraft when editing, otherwise storedTemplate
  const activeTemplate: LayoutTemplate =
    editingTemplate && templateDraft ? templateDraft : storedTemplate;

  useEffect(() => {
    if (editingTemplate && storedTemplate) {
      setTemplateDraft(JSON.parse(JSON.stringify(storedTemplate)) as LayoutTemplate);
    }
  }, [editingTemplate, storedTemplate?.id]);

  useEffect(() => {
    if (activeTask) {
      const taskLang =
        activeTask.prompt_payload.copy_lang || activeSku?.target_lang || 'zh';
      const nextLocale = getLanguageConfig(taskLang, localePresets);
      const taskStyle =
        activeTask.prompt_payload.copy_style ||
        activeSku?.copy_style ||
        nextLocale.recommendedStyle ||
        'luxury_minimal';
      setActiveLang(taskLang);
      setCopyStyle(taskStyle);
      setCopyTitle(
        activeTask.prompt_payload.overlay_copy_title || activeSku?.product_name || ''
      );
      setCopySub(
        activeTask.prompt_payload.overlay_copy_sub ||
          activeSku?.selling_points.slice(0, 2).join(' · ') ||
          ''
      );
      setBackTranslation(activeTask.prompt_payload.back_translation_zh || '');
      setLayoutCheckNote('');

      const preferredTpl =
        templates.find((t) => t.id === nextLocale.defaultTemplateId) ||
        templates.find(
          (tpl) =>
            tpl.safe_area ===
            (nextLocale.direction === 'rtl' &&
            activeTask.prompt_payload.safe_area === 'left'
              ? 'right'
              : activeTask.prompt_payload.safe_area)
        );
      if (preferredTpl) {
        setSelectedTemplateId(preferredTpl.id);
      }
    }
  }, [activeTask?.id]);

  // Compute adaptive typography sizes respecting country fontScale & character budget
  const computeSafeFontSizes = useCallback(
    (
      titleText: string,
      subText: string,
      tpl: LayoutTemplate,
      lang: CountryLocalePreset
    ) => {
      const titleRatio = titleText.length / Math.max(1, lang.maxTitleChars);
      const subRatio = subText.length / Math.max(1, lang.maxSubChars);
      const titleScale =
        (titleRatio > 1.25 ? 0.72 : titleRatio > 0.95 ? 0.85 : 1) *
        (lang.fontScale || 1);
      const subScale =
        (subRatio > 1.25 ? 0.8 : subRatio > 0.95 ? 0.9 : 1) * (lang.fontScale || 1);
      return {
        titleSize: Math.max(18, Math.round(tpl.konva_schema.titleFontSize * titleScale)),
        subSize: Math.max(11, Math.round(tpl.konva_schema.subFontSize * subScale)),
      };
    },
    []
  );

  const resolvedKonvaLayout = useMemo(
    () =>
      activeTemplate
        ? resolveKonvaLayoutForLocale(
            langCfg,
            activeTemplate,
            autoApplyLocaleLayout && !editingTemplate
          )
        : null,
    [langCfg, activeTemplate, autoApplyLocaleLayout, editingTemplate]
  );

  // Build & sync Konva Stage
  const templateSignature = JSON.stringify({
    id: activeTemplate?.id,
    box: resolvedKonvaLayout?.safeAreaBox ?? activeTemplate?.safe_area_box,
    schema: activeTemplate?.konva_schema,
    safe_area: resolvedKonvaLayout?.effectiveSafeArea ?? activeTemplate?.safe_area,
    align: resolvedKonvaLayout?.align,
    scrim: resolvedKonvaLayout?.scrim,
    fontFamily: resolvedKonvaLayout?.fontFamily,
    titleLineHeight: resolvedKonvaLayout?.titleLineHeight,
    subLineHeight: resolvedKonvaLayout?.subLineHeight,
  });

  useEffect(() => {
    const container = konvaContainerRef.current;
    if (!container || !activeTemplate || !resolvedKonvaLayout) return;

    const stage = new Konva.Stage({
      container,
      width: CANVAS_SIZE,
      height: CANVAS_SIZE,
    });
    stageRef.current = stage;

    const bgLayer = new Konva.Layer();
    const overlayLayer = new Konva.Layer();
    overlayLayerRef.current = overlayLayer;
    stage.add(bgLayer);
    stage.add(overlayLayer);
    imageNodeMapRef.current.clear();

    const bgFill = new Konva.Rect({
      x: 0,
      y: 0,
      width: CANVAS_SIZE,
      height: CANVAS_SIZE,
      fill: '#13151C',
    });
    bgLayer.add(bgFill);

    if (baseImageUrl) {
      const img = new window.Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const scale = Math.max(CANVAS_SIZE / img.width, CANVAS_SIZE / img.height);
        const drawW = img.width * scale;
        const drawH = img.height * scale;
        const kImg = new Konva.Image({
          image: img,
          x: (CANVAS_SIZE - drawW) / 2,
          y: (CANVAS_SIZE - drawH) / 2,
          width: drawW,
          height: drawH,
        });
        bgLayer.add(kImg);
        // Optional measured contrast scrim driven by locale / template layout
        const scrimType = resolvedKonvaLayout.scrim;
        if (scrimType !== 'none') {
          let scrimProps: Konva.RectConfig = {
            x: 0,
            y: 0,
            width: CANVAS_SIZE,
            height: CANVAS_SIZE,
            listening: false,
          };
          if (scrimType === 'dark_left') {
            scrimProps = {
              ...scrimProps,
              fillLinearGradientStartPoint: { x: 0, y: 0 },
              fillLinearGradientEndPoint: { x: CANVAS_SIZE * 0.65, y: 0 },
              fillLinearGradientColorStops: [0, 'rgba(9,10,13,0.72)', 1, 'rgba(9,10,13,0)'],
            };
          } else if (scrimType === 'dark_right') {
            scrimProps = {
              ...scrimProps,
              fillLinearGradientStartPoint: { x: CANVAS_SIZE, y: 0 },
              fillLinearGradientEndPoint: { x: CANVAS_SIZE * 0.35, y: 0 },
              fillLinearGradientColorStops: [0, 'rgba(9,10,13,0.78)', 1, 'rgba(9,10,13,0)'],
            };
          } else if (scrimType === 'dark_bottom') {
            scrimProps = {
              ...scrimProps,
              fillLinearGradientStartPoint: { x: 0, y: CANVAS_SIZE },
              fillLinearGradientEndPoint: { x: 0, y: CANVAS_SIZE * 0.5 },
              fillLinearGradientColorStops: [0, 'rgba(9,10,13,0.85)', 1, 'rgba(9,10,13,0)'],
            };
          } else if (scrimType === 'light_soft') {
            scrimProps = {
              ...scrimProps,
              fillLinearGradientStartPoint: { x: 0, y: 0 },
              fillLinearGradientEndPoint: { x: CANVAS_SIZE * 0.55, y: 0 },
              fillLinearGradientColorStops: [
                0,
                'rgba(248,246,242,0.58)',
                1,
                'rgba(248,246,242,0)',
              ],
            };
          }
          bgLayer.add(new Konva.Rect(scrimProps));
        }
        bgLayer.batchDraw();
      };
      img.src = baseImageUrl;
    }

    const box = resolvedKonvaLayout.safeAreaBox;
    const sx = box.x * CANVAS_SIZE;
    const sy = box.y * CANVAS_SIZE;
    const sw = box.w * CANVAS_SIZE;
    const sh = box.h * CANVAS_SIZE;
    const isRtl = resolvedKonvaLayout.isRtl;
    const textAlign = resolvedKonvaLayout.align;
    const textWidth = Math.max(150, sw - 16);
    const effectiveFont = resolvedKonvaLayout.fontFamily;

    const safeRect = new Konva.Rect({
      x: sx,
      y: sy,
      width: sw,
      height: sh,
      stroke: '#E5A93C',
      strokeWidth: 1.5,
      dash: [6, 4],
      fill: 'rgba(229, 169, 60, 0.05)',
      visible: showSafeGuide,
      listening: false,
    });
    safeRectRef.current = safeRect;
    overlayLayer.add(safeRect);

    const showChip = activeTemplate.konva_schema.showBrandChip !== false;
    let titleStartY = sy + 14;
    if (showChip) {
      const chipW = 118;
      const chipX =
        textAlign === 'right'
          ? sx + sw - chipW - 8
          : textAlign === 'center'
          ? sx + (sw - chipW) / 2
          : sx + 8;
      const brandChip = new Konva.Rect({
        x: chipX,
        y: sy + 12,
        width: chipW,
        height: 24,
        cornerRadius: 4,
        fill: activeTemplate.konva_schema.badgeBg,
        draggable: true,
      });
      const brandChipText = new Konva.Text({
        x: chipX + 6,
        y: sy + 18,
        width: chipW - 12,
        align: textAlign,
        text: (activeBrand?.name.split('·')[0] || 'JAAZ STUDIO').trim(),
        fontSize: 11,
        fontStyle: 'bold',
        fontFamily: 'Plus Jakarta Sans',
        fill: '#090A0D',
        listening: false,
      });
      brandChip.on('dragmove', () => {
        brandChipText.position({ x: brandChip.x() + 6, y: brandChip.y() + 6 });
      });
      overlayLayer.add(brandChip);
      overlayLayer.add(brandChipText);
      titleStartY = sy + 48;
    }

    const { titleSize, subSize } = computeSafeFontSizes(
      copyTitle,
      copySub,
      activeTemplate,
      langCfg
    );

    const titleNode = new Konva.Text({
      x: sx + 8,
      y: titleStartY,
      width: textWidth,
      text: formatKonvaTextForDirection(copyTitle, langCfg.direction),
      fontSize: titleSize,
      fontStyle: 'bold',
      fontFamily: effectiveFont,
      fill: activeTemplate.konva_schema.titleColor,
      align: textAlign,
      lineHeight: resolvedKonvaLayout.titleLineHeight,
      letterSpacing: resolvedKonvaLayout.letterSpacing,
      wrap: 'word',
      draggable: true,
    });
    titleNodeRef.current = titleNode;
    overlayLayer.add(titleNode);

    const subY = Math.min(sy + sh - 46, titleNode.y() + titleNode.height() + 12);
    const subNode = new Konva.Text({
      x: sx + 8,
      y: subY,
      width: textWidth,
      text: formatKonvaTextForDirection(copySub, langCfg.direction),
      fontSize: subSize,
      fontFamily: effectiveFont,
      fill: activeTemplate.konva_schema.subColor,
      align: textAlign,
      lineHeight: resolvedKonvaLayout.subLineHeight,
      wrap: 'word',
      draggable: true,
    });
    subNodeRef.current = subNode;
    overlayLayer.add(subNode);

    const tr = new Konva.Transformer({
      nodes: [],
      borderStroke: '#E5A93C',
      anchorStroke: '#E5A93C',
      anchorFill: '#090A0D',
      anchorSize: 7,
      rotateEnabled: true,
      enabledAnchors: [
        'top-left',
        'top-right',
        'bottom-left',
        'bottom-right',
        'middle-left',
        'middle-right',
      ],
    });
    transformerRef.current = tr;
    overlayLayer.add(tr);

    // Mount imported Logo / Image layers
    overlayLayers.forEach((layerItem) => {
      const img = new window.Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const kImg = new Konva.Image({
          id: layerItem.id,
          image: img,
          x: layerItem.x,
          y: layerItem.y,
          width: layerItem.width,
          height: layerItem.height,
          rotation: layerItem.rotation,
          opacity: layerItem.opacity,
          draggable: true,
        });
        kImg.on('click tap', (evt) => {
          evt.cancelBubble = true;
          setSelectedOverlayId(layerItem.id);
          tr.nodes([kImg]);
          overlayLayer.batchDraw();
        });
        kImg.on('dragend transformend', () => {
          const scaleX = kImg.scaleX();
          const scaleY = kImg.scaleY();
          const newW = Math.max(24, Math.round(kImg.width() * scaleX));
          const newH = Math.max(24, Math.round(kImg.height() * scaleY));
          kImg.scaleX(1);
          kImg.scaleY(1);
          kImg.width(newW);
          kImg.height(newH);
          setOverlayLayers((prev) =>
            prev.map((it) =>
              it.id === layerItem.id
                ? {
                    ...it,
                    x: Math.round(kImg.x()),
                    y: Math.round(kImg.y()),
                    width: newW,
                    height: newH,
                    rotation: Math.round(kImg.rotation()),
                  }
                : it
            )
          );
        });
        overlayLayer.add(kImg);
        tr.moveToTop();
        imageNodeMapRef.current.set(layerItem.id, kImg);
        if (selectedOverlayId === layerItem.id) {
          tr.nodes([kImg]);
        }
        overlayLayer.batchDraw();
      };
      img.src = layerItem.url;
    });

    stage.on('click tap', (e) => {
      if (e.target === stage || e.target.getLayer() === bgLayer) {
        tr.nodes([]);
        setSelectedOverlayId(null);
        overlayLayer.batchDraw();
        return;
      }
      if (e.target === titleNode || e.target === subNode) {
        setSelectedOverlayId(null);
        tr.nodes([e.target]);
        overlayLayer.batchDraw();
      }
    });

    overlayLayer.batchDraw();

    return () => {
      stage.destroy();
      stageRef.current = null;
      imageNodeMapRef.current.clear();
    };
  }, [
    baseImageUrl,
    templateSignature,
    activeBrand?.id,
    langCfg.code,
    langCfg.direction,
    langCfg.fontScale,
    langCfg.fontFamily,
    overlayLayers.map((l) => `${l.id}:${l.url}:${l.opacity}`).join('|'),
  ]);

  // Reflow text cleanly without rebuilding stage
  useEffect(() => {
    if (!activeTemplate || !resolvedKonvaLayout) return;
    const { titleSize, subSize } = computeSafeFontSizes(
      copyTitle,
      copySub,
      activeTemplate,
      langCfg
    );
    const align = resolvedKonvaLayout.align;
    const effectiveFont = resolvedKonvaLayout.fontFamily;

    if (titleNodeRef.current) {
      titleNodeRef.current.text(formatKonvaTextForDirection(copyTitle, langCfg.direction));
      titleNodeRef.current.fontSize(titleSize);
      titleNodeRef.current.fontFamily(effectiveFont);
      titleNodeRef.current.align(align);
      titleNodeRef.current.lineHeight(resolvedKonvaLayout.titleLineHeight);
      titleNodeRef.current.getLayer()?.batchDraw();
    }
    if (subNodeRef.current && titleNodeRef.current) {
      const box = resolvedKonvaLayout.safeAreaBox;
      const maxSubY = (box.y + box.h) * CANVAS_SIZE - 40;
      subNodeRef.current.text(formatKonvaTextForDirection(copySub, langCfg.direction));
      subNodeRef.current.fontSize(subSize);
      subNodeRef.current.fontFamily(effectiveFont);
      subNodeRef.current.align(align);
      subNodeRef.current.lineHeight(resolvedKonvaLayout.subLineHeight);
      subNodeRef.current.y(
        Math.min(maxSubY, titleNodeRef.current.y() + titleNodeRef.current.height() + 12)
      );
      subNodeRef.current.getLayer()?.batchDraw();
    }
  }, [copyTitle, copySub, langCfg, activeTemplate, resolvedKonvaLayout, computeSafeFontSizes]);

  useEffect(() => {
    if (safeRectRef.current) {
      safeRectRef.current.visible(showSafeGuide);
      safeRectRef.current.getLayer()?.batchDraw();
    }
  }, [showSafeGuide]);

  // Add an Image or Logo onto the Konva Stage
  const addOverlayImageToCanvas = (url: string, label: string) => {
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const targetW = 128;
      const aspect = img.height > 0 ? img.height / img.width : 1;
      const targetH = Math.max(32, Math.min(200, Math.round(targetW * aspect)));
      const newLayer: OverlayImageLayer = {
        id: `ovl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        label,
        url,
        x:
          (resolvedKonvaLayout?.logoCorner ?? (langCfg.direction === 'rtl' ? 'top-left' : 'top-right')) ===
          'top-left'
            ? 28
            : CANVAS_SIZE - targetW - 28,
        y: 28,
        width: targetW,
        height: targetH,
        rotation: 0,
        opacity: 1,
      };
      setOverlayLayers((prev) => [...prev, newLayer]);
      setSelectedOverlayId(newLayer.id);
      setNotice({ type: 'info', text: `已将「${label}」导入画布，可直接拖拽与缩放` });
    };
    img.onerror = () => {
      setNotice({ type: 'error', text: '无法加载该图片或 Logo，请检查文件格式' });
    };
    img.src = url;
  };

  const handleUploadLocalOverlay = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setNotice({ type: 'error', text: '请上传 PNG / JPG / WebP 格式图片或透明底 Logo' });
      return;
    }
    setUploadingOverlay(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      let storedUrl: string | null = null;
      if (activeSku) {
        storedUrl = await uploadSkuFolderMedia(
          activeSku.id,
          'logo',
          dataUrl,
          file.name.replace(/\.[^.]+$/, '')
        );
      } else {
        storedUrl = await uploadMediaFile(dataUrl, 'studio_logo');
      }
      if (storedUrl) {
        addOverlayImageToCanvas(storedUrl, file.name.replace(/\.[^.]+$/, ''));
      }
    } finally {
      setUploadingOverlay(false);
    }
  };

  const handleMoveOverlayZ = (id: string, dir: 'up' | 'down') => {
    setOverlayLayers((prev) => {
      const idx = prev.findIndex((i) => i.id === id);
      if (idx === -1) return prev;
      const targetIdx = dir === 'up' ? idx + 1 : idx - 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(targetIdx, 0, item);
      return next;
    });
  };

  // Template CRUD Handlers
  const handleSaveEditedTemplate = async () => {
    if (!templateDraft) return;
    setSavingTemplate(true);
    try {
      await updateTemplate(templateDraft.id, {
        name: templateDraft.name,
        description: templateDraft.description,
        locale_code: templateDraft.locale_code,
        safe_area: templateDraft.safe_area,
        safe_area_box: templateDraft.safe_area_box,
        konva_schema: templateDraft.konva_schema,
      });
      setEditingTemplate(false);
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleSaveAsNewTemplate = async () => {
    const source = templateDraft || activeTemplate;
    if (!source) return;
    setSavingTemplate(true);
    try {
      const created = await createTemplate({
        name: `${source.name.replace(/（副本.*）$/, '')}（自定义）`,
        description: source.description || '基于精修排版台保存的自定义布局样式模板',
        locale_code: activeLang,
        safe_area: source.safe_area,
        safe_area_box: { ...source.safe_area_box },
        konva_schema: {
          ...source.konva_schema,
          logoSlot: overlayLayers[0]
            ? {
                enabled: true,
                x: Number((overlayLayers[0].x / CANVAS_SIZE).toFixed(2)),
                y: Number((overlayLayers[0].y / CANVAS_SIZE).toFixed(2)),
                width: Number((overlayLayers[0].width / CANVAS_SIZE).toFixed(2)),
                opacity: overlayLayers[0].opacity,
              }
            : source.konva_schema.logoSlot,
        },
      });
      if (created) {
        setSelectedTemplateId(created.id);
        setTemplateDraft(JSON.parse(JSON.stringify(created)) as LayoutTemplate);
        setEditingTemplate(true);
      }
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDeleteCurrentTemplate = async () => {
    if (!storedTemplate) return;
    const ok = await deleteTemplate(storedTemplate.id);
    if (ok) {
      const remaining = templates.filter((t) => t.id !== storedTemplate.id);
      if (remaining[0]) setSelectedTemplateId(remaining[0].id);
      setEditingTemplate(false);
    }
  };

  // Language + Country Preset Switch & Transcreation
  const handleTranslate = async (
    targetLang: SupportedLanguageCode = activeLang,
    overrideStyle?: CopyStyleKey
  ) => {
    const nextCfg = getLanguageConfig(targetLang, localePresets);
    const effectiveStyle =
      overrideStyle ||
      (autoApplyLocaleLayout ? nextCfg.recommendedStyle : copyStyle);

    setTranslating(true);
    setActiveLang(targetLang);
    setCopyStyle(effectiveStyle);

    // Apply country-specific layout template & safe-area automatically when enabled
    if (autoApplyLocaleLayout) {
      const matchedTpl =
        templates.find((t) => t.id === nextCfg.defaultTemplateId) ||
        templates.find((t) => t.locale_code === targetLang) ||
        templates.find((t) => t.safe_area === nextCfg.preferredSafeArea);
      if (matchedTpl) {
        setSelectedTemplateId(matchedTpl.id);
        setEditingTemplate(false);
      }
    }

    try {
      const res = await translateCopy(
        copyTitle,
        copySub,
        targetLang,
        effectiveStyle,
        activeSku
          ? `${activeSku.product_name} (${activeSku.selling_points.join(', ')})`
          : undefined
      );
      if (res) {
        setCopyTitle(res.title);
        setCopySub(res.sub);
        setBackTranslation(res.back_translation_zh);
        setLayoutCheckNote(res.layout_check);
        setNotice({
          type: 'info',
          text: `已按「${nextCfg.nameZh} · ${nextCfg.layoutHabitTitle}」完成转译并套用国家排版样式`,
        });
      }
    } finally {
      setTranslating(false);
    }
  };

  const handleApplyLocaleLayoutOnly = (preset: CountryLocalePreset) => {
    setActiveLang(preset.code);
    setCopyStyle(preset.recommendedStyle);
    const matchedTpl =
      templates.find((t) => t.id === preset.defaultTemplateId) ||
      templates.find((t) => t.locale_code === preset.code) ||
      templates.find((t) => t.safe_area === preset.preferredSafeArea);
    if (matchedTpl) {
      setSelectedTemplateId(matchedTpl.id);
      setEditingTemplate(false);
    }
    setNotice({
      type: 'info',
      text: `已将 Konva 画布切换至「${preset.nameZh} · ${preset.direction.toUpperCase()} · ${preset.preferredSafeArea.toUpperCase()} 安全区」默认布局`,
    });
  };

  const handleSaveLocalePreset = async () => {
    if (!localeDraft) return;
    setSavingLocale(true);
    try {
      const updated = await updateLocalePreset(localeDraft.code, localeDraft);
      if (updated) {
        setLocaleDraft({ ...updated });
        if (updated.code === activeLang) {
          if (autoApplyLocaleLayout && updated.defaultTemplateId) {
            const tpl = templates.find((t) => t.id === updated.defaultTemplateId);
            if (tpl) setSelectedTemplateId(tpl.id);
          }
          setCopyStyle(updated.recommendedStyle);
        }
      }
    } finally {
      setSavingLocale(false);
    }
  };

  const handleSaveCopyToTask = async () => {
    if (!activeTask) return;
    setSavingCopy(true);
    try {
      await updateTask(activeTask.id, {
        overlay_copy_title: copyTitle,
        overlay_copy_sub: copySub,
        copy_lang: activeLang,
        copy_style: copyStyle,
        text_direction: langCfg.direction,
        safe_area: resolvedKonvaLayout?.effectiveSafeArea || activeTemplate.safe_area,
        back_translation_zh: backTranslation || undefined,
      });
    } finally {
      setSavingCopy(false);
    }
  };

  const handleExportPng = async () => {
    const stage = stageRef.current;
    if (!stage) return;
    const prevGuide = safeRectRef.current?.visible() ?? false;
    const prevNodes = transformerRef.current?.nodes() ?? [];
    safeRectRef.current?.visible(false);
    transformerRef.current?.nodes([]);
    stage.batchDraw();

    const dataUrl = stage.toDataURL({ pixelRatio: 2, mimeType: 'image/png' });
    const a = document.createElement('a');
    a.href = dataUrl;
    const fileName = `${activeSku?.sku_code || 'jaaz'}_${activeLang}_${activeTask?.task_type || 'layout'}_2x.png`;
    a.download = fileName;
    a.click();

    safeRectRef.current?.visible(prevGuide);
    transformerRef.current?.nodes(prevNodes);
    stage.batchDraw();
    if (activeSku && activeTask) {
      await saveRefinedArtifact(activeSku.id, dataUrl, fileName, {
        taskId: activeTask.id,
        language: activeLang,
        taskType: activeTask.task_type,
        pixelRatio: 2,
      });
    }
  };

  const titleOverBudget = copyTitle.length > langCfg.maxTitleChars;
  const subOverBudget = copySub.length > langCfg.maxSubChars;

  const productFolderPickableImages = useMemo(() => {
    const list: Array<{ url: string; label: string }> = [];
    if (activeBrand?.logo_url) {
      list.push({ url: activeBrand.logo_url, label: `${activeBrand.name.split('·')[0]} 品牌 Logo` });
    }
    if (activeBrand?.logo_dark_url) {
      list.push({ url: activeBrand.logo_dark_url, label: '品牌暗色 Logo' });
    }
    (activeSku?.logo_urls || []).forEach((u, i) =>
      list.push({ url: u, label: `产品目录 Logo ${i + 1}` })
    );
    (activeSku?.source_images || []).forEach((u, i) =>
      list.push({ url: u, label: `货源原图 ${i + 1}` })
    );
    return list;
  }, [activeBrand, activeSku]);

  if (!activeTask) {
    return (
      <div className="flex h-full items-center justify-center bg-[#090A0D] text-sm text-[#8B92A1]">
        请先在批量矩阵或节点画布中生成至少一张图片，再打开精修排版台。
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#090A0D]">
      {/* Studio Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] bg-[#11131A] px-6 py-2.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setActiveView('matrix')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-2.5 py-1.5 text-xs font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回矩阵
          </button>

          <button
            type="button"
            onClick={onOpenUnified}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-2.5 py-1.5 text-xs font-medium text-[#FDE68A] hover:bg-[#E5A93C]/20"
          >
            <Layers className="h-3.5 w-3.5" />
            一体化 Konva
          </button>

          <select
            aria-label="切换当前精修任务图片"
            value={activeTask.id}
            onChange={(e) => openStudioForTask(e.target.value)}
            className="max-w-xs rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-1.5 text-xs font-medium text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
          >
            {tasks
              .filter((t) => Boolean(t.output_url))
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} · {t.workflow_key}
                </option>
              ))}
          </select>

          <span className="text-xs text-[#7C8496]">
            {activeSku?.sku_code} · 留白区{' '}
            {resolvedKonvaLayout?.effectiveSafeArea ||
              activeTemplate?.safe_area ||
              activeTask.prompt_payload.safe_area}{' '}
            · {langCfg.nameZh} ({langCfg.direction.toUpperCase()})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (localePanelOpen) {
                setLocalePanelOpen(false);
              } else {
                openLocaleConfigPanel(activeLang);
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              localePanelOpen
                ? 'border-[#E5A93C] bg-[#E5A93C]/15 text-[#FDE68A]'
                : 'border-white/[0.1] bg-[#181B24] text-[#D1D5DB] hover:border-[#E5A93C]/50 hover:text-white'
            }`}
          >
            <Globe className="h-3.5 w-3.5 text-[#E5A93C]" />
            {localePanelOpen ? '收起多语言预设' : '多语言预设配置'}
          </button>

          <button
            type="button"
            onClick={() => setShowSafeGuide((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 hover:text-white"
          >
            {showSafeGuide ? (
              <EyeOff className="h-3.5 w-3.5" />
            ) : (
              <Eye className="h-3.5 w-3.5" />
            )}
            {showSafeGuide ? '隐藏留白线' : '显示留白线'}
          </button>

          <button
            type="button"
            disabled={savingCopy}
            onClick={() => void handleSaveCopyToTask()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] whitespace-nowrap shrink-0 hover:text-white disabled:opacity-50"
          >
            {savingCopy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            同步文案至节点
          </button>

          <button
            type="button"
            onClick={() => void handleExportPng()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 hover:bg-[#EEB854]"
          >
            <Download className="h-3.5 w-3.5" />
            导出高清 PNG
          </button>
        </div>
      </div>

      {/* ============================================================
          MULTILINGUAL KONVA PRESET CONFIGURATION PANEL (EN/ZH/FR/DE/AR/RU)
         ============================================================ */}
      {localePanelOpen && localeDraft && (
        <section
          aria-label="多语言 Konva 默认布局预设配置面板"
          className="border-b border-[#E5A93C]/30 bg-[#101219] px-6 py-4"
        >
          <div className="mx-auto max-w-[1320px] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F3F4F6]">
                  <Globe className="h-4 w-4 text-[#E5A93C]" />
                  <span>多语言 Konva 排版预设配置面板</span>
                  <span className="font-normal text-[#7C8496]">
                    · 覆盖英语、中文、法语、德语、阿拉伯语 (RTL)、俄语默认布局逻辑，编辑即时预览到右侧画布
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLocalePanelOpen(false)}
                className="rounded-md p-1 text-[#8B92A1] hover:bg-white/10 hover:text-white"
                title="收起配置面板"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              {/* Left 6-Language Matrix Selector with Live Konva Mini Wireframes */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:col-span-5 xl:grid-cols-2">
                {localePresets.map((item) => {
                  const isEditing = localeDraft.code === item.code;
                  const isCanvasActive = activeLang === item.code;
                  const previewItem = isEditing ? localeDraft : item;
                  const spec =
                    KONVA_LOCALE_LAYOUT_DEFAULTS[item.code] ??
                    KONVA_LOCALE_LAYOUT_DEFAULTS.en;
                  return (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => setLocaleDraft({ ...item })}
                      className={`flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition-colors ${
                        isEditing
                          ? 'border-[#E5A93C] bg-[#E5A93C]/12'
                          : 'border-white/[0.08] bg-[#141720] hover:border-white/20'
                      }`}
                    >
                      <KonvaLocaleMiniWireframe preset={previewItem} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-xs font-semibold text-[#F3F4F6]">
                            {item.nameZh}
                          </span>
                          <span className="font-mono-tabular text-[10px] uppercase text-[#E5A93C]">
                            {previewItem.direction}
                          </span>
                        </div>
                        <div className="truncate text-[10px] text-[#9CA3AF]">
                          {item.nativeName} · {spec.badgeLabel}
                        </div>
                        <div className="mt-1 flex items-center gap-1 font-mono-tabular text-[10px] text-[#7C8496]">
                          <span>{previewItem.preferredSafeArea.toUpperCase()}</span>
                          <span aria-hidden="true">·</span>
                          <span>{Math.round(previewItem.fontScale * 100)}%</span>
                          {isCanvasActive && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#22C55E]">画布生效</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right Interactive Konva Layout Rule Editor for Selected Language */}
              <div className="rounded-xl border border-white/[0.08] bg-[#141720] p-4 text-xs xl:col-span-7">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
                  <div>
                    <span className="font-semibold text-[#F3F4F6]">
                      {localeDraft.nameZh}（{localeDraft.nativeName}）
                    </span>
                    <span className="ml-2 text-[11px] text-[#7C8496]">
                      {localeDraft.region}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleApplyLocaleLayoutOnly(localeDraft)}
                      className="rounded-lg border border-[#E5A93C]/50 bg-[#E5A93C]/10 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A] hover:bg-[#E5A93C]/20"
                    >
                      套用到 Konva 画布
                    </button>
                    <button
                      type="button"
                      disabled={translating}
                      onClick={() => void handleTranslate(localeDraft.code, localeDraft.recommendedStyle)}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181B24] px-2.5 py-1 text-[11px] text-[#D1D5DB] hover:text-white disabled:opacity-50"
                    >
                      {translating ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Wand2 className="h-3 w-3 text-[#E5A93C]" />
                      )}
                      AI 转译并预览
                    </button>
                  </div>
                </div>

                {/* Row 1: Core Konva Geometry & Direction */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      书写与排版方向
                    </label>
                    <select
                      value={localeDraft.direction}
                      onChange={(e) => {
                        const dir = e.target.value as 'ltr' | 'rtl';
                        setLocaleDraft({
                          ...localeDraft,
                          direction: dir,
                          preferredAlign: dir === 'rtl' ? 'right' : 'left',
                          preferredSafeArea:
                            dir === 'rtl' ? 'right' : localeDraft.preferredSafeArea,
                        });
                      }}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    >
                      <option value="ltr">从左至右 (LTR)</option>
                      <option value="rtl">从右至左 (RTL · 阿语)</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      Konva 默认留白安全区
                    </label>
                    <select
                      value={localeDraft.preferredSafeArea}
                      onChange={(e) => {
                        const sa = e.target.value as SafeAreaPosition;
                        setLocaleDraft({
                          ...localeDraft,
                          preferredSafeArea: sa,
                          preferredAlign:
                            localeDraft.direction === 'rtl'
                              ? 'right'
                              : sa === 'right'
                              ? 'right'
                              : localeDraft.preferredAlign,
                        });
                      }}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    >
                      <option value="left">左侧留白 (Left)</option>
                      <option value="right">右侧留白 (Right)</option>
                      <option value="bottom">底部通栏 (Bottom)</option>
                      <option value="top">顶部通栏 (Top)</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      Konva 默认对齐
                    </label>
                    <select
                      value={
                        localeDraft.direction === 'rtl'
                          ? 'right'
                          : localeDraft.preferredAlign
                      }
                      disabled={localeDraft.direction === 'rtl'}
                      onChange={(e) =>
                        setLocaleDraft({
                          ...localeDraft,
                          preferredAlign: e.target.value as 'left' | 'right' | 'center',
                        })
                      }
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none disabled:opacity-60"
                    >
                      <option value="left">左对齐 (Left)</option>
                      <option value="center">居中 (Center)</option>
                      <option value="right">右对齐 (Right)</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      关联默认模板
                    </label>
                    <select
                      value={localeDraft.defaultTemplateId}
                      onChange={(e) =>
                        setLocaleDraft({
                          ...localeDraft,
                          defaultTemplateId: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    >
                      {templates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Row 2: Font Stack, Font Scale, Char Limits & Style */}
                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      Konva 字体栈（支持自定义）
                    </label>
                    <select
                      value={
                        KONVA_FONT_PRESETS.some((f) => f.value === localeDraft.fontFamily)
                          ? localeDraft.fontFamily
                          : '__custom__'
                      }
                      onChange={(e) => {
                        if (e.target.value !== '__custom__') {
                          setLocaleDraft({ ...localeDraft, fontFamily: e.target.value });
                        }
                      }}
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    >
                      {KONVA_FONT_PRESETS.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                      {!KONVA_FONT_PRESETS.some(
                        (f) => f.value === localeDraft.fontFamily
                      ) && <option value="__custom__">{localeDraft.fontFamily}</option>}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      推荐文案风格
                    </label>
                    <select
                      value={localeDraft.recommendedStyle}
                      onChange={(e) =>
                        setLocaleDraft({
                          ...localeDraft,
                          recommendedStyle: e.target.value as CopyStyleKey,
                        })
                      }
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    >
                      {COPY_STYLE_PRESETS.map((st) => (
                        <option key={st.key} value={st.key}>
                          {st.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-3 gap-2 sm:col-span-5">
                    <div>
                      <label className="mb-1 flex items-center justify-between text-[10px] text-[#9CA3AF]">
                        <span>字号系数</span>
                        <span className="font-mono-tabular text-[#E5A93C]">
                          {localeDraft.fontScale.toFixed(2)}x
                        </span>
                      </label>
                      <input
                        type="range"
                        min={0.7}
                        max={1.25}
                        step={0.02}
                        value={localeDraft.fontScale}
                        onChange={(e) =>
                          setLocaleDraft({
                            ...localeDraft,
                            fontScale: Number(e.target.value),
                          })
                        }
                        className="mt-1.5 w-full accent-[#E5A93C]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                        主标限字
                      </label>
                      <input
                        type="number"
                        min={6}
                        max={60}
                        value={localeDraft.maxTitleChars}
                        onChange={(e) =>
                          setLocaleDraft({
                            ...localeDraft,
                            maxTitleChars: Number(e.target.value) || 26,
                          })
                        }
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 font-mono-tabular text-[11px] text-[#F3F4F6]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                        副标限字
                      </label>
                      <input
                        type="number"
                        min={12}
                        max={120}
                        value={localeDraft.maxSubChars}
                        onChange={(e) =>
                          setLocaleDraft({
                            ...localeDraft,
                            maxSubChars: Number(e.target.value) || 58,
                          })
                        }
                        className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1.5 font-mono-tabular text-[11px] text-[#F3F4F6]"
                      />
                    </div>
                  </div>
                </div>

                {/* Row 3: Habit Title, Summary & Cultural/Prompt Guardrails */}
                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      国家排版习惯标题与说明
                    </label>
                    <input
                      type="text"
                      value={localeDraft.layoutHabitTitle}
                      onChange={(e) =>
                        setLocaleDraft({
                          ...localeDraft,
                          layoutHabitTitle: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-[#F3F4F6]"
                    />
                    <textarea
                      rows={2}
                      value={localeDraft.layoutHabitSummary}
                      onChange={(e) =>
                        setLocaleDraft({
                          ...localeDraft,
                          layoutHabitSummary: e.target.value,
                        })
                      }
                      className="mt-1.5 w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-[#D1D5DB]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-[#9CA3AF]">
                      文化合规与 AI 转译指令（Prompt Rule）
                    </label>
                    <input
                      type="text"
                      value={localeDraft.culturalNotes}
                      onChange={(e) =>
                        setLocaleDraft({
                          ...localeDraft,
                          culturalNotes: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 text-[11px] text-[#D1D5DB]"
                    />
                    <textarea
                      rows={2}
                      value={localeDraft.promptRule}
                      onChange={(e) =>
                        setLocaleDraft({ ...localeDraft, promptRule: e.target.value })
                      }
                      className="mt-1.5 w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1.5 font-mono-tabular text-[10px] text-[#9CA3AF]"
                    />
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const fresh = await resetLocalePreset(localeDraft.code);
                      if (fresh) setLocaleDraft({ ...fresh });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] px-2.5 py-1 text-[11px] text-[#9CA3AF] hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢复 {localeDraft.nameZh} 默认
                  </button>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#7C8496]">
                      保存后持久生效，并自动同步至批量矩阵与新建 SKU
                    </span>
                    <button
                      type="button"
                      disabled={savingLocale}
                      onClick={() => void handleSaveLocalePreset()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-[11px] font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-50"
                    >
                      {savingLocale ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      保存 {localeDraft.nameZh} 预设
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Dual Artboard Workspace */}
      <div className="studio-artboard-bg grid flex-1 grid-cols-1 overflow-auto lg:grid-cols-2">
        {/* ============================================================
            LEFT ARTBOARD: Magic Canvas Local Inpainting + Undo/Redo/Pan/Zoom
           ============================================================ */}
        <section className="flex flex-col border-b border-white/[0.07] p-6 lg:border-b-0 lg:border-r">
          <div className="mx-auto mb-3 flex w-full max-w-[520px] flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F3F4F6]">
                01. Magic Canvas 局部重绘
              </h2>
              <p className="mt-0.5 text-xs text-[#7C8496]">
                支持画笔、橡皮擦、涂抹撤销/前进与画布缩放拖拽（按住 Space 临时抓手）
              </p>
            </div>
            {inpaintVersions.length > 1 && (
              <div className="flex items-center gap-1 rounded-lg border border-white/[0.09] bg-[#13151C] px-2 py-1 text-[11px] text-[#9CA3AF]">
                <span>重绘版本</span>
                <button
                  type="button"
                  disabled={inpaintVersionIdx <= 0}
                  onClick={() => setInpaintVersionIdx((i) => Math.max(0, i - 1))}
                  className="rounded p-0.5 hover:bg-white/10 hover:text-white disabled:opacity-35"
                  title="回退上一版重绘底图"
                >
                  <Undo2 className="h-3 w-3" />
                </button>
                <span className="font-mono-tabular text-[#E5A93C]">
                  {inpaintVersionIdx + 1}/{inpaintVersions.length}
                </span>
                <button
                  type="button"
                  disabled={inpaintVersionIdx >= inpaintVersions.length - 1}
                  onClick={() =>
                    setInpaintVersionIdx((i) =>
                      Math.min(inpaintVersions.length - 1, i + 1)
                    )
                  }
                  className="rounded p-0.5 hover:bg-white/10 hover:text-white disabled:opacity-35"
                  title="前进至下一版重绘底图"
                >
                  <Redo2 className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          {/* Masking Pro Toolbar: Brush / Eraser / Pan / Undo / Redo / Zoom / Reset */}
          <div className="mx-auto mb-3 flex w-full max-w-[520px] flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#13151C] px-2.5 py-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setMaskTool('brush')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  effectiveTool === 'brush'
                    ? 'bg-[#E5A93C] text-[#090A0D]'
                    : 'text-[#D1D5DB] hover:bg-white/[0.06]'
                }`}
              >
                <Paintbrush className="h-3 w-3" />
                涂抹
              </button>
              <button
                type="button"
                onClick={() => setMaskTool('eraser')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  effectiveTool === 'eraser'
                    ? 'bg-[#E5A93C] text-[#090A0D]'
                    : 'text-[#D1D5DB] hover:bg-white/[0.06]'
                }`}
              >
                <Eraser className="h-3 w-3" />
                擦除
              </button>
              <button
                type="button"
                onClick={() => setMaskTool('pan')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  effectiveTool === 'pan'
                    ? 'bg-[#E5A93C] text-[#090A0D]'
                    : 'text-[#D1D5DB] hover:bg-white/[0.06]'
                }`}
                title="拖动画布查看细节（也可随时按住空格键拖动）"
              >
                <Hand className="h-3 w-3" />
                拖动
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!canMaskUndo}
                onClick={handleMaskUndo}
                title="撤销涂抹 (Ctrl/Cmd+Z)"
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#090A0D] px-2 py-1 text-[11px] text-[#D1D5DB] hover:text-white disabled:opacity-35"
              >
                <Undo2 className="h-3 w-3" />
                撤销
              </button>
              <button
                type="button"
                disabled={!canMaskRedo}
                onClick={handleMaskRedo}
                title="前进涂抹 (Ctrl/Cmd+Shift+Z)"
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#090A0D] px-2 py-1 text-[11px] text-[#D1D5DB] hover:text-white disabled:opacity-35"
              >
                <Redo2 className="h-3 w-3" />
                前进
              </button>
              <button
                type="button"
                disabled={!hasMaskStrokes}
                onClick={resetMaskCanvas}
                className="rounded-md border border-white/[0.08] bg-[#090A0D] px-2 py-1 text-[11px] text-[#9CA3AF] hover:text-white disabled:opacity-35"
              >
                清空
              </button>
            </div>

            <div className="flex w-full items-center justify-between gap-3 border-t border-white/[0.06] pt-1.5">
              <label className="flex items-center gap-2 text-[11px] text-[#7C8496]">
                笔刷大小
                <input
                  type="range"
                  min={8}
                  max={72}
                  value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                  className="w-24 accent-[#E5A93C]"
                />
                <span className="font-mono-tabular w-6 text-right text-[#D1D5DB]">
                  {brushSize}
                </span>
              </label>

              <div className="flex items-center gap-1 text-[11px] text-[#9CA3AF]">
                <button
                  type="button"
                  onClick={() =>
                    setZoom((z) => {
                      const next = Math.max(1, Number((z - 0.25).toFixed(2)));
                      if (next === 1) setPanOffset({ x: 0, y: 0 });
                      return next;
                    })
                  }
                  className="rounded p-1 hover:bg-white/10 hover:text-white"
                  title="缩小"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="font-mono-tabular w-10 text-center text-[#D1D5DB]">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                  className="rounded p-1 hover:bg-white/10 hover:text-white"
                  title="放大精细涂抹"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPanOffset({ x: 0, y: 0 });
                  }}
                  className="ml-1 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-[#9CA3AF] hover:bg-white/10 hover:text-white"
                  title="复位画布视图"
                >
                  <RotateCcw className="h-3 w-3" />
                  复位
                </button>
              </div>
            </div>
          </div>

          {/* Interactive Zoomable / Pannable Mask Viewport */}
          <div
            onPointerDown={handleMaskPointerDown}
            onPointerMove={handleMaskPointerMove}
            onPointerUp={handleMaskPointerUp}
            onPointerCancel={handleMaskPointerUp}
            onWheel={handleMaskWheel}
            className={`relative mx-auto aspect-square w-full max-w-[520px] overflow-hidden rounded-2xl border border-white/[0.1] bg-[#13151C] shadow-[0_18px_48px_rgba(0,0,0,0.5)] touch-none ${
              effectiveTool === 'pan'
                ? 'cursor-grab active:cursor-grabbing'
                : 'cursor-crosshair'
            }`}
          >
            <div
              style={{
                transform: `translate3d(${panOffset.x}px, ${panOffset.y}px, 0) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              className="relative h-full w-full transition-transform duration-75"
            >
              {baseImageUrl && (
                <img
                  src={baseImageUrl}
                  alt={activeTask.title}
                  referrerPolicy="no-referrer"
                  className="pointer-events-none h-full w-full select-none object-cover"
                />
              )}
              <canvas
                ref={maskCanvasRef}
                width={CANVAS_SIZE}
                height={CANVAS_SIZE}
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
            </div>

            {maskHistoryIdx > 0 && (
              <div className="pointer-events-none absolute bottom-2.5 left-2.5 rounded-md bg-black/70 px-2 py-0.5 font-mono-tabular text-[10px] text-[#FDE68A]">
                已记录 {maskHistoryIdx} 步涂抹
              </div>
            )}
          </div>

          <div className="mx-auto mt-4 w-full max-w-[520px] space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {[
                '移除涂抹区域的背景杂物并补全台面纹理',
                '优化金属倒角高光与接触阴影',
                '清理留白区噪点使其更适合排版',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setInstruction(preset)}
                  className="rounded-lg border border-white/[0.08] bg-[#13151C] px-2.5 py-1 text-[11px] text-[#9CA3AF] hover:border-white/20 hover:text-white"
                >
                  {preset}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="输入局部重绘指令..."
                className="flex-1 rounded-xl border border-white/[0.1] bg-[#13151C] px-3.5 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
              />
              <button
                type="button"
                disabled={inpainting}
                onClick={() => void handleInpaint()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 hover:bg-[#EEB854] disabled:opacity-50"
              >
                {inpainting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Paintbrush className="h-3.5 w-3.5" />
                )}
                {inpainting ? '重绘中...' : '执行局部重绘'}
              </button>
            </div>
          </div>
        </section>

        {/* ============================================================
            RIGHT ARTBOARD: Konva.js Composer + Logo/Image + Template CRUD + Country Layout Presets
           ============================================================ */}
        <section className="flex flex-col p-6">
          {/* Header + Template Selector + Template CRUD Triggers */}
          <div className="mx-auto mb-3 flex w-full max-w-[520px] flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F3F4F6]">
                02. Konva.js 多语种无损排版台
              </h2>
              <p className="mt-0.5 text-xs text-[#7C8496]">
                支持导入图片/Logo、创建与修改样式模板、按国家自动套用排版习惯
              </p>
            </div>
          </div>

          {/* Template & Overlay Asset Toolbar */}
          <div className="mx-auto mb-3 flex w-full max-w-[520px] flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#13151C] px-2.5 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <select
                aria-label="选择排版模板"
                value={selectedTemplateId}
                onChange={(e) => {
                  setSelectedTemplateId(e.target.value);
                  setEditingTemplate(false);
                }}
                className="min-w-0 flex-1 rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
              >
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                    {tpl.locale_code && tpl.locale_code !== 'all'
                      ? ` [${tpl.locale_code.toUpperCase()}]`
                      : ''}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setEditingTemplate((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  editingTemplate
                    ? 'border-[#E5A93C] bg-[#E5A93C]/15 text-[#FDE68A]'
                    : 'border-white/[0.1] bg-[#090A0D] text-[#D1D5DB] hover:text-white'
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
                {editingTemplate ? '收起模板编辑' : '编辑模板'}
              </button>

              <button
                type="button"
                disabled={savingTemplate}
                onClick={() => void handleSaveAsNewTemplate()}
                title="将当前布局与样式另存为新模板"
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#090A0D] px-2 py-1 text-[11px] text-[#D1D5DB] whitespace-nowrap shrink-0 hover:text-white"
              >
                <CopyPlus className="h-3 w-3" />
                另存
              </button>
            </div>

            <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-1.5">
              <div className="flex items-center gap-1.5">
                <label className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#181B24] border border-white/[0.1] px-2.5 py-1 text-[11px] font-medium text-[#F3F4F6] hover:border-[#E5A93C]/60">
                  {uploadingOverlay ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ImagePlus className="h-3 w-3 text-[#E5A93C]" />
                  )}
                  导入图片 / Logo
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={(e) => void handleUploadLocalOverlay(e)}
                    className="hidden"
                  />
                </label>

                {activeBrand?.logo_url && (
                  <button
                    type="button"
                    onClick={() =>
                      addOverlayImageToCanvas(
                        activeBrand.logo_url!,
                        `${activeBrand.name.split('·')[0]} Logo`
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-[#D1D5DB] hover:text-white"
                  >
                    <Sparkles className="h-3 w-3 text-[#E5A93C]" />
                    插入品牌 Logo
                  </button>
                )}

                {productFolderPickableImages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAssetPicker((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-[#9CA3AF] hover:text-white"
                  >
                    <Layers className="h-3 w-3" />
                    从产品目录选图
                  </button>
                )}
              </div>

              <span className="font-mono-tabular text-[11px] text-[#7C8496]">
                贴图层: {overlayLayers.length}
              </span>
            </div>

            {/* Pick from Brand / Product Folder Drawer */}
            {showAssetPicker && (
              <div className="w-full border-t border-white/[0.06] pt-2">
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#9CA3AF]">
                  <span>点击快速添加到画布：</span>
                  <button
                    type="button"
                    onClick={() => setShowAssetPicker(false)}
                    className="text-[#7C8496] hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {productFolderPickableImages.map((item, idx) => (
                    <button
                      key={`${item.url}_${idx}`}
                      type="button"
                      onClick={() => {
                        addOverlayImageToCanvas(item.url, item.label);
                        setShowAssetPicker(false);
                      }}
                      className="flex shrink-0 flex-col items-center rounded-lg border border-white/[0.08] bg-[#090A0D] p-1.5 hover:border-[#E5A93C]"
                    >
                      <img
                        src={item.url}
                        alt={item.label}
                        referrerPolicy="no-referrer"
                        className="h-10 w-10 rounded object-contain bg-[#13151C]"
                      />
                      <span className="mt-1 max-w-[72px] truncate text-[10px] text-[#D1D5DB]">
                        {item.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Inline Template Editor Panel */}
            {editingTemplate && templateDraft && (
              <div className="w-full space-y-2.5 border-t border-white/[0.08] pt-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-0.5 block text-[10px] text-[#7C8496]">模板名称</label>
                    <input
                      type="text"
                      value={templateDraft.name}
                      onChange={(e) =>
                        setTemplateDraft({ ...templateDraft, name: e.target.value })
                      }
                      className="w-full rounded-md border border-white/[0.1] bg-[#090A0D] px-2 py-1 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="mb-0.5 block text-[10px] text-[#7C8496]">留白方向</label>
                      <select
                        value={templateDraft.safe_area}
                        onChange={(e) => {
                          const sa = e.target.value as SafeAreaPosition;
                          const presetBox =
                            sa === 'right'
                              ? { x: 0.56, y: 0.12, w: 0.4, h: 0.76 }
                              : sa === 'bottom'
                              ? { x: 0.05, y: 0.7, w: 0.9, h: 0.25 }
                              : sa === 'top'
                              ? { x: 0.05, y: 0.05, w: 0.9, h: 0.26 }
                              : { x: 0.04, y: 0.14, w: 0.36, h: 0.72 };
                          setTemplateDraft({
                            ...templateDraft,
                            safe_area: sa,
                            safe_area_box: presetBox,
                            konva_schema: {
                              ...templateDraft.konva_schema,
                              align: sa === 'right' ? 'right' : 'left',
                            },
                          });
                        }}
                        className="w-full rounded-md border border-white/[0.1] bg-[#090A0D] px-1.5 py-1 text-[11px] text-[#F3F4F6]"
                      >
                        <option value="left">左侧 Left</option>
                        <option value="right">右侧 Right</option>
                        <option value="bottom">底部 Bottom</option>
                        <option value="top">顶部 Top</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] text-[#7C8496]">适配国家</label>
                      <select
                        value={templateDraft.locale_code || 'all'}
                        onChange={(e) =>
                          setTemplateDraft({
                            ...templateDraft,
                            locale_code: e.target.value as SupportedLanguageCode | 'all',
                          })
                        }
                        className="w-full rounded-md border border-white/[0.1] bg-[#090A0D] px-1.5 py-1 text-[11px] text-[#F3F4F6]"
                      >
                        <option value="all">通用</option>
                        {localePresets.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.nameZh}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Safe Area Box Sliders */}
                <div className="grid grid-cols-4 gap-2 text-[10px] text-[#9CA3AF]">
                  {(
                    [
                      { key: 'x', label: 'X%' },
                      { key: 'y', label: 'Y%' },
                      { key: 'w', label: '宽%' },
                      { key: 'h', label: '高%' },
                    ] as const
                  ).map((axis) => (
                    <label key={axis.key} className="block">
                      <span className="flex justify-between">
                        <span>{axis.label}</span>
                        <span className="font-mono-tabular text-[#E5A93C]">
                          {Math.round(templateDraft.safe_area_box[axis.key] * 100)}
                        </span>
                      </span>
                      <input
                        type="range"
                        min={axis.key === 'w' || axis.key === 'h' ? 15 : 0}
                        max={axis.key === 'w' || axis.key === 'h' ? 96 : 80}
                        value={Math.round(templateDraft.safe_area_box[axis.key] * 100)}
                        onChange={(e) =>
                          setTemplateDraft({
                            ...templateDraft,
                            safe_area_box: {
                              ...templateDraft.safe_area_box,
                              [axis.key]: Number(e.target.value) / 100,
                            },
                          })
                        }
                        className="mt-0.5 w-full accent-[#E5A93C]"
                      />
                    </label>
                  ))}
                </div>

                {/* Typography, Colors, Align & Scrim */}
                <div className="grid grid-cols-4 gap-2">
                  <label className="block text-[10px] text-[#7C8496]">
                    主字号
                    <input
                      type="number"
                      min={18}
                      max={64}
                      value={templateDraft.konva_schema.titleFontSize}
                      onChange={(e) =>
                        setTemplateDraft({
                          ...templateDraft,
                          konva_schema: {
                            ...templateDraft.konva_schema,
                            titleFontSize: Number(e.target.value) || 32,
                          },
                        })
                      }
                      className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#090A0D] px-2 py-1 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </label>
                  <label className="block text-[10px] text-[#7C8496]">
                    副字号
                    <input
                      type="number"
                      min={11}
                      max={32}
                      value={templateDraft.konva_schema.subFontSize}
                      onChange={(e) =>
                        setTemplateDraft({
                          ...templateDraft,
                          konva_schema: {
                            ...templateDraft.konva_schema,
                            subFontSize: Number(e.target.value) || 16,
                          },
                        })
                      }
                      className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#090A0D] px-2 py-1 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </label>
                  <label className="block text-[10px] text-[#7C8496]">
                    对齐
                    <select
                      value={templateDraft.konva_schema.align}
                      onChange={(e) =>
                        setTemplateDraft({
                          ...templateDraft,
                          konva_schema: {
                            ...templateDraft.konva_schema,
                            align: e.target.value as 'left' | 'right' | 'center',
                          },
                        })
                      }
                      className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#090A0D] px-1.5 py-1 text-[11px] text-[#F3F4F6]"
                    >
                      <option value="left">左对齐</option>
                      <option value="center">居中</option>
                      <option value="right">右对齐</option>
                    </select>
                  </label>
                  <label className="block text-[10px] text-[#7C8496]">
                    衬底遮罩
                    <select
                      value={templateDraft.konva_schema.overlayScrim || 'none'}
                      onChange={(e) =>
                        setTemplateDraft({
                          ...templateDraft,
                          konva_schema: {
                            ...templateDraft.konva_schema,
                            overlayScrim: e.target.value as
                              | 'none'
                              | 'dark_left'
                              | 'dark_right'
                              | 'dark_bottom'
                              | 'light_soft',
                          },
                        })
                      }
                      className="mt-0.5 w-full rounded border border-white/[0.1] bg-[#090A0D] px-1.5 py-1 text-[11px] text-[#F3F4F6]"
                    >
                      <option value="none">无遮罩</option>
                      <option value="dark_left">左侧暗渐变</option>
                      <option value="dark_right">右侧暗渐变</option>
                      <option value="dark_bottom">底部暗渐变</option>
                      <option value="light_soft">柔和浅色底</option>
                    </select>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3 text-[10px] text-[#9CA3AF]">
                    <label className="flex items-center gap-1">
                      主色
                      <input
                        type="color"
                        value={templateDraft.konva_schema.titleColor}
                        onChange={(e) =>
                          setTemplateDraft({
                            ...templateDraft,
                            konva_schema: {
                              ...templateDraft.konva_schema,
                              titleColor: e.target.value,
                            },
                          })
                        }
                        className="h-5 w-6 cursor-pointer rounded border border-white/15 bg-transparent"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      副色
                      <input
                        type="color"
                        value={templateDraft.konva_schema.subColor}
                        onChange={(e) =>
                          setTemplateDraft({
                            ...templateDraft,
                            konva_schema: {
                              ...templateDraft.konva_schema,
                              subColor: e.target.value,
                            },
                          })
                        }
                        className="h-5 w-6 cursor-pointer rounded border border-white/15 bg-transparent"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      徽章
                      <input
                        type="color"
                        value={templateDraft.konva_schema.badgeBg}
                        onChange={(e) =>
                          setTemplateDraft({
                            ...templateDraft,
                            konva_schema: {
                              ...templateDraft.konva_schema,
                              badgeBg: e.target.value,
                            },
                          })
                        }
                        className="h-5 w-6 cursor-pointer rounded border border-white/15 bg-transparent"
                      />
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={templateDraft.konva_schema.showBrandChip !== false}
                        onChange={(e) =>
                          setTemplateDraft({
                            ...templateDraft,
                            konva_schema: {
                              ...templateDraft.konva_schema,
                              showBrandChip: e.target.checked,
                            },
                          })
                        }
                        className="accent-[#E5A93C]"
                      />
                      显示品牌标
                    </label>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {templates.length > 1 && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteCurrentTemplate()}
                        className="inline-flex items-center gap-1 rounded-md border border-[#EF4444]/30 px-2 py-1 text-[11px] text-[#FCA5A5] hover:bg-[#EF4444]/10"
                      >
                        <Trash2 className="h-3 w-3" />
                        删除
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={savingTemplate}
                      onClick={() => void handleSaveEditedTemplate()}
                      className="inline-flex items-center gap-1 rounded-md bg-[#E5A93C] px-2.5 py-1 text-[11px] font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-50"
                    >
                      <Save className="h-3 w-3" />
                      保存模板修改
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Konva Stage */}
          <div
            ref={konvaContainerRef}
            className="mx-auto aspect-square w-full max-w-[520px] overflow-hidden rounded-2xl border border-white/[0.1] bg-[#13151C] shadow-[0_18px_48px_rgba(0,0,0,0.5)]"
          />

          {/* Imported Logo / Image Layer Controls */}
          {overlayLayers.length > 0 && (
            <div className="mx-auto mt-3 w-full max-w-[520px] space-y-1.5 rounded-xl border border-white/[0.08] bg-[#13151C] p-2.5">
              <div className="flex items-center justify-between text-[11px] text-[#9CA3AF]">
                <span>已导入图片 / Logo 图层（点击画布可拖拽缩放旋转）</span>
                <button
                  type="button"
                  onClick={() => setOverlayLayers([])}
                  className="text-[10px] text-[#7C8496] hover:text-[#FCA5A5]"
                >
                  清空全部贴图
                </button>
              </div>
              {overlayLayers.map((layer) => {
                const active = selectedOverlayId === layer.id;
                return (
                  <div
                    key={layer.id}
                    onClick={() => {
                      setSelectedOverlayId(layer.id);
                      const node = imageNodeMapRef.current.get(layer.id);
                      if (node && transformerRef.current) {
                        transformerRef.current.nodes([node]);
                        overlayLayerRef.current?.batchDraw();
                      }
                    }}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                      active
                        ? 'border-[#E5A93C]/60 bg-[#E5A93C]/10'
                        : 'border-white/[0.06] bg-[#090A0D]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <img
                        src={layer.url}
                        alt={layer.label}
                        className="h-6 w-6 rounded bg-[#181B24] object-contain"
                      />
                      <span className="truncate text-[11px] text-[#F3F4F6]">
                        {layer.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-1 text-[10px] text-[#7C8496]">
                        透明度
                        <input
                          type="range"
                          min={20}
                          max={100}
                          value={Math.round(layer.opacity * 100)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const op = Number(e.target.value) / 100;
                            setOverlayLayers((prev) =>
                              prev.map((it) =>
                                it.id === layer.id ? { ...it, opacity: op } : it
                              )
                            );
                          }}
                          className="w-14 accent-[#E5A93C]"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveOverlayZ(layer.id, 'up');
                        }}
                        className="rounded p-1 text-[#9CA3AF] hover:bg-white/10 hover:text-white"
                        title="上移一层"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveOverlayZ(layer.id, 'down');
                        }}
                        className="rounded p-1 text-[#9CA3AF] hover:bg-white/10 hover:text-white"
                        title="下移一层"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOverlayLayers((prev) =>
                            prev.filter((it) => it.id !== layer.id)
                          );
                          if (selectedOverlayId === layer.id) setSelectedOverlayId(null);
                        }}
                        className="rounded p-1 text-[#9CA3AF] hover:bg-[#EF4444]/15 hover:text-[#FCA5A5]"
                        title="移除图层"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Country / Language + Style + Editable Country Layout Habit Card */}
          <div className="mx-auto mt-4 w-full max-w-[520px] space-y-3">
            <div className="rounded-xl border border-white/[0.08] bg-[#13151C] p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[#F3F4F6]">
                  <Languages className="h-3.5 w-3.5 text-[#E5A93C]" />
                  <span>国家排版习惯与风格转译</span>
                  <span className="text-[11px] font-normal text-[#7C8496]">
                    · {langCfg.region} · {langCfg.direction.toUpperCase()}
                  </span>
                </div>
                <select
                  aria-label="选择文案风格喜好"
                  value={copyStyle}
                  onChange={(e) => setCopyStyle(e.target.value as CopyStyleKey)}
                  className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-1 text-[11px] text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                >
                  {COPY_STYLE_PRESETS.map((st) => (
                    <option key={st.key} value={st.key}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {localePresets.map((lang) => {
                  const active = activeLang === lang.code;
                  return (
                    <button
                      key={lang.code}
                      type="button"
                      disabled={translating}
                      onClick={() => void handleTranslate(lang.code)}
                      title={`${lang.nameZh} (${lang.nativeName}) · ${lang.layoutHabitTitle}`}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                        active
                          ? 'border-[#E5A93C] bg-[#E5A93C]/15 text-[#FDE68A]'
                          : 'border-white/[0.09] bg-[#090A0D] text-[#D1D5DB] hover:border-white/25 hover:text-white'
                      }`}
                    >
                      {translating && active ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Wand2 className="h-3 w-3 opacity-65" />
                      )}
                      {lang.nameZh}
                      <span className="text-[10px] opacity-70">{lang.nativeName}</span>
                    </button>
                  );
                })}
              </div>

              {/* Country Layout Habit Preview & Edit Trigger */}
              <div className="rounded-lg border border-white/[0.07] bg-[#090A0D] p-2.5 text-[11px]">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium text-[#F3F4F6]">
                      {langCfg.layoutHabitTitle}
                    </div>
                    <p className="mt-0.5 leading-relaxed text-[#9CA3AF]">
                      {langCfg.layoutHabitSummary}
                    </p>
                    <p className="mt-1 text-[#7C8496]">
                      审美喜好：{langCfg.visualPreference}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openLocaleConfigPanel(activeLang)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.12] bg-[#13151C] px-2 py-1 text-[11px] text-[#E5A93C] hover:border-[#E5A93C]/60"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    配置多语言预设
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 text-[11px] text-[#7C8496]">
                  <label className="flex items-center gap-1.5 text-[#9CA3AF]">
                    <input
                      type="checkbox"
                      checked={autoApplyLocaleLayout}
                      onChange={(e) => setAutoApplyLocaleLayout(e.target.checked)}
                      className="accent-[#E5A93C]"
                    />
                    切语言自动套用国家默认排版与推荐风格
                  </label>
                  <button
                    type="button"
                    disabled={translating}
                    onClick={() => void handleTranslate(activeLang, copyStyle)}
                    className="text-[#E5A93C] hover:underline whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    按「{styleCfg.label}」重新转译
                  </button>
                </div>
              </div>
            </div>

            {/* Editable Title & Subtitle */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-[#7C8496]">主标题卖点（支持画布拖拽）</span>
                  <span
                    className={`font-mono-tabular ${
                      titleOverBudget ? 'text-[#F59E0B]' : 'text-[#7C8496]'
                    }`}
                  >
                    {copyTitle.length}/{langCfg.maxTitleChars}
                  </span>
                </div>
                <input
                  type="text"
                  dir={langCfg.direction}
                  value={copyTitle}
                  onChange={(e) => setCopyTitle(e.target.value)}
                  className="w-full rounded-xl border border-white/[0.1] bg-[#13151C] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-[#7C8496]">副标题 / 参数卖点</span>
                  <span
                    className={`font-mono-tabular ${
                      subOverBudget ? 'text-[#F59E0B]' : 'text-[#7C8496]'
                    }`}
                  >
                    {copySub.length}/{langCfg.maxSubChars}
                  </span>
                </div>
                <input
                  type="text"
                  dir={langCfg.direction}
                  value={copySub}
                  onChange={(e) => setCopySub(e.target.value)}
                  className="w-full rounded-xl border border-white/[0.1] bg-[#13151C] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                />
              </div>
            </div>

            {/* Back-Translation & Layout Safety Verification */}
            {(backTranslation || layoutCheckNote || titleOverBudget || subOverBudget) && (
              <div className="rounded-xl border border-white/[0.08] bg-[#13151C]/80 px-3 py-2 text-[11px] leading-relaxed text-[#9CA3AF]">
                {backTranslation && (
                  <div className="flex items-start gap-1.5">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                    <span>
                      <strong className="font-medium text-[#E5E7EB]">中文回译校验：</strong>
                      {backTranslation}
                    </span>
                  </div>
                )}
                {layoutCheckNote && (
                  <div className="mt-1 text-[#7C8496]">排版校对：{layoutCheckNote}</div>
                )}
                {(titleOverBudget || subOverBudget) && (
                  <div className="mt-1 text-[#F59E0B]">
                    字符略超 {langCfg.nameZh} 推荐安全宽度，画布已按 {Math.round((langCfg.fontScale || 1) * 100)}% 国家字号系数自适应防溢出。
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export function StudioComposerView() {
  const [mode, setMode] = useState<'unified' | 'advanced'>('unified');

  if (mode === 'unified') {
    return <UnifiedKonvaWorkbench onOpenAdvanced={() => setMode('advanced')} />;
  }

  return <StudioComposerAdvanced onOpenUnified={() => setMode('unified')} />;
}
