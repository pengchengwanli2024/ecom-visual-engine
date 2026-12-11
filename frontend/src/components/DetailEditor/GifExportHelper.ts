import type { DesignElement, EditableTextLayer } from '../../types/workbench';

export const MAX_GIF_FRAMES = 24;
export const MAX_GIF_DIM = 720;
export const MIN_GIF_DELAY_MS = 50;
export const MAX_GIF_DELAY_MS = 2000;
export const MAX_GIF_BYTES = 10 * 1024 * 1024;

export type GifMotionPreset = 'zoom_pulse' | 'pan_showcase' | 'badge_flash';

export interface GifExportConfig {
  frameCount?: number;
  delayMs?: number;
  maxDim?: number;
  motion?: GifMotionPreset;
  backgroundColor?: string;
}

export interface GifExportResult {
  bytes: Uint8Array;
  dataUrl: string;
  frameCount: number;
  width: number;
  height: number;
  delayMs: number;
  byteLength: number;
}

export function clampGifParams(config: GifExportConfig = {}): {
  frameCount: number;
  delayMs: number;
  maxDim: number;
  motion: GifMotionPreset;
} {
  const rawFrames = Math.round(config.frameCount ?? 12);
  const rawDelay = Math.round(config.delayMs ?? 140);
  const rawDim = Math.round(config.maxDim ?? 480);
  const frameCount = Math.max(2, Math.min(MAX_GIF_FRAMES, Number.isFinite(rawFrames) ? rawFrames : 12));
  const delayMs = Math.max(
    MIN_GIF_DELAY_MS,
    Math.min(MAX_GIF_DELAY_MS, Number.isFinite(rawDelay) ? rawDelay : 140)
  );
  const maxDim = Math.max(64, Math.min(MAX_GIF_DIM, Number.isFinite(rawDim) ? rawDim : 480));
  const motion: GifMotionPreset =
    config.motion === 'pan_showcase' || config.motion === 'badge_flash'
      ? config.motion
      : 'zoom_pulse';
  return { frameCount, delayMs, maxDim, motion };
}

/**
 * Pure TypeScript 256-color palette (6x6x6 RGB cube + 40 grayscale levels)
 * for deterministic zero-dependency client-side GIF89a encoding.
 */
function buildPalette256(): { paletteBytes: Uint8Array; mapRgb: (r: number, g: number, b: number) => number } {
  const paletteBytes = new Uint8Array(256 * 3);
  const levels = [0, 51, 102, 153, 204, 255];
  let idx = 0;
  for (let r = 0; r < 6; r += 1) {
    for (let g = 0; g < 6; g += 1) {
      for (let b = 0; b < 6; b += 1) {
        paletteBytes[idx * 3] = levels[r];
        paletteBytes[idx * 3 + 1] = levels[g];
        paletteBytes[idx * 3 + 2] = levels[b];
        idx += 1;
      }
    }
  }
  // Remaining 40 slots: smooth grayscale ramp
  for (let i = 0; i < 40; i += 1) {
    const v = Math.round((i / 39) * 255);
    paletteBytes[idx * 3] = v;
    paletteBytes[idx * 3 + 1] = v;
    paletteBytes[idx * 3 + 2] = v;
    idx += 1;
  }

  const mapRgb = (r: number, g: number, b: number): number => {
    // Near-grayscale fast path uses the 40-step ramp for cleaner monochrome studios
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC - minC <= 10) {
      const gray = Math.round((r + g + b) / 3);
      return 216 + Math.max(0, Math.min(39, Math.round((gray / 255) * 39)));
    }
    const ri = Math.round((r / 255) * 5);
    const gi = Math.round((g / 255) * 5);
    const bi = Math.round((b / 255) * 5);
    return ri * 36 + gi * 6 + bi;
  };

  return { paletteBytes, mapRgb };
}

