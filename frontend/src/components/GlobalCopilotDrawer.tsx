import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  AtSign,
  BookmarkPlus,
  Bot,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Compass,
  FileWarning,
  Image as ImageIcon,
  Layers,
  Lightbulb,
  Loader2,
  Palette,
  ShieldCheck,
  Slash,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { Badge, Button, StarterCard } from './ui';
import {
  sendCopilotChat,
  type CopilotActionItem,
  type CopilotPinnedRef,
  type CopilotRationaleItem,
  type CopilotTraceStep,
  type CopilotWizardAnswers,
} from '../api/copilot';
import {
  directPolishImage,
  extractVideoFrames,
  getProposalHtmlUrl,
  runComplianceAudit,
  runRippleCheck,
  sliceGridImage,
} from '../api/creative';
import {
  normalizeView,
  useWorkbenchStore,
  type SmartOpsTab,
  type VideoDirectorTab,
  type WorkbenchView,
} from '../store/useWorkbenchStore';
import type { DirectPolishExtendedOperation } from '../types/workbench';

interface ChatEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  isError?: boolean;
  rationale?: CopilotRationaleItem[];
  actions?: CopilotActionItem[];
  followUps?: string[];
  traceSteps?: CopilotTraceStep[];
  placeholderFacts?: string[];
  skillUsed?: { id: string; label: string } | null;
  wizardSummary?: CopilotWizardAnswers | null;
  mode?: 'live-llm' | 'local-advisor';
  contextLabel?: string;
}

type SkillSourceTag = 'Lovart' | 'TapNow' | 'LibTV' | '跨境电商';

interface SlashSkillDef {
  id: string;
  command: string;
  label: string;
  source: SkillSourceTag;
  desc: string;
  defaultPrompt: string;
  directExecute?: {
    kind: string;
    payload?: Record<string, unknown>;
  };
}

const SOURCE_TAG_STYLES: Record<SkillSourceTag, string> = {
  Lovart:
    'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]',
  TapNow:
    'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]',
  LibTV:
    'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]',
  跨境电商:
    'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]',
};

export const SLASH_SKILLS: SlashSkillDef[] = [
  // Lovart (7)
  {
    id: 'ecommerce-strategy',
    command: '/ecommerce-strategy',
    label: '电商视觉策略师',
    source: 'Lovart',
    desc: '卖点转视觉证明格 + 平台合规隔离（启动 3 步向导）',
    defaultPrompt: '请按电商视觉策略师方法论，将当前 SKU 卖点映射为 10 格分镜视觉证明方案',
  },
  {
    id: 'promo-badges',
    command: '/promo-badges',
    label: '电商促销组件',
    source: 'Lovart',
    desc: '在独立矢量层添加可换角标、价签卡与卖点指引线',
    defaultPrompt: '帮我加一套 Ozon 俄语热卖角标和卢布价格卡',
  },
  {
    id: 'visual-polish',
    command: '/visual-polish',
    label: '质感清洗与直操精修',
    source: 'Lovart',
    desc: '直操优先：去背景 / 采色遮盖 / 抹字 / 调色清洗 → 2x 透明导出',
    defaultPrompt: '底图有瑕疵或原图残字，请给出不盲目重绘的确定性直操精修步骤',
  },
  {
    id: 'multi-size-safe-area',
    command: '/multi-size-safe-area',
    label: '多平台安全区延展',
    source: 'Lovart',
    desc: '先锁主视觉再延展 Ozon / Amazon / 小红书 / 直播透明区',
    defaultPrompt: '请给出当前商品延展到 Ozon、Amazon、小红书与直播贴片的安全区与尺寸规范',
  },
  {
    id: 'video-commercial',
    command: '/video-commercial',
    label: '商业短视频与抽帧',
    source: 'Lovart',
    desc: '15s 单主题分镜 + 产品 DNA 锁定 + 同源抽帧降级',
    defaultPrompt: '请为当前商品规划 15 秒商业种草短视频分镜与同源静帧降级策略',
  },
  {
    id: 'brand-vi-distill',
    command: '/brand-vi-distill',
    label: '品牌 VI 与技能蒸馏',
    source: 'Lovart',
    desc: '把当前品牌色板、字体、布光与参考规则板沉淀为团队 AI 技能',
    defaultPrompt: '请帮我把当前品牌套件与参考规则板蒸馏封装为可复用的团队 AI 技能',
  },
  {
    id: 'lovart-campaign-and-social',
    command: '/lovart-campaign-and-social',
    label: '社媒种草与大促套图',
    source: 'Lovart',
    desc: '小红书 / IG / 独立站连续叙事封面与活动视觉延展',
    defaultPrompt: '请为当前 SKU 设计一套 5 页社媒种草与大促转化连续叙事视觉方案',
  },
  // TapNow (5)
  {
    id: 'cinema-lens',
    command: '/cinema-lens',
    label: '电影机光学与 3D 布光',
    source: 'TapNow',
    desc: '四轮电影机/焦段/光圈/色温与 3D 球形光位光学导演指令',
    defaultPrompt: '请为当前 SKU 设计电影机机身、镜头焦段、光圈与 3D 布光色温光学参数方案',
  },
  {
    id: 'grid-storyboard',
    command: '/grid-storyboard',
    label: '九宫格多景别与角色铸造',
    source: 'TapNow',
    desc: '单图 3×3 九宫格一致多景别 + 角色三视图 + 确定性一键切分归档',
    defaultPrompt: '请规划当前 SKU 的 3×3 九宫格多景别一致性提示词，并给出九宫格一键切分方案',
  },
  {
    id: 'hook-ab-lab',
    command: '/hook-ab-lab',
    label: '3秒钩子 A/B 实验室',
    source: 'TapNow',
    desc: '0-3 秒痛点/微距/利益 3 组 A/B 钩子测投 + 中段卖点锁定复用',
    defaultPrompt: '请为当前 SKU 设计 3 组 0-3 秒高完播钩子 A/B 方案，锁定中段卖点复用',
  },
  {
    id: 'tapnow-code-video-pipeline',
    command: '/tapnow-code-video-pipeline',
    label: '数据驱动代码视频管线',
    source: 'TapNow',
    desc: '参数化价格/卖点卡片批量合成短视频片头与数据可视化镜头',
    defaultPrompt: '请为当前 SKU 规划数据驱动的参数化短视频模板，自动注入核心卖点与规格对比',
  },
  {
    id: 'tapnow-workflow-canvas',
    command: '/tapnow-workflow-canvas',
    label: '工作流画布 DAG 编排',
    source: 'TapNow',
    desc: '多节点串联编排（参考锁 → 规划 → 多语翻译 → 批量渲染 → 切分导出）',
    defaultPrompt: '请为当前 SKU 设计一条端到端工作流画布 DAG 节点链路并说明每个节点的输入输出',
  },
  // LibTV (6)
  {
    id: 'script-to-shot',
    command: '/script-to-shot',
    label: '剧本转结构化分镜表',
    source: 'LibTV',
    desc: '脚本自动拆解为编号镜位表（景别/运镜/光学/口播）+ 资产锁真',
    defaultPrompt: '请把当前 SKU 核心卖点拆解为 15 秒结构化分镜表，并绑定参考规则板主体一致锁',
  },
  {
    id: 'libtv-continuity-foundry',
    command: '/libtv-continuity-foundry',
    label: '连续性资产与角色铸造',
    source: 'LibTV',
    desc: '角色三视图、空景双视角与 @Image1 产品几何/防文字泄露锁定',
    defaultPrompt: '请帮我配置当前 SKU 的四维连续性资产账本（角色、空景双视角、@Image1 产品锁与色温）',
  },
  {
    id: 'plot-deduction',
    command: '/plot-deduction',
    label: '剧情推演与单镜重拍',
    source: 'LibTV',
    desc: '任意镜位向前/向后推演过渡镜 + 局部单镜重拍不破坏已过审镜头',
    defaultPrompt: '请说明如何对当前短视频分镜执行向前/向后剧情推演补镜与无损单镜重拍',
  },
  {
    id: 'libtv-audio-timeline-edit',
    command: '/libtv-audio-timeline-edit',
    label: '多轨音画时间轴剪辑',
    source: 'LibTV',
    desc: '4 轨视频/旁白/音乐/字幕编排 + 原声 -60dB 静音守卫与字幕安全区',
    defaultPrompt: '请规划当前短视频的四轨音画时间轴（旁白节奏、BGM Ducking、-60dB 原声静音与安全区）',
  },
  {
    id: 'libtv-director-treatment',
    command: '/libtv-director-treatment',
    label: '16:9 导演提案简报',
    source: 'LibTV',
    desc: '一键生成可审校打印的 16:9 商业导演提案 HTML / PDF',
    defaultPrompt: '请基于当前分镜与连续性资产梳理一份 16:9 商业导演提案结构并导出 HTML',
  },
  {
    id: 'libtv-agent-open-skills',
    command: '/libtv-agent-open-skills',
    label: '跨镜 Ripple 校验与自动修复',
    source: 'LibTV',
    desc: '联动检测卖点、色温、镜头漂移并生成一键修复动作',
    defaultPrompt: '请执行跨镜头 Ripple 一致性校验，排查卖点漂移与色温冲突并给出修复方案',
  },
  // Cross-Border E-Commerce (6)
  {
    id: 'pricing-cfo',
    command: '/pricing-cfo',
    label: '定价与毛利 CFO',
    source: '跨境电商',
    desc: '贡献毛利率、盈亏广告上限、平台扣点与智能补货测算',
    defaultPrompt: '请结合经营测算给出当前商品的定价、降本增毛利与补货安全天数建议',
  },
  {
    id: 'ecom-amazon-aplus-kit',
    command: '/ecom-amazon-aplus-kit',
    label: 'Amazon 纯白首图与 A+ 套件',
    source: '跨境电商',
    desc: '主图纯白合规占位 + 5 屏常青 A+ 模块卖点视觉证明',
    defaultPrompt: '请按 Amazon 美欧站规范规划 1 张纯白合规主图与 5 屏常青 A+ 详情图视觉方案',
  },
  {
    id: 'ecom-ozon-34-compliance',
    command: '/ecom-ozon-34-compliance',
    label: 'Ozon 俄区 3:4 合规套图',
    source: '跨境电商',
    desc: '3:4 竖图单品占比守卫 + 俄语字符长度与合规红线拦截',
    defaultPrompt: '请检查当前 SKU 是否符合 Ozon 俄区 3:4 主图规范与俄语合规要求，并给出优化方案',
  },
  {
    id: 'ecom-tiktok-hook-matrix',
    command: '/ecom-tiktok-hook-matrix',
    label: 'TikTok 爆款钩子矩阵',
    source: '跨境电商',
    desc: '9:16 竖屏强反差 3 秒开场 + UGC 真实体验转化脚本文案',
    defaultPrompt: '请为当前 SKU 设计 TikTok Shop 9:16 爆款带货短视频钩子矩阵与口播脚本',
  },
  {
    id: 'ecom-de-jp-localization',
    command: '/ecom-de-jp-localization',
    label: 'DE/JP/RU/AR 多语本地化',
    source: '跨境电商',
    desc: '德/日/俄/阿多语卖点翻译、膨胀字符防溢出校验与 RTL 排版适配',
    defaultPrompt: '请将当前 SKU 的主图卖点本地化适配至 DE/JP/RU/AR，并核对字符长度与 RTL 安全区',
  },
  {
    id: 'ecom-competitor-intel-to-batch',
    command: '/ecom-competitor-intel-to-batch',
    label: '竞品情报转批量生产',
    source: '跨境电商',
    desc: '关键词价格带与痛点洞察 → 一键提图并转入批量任务与工作流',
    defaultPrompt: '请结合竞品调研提炼差异化视觉卖点，规划从调研提图到批量生产的最短链路',
  },
  // Direct Studio / Director / Autonomous Actions
  {
    id: 'split-layers',
    command: '/split-layers',
    label: '拆分前后景图层',
    source: 'Lovart',
    desc: '立即将当前主图拆分为透明 RGBA 前景与干净背景底板',
    defaultPrompt: '请将当前商品主图拆分为独立透明前景层与干净背景底板',
    directExecute: {
      kind: 'split_layers',
      payload: { operation: 'split_layers' },
    },
  },
  {
    id: 'whitebox-previs',
    command: '/whitebox-previs',
    label: '3D 白模预演导演台',
    source: 'LibTV',
    desc: '直达 0 积分 3D 白模机位预演、球形打光与代码视频舞台',
    defaultPrompt: '打开视频导演 3D 白模预演舞台并设置环绕运镜与 5600K 主光',
    directExecute: {
      kind: 'whitebox-previs',
      payload: {},
    },
  },
  {
    id: 'extract-frames',
    command: '/extract-frames',
    label: '逐帧拉片拆解',
    source: 'LibTV',
    desc: '抽取参考视频关键帧并拆解叙事、运镜、动作与音频四轴',
    defaultPrompt: '对当前 SKU 视频执行逐帧拉片抽帧并生成同源封面候选',
    directExecute: {
      kind: 'extract_frames',
      payload: { mode: 'scene', max_frames: 8 },
    },
  },
  {
    id: 'autonomous-sweep',
    command: '/autonomous-sweep',
    label: '5 平台 AI 自主巡检',
    source: '跨境电商',
    desc: '进入智能自主托管面板，巡检 Amazon/TikTok/Ozon/美客多/独立站',
    defaultPrompt: '切换到智能自主运营中心并启动 5 平台风控、补货与上架草案巡检',
    directExecute: {
      kind: 'autonomous_sweep',
      payload: {},
    },
  },
];

