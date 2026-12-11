// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type { BrandPreset, RenderTask, SkuProject, VideoStoryboard } from '../types/workbench';
import { BrandLibraryView } from './BrandLibraryView';
import { KonvaTextWorkbench } from './DetailEditor/KonvaTextWorkbench';
import {
  PHYSICAL_MOCKUP_TEMPLATES,
  PhysicalMockupModal,
} from './DetailEditor/PhysicalMockupModal';
import { buildVectorSvgDocument } from './DetailEditor/VectorExportHelper';
import { UnifiedKonvaWorkbench } from './UnifiedKonvaWorkbench';
import { FrameDeconstructPanel } from './Video/FrameDeconstructPanel';
import { VideoDirectorView } from './VideoDirectorView';
import { VideoStoryboardPanel } from './VideoStoryboardPanel';

vi.mock('konva', () => ({
  default: {
    Filters: { Brighten: vi.fn(), Contrast: vi.fn(), HSL: vi.fn() },
  },
}));
vi.mock('react-konva', async () => {
  const React = await import('react');
  const KonvaStub = React.forwardRef<HTMLDivElement, Record<string, unknown>>((props, ref) => {
    const innerRef = React.useRef<HTMLDivElement | null>(null);
    React.useImperativeHandle(ref, () => {
      const el = (innerRef.current ?? document.createElement('div')) as HTMLDivElement & Record<string, unknown>;
      el.clearCache = vi.fn();
      el.cache = vi.fn();
      el.filters = vi.fn();
      el.brightness = vi.fn();
      el.contrast = vi.fn();
      el.hue = vi.fn();
      el.saturation = vi.fn();
      el.luminance = vi.fn();
      el.getStage = vi.fn(() => null);
      el.nodes = vi.fn();
      el.getLayer = vi.fn(() => ({ batchDraw: vi.fn() }));
      return el;
    });
    return React.createElement('div', { ...props, ref: innerRef });
  });
  return {
    Stage: KonvaStub,
    Layer: KonvaStub,
    Group: KonvaStub,
    Image: KonvaStub,
    Line: KonvaStub,
    Rect: KonvaStub,
    Text: KonvaStub,
    Circle: KonvaStub,
    Star: KonvaStub,
    Transformer: KonvaStub,
  };
});

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string
) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeBrand(): BrandPreset {
  return {
    id: 'brand-aura',
    name: 'AURA 声学旗舰',
    color_palette: {
      primary: '#111315',
      accent: '#2563EB',
      bg: '#F6F7F9',
      secondary: '#5E6470',
      text: '#111315',
    },
    lighting_style: '5200K 北窗柔光',
    camera_lens: 'Cooke S4 50mm',
    negative_prompts: 'no plastic glare',
    moodboard_urls: ['/media/mood-1.png'],
    updated_at: '2026-12-11T09:00:00Z',
  };
}

function makeSku(): SkuProject {
  return {
    id: 'sku-aura-1',
    sku_code: 'SKU-2048',
    brand_id: 'brand-aura',
    product_name: '降噪头戴耳机',
    selling_points: ['48dB 混合降噪', '40 小时续航'],
    source_images: ['/media/headphones.png'],
    cutout_image_url: '/media/headphones-cutout.png',
    competitor_images: [],
    canvas_json: { nodes: [], edges: [] },
    canvas_revision: 1,
    workflow_version: 1,
    workflow_published_at: null,
    workflow_has_unpublished_changes: false,
    status: 'COMPLETED',
    created_at: '2026-12-11T09:00:00Z',
  };
}

function makeTask(): RenderTask {
  return {
    id: 'task-hero-1',
    sku_id: 'sku-aura-1',
    node_id: 'render_1',
    slot_index: 0,
    task_type: 'main',
    title: '主图精修',
    workflow_key: 'wf_relight_main',
    prompt_payload: {
      positive_prompt: 'minimalist studio headphones',
      safe_area: 'bottom',
      overlay_copy_title: 'AURA 声学旗舰',
      overlay_copy_sub: '48dB 主动降噪',
      aspect_ratio: '1:1',
      seed: 42,
    },
    status: 'COMPLETED',
    retry_count: 0,
    qa_score: 9.2,
    qa_feedback: null,
    output_url: '/media/hero-1.png',
    updated_at: '2026-12-11T09:05:00Z',
  };
}

