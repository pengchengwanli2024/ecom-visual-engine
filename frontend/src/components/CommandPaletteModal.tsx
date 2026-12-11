import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Blocks,
  Brain,
  Camera,
  Clapperboard,
  CornerDownLeft,
  Cpu,
  Film,
  FolderOpen,
  GitBranch,
  Home,
  KeyRound,
  Layers,
  LayoutGrid,
  Moon,
  PackageCheck,
  Paintbrush,
  Palette,
  PlugZap,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Store,
  SunMoon,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import {
  MARKETPLACE_CATALOG,
  MARKETPLACE_KIND_LABELS,
  MARKETPLACE_SOURCE_META,
  navigateForMarketplaceTarget,
} from '../constants/marketplaceCatalog';
import {
  useWorkbenchStore,
  type EngineDrawerTab,
  type VideoDirectorTab,
  type WorkbenchView,
} from '../store/useWorkbenchStore';
import { applyTheme, getInitialTheme } from '../utils/theme';
import { SLASH_SKILLS } from './GlobalCopilotDrawer';
import { Badge } from './ui';

interface CommandItem {
  id: string;
  group:
    | '快捷指令'
    | '主模块'
    | '应用市场'
    | 'AI 融合技能'
    | '视频导演'
    | 'SKU 与品牌'
    | '系统设置';
  label: string;
  subtitle?: string;
  keywords: string;
  badge?: string;
  icon: typeof Search;
  run: () => void;
}

const COMMAND_GROUPS: ReadonlyArray<CommandItem['group']> = [
  '快捷指令',
  '主模块',
  '应用市场',
  'AI 融合技能',
  '视频导演',
  'SKU 与品牌',
  '系统设置',
];

function matchesFuzzyQuery(haystack: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const text = haystack.toLowerCase();
  if (text.includes(q)) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    return tokens.every((token) => matchesFuzzyQuery(text, token));
  }
  // Subsequence fallback for abbreviated queries
  let ti = 0;
  for (let qi = 0; qi < q.length; qi += 1) {
    const ch = q[qi];
    const found = text.indexOf(ch, ti);
    if (found === -1) return false;
    ti = found + 1;
  }
  return true;
}

