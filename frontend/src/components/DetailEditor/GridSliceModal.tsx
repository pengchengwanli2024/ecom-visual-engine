import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Grid2X2,
  Grid3X3,
  LayoutGrid,
  Loader2,
  RotateCcw,
  Scissors,
  X,
} from 'lucide-react';

export interface GridSliceModalProps {
  open: boolean;
  imageUrl: string;
  imageWidth?: number;
  imageHeight?: number;
  initialGridSize?: 2 | 3 | 4 | 5;
  busy?: boolean;
  onClose: () => void;
  onConfirmSlice: (
    rows: 2 | 3 | 4 | 5,
    cols: 2 | 3 | 4 | 5,
    rowSplits: number[],
    colSplits: number[],
    autoTrim: boolean
  ) => Promise<void> | void;
}

function buildEvenSplits(count: number): number[] {
  const splits: number[] = [];
  for (let i = 1; i < count; i += 1) {
    splits.push(Number((i / count).toFixed(4)));
  }
  return splits;
}

function clampSplit(
  splits: number[],
  index: number,
  candidate: number
): number {
  const minGap = 0.06;
  const lower = index === 0 ? 0.05 : splits[index - 1] + minGap;
  const upper =
    index === splits.length - 1 ? 0.95 : splits[index + 1] - minGap;
  const clamped = Math.max(lower, Math.min(upper, candidate));
  return Number(clamped.toFixed(4));
}

function formatSplits(splits: number[]): string {
  return splits.map((v) => v.toFixed(2)).join(', ');
}

