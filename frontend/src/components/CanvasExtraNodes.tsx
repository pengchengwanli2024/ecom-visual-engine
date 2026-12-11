import { Handle, NodeToolbar, Position, type Node, type NodeProps } from '@xyflow/react';
import { useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertCircle,
  Bot,
  Braces,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  GitBranch,
  GitMerge,
  Globe,
  Grid3X3,
  Loader2,
  MessageSquareText,
  Paintbrush,
  Pin,
  Play,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { NodeInlineQuickEditor } from './NodeInlineQuickEditor';
import { FloatingActionPill, FloatingPillDivider } from './ui';
import type {
  CanvasPinColor,
  CopyStyleKey,
  OAuthProviderId,
  SelectionGateCandidate,
  SupportedLanguageCode,
} from '../types/workbench';

export const PIN_COLORS: ReadonlyArray<{
  id: CanvasPinColor;
  label: string;
  dotClass: string;
  hex: string;
}> = [
  { id: 'neutral', label: '中性灰', dotClass: 'bg-[#64748B]', hex: '#64748B' },
  { id: 'blue', label: '工作室蓝', dotClass: 'bg-[#2563EB]', hex: '#2563EB' },
  { id: 'emerald', label: '通过绿', dotClass: 'bg-[#16A34A]', hex: '#16A34A' },
  { id: 'amber', label: '靛蓝标记', dotClass: 'bg-[#4F46E5]', hex: '#4F46E5' },
  { id: 'rose', label: '重点红', dotClass: 'bg-[#DC2626]', hex: '#DC2626' },
  { id: 'violet', label: '创意紫', dotClass: 'bg-[#7C3AED]', hex: '#7C3AED' },
];

export function pinColorMeta(color?: CanvasPinColor | string | null) {
  return PIN_COLORS.find((item) => item.id === color) ?? null;
}

export type NodeRunState = {
  status: 'idle' | 'running' | 'ok' | 'error';
  durationMs?: number;
  summary?: string;
  output?: unknown;
  branch?: 'true-out' | 'false-out';
  error?: string;
  ranAt?: string;
};

export type NodeVariableBinding = {
  id: string;
  key: string;
  sourceNodeId: string;
  path: string;
  required: boolean;
};

function activateNodeFromKeyboard(
  event: ReactKeyboardEvent<HTMLDivElement>,
  activate: () => void
) {
  if (event.target !== event.currentTarget) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  event.stopPropagation();
  activate();
}

export type CustomNodeData = {
  skuId: string;
  taskId?: string;
  label?: string;
  badge?: string;
  accentColor?: string;
  moduleKey?: string;
  promptText?: string;
  targetLang?: SupportedLanguageCode;
  copyStyle?: CopyStyleKey;
  exportProvider?: OAuthProviderId;
  planMapping?: {
    prompt?: boolean;
    safeArea?: boolean;
    copy?: boolean;
  };
  // Dify / LangFlow / n8n node fields
  triggerMode?: 'manual' | 'webhook' | 'schedule';
  cronExpr?: string;
  modelId?: string;
  systemPrompt?: string;
  userTemplate?: string;
  field?: string;
  operator?: string;
  value?: string;
  codeBody?: string;
  mergeMode?: 'append' | 'combine' | 'wait_all';
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  endpointUrl?: string;
  authEnvVar?: string;
  customFields?: Record<string, string>;
  variableBindings?: NodeVariableBinding[];
  pinColor?: CanvasPinColor;
  referenceNodeIds?: string[];
  // Group node fields
  nodeIds?: string[];
  color?: CanvasPinColor;
  width?: number;
  height?: number;
  templateId?: string | null;
  templateName?: string | null;
  collapsed?: boolean;
  summary?: string;
  // Selection Gate node fields
  topK?: number;
  gateStatus?: 'idle' | 'paused' | 'selected' | 'passed';
  runId?: string | null;
  candidates?: SelectionGateCandidate[];
  selectedNodeIds?: string[];
  selectedTaskIds?: string[];
  note?: string;
  // Transient runtime execution & UI callbacks (stripped during canvas persistence)
  nodeType?: string;
  inspectorOpen?: boolean;
  runState?: NodeRunState;
  commentCount?: number;
  isSelected?: boolean;
  outputUrl?: string | null;
  isPickReferenceMode?: boolean;
  isPickReferenceTarget?: boolean;
  isReferencePicked?: boolean;
  onSelectNode?: (nodeId: string, tab?: 'params' | 'chat') => void;
  onOpenInspector?: (nodeId: string, tab?: 'params' | 'chat' | 'comfy') => void;
  onAskCopilot?: (nodeId: string, label: string) => void;
  onPersistCanvas?: () => void;
  onSelectTask?: (taskId: string) => void;
  onUpdateNodeData?: (nodeId: string, patch: Partial<CustomNodeData>) => void;
  onDuplicateNode?: (nodeId: string) => void;
  onDeleteNode?: (nodeId: string) => void;
  onCommentNode?: (nodeId: string) => void;
  onEnqueueTask?: (taskId: string) => void;
  onExecuteNode?: (nodeId: string) => void;
  onOpenStudio?: (taskId: string) => void;
  onSliceGrid?: (taskId: string) => void;
  onSetPinColor?: (nodeId: string, color: CanvasPinColor | undefined) => void;
  onTogglePickReference?: (nodeId: string) => void;
  onRemoveReferenceNode?: (nodeId: string, refNodeId: string) => void;
  onPickReferenceCandidate?: (candidateNodeId: string) => void;
  onRunGroup?: (groupId: string) => void;
  onArrangeGroup?: (groupId: string) => void;
  onOpenGroupTemplateModal?: (groupId: string) => void;
  onUngroup?: (groupId: string) => void;
  onDownloadGroup?: (groupId: string) => void;
  onReleaseGate?: (nodeId: string, selectedNodeIds: string[], selectedTaskIds: string[]) => void;
  onToggleGateCandidate?: (
    nodeId: string,
    candidateNodeId: string,
    candidateTaskId?: string | null
  ) => void;
  canRun?: boolean;
  hasOutput?: boolean;
  canSliceGrid?: boolean;
};

export function NodeExecutionFooter({ runState }: { runState?: NodeRunState }) {
  if (!runState || runState.status === 'idle') return null;

  if (runState.status === 'running') {
    return (
      <div className="flex items-center gap-1.5 border-t border-[var(--ef-border)] bg-[var(--ef-accent-tint)] px-3 py-1.5 text-[10px] text-[var(--ef-accent)]">
        <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
        <span className="truncate">正在执行节点...</span>
      </div>
    );
  }

  if (runState.status === 'error') {
    return (
      <div className="flex items-center gap-1.5 border-t border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-1.5 text-[10px] text-[var(--ef-blocked)]">
        <AlertCircle className="h-3 w-3 shrink-0" />
        <span className="truncate">{runState.error || runState.summary || '执行失败'}</span>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2 border-t border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-3 py-1.5 text-[10px]">
      <span className="inline-flex min-w-0 items-center gap-1 text-[var(--ef-verified)]">
        <CheckCircle2 className="h-3 w-3 shrink-0" />
        <span className="truncate">{runState.summary || '执行成功'}</span>
      </span>
      {typeof runState.durationMs === 'number' && (
        <span className="shrink-0 font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
          {runState.durationMs}ms
        </span>
      )}
    </div>
  );
}

export function LovartNodeToolbar({
  nodeId,
  selected,
  data,
}: {
  nodeId: string;
  selected: boolean;
  data: CustomNodeData;
}) {
  const [inlineExpanded, setInlineExpanded] = useState(true);
  const [pinMenuOpen, setPinMenuOpen] = useState(false);
  const isVisible = Boolean(selected || data.isSelected) && !data.isPickReferenceMode;
  const isRunning = data.runState?.status === 'running';
  const showRenderRun = Boolean(data.taskId && data.canRun);
  const showStepRun = !data.taskId && Boolean(data.onExecuteNode);
  const showInlineEditor = isVisible && inlineExpanded && !data.inspectorOpen;
  const activePin = pinColorMeta(data.pinColor);

  return (
    <>
      <NodeToolbar
        isVisible={isVisible}
        position={Position.Top}
        offset={10}
        style={{ zIndex: 40 }}
      >
        <FloatingActionPill
          nowrap
          className="nodrag gap-0.5 px-1.5 py-1 text-[11px]"
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (data.inspectorOpen) {
                data.onSelectNode?.(nodeId, 'params');
                setInlineExpanded(true);
              } else {
                setInlineExpanded((open) => !open);
              }
            }}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium transition-colors ${
              showInlineEditor
                ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                : 'text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]'
            }`}
            title="在节点下方直接展开/收起快捷编辑"
          >
            {showInlineEditor ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
            直编
          </button>
          {showRenderRun && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data.onEnqueueTask?.(data.taskId!);
              }}
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              title="运行/重跑该视觉任务节点"
            >
              <Play className="h-3 w-3 text-[var(--ef-verified)]" />
              运行
            </button>
          )}
          {showStepRun && (
            <button
              type="button"
              disabled={isRunning}
              onClick={(e) => {
                e.stopPropagation();
                data.onExecuteNode?.(nodeId);
              }}
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-50"
              title="测试运行当前节点并查看输出"
            >
              {isRunning ? (
                <Loader2 className="h-3 w-3 animate-spin text-[var(--ef-accent)]" />
              ) : (
                <Play className="h-3 w-3 text-[var(--ef-verified)]" />
              )}
              运行
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onAskCopilot?.(nodeId, data.label || nodeId);
            }}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
            title="唤出 AI 副驾驶讨论并优化此节点"
          >
            <Sparkles className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
            问 AI
          </button>
          {data.taskId && data.hasOutput && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data.onOpenStudio?.(data.taskId!);
              }}
              className="inline-flex items-center gap-1 rounded-full px-2 py-1 font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              title="进入精修排版台"
            >
              <Paintbrush className="h-3 w-3 text-[var(--ef-accent)]" />
              精修
            </button>
          )}
          {data.taskId &&
            data.hasOutput &&
            data.onSliceGrid &&
            data.canSliceGrid !== false && (
              <button
                type="button"
                data-testid="render-node-grid-slice-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onSliceGrid?.(data.taskId!);
                }}
                className="inline-flex items-center gap-1 rounded-full px-2 py-1 font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
                title="对该生成图执行 2×2 / 3×3 / 4×4 九宫格切分"
              >
                <Grid3X3 className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
                九宫格切分
              </button>
            )}
          <FloatingPillDivider />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onOpenInspector?.(nodeId, 'params');
            }}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            title="打开右侧高级属性（ComfyUI JSON、变量引用与历史补丁）"
          >
            <SlidersHorizontal className="h-3 w-3" />
            高级
          </button>
          <div className="relative">
            <button
              type="button"
              data-testid={`node-pin-btn-${nodeId}`}
              onClick={(e) => {
                e.stopPropagation();
                setPinMenuOpen((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded-full p-1.5 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              title="6 色 Pin 标记"
            >
              <Pin className="h-3 w-3" />
              {activePin && (
                <span className={`h-1.5 w-1.5 rounded-full ${activePin.dotClass}`} />
              )}
            </button>
            {pinMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-1/2 top-full z-50 mt-1.5 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 shadow-[var(--ef-shadow-float)]"
              >
                {PIN_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-label={`标记为 ${c.label}`}
                    onClick={() => {
                      data.onSetPinColor?.(
                        nodeId,
                        data.pinColor === c.id ? undefined : c.id
                      );
                      setPinMenuOpen(false);
                    }}
                    className={`h-3.5 w-3.5 rounded-full transition-transform hover:scale-125 ${c.dotClass} ${
                      data.pinColor === c.id
                        ? 'ring-2 ring-[var(--ef-ink)] ring-offset-1'
                        : ''
                    }`}
                  />
                ))}
              </div>
            )}
          </div>
          {data.outputUrl && (
            <a
              href={data.outputUrl}
              download
              onClick={(e) => e.stopPropagation()}
              className="rounded-full p-1.5 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              title="下载输出图"
            >
              <Download className="h-3 w-3" />
            </a>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onDuplicateNode?.(nodeId);
            }}
            className="rounded-full p-1.5 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            title="复制节点 (Ctrl/Cmd + D)"
          >
            <Copy className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onCommentNode?.(nodeId);
            }}
            className="relative rounded-full p-1.5 text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            title="添加或查看协作批注"
          >
            <MessageSquareText className="h-3 w-3" />
            {Boolean(data.commentCount && data.commentCount > 0) && (
              <span className="ml-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-accent)]">
                {data.commentCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onDeleteNode?.(nodeId);
            }}
            className="rounded-full p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-blocked-bg)] hover:text-[var(--ef-blocked)]"
            title="删除节点 (Delete)"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </FloatingActionPill>
      </NodeToolbar>

      <NodeToolbar
        isVisible={showInlineEditor}
        position={Position.Bottom}
        offset={12}
        style={{ zIndex: 40 }}
      >
        <NodeInlineQuickEditor
          nodeId={nodeId}
          data={data}
          onClose={() => setInlineExpanded(false)}
        />
      </NodeToolbar>
    </>
  );
}

const EXTRA_NODE_SHELL =
  'overflow-hidden rounded-2xl border bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-card)] transition-all';

function extraNodeFrame(selected: boolean): string {
  return selected
    ? 'border-[var(--ef-accent)] ring-2 ring-[#2563EB]/20'
    : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]';
}

const MONOCHROME_HANDLE =
  '!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-ink-muted)]';

const LEGACY_NODE_ACCENTS = new Set([
  '#E5A93C',
  '#C88318',
  '#F59E0B',
  '#F97316',
  '#A78BFA',
  '#EC4899',
]);

function normalizeNodeAccent(color?: string): string | null {
  if (!color) return null;
  if (LEGACY_NODE_ACCENTS.has(color.trim().toUpperCase())) return null;
  return color;
}

export function TriggerNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const mode = data.triggerMode || 'manual';
  const modeLabel =
    mode === 'webhook' ? 'Webhook 触发' : mode === 'schedule' ? '定时触发' : '手动触发';

  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '触发器'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[244px] ${EXTRA_NODE_SHELL} ${extraNodeFrame(Boolean(selected))}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <div className="flex items-center justify-between border-b border-[var(--ef-divider)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <Zap className="h-3.5 w-3.5 text-[var(--ef-verified)]" />
          {data.label || '触发器'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">START</span>
      </div>
      <div className="space-y-1.5 p-3 text-[11px]">
        <div className="flex items-center justify-between text-[var(--ef-ink-secondary)]">
          <span className="text-[var(--ef-ink-muted)]">模式</span>
          <span className="font-medium text-[var(--ef-ink)]">{modeLabel}</span>
        </div>
        {mode === 'schedule' && data.cronExpr && (
          <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
            {data.cronExpr}
          </div>
        )}
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="flow-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-verified)]"
      />
    </div>
  );
}

export function LlmNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || 'LLM'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[276px] ${EXTRA_NODE_SHELL} ${extraNodeFrame(Boolean(selected))}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className={MONOCHROME_HANDLE}
      />
      <div className="flex items-center justify-between border-b border-[var(--ef-divider)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <Bot className="h-3.5 w-3.5 text-[var(--ef-accent)]" />
          {data.label || 'LLM 推理'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">LLM</span>
      </div>
      <div className="space-y-2 p-3 text-[11px]">
        <div className="truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          {data.modelId || 'gemini-3-flash-preview'}
        </div>
        <div className="line-clamp-3 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 leading-relaxed text-[var(--ef-ink-secondary)]">
          {data.systemPrompt || data.userTemplate || '点击配置提示词或运行测试'}
        </div>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="llm-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-accent)]"
      />
    </div>
  );
}

export function ConditionNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const activeBranch = data.runState?.branch;
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '条件分支'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[260px] ${EXTRA_NODE_SHELL} ${extraNodeFrame(Boolean(selected))}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className={MONOCHROME_HANDLE}
      />
      <div className="flex items-center justify-between border-b border-[var(--ef-divider)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <GitBranch className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
          {data.label || '条件分支'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">IF/ELSE</span>
      </div>
      <div className="space-y-2 p-3 text-[11px]">
        <div className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 font-mono-tabular text-[var(--ef-ink)]">
          {data.field || 'qa_score'} {data.operator || '>='} {data.value || '8.0'}
        </div>
        <div className="flex items-center justify-between text-[10px]">
          <span
            className={
              activeBranch === 'true-out'
                ? 'font-semibold text-[var(--ef-verified)]'
                : 'text-[var(--ef-ink-muted)]'
            }
          >
            {activeBranch === 'true-out' ? '● TRUE 命中' : 'TRUE ↗'}
          </span>
          <span
            className={
              activeBranch === 'false-out'
                ? 'font-semibold text-[var(--ef-blocked)]'
                : 'text-[var(--ef-ink-muted)]'
            }
          >
            {activeBranch === 'false-out' ? '● FALSE 命中' : 'FALSE ↘'}
          </span>
        </div>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="true-out"
        type="source"
        position={Position.Right}
        style={{ top: '38%' }}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-verified)]"
        title="条件成立 (true-out)"
      />
      <Handle
        id="false-out"
        type="source"
        position={Position.Right}
        style={{ top: '72%' }}
        className="!h-3 !w-3 !border-2 !border-[var(--ef-surface)] !bg-[var(--ef-blocked)]"
        title="条件不成立 (false-out)"
      />
    </div>
  );
}

export function CodeNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '代码转换'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[268px] ${EXTRA_NODE_SHELL} ${extraNodeFrame(Boolean(selected))}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className={MONOCHROME_HANDLE}
      />
      <div className="flex items-center justify-between border-b border-[var(--ef-divider)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <Braces className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
          {data.label || '代码转换'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">CODE</span>
      </div>
      <div className="p-3">
        <pre className="line-clamp-3 overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
          {data.codeBody || 'return { ...input, ready: true };'}
        </pre>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="code-out"
        type="source"
        position={Position.Right}
        className={MONOCHROME_HANDLE}
      />
    </div>
  );
}

export function MergeNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '字段聚合'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[232px] ${EXTRA_NODE_SHELL} ${extraNodeFrame(Boolean(selected))}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="branch-a"
        type="target"
        position={Position.Left}
        style={{ top: '36%' }}
        className={MONOCHROME_HANDLE}
        title="分支 A (branch-a)"
      />
      <Handle
        id="branch-b"
        type="target"
        position={Position.Left}
        style={{ top: '70%' }}
        className={MONOCHROME_HANDLE}
        title="分支 B (branch-b)"
      />
      <div className="flex items-center justify-between border-b border-[var(--ef-divider)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <GitMerge className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
          {data.label || '数据聚合'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">MERGE</span>
      </div>
      <div className="p-3 text-[11px] text-[var(--ef-ink-muted)]">
        策略：<span className="font-mono-tabular text-[var(--ef-ink)]">{data.mergeMode || 'combine'}</span>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="merge-out"
        type="source"
        position={Position.Right}
        className={MONOCHROME_HANDLE}
      />
    </div>
  );
}

export function HttpNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || 'HTTP 请求'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[268px] ${EXTRA_NODE_SHELL} ${extraNodeFrame(Boolean(selected))}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className={MONOCHROME_HANDLE}
      />
      <div className="flex items-center justify-between border-b border-[var(--ef-divider)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
          <Globe className="h-3.5 w-3.5 text-[var(--ef-accent)]" />
          {data.label || 'HTTP 接口'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          {data.method || 'POST'}
        </span>
      </div>
      <div className="p-3">
        <div className="truncate rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
          {data.endpointUrl || 'https://api.example.com/webhook'}
        </div>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="http-out"
        type="source"
        position={Position.Right}
        className={MONOCHROME_HANDLE}
      />
    </div>
  );
}

export function CustomModuleNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const safeAccent = normalizeNodeAccent(data.accentColor);
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '自定义模块'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className={`w-[256px] ${EXTRA_NODE_SHELL} ${extraNodeFrame(Boolean(selected))}`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className={MONOCHROME_HANDLE}
      />
      <div className="flex items-center justify-between border-b border-[var(--ef-divider)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 truncate text-xs font-semibold text-[var(--ef-ink)]">
          <Sparkles
            className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-secondary)]"
            style={safeAccent ? { color: safeAccent } : undefined}
          />
          <span className="truncate">{data.label || '自定义节点'}</span>
        </span>
        <span className="ml-2 shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
          {data.badge || 'CUSTOM'}
        </span>
      </div>
      <div className="p-3 text-[11px] text-[var(--ef-ink-secondary)]">
        {data.promptText ? (
          <div className="line-clamp-3 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2 text-[var(--ef-ink)]">
            {data.promptText}
          </div>
        ) : (
          <div className="text-[var(--ef-ink-muted)]">点击配置参数或运行测试</div>
        )}
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="flow-out"
        type="source"
        position={Position.Right}
        className={MONOCHROME_HANDLE}
      />
    </div>
  );
}
