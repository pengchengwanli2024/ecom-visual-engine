import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Aperture,
  Camera,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Download,
  ExternalLink,
  Film,
  Grid3X3,
  Link2,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  Radar,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Video,
  Wand2,
} from 'lucide-react';
import {
  breakdownVideoStoryboard,
  deduceVideoStoryboardShot,
  fetchVideoStoryboard,
  getProposalHtmlUrl,
  reshootVideoStoryboardShot,
  runRippleCheck,
  saveOrGenerateVideoStoryboard,
  sliceGridImage,
} from '../api/creative';
import {
  useWorkbenchStore,
  type VideoDirectorTab,
} from '../store/useWorkbenchStore';
import type {
  BrandPreset,
  FrameDeconstructResult,
  RippleAlert,
  RippleCheckResponse,
  SkuProject,
  VideoHookVariant,
  VideoStoryboard,
  VideoStoryboardPlatform,
  VideoStoryboardShot,
} from '../types/workbench';
import { CinemaOpticsPanel } from './Canvas/CinemaOpticsPanel';
import { ContinuityLedgerPanel } from './ContinuityLedgerPanel';
import { GridSliceModal } from './DetailEditor/GridSliceModal';
import { SafeImage } from './SafeImage';
import { FrameDeconstructPanel } from './Video/FrameDeconstructPanel';
import { WhiteBoxPrevisStage } from './Video/WhiteBoxPrevisStage';
import { VideoTimelineDock } from './VideoTimelineDock';
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  Textarea,
} from './ui';

interface Props {
  sku: SkuProject;
  brand?: BrandPreset | null;
  compact?: boolean;
  fullPage?: boolean;
  headerLeftSlot?: ReactNode;
  headerTabsSlot?: ReactNode;
  /** When set (e.g. from VideoDirectorView), renders the dedicated sub-view workspace */
  directorSection?: VideoDirectorTab;
  onDirectorSectionChange?: (tab: VideoDirectorTab) => void;
  onNotice?: (notice: { type: 'info' | 'error'; text: string }) => void;
  onStoryboardChange?: (storyboard: VideoStoryboard) => void;
}

type LegacyDirectorTab = 'script' | 'breakdown' | 'ripple';

interface CameraPresetOption {
  id: string;
  label: string;
  camera_body: string;
  lens: string;
  lighting_kelvin: number;
}

const ASPECT_QUICK_PILLS: Array<{
  aspect: string;
  platform: VideoStoryboardPlatform;
}> = [
  { aspect: '9:16', platform: 'tiktok' },
  { aspect: '3:4', platform: 'ozon_video' },
  { aspect: '16:9', platform: 'amazon_video' },
];

const PLATFORM_OPTIONS: Array<{
  value: VideoStoryboardPlatform;
  label: string;
}> = [
  { value: 'tiktok', label: 'TikTok 9:16' },
  { value: 'reels', label: 'Reels 9:16' },
  { value: 'ozon_video', label: 'Ozon 3:4' },
  { value: 'douyin', label: '抖音 9:16' },
  { value: 'amazon_video', label: 'Amazon 16:9' },
];

const CAMERA_PRESETS: CameraPresetOption[] = [
  {
    id: 'arricam_cooke',
    label: 'Arricam LT · Cooke 50mm',
    camera_body: 'Arricam LT',
    lens: 'Cooke S4 50mm',
    lighting_kelvin: 5200,
  },
  {
    id: 'venice_macro',
    label: 'Sony Venice · 85mm Macro',
    camera_body: 'Sony Venice 2',
    lens: '85mm f/2.8 Macro',
    lighting_kelvin: 5600,
  },
  {
    id: 'hasselblad_35',
    label: 'Hasselblad · 35mm',
    camera_body: 'Hasselblad X2D',
    lens: '35mm Architectural',
    lighting_kelvin: 4800,
  },
];

const QUICK_RESHOOT_DIRECTIVES = [
  '强化金属倒角轮廓光与微距质感',
  '推进产品核心卖点细节，浅景深虚化背景',
  '保持 @Image1 主体稳定，消除背景杂乱元素',
  '增强前 3 秒动态视觉冲击力与光影对比',
] as const;

function resolveCameraPresetId(sb: VideoStoryboard | null): string {
  if (!sb) return CAMERA_PRESETS[0].id;
  const hit = CAMERA_PRESETS.find(
    (p) =>
      p.camera_body.toLowerCase() === (sb.camera_body || '').toLowerCase() ||
      (sb.camera_body || '')
        .toLowerCase()
        .includes(p.camera_body.split(' ')[0].toLowerCase())
  );
  return hit ? hit.id : CAMERA_PRESETS[0].id;
}

function platformToAspect(p: VideoStoryboardPlatform): string {
  if (p === 'ozon_video') return '3:4';
  if (p === 'amazon_video') return '16:9';
  return '9:16';
}

