import { Handle, Position, type NodeProps } from "@xyflow/react";
import { retryTask } from "../../api/client";
import { useStudioStore } from "../../store/useStudioStore";
import { qaTone } from "../../utils/board";

const shell = "w-56 rounded-2xl border border-white/10 bg-slate-900/80 p-3 text-xs text-slate-100 shadow-xl backdrop-blur";

function useActiveSku() {
  return useStudioStore((state) => state.skus.find((sku) => sku.id === state.selectedSkuId) ?? null);
}

function Thumb({ label, src, checker }: { label: string; src?: string | null; checker?: boolean }) {
  return (
    <div className="min-w-0">
      {src ? (
        <img
          src={src}
          alt={label}
          className={`h-14 w-full rounded-md object-contain ${checker ? "bg-[length:8px_8px] bg-[linear-gradient(45deg,#1e293b_25%,#0f172a_25%,#0f172a_50%,#1e293b_50%,#1e293b_75%,#0f172a_75%)]" : "bg-slate-800 object-cover"}`}
        />
      ) : (
        <div className="h-14 rounded-md bg-slate-800" />
      )}
      <div className="mt-1 text-center text-[10px] text-slate-500">{label}</div>
    </div>
  );
}

export function SourceNode(_props: NodeProps) {
  const sku = useActiveSku();
  return (
    <div className={shell}>
      <div className="mb-2 text-[11px] uppercase tracking-wide text-sky-300">货源</div>
      <div className="mb-2 grid grid-cols-3 gap-1">
        <Thumb label="原图" src={sku?.source_images[0]} />
        <Thumb label="抠图" src={sku?.cutout_image_url} checker />
        <Thumb label="竞品" src={sku?.competitor_images?.[0]} />
      </div>
      <div className="truncate">{sku?.product_name || "未选择 SKU"}</div>
      <Handle type="source" position={Position.Right} id="out:image" className="!bg-sky-400" />
    </div>
  );
}

export function BrandNode(_props: NodeProps) {
  const sku = useActiveSku();
  const brand = useStudioStore((state) => state.brands.find((item) => item.id === sku?.brand_id) ?? null);
  const palette = brand?.color_palette;
  return (
    <div className={shell}>
      <div className="mb-2 text-[11px] uppercase tracking-wide text-[var(--ef-ink-secondary)]">品牌</div>
      <div className="mb-2">{brand?.name || "未绑定"}</div>
      <div className="mb-2 flex gap-1">
        {[palette?.primary, palette?.accent, palette?.bg].filter(Boolean).map((color) => (
          <span key={color} className="h-5 w-5 rounded-full border border-white/20" style={{ background: color }} />
        ))}
      </div>
      <div className="text-[11px] text-slate-400">{brand?.lighting_style}</div>
      <div className="text-[11px] text-slate-500">{brand?.camera_lens}</div>
      <Handle type="source" position={Position.Right} id="out:brand" className="!bg-[var(--ef-ink-muted)]" />
    </div>
  );
}

export function PlannerNode(_props: NodeProps) {
  const sku = useActiveSku();
  return (
    <div className={shell}>
      <Handle type="target" position={Position.Left} id="in:image" className="!bg-sky-400" style={{ top: 28 }} />
      <Handle type="target" position={Position.Left} id="in:brand" className="!bg-[var(--ef-ink-muted)]" style={{ top: 68 }} />
      <div className="mb-2 text-[11px] uppercase tracking-wide text-violet-300">策划</div>
      <p className="line-clamp-5 text-[11px] leading-5 text-slate-300">
        {sku?.competitor_analysis || "等待竞品拉片"}
      </p>
      <Handle type="source" position={Position.Right} id="out:plan" className="!bg-violet-400" />
    </div>
  );
}

export function RenderNode({ id }: NodeProps) {
  const task = useStudioStore((state) => {
    for (const item of Object.values(state.renderTasksById)) {
      if (item.node_id === id) return item;
    }
    return undefined;
  });
  const openDetailEditor = useStudioStore((state) => state.openDetailEditor);
  const setNotice = useStudioStore((state) => state.setNotice);
  const tone = qaTone(task?.qa_score);
  return (
    <div className={shell}>
      <Handle type="target" position={Position.Left} id="in:plan" className="!bg-violet-400" style={{ top: 24 }} />
      <Handle type="target" position={Position.Left} id="in:image" className="!bg-sky-400" style={{ top: 58 }} />
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-wide text-slate-400">{task?.task_type || "render"}</span>
        <span className={tone === "good" ? "text-[var(--ef-verified)]" : tone === "warn" ? "text-[var(--ef-accent)]" : tone === "bad" ? "text-[var(--ef-blocked)]" : "text-[var(--ef-ink-muted)]"}>
          {task?.qa_score != null ? task.qa_score.toFixed(1) : task?.status || "—"}
        </span>
      </div>
      <div className="mb-1 truncate font-medium">{task?.prompt_payload.title || id}</div>
      <p className="mb-2 line-clamp-3 text-[11px] text-slate-400">{task?.prompt_payload.positive_prompt}</p>
      <div className="text-[11px] text-slate-500">留白 {task?.prompt_payload.safe_area || "—"}</div>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          className="rounded bg-slate-800 px-2 py-1"
          onClick={() => {
            if (!task) return;
            void retryTask(task.id).catch((error: Error) => setNotice(error.message));
          }}
        >
          单点重跑
        </button>
        {task?.output_url && (
          <button type="button" className="rounded bg-[var(--ef-primary)] px-2 py-1 text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]" onClick={() => openDetailEditor(task.id)}>
            精修
          </button>
        )}
      </div>
    </div>
  );
}

export const nodeTypes = {
  sourceNode: SourceNode,
  brandNode: BrandNode,
  plannerNode: PlannerNode,
  renderNode: RenderNode,
};