const WIZARD_STEPS: Array<{
  key: keyof CopilotWizardAnswers;
  title: string;
  options: string[];
}> = [
  {
    key: 'channel',
    title: '目标主战场平台',
    options: [
      'Ozon 俄区（3:4 竖图·产品锁真）',
      'Amazon 美欧（纯白合规首图 + 常青 A+）',
      '淘宝 / 天猫（高转化大促模块化套图）',
      'TikTok / 小红书（连续叙事社媒套图）',
    ],
  },
  {
    key: 'visual_mode',
    title: '视觉风格与转化档位',
    options: [
      '电商转化（无字底图 + 独立可换促销角标）',
      '极简高端棚拍（零文字·克制光影）',
      '真实生活 UGC（自然手机质感·绝不摆拍）',
      '直播视觉套件（中心 ≥60% 透明通透区）',
    ],
  },
  {
    key: 'delivery_mode',
    title: '交付与延展节奏',
    options: [
      '先锁 1 张主视觉 Hero 审核，再批量延展 9 格',
      '纯背景留白底图（供矢量文字与多语套版）',
      '完整可编辑套图 + 同步输出短视频首帧',
    ],
  },
];

function renderFormattedLine(line: string, lineIndex: number) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <span key={lineIndex}>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return (
            <strong key={idx} className="font-semibold text-[var(--ef-ink)]">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <code
              key={idx}
              className="mx-0.5 rounded bg-[var(--ef-surface-subtle)] px-1 py-0.5 font-mono-tabular text-[11px] text-[var(--ef-ink)]"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </span>
  );
}

const VIEW_LABELS: Record<WorkbenchView, string> = {
  home: '首页',
  'smart-ops': '智能运营',
  batch: '批量任务',
  brands: '品牌套件',
  workflow: '工作流',
  studio: '图像精修',
  video: '视频导演',
  marketplace: '应用市场',
  research: '调研与数据',
  settings: '系统设置',
  // Legacy aliases
  workspace: '批量任务',
  matrix: '批量任务',
  canvas: '工作流',
  assets: '调研与数据',
  commerce: '智能运营 · 经营测算',
  intel: '智能运营 · 简报风控',
};

const QUICK_PROMPTS_BY_VIEW: Record<WorkbenchView, string[]> = {
  home: [
    '规划当前 SKU 的主图与短视频生产链路',
    '/ecommerce-strategy 启动 3 步视觉策略向导',
    '盘点当前进度并推荐下一步操作',
  ],
  'smart-ops': [
    '解读当前运营简报与合规风控项',
    '测算贡献毛利与补货安全天数',
    '/pricing-cfo 诊断毛利结构与广告上限',
  ],
  batch: [
    '盘点当前批次状态并推荐下一步',
    '批量更换品牌或重跑失败任务',
    '如何切换真实 AI 渲染引擎？',
  ],
  workspace: [
    '盘点当前批次状态并推荐下一步',
    '批量更换品牌或重跑失败任务',
  ],
  workflow: [
    '检查当前工作流节点顺序与优化点',
    '如何配合节点直编与九宫格切分？',
    '重新规划当前 SKU 的 10 格分镜流',
  ],
  studio: [
    '点评当前画面并给出去背景、翻译与角标方案',
    '添加一套 Ozon 俄语热卖角标与价格卡',
    '快速 OCR 识别、遮盖或局部重绘底图文字',
  ],
  video: [
    '/hook-ab-lab 生成 3 组 0-3 秒反差钩子',
    '/plot-deduction 在第 2 镜后推演微距衔接镜',
    '校验跨镜色温与 @Image1 单品防串锁',
  ],
  marketplace: [
    '推荐适合 Ozon / Amazon 上新的 3 项技能',
    '/brand-vi-distill 将当前品牌封装为复用技能',
  ],
  research: [
    '配置参考图「允许引用 / 严禁复制」规则板',
    '把竞品报告与提图一键转入批量任务或工作流',
  ],
  settings: [
    '诊断当前 AI 引擎配置',
    '配置本地 Ollama 或 ComfyUI 连接',
  ],
  // Legacy aliases
  matrix: [
    '盘点当前批次状态并推荐下一步',
    '如何切换真实 AI 渲染引擎？',
  ],
  canvas: [
    '检查当前工作流节点顺序与优化点',
    '重新规划当前 SKU 的 10 格分镜流',
  ],
  brands: [
    '将当前品牌套件蒸馏为团队 AI 技能',
    '品牌配色与布光规则如何作用于出图？',
  ],
  assets: [
    '配置参考图「允许引用 / 严禁复制」规则板',
    '把采集的竞品图和卖点导入当前 SKU',
  ],
  commerce: [
    '测算贡献毛利判断是否值得上架',
  ],
  intel: [
    '解读异常重试与复盘建议',
  ],
};

