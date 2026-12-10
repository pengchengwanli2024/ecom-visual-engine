import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Copy,
  Eraser,
  FlipHorizontal2,
  FlipVertical2,
  Languages,
  Move,
  Plus,
  RotateCcw,
  ScanText,
  Trash2,
  Type,
  WandSparkles,
} from 'lucide-react';
import { Image as KonvaImage, Layer, Line, Rect, Stage, Text, Transformer } from 'react-konva';
import Konva from 'konva';
import type { KonvaSchema, Locale, SafeAreaSide } from '../../types/domain';
import type { EditableTextLayer, ImageTransform } from '../../types/workbench';
import { fitArtboardSize, requestedArtboardSize } from '../../utils/artboard';
import { applyQuickTextCommand } from '../../utils/textEditRules';

interface BrushStroke {
  points: number[];
  strokeWidth: number;
}

interface Props {
  imageElement: HTMLImageElement;
  aspectRatio?: string;
  safeArea: SafeAreaSide;
  initialTitle: string;
  initialSub: string;
  initialTextLayers?: EditableTextLayer[];
  initialImageTransform?: ImageTransform | null;
  primaryColor: string;
  accentColor: string;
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
  onImageTransformCommit?: (transform: ImageTransform) => void;
  onOutpaint?: (
    aspectRatio: '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
  ) => void;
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
    },
  ];
}

