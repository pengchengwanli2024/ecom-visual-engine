import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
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
import { Badge, Button, Input, SegmentedTabs, Select, type BadgeDot } from "./ui";

type ReleasePlatform = "ozon" | "amazon" | "tiktok" | "shopee" | "temu";

const PLATFORM_OPTIONS: ReadonlyArray<{
  id: ReleasePlatform;
  label: string;
  marketDefault: string;
  currencyDefault: string;
  liveApiSupported: boolean;
}> = [
  { id: "ozon", label: "Ozon", marketDefault: "RU", currencyDefault: "CNY", liveApiSupported: true },
  { id: "amazon", label: "Amazon", marketDefault: "US", currencyDefault: "USD", liveApiSupported: false },
  { id: "tiktok", label: "TikTok", marketDefault: "US", currencyDefault: "USD", liveApiSupported: false },
  { id: "shopee", label: "Shopee", marketDefault: "SG", currencyDefault: "SGD", liveApiSupported: false },
  { id: "temu", label: "Temu", marketDefault: "US", currencyDefault: "USD", liveApiSupported: false },
];

const STATUS_DOT: Record<string, BadgeDot> = {
  FROZEN: "accent",
  APPROVED: "verified",
  SUBMITTING: "accent",
  CONFIRMED: "verified",
  SIMULATED: "accent",
  REJECTED: "blocked",
  UNKNOWN: "blocked",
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

export function ListingReleaseButton({ onOpen }: { onOpen?: () => void } = {}) {
  const [open, setOpen] = useState(false);
  const handleOpen = () => {
    if (onOpen) {
      onOpen();
      return;
    }
    setOpen(true);
  };
  const standaloneModal = !onOpen && open ? <ListingReleaseModal onClose={() => setOpen(false)} /> : null;
  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        title="上架发布：冻结 → 批准 → 提交 → 复核"
        className="hidden h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-[var(--ef-ink-muted)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
      >
        <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
        <span>上架</span>
      </button>
      {standaloneModal && (typeof document !== "undefined" ? createPortal(standaloneModal, document.body) : standaloneModal)}
    </>
  );
}

