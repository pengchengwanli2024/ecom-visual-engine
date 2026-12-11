import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  CheckCircle2,
  CircleDollarSign,
  FileCheck2,
  Loader2,
  PackageSearch,
  Save,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  calculateRestockPlan,
  calculateSnapshotRestock,
  calculateUnitEconomics,
  type RestockResult,
  type RestockSnapshotBasis,
  type UnitEconomicsResult,
} from '../api/client';
import { saveSkuCost } from '../api/commerce';
import { ListingReleasePanel } from './ListingReleasePanel';
import { CommerceOverviewPanel } from './CommerceOverviewPanel';
import { OzonPriceReleasePanel } from './OzonPriceReleasePanel';
import { OzonFbsPanel } from './OzonFbsPanel';
import { useWorkbenchStore, type CommerceReleaseKind } from '../store/useWorkbenchStore';

type CommerceTab = 'overview' | 'economics' | 'restock' | 'listing' | 'price' | 'fbs';
const RELEASE_TABS = { listing: 'listing', ozon_price: 'price', ozon_fbs: 'fbs' } as const satisfies Record<CommerceReleaseKind, CommerceTab>;

const COMMERCE_TAB_CLASS = 'inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-2 text-[11px] transition-colors sm:gap-1.5 sm:px-3 sm:text-xs';

const FIELD_LABELS: Record<string, string> = {
  currency: '结算币种',
  price: '含税售价',
  purchase_cost: '采购成本',
  domestic_shipping: '国内运费',
  packaging: '包装成本',
  fulfillment_cost: '履约成本',
  electronic_fee: '电子交易费',
  commission_rate: '平台佣金率',
  payment_rate: '支付费率',
  return_rate: '退货损耗率',
  ad_rate: '广告费率',
  available: '当前可用库存',
  sold_units: '观察期销量',
  window_days: '观察窗口天数',
  lead_time_days: '采购交期天数',
  safety_days: '安全库存天数',
  pack_size: '供应商装箱数',
};

function fieldLabel(key: string): string {
  return FIELD_LABELS[key] || key;
}

function numberValue(value: string): number | undefined {
  if (value.trim() === '') return undefined;
  return Number(value);
}

