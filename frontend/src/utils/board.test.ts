import { describe, expect, it } from "vitest";
import type { Asset, QueueStats, RenderTask, SkuProject } from "../types/workbench";
import {
  applyTaskPatchDelta,
  canApproveScene,
  derivedAssetsForSkus,
  groupApprovedScenesBySku,
  groupFilesBySkuFolder,
  mergePaginatedStateDelta,
  mergeRefreshedSkusDelta,
  parseSellingPoints,
  qaTone,
} from "./board";

function fakeFile(relativePath: string): File {
  const name = relativePath.split("/").pop() || "a.png";
  const file = new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
  Object.defineProperty(file, "webkitRelativePath", { value: relativePath });
  return file;
}

describe("qaTone", () => {
  it("maps score bands used by the matrix badges", () => {
    expect(qaTone(null)).toBe("none");
    expect(qaTone(8)).toBe("good");
    expect(qaTone(7.9)).toBe("warn");
    expect(qaTone(7.5)).toBe("warn");
    expect(qaTone(7.49)).toBe("bad");
  });
});

describe("canApproveScene", () => {
  it("lets an unscored preview through and blocks a low score", () => {
    expect(canApproveScene("COMPLETED", null)).toBe(true);
    expect(canApproveScene("COMPLETED", 7.5)).toBe(true);
    expect(canApproveScene("COMPLETED", 7.4)).toBe(false);
    expect(canApproveScene("PAUSED_FOR_APPROVAL", null)).toBe(false);
    expect(canApproveScene("FAILED", 9)).toBe(false);
  });
});

describe("groupApprovedScenesBySku", () => {
  it("keeps only selected, completed scene tasks with usable output", () => {
    const tasks = [
      {
        id: "s1",
        sku_id: "sku-a",
        task_type: "scene",
        status: "COMPLETED",
        qa_score: 8.5,
        output_url: "/media/s1.png",
      },
      {
        id: "s2",
        sku_id: "sku-a",
        task_type: "scene",
        status: "COMPLETED",
        qa_score: 7.4,
        output_url: "/media/s2.png",
      },
      {
        id: "d1",
        sku_id: "sku-b",
        task_type: "detail",
        status: "COMPLETED",
        qa_score: 9,
        output_url: "/media/d1.png",
      },
      {
        id: "s3",
        sku_id: "sku-b",
        task_type: "scene",
        status: "COMPLETED",
        qa_score: null,
        output_url: "/media/s3.png",
      },
    ];
    expect(groupApprovedScenesBySku(tasks, ["s1", "s2", "d1", "s3"])).toEqual([
      { skuId: "sku-a", sceneTaskIds: ["s1"] },
      { skuId: "sku-b", sceneTaskIds: ["s3"] },
    ]);
  });
});

