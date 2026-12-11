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
  Paintbrush,
  Palette,
  PlugZap,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Store,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import {
  useWorkbenchStore,
  type EngineDrawerTab,
  type VideoDirectorTab,
  type WorkbenchView,
} from '../store/useWorkbenchStore';

interface CommandItem {
  id: string;
  group: '工作台视图' | '视频导演子视图' | '快捷指令' | 'SKU 工程' | '系统设置';
  label: string;
  subtitle?: string;
  keywords: string;
  icon: typeof Search;
  run: () => void;
}

export function CommandPaletteModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const {
    skus,
    skills,
    evolutionProposals,
    setActiveView,
    openVideoDirector,
    openCanvasForSku,
    setEngineDrawerOpen,
    setNewSkuModalOpen,
    setCollabDrawerOpen,
    setAuthModalOpen,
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
      // 8 Canonical Top-Level Views + Settings
      {
        id: 'view_home',
        group: '工作台视图',
        label: '首页工作台',
        subtitle: '创意指令栏、快捷启动卡、三平台能力与近期项目',
        keywords: 'home 首页 概览 工作台 启动 模板',
        icon: Home,
        run: () => navGo('home'),
      },
      {
        id: 'view_smart_ops',
        group: '工作台视图',
        label: '智能运营中心',
        subtitle: '运营简报与风控、经营测算与补货、上架发布、跨境增长技能',
        keywords: 'smart-ops intel commerce profit margin restock 智能运营 简报 风控 毛利 补货 上架',
        icon: Activity,
        run: () => navGo('smart-ops'),
      },
      {
        id: 'view_workspace',
        group: '工作台视图',
        label: '工作空间 · 批量任务工作台',
        subtitle: 'SKU 批次监控、队列调度与批量重跑',
        keywords: 'workspace matrix 工作空间 工作台 批量 矩阵 看板 sku batch',
        icon: LayoutGrid,
        run: () => navGo('workspace'),
      },
      {
        id: 'view_brands',
        group: '工作台视图',
        label: '工作空间 · 品牌基因库',
        subtitle: '色板、镜头布光、字体、情绪板与参考规则板管理',
        keywords: 'brand dna workspace 品牌 基因 情绪板 工作空间',
        icon: Palette,
        run: () => navGo('brands'),
      },
      {
        id: 'view_workflow',
        group: '工作台视图',
        label: '工作流画布',
        subtitle: 'DAG 节点编排、Agent 分镜模式、连线编辑与试运行',
        keywords: 'workflow canvas node 工作流 画布 节点 编排 dag',
        icon: GitBranch,
        run: () => navGo('workflow'),
      },
      {
        id: 'view_studio',
        group: '工作台视图',
        label: '图像精修台',
        subtitle: '去背景、多语文字翻译、Konva 矢量排版、局部重绘与扩图',
        keywords: 'studio konva 图像 精修 排版 去背景 翻译 重绘 inpaint outpaint rtl',
        icon: Paintbrush,
        run: () => navGo('studio'),
      },
      {
        id: 'view_video',
        group: '工作台视图',
        label: '视频导演台',
        subtitle: '分镜拆解、连续性资产、四轮电影机重拍与四轨时间轴',
        keywords: 'video director storyboard hook timeline 视频 导演 分镜 拉片 时间线',
        icon: Clapperboard,
        run: () => navGo('video'),
      },
      {
        id: 'view_marketplace',
        group: '工作台视图',
        label: '应用市场',
        subtitle: 'Lovart · TapNow · LibTV · 跨境电商 24 项技能、插件与模板',
        keywords: 'marketplace skills plugins templates 应用市场 技能 插件 模板 lovart tapnow libtv',
        icon: Store,
        run: () => navGo('marketplace'),
      },
      {
        id: 'view_research',
        group: '工作台视图',
        label: '调研与数据中心',
        subtitle: '产品文件夹、竞品情报、素材洞察与链接提图/视频',
        keywords: 'research assets extractor 调研 数据 竞品 素材 提图 文件夹',
        icon: FolderOpen,
        run: () => navGo('research'),
      },
      {
        id: 'view_settings',
        group: '工作台视图',
        label: '设置与管理中心',
        subtitle: '成员权限、节点库、技能、记忆进化与引擎',
        keywords: 'settings admin 设置 管理',
        icon: Settings,
        run: () => navGo('settings'),
      },

      // 4 Video Director Sub-Views
      {
        id: 'video_script',
        group: '视频导演子视图',
        label: '视频导演 · 分镜拆解与剧本',
        subtitle: '剧本拆解 · 3s 钩子 A/B · 4 维拉片',
        keywords: 'video script storyboard hook breakdown 分镜 剧本 钩子 拉片',
        icon: Clapperboard,
        run: () => videoGo('script'),
      },
      {
        id: 'video_continuity',
        group: '视频导演子视图',
        label: '视频导演 · 连续性资产与角色',
        subtitle: '角色三视图 · 空景双视角 · @Image1 防串锁',
        keywords: 'video continuity character ledger ripple 连续性 资产 角色 三视图 防串锁',
        icon: Layers,
        run: () => videoGo('continuity'),
      },
      {
        id: 'video_optics_reshoot',
        group: '视频导演子视图',
        label: '视频导演 · 四轮电影机与重拍',
        subtitle: '机身/镜头/光圈/3D 布光 · 单镜无损重拍',
        keywords: 'video optics camera lens lighting reshoot 电影机 光学 镜头 布光 重拍',
        icon: Camera,
        run: () => videoGo('optics-reshoot'),
      },
      {
        id: 'video_timeline_proposal',
        group: '视频导演子视图',
        label: '视频导演 · 多轨时间轴与提案',
        subtitle: '4 轨音画 -60dB 静音守卫 · 16:9 导演提案导出',
        keywords: 'video timeline audio proposal html pdf 时间轴 多轨 提案',
        icon: Film,
        run: () => videoGo('timeline-proposal'),
      },

      // Quick Actions
      {
        id: 'act_new_sku',
        group: '快捷指令',
        label: '新建 SKU 商品工程',
        subtitle: '录入货源图、竞品参考与核心卖点',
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
        subtitle: '沉淀近期质检反馈与品牌偏好为长期规则',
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
        subtitle: '基于质检与批注信号升级现有技能或生成新技能',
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
        label: '一键重跑全部失败格',
        subtitle: '重新派发所有质检拦截或渲染失败任务',
        keywords: 'retry failed 重跑 失败',
        icon: RotateCcw,
        run: () => {
          onClose();
          void retryAllFailed();
        },
      },
      {
        id: 'act_collab',
        group: '快捷指令',
        label: '打开团队协作与批注抽屉',
        subtitle: '查看在线成员、节点级评审批注与动态',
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
        label: '账号登录 / 切换成员角色',
        subtitle: '认领管理员密码或切换编辑/审校账号',
        keywords: 'auth login account 账号 登录 切换 密码',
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

    const skuItems: CommandItem[] = skus.map((sku) => ({
      id: `sku_${sku.id}`,
      group: 'SKU 工程',
      label: `${sku.sku_code} · ${sku.product_name}`,
      subtitle: `${sku.target_lang?.toUpperCase() || 'ZH'} · 在工作流画布中打开`,
      keywords: `${sku.sku_code} ${sku.product_name} ${sku.selling_points.join(' ')}`,
      icon: GitBranch,
      run: () => {
        openCanvasForSku(sku.id);
        onClose();
      },
    }));

    return [...base, ...skuItems];
  }, [
    skus,
    skills.length,
    pendingProposals,
    setActiveView,
    openVideoDirector,
    openCanvasForSku,
    setEngineDrawerOpen,
    setNewSkuModalOpen,
    setCollabDrawerOpen,
    setAuthModalOpen,
    retryAllFailed,
    runDreamEvolution,
    onClose,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q)) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [items, query]);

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
        setActiveIndex((idx) => (filtered.length > 0 ? (idx + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((idx) =>
          filtered.length > 0 ? (idx - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        filtered[activeIndex].run();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, filtered, activeIndex, onClose]);

  if (!open) return null;

  const groups: Array<CommandItem['group']> = [
    '快捷指令',
    '工作台视图',
    '视频导演子视图',
    'SKU 工程',
    '系统设置',
  ];

  let runningFlatIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="全局快捷命令面板"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)]"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--ef-border)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--ef-ink-muted)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 8 大模块、视频导演子视图、SKU、应用市场或设置..."
            className="flex-1 bg-transparent text-sm text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-subtle)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
            aria-label="关闭命令面板"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[56vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--ef-ink-muted)]">
              未找到匹配的命令或 SKU
            </div>
          ) : (
            groups.map((groupName) => {
              const groupItems = filtered.filter((i) => i.group === groupName);
              if (groupItems.length === 0) return null;
              return (
                <div key={groupName} className="mb-2 last:mb-0">
                  <div className="px-2.5 py-1.5 text-[11px] font-medium text-[var(--ef-ink-muted)]">
                    {groupName}
                  </div>
                  <div className="space-y-0.5">
                    {groupItems.map((item) => {
                      runningFlatIndex += 1;
                      const isSelected = runningFlatIndex === activeIndex;
                      const Icon = item.icon;
                      const currentIdx = runningFlatIndex;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setActiveIndex(currentIdx)}
                          onClick={() => item.run()}
                          className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                            isSelected
                              ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                              : 'text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isSelected ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-muted)]'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium">
                                {item.label}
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
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-2 text-[11px] text-[var(--ef-ink-muted)]">
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span className="font-mono-tabular">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
