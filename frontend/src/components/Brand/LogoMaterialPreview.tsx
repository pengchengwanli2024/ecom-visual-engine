import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Box, Loader2 } from 'lucide-react';

export type LogoMaterialId =
  | 'anodized_aluminum'
  | 'matte_ceramic'
  | 'brushed_steel'
  | 'gold_foil';

export interface LogoMaterialSpec {
  id: LogoMaterialId;
  label: string;
  baseTop: string;
  baseBottom: string;
  markColor: string;
  highlight: string;
  finishNote: string;
}

export const LOGO_MATERIALS: LogoMaterialSpec[] = [
  {
    id: 'anodized_aluminum',
    label: '哑光阳极铝',
    baseTop: '#24272D',
    baseBottom: '#14161A',
    markColor: '#E5E7EB',
    highlight: 'rgba(255,255,255,0.22)',
    finishNote: '喷砂阳极氧化 + 激光微雕',
  },
  {
    id: 'matte_ceramic',
    label: '磨砂陶瓷',
    baseTop: '#F5F3EE',
    baseBottom: '#E3DFD6',
    markColor: '#1F2329',
    highlight: 'rgba(255,255,255,0.65)',
    finishNote: '高岭土素烧哑釉 + 凹凸压印',
  },
  {
    id: 'brushed_steel',
    label: '拉丝不锈钢',
    baseTop: '#C5CBD3',
    baseBottom: '#8E96A3',
    markColor: '#111315',
    highlight: 'rgba(255,255,255,0.52)',
    finishNote: '304 精钢拉丝 + 蚀刻填墨',
  },
  {
    id: 'gold_foil',
    label: '烫金压纹',
    baseTop: '#1A1816',
    baseBottom: '#100F0E',
    markColor: '#D4AF37',
    highlight: 'rgba(245, 210, 107, 0.36)',
    finishNote: '特种黑卡纸 + 金属烫金压凹',
  },
];

export interface LogoMaterialPreviewProps {
  brandName: string;
  initials: string;
  logoUrl?: string;
  logoDarkUrl?: string;
  primaryColor: string;
  accentColor: string;
  onSaveMaterialReference?: (dataUrl: string, materialLabel: string) => Promise<void>;
}

