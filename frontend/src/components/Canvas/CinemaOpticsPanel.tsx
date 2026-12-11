import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Aperture,
  Camera,
  Check,
  Copy,
  RotateCcw,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';

export interface CinemaOpticsState {
  cameraBody: string;
  lens: string;
  aperture: string;
  filmLook: string;
  orbitAngleId: string;
  lightX: number; // normalized [-1, 1]
  lightY: number; // normalized [-1, 1]
  kelvin: number; // 2800..7500
}

export interface CinemaOpticsPanelProps {
  targetNodeLabel?: string | null;
  onInjectPrompt: (compiledPrompt: string, opticsSummary: string) => void;
  onClose?: () => void;
  className?: string;
}

const CAMERA_BODIES: Array<{ id: string; tag: string; prompt: string }> = [
  {
    id: 'Arricam LT',
    tag: '35mm 电影胶片质感',
    prompt: 'shot on Arricam LT 35mm cinema camera',
  },
  {
    id: 'IMAX Film',
    tag: '70mm 超高动态画幅',
    prompt: 'shot on IMAX 70mm large-format film camera, extraordinary micro-detail',
  },
  {
    id: 'Sony Venice 2',
    tag: '8.6K 全画幅商业影棚',
    prompt: 'shot on Sony Venice 2 8.6K cinema digital sensor, clean highlight roll-off',
  },
  {
    id: 'Hasselblad X2D',
    tag: '中画幅 1 亿像素电商精拍',
    prompt: 'shot on Hasselblad X2D 100C medium format, ultra-crisp commercial product fidelity',
  },
  {
    id: 'Phase One IQ4',
    tag: '1.5 亿像素静物广告级',
    prompt: 'shot on Phase One IQ4 150MP studio back, razor-sharp material micro-texture',
  },
];

const LENSES: Array<{ id: string; tag: string; prompt: string }> = [
  {
    id: 'Cooke S4 50mm',
    tag: '温润电影焦外',
    prompt: 'Cooke S4 50mm prime lens with organic creamy bokeh',
  },
  {
    id: 'Panavision Anamorphic 40mm',
    tag: '宽银幕拉丝光斑',
    prompt: 'Panavision Anamorphic 40mm lens with subtle oval bokeh and cinematic edge falloff',
  },
  {
    id: '85mm f/2.8 Macro',
    tag: '产品细节微距特写',
    prompt: '85mm f/2.8 macro lens capturing crisp surface grain and metallic chamfer highlights',
  },
  {
    id: '35mm Architectural',
    tag: '空间场景零畸变',
    prompt: '35mm architectural tilt-shift prime lens with distortion-free vertical lines',
  },
  {
    id: '105mm Product Tele',
    tag: '空间压缩高级感',
    prompt: '105mm telephoto commercial lens with clean background compression',
  },
];

const APERTURES: Array<{ id: string; hint: string; prompt: string }> = [
  { id: 'f/1.4', hint: '极浅景深', prompt: 'f/1.4 ultra-shallow depth of field' },
  { id: 'f/2.0', hint: '奶油虚化', prompt: 'f/2.0 soft subject separation' },
  { id: 'f/2.8', hint: '商业均衡', prompt: 'f/2.8 balanced commercial depth of field' },
  { id: 'f/5.6', hint: '主体锐利', prompt: 'f/5.6 tack-sharp full product focus' },
  { id: 'f/8.0', hint: '全景通透', prompt: 'f/8.0 deep studio sharpness edge-to-edge' },
];

const FILM_LOOKS: Array<{ id: string; label: string; prompt: string }> = [
  {
    id: 'commercial_clean',
    label: '商业净透色彩',
    prompt: 'true-to-life commercial color science, clean neutral speculars',
  },
  {
    id: 'kodak_vision3',
    label: 'Kodak Vision3',
    prompt: 'Kodak Vision3 500T film tonality, rich shadow roll-off',
  },
  {
    id: 'hasselblad_hncs',
    label: '哈苏自然色彩',
    prompt: 'Hasselblad Natural Color Solution (HNCS), accurate luxury skin and material tones',
  },
  {
    id: 'editorial_matte',
    label: '杂志高级哑光',
    prompt: 'luxury editorial print contrast, sculpted velvety shadows',
  },
];

