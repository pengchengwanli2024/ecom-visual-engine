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
