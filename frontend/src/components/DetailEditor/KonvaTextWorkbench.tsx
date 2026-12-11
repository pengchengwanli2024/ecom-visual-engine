import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  Copy,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Grid2X2,
  Grid3X3,
  ImagePlus,
  Italic,
  Languages,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  MoreHorizontal,
  Move,
  Palette,
  Plus,
  Redo2,
  RotateCcw,
  ScanText,
  Shapes,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Unlock,
  WandSparkles,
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
  EditableTextLayer,
  ImageTransform,
} from '../../types/workbench';
import { fitArtboardSize, requestedArtboardSize } from '../../utils/artboard';
import { applyQuickTextCommand } from '../../utils/textEditRules';
import { DesignElementNode } from './DesignElementNode';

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
  | 'livestream_60';

const PLATFORM_SAFE_GUIDES: Array<{
  id: PlatformSafeGuide;
  label: string;
  hint: string;
}> = [
  { id: 'off', label: '安全区: 关', hint: '关闭多平台避让参考线' },
  {
    id: 'ozon_3_4',
    label: 'Ozon 3:4 规范框',
    hint: '四边 8% 呼吸留白 · 主体居中防裁切',
  },
  {
    id: 'xhs_social',
    label: '小红书 / 社媒避让区',
    hint: '避让底部 15% 栏位与右侧 14% 互动图标',
  },
  {
    id: 'amazon_white',
    label: 'Amazon 85% 占比框',
    hint: '商品主体建议占满内框 85% 且四周净白',
  },
  {
    id: 'livestream_60',
    label: '直播 ≥60% 透明中心',
    hint: '中央 60% 区域严禁放贴片，仅放四周边框条幅',
  },
];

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
  layoutSchema?: KonvaSchema | null;
  onDraftChange?: () => void;
  exportBlocked?: boolean;
  onSubmitInpaintMask: (maskDataUrl: string, instruction?: string) => void;
  onTranslate: (
    lang: Locale,
    title: string,
    sub: string
  ) => Promise<{ title: string; sub: string }>;
  onCopyCommit: (title: string, sub: string) => void;
  onTextLayersCommit?: (layers: EditableTextLayer[]) => void;
  onDesignElementsCommit?: (elements: DesignElement[]) => void;
  onImageTransformCommit?: (transform: ImageTransform) => void;
  onUploadSticker?: (dataUrl: string) => Promise<string | null>;
  onOutpaint?: (
    aspectRatio: '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
  ) => void;
  onSliceGrid?: (rows: 2 | 3 | 4, cols: 2 | 3 | 4) => Promise<void>;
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
  layoutSchema,
  onDraftChange,
  exportBlocked,
  onSubmitInpaintMask,
  onTranslate,
  onCopyCommit,
  onTextLayersCommit,
  onDesignElementsCommit,
  onImageTransformCommit,
  onUploadSticker,
  onOutpaint,
  onSliceGrid,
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
  const stickerInputRef = useRef<HTMLInputElement | null>(null);
  const textInputChanged = useRef(false);
  const elementInputChanged = useRef(false);
  const imageInputChanged = useRef(false);

  const [leftTab, setLeftTab] = useState<LeftPanelTab>('elements');
  const [libraryOpen, setLibraryOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 1024
  );
  const [brushMode, setBrushMode] = useState<'inpaint' | 'replace-text'>('replace-text');
  const [inpaintInstruction, setInpaintInstruction] = useState(
    '抹除原图文字并无缝补全背景纹理'
  );
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [brushSize, setBrushSize] = useState(26);

  const [layers, setLayers] = useState<EditableTextLayer[]>([]);
  const [elements, setElements] = useState<DesignElement[]>([]);
  const [selection, setSelection] = useState<{
    kind: SelectedKind;
    id: string;
  } | null>({ kind: 'text', id: 'title' });
  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null);

  const [historyPast, setHistoryPast] = useState<HistoryEntry[]>([]);
  const [historyFuture, setHistoryFuture] = useState<HistoryEntry[]>([]);
  const [stageZoom, setStageZoom] = useState(1);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [showSafeGuide, setShowSafeGuide] = useState(false);
  const [platformSafeGuide, setPlatformSafeGuide] =
    useState<PlatformSafeGuide>('off');
  const [floatingMoreOpen, setFloatingMoreOpen] = useState(false);

  const [quickCommand, setQuickCommand] = useState('');
  const [translating, setTranslating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrWarning, setOcrWarning] = useState('');
  const [uploadingSticker, setUploadingSticker] = useState(false);
  const [slicingGrid, setSlicingGrid] = useState<'2x2' | '3x3' | null>(null);

  const handleSliceGrid = async (rows: 2 | 3 | 4, cols: 2 | 3 | 4) => {
    if (!onSliceGrid || slicingGrid) return;
    const key: '2x2' | '3x3' = rows === 2 && cols === 2 ? '2x2' : '3x3';
    setSlicingGrid(key);
    try {
      await onSliceGrid(rows, cols);
    } finally {
      setSlicingGrid(null);
      setFloatingMoreOpen(false);
    }
  };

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
    artboardWidth / imageElement.naturalWidth,
    artboardHeight / imageElement.naturalHeight
  );
  const imageWidth = imageElement.naturalWidth * imageScale;
  const imageHeight = imageElement.naturalHeight * imageScale;
  const scaleX = artboardWidth / 640;
  const scaleY = artboardHeight / 640;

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
    image.cache();
    image.getLayer()?.batchDraw();
  }, [imageElement, imageTransform, imageWidth, imageHeight, compareOriginal]);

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
        text: '双击直接编辑文字',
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

  // Handle Copilot-dispatched live studio actions
  useEffect(() => {
    if (!externalAction) return;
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
    onExternalActionHandled?.();
  }, [
    accentColor,
    addElement,
    addTextLayer,
    artboardHeight,
    artboardWidth,
    box,
    commitElements,
    commitLayers,
    elements,
    externalAction,
    layers,
    onExternalActionHandled,
    primaryColor,
  ]);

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
      if (!result) return;
      const existing = new Set(
        layers.map((layer) => layer.text.trim()).filter(Boolean)
      );
      const recognized = result.lines
        .filter((line) => line.text.trim() && !existing.has(line.text.trim()))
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
        setOcrWarning(
          result.warning ||
            '未识别到新的底图文字（可使用「文字样式」直接叠加新文字，或切到「擦除重绘」涂抹原图文字）'
        );
        return;
      }
      commitLayers([...layers, ...recognized]);
      setSelection({ kind: 'text', id: recognized[0].id });
      setOcrWarning(
        `已识别 ${recognized.length} 行文字并自动采样底色遮盖原字，双击即可直接修改！${
          result.warning ? ` · ${result.warning}` : ''
        }`
      );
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

  const translateTextLayers = async (lang: Locale) => {
    const title = layers.find((layer) => layer.role === 'title')?.text || '';
    const sub = layers.find((layer) => layer.role === 'subtitle')?.text || '';
    setTranslating(true);
    try {
      const result = await onTranslate(lang, title, sub);
      const next = layers.map((layer) =>
        layer.role === 'title'
          ? { ...layer, text: result.title }
          : layer.role === 'subtitle'
          ? { ...layer, text: result.sub }
          : layer
      );
      commitLayers(next);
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

  const leftTools: Array<{
    id: LeftPanelTab;
    label: string;
    icon: typeof Shapes;
  }> = [
    { id: 'elements', label: '元素装饰', icon: Shapes },
    { id: 'text', label: '文字样式', icon: Type },
    { id: 'layers', label: '图层', icon: Layers },
    { id: 'image', label: '底图调色', icon: Move },
    { id: 'inpaint', label: '擦除重绘', icon: Eraser },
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
    { id: 'badge', title: '电商促销角标' },
    { id: 'price_tag', title: '价格标签卡' },
    { id: 'callout', title: '卖点指引线' },
    { id: 'shape', title: '装饰底条与图形' },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:items-stretch">
      {/* Zone 1: Lovart-Style Left Tool Rail + Collapsible Creative Asset Drawer */}
      <div className="flex shrink-0 flex-col gap-2 lg:flex-row">
        {/* Icon Rail */}
        <div className="flex flex-row gap-1 overflow-x-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-1.5 shadow-[var(--ef-shadow-sm)] lg:w-[60px] lg:flex-col">
          {leftTools.map((tool) => {
            const Icon = tool.icon;
            const active = leftTab === tool.id && libraryOpen;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => handleSelectLeftTool(tool.id)}
                className={`flex shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-2.5 py-2 text-[10px] font-medium transition-colors lg:px-1 ${
                  active
                    ? 'bg-[#E5A93C] text-[#111827] shadow-xs'
                    : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="whitespace-nowrap">{tool.label}</span>
              </button>
            );
          })}
        </div>

        {/* Contextual Left Asset / Tool Drawer */}
        {libraryOpen && (
          <div className="flex max-h-[340px] flex-col gap-3 overflow-y-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 shadow-[var(--ef-shadow-sm)] lg:max-h-[calc(100vh-146px)] lg:w-[232px]">
            {leftTab === 'elements' && (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--ef-ink)]">
                    元素与装饰库
                  </span>
                  <span className="text-[10px] text-[var(--ef-ink-muted)]">
                    点击即添加
                  </span>
                </div>

                {/* Brand Logo & Custom Sticker Upload */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={uploadingSticker}
                    onClick={() => stickerInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-2 py-2 text-[11px] font-medium text-[var(--ef-accent)] hover:bg-[#E5A93C]/20"
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    {uploadingSticker ? '上传中' : '传贴纸'}
                  </button>
                  <button
                    type="button"
                    disabled={!brandLogoUrl}
                    onClick={handleInsertBrandLogo}
                    title={brandLogoUrl ? '插入当前品牌 Logo' : '请先在品牌基因中上传 Logo'}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-2 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)] disabled:opacity-45"
                  >
                    <Palette className="h-3.5 w-3.5 text-[#E5A93C]" />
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
                          className="group flex flex-col items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 text-center transition-all hover:border-[#E5A93C]"
                        >
                          <span
                            className="w-full truncate rounded-md px-1.5 py-1 text-[10px] font-bold shadow-xs"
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
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--ef-ink)]">
                    文字排版与底图识字
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() => addTextLayer()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#111827] hover:bg-[#EEB854]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增可编辑文字层
                  </button>
                  {onDetectText && (
                    <button
                      type="button"
                      disabled={ocrBusy}
                      onClick={() => void detectLayers()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-3 py-2 text-xs font-medium text-[var(--ef-accent)] hover:bg-[#E5A93C]/20 disabled:opacity-50"
                    >
                      <ScanText className="h-3.5 w-3.5" />
                      {ocrBusy ? '正在识别底图文字…' : '识别底图文字并转图层'}
                    </button>
                  )}
                </div>
                {ocrWarning && (
                  <div className="rounded-lg border border-[#E5A93C]/30 bg-[var(--ef-accent-tint)] px-2.5 py-2 text-[10px] leading-relaxed text-[var(--ef-ink-secondary)]">
                    {ocrWarning}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                    一键添加电商文字预设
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
                      className="flex w-full flex-col rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-left transition-colors hover:border-[#E5A93C]"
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
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--ef-ink)]">
                    图层管理 ({layers.length + elements.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowSafeGuide((v) => !v)}
                    className={`rounded-md px-1.5 py-0.5 text-[10px] ${
                      showSafeGuide
                        ? 'bg-[#E5A93C]/20 text-[var(--ef-accent)]'
                        : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    安全区线
                  </button>
                </div>

                {/* Text Layers */}
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                    文字图层 ({layers.length})
                  </div>
                  {layers.map((layer, index) => {
                    const isSel =
                      selection?.kind === 'text' && selection.id === layer.id;
                    return (
                      <div
                        key={layer.id}
                        className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] ${
                          isSel
                            ? 'border-[#E5A93C] bg-[var(--ef-accent-tint)] text-[var(--ef-ink)]'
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
                          <Type className="h-3 w-3 shrink-0 text-[#E5A93C]" />
                          <span className="truncate">
                            {layer.text || '空文字层'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => reorderText(layer.id, -1)}
                          disabled={index === 0}
                          title="下移一层"
                          className="rounded p-0.5 hover:bg-black/10 disabled:opacity-30"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => reorderText(layer.id, 1)}
                          disabled={index === layers.length - 1}
                          title="上移一层"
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
                            <Lock className="h-3 w-3 text-[#E5A93C]" />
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
                    装饰与贴纸 ({elements.length})
                  </div>
                  {elements.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--ef-border-strong)] p-2.5 text-center text-[10px] text-[var(--ef-ink-muted)]">
                      暂无装饰元素，点左侧「元素装饰」一键添加角标、价签或指引线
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
                              ? 'border-[#E5A93C] bg-[var(--ef-accent-tint)] text-[var(--ef-ink)]'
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
                            <Shapes className="h-3 w-3 shrink-0 text-[#38BDF8]" />
                            <span className="truncate">
                              {el.text || el.name}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => reorderElement(el.id, -1)}
                            disabled={index === 0}
                            title="下移一层"
                            className="rounded p-0.5 hover:bg-black/10 disabled:opacity-30"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => reorderElement(el.id, 1)}
                            disabled={index === elements.length - 1}
                            title="上移一层"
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
                              <Lock className="h-3 w-3 text-[#E5A93C]" />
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
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--ef-ink)]">
                    底图构图与调色
                  </span>
                  <button
                    type="button"
                    onClick={() => patchImageTransform(DEFAULT_IMAGE_TRANSFORM, true)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border-strong)] px-2 py-0.5 text-[10px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    复位
                  </button>
                </div>
                <p className="text-[10px] text-[var(--ef-ink-muted)]">
                  在画布上直接拖拽商品底图可调整主体构图位置。
                </p>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      patchImageTransform({ flip_x: !imageTransform.flip_x }, true)
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink)]"
                  >
                    <FlipHorizontal2 className="h-3.5 w-3.5" />
                    水平翻转
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchImageTransform({ flip_y: !imageTransform.flip_y }, true)
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink)]"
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
                      className="mt-1 w-full accent-[#E5A93C]"
                    />
                  </label>
                ))}
                {onOutpaint && (
                  <div className="space-y-1.5 border-t border-[var(--ef-border)] pt-2.5">
                    <div className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                      AI 智能扩图改比例
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {(['1:1', '3:4', '4:3', '16:9', '9:16'] as const).map((ratio) => (
                        <button
                          key={ratio}
                          type="button"
                          onClick={() => onOutpaint(ratio)}
                          className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-1 font-mono-tabular text-[11px] text-[var(--ef-ink)] hover:border-[#E5A93C]"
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
                      分镜拼图确定性切分
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(2, 2)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:border-[#E5A93C] disabled:opacity-45"
                      >
                        {slicingGrid === '2x2' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
                        ) : (
                          <Grid2X2 className="h-3.5 w-3.5 text-[#38BDF8]" />
                        )}
                        {slicingGrid === '2x2' ? '切分中…' : '2×2 切分'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(3, 3)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] py-1.5 text-[11px] font-semibold text-[var(--ef-accent)] hover:bg-[#E5A93C]/20 disabled:opacity-45"
                      >
                        {slicingGrid === '3x3' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Grid3X3 className="h-3.5 w-3.5" />
                        )}
                        {slicingGrid === '3x3' ? '切分中…' : '3×3 切分'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {leftTab === 'inpaint' && (
              <div className="space-y-3">
                <div className="text-xs font-semibold text-[var(--ef-ink)]">
                  画笔擦除与局部重绘
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setBrushMode('replace-text');
                      setInpaintInstruction('抹除原图文字并无缝补全背景纹理');
                    }}
                    className={`rounded-lg py-1.5 text-[11px] font-semibold ${
                      brushMode === 'replace-text'
                        ? 'bg-fuchsia-500 text-white'
                        : 'border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    底图擦字
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBrushMode('inpaint');
                      setInpaintInstruction('移除背景杂物并增强产品金属高光');
                    }}
                    className={`rounded-lg py-1.5 text-[11px] font-semibold ${
                      brushMode === 'inpaint'
                        ? 'bg-rose-500 text-white'
                        : 'border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    局部重绘
                  </button>
                </div>
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  画笔粗细：{brushSize}px
                  <input
                    type="range"
                    min={8}
                    max={72}
                    value={brushSize}
                    onChange={(event) => setBrushSize(Number(event.target.value))}
                    className="mt-1 w-full accent-fuchsia-500"
                  />
                </label>
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  重绘指令
                  <textarea
                    rows={3}
                    value={inpaintInstruction}
                    onChange={(event) => setInpaintInstruction(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                  />
                </label>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setStrokes([])}
                    className="flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-1.5 text-xs text-[var(--ef-ink-secondary)]"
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
                    className="flex-1 rounded-lg bg-fuchsia-600 py-1.5 text-xs font-semibold text-white hover:bg-fuchsia-500 disabled:opacity-45"
                  >
                    提交重绘
                  </button>
                </div>
                <p className="text-[10px] leading-relaxed text-[var(--ef-ink-muted)]">
                  提示：如果只想离线快速遮盖底图原字，可直接在右侧选中文字层点击「智能采样底色遮盖原字」，无需等待 GPU 重绘。
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Zone 2: Center Large Interactive Lovart-Style Canvas */}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {/* Top Floating Micro-Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-1.5 shadow-[var(--ef-shadow-sm)]">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={historyPast.length === 0}
              onClick={handleUndo}
              title="撤销 (⌘Z)"
              aria-label="撤销"
              className="rounded-lg p-1.5 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={historyFuture.length === 0}
              onClick={handleRedo}
              title="重做 (⌘⇧Z)"
              aria-label="重做"
              className="rounded-lg p-1.5 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
            <span className="mx-1 h-4 w-px bg-[var(--ef-border)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => addTextLayer()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[#E5A93C]/20"
            >
              <Type className="h-3.5 w-3.5 text-[#E5A93C]" />
              + 文字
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
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[#E5A93C]/20"
            >
              <Shapes className="h-3.5 w-3.5 text-[#38BDF8]" />
              + 角标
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
                className="inline-flex items-center gap-1 rounded-lg border border-[#E5A93C]/40 bg-[#E5A93C]/15 px-2 py-1 text-[11px] font-semibold text-[var(--ef-ink)] hover:bg-[#E5A93C]/25"
              >
                编辑选中文字
              </button>
            )}
            {onAskCopilot && (
              <button
                type="button"
                onClick={() =>
                  onAskCopilot(
                    '帮我点评当前这张精修主图的构图、文案层级和装饰元素，并给出可直接应用的优化方案'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-2 py-1 text-[11px] font-semibold text-[var(--ef-accent)] hover:bg-[#E5A93C]/20"
              >
                <Sparkles className="h-3.5 w-3.5" />
                AI 排版助手
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <label className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--ef-ink-secondary)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#E5A93C]" />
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
              onClick={() => setCompareOriginal((v) => !v)}
              className={`rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                compareOriginal
                  ? 'bg-[#E5A93C] text-[#111827]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]'
              }`}
            >
              {compareOriginal ? '正在看原图' : '对比原图'}
            </button>
            <span className="h-4 w-px bg-[var(--ef-border)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setStageZoom((z) => Math.max(0.55, Number((z - 0.15).toFixed(2))))}
              aria-label="缩小画布"
              className="rounded-lg p-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setStageZoom(1)}
              className="min-w-[44px] rounded-lg px-1.5 py-0.5 text-center font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
            >
              {Math.round(stageZoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setStageZoom((z) => Math.min(1.75, Number((z + 0.15).toFixed(2))))}
              aria-label="放大画布"
              className="rounded-lg p-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Center Stage Container */}
        <div className="relative flex flex-1 flex-col items-center justify-center gap-2.5 overflow-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
          {/* Lovart-Style Floating Object Contextual Bar (4 High-Frequency Atomic Actions + ... Progressive Disclosure) */}
          <div
            data-testid="lovart-floating-object-bar"
            className="relative z-20 flex flex-wrap items-center justify-center gap-1 rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 shadow-[var(--ef-shadow-float)]"
          >
            <span className="rounded-lg bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ef-ink-muted)]">
              {selectedText
                ? '文字对象'
                : selectedElement
                ? `元素 · ${selectedElement.name}`
                : '底图直操'}
            </span>
            <span className="h-3.5 w-px bg-[var(--ef-border)]" aria-hidden="true" />

            {selectedText ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    startInlineTextEdit(selectedText);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Type className="h-3.5 w-3.5 text-[#E5A93C]" />
                  改文字
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    sampleCoverForSelectedText();
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Palette className="h-3.5 w-3.5 text-emerald-500" />
                  采色遮原字
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    eraseSelectedTextWithAi();
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Eraser className="h-3.5 w-3.5 text-fuchsia-500" />
                  AI 抹字
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    duplicateSelected();
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Copy className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                  复制
                </button>
              </>
            ) : selectedElement ? (
              <>
                {selectedElement.kind !== 'sticker' &&
                selectedElement.shape_variant !== 'gradient_bar' &&
                selectedElement.shape_variant !== 'line' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setFloatingMoreOpen(false);
                      startInlineElementEdit(selectedElement);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Type className="h-3.5 w-3.5 text-[#E5A93C]" />
                    改文案
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setFloatingMoreOpen(false);
                      patchElement(
                        selectedElement.id,
                        { locked: !selectedElement.locked },
                        true
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                  >
                    {selectedElement.locked ? (
                      <Unlock className="h-3.5 w-3.5 text-[#E5A93C]" />
                    ) : (
                      <Lock className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    )}
                    {selectedElement.locked ? '解锁' : '锁定'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    bringSelectedToFront();
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <ArrowUp className="h-3.5 w-3.5 text-[#38BDF8]" />
                  置顶
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    duplicateSelected();
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Copy className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                  复制
                </button>
                <button
                  type="button"
                  disabled={selectedElement.locked}
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    deleteSelected();
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-rose-500 transition-colors hover:bg-rose-500/10 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    setLeftTab('image');
                    setLibraryOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <WandSparkles className="h-3.5 w-3.5 text-[#E5A93C]" />
                  质感调色
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    setLeftTab('inpaint');
                    setLibraryOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Eraser className="h-3.5 w-3.5 text-fuchsia-500" />
                  擦除重绘
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    if (onOutpaint) {
                      onOutpaint('3:4');
                    } else {
                      setLeftTab('image');
                      setLibraryOpen(true);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Maximize2 className="h-3.5 w-3.5 text-[#38BDF8]" />
                  AI 扩图 3:4
                </button>
                <button
                  type="button"
                  disabled={ocrBusy}
                  onClick={() => {
                    setFloatingMoreOpen(false);
                    if (onDetectText) {
                      void detectLayers();
                    } else {
                      setLeftTab('elements');
                      setLibraryOpen(true);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                >
                  <ScanText className="h-3.5 w-3.5 text-emerald-500" />
                  {onDetectText ? (ocrBusy ? '识字中…' : '智能识字') : '促销贴片'}
                </button>
                {onSliceGrid && (
                  <>
                    <span className="h-3.5 w-px bg-[var(--ef-border)]" aria-hidden="true" />
                    <button
                      type="button"
                      data-testid="floating-slice-3x3-btn"
                      disabled={Boolean(slicingGrid)}
                      onClick={() => {
                        setFloatingMoreOpen(false);
                        void handleSliceGrid(3, 3);
                      }}
                      className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                    >
                      {slicingGrid === '3x3' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
                      ) : (
                        <Grid3X3 className="h-3.5 w-3.5 text-[#E5A93C]" />
                      )}
                      {slicingGrid === '3x3' ? '切分中…' : '九宫格切分 3×3'}
                    </button>
                    <button
                      type="button"
                      data-testid="floating-slice-2x2-btn"
                      disabled={Boolean(slicingGrid)}
                      onClick={() => {
                        setFloatingMoreOpen(false);
                        void handleSliceGrid(2, 2);
                      }}
                      className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                    >
                      {slicingGrid === '2x2' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" />
                      ) : (
                        <Grid2X2 className="h-3.5 w-3.5 text-[#38BDF8]" />
                      )}
                      {slicingGrid === '2x2' ? '切分中…' : '四宫格切分 2×2'}
                    </button>
                  </>
                )}
              </>
            )}

            <div className="relative">
              <button
                type="button"
                aria-label="更多对象快捷操作"
                aria-expanded={floatingMoreOpen}
                onClick={() => setFloatingMoreOpen((v) => !v)}
                className={`rounded-xl p-1 text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] ${
                  floatingMoreOpen ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]' : ''
                }`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {floatingMoreOpen && (
                <div
                  data-testid="lovart-floating-more-menu"
                  className="absolute right-0 top-full z-30 mt-1.5 w-48 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-1 shadow-[var(--ef-shadow-float)]"
                >
                  {selectedText ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          bringSelectedToFront();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <ArrowUp className="h-3.5 w-3.5 text-[#38BDF8]" />
                        置顶文字图层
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
                        <AlignCenter className="h-3.5 w-3.5 text-[#E5A93C]" />
                        水平居中对齐
                      </button>
                      <button
                        type="button"
                        disabled={translating}
                        onClick={() => {
                          void translateTextLayers('en');
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                      >
                        <Languages className="h-3.5 w-3.5 text-emerald-500" />
                        一键转译英文版
                      </button>
                      <button
                        type="button"
                        disabled={selectedText.locked}
                        onClick={() => {
                          deleteSelected();
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-rose-500 hover:bg-rose-500/10 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除文字图层
                      </button>
                    </>
                  ) : selectedElement ? (
                    <>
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
                          <Unlock className="h-3.5 w-3.5 text-[#E5A93C]" />
                        ) : (
                          <Lock className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        )}
                        {selectedElement.locked ? '解锁该元素' : '锁定位置与大小'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          patchElement(
                            selectedElement.id,
                            { opacity: (selectedElement.opacity ?? 1) < 0.9 ? 1 : 0.8 },
                            true
                          );
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <Eye className="h-3.5 w-3.5 text-[#38BDF8]" />
                        切换透明度 (80% / 100%)
                      </button>
                      {onAskCopilot && (
                        <button
                          type="button"
                          onClick={() => {
                            onAskCopilot(
                              `请用 /promo-badges 检查我当前选中的「${selectedElement.name}」装饰角标位置与配色，并给出更符合平台规范的调整建议`
                            );
                            setFloatingMoreOpen(false);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[#E5A93C] hover:bg-[var(--ef-surface-subtle)]"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          AI 点评此装饰元素
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      {onAskCopilot && (
                        <button
                          type="button"
                          onClick={() => {
                            onAskCopilot(
                              '请按 Lovart 精修优先规范，诊断当前主图的 AI 质感瑕疵、文字杂影与 4K 超分方案（不破坏主体几何）'
                            );
                            setFloatingMoreOpen(false);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[#E5A93C] hover:bg-[var(--ef-surface-subtle)]"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          AI 质感清洗诊断
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setPlatformSafeGuide('xhs_social');
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-rose-500" />
                        开启小红书安全避让线
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPlatformSafeGuide('livestream_60');
                          setFloatingMoreOpen(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                        开启直播 60% 透明中心框
                      </button>
                    </>
                  )}
                  {onSliceGrid && (
                    <div className="mt-1 space-y-0.5 border-t border-[var(--ef-border)] pt-1">
                      <button
                        type="button"
                        data-testid="more-menu-slice-3x3-btn"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(3, 3)}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                      >
                        {slicingGrid === '3x3' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
                        ) : (
                          <Grid3X3 className="h-3.5 w-3.5 text-[#E5A93C]" />
                        )}
                        {slicingGrid === '3x3' ? '切分中…' : '九宫格切分 3×3'}
                      </button>
                      <button
                        type="button"
                        data-testid="more-menu-slice-2x2-btn"
                        disabled={Boolean(slicingGrid)}
                        onClick={() => void handleSliceGrid(2, 2)}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                      >
                        {slicingGrid === '2x2' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#38BDF8]" />
                        ) : (
                          <Grid2X2 className="h-3.5 w-3.5 text-[#38BDF8]" />
                        )}
                        {slicingGrid === '2x2' ? '切分中…' : '四宫格切分 2×2'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div
            className="relative shrink-0 shadow-[0_18px_48px_rgba(0,0,0,0.28)]"
            style={{
              width: artboardWidth,
              height: artboardHeight,
              transform: `scale(${stageZoom})`,
              transformOrigin: 'center center',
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
                <Rect
                  width={artboardWidth}
                  height={artboardHeight}
                  fill="#0B0D13"
                  listening={false}
                />
                <KonvaImage
                  ref={imageRef}
                  image={imageElement}
                  width={imageWidth}
                  height={imageHeight}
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
                  offsetX={imageWidth / 2}
                  offsetY={imageHeight / 2}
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
                  borderStroke="#E5A93C"
                  anchorStroke="#E5A93C"
                  anchorFill="#111827"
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
                      Ozon 3:4 核心安全区 (四边 8% 防裁切)
                    </span>
                  </div>
                )}
                {platformSafeGuide === 'xhs_social' && (
                  <>
                    <div className="absolute inset-x-0 bottom-0 h-[15%] border-t-2 border-dashed border-rose-400/90 bg-rose-500/15">
                      <span className="absolute left-2 top-1.5 rounded bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        底部 15% 平台文案 / 操作栏避让区
                      </span>
                    </div>
                    <div className="absolute bottom-[15%] right-0 top-[28%] w-[14%] border-l-2 border-dashed border-rose-400/90 bg-rose-500/15">
                      <span className="absolute right-1 top-2 rounded bg-rose-600/90 px-1 py-0.5 text-[9px] font-semibold text-white">
                        右侧点赞栏
                      </span>
                    </div>
                    <div className="absolute left-[6%] right-[16%] top-[6%] bottom-[17%] rounded-lg border border-dashed border-emerald-400/80">
                      <span className="absolute left-2 top-1.5 rounded bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        社媒视觉安全区
                      </span>
                    </div>
                  </>
                )}
                {platformSafeGuide === 'amazon_white' && (
                  <div className="absolute inset-[7.5%] rounded-lg border-2 border-dashed border-amber-400/95">
                    <span className="absolute left-2 top-2 rounded bg-amber-500/95 px-1.5 py-0.5 text-[10px] font-semibold text-slate-950">
                      Amazon 主图 85% 商品占比参考框 · 四周留纯白
                    </span>
                  </div>
                )}
                {platformSafeGuide === 'livestream_60' && (
                  <>
                    <div className="absolute inset-[11%] rounded-2xl border-2 border-dashed border-emerald-400/95 bg-emerald-400/5">
                      <span className="absolute left-1/2 top-2 -translate-x-1/2 whitespace-nowrap rounded bg-emerald-600/95 px-2 py-0.5 text-[10px] font-semibold text-white">
                        直播中央 ≥60% 透明展示窗（严禁放置促销文字/贴片）
                      </span>
                    </div>
                    <div className="absolute left-2 top-2 rounded bg-slate-900/85 px-1.5 py-0.5 text-[9px] font-medium text-amber-300">
                      左上角：安全贴片位
                    </div>
                    <div className="absolute bottom-2 left-2 right-2 flex justify-center">
                      <span className="rounded bg-slate-900/85 px-2 py-0.5 text-[9px] font-medium text-amber-300">
                        底部条幅带：价格利益点安全位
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
                  className="w-full resize-none rounded-lg border-2 border-[#E5A93C] bg-[#0F172A]/92 px-2 py-1 leading-snug shadow-xl focus:outline-none"
                />
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[10px] text-[var(--ef-ink-muted)]">
          <span>
            双击画布上任意文字、角标或价格卡即可直接修改 · Delete 删除 · ⌘Z 撤销 · 方向键微调
          </span>
          <span className="font-mono-tabular">
            画布 {artboardWidth}×{artboardHeight} · {layers.length} 文字 /{' '}
            {elements.length} 装饰元素
          </span>
        </div>
      </div>

      {/* Zone 3: Right Contextual Property Inspector + Export Actions */}
      <div className="flex w-full shrink-0 flex-col justify-between gap-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 shadow-[var(--ef-shadow-sm)] lg:w-[308px] lg:max-h-[calc(100vh-146px)]">
        <div className="flex-1 space-y-3 overflow-y-auto pr-0.5">
          {/* Header & Quick Selection Actions */}
          <div className="flex items-center justify-between gap-2 border-b border-[var(--ef-border)] pb-2">
            <span className="text-xs font-semibold text-[var(--ef-ink)]">
              {selectedText
                ? '文字属性'
                : selectedElement
                ? `元素属性 · ${selectedElement.name}`
                : '属性面板'}
            </span>
            {(selectedText || selectedElement) && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={duplicateSelected}
                  title="复制 (⌘D)"
                  className="rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-1 text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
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
                  className="rounded-md border border-[#EF4444]/30 bg-[#EF4444]/10 p-1 text-[#DC2626] hover:bg-[#EF4444]/20 disabled:opacity-40 dark:text-[#FCA5A5]"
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
                文字内容（也可在画布双击直编）
                <textarea
                  rows={2}
                  value={selectedText.text}
                  onChange={(event) =>
                    patchLayer(selectedText.id, { text: event.target.value })
                  }
                  onBlur={commitTextInput}
                  className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  字体风格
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
                    className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
                  >
                    {STUDIO_FONT_FAMILIES.map((f) => (
                      <option key={f.label} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="text-[11px] text-[var(--ef-ink-secondary)]">
                  字重与样式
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
                      className={`flex-1 rounded-lg border py-1.5 ${
                        selectedText.font_weight >= 700
                          ? 'border-[#E5A93C] bg-[#E5A93C]/20 text-[var(--ef-accent)]'
                          : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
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
                      className={`flex-1 rounded-lg border py-1.5 ${
                        selectedText.italic
                          ? 'border-[#E5A93C] bg-[#E5A93C]/20 text-[var(--ef-accent)]'
                          : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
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
                          className={`flex-1 rounded-lg border py-1.5 ${
                            selectedText.align === align
                              ? 'border-[#E5A93C] bg-[#E5A93C]/20 text-[var(--ef-accent)]'
                              : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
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
                    className="mt-1 w-full accent-[#E5A93C]"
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
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border-strong)] bg-transparent"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    描边色
                    <input
                      type="color"
                      value={selectedText.stroke || '#0F172A'}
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
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border-strong)] bg-transparent"
                    />
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                  描边粗细 {selectedText.stroke_width || 0}px
                  <input
                    type="range"
                    min={0}
                    max={8}
                    step={0.5}
                    value={selectedText.stroke_width || 0}
                    onChange={(event) =>
                      patchLayer(selectedText.id, {
                        stroke: selectedText.stroke || '#0F172A',
                        stroke_width: Number(event.target.value),
                      })
                    }
                    onMouseUp={commitTextInput}
                    className="mt-1 w-full accent-[#E5A93C]"
                  />
                </label>
                <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                  投影模糊 {selectedText.shadow_blur || 0}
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
                    className="mt-1 w-full accent-[#E5A93C]"
                  />
                </label>
              </div>

              {/* Background Pill / Smart Base-Image Text Cover */}
              <div className="space-y-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-[var(--ef-ink)]">
                    底色胶囊 / 遮盖原图字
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
                      清除底色
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    value={selectedText.background_fill || '#111827'}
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
                    className="h-7 w-10 shrink-0 cursor-pointer rounded border border-[var(--ef-border-strong)] bg-transparent"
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
                    className="flex-1 rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink)] hover:border-[#E5A93C]"
                  >
                    采样底色遮盖原字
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
                    title="发送该文字区域蒙版到 AI 局部重绘抹除原字"
                    className="rounded-md bg-fuchsia-500/15 px-2 py-1 text-[10px] font-medium text-fuchsia-600 hover:bg-fuchsia-500/25 dark:text-fuchsia-300"
                  >
                    <WandSparkles className="inline h-3 w-3 mr-0.5" />
                    AI抹字
                  </button>
                </div>
              </div>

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
                  placeholder="快捷指令：放大、加粗、居中、金色..."
                  className="min-w-0 flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)]"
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
                  className="rounded-lg bg-[#E5A93C] px-2.5 py-1.5 text-xs font-semibold text-[#111827]"
                >
                  应用
                </button>
              </div>

              {/* 1-Click Multi-Language Translation */}
              <div className="space-y-1.5 border-t border-[var(--ef-border)] pt-2.5">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  <Languages className="h-3.5 w-3.5 text-[#E5A93C]" />
                  一键多语转译主副标题
                </span>
                <div className="flex flex-wrap gap-1">
                  {LOCALES.map((item) => (
                    <button
                      key={item.lang}
                      type="button"
                      disabled={translating}
                      onClick={() => void translateTextLayers(item.lang)}
                      className="rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:border-[#E5A93C] hover:text-[var(--ef-ink)] disabled:opacity-50"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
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
                  {selectedElement.kind === 'price_tag'
                    ? '促销现价数字'
                    : '元素内文案（支持画布双击修改）'}
                  <input
                    type="text"
                    value={selectedElement.text || ''}
                    onChange={(event) =>
                      patchElement(selectedElement.id, {
                        text: event.target.value,
                      })
                    }
                    onBlur={commitElementInput}
                    className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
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
                      className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)]"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    划线原价
                    <input
                      type="text"
                      value={selectedElement.original_price || ''}
                      onChange={(event) =>
                        patchElement(selectedElement.id, {
                          original_price: event.target.value,
                        })
                      }
                      onBlur={commitElementInput}
                      className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)]"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    顶标文案
                    <input
                      type="text"
                      value={selectedElement.sub_text || ''}
                      onChange={(event) =>
                        patchElement(selectedElement.id, {
                          sub_text: event.target.value,
                        })
                      }
                      onBlur={commitElementInput}
                      className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)]"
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
                    className={`flex-1 rounded-lg border py-1.5 text-[11px] font-medium ${
                      (selectedElement.callout_direction || 'right') === 'right'
                        ? 'border-[#E5A93C] bg-[#E5A93C]/20 text-[var(--ef-accent)]'
                        : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    圆点在左（指向右）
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
                    className={`flex-1 rounded-lg border py-1.5 text-[11px] font-medium ${
                      selectedElement.callout_direction === 'left'
                        ? 'border-[#E5A93C] bg-[#E5A93C]/20 text-[var(--ef-accent)]'
                        : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    圆点在右（指向左）
                  </button>
                </div>
              )}

              {selectedElement.kind !== 'sticker' && (
                <div className="grid grid-cols-3 gap-2">
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    主填充色
                    <input
                      type="color"
                      value={
                        selectedElement.fill?.startsWith('#')
                          ? selectedElement.fill
                          : '#1E293B'
                      }
                      onChange={(event) =>
                        patchElement(
                          selectedElement.id,
                          { fill: event.target.value },
                          true
                        )
                      }
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border-strong)] bg-transparent"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    边框/强调
                    <input
                      type="color"
                      value={
                        selectedElement.stroke?.startsWith('#')
                          ? selectedElement.stroke
                          : '#E5A93C'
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
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border-strong)] bg-transparent"
                    />
                  </label>
                  <label className="text-[11px] text-[var(--ef-ink-secondary)]">
                    文字颜色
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
                      className="mt-1 h-7 w-full cursor-pointer rounded border border-[var(--ef-border-strong)] bg-transparent"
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
                    className="mt-1 w-full accent-[#E5A93C]"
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
                      className="mt-1 w-full accent-[#E5A93C]"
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
                    className="mt-1 w-full accent-[#E5A93C]"
                  />
                </label>
              )}

              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => reorderElement(selectedElement.id, 1)}
                  className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                >
                  上移一层
                </button>
                <button
                  type="button"
                  onClick={() => reorderElement(selectedElement.id, -1)}
                  className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-1.5 text-[11px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                >
                  下移一层
                </button>
              </div>
            </div>
          )}

          {/* EMPTY SELECTION STATE */}
          {!selectedText && !selectedElement && (
            <div className="space-y-2.5 rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-3 text-center text-xs text-[var(--ef-ink-muted)]">
              <p className="font-medium text-[var(--ef-ink-secondary)]">
                点击画布上的文字或装饰元素即可编辑属性
              </p>
              <p className="text-[11px] leading-relaxed">
                在左侧「元素装饰」一键添加爆款角标、价格标签卡、卖点指引线、渐变底条或上传品牌透明贴纸。
              </p>
              <div className="flex justify-center gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => addTextLayer()}
                  className="rounded-lg bg-[#E5A93C] px-3 py-1.5 text-[11px] font-semibold text-[#111827]"
                >
                  + 新增文字
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLeftTab('elements');
                    setLibraryOpen(true);
                  }}
                  className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-[11px] font-medium text-[var(--ef-ink)]"
                >
                  浏览装饰库
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Fixed Bottom Export Bar */}
        <div className="grid grid-cols-2 gap-2 border-t border-[var(--ef-border)] pt-3">
          <button
            type="button"
            onClick={onExportZip}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs font-medium text-[var(--ef-ink)] hover:border-[#E5A93C]"
          >
            <Download className="h-3.5 w-3.5" />
            下载审校包
          </button>
          <button
            type="button"
            disabled={exporting || exportBlocked}
            onClick={() => void handleExportPng()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-2.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? '导出中…' : '导出 2x PNG'}
          </button>
        </div>
      </div>
    </div>
  );
}
