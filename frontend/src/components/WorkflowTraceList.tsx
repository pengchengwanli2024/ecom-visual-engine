import { Check, Clock, Loader2, X } from 'lucide-react';
import {
  formatWorkflowDuration,
  type WorkflowTraceEntry,
} from '../utils/workflowRun';

export function WorkflowTraceList({
  entries,
  onSelect,
}: {
  entries: WorkflowTraceEntry[];
  onSelect: (nodeId: string) => void;
}) {
  return (
    <div className="max-h-56 overflow-y-auto p-1.5">
      {entries.map((entry, index) => (
        <button
          key={`${entry.nodeId}-${index}`}
          type="button"
          onClick={() => onSelect(entry.nodeId)}
          className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--ef-surface-subtle)]"
        >
          <span
            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
              entry.status === 'ok'
                ? 'bg-[var(--ef-verified-bg)] text-[var(--ef-verified)]'
                : entry.status === 'error'
                  ? 'bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)]'
                  : entry.status === 'running'
                    ? 'bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
                    : 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]'
            }`}
          >
            {entry.status === 'ok' ? (
              <Check className="h-3 w-3" />
            ) : entry.status === 'error' ? (
              <X className="h-3 w-3" />
            ) : entry.status === 'running' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Clock className="h-3 w-3" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-medium text-[var(--ef-ink)]">
                {index + 1}. {entry.label}
              </span>
              <span className="shrink-0 font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                {entry.durationMs !== undefined
                  ? formatWorkflowDuration(entry.durationMs)
                  : entry.status}
              </span>
            </span>
            <span
              className={`mt-0.5 block truncate text-[10px] ${
                entry.status === 'error' ? 'text-[var(--ef-blocked)]' : 'text-[var(--ef-ink-muted)]'
              }`}
            >
              {entry.error ||
                entry.summary ||
                (entry.status === 'pending'
                  ? '等待上游节点'
                  : entry.status === 'skipped'
                    ? '上游失败，已跳过'
                    : '正在执行')}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