export function GlobalCopilotDrawer() {
  const {
    activeView,
    workspaceSubTab,
    skus,
    tasks,
    brands,
    selectedSkuId,
    selectedTaskId,
    isCopilotOpen,
    copilotSeedPrompt,
    copilotContextNodeId,
    setCopilotOpen,
    clearCopilotSeedPrompt,
    setActiveView,
    setSmartOpsTab,
    openWorkspaceTab,
    openStudioForTask,
    openVideoDirector,
    setPendingVideoAction,
    setPendingAutonomousSweep,
    fetchState,
    setNewSkuModalOpen,
    setEditingSkuId,
    setEngineDrawerOpen,
    openListingModal,
    dispatchStudioAction,
    runVlmPlan,
    createSkill,
    createMemory,
    setNotice,
  } = useWorkbenchStore();

  const canonicalView = normalizeView(activeView, workspaceSubTab).view;
  const isInStudio = canonicalView === 'studio';
  const isInWorkflow = canonicalView === 'workflow';
  const effectiveContextView: WorkbenchView = canonicalView;

  const activeSku = useMemo(
    () => skus.find((item) => item.id === selectedSkuId) ?? skus[0] ?? null,
    [skus, selectedSkuId]
  );

  const activeBrand = useMemo(
    () =>
      brands.find((item) => item.id === activeSku?.brand_id) ??
      brands[0] ??
      null,
    [brands, activeSku?.brand_id]
  );

  const activeTask = useMemo(() => {
    if (selectedTaskId) {
      const hit = tasks.find((t) => t.id === selectedTaskId);
      if (hit) return hit;
    }
    if (!activeSku) return null;
    return (
      tasks.find(
        (t) =>
          t.sku_id === activeSku.id &&
          t.task_type !== 'video' &&
          Boolean(t.output_url)
      ) ?? null
    );
  }, [tasks, selectedTaskId, activeSku]);

  const autoRefs = useMemo<CopilotPinnedRef[]>(() => {
    const list: CopilotPinnedRef[] = [];
    if (activeSku) {
      list.push({
        kind: 'sku',
        id: activeSku.id,
        label: `${activeSku.sku_code} · ${activeSku.product_name.slice(0, 12)}`,
      });
    }
    if (isInStudio && activeTask) {
      list.push({
        kind: 'studio_task',
        id: activeTask.id,
        label: `精修层：${activeTask.title}`,
      });
    } else if (isInWorkflow && copilotContextNodeId) {
      list.push({
        kind: 'canvas_node',
        id: copilotContextNodeId,
        label: `节点：${copilotContextNodeId}`,
      });
    }
    if ((activeSku?.reference_rules?.length ?? 0) > 0) {
      list.push({
        kind: 'reference_board',
        label: `参考规则板 (${activeSku?.reference_rules?.length})`,
      });
    }
    if (activeSku?.continuity_ledger) {
      list.push({
        kind: 'continuity_ledger',
        id: activeSku.id,
        label: `连续性账本 (${activeSku.continuity_ledger.product_lock?.primary_ref_token || '@Image1'})`,
      });
    }
    return list;
  }, [activeSku, activeTask, copilotContextNodeId, isInStudio, isInWorkflow]);

  const mentionCandidates = useMemo<CopilotPinnedRef[]>(() => {
    const items: CopilotPinnedRef[] = [];
    if (activeSku) {
      items.push({
        kind: 'sku',
        id: activeSku.id,
        label: `@当前SKU · ${activeSku.sku_code}`,
      });
    }
    if (activeTask) {
      items.push({
        kind: 'studio_task',
        id: activeTask.id,
        label: `@当前精修图 · ${activeTask.title}`,
      });
    }
    if (activeBrand) {
      items.push({
        kind: 'brand',
        id: activeBrand.id,
        label: `@品牌套件 · ${activeBrand.name}`,
      });
    }
    items.push({
      kind: 'reference_board',
      label: `@参考规则板 · ${activeSku?.reference_rules?.length ?? 0} 条契约`,
    });
    if (activeSku) {
      items.push({
        kind: 'continuity_ledger',
        id: activeSku.id,
        label: `@四轴连续性账本 · ${activeSku.sku_code}`,
      });
      items.push({
        kind: 'compliance_audit',
        id: activeSku.id,
        label: `@合规体检报告 · ${activeSku.compliance_audit?.verdict || '待体检'}`,
      });
    }
    return items;
  }, [activeBrand, activeSku, activeTask]);

  const [dismissedRefKeys, setDismissedRefKeys] = useState<string[]>([]);
  const [manualRefs, setManualRefs] = useState<CopilotPinnedRef[]>([]);
  const [activeSkillId, setActiveSkillId] = useState<string | null>(null);
  const [pickerMode, setPickerMode] = useState<null | 'slash' | 'at'>(null);

  // 3-Step Clarification Wizard (Lovart pattern)
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [wizardDraft, setWizardDraft] = useState<CopilotWizardAnswers>({
    channel: WIZARD_STEPS[0].options[0],
    visual_mode: WIZARD_STEPS[1].options[0],
    delivery_mode: WIZARD_STEPS[2].options[0],
  });
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});

  const effectiveRefs = useMemo(() => {
    const merged: CopilotPinnedRef[] = [];
    const seen = new Set<string>();
    for (const ref of [...autoRefs, ...manualRefs]) {
      const key = `${ref.kind}:${ref.id || ref.label}`;
      if (dismissedRefKeys.includes(key) || seen.has(key)) continue;
      seen.add(key);
      merged.push(ref);
    }
    return merged;
  }, [autoRefs, dismissedRefKeys, manualRefs]);

  const contextSummary = useMemo(() => {
    const viewLabel = VIEW_LABELS[canonicalView] || canonicalView;
    const parts = [viewLabel];
    if (activeSku) parts.push(`${activeSku.sku_code} · ${activeSku.product_name}`);
    if (isInStudio && activeTask) {
      const txtCount = activeTask.prompt_payload.text_layers?.length ?? 2;
      const elCount = activeTask.prompt_payload.design_elements?.length ?? 0;
      parts.push(`${activeTask.title} (${txtCount}字/${elCount}饰)`);
    } else if (isInWorkflow && copilotContextNodeId) {
      parts.push(`节点 ${copilotContextNodeId}`);
    }
    return parts.join(' / ');
  }, [
    activeSku,
    activeTask,
    canonicalView,
    copilotContextNodeId,
    isInStudio,
    isInWorkflow,
  ]);

  const [messages, setMessages] = useState<ChatEntry[]>([
    {
      id: 'copilot_welcome',
      role: 'assistant',
      content: `输入 \`/\` 调用 ${SLASH_SKILLS.length} 项融合技能，\`@\` 引用资产，或直接提问。`,
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [executedIds, setExecutedIds] = useState<Record<string, boolean>>({});
  const [savedArtiMap, setSavedArtiMap] = useState<
    Record<string, 'memory' | 'skill' | 'both'>
  >({});
  const [savingArtiKey, setSavingArtiKey] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const handleSend = useCallback(
    async (
      textOverride?: string,
      options?: {
        skillId?: string | null;
        wizardAnswers?: CopilotWizardAnswers | null;
      }
    ) => {
      const content = (textOverride ?? input).trim();
      if (!content || sending) return;

      const slashMatch = content.match(/^\/([a-z0-9-]+)(?:\s|$)/i);
      const matchedCommandSkill = slashMatch
        ? SLASH_SKILLS.find((s) => s.id === slashMatch[1].toLowerCase())
        : null;
      const resolvedSkillId =
        options?.skillId !== undefined
          ? options.skillId
          : matchedCommandSkill?.id ?? activeSkillId;
      const userEntry: ChatEntry = {
        id: `u_${Date.now()}`,
        role: 'user',
        content,
        wizardSummary: options?.wizardAnswers ?? null,
      };
      const nextHistory = [...messages, userEntry];
      setMessages(nextHistory);
      if (!textOverride) setInput('');
      setPickerMode(null);
      setSending(true);

      try {
        const result = await sendCopilotChat({
          message: content,
          history: nextHistory
            .filter((item) => item.id !== 'copilot_welcome')
            .slice(-8)
            .map((item) => ({ role: item.role, content: item.content })),
          skill_id: resolvedSkillId,
          pinned_refs: effectiveRefs,
          wizard_answers: options?.wizardAnswers ?? null,
          context: {
            active_view: effectiveContextView,
            sku_id: activeSku?.id ?? null,
            task_id: activeTask?.id ?? null,
            selected_node_id: copilotContextNodeId,
            skill_id: resolvedSkillId,
            pinned_refs: effectiveRefs,
            wizard_answers: options?.wizardAnswers ?? null,
          },
        });
        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content: result.reply,
            rationale: result.rationale,
            actions: result.actions,
            followUps: result.follow_ups,
            traceSteps: result.trace_steps,
            placeholderFacts: result.placeholder_facts,
            skillUsed: result.skill_used,
            mode: result.mode,
            contextLabel: result.context_label,
          },
        ]);
      } catch (error) {
        const matchedSkill = resolvedSkillId
          ? SLASH_SKILLS.find((s) => s.id === resolvedSkillId) ?? null
          : null;
        const fallbackActions: CopilotActionItem[] = [
          ...(matchedSkill?.directExecute
            ? [
                {
                  id: `fallback_skill_${matchedSkill.id}`,
                  label: `本地执行：${matchedSkill.label}`,
                  kind: matchedSkill.directExecute.kind as CopilotActionItem['kind'],
                  payload: matchedSkill.directExecute.payload ?? {},
                },
              ]
            : []),
          {
            id: 'fallback_smart_ops',
            label: '打开智能运营',
            kind: 'navigate',
            payload: { view: 'smart-ops', smart_ops_tab: 'ops' },
          },
          {
            id: 'fallback_studio',
            label: '打开图像精修',
            kind: 'navigate',
            payload: { view: 'studio' },
          },
          {
            id: 'fallback_workflow',
            label: '打开工作流',
            kind: 'navigate',
            payload: { view: 'workflow' },
          },
        ];
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            role: 'assistant',
            isError: true,
            content:
              error instanceof Error
                ? `请求失败：${error.message}。已保留本地快捷入口，可直接跳转或调用技能。`
                : 'AI 副驾驶暂时无法响应，已保留本地快捷入口，可直接跳转或调用技能。',
            actions: fallbackActions,
          },
        ]);
      } finally {
        setSending(false);
      }
    },
    [
      activeSkillId,
      activeSku?.id,
      activeTask?.id,
      copilotContextNodeId,
      effectiveContextView,
      effectiveRefs,
      input,
      messages,
      sending,
    ]
  );

  // Auto-send seeded prompt when opened from Studio / Node / Matrix / Intel toolbar
  useEffect(() => {
    if (isCopilotOpen && copilotSeedPrompt) {
      const prompt = copilotSeedPrompt;
      clearCopilotSeedPrompt();
      void handleSend(prompt);
    }
  }, [clearCopilotSeedPrompt, copilotSeedPrompt, handleSend, isCopilotOpen]);

  // Auto-scroll to latest message
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending, wizardOpen]);

  // Escape closes picker first, then drawer
  useEffect(() => {
    if (!isCopilotOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (pickerMode) {
          setPickerMode(null);
        } else {
          setCopilotOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isCopilotOpen, pickerMode, setCopilotOpen]);

  const distillCurrentBrandSkill = async () => {
    const b = activeBrand;
    const rules = activeSku?.reference_rules || [];
    const brandName = b?.name || activeSku?.product_name || '默认跨境品牌';
    const instructions = [
      `# ${brandName} 跨境视觉风格技能（Skill Distiller 沉淀）`,
      `- 视觉调性：${(b?.voice_tone || []).join('、') || '克制专业、高转化商业摄影'}`,
      `- 品牌色板：主色 ${b?.color_palette.primary || '#111315'} / 强调色 ${b?.color_palette.accent || '#2563EB'} / 底色 ${b?.color_palette.bg || '#F6F7F9'}`,
      `- 字体搭配：展示标题 ${b?.display_font || 'Plus Jakarta Sans'} / 正文 ${b?.body_font || 'DM Sans'}`,
      `- 布光与镜头：${b?.lighting_style || '自然北窗柔光 5200K'}；${b?.camera_lens || '50mm f/2.8 静物视角'}`,
      `- 画面红线：AI 生图底图严禁烤死价格与促销文字，预留安全留白由精修台独立矢量层排版；禁止 ${b?.negative_prompts || '杂乱道具、廉价塑料反光'}`,
      ...(rules.length > 0
        ? [
            '- 参考板契约：',
            ...rules.map(
              (r, i) =>
                `  ${i + 1}. [${r.role}] 允许：${r.attach_when || '参考光影与质感'}；严禁：${r.never_use_for || '照抄竞品文案或标志'}`
            ),
          ]
        : []),
    ].join('\n');

    const created = await createSkill({
      name: `${brandName} · 视觉风格包`,
      category: 'visual',
      version: '1.0.0',
      description: `从品牌套件与参考规则板自动蒸馏的可复用视觉规范（含色板、布光、留白与红线）。`,
      instructions,
      trigger_keywords: [brandName, activeSku?.sku_code || '主图精修', '风格复现'],
    });
    if (created) {
      setNotice({
        type: 'info',
        text: `已将「${brandName}」蒸馏保存至「设置 → 技能与插件」，团队新批次可直接复用。`,
      });
    }
  };

  const handleSaveReplyToTeam = async (
    msg: ChatEntry,
    mode: 'memory' | 'skill'
  ) => {
    const opKey = `${msg.id}:${mode}`;
    if (savingArtiKey) return;
    setSavingArtiKey(opKey);
    const titleBase =
      msg.skillUsed?.label ||
      (activeSku ? `${activeSku.sku_code} 运营视觉经验` : '团队创作规范沉淀');
    const cleanBody = msg.content.replace(/\*\*/g, '').trim();
    try {
      if (mode === 'memory') {
        const created = await createMemory({
          tier: 'procedural',
          scope: activeBrand ? 'brand' : activeSku ? 'sku' : 'global',
          scope_label:
            activeBrand?.name || activeSku?.sku_code || '全局工作区',
          title: `${titleBase} · 团队记忆`,
          content: cleanBody.slice(0, 1200),
          pinned: false,
        });
        if (created) {
          setSavedArtiMap((prev) => ({
            ...prev,
            [msg.id]: prev[msg.id] === 'skill' ? 'both' : 'memory',
          }));
          setNotice({
            type: 'info',
            text: `已一键沉淀为团队记忆「${created.title}」（可在设置 → 分层记忆查看与置顶）`,
          });
        }
      } else {
        const created = await createSkill({
          name: `${titleBase} · 复现技能`,
          category:
            msg.skillUsed?.id === 'pricing-cfo'
              ? 'qa'
              : msg.skillUsed?.id === 'multi-size-safe-area'
                ? 'localization'
                : 'visual',
          version: '1.0.0',
          description: `由 AI 副驾驶回复一键沉淀的团队可执行技能（来源：${msg.contextLabel || contextSummary}）。`,
          instructions: cleanBody.slice(0, 2400),
          trigger_keywords: [
            activeSku?.sku_code || '跨境电商',
            activeBrand?.name || '品牌规范',
            msg.skillUsed?.label || '副驾驶沉淀',
          ],
        });
        if (created) {
          setSavedArtiMap((prev) => ({
            ...prev,
            [msg.id]: prev[msg.id] === 'memory' ? 'both' : 'skill',
          }));
          setNotice({
            type: 'info',
            text: `已一键沉淀为团队技能「${created.name}」（可在设置 → 技能与插件复用与进化）`,
          });
        }
      }
    } catch (error) {
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : '沉淀为团队记忆/技能失败，请确认已登录编辑权限账号',
      });
    } finally {
      setSavingArtiKey(null);
    }
  };

  const executeAction = async (msgId: string, action: CopilotActionItem) => {
    const key = `${msgId}:${action.id}`;
    const actionKind = action.kind as string;
    switch (actionKind) {
      case 'navigate': {
        const smartOpsTab = action.payload.smart_ops_tab as SmartOpsTab | undefined;
        const videoDirectorTab = action.payload.video_director_tab as VideoDirectorTab | undefined;
        if (smartOpsTab) setSmartOpsTab(smartOpsTab);
        if (videoDirectorTab) {
          openVideoDirector(
            videoDirectorTab,
            String(action.payload.sku_id || '') || activeSku?.id || null
          );
          break;
        }
        const targetView = action.payload.view as WorkbenchView | undefined;
        if (targetView) setActiveView(targetView);
        break;
      }
      case 'open_new_sku':
        openWorkspaceTab('batch');
        setNewSkuModalOpen(true);
        break;
      case 'open_edit_sku': {
        const targetSkuId =
          String(action.payload.sku_id || '') || activeSku?.id || null;
        if (targetSkuId) {
          openWorkspaceTab('batch', targetSkuId);
          setEditingSkuId(targetSkuId);
        }
        break;
      }
      case 'open_engine_settings':
        setEngineDrawerOpen(true, 'engine');
        break;
      case 'open_listing_modal':
        openListingModal(String(action.payload.sku_id || '') || activeSku?.id || null);
        break;
      case 'open_video_storyboard':
        if (isInStudio) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ecomflow:open-video-storyboard'));
          }
          setNotice({
            type: 'info',
            text: '已打开「短视频分镜台」',
          });
        } else {
          openVideoDirector('script');
          setNotice({
            type: 'info',
            text: '已进入「工作空间 · 视频导演」',
          });
        }
        break;
      case 'open_continuity_ledger':
        if (isInStudio) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ecomflow:open-continuity-ledger'));
          }
          setNotice({
            type: 'info',
            text: '已打开「连续性资产账本」',
          });
        } else {
          openVideoDirector('continuity');
          setNotice({
            type: 'info',
            text: '已进入「视频导演 · 连续性资产」',
          });
        }
        break;
      case 'run_compliance_audit': {
        const targetSkuId =
          String(action.payload.sku_id || '').trim() || activeSku?.id || '';
        if (!targetSkuId) {
          setNotice({ type: 'error', text: '当前未选中 SKU，无法执行上新合规体检' });
          break;
        }
        try {
          const audit = await runComplianceAudit(targetSkuId, {
            marketplace: String(action.payload.marketplace || 'auto'),
            target_lang:
              String(action.payload.target_lang || '') ||
              activeSku?.target_lang ||
              'de',
          });
          await fetchState();
          setNotice({
            type: audit.verdict === 'BLOCKED' ? 'error' : 'info',
            text: `合规体检完成（${audit.verdict}）：已验真 ${audit.claim_counts.verified} · 待核 ${audit.claim_counts.pending} · 红线拦截 ${audit.claim_counts.blocked}`,
          });
        } catch (error) {
          setNotice({
            type: 'error',
            text:
              error instanceof Error
                ? error.message
                : '跨平台上新合规体检失败',
          });
        }
        break;
      }
      case 'run_ripple_check': {
        const targetSkuId =
          String(action.payload.sku_id || '').trim() || activeSku?.id || '';
        if (!targetSkuId) {
          setNotice({ type: 'error', text: '当前未选中 SKU，无法执行跨镜 Ripple 校验' });
          break;
        }
        try {
          const ripple = await runRippleCheck(targetSkuId, {
            selling_points: activeSku?.selling_points,
          });
          setNotice({
            type: ripple.high_count > 0 ? 'error' : 'info',
            text:
              ripple.total_alerts > 0
                ? `跨镜 Ripple 校验发现 ${ripple.total_alerts} 项告警（高危 ${ripple.high_count} 项），请在视频导演台一键联动同步`
                : '跨镜 Ripple 校验通过：卖点、光学色温与 @Image1 锁全部一致',
          });
        } catch (error) {
          setNotice({
            type: 'error',
            text:
              error instanceof Error
                ? error.message
                : '跨镜 Ripple 校验失败',
          });
        }
        break;
      }
      case 'export_proposal_html':
      case 'open_proposal_html': {
        const targetSkuId =
          String(action.payload.sku_id || '').trim() || activeSku?.id || '';
        if (!targetSkuId) {
          setNotice({ type: 'error', text: '当前未选中 SKU，无法打开 16:9 导演提案' });
          break;
        }
        if (typeof window !== 'undefined') {
          window.open(
            getProposalHtmlUrl(targetSkuId),
            '_blank',
            'noopener,noreferrer'
          );
        }
        setNotice({
          type: 'info',
          text: `已在新窗口打开 16:9 导演提案 HTML（支持直接打印导出 PDF）`,
        });
        break;
      }
      case 'direct_polish':
      case 'split_layers': {
        const targetImageUrl =
          String(action.payload.image_url || '').trim() ||
          activeTask?.output_url ||
          activeSku?.source_images?.[0] ||
          '';
        const rawOp = String(
          action.payload.operation ||
            (actionKind === 'split_layers' ? 'split_layers' : 'clean_texture')
        );
        const operation: DirectPolishExtendedOperation =
          rawOp === 'remove_bg' ||
          rawOp === 'upscale_4k' ||
          rawOp === 'split_layers'
            ? rawOp
            : 'clean_texture';
        const navigateToStudio = () => {
          if (activeTask) openStudioForTask(activeTask.id);
          else openWorkspaceTab('studio');
        };
        if (!targetImageUrl) {
          navigateToStudio();
          dispatchStudioAction({
            id: `${Date.now()}`,
            type: operation === 'split_layers' ? 'split_layers' : 'direct_polish',
            operation,
            prompt:
              typeof action.payload.prompt === 'string'
                ? action.payload.prompt
                : undefined,
            payload: action.payload,
          });
          setNotice({
            type: 'info',
            text: '请先在图像精修载入商品图后再执行精修',
          });
          break;
        }
        try {
          const polished = await directPolishImage({
            operation,
            image_url: targetImageUrl,
            sku_id: activeSku?.id ?? null,
            task_id: activeTask?.id ?? null,
            replace_task_output: operation !== 'split_layers',
          });
          await fetchState();
          if (!isInStudio) navigateToStudio();
          if (operation === 'split_layers' && polished.foreground_url && polished.background_url) {
            dispatchStudioAction({
              id: `${Date.now()}`,
              type: 'split_layers',
              operation: 'split_layers',
              prompt:
                typeof action.payload.prompt === 'string'
                  ? action.payload.prompt
                  : undefined,
              payload: {
                ...action.payload,
                completed: true,
                dispatch_to_studio: true,
                url: polished.url,
                foreground_url: polished.foreground_url,
                background_url: polished.background_url,
              },
            });
          } else if (
            action.payload.prompt &&
            !action.payload.operation &&
            operation === 'clean_texture'
          ) {
            dispatchStudioAction({
              id: `${Date.now()}`,
              type: 'direct_polish',
              prompt: String(action.payload.prompt),
              payload: {
                completed: true,
                url: polished.url,
              },
            });
          }
          setNotice({
            type: 'info',
            text:
              operation === 'split_layers'
                ? `图层拆分完成（前景 RGBA + 背景底板 · ${polished.engine_used}）`
                : `2D 直操精修完成（${operation} · ${polished.engine_used} · SHA-256 已校验${
                    polished.has_alpha ? ' · RGBA 透明通道通过' : ''
                  }）`,
          });
        } catch (error) {
          setNotice({
            type: 'error',
            text:
              error instanceof Error
                ? error.message
                : '2D 直操精修失败，请检查底图路径后重试',
          });
        }
        break;
      }
      case 'whitebox-previs':
      case 'whitebox_previs':
      case 'open_whitebox_previs': {
        const targetSkuId =
          String(action.payload.sku_id || '') || activeSku?.id || null;
        openVideoDirector('whitebox-previs', targetSkuId);
        setNotice({
          type: 'info',
          text: '已进入「视频导演 · 3D 白模预演」',
        });
        break;
      }
      case 'extract_frames': {
        const targetSkuId =
          String(action.payload.sku_id || '').trim() || activeSku?.id || '';
        const sourceRef =
          String(action.payload.source_ref || '').trim() ||
          activeSku?.extra_videos?.[0] ||
          '';
        if (!targetSkuId) {
          setNotice({
            type: 'error',
            text: '当前未选中 SKU，无法执行逐帧拉片',
          });
          break;
        }
        if (!sourceRef) {
          setPendingVideoAction({
            type: 'open_frame_deconstruct',
            skuId: targetSkuId,
          });
          openVideoDirector('script', targetSkuId);
          setNotice({
            type: 'info',
            text: '已进入视频导演台，请上传或输入视频链接后执行逐帧拉片',
          });
          break;
        }
        try {
          const res = await extractVideoFrames(targetSkuId, {
            source_ref: sourceRef,
            mode: action.payload.mode === 'uniform' ? 'uniform' : 'scene',
            max_frames:
              typeof action.payload.max_frames === 'number'
                ? action.payload.max_frames
                : 8,
          });
          await fetchState();
          setPendingVideoAction({
            type: 'open_frame_deconstruct',
            skuId: targetSkuId,
            result: res,
          });
          openVideoDirector('script', targetSkuId);
          setNotice({
            type: 'info',
            text: `逐帧拉片完成：共抽取 ${res.frames?.length ?? 0} 帧关键画面`,
          });
        } catch (error) {
          setNotice({
            type: 'error',
            text:
              error instanceof Error ? error.message : '逐帧拉片抽帧失败',
          });
        }
        break;
      }
      case 'autonomous_sweep': {
        setPendingAutonomousSweep({
          trigger: action.payload.trigger !== false,
          ...(typeof action.payload.platform === 'string'
            ? { platform: action.payload.platform }
            : {}),
        });
        setSmartOpsTab('autonomous');
        setActiveView('smart-ops');
        setNotice({
          type: 'info',
          text: '已进入「智能运营 · AI 自主托管」',
        });
        break;
      }
      case 'slice_grid': {
        const targetImageUrl =
          String(action.payload.image_url || '').trim() ||
          activeTask?.output_url ||
          activeSku?.source_images?.[0] ||
          '';
        const rawRows = Number(action.payload.rows);
        const rawCols = Number(action.payload.cols);
        const rows: 2 | 3 | 4 =
          rawRows === 2 ? 2 : rawRows === 4 ? 4 : 3;
        const cols: 2 | 3 | 4 =
          rawCols === 2 ? 2 : rawCols === 4 ? 4 : 3;
        if (!targetImageUrl) {
          openWorkspaceTab('studio');
          setNotice({
            type: 'info',
            text: '请先在图像精修载入或生成宫格图后再切分',
          });
          break;
        }
        try {
          const res = await sliceGridImage({
            image_url: targetImageUrl,
            rows,
            cols,
            sku_id: activeSku?.id ?? null,
            save_to_folder: activeSku ? 'output' : null,
          });
          await fetchState();
          setNotice({
            type: 'info',
            text: `宫格切分完成（${res.rows}×${res.cols}）：已生成 ${res.total} 张独立单图并归档至「调研素材 → AI 产出」`,
          });
        } catch (error) {
          setNotice({
            type: 'error',
            text:
              error instanceof Error
                ? error.message
                : '宫格切分失败，请检查底图路径后重试',
          });
        }
        break;
      }
      case 'distill_brand_skill':
        await distillCurrentBrandSkill();
        break;
      case 'studio_add_element':
        if (!isInStudio) openWorkspaceTab('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'add_element',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: `已添加：${action.label}` });
        break;
      case 'studio_add_text':
        if (!isInStudio) openWorkspaceTab('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'add_text',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: '已新增文字层' });
        break;
      case 'studio_update_title':
        if (!isInStudio) openWorkspaceTab('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'update_title',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: '已更新主标题' });
        break;
      case 'studio_apply_preset':
        if (!isInStudio) openWorkspaceTab('studio');
        dispatchStudioAction({
          id: `${Date.now()}`,
          type: 'apply_preset',
          payload: action.payload,
        });
        setNotice({ type: 'info', text: '已套用装饰套装' });
        break;
      case 'plan_sku': {
        const targetSkuId =
          String(action.payload.sku_id || '') || activeSku?.id;
        if (targetSkuId) {
          await runVlmPlan(targetSkuId, Boolean(action.payload.auto_enqueue));
        }
        break;
      }
    }
    setExecutedIds((prev) => ({ ...prev, [key]: true }));
  };

  const slashQuery = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : '';
  const visibleSlashSkills = useMemo(() => {
    if (!slashQuery) return SLASH_SKILLS;
    return SLASH_SKILLS.filter(
      (s) =>
        s.id.toLowerCase().includes(slashQuery) ||
        s.label.toLowerCase().includes(slashQuery) ||
        s.source.toLowerCase().includes(slashQuery) ||
        s.desc.toLowerCase().includes(slashQuery)
    );
  }, [slashQuery]);

  if (!isCopilotOpen) return null;

  const activeSkillMeta = SLASH_SKILLS.find((s) => s.id === activeSkillId) || null;
  const quickPrompts =
    QUICK_PROMPTS_BY_VIEW[effectiveContextView] || QUICK_PROMPTS_BY_VIEW.home;

  const completeWizard = () => {
    const answers = { ...wizardDraft };
    setWizardOpen(false);
    setWizardStep(0);
    setActiveSkillId('ecommerce-strategy');
    void handleSend(
      `按「3 步视觉策略向导」生成可执行方案：\n• 渠道：${answers.channel}\n• 风格：${answers.visual_mode}\n• 节奏：${answers.delivery_mode}`,
      { skillId: 'ecommerce-strategy', wizardAnswers: answers }
    );
  };

  const activeRefThumb =
    activeTask?.output_url ||
    activeSku?.cutout_image_url ||
    activeSku?.source_images?.[0] ||
    null;
  const isFreshConversation =
    messages.length <= 1 && messages[0]?.id === 'copilot_welcome' && !sending;

  return (
    <aside
      role="complementary"
      aria-label="EcomFlow AI 副驾驶"
      className="ef-drawer-enter fixed inset-y-0 right-0 z-40 flex w-full max-w-full flex-col overflow-x-hidden border-l border-[var(--ef-border-strong)] bg-[var(--ef-surface)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-float)] sm:top-[48px] sm:w-[420px]"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--ef-border)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="truncate text-xs font-semibold text-[var(--ef-ink)]">
              AI 助手
            </h2>
            <span className="rounded-md border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
              ⌘J
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="开启 3 步视觉策略向导"
            onClick={() => {
              setWizardOpen((v) => !v);
              setWizardStep(0);
            }}
            className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
              wizardOpen
                ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
            }`}
          >
            <Wand2 className="h-3 w-3" />
            向导
          </button>
          <button
            type="button"
            title="清空对话"
            onClick={() => {
              setMessages([
                {
                  id: 'copilot_welcome',
                  role: 'assistant',
                  content: `输入 \`/\` 调用 ${SLASH_SKILLS.length} 项融合技能，\`@\` 引用资产，或直接提问。`,
                },
              ]);
              setExecutedIds({});
            }}
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="关闭 AI 副驾驶"
            onClick={() => setCopilotOpen(false)}
            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live Context Strip */}
      <div className="flex items-center gap-1.5 border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-1.5 text-[11px] text-[var(--ef-ink-secondary)]">
        <Compass className="h-3 w-3 shrink-0 text-[var(--ef-ink-muted)]" />
        <span className="truncate font-medium text-[var(--ef-ink)]">
          {contextSummary}
        </span>
      </div>

      {/* Interactive 3-Step Clarification Wizard Card */}
      {wizardOpen && (
        <div className="border-b border-[var(--ef-border)] bg-[var(--ef-bg-subtle)] p-3.5">
          <div className="rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--ef-ink)]">
                  {wizardStep + 1}/{WIZARD_STEPS.length}
                </span>
                <span className="text-xs font-semibold text-[var(--ef-ink)]">
                  {WIZARD_STEPS[wizardStep].title}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setWizardOpen(false)}
                className="text-[11px] text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
              >
                收起
              </button>
            </div>
            <div className="mt-2.5 space-y-1.5">
              {WIZARD_STEPS[wizardStep].options.map((opt, idx) => {
                const key = WIZARD_STEPS[wizardStep].key;
                const chosen = wizardDraft[key] === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setWizardDraft((prev) => ({ ...prev, [key]: opt }));
                    }}
                    className={`flex w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[11px] transition-colors ${
                      chosen
                        ? 'border-[var(--ef-ink)] bg-[var(--ef-surface-subtle)] font-medium text-[var(--ef-ink)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)]'
                    }`}
                  >
                    <span
                      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md font-mono-tabular text-[9px] font-semibold ${
                        chosen
                          ? 'bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                          : 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]'
                      }`}
                    >
                      {String.fromCharCode(65 + idx)}
                    </span>
                    <span className="min-w-0 flex-1">{opt}</span>
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  if (wizardStep > 0) setWizardStep((s) => s - 1);
                  else setWizardOpen(false);
                }}
                className="rounded-lg px-2.5 py-1 text-[11px] text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
              >
                {wizardStep > 0 ? '上一步' : '跳过'}
              </button>
              <div className="flex items-center gap-1.5">
                {wizardStep < WIZARD_STEPS.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setWizardStep((s) => s + 1)}
                    className="rounded-lg bg-[var(--ef-primary)] px-3 py-1 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                  >
                    下一步
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={completeWizard}
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--ef-primary)] px-3 py-1 text-[11px] font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
                  >
                    <Sparkles className="h-3 w-3" />
                    生成方案
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        {isFreshConversation && (
          <div className="space-y-3 pb-2" data-testid="copilot-proactive-starters">
            <div className="space-y-1 px-0.5 pt-2">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ef-ink-muted)]">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>EcomFlow Agent · {SLASH_SKILLS.length} 项融合技能</span>
              </div>
              <h3 className="font-display text-lg font-semibold tracking-tight text-[var(--ef-ink)]">
                今天一起创作点什么？
              </h3>
            </div>

            <div className="space-y-2">
              <StarterCard
                compact
                icon={Lightbulb}
                title="看看下一步做什么"
                cue={
                  activeSku
                    ? `基于 ${activeSku.sku_code} 现状给出最清晰下一步`
                    : '检查当前工作区进度与待办动作'
                }
                onClick={() =>
                  void handleSend(
                    activeSku
                      ? `/ecommerce-strategy 结合 ${activeSku.sku_code} 当前已产出素材，判断最清晰的下一步视觉与上架动作`
                      : '/ecommerce-strategy 梳理当前工作区最优先的跨境视觉生产步骤'
                  )
                }
              />
              <StarterCard
                compact
                icon={Sparkles}
                title="找点视觉灵感"
                cue="发散 3 组高转化商拍场景与卖点证明方向"
                onClick={() =>
                  void handleSend(
                    '/lovart-campaign-and-social 基于当前商品与品牌套件，发散 3 个有潜力的主图与场景视觉方向'
                  )
                }
              />
              <StarterCard
                compact
                icon={ShieldCheck}
                title="跨平台合规体检"
                cue="扫描 Ozon 3:4 / Amazon 规范与卖点证据锁"
                onClick={() =>
                  void handleSend(
                    '/ecom-ozon-34-compliance 执行当前 SKU 跨平台上新合规体检并标出待核实项'
                  )
                }
              />
              <StarterCard
                compact
                icon={Clapperboard}
                title="生成 3s 钩子短视频分镜"
                cue="锁定中段卖点演示，输出 3 组 0-3s 测投钩子"
                onClick={() =>
                  void handleSend(
                    '/hook-ab-lab 为当前商品设计 3 组 0-3s 痛点/微距/结果钩子与 15s 分镜表'
                  )
                }
              />
            </div>
          </div>
        )}

        {messages
          .filter((msg) => !(isFreshConversation && msg.id === 'copilot_welcome'))
          .map((msg) => {
          const traceOpen = Boolean(expandedTraces[msg.id]);
          return (
            <div
              key={msg.id}
              className={`flex flex-col gap-2 ${
                msg.role === 'user' ? 'items-end' : 'items-start'
              }`}
            >
              {/* Collapsible White-Box Execution Trace */}
              {msg.role === 'assistant' && msg.traceSteps && msg.traceSteps.length > 0 && (
                <div className="w-[94%]">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedTraces((prev) => ({
                        ...prev,
                        [msg.id]: !prev[msg.id],
                      }))
                    }
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-[10px] text-[var(--ef-ink-muted)] transition-colors hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
                  >
                    <ShieldCheck className="h-3 w-3 text-[var(--ef-ink-secondary)]" />
                    <span>
                      核查轨迹（{msg.traceSteps.length} 步
                      {msg.skillUsed ? ` · ${msg.skillUsed.label}` : ''}）
                    </span>
                    {traceOpen ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </button>
                  {traceOpen && (
                    <div className="mt-1.5 space-y-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-2.5 text-[10px]">
                      {msg.traceSteps.map((step, i) => (
                        <div key={i} className="flex items-start gap-1.5">
                          <span
                            className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor:
                                step.status === 'warn'
                                  ? 'var(--ef-blocked)'
                                  : 'var(--ef-verified)',
                            }}
                          />
                          <div className="min-w-0">
                            <span className="font-semibold text-[var(--ef-ink)]">
                              {step.label}
                            </span>
                            <span className="ml-1 text-[var(--ef-ink-muted)]">
                              {step.detail}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div
                className={`max-w-[94%] break-words whitespace-pre-line rounded-2xl px-3.5 py-2.5 leading-relaxed ${
                  msg.isError
                    ? 'border border-[var(--ef-blocked-border)] bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)]'
                    : msg.role === 'user'
                      ? 'border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                      : 'border border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink)]'
                }`}
              >
                {msg.role === 'assistant' && msg.isError && (
                  <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-medium">
                    <Badge variant="neutral" dot="blocked">
                      本地快捷降级
                    </Badge>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        setPickerMode('slash');
                      }}
                    >
                      打开 / 技能
                    </Button>
                  </div>
                )}
                {msg.role === 'assistant' && msg.mode && (
                  <div className="mb-1 flex items-center gap-1.5 text-[10px] text-[var(--ef-ink-muted)]">
                    <Bot className="h-3 w-3" />
                    <span>
                      {msg.mode === 'live-llm' ? '云端模型' : '本地顾问'}
                    </span>
                  </div>
                )}
                {msg.wizardSummary ? (
                  <div className="space-y-1 text-[11px]">
                    <div className="font-semibold text-[var(--ef-ink)]">
                      视觉策略向导
                    </div>
                    <div>渠道：{msg.wizardSummary.channel}</div>
                    <div>风格：{msg.wizardSummary.visual_mode}</div>
                    <div>节奏：{msg.wizardSummary.delivery_mode}</div>
                  </div>
                ) : (
                  <div className="space-y-1">
                    {msg.content.split('\n').map((line, i) => (
                      <p key={i}>{renderFormattedLine(line, i)}</p>
                    ))}
                  </div>
                )}
              </div>

              {/* Decision Rationale Cards */}
              {msg.rationale && msg.rationale.length > 0 && (
                <div className="w-[94%] space-y-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-2.5">
                  <div className="text-[10px] font-semibold text-[var(--ef-ink-muted)]">
                    决策依据 ({msg.rationale.length})
                  </div>
                  {msg.rationale.map((item, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ef-ink)]">
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor:
                                item.tone === 'good'
                                  ? 'var(--ef-verified)'
                                  : item.tone === 'warn'
                                    ? 'var(--ef-blocked)'
                                    : 'var(--ef-accent)',
                            }}
                          />
                          {item.title}
                        </span>
                        {item.metric && (
                          <span className="shrink-0 rounded bg-[var(--ef-surface)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                            {item.metric}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-[var(--ef-ink-muted)]">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {/* Honest Placeholder Facts Block */}
              {msg.placeholderFacts && msg.placeholderFacts.length > 0 && (
                <div className="w-[94%] rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] p-2.5 text-[10px] leading-relaxed text-[var(--ef-ink-secondary)]">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-[var(--ef-ink)]">
                    <FileWarning className="h-3 w-3 shrink-0" />
                    待核实占位事实
                  </div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {msg.placeholderFacts.map((fact, idx) => (
                      <li key={idx}>{fact}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* One-Click Actions */}
              {msg.actions && msg.actions.length > 0 && (
                <div className="flex w-[94%] flex-wrap gap-1.5">
                  {msg.actions.map((action) => {
                    const done = Boolean(executedIds[`${msg.id}:${action.id}`]);
                    return (
                      <button
                        key={action.id}
                        type="button"
                        onClick={() => void executeAction(msg.id, action)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                          done
                            ? 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-muted)]'
                            : 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]'
                        }`}
                      >
                        <Wand2 className="h-3 w-3 shrink-0" />
                        {done ? `已执行：${action.label}` : action.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Arti 1-Click Distill Reply to Team Memory / Reusable Skill */}
              {msg.role === 'assistant' && msg.id !== 'copilot_welcome' && (
                <div className="flex w-[94%] flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`arti-save-memory-${msg.id}`}
                    disabled={
                      Boolean(savingArtiKey) ||
                      savedArtiMap[msg.id] === 'memory' ||
                      savedArtiMap[msg.id] === 'both'
                    }
                    onClick={() => void handleSaveReplyToTeam(msg, 'memory')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                  >
                    {savingArtiKey === `${msg.id}:memory` ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <BookmarkPlus className="h-3 w-3" />
                    )}
                    {savedArtiMap[msg.id] === 'memory' ||
                    savedArtiMap[msg.id] === 'both'
                      ? '已沉淀记忆'
                      : '沉淀为团队记忆'}
                  </button>
                  <button
                    type="button"
                    data-testid={`arti-save-skill-${msg.id}`}
                    disabled={
                      Boolean(savingArtiKey) ||
                      savedArtiMap[msg.id] === 'skill' ||
                      savedArtiMap[msg.id] === 'both'
                    }
                    onClick={() => void handleSaveReplyToTeam(msg, 'skill')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-[10px] font-medium text-[var(--ef-ink-secondary)] transition-colors hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-50"
                  >
                    {savingArtiKey === `${msg.id}:skill` ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    {savedArtiMap[msg.id] === 'skill' ||
                    savedArtiMap[msg.id] === 'both'
                      ? '已沉淀技能'
                      : '沉淀为团队技能'}
                  </button>
                </div>
              )}

              {/* Follow-up Suggestions */}
              {msg.followUps && msg.followUps.length > 0 && (
                <div className="flex w-[94%] flex-wrap gap-1">
                  {msg.followUps.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void handleSend(q)}
                      className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2 py-1 text-left text-[10px] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]"
                    >
                      ↳ {q}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {sending && (
          <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] text-[var(--ef-ink-secondary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ef-ink)]" />
            思考中…
          </div>
        )}
      </div>

      {/* Contextual Quick Prompts */}
      <div className="border-t border-[var(--ef-border)] px-3.5 py-2">
        <div className="flex flex-wrap gap-1.5">
          {quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={sending}
              onClick={() => void handleSend(prompt)}
              className="max-w-full rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-1 text-left text-[10px] leading-snug text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)] disabled:opacity-50"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>

      {/* Context Chips + /Skill & @Mention Popover + Input */}
      <div className="relative border-t border-[var(--ef-border)] p-3">
        {pickerMode === 'slash' && (
          <div
            role="listbox"
            data-testid="slash-skill-menu"
            aria-label={`调用 Lovart · TapNow · LibTV · 跨境电商 ${SLASH_SKILLS.length} 项融合技能`}
            className="absolute bottom-full left-3 right-3 z-20 mb-2 max-h-80 overflow-y-auto rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-1.5 shadow-[var(--ef-shadow-float)]"
          >
            <div className="flex items-center justify-between px-2.5 py-1 text-[10px] font-semibold text-[var(--ef-ink-muted)]">
              <span>{SLASH_SKILLS.length} 项融合技能（{visibleSlashSkills.length}）</span>
              <button type="button" onClick={() => setPickerMode(null)}>
                <X className="h-3 w-3" />
              </button>
            </div>
            {visibleSlashSkills.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-[10px] text-[var(--ef-ink-muted)]">
                未找到匹配的技能，可清空筛选查看全部 {SLASH_SKILLS.length} 项
              </div>
            ) : (
              visibleSlashSkills.map((skill) => (
                <button
                  key={skill.id}
                  type="button"
                  data-testid={`slash-skill-item-${skill.id}`}
                  onClick={() => {
                    setActiveSkillId(skill.id);
                    setPickerMode(null);
                    if (skill.directExecute) {
                      setInput('');
                      void executeAction('slash', {
                        id: skill.id,
                        label: skill.label,
                        kind: skill.directExecute.kind as CopilotActionItem['kind'],
                        payload: skill.directExecute.payload ?? {},
                      });
                    } else if (skill.id === 'ecommerce-strategy') {
                      setWizardOpen(true);
                      setWizardStep(0);
                      setInput('');
                    } else if (!input.trim() || input.trim().startsWith('/')) {
                      setInput(skill.defaultPrompt);
                    }
                  }}
                  className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--ef-surface-subtle)]"
                >
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[var(--ef-ink)]">
                      <span>{skill.label}</span>
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[9px] font-medium leading-none ${SOURCE_TAG_STYLES[skill.source]}`}
                      >
                        {skill.source}
                      </span>
                      <span className="font-mono-tabular text-[9px] font-normal text-[var(--ef-ink-muted)]">
                        {skill.command}
                      </span>
                    </div>
                    <p className="text-[10px] text-[var(--ef-ink-muted)]">{skill.desc}</p>
                  </div>
                </button>
              ))
            )}
          </div>
        )}

        {pickerMode === 'at' && (
          <div
            role="listbox"
            aria-label="精准引用上下文对象"
            className="absolute bottom-full left-3 right-3 z-20 mb-2 rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-1.5 shadow-[var(--ef-shadow-float)]"
          >
            <div className="flex items-center justify-between px-2.5 py-1 text-[10px] font-semibold text-[var(--ef-ink-muted)]">
              <span>引用对象（@）</span>
              <button type="button" onClick={() => setPickerMode(null)}>
                <X className="h-3 w-3" />
              </button>
            </div>
            {mentionCandidates.map((cand) => (
              <button
                key={`${cand.kind}:${cand.id || cand.label}`}
                type="button"
                onClick={() => {
                  const key = `${cand.kind}:${cand.id || cand.label}`;
                  setDismissedRefKeys((prev) => prev.filter((k) => k !== key));
                  setManualRefs((prev) =>
                    prev.some((r) => `${r.kind}:${r.id || r.label}` === key)
                      ? prev
                      : [...prev, cand]
                  );
                  if (input.endsWith('@')) setInput((prev) => prev.slice(0, -1));
                  setPickerMode(null);
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[11px] text-[var(--ef-ink)] hover:bg-[var(--ef-surface-subtle)]"
              >
                {cand.kind === 'brand' ? (
                  <Palette className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                ) : cand.kind === 'studio_task' ? (
                  <ImageIcon className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                ) : (
                  <Layers className="h-3.5 w-3.5 text-[var(--ef-ink-muted)]" />
                )}
                <span className="truncate">{cand.label}</span>
              </button>
            ))}
          </div>
        )}

        {/* Active Context Chips */}
        {(effectiveRefs.length > 0 || activeSkillMeta) && (
          <div className="mb-2 flex flex-wrap items-center gap-1">
            {activeSkillMeta && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-primary)] bg-[var(--ef-primary)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-primary-ink)]">
                <Sparkles className="h-2.5 w-2.5" />
                {activeSkillMeta.label}
                <button
                  type="button"
                  aria-label="取消挂载技能"
                  onClick={() => setActiveSkillId(null)}
                  className="ml-0.5 hover:opacity-70"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            )}
            {effectiveRefs.map((ref) => {
              const key = `${ref.kind}:${ref.id || ref.label}`;
              const showThumb =
                (ref.kind === 'sku' || ref.kind === 'studio_task') &&
                Boolean(activeRefThumb);
              return (
                <span
                  key={key}
                  className="inline-flex max-w-[210px] items-center gap-1.5 rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] py-0.5 pl-1 pr-2 text-[10px] font-medium text-[var(--ef-ink)]"
                >
                  {showThumb ? (
                    <img
                      src={activeRefThumb!}
                      alt=""
                      aria-hidden="true"
                      className="ef-checkerboard h-5 w-5 shrink-0 rounded-md object-contain ring-1 ring-[var(--ef-border)]"
                    />
                  ) : (
                    <ImageIcon className="ml-1 h-2.5 w-2.5 shrink-0 text-[var(--ef-ink-muted)]" />
                  )}
                  <span className="truncate">{ref.label}</span>
                  <button
                    type="button"
                    aria-label={`移除引用 ${ref.label}`}
                    onClick={() => setDismissedRefKeys((prev) => [...prev, key])}
                    className="shrink-0 opacity-70 hover:opacity-100"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Input Box */}
        <div className="ef-composer-shell rounded-2xl p-2.5">
          <textarea
            rows={2}
            aria-label="向 AI 副驾驶提问或下达操作指令"
            value={input}
            onChange={(event) => {
              const nextVal = event.target.value;
              setInput(nextVal);
              if (nextVal.startsWith('/')) setPickerMode('slash');
              else if (nextVal.endsWith('@')) setPickerMode('at');
              else if (pickerMode && !nextVal.includes('/') && !nextVal.includes('@')) {
                setPickerMode(null);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void handleSend();
              }
            }}
            placeholder="输入 / 调技能，@ 引用资产，或直接提问..."
            className="w-full resize-none bg-transparent px-1 text-xs leading-relaxed text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:outline-none"
          />
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--ef-divider)] pt-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                title={`调用 ${SLASH_SKILLS.length} 项融合技能 (/)`}
                onClick={() =>
                  setPickerMode((prev) => (prev === 'slash' ? null : 'slash'))
                }
                className={`ef-spring inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[10px] font-medium ${
                  pickerMode === 'slash'
                    ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                    : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <Slash className="h-3 w-3" />
                技能
              </button>
              <button
                type="button"
                title="引用资产 (@)"
                onClick={() =>
                  setPickerMode((prev) => (prev === 'at' ? null : 'at'))
                }
                className={`ef-spring inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[10px] font-medium ${
                  pickerMode === 'at'
                    ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                    : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <AtSign className="h-3 w-3" />
                引用
              </button>
            </div>
            <button
              type="button"
              disabled={sending || !input.trim()}
              onClick={() => void handleSend()}
              aria-label="发送消息给 AI 副驾驶"
              className="ef-spring inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--ef-primary)] text-[var(--ef-primary-ink)] shadow-[var(--ef-shadow-sm)] hover:bg-[var(--ef-primary-hover)] active:scale-[0.95] disabled:opacity-40"
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowUp className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