export function ListingReleaseModal({
  initialSkuId,
  onClose,
}: {
  initialSkuId?: string | null;
  onClose: () => void;
}) {
  const skus = useWorkbenchStore((s) => s.skus);
  const selectedSkuId = useWorkbenchStore((s) => s.selectedSkuId);
  const tasks = useWorkbenchStore((s) => s.tasks);
  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const setSmartOpsTab = useWorkbenchStore((s) => s.setSmartOpsTab);
  const [items, setItems] = useState<ListingRelease[]>([]);
  const [platform, setPlatform] = useState<ReleasePlatform>("ozon");
  const [mode, setMode] = useState("");
  const [requiresPreparation, setRequiresPreparation] = useState(false);
  const [publicMediaBaseUrl, setPublicMediaBaseUrl] = useState("");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [pendingReject, setPendingReject] = useState<{
    item: ListingRelease;
    actionLabel: "拒绝" | "驳回";
  } | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [skuId, setSkuId] = useState(
    () => initialSkuId || selectedSkuId || skus[0]?.id || ""
  );
  const [offerId, setOfferId] = useState("");
  const [price, setPrice] = useState("19.90");
  const [currency, setCurrency] = useState("CNY");
  const [imagesManual, setImagesManual] = useState(false);
  const [storeRef, setStoreRef] = useState("store-1");
  const [market, setMarket] = useState("RU");
  const [categoryId, setCategoryId] = useState("");
  const [typeId, setTypeId] = useState("");

  const openFullReleaseWorkbench = useCallback(() => {
    setSmartOpsTab("release");
    setActiveView("smart-ops");
    onClose();
  }, [onClose, setActiveView, setSmartOpsTab]);

  useEffect(() => {
    if (initialSkuId && skus.some((s) => s.id === initialSkuId)) {
      setSkuId(initialSkuId);
      return;
    }
    if (!skuId && skus.length > 0) {
      setSkuId(selectedSkuId && skus.some((s) => s.id === selectedSkuId) ? selectedSkuId : skus[0].id);
    }
  }, [initialSkuId, selectedSkuId, skuId, skus]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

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
  const activePlatformMeta =
    PLATFORM_OPTIONS.find((item) => item.id === platform) ?? PLATFORM_OPTIONS[0];

  const onFreeze = async () => {
    if (requiresPreparation) {
      openFullReleaseWorkbench();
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

  const handleConfirmReject = async () => {
    if (!pendingReject) return;
    const reason = rejectReason.trim();
    if (!reason) {
      setError("请填写拒绝或驳回原因");
      return;
    }
    const target = pendingReject.item;
    await act(() =>
      rejectRelease(target.id, {
        expected_sha: target.preview_sha256,
        idempotency_key: newKey(),
        reason,
      })
    );
    setPendingReject(null);
    setRejectReason("");
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-listing-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/45 p-3 backdrop-blur-sm sm:p-4"
    >
      <div className="ef-modal-enter my-auto flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <PackageCheck className="h-4 w-4 shrink-0 text-[var(--ef-ink)]" aria-hidden="true" />
            <h2 id="quick-listing-title" className="font-display text-sm font-semibold text-[var(--ef-ink)]">
              上架发布
            </h2>
            <Badge
              role="status"
              variant="neutral"
              dot={
                mode === "ozon" || mode === "external"
                  ? "verified"
                  : mode === "simulated"
                    ? "accent"
                    : "muted"
              }
            >
              {PUBLISHER_LABELS[mode] ?? (error ? "发布通道待核对" : "正在读取发布通道")}
            </Badge>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="xs"
              onClick={openFullReleaseWorkbench}
            >
              完整上架台
            </Button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
              aria-label="关闭"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div role="alert" className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]">
              {error}
            </div>
          )}
          {warning.length > 0 && (
            <div className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink-secondary)]">
              平台预检未通过（提交会被平台拒绝）：{warning.map((code) => preflightErrorLabel(code)).join("；")}
            </div>
          )}

          {/* 5-Platform Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedTabs
              ariaLabel="选择上架目标平台"
              variant="pill"
              value={platform}
              onChange={(next) => {
                setPlatform(next);
                const meta = PLATFORM_OPTIONS.find((item) => item.id === next);
                if (meta) {
                  setMarket(meta.marketDefault);
                  setCurrency(meta.currencyDefault);
                }
              }}
              items={PLATFORM_OPTIONS.map((item) => ({
                id: item.id,
                label: item.label,
                dot: item.liveApiSupported ? "verified" : "muted",
                testId: `listing-platform-${item.id}`,
              }))}
            />
            <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
              {activePlatformMeta.liveApiSupported
                ? "Ozon 直连 API 冻结与提交"
                : `${activePlatformMeta.label} 草案预检转交`}
            </span>
          </div>

          {platform === "ozon" ? (
            <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3.5 sm:grid-cols-6">
              <Select
                inputSize="sm"
                aria-label="候选 SKU"
                value={skuId}
                onChange={(e) => { setSkuId(e.target.value); setOfferId(""); }}
                className="sm:col-span-2"
              >
                <option value="">选择候选 SKU…</option>
                {skus.map((s) => (
                  <option key={s.id} value={s.id}>{s.sku_code} · {s.product_name}</option>
                ))}
              </Select>
              <Input
                inputSize="sm"
                aria-label="Ozon 商家货号"
                value={offerId}
                onChange={(e) => setOfferId(e.target.value)}
                placeholder="Ozon 商家货号（offer_id）"
                className="sm:col-span-2"
              />
              <Input
                inputSize="sm"
                mono
                aria-label="上架价格"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="价格"
              />
              <Input
                inputSize="sm"
                mono
                aria-label="上架币种"
                value={currency}
                maxLength={3}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                placeholder="币种"
                className="uppercase"
              />
              <Input
                inputSize="sm"
                aria-label="上架店铺"
                value={storeRef}
                onChange={(e) => setStoreRef(e.target.value)}
                placeholder="店铺"
                className="sm:col-span-3"
              />
              <Input
                inputSize="sm"
                aria-label="上架市场"
                value={market}
                onChange={(e) => setMarket(e.target.value.toUpperCase())}
                placeholder="市场"
                className="sm:col-span-3"
              />
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--ef-ink-secondary)] sm:col-span-6">
                <input
                  type="checkbox"
                  aria-label="在 Ozon 后台手动上传图片"
                  checked={imagesManual}
                  onChange={(e) => setImagesManual(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--ef-primary)]"
                />
                <span>在 Ozon 后台手动上传图片</span>
              </label>
              <Input
                inputSize="sm"
                mono
                aria-label="Ozon 类目 ID"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                placeholder="Ozon 类目 ID（description_category_id）"
                className="sm:col-span-3"
              />
              <Input
                inputSize="sm"
                mono
                aria-label="Ozon 类型 ID"
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
                placeholder="Ozon 类型 ID（type_id）"
                className="sm:col-span-3"
              />
              <Button
                variant="primary"
                size="md"
                loading={busy}
                disabled={busy || !mode}
                onClick={() => void onFreeze()}
                className="w-full sm:col-span-6"
              >
                {requiresPreparation ? "前往智能运营的上架审批补齐证据" : "冻结快照（生成 sha256）"}
              </Button>
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge variant="neutral" dot="accent">
                    {activePlatformMeta.label} 草案与预检转交
                  </Badge>
                  <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                    {activePlatformMeta.marketDefault} · {activePlatformMeta.currencyDefault}
                  </span>
                </div>
                {selected && (
                  <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                    当前 SKU：{selected.sku_code}
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                当前后端直连发布通道执行 Ozon API 提交；{activePlatformMeta.label} 平台的合规风控校验、单位经济测算与上架草案准备请在「智能运营 → 上架发布」工作台完成。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={openFullReleaseWorkbench}
                >
                  前往智能运营发布台
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPlatform("ozon");
                    setMarket("RU");
                    setCurrency("CNY");
                  }}
                >
                  切回 Ozon 直连发布
                </Button>
              </div>
            </div>
          )}

          {pendingReject && (
            <div
              role="region"
              aria-label="填写拒绝或驳回原因"
              className="space-y-2.5 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[var(--ef-blocked)]">
                  确认{pendingReject.actionLabel}发布单（{pendingReject.item.platform} · {pendingReject.item.market}）
                </span>
                <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                  {pendingReject.item.external_ref || pendingReject.item.id.slice(0, 8)}
                </span>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Input
                  inputSize="sm"
                  aria-label="拒绝或驳回原因"
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && rejectReason.trim()) {
                      e.preventDefault();
                      void handleConfirmReject();
                    }
                  }}
                  placeholder={`请输入${pendingReject.actionLabel}原因...`}
                  className="min-w-0 flex-1"
                />
                <div className="flex shrink-0 items-center justify-end gap-2">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setPendingReject(null);
                      setRejectReason("");
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    variant="danger"
                    size="xs"
                    loading={busy}
                    disabled={busy || !rejectReason.trim()}
                    onClick={() => void handleConfirmReject()}
                  >
                    确认{pendingReject.actionLabel}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Mobile Card List (<640px) */}
          <div className="space-y-2 sm:hidden">
            {items.length === 0 ? (
              <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-6 text-center text-xs text-[var(--ef-ink-muted)]">
                暂无发布记录
              </div>
            ) : (
              items.map((it) => (
                <div
                  key={it.id}
                  className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[var(--ef-ink)]">
                      {it.platform} · {it.market}
                    </span>
                    <Badge
                      variant="neutral"
                      dot={STATUS_DOT[it.status] ?? "muted"}
                    >
                      {it.status === "SIMULATED" ? "本地模拟完成" : it.status}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ef-ink-muted)]">
                    <span className="truncate font-mono-tabular">
                      回执：{it.external_ref || "—"}
                    </span>
                    {it.rejection_reason && (
                      <span className="text-[var(--ef-blocked)]">
                        原因：{it.rejection_reason}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {it.status === "FROZEN" && (
                      <>
                        <Button
                          variant="primary"
                          size="xs"
                          disabled={busy}
                          leftIcon={<ShieldCheck className="h-3 w-3" aria-hidden="true" />}
                          onClick={() => {
                            if (it.preparation) {
                              openFullReleaseWorkbench();
                              return;
                            }
                            void act(() =>
                              approveRelease(it.id, {
                                expected_sha: it.preview_sha256,
                                idempotency_key: newKey(),
                              })
                            );
                          }}
                        >
                          {it.preparation ? "查看证据" : "批准"}
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={busy}
                          leftIcon={<XCircle className="h-3 w-3" aria-hidden="true" />}
                          onClick={() => {
                            setPendingReject({ item: it, actionLabel: "拒绝" });
                            setRejectReason("");
                            setError("");
                          }}
                        >
                          拒绝
                        </Button>
                      </>
                    )}
                    {it.status === "APPROVED" && (
                      <>
                        <Button
                          variant="primary"
                          size="xs"
                          disabled={busy || Boolean(it.approval_expired)}
                          title={it.approval_expired ? "批准已过期，请驳回或重新冻结" : undefined}
                          leftIcon={<Send className="h-3 w-3" aria-hidden="true" />}
                          onClick={() =>
                            void act(() =>
                              submitRelease(it.id, {
                                expected_sha: it.preview_sha256,
                                payload: it.frozen,
                                idempotency_key: newKey(),
                              })
                            )
                          }
                        >
                          {it.approval_expired ? "已过期" : "提交"}
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={busy}
                          leftIcon={<XCircle className="h-3 w-3" aria-hidden="true" />}
                          onClick={() => {
                            setPendingReject({ item: it, actionLabel: "驳回" });
                            setRejectReason("");
                            setError("");
                          }}
                        >
                          驳回
                        </Button>
                      </>
                    )}
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busy}
                      leftIcon={<RefreshCw className="h-3 w-3" aria-hidden="true" />}
                      onClick={() => void act(() => refreshRelease(it.id))}
                    >
                      复核
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop Table (>=640px) */}
          <div className="hidden overflow-x-auto rounded-xl border border-[var(--ef-border)] sm:block">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]">
                <tr>
                  <th className="px-3 py-2.5 font-medium">平台 / 市场</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-3 py-2.5 font-medium">回执</th>
                  <th className="px-3 py-2.5 font-medium">拒绝原因</th>
                  <th className="px-3 py-2.5 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-[var(--ef-ink-muted)]">
                      暂无发布记录
                    </td>
                  </tr>
                )}
                {items.map((it) => (
                  <tr key={it.id} className="border-t border-[var(--ef-divider)] text-[var(--ef-ink-secondary)]">
                    <td className="px-3 py-2">{it.platform} · {it.market}</td>
                    <td className="px-3 py-2">
                      <Badge
                        variant="neutral"
                        dot={STATUS_DOT[it.status] ?? "muted"}
                      >
                        {it.status === "SIMULATED" ? "本地模拟完成" : it.status}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">{it.external_ref || "—"}</td>
                    <td className="px-3 py-2 text-[10px] text-[var(--ef-blocked)]">{it.rejection_reason || "—"}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {it.status === "FROZEN" && (
                          <>
                            <Button
                              variant="primary"
                              size="xs"
                              disabled={busy}
                              leftIcon={<ShieldCheck className="h-3 w-3" aria-hidden="true" />}
                              onClick={() => {
                                if (it.preparation) {
                                  openFullReleaseWorkbench();
                                  return;
                                }
                                void act(() =>
                                  approveRelease(it.id, {
                                    expected_sha: it.preview_sha256,
                                    idempotency_key: newKey(),
                                  })
                                );
                              }}
                            >
                              {it.preparation ? "查看证据" : "批准"}
                            </Button>
                            <Button
                              variant="danger"
                              size="xs"
                              disabled={busy}
                              leftIcon={<XCircle className="h-3 w-3" aria-hidden="true" />}
                              onClick={() => {
                                setPendingReject({ item: it, actionLabel: "拒绝" });
                                setRejectReason("");
                                setError("");
                              }}
                            >
                              拒绝
                            </Button>
                          </>
                        )}
                        {it.status === "APPROVED" && (
                          <>
                            <Button
                              variant="primary"
                              size="xs"
                              disabled={busy || Boolean(it.approval_expired)}
                              title={it.approval_expired ? "批准已过期，请驳回或重新冻结" : undefined}
                              leftIcon={<Send className="h-3 w-3" aria-hidden="true" />}
                              onClick={() =>
                                void act(() =>
                                  submitRelease(it.id, {
                                    expected_sha: it.preview_sha256,
                                    payload: it.frozen,
                                    idempotency_key: newKey(),
                                  })
                                )
                              }
                            >
                              {it.approval_expired ? "已过期" : "提交"}
                            </Button>
                            <Button
                              variant="danger"
                              size="xs"
                              disabled={busy}
                              leftIcon={<XCircle className="h-3 w-3" aria-hidden="true" />}
                              onClick={() => {
                                setPendingReject({ item: it, actionLabel: "驳回" });
                                setRejectReason("");
                                setError("");
                              }}
                            >
                              驳回
                            </Button>
                          </>
                        )}
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          leftIcon={<RefreshCw className="h-3 w-3" aria-hidden="true" />}
                          onClick={() => void act(() => refreshRelease(it.id))}
                        >
                          复核
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
