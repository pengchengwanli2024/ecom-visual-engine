import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  Radar,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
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
} from '../api/creative';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  BrandPreset,
  RippleAlert,
  RippleCheckResponse,
  SkuProject,
  VideoHookVariant,
  VideoStoryboard,
  VideoStoryboardPlatform,
  VideoStoryboardShot,
} from '../types/workbench';
import { ContinuityLedgerPanel } from './ContinuityLedgerPanel';
import { SafeImage } from './SafeImage';
import { VideoTimelineDock } from './VideoTimelineDock';

interface Props {
  sku: SkuProject;
  brand?: BrandPreset | null;
  compact?: boolean;
  fullPage?: boolean;
  headerLeftSlot?: ReactNode;
  onNotice?: (notice: { type: 'info' | 'error'; text: string }) => void;
  onStoryboardChange?: (storyboard: VideoStoryboard) => void;
}

type DirectorTab = 'script' | 'breakdown' | 'ripple';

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

export function VideoStoryboardPanel({
  sku,
  brand,
  compact = false,
  fullPage = false,
  headerLeftSlot,
  onNotice,
  onStoryboardChange,
}: Props) {
  const storeTasks = useWorkbenchStore((s) => s.tasks);
  const engineConfig = useWorkbenchStore((s) => s.engineConfig);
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
  const [selectedShotId, setSelectedShotId] = useState<string | null>(
    sku.video_storyboard?.shots?.[0]?.id ?? null
  );

  // Studio tabs: 分镜 | 拉片 | Ripple
  const [activeTab, setActiveTab] = useState<DirectorTab>('script');
  const [configOpen, setConfigOpen] = useState(false);
  const [expandedShotIds, setExpandedShotIds] = useState<Record<string, boolean>>({});

  // 4-Axis Breakdown state
  const [breakdownSourceRef, setBreakdownSourceRef] = useState<string>(
    sku.video_storyboard?.breakdown?.source_ref ||
      sku.competitor_images?.[0] ||
      `${sku.product_name} 15s 竞品参考`
  );
  const [breakdownNotes, setBreakdownNotes] = useState<string>(
    sku.video_storyboard?.breakdown?.notes || '前3秒痛点对比，中段微距展示，尾帧CTA'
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

  // Single-shot reshoot inline state
  const [reshootOpenId, setReshootOpenId] = useState<string | null>(null);
  const [reshootNote, setReshootNote] = useState('');
  const [reshootCameraBody, setReshootCameraBody] = useState('');
  const [reshootLens, setReshootLens] = useState('');
  const [reshootKelvin, setReshootKelvin] = useState<number>(5200);
  const [reshootingId, setReshootingId] = useState<string | null>(null);

  useEffect(() => {
    const initial = sku.video_storyboard ?? null;
    setStoryboard(initial);
    setRippleResult(null);
    setExpandedShotIds({});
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

  const shotMediaPool = useMemo(() => {
    const taskOutputs = storeTasks
      .filter((t) => t.sku_id === sku.id && t.task_type !== 'video' && Boolean(t.output_url))
      .sort((a, b) => a.slot_index - b.slot_index)
      .map((t) => t.output_url as string);
    const ordered = [
      ...taskOutputs,
      ...(sku.source_images || []),
      ...(sku.cutout_image_url ? [sku.cutout_image_url] : []),
      ...(sku.competitor_images || []),
    ].filter(Boolean);
    return Array.from(new Set(ordered));
  }, [storeTasks, sku.id, sku.source_images, sku.cutout_image_url, sku.competitor_images]);

  const shotOffsets = useMemo(() => {
    const offsets: Array<{ shot: VideoStoryboardShot; idx: number; start: number; end: number }> = [];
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
      shotOffsets.find((slot) => playheadSec >= slot.start && playheadSec < slot.end) ??
      shotOffsets.find((slot) => slot.shot.id === selectedShotId) ??
      shotOffsets[0]
    );
  }, [shotOffsets, playheadSec, selectedShotId]);

  useEffect(() => {
    if (activePlaybackSlot && activePlaybackSlot.shot.id !== selectedShotId) {
      setSelectedShotId(activePlaybackSlot.shot.id);
    }
  }, [activePlaybackSlot?.shot.id]);

  const activeMonitorThumbUrl =
    (activePlaybackSlot
      ? shotMediaPool[activePlaybackSlot.idx % Math.max(1, shotMediaPool.length)]
      : shotMediaPool[0]) || '';
  const activeMonitorCaption =
    activePlaybackSlot?.idx === 0 && activeHook?.on_screen_text
      ? activeHook.on_screen_text
      : activePlaybackSlot?.shot.voiceover || '';
  const activeAspect = platformToAspect(platform);
  const monitorAspectClass =
    activeAspect === '16:9'
      ? 'aspect-[16/9] max-w-[280px]'
      : activeAspect === '3:4'
      ? 'aspect-[3/4] max-w-[228px]'
      : 'aspect-[9/16] max-w-[214px]';
  const computeTierLabel =
    engineConfig.routing_policy === 'cloud_flagship'
      ? '云端旗舰'
      : engineConfig.routing_policy === 'hybrid_draft_local_final_cloud'
      ? '混合终渲'
      : '本地样片';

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

  const breakdown = storyboard?.breakdown ?? null;
  const highRippleAlert =
    rippleResult?.alerts.find((a) => a.severity === 'high') ??
    rippleResult?.alerts[0] ??
    null;

  return (
    <div
      data-testid="video-storyboard-panel"
      className={
        fullPage
          ? 'flex h-full min-h-0 flex-col bg-[var(--ef-bg)] text-[var(--ef-ink)]'
          : 'space-y-4 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-bg)] p-4 text-[var(--ef-ink)]'
      }
    >
      {/* Slim Monochrome Top Bar (Match 04_video_monochrome.png) */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--ef-border)] ${
          fullPage ? 'shrink-0 bg-[var(--ef-surface)] px-5 py-2.5' : 'pb-3'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          {headerLeftSlot}
          {!headerLeftSlot && (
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
                  className={`rounded-lg px-2.5 py-1 font-mono-tabular text-[11px] font-medium transition-colors ${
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
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <SlidersHorizontal className="h-3 w-3" />
            {durationSec}s · 光学
          </button>
          {loading && !storyboard && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-ink-muted)]" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-secondary)]">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: 'var(--ef-accent)' }}
            />
            {computeTierLabel}
          </span>
          <button
            type="button"
            data-testid="export-proposal-html-btn"
            onClick={handleOpenProposalHtml}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
          >
            <ExternalLink className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
            提案
          </button>
          <button
            type="button"
            disabled={generating}
            onClick={() => void handleGenerate()}
            data-testid="generate-video-storyboard-btn"
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3.5 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
          >
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            生成
          </button>
        </div>
      </div>

      {/* Scrollable Upper Stage Container */}
      <div className={fullPage ? 'min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-4' : 'space-y-4'}>

      {/* Collapsible Platform / Duration / Camera Specs Strip */}
      {configOpen && (
        <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor={`vsb-platform-${sku.id}`}
              className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
            >
              渠道
            </label>
            <select
              id={`vsb-platform-${sku.id}`}
              aria-label="短视频投放平台"
              value={platform}
              onChange={(e) =>
                setPlatform(e.target.value as VideoStoryboardPlatform)
              }
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            >
              {PLATFORM_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <span className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]">
              时长
            </span>
            <div className="inline-flex w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-0.5">
              {([15, 30] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  aria-pressed={durationSec === sec}
                  onClick={() => setDurationSec(sec)}
                  className={`flex-1 rounded-md py-1 font-mono-tabular text-xs font-medium ${
                    durationSec === sec
                      ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'text-[var(--ef-ink-secondary)]'
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>
          <div>
            <label
              htmlFor={`vsb-camera-${sku.id}`}
              className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
            >
              光学预设
            </label>
            <select
              id={`vsb-camera-${sku.id}`}
              aria-label="电影机与镜头预设"
              value={cameraPresetId}
              onChange={(e) => setCameraPresetId(e.target.value)}
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            >
              {CAMERA_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Main Split Workspace: Left Monitor + Hooks | Right Tabs + Image-First Shots */}
      <div
        className={`grid grid-cols-1 gap-4 ${compact ? '' : 'xl:grid-cols-12'}`}
      >
        {/* Left: Vertical Monitor + Minimal Hook A/B/C Selector */}
        {storyboard && (
          <div
            className={`flex flex-col items-start gap-3 self-start sm:flex-row sm:items-center ${
              compact ? '' : 'xl:col-span-4'
            }`}
          >
            {!compact && (
              <div
                className={`relative w-full shrink-0 self-start overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] shadow-[var(--ef-shadow-card)] ${monitorAspectClass}`}
              >
                {activeMonitorThumbUrl ? (
                  <SafeImage
                    src={activeMonitorThumbUrl}
                    alt={sku.product_name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xs text-[var(--ef-ink-muted)]">
                    <Video className="h-5 w-5" />
                  </div>
                )}
                {activePlaybackSlot && (
                  <span
                    data-photo-scrim="true"
                    className="pointer-events-none absolute left-2.5 top-2.5 rounded-md bg-black/65 px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-white backdrop-blur-sm"
                  >
                    {String(activePlaybackSlot.shot.shot_no).padStart(2, '0')} · {activePlaybackSlot.shot.shot_size}
                  </span>
                )}
                {activeMonitorCaption && (
                  <div
                    data-photo-scrim="true"
                    className="pointer-events-none absolute inset-x-3 bottom-12 rounded-lg bg-black/65 px-2.5 py-1.5 text-center text-[11px] font-medium leading-snug text-white backdrop-blur-sm"
                  >
                    <span className="line-clamp-2">{activeMonitorCaption}</span>
                  </div>
                )}
                <div
                  data-photo-scrim="true"
                  className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between rounded-xl bg-black/80 px-2.5 py-1.5 font-mono-tabular text-[10px] text-white backdrop-blur-sm"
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
              </div>
            )}

            <div
              data-testid="hook-ab-grid"
              className="flex min-w-0 flex-1 flex-col justify-center gap-2"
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

        {/* Right: Segmented Tabs + Shots / Breakdown / Ripple */}
        <div
          className={`min-w-0 space-y-3 ${
            storyboard && !compact ? 'xl:col-span-8' : 'xl:col-span-12'
          }`}
        >
          {/* Sub-Header: Segmented Tabs + Mono Counter */}
          <div className="flex flex-wrap items-center justify-between gap-2">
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
                  tab.id === 'ripple' ? rippleResult?.total_alerts ?? 0 : 0;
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

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={runningRipple}
                data-testid="run-ripple-check-btn"
                onClick={() => {
                  setActiveTab('ripple');
                  void handleRunRippleCheck();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
              >
                {runningRipple ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Radar className="h-3 w-3" />
                )}
                校验
              </button>
              {storyboard && (
                <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                  {storyboard.shots.length} SHOTS · {totalShotSeconds.toFixed(1)}s
                </span>
              )}
            </div>
          </div>

          {/* Quiet Ripple Alert Strip (Only when alerts present) */}
          {activeTab === 'script' && highRippleAlert && (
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
              <button
                type="button"
                data-testid="ripple-one-click-sync-btn"
                disabled={Boolean(syncingAlertId)}
                onClick={() => void handleApplyRippleFix(highRippleAlert)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
              >
                {syncingAlertId === highRippleAlert.id ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                同步
              </button>
            </div>
          )}

          {/* TAB 1: Script — Image-First Minimal Shot Cards */}
          {activeTab === 'script' && !storyboard && (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-6 py-10 text-center">
              <Video className="h-6 w-6 text-[var(--ef-ink-muted)]" />
              <p className="mt-2 text-xs font-medium text-[var(--ef-ink)]">
                暂无分镜脚本
              </p>
              <button
                type="button"
                disabled={generating}
                onClick={() => void handleGenerate()}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                生成分镜
              </button>
            </div>
          )}

          {activeTab === 'script' && storyboard && (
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
                        ? 'border-[var(--ef-accent)] ring-1 ring-[var(--ef-accent)]/25'
                        : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                    }`}
                  >
                    {/* Crisp Image-First Header */}
                    <div className="relative aspect-[4/3] w-full overflow-hidden bg-[var(--ef-surface-subtle)]">
                      {thumbUrl ? (
                        <SafeImage
                          src={thumbUrl}
                          alt={`Shot ${shot.shot_no}`}
                          className="h-full w-full object-cover"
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
                          {String(shot.shot_no).padStart(2, '0')} · {shot.duration_sec}s ·{' '}
                          {shot.shot_size}
                        </span>
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedShotIds((prev) => ({
                              ...prev,
                              [shot.id]: !prev[shot.id],
                            }))
                          }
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
                          <button
                            type="button"
                            disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                            onClick={() => void handleDeduce(shot, 'before')}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
                          >
                            {isBeforeLoading && (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            )}
                            向前推演
                          </button>
                        </div>
                      )}

                      {/* Inline Single-Shot Reshoot Editor */}
                      {isReshootOpen && (
                        <div
                          data-testid={`reshoot-editor-${shot.id}`}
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
                            placeholder="导演重拍指令..."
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

                      {/* Compact Monochrome Footer Actions */}
                      <div className="mt-auto flex flex-nowrap items-center justify-end gap-1 pt-2.5">
                        <button
                          type="button"
                          disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                          onClick={() => void handleDeduce(shot, 'after')}
                          className="inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                        >
                          {isAfterLoading ? (
                            <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                          ) : (
                            <Sparkles className="h-2.5 w-2.5 shrink-0" />
                          )}
                          推演
                        </button>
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
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* TAB 2: 4-Axis Competitor Breakdown */}
          {activeTab === 'breakdown' && (
            <div
              data-testid="video-breakdown-panel"
              className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4"
            >
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
                <div className="md:col-span-5">
                  <input
                    id={`bd-ref-${sku.id}`}
                    aria-label="竞品视频参考"
                    type="text"
                    value={breakdownSourceRef}
                    onChange={(e) => setBreakdownSourceRef(e.target.value)}
                    placeholder="竞品视频链接或素材路径..."
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div className="md:col-span-5">
                  <input
                    id={`bd-notes-${sku.id}`}
                    aria-label="拆解要点"
                    type="text"
                    value={breakdownNotes}
                    onChange={(e) => setBreakdownNotes(e.target.value)}
                    placeholder="拆解要点..."
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-2 md:col-span-2">
                  <button
                    type="button"
                    data-testid="run-breakdown-btn"
                    disabled={runningBreakdown}
                    onClick={() => void handleRunBreakdown()}
                    className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                  >
                    {runningBreakdown ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wand2 className="h-3.5 w-3.5" />
                    )}
                    拉片
                  </button>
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
            </div>
          )}

          {/* TAB 3: Cross-Shot Ripple Consistency + 4-Lock Continuity Ledger */}
          {activeTab === 'ripple' && (
            <div className="space-y-4">
              {!compact && (
                <ContinuityLedgerPanel
                  sku={sku}
                  brand={brand}
                  onNotice={onNotice}
                />
              )}
              <div
                data-testid="video-ripple-panel"
                className="space-y-2.5 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4"
              >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--ef-ink)]">
                  跨镜一致性校验
                </span>
                <button
                  type="button"
                  disabled={runningRipple}
                  onClick={() => void handleRunRippleCheck()}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-3 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                >
                  {runningRipple ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Radar className="h-3 w-3" />
                  )}
                  扫描
                </button>
              </div>

              {!rippleResult ? (
                <div className="rounded-xl border border-dashed border-[var(--ef-border)] py-6 text-center text-xs text-[var(--ef-ink-muted)]">
                  点击「扫描」检查卖点、色温与 @Image1 一致性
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
                              backgroundColor: isHigh
                                ? '#DC2626'
                                : 'var(--ef-accent)',
                            }}
                          />
                          <span className="min-w-0 text-[var(--ef-ink)]">
                            {alert.reason}
                          </span>
                        </div>
                        {alert.suggested_fix && (
                          <button
                            type="button"
                            disabled={Boolean(syncingAlertId)}
                            onClick={() => void handleApplyRippleFix(alert)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                          >
                            {syncingAlertId === alert.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            同步
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              </div>
            </div>
          )}
        </div>
      </div>
      </div>

      {/* Bottom Minimalist 4-Track Monochrome Timeline Dock */}
      {storyboard && (
        <div className={fullPage ? 'shrink-0 border-t border-[var(--ef-border)] bg-[var(--ef-surface)] px-5 py-3' : ''}>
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
    </div>
  );
}
