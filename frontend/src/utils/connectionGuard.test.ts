import { describe, expect, it } from "vitest";
import type { Connection } from "@xyflow/react";
import { isValidTypedConnection } from "./connectionGuard";

function link(
  sourceHandle: string | null,
  targetHandle: string | null,
  source = "a",
  target = "b",
): Connection {
  return { source, target, sourceHandle, targetHandle };
}

describe("isValidTypedConnection", () => {
  it("allows the same port kind", () => {
    expect(isValidTypedConnection(link("out:image", "in:image"))).toBe(true);
    expect(isValidTypedConnection(link("out:plan", "in:plan"))).toBe(true);
  });

  it("blocks a mismatched port, a self loop, and a missing handle", () => {
    expect(isValidTypedConnection(link("out:brand", "in:image"))).toBe(false);
    expect(isValidTypedConnection(link("out:image", "in:image", "a", "a"))).toBe(false);
    expect(isValidTypedConnection(link(null, "in:image"))).toBe(false);
  });
});
