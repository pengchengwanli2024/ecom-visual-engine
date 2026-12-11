import { lazy, Suspense, useMemo } from 'react';
import {
  Clapperboard,
  LayoutGrid,
  Loader2,
  Paintbrush,
  Palette,
  Workflow,
} from 'lucide-react';
import {
  useWorkbenchStore,
  type WorkspaceSubTab,
} from '../store/useWorkbenchStore';
import { MatrixBoardView } from './MatrixBoardView';
import { PageShell, SegmentedTabs } from './ui';

const BrandLibraryView = lazy(() =>
  import('./BrandLibraryView').then((module) => ({
    default: module.BrandLibraryView,
  }))
);
const NodeCanvasView = lazy(() =>
  import('./NodeCanvasView').then((module) => ({
    default: module.NodeCanvasView,
  }))
);
const StudioComposerView = lazy(() =>
  import('./StudioComposerView').then((module) => ({
    default: module.StudioComposerView,
  }))
);
const VideoDirectorView = lazy(() =>
  import('./VideoDirectorView').then((module) => ({
    default: module.VideoDirectorView,
  }))
);

function WorkspaceToolLoading() {
  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center bg-[var(--ef-bg)]">
      <div className="flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3.5 py-2 text-xs text-[var(--ef-ink-muted)] shadow-[var(--ef-shadow-card)]">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-accent)]" />
        加载中…
      </div>
    </div>
  );
}

const WORKSPACE_TABS: ReadonlyArray<{
  id: WorkspaceSubTab;
  label: string;
  icon: typeof LayoutGrid;
  testId: string;
}> = [
  {
    id: 'batch',
    label: '批量任务',
    icon: LayoutGrid,
    testId: 'workspace-subtab-batch',
  },
  {
    id: 'brands',
    label: '品牌套件',
    icon: Palette,
    testId: 'workspace-subtab-brands',
  },
  {
    id: 'workflow',
    label: '工作流',
    icon: Workflow,
    testId: 'workspace-subtab-workflow',
  },
  {
    id: 'studio',
    label: '图像精修',
    icon: Paintbrush,
    testId: 'workspace-subtab-studio',
  },
  {
    id: 'video',
    label: '视频导演',
    icon: Clapperboard,
    testId: 'workspace-subtab-video',
  },
];

export function WorkspaceHubView() {
  const workspaceSubTab = useWorkbenchStore((s) => s.workspaceSubTab);
  const openWorkspaceTab = useWorkbenchStore((s) => s.openWorkspaceTab);

  const tabs = useMemo(() => WORKSPACE_TABS, []);

  return (
    <div
      data-testid="workspace-hub-view"
      data-workspace-tab={workspaceSubTab}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--ef-bg)]"
    >
      <PageShell
        compact
        headerVariant="glass"
        maxWidth="full"
        fullHeight
        ariaLabel="工作空间"
        tabs={
          <SegmentedTabs
            items={tabs}
            value={workspaceSubTab}
            onChange={(next) => openWorkspaceTab(next)}
            ariaLabel="工作空间工具切换"
            size="sm"
            variant="pill"
          />
        }
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Suspense fallback={<WorkspaceToolLoading />}>
            {workspaceSubTab === 'batch' && <MatrixBoardView embedded />}
            {workspaceSubTab === 'brands' && <BrandLibraryView embedded />}
            {workspaceSubTab === 'workflow' && <NodeCanvasView />}
            {workspaceSubTab === 'studio' && <StudioComposerView />}
            {workspaceSubTab === 'video' && <VideoDirectorView />}
          </Suspense>
        </div>
      </PageShell>
    </div>
  );
}
