import type { Locale, SkuRow } from "../types/domain";

const base = import.meta.env.VITE_API_BASE ?? "";

async function readError(res: Response): Promise<string> {
  const raw = await res.text();
  try {
    const data = JSON.parse(raw) as { detail?: unknown };
    if (typeof data.detail === "string") return data.detail;
    if (data.detail) return JSON.stringify(data.detail);
  } catch {
    if (res.status >= 500) return "无法连接后端";
  }
  return raw || res.statusText || `请求失败 ${res.status}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base}${path}`, init);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

export function taskSocketUrl(): string {
  if (base) {
    const url = new URL(base, window.location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/ws/tasks";
    url.search = "";
    return url.toString();
  }
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${window.location.host}/ws/tasks`;
}

export function fetchSkus(): Promise<SkuRow[]> {
  return request<SkuRow[]>("/api/skus");
}

export function fetchBrands() {
  return request<import("../types/domain").BrandPreset[]>("/api/brands");
}

export function fetchLayouts() {
  return request<import("../types/domain").LayoutTemplate[]>("/api/layouts");
}

export function createSkus(
  items: Array<{
    sku_code: string;
    product_name: string;
    brand_id?: string | null;
    selling_points?: string[];
    source_images?: string[];
    competitor_images?: string[];
  }>,
) {
  return request<{ created_sku_ids: string[] }>("/api/skus/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(items),
  });
}

export async function uploadAsset(file: File): Promise<string> {
  const body = new FormData();
  body.append("file", file);
  const data = await request<{ url: string }>("/api/assets/upload", { method: "POST", body });
  return data.url;
}

export function bindBrand(skuId: string, brandId: string | null) {
  return request<{ sku_id: string; brand_id: string | null }>(`/api/skus/${skuId}/brand`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ brand_id: brandId }),
  });
}

export function retryFailed(skuId?: string) {
  const query = skuId ? `?sku_id=${encodeURIComponent(skuId)}` : "";
  return request<{ retried_count: number }>(`/api/tasks/retry-failed${query}`, { method: "POST" });
}

export function retryTask(taskId: string) {
  return request<{ task_id: string }>(`/api/tasks/${taskId}/retry`, { method: "POST" });
}

export function approveVideos(skuId: string, approvedSceneTaskIds: string[]) {
  return request<{ enqueued_video_task_ids: string[] }>(`/api/skus/${skuId}/approve-videos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved_scene_task_ids: approvedSceneTaskIds }),
  });
}

export function saveCanvas(
  skuId: string,
  topology: unknown,
  canvasRevision: number
) {
  return request<{ ok: boolean; canvas_revision: number }>(
    `/api/skus/${skuId}/canvas`,
    {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      "X-Canvas-Revision": String(canvasRevision),
    },
    body: JSON.stringify(topology),
    }
  );
}

export function submitInpaint(taskId: string, maskDataUrl: string) {
  return request<{ task_id: string }>(`/api/tasks/${taskId}/inpaint`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mask_data_url: maskDataUrl }),
  });
}

export function saveOverlayCopy(taskId: string, title: string, sub: string) {
  return request<{ task_id: string }>(`/api/tasks/${taskId}/copy`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ overlay_copy_title: title, overlay_copy_sub: sub }),
  });
}

export function translateCopy(title: string, sub: string, lang: Locale) {
  return request<{ title: string; sub: string }>("/api/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, sub, lang }),
  });
}

export async function downloadSkuZip(skuId: string, filename: string): Promise<void> {
  const res = await fetch(`${base}/api/skus/${skuId}/export`);
  if (!res.ok) throw new Error(await readError(res));
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(href);
}

export interface UnitEconomicsPayload {
  currency?: string;
  price?: number;
  purchase_cost?: number;
  domestic_shipping?: number;
  packaging?: number;
  fulfillment_cost?: number;
  electronic_fee?: number;
  commission_rate?: number;
  payment_rate?: number;
  return_rate?: number;
  ad_rate?: number;
}

export interface UnitEconomicsResult {
  model: string;
  status: 'HOLD' | 'CALCULATED';
  data_source: string;
  review_required: boolean;
  marketplace_writes: false;
  missing: string[];
  assumptions?: string[];
  currency?: string;
  price?: number;
  cost_breakdown?: Record<string, number>;
  total_cost?: number;
  contribution?: number | null;
  contribution_rate?: number | null;
}

