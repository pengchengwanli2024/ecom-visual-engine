import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Check,
  Clapperboard,
  GitBranch,
  Globe,
  Info,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Store,
  Tag,
  Terminal,
  Wand2,
} from 'lucide-react';
import {
  launchMarketplaceItem,
  listMarketplaceItems,
  toggleMarketplaceItem,
} from '../api/marketplace';
import {
  buildFallbackMarketplaceResponse,
  consumePendingMarketplaceSourceFilter,
  MARKETPLACE_KIND_LABELS,
  MARKETPLACE_SOURCE_META,
  navigateForMarketplaceTarget,
  type MarketplaceNavigationDriver,
} from '../constants/marketplaceCatalog';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  MarketplaceItem,
  MarketplaceKind,
  MarketplaceSource,
} from '../types/workbench';
import {
  Badge,
  Button,
  EmptyState,
  Input,
  ModalShell,
  PageShell,
  SectionHeader,
  SegmentedTabs,
  SurfaceCard,
  type SegmentedTabItem,
} from './ui';

type SourceFilter = 'all' | MarketplaceSource;
type KindFilter = 'all' | MarketplaceKind;

const KIND_FILTER_OPTIONS: ReadonlyArray<{ id: KindFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'skill', label: '技能' },
  { id: 'plugin', label: '插件' },
  { id: 'template', label: '模板' },
];

const SOURCE_VISUAL_ICON: Record<MarketplaceSource, typeof Sparkles> = {
  lovart: Wand2,
  tapnow: GitBranch,
  libtv: Clapperboard,
  ecommerce: Globe,
};

const CANONICAL_TARGET_VIEWS = new Set([
  'home',
  'workspace',
  'batch',
  'matrix',
  'brands',
  'workflow',
  'canvas',
  'studio',
  'video',
  'smart-ops',
  'commerce',
  'intel',
  'marketplace',
  'research',
  'assets',
  'settings',
]);

function mergeCatalogWithRemote(
  remoteItems: MarketplaceItem[]
): MarketplaceItem[] {
  const baseCatalog = buildFallbackMarketplaceResponse().items;
  const baseMap = new Map(baseCatalog.map((entry) => [entry.id, entry]));
  const seen = new Set<string>();
  const merged: MarketplaceItem[] = [];

  for (const base of baseCatalog) {
    const remote = remoteItems.find((r) => r.id === base.id);
    seen.add(base.id);
    if (!remote) {
      merged.push(base);
      continue;
    }
    merged.push({
      ...base,
      ...remote,
      capabilities:
        remote.capabilities && remote.capabilities.length > 0
          ? remote.capabilities
          : base.capabilities,
      contracts:
        remote.contracts && remote.contracts.length > 0
          ? remote.contracts
          : base.contracts,
      trigger_keywords:
        remote.trigger_keywords && remote.trigger_keywords.length > 0
          ? remote.trigger_keywords
          : base.trigger_keywords,
      suggested_prompts:
        remote.suggested_prompts && remote.suggested_prompts.length > 0
          ? remote.suggested_prompts
          : base.suggested_prompts,
      launch_target: {
        ...base.launch_target,
        ...(remote.launch_target ?? {}),
      },
    });
  }

  for (const remote of remoteItems) {
    if (!seen.has(remote.id) && !baseMap.has(remote.id)) {
      merged.push(remote);
    }
  }
  return merged;
}

