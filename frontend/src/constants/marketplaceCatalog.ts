import type {
  CanonicalWorkbenchView,
  MarketplaceItem,
  MarketplaceKind,
  MarketplaceLaunchTarget,
  MarketplaceListResponse,
  MarketplaceSource,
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
    title: 'Lovart 视觉精修体系',
    version: 'v2.2.0',
    tagline: '商业品牌基因 · 17 项 2D 确定性直修 · 电商视觉证明',
    countHint: 7,
    featuredCapabilities: [
      '发丝级去背景与 RGBA 验真',
      '品牌 VI 蒸馏与规则参考板',
      'Amazon / Ozon 视觉合规隔离',
    ],
  },
  tapnow: {
    id: 'tapnow',
    label: 'TapNow',
    title: 'TapNow 节点与电影工业',
    version: 'v1.1.0',
    tagline: '双模态 DAG 画布 · 四轮电影机光学 · 3s 钩子实验室',
    countHint: 5,
    featuredCapabilities: [
      '四轮电影机焦段与 3D 球面布光',
      '3×3 九宫格多景别一键切分',
      '手动预演 0 扣费 DAG 编排',
    ],
  },
  libtv: {
    id: 'libtv',
    label: 'LibTV',
    title: 'LibTV 叙事与连续性导演',
    version: 'v1.1.0',
    tagline: '剧本转分镜 · 四维连续性锁 · 局部重拍与四轨音画',
    countHint: 6,
    featuredCapabilities: [
      '角色三视图与 @Image1 防串锁',
      '前后帧剧情推演与单镜重拍',
      '四轨音画 -60dB 守卫与 16:9 提案',
    ],
  },
  ecommerce: {
    id: 'ecommerce',
    label: '跨境电商',
    title: '跨境电商专项引擎',
    version: 'v3.0.0',
    tagline: '多平台合规门禁 · 毛利 CFO · 7 语种本地化与 RTL',
    countHint: 6,
    featuredCapabilities: [
      'Amazon 纯白主图与 5 屏 A+ 套件',
      'Ozon 3:4 合规拦截与俄语校验',
      '毛利定价 CFO 与多语 RTL 排版',
    ],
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
    summary: '7 态工作流总控，串联静图、视频与多平台视觉交付并执行验真门禁。',
    capabilities: [
      '7 态战役状态机与跨模块升级路由',
      '零双倍扣费确认与 SHA-256 产物验真',
      '统一 creative-manifest 资产血缘追踪',
    ],
    contracts: [
      'creative-manifest.json 不可变产物清单',
      '单次审批防重扣与占位事实显式声明',
      '产出必须通过像素与哈希差异检查',
    ],
    trigger_keywords: ['战役总控', '全案导演', 'campaign', '多平台交付'],
    suggested_prompts: [
      '为当前 SKU 规划从主图、A+ 详情到 15s 短视频的完整视觉战役方案',
      '梳理当前商品在 Amazon 与 Ozon 双平台的视觉交付清单与验收门禁',
    ],
    enabled: true,
    launch_target: {
      view: 'workflow',
      copilot_skill_id: 'ecommerce-strategy',
    },
  },
  {
    id: 'lovart-brand-vi',
    slug: 'lovart-brand-vi',
    name: 'Lovart Brand VI',
    title_zh: '品牌 VI 与视觉基因',
    source: 'lovart',
    kind: 'skill',
    version: '2.2.0',
    summary: '锁定 Logo 几何、品牌色板、字体层级与 3D 材质样机，确保跨渠道视觉统一。',
    capabilities: [
      'Logo 几何锁与 brand-vi-tokens 色板沉淀',
      'WCAG ≥ 4.5:1 对比度与 CMYK 出血预检',
      '纯徽标与延展双档包装样机规划',
    ],
    contracts: [
      'brand-vi-tokens.json 色板与字体不可漂移',
      '品牌正文对比度强制 ≥ 4.5:1',
    ],
    trigger_keywords: ['品牌 VI', '视觉基因', 'Logo', '包装样机', '色板'],
    suggested_prompts: [
      '基于当前品牌基因整理主辅色板、字体规范与棚拍光影指南',
      '为当前品牌输出包装盒与手提袋的材质打样建议',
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
    summary: '先锁主视觉再批量延展小红书、Instagram、YouTube 与移动端安全区套图。',
    capabilities: [
      'Hero 主视觉锁定与多尺寸重构图延展',
      '5–9 页连续叙事种草轮播视觉编排',
      '直播贴片与移动端安全区边界守卫',
    ],
    contracts: [
      '先审批 Hero 主视觉，再延展衍生尺寸',
      'campaign-matrix.json 严格隔离各平台安全区',
    ],
    trigger_keywords: ['社媒套图', '大促海报', '小红书', '多尺寸延展'],
    suggested_prompts: [
      '为当前 SKU 设计 5 页小红书与 IG 连续叙事种草套图方案',
      '锁定当前主视觉并延展为 1:1、3:4、9:16 与直播贴片多尺寸规格',
    ],
    enabled: true,
    launch_target: {
      view: 'workflow',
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
    summary: '将商品卖点拆解为可验证的视觉证明格，严格隔离平台合规规则与证据状态。',
    capabilities: [
      '卖点转 10 格视觉证明与结构拆解',
      'Verified / Pending / Blocked 卖点证据门禁',
      '单品文字防串染与独立可换促销角标层',
    ],
    contracts: [
      'sku-visual-contract.json 禁止无证据夸大卖点',
      '底图严禁烘焙不可编辑乱码文字',
    ],
    trigger_keywords: ['电商策略', '卖点拆解', '视觉证明', '促销角标'],
    suggested_prompts: [
      '将当前 SKU 的核心卖点映射为高转化首图与详情页视觉证明分镜',
      '审核当前商品卖点证据状态，标出需隔离或替换的合规风险项',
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
    summary: '规划 15s 单主题商业短视频，绑定产品物理 DNA 并提供同源静帧降级策略。',
    capabilities: [
      '15s 单一高转化主题分镜与运镜节奏',
      '商品几何 DNA 锁定与防变形约束',
      '主影片同源静帧抽帧做高保真详情动图',
    ],
    contracts: [
      'tvc-manifest.json 锁定商品物理轮廓与材质',
      '视频降级封面必须取自同源渲染帧',
    ],
    trigger_keywords: ['商业短视频', 'TVC', '同源抽帧', '15s 视频'],
    suggested_prompts: [
      '为当前商品规划 15 秒高转化商业种草短视频与同源静帧降级方案',
      '拆解商品核心材质高光镜头，确保 I2V 运镜零几何漂移',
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
    summary: '发丝级去背景、采色遮字、质感清洗、局部重绘与 4K 超分直操精修工具集。',
    capabilities: [
      '梯度感知精准去背景与 RGBA 透明导出',
      '多语种图层翻译、OCR 识字与无损矢量排版',
      '局部蒙版重绘与智能多比例扩图',
    ],
    contracts: [
      '直修优先于盲目整图重绘，蒙版外 ΔRGB < 5',
      'SHA-256 差异校验防静默空跑，保留原图对比链路',
    ],
    trigger_keywords: ['去背景', '抠图', '文字翻译', '精修', '4K', '质感清洗'],
    suggested_prompts: [
      '对当前主图执行去背景抠图、清除原图残字并检查透明通道导出质量',
      '保留主体质感，仅对底图背景执行瑕疵清洗并放大至 4K',
    ],
    enabled: true,
    launch_target: {
      view: 'studio',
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
    summary: '把过审主视觉、参考规则板与改稿反馈沉淀为团队可复用的品牌 AI 技能。',
    capabilities: [
      '参考规则板 attach_when / never_use_for 提炼',
      '品牌调性与违禁项一键封装为团队 Skill',
      '审校反馈闭环迭代与版本演进记录',
    ],
    contracts: [
      'reference-board.json 明确绑定参考图用途边界',
      '蒸馏技能必须附带触发关键词与正反例规则',
    ],
    trigger_keywords: ['技能蒸馏', '沉淀规范', '参考规则板', 'Arti'],
    suggested_prompts: [
      '将当前过审 SKU 的构图、光影与参考规则板蒸馏为可复用品牌技能',
      '总结最近改稿反馈并沉淀为团队持久化视觉记忆规则',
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
    summary: '电影机机身、焦段、光圈与 3D 球面色温布光控制，附带九宫格精准切分。',
    capabilities: [
      '机身 / 镜头焦段 / 光圈 / 影调四轮光学参数舱',
      '2000K–8000K 3D 球面主辅光方位控制',
      '2×2 / 3×3 / 4×4 多景别分镜一键确定性切分',
    ],
    contracts: [
      'cinema-shot-spec.json 统一镜头物理焦段与景深',
      '一镜到底尾接首无缝过渡与白模低成本预演',
    ],
    trigger_keywords: ['电影机', '3D 布光', '光学参数', '九宫格', '色温'],
    suggested_prompts: [
      '为当前产品配置 ARRI 机身、85mm 定焦与 5200K 轮廓光光学参数',
      '生成 3×3 九宫格一致多景别分镜提示词并自动切分归档',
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
    summary: '铸造高一致品牌代言人三视图与主体资产包，严格执行肖像合规拦截。',
    capabilities: [
      'Master Anchor v1.0 角色三视图与服饰锁',
      '风格隔离主体元素与跨镜头身份一致',
      '未经授权名人肖像合规门禁校验',
    ],
    contracts: [
      'character-manifest.json 锁定面部微特征与服装',
      '严禁使用未授权真实名人肖像生成商业物料',
    ],
    trigger_keywords: ['角色工坊', '三视图', '代言人', '合规验证'],
    suggested_prompts: [
      '为当前品牌打造一位欧美极简生活风格模特三视图与服饰锁定卡',
      '校验当前角色资产包的一致性锚点与商业肖像合规边界',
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
    summary: '锁定 3–22s 卖点证明中段，仅替换 0–3s 强反差钩子批量生成高 ROI 广告变体。',
    capabilities: [
      '痛点 / 微距 / 利益 3 组 0–3s 钩子 A/B 生成',
      '中段核心演示镜头复用降低 60% 制作成本',
      'DE(+25% 扩容) / JP 文化转创与归因命名',
    ],
    contracts: [
      'ad-matrix.json 保持中段卖点帧一致可归因',
      '多语转创严格预留德语扩容与日语敬体断行',
    ],
    trigger_keywords: ['3s 钩子', 'A/B 测试', '信息流广告', '增长实验'],
    suggested_prompts: [
      '为当前 SKU 生成 3 组 0-3 秒钩子 A/B 变体并锁定中段演示镜头复用',
      '规划美区与德区双语广告归因命名与完播率测投矩阵',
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
    title_zh: '数据驱动代码视频管线',
    source: 'tapnow',
    kind: 'plugin',
    version: '1.1.0',
    summary: '用参数化模板批量注入价格、规格对比与卖点卡片，确定性渲染多 SKU 视频片头。',
    capabilities: [
      'video-config 参数卡驱动多 SKU 批量扫参',
      '文字、参数表与价格签 100% 确定性清晰渲染',
      '9:16 竖屏信息流模板与动态数据图层合成',
    ],
    contracts: [
      '文字、图表与价格动效走确定性参数模板',
      '同一模板可跨全店 SKU 一键批量复刻',
    ],
    trigger_keywords: ['代码视频', '参数化模板', '批量视频', 'Remotion'],
    suggested_prompts: [
      '将当前 SKU 的规格参数与卖点映射为参数化 9:16 片头视频脚本',
      '批量生成 3 款竞品对比数据卡动效镜头配置',
    ],
    enabled: true,
    launch_target: {
      view: 'workflow',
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
    summary: '在 Agent 故事板与经典 DAG 节点画布间无缝切换，支持 0 扣费手动预演与模板复用。',
    capabilities: [
      'Agent 故事板 ↔ 经典 DAG 节点连线双视图',
      '手动预演 0 扣费拓扑检查与算力费用估算',
      '子图存为模板、断点续跑与九宫格快切',
    ],
    contracts: [
      'workflow.json 显式端口依赖与缓存哈希',
      '支持人工 Selection Gate 卡点与幂等执行',
    ],
    trigger_keywords: ['节点画布', 'DAG', '工作流编排', '手动预演'],
    suggested_prompts: [
      '构建“货源锁 → VLM 策划 → 多语翻译 → 4 图 1 视频 → 归档”完整 DAG 节点流',
      '开启手动预演模式检查当前画布节点拓扑与预估渲染成本',
    ],
    enabled: true,
    launch_target: {
      view: 'workflow',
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
    summary: '将商品卖点或脚本拆解为编号分镜表，绑定景别、运镜、口播与跨镜伏笔校验。',
    capabilities: [
      '自动拆解 Hook / Proof / Demo / CTA 分镜节拍',
      '4 维参考视频拉片（叙事/运镜/动作/音频）',
      '跨镜头卖点伏笔联动扫描与九宫格编译',
    ],
    contracts: [
      'script_v2.json 编号镜位与时长精确闭合',
      '修改卖点自动触发跨镜 Ripple 影响检查',
    ],
    trigger_keywords: ['剧本拆解', '分镜表', '拉片', '故事板'],
    suggested_prompts: [
      '将当前 SKU 核心卖点拆解为 15 秒 5 镜结构化分镜表与口播文案',
      '对标竞品爆款视频执行 4 维拉片并映射到当前商品分镜',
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
    summary: '统一锁定角色三视图、空景双视角、@Image1 单品几何与影调色温，杜绝跨镜跳戏。',
    capabilities: [
      '角色三视图 + 微特征 + 专属音色绑定',
      '空景 View1 → View2 空间连贯双视角生成',
      '@Image1 单品防文字串染与色温基准锁',
    ],
    contracts: [
      'continuity-ledger.json 四维资产全局共享',
      '商业产品强制挂载防文字/Logo 串染背景条款',
    ],
    trigger_keywords: ['连续性', '资产账本', '防串锁', '空景双视角'],
    suggested_prompts: [
      '配置当前 SKU 的四维连续性资产账本，锁定 @Image1 产品几何与 5200K 色温',
      '生成厨房吧台空景 View1/View2 双视角并绑定模特角色设定',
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
    summary: '在任意分镜前后推演过渡桥接镜，并对问题镜头执行毫秒级局部重拍不破坏其余镜头。',
    capabilities: [
      '任意镜位向前 / 向后剧情推演自动补镜',
      '非破坏性单镜重拍保持已过审兄弟镜不变',
      '光学与运镜微调后幂等重跑防重复扣费',
    ],
    contracts: [
      'reshoot-patch.json 严格隔离重拍作用域',
      '单镜重拍保留全局 idempotency_key 防重扣',
    ],
    trigger_keywords: ['剧情推演', '单镜重拍', '补镜', '局部重拍'],
    suggested_prompts: [
      '在第 2 镜与第 3 镜之间推演一条特写过渡桥接镜提升画面衔接',
      '仅重拍第 1 镜的开头推镜头光学与色温，保持其余已过审镜头不变',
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
    summary: '4 轨视频/旁白/配乐/字幕可视化时间轴编排，内置原声 -60dB 静音守卫与安全区。',
    capabilities: [
      '视频、多语旁白、BGM Ducking 与字幕 4 轨同步',
      '强制原声 decibel: -60 规避导出漏音缺陷',
      'TikTok / Reels / Ozon 字幕安全区可视化校准',
    ],
    contracts: [
      '静音必须显式配置 decibel: -60 衰减',
      '视频生成阶段禁 BGM，后期统一四轨装配',
    ],
    trigger_keywords: ['时间轴', '配音', '静音守卫', '-60dB', '字幕安全区'],
    suggested_prompts: [
      '为当前短视频装配四轨音画时间轴，启用 -60dB 原声静音守卫与 BGM 闪避',
      '校准 TikTok 9:16 字幕安全区避开底部文案与右侧交互按钮遮挡',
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
    summary: '一键汇总分镜表、连续性资产、光学色温与音频节拍，输出可打印 16:9 HTML 提案。',
    capabilities: [
      '16:9 宽屏商业导演提案自动排版与预览',
      '内置分镜缩略图、光学参数与连续性锁定清单',
      '一键导出独立 HTML 交付客户或团队评审',
    ],
    contracts: [
      '提案页必须同步当前最新分镜与连续性版本',
      '支持离线浏览器直接审阅与打印 PDF',
    ],
    trigger_keywords: ['导演提案', '16:9 简报', '提案导出', 'Treatment'],
    suggested_prompts: [
      '基于当前分镜与连续性资产生成 16:9 商业导演提案 HTML 审校包',
      '梳理客户过稿汇报页结构，突出 3 组钩子 A/B 与光学预算说明',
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
    title_zh: '开放 MCP 与 Ripple 联动校验',
    source: 'libtv',
    kind: 'plugin',
    version: '1.1.0',
    summary: '实时扫描卖点、色温与镜头跨镜漂移生成 Ripple 告警，并支持标准 Agent 编排调用。',
    capabilities: [
      '跨镜卖点漂移、色温冲突与产品锁自动扫描',
      '每条告警附带一键自动修复动作（重拍/补镜/合规）',
      '支持幂等键与 Dry-Run 预演的开放 Agent 协议',
    ],
    contracts: [
      '变更 SKU 卖点或分镜后自动触发 Ripple 校验',
      '外部调用强制 idempotency_key 防止重复执行',
    ],
    trigger_keywords: ['Ripple', '一致性校验', 'MCP', '联动告警'],
    suggested_prompts: [
      '立即执行跨镜头 Ripple 一致性扫描，定位卖点漂移与色温偏差',
      '列出当前分镜所有高危一致性告警并给出最小改动修复动作',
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
    summary: '一键生成符合美欧站规范的纯白合规主图、场景图与精密微距细节工作流。',
    capabilities: [
      '纯白首图 85% 主体占比与零文字合规守卫',
      '1 主图 + 2 场景 + 1 微距细节标准出图流',
      '英语直转化文案与常青 A+ 模块节奏匹配',
    ],
    contracts: [
      'Amazon 首图严禁水印、促销角标与背景杂物',
      '绑定 bp_amazon_fast 确定性 7 节点模板',
    ],
    trigger_keywords: ['Amazon', 'A+', '纯白主图', '美欧站'],
    suggested_prompts: [
      '套用 Amazon 高点击精简出图流，规划 1 张纯白首图与 3 张高转化详情图',
      '校验当前 SKU 主图是否满足 Amazon 首图纯白背景与留白规范',
    ],
    enabled: true,
    launch_target: {
      view: 'workflow',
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
    summary: '针对 Ozon 俄区 3:4 竖图占比、单品锁真与俄语卖点长度进行全链路合规门禁拦截。',
    capabilities: [
      '3:4 竖图构图与单品主体面积占比自动校验',
      '俄语西里尔文案翻译与字符溢出风险提示',
      'PASS / WARN / BLOCKED 合规雷达一键巡检',
    ],
    contracts: [
      'Ozon 商品图强制 3:4 竖幅与单主体清晰识别',
      'BLOCKED 违规项未修复前拦截上架发布',
    ],
    trigger_keywords: ['Ozon', '俄区', '3:4', '合规拦截'],
    suggested_prompts: [
      '对当前 SKU 执行 Ozon 俄区 3:4 合规审计并输出阻塞项修复清单',
      '生成一套符合 Ozon 审美的俄语精炼主图卖点与卢布促销角标方案',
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
    summary: '自动搭建 2 张竖屏高张力首帧 + 2 条 9:16 运镜视频节点流，直出爆款测投素材。',
    capabilities: [
      '9:16 竖屏首帧自动串联 5s 环绕与微距视频',
      '顶部与底部安全区自动避开 TikTok UI 遮挡',
      '3 秒强反差开场文案与高完播口播脚本',
    ],
    contracts: [
      '绑定 bp_tiktok_video 8 节点竖屏短视频模板',
      '保持主体居中偏下并预留顶部 20% 标题留白',
    ],
    trigger_keywords: ['TikTok', '9:16', '竖屏短视频', '带货钩子'],
    suggested_prompts: [
      '为当前商品一键应用 TikTok 9:16 爆款短视频工作流并规划 3 秒开场钩子',
      '生成 3 条适配 TikTok Shop 美区带货的 15 秒 UGC 口播脚本',
    ],
    enabled: true,
    launch_target: {
      view: 'workflow',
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
    summary: '精准测算多平台佣金、头程物流、汇损与广告盈亏线，同步补货安全天数并导出报表。',
    capabilities: [
      'Amazon / Ozon / TikTok / EU 多平台毛利测算',
      '盈亏平衡 ACOS / ROAS 红线与补货周期推演',
      '一键同步 SKU 成本档案并导出 CSV / JSON',
    ],
    contracts: [
      '全链路 Decimal 高精度财务计算零浮点误差',
      '负毛利或高退货率 SKU 自动标红预警',
    ],
    trigger_keywords: ['毛利测算', '定价', 'ROI', '补货', 'CFO'],
    suggested_prompts: [
      '核算当前 SKU 在 Amazon 美区与 Ozon 俄区的贡献毛利率与盈亏广告上限',
      '结合当前库存与日销速度给出安全补货数量与备货节点建议',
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
    summary: '覆盖英/德/日/法/俄/阿 7 语种卖点转译、字符膨胀校验与中东阿语 RTL 右侧留白。',
    capabilities: [
      '离线电商词典 + VLM 双引擎多图层实时翻译',
      '德语 +30% 字符膨胀校验与日语断行美学',
      '阿拉伯语 RTL 自动镜像对齐与右侧安全区',
    ],
    contracts: [
      '绑定 bp_me_arabic_rtl 多语转译与同步模板',
      '支持画布全文字层批量翻译并保留回译中文核对',
    ],
    trigger_keywords: ['多语翻译', 'RTL', '德语', '日语', '阿拉伯语', '本地化'],
    suggested_prompts: [
      '将当前 SKU 的全部主图卖点本地化至德语、日语与阿拉伯语并检查字符溢出',
      '应用中东阿语 RTL 尊享全案工作流并自动锁定右侧安全区',
    ],
    enabled: true,
    launch_target: {
      view: 'studio',
      blueprint_id: 'bp_me_arabic_rtl',
      copilot_skill_id: 'ecom-de-jp-localization',
    },
  },
  {
    id: 'ecom-competitor-intel-to-batch',
    slug: 'ecom-competitor-intel-to-batch',
    name: 'Competitor Intel to Batch',
    title_zh: '竞品情报转批量生产',
    source: 'ecommerce',
    kind: 'template',
    version: '3.0.0',
    summary: '把关键词价格带分析、竞品差评痛点与网页提图一键转化为批量 SKU 任务与全案流。',
    capabilities: [
      '关键词实时检索竞品价格带、视觉趋势与差评痛点',
      '网页链接批量提取货源图、竞品图与参考视频',
      '洞察结论一键带入新建批量任务或全链路工作流',
    ],
    contracts: [
      '绑定 bp_full_publish 10 节点全链路闭环模板',
      '严格区分货源锁真图与竞品构图参考角色',
    ],
    trigger_keywords: ['竞品情报', '关键词调研', '链接提图', '批量生产'],
    suggested_prompts: [
      '结合最新竞品调研差评痛点提炼 4 条差异化视觉卖点并准备建单',
      '把调研提炼的参考图与卖点导入全链路多语出图工作流',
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
  setActiveView: (view: CanonicalWorkbenchView) => void;
  setWorkspaceSubTab: (tab: 'batch' | 'brands') => void;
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

export async function navigateForMarketplaceTarget(
  target: MarketplaceLaunchTarget,
  driver: MarketplaceNavigationDriver,
  options: { applyBlueprint?: boolean; itemTitle?: string } = {}
): Promise<void> {
  const skuId = driver.selectedSkuId ?? driver.firstSkuId;

  if (options.applyBlueprint && target.blueprint_id) {
    if (!skuId) {
      driver.setNotice({
        type: 'info',
        text: '请先新建 1 个商品 SKU，再一键套用工作流模板',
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
      const validTabs = new Set([
        'script',
        'continuity',
        'optics-reshoot',
        'timeline-proposal',
      ]);
      const tab =
        target.sub_tab && validTabs.has(target.sub_tab)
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
      if (target.sub_tab === 'brands' || target.sub_tab === 'batch') {
        driver.setWorkspaceSubTab(target.sub_tab);
      }
      driver.setActiveView('workspace');
      return;
    }
    case 'smart-ops': {
      if (
        target.sub_tab === 'ops' ||
        target.sub_tab === 'economics' ||
        target.sub_tab === 'release' ||
        target.sub_tab === 'growth-skills'
      ) {
        driver.setSmartOpsTab(target.sub_tab);
      }
      driver.setActiveView('smart-ops');
      return;
    }
    case 'research': {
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
    case 'studio': {
      if (driver.firstTaskIdForSku) {
        driver.openStudioForTask(driver.firstTaskIdForSku);
      } else {
        driver.setActiveView('studio');
      }
      return;
    }
    case 'workflow': {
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
      } else {
        driver.setActiveView('workflow');
      }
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