function StatusBanner({
  status,
  missing,
}: {
  status: 'HOLD' | 'CALCULATED';
  missing: string[];
}) {
  if (status === 'CALCULATED') {
    return (
      <div role="status" className="flex items-center gap-2 rounded-xl border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-3.5 py-2.5 text-xs text-[var(--ef-verified)]">
        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="font-semibold">测算已完成，等待经营人员复核</p>
      </div>
    );
  }
  return (
    <div role="status" className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3.5 py-3 text-xs text-[var(--ef-ink)]">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--ef-ink-secondary)]" aria-hidden="true" />
        <p className="font-semibold">暂不能计算，请补齐必要输入</p>
      </div>
      {missing.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label="缺失字段">
          {missing.map((key) => (
            <span
              key={key}
              className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] text-[var(--ef-ink-secondary)]"
            >
              {fieldLabel(key)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function AssumptionList({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--ef-ink-muted)]">
        测算口径
      </p>
      <ul className="mt-2 space-y-1.5 text-[11px] leading-5 text-[var(--ef-ink-secondary)]">
        {items.map((item) => (
          <li key={item} className="flex gap-2">
            <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[var(--ef-ink-muted)]" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MoneyField({
  id,
  label,
  value,
  onChange,
  suffix,
  step = 'any',
  max,
  placeholder = '必填',
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  suffix?: string;
  step?: string;
  max?: string;
  placeholder?: string;
}) {
  return (
    <label htmlFor={id} className="block">
      <span className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--ef-ink-secondary)]">
        {label}
        {suffix && <span className="text-[10px] font-normal text-[var(--ef-ink-muted)]">{suffix}</span>}
      </span>
      <input
        id={id}
        type="number"
        min="0"
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none transition-colors placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
      />
    </label>
  );
}

function EconomicsPanel() {
  const skus = useWorkbenchStore((s) => s.skus);
  const selectedSkuId = useWorkbenchStore((s) => s.selectedSkuId);
  const openCopilot = useWorkbenchStore((s) => s.openCopilot);
  const [fields, setFields] = useState({
    currency: 'EUR',
    price: '',
    purchase_cost: '',
    domestic_shipping: '',
    packaging: '',
    fulfillment_cost: '',
    electronic_fee: '',
    commission_rate: '',
    payment_rate: '',
    return_rate: '',
    ad_rate: '',
  });
  const [result, setResult] = useState<UnitEconomicsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [syncSkuId, setSyncSkuId] = useState(() => selectedSkuId || skus[0]?.id || '');
  const [syncingCost, setSyncingCost] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!syncSkuId && skus.length > 0) {
      setSyncSkuId(selectedSkuId && skus.some((s) => s.id === selectedSkuId) ? selectedSkuId : skus[0].id);
    }
  }, [selectedSkuId, skus, syncSkuId]);

  const update = (key: keyof typeof fields, value: string) => {
    setFields((current) => ({ ...current, [key]: value }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const payload = Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [
          key,
          key === 'currency' ? value.trim() : numberValue(value),
        ])
      );
      setResult(await calculateUnitEconomics(payload));
    } catch (reason) {
      setResult(null);
      setError(reason instanceof Error ? reason.message : '测算请求失败');
    } finally {
      setLoading(false);
    }
  };

  const fillEconomicsSample = () => {
    setFields({
      currency: 'EUR',
      price: '29.90',
      purchase_cost: '7.80',
      domestic_shipping: '1.40',
      packaging: '0.80',
      fulfillment_cost: '3.20',
      electronic_fee: '0.35',
      commission_rate: '0.15',
      payment_rate: '0.025',
      return_rate: '0.04',
      ad_rate: '0.08',
    });
    setError('');
  };

  return (
    <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <form
        onSubmit={submit}
        className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">贡献毛利测算</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fillEconomicsSample}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              填入示例试算
            </button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label htmlFor="commerce-currency" className="block">
            <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
              结算币种
            </span>
            <input
              id="commerce-currency"
              value={fields.currency}
              onChange={(event) => update('currency', event.target.value.toUpperCase())}
              maxLength={3}
              className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs uppercase text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
            />
          </label>
          <MoneyField
            id="commerce-price"
            label="含税售价"
            placeholder="如 29.90"
            value={fields.price}
            onChange={(value) => update('price', value)}
          />
          <MoneyField
            id="commerce-purchase"
            label="采购成本"
            placeholder="如 7.80"
            value={fields.purchase_cost}
            onChange={(value) => update('purchase_cost', value)}
          />
          <MoneyField
            id="commerce-shipping"
            label="国内运费"
            placeholder="如 1.40"
            value={fields.domestic_shipping}
            onChange={(value) => update('domestic_shipping', value)}
          />
          <MoneyField
            id="commerce-packaging"
            label="包装成本"
            placeholder="如 0.80"
            value={fields.packaging}
            onChange={(value) => update('packaging', value)}
          />
          <MoneyField
            id="commerce-fulfillment"
            label="履约成本"
            placeholder="如 3.20"
            value={fields.fulfillment_cost}
            onChange={(value) => update('fulfillment_cost', value)}
          />
          <MoneyField
            id="commerce-electronic"
            label="电子交易费"
            placeholder="如 0.35"
            value={fields.electronic_fee}
            onChange={(value) => update('electronic_fee', value)}
          />
          {[
            ['commission_rate', '平台佣金率', '如 0.15（即 15%）'],
            ['payment_rate', '支付费率', '如 0.025（即 2.5%）'],
            ['return_rate', '退货损耗率', '如 0.04（即 4%）'],
            ['ad_rate', '广告费率', '如 0.08（即 8%）'],
          ].map(([key, label, hint]) => (
            <MoneyField
              key={key}
              id={`commerce-${key}`}
              label={label}
              suffix="0–1 小数"
              placeholder={hint}
              step="any"
              max="1"
              value={fields[key as keyof typeof fields]}
              onChange={(value) => update(key as keyof typeof fields, value)}
            />
          ))}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ef-border)] pt-4">
          <p className="flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
            仅测算草稿
          </p>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-wait disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Calculator className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            计算贡献毛利
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]">
            {error}
          </p>
        )}
      </form>

      <section className="flex min-h-72 flex-col gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CircleDollarSign className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[var(--ef-ink)]">决策结果</h2>
          </div>
          {result?.status === 'CALCULATED' && (() => {
            const rate = (result.contribution_rate ?? 0) * 100;
            const dotColor = rate >= 20 ? 'bg-[#16A34A]' : rate >= 8 ? 'bg-[#2563EB]' : 'bg-[#DC2626]';
            const label = rate >= 20 ? '健康盈利' : rate >= 8 ? '利润偏薄' : '亏损风险';
            return (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                <span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} aria-hidden="true" />
                {label} · {rate.toFixed(1)}%
              </span>
            );
          })()}
        </div>
        {!result ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] px-5 text-center text-xs text-[var(--ef-ink-muted)]">
            填写成本与费率后开始测算
          </div>
        ) : (
          <>
            <StatusBanner status={result.status} missing={result.missing} />
            {result.status === 'CALCULATED' && (() => {
              const priceVal = numberValue(fields.price) ?? 0;
              const supplyCost = (numberValue(fields.purchase_cost) ?? 0) + (numberValue(fields.domestic_shipping) ?? 0);
              const fulfillCost = (numberValue(fields.packaging) ?? 0) + (numberValue(fields.fulfillment_cost) ?? 0) + (numberValue(fields.electronic_fee) ?? 0);
              const platformCost = priceVal * ((numberValue(fields.commission_rate) ?? 0) + (numberValue(fields.payment_rate) ?? 0));
              const marketingLoss = priceVal * ((numberValue(fields.ad_rate) ?? 0) + (numberValue(fields.return_rate) ?? 0));
              const profitVal = Math.max(0, result.contribution ?? 0);
              const denom = Math.max(0.01, supplyCost + fulfillCost + platformCost + marketingLoss + profitVal);
              const breakEvenAcos = Math.max(0, (result.contribution_rate ?? 0) + (numberValue(fields.ad_rate) ?? 0));
              const segments = [
                { label: '采购物流', value: supplyCost, pct: (supplyCost / denom) * 100, color: '#111315' },
                { label: '履约包装', value: fulfillCost, pct: (fulfillCost / denom) * 100, color: '#64748B' },
                { label: '佣金支付', value: platformCost, pct: (platformCost / denom) * 100, color: '#2563EB' },
                { label: '广告退货', value: marketingLoss, pct: (marketingLoss / denom) * 100, color: '#DC2626' },
                { label: '贡献毛利', value: profitVal, pct: (profitVal / denom) * 100, color: '#16A34A' },
              ].filter((seg) => seg.value > 0);
              const handleSyncToSku = async () => {
                if (!syncSkuId) return;
                setSyncingCost(true);
                setSyncNotice(null);
                try {
                  const saved = await saveSkuCost(syncSkuId, {
                    currency: fields.currency.trim() || 'EUR',
                    price: numberValue(fields.price) ?? null,
                    purchase_cost: numberValue(fields.purchase_cost) ?? null,
                    domestic_shipping: numberValue(fields.domestic_shipping) ?? null,
                    packaging: numberValue(fields.packaging) ?? null,
                    fulfillment_cost: numberValue(fields.fulfillment_cost) ?? null,
                    electronic_fee: numberValue(fields.electronic_fee) ?? null,
                    commission_rate: numberValue(fields.commission_rate) ?? null,
                    payment_rate: numberValue(fields.payment_rate) ?? null,
                    return_rate: numberValue(fields.return_rate) ?? null,
                    ad_rate: numberValue(fields.ad_rate) ?? null,
                  });
                  setSyncNotice({
                    type: 'ok',
                    text: `已同步写入 ${saved.sku_code} 成本档案`,
                  });
                } catch (syncErr) {
                  setSyncNotice({
                    type: 'err',
                    text: syncErr instanceof Error ? syncErr.message : '写入成本档案失败',
                  });
                } finally {
                  setSyncingCost(false);
                }
              };
              return (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                      <p className="text-[11px] text-[var(--ef-ink-muted)]">总成本</p>
                      <p className="mt-1 font-mono-tabular text-xl font-semibold text-[var(--ef-ink)]">
                        {result.currency} {result.total_cost?.toFixed(2)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                      <p className="text-[11px] text-[var(--ef-ink-muted)]">贡献毛利</p>
                      <p className={`mt-1 font-mono-tabular text-xl font-semibold ${(result.contribution ?? 0) < 0 ? 'text-[var(--ef-blocked)]' : 'text-[var(--ef-ink)]'}`}>
                        {result.contribution != null && result.contribution < 0 ? '−' : ''}
                        {result.currency} {Math.abs(result.contribution || 0).toFixed(2)}
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2">
                      <span className="text-[var(--ef-ink-muted)]">贡献毛利率</span>
                      <strong className="float-right font-mono-tabular text-[var(--ef-ink)]">
                        {((result.contribution_rate || 0) * 100).toFixed(2)}%
                      </strong>
                    </div>
                    <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2" title="广告费率超过此上限即开始亏损">
                      <span className="text-[var(--ef-ink-muted)]">盈亏广告上限</span>
                      <strong className="float-right font-mono-tabular text-[var(--ef-ink)]">
                        {(breakEvenAcos * 100).toFixed(1)}%
                      </strong>
                    </div>
                  </div>

                  {/* Cost & Profit Structure Visual Bar */}
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                    <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--ef-ink-muted)]">
                      <span className="font-medium text-[var(--ef-ink-secondary)]">售价成本结构拆解</span>
                      <span className="font-mono-tabular">按售价 {result.currency} {priceVal.toFixed(2)}</span>
                    </div>
                    <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--ef-border)]">
                      {segments.map((seg) => (
                        <div
                          key={seg.label}
                          title={`${seg.label}: ${result.currency} ${seg.value.toFixed(2)} (${seg.pct.toFixed(1)}%)`}
                          style={{ width: `${seg.pct}%`, backgroundColor: seg.color }}
                          className="h-full transition-all"
                        />
                      ))}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[var(--ef-ink-muted)]">
                      {segments.map((seg) => (
                        <span key={seg.label} className="inline-flex items-center gap-1">
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: seg.color }}
                            aria-hidden="true"
                          />
                          {seg.label}
                          <strong className="font-mono-tabular text-[var(--ef-ink)]">
                            {seg.pct.toFixed(1)}%
                          </strong>
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Sync to SKU Cost Profile & AI Advice */}
                  {skus.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label="选择要写入成本档案的 SKU"
                          value={syncSkuId}
                          onChange={(e) => {
                            setSyncSkuId(e.target.value);
                            setSyncNotice(null);
                          }}
                          className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                        >
                          {skus.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.sku_code} · {item.product_name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!syncSkuId || syncingCost}
                          onClick={() => void handleSyncToSku()}
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-[11px] font-semibold text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                        >
                          {syncingCost ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Save className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          写入 SKU 成本档案
                        </button>
                      </div>
                      {syncNotice && (
                        <p
                          role="status"
                          className={`text-[11px] ${
                            syncNotice.type === 'ok' ? 'text-[var(--ef-verified)]' : 'text-[var(--ef-blocked)]'
                          }`}
                        >
                          {syncNotice.text}
                        </p>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      openCopilot({
                        prompt: `当前测算售价 ${result.currency} ${priceVal.toFixed(2)}，总成本 ${result.total_cost?.toFixed(2)}，贡献毛利 ${result.contribution?.toFixed(2)}（${((result.contribution_rate || 0) * 100).toFixed(1)}%），盈亏广告上限 ${(breakEvenAcos * 100).toFixed(1)}%。请结合跨境电商定价策略给出提毛利与投放建议。`,
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--ef-accent)]" aria-hidden="true" />
                    让 AI 副驾驶给出定价与降本建议
                  </button>
                </>
              );
            })()}
            <AssumptionList items={result.assumptions} />
          </>
        )}
      </section>
    </div>
  );
}

