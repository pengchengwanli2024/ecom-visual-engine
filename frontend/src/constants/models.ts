import type {
  AgentConfig,
  AgentPersonaKey,
  CloudVideoProvider,
  ComfyEngineConfig,
  ComfyWorkflowTemplate,
  ComputeRoutingPolicy,
  ConnectorItem,
  ImageEngineMode,
  NanoBananaModelId,
  ProductionMode,
  VideoEngineMode,
  WorkflowKey,
} from '../types/workbench';

export const RENDER_HISTORY_ARTIFACT = 'render_history';

export interface ModelOption {
  id: string;
  label: string;
  engine: 'gemini_cloud' | 'comfyui_api';
  category: 'image' | 'video' | 'vlm';
  shortDesc: string;
  costTier?: 'local_free' | 'cloud_metered';
  providerTag?: string;
  supportsImageSize?: boolean;
  supportsVideoDuration?: boolean;
}

export const VLM_MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'qwen3-1.7b',
    label: 'Local VLM · Qwen3 / Ollama (本地免费)',
    engine: 'comfyui_api',
    category: 'vlm',
    shortDesc: '本机 Ollama / LM Studio OpenAI 兼容策划与视觉质检，¥0 算力成本',
    costTier: 'local_free',
    providerTag: 'Local Free',
  },
  {
    id: 'qwen2.5-vl-3b-instruct',
    label: 'Local VL · Qwen2.5-VL (本地多模态质检)',
    engine: 'comfyui_api',
    category: 'vlm',
    shortDesc: '本地图像一致性与留白质检模型，支持 Redis GPU 租约调度',
    costTier: 'local_free',
    providerTag: 'Local Free',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (云端多模态)',
    engine: 'gemini_cloud',
    category: 'vlm',
    shortDesc: '高速多模态策划、多语种翻译与自动质检（云端按量）',
    costTier: 'cloud_metered',
    providerTag: 'Cloud',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon (云端深度推理)',
    engine: 'gemini_cloud',
    category: 'vlm',
    shortDesc: '复杂竞品拆解与高精多语种深度推理（云端按量）',
    costTier: 'cloud_metered',
    providerTag: 'Cloud',
  },
];

export const IMAGE_MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'comfy-image',
    label: 'ComfyUI 本地工作流 (免费算力 ¥0)',
    engine: 'comfyui_api',
    category: 'image',
    shortDesc: '调用本机 127.0.0.1:8188 ComfyUI + GPU 独占租约，批量出图零扣费',
    costTier: 'local_free',
    providerTag: 'Local Free',
  },
  {
    id: 'flux1-fill-dev.safetensors',
    label: 'Flux.1 Fill Dev (ComfyUI 本地)',
    engine: 'comfyui_api',
    category: 'image',
    shortDesc: 'BiRefNet + IC-Light 主图重打光推荐本地底模（¥0）',
    costTier: 'local_free',
    providerTag: 'Local Free',
  },
  {
    id: 'flux1-dev-fp8.safetensors',
    label: 'Flux.1 Dev FP8 (ComfyUI 本地)',
    engine: 'comfyui_api',
    category: 'image',
    shortDesc: 'Flux Redux 品牌氛围场景一致性本地底模（¥0）',
    costTier: 'local_free',
    providerTag: 'Local Free',
  },
  {
    id: 'juggernautXL_ragnarok.safetensors',
    label: 'Juggernaut XL (ComfyUI 本地)',
    engine: 'comfyui_api',
    category: 'image',
    shortDesc: '商业电商写实与高速微距细节放大本地底模（¥0）',
    costTier: 'local_free',
    providerTag: 'Local Free',
  },
  {
    id: 'gemini-nano-banana-3',
    label: 'Nano Banana 3 (云端旗舰 · 多图锁真)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '旗舰级商品外形锁真、材质光影精修与 SHA-256 防空转校验',
    costTier: 'cloud_metered',
    providerTag: 'Nano Banana',
    supportsImageSize: true,
  },
  {
    id: 'gemini-nano-banana-2.1',
    label: 'Nano Banana 2.1 (1K/2K/4K 商业主图)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '高解析度商业主图与微距材质细节（云端按量）',
    costTier: 'cloud_metered',
    providerTag: 'Nano Banana',
    supportsImageSize: true,
  },
  {
    id: 'gemini-3.1-flash-image',
    label: 'Nano Banana 3.1 Flash (极速精修)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '低延迟批量 SKU 云端直出、2D 去背与质感清洗',
    costTier: 'cloud_metered',
    providerTag: 'Nano Banana',
    supportsImageSize: true,
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    label: 'Nano Banana Lite (兼容极速档)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '低延迟批量 SKU 出图与局部重绘',
    costTier: 'cloud_metered',
    providerTag: 'Nano Banana',
  },
  {
    id: 'gemini-3-pro-image',
    label: 'Nano Banana Pro (专业棚拍)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '复杂构图光影与高保真产品渲染',
    costTier: 'cloud_metered',
    providerTag: 'Nano Banana',
    supportsImageSize: true,
  },
];

