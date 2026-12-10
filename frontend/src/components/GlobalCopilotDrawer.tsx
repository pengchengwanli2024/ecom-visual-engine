import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Compass,
  Info,
  Loader2,
  Send,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  sendCopilotChat,
  type CopilotActionItem,
  type CopilotRationaleItem,
} from '../api/copilot';
import {
  useWorkbenchStore,
  type WorkbenchView,
} from '../store/useWorkbenchStore';

interface ChatEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  rationale?: CopilotRationaleItem[];
  actions?: CopilotActionItem[];
  followUps?: string[];
  mode?: 'live-llm' | 'local-advisor';
  contextLabel?: string;
}

function renderFormattedLine(line: string, lineIndex: number) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <span key={lineIndex}>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return (
            <strong key={idx} className="font-semibold text-[var(--ef-ink)]">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <code
              key={idx}
              className="mx-0.5 rounded bg-[var(--ef-surface)] px-1 py-0.5 font-mono-tabular text-[11px] text-[var(--ef-accent)]"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </span>
  );
}

const VIEW_LABELS: Record<WorkbenchView, string> = {
  matrix: '批量矩阵',
  canvas: '节点画布',
  studio: '精修排版台',
  brands: '品牌基因',
  assets: '调研素材',
  commerce: '经营测算',
  intel: '运营智能',
  settings: '系统设置',
};

const QUICK_PROMPTS_BY_VIEW: Record<WorkbenchView, string[]> = {
  matrix: [
    '盘点当前批次状态并告诉我下一步该做什么',
    '为什么现在是本地预览模式？怎么切到真实 AI 出图？',
    '如何批量编辑、删除或统一更换品牌基因？',
  ],
  canvas: [
    '解释当前工作流节点的执行顺序和优化建议',
    '节点直编和右侧高级属性分别怎么用？',
    '帮我重新规划当前 SKU 的 10 格分镜',
  ],
  studio: [
    '点评当前精修画面，给出一键加角标和底条方案',
    '帮我加一套 Ozon 俄语热卖角标和卢布价格卡',
    '底图自带的文字怎么快速遮盖或擦除替换？',
  ],
  brands: [
    '如何配置一套高转化跨境品牌基因包？',
    '品牌配色与布光规则怎样影响后续出图？',
  ],
  assets: [
    '如何把采集的竞品图和卖点导入当前 SKU？',
    '国内网络下选品调研怎么提速？',
  ],
  commerce: [
    '怎么用贡献毛利测算判断是否值得上架？',
    '为什么经营概览提示「暂不生成经营结论」？',
  ],
  intel: [
    '运营智能里的异常重试和复盘建议怎么看？',
    '毛利率偏低时应该先调价还是优化主图？',
  ],
  settings: [
    '诊断当前 AI 引擎配置和 .env 怎么填',
    'Linux Docker 怎么连接宿主机的 Ollama 或 ComfyUI？',
  ],
};

