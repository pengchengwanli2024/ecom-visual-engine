import { useEffect, useMemo, useReducer, useRef, useState, type ChangeEvent } from 'react';
import { Clapperboard, Download, ExternalLink, ImageOff, ImagePlus, Layers, Loader2, PackageCheck, Plus, Sparkles, X } from 'lucide-react';
import { downloadSkuZip } from '../api/client';
import { directPolishImage, sliceGridImage } from '../api/creative';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { KonvaSchema, Locale } from '../types/domain';
import type {
  DirectPolishExtendedOperation,
  DirectPolishSummary,
  RenderTask,
  SliceGridCustomOptions,
  SupportedLanguageCode,
  TranslateLayerInput,
} from '../types/workbench';
import { normalizedSafeAreaBox } from '../utils/artboard';
import { ContinuityLedgerPanel } from './ContinuityLedgerPanel';
import { KonvaTextWorkbench } from './DetailEditor/KonvaTextWorkbench';
import { FloatingActionPill, FloatingPillDivider } from './ui';
import { VideoStoryboardPanel } from './VideoStoryboardPanel';

type LayoutPatch = Partial<Pick<
  RenderTask['prompt_payload'],
  'text_layers' | 'design_elements' | 'image_transform' | 'overlay_copy_title' | 'overlay_copy_sub'
>>;

interface LayoutDraft {
  task: RenderTask;
  workspaceId: string | null;
  actorId?: string;
  version: string;
  pending?: LayoutPatch;
  editing: boolean;
  saving: boolean;
  reading: boolean;
  error?: string;
}

