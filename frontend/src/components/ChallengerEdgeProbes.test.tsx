// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReactFlowProvider } from '@xyflow/react';
import { WhiteBoxPrevisStage } from './Video/WhiteBoxPrevisStage';
import { VideoTimelineDock } from './VideoTimelineDock';
import { GroupNode } from './Canvas/GroupNode';
import { SelectionGateNode } from './Canvas/SelectionGateNode';
import { buildVectorSvgDocument } from './DetailEditor/VectorExportHelper';
import {
  clampGifParams,
  encodeRgbaFramesToGif,
  exportStudioShowcaseGif,
} from './DetailEditor/GifExportHelper';
import { isValidTypedConnection, parsePortHandle } from '../utils/connectionGuard';
import { topologicalWorkflowOrder } from '../utils/workflowGraph';
import type { SkuProject, VideoStoryboard } from '../types/workbench';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSku(patch: Partial<SkuProject> = {}): SkuProject {
  return {
    id: 'sku-probe',
    sku_code: 'SKU-PROBE-01',
    brand_id: 'brand-1',
    product_name: '测试商品',
    selling_points: [],
    target_lang: 'en',
    source_images: [],
    cutout_image_url: '',
    competitor_images: [],
    canvas_json: { nodes: [], edges: [] },
    canvas_revision: 1,
    workflow_version: 1,
    workflow_published_at: null,
    workflow_has_unpublished_changes: false,
    status: 'DRAFT',
    created_at: '2026-12-11T00:00:00Z',
    ...patch,
  };
}

function makeEmptyStoryboard(): VideoStoryboard {
  return {
    id: 'sb-empty',
    platform: 'tiktok',
    aspect_ratio: '9:16',
    duration_sec: 15,
    camera_body: 'ARRI Alexa',
    lens: '35mm',
    lighting_kelvin: 5600,
    active_hook_id: 'hook-1',
    hooks_ab: [],
    shots: [],
    asset_locks: [],
  };
}

function setReactTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value'
  )?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Gate 2 Challenger Edge Probes', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      roundRect: vi.fn(),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('VectorExportHelper escapes XSS payloads in text, brand, product, font, and color attributes', () => {
    const svg = buildVectorSvgDocument({
      width: 640,
      height: 640,
      backgroundColor: 'javascript:alert(1)',
      brandName: '<script>alert(1)</script>" onload="alert(1)',
      productName: 'javascript:alert(1)',
      includeContourFrame: true,
      elements: [
        {
          id: 'p1',
          kind: 'price_tag',
          name: 'price',
          x: 10,
          y: 10,
          width: 120,
          height: 60,
          rotation: 0,
          opacity: 1,
          locked: false,
          visible: true,
          fill: '" onload="alert(1)',
          fill_secondary: 'javascript:alert(1)',
          stroke: '<script>alert(1)</script>',
          text_color: 'expression(alert(1))',
          currency: '"><script>alert(1)</script>',
          text: '<script>alert(1)</script>',
          sub_text: '" onload="alert(1)',
          original_price: 'javascript:alert(1)',
        },
        {
          id: 'c1',
          kind: 'callout',
          name: 'callout',
          x: 40,
          y: 40,
          width: 140,
          height: 44,
          rotation: 0,
          opacity: 1,
          locked: false,
          visible: true,
          text: 'javascript:alert(1)" onclick="alert(1)',
          fill: 'rgba(1,2,3,0.5)" onload="alert(1)',
          stroke: '#2563EB',
        },
      ],
      layers: [
        {
          id: 't1',
          role: 'title',
          text: '<script>alert(1)</script>\n" onload="alert(1)',
          x: 20,
          y: 20,
          width: 200,
          font_size: 20,
          font_weight: 700,
          font_family: 'Arial" onload="alert(1)',
          fill: 'javascript:alert(1)',
          background_fill: '" onclick="alert(1)',
          stroke: 'url(#x)',
          stroke_width: 2,
          align: 'left',
          rotation: 0,
          locked: false,
        },
      ],
    });

    const parser = new DOMParser();
    const doc = parser.parseFromString(svg, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.querySelector('script')).toBeNull();
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith('on')).toBe(false);
        expect(attr.value.toLowerCase()).not.toContain('javascript:');
      }
    }
  });

  it('GifExportHelper clamps config bounds and rejects invalid dimensions/NaN delay cleanly', () => {
    expect(clampGifParams({ frameCount: 99, maxDim: 1200, delayMs: 10 })).toEqual({
      frameCount: 24,
      delayMs: 50,
      maxDim: 720,
      motion: 'zoom_pulse',
    });
    expect(clampGifParams({ frameCount: 1, maxDim: 10, delayMs: 5000 })).toEqual({
      frameCount: 2,
      delayMs: 2000,
      maxDim: 64,
      motion: 'zoom_pulse',
    });

    const frame = {
      data: new Uint8ClampedArray(64 * 64 * 4).fill(180),
      width: 64,
      height: 64,
    } as unknown as ImageData;

    expect(() => encodeRgbaFramesToGif(Array(25).fill(frame), 64, 64, 100)).toThrow();
    expect(() => encodeRgbaFramesToGif([frame], 721, 64, 100)).toThrow();
    expect(typeof exportStudioShowcaseGif).toBe('function');

    // Regression probe: zero/negative dimensions must fail with explicit validation Error (not RangeError or 0x64 GIF)
    expect(() => encodeRgbaFramesToGif([frame], 0, 64, 100)).toThrow(/尺寸|宽高|像素|dimension/i);

    // Regression probe: NaN delay must still clamp to >= 50ms (>= 5 centiseconds), never 0cs
    const nanDelayGif = encodeRgbaFramesToGif([frame], 64, 64, Number.NaN);
    const gceIdx = 6 + 7 + 256 * 3 + 19;
    const delayCs = nanDelayGif[gceIdx + 4] | (nanDelayGif[gceIdx + 5] << 8);
    expect(delayCs).toBeGreaterThanOrEqual(5);
  });

  it('WhiteBoxPrevisStage shows inline error for malformed JSON and rejects JSON arrays', () => {
    act(() => {
      root.render(
        <WhiteBoxPrevisStage sku={makeSku()} storyboard={makeEmptyStoryboard()} />
      );
    });
    const textarea = container.querySelector(
      '[data-testid="code-video-json-textarea"]'
    ) as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();

    // Malformed syntax shows inline error
    act(() => {
      setReactTextareaValue(textarea, '{bad json');
    });
    expect(container.textContent).toMatch(/JSON|Unexpected|Expected/i);

    // JSON array must be rejected with inline error (not spread into config)
    act(() => {
      setReactTextareaValue(textarea, '[1, 2, 3]');
    });
    expect(container.textContent).toMatch(/JSON 必须为对象/);
  });

  it('WhiteBoxPrevisStage does not crash React tree when Code Video JSON has null or non-string fields', () => {
    const uncaught: unknown[] = [];
    const onError = (ev: ErrorEvent) => {
      ev.preventDefault();
      uncaught.push(ev.error || ev.message);
    };
    window.addEventListener('error', onError);

    try {
      act(() => {
        root.render(
          <WhiteBoxPrevisStage sku={makeSku()} storyboard={makeEmptyStoryboard()} />
        );
      });
      const textarea = container.querySelector(
        '[data-testid="code-video-json-textarea"]'
      ) as HTMLTextAreaElement;

      act(() => {
        setReactTextareaValue(textarea, '{"title": null, "price_label": 99}');
      });
      expect(uncaught).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
    }
  });

  it('VideoTimelineDock handles empty shot list and transport actions without crashing', () => {
    const notices: Array<{ type: string; text: string }> = [];
    act(() => {
      root.render(
        <VideoTimelineDock
          skuId="sku-probe"
          storyboard={makeEmptyStoryboard()}
          onNotice={(n) => notices.push(n)}
        />
      );
    });

    const splitBtn = container.querySelector(
      '[data-testid="timeline-split-playhead-btn"]'
    ) as HTMLButtonElement;
    const detachBtn = container.querySelector(
      '[data-testid="timeline-detach-audio-btn"]'
    ) as HTMLButtonElement;
    const roughBtn = container.querySelector(
      '[data-testid="timeline-smart-roughcut-btn"]'
    ) as HTMLButtonElement;
    const magBtn = container.querySelector(
      '[data-testid="timeline-magnetic-snap-btn"]'
    ) as HTMLButtonElement;

    act(() => {
      splitBtn.click();
      detachBtn.click();
      roughBtn.click();
      magBtn.click();
    });

    expect(notices.length).toBeGreaterThan(0);
  });

  it('GroupNode renders safely with empty nodeIds and unknown color', () => {
    act(() => {
      root.render(
        <ReactFlowProvider>
          <GroupNode
            id="grp-empty"
            type="groupNode"
            data={{ skuId: 'sku-probe', nodeIds: [], color: 'invalid' as never }}
            selected={true}
            dragging={false}
            draggable={true}
            selectable={true}
            deletable={true}
            zIndex={-1}
            isConnectable={false}
            positionAbsoluteX={0}
            positionAbsoluteY={0}
          />
        </ReactFlowProvider>
      );
    });
    expect(
      container.querySelector('[data-testid="workflow-group-node-grp-empty"]')?.textContent
    ).toContain('0 节点');
  });

  it('SelectionGateNode disables downstream release when 0 candidates / 0 selected items exist', () => {
    const onReleaseGate = vi.fn();
    act(() => {
      root.render(
        <ReactFlowProvider>
          <SelectionGateNode
            id="gate-0"
            type="selectionGateNode"
            data={{
              skuId: 'sku-probe',
              gateStatus: 'paused',
              candidates: [],
              selectedNodeIds: [],
              selectedTaskIds: [],
              onReleaseGate,
            }}
            selected={true}
            dragging={false}
            draggable={true}
            selectable={true}
            deletable={true}
            zIndex={1}
            isConnectable={true}
            positionAbsoluteX={0}
            positionAbsoluteY={0}
          />
        </ReactFlowProvider>
      );
    });
    const releaseBtn = container.querySelector(
      '[data-testid="selection-gate-release-btn-gate-0"]'
    ) as HTMLButtonElement;
    expect(releaseBtn).toBeTruthy();
    expect(releaseBtn.disabled).toBe(true);
    act(() => {
      releaseBtn.click();
    });
    expect(onReleaseGate).not.toHaveBeenCalled();
  });

  it('connectionGuard & workflowGraph handle mixed handles, cycles, and groupNode exclusion', () => {
    expect(parsePortHandle('out:image')).toEqual({ direction: 'out', kind: 'image' });
    expect(parsePortHandle('image-in')).toEqual({ direction: 'in', kind: 'image' });
    expect(
      isValidTypedConnection({
        source: 'a',
        target: 'b',
        sourceHandle: 'out:image',
        targetHandle: 'image-in',
      })
    ).toBe(true);
    expect(
      isValidTypedConnection({
        source: 'a',
        target: 'b',
        sourceHandle: 'image-out',
        targetHandle: 'in:image',
      })
    ).toBe(true);
    expect(
      isValidTypedConnection({
        source: 'a',
        target: 'b',
        sourceHandle: 'image-in',
        targetHandle: 'image-out',
      })
    ).toBe(false);

    const topo = topologicalWorkflowOrder(
      [
        { id: 'g1', type: 'groupNode' },
        { id: 'a', type: 'renderNode' },
        { id: 'b', type: 'renderNode' },
      ],
      [
        { source: 'g1', target: 'a' },
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
      ]
    );
    expect(topo.order).toEqual([]);
    expect(topo.cycleNodeIds).toEqual(['a', 'b']);
  });
});
