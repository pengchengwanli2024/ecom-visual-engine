import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Box,
  Camera,
  Code2,
  Download,
  Eye,
  EyeOff,
  Film,
  KeyRound,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Sun,
  Unlock,
} from 'lucide-react';
import {
  saveOrGenerateVideoStoryboard,
  saveVideoStoryboardTimeline,
} from '../../api/creative';
import type {
  BrandPreset,
  CodeVideoCardConfig,
  SkuProject,
  VideoStoryboard,
  WhiteBoxCameraConfig,
} from '../../types/workbench';
import { Badge, Button, SurfaceCard } from '../ui';

export interface WhiteBoxPrevisStageProps {
  sku: SkuProject;
  brand?: BrandPreset | null;
  storyboard?: VideoStoryboard | null;
  onStoryboardSynced?: (storyboard: VideoStoryboard) => void;
  onNotice?: (notice: { type: 'info' | 'error'; text: string }) => void;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface SceneObjectItem {
  id: 'camera' | 'product' | 'character' | 'light';
  label: string;
  visible: boolean;
  locked: boolean;
}

interface PosePreset {
  id: string;
  label: string;
  torsoYaw: number;
  armRaise: number;
  lean: number;
  crouch: number;
}

interface CapturedKeyframe {
  id: string;
  timeSec: number;
  yaw: number;
  pitch: number;
  fov: number;
  zoom: number;
  poseId: string;
  kelvin: number;
}

const POSE_PRESETS: ReadonlyArray<PosePreset> = [
  { id: 'front_stand', label: '正面站姿', torsoYaw: 0, armRaise: 0.15, lean: 0, crouch: 0 },
  { id: 'side_walk', label: '侧身行进', torsoYaw: 42, armRaise: 0.35, lean: 0.12, crouch: 0.05 },
  { id: 'sit_listen', label: '坐姿聆听', torsoYaw: 18, armRaise: 0.45, lean: -0.08, crouch: 0.42 },
  { id: 'macro_wear', label: '特写佩戴', torsoYaw: -15, armRaise: 0.85, lean: 0.05, crouch: 0.1 },
  { id: 'hand_hold', label: '手持展示', torsoYaw: 10, armRaise: 0.65, lean: 0.08, crouch: 0 },
  { id: 'orbit_freeze', label: '环绕定格', torsoYaw: 28, armRaise: 0.25, lean: 0, crouch: 0 },
  { id: 'low_hero', label: '仰拍主视', torsoYaw: -8, armRaise: 0.2, lean: -0.1, crouch: 0 },
  { id: 'top_unbox', label: '俯拍开箱', torsoYaw: 0, armRaise: 0.55, lean: 0.28, crouch: 0.15 },
  { id: 'desk_place', label: '桌面轻放', torsoYaw: -22, armRaise: 0.5, lean: 0.22, crouch: 0.12 },
  { id: 'single_lift', label: '单手托举', torsoYaw: 15, armRaise: 0.78, lean: 0.04, crouch: 0 },
  { id: 'arms_wide', label: '双臂展开', torsoYaw: 0, armRaise: 0.92, lean: -0.04, crouch: 0 },
  { id: 'profile_turn', label: '侧颜回眸', torsoYaw: 65, armRaise: 0.2, lean: 0.05, crouch: 0 },
  { id: 'finger_macro', label: '指尖微距', torsoYaw: -30, armRaise: 0.6, lean: 0.15, crouch: 0.08 },
  { id: 'walk_pivot', label: '走位转身', torsoYaw: 110, armRaise: 0.38, lean: 0.1, crouch: 0.04 },
  { id: 'back_freeze', label: '背影定格', torsoYaw: 175, armRaise: 0.12, lean: 0, crouch: 0 },
  { id: 'half_crouch', label: '半蹲特写', torsoYaw: 20, armRaise: 0.48, lean: 0.18, crouch: 0.35 },
  { id: 'push_enter', label: '推拉入画', torsoYaw: -12, armRaise: 0.4, lean: 0.1, crouch: 0 },
  { id: 'tilt_still', label: '静物斜置', torsoYaw: 34, armRaise: 0.1, lean: -0.12, crouch: 0.2 },
  { id: 'cta_close', label: '展示收口', torsoYaw: 0, armRaise: 0.72, lean: 0, crouch: 0 },
];

const LIGHTING_PRESETS_6: ReadonlyArray<{
  id: string;
  label: string;
  az: number;
  el: number;
  intensity: number;
  kelvin: number;
  rim: boolean;
}> = [
  { id: 'soft_studio', label: '棚拍柔光', az: 35, el: 48, intensity: 85, kelvin: 5600, rim: true },
  { id: 'rembrandt', label: '伦勃朗光', az: 62, el: 34, intensity: 78, kelvin: 3800, rim: false },
  { id: 'rim_back', label: '轮廓逆光', az: -155, el: 42, intensity: 92, kelvin: 6400, rim: true },
  { id: 'top_spot', label: '顶置聚光', az: 0, el: 80, intensity: 88, kelvin: 5200, rim: false },
  { id: 'warm_side', label: '暖阳侧光', az: -55, el: 28, intensity: 82, kelvin: 3200, rim: true },
  { id: 'cool_tech', label: '冷调科技', az: 120, el: 40, intensity: 90, kelvin: 7000, rim: true },
];

const MOTION_PRESETS: ReadonlyArray<{
  id: WhiteBoxCameraConfig['motion_preset'];
  label: string;
}> = [
  { id: 'orbit', label: '环绕 Orbit' },
  { id: 'push', label: '推镜 Push' },
  { id: 'pull', label: '拉镜 Pull' },
  { id: 'pan', label: '摇镜 Pan' },
  { id: 'static', label: '静止 Static' },
];

const DEFAULT_CAMERA: WhiteBoxCameraConfig = {
  view_mode: 'director',
  orbit_yaw_deg: 24,
  orbit_pitch_deg: -14,
  fov_deg: 50,
  zoom: 1.0,
  motion_preset: 'orbit',
  light_azimuth_deg: 35,
  light_elevation_deg: 48,
  light_intensity: 85,
  light_kelvin: 5600,
  rim_light: true,
  fps: 30,
};

function kelvinToRgb(kelvin: number): [number, number, number] {
  const temp = Math.max(2400, Math.min(8500, kelvin)) / 100;
  let r: number;
  let g: number;
  let b: number;
  if (temp <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    b = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
    b = 255;
  }
  return [
    Math.max(0, Math.min(255, Math.round(r))),
    Math.max(0, Math.min(255, Math.round(g))),
    Math.max(0, Math.min(255, Math.round(b))),
  ];
}

function rotatePoint(p: Vec3, yawDeg: number, pitchDeg: number): Vec3 {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const x1 = p.x * cy - p.z * sy;
  const z1 = p.x * sy + p.z * cy;
  const y2 = p.y * cp - z1 * sp;
  const z2 = p.y * sp + z1 * cp;
  return { x: x1, y: y2, z: z2 };
}

function project3D(
  p: Vec3,
  yawDeg: number,
  pitchDeg: number,
  fovDeg: number,
  zoom: number,
  width: number,
  height: number
): { x: number; y: number; depth: number; visible: boolean } {
  const r = rotatePoint(p, yawDeg, pitchDeg);
  const camDist = 6.2 / Math.max(0.35, zoom);
  const z = r.z + camDist;
  if (z <= 0.15) {
    return { x: width / 2, y: height / 2, depth: z, visible: false };
  }
  const focal = (height * 0.5) / Math.tan(((fovDeg * 0.5) * Math.PI) / 180);
  return {
    x: width / 2 + (r.x * focal) / z,
    y: height / 2 - (r.y * focal) / z,
    depth: z,
    visible: true,
  };
}

function buildDefaultCodeConfig(
  sku: SkuProject,
  brand?: BrandPreset | null
): CodeVideoCardConfig {
  const pts = (sku.selling_points || []).filter(Boolean);
  return {
    brand_primary: brand?.color_palette?.primary || '#111315',
    brand_accent: brand?.color_palette?.accent || '#2563EB',
    title: sku.product_name || sku.sku_code,
    price_label: '$49.90',
    selling_points: [
      pts[0] || '精密结构材质工艺',
      pts[1] || '日常高频顺手体验',
      pts[2] || '全球多仓极速履约',
    ],
    fps: 30,
    duration_sec: 6,
    aspect_ratio: '9:16',
  };
}

export function WhiteBoxPrevisStage({
  sku,
  brand,
  storyboard,
  onStoryboardSynced,
  onNotice,
}: WhiteBoxPrevisStageProps) {
  const [camera, setCamera] = useState<WhiteBoxCameraConfig>(DEFAULT_CAMERA);
  const [selectedPoseId, setSelectedPoseId] = useState<string>('front_stand');
  const [objects, setObjects] = useState<SceneObjectItem[]>([
    { id: 'camera', label: '机位1 · 主摄像机', visible: true, locked: false },
    { id: 'product', label: `产品白模 · ${sku.sku_code}`, visible: true, locked: false },
    { id: 'character', label: '角色A · 模特柱体', visible: true, locked: false },
    { id: 'light', label: '3D 球形主光', visible: true, locked: false },
  ]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [keyframes, setKeyframes] = useState<CapturedKeyframe[]>([]);
  const [syncingStoryboard, setSyncingStoryboard] = useState(false);

  // Code Video Card state
  const [codePanelOpen, setCodePanelOpen] = useState(true);
  const [codeConfig, setCodeConfig] = useState<CodeVideoCardConfig>(() =>
    buildDefaultCodeConfig(sku, brand)
  );
  const [codeJsonDraft, setCodeJsonDraft] = useState<string>(() =>
    JSON.stringify(buildDefaultCodeConfig(sku, brand), null, 2)
  );
  const [codeJsonError, setCodeJsonError] = useState<string | null>(null);
  const [codePlaying, setCodePlaying] = useState(false);
  const [codeFrame, setCodeFrame] = useState(0);
  const [exportedKeyframes, setExportedKeyframes] = useState<string[]>([]);
  const [syncingTimeline, setSyncingTimeline] = useState(false);

  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const codeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const domeRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const next = buildDefaultCodeConfig(sku, brand);
    setCodeConfig(next);
    setCodeJsonDraft(JSON.stringify(next, null, 2));
    setCodeJsonError(null);
    setCodeFrame(0);
    setExportedKeyframes([]);
  }, [sku.id]);

