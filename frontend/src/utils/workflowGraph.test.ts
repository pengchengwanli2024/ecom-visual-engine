import { describe, expect, it } from "vitest";
import {
  buildAiPatchRecordInput,
  buildEdgeLabelProps,
  captureAiPatchBaseline,
  cloneCanvasSnapshot,
  defaultEdgeColor,
  detectAiPatchConflicts,
  serializeCanvasJson,
  splitHistoryRevertPatch,
  topologicalWorkflowOrder,
} from "./workflowGraph";

describe("topologicalWorkflowOrder", () => {
  it("orders the complete product workflow deterministically", () => {
    const result = topologicalWorkflowOrder(
      [
        { id: "source" },
        { id: "brand" },
        { id: "planner" },
        { id: "render" },
        { id: "export" },
      ],
      [
        { source: "source", target: "planner" },
        { source: "brand", target: "planner" },
        { source: "planner", target: "render" },
        { source: "render", target: "export" },
      ],
    );
    expect(result.order).toEqual([
      "source",
      "brand",
      "planner",
      "render",
      "export",
    ]);
    expect(result.cycleNodeIds).toEqual([]);
  });

  it("keeps disconnected nodes and ignores edges outside the graph", () => {
    const result = topologicalWorkflowOrder(
      [{ id: "a" }, { id: "b" }, { id: "isolated" }],
      [
        { source: "a", target: "b" },
        { source: "missing", target: "b" },
        { source: "b", target: "missing" },
      ],
    );
    expect(result.order).toEqual(["a", "isolated", "b"]);
  });

  it("returns cycle nodes instead of silently running partial order", () => {
    const result = topologicalWorkflowOrder(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [
        { source: "a", target: "b" },
        { source: "b", target: "a" },
        { source: "a", target: "c" },
      ],
    );
    expect(result.order).toEqual([]);
    expect(result.cycleNodeIds.sort()).toEqual(["a", "b", "c"]);
  });
});

describe("canvas serialization and edge helpers", () => {
  it("maps handle categories to deterministic edge colors and label styles", () => {
    expect(defaultEdgeColor("brand-out")).toBe("#E5A93C");
    expect(defaultEdgeColor("image-out")).toBe("#38BDF8");
    expect(defaultEdgeColor("render-out")).toBe("#22C55E");
    expect(defaultEdgeColor("false-out")).toBe("#EF4444");
    expect(defaultEdgeColor(undefined)).toBe("#4B5563");
    expect(buildEdgeLabelProps("")).toEqual({});
    expect(buildEdgeLabelProps("分支")).toHaveProperty("label", "分支");
  });

  it("clones history snapshots without sharing mutable position or data references", () => {
    const nodes = [
      { id: "n1", type: "renderNode", position: { x: 10, y: 20 }, data: { skuId: "s1", label: "主图" } },
    ];
    const edges = [{ id: "e1", source: "s", target: "n1", style: { stroke: "#38BDF8" } }];
    const cloned = cloneCanvasSnapshot(nodes, edges);
    cloned.nodes[0].position.x = 999;
    cloned.nodes[0].data.label = "changed";
    expect(nodes[0].position.x).toBe(10);
    expect(nodes[0].data.label).toBe("主图");
  });

  it("serializes canvas topology and strips runtime task state fields (Single Source of Truth)", () => {
    const dirtyRuntimeNode = {
      id: "render-main",
      type: "renderNode",
      position: { x: 120.4567, y: 300.129 },
      data: {
        skuId: "old-sku",
        taskId: "task-1",
        label: "主图",
        variableBindings: [{ key: "copy", sourceNodeId: "planner", path: "title" }],
        status: "COMPLETED",
        qa_score: 9.2,
        output_url: "https://cdn.example.com/out.png",
      } as unknown as Record<string, unknown>,
    };
    const serialized = serializeCanvasJson(
      "sku-clean",
      [dirtyRuntimeNode as never],
      [
        {
          id: "e1",
          source: "planner",
          target: "render-main",
          sourceHandle: "plan-out",
          targetHandle: "plan-in",
          label: "  ",
          style: { stroke: "#22C55E" },
          animated: true,
        },
      ],
    );

    expect(serialized.nodes[0].position).toEqual({ x: 120.46, y: 300.13 });
    expect(serialized.nodes[0].data.skuId).toBe("sku-clean");
    expect(serialized.nodes[0].data.taskId).toBe("task-1");
    expect(serialized.nodes[0].data.variableBindings).toHaveLength(1);
    expect("status" in serialized.nodes[0].data).toBe(false);
    expect("qa_score" in serialized.nodes[0].data).toBe(false);
    expect("output_url" in serialized.nodes[0].data).toBe(false);
    expect(serialized.edges[0].label).toBeUndefined();
    expect(serialized.edges[0].strokeColor).toBe("#22C55E");
  });

  it("captures AI patch baselines, detects concurrent edits, and splits revert payloads", () => {
    const nodeData = { skuId: "s1", label: "主图", promptText: "raw prompt" };
    const taskPayload = {
      positive_prompt: "studio lighting",
      safe_area: "left" as const,
      aspect_ratio: "1:1" as const,
      overlay_copy_title: "标题",
      overlay_copy_sub: "副标题",
      seed: 42100,
    };

    const baseline = captureAiPatchBaseline(
      nodeData,
      taskPayload,
      { promptText: "refined prompt" },
      { positive_prompt: "cinematic studio lighting", enqueue: true },
    );
    expect(baseline.nodeBefore).toEqual({ promptText: "raw prompt" });
    expect(baseline.taskBefore).toEqual({ positive_prompt: "studio lighting" });

    expect(
      detectAiPatchConflicts({
        ...baseline,
        currentNodeData: nodeData,
        currentTaskPayload: taskPayload,
      }),
    ).toEqual([]);

    expect(
      detectAiPatchConflicts({
        ...baseline,
        currentNodeData: { ...nodeData, promptText: "user edited" },
        currentTaskPayload: { ...taskPayload, positive_prompt: "other prompt" },
      }),
    ).toEqual(["task.positive_prompt", "node.promptText"]);

    const record = buildAiPatchRecordInput({
      nodeId: "render-1",
      patchId: "ai-patch-1",
      action: "APPLIED",
      taskPatch: { positive_prompt: "cinematic studio lighting", enqueue: true },
      nodeDataPatch: { promptText: "refined prompt" },
      taskBefore: baseline.taskBefore,
      nodeDataBefore: baseline.nodeBefore,
    });
    expect(record).toEqual({
      node_id: "render-1",
      patch_id: "ai-patch-1",
      action: "APPLIED",
      source_type: "node_and_task",
      before: { positive_prompt: "studio lighting", promptText: "raw prompt" },
      after: {
        positive_prompt: "cinematic studio lighting",
        promptText: "refined prompt",
      },
    });

    expect(
      splitHistoryRevertPatch({
        positive_prompt: "studio lighting",
        safe_area: "left",
        promptText: "raw prompt",
      }),
    ).toEqual({
      taskUpdate: { positive_prompt: "studio lighting", safe_area: "left" },
      nodeUpdate: { promptText: "raw prompt" },
    });
  });
});
