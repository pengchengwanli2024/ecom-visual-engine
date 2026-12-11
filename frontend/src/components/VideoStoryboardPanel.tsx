import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Camera,
  CheckCircle2,
  Clapperboard,
  Clock,
  Film,
  Flame,
  Layers,
  Loader2,
  Lock,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  SunMedium,
  Video,
} from 'lucide-react';
import {
  deduceVideoStoryboardShot,
  fetchVideoStoryboard,
  reshootVideoStoryboardShot,
  saveOrGenerateVideoStoryboard,
} from '../api/creative';
import type {
  BrandPreset,
  SkuProject,
  VideoHookVariant,
  VideoStoryboard,
  VideoStoryboardPlatform,
  VideoStoryboardShot,
} from '../types/workbench';

interface Props {
  sku: SkuProject;
  brand?: BrandPreset | null;
  compact?: boolean;
  onNotice?: (notice: { type: 'info' | 'error'; text: string }) => void;
  onStoryboardChange?: (storyboard: VideoStoryboard) => void;
}

interface CameraPresetOption {
  id: string;
  label: string;
  camera_body: string;
  lens: string;
  lighting_kelvin: number;
}

const PLATFORM_OPTIONS: Array<{
  value: VideoStoryboardPlatform;
  label: string;
  aspect: string;
}> = [
  { value: 'tiktok', label: 'TikTok 9:16', aspect: '9:16' },
  { value: 'reels', label: 'Reels 9:16', aspect: '9:16' },
  { value: 'ozon_video', label: 'Ozon 3:4 视频', aspect: '3:4' },
  { value: 'douyin', label: '抖音 9:16', aspect: '9:16' },
  { value: 'amazon_video', label: 'Amazon 16:9', aspect: '16:9' },
];

const CAMERA_PRESETS: CameraPresetOption[] = [
  {
    id: 'arricam_cooke',
    label: 'Arricam LT + Cooke S4',
    camera_body: 'Arricam LT',
    lens: 'Cooke S4 50mm',
    lighting_kelvin: 5200,
  },
  {
    id: 'venice_macro',
    label: 'Sony Venice + 85mm Macro',
    camera_body: 'Sony Venice 2',
    lens: '85mm f/2.8 Macro',
    lighting_kelvin: 5600,
  },
  {
    id: 'hasselblad_35',
    label: 'Hasselblad + 35mm',
    camera_body: 'Hasselblad X2D',
    lens: '35mm Architectural',
    lighting_kelvin: 4800,
  },
];

const PHASE_META: Record<
  string,
  { label: string; badgeClass: string }
> = {
  hook: {
    label: '钩子',
    badgeClass:
      'border-[#E5A93C]/40 bg-[#E5A93C]/15 text-[#E5A93C]',
  },
  proof: {
    label: '卖点证言',
    badgeClass:
      'border-[#38BDF8]/35 bg-[#38BDF8]/12 text-[#38BDF8]',
  },
  demo: {
    label: '场景演示',
    badgeClass:
      'border-[#22C55E]/35 bg-[#22C55E]/12 text-[#22C55E]',
  },
  bridge: {
    label: '过渡推演',
    badgeClass:
      'border-[#A78BFA]/40 bg-[#A78BFA]/14 text-[#A78BFA]',
  },
  cta: {
    label: '收口 CTA',
    badgeClass:
      'border-[#F59E0B]/40 bg-[#F59E0B]/14 text-[#F59E0B]',
  },
};

function getPhaseMeta(phase: string) {
  return (
    PHASE_META[phase] ?? {
      label: phase || '分镜',
      badgeClass:
        'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]',
    }
  );
}

function resolveCameraPresetId(sb: VideoStoryboard | null): string {
  if (!sb) return CAMERA_PRESETS[0].id;
  const hit = CAMERA_PRESETS.find(
    (p) =>
      p.camera_body.toLowerCase() === (sb.camera_body || '').toLowerCase() ||
      (sb.camera_body || '').toLowerCase().includes(p.camera_body.split(' ')[0].toLowerCase())
  );
  return hit ? hit.id : CAMERA_PRESETS[0].id;
}