function makeStoryboard(): VideoStoryboard {
  return {
    id: 'sb-aura-1',
    platform: 'tiktok',
    duration_sec: 15,
    aspect_ratio: '9:16',
    camera_body: 'ARRI Alexa Mini',
    lens: 'Cooke S4 50mm',
    lighting_kelvin: 5200,
    active_hook_id: 'hook_a',
    hooks_ab: [
      {
        id: 'hook_a',
        variant: 'A',
        label: '3 秒痛点开场',
        angle: '地铁降噪对比',
        on_screen_text: '48dB 降噪对比',
        opening_visual: 'Close-up @Image1 headphones in studio',
        voiceover: '戴上它，世界立刻安静。',
        duration_sec: 3,
        expected_ctr_lift: '+22%',
        reuse_middle_shots: true,
      },
    ],
    shots: [
      {
        id: 'shot_1',
        shot_no: 1,
        phase: 'hook',
        duration_sec: 3,
        shot_size: 'CU',
        camera_movement: 'push',
        camera_body: 'ARRI Alexa Mini',
        lens: 'Cooke S4 50mm',
        lighting_kelvin: 5200,
        voiceover: '戴上即享静谧。',
        visual_prompt: 'Studio push-in shot @Image1',
        subtitle_safe_zone: 'bottom_20pct_right_15pct_clear',
        status: 'ready',
        reshoot_count: 0,
      },
      {
        id: 'shot_2',
        shot_no: 2,
        phase: 'proof',
        duration_sec: 5,
        shot_size: 'MS',
        camera_movement: 'orbit',
        camera_body: 'ARRI Alexa Mini',
        lens: 'Cooke S4 50mm',
        lighting_kelvin: 5200,
        voiceover: '40 小时持久续航。',
        visual_prompt: 'Orbit shot @Image1 on dark stone',
        subtitle_safe_zone: 'bottom_20pct_right_15pct_clear',
        status: 'ready',
        reshoot_count: 0,
      },
    ],
    asset_locks: [],
    timeline: {
      mute_enforced: true,
      original_audio_decibel: -60,
      subtitle_safe_zone: 'bottom_20pct_right_15pct_clear',
      video_track: [],
      voiceover_track: [],
      music_track: [],
      subtitle_track: [],
    },
    updated_at: '2026-12-11T09:10:00Z',
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const originalStoreState = useWorkbenchStore.getState();

async function flushUi() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('VideoDirector WhiteBox Previs, Script V2, Brand Kit 3-Col & Studio Polish', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useWorkbenchStore.setState({
      ...originalStoreState,
      brands: [makeBrand()],
      skus: [makeSku()],
      tasks: [makeTask()],
      selectedSkuId: 'sku-aura-1',
      selectedTaskId: 'task-hero-1',
      videoDirectorTab: 'whitebox-previs',
      studioCanvasBg: '#F5F5F5',
      setNotice: vi.fn(),
      refreshSkus: vi.fn(async () => true),
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    useWorkbenchStore.setState(originalStoreState);
  });

  it('renders VideoDirectorView whitebox-previs tab with dual-view, 3D lighting/angle & Code Video JSON editor', async () => {
    const sb = makeStoryboard();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/video-storyboard')) {
        return jsonResponse({ storyboard: sb, persisted: true });
      }
      return jsonResponse({});
    });

    await act(async () => {
      root.render(<VideoDirectorView />);
    });
    await flushUi();

    expect(container.querySelector('[data-testid="video-director-view"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="video-director-tab-whitebox-previs"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="whitebox-previs-stage"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="whitebox-3d-canvas"]')).not.toBeNull();

    // Dual-view toggle: 导演视角 <-> 机位视角
    const dirBtn = container.querySelector('[data-testid="whitebox-view-director"]') as HTMLButtonElement;
    const camBtn = container.querySelector('[data-testid="whitebox-view-camera"]') as HTMLButtonElement;
    expect(dirBtn.textContent).toContain('导演视角');
    expect(camBtn.textContent).toContain('机位视角');
    await act(async () => {
      camBtn.click();
    });
    expect(camBtn.getAttribute('aria-pressed')).toBe('true');

    // 3D Multi-angle & Spherical lighting controls present
    const text = container.textContent ?? '';
    expect(text).toContain('3D 多角度');
    expect(text).toContain('3D 球形布光');

    // Code Video JSON editor live updates
    const jsonBox = container.querySelector('[data-testid="code-video-json-textarea"]') as HTMLTextAreaElement;
    expect(jsonBox).not.toBeNull();
    const parsed = JSON.parse(jsonBox.value);
    const updatedJson = JSON.stringify({ ...parsed, price_label: '$199', fps: 60 }, null, 2);
    await act(async () => {
      setInputValue(jsonBox, updatedJson);
    });
    expect(jsonBox.value).toContain('$199');
  });

  it('renders VideoStoryboardPanel script_v2 3-step stepper and FrameDeconstructPanel fallback frame action', async () => {
    const sb = makeStoryboard();
    const fallbackRequests: unknown[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/video-storyboard/extract-frames')) {
        return jsonResponse({
          sku_id: 'sku-aura-1',
          source_ref: '/media/demo.mp4',
          duration_sec: 4.5,
          frames: [
            {
              index: 0,
              timestamp_sec: 1.2,
              url: '/media/frame_001.png',
              width: 320,
              height: 568,
              sha256: 'abc123',
              beat_label: '黄金痛点',
              camera_hint: 'CU · push',
            },
          ],
          breakdown: {
            source_ref: '/media/demo.mp4',
            duration_sec: 4.5,
            narrative_beats: [
              { index: 1, start_sec: 0, end_sec: 3, beat_title: '开场痛点', description: '城市噪音对比' },
            ],
            camera_choreography: [
              { beat_index: 1, shot_size: 'CU', movement: 'push', lens: '50mm' },
            ],
            action_segments: [
              { beat_index: 1, subject_action: '佩戴耳机' },
            ],
            audio_cues: [
              { beat_index: 1, sfx: '环境降噪切换', original_audio_decibel: -60 },
            ],
          },
          extracted_at: '2026-12-11T10:00:00Z',
        });
      }
      if (url.includes('/video-storyboard/set-fallback-frame')) {
        fallbackRequests.push(JSON.parse(String(init?.body || '{}')));
        return jsonResponse({
          ok: true,
          sku_id: 'sku-aura-1',
          artifact: {
            id: 'art_fb_1',
            sku_id: 'sku-aura-1',
            artifact_type: 'external_image',
            url: '/media/fallback_frame.png',
            label: '同源封面',
          },
        });
      }
      if (url.includes('/video-storyboard')) {
        return jsonResponse({ storyboard: sb, persisted: true });
      }
      return jsonResponse({});
    });

    await act(async () => {
      root.render(
        <div>
          <VideoStoryboardPanel sku={makeSku()} brand={makeBrand()} directorSection="script" />
          <FrameDeconstructPanel sku={makeSku()} initialSourceRef="/media/demo.mp4" />
        </div>
      );
    });
    await flushUi();

    // Script V2 3-step stepper
    const stepper = container.querySelector('[data-testid="script-v2-stepper"]');
    expect(stepper).not.toBeNull();
    expect(container.querySelector('[data-testid="script-v2-step-1"]')?.textContent).toContain('1 确认镜头');
    expect(container.querySelector('[data-testid="script-v2-step-2"]')?.textContent).toContain('2 准备资产');
    expect(container.querySelector('[data-testid="script-v2-step-3"]')?.textContent).toContain('3 合成提示词');

    // Step through to step 2 & step 3
    await act(async () => {
      (container.querySelector('[data-testid="script-v2-step-2"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="script-v2-step-2"]')?.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      (container.querySelector('[data-testid="script-v2-step-3"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="script-v2-step-3"]')?.getAttribute('aria-pressed')).toBe('true');

    // FrameDeconstructPanel extract -> 设为同源封面
    const extractBtn = container.querySelector('[data-testid="extract-frames-btn"]') as HTMLButtonElement;
    await act(async () => {
      extractBtn.click();
    });
    await flushUi();

    expect(container.querySelector('[data-testid="extracted-frames-grid"]')).not.toBeNull();
    const fallbackBtn = container.querySelector('[data-testid="set-fallback-frame-btn-0"]') as HTMLButtonElement;
    expect(fallbackBtn).not.toBeNull();
    expect(fallbackBtn.textContent).toContain('设为同源封面');

    await act(async () => {
      fallbackBtn.click();
    });
    await flushUi();
    expect(fallbackRequests).toHaveLength(1);
    expect((fallbackRequests[0] as { frame_url: string }).frame_url).toBe('/media/frame_001.png');
  });

  it('renders BrandLibraryView 3-column layout and LogoMaterialPreview material selector', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}));

    await act(async () => {
      root.render(<BrandLibraryView />);
    });
    await flushUi();

    expect(container.querySelector('[data-testid="brand-library-view"]')).not.toBeNull();
    // 3-column Brand Kit layout: Column 1 (category rail) + Column 2 (set list) + Column 3 (detail editor)
    expect(container.querySelector('[data-testid="brand-category-rail"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brand-set-list"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brand-category-brand_kit"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brand-category-character"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brand-category-product"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="brand-category-custom"]')).not.toBeNull();

    // LogoMaterialPreview present & interactive
    expect(container.querySelector('[data-testid="logo-material-preview"]')).not.toBeNull();
    const goldFoilBtn = container.querySelector('[data-testid="logo-material-gold_foil"]') as HTMLButtonElement;
    expect(goldFoilBtn).not.toBeNull();
    await act(async () => {
      goldFoilBtn.click();
    });
    expect(goldFoilBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('renders Studio object floating bar (快捷编辑/拆分图层), canvas BG swatches, PhysicalMockupModal & VectorExportHelper XSS escaping', async () => {
    const imgEl = document.createElement('img');
    Object.defineProperty(imgEl, 'naturalWidth', { value: 640 });
    Object.defineProperty(imgEl, 'naturalHeight', { value: 640 });
    Object.defineProperty(imgEl, 'complete', { value: true });

    const directPolishSpy = vi.fn(async () => ({
      url: '/media/fg.png',
      foreground_url: '/media/fg.png',
      background_url: '/media/bg.png',
      width: 640,
      height: 640,
      sha256: 'fgsha',
      changed: true,
      has_alpha: true,
      engine_used: 'pillow_local',
      operation: 'split_layers' as const,
    }));
    const onBgChange = vi.fn();

    await act(async () => {
      root.render(
        <div>
          <KonvaTextWorkbench
            imageElement={imgEl}
            imageUrl="/media/hero-1.png"
            safeArea="bottom"
            initialTitle="AURA 旗舰"
            initialSub="48dB 降噪"
            primaryColor="#111315"
            accentColor="#2563EB"
            canvasViewportBg="#F5F5F5"
            onChangeCanvasViewportBg={onBgChange}
            onDirectPolish={directPolishSpy}
            onSubmitInpaintMask={vi.fn()}
            onTranslate={vi.fn(async (_l, t, s) => ({ title: t, sub: s }))}
            onCopyCommit={vi.fn()}
            onExportZip={vi.fn()}
          />
          <PhysicalMockupModal
            open
            imageElement={imgEl}
            productName="降噪耳机"
            onClose={vi.fn()}
          />
        </div>
      );
    });
    await flushUi();

    // Object floating bar: 快捷编辑 + 拆分图层
    expect(container.querySelector('[data-testid="lovart-floating-object-bar"]')).not.toBeNull();
    const touchEditBtn = container.querySelector('[data-testid="lovart-touch-edit-btn"]') as HTMLButtonElement;
    expect(touchEditBtn.textContent).toContain('快捷编辑');
    await act(async () => {
      touchEditBtn.click();
    });
    expect(container.querySelector('[data-testid="lovart-touch-edit-box"]')).not.toBeNull();

    const splitBtn = container.querySelector('[data-testid="direct-polish-split-layers-btn"]') as HTMLButtonElement;
    expect(splitBtn.textContent).toContain('拆分图层');
    await act(async () => {
      splitBtn.click();
    });
    await flushUi();
    expect(directPolishSpy).toHaveBeenCalledWith('split_layers');

    // Canvas BG swatches (#F5F5F5 .. #161616)
    expect(container.querySelector('[data-testid="studio-canvas-bg-swatches"]')).not.toBeNull();
    const darkSwatch = container.querySelector('[data-testid="studio-bg-swatch-1A1A1A"]') as HTMLButtonElement;
    expect(darkSwatch).not.toBeNull();
    await act(async () => {
      darkSwatch.click();
    });
    expect(onBgChange).toHaveBeenCalledWith('#1A1A1A');

    // PhysicalMockupModal renders all 4 templates
    expect(container.querySelector('[data-testid="physical-mockup-modal"]')).not.toBeNull();
    for (const tpl of PHYSICAL_MOCKUP_TEMPLATES) {
      expect(container.querySelector(`[data-testid="mockup-template-${tpl.id}"]`)).not.toBeNull();
    }

    // VectorExportHelper escapes unsafe HTML/XSS in SVG output
    const svg = buildVectorSvgDocument({
      width: 800,
      height: 800,
      layers: [
        {
          id: 'txt-1',
          role: 'title',
          text: '<script>alert("xss")</script> & 48dB',
          x: 40,
          y: 80,
          width: 300,
          font_size: 28,
          font_weight: 700,
          align: 'left',
          rotation: 0,
          locked: false,
          fill: '#111315',
          font_family: 'Plus Jakarta Sans',
        },
      ],
      elements: [
        {
          id: 'el-1',
          kind: 'price_tag',
          name: '价格标签',
          x: 60,
          y: 160,
          width: 180,
          height: 80,
          rotation: 0,
          opacity: 1,
          locked: false,
          visible: true,
          text: '199',
          sub_text: '<img src=x onerror=alert(1)>',
          fill: 'javascript:alert(1)',
        },
      ],
      brandName: '<svg onload=alert(1)>',
    });
    expect(svg).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(svg).not.toContain('<script>');
    expect(svg).not.toContain('javascript:alert');
    expect(svg).toContain('#111315');

    // Also verify UnifiedKonvaWorkbench mounts cleanly when Image loads
    const OrigImage = globalThis.Image;
    class ImmediateImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      crossOrigin = '';
      naturalWidth = 512;
      naturalHeight = 512;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', ImmediateImage as unknown as typeof Image);
    try {
      await act(async () => {
        root.render(<UnifiedKonvaWorkbench />);
      });
      await flushUi();
      expect(container.querySelector('[data-testid="studio-top-floating-pill"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="lovart-floating-object-bar"]')).not.toBeNull();
    } finally {
      vi.stubGlobal('Image', OrigImage);
    }
  });

  it('opens GridSliceModal when KonvaTextWorkbench receives grid_slice apply_preset, preserves existing tracks on WhiteBox sync, and resets BrandLibraryView sectionTab & persists rules', async () => {
    // 1. KonvaTextWorkbench apply_preset grid_slice opens GridSliceModal instead of inserting preset badges
    const imgEl = document.createElement('img');
    Object.defineProperty(imgEl, 'naturalWidth', { value: 640 });
    Object.defineProperty(imgEl, 'naturalHeight', { value: 640 });
    Object.defineProperty(imgEl, 'complete', { value: true });
    const onElementsCommit = vi.fn();

    await act(async () => {
      root.render(
        <KonvaTextWorkbench
          imageElement={imgEl}
          imageUrl="/media/hero-1.png"
          safeArea="bottom"
          initialTitle="AURA"
          initialSub="48dB"
          primaryColor="#111315"
          accentColor="#2563EB"
          onSubmitInpaintMask={vi.fn()}
          onTranslate={vi.fn(async (_l, t, s) => ({ title: t, sub: s }))}
          onCopyCommit={vi.fn()}
          onDesignElementsCommit={onElementsCommit}
          onSliceGrid={vi.fn(async () => undefined)}
          onExportZip={vi.fn()}
          externalAction={{
            id: 'act-grid-slice-1',
            type: 'apply_preset',
            operation: 'grid_slice',
            payload: { openGridSlice: true },
          }}
        />
      );
    });
    await flushUi();
    expect(container.textContent).toContain('宫格切分');
    expect(onElementsCommit).not.toHaveBeenCalled();

    // 2. WhiteBoxPrevisStage handleSyncCodeVideoToTimeline preserves existing video/voiceover/music tracks
    const existingSb: VideoStoryboard = {
      ...makeStoryboard(),
      timeline: {
        mute_enforced: true,
        original_audio_decibel: -60,
        subtitle_safe_zone: 'bottom_20pct_right_15pct_clear',
        video_track: [{ id: 'v1', shot_id: 'shot_1', label: '保留视频轨', start_sec: 0, duration_sec: 3 }],
        voiceover_track: [{ id: 'vo1', shot_id: 'shot_1', text: '保留配音轨', lang: 'zh', voice_id: 'v_zh', start_sec: 0, duration_sec: 3, gain_db: 0 }],
        music_track: [{ id: 'm1', label: '保留配乐轨', start_sec: 0, duration_sec: 15, gain_db: -14 }],
        subtitle_track: [],
      },
    };
    const postedTimelines: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/video-storyboard/timeline')) {
        const body = JSON.parse(String(init?.body || '{}'));
        postedTimelines.push(body);
        return jsonResponse({ storyboard: { ...existingSb, timeline: body } });
      }
      if (url.includes('/video-storyboard')) {
        return jsonResponse({ storyboard: existingSb, persisted: true });
      }
      return jsonResponse({});
    });

    useWorkbenchStore.setState({ videoDirectorTab: 'whitebox-previs' });
    await act(async () => {
      root.render(<VideoDirectorView />);
    });
    await flushUi();
    const syncBtn = container.querySelector('[data-testid="code-video-sync-timeline-btn"]') as HTMLButtonElement;
    expect(syncBtn).not.toBeNull();
    await act(async () => {
      syncBtn.click();
    });
    await flushUi();
    expect(postedTimelines).toHaveLength(1);
    expect(postedTimelines[0].video_track).toEqual(existingSb.timeline?.video_track);
    expect(postedTimelines[0].voiceover_track).toEqual(existingSb.timeline?.voiceover_track);
    expect(postedTimelines[0].music_track).toEqual(existingSb.timeline?.music_track);

    // 3. BrandLibraryView resets sectionTab to 'dna' when clicking 品牌套件 after 角色, and persists attach_when/never_use_for
    const savedBrandBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/brands/') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body || '{}'));
        savedBrandBodies.push(body);
        return jsonResponse({ ...makeBrand(), ...body });
      }
      return jsonResponse({});
    });

    await act(async () => {
      root.render(<BrandLibraryView />);
    });
    await flushUi();

    const roleCat = container.querySelector('[data-testid="brand-category-character"]') as HTMLButtonElement;
    const brandCat = container.querySelector('[data-testid="brand-category-brand_kit"]') as HTMLButtonElement;
    await act(async () => {
      roleCat.click();
    });
    await flushUi();
    await act(async () => {
      brandCat.click();
    });
    await flushUi();
    // Returning to 品牌套件 resets sectionTab back to 'dna' (showing LogoMaterialPreview)
    expect(container.querySelector('[data-testid="logo-material-preview"]')).not.toBeNull();

    const attachInput = container.querySelector('input[aria-label="attach_when 适用规则"]') as HTMLInputElement;
    const neverInput = container.querySelector('input[aria-label="never_use_for 禁用规则"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(attachInput, 'Amazon 白底主图');
      setInputValue(neverInput, '医疗夸大词');
    });
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent || '').includes('保存')
    ) as HTMLButtonElement;
    expect(saveBtn).not.toBeNull();
    await act(async () => {
      saveBtn.click();
    });
    await flushUi();
    expect(savedBrandBodies).toHaveLength(1);
    expect(String(savedBrandBodies[0].visual_guidelines || '')).toContain('attach_when: Amazon 白底主图');
    expect(String(savedBrandBodies[0].visual_guidelines || '')).toContain('never_use_for: 医疗夸大词');
  });
});
