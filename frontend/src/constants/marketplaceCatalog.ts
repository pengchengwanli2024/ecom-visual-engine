import type {
  MarketplaceItem,
  MarketplaceKind,
  MarketplaceLaunchTarget,
  MarketplaceListResponse,
  MarketplaceSource,
  WorkbenchView,
  WorkspaceSubTab,
} from '../types/workbench';

export const MARKETPLACE_KIND_LABELS: Record<MarketplaceKind, string> = {
  skill: '技能',
  plugin: '插件',
  template: '模板',
};

export interface MarketplaceSourceMeta {
  id: MarketplaceSource;
  label: string;
  title: string;
  version: string;
  tagline: string;
  countHint: number;
  featuredCapabilities: string[];
}

export const MARKETPLACE_SOURCE_META: Record<
  MarketplaceSource,
  MarketplaceSourceMeta
> = {
  lovart: {
    id: 'lovart',
    label: 'Lovart',
    title: 'Lovart 视觉精修',
    version: 'v2.2.0',
    tagline: '品牌套件 · 2D 直修 · 视觉证明',
    countHint: 7,
    featuredCapabilities: ['发丝去背景', '品牌 VI 锁', '平台合规隔离'],
  },
  tapnow: {
    id: 'tapnow',
    label: 'TapNow',
    title: 'TapNow 节点光学',
    version: 'v1.1.0',
    tagline: 'DAG 编排 · 电影光学 · 3s 钩子',
    countHint: 5,
    featuredCapabilities: ['四轮电影光学', '九宫格切分', '0 扣费预演'],
  },
  libtv: {
    id: 'libtv',
    label: 'LibTV',
    title: 'LibTV 叙事导演',
    version: 'v1.1.0',
    tagline: '剧本分镜 · 连续性锁 · 四轨时间轴',
    countHint: 6,
    featuredCapabilities: ['角色三视图锁', '无损单镜重拍', '四轨 -60dB 守卫'],
  },
  ecommerce: {
    id: 'ecommerce',
    label: '跨境电商',
    title: '跨境电商引擎',
    version: 'v3.0.0',
    tagline: '合规门禁 · 毛利测算 · 7 语种本地化',
    countHint: 6,
    featuredCapabilities: ['Amazon A+ 套件', 'Ozon 3:4 合规', '毛利 CFO & RTL'],
  },
};

export const MARKETPLACE_SOURCE_ORDER: ReadonlyArray<MarketplaceSource> = [
  'lovart',
  'tapnow',
  'libtv',
  'ecommerce',
];

