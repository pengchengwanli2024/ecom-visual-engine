import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CloudUpload,
  Compass,
  HelpCircle,
  Languages,
  Layers,
  Loader2,
  Paintbrush,
  RotateCcw,
  Send,
  Server,
  Sparkles,
  Wand2,
  Workflow,
  X,
} from 'lucide-react';
import { getLanguageConfig } from '../constants/localization';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  GeneratedWorkflowSpec,
  SkuProject,
  WorkflowArchitectChatMessage,
  WorkflowCapabilityGap,
  WorkflowChecklistItem,
} from '../types/workbench';
import { InfoTip } from './InfoTip';

interface WorkflowArchitectModalProps {
  sku: SkuProject;
  onCommitted: () => void;
  onClose: () => void;
}

const STARTER_SCENARIOS = [
  {
    tag: '模糊需求引导',
    prompt: '我想给这款产品做一套高转化的跨境电商视觉方案，但还没想好具体要哪些图和视频',
  },
  {
    tag: '逻辑纠偏演示',
    prompt: '帮我做一套中东阿语图，让AI直接把大段阿语卖点文字画在图片左边，再出条1:1的TikTok竖屏视频',
  },
  {
    tag: '能力边界识别',
    prompt: '帮我生成3张场景图+1条带真人英语配音的60秒口播视频，再自动投放Meta广告并同步ERP库存',
  },
  {
    tag: '明确需求速建',
    prompt: '德国工业风：1张主图、2张德语参数场景图、1张微距细节图，首帧串联1条9:16视频并同步到Shopify',
  },
];

const ENTRY_LABELS: Record<
  NonNullable<WorkflowCapabilityGap['recommended_entry']>,
  string
> = {
  comfy: '打开 ComfyUI 自定义 JSON 引擎',
  mcp: '打开 MCP / n8n / Dify 连接器',
  oauth: '打开外部集成与 OAuth 配置',
  studio: '前往精修排版台 (Konva/重绘)',
  extractor: '前往竞品调研与媒体提取',
};

const TASK_TYPE_LABELS: Record<string, string> = {
  main: '主图',
  scene: '场景',
  detail: '细节',
  video: '视频',
};

