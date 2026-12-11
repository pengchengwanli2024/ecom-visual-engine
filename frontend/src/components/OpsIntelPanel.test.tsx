// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpsIntelPanel } from './OpsIntelPanel';
import type { Brief, BriefTrend, Suggestion } from '../api/intel';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const baseBrief: Brief = {
  generated_at: '2026-12-01T08:00:00Z',
  window_hours: 24,
  workspace_id: 'ws-runtime',
  throughput: {
    completed: 42,
    failed: 3,
    in_flight: 2,
    pass_rate: 0.9333,
    avg_score: 8.42,
  },
  quality: {
    scored: 45,
    below_threshold: 3,
    avg_score: 8.12,
    threshold: 8,
    near_miss: 1,
    top_feedback: [{ keyword: '留白', count: 3 }],
  },
  queue: { pending: 5, rendering: 1, stalled: 2, oldest_pending_minutes: 12 },
  release: { frozen: 1, approved: 2, simulated: 0, unknown: 0, rejected: 0, stale_frozen: 1 },
  collection: { running: 1, failed: 0, stalled: 1 },
  data_gaps: { skus_without_source_images: 1, tasks_without_score: 2 },
  suggestions: [],
};

function makeBrief(patch: Partial<Brief> = {}): Brief {
  return { ...baseBrief, ...patch };
}

function makeTrend(overrides: Partial<BriefTrend> = {}): BriefTrend {
  return {
    window_hours: 24,
    completed: { now: 42, previous: 42, delta: 0 },
    failed: { now: 3, previous: 3, delta: 0 },
    pass_rate: { now: 0.9, previous: 0.9, delta: 0 },
    avg_score: { now: 8.4, previous: 8.4, delta: 0 },
    ...overrides,
  };
}

const nearMissSuggestion: Suggestion = {
  id: 'near_miss:sku-1',
  rule: 'near_miss',
  severity: 'high',
  title: 'SKU-1 有 2 个任务差 0.12 分达标',
  detail: '分数落在可救范围，属可救范围，不是质量问题。',
  evidence: { sku_id: 'sku-1', task_ids: ['task-1', 'task-2'] },
  action: { type: 'retry_tasks', params: { task_ids: ['task-1', 'task-2'] } },
  impact: '预计再跑 1 次可回收 2 个成品',
  auto_applicable: true,
};

const manualSuggestion: Suggestion = {
  id: 'missing_source_images:sku-2',
  rule: 'missing_source_images',
  severity: 'medium',
  title: 'SKU-2 没有货源图',
  detail: '没有货源图时几何保真度只能给中性分。',
  evidence: { sku_id: 'sku-2' },
  action: null,
  impact: '补图后同类任务通过率明显提升',
  auto_applicable: false,
};

const lowSuggestion: Suggestion = {
  id: 'stale_frozen_release:release-1',
  rule: 'stale_frozen_release',
  severity: 'low',
  title: '发布申请已冻结 26 小时未审批',
  detail: '需要另一位成员用 review 角色批准。',
  evidence: { release_id: 'release-1' },
  action: null,
  impact: '长期冻结会让快照内容与当前商品信息脱节',
  auto_applicable: false,
};

type FetchResponder = (init?: RequestInit) => Response | Promise<Response>;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let briefResponder: FetchResponder;
let suggestionsResponder: FetchResponder;
let reportsResponder: FetchResponder;
let reportDetailResponder: FetchResponder;
let applyResponder: FetchResponder;
let createReportResponder: FetchResponder;
let effectResponder: FetchResponder;
let readinessResponder: FetchResponder;
let agentToolsResponder: FetchResponder;
let skuCostsResponder: FetchResponder;
let skuCostWriteResponder: FetchResponder;
let exportSkuCostsResponder: FetchResponder;
let importSkuCostsResponder: FetchResponder;
let pushResponder: FetchResponder;
let briefCalls = 0;
let requests: Array<{ url: string; init?: RequestInit }> = [];

