// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListingReleasePanel } from './ListingReleasePanel';
import {
  draftFromSku,
  parseFrozenOzonAttributes,
  preflightErrorLabel,
  resolveMarketplaceImageUrl,
  serializeOzonAttributes,
  translateOzonError,
} from '../api/listing';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { ListingRelease, OzonIdentityObservation } from '../api/client';
import type { SkuProject } from '../types/workbench';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeSku(patch: Partial<SkuProject> = {}): SkuProject {
  return {
    id: 'sku-test-1',
    sku_code: 'SKU-EXAMPLE-01',
    brand_id: 'brand-1',
    product_name: '羊绒围巾',
    selling_points: ['柔软亲肤'],
    target_lang: 'ru',
    source_images: ['http://10.0.0.2:9000/ecom-assets/source.jpg'],
    cutout_image_url: '',
    competitor_images: [],
    canvas_json: { nodes: [], edges: [] },
    canvas_revision: 1,
    workflow_version: 1,
    workflow_published_at: null,
    workflow_has_unpublished_changes: false,
    status: 'COMPLETED',
    created_at: '2026-12-02T08:00:00Z',
    ...patch,
  };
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
let lookupResponder: FetchResponder;
let preflightResponder: FetchResponder;
let freezeResponder: FetchResponder;
let attributesResponder: FetchResponder;
let attributeValuesResponder: FetchResponder;
let ozonCardResponder: FetchResponder;
let requests: Array<{ url: string; init?: RequestInit }> = [];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  requests = [];
  listingItems = [makeRelease()];
  resolveResponder = () =>
    jsonResponse(
      makeRelease({ status: 'CONFIRMED', external_ref: 'OZON-123', approved_by: 'user-reviewer' })
    );
  lookupResponder = () =>
    jsonResponse({
      query: 'шарф',
      total_types: 7362,
      count: 1,
      items: [
        {
          description_category_id: 41777465,
          type_id: 93263,
          type_name: 'Шарф',
          path: ['Аксессуары', 'Шарф'],
        },
      ],
      marketplace_writes: false,
      platform: 'ozon',
      publisher_mode: 'ozon',
    });
  preflightResponder = () =>
    jsonResponse({ ok: true, platform: 'ozon', errors: [] });
  freezeResponder = (init) => {
    const body = JSON.parse(String(init?.body || '{}')) as { draft?: Record<string, unknown> };
    return jsonResponse(
      makeRelease({
        id: 'release-frozen-1',
        status: 'FROZEN',
        frozen: body.draft || {},
      })
    );
  };
  attributesResponder = () =>
    jsonResponse({
      description_category_id: 41777465,
      type_id: 93263,
      required_only: true,
      total: 2,
      count: 1,
      items: [
        {
          id: 10096,
          name: 'Цвет',
          description: '',
          type: 'String',
          is_required: true,
          is_collection: true,
          dictionary_id: 4388,
        },
      ],
      marketplace_writes: false,
      platform: 'ozon',
    });
  attributeValuesResponder = () =>
    jsonResponse({
      attribute_id: 10096,
      query: 'сер',
      count: 1,
      items: [{ id: 61576, value: 'серый', info: '' }],
      marketplace_writes: false,
      platform: 'ozon',
    });
  ozonCardResponder = () =>
    jsonResponse({
      release_id: 'release-unknown',
      offer_id: 'SKU-001',
      images_manual: true,
      card: {
        found: true,
        offer_id: 'SKU-001',
        product_id: 9007199254740992,
        product_id_exact: '9007199254740993',
        name: 'Шарф',
        images_count: 4,
        primary_image: 'https://cdn.example.com/1.jpg',
        dimensions: { depth: 0, width: 0, height: 0 },
        dimensions_complete: false,
        weight: 0,
        weight_complete: false,
        attributes_count: 4,
        missing_on_card: ['dimensions', 'weight'],
      },
      pictures: {
        status: 'ERRORS', product_id: '9007199254740993', expected_count: 4, actual_count: 4, error_count: 1,
      },
      marketplace_writes: false,
      platform: 'ozon',
    });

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
      if (url.includes('/ozon/lookup') && init?.method === 'POST') {
        return lookupResponder(init);
      }
      if (url.includes('/ozon/attribute-values') && init?.method === 'POST') {
        return attributeValuesResponder(init);
      }
      if (url.includes('/ozon/attributes') && init?.method === 'POST') {
        return attributesResponder(init);
      }
      if (url.includes('/ozon-card')) {
        return ozonCardResponder(init);
      }
      if (url.endsWith('/ozon-readback') && init?.method === 'POST') {
        const latest: OzonIdentityObservation = {
          status: 'MATCHED',
          requested_offer_id: 'SKU-001',
          offer_id: 'SKU-001',
          product_id: '9007199254740993',
          platform_sku: '456',
          source_ref: 'ozon:/v3/product/info/list?offer_id=SKU-001',
          source_version: 'v3',
          source_sha256: 'b'.repeat(64),
          observed_at: '2026-12-02T08:01:00Z',
        };
        return jsonResponse({
          release_id: 'release-unknown',
          readback: { latest, last_match: latest },
          marketplace_writes: false,
        });
      }
      if (url.includes('/preflight') && init?.method === 'POST') {
        return preflightResponder(init);
      }
      if (url.includes('/freeze') && init?.method === 'POST') {
        const response = await freezeResponder(init);
        if (response.ok) {
          const created = (await response.clone().json()) as ListingRelease;
          listingItems = [created, ...listingItems];
        }
        return response;
      }
      if (url.includes('/resolve') && init?.method === 'POST') {
        const response = await resolveResponder(init);
        if (response.ok) {
          listingItems = [makeRelease({ status: 'CONFIRMED', external_ref: 'OZON-123' })];
        }
        return response;
      }
      if (url.endsWith('/refresh')) {
        return jsonResponse(listingItems[0]);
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

it('reloads the open listing ledger on workspace changes without replacing the draft or selection', async () => {
  const originalWorkspace = useWorkbenchStore.getState().currentWorkspaceId;
  useWorkbenchStore.setState({ currentWorkspaceId: 'ws-runtime', skus: [makeSku()] });
  const original = makeRelease({ status: 'FROZEN', attempts: 0 });
  listingItems = [original];
  const stream = new class extends EventTarget { close() {} }();
  vi.stubGlobal('EventSource', vi.fn(function () { return stream; }));
  const disconnect = useWorkbenchStore.getState().connectEvents();
  const notify = (workspaceId: string) => stream.dispatchEvent(new MessageEvent('state_invalidate', {
    data: JSON.stringify({ workspaceId, reason: 'listing_release', skuIds: [] }),
  }));
  const listReads = () => requests.filter(({ url }) => url === '/api/commerce/listing').length;
  try {
    await render();
    await waitForText('已冻结，待批准');
    await act(async () => setInput('上架售价', '1299'));
    const initialReads = listReads();
    listingItems = [
      makeRelease({ id: 'newer-release', frozen: { sku: 'NEW', title: '另一笔申请' } }),
      { ...original, status: 'APPROVED' },
    ];
    await act(async () => { notify('ws-other'); });
    expect(listReads()).toBe(initialReads);
    await act(async () => { notify('ws-runtime'); });
    await waitForText('提交冻结内容');
    expect(listReads()).toBe(initialReads + 1);
    expect(requests.some(({ url }) => url.startsWith('/api/state'))).toBe(false);
    expect(container.querySelector<HTMLInputElement>('[aria-label="上架售价"]')?.value).toBe('1299');
    listingItems = [listingItems[0], { ...original, status: 'REJECTED', rejection_reason: '复核未通过' }];
    await act(async () => { stream.dispatchEvent(new Event('connected')); });
    await waitForText('复核未通过');
    expect(listReads()).toBe(initialReads + 2);
  } finally {
    await act(async () => {
      disconnect();
      useWorkbenchStore.setState({ currentWorkspaceId: originalWorkspace });
    });
  }
});

describe('ListingReleasePanel resolve UNKNOWN', () => {
  beforeEach(() => {
    listingItems = [makeRelease({ platform: 'shopify' })];
  });

  it('shows an active submission until a read-only refresh reports an unknown outcome', async () => {
    listingItems = [makeRelease({ platform: 'shopify', status: 'SUBMITTING' })];
    await render();
    await waitForText('正在等待平台响应');
    expect(container.textContent).not.toContain('记录核对结果');
    expect(container.textContent).not.toContain('提交冻结内容');

    listingItems = [makeRelease({ platform: 'shopify', status: 'UNKNOWN' })];
    await clickButton('只读复核');
    await waitForText('记录核对结果');
    expect(requests.some(({ url, init }) => url.endsWith('/refresh') && (!init?.method || init.method === 'GET'))).toBe(true);
    expect(requests.some(({ url }) => url.endsWith('/submit') || url.endsWith('/resolve'))).toBe(false);
  });

  it('offers 记录核对结果 only for UNKNOWN releases', async () => {
    await render();
    await waitForText('结果未知，仅可复核');
    expect(container.textContent).toContain('记录核对结果');

    listingItems = [makeRelease({ status: 'CONFIRMED', external_ref: 'OZON-123' })];
    await clickButton('刷新');
    await waitForText('商品身份已核对');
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
    await waitForText('商品身份已核对');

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
    expect(useWorkbenchStore.getState().notice?.text).toContain('商品身份已核对');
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

describe('ListingReleasePanel Ozon lookup, preflight and manual images', () => {
  it('shows the import receipt without treating it as an independently confirmed card', async () => {
    listingItems = [makeRelease({
      result: { ozon_submission_receipt: { status: 'CONFIRMED', reference: '42', reason: '' } },
    })];
    await render();
    await waitForText('导入已受理，待商品回读');
    expect(container.textContent).toContain('提交回执编号 · 42');
    expect(container.textContent).not.toContain('商品身份已核对');
  });

  it('requires Ozon identity evidence and uses its exact product ID for reconciliation', async () => {
    await render();
    await waitForText('记录核对结果');
    await clickButton('记录核对结果');
    expect(resolveSubmitButton()?.disabled).toBe(true);
    await clickButton('查询并保存回读');
    await waitForText('商品身份匹配');
    expect(container.textContent).toContain('平台 SKU · 456');
    const id = container.querySelector<HTMLInputElement>('[aria-label="平台商品 ID"]');
    expect(id?.value).toBe('9007199254740993');
    expect(id?.readOnly).toBe(true);
    expect(resolveSubmitButton()?.disabled).toBe(false);
    await clickButton('提交核对结果');
    const submit = requests.find((item) => item.url.endsWith('/resolve'));
    expect(JSON.parse(String(submit?.init?.body)).external_ref).toBe('9007199254740993');
  });

  it('looks up Ozon categories and fills category and type ids on selection', async () => {
    useWorkbenchStore.setState({ skus: [makeSku()] });
    await render();
    await waitForText('创建上架申请');

    await act(async () => {
      setInput('Ozon 类目搜索关键词', 'шарф');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await clickButton('查类目');
    await waitForText('Аксессуары / Шарф');

    const matchButton = Array.from(container.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('Аксессуары / Шарф')
    );
    expect(matchButton).toBeTruthy();
    await act(async () => {
      matchButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const catInput = container.querySelector<HTMLInputElement>('[aria-label="Ozon 类目 ID"]');
    const typeInput = container.querySelector<HTMLInputElement>('[aria-label="Ozon 类型 ID"]');
    expect(catInput?.value).toBe('41777465');
    expect(typeInput?.value).toBe('93263');
  });

  it('freezes with images_manual and omits images array when manual upload is checked', async () => {
    useWorkbenchStore.setState({ skus: [makeSku()] });
    await render();
    await waitForText('创建上架申请');

    const checkbox = container.querySelector<HTMLInputElement>(
      '[aria-label="在 Ozon 后台手动上传图片"]'
    );
    expect(checkbox).toBeTruthy();
    await act(async () => {
      setInput('上架售价', '129');
      setInput('Ozon 类目 ID', '41777465');
      setInput('Ozon 类型 ID', '93263');
      checkbox?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await clickButton('冻结上架草稿');
    await waitForText('图片模式：Ozon Seller 后台手动上传');

    const freezeCall = requests.find(
      (item) => item.url.includes('/freeze') && item.init?.method === 'POST'
    );
    expect(freezeCall).toBeTruthy();
    const body = JSON.parse(String(freezeCall?.init?.body)) as {
      draft: Record<string, unknown>;
    };
    expect(body.draft.images_manual).toBe(true);
    expect('images' in body.draft).toBe(false);
    expect(container.querySelector('[data-testid="listing-images-manual-badge"]')).toBeTruthy();
  });

  it('translates preflight error codes into Chinese messages', async () => {
    useWorkbenchStore.setState({ skus: [makeSku()] });
    preflightResponder = () =>
      jsonResponse({
        ok: false,
        platform: 'ozon',
        errors: [
          'listing_ozon_description_category_id_missing',
          'listing_ozon_https_images_required',
        ],
      });

    await render();
    await waitForText('创建上架申请');
    await clickButton('提交前预检');
    await waitForText('缺少有效的 Ozon 类目 ID');

    const resultBox = container.querySelector('[data-testid="listing-preflight-result"]');
    expect(resultBox?.textContent).toContain('缺少有效的 Ozon 类目 ID');
    expect(resultBox?.textContent).toContain(
      '生产直连要求商品图为公网 HTTPS 链接（或改用「在 Ozon 后台手动上传图片」）'
    );
  });

  it('loads Ozon required attributes, fills dictionary value and freezes attributes', async () => {
    useWorkbenchStore.setState({ skus: [makeSku()] });
    await render();
    await waitForText('创建上架申请');

    await act(async () => {
      setInput('上架售价', '129');
      setInput('Ozon 类目 ID', '41777465');
      setInput('Ozon 类型 ID', '93263');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await clickButton('加载必填属性');
    await waitForText('#10096');

    await act(async () => {
      setInput('字典搜索 Цвет', 'сер');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await clickButton('查字典值');
    await waitForText('серый (#61576)');

    const optionBtn = Array.from(container.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('серый (#61576)')
    );
    expect(optionBtn).toBeTruthy();
    await act(async () => {
      optionBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await clickButton('冻结上架草稿');
    await waitForText('已冻结，待批准');

    const freezeCall = requests.find(
      (item) => item.url.includes('/freeze') && item.init?.method === 'POST'
    );
    const body = JSON.parse(String(freezeCall?.init?.body)) as {
      draft: { attributes?: Array<{ id: number; complex_id: number; values: Array<{ dictionary_value_id?: number; value: string }> }> };
    };
    expect(body.draft.attributes).toEqual([
      {
        id: 10096,
        complex_id: 0,
        values: [{ dictionary_value_id: 61576, value: 'серый' }],
      },
    ]);
  });

  it('inspects the Ozon product card in read-only mode', async () => {
    await render();
    await waitForText('核对 Ozon 卡片');
    await clickButton('核对 Ozon 卡片');
    await waitForText('9007199254740993');

    const cardResult = container.querySelector('[data-testid="listing-ozon-card-result"]');
    expect(cardResult?.textContent).toContain('9007199254740993');
    expect(cardResult?.textContent).not.toContain('9007199254740992');
    expect(cardResult?.textContent).toContain('Seller 报告配图错误');
    expect(cardResult?.textContent).toContain('回读 4 张 · 本申请 4 张 · 1 条配图错误');
    expect(cardResult?.textContent).not.toContain('图片数量与本申请一致');
    expect(cardResult?.textContent).toContain('未补全');
  });

  it('loads a historical release back into the creation form and freezes cleanly', async () => {
    useWorkbenchStore.setState({
      skus: [makeSku({ id: 'sku-other', sku_code: 'SKU-OTHER', product_name: '其他商品' }), makeSku()],
    });
    listingItems = [
      makeRelease({
        id: 'release-rejected',
        status: 'REJECTED',
        platform: 'ozon',
        market: 'RU',
        store_ref: 'ozon-cn-store',
        note: '旧申请重开',
        frozen: {
          sku: 'SKU-EXAMPLE-01',
          title: '定制羊绒围巾标题',
          price: 199,
          currency: 'CNY',
          description_category_id: 41777465,
          type_id: 93263,
          images_manual: true,
          dimensions: { depth: 40, width: 300, height: 300 },
          weight: 450,
          attributes: [
            {
              id: 10096,
              complex_id: 0,
              values: [{ dictionary_value_id: 61576, value: 'серый' }],
            },
          ],
        },
      }),
    ];

    await render();
    await waitForText('载入到创建表单');
    await clickButton('载入到创建表单');
    await waitForText('#10096');

    expect(
      container.querySelector<HTMLInputElement>('[aria-label="上架售价"]')?.value
    ).toBe('199');
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="Ozon 类目 ID"]')?.value
    ).toBe('41777465');
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="Ozon 类型 ID"]')?.value
    ).toBe('93263');
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="在 Ozon 后台手动上传图片"]')
        ?.checked
    ).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="包装长度 (mm)"]')?.value
    ).toBe('40');
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="包装重量 (g)"]')?.value
    ).toBe('450');

    await clickButton('冻结上架草稿');
    await waitForText('已冻结，待批准');

    const freezeCall = requests.find(
      (item) => item.url.includes('/freeze') && item.init?.method === 'POST'
    );
    const body = JSON.parse(String(freezeCall?.init?.body)) as {
      draft: Record<string, unknown>;
    };
    expect(body.draft.title).toBe('定制羊绒围巾标题');
    expect(body.draft.images_manual).toBe(true);
    expect('images' in body.draft).toBe(false);
    expect(body.draft.dimensions).toEqual({ depth: 40, width: 300, height: 300 });
    expect(body.draft.weight).toBe(450);
    expect(body.draft.attributes).toEqual([
      {
        id: 10096,
        complex_id: 0,
        values: [{ dictionary_value_id: 61576, value: 'серый' }],
      },
    ]);
  });

  it('shows an expiration alert for APPROVED releases past approval_expires_at', async () => {
    listingItems = [
      makeRelease({
        id: 'release-expired',
        status: 'APPROVED',
        approval_expires_at: '2020-01-01T00:00:00Z',
      }),
    ];

    await render();
    await waitForText('24 小时批准有效期已过');
    const banner = container.querySelector('[data-testid="listing-approval-expired"]');
    expect(banner?.textContent).toContain('载入到创建表单');
  });
});

describe('listing helpers in api/listing.ts', () => {
  it('draftFromSku extracts rendered images from store tasks, honors currency and imagesManual', () => {
    const sku = makeSku();
    const tasks = [
      { sku_id: 'other-sku', task_type: 'main', output_url: 'https://cdn.example.com/other.jpg', slot_index: 0 },
      { sku_id: sku.id, task_type: 'scene', output_url: 'https://cdn.example.com/scene2.jpg', slot_index: 2 },
      { sku_id: sku.id, task_type: 'main', output_url: '/media/main.png', slot_index: 0 },
      { sku_id: sku.id, task_type: 'detail', output_url: 'https://cdn.example.com/detail.jpg', slot_index: 3 },
    ];

    const draftWithImages = draftFromSku(sku, 129, { tasks, currency: 'rub' });
    expect(draftWithImages.currency).toBe('RUB');
    expect(draftWithImages.sku).toBe(sku.sku_code);
    expect(draftWithImages).not.toHaveProperty('offer_id');
    expect(draftWithImages.images).toEqual([
      `${window.location.origin}/media/main.png`,
      'https://cdn.example.com/scene2.jpg',
    ]);

    const manualDraft = draftFromSku(sku, 129, { tasks, imagesManual: true, offerId: ' STORE-001 ' });
    expect(manualDraft.currency).toBe('CNY');
    expect(manualDraft.offer_id).toBe('STORE-001');
    expect(manualDraft.images_manual).toBe(true);
    expect('images' in manualDraft).toBe(false);
  });

  it('round-trips Ozon attributes between frozen JSON and draft editor rows', () => {
    const frozen = [
      {
        id: 10096,
        complex_id: 0,
        values: [{ dictionary_value_id: 61576, value: 'серый' }],
      },
      {
        id: 9048,
        complex_id: 0,
        values: [{ value: 'Scarf Pro' }],
      },
    ];
    const parsed = parseFrozenOzonAttributes(frozen);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].dictionaryValueId).toBe('61576');
    expect(parsed[1].dictionaryValueId).toBe('');
    expect(serializeOzonAttributes(parsed)).toEqual(frozen);
  });

  it('resolveMarketplaceImageUrl avoids wrapping authenticated /api/media/raw/ proxy paths with window origin and translates error codes', () => {
    expect(resolveMarketplaceImageUrl('/api/media/raw/workspaces/ws-1/hero.png')).toBe(
      '/api/media/raw/workspaces/ws-1/hero.png'
    );
    expect(
      resolveMarketplaceImageUrl(
        '/api/media/raw/workspaces/ws-1/hero.png?token=preview#image',
        'https://cdn.acme.test/ecom-assets'
      )
    ).toBe('https://cdn.acme.test/ecom-assets/workspaces/ws-1/hero.png');
    expect(
      resolveMarketplaceImageUrl(
        '/media/workspaces/ws-1/hero.png',
        'https://cdn.acme.test/ecom-assets'
      )
    ).toBe('https://cdn.acme.test/ecom-assets/workspaces/ws-1/hero.png');
    expect(preflightErrorLabel('listing_ozon_https_images_required')).toContain('HTTPS');
    expect(translateOzonError(new Error('listing_release_approval_expired'), 'fallback')).toContain(
      '24 小时批准有效期已过'
    );
  });
});

function listingCalls(): number {
  return requests.filter(
    (item) => item.url.includes('/api/commerce/listing') && !item.url.includes('/resolve')
  ).length;
}
