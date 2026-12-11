// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Layers, Plus, Sparkles, Wand2 } from 'lucide-react';
import {
  Button,
  CommandComposer,
  FloatingActionPill,
  FloatingPillDivider,
  FloatingToolDock,
  MediaCard,
  SegmentedTabs,
  StarterCard,
  SurfaceCard,
} from './index';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  try {
    act(() => {
      root.unmount();
    });
  } finally {
    container.remove();
    vi.unstubAllGlobals();
  }
});

describe('EcomFlow UI Component Library (Lovart × TapNow v2.1)', () => {
  it('renders CommandComposer with thumbnail context chip, chip removal, and Cmd+Enter submit', () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const onRemove = vi.fn();

    act(() => {
      root.render(
        <CommandComposer
          value="生成 Amazon 主图"
          onChange={onChange}
          onSubmit={onSubmit}
          inputTestId="composer-input"
          submitTestId="composer-submit"
          submitLabel="执行"
          contextChips={[
            {
              id: 'sku-1',
              label: '@GR-36 · 磨豆机',
              thumbnailUrl: '/media/grinder.png',
              onRemove,
            },
          ]}
        />
      );
    });

    const img = container.querySelector('img[src="/media/grinder.png"]');
    expect(img).toBeTruthy();
    expect(container.textContent).toContain('@GR-36 · 磨豆机');

    const removeBtn = container.querySelector(
      'button[aria-label="移除引用 @GR-36 · 磨豆机"]'
    ) as HTMLButtonElement;
    expect(removeBtn).toBeTruthy();
    act(() => {
      removeBtn.click();
    });
    expect(onRemove).toHaveBeenCalledTimes(1);

    const textarea = container.querySelector(
      '[data-testid="composer-input"]'
    ) as HTMLTextAreaElement;
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })
      );
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('renders FloatingToolDock with TapNow circular primaryAction, shortcut tooltips, and active state', () => {
    const onPrimary = vi.fn();
    const onSelect = vi.fn();

    act(() => {
      root.render(
        <FloatingToolDock
          floating
          primaryAction={{
            icon: Plus,
            label: '添加节点',
            shortcut: 'N',
            testId: 'dock-add',
            onClick: onPrimary,
          }}
          items={[
            { id: 'nodes', label: '节点库', shortcut: '1', icon: Layers, testId: 'dock-nodes' },
            { id: 'polish', label: '精修', shortcut: '2', icon: Wand2, badge: 3, testId: 'dock-polish' },
          ]}
          activeId="nodes"
          onSelect={onSelect}
        />
      );
    });

    const addBtn = container.querySelector('[data-testid="dock-add"]') as HTMLButtonElement;
    expect(addBtn).toBeTruthy();
    act(() => {
      addBtn.click();
    });
    expect(onPrimary).toHaveBeenCalledTimes(1);

    const nodesBtn = container.querySelector('[data-testid="dock-nodes"]') as HTMLButtonElement;
    expect(nodesBtn.getAttribute('aria-pressed')).toBe('true');

    const polishBtn = container.querySelector('[data-testid="dock-polish"]') as HTMLButtonElement;
    expect(polishBtn.textContent).toContain('3');
    act(() => {
      polishBtn.click();
    });
    expect(onSelect).toHaveBeenCalledWith('polish');

    const tooltips = Array.from(container.querySelectorAll('[role="tooltip"]')).map(
      (el) => el.textContent
    );
    expect(tooltips.some((t) => t?.includes('添加节点') && t?.includes('N'))).toBe(true);
    expect(tooltips.some((t) => t?.includes('精修') && t?.includes('2'))).toBe(true);
  });

  it('renders StarterCard (button & card-with-footer) and MediaCard (checkerboard + overlays + media click)', () => {
    const onStarter = vi.fn();
    const onMedia = vi.fn();

    act(() => {
      root.render(
        <div>
          <StarterCard
            icon={Sparkles}
            title="看看下一步做什么"
            cue="基于当前画布推荐下一步"
            testId="starter-next"
            onClick={onStarter}
          />
          <MediaCard
            testId="media-card-1"
            src="/media/cutout.png"
            alt="咖啡磨豆机"
            title="手摇磨豆机"
            subtitle="36 档精调研磨"
            metaRight="8/8"
            checkerboard
            onMediaClick={onMedia}
            topLeftOverlay={<span>SKU-1</span>}
            footer={<span>Footer Actions</span>}
          />
        </div>
      );
    });

    act(() => {
      (container.querySelector('[data-testid="starter-next"]') as HTMLButtonElement).click();
    });
    expect(onStarter).toHaveBeenCalledTimes(1);

    const mediaCard = container.querySelector('[data-testid="media-card-1"]');
    expect(mediaCard?.querySelector('.ef-checkerboard')).toBeTruthy();
    expect(mediaCard?.querySelector('img')?.className).toContain('object-contain');
    expect(mediaCard?.textContent).toContain('手摇磨豆机');
    expect(mediaCard?.textContent).toContain('8/8');
    act(() => {
      (mediaCard?.querySelector('button') as HTMLButtonElement).click();
    });
    expect(onMedia).toHaveBeenCalledTimes(1);
  });

  it('supports Button circle shape, SegmentedTabs single-row pill/glass variants, SurfaceCard canvas/glass, and FloatingActionPill nowrap', () => {
    const onTab = vi.fn();
    act(() => {
      root.render(
        <SurfaceCard variant="canvas">
          <SegmentedTabs
            ariaLabel="模式"
            variant="pill"
            value="a"
            onChange={onTab}
            items={[
              { id: 'a', label: '模式 A', testId: 'tab-a' },
              { id: 'b', label: '模式 B', count: 5, testId: 'tab-b' },
            ]}
          />
          <FloatingActionPill ariaLabel="浮条" nowrap testId="float-pill">
            <Button variant="primary" shape="circle" size="sm" aria-label="新增">
              +
            </Button>
            <FloatingPillDivider />
            <Button variant="ghost" size="xs" pill>
              切分
            </Button>
          </FloatingActionPill>
        </SurfaceCard>
      );
    });

    expect(container.querySelector('.studio-artboard-bg')).toBeTruthy();
    const tablist = container.querySelector('[role="tablist"]');
    expect(tablist?.className).toContain('flex-nowrap');
    expect(tablist?.className).toContain('overflow-x-auto');
    const pill = container.querySelector('[data-testid="float-pill"]');
    expect(pill?.className).toContain('ef-glass-pill');
    expect(pill?.className).toContain('flex-nowrap');
    act(() => {
      (container.querySelector('[data-testid="tab-b"]') as HTMLButtonElement).click();
    });
    expect(onTab).toHaveBeenCalledWith('b');
  });
});
