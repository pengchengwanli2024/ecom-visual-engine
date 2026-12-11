import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MutableRefObject,
} from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  Box,
  ChevronRight,
  Copy,
  Crop,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileCode2,
  Film,
  FlipHorizontal2,
  FlipVertical2,
  Grid2X2,
  Grid3X3,
  History,
  ImagePlus,
  Italic,
  Languages,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  MoreHorizontal,
  Move,
  Palette,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  ScanText,
  Scissors,
  Shapes,
  ShieldCheck,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Type,
  Undo2,
  Unlock,
  WandSparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  Group,
  Image as KonvaImage,
  Layer,
  Line,
  Rect,
  Stage,
  Text,
  Transformer,
} from 'react-konva';
import Konva from 'konva';
import {
  DESIGN_ELEMENT_PRESETS,
  STUDIO_FONT_FAMILIES,
  TEXT_STYLE_PRESETS,
} from '../../constants/designElements';
import type { KonvaSchema, Locale, SafeAreaSide } from '../../types/domain';
import type {
  CopilotStudioAction,
  DesignElement,
  DirectPolishExtendedOperation,
  DirectPolishSummary,
  EditableTextLayer,
  ImageTransform,
  SliceGridCustomOptions,
  SupportedLanguageCode,
  TranslateLayerInput,
  TranslateLayersResult,
} from '../../types/workbench';
import { fitArtboardSize, requestedArtboardSize } from '../../utils/artboard';
import { applyQuickTextCommand } from '../../utils/textEditRules';
import {
  FloatingActionPill,
  FloatingPillDivider,
  FloatingToolDock,
  type FloatingToolItem,
} from '../ui';
import { DesignElementNode } from './DesignElementNode';
import { exportStudioShowcaseGif } from './GifExportHelper';
import { GridSliceModal } from './GridSliceModal';
import { PhysicalMockupModal } from './PhysicalMockupModal';
import { downloadVectorSvg } from './VectorExportHelper';

interface BrushStroke {
  points: number[];
  strokeWidth: number;
}

type LeftPanelTab = 'elements' | 'text' | 'layers' | 'image' | 'inpaint';
type SelectedKind = 'text' | 'element';
type PlatformSafeGuide =
  | 'off'
  | 'ozon_3_4'
  | 'xhs_social'
  | 'amazon_white'
  | 'tiktok_9_16'
  | 'livestream_60';

const PLATFORM_SAFE_GUIDES: Array<{
  id: PlatformSafeGuide;
  label: string;
}> = [
  { id: 'off', label: '安全区: 关' },
  { id: 'ozon_3_4', label: 'Ozon 3:4' },
  { id: 'xhs_social', label: '小红书' },
  { id: 'amazon_white', label: 'Amazon 85%' },
  { id: 'tiktok_9_16', label: 'TikTok 9:16' },
  { id: 'livestream_60', label: '直播 60%' },
];

type CopyExpansionLocale = 'de' | 'ja' | 'ru';

export interface PolishVerificationBadge {
  operation: DirectPolishExtendedOperation;
  changed: boolean;
  has_alpha: boolean;
  sha256: string;
  engine_used: string;
  transparent_ratio?: number;
}

interface PolishHistoryItem extends PolishVerificationBadge {
  id: string;
  timestamp: string;
  label: string;
}

const LOVART_CANVAS_BG_SWATCHES: Array<{ hex: string; label: string }> = [
  { hex: '#F5F5F5', label: '浅灰画廊 #F5F5F5' },
  { hex: '#E8E8E8', label: '柔雾灰 #E8E8E8' },
  { hex: '#7A7A7A', label: '中性灰 #7A7A7A' },
  { hex: '#1A1A1A', label: '深炭黑 #1A1A1A' },
  { hex: '#161616', label: '纯黑棚拍 #161616' },
];

function measureImageTransparency(img: HTMLImageElement): number | null {
  try {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh) return null;
    const sampleW = Math.min(128, nw);
    const sampleH = Math.min(128, nh);
    const canvas = document.createElement('canvas');
    canvas.width = sampleW;
    canvas.height = sampleH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, sampleW, sampleH);
    ctx.drawImage(img, 0, 0, sampleW, sampleH);
    const { data } = ctx.getImageData(0, 0, sampleW, sampleH);
    let transparent = 0;
    const total = sampleW * sampleH;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 24) transparent += 1;
    }
    return total > 0 ? transparent / total : 0;
  } catch {
    return null;
  }
}

function estimateTextLinePx(
  text: string,
  fontSize: number,
  letterSpacing = 0
): number {
  let width = 0;
  for (const ch of text) {
    if (ch === '\n') continue;
    const isCjk = /[\u3000-\u9FFF\uF900-\uFAFF]/.test(ch);
    const isUpper = /[A-ZА-ЯЁÄÖÜ]/.test(ch);
    const ratio = isCjk ? 1.0 : isUpper ? 0.68 : 0.56;
    width += fontSize * ratio + letterSpacing;
  }
  return width;
}

function evaluateCopyExpansion(
  layer: EditableTextLayer,
  safeBoxWidth: number,
  locale: CopyExpansionLocale
): {
  locale: CopyExpansionLocale;
  expansionPct: number;
  estimatedExpandedPx: number;
  availableBudgetPx: number;
  utilizationPct: number;
  estimatedLines: number;
  maxLines: number;
  overflowRisk: boolean;
  warningRisk: boolean;
  longToken: string | null;
  summary: string;
} {
  const factor = locale === 'ja' ? 1.1 : 1.25;
  const expansionPct = Math.round((factor - 1) * 100);
  const rawText = (layer.text || '').trim();
  const basePx = estimateTextLinePx(
    rawText,
    layer.font_size,
    layer.letter_spacing || 0
  );
  const estimatedExpandedPx = Math.round(basePx * factor);
  const maxLines = layer.role === 'title' ? 2 : 3;
  const effectiveBoxWidth = Math.max(80, Math.min(layer.width, safeBoxWidth));
  const availableBudgetPx = effectiveBoxWidth * maxLines;
  const utilizationPct =
    rawText.length === 0
      ? 0
      : Math.round((estimatedExpandedPx / Math.max(1, availableBudgetPx)) * 100);
  const estimatedLines =
    rawText.length === 0
      ? 1
      : Math.max(1, Math.ceil(estimatedExpandedPx / Math.max(80, layer.width)));

  const tokens = rawText.split(/\s+/).filter(Boolean);
  const longToken =
    locale === 'de'
      ? tokens.find((tok) => tok.length >= 18 && !tok.includes('-')) || null
      : null;
  const longTokenPx = longToken
    ? estimateTextLinePx(longToken, layer.font_size, layer.letter_spacing || 0)
    : 0;

  const exceedsSafeWidth = layer.width > safeBoxWidth + 8;
  const overflowRisk =
    utilizationPct > 100 ||
    estimatedLines > maxLines ||
    exceedsSafeWidth ||
    (longTokenPx > layer.width && longToken !== null);
  const warningRisk = !overflowRisk && utilizationPct >= 82;

  const langTag =
    locale === 'de' ? 'DE 德语' : locale === 'ru' ? 'RU 俄语' : 'JP 日语';
  let summary = `${langTag} +${expansionPct}% · ${estimatedLines}/${maxLines}行`;
  if (longToken && longTokenPx > layer.width) {
    summary = `${langTag} 长词超宽`;
  } else if (exceedsSafeWidth) {
    summary = `超安全区 (${Math.round(safeBoxWidth)}px)`;
  } else if (overflowRisk) {
    summary = `${langTag} 溢出风险 (${utilizationPct}%)`;
  } else if (warningRisk) {
    summary = `${langTag} 接近上限 (${utilizationPct}%)`;
  }

  return {
    locale,
    expansionPct,
    estimatedExpandedPx,
    availableBudgetPx,
    utilizationPct,
    estimatedLines,
    maxLines,
    overflowRisk,
    warningRisk,
    longToken,
    summary,
  };
}

interface HistoryEntry {
  layers: EditableTextLayer[];
  elements: DesignElement[];
}

interface InlineEditState {
  kind: SelectedKind;
  id: string;
  value: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  color: string;
  align: 'left' | 'center' | 'right';
  fontFamily: string;
  fontWeight: number;
}

interface Props {
  imageElement: HTMLImageElement;
  originalImageElement?: HTMLImageElement | null;
  initialPolishVerification?: PolishVerificationBadge | null;
  imageUrl?: string;
  aspectRatio?: string;
  safeArea: SafeAreaSide;
  initialTitle: string;
  initialSub: string;
  initialTextLayers?: EditableTextLayer[];
  initialDesignElements?: DesignElement[];
  initialImageTransform?: ImageTransform | null;
  primaryColor: string;
  accentColor: string;
  brandLogoUrl?: string;
  brandName?: string;
  productName?: string;
  layoutSchema?: KonvaSchema | null;
  compareOriginal?: boolean;
  onToggleCompareOriginal?: () => void;
  exportTriggerRef?: MutableRefObject<(() => void) | null>;
  canvasViewportBg?: string;
  onChangeCanvasViewportBg?: (bg: string) => void;
  onApplySplitBackground?: (backgroundUrl: string) => void;
  onDraftChange?: () => void;
  onNotify?: (notice: { type: 'info' | 'error'; text: string }) => void;
  exportBlocked?: boolean;
  onSubmitInpaintMask: (maskDataUrl: string, instruction?: string) => void;
  onTranslate: (
    lang: Locale,
    title: string,
    sub: string
  ) => Promise<{ title: string; sub: string }>;
  onTranslateLayers?: (
    layers: TranslateLayerInput[],
    lang: SupportedLanguageCode
  ) => Promise<TranslateLayersResult | null>;
  onCopyCommit: (title: string, sub: string) => void;
  onTextLayersCommit?: (layers: EditableTextLayer[]) => void;
  onDesignElementsCommit?: (elements: DesignElement[]) => void;
  onImageTransformCommit?: (transform: ImageTransform) => void;
  onUploadSticker?: (dataUrl: string) => Promise<string | null>;
  onOutpaint?: (
    aspectRatio: '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
  ) => void;
  onSliceGrid?: (
    rows: 2 | 3 | 4 | 5,
    cols: 2 | 3 | 4 | 5,
    options?: SliceGridCustomOptions
  ) => Promise<void>;
  onDirectPolish?: (
    op: DirectPolishExtendedOperation
  ) => Promise<
    | DirectPolishSummary
    | {
        changed: boolean;
        has_alpha: boolean;
        sha256: string;
        engine_used: string;
        url?: string;
        foreground_url?: string;
        background_url?: string;
        operation?: DirectPolishExtendedOperation;
        transparent_ratio?: number;
      }
    | null
  >;
  onDetectText?: () => Promise<{
    lines: Array<{
      text: string;
      x: number;
      y: number;
      width: number;
      height: number;
    }>;
    warning?: string;
    engine_language?: string;
  } | null>;
  onExportZip: () => void;
  onPersistPng?: (dataUrl: string, fileName: string) => Promise<boolean>;
  onAskCopilot?: (seedPrompt?: string) => void;
  externalAction?: CopilotStudioAction | null;
  onExternalActionHandled?: () => void;
}

const LOCALES: Array<{ lang: Locale; label: string }> = [
  { lang: 'zh', label: '中' },
  { lang: 'en', label: 'EN' },
  { lang: 'ru', label: 'RU' },
  { lang: 'ja', label: '日本語' },
  { lang: 'de', label: 'DE' },
  { lang: 'fr', label: 'FR' },
  { lang: 'ar', label: 'AR' },
];

const SAFE_AREA_RECTS: Record<
  SafeAreaSide,
  { x: number; y: number; width: number; height: number }
> = {
  left: { x: 32, y: 48, width: 250, height: 540 },
  right: { x: 358, y: 48, width: 250, height: 540 },
  top: { x: 48, y: 32, width: 544, height: 160 },
  bottom: { x: 48, y: 448, width: 544, height: 160 },
  none: { x: 48, y: 48, width: 280, height: 160 },
};

const DEFAULT_IMAGE_TRANSFORM: ImageTransform = {
  offset_x: 0,
  offset_y: 0,
  zoom: 1,
  rotation: 0,
  flip_x: false,
  flip_y: false,
  brightness: 0,
  contrast: 0,
  saturation: 0,
};

const MAX_HISTORY = 40;

export function maskDataUrlFromStrokes(
  strokes: BrushStroke[],
  width: number,
  height: number
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of strokes) {
    if (stroke.points.length < 4) continue;
    ctx.beginPath();
    ctx.lineWidth = stroke.strokeWidth;
    ctx.moveTo(stroke.points[0], stroke.points[1]);
    for (let index = 2; index < stroke.points.length; index += 2) {
      ctx.lineTo(stroke.points[index], stroke.points[index + 1]);
    }
    ctx.stroke();
  }
  return canvas.toDataURL('image/png');
}

function buildRectMaskDataUrl(
  width: number,
  height: number,
  rect: { x: number; y: number; w: number; h: number }
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  const pad = 8;
  ctx.fillRect(
    Math.max(0, rect.x - pad),
    Math.max(0, rect.y - pad),
    Math.min(width, rect.w + pad * 2),
    Math.min(height, rect.h + pad * 2)
  );
  return canvas.toDataURL('image/png');
}

function sampleEdgeColor(
  imageElement: HTMLImageElement,
  artboardWidth: number,
  artboardHeight: number,
  imageWidth: number,
  imageHeight: number,
  rect: { x: number; y: number; w: number; h: number }
): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = artboardWidth;
    canvas.height = artboardHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '#111827';
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, artboardWidth, artboardHeight);
    ctx.drawImage(
      imageElement,
      (artboardWidth - imageWidth) / 2,
      (artboardHeight - imageHeight) / 2,
      imageWidth,
      imageHeight
    );
    const samplePoints: Array<[number, number]> = [
      [rect.x - 4, rect.y - 4],
      [rect.x + rect.w / 2, rect.y - 4],
      [rect.x + rect.w + 4, rect.y - 4],
      [rect.x - 4, rect.y + rect.h + 4],
      [rect.x + rect.w / 2, rect.y + rect.h + 4],
      [rect.x + rect.w + 4, rect.y + rect.h + 4],
    ];
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (const [px, py] of samplePoints) {
      const cx = Math.max(0, Math.min(artboardWidth - 1, Math.round(px)));
      const cy = Math.max(0, Math.min(artboardHeight - 1, Math.round(py)));
      const data = ctx.getImageData(cx, cy, 1, 1).data;
      if (data[3] > 20) {
        r += data[0];
        g += data[1];
        b += data[2];
        count += 1;
      }
    }
    if (count === 0) return '#111827';
    const toHex = (v: number) =>
      Math.round(v / count)
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  } catch {
    return '#111827';
  }
}