function makeSuggestionList(items: Suggestion[] | null): Response {
  return jsonResponse({
    generated_at: baseBrief.generated_at,
    window_hours: 24,
    items,
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  briefCalls = 0;
  requests = [];
  briefResponder = () => jsonResponse(makeBrief());
  suggestionsResponder = () => makeSuggestionList([nearMissSuggestion, manualSuggestion]);
  reportsResponder = () => jsonResponse({ items: [] });
  reportDetailResponder = () =>
    jsonResponse({
      id: 'report-1',
      generated_at: baseBrief.generated_at,
      window_hours: 24,
      markdown: '# 运营日报\n完成 42 个任务',
      summary: '完成 42 个任务',
      payload: {},
    });
  applyResponder = () =>
    jsonResponse({
      ok: true,
      suggestion_id: nearMissSuggestion.id,
      action: { type: 'retry_tasks' },
      result: { retried: ['task-1', 'task-2'], skipped: [] },
      audit_id: 'audit-1',
    });
  effectResponder = () =>
    jsonResponse({
      generated_at: baseBrief.generated_at,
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
  readinessResponder = () =>
    jsonResponse({
      configured: [
        {
          id: 'listing_publish',
          title: '真实上架（Ozon 直连或网关）',
          configured_by: ['LISTING_OZON_CLIENT_ID', 'LISTING_OZON_API_KEY'],
        },
      ],
      blocked: [],
      blocked_count: 0,
      configured_count: 1,
    });
  agentToolsResponder = () =>
    jsonResponse({
      tools: [
        {
          name: 'intel.readiness',
          title: '配置就绪检查',
          description: '检查哪些平台能力已配置、哪些环境变量缺失及解锁效果；只读不改配置。',
          required_role: 'viewer',
          readonly: true,
        },
        {
          name: 'listing.ozon_card',
          title: 'Ozon 商品卡只读核对',
          description: '按 offer_id 只读核对 Ozon 后台商品卡的 product_id、图片数量与包装尺寸/重量。',
          required_role: 'viewer',
          readonly: true,
        },
      ],
    });
  skuCostsResponder = () => jsonResponse({ items: [] });
  skuCostWriteResponder = () =>
    jsonResponse({ detail: 'unexpected_sku_cost_write' }, 500);
  exportSkuCostsResponder = () =>
    new Response('sku_code,currency\n', {
      status: 200,
      headers: { 'Content-Type': 'text/csv' },
    });
  importSkuCostsResponder = () =>
    jsonResponse({ applied: 0, total: 0, rows: [] });
  pushResponder = () =>
    jsonResponse({
      ok: true,
      report_id: 'report-1',
      already_sent: false,
      delivery: { status: 'sent', http_status: 200, delivery_id: 'attempt-1', receipt_id: 'receipt-1' },
    });
  createReportResponder = () =>
    jsonResponse(
      {
        id: 'report-new',
        generated_at: baseBrief.generated_at,
        window_hours: 24,
        markdown: '# 新日报',
        summary: '新日报摘要',
      },
      201
    );

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.includes('/api/intel/suggestions')) {
        if (url.endsWith('/apply')) return applyResponder(init);
        return suggestionsResponder(init);
      }
      if (url.includes('/api/intel/effect')) return effectResponder(init);
      if (url.includes('/api/intel/readiness')) return readinessResponder(init);
      if (url.includes('/api/agent/tools')) return agentToolsResponder(init);
      if (url.includes('/api/commerce/sku-costs/export')) {
        return exportSkuCostsResponder(init);
      }
      if (url.includes('/api/commerce/sku-costs/import')) {
        return importSkuCostsResponder(init);
      }
      if (url.includes('/api/commerce/sku-costs')) {
        if (init?.method === 'PUT' || init?.method === 'DELETE') {
          return skuCostWriteResponder(init);
        }
        return skuCostsResponder(init);
      }
      if (url.includes('/api/intel/brief')) {
        briefCalls += 1;
        return briefResponder(init);
      }
      if (url.includes('/api/intel/reports')) {
        if (url.includes('/push')) return pushResponder(init);
        if (init?.method === 'POST') return createReportResponder(init);
        if (/\/api\/intel\/reports\/[^/?]+$/.test(url)) return reportDetailResponder(init);
        return reportsResponder(init);
      }
      return jsonResponse({ ok: true });
    })
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const waitForText = async (text: string, attempts = 60) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (container.textContent?.includes(text)) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(
    `Timed out waiting for ${text}. Current text: ${container.textContent?.slice(-800)}`
  );
};

const waitForBriefCalls = async (expected: number) => {
  for (let attempt = 0; attempt < 60 && briefCalls < expected; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
};

const clickButton = async (text: string) => {
  const button = Array.from(container.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button: ${text}`);
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
};

const render = async () => {
  await act(async () => {
    root.render(<OpsIntelPanel />);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
};

const metric = (testId: string) =>
  container.querySelector(`[data-testid="${testId}"]`)?.textContent;

function makeSkuCostItem(patch: Record<string, unknown> = {}) {
  return {
    sku_id: 'sku-1',
    sku_code: 'SKU-001',
    product_name: '测试商品',
    cost_profile: null,
    economics: null,
    ...patch,
  };
}

describe('OpsIntelPanel', () => {
  it('renders the four headline metrics after a successful load', async () => {
    suggestionsResponder = () => makeSuggestionList([nearMissSuggestion, manualSuggestion]);
    await render();
    await waitForText('待处理建议');

    expect(container.textContent).toContain('完成数');
    expect(container.textContent).toContain('质检通过率');
    expect(container.textContent).toContain('队列积压');
    expect(container.textContent).toContain('待处理建议');
    expect(metric('intel-metric-completed')).toBe('42');
    expect(metric('intel-metric-pass-rate')).toBe('93.3%');
    expect(metric('intel-metric-queue')).toBe('5');
    expect(metric('intel-metric-suggestions')).toBe('2');
    expect(requests.some((item) => item.url.includes('/api/intel/brief?window_hours=24'))).toBe(
      true
    );
  });

  it('shows — instead of 0 when brief numbers and suggestions are missing', async () => {
    briefResponder = () =>
      jsonResponse(
        makeBrief({
          throughput: {
            completed: null,
            failed: null,
            in_flight: null,
            pass_rate: null,
            avg_score: null,
          },
          queue: { pending: null, rendering: null, stalled: null, oldest_pending_minutes: null },
        })
      );
    suggestionsResponder = () => makeSuggestionList(null);
    await render();
    await waitForText('待处理建议');

    expect(metric('intel-metric-completed')).toBe('—');
    expect(metric('intel-metric-pass-rate')).toBe('—');
    expect(metric('intel-metric-queue')).toBe('—');
    expect(metric('intel-metric-suggestions')).toBe('—');
    expect(container.textContent).not.toContain('今天没有需要处理的事');
  });

  it('renders suggestions grouped by severity with 执行 / 需人工 affordances', async () => {
    suggestionsResponder = () =>
      makeSuggestionList([nearMissSuggestion, manualSuggestion, lowSuggestion]);
    await render();
    await waitForText('待处理建议');

    const severityNodes = Array.from(container.querySelectorAll('[data-severity]'));
    expect(severityNodes.map((node) => node.getAttribute('data-severity'))).toEqual([
      'high',
      'medium',
      'low',
    ]);
    expect(container.textContent).toContain('高优先级');
    expect(container.textContent).toContain('中优先级');
    expect(container.textContent).toContain('低优先级');
    expect(
      container.querySelector('[data-testid="intel-severity-high"]')?.className
    ).toContain('EF4444');
    expect(
      container.querySelector('[data-testid="intel-severity-medium"]')?.className
    ).toContain('F59E0B');
    expect(
      container.querySelector('[data-testid="intel-severity-low"]')?.className
    ).toContain('9CA3AF');

    expect(container.textContent).toContain('SKU-1 有 2 个任务差 0.12 分达标');
    expect(container.textContent).toContain('预计再跑 1 次可回收 2 个成品');
    const executeButtons = Array.from(container.querySelectorAll('button')).filter(
      (button) => button.textContent?.trim() === '执行'
    );
    expect(executeButtons).toHaveLength(1);
    const manualBadges = Array.from(container.querySelectorAll('span')).filter(
      (node) => node.textContent?.trim() === '需人工'
    );
    expect(manualBadges).toHaveLength(2);
  });

  it('applies a whitelisted suggestion then refreshes the brief', async () => {
    await render();
    await waitForText('SKU-1 有 2 个任务差 0.12 分达标');
    expect(briefCalls).toBe(1);

    await clickButton('执行');
    await waitForText('已重试 2 个任务');
    await waitForBriefCalls(2);

    const applyCall = requests.find((item) => item.url.endsWith('/apply'));
    expect(applyCall).toBeTruthy();
    expect(applyCall?.url).toContain('/api/intel/suggestions/');
    expect(applyCall?.init?.method).toBe('POST');
    expect(JSON.parse(String(applyCall?.init?.body))).toEqual({ window_hours: 24 });
    expect(briefCalls).toBe(2);
    expect(container.textContent).toContain('重试任务执行成功');
    expect(container.textContent).toContain('audit-1');
  });

  it('shows the backend detail when applying a suggestion fails', async () => {
    applyResponder = () =>
      jsonResponse({ detail: '任务状态已变更，请刷新后重试' }, 409);
    await render();
    await waitForText('SKU-1 有 2 个任务差 0.12 分达标');

    await clickButton('执行');
    await waitForText('任务状态已变更，请刷新后重试');

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('任务状态已变更，请刷新后重试');
    expect(briefCalls).toBe(1);
  });

  it('shows an error banner with retry when the brief request returns 500', async () => {
    briefResponder = () => jsonResponse({ detail: '简报服务不可用' }, 500);
    await render();
    await waitForText('简报服务不可用');

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('简报服务不可用');
    expect(container.textContent).not.toContain('完成数');

    briefResponder = () => jsonResponse(makeBrief());
    await clickButton('重试');
    await waitForText('完成数');
    expect(metric('intel-metric-completed')).toBe('42');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('expands a report as plain text markdown without extra dependencies', async () => {
    reportsResponder = () =>
      jsonResponse({
        items: [
          {
            id: 'report-1',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: {
              completed: 42,
              failed: 3,
              pass_rate: 0.9333,
              avg_score: 8.42,
              stalled: 2,
              suggestions: 2,
              high: 1,
            },
          },
        ],
      });
    await render();
    await waitForText('完成 42 · 失败 3');

    const toggle = container.querySelector('button[aria-expanded="false"]');
    expect(toggle).toBeTruthy();
    await act(async () => {
      (toggle as HTMLButtonElement).click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await waitForText('# 运营日报');

    const markdown = container.querySelector('[data-testid="intel-report-markdown"]');
    expect(markdown?.textContent).toContain('# 运营日报');
    expect(markdown?.textContent).toContain('完成 42 个任务');
    expect(
      requests.some((item) => /\/api\/intel\/reports\/report-1$/.test(item.url))
    ).toBe(true);
  });

  it('renders the empty state when there is nothing to process', async () => {
    suggestionsResponder = () => makeSuggestionList([]);
    await render();
    await waitForText('今天没有需要处理的事');
    expect(metric('intel-metric-suggestions')).toBe('0');
    expect(container.textContent).toContain('暂无运营日报');
  });

  it('shows the effect empty state when no suggestion has been applied', async () => {
    await render();
    await waitForText('执行效果（近 7 天）');
    await waitForText('暂无执行记录');
    expect(container.querySelector('[data-testid="intel-effect-empty"]')).toBeTruthy();
    expect(metric('intel-effect-tasks')).toBeUndefined();
  });

  it('renders recovered / tasks and per-rule recovery rates', async () => {
    effectResponder = () =>
      jsonResponse({
        generated_at: baseBrief.generated_at,
        window_days: 7,
        threshold: 8,
        totals: {
          applies: 6,
          tasks: 13,
          recovered: 7,
          failed: 3,
          in_flight: 2,
          unknown: 1,
          recovery_rate: 0.7,
        },
        by_rule: {
          near_miss: {
            applies: 2,
            tasks: 6,
            recovered: 4,
            failed: 1,
            in_flight: 1,
            unknown: 0,
            recovery_rate: 0.8,
          },
          retry_failed: {
            applies: 1,
            tasks: 4,
            recovered: 2,
            failed: 1,
            in_flight: 1,
            unknown: 0,
            recovery_rate: 0.6667,
          },
          collection_retry: {
            applies: 3,
            tasks: 3,
            recovered: 1,
            failed: 1,
            in_flight: 0,
            unknown: 1,
            recovery_rate: 0.5,
          },
        },
        applies: [],
      });
    await render();
    await waitForText('执行效果（近 7 天）');
    await waitForText('近失重试');

    expect(metric('intel-effect-tasks')).toBe('13');
    expect(metric('intel-effect-recovered')).toBe('7');
    expect(metric('intel-effect-rate')).toBe('70.0%');
    const nearMiss = container.querySelector('[data-testid="intel-effect-rule-near_miss"]');
    expect(nearMiss?.textContent).toContain('近失重试');
    expect(nearMiss?.textContent).toContain('执行 2 次');
    expect(nearMiss?.textContent).toContain('回收率 80.0%');
    const retryFailed = container.querySelector(
      '[data-testid="intel-effect-rule-retry_failed"]'
    );
    expect(retryFailed?.textContent).toContain('失败重试');
    expect(retryFailed?.textContent).toContain('回收率 66.7%');
    const collection = container.querySelector('[data-testid="intel-effect-rule-collection_retry"]');
    expect(collection?.textContent).toContain('采集重试');
    expect(collection?.textContent).toContain('恢复 1 · 失败 1 · 未确认 1 · 进行中 0');
  });

  it('shows — for a missing recovery_rate instead of 0', async () => {
    effectResponder = () =>
      jsonResponse({
        generated_at: baseBrief.generated_at,
        window_days: 7,
        threshold: 8,
        totals: {
          applies: 1,
          tasks: 3,
          recovered: 0,
          failed: 0,
          in_flight: 3,
          unknown: 0,
          recovery_rate: null,
        },
        by_rule: {
          near_miss: {
            applies: 1,
            tasks: 3,
            recovered: 0,
            failed: 0,
            in_flight: 3,
            unknown: 0,
            recovery_rate: null,
          },
        },
        applies: [],
      });
    await render();
    await waitForText('近失重试');

    expect(metric('intel-effect-rate')).toBe('—');
    expect(
      container.querySelector('[data-testid="intel-effect-rule-near_miss"]')?.textContent
    ).toContain('回收率 —');
    expect(metric('intel-effect-recovered')).toBe('0');
  });

  it('pushes a report and only marks that row as sent', async () => {
    reportsResponder = () =>
      jsonResponse({
        items: [
          {
            id: 'report-1',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '第一份日报',
          },
          {
            id: 'report-2',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '第二份日报',
          },
        ],
      });
    await render();
    await waitForText('第一份日报');

    await clickButton('推送');
    await waitForText('已送达');

    const pushCall = requests.find((item) => item.url.includes('/push'));
    expect(pushCall).toBeTruthy();
    expect(pushCall?.url).toContain('/api/intel/reports/report-1/push');
    expect(pushCall?.init?.method).toBe('POST');
    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-1"]')?.textContent
    ).toContain('已送达');
    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-2"]')
    ).toBeNull();
    expect(briefCalls).toBe(1);
  });

  it.each([
    ['intel_digest_webhook_not_configured', '未配置推送渠道'],
    ['intel_digest_store_not_authorized', '日报中的店铺已不在当前授权范围，请重新生成日报'],
    ['intel_digest_store_unverified', '无法核对历史日报中的店铺来源，请重新生成日报'],
    ['intel_digest_delivery_paused', '日报推送已暂停'],
  ])('explains why the digest was skipped (%s)', async (reason, expectedMessage) => {
    reportsResponder = () =>
      jsonResponse({
        items: [
          {
            id: 'report-1',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '第一份日报',
          },
        ],
      });
    pushResponder = () =>
      jsonResponse({
        ok: false,
        report_id: 'report-1',
        already_sent: false,
        delivery: { status: 'skipped', reason },
      });
    await render();
    await waitForText('第一份日报');

    await clickButton('推送');
    await waitForText(expectedMessage);

    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-1"]')?.textContent
    ).toContain(expectedMessage);
  });

  it('keeps the restored report receipt visible while disabling delivery', async () => {
    reportsResponder = () => jsonResponse({
      items: [{
        id: 'report-1',
        generated_at: baseBrief.generated_at,
        window_hours: 24,
        created_by: '运营主管',
        summary: '恢复的日报',
        restore_held_at: '2026-12-09T02:00:00Z',
        already_sent: true,
        delivery: { status: 'sent', delivery_id: 'old', receipt_id: 'history-101' },
      }],
    });
    await render();
    await waitForText('恢复的日报已停发，请重新生成日报');
    expect(container.textContent).toContain('回执 history-101');
    expect(container.querySelector<HTMLButtonElement>('[aria-label="推送日报 report-1"]')?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="intel-force-resend-report-1"]')).toBeNull();
  });

  it('shows the delivery failure reason and http status', async () => {
    reportsResponder = () =>
      jsonResponse({
        items: [
          {
            id: 'report-1',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '第一份日报',
          },
        ],
      });
    pushResponder = () =>
      jsonResponse({
        ok: false,
        report_id: 'report-1',
        already_sent: false,
        delivery: {
          status: 'failed',
          reason: 'http_error',
          http_status: 502,
          detail: 'bad gateway',
        },
      });
    await render();
    await waitForText('第一份日报');

    await clickButton('推送');
    await waitForText('推送失败：http_error · HTTP 502');

    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-1"]')?.textContent
    ).toContain('http_error · HTTP 502');
  });

  it('shows the push error and keeps the panel usable when the push endpoint fails', async () => {
    reportsResponder = () =>
      jsonResponse({
        items: [
          {
            id: 'report-1',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '第一份日报',
          },
        ],
      });
    pushResponder = () => jsonResponse({ detail: '推送服务不可用' }, 500);
    await render();
    await waitForText('第一份日报');

    await clickButton('推送');
    await waitForText('暂时无法确认送达，请刷新日报 · 推送服务不可用');

    expect(metric('intel-metric-completed')).toBe('42');
    expect(container.textContent).toContain('待处理建议');
    expect(container.textContent).toContain('第一份日报');
  });

  it('shows a green ▲ with the signed delta when completed tasks rise', async () => {
    briefResponder = () =>
      jsonResponse(
        makeBrief({
          trend: makeTrend({
            completed: { now: 45, previous: 42, delta: 3 },
            failed: { now: 1, previous: 3, delta: -2 },
          }),
        })
      );
    await render();
    await waitForText('较前 24 小时');

    const completedTrend = container.querySelector(
      '[data-testid="intel-trend-completed"]'
    );
    expect(completedTrend?.textContent).toContain('▲ +3');
    expect(completedTrend?.className).toContain('86EFAC');
    const failedTrend = container.querySelector('[data-testid="intel-trend-failed"]');
    expect(failedTrend?.textContent).toContain('▼ -2');
    expect(failedTrend?.className).toContain('86EFAC');
  });

  it('shows a red ▲ when failed tasks rise', async () => {
    briefResponder = () =>
      jsonResponse(
        makeBrief({
          trend: makeTrend({
            completed: { now: 40, previous: 45, delta: -5 },
            failed: { now: 5, previous: 3, delta: 2 },
          }),
        })
      );
    await render();
    await waitForText('较前 24 小时');

    const failedTrend = container.querySelector('[data-testid="intel-trend-failed"]');
    expect(failedTrend?.textContent).toContain('▲ +2');
    expect(failedTrend?.className).toContain('FCA5A5');
    const completedTrend = container.querySelector(
      '[data-testid="intel-trend-completed"]'
    );
    expect(completedTrend?.textContent).toContain('▼ -5');
    expect(completedTrend?.className).toContain('FCA5A5');
  });

  it('shows — instead of +0 when a delta has no comparable previous window', async () => {
    briefResponder = () =>
      jsonResponse(
        makeBrief({
          trend: makeTrend({
            completed: { now: 42, previous: null, delta: null },
            pass_rate: { now: 0.9333, previous: null, delta: null },
            avg_score: { now: 8.4, previous: null, delta: null },
          }),
        })
      );
    await render();
    await waitForText('较前 24 小时');

    expect(
      container.querySelector('[data-testid="intel-trend-completed"]')?.textContent
    ).toBe('—');
    expect(
      container.querySelector('[data-testid="intel-trend-pass_rate"]')?.textContent
    ).toBe('—');
    expect(
      container.querySelector('[data-testid="intel-trend-avg_score"]')?.textContent
    ).toBe('—');
    expect(container.textContent).not.toContain('+0');
  });

  it('renders the cards normally when an older brief has no trend field', async () => {
    briefResponder = () => jsonResponse(makeBrief());
    await render();
    await waitForText('待处理建议');

    expect(metric('intel-metric-completed')).toBe('42');
    expect(metric('intel-metric-pass-rate')).toBe('93.3%');
    expect(
      container.querySelector('[data-testid="intel-trend-completed"]')?.textContent
    ).toBe('—');
    expect(
      container.querySelector('[data-testid="intel-trend-failed"]')?.textContent
    ).toBe('—');
  });

  it('forces a resend only after confirmation and marks that row as resent', async () => {
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmSpy);
    reportsResponder = () =>
      jsonResponse({
        items: [
          {
            id: 'report-1',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '第一份日报',
          },
          {
            id: 'report-2',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '第二份日报',
          },
        ],
      });
    let pushCount = 0;
    pushResponder = () => {
      pushCount += 1;
      if (pushCount === 1) {
        return jsonResponse({
          ok: true,
          report_id: 'report-1',
          already_sent: true,
          delivery: { status: 'sent', http_status: 200, delivery_id: 'attempt-1', receipt_id: 'receipt-1' },
        });
      }
      return jsonResponse({
        ok: true,
        report_id: 'report-1',
        already_sent: false,
        delivery: { status: 'sent', http_status: 200, delivery_id: 'attempt-1', receipt_id: 'receipt-1' },
      });
    };
    await render();
    await waitForText('第一份日报');

    await clickButton('推送');
    await waitForText('已送达');

    const forceButton = container.querySelector(
      '[data-testid="intel-force-resend-report-1"]'
    ) as HTMLButtonElement | null;
    expect(forceButton).toBeTruthy();
    await act(async () => {
      forceButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await waitForText('已重新送达');

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    const pushCalls = requests.filter((item) => item.url.includes('/push'));
    expect(pushCalls).toHaveLength(2);
    expect(pushCalls[1]?.url).toContain('force=true');
    expect(JSON.parse(String(pushCalls[1]?.init?.body))).toEqual({ expected_delivery_id: 'attempt-1' });
    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-1"]')?.textContent
    ).toContain('已重新送达');
    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-2"]')
    ).toBeNull();
  });

  it('offers force resend for a report the list already marks as sent', async () => {
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmSpy);
    reportsResponder = () =>
      jsonResponse({
        items: [
          {
            id: 'report-sent',
            generated_at: baseBrief.generated_at,
            window_hours: 24,
            created_by: '运营主管',
            summary: '历史日报',
            delivery: { status: 'sent', http_status: 200, delivery_id: 'attempt-1', receipt_id: 'receipt-1' },
            already_sent: true,
          },
        ],
      });
    await render();
    await waitForText('历史日报');

    const forceButton = container.querySelector(
      '[data-testid="intel-force-resend-report-sent"]'
    ) as HTMLButtonElement | null;
    expect(forceButton).toBeTruthy();
    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-sent"]')?.textContent
    ).toBe('已送达');

    await act(async () => {
      forceButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await waitForText('已重新送达');

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    const pushCall = requests.find((item) => item.url.includes('/push'));
    expect(pushCall?.url).toContain('/api/intel/reports/report-sent/push');
    expect(pushCall?.url).toContain('force=true');
    expect(
      container.querySelector('[data-testid="intel-push-feedback-report-sent"]')?.textContent
    ).toContain('已重新送达');
  });

  it('blocks resending a stored delivery with an uncertain result', async () => {
    reportsResponder = () => jsonResponse({
      items: [{
        id: 'report-unknown',
        generated_at: baseBrief.generated_at,
        window_hours: 24,
        created_by: '运营主管',
        summary: '待核日报',
        delivery: { status: 'unknown', reason: 'delivery_interrupted', delivery_id: 'attempt-1' },
      }],
    });
    await render();
    await waitForText('送达待核实 · 投递中断且未保存回执');
    expect(container.querySelector<HTMLButtonElement>('[aria-label="推送日报 report-unknown"]')?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="intel-force-resend-report-unknown"]')).toBeNull();
  });

  it('renders a readable sentence for a collection retry result', async () => {
    suggestionsResponder = () =>
      makeSuggestionList([
        {
          id: 'collection_stalled:job_1',
          rule: 'collection_stalled',
          severity: 'medium',
          title: '采集任务 job_1 的租约已过期',
          detail: '重试会重新向数据网关发起一次只读请求，请确认后点击执行。',
          evidence: { job_id: 'job_1' },
          action: { type: 'retry_collection', params: { job_id: 'job_1' } },
          impact: '不处理会挡住后续销售/库存快照',
          auto_applicable: true,
        },
      ]);
    applyResponder = () =>
      jsonResponse({
        ok: true,
        suggestion_id: 'collection_stalled:job_1',
        action: { type: 'retry_collection' },
        result: { job_id: 'job_1', enqueued: true },
        audit_id: 'audit-2',
      });
    await render();
    await waitForText('采集任务 job_1 的租约已过期');
    await clickButton('执行');
    await waitForText('已重新入队采集任务');
  });

  it('shows the blocked configuration bar and reveals env names on expand', async () => {
    readinessResponder = () =>
      jsonResponse({
        configured: [],
        blocked: [
          {
            id: 'listing_publish',
            title: '真实上架（Ozon 直连或网关）',
            env: ['LISTING_OZON_CLIENT_ID', 'LISTING_OZON_API_KEY'],
            effect: '上架停在本地模拟（SIMULATED），不会产生任何真实平台回执',
            blocked_effect: '第 3 项交付目标无法闭环',
            unlocks: '提交会拿到平台真实回执',
          },
          {
            id: 'digest_delivery',
            title: '日报推送',
            env: ['INTEL_DIGEST_WEBHOOK'],
            effect: '日报只落库，投递结果是 skipped',
            blocked_effect: '无人值守闭环缺最后一跳',
            unlocks: '每天自动推送',
          },
          {
            id: 'commerce_data',
            title: '经营数据（销售 / 库存快照）',
            env: ['COMMERCE_DATA_GATEWAY_URL', 'COMMERCE_DATA_GATEWAY_TOKEN'],
            effect: '经营域只有「未接入」提示，库存建议无法产生',
            blocked_effect: '经营智能停在占位',
            unlocks: '采集真实快照后产生经营建议',
          },
        ],
        blocked_count: 3,
        configured_count: 0,
      });
    await render();
    await waitForText('待配置 3 项');
    expect(container.textContent).toContain('真实上架');
    expect(container.textContent).not.toContain('Ozon 直连或网关');
    expect(container.textContent).not.toContain('LISTING_OZON_CLIENT_ID');

    const toggle = container.querySelector(
      '[data-testid="intel-readiness-toggle"]'
    ) as HTMLButtonElement | null;
    expect(toggle).toBeTruthy();
    await act(async () => {
      toggle?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await waitForText('LISTING_OZON_CLIENT_ID');
    expect(container.textContent).toContain('INTEL_DIGEST_WEBHOOK');
    expect(container.textContent).toContain(
      '现在的影响：上架停在本地模拟（SIMULATED），不会产生任何真实平台回执'
    );
  });

  it('shows an all-clear line when no capability is blocked', async () => {
    await render();
    await waitForText('全部能力已配置');
    expect(container.textContent).not.toContain('待配置');
    expect(container.querySelector('[data-testid="intel-readiness-ok"]')).toBeTruthy();
  });

  it('renders net revenue and stock counts when commerce data is READY', async () => {
    briefResponder = () =>
      jsonResponse(
        makeBrief({
          commerce: {
            status: 'READY',
            missing: [],
            stale: false,
            currency: 'RUB',
            totals: {
              gross_revenue: '15000.00',
              refunds: '500.00',
              net_revenue: '14500.00',
              units: 120,
              orders: 80,
            },
            out_of_stock: 2,
            low_cover: 3,
            incomplete: 1,
            healthy: 40,
          },
        })
      );
    await render();
    await waitForText('净销售');

    const netRevenue = container.querySelector(
      '[data-testid="intel-commerce-net-revenue"]'
    );
    expect(netRevenue?.textContent).toContain('14500.00');
    expect(netRevenue?.textContent).toContain('RUB');
    expect(metric('intel-commerce-out-of-stock')).toBe('2');
    expect(metric('intel-commerce-low-cover')).toBe('3');
    expect(metric('intel-commerce-incomplete')).toBe('1');
  });

  it('explains missing commerce snapshots with readable labels', async () => {
    briefResponder = () =>
      jsonResponse(
        makeBrief({
          commerce: {
            status: 'HOLD',
            missing: ['sales_snapshot', 'inventory_snapshot'],
            stale: false,
            currency: null,
            totals: null,
            out_of_stock: 0,
            low_cover: 0,
            incomplete: 0,
            healthy: 0,
          },
        })
      );
    await render();
    await waitForText('经营数据未接入');

    expect(container.textContent).toContain('销售快照');
    expect(container.textContent).toContain('库存快照');
    expect(container.querySelector('[data-testid="intel-commerce-net-revenue"]')).toBeNull();
  });

  it('does not render the commerce card when the brief has no commerce data', async () => {
    briefResponder = () => jsonResponse(makeBrief({ commerce: null }));
    await render();
    await waitForText('待处理建议');

    expect(container.querySelector('[data-testid="intel-commerce-card"]')).toBeNull();
    expect(container.textContent).not.toContain('经营数据未接入');
    expect(container.textContent).not.toContain('净销售');
  });

  it('shows 未填 and — for a SKU without a cost profile', async () => {
    skuCostsResponder = () => jsonResponse({ items: [makeSkuCostItem()] });
    await render();
    await waitForText('SKU-001');

    expect(metric('intel-cost-status-sku-1')).toBe('未填');
    expect(metric('intel-cost-rate-sku-1')).toBe('—');
    expect(metric('intel-cost-price-sku-1')).toBe('—');
  });

  it('renders calculated contribution rates with colour by margin', async () => {
    skuCostsResponder = () =>
      jsonResponse({
        items: [
          makeSkuCostItem({
            sku_id: 'sku-green',
            sku_code: 'SKU-G',
            cost_profile: { currency: 'EUR', price: 100 },
            economics: {
              status: 'CALCULATED',
              currency: 'EUR',
              price: 100,
              contribution_rate: 0.2916,
            },
          }),
          makeSkuCostItem({
            sku_id: 'sku-yellow',
            sku_code: 'SKU-Y',
            economics: {
              status: 'CALCULATED',
              currency: 'EUR',
              price: 100,
              contribution_rate: 0.1,
            },
          }),
          makeSkuCostItem({
            sku_id: 'sku-red',
            sku_code: 'SKU-R',
            economics: {
              status: 'CALCULATED',
              currency: 'EUR',
              price: 100,
              contribution_rate: -0.05,
            },
          }),
        ],
      });
    await render();
    await waitForText('SKU-G');

    const green = container.querySelector('[data-testid="intel-cost-rate-sku-green"]');
    expect(green?.textContent).toBe('29.2%');
    expect(green?.className).toContain('86EFAC');
    const yellow = container.querySelector('[data-testid="intel-cost-rate-sku-yellow"]');
    expect(yellow?.textContent).toBe('10.0%');
    expect(yellow?.className).toContain('FCD34D');
    const red = container.querySelector('[data-testid="intel-cost-rate-sku-red"]');
    expect(red?.textContent).toBe('-5.0%');
    expect(red?.className).toContain('FCA5A5');
    expect(metric('intel-cost-price-sku-green')).toBe('100 EUR');
  });

  it('lists missing fields on a HOLD sku cost row', async () => {
    skuCostsResponder = () =>
      jsonResponse({
        items: [
          makeSkuCostItem({
            cost_profile: { price: 29.9 },
            economics: { status: 'HOLD', missing: ['purchase_cost', 'packaging'] },
          }),
        ],
      });
    await render();
    await waitForText('SKU-001');

    expect(metric('intel-cost-status-sku-1')).toBe('缺参数');
    expect(metric('intel-cost-rate-sku-1')).toBe('—');
    expect(container.textContent).toContain('缺少：采购成本、包装成本');
  });

  it('saves the inline cost form and refreshes the row', async () => {
    skuCostsResponder = () => jsonResponse({ items: [makeSkuCostItem()] });
    skuCostWriteResponder = () =>
      jsonResponse({
        sku_id: 'sku-1',
        sku_code: 'SKU-001',
        product_name: '测试商品',
        cost_profile: { currency: 'EUR', price: 100, purchase_cost: 40 },
        economics: {
          status: 'CALCULATED',
          currency: 'EUR',
          price: 100,
          total_cost: 40,
          contribution: 60,
          contribution_rate: 0.6,
        },
      });
    await render();
    await waitForText('SKU-001');

    const row = container.querySelector(
      '[data-testid="intel-cost-row-sku-1"]'
    ) as HTMLElement | null;
    expect(row).toBeTruthy();
    await act(async () => {
      row?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const setInput = (label: string, value: string) => {
      const input = container.querySelector<HTMLInputElement>(
        `input[aria-label="${label}"]`
      );
      if (!input) throw new Error(`missing input ${label}`);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        value
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      setInput('售价', '100');
      setInput('采购成本', '40');
      const currency = container.querySelector<HTMLSelectElement>(
        'select[aria-label="币种"]'
      );
      if (currency) {
        currency.value = 'EUR';
        currency.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await clickButton('保存成本');
    await waitForText('60.0%');

    const putCall = requests.find((item) => item.init?.method === 'PUT');
    expect(putCall).toBeTruthy();
    expect(putCall?.url).toBe('/api/commerce/sku-costs/sku-1');
    expect(JSON.parse(String(putCall?.init?.body))).toEqual({
      currency: 'EUR',
      price: 100,
      purchase_cost: 40,
    });
    expect(metric('intel-cost-status-sku-1')).toBe('已测算');
    expect(metric('intel-cost-price-sku-1')).toBe('100 EUR');
  });

  it('shows the backend detail when saving a cost profile is rejected', async () => {
    skuCostsResponder = () => jsonResponse({ items: [makeSkuCostItem()] });
    skuCostWriteResponder = () =>
      jsonResponse({ detail: 'sku_cost_invalid: invalid_price' }, 400);
    await render();
    await waitForText('SKU-001');

    const row = container.querySelector(
      '[data-testid="intel-cost-row-sku-1"]'
    ) as HTMLElement | null;
    await act(async () => {
      row?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await clickButton('保存成本');
    await waitForText('sku_cost_invalid: invalid_price');

    const alert = container.querySelector('[data-testid="intel-cost-save-error"]');
    expect(alert?.textContent).toContain('sku_cost_invalid: invalid_price');
  });

  it('downloads the CSV export as sku-costs.csv with credentials', async () => {
    skuCostsResponder = () => jsonResponse({ items: [makeSkuCostItem()] });
    exportSkuCostsResponder = () =>
      new Response('sku_code,currency\nSKU-001,EUR\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv' },
      });
    const createObjectURL = vi.fn(() => 'blob:mock-csv');
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      configurable: true,
    });
    const anchorInfo = { href: '', download: '' };
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        anchorInfo.href = this.href;
        anchorInfo.download = this.download;
      });

    await render();
    await waitForText('SKU-001');
    await clickButton('导出 CSV');
    for (let attempt = 0; attempt < 40 && !anchorInfo.download; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }

    const exportCall = requests.find((item) =>
      item.url.includes('/api/commerce/sku-costs/export')
    );
    expect(exportCall).toBeTruthy();
    expect(exportCall?.init?.credentials).toBe('include');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(anchorInfo.download).toBe('sku-costs.csv');
    clickSpy.mockRestore();
  });

  it('imports a CSV and shows applied, unchanged and all failed rows', async () => {
    skuCostsResponder = () => jsonResponse({ items: [makeSkuCostItem()] });
    importSkuCostsResponder = () =>
      jsonResponse({
        applied: 1,
        skipped: 1,
        total: 6,
        rows: [
          { line: 2, sku_code: 'SKU-001', ok: true, error: null },
          { line: 3, sku_code: 'SKU-002', ok: false, error: 'sku_not_found' },
          { line: 4, sku_code: 'SKU-003', ok: false, error: 'invalid_price' },
          { line: 5, sku_code: 'SKU-004', ok: true, error: null },
          { line: 6, sku_code: 'SKU-005', ok: false, error: 'csv_duplicate_sku' },
          { line: 7, sku_code: 'SKU-006', ok: false, error: 'sku_code_ambiguous' },
        ],
      });
    await render();
    await waitForText('SKU-001');

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File(['sku_code,price\nSKU-001,10'], 'costs.csv', {
      type: 'text/csv',
    });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    await waitForText('已应用 1 / 共 6 行，1 行无变更');
    expect(container.textContent).toContain('第 3 行 SKU-002 · 当前工作区找不到该 SKU');
    expect(container.textContent).toContain('第 4 行 SKU-003 · 售价格式或数值不符合要求');
    expect(container.textContent).toContain('第 7 行 SKU-006 · 当前工作区有多个同编号 SKU');
    expect(container.textContent).not.toContain('第 5 行');

    const importCall = requests.find((item) =>
      item.url.includes('/api/commerce/sku-costs/import')
    );
    expect(importCall?.init?.method).toBe('POST');
    expect(JSON.parse(String(importCall?.init?.body))).toEqual({
      csv: 'sku_code,price\nSKU-001,10',
    });
  });

  it('shows the backend detail when a CSV import is rejected', async () => {
    skuCostsResponder = () => jsonResponse({ items: [makeSkuCostItem()] });
    importSkuCostsResponder = () =>
      jsonResponse({ detail: 'csv_unknown_columns: foo,bar' }, 400);
    await render();
    await waitForText('SKU-001');

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['sku_code,foo\nSKU-001,1'], 'costs.csv', {
      type: 'text/csv',
    });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    await waitForText('csv_unknown_columns: foo,bar');
    const banner = container.querySelector('[data-testid="intel-cost-file-error"]');
    expect(banner?.textContent).toContain('csv_unknown_columns: foo,bar');
  });

  it('disables the CSV buttons while an import is in flight', async () => {
    let resolveImport: (response: Response) => void = () => {};
    importSkuCostsResponder = () =>
      new Promise<Response>((resolve) => {
        resolveImport = resolve;
      });
    await render();
    await waitForText('成本档案');

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['sku_code,price\nSKU-001,10'], 'costs.csv', {
      type: 'text/csv',
    });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const exportButton = container.querySelector(
      '[data-testid="intel-cost-export"]'
    ) as HTMLButtonElement | null;
    const importButton = container.querySelector(
      '[data-testid="intel-cost-import"]'
    ) as HTMLButtonElement | null;
    expect(exportButton?.disabled).toBe(true);
    expect(importButton?.disabled).toBe(true);

    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (requests.some((item) => item.url.includes('/sku-costs/import'))) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    await act(async () => {
      resolveImport(jsonResponse({ applied: 1, total: 1, rows: [] }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(importButton?.disabled).toBe(false);
  });

  it('shows the MCP/Agent readonly tool catalog and expands tool details on click', async () => {
    await render();
    await waitForText('2 个只读工具');

    expect(container.querySelector('[data-testid="intel-mcp-tools-list"]')).toBeNull();
    const toggle = container.querySelector('[data-testid="intel-mcp-tools-toggle"]') as HTMLButtonElement | null;
    expect(toggle).toBeTruthy();
    expect(toggle?.textContent).toContain('POST /api/mcp');

    await act(async () => {
      toggle?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const list = container.querySelector('[data-testid="intel-mcp-tools-list"]');
    expect(list?.textContent).toContain('intel.readiness');
    expect(list?.textContent).toContain('listing.ozon_card');
    expect(list?.textContent).toContain('只读');
  });

  it('degrades gracefully when the agent tool catalog endpoint fails', async () => {
    agentToolsResponder = () => jsonResponse({ detail: 'catalog_unavailable' }, 503);
    await render();
    await waitForText('待处理建议');

    const errorBar = container.querySelector('[data-testid="intel-mcp-tools-error"]');
    expect(errorBar?.textContent).toContain('MCP / Agent 工具目录加载失败');
  });

  it('shows the expired_approved risk chip count from brief.release', async () => {
    const expiredBrief = makeBrief();
    expiredBrief.release.expired_approved = 3;
    briefResponder = () => jsonResponse(expiredBrief);
    await render();
    await waitForText('批准已过期');

    expect(container.textContent).toContain('批准已过期3');
  });

  it('condenses verbose commerce_not_connected suggestion detail into a crisp single line', async () => {
    suggestionsResponder = () =>
      makeSuggestionList([
        {
          id: 'commerce_not_connected',
          rule: 'commerce_not_connected',
          severity: 'low',
          title: '经营数据未接入',
          detail:
            '尚未取得授权店铺的销售/库存快照（缺 sales_snapshot、inventory_snapshot），因此无法给出库存与覆盖天数建议。在「经营测算 / 采集」里发起一次采集后这里会出现库存建议。',
          evidence: { missing: ['sales_snapshot', 'inventory_snapshot'] },
          action: null,
          impact: '没有快照就不要猜库存',
          auto_applicable: false,
        },
      ]);
    await render();
    await waitForText('缺少店铺销售/库存快照');
    expect(container.textContent).not.toContain('因此无法给出库存与覆盖天数建议');
  });
});
