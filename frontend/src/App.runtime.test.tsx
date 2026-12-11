// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import {
  createDefaultAgentConfig,
  createDefaultEngineConfig,
} from './constants/models';
import {
  createDefaultLocalePresets,
  getCopyStyleConfig,
} from './constants/localization';
import { useWorkbenchStore } from './store/useWorkbenchStore';
import type {
  RenderTask,
  WorkbenchStatePayload,
  WorkspaceUser,
} from './types/workbench';

vi.mock('konva', () => ({
  default: {
    Filters: { Brighten: vi.fn(), Contrast: vi.fn(), HSL: vi.fn() },
  },
}));
vi.mock('react-konva', () => ({
  Stage: 'div',
  Layer: 'div',
  Group: 'div',
  Image: 'div',
  Line: 'div',
  Rect: 'div',
  Text: 'div',
  Circle: 'div',
  Star: 'div',
  Transformer: 'div',
}));

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fixture(): WorkbenchStatePayload {
  const now = new Date().toISOString();
  const style = getCopyStyleConfig('luxury_minimal');
  const task = (
    slot: number,
    taskType: 'main' | 'scene' | 'detail' | 'video',
    status: 'COMPLETED' | 'RENDERING' | 'QA_CHECK' | 'FAILED' | 'PAUSED_FOR_APPROVAL',
    score: number | null
  ): RenderTask => ({
    id: `task-runtime-${slot}`,
    sku_id: 'sku-runtime',
    node_id: `render-runtime-${slot}`,
    slot_index: slot,
    task_type: taskType,
    title:
      taskType === 'main'
        ? '高点击主图'
        : taskType === 'video'
        ? `展示视频 ${slot - 7}`
        : `${taskType === 'scene' ? '场景' : '细节'} ${slot}`,
    workflow_key: (
      taskType === 'main'
        ? 'wf_relight_main'
        : taskType === 'video'
        ? 'wf_i2v_video'
        : taskType === 'detail'
        ? 'wf_macro_detail'
        : 'wf_scene_style'
    ) as RenderTask['workflow_key'],
    prompt_payload: {
      positive_prompt: 'clean product',
      safe_area: 'left' as const,
      overlay_copy_title: '稳定加载',
      overlay_copy_sub: '交互完整',
      seed: 42100 + slot,
    },
    status,
    retry_count: status === 'FAILED' ? 1 : 0,
    qa_score: score,
    qa_feedback: status === 'FAILED' ? '产品边缘几何偏移' : '通过',
    image_check: status === 'COMPLETED' && taskType === 'scene'
      ? { status: 'PASSED', method: 'vision', identity: 'same' }
      : null,
    output_url:
      status === 'RENDERING' || status === 'PAUSED_FOR_APPROVAL'
        ? null
        : '/media/runtime.png',
    updated_at: now,
  });
  return {
    brands: [
      {
        id: 'brand-runtime',
        name: '运行时品牌',
        color_palette: {
          primary: '#16181D',
          accent: '#E5A93C',
          bg: '#EAE4DC',
          text: '#F8FAFC',
        },
        lighting_style: 'soft studio light',
        camera_lens: '50mm',
        negative_prompts: 'text, watermark',
        moodboard_urls: [],
        updated_at: now,
      },
    ],
    skus: [
      {
        id: 'sku-runtime',
        sku_code: 'RUNTIME-01',
        brand_id: 'brand-runtime',
        product_name: '运行态测试商品',
        selling_points: ['稳定加载', '交互完整'],
        source_images: ['/media/runtime.png'],
        cutout_image_url: '/media/runtime.png',
        competitor_images: [],
        competitor_layout_analysis: '',
        marketplace_profile: 'general',
        claim_evidence: [],
        delivery_checks: [],
        target_lang: 'zh',
        copy_style: style.key,
        production_mode: 'image_and_video',
        localized_copy: {},
        logo_urls: [],
        extra_videos: [],
        canvas_json: {
          nodes: [
            {
              id: 'source-runtime',
              type: 'sourceNode',
              position: { x: 40, y: 120 },
              data: { skuId: 'sku-runtime', label: '货源与竞品输入' },
            },
            {
              id: 'brand-runtime-node',
              type: 'brandNode',
              position: { x: 40, y: 420 },
              data: { skuId: 'sku-runtime', label: '品牌基因约束' },
            },
            {
              id: 'planner-runtime',
              type: 'plannerNode',
              position: { x: 420, y: 240 },
              data: { skuId: 'sku-runtime', label: 'VLM 视觉与多语文案大脑' },
            },
            {
              id: 'render-runtime-node',
              type: 'renderNode',
              position: { x: 760, y: 240 },
              data: {
                skuId: 'sku-runtime',
                taskId: 'task-runtime-0',
                label: '高点击主图',
              },
            },
            {
              id: 'code-runtime-node',
              type: 'codeNode',
              position: { x: 760, y: 560 },
              data: {
                skuId: 'sku-runtime',
                label: '变量映射测试',
                codeBody: 'return { title: input.planned_title };',
                variableBindings: [
                  {
                    id: 'binding-runtime',
                    key: 'planned_title',
                    sourceNodeId: 'planner-runtime',
                    path: 'tasks[0].title',
                    required: true,
                  },
                ],
              },
            },
          ],
          edges: [
            {
              id: 'edge-source-planner',
              source: 'source-runtime',
              target: 'planner-runtime',
              sourceHandle: 'image-out',
              targetHandle: 'image-in',
            },
            {
              id: 'edge-brand-planner',
              source: 'brand-runtime-node',
              target: 'planner-runtime',
              sourceHandle: 'brand-out',
              targetHandle: 'brand-in',
            },
            {
              id: 'edge-planner-render',
              source: 'planner-runtime',
              target: 'render-runtime-node',
              sourceHandle: 'plan-out',
              targetHandle: 'plan-in',
            },
            {
              id: 'edge-planner-code',
              source: 'planner-runtime',
              target: 'code-runtime-node',
              sourceHandle: 'plan-out',
              targetHandle: 'data-in',
            },
          ],
        },
        canvas_revision: 1,
        workflow_version: 0,
        workflow_published_at: null,
        workflow_has_unpublished_changes: true,
        status: 'COMPLETED',
        created_at: now,
      },
    ],
    tasks: [
      {
        ...task(0, 'main', 'COMPLETED', null),
        image_check: { status: 'PREVIEW', method: 'pixel' },
      },
      task(1, 'scene', 'COMPLETED', 8.2),
      task(2, 'scene', 'QA_CHECK', 7.6),
      task(3, 'scene', 'FAILED', 6.8),
      task(4, 'scene', 'COMPLETED', 7.7),
      task(5, 'detail', 'COMPLETED', 8.4),
      task(6, 'detail', 'RENDERING', null),
      task(7, 'detail', 'COMPLETED', 8.1),
      task(8, 'video', 'PAUSED_FOR_APPROVAL', null),
      task(9, 'video', 'PAUSED_FOR_APPROVAL', null),
    ],
    templates: [],
    assets: [],
    queue: { activeJobs: 0, queuedJobs: 0, maxJobs: 2 },
    engineConfig: createDefaultEngineConfig(),
    agentConfig: createDefaultAgentConfig(),
    connectors: [],
    oauthConfigs: [],
    researchReports: [],
    localePresets: createDefaultLocalePresets(),
    nodeModules: [],
    users: [],
    onlinePresence: [],
    comments: [],
    activityLog: [],
    adminClaimed: false,
    skills: [],
    memories: [],
    evolutionProposals: [],
    evolutionHistory: [],
    currentWorkspaceId: 'workspace-runtime',
    workspaces: [
      {
        id: 'workspace-runtime',
        name: '运行时工作区',
        slug: 'runtime',
        role: 'admin',
      },
    ],
  };
}

