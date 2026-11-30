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
