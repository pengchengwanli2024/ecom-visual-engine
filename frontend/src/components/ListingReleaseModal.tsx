import { useCallback, useEffect, useMemo, useState } from "react";
import { PackageCheck, RefreshCw, Send, X, XCircle } from "lucide-react";
import {
  approveListingRelease,
  capabilityGateRows,
  catalogueFootnote,
  fetchListingReleases,
  fetchOperatingContract,
  freezeListingRelease,
  identityColumnEntries,
  identitiesForRelease,
  listingDisplayBadge,
  listingUnknownNotes,
  outcomeRaw,
  preflightListingDraft,
  refreshListingRelease,
  rejectListingRelease,
  submitListingRelease,
  writeAllowed,
  type ListingRelease,
  type OperatingContractCatalogue,
} from "../api/client";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

const BADGE_TONE = "border-white/15 bg-white/[0.04] text-[#D1D5DB]";

function newKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "k-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
}

type DraftSku = {
  sku_code: string;
  product_name: string;
  tasks?: Array<{
    task_type: string;
    output_url?: string | null;
    slot_index: number;
  }>;
};

function draftForFreeze(sku: DraftSku, price: number): Record<string, unknown> {
  const images = (sku.tasks ?? [])
    .filter((task) => (task.task_type === "main" || task.task_type === "scene") && task.output_url)
    .sort((left, right) => left.slot_index - right.slot_index)
    .slice(0, 6)
    .map((task) => {
      const value = task.output_url as string;
      return /^https?:\/\//i.test(value)
        ? value
        : new URL(value, window.location.origin).toString();
    });
  // unclassified sku only. Do not assign offer_id from sku_code.
  return {
    schema: "listing-draft-v1",
    sku: sku.sku_code,
    title: sku.product_name,
    name: sku.product_name,
    price,
    currency: "RUB",
    images,
  };
}

