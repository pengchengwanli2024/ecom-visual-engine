import { Plus, Search, Settings, Users, Wifi, WifiOff } from 'lucide-react';
import { ListingReleaseButton } from './ListingReleaseModal';
import {
  useWorkbenchStore,
  type WorkbenchView,
} from '../store/useWorkbenchStore';

const NAV_ITEMS: Array<{ id: WorkbenchView; label: string }> = [
  { id: 'matrix', label: '批量矩阵' },
  { id: 'canvas', label: '节点画布' },
  { id: 'studio', label: '精修排版' },
  { id: 'brands', label: '品牌基因' },
  { id: 'assets', label: '调研素材' },
  { id: 'commerce', label: '经营测算' },
  { id: 'intel', label: '运营智能' },
];

export function TopBar({
  onOpenCommandPalette,
}: {
  onOpenCommandPalette?: () => void;
}) {
  const activeView = useWorkbenchStore((s) => s.activeView);
  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const setNewSkuModalOpen = useWorkbenchStore((s) => s.setNewSkuModalOpen);
  const setCollabDrawerOpen = useWorkbenchStore((s) => s.setCollabDrawerOpen);
  const setAuthModalOpen = useWorkbenchStore((s) => s.setAuthModalOpen);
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

  return (
    <header className="flex min-h-13 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-white/[0.07] bg-[#090A0D] px-3 py-1 sm:gap-x-4 sm:px-6 sm:py-0">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveView('matrix')}
          className="whitespace-nowrap shrink-0 text-[14px] font-semibold tracking-tight text-[#F3F4F6] transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] sm:text-[15px]"
        >
          EcomFlow Studio
        </button>

        {currentUser && workspaces.length > 0 && (
          <label className="relative hidden min-w-0 items-center sm:flex">
            <span className="sr-only">当前工作区</span>
            <select
              aria-label="切换工作区"
              value={currentWorkspaceId || workspaces[0]?.id || ''}
              onChange={(event) => void setCurrentWorkspace(event.target.value)}
              className="max-w-44 appearance-none rounded-lg border border-white/[0.09] bg-[#12151C] py-1.5 pl-2.5 pr-7 text-[11px] font-medium text-[#D1D5DB] outline-none transition-colors hover:border-white/20 focus:border-[#E5A93C]/60"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-2 text-[9px] text-[#6B7280]"
            >
              ▾
            </span>
          </label>
        )}
      </div>

      {/* Zone 2: Core Workflow Links */}
      <nav
        aria-label="主工作台视图"
        className="order-3 flex w-full items-center gap-4 overflow-x-auto border-t border-white/[0.05] sm:order-none sm:w-auto sm:gap-7 sm:border-0"
      >
        {currentUser && workspaces.length > 0 && (
          <select
            aria-label="切换工作区（移动端）"
            value={currentWorkspaceId || workspaces[0]?.id || ''}
            onChange={(event) => void setCurrentWorkspace(event.target.value)}
            className="h-8 max-w-32 shrink-0 rounded-lg border border-white/[0.09] bg-[#12151C] px-2 text-[10px] text-[#D1D5DB] outline-none sm:hidden"
          >
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </select>
        )}
        {NAV_ITEMS.map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveView(item.id)}
              className={`relative py-3.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] ${
                isActive
                  ? 'text-[#F3F4F6]'
                  : 'text-[#7C8496] hover:text-[#D1D5DB]'
              }`}
            >
              {item.label}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-[2px] bg-[#E5A93C]"
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Compact Utility Controls + Primary Action */}
      <div className="order-2 ml-auto flex shrink-0 items-center gap-1.5 sm:order-none sm:gap-2">
        <div
          aria-live="polite"
          title={
            sseConnected
              ? `实时同步已连接，执行 ${queue.activeJobs}，排队 ${queue.queuedJobs}`
              : '实时同步正在重连，页面数据可能稍有延迟'
          }
          className={`hidden h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[10px] whitespace-nowrap lg:inline-flex ${
            sseConnected
              ? 'border-[#22C55E]/20 bg-[#22C55E]/[0.07] text-[#86EFAC]'
              : 'border-[#F59E0B]/25 bg-[#F59E0B]/[0.08] text-[#FCD34D]'
          }`}
        >
          {sseConnected ? (
            <Wifi className="h-3 w-3" aria-hidden="true" />
          ) : (
            <WifiOff className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{sseConnected ? '实时同步' : '正在重连'}</span>
          <span className="h-3 w-px bg-current/20" aria-hidden="true" />
          <span className="font-mono-tabular">
            {queue.activeJobs + queue.queuedJobs} 任务
          </span>
        </div>

        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="全局快捷命令 (⌘K / Ctrl+K)"
            aria-label="打开快捷命令面板"
            className="hidden h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#12141C] px-2.5 text-xs text-[#7C8496] whitespace-nowrap shrink-0 transition-colors hover:border-white/20 hover:text-[#D1D5DB] sm:inline-flex"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-mono-tabular text-[10px]">⌘K</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setCollabDrawerOpen(true)}
          title={`团队协作 · ${onlineCount} 人在线`}
          aria-label="团队协作"
          className="hidden h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#12141C] px-2.5 text-xs text-[#9CA3AF] whitespace-nowrap shrink-0 transition-colors hover:border-white/20 hover:text-white sm:inline-flex"
        >
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="font-mono-tabular text-[11px]">{onlineCount}</span>
          {openCommentsCount > 0 && (
            <span className="font-mono-tabular text-[10px] text-[#E5A93C]">
              · {openCommentsCount}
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
          className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border px-2 transition-colors ${
            activeView === 'settings'
              ? 'border-[#E5A93C]/50 bg-[#E5A93C]/15 text-[#E5A93C]'
              : 'border-white/[0.08] bg-[#12141C] text-[#9CA3AF] hover:border-white/20 hover:text-white'
          }`}
        >
          <Settings className="h-3.5 w-3.5" aria-hidden="true" />
          {pendingEvolutionCount > 0 && (
            <span className="font-mono-tabular text-[10px] text-[#E5A93C]">
              {pendingEvolutionCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          title={currentUser ? `${currentUser.name} (${currentUser.email})` : '账号登录'}
          aria-label="账号与权限"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold text-[#090A0D] ring-1 ring-white/15 transition-opacity hover:opacity-90"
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
          className="ml-0.5 inline-flex items-center gap-1 rounded-lg bg-[#E5A93C] px-2.5 py-1.5 text-[11px] font-semibold text-[#090A0D] whitespace-nowrap shrink-0 transition-colors duration-150 hover:bg-[#EEB854] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C]/60 sm:ml-1 sm:gap-1.5 sm:px-3.5 sm:text-xs"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          新建 SKU
        </button>
        <ListingReleaseButton />
      </div>
    </header>
  );
}
