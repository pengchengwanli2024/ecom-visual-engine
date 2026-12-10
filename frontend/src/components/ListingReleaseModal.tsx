import { useCallback, useEffect, useMemo, useState } from "react";
import { PackageCheck, RefreshCw, Send, ShieldCheck, X, XCircle } from "lucide-react";
import {
  approveRelease,
  draftFromSku,
  fetchReleases,
  freezeRelease,
  preflightDraft,
  preflightErrorLabel,
  refreshRelease,
  rejectRelease,
  submitRelease,
  translateOzonError,
  type ListingRelease,
} from "../api/listing";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

const STATUS_TONE: Record<string, string> = {
  FROZEN: "border-amber-400/40 bg-amber-400/10 text-amber-300",
  APPROVED: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  SUBMITTING: "border-sky-400/40 bg-sky-400/10 text-sky-300",
  CONFIRMED: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  SIMULATED: "border-violet-400/40 bg-violet-400/10 text-violet-300",
  REJECTED: "border-rose-400/40 bg-rose-400/10 text-rose-300",
  UNKNOWN: "border-orange-400/40 bg-orange-400/10 text-orange-300",
};

const PUBLISHER_LABELS: Record<string, string> = {
  simulated: "本地模拟",
  ozon: "Ozon 直连已配置",
  external: "上架网关已配置",
  unavailable: "发布通道未配置",
};

function newKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "k-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
}

export function ListingReleaseButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="上架发布：冻结 → 批准 → 提交 → 复核"
        className="hidden h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-[var(--ef-ink-muted)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
      >
        <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
        <span>上架</span>
      </button>
      {open && <ListingReleaseModal onClose={() => setOpen(false)} />}
    </>
  );
}