class MockEventSource {
  static instances: MockEventSource[] = [];
  listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  onerror: ((event: Event) => void) | null = null;

  constructor(public url: string) {
    MockEventSource.instances.push(this);
    queueMicrotask(() => this.emit('connected', { ok: true }));
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent(type, { data: JSON.stringify(data) }));
    }
  }

  close() {}
}

describe('workbench runtime', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let pauseWorker: boolean;
  let runControlStatus: 'RUNNING' | 'COMPLETED' | 'CANCELLED';
  let aiPatchActions: string[];
  let lastStartWorkflowBody: Record<string, unknown> | null;
  let authAdminClaimed: boolean;
  let authAdminClaimAllowed: boolean;
  let authProbeDelayMs: number;
  let authUser: WorkspaceUser | null;
  let lastPasswordChange:
    | { headers: Headers; body: Record<string, string> }
    | null;

  beforeEach(() => {
    pauseWorker = false;
    runControlStatus = 'COMPLETED';
    aiPatchActions = [];
    lastStartWorkflowBody = null;
    authAdminClaimed = false;
    authAdminClaimAllowed = true;
    authProbeDelayMs = 0;
    authUser = null;
    lastPasswordChange = null;
    localStorage.clear();
    useWorkbenchStore.setState({
      activeView: 'home',
      workspaceSubTab: 'batch',
      smartOpsTab: 'ops',
      videoDirectorTab: 'script',
      commerceReleaseTarget: null,
      isAuthModalOpen: false,
      isNewSkuModalOpen: false,
      isListingModalOpen: false,
      isCopilotOpen: false,
      notice: null,
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      }))
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/ai-patches')) {
          if (init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as {
              node_id: string;
              patch_id: string;
              action: 'APPLIED' | 'REVERTED';
              before: Record<string, unknown>;
              after: Record<string, unknown>;
            };
            aiPatchActions.push(body.action);
            return jsonResponse(
              {
                id: `event-${body.action.toLowerCase()}`,
                sku_id: 'sku-runtime',
                node_id: body.node_id,
                patch_id: body.patch_id,
                action: body.action,
                source_type: 'node',
                before: body.before,
                after: body.after,
                actor_id: 'user-runtime',
                created_at: new Date().toISOString(),
                reused: false,
              },
              201
            );
          }
          return jsonResponse([]);
        }
        if (url.includes('/api/commerce/listing')) {
          if (url.endsWith('/freeze') && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as {
              platform: string;
              store_ref: string;
              market: string;
              draft: Record<string, unknown>;
              idempotency_key: string;
              note: string;
            };
            return jsonResponse({
              id: 'release-runtime',
              workspace_id: 'workspace-runtime',
              platform: body.platform,
              store_ref: body.store_ref,
              market: body.market,
              status: 'FROZEN',
              frozen: body.draft,
              preview_sha256: 'a'.repeat(64),
              freeze_key: body.idempotency_key,
              created_by: 'user-runtime',
              note: body.note,
              attempts: 0,
              approved_by: null,
              approved_at: null,
              approval_expires_at: null,
              rejection_reason: '',
              external_ref: '',
              result: {},
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              external_submission: false,
              marketplace_writes: false,
            });
          }
          return jsonResponse({
            items: [],
            count: 0,
            publisher_mode: 'simulated',
            external_execution_allowed: false,
          });
        }
        if (url.includes('/api/commerce/collection-jobs')) {
          if (init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as {
              platform: string;
              store_ref: string;
              kind: 'sales' | 'inventory';
              idempotency_key: string;
            };
            return jsonResponse({
              id: 'collection-runtime',
              workspace_id: 'workspace-runtime',
              platform: body.platform,
              store_ref: body.store_ref,
              kind: body.kind,
              status: 'QUEUED',
              idempotency_key: body.idempotency_key,
              requested_by: 'user-runtime',
              attempts: 0,
              max_attempts: 2,
              cancel_requested_at: null,
              lease_expires_at: null,
              heartbeat_at: null,
              error_code: '',
              progress: { percent: 0, stage: 'queued' },
              result: {},
              retry_of: null,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              automatic_retry: false,
              marketplace_writes: false,
              enqueued: true,
            });
          }
          return jsonResponse({
            items: [],
            count: 0,
            gateway_configured: true,
            authorized_stores: [{ platform: 'ozon', store_ref: 'primary-store' }],
            automatic_retry: false,
          });
        }
        if (url.includes('/api/commerce/overview')) {
          return jsonResponse({
            status: 'HOLD',
            missing: ['sales_snapshot', 'inventory_snapshot'],
            stale: false,
            marketplace_writes: false,
            review_required: true,
            data_source: 'authorized_store_snapshots',
            collection_jobs: [],
          });
        }
        if (url.includes('/api/commerce/unit-economics')) {
          return jsonResponse({
            model: 'explicit_unit_contribution',
            status: 'CALCULATED',
            data_source: 'caller_input',
            review_required: true,
            marketplace_writes: false,
            missing: [],
            currency: 'EUR',
            price: 29.9,
            total_cost: 21.18,
            contribution: 8.72,
            contribution_rate: 0.291639,
            assumptions: ['所有金额使用调用方声明的币种，不做汇率换算。'],
          });
        }
        if (url.includes('/api/auth/change-password')) {
          lastPasswordChange = {
            headers: new Headers(init?.headers),
            body: JSON.parse(String(init?.body)) as Record<string, string>,
          };
          return jsonResponse({
            ok: true,
            token: 'replacement-token',
            user: authUser,
          });
        }
        if (url.includes('/api/marketplace/items')) {
          return jsonResponse({
            items: [],
            counts: { total: 24, enabled: 24, by_source: { lovart: 7, tapnow: 5, libtv: 6, ecommerce: 6 } },
          });
        }
        if (url.includes('/api/state')) return jsonResponse(fixture());
        if (url.endsWith('/artifacts')) return jsonResponse([]);
        if (url.includes('/api/auth/me')) {
          if (authProbeDelayMs > 0) {
            await new Promise((resolve) =>
              setTimeout(resolve, authProbeDelayMs)
            );
          }
          return jsonResponse({
            user: authUser,
            adminClaimed: authAdminClaimed,
            adminClaimAllowed: authAdminClaimAllowed,
            workspaces: authUser ? fixture().workspaces : [],
            currentWorkspaceId: authUser ? fixture().currentWorkspaceId : null,
          });
        }
        if (url.endsWith('/brand')) return jsonResponse(fixture().skus[0]);
        if (url.includes('/api/nodes/chat')) {
          const body = init?.body
            ? (JSON.parse(String(init.body)) as { nodeType?: string })
            : {};
          return jsonResponse({
            reply:
              body.nodeType === 'codeNode'
                ? '已生成代码节点补丁'
                : '已生成节点补丁',
            summary: 'AI 提议修改 1 个字段',
            task_patch: null,
            node_data_patch:
              body.nodeType === 'codeNode'
                ? { codeBody: 'return { ai: true };' }
                : { promptText: 'AI adjusted prompt' },
            source: 'local',
          });
        }
        if (url.includes('/api/nodes/execute')) {
          const body = init?.body
            ? JSON.parse(String(init.body)) as { nodeType?: string }
            : {};
          const current = fixture();
          const nodeType = body.nodeType;
          const output =
            nodeType === 'plannerNode'
              ? {
                  contract_version: 1,
                  port_kind: 'plan',
                  tasks: current.tasks.map((task) => ({
                    task_id: task.id,
                    node_id: task.node_id,
                    task_type: task.task_type,
                    title: task.title,
                    prompt_payload: task.prompt_payload,
                  })),
                }
              : nodeType === 'sourceNode'
              ? {
                  contract_version: 1,
                  port_kind: 'image',
                  source_images: ['/media/runtime.png'],
                  competitor_images: [],
                }
              : nodeType === 'brandNode'
              ? {
                  contract_version: 1,
                  port_kind: 'brand',
                  brand_id: 'brand-runtime',
                  name: '运行时品牌',
                  palette: {},
                }
              : { ok: true };
          return jsonResponse({
            status: 'ok',
            durationMs: 2,
            summary: '运行成功',
            output,
            ranAt: new Date().toISOString(),
          });
        }
        if (url.includes('/api/tasks/task-runtime-0')) {
          return jsonResponse(fixture().tasks[0]);
        }
        if (url.includes('/workflow/validate')) {
          return jsonResponse({
            valid: true,
            issues: [],
            workflow_version: 0,
            execution_source: 'draft',
            input_sha256: 'a'.repeat(64),
          });
        }
        if (url.includes('/workflow/runs')) {
          const isStart = init?.method === 'POST' && !url.endsWith('/cancel');
          const isDetail = url.includes('/api/workflow/runs/');
          if (isStart && init?.body) {
            lastStartWorkflowBody = JSON.parse(String(init.body)) as Record<string, unknown>;
            runControlStatus = 'RUNNING';
          }
          if (url.endsWith('/cancel') && init?.method === 'POST') {
            runControlStatus = 'CANCELLED';
          } else if (isDetail && runControlStatus === 'RUNNING' && !pauseWorker) {
            runControlStatus = 'COMPLETED';
          }
          const canvas = fixture().skus[0].canvas_json;
          const historical = {
            id: 'run-runtime',
            sku_id: 'sku-runtime',
            workflow_version: 0,
            execution_source: 'draft',
            input_sha256: 'a'.repeat(64),
            status: lastStartWorkflowBody ? 'COMPLETED' : runControlStatus,
            node_count: canvas.nodes.length,
            success_count: 1,
            error_count: 0,
            skipped_count: 0,
            trace: [{
              nodeId: 'source-runtime',
              label: '历史货源节点',
              nodeType: 'sourceNode',
              status: 'ok',
              startedAt: Date.now() - 20,
              durationMs: 20,
              summary: '历史轨迹持久化成功',
            }],
            checkpoint: { completed_node_ids: ['source-runtime'] },
            started_at: new Date().toISOString(),
            finished_at: new Date().toISOString(),
          };
          const workerRun = {
            ...historical,
            id: 'run-worker',
            execution_runner: 'worker',
            execution_canvas: canvas,
            status: runControlStatus,
            success_count: runControlStatus === 'COMPLETED' ? canvas.nodes.length : 0,
            trace: canvas.nodes.map((node) => ({
              nodeId: node.id,
              label: node.data.label,
              nodeType: node.type,
              status: runControlStatus === 'COMPLETED' ? 'ok'
                : runControlStatus === 'CANCELLED' ? 'skipped' : 'pending',
              startedAt: 0,
              summary: runControlStatus === 'COMPLETED' ? '后台节点已完成' : undefined,
            })),
            checkpoint: {},
            finished_at: runControlStatus === 'RUNNING' ? null : new Date().toISOString(),
          };
          return jsonResponse(isStart || isDetail ? workerRun
            : lastStartWorkflowBody ? [historical, workerRun] : [historical]);
        }
        return jsonResponse({ ok: true });
      })
    );
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('mounts the real app, hydrates the matrix and opens lazy modals', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(
        `Timed out waiting for ${text}. Current text: ${container.textContent?.slice(-1200)}`
      );
    };
    const clickButton = async (text: string) => {
      const button = Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );
      expect(button).toBeTruthy();
      await act(async () => {
        button?.click();
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    };

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(container.textContent).toContain('EcomFlow Studio');
    for (const navId of [
      'topbar-nav-home',
      'topbar-nav-smart-ops',
      'topbar-nav-workspace',
      'topbar-nav-marketplace',
      'topbar-nav-research',
    ]) {
      expect(container.querySelector(`[data-testid="${navId}"]`)).toBeTruthy();
    }
    for (const removedNavId of [
      'topbar-nav-workflow',
      'topbar-nav-studio',
      'topbar-nav-video',
      'video-director-submenu',
    ]) {
      expect(container.querySelector(`[data-testid="${removedNavId}"]`)).toBeNull();
    }
    for (const label of [
      '首页',
      '智能运营',
      '工作空间',
      '应用市场',
      '调研与数据',
    ]) {
      expect(container.textContent).toContain(label);
    }

    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (container.textContent?.includes('RUNTIME-01')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(useWorkbenchStore.getState().activeView).toBe('home');
    expect(container.textContent).toContain('RUNTIME-01');
    expect(container.textContent).toContain('运行态测试商品');

    await clickButton('工作空间');
    await waitForText('主图');
    expect(container.textContent).not.toContain('工作空间-工作台');
    for (const header of ['主图', '场景 1', '场景 4', '细节 3', '视频 2']) {
      expect(container.textContent).toContain(header);
    }
    expect(container.textContent).toContain('拦截 6.8');
    expect(container.textContent).toContain('待审批');
    const imageStats = container.querySelector('[aria-label="图片质检统计"]');
    expect(imageStats?.textContent).toBe('视觉质检通过2本地预览 1');
    expect(
      container.querySelectorAll('input[aria-label*="作为视频首帧"]')
    ).toHaveLength(2);
    const accountButton = container.querySelector(
      'button[aria-label="账号与权限"]'
    ) as HTMLButtonElement | null;
    expect(accountButton?.textContent).toContain('U');
    expect(accountButton?.title).toBe('账号登录');

    const workflowTab = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-subtab-workflow"]'
    );
    expect(workflowTab).toBeTruthy();
    await act(async () => {
      workflowTab?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await waitForText('货源与竞品输入');
    expect(
      container.querySelector('button[aria-label="上传或替换货源底图"]')
    ).toBeTruthy();
    expect(
      container.querySelector('button[aria-label="上传或替换竞品参考图"]')
    ).toBeTruthy();
    const sourceNode = container.querySelector(
      '.react-flow__node-sourceNode'
    ) as HTMLElement | null;
    expect(sourceNode).toBeTruthy();
    await act(async () => {
      sourceNode?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await waitForText('货源与竞品素材');
    expect(container.textContent).toContain('打开完整产品素材目录');
    expect(container.textContent).toContain('目标市场语种');
    expect(container.textContent).toContain('未发布');
    await clickButton('校验');
    await waitForText('工作流校验通过');
    expect(container.textContent).toContain('节点、端口、数据依赖和生成任务均已通过');
    const runWorkflowBtn = container.querySelector<HTMLButtonElement>(
      'button[title="运行工作流"]'
    );
    expect(runWorkflowBtn).toBeTruthy();
    await act(async () => {
      runWorkflowBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await waitForText('5/5 成功');
    expect(lastStartWorkflowBody?.background).toBe(true);
    expect(vi.mocked(fetch).mock.calls.some(([input]) =>
      String(input).includes('/nodes/') && String(input).includes('/workflow/runs/')
    )).toBe(false);
    expect(container.textContent).toContain('工作流运行记录');
    const historyButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('历史运行')
    );
    expect(historyButton).toBeTruthy();
    await act(async () => {
      historyButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    const historicalRun = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('1/5') && button.textContent?.includes('已完成'));
    await act(async () => historicalRun?.click());
    await waitForText('历史货源节点');
    expect(container.textContent).toContain('历史轨迹持久化成功');
    const codeNode = container.querySelector(
      '.react-flow__node-codeNode'
    ) as HTMLElement | null;
    expect(codeNode).toBeTruthy();
    await act(async () => {
      codeNode?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await waitForText('就地编辑节点');
    await clickButton('高级');
    await waitForText('变量引用');
    expect(container.textContent).toContain('planned_title');
    const variablePathInput = container.querySelector(
      'input[aria-label="变量 1 字段路径"]'
    ) as HTMLInputElement | null;
    expect(variablePathInput?.value).toBe('tasks[0].title');
    await clickButton('节点对话');
    await waitForText('优化当前节点配置');
    await clickButton('优化当前节点配置');
    await waitForText('变更预览');
    expect(container.textContent).toContain('return { ai: true };');
    await clickButton('参数设置');
    const concurrentCodeInput = container.querySelector(
      'textarea'
    ) as HTMLTextAreaElement | null;
    await act(async () => {
      if (concurrentCodeInput) {
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          'value'
        )?.set;
        setValue?.call(
          concurrentCodeInput,
          'return { concurrent: true };'
        );
        concurrentCodeInput.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: 'insertText',
            data: 'return { concurrent: true };',
          })
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await clickButton('节点对话');
    await clickButton('应用变更');
    await waitForText('确认覆盖');
    await clickButton('确认覆盖');
    await waitForText('已应用');
    await clickButton('参数设置');
    const codeBodyInput = container.querySelector(
      'textarea'
    ) as HTMLTextAreaElement | null;
    expect(codeBodyInput?.value).toBe('return { ai: true };');
    await clickButton('节点对话');
    await clickButton('撤销');
    await waitForText('已从持久化补丁历史恢复修改前字段');
    await waitForText('重新应用');
    await clickButton('参数设置');
    const revertedCodeBodyInput = container.querySelector(
      'textarea'
    ) as HTMLTextAreaElement | null;
    expect(revertedCodeBodyInput?.value).toBe(
      'return { title: input.planned_title };'
    );
    expect(aiPatchActions).toEqual(['APPLIED', 'REVERTED']);
    const renderNode = container.querySelector(
      '.react-flow__node-renderNode'
    ) as HTMLElement | null;
    expect(renderNode).toBeTruthy();
    await act(async () => {
      renderNode?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await waitForText('直编 · 高点击主图');
    await clickButton('高级');
    await waitForText('Planner 字段映射');
    expect(container.textContent).toContain('提示词 positive_prompt');

    const studioTab = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-subtab-studio"]'
    );
    expect(studioTab).toBeTruthy();
    await act(async () => {
      studioTab?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(useWorkbenchStore.getState().activeView).toBe('workspace');
    expect(useWorkbenchStore.getState().workspaceSubTab).toBe('studio');
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (
        container.querySelector('select[aria-label="切换当前 Konva 精修任务"]') ||
        container.querySelector('[data-testid="direct-polish-remove-bg-btn"]')
      ) {
        break;
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    }
    expect(
      container.querySelector('select[aria-label="切换当前 Konva 精修任务"]') ||
        container.querySelector('[data-testid="direct-polish-remove-bg-btn"]')
    ).toBeTruthy();

    const brandTabBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-subtab-brands"]'
    );
    expect(brandTabBtn).toBeTruthy();
    await act(async () => {
      brandTabBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await waitForText('运行时品牌');

    await clickButton('调研与数据');
    await waitForText('竞品情报');

    await clickButton('工作空间');
    const batchTabBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-subtab-batch"]'
    );
    expect(batchTabBtn).toBeTruthy();
    await act(async () => {
      batchTabBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await waitForText('RUNTIME-01');

    const settingsButton = container.querySelector(
      'button[aria-label="系统设置"]'
    ) as HTMLButtonElement | null;
    expect(settingsButton).toBeTruthy();
    await act(async () => {
      settingsButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await waitForText('团队成员与权限');

    await clickButton('工作空间');
    await waitForText('RUNTIME-01');

    const batchCheckbox = container.querySelector(
      'input[aria-label="选择 RUNTIME-01 用于批量操作"]'
    ) as HTMLInputElement | null;
    const batchBrand = container.querySelector(
      'select[aria-label="批量品牌套件"], select[aria-label="批量品牌基因"]'
    ) as HTMLSelectElement | null;
    expect(batchCheckbox).toBeTruthy();
    expect(batchBrand).toBeTruthy();
    await act(async () => {
      batchCheckbox?.click();
      if (batchBrand) {
        batchBrand.value = 'brand-runtime';
        batchBrand.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await clickButton('批量应用');
    await waitForText('应用到 1 个 SKU');

    const newSkuButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('新建 SKU')
    );
    expect(newSkuButton).toBeTruthy();
    await act(async () => {
      newSkuButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await waitForText('账号与会话');
    expect(container.textContent).not.toContain('批量创建 SKU 视觉生产批次');

    await act(async () => {
      useWorkbenchStore.setState({
        isAuthModalOpen: false,
        currentUser: {
          id: 'user-runtime',
          email: 'admin@runtime.local',
          name: '运行管理员',
          role: 'admin',
          title: '测试管理员',
          avatar_color: '#E5A93C',
          status: 'active',
          created_at: new Date().toISOString(),
        },
        currentWorkspaceId: 'workspace-runtime',
        workspaces: fixture().workspaces,
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(
      container.querySelector('select[aria-label="切换工作区"]')
    ).toBeTruthy();
    const authenticatedNewSkuButton = Array.from(
      container.querySelectorAll('button')
    ).find((button) => button.textContent?.includes('新建 SKU'));
    await act(async () => {
      authenticatedNewSkuButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (container.textContent?.includes('批量创建 SKU 视觉生产批次')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(container.textContent).toContain('批量创建 SKU 视觉生产批次');
    const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    try {
      await clickButton('确认创建批次');
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    } finally {
      if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollDescriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('请上传货源图，或选择示例磨豆机图。');
    expect(vi.mocked(fetch).mock.calls.some(([input, options]) =>
      String(input) === '/api/skus/batch' && options?.method === 'POST'
    )).toBe(false);
  });

  it('cancels an active workflow and preserves the cancelled terminal state', async () => {
    pauseWorker = true;
    const waitForText = async (text: string, attempts = 50) => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(
        `Timed out waiting for ${text}. Current text: ${container.textContent?.slice(-1200)}`
      );
    };
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await waitForText('RUNTIME-01');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-workspace"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="workspace-subitem-workflow"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await waitForText('运行记录');
    await act(async () => {
      (
        container.querySelector<HTMLButtonElement>('button[title="运行工作流"]') ??
        findButton('运行')
      )?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await waitForText('取消运行');
    await act(async () => {
      findButton('取消运行')?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitForText('工作流已取消');
    await waitForText('已取消', 80);

    expect(vi.mocked(fetch).mock.calls.some(([input]) =>
      String(input).endsWith('/cancel')
    )).toBe(true);
    expect(useWorkbenchStore.getState().notice?.text).toContain('工作流已取消');
  });

  it('merges lightweight task patches and schedules targeted SKU refresh', async () => {
    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const source = MockEventSource.instances.at(-1);
    expect(source).toBeTruthy();
    await act(async () => {
      source?.emit('task_patch', {
        workspaceId: useWorkbenchStore.getState().currentWorkspaceId,
        task: {
          id: 'task-runtime-1',
          sku_id: 'sku-runtime',
          status: 'FAILED',
          qa_score: 5.5,
          qa_feedback: '增量事件更新',
        },
        skuStatus: 'RUNNING',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const patchedTask = useWorkbenchStore
      .getState()
      .tasks.find((task) => task.id === 'task-runtime-1');
    expect(patchedTask?.status).toBe('FAILED');
    expect(patchedTask?.qa_score).toBe(5.5);
    expect(patchedTask?.qa_feedback).toBe('增量事件更新');

    vi.mocked(fetch).mockClear();
    await act(async () => {
      source?.emit('state_invalidate', {
        workspaceId: useWorkbenchStore.getState().currentWorkspaceId,
        skuIds: ['sku-runtime'],
      });
      await new Promise((resolve) => setTimeout(resolve, 180));
    });
    expect(
      vi.mocked(fetch).mock.calls.some(([input]) =>
        String(input).includes('/api/state?ids=sku-runtime')
      )
    ).toBe(true);
  });

  it('refreshes whole-workspace queue counts for unloaded tasks and reconnects', async () => {
    const mockFetch = vi.mocked(fetch);
    const defaultFetch = mockFetch.getMockImplementation()!;
    let queueReads = 0;
    let publishedQueue = { activeJobs: 4, queuedJobs: 3, maxJobs: 5, asOf: '2026-12-03T01:00:00.100000+00:00' };
    mockFetch.mockImplementation(async (input, init) => {
      if (String(input) === '/api/state/queue') {
        queueReads += 1;
        return jsonResponse({ workspaceId: 'workspace-runtime', queue: publishedQueue });
      }
      return defaultFetch(input, init);
    });
    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const stream = MockEventSource.instances.at(-1)!;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)); });
    expect(useWorkbenchStore.getState().queue).toEqual(publishedQueue);

    publishedQueue = { ...publishedQueue, activeJobs: 5, queuedJobs: 1, asOf: '2026-12-03T01:00:00.200000+00:00' };
    const readsBeforeBurst = queueReads;
    await act(async () => {
      for (const id of ['unloaded-1', 'unloaded-2', 'unloaded-3']) {
        stream.emit('task_patch', {
          workspaceId: 'workspace-runtime',
          task: { id, sku_id: 'sku-other-page', status: 'RENDERING' },
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 220));
    });
    expect(queueReads - readsBeforeBurst).toBe(1);
    expect(useWorkbenchStore.getState().queue).toEqual(publishedQueue);
    expect(mockFetch.mock.calls.some(([input]) => String(input).includes('ids=sku-other-page'))).toBe(false);

    publishedQueue = { ...publishedQueue, activeJobs: 2, asOf: '2026-12-03T01:00:00.300000+00:00' };
    const callsBeforeReconnect = mockFetch.mock.calls.length;
    await act(async () => {
      stream.onerror?.(new Event('error'));
      stream.emit('connected', { ok: true });
      await new Promise((resolve) => setTimeout(resolve, 220));
    });
    expect(useWorkbenchStore.getState().queue).toEqual(publishedQueue);
    expect(mockFetch.mock.calls.slice(callsBeforeReconnect).some(([input]) =>
      String(input).includes('/api/state?sku_offset=0')
    )).toBe(true);
  });

  it('refreshes task rows from a page that arrived behind the live queue snapshot', async () => {
    const mockFetch = vi.mocked(fetch);
    const fallback = mockFetch.getMockImplementation()!;
    const data = fixture();
    const sku = { ...data.skus[0], id: 'late-page-sku' };
    const task = { ...data.tasks[0], id: 'late-page-task', sku_id: sku.id };
    const staleQueue = { ...data.queue, asOf: '2026-12-03T01:00:00.100000+00:00' };
    const liveQueue = { ...staleQueue, activeJobs: 4, asOf: '2026-12-03T01:00:00.200000+00:00' };
    mockFetch.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('sku_offset=50')) {
        return jsonResponse({ ...data, skus: [sku], tasks: [{ ...task, status: 'PENDING' }], queue: staleQueue });
      }
      if (url.includes('ids=late-page-sku')) {
        return jsonResponse({ ...data, skus: [sku], tasks: [{ ...task, status: 'RENDERING' }], queue: liveQueue });
      }
      return fallback(input, init);
    });
    useWorkbenchStore.setState({
      currentWorkspaceId: data.currentWorkspaceId,
      queue: liveQueue,
      statePagination: { offset: 0, limit: 50, total: 51, has_more: true },
    });
    await useWorkbenchStore.getState().loadMoreSkus();
    const state = useWorkbenchStore.getState();
    expect(state.queue).toEqual(liveQueue);
    expect(state.tasks.find((row) => row.id === task.id)?.status).toBe('RENDERING');
  });

  it('preserves the loaded range beyond 200 SKUs when refreshing workspace state', async () => {
    const mockFetch = vi.mocked(fetch);
    const fallback = mockFetch.getMockImplementation()!;
    const data = fixture();
    const catalog = Array.from({ length: 257 }, (_, index) => ({
      ...data.skus[0], id: `catalog-${index}`, sku_code: `CATALOG-${index}`,
      created_at: new Date(Date.UTC(2026, 11, 3) - index * 1000).toISOString(),
    }));
    const before = catalog.slice(0, 250);
    const selected = before.at(-1)!;
    let laterPageUnavailable = false;
    mockFetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://local.test');
      if (url.pathname !== '/api/state') return fallback(input, init);
      const offset = Number(url.searchParams.get('sku_offset'));
      const limit = Math.min(Number(url.searchParams.get('sku_limit')), 200);
      const beforeId = url.searchParams.get('sku_before')?.split('|').at(-1);
      const throughId = url.searchParams.get('sku_through')?.split('|').at(-1);
      if (laterPageUnavailable && offset > 0) return jsonResponse({ error: 'temporarily unavailable' }, 503);
      const start = beforeId ? catalog.findIndex((sku) => sku.id === beforeId) + 1 : offset;
      const end = throughId ? catalog.findIndex((sku) => sku.id === throughId) + 1 : catalog.length;
      const skus = catalog.slice(start, Math.min(start + limit, end));
      const last = skus.at(-1);
      return jsonResponse({
        ...data, skus, tasks: [],
        pagination: {
          offset, limit, count: skus.length, total: catalog.length, has_more: start + skus.length < end,
          cursor: last ? `${last.created_at}|${last.id}` : null,
        },
      });
    });
    useWorkbenchStore.setState({
      currentWorkspaceId: data.currentWorkspaceId, skus: before, tasks: [], selectedSkuId: selected.id,
      statePagination: { offset: 200, limit: 50, total: 257, has_more: true, cursor: `${selected.created_at}|${selected.id}` },
    });

    await useWorkbenchStore.getState().fetchState();
    expect(useWorkbenchStore.getState().skus.map((sku) => sku.id)).toEqual(before.map((sku) => sku.id));
    expect(useWorkbenchStore.getState().selectedSkuId).toBe(selected.id);
    expect(useWorkbenchStore.getState().statePagination?.has_more).toBe(true);

    laterPageUnavailable = true;
    await useWorkbenchStore.getState().fetchState();
    expect(useWorkbenchStore.getState().skus).toHaveLength(250);
    expect(useWorkbenchStore.getState().selectedSkuId).toBe(selected.id);
    expect(useWorkbenchStore.getState().notice?.type).toBe('error');
    laterPageUnavailable = false;

    await Promise.all([useWorkbenchStore.getState().fetchState(), useWorkbenchStore.getState().loadMoreSkus()]);
    expect(useWorkbenchStore.getState().skus.map((sku) => sku.id)).toEqual(catalog.map((sku) => sku.id));
    expect(useWorkbenchStore.getState().statePagination?.has_more).toBe(false);
  });

  it('invalidates media reviews only for the affected SKU in the current workspace', async () => {
    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const state = useWorkbenchStore.getState();
    expect(state.currentWorkspaceId).toBeTruthy();
    const source = MockEventSource.instances.at(-1);
    expect(source).toBeTruthy();
    const originalVersion = state.mediaReviewVersions['sku-runtime'] ?? 0;
    await act(async () => {
      source?.emit('state_invalidate', {
        reason: 'media_review', workspaceId: 'other-workspace', skuIds: ['sku-runtime'],
      });
      source?.emit('state_invalidate', {
        reason: 'worker_refresh', workspaceId: state.currentWorkspaceId, skuIds: ['sku-runtime'],
      });
    });
    expect(useWorkbenchStore.getState().mediaReviewVersions['sku-runtime'] ?? 0).toBe(originalVersion);
    await act(async () => {
      source?.emit('state_invalidate', {
        reason: 'media_review', workspaceId: state.currentWorkspaceId, skuIds: ['sku-runtime'],
      });
      source?.emit('connected', { ok: true });
    });
    const updated = useWorkbenchStore.getState();
    expect(updated.mediaReviewVersions).toEqual({ ...state.mediaReviewVersions, 'sku-runtime': originalVersion + 1 });
    expect(updated.sseConnectionVersion).toBe(state.sseConnectionVersion + 1);
  });

  it('resumes a failed workflow from its persisted checkpoint', async () => {
    runControlStatus = 'CANCELLED';
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(
        `Timed out waiting for ${text}. Current text: ${container.textContent?.slice(-1200)}`
      );
    };
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await waitForText('RUNTIME-01');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-workspace"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="workspace-subitem-workflow"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await act(async () => {
      findButton('运行记录')?.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await waitForText('断点续跑');
    await act(async () => {
      findButton('断点续跑')?.click();
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(lastStartWorkflowBody?.resume_from_run_id).toBe('run-runtime');
    await waitForText('5/5 成功');
  });

  it('surfaces rejected actions instead of silently doing nothing', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: '品牌更新被拒绝' }, 409)
    );
    await act(async () => {
      await useWorkbenchStore
        .getState()
        .bindSkuBrand('sku-runtime', 'brand-runtime');
    });
    expect(useWorkbenchStore.getState().notice).toEqual({
      type: 'error',
      text: '品牌更新被拒绝',
    });
  });

  it('opens the commerce view and calculates unit economics without platform writes', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );

    await act(async () => {
      useWorkbenchStore.setState({
        currentUser: {
          id: 'user-runtime',
          email: 'editor@runtime.local',
          name: '运行编辑',
          role: 'editor',
          title: '测试编辑',
          avatar_color: '#E5A93C',
          status: 'active',
          created_at: new Date().toISOString(),
        },
      });
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-smart-ops"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await waitForText('经营测算');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="smartops-tab-economics"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await waitForText('贡献毛利测算');

    const input = (id: string) =>
      container.querySelector<HTMLInputElement>(`#${id}`);
    await act(async () => {
      const nativeValueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )?.set;
      const setInput = (id: string, value: string) => {
        const element = input(id);
        if (!element) throw new Error(`missing input ${id}`);
        nativeValueSetter?.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setInput('commerce-price', '29.9');
      setInput('commerce-purchase', '8');
      setInput('commerce-shipping', '1.5');
      setInput('commerce-packaging', '0.4');
      setInput('commerce-fulfillment', '2');
      setInput('commerce-electronic', '0.3');
      setInput('commerce-commission_rate', '0.15');
      setInput('commerce-payment_rate', '0.02');
      setInput('commerce-return_rate', '0.03');
      setInput('commerce-ad_rate', '0.1');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      findButton('计算贡献毛利')?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    await waitForText('EUR 21.18');
    await waitForText('EUR 8.72');
    const call = vi
      .mocked(fetch)
      .mock.calls.find(([input]) =>
        String(input).includes('/api/commerce/unit-economics')
      );
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      currency: 'EUR',
      price: 29.9,
      purchase_cost: 8,
      commission_rate: 0.15,
    });
  });

  it('opens the operations intelligence panel from the main navigation', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );

    await act(async () => {
      useWorkbenchStore.setState({
        currentUser: {
          id: 'user-runtime',
          email: 'editor@runtime.local',
          name: '运行编辑',
          role: 'editor',
          title: '测试编辑',
          avatar_color: '#E5A93C',
          status: 'active',
          created_at: new Date().toISOString(),
        },
      });
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-smart-ops"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(useWorkbenchStore.getState().activeView).toBe('smart-ops');
    expect(useWorkbenchStore.getState().smartOpsTab).toBe('ops');
    await waitForText('跨境平台合规风控雷达');
    await waitForText('完成数');
    await waitForText('质检通过率');
    await waitForText('运营日报');
    expect(container.textContent).toContain('待处理建议');
  });

  it('freezes a listing draft with an auditable idempotency key', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-smart-ops"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitForText('上架发布');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="smartops-tab-release"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitForText('创建上架申请');

    const price = container.querySelector<HTMLInputElement>('input[aria-label="上架售价"]');
    expect(price).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )?.set?.call(price, '29.9');
      price?.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      findButton('冻结上架草稿')?.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    const call = vi
      .mocked(fetch)
      .mock.calls.find(
        ([input, init]) =>
          String(input).endsWith('/api/commerce/listing/freeze') &&
          init?.method === 'POST'
      );
    expect(call).toBeTruthy();
    const body = JSON.parse(String(call?.[1]?.body)) as {
      draft: Record<string, unknown>;
      idempotency_key: string;
    };
    expect(body.draft).toMatchObject({
      schema: 'listing-draft-v1',
      sku: 'RUNTIME-01',
      price: '29.9',
    });
    expect(body.idempotency_key).toMatch(/^freeze:/);
  });

  it('queues an authorized sales snapshot collection without synthesizing data', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );

    await act(async () => {
      useWorkbenchStore.setState({
        currentUser: {
          id: 'user-runtime',
          email: 'editor@runtime.local',
          name: '运行编辑',
          role: 'editor',
          title: '测试编辑',
          avatar_color: '#E5A93C',
          status: 'active',
          created_at: new Date().toISOString(),
        },
      });
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-smart-ops"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitForText('上架发布');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="smartops-tab-release"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitForText('经营概览');
    await act(async () => {
      findButton('经营概览')?.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await waitForText('暂不生成经营结论');
    await act(async () => {
      findButton('采集销售')?.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    const call = vi
      .mocked(fetch)
      .mock.calls.find(
        ([input, init]) =>
          String(input).endsWith('/api/commerce/collection-jobs') &&
          init?.method === 'POST'
      );
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      platform: 'ozon',
      store_ref: 'primary-store',
      kind: 'sales',
    });
    await waitForText('排队中');
  });

  it('opens the listing release modal from the top bar', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text
      );

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await act(async () => {
      findButton('上架')?.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await waitForText('上架发布');
    await waitForText('冻结快照（生成 sha256）');
    const listingDialog = container.querySelector('[role="dialog"]');
    expect(listingDialog).toBeTruthy();
    expect(listingDialog?.closest('header')).toBeNull();
  });

  it('does not show first-time admin claim after the backend is initialized', async () => {
    authAdminClaimed = true;
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const accountButton = container.querySelector(
      'button[aria-label="账号与权限"]'
    ) as HTMLButtonElement | null;
    await act(async () => {
      accountButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await waitForText('账号与会话');
    expect(container.textContent).not.toContain('首次安全初始化');
    expect(container.textContent).toContain('登录 / 切换成员账号');
  });

  it('shows auth in progress instead of a false first-time claim while loading', async () => {
    useWorkbenchStore.setState({
      authReady: false,
      authError: null,
      adminClaimed: false,
      currentUser: null,
      isAuthModalOpen: true,
    });
    authAdminClaimed = true;
    authProbeDelayMs = 120;

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(container.textContent).toContain('正在核对登录状态');
    expect(container.textContent).not.toContain('首次安全初始化');

    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (container.textContent?.includes('管理员已完成初始化')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(container.textContent).toContain('管理员已完成初始化');
    expect(container.textContent).not.toContain('首次安全初始化');
  });

  it('shows an operator setup message before the production administrator is initialized', async () => {
    authAdminClaimAllowed = false;
    useWorkbenchStore.setState({ isAuthModalOpen: true });

    await act(async () => root.render(<App />));
    await vi.waitFor(() => {
      expect(container.textContent).toContain('生产环境首次使用请联系运维人员初始化管理员账号。');
    });

    expect(container.querySelector('#claim-admin-password')).toBeNull();
  });

  it('changes the signed-in user password with a JSON request', async () => {
    authAdminClaimed = true;
    authUser = {
      id: 'user-runtime',
      email: 'editor@runtime.local',
      name: '运行编辑',
      role: 'editor',
      avatar_color: '#E5A93C',
      status: 'active',
      has_password: true,
      created_at: new Date().toISOString(),
    };
    useWorkbenchStore.setState({
      authReady: true,
      authError: null,
      adminClaimed: true,
      currentUser: authUser,
      isAuthModalOpen: true,
    });

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    const changeButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '修改登录密码'
    );
    await act(async () => {
      changeButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const setPasswordInput = (label: string, value: string) => {
      const element = container.querySelector<HTMLInputElement>(
        `input[aria-label="${label}"]`
      );
      if (!element) throw new Error(`missing password input ${label}`);
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )?.set?.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      setPasswordInput('当前密码', 'old-password');
      setPasswordInput('新密码', 'new-password');
      setPasswordInput('确认新密码', 'new-password');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '保存新密码'
    );
    await act(async () => {
      saveButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(lastPasswordChange?.headers.get('Content-Type')).toContain(
      'application/json'
    );
    expect(lastPasswordChange?.body).toEqual({
      current_password: 'old-password',
      new_password: 'new-password',
      confirm_password: 'new-password',
    });
    expect(container.textContent).toContain(
      '密码已更新，其他设备的登录会话已失效'
    );
  });

  it('opens the dedicated Video Director Studio view from the top navigation', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };
    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await waitForText('RUNTIME-01');
    const workspaceNav = container.querySelector<HTMLButtonElement>(
      '[data-testid="topbar-nav-workspace"]'
    );
    expect(workspaceNav).toBeTruthy();
    expect(container.querySelector('[data-testid="topbar-nav-video"]')).toBeNull();
    expect(container.querySelector('[data-testid="video-director-submenu"]')).toBeNull();

    await act(async () => {
      workspaceNav?.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const videoSubItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-subitem-video"]'
    );
    expect(videoSubItem).toBeTruthy();
    await act(async () => {
      videoSubItem?.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    await waitForText('本地样片');
    expect(useWorkbenchStore.getState().activeView).toBe('workspace');
    expect(useWorkbenchStore.getState().workspaceSubTab).toBe('video');
    expect(
      container.querySelector('select[aria-label="切换视频导演 SKU"]')
    ).toBeTruthy();
    expect(
      container.querySelector('[data-testid="generate-video-storyboard-btn"]')
    ).toBeTruthy();
    expect(
      container.querySelector('[data-testid="export-proposal-html-btn"]')
    ).toBeTruthy();
  });

  it('opens the Workspace 5-item TopBar submenu and switches all 5 tools cleanly', async () => {
    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (container.textContent?.includes('RUNTIME-01')) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }

    // Exactly 5 top-level module links; no top-level workflow/studio/video or video-director-submenu
    expect(
      container.querySelectorAll('header nav button[data-testid^="topbar-nav-"]')
    ).toHaveLength(5);
    expect(container.querySelector('[data-testid="topbar-nav-workflow"]')).toBeNull();
    expect(container.querySelector('[data-testid="topbar-nav-studio"]')).toBeNull();
    expect(container.querySelector('[data-testid="topbar-nav-video"]')).toBeNull();
    expect(container.querySelector('[data-testid="video-director-submenu"]')).toBeNull();

    const workspaceNav = container.querySelector<HTMLButtonElement>(
      '[data-testid="topbar-nav-workspace"]'
    );
    expect(workspaceNav).toBeTruthy();
    await act(async () => {
      workspaceNav?.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    const submenu = container.querySelector('[data-testid="workspace-submenu"]');
    expect(submenu).toBeTruthy();
    for (const label of ['批量任务', '品牌套件', '工作流', '图像精修', '视频导演']) {
      expect(submenu?.textContent).toContain(label);
    }

    const subCases: Array<{
      tab: 'batch' | 'brands' | 'workflow' | 'studio' | 'video';
      checkReady: () => boolean;
    }> = [
      {
        tab: 'brands',
        checkReady: () => Boolean(container.textContent?.includes('运行时品牌')),
      },
      {
        tab: 'workflow',
        checkReady: () => Boolean(container.textContent?.includes('货源与竞品输入')),
      },
      {
        tab: 'studio',
        checkReady: () =>
          Boolean(
            container.querySelector('select[aria-label="切换当前 Konva 精修任务"]') ||
              container.querySelector('[data-testid="direct-polish-remove-bg-btn"]')
          ),
      },
      {
        tab: 'video',
        checkReady: () =>
          Boolean(container.querySelector('[data-testid="video-director-view"]')),
      },
      {
        tab: 'batch',
        checkReady: () => Boolean(container.textContent?.includes('RUNTIME-01')),
      },
    ];

    for (const item of subCases) {
      await act(async () => {
        workspaceNav?.click();
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      const subBtn = container.querySelector<HTMLButtonElement>(
        `[data-testid="workspace-subitem-${item.tab}"]`
      );
      expect(subBtn).toBeTruthy();
      await act(async () => {
        subBtn?.click();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(useWorkbenchStore.getState().activeView).toBe('workspace');
      expect(useWorkbenchStore.getState().workspaceSubTab).toBe(item.tab);
      expect(container.querySelector('[data-testid="workspace-submenu"]')).toBeNull();
      expect(
        container
          .querySelector('[data-testid="workspace-hub-view"]')
          ?.getAttribute('data-workspace-tab')
      ).toBe(item.tab);
      expect(container.textContent).not.toContain('工作空间-工作台');
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (item.checkReady()) break;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        });
      }
      expect(item.checkReady()).toBe(true);
      if (item.tab === 'video') {
        for (const modeLabel of ['分镜剧本', '连续性资产', '电影机重拍', '时间轴提案']) {
          expect(container.textContent).toContain(modeLabel);
        }
      }
    }
  });

  it('navigates Marketplace, Research, SmartOps, Workspace and normalizes legacy aliases', async () => {
    const waitForText = async (text: string) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (container.textContent?.includes(text)) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      }
      throw new Error(`Timed out waiting for ${text}`);
    };

    await act(async () => {
      root.render(<App />);
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(useWorkbenchStore.getState().activeView).toBe('home');
    await waitForText('RUNTIME-01');

    // Marketplace
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-marketplace"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(useWorkbenchStore.getState().activeView).toBe('marketplace');
    await waitForText('Lovart');

    // Research
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="topbar-nav-research"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(useWorkbenchStore.getState().activeView).toBe('research');
    await waitForText('竞品情报');

    // Legacy aliases normalize cleanly to canonical views + sub-tabs
    const aliasExpectations = [
      { alias: 'matrix' as const, view: 'workspace', workspaceSubTab: 'batch' },
      { alias: 'brands' as const, view: 'workspace', workspaceSubTab: 'brands' },
      { alias: 'canvas' as const, view: 'workspace', workspaceSubTab: 'workflow' },
      { alias: 'workflow' as const, view: 'workspace', workspaceSubTab: 'workflow' },
      { alias: 'studio' as const, view: 'workspace', workspaceSubTab: 'studio' },
      { alias: 'video' as const, view: 'workspace', workspaceSubTab: 'video' },
      { alias: 'assets' as const, view: 'research' },
      { alias: 'commerce' as const, view: 'smart-ops', smartOpsTab: 'economics' },
      { alias: 'intel' as const, view: 'smart-ops', smartOpsTab: 'ops' },
    ];

    for (const check of aliasExpectations) {
      await act(async () => {
        useWorkbenchStore.getState().setActiveView(check.alias);
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      const st = useWorkbenchStore.getState();
      expect(st.activeView).toBe(check.view);
      if (check.workspaceSubTab) {
        expect(st.workspaceSubTab).toBe(check.workspaceSubTab);
      }
      if (check.smartOpsTab) {
        expect(st.smartOpsTab).toBe(check.smartOpsTab);
      }
    }
  });
});
