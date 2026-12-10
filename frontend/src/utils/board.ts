import type {
  Asset,
  QueueStats,
  RenderTask,
  SkuProject,
  StatePagination,
} from "../types/workbench";

export type QaTone = "none" | "good" | "warn" | "bad";

export function qaTone(score: number | null | undefined): QaTone {
  if (score == null || Number.isNaN(score)) return "none";
  if (score >= 8) return "good";
  if (score >= 7.5) return "warn";
  return "bad";
}

/** 场景图须质检达标，或带有明确的本地预览标识。 */
export function canApproveScene(
  status: string,
  check: RenderTask["image_check"],
  feedback?: string | null,
  review?: RenderTask["media_review"],
): boolean {
  if (status !== "COMPLETED") return false;
  if (review?.status === "REJECTED" && review.output_sha256 === check?.output_sha256) return false;
  return (check?.status === "PASSED" && check.method === "vision")
    || Boolean(feedback?.startsWith("本地预览："));
}

export function expectedVideoPlanIds(tasks: RenderTask[], skuId: string): Record<string, string | null> {
  const pending = tasks.filter(task =>
    task.sku_id === skuId && task.task_type === "video" && task.status === "PAUSED_FOR_APPROVAL");
  return Object.fromEntries(pending.map(task => [task.id, task.video_plan?.run_id ?? null]));
}

export function videoPlanLabel(plan: NonNullable<RenderTask["video_plan"]>): string {
  return plan.execution_source === "published" ? `发布版 v${plan.workflow_version}` : "草稿运行";
}

export interface SceneApprovalCandidate {
  id: string;
  sku_id: string;
  task_type: string;
  status: string;
  image_check?: RenderTask["image_check"];
  qa_feedback?: string | null;
  output_url?: string | null;
  media_review?: RenderTask["media_review"];
}

export function groupApprovedScenesBySku(
  tasks: SceneApprovalCandidate[],
  selectedTaskIds: string[],
): Array<{ skuId: string; sceneTaskIds: string[] }> {
  const selected = new Set(selectedTaskIds);
  const groups = new Map<string, string[]>();
  for (const task of tasks) {
    if (
      !selected.has(task.id) ||
      task.task_type !== "scene" ||
      !task.output_url ||
      !canApproveScene(task.status, task.image_check, task.qa_feedback, task.media_review)
    ) {
      continue;
    }
    const ids = groups.get(task.sku_id) ?? [];
    if (!ids.includes(task.id)) ids.push(task.id);
    groups.set(task.sku_id, ids);
  }
  return [...groups.entries()].map(([skuId, sceneTaskIds]) => ({
    skuId,
    sceneTaskIds,
  }));
}

const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

const COMPETITOR_DIR = /^(竞品|competitor|competitors)$/i;

export function parseSellingPoints(raw: string): string[] {
  return raw
    .split(/[,，、;；\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export interface SkuFolderGroup {
  skuCode: string;
  files: File[];
  competitors: File[];
}

export function groupFilesBySkuFolder(files: File[]): SkuFolderGroup[] {
  const groups = new Map<string, { files: File[]; competitors: File[] }>();
  for (const file of files) {
    if (!IMAGE_FILE.test(file.name)) continue;
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, "/");
    const parts = rel.split("/").filter(Boolean);
    const filename = parts.pop() || file.name;
    const competitor = parts.some((part) => COMPETITOR_DIR.test(part));
    const skuDirs = parts.filter((part) => !COMPETITOR_DIR.test(part));
    const skuCode = skuDirs.length ? skuDirs[skuDirs.length - 1] : filename.replace(/\.[^.]+$/, "");
    const group = groups.get(skuCode) ?? { files: [], competitors: [] };
    (competitor ? group.competitors : group.files).push(file);
    groups.set(skuCode, group);
  }
  return [...groups.entries()].map(([skuCode, grouped]) => ({ skuCode, ...grouped }));
}

function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const pull = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(all);
          return;
        }
        all.push(...batch);
        pull();
      }, reject);
    };
    pull();
  });
}

async function walkEntry(entry: FileSystemEntry, prefix: string, out: File[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    const wrapped = new File([file], file.name, { type: file.type });
    Object.defineProperty(wrapped, "webkitRelativePath", { value: `${prefix}${file.name}` });
    out.push(wrapped);
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children = await readEntries(reader);
  for (const child of children) {
    await walkEntry(child, `${prefix}${entry.name}/`, out);
  }
}

export async function filesFromDataTransfer(data: DataTransfer): Promise<File[]> {
  const items = Array.from(data.items) as Array<
    DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }
  >;
  const entries = items
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (entries.length === 0) return Array.from(data.files);
  const files: File[] = [];
  for (const entry of entries) await walkEntry(entry, "", files);
  return files;
}

