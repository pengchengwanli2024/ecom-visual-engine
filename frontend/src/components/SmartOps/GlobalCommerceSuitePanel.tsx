import { useCallback, useEffect, useState } from 'react';
import {
  Boxes,
  Compass,
  FileSpreadsheet,
  Globe,
  Package,
  RefreshCw,
  ShieldCheck,
  Warehouse,
} from 'lucide-react';
import {
  checkOzonPriceGuardApi,
  compareSupplierQuotesApi,
  computePackingPlanApi,
  evaluateComplianceGateApi,
  fetchCanonicalCatalog,
  fetchComplianceVault,
  fetchMarketProfiles,
  fetchNorthStarScorecard,
  fetchSettlementLedger,
  fetchWarehouseReport,
  importSettlementBatchApi,
  upsertCanonicalProductApi,
  upsertComplianceCertificateApi,
  upsertMarketListingApi,
  upsertWarehouseLotApi,
  type CanonicalCatalogResponse,
  type ComplianceGateResponse,
  type ComplianceVaultResponse,
  type MarketProfileItem,
  type NorthStarScorecardResponse,
  type OzonPriceGuardResponse,
  type PackingPlanResponse,
  type QuoteCompareResponse,
  type SettlementLedgerResponse,
  type WarehouseReportResponse,
} from '../../api/enterpriseCommerce';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import {
  Badge,
  Button,
  EmptyState,
  Input,
  MetricTile,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  Textarea,
  type BadgeDot,
  type SegmentedTabItem,
} from '../ui';

type SuiteSubTab =
  | 'north-star'
  | 'compliance'
  | 'catalog'
  | 'warehouse'
  | 'settlements'
  | 'packing-quotes';

const SUITE_TABS: ReadonlyArray<SegmentedTabItem<SuiteSubTab>> = [
  { id: 'north-star', label: '北极星 KPI', icon: Compass, testId: 'global-suite-tab-north-star' },
  { id: 'compliance', label: '市场与证照', icon: ShieldCheck, testId: 'global-suite-tab-compliance' },
  { id: 'catalog', label: '多站点目录', icon: Globe, testId: 'global-suite-tab-catalog' },
  { id: 'warehouse', label: '多仓 FIFO', icon: Warehouse, testId: 'global-suite-tab-warehouse' },
  { id: 'settlements', label: '结算与底价', icon: FileSpreadsheet, testId: 'global-suite-tab-settlements' },
  { id: 'packing-quotes', label: '装箱与比价', icon: Package, testId: 'global-suite-tab-packing' },
];

function statusDot(status: string): BadgeDot {
  const s = status.toUpperCase();
  if (s === 'GO' || s === 'PASS' || s === 'ACTIVE' || s === 'READY' || s === 'MEASURED' || s === 'PROTECTED' || s === 'HEALTHY') {
    return 'verified';
  }
  if (s === 'NO_GO' || s === 'FAIL' || s === 'BLOCKED' || s === 'EXPIRED' || s === 'BREACHED' || s === 'AT_RISK' || s === 'RISK_DETECTED' || s === 'STOP') {
    return 'blocked';
  }
  if (s === 'HOLD' || s === 'EXPIRING_SOON' || s === 'FBA_LOW_INVENTORY_FEE_RISK' || s === 'LOW_STOCK') {
    return 'accent';
  }
  return 'muted';
}

function formatKpiValue(value: unknown): string {
  if (value === null || value === undefined) return '未计量';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '未计量';
    return entries.map(([k, v]) => `${k} ${v}`).join(' · ');
  }
  return String(value);
}

