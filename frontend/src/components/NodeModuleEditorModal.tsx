import { useEffect, useState } from 'react';
import { Blocks, Plus, Save, Trash2, X } from 'lucide-react';
import { NODE_MODULE_CATEGORIES } from '../constants/nodeModules';
import type {
  CanvasNodeType,
  NodeModuleCategory,
  NodeModuleDefinition,
  NodeModuleFieldSpec,
  TaskType,
} from '../types/workbench';
import { InfoTip } from './InfoTip';

interface NodeModuleEditorModalProps {
  initial?: NodeModuleDefinition | null;
  onSave: (
    data: Omit<NodeModuleDefinition, 'key' | 'updated_at'>,
    existingKey?: string
  ) => Promise<void>;
  onClose: () => void;
}

const NODE_TYPE_OPTIONS: Array<{ value: CanvasNodeType; label: string }> = [
  { value: 'customNode', label: '自定义扩展节点 (Custom)' },
  { value: 'llmNode', label: 'LLM 大模型节点 (Dify/LangFlow)' },
  { value: 'promptNode', label: '提示词模板 (Prompt)' },
  { value: 'triggerNode', label: '流程触发器 (n8n Start)' },
  { value: 'conditionNode', label: '条件分支 (IF/ELSE)' },
  { value: 'codeNode', label: '代码/数据转换 (Code)' },
  { value: 'mergeNode', label: '汇聚合并 (Merge)' },
  { value: 'httpNode', label: 'HTTP / Webhook 请求' },
  { value: 'renderNode', label: '视觉生成节点 (Render)' },
  { value: 'translateNode', label: '多语转译节点 (I18N)' },
  { value: 'exportNode', label: '外部 OAuth 同步节点' },
];

const ACCENT_SWATCHES = [
  '#111315',
  '#2563EB',
  '#525866',
  '#16A34A',
  '#DC2626',
  '#64748B',
];