export const MARKETPLACE_CATALOG: ReadonlyArray<MarketplaceItem> = [
  // ── Lovart (7) ────────────────────────────────────────────────────────────
  {
    id: 'creative-campaign-director',
    slug: 'creative-campaign-director',
    name: 'Creative Campaign Director',
    title_zh: '创意战役总控导演',
    source: 'lovart',
    kind: 'skill',
    version: '2.2.0',
    summary: '静图与视频全案编排及哈希验真',
    capabilities: ['7 态战役状态机', '防重扣与哈希验真', '资产血缘清单'],
    contracts: [
      'creative-manifest.json 不可变产物清单',
      '单次审批防重扣，产出须通过像素哈希校验',
    ],
    trigger_keywords: ['战役总控', '全案导演', 'campaign', '多平台交付'],
    suggested_prompts: [
      '为当前 SKU 规划主图、A+ 详情与 15s 短视频全案方案',
      '梳理当前商品在 Amazon 与 Ozon 的交付清单与门禁',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'workflow',
      copilot_skill_id: 'ecommerce-strategy',
    },
  },
  {
    id: 'lovart-brand-vi',
    slug: 'lovart-brand-vi',
    name: 'Lovart Brand VI',
    title_zh: '品牌 VI 与视觉套件',
    source: 'lovart',
    kind: 'skill',
    version: '2.2.0',
    summary: '锁定 Logo、色板、字体与包装样机',
    capabilities: ['Logo 与色板锁', 'WCAG 对比度预检', '包装材质样机'],
    contracts: [
      'brand-vi-tokens.json 色板与字体不可漂移',
      '正文对比度强制 ≥ 4.5:1',
    ],
    trigger_keywords: ['品牌', 'VI', '品牌套件', 'Logo', '包装样机', '色板'],
    suggested_prompts: [
      '整理当前品牌套件的主辅色板、字体规范与棚拍光影指南',
      '为当前品牌输出包装盒与手提袋材质打样建议',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'brands',
      copilot_skill_id: 'brand-vi-distill',
    },
  },
  {
    id: 'lovart-campaign-and-social',
    slug: 'lovart-campaign-and-social',
    name: 'Lovart Campaign & Social',
    title_zh: '社媒种草与大促套图',
    source: 'lovart',
    kind: 'skill',
    version: '2.2.0',
    summary: '锁定主视觉并延展多平台社媒套图',
    capabilities: ['主视觉多尺寸延展', '5–9 页种草轮播', '移动端安全区'],
    contracts: [
      '先锁 Hero 主视觉再延展衍生尺寸',
      'campaign-matrix.json 隔离各平台安全区',
    ],
    trigger_keywords: ['社媒套图', '大促海报', '小红书', '多尺寸延展'],
    suggested_prompts: [
      '为当前 SKU 设计 5 页小红书与 IG 连续叙事种草套图',
      '锁定当前主视觉并延展 1:1、3:4、9:16 多尺寸规格',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'workflow',
      blueprint_id: 'bp_amazon_fast',
      copilot_skill_id: 'lovart-campaign-and-social',
    },
  },
  {
    id: 'lovart-ecommerce-visual',
    slug: 'lovart-ecommerce-visual',
    name: 'Lovart E-Commerce Visual',
    title_zh: '电商视觉证明体系',
    source: 'lovart',
    kind: 'skill',
    version: '2.2.0',
    summary: '卖点拆解视觉证明格与合规门禁',
    capabilities: ['10 格视觉证明', '卖点证据三级门禁', '可换促销角标'],
    contracts: [
      'sku-visual-contract.json 禁止无证据夸大卖点',
      '底图禁止烘焙不可编辑乱码文字',
    ],
    trigger_keywords: ['电商策略', '卖点拆解', '视觉证明', '促销角标'],
    suggested_prompts: [
      '将当前 SKU 核心卖点映射为高转化首图与详情视觉证明',
      '审核当前商品卖点证据状态并标出合规风险项',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'batch',
      copilot_skill_id: 'ecommerce-strategy',
    },
  },
  {
    id: 'lovart-video-commercial',
    slug: 'lovart-video-commercial',
    name: 'Lovart Video Commercial',
    title_zh: '商业短视频与同源抽帧',
    source: 'lovart',
    kind: 'skill',
    version: '2.2.0',
    summary: '15s 商品短视频与同源静帧封面',
    capabilities: ['15s 单主题运镜', '商品几何防变形锁', '同源抽帧封面'],
    contracts: [
      'tvc-manifest.json 锁定商品物理轮廓与材质',
      '降级封面必须取自同源渲染帧',
    ],
    trigger_keywords: ['商业短视频', 'TVC', '同源抽帧', '15s 视频'],
    suggested_prompts: [
      '为当前商品规划 15s 商业种草短视频与同源静帧封面',
      '拆解商品材质高光镜头，确保 I2V 零几何漂移',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'script',
      copilot_skill_id: 'video-commercial',
    },
  },
  {
    id: 'lovart-visual-polish',
    slug: 'lovart-visual-polish',
    name: 'Lovart Visual Polish',
    title_zh: '17 项原子直修引擎',
    source: 'lovart',
    kind: 'plugin',
    version: '2.2.0',
    summary: '去背景、去字清洗、重绘与 4K 超分',
    capabilities: ['精准去背景 RGBA', 'OCR 与多语翻译', '局部重绘与扩图'],
    contracts: [
      '直修优先于整图重绘，蒙版外 ΔRGB < 5',
      'SHA-256 差异校验防空跑并保留原图对比',
    ],
    trigger_keywords: ['去背景', '抠图', '文字翻译', '精修', '4K', '质感清洗'],
    suggested_prompts: [
      '对当前主图执行去背景抠图、清除残字并校验 RGBA 导出',
      '保留主体质感，清洗底图瑕疵并放大至 4K',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'studio',
      copilot_skill_id: 'visual-polish',
    },
  },
  {
    id: 'lovart-skill-distiller',
    slug: 'lovart-skill-distiller',
    name: 'Lovart Skill Distiller',
    title_zh: 'Arti 品牌技能蒸馏器',
    source: 'lovart',
    kind: 'plugin',
    version: '2.2.0',
    summary: '过审视觉与参考规则沉淀为品牌技能',
    capabilities: ['参考规则板提炼', '调性与违禁项封装', '审校反馈迭代'],
    contracts: [
      'reference-board.json 明确绑定参考图用途边界',
      '蒸馏技能须附带触发关键词与正反例规则',
    ],
    trigger_keywords: ['技能蒸馏', '沉淀规范', '参考规则板', 'Arti'],
    suggested_prompts: [
      '将当前过审 SKU 构图与参考规则板蒸馏为品牌技能',
      '总结改稿反馈并沉淀为团队视觉记忆规则',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'brands',
      copilot_skill_id: 'brand-vi-distill',
    },
  },

  // ── TapNow (5) ────────────────────────────────────────────────────────────
  {
    id: 'tapnow-cinema-director',
    slug: 'tapnow-cinema-director',
    name: 'TapNow Cinema Director',
    title_zh: '四轮电影光学与 3D 布光',
    source: 'tapnow',
    kind: 'skill',
    version: '1.1.0',
    summary: '四轮电影光学、3D 布光与九宫格切分',
    capabilities: ['四轮电影机光学', '3D 球面布光', '3×3 九宫格切分'],
    contracts: [
      'cinema-shot-spec.json 统一物理焦段与景深',
      '尾接首无缝过渡与低成本预演',
    ],
    trigger_keywords: ['电影机', '3D 布光', '光学参数', '九宫格', '色温'],
    suggested_prompts: [
      '为当前产品配置 ARRI 机身、85mm 定焦与 5200K 轮廓光',
      '生成 3×3 九宫格一致多景别分镜并自动切分归档',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'optics-reshoot',
      copilot_skill_id: 'cinema-lens',
    },
  },
  {
    id: 'tapnow-character-foundry',
    slug: 'tapnow-character-foundry',
    name: 'TapNow Character Foundry',
    title_zh: '角色工坊与合规资产包',
    source: 'tapnow',
    kind: 'skill',
    version: '1.1.0',
    summary: '代言人三视图锁与肖像合规校验',
    capabilities: ['三视图与服饰锁', '跨镜头身份一致', '肖像合规拦截'],
    contracts: [
      'character-manifest.json 锁定面部微特征与服装',
      '严禁未授权真实名人肖像用于商业物料',
    ],
    trigger_keywords: ['角色工坊', '三视图', '代言人', '合规验证'],
    suggested_prompts: [
      '为当前品牌打造欧美极简模特三视图与服饰锁卡',
      '校验当前角色资产包的一致性锚点与肖像合规边界',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'continuity',
      copilot_skill_id: 'grid-storyboard',
    },
  },
  {
    id: 'tapnow-growth-ad-lab',
    slug: 'tapnow-growth-ad-lab',
    name: 'TapNow Growth Ad Lab',
    title_zh: '3s 钩子 A/B 测投实验室',
    source: 'tapnow',
    kind: 'skill',
    version: '1.1.0',
    summary: '复用中段镜头，批量生成 3s 钩子 A/B',
    capabilities: ['3 组 0–3s 钩子', '复用中段降本 60%', '德/日转创命名'],
    contracts: [
      'ad-matrix.json 保持中段卖点帧一致可归因',
      '预留德语 +25% 扩容与日语敬体断行',
    ],
    trigger_keywords: ['3s 钩子', 'A/B 测试', '信息流广告', '增长实验'],
    suggested_prompts: [
      '为当前 SKU 生成 3 组 0-3s 钩子 A/B 并锁定中段复用',
      '规划美区与德区双语广告归因命名与测投矩阵',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'script',
      copilot_skill_id: 'hook-ab-lab',
    },
  },
  {
    id: 'tapnow-code-video-pipeline',
    slug: 'tapnow-code-video-pipeline',
    name: 'TapNow Code Video Pipeline',
    title_zh: '宫格切分与代码视频管线',
    source: 'tapnow',
    kind: 'plugin',
    version: '1.1.0',
    summary: '参数化模板与 2×2~4×4 确定性切图',
    capabilities: ['多 SKU 参数扫参', '宫格切分去黑边', '9:16 信息流数据卡'],
    contracts: [
      '文字、图表与价格动效走确定性参数模板',
      '同一模板支持跨 SKU 一键批量复刻',
    ],
    trigger_keywords: ['代码视频', '参数化模板', '批量视频', 'Remotion'],
    suggested_prompts: [
      '将当前 SKU 规格卖点映射为参数化 9:16 片头视频脚本',
      '批量生成 3 款竞品对比数据卡动效镜头配置',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'workflow',
      blueprint_id: 'bp_tiktok_video',
      copilot_skill_id: 'tapnow-code-video-pipeline',
    },
  },
  {
    id: 'tapnow-workflow-canvas',
    slug: 'tapnow-workflow-canvas',
    name: 'TapNow Workflow Canvas',
    title_zh: '双模态 DAG 编排画布',
    source: 'tapnow',
    kind: 'template',
    version: '1.1.0',
    summary: '故事板与 DAG 双视图及 0 扣费预演',
    capabilities: ['故事板 ↔ DAG 双视图', '0 扣费拓扑预演', '模板与断点续跑'],
    contracts: [
      'workflow.json 显式端口依赖与缓存哈希',
      '支持人工 Selection Gate 卡点与幂等执行',
    ],
    trigger_keywords: ['节点画布', 'DAG', '工作流编排', '手动预演'],
    suggested_prompts: [
      '构建货源锁 → 策划 → 多语翻译 → 4 图 1 视频 DAG 流',
      '开启手动预演检查画布节点拓扑与预估渲染成本',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'workflow',
      blueprint_id: 'bp_full_publish',
      copilot_skill_id: 'tapnow-workflow-canvas',
    },
  },

  // ── LibTV (6) ─────────────────────────────────────────────────────────────
  {
    id: 'libtv-script-to-storyboard',
    slug: 'libtv-script-to-storyboard',
    name: 'LibTV Script to Storyboard',
    title_zh: '剧本拆解与结构化分镜',
    source: 'libtv',
    kind: 'skill',
    version: '1.1.0',
    summary: '卖点拆解编号分镜与 4 维参考拉片',
    capabilities: ['四拍结构化分镜', '4 维参考视频拉片', '跨镜卖点校验'],
    contracts: [
      'script_v2.json 编号镜位与时长精确闭合',
      '卖点变更自动触发跨镜 Ripple 检查',
    ],
    trigger_keywords: ['剧本拆解', '分镜表', '拉片', '故事板'],
    suggested_prompts: [
      '将当前 SKU 卖点拆解为 15s 5 镜分镜表与口播文案',
      '对标竞品视频执行 4 维拉片并映射到当前分镜',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'script',
      copilot_skill_id: 'script-to-shot',
    },
  },
  {
    id: 'libtv-continuity-foundry',
    slug: 'libtv-continuity-foundry',
    name: 'LibTV Continuity Foundry',
    title_zh: '四维连续性资产账本',
    source: 'libtv',
    kind: 'skill',
    version: '1.1.0',
    summary: '角色、空景、单品与色温四维连续性锁',
    capabilities: ['角色三视图与音色', '空景双视角生成', '@Image1 防串锁'],
    contracts: [
      'continuity-ledger.json 四维资产全局共享',
      '强制挂载防文字/Logo 串染背景条款',
    ],
    trigger_keywords: ['连续性', '资产账本', '防串锁', '空景双视角'],
    suggested_prompts: [
      '配置当前 SKU 四维连续性账本，锁定 @Image1 与 5200K',
      '生成吧台空景 View1/View2 双视角并绑定模特角色',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'continuity',
      copilot_skill_id: 'libtv-continuity-foundry',
    },
  },
  {
    id: 'libtv-plot-deduction-reshoot',
    slug: 'libtv-plot-deduction-reshoot',
    name: 'LibTV Plot Deduction & Reshoot',
    title_zh: '剧情推演与无损单镜重拍',
    source: 'libtv',
    kind: 'skill',
    version: '1.1.0',
    summary: '前后推演过渡桥接镜与无损单镜重拍',
    capabilities: ['前后帧推演补镜', '无损单镜重拍', '幂等防重扣'],
    contracts: [
      'reshoot-patch.json 严格隔离重拍作用域',
      '单镜重拍保留全局 idempotency_key 防重扣',
    ],
    trigger_keywords: ['剧情推演', '单镜重拍', '补镜', '局部重拍'],
    suggested_prompts: [
      '在第 2 与第 3 镜间推演一条特写过渡桥接镜',
      '仅重拍第 1 镜推镜头光学与色温，保留其余镜头',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'optics-reshoot',
      copilot_skill_id: 'plot-deduction',
    },
  },
  {
    id: 'libtv-audio-timeline-edit',
    slug: 'libtv-audio-timeline-edit',
    name: 'LibTV Audio & Timeline Edit',
    title_zh: '四轨音画与 -60dB 静音守卫',
    source: 'libtv',
    kind: 'plugin',
    version: '1.1.0',
    summary: '四轨音画时间轴与 -60dB 静音守卫',
    capabilities: ['画面/配音/配乐/字幕', '-60dB 原声静音', '多平台字幕安全区'],
    contracts: [
      '静音强制配置 decibel: -60 衰减防漏音',
      '视频生成禁 BGM，后期统一四轨装配',
    ],
    trigger_keywords: ['时间轴', '配音', '静音守卫', '-60dB', '字幕安全区'],
    suggested_prompts: [
      '装配四轨音画时间轴，启用 -60dB 静音守卫与 BGM 闪避',
      '校准 TikTok 9:16 字幕安全区避开 UI 遮挡',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'timeline-proposal',
      copilot_skill_id: 'libtv-audio-timeline-edit',
    },
  },
  {
    id: 'libtv-director-treatment',
    slug: 'libtv-director-treatment',
    name: 'LibTV Director Treatment',
    title_zh: '16:9 商业导演提案简报',
    source: 'libtv',
    kind: 'plugin',
    version: '1.1.0',
    summary: '分镜与光学参数导出 16:9 HTML 提案',
    capabilities: ['16:9 提案排版', '分镜与光学清单', '独立 HTML 导出'],
    contracts: [
      '提案页同步当前最新分镜与连续性版本',
      '支持离线浏览器审阅与打印 PDF',
    ],
    trigger_keywords: ['导演提案', '16:9 简报', '提案导出', 'Treatment'],
    suggested_prompts: [
      '基于当前分镜与连续性资产生成 16:9 商业导演提案 HTML',
      '梳理客户过稿汇报页，突出 3 组钩子 A/B 与预算',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'timeline-proposal',
      copilot_skill_id: 'libtv-director-treatment',
    },
  },
  {
    id: 'libtv-agent-open-skills',
    slug: 'libtv-agent-open-skills',
    name: 'LibTV Agent & Ripple Validator',
    title_zh: '开放 MCP 与 Ripple 校验',
    source: 'libtv',
    kind: 'plugin',
    version: '1.1.0',
    summary: '跨镜 Ripple 漂移扫描与开放 MCP 调用',
    capabilities: ['卖点/色温漂移扫描', '告警一键修复', '开放 MCP 协议'],
    contracts: [
      '变更卖点或分镜后自动触发 Ripple 校验',
      '外部调用强制 idempotency_key 防重复执行',
    ],
    trigger_keywords: ['Ripple', '一致性校验', 'MCP', '联动告警'],
    suggested_prompts: [
      '执行跨镜 Ripple 一致性扫描，定位卖点与色温偏差',
      '列出高危一致性告警并给出最小改动修复动作',
    ],
    enabled: true,
    launch_target: {
      view: 'video',
      sub_tab: 'continuity',
      copilot_skill_id: 'libtv-agent-open-skills',
    },
  },

  // ── Cross-Border E-Commerce (6) ───────────────────────────────────────────
  {
    id: 'ecom-amazon-aplus-kit',
    slug: 'ecom-amazon-aplus-kit',
    name: 'Amazon A+ Visual Kit',
    title_zh: 'Amazon 纯白首图 + A+ 套件',
    source: 'ecommerce',
    kind: 'template',
    version: '3.0.0',
    summary: 'Amazon 纯白首图、场景与微距 A+ 套件',
    capabilities: ['85% 纯白首图', '1 主+2 场景+1 细节', '英语 A+ 节奏'],
    contracts: [
      'Amazon 首图严禁水印、促销角标与背景杂物',
      '绑定 bp_amazon_fast 7 节点模板',
    ],
    trigger_keywords: ['Amazon', 'A+', '纯白主图', '美欧站'],
    suggested_prompts: [
      '套用 Amazon 出图流，规划 1 张纯白首图与 3 张详情图',
      '校验当前 SKU 首图是否符合纯白背景与留白规范',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'workflow',
      blueprint_id: 'bp_amazon_fast',
      copilot_skill_id: 'ecom-amazon-aplus-kit',
    },
  },
  {
    id: 'ecom-ozon-34-compliance',
    slug: 'ecom-ozon-34-compliance',
    name: 'Ozon 3:4 Compliance Suite',
    title_zh: 'Ozon 俄区 3:4 合规套图',
    source: 'ecommerce',
    kind: 'template',
    version: '3.0.0',
    summary: 'Ozon 3:4 竖图占比与俄语合规门禁',
    capabilities: ['3:4 构图占比校验', '俄语溢出预警', '合规雷达拦截'],
    contracts: [
      'Ozon 商品图强制 3:4 竖幅与单主体识别',
      'BLOCKED 违规项未修复前拦截上架',
    ],
    trigger_keywords: ['Ozon', '俄区', '3:4', '合规拦截'],
    suggested_prompts: [
      '对当前 SKU 执行 Ozon 3:4 合规审计并输出修复清单',
      '生成 Ozon 俄语精炼主图卖点与卢布角标方案',
    ],
    enabled: true,
    launch_target: {
      view: 'smart-ops',
      sub_tab: 'ops',
      copilot_skill_id: 'ecom-ozon-34-compliance',
    },
  },
  {
    id: 'ecom-tiktok-hook-matrix',
    slug: 'ecom-tiktok-hook-matrix',
    name: 'TikTok 9:16 Hook Matrix',
    title_zh: 'TikTok 9:16 钩子矩阵流',
    source: 'ecommerce',
    kind: 'template',
    version: '3.0.0',
    summary: 'TikTok 9:16 首帧与运镜视频节点流',
    capabilities: ['9:16 首帧转视频', 'TikTok UI 安全区', '3s 开场与口播'],
    contracts: [
      '绑定 bp_tiktok_video 8 节点竖屏短视频模板',
      '主体居中偏下并预留顶部 20% 标题留白',
    ],
    trigger_keywords: ['TikTok', '9:16', '竖屏短视频', '带货钩子'],
    suggested_prompts: [
      '套用 TikTok 9:16 短视频流并规划 3s 开场钩子',
      '生成 3 条 TikTok Shop 美区带货 15s 口播脚本',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'workflow',
      blueprint_id: 'bp_tiktok_video',
      copilot_skill_id: 'ecom-tiktok-hook-matrix',
    },
  },
  {
    id: 'ecom-profit-roi-cfo',
    slug: 'ecom-profit-roi-cfo',
    name: 'Cross-Border Profit & ROI CFO',
    title_zh: '跨境定价与毛利 CFO',
    source: 'ecommerce',
    kind: 'skill',
    version: '3.0.0',
    summary: '多平台佣金物流毛利与补货天数测算',
    capabilities: ['多平台毛利测算', '盈亏 ACOS 与补货', '成本同步与导出'],
    contracts: [
      '全链路 Decimal 高精度计算零浮点误差',
      '负毛利或高退货率 SKU 自动标红预警',
    ],
    trigger_keywords: ['毛利测算', '定价', 'ROI', '补货', 'CFO'],
    suggested_prompts: [
      '核算当前 SKU 在 Amazon 与 Ozon 的毛利率与盈亏广告上限',
      '结合库存与日销给出安全补货数量与备货节点',
    ],
    enabled: true,
    launch_target: {
      view: 'smart-ops',
      sub_tab: 'economics',
      copilot_skill_id: 'pricing-cfo',
    },
  },
  {
    id: 'ecom-de-jp-localization',
    slug: 'ecom-de-jp-localization',
    name: 'DE / JP / RU / AR Localization',
    title_zh: '多语本地化与 RTL 排版',
    source: 'ecommerce',
    kind: 'skill',
    version: '3.0.0',
    summary: '7 语种卖点转译、膨胀校验与阿语 RTL',
    capabilities: ['双引擎多图层翻译', '德语扩容与日语断行', '阿语 RTL 安全区'],
    contracts: [
      '绑定 bp_me_arabic_rtl 多语转译模板',
      '支持全文字层批量翻译并保留中文回译核对',
    ],
    trigger_keywords: ['多语翻译', 'RTL', '德语', '日语', '阿拉伯语', '本地化'],
    suggested_prompts: [
      '将当前 SKU 主图卖点本地化至德/日/阿语并查字符溢出',
      '套用中东阿语 RTL 工作流并锁定右侧安全区',
    ],
    enabled: true,
    launch_target: {
      view: 'workspace',
      sub_tab: 'studio',
      blueprint_id: 'bp_me_arabic_rtl',
      copilot_skill_id: 'ecom-de-jp-localization',
    },
  },
  {
    id: 'ecom-competitor-intel-to-batch',
    slug: 'ecom-competitor-intel-to-batch',
    name: 'Competitor Intel to Batch',
    title_zh: '竞品情报转批量任务',
    source: 'ecommerce',
    kind: 'template',
    version: '3.0.0',
    summary: '竞品调研与网页提图直转批量任务流',
    capabilities: ['价格带与差评痛点', '网页批量提取参考图', '一键转批量任务'],
    contracts: [
      '绑定 bp_full_publish 10 节点全链路模板',
      '严格区分货源锁真图与竞品构图参考',
    ],
    trigger_keywords: ['竞品情报', '关键词调研', '链接提图', '批量生产', '批量任务'],
    suggested_prompts: [
      '结合竞品差评痛点提炼 4 条视觉卖点并准备建单',
      '把调研参考图与卖点导入全链路多语出图流',
    ],
    enabled: true,
    launch_target: {
      view: 'research',
      sub_tab: 'research',
      blueprint_id: 'bp_full_publish',
      copilot_skill_id: 'ecom-competitor-intel-to-batch',
    },
  },
];

