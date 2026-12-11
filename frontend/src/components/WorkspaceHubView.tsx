import { useMemo } from 'react';
import { Clapperboard, LayoutGrid, Palette, Plus, Workflow } from 'lucide-react';
import {
  useWorkbenchStore,
  type WorkspaceSubTab,
} from '../store/useWorkbenchStore';
import { BrandLibraryView } from './BrandLibraryView';
import { MatrixBoardView } from './MatrixBoardView';
import { Badge, Button, PageShell, SegmentedTabs } from './ui';

/**
 * 统一「工作空间-工作台」枢纽：
 * 集成批量任务工作台（MatrixBoardView）与品牌基因库（BrandLibraryView + 连续性参考板），
 * 与 useWorkbenchStore.workspaceSubTab 双向同步。
 */
export function WorkspaceHubView() {
  const skus = useWorkbenchStore((s) => s.skus);
  const brands = useWorkbenchStore((s) => s.brands);
  const selectedSkuId = useWorkbenchStore((s) => s.selectedSkuId);
  const currentUser = useWorkbenchStore((s) => s.currentUser);
  const workspaceSubTab = useWorkbenchStore((s) => s.workspaceSubTab);
  const setWorkspaceSubTab = useWorkbenchStore((s) => s.setWorkspaceSubTab);
  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const openCanvasForSku = useWorkbenchStore((s) => s.openCanvasForSku);
  const openVideoDirector = useWorkbenchStore((s) => s.openVideoDirector);
  const setNewSkuModalOpen = useWorkbenchStore((s) => s.setNewSkuModalOpen);
  const setAuthModalOpen = useWorkbenchStore((s) => s.setAuthModalOpen);

  const activeSku = useMemo(
    () => skus.find((item) => item.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );

  const tabs = useMemo(
    () =>
      [
        {
          id: 'batch' as WorkspaceSubTab,
          label: '批量任务工作台',
          count: skus.length,
          icon: LayoutGrid,
          testId: 'workspace-subtab-batch',
        },
        {
          id: 'brands' as WorkspaceSubTab,
          label: '品牌基因库',
          count: brands.length,
          icon: Palette,
          testId: 'workspace-subtab-brands',
        },
      ] as const,
    [skus.length, brands.length]
  );

  const handleCreateBatchSku = () => {
    if (!currentUser || currentUser.role === 'viewer') {
      setAuthModalOpen(true);
      return;
    }
    setNewSkuModalOpen(true);
  };

  const handleOpenWorkflow = () => {
    if (activeSku) {
      openCanvasForSku(activeSku.id);
    } else {
      setActiveView('workflow');
    }
  };

  const handleOpenVideoDirector = () => {
    openVideoDirector('script', activeSku?.id ?? null);
  };

  return (
    <div
      data-testid="workspace-hub-view"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--ef-bg)]"
    >
      <PageShell
        title="工作空间"
        subtitle="工作空间-工作台"
        maxWidth="full"
        fullHeight
        badge={
          <Badge mono variant="neutral">
            {skus.length} SKU · {brands.length} 品牌
          </Badge>
        }
        tabs={
          <SegmentedTabs
            items={tabs}
            value={workspaceSubTab}
            onChange={setWorkspaceSubTab}
            ariaLabel="工作空间子视图切换"
            size="sm"
          />
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Workflow className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="workspace-open-workflow-btn"
              onClick={handleOpenWorkflow}
            >
              打开工作流
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="workspace-open-video-btn"
              onClick={handleOpenVideoDirector}
            >
              打开视频导演
            </Button>
            <Button
              variant="primary"
              size="sm"
              pill
              leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="workspace-new-batch-sku-btn"
              onClick={handleCreateBatchSku}
            >
              新建批量 SKU
            </Button>
          </>
        }
      >
        {workspaceSubTab === 'brands' ? (
          <BrandLibraryView embedded />
        ) : (
          <MatrixBoardView embedded />
        )}
      </PageShell>
    </div>
  );
}
