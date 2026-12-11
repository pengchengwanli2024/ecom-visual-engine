// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKETPLACE_CATALOG } from '../constants/marketplaceCatalog';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  AgentSkill,
  Asset,
  BrandPreset,
  ComfyEngineConfig,
  ConnectorItem,
  MemoryItem,
  NodeModuleDefinition,
  OAuthProviderConfig,
  RenderTask,
  SkuProject,
  WorkspaceUser,
} from '../types/workbench';
import { AssetLibraryView } from './AssetLibraryView';
import { CollaborationDrawer } from './CollaborationDrawer';
import { CommandPaletteModal } from './CommandPaletteModal';
import { GlobalCopilotDrawer, SLASH_SKILLS } from './GlobalCopilotDrawer';
import { ListingReleaseModal } from './ListingReleaseModal';
import { MarketplaceView } from './MarketplaceView';
import { MatrixBoardView } from './MatrixBoardView';
import { MediaReviewDialog } from './MediaReviewDialog';
import { SettingsAdminView } from './SettingsAdminView';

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

function makeBrand(overrides: Partial<BrandPreset> = {}): BrandPreset {
  return {
    id: 'brand-1',
    name: 'Kanso Roast Lab',
    primary_color: '#111315',
    secondary_color: '#F4F5F7',
    accent_color: '#2563EB',
    font_family: 'Inter',
    tone: '极简专业',
    tagline: 'Precision Craft',
    logo_url: null,
    style_keywords: ['极简', '棚拍'],
    forbidden_terms: [],
    created_at: '2026-12-10T00:00:00Z',
    ...overrides,
  } as BrandPreset;
}

function makeSku(overrides: Partial<SkuProject> = {}): SkuProject {
  return {
    id: 'sku-grinder-1',
    sku_code: 'GR-36',
    brand_id: 'brand-1',
    product_name: '手摇咖啡磨豆机',
    category: '咖啡器具',
    selling_points: ['36 档精调研磨', '航空铝 CNC 机身'],
    source_images: ['/media/grinder-src.png'],
    cutout_image_url: '/media/grinder-cutout.png',
    competitor_images: [],
    canvas_json: { nodes: [], edges: [] },
    canvas_revision: 1,
    workflow_version: 1,
    workflow_published_at: null,
    workflow_has_unpublished_changes: false,
    status: 'COMPLETED',
    target_lang: 'ru',
    marketplace_profile: 'ozon_product_image',
    created_at: '2026-12-11T09:00:00Z',
    ...overrides,
  };
}

function makeTask(overrides: Partial<RenderTask> = {}): RenderTask {
  return {
    id: 'task-main-1',
    sku_id: 'sku-grinder-1',
    node_id: 'node-main-1',
    task_type: 'main',
    slot_index: 0,
    title: '主图 · 影棚重打光',
    workflow_key: 'wf_relight_main',
    prompt_payload: {
      positive_prompt: 'studio hero shot',
      safe_area: 'left',
      overlay_copy_title: 'Precision Grinder',
      overlay_copy_sub: '36-Step CNC Craft',
      seed: 42,
    },
    status: 'COMPLETED',
    retry_count: 0,
    qa_score: 9.2,
    qa_feedback: null,
    image_check: { status: 'PASSED', method: 'vision' },
    output_url: '/media/grinder-main.png',
    updated_at: '2026-12-11T09:05:00Z',
    ...overrides,
  };
}

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'asset-1',
    sku_code: 'GR-36',
    asset_type: 'source',
    label: '货源原图',
    url: '/media/grinder-src.png',
    tags: ['source'],
    created_at: '2026-12-11T09:00:00Z',
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const originalStoreState = useWorkbenchStore.getState();

