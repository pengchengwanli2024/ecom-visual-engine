import type { Connection, Edge } from "@xyflow/react";

const PORT_KIND_ALIASES: Record<string, string> = {
  translate: "plan",
  true: "flow",
  false: "flow",
  branch: "flow",
  merge: "flow",
  http: "flow",
  llm: "text",
  code: "text",
  render: "asset",
  export: "asset",
};

export interface ParsedPortHandle {
  direction: "in" | "out" | null;
  kind: string;
}

export function parsePortHandle(handle?: string | null): ParsedPortHandle {
  const raw = String(handle || "").trim();
  if (!raw) return { direction: null, kind: "" };

  if (raw.includes(":")) {
    const [first, second] = raw.split(":", 2);
    if (first === "in" || first === "out") {
      return {
        direction: first,
        kind: PORT_KIND_ALIASES[second] || second,
      };
    }
    if (second === "in" || second === "out") {
      return {
        direction: second,
        kind: PORT_KIND_ALIASES[first] || first,
      };
    }
    return {
      direction: null,
      kind: PORT_KIND_ALIASES[second] || second,
    };
  }

  const parts = raw.split("-");
  const last = parts[parts.length - 1];
  const first = parts[0];
  if (last === "in" || last === "out") {
    const rawKind = parts.slice(0, -1).join("-") || first;
    return {
      direction: last,
      kind: PORT_KIND_ALIASES[rawKind] || rawKind,
    };
  }
  return {
    direction: null,
    kind: PORT_KIND_ALIASES[first] || first,
  };
}

/**
 * 强类型端口连线校验：
 * 同时兼容 `${portKind}-${direction}`（如 `image-out` -> `image-in`）与 `${direction}:${portKind}`（如 `out:image` -> `in:image`）。
 */
export function isValidTypedConnection(connection: Connection | Edge): boolean {
  const { source, target, sourceHandle, targetHandle } = connection;
  if (!source || !target || source === target) return false;
  if (!sourceHandle || !targetHandle) return false;

  const src = parsePortHandle(sourceHandle);
  const tgt = parsePortHandle(targetHandle);
  if (!src.kind || !tgt.kind) return false;
  if (src.direction && src.direction !== "out") return false;
  if (tgt.direction && tgt.direction !== "in") return false;

  return src.kind === tgt.kind;
}