  const totalAnimSec = 6;
  const activePose = useMemo(
    () => POSE_PRESETS.find((p) => p.id === selectedPoseId) ?? POSE_PRESETS[0],
    [selectedPoseId]
  );

  // Compute animated camera parameters at playheadSec
  const animatedCamera = useMemo(() => {
    const progress = totalAnimSec > 0 ? playheadSec / totalAnimSec : 0;
    let yaw = camera.orbit_yaw_deg;
    let pitch = camera.orbit_pitch_deg;
    let zoom = camera.zoom;
    let fov = camera.fov_deg;

    if (camera.motion_preset === 'orbit') {
      yaw = camera.orbit_yaw_deg + progress * 90;
    } else if (camera.motion_preset === 'push') {
      zoom = camera.zoom * (0.85 + progress * 0.55);
    } else if (camera.motion_preset === 'pull') {
      zoom = camera.zoom * (1.35 - progress * 0.5);
    } else if (camera.motion_preset === 'pan') {
      yaw = camera.orbit_yaw_deg - 24 + progress * 48;
    }
    return { yaw, pitch, zoom, fov };
  }, [camera, playheadSec]);

  // 3D Animation loop (SSR-safe)
  useEffect(() => {
    if (!isPlaying || typeof window === 'undefined') return;
    const stepSec = 1 / (camera.fps || 30);
    const intervalMs = Math.max(16, Math.round(1000 / (camera.fps || 30)));
    const timer = window.setInterval(() => {
      setPlayheadSec((prev) => {
        const next = prev + stepSec;
        if (next >= totalAnimSec) {
          setIsPlaying(false);
          return 0;
        }
        return Number(next.toFixed(3));
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, camera.fps]);

  // Render 3D White-Box Stage on Canvas2D (client-only)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const canvas = stageCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Obsidian stage background + subtle dot grid
    ctx.fillStyle = '#0B0C0E';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    for (let gx = 24; gx < w; gx += 24) {
      for (let gy = 24; gy < h; gy += 24) {
        ctx.fillRect(gx, gy, 1, 1);
      }
    }

    const viewYaw =
      camera.view_mode === 'camera'
        ? animatedCamera.yaw
        : animatedCamera.yaw * 0.65 - 18;
    const viewPitch =
      camera.view_mode === 'camera'
        ? animatedCamera.pitch
        : Math.max(-45, animatedCamera.pitch - 12);
    const viewFov = animatedCamera.fov;
    const viewZoom =
      camera.view_mode === 'camera' ? animatedCamera.zoom : animatedCamera.zoom * 0.85;

    const proj = (pt: Vec3) =>
      project3D(pt, viewYaw, viewPitch, viewFov, viewZoom, w, h);

    // 1. Perspective ground grid
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    for (let i = -3; i <= 3; i += 1) {
      const a = proj({ x: i * 0.8, y: -0.9, z: -2.4 });
      const b = proj({ x: i * 0.8, y: -0.9, z: 2.4 });
      if (a.visible && b.visible) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      const c = proj({ x: -2.4, y: -0.9, z: i * 0.8 });
      const d = proj({ x: 2.4, y: -0.9, z: i * 0.8 });
      if (c.visible && d.visible) {
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.lineTo(d.x, d.y);
        ctx.stroke();
      }
    }

    // Light vector for Lambert shading
    const azRad = (camera.light_azimuth_deg * Math.PI) / 180;
    const elRad = (camera.light_elevation_deg * Math.PI) / 180;
    const lightVec: Vec3 = {
      x: Math.sin(azRad) * Math.cos(elRad),
      y: Math.sin(elRad),
      z: -Math.cos(azRad) * Math.cos(elRad),
    };
    const [lr, lg, lb] = kelvinToRgb(camera.light_kelvin);
    const intensityScale = Math.max(0.25, camera.light_intensity / 100);

    // 2. Product white-box cube
    const productVisible =
      objects.find((o) => o.id === 'product')?.visible !== false;
    if (productVisible) {
      const sx = 0.68;
      const sy = 0.85;
      const sz = 0.54;
      const cy = -0.05;
      const verts: Vec3[] = [
        { x: -sx, y: cy - sy, z: -sz },
        { x: sx, y: cy - sy, z: -sz },
        { x: sx, y: cy + sy, z: -sz },
        { x: -sx, y: cy + sy, z: -sz },
        { x: -sx, y: cy - sy, z: sz },
        { x: sx, y: cy - sy, z: sz },
        { x: sx, y: cy + sy, z: sz },
        { x: -sx, y: cy + sy, z: sz },
      ];
      const faces: Array<{ idx: [number, number, number, number]; normal: Vec3 }> = [
        { idx: [0, 1, 2, 3], normal: { x: 0, y: 0, z: -1 } },
        { idx: [5, 4, 7, 6], normal: { x: 0, y: 0, z: 1 } },
        { idx: [4, 0, 3, 7], normal: { x: -1, y: 0, z: 0 } },
        { idx: [1, 5, 6, 2], normal: { x: 1, y: 0, z: 0 } },
        { idx: [3, 2, 6, 7], normal: { x: 0, y: 1, z: 0 } },
        { idx: [4, 5, 1, 0], normal: { x: 0, y: -1, z: 0 } },
      ];

      const projectedVerts = verts.map(proj);
      const sortedFaces = faces
        .map((face) => {
          const pts = face.idx.map((i) => projectedVerts[i]);
          const avgDepth =
            pts.reduce((acc, p) => acc + p.depth, 0) / pts.length;
          return { ...face, pts, avgDepth };
        })
        .sort((a, b) => b.avgDepth - a.avgDepth);

      for (const face of sortedFaces) {
        if (face.pts.some((p) => !p.visible)) continue;
        const dot = Math.max(
          0,
          face.normal.x * lightVec.x +
            face.normal.y * lightVec.y +
            face.normal.z * lightVec.z
        );
        const rimBoost = camera.rim_light && face.normal.z > 0.5 ? 0.18 : 0;
        const shade = Math.min(1, 0.24 + (dot * 0.68 + rimBoost) * intensityScale);
        const r = Math.round((210 * (1 - 0.18) + lr * 0.18) * shade);
        const g = Math.round((215 * (1 - 0.18) + lg * 0.18) * shade);
        const b = Math.round((224 * (1 - 0.18) + lb * 0.18) * shade);

        ctx.beginPath();
        face.pts.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.fillStyle = `rgba(${r},${g},${b},0.88)`;
        ctx.fill();
        ctx.strokeStyle = camera.rim_light
          ? 'rgba(147,197,253,0.75)'
          : 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    }

    // 3. Character mannequin cylinder + head + pose limbs
    const charVisible =
      objects.find((o) => o.id === 'character')?.visible !== false;
    if (charVisible) {
      const cx = 1.45;
      const cz = 0.35;
      const crouchOffset = activePose.crouch * 0.38;
      const torsoRad = (activePose.torsoYaw * Math.PI) / 180;
      const leanX = Math.sin(torsoRad) * activePose.lean * 0.35;
      const leanZ = Math.cos(torsoRad) * activePose.lean * 0.35;

      const pelvis = proj({ x: cx, y: -0.25 - crouchOffset * 0.4, z: cz });
      const shoulder = proj({
        x: cx + leanX,
        y: 0.42 - crouchOffset,
        z: cz + leanZ,
      });
      const head = proj({
        x: cx + leanX * 1.2,
        y: 0.74 - crouchOffset,
        z: cz + leanZ * 1.2,
      });
      const handL = proj({
        x: cx - 0.34 * Math.cos(torsoRad),
        y: 0.1 + activePose.armRaise * 0.55 - crouchOffset,
        z: cz - 0.34 * Math.sin(torsoRad),
      });
      const handR = proj({
        x: cx + 0.34 * Math.cos(torsoRad),
        y: 0.1 + activePose.armRaise * 0.55 - crouchOffset,
        z: cz + 0.34 * Math.sin(torsoRad),
      });
      const footL = proj({ x: cx - 0.16, y: -0.9, z: cz });
      const footR = proj({ x: cx + 0.16, y: -0.9, z: cz });

      ctx.strokeStyle = 'rgba(229,231,235,0.78)';
      ctx.lineWidth = 2;
      const drawSeg = (p1: ReturnType<typeof proj>, p2: ReturnType<typeof proj>) => {
        if (!p1.visible || !p2.visible) return;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      };
      drawSeg(footL, pelvis);
      drawSeg(footR, pelvis);
      drawSeg(pelvis, shoulder);
      drawSeg(shoulder, head);
      drawSeg(shoulder, handL);
      drawSeg(shoulder, handR);

      if (head.visible) {
        ctx.beginPath();
        ctx.arc(head.x, head.y, Math.max(7, 52 / Math.max(2, head.depth)), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(244,245,247,0.22)';
        ctx.fill();
        ctx.stroke();
      }
    }

    // 4. Director view overlays: Orbit motion path + Camera frustum + Light orb
    if (camera.view_mode === 'director') {
      const camVisible =
        objects.find((o) => o.id === 'camera')?.visible !== false;
      if (camVisible) {
        // Orbit dotted circle
        ctx.strokeStyle = 'rgba(59,130,246,0.55)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        for (let deg = 0; deg <= 360; deg += 12) {
          const rad = (deg * Math.PI) / 180;
          const pt = proj({
            x: Math.sin(rad) * 2.1,
            y: -0.1,
            z: -Math.cos(rad) * 2.1,
          });
          if (deg === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        const camYawRad = (animatedCamera.yaw * Math.PI) / 180;
        const camPos = proj({
          x: Math.sin(camYawRad) * 2.1,
          y: 0.15 - animatedCamera.pitch * 0.02,
          z: -Math.cos(camYawRad) * 2.1,
        });
        const targetPos = proj({ x: 0, y: 0, z: 0 });
        if (camPos.visible && targetPos.visible) {
          ctx.strokeStyle = '#3B82F6';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(camPos.x, camPos.y);
          ctx.lineTo(targetPos.x - 26, targetPos.y - 22);
          ctx.moveTo(camPos.x, camPos.y);
          ctx.lineTo(targetPos.x + 26, targetPos.y + 22);
          ctx.stroke();

          ctx.fillStyle = '#3B82F6';
          ctx.fillRect(camPos.x - 7, camPos.y - 5, 14, 10);
        }
      }

      const lightVisible =
        objects.find((o) => o.id === 'light')?.visible !== false;
      if (lightVisible) {
        const lightPt = proj({
          x: lightVec.x * 2.3,
          y: lightVec.y * 2.1,
          z: lightVec.z * 2.3,
        });
        if (lightPt.visible) {
          ctx.beginPath();
          ctx.arc(lightPt.x, lightPt.y, 9, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${lr},${lg},${lb},0.9)`;
          ctx.fill();
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
    } else {
      // Camera POV rule-of-thirds reticle
      ctx.strokeStyle = 'rgba(59,130,246,0.38)';
      ctx.lineWidth = 1;
      ctx.strokeRect(24, 20, w - 48, h - 40);
      ctx.beginPath();
      ctx.moveTo(w / 3, 20);
      ctx.lineTo(w / 3, h - 20);
      ctx.moveTo((2 * w) / 3, 20);
      ctx.lineTo((2 * w) / 3, h - 20);
      ctx.moveTo(24, h / 3);
      ctx.lineTo(w - 24, h / 3);
      ctx.moveTo(24, (2 * h) / 3);
      ctx.lineTo(w - 24, (2 * h) / 3);
      ctx.stroke();
    }
  }, [camera, animatedCamera, objects, activePose]);

  // Code Video Card frame playback & Canvas2D render (SSR-safe)
  const totalCodeFrames = Math.max(
    1,
    Math.round(codeConfig.duration_sec * (codeConfig.fps || 30))
  );

  useEffect(() => {
    if (!codePlaying || typeof window === 'undefined') return;
    const intervalMs = Math.max(16, Math.round(1000 / (codeConfig.fps || 30)));
    const timer = window.setInterval(() => {
      setCodeFrame((prev) => {
        if (prev + 1 >= totalCodeFrames) {
          setCodePlaying(false);
          return 0;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [codePlaying, codeConfig.fps, totalCodeFrames]);

  const drawCodeVideoFrame = useCallback(
    (canvas: HTMLCanvasElement, frameIdx: number) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      const progress = Math.min(1, Math.max(0, frameIdx / Math.max(1, totalCodeFrames - 1)));

      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = codeConfig.brand_primary || '#111315';
      ctx.fillRect(0, 0, w, h);

      // Subtle animated geometric accent bar
      ctx.fillStyle = codeConfig.brand_accent || '#2563EB';
      ctx.fillRect(16, 16, Math.max(24, (w - 32) * (0.25 + 0.75 * progress)), 4);

      // SKU Header & Price pill
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.font = '600 11px monospace';
      ctx.fillText(`${sku.sku_code} · ${codeConfig.aspect_ratio}`, 16, 42);

      // Animated Title
      const titleOffset = Math.max(0, (1 - Math.min(1, progress * 3)) * 16);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 17px sans-serif';
      ctx.fillText(String(codeConfig.title ?? '').slice(0, 22), 16, 72 + titleOffset);

      // Price pill
      ctx.fillStyle = typeof codeConfig.brand_accent === 'string' && codeConfig.brand_accent ? codeConfig.brand_accent : '#2563EB';
      ctx.fillRect(16, 86, 86, 26);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 13px monospace';
      ctx.fillText(String(codeConfig.price_label ?? '').slice(0, 12), 24, 104);

      // 3 Sequential Selling Point Cards
      codeConfig.selling_points.slice(0, 3).forEach((pt, idx) => {
        const revealStart = idx * 0.22;
        const alpha = Math.max(0.18, Math.min(1, (progress - revealStart) * 3.5 + 0.25));
        const y = 128 + idx * 46;
        ctx.fillStyle = `rgba(255,255,255,${(0.1 * alpha).toFixed(2)})`;
        ctx.fillRect(16, y, w - 32, 36);
        ctx.strokeStyle = `rgba(255,255,255,${(0.24 * alpha).toFixed(2)})`;
        ctx.strokeRect(16, y, w - 32, 36);
        ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(2)})`;
        ctx.font = '500 12px sans-serif';
        ctx.fillText(`0${idx + 1} · ${String(pt || '').slice(0, 24)}`, 26, y + 22);
      });

      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.font = '500 10px monospace';
      ctx.fillText(
        `F ${String(frameIdx).padStart(3, '0')}/${totalCodeFrames} · ${codeConfig.fps}fps`,
        16,
        h - 14
      );
    },
    [codeConfig, sku.sku_code, totalCodeFrames]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const canvas = codeCanvasRef.current;
    if (!canvas) return;
    drawCodeVideoFrame(canvas, codeFrame);
  }, [codeFrame, drawCodeVideoFrame]);

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      x: e.clientX,
      y: e.clientY,
      yaw: camera.orbit_yaw_deg,
      pitch: camera.orbit_pitch_deg,
    };
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = dragRef.current;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    setCamera((prev) => ({
      ...prev,
      orbit_yaw_deg: Math.max(-180, Math.min(180, Math.round(start.yaw + dx * 0.5))),
      orbit_pitch_deg: Math.max(-60, Math.min(60, Math.round(start.pitch + dy * 0.35))),
    }));
  };

  const handleStagePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      dragRef.current = null;
    }
  };

  const handleLightDomeClick = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = domeRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    const az = Math.round((Math.atan2(nx, -ny) * 180) / Math.PI);
    const elDeg = Math.max(10, Math.min(86, Math.round(85 - Math.min(1, Math.hypot(nx, ny)) * 65)));
    setCamera((prev) => ({
      ...prev,
      light_azimuth_deg: az,
      light_elevation_deg: elDeg,
    }));
  };

