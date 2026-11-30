import type { EditableTextLayer } from '../types/workbench';

export function applyQuickTextCommand(
  layer: EditableTextLayer,
  command: string
): EditableTextLayer {
  const text = command.trim().toLowerCase();
  const next = { ...layer };
  if (/更大|放大|变大/.test(text)) {
    next.font_size = Math.min(160, Math.round(next.font_size * 1.2));
  }
  if (/更小|缩小|变小/.test(text)) {
    next.font_size = Math.max(8, Math.round(next.font_size * 0.82));
  }
  if (/加粗|粗体|bold/.test(text)) next.font_weight = 800;
  if (/变细|细体|light/.test(text)) next.font_weight = 400;
  if (/左对齐/.test(text)) next.align = 'left';
  if (/居中|中对齐/.test(text)) next.align = 'center';
  if (/右对齐/.test(text)) next.align = 'right';
  const colors: Array<[RegExp, string]> = [
    [/金色|金黄/, '#D4A72C'],
    [/白色/, '#F8FAFC'],
    [/黑色/, '#111827'],
    [/红色/, '#E11D48'],
    [/绿色/, '#16A34A'],
    [/蓝色/, '#2563EB'],
  ];
  for (const [pattern, fill] of colors) {
    if (pattern.test(text)) next.fill = fill;
  }
  if (!next.text) next.text = layer.role === 'title' ? '主标题' : '补充文案';
  return next;
}
