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
  return raw || res.statusText || "请求失败 " + res.status;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(base + path, { credentials: "include", ...init });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

function jsonBody(method: "PUT" | "POST", body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

/** 成本档案：字段全部可选；不完整是合法状态（economics.status = HOLD）。 */
export type SkuCostProfile = {
  currency?: string | null;
  price?: number | null;
  purchase_cost?: number | null;
  domestic_shipping?: number | null;
  packaging?: number | null;
  fulfillment_cost?: number | null;
  electronic_fee?: number | null;
  commission_rate?: number | null;
  payment_rate?: number | null;
  return_rate?: number | null;
  ad_rate?: number | null;
};

export type SkuCostEconomics = {
  status: "CALCULATED" | "HOLD" | "INVALID";
  missing?: string[];
  currency?: string | null;
  price?: number | null;
  total_cost?: number | null;
  contribution?: number | null;
  /** 0–1 的比率，CALCULATED 时才有值。 */
  contribution_rate?: number | null;
};

export type SkuCostItem = {
  sku_id: string;
  sku_code: string;
  product_name: string;
  cost_profile: SkuCostProfile | null;
  /** 没录入档案时为 null；INVALID 表示已存字段值非法。 */
  economics: SkuCostEconomics | null;
};

export type SkuCostList = {
  items: SkuCostItem[];
};

export type SkuCostDeleteResult = {
  sku_id: string;
  cost_profile: null;
  deleted: boolean;
};

export function listSkuCosts(): Promise<SkuCostList> {
  return request<SkuCostList>("/api/commerce/sku-costs");
}

export function saveSkuCost(
  skuId: string,
  profile: SkuCostProfile
): Promise<SkuCostItem> {
  return request<SkuCostItem>(
    "/api/commerce/sku-costs/" + encodeURIComponent(skuId),
    jsonBody("PUT", profile)
  );
}

export function deleteSkuCost(skuId: string): Promise<SkuCostDeleteResult> {
  return request<SkuCostDeleteResult>(
    "/api/commerce/sku-costs/" + encodeURIComponent(skuId),
    { method: "DELETE" }
  );
}

export type SkuCostImportRow = {
  line: number;
  sku_code: string;
  ok: boolean;
  error: string | null;
};

export type SkuCostImportResult = {
  applied: number;
  skipped?: number;
  total: number;
  rows: SkuCostImportRow[];
};

/** 导出成本档案 CSV 文本。后端按工作区读数据，必须带 Cookie。 */
export async function exportSkuCostsCsv(): Promise<string> {
  const res = await fetch(base + "/api/commerce/sku-costs/export", {
    credentials: "include",
  });
  if (!res.ok) throw new Error(await readError(res));
  return res.text();
}

/** 导入整段 CSV；坏行逐条返回，不阻断好行。 */
export function importSkuCostsCsv(csv: string): Promise<SkuCostImportResult> {
  return request<SkuCostImportResult>(
    "/api/commerce/sku-costs/import",
    jsonBody("POST", { csv })
  );
}