function lzwEncodeIndices(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const maxTableSize = 4096;

  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  let dict = new Map<number, number>();

  const outBytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;

  const writeBits = (code: number, size: number) => {
    bitBuffer |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      outBytes.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };

  const resetDict = () => {
    dict = new Map<number, number>();
    codeSize = minCodeSize + 1;
    nextCode = endCode + 1;
  };

  writeBits(clearCode, codeSize);
  let prefix = indices.length > 0 ? indices[0] : 0;

  for (let i = 1; i < indices.length; i += 1) {
    const k = indices[i];
    const key = (prefix << 12) | k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
    } else {
      writeBits(prefix, codeSize);
      if (nextCode < maxTableSize) {
        dict.set(key, nextCode);
        nextCode += 1;
        if (nextCode > 1 << codeSize && codeSize < 12) {
          codeSize += 1;
        }
      } else {
        writeBits(clearCode, codeSize);
        resetDict();
      }
      prefix = k;
    }
  }

  if (indices.length > 0) {
    writeBits(prefix, codeSize);
  }
  writeBits(endCode, codeSize);
  if (bitCount > 0) {
    outBytes.push(bitBuffer & 0xff);
  }

  // Pack into GIF sub-blocks (max 255 bytes per block)
  const subBlocks: number[] = [minCodeSize];
  for (let offset = 0; offset < outBytes.length; offset += 255) {
    const chunk = outBytes.slice(offset, offset + 255);
    subBlocks.push(chunk.length, ...chunk);
  }
  subBlocks.push(0); // block terminator
  return new Uint8Array(subBlocks);
}

export function encodeRgbaFramesToGif(
  frames: ImageData[],
  width: number,
  height: number,
  delayMs: number
): Uint8Array {
  if (frames.length === 0) {
    throw new Error('至少需要 1 帧图像');
  }
  if (frames.length > MAX_GIF_FRAMES) {
    throw new Error(`GIF 帧数不能超过 ${MAX_GIF_FRAMES} 帧`);
  }
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new Error('GIF 宽高像素尺寸必须为正整数');
  }
  if (width > MAX_GIF_DIM || height > MAX_GIF_DIM) {
    throw new Error(`GIF 最大边长不能超过 ${MAX_GIF_DIM}px`);
  }

  const safeDelay = Number.isFinite(delayMs) ? Math.round(delayMs) : MIN_GIF_DELAY_MS;
  const boundedDelay = Math.max(MIN_GIF_DELAY_MS, Math.min(MAX_GIF_DELAY_MS, safeDelay));
  const delayCentiseconds = Math.max(5, Math.min(200, Math.round(boundedDelay / 10)));
  const { paletteBytes, mapRgb } = buildPalette256();

  const chunks: number[] = [];
  const pushBytes = (arr: ArrayLike<number>) => {
    for (let i = 0; i < arr.length; i += 1) {
      chunks.push(arr[i] & 0xff);
    }
  };
  const pushU16 = (val: number) => {
    chunks.push(val & 0xff, (val >> 8) & 0xff);
  };

  // Header: GIF89a
  pushBytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  // Logical Screen Descriptor
  pushU16(width);
  pushU16(height);
  chunks.push(0xf7, 0x00, 0x00); // Global Color Table flag=1, 8-bit color, size=7 (256 colors)
  pushBytes(paletteBytes);

  // Netscape 2.0 Looping Application Extension (loop forever)
  pushBytes([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00,
  ]);

  const pixelCount = width * height;
  const indices = new Uint8Array(pixelCount);

  for (const frame of frames) {
    // Graphic Control Extension
    chunks.push(0x21, 0xf9, 0x04, 0x04);
    pushU16(delayCentiseconds);
    chunks.push(0x00, 0x00);

    // Image Descriptor
    chunks.push(0x2c);
    pushU16(0);
    pushU16(0);
    pushU16(width);
    pushU16(height);
    chunks.push(0x00);

    const data = frame.data;
    for (let p = 0; p < pixelCount; p += 1) {
      const off = p * 4;
      indices[p] = mapRgb(data[off], data[off + 1], data[off + 2]);
    }
    const lzw = lzwEncodeIndices(indices, 8);
    pushBytes(lzw);

    if (chunks.length > MAX_GIF_BYTES) {
      throw new Error('生成 GIF 体积超过 10MB 上限');
    }
  }

  chunks.push(0x3b); // Trailer
  const result = new Uint8Array(chunks);
  if (result.byteLength > MAX_GIF_BYTES) {
    throw new Error('生成 GIF 体积超过 10MB 上限');
  }
  return result;
}

