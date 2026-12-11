import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckSquare,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  GitBranch,
  Globe,
  Image as ImageIcon,
  Layers,
  Link2,
  Plus,
  Search,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { useWorkbenchStore, type AssetHubTab } from '../store/useWorkbenchStore';
import type { MediaReviewTarget } from '../api/client';
import type {
  AssetType,
  ExtractedMediaItem,
  ExtractedPageResult,
  ResearchReport,
  SupportedLanguageCode,
} from '../types/workbench';
import { MediaReviewDialog } from './MediaReviewDialog';
import { SafeImage } from './SafeImage';
import { ProductFoldersPanel } from './ProductFoldersPanel';
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  PageShell,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  Textarea,
  type SegmentedTabItem,
} from './ui';

const MARKET_OPTIONS = [
  '北美 / Amazon US & Shopify',
  '欧洲 / 德法英多语市场',
  '中东 / 阿语高端跨境市场',
  '东南亚 / TikTok Shop',
  '俄语区 / Ozon & Wildberries',
];

const PLATFORM_OPTIONS = [
  'Amazon + 1688 源头货源',
  'TikTok Shop + 1688 爆品供应链',
  'Shopify 品牌独立站 + 源头工厂',
  'Temu / AliExpress + 竞品评测',
];

type AssetRole = 'source' | 'competitor' | 'unknown';

const ROLE_LABELS: Record<AssetRole, string> = {
  source: '货源',
  competitor: '竞品',
  unknown: '待确认',
};

const ASSET_TAG_LABELS: Record<string, string> = {
  source: '货源图',
  competitor: '竞品参考',
  generated: 'AI 生成图',
  video: '视频成片',
  logo: 'Logo 贴图',
  cutout: '透明底抠图',
  direct_polish: '直接精修',
  remove_bg: '发丝去背',
  clean_texture: '质感清洗',
  upscale_4k: '4K 超清',
  grid_slice: '分镜切片',
  imported: '外链导入',
  unclassified: '待分类',
  PREVIEW: '本地预览',
  PASSED: '质检通过',
  COMPLETED: '已完成',
  DONE: '已完成',
};

const POLISH_TITLE_LABELS: Record<string, string> = {
  clean_texture: 'AI 质感清洗',
  remove_bg: '发丝去背 RGBA',
  upscale_4k: '4K 超清放大',
};

const RAW_ASSET_TYPE_ENUMS = new Set([
  'source',
  'competitor',
  'generated',
  'video',
  'logo',
  'cutout',
]);

function resolveAssetSkuCode(
  skuCode: string | null | undefined,
  tags?: string[] | null
): string | undefined {
  if (skuCode && skuCode.trim()) return skuCode.trim();
  const safeTags = Array.isArray(tags) ? tags : [];
  if (
    safeTags.length >= 3 &&
    (safeTags[0] === 'direct_polish' || safeTags[0] === 'grid_slice')
  ) {
    const candidate = safeTags[2]?.trim();
    if (candidate && candidate !== 'polish') return candidate;
  }
  return undefined;
}

function resolveAssetLabel(
  label: string | null | undefined,
  assetType: string,
  tags?: string[] | null
): string {
  const trimmed = (label || '').trim();
  if (trimmed && !RAW_ASSET_TYPE_ENUMS.has(trimmed)) {
    return trimmed;
  }
  const safeTags = Array.isArray(tags) ? tags : [];
  if (safeTags.length >= 2 && safeTags[0] === 'direct_polish') {
    return POLISH_TITLE_LABELS[safeTags[1]] || '直接精修';
  }
  if (safeTags.length >= 2 && safeTags[0] === 'grid_slice') {
    return `${safeTags[1]} 分镜切片`;
  }
  if (safeTags[0] === 'imported') {
    return '外链导入素材';
  }
  return ASSET_TAG_LABELS[trimmed || assetType] || trimmed || assetType;
}

function inferTargetLangFromMarket(market: string): SupportedLanguageCode {
  if (market.includes('俄') || market.includes('Ozon')) return 'ru';
  if (market.includes('中东') || market.includes('阿语')) return 'ar';
  if (market.includes('欧洲') || market.includes('德')) return 'de';
  return 'en';
}

function inferBlueprintForResearch(report: ResearchReport): string {
  const combined = `${report.market} ${report.platform}`.toLowerCase();
  if (combined.includes('tiktok') || combined.includes('短视频')) return 'bp_tiktok_video';
  if (combined.includes('阿语') || combined.includes('中东')) return 'bp_me_arabic_rtl';
  if (combined.includes('欧洲') || combined.includes('德')) return 'bp_full_publish';
  return 'bp_amazon_fast';
}

