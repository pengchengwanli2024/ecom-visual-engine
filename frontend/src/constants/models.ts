import type {
  AgentConfig,
  AgentPersonaKey,
  ComfyEngineConfig,
  ComfyWorkflowTemplate,
  ConnectorItem,
  ProductionMode,
  WorkflowKey,
} from '../types/workbench';

export interface ModelOption {
  id: string;
  label: string;
  engine: 'gemini_cloud' | 'comfyui_api';
  category: 'image' | 'video' | 'vlm';
  shortDesc: string;
  supportsImageSize?: boolean;
  supportsVideoDuration?: boolean;
}
export const VLM_MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    engine: 'gemini_cloud',
    category: 'vlm',
    shortDesc: '高速多模态策划、翻译与自动质检（推荐）',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    engine: 'gemini_cloud',
    category: 'vlm',
    shortDesc: '复杂竞品拆解与高精多语种深度推理',
  },
];

export const IMAGE_MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'gemini-3.1-flash-lite-image',
    label: 'Nano Banana Lite (高速生图)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '低延迟批量 SKU 出图与局部重绘',
  },
  {
    id: 'gemini-nano-banana-2.1',
    label: 'Nano Banana 2.1 (1K/2K/4K 旗舰)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '高解析度商业主图与微距材质细节',
    supportsImageSize: true,
  },
  {
    id: 'gemini-3-pro-image',
    label: 'Nano Banana Pro (专业棚拍)',
    engine: 'gemini_cloud',
    category: 'image',
    shortDesc: '复杂构图光影与高保真产品渲染',
    supportsImageSize: true,
  },
  {
    id: 'flux1-fill-dev.safetensors',
    label: 'Flux.1 Fill Dev (ComfyUI)',
    engine: 'comfyui_api',
    category: 'image',
    shortDesc: 'BiRefNet + IC-Light 主图重打光推荐底模',
  },
  {
    id: 'flux1-dev-fp8.safetensors',
    label: 'Flux.1 Dev FP8 (ComfyUI)',
    engine: 'comfyui_api',
    category: 'image',
    shortDesc: 'Flux Redux 品牌氛围场景一致性底模',
  },
  {
    id: 'juggernautXL_ragnarok.safetensors',
    label: 'Juggernaut XL (ComfyUI)',
    engine: 'comfyui_api',
    category: 'image',
    shortDesc: '商业电商写实与高速微距细节放大',
  },
];

export const VIDEO_MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'gemini-omni-1.2-flash',
    label: 'Gemini Omni Flash (原生 MP4 视频)',
    engine: 'gemini_cloud',
    category: 'video',
    shortDesc: '原生图生视频 MP4（支持 16:9 / 9:16、5s–10s）',
    supportsVideoDuration: true,
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    label: '16:9 动态分镜首帧预览',
    engine: 'gemini_cloud',
    category: 'video',
    shortDesc: '低算力快速生成 16:9 视频关键帧确认构图',
  },
  {
    id: 'wan2.1_i2v_720p_14B_fp8.safetensors',
    label: 'Wan 2.1 I2V 14B (ComfyUI)',
    engine: 'comfyui_api',
    category: 'video',
    shortDesc: '开源高质量 720p 电商产品环绕运镜视频',
    supportsVideoDuration: true,
  },
  {
    id: 'cogvideox_5b_i2v.safetensors',
    label: 'CogVideoX 5B I2V (ComfyUI)',
    engine: 'comfyui_api',
    category: 'video',
    shortDesc: '轻量级局部GPU图生视频节点模型',
    supportsVideoDuration: true,
  },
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
      pipeline: 'Wan 2.1 I2V / Gemini Omni Flash',
      description: '读取已验证高分静态图或货源图作为首帧，按运镜指令生成展示短视频。',
      default_model: 'wan2.1_i2v_720p_14B_fp8.safetensors',
      steps: 30,
      cfg: 5.0,
      sampler_name: 'uni_pc',
      width: 1280,
      height: 720,
      custom_json: null,
      updated_at: now,
    },
  ];
}

export function createDefaultEngineConfig(): ComfyEngineConfig {
  return {
    execution_engine: 'gemini_cloud',
    server_url: 'http://127.0.0.1:8188',
    client_id: 'jaaz_studio_worker',
    max_concurrent_jobs: 2,
    default_vlm_model: 'gemini-4-hydrogen',
    default_image_model: 'gemini-3.1-flash-lite-image',
    default_video_model: 'gemini-omni-1.2-flash',
    default_image_size: '1K',
    default_video_duration: '5s',
    default_video_aspect: '16:9',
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