const RESTOCK_SOURCE_ERRORS: Record<string, string> = {
  collection_store_not_authorized: '当前工作区无权读取此店铺。请返回经营概览。',
  restock_snapshot_unavailable: '销售或库存快照缺失、过期或未通过核验。请返回经营概览重新采集。',
  restock_snapshot_changed: '快照已更新。请返回经营概览，从最新快照发起测算。',
  restock_sku_incomplete: '此 SKU 缺少销售或库存记录。请返回经营概览核对数据来源。',
  restock_snapshot_period_invalid: '该快照的销售观察期无法用于补货测算，请核对起止时间。',
};

const RESTOCK_FIELDS = [
  { key: 'available', suffix: '件', hint: '如 120' },
  { key: 'sold_units', suffix: '件', hint: '如 90' },
  { key: 'window_days', suffix: '天', max: '365', hint: '如 30' },
  { key: 'lead_time_days', suffix: '天', max: '365', hint: '如 14' },
  { key: 'safety_days', suffix: '天', max: '365', hint: '如 10' },
  { key: 'pack_size', suffix: '件', max: '1000000000', hint: '如 20' },
] as const;

const snapshotTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function RestockSource({ basis }: { basis: RestockSnapshotBasis }) {
  const { sales, inventory } = basis.snapshot_sources;
  return (
    <section className="mb-4 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3">
      <h3 className="break-all text-xs font-semibold text-[var(--ef-ink)]">
        {basis.sku_namespace === 'seller_offer_id' && '商家货号 '}
        {basis.sku_namespace === 'platform_sku' && '平台 SKU '}
        {basis.sku} <span className="font-normal text-[var(--ef-ink-muted)]">· {basis.platform} · {basis.store_ref}</span>
      </h3>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[11px] leading-5 text-[var(--ef-ink)]">
        <div><dt className="text-[var(--ef-ink-muted)]">观察期销量</dt><dd className="font-mono-tabular">{basis.sold_units} 件</dd></div>
        <div><dt className="text-[var(--ef-ink-muted)]">当前可用库存</dt><dd className="font-mono-tabular">{basis.available} 件</dd></div>
        <div className="col-span-2">
          <dt className="text-[var(--ef-ink-muted)]">销售观察期</dt>
          <dd className="font-mono-tabular">{snapshotTime.format(new Date(basis.period_start))} 至 {snapshotTime.format(new Date(basis.period_end))}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-[var(--ef-ink-muted)]">销售来源</dt>
          <dd className="break-all font-mono-tabular">{sales.source_ref}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-[var(--ef-ink-muted)]">库存来源</dt>
          <dd className="break-all font-mono-tabular">{inventory.source_ref} · {snapshotTime.format(new Date(inventory.observed_at))}</dd>
        </div>
      </dl>
    </section>
  );
}

