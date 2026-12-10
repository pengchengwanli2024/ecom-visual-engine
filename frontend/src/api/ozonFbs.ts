const path = (import.meta.env.VITE_API_BASE ?? '') + '/api/commerce/ozon-fbs';

export interface FbsProduct {
  sku: string;
  offer_id: string;
  name: string;
  quantity: number;
}

export interface FbsPosting {
  posting_number: string;
  status: string;
  substatus: string;
  products: FbsProduct[];
  observed_at: string;
  shipment_date: string;
}

export interface FbsQuote extends FbsPosting {
  store_ref: string;
  snapshot_sha256: string;
  limits: {
    length_mm: string;
    width_mm: string;
    height_mm: string;
    min_weight_g: string;
    max_weight_g: string;
    min_posting_price_rub?: string;
    max_posting_price_rub?: string;
  };
}

export interface FbsBox {
  length_mm: number;
  width_mm: number;
  height_mm: number;
  weight_g: number;
  products: Array<{ sku: string; quantity: number }>;
}

interface FbsEvidence {
  status: 'MATCHED' | 'FAILED' | 'PENDING' | 'MISMATCH';
  postings: FbsPosting[];
}

interface FbsHandover {
  act_id: string;
  document_status: 'ready' | 'in_process' | 'error' | 'cancelled' | 'unknown';
  included_postings: string[];
  missing_postings: string[];
  observed_at: string;
}

interface FbsLabelScan {
  posting_number: string;
  posting_status: string;
  observed_at: string;
}

export interface FbsRelease {
  id: string;
  posting_number: string;
  store_ref: string;
  status: string;
  attempts: number;
  created_at: string;
  created_by: string;
  approved_by?: string;
  approved_at?: string;
  approval_expired?: boolean;
  preview_sha256: string;
  rejection_reason: string;
  preparation: { before: FbsQuote; packages: FbsBox[] };
  readback?: { latest?: FbsEvidence; handover?: FbsHandover; label_scans?: Record<string, FbsLabelScan> };
  result: { resolved_by?: string; resolution_evidence?: { shipment: FbsEvidence } };
}

async function request(endpoint: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(path + endpoint, {
    credentials: 'include', signal,
    ...(body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(typeof data.detail === 'string' ? data.detail : String(response.status));
  }
  return response;
}

export async function readFbsLedger(signal?: AbortSignal, focusId?: string): Promise<{ items: FbsRelease[]; writes_enabled: boolean }> {
  const query = focusId ? `?${new URLSearchParams({ focus_id: focusId })}` : '';
  return (await request(query, undefined, signal)).json();
}

export async function readFbsQuote(postingNumber: string): Promise<FbsQuote> {
  return (await request('/quote', { posting_number: postingNumber })).json();
}

export async function freezeFbs(body: {
  posting_number: string; expected_snapshot_sha256: string; packages: FbsBox[];
  measured_packages: true; idempotency_key: string;
}): Promise<FbsRelease> {
  return (await request('/freeze', body)).json();
}

export type FbsAction = 'approve' | 'reject' | 'submit' | 'shipment-readback' | 'resolve';

export async function actOnFbs(id: string, action: FbsAction, body: Record<string, unknown>): Promise<FbsRelease> {
  return (await request(`/${encodeURIComponent(id)}/${action}`, body)).json();
}

export async function readFbsHandover(id: string, actId: string): Promise<FbsRelease> {
  return (await request(`/${encodeURIComponent(id)}/handover-readback`, { act_id: actId })).json();
}

export async function readFbsLabel(id: string, barcode: string): Promise<{ release: FbsRelease; posting_number: string }> {
  return (await request(`/${encodeURIComponent(id)}/label-readback`, { barcode })).json();
}

export type FbsLabelResult = { status: 'DOWNLOADED' }
  | { status: 'PENDING'; generation: number }
  | { status: 'FAILED'; generation: number; missing_postings: string[] };

export async function downloadFbsLabels(
  release: FbsRelease, postingNumbers: string[], retryGeneration?: number,
): Promise<FbsLabelResult> {
  const response = await request(`/${encodeURIComponent(release.id)}/labels`, {
    posting_numbers: postingNumbers, retry_generation: retryGeneration,
  });
  const contentType = response.headers.get('Content-Type')?.split(';', 1)[0];
  if (contentType === 'application/json') return response.json();
  if (contentType !== 'application/pdf' && contentType !== 'application/zip') throw new Error('ozon_fbs_labels_unavailable');
  const filename = /filename="([A-Za-z0-9_.-]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1];
  const href = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = href;
  link.download = filename ?? `${release.posting_number}-labels.${contentType === 'application/zip' ? 'zip' : 'pdf'}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
  return { status: 'DOWNLOADED' };
}
