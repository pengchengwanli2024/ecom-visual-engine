import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Clapperboard,
  LayoutGrid,
  Moon,
  PackageCheck,
  Paintbrush,
  Palette,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Users,
  Wifi,
  WifiOff,
  Workflow,
} from 'lucide-react';
import {
  normalizeView,
  useWorkbenchStore,
  type CanonicalWorkbenchView,
  type WorkspaceSubTab,
} from '../store/useWorkbenchStore';
import type { StudioTheme } from '../utils/theme';

interface TopNavItem {
  id: CanonicalWorkbenchView;
  label: string;
  hasWorkspaceSubmenu?: boolean;
}

const NAV_GROUPS: ReadonlyArray<ReadonlyArray<TopNavItem>> = [
  [{ id: 'home', label: '首页' }],
  [
    { id: 'smart-ops', label: '智能运营' },
    { id: 'workspace', label: '工作空间', hasWorkspaceSubmenu: true },
  ],
  [
    { id: 'marketplace', label: '应用市场' },
    { id: 'research', label: '调研与数据' },
  ],
];

const WORKSPACE_SUBMENU: ReadonlyArray<{
  id: WorkspaceSubTab;
  label: string;
  icon: typeof LayoutGrid;
}> = [
  { id: 'batch', label: '批量任务', icon: LayoutGrid },
  { id: 'brands', label: '品牌套件', icon: Palette },
  { id: 'workflow', label: '工作流', icon: Workflow },
  { id: 'studio', label: '图像精修', icon: Paintbrush },
  { id: 'video', label: '视频导演', icon: Clapperboard },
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
  const openWorkspaceTab = useWorkbenchStore((s) => s.openWorkspaceTab);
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

  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const workspaceMenuRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const currentView = normalizeView(activeView).view;

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openWorkspaceMenu = () => {
    clearCloseTimer();
    setWorkspaceMenuOpen(true);
  };

  const scheduleCloseWorkspaceMenu = () => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      setWorkspaceMenuOpen(false);
    }, 140);
  };

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, []);

  useEffect(() => {
    if (!workspaceMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        workspaceMenuRef.current &&
        !workspaceMenuRef.current.contains(event.target as Node)
      ) {
        setWorkspaceMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setWorkspaceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [workspaceMenuOpen]);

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
    <header className="sticky top-0 z-30 flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--ef-border)] bg-[var(--ef-glass)] px-3 py-1 backdrop-blur-md transition-colors lg:h-[52px] lg:flex-nowrap lg:gap-x-3 lg:px-4 lg:py-0 xl:px-5">
      {/* Zone 1: Brand Mark & Workspace Scope */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveView('home')}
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
              className="max-w-[92px] appearance-none truncate rounded-lg border border-transparent bg-transparent py-1 pl-1.5 pr-4 text-xs font-medium text-[var(--ef-ink-secondary)] outline-none transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] focus:border-[var(--ef-accent)] 2xl:max-w-[116px]"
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

      {/* Zone 2: 5-Module Navigation Tabs (lg:overflow-visible keeps Workspace dropdown unclipped) */}
      <nav
        aria-label="主工作台视图"
        className="no-scrollbar order-3 flex w-full min-w-0 items-center overflow-x-auto border-t border-[var(--ef-divider)] lg:order-none lg:h-full lg:w-auto lg:flex-1 lg:overflow-visible lg:border-0"
      >
        <div className="flex h-full shrink-0 items-center gap-0.5 lg:mx-auto lg:gap-1">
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
            <div key={groupIndex} className="flex h-full shrink-0 items-center gap-0.5 lg:gap-1">
              {groupIndex > 0 && (
                <span
                  aria-hidden="true"
                  className="mx-1 hidden h-3 w-px bg-[var(--ef-border-strong)] xl:inline-block"
                />
              )}
              {group.map((item) => {
                const isActive = currentView === item.id;

                if (item.hasWorkspaceSubmenu) {
                  return (
                    <div
                      key={item.id}
                      ref={workspaceMenuRef}
                      className="relative flex h-full shrink-0 items-center"
                      onMouseEnter={openWorkspaceMenu}
                      onMouseLeave={scheduleCloseWorkspaceMenu}
                    >
                      <button
                        type="button"
                        data-testid={`topbar-nav-${item.id}`}
                        aria-haspopup="menu"
                        aria-expanded={workspaceMenuOpen}
                        onClick={() => {
                          setActiveView('workspace');
                          openWorkspaceMenu();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'ArrowDown') {
                            event.preventDefault();
                            openWorkspaceMenu();
                          } else if (event.key === 'Escape') {
                            setWorkspaceMenuOpen(false);
                          }
                        }}
                        className={`ef-spring relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-2 text-[12.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ef-accent)] lg:h-full lg:rounded-none lg:px-2.5 lg:py-0 xl:px-3 xl:text-[13px] ${
                          isActive
                            ? 'font-semibold text-[var(--ef-ink)]'
                            : 'font-medium text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                        }`}
                      >
                        <span>{item.label}</span>
                        <ChevronDown
                          aria-hidden="true"
                          className={`h-3 w-3 shrink-0 transition-transform duration-150 ${
                            workspaceMenuOpen ? 'rotate-180' : ''
                          }`}
                        />
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-[var(--ef-ink)] xl:inset-x-2.5"
                          />
                        )}
                      </button>

                      {workspaceMenuOpen && (
                        <div className="absolute left-1/2 top-full z-50 -translate-x-1/2 pt-1.5">
                          <div
                            role="menu"
                            aria-label="工作空间工具"
                            data-testid="workspace-submenu"
                            className="min-w-[164px] rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-glass-strong)] p-1.5 shadow-[var(--ef-shadow-float)] backdrop-blur-md"
                          >
                            {WORKSPACE_SUBMENU.map((sub) => {
                              const SubIcon = sub.icon;
                              const subActive =
                                isActive && workspaceSubTab === sub.id;
                              return (
                                <button
                                  key={sub.id}
                                  type="button"
                                  role="menuitem"
                                  data-testid={`workspace-subitem-${sub.id}`}
                                  onClick={() => {
                                    openWorkspaceTab(sub.id);
                                    setWorkspaceMenuOpen(false);
                                  }}
                                  className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] ${
                                    subActive
                                      ? 'bg-[var(--ef-surface-subtle)] font-semibold text-[var(--ef-ink)]'
                                      : 'font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                                  }`}
                                >
                                  <SubIcon
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                      subActive
                                        ? 'text-[var(--ef-accent)]'
                                        : 'text-[var(--ef-ink-muted)]'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span className="flex-1 truncate">{sub.label}</span>
                                  {subActive && (
                                    <Check
                                      className="h-3.5 w-3.5 shrink-0 text-[var(--ef-accent)]"
                                      aria-hidden="true"
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`topbar-nav-${item.id}`}
                    onClick={() => setActiveView(item.id)}
                    className={`ef-spring relative inline-flex shrink-0 items-center whitespace-nowrap rounded-lg px-2 py-2 text-[12.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ef-accent)] lg:h-full lg:rounded-none lg:px-2.5 lg:py-0 xl:px-3 xl:text-[13px] ${
                      isActive
                        ? 'font-semibold text-[var(--ef-ink)]'
                        : 'font-medium text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {item.label}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-[var(--ef-ink)] xl:inset-x-2.5"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </nav>

      {/* Zone 3: Quiet Controls + Primary CTA */}
      <div className="order-2 ml-auto flex shrink-0 items-center gap-1 lg:order-none lg:ml-0">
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
            className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setCopilotOpen(!isCopilotOpen)}
          title="AI 助手 (⌘J)"
          aria-label="打开 AI 助手"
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
          className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 text-xs text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] xl:inline-flex"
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
              : '系统设置'
          }
          aria-label="系统设置"
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center gap-0.5 rounded-lg transition-colors ${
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
            className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 text-xs text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] xl:inline-flex"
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
          className="ef-spring ml-1 inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--ef-primary)] px-2.5 text-xs font-medium text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] hover:bg-[var(--ef-primary-hover)] active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] xl:px-3"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          新建 SKU
        </button>
      </div>
    </header>
  );
}
