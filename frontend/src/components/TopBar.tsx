import { Moon, PackageCheck, Plus, Search, Settings, Sparkles, Sun, Users, Wifi, WifiOff } from 'lucide-react';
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

  const openCommentsCount = comments.filter((c) => !c.resolved).length;
  const pendingEvolutionCount = evolutionProposals.filter(
    (p) => p.status === 'pending'
  ).length;
  const onlineCount = Math.max(1, onlinePresence.length);
  const inFlightJobs = queue.activeJobs + queue.queuedJobs;

  return (
    <header className="sticky top-0 z-30 flex min-h-13 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--ef-border)] bg-[var(--ef-glass)] px-3 py-1 backdrop-blur-md transition-colors sm:gap-x-4 sm:px-6 sm:py-0">
      {/* Zone 1: Brand & Workspace Scope */}
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={() => setActiveView('matrix')}
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-[14px] font-semibold tracking-tight text-[var(--ef-ink)] transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] sm:text-[15px]"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-[#E5A93C] shadow-[0_0_0_3px_var(--ef-accent-tint)]"
          />
          EcomFlow Studio
        </button>

        {currentUser && workspaces.length > 0 && (
          <label className="relative hidden min-w-0 items-center sm:flex">
            <span className="sr-only">当前工作区</span>
            <select
              aria-label="切换工作区"
              value={currentWorkspaceId || workspaces[0]?.id || ''}
              onChange={(event) => void setCurrentWorkspace(event.target.value)}
              className="max-w-40 appearance-none rounded-lg border border-transparent bg-[var(--ef-surface-subtle)] py-1 pl-2.5 pr-6 text-[11px] font-medium text-[var(--ef-ink-secondary)] outline-none transition-colors hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface)] focus:border-[#E5A93C]/60"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-2 text-[9px] text-[var(--ef-ink-muted)]"
            >
              ▾
            </span>
          </label>
        )}
      </div>

      {/* Zone 2: Core Workflow Navigation (3 Quietly Separated Groups) */}
      <nav
        aria-label="主工作台视图"
        className="order-3 flex w-full items-center gap-1 overflow-x-auto border-t border-[var(--ef-divider)] sm:order-none sm:w-auto sm:gap-1.5 sm:border-0"
      >
        {currentUser && workspaces.length > 0 && (
          <select
            aria-label="切换工作区（移动端）"
            value={currentWorkspaceId || workspaces[0]?.id || ''}
            onChange={(event) => void setCurrentWorkspace(event.target.value)}
            className="mr-1 h-7 max-w-28 shrink-0 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 text-[10px] text-[var(--ef-ink-secondary)] outline-none sm:hidden"
          >
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </select>
        )}
        {NAV_GROUPS.map((group, groupIndex) => (
          <div key={groupIndex} className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            {groupIndex > 0 && (
              <span
                aria-hidden="true"
                className="mx-1 hidden h-3.5 w-px bg-[var(--ef-border-strong)] sm:inline-block"
              />
            )}
            {group.map((item) => {
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  className={`relative shrink-0 whitespace-nowrap rounded-lg px-2.5 py-2 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#E5A93C] sm:py-3.5 ${
                    isActive
                      ? 'font-semibold text-[var(--ef-ink)]'
                      : 'font-medium text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-2.5 bottom-0 h-[2.5px] rounded-full bg-[#E5A93C]"
                    />
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Zone 3: Quiet Utility Controls + Single Primary CTA */}
      <div className="order-2 ml-auto flex shrink-0 items-center gap-1 sm:order-none sm:gap-1.5">
        <div
          aria-live="polite"
          title={
            sseConnected
              ? `实时同步已连接，执行 ${queue.activeJobs}，排队 ${queue.queuedJobs}`
              : '实时同步正在重连，页面数据可能稍有延迟'
          }
          className={`hidden h-8 items-center gap-1.5 rounded-lg px-2 text-[11px] whitespace-nowrap lg:inline-flex ${
            !sseConnected
              ? 'bg-[#F59E0B]/10 text-[#B45309] dark:text-[#FCD34D]'
              : inFlightJobs > 0
              ? 'bg-[#22C55E]/10 text-[#15803D] dark:text-[#86EFAC]'
              : 'text-[var(--ef-ink-muted)]'
          }`}
        >
          {sseConnected ? (
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                inFlightJobs > 0 ? 'animate-pulse bg-[#22C55E]' : 'bg-[#22C55E]/80'
              }`}
              aria-hidden="true"
            />
          ) : (
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {!sseConnected ? (
            <span>重连中</span>
          ) : inFlightJobs > 0 ? (
            <span className="font-mono-tabular font-medium">{inFlightJobs} 任务</span>
          ) : (
            <Wifi className="sr-only h-3 w-3" aria-hidden="true" />
          )}
        </div>

        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="全局快捷命令 (⌘K / Ctrl+K)"
            aria-label="打开快捷命令面板"
            className="hidden h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-mono-tabular text-[10px]">⌘K</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setCopilotOpen(!isCopilotOpen)}
          title="唤出全局 AI 副驾驶 (⌘J / Ctrl+J)"
          aria-label="打开 AI 副驾驶"
          aria-pressed={isCopilotOpen}
          className={`inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-2 text-xs font-medium transition-colors ${
            isCopilotOpen
              ? 'border-[#E5A93C] bg-[#E5A93C]/18 text-[var(--ef-accent)]'
              : 'border-[var(--ef-accent-border)] bg-[var(--ef-accent-tint)] text-[var(--ef-accent)] hover:bg-[#E5A93C]/20'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">AI 助手</span>
          <span className="hidden font-mono-tabular text-[10px] opacity-75 xl:inline">
            ⌘J
          </span>
        </button>

        {onToggleTheme && (
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'light' ? '切换到深色专注模式' : '切换到浅色通透模式'}
            aria-label={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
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
          title={`团队协作 · ${onlineCount} 人在线`}
          aria-label="团队协作"
          className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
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
              ? `设置与管理 · ${pendingEvolutionCount} 条待审进化提案`
              : '设置与管理'
          }
          aria-label="设置与管理"
          className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg px-2 transition-colors ${
            activeView === 'settings'
              ? 'bg-[var(--ef-accent-tint)] text-[var(--ef-accent)]'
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
            title="上架发布：冻结 → 批准 → 提交 → 复核"
            className="hidden h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-[var(--ef-ink-muted)] whitespace-nowrap shrink-0 transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] sm:inline-flex"
          >
            <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>上架</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          title={currentUser ? `${currentUser.name} (${currentUser.email})` : '账号登录'}
          aria-label="账号与权限"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-[#111827] ring-1 ring-[var(--ef-border-strong)] transition-opacity hover:opacity-90"
          style={{ backgroundColor: currentUser?.avatar_color || '#E5A93C' }}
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
          className="ml-0.5 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[#E5A93C] px-2.5 py-1.5 text-[11px] font-semibold text-[#111827] shadow-[var(--ef-shadow-sm)] transition-colors duration-150 hover:bg-[#EEB854] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C]/60 sm:ml-1 sm:gap-1.5 sm:px-3.5 sm:text-xs"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          新建 SKU
        </button>
      </div>
    </header>
  );
}
