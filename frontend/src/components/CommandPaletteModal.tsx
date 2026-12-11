import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Blocks,
  Brain,
  Calculator,
  Clapperboard,
  CornerDownLeft,
  Cpu,
  FolderOpen,
  GitBranch,
  KeyRound,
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
  Users,
  Workflow,
  X,
} from 'lucide-react';
import {
  useWorkbenchStore,
  type EngineDrawerTab,
  type WorkbenchView,
} from '../store/useWorkbenchStore';

interface CommandItem {
  id: string;
  group: '工作台视图' | '快捷指令' | 'SKU 工程' | '系统设置';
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
    const settingsGo = (tab: EngineDrawerTab) => {
      setEngineDrawerOpen(true, tab);
      onClose();
    };

    const base: CommandItem[] = [
      // Views
      {
        id: 'view_matrix',
        group: '工作台视图',
        label: '批量矩阵看板',
        subtitle: 'SKU 批次监控、队列调度与批量重跑',
        keywords: 'matrix 矩阵 看板 sku batch',
        icon: LayoutGrid,
        run: () => navGo('matrix'),
      },
      {
        id: 'view_canvas',
        group: '工作台视图',
        label: '节点工作流画布',
        subtitle: '14 类可扩展节点、连线编辑与试运行',
        keywords: 'canvas node 画布 节点 工作流 workflow',
        icon: GitBranch,
        run: () => navGo('canvas'),
      },
      {
        id: 'view_studio',
        group: '工作台视图',
        label: '精修与多语排版台',
        subtitle: 'Konva 矢量排版、多语 RTL 预设与局部重绘',
        keywords: 'studio konva 精修 排版 重绘 inpaint rtl',
        icon: Paintbrush,
        run: () => navGo('studio'),
      },
      {
        id: 'view_video',
        group: '工作台视图',
        label: '视频导演台',
        subtitle: '分镜推演、3s 钩子 A/B、4 维拉片、连续性锁与 4 轨时间线',
        keywords: 'video director storyboard hook timeline 视频 导演 分镜 拉片 时间线',
        icon: Clapperboard,
        run: () => navGo('video'),
      },
      {
        id: 'view_brands',
        group: '工作台视图',
        label: '品牌基因库',
        subtitle: '色板、镜头布光、字体与情绪板管理',
        keywords: 'brand dna 品牌 基因 情绪板',
        icon: Palette,
        run: () => navGo('brands'),
      },
      {
        id: 'view_assets',
        group: '工作台视图',
        label: 'AI 竞品调研与素材库',
        subtitle: '关键词洞察、链接提图与 SKU 文件夹归档',
        keywords: 'assets research 调研 竞品 素材 提图',
        icon: FolderOpen,
        run: () => navGo('assets'),
      },
      {
        id: 'view_commerce',
        group: '工作台视图',
        label: '经营测算与补货决策',
        subtitle: '贡献毛利、费率拆解与库存覆盖测算',
        keywords: 'commerce profit margin restock 经营 毛利 补货 库存',
        icon: Calculator,
        run: () => navGo('commerce'),
      },
      {
        id: 'view_intel',
        group: '工作台视图',
        label: '运营智能简报',
        subtitle: '产能、质检、队列风险与一键白名单执行',
        keywords: 'intel brief suggestion report 运营 智能 简报 建议 日报 质检 队列',
        icon: Sparkles,
        run: () => navGo('intel'),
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
      subtitle: `${sku.target_lang?.toUpperCase() || 'ZH'} · 在节点画布中打开`,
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
            placeholder="搜索视图、SKU、设置或动作..."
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
