import { useEffect, useMemo, useReducer, useRef, useState, type ChangeEvent } from 'react';
import { ArrowLeft, Clapperboard, Download, ImageOff, ImagePlus, Loader2, PackageCheck, Plus, Sparkles, X } from 'lucide-react';
import { downloadSkuZip } from '../api/client';
import { sliceGridImage } from '../api/creative';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { KonvaSchema, Locale } from '../types/domain';
import type { RenderTask } from '../types/workbench';
import { normalizedSafeAreaBox } from '../utils/artboard';
import { KonvaTextWorkbench } from './DetailEditor/KonvaTextWorkbench';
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
    selectedSkuId,
    selectedTaskId,
    setSelectedSkuId,
    openStudioForTask,
    setActiveView,
    setNewSkuModalOpen,
    inpaintTask,
    outpaintTask,
    ocrTask,
    translateCopy,
    uploadMediaFile,
    openCopilot,
    openListingModal,
    pendingStudioAction,
    clearPendingStudioAction,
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

  const [imageElement, setImageElement] = useState<HTMLImageElement | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [scratchPhoto, setScratchPhoto] = useState<{ url: string; name: string } | null>(null);
  const [storyboardDrawerOpen, setStoryboardDrawerOpen] = useState(false);
  const scratchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onOpenStoryboard = () => setStoryboardDrawerOpen(true);
    window.addEventListener('ecomflow:open-video-storyboard', onOpenStoryboard);
    return () =>
      window.removeEventListener(
        'ecomflow:open-video-storyboard',
        onOpenStoryboard
      );
  }, []);

  useEffect(() => {
    if (!storyboardDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setStoryboardDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [storyboardDrawerOpen]);

  const fallbackSkuPhotoUrl =
    !task
      ? sku?.source_images?.[0] || sku?.cutout_image_url || skus[0]?.source_images?.[0] || ''
      : '';
  const activeImageUrl = task?.output_url || scratchPhoto?.url || fallbackSkuPhotoUrl;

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
      setImageElement(null);
      return;
    }
    setImageLoading(true);
    const image = new window.Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      setImageElement(image);
      setImageLoading(false);
    };
    image.onerror = () => {
      setImageElement(null);
      setImageLoading(false);
    };
    image.src = activeImageUrl;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [task?.id, activeImageUrl]);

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
    const existing = drafts.current.get(base.id);
    if (existing) return existing;
    const next: LayoutDraft = {
      task: base, workspaceId: currentWorkspaceId, actorId: currentUser?.id, version: base.updated_at,
      editing: false, saving: false, reading: false,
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
        <div className="w-full max-w-md rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-6 shadow-[var(--ef-shadow-card)]">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]">
            <ImagePlus className="h-5 w-5" />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-[var(--ef-ink)]">
            一体化 Konva 精修台
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--ef-ink-muted)]">
            当前工作区还没有已生成的分镜成片。你可以直接上传任意一张商品图立刻开始加角标、价签、卖点指引线并导出 2x PNG，或先新建 SKU 批次。
          </p>
          <input
            ref={scratchInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={handleScratchPhotoUpload}
          />
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => scratchInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111827] hover:bg-[#EEB854]"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              直接上传图片开修
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveView('matrix');
                setNewSkuModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--ef-ink)] hover:border-[#E5A93C]"
            >
              <Plus className="h-3.5 w-3.5" />
              新建 SKU 批次
            </button>
            <button
              type="button"
              onClick={() => setActiveView('matrix')}
              className="rounded-xl border border-[var(--ef-border)] px-3.5 py-2 text-xs text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
            >
              返回批量矩阵
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--ef-bg)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveView('matrix')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            批量矩阵
          </button>
          {task ? (
            <select
              aria-label="切换当前 Konva 精修任务"
              value={task.id}
              onChange={(event) => openStudioForTask(event.target.value)}
              className="min-w-[180px] max-w-xs rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] focus:border-[#E5A93C] focus:outline-none"
            >
              {availableTasks.map((item) => (
                <option key={item.id} value={item.id}>
                  {sku ? `${sku.sku_code} · ` : ''}
                  {item.title}
                </option>
              ))}
              {otherSkuImageTasks.length > 0 && (
                <optgroup label="其他已出图 SKU">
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
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] hover:border-[#E5A93C]"
            >
              <ImagePlus className="h-3.5 w-3.5 text-[#E5A93C]" />
              {scratchPhoto ? `已载入：${scratchPhoto.name}` : `${sku?.sku_code || '原图'} · 更换本地图`}
            </button>
          )}
          <input
            ref={scratchInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={handleScratchPhotoUpload}
          />
          <span className="hidden text-xs font-semibold text-[var(--ef-ink)] md:inline">
            一体化 Konva 精修台
          </span>
          <span className="hidden text-xs text-[var(--ef-ink-muted)] xl:inline">
            {task
              ? `${sku?.sku_code || ''} · ${({ left: '左区留白', right: '右区留白', top: '顶部留白', bottom: '底部留白', none: '无留白' } as Record<string, string>)[task.prompt_payload.safe_area] || '智能留白'} · 图文/角标/装饰无损编辑`
              : '快速精修模式 · 支持自由添加文字、促销角标、价格卡并导出 2x PNG'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {draft && !draft.error ? (
            <span role="status" className="hidden rounded-md border border-[#E5A93C]/30 bg-[var(--ef-accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--ef-accent)] sm:inline-block">
              {draft.saving ? '同步保存中…' : '编辑中'}
            </span>
          ) : (
            <span className="hidden rounded-md border border-[#22C55E]/25 bg-[#22C55E]/10 px-2 py-1 text-[10px] font-medium text-[#15803D] dark:text-[#86EFAC] sm:inline-block">
              无损图层
            </span>
          )}
          {task && (
            <button
              type="button"
              onClick={() => openListingModal(task.sku_id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[#E5A93C]/50 hover:text-[var(--ef-ink)]"
            >
              <PackageCheck className="h-3.5 w-3.5 text-[#E5A93C]" />
              发起上架
            </button>
          )}
          {task && (
            <button
              type="button"
              onClick={() =>
                void downloadSkuZip(
                  task.sku_id,
                  `${sku?.sku_code || task.sku_id}.zip`
                ).catch((error: Error) => setNotice({ type: 'error', text: error.message }))
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
            >
              <Download className="h-3.5 w-3.5" />
              下载审校包
            </button>
          )}
          {sku && (
            <button
              type="button"
              aria-expanded={storyboardDrawerOpen}
              onClick={() => setStoryboardDrawerOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                storyboardDrawerOpen
                  ? 'border-[#E5A93C] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                  : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[#E5A93C]/60 hover:text-[var(--ef-ink)]'
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5 text-[#E5A93C]" />
              短视频分镜台
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              openCopilot({
                prompt: `帮我分析当前「${sku?.product_name || task?.title || '商品主图'}」的精修画面，给出一套高转化电商角标与卖点排版建议`,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-3 py-1.5 text-xs font-semibold text-[var(--ef-accent)] hover:bg-[#E5A93C]/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            AI 排版副驾驶
          </button>
        </div>
      </div>

      <div className="studio-artboard-bg flex min-h-0 flex-1 flex-col overflow-auto p-3 sm:p-4">
        <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 flex-col">
          {draft?.error && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/35 bg-amber-400/12 p-3">
              <p role="alert" className="text-xs leading-5 text-amber-800 dark:text-amber-100">
                {draft.error}。未保存的编辑保留在本页，载入后会替换为服务端版本。
              </p>
              <button
                type="button"
                disabled={draft.reading}
                onClick={() => void readLatestLayout(draft)}
                className="rounded-md border border-amber-500/40 px-2.5 py-1.5 text-xs font-medium text-amber-800 disabled:opacity-60 dark:text-amber-100"
              >
                {draft.reading ? '正在载入…' : '载入最新版本'}
              </button>
            </div>
          )}

          {imageLoading ? (
            <div className="flex h-[520px] w-full items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-xs text-[var(--ef-ink-muted)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#E5A93C]" />
              正在加载高清成片...
            </div>
          ) : imageElement ? (
            <KonvaTextWorkbench
              key={`${task?.id || scratchPhoto?.name || 'scratch'}:${task ? editorResets[task.id] ?? 0 : 0}`}
              imageElement={imageElement}
              aspectRatio={
                task?.prompt_payload.aspect_ratio ??
                (task?.prompt_payload.marketplace_profile === 'ozon_product_image' ? '3:4' : undefined)
              }
              safeArea={task?.prompt_payload.safe_area || 'bottom'}
              initialTitle={task?.prompt_payload.overlay_copy_title || sku?.product_name || '爆款旗舰新品'}
              initialSub={task?.prompt_payload.overlay_copy_sub || sku?.selling_points?.[0] || '双击画布文字直接修改卖点'}
              initialTextLayers={
                task && (task.prompt_payload.text_layers_edited || task.prompt_payload.text_layers?.length)
                  ? task.prompt_payload.text_layers : undefined
              }
              initialDesignElements={task?.prompt_payload.design_elements}
              initialImageTransform={task?.prompt_payload.image_transform}
              primaryColor={brand?.color_palette.text || '#F8FAFC'}
              accentColor={brand?.color_palette.accent || '#E5A93C'}
              brandLogoUrl={brand?.logo_url || sku?.logo_urls?.[0]}
              layoutSchema={layoutSchema}
              onDraftChange={() => {
                if (task) startEditing(task);
              }}
              exportBlocked={Boolean(draft?.error)}
              onSubmitInpaintMask={(mask, instruction) => {
                if (!task) {
                  setNotice({ type: 'info', text: '快速精修模式下可使用「采样底色遮盖原字」；保存为 SKU 任务后可使用 AI 局部重绘。' });
                  return;
                }
                void inpaintTask(
                  task.id,
                  task.output_url || '',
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
              onCopyCommit={(title, sub) => {
                if (!task) return;
                void saveLayout(task, {
                  overlay_copy_title: title,
                  overlay_copy_sub: sub,
                });
              }}
              onTextLayersCommit={(textLayers) => {
                if (!task) return;
                void saveLayout(task, {
                  text_layers: textLayers,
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
                        task.output_url || '',
                        aspectRatio
                      );
                    }
                  : undefined
              }
              onDetectText={
                task
                  ? () => ocrTask(task.id, task.output_url || '', 'auto')
                  : undefined
              }
              onSliceGrid={
                activeImageUrl
                  ? async (rows: 2 | 3 | 4, cols: 2 | 3 | 4) => {
                      const targetSkuId = task?.sku_id || sku?.id || null;
                      try {
                        const result = await sliceGridImage({
                          image_url: activeImageUrl,
                          rows,
                          cols,
                          sku_id: targetSkuId,
                          save_to_folder: targetSkuId ? 'output' : null,
                        });
                        if (targetSkuId) {
                          await refreshSkus([targetSkuId]);
                          invalidateMediaReviews([targetSkuId]);
                        }
                        setNotice({
                          type: 'info',
                          text: `宫格切分完成（${result.rows}×${result.cols}）：已生成 ${result.total} 张独立单图${
                            targetSkuId ? '并归档至 SKU 产出目录' : ''
                          }`,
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
                  setNotice({ type: 'info', text: '快速精修模式下请直接点右侧「导出 2x PNG」下载高清成图。' });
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
          ) : (
            <div className="flex h-[420px] w-full flex-col items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-xs text-[var(--ef-ink-muted)]">
              <ImageOff className="mb-2 h-5 w-5" />
              成片加载失败，请检查媒体地址或重新生成。
            </div>
          )}
        </div>
      </div>

      {/* LibTV + TapNow Video Storyboard Slide-Over Drawer */}
      {storyboardDrawerOpen && sku && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/45"
          onClick={() => setStoryboardDrawerOpen(false)}
        >
          <aside
            role="dialog"
            aria-label="短视频分镜台"
            onClick={(event) => event.stopPropagation()}
            className="flex h-full w-full max-w-[720px] flex-col border-l border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[-16px_0_48px_rgba(0,0,0,0.22)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-5 py-3">
              <div className="flex items-center gap-2">
                <Clapperboard className="h-4 w-4 text-[#E5A93C]" />
                <span className="text-xs font-semibold text-[var(--ef-ink)]">
                  短视频分镜台 · {sku.sku_code}
                </span>
              </div>
              <button
                type="button"
                aria-label="关闭短视频分镜台"
                onClick={() => setStoryboardDrawerOpen(false)}
                className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto bg-[var(--ef-bg)] p-4">
              <VideoStoryboardPanel
                sku={sku}
                brand={brand}
                compact
                onNotice={setNotice}
                onStoryboardChange={() => void refreshSkus([sku.id])}
              />
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
