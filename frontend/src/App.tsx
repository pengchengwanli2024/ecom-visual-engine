import { lazy, Suspense, useEffect, useState } from 'react';
import { Loader2, RefreshCw, X } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { ViewErrorBoundary } from './components/ViewErrorBoundary';
import { normalizeView, useWorkbenchStore } from './store/useWorkbenchStore';
import { applyTheme, getInitialTheme, type StudioTheme } from './utils/theme';

const HomeView = lazy(() =>
  import('./components/HomeView').then((module) => ({
    default: module.HomeView,
  }))
);
const SmartOpsView = lazy(() =>
  import('./components/SmartOpsView').then((module) => ({
    default: module.SmartOpsView,
  }))
);
const MatrixBoardView = lazy(() =>
  import('./components/MatrixBoardView').then((module) => ({
    default: module.MatrixBoardView,
  }))
);
const BrandLibraryView = lazy(() =>
  import('./components/BrandLibraryView').then((module) => ({
    default: module.BrandLibraryView,
  }))
);
const NodeCanvasView = lazy(() =>
  import('./components/NodeCanvasView').then((module) => ({
    default: module.NodeCanvasView,
  }))
);
const StudioComposerView = lazy(() =>
  import('./components/StudioComposerView').then((module) => ({
    default: module.StudioComposerView,
  }))
);
const VideoDirectorView = lazy(() =>
  import('./components/VideoDirectorView').then((module) => ({
    default: module.VideoDirectorView,
  }))
);
const MarketplaceView = lazy(() =>
  import('./components/MarketplaceView').then((module) => ({
    default: module.MarketplaceView,
  }))
);
const AssetLibraryView = lazy(() =>
  import('./components/AssetLibraryView').then((module) => ({
    default: module.AssetLibraryView,
  }))
);
const SettingsAdminView = lazy(() =>
  import('./components/SettingsAdminView').then((module) => ({
    default: module.SettingsAdminView,
  }))
);
const NewSkuModal = lazy(() =>
  import('./components/NewSkuModal').then((module) => ({
    default: module.NewSkuModal,
  }))
);
const CollaborationDrawer = lazy(() =>
  import('./components/CollaborationDrawer').then((module) => ({
    default: module.CollaborationDrawer,
  }))
);
const AuthAccountModal = lazy(() =>
  import('./components/AuthAccountModal').then((module) => ({
    default: module.AuthAccountModal,
  }))
);
const CommandPaletteModal = lazy(() =>
  import('./components/CommandPaletteModal').then((module) => ({
    default: module.CommandPaletteModal,
  }))
);
const GlobalCopilotDrawer = lazy(() =>
  import('./components/GlobalCopilotDrawer').then((module) => ({
    default: module.GlobalCopilotDrawer,
  }))
);
const ListingReleaseModal = lazy(() =>
  import('./components/ListingReleaseModal').then((module) => ({
    default: module.ListingReleaseModal,
  }))
);

function ViewLoading() {
  return (
    <div className="flex h-full items-center justify-center bg-[var(--ef-bg)]">
      <div className="flex items-center gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-2.5 text-xs text-[var(--ef-ink-muted)] shadow-[var(--ef-shadow-card)]">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-accent)]" />
        正在加载生产模块...
      </div>
    </div>
  );
}

