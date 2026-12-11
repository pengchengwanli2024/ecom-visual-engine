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
  Check,
  Copy,
  RotateCcw,
  Sparkles,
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

const CAMERA_BODIES: Array<{ id: string; prompt: string }> = [
  {
    id: 'Hasselblad X2D',
    prompt: 'shot on Hasselblad X2D 100C medium format, ultra-crisp commercial product fidelity',
  },
  {
    id: 'Arricam LT',
    prompt: 'shot on Arricam LT 35mm cinema camera',
  },
  {
    id: 'IMAX Film',
    prompt: 'shot on IMAX 70mm large-format film camera, extraordinary micro-detail',
  },
  {
    id: 'Sony Venice 2',
    prompt: 'shot on Sony Venice 2 8.6K cinema digital sensor, clean highlight roll-off',
  },
  {
    id: 'Phase One IQ4',
    prompt: 'shot on Phase One IQ4 150MP studio back, razor-sharp material micro-texture',
  },
];

const LENSES: Array<{ id: string; prompt: string }> = [
  {
    id: '85mm f/2.8 Macro',
    prompt: '85mm f/2.8 macro lens capturing crisp surface grain and metallic chamfer highlights',
  },
  {
    id: 'Cooke S4 50mm',
    prompt: 'Cooke S4 50mm prime lens with organic creamy bokeh',
  },
  {
    id: 'Panavision Anamorphic 40mm',
    prompt: 'Panavision Anamorphic 40mm lens with subtle oval bokeh and cinematic edge falloff',
  },
  {
    id: '35mm Architectural',
    prompt: '35mm architectural tilt-shift prime lens with distortion-free vertical lines',
  },
  {
    id: '105mm Product Tele',
    prompt: '105mm telephoto commercial lens with clean background compression',
  },
];

const APERTURES: Array<{ id: string; prompt: string }> = [
  { id: 'f/1.4', prompt: 'f/1.4 ultra-shallow depth of field' },
  { id: 'f/2.0', prompt: 'f/2.0 soft subject separation' },
  { id: 'f/2.8', prompt: 'f/2.8 balanced commercial depth of field' },
  { id: 'f/5.6', prompt: 'f/5.6 tack-sharp full product focus' },
  { id: 'f/8.0', prompt: 'f/8.0 deep studio sharpness edge-to-edge' },
];

const FILM_LOOKS: Array<{ id: string; label: string; prompt: string }> = [
  {
    id: 'editorial_daylight',
    label: '棚拍自然光',
    prompt: 'editorial daylight color science, clean neutral speculars and accurate material tones',
  },
  {
    id: 'commercial_clean',
    label: '商业净透',
    prompt: 'true-to-life commercial color science, clean neutral speculars',
  },
  {
    id: 'kodak_vision3',
    label: 'Kodak Vision3',
    prompt: 'Kodak Vision3 500T film tonality, rich shadow roll-off',
  },
  {
    id: 'hasselblad_hncs',
    label: '哈苏自然色',
    prompt: 'Hasselblad Natural Color Solution (HNCS), accurate luxury material tones',
  },
  {
    id: 'editorial_matte',
    label: '高级哑光',
    prompt: 'luxury editorial print contrast, sculpted velvety shadows',
  },
];

const ORBIT_ANGLES: Array<{
  id: string;
  label: string;
  prompt: string;
}> = [
  {
    id: 'hero_35',
    label: '3/4 视角',
    prompt: '3/4 hero orbit 35° perspective emphasizing dimensional form',
  },
  {
    id: 'table_45',
    label: '45° 俯拍',
    prompt: '45° elevated tabletop editorial angle with balanced negative space',
  },
  {
    id: 'eye_0',
    label: '0° 平视',
    prompt: 'eye-level frontal 0° straight-on hero framing',
  },
  {
    id: 'sculpt_neg15',
    label: '-15° 仰拍',
    prompt: 'low-angle -15° sculptural hero shot conveying flagship authority',
  },
];

const LIGHT_PRESETS: Array<{ label: string; x: number; y: number; kelvin: number }> = [
  { label: '前侧顶光', x: 0.42, y: -0.46, kelvin: 5200 },
  { label: '伦勃朗光', x: 0.68, y: 0.14, kelvin: 3400 },
  { label: '轮廓逆光', x: -0.18, y: -0.78, kelvin: 6800 },
];

