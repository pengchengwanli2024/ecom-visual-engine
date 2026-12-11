// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SmartOpsView } from './SmartOpsView';
import { useWorkbenchStore } from '../store/useWorkbenchStore';

describe('GlobalCommerceSuitePanel (phone-lab absorption)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useWorkbenchStore.setState({
      currentWorkspaceId: 'ws-default',
      smartOpsTab: 'global-suite',
      skus: [
        {
          id: 'sku-1',
          sku_code: 'COFFEE-PRO',
          product_name: '便携咖啡磨豆机',
          category: 'Kitchen',
          brand_id: 'brand-1',
          selling_points: ['不锈钢磨芯'],
          source_images: [],
          competitor_images: [],
          cutout_image_url: '',
          target_lang: 'en',
          status: 'DRAFT',
          canvas_json: { nodes: [], edges: [] },
          canvas_revision: 1,
          workflow_version: 0,
          workflow_published_at: null,
          workflow_has_unpublished_changes: false,
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
      tasks: [],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const ok = (data: unknown) =>
          new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        if (url.includes('/api/commerce/enterprise/north-star')) {
          return ok({
            window_days: 30,
            computed_at: '2026-12-12T00:00:00Z',
            kpis: [
              { id: 'duplicate_external_actions', rank: 5, label: '重复外部动作数（硬红线）', status: 'measured', value: 0, unmeasured_reason: null, veto: true },
            ],
            summary: { measured: 1, unmeasured: 7, breached: 0 },
            gates: {
              M1: { label: 'M1 试卖放行门禁', status: 'GO', checks: [{ id: 'c1', label: '零重复外部提交', status: 'PASS' }] },
              M2: { label: 'M2 财务与履约放行门禁', status: 'UNMEASURED', checks: [] },
              M3: { label: 'M3 全自动规模化门禁', status: 'UNMEASURED', checks: [] },
            },
          });
        }
        if (url.includes('/api/commerce/enterprise/markets')) {
          return ok({
            markets: [
              {
                market_id: 'amazon_us',
                name: 'Amazon US',
                label: 'Amazon 北美（美国）',
                platform: 'amazon',
                region: 'NA',
                countries: ['US'],
                currencies: ['USD'],
                default_currency: 'USD',
                priority_tier: 'tier_2_core_global',
                priority_rank: 2,
                recommended_now: true,
                channel_mode: 'shelf_search',
                fulfillment_modes: ['FBA', 'FBM'],
                tax_model: 'standard_tax',
                compliance_highlights: [],
                settlement_notes: '',
              },
            ],
          });
        }
        if (url.includes('/api/commerce/enterprise/compliance')) {
          return ok({
            as_of_date: '2026-12-12',
            within_days: 30,
            catalog: [{ code: 'HTS_10', label: '10位HTS', region: 'NA', aliases: [], expiry_recommended: false }],
            certificates: [],
            expiring_alerts: [],
            summary: { total: 0, active: 0, expiring_soon: 0, expired: 0, revoked: 0 },
          });
        }
        if (url.includes('/api/commerce/enterprise/catalog')) {
          return ok({ product_count: 0, listing_count: 0, products: [], supported_topologies: ['single_site'], market_site_codes: {} });
        }
        if (url.includes('/api/commerce/enterprise/warehouse')) {
          return ok({
            lots: [],
            inbound_shipments: [],
            inventory_health: [],
            fifo_preview: null,
            summary: { lot_count: 0, total_units_remaining: 0, incomplete_cost_lots: 0, in_transit_shipments: 0, cost_currency: null, value_by_currency: {} },
          });
        }
        if (url.includes('/api/commerce/enterprise/settlements')) {
          return ok({ batch_count: 0, total_orders: 0, net_contribution_by_currency: {}, gross_sales_by_currency: {}, batches: [] });
        }
        if (url.includes('/api/commerce/enterprise/packing/plan')) {
          return ok({
            candidate_count: 1,
            best_plan: { id: 'packing_1', box_count: 2, placed_units: 24, input_units: 24, complete: true, total_outer_volume_cm3: 60000, algorithm: 'guillotine', boxes: [{ carton_id: 'carton-m', carton_name: 'M 纸箱', gross_weight_kg: 8.5, volume_utilization_pct: 78.2, items: [] }], unplaced: [] },
          });
        }
        return ok({});
      })
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders SmartOps global-suite tab and switches across all 6 phone-lab sub-panels', async () => {
    await act(async () => {
      root.render(<SmartOpsView />);
    });

    expect(container.querySelector('[data-testid="smartops-tab-global-suite"]')?.textContent).toContain('全球履约');
    expect(container.querySelector('[data-testid="global-commerce-suite-panel"]')).not.toBeNull();
    expect(container.textContent).toContain('M1 试卖放行门禁');

    for (const [tabId, panelId] of [
      ['global-suite-tab-compliance', 'global-suite-compliance'],
      ['global-suite-tab-catalog', 'global-suite-catalog'],
      ['global-suite-tab-warehouse', 'global-suite-warehouse'],
      ['global-suite-tab-settlements', 'global-suite-settlements'],
      ['global-suite-tab-packing', 'global-suite-packing'],
    ]) {
      const btn = container.querySelector<HTMLButtonElement>(`[data-testid="${tabId}"]`);
      expect(btn).not.toBeNull();
      await act(async () => {
        btn!.click();
      });
      expect(container.querySelector(`[data-testid="${panelId}"]`)).not.toBeNull();
    }
  });
});