export function buildMarketplaceCounts(
  items: ReadonlyArray<MarketplaceItem>
): MarketplaceListResponse['counts'] {
  const by_source: Record<string, number> = {
    lovart: 0,
    tapnow: 0,
    libtv: 0,
    ecommerce: 0,
  };
  let enabled = 0;
  for (const item of items) {
    if (item.enabled) enabled += 1;
    by_source[item.source] = (by_source[item.source] ?? 0) + 1;
  }
  return {
    total: items.length,
    enabled,
    by_source,
  };
}

export function buildFallbackMarketplaceResponse(
  items: ReadonlyArray<MarketplaceItem> = MARKETPLACE_CATALOG
): MarketplaceListResponse {
  const cloned = items.map((item) => ({
    ...item,
    capabilities: [...item.capabilities],
    contracts: [...item.contracts],
    trigger_keywords: [...item.trigger_keywords],
    suggested_prompts: [...item.suggested_prompts],
    launch_target: { ...item.launch_target },
  }));
  return {
    items: cloned,
    counts: buildMarketplaceCounts(cloned),
  };
}

// Lightweight cross-view handoff so Home can jump directly into Marketplace pre-filtered by source
let pendingMarketplaceSourceFilter: MarketplaceSource | 'all' | null = null;

export function setPendingMarketplaceSourceFilter(
  source: MarketplaceSource | 'all'
): void {
  pendingMarketplaceSourceFilter = source;
}

