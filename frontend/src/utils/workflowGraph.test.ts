import { describe, expect, it } from "vitest";
import { topologicalWorkflowOrder } from "./workflowGraph";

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