export function ListingReleaseButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="listing_popup"
        className="hidden h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#12141C] px-2.5 text-xs text-[#9CA3AF] whitespace-nowrap shrink-0 transition-colors hover:border-white/20 hover:text-white sm:inline-flex"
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
  const [items, setItems] = useState<ListingRelease[]>([]);
  const [mode, setMode] = useState("");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [skuId, setSkuId] = useState("");
  const [price, setPrice] = useState("19.90");
  const [storeRef, setStoreRef] = useState("store-1");
  const [market, setMarket] = useState("RU");
  const [categoryId, setCategoryId] = useState("");
  const [typeId, setTypeId] = useState("");
  const [catalogue, setCatalogue] = useState<OperatingContractCatalogue | null>(null);

  const selected = useMemo(() => skus.find((s) => s.id === skuId), [skus, skuId]);

  const reload = useCallback(async () => {
    try {
      const data = await fetchListingReleases();
      setItems(data.items);
      setMode(data.publisher_mode);
    } catch (e) {
      setError(e instanceof Error ? e.message : "load_failed");
    }
  }, []);

  useEffect(() => {
    void reload();
    void fetchOperatingContract().then(setCatalogue);
  }, [reload]);

  const act = async (fn: () => Promise<ListingRelease>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "action_failed");
    } finally {
      setBusy(false);
    }
  };

  const onFreeze = async () => {
    if (!selected) {
      setError("unclassified_sku");
      return;
    }
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) {
      setError("price");
      return;
    }
    if (mode === "ozon" && (!categoryId.trim() || !typeId.trim())) {
      setError("description_category_id type_id");
      return;
    }
    const draft = draftForFreeze(selected, p);
    if (mode === "ozon") {
      draft.description_category_id = categoryId.trim();
      draft.type_id = typeId.trim();
    }
    const preflight = await preflightListingDraft("ozon", draft);
    setWarning(preflight && !preflight.ok ? preflight.errors : []);
    await act(() =>
      freezeListingRelease({
        platform: "ozon",
        store_ref: storeRef,
        market,
        draft,
        idempotency_key: newKey(),
      })
    );
  };

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-4">
      <div className="my-6 w-full max-w-4xl rounded-xl border border-white/[0.12] bg-[#13161D]">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2">
            <PackageCheck className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#F1F3F5]">上架发布</h2>
            <span className="rounded-md border border-white/10 px-2 py-0.5 font-mono text-[10px] text-[#8B92A1]">
              publisher_mode={mode}
            </span>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-[#8B92A1] hover:bg-white/10 hover:text-white" aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="space-y-0.5 font-mono text-[10px] text-[#6B7280]">
            {catalogueFootnote(catalogue).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 font-mono text-xs text-rose-300">{error}</div>
          )}
          {warning.length > 0 && (
            <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 font-mono text-xs text-amber-300">
              {warning.join(" ")}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 rounded-lg border border-white/[0.08] p-3 sm:grid-cols-5">
            <select
              aria-label="unclassified_sku"
              value={skuId}
              onChange={(e) => setSkuId(e.target.value)}
              className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB] sm:col-span-2"
            >
              <option value="">unclassified_sku</option>
              {skus.map((s) => (
                <option key={s.id} value={s.id}>{s.sku_code} · {s.product_name}</option>
              ))}
            </select>
            <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="price" aria-label="price" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB]" />
            <input value={storeRef} onChange={(e) => setStoreRef(e.target.value)} placeholder="store_ref" aria-label="store_ref" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB]" />
            <input value={market} onChange={(e) => setMarket(e.target.value)} placeholder="market" aria-label="market" className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB]" />
            {mode === "ozon" && (
              <>
                <input
                  aria-label="description_category_id"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  placeholder="description_category_id"
                  className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB] sm:col-span-2"
                />
                <input
                  aria-label="type_id"
                  value={typeId}
                  onChange={(e) => setTypeId(e.target.value)}
                  placeholder="type_id"
                  className="rounded-md border border-white/10 bg-[#0E1116] px-2 py-1.5 text-xs text-[#D1D5DB] sm:col-span-2"
                />
              </>
            )}
            <button type="button" disabled={busy} onClick={() => void onFreeze()} className="rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#090A0D] disabled:opacity-50 sm:col-span-5">
              freeze
            </button>
          </div>

          <div className="space-y-2">
            {items.length === 0 && (
              <p className="px-3 py-6 text-center font-mono text-xs text-[#6B7280]">listing_status</p>
            )}
            {items.map((it) => {
              const badge = listingDisplayBadge(it.status, catalogue);
              const identities = identityColumnEntries(identitiesForRelease(it));
              const outcome = outcomeRaw(it.result);
              return (
                <article key={it.id} className="rounded-lg border border-white/[0.08] p-3 text-xs text-[#D1D5DB]">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-mono text-[10px] text-[#8B92A1]">
                      platform={it.platform} market={it.market}
                    </p>
                    {badge && (
                      <span data-testid="listing-status-badge" className={"rounded-md border px-1.5 py-0.5 text-[10px] " + BADGE_TONE}>
                        {badge}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 grid gap-0.5 font-mono text-[10px]">
                    {identities.map((entry) => (
                      <span key={entry.key} data-testid={`identity-${entry.key}`}>
                        {entry.key}={entry.value}
                      </span>
                    ))}
                    <span data-testid="identity-candidate_is_platform_sku">candidate_is_platform_sku=false</span>
                  </div>
                  <div className="mt-2 grid gap-0.5 font-mono text-[10px]">
                    {capabilityGateRows(it.contract).map((row) => (
                      <span key={row.gate} data-testid={`gate-${row.gate}`}>
                        {row.gate}={row.value}
                        {row.error ? ` ${row.error}` : ""}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 font-mono text-[10px] text-[#9CA3AF]">marketplace_writes={String(it.marketplace_writes)}</p>
                  <p className="font-mono text-[10px] text-[#9CA3AF]">external_ref={it.external_ref}</p>
                  {outcome && <p className="font-mono text-[10px] text-[#9CA3AF]">outcome={outcome}</p>}
                  {listingUnknownNotes(it.status, catalogue).map((line) => (
                    <p key={line} className="font-mono text-[10px] text-[#D1D5DB]">{line}</p>
                  ))}
                  {it.rejection_reason && (
                    <p className="mt-1 font-mono text-[10px] text-rose-300">rejection_reason={it.rejection_reason}</p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {it.status === "FROZEN" && (
                      <>
                        <button type="button" disabled={busy} onClick={() => void act(() => approveListingRelease(it.id, { expected_sha: it.preview_sha256, idempotency_key: newKey() }))} className="inline-flex items-center gap-1 rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-[#D1D5DB] disabled:opacity-50">approve</button>
                        <button type="button" disabled={busy} onClick={() => { const reason = window.prompt("rejection_reason"); if (reason) void act(() => rejectListingRelease(it.id, { expected_sha: it.preview_sha256, idempotency_key: newKey(), reason })); }} className="inline-flex items-center gap-1 rounded border border-rose-400/40 px-1.5 py-0.5 text-[10px] text-rose-300 disabled:opacity-50"><XCircle className="h-3 w-3" />reject</button>
                      </>
                    )}
                    {it.status === "APPROVED" && writeAllowed(it.contract) === true && (
                      <button type="button" disabled={busy} onClick={() => void act(() => submitListingRelease(it.id, { expected_sha: it.preview_sha256, payload: it.frozen, idempotency_key: newKey() }))} className="inline-flex items-center gap-1 rounded border border-[#E5A93C]/50 px-1.5 py-0.5 text-[10px] text-[#E5A93C] disabled:opacity-50"><Send className="h-3 w-3" />submit</button>
                    )}
                    <button type="button" disabled={busy} onClick={() => void act(() => refreshListingRelease(it.id))} className="inline-flex items-center gap-1 rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-[#9CA3AF] disabled:opacity-50"><RefreshCw className="h-3 w-3" />refresh</button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