export function consumePendingMarketplaceSourceFilter():
  | MarketplaceSource
  | 'all'
  | null {
  const next = pendingMarketplaceSourceFilter;
  pendingMarketplaceSourceFilter = null;
  return next;
}

export interface MarketplaceNavigationDriver {
  selectedSkuId: string | null;
  firstSkuId: string | null;
  firstTaskIdForSku: string | null;
  setActiveView: (view: WorkbenchView) => void;
  setWorkspaceSubTab: (tab: WorkspaceSubTab) => void;
  openWorkspaceTab?: (tab: WorkspaceSubTab, skuId?: string | null) => void;
  setSmartOpsTab: (tab: 'ops' | 'economics' | 'release' | 'growth-skills') => void;
  setAssetHubTab: (tab: 'folders' | 'library' | 'research' | 'extractor') => void;
  openCanvasForSku: (skuId: string) => void;
  openStudioForTask: (taskId: string) => void;
  openVideoDirector: (
    tab?: 'script' | 'continuity' | 'optics-reshoot' | 'timeline-proposal',
    skuId?: string | null
  ) => void;
  openCopilot: (options?: { prompt?: string; nodeId?: string | null }) => void;
  setNewSkuModalOpen: (open: boolean) => void;
  applyWorkflowBlueprint: (
    skuId: string,
    blueprintId: string,
    mode?: 'replace' | 'append',
    autoEnqueue?: boolean
  ) => Promise<{ workflow_name: string; summary: string; createdCount: number } | null>;
  setNotice: (notice: { type: 'info' | 'error'; text: string } | null) => void;
}

