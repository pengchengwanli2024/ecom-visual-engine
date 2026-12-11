import { useEffect, useRef, useState } from 'react';
import { Box, Download, Loader2, Save, X } from 'lucide-react';

export type MockupTemplateId = 'packaging' | 'tote' | 'desk' | 'giftbox';

export interface MockupTemplateMeta {
  id: MockupTemplateId;
  label: string;
  subtitle: string;
}

export const PHYSICAL_MOCKUP_TEMPLATES: MockupTemplateMeta[] = [
  { id: 'packaging', label: '包装盒 Packaging', subtitle: '硬质纸盒正面贴图 + 3D 侧棱阴影' },
  { id: 'tote', label: '帆布袋 Tote', subtitle: '棉麻手提袋织物叠印 + 柔光接触影' },
  { id: 'desk', label: '桌面陈列 Desk', subtitle: '极简展台立面透视 + 地面接触投影' },
  { id: 'giftbox', label: '极简礼盒 Giftbox', subtitle: '哑光礼盒盖面压印 + 顶角微光' },
];

export interface PhysicalMockupModalProps {
  open: boolean;
  imageElement: HTMLImageElement;
  productName?: string;
  onClose: () => void;
  onSaveMockupPng?: (dataUrl: string, fileName: string) => Promise<boolean>;
  onNotify?: (notice: { type: 'info' | 'error'; text: string }) => void;
}

