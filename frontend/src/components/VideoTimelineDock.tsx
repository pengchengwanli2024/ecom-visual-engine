import { useEffect, useMemo, useState } from 'react';
import {
  AudioLines,
  Loader2,
  Music,
  Save,
  SlidersHorizontal,
  Subtitles,
  X,
} from 'lucide-react';
import { saveVideoStoryboardTimeline } from '../api/creative';
import type {
  TimelineMusicClip,
  TimelineSubtitleClip,
  TimelineVideoClip,
  TimelineVoiceoverClip,
  VideoStoryboard,
  VideoTimelineConfig,
} from '../types/workbench';

interface VideoTimelineDockProps {
  skuId: string;
  storyboard: VideoStoryboard;
  playheadSec?: number;
  onPlayheadChange?: (sec: number) => void;
  selectedShotId?: string | null;
  onSelectShot?: (shotId: string) => void;
  onTimelineSaved?: (
    timeline: VideoTimelineConfig,
    updatedStoryboard?: VideoStoryboard | null
  ) => void;
  onNotice?: (notice: { type: 'info' | 'error'; text: string }) => void;
}

const SUBTITLE_SAFE_ZONE_OPTIONS = [
  { value: 'bottom_20pct_right_15pct_clear', label: 'TikTok 9:16 安全区' },
  { value: 'ozon_bottom_12pct_clear', label: 'Ozon 3:4 安全区' },
  { value: 'amazon_title_safe_10pct', label: 'Amazon 16:9 安全区' },
];

function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const wholeSecs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(wholeSecs).padStart(2, '0')}.${tenths}`;
}

function formatTick(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function buildDefaultTimeline(storyboard: VideoStoryboard): VideoTimelineConfig {
  const existing = storyboard.timeline;
  if (
    existing &&
    Array.isArray(existing.video_track) &&
    existing.video_track.length > 0
  ) {
    const muteEnforced = existing.mute_enforced !== false;
    const rawDb =
      typeof existing.original_audio_decibel === 'number'
        ? existing.original_audio_decibel
        : -60;
    return {
      video_track: existing.video_track.map((clip) => ({ ...clip })),
      voiceover_track: (existing.voiceover_track || []).map((clip) => ({ ...clip })),
      music_track: (existing.music_track || []).map((clip) => ({ ...clip })),
      subtitle_track: (existing.subtitle_track || []).map((clip) => ({ ...clip })),
      original_audio_decibel: muteEnforced ? Math.min(-60, rawDb) : rawDb,
      mute_enforced: muteEnforced,
      subtitle_safe_zone:
        existing.subtitle_safe_zone || 'bottom_20pct_right_15pct_clear',
      updated_at: existing.updated_at,
    };
  }

  let cursor = 0;
  const videoTrack: TimelineVideoClip[] = [];
  const voiceoverTrack: TimelineVoiceoverClip[] = [];
  const subtitleTrack: TimelineSubtitleClip[] = [];
  const activeHook =
    storyboard.hooks_ab?.find((h) => h.id === storyboard.active_hook_id) ??
    storyboard.hooks_ab?.[0];

  (storyboard.shots || []).forEach((shot, idx) => {
    const dur = Math.max(1, Number(shot.duration_sec) || 3);
    const isHook = shot.phase === 'hook' || idx === 0;
    videoTrack.push({
      id: `v_${shot.id}`,
      shot_id: shot.id,
      label: `${String(shot.shot_no).padStart(2, '0')} · ${shot.shot_size || '镜头'}`,
      start_sec: cursor,
      duration_sec: dur,
      locked: !isHook,
    });
    voiceoverTrack.push({
      id: `vo_${shot.id}`,
      shot_id: shot.id,
      text: shot.voiceover || `镜 #${shot.shot_no} 配音`,
      lang: 'auto',
      voice_id: 'voice_warm_neutral_01',
      start_sec: cursor,
      duration_sec: dur,
      gain_db: 0,
    });
    subtitleTrack.push({
      id: `sub_${shot.id}`,
      shot_id: shot.id,
      text:
        (isHook && activeHook?.on_screen_text) ||
        (shot.voiceover || '').slice(0, 28) ||
        `镜 #${shot.shot_no}`,
      start_sec: cursor,
      duration_sec: dur,
      safe_zone: shot.subtitle_safe_zone || 'bottom_20pct_right_15pct_clear',
    });
    cursor += dur;
  });

  const totalDur = Math.max(cursor, storyboard.duration_sec || 15);
  const musicTrack: TimelineMusicClip[] = [
    {
      id: 'bgm_main',
      label: 'Minimalist_Studio_Beat_118BPM.wav',
      start_sec: 0,
      duration_sec: totalDur,
      gain_db: -14,
      bpm: 118,
      ducking_enabled: true,
    },
  ];

  return {
    video_track: videoTrack,
    voiceover_track: voiceoverTrack,
    music_track: musicTrack,
    subtitle_track: subtitleTrack,
    original_audio_decibel: -60,
    mute_enforced: true,
    subtitle_safe_zone: 'bottom_20pct_right_15pct_clear',
  };
}