export function exportStudioShowcaseGif(options: {
  imageElement: HTMLImageElement;
  artboardWidth: number;
  artboardHeight: number;
  layers?: EditableTextLayer[];
  elements?: DesignElement[];
  config?: GifExportConfig;
}): GifExportResult {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('GIF 导出仅支持在浏览器环境运行');
  }

  const { frameCount, delayMs, maxDim, motion } = clampGifParams(options.config);
  const srcW = Math.max(64, options.artboardWidth);
  const srcH = Math.max(64, options.artboardHeight);
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const outW = Math.max(64, Math.round(srcW * scale));
  const outH = Math.max(64, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas2D 上下文不可用');
  }

  const bgColor = options.config?.backgroundColor || '#F5F5F5';
  const frames: ImageData[] = [];

  for (let i = 0; i < frameCount; i += 1) {
    const phase = (i / frameCount) * Math.PI * 2;
    const wave = (Math.sin(phase) + 1) * 0.5;

    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, outW, outH);

    let zoom = 1;
    let panX = 0;
    let panY = 0;
    if (motion === 'zoom_pulse') {
      zoom = 1 + 0.045 * wave;
    } else if (motion === 'pan_showcase') {
      zoom = 1.06;
      panX = Math.sin(phase) * outW * 0.025;
      panY = Math.cos(phase) * outH * 0.015;
    }

    const fitScale = Math.min(
      outW / Math.max(1, options.imageElement.naturalWidth || outW),
      outH / Math.max(1, options.imageElement.naturalHeight || outH)
    );
    const drawW = (options.imageElement.naturalWidth || outW) * fitScale * zoom;
    const drawH = (options.imageElement.naturalHeight || outH) * fitScale * zoom;
    const drawX = (outW - drawW) / 2 + panX;
    const drawY = (outH - drawH) / 2 + panY;

    ctx.drawImage(options.imageElement, drawX, drawY, drawW, drawH);

    // Subtle overlay render of visible elements and text layers
    const ratioX = outW / srcW;
    const ratioY = outH / srcH;

    for (const el of options.elements || []) {
      if (el.visible === false) continue;
      if (el.kind === 'sticker') continue;
      const ex = el.x * ratioX;
      const ey = el.y * ratioY;
      const ew = el.width * ratioX;
      const eh = el.height * ratioY;
      const pulseScale = motion === 'badge_flash' ? 1 + 0.06 * wave : 1;
      ctx.save();
      ctx.globalAlpha = el.opacity ?? 1;
      ctx.translate(ex + ew / 2, ey + eh / 2);
      ctx.scale(pulseScale, pulseScale);
      ctx.fillStyle = el.fill || '#111315';
      ctx.beginPath();
      const rad = Math.min(ew / 2, eh / 2, (el.corner_radius ?? 10) * ratioX);
      ctx.roundRect(-ew / 2, -eh / 2, ew, eh, rad);
      ctx.fill();
      if (el.text) {
        ctx.fillStyle = el.text_color || '#FFFFFF';
        ctx.font = `700 ${Math.max(10, Math.round((el.font_size || 14) * ratioX))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(el.text, 0, 0, Math.max(20, ew - 8));
      }
      ctx.restore();
    }

    for (const layer of options.layers || []) {
      if (layer.visible === false || !layer.text.trim()) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity ?? 1;
      ctx.fillStyle = layer.fill || '#111315';
      const fontSize = Math.max(10, Math.round(layer.font_size * ratioX));
      ctx.font = `${layer.font_weight >= 600 ? '700' : '500'} ${fontSize}px sans-serif`;
      ctx.textBaseline = 'top';
      ctx.textAlign = layer.align || 'left';
      const tx =
        layer.align === 'center'
          ? (layer.x + layer.width / 2) * ratioX
          : layer.align === 'right'
            ? (layer.x + layer.width) * ratioX
            : layer.x * ratioX;
      ctx.fillText(layer.text.split('\n')[0] || '', tx, layer.y * ratioY, layer.width * ratioX);
      ctx.restore();
    }

    ctx.restore();
    frames.push(ctx.getImageData(0, 0, outW, outH));
  }

  const bytes = encodeRgbaFramesToGif(frames, outW, outH, delayMs);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const dataUrl = `data:image/gif;base64,${btoa(binary)}`;

  return {
    bytes,
    dataUrl,
    frameCount,
    width: outW,
    height: outH,
    delayMs,
    byteLength: bytes.byteLength,
  };
}
