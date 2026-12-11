// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SmartOpsView } from './SmartOpsView';
import { AssetLibraryView } from './AssetLibraryView';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { RenderTask, ResearchReport, SkuProject } from '../types/workbench';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeSku(patch: Partial<SkuProject> = {}): SkuProject {
  return {
    id: 'sku-1',
    sku_code: 'SKU-GRINDER-01',
    brand_id: 'brand-1',
    product_name: '手摇咖啡磨豆机',
    selling_points: ['航空铝机身', '36档精调'],
    target_lang: 'en',
    source_images: ['/studio-assets/grinder.png'],
    cutout_image_url: '',
    competitor_images: [],
    canvas_json: { nodes: [], edges: [] },
    canvas_revision: 1,
    workflow_version: 1,
    workflow_published_at: null,
    workflow_has_unpublished_changes: false,
    status: 'COMPLETED',
    created_at: '2026-12-10T08:00:00Z',
    ...patch,
  };
}

function makeTask(patch: Partial<RenderTask> = {}): RenderTask {
  return {
    id: 'task-1',
    sku_id: 'sku-1',
    node_id: 'node-task-1',
    slot_index: 0,
    task_type: 'main',
    title: '高点击主图',
    workflow_key: 'wf_relight_main',
    prompt_payload: {
      positive_prompt: 'Studio grinder',
      camera_movement: null,
      safe_area: 'left',
      aspect_ratio: '1:1',
      overlay_copy_title: '手摇咖啡磨豆机',
      overlay_copy_sub: '36档精调',
      seed: 42,
    },
    status: 'COMPLETED',
    output_url: '/media/grinder-main.png',
    qa_score: 9.1,
    qa_feedback: '',
    retry_count: 0,
    updated_at: '2026-12-10T08:10:00Z',
    ...patch,
  };
}