export default function App() {
  const {
    activeView,
    workspaceSubTab,
    loading,
    notice,
    setNotice,
    fetchState,
    connectEvents,
    isNewSkuModalOpen,
    isCollabDrawerOpen,
    isAuthModalOpen,
    isListingModalOpen,
    listingModalSkuId,
    isCopilotOpen,
    setActiveView,
    setNewSkuModalOpen,
    setCollabDrawerOpen,
    setAuthModalOpen,
    setListingModalOpen,
    openListingModal,
    setCopilotOpen,
    fetchAuthMe,
    authToken,
    currentUser,
    currentWorkspaceId,
    skus,
  } = useWorkbenchStore();

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [theme, setTheme] = useState<StudioTheme>(() => getInitialTheme());
  const currentView = normalizeView(activeView, workspaceSubTab).view;

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  useEffect(() => {
    const onExternalThemeToggle = (event: Event) => {
      const detailTheme = (event as CustomEvent<{ theme?: StudioTheme }>).detail
        ?.theme;
      if (detailTheme === 'light' || detailTheme === 'dark') {
        setTheme(detailTheme);
        return;
      }
      const domTheme = document.documentElement.dataset.theme;
      setTheme((prev) => {
        if ((domTheme === 'light' || domTheme === 'dark') && domTheme !== prev) {
          return domTheme;
        }
        return prev === 'light' ? 'dark' : 'light';
      });
    };
    window.addEventListener('ef:toggle-theme', onExternalThemeToggle);
    return () =>
      window.removeEventListener('ef:toggle-theme', onExternalThemeToggle);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await fetchAuthMe();
      if (cancelled) return;
      const st = useWorkbenchStore.getState();
      if (st.currentUser || st.authToken || !st.adminClaimed) {
        await fetchState();
      } else {
        useWorkbenchStore.setState({ loading: false, isAuthModalOpen: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authToken, currentWorkspaceId, fetchAuthMe, fetchState]);

  const hasSessionOrData = Boolean(currentUser || authToken || skus.length > 0);
  useEffect(() => {
    if (!hasSessionOrData) return;
    const disconnect = connectEvents();
    return () => disconnect();
  }, [connectEvents, currentWorkspaceId, hasSessionOrData]);

  useEffect(() => {
    if (!notice || notice.type === 'error') return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice, setNotice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setCopilotOpen(!useWorkbenchStore.getState().isCopilotOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCopilotOpen]);

  return (
    <div className="flex h-screen w-full max-w-full flex-col overflow-hidden overflow-x-hidden bg-[var(--ef-bg)] text-[var(--ef-ink)] transition-colors duration-200">
      <TopBar
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenListingModal={() => openListingModal()}
      />

      {notice && (
        <div
          role="status"
          className={`flex min-w-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs sm:px-5 ${
            notice.type === 'error'
              ? 'border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)]'
              : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)]'
          }`}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 font-medium">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                notice.type === 'error'
                  ? 'bg-[var(--ef-blocked)]'
                  : 'bg-[var(--ef-verified)]'
              }`}
            />
            <span className="min-w-0 break-words">{notice.text}</span>
          </span>
          <div className="flex items-center gap-1.5">
            {notice.type === 'error' && (
              <button
                type="button"
                onClick={() => void fetchState()}
                className="inline-flex items-center gap-1 rounded-md border border-current/25 px-2 py-1 font-medium hover:bg-black/[0.04]"
              >
                <RefreshCw className="h-3 w-3" />
                重试同步
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="rounded p-0.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              aria-label="关闭通知"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      <main className="relative min-w-0 w-full flex-1 overflow-hidden">
        {loading ? (
          <div className="flex h-full items-center justify-center text-xs text-[var(--ef-ink-muted)]">
            正在加载工作台...
          </div>
        ) : (
          <ViewErrorBoundary
            key={currentView}
            onReturnHome={() => setActiveView('home')}
          >
            <Suspense fallback={<ViewLoading />}>
              {currentView === 'home' && <HomeView />}
              {currentView === 'smart-ops' && (
                <SmartOpsView key={currentWorkspaceId ?? undefined} />
              )}
              {currentView === 'batch' && <MatrixBoardView embedded />}
              {currentView === 'brands' && <BrandLibraryView embedded />}
              {currentView === 'workflow' && <NodeCanvasView />}
              {currentView === 'studio' && <StudioComposerView />}
              {currentView === 'video' && <VideoDirectorView />}
              {currentView === 'marketplace' && <MarketplaceView />}
              {currentView === 'research' && <AssetLibraryView />}
              {currentView === 'settings' && <SettingsAdminView />}
            </Suspense>
          </ViewErrorBoundary>
        )}
      </main>

      <ViewErrorBoundary
        key={`overlay-${isNewSkuModalOpen}-${isCollabDrawerOpen}-${isAuthModalOpen}-${commandPaletteOpen}-${isCopilotOpen}-${isListingModalOpen}`}
        onReturnHome={() => {
          setCommandPaletteOpen(false);
          setListingModalOpen(false);
          setNewSkuModalOpen(false);
          setCollabDrawerOpen(false);
          setAuthModalOpen(false);
          setCopilotOpen(false);
          setActiveView('home');
        }}
      >
        <Suspense fallback={null}>
          {isNewSkuModalOpen && <NewSkuModal />}
          {isCollabDrawerOpen && <CollaborationDrawer />}
          {isAuthModalOpen && <AuthAccountModal />}
          {isCopilotOpen && <GlobalCopilotDrawer />}
          {isListingModalOpen && (
            <ListingReleaseModal
              initialSkuId={listingModalSkuId}
              onClose={() => setListingModalOpen(false)}
            />
          )}
          {commandPaletteOpen && (
            <CommandPaletteModal
              open={commandPaletteOpen}
              onClose={() => setCommandPaletteOpen(false)}
            />
          )}
        </Suspense>
      </ViewErrorBoundary>
    </div>
  );
}