export function UnifiedKonvaWorkbench() {
  const {
    skus,
    tasks,
    templates,
    brands,
    engineConfig,
    selectedSkuId,
    selectedTaskId,
    setSelectedSkuId,
    openStudioForTask,
    openVideoDirectorForSku,
    setActiveView,
    setNewSkuModalOpen,
    inpaintTask,
    outpaintTask,
    ocrTask,
    translateCopy,
    translateLayers,
    uploadMediaFile,
    openCopilot,
    openListingModal,
    pendingStudioAction,
    clearPendingStudioAction,
    studioCanvasBg,
    setStudioCanvasBg,
    currentWorkspaceId,
    currentUser,
    updateTaskChecked,
    refreshSkus,
    invalidateMediaReviews,
    saveRefinedArtifact,
    setNotice,
  } = useWorkbenchStore();
  const drafts = useRef(new Map<string, LayoutDraft>());
  const [, refreshDraftView] = useReducer((version: number) => version + 1, 0);
  const [editorResets, setEditorResets] = useState<Record<string, number>>({});
  const [compareOriginal, setCompareOriginal] = useState(false);
  const exportTriggerRef = useRef<(() => void) | null>(null);

  const allImageTasks = useMemo(
    () =>
      tasks.filter(
        (task) => task.task_type !== 'video' && Boolean(task.output_url)
      ),
    [tasks]
  );
  const selectedSkuImageTasks = useMemo(
    () =>
      selectedSkuId
        ? allImageTasks.filter((task) => task.sku_id === selectedSkuId)
        : allImageTasks,
    [allImageTasks, selectedSkuId]
  );
  const selectedImageTask = allImageTasks.find(
    (item) => item.id === selectedTaskId
  );
  const liveTask =
    selectedImageTask || selectedSkuImageTasks[0] || allImageTasks[0] || null;
  const draft = liveTask ? drafts.current.get(liveTask.id) : undefined;
  const task = draft?.task ?? liveTask;
  const availableTasks = useMemo(() => {
    if (!task) return allImageTasks;
    const sameSku = allImageTasks.filter((item) => item.sku_id === task.sku_id);
    return sameSku.length > 0 ? sameSku : allImageTasks;
  }, [allImageTasks, task]);
  const otherSkuImageTasks = useMemo(
    () =>
      task ? allImageTasks.filter((item) => item.sku_id !== task.sku_id) : [],
    [allImageTasks, task]
  );
  const skuById = useMemo(
    () => new Map(skus.map((item) => [item.id, item])),
    [skus]
  );
  const sku =
    skus.find((item) => item.id === task?.sku_id) ||
    skus.find((item) => item.id === selectedSkuId) ||
    null;

  useEffect(() => {
    if (task && task.sku_id && task.sku_id !== selectedSkuId) {
      setSelectedSkuId(task.sku_id);
    }
  }, [task?.sku_id, selectedSkuId, setSelectedSkuId]);
  const brand = brands.find((item) => item.id === sku?.brand_id) || brands[0] || null;
  const template =
    templates.find(
      (item) => item.safe_area === task?.prompt_payload.safe_area
    ) ||
    templates[0] ||
    null;

  const [loadedImage, setLoadedImage] = useState<{
    targetKey: string;
    url: string;
    element: HTMLImageElement;
  } | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const [originalImageElement, setOriginalImageElement] =
    useState<HTMLImageElement | null>(null);
  const [scratchPhoto, setScratchPhoto] = useState<{ url: string; name: string } | null>(null);
  const [polishedOverride, setPolishedOverride] = useState<{
    targetKey: string;
    sourceBaseUrl: string;
    url: string;
    originalUrl: string | null;
  } | null>(null);
  const [storyboardDrawerOpen, setStoryboardDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'storyboard' | 'continuity'>('storyboard');
  const scratchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onOpenStoryboard = () => {
      setDrawerTab('storyboard');
      setStoryboardDrawerOpen(true);
    };
    const onOpenContinuity = () => {
      setDrawerTab('continuity');
      setStoryboardDrawerOpen(true);
    };
    window.addEventListener('ecomflow:open-video-storyboard', onOpenStoryboard);
    window.addEventListener('ecomflow:open-continuity-ledger', onOpenContinuity);
    return () => {
      window.removeEventListener(
        'ecomflow:open-video-storyboard',
        onOpenStoryboard
      );
      window.removeEventListener(
        'ecomflow:open-continuity-ledger',
        onOpenContinuity
      );
    };
  }, []);

  useEffect(() => {
    if (!storyboardDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setStoryboardDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [storyboardDrawerOpen]);

  const currentTargetKey = task?.id || scratchPhoto?.name || 'scratch';
  const fallbackSkuPhotoUrl =
    !task
      ? sku?.source_images?.[0] || sku?.cutout_image_url || skus[0]?.source_images?.[0] || ''
      : '';
  const persistedPolish = task?.prompt_payload.last_direct_polish ?? null;
  const persistedOriginalUrl = task?.prompt_payload.original_output_url || null;
  const baseImageUrl =
    task?.output_url ||
    persistedPolish?.url ||
    scratchPhoto?.url ||
    fallbackSkuPhotoUrl;
  const activeOverride =
    polishedOverride &&
    polishedOverride.targetKey === currentTargetKey &&
    polishedOverride.sourceBaseUrl === baseImageUrl
      ? polishedOverride
      : null;
  const activeImageUrl = activeOverride?.url || baseImageUrl;
  const originalImageUrl =
    persistedOriginalUrl ||
    (activeOverride?.originalUrl && activeOverride.originalUrl !== activeImageUrl
      ? activeOverride.originalUrl
      : null);
  const imageElement =
    loadedImage && loadedImage.targetKey === currentTargetKey
      ? loadedImage.element
      : null;

  const initialPolishVerification = useMemo(() => {
    if (!persistedPolish?.url) return null;
    if (activeImageUrl && persistedPolish.url !== activeImageUrl) return null;
    return {
      operation: (persistedPolish.operation || 'remove_bg') as DirectPolishExtendedOperation,
      changed: true,
      has_alpha: Boolean(persistedPolish.has_alpha),
      sha256: persistedPolish.sha256 || '',
      engine_used: persistedPolish.engine_used || 'pillow_local',
    };
  }, [persistedPolish, activeImageUrl]);

  const handleScratchPhotoUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      setScratchPhoto({ url: String(reader.result || ''), name: file.name });
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    if (!activeImageUrl) {
      setLoadedImage(null);
      setImageLoading(false);
      setImageLoadFailed(false);
      return;
    }
    let cancelled = false;
    setImageLoading(true);
    setImageLoadFailed(false);
    const image = new window.Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      if (cancelled) return;
      setLoadedImage({
        targetKey: currentTargetKey,
        url: activeImageUrl,
        element: image,
      });
      setImageLoading(false);
      setImageLoadFailed(false);
    };
    image.onerror = () => {
      if (cancelled) return;
      setImageLoading(false);
      setLoadedImage((prev) => {
        if (prev && prev.targetKey === currentTargetKey) {
          setNotice({
            type: 'error',
            text: '刷新精修底图失败，已保留当前画布内容',
          });
          return prev;
        }
        setImageLoadFailed(true);
        return null;
      });
    };
    image.src = activeImageUrl;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [currentTargetKey, activeImageUrl, setNotice]);

  useEffect(() => {
    if (!originalImageUrl || originalImageUrl === activeImageUrl) {
      setOriginalImageElement(null);
      return;
    }
    let cancelled = false;
    const image = new window.Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      if (!cancelled) setOriginalImageElement(image);
    };
    image.onerror = () => {
      if (!cancelled) setOriginalImageElement(null);
    };
    image.src = originalImageUrl;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [originalImageUrl, activeImageUrl]);

  const layoutSchema = useMemo<KonvaSchema | null>(() => {
    if (!template || !task) return null;
    const { x, y, w, h } = normalizedSafeAreaBox(template.safe_area_box);
    return {
      canvas: { width: 640, height: 640 },
      safe_area: {
        side: template.safe_area,
        ratio: w,
        x: x * 640,
        y: y * 640,
        width: w * 640,
        height: h * 640,
      },
      title: {
        fontSize: template.konva_schema.titleFontSize,
        fontWeight: 700,
        align: template.konva_schema.align,
      },
      subtitle: {
        fontSize: template.konva_schema.subFontSize,
        fontWeight: 500,
        align: template.konva_schema.align,
      },
    };
  }, [template, task]);

  const ensureDraft = (base: RenderTask) => {
    const freshTask = useWorkbenchStore
      .getState()
      .tasks.find((item) => item.id === base.id);
    const latestBase = freshTask ?? base;
    const existing = drafts.current.get(base.id);
    if (existing) {
      if (
        !existing.saving &&
        !existing.pending &&
        freshTask &&
        freshTask.updated_at !== existing.task.updated_at
      ) {
        existing.task = freshTask;
        existing.version = freshTask.updated_at;
      }
      return existing;
    }
    const next: LayoutDraft = {
      task: latestBase,
      workspaceId: currentWorkspaceId,
      actorId: currentUser?.id,
      version: latestBase.updated_at,
      editing: false,
      saving: false,
      reading: false,
    };
    drafts.current.set(base.id, next);
    return next;
  };

  const startEditing = (base: RenderTask) => {
    const current = ensureDraft(base);
    if (!current.editing) {
      current.editing = true;
      refreshDraftView();
    }
  };

  const saveLayout = async (base: RenderTask, patch: LayoutPatch) => {
    const current = ensureDraft(base);
    current.editing = false;
    if (current.error) return;
    current.pending = { ...current.pending, ...patch };
    if (current.saving) return;

    current.saving = true;
    refreshDraftView();
    try {
      while (current.pending) {
        const workspace = useWorkbenchStore.getState();
        if (workspace.currentWorkspaceId !== current.workspaceId || workspace.currentUser?.id !== current.actorId) {
          throw new Error('工作区或登录账号已切换，精修保存已暂停');
        }
        const next = current.pending;
        current.pending = undefined;
        const saved = await updateTaskChecked(base.id, next, current.version, current.workspaceId);
        current.version = saved.updated_at;
      }
      if (!current.editing) drafts.current.delete(base.id);
    } catch (error) {
      current.pending = undefined;
      current.error = error instanceof Error ? error.message : '精修保存失败';
    } finally {
      current.saving = false;
      refreshDraftView();
    }
  };

  const readLatestLayout = async (current: LayoutDraft) => {
    current.reading = true;
    refreshDraftView();
    if (await refreshSkus([current.task.sku_id])) {
      drafts.current.delete(current.task.id);
      const taskId = current.task.id;
      setEditorResets((versions) => ({ ...versions, [taskId]: (versions[taskId] ?? 0) + 1 }));
    }
    current.reading = false;
    refreshDraftView();
  };

  if (!task && !activeImageUrl) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-[var(--ef-bg)] p-6 text-center">
        <div className="w-full max-w-sm rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-6">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
            <ImagePlus className="h-5 w-5" />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-[var(--ef-ink)]">
            暂无精修图像
          </h2>
          <input
            ref={scratchInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={handleScratchPhotoUpload}
          />
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => scratchInputRef.current?.click()}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              上传图片
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveView('batch');
                setNewSkuModalOpen(true);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新建 SKU
            </button>
            <button
              type="button"
              onClick={() => setActiveView('batch')}
              className="h-8 rounded-xl border border-[var(--ef-border)] px-3 text-xs text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              批量任务
            </button>
          </div>
        </div>
      </div>
    );
  }

  const aspectBadge =
    task?.prompt_payload.aspect_ratio ||
    (task?.prompt_payload.marketplace_profile === 'ozon_product_image'
      ? 'Ozon 3:4'
      : null);

  return (
    <div
      className="studio-artboard-bg relative flex h-full flex-col overflow-hidden"
      style={{ backgroundColor: studioCanvasBg || undefined }}
    >
      {/* Hidden Scratch File Input */}
      <input
        ref={scratchInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={handleScratchPhotoUpload}
      />

      {/* Single Centered Frosted Floating Top Pill (Replaces Legacy 44px Opaque Sub-Header) */}
      <div className="pointer-events-none relative z-30 flex w-full max-w-full shrink-0 justify-center px-3 pt-2.5 sm:px-4">
        <FloatingActionPill
          testId="studio-top-floating-pill"
          ariaLabel="精修画布顶栏"
          nowrap
          className="pointer-events-auto gap-1.5 px-2.5 py-1 shadow-[var(--ef-shadow-float)]"
        >
          <span
            aria-hidden="true"
            className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#2563EB]"
          />
          {task ? (
            <select
              aria-label="切换当前 Konva 精修任务"
              value={task.id}
              onChange={(event) => openStudioForTask(event.target.value)}
              className="h-7 min-w-0 max-w-[140px] rounded-full border border-transparent bg-transparent px-1.5 text-xs font-semibold text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] focus:border-[var(--ef-accent)] focus:outline-none sm:min-w-[140px] sm:max-w-[220px]"
            >
              {availableTasks.map((item) => (
                <option key={item.id} value={item.id}>
                  {sku ? `${sku.sku_code} · ` : ''}
                  {item.title}
                </option>
              ))}
              {otherSkuImageTasks.length > 0 && (
                <optgroup label="其他 SKU">
                  {otherSkuImageTasks.map((item) => {
                    const itemSku = skuById.get(item.sku_id);
                    return (
                      <option key={item.id} value={item.id}>
                        {itemSku ? `${itemSku.sku_code} · ` : ''}
                        {item.title}
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>
          ) : (
            <button
              type="button"
              onClick={() => scratchInputRef.current?.click()}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
            >
              <ImagePlus className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
              {scratchPhoto ? scratchPhoto.name : `${sku?.sku_code || '原图'} · 换图`}
            </button>
          )}
          {aspectBadge && (
            <span className="shrink-0 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-secondary)]">
              {aspectBadge}
            </span>
          )}

          {draft && !draft.error && (
            <span
              role="status"
              className="hidden items-center gap-1 px-1.5 text-[11px] text-[var(--ef-ink-muted)] sm:inline-flex"
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: 'var(--ef-accent)' }}
              />
              {draft.saving ? '保存中…' : '编辑中'}
            </span>
          )}

          <FloatingPillDivider />

          <button
            type="button"
            data-testid="studio-top-compare-btn"
            aria-pressed={compareOriginal}
            onClick={() => setCompareOriginal((prev) => !prev)}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors ${
              compareOriginal
                ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            {compareOriginal ? '原图' : '对比原图'}
          </button>

          {sku && (
            <button
              type="button"
              aria-expanded={storyboardDrawerOpen}
              onClick={() => {
                setDrawerTab('storyboard');
                setStoryboardDrawerOpen((prev) => !prev);
              }}
              className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors ${
                storyboardDrawerOpen
                  ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5" />
              短视频
            </button>
          )}
          {task && (
            <button
              type="button"
              onClick={() => openListingModal(task.sku_id)}
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <PackageCheck className="h-3.5 w-3.5" />
              上架
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              openCopilot({
                prompt: `点评当前「${sku?.product_name || task?.title || '商品主图'}」的精修画面并给出排版建议`,
              })
            }
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
            AI 助手
          </button>

          <button
            type="button"
            data-testid="studio-top-export-2x-btn"
            disabled={Boolean(draft?.error) || !imageElement}
            onClick={() => exportTriggerRef.current?.()}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ef-primary)] px-3 text-[11px] font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5" />
            归档 2x PNG
          </button>
        </FloatingActionPill>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 pb-3 pt-2 sm:px-4 sm:pb-4">
        <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 flex-col">
          {draft?.error && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-3">
              <p role="alert" className="flex items-center gap-2 text-xs text-[var(--ef-ink)]">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: '#DC2626' }}
                />
                {draft.error}
              </p>
              <button
                type="button"
                disabled={draft.reading}
                onClick={() => void readLatestLayout(draft)}
                className="rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-xs font-medium text-[var(--ef-primary-ink)] disabled:opacity-50"
              >
                {draft.reading ? '载入中…' : '载入最新版本'}
              </button>
            </div>
          )}

          {imageElement ? (
            <div className="relative flex min-h-0 flex-1 flex-col">
              {imageLoading && (
                <div
                  role="status"
                  data-testid="studio-image-reloading-pill"
                  className="pointer-events-none absolute right-4 top-3 z-40 inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-glass-strong)] px-3 py-1 text-[11px] font-medium text-[var(--ef-ink)] backdrop-blur-md shadow-[var(--ef-shadow-float)]"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-accent)]" />
                  更新中…
                </div>
              )}
              <KonvaTextWorkbench
                key={`${task?.id || scratchPhoto?.name || 'scratch'}:${task ? editorResets[task.id] ?? 0 : 0}`}
                imageElement={imageElement}
                originalImageElement={originalImageElement}
                initialPolishVerification={initialPolishVerification}
                imageUrl={activeImageUrl}
                aspectRatio={
                  task?.prompt_payload.aspect_ratio ??
                  (task?.prompt_payload.marketplace_profile === 'ozon_product_image' ? '3:4' : undefined)
                }
                safeArea={task?.prompt_payload.safe_area || 'bottom'}
                initialTitle={task?.prompt_payload.overlay_copy_title || sku?.product_name || '爆款旗舰新品'}
                initialSub={task?.prompt_payload.overlay_copy_sub || sku?.selling_points?.[0] || '双击编辑文案'}
                initialTextLayers={
                  task && (task.prompt_payload.text_layers_edited || task.prompt_payload.text_layers?.length)
                    ? task.prompt_payload.text_layers : undefined
                }
                initialDesignElements={task?.prompt_payload.design_elements}
                initialImageTransform={task?.prompt_payload.image_transform}
                primaryColor={brand?.color_palette.text || '#111315'}
                accentColor={brand?.color_palette.accent || '#2563EB'}
                brandLogoUrl={brand?.logo_url || sku?.logo_urls?.[0]}
                brandName={brand?.name}
                productName={sku?.product_name}
                layoutSchema={layoutSchema}
                compareOriginal={compareOriginal}
                onToggleCompareOriginal={() => setCompareOriginal((prev) => !prev)}
                exportTriggerRef={exportTriggerRef}
                canvasViewportBg={studioCanvasBg}
                onChangeCanvasViewportBg={setStudioCanvasBg}
                onApplySplitBackground={(bgUrl) => {
                  const priorOriginalUrl =
                    originalImageUrl || baseImageUrl || activeImageUrl;
                  setPolishedOverride({
                    targetKey: currentTargetKey,
                    sourceBaseUrl: baseImageUrl,
                    url: bgUrl,
                    originalUrl: priorOriginalUrl || null,
                  });
                }}
                onDraftChange={() => {
                  if (task) startEditing(task);
                }}
                onNotify={setNotice}
                exportBlocked={Boolean(draft?.error)}
                onSubmitInpaintMask={(mask, instruction) => {
                  if (!task) {
                    setNotice({ type: 'info', text: '保存为 SKU 任务后可用 AI 局部重绘' });
                    return;
                  }
                  void inpaintTask(
                    task.id,
                    activeImageUrl || task.output_url || '',
                    mask,
                    instruction ||
                      '精修涂抹区域，保持产品几何与材质一致'
                  );
                }}
                onTranslate={async (lang: Locale, title, sub) => {
                  const result = await translateCopy(title, sub, lang);
                  return result
                    ? { title: result.title, sub: result.sub }
                    : { title, sub };
                }}
                onTranslateLayers={async (
                  layerInputs: TranslateLayerInput[],
                  lang: SupportedLanguageCode
                ) => {
                  const productContext = [
                    sku?.product_name,
                    ...(sku?.selling_points || []).slice(0, 3),
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return translateLayers(
                    layerInputs,
                    lang,
                    task?.prompt_payload.copy_style ||
                      sku?.copy_style ||
                      'luxury_minimal',
                    productContext || undefined
                  );
                }}
                onCopyCommit={(title, sub) => {
                  if (!task) return;
                  void saveLayout(task, {
                    overlay_copy_title: title,
                    overlay_copy_sub: sub,
                  });
                }}
                onTextLayersCommit={(textLayers) => {
                  if (!task) return;
                  const titleLayer = textLayers.find((layer) => layer.role === 'title');
                  const subLayer = textLayers.find((layer) => layer.role === 'subtitle');
                  void saveLayout(task, {
                    text_layers: textLayers,
                    ...(titleLayer ? { overlay_copy_title: titleLayer.text } : {}),
                    ...(subLayer ? { overlay_copy_sub: subLayer.text } : {}),
                  });
                }}
                onDesignElementsCommit={(designElements) => {
                  if (!task) return;
                  void saveLayout(task, {
                    design_elements: designElements,
                  });
                }}
                onImageTransformCommit={(imageTransform) => {
                  if (!task) return;
                  void saveLayout(task, {
                    image_transform: imageTransform,
                  });
                }}
                onUploadSticker={(dataUrl) => uploadMediaFile(dataUrl, 'sticker')}
                onOutpaint={
                  task
                    ? (aspectRatio) => {
                        void outpaintTask(
                          task.id,
                          activeImageUrl || task.output_url || '',
                          aspectRatio
                        );
                      }
                    : undefined
                }
                onDetectText={
                  task
                    ? () => ocrTask(task.id, activeImageUrl || task.output_url || '', 'auto')
                    : undefined
                }
                onSliceGrid={
                  activeImageUrl
                    ? async (
                        rows: 2 | 3 | 4 | 5,
                        cols: 2 | 3 | 4 | 5,
                        options?: SliceGridCustomOptions
                      ) => {
                        const targetSkuId = task?.sku_id || sku?.id || null;
                        try {
                          const result = await sliceGridImage({
                            image_url: activeImageUrl,
                            rows: rows as 2 | 3 | 4,
                            cols: cols as 2 | 3 | 4,
                            sku_id: targetSkuId,
                            save_to_folder:
                              options?.save_to_folder !== undefined
                                ? options.save_to_folder
                                : targetSkuId
                                  ? 'output'
                                  : null,
                            padding_px: options?.padding_px,
                            row_splits: options?.row_splits,
                            col_splits: options?.col_splits,
                            auto_trim_borders: options?.auto_trim_borders,
                          });
                          if (targetSkuId) {
                            await refreshSkus([targetSkuId]);
                            invalidateMediaReviews([targetSkuId]);
                          }
                          setNotice({
                            type: 'info',
                            text: `已切分 ${result.rows}×${result.cols}（共 ${result.total} 张）`,
                          });
                        } catch (error) {
                          setNotice({
                            type: 'error',
                            text:
                              error instanceof Error
                                ? error.message
                                : '宫格切分失败',
                          });
                        }
                      }
                    : undefined
                }
                onDirectPolish={
                  activeImageUrl
                    ? async (
                        operation: DirectPolishExtendedOperation
                      ): Promise<DirectPolishSummary | null> => {
                        const targetSkuId = task?.sku_id || sku?.id || null;
                        const opLabels: Record<DirectPolishExtendedOperation, string> = {
                          clean_texture: '质感清洗',
                          remove_bg: '发丝去背',
                          upscale_4k: '4K 超分',
                          split_layers: '拆分图层',
                        };
                        const priorOriginalUrl =
                          originalImageUrl || baseImageUrl || activeImageUrl;
                        try {
                          const isSplit = operation === 'split_layers';
                          const result = await directPolishImage({
                            operation,
                            image_url: activeImageUrl,
                            sku_id: targetSkuId,
                            task_id: task?.id ?? null,
                            prefer_cloud:
                              engineConfig?.routing_policy === 'cloud_flagship',
                            replace_task_output: !isSplit,
                          });
                          const nextCanvasBaseUrl = isSplit
                            ? result.background_url || ''
                            : result.url;
                          if (nextCanvasBaseUrl) {
                            setPolishedOverride({
                              targetKey: currentTargetKey,
                              sourceBaseUrl: baseImageUrl,
                              url: nextCanvasBaseUrl,
                              originalUrl:
                                result.original_output_url ||
                                priorOriginalUrl ||
                                null,
                            });
                          }
                          if (targetSkuId) {
                            await refreshSkus([targetSkuId]);
                            invalidateMediaReviews([targetSkuId]);
                            if (task) {
                              const activeDraft = drafts.current.get(task.id);
                              const freshTask = useWorkbenchStore
                                .getState()
                                .tasks.find((item) => item.id === task.id);
                              if (activeDraft && freshTask) {
                                activeDraft.task = {
                                  ...activeDraft.task,
                                  output_url: freshTask.output_url,
                                  prompt_payload: {
                                    ...activeDraft.task.prompt_payload,
                                    original_output_url:
                                      freshTask.prompt_payload.original_output_url,
                                    last_direct_polish:
                                      freshTask.prompt_payload.last_direct_polish,
                                  },
                                };
                                if (!activeDraft.saving) {
                                  activeDraft.version = freshTask.updated_at;
                                }
                                refreshDraftView();
                              }
                            }
                          }
                          const ratioTag =
                            typeof result.transparent_ratio === 'number'
                              ? ` · 透明占比 ${Math.round(result.transparent_ratio * 100)}%`
                              : '';
                          const engineTag =
                            result.engine_used === 'nano_banana'
                              ? 'Nano Banana'
                              : '本地 ¥0';
                          setNotice({
                            type: 'info',
                            text: isSplit
                              ? `图层拆分完成（前景 RGBA + 修复底板 · ${engineTag} · SHA-256 #${result.sha256.slice(0, 8)}）`
                              : `${opLabels[operation]}完成（${engineTag} · SHA-256 #${result.sha256.slice(0, 8)}${
                                  result.has_alpha ? ' · RGBA 透明通道通过' : ''
                                }${ratioTag}）`,
                          });
                          return result;
                        } catch (error) {
                          setNotice({
                            type: 'error',
                            text:
                              error instanceof Error
                                ? error.message
                                : `${opLabels[operation]}失败`,
                          });
                          return null;
                        }
                      }
                    : undefined
                }
                onPersistPng={
                  task
                    ? async (dataUrl, fileName) => {
                        const stored = await saveRefinedArtifact(task.sku_id, dataUrl, fileName, {
                          taskId: task.id,
                          taskType: task.task_type,
                          safeArea: task.prompt_payload.safe_area,
                          pixelRatio: 2,
                        }, task.updated_at);
                        return Boolean(stored);
                      }
                    : undefined
                }
                onExportZip={() => {
                  if (!task) {
                    setNotice({ type: 'info', text: '请点击「导出 2x PNG」下载' });
                    return;
                  }
                  void downloadSkuZip(
                    task.sku_id,
                    `${sku?.sku_code || task.sku_id}.zip`
                  ).catch((error: Error) =>
                    setNotice({ type: 'error', text: error.message })
                  );
                }}
                onAskCopilot={(seedPrompt) =>
                  openCopilot({ prompt: seedPrompt })
                }
                externalAction={pendingStudioAction}
                onExternalActionHandled={clearPendingStudioAction}
              />
            </div>
          ) : imageLoading && !imageLoadFailed ? (
            <div className="flex h-[520px] w-full items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-xs text-[var(--ef-ink-muted)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--ef-ink)]" />
              加载中...
            </div>
          ) : (
            <div className="flex h-[420px] w-full flex-col items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-xs text-[var(--ef-ink-muted)]">
              <ImageOff className="mb-2 h-5 w-5" />
              图像加载失败
            </div>
          )}
        </div>
      </div>

      {/* LibTV + TapNow Video Storyboard & Continuity Ledger Slide-Over Drawer */}
      {storyboardDrawerOpen && sku && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/45"
          onClick={() => setStoryboardDrawerOpen(false)}
        >
          <aside
            role="dialog"
            aria-label="短视频分镜台"
            onClick={(event) => event.stopPropagation()}
            className="flex h-full w-full max-w-[920px] flex-col border-l border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[-16px_0_48px_rgba(0,0,0,0.22)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-5 py-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <Clapperboard className="h-4 w-4 text-[var(--ef-ink)]" />
                <span className="text-xs font-semibold text-[var(--ef-ink)]">
                  分镜台 · {sku.sku_code}
                </span>
                <div className="inline-flex rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    aria-pressed={drawerTab === 'storyboard'}
                    onClick={() => setDrawerTab('storyboard')}
                    className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      drawerTab === 'storyboard'
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    分镜
                  </button>
                  <button
                    type="button"
                    aria-pressed={drawerTab === 'continuity'}
                    onClick={() => setDrawerTab('continuity')}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      drawerTab === 'continuity'
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    <Layers className="h-3 w-3" />
                    连续性锁
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setStoryboardDrawerOpen(false);
                    openVideoDirectorForSku(sku.id);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <ExternalLink className="h-3 w-3" />
                  视频导演
                </button>
                <button
                  type="button"
                  aria-label="关闭短视频分镜台"
                  onClick={() => setStoryboardDrawerOpen(false)}
                  className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto bg-[var(--ef-bg)] p-4">
              {drawerTab === 'storyboard' ? (
                <VideoStoryboardPanel
                  sku={sku}
                  brand={brand}
                  compact
                  onNotice={setNotice}
                  onStoryboardChange={() => void refreshSkus([sku.id])}
                />
              ) : (
                <ContinuityLedgerPanel
                  sku={sku}
                  brand={brand}
                  compact
                  onNotice={setNotice}
                  onLedgerChange={() => void refreshSkus([sku.id])}
                />
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
