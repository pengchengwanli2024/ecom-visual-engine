import type { WorkflowRun } from '../types/workbench';

export type WorkflowTraceStatus =
  | 'pending'
  | 'running'
  | 'ok'
  | 'error'
  | 'skipped';

export interface WorkflowTraceEntry {
  nodeId: string;
  label: string;
  nodeType: string;
  status: WorkflowTraceStatus;
  startedAt: number;
  durationMs?: number;
  summary?: string;
  error?: string;
}

const TRACE_STATUSES = new Set<WorkflowTraceStatus>([
  'pending',
  'running',
  'ok',
  'error',
  'skipped',
]);

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function workflowTraceFromRun(run: WorkflowRun): WorkflowTraceEntry[] {
  return (Array.isArray(run.trace) ? run.trace : []).map((raw, index) => {
    const entry = raw && typeof raw === 'object' ? raw : {};
    const rawStatus = stringValue(entry.status, 'pending') as WorkflowTraceStatus;
    const nodeId =
      stringValue(entry.nodeId) ||
      stringValue(entry.node_id) ||
      `historical-node-${index}`;
    const durationValue = entry.durationMs ?? entry.duration_ms;
    const error = stringValue(entry.error);
    const summary = stringValue(entry.summary);

    return {
      nodeId,
      label: stringValue(entry.label) || nodeId,
      nodeType: stringValue(entry.nodeType) || stringValue(entry.node_type),
      status: TRACE_STATUSES.has(rawStatus) ? rawStatus : 'pending',
      startedAt: numberValue(entry.startedAt ?? entry.started_at),
      durationMs:
        typeof durationValue === 'number' && Number.isFinite(durationValue)
          ? durationValue
          : undefined,
      summary: summary || undefined,
      error: error || undefined,
    };
  });
}

export function workflowRunDurationMs(run: WorkflowRun): number | null {
  if (!run.finished_at) return null;
  const started = Date.parse(run.started_at);
  const finished = Date.parse(run.finished_at);
  if (!Number.isFinite(started) || !Number.isFinite(finished)) return null;
  return Math.max(0, finished - started);
}

export function workflowRunStatusLabel(status: string): string {
  if (status === 'COMPLETED') return '已完成';
  if (status === 'FAILED') return '失败';
  if (status === 'CANCELLED') return '已取消';
  if (status === 'TIMED_OUT') return '已超时';
  return '运行中';
}

export function workflowLastNodeId(
  entries: WorkflowTraceEntry[]
): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.status === 'ok' || entry.status === 'error') {
      return entry.nodeId;
    }
  }
  return null;
}

export function formatWorkflowTimestamp(value: string | null): string {
  if (!value) return '未结束';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatWorkflowDuration(durationMs: number | null): string {
  if (durationMs === null) return '进行中';
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(durationMs < 10_000 ? 1 : 0)}s`;
}