function defaultLayers(
  title: string,
  sub: string,
  box: { x: number; y: number; width: number; height: number },
  titleSize: number,
  subSize: number
): EditableTextLayer[] {
  return [
    {
      id: 'title',
      role: 'title',
      text: title,
      x: box.x,
      y: box.y + 20,
      width: box.width,
      font_size: titleSize,
      font_weight: 700,
      fill: '#F8FAFC',
      align: 'left',
      rotation: 0,
      locked: false,
      font_family: STUDIO_FONT_FAMILIES[0].value,
      shadow_color: 'rgba(0,0,0,0.55)',
      shadow_blur: 8,
      opacity: 1,
      visible: true,
    },
    {
      id: 'subtitle',
      role: 'subtitle',
      text: sub,
      x: box.x,
      y: box.y + Math.max(70, titleSize + 30),
      width: box.width,
      font_size: subSize,
      font_weight: 500,
      fill: '#E5E7EB',
      align: 'left',
      rotation: 0,
      locked: false,
      font_family: STUDIO_FONT_FAMILIES[0].value,
      shadow_color: 'rgba(0,0,0,0.45)',
      shadow_blur: 6,
      opacity: 1,
      visible: true,
    },
  ];
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

export function KonvaTextWorkbench({
  imageElement,
  originalImageElement,
  initialPolishVerification,
  imageUrl,
  aspectRatio,
  safeArea,
  initialTitle,
  initialSub,
  initialTextLayers,
  initialDesignElements,
  initialImageTransform,
  primaryColor,
  accentColor,
  brandLogoUrl,
  brandName,
  productName,
  layoutSchema,
  compareOriginal: compareOriginalProp,
  onToggleCompareOriginal,
  exportTriggerRef,
  canvasViewportBg = '#F5F5F5',
  onChangeCanvasViewportBg,
  onApplySplitBackground,
  onDraftChange,
  onNotify,
  exportBlocked,
  onSubmitInpaintMask,
  onTranslate,
  onTranslateLayers,
  onCopyCommit,
  onTextLayersCommit,
  onDesignElementsCommit,
  onImageTransformCommit,
  onUploadSticker,
  onOutpaint,
  onSliceGrid,
  onDirectPolish,
  onDetectText,
  onExportZip,
  onPersistPng,
  onAskCopilot,
  externalAction,
  onExternalActionHandled,
}: Props) {
  const stageRef = useRef<Konva.Stage>(null);
  const maskLayerRef = useRef<Konva.Layer>(null);
  const overlayLayerRef = useRef<Konva.Layer>(null);
  const safeAreaGuideRef = useRef<Konva.Rect>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const imageRef = useRef<Konva.Image>(null);
  const nodeRefs = useRef<Record<string, Konva.Node>>({});
  const stageWellRef = useRef<HTMLDivElement | null>(null);
  const stickerInputRef = useRef<HTMLInputElement | null>(null);
  const textInputChanged = useRef(false);
  const elementInputChanged = useRef(false);
  const imageInputChanged = useRef(false);
  const lastHandledExternalId = useRef<string | null>(null);

  const [leftTab, setLeftTab] = useState<LeftPanelTab>('elements');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(true);
  const [rightDrawerTab, setRightDrawerTab] = useState<'layers' | 'history'>('layers');
  const [brushMode, setBrushMode] = useState<'inpaint' | 'replace-text'>('replace-text');
  const [inpaintInstruction, setInpaintInstruction] = useState(
    '擦除文字并补全背景'
  );
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [brushSize, setBrushSize] = useState(26);

  const [layers, setLayers] = useState<EditableTextLayer[]>([]);
  const [elements, setElements] = useState<DesignElement[]>([]);
  const elementsRef = useRef<DesignElement[]>([]);
  elementsRef.current = elements;
  const [selection, setSelection] = useState<{
    kind: SelectedKind;
    id: string;
  } | null>({ kind: 'text', id: 'title' });
  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null);

  const [historyPast, setHistoryPast] = useState<HistoryEntry[]>([]);
  const [historyFuture, setHistoryFuture] = useState<HistoryEntry[]>([]);
  const [polishHistory, setPolishHistory] = useState<PolishHistoryItem[]>([]);
  const [fitZoom, setFitZoom] = useState(1);
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const stageZoom = manualZoom ?? fitZoom;
  const [localCompareOriginal, setLocalCompareOriginal] = useState(false);
  const compareOriginal = compareOriginalProp ?? localCompareOriginal;
  const toggleCompareOriginal =
    onToggleCompareOriginal ?? (() => setLocalCompareOriginal((v) => !v));
  const [showSafeGuide, setShowSafeGuide] = useState(false);
  const [platformSafeGuide, setPlatformSafeGuide] =
    useState<PlatformSafeGuide>('off');
  const [floatingMoreOpen, setFloatingMoreOpen] = useState(false);
  const [touchEditOpen, setTouchEditOpen] = useState(false);
  const [touchEditPrompt, setTouchEditPrompt] = useState('');
  const [mockupModalOpen, setMockupModalOpen] = useState(false);
  const [gifExporting, setGifExporting] = useState(false);

  const [quickCommand, setQuickCommand] = useState('');
  const [translating, setTranslating] = useState(false);
  const [translateScope, setTranslateScope] = useState<'all' | 'selected'>('all');
  const [translateFeedback, setTranslateFeedback] = useState<{
    type: 'info' | 'warning' | 'error';
    text: string;
  } | null>(null);
  const [solidCanvasBg, setSolidCanvasBg] = useState(false);
  const [canvasBgColor, setCanvasBgColor] = useState('#FFFFFF');
  const [exporting, setExporting] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrWarning, setOcrWarning] = useState('');
  const [uploadingSticker, setUploadingSticker] = useState(false);
  const [slicingGrid, setSlicingGrid] = useState<'2x2' | '3x3' | '4x4' | null>(null);
  const [gridSliceModalOpen, setGridSliceModalOpen] = useState(false);
  const [polishingOp, setPolishingOp] = useState<DirectPolishExtendedOperation | null>(null);
  const [polishVerification, setPolishVerification] =
    useState<PolishVerificationBadge | null>(initialPolishVerification ?? null);
  const [copyCheckLocale, setCopyCheckLocale] =
    useState<CopyExpansionLocale>('de');

  useEffect(() => {
    if (!initialPolishVerification) return;
    setPolishVerification((current) => {
      if (current && current.sha256 && current.sha256 === initialPolishVerification.sha256) {
        return current;
      }
      return current ?? initialPolishVerification;
    });
  }, [initialPolishVerification]);

  const measuredAlphaRatio = useMemo(() => {
    if (!polishVerification?.has_alpha) return null;
    if (typeof polishVerification.transparent_ratio === 'number') {
      return polishVerification.transparent_ratio;
    }
    return measureImageTransparency(imageElement);
  }, [
    imageElement,
    polishVerification?.has_alpha,
    polishVerification?.transparent_ratio,
  ]);

  const resolvedSliceImageUrl =
    imageUrl || imageElement.currentSrc || imageElement.src || '';

  const [imageTransform, setImageTransform] = useState<ImageTransform>({
    ...DEFAULT_IMAGE_TRANSFORM,
    ...(initialImageTransform || {}),
  });

  const fittedArtboard = fitArtboardSize(
    imageElement.naturalWidth,
    imageElement.naturalHeight
  );
  const maxEdge = Math.max(fittedArtboard.width, fittedArtboard.height);
  const artboardSize =
    requestedArtboardSize(aspectRatio, maxEdge) ?? fittedArtboard;
  const artboardWidth = artboardSize.width;
  const artboardHeight = artboardSize.height;
  const imageScale = Math.min(
    artboardWidth / Math.max(1, imageElement.naturalWidth),
    artboardHeight / Math.max(1, imageElement.naturalHeight)
  );
  const imageWidth = imageElement.naturalWidth * imageScale;
  const imageHeight = imageElement.naturalHeight * imageScale;
  const displayImage =
    compareOriginal && originalImageElement ? originalImageElement : imageElement;
  const displayImageScale = Math.min(
    artboardWidth / Math.max(1, displayImage.naturalWidth),
    artboardHeight / Math.max(1, displayImage.naturalHeight)
  );
  const displayImageWidth = displayImage.naturalWidth * displayImageScale;
  const displayImageHeight = displayImage.naturalHeight * displayImageScale;
  const scaleX = artboardWidth / 640;
  const scaleY = artboardHeight / 640;

  const handleSliceGrid = async (
    rows: 2 | 3 | 4 | 5,
    cols: 2 | 3 | 4 | 5,
    options?: SliceGridCustomOptions
  ) => {
    if (!onSliceGrid || slicingGrid) return;
    const key: '2x2' | '3x3' | '4x4' =
      rows === 2 && cols === 2 ? '2x2' : rows === 4 && cols === 4 ? '4x4' : '3x3';
    setSlicingGrid(key);
    try {
      await onSliceGrid(rows, cols, options);
    } finally {
      setSlicingGrid(null);
      setFloatingMoreOpen(false);
    }
  };

  const insertSplitForegroundLayer = useCallback(
    (fgUrl: string) => {
      const id = `split_fg_${Date.now().toString(36)}`;
      const w = Math.max(64, Math.round(imageWidth));
      const h = Math.max(64, Math.round(imageHeight));
      const nextSticker: DesignElement = {
        id,
        kind: 'sticker',
        name: '前景产品 RGBA',
        x: Math.round((artboardWidth - w) / 2),
        y: Math.round((artboardHeight - h) / 2),
        width: w,
        height: h,
        rotation: 0,
        opacity: 1,
        locked: false,
        visible: true,
        image_url: fgUrl,
      };
      const nextList = [
        ...elementsRef.current.filter((el) => !el.id.startsWith('split_fg_')),
        nextSticker,
      ];
      elementsRef.current = nextList;
      setElements(nextList);
      onDesignElementsCommit?.(nextList);
      setSelection({ kind: 'element', id });
    },
    [artboardHeight, artboardWidth, imageHeight, imageWidth, onDesignElementsCommit]
  );

  const handleDirectPolish = async (op: DirectPolishExtendedOperation) => {
    if (!onDirectPolish || polishingOp) return;
    setPolishingOp(op);
    setFloatingMoreOpen(false);
    try {
      const result = await onDirectPolish(op);
      if (result) {
        const badge: PolishVerificationBadge = {
          operation: op,
          changed: result.changed,
          has_alpha: result.has_alpha,
          sha256: result.sha256,
          engine_used: result.engine_used,
          transparent_ratio:
            typeof result.transparent_ratio === 'number'
              ? result.transparent_ratio
              : undefined,
        };
        setPolishVerification(badge);
        const labelMap: Record<DirectPolishExtendedOperation, string> = {
          remove_bg: '去背景 RGBA',
          clean_texture: '质感清洗',
          upscale_4k: '4K 变清晰',
          split_layers: '拆分图层 (前景 + 底板)',
        };
        setPolishHistory((prev) => [
          {
            ...badge,
            id: `pol_${Date.now().toString(36)}`,
            timestamp: new Date().toLocaleTimeString(),
            label: labelMap[op],
          },
          ...prev.slice(0, 19),
        ]);
        if (op === 'split_layers' && result.foreground_url) {
          insertSplitForegroundLayer(result.foreground_url);
        }
      }
    } finally {
      setPolishingOp(null);
    }
  };

  const handleVectorExport = () => {
    try {
      const { byteLength } = downloadVectorSvg(
        {
          width: artboardWidth,
          height: artboardHeight,
          layers,
          elements,
          backgroundColor: solidCanvasBg ? canvasBgColor : null,
          brandName,
          productName,
          includeContourFrame: true,
        },
        `${(productName || 'ecom_studio').replace(/\s+/g, '_')}_vector.svg`
      );
      setFloatingMoreOpen(false);
      onNotify?.({
        type: 'info',
        text: `已导出安全转义矢量 SVG（${Math.max(1, Math.round(byteLength / 1024))} KB）`,
      });
    } catch (error) {
      onNotify?.({
        type: 'error',
        text: error instanceof Error ? error.message : 'SVG 矢量化导出失败',
      });
    }
  };

  const handleGifExport = async () => {
    if (gifExporting) return;
    setGifExporting(true);
    setFloatingMoreOpen(false);
    try {
      const result = exportStudioShowcaseGif({
        imageElement,
        artboardWidth,
        artboardHeight,
        layers,
        elements,
        config: {
          frameCount: 12,
          delayMs: 140,
          maxDim: 480,
          motion: 'zoom_pulse',
          backgroundColor: canvasViewportBg || '#F5F5F5',
        },
      });
      if (typeof document !== 'undefined') {
        const link = document.createElement('a');
        link.download = `${(productName || 'ecom_studio').replace(/\s+/g, '_')}_showcase.gif`;
        link.href = result.dataUrl;
        link.click();
      }
      onNotify?.({
        type: 'info',
        text: `已导出 GIF 动图（${result.frameCount} 帧 · ${result.width}×${result.height} · ${Math.max(1, Math.round(result.byteLength / 1024))} KB）`,
      });
    } catch (error) {
      onNotify?.({
        type: 'error',
        text: error instanceof Error ? error.message : 'GIF 动图导出失败',
      });
    } finally {
      setGifExporting(false);
    }
  };

  const handleTouchEditSubmit = (customPrompt?: string) => {
    const prompt = (customPrompt ?? touchEditPrompt).trim();
    if (!prompt) return;
    if (/白底|去背|透明|抠图/.test(prompt)) {
      void handleDirectPolish('remove_bg');
      setTouchEditPrompt('');
      return;
    }
    if (/清晰|超分|4k|高清/i.test(prompt)) {
      void handleDirectPolish('upscale_4k');
      setTouchEditPrompt('');
      return;
    }
    if (/拆分|分层|前景/.test(prompt)) {
      void handleDirectPolish('split_layers');
      setTouchEditPrompt('');
      return;
    }
    if (/2x2|3x3|细节图|九宫格|切分/i.test(prompt) && onSliceGrid) {
      setGridSliceModalOpen(true);
      return;
    }
    if (/质感|去噪|塑料/.test(prompt)) {
      void handleDirectPolish('clean_texture');
      setTouchEditPrompt('');
      return;
    }
    if (strokes.length > 0) {
      onSubmitInpaintMask(
        maskDataUrlFromStrokes(strokes, artboardWidth, artboardHeight),
        prompt
      );
      setTouchEditPrompt('');
      return;
    }
    if (selectedText) {
      const quickPatch = applyQuickTextCommand(selectedText, prompt);
      if (quickPatch) {
        patchLayer(selectedText.id, quickPatch, true);
        setTouchEditPrompt('');
        return;
      }
    }
    if (onAskCopilot) {
      onAskCopilot(prompt);
      setTouchEditPrompt('');
    } else {
      setLeftTab('inpaint');
      setInpaintInstruction(prompt);
      setLibraryOpen(true);
    }
  };

  useEffect(() => {
    const well = stageWellRef.current;
    if (!well || artboardWidth <= 0 || artboardHeight <= 0) return;
    const recompute = () => {
      const horizontalMargin = well.clientWidth >= 760 ? 136 : 40;
      const availW = Math.max(200, well.clientWidth - horizontalMargin);
      const availH = Math.max(200, well.clientHeight - 32);
      const nextFit = Math.min(1, availW / artboardWidth, availH / artboardHeight);
      setFitZoom(Math.max(0.45, Number(nextFit.toFixed(3))));
    };
    recompute();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(recompute);
    observer.observe(well);
    return () => observer.disconnect();
  }, [artboardWidth, artboardHeight]);

  const box = useMemo(() => {
    const side = safeArea === 'none' ? 'none' : safeArea;
    const source =
      layoutSchema?.safe_area && layoutSchema.safe_area.side === safeArea
        ? layoutSchema.safe_area
        : SAFE_AREA_RECTS[side];
    return {
      x: Math.round(source.x * scaleX),
      y: Math.round(source.y * scaleY),
      width: Math.round(source.width * scaleX),
      height: Math.round(source.height * scaleY),
    };
  }, [layoutSchema, safeArea, scaleX, scaleY]);

  const titleSize = layoutSchema?.title.fontSize ?? 30;
  const subSize = layoutSchema?.subtitle.fontSize ?? 16;

  const isBrushActive = leftTab === 'inpaint';
  const isImageMoveActive = leftTab === 'image';

  // Initialize text layers
  useEffect(() => {
    const next =
      initialTextLayers?.map((layer) => ({
        visible: true,
        opacity: 1,
        ...layer,
      })) ?? defaultLayers(initialTitle, initialSub, box, titleSize, subSize);
    setLayers(next);
    setSelection((current) => {
      if (!current) return next[0] ? { kind: 'text', id: next[0].id } : null;
      if (current.kind === 'text' && next.some((l) => l.id === current.id)) {
        return current;
      }
      if (current.kind === 'element') return current;
      return next[0] ? { kind: 'text', id: next[0].id } : null;
    });
  }, [
    initialTitle,
    initialSub,
    initialTextLayers,
    box.x,
    box.y,
    box.width,
    box.height,
    titleSize,
    subSize,
  ]);

  // Initialize design elements
  useEffect(() => {
    setElements(
      (initialDesignElements || []).map((el) => ({
        ...el,
        visible: el.visible ?? true,
        opacity: el.opacity ?? 1,
        locked: el.locked ?? false,
        rotation: el.rotation ?? 0,
      }))
    );
  }, [initialDesignElements]);

  useEffect(() => {
    setImageTransform({
      ...DEFAULT_IMAGE_TRANSFORM,
      ...(initialImageTransform || {}),
    });
  }, [initialImageTransform]);

  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    image.clearCache();
    if (
      displayImageWidth > 0 &&
      displayImageHeight > 0 &&
      displayImage.naturalWidth > 0 &&
      displayImage.naturalHeight > 0
    ) {
      try {
        image.cache();
      } catch {
        // Ignore cache failures in non-browser or tainted contexts
      }
    }
    image.getLayer()?.batchDraw();
  }, [
    displayImage,
    imageTransform,
    displayImageWidth,
    displayImageHeight,
    compareOriginal,
  ]);

  const selectedText =
    selection?.kind === 'text'
      ? layers.find((layer) => layer.id === selection.id) || null
      : null;
  const selectedElement =
    selection?.kind === 'element'
      ? elements.find((el) => el.id === selection.id) || null
      : null;

  // Bind Transformer to currently selected text or element
  useEffect(() => {
    const transformer = transformerRef.current;
    if (!transformer) return;
    if (
      !selection ||
      isBrushActive ||
      isImageMoveActive ||
      compareOriginal ||
      inlineEdit
    ) {
      transformer.nodes([]);
      transformer.getLayer()?.batchDraw();
      return;
    }
    const locked =
      selection.kind === 'text'
        ? selectedText?.locked || selectedText?.visible === false
        : selectedElement?.locked || selectedElement?.visible === false;
    const node = nodeRefs.current[selection.id];
    if (!node || locked) {
      transformer.nodes([]);
      transformer.getLayer()?.batchDraw();
      return;
    }
    transformer.nodes([node]);
    transformer.getLayer()?.batchDraw();
  }, [
    selection,
    layers,
    elements,
    isBrushActive,
    isImageMoveActive,
    compareOriginal,
    inlineEdit,
    selectedText,
    selectedElement,
  ]);

  const pushHistory = useCallback(
    (prevLayers: EditableTextLayer[], prevElements: DesignElement[]) => {
      setHistoryPast((past) => [
        ...past.slice(-(MAX_HISTORY - 1)),
        {
          layers: prevLayers.map((l) => ({ ...l })),
          elements: prevElements.map((e) => ({ ...e })),
        },
      ]);
      setHistoryFuture([]);
    },
    []
  );

  const commitLayers = useCallback(
    (next: EditableTextLayer[], recordHistory = true) => {
      if (recordHistory) pushHistory(layers, elements);
      textInputChanged.current = false;
      setLayers(next);
      const title = next.find((layer) => layer.role === 'title')?.text || '';
      const sub = next.find((layer) => layer.role === 'subtitle')?.text || '';
      if (onTextLayersCommit) {
        onTextLayersCommit(next);
      } else {
        onCopyCommit(title, sub);
      }
    },
    [elements, layers, onCopyCommit, onTextLayersCommit, pushHistory]
  );

  const commitElements = useCallback(
    (next: DesignElement[], recordHistory = true) => {
      if (recordHistory) pushHistory(layers, elements);
      elementInputChanged.current = false;
      setElements(next);
      onDesignElementsCommit?.(next);
    },
    [elements, layers, onDesignElementsCommit, pushHistory]
  );

  const handleUndo = useCallback(() => {
    setHistoryPast((past) => {
      if (past.length === 0) return past;
      const previous = past[past.length - 1];
      setHistoryFuture((future) => [
        ...future,
        {
          layers: layers.map((l) => ({ ...l })),
          elements: elements.map((e) => ({ ...e })),
        },
      ]);
      setLayers(previous.layers);
      setElements(previous.elements);
      onTextLayersCommit?.(previous.layers);
      onDesignElementsCommit?.(previous.elements);
      return past.slice(0, -1);
    });
  }, [elements, layers, onDesignElementsCommit, onTextLayersCommit]);

  const handleRedo = useCallback(() => {
    setHistoryFuture((future) => {
      if (future.length === 0) return future;
      const next = future[future.length - 1];
      setHistoryPast((past) => [
        ...past,
        {
          layers: layers.map((l) => ({ ...l })),
          elements: elements.map((e) => ({ ...e })),
        },
      ]);
      setLayers(next.layers);
      setElements(next.elements);
      onTextLayersCommit?.(next.layers);
      onDesignElementsCommit?.(next.elements);
      return future.slice(0, -1);
    });
  }, [elements, layers, onDesignElementsCommit, onTextLayersCommit]);

  const commitTextInput = () => {
    if (textInputChanged.current) commitLayers(layers);
  };

  const commitElementInput = () => {
    if (elementInputChanged.current) commitElements(elements);
  };

  const patchLayer = (
    id: string,
    patch: Partial<EditableTextLayer>,
    commit = false
  ) => {
    const next = layers.map((layer) =>
      layer.id === id ? { ...layer, ...patch } : layer
    );
    setLayers(next);
    if (commit) {
      commitLayers(next);
    } else {
      textInputChanged.current = true;
      onDraftChange?.();
    }
  };

  const patchElement = (
    id: string,
    patch: Partial<DesignElement>,
    commit = false
  ) => {
    const next = elements.map((el) =>
      el.id === id ? { ...el, ...patch } : el
    );
    setElements(next);
    if (commit) {
      commitElements(next);
    } else {
      elementInputChanged.current = true;
      onDraftChange?.();
    }
  };

  const addTextLayer = useCallback(
    (preset?: EditableTextLayer) => {
      const id = preset?.id || `text_${Date.now().toString(36)}`;
      const nextLayer: EditableTextLayer = preset || {
        id,
        role: 'custom',
        text: '双击编辑',
        x: Math.max(24, Math.min(artboardWidth - 220, box.x)),
        y: Math.max(36, Math.min(artboardHeight - 80, box.y + 84)),
        width: Math.max(180, Math.min(artboardWidth - 48, box.width)),
        font_size: 24,
        font_weight: 700,
        fill: primaryColor || '#FFFFFF',
        align: 'left',
        rotation: 0,
        locked: false,
        font_family: STUDIO_FONT_FAMILIES[0].value,
        shadow_color: 'rgba(0,0,0,0.55)',
        shadow_blur: 6,
        opacity: 1,
        visible: true,
      };
      const nextList = [...layers, nextLayer];
      commitLayers(nextList);
      setSelection({ kind: 'text', id: nextLayer.id });
      if (isBrushActive || isImageMoveActive) setLeftTab('text');
    },
    [
      artboardHeight,
      artboardWidth,
      box.width,
      box.x,
      box.y,
      commitLayers,
      isBrushActive,
      isImageMoveActive,
      layers,
      primaryColor,
    ]
  );

  const addElement = useCallback(
    (element: DesignElement) => {
      const isBackdrop =
        element.kind === 'shape' &&
        (element.shape_variant === 'gradient_bar' ||
          element.shape_variant === 'rect');
      const nextList = isBackdrop
        ? [element, ...elements]
        : [...elements, element];
      commitElements(nextList);
      setSelection({ kind: 'element', id: element.id });
      if (isBrushActive || isImageMoveActive) setLeftTab('elements');
    },
    [commitElements, elements, isBrushActive, isImageMoveActive]
  );

  const duplicateSelected = useCallback(() => {
    if (selectedText) {
      const copy: EditableTextLayer = {
        ...selectedText,
        id: `text_${Date.now().toString(36)}`,
        x: Math.min(artboardWidth - 60, selectedText.x + 18),
        y: Math.min(artboardHeight - 40, selectedText.y + 18),
        locked: false,
      };
      commitLayers([...layers, copy]);
      setSelection({ kind: 'text', id: copy.id });
      return;
    }
    if (selectedElement) {
      const copy: DesignElement = {
        ...selectedElement,
        id: `el_${Date.now().toString(36)}`,
        name: `${selectedElement.name} 副本`,
        x: Math.min(artboardWidth - 40, selectedElement.x + 18),
        y: Math.min(artboardHeight - 40, selectedElement.y + 18),
        locked: false,
      };
      commitElements([...elements, copy]);
      setSelection({ kind: 'element', id: copy.id });
    }
  }, [
    artboardHeight,
    artboardWidth,
    commitElements,
    commitLayers,
    elements,
    layers,
    selectedElement,
    selectedText,
  ]);

  const deleteSelected = useCallback(() => {
    if (selectedText && !selectedText.locked) {
      const next = layers.filter((layer) => layer.id !== selectedText.id);
      commitLayers(next);
      setSelection(next[0] ? { kind: 'text', id: next[0].id } : null);
      return;
    }
    if (selectedElement && !selectedElement.locked) {
      const next = elements.filter((el) => el.id !== selectedElement.id);
      commitElements(next);
      setSelection(
        next[0]
          ? { kind: 'element', id: next[0].id }
          : layers[0]
          ? { kind: 'text', id: layers[0].id }
          : null
      );
    }
  }, [commitElements, commitLayers, elements, layers, selectedElement, selectedText]);

  const reorderElement = (id: string, delta: -1 | 1) => {
    const idx = elements.findIndex((item) => item.id === id);
    if (idx < 0) return;
    const target = idx + delta;
    if (target < 0 || target >= elements.length) return;
    const next = [...elements];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    commitElements(next);
  };

  const reorderText = (id: string, delta: -1 | 1) => {
    const idx = layers.findIndex((item) => item.id === id);
    if (idx < 0) return;
    const target = idx + delta;
    if (target < 0 || target >= layers.length) return;
    const next = [...layers];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    commitLayers(next);
  };

  const bringSelectedToFront = () => {
    if (selectedText) {
      const idx = layers.findIndex((item) => item.id === selectedText.id);
      if (idx < 0 || idx === layers.length - 1) return;
      const next = [...layers];
      const [moved] = next.splice(idx, 1);
      next.push(moved);
      commitLayers(next);
      return;
    }
    if (selectedElement) {
      const idx = elements.findIndex((item) => item.id === selectedElement.id);
      if (idx < 0 || idx === elements.length - 1) return;
      const next = [...elements];
      const [moved] = next.splice(idx, 1);
      next.push(moved);
      commitElements(next);
    }
  };

  const sampleCoverForSelectedText = () => {
    if (!selectedText) return;
    const sampled = sampleEdgeColor(
      imageElement,
      artboardWidth,
      artboardHeight,
      imageWidth,
      imageHeight,
      {
        x: selectedText.x,
        y: selectedText.y,
        w: selectedText.width,
        h: Math.max(24, selectedText.font_size * 1.4),
      }
    );
    patchLayer(
      selectedText.id,
      {
        background_fill: sampled,
        background_radius: 6,
        background_padding: 6,
      },
      true
    );
  };

  const eraseSelectedTextWithAi = () => {
    if (!selectedText) return;
    onSubmitInpaintMask(
      buildRectMaskDataUrl(artboardWidth, artboardHeight, {
        x: selectedText.x,
        y: selectedText.y,
        w: selectedText.width,
        h: Math.max(28, selectedText.font_size * 1.5),
      }),
      '抹除选中区域的底图原文字，无缝修复背景'
    );
  };

  // Handle Copilot & HomeView-dispatched live studio actions
  useEffect(() => {
    if (!externalAction) return;
    if (lastHandledExternalId.current === externalAction.id) return;
    lastHandledExternalId.current = externalAction.id;

    if (externalAction.type === 'add_element') {
      const presetId = String(externalAction.payload.preset_id || 'badge_hot');
      const preset =
        DESIGN_ELEMENT_PRESETS.find((item) => item.id === presetId) ||
        DESIGN_ELEMENT_PRESETS[0];
      const built = preset.build(artboardWidth, artboardHeight, accentColor);
      if (typeof externalAction.payload.text === 'string' && externalAction.payload.text.trim()) {
        built.text = externalAction.payload.text.trim();
      }
      if (typeof externalAction.payload.sub_text === 'string') {
        built.sub_text = externalAction.payload.sub_text;
      }
      addElement(built);
    } else if (externalAction.type === 'add_text') {
      const textValue =
        typeof externalAction.payload.text === 'string' && externalAction.payload.text.trim()
          ? externalAction.payload.text.trim()
          : '热卖爆款 · 旗舰升级';
      const preset = TEXT_STYLE_PRESETS[0].build(
        box,
        artboardHeight,
        primaryColor,
        accentColor
      );
      preset.text = textValue;
      addTextLayer(preset);
    } else if (externalAction.type === 'update_title') {
      const titleText = String(externalAction.payload.text || '').trim();
      if (titleText) {
        const hasTitle = layers.some((l) => l.role === 'title');
        if (hasTitle) {
          const next = layers.map((l) =>
            l.role === 'title' ? { ...l, text: titleText } : l
          );
          commitLayers(next);
        } else {
          const preset = TEXT_STYLE_PRESETS[0].build(
            box,
            artboardHeight,
            primaryColor,
            accentColor
          );
          preset.role = 'title';
          preset.text = titleText;
          addTextLayer(preset);
        }
      }
    } else if (externalAction.type === 'apply_preset') {
      if (
        externalAction.operation === 'grid_slice' ||
        Boolean(externalAction.payload?.openGridSlice)
      ) {
        setGridSliceModalOpen(true);
      } else {
        // One-click high-converting e-commerce hero kit: bottom gradient bar + promo badge + callout
        const bar = DESIGN_ELEMENT_PRESETS.find((p) => p.id === 'shape_gradient_bar')?.build(
          artboardWidth,
          artboardHeight,
          accentColor
        );
        const badge = DESIGN_ELEMENT_PRESETS.find((p) => p.id === 'badge_hot')?.build(
          artboardWidth,
          artboardHeight,
          accentColor
        );
        const callout = DESIGN_ELEMENT_PRESETS.find((p) => p.id === 'callout_right')?.build(
          artboardWidth,
          artboardHeight,
          accentColor
        );
        const additions = [bar, badge, callout].filter(Boolean) as DesignElement[];
        if (additions.length > 0) {
          commitElements([...elements, ...additions]);
          setSelection({ kind: 'element', id: additions[additions.length - 1].id });
        }
      }
    } else if (
      externalAction.type === 'direct_polish' ||
      externalAction.type === 'split_layers'
    ) {
      const rawOp = String(
        externalAction.operation ||
          externalAction.payload?.operation ||
          (externalAction.type === 'split_layers' ? 'split_layers' : 'clean_texture')
      );
      const op: DirectPolishExtendedOperation =
        rawOp === 'remove_bg' ||
        rawOp === 'upscale_4k' ||
        rawOp === 'split_layers'
          ? rawOp
          : 'clean_texture';
      const preFgUrl =
        typeof externalAction.payload?.foreground_url === 'string'
          ? externalAction.payload.foreground_url
          : '';
      const preBgUrl =
        typeof externalAction.payload?.background_url === 'string'
          ? externalAction.payload.background_url
          : '';
      const preResult =
        externalAction.payload?.result &&
        typeof externalAction.payload.result === 'object'
          ? (externalAction.payload.result as Record<string, unknown>)
          : null;
      const alreadyExecuted = Boolean(
        externalAction.payload?.alreadyExecuted || preResult
      );
      if (op === 'split_layers' && preFgUrl && preBgUrl) {
        onApplySplitBackground?.(preBgUrl);
        insertSplitForegroundLayer(preFgUrl);
      } else if (alreadyExecuted) {
        if (
          op === 'split_layers' &&
          preResult &&
          typeof preResult.foreground_url === 'string' &&
          typeof preResult.background_url === 'string'
        ) {
          onApplySplitBackground?.(preResult.background_url);
          insertSplitForegroundLayer(preResult.foreground_url);
        } else if (preResult && typeof preResult.sha256 === 'string') {
          setPolishVerification({
            operation: op,
            changed: Boolean(preResult.changed ?? true),
            has_alpha: Boolean(preResult.has_alpha),
            sha256: preResult.sha256,
            engine_used:
              typeof preResult.engine_used === 'string'
                ? preResult.engine_used
                : 'local_pillow',
            transparent_ratio:
              typeof preResult.transparent_ratio === 'number'
                ? preResult.transparent_ratio
                : undefined,
          });
        }
      } else if (
        externalAction.prompt &&
        !externalAction.operation &&
        !externalAction.payload?.operation
      ) {
        setTouchEditOpen(true);
        setTouchEditPrompt(externalAction.prompt);
      } else {
        void handleDirectPolish(op);
      }
    }
    onExternalActionHandled?.();
  });

  // Keyboard shortcuts: Undo/Redo, Delete, Duplicate, Arrow Nudge
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        const dockShortcuts: Record<string, LeftPanelTab> = {
          '1': 'elements',
          '2': 'text',
          '3': 'layers',
          '4': 'image',
          '5': 'inpaint',
        };
        const targetTab = dockShortcuts[event.key];
        if (targetTab) {
          event.preventDefault();
          if (leftTab === targetTab) {
            setLibraryOpen((open) => !open);
          } else {
            setLeftTab(targetTab);
            setLibraryOpen(true);
          }
          return;
        }
        if (event.key === 'Escape') {
          setLibraryOpen(false);
          setSelection(null);
          return;
        }
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        duplicateSelected();
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selection) {
          event.preventDefault();
          deleteSelected();
        }
        return;
      }
      if (
        selection &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
      ) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 2;
        const dx =
          event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy =
          event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        if (selectedText && !selectedText.locked) {
          commitLayers(
            layers.map((l) =>
              l.id === selectedText.id ? { ...l, x: l.x + dx, y: l.y + dy } : l
            ),
            false
          );
        } else if (selectedElement && !selectedElement.locked) {
          commitElements(
            elements.map((el) =>
              el.id === selectedElement.id
                ? { ...el, x: el.x + dx, y: el.y + dy }
                : el
            ),
            false
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    commitElements,
    commitLayers,
    deleteSelected,
    duplicateSelected,
    elements,
    handleRedo,
    handleUndo,
    layers,
    leftTab,
    selectedElement,
    selectedText,
    selection,
  ]);

  const startInlineTextEdit = (layer: EditableTextLayer) => {
    if (layer.locked) return;
    setSelection({ kind: 'text', id: layer.id });
    setInlineEdit({
      kind: 'text',
      id: layer.id,
      value: layer.text,
      x: layer.x,
      y: layer.y,
      width: Math.max(120, layer.width),
      height: Math.max(44, layer.font_size * 2.2),
      fontSize: layer.font_size,
      color: layer.fill || '#FFFFFF',
      align: layer.align,
      fontFamily: layer.font_family || STUDIO_FONT_FAMILIES[0].value,
      fontWeight: layer.font_weight,
    });
  };

  const startInlineElementEdit = (element: DesignElement) => {
    if (element.locked || element.kind === 'sticker') return;
    if (
      element.kind === 'shape' &&
      element.shape_variant !== 'starburst' &&
      element.shape_variant !== 'circle' &&
      element.shape_variant !== 'rect' &&
      element.shape_variant !== 'pill'
    ) {
      return;
    }
    setSelection({ kind: 'element', id: element.id });
    setInlineEdit({
      kind: 'element',
      id: element.id,
      value: element.text || '',
      x: element.x,
      y: element.y,
      width: Math.max(120, element.width),
      height: Math.max(36, element.height),
      fontSize: Math.min(24, element.font_size || 15),
      color: element.text_color || '#FFFFFF',
      align: 'center',
      fontFamily: element.font_family || STUDIO_FONT_FAMILIES[0].value,
      fontWeight: element.font_weight || 700,
    });
  };

  const commitInlineEdit = () => {
    if (!inlineEdit) return;
    if (inlineEdit.kind === 'text') {
      const next = layers.map((l) =>
        l.id === inlineEdit.id ? { ...l, text: inlineEdit.value } : l
      );
      commitLayers(next);
    } else {
      const next = elements.map((el) =>
        el.id === inlineEdit.id ? { ...el, text: inlineEdit.value } : el
      );
      commitElements(next);
    }
    setInlineEdit(null);
  };

  const detectLayers = async () => {
    if (!onDetectText) return;
    setOcrBusy(true);
    setOcrWarning('');
    try {
      const result = await onDetectText();
      if (!result) {
        const msg = '未识别到文字';
        setOcrWarning(msg);
        return;
      }
      const rawLines = Array.isArray(result.lines) ? result.lines : [];
      const existing = new Set(
        layers.map((layer) => layer.text.trim()).filter(Boolean)
      );
      const recognized = rawLines
        .filter(
          (line) =>
            line &&
            typeof line.text === 'string' &&
            line.text.trim() &&
            !existing.has(line.text.trim())
        )
        .map<EditableTextLayer>((line, index) => {
          const lx = Math.max(0, Math.round(line.x * artboardWidth));
          const ly = Math.max(0, Math.round(line.y * artboardHeight));
          const lw = Math.max(
            90,
            Math.min(
              artboardWidth - lx,
              Math.round(line.width * artboardWidth + 24)
            )
          );
          const lh = Math.max(24, Math.round(line.height * artboardHeight));
          const sampledBg = sampleEdgeColor(
            imageElement,
            artboardWidth,
            artboardHeight,
            imageWidth,
            imageHeight,
            { x: lx, y: ly, w: lw, h: lh }
          );
          return {
            id: `ocr_${Date.now().toString(36)}_${index}`,
            role: index === 0 ? 'title' : index === 1 ? 'subtitle' : 'custom',
            text: line.text,
            x: lx,
            y: ly,
            width: lw,
            font_size: Math.max(
              12,
              Math.min(96, Math.round(lh * 0.78))
            ),
            font_weight: index === 0 ? 700 : 500,
            fill: primaryColor || '#FFFFFF',
            align: 'left',
            rotation: 0,
            locked: false,
            font_family: STUDIO_FONT_FAMILIES[0].value,
            background_fill: sampledBg,
            background_radius: 6,
            background_padding: 4,
            opacity: 1,
            visible: true,
          };
        });
      if (recognized.length === 0) {
        const warnMsg = result.warning || '未识别到底图文字';
        setOcrWarning(warnMsg);
        if (result.warning) {
          onNotify?.({ type: 'info', text: result.warning });
        }
        return;
      }
      commitLayers([...layers, ...recognized]);
      setSelection({ kind: 'text', id: recognized[0].id });
      const okMsg = `已识别 ${recognized.length} 行文字${
        result.warning ? ` · ${result.warning}` : ''
      }`;
      setOcrWarning(okMsg);
      onNotify?.({ type: 'info', text: okMsg });
    } catch (error) {
      const errMsg =
        error instanceof Error ? error.message : '文字识别失败';
      setOcrWarning(errMsg);
      onNotify?.({ type: 'error', text: errMsg });
    } finally {
      setOcrBusy(false);
    }
  };

  const handleStickerUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return;
    setUploadingSticker(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const finalUrl = (onUploadSticker && (await onUploadSticker(dataUrl))) || dataUrl;
      addElement({
        id: `sticker_${Date.now().toString(36)}`,
        kind: 'sticker',
        name: file.name.replace(/\.[^.]+$/, '') || '自定义贴纸',
        x: Math.round(artboardWidth / 2 - 64),
        y: Math.round(artboardHeight / 2 - 64),
        width: 128,
        height: 128,
        rotation: 0,
        opacity: 1,
        locked: false,
        visible: true,
        image_url: finalUrl,
      });
    } finally {
      setUploadingSticker(false);
    }
  };

  const handleInsertBrandLogo = () => {
    if (!brandLogoUrl) return;
    addElement({
      id: `logo_${Date.now().toString(36)}`,
      kind: 'sticker',
      name: '品牌 Logo',
      x: 24,
      y: 20,
      width: 96,
      height: 44,
      rotation: 0,
      opacity: 0.95,
      locked: false,
      visible: true,
      image_url: brandLogoUrl,
    });
  };

  const handlePointerDown = (
    event: Konva.KonvaEventObject<MouseEvent | TouchEvent>
  ) => {
    if (isBrushActive) {
      const pos = event.target.getStage()?.getPointerPosition();
      if (!pos) return;
      setIsDrawing(true);
      setStrokes((prev) => [
        ...prev,
        { points: [pos.x, pos.y, pos.x, pos.y], strokeWidth: brushSize },
      ]);
      return;
    }
    // Click on blank stage/base image clears selection
    if (
      event.target === event.target.getStage() ||
      event.target === imageRef.current
    ) {
      setSelection(null);
    }
  };

  const handlePointerMove = (
    event: Konva.KonvaEventObject<MouseEvent | TouchEvent>
  ) => {
    if (!isDrawing || !isBrushActive) return;
    const pos = event.target.getStage()?.getPointerPosition();
    if (!pos) return;
    setStrokes((prev) => {
      const last = prev[prev.length - 1];
      if (!last) return prev;
      return [
        ...prev.slice(0, -1),
        { ...last, points: [...last.points, pos.x, pos.y] },
      ];
    });
  };

  const handleExportPng = async () => {
    const stage = stageRef.current;
    if (!stage || exportBlocked || exporting) return;
    if (inlineEdit) commitInlineEdit();
    if (textInputChanged.current) commitLayers(layers, false);
    if (elementInputChanged.current) commitElements(elements, false);
    const overlayLayer = overlayLayerRef.current;
    const wasCompare = compareOriginal;
    const visibleGuides = [
      maskLayerRef.current,
      safeAreaGuideRef.current,
      transformerRef.current,
    ].filter((node) => node?.visible());
    visibleGuides.forEach((node) => node?.hide());
    if (wasCompare) overlayLayer?.show();
    let uri: string;
    try {
      uri = stage.toDataURL({ pixelRatio: 2 });
    } finally {
      if (wasCompare) overlayLayer?.hide();
      visibleGuides.forEach((node) => node?.show());
    }
    const fileName = 'ecom_studio_export_2x.png';
    setExporting(true);
    try {
      if (onPersistPng && !(await onPersistPng(uri, fileName))) return;
      const link = document.createElement('a');
      link.download = fileName;
      link.href = uri;
      link.click();
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    if (!exportTriggerRef) return;
    exportTriggerRef.current = () => {
      void handleExportPng();
    };
    return () => {
      exportTriggerRef.current = null;
    };
  });

  const visibleTranslatableLayers = useMemo(
    () =>
      layers.filter(
        (layer) => layer.visible !== false && layer.text.trim().length > 0
      ),
    [layers]
  );

  const translateTextLayers = async (
    lang: Locale,
    scopeOverride?: 'all' | 'selected'
  ) => {
    if (lang === 'de' || lang === 'ja' || lang === 'ru') {
      setCopyCheckLocale(lang);
    }
    const effectiveScope =
      scopeOverride ?? (selectedText ? translateScope : 'all');
    const targetLayers =
      effectiveScope === 'selected' && selectedText
        ? selectedText.text.trim()
          ? [selectedText]
          : []
        : visibleTranslatableLayers;

    if (targetLayers.length === 0) {
      const emptyMsg = '无可翻译文字层';
      setTranslateFeedback({ type: 'warning', text: emptyMsg });
      onNotify?.({ type: 'error', text: emptyMsg });
      return;
    }

    setTranslating(true);
    setTranslateFeedback(null);
    const langTag = lang.toUpperCase();
    try {
      if (onTranslateLayers) {
        const result = await onTranslateLayers(
          targetLayers.map((layer) => ({ id: layer.id, text: layer.text })),
          lang
        );
        if (!result) {
          const errMsg = `翻译 ${langTag} 失败`;
          setTranslateFeedback({ type: 'error', text: errMsg });
          return;
        }
        const byId = new Map(result.layers.map((item) => [item.id, item]));
        const isRtl = lang === 'ar' || result.direction === 'rtl';
        let changedCount = 0;
        let rtlUpdated = false;
        const next = layers.map((layer) => {
          const hit = byId.get(layer.id);
          if (!hit) return layer;
          const nextText =
            typeof hit.text === 'string' && hit.text.trim().length > 0
              ? hit.text
              : layer.text;
          const didChange =
            Boolean(hit.translated) || nextText.trim() !== layer.text.trim();
          if (didChange) changedCount += 1;
          const nextAlign = isRtl ? 'right' : layer.align;
          if (nextAlign !== layer.align) rtlUpdated = true;
          return {
            ...layer,
            text: nextText,
            align: nextAlign,
          };
        });

        const engineTag = result.engine || 'offline_lexicon';
        if (changedCount === 0 && !rtlUpdated) {
          const noChangeMsg = `${langTag} 无文本变更（${engineTag}）`;
          setTranslateFeedback({ type: 'warning', text: noChangeMsg });
          onNotify?.({ type: 'info', text: noChangeMsg });
          return;
        }

        commitLayers(next);
        const countLabel =
          effectiveScope === 'selected'
            ? '已翻译选中文字层'
            : `已翻译 ${changedCount || targetLayers.length} 个文字层`;
        const rtlSuffix = isRtl ? ' · RTL 右对齐' : '';
        const okMsg = `${countLabel}至 ${langTag} · ${engineTag}${rtlSuffix}`;
        setTranslateFeedback({ type: 'info', text: okMsg });
        onNotify?.({ type: 'info', text: okMsg });
        return;
      }

      // Legacy fallback when only onTranslate is provided
      const title = layers.find((layer) => layer.role === 'title')?.text || '';
      const sub = layers.find((layer) => layer.role === 'subtitle')?.text || '';
      const result = await onTranslate(lang, title, sub);
      const isRtl = lang === 'ar';
      let changedCount = 0;
      const next = layers.map((layer) => {
        if (layer.role === 'title') {
          if (result.title.trim() !== layer.text.trim()) changedCount += 1;
          return {
            ...layer,
            text: result.title,
            align: isRtl ? 'right' : layer.align,
          };
        }
        if (layer.role === 'subtitle') {
          if (result.sub.trim() !== layer.text.trim()) changedCount += 1;
          return {
            ...layer,
            text: result.sub,
            align: isRtl ? 'right' : layer.align,
          };
        }
        return layer;
      });
      if (changedCount === 0 && !isRtl) {
        const noChangeMsg = `${langTag} 无文本变更`;
        setTranslateFeedback({ type: 'warning', text: noChangeMsg });
        onNotify?.({ type: 'info', text: noChangeMsg });
        return;
      }
      commitLayers(next);
      const okMsg = `已翻译 ${changedCount} 个文字层至 ${langTag}`;
      setTranslateFeedback({ type: 'info', text: okMsg });
      onNotify?.({ type: 'info', text: okMsg });
    } catch (error) {
      const errMsg =
        error instanceof Error ? error.message : `翻译至 ${langTag} 失败`;
      setTranslateFeedback({ type: 'error', text: errMsg });
      onNotify?.({ type: 'error', text: errMsg });
    } finally {
      setTranslating(false);
    }
  };

  const patchImageTransform = (
    patch: Partial<ImageTransform>,
    commit = false
  ) => {
    const next = { ...imageTransform, ...patch };
    setImageTransform(next);
    if (commit) {
      imageInputChanged.current = false;
      onImageTransformCommit?.(next);
    } else {
      imageInputChanged.current = true;
      onDraftChange?.();
    }
  };

  const commitImageInput = () => {
    if (!imageInputChanged.current) return;
    imageInputChanged.current = false;
    onImageTransformCommit?.(imageTransform);
  };

  const alignIcon = {
    left: AlignLeft,
    center: AlignCenter,
    right: AlignRight,
  };

  const leftTools: ReadonlyArray<FloatingToolItem<LeftPanelTab>> = [
    {
      id: 'elements',
      label: '元素装饰',
      shortcut: '1',
      icon: Shapes,
      testId: 'studio-dock-elements',
    },
    {
      id: 'text',
      label: '文字样式',
      shortcut: '2',
      icon: Type,
      testId: 'studio-dock-text',
    },
    {
      id: 'layers',
      label: '图层',
      shortcut: '3',
      icon: Layers,
      testId: 'studio-dock-layers',
    },
    {
      id: 'image',
      label: '底图调色',
      shortcut: '4',
      icon: Move,
      testId: 'studio-dock-image',
    },
    {
      id: 'inpaint',
      label: '擦除重绘',
      shortcut: '5',
      icon: Eraser,
      badge: strokes.length > 0 ? strokes.length : undefined,
      testId: 'studio-dock-inpaint',
    },
  ];

  const handleSelectLeftTool = (tab: LeftPanelTab) => {
    if (leftTab === tab) {
      setLibraryOpen((open) => !open);
    } else {
      setLeftTab(tab);
      setLibraryOpen(true);
    }
  };

  const elementCategories: Array<{
    id: 'badge' | 'price_tag' | 'callout' | 'shape';
    title: string;
  }> = [
    { id: 'badge', title: '促销角标' },
    { id: 'price_tag', title: '价格卡' },
    { id: 'callout', title: '卖点标注' },
    { id: 'shape', title: '形状底条' },
  ];

  return (
    <div className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-4 lg:flex-row lg:items-stretch lg:overflow-hidden lg:pb-0">
      {/* Zone 1: TapNow Vertically Centered Left Floating Tool Dock (Zero Scrollbar) */}
      <FloatingToolDock
        floating
        items={leftTools}
        activeId={libraryOpen ? leftTab : null}
        onSelect={handleSelectLeftTool}
        ariaLabel="精修工具栏"
      />

      {/* Contextual Left Asset / Tool Drawer (Floats Beside Centered Rail — Zero Canvas Shift) */}
      {libraryOpen && (
        <div
          data-testid="studio-left-tool-drawer"
          className="flex max-h-[340px] flex-col gap-3 overflow-y-auto rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-glass-strong)] p-3 backdrop-blur-md shadow-[var(--ef-shadow-float)] lg:absolute lg:bottom-4 lg:left-[72px] lg:top-4 lg:z-30 lg:max-h-none lg:w-[252px]"
        >
          <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-2">
            <span className="text-xs font-semibold text-[var(--ef-ink)]">
              {leftTab === 'layers'
                ? `图层 (${layers.length + elements.length})`
                : leftTools.find((item) => item.id === leftTab)?.label || '工具面板'}
            </span>
            <div className="flex items-center gap-1">
              {leftTab === 'layers' && (
                <button
                  type="button"
                  onClick={() => setShowSafeGuide((v) => !v)}
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                    showSafeGuide
                      ? 'bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                      : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  安全区线
                </button>
              )}
              {leftTab === 'image' && (
                <button
                  type="button"
                  onClick={() => patchImageTransform(DEFAULT_IMAGE_TRANSFORM, true)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border)] px-1.5 py-0.5 text-[10px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                >
                  <RotateCcw className="h-3 w-3" />
                  复位
                </button>
              )}
              <button
                type="button"
                aria-label="收起工具面板"
                onClick={() => setLibraryOpen(false)}
                className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          {leftTab === 'elements' && (
            <>

                {/* Brand Logo & Custom Sticker Upload */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={uploadingSticker}
                    onClick={() => stickerInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-2 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
                  >
                    <ImagePlus className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    {uploadingSticker ? '上传中' : '传贴纸'}
                  </button>
                  <button
                    type="button"
                    disabled={!brandLogoUrl}
                    onClick={handleInsertBrandLogo}
                    title={brandLogoUrl ? '插入品牌 Logo' : '请先上传品牌 Logo'}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-2 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)] disabled:opacity-45"
                  >
                    <Palette className="h-3.5 w-3.5" />
                    品牌 Logo
                  </button>
                  <input
                    ref={stickerInputRef}
                    type="file"
                    accept="image/png,image/webp,image/jpeg,image/svg+xml"
                    className="hidden"
                    onChange={(event) => void handleStickerUpload(event)}
                  />
                </div>

                {elementCategories.map((cat) => (
                  <div key={cat.id} className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--ef-ink-muted)]">
                      {cat.title}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {DESIGN_ELEMENT_PRESETS.filter(
                        (item) => item.category === cat.id
                      ).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            addElement(
                              preset.build(
                                artboardWidth,
                                artboardHeight,
                                accentColor
                              )
                            )
                          }
                          className="group flex flex-col items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 text-center transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface)]"
                        >
                          <span
                            className="w-full truncate rounded-md px-1.5 py-1 text-[10px] font-bold shadow-sm"
                            style={{
                              backgroundColor: preset.previewBg,
                              color: preset.previewColor,
                            }}
                          >
                            {preset.previewText}
                          </span>
                          <span className="truncate text-[10px] text-[var(--ef-ink-secondary)] group-hover:text-[var(--ef-ink)]">
                            {preset.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            )}

            {leftTab === 'text' && (
              <>
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() => addTextLayer()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--ef-primary)] px-3 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增文字层
                  </button>
                  {onDetectText && (
                    <button
                      type="button"
                      disabled={ocrBusy}
                      onClick={() => void detectLayers()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                    >
                      <ScanText className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                      {ocrBusy ? '识别中…' : '识别底图文字'}
                    </button>
                  )}
                </div>
                {ocrWarning && (
                  <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-[10px] leading-relaxed text-[var(--ef-ink-secondary)]">
                    {ocrWarning}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                    文字预设
                  </div>
                  {TEXT_STYLE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        addTextLayer(
                          preset.build(
                            box,
                            artboardHeight,
                            primaryColor,
                            accentColor
                          )
                        )
                      }
                      className="flex w-full flex-col rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-left transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface)]"
                    >
                      <span className="text-[11px] font-semibold text-[var(--ef-ink)]">
                        {preset.label}
                      </span>
                      <span className="mt-0.5 truncate text-[10px] text-[var(--ef-ink-muted)]">
                        {preset.sample}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {leftTab === 'layers' && (
              <>
                {/* Text Layers */}
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                    文字 ({layers.length})
                  </div>
                  {layers.map((layer, index) => {
                    const isSel =
                      selection?.kind === 'text' && selection.id === layer.id;
                    return (
                      <div
                        key={layer.id}
                        className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] ${
                          isSel
                            ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-ink)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setSelection({ kind: 'text', id: layer.id })
                          }
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <Type className="h-3 w-3 shrink-0 text-[var(--ef-ink-secondary)]" />
                          <span className="truncate">
                            {layer.text || '空文字层'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => reorderText(layer.id, -1)}
                          disabled={index === 0}
                          title="下移"
                          className="rounded p-0.5 hover:bg-black/10 disabled:opacity-30"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => reorderText(layer.id, 1)}
                          disabled={index === layers.length - 1}
                          title="上移"
                          className="rounded p-0.5 hover:bg-black/10 disabled:opacity-30"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            patchLayer(
                              layer.id,
                              { visible: layer.visible === false },
                              true
                            )
                          }
                          title={layer.visible === false ? '显示' : '隐藏'}
                          className="rounded p-0.5 hover:bg-black/10"
                        >
                          {layer.visible === false ? (
                            <EyeOff className="h-3 w-3 opacity-50" />
                          ) : (
                            <Eye className="h-3 w-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            patchLayer(layer.id, { locked: !layer.locked }, true)
                          }
                          title={layer.locked ? '解锁' : '锁定'}
                          className="rounded p-0.5 hover:bg-black/10"
                        >
                          {layer.locked ? (
                            <Lock className="h-3 w-3 text-[var(--ef-accent)]" />
                          ) : (
                            <Unlock className="h-3 w-3 opacity-60" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Design Element Layers */}
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                    装饰 ({elements.length})
                  </div>
                  {elements.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--ef-border)] p-2.5 text-center text-[10px] text-[var(--ef-ink-muted)]">
                      暂无装饰元素
                    </div>
                  ) : (
                    elements.map((el, index) => {
                      const isSel =
                        selection?.kind === 'element' && selection.id === el.id;
                      return (
                        <div
                          key={el.id}
                          className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] ${
                            isSel
                              ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-ink)]'
                              : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setSelection({ kind: 'element', id: el.id })
                            }
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <Shapes className="h-3 w-3 shrink-0 text-[var(--ef-ink-secondary)]" />
                            <span className="truncate">
                              {el.text || el.name}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => reorderElement(el.id, -1)}
                            disabled={index === 0}
                            title="下移"
                            className="rounded p-0.5 hover:bg-black/10 disabled:opacity-30"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => reorderElement(el.id, 1)}
                            disabled={index === elements.length - 1}
                            title="上移"
                            className="rounded p-0.5 hover:bg-black/10 disabled:opacity-30"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              patchElement(el.id, { visible: !el.visible }, true)
                            }
                            title={el.visible ? '隐藏' : '显示'}
                            className="rounded p-0.5 hover:bg-black/10"
                          >
                            {el.visible ? (
                              <Eye className="h-3 w-3" />
                            ) : (
                              <EyeOff className="h-3 w-3 opacity-50" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              patchElement(el.id, { locked: !el.locked }, true)
                            }
                            title={el.locked ? '解锁' : '锁定'}
                            className="rounded p-0.5 hover:bg-black/10"
                          >
                            {el.locked ? (
                              <Lock className="h-3 w-3 text-[var(--ef-accent)]" />
                            ) : (
                              <Unlock className="h-3 w-3 opacity-60" />
                            )}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {leftTab === 'image' && (
              <div className="space-y-3">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      patchImageTransform({ flip_x: !imageTransform.flip_x }, true)
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                  >
                    <FlipHorizontal2 className="h-3.5 w-3.5" />
                    水平翻转
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchImageTransform({ flip_y: !imageTransform.flip_y }, true)
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                  >
                    <FlipVertical2 className="h-3.5 w-3.5" />
                    垂直翻转
                  </button>
                </div>
                {(
                  [
                    ['缩放', 'zoom', 0.5, 2.2, 0.05, `${Math.round(imageTransform.zoom * 100)}%`],
                    ['旋转', 'rotation', -45, 45, 1, `${imageTransform.rotation}°`],
                    ['亮度', 'brightness', -0.5, 0.5, 0.02, imageTransform.brightness.toFixed(2)],
                    ['对比度', 'contrast', -40, 40, 2, String(imageTransform.contrast)],
                    ['饱和度', 'saturation', -1, 1, 0.05, imageTransform.saturation.toFixed(2)],
                  ] as const
                ).map(([label, key, min, max, step, display]) => (
                  <label
                    key={key}
                    className="block text-[11px] text-[var(--ef-ink-secondary)]"
                  >
                    <div className="flex justify-between">
                      <span>{label}</span>
                      <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        {display}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={imageTransform[key]}
                      onChange={(event) =>
                        patchImageTransform({ [key]: Number(event.target.value) })
                      }
                      onMouseUp={commitImageInput}
                      onTouchEnd={commitImageInput}
                      className="mt-1 w-full accent-[var(--ef-primary)]"
                    />
                  </label>
                ))}
                <div className="space-y-1.5 border-t border-[var(--ef-border)] pt-2.5">
                  <div className="flex items-center justify-between text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    <span>画布背景</span>
                    <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {solidCanvasBg ? canvasBgColor : '透明 RGBA'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      data-testid="canvas-bg-transparent-btn"
                      aria-pressed={!solidCanvasBg}
                      onClick={() => setSolidCanvasBg(false)}
                      className={`rounded-lg border py-1 text-[11px] font-medium transition-colors ${
                        !solidCanvasBg
                          ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                      }`}
                    >
                      透明底
                    </button>
                    <button
                      type="button"
                      data-testid="canvas-bg-solid-btn"
                      aria-pressed={solidCanvasBg}
                      onClick={() => setSolidCanvasBg(true)}
                      className={`rounded-lg border py-1 text-[11px] font-medium transition-colors ${
                        solidCanvasBg
                          ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                      }`}
                    >
                      实色填充
                    </button>
                  </div>
                  {solidCanvasBg && (
                    <div className="flex items-center gap-1.5 pt-0.5">
                      {(['#FFFFFF', '#F6F7F9', '#0B0C0E'] as const).map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          title={`填充 ${hex}`}
                          onClick={() => setCanvasBgColor(hex)}
                          className={`h-6 w-6 rounded-md border transition-all ${
                            canvasBgColor.toUpperCase() === hex
                              ? 'border-[var(--ef-accent)] ring-2 ring-[var(--ef-accent-border)]'
                              : 'border-[var(--ef-border-strong)]'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                      <input
                        type="color"
                        aria-label="自定义画布底色"
                        value={canvasBgColor}
                        onChange={(event) => setCanvasBgColor(event.target.value)}
                        className="h-6 flex-1 cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                      />
                    </div>
                  )}
                </div>
                {onOutpaint && (
                  <div className="space-y-1.5 border-t border-[var(--ef-border)] pt-2.5">
                    <div className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                      智能扩图
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {(['1:1', '3:4', '4:3', '16:9', '9:16'] as const).map((ratio) => (
                        <button
                          key={ratio}
                          type="button"
                          onClick={() => onOutpaint(ratio)}
                          className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1 font-mono-tabular text-[11px] text-[var(--ef-ink)] hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)]"
                        >
                          {ratio}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {onSliceGrid && (
                  <div className="space-y-1.5 border-t border-[var(--ef-border)] pt-2.5">
                    <div className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                      宫格切分
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(2, 2)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-45"
                      >
                        {slicingGrid === '2x2' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Grid2X2 className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        )}
                        {slicingGrid === '2x2' ? '切分中…' : '2×2'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(3, 3)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-45"
                      >
                        {slicingGrid === '3x3' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Grid3X3 className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        )}
                        {slicingGrid === '3x3' ? '切分中…' : '3×3'}
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(slicingGrid)}
                      onClick={() => setGridSliceModalOpen(true)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--ef-primary)] py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
                    >
                      <Scissors className="h-3.5 w-3.5" />
                      自定义切分
                    </button>
                  </div>
                )}
              </div>
            )}

            {leftTab === 'inpaint' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setBrushMode('replace-text');
                      setInpaintInstruction('擦除文字并补全背景');
                    }}
                    className={`rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
                      brushMode === 'replace-text'
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    底图擦字
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBrushMode('inpaint');
                      setInpaintInstruction('移除杂物并修复背景');
                    }}
                    className={`rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
                      brushMode === 'inpaint'
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    局部重绘
                  </button>
                </div>
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  画笔 {brushSize}px
                  <input
                    type="range"
                    min={8}
                    max={72}
                    value={brushSize}
                    onChange={(event) => setBrushSize(Number(event.target.value))}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  重绘指令
                  <textarea
                    rows={3}
                    value={inpaintInstruction}
                    onChange={(event) => setInpaintInstruction(event.target.value)}
                    placeholder="输入指令..."
                    className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                  />
                </label>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setStrokes([])}
                    className="flex-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-xs text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                  >
                    清空蒙版
                  </button>
                  <button
                    type="button"
                    disabled={strokes.length === 0}
                    onClick={() =>
                      onSubmitInpaintMask(
                        maskDataUrlFromStrokes(strokes, artboardWidth, artboardHeight),
                        inpaintInstruction
                      )
                    }
                    className="flex-1 rounded-lg bg-[var(--ef-primary)] py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
                  >
                    提交重绘
                  </button>
                </div>
              </div>
            )}
          </div>
      )}

      {/* Zone 2: Center Gallery Canvas + Object-Anchored Bar + Touch Edit + Bottom-Right Swatch/Zoom Cluster */}
      <div className="flex w-full max-w-full shrink-0 min-w-0 flex-col gap-2 lg:min-h-0 lg:flex-1 lg:shrink">
        {/* Lovart Object-Anchored Primary Bar (快捷编辑 | 变清晰 | 去背景 | 拆分图层 | ... | 下载 | 发往对话) */}
        <div className="relative z-30 flex w-full max-w-full shrink-0 flex-col items-center gap-1.5">
          <FloatingActionPill
            testId="lovart-floating-object-bar"
            nowrap
            className="relative gap-0.5 px-2 py-1 sm:overflow-visible"
          >
            <button
              type="button"
              data-testid="lovart-touch-edit-btn"
              aria-pressed={touchEditOpen}
              onClick={() => setTouchEditOpen((v) => !v)}
              title="快捷编辑 Touch Edit"
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors ${
                touchEditOpen
                  ? 'bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                  : 'text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--ef-accent)]" />
              快捷编辑
            </button>

            <span className="h-4 w-px shrink-0 bg-[var(--ef-border)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="direct-polish-upscale-4k-btn"
              disabled={!onDirectPolish || Boolean(polishingOp)}
              onClick={() => void handleDirectPolish('upscale_4k')}
              title="一键 4K 变清晰"
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {polishingOp === 'upscale_4k' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-ink-secondary)]" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
              )}
              {polishingOp === 'upscale_4k' ? '超分中…' : '变清晰'}
            </button>

            <span className="h-4 w-px shrink-0 bg-[var(--ef-border)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="direct-polish-remove-bg-btn"
              disabled={!onDirectPolish || Boolean(polishingOp)}
              onClick={() => void handleDirectPolish('remove_bg')}
              title="一键去背景 (RGBA + SHA-256)"
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {polishingOp === 'remove_bg' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-ink-secondary)]" />
              ) : (
                <Scissors className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
              )}
              {polishingOp === 'remove_bg' ? '去背中…' : '去背景'}
            </button>

            <span className="h-4 w-px shrink-0 bg-[var(--ef-border)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="direct-polish-split-layers-btn"
              disabled={!onDirectPolish || Boolean(polishingOp)}
              onClick={() => void handleDirectPolish('split_layers')}
              title="拆分前景 RGBA 与纯净背景底板"
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {polishingOp === 'split_layers' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-ink-secondary)]" />
              ) : (
                <SplitSquareHorizontal className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
              )}
              {polishingOp === 'split_layers' ? '拆分中…' : '拆分图层'}
            </button>

            <span className="mx-0.5 h-4 w-px shrink-0 bg-[var(--ef-border)]" aria-hidden="true" />

            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="更多对象快捷操作"
                aria-expanded={floatingMoreOpen}
                onClick={() => setFloatingMoreOpen((v) => !v)}
                className={`rounded-full p-1.5 text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] ${
                  floatingMoreOpen ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]' : ''
                }`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {floatingMoreOpen && (
                <div
                  data-testid="lovart-floating-more-menu"
                  className="absolute right-0 top-full z-40 mt-2 max-h-[70vh] w-56 overflow-y-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-1.5 shadow-[var(--ef-shadow-float)]"
                >
                  <button
                    type="button"
                    data-testid="direct-polish-clean-texture-btn"
                    disabled={!onDirectPolish || Boolean(polishingOp)}
                    onClick={() => void handleDirectPolish('clean_texture')}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                  >
                    <WandSparkles className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    {polishingOp === 'clean_texture' ? '清洗中…' : '质感清洗'}
                  </button>

                  {onOutpaint && (
                    <button
                      type="button"
                      onClick={() => {
                        onOutpaint('3:4');
                        setFloatingMoreOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                    >
                      <Maximize2 className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                      扩图改比例
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setLeftTab('inpaint');
                      setBrushMode('inpaint');
                      setLibraryOpen(true);
                      setFloatingMoreOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Eraser className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    智能消除
                  </button>

                  {onSliceGrid && (
                    <button
                      type="button"
                      data-testid="open-grid-slice-modal-btn"
                      disabled={Boolean(slicingGrid)}
                      onClick={() => {
                        setFloatingMoreOpen(false);
                        setGridSliceModalOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                    >
                      <Crop className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                      {slicingGrid ? '切分中…' : '裁剪 / 宫格切分'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setLeftTab('image');
                      setLibraryOpen(true);
                      setFloatingMoreOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Palette className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    调色
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setFloatingMoreOpen(false);
                      onAskCopilot?.(
                        `请为当前「${productName || '商品主图'}」生成 4 视角多角度一致延伸图（正面/45°/俯视/微距）`
                      );
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Box className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    多角度
                  </button>

                  <button
                    type="button"
                    data-testid="studio-vectorize-svg-btn"
                    onClick={handleVectorExport}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    矢量化
                  </button>

                  <button
                    type="button"
                    data-testid="studio-gif-export-btn"
                    disabled={gifExporting}
                    onClick={() => void handleGifExport()}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                  >
                    <Film className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    {gifExporting ? '生成 GIF 中…' : 'GIF动图'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setFloatingMoreOpen(false);
                      if (selectedText) {
                        startInlineTextEdit(selectedText);
                      } else if (selectedElement && selectedElement.kind !== 'sticker') {
                        startInlineElementEdit(selectedElement);
                      } else if (onDetectText) {
                        void detectLayers();
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Type className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    改文字
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      patchImageTransform(
                        {
                          flip_x: !imageTransform.flip_x,
                          rotation: (imageTransform.rotation + 90) % 360,
                        },
                        true
                      );
                      setFloatingMoreOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <RotateCw className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    翻转与旋转
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setLeftTab('image');
                      setLibraryOpen(true);
                      setFloatingMoreOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Move className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    移动位置
                  </button>

                  <button
                    type="button"
                    data-testid="studio-mockup-modal-btn"
                    onClick={() => {
                      setFloatingMoreOpen(false);
                      setMockupModalOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Box className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    实物效果
                  </button>

                  {selectedText ? (
                    <div className="mt-1 space-y-0.5 border-t border-[var(--ef-border)] pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          sampleCoverForSelectedText();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <Palette className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        采色遮原字
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          eraseSelectedTextWithAi();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <Eraser className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        AI 抹字
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          bringSelectedToFront();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <ArrowUp className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        置顶文字
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          patchLayer(
                            selectedText.id,
                            {
                              align: 'center',
                              x: Math.max(
                                12,
                                Math.round((artboardWidth - selectedText.width) / 2)
                              ),
                            },
                            true
                          );
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <AlignCenter className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        水平居中
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          duplicateSelected();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <Copy className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        复制图层
                      </button>
                      <button
                        type="button"
                        disabled={translating}
                        onClick={() => {
                          void translateTextLayers('de', 'all');
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                      >
                        <Languages className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        全图层转译德语
                      </button>
                      <button
                        type="button"
                        disabled={selectedText.locked}
                        onClick={() => {
                          deleteSelected();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[#DC2626] hover:bg-[#DC2626]/10 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除图层
                      </button>
                    </div>
                  ) : selectedElement ? (
                    <div className="mt-1 space-y-0.5 border-t border-[var(--ef-border)] pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          bringSelectedToFront();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <ArrowUp className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        置顶元素
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          duplicateSelected();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <Copy className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        复制元素
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          patchElement(
                            selectedElement.id,
                            { locked: !selectedElement.locked },
                            true
                          );
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        {selectedElement.locked ? (
                          <Unlock className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        ) : (
                          <Lock className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        )}
                        {selectedElement.locked ? '解锁' : '锁定'}
                      </button>
                      <button
                        type="button"
                        disabled={selectedElement.locked}
                        onClick={() => {
                          deleteSelected();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[#DC2626] hover:bg-[#DC2626]/10 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除元素
                      </button>
                    </div>
                  ) : null}

                  <div className="mt-1 space-y-1.5 border-t border-[var(--ef-border)] px-1.5 pt-2">
                    <div className="flex items-center justify-between text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                      <span>画板底色</span>
                      <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        {solidCanvasBg ? canvasBgColor : '透明 RGBA'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        data-testid="canvas-bg-transparent-btn"
                        aria-pressed={!solidCanvasBg}
                        onClick={() => setSolidCanvasBg(false)}
                        className={`rounded-lg border py-1 text-[11px] font-medium transition-colors ${
                          !solidCanvasBg
                            ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                        }`}
                      >
                        透明底
                      </button>
                      <button
                        type="button"
                        data-testid="canvas-bg-solid-btn"
                        aria-pressed={solidCanvasBg}
                        onClick={() => setSolidCanvasBg(true)}
                        className={`rounded-lg border py-1 text-[11px] font-medium transition-colors ${
                          solidCanvasBg
                            ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                        }`}
                      >
                        实色填充
                      </button>
                    </div>
                    {solidCanvasBg && (
                      <div className="flex items-center gap-1.5 pt-0.5">
                        {(['#FFFFFF', '#F6F7F9', '#0B0C0E'] as const).map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            title={`填充 ${hex}`}
                            onClick={() => setCanvasBgColor(hex)}
                            className={`h-6 w-6 rounded-md border transition-all ${
                              canvasBgColor.toUpperCase() === hex
                                ? 'border-[var(--ef-accent)] ring-2 ring-[var(--ef-accent-border)]'
                                : 'border-[var(--ef-border-strong)]'
                            }`}
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                        <input
                          type="color"
                          aria-label="自定义画布底色"
                          value={canvasBgColor}
                          onChange={(event) => setCanvasBgColor(event.target.value)}
                          className="h-6 flex-1 cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                        />
                      </div>
                    )}
                  </div>

                  {onSliceGrid && (
                    <div className="mt-1 space-y-0.5 border-t border-[var(--ef-border)] pt-1">
                      <button
                        type="button"
                        data-testid="more-menu-slice-3x3-btn"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(3, 3)}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                      >
                        <Grid3X3 className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        {slicingGrid === '3x3' ? '切分中…' : '快速 3×3 切分'}
                      </button>
                      <button
                        type="button"
                        data-testid="more-menu-slice-2x2-btn"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(2, 2)}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                      >
                        <Grid2X2 className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        {slicingGrid === '2x2' ? '切分中…' : '快速 2×2 切分'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <span className="mx-0.5 h-4 w-px shrink-0 bg-[var(--ef-border)]" aria-hidden="true" />

            <button
              type="button"
              disabled={exporting || exportBlocked}
              onClick={() => void handleExportPng()}
              title="下载 2x PNG"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
              下载
            </button>

            {onAskCopilot && (
              <button
                type="button"
                onClick={() =>
                  onAskCopilot(
                    `请协助精修当前「${productName || '商品主图'}」：检查去背边缘、接触阴影与构图规范`
                  )
                }
                title="发往 AI 对话"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
              >
                <MessageSquare className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                发往对话
              </button>
            )}
          </FloatingActionPill>

          {/* Quiet Monochrome Post-Polish Verification Pill */}
          {polishVerification && (
            <div
              role="status"
              data-testid="direct-polish-verification-pill"
              className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-1 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink)] shadow-sm"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#16A34A]" />
              <span>
                SHA-256 已校验
                {polishVerification.has_alpha
                  ? measuredAlphaRatio !== null && measuredAlphaRatio > 0.01
                    ? ` · RGBA 透明 ${Math.round(measuredAlphaRatio * 100)}%`
                    : ' · RGBA 通过'
                  : ' · 已落盘'}
              </span>
              <span className="text-[var(--ef-ink-muted)]">
                {polishVerification.sha256 ? `#${polishVerification.sha256.slice(0, 8)} · ` : ''}
                {polishVerification.engine_used === 'nano_banana'
                  ? 'Nano Banana'
                  : '本地 ¥0'}
              </span>
            </div>
          )}
        </div>

        {/* Center Gallery Scrollable Stage Well (Synced with Lovart Canvas BG Swatch Picker) */}
        <div
          ref={stageWellRef}
          className="relative flex min-h-[340px] flex-1 flex-col items-center justify-center gap-3 overflow-auto rounded-2xl border border-[var(--ef-border)] p-4 transition-colors lg:min-h-0"
          style={{ backgroundColor: canvasViewportBg || '#F5F5F5' }}
        >
          {compareOriginal && (
            <div
              data-testid="compare-original-banner"
              className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-glass-strong)] px-3 py-1 text-[11px] font-medium text-[var(--ef-ink)] backdrop-blur-md shadow-[var(--ef-shadow-sm)]"
            >
              对比原图
            </div>
          )}
          <div
            className="relative shrink-0 overflow-hidden rounded-sm shadow-[0_14px_40px_rgba(17,19,21,0.16)]"
            style={{
              width: Math.round(artboardWidth * stageZoom),
              height: Math.round(artboardHeight * stageZoom),
            }}
          >
            <div
              data-testid="studio-stage-backdrop"
              className={`relative ${solidCanvasBg ? '' : 'ef-checkerboard'}`}
              style={{
                width: artboardWidth,
                height: artboardHeight,
                transform: `scale(${stageZoom})`,
                transformOrigin: 'top left',
                ...(solidCanvasBg ? { backgroundColor: canvasBgColor } : {}),
              }}
            >
            <Stage
              ref={stageRef}
              width={artboardWidth}
              height={artboardHeight}
              onMouseDown={handlePointerDown}
              onMouseMove={handlePointerMove}
              onMouseUp={() => setIsDrawing(false)}
              onTouchStart={handlePointerDown}
              onTouchMove={handlePointerMove}
              onTouchEnd={() => setIsDrawing(false)}
              className={
                isBrushActive
                  ? 'cursor-crosshair'
                  : isImageMoveActive
                  ? 'cursor-grab'
                  : 'cursor-default'
              }
            >
              <Layer>
                {solidCanvasBg && (
                  <Rect
                    width={artboardWidth}
                    height={artboardHeight}
                    fill={canvasBgColor}
                    listening={false}
                  />
                )}
                <KonvaImage
                  ref={imageRef}
                  image={displayImage}
                  width={displayImageWidth}
                  height={displayImageHeight}
                  x={
                    compareOriginal
                      ? artboardWidth / 2
                      : artboardWidth / 2 + imageTransform.offset_x
                  }
                  y={
                    compareOriginal
                      ? artboardHeight / 2
                      : artboardHeight / 2 + imageTransform.offset_y
                  }
                  offsetX={displayImageWidth / 2}
                  offsetY={displayImageHeight / 2}
                  scaleX={
                    compareOriginal
                      ? 1
                      : imageTransform.zoom * (imageTransform.flip_x ? -1 : 1)
                  }
                  scaleY={
                    compareOriginal
                      ? 1
                      : imageTransform.zoom * (imageTransform.flip_y ? -1 : 1)
                  }
                  rotation={compareOriginal ? 0 : imageTransform.rotation}
                  draggable={isImageMoveActive && !compareOriginal}
                  brightness={compareOriginal ? 0 : imageTransform.brightness}
                  contrast={compareOriginal ? 0 : imageTransform.contrast}
                  saturation={compareOriginal ? 0 : imageTransform.saturation}
                  filters={[
                    Konva.Filters.Brighten,
                    Konva.Filters.Contrast,
                    Konva.Filters.HSL,
                  ]}
                  onDragStart={onDraftChange}
                  onDragEnd={(event) =>
                    patchImageTransform(
                      {
                        offset_x: event.target.x() - artboardWidth / 2,
                        offset_y: event.target.y() - artboardHeight / 2,
                      },
                      true
                    )
                  }
                />
              </Layer>

              {/* Unified Overlay Layer: Design Elements + Rich Editable Text Layers */}
              <Layer ref={overlayLayerRef} visible={!compareOriginal}>
                <Rect
                  ref={safeAreaGuideRef}
                  visible={showSafeGuide}
                  x={box.x}
                  y={box.y}
                  width={box.width}
                  height={box.height}
                  stroke={accentColor}
                  strokeWidth={1.5}
                  dash={[6, 4]}
                  cornerRadius={8}
                  listening={false}
                />

                {elements.map((element) => (
                  <DesignElementNode
                    key={element.id}
                    element={element}
                    interactive={!isBrushActive && !isImageMoveActive}
                    registerRef={(id, node) => {
                      if (node) nodeRefs.current[id] = node;
                      else delete nodeRefs.current[id];
                    }}
                    onSelect={(id) => setSelection({ kind: 'element', id })}
                    onDoubleClick={startInlineElementEdit}
                    onDragStart={onDraftChange}
                    onTransformStart={onDraftChange}
                    onDragEnd={(id, x, y) => {
                      const next = elements.map((el) =>
                        el.id === id ? { ...el, x, y } : el
                      );
                      commitElements(next);
                    }}
                    onTransformEnd={(id, patch) => {
                      const next = elements.map((el) =>
                        el.id === id ? { ...el, ...patch } : el
                      );
                      commitElements(next);
                    }}
                  />
                ))}

                {layers.map((layer) => {
                  if (layer.visible === false) return null;
                  const isEditingThis =
                    inlineEdit?.kind === 'text' && inlineEdit.id === layer.id;
                  const fontStyle =
                    layer.font_weight >= 600 && layer.italic
                      ? 'bold italic'
                      : layer.font_weight >= 600
                      ? 'bold'
                      : layer.italic
                      ? 'italic'
                      : 'normal';
                  const hasBg = Boolean(
                    layer.background_fill &&
                      layer.background_fill !== 'transparent'
                  );
                  const pad = layer.background_padding ?? 6;
                  const lineCount = Math.max(1, layer.text.split('\n').length);
                  const estHeight = Math.max(
                    layer.font_size * 1.35 * lineCount,
                    layer.font_size + 8
                  );

                  return (
                    <Group
                      key={layer.id}
                      ref={(node) => {
                        if (node) nodeRefs.current[layer.id] = node;
                        else delete nodeRefs.current[layer.id];
                      }}
                      x={layer.x}
                      y={layer.y}
                      width={layer.width}
                      rotation={layer.rotation || 0}
                      opacity={isEditingThis ? 0.15 : layer.opacity ?? 1}
                      draggable={
                        !layer.locked && !isBrushActive && !isImageMoveActive
                      }
                      listening={!isBrushActive && !isImageMoveActive}
                      onClick={() =>
                        setSelection({ kind: 'text', id: layer.id })
                      }
                      onTap={() =>
                        setSelection({ kind: 'text', id: layer.id })
                      }
                      onDblClick={() => startInlineTextEdit(layer)}
                      onDblTap={() => startInlineTextEdit(layer)}
                      onDragStart={onDraftChange}
                      onTransformStart={onDraftChange}
                      onDragEnd={(event) => {
                        const next = layers.map((item) =>
                          item.id === layer.id
                            ? {
                                ...item,
                                x: event.target.x(),
                                y: event.target.y(),
                              }
                            : item
                        );
                        commitLayers(next);
                      }}
                      onTransformEnd={(event) => {
                        const node = event.target;
                        const sx = node.scaleX();
                        const sy = node.scaleY();
                        node.scaleX(1);
                        node.scaleY(1);
                        const horizontalOnly = Math.abs(sy - 1) <= 0.03;
                        const next = layers.map((item) =>
                          item.id === layer.id
                            ? {
                                ...item,
                                x: node.x(),
                                y: node.y(),
                                rotation: node.rotation(),
                                font_size: horizontalOnly
                                  ? item.font_size
                                  : Math.max(
                                      10,
                                      Math.round(item.font_size * ((sx + sy) / 2))
                                    ),
                                width: Math.max(80, Math.round(item.width * sx)),
                              }
                            : item
                        );
                        commitLayers(next);
                      }}
                    >
                      {hasBg && (
                        <Rect
                          x={-pad}
                          y={-pad}
                          width={layer.width + pad * 2}
                          height={estHeight + pad * 2}
                          fill={layer.background_fill}
                          cornerRadius={layer.background_radius ?? 8}
                        />
                      )}
                      <Text
                        x={0}
                        y={0}
                        width={layer.width}
                        text={layer.text}
                        fontSize={layer.font_size}
                        fontFamily={
                          layer.font_family || STUDIO_FONT_FAMILIES[0].value
                        }
                        fontStyle={fontStyle}
                        align={layer.align}
                        fill={layer.fill}
                        stroke={
                          layer.stroke && (layer.stroke_width || 0) > 0
                            ? layer.stroke
                            : undefined
                        }
                        strokeWidth={layer.stroke_width || 0}
                        letterSpacing={layer.letter_spacing || 0}
                        lineHeight={layer.line_height || 1.25}
                        shadowColor={layer.shadow_color || undefined}
                        shadowBlur={layer.shadow_blur || 0}
                        shadowOffsetY={layer.shadow_blur ? 2 : 0}
                      />
                    </Group>
                  );
                })}

                <Transformer
                  ref={transformerRef}
                  rotateEnabled
                  borderStroke="#2563EB"
                  anchorStroke="#2563EB"
                  anchorFill="#FFFFFF"
                  anchorSize={8}
                  boundBoxFunc={(_oldBox, newBox) =>
                    newBox.width < 20 || newBox.height < 6 ? _oldBox : newBox
                  }
                />
              </Layer>

              {/* Inpaint / Erase Brush Layer */}
              <Layer ref={maskLayerRef} visible={isBrushActive}>
                {strokes.map((stroke, index) => (
                  <Line
                    key={`${index}-${stroke.points.length}`}
                    points={stroke.points}
                    stroke={
                      brushMode === 'replace-text'
                        ? 'rgba(217, 70, 239, 0.58)'
                        : 'rgba(244, 63, 94, 0.58)'
                    }
                    strokeWidth={stroke.strokeWidth}
                    lineCap="round"
                    lineJoin="round"
                  />
                ))}
              </Layer>
            </Stage>

            {/* Non-Exported Multi-Platform Safe-Area Guide Overlay (Outside Konva Stage so 2x PNG stays 100% pure) */}
            {platformSafeGuide !== 'off' && (
              <div
                data-testid="platform-safe-guide-overlay"
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
              >
                {platformSafeGuide === 'ozon_3_4' && (
                  <div className="absolute inset-[8%] rounded-xl border-2 border-dashed border-sky-400/90 bg-sky-400/5">
                    <span className="absolute left-2 top-2 rounded bg-sky-500/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      Ozon 3:4 安全区
                    </span>
                  </div>
                )}
                {platformSafeGuide === 'xhs_social' && (
                  <>
                    <div className="absolute inset-x-0 bottom-0 h-[15%] border-t-2 border-dashed border-rose-400/90 bg-rose-500/15">
                      <span className="absolute left-2 top-1.5 rounded bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        底部 15% 避让
                      </span>
                    </div>
                    <div className="absolute bottom-[15%] right-0 top-[28%] w-[14%] border-l-2 border-dashed border-rose-400/90 bg-rose-500/15">
                      <span className="absolute right-1 top-2 rounded bg-rose-600/90 px-1 py-0.5 text-[9px] font-semibold text-white">
                        右侧 14%
                      </span>
                    </div>
                    <div className="absolute left-[6%] right-[16%] top-[6%] bottom-[17%] rounded-lg border border-dashed border-emerald-400/80">
                      <span className="absolute left-2 top-1.5 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        视觉安全区
                      </span>
                    </div>
                  </>
                )}
                {platformSafeGuide === 'amazon_white' && (
                  <div className="absolute inset-[7.5%] rounded-lg border-2 border-dashed border-[#2563EB]">
                    <span className="absolute left-2 top-2 rounded bg-[#2563EB] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      Amazon 85%
                    </span>
                  </div>
                )}
                {platformSafeGuide === 'tiktok_9_16' && (
                  <>
                    <div className="absolute inset-x-0 bottom-0 h-[20%] border-t-2 border-dashed border-rose-400/90 bg-rose-500/15">
                      <span className="absolute left-2 top-1.5 rounded bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        底部 20% 避让
                      </span>
                    </div>
                    <div className="absolute bottom-[20%] right-0 top-[24%] w-[15%] border-l-2 border-dashed border-rose-400/90 bg-rose-500/15">
                      <span className="absolute right-1 top-2 rounded bg-rose-600/90 px-1 py-0.5 text-[9px] font-semibold text-white">
                        右侧 15%
                      </span>
                    </div>
                  </>
                )}
                {platformSafeGuide === 'livestream_60' && (
                  <>
                    <div className="absolute inset-[11%] rounded-2xl border-2 border-dashed border-emerald-400/95 bg-emerald-400/5">
                      <span className="absolute left-1/2 top-2 -translate-x-1/2 whitespace-nowrap rounded bg-emerald-600/95 px-2 py-0.5 text-[10px] font-semibold text-white">
                        中央 ≥60% 透明区
                      </span>
                    </div>
                    <div className="absolute left-2 top-2 rounded border border-[var(--ef-border-strong)] bg-[var(--ef-glass-strong)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--ef-ink)] backdrop-blur-sm">
                      左上贴片位
                    </div>
                    <div className="absolute bottom-2 left-2 right-2 flex justify-center">
                      <span className="rounded border border-[var(--ef-border-strong)] bg-[var(--ef-glass-strong)] px-2 py-0.5 text-[9px] font-medium text-[var(--ef-ink)] backdrop-blur-sm">
                        底部条幅位
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* True Direct On-Canvas Inline Editor Overlay */}
            {inlineEdit && (
              <div
                style={{
                  position: 'absolute',
                  left: Math.max(4, Math.min(artboardWidth - 130, inlineEdit.x)),
                  top: Math.max(4, Math.min(artboardHeight - 50, inlineEdit.y)),
                  width: Math.min(artboardWidth - 16, Math.max(140, inlineEdit.width)),
                  zIndex: 25,
                }}
              >
                <textarea
                  autoFocus
                  rows={inlineEdit.kind === 'text' ? 2 : 1}
                  aria-label="画布内联文字编辑"
                  value={inlineEdit.value}
                  onChange={(event) =>
                    setInlineEdit({ ...inlineEdit, value: event.target.value })
                  }
                  onBlur={commitInlineEdit}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setInlineEdit(null);
                    } else if (
                      event.key === 'Enter' &&
                      (inlineEdit.kind === 'element' || event.metaKey || event.ctrlKey)
                    ) {
                      event.preventDefault();
                      commitInlineEdit();
                    }
                  }}
                  style={{
                    fontSize: `${Math.min(34, inlineEdit.fontSize)}px`,
                    fontFamily: inlineEdit.fontFamily,
                    fontWeight: inlineEdit.fontWeight,
                    textAlign: inlineEdit.align,
                    color: '#FFFFFF',
                  }}
                  className="w-full resize-none rounded-lg border-2 border-[#2563EB] bg-[#111315]/90 px-2 py-1 leading-snug shadow-xl focus:outline-none"
                />
              </div>
            )}
            </div>
          </div>

          {/* Inline Anchored Touch Edit (快捷编辑) Prompt Box */}
          {touchEditOpen && (
            <form
              data-testid="lovart-touch-edit-box"
              onSubmit={(event) => {
                event.preventDefault();
                handleTouchEditSubmit();
              }}
              className="absolute bottom-16 left-1/2 z-30 w-[min(460px,calc(100%-2rem))] -translate-x-1/2 rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-2.5 shadow-[var(--ef-shadow-float)]"
            >
              <div className="flex items-center gap-2">
                <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-[var(--ef-accent-tint)] px-2 text-[11px] font-semibold text-[var(--ef-accent)]">
                  <Sparkles className="h-3 w-3" />
                  RK
                </span>
                <input
                  type="text"
                  value={touchEditPrompt}
                  onChange={(event) => setTouchEditPrompt(event.target.value)}
                  placeholder="描述你想要的编辑…"
                  className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:outline-none"
                />
                <button
                  type="submit"
                  className="shrink-0 rounded-xl bg-[var(--ef-primary)] px-3 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                >
                  生成
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {(['2x2 细节图', '纯净白底', '接触阴影'] as const).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handleTouchEditSubmit(chip)}
                    className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </form>
          )}

          {/* Bottom-Right Canvas BG Swatches (#F5F5F5..#161616) + Zoom Cluster */}
          <div className="pointer-events-none absolute bottom-3 right-3 z-20 flex flex-wrap items-center justify-end gap-2">
            <FloatingActionPill
              testId="studio-canvas-bg-swatches"
              ariaLabel="画布缩放与背景色板"
              nowrap
              className="pointer-events-auto gap-1 px-2.5 py-1 shadow-[var(--ef-shadow-float)]"
            >
              <button
                type="button"
                onClick={() =>
                  setManualZoom(Math.max(0.45, Number((stageZoom - 0.12).toFixed(2))))
                }
                aria-label="缩小画布"
                className="rounded-full p-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setManualZoom(null)}
                title="自适应缩放"
                className="min-w-[38px] rounded-full px-1 py-0.5 text-center font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
              >
                {Math.round(stageZoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() =>
                  setManualZoom(Math.min(1.75, Number((stageZoom + 0.12).toFixed(2))))
                }
                aria-label="放大画布"
                className="rounded-full p-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <FloatingPillDivider />
              <div
                role="group"
                aria-label="画布背景色板"
                className="flex items-center gap-1 px-0.5"
              >
                {LOVART_CANVAS_BG_SWATCHES.map((sw) => {
                  const active =
                    (canvasViewportBg || '#F5F5F5').toUpperCase() === sw.hex;
                  return (
                    <button
                      key={sw.hex}
                      type="button"
                      data-testid={`studio-bg-swatch-${sw.hex.slice(1)}`}
                      aria-label={sw.label}
                      aria-pressed={active}
                      title={sw.label}
                      onClick={() => onChangeCanvasViewportBg?.(sw.hex)}
                      className={`h-4 w-4 rounded-full border transition-transform ${
                        active
                          ? 'scale-110 border-[#2563EB] ring-2 ring-[#2563EB]/30'
                          : 'border-[var(--ef-border-strong)] hover:scale-105'
                      }`}
                      style={{ backgroundColor: sw.hex }}
                    />
                  );
                })}
              </div>
            </FloatingActionPill>
          </div>
        </div>

        {/* Bottom Lovart Floating Mode Pill */}
        <div className="flex w-full max-w-full shrink-0 justify-center">
          <FloatingActionPill
            ariaLabel="画布模式与安全区控制"
            nowrap
            className="px-2.5 py-1"
          >
            <button
              type="button"
              disabled={historyPast.length === 0}
              onClick={handleUndo}
              title="撤销 (⌘Z)"
              aria-label="撤销"
              className="rounded-full p-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={historyFuture.length === 0}
              onClick={handleRedo}
              title="重做 (⌘⇧Z)"
              aria-label="重做"
              className="rounded-full p-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
            <FloatingPillDivider />
            <button
              type="button"
              onClick={() => addTextLayer()}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
            >
              <Type className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
              文字
            </button>
            <button
              type="button"
              onClick={() =>
                addElement(
                  DESIGN_ELEMENT_PRESETS[0].build(
                    artboardWidth,
                    artboardHeight,
                    accentColor
                  )
                )
              }
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
            >
              <Shapes className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
              角标
            </button>
            {(selectedText ||
              (selectedElement &&
                selectedElement.kind !== 'sticker' &&
                selectedElement.shape_variant !== 'gradient_bar' &&
                selectedElement.shape_variant !== 'line')) && (
              <button
                type="button"
                onClick={() => {
                  if (selectedText) startInlineTextEdit(selectedText);
                  else if (selectedElement) startInlineElementEdit(selectedElement);
                }}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
              >
                改字
              </button>
            )}
            <span className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--ef-border)]" aria-hidden="true" />
            <label className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]">
              <ShieldCheck className="h-3 w-3" />
              <select
                aria-label="多平台安全区参考线"
                value={platformSafeGuide}
                onChange={(event) =>
                  setPlatformSafeGuide(event.target.value as PlatformSafeGuide)
                }
                className="bg-transparent text-[11px] font-medium text-[var(--ef-ink)] focus:outline-none"
              >
                {PLATFORM_SAFE_GUIDES.map((guide) => (
                  <option key={guide.id} value={guide.id}>
                    {guide.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              aria-pressed={compareOriginal}
              onClick={toggleCompareOriginal}
              className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                compareOriginal
                  ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              {compareOriginal ? '原图' : '对比原图'}
            </button>
          </FloatingActionPill>
        </div>
      </div>

      {/* Zone 3: Right Collapsible 280px 图层 / 历史记录 Drawer */}
      {!rightDrawerOpen ? (
        <div className="flex shrink-0 items-start justify-end lg:pt-1">
          <button
            type="button"
            data-testid="studio-right-drawer-toggle"
            onClick={() => setRightDrawerOpen(true)}
            className="ef-glass-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] hover:bg-[var(--ef-surface)]"
          >
            <Layers className="h-3.5 w-3.5" />
            图层 / 历史记录
          </button>
        </div>
      ) : (
      <div
        data-testid="studio-right-drawer"
        className="flex w-full shrink-0 flex-col justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3.5 shadow-[var(--ef-shadow-card)] lg:w-[280px] lg:max-h-[calc(100vh-110px)]"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--ef-border)] pb-2">
          <div className="flex items-center gap-1 rounded-lg bg-[var(--ef-surface-subtle)] p-0.5 text-[11px]">
            <button
              type="button"
              data-testid="studio-right-tab-layers"
              aria-pressed={rightDrawerTab === 'layers'}
              onClick={() => setRightDrawerTab('layers')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition-colors ${
                rightDrawerTab === 'layers'
                  ? 'bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-sm'
                  : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
              }`}
            >
              图层
            </button>
            <button
              type="button"
              data-testid="studio-right-tab-history"
              aria-pressed={rightDrawerTab === 'history'}
              onClick={() => setRightDrawerTab('history')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition-colors ${
                rightDrawerTab === 'history'
                  ? 'bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-sm'
                  : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
              }`}
            >
              历史记录
            </button>
          </div>
          <button
            type="button"
            data-testid="studio-right-drawer-toggle"
            aria-label="收起右侧抽屉"
            onClick={() => setRightDrawerOpen(false)}
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto pr-0.5">
          {rightDrawerTab === 'history' ? (
            <div data-testid="studio-history-panel" className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ef-ink-secondary)]">
                  <span>直修校验历史</span>
                  <span className="font-mono-tabular text-[10px]">{polishHistory.length}</span>
                </div>
                {polishHistory.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[var(--ef-border)] p-3 text-center text-[11px] text-[var(--ef-ink-muted)]">
                    暂无直修记录
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {polishHistory.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between font-medium text-[var(--ef-ink)]">
                          <span>{item.label}</span>
                          <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                            {item.timestamp}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          #{item.sha256.slice(0, 8)} · {item.engine_used}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5 border-t border-[var(--ef-border)] pt-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ef-ink-secondary)]">
                  <span>图层快照栈</span>
                  <span className="font-mono-tabular text-[10px]">
                    {historyPast.length} 步
                  </span>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={historyPast.length === 0}
                    onClick={handleUndo}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] font-medium text-[var(--ef-ink)] disabled:opacity-40"
                  >
                    <Undo2 className="h-3 w-3" />
                    撤销上一步
                  </button>
                  <button
                    type="button"
                    disabled={historyFuture.length === 0}
                    onClick={handleRedo}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] font-medium text-[var(--ef-ink)] disabled:opacity-40"
                  >
                    <Redo2 className="h-3 w-3" />
                    重做
                  </button>
                </div>
                {historyPast.slice(-6).reverse().map((snap, idx) => (
                  <div
                    key={`snap-${idx}`}
                    className="flex items-center justify-between rounded-lg border border-[var(--ef-border)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink-secondary)]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <History className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                      快照 #{historyPast.length - idx}
                    </span>
                    <span className="font-mono-tabular text-[10px]">
                      {snap.layers.length} 文 / {snap.elements.length} 素
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
          <>
          {/* Compact Lovart Layer Stack List inside Right 图层 Drawer */}
          <div className="space-y-1.5">
            {elements.map((el) => {
              const isSel = selection?.kind === 'element' && selection.id === el.id;
              return (
                <div
                  key={el.id}
                  className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[11px] transition-colors ${
                    isSel
                      ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-ink)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelection({ kind: 'element', id: el.id })}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium"
                  >
                    <Shapes className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-secondary)]" />
                    <span className="truncate">{el.text || el.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={el.visible ? '隐藏元素图层' : '显示元素图层'}
                    onClick={() => patchElement(el.id, { visible: !el.visible }, true)}
                    className="rounded p-0.5 hover:bg-black/10"
                  >
                    {el.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3 opacity-50" />}
                  </button>
                  <button
                    type="button"
                    aria-label={el.locked ? '解锁元素图层' : '锁定元素图层'}
                    onClick={() => patchElement(el.id, { locked: !el.locked }, true)}
                    className="rounded p-0.5 hover:bg-black/10"
                  >
                    {el.locked ? <Lock className="h-3 w-3 text-[#2563EB]" /> : <Unlock className="h-3 w-3 opacity-60" />}
                  </button>
                </div>
              );
            })}
            {layers.map((layer) => {
              const isSel = selection?.kind === 'text' && selection.id === layer.id;
              return (
                <div
                  key={layer.id}
                  className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[11px] transition-colors ${
                    isSel
                      ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-ink)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelection({ kind: 'text', id: layer.id })}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium"
                  >
                    <Type className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-secondary)]" />
                    <span className="truncate">{layer.text || '空文字层'}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={layer.visible === false ? '显示文字图层' : '隐藏文字图层'}
                    onClick={() => patchLayer(layer.id, { visible: layer.visible === false }, true)}
                    className="rounded p-0.5 hover:bg-black/10"
                  >
                    {layer.visible === false ? <EyeOff className="h-3 w-3 opacity-50" /> : <Eye className="h-3 w-3" />}
                  </button>
                  <button
                    type="button"
                    aria-label={layer.locked ? '解锁文字图层' : '锁定文字图层'}
                    onClick={() => patchLayer(layer.id, { locked: !layer.locked }, true)}
                    className="rounded p-0.5 hover:bg-black/10"
                  >
                    {layer.locked ? <Lock className="h-3 w-3 text-[#2563EB]" /> : <Unlock className="h-3 w-3 opacity-60" />}
                  </button>
                </div>
              );
            })}
            <div className="flex items-center justify-between rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink-secondary)]">
              <span className="truncate font-medium">纯净背景底板</span>
              <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                {artboardWidth}×{artboardHeight}
              </span>
            </div>
          </div>

          {/* Header & Quick Selection Actions */}
          <div className="flex items-center justify-between gap-2 border-y border-[var(--ef-border)] py-2">
            <span className="truncate text-xs font-semibold text-[var(--ef-ink)]">
              {selectedText
                ? '文字属性'
                : selectedElement
                ? selectedElement.name
                : '属性'}
            </span>
            {(selectedText || selectedElement) && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={duplicateSelected}
                  title="复制 (⌘D)"
                  className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={deleteSelected}
                  disabled={
                    selectedText ? selectedText.locked : selectedElement?.locked
                  }
                  title="删除 (Delete)"
                  className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1 text-[var(--ef-ink-muted)] hover:border-[#DC2626]/30 hover:bg-[#DC2626]/10 hover:text-[#DC2626] disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* TEXT INSPECTOR */}
          {selectedText && (
            <div className="space-y-3">
              <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                文本内容
                <textarea
                  rows={2}
                  value={selectedText.text}
                  onChange={(event) =>
                    patchLayer(selectedText.id, { text: event.target.value })
                  }
                  onBlur={commitTextInput}
                  className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  字体
                  <select
                    value={
                      selectedText.font_family || STUDIO_FONT_FAMILIES[0].value
                    }
                    onChange={(event) =>
                      patchLayer(
                        selectedText.id,
                        { font_family: event.target.value },
                        true
                      )
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
                  >
                    {STUDIO_FONT_FAMILIES.map((f) => (
                      <option key={f.label} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="text-[11px] text-[var(--ef-ink-secondary)]">
                  字重与对齐
                  <div className="mt-1 flex gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        patchLayer(
                          selectedText.id,
                          {
                            font_weight:
                              selectedText.font_weight >= 700 ? 400 : 800,
                          },
                          true
                        )
                      }
                      title="加粗"
                      className={`flex-1 rounded-lg border py-1.5 transition-colors ${
                        selectedText.font_weight >= 700
                          ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                      }`}
                    >
                      <Bold className="mx-auto h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patchLayer(
                          selectedText.id,
                          { italic: !selectedText.italic },
                          true
                        )
                      }
                      title="斜体"
                      className={`flex-1 rounded-lg border py-1.5 transition-colors ${
                        selectedText.italic
                          ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                      }`}
                    >
                      <Italic className="mx-auto h-3.5 w-3.5" />
                    </button>
                    {(['left', 'center', 'right'] as const).map((align) => {
                      const Icon = alignIcon[align];
                      return (
                        <button
                          key={align}
                          type="button"
                          onClick={() =>
                            patchLayer(selectedText.id, { align }, true)
                          }
                          title={`对齐：${align}`}
                          className={`flex-1 rounded-lg border py-1.5 transition-colors ${
                            selectedText.align === align
                              ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                              : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                          }`}
                        >
                          <Icon className="mx-auto h-3.5 w-3.5" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                  字号 {selectedText.font_size}px
                  <input
                    type="range"
                    min={12}
                    max={84}
                    value={selectedText.font_size}
                    onChange={(event) =>
                      patchLayer(selectedText.id, {
                        font_size: Number(event.target.value),
                      })
                    }
                    onMouseUp={commitTextInput}
                    onTouchEnd={commitTextInput}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    字色
                    <input
                      type="color"
                      value={selectedText.fill || '#FFFFFF'}
                      onChange={(event) =>
                        patchLayer(
                          selectedText.id,
                          { fill: event.target.value },
                          true
                        )
                      }
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    描边
                    <input
                      type="color"
                      value={selectedText.stroke || '#111315'}
                      onChange={(event) =>
                        patchLayer(
                          selectedText.id,
                          {
                            stroke: event.target.value,
                            stroke_width: Math.max(
                              1,
                              selectedText.stroke_width || 2
                            ),
                          },
                          true
                        )
                      }
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                    />
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                  描边 {selectedText.stroke_width || 0}px
                  <input
                    type="range"
                    min={0}
                    max={8}
                    step={0.5}
                    value={selectedText.stroke_width || 0}
                    onChange={(event) =>
                      patchLayer(selectedText.id, {
                        stroke: selectedText.stroke || '#111315',
                        stroke_width: Number(event.target.value),
                      })
                    }
                    onMouseUp={commitTextInput}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
                <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                  投影 {selectedText.shadow_blur || 0}
                  <input
                    type="range"
                    min={0}
                    max={20}
                    value={selectedText.shadow_blur || 0}
                    onChange={(event) =>
                      patchLayer(selectedText.id, {
                        shadow_color: 'rgba(0,0,0,0.65)',
                        shadow_blur: Number(event.target.value),
                      })
                    }
                    onMouseUp={commitTextInput}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
              </div>

              {/* Background Pill / Smart Base-Image Text Cover */}
              <div className="space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-[var(--ef-ink)]">
                    底色胶囊
                  </span>
                  {selectedText.background_fill && (
                    <button
                      type="button"
                      onClick={() =>
                        patchLayer(
                          selectedText.id,
                          { background_fill: '' },
                          true
                        )
                      }
                      className="text-[10px] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                    >
                      清除
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    value={selectedText.background_fill || '#111315'}
                    onChange={(event) =>
                      patchLayer(
                        selectedText.id,
                        {
                          background_fill: event.target.value,
                          background_radius:
                            selectedText.background_radius ?? 8,
                        },
                        true
                      )
                    }
                    className="h-7 w-9 shrink-0 cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const sampled = sampleEdgeColor(
                        imageElement,
                        artboardWidth,
                        artboardHeight,
                        imageWidth,
                        imageHeight,
                        {
                          x: selectedText.x,
                          y: selectedText.y,
                          w: selectedText.width,
                          h: Math.max(24, selectedText.font_size * 1.4),
                        }
                      );
                      patchLayer(
                        selectedText.id,
                        {
                          background_fill: sampled,
                          background_radius: 6,
                          background_padding: 6,
                        },
                        true
                      );
                    }}
                    className="flex-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                  >
                    采色遮原字
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onSubmitInpaintMask(
                        buildRectMaskDataUrl(artboardWidth, artboardHeight, {
                          x: selectedText.x,
                          y: selectedText.y,
                          w: selectedText.width,
                          h: Math.max(28, selectedText.font_size * 1.5),
                        }),
                        '抹除选中区域的底图原文字，无缝修复背景'
                      )
                    }
                    title="AI 局部重绘抹除原字"
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                  >
                    AI抹字
                  </button>
                </div>
              </div>

              {/* Quiet Monochrome DE / JP / RU Copy Expansion Check Meter */}
              {(() => {
                const meter = evaluateCopyExpansion(
                  selectedText,
                  box.width,
                  copyCheckLocale
                );
                const dotColor = meter.overflowRisk
                  ? '#DC2626'
                  : meter.warningRisk
                  ? '#2563EB'
                  : '#16A34A';
                const handleAutoFitCopy = () => {
                  const maxSafeWidth = Math.max(
                    120,
                    Math.min(artboardWidth - selectedText.x - 16, box.width)
                  );
                  const nextFontSize = meter.overflowRisk
                    ? Math.max(14, Math.round(selectedText.font_size * 0.85))
                    : selectedText.font_size;
                  patchLayer(
                    selectedText.id,
                    { width: maxSafeWidth, font_size: nextFontSize },
                    true
                  );
                };
                return (
                  <div
                    data-testid="copy-expansion-check-meter"
                    className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ef-ink)]">
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: dotColor }}
                        />
                        {copyCheckLocale.toUpperCase()} 长度校验 ·{' '}
                        {meter.overflowRisk
                          ? '溢出预警'
                          : meter.warningRisk
                          ? '接近上限'
                          : '正常'}
                      </span>
                      <span
                        data-testid="copy-expansion-pct"
                        className="font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]"
                      >
                        +{meter.expansionPct}% · {meter.utilizationPct}%
                      </span>
                    </div>

                    <div
                      role="group"
                      aria-label="本地化膨胀校验语种"
                      className="grid grid-cols-3 gap-1"
                    >
                      {(
                        [
                          { id: 'de' as const, label: 'DE +25%' },
                          { id: 'ru' as const, label: 'RU +25%' },
                          { id: 'ja' as const, label: 'JP' },
                        ] as const
                      ).map((loc) => {
                        const active = copyCheckLocale === loc.id;
                        return (
                          <button
                            key={loc.id}
                            type="button"
                            aria-pressed={active}
                            data-testid={`copy-check-locale-${loc.id}`}
                            onClick={() => setCopyCheckLocale(loc.id)}
                            className={`rounded-lg border py-1 font-mono-tabular text-[10px] font-semibold transition-colors ${
                              active
                                ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                            }`}
                          >
                            {loc.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--ef-surface)]">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(4, meter.utilizationPct))}%`,
                          backgroundColor: dotColor,
                        }}
                      />
                    </div>

                    {(meter.overflowRisk || meter.warningRisk) && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[10px] text-[var(--ef-ink-secondary)]">
                          {meter.summary}
                        </span>
                        <button
                          type="button"
                          data-testid="copy-expansion-autofit-btn"
                          onClick={handleAutoFitCopy}
                          className="shrink-0 rounded-md bg-[var(--ef-primary)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                        >
                          一键适配
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Quick Natural Command */}
              <div className="flex gap-1.5">
                <input
                  value={quickCommand}
                  onChange={(event) => setQuickCommand(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && quickCommand.trim()) {
                      const result = applyQuickTextCommand(
                        selectedText,
                        quickCommand
                      );
                      if (result) {
                        patchLayer(selectedText.id, result, true);
                        setQuickCommand('');
                      }
                    }
                  }}
                  placeholder="输入指令..."
                  className="min-w-0 flex-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const result = applyQuickTextCommand(
                      selectedText,
                      quickCommand
                    );
                    if (result) {
                      patchLayer(selectedText.id, result, true);
                      setQuickCommand('');
                    }
                  }}
                  className="rounded-lg bg-[var(--ef-primary)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                >
                  应用
                </button>
              </div>
            </div>
          )}

          {/* DESIGN ELEMENT INSPECTOR */}
          {selectedElement && (
            <div className="space-y-3">
              {(selectedElement.kind === 'badge' ||
                selectedElement.kind === 'callout' ||
                selectedElement.kind === 'price_tag' ||
                selectedElement.shape_variant === 'starburst' ||
                selectedElement.shape_variant === 'circle' ||
                selectedElement.shape_variant === 'rect' ||
                selectedElement.shape_variant === 'pill') && (
                <label className="block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  {selectedElement.kind === 'price_tag' ? '现价' : '元素文案'}
                  <input
                    type="text"
                    value={selectedElement.text || ''}
                    onChange={(event) =>
                      patchElement(selectedElement.id, {
                        text: event.target.value,
                      })
                    }
                    onBlur={commitElementInput}
                    className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
                  />
                </label>
              )}

              {selectedElement.kind === 'price_tag' && (
                <div className="grid grid-cols-3 gap-1.5">
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    货币
                    <input
                      type="text"
                      value={selectedElement.currency ?? '¥'}
                      onChange={(event) =>
                        patchElement(
                          selectedElement.id,
                          { currency: event.target.value },
                          true
                        )
                      }
                      className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)]"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    原价
                    <input
                      type="text"
                      value={selectedElement.original_price || ''}
                      onChange={(event) =>
                        patchElement(selectedElement.id, {
                          original_price: event.target.value,
                        })
                      }
                      onBlur={commitElementInput}
                      className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)]"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    顶标
                    <input
                      type="text"
                      value={selectedElement.sub_text || ''}
                      onChange={(event) =>
                        patchElement(selectedElement.id, {
                          sub_text: event.target.value,
                        })
                      }
                      onBlur={commitElementInput}
                      className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)]"
                    />
                  </label>
                </div>
              )}

              {selectedElement.kind === 'callout' && (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      patchElement(
                        selectedElement.id,
                        { callout_direction: 'right' },
                        true
                      )
                    }
                    className={`flex-1 rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                      (selectedElement.callout_direction || 'right') === 'right'
                        ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    指向右
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchElement(
                        selectedElement.id,
                        { callout_direction: 'left' },
                        true
                      )
                    }
                    className={`flex-1 rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                      selectedElement.callout_direction === 'left'
                        ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    指向左
                  </button>
                </div>
              )}

              {selectedElement.kind !== 'sticker' && (
                <div className="grid grid-cols-3 gap-2">
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    填充
                    <input
                      type="color"
                      value={
                        selectedElement.fill?.startsWith('#')
                          ? selectedElement.fill
                          : '#111315'
                      }
                      onChange={(event) =>
                        patchElement(
                          selectedElement.id,
                          { fill: event.target.value },
                          true
                        )
                      }
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    描边
                    <input
                      type="color"
                      value={
                        selectedElement.stroke?.startsWith('#')
                          ? selectedElement.stroke
                          : '#111315'
                      }
                      onChange={(event) =>
                        patchElement(
                          selectedElement.id,
                          {
                            stroke: event.target.value,
                            stroke_width: Math.max(
                              1,
                              selectedElement.stroke_width || 1.5
                            ),
                          },
                          true
                        )
                      }
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    字色
                    <input
                      type="color"
                      value={selectedElement.text_color || '#FFFFFF'}
                      onChange={(event) =>
                        patchElement(
                          selectedElement.id,
                          { text_color: event.target.value },
                          true
                        )
                      }
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border)] bg-transparent"
                    />
                  </label>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                  不透明度 {Math.round((selectedElement.opacity ?? 1) * 100)}%
                  <input
                    type="range"
                    min={0.15}
                    max={1}
                    step={0.05}
                    value={selectedElement.opacity ?? 1}
                    onChange={(event) =>
                      patchElement(selectedElement.id, {
                        opacity: Number(event.target.value),
                      })
                    }
                    onMouseUp={commitElementInput}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
                {selectedElement.kind !== 'sticker' && (
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    圆角 {selectedElement.corner_radius ?? 12}px
                    <input
                      type="range"
                      min={0}
                      max={32}
                      value={selectedElement.corner_radius ?? 12}
                      onChange={(event) =>
                        patchElement(selectedElement.id, {
                          corner_radius: Number(event.target.value),
                        })
                      }
                      onMouseUp={commitElementInput}
                      className="mt-1 w-full accent-[var(--ef-primary)]"
                    />
                  </label>
                )}
              </div>

              {selectedElement.kind !== 'sticker' && (
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  字号 {selectedElement.font_size || 15}px
                  <input
                    type="range"
                    min={10}
                    max={44}
                    value={selectedElement.font_size || 15}
                    onChange={(event) =>
                      patchElement(selectedElement.id, {
                        font_size: Number(event.target.value),
                      })
                    }
                    onMouseUp={commitElementInput}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
              )}

              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => reorderElement(selectedElement.id, 1)}
                  className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
                >
                  上移一层
                </button>
                <button
                  type="button"
                  onClick={() => reorderElement(selectedElement.id, -1)}
                  className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
                >
                  下移一层
                </button>
              </div>
            </div>
          )}

          {/* EMPTY SELECTION STATE */}
          {!selectedText && !selectedElement && (
            <div className="space-y-2.5 rounded-xl border border-dashed border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-4 text-center text-xs text-[var(--ef-ink-muted)]">
              <p className="font-medium text-[var(--ef-ink-secondary)]">
                未选中图层
              </p>
              <div className="flex justify-center gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => addTextLayer()}
                  className="rounded-full bg-[var(--ef-primary)] px-3 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                >
                  + 文字
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLeftTab('elements');
                    setLibraryOpen(true);
                  }}
                  className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                >
                  装饰库
                </button>
              </div>
            </div>
          )}

          {/* Always-Accessible Multi-Layer & Selected-Layer Translation Card */}
          {layers.length > 0 && (
            <div
              data-testid="studio-translation-panel"
              className="space-y-2 border-t border-[var(--ef-border)] pt-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  <Languages className="h-3.5 w-3.5" />
                  文字翻译
                </span>
                {selectedText ? (
                  <div
                    role="group"
                    aria-label="翻译范围"
                    className="inline-flex items-center rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5 text-[10px]"
                  >
                    <button
                      type="button"
                      data-testid="translate-scope-all"
                      aria-pressed={translateScope === 'all'}
                      onClick={() => setTranslateScope('all')}
                      className={`rounded-md px-1.5 py-0.5 font-medium transition-colors ${
                        translateScope === 'all'
                          ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                      }`}
                    >
                      全部 ({visibleTranslatableLayers.length})
                    </button>
                    <button
                      type="button"
                      data-testid="translate-scope-selected"
                      aria-pressed={translateScope === 'selected'}
                      onClick={() => setTranslateScope('selected')}
                      className={`rounded-md px-1.5 py-0.5 font-medium transition-colors ${
                        translateScope === 'selected'
                          ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                      }`}
                    >
                      仅当前层
                    </button>
                  </div>
                ) : (
                  <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    全部 {visibleTranslatableLayers.length} 层
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-1">
                {LOCALES.map((item) => (
                  <button
                    key={item.lang}
                    type="button"
                    data-testid={`studio-translate-${item.lang}-btn`}
                    disabled={translating || visibleTranslatableLayers.length === 0}
                    onClick={() => void translateTextLayers(item.lang)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] disabled:opacity-45"
                  >
                    {translating ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : null}
                    {item.label}
                  </button>
                ))}
              </div>

              {translateFeedback && (
                <div
                  role="status"
                  data-testid="studio-translate-feedback"
                  className="flex items-start gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[10px] leading-relaxed text-[var(--ef-ink-secondary)]"
                >
                  <span
                    className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        translateFeedback.type === 'info'
                          ? 'var(--ef-verified)'
                          : translateFeedback.type === 'warning'
                            ? 'var(--ef-accent)'
                            : 'var(--ef-blocked)',
                    }}
                  />
                  <span>{translateFeedback.text}</span>
                </div>
              )}
            </div>
          )}
          </>
          )}
        </div>

        {/* Fixed Bottom Export Bar */}
        <div className="grid grid-cols-2 gap-2 border-t border-[var(--ef-border)] pt-3">
          <button
            type="button"
            onClick={onExportZip}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
          >
            <Download className="h-3.5 w-3.5" />
            审校包
          </button>
          <button
            type="button"
            disabled={exporting || exportBlocked}
            onClick={() => void handleExportPng()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-2.5 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? '导出中…' : '导出 2x PNG'}
          </button>
        </div>
      </div>
      )}

      {/* LibTV Interactive Draggable Grid-Slice Modal */}
      {onSliceGrid && (
        <GridSliceModal
          open={gridSliceModalOpen}
          imageUrl={resolvedSliceImageUrl}
          imageWidth={imageElement.naturalWidth}
          imageHeight={imageElement.naturalHeight}
          busy={Boolean(slicingGrid)}
          onClose={() => setGridSliceModalOpen(false)}
          onConfirmSlice={async (rows, cols, rowSplits, colSplits, autoTrim) => {
            await handleSliceGrid(rows, cols, {
              row_splits: rowSplits,
              col_splits: colSplits,
              auto_trim_borders: autoTrim,
            });
          }}
        />
      )}

      {/* Lovart Physical Mockup Modal */}
      <PhysicalMockupModal
        open={mockupModalOpen}
        imageElement={imageElement}
        productName={productName}
        onClose={() => setMockupModalOpen(false)}
        onSaveMockupPng={onPersistPng}
        onNotify={onNotify}
      />
    </div>
  );
}
