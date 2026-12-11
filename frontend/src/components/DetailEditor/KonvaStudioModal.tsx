import { useEffect, useRef, useState } from "react";
import { Image as KonvaImage, Layer, Line, Rect, Stage, Text, Transformer } from "react-konva";
import type Konva from "konva";
import type { KonvaSchema, Locale, SafeAreaSide } from "../../types/domain";

interface BrushStroke {
  points: number[];
  strokeWidth: number;
}

interface Props {
  imageElement: HTMLImageElement;
  safeArea: SafeAreaSide;
  initialTitle: string;
  initialSub: string;
  primaryColor: string;
  accentColor: string;
  layoutSchema?: KonvaSchema | null;
  onSubmitInpaintMask: (maskDataUrl: string) => void;
  onTranslate: (lang: Locale, title: string, sub: string) => Promise<{ title: string; sub: string }>;
  onCopyCommit: (title: string, sub: string) => void;
  onExportZip: () => void;
  onPersistPng?: (dataUrl: string, fileName: string) => Promise<void> | void;
}

const LOCALES: Array<{ lang: Locale; label: string }> = [
  { lang: "zh", label: "中" },
  { lang: "en", label: "EN" },
  { lang: "ja", label: "日本語" },
  { lang: "de", label: "Deutsch" },
];

const SAFE_AREA_RECTS: Record<SafeAreaSide, { x: number; y: number; width: number; height: number }> = {
  left: { x: 32, y: 48, width: 250, height: 540 },
  right: { x: 358, y: 48, width: 250, height: 540 },
  top: { x: 48, y: 32, width: 544, height: 160 },
  bottom: { x: 48, y: 448, width: 544, height: 160 },
  none: { x: 48, y: 48, width: 280, height: 160 },
};

export function maskDataUrlFromStrokes(
  strokes: BrushStroke[],
  width: number,
  height: number,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#ffffff";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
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
  return canvas.toDataURL("image/png");
}

