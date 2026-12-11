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
  { id: 'batch', label: '批量建 SKU', icon: FolderPlus, testId: 'home-mode-batch' },
  { id: 'studio', label: '打开精修', icon: Wand2, testId: 'home-mode-studio' },
  { id: 'video', label: '视频导演', icon: Clapperboard, testId: 'home-mode-video' },
  { id: 'copilot', label: '召唤助手', icon: Bot, testId: 'home-mode-copilot' },
];

const MODE_META: Record<
  CreationMode,
  { placeholder: string; ctaLabel: string }
> = {
  workflow: {
    placeholder:
      '描述目标平台、图数或运镜节奏，例如：为当前 SKU 生成 Amazon 1 主图 + 2 场景 + 1 细节工作流…',
    ctaLabel: '生成工作流',
  },
  batch: {
    placeholder:
      '输入商品品类、目标站点或卖点关键词，立即打开批量新建 SKU 面板…',
    ctaLabel: '批量建 SKU',
  },
  studio: {
    placeholder:
      '输入精修需求（如去背景、多语翻译、4K 超分），直达选中任务画布…',
    ctaLabel: '进入图像精修',
  },
  video: {
    placeholder:
      '输入 15s 短视频主题、3s 钩子或镜头诉求，直达视频导演分镜台…',
    ctaLabel: '打开视频导演',
  },
  copilot: {
    placeholder:
      '输入任意 `/` 技能或跨境增长问题，由全局 AI 助手协同执行…',
    ctaLabel: '召唤助手',
  },
};

interface SkillCapsule {
  id: string;
  label: string;
  slashCommand: string;
  snippet: string;
  preferredMode: CreationMode;
}

const SKILL_CAPSULES: ReadonlyArray<SkillCapsule> = [
  {
    id: 'remove-bg',
    label: '去背景',
    slashCommand: '/visual-polish',
    snippet: '/visual-polish 去背景并保留主体质感与 RGBA 透明导出',
    preferredMode: 'studio',
  },
  {
    id: 'grid-storyboard',
    label: '九宫格分镜',
    slashCommand: '/grid-storyboard',
    snippet: '/grid-storyboard 3×3 九宫格一致多景别生成与切分',
    preferredMode: 'workflow',
  },
  {
    id: 'amazon-aplus',
    label: 'Amazon A+ 策略',
    slashCommand: '/ecom-amazon-aplus-kit',
    snippet: '/ecom-amazon-aplus-kit Amazon 纯白合规主图 + 5 屏常青 A+ 视觉证明',
    preferredMode: 'workflow',
  },
  {
    id: 'hook-ab',
    label: '3s 钩子 A/B',
    slashCommand: '/hook-ab-lab',
    snippet: '/hook-ab-lab 生成 3 组 0-3 秒钩子 A/B 并锁定中段演示复用',
    preferredMode: 'video',
  },
  {
    id: 'script-to-shot',
    label: '剧本拆解',
    slashCommand: '/script-to-shot',
    snippet: '/script-to-shot 将当前商品卖点拆解为 15s 结构化分镜表',
    preferredMode: 'video',
  },
  {
    id: 'pricing-cfo',
    label: '利润测算',
    slashCommand: '/pricing-cfo',
    snippet: '/pricing-cfo 测算多平台毛利率、盈亏广告上限与安全补货周期',
    preferredMode: 'copilot',
  },
];