function makeResearchReport(patch: Partial<ResearchReport> = {}): ResearchReport {
  return {
    id: 'rep-1',
    keyword: '便携咖啡磨豆机',
    market: '北美 / Amazon US & Shopify',
    platform: 'Amazon + 1688 源头货源',
    summary: '主打金属质感与多档研磨，差评集中在清理困难与手柄松动。',
    price_band: '$29 - $59',
    visual_trends: ['极简暗调金属微距', '手部研磨动态场景'],
    pain_points: ['粉仓易积粉', '调节刻度模糊'],
    selling_points: ['CNC 航空铝机身', '36 档可量化精调'],
    recommendations: ['主图突出刻度微距', '首帧强化 3 秒出粉动作'],
    links: [
      {
        title: '1688 源头磨豆机工厂',
        url: 'https://example.com/supplier/grinder',
        category: 'supplier',
        reason: 'CNC 一体铝材源头厂',
      },
      {
        title: 'Amazon 热销竞品',
        url: 'https://example.com/competitor/grinder',
        category: 'competitor',
        reason: '月销 4000+',
      },
    ],
    created_at: '2026-12-10T09:00:00Z',
    ...patch,
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let requests: Array<{ url: string; init?: RequestInit }> = [];

const waitForText = async (text: string, attempts = 60) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (container.textContent?.includes(text)) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  throw new Error(
    `Timed out waiting for "${text}". Current text: ${container.textContent?.slice(0, 600)}`
  );
};

const clickSelector = async (selector: string) => {
  const el = container.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  await act(async () => {
    el.click();
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  requests = [];

  useWorkbenchStore.setState({
    activeView: 'smart-ops',
    smartOpsTab: 'ops',
    workspaceSubTab: 'batch',
    assetHubTab: 'research',
    currentWorkspaceId: 'ws-test',
    commerceReleaseTarget: null,
    selectedSkuId: 'sku-1',
    selectedTaskId: null,
    isCopilotOpen: false,
    copilotSeedPrompt: null,
    notice: null,
    brands: [
      {
        id: 'brand-1',
        name: 'Kanso Lab',
        color_palette: { primary: '#111315', accent: '#2563EB', bg: '#F6F7F9' },
        lighting_style: '5200K studio',
        camera_lens: '85mm',
        negative_prompts: '',
        moodboard_urls: [],
      },
    ],
    skus: [
      makeSku({ id: 'sku-1', sku_code: 'SKU-GRINDER-01', product_name: '手摇咖啡磨豆机' }),
      makeSku({
        id: 'sku-2',
        sku_code: 'SKU-BOTTLE-02',
        product_name: '钛合金保温杯',
        target_lang: 'ru',
      }),
    ],
    tasks: [makeTask()],
    assets: [],
    researchReports: [makeResearchReport()],
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });

      if (url.includes('/api/intel/brief')) {
        return jsonResponse({
          generated_at: '2026-12-10T08:00:00Z',
          window_hours: 24,
          workspace_id: 'ws-test',
          throughput: {
            completed: 18,
            failed: 1,
            in_flight: 2,
            pass_rate: 0.947,
            avg_score: 8.75,
          },
          quality: {
            scored: 19,
            below_threshold: 1,
            avg_score: 8.75,
            threshold: 8,
            near_miss: 1,
            top_feedback: [],
          },
          queue: { pending: 3, rendering: 1, stalled: 0, oldest_pending_minutes: 4 },
          release: { frozen: 0, approved: 1, simulated: 0, unknown: 0, rejected: 0, stale_frozen: 0 },
          collection: { running: 0, failed: 0, stalled: 0 },
          data_gaps: { skus_without_source_images: 0, tasks_without_score: 0 },
          suggestions: [],
        });
      }
      if (url.includes('/api/intel/suggestions')) {
        return jsonResponse({ generated_at: '2026-12-10T08:00:00Z', window_hours: 24, items: [] });
      }
      if (url.includes('/api/intel/reports')) {
        return jsonResponse({ items: [] });
      }
      if (url.includes('/api/intel/effect')) {
        return jsonResponse({
          generated_at: '2026-12-10T08:00:00Z',
          window_days: 7,
          threshold: 8,
          totals: {
            applies: 0,
            tasks: 0,
            recovered: 0,
            failed: 0,
            in_flight: 0,
            unknown: 0,
            recovery_rate: null,
          },
          by_rule: {},
          applies: [],
        });
      }
      if (url.includes('/api/intel/readiness')) {
        return jsonResponse({ configured: [], blocked: [], blocked_count: 0, configured_count: 0 });
      }
      if (url.includes('/api/agent/tools')) {
        return jsonResponse({ tools: [] });
      }
      if (url.includes('/api/commerce/sku-costs')) {
        return jsonResponse({ items: [] });
      }
      if (url.includes('/api/skus/sku-1/compliance-audit')) {
        return jsonResponse({
          sku_id: 'sku-1',
          marketplace: 'amazon',
          target_lang: 'en',
          verdict: 'PASS',
          claim_counts: { verified: 2, pending: 0, blocked: 0 },
          checks: [
            {
              id: 'chk-1',
              category: 'claim',
              severity: 'pass',
              title: '核心宣称已验真',
              detail: '2 条卖点均已匹配证据',
            },
          ],
          checked_at: '2026-12-10T09:00:00Z',
        });
      }
      if (url.includes('/api/skus/sku-2/compliance-audit')) {
        return jsonResponse({
          sku_id: 'sku-2',
          marketplace: 'ozon',
          target_lang: 'ru',
          verdict: 'BLOCKED',
          claim_counts: { verified: 0, pending: 1, blocked: 1 },
          checks: [
            {
              id: 'chk-2',
              category: 'claim',
              severity: 'blocked',
              title: '检测到未佐证绝对化宣称',
              detail: '请移除医疗级/第一等违规词',
            },
          ],
          checked_at: '2026-12-10T09:00:00Z',
        });
      }
      if (url.includes('/api/commerce/unit-economics')) {
        return jsonResponse({
          status: 'CALCULATED',
          currency: 'USD',
          total_cost: 25.49,
          contribution: 9.5,
          contribution_rate: 0.2715,
          missing: [],
          assumptions: ['按含税售价与当前填写费率测算'],
        });
      }
      if (url.includes('/api/commerce/restock')) {
        return jsonResponse({
          status: 'CALCULATED',
          velocity: 4,
          days_of_cover: 20,
          target_units: 120,
          suggested_qty: 40,
          urgency: 'P1',
          missing: [],
          assumptions: ['按 30 天日均销量与 14+10 天覆盖目标测算'],
        });
      }
      if (url.includes('/api/commerce/listing')) {
        return jsonResponse({
          items: [],
          count: 0,
          publisher_mode: 'simulated',
          external_execution_allowed: false,
        });
      }
      if (url.includes('/api/commerce/collection-jobs')) {
        return jsonResponse({ items: [], gateway_configured: false, authorized_stores: [] });
      }
      if (url.includes('/api/skus/batch') && init?.method === 'POST') {
        return jsonResponse({ created: 1, skus: [makeSku({ id: 'sku-created-1' })] }, 201);
      }
      if (url.includes('/workflow/blueprint') && init?.method === 'POST') {
        return jsonResponse({
          workflow_name: 'Amazon 高点击精简出图流',
          summary: '1 主图 + 2 场景 + 1 细节',
          createdCount: 4,
        });
      }
      if (url.startsWith('/api/state')) {
        return jsonResponse({
          brands: useWorkbenchStore.getState().brands,
          skus: useWorkbenchStore.getState().skus,
          tasks: useWorkbenchStore.getState().tasks,
          templates: [],
          assets: [],
        });
      }
      return jsonResponse({ ok: true });
    })
  );

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SmartOpsView', () => {
  it('renders all 4 sub-tabs, runs compliance risk radar audits, and jumps to Workspace/Studio', async () => {
    await act(async () => {
      root.render(<SmartOpsView />);
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    await waitForText('跨境平台合规风控雷达');
    await waitForText('待处理建议');

    // No redundant repeated page title/subtitle heading below TopBar
    expect(container.querySelector('h1')).toBeNull();
    expect(container.textContent).not.toContain('简报风控 · 毛利补货 · 上架发布 · 增长技能');
    expect(container.textContent).not.toContain('已通过平台宣称与构图校验');

    expect(container.querySelector('[data-testid="smartops-tab-ops"]')?.textContent).toContain('运营风控');
    expect(container.querySelector('[data-testid="smartops-tab-economics"]')?.textContent).toContain('经营测算');
    expect(container.querySelector('[data-testid="smartops-tab-release"]')?.textContent).toContain('上架发布');
    expect(container.querySelector('[data-testid="smartops-tab-growth-skills"]')?.textContent).toContain('增长技能');
    expect(container.querySelector('[data-testid="smartops-fix-workspace-sku-2"]')?.textContent).toContain('批量任务');

    // Initially unaudited SKUs are counted as pending (2)
    expect(container.querySelector('[data-testid="smartops-compliance-pending"]')?.textContent).toBe(
      '2'
    );

    // Run compliance audit across workspace SKUs
    await clickSelector('[data-testid="smartops-run-compliance-all"]');
    await waitForText('检测到未佐证绝对化宣称');

    expect(requests.some((r) => r.url.includes('/api/skus/sku-1/compliance-audit'))).toBe(true);
    expect(requests.some((r) => r.url.includes('/api/skus/sku-2/compliance-audit'))).toBe(true);
    expect(container.querySelector('[data-testid="smartops-compliance-pass"]')?.textContent).toBe(
      '1'
    );
    expect(container.querySelector('[data-testid="smartops-compliance-blocked"]')?.textContent).toBe(
      '1'
    );

    // Jump to Studio for sku-1 (which has task-1) -> workspace + studio sub-tab
    await clickSelector('[data-testid="smartops-fix-studio-sku-1"]');
    expect(useWorkbenchStore.getState().activeView).toBe('workspace');
    expect(useWorkbenchStore.getState().workspaceSubTab).toBe('studio');
    expect(useWorkbenchStore.getState().selectedTaskId).toBe('task-1');

    // Jump to Workspace for blocked sku-2
    await clickSelector('[data-testid="smartops-fix-workspace-sku-2"]');
    expect(useWorkbenchStore.getState().activeView).toBe('workspace');
    expect(useWorkbenchStore.getState().workspaceSubTab).toBe('batch');
    expect(useWorkbenchStore.getState().selectedSkuId).toBe('sku-2');
  });

  it('supports platform cost presets and exports Unit Economics & Restock results to CSV and JSON', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-export');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const downloads: string[] = [];
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });

    useWorkbenchStore.setState({ smartOpsTab: 'economics' });
    await act(async () => {
      root.render(<SmartOpsView />);
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    await waitForText('贡献毛利测算');

    // Click Amazon US preset
    await clickSelector('[data-testid="commerce-preset-amazon_us"]');
    const currencyInput = container.querySelector<HTMLInputElement>('#commerce-currency');
    const priceInput = container.querySelector<HTMLInputElement>('#commerce-price');
    expect(currencyInput?.value).toBe('USD');
    expect(priceInput?.value).toBe('34.99');

    // Submit Unit Economics calculation
    const submitBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '计算贡献毛利'
    );
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 35));
    });
    await waitForText('健康盈利');
    // De-fluffed economics view omits redundant disclaimers & assumption box
    expect(container.textContent).not.toContain('仅测算草稿，不触发平台改价写入');
    expect(container.textContent).not.toContain('测算口径');
    expect(container.textContent).not.toContain('利润 ROI · 补货决策 · CSV/JSON 导出');

    // Export CSV & JSON
    await clickSelector('[data-testid="commerce-economics-export-csv"]');
    await clickSelector('[data-testid="commerce-economics-export-json"]');
    expect(downloads).toContain('unit-economics-usd.csv');
    expect(downloads).toContain('unit-economics-usd.json');

    // Switch to Restock sub-tab, fill sample, calculate & export CSV/JSON
    await clickSelector('[data-testid="commerce-tab-restock"]');
    await waitForText('库存覆盖与补货测算');
    const sampleBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '填入示例试算'
    );
    await act(async () => {
      sampleBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const calcRestockBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '计算补货建议'
    );
    await act(async () => {
      calcRestockBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 35));
    });
    await waitForText('建议采购量');

    await clickSelector('[data-testid="commerce-restock-export-csv"]');
    await clickSelector('[data-testid="commerce-restock-export-json"]');
    expect(downloads).toContain('restock-plan.csv');
    expect(downloads).toContain('restock-plan.json');

    clickSpy.mockRestore();
  });

  it('auto-activates release tab when commerceReleaseTarget is set and launches Growth Skills', async () => {
    useWorkbenchStore.setState({
      smartOpsTab: 'ops',
      commerceReleaseTarget: { kind: 'listing', id: 'rel-1', workspaceId: 'ws-test' },
    });

    await act(async () => {
      root.render(<SmartOpsView />);
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(useWorkbenchStore.getState().smartOpsTab).toBe('release');
    await waitForText('上架审批');
    expect(container.querySelector('[data-testid="smartops-panel-release"]')).toBeTruthy();

    // Switch to Growth Skills tab
    await clickSelector('[data-testid="smartops-tab-growth-skills"]');
    await waitForText('多平台毛利定价 CFO');
    await waitForText('TikTok 3s 爆款钩子矩阵');
    await waitForText('DE / JP / RU 多语种文案本地化');
    await waitForText('竞品定价带拆解转批量生产');

    // Launch CFO Copilot secondary action
    await clickSelector('[data-testid="smartops-skill-secondary-ecom-profit-roi-cfo"]');
    expect(useWorkbenchStore.getState().isCopilotOpen).toBe(true);
    expect(useWorkbenchStore.getState().copilotSeedPrompt).toContain('/ecom-profit-roi-cfo');

    // Launch Competitor Intel primary action -> routes to Research tab
    await clickSelector('[data-testid="smartops-skill-launch-ecom-competitor-intel-to-batch"]');
    expect(useWorkbenchStore.getState().activeView).toBe('research');
    expect(useWorkbenchStore.getState().assetHubTab).toBe('research');
  });

  it('renders AssetLibraryView (调研与数据) without redundant KPI wall and supports research-to-batch / workflow handoffs', async () => {
    useWorkbenchStore.setState({ activeView: 'research', assetHubTab: 'research' });

    await act(async () => {
      root.render(<AssetLibraryView />);
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    await waitForText('竞品情报');
    // No redundant repeated location title/subtitle heading below TopBar
    expect(container.querySelector('h1')).toBeNull();
    expect(container.querySelector('[aria-label="调研与数据"]')).toBeTruthy();
    expect(container.textContent).not.toContain('资产目录与选品调研');
    expect(container.textContent).not.toContain('自动区分货源图与竞品参考');
    expect(container.querySelector('[data-testid="research-kpi-strip"]')).toBeNull();
    expect(container.querySelector('[data-testid="research-tab-folders"]')?.textContent).toContain('产品目录');
    expect(container.querySelector('[data-testid="research-tab-research"]')?.textContent).toContain('竞品情报');
    expect(container.querySelector('[data-testid="research-tab-library"]')?.textContent).toContain('素材库');
    expect(container.querySelector('[data-testid="research-tab-extractor"]')?.textContent).toContain('链接提图');

    // Research -> 一键转批量任务
    await clickSelector('[data-testid="research-handoff-batch"]');
    expect(requests.some((r) => r.url.includes('/api/skus/batch'))).toBe(true);
    expect(useWorkbenchStore.getState().activeView).toBe('workspace');
    expect(useWorkbenchStore.getState().workspaceSubTab).toBe('batch');

    // Research -> 建工作流 -> workspace + workflow sub-tab
    await clickSelector('[data-testid="research-handoff-workflow"]');
    expect(requests.some((r) => r.url.includes('/workflow/blueprint'))).toBe(true);
    expect(useWorkbenchStore.getState().activeView).toBe('workspace');
    expect(useWorkbenchStore.getState().workspaceSubTab).toBe('workflow');

    // Switch to 素材库 tab and verify top actions are not duplicated in the filter toolbar
    // and that direct_polish assets localize cleanly with SKU workflow handoff
    await act(async () => {
      useWorkbenchStore.setState({
        assets: [
          {
            id: 'asset-polish-1',
            asset_type: 'generated',
            url: '/media/grinder_remove_bg.png',
            label: 'generated',
            tags: ['direct_polish', 'remove_bg', 'SKU-GRINDER-01'],
            created_at: '2026-12-11T10:00:00Z',
          },
        ],
      });
    });
    await clickSelector('[data-testid="research-tab-library"]');
    await waitForText('货源图');
    const buttons = Array.from(container.querySelectorAll('button'));
    const batchButtons = buttons.filter((btn) => btn.textContent?.includes('转批量任务'));
    const workflowButtons = buttons.filter(
      (btn) => btn.textContent?.includes('建工作流') || btn.textContent?.includes('进工作流')
    );
    expect(batchButtons).toHaveLength(1);
    expect(workflowButtons).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="library-handoff-batch"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="library-handoff-workflow"]')).toHaveLength(1);
    expect(container.textContent).toContain('发丝去背 RGBA');
    expect(container.textContent).toContain('直接精修 · 发丝去背');
    expect(container.textContent).toContain('SKU-GRINDER-01');
    expect(container.textContent).not.toContain('direct_polish');
    expect(container.textContent).not.toContain('remove_bg');
    expect(buttons.some((btn) => btn.textContent?.trim() === '工作流')).toBe(true);
  });
});
