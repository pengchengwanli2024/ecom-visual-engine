import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  CheckCircle2,
  CircleDollarSign,
  FileCheck2,
  Loader2,
  PackageSearch,
  ShieldCheck,
} from 'lucide-react';
import {
  calculateRestockPlan,
  calculateUnitEconomics,
  type RestockResult,
  type UnitEconomicsResult,
} from '../api/client';
import { ListingReleasePanel } from './ListingReleasePanel';
import { CommerceOverviewPanel } from './CommerceOverviewPanel';

type CommerceTab = 'overview' | 'economics' | 'restock' | 'listing';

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
      <div className="flex items-start gap-2 rounded-xl border border-[#22C55E]/25 bg-[#22C55E]/[0.08] px-3.5 py-3 text-xs text-[#86EFAC]">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div>
          <p className="font-semibold">测算已完成，等待经营人员复核</p>
          <p className="mt-1 text-[11px] leading-5 text-[#86EFAC]/75">
            本结果只生成决策草稿，不会写入平台价格、库存或采购单。
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-[#F59E0B]/25 bg-[#F59E0B]/[0.08] px-3.5 py-3 text-xs text-[#FCD34D]">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div>
          <p className="font-semibold">暂不能计算，请补齐必要输入</p>
          <p className="mt-1 text-[11px] leading-5 text-[#FCD34D]/75">
            系统不会用默认值替代缺失数据。
          </p>
        </div>
      </div>
      {missing.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label="缺失字段">
          {missing.map((key) => (
            <span
              key={key}
              className="rounded-md border border-current/20 bg-black/10 px-1.5 py-0.5 text-[10px]"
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
    <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#6B7280]">
        测算口径
      </p>
      <ul className="mt-2 space-y-1.5 text-[11px] leading-5 text-[#9CA3AF]">
        {items.map((item) => (
          <li key={item} className="flex gap-2">
            <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[#E5A93C]" />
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
  placeholder = '必填',
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  suffix?: string;
  placeholder?: string;
}) {
  return (
    <label htmlFor={id} className="block">
      <span className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[#AEB5C2]">
        {label}
        {suffix && <span className="text-[10px] font-normal text-[#5F6878]">{suffix}</span>}
      </span>
      <input
        id={id}
        type="number"
        min="0"
        step={suffix === '%' ? '0.01' : '0.01'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 text-xs text-[#F3F4F6] outline-none transition-colors placeholder:text-[#4B5563] focus:border-[#E5A93C]/60"
      />
    </label>
  );
}

function EconomicsPanel() {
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

  return (
    <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <form
        onSubmit={submit}
        className="rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5"
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F3F4F6]">贡献毛利测算</h2>
            <p className="mt-1 text-[11px] leading-5 text-[#7C8496]">
              固定成本与按售价计提的费率分开输入，所有金额按同一币种计算。
            </p>
          </div>
          <span className="rounded-md border border-white/[0.08] px-2 py-1 text-[10px] text-[#6B7280]">
            Decimal 精度
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label htmlFor="commerce-currency" className="block">
            <span className="mb-1.5 block text-[11px] font-medium text-[#AEB5C2]">
              结算币种
            </span>
            <input
              id="commerce-currency"
              value={fields.currency}
              onChange={(event) => update('currency', event.target.value.toUpperCase())}
              maxLength={3}
              className="h-9 w-full rounded-lg border border-white/[0.09] bg-[#0D1016] px-3 font-mono-tabular text-xs uppercase text-[#F3F4F6] outline-none focus:border-[#E5A93C]/60"
            />
          </label>
          <MoneyField
            id="commerce-price"
            label="含税售价"
            value={fields.price}
            onChange={(value) => update('price', value)}
          />
          <MoneyField
            id="commerce-purchase"
            label="采购成本"
            value={fields.purchase_cost}
            onChange={(value) => update('purchase_cost', value)}
          />
          <MoneyField
            id="commerce-shipping"
            label="国内运费"
            value={fields.domestic_shipping}
            onChange={(value) => update('domestic_shipping', value)}
          />
          <MoneyField
            id="commerce-packaging"
            label="包装成本"
            value={fields.packaging}
            onChange={(value) => update('packaging', value)}
          />
          <MoneyField
            id="commerce-fulfillment"
            label="履约成本"
            value={fields.fulfillment_cost}
            onChange={(value) => update('fulfillment_cost', value)}
          />
          <MoneyField
            id="commerce-electronic"
            label="电子交易费"
            value={fields.electronic_fee}
            onChange={(value) => update('electronic_fee', value)}
          />
          {[
            ['commission_rate', '平台佣金率'],
            ['payment_rate', '支付费率'],
            ['return_rate', '退货损耗率'],
            ['ad_rate', '广告费率'],
          ].map(([key, label]) => (
            <MoneyField
              key={key}
              id={`commerce-${key}`}
              label={label}
              suffix="0–1"
              value={fields[key as keyof typeof fields]}
              onChange={(value) => update(key as keyof typeof fields, value)}
            />
          ))}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
          <p className="flex items-center gap-1.5 text-[10px] text-[#6B7280]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#22C55E]" aria-hidden="true" />
            仅计算，不修改平台数据
          </p>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#E5A93C] px-4 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:cursor-wait disabled:opacity-60"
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
          <p role="alert" className="mt-3 rounded-lg border border-[#EF4444]/25 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
            {error}
          </p>
        )}
      </form>

      <section className="flex min-h-72 flex-col gap-3 rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <CircleDollarSign className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F3F4F6]">决策结果</h2>
        </div>
        {!result ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-white/[0.08] px-5 text-center text-[11px] leading-5 text-[#596273]">
            填写成本与费率后开始测算。缺失字段将明确返回 HOLD，不会被当作 0。
          </div>
        ) : (
          <>
            <StatusBanner status={result.status} missing={result.missing} />
            {result.status === 'CALCULATED' && (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-white/[0.07] bg-[#0D1016] p-3">
                    <p className="text-[10px] text-[#6B7280]">总成本</p>
                    <p className="mt-1 font-mono-tabular text-xl font-semibold text-[#E5E7EB]">
                      {result.currency} {result.total_cost?.toFixed(2)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#E5A93C]/20 bg-[#E5A93C]/[0.06] p-3">
                    <p className="text-[10px] text-[#A78B53]">贡献毛利</p>
                    <p className="mt-1 font-mono-tabular text-xl font-semibold text-[#FCD34D]">
                      {result.contribution != null && result.contribution < 0 ? '−' : ''}
                      {result.currency} {Math.abs(result.contribution || 0).toFixed(2)}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg bg-white/[0.035] px-3 py-2">
                    <span className="text-[#6B7280]">贡献率</span>
                    <strong className="float-right font-mono-tabular text-[#E5E7EB]">
                      {((result.contribution_rate || 0) * 100).toFixed(2)}%
                    </strong>
                  </div>
                  <div className="rounded-lg bg-white/[0.035] px-3 py-2">
                    <span className="text-[#6B7280]">数据源</span>
                    <strong className="float-right text-[#9CA3AF]">经营人员输入</strong>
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

function RestockPanel() {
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

  const update = (key: keyof typeof fields, value: string) => {
    setFields((current) => ({ ...current, [key]: value }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const payload = Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, numberValue(value)])
      );
      setResult(await calculateRestockPlan(payload));
    } catch (reason) {
      setResult(null);
      setError(reason instanceof Error ? reason.message : '补货测算失败');
    } finally {
      setLoading(false);
    }
  };

  const urgencyTone =
    result?.urgency === 'P0'
      ? 'border-[#EF4444]/25 bg-[#EF4444]/[0.08] text-[#FCA5A5]'
      : result?.urgency === 'P1'
      ? 'border-[#F59E0B]/25 bg-[#F59E0B]/[0.08] text-[#FCD34D]'
      : 'border-[#22C55E]/25 bg-[#22C55E]/[0.08] text-[#86EFAC]';

  return (
    <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <form
        onSubmit={submit}
        className="rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5"
      >
        <div className="mb-4">
          <h2 className="text-sm font-semibold text-[#F3F4F6]">库存覆盖与补货测算</h2>
          <p className="mt-1 text-[11px] leading-5 text-[#7C8496]">
            通过观察窗口外推日销量，按交期与安全天数计算目标库存，再按装箱数向上取整。
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            ['available', '当前可用库存'],
            ['sold_units', '观察期销量'],
            ['window_days', '观察窗口天数'],
            ['lead_time_days', '采购交期天数'],
            ['safety_days', '安全库存天数'],
            ['pack_size', '供应商装箱数'],
          ].map(([key, label]) => (
            <MoneyField
              key={key}
              id={`restock-${key}`}
              label={label}
              suffix="件 / 天"
              value={fields[key as keyof typeof fields]}
              onChange={(value) => update(key as keyof typeof fields, value)}
            />
          ))}
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
          <p className="flex items-center gap-1.5 text-[10px] text-[#6B7280]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#22C55E]" aria-hidden="true" />
            不创建采购单，不修改平台库存
          </p>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#E5A93C] px-4 text-xs font-semibold text-[#090A0D] transition-colors hover:bg-[#EEB854] disabled:cursor-wait disabled:opacity-60"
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
          <p role="alert" className="mt-3 rounded-lg border border-[#EF4444]/25 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
            {error}
          </p>
        )}
      </form>

      <section className="flex min-h-72 flex-col gap-3 rounded-2xl border border-white/[0.08] bg-[#11141B] p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <PackageSearch className="h-4 w-4 text-[#E5A93C]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[#F3F4F6]">补货决策</h2>
        </div>
        {!result ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-white/[0.08] px-5 text-center text-[11px] leading-5 text-[#596273]">
            观察期内零销量会被标记为“需求证据不足”，不会自动放大采购。
          </div>
        ) : (
          <>
            <StatusBanner status={result.status} missing={result.missing} />
            {result.status === 'CALCULATED' && (
              <>
                <div className={`rounded-xl border p-3 ${urgencyTone}`}>
                  <p className="text-[10px] opacity-70">建议采购量</p>
                  <p className="mt-1 font-mono-tabular text-3xl font-semibold">
                    {result.suggested_qty ?? 0}
                    <span className="ml-1 text-xs font-normal opacity-70">件</span>
                  </p>
                  <p className="mt-1 text-[10px]">
                    紧急度 {result.urgency}
                    {result.reason === 'no_demand_observed' ? ' · 观察期销量为 0' : ''}
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-2 text-[10px]">
                  <div className="rounded-lg bg-white/[0.035] p-2.5">
                    <span className="block text-[#6B7280]">日均销量</span>
                    <strong className="mt-1 block font-mono-tabular text-sm text-[#E5E7EB]">
                      {result.velocity?.toFixed(2) ?? '—'}
                    </strong>
                  </div>
                  <div className="rounded-lg bg-white/[0.035] p-2.5">
                    <span className="block text-[#6B7280]">可覆盖</span>
                    <strong className="mt-1 block font-mono-tabular text-sm text-[#E5E7EB]">
                      {result.days_of_cover != null
                        ? `${result.days_of_cover.toFixed(1)} 天`
                        : '—'}
                    </strong>
                  </div>
                  <div className="rounded-lg bg-white/[0.035] p-2.5">
                    <span className="block text-[#6B7280]">目标库存</span>
                    <strong className="mt-1 block font-mono-tabular text-sm text-[#E5E7EB]">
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
  const [tab, setTab] = useState<CommerceTab>('economics');

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto bg-[#090A0D]">
      <div className="border-b border-white/[0.07] bg-[#0B0D11] px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#E5A93C]">
              Commerce Operations
            </p>
            <h1 className="mt-1 text-lg font-semibold tracking-tight text-[#F3F4F6]">
              经营测算
            </h1>
            <p className="mt-1 text-[11px] leading-5 text-[#7C8496]">
              从可复核测算到冻结上架与独立批准；缺证据或结果未知时暂停，不替经营者猜测。
            </p>
          </div>
          <div
            role="tablist"
            aria-label="经营测算类型"
            className="inline-flex rounded-xl border border-white/[0.08] bg-[#11141B] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'overview'}
              onClick={() => setTab('overview')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs transition-colors ${
                tab === 'overview'
                  ? 'bg-[#E5A93C] font-semibold text-[#090A0D]'
                  : 'text-[#9CA3AF] hover:text-white'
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
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs transition-colors ${
                tab === 'economics'
                  ? 'bg-[#E5A93C] font-semibold text-[#090A0D]'
                  : 'text-[#9CA3AF] hover:text-white'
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
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs transition-colors ${
                tab === 'restock'
                  ? 'bg-[#E5A93C] font-semibold text-[#090A0D]'
                  : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              <PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />
              补货测算
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'listing'}
              onClick={() => setTab('listing')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs transition-colors ${
                tab === 'listing'
                  ? 'bg-[#E5A93C] font-semibold text-[#090A0D]'
                  : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              上架审批
            </button>
          </div>
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-[1480px] flex-1 flex-col p-4 sm:p-6">
        {tab === 'overview' && <CommerceOverviewPanel />}
        {tab === 'economics' && <EconomicsPanel />}
        {tab === 'restock' && <RestockPanel />}
        {tab === 'listing' && <ListingReleasePanel />}
      </div>
    </div>
  );
}
