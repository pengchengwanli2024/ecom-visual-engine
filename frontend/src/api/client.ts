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

export type ListingResolutionStatus = 'CONFIRMED' | 'REJECTED';

/** 人工核对 UNKNOWN 后把结论记回来（系统不会重发）。 */
export function resolveListingRelease(
  releaseId: string,
  payload: {
    status: ListingResolutionStatus;
    idempotency_key: string;
    external_ref?: string;
    note?: string;
  }
) {
  return request<ListingRelease>(
    `/api/commerce/listing/${encodeURIComponent(releaseId)}/resolve`,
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

export interface ListingPreflightResponse {
  ok: boolean;
  platform: string;
  errors: string[];
}

export interface OzonCategoryMatch {
  description_category_id: number;
  type_id: number;
  type_name: string;
  path: string[];
}

export interface OzonCategoryLookupResponse {
  query: string;
  total_types: number;
  count: number;
  items: OzonCategoryMatch[];
  marketplace_writes: boolean;
  platform: string;
  publisher_mode: string;
}

export function preflightListingDraft(payload: {
  platform: string;
  draft: Record<string, unknown>;
}) {
  return request<ListingPreflightResponse>('/api/commerce/listing/preflight', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function lookupOzonCategories(payload: {
  query: string;
  limit?: number;
}) {
  return request<OzonCategoryLookupResponse>('/api/commerce/listing/ozon/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export interface OzonCategoryAttribute {
  id: number;
  name: string;
  description: string;
  type: string;
  is_required: boolean;
  is_collection: boolean;
  dictionary_id: number;
}

export interface OzonCategoryAttributesResponse {
  description_category_id: number;
  type_id: number;
  required_only: boolean;
  total: number;
  count: number;
  items: OzonCategoryAttribute[];
  marketplace_writes: boolean;
  platform: string;
}

export interface OzonAttributeValueOption {
  id: number;
  value: string;
  info: string;
}

export interface OzonAttributeValuesResponse {
  attribute_id: number;
  query: string;
  count: number;
  items: OzonAttributeValueOption[];
  marketplace_writes: boolean;
  platform: string;
}

export interface OzonProductCardSummary {
  found: boolean;
  offer_id: string;
  product_id: number | null;
  name: string;
  images_count: number;
  primary_image: string;
  dimensions: { depth: number; width: number; height: number };
  dimensions_complete: boolean;
  weight: number;
  weight_complete: boolean;
  attributes_count: number;
  missing_on_card: string[];
}

export interface OzonCardInspectResponse {
  release_id: string;
  offer_id: string;
  images_manual: boolean;
  card: OzonProductCardSummary;
  marketplace_writes: boolean;
  platform: string;
}

export function fetchOzonCategoryAttributes(payload: {
  description_category_id: number;
  type_id: number;
  required_only?: boolean;
}) {
  return request<OzonCategoryAttributesResponse>(
    '/api/commerce/listing/ozon/attributes',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
}

export function fetchOzonAttributeValues(payload: {
  description_category_id: number;
  type_id: number;
  attribute_id: number;
  query?: string;
  limit?: number;
}) {
  return request<OzonAttributeValuesResponse>(
    '/api/commerce/listing/ozon/attribute-values',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
}

export function inspectOzonReleaseCard(releaseId: string) {
  return request<OzonCardInspectResponse>(
    `/api/commerce/listing/${encodeURIComponent(releaseId)}/ozon-card`
  );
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
