import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  Boxes,
  Clapperboard,
  Compass,
  FolderPlus,
  GitBranch,
  Globe,
  Image as ImageIcon,
  Layers,
  Palette,
  Play,
  Sliders,
  Sparkles,
  Store,
  Wand2,
} from 'lucide-react';
import { listMarketplaceItems } from '../api/marketplace';
import {
  buildFallbackMarketplaceResponse,
  MARKETPLACE_SOURCE_META,
  setPendingMarketplaceSourceFilter,
} from '../constants/marketplaceCatalog';
import { BUILTIN_WORKFLOW_BLUEPRINTS } from '../constants/nodeModules';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import type {
  MarketplaceItem,
  MarketplaceSource,
  RenderTask,
  SkuProject,
  SkuStatus,
} from '../types/workbench';
import {
  Badge,
  Button,
  EmptyState,
  MetricTile,
  PageShell,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  type BadgeDot,
  type SegmentedTabItem,
} from './ui';

type CreationMode = 'workflow' | 'batch' | 'studio' | 'video' | 'copilot';

const CREATION_MODE_TABS: ReadonlyArray<SegmentedTabItem<CreationMode>> = [
  { id: 'workflow', label: '生成工作流', icon: GitBranch, testId: 'home-mode-workflow' },
  { id: 'batch', label: '批量任务', icon: FolderPlus, testId: 'home-mode-batch' },
  { id: 'studio', label: '图像精修', icon: Wand2, testId: 'home-mode-studio' },
  { id: 'video', label: '视频导演', icon: Clapperboard, testId: 'home-mode-video' },
  { id: 'copilot', label: 'AI 助手', icon: Bot, testId: 'home-mode-copilot' },
];

const MODE_META: Record<
  CreationMode,
  { placeholder: string; ctaLabel: string }
> = {
  workflow: {
    placeholder: '输入需求或 / 技能指令…',
    ctaLabel: '生成工作流',
  },
  batch: {
    placeholder: '输入品类或卖点，打开批量建单…',
    ctaLabel: '新建批量任务',
  },
  studio: {
    placeholder: '输入精修需求或 / 技能指令…',
    ctaLabel: '进入图像精修',
  },
  video: {
    placeholder: '输入视频主题或 3s 钩子指令…',
    ctaLabel: '打开视频导演',
  },
  copilot: {
    placeholder: '输入需求或 / 技能指令…',
    ctaLabel: '唤起助手',
  },
};

interface SkillCapsule {
  id: string;
  label: string;
  slashCommand: string;
  snippet: string;
}

const SKILL_CAPSULES: ReadonlyArray<SkillCapsule> = [
  {
    id: 'remove-bg',
    label: '去背景',
    slashCommand: '/visual-polish',
    snippet: '/visual-polish 去背景并保留主体质感与 RGBA 透明导出',
  },
  {
    id: 'grid-storyboard',
    label: '九宫格分镜',
    slashCommand: '/grid-storyboard',
    snippet: '/grid-storyboard 3×3 九宫格一致多景别生成与切分',
  },
  {
    id: 'amazon-aplus',
    label: 'Amazon A+',
    slashCommand: '/ecom-amazon-aplus-kit',
    snippet: '/ecom-amazon-aplus-kit Amazon 纯白合规主图 + 5 屏 A+ 视觉证明',
  },
  {
    id: 'hook-ab',
    label: '3s 钩子 A/B',
    slashCommand: '/hook-ab-lab',
    snippet: '/hook-ab-lab 生成 3 组 0-3s 钩子 A/B 并锁定中段演示复用',
  },
  {
    id: 'script-to-shot',
    label: '剧本拆解',
    slashCommand: '/script-to-shot',
    snippet: '/script-to-shot 将当前商品卖点拆解为 15s 结构化分镜表',
  },
  {
    id: 'pricing-cfo',
    label: '利润测算',
    slashCommand: '/pricing-cfo',
    snippet: '/pricing-cfo 测算多平台毛利率、盈亏广告上限与安全补货周期',
  },
];