const VALID_VIDEO_TABS = new Set([
  'script',
  'continuity',
  'optics-reshoot',
  'timeline-proposal',
]);

export async function navigateForMarketplaceTarget(
  target: MarketplaceLaunchTarget,
  driver: MarketplaceNavigationDriver,
  options: { applyBlueprint?: boolean; itemTitle?: string } = {}
): Promise<void> {
  const skuId = driver.selectedSkuId ?? driver.firstSkuId;

  const routeWorkspaceTab = (tab: WorkspaceSubTab) => {
    if (driver.openWorkspaceTab) {
      driver.openWorkspaceTab(tab, skuId);
      return;
    }
    driver.setWorkspaceSubTab(tab);
    driver.setActiveView(tab);
  };

  const launchWorkflowTarget = async () => {
    if (skuId && target.blueprint_id) {
      await driver.applyWorkflowBlueprint(
        skuId,
        target.blueprint_id,
        'replace',
        false
      );
      driver.openCanvasForSku(skuId);
      return;
    }
    if (skuId) {
      driver.openCanvasForSku(skuId);
      return;
    }
    routeWorkspaceTab('workflow');
  };

  if (options.applyBlueprint && target.blueprint_id) {
    if (!skuId) {
      driver.setNotice({
        type: 'info',
        text: '请先新建 SKU 再套用模板',
      });
      driver.setNewSkuModalOpen(true);
      return;
    }
    const res = await driver.applyWorkflowBlueprint(
      skuId,
      target.blueprint_id,
      'replace',
      false
    );
    driver.openCanvasForSku(skuId);
    if (res) {
      driver.setNotice({
        type: 'info',
        text: `已创建工作流「${res.workflow_name}」`,
      });
    }
    return;
  }

  switch (target.view) {
    case 'video': {
      const tab =
        target.sub_tab && VALID_VIDEO_TABS.has(target.sub_tab)
          ? (target.sub_tab as
              | 'script'
              | 'continuity'
              | 'optics-reshoot'
              | 'timeline-proposal')
          : 'script';
      driver.openVideoDirector(tab, skuId);
      return;
    }
    case 'workspace': {
      if (target.sub_tab === 'video') {
        driver.openVideoDirector('script', skuId);
        return;
      }
      if (target.sub_tab === 'studio') {
        if (driver.firstTaskIdForSku) {
          driver.openStudioForTask(driver.firstTaskIdForSku);
        } else {
          routeWorkspaceTab('studio');
        }
        return;
      }
      if (target.sub_tab === 'workflow') {
        await launchWorkflowTarget();
        return;
      }
      if (target.sub_tab === 'brands' || target.sub_tab === 'batch') {
        routeWorkspaceTab(target.sub_tab);
        return;
      }
      driver.setActiveView('batch');
      return;
    }
    case 'batch':
    case 'matrix': {
      routeWorkspaceTab('batch');
      return;
    }
    case 'brands': {
      routeWorkspaceTab('brands');
      return;
    }
    case 'studio': {
      if (driver.firstTaskIdForSku) {
        driver.openStudioForTask(driver.firstTaskIdForSku);
      } else {
        routeWorkspaceTab('studio');
      }
      return;
    }
    case 'workflow':
    case 'canvas': {
      await launchWorkflowTarget();
      return;
    }
    case 'smart-ops':
    case 'commerce':
    case 'intel': {
      if (
        target.sub_tab === 'ops' ||
        target.sub_tab === 'economics' ||
        target.sub_tab === 'release' ||
        target.sub_tab === 'growth-skills'
      ) {
        driver.setSmartOpsTab(target.sub_tab);
      } else if (target.view === 'commerce') {
        driver.setSmartOpsTab('economics');
      } else if (target.view === 'intel') {
        driver.setSmartOpsTab('ops');
      }
      driver.setActiveView('smart-ops');
      return;
    }
    case 'research':
    case 'assets': {
      if (
        target.sub_tab === 'folders' ||
        target.sub_tab === 'library' ||
        target.sub_tab === 'research' ||
        target.sub_tab === 'extractor'
      ) {
        driver.setAssetHubTab(target.sub_tab);
      }
      driver.setActiveView('research');
      return;
    }
    default: {
      driver.setActiveView(target.view);
      if (options.itemTitle) {
        driver.setNotice({ type: 'info', text: `已进入 ${options.itemTitle}` });
      }
    }
  }
}
