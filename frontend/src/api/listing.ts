import type { OzonAttributeValueOption } from "./client";

const base = import.meta.env.VITE_API_BASE ?? "";

export const LISTING_PREFLIGHT_ERROR_LABELS: Record<string, string> = {
  listing_ozon_offer_id_missing: "请填写 Ozon 商家货号（offer_id）",
  listing_ozon_title_missing: "缺少商品标题",
  listing_ozon_price_invalid: "售价必须为大于 0 的数字",
  listing_ozon_currency_invalid: "币种须为 3 位字母代码（如 CNY / RUB）",
  listing_ozon_currency_mismatch: "售价币种须和授权 Ozon 店铺的结算币种一致",
  listing_ozon_vat_required: "请填写已向店铺核实的 VAT 比例",
  listing_ozon_vat_invalid: "VAT 须为 0 到 1 之间、最多四位小数的比例",
  listing_ozon_dimensions_required: "正式提交需要包装长度、宽度和高度（mm）",
  listing_ozon_weight_required: "正式提交需要包装重量（g）",
  listing_ozon_title_too_long: "Ozon 商品标题最多 500 个字符",
  listing_ozon_description_too_long: "Ozon 商品描述最多 6000 个字符",
  listing_ozon_images_too_many: "Ozon 导入最多附带 15 张图片",
  listing_ozon_attributes_too_many: "Ozon 导入最多附带 200 项商品属性",
  listing_ozon_description_category_id_missing: "缺少有效的 Ozon 类目 ID",
  listing_ozon_type_id_missing: "缺少有效的 Ozon 类型 ID",
  listing_ozon_images_required: "缺少商品图片（或请勾选「在 Ozon 后台手动上传图片」）",
  listing_ozon_https_images_required:
    "生产直连要求商品图为公网 HTTPS 链接（或改用「在 Ozon 后台手动上传图片」）",
  listing_ozon_public_image_url_invalid: "请从当前公网媒体域名生成归档图链接，链接需支持匿名访问且不能带参数",
  listing_ozon_public_image_unavailable: "公网配图暂时无法直接下载，请恢复匿名访问后重试提交",
  listing_ozon_public_image_bytes_changed: "公网配图与已审校的文件不一致，请恢复原文件并清理 CDN 缓存后重试",
  listing_ozon_dimensions_invalid: "包装尺寸（长/宽/高）须全部为大于 0 的整数（mm）",
  listing_ozon_weight_invalid: "包装重量须为大于 0 的整数（g）",
  listing_publisher_platform_unsupported: "当前预检暂仅支持 Ozon 平台",
  listing_ozon_credentials_missing: "未配置 Ozon Seller 凭据，暂无法在线查询",
  listing_ozon_read_not_authorized: "当前工作区或店铺没有 Ozon 读取授权",
  listing_ozon_seller_scope_changed: "当前 Ozon 卖家账号或接口地址与原申请不一致，请核对卖家连接和冻结申请",
  listing_ozon_restored_seller_scope_unknown: "请从来源台账找回原卖家账号与提交记录，再核对这条申请",
  listing_ozon_readback_required: "请先查询并核对 Ozon 商品身份",
  listing_ozon_product_id_mismatch: "商品 ID 与最新 Ozon 回读不一致",
  listing_ozon_rejection_evidence_required: "现有回读不足以确认未创建，申请仍需复核",
  listing_ozon_failed_receipt_required: "尚未取得同一导入任务的失败回执，申请仍需复核",
  listing_ozon_categories_unavailable: "Ozon 类目接口暂时不可用，请稍后重试或手工填写 ID",
  listing_ozon_attributes_unavailable: "Ozon 类目属性接口暂时不可用，请稍后重试或手工填写属性",
  listing_ozon_card_unavailable: "Ozon 商品卡核对接口暂时不可用，请稍后重试",
  listing_release_approval_expired: "24 小时批准有效期已过，请重新冻结草稿并发起独立审批",
  listing_release_self_approval: "申请人不能批准自己的上架申请，请由另一位成员审核",
  listing_release_unknown_requires_refresh: "该申请处于结果未知状态，禁止自动重发，请先只读复核并记录核对结论",
  listing_release_state_invalid: "当前申请状态不允许执行该操作，请刷新后重试",
  listing_release_submission_in_progress: "该申请正在等待平台响应，请先只读复核状态",
  listing_release_integrity_failed: "提交内容与冻结快照哈希不一致，请刷新确认",
  listing_preparation_required: "请补齐商品准备包并重新冻结审批",
  listing_preparation_review_required: "独立审核人须先核对商品证据和归档图",
  listing_preparation_changed: "归档图片或上架证据已变化，请重新核对、冻结和审批",
  listing_preparation_busy: "货源图或归档素材正在更新，请等更新完成后重新核对",
  listing_write_not_authorized: "当前申请的店铺写入授权缺失或已变更，请核对授权后重新冻结",
  listing_writes_paused: "上架写入已暂停。你可以查看台账和核对接收端记录",
  listing_release_rejection_reason_required: "请填写驳回或未创建原因",
  listing_release_external_ref_required: "确认已创建时必须填写平台商品 ID",
  listing_publisher_not_configured: "生产上架通道未配置，暂不可执行真实提交",
  listing_publisher_https_required: "生产发布通道必须使用 HTTPS 地址",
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
    const data = JSON.parse(raw) as { detail?: unknown; error?: unknown };
    if (typeof data.detail === "string" && data.detail) return data.detail;
    if (typeof data.error === "string" && data.error) return data.error;
    if (data.detail) return JSON.stringify(data.detail);
  } catch {
    /* ignore */
  }
  return raw || res.statusText || ("请求失败 " + res.status);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(base + path, { credentials: "include", ...init });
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
  approval_expires_at?: string | null;
  approval_expired?: boolean;
  frozen: Record<string, unknown>;
  preparation?: { authorization_version: string | null } | null;
};

