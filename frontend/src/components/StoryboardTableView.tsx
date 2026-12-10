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
    <div className="h-full w-full overflow-auto bg-[#090A0D] px-3 pb-24 pt-16 sm:px-6 sm:pb-28 sm:pt-20">
      <div className="mx-auto max-w-[1380px] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#11131A] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F3F4F6]">
              <span>影策风格 · 结构化分镜剧本总览表</span>
              <span className="font-mono-tabular text-xs font-normal text-[#E5A93C]">
                {sku.sku_code}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[#7C8496]">
              与 React Flow 节点画布 1:1 实时双向同步 · 绑定品牌基因{' '}
              <span className="text-[#D1D5DB]">@{brand?.name || 'BrandDNA'}</span>
            </p>
          </div>
          <div className="font-mono-tabular text-xs text-[#9CA3AF]">
            总分镜 {sorted.length} 格 · 已完成{' '}
            <span className="text-[#22C55E]">
              {sorted.filter((t) => t.status === 'COMPLETED').length}
            </span>
          </div>
        </div>

        <div className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-[#11131A]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] bg-[#151821] text-[11px] text-[#9CA3AF]">
                <th className="px-3.5 py-3 font-medium">镜号 / 预览</th>
                <th className="px-3 py-3 font-medium">分镜定位与类型</th>
                <th className="px-3 py-3 font-medium">画面提示词与运镜指令</th>
                <th className="px-3 py-3 font-medium">留白与多语种叠加文案</th>
                <th className="px-3 py-3 font-medium">模型 / QA 状态</th>
                <th className="px-3.5 py-3 text-right font-medium">节点操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {sorted.map((task) => {
                const isBusy =
                  task.status === 'RENDERING' || task.status === 'QA_CHECK';
                const isSelected = task.id === selectedTaskId;
                return (
                  <tr
                    key={task.id}
                    onClick={() => onSelectTask(task.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#E5A93C]/8' : 'hover:bg-[#161923]'
                    }`}
                  >
                    <td className="px-3.5 py-3 align-top">
                      <div className="flex items-center gap-2.5">
                        <span className="w-5 font-mono-tabular text-[11px] text-[#7C8496]">
                          #{task.slot_index + 1}
                        </span>
                        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#090A0D]">
                          {task.output_url ? (
                            <SafeImage src={task.output_url} alt={task.title} />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[#6B7280]">
                              {isBusy ? (
                                <Loader2 className="h-4 w-4 animate-spin text-[#E5A93C]" />
                              ) : task.task_type === 'video' ? (
                                <Film className="h-4 w-4 text-[#818CF8]" />
                              ) : (
                                <ImageIcon className="h-4 w-4 opacity-50" />
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className="px-3 py-3 align-top">
                      <div className="font-medium text-[#F3F4F6]">{task.title}</div>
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
                          className="rounded-md border border-white/[0.1] bg-[#090A0D] px-2 py-1 text-[11px] text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
                        >
                          <option value="main">主图 (生图)</option>
                          <option value="scene">场景 (生图)</option>
                          <option value="detail">细节 (生图)</option>
                          <option value="video">动态 (生视频)</option>
                        </select>
                        <span className="font-mono-tabular text-[10px] text-[#7C8496]">
                          {task.workflow_key.replace('wf_', '')}
                        </span>
                      </div>
                    </td>

                    <td className="max-w-[340px] px-3 py-3 align-top">
                      <p className="line-clamp-2 text-[11px] leading-relaxed text-[#D1D5DB]">
                        {task.prompt_payload.positive_prompt}
                      </p>
                      {task.prompt_payload.camera_movement && (
                        <div className="mt-1 font-mono-tabular text-[10px] text-[#A5B4FC]">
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
                          className="rounded-md border border-white/[0.1] bg-[#090A0D] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#E5A93C] focus:border-[#E5A93C] focus:outline-none"
                        >
                          <option value="left">左侧</option>
                          <option value="right">右侧</option>
                          <option value="top">顶部</option>
                          <option value="bottom">底部</option>
                          <option value="none">不留白</option>
                        </select>
                        <span className="font-mono-tabular text-[10px] text-[#7C8496]">
                          {(task.prompt_payload.copy_lang || sku.target_lang || 'zh').toUpperCase()}
                        </span>
                      </div>
                      <div className="truncate font-medium text-[#F3F4F6]">
                        {task.prompt_payload.overlay_copy_title}
                      </div>
                      <div className="truncate text-[11px] text-[#7C8496]">
                        {task.prompt_payload.overlay_copy_sub}
                      </div>
                    </td>

                    <td className="px-3 py-3 align-top">
                      <div className="truncate font-mono-tabular text-[10px] text-[#9CA3AF]">
                        {task.prompt_payload.model_id ||
                          (task.task_type === 'video'
                            ? engineConfig.default_video_model
                            : engineConfig.default_image_model)}
                      </div>
                      <div className="mt-1 flex items-center gap-2 font-mono-tabular text-[11px]">
                        <span
                          className={
                            task.status === 'COMPLETED'
                              ? 'text-[#22C55E]'
                              : task.status === 'FAILED'
                              ? 'text-[#EF4444]'
                              : task.status === 'PAUSED_FOR_APPROVAL'
                              ? 'text-[#818CF8]'
                              : 'text-[#E5A93C]'
                          }
                        >
                          {taskStatusLabel(task.status)}
                        </span>
                        {task.qa_score !== null && (
                          <span className="text-[#F3F4F6]">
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
                          className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#181B24] px-2.5 py-1 text-[11px] text-[#D1D5DB] hover:text-white disabled:opacity-50"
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
                          className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] px-2 py-1 text-[11px] text-[#9CA3AF] hover:text-white"
                        >
                          <SlidersHorizontal className="h-3 w-3" />
                          参数
                        </button>
                        {task.output_url && (
                          <button
                            type="button"
                            onClick={() => openStudioForTask(task.id)}
                            className="inline-flex items-center gap-1 rounded-md bg-[#E5A93C]/15 px-2.5 py-1 text-[11px] font-medium text-[#E5A93C] hover:bg-[#E5A93C]/25"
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
