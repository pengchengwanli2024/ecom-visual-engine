// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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
import { AuthAccountModal } from './AuthAccountModal';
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
let root: Root;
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
    assets: [],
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
  if (!globalThis.requestAnimationFrame) {
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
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

describe('Gate 2 Challenger Shard 1 Empirical Probes', () => {
  it('Probe 1a: MatrixBoardView ZIP batch export handles partial 200+409 and row-level ZIP trigger', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/engine/runtime-status')) {
        return jsonResponse({ routing_policy: 'local_batch' });
      }
      if (url.includes('/api/skus/sku-1/export')) {
        return new Response(new Blob(['PK\x03\x04zip1']), { status: 200 });
      }
      if (url.includes('/api/skus/sku-2/export')) {
        return jsonResponse({ detail: '仍有 1 张未审校素材' }, 409);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const setNotice = vi.fn();
    resetStore({
      skus: [
        makeSku({ id: 'sku-1', sku_code: 'SKU-01', product_name: '产品一' }),
        makeSku({ id: 'sku-2', sku_code: 'SKU-02', product_name: '产品二' }),
      ],
      tasks: [],
      setNotice,
    });

    await act(async () => {
      root.render(<MatrixBoardView embedded />);
    });

    // Select both SKUs
    const cb1 = container.querySelector<HTMLInputElement>(
      'input[aria-label="选择 SKU-01 用于批量操作"]'
    );
    expect(cb1).toBeTruthy();
    await act(async () => {
      cb1?.click();
    });
    const cb2 = container.querySelector<HTMLInputElement>(
      'input[aria-label="选择 SKU-02 用于批量操作"]'
    );
    expect(cb2).toBeTruthy();
    await act(async () => {
      cb2?.click();
    });
    expect(cb1?.checked).toBe(true);
    expect(cb2?.checked).toBe(true);

    const zipTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="ZIP 交付与清单导出"]'
    );
    expect(zipTrigger).toBeTruthy();
    await act(async () => {
      zipTrigger?.click();
    });

    const batchExportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('导出已选 ZIP')
    );
    expect(batchExportBtn?.textContent).toContain('导出已选 ZIP (2)');

    await act(async () => {
      batchExportBtn?.click();
    });

    expect(setNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text: expect.stringContaining('已导出 1/2 个 SKU；其余受阻：仍有 1 张未审校素材'),
      })
    );

    // Row-level quick export for SKU-01
    const rowZipBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="导出 SKU-01 ZIP"]'
    );
    await act(async () => {
      rowZipBtn?.click();
    });
    expect(setNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'info',
        text: expect.stringContaining('已导出 SKU-01 正式交付 ZIP'),
      })
    );
  });

  it('Probe 1b (BUG CHECK): AssetLibraryView cutout filter and missing tags resilience', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({})));
    resetStore({
      assetHubTab: 'library',
      assets: [
        makeAsset({ id: 'a1', asset_type: 'cutout', label: '抠图资产', url: '/media/c1.png', tags: ['cutout'] }),
        makeAsset({ id: 'a2', asset_type: 'generated', label: '去背图', url: '/media/g1.png', tags: ['remove_bg'] }),
        makeAsset({ id: 'a3', asset_type: 'source', label: '带cutout路径图', url: '/media/item-cutout.png', tags: ['source'] }),
        // Missing tags field at runtime (e.g. partial backend/mock payload)
        makeAsset({ id: 'a4', asset_type: 'source', label: '无标签原图', url: '/media/plain.png', tags: undefined as unknown as string[] }),
      ],
    });

    await act(async () => {
      root.render(<AssetLibraryView />);
    });

    const cutoutTab = Array.from(container.querySelectorAll('[role="tab"]')).find(
      (el) => el.textContent?.trim() === '抠图'
    ) as HTMLButtonElement | undefined;
    expect(cutoutTab).toBeTruthy();

    await act(async () => {
      cutoutTab?.click();
    });

    expect(container.textContent).toContain('抠图资产');
    expect(container.textContent).toContain('去背图');
    expect(container.textContent).toContain('带cutout路径图');
    expect(container.textContent).not.toContain('无标签原图');
  });

  it('Probe 1c: MarketplaceView PATCH 500 rollback, offline catalog hydration, and launch fallback', async () => {
    const firstItem = MARKETPLACE_CATALOG[0];
    const secondItem = MARKETPLACE_CATALOG[1];

    let patchCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/marketplace/items')) {
        return jsonResponse({ detail: 'backend unreachable' }, 503);
      }
      if (url.includes(`/api/marketplace/items/${firstItem.id}`) && init?.method === 'PATCH') {
        patchCalls += 1;
        return jsonResponse({ detail: 'internal error' }, 500);
      }
      if (url.includes(`/api/marketplace/items/${secondItem.id}/launch`) && init?.method === 'POST') {
        // Non-canonical view returned by backend + offline fallback test
        return jsonResponse({
          launch_target: { view: 'nonexistent-legacy-view' },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const setNotice = vi.fn();
    const openWorkspaceTab = vi.fn();
    resetStore({ setNotice, openWorkspaceTab });

    await act(async () => {
      root.render(<MarketplaceView />);
    });

    // Offline hydration retains all 24 catalog items
    expect(container.querySelectorAll('[data-testid^="marketplace-card-"]').length).toBe(24);

    // Toggle firstItem -> PATCH 500 -> rolls back switch aria-checked and shows error notice
    const toggleBtn = container.querySelector<HTMLButtonElement>(
      `[data-testid="marketplace-toggle-${firstItem.id}"]`
    );
    expect(toggleBtn?.getAttribute('aria-checked')).toBe(String(firstItem.enabled));

    await act(async () => {
      toggleBtn?.click();
    });

    expect(patchCalls).toBe(1);
    expect(toggleBtn?.getAttribute('aria-checked')).toBe(String(firstItem.enabled));
    expect(setNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text: expect.stringContaining('保存失败，已回滚'),
      })
    );

    // Launch item whose backend returned non-canonical view -> falls back to item.launch_target
    const launchBtn = container.querySelector<HTMLButtonElement>(
      `[data-testid="marketplace-launch-btn-${secondItem.id}"]`
    );
    await act(async () => {
      launchBtn?.click();
    });
    expect(openWorkspaceTab).toHaveBeenCalled();
  });

  it('Probe 1c-race: MarketplaceView concurrent PATCH rollback must not clobber another item success', async () => {
    const itemA = MARKETPLACE_CATALOG[0];
    const itemB = MARKETPLACE_CATALOG[1];

    let resolveA!: (res: Response) => void;
    let resolveB!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/marketplace/items')) {
          return Promise.resolve(jsonResponse({ items: MARKETPLACE_CATALOG, total: 24 }));
        }
        if (url.includes(`/api/marketplace/items/${itemA.id}`) && init?.method === 'PATCH') {
          return new Promise<Response>((r) => {
            resolveA = r;
          });
        }
        if (url.includes(`/api/marketplace/items/${itemB.id}`) && init?.method === 'PATCH') {
          return new Promise<Response>((r) => {
            resolveB = r;
          });
        }
        return Promise.resolve(jsonResponse({}));
      })
    );

    resetStore();
    await act(async () => {
      root.render(<MarketplaceView />);
    });

    const toggleA = container.querySelector<HTMLButtonElement>(
      `[data-testid="marketplace-toggle-${itemA.id}"]`
    )!;
    const toggleB = container.querySelector<HTMLButtonElement>(
      `[data-testid="marketplace-toggle-${itemB.id}"]`
    )!;

    await act(async () => {
      toggleA.click();
    });
    await act(async () => {
      toggleB.click();
    });

    // Item B succeeds first, then Item A fails 500
    await act(async () => {
      resolveB(jsonResponse({ ...itemB, enabled: !itemB.enabled }));
    });
    await act(async () => {
      resolveA(jsonResponse({ detail: 'fail A' }, 500));
    });

    // Item A should revert to original, while Item B MUST keep its committed toggled state!
    expect(toggleA.getAttribute('aria-checked')).toBe(String(itemA.enabled));
    expect(toggleB.getAttribute('aria-checked')).toBe(String(!itemB.enabled));
  });

  it('Probe 1d: SettingsAdminView RBAC non-admin read-only gating across all 8 tabs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/oauth/status')) return jsonResponse({ providers: [] });
        return jsonResponse({ detail: 'offline' }, 503);
      })
    );
    const viewerUser: WorkspaceUser = {
      id: 'user-viewer',
      email: 'viewer@ecomflow.test',
      name: '访客',
      role: 'viewer',
      title: '访客',
      avatar_color: '#6B7280',
      status: 'active',
      created_at: '2026-12-01T00:00:00Z',
    };
    const engineConfig: ComfyEngineConfig = {
      execution_engine: 'comfyui_api',
      server_url: 'http://127.0.0.1:8188',
      client_id: 'ef',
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
          description: '主图',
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
        client_id: 'gh',
        secret_env_var: 'GITHUB_CLIENT_SECRET',
        scopes: 'read:user',
        sync_target: '',
        sync_branch: 'main',
        sync_path: 'assets/',
        auto_sync: false,
      },
    ];
    const connectors: ConnectorItem[] = [
      {
        id: 'conn-1',
        name: 'Test MCP',
        type: 'mcp',
        provider: 'mcp_http',
        description: 'desc',
        endpoint_url: 'https://mcp.example.com',
        transport: 'streamable-http',
        enabled: true,
        status: 'connected',
        updated_at: '2026-12-11T00:00:00Z',
      },
    ];
    const nodeModules: NodeModuleDefinition[] = [];
    const skills: AgentSkill[] = [];
    const memories: MemoryItem[] = [
      {
        id: 'mem-1',
        tier: 'semantic',
        scope: 'global',
        scope_label: '全局',
        title: '规则一',
        content: '纯白底',
        confidence: 0.9,
        pinned: false,
        source: 'user',
        created_at: '2026-12-11T00:00:00Z',
        updated_at: '2026-12-11T00:00:00Z',
      },
    ];

    resetStore({
      currentUser: viewerUser,
      engineConfig,
      oauthConfigs,
      connectors,
      nodeModules,
      skills,
      memories,
    });

    await act(async () => {
      root.render(<SettingsAdminView />);
    });

    const tabs = ['members', 'nodes', 'skills', 'memory', 'engine', 'workflows', 'oauth', 'connectors'] as const;
    for (const tabId of tabs) {
      const btn = container.querySelector<HTMLButtonElement>(`[data-testid="settings-tab-${tabId}"]`);
      await act(async () => {
        btn?.click();
      });
      const badge = container.querySelector('[data-testid="settings-readonly-badge"]');
      expect(badge).toBeTruthy();

      if (tabId === 'members') {
        expect(container.textContent).not.toContain('添加成员');
        expect(container.textContent).not.toContain('审计日志');
      }
      if (tabId === 'nodes') {
        const newModBtn = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('新建模块')
        );
        expect(newModBtn?.disabled).toBe(true);
      }
      if (tabId === 'skills') {
        const newSkillBtn = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('新建技能')
        );
        expect(newSkillBtn?.disabled).toBe(true);
      }
      if (tabId === 'memory') {
        const writeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.trim() === '写入'
        );
        expect(writeBtn?.disabled).toBe(true);
      }
      if (tabId === 'engine') {
        const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('保存配置')
        );
        expect(saveBtn?.disabled).toBe(true);
      }
      if (tabId === 'workflows') {
        const saveWfBtn = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('保存模板')
        );
        expect(saveWfBtn?.disabled).toBe(true);
      }
      if (tabId === 'oauth') {
        const saveOauthBtn = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('保存配置')
        );
        expect(saveOauthBtn?.disabled).toBe(true);
      }
      if (tabId === 'connectors') {
        const addConnBtn = Array.from(container.querySelectorAll('button')).find((b) =>
          b.textContent?.trim() === '接入'
        );
        expect(addConnBtn?.disabled).toBe(true);
      }
    }
  });

  it('Probe 2a: MediaReviewDialog enforces can_approve === false guard and handles video metadata + load error retry', async () => {
    let inspectCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        inspectCalls += 1;
        return jsonResponse({
          source_url: '/media/src.png',
          output_url: '/media/out.mp4',
          source_sha256: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff66667777888899990000',
          output_sha256: '0000999988887777666655554444333322221111ffffffeeeeddddccccbbbbaaaa',
          is_video: true,
          can_approve: false,
          review: null,
          review_id: null,
        });
      })
    );

    await act(async () => {
      root.render(
        <MediaReviewDialog
          target={{ skuId: 'sku-1', kind: 'task', id: 'task-v1', label: '视频 1' }}
          canReview
          onClose={vi.fn()}
          onReviewed={vi.fn()}
        />
      );
    });

    // can_approve === false hides approve button and shows collaborator prompt
    expect(container.textContent).toContain('请由另一位成员通过这份素材的审校。');
    expect(
      Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === '通过审校')
    ).toBeUndefined();

    // Video loadedmetadata sets dimensions immediately
    const vid = container.querySelector('video') as HTMLVideoElement;
    expect(vid).toBeTruthy();
    await act(async () => {
      Object.defineProperty(vid, 'videoWidth', { value: 1080, configurable: true });
      Object.defineProperty(vid, 'videoHeight', { value: 1920, configurable: true });
      vid.dispatchEvent(new Event('loadedmetadata'));
    });
    expect(container.textContent).toContain('1080×1920 · 9:16');

    // Trigger video error -> error alert + retry re-inspects
    await act(async () => {
      vid.dispatchEvent(new Event('error'));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('无法读取本次核对的素材');
    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('重新读取素材')
    );
    await act(async () => {
      retryBtn?.click();
    });
    expect(inspectCalls).toBe(2);
  });

  it('Probe 2b: ListingReleaseModal inline reject cancel & whitespace guard', async () => {
    const rejectCalls: string[] = [];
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
                frozen: {},
                created_at: '2026-12-11T10:00:00Z',
              },
            ],
          });
        }
        if (url.includes('/reject') && init?.method === 'POST') {
          rejectCalls.push(String(init.body));
          return jsonResponse({});
        }
        return jsonResponse({});
      })
    );

    resetStore();
    await act(async () => {
      root.render(<ListingReleaseModal initialSkuId="sku-grinder-1" onClose={vi.fn()} />);
    });

    const rejectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '拒绝'
    );
    await act(async () => {
      rejectBtn?.click();
    });

    const reasonInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="拒绝或驳回原因"]'
    )!;
    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '确认拒绝'
    )!;

    // Whitespace-only must keep confirm disabled
    await act(async () => {
      setInputValue(reasonInput, '   ');
    });
    expect(confirmBtn.disabled).toBe(true);

    // Cancel closes inline reject region without POST
    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '取消'
    )!;
    await act(async () => {
      cancelBtn.click();
    });
    expect(container.querySelector('input[aria-label="拒绝或驳回原因"]')).toBeNull();
    expect(rejectCalls).toHaveLength(0);
  });

  it('Probe 2c: GlobalCopilotDrawer handles /api/copilot/chat 500 error fallback with directExecute & navigation actions', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ detail: 'LLM key missing' }, 500))
    );

    const setActiveView = vi.fn();
    resetStore({ isCopilotOpen: true, setActiveView });

    await act(async () => {
      root.render(<GlobalCopilotDrawer />);
    });

    expect(SLASH_SKILLS.length).toBe(28);
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(textarea, '/split-layers 拆分图层');
    });
    const sendBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="发送消息给 AI 副驾驶"]'
    )!;
    await act(async () => {
      sendBtn.click();
    });

    expect(container.textContent).toContain('本地快捷降级');
    expect(container.textContent).toContain('本地执行：拆分前后景图层');
    expect(container.textContent).toContain('打开智能运营');

    const smartOpsAction = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('打开智能运营')
    );
    await act(async () => {
      smartOpsAction?.click();
    });
    expect(setActiveView).toHaveBeenCalledWith('smart-ops');
  });

  it('Probe 2d (BUG CHECK): CommandPaletteModal keyboard Enter must execute the visually highlighted item, not unsorted filtered[activeIndex]', async () => {
    const setActiveView = vi.fn();
    const setNewSkuModalOpen = vi.fn();
    const onToggleTheme = vi.fn();
    const onClose = vi.fn();
    resetStore({ setActiveView, setNewSkuModalOpen });

    await act(async () => {
      root.render(
        <CommandPaletteModal open onClose={onClose} onToggleTheme={onToggleTheme} />
      );
    });

    // On initial open (activeIndex = 0), the first visually rendered/highlighted item is "新建 SKU"
    const buttons = Array.from(container.querySelectorAll('button'));
    const highlightedText = buttons.find((b) =>
      b.className.split(/\s+/).includes('bg-[var(--ef-surface-subtle)]')
    )?.textContent;
    expect(highlightedText).toContain('新建 SKU');

    // Pressing Enter must run "新建 SKU" (setNewSkuModalOpen(true)), NOT "首页" (setActiveView('home'))
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(setNewSkuModalOpen).toHaveBeenCalledWith(true);
    expect(setActiveView).not.toHaveBeenCalledWith('home');
  });

  it('Probe 1d-partial-health (BUG CHECK): SettingsAdminView engine tab must not crash on partial /api/engine/health payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/engine/health')) return jsonResponse({});
        if (url.includes('/api/engine/runtime-status')) return jsonResponse({});
        return jsonResponse({});
      })
    );
    resetStore({ engineDrawerTab: 'engine' });

    await act(async () => {
      root.render(<SettingsAdminView />);
    });

    expect(container.textContent).toContain('引擎与模型');
  });

  it('Probe 2e (BUG CHECK): AuthAccountModal closes on window Escape keydown when authenticated and focus is outside dialog', async () => {
    const setAuthModalOpen = vi.fn();
    const fetchAuthMe = vi.fn(async () => {});
    resetStore({
      isAuthModalOpen: true,
      authReady: true,
      adminClaimed: true,
      setAuthModalOpen,
      fetchAuthMe,
    });

    const outsideBtn = document.createElement('button');
    document.body.appendChild(outsideBtn);
    outsideBtn.focus();

    try {
      await act(async () => {
        root.render(<AuthAccountModal />);
      });

      expect(document.activeElement).toBe(outsideBtn);

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });

      expect(setAuthModalOpen).toHaveBeenCalledWith(false);
    } finally {
      outsideBtn.remove();
    }
  });
});