const SKU_STATUS_META: Record<SkuStatus, { label: string; dot: BadgeDot }> = {
  COMPLETED: { label: '已完成', dot: 'verified' },
  RUNNING: { label: '渲染中', dot: 'accent' },
  PLANNING: { label: '策划中', dot: 'accent' },
  AWAITING_VIDEO: { label: '待审批', dot: 'accent' },
  FAILED: { label: '失败', dot: 'blocked' },
  DRAFT: { label: '草稿', dot: 'muted' },
};

function resolveSkuThumbnail(sku: SkuProject, skuTasks: RenderTask[]): string | null {
  const completedTaskWithOutput = skuTasks.find(
    (task) => task.status === 'COMPLETED' && task.output_url
  );
  if (completedTaskWithOutput?.output_url) return completedTaskWithOutput.output_url;
  const anyTaskWithOutput = skuTasks.find((task) => task.output_url);
  if (anyTaskWithOutput?.output_url) return anyTaskWithOutput.output_url;
  if (sku.cutout_image_url) return sku.cutout_image_url;
  if (sku.source_images.length > 0) return sku.source_images[0];
  return null;
}

function resolveBestStudioTask(
  tasks: RenderTask[],
  skuId: string | null
): RenderTask | null {
  const scoped = skuId ? tasks.filter((t) => t.sku_id === skuId) : tasks;
  const candidates = scoped.length > 0 ? scoped : tasks;
  return (
    candidates.find((t) => t.task_type !== 'video' && Boolean(t.output_url)) ??
    candidates.find((t) => Boolean(t.output_url)) ??
    candidates[0] ??
    null
  );
}