export function WorkflowArchitectModal({
  sku,
  onCommitted,
  onClose,
}: WorkflowArchitectModalProps) {
  const {
    sendWorkflowArchitectChat,
    commitWorkflowSpec,
    setEngineDrawerOpen,
    setActiveView,
    setAssetHubTab,
  } = useWorkbenchStore();

  const [mode, setMode] = useState<'replace' | 'append'>('replace');
  const [autoEnqueue, setAutoEnqueue] = useState(false);
  const [messages, setMessages] = useState<WorkflowArchitectChatMessage[]>([
    {
      id: 'architect_welcome',
      role: 'assistant',
      content: `描述「${sku.sku_code} · ${sku.product_name}」的视觉产出目标，确认后一键写入画布。`,
      created_at: new Date().toISOString(),
    },
  ]);
  const [input, setInput] = useState('');
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [committingMsgId, setCommittingMsgId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [messages, sending]);

  // Reset conversation if user switches SKU while modal is open
  useEffect(() => {
    setMessages([
      {
        id: `architect_welcome_${sku.id}`,
        role: 'assistant',
        content: `描述「${sku.sku_code} · ${sku.product_name}」的视觉产出目标，确认后一键写入画布。`,
        created_at: new Date().toISOString(),
      },
    ]);
    setSelectedOptions({});
    setInput('');
  }, [sku.id, sku.sku_code, sku.product_name]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const latestTurn = [...messages].reverse().find((m) => m.turn)?.turn;
  const latestChecklist: WorkflowChecklistItem[] = latestTurn?.checklist || [];
  const latestStage = latestTurn?.stage || 'clarifying';
  const latestAssistantMsgId = [...messages]
    .reverse()
    .find((m) => m.role === 'assistant')?.id;

  const handleJumpEntry = (
    entry: NonNullable<WorkflowCapabilityGap['recommended_entry']>
  ) => {
    if (entry === 'comfy') {
      setEngineDrawerOpen(true, 'workflows');
    } else if (entry === 'mcp') {
      setEngineDrawerOpen(true, 'connectors');
    } else if (entry === 'oauth') {
      setEngineDrawerOpen(true, 'oauth');
    } else if (entry === 'studio') {
      onClose();
      setActiveView('studio');
    } else if (entry === 'extractor') {
      onClose();
      setActiveView('assets');
      setAssetHubTab('extractor');
    }
  };

  const handleReset = () => {
    setMessages([
      {
        id: `architect_welcome_${Date.now()}`,
        role: 'assistant',
        content: `已开启新一轮工作流规划对话。请告诉我你希望为「${sku.product_name}」实现什么业务目标？我会按苏格拉底式引导与你逐步确认后再构建节点流。`,
        created_at: new Date().toISOString(),
      },
    ]);
    setSelectedOptions({});
    setInput('');
  };

  const handleSend = async (explicitContent?: string) => {
    if (sending) return;

    const latestQuestions = latestTurn?.questions || [];
    const selectedParts = latestQuestions
      .filter((q) => selectedOptions[q.id])
      .map((q) => `${q.question} -> ${selectedOptions[q.id]}`);

    const typed = (explicitContent ?? input).trim();
    const combined = explicitContent
      ? typed
      : [
          ...selectedParts,
          ...(typed ? [selectedParts.length > 0 ? `补充说明：${typed}` : typed] : []),
        ].join('\n');

    if (!combined) return;

    const userMsg: WorkflowArchitectChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: combined,
      created_at: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setSelectedOptions({});
    setSending(true);

    try {
      // Send only user turns and actual assistant dialogue turns (skip static welcome)
      const apiMessages = nextHistory
        .filter((m) => !m.id.startsWith('architect_welcome'))
        .map((m) => ({ role: m.role, content: m.content }));
      const turn = await sendWorkflowArchitectChat(sku.id, apiMessages, mode);
      if (turn) {
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content: turn.assistant_message,
            turn,
            committed: false,
            created_at: new Date().toISOString(),
          },
        ]);
      }
    } finally {
      setSending(false);
    }
  };

  const handleCommitBlueprint = async (
    msgId: string,
    spec: GeneratedWorkflowSpec
  ) => {
    setCommittingMsgId(msgId);
    try {
      const res = await commitWorkflowSpec(sku.id, spec, mode, autoEnqueue);
      if (res) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? { ...m, committed: true } : m))
        );
        onCommitted();
      }
    } finally {
      setCommittingMsgId(null);
    }
  };

  const selectedCount = Object.keys(selectedOptions).length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="多轮对话工作流架构师"
      className="pointer-events-auto flex max-h-[76vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)]">
            <Compass className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                工作流架构师
              </span>
              <InfoTip
                align="left"
                content="多轮确认市场语种、产出清单、画幅串联与同步链路，发现冲突或能力边界时给出替代方案，确认后写入画布。"
              />
              <span
                className={`shrink-0 font-mono-tabular text-[10px] font-medium ${
                  latestStage === 'confirming' || latestStage === 'ready'
                    ? 'text-[var(--ef-verified)]'
                    : latestStage === 'capability_gap'
                    ? 'text-[var(--ef-blocked)]'
                    : 'text-[var(--ef-ink-muted)]'
                }`}
              >
                {latestStage === 'confirming' || latestStage === 'ready'
                  ? '待确认'
                  : latestStage === 'capability_gap'
                  ? '能力边界'
                  : '澄清中'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-0.5">
            <button
              type="button"
              onClick={() => setMode('replace')}
              className={`rounded-md px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                mode === 'replace'
                  ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
              }`}
            >
              替换画布
            </button>
            <button
              type="button"
              onClick={() => setMode('append')}
              className={`rounded-md px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                mode === 'append'
                  ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
              }`}
            >
              追加节点
            </button>
          </div>

          <button
            type="button"
            onClick={handleReset}
            title="重置对话"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[11px] text-[var(--ef-ink-secondary)] whitespace-nowrap shrink-0 hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
          >
            <RotateCcw className="h-3 w-3" />
            新对话
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭工作流对话窗口"
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live 5-Dimension Requirement Readiness Strip */}
      {latestChecklist.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5 border-b border-[var(--ef-border)] bg-[var(--ef-bg)] px-4 py-2 sm:grid-cols-5">
          {latestChecklist.map((item, idx) => (
            <div
              key={`${item.dimension}_${idx}`}
              className="min-w-0 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1.5"
            >
              <div className="flex items-center gap-1 text-[10px] font-medium">
                {item.status === 'confirmed' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--ef-verified)]" />
                ) : item.status === 'unsupported' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0 text-[var(--ef-blocked)]" />
                ) : (
                  <HelpCircle className="h-3 w-3 shrink-0 text-[var(--ef-ink-muted)]" />
                )}
                <span
                  className={`truncate ${
                    item.status === 'confirmed'
                      ? 'text-[var(--ef-ink)]'
                      : item.status === 'unsupported'
                      ? 'text-[var(--ef-blocked)]'
                      : 'text-[var(--ef-ink-secondary)]'
                  }`}
                >
                  {item.dimension}
                </span>
              </div>
              <div
                title={item.detail}
                className="mt-0.5 truncate text-[10px] text-[var(--ef-ink-muted)]"
              >
                {item.detail}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Multi-Turn Conversation Thread */}
      <div
        ref={scrollRef}
        className="flex-1 space-y-3.5 overflow-y-auto px-4 py-3.5 text-xs"
      >
        {messages.map((msg) => {
          const isLatestAssistant =
            msg.role === 'assistant' && msg.id === latestAssistantMsgId;
          const turn = msg.turn;
          const spec = turn?.proposed_spec;

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${
                msg.role === 'user' ? 'items-end' : 'items-start'
              }`}
            >
              {/* Message Bubble */}
              <div
                className={`max-w-[92%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-[var(--ef-primary)] font-medium text-[var(--ef-primary-ink)]'
                    : 'border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                }`}
              >
                {msg.content}
              </div>

              {/* Capability Gaps & Actionable Workarounds */}
              {turn && turn.capability_gaps.length > 0 && (
                <div className="mt-2.5 w-full max-w-[96%] space-y-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ef-blocked)]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    能力边界提示与替代方式（{turn.capability_gaps.length} 项）
                  </div>
                  <div className="space-y-2">
                    {turn.capability_gaps.map((gap, gIdx) => (
                      <div
                        key={gIdx}
                        className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5 text-[11px]"
                      >
                        <div className="font-medium text-[var(--ef-ink)]">
                          超出原生画布能力：{gap.requested_feature}
                        </div>
                        <div className="mt-1 text-[var(--ef-ink-secondary)]">
                          <span className="text-[var(--ef-blocked)]">原因：</span>
                          {gap.reason}
                        </div>
                        <div className="mt-1 text-[var(--ef-ink-secondary)]">
                          <span className="text-[var(--ef-verified)]">替代方案：</span>
                          {gap.workaround}
                        </div>
                        {gap.recommended_entry && (
                          <button
                            type="button"
                            onClick={() =>
                              handleJumpEntry(gap.recommended_entry!)
                            }
                            className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
                          >
                            {gap.recommended_entry === 'comfy' ? (
                              <Server className="h-3 w-3" />
                            ) : gap.recommended_entry === 'studio' ? (
                              <Paintbrush className="h-3 w-3" />
                            ) : (
                              <ArrowRight className="h-3 w-3" />
                            )}
                            {ENTRY_LABELS[gap.recommended_entry]}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Interactive Follow-up Questions */}
              {isLatestAssistant &&
                turn &&
                turn.questions.length > 0 &&
                !msg.committed && (
                  <div className="mt-2.5 w-full max-w-[96%] space-y-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ef-ink)]">
                        <HelpCircle className="h-3.5 w-3.5 text-[var(--ef-accent)]" />
                        需求确认
                      </span>
                      <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        {turn.questions.length} 项待确认
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      {turn.questions.map((q, qIdx) => {
                        const chosen = selectedOptions[q.id];
                        return (
                          <div
                            key={q.id}
                            className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5"
                          >
                            <div className="flex items-start gap-2">
                              <span className="mt-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-accent)]">
                                Q{qIdx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-[11px] font-medium text-[var(--ef-ink)]">
                                  {q.question}
                                </div>
                                {q.why_it_matters && (
                                  <div className="mt-0.5 text-[10px] text-[var(--ef-ink-muted)]">
                                    {q.why_it_matters}
                                  </div>
                                )}
                                {q.options.length > 0 && (
                                  <div className="mt-2 flex flex-wrap gap-1.5">
                                    {q.options.map((opt) => {
                                      const active = chosen === opt;
                                      return (
                                        <button
                                          key={opt}
                                          type="button"
                                          disabled={sending}
                                          onClick={() => {
                                            setSelectedOptions((prev) => {
                                              if (prev[q.id] === opt) {
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              }
                                              return { ...prev, [q.id]: opt };
                                            });
                                          }}
                                          className={`rounded-lg border px-2.5 py-1 text-[11px] text-left transition-colors ${
                                            active
                                              ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                                              : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]'
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

              {/* Confirmed Workflow Blueprint Preview & Commit Gate */}
              {turn?.ready_to_build && spec && (
                <div className="mt-2.5 w-full max-w-[96%] space-y-2.5 rounded-xl border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 text-[var(--ef-verified)]" />
                      <span className="text-xs font-semibold text-[var(--ef-ink)]">
                        已确认蓝图：{spec.workflow_name}
                      </span>
                    </div>
                    <span className="font-mono-tabular text-[10px] text-[var(--ef-verified)]">
                      {getLanguageConfig(spec.target_lang || 'zh').nameZh} ·{' '}
                      {spec.tasks.length} 节点
                    </span>
                  </div>

                  <p className="text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                    {spec.summary}
                  </p>

                  {/* Pipeline Topology Preview */}
                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-2 text-[10px] text-[var(--ef-ink-secondary)]">
                    {spec.include_source && (
                      <span className="inline-flex items-center gap-1 text-[var(--ef-ink)]">
                        <Layers className="h-3 w-3" />
                        货源输入
                      </span>
                    )}
                    {spec.include_brand && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                        <span className="text-[var(--ef-ink)]">品牌基因</span>
                      </>
                    )}
                    {spec.prompt_note && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                        <span className="text-[var(--ef-ink)]">创意剧本</span>
                      </>
                    )}
                    {spec.include_planner && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                        <span className="text-[var(--ef-accent)]">VLM 策划</span>
                      </>
                    )}
                    {spec.include_translate && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                        <span className="inline-flex items-center gap-1 text-[var(--ef-ink)]">
                          <Languages className="h-3 w-3" />
                          多语锁定
                        </span>
                      </>
                    )}
                    <ArrowRight className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                    <span className="font-mono-tabular font-semibold text-[var(--ef-verified)]">
                      {spec.tasks.length}× 生成节点
                    </span>
                    {spec.include_export && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                        <span className="inline-flex items-center gap-1 text-[var(--ef-accent)]">
                          <CloudUpload className="h-3 w-3" />
                          {spec.export_provider?.toUpperCase() || 'OAUTH'} 同步
                        </span>
                      </>
                    )}
                  </div>

                  {/* Planned Render Tasks List */}
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {spec.tasks.map((t, tIdx) => (
                      <div
                        key={tIdx}
                        className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-medium text-[var(--ef-ink)]">
                            #{tIdx + 1} {t.title}
                          </span>
                          <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                            {TASK_TYPE_LABELS[t.task_type] || t.task_type} ·{' '}
                            {t.aspect_ratio || '1:1'}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--ef-ink-muted)]">
                          <span className="truncate">
                            留白：{t.safe_area} · {t.overlay_copy_title}
                          </span>
                          {typeof t.chain_from_index === 'number' && (
                            <span className="ml-1 shrink-0 font-mono-tabular text-[var(--ef-verified)]">
                              首帧←#{t.chain_from_index + 1}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Commit Controls */}
                  {msg.committed ? (
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--ef-verified)]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已创建到节点画布
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border)] pt-2.5">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--ef-ink-secondary)]">
                        <input
                          type="checkbox"
                          checked={autoEnqueue}
                          onChange={(e) => setAutoEnqueue(e.target.checked)}
                          className="h-3.5 w-3.5 rounded"
                        />
                        创建后自动入队渲染
                      </label>

                      <button
                        type="button"
                        disabled={committingMsgId === msg.id}
                        onClick={() => void handleCommitBlueprint(msg.id, spec)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                      >
                        {committingMsgId === msg.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Workflow className="h-3.5 w-3.5" />
                        )}
                        {committingMsgId === msg.id
                          ? '创建中...'
                          : mode === 'append'
                          ? '追加到画布'
                          : '创建到画布'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* Initial Starter Scenario Cards (only before first user turn) */}
        {messages.length === 1 && (
          <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
            {STARTER_SCENARIOS.map((sc) => (
              <button
                key={sc.tag}
                type="button"
                disabled={sending}
                onClick={() => void handleSend(sc.prompt)}
                className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 text-left transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)]"
              >
                <div className="flex items-center justify-between text-[10px] font-semibold text-[var(--ef-ink)]">
                  <span>{sc.tag}</span>
                  <Sparkles className="h-3 w-3 text-[var(--ef-ink-muted)]" />
                </div>
                <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                  {sc.prompt}
                </div>
              </button>
            ))}
          </div>
        )}

        {sending && (
          <div className="flex items-center gap-2 text-[11px] text-[var(--ef-ink-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-accent)]" />
            正在规划工作流拓扑...
          </div>
        )}
      </div>

      {/* Bottom Multi-Turn Composer */}
      <div className="border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
        {selectedCount > 0 && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-2.5 py-1.5 text-[11px]">
            <span className="truncate text-[var(--ef-accent)]">
              已选 {selectedCount} 项回答
            </span>
            <button
              type="button"
              disabled={sending}
              onClick={() => void handleSend()}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--ef-primary)] px-2.5 py-1 text-[10px] font-semibold text-[var(--ef-primary-ink)] whitespace-nowrap shrink-0 hover:bg-[var(--ef-primary-hover)]"
            >
              <Wand2 className="h-3 w-3" />
              发送已选
            </button>
          </div>
        )}

        <div className="flex items-end gap-2">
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
            placeholder={
              selectedCount > 0
                ? '补充细节或按 Enter 发送...'
                : '描述视觉产出目标，按 Enter 发送...'
            }
            className="flex-1 resize-none rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2 text-xs leading-relaxed text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
          />
          <button
            type="button"
            disabled={sending || (!input.trim() && selectedCount === 0)}
            onClick={() => void handleSend()}
            className="inline-flex h-[54px] items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {sending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            发送
          </button>
        </div>
      </div>
    </div>
  );
}
