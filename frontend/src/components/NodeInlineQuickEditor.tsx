import { useEffect, useState } from 'react';
import {
  Check,
  FolderOpen,
  ImagePlus,
  Loader2,
  Play,
  Plus,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import {
  COPY_STYLE_PRESETS,
  SUPPORTED_LANGUAGES,
} from '../constants/localization';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  CopyStyleKey,
  SafeAreaPosition,
  SupportedLanguageCode,
} from '../types/workbench';
import type { CustomNodeData } from './CanvasExtraNodes';
import { AutoLinkPromptInput } from './Canvas/AutoLinkPromptInput';

interface NodeInlineQuickEditorProps {
  nodeId: string;
  data: CustomNodeData;
  onClose?: () => void;
}

const ASPECT_RATIOS = ['1:1', '3:4', '4:3', '16:9', '9:16'] as const;
const SAFE_AREAS: Array<{ value: SafeAreaPosition; label: string }> = [
  { value: 'left', label: '左侧留白' },
  { value: 'right', label: '右侧留白' },
  { value: 'top', label: '顶部留白' },
  { value: 'bottom', label: '底部留白' },
  { value: 'none', label: '无留白' },
];

export function NodeInlineQuickEditor({
  nodeId,
  data,
  onClose,
}: NodeInlineQuickEditorProps) {
  const skus = useWorkbenchStore((s) => s.skus);
  const brands = useWorkbenchStore((s) => s.brands);
  const tasks = useWorkbenchStore((s) => s.tasks);
  const updateSkuProfile = useWorkbenchStore((s) => s.updateSkuProfile);
  const updateSkuLocalization = useWorkbenchStore((s) => s.updateSkuLocalization);
  const bindSkuBrand = useWorkbenchStore((s) => s.bindSkuBrand);
  const runVlmPlan = useWorkbenchStore((s) => s.runVlmPlan);
  const updateTask = useWorkbenchStore((s) => s.updateTask);
  const enqueueTask = useWorkbenchStore((s) => s.enqueueTask);
  const openProductFolder = useWorkbenchStore((s) => s.openProductFolder);
  const setEditingSkuId = useWorkbenchStore((s) => s.setEditingSkuId);

  const sku = skus.find((item) => item.id === data.skuId) ?? null;
  const activeBrand =
    brands.find((item) => item.id === sku?.brand_id) ?? brands[0] ?? null;
  const task = data.taskId
    ? tasks.find(
        (item) => item.id === data.taskId || item.node_id === data.taskId
      ) ?? null
    : null;
  const nodeType = data.nodeType || '';
  const referenceNodeIds = Array.isArray(data.referenceNodeIds)
    ? data.referenceNodeIds
    : [];

  // Source node inline draft
  const [skuName, setSkuName] = useState(sku?.product_name || '');
  const [skuPoints, setSkuPoints] = useState(
    (sku?.selling_points || []).join('，')
  );
  const [savingSource, setSavingSource] = useState(false);

  // Planner node state
  const [planning, setPlanning] = useState(false);

  // Render task inline draft
  const [prompt, setPrompt] = useState(task?.prompt_payload.positive_prompt || '');
  const [aspectRatio, setAspectRatio] = useState<
    '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
  >(task?.prompt_payload.aspect_ratio || '1:1');
  const [safeArea, setSafeArea] = useState<SafeAreaPosition>(
    task?.prompt_payload.safe_area || 'left'
  );
  const [copyTitle, setCopyTitle] = useState(
    task?.prompt_payload.overlay_copy_title || ''
  );
  const [savingTask, setSavingTask] = useState(false);

  // Generic node label & fields
  const [label, setLabel] = useState(data.label || '');
  const [promptNodeText, setPromptNodeText] = useState(data.promptText || '');
  const [llmPromptText, setLlmPromptText] = useState(
    data.systemPrompt || data.userTemplate || ''
  );
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    setSkuName(sku?.product_name || '');
    setSkuPoints((sku?.selling_points || []).join('，'));
  }, [sku?.id, sku?.product_name, sku?.selling_points]);

  useEffect(() => {
    if (!task) return;
    setPrompt(task.prompt_payload.positive_prompt || '');
    setAspectRatio(task.prompt_payload.aspect_ratio || '1:1');
    setSafeArea(task.prompt_payload.safe_area || 'left');
    setCopyTitle(task.prompt_payload.overlay_copy_title || '');
  }, [
    task?.id,
    task?.prompt_payload.positive_prompt,
    task?.prompt_payload.aspect_ratio,
    task?.prompt_payload.safe_area,
    task?.prompt_payload.overlay_copy_title,
  ]);

  useEffect(() => {
    setLabel(data.label || '');
    setPromptNodeText(data.promptText || '');
    setLlmPromptText(data.systemPrompt || data.userTemplate || '');
  }, [nodeId, data.label, data.promptText, data.systemPrompt, data.userTemplate]);

  const flashSaved = () => {
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1400);
  };

  const commitNodePatch = (patch: Partial<CustomNodeData>) => {
    data.onUpdateNodeData?.(nodeId, patch);
    data.onPersistCanvas?.();
    flashSaved();
  };

  // --- 1. Source Node ---
  if (nodeType === 'sourceNode' && sku) {
    return (
      <div
        className="nodrag nowheel mt-1.5 w-[296px] rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 text-left text-xs text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between gap-1">
          <span className="font-semibold text-[var(--ef-ink)]">
            货源与竞品素材
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setEditingSkuId(sku.id)}
              className="rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
            >
              完整编辑
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="收起直编卡片"
                className="rounded-md p-0.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="space-y-2">
          <label className="block text-[10px] text-[var(--ef-ink-muted)]">
            商品名称
            <input
              type="text"
              value={skuName}
              onChange={(e) => setSkuName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
            />
          </label>
          <label className="block text-[10px] text-[var(--ef-ink-muted)]">
            目标市场语种
            <select
              value={sku.target_lang || 'zh'}
              onChange={(e) =>
                void updateSkuLocalization(
                  sku.id,
                  e.target.value as SupportedLanguageCode,
                  sku.copy_style || 'luxury_minimal'
                )
              }
              className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nameZh} ({l.code.toUpperCase()})
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[10px] text-[var(--ef-ink-muted)]">
            核心卖点
            <textarea
              rows={2}
              value={skuPoints}
              onChange={(e) => setSkuPoints(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
            />
          </label>
          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => openProductFolder(sku.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[10px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)]"
            >
              <FolderOpen className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
              打开完整产品素材目录
            </button>
            <button
              type="button"
              disabled={savingSource}
              onClick={async () => {
                setSavingSource(true);
                try {
                  const selling_points = skuPoints
                    .split(/[\n,，、；;]+/)
                    .map((item) => item.trim())
                    .filter(Boolean);
                  await updateSkuProfile(sku.id, {
                    product_name: skuName.trim() || sku.product_name,
                    selling_points,
                  });
                  flashSaved();
                } finally {
                  setSavingSource(false);
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
            >
              {savingSource ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : savedToast ? (
                <Check className="h-3 w-3" />
              ) : (
                <Save className="h-3 w-3" />
              )}
              {savedToast ? '已保存' : '保存'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // --- 2. Brand Node ---
  if (nodeType === 'brandNode' && sku) {
    return (
      <div
        className="nodrag nowheel mt-1.5 w-[276px] rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 text-left text-xs text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 font-semibold text-[var(--ef-ink)]">
          品牌基因
        </div>
        <select
          aria-label="节点内切换品牌基因"
          value={sku.brand_id}
          onChange={(e) => void bindSkuBrand(sku.id, e.target.value)}
          className="w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
        >
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>
    );
  }

  // --- 3. Planner Node ---
  if (nodeType === 'plannerNode' && sku) {
    return (
      <div
        className="nodrag nowheel mt-1.5 w-[292px] rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 text-left text-xs text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2.5 font-semibold text-[var(--ef-ink)]">
          VLM 10 格分镜策划
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={planning}
            onClick={async () => {
              setPlanning(true);
              try {
                await runVlmPlan(sku.id, true);
              } finally {
                setPlanning(false);
              }
            }}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
          >
            {planning ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            规划并出图
          </button>
          <button
            type="button"
            disabled={planning}
            onClick={async () => {
              setPlanning(true);
              try {
                await runVlmPlan(sku.id, false);
              } finally {
                setPlanning(false);
              }
            }}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
          >
            仅规划 10 格
          </button>
        </div>
      </div>
    );
  }

  // --- 4. Render Task Node (Image / Video) ---
  if (nodeType === 'renderNode' && task) {
    const saveTask = async (enqueueAfter: boolean) => {
      setSavingTask(true);
      try {
        await updateTask(task.id, {
          positive_prompt: prompt,
          aspect_ratio: aspectRatio,
          safe_area: safeArea,
          overlay_copy_title: copyTitle,
        });
        if (enqueueAfter) {
          await enqueueTask(task.id);
        }
        flashSaved();
      } finally {
        setSavingTask(false);
      }
    };

    return (
      <div
        className="nodrag nowheel mt-1.5 w-[316px] rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 text-left text-xs text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="truncate font-semibold text-[var(--ef-ink)]">
            直编 · {task.title}
          </span>
          <div className="flex items-center gap-1">
            <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              {task.task_type}
            </span>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="收起直编卡片"
                className="rounded-md p-0.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <div className="block text-[10px] text-[var(--ef-ink-muted)]">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span>画布参考图 ({referenceNodeIds.length}/20)</span>
              <button
                type="button"
                data-testid={`pick-reference-trigger-${nodeId}`}
                onClick={() => data.onTogglePickReference?.(nodeId)}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  data.isPickReferenceTarget
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)] hover:opacity-90'
                }`}
              >
                <Plus className="h-2.5 w-2.5" />
                从画布选择参考
              </button>
            </div>
            {referenceNodeIds.length > 0 && (
              <div className="mb-1.5 flex flex-wrap gap-1">
                {referenceNodeIds.map((refId) => (
                  <span
                    key={refId}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[10px] text-[var(--ef-ink)]"
                  >
                    <ImagePlus className="h-2.5 w-2.5 text-[var(--ef-ink-muted)]" />
                    <span className="max-w-[96px] truncate font-mono-tabular">
                      {refId}
                    </span>
                    <button
                      type="button"
                      aria-label={`移除参考 ${refId}`}
                      onClick={() => data.onRemoveReferenceNode?.(nodeId, refId)}
                      className="rounded-full p-0.5 text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="block text-[10px] text-[var(--ef-ink-muted)]">
            <div className="mb-1">提示词 (输入 @ 引用)</div>
            <AutoLinkPromptInput
              rows={3}
              compact
              value={prompt}
              onChange={setPrompt}
              skuCode={sku?.sku_code}
              brandName={activeBrand?.name}
              ariaLabel="节点画面提示词"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="block text-[10px] text-[var(--ef-ink-muted)]">
              画面比例
              <select
                value={aspectRatio}
                onChange={(e) =>
                  setAspectRatio(
                    e.target.value as '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
                  )
                }
                className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                {ASPECT_RATIOS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[10px] text-[var(--ef-ink-muted)]">
              留白区
              <select
                value={safeArea}
                onChange={(e) => setSafeArea(e.target.value as SafeAreaPosition)}
                className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
              >
                {SAFE_AREAS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block text-[10px] text-[var(--ef-ink-muted)]">
            主标题
            <input
              type="text"
              value={copyTitle}
              onChange={(e) => setCopyTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
            />
          </label>

          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              disabled={savingTask}
              onClick={() => void saveTask(false)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
            >
              {savedToast ? <Check className="h-3 w-3 text-[#16A34A]" /> : <Save className="h-3 w-3" />}
              {savedToast ? '已保存' : '仅保存'}
            </button>
            <button
              type="button"
              disabled={savingTask}
              onClick={() => void saveTask(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
            >
              {savingTask ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Play className="h-3 w-3" />
              )}
              保存并生成
            </button>
          </div>
        </div>
      </div>
    );
  }

  // --- 5. Logic / AI / Prompt / Translate / HTTP / Code / Condition / Trigger Nodes ---
  return (
    <div
      className="nodrag nowheel mt-1.5 w-[296px] rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3 text-left text-xs text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-semibold text-[var(--ef-ink)]">就地编辑节点</span>
        <div className="flex items-center gap-1">
          {savedToast && (
            <span className="inline-flex items-center gap-0.5 text-[10px] text-[#16A34A]">
              <Check className="h-3 w-3" /> 已同步
            </span>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="收起直编卡片"
              className="rounded-md p-0.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <label className="block text-[10px] text-[var(--ef-ink-muted)]">
          节点标题
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onBlur={() => commitNodePatch({ label: label.trim() || data.label })}
            className="mt-1 w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none"
          />
        </label>

        {nodeType === 'promptNode' && (
          <div className="block text-[10px] text-[var(--ef-ink-muted)]">
            <div className="mb-1">附加提示词 (@ 引用)</div>
            <AutoLinkPromptInput
              rows={3}
              compact
              value={promptNodeText}
              onChange={(nextVal) => {
                setPromptNodeText(nextVal);
                data.onUpdateNodeData?.(nodeId, { promptText: nextVal });
              }}
              onBlur={() => commitNodePatch({ promptText: promptNodeText })}
              skuCode={sku?.sku_code}
              brandName={activeBrand?.name}
              ariaLabel="风格光影附加提示词"
            />
          </div>
        )}

        {nodeType === 'llmNode' && (
          <div className="block text-[10px] text-[var(--ef-ink-muted)]">
            <div className="mb-1">系统指令 (@ 引用)</div>
            <AutoLinkPromptInput
              rows={3}
              compact
              value={llmPromptText}
              onChange={(nextVal) => {
                setLlmPromptText(nextVal);
                data.onUpdateNodeData?.(nodeId, { systemPrompt: nextVal });
              }}
              onBlur={() => commitNodePatch({ systemPrompt: llmPromptText })}
              skuCode={sku?.sku_code}
              brandName={activeBrand?.name}
              ariaLabel="系统提示词指令模板"
            />
          </div>
        )}

        {nodeType === 'translateNode' && (
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-[10px] text-[var(--ef-ink-muted)]">
              目标语种
              <select
                value={data.targetLang || 'en'}
                onChange={(e) =>
                  commitNodePatch({
                    targetLang: e.target.value as SupportedLanguageCode,
                  })
                }
                className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] text-[var(--ef-ink)]"
              >
                {SUPPORTED_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.nameZh}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[10px] text-[var(--ef-ink-muted)]">
              文案风格
              <select
                value={data.copyStyle || 'luxury_minimal'}
                onChange={(e) =>
                  commitNodePatch({ copyStyle: e.target.value as CopyStyleKey })
                }
                className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] text-[var(--ef-ink)]"
              >
                {COPY_STYLE_PRESETS.map((st) => (
                  <option key={st.key} value={st.key}>
                    {st.label.split(' · ')[0]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {nodeType === 'conditionNode' && (
          <div className="grid grid-cols-3 gap-1.5">
            <input
              type="text"
              aria-label="条件字段"
              defaultValue={data.field || 'qa_score'}
              onBlur={(e) => commitNodePatch({ field: e.target.value })}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 font-mono-tabular text-[11px]"
            />
            <select
              aria-label="条件运算符"
              value={data.operator || '>='}
              onChange={(e) => commitNodePatch({ operator: e.target.value })}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-1.5 py-1 font-mono-tabular text-[11px]"
            >
              {['>=', '<=', '==', '!=', 'contains'].map((op) => (
                <option key={op} value={op}>
                  {op}
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label="条件阈值"
              defaultValue={data.value || '8.0'}
              onBlur={(e) => commitNodePatch({ value: e.target.value })}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 font-mono-tabular text-[11px]"
            />
          </div>
        )}

        {nodeType === 'httpNode' && (
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              <select
                value={data.method || 'POST'}
                onChange={(e) =>
                  commitNodePatch({
                    method: e.target.value as 'GET' | 'POST' | 'PUT' | 'PATCH',
                  })
                }
                className="w-20 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-1.5 py-1 font-mono-tabular text-[11px]"
              >
                {(['GET', 'POST', 'PUT', 'PATCH'] as const).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <input
                type="text"
                defaultValue={data.endpointUrl || ''}
                placeholder="https://api.example.com/webhook"
                onBlur={(e) => commitNodePatch({ endpointUrl: e.target.value })}
                className="min-w-0 flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2 py-1 font-mono-tabular text-[11px]"
              />
            </div>
          </div>
        )}

        {nodeType === 'codeNode' && (
          <textarea
            rows={3}
            defaultValue={data.codeBody || ''}
            onBlur={(e) => commitNodePatch({ codeBody: e.target.value })}
            className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 font-mono-tabular text-[11px]"
          />
        )}

        {nodeType === 'selectionGateNode' && (
          <div className="space-y-2">
            <label className="block text-[10px] text-[var(--ef-ink-muted)]">
              选优放行上限 (Top K)
              <input
                type="number"
                min={1}
                max={12}
                defaultValue={data.topK || 1}
                onBlur={(e) => {
                  const next = Math.max(1, Math.min(12, Number(e.target.value) || 1));
                  commitNodePatch({ topK: next });
                }}
                className="mt-1 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 font-mono-tabular text-xs"
              />
            </label>
          </div>
        )}

        {nodeType === 'triggerNode' && (
          <select
            value={data.triggerMode || 'manual'}
            onChange={(e) =>
              commitNodePatch({
                triggerMode: e.target.value as 'manual' | 'webhook' | 'schedule',
              })
            }
            className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs"
          >
            <option value="manual">手动触发</option>
            <option value="webhook">Webhook 触发</option>
            <option value="schedule">定时触发</option>
          </select>
        )}
      </div>
    </div>
  );
}