function resetStore(overrides: Record<string, unknown> = {}) {
  const brand = makeBrand();
  const sku = makeSku();
  const task = makeTask();
  const adminUser: WorkspaceUser = {
    id: 'user-admin',
    email: 'owner@ecomflow.test',
    name: '管理员',
    role: 'admin',
    title: '主理人',
    avatar_color: '#2563EB',
    status: 'active',
    created_at: '2026-12-01T00:00:00Z',
  };

  useWorkbenchStore.setState({
    ...originalStoreState,
    activeView: 'home',
    workspaceSubTab: 'batch',
    smartOpsTab: 'autonomous',
    assetHubTab: 'folders',
    engineDrawerTab: 'members',
    currentUser: adminUser,
    currentWorkspaceId: 'ws-1',
    workspaces: [{ id: 'ws-1', name: '默认工作区', slug: 'default', role: 'admin' }],
    users: [adminUser],
    brands: [brand],
    skus: [sku],
    tasks: [task],
    assets: [
      makeAsset({ id: 'asset-src', asset_type: 'source', label: '原图底图', url: '/media/src.png', tags: ['source'] }),
      makeAsset({ id: 'asset-cutout', asset_type: 'cutout', label: '发丝透明抠图', url: '/media/cutout.png', tags: ['cutout', 'remove_bg'] }),
      makeAsset({ id: 'asset-gen', asset_type: 'generated', label: 'AI 影棚图', url: '/media/gen.png', tags: ['generated'] }),
    ],
    selectedSkuId: sku.id,
    isCopilotOpen: false,
    isCollabDrawerOpen: false,
    isNewSkuModalOpen: false,
    isAuthModalOpen: false,
    isListingModalOpen: false,
    notice: null,
    setActiveView: vi.fn((view) => useWorkbenchStore.setState({ activeView: view })),
    setWorkspaceSubTab: vi.fn((tab) => useWorkbenchStore.setState({ workspaceSubTab: tab })),
    openWorkspaceTab: vi.fn((tab, skuId) =>
      useWorkbenchStore.setState({
        activeView: tab,
        workspaceSubTab: tab,
        selectedSkuId: skuId ?? useWorkbenchStore.getState().selectedSkuId,
      })
    ),
    setSmartOpsTab: vi.fn((tab) => useWorkbenchStore.setState({ smartOpsTab: tab })),
    setAssetHubTab: vi.fn((tab) => useWorkbenchStore.setState({ assetHubTab: tab })),
    setEngineDrawerTab: vi.fn((tab) => useWorkbenchStore.setState({ engineDrawerTab: tab })),
    setSelectedSkuId: vi.fn((skuId) => useWorkbenchStore.setState({ selectedSkuId: skuId })),
    setCopilotOpen: vi.fn((open) => useWorkbenchStore.setState({ isCopilotOpen: open })),
    openCopilot: vi.fn((opts) =>
      useWorkbenchStore.setState({
        isCopilotOpen: true,
        copilotSeedPrompt: opts?.prompt ?? null,
      })
    ),
    setCollabDrawerOpen: vi.fn((open, nodeId) =>
      useWorkbenchStore.setState({
        isCollabDrawerOpen: open,
        collabTargetNodeId: nodeId ?? null,
      })
    ),
    setNewSkuModalOpen: vi.fn((open) => useWorkbenchStore.setState({ isNewSkuModalOpen: open })),
    setAuthModalOpen: vi.fn((open) => useWorkbenchStore.setState({ isAuthModalOpen: open })),
    openListingModal: vi.fn((skuId) =>
      useWorkbenchStore.setState({
        isListingModalOpen: true,
        listingModalSkuId: skuId ?? null,
      })
    ),
    openCanvasForSku: vi.fn((skuId) =>
      useWorkbenchStore.setState({ selectedSkuId: skuId, activeView: 'workflow' })
    ),
    openStudioForTask: vi.fn((taskId) =>
      useWorkbenchStore.setState({ selectedTaskId: taskId, activeView: 'studio' })
    ),
    openVideoDirector: vi.fn((tab, skuId) =>
      useWorkbenchStore.setState({
        activeView: 'video',
        videoDirectorTab: tab ?? 'script',
        selectedSkuId: skuId ?? useWorkbenchStore.getState().selectedSkuId,
      })
    ),
    openVideoDirectorForSku: vi.fn((skuId) =>
      useWorkbenchStore.setState({ selectedSkuId: skuId, activeView: 'video' })
    ),
    setNotice: vi.fn((notice) => useWorkbenchStore.setState({ notice })),
    fetchState: vi.fn(async () => {}),
    ...overrides,
  });
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
      };
    }
  }
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => 'blob:mock-url');
  }
  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = vi.fn();
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  useWorkbenchStore.setState(originalStoreState);
  vi.restoreAllMocks();
});