export const VIDEO_MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'minimax-h3-i2v',
    label: 'MiniMax H3 本地 ComfyUI 图生视频 (¥0)',
    engine: 'comfyui_api',
    category: 'video',
    shortDesc: '从人工批准的场景图在本机 ComfyUI 生成横屏或竖屏短片，零云端扣费',
    costTier: 'local_free',
    providerTag: 'Local Free',
    supportsVideoDuration: true,
  },
  {
    id: 'gemini-omni-1.2-flash',
    label: 'Gemini Video / Veo (原生 MP4 视频)',
    engine: 'gemini_cloud',
    category: 'video',
    shortDesc: 'Google GenAI 原生图生视频 MP4（支持 16:9 / 9:16、5s–10s）',
    costTier: 'cloud_metered',
    providerTag: 'Gemini Video',
    supportsVideoDuration: true,
  },
  {
    id: 'kling-v2-master',
    label: 'Kling v2 Master (可灵云端 I2V)',
    engine: 'gemini_cloud',
    category: 'video',
    shortDesc: '电影级商品物理运镜与首帧锁定，支持幂等键防重提交',
    costTier: 'cloud_metered',
    providerTag: 'Kling API',
    supportsVideoDuration: true,
  },
  {
    id: 'seedance-2.0',
    label: 'Seedance 2.0 (即梦/豆包云端视频)',
    engine: 'gemini_cloud',
    category: 'video',
    shortDesc: '电商带货节奏与高速动态分镜成片，支持 9:16 竖屏直出',
    costTier: 'cloud_metered',
    providerTag: 'Seedance API',
    supportsVideoDuration: true,
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    label: '16:9 动态分镜首帧预览',
    engine: 'gemini_cloud',
    category: 'video',
    shortDesc: '低算力快速生成 16:9 视频关键帧确认构图',
    costTier: 'cloud_metered',
    providerTag: 'Preview',
  },
];

export interface ComputeRoutingPresetMeta {
  id: ComputeRoutingPolicy;
  title: string;
  badge: string;
  tier: 'local_free' | 'hybrid' | 'cloud_metered';
  desc: string;
  draftRoute: string;
  finalRoute: string;
}

export const COMPUTE_ROUTING_PRESETS: ComputeRoutingPresetMeta[] = [
  {
    id: 'local_batch',
    title: '本地免费批量',
    badge: '本地算力 ¥0',
    tier: 'local_free',
    desc: '优先本机 ComfyUI GPU 与 Ollama/LM Studio，批量跑图与质检零云端扣费。',
    draftRoute: 'Local ComfyUI / Offline',
    finalRoute: 'Local ComfyUI / Offline',
  },
  {
    id: 'hybrid_draft_local_final_cloud',
    title: '混合：本地初稿 + 云端终渲',
    badge: '混合路由推荐',
    tier: 'hybrid',
    desc: '初稿探索与多版本试排走本机 ¥0，最终 Hero 主图/精修/短视频切云端旗舰。',
    draftRoute: 'Local Free (¥0)',
    finalRoute: 'Nano Banana / Cloud Video',
  },
  {
    id: 'cloud_flagship',
    title: '云端旗舰精修',
    badge: '云端按量计费',
    tier: 'cloud_metered',
    desc: '全链路优先 Nano Banana 多图锁真与云端视频引擎；未配 Key 自动回退本地。',
    draftRoute: 'Nano Banana / Cloud',
    finalRoute: 'Nano Banana / Cloud Video',
  },
];

