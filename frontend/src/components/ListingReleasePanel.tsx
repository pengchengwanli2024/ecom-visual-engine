import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock3,
  FileLock2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  approveListingRelease,
  fetchListingArtifacts,
  fetchListingReleases,
  fetchOzonAttributeValues,
  fetchOzonCategoryAttributes,
  freezeListingRelease,
  inspectOzonReleaseCard,
  lookupOzonCategories,
  observeOzonListingIdentity,
  preflightListingDraft,
  refreshListingRelease,
  rejectListingRelease,
  resolveListingRelease,
  reviewListingPreparation,
  submitListingRelease,
  type ListingPreflightResponse,
  type ListingPreparationResult,
  type ListingRelease,
  type ListingReleaseList,
  type ListingReleaseStatus,
  type ListingResolutionStatus,
  type OzonCardInspectResponse,
  type OzonCategoryMatch,
  type OzonIdentityObservation,
  type OzonPictureReadback,
  type OzonSaleObservation,
} from '../api/client';
import { RENDER_HISTORY_ARTIFACT } from '../constants/models';
import {
  parseFrozenOzonAttributes,
  parsePositiveIntInput,
  preflightErrorLabel,
  resolveMarketplaceImageUrl,
  serializeOzonAttributes,
  translateOzonError,
  type OzonAttributeDraft,
} from '../api/listing';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { SkuArtifact } from '../types/workbench';

function preparationIssue(code: string): string {
  const [kind, item] = code.split(':', 2);
  const labels: Record<string, string> = {
    listing_preparation_required: '请填写商品准备包',
    listing_preparation_target_required: '请选择平台、店铺和市场',
    candidate_not_found: '准备包中的候选 SKU 不属于当前工作区',
    candidate_sku_mismatch: '准备包中的 SKU 与草稿不一致',
    offer_id_mismatch: '准备包中的商家货号与草稿不一致',
    platform_sku_unverified: '平台 SKU 缺少匹配的回读证据',
    independent_evidence_required: '需补齐两条独立的商品证据',
    independent_quotes_required: '需补齐两家供应商的独立报价',
    ozon_title_name_mismatch: 'Ozon 商品名称必须与已审核的上架标题一致',
    duplicate_evidence_id: '准备包含重复的证据编号',
    lineage_reference_missing: '事实或卖点引用了缺失的证据',
    translation_source_mismatch: '翻译原文与登记的 SHA-256 不一致',
    ozon_russian_copy_required: 'Ozon 草稿需填写俄语文案',
    unique_artifacts_required: '请选择至少一张归档图，每张图只选一次',
    artifact_unavailable: '无法读取归档图片',
    artifact_historical: '历史素材不能用于本次上架',
    artifact_review_required: '归档图片需要通过人工审校',
    artifact_ozon_format_invalid: 'Ozon 配图需为 3:4 的 JPEG 或 PNG',
    draft_images_mismatch: '草稿配图与准备包归档图不一致',
    manual_images_conflict: '手动上传模式与草稿图片链接冲突',
    field_unverified: '最终字段缺少匹配的证据',
    translation_unverified: '最终字段缺少匹配的翻译出处',
    verification_pending: '待核实',
  };
  const itemLabels: Record<string, string> = {
    title: '标题', description: '描述', rights: '素材权利', physical_goods: '实物',
  };
  const label = labels[kind];
  const namedItem = itemLabels[item] ?? item;
  return label ? [label, namedItem].filter(Boolean).join(' · ') : preflightErrorLabel(code);
}

function parsePreparation(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('准备包需要是有效的 JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('准备包需要是一个 JSON 对象');
  }
  return value as Record<string, unknown>;
}

function preparationError(reason: unknown): string {
  if (!(reason instanceof Error)) return '准备包校验失败';
  try {
    const result = JSON.parse(reason.message) as unknown;
    if (Array.isArray(result)) {
      const fields = result.map((issue) => issue.loc?.slice(1).join('.')).filter(Boolean);
      if (fields.length) return `准备包格式有误，请核对 ${fields.slice(0, 5).join('、')}`;
    }
    if (result && typeof result === 'object' && 'issues' in result && Array.isArray(result.issues)) {
      return result.issues.map((issue) => preparationIssue(String(issue))).join('，');
    }
  } catch {
    // Plain-text API errors are already meaningful to the operator.
  }
  return reason.message;
}

const RESOLVE_ERROR_LABELS: Record<string, string> = {
  listing_release_external_ref_required: '已创建必须填平台商品 ID',
  listing_release_rejection_reason_required: '未创建必须填核对到的原因',
  listing_release_resolution_status_invalid: '核对结果只能是「已创建」或「未创建」',
  listing_release_state_invalid: '这份申请已不是「结果未知」，请刷新后重试',
  listing_release_conflict: '该申请已被其他人处理，请刷新后重试',
  listing_release_not_found: '找不到这份上架申请，请刷新列表',
  listing_release_idempotency_conflict: '请求重复或参数冲突，请刷新后重试',
  invalid_note: '备注太长或格式不正确',
  invalid_idempotency_key: '幂等键不合法，请重试',
};

const READBACK_STATUS_LABELS: Record<OzonIdentityObservation['status'], string> = {
  MATCHED: '商品身份匹配',
  NOT_FOUND: '平台未返回该货号',
  AMBIGUOUS: '商品身份待核实',
  MISMATCH: '商品身份不符',
  UNKNOWN: '本次回读未确认',
};

const SALE_STATUS_LABELS: Record<OzonSaleObservation['status'], string> = {
  IN_SALE: 'Seller 列为在售',
  NOT_IN_SALE: 'Seller 未列为在售',
  UNKNOWN: '本次未确认 Seller 在售状态',
};

const MODERATION_LABELS: Record<string, string> = {
  approved: '审核通过',
  pending: '等待审核',
  moderating: '审核中',
  declined: '审核未通过',
};

const PICTURE_STATUS_LABELS: Record<OzonPictureReadback['status'], string> = {
  IDENTITY_REQUIRED: '配图待核对。请先查询并保存商品身份回读。',
  CARD_UNAVAILABLE: '未取得商品卡，配图仍待核对。',
  IDENTITY_MISMATCH: '商品卡 ID 与身份回读不一致。请核对商家货号。',
  UNAVAILABLE: 'Seller 暂未返回该商品的配图结果，请稍后重试。',
  ERRORS: 'Seller 报告配图错误，请在 Seller 后台查看详情。',
  NO_PHOTOS: 'Seller 暂未返回商品图片。',
  OBSERVED: 'Seller 已返回商品图片。',
  COUNT_MATCHED: 'Seller 返回的图片数量与本申请一致，请在后台核对主图和顺序。',
  COUNT_MISMATCH: 'Seller 返回的图片数量与本申请不一致。',
};

const READBACK_REASON_LABELS: Record<string, string> = {
  unexpected_response: '平台响应格式异常',
  multiple_products_returned: '平台返回多条商品记录',
  missing_offer_id: '平台未返回商家货号',
  offer_id_mismatch: '商家货号与冻结记录不符',
  product_id_missing_or_conflicting: '平台商品 ID 缺失或有冲突',
  product_id_mismatch: '平台商品 ID 与历史证据不符',
  platform_sku_mismatch: '平台 SKU 与已核实记录不符',
  platform_sku_missing_or_ambiguous: '平台 SKU 缺失或无法唯一确认',
  incomplete_list: 'Seller 返回的在售列表不完整',
  product_identity_mismatch: '在售记录与已核对的商品不符',
  seller_signals_conflict: 'Seller 返回的在售状态和商品资料不一致',
  seller_api_error: 'Ozon 未能完成查询',
  seller_api_unavailable: '暂无法连接 Ozon',
  invalid_json: 'Ozon 返回了无法解析的内容',
};

/** 把后端错误码/403 JSON 折叠成运营能看懂的中文。 */
function resolveErrorMessage(message: string): string {
  const text = message.trim();
  const direct = RESOLVE_ERROR_LABELS[text];
  if (direct) return direct;
  const matched = Object.keys(RESOLVE_ERROR_LABELS).find((code) => text.includes(code));
  if (matched) return RESOLVE_ERROR_LABELS[matched];
  if (text.includes('required_role') || text.includes('"error"')) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown; required_role?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.required_role
          ? `${parsed.error}（需要 ${String(parsed.required_role)} 及以上角色）`
          : parsed.error;
      }
    } catch {
      /* not JSON */
    }
  }
  return translateOzonError(new Error(text), '记录核对结果失败');
}

const STATUS_LABELS: Record<ListingReleaseStatus, string> = {
  FROZEN: '已冻结，待批准',
  APPROVED: '已批准，待提交',
  SUBMITTING: '正在等待平台回执',
  CONFIRMED: '平台已确认',
  SIMULATED: '本地模拟完成',
  UNKNOWN: '结果未知，仅可复核',
  REJECTED: '已驳回',
};

const STATUS_DOTS: Record<ListingReleaseStatus, string> = {
  FROZEN: 'bg-[#2563EB]',
  APPROVED: 'bg-[#16A34A]',
  SUBMITTING: 'bg-[#2563EB]',
  CONFIRMED: 'bg-[#16A34A]',
  SIMULATED: 'bg-[#2563EB]',
  UNKNOWN: 'bg-[#DC2626]',
  REJECTED: 'bg-[var(--ef-ink-muted)]',
};

function requiresRestoreReview(release: ListingRelease | null): boolean {
  return release?.status === 'UNKNOWN' && release.result.outcome === 'unknown_after_restore';
}

function listingStatusLabel(release: ListingRelease): string {
  if (requiresRestoreReview(release)) return '恢复后待核对';
  if (release.platform === 'ozon') {
    if (release.status === 'CONFIRMED') return '商品身份已核对';
    if (release.status === 'UNKNOWN') {
      const receipt = release.result.ozon_submission_receipt?.status;
      if (receipt === 'CONFIRMED') return '导入已受理，待商品回读';
      if (receipt === 'REJECTED') return '导入失败，待商品复核';
    }
  }
  return STATUS_LABELS[release.status];
}