describe('RemainingViewsAndOverlays (R1 + R2)', () => {
  it('MatrixBoardView renders 10 slots, QA stats, mobile cards, ZIP export, and handles 409 error cleanly', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/engine/runtime-status')) {
        return jsonResponse({ routing_policy: 'local_batch' });
      }
      if (url.includes('/api/skus/sku-grinder-1/export')) {
        if (url.includes('purpose=review')) {
          return new Response(new Blob(['PK\x03\x04mockzip']), {
            status: 200,
            headers: { 'Content-Type': 'application/zip' },
          });
        }
        return jsonResponse({ detail: '仍有素材未通过独立审校，无法生成正式交付包' }, 409);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const setNotice = vi.fn();
    resetStore({ setNotice });

    await act(async () => {
      root.render(<MatrixBoardView embedded />);
    });

    // 10 slots + [aria-label="图片质检统计"] + mobile cards
    for (const slot of ['主图', '场景 1', '场景 4', '细节 3', '视频 2']) {
      expect(container.textContent).toContain(slot);
    }
    const qaStats = container.querySelector('[aria-label="图片质检统计"]');
    expect(qaStats).toBeTruthy();
    expect(qaStats?.textContent).toContain('视觉质检通过');

    const mobileCards = container.querySelector('[data-testid="matrix-mobile-cards"]');
    expect(mobileCards).toBeTruthy();
    expect(mobileCards?.className).toContain('md:hidden');
    expect(mobileCards?.textContent).toContain('GR-36');

    // Open ZIP export popover and test review export (200)
    const zipTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="ZIP 交付与清单导出"]'
    );
    expect(zipTrigger).toBeTruthy();
    await act(async () => {
      zipTrigger?.click();
    });

    const purposeSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="ZIP 导出用途"]'
    );
    const profileSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="ZIP 平台规格"]'
    );
    expect(purposeSelect).toBeTruthy();
    expect(profileSelect).toBeTruthy();

    await act(async () => {
      if (purposeSelect) {
        purposeSelect.value = 'review';
        purposeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(profileSelect?.disabled).toBe(true);
    expect(profileSelect?.value).toBe('');

    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('导出当前 ZIP')
    );
    expect(exportBtn).toBeTruthy();
    await act(async () => {
      exportBtn?.click();
    });

    const reviewCall = fetchMock.mock.calls.find(([u]) =>
      String(u).includes('/api/skus/sku-grinder-1/export?purpose=review')
    );
    expect(reviewCall).toBeTruthy();
    expect(String(reviewCall?.[0])).not.toContain('profile=');
    expect(setNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'info',
        text: expect.stringContaining('GR-36'),
      })
    );

    // Re-open ZIP export popover and test delivery + ozon_images profile + 409 error notice
    await act(async () => {
      zipTrigger?.click();
    });
    const purposeSelect2 = container.querySelector<HTMLSelectElement>(
      'select[aria-label="ZIP 导出用途"]'
    );
    const profileSelect2 = container.querySelector<HTMLSelectElement>(
      'select[aria-label="ZIP 平台规格"]'
    );
    await act(async () => {
      if (purposeSelect2) {
        purposeSelect2.value = 'delivery';
        purposeSelect2.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(profileSelect2?.disabled).toBe(false);
    await act(async () => {
      if (profileSelect2) {
        profileSelect2.value = 'ozon_images';
        profileSelect2.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    const exportBtn2 = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('导出当前 ZIP')
    );
    await act(async () => {
      exportBtn2?.click();
    });

    expect(
      fetchMock.mock.calls.some(([u]) =>
        String(u).includes('/api/skus/sku-grinder-1/export?purpose=delivery&profile=ozon_images')
      )
    ).toBe(true);
    expect(setNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text: expect.stringContaining('无法生成正式交付包'),
      })
    );
  });

  it('MarketplaceView filters by source/kind, opens detail drawer, and falls back to client routing on launch failure', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/marketplace/items')) {
        return jsonResponse({
          items: MARKETPLACE_CATALOG,
          total: MARKETPLACE_CATALOG.length,
        });
      }
      if (url.includes('/launch') && init?.method === 'POST') {
        return jsonResponse({ detail: 'launch endpoint offline' }, 503);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const openCopilot = vi.fn();
    const setActiveView = vi.fn();
    const openWorkspaceTab = vi.fn();
    const openCanvasForSku = vi.fn();
    const openStudioForTask = vi.fn();
    const openVideoDirector = vi.fn();
    resetStore({
      openCopilot,
      setActiveView,
      openWorkspaceTab,
      openCanvasForSku,
      openStudioForTask,
      openVideoDirector,
    });

    await act(async () => {
      root.render(<MarketplaceView />);
    });

    // Source tabs and kind filter pills
    for (const label of ['全部', 'Lovart', 'TapNow', 'LibTV', '跨境电商']) {
      expect(container.textContent).toContain(label);
    }
    const skillFilter = container.querySelector<HTMLButtonElement>(
      '[data-testid="marketplace-kind-skill"]'
    );
    expect(skillFilter).toBeTruthy();
    await act(async () => {
      skillFilter?.click();
    });
    expect(skillFilter?.getAttribute('aria-pressed')).toBe('true');

    // Open detail drawer on first visible item
    const firstItem = MARKETPLACE_CATALOG.find((item) => item.kind === 'skill')!;
    const detailBtn = container.querySelector<HTMLButtonElement>(
      `[data-testid="marketplace-detail-btn-${firstItem.id}"]`
    );
    expect(detailBtn).toBeTruthy();
    await act(async () => {
      detailBtn?.click();
    });

    const drawer = document.body.querySelector('[data-testid="marketplace-detail-drawer"]');
    expect(drawer).toBeTruthy();
    expect(drawer?.textContent).toContain(firstItem.summary);

    // Launch from drawer even when POST /launch returns 503 -> client fallback routes
    const launchBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="marketplace-drawer-launch"]'
    );
    expect(launchBtn).toBeTruthy();
    await act(async () => {
      launchBtn?.click();
    });

    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes(`/api/marketplace/items/${firstItem.id}/launch`))
    ).toBe(true);
    expect(
      openCopilot.mock.calls.length +
        setActiveView.mock.calls.length +
        openWorkspaceTab.mock.calls.length +
        openCanvasForSku.mock.calls.length +
        openStudioForTask.mock.calls.length +
        openVideoDirector.mock.calls.length
    ).toBeGreaterThan(0);
  });

  it('AssetLibraryView displays all 4 hub tabs, filters cutout assets via 抠图 pill with checkerboard, and opens 素材审校', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/media-review/')) {
        return jsonResponse({
          target_kind: 'artifact',
          target_id: 'asset-cutout',
          source_url: '/media/src.png',
          output_url: '/media/cutout.png',
          source_sha256: '111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000',
          output_sha256: 'ffffeeeeddddccccbbbbaaaa9999888877776666555544443333222211110000',
          status: 'PENDING',
          can_approve: true,
          note: '',
          checks: [],
          media_type: 'image',
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);
    resetStore({ assetHubTab: 'library' });

    await act(async () => {
      root.render(<AssetLibraryView />);
    });

    for (const tabLabel of ['产品目录', '竞品情报', '素材库', '链接提图']) {
      expect(container.textContent).toContain(tabLabel);
    }

    // Initially all 3 assets are visible
    expect(container.textContent).toContain('原图底图');
    expect(container.textContent).toContain('发丝透明抠图');
    expect(container.textContent).toContain('AI 影棚图');

    // Click 抠图 (cutout) filter tab
    const cutoutTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (el) => el.textContent?.trim() === '抠图'
    ) as HTMLButtonElement | undefined;
    expect(cutoutTab).toBeTruthy();

    await act(async () => {
      cutoutTab?.click();
    });

    expect(cutoutTab?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('发丝透明抠图');
    expect(container.textContent).not.toContain('原图底图');
    expect(container.textContent).not.toContain('AI 影棚图');
    expect(container.querySelector('.ef-checkerboard')).toBeTruthy();

    // Verify 素材审校 quick action renders on the card and opens MediaReviewDialog
    const reviewQuickBtn = Array.from(container.querySelectorAll('button')).find(
      (el) => el.textContent?.trim() === '素材审校'
    ) as HTMLButtonElement | undefined;
    expect(reviewQuickBtn).toBeTruthy();

    await act(async () => {
      reviewQuickBtn?.click();
    });

    expect(
      fetchMock.mock.calls.some(([u]) =>
        String(u).includes('/api/skus/sku-grinder-1/media-review/artifact/')
      )
    ).toBe(true);
    const reviewDialog = container.querySelector('dialog');
    expect(reviewDialog).toBeTruthy();
    expect(reviewDialog?.textContent).toContain('商品素材审校');
  });

  it('SettingsAdminView renders all 8 tabs with responsive tab switcher and zero hardcoded green/red hex classes', async () => {
    const runtimeMock = {
      app_env: 'development',
      preview_only: false,
      routing_policy: 'local_batch',
      vlm: {
        provider: 'local',
        configured: true,
        planner_model: 'qwen3-1.7b',
        qa_model: 'qwen2.5-vl-3b',
        local_qa_enabled: true,
        base_url: 'http://127.0.0.1:1234/v1',
        label: '本地 VLM',
      },
      image_renderer: {
        mode: 'local',
        configured: true,
        endpoint: 'http://127.0.0.1:8188',
        label: '本地 ComfyUI',
      },
      video_renderer: {
        mode: 'serverless',
        configured: false,
        endpoint: '',
        label: '视频渲染',
      },
      storage: { mode: 'local', configured: true },
      ozon_configured: false,
      guidance: [],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/oauth/status')) return jsonResponse({ providers: [] });
        if (url.includes('/api/audit-events')) return jsonResponse([]);
        if (url.includes('/api/engine/runtime-status')) return jsonResponse(runtimeMock);
        if (url.includes('/api/engine/health')) {
          return jsonResponse({
            status: 'ok',
            app_env: 'development',
            routing_policy: 'local_batch',
            local_first_class: {
              local_vlm: {
                configured: true,
                active: true,
                base_url: 'http://127.0.0.1:1234/v1',
                model: 'qwen3-1.7b',
                qa_model: 'qwen2.5-vl-3b',
                qa_enabled: true,
                cost_tier: 'local_free',
              },
              local_comfyui: {
                configured: true,
                active: true,
                base_url: 'http://127.0.0.1:8188',
                gpu_lease_enabled: false,
                gpu_broker_configured: false,
                last_ping_ok: true,
                cost_tier: 'local_free',
              },
              offline_preview: {
                available: true,
                active: false,
                cost_tier: 'local_free',
              },
            },
            cloud_engines: {
              nano_banana: {
                configured: false,
                active: false,
                model: 'gemini-nano-banana-3',
                supported_models: ['gemini-nano-banana-3'],
                cost_tier: 'cloud_metered',
              },
              gemini_video: {
                configured: false,
                active: false,
                model: 'gemini-omni-1.2-flash',
                cost_tier: 'cloud_metered',
              },
              kling_api: {
                configured: false,
                active: false,
                model: 'kling-v2-master',
                cost_tier: 'cloud_metered',
              },
              seedance_api: {
                configured: false,
                active: false,
                model: 'seedance-1.0',
                cost_tier: 'cloud_metered',
              },
              serverless: {
                image_configured: false,
                video_configured: false,
                cost_tier: 'cloud_metered',
              },
            },
            cost_transparency: {
              routing_policy: 'local_batch',
              billing_mode: 'local_free',
              active_summary: '本地算力优先',
              note: '',
            },
            runtime: runtimeMock,
          });
        }
        return jsonResponse({});
      })
    );

    const engineConfig: ComfyEngineConfig = {
      execution_engine: 'comfyui_api',
      server_url: 'http://127.0.0.1:8188',
      client_id: 'ecomflow-test',
      max_concurrent_jobs: 2,
      default_vlm_model: 'gemini-2.5-flash',
      default_image_model: 'flux-schnell',
      default_video_model: 'wan-2.1',
      default_image_size: '2K',
      default_video_duration: '5s',
      default_video_aspect: '9:16',
      workflows: [
        {
          workflow_key: 'wf_relight_main',
          name: '主图重打光',
          description: '主图流程',
          mode: 'image',
          pipeline: 'flux-relight',
          default_model: 'flux-schnell',
          steps: 20,
          cfg: 7,
          sampler_name: 'euler',
          width: 1024,
          height: 1024,
          custom_json: null,
          updated_at: '2026-12-11T00:00:00Z',
        },
      ],
    };
    const oauthConfigs: OAuthProviderConfig[] = [
      {
        provider: 'github',
        display_name: 'GitHub',
        client_id: 'gh-client',
        secret_env_var: 'GITHUB_CLIENT_SECRET',
        scopes: 'read:user',
        sync_target: '',
        sync_branch: 'main',
        sync_path: 'assets/',
        auto_sync: false,
      },
    ];
    const nodeModules: NodeModuleDefinition[] = [];
    const skills: AgentSkill[] = [];
    const memories: MemoryItem[] = [];
    const connectors: ConnectorItem[] = [];

    resetStore({
      engineConfig,
      oauthConfigs,
      nodeModules,
      skills,
      memories,
      connectors,
    });

    await act(async () => {
      root.render(<SettingsAdminView />);
    });

    const tabOrder: Array<{ id: string; title: string }> = [
      { id: 'members', title: '团队成员与权限' },
      { id: 'nodes', title: '节点模块' },
      { id: 'skills', title: '技能与插件' },
      { id: 'memory', title: '记忆与进化' },
      { id: 'engine', title: '引擎与模型' },
      { id: 'workflows', title: 'ComfyUI 工作流' },
      { id: 'oauth', title: 'OAuth 集成' },
      { id: 'connectors', title: 'MCP 与连接器' },
    ];

    for (const tab of tabOrder) {
      const mobileTabBtn = container.querySelector<HTMLButtonElement>(
        `[data-testid="settings-tab-${tab.id}"]`
      );
      expect(mobileTabBtn).toBeTruthy();
      await act(async () => {
        mobileTabBtn?.click();
      });
      expect(container.textContent).toContain(tab.title);
      expect(container.innerHTML).not.toMatch(/16A34A|DC2626/i);
    }
  });

  it('MediaReviewDialog renders checkerboard, dimensions/aspect, SHA-256, non-blocking 5-point QA, and approves/rejects', async () => {
    const postPayloads: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/media-review/task/task-main-1') && (!init?.method || init.method === 'GET')) {
          return jsonResponse({
            source_url: '/media/grinder-src.png',
            output_url: '/media/grinder-main.png',
            source_sha256: '111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000',
            output_sha256: 'ffffeeeeddddccccbbbbaaaa9999888877776666555544443333222211110000',
            is_video: false,
            can_approve: true,
            review: null,
            review_id: null,
          });
        }
        if (url.includes('/media-review/task/task-main-1') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
          postPayloads.push(body);
          return jsonResponse({
            review: {
              id: 'rev-1',
              status: body.decision,
              note: body.note ?? '',
              reviewed_by: 'user-reviewer',
              output_sha256: body.output_sha256,
              created_at: '2026-12-11T10:00:00Z',
            },
          });
        }
        return jsonResponse({});
      })
    );

    const onClose = vi.fn();
    const onReviewed = vi.fn();

    await act(async () => {
      root.render(
        <MediaReviewDialog
          target={{ skuId: 'sku-grinder-1', kind: 'task', id: 'task-main-1', label: '主图 · 影棚重打光' }}
          canReview
          onClose={onClose}
          onReviewed={onReviewed}
        />
      );
    });

    // Checkerboard frames + SHA-256 readouts
    expect(container.querySelectorAll('.ef-checkerboard').length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).toContain('11112222…0000');
    expect(container.textContent).toContain('ffffeeee…0000');

    // Trigger image load with mock naturalWidth/naturalHeight
    const imgs = Array.from(container.querySelectorAll('img'));
    expect(imgs).toHaveLength(2);
    await act(async () => {
      Object.defineProperty(imgs[0], 'naturalWidth', { value: 1000, configurable: true });
      Object.defineProperty(imgs[0], 'naturalHeight', { value: 1000, configurable: true });
      imgs[0].dispatchEvent(new Event('load'));
      Object.defineProperty(imgs[1], 'naturalWidth', { value: 900, configurable: true });
      Object.defineProperty(imgs[1], 'naturalHeight', { value: 1200, configurable: true });
      imgs[1].dispatchEvent(new Event('load'));
    });

    expect(container.textContent).toContain('1000×1000 · 1:1');
    expect(container.textContent).toContain('900×1200 · 3:4');

    // 5-point visual QA checklist (advisory / non-blocking)
    const checklistGroup = container.querySelector('[role="group"][aria-label="视觉一致性核对项"]');
    expect(checklistGroup).toBeTruthy();
    for (const itemLabel of ['轮廓', '部件', '标识', '材质', '文字']) {
      expect(checklistGroup?.textContent).toContain(itemLabel);
    }

    // Unchecking one advisory item must NOT block approval
    const contourBtn = Array.from(checklistGroup!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('轮廓')
    );
    await act(async () => {
      contourBtn?.click();
    });
    expect(contourBtn?.getAttribute('aria-pressed')).toBe('false');

    const approveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '通过审校'
    );
    expect(approveBtn).toBeTruthy();
    expect(approveBtn?.disabled).toBe(false);

    await act(async () => {
      approveBtn?.click();
    });

    expect(postPayloads[0]?.decision).toBe('APPROVED');
    expect(onReviewed).toHaveBeenCalledWith(expect.objectContaining({ status: 'APPROVED' }));

    // Also test reject with note
    const noteBox = container.querySelector('textarea') as HTMLTextAreaElement;
    const rejectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '退回'
    );
    expect(rejectBtn?.disabled).toBe(true);
    await act(async () => {
      setInputValue(noteBox, '瓶身文字需微调');
    });
    expect(rejectBtn?.disabled).toBe(false);
    await act(async () => {
      rejectBtn?.click();
    });
    expect(postPayloads[1]).toEqual(
      expect.objectContaining({ decision: 'REJECTED', note: '瓶身文字需微调' })
    );
  });

  it('ListingReleaseModal routes to smart-ops/release, switches 5 platforms, and rejects inline without window.prompt', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => {
      throw new Error('window.prompt must never be called');
    });
    let rejectedReason = '';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/commerce/listing')) {
          return jsonResponse({
            publisher_mode: 'simulated',
            requires_preparation: false,
            items: [
              {
                id: 'rel-1',
                platform: 'ozon',
                market: 'RU',
                status: 'FROZEN',
                preview_sha256: 'abc123',
                external_ref: 'OFFER-001',
                frozen: { sku: 'GR-36' },
                created_at: '2026-12-11T10:00:00Z',
              },
            ],
          });
        }
        if (url.includes('/api/commerce/listing/rel-1/reject') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body || '{}')) as { reason?: string };
          rejectedReason = body.reason ?? '';
          return jsonResponse({
            id: 'rel-1',
            platform: 'ozon',
            market: 'RU',
            status: 'REJECTED',
            preview_sha256: 'abc123',
            rejection_reason: rejectedReason,
          });
        }
        return jsonResponse({});
      })
    );

    const setActiveView = vi.fn();
    const setSmartOpsTab = vi.fn();
    const onClose = vi.fn();
    resetStore({ setActiveView, setSmartOpsTab });

    await act(async () => {
      root.render(<ListingReleaseModal initialSkuId="sku-grinder-1" onClose={onClose} />);
    });

    // 5-platform switcher
    for (const pid of ['ozon', 'amazon', 'tiktok', 'shopee', 'temu']) {
      expect(container.querySelector(`[data-testid="listing-platform-${pid}"]`)).toBeTruthy();
    }
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="listing-platform-amazon"]')?.click();
    });
    expect(container.textContent).toContain('Amazon 草案与预检转交');

    // Inline reject flow without window.prompt
    const rejectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '拒绝'
    );
    expect(rejectBtn).toBeTruthy();
    await act(async () => {
      rejectBtn?.click();
    });

    const reasonInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="拒绝或驳回原因"]'
    );
    expect(reasonInput).toBeTruthy();
    await act(async () => {
      setInputValue(reasonInput!, '主图尺寸不符合 3:4');
    });
    const confirmRejectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '确认拒绝'
    );
    await act(async () => {
      confirmRejectBtn?.click();
    });

    expect(rejectedReason).toBe('主图尺寸不符合 3:4');
    expect(promptSpy).not.toHaveBeenCalled();

    // Open full release workbench -> routes to 'smart-ops' + 'release' (NOT 'commerce')
    const fullWorkbenchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('完整上架台')
    );
    await act(async () => {
      fullWorkbenchBtn?.click();
    });
    expect(setSmartOpsTab).toHaveBeenCalledWith('release');
    expect(setActiveView).toHaveBeenCalledWith('smart-ops');
    expect(setActiveView).not.toHaveBeenCalledWith('commerce');
    expect(onClose).toHaveBeenCalled();
  });

  it('GlobalCopilotDrawer dynamically renders SLASH_SKILLS.length (28) skills without hardcoded 24', async () => {
    expect(SLASH_SKILLS.length).toBe(28);
    resetStore({ isCopilotOpen: true });

    await act(async () => {
      root.render(<GlobalCopilotDrawer />);
    });

    expect(container.textContent).toContain(`${SLASH_SKILLS.length} 项融合技能`);
    expect(container.textContent).not.toContain('24 项融合技能');
  });

  it('CollaborationDrawer renders without InfoTip and uses responsive width', async () => {
    resetStore({
      isCollabDrawerOpen: true,
      onlinePresence: [
        {
          client_id: 'c-1',
          user_id: 'user-admin',
          name: '管理员',
          role: 'admin',
          active_view: 'batch',
        } as never,
      ],
      comments: [],
      activityLog: [],
    });

    await act(async () => {
      root.render(<CollaborationDrawer />);
    });

    const aside = container.querySelector('aside[aria-label="团队协作"]');
    expect(aside).toBeTruthy();
    expect(aside?.className).toContain('w-full');
    expect(aside?.className).toContain('sm:w-[360px]');
    expect(aside?.innerHTML).not.toContain('InfoTip');
    expect(aside?.querySelector('[data-testid="info-tip"]')).toBeNull();
    expect(aside?.innerHTML).not.toMatch(/16A34A|DC2626/i);
  });

  it('CommandPaletteModal searches all 10 canonical views and synchronizes theme toggle', async () => {
    const setActiveView = vi.fn();
    const onToggleTheme = vi.fn();
    const onClose = vi.fn();
    resetStore({ setActiveView });

    await act(async () => {
      root.render(
        <CommandPaletteModal open onClose={onClose} onToggleTheme={onToggleTheme} />
      );
    });

    const expectedViews = [
      '首页',
      '智能运营',
      '批量任务',
      '品牌套件',
      '工作流',
      '图像精修',
      '视频导演',
      '应用市场',
      '调研与数据',
      '设置管理',
    ];
    for (const label of expectedViews) {
      expect(container.textContent).toContain(label);
    }

    const searchInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, '设置管理');
    });
    const settingsCmd = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('设置管理')
    );
    await act(async () => {
      settingsCmd?.click();
    });
    expect(setActiveView).toHaveBeenCalledWith('settings');

    // Re-render without onToggleTheme prop to verify fallback event & data-theme sync
    document.documentElement.dataset.theme = 'light';
    const themeEvents: string[] = [];
    const listener = (e: Event) => {
      themeEvents.push((e as CustomEvent<{ theme?: string }>).detail?.theme ?? '');
    };
    window.addEventListener('ef:toggle-theme', listener);

    await act(async () => {
      root.render(<CommandPaletteModal open onClose={onClose} />);
    });
    const searchInput2 = container.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput2, '切换浅色');
    });
    const themeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('切换浅色 / 深色主题')
    );
    await act(async () => {
      themeBtn?.click();
    });

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(themeEvents).toEqual(['dark']);
    window.removeEventListener('ef:toggle-theme', listener);
  });
});