function ListingReleaseModal({ onClose }: { onClose: () => void }) {
  const skus = useWorkbenchStore((s) => s.skus);
  const tasks = useWorkbenchStore((s) => s.tasks);
  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const [items, setItems] = useState<ListingRelease[]>([]);
  const [mode, setMode] = useState("");
  const [requiresPreparation, setRequiresPreparation] = useState(false);
  const [publicMediaBaseUrl, setPublicMediaBaseUrl] = useState("");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [skuId, setSkuId] = useState("");
  const [offerId, setOfferId] = useState("");
  const [price, setPrice] = useState("19.90");
  const [currency, setCurrency] = useState("CNY");
  const [imagesManual, setImagesManual] = useState(false);
  const [storeRef, setStoreRef] = useState("store-1");
  const [market, setMarket] = useState("RU");
  const [categoryId, setCategoryId] = useState("");
  const [typeId, setTypeId] = useState("");

  const selected = useMemo(() => skus.find((s) => s.id === skuId), [skus, skuId]);

  const reload = useCallback(async () => {
    try {
      const data = await fetchReleases();
      setItems(data.items);
      setMode(data.publisher_mode);
      setRequiresPreparation(Boolean(data.requires_preparation));
      setPublicMediaBaseUrl(data.public_media_base_url || "");
    } catch (e) {
      setError(translateOzonError(e, "加载失败"));
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const act = async (fn: () => Promise<ListingRelease>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(translateOzonError(e, "操作失败"));
    } finally {
      setBusy(false);
    }
  };

  const requiresStrictOzon = mode === "ozon" || mode === "unavailable";

  const onFreeze = async () => {
    if (requiresPreparation) {
      setActiveView("commerce");
      onClose();
      return;
    }
    if (!selected) { setError("请先选择 SKU"); return; }
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) { setError("价格必须大于 0"); return; }
    if (requiresStrictOzon && !offerId.trim()) {
      setError(preflightErrorLabel("listing_ozon_offer_id_missing"));
      return;
    }
    if (requiresStrictOzon && (!categoryId.trim() || !typeId.trim())) {
      setError("Ozon 上架草稿必须填写类目 ID 和类型 ID");
      return;
    }
    const draft = draftFromSku(selected, p, {
      tasks,
      currency,
      imagesManual,
      offerId,
      publicMediaBaseUrl,
    });
    if (categoryId.trim()) {
      draft.description_category_id = categoryId.trim();
    }
    if (typeId.trim()) {
      draft.type_id = typeId.trim();
    }
    try {
      const pf = await preflightDraft("ozon", draft);
      setWarning(pf.ok ? [] : pf.errors);
    } catch {
      setWarning([]);
    }
    await act(() => freezeRelease({
      platform: "ozon",
      store_ref: storeRef,
      market,
      draft,
      idempotency_key: newKey(),
    }));
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="quick-listing-title" className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-4">
      <div className="my-6 w-full max-w-4xl rounded-xl border border-white/[0.12] bg-[#13161D]">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2">
            <PackageCheck className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
            <h2 id="quick-listing-title" className="text-sm font-semibold text-[#F1F3F5]">上架发布</h2>
            <span role="status" className="rounded-md border border-white/10 px-2 py-0.5 text-[10px] text-[#8B92A1]">
              {PUBLISHER_LABELS[mode] ?? (error ? "发布通道待核对" : "正在读取发布通道")}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveView("commerce");
                onClose();
              }}
              className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-[#D1D5DB] hover:bg-white/10 hover:text-white"
            >
              完整上架台
            </button>
            <button type="button" onClick={onClose} className="rounded-md p-1 text-[#8B92A1] hover:bg-white/10 hover:text-white" aria-label="关闭">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="space-y-4 p-5">
          {error && (
            <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>
          )}
          {warning.length > 0 && (
            <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-300">
              平台预检未通过（提交会被平台拒绝）：{warning.map((code) => preflightErrorLabel(code)).join("；")}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 rounded-lg border border-white/[0.08] p-3 sm:grid-cols-6">
            <select
              aria-label="候选 SKU"
              value={skuId}
              onChange={(e) => { setSkuId(e.target.value); setOfferId(""); }}
              className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB] sm:col-span-2"
            >
              <option value="">选择候选 SKU…</option>
              {skus.map((s) => (
                <option key={s.id} value={s.id}>{s.sku_code} · {s.product_name}</option>
              ))}
            </select>
            <input aria-label="Ozon 商家货号" value={offerId} onChange={(e) => setOfferId(e.target.value)} placeholder="Ozon 商家货号（offer_id）" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB] sm:col-span-2" />
            <input aria-label="上架价格" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="价格" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB]" />
            <input aria-label="上架币种" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} placeholder="币种" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 font-mono text-xs uppercase text-[#D1D5DB]" />
            <input aria-label="上架店铺" value={storeRef} onChange={(e) => setStoreRef(e.target.value)} placeholder="店铺" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB]" />
            <input aria-label="上架市场" value={market} onChange={(e) => setMarket(e.target.value.toUpperCase())} placeholder="市场" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB]" />
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[#D1D5DB] sm:col-span-6">
              <input
                type="checkbox"
                aria-label="在 Ozon 后台手动上传图片"
                checked={imagesManual}
                onChange={(e) => setImagesManual(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[#E5A93C]"
              />
              <span>在 Ozon 后台手动上传图片（无需公网 HTTPS 图床）</span>
            </label>
            <input
              aria-label="Ozon 类目 ID"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              placeholder="Ozon 类目 ID（description_category_id）"
              className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB] sm:col-span-3"
            />
            <input
              aria-label="Ozon 类型 ID"
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
              placeholder="Ozon 类型 ID（type_id）"
              className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB] sm:col-span-3"
            />
            <button type="button" disabled={busy || !mode} onClick={onFreeze} className="rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#090A0D] disabled:opacity-50 sm:col-span-6">
              {requiresPreparation ? "前往电商运营的上架审批补齐证据" : "冻结快照（生成 sha256）"}
            </button>
          </div>

          <div className="overflow-x-auto rounded-lg border border-white/[0.08]">
            <table className="w-full text-left text-xs">
              <thead className="bg-white/[0.03] text-[#8B92A1]">
                <tr>
                  <th className="px-3 py-2">平台 / 市场</th>
                  <th className="px-3 py-2">状态</th>
                  <th className="px-3 py-2">回执</th>
                  <th className="px-3 py-2">拒绝原因</th>
                  <th className="px-3 py-2">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 && (
                  <tr><td colSpan={5} className="px-3 py-6 text-center text-[#6B7280]">还没有发布记录，先从上面冻结一个快照</td></tr>
                )}
                {items.map((it) => (
                  <tr key={it.id} className="border-t border-white/[0.06] text-[#D1D5DB]">
                    <td className="px-3 py-2">{it.platform} · {it.market}</td>
                    <td className="px-3 py-2">
                      <span className={"rounded-md border px-1.5 py-0.5 text-[10px] " + (STATUS_TONE[it.status] ?? "border-white/10 text-[#9CA3AF]")}>{it.status === "SIMULATED" ? "本地模拟完成" : it.status}</span>
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px] text-[#8B92A1]">{it.external_ref || "—"}</td>
                    <td className="px-3 py-2 text-[10px] text-rose-300">{it.rejection_reason || "—"}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {it.status === "FROZEN" && (
                          <>
                            <button type="button" disabled={busy} onClick={() => {
                              if (it.preparation) { setActiveView("commerce"); onClose(); return; }
                              void act(() => approveRelease(it.id, { expected_sha: it.preview_sha256, idempotency_key: newKey() }));
                            }} className="inline-flex items-center gap-1 rounded border border-emerald-400/40 px-1.5 py-0.5 text-[10px] text-emerald-300 disabled:opacity-50"><ShieldCheck className="h-3 w-3" />{it.preparation ? "查看证据" : "批准"}</button>
                            <button type="button" disabled={busy} onClick={() => { const r = window.prompt("拒绝原因"); if (r) void act(() => rejectRelease(it.id, { expected_sha: it.preview_sha256, idempotency_key: newKey(), reason: r })); }} className="inline-flex items-center gap-1 rounded border border-rose-400/40 px-1.5 py-0.5 text-[10px] text-rose-300 disabled:opacity-50"><XCircle className="h-3 w-3" />拒绝</button>
                          </>
                        )}
                        {it.status === "APPROVED" && (
                          <>
                            <button type="button" disabled={busy || Boolean(it.approval_expired)} title={it.approval_expired ? "批准已过期，请驳回或重新冻结" : undefined} onClick={() => void act(() => submitRelease(it.id, { expected_sha: it.preview_sha256, payload: it.frozen, idempotency_key: newKey() }))} className="inline-flex items-center gap-1 rounded border border-[#E5A93C]/50 px-1.5 py-0.5 text-[10px] text-[#E5A93C] disabled:opacity-50"><Send className="h-3 w-3" />{it.approval_expired ? "已过期" : "提交"}</button>
                            <button type="button" disabled={busy} onClick={() => { const r = window.prompt("驳回原因"); if (r) void act(() => rejectRelease(it.id, { expected_sha: it.preview_sha256, idempotency_key: newKey(), reason: r })); }} className="inline-flex items-center gap-1 rounded border border-rose-400/40 px-1.5 py-0.5 text-[10px] text-rose-300 disabled:opacity-50"><XCircle className="h-3 w-3" />驳回</button>
                          </>
                        )}
                        <button type="button" disabled={busy} onClick={() => void act(() => refreshRelease(it.id))} className="inline-flex items-center gap-1 rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-[#9CA3AF] disabled:opacity-50"><RefreshCw className="h-3 w-3" />复核</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-[11px] text-[#6B7280]">
            由另一位成员批准。结果未知时，请核对原平台任务；本地模拟只记录工作台流程。
          </p>
        </div>
      </div>
    </div>
  );
}