export function VideoTimelineDock({
  skuId,
  storyboard,
  playheadSec: controlledPlayhead,
  onPlayheadChange,
  selectedShotId: controlledSelectedShotId,
  onSelectShot,
  onTimelineSaved,
  onNotice,
}: VideoTimelineDockProps) {
  const [timeline, setTimeline] = useState<VideoTimelineConfig>(() =>
    buildDefaultTimeline(storyboard)
  );
  const [internalPlayheadSec, setInternalPlayheadSec] = useState<number>(0);
  const [internalSelectedShotId, setInternalSelectedShotId] = useState<string | null>(
    storyboard.shots?.[0]?.id ?? null
  );
  const playheadSec =
    typeof controlledPlayhead === 'number'
      ? controlledPlayhead
      : internalPlayheadSec;
  const selectedShotId =
    controlledSelectedShotId !== undefined
      ? controlledSelectedShotId
      : internalSelectedShotId;
  const setPlayheadSec = (next: number | ((prev: number) => number)) => {
    const resolved = typeof next === 'function' ? next(playheadSec) : next;
    setInternalPlayheadSec(resolved);
    onPlayheadChange?.(resolved);
  };
  const setSelectedShotId = (
    next: string | null | ((prev: string | null) => string | null)
  ) => {
    const resolved = typeof next === 'function' ? next(selectedShotId) : next;
    setInternalSelectedShotId(resolved);
    if (resolved) onSelectShot?.(resolved);
  };
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const storyboardSignature = useMemo(
    () =>
      JSON.stringify([
        storyboard.id,
        storyboard.active_hook_id,
        storyboard.updated_at,
        storyboard.shots.map((s) => `${s.id}:${s.duration_sec}:${s.reshoot_count}`),
        storyboard.timeline?.updated_at,
        storyboard.timeline?.original_audio_decibel,
        storyboard.timeline?.mute_enforced,
      ]),
    [storyboard]
  );

  useEffect(() => {
    const next = buildDefaultTimeline(storyboard);
    setTimeline(next);
    setDirty(false);
    setSelectedShotId((prev) =>
      next.video_track.some((clip) => clip.shot_id === prev)
        ? prev
        : next.video_track[0]?.shot_id ?? null
    );
  }, [storyboardSignature]);

  const totalDurationSec = useMemo(() => {
    const maxVideoEnd = timeline.video_track.reduce(
      (max, clip) => Math.max(max, clip.start_sec + clip.duration_sec),
      0
    );
    return Math.max(maxVideoEnd, storyboard.duration_sec || 15, 6);
  }, [timeline.video_track, storyboard.duration_sec]);

  const rulerTicks = useMemo(() => {
    const step = totalDurationSec <= 18 ? 3 : 5;
    const ticks: number[] = [];
    for (let t = 0; t <= totalDurationSec; t += step) {
      ticks.push(t);
    }
    if (ticks[ticks.length - 1] < totalDurationSec) {
      ticks.push(totalDurationSec);
    }
    return ticks;
  }, [totalDurationSec]);

  const clampedPlayhead = Math.min(Math.max(0, playheadSec), totalDurationSec);
  const playheadPct =
    totalDurationSec > 0 ? (clampedPlayhead / totalDurationSec) * 100 : 0;

  const activeVoiceover = useMemo(
    () =>
      timeline.voiceover_track.find((clip) => clip.shot_id === selectedShotId) ??
      timeline.voiceover_track[0] ??
      null,
    [timeline.voiceover_track, selectedShotId]
  );

  const activeSubtitle = useMemo(
    () =>
      timeline.subtitle_track.find((clip) => clip.shot_id === selectedShotId) ??
      timeline.subtitle_track[0] ??
      null,
    [timeline.subtitle_track, selectedShotId]
  );

  const primaryMusic = timeline.music_track[0] ?? null;

  const toggleMuteGuard = () => {
    setTimeline((prev) => {
      const nextEnforced = !prev.mute_enforced;
      return {
        ...prev,
        mute_enforced: nextEnforced,
        original_audio_decibel: nextEnforced
          ? Math.min(-60, prev.original_audio_decibel || -60)
          : -18,
      };
    });
    setDirty(true);
  };

  const updateMusicGain = (gainDb: number) => {
    setTimeline((prev) => ({
      ...prev,
      music_track:
        prev.music_track.length > 0
          ? prev.music_track.map((clip, idx) =>
              idx === 0 ? { ...clip, gain_db: gainDb } : clip
            )
          : [
              {
                id: 'bgm_main',
                label: 'Minimalist_Studio_Beat_118BPM.wav',
                start_sec: 0,
                duration_sec: totalDurationSec,
                gain_db: gainDb,
                bpm: 118,
                ducking_enabled: true,
              },
            ],
    }));
    setDirty(true);
  };

  const updateActiveSubtitleText = (text: string) => {
    if (!activeSubtitle) return;
    setTimeline((prev) => ({
      ...prev,
      subtitle_track: prev.subtitle_track.map((clip) =>
        clip.id === activeSubtitle.id ? { ...clip, text } : clip
      ),
    }));
    setDirty(true);
  };

  const updateActiveVoiceoverText = (text: string) => {
    if (!activeVoiceover) return;
    setTimeline((prev) => ({
      ...prev,
      voiceover_track: prev.voiceover_track.map((clip) =>
        clip.id === activeVoiceover.id ? { ...clip, text } : clip
      ),
    }));
    setDirty(true);
  };

  const handleSaveTimeline = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const enforcedDb = timeline.mute_enforced
        ? Math.min(-60, Number(timeline.original_audio_decibel) || -60)
        : Number(timeline.original_audio_decibel) || -18;
      const res = await saveVideoStoryboardTimeline(skuId, {
        ...timeline,
        original_audio_decibel: enforcedDb,
      });
      setTimeline(res.timeline);
      setDirty(false);
      onTimelineSaved?.(res.timeline, res.storyboard);
      onNotice?.({
        type: 'info',
        text: `时间线已保存（原声 ${res.timeline.original_audio_decibel}dB）`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '保存时间线失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="video-timeline-dock"
      aria-label="4 轨音画时间线"
      className="overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)]"
    >
      {/* Top Minimal Ruler & Actions Row */}
      <div className="overflow-x-auto">
        <div className="min-w-[660px]">
          <div className="grid grid-cols-[128px_1fr_auto] items-center border-b border-[var(--ef-border)] bg-[var(--ef-surface)]">
            <div className="flex h-9 items-center border-r border-[var(--ef-border)] px-3 font-mono-tabular text-[11px] font-medium text-[var(--ef-ink)]">
              {formatTimecode(clampedPlayhead)}
            </div>
            <div
              role="slider"
              tabIndex={0}
              aria-label="时间轴播放头位置"
              aria-valuemin={0}
              aria-valuemax={totalDurationSec}
              aria-valuenow={Number(clampedPlayhead.toFixed(1))}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                if (rect.width <= 0) return;
                const ratio = Math.min(
                  1,
                  Math.max(0, (event.clientX - rect.left) / rect.width)
                );
                setPlayheadSec(Number((ratio * totalDurationSec).toFixed(1)));
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight') {
                  setPlayheadSec((v) => Math.min(totalDurationSec, v + 1));
                } else if (event.key === 'ArrowLeft') {
                  setPlayheadSec((v) => Math.max(0, v - 1));
                }
              }}
              className="relative flex h-9 cursor-pointer items-center justify-between px-3 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]"
            >
              {rulerTicks.map((tick) => (
                <span key={tick}>{formatTick(tick)}</span>
              ))}
              <span
                aria-hidden="true"
                style={{ left: `${playheadPct}%` }}
                className="pointer-events-none absolute -bottom-[3px] z-20 h-2 w-2 -translate-x-1/2 rounded-full bg-[var(--ef-ink)]"
              />
            </div>
            <div className="flex h-9 items-center gap-1.5 border-l border-[var(--ef-border)] px-2.5">
              <button
                type="button"
                aria-expanded={inspectorOpen}
                onClick={() => setInspectorOpen((v) => !v)}
                className={`inline-flex h-6 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                  inspectorOpen
                    ? 'border-[var(--ef-ink)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                    : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]'
                }`}
              >
                <SlidersHorizontal className="h-3 w-3" />
                调音
              </button>
              <button
                type="button"
                data-testid="save-timeline-btn"
                disabled={saving}
                onClick={() => void handleSaveTimeline()}
                className={`inline-flex h-6 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                  dirty
                    ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]'
                    : 'border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]'
                }`}
              >
                {saving ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Save className="h-3 w-3" />
                )}
                保存
              </button>
            </div>
          </div>

          {/* 4 Monochrome Tracks */}
          <div className="relative divide-y divide-[var(--ef-border)]">
            {/* Playhead Hairline */}
            <div className="pointer-events-none absolute inset-y-0 left-[128px] right-0 z-10">
              <div
                style={{ left: `${playheadPct}%` }}
                className="absolute inset-y-0 w-[1.5px] -translate-x-1/2 bg-[var(--ef-ink)]"
              />
            </div>

            {/* V1 Video Track + Quiet Monochrome -60dB Toggle Pill */}
            <div className="grid grid-cols-[128px_1fr] items-center">
              <div className="flex h-12 items-center justify-between border-r border-[var(--ef-border)] px-3">
                <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  V1 视频
                </span>
                <button
                  type="button"
                  data-testid="timeline-mute-guard-badge"
                  aria-pressed={timeline.mute_enforced}
                  onClick={toggleMuteGuard}
                  title={
                    timeline.mute_enforced
                      ? '原声静音保护已开启（-60dB 强制衰减）'
                      : '原声静音保护已关闭'
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: timeline.mute_enforced
                        ? '#DC2626'
                        : 'var(--ef-ink-muted)',
                    }}
                  />
                  {timeline.mute_enforced
                    ? `${Math.min(-60, timeline.original_audio_decibel)}dB`
                    : `${timeline.original_audio_decibel}dB`}
                </button>
              </div>
              <div className="relative h-12 px-2 py-1.5">
                {timeline.video_track.map((clip) => {
                  const leftPct = (clip.start_sec / totalDurationSec) * 100;
                  const widthPct = Math.max(
                    8,
                    (clip.duration_sec / totalDurationSec) * 100
                  );
                  const isSelected = selectedShotId === clip.shot_id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => {
                        setSelectedShotId(clip.shot_id);
                        setPlayheadSec(clip.start_sec);
                      }}
                      style={{
                        left: `${leftPct}%`,
                        width: `calc(${widthPct}% - 4px)`,
                      }}
                      className={`absolute top-1.5 flex h-9 items-center overflow-hidden rounded-lg border px-2.5 text-left font-mono-tabular text-[11px] transition-colors ${
                        isSelected
                          ? 'border-[var(--ef-ink)] bg-[var(--ef-surface-subtle)] font-medium text-[var(--ef-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      <span className="truncate">{clip.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* A1 Voiceover Track */}
            <div className="grid grid-cols-[128px_1fr] items-center">
              <div className="flex h-11 items-center justify-between border-r border-[var(--ef-border)] px-3">
                <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  A1 配音
                </span>
                <AudioLines className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
              </div>
              <div className="relative h-11 px-2 py-1.5">
                {timeline.voiceover_track.map((clip) => {
                  const leftPct = (clip.start_sec / totalDurationSec) * 100;
                  const widthPct = Math.max(
                    8,
                    (clip.duration_sec / totalDurationSec) * 100
                  );
                  const isSelected = selectedShotId === clip.shot_id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => {
                        setSelectedShotId(clip.shot_id);
                        setPlayheadSec(clip.start_sec);
                        setInspectorOpen(true);
                      }}
                      style={{
                        left: `${leftPct}%`,
                        width: `calc(${widthPct}% - 4px)`,
                      }}
                      className={`absolute top-1.5 flex h-8 items-center gap-2 overflow-hidden rounded-lg border px-2.5 text-left text-[11px] transition-colors ${
                        isSelected
                          ? 'border-[var(--ef-ink)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      <AudioLines className="h-3 w-3 shrink-0 opacity-70" />
                      <span className="truncate">{clip.text}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* A2 BGM Ducking Track */}
            <div className="grid grid-cols-[128px_1fr] items-center">
              <div className="flex h-11 items-center justify-between border-r border-[var(--ef-border)] px-3">
                <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  A2 配乐
                </span>
                <Music className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
              </div>
              <div className="relative h-11 px-2 py-1.5">
                {(timeline.music_track.length > 0
                  ? timeline.music_track
                  : [
                      {
                        id: 'bgm_fallback',
                        label: 'Minimalist_Studio_Beat_118BPM.wav',
                        start_sec: 0,
                        duration_sec: totalDurationSec,
                        gain_db: -14,
                      },
                    ]
                ).map((clip) => (
                  <button
                    key={clip.id}
                    type="button"
                    onClick={() => setInspectorOpen((v) => !v)}
                    className="flex h-8 w-full items-center justify-between rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 text-left font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)]"
                  >
                    <span className="truncate">{clip.label}</span>
                    <span className="shrink-0 text-[10px] text-[var(--ef-ink-muted)]">
                      {clip.gain_db}dB
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* T1 Subtitle Safe-Zone Track */}
            <div className="grid grid-cols-[128px_1fr] items-center">
              <div className="flex h-11 items-center justify-between border-r border-[var(--ef-border)] px-3">
                <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  T1 字幕
                </span>
                <Subtitles className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
              </div>
              <div className="relative h-11 px-2 py-1.5">
                {timeline.subtitle_track.map((clip) => {
                  const leftPct = (clip.start_sec / totalDurationSec) * 100;
                  const widthPct = Math.max(
                    8,
                    (clip.duration_sec / totalDurationSec) * 100
                  );
                  const isSelected = selectedShotId === clip.shot_id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => {
                        setSelectedShotId(clip.shot_id);
                        setPlayheadSec(clip.start_sec);
                        setInspectorOpen(true);
                      }}
                      style={{
                        left: `${leftPct}%`,
                        width: `calc(${widthPct}% - 4px)`,
                      }}
                      className={`absolute top-1.5 flex h-8 items-center justify-between gap-2 overflow-hidden rounded-lg border px-2.5 text-left text-[11px] transition-colors ${
                        isSelected
                          ? 'border-[var(--ef-ink)] bg-[var(--ef-surface)] text-[var(--ef-ink)]'
                          : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)]'
                      }`}
                    >
                      <span className="truncate">{clip.text}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible Minimal Inline Clip Editor (Hidden by Default for Gallery Serenity) */}
      {inspectorOpen && (
        <div className="grid grid-cols-1 gap-2.5 border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 md:grid-cols-12">
          <div className="md:col-span-4">
            <label
              htmlFor={`tl-vo-${skuId}`}
              className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
            >
              A1 配音
            </label>
            <input
              id={`tl-vo-${skuId}`}
              type="text"
              value={activeVoiceover?.text || ''}
              onChange={(e) => updateActiveVoiceoverText(e.target.value)}
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            />
          </div>
          <div className="md:col-span-4">
            <label
              htmlFor={`tl-sub-${skuId}`}
              className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
            >
              T1 字幕
            </label>
            <input
              id={`tl-sub-${skuId}`}
              type="text"
              value={activeSubtitle?.text || ''}
              onChange={(e) => updateActiveSubtitleText(e.target.value)}
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            />
          </div>
          <div className="md:col-span-2">
            <label
              htmlFor={`tl-bgm-${skuId}`}
              className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
            >
              A2 闪避 (dB)
            </label>
            <input
              id={`tl-bgm-${skuId}`}
              type="number"
              min={-36}
              max={0}
              step={2}
              value={primaryMusic?.gain_db ?? -14}
              onChange={(e) => updateMusicGain(Number(e.target.value) || -14)}
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            />
          </div>
          <div className="flex items-end gap-1.5 md:col-span-2">
            <div className="min-w-0 flex-1">
              <label
                htmlFor={`tl-safe-${skuId}`}
                className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
              >
                安全区
              </label>
              <select
                id={`tl-safe-${skuId}`}
                value={timeline.subtitle_safe_zone}
                onChange={(e) => {
                  const nextZone = e.target.value;
                  setTimeline((prev) => ({
                    ...prev,
                    subtitle_safe_zone: nextZone,
                    subtitle_track: prev.subtitle_track.map((clip) => ({
                      ...clip,
                      safe_zone: nextZone,
                    })),
                  }));
                  setDirty(true);
                }}
                className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                {SUBTITLE_SAFE_ZONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              aria-label="收起调音面板"
              onClick={() => setInspectorOpen(false)}
              className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