export function AssetLibraryView() {
  const {
    assets,
    skus,
    tasks,
    brands,
    currentUser,
    researchReports,
    selectedSkuId,
    statePagination,
    loadMoreSkus,
    fetchState,
    invalidateMediaReviews,
    assetHubTab,
    pendingExtractUrls,
    pendingResearchContext,
    setAssetHubTab,
    setActiveView,
    setWorkspaceSubTab,
    setSelectedSkuId,
    setNewSkuModalOpen,
    openExtractorWithUrls,
    clearPendingExtractUrls,
    openCanvasForSku,
    openStudioForTask,
    runKeywordResearch,
    deleteResearchReport,
    extractMediaFromUrls,
    importExtractedMedia,
    createSkusBatch,
    applyWorkflowBlueprint,
    setNotice,
  } = useWorkbenchStore();

  // --- Library state ---
  const [typeFilter, setTypeFilter] = useState<'all' | AssetType>('all');
  const [skuFilter, setSkuFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [loadingMoreAssets, setLoadingMoreAssets] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<MediaReviewTarget | null>(null);

  // --- Keyword Research state ---
  const [keyword, setKeyword] = useState('');
  const [market, setMarket] = useState(MARKET_OPTIONS[0]);
  const [platform, setPlatform] = useState(PLATFORM_OPTIONS[0]);
  const [researching, setResearching] = useState(false);
  const [activeReportId, setActiveReportId] = useState<string | null>(null);
  const [checkedLinks, setCheckedLinks] = useState<Set<string>>(new Set());
  const [handoffBusy, setHandoffBusy] = useState<'batch' | 'workflow' | null>(null);

  // --- URL Media Extractor state ---
  const [urlsInput, setUrlsInput] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractedPages, setExtractedPages] = useState<ExtractedPageResult[]>([]);
  const [pageRoles, setPageRoles] = useState<Record<string, AssetRole>>({});
  const [mediaFilter, setMediaFilter] = useState<'all' | 'image' | 'video'>('all');
  const [selectedMediaIds, setSelectedMediaIds] = useState<Set<string>>(new Set());
  const [importMode, setImportMode] = useState<
    'assets_only' | 'attach_competitor' | 'attach_source' | 'create_sku' | 'auto_roles'
  >('auto_roles');
  const [targetSkuId, setTargetSkuId] = useState(selectedSkuId || skus[0]?.id || '');
  const [newSkuCode, setNewSkuCode] = useState(`SKU-${Date.now().toString().slice(-4)}`);
  const [newProductName, setNewProductName] = useState('');
  const [newBrandId, setNewBrandId] = useState(brands[0]?.id ?? '');
  const [importing, setImporting] = useState(false);

  const activeReport: ResearchReport | null = useMemo(() => {
    if (!researchReports.length) return null;
    return researchReports.find((r) => r.id === activeReportId) ?? researchReports[0];
  }, [researchReports, activeReportId]);

  useEffect(() => {
    if (!targetSkuId && skus[0]) {
      setTargetSkuId(selectedSkuId || skus[0].id);
    }
  }, [skus, selectedSkuId, targetSkuId]);

  useEffect(() => {
    if (!activeReport) return;
    setCheckedLinks(new Set(activeReport.links.slice(0, 4).map((l) => l.url)));
  }, [activeReport?.id]);

  // Auto-populate and trigger URL extraction when handed off from Keyword Research
  useEffect(() => {
    if (assetHubTab !== 'extractor' || pendingExtractUrls.length === 0) return;
    const joined = pendingExtractUrls.join('\n');
    setUrlsInput(joined);
    if (pendingResearchContext?.keyword) {
      setNewProductName(pendingResearchContext.keyword);
      setNewSkuCode(`SKU-${Date.now().toString().slice(-4)}`);
    }
    const urlsToRun = [...pendingExtractUrls];
    clearPendingExtractUrls();
    void handleRunExtract(urlsToRun);
  }, [assetHubTab, pendingExtractUrls]);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => {
      const safeTags = Array.isArray(a.tags) ? a.tags : [];
      if (typeFilter === 'cutout') {
        const isCutout =
          a.asset_type === 'cutout' ||
          safeTags.includes('remove_bg') ||
          safeTags.includes('cutout') ||
          /cutout|remove_bg/i.test(a.url || '');
        if (!isCutout) return false;
      } else if (typeFilter !== 'all' && a.asset_type !== typeFilter) {
        return false;
      }
      const skuCode = resolveAssetSkuCode(a.sku_code, safeTags) || '';
      if (skuFilter !== 'all' && skuCode !== skuFilter) return false;
      if (q) {
        const displayLabel = resolveAssetLabel(a.label, a.asset_type, safeTags);
        return (
          (a.label || '').toLowerCase().includes(q) ||
          displayLabel.toLowerCase().includes(q) ||
          skuCode.toLowerCase().includes(q) ||
          safeTags.some(
            (t) =>
              t.toLowerCase().includes(q) ||
              (ASSET_TAG_LABELS[t] || '').toLowerCase().includes(q)
          )
        );
      }
      return true;
    });
  }, [assets, typeFilter, skuFilter, query]);

  const allExtractedItems = useMemo(() => {
    const list: ExtractedMediaItem[] = [];
    for (const page of extractedPages) {
      for (const item of page.items) {
        if (mediaFilter === 'all' || item.media_type === mediaFilter) {
          list.push(item);
        }
      }
    }
    return list;
  }, [extractedPages, mediaFilter]);

  const handleRunResearch = async () => {
    const kw = keyword.trim();
    if (!kw) {
      setNotice({ type: 'error', text: '请输入要调研的产品关键词' });
      return;
    }
    setResearching(true);
    try {
      const report = await runKeywordResearch(kw, market, platform);
      if (report) {
        setActiveReportId(report.id);
      }
    } finally {
      setResearching(false);
    }
  };

  const handleResearchToBatch = async (report: ResearchReport) => {
    setHandoffBusy('batch');
    try {
      const skuCode = `SKU-R${Date.now().toString().slice(-4)}`;
      const supplierLink = report.links.find((l) => l.category === 'supplier')?.url;
      const targetLang = inferTargetLangFromMarket(report.market);
      const created = await createSkusBatch(
        [
          {
            sku_code: skuCode,
            brand_id: brands[0]?.id ?? '',
            product_name: report.keyword,
            selling_points: report.selling_points.slice(0, 6),
            target_lang: targetLang,
            supplier_url: supplierLink,
            notes: `选品调研导入 · ${report.market} · 价位带 ${report.price_band}`,
          },
        ],
        false
      );
      if (created?.skuIds?.[0]) {
        setSelectedSkuId(created.skuIds[0]);
        setWorkspaceSubTab('batch');
        setActiveView('batch');
        setNotice({
          type: 'info',
          text: `已将「${report.keyword}」转为批量 SKU 任务 (${skuCode})`,
        });
        return;
      }
      setActiveView('batch');
      setWorkspaceSubTab('batch');
      setNewSkuModalOpen(true);
    } finally {
      setHandoffBusy(null);
    }
  };

  const handleResearchToWorkflow = async (report: ResearchReport) => {
    setHandoffBusy('workflow');
    try {
      const blueprintId = inferBlueprintForResearch(report);
      let skuId =
        skus.find((s) => s.product_name === report.keyword)?.id ??
        (selectedSkuId && skus.some((s) => s.id === selectedSkuId) ? selectedSkuId : undefined);

      if (!skuId) {
        const skuCode = `SKU-W${Date.now().toString().slice(-4)}`;
        const created = await createSkusBatch(
          [
            {
              sku_code: skuCode,
              brand_id: brands[0]?.id ?? '',
              product_name: report.keyword,
              selling_points: report.selling_points.slice(0, 6),
              target_lang: inferTargetLangFromMarket(report.market),
              notes: `调研自动建流 · ${report.market}`,
            },
          ],
          false
        );
        skuId = created?.skuIds?.[0] ?? skus[0]?.id;
      }

      if (skuId) {
        await applyWorkflowBlueprint(skuId, blueprintId, 'replace', false);
        openCanvasForSku(skuId);
      } else {
        setActiveView('workflow');
        setNewSkuModalOpen(true);
      }
    } finally {
      setHandoffBusy(null);
    }
  };

  const handleRunExtract = async (overrideUrls?: string[]) => {
    const parsed = (
      overrideUrls ??
      urlsInput
        .split(/[\n,\s]+/)
        .map((u) => u.trim())
        .filter((u) => /^https?:\/\//i.test(u))
    ).slice(0, 8);

    if (parsed.length === 0) {
      setNotice({
        type: 'error',
        text: '请粘贴至少一个以 http:// 或 https:// 开头的竞品或货源链接',
      });
      return;
    }

    setExtracting(true);
    try {
      const pages = await extractMediaFromUrls(parsed);
      setExtractedPages(pages);
      setPageRoles(
        Object.fromEntries(
          pages.map((page) => [page.source_url, page.suggested_role || 'unknown'])
        )
      );
      const firstBatch = pages
        .flatMap((p) => p.items)
        .slice(0, 6)
        .map((i) => i.id);
      setSelectedMediaIds(new Set(firstBatch));
    } finally {
      setExtracting(false);
    }
  };

  const collectChosenExtracted = () => {
    const allItems = extractedPages.flatMap((p) => p.items);
    return allItems
      .filter((item) => selectedMediaIds.has(item.id))
      .map((item) => ({
        ...item,
        role: pageRoles[item.source_page] || item.role || ('unknown' as AssetRole),
      }));
  };

  const handleImportSelected = async (
    overrideAction?: 'batch' | 'workflow'
  ) => {
    const chosen = collectChosenExtracted();
    if (chosen.length === 0) {
      setNotice({ type: 'error', text: '请先勾选至少一个提取出的图片或视频' });
      return;
    }
    const effectiveMode = overrideAction ? 'create_sku' : importMode;
    setImporting(true);
    try {
      const result = await importExtractedMedia({
        items: chosen,
        mode: effectiveMode,
        skuId:
          effectiveMode === 'attach_source' ||
          effectiveMode === 'attach_competitor' ||
          effectiveMode === 'auto_roles'
            ? targetSkuId
            : undefined,
        skuCode: effectiveMode === 'create_sku' ? newSkuCode : undefined,
        productName:
          effectiveMode === 'create_sku'
            ? newProductName.trim() ||
              pendingResearchContext?.keyword ||
              chosen[0]?.alt ||
              '调研导入新品'
            : undefined,
        brandId: effectiveMode === 'create_sku' ? newBrandId : undefined,
        sellingPoints:
          effectiveMode === 'create_sku' ? pendingResearchContext?.sellingPoints : undefined,
      });
      if (result && overrideAction === 'batch') {
        if (result.skuId) setSelectedSkuId(result.skuId);
        setWorkspaceSubTab('batch');
        setActiveView('batch');
      } else if (result && (overrideAction === 'workflow' || effectiveMode === 'create_sku') && result.skuId) {
        if (overrideAction === 'workflow') {
          await applyWorkflowBlueprint(result.skuId, 'bp_amazon_fast', 'replace', false);
        }
        openCanvasForSku(result.skuId);
      } else if (result && effectiveMode === 'assets_only') {
        setAssetHubTab('library');
      }
    } finally {
      setImporting(false);
    }
  };

  const handleLibraryToWorkflow = async () => {
    const sku = skus.find((s) => s.id === selectedSkuId) ?? skus[0];
    if (!sku) {
      setNewSkuModalOpen(true);
      setNotice({ type: 'info', text: '请先新建 SKU 批次再进入工作流画布' });
      return;
    }
    openCanvasForSku(sku.id);
  };

  const hubTabs: ReadonlyArray<SegmentedTabItem<AssetHubTab>> = [
    { id: 'folders', label: '产品目录', count: skus.length, icon: FolderOpen, testId: 'research-tab-folders' },
    {
      id: 'research',
      label: '竞品情报',
      count: researchReports.length,
      icon: Globe,
      testId: 'research-tab-research',
    },
    { id: 'library', label: '素材库', count: assets.length, icon: Layers, testId: 'research-tab-library' },
    { id: 'extractor', label: '链接提图', icon: Link2, testId: 'research-tab-extractor' },
  ];

  return (
    <PageShell
      compact
      headerVariant="glass"
      ariaLabel="调研与数据"
      tabs={
        <SegmentedTabs
          items={hubTabs}
          value={assetHubTab}
          onChange={setAssetHubTab}
          ariaLabel="产品目录与调研素材功能切换"
          size="sm"
          variant="pill"
        />
      }
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            pill
            data-testid="library-handoff-workflow"
            leftIcon={<GitBranch className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void handleLibraryToWorkflow()}
          >
            建工作流
          </Button>
          <Button
            variant="primary"
            size="sm"
            pill
            data-testid="library-handoff-batch"
            leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => setNewSkuModalOpen(true)}
          >
            转批量任务
          </Button>
        </>
      }
    >
      {/* SUB-TAB 0: PRODUCT FOLDERS */}
      {assetHubTab === 'folders' && <ProductFoldersPanel />}

      {/* SUB-TAB 1: ASSET INSIGHTS / LIBRARY */}
      {assetHubTab === 'library' && (
        <div className="min-w-0 space-y-5">
          <SurfaceCard padding="sm" className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="min-w-0 flex-1 sm:w-56 sm:flex-none">
                <Input
                  inputSize="sm"
                  aria-label="搜索素材库"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜 SKU / 标签 / 素材..."
                  leftIcon={<Search className="h-3.5 w-3.5" />}
                />
              </div>
              {skus.length > 0 && (
                <Select
                  inputSize="sm"
                  aria-label="按 SKU 筛选素材"
                  value={skuFilter}
                  onChange={(e) => setSkuFilter(e.target.value)}
                  className="w-full sm:w-40"
                >
                  <option value="all">全部 SKU</option>
                  {skus.map((s) => (
                    <option key={s.id} value={s.sku_code}>
                      {s.sku_code}
                    </option>
                  ))}
                </Select>
              )}
            </div>

            <SegmentedTabs<'all' | AssetType>
              ariaLabel="素材类型筛选"
              value={typeFilter}
              onChange={setTypeFilter}
              size="sm"
              items={[
                { id: 'all', label: '全部' },
                { id: 'source', label: '货源图' },
                { id: 'competitor', label: '竞品参考' },
                { id: 'cutout', label: '抠图' },
                { id: 'generated', label: 'AI 生成图' },
                { id: 'video', label: '视频成片' },
                { id: 'logo', label: 'Logo 贴图' },
              ]}
            />
          </SurfaceCard>

          {filteredAssets.length === 0 ? (
            <EmptyState
              icon={Layers}
              title="暂无匹配素材"
              actions={
                <Button variant="primary" size="sm" onClick={() => setAssetHubTab('extractor')}>
                  链接提图
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
              {filteredAssets.map((asset) => {
                const safeTags = Array.isArray(asset.tags) ? asset.tags : [];
                const effectiveSkuCode = resolveAssetSkuCode(asset.sku_code, safeTags);
                const displayLabel = resolveAssetLabel(asset.label, asset.asset_type, safeTags);
                const displayTags = safeTags
                  .filter((tag) => !effectiveSkuCode || tag !== effectiveSkuCode)
                  .map((tag) => ASSET_TAG_LABELS[tag] || tag);
                const matchedSku = effectiveSkuCode
                  ? skus.find((s) => s.sku_code === effectiveSkuCode)
                  : undefined;
                const matchedTask = tasks.find(
                  (t) =>
                    asset.id === `task_${t.id}` ||
                    (Boolean(t.output_url) && t.output_url === asset.url)
                );
                const assetSkuId = (asset as { sku_id?: string }).sku_id;
                const reviewSkuId = matchedTask?.sku_id || assetSkuId || matchedSku?.id;
                const assetReviewTarget: MediaReviewTarget | null = matchedTask
                  ? {
                      skuId: matchedTask.sku_id,
                      kind: 'task',
                      id: matchedTask.id,
                      label: displayLabel,
                    }
                  : reviewSkuId
                  ? {
                      skuId: reviewSkuId,
                      kind: asset.id.startsWith('task_') ? 'task' : 'artifact',
                      id: asset.id.replace(/^(task_|artifact_)/, ''),
                      label: displayLabel,
                    }
                  : null;
                return (
                  <SurfaceCard
                    key={asset.id}
                    variant="interactive"
                    padding="none"
                    className="group min-w-0 overflow-hidden"
                  >
                    <div className="ef-checkerboard relative aspect-square overflow-hidden">
                      <SafeImage
                        src={asset.url}
                        alt={displayLabel}
                        className="ef-media-zoom h-full w-full object-contain"
                        videoControls={asset.asset_type === 'video'}
                      />
                      <div
                        data-photo-scrim="true"
                        className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof navigator !== 'undefined' && navigator.clipboard) {
                              void navigator.clipboard.writeText(asset.url);
                              setNotice({ type: 'info', text: '素材链接已复制' });
                            }
                          }}
                          className="rounded-lg bg-black/75 p-1.5 text-white hover:bg-black"
                          title="复制链接"
                          aria-label="复制素材链接"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <a
                          href={asset.url}
                          download={`${effectiveSkuCode || 'asset'}_${asset.id}`}
                          className="rounded-lg bg-black/75 p-1.5 text-white hover:bg-black"
                          title="下载原文件"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>
                    <div className="min-w-0 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="min-w-0 truncate text-xs font-medium text-[var(--ef-ink)]">
                          {displayLabel}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                          {assetReviewTarget && (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-6 px-1.5 text-[10px]"
                              onClick={() => setReviewTarget(assetReviewTarget)}
                            >
                              素材审校
                            </Button>
                          )}
                          {matchedTask && matchedTask.task_type !== 'video' && (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-6 px-1.5 text-[10px]"
                              onClick={() => openStudioForTask(matchedTask.id)}
                            >
                              精修台
                            </Button>
                          )}
                          {matchedSku && (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-6 px-1.5 text-[10px]"
                              onClick={() => openCanvasForSku(matchedSku.id)}
                            >
                              工作流
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                        {effectiveSkuCode && (
                          <>
                            <span className="shrink-0 font-mono-tabular text-[var(--ef-ink-secondary)]">
                              {effectiveSkuCode}
                            </span>
                            {displayTags.length > 0 && <span aria-hidden="true">·</span>}
                          </>
                        )}
                        {displayTags.length > 0 && (
                          <span className="min-w-0 truncate">{displayTags.join(' · ')}</span>
                        )}
                      </div>
                    </div>
                  </SurfaceCard>
                );
              })}
            </div>
          )}

          {statePagination?.has_more && (
            <SurfaceCard
              padding="sm"
              role="status"
              className="flex items-center justify-between text-[11px] text-[var(--ef-ink-muted)]"
            >
              <span className="font-mono-tabular">
                已加载 {skus.length}/{statePagination.total} SKU
              </span>
              <Button
                variant="secondary"
                size="xs"
                loading={loadingMoreAssets}
                onClick={async () => {
                  setLoadingMoreAssets(true);
                  try {
                    await loadMoreSkus();
                  } finally {
                    setLoadingMoreAssets(false);
                  }
                }}
              >
                加载更多
              </Button>
            </SurfaceCard>
          )}
        </div>
      )}

      {/* SUB-TAB 2: COMPETITOR & SUPPLIER RESEARCH */}
      {assetHubTab === 'research' && (
        <div className="space-y-5">
          <SurfaceCard padding="sm">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-end">
              <div className="md:col-span-5">
                <Field id="research-keyword" label="关键词">
                  <Input
                    id="research-keyword"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !researching) void handleRunResearch();
                    }}
                    placeholder="手摇咖啡磨豆机 / MagSafe aluminum charger"
                  />
                </Field>
              </div>
              <div className="md:col-span-3">
                <Field id="research-market" label="目标市场">
                  <Select
                    id="research-market"
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                  >
                    {MARKET_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="md:col-span-2">
                <Field id="research-platform" label="调研渠道">
                  <Select
                    id="research-platform"
                    value={platform}
                    onChange={(e) => setPlatform(e.target.value)}
                  >
                    {PLATFORM_OPTIONS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="md:col-span-2">
                <Button
                  variant="primary"
                  size="md"
                  loading={researching}
                  className="w-full"
                  leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => void handleRunResearch()}
                >
                  {researching ? '检索中…' : '开始检索'}
                </Button>
              </div>
            </div>
          </SurfaceCard>

          {researchReports.length === 0 ? (
            <EmptyState icon={Globe} title="输入关键词检索竞品与货源" />
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Left History List */}
              <div className="min-w-0 space-y-2 lg:col-span-3">
                <div className="text-[11px] font-medium text-[var(--ef-ink-muted)]">
                  历史报告 ({researchReports.length})
                </div>
                {researchReports.map((rep) => (
                  <div
                    key={rep.id}
                    onClick={() => setActiveReportId(rep.id)}
                    className={`group flex cursor-pointer items-start justify-between gap-2 rounded-xl border p-3 transition-colors ${
                      activeReport?.id === rep.id
                        ? 'border-[var(--ef-accent)] bg-[var(--ef-accent-tint)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] hover:border-[var(--ef-border-strong)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                        {rep.keyword}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--ef-ink-muted)]">
                        {rep.market}
                      </div>
                      <div className="mt-1 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                        {rep.links.length} 条链接 · {rep.selling_points.length} 卖点
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteResearchReport(rep.id);
                      }}
                      className="rounded p-1 text-[var(--ef-ink-muted)] opacity-0 transition-opacity hover:text-[var(--ef-blocked)] group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Right Report Detail + Direct Production Handoff */}
              {activeReport && (
                <div className="min-w-0 space-y-4 lg:col-span-9">
                  <SurfaceCard>
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ef-border)] pb-3.5">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-base font-semibold text-[var(--ef-ink)]">
                            {activeReport.keyword}
                          </h2>
                          <Badge variant="outline" mono>
                            价位带 {activeReport.price_band}
                          </Badge>
                        </div>
                        <div className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                          {activeReport.market} · {activeReport.platform}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid="research-handoff-batch"
                          loading={handoffBusy === 'batch'}
                          disabled={handoffBusy !== null}
                          leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleResearchToBatch(activeReport)}
                        >
                          转批量任务
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          data-testid="research-handoff-workflow"
                          loading={handoffBusy === 'workflow'}
                          disabled={handoffBusy !== null}
                          leftIcon={<GitBranch className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleResearchToWorkflow(activeReport)}
                        >
                          建工作流
                        </Button>
                      </div>
                    </div>

                    <p className="mt-3.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                      {activeReport.summary}
                    </p>

                    <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                      <SurfaceCard variant="subtle" padding="sm">
                        <div className="text-xs font-semibold text-[var(--ef-ink)]">视觉趋势</div>
                        <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                          {activeReport.visual_trends.map((item, idx) => (
                            <li key={idx}>· {item}</li>
                          ))}
                        </ul>
                      </SurfaceCard>

                      <SurfaceCard variant="subtle" padding="sm">
                        <div className="text-xs font-semibold text-[var(--ef-ink)]">用户痛点</div>
                        <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                          {activeReport.pain_points.map((item, idx) => (
                            <li key={idx}>· {item}</li>
                          ))}
                        </ul>
                      </SurfaceCard>

                      <SurfaceCard variant="subtle" padding="sm">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--ef-accent)]" aria-hidden="true" />
                          核心卖点
                        </div>
                        <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                          {activeReport.selling_points.map((item, idx) => (
                            <li key={idx}>· {item}</li>
                          ))}
                        </ul>
                      </SurfaceCard>

                      <SurfaceCard variant="subtle" padding="sm">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--ef-verified)]" aria-hidden="true" />
                          落地建议
                        </div>
                        <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                          {activeReport.recommendations.map((item, idx) => (
                            <li key={idx}>· {item}</li>
                          ))}
                        </ul>
                      </SurfaceCard>
                    </div>
                  </SurfaceCard>

                  {/* Grounded Links -> Extractor Handoff */}
                  <SurfaceCard>
                    <SectionHeader
                      title={`参考链接 (${activeReport.links.length})`}
                      borderBottom
                      actions={
                        <>
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => {
                              if (checkedLinks.size === activeReport.links.length) {
                                setCheckedLinks(new Set());
                              } else {
                                setCheckedLinks(new Set(activeReport.links.map((l) => l.url)));
                              }
                            }}
                          >
                            {checkedLinks.size === activeReport.links.length ? '取消全选' : '全选链接'}
                          </Button>
                          <Button
                            variant="primary"
                            size="xs"
                            disabled={checkedLinks.size === 0}
                            rightIcon={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                            onClick={() =>
                              openExtractorWithUrls(Array.from(checkedLinks), {
                                keyword: activeReport.keyword,
                                sellingPoints: activeReport.selling_points,
                              })
                            }
                          >
                            提取素材 ({checkedLinks.size})
                          </Button>
                        </>
                      }
                    />

                    {activeReport.links.length === 0 ? (
                      <div className="mt-3">
                        <EmptyState compact title="暂无参考链接" />
                      </div>
                    ) : (
                      <div className="mt-3 divide-y divide-[var(--ef-divider)]">
                        {activeReport.links.map((link) => {
                          const checked = checkedLinks.has(link.url);
                          return (
                            <div
                              key={link.url}
                              onClick={() => {
                                setCheckedLinks((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(link.url)) next.delete(link.url);
                                  else next.add(link.url);
                                  return next;
                                });
                              }}
                              className="flex cursor-pointer items-start justify-between gap-3 py-2.5 transition-colors hover:bg-[var(--ef-surface-subtle)]"
                            >
                              <div className="flex min-w-0 items-start gap-2.5">
                                <div className="mt-0.5 text-[var(--ef-accent)]">
                                  {checked ? (
                                    <CheckSquare className="h-4 w-4" />
                                  ) : (
                                    <Square className="h-4 w-4 text-[var(--ef-ink-muted)]" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 text-xs">
                                    <span className="truncate font-medium text-[var(--ef-ink)]">
                                      {link.title}
                                    </span>
                                    <Badge variant="neutral" className="text-[10px]">
                                      {link.category === 'supplier'
                                        ? '货源参考'
                                        : link.category === 'competitor'
                                          ? '竞品商品'
                                          : '评测/灵感'}
                                    </Badge>
                                  </div>
                                  <div className="mt-0.5 truncate font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                                    {link.url}
                                  </div>
                                  {link.reason && (
                                    <div className="mt-0.5 text-[11px] text-[var(--ef-ink-secondary)]">
                                      {link.reason}
                                    </div>
                                  )}
                                </div>
                              </div>
                              <a
                                href={link.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="shrink-0 rounded-lg border border-[var(--ef-border)] p-1.5 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                                title="在新标签页打开原网页"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </SurfaceCard>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: BATCH URL MEDIA EXTRACTOR */}
      {assetHubTab === 'extractor' && (
        <div className="space-y-5">
          <SurfaceCard padding="sm">
            <Field
              id="extractor-urls"
              label="商品 / 货源链接（每行 1 个，最多 8 个）"
            >
              <Textarea
                id="extractor-urls"
                mono
                rows={4}
                value={urlsInput}
                onChange={(e) => setUrlsInput(e.target.value)}
                placeholder={
                  'https://example.com/product/coffee-grinder\nhttps://example.com/collections/featured'
                }
              />
            </Field>
            <div className="mt-3 flex justify-end">
              <Button
                variant="primary"
                size="md"
                loading={extracting}
                leftIcon={<Link2 className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void handleRunExtract()}
              >
                {extracting ? '提取中…' : '提取图片与视频'}
              </Button>
            </div>
          </SurfaceCard>

          {extractedPages.length === 0 ? (
            <EmptyState icon={Link2} title="粘贴商品或货源链接提取素材" />
          ) : (
            <div className="space-y-4">
              <SurfaceCard
                padding="sm"
                className="flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-medium text-[var(--ef-ink)]">
                    已解析 {extractedPages.length} 个链接 ·{' '}
                    <span className="font-mono-tabular font-semibold">
                      {extractedPages.reduce((acc, p) => acc + p.items.length, 0)}
                    </span>{' '}
                    个素材
                  </span>
                  <SegmentedTabs<'all' | 'image' | 'video'>
                    ariaLabel="提取素材类型筛选"
                    value={mediaFilter}
                    onChange={setMediaFilter}
                    size="sm"
                    items={[
                      { id: 'all', label: '全部' },
                      { id: 'image', label: '图片' },
                      { id: 'video', label: '视频' },
                    ]}
                  />
                </div>

                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    if (selectedMediaIds.size === allExtractedItems.length) {
                      setSelectedMediaIds(new Set());
                    } else {
                      setSelectedMediaIds(new Set(allExtractedItems.map((i) => i.id)));
                    }
                  }}
                >
                  {selectedMediaIds.size === allExtractedItems.length &&
                  allExtractedItems.length > 0
                    ? '取消全选'
                    : `全选当前 (${allExtractedItems.length})`}
                </Button>
              </SurfaceCard>

              {extractedPages.some((p) => p.error) && (
                <div className="space-y-1.5 rounded-xl border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] p-3 text-xs text-[var(--ef-blocked)]">
                  {extractedPages
                    .filter((p) => p.error)
                    .map((p) => (
                      <div key={p.source_url} className="truncate">
                        · <span className="font-mono-tabular">{p.source_url}</span>：{p.error}
                      </div>
                    ))}
                </div>
              )}

              <SurfaceCard padding="sm">
                <SectionHeader
                  title="链接角色识别"
                  actions={<Badge variant="neutral">人工确认</Badge>}
                />
                <div className="mt-2.5 space-y-2">
                  {extractedPages.map((page, pageIndex) => {
                    const role = pageRoles[page.source_url] || 'unknown';
                    let host = page.source_url;
                    try {
                      host = new URL(page.source_url).hostname;
                    } catch {
                      // Keep raw URL
                    }
                    return (
                      <div
                        key={page.source_url}
                        className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[11px] font-medium text-[var(--ef-ink)]">
                            {page.page_title || host}
                          </p>
                          <p className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                            {page.source_url}
                          </p>
                        </div>
                        {page.role_reason && (
                          <p className="min-w-0 max-w-full text-[10px] leading-4 text-[var(--ef-ink-muted)] sm:max-w-72">
                            {page.role_reason}
                            {page.role_confidence != null
                              ? ` · ${Math.round(page.role_confidence * 100)}%`
                              : ''}
                          </p>
                        )}
                        <label className="sr-only" htmlFor={`page-role-${pageIndex}`}>
                          标记 {host} 为货源或竞品
                        </label>
                        <Select
                          id={`page-role-${pageIndex}`}
                          inputSize="sm"
                          aria-label={`标记 ${host} 为货源或竞品`}
                          value={role}
                          onChange={(event) =>
                            setPageRoles((current) => ({
                              ...current,
                              [page.source_url]: event.target.value as AssetRole,
                            }))
                          }
                          className="w-full sm:w-28"
                        >
                          <option value="source">{ROLE_LABELS.source}</option>
                          <option value="competitor">{ROLE_LABELS.competitor}</option>
                          <option value="unknown">{ROLE_LABELS.unknown}</option>
                        </Select>
                      </div>
                    );
                  })}
                </div>
              </SurfaceCard>

              {allExtractedItems.length > 0 && (
                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5">
                  {allExtractedItems.map((item) => {
                    const selected = selectedMediaIds.has(item.id);
                    const role = pageRoles[item.source_page] || item.role || 'unknown';
                    return (
                      <div
                        key={item.id}
                        onClick={() => {
                          setSelectedMediaIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          });
                        }}
                        className={`group relative cursor-pointer overflow-hidden rounded-2xl border bg-[var(--ef-surface)] transition-colors ${
                          selected
                            ? 'border-[var(--ef-accent)] ring-1 ring-[var(--ef-accent)]'
                            : 'border-[var(--ef-border)] hover:border-[var(--ef-border-strong)]'
                        }`}
                      >
                        <div className="ef-checkerboard relative aspect-square overflow-hidden">
                          {item.media_type === 'video' ? (
                            <video
                              src={item.url}
                              muted
                              playsInline
                              controls
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <SafeImage src={item.url} alt={item.alt || '提取图片'} className="h-full w-full object-contain" />
                          )}

                          <div
                            data-photo-scrim="true"
                            className={`absolute left-2 top-2 flex h-5 w-5 items-center justify-center rounded-md border ${
                              selected
                                ? 'border-[var(--ef-accent)] bg-[var(--ef-accent)] text-white'
                                : 'border-white/40 bg-black/55 text-transparent'
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" />
                          </div>

                          <div
                            data-photo-scrim="true"
                            className="pointer-events-none absolute right-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] text-white"
                          >
                            {item.media_type === 'video' ? (
                              <span className="inline-flex items-center gap-0.5">
                                <Film className="h-2.5 w-2.5" />
                                视频
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-0.5">
                                <ImageIcon className="h-2.5 w-2.5" />
                                图片
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="p-2.5">
                          <div className="flex items-center gap-1.5">
                            <Badge
                              dot={
                                role === 'source'
                                  ? 'verified'
                                  : role === 'competitor'
                                    ? 'accent'
                                    : 'muted'
                              }
                              className="px-1.5 py-0 text-[9px]"
                            >
                              {ROLE_LABELS[role]}
                            </Badge>
                            <div className="truncate text-[11px] font-medium text-[var(--ef-ink)]">
                              {item.alt || '页面提取素材'}
                            </div>
                          </div>
                          <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                            {(() => {
                              try {
                                return new URL(item.source_page).hostname;
                              } catch {
                                return item.source_page;
                              }
                            })()}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Batch Import & Handoff Controls */}
              {allExtractedItems.length > 0 && (
                <SurfaceCard padding="sm" className="border-[var(--ef-border-strong)]">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-end">
                    <div className="md:col-span-4">
                      <Field label={`导入目标（已选 ${selectedMediaIds.size}）`}>
                        <Select
                          value={importMode}
                          onChange={(e) =>
                            setImportMode(
                              e.target.value as
                                | 'assets_only'
                                | 'attach_competitor'
                                | 'attach_source'
                                | 'create_sku'
                                | 'auto_roles'
                            )
                          }
                        >
                          <option value="auto_roles">按角色绑定至指定 SKU</option>
                          <option value="assets_only">仅入库素材库</option>
                          <option value="attach_competitor">绑定为 SKU 竞品参考</option>
                          <option value="attach_source">绑定为 SKU 货源底图</option>
                          <option value="create_sku">新建 SKU 并打开工作流</option>
                        </Select>
                      </Field>
                    </div>

                    {(importMode === 'attach_source' ||
                      importMode === 'attach_competitor' ||
                      importMode === 'auto_roles') && (
                      <div className="md:col-span-5">
                        <Field label="目标 SKU">
                          <Select
                            value={targetSkuId}
                            onChange={(e) => setTargetSkuId(e.target.value)}
                          >
                            {skus.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.sku_code} · {s.product_name}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      </div>
                    )}

                    {importMode === 'create_sku' && (
                      <>
                        <div className="md:col-span-2">
                          <Field label="SKU 编号">
                            <Input
                              mono
                              value={newSkuCode}
                              onChange={(e) => setNewSkuCode(e.target.value)}
                            />
                          </Field>
                        </div>
                        <div className="md:col-span-3">
                          <Field label="商品名称">
                            <Input
                              value={newProductName}
                              onChange={(e) => setNewProductName(e.target.value)}
                              placeholder="填写商品名称..."
                            />
                          </Field>
                        </div>
                      </>
                    )}

                    <div className="md:col-span-3">
                      <Button
                        variant="primary"
                        size="md"
                        loading={importing}
                        disabled={importing || selectedMediaIds.size === 0}
                        className="w-full"
                        leftIcon={
                          importMode === 'create_sku' ? (
                            <Plus className="h-3.5 w-3.5" />
                          ) : (
                            <Layers className="h-3.5 w-3.5" />
                          )
                        }
                        onClick={() => void handleImportSelected()}
                      >
                        {importing ? '正在入库...' : `导入选中素材 (${selectedMediaIds.size})`}
                      </Button>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border)] pt-3">
                    {importMode === 'create_sku' ? (
                      <div className="flex w-full flex-wrap items-center gap-2 text-[11px] text-[var(--ef-ink-muted)] sm:w-auto">
                        <span className="shrink-0">绑定品牌套件：</span>
                        <Select
                          inputSize="sm"
                          value={newBrandId}
                          onChange={(e) => setNewBrandId(e.target.value)}
                          className="w-full sm:w-40"
                        >
                          {brands.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </Select>
                      </div>
                    ) : (
                      <span />
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="xs"
                        data-testid="extractor-handoff-batch"
                        disabled={importing || selectedMediaIds.size === 0}
                        leftIcon={<Plus className="h-3 w-3" />}
                        onClick={() => void handleImportSelected('batch')}
                      >
                        转批量任务
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        data-testid="extractor-handoff-workflow"
                        disabled={importing || selectedMediaIds.size === 0}
                        leftIcon={<GitBranch className="h-3 w-3" />}
                        onClick={() => void handleImportSelected('workflow')}
                      >
                        建工作流
                      </Button>
                    </div>
                  </div>
                </SurfaceCard>
              )}
            </div>
          )}
        </div>
      )}
      {reviewTarget && (
        <MediaReviewDialog
          target={reviewTarget}
          canReview={Boolean(currentUser && currentUser.role !== 'viewer')}
          onClose={() => setReviewTarget(null)}
          onReviewed={(review) => {
            const targetSkuId = reviewTarget.skuId;
            const isArtifact = reviewTarget.kind === 'artifact';
            setReviewTarget(null);
            setNotice({
              type: 'info',
              text: review.status === 'APPROVED' ? '素材审校已通过' : '素材已退回',
            });
            if (isArtifact) {
              invalidateMediaReviews([targetSkuId]);
            } else {
              void fetchState();
            }
          }}
        />
      )}
    </PageShell>
  );
}
