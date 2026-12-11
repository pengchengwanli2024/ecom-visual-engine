// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildFallbackMarketplaceResponse,
  consumePendingMarketplaceSourceFilter,
  MARKETPLACE_CATALOG,
  navigateForMarketplaceTarget,
  type MarketplaceNavigationDriver,
} from '../constants/marketplaceCatalog';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { MarketplaceItem, RenderTask, SkuProject } from '../types/workbench';
import { HomeView } from './HomeView';
import { MarketplaceView } from './MarketplaceView';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string
) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeSku(overrides: Partial<SkuProject> = {}): SkuProject {
  return {
    id: 'sku-grinder-1',
    sku_code: 'GR-36',
    brand_id: 'brand-1',
    product_name: '手摇咖啡磨豆机',
    category: '咖啡器具',
    selling_points: ['36 档精调研磨', '航空铝 CNC 机身'],
    source_images: ['/media/grinder-src.png'],
    cutout_image_url: '/media/grinder-cutout.png',
    competitor_images: [],
    canvas_json: { nodes: [], edges: [] },
    canvas_revision: 1,
    workflow_version: 1,
    workflow_published_at: null,
    workflow_has_unpublished_changes: false,
    status: 'COMPLETED',
    created_at: '2026-12-11T09:00:00Z',
    ...overrides,
  };
}