export function HomeView() {
  const skus = useWorkbenchStore((s) => s.skus);
  const tasks = useWorkbenchStore((s) => s.tasks);
  const selectedSkuId = useWorkbenchStore((s) => s.selectedSkuId);
  const queue = useWorkbenchStore((s) => s.queue);
  const engineConfig = useWorkbenchStore((s) => s.engineConfig);

  const setActiveView = useWorkbenchStore((s) => s.setActiveView);
  const openWorkspaceTab = useWorkbenchStore((s) => s.openWorkspaceTab);
  const setSmartOpsTab = useWorkbenchStore((s) => s.setSmartOpsTab);
  const setSelectedSkuId = useWorkbenchStore((s) => s.setSelectedSkuId);
  const setNewSkuModalOpen = useWorkbenchStore((s) => s.setNewSkuModalOpen);
  const openCanvasForSku = useWorkbenchStore((s) => s.openCanvasForSku);
  const openStudioForTask = useWorkbenchStore((s) => s.openStudioForTask);
  const openVideoDirector = useWorkbenchStore((s) => s.openVideoDirector);
  const openCopilot = useWorkbenchStore((s) => s.openCopilot);
  const generateWorkflowByPrompt = useWorkbenchStore(
    (s) => s.generateWorkflowByPrompt
  );
  const applyWorkflowBlueprint = useWorkbenchStore(
    (s) => s.applyWorkflowBlueprint
  );
  const setNotice = useWorkbenchStore((s) => s.setNotice);

  const [mode, setMode] = useState<CreationMode>('workflow');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [applyingBlueprintId, setApplyingBlueprintId] = useState<string | null>(
    null
  );

  // Instant hydration from local catalog, synced live with Marketplace API
  const [marketItems, setMarketItems] = useState<MarketplaceItem[]>(
    () => buildFallbackMarketplaceResponse().items
  );

  useEffect(() => {
    const controller = new AbortController();
    void listMarketplaceItems({}, controller.signal)
      .then((res) => {
        if (res && Array.isArray(res.items) && res.items.length > 0) {
          setMarketItems(res.items);
        }
      })
      .catch(() => {
        // Keep local catalog hydration silently when offline or aborted
      });
    return () => controller.abort();
  }, []);

  const targetSku = useMemo(
    () => skus.find((sku) => sku.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );

  const bestStudioTask = useMemo(
    () => resolveBestStudioTask(tasks, targetSku?.id ?? null),
    [tasks, targetSku]
  );

  const tasksBySku = useMemo(() => {
    const map = new Map<string, RenderTask[]>();
    for (const task of tasks) {
      const list = map.get(task.sku_id);
      if (list) list.push(task);
      else map.set(task.sku_id, [task]);
    }
    return map;
  }, [tasks]);

  const kpiStats = useMemo(() => {
    const completedSkus = skus.filter((s) => s.status === 'COMPLETED').length;
    const completedTasks = tasks.filter((t) => t.status === 'COMPLETED').length;
    const enabledItems = marketItems.filter((i) => i.enabled).length;
    const bySource = {
      lovart: { total: 0, enabled: 0 },
      tapnow: { total: 0, enabled: 0 },
      libtv: { total: 0, enabled: 0 },
      ecommerce: { total: 0, enabled: 0 },
    };
    for (const item of marketItems) {
      const bucket = bySource[item.source];
      if (bucket) {
        bucket.total += 1;
        if (item.enabled) bucket.enabled += 1;
      }
    }
    return {
      totalSkus: skus.length,
      completedSkus,
      completedTasks,
      totalTasks: tasks.length,
      enabledItems,
      totalItems: marketItems.length,
      bySource,
    };
  }, [skus, tasks, marketItems]);

  const recentSkus = useMemo(() => {
    return [...skus]
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
      .slice(0, 6);
  }, [skus]);

  const engineLabel = useMemo(() => {
    return (
      engineConfig.effective_image_mode ||
      (engineConfig.execution_engine === 'gemini_cloud'
        ? 'Cloud Flagship'
        : 'Local ComfyUI')
    );
  }, [engineConfig]);

  const handleInsertCapsule = (capsule: SkillCapsule) => {
    setPrompt((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return capsule.snippet;
      if (trimmed.includes(capsule.slashCommand)) return trimmed;
      return `${trimmed} ${capsule.snippet}`;
    });
  };

  const handleExecuteCommand = async () => {
    const trimmed = prompt.trim();
    const skuContext = targetSku
      ? `@${targetSku.sku_code} ${targetSku.product_name}`
      : '';

    if (mode === 'batch') {
      setNewSkuModalOpen(true);
      if (trimmed) {
        setNotice({
          type: 'info',
          text: `已打开批量任务建单 · ${trimmed.slice(0, 36)}`,
        });
      }
      return;
    }

    if (mode === 'studio') {
      if (bestStudioTask) {
        openStudioForTask(bestStudioTask.id);
      } else {
        openWorkspaceTab('studio', targetSku?.id ?? null);
      }
      if (trimmed) {
        setNotice({ type: 'info', text: `已进入图像精修 · ${trimmed.slice(0, 36)}` });
      }
      return;
    }

    if (mode === 'video') {
      let tab: 'script' | 'continuity' | 'optics-reshoot' | 'timeline-proposal' =
        'script';
      if (/连续|角色|空景|防串/.test(trimmed)) tab = 'continuity';
      else if (/光学|镜头|布光|重拍/.test(trimmed)) tab = 'optics-reshoot';
      else if (/时间轴|配音|静音|提案/.test(trimmed)) tab = 'timeline-proposal';
      openVideoDirector(tab, targetSku?.id ?? null);
      return;
    }

    if (mode === 'copilot') {
      const finalPrompt = [skuContext, trimmed || '/ecommerce-strategy 梳理当前商品视觉与转化策略']
        .filter(Boolean)
        .join(' ');
      openCopilot({ prompt: finalPrompt });
      return;
    }

    // mode === 'workflow'
    if (!targetSku) {
      setNotice({
        type: 'info',
        text: '请先新建 SKU 再生成工作流',
      });
      setNewSkuModalOpen(true);
      return;
    }

    const effectivePrompt =
      trimmed ||
      `为 ${targetSku.product_name} 构建跨境电商主图、场景图与微距细节工作流`;

    setSubmitting(true);
    try {
      const result = await generateWorkflowByPrompt(
        targetSku.id,
        effectivePrompt,
        'replace',
        false
      );
      openCanvasForSku(targetSku.id);
      if (result) {
        setNotice({
          type: 'info',
          text: `已生成工作流「${result.workflow_name}」`,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplyBlueprint = async (blueprintId: string) => {
    if (!targetSku) {
      setNotice({
        type: 'info',
        text: '请先新建 SKU 再套用模板',
      });
      setNewSkuModalOpen(true);
      return;
    }
    setApplyingBlueprintId(blueprintId);
    try {
      const result = await applyWorkflowBlueprint(
        targetSku.id,
        blueprintId,
        'replace',
        false
      );
      openCanvasForSku(targetSku.id);
      if (result) {
        setNotice({
          type: 'info',
          text: `已套用模板「${result.workflow_name}」`,
        });
      }
    } finally {
      setApplyingBlueprintId(null);
    }
  };

  const handleJumpMarketplace = (source: MarketplaceSource | 'all') => {
    setPendingMarketplaceSourceFilter(source);
    setActiveView('marketplace');
  };

  const handleLaunchPillar = (source: MarketplaceSource) => {
    if (source === 'lovart') {
      if (bestStudioTask) openStudioForTask(bestStudioTask.id);
      else openWorkspaceTab('studio', targetSku?.id ?? null);
      return;
    }
    if (source === 'tapnow') {
      if (targetSku) openCanvasForSku(targetSku.id);
      else openWorkspaceTab('workflow');
      return;
    }
    if (source === 'libtv') {
      openVideoDirector('script', targetSku?.id ?? null);
      return;
    }
    setSmartOpsTab('ops');
    setActiveView('smart-ops');
  };

  const threeHouseSources: ReadonlyArray<MarketplaceSource> = [
    'lovart',
    'tapnow',
    'libtv',
  ];

  const ecommerceMeta = MARKETPLACE_SOURCE_META.ecommerce;
  const hasQueueActivity = queue.activeJobs > 0 || queue.queuedJobs > 0;

  return (
    <PageShell ariaLabel="首页">
      {/* 1. Editorial Creation Command Canvas */}
      <SurfaceCard
        padding="lg"
        className="relative overflow-hidden"
        data-testid="home-hero-command"
      >
        <div className="mx-auto max-w-4xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="font-display text-lg font-semibold tracking-tight text-[var(--ef-ink)] sm:text-xl">
              输入指令，启动跨境视觉生产
            </h1>

            <Select
              aria-label="选择目标 SKU"
              data-testid="home-sku-select"
              inputSize="sm"
              className="w-48 sm:w-56"
              value={targetSku?.id ?? ''}
              onChange={(e) => setSelectedSkuId(e.target.value || null)}
            >
              {skus.length === 0 ? (
                <option value="">暂无 SKU</option>
              ) : (
                skus.map((sku) => (
                  <option key={sku.id} value={sku.id}>
                    @{sku.sku_code} · {sku.product_name}
                  </option>
                ))
              )}
            </Select>
          </div>

          <SegmentedTabs
            ariaLabel="创作指令模式"
            items={CREATION_MODE_TABS}
            value={mode}
            onChange={setMode}
            size="md"
          />

          <div className="rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-3 transition-colors focus-within:border-[var(--ef-accent)] focus-within:ring-2 focus-within:ring-[var(--ef-accent-border)]">
            <textarea
              data-testid="home-command-input"
              aria-label="创作指令输入框"
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleExecuteCommand();
                }
              }}
              placeholder={MODE_META[mode].placeholder}
              className="w-full resize-none bg-transparent text-sm leading-relaxed text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:outline-none"
            />

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border)] pt-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {SKILL_CAPSULES.map((capsule) => (
                  <button
                    key={capsule.id}
                    type="button"
                    data-testid={`home-skill-capsule-${capsule.id}`}
                    onClick={() => handleInsertCapsule(capsule)}
                    className="ef-spring inline-flex h-6 items-center gap-1 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
                  >
                    <span className="font-mono-tabular text-[var(--ef-ink-muted)]">
                      /
                    </span>
                    <span>{capsule.label}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                {prompt.trim() && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setPrompt('')}
                  >
                    清空
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="sm"
                  pill
                  loading={submitting}
                  data-testid="home-command-submit"
                  rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                  onClick={() => void handleExecuteCommand()}
                >
                  {MODE_META[mode].ctaLabel}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </SurfaceCard>

      {/* 2. Quick-Launch Production Strip */}
      <section aria-label="快速开始" className="space-y-3">
        <SectionHeader title="快速开始" icon={Sparkles} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {/* Card 1: 批量任务 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                <FolderPlus className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-[var(--ef-ink)]">
                  批量任务
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  多 SKU 建单与批量出图
                </p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="xs"
              data-testid="home-quick-launch-batch"
              rightIcon={<ArrowUpRight className="h-3 w-3" />}
              onClick={() => setNewSkuModalOpen(true)}
            >
              新建 SKU
            </Button>
          </SurfaceCard>

          {/* Card 2: 工作流 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                <GitBranch className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-[var(--ef-ink)]">
                  工作流
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  DAG 编排与 0 扣费预演
                </p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="xs"
              data-testid="home-quick-launch-canvas"
              rightIcon={<ArrowUpRight className="h-3 w-3" />}
              onClick={() =>
                targetSku
                  ? openCanvasForSku(targetSku.id)
                  : openWorkspaceTab('workflow')
              }
            >
              打开画布
            </Button>
          </SurfaceCard>

          {/* Card 3: 电商模板 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3 sm:col-span-2 lg:col-span-1"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                  <Layers className="h-4 w-4" />
                </span>
                <Badge variant="neutral" mono>
                  {BUILTIN_WORKFLOW_BLUEPRINTS.length}
                </Badge>
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[var(--ef-ink)]">
                  电商模板
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  预置蓝图一键建流
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {BUILTIN_WORKFLOW_BLUEPRINTS.map((bp) => (
                <button
                  key={bp.id}
                  type="button"
                  disabled={applyingBlueprintId === bp.id}
                  data-testid={`home-blueprint-${bp.id}`}
                  onClick={() => void handleApplyBlueprint(bp.id)}
                  className="ef-spring inline-flex h-6 items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] disabled:opacity-50"
                  title={bp.name}
                >
                  <span>{bp.badge}</span>
                </button>
              ))}
            </div>
          </SurfaceCard>

          {/* Card 4: 图像精修 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                <Sliders className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-[var(--ef-ink)]">
                  图像精修
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  去背景、翻译与 4K 超分
                </p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="xs"
              data-testid="home-quick-launch-studio"
              rightIcon={<ArrowUpRight className="h-3 w-3" />}
              onClick={() =>
                bestStudioTask
                  ? openStudioForTask(bestStudioTask.id)
                  : openWorkspaceTab('studio', targetSku?.id ?? null)
              }
            >
              进入精修
            </Button>
          </SurfaceCard>

          {/* Card 5: 视频导演 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                <Clapperboard className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-[var(--ef-ink)]">
                  视频导演
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  分镜、连续性与四轨剪辑
                </p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="xs"
              data-testid="home-quick-launch-video"
              rightIcon={<ArrowUpRight className="h-3 w-3" />}
              onClick={() => openVideoDirector('script', targetSku?.id ?? null)}
            >
              打开导演台
            </Button>
          </SurfaceCard>
        </div>
      </section>

      {/* 3. Capability Pillars + Cross-Border Engine */}
      <section aria-label="能力体系" className="space-y-3">
        <SectionHeader
          title="能力体系"
          icon={Compass}
          actions={
            <Button
              variant="ghost"
              size="xs"
              rightIcon={<ArrowRight className="h-3 w-3" />}
              onClick={() => handleJumpMarketplace('all')}
            >
              全部 {kpiStats.totalItems} 项
            </Button>
          }
        />

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {threeHouseSources.map((sourceId) => {
            const meta = MARKETPLACE_SOURCE_META[sourceId];
            const counts = kpiStats.bySource[sourceId];
            return (
              <SurfaceCard
                key={sourceId}
                variant="default"
                padding="md"
                data-testid={`home-capability-${sourceId}`}
                className="flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate text-sm font-semibold text-[var(--ef-ink)]">
                      {meta.title}
                    </h3>
                    <Badge variant="neutral" dot="verified" mono>
                      {counts.enabled}/{counts.total}
                    </Badge>
                  </div>
                  <p className="truncate text-xs text-[var(--ef-ink-muted)]">
                    {meta.tagline}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[var(--ef-divider)] pt-2.5">
                  <Button
                    variant="ghost"
                    size="xs"
                    data-testid={`home-capability-browse-${sourceId}`}
                    onClick={() => handleJumpMarketplace(sourceId)}
                  >
                    查看 ({counts.total})
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    leftIcon={<Play className="h-3 w-3" />}
                    data-testid={`home-capability-launch-${sourceId}`}
                    onClick={() => handleLaunchPillar(sourceId)}
                  >
                    立即使用
                  </Button>
                </div>
              </SurfaceCard>
            );
          })}
        </div>

        {/* Dedicated Cross-Border E-Commerce Engine Bar */}
        <SurfaceCard
          variant="subtle"
          padding="sm"
          data-testid="home-capability-ecommerce"
          className="flex flex-col justify-between gap-3 md:flex-row md:items-center"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)]">
              <Globe className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-[var(--ef-ink)]">
                  {ecommerceMeta.title}
                </h3>
                <Badge variant="neutral" dot="verified" mono>
                  {kpiStats.bySource.ecommerce.enabled}/
                  {kpiStats.bySource.ecommerce.total}
                </Badge>
              </div>
              <p className="truncate text-xs text-[var(--ef-ink-muted)]">
                {ecommerceMeta.tagline}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="xs"
              data-testid="home-capability-browse-ecommerce"
              onClick={() => handleJumpMarketplace('ecommerce')}
            >
              查看 ({kpiStats.bySource.ecommerce.total})
            </Button>
            <Button
              variant="primary"
              size="xs"
              leftIcon={<Play className="h-3 w-3" />}
              data-testid="home-capability-launch-ecommerce"
              onClick={() => handleLaunchPillar('ecommerce')}
            >
              智能运营
            </Button>
          </div>
        </SurfaceCard>
      </section>

      {/* 4. Live Workspace KPI Strip + Recent Projects */}
      <section aria-label="工作空间指标与最近项目" className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile
            testId="home-kpi-skus"
            label="SKU"
            value={kpiStats.totalSkus}
            dot="accent"
            hint={
              kpiStats.totalSkus > 0
                ? `已完成 ${kpiStats.completedSkus}`
                : undefined
            }
            onClick={() => openWorkspaceTab('batch')}
          />
          <MetricTile
            testId="home-kpi-tasks"
            label="已出图"
            value={kpiStats.completedTasks}
            delta={`/${kpiStats.totalTasks}`}
            dot="verified"
            hint={
              hasQueueActivity
                ? `运行 ${queue.activeJobs} · 排队 ${queue.queuedJobs}`
                : undefined
            }
            onClick={() => openWorkspaceTab('batch')}
          />
          <MetricTile
            testId="home-kpi-skills"
            label="已启用能力"
            value={kpiStats.enabledItems}
            delta={`/${kpiStats.totalItems}`}
            dot="accent"
            onClick={() => handleJumpMarketplace('all')}
          />
          <MetricTile
            testId="home-kpi-engine"
            label="算力引擎"
            value={engineLabel}
            dot="muted"
            valueClassName="text-lg truncate"
            hint={engineConfig.default_image_model || undefined}
            onClick={() => setActiveView('settings')}
          />
        </div>

        <SectionHeader
          title="最近项目"
          icon={Boxes}
          actions={
            <>
              <Button
                variant="ghost"
                size="xs"
                leftIcon={<Palette className="h-3 w-3" />}
                data-testid="home-link-brands"
                onClick={() => openWorkspaceTab('brands')}
              >
                品牌套件
              </Button>
              <Button
                variant="ghost"
                size="xs"
                rightIcon={<ArrowRight className="h-3 w-3" />}
                data-testid="home-link-batch"
                onClick={() => openWorkspaceTab('batch')}
              >
                批量任务
              </Button>
            </>
          }
        />

        {recentSkus.length === 0 ? (
          <EmptyState
            icon={ImageIcon}
            title="暂无 SKU"
            actions={
              <>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<FolderPlus className="h-3.5 w-3.5" />}
                  onClick={() => setNewSkuModalOpen(true)}
                >
                  新建 SKU
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<Store className="h-3.5 w-3.5" />}
                  onClick={() => handleJumpMarketplace('all')}
                >
                  应用市场
                </Button>
              </>
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {recentSkus.map((sku) => {
              const skuTasks = tasksBySku.get(sku.id) ?? [];
              const completedCount = skuTasks.filter(
                (t) => t.status === 'COMPLETED'
              ).length;
              const thumb = resolveSkuThumbnail(sku, skuTasks);
              const statusMeta = SKU_STATUS_META[sku.status] ?? {
                label: sku.status,
                dot: 'muted' as BadgeDot,
              };
              const skuStudioTask = resolveBestStudioTask(skuTasks, sku.id);
              const skuSubtitle =
                sku.selling_points.slice(0, 2).join(' · ') || sku.category;

              return (
                <SurfaceCard
                  key={sku.id}
                  variant="interactive"
                  padding="none"
                  data-testid={`home-recent-sku-${sku.id}`}
                  className="flex flex-col overflow-hidden"
                >
                  <div className="relative flex aspect-[16/9] w-full items-center justify-center overflow-hidden border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)]">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={sku.product_name}
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <ImageIcon
                        className="h-5 w-5 text-[var(--ef-ink-muted)]"
                        aria-hidden="true"
                      />
                    )}
                    <div className="absolute left-3 top-3 flex items-center gap-1.5">
                      <Badge
                        variant="neutral"
                        mono
                        className="bg-[var(--ef-glass-strong)] backdrop-blur-sm"
                      >
                        {sku.sku_code}
                      </Badge>
                    </div>
                    <div className="absolute right-3 top-3">
                      <Badge
                        variant="neutral"
                        dot={statusMeta.dot}
                        className="bg-[var(--ef-glass-strong)] backdrop-blur-sm"
                      >
                        {statusMeta.label}
                      </Badge>
                    </div>
                  </div>

                  <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                    <div className="min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="truncate text-sm font-semibold text-[var(--ef-ink)]">
                          {sku.product_name}
                        </h3>
                        <span className="font-mono-tabular shrink-0 text-[11px] text-[var(--ef-ink-muted)]">
                          {completedCount}/{skuTasks.length}
                        </span>
                      </div>
                      {skuSubtitle && (
                        <p className="mt-1 truncate text-xs text-[var(--ef-ink-muted)]">
                          {skuSubtitle}
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 border-t border-[var(--ef-divider)] pt-3">
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => openWorkspaceTab('batch', sku.id)}
                      >
                        批量任务
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => openCanvasForSku(sku.id)}
                      >
                        工作流
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() =>
                          skuStudioTask
                            ? openStudioForTask(skuStudioTask.id)
                            : openWorkspaceTab('studio', sku.id)
                        }
                      >
                        精修
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => openVideoDirector('script', sku.id)}
                      >
                        导演台
                      </Button>
                    </div>
                  </div>
                </SurfaceCard>
              );
            })}
          </div>
        )}
      </section>
    </PageShell>
  );
}
