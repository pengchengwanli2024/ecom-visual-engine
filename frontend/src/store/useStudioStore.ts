import { create } from "zustand";
import type { BrandPreset, LayoutTemplate, RenderTask, SkuRow } from "../types/domain";

interface WsTaskPatch {
  event_type?: "SKU_PLANNED" | "TASK_UPDATED";
  sku_id: string;
  task_id?: string;
  status?: RenderTask["status"];
  retry_count?: number;
  qa_score?: number | null;
  qa_feedback?: string | null;
  output_url?: string | null;
  sku_status?: string | null;
}

interface StudioState {
  renderTasksById: Record<string, RenderTask>;
  skus: SkuRow[];
  brands: BrandPreset[];
  layouts: LayoutTemplate[];
  activeView: "matrix" | "pipeline";
  selectedSkuId: string | null;
  selectedSkuIds: string[];
  selectedSceneTaskIds: string[];
  editingTaskId: string | null;
  notice: string | null;
  hydrateMatrix: (skus: SkuRow[]) => void;
  setCatalog: (brands: BrandPreset[], layouts: LayoutTemplate[]) => void;
  applyWsPatch: (patch: WsTaskPatch) => void;
  setActiveView: (view: "matrix" | "pipeline", skuId?: string) => void;
  openDetailEditor: (taskId: string | null) => void;
  toggleSku: (skuId: string) => void;
  toggleSceneTask: (taskId: string) => void;
  setNotice: (notice: string | null) => void;
  patchSkuBrand: (skuId: string, brandId: string | null) => void;
  patchTaskCopy: (taskId: string, title: string, sub: string) => void;
}

function indexTasks(skus: SkuRow[]): Record<string, RenderTask> {
  const renderTasksById: Record<string, RenderTask> = {};
  for (const sku of skus) {
    for (const task of sku.tasks) renderTasksById[task.id] = task;
  }
  return renderTasksById;
}

export const useStudioStore = create<StudioState>((set) => ({
  renderTasksById: {},
  skus: [],
  brands: [],
  layouts: [],
  activeView: "matrix",
  selectedSkuId: null,
  selectedSkuIds: [],
  selectedSceneTaskIds: [],
  editingTaskId: null,
  notice: null,

  hydrateMatrix: (skus) =>
    set((state) => ({
      skus,
      renderTasksById: indexTasks(skus),
      selectedSkuId:
        state.selectedSkuId && skus.some((sku) => sku.id === state.selectedSkuId)
          ? state.selectedSkuId
          : state.selectedSkuId,
    })),

  setCatalog: (brands, layouts) => set({ brands, layouts }),

  applyWsPatch: (patch) =>
    set((state) => {
      const skus = patch.sku_status
        ? state.skus.map((sku) => (sku.id === patch.sku_id ? { ...sku, status: patch.sku_status as string } : sku))
        : state.skus;
      if (!patch.task_id || !state.renderTasksById[patch.task_id]) {
        return patch.sku_status ? { skus } : state;
      }
      const prev = state.renderTasksById[patch.task_id];
      return {
        skus,
        renderTasksById: {
          ...state.renderTasksById,
          [patch.task_id]: {
            ...prev,
            status: patch.status ?? prev.status,
            retry_count: patch.retry_count ?? prev.retry_count,
            qa_score: patch.qa_score !== undefined ? patch.qa_score : prev.qa_score,
            qa_feedback: patch.qa_feedback !== undefined ? patch.qa_feedback : prev.qa_feedback,
            output_url: patch.output_url ?? prev.output_url,
          },
        },
      };
    }),

  setActiveView: (view, skuId) =>
    set((state) => ({
      activeView: view,
      selectedSkuId: skuId !== undefined ? skuId : state.selectedSkuId,
    })),

  openDetailEditor: (taskId) => set({ editingTaskId: taskId }),

  toggleSku: (skuId) =>
    set((state) => ({
      selectedSkuIds: state.selectedSkuIds.includes(skuId)
        ? state.selectedSkuIds.filter((id) => id !== skuId)
        : [...state.selectedSkuIds, skuId],
    })),

  toggleSceneTask: (taskId) =>
    set((state) => ({
      selectedSceneTaskIds: state.selectedSceneTaskIds.includes(taskId)
        ? state.selectedSceneTaskIds.filter((id) => id !== taskId)
        : [...state.selectedSceneTaskIds, taskId],
    })),

  setNotice: (notice) => set({ notice }),

  patchSkuBrand: (skuId, brandId) =>
    set((state) => ({
      skus: state.skus.map((sku) => (sku.id === skuId ? { ...sku, brand_id: brandId } : sku)),
    })),

  patchTaskCopy: (taskId, title, sub) =>
    set((state) => {
      const prev = state.renderTasksById[taskId];
      if (!prev) return state;
      const nextTask: RenderTask = {
        ...prev,
        prompt_payload: {
          ...prev.prompt_payload,
          overlay_copy_title: title,
          overlay_copy_sub: sub,
        },
      };
      return {
        renderTasksById: { ...state.renderTasksById, [taskId]: nextTask },
        skus: state.skus.map((sku) => ({
          ...sku,
          tasks: sku.tasks.map((task) => (task.id === taskId ? nextTask : task)),
        })),
      };
    }),
}));
