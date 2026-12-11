import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckSquare,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  AssetType,
  ExtractedMediaItem,
  ExtractedPageResult,
  ResearchReport,
} from '../types/workbench';
import { InfoTip } from './InfoTip';
import { SafeImage } from './SafeImage';
import { ProductFoldersPanel } from './ProductFoldersPanel';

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

export function AssetLibraryView() {
  const {
    assets,
    skus,
    brands,
    researchReports,
    selectedSkuId,
    statePagination,
    loadMoreSkus,
    assetHubTab,
    pendingExtractUrls,
    pendingResearchContext,
    setAssetHubTab,
    openExtractorWithUrls,
    clearPendingExtractUrls,
    openCanvasForSku,
    runKeywordResearch,
    deleteResearchReport,
    extractMediaFromUrls,
    importExtractedMedia,
    setNotice,
  } = useWorkbenchStore();

  // --- Sub-tab 1: Library state ---
  const [typeFilter, setTypeFilter] = useState<'all' | AssetType>('all');
  const [query, setQuery] = useState('');
  const [loadingMoreAssets, setLoadingMoreAssets] = useState(false);

  // --- Sub-tab 2: Keyword Research state ---
  const [keyword, setKeyword] = useState('');
  const [market, setMarket] = useState(MARKET_OPTIONS[0]);
  const [platform, setPlatform] = useState(PLATFORM_OPTIONS[0]);
  const [researching, setResearching] = useState(false);
  const [activeReportId, setActiveReportId] = useState<string | null>(null);
  const [checkedLinks, setCheckedLinks] = useState<Set<string>>(new Set());

  // --- Sub-tab 3: URL Media Extractor state ---
  const [urlsInput, setUrlsInput] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractedPages, setExtractedPages] = useState<ExtractedPageResult[]>([]);
  const [pageRoles, setPageRoles] = useState<Record<string, AssetRole>>({});
  const [mediaFilter, setMediaFilter] = useState<'all' | 'image' | 'video'>('all');
  const [selectedMediaIds, setSelectedMediaIds] = useState<Set<string>>(new Set());
  const [importMode, setImportMode] = useState<
    | 'assets_only'
    | 'attach_competitor'
    | 'attach_source'
    | 'create_sku'
    | 'auto_roles'
  >('auto_roles');
  const [targetSkuId, setTargetSkuId] = useState(selectedSkuId || skus[0]?.id || '');
  const [newSkuCode, setNewSkuCode] = useState(`SKU-${Date.now().toString().slice(-4)}`);
  const [newProductName, setNewProductName] = useState('');
  const [newBrandId, setNewBrandId] = useState(brands[0]?.id ?? '');
  const [importing, setImporting] = useState(false);

  const activeReport: ResearchReport | null = useMemo(() => {
    if (!researchReports.length) return null;
    return (
      researchReports.find((r) => r.id === activeReportId) ?? researchReports[0]
    );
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
      if (typeFilter !== 'all' && a.asset_type !== typeFilter) return false;
      if (q) {
        return (
          a.label.toLowerCase().includes(q) ||
          (a.sku_code || '').toLowerCase().includes(q) ||
          a.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [assets, typeFilter, query]);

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
          pages.map((page) => [
            page.source_url,
            page.suggested_role || 'unknown',
          ])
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

  const handleImportSelected = async () => {
    const allItems = extractedPages.flatMap((p) => p.items);
    const chosen = allItems
      .filter((item) => selectedMediaIds.has(item.id))
      .map((item) => ({
        ...item,
        role:
          pageRoles[item.source_page] ||
          item.role ||
          ('unknown' as AssetRole),
      }));
    if (chosen.length === 0) {
      setNotice({ type: 'error', text: '请先勾选至少一个提取出的图片或视频' });
      return;
    }
    setImporting(true);
    try {
      const result = await importExtractedMedia({
        items: chosen,
        mode: importMode,
        skuId:
          importMode === 'attach_source' ||
          importMode === 'attach_competitor' ||
          importMode === 'auto_roles'
            ? targetSkuId
            : undefined,
        skuCode: importMode === 'create_sku' ? newSkuCode : undefined,
        productName:
          importMode === 'create_sku'
            ? newProductName.trim() || chosen[0]?.alt || '调研导入新品'
            : undefined,
        brandId: importMode === 'create_sku' ? newBrandId : undefined,
        sellingPoints:
          importMode === 'create_sku'
            ? pendingResearchContext?.sellingPoints
            : undefined,
      });
      if (result && importMode === 'create_sku' && result.skuId) {
        openCanvasForSku(result.skuId);
      } else if (result && importMode === 'assets_only') {
        setAssetHubTab('library');
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--ef-bg)]">
      {/* Sub-navigation Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold text-[var(--ef-ink)]">资产目录与选品调研</h1>
          <InfoTip
            align="left"
            content="按产品自动归档型号/规格/颜色/原图与产成品目录，支持 AI 关键词竞品调研与批量链接提图/提视频。"
          />
        </div>

        <div
          role="tablist"
          aria-label="产品目录与调研素材功能切换"
          className="flex flex-wrap items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5"
        >
          {(
            [
              {
                id: 'folders',
                label: `产品文件夹 (${skus.length})`,
                icon: FolderOpen,
              },
              { id: 'library', label: `全局素材库 (${assets.length})`, icon: Layers },
              {
                id: 'research',
                label: `AI 关键词调研 (${researchReports.length})`,
                icon: Globe,
              },
              { id: 'extractor', label: '链接提图/视频', icon: Link2 },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = assetHubTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setAssetHubTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                    : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-auto p-6">
        {/* ============================================================
            SUB-TAB 0: AUTOMATIC PRODUCT FOLDERS & DOSSIER MANAGER
           ============================================================ */}
        {assetHubTab === 'folders' && <ProductFoldersPanel />}

        {/* ============================================================
            SUB-TAB 1: ASSET LIBRARY
           ============================================================ */}
        {assetHubTab === 'library' && (
          <div className="mx-auto w-full max-w-6xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ef-ink-muted)]" />
                <input
                  type="text"
                  aria-label="搜索素材库"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="筛选 SKU、标签或素材名..."
                  className="w-64 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] py-1.5 pl-8 pr-3 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
                />
              </div>

              <div
                role="tablist"
                aria-label="素材类型筛选"
                className="flex items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5"
              >
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'source', label: '货源图' },
                    { id: 'competitor', label: '竞品参考' },
                    { id: 'generated', label: 'AI 生成图' },
                    { id: 'video', label: '视频成片' },
                    { id: 'logo', label: 'Logo 贴图' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={typeFilter === tab.id}
                    onClick={() => setTypeFilter(tab.id)}
                    className={`rounded-lg px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                      typeFilter === tab.id
                        ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {filteredAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="group overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] shadow-[var(--ef-shadow-card)] transition-colors hover:border-[var(--ef-border-strong)]"
                >
                  <div className="relative aspect-square overflow-hidden bg-[var(--ef-surface-subtle)]">
                    <SafeImage
                      src={asset.url}
                      alt={asset.label}
                      videoControls={asset.asset_type === 'video'}
                    />
                    <a
                      href={asset.url}
                      download={`${asset.sku_code || 'asset'}_${asset.id}`}
                      data-photo-scrim="true"
                      className="absolute right-2 top-2 rounded-lg bg-black/75 p-1.5 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black"
                      title="下载原文件"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  </div>
                  <div className="p-3">
                    <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                      {asset.label}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                      {asset.sku_code && (
                        <>
                          <span className="font-mono-tabular text-[var(--ef-ink-secondary)]">
                            {asset.sku_code}
                          </span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                      <span className="truncate">
                        {asset.tags
                          .map(
                            (tag) =>
                              ({
                                source: '货源图',
                                competitor: '竞品参考',
                                generated: 'AI 生成图',
                                video: '视频成片',
                                logo: 'Logo 贴图',
                                cutout: '透明底抠图',
                                PREVIEW: '本地预览',
                                PASSED: '质检通过',
                                COMPLETED: '已完成',
                                DONE: '已完成',
                              }[tag] || tag)
                          )
                          .join(' · ')}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {statePagination?.has_more && (
              <div
                role="status"
                className="flex items-center justify-between rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-[11px] text-[var(--ef-ink-muted)]"
              >
                <span className="font-mono-tabular">
                  已加载 {skus.length}/{statePagination.total} 个 SKU 的目录素材
                </span>
                <button
                  type="button"
                  disabled={loadingMoreAssets}
                  onClick={async () => {
                    setLoadingMoreAssets(true);
                    try {
                      await loadMoreSkus();
                    } finally {
                      setLoadingMoreAssets(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 font-medium text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
                >
                  {loadingMoreAssets && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  加载更多目录素材
                </button>
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            SUB-TAB 2: AI KEYWORD COMPETITOR & SUPPLIER RESEARCH
           ============================================================ */}
        {assetHubTab === 'research' && (
          <div className="mx-auto w-full max-w-6xl space-y-5">
            {/* Research Input Bar */}
            <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)]">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <div className="md:col-span-5">
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    产品关键词 / 品类词
                  </label>
                  <input
                    type="text"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !researching) void handleRunResearch();
                    }}
                    placeholder="手摇咖啡磨豆机 / MagSafe aluminum charger"
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    目标市场
                  </label>
                  <select
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  >
                    {MARKET_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                    调研渠道
                  </label>
                  <select
                    value={platform}
                    onChange={(e) => setPlatform(e.target.value)}
                    className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                  >
                    {PLATFORM_OPTIONS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end md:col-span-2">
                  <button
                    type="button"
                    disabled={researching}
                    onClick={() => void handleRunResearch()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3.5 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                  >
                    {researching ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {researching ? '检索中...' : '检索公开页面'}
                  </button>
                </div>
              </div>
            </div>

            {researchReports.length === 0 ? (
              <div className="flex h-60 flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-6 text-center">
                <Globe className="h-6 w-6 text-[var(--ef-ink-muted)]" />
                <div className="mt-3 text-sm font-medium text-[var(--ef-ink)]">
                  输入关键词，检索竞品与货源链接
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                {/* Left History List */}
                <div className="space-y-2 lg:col-span-3">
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
                        className="rounded p-1 text-[var(--ef-ink-muted)] opacity-0 transition-opacity group-hover:opacity-100 hover:text-[var(--ef-blocked)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Right Report Detail + Selectable Links Handoff */}
                {activeReport && (
                  <div className="space-y-4 lg:col-span-9">
                    <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-5 shadow-[var(--ef-shadow-card)]">
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ef-border)] pb-3.5">
                        <div>
                          <div className="text-base font-semibold text-[var(--ef-ink)]">
                            {activeReport.keyword}
                          </div>
                          <div className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                            {activeReport.market} · {activeReport.platform}
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-1.5 text-xs">
                          <span className="text-[var(--ef-ink-muted)]">主流价位带：</span>
                          <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
                            {activeReport.price_band}
                          </span>
                        </div>
                      </div>

                      <p className="mt-3.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                        {activeReport.summary}
                      </p>

                      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                        <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3.5">
                          <div className="text-xs font-semibold text-[var(--ef-ink)]">
                            视觉趋势
                          </div>
                          <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                            {activeReport.visual_trends.map((item, idx) => (
                              <li key={idx}>· {item}</li>
                            ))}
                          </ul>
                        </div>

                        <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3.5">
                          <div className="text-xs font-semibold text-[var(--ef-ink)]">
                            用户痛点
                          </div>
                          <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                            {activeReport.pain_points.map((item, idx) => (
                              <li key={idx}>· {item}</li>
                            ))}
                          </ul>
                        </div>

                        <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3.5">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#2563EB]" aria-hidden="true" />
                            核心卖点
                          </div>
                          <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                            {activeReport.selling_points.map((item, idx) => (
                              <li key={idx}>· {item}</li>
                            ))}
                          </ul>
                        </div>

                        <div className="rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3.5">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ef-ink)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" aria-hidden="true" />
                            落地建议
                          </div>
                          <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                            {activeReport.recommendations.map((item, idx) => (
                              <li key={idx}>· {item}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>

                    {/* Extracted Grounded Links -> One-Click Handoff to Batch Extractor */}
                    <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-5 shadow-[var(--ef-shadow-card)]">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ef-border)] pb-3.5">
                        <div className="text-sm font-semibold text-[var(--ef-ink)]">
                          参考链接 ({activeReport.links.length})
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (checkedLinks.size === activeReport.links.length) {
                                setCheckedLinks(new Set());
                              } else {
                                setCheckedLinks(
                                  new Set(activeReport.links.map((l) => l.url))
                                );
                              }
                            }}
                            className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                          >
                            {checkedLinks.size === activeReport.links.length
                              ? '取消全选'
                              : '全选链接'}
                          </button>
                          <button
                            type="button"
                            disabled={checkedLinks.size === 0}
                            onClick={() =>
                              openExtractorWithUrls(Array.from(checkedLinks), {
                                keyword: activeReport.keyword,
                                sellingPoints: activeReport.selling_points,
                              })
                            }
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
                          >
                            批量提取图片/视频 ({checkedLinks.size})
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {activeReport.links.length === 0 ? (
                        <div className="py-6 text-center text-xs text-[var(--ef-ink-muted)]">
                          暂无可直连外部页面，可前往「链接提图/视频」手动粘贴链接。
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
                                      <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                                        {link.category === 'supplier'
                                          ? '货源参考'
                                          : link.category === 'competitor'
                                          ? '竞品商品'
                                          : '评测/灵感'}
                                      </span>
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
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            SUB-TAB 3: BATCH URL MEDIA EXTRACTOR (IMAGES + VIDEOS)
           ============================================================ */}
        {assetHubTab === 'extractor' && (
          <div className="mx-auto w-full max-w-6xl space-y-5">
            <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-[var(--ef-ink)]">
                  商品详情页 / 货源页链接（每行 1 个，最多 8 个）
                </label>
              </div>
              <textarea
                rows={4}
                value={urlsInput}
                onChange={(e) => setUrlsInput(e.target.value)}
                placeholder={'https://example.com/product/coffee-grinder\nhttps://example.com/collections/featured'}
                className="mt-2.5 w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-3 font-mono-tabular text-xs leading-relaxed text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
              />
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  disabled={extracting}
                  onClick={() => void handleRunExtract()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-50"
                >
                  {extracting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  {extracting ? '正在提取...' : '批量提取图片与视频'}
                </button>
              </div>
            </div>

            {/* Per-page extraction status */}
            {extractedPages.length > 0 && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-xs shadow-[var(--ef-shadow-card)]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-medium text-[var(--ef-ink)]">
                      已解析 {extractedPages.length} 个链接 ·{' '}
                      <span className="font-mono-tabular font-semibold">
                        {extractedPages.reduce((acc, p) => acc + p.items.length, 0)}
                      </span>{' '}
                      个素材
                    </span>
                    <div className="flex items-center gap-0.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-0.5">
                      {(
                        [
                          { id: 'all', label: '全部' },
                          { id: 'image', label: '图片' },
                          { id: 'video', label: '视频' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setMediaFilter(f.id)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            mediaFilter === f.id
                              ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                              : 'text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      if (selectedMediaIds.size === allExtractedItems.length) {
                        setSelectedMediaIds(new Set());
                      } else {
                        setSelectedMediaIds(
                          new Set(allExtractedItems.map((i) => i.id))
                        );
                      }
                    }}
                    className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                  >
                    {selectedMediaIds.size === allExtractedItems.length &&
                    allExtractedItems.length > 0
                      ? '取消全选'
                      : `全选当前 (${allExtractedItems.length})`}
                  </button>
                </div>

                {/* Show any page errors clearly */}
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

                <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-3.5 shadow-[var(--ef-shadow-card)]">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-[var(--ef-ink)]">
                      链接角色识别
                    </p>
                    <span className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 text-[10px] text-[var(--ef-ink-muted)]">
                      人工确认
                    </span>
                  </div>
                  <div className="space-y-2">
                    {extractedPages.map((page, pageIndex) => {
                      const role = pageRoles[page.source_url] || 'unknown';
                      let host = page.source_url;
                      try {
                        host = new URL(page.source_url).hostname;
                      } catch {
                        // Keep the raw URL for invalid/error pages.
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
                            <p className="max-w-72 text-[10px] leading-4 text-[var(--ef-ink-muted)]">
                              {page.role_reason}
                              {page.role_confidence != null
                                ? ` · ${Math.round(page.role_confidence * 100)}%`
                                : ''}
                            </p>
                          )}
                          <label className="sr-only" htmlFor={`page-role-${pageIndex}`}>
                            标记 {host} 为货源或竞品
                          </label>
                          <select
                            id={`page-role-${pageIndex}`}
                            aria-label={`标记 ${host} 为货源或竞品`}
                            value={role}
                            onChange={(event) =>
                              setPageRoles((current) => ({
                                ...current,
                                [page.source_url]: event.target.value as AssetRole,
                              }))
                            }
                            className="h-8 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink)] outline-none focus:border-[var(--ef-accent)]"
                          >
                            <option value="source">{ROLE_LABELS.source}</option>
                            <option value="competitor">{ROLE_LABELS.competitor}</option>
                            <option value="unknown">{ROLE_LABELS.unknown}</option>
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Extracted Media Grid */}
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
                          <div className="relative aspect-square overflow-hidden bg-[var(--ef-surface-subtle)]">
                            {item.media_type === 'video' ? (
                              <video
                                src={item.url}
                                muted
                                playsInline
                                controls
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <SafeImage src={item.url} alt={item.alt || '提取图片'} />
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
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--ef-ink-secondary)]">
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    role === 'source'
                                      ? 'bg-[#16A34A]'
                                      : role === 'competitor'
                                      ? 'bg-[#2563EB]'
                                      : 'bg-[var(--ef-ink-muted)]'
                                  }`}
                                  aria-hidden="true"
                                />
                                {ROLE_LABELS[role]}
                              </span>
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

                {/* Batch Import Controls Bar */}
                {allExtractedItems.length > 0 && (
                  <div className="rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 shadow-[var(--ef-shadow-card)]">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                      <div className="md:col-span-4">
                        <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                          导入目标（已选 {selectedMediaIds.size}）
                        </label>
                        <select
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
                          className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                        >
                          <option value="auto_roles">
                            按已确认角色自动分货源/竞品并绑定指定 SKU
                          </option>
                          <option value="assets_only">仅下载入库至全局素材资产库</option>
                          <option value="attach_competitor">
                            下载并绑定为指定 SKU 的竞品参考图
                          </option>
                          <option value="attach_source">
                            下载并绑定为指定 SKU 的货源底图
                          </option>
                          <option value="create_sku">
                            一键新建 SKU 批次并直接打开节点画布
                          </option>
                        </select>
                      </div>

                      {(importMode === 'attach_source' ||
                        importMode === 'attach_competitor' ||
                        importMode === 'auto_roles') && (
                        <div className="md:col-span-5">
                          <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                            目标 SKU
                          </label>
                          <select
                            value={targetSkuId}
                            onChange={(e) => setTargetSkuId(e.target.value)}
                            className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                          >
                            {skus.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.sku_code} · {s.product_name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {importMode === 'create_sku' && (
                        <>
                          <div className="md:col-span-2">
                            <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                              SKU 编号
                            </label>
                            <input
                              type="text"
                              value={newSkuCode}
                              onChange={(e) => setNewSkuCode(e.target.value)}
                              className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                            />
                          </div>
                          <div className="md:col-span-3">
                            <label className="mb-1 block text-[11px] font-medium text-[var(--ef-ink-secondary)]">
                              商品名称
                            </label>
                            <input
                              type="text"
                              value={newProductName}
                              onChange={(e) => setNewProductName(e.target.value)}
                              placeholder="填写商品名称..."
                              className="w-full rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2.5 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:border-[var(--ef-accent)] focus:outline-none"
                            />
                          </div>
                        </>
                      )}

                      <div className="flex items-end md:col-span-3">
                        <button
                          type="button"
                          disabled={importing || selectedMediaIds.size === 0}
                          onClick={() => void handleImportSelected()}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] transition-colors hover:bg-[var(--ef-primary-hover)] disabled:opacity-45"
                        >
                          {importing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : importMode === 'create_sku' ? (
                            <Plus className="h-3.5 w-3.5" />
                          ) : (
                            <Layers className="h-3.5 w-3.5" />
                          )}
                          {importing
                            ? '正在入库...'
                            : `导入选中素材 (${selectedMediaIds.size})`}
                        </button>
                      </div>
                    </div>

                    {importMode === 'create_sku' && (
                      <div className="mt-2.5 flex items-center gap-2 text-[11px] text-[var(--ef-ink-muted)]">
                        <span>绑定品牌基因：</span>
                        <select
                          value={newBrandId}
                          onChange={(e) => setNewBrandId(e.target.value)}
                          className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-2 py-1 text-[11px] text-[var(--ef-ink)]"
                        >
                          {brands.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
