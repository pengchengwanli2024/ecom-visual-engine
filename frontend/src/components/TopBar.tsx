import {
  Moon,
  PackageCheck,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  useWorkbenchStore,
  type WorkbenchView,
} from '../store/useWorkbenchStore';
import type { StudioTheme } from '../utils/theme';

const NAV_GROUPS: Array<Array<{ id: WorkbenchView; label: string }>> = [
  [
    { id: 'matrix', label: '批量矩阵' },
    { id: 'canvas', label: '节点画布' },
    { id: 'studio', label: '精修排版' },
    { id: 'video', label: '视频导演' },
  ],
  [
    { id: 'brands', label: '品牌基因' },
    { id: 'assets', label: '调研素材' },
  ],
  [
    { id: 'commerce', label: '经营测算' },
    { id: 'intel', label: '运营智能' },
  ],
];

export function TopBar({
  theme = 'light',
  onToggleTheme,
  onOpenCommandPalette,
  onOpenListingModal,
}: {
  theme?: StudioTheme;
  onToggleTheme?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenListingModal?: () => void;
}) {
  const activeView = useWorkbenchStore((s) => s.activeView);
  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const setNewSkuModalOpen = useWorkbenchStore((s) => s.setNewSkuModalOpen);
  const setCollabDrawerOpen = useWorkbenchStore((s) => s.setCollabDrawerOpen);
  const setAuthModalOpen = useWorkbenchStore((s) => s.setAuthModalOpen);
  const setEngineDrawerOpen = useWorkbenchStore((s) => s.setEngineDrawerOpen);
  const isCopilotOpen = useWorkbenchStore((s) => s.isCopilotOpen);
  const setCopilotOpen = useWorkbenchStore((s) => s.setCopilotOpen);
  const currentUser = useWorkbenchStore((s) => s.currentUser);
  const currentWorkspaceId = useWorkbenchStore((s) => s.currentWorkspaceId);
  const workspaces = useWorkbenchStore((s) => s.workspaces);
  const setCurrentWorkspace = useWorkbenchStore((s) => s.setCurrentWorkspace);
  const onlinePresence = useWorkbenchStore((s) => s.onlinePresence);
  const comments = useWorkbenchStore((s) => s.comments);
  const evolutionProposals = useWorkbenchStore((s) => s.evolutionProposals);
  const sseConnected = useWorkbenchStore((s) => s.sseConnected);
  const queue = useWorkbenchStore((s) => s.queue);
  const engineConfig = useWorkbenchStore((s) => s.engineConfig);

  const openCommentsCount = comments.filter((c) => !c.resolved).length;
  const pendingEvolutionCount = evolutionProposals.filter(
    (p) => p.status === 'pending'
  ).length;
  const onlineCount = Math.max(1, onlinePresence.length);
  const inFlightJobs = queue.activeJobs + queue.queuedJobs;

  const routingPolicy = engineConfig.routing_policy;
  const billingMode = engineConfig.cost_transparency?.billing_mode;
  const imagePref = engineConfig.image_mode_preference;
  const isCloudTier =
    routingPolicy === 'cloud_flagship' ||
    billingMode === 'cloud_metered' ||
    imagePref === 'nano_banana' ||
    imagePref === 'gemini_image';
  const isHybridTier =
    !isCloudTier &&
    (routingPolicy === 'hybrid_draft_local_final_cloud' ||
      billingMode === 'hybrid');

  const computeBadge = isCloudTier
    ? {
        label: '云端增补',
        dotClass: 'bg-[var(--ef-accent)]',
        title:
          engineConfig.cost_transparency?.active_summary ||
          '云端旗舰路由（点击管理算力）',
      }
    : isHybridTier
    ? {
        label: '本地+云端',
        dotClass: 'bg-[var(--ef-accent)]',
        title:
          engineConfig.cost_transparency?.active_summary ||
          '混合算力路由（点击管理算力）',
      }
    : {
        label: '本地就绪',
        dotClass: 'bg-[var(--ef-verified)]',
        title:
          engineConfig.cost_transparency?.active_summary ||
          '本地免费算力优先（点击管理算力）',
      };

  return (
    <header className="sticky top-0 z-30 flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--ef-border)] bg-[var(--ef-glass)] px-3 py-1 backdrop-blur-md transition-colors lg:h-[52px] lg:flex-nowrap lg:gap-x-3 lg:px-5 lg:py-0">
      {/* Zone 1: Monochrome Brand Mark & Workspace Scope */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveView('matrix')}
          className="font-display inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-[14px] font-semibold tracking-[-0.02em] text-[var(--ef-ink)] transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              className="h-3.5 w-3.5"
              aria-hidden="true"
            >
              <rect
                x="4.25"
                y="4.25"
                width="7.5"
                height="7.5"
                rx="1.75"
                stroke="currentColor"
                strokeWidth="1.75"
              />
            </svg>
          </span>
          <span>
            EcomFlow<span className="sr-only"> Studio</span>
          </span>
        </button>

        {currentUser && workspaces.length > 0 && (
          <label className="relative hidden min-w-0 items-center xl:flex">
            <span className="sr-only">当前工作区</span>
            <select
              aria-label="切换工作区"
              value={currentWorkspaceId || workspaces[0]?.id || ''}
              onChange={(event) => void setCurrentWorkspace(event.target.value)}
              className="max-w-[92px] appearance-none truncate rounded-lg border border-transparent bg-transparent py-1 pl-1.5 pr-4 text-xs font-medium text-[var(--ef-ink-secondary)] outline-none transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] focus:border-[var(--ef-accent)] 2xl:max-w-[108px]"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1 text-[9px] text-[var(--ef-ink-muted)]"
            >
              ▾
            </span>
          </label>
        )}
      </div>

      {/* Zone 2: Minimal Navigation Tabs with Crisp 2px Ink Underline */}
      <nav
        aria-label="主工作台视图"
        className="no-scrollbar order-3 flex w-full min-w-0 items-center overflow-x-auto border-t border-[var(--ef-divider)] lg:order-none lg:h-full lg:w-auto lg:flex-1 lg:border-0"
      >
        <div className="flex h-full shrink-0 items-center gap-0.5 lg:mx-auto">
          {currentUser && workspaces.length > 0 && (
            <select
              aria-label="切换工作区（移动端）"
              value={currentWorkspaceId || workspaces[0]?.id || ''}
              onChange={(event) => void setCurrentWorkspace(event.target.value)}
              className="mr-1 h-7 max-w-28 shrink-0 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 text-[10px] text-[var(--ef-ink-secondary)] outline-none md:hidden"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          )}
          {NAV_GROUPS.map((group, groupIndex) => (
            <div key={groupIndex} className="flex h-full shrink-0 items-center gap-0.5">
              {groupIndex > 0 && (
                <span
                  aria-hidden="true"
                  className="mx-1 hidden h-3 w-px bg-[var(--ef-border-strong)] xl:inline-block"
                />
              )}
              {group.map((item) => {
                const isActive = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveView(item.id)}
                    className={`ef-spring relative inline-flex shrink-0 items-center whitespace-nowrap rounded-lg px-1.5 py-2 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ef-accent)] lg:h-full lg:rounded-none lg:px-1.5 lg:py-0 xl:px-2 xl:text-[12.5px] 2xl:px-2.5 2xl:text-[13px] ${
                      isActive
                        ? 'font-semibold text-[var(--ef-ink)]'
                        : 'font-medium text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {item.label}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-[var(--ef-ink)] xl:inset-x-2"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </nav>

      {/* Zone 3: Quiet Monochrome Controls + Single Solid Monochrome Primary CTA */}
      <div className="order-2 ml-auto flex shrink-0 items-center gap-1 lg:order-none lg:ml-0">
        <button
          type="button"
          onClick={() => setEngineDrawerOpen(true, 'engine')}
          title={
            !sseConnected
              ? `${computeBadge.title} · 实时同步重连中`
              : inFlightJobs > 0
              ? `${computeBadge.title} · 实时任务 ${inFlightJobs}`
              : computeBadge.title
          }
          aria-label={`当前算力模式：${computeBadge.label}`}
          className="hidden h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] xl:inline-flex"
        >
          {!sseConnected ? (
            <WifiOff
              className="h-3 w-3 text-[var(--ef-blocked)]"
              aria-hidden="true"
            />
          ) : (
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                inFlightJobs > 0
                  ? 'animate-pulse bg-[var(--ef-accent)]'
                  : computeBadge.dotClass
              }`}
            />
          )}
          <span>{!sseConnected ? '重连中' : computeBadge.label}</span>
          {sseConnected && inFlightJobs > 0 && (
            <span className="font-mono-tabular font-semibold text-[var(--ef-ink)]">
              {inFlightJobs}
            </span>
          )}
          <Wifi className="sr-only h-3 w-3" aria-hidden="true" />
        </button>

        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="快捷命令 (⌘K)"
            aria-label="打开快捷命令面板"
            className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setCopilotOpen(!isCopilotOpen)}
          title="AI 助手 (⌘J)"
          aria-label="打开 AI 副驾驶"
          aria-pressed={isCopilotOpen}
          className={`inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-2 text-xs font-medium transition-colors ${
            isCopilotOpen
              ? 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
              : 'border-transparent text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden 2xl:inline">AI 助手</span>
        </button>

        {onToggleTheme && (
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'light' ? '深色模式' : '浅色模式'}
            aria-label={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            {theme === 'light' ? (
              <Moon className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Sun className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => setCollabDrawerOpen(true)}
          title={`协作 · ${onlineCount} 在线`}
          aria-label="团队协作"
          className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 text-xs text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
        >
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          {(onlineCount > 1 || openCommentsCount > 0) && (
            <span className="font-mono-tabular text-[11px]">
              {onlineCount}
              {openCommentsCount > 0 ? `·${openCommentsCount}` : ''}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveView('settings')}
          title={
            pendingEvolutionCount > 0
              ? `设置 · ${pendingEvolutionCount} 待审`
              : '设置与管理'
          }
          aria-label="设置与管理"
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center gap-0.5 rounded-lg transition-colors ${
            activeView === 'settings'
              ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
              : 'text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
          }`}
        >
          <Settings className="h-3.5 w-3.5" aria-hidden="true" />
          {pendingEvolutionCount > 0 && (
            <span className="font-mono-tabular text-[10px] font-semibold text-[var(--ef-accent)]">
              {pendingEvolutionCount}
            </span>
          )}
        </button>

        {onOpenListingModal && (
          <button
            type="button"
            onClick={onOpenListingModal}
            title="上架发布"
            aria-label="上架发布"
            className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
          >
            <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">上架</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          title={currentUser ? `${currentUser.name} (${currentUser.email})` : '账号登录'}
          aria-label="账号与权限"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[11px] font-semibold text-[var(--ef-ink)] transition-colors hover:bg-[var(--ef-surface-hover)]"
        >
          {(currentUser?.name || 'U').slice(0, 1)}
        </button>

        <button
          type="button"
          onClick={() => {
            if (!currentUser || currentUser.role === 'viewer') {
              setAuthModalOpen(true);
              return;
            }
            setNewSkuModalOpen(true);
          }}
          className="ef-spring ml-1 inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--ef-primary)] px-3 text-xs font-medium text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] hover:bg-[var(--ef-primary-hover)] active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          新建 SKU
        </button>
      </div>
    </header>
  );
}
