// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ListingReleaseButton } from './ListingReleaseModal';
import { ListingReleasePanel } from './ListingReleasePanel';

const observedAt = '2026-01-01T00:00:00Z';

function release(overrides: Record<string, unknown> = {}) {
  return {
    id: 'release-unknown',
    workspace_id: 'workspace',
    platform: 'ozon',
    store_ref: 'primary-store',
    market: 'RU',
    status: 'UNKNOWN',
    frozen: {
      sku: 'RUNTIME-01',
      offer_id: 'OFFER-9',
      candidate_sku: 'CAND-1',
      title: 'Lamp',
    },
    preview_sha256: 'a'.repeat(64),
    freeze_key: 'freeze:1',
    created_by: 'other-user',
    note: '',
    attempts: 1,
    approved_by: null,
    approved_at: null,
    approval_expires_at: null,
    rejection_reason: '',
    external_ref: 'task-9',
    result: { outcome: 'unknown_after_interruption', automatic_retry: false },
    created_at: observedAt,
    updated_at: observedAt,
    external_submission: true,
    marketplace_writes: true,
    contract: {
      capability: {
        configured: false,
        authorized: false,
        read_success: false,
        write_allowed: false,
        message_delivered: false,
      },
    },
    ...overrides,
  };
}

describe('listing surfaces share contract copy', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    vi.unstubAllGlobals();
  });

  it('shows separate gates, identities, and the rewritten UNKNOWN status', async () => {
    const unknown = release();
    const confirmed = release({
      id: 'release-confirmed',
      status: 'CONFIRMED',
      marketplace_writes: true,
      result: {},
      contract: {
        capability: {
          configured: false,
          authorized: false,
          read_success: false,
          write_allowed: false,
          message_delivered: false,
        },
        gateway_configured: true,
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/commerce/contract')) {
          return new Response('missing', { status: 404 });
        }
        if (url.endsWith('/refresh')) {
          return Response.json(unknown);
        }
        return Response.json({
          items: [unknown, confirmed],
          count: 2,
          publisher_mode: 'ozon',
          external_execution_allowed: true,
          gateway_configured: true,
        });
      })
    );

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<ListingReleasePanel />);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const text = container.textContent || '';
    expect(text).toContain('UNKNOWN · not_terminal · automatic_resend_blocked');
    expect(text).toContain('CONFIRMED · platform_accepted · terminal');
    expect(text).toContain('listing_automatic_resend.allowed=false');
    expect(text).toContain('listing_release_unknown_requires_refresh');
    expect(text).toContain('outcome=unknown_after_interruption');
    expect(text).toContain('marketplace_writes=true');
    expect(text).toContain('candidate_sku=CAND-1');
    expect(text).toContain('offer_id=OFFER-9');
    expect(text).toContain('unclassified_sku=RUNTIME-01');
    const platformSku = container.querySelector('[data-testid="identity-platform_sku"]');
    expect(platformSku?.textContent).toBe('platform_sku=');
    expect(text).toContain('candidate_is_platform_sku=false');
    expect(text).toContain('configured=false gate_not_configured');
    expect(text).toContain('authorized=false gate_not_authorized');
    expect(text).toContain('read_success=false gate_read_unsuccessful');
    expect(text).toContain('write_allowed=false gate_write_not_allowed');
    expect(text).toContain('message_delivered=false gate_message_not_delivered');
    expect(text).toContain('pre_listing_value=frozen_draft');
    expect(text).toContain('automatic_resend_blocked=SUBMITTING,UNKNOWN');
    expect(text).not.toContain('configured=true');
    expect(text).not.toContain('write_allowed=true');
    expect(container.querySelector('[data-testid="listing-status-badge"]')?.textContent).not.toContain(
      'SUBMITTING'
    );
    expect(
      Array.from(container.querySelectorAll('[data-testid="listing-status-badge"]')).some((node) =>
        node.textContent?.startsWith('SUBMITTING')
      )
    ).toBe(false);
    expect(Array.from(container.querySelectorAll('button')).some((node) => node.textContent?.includes('submit'))).toBe(
      false
    );

    const refresh = Array.from(container.querySelectorAll('button')).find(
      (node) => node.textContent?.trim() === 'refresh'
    );
    await act(async () => {
      refresh?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(container.textContent).toContain('read_success=false gate_read_unsuccessful');
    expect(container.textContent).not.toContain('read_success=true');
  });

  it('shows submit only when write_allowed is true', async () => {
    const approved = release({
      id: 'release-approved',
      status: 'APPROVED',
      marketplace_writes: true,
      result: {},
      contract: {
        capability: {
          configured: false,
          authorized: false,
          read_success: false,
          write_allowed: true,
          message_delivered: false,
        },
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/commerce/contract')) return new Response('missing', { status: 404 });
        return Response.json({
          items: [approved],
          count: 1,
          publisher_mode: 'simulated',
          external_execution_allowed: false,
        });
      })
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<ListingReleasePanel />);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const submit = Array.from(container.querySelectorAll('button')).find(
      (node) => node.textContent?.trim() === 'submit'
    );
    expect(submit).toBeTruthy();
    expect(container.textContent).toContain('write_allowed=true');
    expect(container.textContent).toContain('marketplace_writes=true');
    expect(container.textContent).not.toContain('CONFIRMED · platform_accepted');
  });

  it('keeps submit hidden when marketplace_writes is true and write_allowed is false', async () => {
    const approved = release({
      id: 'release-approved',
      status: 'APPROVED',
      marketplace_writes: true,
      result: {},
      contract: {
        capability: {
          configured: false,
          authorized: false,
          read_success: false,
          write_allowed: false,
          message_delivered: false,
        },
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/commerce/contract')) return new Response('missing', { status: 404 });
        return Response.json({
          items: [approved],
          count: 1,
          publisher_mode: 'simulated',
          external_execution_allowed: false,
          gateway_configured: true,
        });
      })
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <>
          <ListingReleasePanel />
          <ListingReleaseButton />
        </>
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(
      Array.from(container.querySelectorAll('button')).some((node) => node.textContent?.trim() === 'submit')
    ).toBe(false);
    expect(container.textContent).toContain('APPROVED · not_terminal');
    expect(container.textContent).toContain('write_allowed=false gate_write_not_allowed');
    expect(container.textContent).toContain('marketplace_writes=true');
    expect(container.textContent).not.toContain('configured=true');

    const open = Array.from(container.querySelectorAll('button')).find(
      (node) => node.textContent?.trim() === '上架'
    );
    await act(async () => {
      open?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('APPROVED · not_terminal');
    expect(dialog?.textContent).toContain('candidate_sku=CAND-1');
    expect(dialog?.textContent).toContain('offer_id=OFFER-9');
    expect(dialog?.textContent).toContain('unclassified_sku=RUNTIME-01');
    expect(dialog?.querySelector('[data-testid="identity-platform_sku"]')?.textContent).toBe(
      'platform_sku='
    );
    expect(dialog?.textContent).toContain('write_allowed=false gate_write_not_allowed');
    expect(dialog?.textContent).toContain('marketplace_writes=true');
    expect(
      Array.from(dialog?.querySelectorAll('button') || []).some(
        (node) => node.textContent?.trim() === 'submit'
      )
    ).toBe(false);
    expect(
      Array.from(dialog?.querySelectorAll('[data-testid="listing-status-badge"]') || []).some(
        (node) => node.textContent?.startsWith('SUBMITTING')
      )
    ).toBe(false);
  });
});
