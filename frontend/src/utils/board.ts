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

/** 已完成的场景图可以送去转视频。没有质检分表示本地预览，由人工放行；有分数时必须达到 7.5。 */
export function canApproveScene(status: string, score: number | null | undefined): boolean {
  if (status !== "COMPLETED") return false;
  if (score == null || Number.isNaN(score)) return true;
  return score >= 7.5;
}

export interface SceneApprovalCandidate {
  id: string;
  sku_id: string;
  task_type: string;
  status: string;
  qa_score: number | null;
  output_url?: string | null;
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
      !canApproveScene(task.status, task.qa_score)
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
    queue: data.queue || state.queue,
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
    queue: data.queue || state.queue,
  };
}

export function applyTaskPatchDelta(
  state: {
    skus: SkuProject[];
    tasks: RenderTask[];
    queue: QueueStats;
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
    queue: {
      ...state.queue,
      activeJobs: tasks.filter(
        (task) => task.status === "RENDERING" || task.status === "QA_CHECK",
      ).length,
      queuedJobs: tasks.filter((task) => task.status === "PENDING").length,
    },
    skus: skuStatus
      ? state.skus.map((sku) =>
          sku.id === patch.sku_id
            ? { ...sku, status: skuStatus as SkuProject["status"] }
            : sku,
        )
      : state.skus,
  };
}
