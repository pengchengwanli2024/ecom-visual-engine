import { useEffect, useMemo, useRef, useState } from "react";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import {
  approveVideos,
  bindBrand,
  createSkus,
  fetchSkus,
  retryFailed,
  retryTask,
  uploadAsset,
} from "../../api/client";
import { useStudioStore } from "../../store/useStudioStore";
import type { SkuRow, TaskStatus, TaskType } from "../../types/domain";
import { canApproveScene, filesFromDataTransfer, groupFilesBySkuFolder, parseSellingPoints, qaTone } from "../../utils/board";

const STATUS_LABEL: Record<TaskStatus, string> = {
  PENDING: "排队",
  RENDERING: "渲染中",
  QA_CHECK: "质检中",
  PAUSED_FOR_APPROVAL: "待审批",
  COMPLETED: "完成",
  FAILED: "失败",
  CANCELLED: "已取消",
  TIMED_OUT: "已超时",
};

const SKU_STATUS_LABEL: Record<string, string> = {
  DRAFT: "草稿",
  PLANNING: "策划中",
  RUNNING: "出图中",
  AWAITING_VIDEO: "待审视频",
  COMPLETED: "已完成",
  FAILED: "失败",
};

const TONE_CLASS = {
  none: "bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)]",
  good: "bg-[var(--ef-verified)] text-white",
  warn: "bg-[var(--ef-accent)] text-white",
  bad: "bg-[var(--ef-blocked)] text-white",
} as const;

function taskIdAt(sku: SkuRow, type: TaskType, index: number): string | undefined {
  return sku.tasks
    .filter((task) => task.task_type === type)
    .sort((a, b) => a.slot_index - b.slot_index)[index]?.id;
}

function TaskCell({ taskId, selectable }: { taskId?: string; selectable?: boolean }) {
  const task = useStudioStore((state) => (taskId ? state.renderTasksById[taskId] : undefined));
  const selected = useStudioStore((state) =>
    taskId ? state.selectedSceneTaskIds.includes(taskId) : false,
  );
  const toggleSceneTask = useStudioStore((state) => state.toggleSceneTask);
  const openDetailEditor = useStudioStore((state) => state.openDetailEditor);
  const setNotice = useStudioStore((state) => state.setNotice);
  if (!task) return <div className="h-16 w-16 rounded-lg bg-slate-900/60" />;

  const tone = qaTone(task.qa_score);
  const busy = task.status === "RENDERING" || task.status === "QA_CHECK";
  const eligible = Boolean(selectable && canApproveScene(task.status, task.image_check, task.qa_feedback, task.media_review));

  return (
    <div className="relative h-16 w-16">
      {busy && <span className="pulse-ring" />}
      {task.output_url ? (
        <button
          type="button"
          className="h-full w-full overflow-hidden rounded-lg"
          onClick={() => openDetailEditor(task.id)}
        >
          <img src={task.output_url} alt={task.prompt_payload.title || task.task_type} className="h-full w-full object-cover" />
        </button>
      ) : (
        <div className="flex h-full w-full items-center justify-center rounded-lg bg-slate-900 text-[10px] text-slate-400">
          {STATUS_LABEL[task.status]}
        </div>
      )}
      {task.qa_feedback?.startsWith("本地预览") && (
        <span className="absolute bottom-0.5 left-0.5 rounded bg-black/75 px-1 text-[9px] text-white/90">预览</span>
      )}
      {task.qa_score != null && (
        <span
          title={tone === "bad" ? task.qa_feedback || "质检未通过" : `质检 ${task.qa_score.toFixed(1)}`}
          className={`absolute right-0.5 top-0.5 rounded px-1 text-[10px] font-semibold ${TONE_CLASS[tone]}`}
        >
          {task.qa_score.toFixed(1)}
        </span>
      )}
      {task.task_type === "video" && task.status !== "FAILED" && (
        <span className="absolute bottom-0.5 right-0.5 rounded bg-slate-950/80 px-1 text-[9px] text-sky-200">视频</span>
      )}
      {eligible && (
        <input
          type="checkbox"
          className="absolute left-0.5 top-0.5"
          checked={selected}
          onChange={() => toggleSceneTask(task.id)}
          aria-label="选为视频首帧"
        />
      )}
      {task.status === "FAILED" && (
        <button
          type="button"
          className="absolute bottom-0.5 right-0.5 rounded bg-rose-500 px-1 text-[10px] text-white"
          onClick={() => {
            void retryTask(task.id).catch((error: Error) => setNotice(error.message));
          }}
        >
          重跑
        </button>
      )}
    </div>
  );
}

