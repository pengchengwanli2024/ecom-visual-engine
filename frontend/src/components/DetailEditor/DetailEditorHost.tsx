import { useEffect, useState } from "react";
import { downloadSkuZip, saveOverlayCopy, submitInpaint, translateCopy } from "../../api/client";
import { useStudioStore } from "../../store/useStudioStore";
import type { Locale } from "../../types/domain";
import type { SkuArtifact } from "../../types/workbench";
import { KonvaStudioModal } from "./KonvaStudioModal";

export function DetailEditorHost() {
  const taskId = useStudioStore((state) => state.editingTaskId);
  const task = useStudioStore((state) => (taskId ? state.renderTasksById[taskId] : undefined));
  const sku = useStudioStore((state) => state.skus.find((item) => item.id === task?.sku_id) ?? null);
  const brand = useStudioStore((state) => state.brands.find((item) => item.id === sku?.brand_id) ?? null);
  const layouts = useStudioStore((state) => state.layouts);
  const openDetailEditor = useStudioStore((state) => state.openDetailEditor);
  const patchTaskCopy = useStudioStore((state) => state.patchTaskCopy);
  const setNotice = useStudioStore((state) => state.setNotice);
  const [imageElement, setImageElement] = useState<HTMLImageElement | null>(null);
  const [artifacts, setArtifacts] = useState<SkuArtifact[]>([]);
  const [selectedArtifactId, setSelectedArtifactId] = useState("");

  const loadArtifacts = (skuId: string) => {
    void fetch(`/api/skus/${skuId}/artifacts?artifact_type=refined_png`)
      .then(async (response) => {
        if (!response.ok) throw new Error("精修版本加载失败");
        return (await response.json()) as SkuArtifact[];
      })
      .then((items) => {
        setArtifacts(items);
        setSelectedArtifactId((current) => current || items[0]?.id || "");
      })
      .catch((error: Error) => setNotice(error.message));
  };

  useEffect(() => {
    if (!task?.output_url) {
      setImageElement(null);
      return;
    }
    const image = new window.Image();
    image.crossOrigin = "anonymous";
    image.onload = () => setImageElement(image);
    image.onerror = () => setImageElement(null);
    image.src = task.output_url;
    return () => {
      image.onload = null;
    };
  }, [task?.output_url]);

  useEffect(() => {
    if (!task?.sku_id) {
      setArtifacts([]);
      setSelectedArtifactId("");
      return;
    }
    loadArtifacts(task.sku_id);
  }, [task?.sku_id]);

  const restoreArtifact = (artifactId: string) => {
    const artifact = artifacts.find((item) => item.id === artifactId);
    if (!artifact) return;
    const image = new window.Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      setImageElement(image);
      setNotice("已恢复所选精修版本，可继续编辑并另存新版本");
    };
    image.onerror = () => setNotice("所选精修版本无法加载");
    image.src = artifact.url;
  };

  if (!taskId || !task) return null;
  const layout =
    layouts.find((item) => item.konva_schema.safe_area.side === task.prompt_payload.safe_area) ?? null;

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/55 p-6 backdrop-blur-sm">
      <div className="w-fit rounded-3xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-[var(--ef-ink)]">{task.prompt_payload.title || "精修台"}</div>
            <div className="text-[11px] text-[var(--ef-ink-muted)]">{sku?.sku_code}</div>
          </div>
          <button type="button" className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-1 text-xs text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]" onClick={() => openDetailEditor(null)}>
            关闭
          </button>
        </div>
        {artifacts.length > 0 && (
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2">
            <span className="text-xs text-[var(--ef-ink-muted)]">精修版本</span>
            <select
              aria-label="选择精修版本"
              className="min-w-56 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              value={selectedArtifactId}
              onChange={(event) => setSelectedArtifactId(event.target.value)}
            >
              {artifacts.map((artifact) => (
                <option key={artifact.id} value={artifact.id}>
                  {new Date(artifact.created_at).toLocaleString()} · {artifact.label || "精修 PNG"}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="rounded-lg bg-[var(--ef-primary)] px-3 py-1.5 text-xs font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-40"
              disabled={!selectedArtifactId}
              onClick={() => restoreArtifact(selectedArtifactId)}
            >
              恢复此版本
            </button>
          </div>
        )}
        {imageElement ? (
          <KonvaStudioModal
            imageElement={imageElement}
            safeArea={task.prompt_payload.safe_area}
            initialTitle={task.prompt_payload.overlay_copy_title}
            initialSub={task.prompt_payload.overlay_copy_sub}
            primaryColor={brand?.color_palette.primary ?? "#111315"}
            accentColor={brand?.color_palette.accent ?? "#2563EB"}
            layoutSchema={layout?.konva_schema}
            onSubmitInpaintMask={(mask) => {
              void submitInpaint(task.id, mask)
                .then(() => {
                  setNotice("涂抹蒙版已提交，正在重绘");
                  openDetailEditor(null);
                })
                .catch((error: Error) => setNotice(error.message));
            }}
            onTranslate={async (lang: Locale, title, sub) => {
              try {
                return await translateCopy(title, sub, lang);
              } catch (error) {
                setNotice(error instanceof Error ? error.message : "译制失败");
                return { title, sub };
              }
            }}
            onCopyCommit={(title, sub) => {
              void saveOverlayCopy(task.id, title, sub)
                .then(() => patchTaskCopy(task.id, title, sub))
                .catch((error: Error) => setNotice(error.message));
            }}
            onPersistPng={async (dataUrl, fileName) => {
              const response = await fetch(
                `/api/skus/${task.sku_id}/artifacts/refined`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    dataUrl,
                    fileName,
                    metadata: { taskId: task.id, pixelRatio: 2 },
                  }),
                }
              );
              if (!response.ok) {
                const data = await response.json().catch(() => ({}));
                setNotice(data.error || '精修 PNG 归档失败');
                return;
              }
              const artifact = (await response.json()) as SkuArtifact;
              setArtifacts((current) => [artifact, ...current]);
              setSelectedArtifactId(artifact.id);
              setNotice('精修 PNG 已归档，下次导出 ZIP 会自动包含');
            }}
            onExportZip={() => {
              void downloadSkuZip(task.sku_id, `${sku?.sku_code || task.sku_id}.zip`).catch((error: Error) =>
                setNotice(error.message),
              );
            }}
          />
        ) : (
          <p className="w-[640px] py-16 text-center text-sm text-slate-400">这张图还没有可编辑的结果，或图片地址无法加载。</p>
        )}
      </div>
    </div>
  );
}
