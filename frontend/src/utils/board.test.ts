import { describe, expect, it } from "vitest";
import {
  canApproveScene,
  groupApprovedScenesBySku,
  groupFilesBySkuFolder,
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
