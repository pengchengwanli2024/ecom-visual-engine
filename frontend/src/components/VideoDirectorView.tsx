import { useMemo } from 'react';
import {
  ArrowLeft,
  Camera,
  Clapperboard,
  Film,
  Layers,
  Plus,
} from 'lucide-react';
import {
  useWorkbenchStore,
  type VideoDirectorTab,
} from '../store/useWorkbenchStore';
import { VideoStoryboardPanel } from './VideoStoryboardPanel';
import { Button, EmptyState, SegmentedTabs, Select } from './ui';

const DIRECTOR_SUB_TABS: ReadonlyArray<{
  id: VideoDirectorTab;
  label: string;
  icon: typeof Clapperboard;
  testId: string;
}> = [
  {
    id: 'script',
    label: '分镜拆解与剧本',
    icon: Clapperboard,
    testId: 'video-director-tab-script',
  },
  {
    id: 'continuity',
    label: '连续性资产与角色',
    icon: Layers,
    testId: 'video-director-tab-continuity',
  },
  {
    id: 'optics-reshoot',
    label: '四轮电影机与重拍',
    icon: Camera,
    testId: 'video-director-tab-optics-reshoot',
  },
  {
    id: 'timeline-proposal',
    label: '多轨时间轴与提案',
    icon: Film,
    testId: 'video-director-tab-timeline-proposal',
  },
];

/**
 * 独立视频导演台（Lovart Light × TapNow Dark × LibTV）：
 * 与 TopBar「视频导演」4 项下拉二级菜单 1:1 双向同步，同时提供页内紧凑 SegmentedTabs 切换：
 * 1. 分镜拆解与剧本 (script)
 * 2. 连续性资产与角色 (continuity)
 * 3. 四轮电影机与重拍 (optics-reshoot)
 * 4. 多轨时间轴与提案 (timeline-proposal)
 */
export function VideoDirectorView() {
  const {
    skus,
    brands,
    selectedSkuId,
    videoDirectorTab,
    setSelectedSkuId,
    setVideoDirectorTab,
    setActiveView,
    setNewSkuModalOpen,
    refreshSkus,
    setNotice,
  } = useWorkbenchStore();

  const activeSku = useMemo(
    () => skus.find((item) => item.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );

  const activeBrand = useMemo(
    () =>
      activeSku
        ? brands.find((b) => b.id === activeSku.brand_id) ?? brands[0] ?? null
        : brands[0] ?? null,
    [brands, activeSku]
  );

  if (!activeSku) {
    return (
      <div
        data-testid="video-director-empty"
        className="flex h-full flex-col items-center justify-center bg-[var(--ef-bg)] p-6"
      >
        <EmptyState
          icon={Clapperboard}
          title="视频导演台"
          description="请先创建 SKU 批次以生成分镜脚本、四维连续性资产锁、电影光学重拍与 4 轨时间轴提案。"
          actions={
            <Button
              variant="primary"
              size="sm"
              pill
              leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => {
                setActiveView('workspace');
                setNewSkuModalOpen(true);
              }}
            >
              新建 SKU
            </Button>
          }
          className="w-full max-w-md"
        />
      </div>
    );
  }

  return (
    <div
      data-testid="video-director-view"
      data-director-tab={videoDirectorTab}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--ef-bg)]"
    >
      {/* Slim Monochrome Video Director Sub-Navigation synced 1:1 with TopBar dropdown */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-2 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            aria-label="返回工作空间"
            title="返回工作空间"
            onClick={() => setActiveView('workspace')}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          <Select
            aria-label="切换视频导演 SKU"
            inputSize="sm"
            mono
            value={activeSku.id}
            onChange={(event) => setSelectedSkuId(event.target.value)}
            className="w-auto min-w-[180px] max-w-[260px] font-semibold"
          >
            {skus.map((item) => (
              <option key={item.id} value={item.id}>
                {item.sku_code} · {item.product_name}
              </option>
            ))}
          </Select>
        </div>

        <SegmentedTabs
          items={DIRECTOR_SUB_TABS}
          value={videoDirectorTab}
          onChange={setVideoDirectorTab}
          ariaLabel="视频导演工作区切换"
          size="sm"
        />
      </div>

      {/* Dedicated Studio Stage */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <VideoStoryboardPanel
          key={activeSku.id}
          sku={activeSku}
          brand={activeBrand}
          fullPage
          directorSection={videoDirectorTab}
          onDirectorSectionChange={setVideoDirectorTab}
          onNotice={setNotice}
          onStoryboardChange={() => void refreshSkus([activeSku.id])}
        />
      </div>
    </div>
  );
}
