export interface VirtualWindow {
  start: number;
  end: number;
  topPadding: number;
  bottomPadding: number;
  totalHeight: number;
}

export function calculateVirtualWindow({
  rowCount,
  scrollTop,
  viewportHeight,
  rowHeight,
  overscan = 4,
}: {
  rowCount: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  overscan?: number;
}): VirtualWindow {
  const safeHeight = Math.max(1, rowHeight);
  const safeOverscan = Math.max(0, Math.floor(overscan));
  const visibleStart = Math.floor(Math.max(0, scrollTop) / safeHeight);
  const visibleEnd = Math.ceil(
    (Math.max(0, scrollTop) + Math.max(0, viewportHeight)) / safeHeight
  );
  const start = Math.max(0, visibleStart - safeOverscan);
  const end = Math.min(rowCount, visibleEnd + safeOverscan + 1);
  return {
    start,
    end,
    topPadding: start * safeHeight,
    bottomPadding: Math.max(0, rowCount - end) * safeHeight,
    totalHeight: rowCount * safeHeight,
  };
}