export interface RestockPayload {
  available?: number;
  sold_units?: number;
  window_days?: number;
  lead_time_days?: number;
  safety_days?: number;
  pack_size?: number;
}

export interface RestockResult {
  model: string;
  status: 'HOLD' | 'CALCULATED';
  data_source: string;
  review_required: boolean;
  marketplace_writes: false;
  missing: string[];
  assumptions?: string[];
  velocity?: number | null;
  days_of_cover?: number | null;
  target_units?: number | null;
  suggested_qty?: number | null;
  urgency?: 'P0' | 'P1' | 'P2' | null;
  reason?: string;
}

export function calculateUnitEconomics(payload: UnitEconomicsPayload) {
  return request<UnitEconomicsResult>('/api/commerce/unit-economics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function calculateRestockPlan(payload: RestockPayload) {
  return request<RestockResult>('/api/commerce/restock-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export type ListingReleaseStatus =
  | 'FROZEN'
  | 'APPROVED'
  | 'SUBMITTING'
  | 'CONFIRMED'
  | 'SIMULATED'
  | 'UNKNOWN'
  | 'REJECTED';

export interface ListingRelease {
  id: string;
  workspace_id: string;
  platform: string;
  store_ref: string;
  market: string;
  status: ListingReleaseStatus;
  frozen: Record<string, unknown>;
  preview_sha256: string;
  freeze_key: string;
  created_by: string;
  note: string;
  attempts: number;
  approved_by: string | null;
  approved_at: string | null;
  approval_expires_at: string | null;
  rejection_reason: string;
  external_ref: string;
  result: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  external_submission: boolean;
  marketplace_writes: boolean;
  /** Present only after the unmerged contract projection. Not a second vocabulary. */
  contract?: unknown;
}

export interface ListingReleaseList {
  items: ListingRelease[];
  count: number;
  publisher_mode: 'external' | 'ozon' | 'simulated' | 'unavailable';
  external_execution_allowed: boolean;
}

export function fetchListingReleases() {
  return request<ListingReleaseList>('/api/commerce/listing');
}

export function freezeListingRelease(payload: {
  platform: string;
  store_ref: string;
  market: string;
  draft: Record<string, unknown>;
  idempotency_key: string;
  note?: string;
}) {
  return request<ListingRelease>('/api/commerce/listing/freeze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function approveListingRelease(
  releaseId: string,
  payload: { expected_sha: string; idempotency_key: string; note?: string }
) {
  return request<ListingRelease>(
    `/api/commerce/listing/${encodeURIComponent(releaseId)}/approve`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
}

export function rejectListingRelease(
  releaseId: string,
  payload: { expected_sha: string; idempotency_key: string; reason: string }
) {
  return request<ListingRelease>(
    `/api/commerce/listing/${encodeURIComponent(releaseId)}/reject`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
}

export function submitListingRelease(
  releaseId: string,
  payload: {
    expected_sha: string;
    payload: Record<string, unknown>;
    idempotency_key: string;
  }
) {
  return request<ListingRelease>(
    `/api/commerce/listing/${encodeURIComponent(releaseId)}/submit`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
}

export function refreshListingRelease(releaseId: string) {
  return request<ListingRelease>(
    `/api/commerce/listing/${encodeURIComponent(releaseId)}/refresh`
  );
}

/**
 * Mirror of catalogue() as returned by GET /api/commerce/contract
 * (ecomflow-operating-contract-v1 on unmerged PR #15 head abfb7419).
 * /api/commerce/schemas repeats the same catalogue under operating_contract
 * plus calculation form schemas. That copy is not a second vocabulary and
 * is not read here.
 * SUBMITTING is a ledger-internal listing_status. public() rewrites a
 * persisted SUBMITTING to status=UNKNOWN before the client sees it.
 */
export const OPERATING_CONTRACT_VERSION = "ecomflow-operating-contract-v1" as const;

export interface OperatingContractCatalogue {
  version: typeof OPERATING_CONTRACT_VERSION;
  calculation_status: readonly ["HOLD", "CALCULATED"];
  prep_status: readonly ["HOLD", "READY"];
  listing_status: readonly [
    "FROZEN",
    "APPROVED",
    "SUBMITTING",
    "CONFIRMED",
    "SIMULATED",
    "UNKNOWN",
    "REJECTED",
  ];
  identity_kinds: readonly [
    "candidate_sku",
    "offer_id",
    "platform_sku",
    "unclassified_sku",
  ];
  attention_states: readonly ["unread", "read", "acknowledged", "resolved"];
  capability_gates: readonly [
    "configured",
    "authorized",
    "read_success",
    "write_allowed",
    "message_delivered",
  ];
  automatic_resend_blocked: readonly ["SUBMITTING", "UNKNOWN"];
  gate_error_codes: readonly [
    "gate_not_configured",
    "gate_not_authorized",
    "gate_read_unsuccessful",
    "gate_write_not_allowed",
    "gate_message_not_delivered",
  ];
  shared_vocabulary: {
    surfaces: readonly ["commerce_calculation", "listing_popup"];
    preparation_pack: readonly ["HOLD", "READY"];
    calculation: readonly ["HOLD", "CALCULATED"];
    wizard_steps: readonly ["freeze", "approve", "submit", "refresh"];
    blocking_reasons: readonly [
      "gate_not_configured",
      "gate_not_authorized",
      "gate_read_unsuccessful",
      "gate_write_not_allowed",
      "gate_message_not_delivered",
      "offer_id_copied_from_candidate_sku",
      "offer_ids_not_synthesized_to_confirmed",
      "listing_prep_hold",
      "listing_release_unknown_requires_refresh",
    ];
    source_version: readonly ["source_ref", "source_sha256", "observed_at"];
    identity_columns: readonly ["candidate_sku", "platform_sku"];
    identity_columns_merged: false;
    attention: readonly ["unread", "read", "acknowledged", "resolved"];
    read_equals_resolved: false;
    acknowledged_equals_resolved: false;
    pre_listing_value: "frozen_draft";
    platform_accepted: "CONFIRMED";
    synthesized_offers_are_platform_accepted: false;
    terminal: readonly ["CONFIRMED", "REJECTED", "SIMULATED"];
    not_terminal: readonly ["FROZEN", "APPROVED", "SUBMITTING", "UNKNOWN"];
  };
  unknown_actions: {
    collection_explicit_retry: {
      status: "UNKNOWN";
      user_initiated: true;
      new_job: true;
      new_idempotency_key: true;
      allowed: true;
    };
    listing_automatic_resend: {
      status: "UNKNOWN";
      new_idempotency_key: true;
      allowed: false;
    };
  };
  legacy_publisher_fallback: {
    location: string;
    behavior: string;
    drafts_that_set_offer_id_from_sku_code: string;
  };
  listing_client: {
    sole_client: "frontend/src/api/client.ts";
    module_to_merge_then_deprecate: "frontend/src/api/listing.ts";
    forbidden_merge: {
      function: "draftFromSku";
      assignment: "offer_id = sku.sku_code";
      code: "offer_id_copied_from_candidate_sku";
    };
  };
  protections: readonly [
    { id: string; code: "read_failed_snapshot_kept"; touches: string },
    { id: string; code: "pagination_failed_evidence_kept"; touches: string },
  ];
  notification: {
    not_delivered_owner: "KF-2";
    adapter_implemented: false;
    rule: "failure_visible_ne_notification_reachable";
  };
  ledger: "listing_release";
  write_adapters: readonly ["generic_gateway", "ozon_direct"];
  purchase_order: "out_of_scope";
}

const CATALOGUE_LISTING_STATUS = [
  "FROZEN",
  "APPROVED",
  "SUBMITTING",
  "CONFIRMED",
  "SIMULATED",
  "UNKNOWN",
  "REJECTED",
] as const;

const CATALOGUE_TERMINAL = ["CONFIRMED", "REJECTED", "SIMULATED"] as const;
const CATALOGUE_NOT_TERMINAL = ["FROZEN", "APPROVED", "SUBMITTING", "UNKNOWN"] as const;
const CATALOGUE_AUTOMATIC_RESEND_BLOCKED = ["SUBMITTING", "UNKNOWN"] as const;

export const CAPABILITY_GATES = [
  "configured",
  "authorized",
  "read_success",
  "write_allowed",
  "message_delivered",
] as const;

export type CapabilityGate = (typeof CAPABILITY_GATES)[number];

export const GATE_ERROR_BY_GATE: Record<CapabilityGate, string> = {
  configured: "gate_not_configured",
  authorized: "gate_not_authorized",
  read_success: "gate_read_unsuccessful",
  write_allowed: "gate_write_not_allowed",
  message_delivered: "gate_message_not_delivered",
};

export interface ListingPreflightResult {
  ok: boolean;
  platform: string;
  errors: string[];
}

export async function preflightListingDraft(
  platform: string,
  draft: Record<string, unknown>
): Promise<ListingPreflightResult | null> {
  try {
    const res = await fetch(`${base}/api/commerce/listing/preflight`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform, draft }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<ListingPreflightResult>;
    if (typeof data.ok !== "boolean" || !Array.isArray(data.errors)) return null;
    return {
      ok: data.ok,
      platform: typeof data.platform === "string" ? data.platform : platform,
      errors: data.errors.filter((item): item is string => typeof item === "string"),
    };
  } catch {
    return null;
  }
}

/** Degrade when the unmerged contract route is absent. Never reads /api/commerce/schemas. */
export async function fetchOperatingContract(): Promise<OperatingContractCatalogue | null> {
  try {
    const res = await fetch(`${base}/api/commerce/contract`);
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    if (!data || data.version !== OPERATING_CONTRACT_VERSION) return null;
    return data as OperatingContractCatalogue;
  } catch {
    return null;
  }
}

export function listingDisplayBadge(
  status: string,
  catalogue: OperatingContractCatalogue | null
): string | null {
  // public() rewrites persisted SUBMITTING to UNKNOWN. Do not badge it.
  if (status === "SUBMITTING") return null;
  const vocab = catalogue?.shared_vocabulary;
  const platformAccepted = vocab?.platform_accepted ?? "CONFIRMED";
  const terminal = vocab?.terminal ?? CATALOGUE_TERMINAL;
  const notTerminal = vocab?.not_terminal ?? CATALOGUE_NOT_TERMINAL;
  const blocked = catalogue?.automatic_resend_blocked ?? CATALOGUE_AUTOMATIC_RESEND_BLOCKED;
  const listed = (catalogue?.listing_status ?? CATALOGUE_LISTING_STATUS).includes(
    status as (typeof CATALOGUE_LISTING_STATUS)[number]
  );
  const marks: string[] = [];
  if (status === platformAccepted) marks.push("platform_accepted");
  if (terminal.includes(status as (typeof CATALOGUE_TERMINAL)[number])) marks.push("terminal");
  if (notTerminal.includes(status as (typeof CATALOGUE_NOT_TERMINAL)[number])) {
    marks.push("not_terminal");
  }
  if (blocked.includes(status as (typeof CATALOGUE_AUTOMATIC_RESEND_BLOCKED)[number])) {
    marks.push("automatic_resend_blocked");
  }
  if (!listed && marks.length === 0) return status;
  return [status, ...marks].join(" · ");
}

export function listingUnknownNotes(
  status: string,
  catalogue: OperatingContractCatalogue | null
): string[] {
  if (status !== "UNKNOWN") return [];
  const allowed = catalogue?.unknown_actions.listing_automatic_resend.allowed ?? false;
  return [
    `listing_automatic_resend.allowed=${String(allowed)}`,
    "listing_release_unknown_requires_refresh",
  ];
}

export function catalogueFootnote(catalogue: OperatingContractCatalogue | null): string[] {
  const vocab = catalogue?.shared_vocabulary;
  const blocked = catalogue?.automatic_resend_blocked ?? CATALOGUE_AUTOMATIC_RESEND_BLOCKED;
  const allowed = catalogue?.unknown_actions.listing_automatic_resend.allowed ?? false;
  return [
    `platform_accepted=${vocab?.platform_accepted ?? "CONFIRMED"}`,
    `terminal=${(vocab?.terminal ?? CATALOGUE_TERMINAL).join(",")}`,
    `not_terminal=${(vocab?.not_terminal ?? CATALOGUE_NOT_TERMINAL).join(",")}`,
    `automatic_resend_blocked=${blocked.join(",")}`,
    `listing_automatic_resend.allowed=${String(allowed)}`,
    `pre_listing_value=${vocab?.pre_listing_value ?? "frozen_draft"}`,
    "identity_columns_merged=false",
    "candidate_is_platform_sku=false",
  ];
}

export function capabilityFlags(
  contract: unknown
): Partial<Record<CapabilityGate, boolean>> | null {
  if (!contract || typeof contract !== "object") return null;
  const capability = (contract as { capability?: unknown }).capability;
  if (!capability || typeof capability !== "object") return null;
  const source = capability as Record<string, unknown>;
  const flags: Partial<Record<CapabilityGate, boolean>> = {};
  let seen = false;
  for (const gate of CAPABILITY_GATES) {
    if (typeof source[gate] === "boolean") {
      flags[gate] = source[gate];
      seen = true;
    }
  }
  return seen ? flags : null;
}

export interface CapabilityGateRow {
  gate: CapabilityGate;
  value: "" | "true" | "false";
  error: string;
}

export function capabilityGateRows(contract: unknown): CapabilityGateRow[] {
  const flags = capabilityFlags(contract);
  return CAPABILITY_GATES.map((gate) => {
    const value = flags?.[gate];
    if (value === true) return { gate, value: "true", error: "" };
    if (value === false) return { gate, value: "false", error: GATE_ERROR_BY_GATE[gate] };
    return { gate, value: "", error: "" };
  });
}

/** True only when the contract gate is explicitly true. marketplace_writes is ignored. */
export function writeAllowed(contract: unknown): boolean | null {
  const flags = capabilityFlags(contract);
  if (!flags || typeof flags.write_allowed !== "boolean") return null;
  return flags.write_allowed;
}

export interface ListingIdentities {
  candidate_sku: string;
  offer_id: string;
  unclassified_sku: string;
  platform_sku: string;
  platform_sku_observed: boolean;
  candidate_is_platform_sku: false;
}

const SHA256_HEX = /^[a-f0-9]{64}$/;

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function observedAtWithZone(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  const raw = value.trim();
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return false;
  return !Number.isNaN(Date.parse(raw));
}

export function identitiesFromFrozen(frozen: unknown): ListingIdentities {
  const body =
    frozen && typeof frozen === "object" ? (frozen as Record<string, unknown>) : {};
  const prep =
    body.listing_prep && typeof body.listing_prep === "object"
      ? (body.listing_prep as Record<string, unknown>)
      : {};
  const candidateBox =
    prep.candidate && typeof prep.candidate === "object"
      ? (prep.candidate as Record<string, unknown>)
      : {};
  const candidate = asText(candidateBox.candidate_sku || body.candidate_sku);
  const offer = asText(prep.offer_id || body.offer_id);
  const unclassified = Object.prototype.hasOwnProperty.call(body, "sku")
    ? asText(body.sku)
    : "";
  let platform = "";
  let observed = false;
  if (prep.platform_observation && typeof prep.platform_observation === "object") {
    const observation = prep.platform_observation as Record<string, unknown>;
    // Same aliases as classify_listing_identities: source_ref or source_id,
    // and content_sha256 before source_sha256. A non-hash content_sha256
    // does not fall through to source_sha256.
    const ref = asText(observation.source_ref || observation.source_id);
    const digestSource = observation.content_sha256 ?? observation.source_sha256;
    const digest = typeof digestSource === "string" ? digestSource : "";
    if (ref && SHA256_HEX.test(digest) && observedAtWithZone(observation.observed_at)) {
      platform = asText(observation.platform_sku);
      observed = platform.length > 0;
    }
  }
  return {
    candidate_sku: candidate,
    offer_id: offer,
    unclassified_sku: unclassified,
    platform_sku: observed ? platform : "",
    platform_sku_observed: observed,
    candidate_is_platform_sku: false,
  };
}

export function identitiesForRelease(release: {
  frozen: unknown;
  contract?: unknown;
}): ListingIdentities {
  const fromFrozen = identitiesFromFrozen(release.frozen);
  const contract = release.contract;
  if (!contract || typeof contract !== "object") return fromFrozen;
  const identities = (contract as { identities?: unknown }).identities;
  if (!identities || typeof identities !== "object") return fromFrozen;
  const row = identities as Record<string, unknown>;
  const pick = (key: "candidate_sku" | "offer_id" | "unclassified_sku", fallback: string) =>
    typeof row[key] === "string" ? row[key] : fallback;
  const observed = row.platform_sku_observed === true && asText(row.platform_sku).length > 0;
  return {
    candidate_sku: pick("candidate_sku", fromFrozen.candidate_sku),
    offer_id: pick("offer_id", fromFrozen.offer_id),
    unclassified_sku: pick("unclassified_sku", fromFrozen.unclassified_sku),
    platform_sku: observed ? asText(row.platform_sku) : "",
    platform_sku_observed: observed,
    candidate_is_platform_sku: false,
  };
}

export function identityColumnEntries(
  identities: ListingIdentities
): Array<{ key: string; value: string }> {
  return [
    { key: "candidate_sku", value: identities.candidate_sku },
    { key: "offer_id", value: identities.offer_id },
    { key: "unclassified_sku", value: identities.unclassified_sku },
    {
      key: "platform_sku",
      value: identities.platform_sku_observed ? identities.platform_sku : "",
    },
  ];
}

export function outcomeRaw(result: Record<string, unknown> | undefined): string {
  const outcome = result?.outcome;
  return typeof outcome === "string" ? outcome : "";
}

export type CollectionJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'CANCELLED';

export interface CollectionJob {
  id: string;
  workspace_id: string;
  platform: string;
  store_ref: string;
  kind: 'sales' | 'inventory';
  status: CollectionJobStatus;
  idempotency_key: string;
  requested_by: string;
  attempts: number;
  max_attempts: number;
  cancel_requested_at: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  error_code: string;
  progress: { percent?: number; stage?: string };
  result: { snapshot_id?: string };
  retry_of: string | null;
  created_at: string;
  updated_at: string;
  automatic_retry: false;
  marketplace_writes: false;
}

export interface CollectionJobList {
  items: CollectionJob[];
  count: number;
  gateway_configured: boolean;
  automatic_retry: false;
}

export function fetchCollectionJobs() {
  return request<CollectionJobList>('/api/commerce/collection-jobs');
}

export function createCollectionJob(payload: {
  platform: string;
  store_ref: string;
  kind: 'sales' | 'inventory';
  idempotency_key: string;
}) {
  return request<CollectionJob & { enqueued: boolean }>(
    '/api/commerce/collection-jobs',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
}

export function cancelCollectionJob(jobId: string, idempotencyKey: string) {
  return request<CollectionJob>(
    `/api/commerce/collection-jobs/${encodeURIComponent(jobId)}/cancel`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idempotency_key: idempotencyKey }),
    }
  );
}

export function retryCollectionJob(jobId: string, idempotencyKey: string) {
  return request<CollectionJob & { enqueued: boolean }>(
    `/api/commerce/collection-jobs/${encodeURIComponent(jobId)}/retry`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idempotency_key: idempotencyKey }),
    }
  );
}

export interface OperatingOverview {
  status: 'READY' | 'HOLD';
  missing: string[];
  stale: boolean;
  marketplace_writes: false;
  review_required: true;
  data_source: string;
  collection_jobs?: CollectionJob[];
  currency?: string;
  period_start?: string;
  period_end?: string;
  sales_observed_at?: string;
  inventory_observed_at?: string;
  totals?: {
    gross_revenue: string;
    refunds: string;
    net_revenue: string;
    units: number;
    orders: number;
  };
  items?: Array<{
    sku: string;
    units: number;
    orders: number;
    gross_revenue: string;
    refunds: string;
    available: number;
    inbound: number;
    reserved: number;
    velocity_per_day: number;
    days_of_cover: number | null;
    stock_state: 'HEALTHY' | 'LOW_COVER' | 'OUT_OF_STOCK' | 'INCOMPLETE';
  }>;
  assumptions?: string[];
}

export function fetchOperatingOverview(platform: string, storeRef: string) {
  const query = new URLSearchParams({ platform, store_ref: storeRef });
  return request<OperatingOverview>(`/api/commerce/overview?${query}`);
}