function RestockPanel({
  basis,
  onOverview,
  onManual,
}: {
  basis?: RestockSnapshotBasis;
  onOverview: () => void;
  onManual: () => void;
}) {
  const [fields, setFields] = useState({
    available: '',
    sold_units: '',
    window_days: '30',
    lead_time_days: '',
    safety_days: '',
    pack_size: '',
  });
  const [result, setResult] = useState<RestockResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (basis) titleRef.current?.focus();
  }, [basis]);

  const update = (key: keyof typeof fields, value: string) => {
    setFields((current) => ({ ...current, [key]: value }));
    setError('');
    setResult(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const parameters = {
        lead_time_days: numberValue(fields.lead_time_days),
        safety_days: numberValue(fields.safety_days),
        pack_size: numberValue(fields.pack_size),
      };
      const next = basis
        ? await calculateSnapshotRestock(basis, parameters)
        : await calculateRestockPlan({
            ...parameters,
            available: numberValue(fields.available),
            sold_units: numberValue(fields.sold_units),
            window_days: numberValue(fields.window_days),
          });
      setResult(next);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '补货测算失败';
      setError(RESTOCK_SOURCE_ERRORS[message] ?? message);
    } finally {
      setLoading(false);
    }
  };

  const urgencyDot =
    result?.urgency === 'P0'
      ? 'bg-[#DC2626]'
      : result?.urgency === 'P1'
      ? 'bg-[#2563EB]'
      : 'bg-[#16A34A]';

  return (
    <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <form
        onSubmit={submit}
        className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5"
      >
        <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 ref={titleRef} tabIndex={-1} className="text-sm font-semibold text-[var(--ef-ink)]">
              {basis ? '按店铺快照测算补货' : '库存覆盖与补货测算'}
            </h2>
            <div className="mt-1.5 flex flex-wrap gap-x-3">
              <button type="button" onClick={onOverview} className="min-h-7 text-[11px] font-medium text-[var(--ef-accent)] hover:underline">
                {basis ? '返回经营概览' : '从经营概览引用快照'}
              </button>
              {basis && (
                <button type="button" onClick={onManual} className="min-h-7 text-[11px] text-[var(--ef-ink-secondary)] hover:underline">
                  改为手动输入
                </button>
              )}
            </div>
          </div>
          {!basis && (
            <button
              type="button"
              onClick={() => {
                setFields({
                  available: '80',
                  sold_units: '120',
                  window_days: '30',
                  lead_time_days: '14',
                  safety_days: '10',
                  pack_size: '20',
                });
                setError('');
                setResult(null);
              }}
              className="shrink-0 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              填入示例试算
            </button>
          )}
        </div>
        {basis && <RestockSource basis={basis} />}
        <fieldset disabled={loading} className="grid gap-3 sm:grid-cols-2">
          {(basis ? RESTOCK_FIELDS.slice(3) : RESTOCK_FIELDS).map((field) => (
            <MoneyField
              key={field.key}
              id={`restock-${field.key}`}
              label={fieldLabel(field.key)}
              suffix={field.suffix}
              placeholder={field.hint}
              max={'max' in field ? field.max : undefined}
              step="1"
              value={fields[field.key]}
              onChange={(value) => update(field.key, value)}
            />
          ))}
        </fieldset>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ef-border)] pt-4">
          <p className="flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
            仅测算建议
          </p>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-wait disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            计算补货建议
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]">
            {error}
          </p>
        )}
      </form>

      <section className="flex min-h-72 flex-col gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5">
        <div className="flex items-center gap-2">
          <PackageSearch className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">补货决策</h2>
        </div>
        {!result ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] px-5 text-center text-xs text-[var(--ef-ink-muted)]">
            填写库存与交期参数后计算补货量
          </div>
        ) : (
          <>
            <StatusBanner status={result.status} missing={result.missing} />
            {result.status === 'CALCULATED' && (
              <>
                <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3.5">
                  <div className="flex items-center justify-between">
                    <p className="text-[11px] text-[var(--ef-ink-muted)]">建议采购量</p>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                      <span className={`h-1.5 w-1.5 rounded-full ${urgencyDot}`} aria-hidden="true" />
                      紧急度 {result.urgency}
                    </span>
                  </div>
                  <p className="mt-1 font-mono-tabular text-3xl font-semibold text-[var(--ef-ink)]">
                    {result.suggested_qty ?? 0}
                    <span className="ml-1 text-xs font-normal text-[var(--ef-ink-muted)]">件</span>
                  </p>
                  {result.reason === 'no_demand_observed' && (
                    <p className="mt-1 text-[11px] text-[var(--ef-ink-muted)]">
                      观察期销量为 0
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                    <span className="block text-[var(--ef-ink-muted)]">日均销量</span>
                    <strong className="mt-1 block font-mono-tabular text-sm text-[var(--ef-ink)]">
                      {result.velocity?.toFixed(2) ?? '—'}
                    </strong>
                  </div>
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                    <span className="block text-[var(--ef-ink-muted)]">可覆盖</span>
                    <strong className="mt-1 block font-mono-tabular text-sm text-[var(--ef-ink)]">
                      {result.days_of_cover != null
                        ? `${result.days_of_cover.toFixed(1)} 天`
                        : '—'}
                    </strong>
                  </div>
                  <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5">
                    <span className="block text-[var(--ef-ink-muted)]">目标库存</span>
                    <strong className="mt-1 block font-mono-tabular text-sm text-[var(--ef-ink)]">
                      {result.target_units ?? 0}
                    </strong>
                  </div>
                </div>
              </>
            )}
            <AssumptionList items={result.assumptions} />
          </>
        )}
      </section>
    </div>
  );
}

