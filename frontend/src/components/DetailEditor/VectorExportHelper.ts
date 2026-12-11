import type { DesignElement, EditableTextLayer } from '../../types/workbench';

export interface VectorExportOptions {
  width: number;
  height: number;
  layers: EditableTextLayer[];
  elements: DesignElement[];
  backgroundColor?: string | null;
  brandName?: string;
  productName?: string;
  includeContourFrame?: boolean;
}

const SAFE_HEX_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_RGB_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/;

export function escapeXml(raw: unknown): string {
  const str = String(raw ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeSvgColor(raw: unknown, fallback = '#111315'): string {
  const value = String(raw ?? '').trim();
  if (!value) return fallback;
  if (value === 'transparent' || value === 'none') return value;
  if (SAFE_HEX_RE.test(value) || SAFE_RGB_RE.test(value)) return value;
  return fallback;
}

export function safeSvgNum(raw: unknown, fallback = 0, min = -10000, max = 10000): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n * 100) / 100));
}

function renderElementSvg(el: DesignElement): string {
  if (el.visible === false) return '';
  const x = safeSvgNum(el.x, 0);
  const y = safeSvgNum(el.y, 0);
  const w = safeSvgNum(el.width, 120, 4, 8192);
  const h = safeSvgNum(el.height, 44, 2, 8192);
  const rot = safeSvgNum(el.rotation, 0, -360, 360);
  const opacity = safeSvgNum(el.opacity, 1, 0, 1);
  const fill = sanitizeSvgColor(el.fill, '#111315');
  const stroke = el.stroke && el.stroke !== 'transparent' ? sanitizeSvgColor(el.stroke, 'none') : 'none';
  const strokeWidth = safeSvgNum(el.stroke_width, 0, 0, 32);
  const textColor = sanitizeSvgColor(el.text_color, '#FFFFFF');
  const rx = safeSvgNum(el.corner_radius, 12, 0, 256);
  const fontSize = safeSvgNum(el.font_size, 15, 8, 240);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const transformAttr = rot !== 0 ? ` transform="rotate(${rot} ${cx} ${cy})"` : '';

  if (el.kind === 'sticker') {
    // Emit clean vector frame placeholder with escaped label (never embed unsafe raw external scripts)
    return `<g opacity="${opacity}"${transformAttr}>
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="none" stroke="#2563EB" stroke-width="1.5" stroke-dasharray="6 4"/>
  <text x="${cx}" y="${cy}" fill="#2563EB" font-size="12" font-family="Plus Jakarta Sans, sans-serif" text-anchor="middle" dominant-baseline="central">${escapeXml(el.name || '图层贴纸')}</text>
</g>`;
  }

  if (el.kind === 'price_tag') {
    const currency = escapeXml(el.currency ?? '¥');
    const price = escapeXml(el.text || '99');
    const sub = escapeXml(el.sub_text || '限时特惠');
    const orig = el.original_price ? escapeXml(el.original_price) : '';
    const formatted = el.currency === '₽' ? `${price} ${currency}` : `${currency}${price}`;
    return `<g opacity="${opacity}"${transformAttr}>
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>
  <rect x="${x + 10}" y="${y + 8}" width="${Math.max(40, w - 20)}" height="20" rx="6" fill="${sanitizeSvgColor(el.fill_secondary, '#EFF6FF')}"/>
  <text x="${cx}" y="${y + 18}" fill="#111827" font-size="11" font-weight="700" font-family="Plus Jakarta Sans, sans-serif" text-anchor="middle" dominant-baseline="central">${sub}</text>
  <text x="${cx}" y="${y + h * 0.56}" fill="${textColor}" font-size="${fontSize}" font-weight="700" font-family="Plus Jakarta Sans, sans-serif" text-anchor="middle" dominant-baseline="central">${formatted}</text>
  ${orig ? `<text x="${cx}" y="${y + h - 12}" fill="rgba(255,255,255,0.78)" font-size="11" text-decoration="line-through" font-family="Plus Jakarta Sans, sans-serif" text-anchor="middle" dominant-baseline="central">${orig}</text>` : ''}
</g>`;
  }

  if (el.kind === 'callout') {
    const dir = el.callout_direction === 'left' ? 'left' : 'right';
    const accent = sanitizeSvgColor(el.stroke, '#2563EB');
    const pillW = Math.max(80, w - 48);
    const pillH = Math.max(26, h - 8);
    const midY = y + h / 2;
    const dotX = dir === 'right' ? x + 8 : x + w - 8;
    const lineEndX = dir === 'right' ? x + 44 : x + w - 44;
    const pillX = dir === 'right' ? x + 44 : x + 4;
    const pillY = y + (h - pillH) / 2;
    return `<g opacity="${opacity}"${transformAttr}>
  <line x1="${dotX}" y1="${midY}" x2="${lineEndX}" y2="${midY}" stroke="${accent}" stroke-width="${Math.max(1.5, strokeWidth)}" stroke-linecap="round"/>
  <circle cx="${dotX}" cy="${midY}" r="4" fill="${accent}"/>
  <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${rx}" fill="${sanitizeSvgColor(el.fill, '#0F172A')}" stroke="${accent}" stroke-width="1.2"/>
  <text x="${pillX + pillW / 2}" y="${midY}" fill="${textColor}" font-size="${fontSize}" font-weight="600" font-family="Plus Jakarta Sans, sans-serif" text-anchor="middle" dominant-baseline="central">${escapeXml(el.text || '卖点说明')}</text>
</g>`;
  }

  if (el.shape_variant === 'circle') {
    const r = Math.min(w, h) / 2;
    return `<g opacity="${opacity}"${transformAttr}>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>
  ${el.text ? `<text x="${cx}" y="${cy}" fill="${textColor}" font-size="${fontSize}" font-weight="700" font-family="Plus Jakarta Sans, sans-serif" text-anchor="middle" dominant-baseline="central">${escapeXml(el.text)}</text>` : ''}
</g>`;
  }

  const effectiveRx = el.shape_variant === 'pill' ? h / 2 : rx;
  return `<g opacity="${opacity}"${transformAttr}>
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${effectiveRx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>
  ${el.text && el.shape_variant !== 'line' ? `<text x="${cx}" y="${cy}" fill="${textColor}" font-size="${fontSize}" font-weight="700" font-family="Plus Jakarta Sans, sans-serif" text-anchor="middle" dominant-baseline="central">${escapeXml(el.text)}</text>` : ''}
</g>`;
}

