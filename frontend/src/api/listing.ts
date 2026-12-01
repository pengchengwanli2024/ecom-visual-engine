const base = import.meta.env.VITE_API_BASE ?? "";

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

type DraftSource = {
  sku_code: string;
  product_name: string;
  tasks?: Array<{
    task_type: string;
    output_url?: string | null;
    slot_index: number;
  }>;
};

export function draftFromSku(sku: DraftSource, price: number): Record<string, unknown> {
  const images = (sku.tasks ?? [])
    .filter((t) => (t.task_type === "main" || t.task_type === "scene") && t.output_url)
    .sort((a, b) => a.slot_index - b.slot_index)
    .slice(0, 6)
    .map((t) => {
      const value = t.output_url as string;
      return /^https?:\/\//i.test(value)
        ? value
        : new URL(value, window.location.origin).toString();
    });
  return {
    offer_id: sku.sku_code,
    sku: sku.sku_code,
    title: sku.product_name,
    name: sku.product_name,
    price,
    currency: "RUB",
    images,
  };
}