export const NANO_BANANA_MODEL_OPTIONS: Array<{
  id: NanoBananaModelId;
  label: string;
  desc: string;
}> = [
  {
    id: 'gemini-nano-banana-3',
    label: 'gemini-nano-banana-3（旗舰精修）',
    desc: '最高材质保真与多参考图产品外形锁定',
  },
  {
    id: 'gemini-nano-banana-2.1',
    label: 'gemini-nano-banana-2.1（商业均衡）',
    desc: '1K/2K/4K 商业电商主图与微距光影',
  },
  {
    id: 'gemini-3.1-flash-image',
    label: 'gemini-3.1-flash-image（极速直出）',
    desc: '低延迟多格生成与 2D 一键精修',
  },
];

export const CLOUD_VIDEO_PROVIDER_OPTIONS: Array<{
  id: CloudVideoProvider;
  label: string;
  defaultModel: string;
  envHint: string;
  desc: string;
}> = [
  {
    id: 'gemini_video',
    label: 'Gemini Video / Veo',
    defaultModel: 'gemini-omni-1.2-flash',
    envHint: 'GEMINI_API_KEY',
    desc: 'Google GenAI 原生图生视频，与 Nano Banana 共用密钥',
  },
  {
    id: 'kling_api',
    label: 'Kling API（可灵）',
    defaultModel: 'kling-v2-master',
    envHint: 'KLING_API_KEY',
    desc: '电影级稳定物理运镜，内置 X-Idempotency-Key 幂等防重',
  },
  {
    id: 'seedance_api',
    label: 'Seedance API（即梦）',
    defaultModel: 'seedance-2.0',
    envHint: 'SEEDANCE_API_KEY + BASE_URL',
    desc: '高频短视频带货节奏，支持首帧锁真与 9:16 竖屏',
  },
];

export const IMAGE_MODE_PREFERENCE_OPTIONS: Array<{
  value: 'inherit' | ImageEngineMode;
  label: string;
}> = [
  { value: 'inherit', label: '跟随算力路由策略（自动）' },
  { value: 'local', label: '本地 ComfyUI GPU（¥0 免费）' },
  { value: 'offline', label: '离线高保真影棚预览（¥0 免费）' },
  { value: 'serverless', label: '自建 Serverless Comfy 网关' },
  { value: 'nano_banana', label: 'Nano Banana 云端生图（按量计费）' },
];

export const VIDEO_MODE_PREFERENCE_OPTIONS: Array<{
  value: 'inherit' | VideoEngineMode;
  label: string;
}> = [
  { value: 'inherit', label: '跟随算力路由策略（自动）' },
  { value: 'local', label: '本地 ComfyUI MiniMax H3（¥0 免费）' },
  { value: 'offline', label: '离线 / 外部导入成片（¥0 免费）' },
  { value: 'serverless', label: '自建 Serverless 视频网关' },
  { value: 'gemini_video', label: 'Gemini Video / Veo（云端按量）' },
  { value: 'kling_api', label: 'Kling API 可灵（云端按量）' },
  { value: 'seedance_api', label: 'Seedance API 即梦（云端按量）' },
];

export const PRODUCTION_MODE_OPTIONS: Array<{
  value: ProductionMode;
  label: string;
  shortLabel: string;
  desc: string;
}> = [
  {
    value: 'image_only',
    label: '仅生图（8格静态图）',
    shortLabel: '仅生图',
    desc: '生成 1 主图 + 4 场景 + 3 细节，跳过高算力视频',
  },
  {
    value: 'image_and_video',
    label: '生图 + 生视频（全10格）',
    shortLabel: '图+视频',
    desc: '先批量出图，确认高分图后解锁 2 格短视频',
  },
  {
    value: 'video_only',
    label: '仅生视频（2格短视频）',
    shortLabel: '仅生视频',
    desc: '直接基于货源图或已有首帧运行图生视频节点',
  },
];

