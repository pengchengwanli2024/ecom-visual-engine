import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Film,
  Image as ImageIcon,
  Loader2,
  Scissors,
  Sparkles,
} from 'lucide-react';
import { extractVideoFrames, setVideoFallbackFrame } from '../../api/creative';
import type {
  ExtractedFrameItem,
  FrameDeconstructResult,
  SkuProject,
  VideoBreakdownResult,
} from '../../types/workbench';
import { SafeImage } from '../SafeImage';
import { Badge, Button, Input, SurfaceCard } from '../ui';

export interface FrameDeconstructPanelProps {
  sku: SkuProject;
  initialSourceRef?: string;
  initialResult?: FrameDeconstructResult | null;
  existingBreakdown?: VideoBreakdownResult | null;
  candidateVideoUrls?: string[];
  onExtracted?: (result: FrameDeconstructResult) => void;
  onFallbackFrameSaved?: (frameUrl: string, artifactId?: string | null) => void;
  onNotice?: (notice: { type: 'info' | 'error'; text: string }) => void;
}

export function FrameDeconstructPanel({
  sku,
  initialSourceRef = '',
  initialResult = null,
  existingBreakdown = null,
  candidateVideoUrls = [],
  onExtracted,
  onFallbackFrameSaved,
  onNotice,
}: FrameDeconstructPanelProps) {
  const [sourceRef, setSourceRef] = useState<string>(
    initialResult?.source_ref || initialSourceRef || candidateVideoUrls[0] || ''
  );
  const [mode, setMode] = useState<'uniform' | 'scene'>('uniform');
  const [maxFrames, setMaxFrames] = useState<number>(6);
  const [extracting, setExtracting] = useState(false);
  const [holdReason, setHoldReason] = useState<string | null>(null);
  const [result, setResult] = useState<FrameDeconstructResult | null>(initialResult);
  const [savingFrameUrl, setSavingFrameUrl] = useState<string | null>(null);
  const [savedFallbackUrl, setSavedFallbackUrl] = useState<string | null>(null);

  useEffect(() => {
    if (initialResult) {
      setResult(initialResult);
      if (initialResult.source_ref) {
        setSourceRef(initialResult.source_ref);
      }
    }
  }, [initialResult]);

  const activeBreakdown = result?.breakdown ?? existingBreakdown;
  const frames: ExtractedFrameItem[] = useMemo(
    () => (Array.isArray(result?.frames) ? result.frames : []),
    [result]
  );

  const handleExtract = async () => {
    const trimmed = sourceRef.trim();
    if (!trimmed) {
      onNotice?.({ type: 'error', text: '请输入视频路径或链接（/media/... 或 URL）' });
      return;
    }
    if (extracting) return;
    setExtracting(true);
    setHoldReason(null);
    try {
      const res = await extractVideoFrames(sku.id, {
        source_ref: trimmed,
        mode,
        max_frames: Math.max(1, Math.min(12, maxFrames)),
      });
      setResult(res);
      onExtracted?.(res);
      onNotice?.({
        type: 'info',
        text: `已抽取 ${res.frames.length} 帧并完成 4 轴拉片拆解`,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : '逐帧拉片抽帧失败';
      if (msg.includes('ffmpeg') || msg.includes('HOLD')) {
        setHoldReason(msg);
      }
      onNotice?.({ type: 'error', text: msg });
    } finally {
      setExtracting(false);
    }
  };

  const handleSetFallback = async (frame: ExtractedFrameItem) => {
    if (savingFrameUrl) return;
    setSavingFrameUrl(frame.url);
    try {
      const res = await setVideoFallbackFrame(sku.id, {
        frame_url: frame.url,
        label: `${sku.sku_code} 同源封面 @ ${frame.timestamp_sec}s`,
      });
      setSavedFallbackUrl(res.artifact.url || frame.url);
      onFallbackFrameSaved?.(res.artifact.url || frame.url, res.artifact.id);
      onNotice?.({
        type: 'info',
        text: `已将 ${frame.timestamp_sec}s 帧设为 SKU 同源封面`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '设为同源封面失败',
      });
    } finally {
      setSavingFrameUrl(null);
    }
  };

  return (
    <SurfaceCard
      data-testid="frame-deconstruct-panel"
      padding="md"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-[var(--ef-ink)]" />
          <span className="text-xs font-semibold text-[var(--ef-ink)]">
            逐帧拉片（真实抽帧 &amp; 同源封面）
          </span>
          <Badge mono variant="neutral">
            ≤ 12 帧
          </Badge>
        </div>
        {result?.duration_sec !== undefined && (
          <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
            时长 {result.duration_sec.toFixed(1)}s · {frames.length} 帧
          </span>
        )}
      </div>

      {/* Controls */}
      <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
        <div className="md:col-span-6">
          <Input
            aria-label="抽帧视频地址"
            data-testid="frame-deconstruct-source-input"
            inputSize="sm"
            value={sourceRef}
            onChange={(e) => setSourceRef(e.target.value)}
            placeholder="/media/... 或公网 MP4/WebM 地址"
          />
        </div>
        <div className="md:col-span-2">
          <select
            aria-label="抽帧模式"
            value={mode}
            onChange={(e) =>
              setMode(e.target.value === 'scene' ? 'scene' : 'uniform')
            }
            className="h-8 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
          >
            <option value="uniform">均匀抽帧</option>
            <option value="scene">场景切换</option>
          </select>
        </div>
        <div className="md:col-span-2">
          <select
            aria-label="最大抽帧数"
            value={maxFrames}
            onChange={(e) => setMaxFrames(Number(e.target.value) || 6)}
            className="h-8 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
          >
            {[4, 6, 8, 12].map((count) => (
              <option key={count} value={count}>
                {count} 帧
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-2">
          <Button
            variant="primary"
            size="sm"
            data-testid="extract-frames-btn"
            loading={extracting}
            leftIcon={<Scissors className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void handleExtract()}
            className="w-full"
          >
            真实抽帧
          </Button>
        </div>
      </div>

      {candidateVideoUrls.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-[var(--ef-ink-muted)]">SKU 视频:</span>
          {candidateVideoUrls.slice(0, 4).map((url, idx) => (
            <button
              key={`${url}_${idx}`}
              type="button"
              onClick={() => setSourceRef(url)}
              className="max-w-[200px] truncate rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
            >
              视频 #{idx + 1}
            </button>
          ))}
        </div>
      )}

      {/* Fail-closed HOLD alert when ffmpeg is unavailable */}
      {holdReason && (
        <div
          data-testid="frame-deconstruct-hold-banner"
          className="flex items-center gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)]"
        >
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: '#DC2626' }}
          />
          <span>HOLD · {holdReason}</span>
        </div>
      )}

      {/* Extracted Frames Filmstrip */}
      {frames.length > 0 && (
        <div
          data-testid="extracted-frames-grid"
          className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
        >
          {frames.map((frame) => {
            const isFallback =
              savedFallbackUrl === frame.url ||
              savedFallbackUrl === frame.url.split('?')[0];
            const isSaving = savingFrameUrl === frame.url;
            return (
              <div
                key={`${frame.index}_${frame.sha256 || frame.url}`}
                data-testid={`extracted-frame-${frame.index}`}
                className="flex flex-col overflow-hidden rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]"
              >
                <div className="ef-checkerboard relative aspect-[4/3] w-full overflow-hidden">
                  <SafeImage
                    src={frame.url}
                    alt={`抽帧 ${frame.index + 1}`}
                    className="h-full w-full object-contain"
                  />
                  <span
                    data-photo-scrim="true"
                    className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono-tabular text-[9px] font-medium text-white"
                  >
                    {frame.timestamp_sec.toFixed(2)}s
                  </span>
                </div>
                <div className="flex flex-1 flex-col gap-1.5 p-2">
                  <div className="truncate text-[10px] font-medium text-[var(--ef-ink)]">
                    {frame.beat_label || `帧 #${frame.index + 1}`}
                  </div>
                  <div className="truncate font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                    {frame.camera_hint || `${frame.width ?? 0}×${frame.height ?? 0}`}
                  </div>
                  <button
                    type="button"
                    data-testid={`set-fallback-frame-btn-${frame.index}`}
                    disabled={Boolean(savingFrameUrl)}
                    onClick={() => void handleSetFallback(frame)}
                    className={`mt-auto inline-flex h-6 items-center justify-center gap-1 rounded-lg border px-2 text-[10px] font-medium transition-colors disabled:opacity-50 ${
                      isFallback
                        ? 'border-[var(--ef-ink)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]'
                    }`}
                  >
                    {isSaving ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : isFallback ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <ImageIcon className="h-3 w-3" />
                    )}
                    {isFallback ? '已设封面' : '设为同源封面'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 4-Axis Structured Breakdown */}
      {activeBreakdown && (
        <div className="grid grid-cols-1 gap-2.5 pt-1 md:grid-cols-4">
          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
            <div className="mb-1.5 flex items-center gap-1 font-mono-tabular text-[10px] font-semibold text-[var(--ef-ink)]">
              <Sparkles className="h-3 w-3" />
              叙事节拍 ({activeBreakdown.narrative_beats.length})
            </div>
            <div className="space-y-1">
              {activeBreakdown.narrative_beats.map((b) => (
                <div
                  key={b.index}
                  className="truncate text-[10px] text-[var(--ef-ink-secondary)]"
                >
                  {b.start_sec}–{b.end_sec}s · {b.beat_title}
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
            <div className="mb-1.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-ink)]">
              运镜轨迹 ({activeBreakdown.camera_choreography.length})
            </div>
            <div className="space-y-1">
              {activeBreakdown.camera_choreography.map((c) => (
                <div
                  key={c.beat_index}
                  className="truncate text-[10px] text-[var(--ef-ink-secondary)]"
                >
                  #{c.beat_index} {c.shot_size} · {c.movement}
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
            <div className="mb-1.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-ink)]">
              动作段 ({activeBreakdown.action_segments.length})
            </div>
            <div className="space-y-1">
              {activeBreakdown.action_segments.map((a) => (
                <div
                  key={a.beat_index}
                  className="truncate text-[10px] text-[var(--ef-ink-secondary)]"
                >
                  #{a.beat_index} {a.subject_action}
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
            <div className="mb-1.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-ink)]">
              音频点 ({activeBreakdown.audio_cues.length})
            </div>
            <div className="space-y-1">
              {activeBreakdown.audio_cues.map((au) => (
                <div
                  key={au.beat_index}
                  className="truncate text-[10px] text-[var(--ef-ink-secondary)]"
                >
                  #{au.beat_index} {au.sfx} ({au.original_audio_decibel}dB)
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </SurfaceCard>
  );
}