const ORBIT_ANGLES: Array<{
  id: string;
  label: string;
  short: string;
  prompt: string;
}> = [
  {
    id: 'eye_0',
    label: '正面平视 0°',
    short: '0° 平视',
    prompt: 'eye-level frontal 0° straight-on hero framing',
  },
  {
    id: 'hero_35',
    label: '3/4 英雄视角 35°',
    short: '35° 英雄',
    prompt: '3/4 hero orbit 35° perspective emphasizing dimensional form',
  },
  {
    id: 'table_45',
    label: '微俯桌拍 45°',
    short: '45° 微俯',
    prompt: '45° elevated tabletop editorial angle with balanced negative space',
  },
  {
    id: 'sculpt_neg15',
    label: '低仰雕塑感 -15°',
    short: '-15° 低仰',
    prompt: 'low-angle -15° sculptural hero shot conveying flagship authority',
  },
];

const LIGHT_PRESETS: Array<{ label: string; x: number; y: number; kelvin: number }> = [
  { label: '45° 前侧顶光', x: 0.46, y: -0.46, kelvin: 5200 },
  { label: '暖调伦勃朗光', x: 0.68, y: 0.14, kelvin: 3400 },
  { label: '冷调顶逆轮廓', x: -0.18, y: -0.78, kelvin: 6800 },
];

const DEFAULT_OPTICS: CinemaOpticsState = {
  cameraBody: 'Arricam LT',
  lens: 'Cooke S4 50mm',
  aperture: 'f/2.8',
  filmLook: 'commercial_clean',
  orbitAngleId: 'hero_35',
  lightX: 0.46,
  lightY: -0.46,
  kelvin: 5200,
};

function describeLighting(lightX: number, lightY: number): {
  azimuthDeg: number;
  elevationDeg: number;
  labelZh: string;
  promptEn: string;
} {
  const radius = Math.min(1, Math.hypot(lightX, lightY));
  const azimuthDeg = Math.round((Math.atan2(lightX, -lightY) * 180) / Math.PI);
  const elevationDeg = Math.max(12, Math.min(86, Math.round(85 - radius * 64)));

  if (radius < 0.2) {
    return {
      azimuthDeg: 0,
      elevationDeg: 85,
      labelZh: '0° 垂直顶柔光',
      promptEn: 'overhead 85° diffused softbox key light with even silhouette falloff',
    };
  }
  if (azimuthDeg >= -20 && azimuthDeg <= 20) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: `${azimuthDeg}° 顶逆轮廓光`,
      promptEn: `${azimuthDeg}° top-back rim light (${elevationDeg}° elevation) carving luminous product edges`,
    };
  }
  if (azimuthDeg > 20 && azimuthDeg <= 75) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: `${azimuthDeg}° 前侧顶光`,
      promptEn: `${azimuthDeg}° front-right top key light (${elevationDeg}° elevation) with soft specular modeling`,
    };
  }
  if (azimuthDeg > 75 && azimuthDeg <= 135) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: `${azimuthDeg}° 右侧塑形光`,
      promptEn: `${azimuthDeg}° right side-raking Rembrandt key light (${elevationDeg}° elevation) highlighting surface texture`,
    };
  }
  if (azimuthDeg < -20 && azimuthDeg >= -75) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: `${azimuthDeg}° 左前侧顶光`,
      promptEn: `${Math.abs(azimuthDeg)}° front-left top key light (${elevationDeg}° elevation) with refined shadow transition`,
    };
  }
  if (azimuthDeg < -75 && azimuthDeg >= -135) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: `${azimuthDeg}° 左侧轮廓光`,
      promptEn: `${Math.abs(azimuthDeg)}° left side-key lighting (${elevationDeg}° elevation) with clean fill balance`,
    };
  }
  return {
    azimuthDeg,
    elevationDeg,
    labelZh: `${azimuthDeg}° 正前柔补光`,
    promptEn: `frontal wrap-around butterfly fill lighting (${elevationDeg}° elevation) minimizing harsh shadows`,
  };
}