export function createDefaultComfyWorkflows(): ComfyWorkflowTemplate[] {
  const now = new Date().toISOString();
  return [
    {
      workflow_key: 'wf_relight_main',
      name: '主图重打光流水线',
      mode: 'image',
      pipeline: 'BiRefNet -> Flux Fill -> IC-Light',
      description: '锁定货源产品几何轮廓，重构电商高点击棚拍背景与边缘投影。',
      default_model: 'flux1-fill-dev.safetensors',
      steps: 28,
      cfg: 3.5,
      sampler_name: 'euler',
      width: 1024,
      height: 1024,
      custom_json: null,
      updated_at: now,
    },
    {
      workflow_key: 'wf_scene_style',
      name: '场景风格统一流水线',
      mode: 'image',
      pipeline: 'Flux Dev + Flux Redux + ControlNet Depth',
      description: '注入品牌情绪板色彩与光线氛围，保证跨 SKU 场景图视觉统一。',
      default_model: 'flux1-dev-fp8.safetensors',
      steps: 26,
      cfg: 3.5,
      sampler_name: 'euler',
      width: 1152,
      height: 896,
      custom_json: null,
      updated_at: now,
    },
    {
      workflow_key: 'wf_macro_detail',
      name: '微距细节放大流水线',
      mode: 'image',
      pipeline: 'Crop & Stitch -> SUPIR / Ultimate SD Upscale',
      description: '聚焦金属滚花、材质肌理与精密刻度，保留高清晰锐度与留白区。',
      default_model: 'juggernautXL_ragnarok.safetensors',
      steps: 24,
      cfg: 4.5,
      sampler_name: 'dpmpp_2m',
      width: 1024,
      height: 1024,
      custom_json: null,
      updated_at: now,
    },
    {
      workflow_key: 'wf_i2v_video',
      name: '高算力图生视频流水线',
      mode: 'video',
      pipeline: 'MiniMax H3 图生视频',
      description: '读取人工批准的场景图作为首帧，按任务比例、时长和运镜生成短视频。',
      default_model: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
      steps: 8,
      cfg: 1.0,
      sampler_name: 'res_multistep',
      width: 1024,
      height: 576,
      custom_json: null,
      updated_at: now,
    },
  ];
}

export function createDefaultEngineConfig(): ComfyEngineConfig {
  return {
    execution_engine: 'comfyui_api',
    server_url: 'http://127.0.0.1:8188',
    client_id: 'jaaz_studio_worker',
    max_concurrent_jobs: 2,
    default_vlm_model: 'qwen3-1.7b',
    default_image_model: 'comfy-image',
    default_video_model: 'minimax-h3-i2v',
    default_image_size: '1K',
    default_video_duration: '5s',
    default_video_aspect: '16:9',
    routing_policy: 'local_batch',
    image_mode_preference: 'inherit',
    video_mode_preference: 'inherit',
    nano_banana_model: 'gemini-nano-banana-3',
    cloud_video_provider: 'gemini_video',
    cloud_video_model: 'gemini-omni-1.2-flash',
    last_ping_ok: null,
    last_ping_message: '未测试本地/云端 ComfyUI 连通性',
    workflows: createDefaultComfyWorkflows(),
  };
}

export function getWorkflowDefaultByKey(key: WorkflowKey): ComfyWorkflowTemplate {
  return (
    createDefaultComfyWorkflows().find((w) => w.workflow_key === key) ??
    createDefaultComfyWorkflows()[0]
  );
}

export const AGENT_PERSONA_PRESETS: Array<{
  key: AgentPersonaKey;
  label: string;
  desc: string;
  systemPrompt: string;
}> = [
  {
    key: 'creative_director',
    label: 'Lovart 视觉创意总监',
    desc: '统筹画布一致性、材质光影与品牌基因对齐，擅长全局调色与构图优化',
    systemPrompt:
      '你是 EcomFlow Studio 的首席视觉创意总监（风格对标 Lovart & TapNow）。你直接操控画布上的所有分镜节点，优先保障品牌色调、布光色温、镜头焦段与零画面错字规范高度一致。',
  },
  {
    key: 'conversion_optimizer',
    label: '跨境爆款转化专家',
    desc: '聚焦 Amazon / TikTok Shop 高点击主图结构、痛点卖点提炼与竞品差异化',
    systemPrompt:
      '你是资深跨境电商转化率专家。擅长从竞品与货源对比中找出差异化卖点，优化主图视觉锚点、卖点留白排版与短视频前 3 秒吸睛运镜。',
  },
  {
    key: 'storyboard_director',
    label: '影策动态分镜导演',
    desc: '专攻图生视频运镜、景别节奏与分镜剧本表编排',
    systemPrompt:
      '你是电商广告短视频分镜导演（对标影策 Open-AI-Canvas）。专注于景别切换、缓慢环绕/微距推轨运镜指令与音画留白节奏，确保 I2V 视频稳定不形变。',
  },
  {
    key: 'localization_qa',
    label: '多语种本地化与质检官',
    desc: '严控英/法/德/阿/俄母语化表达、RTL 留白翻转与画面零乱码合规',
    systemPrompt:
      '你是跨境多语种本地化与视觉合规质检官。严格核验德语长词、阿拉伯语 RTL 留白方向与所有技术参数一致性，杜绝画面乱码文字与翻译腔。',
  },
];

