import type { Connection, Edge } from "@xyflow/react";

/**
 * 强类型端口连线校验（复刻火宝/影策交互约束）：
 * handle ID 约定格式为 `${direction}:${portKind}`，例如 `out:image` -> `in:image`
 */
export function isValidTypedConnection(connection: Connection | Edge): boolean {
  const { source, target, sourceHandle, targetHandle } = connection;
  if (!source || !target || source === target) return false;
  if (!sourceHandle || !targetHandle) return false;

  const [, srcKind] = sourceHandle.split(":");
  const [, tgtKind] = targetHandle.split(":");
  if (!srcKind || !tgtKind) return false;

  return srcKind === tgtKind;
}