export function CommandPaletteModal({
  open,
  onClose,
  onToggleTheme,
}: {
  open: boolean;
  onClose: () => void;
  onToggleTheme?: () => void;
}) {
  const {
    skus,
    tasks,
    brands,
    skills,
    selectedSkuId,
    evolutionProposals,
    setActiveView,
    setWorkspaceSubTab,
    openWorkspaceTab,
    setSmartOpsTab,
    setAssetHubTab,
    openVideoDirector,
    openCanvasForSku,
    openStudioForTask,
    openCopilot,
    setEngineDrawerOpen,
    setNewSkuModalOpen,
    setCollabDrawerOpen,
    setAuthModalOpen,
    openListingModal,
    applyWorkflowBlueprint,
    setNotice,
    retryAllFailed,
    runDreamEvolution,
  } = useWorkbenchStore();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const pendingProposals = useMemo(
    () => evolutionProposals.filter((p) => p.status === 'pending').length,
    [evolutionProposals]
  );

  const items = useMemo<CommandItem[]>(() => {
    const navGo = (view: WorkbenchView) => {
      setActiveView(view);
      onClose();
    };
    const videoGo = (tab: VideoDirectorTab) => {
      openVideoDirector(tab);
      onClose();
    };
    const settingsGo = (tab: EngineDrawerTab) => {
      setEngineDrawerOpen(true, tab);
      onClose();
    };

    const base: CommandItem[] = [
      // 9 Top-Level Modules + Settings
      {
        id: 'view_home',
        group: '主模块',
        label: '首页',
        subtitle: '创意入口与近期项目',
        keywords: 'home 首页 概览 启动',
        icon: Home,
        run: () => navGo('home'),
      },
      {
        id: 'view_smart_ops',
        group: '主模块',
        label: '智能运营',
        subtitle: '运营风控、经营测算、上架发布与增长技能',
        keywords: 'smart-ops 智能运营 风控 测算 毛利 补货 上架',
        icon: Activity,
        run: () => navGo('smart-ops'),
      },
      {
        id: 'ws_batch',
        group: '主模块',
        label: '批量任务',
        subtitle: 'SKU 批量生产看板与队列调度',
        keywords: 'batch 批量任务 看板 sku',
        icon: LayoutGrid,
        run: () => navGo('batch'),
      },
      {
        id: 'ws_brands',
        group: '主模块',
        label: '品牌套件',
        subtitle: '品牌色板、字体、布光与参考规则板',
        keywords: 'brand dna kit 品牌套件 情绪板',
        icon: Palette,
        run: () => navGo('brands'),
      },
      {
        id: 'ws_workflow',
        group: '主模块',
        label: '工作流',
        subtitle: 'DAG 节点编排与分镜流',
        keywords: 'workflow node 工作流 节点 编排 dag',
        icon: GitBranch,
        run: () => navGo('workflow'),
      },
      {
        id: 'ws_studio',
        group: '主模块',
        label: '图像精修',
        subtitle: '去背景、多语翻译与矢量排版',
        keywords: 'studio konva 图像精修 排版 去背景 翻译 重绘 inpaint outpaint rtl',
        icon: Paintbrush,
        run: () => navGo('studio'),
      },
      {
        id: 'ws_video',
        group: '主模块',
        label: '视频导演',
        subtitle: '分镜拆解、连续性资产、光学重拍与时间轴',
        keywords: 'video director storyboard hook timeline 视频导演 分镜 拉片 时间线',
        icon: Clapperboard,
        run: () => navGo('video'),
      },
      {
        id: 'view_marketplace',
        group: '主模块',
        label: '应用市场',
        subtitle: `${MARKETPLACE_CATALOG.length} 项融合技能、插件与模板`,
        keywords: 'marketplace skills plugins templates 应用市场 技能 插件 模板 lovart tapnow libtv',
        icon: Store,
        run: () => navGo('marketplace'),
      },
      {
        id: 'view_research',
        group: '主模块',
        label: '调研与数据',
        subtitle: '产品目录、竞品情报、素材库与链接提图',
        keywords: 'research library extractor 调研与数据 竞品情报 素材库 链接提图 产品目录',
        icon: FolderOpen,
        run: () => navGo('research'),
      },
      {
        id: 'view_settings',
        group: '主模块',
        label: '设置管理',
        subtitle: '系统设置 · 成员权限、节点库、技能、记忆与引擎',
        keywords: 'settings admin 设置管理 系统设置',
        icon: Settings,
        run: () => navGo('settings'),
      },

      // 4 Video Director Sub-Views
      {
        id: 'video_script',
        group: '视频导演',
        label: '视频导演 · 分镜拆解与剧本',
        keywords: 'video script storyboard hook breakdown 分镜 剧本 钩子 拉片',
        icon: Clapperboard,
        run: () => videoGo('script'),
      },
      {
        id: 'video_continuity',
        group: '视频导演',
        label: '视频导演 · 连续性资产与角色',
        keywords: 'video continuity character ledger ripple 连续性 资产 角色 三视图 防串锁',
        icon: Layers,
        run: () => videoGo('continuity'),
      },
      {
        id: 'video_optics_reshoot',
        group: '视频导演',
        label: '视频导演 · 四轮电影机与重拍',
        keywords: 'video optics camera lens lighting reshoot 电影机 光学 镜头 布光 重拍',
        icon: Camera,
        run: () => videoGo('optics-reshoot'),
      },
      {
        id: 'video_timeline_proposal',
        group: '视频导演',
        label: '视频导演 · 多轨时间轴与提案',
        keywords: 'video timeline audio proposal html pdf 时间轴 多轨 提案',
        icon: Film,
        run: () => videoGo('timeline-proposal'),
      },

      // Quick Actions
      {
        id: 'act_new_sku',
        group: '快捷指令',
        label: '新建 SKU',
        subtitle: '录入货源图与核心卖点',
        keywords: 'new create sku 新建 商品',
        icon: Plus,
        run: () => {
          onClose();
          setNewSkuModalOpen(true);
        },
      },
      {
        id: 'act_dream',
        group: '快捷指令',
        label: '整理团队 AI 记忆',
        subtitle: '沉淀质检反馈与品牌偏好',
        keywords: 'dream 记忆 做梦 consolidate memory',
        icon: Moon,
        run: () => {
          onClose();
          setEngineDrawerOpen(true, 'memory');
          void runDreamEvolution('dream_consolidation');
        },
      },
      {
        id: 'act_hermes',
        group: '快捷指令',
        label: '技能复盘与优化',
        subtitle: '升级现有技能或生成新技能',
        keywords: 'hermes evolution 进化 技能 复盘',
        icon: Sparkles,
        run: () => {
          onClose();
          setEngineDrawerOpen(true, 'memory');
          void runDreamEvolution('hermes_evolution');
        },
      },
      {
        id: 'act_retry_failed',
        group: '快捷指令',
        label: '重跑全部失败任务',
        keywords: 'retry failed 重跑 失败',
        icon: RotateCcw,
        run: () => {
          onClose();
          void retryAllFailed();
        },
      },
      {
        id: 'act_toggle_theme',
        group: '快捷指令',
        label: '切换浅色 / 深色主题',
        subtitle: 'Lovart Light ↔ TapNow Obsidian',
        keywords: 'theme dark light 主题 浅色 深色 暗黑',
        icon: SunMoon,
        run: () => {
          if (onToggleTheme) {
            onToggleTheme();
          } else {
            const docTheme =
              typeof document !== 'undefined'
                ? document.documentElement.dataset.theme
                : undefined;
            const current =
              docTheme === 'dark' || docTheme === 'light'
                ? docTheme
                : getInitialTheme();
            const next = current === 'light' ? 'dark' : 'light';
            applyTheme(next);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('ef:toggle-theme', { detail: { theme: next } })
              );
            }
          }
          onClose();
        },
      },
      {
        id: 'act_listing_release',
        group: '快捷指令',
        label: '上架发布',
        subtitle: '冻结快照、独立审批与平台提交',
        keywords: 'listing release ozon amazon tiktok 上架 发布 审批',
        icon: PackageCheck,
        run: () => {
          onClose();
          openListingModal();
        },
      },
      {
        id: 'act_collab',
        group: '快捷指令',
        label: '团队协作与批注',
        keywords: 'collab comments 协作 批注 评论',
        icon: Users,
        run: () => {
          onClose();
          setCollabDrawerOpen(true);
        },
      },
      {
        id: 'act_auth',
        group: '快捷指令',
        label: '账号登录 / 切换工作区',
        keywords: 'auth login account workspace 账号 登录 工作区 切换 密码',
        icon: KeyRound,
        run: () => {
          onClose();
          setAuthModalOpen(true);
        },
      },

      // Settings deep links
      {
        id: 'set_members',
        group: '系统设置',
        label: '设置 · 成员与权限 (RBAC)',
        keywords: 'members rbac roles 成员 权限',
        icon: Users,
        run: () => settingsGo('members'),
      },
      {
        id: 'set_nodes',
        group: '系统设置',
        label: '设置 · 节点模块库管理',
        keywords: 'nodes modules 节点 模块',
        icon: Blocks,
        run: () => settingsGo('nodes'),
      },
      {
        id: 'set_skills',
        group: '系统设置',
        label: `设置 · 技能与插件 (${skills.length})`,
        keywords: 'skills plugins 技能 插件',
        icon: Sparkles,
        run: () => settingsGo('skills'),
      },
      {
        id: 'set_memory',
        group: '系统设置',
        label:
          pendingProposals > 0
            ? `设置 · 记忆与自我进化 (${pendingProposals} 条待审提案)`
            : '设置 · 记忆与自我进化',
        keywords: 'memory evolution dream hermes 记忆 进化',
        icon: Brain,
        run: () => settingsGo('memory'),
      },
      {
        id: 'set_engine',
        group: '系统设置',
        label: '设置 · 渲染引擎与大模型',
        keywords: 'engine model gemini comfyui 引擎 模型',
        icon: Cpu,
        run: () => settingsGo('engine'),
      },
      {
        id: 'set_workflows',
        group: '系统设置',
        label: '设置 · ComfyUI 工作流模板',
        keywords: 'comfyui templates 工作流 模板',
        icon: Workflow,
        run: () => settingsGo('workflows'),
      },
      {
        id: 'set_oauth',
        group: '系统设置',
        label: '设置 · 外部集成 OAuth (GitHub / Notion / Shopify)',
        keywords: 'oauth github notion shopify 外部 集成',
        icon: KeyRound,
        run: () => settingsGo('oauth'),
      },
      {
        id: 'set_connectors',
        group: '系统设置',
        label: '设置 · MCP 与 Webhook 连接器',
        keywords: 'mcp webhook connectors 连接器 插件',
        icon: PlugZap,
        run: () => settingsGo('connectors'),
      },
    ];

    const activeSkuId = selectedSkuId ?? skus[0]?.id ?? null;
    const firstTaskIdForSku =
      (activeSkuId
        ? tasks.find((t) => t.sku_id === activeSkuId && Boolean(t.output_url))?.id ??
          tasks.find((t) => t.sku_id === activeSkuId)?.id
        : undefined) ?? null;

    const marketplaceItems: CommandItem[] = MARKETPLACE_CATALOG.map((item) => ({
      id: `mkt_${item.id}`,
      group: '应用市场',
      label: item.title_zh,
      subtitle: item.summary,
      badge: `${MARKETPLACE_SOURCE_META[item.source].label} · ${MARKETPLACE_KIND_LABELS[item.kind]}`,
      keywords: `${item.name} ${item.title_zh} ${item.slug} ${item.source} ${item.kind} ${item.capabilities.join(' ')} ${item.trigger_keywords.join(' ')}`,
      icon: Store,
      run: () => {
        onClose();
        void navigateForMarketplaceTarget(
          item.launch_target,
          {
            selectedSkuId,
            firstSkuId: skus[0]?.id ?? null,
            firstTaskIdForSku,
            setActiveView,
            setWorkspaceSubTab,
            openWorkspaceTab,
            setSmartOpsTab,
            setAssetHubTab,
            openCanvasForSku,
            openStudioForTask,
            openVideoDirector,
            openCopilot,
            setNewSkuModalOpen,
            applyWorkflowBlueprint,
            setNotice,
          },
          { itemTitle: item.title_zh }
        );
      },
    }));

    const slashSkillItems: CommandItem[] = SLASH_SKILLS.map((skill) => ({
      id: `skill_${skill.id}`,
      group: 'AI 融合技能',
      label: `${skill.command} · ${skill.label}`,
      subtitle: skill.desc,
      badge: skill.source,
      keywords: `${skill.id} ${skill.command} ${skill.label} ${skill.source} ${skill.desc}`,
      icon: Sparkles,
      run: () => {
        onClose();
        openCopilot({ prompt: `${skill.command} ${skill.defaultPrompt}` });
      },
    }));

    const skuItems: CommandItem[] = skus.map((sku) => ({
      id: `sku_${sku.id}`,
      group: 'SKU 与品牌',
      label: `${sku.sku_code} · ${sku.product_name}`,
      subtitle: `${sku.target_lang?.toUpperCase() || 'ZH'} · 打开工作流`,
      badge: 'SKU',
      keywords: `${sku.sku_code} ${sku.product_name} ${sku.selling_points.join(' ')}`,
      icon: GitBranch,
      run: () => {
        openCanvasForSku(sku.id);
        onClose();
      },
    }));

    const brandItems: CommandItem[] = brands.map((brand) => ({
      id: `brand_${brand.id}`,
      group: 'SKU 与品牌',
      label: `品牌 · ${brand.name}`,
      subtitle: brand.voice_tone?.slice(0, 2).join(' / ') || '打开品牌套件',
      badge: '品牌',
      keywords: `${brand.name} ${brand.tagline || ''} ${(brand.voice_tone || []).join(' ')} brand`,
      icon: Palette,
      run: () => {
        setActiveView('brands');
        setNotice({ type: 'info', text: `已定位品牌套件 · ${brand.name}` });
        onClose();
      },
    }));

    return [
      ...base,
      ...marketplaceItems,
      ...slashSkillItems,
      ...skuItems,
      ...brandItems,
    ];
  }, [
    skus,
    tasks,
    brands,
    selectedSkuId,
    skills.length,
    pendingProposals,
    setActiveView,
    setWorkspaceSubTab,
    openWorkspaceTab,
    setSmartOpsTab,
    setAssetHubTab,
    openVideoDirector,
    openCanvasForSku,
    openStudioForTask,
    openCopilot,
    setEngineDrawerOpen,
    setNewSkuModalOpen,
    setCollabDrawerOpen,
    setAuthModalOpen,
    openListingModal,
    applyWorkflowBlueprint,
    setNotice,
    retryAllFailed,
    runDreamEvolution,
    onToggleTheme,
    onClose,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return items;
    return items.filter((item) => {
      const searchable = `${item.label} ${item.subtitle ?? ''} ${item.badge ?? ''} ${item.keywords}`;
      return matchesFuzzyQuery(searchable, q);
    });
  }, [items, query]);

  const groupedFiltered = useMemo(() => {
    const sections: Array<{
      groupName: CommandItem['group'];
      items: Array<{ item: CommandItem; flatIndex: number }>;
    }> = [];
    let flatIndex = 0;
    for (const groupName of COMMAND_GROUPS) {
      const groupItems = filtered.filter((i) => i.group === groupName);
      if (groupItems.length === 0) continue;
      sections.push({
        groupName,
        items: groupItems.map((item) => ({
          item,
          flatIndex: flatIndex++,
        })),
      });
    }
    return sections;
  }, [filtered]);

  const orderedFiltered = useMemo(
    () => groupedFiltered.flatMap((section) => section.items.map((entry) => entry.item)),
    [groupedFiltered]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((idx) =>
          orderedFiltered.length > 0 ? (idx + 1) % orderedFiltered.length : 0
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((idx) =>
          orderedFiltered.length > 0
            ? (idx - 1 + orderedFiltered.length) % orderedFiltered.length
            : 0
        );
      } else if (e.key === 'Enter' && orderedFiltered[activeIndex]) {
        e.preventDefault();
        orderedFiltered[activeIndex].run();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, orderedFiltered, activeIndex, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-[10vh] backdrop-blur-sm sm:pt-[12vh]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局快捷命令面板"
        onClick={(e) => e.stopPropagation()}
        className="ef-modal-enter mx-3 flex w-[calc(100%-24px)] max-w-[600px] flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--ef-border)] px-3.5 py-3 sm:px-4">
          <Search className="h-4 w-4 shrink-0 text-[var(--ef-ink-muted)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 10 个视图、应用市场、/技能、SKU 或系统动作..."
            className="min-w-0 flex-1 bg-transparent text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:outline-none sm:text-sm"
          />
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            aria-label="关闭命令面板"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[58vh] overflow-y-auto p-2">
          {orderedFiltered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--ef-ink-muted)]">
              未找到匹配的命令、技能或 SKU
            </div>
          ) : (
            groupedFiltered.map(({ groupName, items: groupItems }) => (
              <div key={groupName} className="mb-2 last:mb-0">
                <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink-muted)]">
                  <span>{groupName}</span>
                  <span className="font-mono-tabular text-[10px]">
                    {groupItems.length}
                  </span>
                </div>
                <div className="space-y-0.5">
                  {groupItems.map(({ item, flatIndex }) => {
                    const isSelected = flatIndex === activeIndex;
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(flatIndex)}
                        onClick={() => item.run()}
                        className={`flex w-full min-w-0 items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left transition-colors ${
                          isSelected
                            ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                            : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              isSelected ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-muted)]'
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-xs font-medium">
                                {item.label}
                              </span>
                              {item.badge && (
                                <Badge variant="neutral" className="hidden sm:inline-flex">
                                  {item.badge}
                                </Badge>
                              )}
                            </div>
                            {item.subtitle && (
                              <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                                {item.subtitle}
                              </div>
                            )}
                          </div>
                        </div>
                        {isSelected && (
                          <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2 text-[11px] text-[var(--ef-ink-muted)] sm:px-4">
          <span className="truncate">↑↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span className="shrink-0 font-mono-tabular">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
