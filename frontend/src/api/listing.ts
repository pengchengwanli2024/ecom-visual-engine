import type { OzonAttributeValueOption } from "./client";

const base = import.meta.env.VITE_API_BASE ?? "";

export const LISTING_PREFLIGHT_ERROR_LABELS: Record<string, string> = {
  listing_ozon_offer_id_missing: "缺少商品货号（offer_id / SKU）",
  listing_ozon_title_missing: "缺少商品标题",
  listing_ozon_price_invalid: "售价必须为大于 0 的数字",
  listing_ozon_currency_invalid: "币种须为 3 位字母代码（如 CNY / RUB）",
  listing_ozon_description_category_id_missing: "缺少有效的 Ozon 类目 ID",
  listing_ozon_type_id_missing: "缺少有效的 Ozon 类型 ID",
  listing_ozon_images_required: "缺少商品图片（或请勾选「在 Ozon 后台手动上传图片」）",
  listing_ozon_https_images_required:
    "生产直连要求商品图为公网 HTTPS 链接（或改用「在 Ozon 后台手动上传图片」）",
  listing_ozon_dimensions_invalid: "包装尺寸（长/宽/高）须全部为大于 0 的整数（mm）",
  listing_ozon_weight_invalid: "包装重量须为大于 0 的整数（g）",
  listing_publisher_platform_unsupported: "当前预检暂仅支持 Ozon 平台",
  listing_ozon_credentials_missing: "未配置 Ozon Seller 凭据，暂无法在线查询",
  listing_ozon_categories_unavailable: "Ozon 类目接口暂时不可用，请稍后重试或手工填写 ID",
  listing_ozon_attributes_unavailable: "Ozon 类目属性接口暂时不可用，请稍后重试或手工填写属性",
  listing_ozon_card_unavailable: "Ozon 商品卡核对接口暂时不可用，请稍后重试",
};

export function preflightErrorLabel(code: string): string {
  const trimmed = code.trim();
  return LISTING_PREFLIGHT_ERROR_LABELS[trimmed] || trimmed;
}

export function translateOzonError(reason: unknown, fallback: string): string {
  const raw = reason instanceof Error ? reason.message : fallback;
  const matched = Object.keys(LISTING_PREFLIGHT_ERROR_LABELS).find((code) =>
    raw.includes(code)
  );
  return matched ? LISTING_PREFLIGHT_ERROR_LABELS[matched] : raw;
}

export function parsePositiveIntInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed <= 0) return Number.NaN;
  return parsed;
}

export interface OzonAttributeDraft {
  key: string;
  attributeId: string;
  name: string;
  isRequired: boolean;
  dictionaryId: number;
  value: string;
  dictionaryValueId: string;
  dictQuery: string;
  dictSearching: boolean;
  dictOptions: OzonAttributeValueOption[] | null;
  dictError: string;
}

export interface SerializedOzonAttribute {
  id: number;
  complex_id: number;
  values: Array<{
    dictionary_value_id?: number;
    value: string;
  }>;
}

export function serializeOzonAttributes(
  rows: OzonAttributeDraft[]
): SerializedOzonAttribute[] {
  return rows
    .map((row) => {
      const attrId = parsePositiveIntInput(row.attributeId);
      const dictValId = parsePositiveIntInput(row.dictionaryValueId);
      const valText = row.value.trim();
      if (
        attrId === null ||
        !Number.isFinite(attrId) ||
        (!valText && (dictValId === null || !Number.isFinite(dictValId)))
      ) {
        return null;
      }
      return {
        id: attrId,
        complex_id: 0,
        values: [
          {
            ...(dictValId !== null && Number.isFinite(dictValId)
              ? { dictionary_value_id: dictValId }
              : {}),
            value: valText,
          },
        ],
      };
    })
    .filter((item): item is SerializedOzonAttribute => item !== null);
}

export function parseFrozenOzonAttributes(raw: unknown): OzonAttributeDraft[] {
  if (!Array.isArray(raw)) return [];
  const parsedAttrs: OzonAttributeDraft[] = [];
  raw.forEach((rawAttr, idx) => {
    if (!rawAttr || typeof rawAttr !== "object") return;
    const attrObj = rawAttr as Record<string, unknown>;
    const attrId = Number(attrObj.id);
    if (!Number.isInteger(attrId) || attrId <= 0) return;
    const values = Array.isArray(attrObj.values) ? attrObj.values : [];
    const first =
      values[0] && typeof values[0] === "object"
        ? (values[0] as Record<string, unknown>)
        : {};
    const dictVal = Number(first.dictionary_value_id);
    parsedAttrs.push({
      key: `loaded-${attrId}-${idx}`,
      attributeId: String(attrId),
      name: `属性 #${attrId}`,
      isRequired: false,
      dictionaryId: Number.isInteger(dictVal) && dictVal > 0 ? 1 : 0,
      value: first.value != null ? String(first.value) : "",
      dictionaryValueId:
        Number.isInteger(dictVal) && dictVal > 0 ? String(dictVal) : "",
      dictQuery: "",
      dictSearching: false,
      dictOptions: null,
      dictError: "",
    });
  });
  return parsedAttrs;
}