  const handleCaptureKeyframe = () => {
    const nextKf: CapturedKeyframe = {
      id: `kf_${Date.now().toString(36)}`,
      timeSec: Number(playheadSec.toFixed(2)),
      yaw: animatedCamera.yaw,
      pitch: animatedCamera.pitch,
      fov: animatedCamera.fov,
      zoom: Number(animatedCamera.zoom.toFixed(2)),
      poseId: selectedPoseId,
      kelvin: camera.light_kelvin,
    };
    setKeyframes((prev) => [...prev.slice(-11), nextKf]);
    onNotice?.({
      type: 'info',
      text: `已捕获关键帧 @ ${nextKf.timeSec}s（Yaw ${Math.round(nextKf.yaw)}°）`,
    });
  };

  const handleSyncToStoryboard = async () => {
    if (syncingStoryboard) return;
    setSyncingStoryboard(true);
    try {
      const directive = `[3D-BOX Previs] ${camera.motion_preset.toUpperCase()} · FOV ${camera.fov_deg}° · Yaw ${camera.orbit_yaw_deg}° / Pitch ${camera.orbit_pitch_deg}° · Pose ${activePose.label} · ${camera.light_kelvin}K`;
      const baseSb = storyboard;
      const res = await saveOrGenerateVideoStoryboard(
        sku.id,
        baseSb
          ? {
              storyboard: {
                ...baseSb,
                lighting_kelvin: camera.light_kelvin,
                custom_brief: directive,
                shots: baseSb.shots.map((s, idx) =>
                  idx === 0
                    ? {
                        ...s,
                        camera_movement: `${camera.motion_preset} (FOV ${camera.fov_deg}°)`,
                        lighting_kelvin: camera.light_kelvin,
                        director_note: directive,
                      }
                    : s
                ),
              },
            }
          : {
              platform: 'tiktok',
              duration_sec: 15,
              lighting_kelvin: camera.light_kelvin,
              custom_brief: directive,
            }
      );
      onStoryboardSynced?.(res.storyboard);
      onNotice?.({ type: 'info', text: '已将 3D 白模机位与布光参数同步至分镜表' });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '同步至分镜失败',
      });
    } finally {
      setSyncingStoryboard(false);
    }
  };

  const handleApplyCodeJson = (raw: string) => {
    setCodeJsonDraft(raw);
    try {
      const parsedUnknown: unknown = JSON.parse(raw);
      if (!parsedUnknown || typeof parsedUnknown !== 'object' || Array.isArray(parsedUnknown)) {
        throw new Error('JSON 必须为对象');
      }
      const parsed = parsedUnknown as Record<string, unknown>;
      const strFields = ['title', 'price_label', 'brand_primary', 'brand_accent', 'aspect_ratio'] as const;
      for (const field of strFields) {
        if (field in parsed && (typeof parsed[field] !== 'string' || !parsed[field])) {
          throw new Error(`字段 ${field} 必须为非空字符串`);
        }
      }
      if ('aspect_ratio' in parsed && !['9:16', '16:9', '1:1'].includes(String(parsed.aspect_ratio))) {
        throw new Error('aspect_ratio 仅支持 9:16 / 16:9 / 1:1');
      }
      if ('selling_points' in parsed && (!Array.isArray(parsed.selling_points) || parsed.selling_points.some((v) => typeof v !== 'string'))) {
        throw new Error('selling_points 必须为字符串数组');
      }
      if ('duration_sec' in parsed && (typeof parsed.duration_sec !== 'number' || !Number.isFinite(parsed.duration_sec))) {
        throw new Error('duration_sec 必须为有效数字');
      }
      setCodeConfig((prev) => ({
        ...prev,
        title: typeof parsed.title === 'string' ? parsed.title : prev.title,
        price_label: typeof parsed.price_label === 'string' ? parsed.price_label : prev.price_label,
        brand_primary: typeof parsed.brand_primary === 'string' ? parsed.brand_primary : prev.brand_primary,
        brand_accent: typeof parsed.brand_accent === 'string' ? parsed.brand_accent : prev.brand_accent,
        aspect_ratio:
          parsed.aspect_ratio === '9:16' || parsed.aspect_ratio === '16:9' || parsed.aspect_ratio === '1:1'
            ? parsed.aspect_ratio
            : prev.aspect_ratio,
        selling_points: Array.isArray(parsed.selling_points)
          ? parsed.selling_points.slice(0, 3).map(String)
          : prev.selling_points,
        fps: parsed.fps === 60 ? 60 : parsed.fps === 30 ? 30 : prev.fps,
        duration_sec:
          typeof parsed.duration_sec === 'number'
            ? Math.max(2, Math.min(30, parsed.duration_sec))
            : prev.duration_sec,
      }));
      setCodeJsonError(null);
    } catch (err) {
      setCodeJsonError(err instanceof Error ? err.message : 'JSON 解析失败');
    }
  };

  const handleExportCodeKeyframes = () => {
    if (typeof document === 'undefined') return;
    const offscreen = document.createElement('canvas');
    offscreen.width = 270;
    offscreen.height = 360;
    const sampleFrames = [
      0,
      Math.floor(totalCodeFrames * 0.33),
      Math.floor(totalCodeFrames * 0.66),
      Math.max(0, totalCodeFrames - 1),
    ];
    const urls: string[] = [];
    for (const f of sampleFrames) {
      drawCodeVideoFrame(offscreen, f);
      urls.push(offscreen.toDataURL('image/png'));
    }
    setExportedKeyframes(urls);
    onNotice?.({ type: 'info', text: `已导出 ${urls.length} 张参数化代码视频关键帧` });
  };

  const handleSyncCodeVideoToTimeline = async () => {
    if (syncingTimeline) return;
    setSyncingTimeline(true);
    try {
      const segDur = Math.max(1, Number((codeConfig.duration_sec / 3).toFixed(1)));
      const existingTimeline = storyboard?.timeline;
      const res = await saveVideoStoryboardTimeline(sku.id, {
        ...(existingTimeline?.video_track ? { video_track: existingTimeline.video_track } : {}),
        ...(existingTimeline?.voiceover_track ? { voiceover_track: existingTimeline.voiceover_track } : {}),
        ...(existingTimeline?.music_track ? { music_track: existingTimeline.music_track } : {}),
        ...(existingTimeline?.subtitle_safe_zone ? { subtitle_safe_zone: existingTimeline.subtitle_safe_zone } : {}),
        mute_enforced: existingTimeline?.mute_enforced ?? true,
        original_audio_decibel: existingTimeline?.original_audio_decibel ?? -60,
        subtitle_track: codeConfig.selling_points.slice(0, 3).map((pt, idx) => ({
          id: `code_sub_${idx + 1}`,
          shot_id: storyboard?.shots?.[idx]?.id || `shot_${idx + 1}`,
          text: `${pt} (${codeConfig.price_label})`,
          start_sec: Number((idx * segDur).toFixed(1)),
          duration_sec: segDur,
          safe_zone: 'bottom_20pct_right_15pct_clear',
        })),
      });
      if (res.storyboard) {
        onStoryboardSynced?.(res.storyboard);
      }
      onNotice?.({ type: 'info', text: '已将代码视频卖点卡片同步至四轨时间轴' });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '同步至时间轴失败',
      });
    } finally {
      setSyncingTimeline(false);
    }
  };

  const activeOrientationFace =
    Math.abs(camera.orbit_pitch_deg) > 35
      ? camera.orbit_pitch_deg > 0
        ? 'BOTTOM'
        : 'TOP'
      : Math.abs(camera.orbit_yaw_deg) > 135
        ? 'BACK'
        : Math.abs(camera.orbit_yaw_deg) > 45
          ? 'SIDE'
          : 'FRONT';

  return (
    <div
      data-testid="whitebox-previs-stage"
      className="mx-auto max-w-[1440px] space-y-4"
    >
      {/* Top 3-Column LibTV 3D-BOX Studio + TapNow 3D Angle/Lighting */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left: Object Tree + 19 Pose Presets */}
        <SurfaceCard padding="sm" className="space-y-3 xl:col-span-3">
          <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-2">
            <span className="text-xs font-semibold text-[var(--ef-ink)]">
              场景层级
            </span>
            <Badge mono variant="neutral">
              {objects.length}
            </Badge>
          </div>
          <div className="space-y-1">
            {objects.map((obj) => (
              <div
                key={obj.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[11px]"
              >
                <span className="truncate font-medium text-[var(--ef-ink)]">
                  {obj.label}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`${obj.label} 显隐`}
                    onClick={() =>
                      setObjects((prev) =>
                        prev.map((item) =>
                          item.id === obj.id
                            ? { ...item, visible: !item.visible }
                            : item
                        )
                      )
                    }
                    className="rounded p-1 text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                  >
                    {obj.visible ? (
                      <Eye className="h-3 w-3" />
                    ) : (
                      <EyeOff className="h-3 w-3" />
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`${obj.label} 锁定`}
                    onClick={() =>
                      setObjects((prev) =>
                        prev.map((item) =>
                          item.id === obj.id
                            ? { ...item, locked: !item.locked }
                            : item
                        )
                      )
                    }
                    className="rounded p-1 text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                  >
                    {obj.locked ? (
                      <Lock className="h-3 w-3" />
                    ) : (
                      <Unlock className="h-3 w-3" />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between border-t border-[var(--ef-border)] pt-2.5">
            <span className="text-xs font-semibold text-[var(--ef-ink)]">
              白模姿态
            </span>
            <Badge mono variant="neutral">
              19
            </Badge>
          </div>
          <div
            data-testid="whitebox-pose-grid"
            className="grid max-h-[210px] grid-cols-2 gap-1 overflow-y-auto pr-0.5"
          >
            {POSE_PRESETS.map((pose) => {
              const active = pose.id === selectedPoseId;
              return (
                <button
                  key={pose.id}
                  type="button"
                  data-testid={`whitebox-pose-${pose.id}`}
                  aria-pressed={active}
                  onClick={() => setSelectedPoseId(pose.id)}
                  className={`truncate rounded-lg border px-2 py-1.5 text-left text-[10px] font-medium transition-colors ${
                    active
                      ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {pose.label}
                </button>
              );
            })}
          </div>
        </SurfaceCard>

        {/* Center: Dual-View 3D Canvas Stage + Animation Timeline */}
        <SurfaceCard padding="sm" className="flex flex-col gap-3 xl:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5">
              {(
                [
                  { id: 'director' as const, label: '导演视角' },
                  { id: 'camera' as const, label: '机位视角' },
                ] as const
              ).map((mode) => {
                const active = camera.view_mode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    data-testid={`whitebox-view-${mode.id}`}
                    aria-pressed={active}
                    onClick={() =>
                      setCamera((prev) => ({ ...prev, view_mode: mode.id }))
                    }
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1">
              {MOTION_PRESETS.map((mp) => {
                const active = camera.motion_preset === mp.id;
                return (
                  <button
                    key={mp.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setCamera((prev) => ({ ...prev, motion_preset: mp.id }))
                    }
                    className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition-colors ${
                      active
                        ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    {mp.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Interactive Canvas2D 3D Stage */}
          <div className="relative overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[#0B0C0E]">
            <canvas
              ref={stageCanvasRef}
              width={640}
              height={360}
              data-testid="whitebox-3d-canvas"
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onPointerCancel={handleStagePointerUp}
              className="aspect-video w-full cursor-grab touch-none active:cursor-grabbing"
            />
            <div
              data-photo-scrim="true"
              className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-lg bg-black/70 px-2 py-1 font-mono-tabular text-[10px] text-white backdrop-blur-sm"
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: '#16A34A' }}
              />
              0 积分白模预演 · {activePose.label}
            </div>
            <div
              data-photo-scrim="true"
              className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-black/70 px-2.5 py-1 font-mono-tabular text-[10px] text-white backdrop-blur-sm"
            >
              FOV {camera.fov_deg}° · {camera.light_kelvin}K · 1920×1080
            </div>
          </div>

          {/* Bottom Animation Timeline (30/60 fps + Keyframes) */}
          <div
            data-testid="whitebox-animation-timeline"
            className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="whitebox-play-btn"
                  onClick={() => setIsPlaying((v) => !v)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 text-[11px] font-medium text-[var(--ef-primary-ink)]"
                >
                  {isPlaying ? (
                    <Pause className="h-3 w-3" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                  {isPlaying ? '暂停' : '预演'}
                </button>
                <span className="font-mono-tabular text-[11px] text-[var(--ef-ink)]">
                  {playheadSec.toFixed(2)}s / {totalAnimSec}.00s
                </span>
                <div className="inline-flex rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-0.5">
                  {([30, 60] as const).map((fpsVal) => (
                    <button
                      key={fpsVal}
                      type="button"
                      onClick={() =>
                        setCamera((prev) => ({ ...prev, fps: fpsVal }))
                      }
                      className={`rounded px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium ${
                        (camera.fps || 30) === fpsVal
                          ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'text-[var(--ef-ink-muted)]'
                      }`}
                    >
                      {fpsVal}fps
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  data-testid="whitebox-capture-keyframe-btn"
                  leftIcon={<KeyRound className="h-3 w-3" aria-hidden="true" />}
                  onClick={handleCaptureKeyframe}
                >
                  捕获关键帧 ({keyframes.length})
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  loading={syncingStoryboard}
                  leftIcon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
                  onClick={() => void handleSyncToStoryboard()}
                >
                  同步分镜
                </Button>
              </div>
            </div>

            <input
              type="range"
              aria-label="白模动画时间轴"
              min={0}
              max={totalAnimSec}
              step={0.05}
              value={playheadSec}
              onChange={(e) => {
                setIsPlaying(false);
                setPlayheadSec(Number(e.target.value));
              }}
              className="h-1.5 w-full cursor-pointer accent-[var(--ef-accent)]"
            />
          </div>
        </SurfaceCard>

        {/* Right: TapNow 3D Multi-Angle Cube + 3D Spherical Lighting */}
        <SurfaceCard padding="sm" className="space-y-3 xl:col-span-3">
          <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
              <Box className="h-3.5 w-3.5" />
              3D 多角度控制
            </span>
            <button
              type="button"
              title="重置相机"
              onClick={() => setCamera(DEFAULT_CAMERA)}
              className="rounded p-1 text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>

          {/* 3D Cube Orientation Indicator */}
          <div className="flex items-center justify-between rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] font-mono-tabular text-[10px] font-bold text-[var(--ef-accent)]">
              {activeOrientationFace}
            </div>
            <div className="grid grid-cols-2 gap-1 text-right font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
              <span>Yaw {camera.orbit_yaw_deg}°</span>
              <span>Pitch {camera.orbit_pitch_deg}°</span>
              <span>Zoom {camera.zoom.toFixed(2)}×</span>
              <span>FOV {camera.fov_deg}°</span>
            </div>
          </div>

          {/* Yaw / Pitch / Zoom / FOV Sliders */}
          <div className="space-y-2 text-[11px]">
            <label className="block space-y-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ef-ink-muted)]">旋转 Yaw</span>
                <span className="font-mono-tabular">{camera.orbit_yaw_deg}°</span>
              </div>
              <input
                type="range"
                aria-label="3D 旋转 Yaw"
                min={-180}
                max={180}
                value={camera.orbit_yaw_deg}
                onChange={(e) =>
                  setCamera((prev) => ({
                    ...prev,
                    orbit_yaw_deg: Number(e.target.value),
                  }))
                }
                className="h-1.5 w-full cursor-pointer accent-[var(--ef-primary)]"
              />
            </label>
            <label className="block space-y-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ef-ink-muted)]">倾斜 Pitch</span>
                <span className="font-mono-tabular">{camera.orbit_pitch_deg}°</span>
              </div>
              <input
                type="range"
                aria-label="3D 倾斜 Pitch"
                min={-60}
                max={60}
                value={camera.orbit_pitch_deg}
                onChange={(e) =>
                  setCamera((prev) => ({
                    ...prev,
                    orbit_pitch_deg: Number(e.target.value),
                  }))
                }
                className="h-1.5 w-full cursor-pointer accent-[var(--ef-primary)]"
              />
            </label>
            <label className="block space-y-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ef-ink-muted)]">缩放 Zoom</span>
                <span className="font-mono-tabular">{camera.zoom.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                aria-label="3D 缩放 Zoom"
                min={0.5}
                max={1.8}
                step={0.05}
                value={camera.zoom}
                onChange={(e) =>
                  setCamera((prev) => ({
                    ...prev,
                    zoom: Number(e.target.value),
                  }))
                }
                className="h-1.5 w-full cursor-pointer accent-[var(--ef-primary)]"
              />
            </label>
            <label className="block space-y-0.5">
              <div className="flex justify-between">
                <span className="text-[var(--ef-ink-muted)]">广角 FOV</span>
                <span className="font-mono-tabular">{camera.fov_deg}°</span>
              </div>
              <input
                type="range"
                aria-label="摄像机广角 FOV"
                min={24}
                max={90}
                value={camera.fov_deg}
                onChange={(e) =>
                  setCamera((prev) => ({
                    ...prev,
                    fov_deg: Number(e.target.value),
                  }))
                }
                className="h-1.5 w-full cursor-pointer accent-[var(--ef-primary)]"
              />
            </label>
          </div>

          {/* 3D Spherical Lighting */}
          <div className="space-y-2 border-t border-[var(--ef-border)] pt-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
                <Sun className="h-3.5 w-3.5" />
                3D 球形布光
              </span>
              <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                {camera.light_kelvin}K
              </span>
            </div>

            <div className="flex items-center gap-3">
              <div
                ref={domeRef}
                role="application"
                aria-label="3D 球形布光位置"
                onPointerDown={handleLightDomeClick}
                className="relative h-16 w-16 shrink-0 cursor-crosshair rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)]"
              >
                <span
                  style={{
                    left: `${50 + Math.sin((camera.light_azimuth_deg * Math.PI) / 180) * 35}%`,
                    top: `${50 - Math.cos((camera.light_azimuth_deg * Math.PI) / 180) * 35}%`,
                  }}
                  className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[var(--ef-accent)]"
                />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5 text-[10px]">
                <label className="block">
                  <div className="flex justify-between">
                    <span>亮度</span>
                    <span className="font-mono-tabular">{camera.light_intensity}%</span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={100}
                    value={camera.light_intensity}
                    onChange={(e) =>
                      setCamera((prev) => ({
                        ...prev,
                        light_intensity: Number(e.target.value),
                      }))
                    }
                    className="h-1 w-full cursor-pointer accent-[var(--ef-primary)]"
                  />
                </label>
                <label className="block">
                  <div className="flex justify-between">
                    <span>色温</span>
                    <span className="font-mono-tabular">{camera.light_kelvin}K</span>
                  </div>
                  <input
                    type="range"
                    min={2800}
                    max={7500}
                    step={100}
                    value={camera.light_kelvin}
                    onChange={(e) =>
                      setCamera((prev) => ({
                        ...prev,
                        light_kelvin: Number(e.target.value),
                      }))
                    }
                    className="h-1 w-full cursor-pointer accent-[var(--ef-primary)]"
                  />
                </label>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {LIGHTING_PRESETS_6.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    setCamera((prev) => ({
                      ...prev,
                      light_azimuth_deg: preset.az,
                      light_elevation_deg: preset.el,
                      light_intensity: preset.intensity,
                      light_kelvin: preset.kelvin,
                      rim_light: preset.rim,
                    }))
                  }
                  className="truncate rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-1.5 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--ef-ink)]">
              <input
                type="checkbox"
                checked={Boolean(camera.rim_light)}
                onChange={(e) =>
                  setCamera((prev) => ({ ...prev, rim_light: e.target.checked }))
                }
                className="h-3.5 w-3.5 accent-[var(--ef-ink)]"
              />
              开启轮廓光 (Rim Light)
            </label>
          </div>
        </SurfaceCard>
      </div>

      {/* Bottom: Fable / Remotion-Style Parametric Code Video Card */}
      <SurfaceCard
        data-testid="code-video-card-panel"
        padding="md"
        className="space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-[var(--ef-ink)]" />
            <span className="text-xs font-semibold text-[var(--ef-ink)]">
              参数化代码视频卡 (Code Video JSON)
            </span>
            <Badge mono variant="neutral">
              {codeConfig.fps} fps · 零文字乱码
            </Badge>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="xs"
              data-testid="code-video-export-keyframes-btn"
              leftIcon={<Download className="h-3 w-3" aria-hidden="true" />}
              onClick={handleExportCodeKeyframes}
            >
              导出关键帧序列
            </Button>
            <Button
              variant="primary"
              size="xs"
              data-testid="code-video-sync-timeline-btn"
              loading={syncingTimeline}
              leftIcon={<Film className="h-3 w-3" aria-hidden="true" />}
              onClick={() => void handleSyncCodeVideoToTimeline()}
            >
              同步到时间轴
            </Button>
            <button
              type="button"
              onClick={() => setCodePanelOpen((v) => !v)}
              className="rounded-lg border border-[var(--ef-border)] px-2 py-1 text-[10px] text-[var(--ef-ink-secondary)]"
            >
              {codePanelOpen ? '收起' : '展开'}
            </button>
          </div>
        </div>

        {codePanelOpen && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Frame-Accurate Canvas2D Preview */}
            <div className="flex flex-col items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 lg:col-span-4">
              <canvas
                ref={codeCanvasRef}
                width={270}
                height={340}
                data-testid="code-video-preview-canvas"
                className="w-full max-w-[230px] rounded-xl border border-[var(--ef-border-strong)] shadow-sm"
              />
              <div className="flex w-full items-center gap-2">
                <button
                  type="button"
                  data-testid="code-video-play-btn"
                  onClick={() => setCodePlaying((v) => !v)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 text-[11px] font-medium text-[var(--ef-primary-ink)]"
                >
                  {codePlaying ? (
                    <Pause className="h-3 w-3" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                  {codePlaying ? '暂停' : '播放'}
                </button>
                <input
                  type="range"
                  aria-label="代码视频帧进度"
                  min={0}
                  max={Math.max(1, totalCodeFrames - 1)}
                  value={codeFrame}
                  onChange={(e) => {
                    setCodePlaying(false);
                    setCodeFrame(Number(e.target.value));
                  }}
                  className="h-1.5 flex-1 cursor-pointer accent-[var(--ef-accent)]"
                />
                <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  #{codeFrame}
                </span>
              </div>
            </div>

            {/* Editable Parameters + Raw JSON */}
            <div className="space-y-3 lg:col-span-8">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    品牌主色
                  </label>
                  <input
                    type="text"
                    value={codeConfig.brand_primary}
                    onChange={(e) => {
                      const next = { ...codeConfig, brand_primary: e.target.value };
                      setCodeConfig(next);
                      setCodeJsonDraft(JSON.stringify(next, null, 2));
                    }}
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 font-mono-tabular text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    标题
                  </label>
                  <input
                    type="text"
                    value={codeConfig.title}
                    onChange={(e) => {
                      const next = { ...codeConfig, title: e.target.value };
                      setCodeConfig(next);
                      setCodeJsonDraft(JSON.stringify(next, null, 2));
                    }}
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    价格标签
                  </label>
                  <input
                    type="text"
                    value={codeConfig.price_label}
                    onChange={(e) => {
                      const next = { ...codeConfig, price_label: e.target.value };
                      setCodeConfig(next);
                      setCodeJsonDraft(JSON.stringify(next, null, 2));
                    }}
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 font-mono-tabular text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    FPS
                  </label>
                  <select
                    aria-label="代码视频帧率"
                    value={codeConfig.fps}
                    onChange={(e) => {
                      const next = {
                        ...codeConfig,
                        fps: (Number(e.target.value) === 60 ? 60 : 30) as 30 | 60,
                      };
                      setCodeConfig(next);
                      setCodeJsonDraft(JSON.stringify(next, null, 2));
                    }}
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 font-mono-tabular text-xs"
                  >
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                    JSON 参数配置（实时驱动画面与 3 张卖点卡）
                  </span>
                  {codeJsonError && (
                    <span className="text-[10px] text-[#DC2626]">{codeJsonError}</span>
                  )}
                </div>
                <textarea
                  rows={7}
                  aria-label="代码视频 JSON 参数"
                  data-testid="code-video-json-textarea"
                  value={codeJsonDraft}
                  onChange={(e) => handleApplyCodeJson(e.target.value)}
                  className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-2.5 font-mono-tabular text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </div>

              {exportedKeyframes.length > 0 && (
                <div
                  data-testid="code-video-exported-frames"
                  className="grid grid-cols-4 gap-2"
                >
                  {exportedKeyframes.map((url, idx) => (
                    <div
                      key={`kf_export_${idx}`}
                      className="overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1"
                    >
                      <img
                        src={url}
                        alt={`关键帧 ${idx + 1}`}
                        className="aspect-[3/4] w-full rounded object-cover"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