export function GridSliceModal({
  open,
  imageUrl,
  imageWidth,
  imageHeight,
  initialGridSize = 3,
  busy = false,
  onClose,
  onConfirmSlice,
}: GridSliceModalProps) {
  const [gridSize, setGridSize] = useState<2 | 3 | 4 | 5>(initialGridSize);
  const [rowSplits, setRowSplits] = useState<number[]>(() =>
    buildEvenSplits(initialGridSize)
  );
  const [colSplits, setColSplits] = useState<number[]>(() =>
    buildEvenSplits(initialGridSize)
  );
  const [autoTrim, setAutoTrim] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({
    w: imageWidth || 1,
    h: imageHeight || 1,
  });

  const [dragging, setDragging] = useState<{
    axis: 'row' | 'col';
    index: number;
  } | null>(null);

  const stageBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (imageWidth && imageHeight && imageWidth > 0 && imageHeight > 0) {
      setNaturalSize({ w: imageWidth, h: imageHeight });
    }
  }, [imageWidth, imageHeight]);

  useEffect(() => {
    if (!open) return;
    setGridSize(initialGridSize);
    setRowSplits(buildEvenSplits(initialGridSize));
    setColSplits(buildEvenSplits(initialGridSize));
    setDragging(null);
  }, [open, initialGridSize]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, submitting, onClose]);

  const handleSelectPreset = (size: 2 | 3 | 4 | 5) => {
    setGridSize(size);
    setRowSplits(buildEvenSplits(size));
    setColSplits(buildEvenSplits(size));
  };

  const handleResetEven = () => {
    setRowSplits(buildEvenSplits(gridSize));
    setColSplits(buildEvenSplits(gridSize));
  };

  const updateSplitFromPointer = useCallback(
    (axis: 'row' | 'col', index: number, clientX: number, clientY: number) => {
      const box = stageBoxRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      if (axis === 'col') {
        const raw = (clientX - rect.left) / rect.width;
        setColSplits((prev) =>
          prev.map((val, idx) =>
            idx === index ? clampSplit(prev, index, raw) : val
          )
        );
      } else {
        const raw = (clientY - rect.top) / rect.height;
        setRowSplits((prev) =>
          prev.map((val, idx) =>
            idx === index ? clampSplit(prev, index, raw) : val
          )
        );
      }
    },
    []
  );

  const handleLinePointerDown = (
    axis: 'row' | 'col',
    index: number,
    event: ReactPointerEvent<HTMLDivElement>
  ) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging({ axis, index });
    updateSplitFromPointer(axis, index, event.clientX, event.clientY);
  };

  const handleLinePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    event.preventDefault();
    updateSplitFromPointer(
      dragging.axis,
      dragging.index,
      event.clientX,
      event.clientY
    );
  };

  const handleLinePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    setDragging(null);
  };

  const handleLineKeyDown = (
    axis: 'row' | 'col',
    index: number,
    event: ReactKeyboardEvent<HTMLDivElement>
  ) => {
    const step = event.shiftKey ? 0.05 : 0.01;
    let delta = 0;
    if (axis === 'col' && event.key === 'ArrowLeft') delta = -step;
    if (axis === 'col' && event.key === 'ArrowRight') delta = step;
    if (axis === 'row' && event.key === 'ArrowUp') delta = -step;
    if (axis === 'row' && event.key === 'ArrowDown') delta = step;
    if (delta === 0) return;
    event.preventDefault();
    if (axis === 'col') {
      setColSplits((prev) =>
        prev.map((val, idx) =>
          idx === index ? clampSplit(prev, index, val + delta) : val
        )
      );
    } else {
      setRowSplits((prev) =>
        prev.map((val, idx) =>
          idx === index ? clampSplit(prev, index, val + delta) : val
        )
      );
    }
  };

  const cells = useMemo(() => {
    const yStops = [0, ...rowSplits, 1];
    const xStops = [0, ...colSplits, 1];
    const list: Array<{
      index: number;
      leftPct: number;
      topPct: number;
      widthPct: number;
      heightPct: number;
    }> = [];
    let idx = 0;
    for (let r = 0; r < gridSize; r += 1) {
      for (let c = 0; c < gridSize; c += 1) {
        idx += 1;
        list.push({
          index: idx,
          leftPct: xStops[c] * 100,
          topPct: yStops[r] * 100,
          widthPct: (xStops[c + 1] - xStops[c]) * 100,
          heightPct: (yStops[r + 1] - yStops[r]) * 100,
        });
      }
    }
    return list;
  }, [gridSize, rowSplits, colSplits]);

  const aspectRatio = useMemo(() => {
    const ratio = naturalSize.w / Math.max(1, naturalSize.h);
    return Math.max(0.55, Math.min(1.85, ratio));
  }, [naturalSize]);

  if (!open) return null;

  const totalCells = gridSize * gridSize;
  const isBusy = busy || submitting;

  const handleConfirm = async () => {
    if (isBusy) return;
    setSubmitting(true);
    try {
      // Backend media_grid.py explicitly supports 5x5 (25-grid comic mode) while keeping 2..4 general max.
      await onConfirmSlice(
        gridSize,
        gridSize,
        rowSplits,
        colSplits,
        autoTrim
      );
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="可拖线宫格切分预览"
      data-testid="grid-slice-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Minimal Monochrome Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--ef-border)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <h3 className="text-xs font-semibold text-[var(--ef-ink)]">
              {gridSize}×{gridSize} 宫格切分
            </h3>
            <span
              data-testid="grid-slice-coordinates"
              className="truncate font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]"
            >
              x: {formatSplits(colSplits)} · y: {formatSplits(rowSplits)}
            </span>
          </div>

          <button
            type="button"
            disabled={isBusy}
            aria-label="关闭宫格切分弹窗"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-45"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Preset Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] px-4 py-2">
          <div
            role="group"
            aria-label="选择宫格切分规格"
            className="inline-flex items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5"
          >
            {(
              [
                { size: 2 as const, label: '2×2', icon: Grid2X2 },
                { size: 3 as const, label: '3×3', icon: Grid3X3 },
                { size: 4 as const, label: '4×4', icon: LayoutGrid },
                { size: 5 as const, label: '5×5', icon: LayoutGrid },
              ] as const
            ).map((preset) => {
              const Icon = preset.icon;
              const active = gridSize === preset.size;
              return (
                <button
                  key={preset.size}
                  type="button"
                  data-testid={`grid-preset-${preset.size}x${preset.size}`}
                  aria-pressed={active}
                  disabled={isBusy}
                  onClick={() => handleSelectPreset(preset.size)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-mono-tabular text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {preset.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={isBusy}
            onClick={handleResetEven}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
          >
            <RotateCcw className="h-3 w-3" />
            复位
          </button>
        </div>

        {/* Interactive Image + Draggable Studio Blue Cutlines Stage */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto bg-[var(--ef-bg)] px-3 py-3 sm:px-5 sm:py-4">
          <div
            ref={stageBoxRef}
            data-testid="grid-slice-stage"
            className="ef-checkerboard relative max-h-[340px] w-full max-w-[400px] select-none overflow-hidden rounded-xl border border-[var(--ef-border)] shadow-[var(--ef-shadow-card)]"
            style={{ aspectRatio: String(aspectRatio) }}
          >
            <img
              src={imageUrl}
              alt="待切分底图"
              draggable={false}
              onLoad={(event) => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                }
              }}
              className="pointer-events-none h-full w-full object-fill"
            />

            {cells.map((cell) => (
              <div
                key={`cell-${cell.index}`}
                className="pointer-events-none absolute flex items-start justify-start p-1"
                style={{
                  left: `${cell.leftPct}%`,
                  top: `${cell.topPct}%`,
                  width: `${cell.widthPct}%`,
                  height: `${cell.heightPct}%`,
                }}
              >
                <span
                  data-photo-scrim="true"
                  className="rounded bg-black/60 px-1.5 py-0.5 font-mono-tabular text-[9px] font-medium text-white"
                >
                  {cell.index}
                </span>
              </div>
            ))}

            {/* Vertical Cutlines */}
            {colSplits.map((split, idx) => {
              const isActive =
                dragging?.axis === 'col' && dragging.index === idx;
              return (
                <div
                  key={`col-line-${idx}`}
                  role="slider"
                  tabIndex={0}
                  aria-label={`垂直切分线 X${idx + 1}`}
                  aria-orientation="horizontal"
                  aria-valuemin={5}
                  aria-valuemax={95}
                  aria-valuenow={Math.round(split * 100)}
                  data-testid={`grid-col-handle-${idx}`}
                  onPointerDown={(e) => handleLinePointerDown('col', idx, e)}
                  onPointerMove={handleLinePointerMove}
                  onPointerUp={handleLinePointerUp}
                  onPointerCancel={handleLinePointerUp}
                  onKeyDown={(e) => handleLineKeyDown('col', idx, e)}
                  style={{ left: `${split * 100}%` }}
                  className="group absolute inset-y-0 z-20 -ml-2.5 flex w-5 cursor-ew-resize touch-none items-center justify-center focus:outline-none"
                >
                  <span
                    className={`h-full w-[1.5px] shadow-[0_0_0_1px_rgba(255,255,255,0.85)] transition-colors ${
                      isActive
                        ? 'bg-[var(--ef-accent)]'
                        : 'bg-[#2563EB] group-hover:bg-[var(--ef-accent)]'
                    }`}
                  />
                  <span className="absolute bottom-1.5 rounded-full border border-white bg-[var(--ef-primary)] px-1.5 py-0.5 font-mono-tabular text-[9px] font-medium text-[var(--ef-primary-ink)] shadow-sm">
                    {split.toFixed(2)}
                  </span>
                </div>
              );
            })}

            {/* Horizontal Cutlines */}
            {rowSplits.map((split, idx) => {
              const isActive =
                dragging?.axis === 'row' && dragging.index === idx;
              return (
                <div
                  key={`row-line-${idx}`}
                  role="slider"
                  tabIndex={0}
                  aria-label={`水平切分线 Y${idx + 1}`}
                  aria-orientation="vertical"
                  aria-valuemin={5}
                  aria-valuemax={95}
                  aria-valuenow={Math.round(split * 100)}
                  data-testid={`grid-row-handle-${idx}`}
                  onPointerDown={(e) => handleLinePointerDown('row', idx, e)}
                  onPointerMove={handleLinePointerMove}
                  onPointerUp={handleLinePointerUp}
                  onPointerCancel={handleLinePointerUp}
                  onKeyDown={(e) => handleLineKeyDown('row', idx, e)}
                  style={{ top: `${split * 100}%` }}
                  className="group absolute inset-x-0 z-20 -mt-2.5 flex h-5 cursor-ns-resize touch-none items-center justify-center focus:outline-none"
                >
                  <span
                    className={`h-[1.5px] w-full shadow-[0_0_0_1px_rgba(255,255,255,0.85)] transition-colors ${
                      isActive
                        ? 'bg-[var(--ef-accent)]'
                        : 'bg-[#2563EB] group-hover:bg-[var(--ef-accent)]'
                    }`}
                  />
                  <span className="absolute right-1.5 rounded-full border border-white bg-[var(--ef-primary)] px-1.5 py-0.5 font-mono-tabular text-[9px] font-medium text-[var(--ef-primary-ink)] shadow-sm">
                    {split.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer Controls */}
        <div className="space-y-3 border-t border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-[var(--ef-ink)]">
              自动裁去黑边
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={autoTrim}
              aria-label="自动裁去黑边"
              data-testid="grid-slice-auto-trim-toggle"
              disabled={isBusy}
              onClick={() => setAutoTrim((v) => !v)}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                autoTrim
                  ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)]'
                  : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full transition-transform ${
                  autoTrim
                    ? 'translate-x-4 bg-[var(--ef-primary-ink)]'
                    : 'translate-x-0.5 bg-[var(--ef-ink-muted)]'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-45"
            >
              取消
            </button>
            <button
              type="button"
              disabled={isBusy}
              data-testid="grid-slice-confirm-btn"
              onClick={() => void handleConfirm()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
            >
              {isBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Scissors className="h-3.5 w-3.5" />
              )}
              {isBusy ? '切分中…' : `切分并回写 SKU 目录 (${totalCells} 格)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