async function readError(res: Response): Promise<string> {
  const raw = await res.text();
  try {
    const data = JSON.parse(raw) as { detail?: unknown };
    if (typeof data.detail === "string") return data.detail;
    if (data.detail) return JSON.stringify(data.detail);
  } catch {
    /* ignore */
  }
  return raw || res.statusText || ("请求失败 " + res.status);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(base + path, init);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type ListingRelease = {
  id: string;
  platform: string;
  store_ref: string;
  market: string;
  status: string;
  preview_sha256: string;
  external_ref: string;
  rejection_reason: string;
  attempts: number;
  note: string;
  created_at: string;
  frozen: Record<string, unknown>;
};

export function fetchReleases(): Promise<{ items: ListingRelease[]; publisher_mode: string }> {
  return request<{ items: ListingRelease[]; publisher_mode: string }>("/api/commerce/listing");
}

export type PreflightResult = { ok: boolean; platform: string; errors: string[] };

export function preflightDraft(
  platform: string,
  draft: Record<string, unknown>
): Promise<PreflightResult> {
  return post<PreflightResult>("/api/commerce/listing/preflight", { platform, draft });
}

export function freezeRelease(body: {
  platform: string;
  store_ref: string;
  market: string;
  draft: Record<string, unknown>;
  idempotency_key: string;
  note?: string;
}): Promise<ListingRelease> {
  return post<ListingRelease>("/api/commerce/listing/freeze", body);
}

export function approveRelease(
  id: string,
  body: { expected_sha: string; idempotency_key: string; note?: string }
): Promise<ListingRelease> {
  return post<ListingRelease>("/api/commerce/listing/" + id + "/approve", body);
}

export function rejectRelease(
  id: string,
  body: { expected_sha: string; idempotency_key: string; reason: string }
): Promise<ListingRelease> {
  return post<ListingRelease>("/api/commerce/listing/" + id + "/reject", body);
}

export function submitRelease(
  id: string,
  body: { expected_sha: string; payload: Record<string, unknown>; idempotency_key: string }
): Promise<ListingRelease> {
  return post<ListingRelease>("/api/commerce/listing/" + id + "/submit", body);
}

export function refreshRelease(id: string): Promise<ListingRelease> {
  return request<ListingRelease>("/api/commerce/listing/" + id + "/refresh");
}

type DraftTaskSource = {
  sku_id?: string;
  task_type: string;
  output_url?: string | null;
  slot_index: number;
};

type DraftSource = {
  id?: string;
  sku_code: string;
  product_name: string;
  source_images?: string[];
  tasks?: DraftTaskSource[];
};

export interface DraftFromSkuOptions {
  tasks?: DraftTaskSource[];
  currency?: string;
  imagesManual?: boolean;
}

function normalizeImageUrl(value: string): string {
  if (/^https?:\/\//i.test(value)) return value;
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://localhost";
  return new URL(value, origin).toString();
}

export function draftFromSku(
  sku: DraftSource,
  price: number,
  options?: DraftFromSkuOptions
): Record<string, unknown> {
  const sourceTasks = options?.tasks
    ? options.tasks.filter((t) => !sku.id || !t.sku_id || t.sku_id === sku.id)
    : sku.tasks ?? [];

  const renderedImages = sourceTasks
    .filter((t) => (t.task_type === "main" || t.task_type === "scene") && t.output_url)
    .sort((a, b) => a.slot_index - b.slot_index)
    .slice(0, 6)
    .map((t) => normalizeImageUrl(String(t.output_url)));

  const fallbackImages =
    renderedImages.length > 0
      ? renderedImages
      : (sku.source_images ?? []).slice(0, 6).map((url) => normalizeImageUrl(url));

  const currencyCode = ((options?.currency || "CNY").trim() || "CNY").toUpperCase();
  const baseDraft: Record<string, unknown> = {
    offer_id: sku.sku_code,
    sku: sku.sku_code,
    title: sku.product_name,
    name: sku.product_name,
    price,
    currency: currencyCode,
  };
  if (options?.imagesManual) {
    baseDraft.images_manual = true;
  } else {
    baseDraft.images = fallbackImages;
  }
  return baseDraft;
}