function isPlayableVideoUrl(url?: string | null): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:video/')) return true;
  const clean = trimmed.split(/[?#]/)[0].toLowerCase();
  return /\.(mp4|webm|mov|m4v|ogv)$/.test(clean);
}

function mergeOpticsDirective(existingNote: string, compiledPrompt: string): string {
  const cleaned = (existingNote || '')
    .replace(/\n?\[Cinema Optics:[\s\S]*?\]/g, '')
    .trim();
  const block = `[Cinema Optics: ${compiledPrompt}]`;
  return cleaned ? `${cleaned}\n${block}` : block;
}

export function VideoStoryboardPanel({
  sku,
  brand,
  compact = false,
  fullPage = false,
  headerLeftSlot,
  headerTabsSlot,
  directorSection,
  onDirectorSectionChange,
  onNotice,
  onStoryboardChange,
}: Props) {
  const storeTasks = useWorkbenchStore((s) => s.tasks);
  const engineConfig = useWorkbenchStore((s) => s.engineConfig);
  const pendingVideoAction = useWorkbenchStore((s) => s.pendingVideoAction);
  const setPendingVideoAction = useWorkbenchStore((s) => s.setPendingVideoAction);
  const [storyboard, setStoryboard] = useState<VideoStoryboard | null>(
    sku.video_storyboard ?? null
  );
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [switchingHookId, setSwitchingHookId] = useState<string | null>(null);
  const [deducingKey, setDeducingKey] = useState<string | null>(null);

  // Synced monitor & timeline playback state
  const [playheadSec, setPlayheadSec] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [monitorSourceMode, setMonitorSourceMode] = useState<'storyboard' | 'video'>(
    'storyboard'
  );
  const [selectedShotId, setSelectedShotId] = useState<string | null>(
    sku.video_storyboard?.shots?.[0]?.id ?? null
  );

  // Inner script/breakdown/deconstruct/ripple tabs (used standalone/compact or inside `script` section)
  const [activeTab, setActiveTab] = useState<LegacyDirectorTab>('script');
  const [scriptSubTab, setScriptSubTab] = useState<'shots' | 'breakdown' | 'deconstruct'>('shots');
  const [deconstructSeedResult, setDeconstructSeedResult] =
    useState<FrameDeconstructResult | null>(null);
  const [scriptV2Step, setScriptV2Step] = useState<1 | 2 | 3>(1);
  const [shotViewMode, setShotViewMode] = useState<'cards' | 'table'>('cards');
  const [tailHeadLinked, setTailHeadLinked] = useState<boolean>(true);
  const [compilingAllPrompts, setCompilingAllPrompts] = useState(false);
  const [newAssetRole, setNewAssetRole] = useState<'character' | 'scene' | 'prop'>('character');
  const [newAssetLabel, setNewAssetLabel] = useState('');
  const [newAssetRule, setNewAssetRule] = useState('');
  const [gridSliceOpen, setGridSliceOpen] = useState(false);
  const [slicingGrid, setSlicingGrid] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [expandedShotIds, setExpandedShotIds] = useState<Record<string, boolean>>({});

  // 4-Axis Breakdown state
  const [breakdownSourceRef, setBreakdownSourceRef] = useState<string>(
    sku.video_storyboard?.breakdown?.source_ref ||
      sku.competitor_images?.[0] ||
      `${sku.product_name} 15s 竞品参考`
  );
  const [breakdownNotes, setBreakdownNotes] = useState<string>(
    sku.video_storyboard?.breakdown?.notes ||
      '前3秒痛点对比，中段微距展示，尾帧CTA'
  );
  const [mergeBreakdown, setMergeBreakdown] = useState<boolean>(true);
  const [runningBreakdown, setRunningBreakdown] = useState(false);

  // Ripple Check state
  const [rippleResult, setRippleResult] = useState<RippleCheckResponse | null>(
    null
  );
  const [runningRipple, setRunningRipple] = useState(false);
  const [syncingAlertId, setSyncingAlertId] = useState<string | null>(null);

  // Generation controls
  const [platform, setPlatform] = useState<VideoStoryboardPlatform>(
    sku.video_storyboard?.platform ?? 'tiktok'
  );
  const [durationSec, setDurationSec] = useState<15 | 30>(
    sku.video_storyboard?.duration_sec === 30 ? 30 : 15
  );
  const [cameraPresetId, setCameraPresetId] = useState<string>(() =>
    resolveCameraPresetId(sku.video_storyboard ?? null)
  );

  // Single-shot reshoot & Cinema Optics paired studio state
  const [reshootOpenId, setReshootOpenId] = useState<string | null>(null);
  const [reshootNote, setReshootNote] = useState('');
  const [reshootCameraBody, setReshootCameraBody] = useState('');
  const [reshootLens, setReshootLens] = useState('');
  const [reshootKelvin, setReshootKelvin] = useState<number>(5200);
  const [reshootingId, setReshootingId] = useState<string | null>(null);
  const [syncedOpticsSummary, setSyncedOpticsSummary] = useState<string | null>(
    null
  );

  // Proposal 16:9 live preview state (client-safe for SSR)
  const [proposalPreviewMode, setProposalPreviewMode] = useState<'live' | 'deck'>(
    'live'
  );
  const [proposalFrameKey, setProposalFrameKey] = useState<number>(0);
  const [downloadingProposal, setDownloadingProposal] = useState(false);
  const [clientMounted, setClientMounted] = useState(false);

  useEffect(() => {
    setClientMounted(true);
  }, []);

  useEffect(() => {
    if (!pendingVideoAction || pendingVideoAction.type !== 'open_frame_deconstruct') {
      return;
    }
    if (pendingVideoAction.skuId && pendingVideoAction.skuId !== sku.id) {
      return;
    }
    setScriptSubTab('deconstruct');
    setActiveTab('breakdown');
    if (pendingVideoAction.result && typeof pendingVideoAction.result === 'object') {
      setDeconstructSeedResult(pendingVideoAction.result as FrameDeconstructResult);
    }
    setPendingVideoAction(null);
  }, [pendingVideoAction, sku.id, setPendingVideoAction]);

  useEffect(() => {
    const initial = sku.video_storyboard ?? null;
    setStoryboard(initial);
    setRippleResult(null);
    setExpandedShotIds({});
    setSyncedOpticsSummary(null);
    if (initial) {
      setPlatform(initial.platform || 'tiktok');
      setDurationSec(initial.duration_sec === 30 ? 30 : 15);
      setCameraPresetId(resolveCameraPresetId(initial));
      if (initial.breakdown?.source_ref) {
        setBreakdownSourceRef(initial.breakdown.source_ref);
      }
      if (initial.breakdown?.notes) {
        setBreakdownNotes(initial.breakdown.notes);
      }
    } else {
      setBreakdownSourceRef(
        sku.competitor_images?.[0] || `${sku.product_name} 15s 竞品参考`
      );
    }
    setReshootOpenId(null);

    const controller = new AbortController();
    setLoading(true);
    void fetchVideoStoryboard(sku.id, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.storyboard) {
          setStoryboard(res.storyboard);
          setPlatform(res.storyboard.platform || 'tiktok');
          setDurationSec(res.storyboard.duration_sec === 30 ? 30 : 15);
          setCameraPresetId(resolveCameraPresetId(res.storyboard));
          if (res.storyboard.breakdown?.source_ref) {
            setBreakdownSourceRef(res.storyboard.breakdown.source_ref);
          }
        }
      })
      .catch(() => {
        /* offline fallback */
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [sku.id]);

  const selectedCameraPreset = useMemo(
    () =>
      CAMERA_PRESETS.find((preset) => preset.id === cameraPresetId) ??
      CAMERA_PRESETS[0],
    [cameraPresetId]
  );

  const totalShotSeconds = useMemo(() => {
    if (!storyboard?.shots?.length) return 0;
    return storyboard.shots.reduce(
      (sum, shot) => sum + (Number(shot.duration_sec) || 0),
      0
    );
  }, [storyboard?.shots]);

  const activeHook = useMemo<VideoHookVariant | null>(() => {
    if (!storyboard?.hooks_ab?.length) return null;
    return (
      storyboard.hooks_ab.find((h) => h.id === storyboard.active_hook_id) ??
      storyboard.hooks_ab[0]
    );
  }, [storyboard]);

  const impactedShotIds = useMemo(() => {
    const set = new Set<string>();
    (rippleResult?.alerts || []).forEach((alert) => {
      (alert.impacted_shot_ids || []).forEach((id) => set.add(id));
    });
    return set;
  }, [rippleResult]);

  const skuVideoTasks = useMemo(
    () =>
      storeTasks
        .filter((t) => t.sku_id === sku.id && t.task_type === 'video' && Boolean(t.output_url))
        .sort((a, b) => a.slot_index - b.slot_index),
    [storeTasks, sku.id]
  );

  const primaryVideoArtifactUrl = skuVideoTasks[0]?.output_url ?? null;
  const hasPlayableVideo = isPlayableVideoUrl(primaryVideoArtifactUrl);
  const hasOfflineImageVideoPreview = Boolean(
    primaryVideoArtifactUrl && !hasPlayableVideo
  );

  const shotMediaPool = useMemo(() => {
    const taskOutputs = storeTasks
      .filter(
        (t) =>
          t.sku_id === sku.id &&
          Boolean(t.output_url) &&
          (t.task_type !== 'video' || !isPlayableVideoUrl(t.output_url))
      )
      .sort((a, b) => a.slot_index - b.slot_index)
      .map((t) => t.output_url as string);
    const ordered = [
      ...taskOutputs,
      ...(sku.source_images || []),
      ...(sku.cutout_image_url ? [sku.cutout_image_url] : []),
      ...(sku.competitor_images || []),
    ].filter(Boolean);
    return Array.from(new Set(ordered));
  }, [
    storeTasks,
    sku.id,
    sku.source_images,
    sku.cutout_image_url,
    sku.competitor_images,
  ]);

  const shotOffsets = useMemo(() => {
    const offsets: Array<{
      shot: VideoStoryboardShot;
      idx: number;
      start: number;
      end: number;
    }> = [];
    let cursor = 0;
    (storyboard?.shots || []).forEach((shot, idx) => {
      const dur = Math.max(1, Number(shot.duration_sec) || 3);
      offsets.push({ shot, idx, start: cursor, end: cursor + dur });
      cursor += dur;
    });
    return offsets;
  }, [storyboard?.shots]);

  const effectiveTotalSec = Math.max(totalShotSeconds || durationSec || 15, 3);

  useEffect(() => {
    if (!isPlaying || !storyboard?.shots?.length) return;
    const timer = window.setInterval(() => {
      setPlayheadSec((prev) => {
        const next = Number((prev + 0.25).toFixed(2));
        if (next >= effectiveTotalSec) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [isPlaying, storyboard?.shots?.length, effectiveTotalSec]);

  const activePlaybackSlot = useMemo(() => {
    if (!shotOffsets.length) return null;
    return (
      shotOffsets.find(
        (slot) => playheadSec >= slot.start && playheadSec < slot.end
      ) ??
      shotOffsets.find((slot) => slot.shot.id === selectedShotId) ??
      shotOffsets[0]
    );
  }, [shotOffsets, playheadSec, selectedShotId]);

  useEffect(() => {
    if (activePlaybackSlot && activePlaybackSlot.shot.id !== selectedShotId) {
      setSelectedShotId(activePlaybackSlot.shot.id);
    }
  }, [activePlaybackSlot?.shot.id]);

  const activeOpticsShot = useMemo<VideoStoryboardShot | null>(() => {
    if (!storyboard?.shots?.length) return null;
    return (
      storyboard.shots.find((s) => s.id === selectedShotId) ??
      storyboard.shots[0] ??
      null
    );
  }, [storyboard?.shots, selectedShotId]);

  const activeOpticsShotIndex = useMemo(() => {
    if (!storyboard?.shots?.length || !activeOpticsShot) return 0;
    const idx = storyboard.shots.findIndex((s) => s.id === activeOpticsShot.id);
    return idx >= 0 ? idx : 0;
  }, [storyboard?.shots, activeOpticsShot]);

  // Keep optics-reshoot form hydrated when switching active shot in dedicated optics-reshoot view
  useEffect(() => {
    if (directorSection !== 'optics-reshoot' || !activeOpticsShot) return;
    setReshootCameraBody(
      activeOpticsShot.camera_body || selectedCameraPreset.camera_body
    );
    setReshootLens(activeOpticsShot.lens || selectedCameraPreset.lens);
    setReshootKelvin(activeOpticsShot.lighting_kelvin || 5200);
    setReshootNote(
      activeOpticsShot.director_note || '强化主体轮廓光与微距质感'
    );
    setSyncedOpticsSummary(null);
  }, [directorSection, activeOpticsShot?.id]);

  const activeMonitorThumbUrl =
    (activePlaybackSlot
      ? shotMediaPool[activePlaybackSlot.idx % Math.max(1, shotMediaPool.length)]
      : shotMediaPool[0]) ||
    (!hasPlayableVideo ? primaryVideoArtifactUrl || '' : '');
  const activeMonitorCaption =
    activePlaybackSlot?.idx === 0 && activeHook?.on_screen_text
      ? activeHook.on_screen_text
      : activePlaybackSlot?.shot.voiceover || '';
  const activeAspect = platformToAspect(platform);
  const monitorAspectClass =
    activeAspect === '16:9'
      ? 'aspect-[16/9] max-w-[300px]'
      : activeAspect === '3:4'
      ? 'aspect-[3/4] max-w-[232px]'
      : 'aspect-[9/16] max-w-[218px]';
  const computeTierLabel =
    engineConfig.routing_policy === 'cloud_flagship'
      ? '云端旗舰'
      : engineConfig.routing_policy === 'hybrid_draft_local_final_cloud'
      ? '混合终渲'
      : '本地样片';

  const proposalUrl = useMemo(
    () => `${getProposalHtmlUrl(sku.id)}?v=${proposalFrameKey}`,
    [sku.id, proposalFrameKey]
  );

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const res = await saveOrGenerateVideoStoryboard(sku.id, {
        platform,
        duration_sec: durationSec,
        camera_body: selectedCameraPreset.camera_body,
        lens: selectedCameraPreset.lens,
        lighting_kelvin: selectedCameraPreset.lighting_kelvin,
      });
      setStoryboard(res.storyboard);
      setReshootOpenId(null);
      setActiveTab('script');
      setScriptSubTab('shots');
      setProposalFrameKey((v) => v + 1);
      onStoryboardChange?.(res.storyboard);
      onNotice?.({
        type: 'info',
        text: `已生成 ${res.storyboard.shots.length} 镜分镜与 ${res.storyboard.hooks_ab.length} 组钩子`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '生成分镜失败',
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleRunBreakdown = async () => {
    if (runningBreakdown) return;
    const trimmedRef = breakdownSourceRef.trim();
    const trimmedNotes = breakdownNotes.trim();
    if (!trimmedRef && !trimmedNotes) {
      onNotice?.({ type: 'error', text: '请填写竞品参考或拆解要点' });
      return;
    }
    setRunningBreakdown(true);
    try {
      const res = await breakdownVideoStoryboard(sku.id, {
        source_ref: trimmedRef || trimmedNotes,
        notes: trimmedNotes,
        duration_sec: durationSec,
        merge_into_storyboard: mergeBreakdown,
      });
      if (res.storyboard) {
        setStoryboard(res.storyboard);
        onStoryboardChange?.(res.storyboard);
      } else {
        setStoryboard((prev) =>
          prev ? { ...prev, breakdown: res.breakdown } : prev
        );
      }
      onNotice?.({
        type: 'info',
        text: `已拆解 ${res.breakdown.narrative_beats.length} 节 4 维拉片${
          res.merged ? '并同步分镜' : ''
        }`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '拉片拆解失败',
      });
    } finally {
      setRunningBreakdown(false);
    }
  };

  const handleRunRippleCheck = async (modifiedShotIds?: string[]) => {
    if (runningRipple) return;
    setRunningRipple(true);
    try {
      const res = await runRippleCheck(sku.id, {
        selling_points: sku.selling_points,
        modified_shot_ids: modifiedShotIds,
      });
      setRippleResult(res);
      onNotice?.({
        type: 'info',
        text:
          res.total_alerts > 0
            ? `检测到 ${res.total_alerts} 项跨镜 Ripple 告警`
            : '跨镜一致性校验通过',
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : 'Ripple 校验失败',
      });
    } finally {
      setRunningRipple(false);
    }
  };

  const handleApplyRippleFix = async (alert: RippleAlert) => {
    if (syncingAlertId) return;
    setSyncingAlertId(alert.id);
    try {
      const fix = alert.suggested_fix;
      const targetShotId =
        String(fix?.payload?.shot_id || '') ||
        alert.impacted_shot_ids?.[0] ||
        storyboard?.shots?.[0]?.id ||
        '';
      const directorNote =
        String(fix?.payload?.director_note || '') || alert.reason;

      if (fix?.action_kind === 'deduce_bridge' && targetShotId) {
        const res = await deduceVideoStoryboardShot(sku.id, {
          anchor_shot_id: targetShotId,
          direction: 'after',
          director_hint: directorNote,
        });
        setStoryboard(res.storyboard);
        onStoryboardChange?.(res.storyboard);
      } else if (targetShotId && storyboard) {
        const res = await reshootVideoStoryboardShot(sku.id, {
          shot_id: targetShotId,
          director_note: directorNote,
          lighting_kelvin:
            sku.continuity_ledger?.look_dev?.kelvin ||
            storyboard.lighting_kelvin ||
            5200,
        });
        setStoryboard(res.storyboard);
        onStoryboardChange?.(res.storyboard);
      }

      const refreshed = await runRippleCheck(sku.id, {
        selling_points: sku.selling_points,
      });
      setRippleResult(refreshed);
      onNotice?.({
        type: 'info',
        text: `已联动同步，剩余告警 ${refreshed.total_alerts} 项`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '联动同步失败',
      });
    } finally {
      setSyncingAlertId(null);
    }
  };

  const handleOpenProposalHtml = () => {
    if (typeof window === 'undefined') return;
    window.open(getProposalHtmlUrl(sku.id), '_blank', 'noopener,noreferrer');
    onNotice?.({ type: 'info', text: '已打开 16:9 导演提案 HTML' });
  };

  const handleDownloadProposalHtml = async () => {
    if (typeof window === 'undefined' || downloadingProposal) return;
    setDownloadingProposal(true);
    try {
      const res = await fetch(getProposalHtmlUrl(sku.id), {
        credentials: 'include',
      });
      if (!res.ok) throw new Error('下载提案 HTML 失败');
      const html = await res.text();
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const safeCode = sku.sku_code.replace(/[^a-zA-Z0-9_-]/g, '_');
      anchor.href = url;
      anchor.download = `${safeCode}_director_treatment.html`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotice?.({ type: 'info', text: `已导出 ${safeCode}_director_treatment.html` });
    } catch {
      handleOpenProposalHtml();
    } finally {
      setDownloadingProposal(false);
    }
  };

  const handleSelectHook = async (hook: VideoHookVariant) => {
    if (!storyboard || switchingHookId) return;
    if (storyboard.active_hook_id === hook.id) return;

    const hasHookPhase = storyboard.shots.some((s) => s.phase === 'hook');
    const updatedShots = storyboard.shots.map((shot, idx) =>
      (hasHookPhase ? shot.phase === 'hook' : idx === 0)
        ? {
            ...shot,
            visual_prompt: hook.opening_visual || shot.visual_prompt,
            voiceover: hook.voiceover || shot.voiceover,
          }
        : shot
    );
    const nextPayload: VideoStoryboard = {
      ...storyboard,
      active_hook_id: hook.id,
      shots: updatedShots,
    };

    setSwitchingHookId(hook.id);
    try {
      const res = await saveOrGenerateVideoStoryboard(sku.id, {
        storyboard: nextPayload,
      });
      setStoryboard(res.storyboard);
      setProposalFrameKey((v) => v + 1);
      onStoryboardChange?.(res.storyboard);
      onNotice?.({ type: 'info', text: `已切换至 ${hook.label}` });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '切换钩子失败',
      });
    } finally {
      setSwitchingHookId(null);
    }
  };

  const handleDeduce = async (
    shot: VideoStoryboardShot,
    direction: 'before' | 'after'
  ) => {
    if (!storyboard || deducingKey) return;
    const key = `${shot.id}:${direction}`;
    setDeducingKey(key);
    try {
      const res = await deduceVideoStoryboardShot(sku.id, {
        anchor_shot_id: shot.id,
        direction,
        director_hint:
          direction === 'before'
            ? `镜 #${shot.shot_no} 前置过渡`
            : `镜 #${shot.shot_no} 后置承接`,
      });
      setStoryboard(res.storyboard);
      setProposalFrameKey((v) => v + 1);
      onStoryboardChange?.(res.storyboard);
      onNotice?.({
        type: 'info',
        text: `已插入过渡镜 #${res.deduced_shot.shot_no}`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '剧情推演失败',
      });
    } finally {
      setDeducingKey(null);
    }
  };

  const openReshootEditor = (shot: VideoStoryboardShot) => {
    if (reshootOpenId === shot.id) {
      setReshootOpenId(null);
      return;
    }
    setReshootOpenId(shot.id);
    setReshootNote(shot.director_note || '强化主体轮廓光与微距质感');
    setReshootCameraBody(shot.camera_body || selectedCameraPreset.camera_body);
    setReshootLens(shot.lens || selectedCameraPreset.lens);
    setReshootKelvin(shot.lighting_kelvin || 5200);
  };

  const handleConfirmReshoot = async (shot: VideoStoryboardShot) => {
    const trimmedNote = reshootNote.trim();
    if (!trimmedNote) {
      onNotice?.({ type: 'error', text: '请输入重拍指令' });
      return;
    }
    setReshootingId(shot.id);
    try {
      const res = await reshootVideoStoryboardShot(sku.id, {
        shot_id: shot.id,
        director_note: trimmedNote,
        camera_body: reshootCameraBody.trim() || shot.camera_body,
        lens: reshootLens.trim() || shot.lens,
        lighting_kelvin: Number(reshootKelvin) || shot.lighting_kelvin || 5200,
      });
      setStoryboard(res.storyboard);
      setReshootOpenId(null);
      setProposalFrameKey((v) => v + 1);
      onStoryboardChange?.(res.storyboard);
      onNotice?.({
        type: 'info',
        text: `已更新镜 #${res.updated_shot.shot_no}（×${res.updated_shot.reshoot_count}）`,
      });
      void runRippleCheck(sku.id, {
        selling_points: sku.selling_points,
        modified_shot_ids: [shot.id],
      })
        .then((ripple) => setRippleResult(ripple))
        .catch(() => {
          /* silent check */
        });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '单镜重拍失败',
      });
    } finally {
      setReshootingId(null);
    }
  };

  const handleInjectOpticsToActiveShot = (
    compiledPrompt: string,
    opticsSummary: string
  ) => {
    const parts = opticsSummary.split(' · ').map((part) => part.trim());
    const parsedCamera = parts[0] || '';
    const parsedLens = parts[1] || '';
    const parsedKelvinMatch = opticsSummary.match(/(\d{4})K/i);
    const parsedKelvin = parsedKelvinMatch ? Number(parsedKelvinMatch[1]) : 5200;

    if (parsedCamera) setReshootCameraBody(parsedCamera);
    if (parsedLens) setReshootLens(parsedLens);
    if (Number.isFinite(parsedKelvin)) setReshootKelvin(parsedKelvin);
    setReshootNote((prev) => mergeOpticsDirective(prev, compiledPrompt));
    setSyncedOpticsSummary(opticsSummary);

    onNotice?.({
      type: 'info',
      text: activeOpticsShot
        ? `已同步光学参数至镜 #${String(activeOpticsShot.shot_no).padStart(
            2,
            '0'
          )}`
        : `已同步光学参数（${opticsSummary}）`,
    });
  };

  const handleAddAssetLockSlot = async () => {
    if (!storyboard) return;
    const label = newAssetLabel.trim();
    const rule = newAssetRule.trim();
    if (!label || !rule) {
      onNotice?.({ type: 'error', text: '请填写资产槽位名称与约束规则' });
      return;
    }
    const nextLocks = [
      ...(storyboard.asset_locks || []),
      {
        role: newAssetRole,
        label,
        rule,
        never_use_for: '严禁改变主体几何结构与材质比例',
      },
    ];
    try {
      const res = await saveOrGenerateVideoStoryboard(sku.id, {
        storyboard: { ...storyboard, asset_locks: nextLocks },
      });
      setStoryboard(res.storyboard);
      setNewAssetLabel('');
      setNewAssetRule('');
      onStoryboardChange?.(res.storyboard);
      onNotice?.({ type: 'info', text: `已新增资产槽位「${label}」` });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '新增资产槽位失败',
      });
    }
  };

  const handleCompileAllPrompts = async () => {
    if (!storyboard || compilingAllPrompts) return;
    setCompilingAllPrompts(true);
    try {
      const lockClause =
        storyboard.asset_locks?.[0]?.rule ||
        `@Image1 strict geometry lock for ${sku.product_name}`;
      const compiledShots = storyboard.shots.map((shot, idx) => {
        const bridgeClause =
          tailHeadLinked && idx > 0
            ? `Continuous match-cut from Shot #${storyboard.shots[idx - 1].shot_no} tail frame.`
            : '';
        const base = (shot.visual_prompt || '').replace(
          /\s*\[ScriptV2 Compiled:[\s\S]*?\]$/,
          ''
        );
        const compiled = `${base} [ScriptV2 Compiled: ${shot.camera_body} ${shot.lens} ${shot.lighting_kelvin}K; ${lockClause.slice(0, 80)}; ${bridgeClause}]`.trim();
        return {
          ...shot,
          visual_prompt: compiled.slice(0, 1180),
        };
      });
      const res = await saveOrGenerateVideoStoryboard(sku.id, {
        storyboard: { ...storyboard, shots: compiledShots },
      });
      setStoryboard(res.storyboard);
      onStoryboardChange?.(res.storyboard);
      onNotice?.({
        type: 'info',
        text: `已一键合成全部 ${res.storyboard.shots.length} 镜最终提示词`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '合成提示词失败',
      });
    } finally {
      setCompilingAllPrompts(false);
    }
  };

  const breakdown = storyboard?.breakdown ?? null;
  const highRippleAlert =
    rippleResult?.alerts.find((a) => a.severity === 'high') ??
    rippleResult?.alerts[0] ??
    null;

  // Render reusable Video Monitor (gracefully renders preview PNG when offline video artifact is .png)
  const renderMonitorStage = (size: 'default' | 'compact' = 'default') => {
    const showVideoPlayer =
      hasPlayableVideo && monitorSourceMode === 'video' && primaryVideoArtifactUrl;
    const containerSizeClass =
      size === 'compact'
        ? activeAspect === '16:9'
          ? 'aspect-[16/9] w-[200px] max-w-[200px]'
          : activeAspect === '3:4'
          ? 'aspect-[3/4] w-[124px] max-w-[124px]'
          : 'aspect-[9/16] w-[108px] max-w-[108px]'
        : `w-full ${monitorAspectClass}`;

    return (
      <div
        data-testid="video-preview-monitor"
        className={`ef-checkerboard relative shrink-0 self-start overflow-hidden rounded-2xl border border-[var(--ef-border)] shadow-[var(--ef-shadow-card)] ${containerSizeClass}`}
      >
        {showVideoPlayer ? (
          <video
            src={primaryVideoArtifactUrl}
            poster={activeMonitorThumbUrl || undefined}
            controls
            playsInline
            muted
            loop
            className="h-full w-full object-cover"
          />
        ) : activeMonitorThumbUrl ? (
          <SafeImage
            src={activeMonitorThumbUrl}
            alt={sku.product_name}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-xs text-[var(--ef-ink-muted)]">
            <Video className="h-5 w-5" />
            <span className="text-[10px]">待渲染预览</span>
          </div>
        )}

        {!showVideoPlayer && activePlaybackSlot && (
          <span
            data-photo-scrim="true"
            className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/65 px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-white backdrop-blur-sm"
          >
            {String(activePlaybackSlot.shot.shot_no).padStart(2, '0')} ·{' '}
            {activePlaybackSlot.shot.shot_size}
          </span>
        )}

        {hasOfflineImageVideoPreview && !showVideoPlayer && (
          <span
            data-testid="video-monitor-offline-png-badge"
            data-photo-scrim="true"
            className="pointer-events-none absolute right-2 top-2 rounded-md bg-black/65 px-1.5 py-0.5 font-mono-tabular text-[9px] font-medium text-white backdrop-blur-sm"
          >
            预览帧 PNG
          </span>
        )}

        {hasPlayableVideo && size === 'default' && (
          <button
            type="button"
            data-photo-scrim="true"
            onClick={() =>
              setMonitorSourceMode((prev) =>
                prev === 'video' ? 'storyboard' : 'video'
              )
            }
            className="absolute right-2 top-2 rounded-md bg-black/75 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-black/90"
          >
            {monitorSourceMode === 'video' ? '切回分镜' : '播放成片'}
          </button>
        )}

        {!showVideoPlayer && size === 'default' && activeMonitorCaption && (
          <div
            data-photo-scrim="true"
            className="pointer-events-none absolute inset-x-3 bottom-12 rounded-lg bg-black/65 px-2.5 py-1.5 text-center text-[11px] font-medium leading-snug text-white backdrop-blur-sm"
          >
            <span className="line-clamp-2">{activeMonitorCaption}</span>
          </div>
        )}

        {!showVideoPlayer && (
          <div
            data-photo-scrim="true"
            className="absolute inset-x-2 bottom-2 flex items-center justify-between rounded-xl bg-black/80 px-2 py-1 font-mono-tabular text-[10px] text-white backdrop-blur-sm"
          >
            <button
              type="button"
              aria-label={isPlaying ? '暂停预览' : '播放分镜预览'}
              onClick={() => setIsPlaying((v) => !v)}
              className="inline-flex h-5 w-5 items-center justify-center rounded-md hover:bg-white/15"
            >
              {isPlaying ? (
                <Pause className="h-3 w-3 fill-current" />
              ) : (
                <Play className="h-3 w-3 fill-current" />
              )}
            </button>
            <span>
              00:{String(Math.floor(playheadSec)).padStart(2, '0')} / 00:
              {String(Math.round(effectiveTotalSec)).padStart(2, '0')}
            </span>
          </div>
        )}
      </div>
    );
  };

  // Render reusable Shot Cards Grid
  const renderShotCardsGrid = () => {
    if (!storyboard) {
      return (
        <EmptyState
          icon={Video}
          title="暂无分镜"
          actions={
            <Button
              variant="primary"
              size="sm"
              loading={generating}
              leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void handleGenerate()}
            >
              生成分镜
            </Button>
          }
        />
      );
    }

    return (
      <div
        data-testid="storyboard-shots-list"
        className={`grid grid-cols-1 gap-3 ${
          compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-4'
        }`}
      >
        {storyboard.shots.map((shot, idx) => {
          const isBeforeLoading = deducingKey === `${shot.id}:before`;
          const isAfterLoading = deducingKey === `${shot.id}:after`;
          const isReshootOpen = reshootOpenId === shot.id;
          const isReshooting = reshootingId === shot.id;
          const isImpacted = impactedShotIds.has(shot.id);
          const isExpanded = Boolean(expandedShotIds[shot.id]);
          const thumbUrl =
            shotMediaPool[idx % Math.max(1, shotMediaPool.length)] || '';

          return (
            <article
              key={shot.id}
              data-testid={`storyboard-shot-${shot.id}`}
              onClick={() => {
                setSelectedShotId(shot.id);
                const slot = shotOffsets.find((s) => s.shot.id === shot.id);
                if (slot) setPlayheadSec(slot.start);
              }}
              className={`flex cursor-pointer flex-col overflow-hidden rounded-2xl border bg-[var(--ef-surface)] transition-colors ${
                isReshootOpen || isExpanded
                  ? 'border-[var(--ef-ink)] sm:col-span-2'
                  : selectedShotId === shot.id
                  ? 'border-[var(--ef-accent)] ring-1 ring-[var(--ef-accent-border)]'
                  : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
              }`}
            >
              {/* Crisp Image-First Header */}
              <div className="ef-checkerboard relative aspect-[4/3] w-full overflow-hidden">
                {thumbUrl ? (
                  <SafeImage
                    src={thumbUrl}
                    alt={`Shot ${shot.shot_no}`}
                    className="ef-media-zoom h-full w-full object-contain"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center font-mono-tabular text-xs text-[var(--ef-ink-muted)]">
                    #{String(shot.shot_no).padStart(2, '0')}
                  </div>
                )}
                {(shot.reshoot_count > 0 ||
                  shot.status === 'deduced' ||
                  isImpacted) && (
                  <div
                    data-photo-scrim="true"
                    className="absolute right-2 top-2 flex items-center gap-1"
                  >
                    {isImpacted && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: '#DC2626' }}
                        />
                        待同步
                      </span>
                    )}
                    {shot.status === 'deduced' && (
                      <span className="rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        推演
                      </span>
                    )}
                    {shot.reshoot_count > 0 && (
                      <span
                        data-testid={`shot-reshoot-badge-${shot.id}`}
                        className="rounded-md bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-white"
                      >
                        ×{shot.reshoot_count}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Concise Body */}
              <div className="flex flex-1 flex-col p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-mono-tabular text-[11px] font-semibold text-[var(--ef-ink)]">
                    {String(shot.shot_no).padStart(2, '0')} · {shot.duration_sec}s
                    · {shot.shot_size}
                  </span>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedShotIds((prev) => ({
                        ...prev,
                        [shot.id]: !prev[shot.id],
                      }));
                    }}
                    className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10px] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                  >
                    详情
                    {isExpanded ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                </div>

                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                  {shot.voiceover || shot.visual_prompt}
                </p>

                {/* Click-to-Expand Technical Prompt & Optics */}
                {isExpanded && (
                  <div className="mt-2.5 space-y-2 border-t border-[var(--ef-border)] pt-2.5 text-[11px]">
                    <div className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {shot.camera_body} · {shot.lens} · {shot.lighting_kelvin}K ·{' '}
                      {shot.camera_movement}
                    </div>
                    <div className="rounded-lg bg-[var(--ef-surface-subtle)] p-2 text-[var(--ef-ink-secondary)]">
                      {shot.visual_prompt}
                    </div>
                    {shot.director_note && (
                      <div className="text-[10px] text-[var(--ef-ink-muted)]">
                        备注：{shot.director_note}
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Single-Shot Reshoot Editor */}
                {isReshootOpen && (
                  <div
                    data-testid={`reshoot-editor-${shot.id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="mt-2.5 space-y-2 border-t border-[var(--ef-border)] pt-2.5"
                  >
                    <div className="grid grid-cols-3 gap-1.5">
                      <input
                        type="text"
                        aria-label="机身"
                        value={reshootCameraBody}
                        onChange={(e) => setReshootCameraBody(e.target.value)}
                        className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                      />
                      <input
                        type="text"
                        aria-label="镜头"
                        value={reshootLens}
                        onChange={(e) => setReshootLens(e.target.value)}
                        className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                      />
                      <input
                        type="number"
                        aria-label="色温"
                        min={2400}
                        max={9000}
                        step={200}
                        value={reshootKelvin}
                        onChange={(e) =>
                          setReshootKelvin(Number(e.target.value) || 5200)
                        }
                        className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 font-mono-tabular text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                      />
                    </div>
                    <textarea
                      id={`reshoot-note-${shot.id}`}
                      rows={2}
                      value={reshootNote}
                      onChange={(e) => setReshootNote(e.target.value)}
                      placeholder="重拍指令..."
                      className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setReshootOpenId(null)}
                        className="rounded-lg border border-[var(--ef-border)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-secondary)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={isReshooting}
                        onClick={() => void handleConfirmReshoot(shot)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                      >
                        {isReshooting && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        确认重拍
                      </button>
                    </div>
                  </div>
                )}

                {/* Compact Monochrome Footer Actions: Deduce Before / After + Reshoot / Optics */}
                {tailHeadLinked && idx < storyboard.shots.length - 1 && (
                  <div
                    data-testid={`one-take-bridge-${shot.id}`}
                    className="mt-2 flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]"
                  >
                    <Link2 className="h-3 w-3 shrink-0 text-[var(--ef-accent)]" />
                    <span className="truncate">
                      一镜到底：镜 {shot.shot_no} 尾帧 → 镜{' '}
                      {storyboard.shots[idx + 1].shot_no} 首帧
                    </span>
                  </div>
                )}

                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mt-auto flex flex-wrap items-center justify-end gap-1 pt-2.5"
                >
                  <button
                    type="button"
                    title="前推过渡镜"
                    disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                    onClick={() => void handleDeduce(shot, 'before')}
                    className="inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                  >
                    {isBeforeLoading && (
                      <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                    )}
                    前推
                  </button>
                  <button
                    type="button"
                    title="后推承接镜"
                    disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                    onClick={() => void handleDeduce(shot, 'after')}
                    className="inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                  >
                    {isAfterLoading ? (
                      <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                    ) : (
                      <Sparkles className="h-2.5 w-2.5 shrink-0" />
                    )}
                    后推
                  </button>
                  {onDirectorSectionChange ? (
                    <button
                      type="button"
                      title="光学重拍"
                      disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                      onClick={() => {
                        setSelectedShotId(shot.id);
                        onDirectorSectionChange('optics-reshoot');
                      }}
                      className="inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                    >
                      <Camera className="h-2.5 w-2.5 shrink-0" />
                      重拍
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                      onClick={() => openReshootEditor(shot)}
                      className={`inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-50 ${
                        isReshootOpen
                          ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                      }`}
                    >
                      <RefreshCw className="h-2.5 w-2.5 shrink-0" />
                      重拍
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    );
  };

  // Render LibTV 10-Column Script Table + Script V2 3-Step Stepper
  const renderScript10ColTable = () => {
    if (!storyboard) return renderShotCardsGrid();
    return (
      <div
        data-testid="script-v2-10col-table"
        className="overflow-x-auto rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)]"
      >
        <table className="min-w-[980px] w-full border-collapse text-left text-[11px]">
          <thead className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[10px] font-semibold text-[var(--ef-ink-muted)]">
            <tr>
              <th className="px-2.5 py-2">镜号</th>
              <th className="px-2.5 py-2">时长</th>
              <th className="px-2.5 py-2">画面描述</th>
              <th className="px-2.5 py-2">景别</th>
              <th className="px-2.5 py-2">光影氛围</th>
              <th className="px-2.5 py-2">对白·旁白</th>
              <th className="px-2.5 py-2">音效</th>
              <th className="px-2.5 py-2">运镜</th>
              <th className="px-2.5 py-2">最终提示词</th>
              <th className="px-2.5 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--ef-border)]">
            {storyboard.shots.map((shot, idx) => (
              <tr
                key={shot.id}
                onClick={() => setSelectedShotId(shot.id)}
                className={
                  selectedShotId === shot.id
                    ? 'bg-[var(--ef-accent-tint)]/30'
                    : 'hover:bg-[var(--ef-surface-subtle)]'
                }
              >
                <td className="px-2.5 py-2 font-mono-tabular font-semibold">
                  #{String(shot.shot_no).padStart(2, '0')}
                  {tailHeadLinked && idx < storyboard.shots.length - 1 && (
                    <div className="mt-0.5 text-[9px] text-[var(--ef-accent)]">
                      → #{shot.shot_no + 1}
                    </div>
                  )}
                </td>
                <td className="px-2.5 py-2 font-mono-tabular">{shot.duration_sec}s</td>
                <td className="max-w-[160px] truncate px-2.5 py-2 text-[var(--ef-ink-secondary)]">
                  {shot.director_note || shot.phase}
                </td>
                <td className="px-2.5 py-2">{shot.shot_size}</td>
                <td className="px-2.5 py-2 font-mono-tabular">
                  {shot.lighting_kelvin}K
                </td>
                <td className="max-w-[160px] truncate px-2.5 py-2">
                  {shot.voiceover || '—'}
                </td>
                <td className="px-2.5 py-2 text-[var(--ef-ink-muted)]">
                  {shot.phase === 'hook' ? 'Rising Whoosh' : 'Studio Ambience'}
                </td>
                <td className="px-2.5 py-2">{shot.camera_movement}</td>
                <td className="max-w-[200px] truncate px-2.5 py-2 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  {shot.visual_prompt}
                </td>
                <td
                  onClick={(e) => e.stopPropagation()}
                  className="px-2.5 py-2 text-right"
                >
                  <div className="inline-flex gap-1">
                    <button
                      type="button"
                      onClick={() => void handleDeduce(shot, 'after')}
                      className="rounded border border-[var(--ef-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--ef-surface-subtle)]"
                    >
                      +桥接
                    </button>
                    <button
                      type="button"
                      onClick={() => openReshootEditor(shot)}
                      className="rounded border border-[var(--ef-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--ef-surface-subtle)]"
                    >
                      重拍
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const renderScriptV2WorkspaceBody = () => {
    if (!storyboard) return renderShotCardsGrid();
    return (
      <div className="space-y-3">
        {/* LibTV Script V2 3-Step Stepper + 一镜到底 & 5×5 Slice Controls */}
        <div
          data-testid="script-v2-stepper"
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { step: 1 as const, label: '1 确认镜头' },
                { step: 2 as const, label: '2 准备资产' },
                { step: 3 as const, label: '3 合成提示词' },
              ] as const
            ).map((item) => {
              const active = scriptV2Step === item.step;
              return (
                <button
                  key={item.step}
                  type="button"
                  data-testid={`script-v2-step-${item.step}`}
                  aria-pressed={active}
                  onClick={() => setScriptV2Step(item.step)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="toggle-one-take-bridge-btn"
              aria-pressed={tailHeadLinked}
              onClick={() => setTailHeadLinked((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[10px] font-medium transition-colors ${
                tailHeadLinked
                  ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                  : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]'
              }`}
            >
              <Link2 className="h-3 w-3" />
              一镜到底首尾帧
            </button>

            {scriptV2Step === 1 && (
              <div className="inline-flex rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5">
                <button
                  type="button"
                  data-testid="script-view-cards-btn"
                  onClick={() => setShotViewMode('cards')}
                  className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                    shotViewMode === 'cards'
                      ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'text-[var(--ef-ink-secondary)]'
                  }`}
                >
                  卡片
                </button>
                <button
                  type="button"
                  data-testid="script-view-table-btn"
                  onClick={() => setShotViewMode('table')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium ${
                    shotViewMode === 'table'
                      ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'text-[var(--ef-ink-secondary)]'
                  }`}
                >
                  <Table2 className="h-3 w-3" />
                  10列表
                </button>
              </div>
            )}

            {shotMediaPool.length > 0 && (
              <button
                type="button"
                data-testid="storyboard-open-grid-slice-btn"
                onClick={() => setGridSliceOpen(true)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 text-[10px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              >
                <Grid3X3 className="h-3 w-3" />
                2×2~5×5 切分
              </button>
            )}
          </div>
        </div>

        {scriptV2Step === 1 &&
          (shotViewMode === 'table'
            ? renderScript10ColTable()
            : renderShotCardsGrid())}

        {scriptV2Step === 2 && (
          <SurfaceCard
            data-testid="script-v2-step2-assets"
            padding="md"
            className="space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--ef-ink)]">
                步骤 2 · 准备分镜资产槽位（角色 / 场景 / 道具）
              </span>
              <Badge mono variant="neutral">
                {storyboard.asset_locks?.length || 0} 项
              </Badge>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(storyboard.asset_locks || []).map((lock, i) => (
                <div
                  key={`${lock.role}_${i}`}
                  className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-[var(--ef-ink)]">
                      {lock.label}
                    </span>
                    <Badge mono variant="outline">
                      {lock.role}
                    </Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--ef-ink-secondary)]">
                    {lock.rule}
                  </p>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2 border-t border-[var(--ef-border)] pt-3 sm:grid-cols-12">
              <div className="sm:col-span-2">
                <select
                  aria-label="资产类别"
                  value={newAssetRole}
                  onChange={(e) =>
                    setNewAssetRole(
                      e.target.value as 'character' | 'scene' | 'prop'
                    )
                  }
                  className="h-8 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 text-xs"
                >
                  <option value="character">角色</option>
                  <option value="scene">场景</option>
                  <option value="prop">道具</option>
                </select>
              </div>
              <div className="sm:col-span-3">
                <Input
                  inputSize="sm"
                  value={newAssetLabel}
                  onChange={(e) => setNewAssetLabel(e.target.value)}
                  placeholder="资产名称（如：手模 / 吧台）"
                />
              </div>
              <div className="sm:col-span-5">
                <Input
                  inputSize="sm"
                  value={newAssetRule}
                  onChange={(e) => setNewAssetRule(e.target.value)}
                  placeholder="一致性约束（如：锁定袖口与 5200K 光位）"
                />
              </div>
              <div className="sm:col-span-2">
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => void handleAddAssetLockSlot()}
                  className="w-full"
                >
                  新增
                </Button>
              </div>
            </div>
          </SurfaceCard>
        )}

        {scriptV2Step === 3 && (
          <SurfaceCard
            data-testid="script-v2-step3-compile"
            padding="md"
            className="space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[var(--ef-ink)]">
                  步骤 3 · 一键合成全部提示词
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--ef-ink-muted)]">
                  融合 {storyboard.shots.length} 镜光学参数 +{' '}
                  {storyboard.asset_locks?.length || 0} 项资产锁
                  {tailHeadLinked ? ' + 一镜到底尾帧→首帧桥接' : ''}
                </p>
              </div>
              <Button
                variant="primary"
                size="sm"
                data-testid="compile-all-prompts-btn"
                loading={compilingAllPrompts}
                leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void handleCompileAllPrompts()}
              >
                一键合成全部提示词
              </Button>
            </div>
            <div className="space-y-1.5">
              {storyboard.shots.map((shot) => (
                <div
                  key={shot.id}
                  className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]"
                >
                  <span className="font-semibold text-[var(--ef-ink)]">
                    #{String(shot.shot_no).padStart(2, '0')} ·{' '}
                  </span>
                  {shot.visual_prompt}
                </div>
              ))}
            </div>
          </SurfaceCard>
        )}
      </div>
    );
  };

  // Render reusable 4-Axis Breakdown panel + real ffmpeg Frame Deconstruct
  const renderBreakdownPanel = () => (
    <div className="space-y-4">
      <SurfaceCard
        data-testid="video-breakdown-panel"
        padding="md"
        className="space-y-3"
      >
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
        <div className="md:col-span-5">
          <Input
            id={`bd-ref-${sku.id}`}
            aria-label="竞品视频参考"
            inputSize="sm"
            value={breakdownSourceRef}
            onChange={(e) => setBreakdownSourceRef(e.target.value)}
            placeholder="参考链接或路径..."
          />
        </div>
        <div className="md:col-span-5">
          <Input
            id={`bd-notes-${sku.id}`}
            aria-label="拆解要点"
            inputSize="sm"
            value={breakdownNotes}
            onChange={(e) => setBreakdownNotes(e.target.value)}
            placeholder="拆解要点..."
          />
        </div>
        <div className="flex items-center gap-2 md:col-span-2">
          <Button
            variant="primary"
            size="sm"
            data-testid="run-breakdown-btn"
            loading={runningBreakdown}
            leftIcon={<Wand2 className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void handleRunBreakdown()}
            className="w-full"
          >
            拉片
          </Button>
        </div>
      </div>

      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
        <input
          type="checkbox"
          checked={mergeBreakdown}
          onChange={(e) => setMergeBreakdown(e.target.checked)}
          className="h-3.5 w-3.5 accent-[var(--ef-ink)]"
        />
        同步写入分镜表
      </label>

      {breakdown && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
            <div className="mb-2 font-mono-tabular text-[11px] font-semibold text-[var(--ef-ink)]">
              Narrative Beats ({breakdown.narrative_beats.length})
            </div>
            <div className="space-y-1.5">
              {breakdown.narrative_beats.map((b) => (
                <div
                  key={b.index}
                  className="flex items-baseline justify-between gap-2 rounded-lg bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px]"
                >
                  <span className="truncate text-[var(--ef-ink)]">
                    {b.index}. {b.beat_title}
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {b.start_sec}–{b.end_sec}s
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
            <div className="mb-2 font-mono-tabular text-[11px] font-semibold text-[var(--ef-ink)]">
              Camera Choreography ({breakdown.camera_choreography.length})
            </div>
            <div className="space-y-1.5">
              {breakdown.camera_choreography.map((c) => (
                <div
                  key={c.beat_index}
                  className="flex items-baseline justify-between gap-2 rounded-lg bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px]"
                >
                  <span className="truncate text-[var(--ef-ink)]">
                    #{c.beat_index} {c.shot_size} · {c.movement}
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {c.lens_hint}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
            <div className="mb-2 font-mono-tabular text-[11px] font-semibold text-[var(--ef-ink)]">
              Action Segments ({breakdown.action_segments.length})
            </div>
            <div className="space-y-1.5">
              {breakdown.action_segments.map((a) => (
                <div
                  key={a.beat_index}
                  className="flex items-baseline justify-between gap-2 rounded-lg bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px]"
                >
                  <span className="truncate text-[var(--ef-ink)]">
                    #{a.beat_index} {a.subject_action}
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {a.pacing_bpm} BPM
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
            <div className="mb-2 font-mono-tabular text-[11px] font-semibold text-[var(--ef-ink)]">
              Audio Cues ({breakdown.audio_cues.length})
            </div>
            <div className="space-y-1.5">
              {breakdown.audio_cues.map((au) => (
                <div
                  key={au.beat_index}
                  className="flex items-baseline justify-between gap-2 rounded-lg bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px]"
                >
                  <span className="truncate text-[var(--ef-ink)]">
                    #{au.beat_index} {au.voiceover_cue}
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {au.original_audio_decibel}dB
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </SurfaceCard>

      <FrameDeconstructPanel
        sku={sku}
        initialSourceRef={skuVideoTasks[0]?.output_url || ''}
        initialResult={deconstructSeedResult}
        existingBreakdown={breakdown}
        candidateVideoUrls={skuVideoTasks
          .map((t) => t.output_url || '')
          .filter(Boolean)}
        onExtracted={(res) => {
          setDeconstructSeedResult(res);
          if (res.breakdown && storyboard) {
            const nextSb = { ...storyboard, breakdown: res.breakdown };
            setStoryboard(nextSb);
            onStoryboardChange?.(nextSb);
          }
        }}
        onNotice={onNotice}
      />
    </div>
  );

  // Render reusable Ripple Consistency Auditor Card
  const renderRippleAuditorCard = () => (
    <SurfaceCard
      data-testid="video-ripple-panel"
      padding="md"
      className="space-y-3"
    >
      <SectionHeader
        icon={Radar}
        title="跨镜校验"
        meta={storyboard ? `${storyboard.shots.length} 镜` : undefined}
        actions={
          <Button
            variant="primary"
            size="xs"
            loading={runningRipple}
            leftIcon={<Radar className="h-3 w-3" aria-hidden="true" />}
            onClick={() => void handleRunRippleCheck()}
          >
            扫描
          </Button>
        }
      />

      {!rippleResult ? (
        <div className="rounded-xl border border-dashed border-[var(--ef-border)] py-5 text-center text-xs text-[var(--ef-ink-muted)]">
          尚未扫描
        </div>
      ) : rippleResult.alerts.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5 text-xs text-[var(--ef-ink)]">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: '#16A34A' }}
          />
          全部镜位一致 · 零告警
        </div>
      ) : (
        <div className="space-y-2">
          {rippleResult.alerts.map((alert) => {
            const isHigh = alert.severity === 'high';
            return (
              <div
                key={alert.id}
                data-testid={`ripple-alert-${alert.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5 text-xs"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: isHigh ? '#DC2626' : 'var(--ef-accent)',
                    }}
                  />
                  <span className="min-w-0 text-[var(--ef-ink)]">
                    {alert.reason}
                  </span>
                </div>
                {alert.suggested_fix && (
                  <Button
                    variant="primary"
                    size="xs"
                    loading={syncingAlertId === alert.id}
                    disabled={Boolean(syncingAlertId)}
                    leftIcon={
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    }
                    onClick={() => void handleApplyRippleFix(alert)}
                  >
                    同步
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </SurfaceCard>
  );

  // Render Dedicated Workspace 2: Continuity & Characters
  const renderContinuityWorkspace = () => (
    <div
      data-testid="director-section-continuity"
      className="mx-auto max-w-[1440px] space-y-5"
    >
      <ContinuityLedgerPanel
        sku={sku}
        brand={brand}
        onNotice={onNotice}
        onLedgerChange={() => {
          if (storyboard) onStoryboardChange?.(storyboard);
        }}
      />

      {storyboard && storyboard.asset_locks && storyboard.asset_locks.length > 0 && (
        <SurfaceCard padding="md" className="space-y-3">
          <SectionHeader
            icon={Lock}
            title="资产锁契约"
            actions={
              <Badge mono variant="neutral">
                {storyboard.asset_locks.length} 项
              </Badge>
            }
          />
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {storyboard.asset_locks.map((lockItem, idx) => (
              <div
                key={`${lockItem.role}_${idx}`}
                className="space-y-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ef-ink)]">
                    {(lockItem.label || '').replace(/品牌基因库?/g, '品牌套件')}
                  </span>
                  <Badge mono variant="outline">
                    {lockItem.role}
                  </Badge>
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                  {(lockItem.rule || '').replace(/品牌基因库?/g, '品牌套件')}
                </p>
                {lockItem.never_use_for && (
                  <p className="text-[10px] text-[var(--ef-ink-muted)]">
                    禁止：{lockItem.never_use_for.replace(/品牌基因库?/g, '品牌套件')}
                  </p>
                )}
              </div>
            ))}
          </div>
        </SurfaceCard>
      )}

      {renderRippleAuditorCard()}
    </div>
  );

  // Render Dedicated Workspace 3: TapNow 4-Wheel Cinema Optics + Single-Shot Non-Destructive Reshoot
  const renderOpticsReshootWorkspace = () => (
    <div
      data-testid="director-section-optics-reshoot"
      className="mx-auto grid max-w-[1440px] grid-cols-1 gap-5 xl:grid-cols-12"
    >
      {/* Left: Dedicated TapNow 4-Wheel Cinema Optics & 3D Lighting Panel */}
      <div className="xl:col-span-5">
        <CinemaOpticsPanel
          targetNodeLabel={
            activeOpticsShot
              ? `镜 #${String(activeOpticsShot.shot_no).padStart(2, '0')} · ${
                  activeOpticsShot.shot_size
                }`
              : sku.product_name
          }
          onInjectPrompt={handleInjectOpticsToActiveShot}
          className="h-full w-full shadow-[var(--ef-shadow-card)]"
        />
      </div>

      {/* Right: Shot Selector Strip + Active Shot Non-Destructive Reshoot Studio */}
      <div className="space-y-4 xl:col-span-7">
        {!storyboard || !activeOpticsShot ? (
          <EmptyState
            icon={Aperture}
            title="暂无分镜"
            actions={
              <Button
                variant="primary"
                size="sm"
                loading={generating}
                leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void handleGenerate()}
              >
                生成分镜
              </Button>
            }
          />
        ) : (
          <>
            {/* Horizontal Shot Selector Strip */}
            <SurfaceCard padding="sm" className="space-y-2.5">
              <SectionHeader
                icon={Clapperboard}
                title="重拍镜头"
                actions={
                  <Badge mono variant="neutral">
                    {storyboard.shots.length} 镜
                  </Badge>
                }
              />
              <div className="flex gap-2 overflow-x-auto pb-1">
                {storyboard.shots.map((shot, idx) => {
                  const active = shot.id === activeOpticsShot.id;
                  const thumb =
                    shotMediaPool[idx % Math.max(1, shotMediaPool.length)] || '';
                  return (
                    <button
                      key={shot.id}
                      type="button"
                      data-testid={`optics-shot-pick-${shot.id}`}
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedShotId(shot.id);
                        const slot = shotOffsets.find(
                          (s) => s.shot.id === shot.id
                        );
                        if (slot) setPlayheadSec(slot.start);
                      }}
                      className={`flex w-[144px] shrink-0 flex-col overflow-hidden rounded-xl border bg-[var(--ef-surface)] text-left transition-colors ${
                        active
                          ? 'border-[var(--ef-accent)] ring-1 ring-[var(--ef-accent-border)]'
                          : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      <div className="ef-checkerboard relative aspect-[16/10] w-full overflow-hidden">
                        {thumb ? (
                          <SafeImage
                            src={thumb}
                            alt={`Shot ${shot.shot_no}`}
                            className="ef-media-zoom h-full w-full object-contain"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                            #{String(shot.shot_no).padStart(2, '0')}
                          </div>
                        )}
                        {shot.reshoot_count > 0 && (
                          <span
                            data-photo-scrim="true"
                            className="absolute right-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold text-white"
                          >
                            ×{shot.reshoot_count}
                          </span>
                        )}
                      </div>
                      <div className="p-2">
                        <div className="truncate font-mono-tabular text-[11px] font-semibold text-[var(--ef-ink)]">
                          #{String(shot.shot_no).padStart(2, '0')} ·{' '}
                          {shot.duration_sec}s
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-[var(--ef-ink-muted)]">
                          {shot.shot_size} · {shot.lighting_kelvin}K
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </SurfaceCard>

            {/* Active Shot Reshoot Studio Card */}
            <SurfaceCard padding="md" className="space-y-4">
              <SectionHeader
                icon={Camera}
                title={`镜 #${String(activeOpticsShot.shot_no).padStart(
                  2,
                  '0'
                )} · ${activeOpticsShot.shot_size}`}
                meta={`${activeOpticsShot.duration_sec}s · ${activeOpticsShot.camera_movement}`}
                borderBottom
                actions={
                  <div className="flex items-center gap-1.5">
                    {activeOpticsShot.reshoot_count > 0 && (
                      <Badge mono variant="accent">
                        已重拍 ×{activeOpticsShot.reshoot_count}
                      </Badge>
                    )}
                    <Badge mono variant="neutral">
                      {activeOpticsShot.lighting_kelvin}K
                    </Badge>
                  </div>
                }
              />

              {/* Visual Reference + Current Shot Prompt */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="ef-checkerboard relative aspect-[4/3] overflow-hidden rounded-xl border border-[var(--ef-border)] sm:col-span-4">
                  {shotMediaPool[
                    activeOpticsShotIndex % Math.max(1, shotMediaPool.length)
                  ] ? (
                    <SafeImage
                      src={
                        shotMediaPool[
                          activeOpticsShotIndex %
                            Math.max(1, shotMediaPool.length)
                        ]
                      }
                      alt={`Shot ${activeOpticsShot.shot_no}`}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs text-[var(--ef-ink-muted)]">
                      #{String(activeOpticsShot.shot_no).padStart(2, '0')}
                    </div>
                  )}
                </div>
                <div className="flex flex-col justify-between gap-2 sm:col-span-8">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[var(--ef-ink-muted)]">
                      画面描述
                    </div>
                    <p className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                      {activeOpticsShot.visual_prompt}
                    </p>
                  </div>
                  {activeOpticsShot.voiceover && (
                    <div className="text-[11px] text-[var(--ef-ink-muted)]">
                      口播词：{activeOpticsShot.voiceover}
                    </div>
                  )}
                </div>
              </div>

              {syncedOpticsSummary && (
                <div
                  data-testid="optics-synced-banner"
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-3 py-2 text-xs text-[var(--ef-accent)]"
                >
                  <span className="truncate font-medium">
                    已同步：{syncedOpticsSummary}
                  </span>
                  <Badge mono variant="accent">
                    就绪
                  </Badge>
                </div>
              )}

              {/* Camera / Lens / Kelvin Fields */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="机身">
                  <Input
                    inputSize="sm"
                    aria-label="重拍机身"
                    value={reshootCameraBody}
                    onChange={(e) => setReshootCameraBody(e.target.value)}
                  />
                </Field>
                <Field label="镜头">
                  <Input
                    inputSize="sm"
                    aria-label="重拍镜头"
                    value={reshootLens}
                    onChange={(e) => setReshootLens(e.target.value)}
                  />
                </Field>
                <Field label="色温 (K)">
                  <Input
                    inputSize="sm"
                    mono
                    type="number"
                    aria-label="重拍色温"
                    min={2400}
                    max={9000}
                    step={100}
                    value={reshootKelvin}
                    onChange={(e) =>
                      setReshootKelvin(Number(e.target.value) || 5200)
                    }
                  />
                </Field>
              </div>

              {/* Quick Directive Chips + Reshoot Instruction */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_RESHOOT_DIRECTIVES.map((directive) => (
                    <button
                      key={directive}
                      type="button"
                      onClick={() =>
                        setReshootNote((prev) =>
                          prev.includes(directive)
                            ? prev
                            : prev.trim()
                            ? `${prev.trim()}；${directive}`
                            : directive
                        )
                      }
                      className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
                    >
                      + {directive}
                    </button>
                  ))}
                </div>
                <Field label="重拍指令">
                  <Textarea
                    rows={3}
                    aria-label="导演重拍指令"
                    value={reshootNote}
                    onChange={(e) => setReshootNote(e.target.value)}
                    placeholder="输入重拍指令..."
                  />
                </Field>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--ef-divider)] pt-3">
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="optics-confirm-reshoot-btn"
                  loading={reshootingId === activeOpticsShot.id}
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => void handleConfirmReshoot(activeOpticsShot)}
                >
                  执行重拍
                </Button>
              </div>
            </SurfaceCard>
          </>
        )}
      </div>
    </div>
  );

  // Render Dedicated Workspace 4: 4-Track Timeline + 16:9 Director's Treatment HTML Proposal
  const renderTimelineProposalWorkspace = () => {
    const muteEnforced = storyboard?.timeline?.mute_enforced !== false;
    const originalDb = storyboard?.timeline?.original_audio_decibel ?? -60;
    const safeZone =
      storyboard?.timeline?.subtitle_safe_zone ||
      'bottom_20pct_right_15pct_clear';

    return (
      <div
        data-testid="director-section-timeline-proposal"
        className="mx-auto max-w-[1440px] space-y-5"
      >
        {!storyboard ? (
          <EmptyState
            icon={Film}
            title="暂无时间轴"
            actions={
              <Button
                variant="primary"
                size="sm"
                loading={generating}
                leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void handleGenerate()}
              >
                生成分镜
              </Button>
            }
          />
        ) : (
          <>
            {/* Compact Synced Playback Strip */}
            <SurfaceCard
              padding="sm"
              className="flex flex-wrap items-center gap-4"
            >
              {renderMonitorStage('compact')}
              <div className="w-full min-w-0 flex-1 space-y-2 sm:w-auto sm:min-w-[220px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-sm font-semibold text-[var(--ef-ink)]">
                    {sku.sku_code} · {sku.product_name}
                  </span>
                  <Badge mono dot="verified">
                    {storyboard.shots.length} 镜 · {totalShotSeconds.toFixed(1)}s
                  </Badge>
                  <Badge
                    mono
                    dot={muteEnforced ? 'blocked' : 'muted'}
                    variant="outline"
                  >
                    {muteEnforced ? Math.min(-60, originalDb) : originalDb}dB
                  </Badge>
                  <Badge mono variant="neutral">
                    {safeZone}
                  </Badge>
                </div>
                {(activeMonitorCaption || activeHook?.on_screen_text) && (
                  <p className="text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                    {activeMonitorCaption || activeHook?.on_screen_text}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="xs"
                    leftIcon={
                      isPlaying ? (
                        <Pause className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Play className="h-3 w-3" aria-hidden="true" />
                      )
                    }
                    onClick={() => setIsPlaying((v) => !v)}
                  >
                    {isPlaying ? '暂停' : '播放'}
                  </Button>
                  {onDirectorSectionChange && (
                    <Button
                      variant="outline"
                      size="xs"
                      leftIcon={<Camera className="h-3 w-3" aria-hidden="true" />}
                      onClick={() => onDirectorSectionChange('optics-reshoot')}
                    >
                      光学重拍
                    </Button>
                  )}
                </div>
              </div>
            </SurfaceCard>

            {/* Full-Focus 4-Track Audio/Video Timeline Dock */}
            <VideoTimelineDock
              skuId={sku.id}
              storyboard={storyboard}
              playheadSec={playheadSec}
              onPlayheadChange={(sec) => {
                setIsPlaying(false);
                setPlayheadSec(sec);
              }}
              selectedShotId={selectedShotId}
              onSelectShot={(shotId) => {
                setSelectedShotId(shotId);
                const slot = shotOffsets.find((s) => s.shot.id === shotId);
                if (slot) setPlayheadSec(slot.start);
              }}
              onNotice={onNotice}
              onTimelineSaved={(savedTimeline, updatedSb) => {
                const nextSb = updatedSb
                  ? updatedSb
                  : { ...storyboard, timeline: savedTimeline };
                setStoryboard(nextSb);
                setProposalFrameKey((v) => v + 1);
                onStoryboardChange?.(nextSb);
              }}
            />
          </>
        )}

        {/* 16:9 Director's Treatment HTML Proposal Live Preview & Export Card */}
        <SurfaceCard
          data-testid="director-proposal-preview-card"
          padding="md"
          className="space-y-4"
        >
          <SectionHeader
            icon={ExternalLink}
            title="16:9 导演提案"
            borderBottom
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedTabs
                  items={[
                    { id: 'live' as const, label: '实时预览' },
                    { id: 'deck' as const, label: '摘要' },
                  ]}
                  value={proposalPreviewMode}
                  onChange={setProposalPreviewMode}
                  ariaLabel="提案预览模式切换"
                  size="sm"
                />
                <Button
                  variant="ghost"
                  size="xs"
                  leftIcon={<RefreshCw className="h-3 w-3" aria-hidden="true" />}
                  onClick={() => setProposalFrameKey((v) => v + 1)}
                >
                  刷新
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  loading={downloadingProposal}
                  leftIcon={<Download className="h-3 w-3" aria-hidden="true" />}
                  onClick={() => void handleDownloadProposalHtml()}
                >
                  下载 HTML
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  data-testid="proposal-open-new-tab-btn"
                  leftIcon={
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  }
                  onClick={handleOpenProposalHtml}
                >
                  新窗口打开
                </Button>
              </div>
            }
          />

          {proposalPreviewMode === 'live' && clientMounted ? (
            <div className="overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
              <div className="aspect-video w-full">
                <iframe
                  key={proposalUrl}
                  src={proposalUrl}
                  title={`${sku.sku_code} 16:9 导演提案实时预览`}
                  className="h-full w-full border-0 bg-[var(--ef-surface)]"
                />
              </div>
            </div>
          ) : (
            <div className="grid aspect-video grid-cols-1 gap-4 overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-5 md:grid-cols-12">
              <div className="flex flex-col justify-between md:col-span-5">
                <div className="space-y-2">
                  <Badge mono variant="accent">
                    16:9 DIRECTOR&apos;S TREATMENT
                  </Badge>
                  <h3 className="font-display text-lg font-semibold tracking-tight text-[var(--ef-ink)]">
                    {sku.product_name}
                  </h3>
                  <p className="font-mono-tabular text-xs text-[var(--ef-ink-muted)]">
                    {sku.sku_code} · {activeAspect} · {durationSec}s ·{' '}
                    {selectedCameraPreset.camera_body} /{' '}
                    {selectedCameraPreset.lens}
                  </p>
                </div>

                {activeHook && (
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3">
                    <div className="text-[10px] font-medium text-[var(--ef-ink-muted)]">
                      3s 钩子
                    </div>
                    <div className="mt-1 text-xs font-semibold text-[var(--ef-ink)]">
                      {activeHook.label}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--ef-ink-secondary)]">
                      {activeHook.on_screen_text || activeHook.opening_visual}
                    </p>
                  </div>
                )}

                {brand && (
                  <div className="flex items-center gap-2">
                    {[
                      brand.color_palette.primary,
                      brand.color_palette.accent,
                      brand.color_palette.bg,
                      brand.color_palette.secondary,
                    ].map((hex, idx) => (
                      <span
                        key={`${hex}_${idx}`}
                        className="h-5 w-5 rounded-md border border-[var(--ef-border)]"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                    <span className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                      {brand.name}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-col justify-between gap-3 md:col-span-7">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {(storyboard?.shots || []).slice(0, 4).map((shot, idx) => {
                    const thumb =
                      shotMediaPool[idx % Math.max(1, shotMediaPool.length)] ||
                      '';
                    return (
                      <div
                        key={shot.id}
                        className="overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)]"
                      >
                        <div className="ef-checkerboard aspect-[4/3] w-full overflow-hidden">
                          {thumb ? (
                            <SafeImage
                              src={thumb}
                              alt={`Shot ${shot.shot_no}`}
                              className="h-full w-full object-contain"
                            />
                          ) : null}
                        </div>
                        <div className="p-2">
                          <div className="font-mono-tabular text-[10px] font-semibold text-[var(--ef-ink)]">
                            #{String(shot.shot_no).padStart(2, '0')} ·{' '}
                            {shot.duration_sec}s
                          </div>
                          <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
                            {shot.shot_size}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                  <span>原声 {muteEnforced ? '-60dB' : `${originalDb}dB`}</span>
                  <span>@Image1 锁</span>
                  <span>{safeZone}</span>
                </div>
              </div>
            </div>
          )}
        </SurfaceCard>
      </div>
    );
  };

  return (
    <div
      data-testid="video-storyboard-panel"
      className={
        fullPage
          ? 'flex h-full min-h-0 flex-col bg-[var(--ef-bg)] text-[var(--ef-ink)]'
          : 'space-y-4 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-bg)] p-4 text-[var(--ef-ink)]'
      }
    >
      {/* Single Razor-Slim Monochrome Studio Controls Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] ${
          fullPage ? 'min-h-11 shrink-0 bg-[var(--ef-glass)] px-4 py-1.5 backdrop-blur-md sm:px-5' : 'pb-3'
        }`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {headerLeftSlot}
          {!headerLeftSlot && !fullPage && (
            <span className="font-mono-tabular text-xs font-semibold text-[var(--ef-ink)]">
              {sku.sku_code} · 短视频
            </span>
          )}
          <div className="inline-flex rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5">
            {ASPECT_QUICK_PILLS.map((item) => {
              const selected = activeAspect === item.aspect;
              return (
                <button
                  key={item.aspect}
                  type="button"
                  onClick={() => setPlatform(item.platform)}
                  className={`rounded-lg px-2 py-1 font-mono-tabular text-[11px] font-medium transition-colors ${
                    selected
                      ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {item.aspect}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-expanded={configOpen}
            onClick={() => setConfigOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <SlidersHorizontal className="h-3 w-3" />
            {durationSec}s · 光学
          </button>
          {loading && !storyboard && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-ink-muted)]" />
          )}
        </div>

        {headerTabsSlot}

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge dot="accent" variant="neutral">
            {computeTierLabel}
          </Badge>
          <Button
            variant="outline"
            size="sm"
            data-testid="export-proposal-html-btn"
            leftIcon={
              <ExternalLink
                className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]"
                aria-hidden="true"
              />
            }
            onClick={handleOpenProposalHtml}
          >
            提案
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={generating}
            data-testid="generate-video-storyboard-btn"
            leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void handleGenerate()}
          >
            生成
          </Button>
        </div>
      </div>

      {/* Scrollable Stage Container */}
      <div
        className={
          fullPage
            ? 'min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3 sm:px-5 sm:py-4'
            : 'space-y-4'
        }
      >
        {/* Collapsible Platform / Duration / Camera Specs Strip */}
        {configOpen && (
          <SurfaceCard
            padding="sm"
            className="mx-auto grid max-w-[1440px] grid-cols-1 gap-2.5 sm:grid-cols-3"
          >
            <Field id={`vsb-platform-${sku.id}`} label="渠道">
              <Select
                id={`vsb-platform-${sku.id}`}
                aria-label="短视频投放平台"
                inputSize="sm"
                value={platform}
                onChange={(e) =>
                  setPlatform(e.target.value as VideoStoryboardPlatform)
                }
              >
                {PLATFORM_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="时长">
              <div className="inline-flex h-8 w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5">
                {([15, 30] as const).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    aria-pressed={durationSec === sec}
                    onClick={() => setDurationSec(sec)}
                    className={`flex-1 rounded-lg font-mono-tabular text-xs font-medium ${
                      durationSec === sec
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'text-[var(--ef-ink-secondary)]'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </Field>
            <Field id={`vsb-camera-${sku.id}`} label="光学预设">
              <Select
                id={`vsb-camera-${sku.id}`}
                aria-label="电影机与镜头预设"
                inputSize="sm"
                value={cameraPresetId}
                onChange={(e) => setCameraPresetId(e.target.value)}
              >
                {CAMERA_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </Select>
            </Field>
          </SurfaceCard>
        )}

        {/* Dedicated 5-Workspace Dispatch when directorSection is active */}
        {directorSection === 'continuity' ? (
          renderContinuityWorkspace()
        ) : directorSection === 'optics-reshoot' ? (
          renderOpticsReshootWorkspace()
        ) : directorSection === 'timeline-proposal' ? (
          renderTimelineProposalWorkspace()
        ) : directorSection === 'whitebox-previs' ? (
          <WhiteBoxPrevisStage
            sku={sku}
            brand={brand}
            storyboard={storyboard}
            onStoryboardSynced={(nextSb) => {
              setStoryboard(nextSb);
              setProposalFrameKey((v) => v + 1);
              onStoryboardChange?.(nextSb);
            }}
            onNotice={onNotice}
          />
        ) : (
          /* Workspace 1 (`script`) OR standalone/embedded fallback */
          <div
            data-testid="director-section-script"
            className={`mx-auto grid max-w-[1440px] grid-cols-1 gap-4 ${
              compact ? '' : 'xl:grid-cols-12'
            }`}
          >
            {/* Left: Video Preview Monitor + Minimal Hook A/B/C Selector */}
            {storyboard && (
              <div
                className={`flex flex-col items-start gap-3 self-start sm:flex-row sm:items-center ${
                  compact ? '' : 'xl:col-span-4'
                }`}
              >
                {!compact && renderMonitorStage('default')}

                <div
                  data-testid="hook-ab-grid"
                  className="flex w-full min-w-0 flex-1 flex-col justify-center gap-2"
                >
                  {storyboard.hooks_ab.map((hook, idx) => {
                    const isActive =
                      activeHook?.id === hook.id ||
                      storyboard.active_hook_id === hook.id;
                    const isSwitching = switchingHookId === hook.id;
                    const variantLetter =
                      hook.variant || String.fromCharCode(65 + idx);
                    return (
                      <button
                        key={hook.id}
                        type="button"
                        data-testid={`hook-card-${hook.id}`}
                        aria-pressed={isActive}
                        disabled={Boolean(switchingHookId)}
                        onClick={() => void handleSelectHook(hook)}
                        className={`w-full rounded-xl border bg-[var(--ef-surface)] px-3 py-2.5 text-left transition-colors ${
                          isActive
                            ? 'border-[1.5px] border-[var(--ef-ink)]'
                            : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--ef-ink)]">
                            Hook {variantLetter}
                          </span>
                          {isSwitching && (
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--ef-ink-muted)]" />
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--ef-ink-muted)]">
                          {hook.label || hook.on_screen_text || hook.angle}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Right: Segmented Tabs + Shots / 4-Axis Breakdown / (Embedded Ripple) */}
            <div
              className={`min-w-0 space-y-3 ${
                storyboard && !compact ? 'xl:col-span-8' : 'xl:col-span-12'
              }`}
            >
              {/* Sub-Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {directorSection === 'script' ? (
                  <SegmentedTabs
                    items={[
                      {
                        id: 'shots' as const,
                        label: '分镜卡',
                        count: storyboard?.shots.length,
                        testId: 'director-tab-script',
                      },
                      {
                        id: 'breakdown' as const,
                        label: '4 维拉片',
                        testId: 'director-tab-breakdown',
                      },
                      {
                        id: 'deconstruct' as const,
                        label: '逐帧拉片',
                        testId: 'director-tab-deconstruct',
                      },
                    ]}
                    value={scriptSubTab}
                    onChange={setScriptSubTab}
                    ariaLabel="分镜与拉片视图"
                    size="sm"
                  />
                ) : (
                  <div
                    role="tablist"
                    aria-label="视频导演视图"
                    className="inline-flex rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-0.5"
                  >
                    {(
                      [
                        { id: 'script' as const, label: '分镜' },
                        { id: 'breakdown' as const, label: '拉片' },
                        { id: 'ripple' as const, label: '连续性' },
                      ] as const
                    ).map((tab) => {
                      const active = activeTab === tab.id;
                      const alertCount =
                        tab.id === 'ripple'
                          ? rippleResult?.total_alerts ?? 0
                          : 0;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          data-testid={`director-tab-${tab.id}`}
                          onClick={() => setActiveTab(tab.id)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
                            active
                              ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                              : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                          }`}
                        >
                          <span>{tab.label}</span>
                          {alertCount > 0 && (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: '#DC2626' }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center gap-2.5">
                  <Button
                    variant="outline"
                    size="xs"
                    loading={runningRipple}
                    data-testid="run-ripple-check-btn"
                    leftIcon={<Radar className="h-3 w-3" aria-hidden="true" />}
                    onClick={() => {
                      if (!directorSection) {
                        setActiveTab('ripple');
                      }
                      void handleRunRippleCheck();
                    }}
                  >
                    Ripple 校验
                  </Button>
                  {storyboard && (
                    <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                      {storyboard.shots.length} SHOTS ·{' '}
                      {totalShotSeconds.toFixed(1)}s
                    </span>
                  )}
                </div>
              </div>

              {/* Quiet Ripple Alert Strip (Only when alerts present) */}
              {(directorSection === 'script'
                ? scriptSubTab === 'shots'
                : activeTab === 'script') &&
                highRippleAlert && (
                  <div
                    data-testid="storyboard-ripple-banner"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: '#DC2626' }}
                      />
                      <span className="truncate text-[var(--ef-ink)]">
                        {highRippleAlert.reason}
                      </span>
                    </div>
                    <Button
                      variant="primary"
                      size="xs"
                      data-testid="ripple-one-click-sync-btn"
                      loading={syncingAlertId === highRippleAlert.id}
                      disabled={Boolean(syncingAlertId)}
                      leftIcon={
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      }
                      onClick={() => void handleApplyRippleFix(highRippleAlert)}
                    >
                      同步
                    </Button>
                  </div>
                )}

              {directorSection === 'script' ? (
                scriptSubTab === 'shots' ? (
                  renderScriptV2WorkspaceBody()
                ) : scriptSubTab === 'deconstruct' ? (
                  <FrameDeconstructPanel
                    sku={sku}
                    initialSourceRef={skuVideoTasks[0]?.output_url || ''}
                    initialResult={deconstructSeedResult}
                    existingBreakdown={breakdown}
                    candidateVideoUrls={skuVideoTasks
                      .map((t) => t.output_url || '')
                      .filter(Boolean)}
                    onExtracted={(res) => {
                      setDeconstructSeedResult(res);
                      if (res.breakdown && storyboard) {
                        const nextSb = { ...storyboard, breakdown: res.breakdown };
                        setStoryboard(nextSb);
                        onStoryboardChange?.(nextSb);
                      }
                    }}
                    onNotice={onNotice}
                  />
                ) : (
                  renderBreakdownPanel()
                )
              ) : activeTab === 'script' ? (
                renderScriptV2WorkspaceBody()
              ) : activeTab === 'breakdown' ? (
                renderBreakdownPanel()
              ) : (
                <div className="space-y-4">
                  {!compact && (
                    <ContinuityLedgerPanel
                      sku={sku}
                      brand={brand}
                      onNotice={onNotice}
                    />
                  )}
                  {renderRippleAuditorCard()}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom 4-Track Timeline Dock (shown in embedded/standalone mode; dedicated full-focus timeline lives in timeline-proposal) */}
      {storyboard && !directorSection && (
        <div
          className={
            fullPage
              ? 'shrink-0 border-t border-[var(--ef-border)] bg-[var(--ef-surface)] px-5 py-3'
              : ''
          }
        >
          <VideoTimelineDock
            skuId={sku.id}
            storyboard={storyboard}
            playheadSec={playheadSec}
            onPlayheadChange={(sec) => {
              setIsPlaying(false);
              setPlayheadSec(sec);
            }}
            selectedShotId={selectedShotId}
            onSelectShot={(shotId) => {
              setSelectedShotId(shotId);
              const slot = shotOffsets.find((s) => s.shot.id === shotId);
              if (slot) setPlayheadSec(slot.start);
            }}
            onNotice={onNotice}
            onTimelineSaved={(savedTimeline, updatedSb) => {
              const nextSb = updatedSb
                ? updatedSb
                : { ...storyboard, timeline: savedTimeline };
              setStoryboard(nextSb);
              onStoryboardChange?.(nextSb);
            }}
          />
        </div>
      )}
      {/* 2×2 ~ 5×5 Contact Sheet Slicer Modal */}
      {shotMediaPool[0] && (
        <GridSliceModal
          open={gridSliceOpen}
          imageUrl={shotMediaPool[0]}
          busy={slicingGrid}
          onClose={() => {
            if (!slicingGrid) setGridSliceOpen(false);
          }}
          onConfirmSlice={async (rows, cols, rowSplits, colSplits, autoTrim) => {
            setSlicingGrid(true);
            try {
              const result = await sliceGridImage({
                image_url: shotMediaPool[0],
                rows,
                cols,
                sku_id: sku.id,
                save_to_folder: 'output',
                row_splits: rowSplits,
                col_splits: colSplits,
                auto_trim_borders: autoTrim,
              });
              onNotice?.({
                type: 'info',
                text: `已切分 ${result.rows}×${result.cols}（共 ${result.total} 张）并写入 SKU 产物`,
              });
            } catch (error) {
              onNotice?.({
                type: 'error',
                text: error instanceof Error ? error.message : '宫格切分失败',
              });
            } finally {
              setSlicingGrid(false);
            }
          }}
        />
      )}
    </div>
  );
}