const DEFAULT_OPTICS: CinemaOpticsState = {
  cameraBody: 'Hasselblad X2D',
  lens: '85mm f/2.8 Macro',
  aperture: 'f/2.8',
  filmLook: 'editorial_daylight',
  orbitAngleId: 'hero_35',
  lightX: 0.42,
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
      labelZh: '垂直顶光',
      promptEn: 'overhead 85° diffused softbox key light with even silhouette falloff',
    };
  }
  if (azimuthDeg >= -20 && azimuthDeg <= 20) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: '顶逆光',
      promptEn: `${azimuthDeg}° top-back rim light (${elevationDeg}° elevation) carving luminous product edges`,
    };
  }
  if (azimuthDeg > 20 && azimuthDeg <= 75) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: '右前顶光',
      promptEn: `${azimuthDeg}° front-right top key light (${elevationDeg}° elevation) with soft specular modeling`,
    };
  }
  if (azimuthDeg > 75 && azimuthDeg <= 135) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: '右侧光',
      promptEn: `${azimuthDeg}° right side-raking Rembrandt key light (${elevationDeg}° elevation) highlighting surface texture`,
    };
  }
  if (azimuthDeg < -20 && azimuthDeg >= -75) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: '左前顶光',
      promptEn: `${Math.abs(azimuthDeg)}° front-left top key light (${elevationDeg}° elevation) with refined shadow transition`,
    };
  }
  if (azimuthDeg < -75 && azimuthDeg >= -135) {
    return {
      azimuthDeg,
      elevationDeg,
      labelZh: '左侧光',
      promptEn: `${Math.abs(azimuthDeg)}° left side-key lighting (${elevationDeg}° elevation) with clean fill balance`,
    };
  }
  return {
    azimuthDeg,
    elevationDeg,
    labelZh: '正前柔光',
    promptEn: `frontal wrap-around butterfly fill lighting (${elevationDeg}° elevation) minimizing harsh shadows`,
  };
}

