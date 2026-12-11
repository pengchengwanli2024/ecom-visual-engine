import { useState } from 'react';
import { NodeToolbar, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  BookmarkPlus,
  Download,
  FolderOpen,
  LayoutGrid,
  Palette,
  Play,
  Ungroup,
} from 'lucide-react';
import type { CanvasPinColor } from '../../types/workbench';
import { PIN_COLORS, type CustomNodeData } from '../CanvasExtraNodes';
import { FloatingActionPill, FloatingPillDivider } from '../ui';

const GROUP_COLOR_STYLES: Record<
  CanvasPinColor,
  { border: string; bg: string; dot: string }
> = {
  neutral: {
    border: 'border-[var(--ef-border-strong)]',
    bg: 'bg-[var(--ef-surface-subtle)]/35',
    dot: 'bg-[#64748B]',
  },
  blue: {
    border: 'border-[#3B82F6]/45',
    bg: 'bg-[#3B82F6]/[0.05]',
    dot: 'bg-[#2563EB]',
  },
  emerald: {
    border: 'border-[#16A34A]/45',
    bg: 'bg-[#16A34A]/[0.05]',
    dot: 'bg-[#16A34A]',
  },
  amber: {
    border: 'border-[#4F46E5]/45',
    bg: 'bg-[#4F46E5]/[0.05]',
    dot: 'bg-[#4F46E5]',
  },
  rose: {
    border: 'border-[#DC2626]/45',
    bg: 'bg-[#DC2626]/[0.05]',
    dot: 'bg-[#DC2626]',
  },
  violet: {
    border: 'border-[#7C3AED]/45',
    bg: 'bg-[#7C3AED]/[0.05]',
    dot: 'bg-[#7C3AED]',
  },
};

export function GroupNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [editingLabel, setEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState(data.label || '节点组');

  const colorKey: CanvasPinColor = (data.color as CanvasPinColor) || 'neutral';
  const style = GROUP_COLOR_STYLES[colorKey] ?? GROUP_COLOR_STYLES.neutral;
  const width = Math.max(320, Number(data.width || 560));
  const height = Math.max(220, Number(data.height || 360));
  const memberCount = Array.isArray(data.nodeIds) ? data.nodeIds.length : 0;
  const isVisible = Boolean(selected || data.isSelected) && !data.isPickReferenceMode;

  return (
    <div
      data-testid={`workflow-group-node-${id}`}
      style={{ width, height }}
      className={`relative rounded-3xl border-2 border-dashed transition-colors ${style.border} ${style.bg} ${
        isVisible ? 'ring-2 ring-[var(--ef-accent)]/25' : ''
      }`}
    >
      {/* TapNow Group Floating Bar */}
      <NodeToolbar
        isVisible={isVisible}
        position={Position.Top}
        offset={12}
        style={{ zIndex: 45 }}
      >
        <FloatingActionPill
          nowrap
          testId={`group-floating-bar-${id}`}
          ariaLabel="节点组操作栏"
          className="nodrag gap-0.5 px-2 py-1 text-[11px]"
        >
          <span className="inline-flex items-center gap-1.5 px-2 font-semibold text-[var(--ef-ink)]">
            <span className={`h-2 w-2 rounded-full ${style.dot}`} />
            {data.label || '节点组'}
          </span>

          <FloatingPillDivider />

          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setColorPickerOpen((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              title="颜色标识"
            >
              <Palette className="h-3 w-3" />
              颜色标识
            </button>
            {colorPickerOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-full z-50 mt-1.5 flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 shadow-[var(--ef-shadow-float)]"
              >
                {PIN_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-label={`组颜色 ${c.label}`}
                    onClick={() => {
                      data.onUpdateNodeData?.(id, { color: c.id });
                      data.onPersistCanvas?.();
                      setColorPickerOpen(false);
                    }}
                    className={`h-3.5 w-3.5 rounded-full transition-transform hover:scale-125 ${c.dotClass} ${
                      colorKey === c.id ? 'ring-2 ring-[var(--ef-ink)] ring-offset-1' : ''
                    }`}
                  />
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onArrangeGroup?.(id);
            }}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            title="自动整理组内节点"
          >
            <LayoutGrid className="h-3 w-3" />
            自动整理
          </button>

          <button
            type="button"
            data-testid={`group-run-btn-${id}`}
            onClick={(e) => {
              e.stopPropagation();
              data.onRunGroup?.(id);
            }}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--ef-primary)] px-2.5 py-1 font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
            title="仅按拓扑序执行组内节点（跳过组外已缓存节点）"
          >
            <Play className="h-3 w-3 fill-current" />
            整组执行
          </button>

          <button
            type="button"
            data-testid={`group-template-btn-${id}`}
            onClick={(e) => {
              e.stopPropagation();
              data.onOpenGroupTemplateModal?.(id);
            }}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            title="创建新模板或更新历史模板"
          >
            <BookmarkPlus className="h-3 w-3" />
            创建模板
          </button>

          <button
            type="button"
            data-testid={`group-ungroup-btn-${id}`}
            onClick={(e) => {
              e.stopPropagation();
              data.onUngroup?.(id);
            }}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            title="解组"
          >
            <Ungroup className="h-3 w-3" />
            解组
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onDownloadGroup?.(id);
            }}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            title="打包下载组配置与产出清单"
          >
            <Download className="h-3 w-3" />
            打包下载
          </button>
        </FloatingActionPill>
      </NodeToolbar>

      {/* External/Top Corner Group Pill */}
      <div className="flex items-center justify-between px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${style.dot}`} />
          {editingLabel ? (
            <input
              type="text"
              value={labelDraft}
              autoFocus
              onChange={(e) => setLabelDraft(e.target.value)}
              onBlur={() => {
                setEditingLabel(false);
                data.onUpdateNodeData?.(id, {
                  label: labelDraft.trim() || data.label || '节点组',
                });
                data.onPersistCanvas?.();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              onClick={(e) => e.stopPropagation()}
              className="nodrag w-40 rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ef-ink)] focus:outline-none"
            />
          ) : (
            <button
              type="button"
              onDoubleClick={(e) => {
                e.stopPropagation();
                setLabelDraft(data.label || '节点组');
                setEditingLabel(true);
              }}
              className="truncate text-xs font-semibold text-[var(--ef-ink)] hover:underline"
              title="双击重命名节点组"
            >
              {data.label || '节点组'}
            </button>
          )}
          <span className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)]/80 px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
            {memberCount} 节点
          </span>
        </div>

        {data.templateName && (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)]/80 px-2 py-0.5 text-[10px] text-[var(--ef-ink-secondary)]">
            <FolderOpen className="h-2.5 w-2.5" />
            {data.templateName}
          </span>
        )}
      </div>
    </div>
  );
}
