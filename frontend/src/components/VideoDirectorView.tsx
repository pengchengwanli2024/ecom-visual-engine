import { useMemo } from 'react';
import { ArrowLeft, Clapperboard, Plus } from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { VideoStoryboardPanel } from './VideoStoryboardPanel';

/**
 * 独立视频导演台（Lovart Light × TapNow Dark × LibTV v1.5.1）：
 * 左侧实时分镜监视器 + 3s Hook A/B/C 切换，右侧分镜/4维拉片/四维连续性锁，底部常驻 4 轨时间线与 -60dB 静音守卫。
 */
export function VideoDirectorView() {
  const {
    skus,
    brands,
    selectedSkuId,
    setSelectedSkuId,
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
      <div className="flex h-full flex-col items-center justify-center bg-[var(--ef-bg)] p-6 text-center">
        <div className="ef-card w-full max-w-sm p-6">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
            <Clapperboard className="h-5 w-5" />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-[var(--ef-ink)]">
            视频导演台
          </h2>
          <p className="mt-1 text-xs text-[var(--ef-ink-muted)]">
            请先创建 SKU 批次以生成分镜脚本与时间线
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveView('matrix');
                setNewSkuModalOpen(true);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 text-xs font-medium text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新建 SKU
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-hidden bg-[var(--ef-bg)]">
      <VideoStoryboardPanel
        key={activeSku.id}
        sku={activeSku}
        brand={activeBrand}
        fullPage
        headerLeftSlot={
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="返回批量矩阵"
              onClick={() => setActiveView('matrix')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <select
              aria-label="切换视频导演 SKU"
              value={activeSku.id}
              onChange={(event) => setSelectedSkuId(event.target.value)}
              className="h-7 max-w-[240px] rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 font-mono-tabular text-xs font-semibold text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
            >
              {skus.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.sku_code} · {item.product_name}
                </option>
              ))}
            </select>
          </div>
        }
        onNotice={setNotice}
        onStoryboardChange={() => void refreshSkus([activeSku.id])}
      />
    </div>
  );
}