const SKU_STATUS_META: Record<SkuStatus, { label: string; dot: BadgeDot }> = {
  COMPLETED: { label: '已完成', dot: 'verified' },
  RUNNING: { label: '渲染中', dot: 'accent' },
  PLANNING: { label: '策划中', dot: 'accent' },
  AWAITING_VIDEO: { label: '待审批视频', dot: 'accent' },
  FAILED: { label: '存在失败', dot: 'blocked' },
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
  const setWorkspaceSubTab = useWorkbenchStore((s) => s.setWorkspaceSubTab);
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
    const activeSkus = skus.filter(
      (s) => s.status === 'RUNNING' || s.status === 'PLANNING'
    ).length;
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
      activeSkus,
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
    const modeName =
      engineConfig.effective_image_mode ||
      (engineConfig.execution_engine === 'gemini_cloud'
        ? 'Cloud Flagship'
        : 'Local ComfyUI');
    return modeName;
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
          text: `已打开批量建 SKU · 参考指令：${trimmed.slice(0, 36)}`,
        });
      }
      return;
    }

    if (mode === 'studio') {
      if (bestStudioTask) {
        openStudioForTask(bestStudioTask.id);
      } else {
        setActiveView('studio');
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
        text: '请先新建 1 个商品 SKU，再由指令自动编排工作流画布',
      });
      setNewSkuModalOpen(true);
      return;
    }

    const effectivePrompt =
      trimmed ||
      `为 ${targetSku.product_name} 构建高点击跨境电商主图、场景图与微距细节工作流`;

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
        text: '请先新建 1 个商品 SKU，再一键套用电商工作流模板',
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
      else setActiveView('studio');
      return;
    }
    if (source === 'tapnow') {
      if (targetSku) openCanvasForSku(targetSku.id);
      else setActiveView('workflow');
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

  return (
    <PageShell
      title="首页"
      subtitle="跨境视觉创作与智能运营总控台"
      badge={
        <Badge variant="outline" dot="verified" mono>
          Studio 3.0
        </Badge>
      }
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Store className="h-3.5 w-3.5" />}
            onClick={() => handleJumpMarketplace('all')}
          >
            应用市场
          </Button>
          <Button
            variant="primary"
            size="sm"
            leftIcon={<FolderPlus className="h-3.5 w-3.5" />}
            onClick={() => setNewSkuModalOpen(true)}
          >
            新建批量任务
          </Button>
        </>
      }
    >
      {/* 1. Lovart-Style Editorial Creation Command Bar */}
      <SurfaceCard
        padding="lg"
        className="relative overflow-hidden"
        data-testid="home-hero-command"
      >
        <div className="mx-auto max-w-4xl space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Badge variant="neutral" dot="accent">
                  Lovart × TapNow × LibTV
                </Badge>
                <Badge variant="outline" mono>
                  {kpiStats.enabledItems}/{kpiStats.totalItems} 能力就绪
                </Badge>
              </div>
              <h2 className="font-display text-xl font-semibold tracking-tight text-[var(--ef-ink)] sm:text-2xl">
                一句指令，编排跨境视觉、分镜与运营交付
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] font-medium text-[var(--ef-ink-muted)]">
                @SKU 上下文
              </span>
              <Select
                aria-label="选择目标 SKU"
                data-testid="home-sku-select"
                inputSize="sm"
                className="w-48 sm:w-56"
                value={targetSku?.id ?? ''}
                onChange={(e) => setSelectedSkuId(e.target.value || null)}
              >
                {skus.length === 0 ? (
                  <option value="">暂无 SKU（执行时新建）</option>
                ) : (
                  skus.map((sku) => (
                    <option key={sku.id} value={sku.id}>
                      @{sku.sku_code} · {sku.product_name}
                    </option>
                  ))
                )}
              </Select>
            </div>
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
                <span className="text-[11px] font-medium text-[var(--ef-ink-muted)]">
                  / 快捷技能
                </span>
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

      {/* 2. TapNow-Style Multi-Entry Creation Strip (5 Quick-Launch Cards) */}
      <section aria-label="快捷创作入口" className="space-y-3">
        <SectionHeader
          title="多入口快速创作"
          meta="5 种工作流起点 · 一键直达生产画布"
          icon={Sparkles}
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {/* Card 1: 新建批量任务 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                  <FolderPlus className="h-4 w-4" />
                </span>
                <Badge variant="neutral" mono>
                  BATCH
                </Badge>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--ef-ink)]">
                  新建批量任务
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  多 SKU 建单、卖点导入与批量策划出图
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
              立即建单
            </Button>
          </SurfaceCard>

          {/* Card 2: 新建节点画布 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                  <GitBranch className="h-4 w-4" />
                </span>
                <Badge variant="neutral" mono>
                  DAG
                </Badge>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--ef-ink)]">
                  新建节点画布
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  双模态连线编排与 0 扣费手动预演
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
                  : setActiveView('workflow')
              }
            >
              打开画布
            </Button>
          </SurfaceCard>

          {/* Card 3: 从电商模板建工作流 */}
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
                <Badge variant="accent" mono>
                  {BUILTIN_WORKFLOW_BLUEPRINTS.length} 模板
                </Badge>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--ef-ink)]">
                  从电商模板建工作流
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  点击预置蓝图直接生成完整节点流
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
                  title={bp.description}
                >
                  <span>{bp.badge}</span>
                </button>
              ))}
            </div>
          </SurfaceCard>

          {/* Card 4: 图像精修与抠图 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                  <Sliders className="h-4 w-4" />
                </span>
                <Badge variant="neutral" mono>
                  STUDIO
                </Badge>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--ef-ink)]">
                  图像精修与抠图
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  透明去背景、多语翻译、局部重绘与 2x PNG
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
                  : setActiveView('studio')
              }
            >
              进入精修
            </Button>
          </SurfaceCard>

          {/* Card 5: 导演分镜台 */}
          <SurfaceCard
            variant="interactive"
            padding="sm"
            className="flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                  <Clapperboard className="h-4 w-4" />
                </span>
                <Badge variant="neutral" mono>
                  VIDEO
                </Badge>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--ef-ink)]">
                  导演分镜台
                </h3>
                <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
                  剧本拆解、连续性锁、光学重拍与四轨时间轴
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

      {/* 3. Absorbed Three-House Capabilities Showcase + Cross-Border Engine */}
      <section aria-label="三家融合能力体系" className="space-y-3">
        <SectionHeader
          title="三家融合能力体系"
          meta="实时同步应用市场启用状态"
          icon={Compass}
          actions={
            <Button
              variant="ghost"
              size="xs"
              rightIcon={<ArrowRight className="h-3 w-3" />}
              onClick={() => handleJumpMarketplace('all')}
            >
              浏览全部 {kpiStats.totalItems} 项能力
            </Button>
          }
        />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {threeHouseSources.map((sourceId) => {
            const meta = MARKETPLACE_SOURCE_META[sourceId];
            const counts = kpiStats.bySource[sourceId];
            return (
              <SurfaceCard
                key={sourceId}
                variant="default"
                padding="md"
                data-testid={`home-capability-${sourceId}`}
                className="flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-[var(--ef-ink)]">
                          {meta.title}
                        </h3>
                        <Badge variant="outline" mono>
                          {meta.version}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-[var(--ef-ink-muted)]">
                        {meta.tagline}
                      </p>
                    </div>
                    <Badge variant="neutral" dot="verified" mono>
                      {counts.enabled}/{counts.total}
                    </Badge>
                  </div>

                  <ul className="space-y-1.5 border-t border-[var(--ef-divider)] pt-3">
                    {meta.featuredCapabilities.map((cap) => (
                      <li
                        key={cap}
                        className="flex items-center gap-2 text-xs text-[var(--ef-ink-secondary)]"
                      >
                        <span
                          aria-hidden="true"
                          className="h-1 w-1 shrink-0 rounded-full bg-[var(--ef-ink-muted)]"
                        />
                        <span className="truncate">{cap}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[var(--ef-divider)] pt-3">
                  <Button
                    variant="ghost"
                    size="xs"
                    data-testid={`home-capability-browse-${sourceId}`}
                    onClick={() => handleJumpMarketplace(sourceId)}
                  >
                    查看 {meta.label} ({counts.total})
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
          padding="md"
          data-testid="home-capability-ecommerce"
          className="flex flex-col justify-between gap-3 md:flex-row md:items-center"
        >
          <div className="flex min-w-0 items-start gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)]">
              <Globe className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--ef-ink)]">
                  {ecommerceMeta.title}
                </h3>
                <Badge variant="outline" mono>
                  {ecommerceMeta.version}
                </Badge>
                <Badge variant="neutral" dot="verified" mono>
                  已启用 {kpiStats.bySource.ecommerce.enabled}/
                  {kpiStats.bySource.ecommerce.total}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-[var(--ef-ink-muted)]">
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
              查看电商引擎 ({kpiStats.bySource.ecommerce.total})
            </Button>
            <Button
              variant="primary"
              size="xs"
              leftIcon={<Play className="h-3 w-3" />}
              data-testid="home-capability-launch-ecommerce"
              onClick={() => handleLaunchPillar('ecommerce')}
            >
              进入智能运营
            </Button>
          </div>
        </SurfaceCard>
      </section>

      {/* 4. Live Workspace KPI Strip + Recent Workspace Projects */}
      <section aria-label="工作空间指标与最近项目" className="space-y-4">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <MetricTile
            testId="home-kpi-skus"
            label="SKU 数量"
            value={kpiStats.totalSkus}
            dot="accent"
            hint={`已完成 ${kpiStats.completedSkus} · 进行中 ${kpiStats.activeSkus}`}
            onClick={() => {
              setWorkspaceSubTab('batch');
              setActiveView('workspace');
            }}
          />
          <MetricTile
            testId="home-kpi-tasks"
            label="已出图任务"
            value={kpiStats.completedTasks}
            delta={`/${kpiStats.totalTasks}`}
            dot="verified"
            hint={`运行中 ${queue.activeJobs} · 排队 ${queue.queuedJobs}`}
            onClick={() => {
              setWorkspaceSubTab('batch');
              setActiveView('workspace');
            }}
          />
          <MetricTile
            testId="home-kpi-skills"
            label="已启用技能"
            value={kpiStats.enabledItems}
            delta={`/${kpiStats.totalItems}`}
            dot="accent"
            hint="Lovart · TapNow · LibTV · 跨境电商"
            onClick={() => handleJumpMarketplace('all')}
          />
          <MetricTile
            testId="home-kpi-engine"
            label="模型算力引擎"
            value={engineLabel}
            dot="muted"
            valueClassName="text-lg truncate"
            hint={engineConfig.default_image_model || '默认本地预览管线'}
            onClick={() => setActiveView('settings')}
          />
        </div>

        <SectionHeader
          title="最近工作空间项目"
          meta={
            recentSkus.length > 0
              ? `展示最近 ${recentSkus.length} 个商品 SKU`
              : '暂无商品项目'
          }
          icon={Boxes}
          actions={
            <Button
              variant="ghost"
              size="xs"
              rightIcon={<ArrowRight className="h-3 w-3" />}
              onClick={() => {
                setWorkspaceSubTab('batch');
                setActiveView('workspace');
              }}
            >
              全部工作空间
            </Button>
          }
        />

        {recentSkus.length === 0 ? (
          <EmptyState
            icon={ImageIcon}
            title="还没有商品 SKU 项目"
            description="新建首个 SKU 导入货源图与卖点，或先在应用市场启用所需技能与工作流模板。"
            actions={
              <>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<FolderPlus className="h-3.5 w-3.5" />}
                  onClick={() => setNewSkuModalOpen(true)}
                >
                  新建商品 SKU
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<Store className="h-3.5 w-3.5" />}
                  onClick={() => handleJumpMarketplace('all')}
                >
                  浏览应用市场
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
                      <div className="flex flex-col items-center gap-1.5 text-[var(--ef-ink-muted)]">
                        <ImageIcon className="h-5 w-5" aria-hidden="true" />
                        <span className="text-[11px]">待生成视觉产物</span>
                      </div>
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
                          {completedCount}/{skuTasks.length} 产物
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-[var(--ef-ink-muted)]">
                        {sku.selling_points.slice(0, 2).join(' · ') ||
                          sku.category ||
                          '点击下方入口继续视觉生产'}
                      </p>
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 border-t border-[var(--ef-divider)] pt-3">
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => {
                          setSelectedSkuId(sku.id);
                          setWorkspaceSubTab('batch');
                          setActiveView('workspace');
                        }}
                      >
                        工作台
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
                            : (setSelectedSkuId(sku.id), setActiveView('studio'))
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