const columnHelper = createColumnHelper<SkuRow>();

export function MatrixBoard() {
  const skus = useStudioStore((state) => state.skus);
  const brands = useStudioStore((state) => state.brands);
  const selectedSkuIds = useStudioStore((state) => state.selectedSkuIds);
  const selectedSceneTaskIds = useStudioStore((state) => state.selectedSceneTaskIds);
  const renderTasksById = useStudioStore((state) => state.renderTasksById);
  const toggleSku = useStudioStore((state) => state.toggleSku);
  const setActiveView = useStudioStore((state) => state.setActiveView);
  const setNotice = useStudioStore((state) => state.setNotice);
  const hydrateMatrix = useStudioStore((state) => state.hydrateMatrix);
  const patchSkuBrand = useStudioStore((state) => state.patchSkuBrand);
  const [brandToApply, setBrandToApply] = useState("");
  const [sellingDraft, setSellingDraft] = useState("精工品质 · 旗舰体验、全场景长效耐用");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.setAttribute("webkitdirectory", "");
    inputRef.current?.setAttribute("directory", "");
  }, []);

  const reload = async () => {
    hydrateMatrix(await fetchSkus());
  };

  const importFiles = async (files: File[]) => {
    const groups = groupFilesBySkuFolder(files);
    if (groups.length === 0) {
      setNotice("没有找到图片。请拖入按子目录命名的 SKU 文件夹。");
      return;
    }
    setBusy(true);
    try {
      const items = [];
      for (const group of groups) {
        const sourceImages: string[] = [];
        const competitorImages: string[] = [];
        for (const file of group.files) sourceImages.push(await uploadAsset(file));
        for (const file of group.competitors) competitorImages.push(await uploadAsset(file));
        items.push({
          sku_code: group.skuCode,
          product_name: group.skuCode,
          brand_id: brandToApply || null,
          selling_points: parseSellingPoints(sellingDraft),
          source_images: sourceImages,
          competitor_images: competitorImages,
        });
      }
      await createSkus(items);
      await reload();
      setNotice(`已创建 ${items.length} 个 SKU，图片任务已入队，视频等待审批。`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "导入失败");
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo(
    () => [
      columnHelper.display({
        id: "sku",
        header: "SKU 信息",
        cell: ({ row }) => {
          const brand = brands.find((item) => item.id === row.original.brand_id);
          return (
            <div className="min-w-40 space-y-1">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={selectedSkuIds.includes(row.original.id)}
                  onChange={() => toggleSku(row.original.id)}
                />
                {row.original.sku_code}
              </label>
              <div className="text-xs text-slate-400">{row.original.product_name}</div>
              <div className="text-[11px] text-slate-500">
                {brand?.name || "未绑定品牌"} · {SKU_STATUS_LABEL[row.original.status] || row.original.status}
              </div>
              <button
                type="button"
                className="text-[11px] font-medium text-[var(--ef-accent)] hover:underline"
                onClick={() => setActiveView("pipeline", row.original.id)}
              >
                打开节点画布
              </button>
            </div>
          );
        },
      }),
      columnHelper.display({
        id: "source",
        header: "货源原图",
        cell: ({ row }) =>
          row.original.source_images[0] ? (
            <img src={row.original.source_images[0]} alt="" className="h-16 w-16 rounded-lg object-cover" />
          ) : (
            <div className="h-16 w-16 rounded-lg bg-slate-900" />
          ),
      }),
      columnHelper.display({
        id: "main",
        header: "主图",
        cell: ({ row }) => <TaskCell taskId={taskIdAt(row.original, "main", 0)} />,
      }),
      ...[0, 1, 2, 3].map((index) =>
        columnHelper.display({
          id: `scene-${index + 1}`,
          header: `场景 ${index + 1}`,
          cell: ({ row }) => (
            <TaskCell taskId={taskIdAt(row.original, "scene", index)} selectable />
          ),
        }),
      ),
      ...[0, 1, 2].map((index) =>
        columnHelper.display({
          id: `detail-${index + 1}`,
          header: `细节 ${index + 1}`,
          cell: ({ row }) => <TaskCell taskId={taskIdAt(row.original, "detail", index)} />,
        }),
      ),
      ...[0, 1].map((index) =>
        columnHelper.display({
          id: `video-${index + 1}`,
          header: `视频 ${index + 1}`,
          cell: ({ row }) => <TaskCell taskId={taskIdAt(row.original, "video", index)} />,
        }),
      ),
    ],
    [brands, selectedSkuIds, setActiveView, toggleSku],
  );

  const table = useReactTable({ data: skus, columns, getCoreRowModel: getCoreRowModel() });

  return (
    <section
      className="space-y-4"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        void filesFromDataTransfer(event.dataTransfer).then((files) => importFiles(files));
      }}
    >
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-slate-900/70 p-3">
        <button
          type="button"
          className="rounded-lg bg-[var(--ef-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
        >
          {busy ? "导入中…" : "导入 SKU 文件夹"}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            const files = event.target.files ? Array.from(event.target.files) : [];
            void importFiles(files);
            event.target.value = "";
          }}
        />
        <input
          aria-label="导入时使用的卖点"
          className="min-w-56 rounded-lg bg-slate-950 px-2 py-1.5 text-xs"
          value={sellingDraft}
          placeholder="卖点用顿号或逗号分隔"
          onChange={(event) => setSellingDraft(event.target.value)}
        />
        <select
          className="rounded-lg bg-slate-950 px-2 py-1.5 text-xs"
          value={brandToApply}
          onChange={(event) => setBrandToApply(event.target.value)}
        >
          <option value="">选择品牌基因</option>
          {brands.map((brand) => (
            <option key={brand.id} value={brand.id}>
              {brand.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs"
          onClick={() => {
            void (async () => {
              try {
                for (const skuId of selectedSkuIds) {
                  await bindBrand(skuId, brandToApply || null);
                  patchSkuBrand(skuId, brandToApply || null);
                }
                setNotice(selectedSkuIds.length ? "品牌已绑定" : "请先勾选 SKU");
              } catch (error) {
                setNotice(error instanceof Error ? error.message : "绑定失败");
              }
            })();
          }}
        >
          绑定到选中 SKU
        </button>
        <button
          type="button"
          className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs"
          onClick={() => {
            void (async () => {
              try {
                const skuId = selectedSkuIds.length === 1 ? selectedSkuIds[0] : undefined;
                const result = await retryFailed(skuId);
                setNotice(`已重跑 ${result.retried_count} 个失败格`);
                await reload();
              } catch (error) {
                setNotice(error instanceof Error ? error.message : "重跑失败");
              }
            })();
          }}
        >
          重跑全部失败格
        </button>
        <button
          type="button"
          disabled={selectedSceneTaskIds.length === 0}
          className="rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40"
          onClick={() => {
            void (async () => {
              try {
                const bySku = new Map<string, string[]>();
                for (const taskId of selectedSceneTaskIds) {
                  const task = renderTasksById[taskId];
                  if (!task) continue;
                  const list = bySku.get(task.sku_id) ?? [];
                  list.push(taskId);
                  bySku.set(task.sku_id, list);
                }
                let count = 0;
                for (const [skuId, sceneIds] of bySku) {
                  const result = await approveVideos(skuId, sceneIds);
                  count += result.enqueued_video_task_ids.length;
                }
                setNotice(`已放行 ${count} 条视频任务`);
                await reload();
              } catch (error) {
                setNotice(error instanceof Error ? error.message : "审批失败");
              }
            })();
          }}
        >
          批量转视频
        </button>
        <span className="text-[11px] text-slate-500">每个子目录一行。子目录里的「竞品」文件夹只作参考，不进货源格。</span>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-white/10">
        <table className="min-w-full border-collapse text-left text-xs">
          <thead className="bg-slate-900 text-slate-400">
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header) => (
                  <th key={header.id} className="px-3 py-2 font-medium">
                    {flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-4 py-16 text-center text-sm text-slate-500">
                  矩阵还是空的。导入货源文件夹后，这里会按主图、场景、细节和视频展开。
                </td>
              </tr>
            )}
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id} className="border-t border-white/5">
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className="px-3 py-3 align-top">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
