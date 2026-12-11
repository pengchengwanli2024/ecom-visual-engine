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
  normalizeView,
  useWorkbenchStore,
  type CanonicalWorkbenchView,
} from '../store/useWorkbenchStore';
import type { StudioTheme } from '../utils/theme';

interface TopNavItem {
  id: CanonicalWorkbenchView;
  label: string;
}

const NAV_GROUPS: ReadonlyArray<ReadonlyArray<TopNavItem>> = [
  [
    { id: 'home', label: '首页' },
    { id: 'smart-ops', label: '智能运营' },
  ],
  [
    { id: 'batch', label: '批量任务' },
    { id: 'brands', label: '品牌套件' },
    { id: 'workflow', label: '工作流' },
    { id: 'studio', label: '图像精修' },
    { id: 'video', label: '视频导演' },
  ],
  [
    { id: 'marketplace', label: '应用市场' },
    { id: 'research', label: '调研与数据' },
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
  const workspaceSubTab = useWorkbenchStore((s) => s.workspaceSubTab);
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

  const currentView = normalizeView(activeView, workspaceSubTab).view;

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
        title: engineConfig.cost_transparency?.active_summary || '云端旗舰路由',
      }
    : isHybridTier
    ? {
        label: '本地+云端',
        dotClass: 'bg-[var(--ef-accent)]',
        title: engineConfig.cost_transparency?.active_summary || '混合算力路由',
      }
    : {
        label: '本地就绪',
        dotClass: 'bg-[var(--ef-verified)]',
        title: engineConfig.cost_transparency?.active_summary || '本地算力优先',
      };

  return (
    <header className="sticky top-0 z-30 flex min-h-[48px] w-full max-w-full min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--ef-border)] bg-[var(--ef-glass)] px-3 py-1 backdrop-blur-xl transition-colors lg:h-[48px] lg:flex-nowrap lg:gap-x-2 lg:px-3 xl:gap-x-3 xl:px-5 lg:py-0">
      {/* Zone 1: Brand Mark & Compact Workspace Scope */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveView('home')}
          className="font-display inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-[13.5px] font-semibold tracking-[-0.02em] text-[var(--ef-ink)] transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)]"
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
          <span className="whitespace-nowrap">
            EcomFlow<span className="sr-only"> Studio</span>
          </span>
        </button>

        {currentUser && workspaces.length > 0 && (
          <label className="relative hidden min-w-0 items-center min-[1320px]:flex">
            <span className="sr-only">当前工作区</span>
            <span
              aria-hidden="true"
              className="mr-1.5 h-3.5 w-px bg-[var(--ef-border-strong)]"
            />
            <select
              aria-label="切换工作区"
              value={currentWorkspaceId || workspaces[0]?.id || ''}
              onChange={(event) => void setCurrentWorkspace(event.target.value)}
              className="max-w-[92px] appearance-none truncate rounded-full border border-transparent bg-transparent py-1 pl-2 pr-5 text-[11.5px] font-medium text-[var(--ef-ink-secondary)] outline-none transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] focus:border-[var(--ef-accent)] 2xl:max-w-[120px]"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 text-[9px] text-[var(--ef-ink-muted)]"
            >
              ▾
            </span>
          </label>
        )}
      </div>

      {/* Zone 2: TapNow-Style Grouped Frosted Capsule Navigation (9 flat buttons preserved) */}
      <nav
        aria-label="主工作台视图"
        className="no-scrollbar order-3 flex w-full min-w-0 items-center overflow-x-auto border-t border-[var(--ef-divider)] pt-1 lg:order-none lg:h-full lg:w-auto lg:flex-1 lg:border-0 lg:pt-0"
      >
        <div className="flex shrink-0 items-center gap-1 lg:mx-auto xl:gap-1.5">
          {currentUser && workspaces.length > 0 && (
            <select
              aria-label="切换工作区（移动端）"
              value={currentWorkspaceId || workspaces[0]?.id || ''}
              onChange={(event) => void setCurrentWorkspace(event.target.value)}
              className="mr-1 h-7 max-w-28 shrink-0 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 text-[10px] text-[var(--ef-ink-secondary)] outline-none md:hidden"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          )}
          {NAV_GROUPS.map((group, groupIndex) => (
            <div
              key={groupIndex}
              className="flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]/75 p-0.5 backdrop-blur-md"
            >
              {group.map((item) => {
                const isActive = currentView === item.id;

                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`topbar-nav-${item.id}`}
                    onClick={() => setActiveView(item.id)}
                    className={`ef-spring relative inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-full px-1.5 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] xl:px-2.5 xl:text-[12px] 2xl:px-3 ${
                      isActive
                        ? 'bg-[var(--ef-surface)] font-semibold text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)] ring-1 ring-[var(--ef-border)]'
                        : 'font-medium text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-hover)]/60 hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </nav>

      {/* Zone 3: Streamlined Quiet Studio Controls + Primary CTA */}
      <div className="order-2 ml-auto flex shrink-0 items-center gap-0.5 lg:order-none lg:ml-0 xl:gap-1">
        <button
          type="button"
          onClick={() => setEngineDrawerOpen(true, 'engine')}
          title={
            !sseConnected
              ? `${computeBadge.title} · 重连中`
              : inFlightJobs > 0
              ? `${computeBadge.title} · 运行中 ${inFlightJobs}`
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
            className="hidden h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]/70 px-2 text-[11px] font-medium text-[var(--ef-ink-muted)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] sm:inline-flex"
          >
            <Search className="h-3 w-3" aria-hidden="true" />
            <span className="font-mono-tabular hidden 2xl:inline text-[10px]">⌘K</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setCopilotOpen(!isCopilotOpen)}
          title="AI 助手 (⌘J)"
          aria-label="打开 AI 助手"
          aria-pressed={isCopilotOpen}
          className={`inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11.5px] font-medium transition-colors xl:px-2.5 ${
            isCopilotOpen
              ? 'border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)]'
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
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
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
          className="hidden h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[11px] text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] xl:inline-flex"
        >
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          {(onlineCount > 1 || openCommentsCount > 0) && (
            <span className="font-mono-tabular text-[10.5px]">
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
              : '系统设置'
          }
          aria-label="系统设置"
          className={`inline-flex h-7 shrink-0 items-center justify-center gap-0.5 rounded-full transition-colors ${
            pendingEvolutionCount > 0 ? 'min-w-7 px-1.5' : 'w-7'
          } ${
            currentView === 'settings'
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
            className="hidden h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]/70 px-2.5 text-[11.5px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] xl:inline-flex"
          >
            <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden 2xl:inline">上架</span>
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
          className="ef-spring ml-0.5 inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--ef-primary)] px-2 text-[11px] font-medium text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] hover:bg-[var(--ef-primary-hover)] active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] xl:px-3 xl:text-[11.5px]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          新建 SKU
        </button>
      </div>
    </header>
  );
}
