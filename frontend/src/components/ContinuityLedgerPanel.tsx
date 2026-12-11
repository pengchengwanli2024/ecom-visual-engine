import { useEffect, useMemo, useState } from 'react';
import {
  Grid2X2,
  Image as ImageIcon,
  Loader2,
  Lock,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import {
  checkCharacterTurnaroundCompliance,
  fetchContinuityLedger,
  generateSceneTwinView2,
  saveContinuityLedger,
  sliceGridImage,
} from '../api/creative';
import type {
  BrandPreset,
  ContinuityCharacterAsset,
  ContinuityLedger,
  ContinuitySceneTwin,
  SkuProject,
} from '../types/workbench';
import { SafeImage } from './SafeImage';

interface ContinuityLedgerPanelProps {
  sku: SkuProject;
  brand?: BrandPreset | null;
  compact?: boolean;
  onLedgerChange?: (ledger: ContinuityLedger) => void;
  onNotice?: (notice: { type: 'info' | 'error'; text: string }) => void;
}

type AxisKey = 'character' | 'scene' | 'product' | 'look_dev';

function buildFallbackLedger(
  sku: SkuProject,
  brand?: BrandPreset | null
): ContinuityLedger {
  const sourceUrl = sku.source_images?.[0] || sku.cutout_image_url || '';
  const palette = brand?.color_palette
    ? [
        brand.color_palette.primary,
        brand.color_palette.accent,
        brand.color_palette.bg,
      ].filter(Boolean)
    : ['#111315', '#2563EB', '#F6F7F9'];

  return {
    characters: [
      {
        id: 'char_1',
        name: '手部模特',
        role: 'presenter',
        three_view_urls: sourceUrl ? [sourceUrl] : [],
        micro_features: ['自然哑光手部', '无饰品袖口'],
        wardrobe_lock: '极简纯色针织',
        voice_id: 'voice_warm_neutral_01',
        voice_tone: '克制客观',
      },
    ],
    scene_twins: [
      {
        id: 'scene_1',
        name: '主台面空景',
        view1_url: sourceUrl,
        view2_url: sku.source_images?.[1] || sourceUrl,
        empty_plate_locked: true,
        lighting_notes: brand?.lighting_style || '5200K 北窗柔光',
      },
    ],
    product_lock: {
      primary_ref_token: '@Image1',
      source_url: sourceUrl,
      geometry_notes: `锁定 ${sku.product_name} 外形与比例`,
      anti_text_leak_clause:
        'Strictly lock product logo/text to @Image1 product surface only.',
      anti_text_leak_enforced: true,
    },
    look_dev: {
      lighting: brand?.lighting_style || '5200K 柔光',
      lens: brand?.camera_lens || 'Cooke 50mm',
      palette,
      texture: '哑光金属与石材肌理',
      kelvin: 5200,
    },
  };
}

export function ContinuityLedgerPanel({
  sku,
  brand,
  compact = false,
  onLedgerChange,
  onNotice,
}: ContinuityLedgerPanelProps) {
  const [ledger, setLedger] = useState<ContinuityLedger>(
    () => sku.continuity_ledger ?? buildFallbackLedger(sku, brand)
  );
  const [persisted, setPersisted] = useState<boolean>(
    Boolean(sku.continuity_ledger)
  );
  const [activeAxis, setActiveAxis] = useState<AxisKey | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [generatingView2, setGeneratingView2] = useState(false);
  const [checkingPortrait, setCheckingPortrait] = useState(false);
  const [slicingTurnaround, setSlicingTurnaround] = useState(false);
  const [portraitCheckResult, setPortraitCheckResult] = useState<{
    compliant: boolean;
    issues: string[];
    suggestion?: string;
  } | null>(null);

  useEffect(() => {
    setLedger(sku.continuity_ledger ?? buildFallbackLedger(sku, brand));
    setPersisted(Boolean(sku.continuity_ledger));
    setDirty(false);
    setActiveAxis(null);

    const controller = new AbortController();
    setLoading(true);
    void fetchContinuityLedger(sku.id, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.ledger) {
          setLedger(res.ledger);
          setPersisted(Boolean(res.persisted));
        }
      })
      .catch(() => {
        /* fallback cleanly */
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [sku.id]);

  const lockedAxesCount = useMemo(() => {
    let count = 0;
    if (ledger.characters.length > 0 && ledger.characters[0]?.voice_id) count += 1;
    if (
      ledger.scene_twins.length > 0 &&
      ledger.scene_twins.some((s) => s.empty_plate_locked)
    ) {
      count += 1;
    }
    if (ledger.product_lock.anti_text_leak_enforced) count += 1;
    if (ledger.look_dev.lighting && ledger.look_dev.lens) count += 1;
    return count;
  }, [ledger]);

  const candidateMediaUrls = useMemo(() => {
    const urls = [
      ...(sku.source_images || []),
      ...(sku.cutout_image_url ? [sku.cutout_image_url] : []),
      ...(sku.competitor_images || []),
    ].filter(Boolean);
    return Array.from(new Set(urls));
  }, [sku.source_images, sku.cutout_image_url, sku.competitor_images]);

  const patchLedger = (updater: (prev: ContinuityLedger) => ContinuityLedger) => {
    setLedger((prev) => updater(prev));
    setDirty(true);
  };

  const primaryCharacter: ContinuityCharacterAsset = ledger.characters[0] ?? {
    id: 'char_1',
    name: '手部模特',
    role: 'presenter',
    three_view_urls: [],
    micro_features: [],
    wardrobe_lock: '',
    voice_id: 'voice_warm_neutral_01',
    voice_tone: '',
  };

  const primaryScene: ContinuitySceneTwin = ledger.scene_twins[0] ?? {
    id: 'scene_1',
    name: '主台面空景',
    view1_url: '',
    view2_url: '',
    empty_plate_locked: true,
    lighting_notes: '',
  };

  const patchPrimaryCharacter = (patch: Partial<ContinuityCharacterAsset>) => {
    patchLedger((prev) => ({
      ...prev,
      characters: [{ ...primaryCharacter, ...patch }, ...prev.characters.slice(1)],
    }));
  };

  const patchPrimaryScene = (patch: Partial<ContinuitySceneTwin>) => {
    patchLedger((prev) => ({
      ...prev,
      scene_twins: [{ ...primaryScene, ...patch }, ...prev.scene_twins.slice(1)],
    }));
  };

  const handleAddSceneTwin = () => {
    if (ledger.scene_twins.length >= 6) return;
    const idx = ledger.scene_twins.length + 1;
    patchLedger((prev) => ({
      ...prev,
      scene_twins: [
        ...prev.scene_twins,
        {
          id: `scene_${idx}`,
          name: `机位 #${idx}`,
          view1_url: candidateMediaUrls[0] || '',
          view2_url: candidateMediaUrls[1] || candidateMediaUrls[0] || '',
          empty_plate_locked: true,
          lighting_notes: prev.look_dev.lighting || '5200K 柔光',
        },
      ],
    }));
  };

  const handleGenerateSceneView2 = async () => {
    if (generatingView2) return;
    const v1 = (primaryScene.view1_url || candidateMediaUrls[0] || '').trim();
    if (!v1) {
      onNotice?.({
        type: 'error',
        text: '请先绑定空景视角 1（View1）后再生成互补视角 2',
      });
      return;
    }
    setGeneratingView2(true);
    try {
      const res = await generateSceneTwinView2(sku.id, {
        view1_url: v1,
        camera_angle: 'reverse_45',
      });
      if (res.ledger) {
        setLedger(res.ledger);
        setPersisted(true);
        setDirty(false);
        onLedgerChange?.(res.ledger);
      } else {
        patchPrimaryScene({ view1_url: v1, view2_url: res.view2_url });
      }
      onNotice?.({
        type: 'info',
        text: '已基于 View1 串行生成互补空景视角 2',
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '生成互补视角 2 失败',
      });
    } finally {
      setGeneratingView2(false);
    }
  };

  const handleCheckPortraitCompliance = async () => {
    if (checkingPortrait) return;
    setCheckingPortrait(true);
    try {
      const res = await checkCharacterTurnaroundCompliance(sku.id, {
        character_name: primaryCharacter.name || '原创虚拟模特',
        traits: [
          ...(primaryCharacter.micro_features || []),
          primaryCharacter.wardrobe_lock,
        ]
          .filter(Boolean)
          .join(' '),
        reference_urls: primaryCharacter.three_view_urls,
      });
      setPortraitCheckResult({
        compliant: res.compliant,
        issues: res.issues || [],
        suggestion: res.suggestion,
      });
      onNotice?.({
        type: res.compliant ? 'info' : 'error',
        text: res.compliant
          ? 'Seedance 2.0 肖像合规校验通过'
          : `肖像合规拦截：${(res.issues || []).join('；')}`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '肖像合规校验失败',
      });
    } finally {
      setCheckingPortrait(false);
    }
  };

  const handleSliceTurnaround2x2 = async () => {
    if (slicingTurnaround) return;
    const sheetUrl =
      primaryCharacter.three_view_urls[0] || candidateMediaUrls[0] || '';
    if (!sheetUrl) {
      onNotice?.({ type: 'error', text: '请先选择三视图合图或货源图' });
      return;
    }
    setSlicingTurnaround(true);
    try {
      const res = await sliceGridImage({
        image_url: sheetUrl,
        rows: 2,
        cols: 2,
        auto_trim_borders: true,
        sku_id: sku.id,
        save_to_folder: 'output',
      });
      const urls = res.cells.map((c) => c.url);
      patchPrimaryCharacter({ three_view_urls: urls });
      onNotice?.({
        type: 'info',
        text: `已将 2×2 角色三视图切分为 ${urls.length} 张并填入槽位`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '2×2 三视图切分失败',
      });
    } finally {
      setSlicingTurnaround(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await saveContinuityLedger(sku.id, ledger);
      setLedger(res.ledger);
      setPersisted(true);
      setDirty(false);
      onLedgerChange?.(res.ledger);
      onNotice?.({
        type: 'info',
        text: `连续性锁已保存（${lockedAxesCount}/4）`,
      });
    } catch (error) {
      onNotice?.({
        type: 'error',
        text: error instanceof Error ? error.message : '保存连续性账本失败',
      });
    } finally {
      setSaving(false);
    }
  };

  const charThumb = primaryCharacter.three_view_urls[0] || candidateMediaUrls[0] || '';
  const sceneThumb = primaryScene.view1_url || candidateMediaUrls[0] || '';
  const productThumb = ledger.product_lock.source_url || candidateMediaUrls[0] || '';

  return (
    <section
      data-testid="continuity-ledger-panel"
      aria-label="连续性资产锁"
      className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-[var(--ef-ink)]"
    >
      {/* Minimal Monochrome Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h3 className="text-xs font-semibold text-[var(--ef-ink)]">
            连续性资产锁
          </h3>
          <span
            data-testid="continuity-lock-count"
            className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]"
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor:
                  lockedAxesCount === 4 ? 'var(--ef-verified)' : 'var(--ef-accent)',
              }}
            />
            {lockedAxesCount}/4
          </span>
          {persisted && !dirty && (
            <span className="text-[11px] text-[var(--ef-ink-muted)]">已保存</span>
          )}
          {loading && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-ink-muted)]" />
          )}
        </div>

        <button
          type="button"
          data-testid="save-continuity-ledger-btn"
          disabled={saving}
          onClick={() => void handleSave()}
          className={`inline-flex h-7 items-center gap-1.5 rounded-xl px-3 text-[11px] font-medium transition-colors disabled:opacity-50 ${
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

      {/* Stitch Screen 5 Bottom-Strip Style: 4 Thumbnail-First Compact Cards */}
      <div
        className={`grid grid-cols-1 gap-2.5 ${
          compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-4'
        }`}
      >
        {/* 01 Hand / Character 3-View */}
        <button
          type="button"
          onClick={() =>
            setActiveAxis((prev) => (prev === 'character' ? null : 'character'))
          }
          className={`flex items-center gap-3 rounded-xl border bg-[var(--ef-surface)] p-2.5 text-left transition-colors ${
            activeAxis === 'character'
              ? 'border-[1.5px] border-[var(--ef-ink)]'
              : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
          }`}
        >
          <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-[var(--ef-surface-subtle)]">
            {charThumb ? (
              <SafeImage
                src={charThumb}
                alt="手部模特三视图"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[var(--ef-ink-muted)]">
                <UserCheck className="h-4 w-4" />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
              角色三视图
            </div>
            <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              {primaryCharacter.voice_id || '未设音色'}
            </div>
          </div>
        </button>

        {/* 02 Empty Scene Twins */}
        <button
          type="button"
          onClick={() =>
            setActiveAxis((prev) => (prev === 'scene' ? null : 'scene'))
          }
          className={`flex items-center gap-3 rounded-xl border bg-[var(--ef-surface)] p-2.5 text-left transition-colors ${
            activeAxis === 'scene'
              ? 'border-[1.5px] border-[var(--ef-ink)]'
              : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
          }`}
        >
          <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-[var(--ef-surface-subtle)]">
            {sceneThumb ? (
              <SafeImage
                src={sceneThumb}
                alt="空景双视角"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[var(--ef-ink-muted)]">
                <ImageIcon className="h-4 w-4" />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--ef-ink)]">
              <span className="truncate">空景双视角</span>
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: primaryScene.empty_plate_locked
                    ? 'var(--ef-verified)'
                    : 'var(--ef-ink-muted)',
                }}
              />
            </div>
            <div className="mt-0.5 truncate text-[10px] text-[var(--ef-ink-muted)]">
              {primaryScene.name}
            </div>
          </div>
        </button>

        {/* 03 Product Lock (@Image1 Anti-Text-Leak) */}
        <div
          className={`flex items-center gap-3 rounded-xl border bg-[var(--ef-surface)] p-2.5 transition-colors ${
            activeAxis === 'product'
              ? 'border-[1.5px] border-[var(--ef-ink)]'
              : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
          }`}
        >
          <button
            type="button"
            onClick={() =>
              setActiveAxis((prev) => (prev === 'product' ? null : 'product'))
            }
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-[var(--ef-surface-subtle)]">
              {productThumb ? (
                <SafeImage
                  src={productThumb}
                  alt="单品防串锁"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-[var(--ef-ink-muted)]">
                  <Lock className="h-4 w-4" />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                单品锁 {ledger.product_lock.primary_ref_token || '@Image1'}
              </div>
              <div className="mt-0.5 flex items-center gap-1 text-[10px] text-[var(--ef-ink-muted)]">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor: ledger.product_lock.anti_text_leak_enforced
                      ? 'var(--ef-verified)'
                      : 'var(--ef-blocked)',
                  }}
                />
                {ledger.product_lock.anti_text_leak_enforced ? '已锁定' : '未锁定'}
              </div>
            </div>
          </button>
          <input
            type="checkbox"
            aria-label="开启防文字串染保护"
            data-testid="anti-text-leak-toggle"
            checked={ledger.product_lock.anti_text_leak_enforced}
            onChange={(e) =>
              patchLedger((prev) => ({
                ...prev,
                product_lock: {
                  ...prev.product_lock,
                  anti_text_leak_enforced: e.target.checked,
                },
              }))
            }
            className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--ef-ink)]"
          />
        </div>

        {/* 04 Look-Dev Calibration */}
        <button
          type="button"
          onClick={() =>
            setActiveAxis((prev) => (prev === 'look_dev' ? null : 'look_dev'))
          }
          className={`flex items-center gap-3 rounded-xl border bg-[var(--ef-surface)] p-2.5 text-left transition-colors ${
            activeAxis === 'look_dev'
              ? 'border-[1.5px] border-[var(--ef-ink)]'
              : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
          }`}
        >
          <div className="grid h-11 w-11 shrink-0 grid-cols-2 gap-0.5 overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-1">
            {(ledger.look_dev.palette || ['#111315', '#2563EB', '#F6F7F9', '#525866'])
              .slice(0, 4)
              .map((hex, i) => (
                <span
                  key={`${hex}_${i}`}
                  style={{ backgroundColor: hex }}
                  className="rounded-sm"
                />
              ))}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
              光学定调
            </div>
            <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              {ledger.look_dev.kelvin}K · {ledger.look_dev.lens}
            </div>
          </div>
        </button>
      </div>

      {/* On-Demand Clean Monochrome Inline Axis Editor */}
      {activeAxis && (
        <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3.5">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--ef-ink)]">
              {activeAxis === 'character'
                ? '角色与音色'
                : activeAxis === 'scene'
                  ? '空景双视角'
                  : activeAxis === 'product'
                    ? '单品防串锁'
                    : '光学与材质'}
            </span>
            <button
              type="button"
              aria-label="收起编辑"
              onClick={() => setActiveAxis(null)}
              className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeAxis === 'character' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    角色名
                  </label>
                  <input
                    type="text"
                    aria-label="角色名称"
                    value={primaryCharacter.name}
                    onChange={(e) =>
                      patchPrimaryCharacter({ name: e.target.value })
                    }
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    音色 ID
                  </label>
                  <input
                    type="text"
                    aria-label="角色音色 ID"
                    value={primaryCharacter.voice_id}
                    onChange={(e) =>
                      patchPrimaryCharacter({ voice_id: e.target.value })
                    }
                    placeholder="音色 ID"
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    微特征锁
                  </label>
                  <input
                    type="text"
                    value={(primaryCharacter.micro_features || []).join('，')}
                    onChange={(e) =>
                      patchPrimaryCharacter({
                        micro_features: e.target.value
                          .split(/[,，、]/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="逗号分隔特征"
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    服装 / 调性
                  </label>
                  <input
                    type="text"
                    value={primaryCharacter.wardrobe_lock}
                    onChange={(e) =>
                      patchPrimaryCharacter({ wardrobe_lock: e.target.value })
                    }
                    placeholder="服装 / 调性"
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border)] pt-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="character-turnaround-check-btn"
                    disabled={checkingPortrait}
                    onClick={() => void handleCheckPortraitCompliance()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                  >
                    {checkingPortrait ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-3 w-3" />
                    )}
                    Seedance 2.0 肖像合规预检
                  </button>
                  <button
                    type="button"
                    data-testid="character-turnaround-slice-btn"
                    disabled={slicingTurnaround}
                    onClick={() => void handleSliceTurnaround2x2()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                  >
                    {slicingTurnaround ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Grid2X2 className="h-3 w-3" />
                    )}
                    2×2 三视图切分 ({primaryCharacter.three_view_urls.length})
                  </button>
                </div>

                {portraitCheckResult && (
                  <span
                    data-testid="character-portrait-check-status"
                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ef-ink)]"
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        backgroundColor: portraitCheckResult.compliant
                          ? 'var(--ef-verified)'
                          : 'var(--ef-blocked)',
                      }}
                    />
                    {portraitCheckResult.compliant
                      ? '原创合规 PASS'
                      : portraitCheckResult.issues.join('；')}
                  </span>
                )}
              </div>
            </div>
          )}

          {activeAxis === 'scene' && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    场景名称
                  </label>
                  <input
                    type="text"
                    value={primaryScene.name}
                    onChange={(e) => patchPrimaryScene({ name: e.target.value })}
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                    布光备注
                  </label>
                  <input
                    type="text"
                    value={primaryScene.lighting_notes}
                    onChange={(e) =>
                      patchPrimaryScene({ lighting_notes: e.target.value })
                    }
                    className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--ef-ink)]">
                    <input
                      type="checkbox"
                      checked={primaryScene.empty_plate_locked}
                      onChange={(e) =>
                        patchPrimaryScene({ empty_plate_locked: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-[var(--ef-ink)]"
                    />
                    锁定空景锚点
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="scene-twin-view2-btn"
                      disabled={generatingView2 || !(primaryScene.view1_url || candidateMediaUrls[0])}
                      onClick={() => void handleGenerateSceneView2()}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                    >
                      {generatingView2 ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      基于视角 1 生成互补视角 2
                    </button>
                    <button
                      type="button"
                      onClick={handleAddSceneTwin}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                    >
                      <Plus className="h-3 w-3" />
                      机位
                    </button>
                  </div>
                </div>
              </div>

              {(primaryScene.view1_url || primaryScene.view2_url) && (
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2">
                    <div className="mb-1 text-[10px] font-medium text-[var(--ef-ink-muted)]">
                      视角 1 (View1)
                    </div>
                    {primaryScene.view1_url ? (
                      <SafeImage
                        src={primaryScene.view1_url}
                        alt="空景视角 1"
                        className="aspect-video w-full rounded object-cover"
                      />
                    ) : (
                      <div className="flex aspect-video items-center justify-center text-[10px] text-[var(--ef-ink-muted)]">
                        未绑定
                      </div>
                    )}
                  </div>
                  <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2">
                    <div className="mb-1 text-[10px] font-medium text-[var(--ef-ink-muted)]">
                      互补视角 2 (View2)
                    </div>
                    {primaryScene.view2_url ? (
                      <SafeImage
                        src={primaryScene.view2_url}
                        alt="空景互补视角 2"
                        className="aspect-video w-full rounded object-cover"
                      />
                    ) : (
                      <div className="flex aspect-video items-center justify-center text-[10px] text-[var(--ef-ink-muted)]">
                        点击上方按钮串行生成
                      </div>
                    )}
                  </div>
                </div>
              )}

              {ledger.scene_twins.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {ledger.scene_twins.slice(1).map((extra, idx) => (
                    <span
                      key={extra.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[11px]"
                    >
                      {extra.name}
                      <button
                        type="button"
                        aria-label={`删除场景 ${extra.name}`}
                        onClick={() =>
                          patchLedger((prev) => ({
                            ...prev,
                            scene_twins: prev.scene_twins.filter(
                              (_, i) => i !== idx + 1
                            ),
                          }))
                        }
                        className="text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeAxis === 'product' && (
            <div className="space-y-2">
              <div className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                {ledger.product_lock.master_sha256 ||
                  ledger.product_lock.source_url ||
                  `sku://${sku.sku_code}`}
              </div>
              <textarea
                rows={2}
                aria-label="防串染条款"
                value={ledger.product_lock.anti_text_leak_clause}
                onChange={(e) =>
                  patchLedger((prev) => ({
                    ...prev,
                    product_lock: {
                      ...prev.product_lock,
                      anti_text_leak_clause: e.target.value,
                    },
                  }))
                }
                placeholder="防串染条款"
                className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
            </div>
          )}

          {activeAxis === 'look_dev' && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                  布光
                </label>
                <input
                  type="text"
                  value={ledger.look_dev.lighting}
                  onChange={(e) =>
                    patchLedger((prev) => ({
                      ...prev,
                      look_dev: { ...prev.look_dev, lighting: e.target.value },
                    }))
                  }
                  className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                  镜头
                </label>
                <input
                  type="text"
                  value={ledger.look_dev.lens}
                  onChange={(e) =>
                    patchLedger((prev) => ({
                      ...prev,
                      look_dev: { ...prev.look_dev, lens: e.target.value },
                    }))
                  }
                  className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                  色温 (K)
                </label>
                <input
                  type="number"
                  min={2400}
                  max={8500}
                  step={100}
                  value={ledger.look_dev.kelvin}
                  onChange={(e) =>
                    patchLedger((prev) => ({
                      ...prev,
                      look_dev: {
                        ...prev.look_dev,
                        kelvin: Number(e.target.value) || 5200,
                      },
                    }))
                  }
                  className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[var(--ef-ink-muted)]">
                  材质
                </label>
                <input
                  type="text"
                  value={ledger.look_dev.texture}
                  onChange={(e) =>
                    patchLedger((prev) => ({
                      ...prev,
                      look_dev: { ...prev.look_dev, texture: e.target.value },
                    }))
                  }
                  className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
