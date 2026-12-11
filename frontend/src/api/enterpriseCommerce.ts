/**
 * API client for phone-lab absorbed enterprise cross-border commerce endpoints
 * (/api/commerce/enterprise/*).
 */

const base = import.meta.env.VITE_API_BASE ?? "";

async function readError(res: Response): Promise<string> {
  const raw = await res.text();
  try {
    const data = JSON.parse(raw) as { detail?: unknown; error?: unknown };
    if (typeof data.detail === "string" && data.detail) return data.detail;
    if (typeof data.error === "string" && data.error) return data.error;
    if (data.detail) return JSON.stringify(data.detail);
  } catch {
    /* ignore */
  }
  return raw || res.statusText || `请求失败 ${res.status}`;
}

function buildHeaders(workspaceId?: string | null, json = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) headers["Content-Type"] = "application/json";
  if (workspaceId) headers["X-Workspace-Id"] = workspaceId;
  return headers;
}

async function reqGet<T>(path: string, workspaceId?: string | null): Promise<T> {
  const res = await fetch(base + path, {
    credentials: "include",
    headers: buildHeaders(workspaceId, false),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

async function reqPost<T>(path: string, body: unknown, workspaceId?: string | null): Promise<T> {
  const res = await fetch(base + path, {
    method: "POST",
    credentials: "include",
    headers: buildHeaders(workspaceId, true),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

export interface MarketProfileItem {
  market_id: string;
  name: string;
  label: string;
  platform: string;
  region: string;
  countries: string[];
  currencies: string[];
  default_currency: string;
  priority_tier: string;
  priority_rank: number;
  recommended_now: boolean;
  channel_mode: string;
  fulfillment_modes: string[];
  tax_model: string;
  compliance_highlights: string[];
  settlement_notes: string;
}

export interface MarketProfilesResponse {
  markets: MarketProfileItem[];
}

export interface CertCatalogItem {
  code: string;
  label: string;
  region: string;
  aliases: string[];
  expiry_recommended: boolean;
}

export interface ComplianceCertificate {
  cert_key: string;
  sku_code: string;
  market_id: string;
  cert_type: string;
  certificate_no: string;
  issuer: string;
  effective_date: string | null;
  expiry_date: string | null;
  computed_status: "ACTIVE" | "EXPIRING_SOON" | "EXPIRED" | "REVOKED" | "NOT_YET_EFFECTIVE";
  days_until_expiry: number | null;
  record_sha256: string;
}

export interface ComplianceVaultResponse {
  as_of_date: string;
  within_days: number;
  catalog: CertCatalogItem[];
  certificates: ComplianceCertificate[];
  expiring_alerts: Array<{
    cert_key: string;
    sku_code: string;
    market_id: string;
    cert_type: string;
    certificate_no: string;
    expiry_date: string | null;
    status: "EXPIRED" | "EXPIRING_SOON";
    days_until_expiry: number | null;
    severity: "critical" | "warning";
  }>;
  summary: {
    total: number;
    active: number;
    expiring_soon: number;
    expired: number;
    revoked: number;
  };
}

export interface ComplianceGateResponse {
  sku_code: string;
  market_id: string;
  category: string;
  fulfillment_mode: string;
  gate_passed: boolean;
  verdict: "PASS" | "HOLD" | "BLOCKED";
  active_cert_codes: string[];
  missing_certs: string[];
  expired_or_revoked: Array<{ cert_type: string; status: string; expiry_date: string | null }>;
  expiring_soon: Array<{ cert_type: string; expiry_date: string | null; days_until_expiry: number | null }>;
}

export interface CanonicalListing {
  listing_key: string;
  canonical_sku: string;
  market_id: string;
  platform: string;
  site_code: string;
  channel_topology: string;
  fulfillment_mode: string;
  listing_state: string;
  currency: string;
  price: string | null;
  external_offer_id: string | null;
  compliance_verdict: "PASS" | "HOLD" | "BLOCKED";
  missing_certs: string[];
}

export interface CanonicalProduct {
  canonical_sku: string;
  title: string;
  category: string;
  hs_code: string | null;
  weight_g: number | null;
  unit_cost_cny: string | null;
  status: string;
  listings: CanonicalListing[];
  listing_count: number;
}

export interface CanonicalCatalogResponse {
  product_count: number;
  listing_count: number;
  products: CanonicalProduct[];
  supported_topologies: string[];
  market_site_codes: Record<string, string[]>;
}

export interface WarehouseLot {
  lot_id: string;
  canonical_sku: string;
  market_id: string;
  warehouse_code: string;
  warehouse_type: string;
  quantity_initial: number;
  quantity_remaining: number;
  cost_currency: string;
  received_date: string;
  unit_purchase_cost: string | null;
  unit_freight_cost: string | null;
  unit_duty_cost: string | null;
  unit_prep_cost: string | null;
  landed_unit_cost: string | null;
  landed_cost_status: "complete" | "incomplete";
  missing_cost_fields: string[];
  remaining_value: string | null;
}

export interface WarehouseReportResponse {
  lots: WarehouseLot[];
  inbound_shipments: Array<{
    shipment_id: string;
    canonical_sku: string;
    market_id: string;
    destination_warehouse: string;
    quantity: number;
    status: string;
    cost_currency: string;
    prorated_unit_freight: string | null;
    prorated_unit_duty: string | null;
    eta_date: string | null;
  }>;
  inventory_health: Array<{
    canonical_sku: string;
    warehouse_type: string;
    units_on_hand: number;
    days_of_supply: string | null;
    health_status: string;
    unmeasured_reason: string | null;
    fba_low_inventory_risk: boolean;
  }>;
  fifo_preview: {
    canonical_sku: string;
    requested_qty: number;
    allocated_qty: number;
    shortfall_qty: number;
    status: string;
    cost_currency: string | null;
    total_allocated_cost: string | null;
    by_currency: Record<string, string>;
    slices: Array<{
      lot_id: string;
      warehouse_code: string;
      allocated_qty: number;
      landed_unit_cost: string | null;
      slice_total_cost: string | null;
    }>;
  } | null;
  summary: {
    lot_count: number;
    total_units_remaining: number;
    incomplete_cost_lots: number;
    in_transit_shipments: number;
    cost_currency: string | null;
    value_by_currency: Record<string, string>;
  };
}

export interface SettlementLedgerResponse {
  batch_count: number;
  total_orders: number;
  net_contribution_by_currency: Record<string, string>;
  gross_sales_by_currency: Record<string, string>;
  batches: Array<{
    batch_id: string;
    platform: string;
    store_ref: string;
    line_count: number;
    completeness: string;
    missing_categories: string[];
    currencies: string[];
    by_currency: Record<
      string,
      {
        currency: string;
        order_count: number;
        gross_sales: string;
        payout_total: string;
        net_contribution: string;
        categories: Record<string, string>;
      }
    >;
    imported_at: string;
  }>;
}

export interface OzonPriceGuardResponse {
  checked_count: number;
  protected_count: number;
  at_risk_count: number;
  status: "PASS" | "RISK_DETECTED";
  items: Array<{
    offer_id: string;
    currency_code: string;
    price: string | null;
    min_price: string | null;
    auto_action_enabled: string;
    status: "PROTECTED" | "AT_RISK";
    risks: string[];
  }>;
}

export interface PackingPlanResponse {
  candidate_count: number;
  best_plan: {
    id: string;
    box_count: number;
    placed_units: number;
    input_units: number;
    complete: boolean;
    total_outer_volume_cm3: number;
    algorithm: string;
    boxes: Array<{
      carton_id: string;
      carton_name: string;
      gross_weight_kg: number;
      volume_utilization_pct: number;
      items: Array<{ sku: string; position_cm: number[]; orientation_cm: number[] }>;
    }>;
    unplaced: Array<{ sku: string; quantity: number; reasons: string[] }>;
  } | null;
}

export interface QuoteCompareResponse {
  requested_quantity: number;
  currencies: string[];
  single_currency_comparable: boolean;
  recommended_quote_id: string | null;
  recommended_supplier: string | null;
  notice: string | null;
  items: Array<{
    quote_id: string;
    supplier: string;
    currency: string;
    lead_time_days: number;
    moq: number;
    expired: boolean;
    status: string;
    packages: number;
    order_units: number;
    extra_units: number;
    unit_price: string;
    goods_subtotal: string;
    rank: number | null;
  }>;
}

export interface NorthStarScorecardResponse {
  window_days: number;
  computed_at: string;
  kpis: Array<{
    id: string;
    rank: number;
    label: string;
    status: "measured" | "unmeasured" | "breached";
    value: unknown;
    unmeasured_reason: string | null;
    veto: boolean;
  }>;
  summary: { measured: number; unmeasured: number; breached: number };
  gates: Record<
    "M1" | "M2" | "M3",
    {
      label: string;
      status: "GO" | "NO_GO" | "UNMEASURED";
      checks: Array<{ id: string; label: string; status: "PASS" | "FAIL" | "UNMEASURED" }>;
    }
  >;
}

export function fetchMarketProfiles(workspaceId?: string | null, includeDeferred = true) {
  return reqGet<MarketProfilesResponse>(
    `/api/commerce/enterprise/markets?include_deferred=${includeDeferred ? "true" : "false"}`,
    workspaceId
  );
}

export function fetchComplianceVault(workspaceId?: string | null, withinDays = 30) {
  return reqGet<ComplianceVaultResponse>(
    `/api/commerce/enterprise/compliance?within_days=${withinDays}`,
    workspaceId
  );
}

export function evaluateComplianceGateApi(
  payload: {
    sku_code: string;
    market_id: string;
    category: string;
    fulfillment_mode: string;
  },
  workspaceId?: string | null
) {
  return reqPost<ComplianceGateResponse>("/api/commerce/enterprise/compliance/gate", payload, workspaceId);
}

export function upsertComplianceCertificateApi(
  payload: {
    sku_code: string;
    market_id: string;
    cert_type: string;
    certificate_no: string;
    issuer?: string;
    expiry_date?: string;
    confirmed: true;
    idempotency_key: string;
  },
  workspaceId?: string | null
) {
  return reqPost<{ certificate: ComplianceCertificate }>("/api/commerce/enterprise/compliance/upsert", payload, workspaceId);
}

export function fetchCanonicalCatalog(workspaceId?: string | null) {
  return reqGet<CanonicalCatalogResponse>("/api/commerce/enterprise/catalog", workspaceId);
}

export function upsertCanonicalProductApi(
  payload: {
    canonical_sku: string;
    title: string;
    category: string;
    hs_code?: string;
    weight_g?: number;
    unit_cost_cny?: string;
    confirmed: true;
    idempotency_key: string;
  },
  workspaceId?: string | null
) {
  return reqPost<{ product: CanonicalProduct }>("/api/commerce/enterprise/catalog/product", payload, workspaceId);
}

export function upsertMarketListingApi(
  payload: {
    canonical_sku: string;
    market_id: string;
    site_code?: string;
    channel_topology?: string;
    fulfillment_mode?: string;
    listing_state?: string;
    currency?: string;
    price?: string;
    confirmed: true;
    idempotency_key: string;
  },
  workspaceId?: string | null
) {
  return reqPost<{ listing: CanonicalListing }>("/api/commerce/enterprise/catalog/listing", payload, workspaceId);
}

export function fetchWarehouseReport(
  workspaceId?: string | null,
  params?: { daily_sales_velocity?: string; fifo_preview_sku?: string; fifo_preview_qty?: number }
) {
  const sp = new URLSearchParams();
  if (params?.daily_sales_velocity) sp.set("daily_sales_velocity", params.daily_sales_velocity);
  if (params?.fifo_preview_sku) sp.set("fifo_preview_sku", params.fifo_preview_sku);
  if (params?.fifo_preview_qty) sp.set("fifo_preview_qty", String(params.fifo_preview_qty));
  const q = sp.toString();
  return reqGet<WarehouseReportResponse>(`/api/commerce/enterprise/warehouse${q ? `?${q}` : ""}`, workspaceId);
}

export function upsertWarehouseLotApi(
  payload: {
    lot_id: string;
    canonical_sku: string;
    market_id: string;
    warehouse_code: string;
    warehouse_type: string;
    quantity_initial: number;
    quantity_remaining: number;
    cost_currency: string;
    received_date: string;
    unit_purchase_cost?: string;
    unit_freight_cost?: string;
    unit_duty_cost?: string;
    unit_prep_cost?: string;
    confirmed: true;
    idempotency_key: string;
  },
  workspaceId?: string | null
) {
  return reqPost<{ lot: WarehouseLot }>("/api/commerce/enterprise/warehouse/lot", payload, workspaceId);
}

export function fetchSettlementLedger(workspaceId?: string | null) {
  return reqGet<SettlementLedgerResponse>("/api/commerce/enterprise/settlements", workspaceId);
}

export function importSettlementBatchApi(
  payload: {
    platform: string;
    store_ref: string;
    raw_text: string;
    default_currency?: string;
    confirmed: true;
  },
  workspaceId?: string | null
) {
  return reqPost<{ batch: SettlementLedgerResponse["batches"][number]; replayed: boolean }>(
    "/api/commerce/enterprise/settlements/import",
    payload,
    workspaceId
  );
}

export function checkOzonPriceGuardApi(
  items: Array<{ offer_id: string; price: string; min_price: string; currency_code: string; auto_action_enabled: string }>,
  workspaceId?: string | null
) {
  return reqPost<OzonPriceGuardResponse>("/api/commerce/enterprise/ozon/price-guard", { items }, workspaceId);
}

export function computePackingPlanApi(
  payload: {
    items: Array<{ sku: string; quantity: number; length_cm: number; width_cm: number; height_cm: number; weight_kg: number; no_stack?: boolean }>;
    model_ids?: string[];
    max_boxes?: number;
  },
  workspaceId?: string | null
) {
  return reqPost<PackingPlanResponse>("/api/commerce/enterprise/packing/plan", payload, workspaceId);
}

export function compareSupplierQuotesApi(
  payload: { quotes: Array<Record<string, unknown>>; quantity: number },
  workspaceId?: string | null
) {
  return reqPost<QuoteCompareResponse>("/api/commerce/enterprise/quotes/compare", payload, workspaceId);
}

export function fetchNorthStarScorecard(workspaceId?: string | null, windowDays = 30) {
  return reqGet<NorthStarScorecardResponse>(
    `/api/commerce/enterprise/north-star?window_days=${windowDays}`,
    workspaceId
  );
}