describe("groupFilesBySkuFolder", () => {
  it("builds one SKU per subdirectory name", () => {
    const groups = groupFilesBySkuFolder([
      fakeFile("batch/CUP-1/hero.png"),
      fakeFile("batch/CUP-1/side.jpg"),
      fakeFile("batch/LAMP-2/main.webp"),
      fakeFile("batch/notes.txt"),
    ]);
    expect(groups.map((group) => group.skuCode)).toEqual(["CUP-1", "LAMP-2"]);
    expect(groups[0].files).toHaveLength(2);
    expect(groups[0].competitors).toHaveLength(0);
  });

  it("keeps a 竞品 folder on the parent SKU", () => {
    const groups = groupFilesBySkuFolder([
      fakeFile("batch/CUP-1/hero.png"),
      fakeFile("batch/CUP-1/竞品/ref.jpg"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].skuCode).toBe("CUP-1");
    expect(groups[0].files).toHaveLength(1);
    expect(groups[0].competitors).toHaveLength(1);
  });
});

describe("parseSellingPoints", () => {
  it("splits Chinese and English separators", () => {
    expect(parseSellingPoints("精工品质 · 旗舰体验、全场景长效耐用")).toEqual([
      "精工品质 · 旗舰体验",
      "全场景长效耐用",
    ]);
    expect(parseSellingPoints("  ")).toEqual([]);
  });
});

describe("workbench state delta merges", () => {
  const baseSku = (id: string, code: string, sourceImages: string[]): SkuProject =>
    ({
      id,
      sku_code: code,
      product_name: code,
      selling_points: [],
      source_images: sourceImages,
      competitor_images: [],
      cutout_image_url: null,
      status: "DRAFT",
      created_at: "2026-12-03T00:00:00Z",
    }) as unknown as SkuProject;

  const baseTask = (id: string, skuId: string, status: RenderTask["status"]): RenderTask =>
    ({
      id,
      sku_id: skuId,
      node_id: `n-${id}`,
      slot_index: 0,
      task_type: "main",
      title: id,
      workflow_key: "wf_relight_main",
      prompt_payload: {},
      status,
      retry_count: 0,
      qa_score: null,
      qa_feedback: null,
      output_url: null,
      updated_at: "2026-12-03T00:00:00Z",
    }) as unknown as RenderTask;

  const baseQueue: QueueStats = { activeJobs: 0, queuedJobs: 0, maxJobs: 2 };

  it("merges paginated SKUs, tasks, and deduplicated derived assets", () => {
    const sku1 = baseSku("s1", "SKU-1", ["/media/a.png"]);
    const sku2 = baseSku("s2", "SKU-2", ["/media/b.png"]);
    const merged = mergePaginatedStateDelta(
      {
        skus: [sku1],
        tasks: [baseTask("t1", "s1", "PENDING")],
        assets: derivedAssetsForSkus([sku1]),
        queue: baseQueue,
        statePagination: { offset: 0, limit: 1, total: 2, has_more: true },
      },
      {
        skus: [sku2],
        tasks: [baseTask("t2", "s2", "RENDERING")],
        pagination: { offset: 1, limit: 1, total: 2, has_more: false },
      },
    );
    expect(merged.skus.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(merged.tasks.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(merged.assets.map((a) => a.url)).toEqual(["/media/a.png", "/media/b.png"]);
    expect(merged.statePagination?.has_more).toBe(false);
  });

  it("replaces refreshed SKU tasks and derived assets without touching library assets", () => {
    const sku1 = baseSku("s1", "SKU-1", ["/media/old.png"]);
    const sku1Updated = baseSku("s1", "SKU-1", ["/media/new.png"]);
    const manualAsset = {
      id: "asset-lib-1",
      asset_type: "source",
      url: "/media/lib.png",
      label: "lib",
      sku_code: "SKU-1",
      tags: [],
      created_at: "2026-12-03T00:00:00Z",
    } as Asset;

    const refreshed = mergeRefreshedSkusDelta(
      {
        skus: [sku1],
        tasks: [baseTask("t-old", "s1", "PENDING"), baseTask("t-other", "s2", "COMPLETED")],
        assets: [manualAsset, ...derivedAssetsForSkus([sku1])],
        queue: baseQueue,
      },
      ["s1"],
      {
        skus: [sku1Updated],
        tasks: [baseTask("t-new", "s1", "COMPLETED")],
      },
    );
    expect(refreshed.tasks.map((t) => t.id)).toEqual(["t-other", "t-new"]);
    expect(refreshed.assets.map((a) => a.url)).toEqual(["/media/lib.png", "/media/new.png"]);
  });

  it("applies lightweight SSE task patches and recalculates queue watermarks", () => {
    const state = {
      skus: [baseSku("s1", "SKU-1", [])],
      tasks: [baseTask("t1", "s1", "PENDING"), baseTask("t2", "s1", "PENDING")],
      queue: baseQueue,
    };
    const next = applyTaskPatchDelta(
      state,
      { id: "t1", sku_id: "s1", status: "RENDERING", qa_score: undefined },
      "RUNNING",
      "2026-12-03T01:00:00Z",
    );
    expect(next).not.toBeNull();
    expect(next!.tasks[0].status).toBe("RENDERING");
    expect(next!.queue).toEqual({ activeJobs: 1, queuedJobs: 1, maxJobs: 2 });
    expect(next!.skus[0].status).toBe("RUNNING");
    expect(
      applyTaskPatchDelta(state, { id: "missing", sku_id: "s1", status: "COMPLETED" }),
    ).toBeNull();
  });
});