export function NodeModuleEditorModal({
  initial,
  onSave,
  onClose,
}: NodeModuleEditorModalProps) {
  const [name, setName] = useState(initial?.name || '');
  const [subtitle, setSubtitle] = useState(initial?.subtitle || '');
  const [category, setCategory] = useState<NodeModuleCategory>(
    initial?.category || 'logic'
  );
  const [nodeType, setNodeType] = useState<CanvasNodeType>(
    initial?.nodeType || 'customNode'
  );
  const [badge, setBadge] = useState(initial?.badge || 'CUSTOM');
  const [accentColor, setAccentColor] = useState(
    initial?.accentColor && initial.accentColor.toUpperCase() !== '#E5A93C'
      ? initial.accentColor
      : '#2563EB'
  );
  const [description, setDescription] = useState(initial?.description || '');
  const [taskType, setTaskType] = useState<TaskType>(initial?.taskType || 'scene');
  const [aspectRatio, setAspectRatio] = useState<
    '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
  >(initial?.aspectRatio || '1:1');
  const [inputsText, setInputsText] = useState(
    (initial?.inputs || ['flow-in']).join(', ')
  );
  const [outputsText, setOutputsText] = useState(
    (initial?.outputs || ['flow-out']).join(', ')
  );
  const [fields, setFields] = useState<NodeModuleFieldSpec[]>(
    initial?.fields || [
      { key: 'instruction', label: '执行参数', type: 'textarea', placeholder: '输入节点配置...' },
    ]
  );
  const [saving, setSaving] = useState(false);

  const handleAddField = () => {
    setFields((prev) => [
      ...prev,
      {
        key: `field_${prev.length + 1}`,
        label: `参数 ${prev.length + 1}`,
        type: 'text',
        placeholder: '',
      },
    ]);
  };

  const handleSubmit = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const inputs = inputsText
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const outputs = outputsText
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);

      const defaultData: Record<string, unknown> = {
        ...(initial?.defaultData || {}),
        label: name.trim(),
        badge: badge.trim() || 'CUSTOM',
        accentColor,
        moduleInputs: inputs.length ? inputs : ['flow-in'],
        moduleOutputs: outputs.length ? outputs : ['flow-out'],
        moduleFields: fields,
      };

      await onSave(
        {
          name: name.trim(),
          subtitle: subtitle.trim() || nodeType,
          category,
          nodeType,
          badge: badge.trim().slice(0, 12) || 'CUSTOM',
          accentColor,
          description: description.trim(),
          isBuiltin: initial?.isBuiltin ?? false,
          taskType: nodeType === 'renderNode' ? taskType : undefined,
          aspectRatio: nodeType === 'renderNode' ? aspectRatio : undefined,
          inputs: inputs.length ? inputs : ['flow-in'],
          outputs: outputs.length ? outputs : ['flow-out'],
          fields,
          defaultData,
        },
        initial?.key
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  const inputClass =
    'w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-bg)] px-3 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={initial ? '编辑节点模块' : '新建自定义节点模块'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Blocks className="h-4 w-4 text-[var(--ef-ink)]" />
            <span className="text-sm font-semibold text-[var(--ef-ink)]">
              {initial ? '编辑节点模块' : '新建节点模块'}
            </span>
            <InfoTip
              title="自定义节点模块"
              content="定义节点类型、输入输出端口与参数字段后，即可拖拽到画布编排工作流。"
            />
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">节点名称</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：价格合规校验器"
                className={inputClass}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">短标识 (Badge)</label>
              <input
                type="text"
                value={badge}
                onChange={(e) => setBadge(e.target.value)}
                placeholder="CUSTOM / CHECK"
                className={`${inputClass} font-mono-tabular`}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">所属分组</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as NodeModuleCategory)}
                className={inputClass}
              >
                {NODE_MODULE_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">底层行为类型</label>
              <select
                value={nodeType}
                onChange={(e) => setNodeType(e.target.value as CanvasNodeType)}
                className={inputClass}
              >
                {NODE_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {nodeType === 'renderNode' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">渲染槽位类型</label>
                <select
                  value={taskType}
                  onChange={(e) => setTaskType(e.target.value as TaskType)}
                  className={inputClass}
                >
                  <option value="main">主图重打光</option>
                  <option value="scene">场景图</option>
                  <option value="detail">细节特写</option>
                  <option value="video">动态视频 I2V</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">默认画幅</label>
                <select
                  value={aspectRatio}
                  onChange={(e) =>
                    setAspectRatio(
                      e.target.value as '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
                    )
                  }
                  className={inputClass}
                >
                  <option value="1:1">1:1</option>
                  <option value="4:3">4:3</option>
                  <option value="3:4">3:4</option>
                  <option value="16:9">16:9</option>
                  <option value="9:16">9:16</option>
                </select>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                输入端口（逗号分隔）
              </label>
              <input
                type="text"
                value={inputsText}
                onChange={(e) => setInputsText(e.target.value)}
                className={`${inputClass} font-mono-tabular`}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                输出端口（逗号分隔）
              </label>
              <input
                type="text"
                value={outputsText}
                onChange={(e) => setOutputsText(e.target.value)}
                className={`${inputClass} font-mono-tabular`}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">英文副标题</label>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="Custom Processor"
                className={inputClass}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">节点识别色</label>
              <div className="flex items-center gap-2 pt-1.5">
                {ACCENT_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setAccentColor(hex)}
                    className={`h-5 w-5 rounded-full border-2 transition-transform ${
                      accentColor === hex
                        ? 'scale-110 border-[var(--ef-accent)] ring-2 ring-[var(--ef-accent-tint)]'
                        : 'border-[var(--ef-border)] opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: hex }}
                    aria-label={hex}
                  />
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
              说明（可选）
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简述该节点的功能与适用场景"
              className={`${inputClass} resize-none`}
            />
          </div>

          {nodeType === 'customNode' && (
            <div className="space-y-2 border-t border-[var(--ef-border)] pt-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                  自定义参数字段
                </span>
                <button
                  type="button"
                  onClick={handleAddField}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-hover)]"
                >
                  <Plus className="h-3 w-3" />
                  新增字段
                </button>
              </div>
              {fields.map((f, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_1fr_92px_28px] gap-2">
                  <input
                    type="text"
                    value={f.label}
                    onChange={(e) =>
                      setFields((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, label: e.target.value } : x
                        )
                      )
                    }
                    placeholder="字段名"
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink)]"
                  />
                  <input
                    type="text"
                    value={f.key}
                    onChange={(e) =>
                      setFields((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x))
                      )
                    }
                    placeholder="key"
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2.5 py-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink)]"
                  />
                  <select
                    value={f.type}
                    onChange={(e) =>
                      setFields((prev) =>
                        prev.map((x, i) =>
                          i === idx
                            ? { ...x, type: e.target.value as NodeModuleFieldSpec['type'] }
                            : x
                        )
                      )
                    }
                    className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2 py-1.5 text-[11px] text-[var(--ef-ink)]"
                  >
                    <option value="text">文本</option>
                    <option value="textarea">多行</option>
                    <option value="number">数值</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setFields((prev) => prev.filter((_, i) => i !== idx))}
                    className="flex items-center justify-center rounded-lg text-[var(--ef-ink-muted)] hover:bg-[var(--ef-blocked-bg)] hover:text-[var(--ef-blocked)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-1.5 text-xs text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!name.trim() || saving}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
          >
            <Save className="h-3.5 w-3.5" />
            {initial ? '保存修改' : '创建节点'}
          </button>
        </div>
      </div>
    </div>
  );
}