function actionKey(action: string): string {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${action}:${suffix}`;
}

function shortSha(value: string): string {
  return value ? `${value.slice(0, 10)}…${value.slice(-6)}` : '—';
}

function releaseSku(release: ListingRelease): string {
  return String(release.frozen.sku || '未关联候选 SKU');
}

function releaseTitle(release: ListingRelease): string {
  return String(release.frozen.title || release.frozen.name || releaseSku(release));
}

export function ListingReleasePanel({ initialReleaseId, onPriceRequest }: {
  initialReleaseId?: string;
  onPriceRequest?: (listingId: string) => void;
} = {}) {
  const skus = useWorkbenchStore((state) => state.skus);
  const tasks = useWorkbenchStore((state) => state.tasks);
  const currentUser = useWorkbenchStore((state) => state.currentUser);
  const setNotice = useWorkbenchStore((state) => state.setNotice);
  const [data, setData] = useState<ListingReleaseList | null>(null);
  const [selectedId, setSelectedId] = useState(initialReleaseId ?? '');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [skuId, setSkuId] = useState(skus[0]?.id || '');
  const [ozonOfferId, setOzonOfferId] = useState('');
  const [title, setTitle] = useState(skus[0]?.product_name || '');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState('RUB');
  const [platform, setPlatform] = useState('ozon');
  const [storeRef, setStoreRef] = useState('primary-store');
  const [market, setMarket] = useState('RU');
  const [ozonCategoryId, setOzonCategoryId] = useState('');
  const [ozonTypeId, setOzonTypeId] = useState('');
  const [ozonQuery, setOzonQuery] = useState('');
  const [ozonSearching, setOzonSearching] = useState(false);
  const [ozonResults, setOzonResults] = useState<OzonCategoryMatch[] | null>(null);
  const [ozonLookupError, setOzonLookupError] = useState('');
  const [imagesManual, setImagesManual] = useState(false);
  const [ozonDepth, setOzonDepth] = useState('');
  const [ozonWidth, setOzonWidth] = useState('');
  const [ozonHeight, setOzonHeight] = useState('');
  const [ozonWeight, setOzonWeight] = useState('');
  const [ozonVat, setOzonVat] = useState('');
  const vatId = useId();
  const vatHelpId = vatId + '-hint';
  const targetFieldsSet = useRef(false);
  const [ozonAttributes, setOzonAttributes] = useState<OzonAttributeDraft[]>([]);
  const [ozonAttrsLoading, setOzonAttrsLoading] = useState(false);
  const [ozonAttrsError, setOzonAttrsError] = useState('');
  const [ozonCardInspect, setOzonCardInspect] =
    useState<OzonCardInspectResponse | null>(null);
  const [ozonCardLoading, setOzonCardLoading] = useState(false);
  const [ozonCardError, setOzonCardError] = useState('');
  const ozonCardRequest = useRef<AbortController | null>(null);
  const [observingIdentity, setObservingIdentity] = useState(false);
  const [identityError, setIdentityError] = useState<{ releaseId: string; message: string } | null>(null);
  const [preflighting, setPreflighting] = useState(false);
  const [preflightResult, setPreflightResult] =
    useState<ListingPreflightResponse | null>(null);
  const [preparationText, setPreparationText] = useState('');
  const [listingDescription, setListingDescription] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<SkuArtifact[]>([]);
  const [loadedArtifactKey, setLoadedArtifactKey] = useState('');
  const [artifactLoadError, setArtifactLoadError] = useState('');
  const [reviewingPreparation, setReviewingPreparation] = useState(false);
  const [preparationResult, setPreparationResult] =
    useState<{ request: string; artifactKey: string; result: ListingPreparationResult } | null>(null);
  const [reviewedReleaseId, setReviewedReleaseId] = useState('');
  const [releaseActionError, setReleaseActionError] = useState<{ releaseId: string; message: string } | null>(null);
  const [note, setNote] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolveStatus, setResolveStatus] =
    useState<ListingResolutionStatus>('CONFIRMED');
  const [resolveExternalRef, setResolveExternalRef] = useState('');
  const [resolveReason, setResolveReason] = useState('');
  const [resolveNote, setResolveNote] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState('');

  const sku = useMemo(
    () => (skuId ? skus.find((item) => item.id === skuId) || null : null),
    [skuId, skus]
  );
  const mediaReviewVersion = useWorkbenchStore((state) => state.mediaReviewVersions[skuId]);
  const sseConnectionVersion = useWorkbenchStore((state) => state.sseConnectionVersion);
  const listingReleaseVersion = useWorkbenchStore((state) => state.listingReleaseVersion);
  const listRequest = useRef<AbortController | null>(null);
  const hasLoadedList = useRef(false);
  const artifactKey = JSON.stringify([skuId, sku?.source_images[0]?.split('?')[0], mediaReviewVersion, sseConnectionVersion]);
  const artifactsLoaded = loadedArtifactKey === artifactKey;
  const releases = data?.items || [];
  const selected =
    releases.find((item) => item.id === selectedId) ?? (initialReleaseId ? null : releases[0] ?? null);
  const requiresPreparation = Boolean(data?.requires_preparation);
  const target = data?.submission_target;
  const isOzonRelease = selected?.platform === 'ozon';
  const restoreReview = requiresRestoreReview(selected);
  const missingRestoredImportTask = restoreReview && isOzonRelease && !selected.result.ozon_import_task_id;
  const showOzonReadback = isOzonRelease && (selected.attempts > 0 || restoreReview)
    && ['CONFIRMED', 'UNKNOWN', 'REJECTED'].includes(selected.status);
  const canReview = Boolean(currentUser && currentUser.role !== 'viewer');
  const submissionReceipt = isOzonRelease ? selected.result.ozon_submission_receipt : undefined;
  const latestIdentity = selected?.readback?.latest;
  const lastMatchedIdentity = selected?.readback?.last_match;
  const latestSale = latestIdentity?.status === 'MATCHED' ? latestIdentity.availability : undefined;
  const saleNotes = latestSale ? [
    latestSale.moderation_status && (MODERATION_LABELS[latestSale.moderation_status.toLowerCase()]
      ?? `审核状态 ${latestSale.moderation_status}`),
    latestSale.has_price === false && '缺少售价',
    latestSale.has_stock === false && '无库存',
    latestSale.archived && '已归档',
  ].filter(Boolean).join(' · ') : '';
  const inspectedCard = ozonCardInspect?.release_id === selected?.id ? ozonCardInspect : null;
  const inspectedPictures = inspectedCard?.pictures;
  const pictureCounts = inspectedPictures ? [
    inspectedPictures.actual_count !== null && `回读 ${inspectedPictures.actual_count} 张`,
    inspectedPictures.expected_count !== null && `本申请 ${inspectedPictures.expected_count} 张`,
    inspectedPictures.error_count && `${inspectedPictures.error_count} 条配图错误`,
  ].filter(Boolean).join(' · ') : '';
  const confirmedProductId = isOzonRelease
    ? (latestIdentity?.status === 'MATCHED' ? latestIdentity.product_id ?? '' : '')
    : resolveExternalRef.trim();
  const canRecordResolution = resolveStatus === 'CONFIRMED'
    ? Boolean(confirmedProductId)
    : Boolean(resolveReason.trim() && (!isOzonRelease
      || (latestIdentity?.status === 'NOT_FOUND' && !lastMatchedIdentity && !missingRestoredImportTask)));

  useEffect(() => {
    if (!skuId) return;
    setArtifactLoadError('');
    const controller = new AbortController();
    void fetchListingArtifacts(skuId, controller.signal).then((rows) => {
      if (controller.signal.aborted) return;
      setArtifacts(rows);
      setLoadedArtifactKey(artifactKey);
    }).catch(() => {
      if (!controller.signal.aborted) setArtifactLoadError('归档图读取失败，请切换 SKU 后重试');
    });
    return () => controller.abort();
  }, [skuId, artifactKey]);

  const load = useCallback(async ({ background = false, preferredId }: {
    background?: boolean;
    preferredId?: string;
  } = {}) => {
    if (preferredId) setSelectedId(preferredId);
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    const quiet = background && hasLoadedList.current;
    if (!quiet) {
      setLoading(true);
      setError('');
    }
    try {
      const next = await fetchListingReleases(controller.signal, preferredId ?? initialReleaseId);
      if (controller.signal.aborted) return;
      hasLoadedList.current = true;
      setData(next);
      if (!targetFieldsSet.current && next.submission_target) {
        const defaults = next.submission_target;
        targetFieldsSet.current = true;
        setPlatform(defaults.platform);
        setMarket(defaults.market);
        setStoreRef(defaults.store_ref);
        if (defaults.currency) setCurrency(defaults.currency);
      }
      setSelectedId((current) => (current && current === initialReleaseId) || next.items.some((item) => item.id === current)
        ? current : next.items[0]?.id || '');
    } catch (reason) {
      if (!controller.signal.aborted && !quiet) setError(translateOzonError(reason, '上架申请加载失败'));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [initialReleaseId]);

  useEffect(() => {
    void load({ background: true });
    return () => listRequest.current?.abort();
  }, [listingReleaseVersion, load, sseConnectionVersion]);

  const skipNextSkuTitleSyncRef = useRef(false);
  const skuTitle = sku?.product_name;

  useEffect(() => {
    if (!skuId && skus[0]) setSkuId(skus[0].id);
  }, [skuId, skus]);

  useEffect(() => {
    if (skipNextSkuTitleSyncRef.current) {
      skipNextSkuTitleSyncRef.current = false;
    } else if (skuTitle) {
      setTitle(skuTitle);
    }
    setPreflightResult(null);
  }, [skuId, skuTitle]);

  useEffect(() => {
    setPreflightResult(null);
  }, [platform]);

  useEffect(() => {
    // 切换申请时收起并清空上一次的核对结论草稿。
    setResolveOpen(false);
    setResolveStatus('CONFIRMED');
    setResolveExternalRef('');
    setResolveReason('');
    setResolveNote('');
    setResolveError('');
  }, [selectedId]);

  useEffect(() => {
    setOzonCardInspect(null);
    setOzonCardError('');
    setOzonCardLoading(false);
    return () => ozonCardRequest.current?.abort();
  }, [selected?.id, latestIdentity?.observed_at]);

  const run = async (name: string, operation: () => Promise<ListingRelease>) => {
    const releaseId = selected?.id;
    setBusy(name);
    setError('');
    setReleaseActionError(null);
    try {
      const result = await operation();
      await load({ preferredId: result.id });
      setNotice?.({
        type: 'info',
        text: `${releaseSku(result)}：${listingStatusLabel(result)}`,
      });
    } catch (reason) {
      if (name === 'freeze') {
        setError(preparationError(reason));
      } else if (releaseId) {
        setReleaseActionError({ releaseId, message: translateOzonError(reason, '操作失败') });
      }
    } finally {
      setBusy('');
    }
  };

  const buildListingDraft = (
    numericPrice: number | null,
    preparation?: Record<string, unknown>,
  ): Record<string, unknown> => {
    const activeSku = sku;
    const isOzon = platform === 'ozon';
    const hasDimensions = Boolean(
      ozonDepth.trim() || ozonWidth.trim() || ozonHeight.trim()
    );
    const hasWeight = Boolean(ozonWeight.trim());
    const depth = parsePositiveIntInput(ozonDepth);
    const width = parsePositiveIntInput(ozonWidth);
    const height = parsePositiveIntInput(ozonHeight);
    const weight = parsePositiveIntInput(ozonWeight);
    const serializedAttributes = isOzon ? serializeOzonAttributes(ozonAttributes) : [];
    const publicMediaBase = data?.public_media_base_url;
    const skuRenderedImages = activeSku
      ? tasks
          .filter(
            (t) =>
              t.sku_id === activeSku.id &&
              (t.task_type === 'main' || t.task_type === 'scene') &&
              Boolean(t.output_url)
          )
          .sort((a, b) => a.slot_index - b.slot_index)
          .slice(0, 6)
          .map((t) => resolveMarketplaceImageUrl(String(t.output_url), publicMediaBase))
      : [];
    const preparedImages = Array.isArray(preparation?.artifact_ids) && artifactsLoaded
      ? preparation.artifact_ids.flatMap((id: unknown) => {
        const artifact = artifacts.find((item) => item.id === id && item.artifact_type !== RENDER_HISTORY_ARTIFACT);
        if (!artifact) return [];
        return [artifact.url.startsWith('/media/') || !publicMediaBase
          ? artifact.url
          : resolveMarketplaceImageUrl(artifact.url, publicMediaBase)];
      }) : [];
    const draftImages = preparation ? preparedImages : skuRenderedImages.length > 0
        ? skuRenderedImages
        : (activeSku?.source_images || []).map((url) =>
            resolveMarketplaceImageUrl(url, publicMediaBase)
          );
    const description = listingDescription ?? (
      (preparation && isOzon ? activeSku?.localized_copy?.ru?.selling_points : activeSku?.selling_points) ?? []
    ).join('\n');
    const sellingPoints = listingDescription !== null || (preparation && isOzon)
      ? description.split('\n').map((line) => line.trim()).filter(Boolean)
      : activeSku?.selling_points || [];

    return {
      schema: 'listing-draft-v1',
      sku: activeSku?.sku_code || '',
      title: title.trim(),
      description: description.trim(),
      price: isOzon && numericPrice !== null ? price.trim() : numericPrice,
      currency,
      ...(isOzon && imagesManual ? { images_manual: true } : { images: draftImages }),
      selling_points: sellingPoints,
      target_language: isOzon && preparation ? 'ru' : activeSku?.target_lang || 'en',
      brand_id: activeSku?.brand_id || null,
      ...((isOzon || preparation) && ozonOfferId.trim() ? { offer_id: ozonOfferId.trim() } : {}),
      ...(isOzon
        ? {
            description_category_id: ozonCategoryId.trim(),
            type_id: ozonTypeId.trim(),
            ...(serializedAttributes.length > 0
              ? { attributes: serializedAttributes }
              : {}),
            ...(hasDimensions
              ? {
                  dimensions: {
                    depth: depth && Number.isFinite(depth) ? depth : 0,
                    width: width && Number.isFinite(width) ? width : 0,
                    height: height && Number.isFinite(height) ? height : 0,
                  },
                }
              : {}),
            ...(hasWeight
              ? { weight: weight && Number.isFinite(weight) ? weight : 0 }
              : {}),
            ...(ozonVat.trim() ? { vat: ozonVat.trim().replace(',', '.') } : {}),
          }
        : {}),
    };
  };

  const lookupOzon = async () => {
    const query = ozonQuery.trim();
    if (!query) {
      setOzonLookupError('请输入类目关键词（如 scarf、шарф）');
      return;
    }
    setOzonSearching(true);
    setOzonLookupError('');
    try {
      const response = await lookupOzonCategories({ query, limit: 10 });
      setOzonResults(response.items);
    } catch (reason) {
      setOzonLookupError(translateOzonError(reason, '类目查询失败'));
    } finally {
      setOzonSearching(false);
    }
  };

  const loadRequiredOzonAttributes = async () => {
    const catId = parsePositiveIntInput(ozonCategoryId);
    const typeId = parsePositiveIntInput(ozonTypeId);
    if (
      catId === null ||
      typeId === null ||
      !Number.isFinite(catId) ||
      !Number.isFinite(typeId)
    ) {
      setOzonAttrsError('请先填写或查询有效的 Ozon 类目 ID 与类型 ID');
      return;
    }
    setOzonAttrsLoading(true);
    setOzonAttrsError('');
    try {
      const res = await fetchOzonCategoryAttributes({
        description_category_id: catId,
        type_id: typeId,
        required_only: true,
      });
      setOzonAttributes((prev) => {
        const existingById = new Map(prev.map((row) => [row.attributeId, row]));
        return res.items.map((attr) => {
          const prevRow = existingById.get(String(attr.id));
          return {
            key: `attr-${attr.id}`,
            attributeId: String(attr.id),
            name: attr.name,
            isRequired: attr.is_required,
            dictionaryId: attr.dictionary_id,
            value: prevRow?.value || '',
            dictionaryValueId: prevRow?.dictionaryValueId || '',
            dictQuery: prevRow?.dictQuery || '',
            dictSearching: false,
            dictOptions: null,
            dictError: '',
          };
        });
      });
    } catch (reason) {
      setOzonAttrsError(translateOzonError(reason, '加载类目属性失败'));
    } finally {
      setOzonAttrsLoading(false);
    }
  };

  const addManualOzonAttribute = () => {
    setOzonAttributes((prev) => [
      ...prev,
      {
        key: `manual-${Date.now()}-${prev.length}`,
        attributeId: '',
        name: '自定义属性',
        isRequired: false,
        dictionaryId: 0,
        value: '',
        dictionaryValueId: '',
        dictQuery: '',
        dictSearching: false,
        dictOptions: null,
        dictError: '',
      },
    ]);
  };

  const updateAttributeRow = (key: string, patch: Partial<OzonAttributeDraft>) => {
    setOzonAttributes((prev) =>
      prev.map((row) => (row.key === key ? { ...row, ...patch } : row))
    );
    setPreflightResult(null);
  };

  const lookupAttributeDictionary = async (row: OzonAttributeDraft) => {
    const catId = parsePositiveIntInput(ozonCategoryId);
    const typeId = parsePositiveIntInput(ozonTypeId);
    const attrId = parsePositiveIntInput(row.attributeId);
    if (
      catId === null ||
      typeId === null ||
      attrId === null ||
      !Number.isFinite(catId) ||
      !Number.isFinite(typeId) ||
      !Number.isFinite(attrId)
    ) {
      updateAttributeRow(row.key, { dictError: '缺少有效类目/属性 ID' });
      return;
    }
    updateAttributeRow(row.key, { dictSearching: true, dictError: '' });
    try {
      const res = await fetchOzonAttributeValues({
        description_category_id: catId,
        type_id: typeId,
        attribute_id: attrId,
        query: row.dictQuery.trim(),
        limit: 12,
      });
      updateAttributeRow(row.key, { dictSearching: false, dictOptions: res.items });
    } catch (reason) {
      updateAttributeRow(row.key, {
        dictSearching: false,
        dictError: translateOzonError(reason, '字典查询失败'),
      });
    }
  };

  const inspectOzonCard = async () => {
    if (!selected || selected.platform !== 'ozon') return;
    ozonCardRequest.current?.abort();
    const controller = new AbortController();
    ozonCardRequest.current = controller;
    setOzonCardLoading(true);
    setOzonCardError('');
    setOzonCardInspect(null);
    try {
      const res = await inspectOzonReleaseCard(selected.id, controller.signal);
      if (!controller.signal.aborted) setOzonCardInspect(res);
    } catch (reason) {
      if (!controller.signal.aborted) setOzonCardError(translateOzonError(reason, '核对 Ozon 卡片失败'));
    } finally {
      if (!controller.signal.aborted) setOzonCardLoading(false);
      if (ozonCardRequest.current === controller) ozonCardRequest.current = null;
    }
  };

  const observeOzonIdentity = async () => {
    if (!selected || !showOzonReadback) return;
    setObservingIdentity(true);
    setIdentityError(null);
    try {
      const result = await observeOzonListingIdentity(selected.id);
      setData((current) => current && {
        ...current,
        items: current.items.map((item) => item.id === result.release_id
          ? { ...item, readback: result.readback }
          : item),
      });
    } catch (reason) {
      setIdentityError({
        releaseId: selected.id,
        message: translateOzonError(reason, '保存 Ozon 回读失败'),
      });
    } finally {
      setObservingIdentity(false);
    }
  };

  const runPreflight = async () => {
    if (!sku) {
      setError('请先选择 SKU');
      return;
    }
    setPreflighting(true);
    setError('');
    try {
      const numericPrice = price.trim() ? Number(price) : null;
      const draft = buildListingDraft(
        numericPrice !== null && Number.isFinite(numericPrice) ? numericPrice : null,
        parsePreparation(preparationText),
      );
      const result = await preflightListingDraft({ platform, store_ref: storeRef, market, draft });
      setPreflightResult(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '预检失败');
    } finally {
      setPreflighting(false);
    }
  };

  const draftRequest = (preparation?: Record<string, unknown>) => {
    const numericPrice = price.trim() ? Number(price) : null;
    return {
      platform,
      store_ref: storeRef,
      market: market.toUpperCase(),
      draft: buildListingDraft(
        numericPrice !== null && Number.isFinite(numericPrice) ? numericPrice : null,
        preparation,
      ),
      preparation,
    };
  };

  let currentPreparationResult: ListingPreparationResult | null = null;
  if (preparationResult?.artifactKey === artifactKey) {
    try {
      if (JSON.stringify(draftRequest(parsePreparation(preparationText))) === preparationResult.request) {
        currentPreparationResult = preparationResult.result;
      }
    } catch {
      // A format error is announced when the operator requests validation.
    }
  }

  const prepareTemplate = () => {
    if (!sku) return;
    const pack = {
      schema: 'ecomflow-listing-prep-v1',
      candidate: { sku_id: sku.id, candidate_sku: sku.sku_code },
      offer_id: ozonOfferId.trim(),
      evidence: [],
      supplier_quotes: [],
      translations: [],
      lineage: { facts: [], claims: [], fields: [] as Record<string, unknown>[] },
      verification: {
        rights: { status: 'pending', evidence_ids: [] },
        physical_goods: { status: 'pending', evidence_ids: [] },
      },
      artifact_ids: artifactsLoaded
        ? artifacts.filter((item) => item.artifact_type !== 'external_video'
          && item.artifact_type !== RENDER_HISTORY_ARTIFACT && item.source_current !== false
          && item.media_review?.status === 'APPROVED')
          .slice(0, 6).map((item) => item.id)
        : [],
    };
    const draft = buildListingDraft(null, pack);
    const fields = { title: draft.title, description: draft.description } as Record<string, unknown>;
    if (Array.isArray(draft.selling_points)) {
      draft.selling_points.forEach((point, index) => { fields[`selling_points.${index}`] = point; });
    }
    pack.lineage.fields = Object.entries(fields).map(([id, text]) => ({
      id, text, claim_ids: [], translation_ids: [],
    }));
    setPreparationText(JSON.stringify(pack, null, 2));
  };

  const reviewPreparation = async () => {
    setError('');
    setReviewingPreparation(true);
    try {
      const payload = draftRequest(parsePreparation(preparationText));
      setPreparationResult({
        request: JSON.stringify(payload),
        artifactKey,
        result: await reviewListingPreparation(payload),
      });
    } catch (reason) {
      setError(preparationError(reason));
    } finally {
      setReviewingPreparation(false);
    }
  };

  const freeze = async (event: FormEvent) => {
    event.preventDefault();
    if (!sku) {
      setError('请先选择 SKU');
      return;
    }
    const numericPrice = Number(price);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setError('请填写大于 0 的售价');
      return;
    }
    if (platform === 'ozon') {
      if (
        (data?.publisher_mode === 'ozon' || data?.publisher_mode === 'unavailable') &&
        !ozonOfferId.trim()
      ) {
        setError(preflightErrorLabel('listing_ozon_offer_id_missing'));
        return;
      }
      const hasDimensions = Boolean(
        ozonDepth.trim() || ozonWidth.trim() || ozonHeight.trim()
      );
      if (hasDimensions) {
        const depth = parsePositiveIntInput(ozonDepth);
        const width = parsePositiveIntInput(ozonWidth);
        const height = parsePositiveIntInput(ozonHeight);
        if (
          depth === null ||
          width === null ||
          height === null ||
          !Number.isFinite(depth) ||
          !Number.isFinite(width) ||
          !Number.isFinite(height)
        ) {
          setError('包装尺寸（长/宽/高）若填写，须全部为大于 0 的整数（mm）');
          return;
        }
      }
      if (ozonWeight.trim()) {
        const weight = parsePositiveIntInput(ozonWeight);
        if (weight === null || !Number.isFinite(weight)) {
          setError('包装重量若填写，须为大于 0 的整数（g）');
          return;
        }
      }
    }
    let preparation;
    try {
      preparation = parsePreparation(preparationText);
      if (requiresPreparation && !preparation) throw new Error('冻结前请填写商品准备包');
    } catch (reason) {
      setError(preparationError(reason));
      return;
    }
    await run('freeze', () =>
      freezeListingRelease({
        ...draftRequest(preparation),
        idempotency_key: actionKey('freeze'),
        note,
      })
    );
  };

  const approve = () => {
    if (!selected) return;
    void run('approve', () =>
      approveListingRelease(selected.id, {
        expected_sha: selected.preview_sha256,
        idempotency_key: actionKey('approve'),
        note: reviewNote,
        reviewed_preparation: selected.preparation ? reviewedReleaseId === selected.id : undefined,
      })
    );
  };

  const reject = () => {
    if (!selected) return;
    if (!rejectReason.trim()) {
      setError('请填写驳回原因');
      return;
    }
    void run('reject', () =>
      rejectListingRelease(selected.id, {
        expected_sha: selected.preview_sha256,
        idempotency_key: actionKey('reject'),
        reason: rejectReason.trim(),
      })
    );
  };

  const recordResolution = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || selected.status !== 'UNKNOWN' || !canReview || !canRecordResolution || observingIdentity) return;
    const reason = resolveReason.trim();
    const extraNote = resolveNote.trim();
    // 后端 REJECTED 的 note 就是拒绝原因；选填备注拼在后面。
    const notePayload =
      resolveStatus === 'REJECTED'
        ? extraNote
          ? `${reason}\n备注：${extraNote}`
          : reason
        : extraNote;
    setResolving(true);
    setResolveError('');
    try {
      const result = await resolveListingRelease(selected.id, {
        status: resolveStatus,
        idempotency_key: actionKey('resolve'),
        ...(resolveStatus === 'CONFIRMED' ? { external_ref: confirmedProductId } : {}),
        ...(notePayload ? { note: notePayload.slice(0, 1000) } : {}),
      });
      setResolveOpen(false);
      setResolveExternalRef('');
      setResolveReason('');
      setResolveNote('');
      await load({ preferredId: result.id });
      setNotice?.({
        type: 'info',
        text: `${releaseSku(result)}：${listingStatusLabel(result)}`,
      });
    } catch (reason) {
      setResolveError(
        resolveErrorMessage(
          reason instanceof Error ? reason.message : '记录核对结果失败'
        )
      );
    } finally {
      setResolving(false);
    }
  };

  const submit = () => {
    if (!selected) return;
    void run('submit', () =>
      submitListingRelease(selected.id, {
        expected_sha: selected.preview_sha256,
        payload: selected.frozen,
        idempotency_key: actionKey('submit'),
      })
    );
  };

  const refresh = () => {
    if (!selected) return;
    void run('refresh', () => refreshListingRelease(selected.id));
  };

  const isCreator = Boolean(
    selected && currentUser && selected.created_by === currentUser.id
  );

  const selectedApprovalExpired = Boolean(
    selected &&
      selected.status === 'APPROVED' &&
      (selected.approval_expired ||
        (selected.approval_expires_at &&
          Number.isFinite(Date.parse(selected.approval_expires_at)) &&
          Date.parse(selected.approval_expires_at) <= Date.now()))
  );
  const submissionBlocked = data?.listing_writes_enabled === false
    || (requiresPreparation && (!data?.external_execution_allowed || !selected?.preparation?.authorization_version));

  const loadSelectedIntoForm = () => {
    if (!selected) return;
    const frozen = selected.frozen || {};
    const targetCode = String(frozen.sku || '').trim();
    const matchedSku = skus.find((item) => item.sku_code === targetCode) || null;
    if (matchedSku) {
      if (matchedSku.id !== sku?.id) {
        skipNextSkuTitleSyncRef.current = true;
        setSkuId(matchedSku.id);
      }
    } else if (targetCode) {
      setSkuId('');
      setError(`原草稿关联的候选 SKU（${targetCode}）已不存在，请重新选择候选 SKU 后再冻结`);
    }

    targetFieldsSet.current = true;
    setPlatform(selected.platform);
    setOzonOfferId(selected.platform === 'ozon' ? String(frozen.offer_id ?? '') : '');
    setMarket(selected.market);
    setStoreRef(selected.store_ref);
    setNote(selected.note || '');
    setTitle(String(frozen.title || frozen.name || matchedSku?.product_name || ''));
    setListingDescription(selected.preparation ? String(frozen.description ?? '') : null);
    setPreparationText(selected.preparation ? JSON.stringify(selected.preparation.input, null, 2) : '');
    setPrice(frozen.price != null ? String(frozen.price) : '');
    setCurrency(String(frozen.currency || '').toUpperCase());

    if (selected.platform === 'ozon') {
      setOzonCategoryId(
        frozen.description_category_id != null
          ? String(frozen.description_category_id)
          : ''
      );
      setOzonTypeId(frozen.type_id != null ? String(frozen.type_id) : '');
      setImagesManual(Boolean(frozen.images_manual));
      const dims =
        frozen.dimensions && typeof frozen.dimensions === 'object'
          ? (frozen.dimensions as Record<string, unknown>)
          : null;
      setOzonDepth(dims?.depth != null ? String(dims.depth) : '');
      setOzonWidth(dims?.width != null ? String(dims.width) : '');
      setOzonHeight(dims?.height != null ? String(dims.height) : '');
      setOzonWeight(frozen.weight != null ? String(frozen.weight) : '');
      setOzonVat(frozen.vat != null ? String(frozen.vat) : '');
      setOzonAttributes(parseFrozenOzonAttributes(frozen.attributes));
    } else {
      setOzonCategoryId('');
      setOzonTypeId('');
      setImagesManual(false);
      setOzonDepth('');
      setOzonWidth('');
      setOzonHeight('');
      setOzonWeight('');
      setOzonVat('');
      setOzonAttributes([]);
    }

    setPreflightResult(null);
    setError('');
    setOzonAttrsError('');
    setOzonLookupError('');
    setNotice?.({
      type: 'info',
      text: '已将历史草稿载入创建表单，请核对修改后重新预检并冻结',
    });
  };

  return (
    <div className="grid min-h-0 flex-1 items-start gap-5 xl:grid-cols-[minmax(0,0.95fr)_minmax(420px,1.05fr)]">
      <div className="space-y-4">
        <form
          onSubmit={freeze}
          className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-[var(--ef-ink)]">创建上架申请</h2>
            <FileLock2 className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
          </div>

          <div role="status">
            {(data?.publisher_mode === 'ozon' || data?.publisher_mode === 'external') && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] px-3 py-2.5 text-[11px] leading-5 text-[var(--ef-verified)]">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {data.publisher_mode === 'ozon' ? '已配置 Ozon 直连。' : '已配置上架网关。'}
                  {target
                    ? `授权店铺 ${target.store_ref} · ${target.market}${target.currency ? ` · ${target.currency}` : ''}`
                    : data.listing_writes_enabled === false ? '上架写入已暂停，仍可查看台账和核对回执。'
                      : data.external_execution_allowed ? '提交前核对授权版本与独立批准。' : '当前工作区缺少可用的店铺提交配置。'}
                </span>
              </div>
            )}
            {(data?.publisher_mode === 'simulated' || data?.publisher_mode === 'unavailable') && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-2.5 text-[11px] leading-5 text-[var(--ef-ink-secondary)]">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" aria-hidden="true" />
                <span>
                  {data.listing_writes_enabled === false
                    ? '上架写入已暂停，仍可查看台账和核对回执。'
                    : data.publisher_mode === 'unavailable'
                    ? '生产提交网关未配置，当前只能准备和审批草稿。'
                    : '当前为本地模拟，提交结果只记录在工作台。'}
                </span>
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">候选 SKU</span>
              <select
                value={sku?.id || ''}
                onChange={(event) => {
                  setSkuId(event.target.value);
                  setOzonOfferId('');
                  setListingDescription(null);
                }}
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
              >
                {skus.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.sku_code} · {item.product_name}
                  </option>
                ))}
              </select>
            </label>
            {(platform === 'ozon' || requiresPreparation || Boolean(preparationText)) && (
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">{platform === 'ozon' ? 'Ozon 商家货号' : '商家货号'}</span>
                <input
                  value={ozonOfferId}
                  onChange={(event) => {
                    setOzonOfferId(event.target.value);
                    setPreflightResult(null);
                  }}
                  placeholder="offer_id"
                  className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] outline-none focus:border-[var(--ef-accent)]"
                />
              </label>
            )}
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">上架标题</span>
              <input
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                  setPreflightResult(null);
                }}
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">售价</span>
              <input
                aria-label="上架售价"
                type="number"
                min="0.01"
                step="0.01"
                value={price}
                onChange={(event) => {
                  targetFieldsSet.current = true;
                  setPrice(event.target.value);
                  setPreflightResult(null);
                }}
                placeholder="必填"
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">币种</span>
              <input
                value={currency}
                maxLength={3}
                onChange={(event) => {
                  targetFieldsSet.current = true;
                  setCurrency(event.target.value.toUpperCase());
                  setPreflightResult(null);
                }}
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs uppercase text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">平台</span>
              <select
                value={platform}
                onChange={(event) => {
                  targetFieldsSet.current = true;
                  setPlatform(event.target.value);
                }}
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
              >
                <option value="ozon">Ozon</option>
                <option value="amazon">Amazon</option>
                <option value="tiktok">TikTok Shop</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">市场</span>
              <input
                value={market}
                maxLength={16}
                onChange={(event) => {
                  targetFieldsSet.current = true;
                  setMarket(event.target.value.toUpperCase());
                  setPreflightResult(null);
                }}
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs uppercase text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">店铺引用</span>
              <input
                value={storeRef}
                onChange={(event) => {
                  targetFieldsSet.current = true;
                  setStoreRef(event.target.value);
                  setPreflightResult(null);
                }}
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
              />
            </label>
            {platform === 'ozon' && (
              <>
                <div className="sm:col-span-2 border-t border-[var(--ef-border)] pt-3.5">
                  <label className="block">
                    <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                      Ozon 类目搜索
                    </span>
                    <div className="flex gap-2">
                      <input
                        aria-label="Ozon 类目搜索关键词"
                        value={ozonQuery}
                        onChange={(event) => {
                          setOzonQuery(event.target.value);
                          setOzonLookupError('');
                        }}
                        placeholder="输入俄文或英文品类关键词，如 шарф / scarf"
                        className="h-9 min-w-0 flex-1 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                      />
                      <button
                        type="button"
                        onClick={() => void lookupOzon()}
                        disabled={ozonSearching}
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                      >
                        {ozonSearching ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Search className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        查类目
                      </button>
                    </div>
                  </label>
                  {ozonLookupError && (
                    <p
                      role="alert"
                      className="mt-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-2.5 py-1.5 text-[11px] text-[var(--ef-blocked)]"
                    >
                      {ozonLookupError}
                    </p>
                  )}
                  {ozonResults && (
                    <div className="mt-2 space-y-1">
                      {ozonResults.length === 0 ? (
                        <p className="text-[11px] text-[var(--ef-ink-muted)]">未找到匹配类目，可更换关键词或手动填写 ID。</p>
                      ) : (
                        <div className="max-h-36 space-y-1 overflow-auto">
                          {ozonResults.map((match) => (
                            <button
                              key={`${match.description_category_id}-${match.type_id}`}
                              type="button"
                              onClick={() => {
                                setOzonCategoryId(String(match.description_category_id));
                                setOzonTypeId(String(match.type_id));
                                setPreflightResult(null);
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5 text-left text-[11px] transition-colors hover:border-[var(--ef-accent)] hover:bg-[var(--ef-accent-tint)]"
                            >
                              <span className="min-w-0 truncate text-[var(--ef-ink)]">
                                {match.path.length > 0 ? match.path.join(' / ') : match.type_name}
                              </span>
                              <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                                类目 {match.description_category_id} · 类型 {match.type_id}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    Ozon 类目 ID
                  </span>
                  <input
                    aria-label="Ozon 类目 ID"
                    inputMode="numeric"
                    value={ozonCategoryId}
                    onChange={(event) => {
                      setOzonCategoryId(event.target.value);
                      setPreflightResult(null);
                    }}
                    placeholder="直连提交时必填"
                    className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    Ozon 类型 ID
                  </span>
                  <input
                    aria-label="Ozon 类型 ID"
                    inputMode="numeric"
                    value={ozonTypeId}
                    onChange={(event) => {
                      setOzonTypeId(event.target.value);
                      setPreflightResult(null);
                    }}
                    placeholder="直连提交时必填"
                    className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                  />
                </label>
                <div className="sm:col-span-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ef-ink)]">
                    <input
                      type="checkbox"
                      aria-label="在 Ozon 后台手动上传图片"
                      checked={imagesManual}
                      onChange={(event) => {
                        setImagesManual(event.target.checked);
                        setPreflightResult(null);
                      }}
                      className="h-4 w-4 rounded accent-[var(--ef-primary)]"
                    />
                    <span>在 Ozon 后台手动上传图片</span>
                  </label>
                  {imagesManual && (
                    <p className="mt-1 pl-6 text-[11px] text-[var(--ef-ink-muted)]">
                      建卡后请在 Ozon Seller 后台上传图片并核对。
                    </p>
                  )}
                </div>
                <div className="sm:col-span-2 border-t border-[var(--ef-border)] pt-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">包装尺寸与重量</span>
                    <span className="text-[10px] text-[var(--ef-ink-muted)]">
                      {target?.platform === 'ozon' ? '正式导入必填' : '模拟时可留空'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { name: 'depth', label: '包装长度 (mm)', value: ozonDepth, setValue: setOzonDepth },
                      { name: 'width', label: '包装宽度 (mm)', value: ozonWidth, setValue: setOzonWidth },
                      { name: 'height', label: '包装高度 (mm)', value: ozonHeight, setValue: setOzonHeight },
                      { name: 'weight', label: '包装重量 (g)', value: ozonWeight, setValue: setOzonWeight },
                    ].map(({ name, label, value, setValue }) => (
                      <label key={name} className="block min-w-0 text-[11px] text-[var(--ef-ink-secondary)]">
                        <span>{label}</span>
                        <input
                          name={name}
                          aria-label={label}
                          inputMode="numeric"
                          value={value}
                          onChange={(event) => {
                            setValue(event.target.value);
                            setPreflightResult(null);
                          }}
                          className="mt-1 min-h-10 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)] sm:min-h-9"
                        />
                      </label>
                    ))}
                  </div>
                  <div className="mt-3 text-[11px] text-[var(--ef-ink-secondary)]">
                    <label htmlFor={vatId}>Ozon VAT 比例{target?.platform === 'ozon' ? '（必填）' : ''}</label>
                    <p id={vatHelpId} className="mt-0.5 text-[10px] text-[var(--ef-ink-muted)]">0 到 1 之间的小数</p>
                    <input
                      id={vatId}
                      name="vat"
                      inputMode="decimal"
                      aria-describedby={vatHelpId}
                      aria-required={target?.platform === 'ozon' || undefined}
                      aria-invalid={preflightResult?.errors.some((code) => code.startsWith('listing_ozon_vat_')) || undefined}
                      value={ozonVat}
                      onChange={(event) => {
                        setOzonVat(event.target.value);
                        setPreflightResult(null);
                      }}
                      className="mt-1 min-h-10 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)] sm:min-h-9"
                    />
                  </div>
                </div>
                <details
                  open={ozonAttributes.length > 0 || Boolean(ozonAttrsError) || undefined}
                  className="sm:col-span-2 border-t border-[var(--ef-border)] pt-3"
                >
                  <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                      Ozon 商品属性（选填{ozonAttributes.length > 0 ? ` · ${ozonAttributes.length} 项` : ''}）
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void loadRequiredOzonAttributes()}
                        disabled={ozonAttrsLoading}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-2.5 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                      >
                        {ozonAttrsLoading ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Search className="h-3 w-3" aria-hidden="true" />
                        )}
                        加载必填属性
                      </button>
                      <button
                        type="button"
                        onClick={addManualOzonAttribute}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        手动添加属性
                      </button>
                    </div>
                  </summary>
                  {ozonAttrsError && (
                    <p
                      role="alert"
                      className="mt-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-2.5 py-1.5 text-[11px] text-[var(--ef-blocked)]"
                    >
                      {ozonAttrsError}
                    </p>
                  )}
                  {ozonAttributes.length > 0 && (
                    <div className="mt-2.5 space-y-2">
                      {ozonAttributes.map((row, idx) => (
                        <div
                          key={row.key}
                          className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
                              <span className="truncate font-medium text-[var(--ef-ink)]">
                                {row.name}
                              </span>
                              {row.attributeId && (
                                <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                                  #{row.attributeId}
                                </span>
                              )}
                              {row.isRequired && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--ef-ink-secondary)]">
                                  <span className="h-1.5 w-1.5 rounded-full bg-[#DC2626]" aria-hidden="true" />
                                  必填
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              aria-label={`移除属性 ${row.name || idx + 1}`}
                              onClick={() =>
                                setOzonAttributes((prev) =>
                                  prev.filter((item) => item.key !== row.key)
                                )
                              }
                              className="rounded p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-blocked)]"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="mt-2 grid gap-2 sm:grid-cols-[110px_minmax(0,1fr)]">
                            <input
                              aria-label={`属性 ID ${row.name || idx + 1}`}
                              inputMode="numeric"
                              value={row.attributeId}
                              onChange={(event) =>
                                updateAttributeRow(row.key, { attributeId: event.target.value })
                              }
                              placeholder="属性 ID"
                              className="h-8 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                            />
                            <input
                              aria-label={`属性值 ${row.name || idx + 1}`}
                              value={row.value}
                              onChange={(event) =>
                                updateAttributeRow(row.key, {
                                  value: event.target.value,
                                  dictionaryValueId: '',
                                })
                              }
                              placeholder="填写属性值"
                              className="h-8 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                            />
                          </div>
                          {row.dictionaryId > 0 && (
                            <div className="mt-2 space-y-1.5">
                              <div className="flex gap-1.5">
                                <input
                                  aria-label={`字典搜索 ${row.name || idx + 1}`}
                                  value={row.dictQuery}
                                  onChange={(event) =>
                                    updateAttributeRow(row.key, {
                                      dictQuery: event.target.value,
                                      dictError: '',
                                    })
                                  }
                                  placeholder="搜索官方字典值关键词"
                                  className="h-7 min-w-0 flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 text-[11px] text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                                />
                                <button
                                  type="button"
                                  onClick={() => void lookupAttributeDictionary(row)}
                                  disabled={row.dictSearching}
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 text-[11px] font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                                >
                                  {row.dictSearching ? (
                                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <Search className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  查字典值
                                </button>
                              </div>
                              {row.dictError && (
                                <p className="text-[10px] text-[var(--ef-blocked)]">{row.dictError}</p>
                              )}
                              {row.dictOptions && row.dictOptions.length > 0 && (
                                <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
                                  {row.dictOptions.map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() =>
                                        updateAttributeRow(row.key, {
                                          value: opt.value,
                                          dictionaryValueId: String(opt.id),
                                          dictOptions: null,
                                        })
                                      }
                                      className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-accent)] hover:text-[var(--ef-ink)]"
                                    >
                                      {opt.value} (#{opt.id})
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </details>
              </>
            )}
            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">申请备注</span>
              <input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="选填"
                className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
              />
            </label>
          </div>

          <details open={requiresPreparation || undefined} className="mt-4 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5">
            <summary className="cursor-pointer text-xs font-medium text-[var(--ef-ink)]">商品准备包</summary>
            <div className="mt-3 space-y-3">
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">{platform === 'ozon' ? '俄语上架描述' : '上架描述'}</span>
                <textarea
                  rows={3}
                  value={listingDescription ?? (platform === 'ozon' ? sku?.localized_copy?.ru?.selling_points ?? [] : sku?.selling_points ?? []).join('\n')}
                  onChange={(event) => setListingDescription(event.target.value)}
                  placeholder="每行一条卖点"
                  className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">准备包 JSON</span>
                <textarea
                  rows={5}
                  value={preparationText}
                  onChange={(event) => setPreparationText(event.target.value)}
                  spellCheck={false}
                  className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
                />
              </label>
              {artifactLoadError && <p role="status" className="text-[11px] text-[var(--ef-blocked)]">{artifactLoadError}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button" onClick={prepareTemplate}
                  disabled={!sku || Boolean(preparationText.trim()) || !artifactsLoaded}
                  className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                >生成当前 SKU 模板</button>
                <button
                  type="button" onClick={() => void reviewPreparation()}
                  disabled={!sku || reviewingPreparation}
                  className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                >{reviewingPreparation ? '正在核对…' : '核对准备包'}</button>
              </div>
              <div role="status" className="text-[11px] leading-5" aria-atomic="true">
                {currentPreparationResult?.status === 'READY_FOR_REVIEW' && (
                  <p className="text-[var(--ef-verified)]">待独立审核 · 已核对 {currentPreparationResult.media.length} 张归档图</p>
                )}
                {currentPreparationResult?.status === 'HOLD' && (
                  <div className="text-[var(--ef-ink)]">
                    <p className="font-medium">暂停冻结 · 请补齐以下项目</p>
                    <ul className="list-disc pl-5 text-[var(--ef-ink-secondary)]">
                      {currentPreparationResult.issues.map((code) => <li key={code}>{preparationIssue(code)}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          </details>

          {preflightResult && (
            <div
              data-testid="listing-preflight-result"
              role="status"
              className={`mt-4 rounded-xl border px-3 py-2.5 text-[11px] leading-5 ${
                preflightResult.ok
                  ? 'border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] text-[var(--ef-verified)]'
                  : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
              }`}
            >
              {preflightResult.ok ? (
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>草稿已满足当前平台直连必填项。</span>
                </div>
              ) : (
                <div>
                  <div className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--ef-blocked)]" aria-hidden="true" />
                    <span>预检发现 {preflightResult.errors.length} 项待补齐或修正：</span>
                  </div>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[var(--ef-ink-secondary)]">
                    {preflightResult.errors.map((code) => (
                      <li key={code}>{preflightErrorLabel(code)}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--ef-border)] pt-4">
            <button
              type="button"
              onClick={() => void runPreflight()}
              disabled={preflighting || !sku}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {preflighting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              提交前预检
            </button>
            <button
              type="submit"
              disabled={busy === 'freeze' || !sku || currentPreparationResult?.status === 'HOLD'}
              className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-wait disabled:opacity-60"
            >
              {busy === 'freeze' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FileLock2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              冻结上架草稿
            </button>
          </div>
        </form>

        {error && (
          <p
            role="alert"
            className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2.5 text-xs text-[var(--ef-blocked)]"
          >
            {error}
          </p>
        )}

        <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)]">
          <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-3">
            <h2 className="text-xs font-semibold text-[var(--ef-ink)]">最近申请</h2>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)] transition-colors hover:text-[var(--ef-ink)]"
            >
              <RefreshCw
                className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              刷新
            </button>
          </div>
          {initialReleaseId && selectedId === initialReleaseId && !loading && !error && !selected && (
            <p role="status" className="px-4 py-2 text-xs text-[var(--ef-ink-secondary)]">找不到原申请。请返回运营智能刷新建议。</p>
          )}
          <div className="max-h-64 overflow-auto p-2">
            {loading && !releases.length ? (
              <p className="px-2 py-6 text-center text-[11px] text-[var(--ef-ink-muted)]">
                正在读取上架申请…
              </p>
            ) : !releases.length ? (
              <p className="px-2 py-6 text-center text-[11px] text-[var(--ef-ink-muted)]">
                暂无上架申请
              </p>
            ) : (
              releases.map((release) => (
                <button
                  key={release.id}
                  type="button"
                  aria-pressed={selected?.id === release.id}
                  onClick={() => setSelectedId(release.id)}
                  className={`mb-1 flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    selected?.id === release.id
                      ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                      : 'border-transparent hover:bg-[var(--ef-surface-subtle)]'
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium text-[var(--ef-ink)]">
                      {releaseSku(release)} · {releaseTitle(release)}
                    </span>
                    <span className="mt-0.5 block font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {release.platform.toUpperCase()} · {release.market} ·{' '}
                      {new Date(release.created_at).toLocaleString('zh-CN')}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                    <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOTS[release.status]}`} aria-hidden="true" />
                    {listingStatusLabel(release)}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      <section className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)] sm:p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[var(--ef-ink)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-[var(--ef-ink)]">审批与提交</h2>
        </div>
        {!selected ? (
          <div className="mt-4 flex min-h-72 items-center justify-center rounded-xl border border-dashed border-[var(--ef-border-strong)] px-6 text-center text-xs text-[var(--ef-ink-muted)]">
            选择或创建一份上架申请
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-[var(--ef-ink)]">
                    {releaseSku(selected)} · {releaseTitle(selected)}
                  </p>
                  <p className="mt-1 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                    {selected.platform.toUpperCase()} / {selected.store_ref} /{' '}
                    {selected.market}
                  </p>
                  {selected.platform === 'ozon' && typeof selected.frozen.offer_id === 'string' &&
                    selected.frozen.offer_id && (
                    <p className="mt-1 break-all font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                      Ozon 商家货号 · {selected.frozen.offer_id}
                    </p>
                  )}
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)]">
                  <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOTS[selected.status]}`} aria-hidden="true" />
                  {listingStatusLabel(selected)}
                </span>
              </div>
              <ol aria-label="上架审批进度" className="mt-3.5 grid grid-cols-4 gap-1.5 text-[10px]">
                {(
                  [
                    { label: '1. 冻结', done: true },
                    { label: '2. 独立批准', done: ['APPROVED', 'SUBMITTING', 'CONFIRMED', 'SIMULATED', 'UNKNOWN'].includes(selected.status) },
                    { label: '3. 平台提交', done: ['SUBMITTING', 'CONFIRMED', 'SIMULATED', 'UNKNOWN'].includes(selected.status) || selected.attempts > 0 },
                    { label: '4. 身份核对', done: selected.status === 'CONFIRMED' || selected.status === 'SIMULATED' },
                  ] as const
                ).map((step) => (
                  <li
                    key={step.label}
                    className={`rounded-lg border px-2 py-1 text-center font-medium ${
                      step.done
                        ? 'border-[var(--ef-verified-border)] bg-[var(--ef-verified-bg)] text-[var(--ef-verified)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-muted)]'
                    }`}
                  >
                    {step.label}
                  </li>
                ))}
              </ol>
              <dl className="mt-4 grid grid-cols-2 gap-2 text-[10px]">
                <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5">
                  <dt className="text-[var(--ef-ink-muted)]">冻结哈希</dt>
                  <dd className="mt-1 font-mono-tabular text-[var(--ef-ink)]">
                    {shortSha(selected.preview_sha256)}
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5">
                  <dt className="text-[var(--ef-ink-muted)]">提交尝试</dt>
                  <dd className="mt-1 font-mono-tabular text-[var(--ef-ink)]">
                    {selected.attempts} 次
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5">
                  <dt className="text-[var(--ef-ink-muted)]">批准人</dt>
                  <dd className="mt-1 truncate text-[var(--ef-ink)]">
                    {selected.approved_by || '尚未批准'}
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5">
                  <dt className="text-[var(--ef-ink-muted)]">批准有效期</dt>
                  <dd className="mt-1 font-mono-tabular text-[var(--ef-ink)]">
                    {selected.approval_expires_at
                      ? new Date(selected.approval_expires_at).toLocaleString('zh-CN')
                      : '—'}
                  </dd>
                </div>
              </dl>
              {Boolean(selected.frozen.images_manual) && (
                <p
                  data-testid="listing-images-manual-badge"
                  className="mt-3 rounded-xl border border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] px-3 py-2 text-[11px] text-[var(--ef-accent)]"
                >
                  图片模式：Ozon Seller 后台手动上传（冻结时未附带图片链接）
                </p>
              )}
              <details className="mt-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2">
                <summary className="cursor-pointer text-xs font-medium text-[var(--ef-ink-secondary)]">
                  查看冻结内容
                </summary>
                <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all font-mono-tabular text-[10px] leading-5 text-[var(--ef-ink-muted)]">
                  {JSON.stringify(selected.frozen, null, 2)}
                </pre>
              </details>
              {selected.preparation && (
                <details className="mt-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-[var(--ef-ink-secondary)]">
                    查看商品证据与 {selected.preparation.media.length} 张归档图
                  </summary>
                  <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all font-mono-tabular text-[11px] leading-5 text-[var(--ef-ink-secondary)]">
                    {JSON.stringify({ ...selected.preparation.input, media: selected.preparation.media }, null, 2)}
                  </pre>
                </details>
              )}
              {selected.note && (
                <p className="mt-3 text-[11px] leading-5 text-[var(--ef-ink-secondary)]">
                  备注：{selected.note}
                </p>
              )}
              {selected.rejection_reason && (
                <p className="mt-3 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] text-[var(--ef-blocked)]">
                  驳回原因：{selected.rejection_reason}
                </p>
              )}
              {submissionReceipt?.reference && (
                <p className="mt-3 break-all font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                  提交回执编号 · {submissionReceipt.reference}
                </p>
              )}
              {submissionReceipt?.reason && (
                <p className="mt-1 text-[11px] text-[var(--ef-blocked)]">导入回执 · {submissionReceipt.reason}</p>
              )}
              {selectedApprovalExpired && (
                <div
                  data-testid="listing-approval-expired"
                  className="mt-3 flex gap-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-blocked)]"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    该申请的 24 小时批准有效期已过，直接提交会被拒绝；可点击下方「载入到创建表单」重新冻结并发起独立审批。
                  </span>
                </div>
              )}
              {showOzonReadback && (
                <section aria-label="Ozon 商品身份回读" className="mt-3 space-y-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[var(--ef-ink)]">Ozon 商品身份回读</h3>
                    {canReview && (
                      <button
                        type="button"
                        onClick={() => void observeOzonIdentity()}
                        disabled={observingIdentity || resolving}
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                      >
                        {observingIdentity && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                        {observingIdentity ? '正在查询…' : '查询并保存回读'}
                      </button>
                    )}
                  </div>
                  {identityError?.releaseId === selected.id && (
                    <p role="alert" className="text-[11px] leading-5 text-[var(--ef-blocked)]">{identityError.message}</p>
                  )}
                  <div role="status" className="space-y-1 text-[11px] leading-5 text-[var(--ef-ink-secondary)]">
                    {latestIdentity ? (
                      <>
                        <p className={latestIdentity.status === 'MATCHED' ? 'font-medium text-[var(--ef-verified)]' : 'font-medium text-[var(--ef-ink)]'}>
                          {READBACK_STATUS_LABELS[latestIdentity.status]}
                          {latestIdentity.reason && READBACK_REASON_LABELS[latestIdentity.reason]
                            ? ` · ${READBACK_REASON_LABELS[latestIdentity.reason]}` : ''}
                        </p>
                        {latestIdentity.product_id && <p className="font-mono-tabular">返回的商品 ID · {latestIdentity.product_id}</p>}
                        {latestIdentity.platform_sku && <p className="font-mono-tabular">平台 SKU · {latestIdentity.platform_sku}</p>}
                        {latestIdentity.status === 'MATCHED' && (
                          <p className={latestSale?.status === 'IN_SALE' ? 'text-[var(--ef-verified)]' : 'text-[var(--ef-ink-secondary)]'}>
                            {latestSale ? SALE_STATUS_LABELS[latestSale.status] : '在售状态待查询'}
                            {latestSale?.reason && READBACK_REASON_LABELS[latestSale.reason]
                              ? ` · ${READBACK_REASON_LABELS[latestSale.reason]}` : ''}
                          </p>
                        )}
                        {saleNotes && <p>{saleNotes}</p>}
                        <p className="font-mono-tabular text-[var(--ef-ink-muted)]"><time dateTime={latestIdentity.observed_at}>{new Date(latestIdentity.observed_at).toLocaleString('zh-CN')}</time></p>
                        <details>
                          <summary className="cursor-pointer text-[var(--ef-ink-secondary)]">查看回读来源</summary>
                          <p className="break-all font-mono-tabular">{latestIdentity.source_ref}</p>
                          {latestIdentity.source_sha256 && (
                            <p className="break-all font-mono-tabular">SHA-256 · {latestIdentity.source_sha256}</p>
                          )}
                          {latestSale && (
                            <div className="mt-1">
                              <p className="break-all font-mono-tabular">{latestSale.source_ref}</p>
                              {latestSale.source_sha256 && (
                                <p className="break-all font-mono-tabular">SHA-256 · {latestSale.source_sha256}</p>
                              )}
                              <time dateTime={latestSale.observed_at}>{new Date(latestSale.observed_at).toLocaleString('zh-CN')}</time>
                            </div>
                          )}
                        </details>
                        {lastMatchedIdentity && latestIdentity.status !== 'MATCHED' && (
                          <p className="font-mono-tabular">上次匹配 · 商品 ID {lastMatchedIdentity.product_id} · 平台 SKU {lastMatchedIdentity.platform_sku}</p>
                        )}
                      </>
                    ) : <p className="text-[var(--ef-ink-muted)]">尚无独立回读记录。</p>}
                  </div>
                </section>
              )}
              {selected.status === 'SUBMITTING' && (
                <p role="status" className="mt-3 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)]">
                  正在等待平台响应。可点击「只读复核」更新状态。
                </p>
              )}
              {selected.status === 'UNKNOWN' && (
                <div className="mt-3 space-y-3">
                  <div className="flex gap-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] leading-5 text-[var(--ef-blocked)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {restoreReview
                        ? '申请已从备份恢复。请先核对原店铺和货号，再记录平台结果。'
                        : isOzonRelease && (submissionReceipt?.status === 'CONFIRMED' || submissionReceipt?.status === 'REJECTED')
                        ? '已收到导入回执。系统已锁定重发，请先核对平台商品，再记录结论。'
                        : '平台结果未知，系统已锁定重发。取得匹配的平台证据后，可在此记录核对结论。'}
                    </span>
                  </div>
                  {missingRestoredImportTask && latestIdentity?.status === 'NOT_FOUND' && (
                    <p className="text-xs leading-5 text-[var(--ef-ink-secondary)]">请从来源台账或卖家后台查找原导入任务回执，再确认是否未创建。</p>
                  )}
                  {canReview && <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setResolveError('');
                        setResolveOpen((current) => !current);
                      }}
                      aria-expanded={resolveOpen}
                      className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-semibold text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
                    >
                      {resolveOpen ? (
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      记录核对结果
                    </button>
                  </div>}
                  {canReview && resolveOpen && (
                    <form
                      onSubmit={recordResolution}
                      className="space-y-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3.5"
                    >
                      <fieldset>
                        <legend className="text-[11px] font-medium text-[var(--ef-ink-secondary)]">核对结果</legend>
                        <div className="mt-2 flex flex-wrap gap-3">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--ef-ink)]">
                            <input
                              type="radio"
                              name="listing-resolve-status"
                              value="CONFIRMED"
                              aria-label="已创建"
                              checked={resolveStatus === 'CONFIRMED'}
                              onChange={() => setResolveStatus('CONFIRMED')}
                              className="accent-[var(--ef-primary)]"
                            />
                            已创建（平台有商品 ID）
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--ef-ink)]">
                            <input
                              type="radio"
                              name="listing-resolve-status"
                              value="REJECTED"
                              aria-label="未创建"
                              checked={resolveStatus === 'REJECTED'}
                              onChange={() => setResolveStatus('REJECTED')}
                              className="accent-[var(--ef-primary)]"
                            />
                            {isOzonRelease ? '未创建（导入任务失败）' : '未创建（平台没有这份商品）'}
                          </label>
                        </div>
                      </fieldset>
                      {resolveStatus === 'CONFIRMED' ? (
                        <label className="block">
                          <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                            平台商品 ID（必填）
                          </span>
                          <input
                            aria-label="平台商品 ID"
                            value={isOzonRelease ? confirmedProductId : resolveExternalRef}
                            readOnly={isOzonRelease}
                            maxLength={200}
                            onChange={(event) => setResolveExternalRef(event.target.value)}
                            placeholder="例如 Ozon product_id / 平台商品编号"
                            className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 font-mono-tabular text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                          />
                          {!confirmedProductId && (
                            <span className="mt-1 block text-[10px] text-[var(--ef-blocked)]">
                              {isOzonRelease ? '完成商品身份回读后自动填入匹配的 ID' : '已创建必须填平台商品 ID'}
                            </span>
                          )}
                        </label>
                      ) : (
                        <label className="block">
                          <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                            核对到的事实 / 拒绝原因（必填）
                          </span>
                          <textarea
                            aria-label="未创建原因"
                            rows={2}
                            maxLength={800}
                            value={resolveReason}
                            onChange={(event) => setResolveReason(event.target.value)}
                            placeholder="例如平台返回库存同步失败，未创建商品"
                            className="w-full resize-none rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)]"
                          />
                          {!resolveReason.trim() && (
                            <span className="mt-1 block text-[10px] text-[var(--ef-blocked)]">
                              未创建必须填原因
                            </span>
                          )}
                          {isOzonRelease && (
                            <span className="mt-1 block text-[10px] text-[var(--ef-ink-muted)]">
                              需要商品查询为空，且本次提交对应的 Ozon 导入任务有失败回执。
                            </span>
                          )}
                        </label>
                      )}
                      <label className="block">
                        <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                          备注（选填）
                        </span>
                        <input
                          aria-label="核对备注"
                          value={resolveNote}
                          maxLength={200}
                          onChange={(event) => setResolveNote(event.target.value)}
                          className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
                        />
                      </label>
                      {resolveError && (
                        <p
                          role="alert"
                          data-testid="listing-resolve-error"
                          className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] text-[var(--ef-blocked)]"
                        >
                          {resolveError}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={!canRecordResolution || resolving || observingIdentity}
                          className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {resolving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {resolving ? '提交中…' : '提交核对结果'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setResolveOpen(false)}
                          disabled={resolving}
                          className="inline-flex h-9 items-center rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

            {selected.status === 'FROZEN' && (
              <div className="space-y-2.5">
                {selected.preparation && (
                  <label className="flex items-start gap-2 text-xs leading-5 text-[var(--ef-ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={reviewedReleaseId === selected.id}
                      onChange={(event) => setReviewedReleaseId(event.target.checked ? selected.id : '')}
                      disabled={isCreator}
                      className="mt-1 accent-[var(--ef-primary)]"
                    />
                    我已核对素材权利、实物和最终上架文案的出处
                  </label>
                )}
                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    批准备注
                  </span>
                  <textarea
                    value={reviewNote}
                    onChange={(event) => setReviewNote(event.target.value)}
                    rows={2}
                    className="w-full resize-none rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={approve}
                    disabled={isCreator || busy === 'approve' || Boolean(selected.preparation && reviewedReleaseId !== selected.id)}
                    title={isCreator ? '申请人不能批准自己的申请' : undefined}
                    className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy === 'approve' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    {isCreator ? '申请人不可自批' : '独立批准'}
                  </button>
                  <button
                    type="button"
                    onClick={reject}
                    disabled={busy === 'reject'}
                    className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 text-xs font-medium text-[var(--ef-blocked)] transition-opacity hover:opacity-85 disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    驳回
                  </button>
                </div>
                <input
                  aria-label="驳回原因"
                  value={rejectReason}
                  onChange={(event) => setRejectReason(event.target.value)}
                  placeholder="驳回时必须填写原因"
                  className="h-9 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-blocked)]"
                />
              </div>
            )}

            {selected.status === 'APPROVED' && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label="驳回原因"
                    value={rejectReason}
                    onChange={(event) => setRejectReason(event.target.value)}
                    placeholder="如需撤回/驳回该已批准申请，请填写原因"
                    className="h-9 min-w-[200px] flex-1 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs text-[var(--ef-ink)] outline-none placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-blocked)]"
                  />
                  <button
                    type="button"
                    onClick={reject}
                    disabled={busy === 'reject'}
                    className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 text-xs font-medium text-[var(--ef-blocked)] transition-opacity hover:opacity-85 disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    驳回申请
                  </button>
                </div>
              </div>
            )}

            {releaseActionError?.releaseId === selected.id && (
              <p role="alert" className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-xs text-[var(--ef-blocked)]">
                {releaseActionError.message}
              </p>
            )}
            <div className="flex flex-wrap gap-2 border-t border-[var(--ef-border)] pt-4">
              {selected.status === 'APPROVED' && submissionBlocked && (
                <p role="status" className="basis-full text-xs leading-5 text-[var(--ef-ink-secondary)]">
                  该申请缺少可用的店铺写入授权。核对授权后，补齐准备包并重新冻结、审批。
                </p>
              )}
              {selected.status === 'APPROVED' && (
                <button
                  type="button"
                  onClick={submit}
                  disabled={busy === 'submit' || selectedApprovalExpired || submissionBlocked}
                  title={selectedApprovalExpired ? '24 小时批准有效期已过，请重新冻结并审批' : undefined}
                  className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--ef-primary)] px-4 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy === 'submit' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  提交冻结内容
                </button>
              )}
              <button
                type="button"
                onClick={refresh}
                disabled={busy === 'refresh'}
                className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
              >
                {busy === 'refresh' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Clock3 className="h-3.5 w-3.5" />
                )}
                只读复核
              </button>
              <button
                type="button"
                onClick={loadSelectedIntoForm}
                className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                载入到创建表单
              </button>
              {selected.platform === 'ozon' && (
                <button
                  type="button"
                  onClick={() => void inspectOzonCard()}
                  disabled={ozonCardLoading}
                  className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                >
                  {ozonCardLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  核对 Ozon 卡片
                </button>
              )}
              {onPriceRequest && selected.platform === 'ozon' && selected.status === 'CONFIRMED' && (
                <button type="button" onClick={() => onPriceRequest(selected.id)}
                  className="inline-flex h-9 items-center rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 text-xs font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-subtle)]">
                  打开商品改价
                </button>
              )}
            </div>
            {ozonCardError && (
              <p
                role="alert"
                className="rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] px-3 py-2 text-[11px] text-[var(--ef-blocked)]"
              >
                {ozonCardError}
              </p>
            )}
            <p role="status" className="sr-only">
              {inspectedPictures ? PICTURE_STATUS_LABELS[inspectedPictures.status] : ''}
            </p>
            {inspectedCard && (
              <div
                data-testid="listing-ozon-card-result"
                className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 text-[11px] leading-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--ef-ink-muted)]">
                  <span>Ozon 商品卡回读</span>
                  <span className="break-all font-mono-tabular">{inspectedCard.offer_id}</span>
                </div>
                {!inspectedCard.card.found ? (
                  <p className="mt-1.5 text-[var(--ef-ink-secondary)]">
                    没有取得可核对的商品卡。
                  </p>
                ) : (
                  <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                    <div className="text-[var(--ef-ink-secondary)]">
                      Ozon product_id：
                      <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
                        {inspectedCard.card.product_id_exact ?? (Number.isSafeInteger(inspectedCard.card.product_id)
                          ? inspectedCard.card.product_id : '—')}
                      </span>
                    </div>
                    {inspectedPictures?.actual_count == null && inspectedPictures?.status !== 'IDENTITY_MISMATCH' && (
                      <div className="text-[var(--ef-ink-secondary)]">商品卡记录 · {inspectedCard.card.images_count} 张</div>
                    )}
                    <div
                      className={
                        inspectedCard.card.dimensions_complete
                          ? 'text-[var(--ef-verified)]'
                          : 'text-[var(--ef-blocked)]'
                      }
                    >
                      包装尺寸：
                      {inspectedCard.card.dimensions_complete
                        ? `${inspectedCard.card.dimensions.depth} × ${inspectedCard.card.dimensions.width} × ${inspectedCard.card.dimensions.height} mm`
                        : '未补全'}
                    </div>
                    <div
                      className={
                        inspectedCard.card.weight_complete
                          ? 'text-[var(--ef-verified)]'
                          : 'text-[var(--ef-blocked)]'
                      }
                    >
                      包装重量：
                      {inspectedCard.card.weight_complete
                        ? `${inspectedCard.card.weight} g`
                        : '未补全'}
                    </div>
                  </div>
                )}
                {inspectedPictures && (
                  <div className="mt-2 border-t border-[var(--ef-border)] pt-2">
                    <p className={inspectedPictures.status === 'COUNT_MATCHED' ? 'font-medium text-[var(--ef-verified)]' : 'font-medium text-[var(--ef-ink)]'}>
                      {PICTURE_STATUS_LABELS[inspectedPictures.status]}
                    </p>
                    {pictureCounts && <p className="font-mono-tabular text-[var(--ef-ink-secondary)]">{pictureCounts}</p>}
                    {inspectedPictures.observed_at && (
                      <time dateTime={inspectedPictures.observed_at} className="font-mono-tabular text-[var(--ef-ink-muted)]">
                        {new Date(inspectedPictures.observed_at).toLocaleString('zh-CN')}
                      </time>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