export function GlobalCopilotDrawer() {
  const {
    activeView,
    skus,
    tasks,
    selectedSkuId,
    selectedTaskId,
    isCopilotOpen,
    copilotSeedPrompt,
    copilotContextNodeId,
    setCopilotOpen,
    clearCopilotSeedPrompt,
    setActiveView,
    setNewSkuModalOpen,
    setEditingSkuId,
    setEngineDrawerOpen,
    dispatchStudioAction,
    runVlmPlan,
    setNotice,
  } = useWorkbenchStore();

  const activeSku = useMemo(
    () => skus.find((item) => item.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );

  const activeTask = useMemo(() => {
    if (selectedTaskId) {
      const hit = tasks.find((t) => t.id === selectedTaskId);
      if (hit) return hit;
    }
    if (!activeSku) return null;
    return (
      tasks.find(
        (t) =>
          t.sku_id === activeSku.id &&
          t.task_type !== 'video' &&
          Boolean(t.output_url)
      ) ?? null
    );
  }, [tasks, selectedTaskId, activeSku]);

  const contextSummary = useMemo(() => {
    const parts = [VIEW_LABELS[activeView] || activeView];
    if (activeSku) parts.push(`${activeSku.sku_code} · ${activeSku.product_name}`);
    if (activeView === 'studio' && activeTask) {
      const txtCount = activeTask.prompt_payload.text_layers?.length ?? 2;
      const elCount = activeTask.prompt_payload.design_elements?.length ?? 0;
      parts.push(`${activeTask.title} (${txtCount}字/${elCount}饰)`);
    } else if (activeView === 'canvas' && copilotContextNodeId) {
      parts.push(`节点 ${copilotContextNodeId}`);
    }
    return parts.join(' / ');
  }, [activeView, activeSku, activeTask, copilotContextNodeId]);

  const [messages, setMessages] = useState<ChatEntry[]>([
    {
      id: 'copilot_welcome',
      role: 'assistant',
      content:
        '你好，我是 **EcomFlow AI 副驾驶**。我会实时感知你当前所在的页面、SKU 批次、精修图层和 AI 引擎运行状态。无论你想优化主图排版、排查出图配置，还是做上架决策，都可以直接问我，我会附带「决策依据」和一键执行按钮。',
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [executedIds, setExecutedIds] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const handleSend = useCallback(
    async (textOverride?: string) => {
      const content = (textOverride ?? input).trim();
      if (!content || sending) return;

      const userEntry: ChatEntry = {
        id: `u_${Date.now()}`,
        role: 'user',
        content,
      };
      const nextHistory = [...messages, userEntry];
      setMessages(nextHistory);
      if (!textOverride) setInput('');
      setSending(true);

      try {
        const result = await sendCopilotChat({
          message: content,
          history: nextHistory
            .filter((item) => item.id !== 'copilot_welcome')
            .slice(-8)
            .map((item) => ({ role: item.role, content: item.content })),
          context: {
            active_view: activeView,
            sku_id: activeSku?.id ?? null,
            task_id: activeTask?.id ?? null,
            selected_node_id: copilotContextNodeId,
          },
        });
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content: result.reply,
            rationale: result.rationale,
            actions: result.actions,
            followUps: result.follow_ups,
            mode: result.mode,
            contextLabel: result.context_label,
          },
        ]);
      } catch (error) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            role: 'assistant',
            content:
              error instanceof Error
                ? `请求失败：${error.message}。请确认当前账号已登录，或刷新后重试。`
                : 'AI 副驾驶暂时无法响应，请稍后重试。',
          },
        ]);
      } finally {
        setSending(false);
      }
    },
    [
      activeSku?.id,
      activeTask?.id,
      activeView,
      copilotContextNodeId,
      input,
      messages,
      sending,
    ]
  );

  // Auto-send seeded prompt when opened from Studio / Node toolbar
  useEffect(() => {
    if (isCopilotOpen && copilotSeedPrompt) {
      const prompt = copilotSeedPrompt;
      clearCopilotSeedPrompt();
      void handleSend(prompt);
    }
  }, [clearCopilotSeedPrompt, copilotSeedPrompt, handleSend, isCopilotOpen]);

  // Auto-scroll to latest message
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  // Escape closes drawer
  useEffect(() => {
    if (!isCopilotOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCopilotOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isCopilotOpen, setCopilotOpen]);

  const executeAction = async (msgId: string, action: CopilotActionItem) => {
    const key = `${msgId}:${action.id}`;
    switch (action.kind) {
      case 'navigate': {
        const targetView = action.payload.view as WorkbenchView | undefined;
        if (targetView) setActiveView(targetView);
        break;
      }
      case 'open_new_sku':
        setActiveView('matrix');
        setNewSkuModalOpen(true);
        break;
      case 'open_edit_sku': {
        const targetSkuId =
          String(action.payload.sku_id || '') || activeSku?.id || null;
        if (targetSkuId) {
          setActiveView('matrix');
          setEditingSkuId(targetSkuId);
        }
        break;
      }
      case 'open_engine_settings':
        setEngineDrawerOpen(true, 'engine');
        break;
      case 'studio_add_element':
        if (activeView !== 'studio') setActiveView('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'add_element',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: `已通过 AI 副驾驶添加：${action.label}` });
        break;
      case 'studio_add_text':
        if (activeView !== 'studio') setActiveView('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'add_text',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: `已通过 AI 副驾驶新增文字层` });
        break;
      case 'studio_update_title':
        if (activeView !== 'studio') setActiveView('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'update_title',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: `已更新精修台主标题` });
        break;
      case 'studio_apply_preset':
        if (activeView !== 'studio') setActiveView('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'apply_preset',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: '已套用高转化首图装饰套装到画布' });
        break;
      case 'plan_sku': {
        const targetSkuId =
          String(action.payload.sku_id || '') || activeSku?.id;
        if (targetSkuId) {
          await runVlmPlan(targetSkuId, Boolean(action.payload.auto_enqueue));
        }
        break;
      }
    }
    setExecutedIds((prev) => ({ ...prev, [key]: true }));
  };

  if (!isCopilotOpen) return null;

  const quickPrompts =
    QUICK_PROMPTS_BY_VIEW[activeView] || QUICK_PROMPTS_BY_VIEW.matrix;

  return (
    <aside
      role="complementary"
      aria-label="EcomFlow AI 副驾驶"
      className="fixed bottom-0 right-0 top-13 z-40 flex w-full flex-col border-l border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[-16px_0_48px_rgba(0,0,0,0.34)] sm:w-[404px]"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[#E5A93C]/18 text-[#E5A93C]">
            <Sparkles className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
              EcomFlow AI 副驾驶
              <span className="rounded bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 font-mono-tabular text-[9px] text-[var(--ef-ink-muted)]">
                ⌘J
              </span>
            </div>
            <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
              实时感知上下文 · 决策依据 · 一键执行
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              setMessages((prev) => (prev.length > 0 ? [prev[0]] : prev))
            }
            title="清空对话"
            aria-label="清空 AI 副驾驶对话"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setCopilotOpen(false)}
            aria-label="关闭 AI 副驾驶"
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live Context Strip */}
      <div className="flex items-center gap-1.5 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-1.5 text-[10px] text-[var(--ef-ink-secondary)]">
        <Compass className="h-3 w-3 shrink-0 text-[#E5A93C]" />
        <span className="shrink-0 font-medium text-[var(--ef-ink-muted)]">
          当前上下文：
        </span>
        <span className="truncate font-medium text-[var(--ef-ink)]">
          {contextSummary}
        </span>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col gap-2 ${
              msg.role === 'user' ? 'items-end' : 'items-start'
            }`}
          >
            <div
              className={`max-w-[94%] whitespace-pre-line rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                msg.role === 'user'
                  ? 'border border-[#E5A93C]/40 bg-[#E5A93C]/16 text-[var(--ef-ink)]'
                  : 'border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
              }`}
            >
              {msg.role === 'assistant' && msg.mode && (
                <div className="mb-1 flex items-center gap-1.5 text-[10px] text-[var(--ef-ink-muted)]">
                  <Bot className="h-3 w-3 text-[#E5A93C]" />
                  <span>
                    {msg.mode === 'live-llm'
                      ? '在线大模型深度分析'
                      : '基于工作台实时数据的智能顾问'}
                  </span>
                </div>
              )}
              <div className="space-y-1">
                {msg.content.split('\n').map((line, i) => (
                  <p key={i}>{renderFormattedLine(line, i)}</p>
                ))}
              </div>
            </div>

            {/* Decision Rationale Cards */}
            {msg.rationale && msg.rationale.length > 0 && (
              <div className="w-[94%] space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--ef-ink-muted)]">
                  决策依据 ({msg.rationale.length})
                </div>
                {msg.rationale.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ef-ink)]">
                        {item.tone === 'good' ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0 text-[#22C55E]" />
                        ) : item.tone === 'warn' ? (
                          <AlertTriangle className="h-3 w-3 shrink-0 text-[#F59E0B]" />
                        ) : (
                          <Info className="h-3 w-3 shrink-0 text-[#38BDF8]" />
                        )}
                        {item.title}
                      </span>
                      {item.metric && (
                        <span className="shrink-0 rounded bg-[var(--ef-surface)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                          {item.metric}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                      {item.detail}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {/* Executable One-Click Action Chips */}
            {msg.actions && msg.actions.length > 0 && (
              <div className="flex w-[94%] flex-wrap gap-1.5">
                {msg.actions.map((act) => {
                  const done = Boolean(executedIds[`${msg.id}:${act.id}`]);
                  return (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() => void executeAction(msg.id, act)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                        done
                          ? 'border-[#22C55E]/40 bg-[#22C55E]/12 text-[#15803D] dark:text-[#86EFAC]'
                          : 'border-[#E5A93C]/45 bg-[#E5A93C]/15 text-[var(--ef-ink)] hover:bg-[#E5A93C]/25'
                      }`}
                    >
                      {done ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <Wand2 className="h-3 w-3 text-[#E5A93C]" />
                      )}
                      {done ? `已执行 · ${act.label}` : act.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Follow-up suggestions */}
            {msg.followUps && msg.followUps.length > 0 && (
              <div className="flex w-[94%] flex-wrap gap-1">
                {msg.followUps.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={sending}
                    onClick={() => void handleSend(q)}
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-left text-[10px] text-[var(--ef-ink-secondary)] hover:border-[#E5A93C]/50 hover:text-[var(--ef-ink)]"
                  >
                    ↳ {q}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}

        {sending && (
          <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] text-[var(--ef-ink-secondary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
            正在结合当前页面数据整理决策依据…
          </div>
        )}
      </div>

      {/* Contextual Quick Prompts */}
      <div className="border-t border-[var(--ef-border)] px-3.5 py-2">
        <div className="flex flex-wrap gap-1.5">
          {quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={sending}
              onClick={() => void handleSend(prompt)}
              className="max-w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-left text-[10px] leading-snug text-[var(--ef-ink-secondary)] hover:border-[#E5A93C] hover:text-[var(--ef-ink)] disabled:opacity-50"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>

      {/* Chat Input */}
      <div className="flex items-end gap-2 border-t border-[var(--ef-border)] p-3">
        <textarea
          rows={2}
          aria-label="向 AI 副驾驶提问或下达操作指令"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void handleSend();
            }
          }}
          placeholder="随时提问或下指令，如：加一个俄语促销角标 / 排查为什么还是离线预览..."
          className="min-w-0 flex-1 resize-none rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:border-[#E5A93C] focus:outline-none"
        />
        <button
          type="button"
          disabled={sending || !input.trim()}
          onClick={() => void handleSend()}
          aria-label="发送消息给 AI 副驾驶"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E5A93C] text-[#111827] hover:bg-[#EEB854] disabled:opacity-45"
        >
          {sending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
        </button>
      </div>
    </aside>
  );
}
