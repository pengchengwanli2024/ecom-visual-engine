import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  CheckCircle2,
  CircleDollarSign,
  Download,
  FileCheck2,
  FileJson,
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
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  MetricTile,
  PageShell,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  type SegmentedTabItem,
} from './ui';

export type CommerceTab = 'overview' | 'economics' | 'restock' | 'listing' | 'price' | 'fbs';

export interface CommerceOperationsViewProps {
  embedded?: boolean;
  mode?: 'all' | 'economics' | 'release';
  initialSubTab?: CommerceTab;
  initialRestockBasis?: RestockSnapshotBasis;
  onClearRestockBasis?: () => void;
  onRestockFromOverview?: (basis: RestockSnapshotBasis) => void;
  onJumpToOverview?: () => void;
}

const RELEASE_TABS = {
  listing: 'listing',
  ozon_price: 'price',
  ozon_fbs: 'fbs',
} as const satisfies Record<CommerceReleaseKind, CommerceTab>;

export interface PlatformCostPreset {
  id: 'amazon_us' | 'ozon_ru' | 'tiktok_shop' | 'eu_de';
  label: string;
  currency: string;
  fields: {
    currency: string;
    price: string;
    purchase_cost: string;
    domestic_shipping: string;
    packaging: string;
    fulfillment_cost: string;
    electronic_fee: string;
    commission_rate: string;
    payment_rate: string;
    return_rate: string;
    ad_rate: string;
  };
}

export const PLATFORM_COST_PRESETS: ReadonlyArray<PlatformCostPreset> = [
  {
    id: 'amazon_us',
    label: 'Amazon US',
    currency: 'USD',
    fields: {
      currency: 'USD',
      price: '34.99',
      purchase_cost: '7.50',
      domestic_shipping: '1.80',
      packaging: '0.90',
      fulfillment_cost: '4.85',
      electronic_fee: '0.30',
      commission_rate: '0.15',
      payment_rate: '0.02',
      return_rate: '0.05',
      ad_rate: '0.12',
    },
  },
  {
    id: 'ozon_ru',
    label: 'Ozon RU',
    currency: 'RUB',
    fields: {
      currency: 'RUB',
      price: '2490',
      purchase_cost: '680',
      domestic_shipping: '160',
      packaging: '65',
      fulfillment_cost: '290',
      electronic_fee: '45',
      commission_rate: '0.19',
      payment_rate: '0.025',
      return_rate: '0.06',
      ad_rate: '0.09',
    },
  },
  {
    id: 'tiktok_shop',
    label: 'TikTok Shop',
    currency: 'USD',
    fields: {
      currency: 'USD',
      price: '26.90',
      purchase_cost: '5.80',
      domestic_shipping: '1.20',
      packaging: '0.70',
      fulfillment_cost: '3.90',
      electronic_fee: '0.25',
      commission_rate: '0.08',
      payment_rate: '0.029',
      return_rate: '0.06',
      ad_rate: '0.18',
    },
  },
  {
    id: 'eu_de',
    label: 'EU DE',
    currency: 'EUR',
    fields: {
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
    },
  },
];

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

function csvCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  return /[",\n\r]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const objectUrl =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : '';
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (objectUrl && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(objectUrl);
  }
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
      <div
        role="status"
        className="flex items-center gap-2 rounded-xl border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-3.5 py-2.5 text-xs text-[var(--ef-verified)]"
      >
        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="font-semibold">测算已完成，等待经营人员复核</p>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3.5 py-3 text-xs text-[var(--ef-ink)]"
    >
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--ef-ink-secondary)]" aria-hidden="true" />
        <p className="font-semibold">暂不能计算，请补齐必要输入</p>
      </div>
      {missing.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label="缺失字段">
          {missing.map((key) => (
            <Badge key={key} variant="outline" className="bg-[var(--ef-surface)] text-[10px]">
              {fieldLabel(key)}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

function AssumptionList({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <SurfaceCard variant="subtle" padding="sm">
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
    </SurfaceCard>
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
    <Field id={id} label={label} suffix={suffix}>
      <Input
        id={id}
        mono
        type="number"
        min="0"
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </Field>
  );
}

function EconomicsPanel() {
  const skus = useWorkbenchStore((s) => s.skus);
  const selectedSkuId = useWorkbenchStore((s) => s.selectedSkuId);
  const openCopilot = useWorkbenchStore((s) => s.openCopilot);
  const setNotice = useWorkbenchStore((s) => s.setNotice);

  const [activePresetId, setActivePresetId] = useState<string>('');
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
      setSyncSkuId(
        selectedSkuId && skus.some((s) => s.id === selectedSkuId) ? selectedSkuId : skus[0].id
      );
    }
  }, [selectedSkuId, skus, syncSkuId]);

  const update = (key: keyof typeof fields, value: string) => {
    setFields((current) => ({ ...current, [key]: value }));
  };

  const applyPreset = (preset: PlatformCostPreset) => {
    setActivePresetId(preset.id);
    setFields({ ...preset.fields });
    setError('');
  };

  const fillEconomicsSample = () => {
    const euPreset = PLATFORM_COST_PRESETS.find((p) => p.id === 'eu_de') ?? PLATFORM_COST_PRESETS[0];
    applyPreset(euPreset);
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

  const buildExportPayload = () => {
    if (!result || result.status !== 'CALCULATED') return null;
    const totalCost = result.total_cost ?? 0;
    const contribution = result.contribution ?? 0;
    const roiPct = totalCost > 0 ? Number(((contribution / totalCost) * 100).toFixed(2)) : 0;
    const breakEvenAcosPct = Number(
      (((result.contribution_rate ?? 0) + (numberValue(fields.ad_rate) ?? 0)) * 100).toFixed(2)
    );
    const presetName =
      PLATFORM_COST_PRESETS.find((p) => p.id === activePresetId)?.label ?? 'Custom';
    return {
      type: 'unit_economics',
      preset: presetName,
      exported_at: new Date().toISOString(),
      currency: result.currency || fields.currency,
      inputs: { ...fields },
      result,
      derived: {
        contribution_rate_pct: Number(((result.contribution_rate ?? 0) * 100).toFixed(2)),
        roi_pct: roiPct,
        break_even_acos_pct: breakEvenAcosPct,
      },
    };
  };

  const handleExportEconomicsCsv = () => {
    const data = buildExportPayload();
    if (!data) return;
    const headers = [
      'preset',
      'currency',
      'price',
      'purchase_cost',
      'domestic_shipping',
      'packaging',
      'fulfillment_cost',
      'electronic_fee',
      'commission_rate',
      'payment_rate',
      'return_rate',
      'ad_rate',
      'total_cost',
      'contribution',
      'contribution_rate_pct',
      'roi_pct',
      'break_even_acos_pct',
      'exported_at',
    ];
    const row = [
      data.preset,
      data.currency,
      data.inputs.price,
      data.inputs.purchase_cost,
      data.inputs.domestic_shipping,
      data.inputs.packaging,
      data.inputs.fulfillment_cost,
      data.inputs.electronic_fee,
      data.inputs.commission_rate,
      data.inputs.payment_rate,
      data.inputs.return_rate,
      data.inputs.ad_rate,
      data.result.total_cost ?? '',
      data.result.contribution ?? '',
      data.derived.contribution_rate_pct,
      data.derived.roi_pct,
      data.derived.break_even_acos_pct,
      data.exported_at,
    ];
    const csv = `\uFEFF${headers.join(',')}\n${row.map(csvCell).join(',')}\n`;
    const code = (data.currency || 'sheet').toLowerCase();
    downloadTextFile(`unit-economics-${code}.csv`, csv, 'text/csv;charset=utf-8');
    setNotice({ type: 'info', text: `已导出 unit-economics-${code}.csv` });
  };

  const handleExportEconomicsJson = () => {
    const data = buildExportPayload();
    if (!data) return;
    const code = (data.currency || 'sheet').toLowerCase();
    downloadTextFile(
      `unit-economics-${code}.json`,
      JSON.stringify(data, null, 2),
      'application/json;charset=utf-8'
    );
    setNotice({ type: 'info', text: `已导出 unit-economics-${code}.json` });
  };

  return (
    <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <SurfaceCard>
        <form onSubmit={submit}>
          <SectionHeader
            title="贡献毛利测算"
            icon={Calculator}
            actions={
              <Button variant="outline" size="xs" onClick={fillEconomicsSample}>
                填入示例试算
              </Button>
            }
          />

          {/* Quick Cross-Border Platform Cost Presets */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2">
            <span className="px-1 text-[11px] font-medium text-[var(--ef-ink-muted)]">
              平台费率模板
            </span>
            {PLATFORM_COST_PRESETS.map((preset) => {
              const active = activePresetId === preset.id;
              return (
                <Button
                  key={preset.id}
                  variant={active ? 'primary' : 'outline'}
                  size="xs"
                  pill
                  data-testid={`commerce-preset-${preset.id}`}
                  onClick={() => applyPreset(preset)}
                >
                  {preset.label} · {preset.currency}
                </Button>
              );
            })}
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field id="commerce-currency" label="结算币种">
              <Input
                id="commerce-currency"
                mono
                value={fields.currency}
                onChange={(event) => update('currency', event.target.value.toUpperCase())}
                maxLength={3}
                className="uppercase"
              />
            </Field>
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
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--ef-verified)]" aria-hidden="true" />
              仅测算草稿，不触发平台改价写入
            </p>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={loading}
              leftIcon={<Calculator className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              计算贡献毛利
            </Button>
          </div>
          {error && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]"
            >
              {error}
            </p>
          )}
        </form>
      </SurfaceCard>

      <SurfaceCard as="section" className="flex min-h-72 flex-col gap-3">
        <SectionHeader
          title="决策结果"
          icon={CircleDollarSign}
          actions={
            result?.status === 'CALCULATED' ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {(() => {
                  const rate = (result.contribution_rate ?? 0) * 100;
                  const dot = rate >= 20 ? 'verified' : rate >= 8 ? 'accent' : 'blocked';
                  const label = rate >= 20 ? '健康盈利' : rate >= 8 ? '利润偏薄' : '亏损风险';
                  return (
                    <Badge dot={dot} mono className="text-[10px]">
                      {label} · {rate.toFixed(1)}%
                    </Badge>
                  );
                })()}
                <Button
                  variant="outline"
                  size="xs"
                  data-testid="commerce-economics-export-csv"
                  leftIcon={<Download className="h-3 w-3" aria-hidden="true" />}
                  onClick={handleExportEconomicsCsv}
                >
                  导出 CSV
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  data-testid="commerce-economics-export-json"
                  leftIcon={<FileJson className="h-3 w-3" aria-hidden="true" />}
                  onClick={handleExportEconomicsJson}
                >
                  导出 JSON
                </Button>
              </div>
            ) : undefined
          }
        />

        {!result ? (
          <EmptyState
            compact
            icon={Calculator}
            title="填写成本与费率后开始测算"
            description="可直接点击上方 Amazon US / Ozon RU / TikTok Shop / EU DE 模板一键试算。"
            className="flex-1"
          />
        ) : (
          <>
            <StatusBanner status={result.status} missing={result.missing} />
            {result.status === 'CALCULATED' &&
              (() => {
                const priceVal = numberValue(fields.price) ?? 0;
                const supplyCost =
                  (numberValue(fields.purchase_cost) ?? 0) +
                  (numberValue(fields.domestic_shipping) ?? 0);
                const fulfillCost =
                  (numberValue(fields.packaging) ?? 0) +
                  (numberValue(fields.fulfillment_cost) ?? 0) +
                  (numberValue(fields.electronic_fee) ?? 0);
                const platformCost =
                  priceVal *
                  ((numberValue(fields.commission_rate) ?? 0) +
                    (numberValue(fields.payment_rate) ?? 0));
                const marketingLoss =
                  priceVal *
                  ((numberValue(fields.ad_rate) ?? 0) + (numberValue(fields.return_rate) ?? 0));
                const profitVal = Math.max(0, result.contribution ?? 0);
                const denom = Math.max(
                  0.01,
                  supplyCost + fulfillCost + platformCost + marketingLoss + profitVal
                );
                const breakEvenAcos = Math.max(
                  0,
                  (result.contribution_rate ?? 0) + (numberValue(fields.ad_rate) ?? 0)
                );
                const totalCost = result.total_cost ?? 0;
                const roiPct = totalCost > 0 ? ((result.contribution ?? 0) / totalCost) * 100 : 0;
                const segments = [
                  {
                    label: '采购物流',
                    value: supplyCost,
                    pct: (supplyCost / denom) * 100,
                    color: '#111315',
                  },
                  {
                    label: '履约包装',
                    value: fulfillCost,
                    pct: (fulfillCost / denom) * 100,
                    color: '#64748B',
                  },
                  {
                    label: '佣金支付',
                    value: platformCost,
                    pct: (platformCost / denom) * 100,
                    color: '#2563EB',
                  },
                  {
                    label: '广告退货',
                    value: marketingLoss,
                    pct: (marketingLoss / denom) * 100,
                    color: '#DC2626',
                  },
                  {
                    label: '贡献毛利',
                    value: profitVal,
                    pct: (profitVal / denom) * 100,
                    color: '#16A34A',
                  },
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
                    <div className="grid grid-cols-2 gap-3">
                      <MetricTile
                        label="总成本"
                        value={`${result.currency} ${result.total_cost?.toFixed(2)}`}
                        className="bg-[var(--ef-surface-subtle)] shadow-none"
                      />
                      <MetricTile
                        label="贡献毛利"
                        dot={(result.contribution ?? 0) < 0 ? 'blocked' : 'verified'}
                        value={`${result.contribution != null && result.contribution < 0 ? '−' : ''}${
                          result.currency
                        } ${Math.abs(result.contribution || 0).toFixed(2)}`}
                        valueClassName={
                          (result.contribution ?? 0) < 0 ? 'text-[var(--ef-blocked)]' : ''
                        }
                        className="bg-[var(--ef-surface-subtle)] shadow-none"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2">
                        <span className="block text-[var(--ef-ink-muted)]">贡献毛利率</span>
                        <strong className="mt-0.5 block font-mono-tabular text-sm text-[var(--ef-ink)]">
                          {((result.contribution_rate || 0) * 100).toFixed(2)}%
                        </strong>
                      </div>
                      <div
                        className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2"
                        title="贡献毛利 / 总成本"
                      >
                        <span className="block text-[var(--ef-ink-muted)]">成本 ROI</span>
                        <strong className="mt-0.5 block font-mono-tabular text-sm text-[var(--ef-ink)]">
                          {roiPct.toFixed(1)}%
                        </strong>
                      </div>
                      <div
                        className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2"
                        title="广告费率超过此上限即开始亏损"
                      >
                        <span className="block text-[var(--ef-ink-muted)]">盈亏广告上限</span>
                        <strong className="mt-0.5 block font-mono-tabular text-sm text-[var(--ef-ink)]">
                          {(breakEvenAcos * 100).toFixed(1)}%
                        </strong>
                      </div>
                    </div>

                    <SurfaceCard variant="subtle" padding="sm">
                      <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--ef-ink-muted)]">
                        <span className="font-medium text-[var(--ef-ink-secondary)]">
                          售价成本结构拆解
                        </span>
                        <span className="font-mono-tabular">
                          按售价 {result.currency} {priceVal.toFixed(2)}
                        </span>
                      </div>
                      <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--ef-border)]">
                        {segments.map((seg) => (
                          <div
                            key={seg.label}
                            title={`${seg.label}: ${result.currency} ${seg.value.toFixed(
                              2
                            )} (${seg.pct.toFixed(1)}%)`}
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
                    </SurfaceCard>

                    {skus.length > 0 && (
                      <SurfaceCard variant="subtle" padding="sm" className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Select
                            inputSize="sm"
                            aria-label="选择要写入成本档案的 SKU"
                            value={syncSkuId}
                            onChange={(e) => {
                              setSyncSkuId(e.target.value);
                              setSyncNotice(null);
                            }}
                            className="min-w-0 flex-1"
                          >
                            {skus.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.sku_code} · {item.product_name}
                              </option>
                            ))}
                          </Select>
                          <Button
                            variant="outline"
                            size="sm"
                            loading={syncingCost}
                            disabled={!syncSkuId || syncingCost}
                            leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() => void handleSyncToSku()}
                          >
                            写入 SKU 成本档案
                          </Button>
                        </div>
                        {syncNotice && (
                          <p
                            role="status"
                            className={`text-[11px] ${
                              syncNotice.type === 'ok'
                                ? 'text-[var(--ef-verified)]'
                                : 'text-[var(--ef-blocked)]'
                            }`}
                          >
                            {syncNotice.text}
                          </p>
                        )}
                      </SurfaceCard>
                    )}

                    <Button
                      variant="outline"
                      size="md"
                      leftIcon={
                        <Sparkles className="h-3.5 w-3.5 text-[var(--ef-accent)]" aria-hidden="true" />
                      }
                      onClick={() =>
                        openCopilot({
                          prompt: `当前测算售价 ${result.currency} ${priceVal.toFixed(
                            2
                          )}，总成本 ${result.total_cost?.toFixed(2)}，贡献毛利 ${result.contribution?.toFixed(
                            2
                          )}（${((result.contribution_rate || 0) * 100).toFixed(
                            1
                          )}%），成本 ROI ${roiPct.toFixed(1)}%，盈亏广告上限 ${(
                            breakEvenAcos * 100
                          ).toFixed(1)}%。请结合跨境电商定价策略给出提毛利与投放建议。`,
                        })
                      }
                    >
                      让 AI 副驾驶给出定价与降本建议
                    </Button>
                  </>
                );
              })()}
            <AssumptionList items={result.assumptions} />
          </>
        )}
      </SurfaceCard>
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
    <SurfaceCard as="section" variant="subtle" padding="sm" className="mb-4">
      <h3 className="break-all text-xs font-semibold text-[var(--ef-ink)]">
        {basis.sku_namespace === 'seller_offer_id' && '商家货号 '}
        {basis.sku_namespace === 'platform_sku' && '平台 SKU '}
        {basis.sku}{' '}
        <span className="font-normal text-[var(--ef-ink-muted)]">
          · {basis.platform} · {basis.store_ref}
        </span>
      </h3>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[11px] leading-5 text-[var(--ef-ink)]">
        <div>
          <dt className="text-[var(--ef-ink-muted)]">观察期销量</dt>
          <dd className="font-mono-tabular">{basis.sold_units} 件</dd>
        </div>
        <div>
          <dt className="text-[var(--ef-ink-muted)]">当前可用库存</dt>
          <dd className="font-mono-tabular">{basis.available} 件</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-[var(--ef-ink-muted)]">销售观察期</dt>
          <dd className="font-mono-tabular">
            {snapshotTime.format(new Date(basis.period_start))} 至{' '}
            {snapshotTime.format(new Date(basis.period_end))}
          </dd>
        </div>
        <div className="col-span-2">
          <dt className="text-[var(--ef-ink-muted)]">销售来源</dt>
          <dd className="break-all font-mono-tabular">{sales.source_ref}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-[var(--ef-ink-muted)]">库存来源</dt>
          <dd className="break-all font-mono-tabular">
            {inventory.source_ref} · {snapshotTime.format(new Date(inventory.observed_at))}
          </dd>
        </div>
      </dl>
    </SurfaceCard>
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
  const setNotice = useWorkbenchStore((s) => s.setNotice);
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

  const handleExportRestockCsv = () => {
    if (!result || result.status !== 'CALCULATED') return;
    const headers = [
      'sku',
      'platform',
      'store_ref',
      'available',
      'sold_units',
      'window_days',
      'lead_time_days',
      'safety_days',
      'pack_size',
      'velocity',
      'days_of_cover',
      'target_units',
      'suggested_qty',
      'urgency',
      'exported_at',
    ];
    const row = [
      basis?.sku ?? 'MANUAL',
      basis?.platform ?? '',
      basis?.store_ref ?? '',
      basis?.available ?? fields.available,
      basis?.sold_units ?? fields.sold_units,
      basis ? '' : fields.window_days,
      fields.lead_time_days,
      fields.safety_days,
      fields.pack_size,
      result.velocity ?? '',
      result.days_of_cover ?? '',
      result.target_units ?? '',
      result.suggested_qty ?? 0,
      result.urgency ?? '',
      new Date().toISOString(),
    ];
    const csv = `\uFEFF${headers.join(',')}\n${row.map(csvCell).join(',')}\n`;
    downloadTextFile('restock-plan.csv', csv, 'text/csv;charset=utf-8');
    setNotice({ type: 'info', text: '已导出 restock-plan.csv' });
  };

  const handleExportRestockJson = () => {
    if (!result || result.status !== 'CALCULATED') return;
    const payload = {
      type: 'restock_plan',
      exported_at: new Date().toISOString(),
      basis: basis ?? null,
      inputs: { ...fields },
      result,
    };
    downloadTextFile(
      'restock-plan.json',
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
    setNotice({ type: 'info', text: '已导出 restock-plan.json' });
  };

  const urgencyDot =
    result?.urgency === 'P0' ? 'blocked' : result?.urgency === 'P1' ? 'accent' : 'verified';

  return (
    <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <SurfaceCard>
        <form onSubmit={submit}>
          <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 ref={titleRef} tabIndex={-1} className="text-sm font-semibold text-[var(--ef-ink)]">
                {basis ? '按店铺快照测算补货' : '库存覆盖与补货测算'}
              </h2>
              <div className="mt-1 flex flex-wrap gap-x-3">
                <button
                  type="button"
                  onClick={onOverview}
                  className="min-h-6 text-[11px] font-medium text-[var(--ef-accent)] hover:underline"
                >
                  {basis ? '返回经营概览' : '从经营概览引用快照'}
                </button>
                {basis && (
                  <button
                    type="button"
                    onClick={onManual}
                    className="min-h-6 text-[11px] text-[var(--ef-ink-secondary)] hover:underline"
                  >
                    改为手动输入
                  </button>
                )}
              </div>
            </div>
            {!basis && (
              <Button
                variant="outline"
                size="xs"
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
              >
                填入示例试算
              </Button>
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
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--ef-verified)]" aria-hidden="true" />
              仅测算建议，不自动创建采购单
            </p>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={loading}
              leftIcon={<PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              计算补货建议
            </Button>
          </div>
          {error && (
            <p
              role="alert"
              className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]"
            >
              {error}
            </p>
          )}
        </form>
      </SurfaceCard>

      <SurfaceCard as="section" className="flex min-h-72 flex-col gap-3">
        <SectionHeader
          title="补货决策"
          icon={PackageSearch}
          actions={
            result?.status === 'CALCULATED' ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  data-testid="commerce-restock-export-csv"
                  leftIcon={<Download className="h-3 w-3" aria-hidden="true" />}
                  onClick={handleExportRestockCsv}
                >
                  导出 CSV
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  data-testid="commerce-restock-export-json"
                  leftIcon={<FileJson className="h-3 w-3" aria-hidden="true" />}
                  onClick={handleExportRestockJson}
                >
                  导出 JSON
                </Button>
              </div>
            ) : undefined
          }
        />

        {!result ? (
          <EmptyState
            compact
            icon={PackageSearch}
            title="填写库存与交期参数后计算补货量"
            className="flex-1"
          />
        ) : (
          <>
            <StatusBanner status={result.status} missing={result.missing} />
            {result.status === 'CALCULATED' && (
              <>
                <SurfaceCard variant="subtle" padding="sm">
                  <div className="flex items-center justify-between">
                    <p className="text-[11px] text-[var(--ef-ink-muted)]">建议采购量</p>
                    <Badge dot={urgencyDot} mono className="bg-[var(--ef-surface)] text-[10px]">
                      紧急度 {result.urgency}
                    </Badge>
                  </div>
                  <p className="mt-1 font-mono-tabular text-3xl font-semibold text-[var(--ef-ink)]">
                    {result.suggested_qty ?? 0}
                    <span className="ml-1 text-xs font-normal text-[var(--ef-ink-muted)]">件</span>
                  </p>
                  {result.reason === 'no_demand_observed' && (
                    <p className="mt-1 text-[11px] text-[var(--ef-ink-muted)]">观察期销量为 0</p>
                  )}
                </SurfaceCard>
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
                      {result.days_of_cover != null ? `${result.days_of_cover.toFixed(1)} 天` : '—'}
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
      </SurfaceCard>
    </div>
  );
}

const ALL_TAB_ITEMS: ReadonlyArray<SegmentedTabItem<CommerceTab>> = [
  { id: 'overview', label: '经营概览', icon: BarChart3, testId: 'commerce-tab-overview' },
  { id: 'economics', label: '单位经济', icon: Calculator, testId: 'commerce-tab-economics' },
  { id: 'restock', label: '补货测算', icon: PackageSearch, testId: 'commerce-tab-restock' },
  { id: 'listing', label: '上架审批', icon: FileCheck2, testId: 'commerce-tab-listing' },
  { id: 'price', label: '改价审批', icon: CircleDollarSign, testId: 'commerce-tab-price' },
  { id: 'fbs', label: 'FBS 发货', icon: PackageSearch, testId: 'commerce-tab-fbs' },
];

export function CommerceOperationsView({
  embedded = false,
  mode = 'all',
  initialSubTab,
  initialRestockBasis,
  onClearRestockBasis,
  onRestockFromOverview,
  onJumpToOverview,
}: CommerceOperationsViewProps = {}) {
  const workspaceId = useWorkbenchStore((state) => state.currentWorkspaceId);
  const candidate = useWorkbenchStore((state) => state.commerceReleaseTarget);
  const target = candidate?.workspaceId === workspaceId ? candidate : null;
  const targetTab = target ? RELEASE_TABS[target.kind] : undefined;

  const visibleTabs = useMemo(() => {
    if (mode === 'economics') {
      return ALL_TAB_ITEMS.filter((t) => t.id === 'economics' || t.id === 'restock');
    }
    if (mode === 'release') {
      return ALL_TAB_ITEMS.filter(
        (t) => t.id === 'overview' || t.id === 'listing' || t.id === 'price' || t.id === 'fbs'
      );
    }
    return ALL_TAB_ITEMS;
  }, [mode]);

  const defaultTab = useMemo<CommerceTab>(() => {
    if (initialRestockBasis && mode !== 'release') return 'restock';
    if (targetTab && visibleTabs.some((t) => t.id === targetTab)) return targetTab;
    if (initialSubTab && visibleTabs.some((t) => t.id === initialSubTab)) return initialSubTab;
    if (mode === 'release') return 'listing';
    return 'economics';
  }, [initialRestockBasis, initialSubTab, mode, targetTab, visibleTabs]);

  const [tab, setTab] = useState<CommerceTab>(defaultTab);
  const [restockSelection, setRestockSelection] = useState<{
    workspaceId: typeof workspaceId;
    basis: RestockSnapshotBasis;
  }>();
  const [priceSelection, setPriceSelection] = useState<{
    workspaceId: typeof workspaceId;
    listingId: string;
  }>();

  useEffect(() => {
    if (targetTab && visibleTabs.some((t) => t.id === targetTab)) {
      setTab(targetTab);
    }
  }, [targetTab, visibleTabs]);

  useEffect(() => {
    if (initialRestockBasis && mode !== 'release') {
      setTab('restock');
    }
  }, [initialRestockBasis, mode]);

  useEffect(() => {
    if (initialSubTab && visibleTabs.some((t) => t.id === initialSubTab)) {
      setTab(initialSubTab);
    }
  }, [initialSubTab, visibleTabs]);

  useEffect(() => {
    if (!visibleTabs.some((t) => t.id === tab)) {
      setTab(defaultTab);
    }
  }, [defaultTab, tab, visibleTabs]);

  const focusId = tab === targetTab ? target?.id : undefined;
  const basis =
    initialRestockBasis ??
    (restockSelection?.workspaceId === workspaceId ? restockSelection?.basis : undefined);

  const tabSwitcher = (
    <SegmentedTabs
      items={visibleTabs}
      value={tab}
      onChange={setTab}
      ariaLabel="经营测算类型"
      size="sm"
    />
  );

  return (
    <PageShell
      title="经营测算"
      tabs={tabSwitcher}
      embedded={embedded}
      bodyClassName="space-y-4"
    >
      {embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {tabSwitcher}
          <Badge variant="neutral" mono className="text-[10px]">
            {mode === 'economics'
              ? '利润 ROI · 补货决策 · CSV/JSON 导出'
              : mode === 'release'
                ? '只读采集 · 上架 / 改价 / FBS 双人审批'
                : '经营测算与发布'}
          </Badge>
        </div>
      )}

      {tab === 'overview' && (
        <CommerceOverviewPanel
          key={workspaceId}
          initialStore={basis}
          onRestock={(snapshotBasis) => {
            if (onRestockFromOverview) {
              onRestockFromOverview(snapshotBasis);
              return;
            }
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
          onOverview={() => {
            if (mode === 'economics' && onJumpToOverview) {
              onJumpToOverview();
            } else {
              setTab('overview');
            }
          }}
          onManual={() => {
            setRestockSelection(undefined);
            onClearRestockBasis?.();
          }}
        />
      )}
      {tab === 'listing' && (
        <ListingReleasePanel
          key={workspaceId}
          initialReleaseId={focusId}
          onPriceRequest={(listingId) => {
            setPriceSelection({ workspaceId, listingId });
            setTab('price');
          }}
        />
      )}
      {tab === 'price' && (
        <OzonPriceReleasePanel
          key={workspaceId}
          initialReleaseId={focusId}
          initialListingId={
            priceSelection?.workspaceId === workspaceId ? priceSelection?.listingId : undefined
          }
        />
      )}
      {tab === 'fbs' && <OzonFbsPanel key={workspaceId} initialReleaseId={focusId} />}
    </PageShell>
  );
}
