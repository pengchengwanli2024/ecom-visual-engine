import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Columns3, Download, ImageOff, Loader2 } from 'lucide-react';
import { downloadSkuZip } from '../api/client';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { KonvaSchema, Locale } from '../types/domain';
import { KonvaTextWorkbench } from './DetailEditor/KonvaTextWorkbench';

interface UnifiedKonvaWorkbenchProps {
  onOpenAdvanced: () => void;
}

export function UnifiedKonvaWorkbench({
  onOpenAdvanced,
}: UnifiedKonvaWorkbenchProps) {
  const {
    skus,
    tasks,
    templates,
    brands,
    selectedSkuId,
    selectedTaskId,
    openStudioForTask,
    setActiveView,
    inpaintTask,
    outpaintTask,
    ocrTask,
    translateCopy,
    updateTask,
    saveRefinedArtifact,
    setNotice,
  } = useWorkbenchStore();

  const availableTasks = useMemo(
    () =>
      tasks.filter(
        (task) =>
          Boolean(task.output_url) &&
          (!selectedSkuId || task.sku_id === selectedSkuId)
      ),
    [tasks, selectedSkuId]
  );
  const task =
    tasks.find((item) => item.id === selectedTaskId) || availableTasks[0] || null;
  const sku =
    skus.find((item) => item.id === task?.sku_id) ||
    skus.find((item) => item.id === selectedSkuId) ||
    null;
  const brand = brands.find((item) => item.id === sku?.brand_id) || brands[0] || null;
  const template =
    templates.find(
      (item) => item.safe_area === task?.prompt_payload.safe_area
    ) ||
    templates[0] ||
    null;

  const [imageElement, setImageElement] = useState<HTMLImageElement | null>(null);
  const [imageLoading, setImageLoading] = useState(false);

  useEffect(() => {
    if (!task?.output_url) {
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
    image.src = task.output_url;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [task?.id, task?.output_url]);

  const layoutSchema = useMemo<KonvaSchema | null>(() => {
    if (!template || !task) return null;
    return {
      canvas: { width: 640, height: 640 },
      safe_area: {
        side: template.safe_area,
        ratio: template.safe_area_box.w / 640,
        x: template.safe_area_box.x,
        y: template.safe_area_box.y,
        width: template.safe_area_box.w,
        height: template.safe_area_box.h,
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

  if (!task) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#090A0D] text-center">
        <ImageOff className="h-7 w-7 text-[#6B7280]" />
        <div className="text-sm font-medium text-[#F3F4F6]">
          暂无可精修成片
        </div>
        <button
          type="button"
          onClick={() => setActiveView('matrix')}
          className="rounded-lg border border-white/[0.1] bg-[#181B24] px-4 py-2 text-xs text-[#D1D5DB]"
        >
          返回批量矩阵
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#090A0D]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] bg-[#11131A] px-6 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveView('matrix')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-2.5 py-1.5 text-xs font-medium text-[#D1D5DB] hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            批量矩阵
          </button>
          <select
            aria-label="切换当前 Konva 精修任务"
            value={task.id}
            onChange={(event) => openStudioForTask(event.target.value)}
            className="max-w-xs rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-1.5 text-xs font-medium text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
          >
            {availableTasks.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} · {item.workflow_key}
              </option>
            ))}
          </select>
          <span className="hidden text-xs text-[#7C8496] md:inline">
            {sku?.sku_code} · {task.prompt_payload.safe_area.toUpperCase()} 留白 · 单画布三图层
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              void downloadSkuZip(
                task.sku_id,
                `${sku?.sku_code || task.sku_id}.zip`
              ).catch((error: Error) => setNotice({ type: 'error', text: error.message }))
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181B24] px-3 py-1.5 text-xs text-[#D1D5DB] hover:text-white"
          >
            <Download className="h-3.5 w-3.5" />
            导出整套 ZIP
          </button>
          <button
            type="button"
            onClick={onOpenAdvanced}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-3 py-1.5 text-xs font-medium text-[#FDE68A] hover:bg-[#E5A93C]/20"
          >
            <Columns3 className="h-3.5 w-3.5" />
            高级双画板
          </button>
        </div>
      </div>

      <div className="studio-artboard-bg flex min-h-0 flex-1 items-start justify-center overflow-auto p-6">
        <div className="w-full max-w-[820px] rounded-2xl border border-white/[0.09] bg-[#11141B] p-4 shadow-[0_24px_80px_rgba(0,0,0,0.45)]">
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-[#F3F4F6]">
                一体化 Konva 精修台
              </h2>
              <p className="mt-1 text-xs text-[#7C8496]">
                底层成片、涂抹蒙版与安全区文字合并在同一 Stage 中，导出时自动隐藏蒙版。
              </p>
            </div>
            <span className="rounded-md border border-[#22C55E]/20 bg-[#22C55E]/[0.07] px-2 py-1 text-[10px] text-[#86EFAC]">
              无损图层
            </span>
          </div>

          {imageLoading ? (
            <div className="flex aspect-square w-full items-center justify-center rounded-xl border border-white/[0.06] bg-[#090A0D] text-xs text-[#8B92A1]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#E5A93C]" />
              正在加载高清成片...
            </div>
          ) : imageElement ? (
            <div className="mx-auto max-w-full overflow-x-auto rounded-xl border border-white/[0.08] bg-[#090A0D]">
              <div className="mx-auto w-[640px]">
                <KonvaTextWorkbench
                  imageElement={imageElement}
                  safeArea={task.prompt_payload.safe_area}
                  initialTitle={task.prompt_payload.overlay_copy_title}
                  initialSub={task.prompt_payload.overlay_copy_sub}
                  initialTextLayers={task.prompt_payload.text_layers}
                  initialImageTransform={task.prompt_payload.image_transform}
                  primaryColor={brand?.color_palette.text || '#F8FAFC'}
                  accentColor={brand?.color_palette.accent || '#E5A93C'}
                  layoutSchema={layoutSchema}
                  onSubmitInpaintMask={(mask, instruction) => {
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
                    void updateTask(task.id, {
                      overlay_copy_title: title,
                      overlay_copy_sub: sub,
                    });
                  }}
                  onTextLayersCommit={(textLayers) => {
                    void updateTask(task.id, {
                      text_layers: textLayers,
                    });
                  }}
                  onImageTransformCommit={(imageTransform) => {
                    void updateTask(task.id, {
                      image_transform: imageTransform,
                    });
                  }}
                  onOutpaint={(aspectRatio) => {
                    void outpaintTask(
                      task.id,
                      task.output_url || '',
                      aspectRatio
                    );
                  }}
                  onDetectText={() =>
                    ocrTask(task.id, task.output_url || '', 'auto')
                  }
                  onPersistPng={async (dataUrl, fileName) => {
                    await saveRefinedArtifact(task.sku_id, dataUrl, fileName, {
                      taskId: task.id,
                      taskType: task.task_type,
                      safeArea: task.prompt_payload.safe_area,
                      pixelRatio: 2,
                    });
                  }}
                  onExportZip={() => {
                    void downloadSkuZip(
                      task.sku_id,
                      `${sku?.sku_code || task.sku_id}.zip`
                    ).catch((error: Error) =>
                      setNotice({ type: 'error', text: error.message })
                    );
                  }}
                />
              </div>
            </div>
          ) : (
            <div className="flex aspect-square w-full flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#090A0D] text-xs text-[#8B92A1]">
              <ImageOff className="mb-2 h-5 w-5" />
              成片加载失败，请检查媒体地址或重新生成。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