function drawMaterialBoxPreview(
  canvas: HTMLCanvasElement,
  spec: LogoMaterialSpec,
  initials: string,
  brandName: string,
  logoImg: HTMLImageElement | null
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

  // Soft studio surface
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#F6F7F9');
  bg.addColorStop(1, '#E9ECEF');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Contact shadow under 3D box
  ctx.save();
  ctx.fillStyle = 'rgba(17,19,21,0.20)';
  ctx.filter = 'blur(12px)';
  ctx.beginPath();
  ctx.ellipse(w * 0.5, h * 0.78, w * 0.34, 14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Isometric-ish 3D slab box
  const bx = Math.round(w * 0.16);
  const by = Math.round(h * 0.28);
  const bw = Math.round(w * 0.62);
  const bh = Math.round(h * 0.44);
  const depth = Math.round(w * 0.08);
  const lift = Math.round(h * 0.1);

  // Top face
  const topGrad = ctx.createLinearGradient(bx, by - lift, bx + bw, by);
  topGrad.addColorStop(0, spec.baseTop);
  topGrad.addColorStop(1, spec.baseBottom);
  ctx.fillStyle = topGrad;
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx + depth, by - lift);
  ctx.lineTo(bx + bw + depth, by - lift);
  ctx.lineTo(bx + bw, by);
  ctx.closePath();
  ctx.fill();

  // Brushed texture lines for steel / aluminum
  if (spec.id === 'brushed_steel' || spec.id === 'anodized_aluminum') {
    ctx.save();
    ctx.strokeStyle = spec.highlight;
    ctx.lineWidth = 0.6;
    for (let y = by + 4; y < by + bh - 4; y += 4) {
      ctx.globalAlpha = 0.08;
      ctx.beginPath();
      ctx.moveTo(bx + 2, y);
      ctx.lineTo(bx + bw - 2, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Front face
  const faceGrad = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
  faceGrad.addColorStop(0, spec.baseTop);
  faceGrad.addColorStop(1, spec.baseBottom);
  ctx.fillStyle = faceGrad;
  ctx.fillRect(bx, by, bw, bh);

  // Right side face
  ctx.fillStyle = spec.baseBottom;
  ctx.beginPath();
  ctx.moveTo(bx + bw, by);
  ctx.lineTo(bx + bw + depth, by - lift);
  ctx.lineTo(bx + bw + depth, by + bh - lift);
  ctx.lineTo(bx + bw, by + bh);
  ctx.closePath();
  ctx.fill();

  // Specular top edge highlight
  ctx.strokeStyle = spec.highlight;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx + bw, by);
  ctx.stroke();

  // Embossed Logo / Monogram mark on front face
  const cx = bx + bw / 2;
  const cy = by + bh / 2;
  if (logoImg && logoImg.naturalWidth > 0) {
    const maxLW = bw * 0.48;
    const maxLH = bh * 0.46;
    const fit = Math.min(maxLW / logoImg.naturalWidth, maxLH / logoImg.naturalHeight);
    const dw = logoImg.naturalWidth * fit;
    const dh = logoImg.naturalHeight * fit;
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.drawImage(logoImg, cx - dw / 2, cy - dh / 2, dw, dh);
    ctx.restore();
  } else {
    ctx.save();
    ctx.fillStyle = spec.markColor;
    ctx.font = '700 22px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(brandName.split('·')[0].trim().slice(0, 12) || initials, cx, cy - 4);
    ctx.globalAlpha = 0.65;
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.fillText(spec.finishNote, cx, cy + 20);
    ctx.restore();
  }
}

export function LogoMaterialPreview({
  brandName,
  initials,
  logoUrl,
  logoDarkUrl,
  primaryColor,
  accentColor,
  onSaveMaterialReference,
}: LogoMaterialPreviewProps) {
  const [materialId, setMaterialId] = useState<LogoMaterialId>('anodized_aluminum');
  const [savingRef, setSavingRef] = useState(false);
  const [loadedLogo, setLoadedLogo] = useState<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const activeSpec =
    LOGO_MATERIALS.find((item) => item.id === materialId) || LOGO_MATERIALS[0];
  const resolvedLogoUrl =
    materialId === 'matte_ceramic' || materialId === 'brushed_steel'
      ? logoDarkUrl || logoUrl
      : logoUrl || logoDarkUrl;

  useEffect(() => {
    if (typeof window === 'undefined' || !resolvedLogoUrl) {
      setLoadedLogo(null);
      return;
    }
    let cancelled = false;
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) setLoadedLogo(img);
    };
    img.onerror = () => {
      if (!cancelled) setLoadedLogo(null);
    };
    img.src = resolvedLogoUrl;
    return () => {
      cancelled = true;
    };
  }, [resolvedLogoUrl]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    drawMaterialBoxPreview(canvas, activeSpec, initials, brandName, loadedLogo);
  }, [activeSpec, initials, brandName, loadedLogo]);

  const handleSaveSnapshot = async () => {
    if (!onSaveMaterialReference || !canvasRef.current || savingRef) return;
    setSavingRef(true);
    try {
      const dataUrl = canvasRef.current.toDataURL('image/png');
      await onSaveMaterialReference(dataUrl, activeSpec.label);
    } finally {
      setSavingRef(false);
    }
  };

  return (
    <div
      data-testid="logo-material-preview"
      className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Box className="h-4 w-4 text-[var(--ef-ink)]" />
          <span className="text-xs font-semibold text-[var(--ef-ink)]">
            Logo &amp; 3D 材质预览
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {LOGO_MATERIALS.map((mat) => {
            const active = mat.id === materialId;
            return (
              <button
                key={mat.id}
                type="button"
                data-testid={`logo-material-${mat.id}`}
                aria-pressed={active}
                onClick={() => setMaterialId(mat.id)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                    : 'border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                }`}
              >
                {mat.label}
              </button>
            );
          })}
          {onSaveMaterialReference && (
            <button
              type="button"
              disabled={savingRef}
              onClick={() => void handleSaveSnapshot()}
              className="ml-1 inline-flex items-center gap-1 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-45"
            >
              {savingRef ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <BookmarkPlus className="h-3 w-3" />
              )}
              存为参考图
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {/* Card 1: Vector / Master Logo Specimen */}
        <div className="flex flex-col items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-4 text-center">
          <div
            className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-xl border border-[var(--ef-border)] shadow-sm"
            style={{
              backgroundColor: activeSpec.baseTop,
              color: activeSpec.markColor,
            }}
          >
            {resolvedLogoUrl ? (
              <img
                src={resolvedLogoUrl}
                alt="品牌主标"
                className="h-full w-full object-contain p-2"
              />
            ) : (
              <span className="font-display text-lg font-bold tracking-tight">
                {initials}
              </span>
            )}
          </div>
          <div className="mt-2.5 text-xs font-semibold text-[var(--ef-ink)]">
            {brandName.split('·')[0].trim() || initials}
          </div>
          <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
            {activeSpec.finishNote}
          </div>
        </div>

        {/* Card 2: Interactive 3D Box Material Canvas */}
        <div className="relative overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[#F5F5F5]">
          <canvas
            ref={canvasRef}
            width={320}
            height={200}
            className="h-full min-h-[140px] w-full object-cover"
          />
          <span className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-[var(--ef-glass-strong)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink)] backdrop-blur-md">
            3D 包装盒 · {activeSpec.label}
          </span>
        </div>

        {/* Card 3: Brand Tote / Hangtag Mockup Preview */}
        <div className="relative flex flex-col items-center justify-center overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[#ECEAE4] p-4">
          <div
            className="h-4 w-12 rounded-t-full border-2 border-b-0"
            style={{ borderColor: primaryColor || '#111315', opacity: 0.35 }}
          />
          <div
            className="flex h-24 w-24 flex-col items-center justify-center rounded-xl border shadow-sm transition-all"
            style={{
              background:
                materialId === 'gold_foil'
                  ? 'linear-gradient(135deg, #1E1C19 0%, #11100F 100%)'
                  : materialId === 'anodized_aluminum'
                    ? 'linear-gradient(135deg, #2A2D34 0%, #17191D 100%)'
                    : 'linear-gradient(135deg, #FAF8F4 0%, #E7E3DA 100%)',
              borderColor:
                materialId === 'gold_foil' ? '#D4AF37' : 'rgba(17,19,21,0.12)',
              color: activeSpec.markColor,
            }}
          >
            {resolvedLogoUrl ? (
              <img
                src={resolvedLogoUrl}
                alt="手提袋样机"
                className="h-10 w-10 object-contain"
              />
            ) : (
              <span className="font-display text-sm font-bold">{initials}</span>
            )}
            <span
              className="mt-1 h-0.5 w-6 rounded-full"
              style={{ backgroundColor: accentColor || '#2563EB' }}
            />
          </div>
          <span className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-[var(--ef-glass-strong)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink)] backdrop-blur-md">
            品牌手提袋 / 吊牌
          </span>
        </div>
      </div>
    </div>
  );
}
