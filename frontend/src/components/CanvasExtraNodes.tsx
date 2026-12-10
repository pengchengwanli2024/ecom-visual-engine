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
  GitBranch,
  GitMerge,
  Globe,
  Loader2,
  MessageSquareText,
  Paintbrush,
  Play,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { NodeInlineQuickEditor } from './NodeInlineQuickEditor';
import type {
  CopyStyleKey,
  OAuthProviderId,
  SupportedLanguageCode,
} from '../types/workbench';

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
  // Transient runtime execution & UI callbacks (stripped during canvas persistence)
  nodeType?: string;
  inspectorOpen?: boolean;
  runState?: NodeRunState;
  commentCount?: number;
  isSelected?: boolean;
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
  canRun?: boolean;
  hasOutput?: boolean;
};

export function NodeExecutionFooter({ runState }: { runState?: NodeRunState }) {
  if (!runState || runState.status === 'idle') return null;

  if (runState.status === 'running') {
    return (
      <div className="flex items-center gap-1.5 border-t border-white/[0.06] bg-[#E5A93C]/10 px-3 py-1.5 text-[10px] text-[#FDE68A]">
        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#E5A93C]" />
        <span className="truncate">正在执行节点...</span>
      </div>
    );
  }

  if (runState.status === 'error') {
    return (
      <div className="flex items-center gap-1.5 border-t border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-1.5 text-[10px] text-[#FCA5A5]">
        <AlertCircle className="h-3 w-3 shrink-0" />
        <span className="truncate">{runState.error || runState.summary || '执行失败'}</span>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2 border-t border-[#22C55E]/25 bg-[#22C55E]/8 px-3 py-1.5 text-[10px]">
      <span className="inline-flex min-w-0 items-center gap-1 text-[#86EFAC]">
        <CheckCircle2 className="h-3 w-3 shrink-0 text-[#22C55E]" />
        <span className="truncate">{runState.summary || '执行成功'}</span>
      </span>
      {typeof runState.durationMs === 'number' && (
        <span className="shrink-0 font-mono-tabular text-[9px] text-[#9CA3AF]">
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
  const isVisible = Boolean(selected || data.isSelected);
  const isRunning = data.runState?.status === 'running';
  const showRenderRun = Boolean(data.taskId && data.canRun);
  const showStepRun = !data.taskId && Boolean(data.onExecuteNode);
  const showInlineEditor = isVisible && inlineExpanded && !data.inspectorOpen;

  const inlinePosition =
    data.nodeType === 'sourceNode' ||
    data.nodeType === 'plannerNode' ||
    data.nodeType === 'brandNode'
      ? Position.Bottom
      : Position.Right;

  return (
    <>
      <NodeToolbar isVisible={isVisible} position={Position.Top} offset={10}>
        <div className="nodrag flex items-center gap-0.5 rounded-xl border border-white/[0.12] bg-[#13151C]/96 p-1 text-[11px] text-[#D1D5DB] shadow-[0_12px_32px_rgba(0,0,0,0.6)] backdrop-blur-md">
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
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 transition-colors ${
              showInlineEditor
                ? 'bg-[#E5A93C]/20 text-[#FDE68A]'
                : 'hover:bg-white/[0.08] hover:text-white'
            }`}
            title="在节点旁直接展开/收起快捷编辑"
          >
            {showInlineEditor ? (
              <ChevronUp className="h-3 w-3 text-[#E5A93C]" />
            ) : (
              <ChevronDown className="h-3 w-3 text-[#E5A93C]" />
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
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[#86EFAC] hover:bg-[#22C55E]/15"
              title="运行/重跑该视觉任务节点"
            >
              <Play className="h-3 w-3" />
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
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[#86EFAC] hover:bg-[#22C55E]/15 disabled:opacity-50"
              title="测试运行当前节点并查看输出"
            >
              {isRunning ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Play className="h-3 w-3" />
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
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[#FDE68A] hover:bg-[#E5A93C]/15"
            title="唤出 AI 副驾驶讨论并优化此节点"
          >
            <Sparkles className="h-3 w-3 text-[#E5A93C]" />
            问 AI
          </button>
          {data.taskId && data.hasOutput && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data.onOpenStudio?.(data.taskId!);
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/[0.08] hover:text-white"
              title="进入精修排版台"
            >
              <Paintbrush className="h-3 w-3 text-[#38BDF8]" />
              精修
            </button>
          )}
          <span className="mx-0.5 h-3.5 w-[1px] bg-white/[0.1]" aria-hidden="true" />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onOpenInspector?.(nodeId, 'params');
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[#9CA3AF] hover:bg-white/[0.08] hover:text-white"
            title="打开右侧高级属性（ComfyUI JSON、变量引用与历史补丁）"
          >
            <SlidersHorizontal className="h-3 w-3" />
            高级
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onDuplicateNode?.(nodeId);
            }}
            className="rounded-lg p-1.5 text-[#9CA3AF] hover:bg-white/[0.08] hover:text-white"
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
            className="relative rounded-lg p-1.5 text-[#9CA3AF] hover:bg-white/[0.08] hover:text-white"
            title="添加或查看协作批注"
          >
            <MessageSquareText className="h-3 w-3" />
            {Boolean(data.commentCount && data.commentCount > 0) && (
              <span className="ml-0.5 font-mono-tabular text-[10px] text-[#E5A93C]">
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
            className="rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#EF4444]/15 hover:text-[#FCA5A5]"
            title="删除节点 (Delete)"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </NodeToolbar>

      <NodeToolbar isVisible={showInlineEditor} position={inlinePosition} offset={12}>
        <NodeInlineQuickEditor
          nodeId={nodeId}
          data={data}
          onClose={() => setInlineExpanded(false)}
        />
      </NodeToolbar>
    </>
  );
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
      className={`w-[244px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#22C55E] ring-1 ring-[#22C55E]/40' : 'border-[#22C55E]/40'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#86EFAC]">
          <Zap className="h-3.5 w-3.5 text-[#22C55E]" />
          {data.label || '触发器 / 开始'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#7C8496]">START</span>
      </div>
      <div className="space-y-1.5 p-3 text-[11px]">
        <div className="flex items-center justify-between text-[#D1D5DB]">
          <span className="text-[#7C8496]">模式</span>
          <span className="font-medium">{modeLabel}</span>
        </div>
        {mode === 'schedule' && data.cronExpr && (
          <div className="rounded-lg bg-[#090A0D] px-2.5 py-1.5 font-mono-tabular text-[10px] text-[#9CA3AF]">
            {data.cronExpr}
          </div>
        )}
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="flow-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#22C55E]"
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
      className={`w-[276px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#E5A93C] ring-1 ring-[#E5A93C]/40' : 'border-[#E5A93C]/40'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
      />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FDE68A]">
          <Bot className="h-3.5 w-3.5 text-[#E5A93C]" />
          {data.label || 'LLM 大模型节点'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#E5A93C]">LLM</span>
      </div>
      <div className="space-y-2 p-3 text-[11px]">
        <div className="truncate font-mono-tabular text-[10px] text-[#7C8496]">
          {data.modelId || 'gemini-3-flash-preview'}
        </div>
        <div className="line-clamp-3 rounded-lg bg-[#090A0D] px-2.5 py-2 leading-relaxed text-[#9CA3AF]">
          {data.systemPrompt || data.userTemplate || '点击右侧面板配置提示词，或点运行测试输出'}
        </div>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="llm-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#E5A93C]"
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
      className={`w-[260px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#F59E0B] ring-1 ring-[#F59E0B]/40' : 'border-[#F59E0B]/40'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
      />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FCD34D]">
          <GitBranch className="h-3.5 w-3.5 text-[#F59E0B]" />
          {data.label || 'IF / ELSE 条件分支'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#7C8496]">IF/ELSE</span>
      </div>
      <div className="space-y-2 p-3 text-[11px]">
        <div className="rounded-lg bg-[#090A0D] px-2.5 py-2 font-mono-tabular text-[#E5E7EB]">
          {data.field || 'qa_score'} {data.operator || '>='} {data.value || '8.0'}
        </div>
        <div className="flex items-center justify-between text-[10px]">
          <span
            className={
              activeBranch === 'true-out'
                ? 'font-semibold text-[#22C55E]'
                : 'text-[#86EFAC]/70'
            }
          >
            {activeBranch === 'true-out' ? '● TRUE 命中' : 'TRUE ↗'}
          </span>
          <span
            className={
              activeBranch === 'false-out'
                ? 'font-semibold text-[#EF4444]'
                : 'text-[#FCA5A5]/70'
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
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#22C55E]"
        title="条件成立 (true-out)"
      />
      <Handle
        id="false-out"
        type="source"
        position={Position.Right}
        style={{ top: '72%' }}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#EF4444]"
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
      className={`w-[268px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#A78BFA] ring-1 ring-[#A78BFA]/40' : 'border-[#A78BFA]/40'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
      />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DDD6FE]">
          <Braces className="h-3.5 w-3.5 text-[#A78BFA]" />
          {data.label || '代码与数据转换'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#7C8496]">CODE</span>
      </div>
      <div className="p-3">
        <pre className="line-clamp-3 overflow-hidden rounded-lg bg-[#090A0D] p-2 font-mono-tabular text-[10px] text-[#9CA3AF]">
          {data.codeBody || 'return { ...input, ready: true };'}
        </pre>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="code-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#A78BFA]"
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
      className={`w-[232px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#38BDF8] ring-1 ring-[#38BDF8]/40' : 'border-[#38BDF8]/35'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="branch-a"
        type="target"
        position={Position.Left}
        style={{ top: '36%' }}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
        title="分支 A (branch-a)"
      />
      <Handle
        id="branch-b"
        type="target"
        position={Position.Left}
        style={{ top: '70%' }}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#A78BFA]"
        title="分支 B (branch-b)"
      />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#BAE6FD]">
          <GitMerge className="h-3.5 w-3.5 text-[#38BDF8]" />
          {data.label || '数据聚合 Merge'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#7C8496]">MERGE</span>
      </div>
      <div className="p-3 text-[11px] text-[#9CA3AF]">
        策略：<span className="font-mono-tabular text-[#F3F4F6]">{data.mergeMode || 'combine'}</span>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="merge-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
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
      className={`w-[268px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors ${
        selected ? 'border-[#38BDF8] ring-1 ring-[#38BDF8]/40' : 'border-[#38BDF8]/40'
      }`}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
      />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#BAE6FD]">
          <Globe className="h-3.5 w-3.5 text-[#38BDF8]" />
          {data.label || 'HTTP / Webhook 请求'}
        </span>
        <span className="font-mono-tabular text-[10px] text-[#38BDF8]">
          {data.method || 'POST'}
        </span>
      </div>
      <div className="p-3">
        <div className="truncate rounded-lg bg-[#090A0D] px-2.5 py-2 font-mono-tabular text-[10px] text-[#9CA3AF]">
          {data.endpointUrl || 'https://api.example.com/webhook'}
        </div>
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="http-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
      />
    </div>
  );
}

export function CustomModuleNode({ id, data, selected }: NodeProps<Node<CustomNodeData>>) {
  const accent = data.accentColor || '#E5A93C';
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label={`${data.label || '自定义模块'}节点，按 Enter 打开属性面板`}
      onKeyDown={(event) =>
        activateNodeFromKeyboard(event, () => data.onSelectNode?.(id))
      }
      className="w-[256px] overflow-hidden rounded-2xl border bg-[#13151C] text-[#F3F4F6] shadow-[0_14px_38px_rgba(0,0,0,0.45)] transition-colors"
      style={{
        borderColor: selected ? accent : 'rgba(255,255,255,0.12)',
        boxShadow: selected ? `0 0 0 1px ${accent}55` : undefined,
      }}
    >
      <LovartNodeToolbar nodeId={id} selected={Boolean(selected)} data={data} />
      <Handle
        id="flow-in"
        type="target"
        position={Position.Left}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D] !bg-[#38BDF8]"
      />
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#181B24] px-3.5 py-2.5">
        <span className="inline-flex items-center gap-1.5 truncate text-xs font-semibold text-[#F3F4F6]">
          <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: accent }} />
          <span className="truncate">{data.label || '自定义节点'}</span>
        </span>
        <span
          className="ml-2 shrink-0 font-mono-tabular text-[10px]"
          style={{ color: accent }}
        >
          {data.badge || 'CUSTOM'}
        </span>
      </div>
      <div className="p-3 text-[11px] text-[#9CA3AF]">
        {data.promptText ? (
          <div className="line-clamp-3 rounded-lg bg-[#090A0D] p-2 text-[#D1D5DB]">
            {data.promptText}
          </div>
        ) : (
          <div className="text-[#7C8496]">点击右侧面板配置或运行测试</div>
        )}
      </div>
      <NodeExecutionFooter runState={data.runState} />
      <Handle
        id="flow-out"
        type="source"
        position={Position.Right}
        className="!h-3.5 !w-3.5 !border-2 !border-[#090A0D]"
        style={{ backgroundColor: accent }}
      />
    </div>
  );
}
