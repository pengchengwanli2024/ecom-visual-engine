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
      content: `请描述「${sku.sku_code} · ${sku.product_name}」的视觉目标。需求未明确时我会先逐轮追问并指出冲突或能力边界，全部确认后再构建工作流。`,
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
        content: `请描述「${sku.sku_code} · ${sku.product_name}」的视觉目标。需求未明确时我会先逐轮追问并指出冲突或能力边界，全部确认后再构建工作流。`,
        created_at: new Date().toISOString(),
      },
    ]);
    setSelectedOptions({});
    setInput('');
  }, [sku.id]);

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
    <div className="pointer-events-auto flex max-h-[76vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[#E5A93C]/40 bg-[#13151C]/96 text-[#F3F4F6] backdrop-blur-md shadow-[0_24px_68px_rgba(0,0,0,0.72)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#181B24] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#E5A93C]/15 text-[#E5A93C]">
            <Compass className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-[#F3F4F6]">
                多轮对话工作流架构师
              </span>
              <InfoTip
                align="left"
                content="采用苏格拉底式多轮追问：先厘清市场语种、产出清单、画幅串联与同步链路，发现逻辑误区或能力边界时给出替代方案，确认无误后再写入画布。"
              />
              <span
                className={`shrink-0 font-mono-tabular text-[10px] font-medium ${
                  latestStage === 'confirming' || latestStage === 'ready'
                    ? 'text-[#86EFAC]'
                    : latestStage === 'capability_gap'
                    ? 'text-[#FCA5A5]'
                    : 'text-[#FDE68A]'
                }`}
              >
                {latestStage === 'confirming' || latestStage === 'ready'
                  ? '待确认创建'
                  : latestStage === 'capability_gap'
                  ? '存在能力边界'
                  : '需求澄清中'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#090A0D] p-0.5">
            <button
              type="button"
              onClick={() => setMode('replace')}
              className={`rounded-md px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                mode === 'replace'
                  ? 'bg-[#E5A93C] text-[#090A0D]'
                  : 'text-[#8B92A1] hover:text-white'
              }`}
            >
              替换画布
            </button>
            <button
              type="button"
              onClick={() => setMode('append')}
              className={`rounded-md px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                mode === 'append'
                  ? 'bg-[#E5A93C] text-[#090A0D]'
                  : 'text-[#8B92A1] hover:text-white'
              }`}
            >
              追加节点
            </button>
          </div>

          <button
            type="button"
            onClick={handleReset}
            title="重置对话，重新开始需求引导"
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-1 text-[11px] text-[#9CA3AF] whitespace-nowrap shrink-0 hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
            新对话
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭工作流对话窗口"
            className="rounded-lg p-1 text-[#7C8496] hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live 5-Dimension Requirement Readiness Strip */}
      {latestChecklist.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5 border-b border-white/[0.07] bg-[#0E1016] px-4 py-2 sm:grid-cols-5">
          {latestChecklist.map((item, idx) => (
            <div
              key={`${item.dimension}_${idx}`}
              className="min-w-0 rounded-lg border border-white/[0.06] bg-[#13151C] px-2 py-1.5"
            >
              <div className="flex items-center gap-1 text-[10px] font-medium">
                {item.status === 'confirmed' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-[#22C55E]" />
                ) : item.status === 'unsupported' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0 text-[#F87171]" />
                ) : (
                  <HelpCircle className="h-3 w-3 shrink-0 text-[#E5A93C]" />
                )}
                <span
                  className={`truncate ${
                    item.status === 'confirmed'
                      ? 'text-[#E5E7EB]'
                      : item.status === 'unsupported'
                      ? 'text-[#FCA5A5]'
                      : 'text-[#FDE68A]'
                  }`}
                >
                  {item.dimension}
                </span>
              </div>
              <div
                title={item.detail}
                className="mt-0.5 truncate text-[10px] text-[#7C8496]"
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
                    ? 'bg-[#E5A93C] font-medium text-[#090A0D]'
                    : 'border border-white/[0.08] bg-[#090A0D] text-[#E5E7EB]'
                }`}
              >
                {msg.content}
              </div>

              {/* Capability Gaps & Actionable Workarounds */}
              {turn && turn.capability_gaps.length > 0 && (
                <div className="mt-2.5 w-full max-w-[96%] space-y-2 rounded-xl border border-[#EF4444]/35 bg-[#EF4444]/8 p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#FCA5A5]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    能力边界提示与替代完成方式（{turn.capability_gaps.length} 项）
                  </div>
                  <div className="space-y-2">
                    {turn.capability_gaps.map((gap, gIdx) => (
                      <div
                        key={gIdx}
                        className="rounded-lg border border-white/[0.07] bg-[#090A0D]/90 p-2.5 text-[11px]"
                      >
                        <div className="font-medium text-[#F3F4F6]">
                          超出原生画布能力：{gap.requested_feature}
                        </div>
                        <div className="mt-1 text-[#9CA3AF]">
                          <span className="text-[#FCA5A5]">原因：</span>
                          {gap.reason}
                        </div>
                        <div className="mt-1 text-[#D1D5DB]">
                          <span className="text-[#86EFAC]">推荐完成方式：</span>
                          {gap.workaround}
                        </div>
                        {gap.recommended_entry && (
                          <button
                            type="button"
                            onClick={() =>
                              handleJumpEntry(gap.recommended_entry!)
                            }
                            className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-2.5 py-1 text-[11px] font-medium text-[#BAE6FD] transition-colors hover:bg-[#38BDF8]/22"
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

              {/* Interactive Socratic Follow-up Questions (only active on latest assistant turn) */}
              {isLatestAssistant &&
                turn &&
                turn.questions.length > 0 &&
                !msg.committed && (
                  <div className="mt-2.5 w-full max-w-[96%] space-y-2 rounded-xl border border-[#E5A93C]/30 bg-[#181B24]/90 p-3">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#FDE68A]">
                        <HelpCircle className="h-3.5 w-3.5 text-[#E5A93C]" />
                        苏格拉底式需求确认（点选快捷答案或在下方自由回复）
                      </span>
                      <span className="font-mono-tabular text-[10px] text-[#7C8496]">
                        {turn.questions.length} 个待确认项
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      {turn.questions.map((q, qIdx) => {
                        const chosen = selectedOptions[q.id];
                        return (
                          <div
                            key={q.id}
                            className="rounded-xl border border-white/[0.07] bg-[#090A0D] p-2.5"
                          >
                            <div className="flex items-start gap-2">
                              <span className="mt-0.5 font-mono-tabular text-[10px] font-semibold text-[#E5A93C]">
                                Q{qIdx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-[11px] font-medium text-[#F3F4F6]">
                                  {q.question}
                                </div>
                                {q.why_it_matters && (
                                  <div className="mt-0.5 text-[10px] text-[#7C8496]">
                                    为什么重要：{q.why_it_matters}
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
                                              ? 'border-[#E5A93C] bg-[#E5A93C] font-semibold text-[#090A0D]'
                                              : 'border-white/[0.1] bg-[#13151C] text-[#D1D5DB] hover:border-[#E5A93C]/50 hover:text-white'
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
                <div className="mt-2.5 w-full max-w-[96%] space-y-2.5 rounded-xl border border-[#22C55E]/40 bg-[#0D1412] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 text-[#22C55E]" />
                      <span className="text-xs font-semibold text-[#F3F4F6]">
                        已确认工作流蓝图：{spec.workflow_name}
                      </span>
                    </div>
                    <span className="font-mono-tabular text-[10px] text-[#86EFAC]">
                      {getLanguageConfig(spec.target_lang || 'zh').nameZh} ·{' '}
                      {spec.tasks.length} 个产出节点
                    </span>
                  </div>

                  <p className="text-[11px] leading-relaxed text-[#CBD5E1]">
                    {spec.summary}
                  </p>

                  {/* Pipeline Topology Preview */}
                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#090A0D] px-2.5 py-2 text-[10px] text-[#D1D5DB]">
                    {spec.include_source && (
                      <span className="inline-flex items-center gap-1 text-[#38BDF8]">
                        <Layers className="h-3 w-3" />
                        货源输入
                      </span>
                    )}
                    {spec.include_brand && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[#4B5563]" />
                        <span className="text-[#E5A93C]">品牌基因</span>
                      </>
                    )}
                    {spec.prompt_note && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[#4B5563]" />
                        <span className="text-[#C4B5FD]">创意剧本</span>
                      </>
                    )}
                    {spec.include_planner && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[#4B5563]" />
                        <span className="text-[#FDE68A]">VLM 策划</span>
                      </>
                    )}
                    {spec.include_translate && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[#4B5563]" />
                        <span className="inline-flex items-center gap-1 text-[#FDE68A]">
                          <Languages className="h-3 w-3" />
                          多语锁定
                        </span>
                      </>
                    )}
                    <ArrowRight className="h-3 w-3 text-[#4B5563]" />
                    <span className="font-mono-tabular text-[#86EFAC]">
                      {spec.tasks.length}× 生成节点
                    </span>
                    {spec.include_export && (
                      <>
                        <ArrowRight className="h-3 w-3 text-[#4B5563]" />
                        <span className="inline-flex items-center gap-1 text-[#38BDF8]">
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
                        className="rounded-lg border border-white/[0.07] bg-[#090A0D] px-2.5 py-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-medium text-[#F3F4F6]">
                            #{tIdx + 1} {t.title}
                          </span>
                          <span className="shrink-0 font-mono-tabular text-[10px] text-[#E5A93C]">
                            {TASK_TYPE_LABELS[t.task_type] || t.task_type} ·{' '}
                            {t.aspect_ratio || '1:1'}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[10px] text-[#7C8496]">
                          <span className="truncate">
                            留白：{t.safe_area} · {t.overlay_copy_title}
                          </span>
                          {typeof t.chain_from_index === 'number' && (
                            <span className="ml-1 shrink-0 font-mono-tabular text-[#86EFAC]">
                              首帧←#{t.chain_from_index + 1}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Commit Controls */}
                  {msg.committed ? (
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#86EFAC]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已按确认蓝图创建到节点画布
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-2.5">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CBD5E1]">
                        <input
                          type="checkbox"
                          checked={autoEnqueue}
                          onChange={(e) => setAutoEnqueue(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-white/20 bg-[#090A0D] accent-[#E5A93C]"
                        />
                        创建后自动入队渲染
                      </label>

                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-[#7C8496]">
                          不满意可直接在下方继续对话调整
                        </span>
                        <button
                          type="button"
                          disabled={committingMsgId === msg.id}
                          onClick={() => void handleCommitBlueprint(msg.id, spec)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 transition-colors hover:bg-[#EEB854] disabled:opacity-50"
                        >
                          {committingMsgId === msg.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Workflow className="h-3.5 w-3.5" />
                          )}
                          {committingMsgId === msg.id
                            ? '正在创建节点流...'
                            : `确认无误 · ${mode === 'append' ? '追加到画布' : '创建到画布'}`}
                        </button>
                      </div>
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
                className="rounded-xl border border-white/[0.08] bg-[#090A0D] p-2.5 text-left transition-colors hover:border-[#E5A93C]/50"
              >
                <div className="flex items-center justify-between text-[10px] font-medium text-[#E5A93C]">
                  <span>{sc.tag}</span>
                  <Sparkles className="h-3 w-3 opacity-70" />
                </div>
                <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[#CBD5E1]">
                  {sc.prompt}
                </div>
              </button>
            ))}
          </div>
        )}

        {sending && (
          <div className="flex items-center gap-2 text-[11px] text-[#9CA3AF]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
            架构师正在审视业务流逻辑、排查冲突与能力边界...
          </div>
        )}
      </div>

      {/* Bottom Multi-Turn Composer */}
      <div className="border-t border-white/[0.08] bg-[#181B24] p-3">
        {selectedCount > 0 && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-[#E5A93C]/35 bg-[#E5A93C]/10 px-2.5 py-1.5 text-[11px]">
            <span className="truncate text-[#FDE68A]">
              已点选 {selectedCount} 项追问回答（可补充文字说明后一起发送）
            </span>
            <button
              type="button"
              disabled={sending}
              onClick={() => void handleSend()}
              className="inline-flex items-center gap-1 rounded-md bg-[#E5A93C] px-2.5 py-1 text-[10px] font-semibold text-[#090A0D] whitespace-nowrap shrink-0 hover:bg-[#EEB854]"
            >
              <Wand2 className="h-3 w-3" />
              发送已选回答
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
                ? '可在此补充更多细节，或直接按 Enter 发送已选回答...'
                : '输入你的业务目标、回复架构师的追问，或对确认蓝图提出修改意见...'
            }
            className="flex-1 resize-none rounded-xl border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs leading-relaxed text-[#F3F4F6] placeholder-[#6B7280] focus:border-[#E5A93C] focus:outline-none"
          />
          <button
            type="button"
            disabled={sending || (!input.trim() && selectedCount === 0)}
            onClick={() => void handleSend()}
            className="inline-flex h-[54px] items-center gap-1.5 rounded-xl bg-[#E5A93C] px-4 text-xs font-semibold text-[#090A0D] whitespace-nowrap shrink-0 transition-colors hover:bg-[#EEB854] disabled:cursor-not-allowed disabled:opacity-45"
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
