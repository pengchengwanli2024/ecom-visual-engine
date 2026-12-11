import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Loader2,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { AGENT_PERSONA_PRESETS } from '../constants/models';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  AgentChatMessage,
  CanvasCheckupIssue,
  SkuProject,
} from '../types/workbench';

interface CanvasAgentPanelProps {
  sku: SkuProject;
  onSelectTask: (taskId: string) => void;
  onClose: () => void;
}

const QUICK_PROMPTS = [
  '新建一套 1 主图 + 2 场景图 + 1 条 9:16 环绕视频的工作流',
  '追加 2 个微距材质细节节点并连接至 Shopify 同步网关',
  '统一所有场景图光影，强化品牌主色与高端质感',
  '将全套文案转为德语专业参数风并校对安全区',
];

export function CanvasAgentPanel({
  sku,
  onSelectTask,
  onClose,
}: CanvasAgentPanelProps) {
  const {
    agentConfig,
    connectors,
    sendCanvasAgentChat,
    applyCanvasAgentActions,
    runCanvasCheckup,
    updateTask,
    enqueueTask,
    setEngineDrawerOpen,
    setNotice,
  } = useWorkbenchStore();

  const [tab, setTab] = useState<'chat' | 'checkup'>('chat');
  const [messages, setMessages] = useState<AgentChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: `${
        AGENT_PERSONA_PRESETS.find((p) => p.key === agentConfig.persona)?.label ||
        'Design Agent'
      }已就绪 · 直接输入指令编辑「${sku.sku_code}」画布节点或切换「体检」。`,
      created_at: new Date().toISOString(),
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [applyingMsgId, setApplyingMsgId] = useState<string | null>(null);

  // Checkup state
  const [checking, setChecking] = useState(false);
  const [checkupResult, setCheckupResult] = useState<{
    score: number;
    summary: string;
    issues: CanvasCheckupIssue[];
  } | null>(null);
  const [fixedIssueIds, setFixedIssueIds] = useState<Set<string>>(new Set());

  const enabledToolCount = connectors.filter((c) => c.enabled).length;

  const handleSend = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || sending) return;

    const userMsg: AgentChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content,
      created_at: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!textOverride) setInput('');
    setSending(true);

    try {
      const result = await sendCanvasAgentChat(
        sku.id,
        content,
        nextHistory.map((m) => ({ role: m.role, content: m.content }))
      );
      if (result) {
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content: result.reply,
            actions: result.actions,
            applied: false,
            created_at: new Date().toISOString(),
          },
        ]);
      }
    } finally {
      setSending(false);
    }
  };

  const handleApplyActions = async (msg: AgentChatMessage) => {
    if (!msg.actions?.length) return;
    setApplyingMsgId(msg.id);
    try {
      const ok = await applyCanvasAgentActions(sku.id, msg.actions);
      if (ok) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, applied: true } : m))
        );
      }
    } finally {
      setApplyingMsgId(null);
    }
  };

  const handleRunCheckup = async () => {
    setChecking(true);
    setFixedIssueIds(new Set());
    try {
      const res = await runCanvasCheckup(sku.id);
      if (res) {
        setCheckupResult(res);
      }
    } finally {
      setChecking(false);
    }
  };

  const handleApplyCheckupFix = async (issue: CanvasCheckupIssue) => {
    if (!issue.task_id || !issue.auto_fix) return;
    const fix = issue.auto_fix;
    await updateTask(issue.task_id, {
      ...(fix.positive_prompt ? { positive_prompt: fix.positive_prompt } : {}),
      ...(fix.safe_area ? { safe_area: fix.safe_area } : {}),
      ...(fix.camera_movement !== undefined
        ? { camera_movement: fix.camera_movement }
        : {}),
    });
    if (fix.enqueue) {
      await enqueueTask(issue.task_id);
    }
    setFixedIssueIds((prev) => new Set(prev).add(issue.id));
    setNotice({ type: 'info', text: `已应用体检修复：${issue.issue}` });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <aside
      aria-label="Design Agent 面板"
      className="absolute inset-x-2 bottom-16 top-16 z-30 flex w-auto flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] sm:left-auto sm:bottom-4 sm:right-4 sm:top-[4.5rem] sm:w-[364px]"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
            <Bot className="h-4 w-4 text-[var(--ef-ink)]" />
            Design Agent
          </div>
          <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
            {agentConfig.model_id} · {agentConfig.thinking_level} · {enabledToolCount} 插件
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setEngineDrawerOpen(true, 'engine')}
            title="配置 Agent 与连接器"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭 Agent 面板"
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="flex border-b border-[var(--ef-border)] px-4">
        <button
          type="button"
          onClick={() => setTab('chat')}
          className={`relative mr-5 inline-flex items-center gap-1.5 py-2.5 text-xs font-medium transition-colors ${
            tab === 'chat'
              ? 'font-semibold text-[var(--ef-ink)]'
              : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          对话控画布
          {tab === 'chat' && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--ef-ink)]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab('checkup')}
          className={`relative inline-flex items-center gap-1.5 py-2.5 text-xs font-medium transition-colors ${
            tab === 'checkup'
              ? 'font-semibold text-[var(--ef-ink)]'
              : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5 text-[var(--ef-verified)]" />
          画布体检
          {tab === 'checkup' && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--ef-ink)]" />
          )}
        </button>
      </div>

      {tab === 'chat' ? (
        <>
          <div className="flex-1 space-y-3 overflow-y-auto p-3.5 text-xs">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`max-w-[92%] rounded-xl px-3 py-2.5 leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                  }`}
                >
                  {msg.content}
                </div>

                {msg.actions && msg.actions.length > 0 && (
                  <div className="mt-2 w-[92%] space-y-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-2.5">
                    <div className="text-[10px] font-semibold text-[var(--ef-ink)]">
                      可执行操作 ({msg.actions.length})
                    </div>
                    {msg.actions.map((act, i) => (
                      <div
                        key={i}
                        className="text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]"
                      >
                        · {act.summary}
                      </div>
                    ))}
                    <button
                      type="button"
                      disabled={msg.applied || applyingMsgId === msg.id}
                      onClick={() => void handleApplyActions(msg)}
                      className={`mt-1 inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                        msg.applied
                          ? 'bg-[var(--ef-verified-bg)] text-[var(--ef-verified)]'
                          : 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]'
                      } disabled:opacity-70`}
                    >
                      {applyingMsgId === msg.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : msg.applied ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <Wand2 className="h-3 w-3" />
                      )}
                      {msg.applied ? '已应用' : '应用到画布'}
                    </button>
                  </div>
                )}
              </div>
            ))}

            {sending && (
              <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] text-[var(--ef-ink-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-accent)]" />
                正在分析画布拓扑...
              </div>
            )}
          </div>

          {/* Quick Prompt Suggestions */}
          <div className="border-t border-[var(--ef-border)] px-3.5 pt-2.5">
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-2">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(q)}
                  className="shrink-0 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[10px] text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* Input Dock */}
          <div className="flex items-end gap-2 border-t border-[var(--ef-border)] p-3">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="输入画布指令..."
              className="flex-1 resize-none rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
            />
            <button
              type="button"
              disabled={sending || !input.trim()}
              onClick={() => void handleSend()}
              aria-label="发送指令"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </>
      ) : (
        /* Canvas Checkup Tab */
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="border-b border-[var(--ef-border)] p-3.5">
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleRunCheckup()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-3 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
            >
              {checking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              {checking ? '体检中...' : '运行全局体检'}
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-3.5 text-xs">
            {checkupResult ? (
              <>
                <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[11px] text-[var(--ef-ink-muted)]">健康评分</span>
                    <span className="font-mono-tabular text-lg font-semibold text-[var(--ef-ink)]">
                      {checkupResult.score} / 100
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                    {checkupResult.summary}
                  </p>
                </div>

                {checkupResult.issues.map((issue) => {
                  const fixed = fixedIssueIds.has(issue.id);
                  return (
                    <div
                      key={issue.id}
                      className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5">
                          <AlertTriangle
                            className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                              issue.severity === 'high'
                                ? 'text-[var(--ef-blocked)]'
                                : issue.severity === 'medium'
                                ? 'text-[var(--ef-accent)]'
                                : 'text-[var(--ef-ink-muted)]'
                            }`}
                          />
                          <span className="font-medium text-[var(--ef-ink)]">
                            {issue.issue}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {issue.category}
                        </span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                        {issue.suggestion}
                      </p>
                      <div className="flex items-center gap-2 pt-0.5">
                        {issue.task_id && (
                          <button
                            type="button"
                            onClick={() => onSelectTask(issue.task_id!)}
                            className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[10px] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                          >
                            定位节点
                          </button>
                        )}
                        {issue.task_id && issue.auto_fix && (
                          <button
                            type="button"
                            disabled={fixed}
                            onClick={() => void handleApplyCheckupFix(issue)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] font-medium ${
                              fixed
                                ? 'bg-[var(--ef-verified-bg)] text-[var(--ef-verified)]'
                                : 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]'
                            }`}
                          >
                            {fixed ? '已修复' : '一键修复'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </>
            ) : (
              <div className="flex h-44 flex-col items-center justify-center text-center text-[var(--ef-ink-muted)]">
                <ShieldCheck className="h-6 w-6 opacity-45" />
                <div className="mt-2 text-xs">点击上方按钮运行体检</div>
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