function drawMockupScene(
  canvas: HTMLCanvasElement,
  imageElement: HTMLImageElement,
  template: MockupTemplateId,
  options: {
    backdrop: string;
    shadowStrength: number;
    artScale: number;
    labelText: string;
  }
) {
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
    return;
  }
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    return;
  }
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  // Studio backdrop gradient
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  if (options.backdrop === '#1A1A1A') {
    grad.addColorStop(0, '#222428');
    grad.addColorStop(1, '#121316');
  } else if (options.backdrop === '#E8E8E8') {
    grad.addColorStop(0, '#F0F1F4');
    grad.addColorStop(1, '#DFE2E8');
  } else {
    grad.addColorStop(0, '#FAFAFB');
    grad.addColorStop(1, '#ECEEF2');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Floor plane horizon
  const floorY = Math.round(h * 0.76);
  ctx.fillStyle =
    options.backdrop === '#1A1A1A'
      ? 'rgba(255,255,255,0.03)'
      : 'rgba(17,19,21,0.03)';
  ctx.fillRect(0, floorY, w, h - floorY);

  // Contact shadow
  ctx.save();
  ctx.fillStyle = `rgba(0, 0, 0, ${Math.max(0.08, Math.min(0.45, options.shadowStrength))})`;
  ctx.filter = 'blur(18px)';
  ctx.beginPath();
  ctx.ellipse(w * 0.5, floorY + 10, w * 0.27, 18, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const drawProductArtwork = (
    x: number,
    y: number,
    boxW: number,
    boxH: number,
    skewY = 0
  ) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, boxW, boxH);
    ctx.clip();
    if (skewY !== 0) {
      ctx.transform(1, skewY, 0, 1, 0, 0);
    }
    const iw = Math.max(1, imageElement.naturalWidth || boxW);
    const ih = Math.max(1, imageElement.naturalHeight || boxH);
    const fit = Math.min(boxW / iw, boxH / ih) * options.artScale;
    const dw = iw * fit;
    const dh = ih * fit;
    ctx.drawImage(imageElement, x + (boxW - dw) / 2, y + (boxH - dh) / 2, dw, dh);
    ctx.restore();
  };

  if (template === 'packaging') {
    // 3D Packaging Box (front face + angled right spine)
    const fx = Math.round(w * 0.25);
    const fy = Math.round(h * 0.16);
    const fw = Math.round(w * 0.42);
    const fh = Math.round(h * 0.59);
    const sideW = Math.round(w * 0.1);
    const lift = Math.round(h * 0.045);

    // Front face
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(fx, fy, fw, fh);
    drawProductArtwork(fx + 16, fy + 16, fw - 32, fh - 48);

    // Top bevel highlight
    ctx.fillStyle = '#F3F4F6';
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(fx + sideW, fy - lift);
    ctx.lineTo(fx + fw + sideW, fy - lift);
    ctx.lineTo(fx + fw, fy);
    ctx.closePath();
    ctx.fill();

    // Right perspective spine
    ctx.fillStyle = '#D7DCE3';
    ctx.beginPath();
    ctx.moveTo(fx + fw, fy);
    ctx.lineTo(fx + fw + sideW, fy - lift);
    ctx.lineTo(fx + fw + sideW, fy + fh - lift);
    ctx.lineTo(fx + fw, fy + fh);
    ctx.closePath();
    ctx.fill();

    // Crisp hairline edges
    ctx.strokeStyle = 'rgba(17,19,21,0.14)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(fx, fy, fw, fh);
  } else if (template === 'tote') {
    // Canvas Tote Bag with handles
    const bx = Math.round(w * 0.29);
    const by = Math.round(h * 0.29);
    const bw = Math.round(w * 0.42);
    const bh = Math.round(h * 0.48);

    // Handles
    ctx.strokeStyle = '#DDD6CA';
    ctx.lineWidth = 12;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(w * 0.5, by + 4, bw * 0.24, Math.PI, 0);
    ctx.stroke();

    // Tote body
    ctx.fillStyle = '#EDE8DF';
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(17,19,21,0.12)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Woven fabric shading
    const foldGrad = ctx.createLinearGradient(bx, by, bx + bw, by);
    foldGrad.addColorStop(0, 'rgba(0,0,0,0.06)');
    foldGrad.addColorStop(0.25, 'rgba(255,255,255,0.08)');
    foldGrad.addColorStop(0.75, 'rgba(0,0,0,0.02)');
    foldGrad.addColorStop(1, 'rgba(0,0,0,0.08)');
    ctx.fillStyle = foldGrad;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 14);
    ctx.fill();

    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    drawProductArtwork(bx + 26, by + 28, bw - 52, bh - 56);
    ctx.restore();
  } else if (template === 'desk') {
    // Architectural Desk Plinth + Framed Display Card
    const px = Math.round(w * 0.22);
    const py = Math.round(h * 0.65);
    const pw = Math.round(w * 0.56);
    const ph = Math.round(h * 0.13);

    // Pedestal
    ctx.fillStyle = options.backdrop === '#1A1A1A' ? '#2A2D34' : '#E5E7EB';
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 10);
    ctx.fill();

    // Display standee card
    const cx = Math.round(w * 0.29);
    const cy = Math.round(h * 0.15);
    const cw = Math.round(w * 0.42);
    const ch = Math.round(h * 0.52);
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.roundRect(cx, cy, cw, ch, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(17,19,21,0.12)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    drawProductArtwork(cx + 14, cy + 14, cw - 28, ch - 28);
  } else {
    // Minimal Matte Giftbox
    const gx = Math.round(w * 0.22);
    const gy = Math.round(h * 0.22);
    const gw = Math.round(w * 0.56);
    const gh = Math.round(h * 0.52);

    ctx.fillStyle = '#181A1E';
    ctx.beginPath();
    ctx.roundRect(gx, gy, gw, gh, 16);
    ctx.fill();

    // Inner lid rim
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(gx + 14, gy + 14, gw - 28, gh - 28);

    drawProductArtwork(gx + 28, gy + 24, gw - 56, gh - 64);

    if (options.labelText) {
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.font = '500 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(options.labelText, w * 0.5, gy + gh - 22, gw - 48);
    }
  }
}