function describeKelvin(kelvin: number): {
  labelZh: string;
  promptEn: string;
  colorHex: string;
} {
  if (kelvin <= 3600) {
    return {
      labelZh: '暖钨丝',
      promptEn: `${kelvin}K warm tungsten golden glow`,
      colorHex: '#F59E0B',
    };
  }
  if (kelvin <= 5800) {
    return {
      labelZh: '北窗柔光',
      promptEn: `${kelvin}K soft north-window natural daylight`,
      colorHex: '#FDE68A',
    };
  }
  return {
    labelZh: '冷调科技',
    promptEn: `${kelvin}K crisp cool cyan-white studio tech light`,
    colorHex: '#60A5FA',
  };
}

export function CinemaOpticsPanel({
  targetNodeLabel,
  onInjectPrompt,
  onClose,
  className = '',
}: CinemaOpticsPanelProps) {
  const [optics, setOptics] = useState<CinemaOpticsState>(DEFAULT_OPTICS);
  const [draggingLight, setDraggingLight] = useState(false);
  const [copied, setCopied] = useState(false);
  const domeRef = useRef<HTMLDivElement | null>(null);

  const lightInfo = useMemo(
    () => describeLighting(optics.lightX, optics.lightY),
    [optics.lightX, optics.lightY]
  );
  const kelvinInfo = useMemo(() => describeKelvin(optics.kelvin), [optics.kelvin]);

  const compiledPrompt = useMemo(() => {
    const cam = CAMERA_BODIES.find((c) => c.id === optics.cameraBody) ?? CAMERA_BODIES[0];
    const lens = LENSES.find((l) => l.id === optics.lens) ?? LENSES[0];
    const ap = APERTURES.find((a) => a.id === optics.aperture) ?? APERTURES[2];
    const look = FILM_LOOKS.find((f) => f.id === optics.filmLook) ?? FILM_LOOKS[0];
    const orbit =
      ORBIT_ANGLES.find((o) => o.id === optics.orbitAngleId) ?? ORBIT_ANGLES[1];
    return [
      cam.prompt,
      lens.prompt,
      ap.prompt,
      orbit.prompt,
      lightInfo.promptEn,
      kelvinInfo.promptEn,
      look.prompt,
    ].join(', ');
  }, [optics, lightInfo.promptEn, kelvinInfo.promptEn]);

  const opticsSummary = useMemo(() => {
    const orbit =
      ORBIT_ANGLES.find((o) => o.id === optics.orbitAngleId) ?? ORBIT_ANGLES[1];
    return `${optics.cameraBody} · ${optics.lens} · ${optics.aperture} · ${lightInfo.labelZh} ${optics.kelvin}K · ${orbit.short}`;
  }, [optics, lightInfo.labelZh]);

  const updateLightFromClientPoint = useCallback((clientX: number, clientY: number) => {
    const el = domeRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const r = Math.min(rect.width, rect.height) / 2;
    let nx = (clientX - cx) / r;
    let ny = (clientY - cy) / r;
    const dist = Math.hypot(nx, ny);
    const maxR = 0.9;
    if (dist > maxR) {
      nx = (nx / dist) * maxR;
      ny = (ny / dist) * maxR;
    }
    setOptics((prev) => ({
      ...prev,
      lightX: Number(nx.toFixed(2)),
      lightY: Number(ny.toFixed(2)),
    }));
  }, []);

  const handleDomePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDraggingLight(true);
    updateLightFromClientPoint(e.clientX, e.clientY);
  };

  const handleDomePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingLight) return;
    updateLightFromClientPoint(e.clientX, e.clientY);
  };

  const handleDomePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (draggingLight) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      setDraggingLight(false);
    }
  };

  const handleDomeClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    updateLightFromClientPoint(e.clientX, e.clientY);
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard?.writeText(compiledPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts
    }
  };

  // Convert normalized [-1, 1] into SVG coordinates inside 160x160 viewBox
  const svgLightX = 80 + optics.lightX * 64;
  const svgLightY = 80 + optics.lightY * 64;
  const specularX = 80 + optics.lightX * 10;
  const specularY = 80 + optics.lightY * 10;

  return (
    <section
      data-testid="cinema-optics-panel"
      aria-label="镜头与 3D 布光控制面板"
      className={`flex flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] ${className}`}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#E5A93C] text-[#111827]">
            <Aperture className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-[var(--ef-ink)]">
              电影机光学与 3D 布光
            </div>
            <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
              {targetNodeLabel
                ? `当前目标节点：${targetNodeLabel}`
                : '将自动注入首个生成或提示词节点'}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            title="重置为商业默认光学参数"
            onClick={() => setOptics(DEFAULT_OPTICS)}
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          {onClose && (
            <button
              type="button"
              aria-label="关闭光学与布光面板"
              onClick={onClose}
              className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs">
        {/* Section 1: Four-Wheel Cinema Camera & Lens Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ef-ink)]">
              <Camera className="h-3.5 w-3.5 text-[#E5A93C]" />
              四轮电影机与镜头选轮
            </span>
            <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              4-Wheel Optics
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {/* Wheel 1: Camera Body */}
            <label className="block space-y-1">
              <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                ① 机身 Camera Body
              </span>
              <select
                aria-label="电影机机身"
                value={optics.cameraBody}
                onChange={(e) =>
                  setOptics((prev) => ({ ...prev, cameraBody: e.target.value }))
                }
                className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
              >
                {CAMERA_BODIES.map((cam) => (
                  <option key={cam.id} value={cam.id}>
                    {cam.id}
                  </option>
                ))}
              </select>
            </label>

            {/* Wheel 2: Lens */}
            <label className="block space-y-1">
              <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                ② 镜头 Lens
              </span>
              <select
                aria-label="电影镜头"
                value={optics.lens}
                onChange={(e) =>
                  setOptics((prev) => ({ ...prev, lens: e.target.value }))
                }
                className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
              >
                {LENSES.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.id}
                  </option>
                ))}
              </select>
            </label>

            {/* Wheel 3: Aperture */}
            <div className="col-span-2 space-y-1">
              <div className="flex items-center justify-between text-[10px] text-[var(--ef-ink-muted)]">
                <span className="font-medium">③ 光圈 Aperture</span>
                <span>
                  {APERTURES.find((a) => a.id === optics.aperture)?.hint}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {APERTURES.map((ap) => {
                  const active = optics.aperture === ap.id;
                  return (
                    <button
                      key={ap.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setOptics((prev) => ({ ...prev, aperture: ap.id }))
                      }
                      className={`rounded-lg border py-1 font-mono-tabular text-[11px] font-semibold transition-colors ${
                        active
                          ? 'border-[#E5A93C] bg-[#E5A93C] text-[#111827]'
                          : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[#E5A93C]'
                      }`}
                    >
                      {ap.id}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Wheel 4: Film Color Science */}
            <div className="col-span-2 space-y-1">
              <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                ④ 胶片与色彩科学 Film Look
              </span>
              <div className="grid grid-cols-2 gap-1">
                {FILM_LOOKS.map((look) => {
                  const active = optics.filmLook === look.id;
                  return (
                    <button
                      key={look.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setOptics((prev) => ({ ...prev, filmLook: look.id }))
                      }
                      className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition-colors ${
                        active
                          ? 'border-[#E5A93C] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)] font-semibold'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      {look.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Section 2: Interactive 3D Spherical Lighting & Angle Controller */}
        <div className="space-y-2.5 border-t border-[var(--ef-border)] pt-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ef-ink)]">
              <Sun className="h-3.5 w-3.5 text-[#E5A93C]" />
              3D 球面布光与机位控制
            </span>
            <span className="rounded-md bg-[var(--ef-accent-tint)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-accent)]">
              {lightInfo.labelZh}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {/* Interactive Azimuth-Elevation Dome Pad */}
            <div
              ref={domeRef}
              data-testid="optics-light-dome"
              data-photo-scrim="true"
              role="application"
              aria-label={`3D 球面布光方位控制器，当前 ${lightInfo.labelZh}`}
              onPointerDown={handleDomePointerDown}
              onPointerMove={handleDomePointerMove}
              onPointerUp={handleDomePointerUp}
              onPointerCancel={handleDomePointerUp}
              onClick={handleDomeClick}
              className="relative h-[120px] w-[120px] shrink-0 cursor-crosshair select-none touch-none overflow-hidden rounded-full border border-[var(--ef-border-strong)] bg-[#0F172A] shadow-inner"
            >
              <svg
                viewBox="0 0 160 160"
                className="h-full w-full"
                aria-hidden="true"
              >
                <defs>
                  <radialGradient
                    id="ef-dome-glow"
                    cx={`${(svgLightX / 160) * 100}%`}
                    cy={`${(svgLightY / 160) * 100}%`}
                    r="58%"
                  >
                    <stop offset="0%" stopColor={kelvinInfo.colorHex} stopOpacity="0.46" />
                    <stop offset="55%" stopColor={kelvinInfo.colorHex} stopOpacity="0.12" />
                    <stop offset="100%" stopColor="#0F172A" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient
                    id="ef-product-sphere"
                    cx={`${((specularX - 58) / 44) * 100}%`}
                    cy={`${((specularY - 58) / 44) * 100}%`}
                    r="70%"
                  >
                    <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
                    <stop offset="45%" stopColor={kelvinInfo.colorHex} stopOpacity="0.72" />
                    <stop offset="100%" stopColor="#1E293B" stopOpacity="0.96" />
                  </radialGradient>
                </defs>

                {/* Ambient lighting wash */}
                <circle cx="80" cy="80" r="78" fill="url(#ef-dome-glow)" />

                {/* Latitude rings */}
                <circle cx="80" cy="80" r="64" fill="none" stroke="rgba(148,163,184,0.22)" strokeWidth="1" />
                <circle cx="80" cy="80" r="42" fill="none" stroke="rgba(148,163,184,0.22)" strokeDasharray="3 3" strokeWidth="1" />
                <circle cx="80" cy="80" r="22" fill="none" stroke="rgba(148,163,184,0.18)" strokeWidth="1" />

                {/* Meridian crosshair */}
                <line x1="80" y1="12" x2="80" y2="148" stroke="rgba(148,163,184,0.18)" strokeWidth="1" />
                <line x1="12" y1="80" x2="148" y2="80" stroke="rgba(148,163,184,0.18)" strokeWidth="1" />

                {/* Key-light vector ray to subject */}
                <line
                  x1={svgLightX}
                  y1={svgLightY}
                  x2="80"
                  y2="80"
                  stroke={kelvinInfo.colorHex}
                  strokeWidth="1.75"
                  strokeDasharray="3 2"
                  strokeOpacity="0.8"
                />

                {/* Center Subject Sphere */}
                <circle
                  cx="80"
                  cy="80"
                  r="20"
                  fill="url(#ef-product-sphere)"
                  stroke="rgba(255,255,255,0.35)"
                  strokeWidth="1"
                />

                {/* Draggable Key Light Dot */}
                <circle
                  cx={svgLightX}
                  cy={svgLightY}
                  r="11"
                  fill={kelvinInfo.colorHex}
                  fillOpacity="0.28"
                />
                <circle
                  cx={svgLightX}
                  cy={svgLightY}
                  r="6"
                  fill={kelvinInfo.colorHex}
                  stroke="#FFFFFF"
                  strokeWidth="2"
                />
              </svg>
              <span className="pointer-events-none absolute left-1/2 top-1 -translate-x-1/2 text-[8px] font-medium text-slate-400">
                顶逆
              </span>
              <span className="pointer-events-none absolute bottom-1 left-1/2 -translate-x-1/2 text-[8px] font-medium text-slate-400">
                正面
              </span>
            </div>

            {/* Right info & lighting presets */}
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 font-mono-tabular text-[10px]">
                <div className="flex items-center justify-between text-[var(--ef-ink-secondary)]">
                  <span>方位角</span>
                  <span className="font-semibold text-[var(--ef-ink)]">
                    {lightInfo.azimuthDeg}°
                  </span>
                </div>
                <div className="mt-0.5 flex items-center justify-between text-[var(--ef-ink-secondary)]">
                  <span>仰角</span>
                  <span className="font-semibold text-[var(--ef-ink)]">
                    {lightInfo.elevationDeg}°
                  </span>
                </div>
              </div>
              <div className="space-y-1">
                {LIGHT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() =>
                      setOptics((prev) => ({
                        ...prev,
                        lightX: preset.x,
                        lightY: preset.y,
                        kelvin: preset.kelvin,
                      }))
                    }
                    className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-left text-[10px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[#E5A93C] hover:text-[var(--ef-ink)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Kelvin Color Temperature Slider */}
          <label className="block space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-[var(--ef-ink-secondary)]">
                色温 Kelvin
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono-tabular font-semibold text-[var(--ef-ink)]">
                <span
                  className="h-2.5 w-2.5 rounded-full border border-black/15"
                  style={{ backgroundColor: kelvinInfo.colorHex }}
                />
                {optics.kelvin}K {kelvinInfo.labelZh}
              </span>
            </div>
            <input
              type="range"
              aria-label="色温 Kelvin 滑块"
              min={2800}
              max={7500}
              step={100}
              value={optics.kelvin}
              onChange={(e) =>
                setOptics((prev) => ({ ...prev, kelvin: Number(e.target.value) }))
              }
              className="h-2 w-full cursor-pointer appearance-none rounded-full"
              style={{
                background:
                  'linear-gradient(90deg, #F59E0B 0%, #FEF3C7 48%, #60A5FA 100%)',
              }}
            />
            <div className="flex justify-between font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
              <span>2800K 暖钨丝</span>
              <span>5200K 北窗柔光</span>
              <span>7500K 冷调科技</span>
            </div>
          </label>

          {/* Camera Orbit Angle Selector */}
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              相机机位视角 Camera Orbit
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {ORBIT_ANGLES.map((angle) => {
                const active = optics.orbitAngleId === angle.id;
                return (
                  <button
                    key={angle.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setOptics((prev) => ({ ...prev, orbitAngleId: angle.id }))
                    }
                    className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                      active
                        ? 'border-[#E5A93C] bg-[#E5A93C] font-semibold text-[#111827]'
                        : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[#E5A93C] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {angle.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

      </div>

      {/* Pinned Footer: Live Compiled Optical Prompt Preview + One-Click Inject */}
      <div className="shrink-0 space-y-2 border-t border-[var(--ef-border)] bg-[var(--ef-surface)] p-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-[var(--ef-ink)]">
            实时编译光学提示词
          </span>
          <button
            type="button"
            onClick={() => void handleCopyPrompt()}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-emerald-500" />
                已复制
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                复制
              </>
            )}
          </button>
        </div>
        <div
          data-testid="compiled-optics-prompt"
          className="max-h-[56px] overflow-y-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 font-mono-tabular text-[10px] leading-relaxed text-[var(--ef-ink-secondary)]"
        >
          {compiledPrompt}
        </div>
        <button
          type="button"
          data-testid="inject-optics-prompt-btn"
          onClick={() => onInjectPrompt(compiledPrompt, opticsSummary)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#111827] shadow-sm transition-colors hover:bg-[#EEB854]"
        >
          <Sparkles className="h-3.5 w-3.5" />
          注入当前节点提示词
        </button>
      </div>
    </section>
  );
}