export function GlobalCommerceSuitePanel() {
  const currentWorkspaceId = useWorkbenchStore((s) => s.currentWorkspaceId);
  const skus = useWorkbenchStore((s) => s.skus);
  const setNotice = useWorkbenchStore((s) => s.setNotice);

  const defaultSkuCode = skus[0]?.sku_code || 'SKU-DEMO-01';

  const [subTab, setSubTab] = useState<SuiteSubTab>('north-star');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Domain datasets
  const [scorecard, setScorecard] = useState<NorthStarScorecardResponse | null>(null);
  const [markets, setMarkets] = useState<MarketProfileItem[]>([]);
  const [vault, setVault] = useState<ComplianceVaultResponse | null>(null);
  const [catalog, setCatalog] = useState<CanonicalCatalogResponse | null>(null);
  const [warehouse, setWarehouse] = useState<WarehouseReportResponse | null>(null);
  const [settlements, setSettlements] = useState<SettlementLedgerResponse | null>(null);

  // Compliance form & gate state
  const [certSku, setCertSku] = useState(defaultSkuCode);
  const [certMarket, setCertMarket] = useState('amazon_us');
  const [certType, setCertType] = useState('HTS_10');
  const [certNo, setCertNo] = useState('8509.40.0040');
  const [certExpiry, setCertExpiry] = useState('2027-06-30');
  const [gateCategory, setGateCategory] = useState('electronics');
  const [gateFulfillment, setGateFulfillment] = useState('FBA');
  const [gateResult, setGateResult] = useState<ComplianceGateResponse | null>(null);

  // Canonical catalog form
  const [catSku, setCatSku] = useState(defaultSkuCode);
  const [catTitle, setCatTitle] = useState(skus[0]?.product_name || '便携咖啡磨豆机');
  const [catCategory, setCatCategory] = useState('home_kitchen');
  const [catHs, setCatHs] = useState('8210.00.0000');
  const [catCost, setCatCost] = useState('52.00');
  const [listMarket, setListMarket] = useState('ozon_ru');
  const [listPrice, setListPrice] = useState('2490');

  // Warehouse FIFO form
  const [lotId, setLotId] = useState('LOT-2026-01');
  const [lotSku, setLotSku] = useState(defaultSkuCode);
  const [lotMarket, setLotMarket] = useState('amazon_us');
  const [lotWhType, setLotWhType] = useState('fba');
  const [lotQty, setLotQty] = useState('200');
  const [lotPurchase, setLotPurchase] = useState('8.50');
  const [lotFreight, setLotFreight] = useState('1.80');
  const [lotDuty, setLotDuty] = useState('1.10');
  const [lotPrep, setLotPrep] = useState('0.45');
  const [velocityInput, setVelocityInput] = useState('10');
  const [fifoQtyInput, setFifoQtyInput] = useState('50');

  // Settlements & Ozon Price Guard
  const [stlPlatform, setStlPlatform] = useState('amazon');
  const [stlStore, setStlStore] = useState('us-main');
  const [stlRaw, setStlRaw] = useState(
    'entry_id,order_id,sku,category,amount,currency,occurred_at\nE1,ORD-101,COFFEE-PRO,sale,34.99,USD,2026-12-01\nE2,ORD-101,COFFEE-PRO,commission,-5.25,USD,2026-12-01\nE3,ORD-101,COFFEE-PRO,fulfillment,-4.85,USD,2026-12-01'
  );
  const [guardOffer, setGuardOffer] = useState(defaultSkuCode);
  const [guardPrice, setGuardPrice] = useState('2490');
  const [guardMinPrice, setGuardMinPrice] = useState('2190');
  const [guardAutoAction, setGuardAutoAction] = useState('DISABLED');
  const [guardResult, setGuardResult] = useState<OzonPriceGuardResponse | null>(null);

  // 3D Packing & Quotes
  const [packQty, setPackQty] = useState('24');
  const [packL, setPackL] = useState('18');
  const [packW, setPackW] = useState('10');
  const [packH, setPackH] = useState('10');
  const [packWeight, setPackWeight] = useState('0.65');
  const [packResult, setPackResult] = useState<PackingPlanResponse | null>(null);
  const [quoteQty, setQuoteQty] = useState('500');
  const [quoteResult, setQuoteResult] = useState<QuoteCompareResponse | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ns, mk, cv, cc, wh, stl] = await Promise.all([
        fetchNorthStarScorecard(currentWorkspaceId),
        fetchMarketProfiles(currentWorkspaceId, true),
        fetchComplianceVault(currentWorkspaceId, 30),
        fetchCanonicalCatalog(currentWorkspaceId),
        fetchWarehouseReport(currentWorkspaceId),
        fetchSettlementLedger(currentWorkspaceId),
      ]);
      setScorecard(ns);
      setMarkets(mk.markets || []);
      setVault(cv);
      setCatalog(cc);
      setWarehouse(wh);
      setSettlements(stl);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载全球履约数据失败');
    } finally {
      setLoading(false);
    }
  }, [currentWorkspaceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveCert = async () => {
    try {
      await upsertComplianceCertificateApi(
        {
          sku_code: certSku,
          market_id: certMarket,
          cert_type: certType,
          certificate_no: certNo,
          expiry_date: certExpiry || undefined,
          confirmed: true,
          idempotency_key: `cert-${certSku}-${certMarket}-${certType}-${Date.now()}`,
        },
        currentWorkspaceId
      );
      setNotice({ type: 'info', text: `已写入合规证照 ${certType} (${certMarket})` });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '证照保存失败' });
    }
  };

  const handleRunGate = async () => {
    try {
      const res = await evaluateComplianceGateApi(
        {
          sku_code: certSku,
          market_id: certMarket,
          category: gateCategory,
          fulfillment_mode: gateFulfillment,
        },
        currentWorkspaceId
      );
      setGateResult(res);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '门禁校验失败' });
    }
  };

  const handleSaveCanonicalAndListing = async () => {
    try {
      await upsertCanonicalProductApi(
        {
          canonical_sku: catSku,
          title: catTitle,
          category: catCategory,
          hs_code: catHs || undefined,
          unit_cost_cny: catCost || undefined,
          confirmed: true,
          idempotency_key: `prod-${catSku}-${Date.now()}`,
        },
        currentWorkspaceId
      );
      await upsertMarketListingApi(
        {
          canonical_sku: catSku,
          market_id: listMarket,
          price: listPrice || undefined,
          confirmed: true,
          idempotency_key: `lst-${catSku}-${listMarket}-${Date.now()}`,
        },
        currentWorkspaceId
      );
      setNotice({ type: 'info', text: `已同步主商品 ${catSku} 与 ${listMarket} 站点映射` });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '目录保存失败' });
    }
  };

  const handleSaveLot = async () => {
    try {
      const qty = Math.max(1, Number.parseInt(lotQty, 10) || 1);
      await upsertWarehouseLotApi(
        {
          lot_id: lotId,
          canonical_sku: lotSku,
          market_id: lotMarket,
          warehouse_code: `${lotWhType.toUpperCase()}-01`,
          warehouse_type: lotWhType,
          quantity_initial: qty,
          quantity_remaining: qty,
          cost_currency: lotMarket === 'ozon_ru' ? 'RUB' : 'USD',
          received_date: '2026-12-01',
          unit_purchase_cost: lotPurchase || undefined,
          unit_freight_cost: lotFreight || undefined,
          unit_duty_cost: lotDuty || undefined,
          unit_prep_cost: lotPrep || undefined,
          confirmed: true,
          idempotency_key: `lot-${lotId}-${Date.now()}`,
        },
        currentWorkspaceId
      );
      const updatedWh = await fetchWarehouseReport(currentWorkspaceId, {
        daily_sales_velocity: velocityInput || undefined,
        fifo_preview_sku: lotSku,
        fifo_preview_qty: Math.max(1, Number.parseInt(fifoQtyInput, 10) || 10),
      });
      setWarehouse(updatedWh);
      setNotice({ type: 'info', text: `已登记仓库批次 ${lotId} 并完成 FIFO 试算` });
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '仓库批次写入失败' });
    }
  };

  const handleRefreshFifo = async () => {
    try {
      const updatedWh = await fetchWarehouseReport(currentWorkspaceId, {
        daily_sales_velocity: velocityInput || undefined,
        fifo_preview_sku: lotSku,
        fifo_preview_qty: Math.max(1, Number.parseInt(fifoQtyInput, 10) || 10),
      });
      setWarehouse(updatedWh);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'FIFO 试算失败' });
    }
  };

  const handleImportSettlement = async () => {
    try {
      const res = await importSettlementBatchApi(
        {
          platform: stlPlatform,
          store_ref: stlStore,
          raw_text: stlRaw,
          confirmed: true,
        },
        currentWorkspaceId
      );
      setNotice({
        type: 'info',
        text: res.replayed ? '检测到同哈希账单，已幂等复用' : `已导入 ${res.batch.line_count} 条结算流水`,
      });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '结算导入失败' });
    }
  };

  const handleCheckPriceGuard = async () => {
    try {
      const res = await checkOzonPriceGuardApi(
        [
          {
            offer_id: guardOffer,
            price: guardPrice,
            min_price: guardMinPrice,
            currency_code: 'RUB',
            auto_action_enabled: guardAutoAction,
          },
        ],
        currentWorkspaceId
      );
      setGuardResult(res);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Ozon 底价检查失败' });
    }
  };

  const handleRunPacking = async () => {
    try {
      const res = await computePackingPlanApi(
        {
          items: [
            {
              sku: defaultSkuCode,
              quantity: Math.max(1, Number.parseInt(packQty, 10) || 1),
              length_cm: Number(packL) || 18,
              width_cm: Number(packW) || 10,
              height_cm: Number(packH) || 10,
              weight_kg: Number(packWeight) || 0.5,
            },
          ],
          model_ids: ['carton-s', 'carton-m', 'carton-l'],
          max_boxes: 20,
        },
        currentWorkspaceId
      );
      setPackResult(res);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '3D 装箱计算失败' });
    }
  };

  const handleCompareQuotes = async () => {
    try {
      const qty = Math.max(1, Number.parseInt(quoteQty, 10) || 500);
      const res = await compareSupplierQuotesApi(
        {
          quantity: qty,
          quotes: [
            {
              quote_id: 'SUP-A',
              supplier: '宁波精密五金厂',
              currency: 'CNY',
              purchase_cost: '48.50',
              lead_time_days: 12,
              moq: 200,
              source_ref: '1688-quote-a',
              valid_until: '2027-06-30',
              packaging: { length_cm: 18, width_cm: 10, height_cm: 10, weight_kg: 0.65, units_per_pack: 24 },
              price_tiers: [
                { min_units: 500, purchase_cost: '44.00' },
                { min_units: 1000, purchase_cost: '41.20' },
              ],
            },
            {
              quote_id: 'SUP-B',
              supplier: '永康源头供应链',
              currency: 'CNY',
              purchase_cost: '46.00',
              lead_time_days: 18,
              moq: 300,
              source_ref: '1688-quote-b',
              valid_until: '2027-06-30',
              packaging: { length_cm: 18, width_cm: 10, height_cm: 10, weight_kg: 0.65, units_per_pack: 30 },
              price_tiers: [{ min_units: 600, purchase_cost: '42.80' }],
            },
          ],
        },
        currentWorkspaceId
      );
      setQuoteResult(res);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '阶梯比价失败' });
    }
  };

  return (
    <div className="space-y-5" data-testid="global-commerce-suite-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          items={SUITE_TABS}
          value={subTab}
          onChange={setSubTab}
          ariaLabel="全球履约与合规子模块"
          size="sm"
          variant="pill"
          className="max-w-full"
        />
        <Button
          variant="outline"
          size="xs"
          pill
          loading={loading}
          leftIcon={<RefreshCw className="h-3 w-3" aria-hidden="true" />}
          onClick={() => void loadAll()}
        >
          刷新台账
        </Button>
      </div>

      {error && (
        <SurfaceCard padding="sm" className="border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] text-xs text-[var(--ef-blocked)]">
          {error}
        </SurfaceCard>
      )}

      {/* 1. North-Star KPIs & M1/M2/M3 Gates */}
      {subTab === 'north-star' && (
        <div className="space-y-5" data-testid="global-suite-north-star">
          <SectionHeader title="8 项北极星 KPI" icon={Compass} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(scorecard?.kpis || []).map((kpi) => (
              <MetricTile
                key={kpi.id}
                label={kpi.label}
                value={formatKpiValue(kpi.value)}
                dot={statusDot(kpi.status)}
                hint={kpi.unmeasured_reason || (kpi.veto ? '一票否决硬红线' : kpi.status)}
                valueClassName="text-base truncate"
              />
            ))}
          </div>

          <SectionHeader title="M1 / M2 / M3 放行记分卡" icon={ShieldCheck} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {scorecard &&
              (['M1', 'M2', 'M3'] as const).map((key) => {
                const gate = scorecard.gates[key];
                return (
                  <SurfaceCard key={key} padding="md" className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[var(--ef-ink)]">{gate.label}</h3>
                      <Badge variant="neutral" dot={statusDot(gate.status)} mono>
                        {gate.status}
                      </Badge>
                    </div>
                    <div className="space-y-1.5">
                      {gate.checks.map((chk) => (
                        <div
                          key={chk.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs"
                        >
                          <span className="truncate text-[var(--ef-ink-secondary)]">{chk.label}</span>
                          <Badge variant="neutral" dot={statusDot(chk.status)} mono className="shrink-0 text-[10px]">
                            {chk.status}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </SurfaceCard>
                );
              })}
          </div>
        </div>
      )}

      {/* 2. Markets & Compliance Certificate Vault */}
      {subTab === 'compliance' && (
        <div className="space-y-5" data-testid="global-suite-compliance">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricTile label="区域市场档案" value={markets.length} dot="accent" />
            <MetricTile label="有效证照" value={vault?.summary.active ?? 0} dot="verified" />
            <MetricTile label="30 天到期预警" value={vault?.summary.expiring_soon ?? 0} dot="accent" />
            <MetricTile label="已过期阻断" value={vault?.summary.expired ?? 0} dot={(vault?.summary.expired ?? 0) > 0 ? 'blocked' : 'muted'} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <SurfaceCard padding="md" className="space-y-3">
              <SectionHeader title="登记合规证照" icon={ShieldCheck} />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input aria-label="证照 SKU" value={certSku} onChange={(e) => setCertSku(e.target.value)} placeholder="SKU 编码" />
                <Select aria-label="目标市场" value={certMarket} onChange={(e) => setCertMarket(e.target.value)}>
                  {markets.map((m) => (
                    <option key={m.market_id} value={m.market_id}>
                      {m.label} ({m.default_currency})
                    </option>
                  ))}
                </Select>
                <Select aria-label="证照类型" value={certType} onChange={(e) => setCertType(e.target.value)}>
                  {(vault?.catalog || []).map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} · {c.label}
                    </option>
                  ))}
                </Select>
                <Input aria-label="证书编号" value={certNo} onChange={(e) => setCertNo(e.target.value)} placeholder="证书/HTS 编号" />
                <Input aria-label="到期日期" type="date" value={certExpiry} onChange={(e) => setCertExpiry(e.target.value)} />
                <Button variant="primary" size="sm" onClick={() => void handleSaveCert()}>
                  确认写入金库
                </Button>
              </div>
            </SurfaceCard>

            <SurfaceCard padding="md" className="space-y-3">
              <SectionHeader title="上架前合规硬门禁" icon={Globe} />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Select aria-label="门禁品类" value={gateCategory} onChange={(e) => setGateCategory(e.target.value)}>
                  <option value="general">通用商品</option>
                  <option value="home_kitchen">家居厨具</option>
                  <option value="electronics">消费电子</option>
                  <option value="battery_powered">含锂电产品</option>
                  <option value="cosmetics_personal_care">美妆个护</option>
                  <option value="toys_kids">儿童玩具</option>
                </Select>
                <Select aria-label="履约模式" value={gateFulfillment} onChange={(e) => setGateFulfillment(e.target.value)}>
                  {(markets.find((m) => m.market_id === certMarket)?.fulfillment_modes || ['FBA', 'FBM', 'FBO', 'FULL', '3PL']).map((mode) => (
                    <option key={mode} value={mode}>
                      {mode}
                    </option>
                  ))}
                </Select>
                <Button variant="secondary" size="sm" onClick={() => void handleRunGate()}>
                  校验门禁
                </Button>
              </div>
              {gateResult && (
                <div className="space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
                      {gateResult.sku_code} · {gateResult.market_id} ({gateResult.fulfillment_mode})
                    </span>
                    <Badge variant="neutral" dot={statusDot(gateResult.verdict)} mono>
                      {gateResult.verdict}
                    </Badge>
                  </div>
                  <div className="text-[var(--ef-ink-muted)]">
                    缺失证照：{gateResult.missing_certs.length > 0 ? gateResult.missing_certs.join('、') : '无（放行）'}
                  </div>
                </div>
              )}
            </SurfaceCard>
          </div>

          <SurfaceCard padding="md" className="space-y-3">
            <SectionHeader title="全球 13 区域市场档案" icon={Globe} />
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
              {markets.map((m) => (
                <div
                  key={m.market_id}
                  className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--ef-ink)]">{m.label}</span>
                    <Badge variant="neutral" dot={m.recommended_now ? 'verified' : 'muted'} mono>
                      {m.default_currency}
                    </Badge>
                  </div>
                  <div className="mt-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                    {m.fulfillment_modes.join(' / ')} · {m.tax_model}
                  </div>
                </div>
              ))}
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* 3. Multi-Site Canonical Catalog */}
      {subTab === 'catalog' && (
        <div className="space-y-4" data-testid="global-suite-catalog">
          <SurfaceCard padding="md" className="space-y-3">
            <SectionHeader title="新增主商品与站点映射" icon={Boxes} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <Input aria-label="主 SKU" value={catSku} onChange={(e) => setCatSku(e.target.value)} placeholder="主 SKU" />
              <Input aria-label="商品名称" value={catTitle} onChange={(e) => setCatTitle(e.target.value)} placeholder="商品名" />
              <Input aria-label="HS 编码" value={catHs} onChange={(e) => setCatHs(e.target.value)} placeholder="HS 编码" />
              <Input aria-label="采购成本 CNY" value={catCost} onChange={(e) => setCatCost(e.target.value)} placeholder="成本 CNY" />
              <Select aria-label="映射市场" value={listMarket} onChange={(e) => setListMarket(e.target.value)}>
                {markets.filter((m) => m.market_id !== 'sea_deferred').map((m) => (
                  <option key={m.market_id} value={m.market_id}>
                    {m.label}
                  </option>
                ))}
              </Select>
              <Input aria-label="站点售价" value={listPrice} onChange={(e) => setListPrice(e.target.value)} placeholder="售价" />
            </div>
            <div className="flex justify-end">
              <Button variant="primary" size="sm" onClick={() => void handleSaveCanonicalAndListing()}>
                写入主目录并绑定站点
              </Button>
            </div>
          </SurfaceCard>

          {(catalog?.products || []).length === 0 ? (
            <EmptyState icon={Globe} title="暂无多站点主商品" />
          ) : (
            <div className="space-y-3">
              {(catalog?.products || []).map((p) => (
                <SurfaceCard key={p.canonical_sku} padding="md" className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="neutral" mono>{p.canonical_sku}</Badge>
                      <span className="text-sm font-semibold text-[var(--ef-ink)]">{p.title}</span>
                    </div>
                    <span className="font-mono-tabular text-xs text-[var(--ef-ink-muted)]">
                      HS {p.hs_code || '—'} · 成本 ¥{p.unit_cost_cny || '—'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {p.listings.map((lst) => (
                      <div
                        key={lst.listing_key}
                        className="flex items-center gap-2 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-xs"
                      >
                        <span className="font-mono-tabular font-medium text-[var(--ef-ink)]">
                          {lst.market_id} · {lst.site_code}
                        </span>
                        <span className="font-mono-tabular text-[var(--ef-ink-muted)]">
                          {lst.currency} {lst.price || '—'}
                        </span>
                        <Badge variant="neutral" dot={statusDot(lst.compliance_verdict)} mono>
                          {lst.compliance_verdict}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </SurfaceCard>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. Multi-Warehouse FIFO Lots & FBA 28d Health */}
      {subTab === 'warehouse' && (
        <div className="space-y-4" data-testid="global-suite-warehouse">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricTile label="活跃批次" value={warehouse?.summary.lot_count ?? 0} dot="accent" />
            <MetricTile label="在库总件数" value={warehouse?.summary.total_units_remaining ?? 0} dot="verified" />
            <MetricTile label="成本缺项批次" value={warehouse?.summary.incomplete_cost_lots ?? 0} dot={(warehouse?.summary.incomplete_cost_lots ?? 0) > 0 ? 'blocked' : 'muted'} />
            <MetricTile label="库存资金占用" value={formatKpiValue(warehouse?.summary.value_by_currency)} dot="accent" valueClassName="text-base truncate" />
          </div>

          <SurfaceCard padding="md" className="space-y-3">
            <SectionHeader title="登记仓库批次与 FIFO 摊销试算" icon={Warehouse} />
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">
              <Input aria-label="批次编号" value={lotId} onChange={(e) => setLotId(e.target.value)} placeholder="批次号" />
              <Input aria-label="批次 SKU" value={lotSku} onChange={(e) => setLotSku(e.target.value)} placeholder="SKU" />
              <Select aria-label="仓库类型" value={lotWhType} onChange={(e) => setLotWhType(e.target.value)}>
                <option value="fba">Amazon FBA</option>
                <option value="fbt">TikTok FBT</option>
                <option value="ozon_fbp">Ozon FBP</option>
                <option value="ml_full">Mercado FULL</option>
                <option value="cn_staging">国内集货仓</option>
                <option value="independent_3pl">独立站海外 3PL</option>
              </Select>
              <Input aria-label="件数" value={lotQty} onChange={(e) => setLotQty(e.target.value)} placeholder="件数" />
              <Input aria-label="采购单价" value={lotPurchase} onChange={(e) => setLotPurchase(e.target.value)} placeholder="采购单价" />
              <Input aria-label="头程单价" value={lotFreight} onChange={(e) => setLotFreight(e.target.value)} placeholder="头程单价" />
              <Input aria-label="关税单价" value={lotDuty} onChange={(e) => setLotDuty(e.target.value)} placeholder="关税单价" />
              <Input aria-label="贴标预处理费" value={lotPrep} onChange={(e) => setLotPrep(e.target.value)} placeholder="贴标费" />
              <Input aria-label="日销速率" value={velocityInput} onChange={(e) => setVelocityInput(e.target.value)} placeholder="日销速率" />
              <Input aria-label="FIFO 试算件数" value={fifoQtyInput} onChange={(e) => setFifoQtyInput(e.target.value)} placeholder="FIFO 试算量" />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => void handleRefreshFifo()}>
                试算 FIFO 与 FBA 28天健康
              </Button>
              <Button variant="primary" size="sm" onClick={() => void handleSaveLot()}>
                写入仓库批次
              </Button>
            </div>

            {warehouse?.fifo_preview && (
              <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
                    FIFO 摊销：{warehouse.fifo_preview.canonical_sku} × {warehouse.fifo_preview.allocated_qty}/{warehouse.fifo_preview.requested_qty}
                  </span>
                  <Badge variant="neutral" dot={statusDot(warehouse.fifo_preview.status)} mono>
                    {warehouse.fifo_preview.total_allocated_cost
                      ? `${warehouse.fifo_preview.cost_currency} ${warehouse.fifo_preview.total_allocated_cost}`
                      : warehouse.fifo_preview.status}
                  </Badge>
                </div>
              </div>
            )}

            {(warehouse?.inventory_health || []).length > 0 && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {warehouse?.inventory_health.map((h) => (
                  <div
                    key={`${h.canonical_sku}-${h.warehouse_type}`}
                    className="flex items-center justify-between rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs"
                  >
                    <span className="font-mono-tabular text-[var(--ef-ink)]">
                      {h.canonical_sku} · {h.warehouse_type.toUpperCase()} ({h.units_on_hand}件)
                    </span>
                    <Badge variant="neutral" dot={statusDot(h.health_status)} mono>
                      {h.days_of_supply ? `${h.days_of_supply}天` : '缺日销'}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </SurfaceCard>
        </div>
      )}

      {/* 5. Settlements & Ozon Anti-Auto-Action Price Guard */}
      {subTab === 'settlements' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="global-suite-settlements">
          <SurfaceCard padding="md" className="space-y-3">
            <SectionHeader title="跨平台离线结算对账" icon={FileSpreadsheet} />
            <div className="grid grid-cols-2 gap-2">
              <Select aria-label="结算平台" value={stlPlatform} onChange={(e) => setStlPlatform(e.target.value)}>
                <option value="amazon">Amazon</option>
                <option value="tiktok">TikTok Shop</option>
                <option value="ozon">Ozon (含 2026 应计)</option>
                <option value="mercadolibre">美客多 MercadoLibre</option>
                <option value="independent">独立站 Independent</option>
              </Select>
              <Input aria-label="店铺标识" value={stlStore} onChange={(e) => setStlStore(e.target.value)} placeholder="店铺编号" />
            </div>
            <Textarea
              aria-label="结算账单 CSV/TSV/JSON"
              rows={5}
              value={stlRaw}
              onChange={(e) => setStlRaw(e.target.value)}
              className="font-mono-tabular text-xs"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-tabular text-xs text-[var(--ef-ink-muted)]">
                累计净贡献：{formatKpiValue(settlements?.net_contribution_by_currency)}
              </span>
              <Button variant="primary" size="sm" onClick={() => void handleImportSettlement()}>
                解析并归档对账
              </Button>
            </div>
          </SurfaceCard>

          <SurfaceCard padding="md" className="space-y-3">
            <SectionHeader title="Ozon 反自动入促底价锁检查" icon={ShieldCheck} />
            <div className="grid grid-cols-2 gap-2">
              <Input aria-label="Ozon 货号" value={guardOffer} onChange={(e) => setGuardOffer(e.target.value)} placeholder="offer_id" />
              <Select aria-label="自动入促状态" value={guardAutoAction} onChange={(e) => setGuardAutoAction(e.target.value)}>
                <option value="DISABLED">DISABLED（安全关闭）</option>
                <option value="ENABLED">ENABLED（风险开启）</option>
                <option value="UNKNOWN">UNKNOWN（未知）</option>
              </Select>
              <Input aria-label="售价 RUB" value={guardPrice} onChange={(e) => setGuardPrice(e.target.value)} placeholder="售价 RUB" />
              <Input aria-label="底价 min_price" value={guardMinPrice} onChange={(e) => setGuardMinPrice(e.target.value)} placeholder="底价 RUB" />
            </div>
            <Button variant="secondary" size="sm" onClick={() => void handleCheckPriceGuard()}>
              检查底价风险
            </Button>
            {guardResult && (
              <div className="space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--ef-ink)]">检查结果</span>
                  <Badge variant="neutral" dot={statusDot(guardResult.status)} mono>
                    {guardResult.status}
                  </Badge>
                </div>
                {guardResult.items.map((item) => (
                  <div key={item.offer_id} className="font-mono-tabular text-[var(--ef-ink-muted)]">
                    {item.offer_id}: {item.status} {item.risks.length > 0 ? `(${item.risks.join(', ')})` : ''}
                  </div>
                ))}
              </div>
            )}
          </SurfaceCard>
        </div>
      )}

      {/* 6. 3D Carton Packing & Tiered Supplier Quotes */}
      {subTab === 'packing-quotes' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="global-suite-packing">
          <SurfaceCard padding="md" className="space-y-3">
            <SectionHeader title="3D 智能装箱方案" icon={Package} />
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Input aria-label="装箱件数" value={packQty} onChange={(e) => setPackQty(e.target.value)} placeholder="件数" />
              <Input aria-label="长 cm" value={packL} onChange={(e) => setPackL(e.target.value)} placeholder="长 cm" />
              <Input aria-label="宽 cm" value={packW} onChange={(e) => setPackW(e.target.value)} placeholder="宽 cm" />
              <Input aria-label="高 cm" value={packH} onChange={(e) => setPackH(e.target.value)} placeholder="高 cm" />
              <Input aria-label="单重 kg" value={packWeight} onChange={(e) => setPackWeight(e.target.value)} placeholder="单重 kg" />
              <Button variant="primary" size="sm" onClick={() => void handleRunPacking()}>
                计算装箱
              </Button>
            </div>
            {packResult?.best_plan && (
              <div className="space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--ef-ink)]">
                    最优方案：{packResult.best_plan.box_count} 箱 ({packResult.best_plan.placed_units}/{packResult.best_plan.input_units} 件)
                  </span>
                  <Badge variant="neutral" dot={packResult.best_plan.complete ? 'verified' : 'accent'} mono>
                    {packResult.best_plan.complete ? '完整装入' : '部分未装'}
                  </Badge>
                </div>
                {packResult.best_plan.boxes.slice(0, 3).map((box, i) => (
                  <div key={`${box.carton_id}-${i}`} className="font-mono-tabular text-[var(--ef-ink-muted)]">
                    #{i + 1} {box.carton_name} · 毛重 {box.gross_weight_kg}kg · 空间利用 {box.volume_utilization_pct}%
                  </div>
                ))}
              </div>
            )}
          </SurfaceCard>

          <SurfaceCard padding="md" className="space-y-3">
            <SectionHeader title="供应商 MOQ 阶梯比价" icon={Boxes} />
            <div className="flex items-center gap-2">
              <Input aria-label="目标采购量" value={quoteQty} onChange={(e) => setQuoteQty(e.target.value)} placeholder="目标采购件数" />
              <Button variant="secondary" size="sm" onClick={() => void handleCompareQuotes()}>
                运行阶梯比价
              </Button>
            </div>
            {quoteResult && (
              <div className="space-y-2">
                {quoteResult.items.map((item) => (
                  <div
                    key={item.quote_id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-[var(--ef-ink)]">{item.supplier}</div>
                      <div className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                        单价 {item.currency} {item.unit_price} · 实订 {item.order_units}件 ({item.packages}箱) · 交期 {item.lead_time_days}天
                      </div>
                    </div>
                    <Badge
                      variant="neutral"
                      dot={item.quote_id === quoteResult.recommended_quote_id ? 'verified' : 'muted'}
                      mono
                    >
                      {item.currency} {item.goods_subtotal}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </SurfaceCard>
        </div>
      )}
    </div>
  );
}
