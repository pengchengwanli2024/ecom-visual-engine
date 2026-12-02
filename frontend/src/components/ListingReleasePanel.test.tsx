// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListingReleasePanel } from './ListingReleasePanel';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { ListingRelease } from '../api/client';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeRelease(patch: Partial<ListingRelease> = {}): ListingRelease {
  const now = '2026-12-02T08:00:00Z';
  return {
    id: 'release-unknown',
    workspace_id: 'ws-runtime',
    platform: 'ozon',
    store_ref: 'primary-store',
    market: 'RU',
    status: 'UNKNOWN',
    frozen: { sku: 'SKU-001', title: '测试商品', offer_id: 'SKU-001' },
    preview_sha256: 'a'.repeat(64),
    freeze_key: 'freeze:1',
    created_by: 'user-creator',
    note: '',
    attempts: 1,
    approved_by: null,
    approved_at: null,
    approval_expires_at: null,
    rejection_reason: '',
    external_ref: '',
    result: {},
    created_at: now,
    updated_at: now,
    external_submission: false,
    marketplace_writes: false,
    ...patch,
  };
}

type FetchResponder = (init?: RequestInit) => Response | Promise<Response>;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let listingItems: ListingRelease[];
let resolveResponder: FetchResponder;
let requests: Array<{ url: string; init?: RequestInit }> = [];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  requests = [];
  listingItems = [makeRelease()];
  resolveResponder = () =>
    jsonResponse(
      makeRelease({ status: 'CONFIRMED', external_ref: 'OZON-123', approved_by: 'user-reviewer' })
    );

  useWorkbenchStore.setState({
    skus: [],
    currentUser: {
      id: 'user-reviewer',
      email: 'reviewer@runtime.local',
      name: '复核员',
      role: 'reviewer',
      title: '复核',
      avatar_color: '#E5A93C',
      status: 'active',
      created_at: '2026-12-02T08:00:00Z',
    },
    notice: null,
  });

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.includes('/resolve') && init?.method === 'POST') {
        const response = await resolveResponder(init);
        if (response.ok) {
          listingItems = [makeRelease({ status: 'CONFIRMED', external_ref: 'OZON-123' })];
        }
        return response;
      }
      if (url.includes('/api/commerce/listing')) {
        return jsonResponse({
          items: listingItems,
          count: listingItems.length,
          publisher_mode: 'simulated',
          external_execution_allowed: false,
        });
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

const clickButton = async (text: string) => {
  const button = Array.from(container.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button: ${text}`);
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
};

const render = async () => {
  await act(async () => {
    root.render(<ListingReleasePanel />);
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
};

const setInput = (label: string, value: string) => {
  const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`
  );
  if (!input) throw new Error(`missing field ${label}`);
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

const resolveSubmitButton = () =>
  Array.from(container.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === '提交核对结果'
  ) as HTMLButtonElement | undefined;

describe('ListingReleasePanel resolve UNKNOWN', () => {
  it('offers 记录核对结果 only for UNKNOWN releases', async () => {
    await render();
    await waitForText('结果未知，仅可复核');
    expect(container.textContent).toContain('记录核对结果');

    listingItems = [makeRelease({ status: 'CONFIRMED', external_ref: 'OZON-123' })];
    await clickButton('刷新');
    await waitForText('平台已确认');
    expect(container.textContent).not.toContain('记录核对结果');
  });

  it('keeps submit disabled until the confirmed platform id is provided', async () => {
    await render();
    await waitForText('记录核对结果');
    await clickButton('记录核对结果');
    await waitForText('平台商品 ID（必填）');

    const submit = resolveSubmitButton();
    expect(submit).toBeTruthy();
    expect(submit?.disabled).toBe(true);
    expect(container.textContent).toContain('已创建必须填平台商品 ID');

    await act(async () => {
      setInput('平台商品 ID', 'OZON-123');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(resolveSubmitButton()?.disabled).toBe(false);
  });

  it('submits the resolution and refreshes the list', async () => {
    await render();
    await waitForText('记录核对结果');
    await clickButton('记录核对结果');
    await waitForText('平台商品 ID（必填）');

    await act(async () => {
      setInput('平台商品 ID', 'OZON-123');
      setInput('核对备注', '后台核对后确认已创建');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await clickButton('提交核对结果');
    await waitForText('平台已确认');

    const resolveCall = requests.find(
      (item) => item.url.endsWith('/resolve') && item.init?.method === 'POST'
    );
    expect(resolveCall).toBeTruthy();
    expect(resolveCall?.url).toContain('/api/commerce/listing/release-unknown/resolve');
    const body = JSON.parse(String(resolveCall?.init?.body)) as {
      status: string;
      idempotency_key: string;
      external_ref?: string;
      note?: string;
    };
    expect(body.status).toBe('CONFIRMED');
    expect(body.idempotency_key.startsWith('resolve:')).toBe(true);
    expect(body.external_ref).toBe('OZON-123');
    expect(body.note).toBe('后台核对后确认已创建');
    expect(listingCalls()).toBeGreaterThanOrEqual(2);
    expect(useWorkbenchStore.getState().notice?.text).toContain('平台已确认');
    // 提交成功后表单收起
    expect(container.textContent).not.toContain('平台商品 ID（必填）');
  });

  it('maps a 409 conflict into a readable Chinese error', async () => {
    resolveResponder = () =>
      jsonResponse({ detail: 'listing_release_conflict' }, 409);
    await render();
    await waitForText('记录核对结果');
    await clickButton('记录核对结果');
    await waitForText('平台商品 ID（必填）');
    await act(async () => {
      setInput('平台商品 ID', 'OZON-123');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await clickButton('提交核对结果');
    await waitForText('该申请已被其他人处理，请刷新后重试');

    const alert = container.querySelector('[data-testid="listing-resolve-error"]');
    expect(alert?.textContent).toContain('该申请已被其他人处理，请刷新后重试');
  });

  it('maps the 400 external-ref-required code into Chinese', async () => {
    resolveResponder = () =>
      jsonResponse({ detail: 'listing_release_external_ref_required' }, 400);
    await render();
    await waitForText('记录核对结果');
    await clickButton('记录核对结果');
    await waitForText('平台商品 ID（必填）');
    await act(async () => {
      setInput('平台商品 ID', 'OZON-123');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await clickButton('提交核对结果');
    await waitForText('已创建必须填平台商品 ID');
  });
});

function listingCalls(): number {
  return requests.filter(
    (item) => item.url.includes('/api/commerce/listing') && !item.url.includes('/resolve')
  ).length;
}