export function KonvaTextWorkbench({
  imageElement,
  aspectRatio,
  safeArea,
  initialTitle,
  initialSub,
  initialTextLayers,
  initialImageTransform,
  primaryColor,
  accentColor,
  layoutSchema,
  onDraftChange,
  exportBlocked,
  onSubmitInpaintMask,
  onTranslate,
  onCopyCommit,
  onTextLayersCommit,
  onImageTransformCommit,
  onOutpaint,
  onDetectText,
  onExportZip,
  onPersistPng,
}: Props) {
  const stageRef = useRef<Konva.Stage>(null);
  const maskLayerRef = useRef<Konva.Layer>(null);
  const typeLayerRef = useRef<Konva.Layer>(null);
  const safeAreaGuideRef = useRef<Konva.Rect>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const imageRef = useRef<Konva.Image>(null);
  const textNodes = useRef<Record<string, Konva.Text>>({});
  const textInputChanged = useRef(false);
  const imageInputChanged = useRef(false);
  const [mode, setMode] = useState<
    'typography' | 'image' | 'inpaint' | 'replace-text'
  >('typography');
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [brushSize, setBrushSize] = useState(26);
  const [selectedId, setSelectedId] = useState<string>('title');
  const [layers, setLayers] = useState<EditableTextLayer[]>([]);
  const [quickCommand, setQuickCommand] = useState('');
  const [translating, setTranslating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrWarning, setOcrWarning] = useState('');
  const [imageTransform, setImageTransform] = useState<ImageTransform>({
    ...DEFAULT_IMAGE_TRANSFORM,
    ...(initialImageTransform || {}),
  });

  const fittedArtboard = fitArtboardSize(imageElement.naturalWidth, imageElement.naturalHeight);
  const maxEdge = Math.max(fittedArtboard.width, fittedArtboard.height);
  const artboardSize = requestedArtboardSize(aspectRatio, maxEdge) ?? fittedArtboard;
  const artboardWidth = artboardSize.width;
  const artboardHeight = artboardSize.height;
  const imageScale = Math.min(
    artboardWidth / imageElement.naturalWidth,
    artboardHeight / imageElement.naturalHeight,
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

  useEffect(() => {
    const next = initialTextLayers?.map((layer) => ({ ...layer }))
      ?? defaultLayers(initialTitle, initialSub, box, titleSize, subSize);
    setLayers(next);
    setSelectedId((current) => next.some((layer) => layer.id === current) ? current : next[0]?.id || '');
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
  }, [imageElement, imageTransform, imageWidth, imageHeight]);

  useEffect(() => {
    const node = textNodes.current[selectedId];
    const transform = transformerRef.current;
    if (!transform || !node || layers.find((layer) => layer.id === selectedId)?.locked) {
      transform?.nodes([]);
      return;
    }
    transform.nodes([node]);
    transform.getLayer()?.batchDraw();
  }, [selectedId, layers]);

  const selectedLayer = layers.find((layer) => layer.id === selectedId) || null;

  const commitLayers = (next: EditableTextLayer[]) => {
    textInputChanged.current = false;
    setLayers(next);
    const title = next.find((layer) => layer.role === 'title')?.text || '';
    const sub = next.find((layer) => layer.role === 'subtitle')?.text || '';
    if (onTextLayersCommit) {
      onTextLayersCommit(next);
    } else {
      onCopyCommit(title, sub);
    }
  };

  const commitTextInput = () => {
    if (textInputChanged.current) commitLayers(layers);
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

  const addLayer = () => {
    const id = `text_${Date.now().toString(36)}`;
    const next: EditableTextLayer = {
      id,
      role: 'custom',
      text: '双击编辑文字',
      x: box.x,
      y: Math.min(artboardHeight - 80, box.y + 90),
      width: box.width,
      font_size: 22,
      font_weight: 600,
      fill: primaryColor,
      align: 'left',
      rotation: 0,
      locked: false,
    };
    const list = [...layers, next];
    setSelectedId(id);
    commitLayers(list);
  };

  const duplicateLayer = () => {
    if (!selectedLayer) return;
    const copy = {
      ...selectedLayer,
      id: `text_${Date.now().toString(36)}`,
      text: `${selectedLayer.text} 副本`,
      x: selectedLayer.x + 18,
      y: selectedLayer.y + 18,
    };
    commitLayers([...layers, copy]);
    setSelectedId(copy.id);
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
        .map<EditableTextLayer>((line, index) => ({
          id: `ocr_${Date.now().toString(36)}_${index}`,
          role: index === 0 ? 'title' : index === 1 ? 'subtitle' : 'custom',
          text: line.text,
          x: Math.max(0, line.x * artboardWidth),
          y: Math.max(0, line.y * artboardHeight),
          width: Math.max(
            80,
            Math.min(
              artboardWidth - Math.max(0, line.x * artboardWidth),
              line.width * artboardWidth + 24
            )
          ),
          font_size: Math.max(
            8,
            Math.min(120, Math.round(line.height * artboardHeight * 0.8))
          ),
          font_weight: index === 0 ? 700 : 500,
          fill: primaryColor,
          align: 'left',
          rotation: 0,
          locked: false,
        }));
      if (recognized.length === 0) {
        setOcrWarning('没有发现新的文字，或识别结果已存在于图层中');
        return;
      }
      commitLayers([...layers, ...recognized]);
      setSelectedId(recognized[0].id);
      setOcrWarning(
        `已识别 ${recognized.length} 行${
          result.engine_language ? ` · ${result.engine_language}` : ''
        }${result.warning ? ` · ${result.warning}` : ''}`
      );
    } finally {
      setOcrBusy(false);
    }
  };

  const deleteLayer = () => {
    if (!selectedLayer || selectedLayer.locked) return;
    const next = layers.filter((layer) => layer.id !== selectedLayer.id);
    commitLayers(next);
    setSelectedId(next[0]?.id || '');
  };

  const handlePointerDown = (
    event: Konva.KonvaEventObject<MouseEvent | TouchEvent>
  ) => {
    if (mode !== 'inpaint' && mode !== 'replace-text') return;
    const pos = event.target.getStage()?.getPointerPosition();
    if (!pos) return;
    setIsDrawing(true);
    setStrokes((prev) => [
      ...prev,
      { points: [pos.x, pos.y, pos.x, pos.y], strokeWidth: brushSize },
    ]);
  };

  const handlePointerMove = (
    event: Konva.KonvaEventObject<MouseEvent | TouchEvent>
  ) => {
    if (!isDrawing || (mode !== 'inpaint' && mode !== 'replace-text')) return;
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
    const typeLayer = typeLayerRef.current;
    const showTypeLayer = typeLayer?.visible() ?? false;
    const visibleGuides = [maskLayerRef.current, safeAreaGuideRef.current, transformerRef.current]
      .filter((node) => node?.visible());
    visibleGuides.forEach((node) => node?.hide());
    typeLayer?.show();
    let uri: string;
    try {
      uri = stage.toDataURL({ pixelRatio: 2 });
    } finally {
      typeLayer?.visible(showTypeLayer);
      visibleGuides.forEach((node) => node?.show());
    }
    const fileName = 'ecom_text_lossless_2x.png';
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

  const alignIcon = {
    left: AlignLeft,
    center: AlignCenter,
    right: AlignRight,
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

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_348px] lg:items-start">
      {/* Left / Primary Column: Mode Switch + Immediately Visible Artboard + Export Bar */}
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setMode('typography')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'typography'
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-slate-800 text-slate-200'
              }`}
            >
              <Type className="h-3.5 w-3.5" />
              文字图层
            </button>
            <button
              type="button"
              onClick={() => setMode('image')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'image'
                  ? 'bg-sky-400 text-slate-950'
                  : 'bg-slate-800 text-slate-200'
              }`}
            >
              <Move className="h-3.5 w-3.5" />
              图像调整
            </button>
            <button
              type="button"
              onClick={() => setMode('replace-text')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'replace-text'
                  ? 'bg-fuchsia-500 text-white'
                  : 'bg-slate-800 text-slate-200'
              }`}
            >
              <WandSparkles className="h-3.5 w-3.5" />
              底图改字
            </button>
            <button
              type="button"
              onClick={() => setMode('inpaint')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'inpaint'
                  ? 'bg-rose-500 text-white'
                  : 'bg-slate-800 text-slate-200'
              }`}
            >
              <Eraser className="h-3.5 w-3.5" />
              局部重绘
            </button>
          </div>
          <span className="font-mono-tabular text-[11px] text-slate-400">
            画布 {artboardWidth}×{artboardHeight} · 文字独立图层
          </span>
        </div>

        <div className="flex justify-center overflow-auto rounded-xl border border-white/10 bg-slate-950 p-2">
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
          >
            <Layer>
              <KonvaImage
                ref={imageRef}
                image={imageElement}
                width={imageWidth}
                height={imageHeight}
                x={artboardWidth / 2 + imageTransform.offset_x}
                y={artboardHeight / 2 + imageTransform.offset_y}
                offsetX={imageWidth / 2}
                offsetY={imageHeight / 2}
                scaleX={imageTransform.zoom * (imageTransform.flip_x ? -1 : 1)}
                scaleY={imageTransform.zoom * (imageTransform.flip_y ? -1 : 1)}
                rotation={imageTransform.rotation}
                draggable={mode === 'image'}
                brightness={imageTransform.brightness}
                contrast={imageTransform.contrast}
                saturation={imageTransform.saturation}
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
            <Layer ref={maskLayerRef} visible={mode !== 'typography'}>
              {strokes.map((stroke, index) => (
                <Line
                  key={`${index}-${stroke.points.length}`}
                  points={stroke.points}
                  stroke={
                    mode === 'replace-text'
                      ? 'rgba(217, 70, 239, 0.58)'
                      : 'rgba(244, 63, 94, 0.58)'
                  }
                  strokeWidth={stroke.strokeWidth}
                  lineCap="round"
                  lineJoin="round"
                />
              ))}
            </Layer>
            <Layer ref={typeLayerRef} visible={mode === 'typography'}>
              <Rect
                ref={safeAreaGuideRef}
                x={box.x}
                y={box.y}
                width={box.width}
                height={4}
                fill={accentColor}
                cornerRadius={3}
              />
              {layers.map((layer) => (
                <Text
                  key={layer.id}
                  ref={(node) => {
                    if (node) textNodes.current[layer.id] = node;
                    else delete textNodes.current[layer.id];
                  }}
                  x={layer.x}
                  y={layer.y}
                  width={layer.width}
                  text={layer.text}
                  fontSize={layer.font_size}
                  fontStyle={layer.font_weight >= 600 ? 'bold' : 'normal'}
                  align={layer.align}
                  fill={layer.fill}
                  rotation={layer.rotation}
                  draggable={!layer.locked}
                  onClick={() => setSelectedId(layer.id)}
                  onTap={() => setSelectedId(layer.id)}
                  onDragStart={onDraftChange}
                  onTransformStart={onDraftChange}
                  onDragEnd={(event) => {
                    const next = layers.map((item) =>
                      item.id === layer.id
                        ? { ...item, x: event.target.x(), y: event.target.y() }
                        : item
                    );
                    commitLayers(next);
                  }}
                  onTransformEnd={(event) => {
                    const node = event.target as Konva.Text;
                    const next = layers.map((item) =>
                      item.id === layer.id
                        ? {
                            ...item,
                            x: node.x(),
                            y: node.y(),
                            rotation: node.rotation(),
                            font_size: Math.max(
                              8,
                              Math.round(item.font_size * node.scaleX())
                            ),
                            width: Math.max(80, item.width * node.scaleX()),
                          }
                        : item
                    );
                    node.scaleX(1);
                    node.scaleY(1);
                    commitLayers(next);
                  }}
                />
              ))}
              <Transformer
                ref={transformerRef}
                rotateEnabled
                borderStroke="#E5A93C"
                anchorStroke="#E5A93C"
                anchorFill="#111827"
                boundBoxFunc={(_oldBox, newBox) => newBox}
              />
            </Layer>
          </Stage>
        </div>
      </div>

      {/* Right Column: Contextual Property Inspector + Export Actions */}
      <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-slate-950/70 p-3">
        {mode === 'typography' && (
          <>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-200">
                  文字图层 ({layers.length})
                </span>
                <div className="flex items-center gap-1">
                  {onDetectText && (
                    <button
                      type="button"
                      onClick={() => void detectLayers()}
                      disabled={ocrBusy}
                      className="inline-flex items-center gap-1 rounded-md bg-amber-400 px-2 py-1 text-[11px] font-semibold text-slate-950 disabled:opacity-50"
                      title="识别底图文字并生成可编辑图层"
                    >
                      <ScanText className="h-3.5 w-3.5" />
                      {ocrBusy ? '识别中' : '识别文字'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={addLayer}
                    className="rounded-md bg-slate-800 p-1.5 text-slate-200"
                    title="新增文字图层"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={duplicateLayer}
                    disabled={!selectedLayer}
                    className="rounded-md bg-slate-800 p-1.5 text-slate-200 disabled:opacity-40"
                    title="复制文字图层"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={deleteLayer}
                    disabled={!selectedLayer || selectedLayer.locked}
                    className="rounded-md bg-slate-800 p-1.5 text-rose-300 disabled:opacity-40"
                    title="删除文字图层"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {layers.map((layer) => {
                  const AlignIcon = alignIcon[layer.align];
                  return (
                    <button
                      key={layer.id}
                      type="button"
                      onClick={() => setSelectedId(layer.id)}
                      className={`flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                        selectedId === layer.id
                          ? 'border-amber-400 bg-amber-400/10 text-amber-100'
                          : 'border-white/10 bg-slate-900 text-slate-300'
                      }`}
                    >
                      <AlignIcon className="h-3 w-3 shrink-0" />
                      <span className="truncate">{layer.text || '空文字层'}</span>
                    </button>
                  );
                })}
              </div>
              {ocrWarning && (
                <div className="rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-2.5 py-1.5 text-[10px] text-amber-100">
                  {ocrWarning}
                </div>
              )}
            </div>

            {selectedLayer && (
              <div className="space-y-2.5 border-t border-white/10 pt-3">
                <label className="block text-[11px] text-slate-400">
                  选中文字
                  <input
                    value={selectedLayer.text}
                    onChange={(event) =>
                      patchLayer(selectedLayer.id, { text: event.target.value })
                    }
                    onBlur={commitTextInput}
                    className="mt-1 w-full rounded-md border border-white/10 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="block text-[11px] text-slate-400">
                    字号 {Math.round(selectedLayer.font_size)}
                    <input
                      type="range"
                      min={8}
                      max={96}
                      value={selectedLayer.font_size}
                      onChange={(event) =>
                        patchLayer(selectedLayer.id, {
                          font_size: Number(event.target.value),
                        })
                      }
                      onPointerUp={commitTextInput}
                      onKeyUp={commitTextInput}
                      onBlur={commitTextInput}
                      className="mt-2 w-full accent-amber-400"
                    />
                  </label>
                  <label className="block text-[11px] text-slate-400">
                    颜色
                    <input
                      type="color"
                      value={selectedLayer.fill}
                      onChange={(event) =>
                        patchLayer(selectedLayer.id, { fill: event.target.value })
                      }
                      onBlur={commitTextInput}
                      className="mt-1 h-8 w-full rounded border border-white/10 bg-slate-900"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => patchLayer(selectedLayer.id, { locked: !selectedLayer.locked }, true)}
                  className="w-full rounded-md bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200"
                >
                  {selectedLayer.locked ? '解锁位置' : '锁定位置'}
                </button>

                <form
                  className="flex gap-1.5 pt-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!quickCommand.trim()) return;
                    const next = layers.map((layer) =>
                      layer.id === selectedLayer.id
                        ? applyQuickTextCommand(layer, quickCommand)
                        : layer
                    );
                    commitLayers(next);
                    setQuickCommand('');
                  }}
                >
                  <input
                    value={quickCommand}
                    onChange={(event) => setQuickCommand(event.target.value)}
                    placeholder="快捷指令：放大、加粗、居中、金色…"
                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="submit"
                    className="shrink-0 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950"
                  >
                    应用
                  </button>
                </form>
              </div>
            )}

            <div className="space-y-1.5 border-t border-white/10 pt-3">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                <Languages className="h-3.5 w-3.5 text-slate-400" />
                一键多语转译
              </div>
              <div className="flex flex-wrap gap-1.5">
                {LOCALES.map((item) => (
                  <button
                    key={item.lang}
                    type="button"
                    disabled={translating}
                    className="rounded-md bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 disabled:opacity-40"
                    onClick={() => void translateTextLayers(item.lang)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {mode === 'image' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  patchImageTransform(
                    { flip_x: !imageTransform.flip_x },
                    true
                  )
                }
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                  imageTransform.flip_x
                    ? 'border-sky-400 bg-sky-400/15 text-sky-100'
                    : 'border-white/10 bg-slate-900 text-slate-300'
                }`}
              >
                <FlipHorizontal2 className="h-3.5 w-3.5" />
                水平翻转
              </button>
              <button
                type="button"
                onClick={() =>
                  patchImageTransform(
                    { flip_y: !imageTransform.flip_y },
                    true
                  )
                }
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                  imageTransform.flip_y
                    ? 'border-sky-400 bg-sky-400/15 text-sky-100'
                    : 'border-white/10 bg-slate-900 text-slate-300'
                }`}
              >
                <FlipVertical2 className="h-3.5 w-3.5" />
                垂直翻转
              </button>
              <button
                type="button"
                onClick={() => {
                  const reset = { ...DEFAULT_IMAGE_TRANSFORM };
                  setImageTransform(reset);
                  onImageTransformCommit?.(reset);
                }}
                className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-200"
              >
                <RotateCcw className="h-3 w-3" />
                重置
              </button>
            </div>
            <p className="text-[10px] text-slate-400">
              在左侧画布可直接拖动底图；调整仅作用于精修图层，随时可重置。
            </p>
            <div className="space-y-2.5">
              {[
                { label: '缩放', key: 'zoom' as const, min: 1, max: 2.5, step: 0.01 },
                { label: '旋转', key: 'rotation' as const, min: -180, max: 180, step: 1 },
                { label: '亮度', key: 'brightness' as const, min: -0.5, max: 0.5, step: 0.01 },
                { label: '对比度', key: 'contrast' as const, min: -50, max: 50, step: 1 },
                { label: '饱和度', key: 'saturation' as const, min: -1, max: 1, step: 0.01 },
              ].map((control) => (
                <label
                  key={control.key}
                  className="block text-[11px] text-slate-400"
                >
                  <span className="flex justify-between">
                    <span>{control.label}</span>
                    <span className="font-mono-tabular">{imageTransform[control.key].toFixed(2)}</span>
                  </span>
                  <input
                    type="range"
                    min={control.min}
                    max={control.max}
                    step={control.step}
                    value={imageTransform[control.key]}
                    onChange={(event) =>
                      patchImageTransform({
                        [control.key]: Number(event.target.value),
                      })
                    }
                    onPointerUp={commitImageInput}
                    onKeyUp={commitImageInput}
                    onBlur={commitImageInput}
                    className="mt-1 w-full accent-sky-400"
                  />
                </label>
              ))}
            </div>
            {onOutpaint && (
              <div className="space-y-1.5 border-t border-white/10 pt-3">
                <div className="text-[11px] font-medium text-slate-300">
                  扩图改比例
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(['1:1', '4:3', '3:4', '9:16', '16:9'] as const).map(
                    (ratio) => (
                      <button
                        key={ratio}
                        type="button"
                        onClick={() => onOutpaint(ratio)}
                        className="rounded-md border border-white/10 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-400/50"
                      >
                        {ratio}
                      </button>
                    )
                  )}
                </div>
                <p className="text-[10px] text-slate-400">
                  保留完整商品，生成式补齐两侧或上下场景
                </p>
              </div>
            )}
          </div>
        )}

        {(mode === 'replace-text' || mode === 'inpaint') && (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-slate-300">
              {mode === 'replace-text'
                ? '在左侧画布涂抹旧文字区域，清理后切回「文字图层」输入新文案。'
                : '在左侧画布涂抹需要局部重绘的区域，其余产品细节将保持锁定。'}
            </p>
            <label className="block text-[11px] text-slate-300">
              <span className="flex justify-between">
                <span>笔刷宽度</span>
                <span className="font-mono-tabular">{brushSize}px</span>
              </span>
              <input
                type="range"
                min={8}
                max={64}
                value={brushSize}
                onChange={(event) => setBrushSize(Number(event.target.value))}
                className="mt-1.5 w-full accent-rose-500"
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-3 py-1.5 text-xs text-slate-200"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                撤销笔触
              </button>
              <button
                type="button"
                disabled={strokes.length === 0}
                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40 ${
                  mode === 'replace-text' ? 'bg-fuchsia-500' : 'bg-rose-500'
                }`}
                onClick={() =>
                  onSubmitInpaintMask(
                    maskDataUrlFromStrokes(strokes, artboardWidth, artboardHeight),
                    mode === 'replace-text'
                      ? 'reconstruct the masked area, remove old lettering, preserve background material, perspective and lighting, do not add new lettering'
                      : 'refine only the masked area, preserve product geometry, material and lighting'
                  )
                }
              >
                {mode === 'replace-text' ? '清理旧文字并保留新图层' : '提交局部重绘'}
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2.5 border-t border-white/10 pt-3">
          {mode === 'typography' && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">文字对齐</span>
              <div className="flex items-center gap-1.5">
                {(['left', 'center', 'right'] as const).map((align) => {
                  const Icon = alignIcon[align];
                  return (
                    <button
                      key={align}
                      type="button"
                      disabled={!selectedLayer}
                      onClick={() =>
                        selectedLayer &&
                        patchLayer(selectedLayer.id, { align }, true)
                      }
                      className={`rounded-md border border-white/10 p-1.5 ${
                        selectedLayer?.align === align
                          ? 'bg-amber-400/15 text-amber-200'
                          : 'bg-slate-900 text-slate-300'
                      } disabled:opacity-40`}
                      title={`${align} 对齐`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onExportZip}
              className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200"
            >
              下载审校包
            </button>
            <button
              type="button"
              onClick={() => void handleExportPng()}
              disabled={exportBlocked || exporting}
              className="rounded-lg bg-emerald-400 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40"
            >
              {exporting ? '正在归档…' : '导出 2x PNG'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
