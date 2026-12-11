import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { Check, Filter, Loader2, Play, ShieldAlert } from 'lucide-react';
import {
  LovartNodeToolbar,
  pinColorMeta,
  type CustomNodeData,
} from '../CanvasExtraNodes';
import { SafeImage } from '../SafeImage';

export function SelectionGateNode({
  id,
  data,
  selected,
}: NodeProps<Node<CustomNodeData>>) {
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const selectedNodeIds = Array.isArray(data.selectedNodeIds)
    ? data.selectedNodeIds
    : [];
  const selectedTaskIds = Array.isArray(data.selectedTaskIds)
    ? data.selectedTaskIds
    : [];
  const topK = Math.max(1, Number(data.topK || 1));
  const isPaused = data.gateStatus === 'paused';
  const isPassed = data.gateStatus === 'passed';
  const pinMeta = pinColorMeta(data.pinColor);
  const isActive = Boolean(selected || data.isSelected);

  const statusDotClass = isPaused
    ? 'bg-[#2563EB] animate-pulse'
    : isPassed
    ? 'bg-[#16A34A]'
    : 'bg-[var(--ef-border-strong)]';

  return (
    <div className="relative w-[292px]">
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />

      {/* Minimal External Top Header */}
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`} />
          <span className="truncate text-[11.5px] font-semibold text-[var(--ef-ink)]">
            {data.label || 'Selection Gate 选优暂停'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {pinMeta && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--ef-ink-secondary)]">
              <span className={`h-1.5 w-1.5 rounded-full ${pinMeta.dotClass}`} />
              Pin
            </span>
          )}
        </div>
      </div>

      {/* Card Body */}
      <div
        data-testid={`selection-gate-node-${id}`}
        className={`relative overflow-hidden rounded-2xl border bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] transition-all ${
          isPaused
            ? 'border-[#3B82F6] ring-2 ring-[#3B82F6]/20'
            : isActive
            ? 'border-[var(--ef-accent)] ring-2 ring-[#2563EB]/20'
            : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
        }`}
      >
        <Handle
          id="render-in"
          type="target"
          position={Position.Left}
          style={{ top: '36%' }}
          className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
          title="上游渲染输入端口 (render-in)"
        />
        <Handle
          id="plan-in"
          type="target"
          position={Position.Left}
          style={{ top: '68%' }}
          className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]"
          title="上游分镜输入端口 (plan-in)"
        />

        <div className="nodrag space-y-2.5 p-3">
          {/* Candidate Grid */}
          {candidates.length > 0 ? (
            <div className="grid grid-cols-3 gap-1.5">
              {candidates.slice(0, 6).map((cand) => {
                const isPicked = selectedNodeIds.includes(cand.node_id);
                return (
                  <button
                    key={cand.node_id}
                    type="button"
                    data-testid={`gate-candidate-${cand.node_id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      data.onToggleGateCandidate?.(
                        id,
                        cand.node_id,
                        cand.task_id ?? null
                      );
                    }}
                    className={`group relative aspect-square overflow-hidden rounded-xl border text-left transition-all ${
                      isPicked
                        ? 'border-[#2563EB] ring-2 ring-[#2563EB]/30'
                        : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                    }`}
                    title={cand.label || cand.node_id}
                  >
                    <SafeImage
                      src={cand.image_url || cand.output_url || undefined}
                      alt={cand.label || cand.node_id}
                      fallbackLabel="候选"
                    />
                    <span
                      className={`absolute right-1 top-1 inline-flex h-4 w-4 items-center justify-center rounded-md border text-[9px] font-bold transition-colors ${
                        isPicked
                          ? 'border-[#2563EB] bg-[#2563EB] text-white'
                          : 'border-white/50 bg-black/45 text-transparent group-hover:border-white'
                      }`}
                    >
                      <Check className="h-2.5 w-2.5" />
                    </span>
                    {typeof cand.score === 'number' && (
                      <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 py-0.5 font-mono-tabular text-[8.5px] font-semibold text-white">
                        {cand.score.toFixed(1)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] py-5 text-center text-[var(--ef-ink-muted)]">
              <Filter className="h-4 w-4" />
              <span className="text-[11px]">
                {isPaused ? (
                  <span className="inline-flex items-center gap-1 text-[var(--ef-accent)]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    等待选优放行
                  </span>
                ) : (
                  `连接 Stage 1 图像节点（Top ${topK} 选优）`
                )}
              </span>
            </div>
          )}

          {/* Status & Zero Downstream Credit Waste Pill */}
          <div className="flex items-center justify-between gap-2 text-[10.5px]">
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-2 py-0.5 font-mono-tabular font-medium text-[var(--ef-accent)]">
              Top {selectedNodeIds.length || 0}/{topK} 已选
            </span>
            <span className="inline-flex items-center gap-1 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              <ShieldAlert className="h-3 w-3" />
              {isPassed ? '已放行下游' : '0 下游积分消耗'}
            </span>
          </div>

          {/* Primary Release CTA */}
          <button
            type="button"
            data-testid={`selection-gate-release-btn-${id}`}
            disabled={candidates.length === 0 || selectedNodeIds.length === 0}
            onClick={(e) => {
              e.stopPropagation();
              data.onReleaseGate?.(id, selectedNodeIds, selectedTaskIds);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {isPassed ? '再次放行下游' : '放行下游'}
          </button>
        </div>

        <Handle
          id="plan-out"
          type="source"
          position={Position.Right}
          style={{ top: '36%' }}
          className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
          title="放行下游分镜端口 (plan-out)"
        />
        <Handle
          id="render-out"
          type="source"
          position={Position.Right}
          style={{ top: '68%' }}
          className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]"
          title="放行下游素材端口 (render-out)"
        />
      </div>
    </div>
  );
}