function makeTask(overrides: Partial<RenderTask> = {}): RenderTask {
  return {
    id: 'task-main-1',
    sku_id: 'sku-grinder-1',
    node_id: 'node-main-1',
    task_type: 'main',
    slot_index: 0,
    title: '主图 · 影棚重打光',
    workflow_key: 'wf_relight_main',
    prompt_payload: {
      positive_prompt: 'studio hero shot',
      safe_area: 'left',
      overlay_copy_title: 'Precision Grinder',
      overlay_copy_sub: '36-Step CNC Craft',
      seed: 42,
    },
    status: 'COMPLETED',
    retry_count: 0,
    qa_score: 9.1,
    qa_feedback: null,
    output_url: '/media/grinder-main.png',
    updated_at: '2026-12-11T09:05:00Z',
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const originalStoreState = useWorkbenchStore.getState();

function resetStoreWithSpies(overrides: Record<string, unknown> = {}) {
  const spies = {
    setActiveView: vi.fn((view) => {
      useWorkbenchStore.setState({ activeView: view });
    }),
    setWorkspaceSubTab: vi.fn((tab) => {
      useWorkbenchStore.setState({ workspaceSubTab: tab });
    }),
    openWorkspaceTab: vi.fn((tab, skuId) => {
      useWorkbenchStore.setState({
        activeView: 'workspace',
        workspaceSubTab: tab,
        selectedSkuId: skuId ?? useWorkbenchStore.getState().selectedSkuId,
      });
    }),
    setSmartOpsTab: vi.fn((tab) => {
      useWorkbenchStore.setState({ smartOpsTab: tab });
    }),
    setAssetHubTab: vi.fn((tab) => {
      useWorkbenchStore.setState({ assetHubTab: tab });
    }),
    setSelectedSkuId: vi.fn((skuId) => {
      useWorkbenchStore.setState({ selectedSkuId: skuId });
    }),
    setNewSkuModalOpen: vi.fn((open) => {
      useWorkbenchStore.setState({ isNewSkuModalOpen: open });
    }),
    openCanvasForSku: vi.fn((skuId) => {
      useWorkbenchStore.setState({
        selectedSkuId: skuId,
        activeView: 'workspace',
        workspaceSubTab: 'workflow',
      });
    }),
    openStudioForTask: vi.fn((taskId) => {
      useWorkbenchStore.setState({
        selectedTaskId: taskId,
        activeView: 'workspace',
        workspaceSubTab: 'studio',
      });
    }),
    openVideoDirector: vi.fn((tab, skuId) => {
      useWorkbenchStore.setState({
        activeView: 'workspace',
        workspaceSubTab: 'video',
        videoDirectorTab: tab ?? 'script',
        selectedSkuId: skuId ?? useWorkbenchStore.getState().selectedSkuId,
      });
    }),
    openCopilot: vi.fn((options) => {
      useWorkbenchStore.setState({
        isCopilotOpen: true,
        copilotSeedPrompt: options?.prompt ?? null,
      });
    }),
    generateWorkflowByPrompt: vi.fn(async () => ({
      workflow_name: '定制出图流',
      summary: 'ok',
      createdCount: 4,
    })),
    applyWorkflowBlueprint: vi.fn(async (_skuId: string, bpId: string) => ({
      workflow_name: `模板:${bpId}`,
      summary: 'applied',
      createdCount: 4,
    })),
    setNotice: vi.fn((notice) => {
      useWorkbenchStore.setState({ notice });
    }),
  };

  useWorkbenchStore.setState({
    ...originalStoreState,
    skus: [makeSku()],
    tasks: [makeTask()],
    selectedSkuId: 'sku-grinder-1',
    selectedTaskId: 'task-main-1',
    activeView: 'home',
    workspaceSubTab: 'batch',
    notice: null,
    isNewSkuModalOpen: false,
    isCopilotOpen: false,
    copilotSeedPrompt: null,
    ...spies,
    ...overrides,
  });

  return spies;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  consumePendingMarketplaceSourceFilter();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  useWorkbenchStore.setState(originalStoreState, true);
  vi.restoreAllMocks();
});

describe('marketplaceCatalog integrity & routing', () => {
  it('contains all 24 real items across Lovart (7), TapNow (5), LibTV (6), and E-Commerce (6) with concise copy', () => {
    expect(MARKETPLACE_CATALOG).toHaveLength(24);
    const ids = new Set(MARKETPLACE_CATALOG.map((item) => item.id));
    expect(ids.size).toBe(24);

    const fallback = buildFallbackMarketplaceResponse();
    expect(fallback.counts.total).toBe(24);
    expect(fallback.counts.by_source).toEqual({
      lovart: 7,
      tapnow: 5,
      libtv: 6,
      ecommerce: 6,
    });

    for (const item of MARKETPLACE_CATALOG) {
      expect(item.summary.length).toBeLessThanOrEqual(24);
      expect(item.capabilities.length).toBeGreaterThanOrEqual(3);
      for (const cap of item.capabilities) {
        expect(cap.length).toBeLessThanOrEqual(14);
      }
      expect(item.contracts.length).toBeGreaterThanOrEqual(2);
      expect(item.suggested_prompts.length).toBeGreaterThanOrEqual(2);
      expect(item.launch_target.view).toBeTruthy();
      const serialized = [
        item.title_zh,
        item.summary,
        ...item.capabilities,
        ...item.contracts,
        ...item.suggested_prompts,
      ].join(' ');
      expect(serialized).not.toMatch(/品牌基因|工作台/);
    }
  });

  it('routes workspace sub-tabs, legacy views, smart-ops, and research cleanly', async () => {
    const spies = resetStoreWithSpies();
    const driver: MarketplaceNavigationDriver = {
      selectedSkuId: 'sku-grinder-1',
      firstSkuId: 'sku-grinder-1',
      firstTaskIdForSku: 'task-main-1',
      setActiveView: spies.setActiveView,
      setWorkspaceSubTab: spies.setWorkspaceSubTab,
      openWorkspaceTab: spies.openWorkspaceTab,
      setSmartOpsTab: spies.setSmartOpsTab,
      setAssetHubTab: spies.setAssetHubTab,
      openCanvasForSku: spies.openCanvasForSku,
      openStudioForTask: spies.openStudioForTask,
      openVideoDirector: spies.openVideoDirector,
      openCopilot: spies.openCopilot,
      setNewSkuModalOpen: spies.setNewSkuModalOpen,
      applyWorkflowBlueprint: spies.applyWorkflowBlueprint,
      setNotice: spies.setNotice,
    };

    await navigateForMarketplaceTarget(
      { view: 'workspace', sub_tab: 'brands' },
      driver
    );
    expect(spies.openWorkspaceTab).toHaveBeenCalledWith('brands', 'sku-grinder-1');

    await navigateForMarketplaceTarget(
      { view: 'workspace', sub_tab: 'studio' },
      driver
    );
    expect(spies.openStudioForTask).toHaveBeenCalledWith('task-main-1');

    await navigateForMarketplaceTarget(
      { view: 'studio' },
      { ...driver, firstTaskIdForSku: null }
    );
    expect(spies.openWorkspaceTab).toHaveBeenCalledWith('studio', 'sku-grinder-1');

    await navigateForMarketplaceTarget(
      { view: 'workflow' },
      { ...driver, selectedSkuId: null, firstSkuId: null }
    );
    expect(spies.openWorkspaceTab).toHaveBeenCalledWith('workflow', null);

    await navigateForMarketplaceTarget(
      { view: 'smart-ops', sub_tab: 'economics' },
      driver
    );
    expect(spies.setSmartOpsTab).toHaveBeenCalledWith('economics');
    expect(spies.setActiveView).toHaveBeenCalledWith('smart-ops');

    await navigateForMarketplaceTarget(
      { view: 'research', sub_tab: 'research' },
      driver
    );
    expect(spies.setAssetHubTab).toHaveBeenCalledWith('research');
    expect(spies.setActiveView).toHaveBeenCalledWith('research');
  });
});

describe('HomeView', () => {
  it('omits redundant header chrome & fluff, switches modes, inserts / capsules, and executes real actions', async () => {
    const spies = resetStoreWithSpies();
    const fallback = buildFallbackMarketplaceResponse();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(fallback))
    );

    await act(async () => {
      root.render(<HomeView />);
    });

    // De-fluff checks: no redundant PageShell <header> bar or old marketing blurbs
    expect(container.querySelector('header')).toBeNull();
    expect(container.textContent).not.toContain('Studio 3.0');
    expect(container.textContent).not.toContain('跨境视觉创作与智能运营总控台');
    expect(container.textContent).not.toContain('5 种工作流起点');
    expect(container.textContent).not.toContain('实时同步应用市场启用状态');
    expect(container.textContent).not.toContain('Lovart × TapNow × LibTV');
    expect(container.textContent).toContain('批量任务');
    expect(container.textContent).toContain('品牌套件');

    // Insert / skill capsule
    const capsuleBtn = container.querySelector(
      '[data-testid="home-skill-capsule-amazon-aplus"]'
    ) as HTMLButtonElement;
    expect(capsuleBtn).toBeTruthy();

    await act(async () => {
      capsuleBtn.click();
    });

    const textarea = container.querySelector(
      '[data-testid="home-command-input"]'
    ) as HTMLTextAreaElement;
    expect(textarea.value).toContain('/ecom-amazon-aplus-kit');

    // Execute workflow mode
    const submitBtn = container.querySelector(
      '[data-testid="home-command-submit"]'
    ) as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });

    expect(spies.generateWorkflowByPrompt).toHaveBeenCalledWith(
      'sku-grinder-1',
      expect.stringContaining('/ecom-amazon-aplus-kit'),
      'replace',
      false
    );
    expect(spies.openCanvasForSku).toHaveBeenCalledWith('sku-grinder-1');

    // Switch to batch mode -> opens New SKU modal
    await act(async () => {
      (
        container.querySelector('[data-testid="home-mode-batch"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="home-command-submit"]') as HTMLButtonElement
      ).click();
    });
    expect(spies.setNewSkuModalOpen).toHaveBeenCalledWith(true);

    // Switch to studio mode -> opens best task in Studio
    await act(async () => {
      (
        container.querySelector('[data-testid="home-mode-studio"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="home-command-submit"]') as HTMLButtonElement
      ).click();
    });
    expect(spies.openStudioForTask).toHaveBeenCalledWith('task-main-1');

    // Switch to video mode -> opens Video Director
    await act(async () => {
      (
        container.querySelector('[data-testid="home-mode-video"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="home-command-submit"]') as HTMLButtonElement
      ).click();
    });
    expect(spies.openVideoDirector).toHaveBeenCalledWith('script', 'sku-grinder-1');

    // Switch to copilot mode -> opens Copilot with @SKU context
    await act(async () => {
      (
        container.querySelector('[data-testid="home-mode-copilot"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        container.querySelector('[data-testid="home-command-submit"]') as HTMLButtonElement
      ).click();
    });
    expect(spies.openCopilot).toHaveBeenCalledWith({
      prompt: expect.stringContaining('@GR-36'),
    });
  });

  it('wires quick-launch cards, blueprint pills, workspace tab shortcuts, capability jump, and recent SKU actions', async () => {
    const spies = resetStoreWithSpies();
    const serverCatalog = buildFallbackMarketplaceResponse();
    // Simulate 1 disabled Lovart item returned from API to verify live sync
    serverCatalog.items[0] = { ...serverCatalog.items[0], enabled: false };
    serverCatalog.counts.enabled = 23;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(serverCatalog))
    );

    await act(async () => {
      root.render(<HomeView />);
    });

    // Live synced enabled KPI should reflect 23
    const skillsKpi = container.querySelector('[data-testid="home-kpi-skills"]');
    expect(skillsKpi?.textContent).toContain('23');

    // Quick-launch real blueprint pill
    const bpBtn = container.querySelector(
      '[data-testid="home-blueprint-bp_amazon_fast"]'
    ) as HTMLButtonElement;
    expect(bpBtn).toBeTruthy();

    await act(async () => {
      bpBtn.click();
    });

    expect(spies.applyWorkflowBlueprint).toHaveBeenCalledWith(
      'sku-grinder-1',
      'bp_amazon_fast',
      'replace',
      false
    );
    expect(spies.openCanvasForSku).toHaveBeenCalledWith('sku-grinder-1');

    // Quick-launch Video Director
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="home-quick-launch-video"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(spies.openVideoDirector).toHaveBeenCalledWith('script', 'sku-grinder-1');

    // 品牌套件 shortcut routes via openWorkspaceTab('brands')
    await act(async () => {
      (
        container.querySelector('[data-testid="home-link-brands"]') as HTMLButtonElement
      ).click();
    });
    expect(spies.openWorkspaceTab).toHaveBeenCalledWith('brands');

    // Recent SKU card renders thumbnail, 批量任务 (not 工作台), & direct studio button
    const recentCard = container.querySelector(
      '[data-testid="home-recent-sku-sku-grinder-1"]'
    );
    expect(recentCard?.textContent).toContain('手摇咖啡磨豆机');
    expect(recentCard?.textContent).not.toContain('工作台');

    const batchShortcut = Array.from(
      recentCard?.querySelectorAll('button') ?? []
    ).find((b) => b.textContent?.trim() === '批量任务');
    expect(batchShortcut).toBeTruthy();
    await act(async () => {
      batchShortcut!.click();
    });
    expect(spies.openWorkspaceTab).toHaveBeenCalledWith('batch', 'sku-grinder-1');

    const studioShortcut = Array.from(
      recentCard?.querySelectorAll('button') ?? []
    ).find((b) => b.textContent?.trim() === '精修');
    expect(studioShortcut).toBeTruthy();
    await act(async () => {
      studioShortcut!.click();
    });
    expect(spies.openStudioForTask).toHaveBeenCalledWith('task-main-1');

    // Three-house browse button jumps to Marketplace filtered by Lovart
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="home-capability-browse-lovart"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(spies.setActiveView).toHaveBeenCalledWith('marketplace');

    // Mounting MarketplaceView immediately picks up the pending Lovart source filter
    await act(async () => {
      root.render(<MarketplaceView />);
    });
    const lovartTab = container.querySelector(
      '[data-testid="marketplace-tab-lovart"]'
    );
    expect(lovartTab?.getAttribute('aria-selected')).toBe('true');
    const visibleCards = container.querySelectorAll(
      '[data-testid^="marketplace-card-"]'
    );
    expect(visibleCards.length).toBe(7);
  });
});