export function MarketplaceView() {
  const skus = useWorkbenchStore((s) => s.skus);
  const tasks = useWorkbenchStore((s) => s.tasks);
  const selectedSkuId = useWorkbenchStore((s) => s.selectedSkuId);
  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const setWorkspaceSubTab = useWorkbenchStore((s) => s.setWorkspaceSubTab);
  const openWorkspaceTab = useWorkbenchStore((s) => s.openWorkspaceTab);
  const setSmartOpsTab = useWorkbenchStore((s) => s.setSmartOpsTab);
  const setAssetHubTab = useWorkbenchStore((s) => s.setAssetHubTab);
  const openCanvasForSku = useWorkbenchStore((s) => s.openCanvasForSku);
  const openStudioForTask = useWorkbenchStore((s) => s.openStudioForTask);
  const openVideoDirector = useWorkbenchStore((s) => s.openVideoDirector);
  const openCopilot = useWorkbenchStore((s) => s.openCopilot);
  const setNewSkuModalOpen = useWorkbenchStore((s) => s.setNewSkuModalOpen);
  const applyWorkflowBlueprint = useWorkbenchStore(
    (s) => s.applyWorkflowBlueprint
  );
  const setNotice = useWorkbenchStore((s) => s.setNotice);

  const [items, setItems] = useState<MarketplaceItem[]>(
    () => buildFallbackMarketplaceResponse().items
  );
  const [syncing, setSyncing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(
    () => consumePendingMarketplaceSourceFilter() ?? 'all'
  );
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [detailItemId, setDetailItemId] = useState<string | null>(null);

  const loadItems = useCallback(async (signal?: AbortSignal) => {
    setSyncing(true);
    try {
      const res = await listMarketplaceItems({}, signal);
      if (res && Array.isArray(res.items) && res.items.length > 0) {
        setItems(mergeCatalogWithRemote(res.items));
      }
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') return;
      // Preserve local catalog fallback when offline
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadItems(controller.signal);
    return () => controller.abort();
  }, [loadItems]);

  const activeSkuId = selectedSkuId ?? skus[0]?.id ?? null;

  const firstTaskIdForSku = useMemo(() => {
    const scoped = activeSkuId
      ? tasks.filter((t) => t.sku_id === activeSkuId)
      : tasks;
    const pool = scoped.length > 0 ? scoped : tasks;
    return (
      pool.find((t) => t.task_type !== 'video' && Boolean(t.output_url))?.id ??
      pool.find((t) => Boolean(t.output_url))?.id ??
      pool[0]?.id ??
      null
    );
  }, [tasks, activeSkuId]);

  const navDriver = useMemo<MarketplaceNavigationDriver>(
    () => ({
      selectedSkuId,
      firstSkuId: skus[0]?.id ?? null,
      firstTaskIdForSku,
      setActiveView,
      setWorkspaceSubTab,
      openWorkspaceTab,
      setSmartOpsTab,
      setAssetHubTab,
      openCanvasForSku,
      openStudioForTask,
      openVideoDirector,
      openCopilot,
      setNewSkuModalOpen,
      applyWorkflowBlueprint,
      setNotice,
    }),
    [
      selectedSkuId,
      skus,
      firstTaskIdForSku,
      setActiveView,
      setWorkspaceSubTab,
      openWorkspaceTab,
      setSmartOpsTab,
      setAssetHubTab,
      openCanvasForSku,
      openStudioForTask,
      openVideoDirector,
      openCopilot,
      setNewSkuModalOpen,
      applyWorkflowBlueprint,
      setNotice,
    ]
  );

  const stats = useMemo(() => {
    const bySource: Record<MarketplaceSource, number> = {
      lovart: 0,
      tapnow: 0,
      libtv: 0,
      ecommerce: 0,
    };
    let enabled = 0;
    for (const item of items) {
      if (item.enabled) enabled += 1;
      bySource[item.source] = (bySource[item.source] ?? 0) + 1;
    }
    return {
      total: items.length,
      enabled,
      bySource,
    };
  }, [items]);

  const sourceTabs = useMemo<ReadonlyArray<SegmentedTabItem<SourceFilter>>>(
    () => [
      { id: 'all', label: '全部', count: stats.total, testId: 'marketplace-tab-all' },
      {
        id: 'lovart',
        label: 'Lovart',
        count: stats.bySource.lovart,
        testId: 'marketplace-tab-lovart',
      },
      {
        id: 'tapnow',
        label: 'TapNow',
        count: stats.bySource.tapnow,
        testId: 'marketplace-tab-tapnow',
      },
      {
        id: 'libtv',
        label: 'LibTV',
        count: stats.bySource.libtv,
        testId: 'marketplace-tab-libtv',
      },
      {
        id: 'ecommerce',
        label: '跨境电商',
        count: stats.bySource.ecommerce,
        testId: 'marketplace-tab-ecommerce',
      },
    ],
    [stats]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false;
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (!q) return true;
      const haystack = [
        item.id,
        item.slug,
        item.name,
        item.title_zh,
        item.summary,
        ...item.capabilities,
        ...item.trigger_keywords,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, sourceFilter, kindFilter, searchQuery]);

  const detailItem = useMemo(
    () => items.find((item) => item.id === detailItemId) ?? null,
    [items, detailItemId]
  );

  const handleToggleItem = async (item: MarketplaceItem) => {
    if (togglingIds[item.id]) return;
    const nextEnabled = !item.enabled;

    setTogglingIds((prev) => ({ ...prev, [item.id]: true }));
    setItems((prev) =>
      prev.map((entry) =>
        entry.id === item.id ? { ...entry, enabled: nextEnabled } : entry
      )
    );

    try {
      const updated = await toggleMarketplaceItem(item.id, nextEnabled);
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id ? { ...entry, ...updated } : entry
        )
      );
      setNotice({
        type: 'info',
        text: `${nextEnabled ? '已启用' : '已停用'}「${item.title_zh}」`,
      });
    } catch (error) {
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id ? { ...entry, enabled: !nextEnabled } : entry
        )
      );
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? `保存失败，已回滚：${error.message}`
            : '更新状态失败，已回滚',
      });
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const recordLaunchBestEffort = async (item: MarketplaceItem) => {
    try {
      const res = await launchMarketplaceItem(item.id);
      if (res?.item) {
        setItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id ? { ...entry, ...res.item } : entry
          )
        );
      }
      const returnedTarget = res?.launch_target;
      if (
        returnedTarget &&
        typeof returnedTarget.view === 'string' &&
        CANONICAL_TARGET_VIEWS.has(returnedTarget.view)
      ) {
        return returnedTarget;
      }
      return item.launch_target;
    } catch {
      return item.launch_target;
    }
  };

  const handleLaunchUse = async (
    item: MarketplaceItem,
    applyBlueprint = false
  ) => {
    setLaunchingId(item.id);
    try {
      const target = await recordLaunchBestEffort(item);
      setDetailItemId(null);
      try {
        await navigateForMarketplaceTarget(target, navDriver, {
          applyBlueprint,
          itemTitle: item.title_zh,
        });
      } catch {
        const skillCommand = item.launch_target.copilot_skill_id || item.slug;
        const body = (item.suggested_prompts[0] || item.summary).trim();
        openCopilot({
          prompt: body.startsWith('/') ? body : `/${skillCommand} ${body}`,
        });
      }
    } finally {
      setLaunchingId(null);
    }
  };

  const handleLaunchCopilot = async (
    item: MarketplaceItem,
    customPrompt?: string
  ) => {
    setLaunchingId(item.id);
    try {
      await recordLaunchBestEffort(item);
      const skillCommand = item.launch_target.copilot_skill_id || item.slug;
      const body = (customPrompt || item.suggested_prompts[0] || item.summary).trim();
      const promptText = body.startsWith('/') ? body : `/${skillCommand} ${body}`;
      setDetailItemId(null);
      openCopilot({ prompt: promptText });
    } finally {
      setLaunchingId(null);
    }
  };

  const resetFilters = () => {
    setSearchQuery('');
    setSourceFilter('all');
    setKindFilter('all');
  };

  return (
    <PageShell ariaLabel="应用市场">
      {/* 1. Unified Compact Filter Toolbar */}
      <SurfaceCard
        variant="glass"
        padding="sm"
        data-testid="marketplace-toolbar"
        className="flex min-w-0 flex-wrap items-center justify-between gap-2.5"
      >
        <div className="flex min-w-0 max-w-full flex-1 flex-wrap items-center gap-2.5">
          <SegmentedTabs
            ariaLabel="按能力来源筛选"
            items={sourceTabs}
            value={sourceFilter}
            onChange={setSourceFilter}
            size="sm"
            variant="pill"
            className="max-w-full"
          />

          <div
            role="group"
            aria-label="按类型筛选"
            className="flex flex-wrap items-center gap-1"
          >
            {KIND_FILTER_OPTIONS.map((opt) => {
              const active = kindFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`marketplace-kind-${opt.id}`}
                  onClick={() => setKindFilter(opt.id)}
                  className={`ef-spring inline-flex h-7 items-center rounded-full border px-2.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] ${
                    active
                      ? 'border-transparent bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
          <div className="min-w-0 flex-1 sm:w-56 sm:flex-none">
            <Input
              data-testid="marketplace-search-input"
              aria-label="搜索应用市场能力"
              placeholder="搜索能力或关键词…"
              leftIcon={<Search className="h-3.5 w-3.5" />}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <Button
            variant="ghost"
            size="xs"
            aria-label="刷新目录"
            title="刷新目录"
            loading={syncing}
            data-testid="marketplace-refresh-btn"
            onClick={() => void loadItems()}
          >
            {!syncing && <RefreshCw className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </SurfaceCard>

      {/* 2. High-Craft Monochrome Card Grid */}
      {filteredItems.length === 0 ? (
        <EmptyState
          icon={Store}
          title="无匹配能力"
          actions={
            <Button variant="secondary" size="sm" onClick={resetFilters}>
              重置筛选
            </Button>
          }
        />
      ) : (
        <div
          data-testid="marketplace-grid"
          className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
        >
          {filteredItems.map((item) => {
            const sourceMeta = MARKETPLACE_SOURCE_META[item.source];
            const kindLabel = MARKETPLACE_KIND_LABELS[item.kind];
            const SourceIcon = SOURCE_VISUAL_ICON[item.source] ?? Sparkles;
            const isToggling = Boolean(togglingIds[item.id]);
            const isLaunching = launchingId === item.id;

            return (
              <SurfaceCard
                key={item.id}
                variant="interactive"
                padding="none"
                data-testid={`marketplace-card-${item.id}`}
                className="flex flex-col justify-between overflow-hidden"
              >
                {/* Studio Visual Spec Header Strip (Lovart × TapNow App Card) */}
                <div className="studio-artboard-bg flex items-center justify-between gap-2 border-b border-[var(--ef-border)] px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)]">
                      <SourceIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="bg-[var(--ef-surface)]">
                        {sourceMeta?.label ?? item.source}
                      </Badge>
                      <Badge variant="neutral">{kindLabel}</Badge>
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={item.enabled}
                    disabled={isToggling}
                    data-testid={`marketplace-toggle-${item.id}`}
                    onClick={() => void handleToggleItem(item)}
                    className={`ef-spring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] disabled:opacity-50 ${
                      item.enabled
                        ? 'border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${
                        item.enabled
                          ? 'bg-[var(--ef-verified)]'
                          : 'bg-[var(--ef-ink-muted)]'
                      }`}
                    />
                    <span>{item.enabled ? '已启用' : '启用'}</span>
                  </button>
                </div>

                {/* Card Body */}
                <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                  <div className="space-y-2.5">
                    <div className="min-w-0 space-y-1">
                      <h2 className="truncate text-sm font-semibold text-[var(--ef-ink)]">
                        {item.title_zh}
                      </h2>
                      <p className="line-clamp-1 text-xs text-[var(--ef-ink-secondary)]">
                        {item.summary}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {item.capabilities.slice(0, 3).map((cap) => (
                        <span
                          key={cap}
                          className="max-w-full truncate rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--ef-ink-muted)]"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Action Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-divider)] pt-3">
                    <Button
                      variant="ghost"
                      size="xs"
                      pill
                      leftIcon={<Info className="h-3 w-3" />}
                      data-testid={`marketplace-detail-btn-${item.id}`}
                      onClick={() => setDetailItemId(item.id)}
                    >
                      详情
                    </Button>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="xs"
                        pill
                        leftIcon={<Bot className="h-3 w-3" />}
                        disabled={isLaunching}
                        data-testid={`marketplace-copilot-btn-${item.id}`}
                        onClick={() => void handleLaunchCopilot(item)}
                      >
                        唤起助手
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        pill
                        leftIcon={<Play className="h-3 w-3" />}
                        loading={isLaunching}
                        data-testid={`marketplace-launch-btn-${item.id}`}
                        onClick={() => void handleLaunchUse(item)}
                      >
                        立即使用
                      </Button>
                    </div>
                  </div>
                </div>
              </SurfaceCard>
            );
          })}
        </div>
      )}

      {/* 3. Skill / Plugin / Template Detail Drawer */}
      <ModalShell
        open={Boolean(detailItem)}
        onClose={() => setDetailItemId(null)}
        mode="drawer"
        maxWidthClass="w-full sm:max-w-[440px]"
        title={detailItem?.title_zh ?? ''}
        subtitle={
          detailItem
            ? `${MARKETPLACE_SOURCE_META[detailItem.source]?.label ?? detailItem.source} · ${
                MARKETPLACE_KIND_LABELS[detailItem.kind]
              } · v${detailItem.version}`
            : undefined
        }
        ariaLabel={detailItem ? `${detailItem.title_zh} 详情` : '能力详情'}
        headerActions={
          detailItem ? (
            <Button
              variant={detailItem.enabled ? 'secondary' : 'primary'}
              size="xs"
              loading={Boolean(togglingIds[detailItem.id])}
              data-testid="marketplace-drawer-toggle"
              onClick={() => void handleToggleItem(detailItem)}
            >
              {detailItem.enabled ? '已启用' : '启用'}
            </Button>
          ) : null
        }
        footer={
          detailItem ? (
            <>
              {detailItem.launch_target.blueprint_id && (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<GitBranch className="h-3.5 w-3.5" />}
                  loading={launchingId === detailItem.id}
                  data-testid="marketplace-drawer-blueprint"
                  onClick={() => void handleLaunchUse(detailItem, true)}
                >
                  创建工作流
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Bot className="h-3.5 w-3.5" />}
                disabled={launchingId === detailItem.id}
                data-testid="marketplace-drawer-copilot"
                onClick={() => void handleLaunchCopilot(detailItem)}
              >
                唤起助手
              </Button>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Play className="h-3.5 w-3.5" />}
                loading={launchingId === detailItem.id}
                data-testid="marketplace-drawer-launch"
                onClick={() => void handleLaunchUse(detailItem)}
              >
                立即使用
              </Button>
            </>
          ) : null
        }
      >
        {detailItem && (
          <div
            data-testid="marketplace-detail-drawer"
            className="space-y-5"
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">
                  {MARKETPLACE_SOURCE_META[detailItem.source]?.label ?? detailItem.source}
                </Badge>
                <Badge variant="outline" mono>
                  {detailItem.slug}
                </Badge>
                <Badge
                  variant="neutral"
                  dot={detailItem.enabled ? 'verified' : 'muted'}
                >
                  {detailItem.enabled ? '已启用' : '已停用'}
                </Badge>
                {detailItem.launch_target.blueprint_id && (
                  <Badge variant="accent" mono>
                    模板 {detailItem.launch_target.blueprint_id}
                  </Badge>
                )}
                {typeof detailItem.usage_count === 'number' &&
                  detailItem.usage_count > 0 && (
                    <Badge variant="outline" mono>
                      {detailItem.usage_count} 次调用
                    </Badge>
                  )}
              </div>
              <p className="text-xs leading-relaxed text-[var(--ef-ink-secondary)]">
                {detailItem.summary}
              </p>
            </div>

            <div className="space-y-2">
              <SectionHeader title="核心能力" icon={Sparkles} borderBottom />
              <ul className="space-y-2 pt-1">
                {detailItem.capabilities.map((cap) => (
                  <li
                    key={cap}
                    className="flex items-start gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)]"
                  >
                    <Check
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ef-verified)]"
                      aria-hidden="true"
                    />
                    <span>{cap}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <SectionHeader
                title="工程契约"
                icon={ShieldCheck}
                borderBottom
              />
              <ul className="space-y-1.5 pt-1">
                {detailItem.contracts.map((contract) => (
                  <li
                    key={contract}
                    className="flex items-start gap-2 text-xs text-[var(--ef-ink-secondary)]"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ef-accent)]"
                    />
                    <span>{contract}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <SectionHeader title="关键词" icon={Tag} borderBottom />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {detailItem.trigger_keywords.map((kw) => (
                  <Badge key={kw} variant="neutral">
                    {kw}
                  </Badge>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <SectionHeader
                title="推荐指令"
                icon={Terminal}
                borderBottom
              />
              <div className="space-y-2 pt-1">
                {detailItem.suggested_prompts.map((promptText, idx) => (
                  <button
                    key={promptText}
                    type="button"
                    data-testid={`marketplace-drawer-prompt-${idx}`}
                    onClick={() => void handleLaunchCopilot(detailItem, promptText)}
                    className="ef-spring flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2.5 text-left text-xs text-[var(--ef-ink)] hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
                  >
                    <span className="leading-relaxed">{promptText}</span>
                    <Bot
                      className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]"
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </ModalShell>
    </PageShell>
  );
}
