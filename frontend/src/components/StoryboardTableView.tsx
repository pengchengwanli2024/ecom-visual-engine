import {
  Film,
  Image as ImageIcon,
  Loader2,
  Paintbrush,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  BrandPreset,
  RenderTask,
  SafeAreaPosition,
  SkuProject,
  TaskType,
} from '../types/workbench';
import { SafeImage } from './SafeImage';
import { taskStatusLabel } from '../utils/statusLabel';

interface StoryboardTableViewProps {
  sku: SkuProject;
  brand: BrandPreset | undefined;
  tasks: RenderTask[];
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
}

export function StoryboardTableView({
  sku,
  brand,
  tasks,
  selectedTaskId,
  onSelectTask,
}: StoryboardTableViewProps) {
  const { updateTask, enqueueTask, openStudioForTask, engineConfig } =
    useWorkbenchStore();

  const sorted = [...tasks].sort((a, b) => a.slot_index - b.slot_index);

  return (
    <div className="h-full w-full overflow-auto bg-[var(--ef-bg)] px-4 pb-12 pt-16 sm:px-6 sm:pt-[4.5rem]">
      <div className="mx-auto max-w-[1380px] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-5 py-3 shadow-[var(--ef-shadow-card)]">
          <div className="flex flex-wrap items-center gap-2.5 text-sm font-semibold text-[var(--ef-ink)]">
            <span>分镜脚本表</span>
            <span className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              {sku.sku_code}
            </span>
            {brand?.name && (
              <span className="text-xs font-normal text-[var(--ef-ink-muted)]">
                @{brand.name}
              </span>
            )}
          </div>
          <div className="font-mono-tabular text-xs text-[var(--ef-ink-muted)]">
            共 {sorted.length} 格 · 已完成{' '}
            <span className="font-semibold text-[var(--ef-verified)]">
              {sorted.filter((t) => t.status === 'COMPLETED').length}
            </span>
          </div>
        </div>

        <div className="overflow-x-auto rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[11px] text-[var(--ef-ink-muted)]">
                <th className="px-3.5 py-3 font-medium">镜号 / 预览</th>
                <th className="px-3 py-3 font-medium">分镜类型</th>
                <th className="px-3 py-3 font-medium">画面提示词</th>
                <th className="px-3 py-3 font-medium">留白与叠加文案</th>
                <th className="px-3 py-3 font-medium">模型 / 状态</th>
                <th className="px-3.5 py-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--ef-divider)]">
              {sorted.map((task) => {
                const isBusy =
                  task.status === 'RENDERING' || task.status === 'QA_CHECK';
                const isSelected = task.id === selectedTaskId;
                return (
                  <tr
                    key={task.id}
                    onClick={() => onSelectTask(task.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[var(--ef-accent-tint)]'
                        : 'hover:bg-[var(--ef-surface-subtle)]'
                    }`}
                  >
                    <td className="px-3.5 py-3 align-top">
                      <div className="flex items-center gap-2.5">
                        <span className="w-5 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                          #{task.slot_index + 1}
                        </span>
                        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)]">
                          {task.output_url ? (
                            <SafeImage src={task.output_url} alt={task.title} />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[var(--ef-ink-muted)]">
                              {isBusy ? (
                                <Loader2 className="h-4 w-4 animate-spin text-[var(--ef-accent)]" />
                              ) : task.task_type === 'video' ? (
                                <Film className="h-4 w-4 text-[var(--ef-accent)]" />
                              ) : (
                                <ImageIcon className="h-4 w-4 opacity-50" />
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className="px-3 py-3 align-top">
                      <div className="font-medium text-[var(--ef-ink)]">{task.title}</div>
                      <div
                        className="mt-1.5 flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          aria-label={`修改 ${task.title} 类型`}
                          value={task.task_type}
                          onChange={(e) =>
                            void updateTask(task.id, {
                              task_type: e.target.value as TaskType,
                            })
                          }
                          className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] px-2 py-1 text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                        >
                          <option value="main">主图 (生图)</option>
                          <option value="scene">场景 (生图)</option>
                          <option value="detail">细节 (生图)</option>
                          <option value="video">动态 (生视频)</option>
                        </select>
                        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {task.workflow_key.replace('wf_', '')}
                        </span>
                      </div>
                    </td>

                    <td className="max-w-[340px] px-3 py-3 align-top">
                      <p className="line-clamp-2 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                        {task.prompt_payload.positive_prompt}
                      </p>
                      {task.prompt_payload.camera_movement && (
                        <div className="mt-1 font-mono-tabular text-[10px] text-[var(--ef-accent)]">
                          运镜：{task.prompt_payload.camera_movement}
                        </div>
                      )}
                    </td>

                    <td className="max-w-[240px] px-3 py-3 align-top">
                      <div
                        className="mb-1 flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          aria-label={`修改 ${task.title} 留白区`}
                          value={task.prompt_payload.safe_area}
                          onChange={(e) =>
                            void updateTask(task.id, {
                              safe_area: e.target.value as SafeAreaPosition,
                            })
                          }
                          className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-bg)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                        >
                          <option value="left">左侧</option>
                          <option value="right">右侧</option>
                          <option value="top">顶部</option>
                          <option value="bottom">底部</option>
                          <option value="none">不留白</option>
                        </select>
                        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {(task.prompt_payload.copy_lang || sku.target_lang || 'zh').toUpperCase()}
                        </span>
                      </div>
                      <div className="truncate font-medium text-[var(--ef-ink)]">
                        {task.prompt_payload.overlay_copy_title}
                      </div>
                      <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                        {task.prompt_payload.overlay_copy_sub}
                      </div>
                    </td>

                    <td className="px-3 py-3 align-top">
                      <div className="truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        {task.prompt_payload.model_id ||
                          (task.task_type === 'video'
                            ? engineConfig.default_video_model
                            : engineConfig.default_image_model)}
                      </div>
                      <div className="mt-1 flex items-center gap-2 font-mono-tabular text-[11px]">
                        <span
                          className={
                            task.status === 'COMPLETED'
                              ? 'text-[var(--ef-verified)]'
                              : task.status === 'FAILED'
                              ? 'text-[var(--ef-blocked)]'
                              : task.status === 'PAUSED_FOR_APPROVAL'
                              ? 'text-[var(--ef-accent)]'
                              : 'text-[var(--ef-ink-secondary)]'
                          }
                        >
                          {taskStatusLabel(task.status)}
                        </span>
                        {task.qa_score !== null && (
                          <span className="text-[var(--ef-ink)]">
                            {task.qa_score.toFixed(1)} 分
                          </span>
                        )}
                      </div>
                    </td>

                    <td
                      className="px-3.5 py-3 text-right align-top"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void enqueueTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          {task.status === 'PAUSED_FOR_APPROVAL'
                            ? '触发'
                            : task.output_url
                            ? '重跑'
                            : '渲染'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectTask(task.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] px-2 py-1 text-[11px] text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                        >
                          <SlidersHorizontal className="h-3 w-3" />
                          参数
                        </button>
                        {task.output_url && (
                          <button
                            type="button"
                            onClick={() => openStudioForTask(task.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)]"
                          >
                            <Paintbrush className="h-3 w-3" />
                            精修
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