describe('MarketplaceView', () => {
  it('omits redundant header bar, supports unified toolbar filtering, persisted toggle with rollback, detail drawer, and launch', async () => {
    const spies = resetStoreWithSpies();
    const serverState = buildFallbackMarketplaceResponse();
    let failNextToggle = false;
    const requests: Array<{ url: string; method: string; body?: string }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        requests.push({
          url,
          method,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });

        if (method === 'GET' && url.includes('/api/marketplace/items')) {
          return jsonResponse(serverState);
        }

        if (method === 'PATCH' && url.includes('/api/marketplace/items/')) {
          if (failNextToggle) {
            return jsonResponse({ detail: 'workspace read-only' }, 500);
          }
          const id = decodeURIComponent(url.split('/api/marketplace/items/')[1]);
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            enabled: boolean;
          };
          const found = serverState.items.find((i) => i.id === id) as MarketplaceItem;
          const updated: MarketplaceItem = { ...found, enabled: parsed.enabled };
          serverState.items = serverState.items.map((i) =>
            i.id === id ? updated : i
          );
          return jsonResponse(updated);
        }

        if (method === 'POST' && url.endsWith('/launch')) {
          const match = url.match(/\/api\/marketplace\/items\/([^/]+)\/launch$/);
          const id = decodeURIComponent(match?.[1] ?? '');
          const found = serverState.items.find((i) => i.id === id) as MarketplaceItem;
          const updated: MarketplaceItem = {
            ...found,
            usage_count: (found.usage_count ?? 0) + 1,
          };
          return jsonResponse({
            ok: true,
            item: updated,
            launch_target: updated.launch_target,
          });
        }

        return jsonResponse({}, 404);
      })
    );

    await act(async () => {
      root.render(<MarketplaceView />);
    });

    // De-fluff checks: no redundant header bar or verbose subtitle
    expect(container.querySelector('header')).toBeNull();
    expect(container.textContent).not.toContain('三家融合技能、插件与跨境电商模板目录');
    expect(
      container.querySelector('[data-testid="marketplace-toolbar"]')
    ).toBeTruthy();

    // All 24 cards rendered initially
    expect(
      container.querySelectorAll('[data-testid^="marketplace-card-"]').length
    ).toBe(24);
    expect(
      container.querySelector('[data-testid="marketplace-tab-all"]')?.textContent
    ).toContain('24');

    // Filter by TapNow source tab -> 5 items
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="marketplace-tab-tapnow"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(
      container.querySelectorAll('[data-testid^="marketplace-card-"]').length
    ).toBe(5);

    // Filter by skill kind -> TapNow skills only (3 items)
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="marketplace-kind-skill"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(
      container.querySelectorAll('[data-testid^="marketplace-card-"]').length
    ).toBe(3);

    // Search narrows to cinema director
    const searchInput = container.querySelector(
      '[data-testid="marketplace-search-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, '四轮电影');
    });
    expect(
      container.querySelectorAll('[data-testid^="marketplace-card-"]').length
    ).toBe(1);
    expect(
      container.querySelector(
        '[data-testid="marketplace-card-tapnow-cinema-director"]'
      )
    ).toBeTruthy();

    // Persisted toggle OFF succeeds via PATCH
    const toggleBtn = container.querySelector(
      '[data-testid="marketplace-toggle-tapnow-cinema-director"]'
    ) as HTMLButtonElement;
    expect(toggleBtn.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      toggleBtn.click();
    });

    expect(toggleBtn.getAttribute('aria-checked')).toBe('false');
    expect(toggleBtn.textContent).toContain('启用');
    expect(
      requests.some(
        (r) =>
          r.method === 'PATCH' &&
          r.url.includes('/api/marketplace/items/tapnow-cinema-director') &&
          r.body === JSON.stringify({ enabled: false })
      )
    ).toBe(true);

    // Persisted toggle ON fails -> rolls back cleanly to false + error notice
    failNextToggle = true;
    await act(async () => {
      toggleBtn.click();
    });
    expect(toggleBtn.getAttribute('aria-checked')).toBe('false');
    expect(spies.setNotice).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error' })
    );
    failNextToggle = false;

    // One-click launch calls POST /launch and routes to Video Director optics-reshoot
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="marketplace-launch-btn-tapnow-cinema-director"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(
      requests.some(
        (r) =>
          r.method === 'POST' &&
          r.url.includes('/api/marketplace/items/tapnow-cinema-director/launch')
      )
    ).toBe(true);
    expect(spies.openVideoDirector).toHaveBeenCalledWith(
      'optics-reshoot',
      'sku-grinder-1'
    );

    // Reset filters and open Detail Drawer for Amazon A+ template
    await act(async () => {
      setInputValue(searchInput, '');
      (
        container.querySelector(
          '[data-testid="marketplace-tab-all"]'
        ) as HTMLButtonElement
      ).click();
      (
        container.querySelector(
          '[data-testid="marketplace-kind-all"]'
        ) as HTMLButtonElement
      ).click();
    });

    await act(async () => {
      (
        container.querySelector(
          '[data-testid="marketplace-detail-btn-ecom-amazon-aplus-kit"]'
        ) as HTMLButtonElement
      ).click();
    });

    const drawer = container.querySelector(
      '[data-testid="marketplace-detail-drawer"]'
    );
    expect(drawer).toBeTruthy();
    expect(drawer?.textContent).toContain('bp_amazon_fast');
    expect(drawer?.textContent).toContain('推荐指令');
    expect(drawer?.textContent).not.toContain('（点击立即唤起助手）');

    // Click suggested prompt inside drawer -> launches Copilot
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="marketplace-drawer-prompt-0"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(spies.openCopilot).toHaveBeenCalledWith({
      prompt: expect.stringContaining('/ecom-amazon-aplus-kit'),
    });
    // Drawer closed after launch
    expect(
      container.querySelector('[data-testid="marketplace-detail-drawer"]')
    ).toBeNull();

    // Reopen drawer and click 创建工作流 -> applies real bp_amazon_fast blueprint
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="marketplace-detail-btn-ecom-amazon-aplus-kit"]'
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        container.querySelector(
          '[data-testid="marketplace-drawer-blueprint"]'
        ) as HTMLButtonElement
      ).click();
    });
    expect(spies.applyWorkflowBlueprint).toHaveBeenCalledWith(
      'sku-grinder-1',
      'bp_amazon_fast',
      'replace',
      false
    );
    expect(spies.openCanvasForSku).toHaveBeenCalledWith('sku-grinder-1');
  });
});