export function createDefaultAgentConfig(): AgentConfig {
  return {
    persona: 'creative_director',
    model_id: 'gemini-4-hydrogen',
    thinking_level: 'MEDIUM',
    system_prompt: AGENT_PERSONA_PRESETS[0].systemPrompt,
    enable_search_grounding: true,
    enable_mcp_tools: true,
    custom_llm_base_url: 'http://127.0.0.1:11434/v1',
    custom_llm_model: 'qwen2.5-vl:7b',
    custom_llm_env_key_name: 'CUSTOM_LLM_API_KEY',
    updated_at: new Date().toISOString(),
  };
}

export function createDefaultConnectors(): ConnectorItem[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'conn_oauth_github',
      name: 'GitHub OAuth 资产与工作流仓库',
      type: 'oauth',
      provider: 'github',
      description: '通过 OAuth 弹窗授权连接 GitHub，用于同步 ComfyUI JSON 工作流与品牌视觉规范库',
      enabled: true,
      scopes: ['read:user', 'repo'],
      status: 'disconnected',
      last_message: '等待 OAuth 授权连接',
      updated_at: now,
    },
    {
      id: 'conn_oauth_notion',
      name: 'Notion OAuth 选品与脚本知识库',
      type: 'oauth',
      provider: 'notion',
      description: '授权接入 Notion 选品表，将 AI 竞品调研总结与 SKU 卖点自动沉淀到团队文档',
      enabled: true,
      scopes: ['read_content', 'insert_content'],
      status: 'disconnected',
      last_message: '等待 OAuth 授权连接',
      updated_at: now,
    },
    {
      id: 'conn_oauth_shopify',
      name: 'Shopify 店铺商品 OAuth 同步',
      type: 'oauth',
      provider: 'shopify',
      description: '连接独立站 Shopify 商品目录，一键回传过审主图、详情图与商品视频',
      enabled: false,
      scopes: ['read_products', 'write_products'],
      status: 'disconnected',
      last_message: '等待配置 Shopify OAuth 凭据',
      updated_at: now,
    },
    {
      id: 'conn_mcp_scraper',
      name: 'MCP · 电商货源与竞品解析服务',
      type: 'mcp',
      provider: 'mcp_http',
      description: '接入标准 Model Context Protocol (Streamable HTTP / SSE) 工具，供画布 Agent 实时调用',
      enabled: true,
      endpoint_url: 'http://127.0.0.1:8787/mcp',
      transport: 'streamable-http',
      auth_env_var: 'MCP_AUTH_TOKEN',
      status: 'disconnected',
      last_message: '点击“测试连接”以执行 JSON-RPC initialize & tools/list 握手',
      discovered_tools: [],
      updated_at: now,
    },
    {
      id: 'conn_webhook_n8n',
      name: 'N8N 自动化回传 Webhook',
      type: 'webhook',
      provider: 'n8n',
      description: '对标 N8N Webhook 节点：SKU 质检通过或调研完成时自动推送 JSON 到外部自动化流',
      enabled: true,
      endpoint_url: '',
      transport: 'http-post',
      auth_env_var: 'MCP_AUTH_TOKEN',
      status: 'unconfigured',
      last_message: '请填入 N8N Webhook URL 后测试触发',
      updated_at: now,
    },
    {
      id: 'conn_webhook_dify',
      name: 'Dify Workflow 外部编排插件',
      type: 'webhook',
      provider: 'dify',
      description: '连接 Dify Workflow / Agent API 网关，实现外部知识库检索或 ERP 选品联动',
      enabled: false,
      endpoint_url: '',
      transport: 'http-post',
      auth_env_var: 'CUSTOM_LLM_API_KEY',
      status: 'unconfigured',
      last_message: '请填入 Dify Workflow API Endpoint',
      updated_at: now,
    },
  ];
}