function renderTextLayerSvg(layer: EditableTextLayer): string {
  if (layer.visible === false || !layer.text.trim()) return '';
  const x = safeSvgNum(layer.x, 0);
  const y = safeSvgNum(layer.y, 0);
  const w = safeSvgNum(layer.width, 240, 20, 8192);
  const fontSize = safeSvgNum(layer.font_size, 24, 8, 300);
  const weight = safeSvgNum(layer.font_weight, 600, 100, 900);
  const rot = safeSvgNum(layer.rotation, 0, -360, 360);
  const opacity = safeSvgNum(layer.opacity, 1, 0, 1);
  const fill = sanitizeSvgColor(layer.fill, '#111315');
  const align = layer.align === 'center' || layer.align === 'right' ? layer.align : 'left';
  const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
  const anchorX = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x;
  const lineHeight = safeSvgNum(layer.line_height, 1.25, 0.8, 3);
  const fontFamily = escapeXml(
    (layer.font_family || 'Plus Jakarta Sans, PingFang SC, sans-serif').replace(/["']/g, '')
  );
  const lines = layer.text.split('\n');
  const pad = safeSvgNum(layer.background_padding, 6, 0, 64);
  const estH = Math.max(fontSize * lineHeight * lines.length, fontSize + 8);
  const hasBg = Boolean(layer.background_fill && layer.background_fill !== 'transparent');
  const bgFill = hasBg ? sanitizeSvgColor(layer.background_fill, '#111315') : '';
  const bgRx = safeSvgNum(layer.background_radius, 8, 0, 128);
  const stroke = layer.stroke && (layer.stroke_width || 0) > 0 ? sanitizeSvgColor(layer.stroke, 'none') : 'none';
  const strokeW = safeSvgNum(layer.stroke_width, 0, 0, 24);
  const transformAttr = rot !== 0 ? ` transform="rotate(${rot} ${x + w / 2} ${y + estH / 2})"` : '';

  const tspans = lines
    .map((line, idx) => {
      const dy = idx === 0 ? fontSize * 0.9 : fontSize * lineHeight;
      return `<tspan x="${anchorX}" dy="${safeSvgNum(dy)}">${escapeXml(line)}</tspan>`;
    })
    .join('');

  return `<g opacity="${opacity}"${transformAttr}>
  ${hasBg ? `<rect x="${x - pad}" y="${y - pad}" width="${w + pad * 2}" height="${estH + pad * 2}" rx="${bgRx}" fill="${bgFill}"/>` : ''}
  <text x="${anchorX}" y="${y}" fill="${fill}" font-size="${fontSize}" font-weight="${weight}" font-style="${layer.italic ? 'italic' : 'normal'}" font-family="${fontFamily}" text-anchor="${anchor}"${stroke !== 'none' && strokeW > 0 ? ` stroke="${stroke}" stroke-width="${strokeW}" paint-order="stroke"` : ''}>${tspans}</text>
</g>`;
}

export function buildVectorSvgDocument(options: VectorExportOptions): string {
  const width = safeSvgNum(options.width, 640, 64, 4096);
  const height = safeSvgNum(options.height, 640, 64, 4096);
  const bg = options.backgroundColor
    ? sanitizeSvgColor(options.backgroundColor, '#FFFFFF')
    : null;
  const titleText = escapeXml(options.productName || 'EcomFlow Studio Vector Export');
  const brandText = escapeXml(options.brandName || '');

  const contourBlock = options.includeContourFrame
    ? `<g id="product-contour-frame" opacity="0.35">
  <rect x="${Math.round(width * 0.08)}" y="${Math.round(height * 0.08)}" width="${Math.round(width * 0.84)}" height="${Math.round(height * 0.84)}" rx="24" fill="none" stroke="#94A3B8" stroke-width="1.5" stroke-dasharray="8 6"/>
  ${brandText ? `<text x="${Math.round(width * 0.1)}" y="${Math.round(height * 0.12)}" fill="#64748B" font-size="11" font-family="JetBrains Mono, monospace">${brandText}</text>` : ''}
</g>`
    : '';

  const elementsSvg = options.elements.map(renderElementSvg).filter(Boolean).join('\n');
  const layersSvg = options.layers.map(renderTextLayerSvg).filter(Boolean).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <title>${titleText}</title>
  <desc>Generated by EcomFlow Studio Vectorizer (escaped, XSS-safe SVG)</desc>
  ${bg ? `<rect width="${width}" height="${height}" fill="${bg}"/>` : ''}
  ${contourBlock}
  <g id="design-elements">
${elementsSvg}
  </g>
  <g id="text-layers">
${layersSvg}
  </g>
</svg>`;
}

export function downloadVectorSvg(
  options: VectorExportOptions,
  fileName = 'ecom_studio_vector.svg'
): { svg: string; byteLength: number } {
  const svg = buildVectorSvgDocument(options);
  const byteLength = new TextEncoder().encode(svg).byteLength;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return { svg, byteLength };
}