export function CommerceOperationsView() {
  const workspaceId = useWorkbenchStore((state) => state.currentWorkspaceId);
  const candidate = useWorkbenchStore((state) => state.commerceReleaseTarget);
  const target = candidate?.workspaceId === workspaceId ? candidate : null;
  const targetTab = target ? RELEASE_TABS[target.kind] : undefined;
  const [tab, setTab] = useState<CommerceTab>(targetTab ?? 'economics');
  const targetTabRef = useRef<HTMLButtonElement>(null);
  const focusId = tab === targetTab ? target?.id : undefined;
  useEffect(() => {
    if (target) targetTabRef.current?.focus();
  }, [target]);
  const [restockSelection, setRestockSelection] = useState<{
    workspaceId: typeof workspaceId;
    basis: RestockSnapshotBasis;
  }>();
  const [priceSelection, setPriceSelection] = useState<{ workspaceId: typeof workspaceId; listingId: string }>();
  const basis = restockSelection?.workspaceId === workspaceId ? restockSelection?.basis : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto bg-[var(--ef-bg)]">
      <div className="border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3">
          <h1 className="text-base font-semibold tracking-tight text-[var(--ef-ink)]">
            经营测算
          </h1>
          <div
            role="tablist"
            aria-label="经营测算类型"
            className="grid w-full grid-cols-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5 min-[390px]:grid-cols-3 sm:w-auto sm:grid-cols-6"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'overview'}
              onClick={() => setTab('overview')}
              className={`${COMMERCE_TAB_CLASS} ${
                tab === 'overview'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
              经营概览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'economics'}
              onClick={() => setTab('economics')}
              className={`${COMMERCE_TAB_CLASS} ${
                tab === 'economics'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <Calculator className="h-3.5 w-3.5" aria-hidden="true" />
              单位经济
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'restock'}
              onClick={() => setTab('restock')}
              className={`${COMMERCE_TAB_CLASS} ${
                tab === 'restock'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />
              补货测算
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'listing'}
              ref={targetTab === 'listing' ? targetTabRef : undefined}
              onClick={() => setTab('listing')}
              className={`${COMMERCE_TAB_CLASS} ${
                tab === 'listing'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              上架审批
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'price'}
              ref={targetTab === 'price' ? targetTabRef : undefined}
              onClick={() => setTab('price')}
              className={`${COMMERCE_TAB_CLASS} ${
                tab === 'price'
                  ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]'
                  : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
              }`}
            >
              <CircleDollarSign className="h-3.5 w-3.5" aria-hidden="true" />
              改价审批
            </button>
            <button type="button" role="tab" aria-selected={tab === 'fbs'} onClick={() => setTab('fbs')}
              ref={targetTab === 'fbs' ? targetTabRef : undefined}
              className={`${COMMERCE_TAB_CLASS} ${tab === 'fbs'
                ? 'bg-[var(--ef-primary)] font-semibold text-[var(--ef-primary-ink)]' : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'}`}>
              <PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />
              FBS 发货
            </button>
          </div>
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-[1480px] flex-1 flex-col p-4 sm:p-6">
        {tab === 'overview' && (
          <CommerceOverviewPanel
            key={workspaceId}
            initialStore={basis}
            onRestock={(snapshotBasis) => {
              setRestockSelection({ workspaceId, basis: snapshotBasis });
              setTab('restock');
            }}
          />
        )}
        {tab === 'economics' && <EconomicsPanel />}
        {tab === 'restock' && (
          <RestockPanel
            key={JSON.stringify([workspaceId, basis?.sku])}
            basis={basis}
            onOverview={() => setTab('overview')}
            onManual={() => setRestockSelection(undefined)}
          />
        )}
        {tab === 'listing' && (
          <ListingReleasePanel key={workspaceId} initialReleaseId={focusId} onPriceRequest={(listingId) => {
            setPriceSelection({ workspaceId, listingId });
            setTab('price');
          }} />
        )}
        {tab === 'price' && (
          <OzonPriceReleasePanel key={workspaceId}
            initialReleaseId={focusId}
            initialListingId={priceSelection?.workspaceId === workspaceId ? priceSelection?.listingId : undefined} />
        )}
        {tab === 'fbs' && <OzonFbsPanel key={workspaceId} initialReleaseId={focusId} />}
      </div>
    </div>
  );
}