export function derivedAssetsForSkus(skus: SkuProject[]): Asset[] {
  const assets: Asset[] = [];
  for (const sku of skus) {
    const groups: Array<[Asset["asset_type"], string[]]> = [
      ["source", sku.source_images || []],
      ["competitor", sku.competitor_images || []],
      ["cutout", sku.cutout_image_url ? [sku.cutout_image_url] : []],
    ];
    for (const [assetType, urls] of groups) {
      urls.forEach((url, index) => {
        if (!url) return;
        assets.push({
          id: `derived_${sku.id}_${assetType}_${index}`,
          asset_type: assetType,
          url,
          label: sku.sku_code,
          sku_code: sku.sku_code,
          tags: [assetType],
          created_at: sku.created_at,
        });
      });
    }
  }
  return assets;
}

export function mergeQueueSnapshot(current: QueueStats, incoming?: QueueStats): QueueStats {
  // The API uses fixed-width UTC timestamps to retain ordering within a millisecond.
  if (!incoming || (current.asOf && (!incoming.asOf || incoming.asOf < current.asOf))) {
    return current;
  }
  return incoming;
}

export function mergePaginatedStateDelta(
  state: {
    skus: SkuProject[];
    tasks: RenderTask[];
    assets: Asset[];
    queue: QueueStats;
    statePagination: StatePagination | null;
  },
  data: {
    skus: SkuProject[];
    tasks: RenderTask[];
    queue?: QueueStats;
    pagination?: StatePagination | null;
  },
) {
  const skuMap = new Map(state.skus.map((sku) => [sku.id, sku]));
  for (const sku of data.skus) skuMap.set(sku.id, sku);
  const taskMap = new Map(state.tasks.map((task) => [task.id, task]));
  for (const task of data.tasks) taskMap.set(task.id, task);
  const assetMap = new Map(state.assets.map((asset) => [asset.url, asset]));
  for (const asset of derivedAssetsForSkus(data.skus)) {
    assetMap.set(asset.url, asset);
  }
  return {
    skus: [...skuMap.values()],
    tasks: [...taskMap.values()],
    assets: [...assetMap.values()],
    queue: mergeQueueSnapshot(state.queue, data.queue),
    statePagination: data.pagination ?? state.statePagination,
  };
}

export function mergeRefreshedSkusDelta(
  state: {
    skus: SkuProject[];
    tasks: RenderTask[];
    assets: Asset[];
    queue: QueueStats;
  },
  refreshedIds: string[],
  data: {
    skus: SkuProject[];
    tasks: RenderTask[];
    queue?: QueueStats;
  },
) {
  const skuMap = new Map(state.skus.map((sku) => [sku.id, sku]));
  for (const sku of data.skus) skuMap.set(sku.id, sku);
  const idSet = new Set(refreshedIds);
  const tasks = state.tasks.filter((task) => !idSet.has(task.sku_id));
  tasks.push(...data.tasks);
  const refreshedCodes = new Set(data.skus.map((sku) => sku.sku_code));
  const assets = state.assets.filter(
    (asset) =>
      !(
        asset.id.startsWith("derived_") &&
        asset.sku_code &&
        refreshedCodes.has(asset.sku_code)
      ),
  );
  assets.push(...derivedAssetsForSkus(data.skus));
  return {
    skus: [...skuMap.values()],
    tasks,
    assets,
    queue: mergeQueueSnapshot(state.queue, data.queue),
  };
}

export function applyTaskPatchDelta(
  state: {
    skus: SkuProject[];
    tasks: RenderTask[];
  },
  patch: Partial<RenderTask> & { id: string; sku_id: string },
  skuStatus?: string | null,
  updatedAt = new Date().toISOString(),
) {
  const existing = state.tasks.find((task) => task.id === patch.id);
  if (!existing) return null;
  const updatedTask = {
    ...existing,
    ...Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ),
    updated_at: updatedAt,
  } as RenderTask;
  const tasks = state.tasks.map((task) =>
    task.id === updatedTask.id ? updatedTask : task,
  );
  return {
    tasks,
    skus: skuStatus
      ? state.skus.map((sku) =>
          sku.id === patch.sku_id
            ? { ...sku, status: skuStatus as SkuProject["status"] }
            : sku,
        )
      : state.skus,
  };
}
