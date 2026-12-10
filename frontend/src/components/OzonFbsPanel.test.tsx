// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OzonFbsPanel } from './OzonFbsPanel';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { FbsRelease } from '../api/ozonFbs';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeConfirmedFbs(patch: Partial<FbsRelease> = {}): FbsRelease {
  return {
    id: 'fbs-rel-1',
    posting_number: '89491381-0072-1',
    store_ref: 'fbs-store',
    status: 'CONFIRMED',
    attempts: 1,
    created_at: '2026-12-09T02:00:00Z',
    created_by: 'user-owner',
    approved_by: 'user-reviewer',
    approved_at: '2026-12-09T02:05:00Z',
    preview_sha256: 'a'.repeat(64),
    rejection_reason: '',
    preparation: {
      before: {
        posting_number: '89491381-0072-1',
        store_ref: 'fbs-store',
        snapshot_sha256: 'b'.repeat(64),
        status: 'awaiting_packaging',
        substatus: 'posting_created',
        observed_at: '2026-12-09T02:00:00Z',
        shipment_date: '2026-12-10T10:00:00Z',
        products: [{ sku: '9007199254740993', offer_id: 'MUG-A', name: 'Coffee Mug', quantity: 2 }],
        limits: {
          length_mm: '300',
          width_mm: '200',
          height_mm: '150',
          min_weight_g: '100',
          max_weight_g: '2000',
        },
      },
      packages: [
        {
          length_mm: 150,
          width_mm: 100,
          height_mm: 80,
          weight_g: 600,
          products: [{ sku: '9007199254740993', quantity: 1 }],
        },
        {
          length_mm: 150,
          width_mm: 100,
          height_mm: 80,
          weight_g: 600,
          products: [{ sku: '9007199254740993', quantity: 1 }],
        },
      ],
    },
    readback: {
      latest: {
        status: 'MATCHED',
        postings: [
          {
            posting_number: '89491381-0072-1',
            status: 'awaiting_deliver',
            substatus: 'posting_created',
            products: [{ sku: '9007199254740993', offer_id: 'MUG-A', name: 'Coffee Mug', quantity: 1 }],
            observed_at: '2026-12-09T02:10:00Z',
            shipment_date: '2026-12-10T10:00:00Z',
          },
          {
            posting_number: '89491381-0072-2',
            status: 'awaiting_deliver',
            substatus: 'posting_created',
            products: [{ sku: '9007199254740993', offer_id: 'MUG-A', name: 'Coffee Mug', quantity: 1 }],
            observed_at: '2026-12-09T02:10:00Z',
            shipment_date: '2026-12-10T10:00:00Z',
          },
        ],
      },
    },
    result: {
      resolved_by: 'user-reviewer',
      resolution_evidence: {
        shipment: {
          status: 'MATCHED',
          postings: [
            {
              posting_number: '89491381-0072-1',
              status: 'awaiting_deliver',
              substatus: 'posting_created',
              products: [{ sku: '9007199254740993', offer_id: 'MUG-A', name: 'Coffee Mug', quantity: 1 }],
              observed_at: '2026-12-09T02:10:00Z',
              shipment_date: '2026-12-10T10:00:00Z',
            },
            {
              posting_number: '89491381-0072-2',
              status: 'awaiting_deliver',
              substatus: 'posting_created',
              products: [{ sku: '9007199254740993', offer_id: 'MUG-A', name: 'Coffee Mug', quantity: 1 }],
              observed_at: '2026-12-09T02:10:00Z',
              shipment_date: '2026-12-10T10:00:00Z',
            },
          ],
        },
      },
    },
    ...patch,
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function waitForText(text: string) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (container.textContent?.includes(text)) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  throw new Error(`Timed out waiting for text: ${text}. Actual: ${container.textContent}`);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useWorkbenchStore.setState({
    currentUser: {
      id: 'user-reviewer',
      name: '复核员',
      email: 'reviewer@acme.test',
      role: 'reviewer',
      title: 'Reviewer',
      avatar_color: '#60A5FA',
      status: 'active',
      created_at: '2026-12-09T00:00:00Z',
      has_password: true,
    },
    listingReleaseVersion: 0,
    sseConnectionVersion: 0,
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('OzonFbsPanel label barcode scan readback', () => {
  it('validates blank barcode input, translates outside-release errors, and updates verified count', async () => {
    const baseRelease = makeConfirmedFbs();
    const scanBodies: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const href = String(url);
        if (href.endsWith('/label-readback')) {
          const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          scanBodies.push(body);
          if (body.barcode === 'WRONG-POSTING') {
            return jsonResponse({ detail: 'ozon_fbs_scan_outside_release' }, 409);
          }
          const updated = makeConfirmedFbs({
            readback: {
              ...baseRelease.readback,
              label_scans: {
                '89491381-0072-1': {
                  posting_number: '89491381-0072-1',
                  posting_status: 'awaiting_deliver',
                  observed_at: '2026-12-09T02:15:00Z',
                },
              },
            },
          });
          return jsonResponse({ release: updated, posting_number: '89491381-0072-1' });
        }
        return jsonResponse({ items: [baseRelease], writes_enabled: true });
      })
    );

    await act(async () => {
      root.render(<OzonFbsPanel initialReleaseId="fbs-rel-1" />);
    });

    await waitForText('标签已核对 0 / 2');

    const form = container.querySelector('form[aria-label="Ozon 包裹标签核对"]') as HTMLFormElement;
    expect(form).toBeTruthy();
    const input = form.querySelector('input[name="barcode"]') as HTMLInputElement;
    expect(input).toBeTruthy();

    // Whitespace-only submit shows invalid scan feedback without hitting API.
    input.value = '   ';
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitForText('请重新扫描或输入 Ozon 标签码。');
    expect(scanBodies).toHaveLength(0);

    // Outside-release barcode surfaces translated error message.
    input.value = 'WRONG-POSTING';
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitForText('这个标签不属于本申请的包裹。');
    expect(scanBodies).toEqual([{ barcode: 'WRONG-POSTING' }]);

    // Valid ScanIT barcode clears input and increments verified count to 1 / 2.
    input.value = 'II4202 1001';
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitForText('标签对应包裹 89491381-0072-1 · 待交运');
    expect(container.textContent).toContain('标签已核对 1 / 2');
    expect(container.textContent).toContain('· 标签已核对');
    expect(input.value).toBe('');
  });
});