export function KonvaStudioModal({
  imageElement,
  safeArea,
  initialTitle,
  initialSub,
  primaryColor,
  accentColor,
  layoutSchema,
  onSubmitInpaintMask,
  onTranslate,
  onCopyCommit,
  onExportZip,
  onPersistPng,
}: Props) {
  const stageRef = useRef<Konva.Stage>(null);
  const maskLayerRef = useRef<Konva.Layer>(null);
  const titleRef = useRef<Konva.Text>(null);
  const subRef = useRef<Konva.Text>(null);
  const trRef = useRef<Konva.Transformer>(null);
  const [mode, setMode] = useState<"typography" | "inpaint">("typography");
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [brushSize, setBrushSize] = useState(26);
  const [title, setTitle] = useState(initialTitle);
  const [sub, setSub] = useState(initialSub);
  const [selected, setSelected] = useState<"title" | "sub" | null>("title");
  const [editor, setEditor] = useState<"title" | "sub" | null>(null);
  const [draft, setDraft] = useState("");
  const box = layoutSchema?.safe_area ?? SAFE_AREA_RECTS[safeArea];
  const titleStyle = layoutSchema?.title ?? { fontSize: 30, fontWeight: 700, align: "left" as const };
  const subStyle = layoutSchema?.subtitle ?? { fontSize: 16, fontWeight: 500, align: "left" as const };
  const [titlePos, setTitlePos] = useState({ x: box.x, y: box.y + 20 });
  const [subPos, setSubPos] = useState({ x: box.x, y: box.y + Math.max(72, titleStyle.fontSize + 28) });

  useEffect(() => {
    setTitle(initialTitle);
    setSub(initialSub);
  }, [initialTitle, initialSub]);

  useEffect(() => {
    setTitlePos({ x: box.x, y: box.y + 20 });
    setSubPos({ x: box.x, y: box.y + Math.max(72, titleStyle.fontSize + 28) });
  }, [box.x, box.y, box.width, box.height, titleStyle.fontSize]);

  useEffect(() => {
    if (mode !== "typography" || !trRef.current) return;
    const node = selected === "title" ? titleRef.current : selected === "sub" ? subRef.current : null;
    trRef.current.nodes(node ? [node] : []);
    trRef.current.getLayer()?.batchDraw();
  }, [mode, selected, title, sub]);

  const handlePointerDown = (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (mode !== "inpaint") return;
    const pos = event.target.getStage()?.getPointerPosition();
    if (!pos) return;
    setIsDrawing(true);
    setStrokes((prev) => [...prev, { points: [pos.x, pos.y, pos.x, pos.y], strokeWidth: brushSize }]);
  };

  const handlePointerMove = (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (!isDrawing || mode !== "inpaint") return;
    const pos = event.target.getStage()?.getPointerPosition();
    if (!pos) return;
    setStrokes((prev) => {
      const last = prev[prev.length - 1];
      if (!last) return prev;
      return [...prev.slice(0, -1), { ...last, points: [...last.points, pos.x, pos.y] }];
    });
  };

  const handleExportPng = async () => {
    if (!stageRef.current) return;
    const mask = maskLayerRef.current;
    if (mask) mask.visible(false);
    const uri = stageRef.current.toDataURL({ pixelRatio: 2 });
    if (mask) mask.visible(mode === "inpaint");
    const link = document.createElement("a");
    const fileName = "ecom_detail_lossless_2x.png";
    link.download = fileName;
    link.href = uri;
    link.click();
    await onPersistPng?.(uri, fileName);
  };

  const openEditor = (field: "title" | "sub") => {
    setSelected(field);
    setEditor(field);
    setDraft(field === "title" ? title : sub);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setMode("typography")}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${mode === "typography" ? "bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]" : "border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"}`}
          >
            无损文字排版
          </button>
          <button
            type="button"
            onClick={() => setMode("inpaint")}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${mode === "inpaint" ? "bg-[var(--ef-blocked)] text-white" : "border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"}`}
          >
            局部涂抹重绘
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {LOCALES.map((item) => (
            <button
              key={item.lang}
              type="button"
              className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
              onClick={() => {
                void onTranslate(item.lang, title, sub).then((next) => {
                  setTitle(next.title);
                  setSub(next.sub);
                  onCopyCommit(next.title, next.sub);
                });
              }}
            >
              {item.label}
            </button>
          ))}
          {mode === "inpaint" && (
            <>
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-secondary)]">
                笔宽
                <input
                  type="range"
                  min={8}
                  max={64}
                  value={brushSize}
                  onChange={(event) => setBrushSize(Number(event.target.value))}
                />
              </label>
              <button
                type="button"
                className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
                onClick={() => setStrokes((prev) => prev.slice(0, -1))}
              >
                撤销
              </button>
              <button
                type="button"
                className="rounded-lg bg-[var(--ef-blocked)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                disabled={strokes.length === 0}
                onClick={() => onSubmitInpaintMask(maskDataUrlFromStrokes(strokes, 640, 640))}
              >
                提交涂抹区重绘
              </button>
            </>
          )}
          <button type="button" onClick={onExportZip} className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]">
            导出 SKU ZIP
          </button>
          <button type="button" onClick={() => void handleExportPng()} className="rounded-lg bg-[var(--ef-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]">
            导出 2x PNG
          </button>
        </div>
      </div>

      {editor && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const nextTitle = editor === "title" ? draft : title;
            const nextSub = editor === "sub" ? draft : sub;
            if (editor === "title") setTitle(draft);
            else setSub(draft);
            setEditor(null);
            onCopyCommit(nextTitle, nextSub);
          }}
        >
          <input
            autoFocus
            className="flex-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-sm text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="rounded-lg bg-[var(--ef-primary)] px-3 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]">
            写回图层
          </button>
        </form>
      )}

      <div className="ef-checkerboard max-w-full overflow-x-auto rounded-xl border border-[var(--ef-border)]">
      <Stage
        ref={stageRef}
        width={640}
        height={640}
        onMouseDown={handlePointerDown}
        onMouseMove={handlePointerMove}
        onMouseUp={() => setIsDrawing(false)}
        onTouchStart={handlePointerDown}
        onTouchMove={handlePointerMove}
        onTouchEnd={() => setIsDrawing(false)}
      >
        <Layer>
          <KonvaImage image={imageElement} width={640} height={640} />
        </Layer>
        <Layer ref={maskLayerRef} visible={mode === "inpaint"}>
          {strokes.map((stroke, index) => (
            <Line
              key={`${index}-${stroke.points.length}`}
              points={stroke.points}
              stroke="rgba(244, 63, 94, 0.58)"
              strokeWidth={stroke.strokeWidth}
              lineCap="round"
              lineJoin="round"
            />
          ))}
        </Layer>
        <Layer visible={mode === "typography"}>
          <Rect x={box.x} y={box.y} width={box.width} height={6} fill={accentColor} cornerRadius={3} />
          <Text
            ref={titleRef}
            x={titlePos.x}
            y={titlePos.y}
            width={box.width}
            text={title}
            fontSize={titleStyle.fontSize}
            fontStyle={titleStyle.fontWeight >= 600 ? "bold" : "normal"}
            align={titleStyle.align}
            fill={primaryColor}
            draggable
            onClick={() => setSelected("title")}
            onTap={() => setSelected("title")}
            onDblClick={() => openEditor("title")}
            onDblTap={() => openEditor("title")}
            onDragEnd={(event) => setTitlePos({ x: event.target.x(), y: event.target.y() })}
          />
          <Text
            ref={subRef}
            x={subPos.x}
            y={subPos.y}
            width={box.width}
            text={sub}
            fontSize={subStyle.fontSize}
            fontStyle={subStyle.fontWeight >= 600 ? "bold" : "normal"}
            align={subStyle.align}
            fill={primaryColor}
            opacity={0.85}
            draggable
            onClick={() => setSelected("sub")}
            onTap={() => setSelected("sub")}
            onDblClick={() => openEditor("sub")}
            onDblTap={() => openEditor("sub")}
            onDragEnd={(event) => setSubPos({ x: event.target.x(), y: event.target.y() })}
          />
          <Transformer ref={trRef} rotateEnabled={false} borderStroke="#2563EB" anchorStroke="#2563EB" anchorFill="#FFFFFF" />
        </Layer>
      </Stage>
      </div>
    </div>
  );
}