export function fetchReleases(limit?: number, signal?: AbortSignal): Promise<{
  items: ListingRelease[];
  publisher_mode: string;
  requires_preparation?: boolean;
  public_media_base_url?: string;
}> {
  return request<{
    items: ListingRelease[];
    publisher_mode: string;
    requires_preparation?: boolean;
    public_media_base_url?: string;
  }>("/api/commerce/listing" + (limit ? `?limit=${limit}` : ""), { signal });
}

export type OzonPriceQuote = {
  listing_id: string;
  store_ref: string;
  product_id: string;
  offer_id: string;
  price: string;
  currency_code: string;
  observed_at: string;
};

export type OzonPriceRelease = Omit<ListingRelease, 'frozen' | 'preparation'> & {
  offer_id: string;
  product_id: string;
  new_price: string;
  currency_code: string;
  created_by: string;
  approved_by?: string;
  preparation: { before: OzonPriceQuote };
  readback?: { latest?: { status: string; price: string; observed_at: string; source_sha256: string } } | null;
  result: { outcome?: string; note?: string; resolved_by?: string; resolved_at?: string };
};

const pricePath = '/api/commerce/ozon-prices';

export function fetchOzonPriceReleases(signal?: AbortSignal, focusId?: string) {
  const query = focusId ? `?${new URLSearchParams({ focus_id: focusId })}` : '';
  return request<{ items: OzonPriceRelease[]; writes_enabled: boolean }>(pricePath + query, { signal });
}

export const quoteOzonPrice = (listingId: string) =>
  post<OzonPriceQuote>(pricePath + '/quote', { listing_id: listingId });

export const freezeOzonPrice = (body: {
  listing_id: string; expected_price: string; new_price: string; idempotency_key: string;
}) => post<OzonPriceRelease>(pricePath + '/freeze', body);

export function changeOzonPriceRelease(
  id: string, action: 'approve' | 'reject' | 'submit' | 'price-readback' | 'resolve',
  body?: { expected_sha: string; idempotency_key: string; reviewed_preparation?: boolean; reason?: string },
) {
  return post<OzonPriceRelease>(`${pricePath}/${encodeURIComponent(id)}/${action}`, body ?? {});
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
  offerId?: string;
  publicMediaBaseUrl?: string;
}

export function resolveMarketplaceImageUrl(value: string, publicMediaBaseUrl?: string): string {
  const raw = value.trim();
  if (!raw) return raw;
  if (/^https?:\/\//i.test(raw)) return raw;
  const publicBase = (publicMediaBaseUrl || "").trim().replace(/\/+$/, "");
  if (raw.startsWith("/api/media/raw/")) {
    if (publicBase.startsWith("https://")) {
      const key = raw.slice("/api/media/raw/".length).split(/[?#]/, 1)[0].replace(/^\/+/, "");
      return `${publicBase}/${key}`;
    }
    // 未配置公网 HTTPS 媒体域名时，不伪装成当前站点 https://<origin>/api/media/raw/...
    // （该代理路由需要会话 Cookie，Ozon 抓取必定 401）；保留原路径让预检准确提示。
    return raw;
  }
  if (raw.startsWith("/media/") && publicBase.startsWith("https://")) {
    const key = raw.slice("/media/".length).replace(/^\/+/, "");
    return `${publicBase}/${key}`;
  }
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://localhost";
  return new URL(raw, origin).toString();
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
    .map((t) => resolveMarketplaceImageUrl(String(t.output_url), options?.publicMediaBaseUrl));

  const fallbackImages =
    renderedImages.length > 0
      ? renderedImages
      : (sku.source_images ?? [])
          .slice(0, 6)
          .map((url) => resolveMarketplaceImageUrl(url, options?.publicMediaBaseUrl));

  const currencyCode = ((options?.currency || "CNY").trim() || "CNY").toUpperCase();
  const offerId = options?.offerId?.trim();
  const baseDraft: Record<string, unknown> = {
    ...(offerId ? { offer_id: offerId } : {}),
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
