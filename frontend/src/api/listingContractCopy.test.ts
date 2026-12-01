import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  capabilityFlags,
  capabilityGateRows,
  fetchOperatingContract,
  identitiesFromFrozen,
  listingDisplayBadge,
  listingUnknownNotes,
  writeAllowed,
} from './client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('operating contract display helpers', () => {
  it('badges catalogue listing statuses and leaves SUBMITTING unbadged', () => {
    expect(listingDisplayBadge('CONFIRMED', null)).toBe(
      'CONFIRMED · platform_accepted · terminal'
    );
    expect(listingDisplayBadge('REJECTED', null)).toBe('REJECTED · terminal');
    expect(listingDisplayBadge('SIMULATED', null)).toBe('SIMULATED · terminal');
    expect(listingDisplayBadge('FROZEN', null)).toBe('FROZEN · not_terminal');
    expect(listingDisplayBadge('APPROVED', null)).toBe('APPROVED · not_terminal');
    expect(listingDisplayBadge('UNKNOWN', null)).toBe(
      'UNKNOWN · not_terminal · automatic_resend_blocked'
    );
    expect(listingDisplayBadge('SUBMITTING', null)).toBeNull();
    expect(listingDisplayBadge('HOLD', null)).toBe('HOLD');
  });

  it('shows listing UNKNOWN resend as blocked without inventing a status', () => {
    expect(listingUnknownNotes('UNKNOWN', null)).toEqual([
      'listing_automatic_resend.allowed=false',
      'listing_release_unknown_requires_refresh',
    ]);
    expect(listingUnknownNotes('SUBMITTING', null)).toEqual([]);
  });

  it('keeps identity columns apart and leaves platform_sku empty without a versioned observation', () => {
    const identities = identitiesFromFrozen({
      sku: 'RUNTIME-01',
      offer_id: 'OFFER-9',
      candidate_sku: 'CAND-1',
      listing_prep: {
        platform_observation: {
          platform_sku: 'PLAT-1',
          source_ref: '',
          source_sha256: 'a'.repeat(64),
          observed_at: '2026-01-01T00:00:00Z',
        },
      },
    });
    expect(identities.candidate_sku).toBe('CAND-1');
    expect(identities.offer_id).toBe('OFFER-9');
    expect(identities.unclassified_sku).toBe('RUNTIME-01');
    expect(identities.platform_sku).toBe('');
    expect(identities.platform_sku_observed).toBe(false);
    expect(identities.candidate_is_platform_sku).toBe(false);
    expect(identities.offer_id).not.toBe(identities.unclassified_sku);
  });

  it('shows platform_sku only when the observation source version is complete', () => {
    const identities = identitiesFromFrozen({
      sku: 'RUNTIME-01',
      listing_prep: {
        platform_observation: {
          platform_sku: 'PLAT-1',
          source_ref: 'obs-1',
          source_sha256: 'a'.repeat(64),
          observed_at: '2026-01-01T00:00:00Z',
        },
      },
    });
    expect(identities.platform_sku).toBe('PLAT-1');
    expect(identities.platform_sku_observed).toBe(true);
    expect(identities.candidate_is_platform_sku).toBe(false);
  });

  it('accepts the classifier aliases and does not fall through a bad content hash', () => {
    const aliased = identitiesFromFrozen({
      listing_prep: {
        platform_observation: {
          platform_sku: 'PLAT-2',
          source_id: 'obs-2',
          content_sha256: 'b'.repeat(64),
          observed_at: '2026-01-01T00:00:00+00:00',
        },
      },
    });
    expect(aliased.platform_sku).toBe('PLAT-2');
    const blocked = identitiesFromFrozen({
      listing_prep: {
        platform_observation: {
          platform_sku: 'PLAT-3',
          source_ref: 'obs-3',
          content_sha256: 'not-a-hash',
          source_sha256: 'c'.repeat(64),
          observed_at: '2026-01-01T00:00:00Z',
        },
      },
    });
    expect(blocked.platform_sku).toBe('');
    expect(blocked.platform_sku_observed).toBe(false);
  });

  it('does not fill configured or write_allowed from gateway_configured or marketplace_writes', () => {
    expect(capabilityFlags({ gateway_configured: true })).toBeNull();
    expect(
      capabilityFlags({
        gateway_configured: true,
        capability: { configured: false, write_allowed: false },
      })?.configured
    ).toBe(false);
    expect(writeAllowed({ marketplace_writes: true })).toBeNull();
    expect(writeAllowed({ capability: { write_allowed: false, marketplace_writes: true } })).toBe(
      false
    );
    const rows = capabilityGateRows({
      gateway_configured: true,
      capability: {
        configured: false,
        authorized: false,
        read_success: false,
        write_allowed: false,
        message_delivered: false,
      },
    });
    expect(rows.map((row) => row.gate)).toEqual([
      'configured',
      'authorized',
      'read_success',
      'write_allowed',
      'message_delivered',
    ]);
    expect(rows.every((row) => row.value === 'false' && row.error.startsWith('gate_'))).toBe(
      true
    );
    expect(new Set(rows.map((row) => row.error)).size).toBe(5);
  });

  it('degrades when GET /api/commerce/contract is absent or is not catalogue()', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('missing', { status: 404 }))
    );
    expect(await fetchOperatingContract()).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: true }))
    );
    expect(await fetchOperatingContract()).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/commerce/schemas')) {
          return Response.json({
            operating_contract: { version: 'ecomflow-operating-contract-v1' },
          });
        }
        return new Response('missing', { status: 404 });
      })
    );
    expect(await fetchOperatingContract()).toBeNull();
    const calls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(calls.some((url) => url.includes('/api/commerce/schemas'))).toBe(false);
    expect(calls.every((url) => url.endsWith('/api/commerce/contract'))).toBe(true);
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe('offer_id is not copied from sku_code', () => {
  it('removes draftFromSku and keeps that assignment out of the frontend sources', () => {
    const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    const listing = readFileSync(join(srcRoot, 'api/listing.ts'), 'utf8');
    expect(listing).not.toContain('draftFromSku');
    expect(listing).not.toContain('offer_id');

    const catalogueDocumentation =
      'assignment: "offer_id = sku.sku_code"';
    const assignment = /offer_id\s*[:=][^\n;]*sku_code/;
    const hits = sourceFiles(srcRoot).flatMap((file) => {
      const lines = readFileSync(file, 'utf8').split('\n');
      return lines.flatMap((line, index) => {
        if (!assignment.test(line) || line.includes(catalogueDocumentation)) return [];
        return [`${file}:${index + 1}: ${line.trim()}`];
      });
    });
    expect(hits).toEqual([]);
  });
});
