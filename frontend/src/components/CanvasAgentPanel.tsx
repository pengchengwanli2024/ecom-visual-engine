import { useState } from 'react';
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
      content: `你好，我是 ${
        AGENT_PERSONA_PRESETS.find((p) => p.key === agentConfig.persona)?.label ||
        '画布视觉 Agent'
      }。你可以直接用自然语言让我为「${sku.sku_code}」从零搭建/追加模块化节点工作流、批量修改提示词与运镜或切换语种，也可以切换到「画布体检」一键排查一致性与留白隐患。`,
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

  return (
    <aside className="absolute inset-x-2 bottom-16 top-14 z-30 flex w-auto flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#13151C]/96 backdrop-blur-md shadow-[0_20px_56px_rgba(0,0,0,0.65)] sm:left-auto sm:bottom-4 sm:right-4 sm:top-4 sm:w-[364px]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F3F4F6]">
            <Bot className="h-4 w-4 text-[#E5A93C]" />
            ChatCanvas Design Agent
          </div>
          <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[#7C8496]">
            {agentConfig.model_id} · Thinking {agentConfig.thinking_level} · {enabledToolCount} 插件就绪
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setEngineDrawerOpen(true, 'engine')}
            title="配置 Agent 人设、模型与 MCP 连接器"
            className="rounded-lg p-1.5 text-[#7C8496] hover:bg-white/10 hover:text-white"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭 Agent 面板"
            className="rounded-lg p-1 text-[#7C8496] hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="flex border-b border-white/[0.07] px-4">
        <button
          type="button"
          onClick={() => setTab('chat')}
          className={`relative mr-5 inline-flex items-center gap-1.5 py-2.5 text-xs font-medium ${
            tab === 'chat' ? 'text-[#F3F4F6]' : 'text-[#7C8496] hover:text-[#D1D5DB]'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-[#E5A93C]" />
          对话控画布
          {tab === 'chat' && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[#E5A93C]" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab('checkup')}
          className={`relative inline-flex items-center gap-1.5 py-2.5 text-xs font-medium ${
            tab === 'checkup' ? 'text-[#F3F4F6]' : 'text-[#7C8496] hover:text-[#D1D5DB]'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5 text-[#22C55E]" />
          画布体检 (Checkup)
          {tab === 'checkup' && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[#E5A93C]" />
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
                      ? 'bg-[#E5A93C]/18 text-[#F3F4F6] border border-[#E5A93C]/35'
                      : 'bg-[#090A0D] text-[#D1D5DB] border border-white/[0.07]'
                  }`}
                >
                  {msg.content}
                </div>

                {msg.actions && msg.actions.length > 0 && (
                  <div className="mt-2 w-[92%] space-y-1.5 rounded-xl border border-[#E5A93C]/35 bg-[#181B24] p-2.5">
                    <div className="text-[10px] font-medium text-[#E5A93C]">
                      可执行画布操作清单 ({msg.actions.length})
                    </div>
                    {msg.actions.map((act, i) => (
                      <div
                        key={i}
                        className="text-[11px] leading-relaxed text-[#E5E7EB]"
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
                          ? 'bg-[#22C55E]/15 text-[#86EFAC]'
                          : 'bg-[#E5A93C] text-[#090A0D] hover:bg-[#EEB854]'
                      } disabled:opacity-70`}
                    >
                      {applyingMsgId === msg.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : msg.applied ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <Wand2 className="h-3 w-3" />
                      )}
                      {msg.applied ? '已应用至当前画布' : '一键应用到画布节点'}
                    </button>
                  </div>
                )}
              </div>
            ))}

            {sending && (
              <div className="inline-flex items-center gap-2 rounded-xl border border-white/[0.07] bg-[#090A0D] px-3 py-2 text-[11px] text-[#9CA3AF]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
                Agent 正在分析 10 格分镜拓扑与品牌基因...
              </div>
            )}
          </div>

          {/* Quick Prompt Suggestions */}
          <div className="border-t border-white/[0.06] px-3.5 pt-2.5">
            <div className="flex gap-1.5 overflow-x-auto pb-2">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={sending}
                  onClick={() => void handleSend(q)}
                  className="shrink-0 rounded-lg border border-white/[0.08] bg-[#090A0D] px-2.5 py-1 text-[10px] text-[#9CA3AF] hover:border-[#E5A93C]/40 hover:text-[#F3F4F6] disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* Input Dock */}
          <div className="flex items-end gap-2 border-t border-white/[0.07] p-3">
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
              placeholder="直接指挥画布，如：把所有场景图改成晨光木质台面..."
              className="flex-1 resize-none rounded-xl border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#E5A93C] focus:outline-none"
            />
            <button
              type="button"
              disabled={sending || !input.trim()}
              onClick={() => void handleSend()}
              aria-label="发送指令"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E5A93C] text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </>
      ) : (
        /* Lovart Canvas Checkup Tab */
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="border-b border-white/[0.07] p-3.5">
            <p className="text-[11px] leading-relaxed text-[#9CA3AF]">
              一键扫描当前 SKU 全部 10 个节点，排查品牌光影一致性、RTL/多语种留白区对齐、防画面错字风险与视频首帧就绪度。
            </p>
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleRunCheckup()}
              className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-50"
            >
              {checking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              {checking ? '正在全面体检画布节点...' : '运行 Lovart 画布全局体检'}
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-3.5 text-xs">
            {checkupResult ? (
              <>
                <div className="rounded-xl border border-white/[0.08] bg-[#090A0D] p-3">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[11px] text-[#7C8496]">画布视觉健康评分</span>
                    <span className="font-mono-tabular text-lg font-semibold text-[#E5A93C]">
                      {checkupResult.score} / 100
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#D1D5DB]">
                    {checkupResult.summary}
                  </p>
                </div>

                {checkupResult.issues.map((issue) => {
                  const fixed = fixedIssueIds.has(issue.id);
                  return (
                    <div
                      key={issue.id}
                      className="space-y-2 rounded-xl border border-white/[0.08] bg-[#090A0D] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5">
                          <AlertTriangle
                            className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                              issue.severity === 'high'
                                ? 'text-[#EF4444]'
                                : issue.severity === 'medium'
                                ? 'text-[#F59E0B]'
                                : 'text-[#38BDF8]'
                            }`}
                          />
                          <span className="font-medium text-[#F3F4F6]">
                            {issue.issue}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[#7C8496]">
                          {issue.category}
                        </span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-[#9CA3AF]">
                        建议：{issue.suggestion}
                      </p>
                      <div className="flex items-center gap-2 pt-0.5">
                        {issue.task_id && (
                          <button
                            type="button"
                            onClick={() => onSelectTask(issue.task_id!)}
                            className="rounded-md border border-white/[0.1] bg-[#181B24] px-2.5 py-1 text-[10px] text-[#D1D5DB] hover:text-white"
                          >
                            定位节点
                          </button>
                        )}
                        {issue.task_id && issue.auto_fix && (
                          <button
                            type="button"
                            disabled={fixed}
                            onClick={() => void handleApplyCheckupFix(issue)}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[10px] font-medium ${
                              fixed
                                ? 'bg-[#22C55E]/15 text-[#86EFAC]'
                                : 'bg-[#E5A93C]/18 text-[#FDE68A] hover:bg-[#E5A93C]/28'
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
              <div className="flex h-44 flex-col items-center justify-center text-center text-[#7C8496]">
                <ShieldCheck className="h-6 w-6 opacity-45" />
                <div className="mt-2 text-xs">点击上方按钮开始一键体检</div>
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