export function VideoStoryboardPanel({
  sku,
  brand,
  compact = false,
  onNotice,
  onStoryboardChange,
}: Props) {
  const [storyboard, setStoryboard] = useState<VideoStoryboard | null>(
    sku.video_storyboard ?? null
  );
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [switchingHookId, setSwitchingHookId] = useState<string | null>(null);
  const [deducingKey, setDeducingKey] = useState<string | null>(null);

  // Top bar generation controls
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

  // Hydrate storyboard when active SKU changes
  useEffect(() => {
    const initial = sku.video_storyboard ?? null;
    setStoryboard(initial);
    if (initial) {
      setPlatform(initial.platform || 'tiktok');
      setDurationSec(initial.duration_sec === 30 ? 30 : 15);
      setCameraPresetId(resolveCameraPresetId(initial));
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
        }
      })
      .catch(() => {
        /* keep store fallback silently if offline */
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
      onStoryboardChange?.(res.storyboard);
      onNotice?.({
        type: 'info',
        text: `已为「${sku.sku_code}」生成 ${res.storyboard.shots.length} 镜结构化分镜与 ${res.storyboard.hooks_ab.length} 组 3 秒开头钩子 A/B 方案`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text:
          error instanceof Error ? error.message : '生成短视频剧本分镜失败',
      });
    } finally {
      setGenerating(false);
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
      onStoryboardChange?.(res.storyboard);
      onNotice?.({
        type: 'info',
        text: `已切换至「${hook.label}」，中段核心卖点分镜保持锁定复用`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '切换 3 秒钩子失败',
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
            ? `衔接镜 #${shot.shot_no} 之前的情绪铺垫与主体入画过渡`
            : `衔接镜 #${shot.shot_no} 之后的材质细节承接与自然转场`,
      });
      setStoryboard(res.storyboard);
      onStoryboardChange?.(res.storyboard);
      onNotice?.({
        type: 'info',
        text: `剧情推演完成：已在镜 #${shot.shot_no} ${
          direction === 'before' ? '前' : '后'
        }插入过渡镜 #${res.deduced_shot.shot_no}，其余已锁定分镜不受影响`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '剧情推演补镜失败',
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
    setReshootNote(
      shot.director_note ||
        '增强主体轮廓逆光与材质微距质感，拉慢运镜节奏 20%'
    );
    setReshootCameraBody(shot.camera_body || selectedCameraPreset.camera_body);
    setReshootLens(shot.lens || selectedCameraPreset.lens);
    setReshootKelvin(shot.lighting_kelvin || 5200);
  };

  const handleConfirmReshoot = async (shot: VideoStoryboardShot) => {
    const trimmedNote = reshootNote.trim();
    if (!trimmedNote) {
      onNotice?.({ type: 'error', text: '请输入导演重拍修改指令后再执行单镜重拍' });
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
        text: `单镜重拍完成：仅更新镜 #${res.updated_shot.shot_no}（已重拍 ×${res.updated_shot.reshoot_count}），其余已过审分镜原样保留`,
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

  const displayAssetLocks = useMemo(() => {
    if (storyboard?.asset_locks && storyboard.asset_locks.length > 0) {
      return storyboard.asset_locks;
    }
    const derived: Array<{
      role: string;
      label: string;
      rule: string;
      never_use_for?: string;
    }> = [];
    if (brand) {
      derived.push({
        role: 'brand_vi',
        label: `品牌基因 · ${brand.name}`,
        rule: `${brand.lighting_style || '棚拍柔光'} / ${brand.camera_lens || '50mm'}`,
        never_use_for: brand.negative_prompts || '严禁偏离品牌色板与低质反光',
      });
    }
    (sku.reference_rules || []).slice(0, 3).forEach((rule, idx) => {
      derived.push({
        role: rule.role,
        label: `参考契约 #${idx + 1}`,
        rule: rule.attach_when,
        never_use_for: rule.never_use_for,
      });
    });
    return derived;
  }, [brand, sku.reference_rules, storyboard?.asset_locks]);

  return (
    <div
      data-testid="video-storyboard-panel"
      className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] sm:p-5"
    >
      {/* Header + Controls Top Bar */}
      <div className="flex flex-col gap-3 border-b border-[var(--ef-border)] pb-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]">
                <Clapperboard className="h-3.5 w-3.5" />
              </span>
              <h3 className="text-xs font-semibold text-[var(--ef-ink)] sm:text-sm">
                短视频剧本分镜与 3 秒钩子 A/B 实验室
              </h3>
              <span className="rounded-full border border-[#A78BFA]/35 bg-[#A78BFA]/12 px-2 py-0.5 text-[10px] font-medium text-[#A78BFA]">
                LibTV × TapNow
              </span>
              {storyboard && (
                <span className="rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                  {storyboard.shots.length} 镜 · {totalShotSeconds}s · {storyboard.aspect_ratio || '9:16'}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] text-[var(--ef-ink-muted)]">
              {sku.sku_code} · {sku.product_name} — 锁定商品 DNA 与中段卖点，快速 A/B 测试前 3 秒钩子，并支持任意镜位「剧情推演」补镜与「单镜重拍」局部迭代。
            </p>
          </div>
          {loading && !storyboard && (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ef-ink-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
              加载分镜…
            </span>
          )}
        </div>

        {/* Top Bar Controls */}
        <div className="flex flex-wrap items-end gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
          <div className="min-w-[130px] flex-1">
            <label
              htmlFor={`vsb-platform-${sku.id}`}
              className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
            >
              投放渠道与画幅
            </label>
            <select
              id={`vsb-platform-${sku.id}`}
              aria-label="短视频投放平台"
              value={platform}
              onChange={(e) =>
                setPlatform(e.target.value as VideoStoryboardPlatform)
              }
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
            >
              {PLATFORM_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="shrink-0">
            <span className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]">
              成片时长
            </span>
            <div className="inline-flex rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-0.5">
              {([15, 30] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  aria-pressed={durationSec === sec}
                  onClick={() => setDurationSec(sec)}
                  className={`rounded-md px-2.5 py-1 font-mono-tabular text-xs font-medium transition-colors ${
                    durationSec === sec
                      ? 'bg-[#E5A93C] text-[#111827]'
                      : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>

          <div className="min-w-[180px] flex-[1.3]">
            <label
              htmlFor={`vsb-camera-${sku.id}`}
              className="mb-1 block text-[10px] font-medium text-[var(--ef-ink-muted)]"
            >
              电影机与镜头预设
            </label>
            <select
              id={`vsb-camera-${sku.id}`}
              aria-label="电影机与镜头预设"
              value={cameraPresetId}
              onChange={(e) => setCameraPresetId(e.target.value)}
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
            >
              {CAMERA_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={generating}
            onClick={() => void handleGenerate()}
            data-testid="generate-video-storyboard-btn"
            className="inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 text-xs font-semibold text-[#111827] transition-colors hover:bg-[#EEB854] disabled:opacity-55"
          >
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {generating ? '编排分镜中…' : '生成剧本分镜与 3 组钩子'}
          </button>
        </div>
      </div>

      {/* Asset Continuity Lock Strip */}
      <div
        data-testid="storyboard-asset-locks"
        className="mt-3.5 flex flex-wrap items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2"
      >
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ef-ink)]">
          <Lock className="h-3.5 w-3.5 text-[#22C55E]" />
          主体与品牌一致性锁 ({displayAssetLocks.length})
        </span>
        {displayAssetLocks.length === 0 ? (
          <span className="text-[11px] text-[var(--ef-ink-muted)]">
            未检测到参考规则契约；建议先在上方「参考规则板」保存主体锁真规则以防镜头变形。
          </span>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {displayAssetLocks.map((lock, idx) => (
              <span
                key={`${lock.role || 'lock'}_${idx}`}
                title={
                  lock.never_use_for
                    ? `${lock.rule} ｜ 严禁：${lock.never_use_for}`
                    : lock.rule
                }
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-[#22C55E]/30 bg-[var(--ef-surface)] px-2.5 py-0.5 text-[10px] text-[var(--ef-ink-secondary)]"
              >
                <ShieldCheck className="h-3 w-3 shrink-0 text-[#22C55E]" />
                <span className="font-semibold text-[var(--ef-ink)]">
                  {lock.label}
                </span>
                <span className="truncate max-w-[200px] text-[var(--ef-ink-muted)]">
                  · {lock.rule}
                </span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Empty State */}
      {!storyboard ? (
        <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-6 py-8 text-center">
          <Video className="h-7 w-7 text-[#E5A93C]" />
          <p className="mt-2.5 text-xs font-semibold text-[var(--ef-ink)]">
            尚未生成「{sku.product_name}」的短视频分镜脚本
          </p>
          <p className="mt-1 max-w-md text-[11px] leading-relaxed text-[var(--ef-ink-muted)]">
            点击上方「生成剧本分镜与 3 组钩子」，系统将结合核心卖点、品牌光学基因与参考规则板，自动产出 3 组前 3 秒 A/B 钩子与结构化镜位表。
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          {/* Section 1: TapNow 3-Second Hook A/B Lab */}
          <div>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Flame className="h-3.5 w-3.5 text-[#E5A93C]" />
                <h4 className="text-xs font-semibold text-[var(--ef-ink)]">
                  3 秒开头钩子 A/B 实验室（TapNow）
                </h4>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#22C55E]/30 bg-[#22C55E]/10 px-2 py-0.5 text-[10px] font-medium text-[#22C55E]">
                <Layers className="h-3 w-3" />
                锁定中段卖点复用 · 仅替换 0-3s 破冰镜头
              </span>
            </div>

            <div
              data-testid="hook-ab-grid"
              className={`grid grid-cols-1 gap-3 ${
                compact ? '' : 'md:grid-cols-3'
              }`}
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
                    className={`flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all ${
                      isActive
                        ? 'border-[#E5A93C] bg-[var(--ef-accent-tint)] shadow-[var(--ef-shadow-sm)]'
                        : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] hover:border-[#E5A93C]/60'
                    }`}
                  >
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md font-mono-tabular text-[11px] font-bold ${
                              isActive
                                ? 'bg-[#E5A93C] text-[#111827]'
                                : 'bg-[var(--ef-surface)] text-[var(--ef-ink)] border border-[var(--ef-border-strong)]'
                            }`}
                          >
                            {variantLetter}
                          </span>
                          <span className="text-xs font-semibold text-[var(--ef-ink)]">
                            {hook.label}
                          </span>
                        </div>
                        {hook.expected_ctr_lift && (
                          <span className="rounded-full border border-[#22C55E]/35 bg-[#22C55E]/12 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-[#22C55E]">
                            {hook.expected_ctr_lift}
                          </span>
                        )}
                      </div>

                      <div className="mt-2 space-y-1.5 text-[11px] leading-relaxed">
                        <p className="text-[var(--ef-ink-secondary)]">
                          <span className="font-semibold text-[var(--ef-ink)]">
                            0-{hook.duration_sec || 3}s 画面：
                          </span>
                          {hook.opening_visual}
                        </p>
                        <p className="text-[var(--ef-ink-secondary)]">
                          <span className="font-semibold text-[var(--ef-ink)]">
                            口播：
                          </span>
                          {hook.voiceover}
                        </p>
                        <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] text-[var(--ef-ink)]">
                          <span className="mr-1 font-semibold text-[var(--ef-accent)]">
                            花字：
                          </span>
                          {hook.on_screen_text}
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-between border-t border-[var(--ef-border)] pt-2 text-[10px]">
                      <span className="text-[var(--ef-ink-muted)]">
                        {hook.reuse_middle_shots !== false
                          ? '✓ 锁定中段卖点复用'
                          : '独立全片叙事'}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          isActive
                            ? 'text-[var(--ef-accent)]'
                            : 'text-[var(--ef-ink-muted)]'
                        }`}
                      >
                        {isSwitching ? (
                          <>
                            <Loader2 className="h-3 w-3 animate-spin" />
                            切换中…
                          </>
                        ) : isActive ? (
                          <>
                            <CheckCircle2 className="h-3 w-3" />
                            当前启用
                          </>
                        ) : (
                          '切换此钩子'
                        )}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Section 2: LibTV Structured Shot Table + Plot Deduction + Single-Shot Re-Shoot */}
          <div>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Film className="h-3.5 w-3.5 text-[#A78BFA]" />
                <h4 className="text-xs font-semibold text-[var(--ef-ink)]">
                  结构化分镜表 · 剧情推演与单镜重拍（LibTV）
                </h4>
              </div>
              <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                共 {storyboard.shots.length} 镜 · 总计 {totalShotSeconds}s · {storyboard.camera_body} / {storyboard.lens}
              </span>
            </div>

            <div data-testid="storyboard-shots-list" className="space-y-3">
              {storyboard.shots.map((shot) => {
                const phaseMeta = getPhaseMeta(shot.phase);
                const isBeforeLoading = deducingKey === `${shot.id}:before`;
                const isAfterLoading = deducingKey === `${shot.id}:after`;
                const isReshootOpen = reshootOpenId === shot.id;
                const isReshooting = reshootingId === shot.id;

                return (
                  <article
                    key={shot.id}
                    data-testid={`storyboard-shot-${shot.id}`}
                    className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-3.5 transition-colors hover:border-[#E5A93C]/50"
                  >
                    {/* Shot Header Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center rounded-md bg-[var(--ef-surface)] border border-[var(--ef-border-strong)] px-2 py-0.5 font-mono-tabular text-xs font-bold text-[var(--ef-ink)]">
                          #{String(shot.shot_no).padStart(2, '0')}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${phaseMeta.badgeClass}`}
                        >
                          {phaseMeta.label}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                          <Clock className="h-2.5 w-2.5 text-[var(--ef-ink-muted)]" />
                          {shot.duration_sec}s
                        </span>
                        <span className="rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ef-ink)]">
                          {shot.shot_size} · {shot.camera_movement}
                        </span>
                        {shot.status === 'deduced' && (
                          <span className="rounded-full border border-[#A78BFA]/45 bg-[#A78BFA]/15 px-2 py-0.5 text-[10px] font-semibold text-[#A78BFA]">
                            剧情推演
                          </span>
                        )}
                        {shot.reshoot_count > 0 && (
                          <span
                            data-testid={`shot-reshoot-badge-${shot.id}`}
                            className="rounded-full border border-[#22C55E]/40 bg-[#22C55E]/15 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-[#22C55E]"
                          >
                            已重拍 ×{shot.reshoot_count}
                          </span>
                        )}
                      </div>

                      {/* LibTV Actions: Plot Deduction (Before / After) + Single-Shot Re-Shoot */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                          onClick={() => void handleDeduce(shot, 'before')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:border-[#A78BFA] hover:text-[var(--ef-ink)] disabled:opacity-50"
                          title="在当前分镜之前推演插入连续过渡镜"
                        >
                          {isBeforeLoading ? (
                            <Loader2 className="h-3 w-3 animate-spin text-[#A78BFA]" />
                          ) : (
                            <ArrowLeftToLine className="h-3 w-3 text-[#A78BFA]" />
                          )}
                          向前推演
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                          onClick={() => void handleDeduce(shot, 'after')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:border-[#A78BFA] hover:text-[var(--ef-ink)] disabled:opacity-50"
                          title="在当前分镜之后推演插入连续过渡镜"
                        >
                          {isAfterLoading ? (
                            <Loader2 className="h-3 w-3 animate-spin text-[#A78BFA]" />
                          ) : (
                            <ArrowRightToLine className="h-3 w-3 text-[#A78BFA]" />
                          )}
                          向后推演
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(deducingKey) || Boolean(reshootingId)}
                          onClick={() => openReshootEditor(shot)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10px] font-semibold transition-colors disabled:opacity-50 ${
                            isReshootOpen
                              ? 'border-[#E5A93C] bg-[#E5A93C] text-[#111827]'
                              : 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)] hover:bg-[#E5A93C]/22'
                          }`}
                        >
                          <RefreshCw className="h-3 w-3" />
                          单镜重拍
                        </button>
                      </div>
                    </div>

                    {/* Optical Badges Strip */}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 font-mono-tabular text-[var(--ef-ink-secondary)]">
                        <Camera className="h-2.5 w-2.5 text-[#E5A93C]" />
                        {shot.camera_body} · {shot.lens}
                        {shot.aperture ? ` · ${shot.aperture}` : ''}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 font-mono-tabular text-[var(--ef-ink-secondary)]">
                        <SunMedium className="h-2.5 w-2.5 text-[#F59E0B]" />
                        {shot.lighting_kelvin}K
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 text-[var(--ef-ink-muted)]">
                        字幕安全区：{shot.subtitle_safe_zone}
                      </span>
                    </div>

                    {/* Visual Prompt + Voiceover Body */}
                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-12">
                      <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5 sm:col-span-7">
                        <div className="mb-1 text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                          镜头画面与光影提示词（Visual Prompt）
                        </div>
                        <p className="text-[11px] leading-relaxed text-[var(--ef-ink)]">
                          {shot.visual_prompt}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5 sm:col-span-5">
                        <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                          <MessageSquareText className="h-3 w-3 text-[#38BDF8]" />
                          口播旁白（Voiceover）
                        </div>
                        <p className="text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                          {shot.voiceover}
                        </p>
                        {shot.director_note && (
                          <div className="mt-1.5 border-t border-[var(--ef-border)] pt-1.5 text-[10px] text-[var(--ef-accent)]">
                            导演备注：{shot.director_note}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Inline Expandable Single-Shot Re-Shoot Director Note Panel */}
                    {isReshootOpen && (
                      <div
                        data-testid={`reshoot-editor-${shot.id}`}
                        className="mt-3 rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-surface)] p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-[var(--ef-ink)]">
                            单镜重拍 · 镜 #{String(shot.shot_no).padStart(2, '0')}（不改动其余已过审镜头）
                          </span>
                          <button
                            type="button"
                            onClick={() => setReshootOpenId(null)}
                            className="text-[10px] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                          >
                            收起
                          </button>
                        </div>

                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <div>
                            <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                              机身（Camera Body）
                            </label>
                            <input
                              type="text"
                              value={reshootCameraBody}
                              onChange={(e) => setReshootCameraBody(e.target.value)}
                              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                              镜头（Lens）
                            </label>
                            <input
                              type="text"
                              value={reshootLens}
                              onChange={(e) => setReshootLens(e.target.value)}
                              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                              色温（Kelvin）
                            </label>
                            <input
                              type="number"
                              min={2400}
                              max={9000}
                              step={200}
                              value={reshootKelvin}
                              onChange={(e) =>
                                setReshootKelvin(Number(e.target.value) || 5200)
                              }
                              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="mt-2">
                          <label
                            htmlFor={`reshoot-note-${shot.id}`}
                            className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]"
                          >
                            导演重拍修改指令
                          </label>
                          <textarea
                            id={`reshoot-note-${shot.id}`}
                            rows={2}
                            value={reshootNote}
                            onChange={(e) => setReshootNote(e.target.value)}
                            placeholder="例如：改为低角度特写，加入水雾蒸汽与 3200K 暖色轮廓光..."
                            className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:border-[#E5A93C] focus:outline-none"
                          />
                        </div>

                        <div className="mt-2.5 flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setReshootOpenId(null)}
                            className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={isReshooting}
                            onClick={() => void handleConfirmReshoot(shot)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#E5A93C] px-3 py-1 text-[11px] font-semibold text-[#111827] hover:bg-[#EEB854] disabled:opacity-55"
                          >
                            {isReshooting ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            {isReshooting ? '重拍更新中…' : '确认单镜重拍'}
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