export function PhysicalMockupModal({
  open,
  imageElement,
  productName,
  onClose,
  onSaveMockupPng,
  onNotify,
}: PhysicalMockupModalProps) {
  const [template, setTemplate] = useState<MockupTemplateId>('packaging');
  const [backdrop, setBackdrop] = useState<'#F5F5F5' | '#E8E8E8' | '#1A1A1A'>('#F5F5F5');
  const [shadowStrength, setShadowStrength] = useState(0.24);
  const [artScale, setArtScale] = useState(0.92);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawMockupScene(canvas, imageElement, template, {
      backdrop,
      shadowStrength,
      artScale,
      labelText: productName || 'EcomFlow Studio Edition',
    });
  }, [open, imageElement, template, backdrop, shadowStrength, artScale, productName]);

  if (!open) return null;

  const exportHiRes = async (persistToSku: boolean) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const hiRes = document.createElement('canvas');
    hiRes.width = 1280;
    hiRes.height = 960;
    drawMockupScene(hiRes, imageElement, template, {
      backdrop,
      shadowStrength,
      artScale,
      labelText: productName || 'EcomFlow Studio Edition',
    });
    const dataUrl = hiRes.toDataURL('image/png');
    const fileName = `mockup_${template}_2x.png`;

    if (persistToSku && onSaveMockupPng) {
      setSaving(true);
      try {
        const ok = await onSaveMockupPng(dataUrl, fileName);
        if (ok) {
          onNotify?.({ type: 'info', text: `已保存实物样机（${template}）至 SKU 产物` });
        }
      } finally {
        setSaving(false);
      }
      return;
    }

    const link = document.createElement('a');
    link.download = fileName;
    link.href = dataUrl;
    link.click();
    onNotify?.({ type: 'info', text: `已导出实物样机 PNG（1280×960）` });
  };

  return (
    <div
      data-testid="physical-mockup-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="实物效果样机合成"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-5 py-3">
          <div className="flex items-center gap-2">
            <Box className="h-4 w-4 text-[var(--ef-ink)]" />
            <span className="text-sm font-semibold">实物效果样机</span>
            <span className="rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              Canvas2D 零费用预览
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭实物样机弹窗"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-4 sm:p-5 md:grid-cols-12">
          <div className="flex items-center justify-center overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] p-3 md:col-span-8">
            <canvas
              ref={canvasRef}
              width={640}
              height={480}
              className="max-h-[380px] w-full rounded-lg object-contain shadow-sm"
            />
          </div>

          <div className="flex flex-col justify-between gap-4 md:col-span-4">
            <div className="space-y-3">
              <div className="text-xs font-semibold text-[var(--ef-ink)]">样机模板</div>
              <div className="space-y-1.5">
                {PHYSICAL_MOCKUP_TEMPLATES.map((item) => {
                  const active = template === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`mockup-template-${item.id}`}
                      onClick={() => setTemplate(item.id)}
                      className={`flex w-full flex-col rounded-xl border px-3 py-2 text-left transition-colors ${
                        active
                          ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      <span className="text-xs font-semibold text-[var(--ef-ink)]">
                        {item.label}
                      </span>
                      <span className="mt-0.5 text-[10px] text-[var(--ef-ink-muted)]">
                        {item.subtitle}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2 border-t border-[var(--ef-border)] pt-3">
                <div className="flex items-center justify-between text-[11px] text-[var(--ef-ink-secondary)]">
                  <span>场景底色</span>
                  <div className="flex gap-1.5">
                    {(['#F5F5F5', '#E8E8E8', '#1A1A1A'] as const).map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        aria-label={`样机底色 ${hex}`}
                        onClick={() => setBackdrop(hex)}
                        className={`h-5 w-5 rounded-full border ${
                          backdrop === hex
                            ? 'border-[var(--ef-accent)] ring-2 ring-[var(--ef-accent-border)]'
                            : 'border-[var(--ef-border-strong)]'
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </div>
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  接触阴影 {Math.round(shadowStrength * 100)}%
                  <input
                    type="range"
                    min={0.08}
                    max={0.45}
                    step={0.02}
                    value={shadowStrength}
                    onChange={(e) => setShadowStrength(Number(e.target.value))}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
                <label className="block text-[11px] text-[var(--ef-ink-secondary)]">
                  画面贴合比例 {Math.round(artScale * 100)}%
                  <input
                    type="range"
                    min={0.65}
                    max={1.15}
                    step={0.02}
                    value={artScale}
                    onChange={(e) => setArtScale(Number(e.target.value))}
                    className="mt-1 w-full accent-[var(--ef-primary)]"
                  />
                </label>
              </div>
            </div>

            <div className="flex flex-col gap-2 border-t border-[var(--ef-border)] pt-3">
              {onSaveMockupPng && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void exportHiRes(true)}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存至 SKU 产物
                </button>
              )}
              <button
                type="button"
                data-testid="mockup-export-png-btn"
                onClick={() => void exportHiRes(false)}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                导出 2x PNG
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