function describeKelvin(kelvin: number): {
  labelZh: string;
  promptEn: string;
} {
  if (kelvin <= 3600) {
    return {
      labelZh: '暖调',
      promptEn: `${kelvin}K warm tungsten glow`,
    };
  }
  if (kelvin <= 5800) {
    return {
      labelZh: '自然光',
      promptEn: `${kelvin}K soft north-window natural daylight`,
    };
  }
  return {
    labelZh: '冷调',
    promptEn: `${kelvin}K crisp cool studio light`,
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
      ORBIT_ANGLES.find((o) => o.id === optics.orbitAngleId) ?? ORBIT_ANGLES[0];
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
      ORBIT_ANGLES.find((o) => o.id === optics.orbitAngleId) ?? ORBIT_ANGLES[0];
    return `${optics.cameraBody} · ${optics.lens} · ${optics.aperture} · ${optics.kelvin}K · ${orbit.label}`;
  }, [optics]);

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
    const maxR = 0.88;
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

  const svgLightX = 80 + optics.lightX * 62;
  const svgLightY = 80 + optics.lightY * 62;

  return (
    <section
      data-testid="cinema-optics-panel"
      aria-label="镜头与 3D 布光控制面板"
      className={`flex flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] ${className}`}
    >
      {/* Monochrome Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ef-border)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Aperture className="h-4 w-4 shrink-0 text-[var(--ef-ink)]" />
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-[var(--ef-ink)]">
              光学与布光
            </div>
            {targetNodeLabel && (
              <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
                {targetNodeLabel}
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            title="重置"
            onClick={() => setOptics(DEFAULT_OPTICS)}
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          {onClose && (
            <button
              type="button"
              aria-label="关闭光学与布光面板"
              onClick={onClose}
              className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs">
        {/* 4-Wheel Tactile Selector Cards */}
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 transition-colors focus-within:border-[var(--ef-accent)]">
            <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
              机身
            </span>
            <select
              aria-label="电影机机身"
              value={optics.cameraBody}
              onChange={(e) =>
                setOptics((prev) => ({ ...prev, cameraBody: e.target.value }))
              }
              className="w-full truncate bg-transparent text-[11px] font-semibold text-[var(--ef-ink)] focus:outline-none"
            >
              {CAMERA_BODIES.map((cam) => (
                <option key={cam.id} value={cam.id}>
                  {cam.id}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 transition-colors focus-within:border-[var(--ef-accent)]">
            <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
              镜头
            </span>
            <select
              aria-label="电影镜头"
              value={optics.lens}
              onChange={(e) =>
                setOptics((prev) => ({ ...prev, lens: e.target.value }))
              }
              className="w-full truncate bg-transparent text-[11px] font-semibold text-[var(--ef-ink)] focus:outline-none"
            >
              {LENSES.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.id}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                光圈
              </span>
              <span className="font-mono-tabular text-[10px] font-medium text-[var(--ef-ink)]">
                {optics.aperture}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-0.5">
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
                    className={`rounded-md py-1 font-mono-tabular text-[10px] font-medium transition-colors ${
                      active
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {ap.id.replace('f/', '')}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="flex flex-col gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 transition-colors focus-within:border-[var(--ef-accent)]">
            <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
              色彩
            </span>
            <select
              aria-label="胶片与色彩科学"
              value={optics.filmLook}
              onChange={(e) =>
                setOptics((prev) => ({ ...prev, filmLook: e.target.value }))
              }
              className="w-full truncate bg-transparent text-[11px] font-semibold text-[var(--ef-ink)] focus:outline-none"
            >
              {FILM_LOOKS.map((look) => (
                <option key={look.id} value={look.id}>
                  {look.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Spherical Lighting Dome + Kelvin + Orbit */}
        <div className="space-y-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
              球面布光
            </span>
            <span className="font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-secondary)]">
              {lightInfo.labelZh}
            </span>
          </div>

          <div className="flex items-start gap-3">
            <div className="flex shrink-0 flex-col items-center gap-1.5">
              <div
                ref={domeRef}
                data-testid="optics-light-dome"
                role="application"
                aria-label={`3D 球面布光方位控制器，当前 ${lightInfo.labelZh}`}
                onPointerDown={handleDomePointerDown}
                onPointerMove={handleDomePointerMove}
                onPointerUp={handleDomePointerUp}
                onPointerCancel={handleDomePointerUp}
                onClick={handleDomeClick}
                className="relative h-[104px] w-[104px] cursor-crosshair select-none touch-none overflow-hidden rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface)]"
              >
                <svg
                  viewBox="0 0 160 160"
                  className="h-full w-full"
                  aria-hidden="true"
                >
                  <circle
                    cx="80"
                    cy="80"
                    r="62"
                    fill="none"
                    stroke="var(--ef-border-strong)"
                    strokeWidth="1"
                  />
                  <circle
                    cx="80"
                    cy="80"
                    r="38"
                    fill="none"
                    stroke="var(--ef-border-strong)"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <line
                    x1="80"
                    y1="16"
                    x2="80"
                    y2="144"
                    stroke="var(--ef-border)"
                    strokeWidth="1"
                  />
                  <line
                    x1="16"
                    y1="80"
                    x2="144"
                    y2="80"
                    stroke="var(--ef-border)"
                    strokeWidth="1"
                  />
                  <line
                    x1={svgLightX}
                    y1={svgLightY}
                    x2="80"
                    y2="80"
                    stroke="var(--ef-accent)"
                    strokeWidth="1.5"
                    strokeDasharray="3 2"
                    strokeOpacity="0.7"
                  />
                  <circle
                    cx="80"
                    cy="80"
                    r="5.5"
                    fill="var(--ef-ink-muted)"
                  />
                  <circle
                    cx={svgLightX}
                    cy={svgLightY}
                    r="11"
                    fill="var(--ef-accent)"
                    fillOpacity="0.18"
                  />
                  <circle
                    cx={svgLightX}
                    cy={svgLightY}
                    r="6.5"
                    fill="var(--ef-accent)"
                    stroke="#FFFFFF"
                    strokeWidth="2"
                  />
                </svg>
              </div>
              <div
                data-testid="optics-azimuth-elevation"
                className="font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]"
              >
                Az {lightInfo.azimuthDeg}° · El {lightInfo.elevationDeg}°
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-2.5">
              <label className="block space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                    色温
                  </span>
                  <span className="font-mono-tabular text-[11px] font-semibold text-[var(--ef-ink)]">
                    {optics.kelvin}K · {kelvinInfo.labelZh}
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
                  className="h-1.5 w-full cursor-pointer accent-[var(--ef-primary)]"
                />
                <div className="flex justify-between font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                  <span>2800K</span>
                  <span>5200K</span>
                  <span>7500K</span>
                </div>
              </label>

              <div className="space-y-1">
                <div className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                  机位
                </div>
                <div className="grid grid-cols-2 gap-1">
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
                        className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition-colors ${
                          active
                            ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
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

          <div className="grid grid-cols-3 gap-1 border-t border-[var(--ef-border)] pt-2">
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
                className="truncate rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-center text-[10px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Pinned Monochrome Footer */}
      <div className="shrink-0 space-y-2 border-t border-[var(--ef-border)] bg-[var(--ef-surface)] p-3">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
            编译参数
          </span>
          <button
            type="button"
            onClick={() => void handleCopyPrompt()}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-[#16A34A]" />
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
          className="max-h-[48px] overflow-y-auto rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 font-mono-tabular text-[10px] leading-relaxed text-[var(--ef-ink-secondary)]"
        >
          {compiledPrompt}
        </div>
        <button
          type="button"
          data-testid="inject-optics-prompt-btn"
          onClick={() => onInjectPrompt(compiledPrompt, opticsSummary)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3.5 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)]"
        >
          <Sparkles className="h-3.5 w-3.5" />
          注入节点
        </button>
      </div>
    </section>
  );
}
