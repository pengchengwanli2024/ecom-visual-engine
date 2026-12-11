// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { AutonomousOpsState } from '../types/workbench';
import { CommerceOperationsView, PLATFORM_COST_PRESETS } from './CommerceOperationsView';
import { SmartOpsView } from './SmartOpsView';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeAutonomousState(): AutonomousOpsState {
  return {
    workspace_id: 'ws-test',
    policy: {
      mode: 'autonomous_guarded',
      enabled_platforms: ['amazon', 'tiktok', 'ozon', 'mercadolibre', 'independent'],
      proactive_routines: {
        canvas_compliance_patrol: true,
        competitor_visual_watch: false,
        campaign_calendar_prep: false,
        auto_memory_skill_evolution: true,
      },
      guardrails: {
        min_margin_rate: 0.12,
        max_auto_retries_per_cycle: 5,
        auto_run_compliance: true,
        auto_prepare_restock_draft: true,
        auto_prepare_listing_draft: true,
        require_four_eyes_for_external_write: true,
      },
    },
    cycles: [
      {
        id: 'cyc_1',
        mode: 'autonomous_guarded',
        actor_id: 'u-editor',
        platforms: ['amazon', 'tiktok', 'ozon', 'mercadolibre', 'independent'],
        scanned_skus: 2,
        auto_executed_count: 1,
        drafts_created_count: 2,
        held_count: 1,
        auto_executed_items: [
          {
            sku_id: 'sku-1',
            sku_code: 'SKU-1',
            action_type: 'compliance_audit',
            title: 'SKU-1 合规体检 PASS',
            timestamp: '2026-12-11T09:42:00Z',
          },
        ],
        held_items: [
          {
            sku_id: 'sku-hold',
            sku_code: 'SKU-HOLD',
            reason: 'Independent 独立站缺采购成本 -> HOLD',
            status: 'HOLD',
          },
        ],
        started_at: '2026-12-11T09:40:00Z',
        finished_at: '2026-12-11T09:42:00Z',
      },
    ],
    decisions: [
      {
        id: 'dr_ozon_1',
        sku_id: 'sku-1',
        sku_code: 'SKU-1',
        platform: 'ozon',
        action_type: 'listing_draft',
        risk_level: 'L2',
        status: 'pending',
        title: 'Ozon 上架预检草案',
        summary: 'Ozon 预检就绪，待四眼审批',
        sweep_actor_id: 'u-editor',
        created_at: '2026-12-11T09:42:00Z',
      },
      {
        id: 'dr_meli_2',
        sku_id: 'sku-2',
        sku_code: 'SKU-2',
        platform: 'mercadolibre',
        action_type: 'price_adjust_draft',
        risk_level: 'L2',
        status: 'pending',
        title: 'MercadoLibre 美客多调价草案',
        summary: '毛利率低于警戒线，待四眼审批',
        sweep_actor_id: 'u-other',
        created_at: '2026-12-11T09:42:00Z',
      },
    ],
    evolution_log: [
      {
        id: 'evo_1',
        summary: '四眼审批通过：Amazon 上架预检草案',
        source: 'four_eyes_approval',
        created_at: '2026-12-11T09:30:00Z',
      },
    ],
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const originalStoreState = useWorkbenchStore.getState();

async function flushUi() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('SmartOpsView Autonomous Operations & 5-Platform Presets', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useWorkbenchStore.setState({
      ...originalStoreState,
      activeView: 'smart-ops',
      smartOpsTab: 'ops',
      currentWorkspaceId: 'ws-test',
      currentUser: {
        id: 'u-admin',
        email: 'admin@test.local',
        name: 'Admin',
        role: 'admin',
        status: 'active',
        avatar_color: '#111315',
        created_at: '2026-12-11T09:00:00Z',
        has_password: true,
      },
      skus: [],
      tasks: [],
      brands: [],
      fetchState: vi.fn(async () => undefined),
      setNotice: vi.fn(),
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    useWorkbenchStore.setState(originalStoreState);
  });

  it('keeps smartOpsTab default as ops, switches to autonomous panel, tests 5 platforms, Arti toggles & L1/L2/L3 columns', async () => {
    let currentState = makeAutonomousState();
    const policyUpdates: unknown[] = [];
    const sweepCalls: unknown[] = [];
    const approvedIds: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/intel/autonomous/state')) {
        return jsonResponse(currentState);
      }
      if (url.includes('/api/intel/autonomous/policy') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body || '{}'));
        policyUpdates.push(body);
        currentState = {
          ...currentState,
          policy: {
            ...currentState.policy,
            ...body,
            proactive_routines: {
              ...currentState.policy.proactive_routines,
              ...(body.proactive_routines ?? {}),
            },
          },
        };
        return jsonResponse(currentState);
      }
      if (url.includes('/api/intel/autonomous/sweep')) {
        sweepCalls.push(JSON.parse(String(init?.body || '{}')));
        return jsonResponse({ reused: false, dry_run: false, cycle: currentState.cycles[0], state: currentState });
      }
      if (url.includes('/api/intel/autonomous/decisions/') && url.endsWith('/approve')) {
        const id = url.split('/decisions/')[1].split('/approve')[0];
        approvedIds.push(id);
        currentState = {
          ...currentState,
          decisions: currentState.decisions.map((d) =>
            d.id === id ? { ...d, status: 'approved', reviewer_id: 'u-admin' } : d
          ),
        };
        return jsonResponse({
          ok: true,
          decision: currentState.decisions.find((d) => d.id === id),
          state: currentState,
        });
      }
      if (url.includes('/api/intel/')) {
        return jsonResponse({ items: [], status: 'READY' });
      }
      if (url.includes('/api/commerce/')) {
        return jsonResponse({ items: [], status: 'HOLD' });
      }
      return jsonResponse({});
    });

    expect(useWorkbenchStore.getState().smartOpsTab).toBe('ops');

    await act(async () => {
      root.render(<SmartOpsView />);
    });
    await flushUi();

    // Default tab is 'ops', autonomous tab button is rendered
    expect(container.querySelector('[data-testid="smartops-panel-ops"]')).not.toBeNull();
    const autonomousTabBtn = container.querySelector('[data-testid="smartops-tab-autonomous"]') as HTMLButtonElement;
    expect(autonomousTabBtn).not.toBeNull();
    expect(autonomousTabBtn.textContent).toContain('自主托管');

    // Switch to 'autonomous'
    await act(async () => {
      autonomousTabBtn.click();
    });
    await flushUi();

    expect(useWorkbenchStore.getState().smartOpsTab).toBe('autonomous');
    expect(container.querySelector('[data-testid="smartops-panel-autonomous"]')).not.toBeNull();

    // 5 platform pills rendered (Amazon, TikTok, Ozon, 美客多, 独立站)
    for (const [id, expectedText] of [
      ['all', '全部平台'],
      ['amazon', 'Amazon'],
      ['tiktok', 'TikTok'],
      ['ozon', 'Ozon'],
      ['mercadolibre', '美客多'],
      ['independent', '独立站'],
    ] as const) {
      const pill = container.querySelector(`[data-testid="autonomous-platform-${id}"]`) as HTMLButtonElement;
      expect(pill).not.toBeNull();
      expect(pill.textContent).toContain(expectedText);
    }

    // Lovart Arti / proactive routine toggles rendered
    for (const routineKey of [
      'canvas_compliance_patrol',
      'competitor_visual_watch',
      'campaign_calendar_prep',
      'auto_memory_skill_evolution',
    ] as const) {
      const toggle = container.querySelector(`[data-testid="autonomous-toggle-${routineKey}"]`) as HTMLButtonElement;
      expect(toggle).not.toBeNull();
    }

    // L1 / L2 / L3 columns rendered with counts
    expect(container.querySelector('[data-testid="autonomous-col-l1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="autonomous-l1-count"]')?.textContent).toBe('1');
    expect(container.querySelector('[data-testid="autonomous-col-l2"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="autonomous-l2-count"]')?.textContent).toBe('2');
    expect(container.querySelector('[data-testid="autonomous-col-l3"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="autonomous-l3-count"]')?.textContent).toBe('1');

    // Filter to MercadoLibre -> only MercadoLibre pending draft shows
    const meliPill = container.querySelector('[data-testid="autonomous-platform-mercadolibre"]') as HTMLButtonElement;
    await act(async () => {
      meliPill.click();
    });
    await flushUi();
    expect(container.querySelector('[data-testid="autonomous-l2-count"]')?.textContent).toBe('1');
    expect(container.querySelector('[data-testid="autonomous-decision-dr_meli_2"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="autonomous-decision-dr_ozon_1"]')).toBeNull();

    // Toggle competitor_visual_watch routine -> PUT policy
    const watchToggle = container.querySelector(
      '[data-testid="autonomous-toggle-competitor_visual_watch"]'
    ) as HTMLButtonElement;
    await act(async () => {
      watchToggle.click();
    });
    await flushUi();
    expect(policyUpdates.length).toBeGreaterThanOrEqual(1);

    // Run autonomous sweep
    const sweepBtn = container.querySelector('[data-testid="autonomous-run-sweep"]') as HTMLButtonElement;
    await act(async () => {
      sweepBtn.click();
    });
    await flushUi();
    expect(sweepCalls.length).toBe(1);

    // Independent admin approves dr_meli_2
    const approveBtn = container.querySelector('[data-testid="autonomous-approve-dr_meli_2"]') as HTMLButtonElement;
    await act(async () => {
      approveBtn.click();
    });
    await flushUi();
    expect(approvedIds).toEqual(['dr_meli_2']);
  });

  it('renders all 5 platform cost presets in CommerceOperationsView', async () => {
    expect(PLATFORM_COST_PRESETS.map((p) => p.id)).toEqual([
      'amazon_us',
      'tiktok_shop',
      'ozon_ru',
      'mercadolibre_mx',
      'independent_store',
    ]);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}));

    await act(async () => {
      root.render(<CommerceOperationsView embedded mode="economics" />);
    });
    await flushUi();

    const text = container.textContent ?? '';
    expect(text).toContain('Amazon US');
    expect(text).toContain('TikTok Shop');
    expect(text).toContain('Ozon RU');
    expect(text).toContain('MercadoLibre');
    expect(text).toContain('Independent');
  });

  it('triggers AutonomousOpsPanel sweep and platform filter cleanly from pendingAutonomousSweep on mount', async () => {
    const currentState = makeAutonomousState();
    const sweepBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/intel/autonomous/state')) {
        return jsonResponse(currentState);
      }
      if (url.includes('/api/intel/autonomous/sweep')) {
        sweepBodies.push(JSON.parse(String(init?.body || '{}')));
        return jsonResponse({ reused: false, dry_run: false, cycle: currentState.cycles[0], state: currentState });
      }
      return jsonResponse({});
    });

    useWorkbenchStore.setState({
      smartOpsTab: 'autonomous',
      pendingAutonomousSweep: { platform: 'mercadolibre', trigger: true },
    });

    await act(async () => {
      root.render(<SmartOpsView />);
    });
    await flushUi();

    expect(sweepBodies).toHaveLength(1);
    expect(sweepBodies[0].platforms).toEqual(['mercadolibre']);
    expect(useWorkbenchStore.getState().pendingAutonomousSweep).toBeNull();
    expect(container.querySelector('[data-testid="autonomous-l2-count"]')?.textContent).toBe('1');
  });
});
