import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Blocks,
  Bot,
  Brain,
  Cloud,
  CloudUpload,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  LogOut,
  Moon,
  Pencil,
  Pin,
  PlugZap,
  Plus,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Video,
  Wand2,
  Workflow,
} from 'lucide-react';
import {
  AGENT_PERSONA_PRESETS,
  CLOUD_VIDEO_PROVIDER_OPTIONS,
  COMPUTE_ROUTING_PRESETS,
  IMAGE_MODEL_OPTIONS,
  IMAGE_MODE_PREFERENCE_OPTIONS,
  NANO_BANANA_MODEL_OPTIONS,
  VIDEO_MODEL_OPTIONS,
  VIDEO_MODE_PREFERENCE_OPTIONS,
  VLM_MODEL_OPTIONS,
} from '../constants/models';
import { NODE_MODULE_CATEGORIES } from '../constants/nodeModules';
import {
  fetchEngineHealth,
  fetchEngineRuntimeStatus,
  testCloudEngineConnection,
  testVlmConnection,
  type CloudTestProvider,
  type EngineHealthResponse,
  type EngineRuntimeStatus,
} from '../api/engine';
import {
  useWorkbenchStore,
  type EngineDrawerTab,
} from '../store/useWorkbenchStore';
import type {
  AgentPersonaKey,
  AgentSkill,
  AgentThinkingLevel,
  CloudVideoProvider,
  ComfyWorkflowTemplate,
  ComputeRoutingPolicy,
  ConnectorType,
  ExecutionEngine,
  ImageEngineMode,
  MemoryScope,
  MemoryTier,
  NodeModuleCategory,
  NodeModuleDefinition,
  OAuthProviderConfig,
  OAuthProviderId,
  SkillCategory,
  UserRole,
  VideoEngineMode,
  WorkflowKey,
} from '../types/workbench';
import { NodeModuleEditorModal } from './NodeModuleEditorModal';

const SAMPLER_OPTIONS = ['euler', 'euler_ancestral', 'dpmpp_2m', 'dpmpp_sde', 'uni_pc'];

const ROLE_OPTIONS: Array<{ value: UserRole; label: string }> = [
  { value: 'admin', label: '管理员' },
  { value: 'editor', label: '编辑者' },
  { value: 'reviewer', label: '审校员' },
  { value: 'viewer', label: '只读访客' },
];

const OAUTH_META: Record<
  OAuthProviderId,
  { label: string; defaultSecretEnv: string; defaultScopes: string }
> = {
  github: {
    label: 'GitHub',
    defaultSecretEnv: 'GITHUB_CLIENT_SECRET',
    defaultScopes: 'read:user repo',
  },
  notion: {
    label: 'Notion',
    defaultSecretEnv: 'NOTION_CLIENT_SECRET',
    defaultScopes: 'read_content insert_content',
  },
  shopify: {
    label: 'Shopify',
    defaultSecretEnv: 'SHOPIFY_CLIENT_SECRET',
    defaultScopes: 'read_products,write_products',
  },
  custom: {
    label: '自定义 OAuth',
    defaultSecretEnv: 'CUSTOM_OAUTH_CLIENT_SECRET',
    defaultScopes: 'openid profile',
  },
};

interface OAuthProviderStatus {
  provider: OAuthProviderId;
  configured: boolean;
  clientIdConfigured: boolean;
  secretEnvVar: string;
  secretConfigured: boolean;
  hasActiveSession: boolean;
  accountLabel?: string;
  redirectUri: string;
}

interface AuditEventItem {
  id: string;
  actor_id: string | null;
  actor_role: string;
  action: string;
  target: string;
  status_code: number;
  created_at: string;
}

const SIDEBAR_TABS: Array<{
  id: EngineDrawerTab;
  label: string;
  icon: typeof Users;
}> = [
  { id: 'members', label: '成员与权限', icon: Users },
  { id: 'nodes', label: '节点模块库', icon: Blocks },
  { id: 'skills', label: '技能与插件', icon: Sparkles },
  { id: 'memory', label: '记忆与进化', icon: Brain },
  { id: 'engine', label: '引擎与模型', icon: Cpu },
  { id: 'workflows', label: 'ComfyUI 模板', icon: Workflow },
  { id: 'oauth', label: '外部集成 OAuth', icon: KeyRound },
  { id: 'connectors', label: 'MCP 与连接器', icon: PlugZap },
];

const SKILL_CATEGORIES: Array<{ id: SkillCategory; label: string }> = [
  { id: 'visual', label: '视觉出图' },
  { id: 'copywriting', label: '电商文案' },
  { id: 'localization', label: '多语本地化' },
  { id: 'workflow', label: '工作流编排' },
  { id: 'qa', label: '质检审校' },
  { id: 'plugin', label: '扩展插件' },
];

const INSTALLABLE_SKILL_GALLERY: Array<{
  slug: string;
  name: string;
  category: SkillCategory;
  description: string;
  instructions: string;
  trigger_keywords: string[];
}> = [
  {
    slug: 'amazon-aplus-comparison-grid',
    name: 'Amazon A+ 模块对比图规范',
    category: 'visual',
    description: '适用于亚马逊 A+ 详情横幅与多型号参数对比图的留白与镜头规范。',
    instructions:
      '1. A+ 横幅采用 16:9 宽幅构图，产品主体偏置单侧 42% 宽度，另一侧留净色或柔焦材质底。\n2. 严禁画面生成文字表格，参数通过精修排版台矢量组件叠层输出。',
    trigger_keywords: ['Amazon', 'A+', '详情横幅', '16:9'],
  },
  {
    slug: 'tiktok-916-hook-motion',
    name: 'TikTok 9:16 黄金3秒运镜脚本',
    category: 'workflow',
    description: '优化图生视频 I2V 前 3 秒的推镜节奏与产品高光聚焦，提升完播率。',
    instructions:
      '1. 竖屏视频强制 9:16 画幅，首帧优先串联高分场景图或微距质感图。\n2. 运镜指令强调前 2 秒快速微距推进 + 后 3 秒柔和环绕，避免大幅度形变切镜。',
    trigger_keywords: ['TikTok', '9:16', '短视频', 'I2V'],
  },
  {
    slug: 'de-ru-long-word-guard',
    name: '德语/俄语长词防折行溢出保护',
    category: 'localization',
    description: '控制德语复合词与西里尔字符在主图安全区内的字数上限与字号缩放。',
    instructions:
      '1. 德语/俄语主标题严格控制在 24 字符以内，副标题不超过 52 字符。\n2. 排版优先采用底部通栏或加宽至 42% 的左侧信息区，防止断词破坏观感。',
    trigger_keywords: ['德语', '俄语', 'Ozon', 'DACH', 'de', 'ru'],
  },
  {
    slug: 'shopify-seo-asset-tagger',
    name: 'Shopify 同步与 Alt SEO 规范',
    category: 'plugin',
    description: '同步商品视觉资产至 Shopify/GitHub 前自动生成高转化英文 Alt 与材质标签。',
    instructions:
      '1. 同步导出前校验 SKU 型号、变体颜色与核心卖点完整性。\n2. 输出英文视觉标题控制在 60 字符内，突出材质工艺与使用场景。',
    trigger_keywords: ['Shopify', 'SEO', '同步', '导出'],
  },
];

export function SettingsAdminView() {
  const {
    skus,
    selectedSkuId,
    engineConfig,
    agentConfig,
    connectors,
    oauthConfigs,
    nodeModules,
    users,
    onlinePresence,
    activityLog,
    skills,
    memories,
    evolutionProposals,
    evolutionHistory,
    currentUser,
    currentWorkspaceId,
    workspaces,
    adminClaimed,
    engineDrawerTab,
    setEngineDrawerTab,
    setAuthModalOpen,
    updateEngineConfig,
    testComfyServer,
    updateComfyWorkflow,
    resetComfyWorkflow,
    updateAgentConfig,
    createConnector,
    updateConnector,
    deleteConnector,
    testConnector,
    updateOAuthConfig,
    disconnectOAuth,
    syncOAuthAssets,
    createNodeModule,
    updateNodeModule,
    deleteNodeModule,
    resetBuiltinNodeModules,
    createWorkspaceUser,
    createWorkspace,
    updateWorkspaceUser,
    deleteWorkspaceUser,
    createSkill,
    updateSkill,
    deleteSkill,
    optimizeSkill,
    createMemory,
    updateMemory,
    deleteMemory,
    runDreamEvolution,
    applyEvolutionProposal,
    dismissEvolutionProposal,
    fetchState,
    setNotice,
  } = useWorkbenchStore();

  // --- Members draft ---
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<UserRole>('editor');
  const [newMemberTitle, setNewMemberTitle] = useState('');
  const [newMemberPass, setNewMemberPass] = useState('');
  const [addingMember, setAddingMember] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [orphanPreview, setOrphanPreview] = useState<{
    count: number;
    total_bytes: number;
  } | null>(null);
  const [scanningOrphans, setScanningOrphans] = useState(false);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [retentionDays, setRetentionDays] = useState(30);
  const [retentionPreview, setRetentionPreview] = useState<{
    older_than_days: number;
    prunable: {
      workflow_runs: number;
      collection_jobs: number;
      total: number;
    };
    totals: {
      workflow_runs: number;
      collection_jobs: number;
    };
    protected: {
      active_workflow_runs: number;
      active_collection_jobs: number;
      audit_events: number;
      ai_patch_events: number;
      commerce_snapshots: number;
      intel_reports: number;
    };
  } | null>(null);
  const [scanningRetention, setScanningRetention] = useState(false);
  const [cleaningRetention, setCleaningRetention] = useState(false);
  const [auditEvents, setAuditEvents] = useState<AuditEventItem[]>([]);

  // --- Node module editor modal ---
  const [nodeFilterCat, setNodeFilterCat] = useState<'all' | NodeModuleCategory>('all');
  const [editingNodeModule, setEditingNodeModule] = useState<
    NodeModuleDefinition | null | 'new'
  >(null);

  // --- Engine & Agent draft ---
  const [executionEngine, setExecutionEngine] = useState<ExecutionEngine>(
    engineConfig.execution_engine
  );
  const [serverUrl, setServerUrl] = useState(engineConfig.server_url);
  const [maxConcurrent, setMaxConcurrent] = useState(engineConfig.max_concurrent_jobs);
  const [defaultVlm, setDefaultVlm] = useState(engineConfig.default_vlm_model);
  const [defaultImageModel, setDefaultImageModel] = useState(
    engineConfig.default_image_model
  );
  const [defaultVideoModel, setDefaultVideoModel] = useState(
    engineConfig.default_video_model
  );
  const [defaultImageSize, setDefaultImageSize] = useState<'1K' | '2K' | '4K'>(
    engineConfig.default_image_size
  );
  const [defaultVideoDuration, setDefaultVideoDuration] = useState<'5s' | '8s' | '10s'>(
    engineConfig.default_video_duration
  );
  const [routingPolicy, setRoutingPolicy] = useState<ComputeRoutingPolicy>(
    engineConfig.routing_policy ?? 'local_batch'
  );
  const [imageModePref, setImageModePref] = useState<'inherit' | ImageEngineMode>(
    engineConfig.image_mode_preference ?? 'inherit'
  );
  const [videoModePref, setVideoModePref] = useState<'inherit' | VideoEngineMode>(
    engineConfig.video_mode_preference ?? 'inherit'
  );
  const [nanoBananaModel, setNanoBananaModel] = useState<string>(
    engineConfig.nano_banana_model ?? 'gemini-nano-banana-3'
  );
  const [cloudVideoProvider, setCloudVideoProvider] = useState<CloudVideoProvider>(
    engineConfig.cloud_video_provider ?? 'gemini_video'
  );
  const [cloudVideoModel, setCloudVideoModel] = useState<string>(
    engineConfig.cloud_video_model ?? 'gemini-omni-1.2-flash'
  );
  const [agentPersona, setAgentPersona] = useState<AgentPersonaKey>(agentConfig.persona);
  const [agentModel, setAgentModel] = useState(agentConfig.model_id);
  const [agentThinking, setAgentThinking] = useState<AgentThinkingLevel>(
    agentConfig.thinking_level
  );
  const [agentPrompt, setAgentPrompt] = useState(agentConfig.system_prompt);
  const [savingEngine, setSavingEngine] = useState(false);
  const [testingComfy, setTestingComfy] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState<EngineRuntimeStatus | null>(null);
  const [engineHealth, setEngineHealth] = useState<EngineHealthResponse | null>(null);
  const [testingVlm, setTestingVlm] = useState(false);
  const [vlmProbe, setVlmProbe] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingCloudProvider, setTestingCloudProvider] =
    useState<CloudTestProvider | null>(null);
  const [cloudProbe, setCloudProbe] = useState<{
    ok: boolean;
    provider: string;
    message: string;
    metered_warning?: string;
  } | null>(null);

  const loadRuntimeStatus = useCallback(async () => {
    const [status, health] = await Promise.all([
      fetchEngineRuntimeStatus(),
      fetchEngineHealth(),
    ]);
    if (status) setRuntimeStatus(status);
    if (health) setEngineHealth(health);
  }, []);

  useEffect(() => {
    if (engineDrawerTab === 'engine') {
      void loadRuntimeStatus();
    }
  }, [engineDrawerTab, loadRuntimeStatus]);

  // 切换工作区或后端配置刷新时，同步引擎与智能体表单草稿，避免拿旧工作区参数覆盖新工作区。
  useEffect(() => {
    setExecutionEngine(engineConfig.execution_engine);
    setServerUrl(engineConfig.server_url);
    setMaxConcurrent(engineConfig.max_concurrent_jobs);
    setDefaultVlm(engineConfig.default_vlm_model);
    setDefaultImageModel(engineConfig.default_image_model);
    setDefaultVideoModel(engineConfig.default_video_model);
    setDefaultImageSize(engineConfig.default_image_size);
    setDefaultVideoDuration(engineConfig.default_video_duration);
    setRoutingPolicy(engineConfig.routing_policy ?? 'local_batch');
    setImageModePref(engineConfig.image_mode_preference ?? 'inherit');
    setVideoModePref(engineConfig.video_mode_preference ?? 'inherit');
    setNanoBananaModel(engineConfig.nano_banana_model ?? 'gemini-nano-banana-3');
    setCloudVideoProvider(engineConfig.cloud_video_provider ?? 'gemini_video');
    setCloudVideoModel(engineConfig.cloud_video_model ?? 'gemini-omni-1.2-flash');
  }, [engineConfig]);

  useEffect(() => {
    setAgentPersona(agentConfig.persona);
    setAgentModel(agentConfig.model_id);
    setAgentThinking(agentConfig.thinking_level);
    setAgentPrompt(agentConfig.system_prompt);
  }, [agentConfig]);

  // --- ComfyUI workflow editor ---
  const [selectedWfKey, setSelectedWfKey] = useState<WorkflowKey>('wf_relight_main');
  const [wfDraft, setWfDraft] = useState<ComfyWorkflowTemplate | null>(null);
  const [wfJsonText, setWfJsonText] = useState('');
  const wfUploadRef = useRef<HTMLInputElement>(null);

  // --- OAuth state ---
  const [oauthStatuses, setOAuthStatuses] = useState<OAuthProviderStatus[]>([]);
  const [selectedOAuthProvider, setSelectedOAuthProvider] =
    useState<OAuthProviderId>('github');
  const [oauthDraft, setOAuthDraft] = useState<OAuthProviderConfig | null>(null);
  const [syncSkuId, setSyncSkuId] = useState(selectedSkuId || skus[0]?.id || '');
  const [syncingOAuth, setSyncingOAuth] = useState(false);

  // --- MCP / Connector state ---
  const [newConnName, setNewConnName] = useState('');
  const [newConnType, setNewConnType] = useState<ConnectorType>('mcp');
  const [newConnUrl, setNewConnUrl] = useState('');
  const [newConnAuthEnv, setNewConnAuthEnv] = useState('MCP_AUTH_TOKEN');
  const [testingConnId, setTestingConnId] = useState<string | null>(null);

  // --- Skills & Plugins state ---
  const [editingSkill, setEditingSkill] = useState<AgentSkill | 'new' | null>(null);
  const [skillName, setSkillName] = useState('');
  const [skillCat, setSkillCat] = useState<SkillCategory>('visual');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillKeywords, setSkillKeywords] = useState('');
  const [skillInstructions, setSkillInstructions] = useState('');
  const [optimizingSkillId, setOptimizingSkillId] = useState<string | null>(null);
  const [lastOptLog, setLastOptLog] = useState<{ id: string; text: string } | null>(null);

  // --- Memory & Dream / Hermes Evolution state ---
  const [memFilterTier, setMemFilterTier] = useState<'all' | MemoryTier>('all');
  const [newMemTitle, setNewMemTitle] = useState('');
  const [newMemTier, setNewMemTier] = useState<MemoryTier>('semantic');
  const [newMemScope, setNewMemScope] = useState<MemoryScope>('global');
  const [newMemContent, setNewMemContent] = useState('');
  const [runningEvolution, setRunningEvolution] = useState<
    'dream_consolidation' | 'hermes_evolution' | null
  >(null);

  const loadOAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/oauth/status');
      if (res.ok) {
        const data = await res.json();
        setOAuthStatuses(data.providers || []);
      }
    } catch {
      // ignore
    }
  }, []);

  const previewOrphanAssets = async () => {
    setScanningOrphans(true);
    try {
      const response = await fetch(
        '/api/maintenance/orphan-assets?older_than_hours=24'
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '孤立资产扫描失败');
      setOrphanPreview(data);
      setNotice({
        type: 'info',
        text: data.count
          ? `发现 ${data.count} 个超过 24 小时未引用的媒体对象`
          : '未发现孤立媒体对象',
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '孤立资产扫描失败',
      });
    } finally {
      setScanningOrphans(false);
    }
  };

  const cleanupOrphanAssets = async () => {
    setCleaningOrphans(true);
    try {
      const response = await fetch('/api/maintenance/orphan-assets/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, olderThanHours: 24 }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '孤立资产清理失败');
      setOrphanPreview({ count: 0, total_bytes: 0 });
      setNotice({
        type: 'info',
        text: `已清理 ${data.deleted_count || 0} 个孤立媒体对象`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '孤立资产清理失败',
      });
    } finally {
      setCleaningOrphans(false);
    }
  };

  const previewRetentionPolicy = async (daysOverride?: number) => {
    const days = daysOverride ?? retentionDays;
    setScanningRetention(true);
    try {
      const response = await fetch(
        `/api/maintenance/retention?older_than_days=${encodeURIComponent(String(days))}`
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '数据保留统计获取失败');
      setRetentionPreview(data);
      setNotice({
        type: 'info',
        text: data.prunable?.total
          ? `发现 ${data.prunable.total} 条超过 ${days} 天的终态历史运行记录可清理`
          : `当前没有超过 ${days} 天的可清理终态历史运行记录`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '数据保留统计获取失败',
      });
    } finally {
      setScanningRetention(false);
    }
  };

  const cleanupRetentionRecords = async () => {
    setCleaningRetention(true);
    try {
      const response = await fetch('/api/maintenance/retention/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirm: true,
          olderThanDays: retentionDays,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '历史运行记录清理失败');
      await previewRetentionPolicy(retentionDays);
      setNotice({
        type: 'info',
        text: `已按 ${retentionDays} 天策略清理 ${data.deleted?.total || 0} 条终态历史运行记录`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '历史运行记录清理失败',
      });
    } finally {
      setCleaningRetention(false);
    }
  };

  const loadAuditEvents = useCallback(async () => {
    if (currentUser?.role !== 'admin') return;
    try {
      const response = await fetch('/api/audit-events?limit=20');
      if (!response.ok) return;
      setAuditEvents((await response.json()) as AuditEventItem[]);
    } catch {
      // The activity feed remains available if the audit panel cannot load.
    }
  }, [currentUser?.role, currentWorkspaceId]);

  useEffect(() => {
    setOrphanPreview(null);
    setRetentionPreview(null);
  }, [currentWorkspaceId]);

  useEffect(() => {
    void loadOAuthStatus();
  }, [loadOAuthStatus, oauthConfigs]);

  useEffect(() => {
    void loadAuditEvents();
  }, [loadAuditEvents]);

  useEffect(() => {
    const wf = engineConfig.workflows.find((w) => w.workflow_key === selectedWfKey);
    if (wf) {
      setWfDraft({ ...wf });
      setWfJsonText(wf.custom_json ? JSON.stringify(wf.custom_json, null, 2) : '');
    }
  }, [selectedWfKey, engineConfig.workflows]);

  useEffect(() => {
    const cfg = oauthConfigs.find((c) => c.provider === selectedOAuthProvider);
    if (cfg) {
      setOAuthDraft({ ...cfg });
    }
  }, [selectedOAuthProvider, oauthConfigs]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === 'OAUTH_AUTH_SUCCESS') {
        void loadOAuthStatus();
        void fetchState();
        setNotice({ type: 'info', text: '第三方 OAuth 授权成功' });
      } else if (e.data?.type === 'OAUTH_AUTH_ERROR') {
        setNotice({ type: 'error', text: '第三方 OAuth 授权失败，请重试' });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [loadOAuthStatus, fetchState, setNotice]);

  const isAdmin = currentUser?.role === 'admin';
  const canEditNodes = currentUser && ['admin', 'editor'].includes(currentUser.role);
  const onlineUserIds = new Set(onlinePresence.map((p) => p.user_id));

  const handleAddMember = async () => {
    if (!newMemberEmail.trim() || !newMemberName.trim() || addingMember) return;
    setAddingMember(true);
    try {
      const created = await createWorkspaceUser({
        email: newMemberEmail.trim(),
        name: newMemberName.trim(),
        role: newMemberRole,
        title: newMemberTitle.trim() || undefined,
        password: newMemberPass.trim() || undefined,
      });
      if (created) {
        setNewMemberName('');
        setNewMemberEmail('');
        setNewMemberTitle('');
        setNewMemberPass('');
      }
    } finally {
      setAddingMember(false);
    }
  };

  const handleCreateWorkspace = async () => {
    const name = newWorkspaceName.trim();
    if (!name || creatingWorkspace) return;
    setCreatingWorkspace(true);
    try {
      const created = await createWorkspace(name);
      if (created) setNewWorkspaceName('');
    } finally {
      setCreatingWorkspace(false);
    }
  };

  const handleSaveEngineAll = async () => {
    setSavingEngine(true);
    try {
      await updateEngineConfig({
        execution_engine: executionEngine,
        server_url: serverUrl.trim(),
        max_concurrent_jobs: maxConcurrent,
        default_vlm_model: defaultVlm,
        default_image_model: defaultImageModel,
        default_video_model: defaultVideoModel,
        default_image_size: defaultImageSize,
        default_video_duration: defaultVideoDuration,
        routing_policy: routingPolicy,
        image_mode_preference: imageModePref,
        video_mode_preference: videoModePref,
        nano_banana_model: nanoBananaModel,
        cloud_video_provider: cloudVideoProvider,
        cloud_video_model: cloudVideoModel.trim() || undefined,
      });
      await updateAgentConfig({
        persona: agentPersona,
        model_id: agentModel,
        thinking_level: agentThinking,
        system_prompt: agentPrompt,
      });
      await loadRuntimeStatus();
    } finally {
      setSavingEngine(false);
    }
  };

  const handleTestCloudProvider = async (provider: CloudTestProvider) => {
    setTestingCloudProvider(provider);
    try {
      const result = await testCloudEngineConnection(provider);
      setCloudProbe(result);
      setNotice({
        type: result.ok ? 'info' : 'error',
        text: result.message,
      });
    } finally {
      setTestingCloudProvider(null);
    }
  };

  const handleSaveWorkflow = async () => {
    if (!wfDraft) return;
    let parsedJson: Record<string, unknown> | null = null;
    if (wfJsonText.trim()) {
      try {
        parsedJson = JSON.parse(wfJsonText);
      } catch {
        setNotice({ type: 'error', text: '自定义 ComfyUI JSON 格式错误' });
        return;
      }
    }
    await updateComfyWorkflow(wfDraft.workflow_key, {
      name: wfDraft.name,
      default_model: wfDraft.default_model,
      steps: Number(wfDraft.steps) || 20,
      cfg: Number(wfDraft.cfg) || 7,
      sampler_name: wfDraft.sampler_name,
      width: Number(wfDraft.width) || 1024,
      height: Number(wfDraft.height) || 1024,
      custom_json: parsedJson,
    });
  };

  const handleWfFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setWfJsonText(String(reader.result || ''));
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleConnectOAuth = async (provider: OAuthProviderId) => {
    const res = await fetch(`/api/oauth/${provider}/url`);
    const data = await res.json();
    if (!res.ok) {
      setNotice({ type: 'error', text: data.error || '无法发起 OAuth 授权' });
      return;
    }
    window.open(data.url, `oauth_${provider}`, 'width=600,height=720');
  };

  const handleAddConnector = async () => {
    if (!newConnName.trim() || !newConnUrl.trim()) return;
    const created = await createConnector({
      name: newConnName.trim(),
      type: newConnType,
      provider: newConnType === 'mcp' ? 'mcp_http' : 'webhook',
      description: newConnType === 'mcp' ? 'MCP 工具服务' : 'Webhook 集成',
      endpoint_url: newConnUrl.trim(),
      transport: newConnType === 'mcp' ? 'streamable-http' : 'http-post',
      auth_env_var: newConnAuthEnv.trim() || undefined,
    });
    if (created) {
      setNewConnName('');
      setNewConnUrl('');
    }
  };

  const currentOAuthStatus = oauthStatuses.find(
    (s) => s.provider === selectedOAuthProvider
  );

  const primaryBtnCls =
    'ef-spring inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--ef-primary)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)] disabled:opacity-45';
  const ghostBtnCls =
    'ef-spring inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)] disabled:opacity-45';
  const inputCls =
    'rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-xs text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none';
  const selectCls =
    'rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:bg-[var(--ef-surface)] focus:outline-none';

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--ef-bg)] text-[var(--ef-ink)] md:flex-row">
      {/* Admin Navigation (Horizontal Tabs on Mobile, Slim Left Rail on Desktop) */}
      <aside className="flex w-full shrink-0 flex-col border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2 md:w-[216px] md:border-b-0 md:border-r md:p-3">
        <div className="mb-1.5 flex items-center justify-between px-1 md:mb-3 md:px-2 md:pt-1">
          <span className="font-display text-xs font-semibold tracking-tight text-[var(--ef-ink)]">
            设置与管理
          </span>
        </div>

        <nav className="flex gap-1 overflow-x-auto pb-0.5 md:block md:space-y-0.5 md:overflow-visible md:pb-0">
          {SIDEBAR_TABS.map((item) => {
            const Icon = item.icon;
            const active = engineDrawerTab === item.id;
            const pendingEvo = evolutionProposals.filter(
              (p) => p.status === 'pending'
            ).length;
            const countText =
              item.id === 'members'
                ? String(users.length)
                : item.id === 'nodes'
                ? String(nodeModules.length)
                : item.id === 'skills'
                ? String(skills.length)
                : item.id === 'memory'
                ? pendingEvo > 0
                  ? `${memories.length} · ${pendingEvo}`
                  : String(memories.length)
                : null;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setEngineDrawerTab(item.id)}
                className={`ef-spring flex shrink-0 items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium whitespace-nowrap md:w-full ${
                  active
                    ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]'
                    : 'text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 truncate">
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? 'text-[var(--ef-ink)]' : 'text-[var(--ef-ink-muted)]'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {countText && (
                  <span
                    className={`shrink-0 font-mono-tabular text-[10px] ${
                      item.id === 'memory' && pendingEvo > 0
                        ? 'text-[var(--ef-accent)]'
                        : 'text-[var(--ef-ink-muted)]'
                    }`}
                  >
                    {countText}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="mt-auto hidden border-t border-[var(--ef-border)] pt-3 md:block">
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="ef-spring flex w-full items-center gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-left hover:border-[var(--ef-border-strong)]"
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--ef-primary)] text-xs font-semibold text-[var(--ef-primary-ink)]">
              {(currentUser?.name || 'U').slice(0, 1)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-[var(--ef-ink)]">
                {currentUser?.name || '未登录'}
              </div>
              <div className="truncate text-[10px] text-[var(--ef-ink-muted)]">
                {currentUser
                  ? ROLE_OPTIONS.find((r) => r.value === currentUser.role)?.label
                  : '登录切换'}
              </div>
            </div>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-5 sm:p-6">
        <div className="mx-auto max-w-5xl space-y-5">
          {/* 1. Members & Multi-User RBAC */}
          {engineDrawerTab === 'members' && (
            <>
              <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-4">
                <h2 className="font-display text-base font-semibold text-[var(--ef-ink)]">
                  团队成员与权限
                </h2>
                <div className="flex items-center gap-2">
                  {!adminClaimed && (
                    <button
                      type="button"
                      onClick={() => setAuthModalOpen(true)}
                      className={primaryBtnCls}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      认领管理员
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(true)}
                    className={ghostBtnCls}
                  >
                    切换账号
                  </button>
                </div>
              </div>

              {isAdmin && (
                <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span className="text-xs font-semibold text-[var(--ef-ink)]">工作区</span>
                      <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                        {workspaces.find((item) => item.id === currentWorkspaceId)?.name ||
                          '默认工作区'}
                      </span>
                    </div>
                    <div className="flex w-full min-w-0 flex-1 flex-wrap justify-end gap-2 sm:w-auto sm:min-w-[280px]">
                      <input
                        type="text"
                        value={newWorkspaceName}
                        onChange={(event) => setNewWorkspaceName(event.target.value)}
                        placeholder="新工作区名称"
                        aria-label="新工作区名称"
                        className={`min-w-0 flex-1 ${inputCls}`}
                      />
                      <button
                        type="button"
                        disabled={creatingWorkspace || !newWorkspaceName.trim()}
                        onClick={() => void handleCreateWorkspace()}
                        className={primaryBtnCls}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        新建工作区
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-semibold text-[var(--ef-ink)]">审计日志</span>
                    <button
                      type="button"
                      onClick={() => void loadAuditEvents()}
                      className={ghostBtnCls}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      刷新
                    </button>
                  </div>
                  <div className="mt-3 space-y-1.5">
                    {auditEvents.length === 0 ? (
                      <div className="rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2.5 text-[11px] text-[var(--ef-ink-muted)]">
                        暂无记录
                      </div>
                    ) : (
                      auditEvents.slice(0, 8).map((event) => (
                        <div
                          key={event.id}
                          className="flex items-center justify-between gap-3 rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px]"
                        >
                          <span className="min-w-0 truncate text-[var(--ef-ink-secondary)]">
                            {event.action} {event.target}
                          </span>
                          <span className="shrink-0 font-mono-tabular text-[var(--ef-ink-muted)]">
                            {event.status_code} ·{' '}
                            {new Date(event.created_at).toLocaleTimeString()}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ef-ink)]">
                        孤立资产清理
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={scanningOrphans}
                          onClick={() => void previewOrphanAssets()}
                          className={ghostBtnCls}
                        >
                          {scanningOrphans ? '扫描中…' : '预览'}
                        </button>
                        <button
                          type="button"
                          disabled={
                            cleaningOrphans || !orphanPreview || orphanPreview.count === 0
                          }
                          onClick={() => void cleanupOrphanAssets()}
                          className="ef-spring inline-flex items-center gap-1 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[#DC2626] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {cleaningOrphans ? '清理中…' : '清理'}
                        </button>
                      </div>
                    </div>
                    {orphanPreview && (
                      <div className="mt-2.5 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                        {orphanPreview.count} 项 ·{' '}
                        {(orphanPreview.total_bytes / 1024 / 1024).toFixed(2)} MB
                      </div>
                    )}
                  </div>

                  <div
                    className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4"
                    data-testid="admin-retention-panel"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ef-ink)]">
                        数据保留策略
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label="数据保留天数"
                          value={retentionDays}
                          onChange={(e) => {
                            const next = Number(e.target.value) || 30;
                            setRetentionDays(next);
                            setRetentionPreview(null);
                          }}
                          className={selectCls}
                        >
                          {[7, 30, 90, 180].map((days) => (
                            <option key={days} value={days}>
                              {days} 天
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={scanningRetention}
                          onClick={() => void previewRetentionPolicy()}
                          className={ghostBtnCls}
                        >
                          {scanningRetention ? '统计中…' : '预览'}
                        </button>
                        <button
                          type="button"
                          disabled={
                            cleaningRetention ||
                            !retentionPreview ||
                            retentionPreview.prunable.total === 0
                          }
                          onClick={() => void cleanupRetentionRecords()}
                          className="ef-spring inline-flex items-center gap-1 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] px-3 py-1.5 text-xs font-medium text-[#DC2626] hover:bg-[var(--ef-surface-subtle)] disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {cleaningRetention ? '清理中…' : '清理'}
                        </button>
                      </div>
                    </div>
                    {retentionPreview && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                        <span>
                          可清理{' '}
                          <strong className="text-[var(--ef-ink)]">
                            {retentionPreview.prunable.total}
                          </strong>
                        </span>
                        <span>
                          工作流 {retentionPreview.prunable.workflow_runs}/
                          {retentionPreview.totals.workflow_runs}
                        </span>
                        <span>
                          采集 {retentionPreview.prunable.collection_jobs}/
                          {retentionPreview.totals.collection_jobs}
                        </span>
                        <span>审计受保护 {retentionPreview.protected.audit_events}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4">
                  <div className="mb-3 text-xs font-semibold text-[var(--ef-ink)]">添加成员</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
                    <input
                      type="text"
                      value={newMemberName}
                      onChange={(e) => setNewMemberName(e.target.value)}
                      placeholder="姓名"
                      className={inputCls}
                    />
                    <input
                      type="email"
                      value={newMemberEmail}
                      onChange={(e) => setNewMemberEmail(e.target.value)}
                      placeholder="邮箱"
                      className={`${inputCls} sm:col-span-2`}
                    />
                    <select
                      value={newMemberRole}
                      onChange={(e) => setNewMemberRole(e.target.value as UserRole)}
                      className={selectCls}
                    >
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="password"
                      value={newMemberPass}
                      onChange={(e) => setNewMemberPass(e.target.value)}
                      placeholder="密码(可选)"
                      className={inputCls}
                    />
                    <button
                      type="button"
                      disabled={
                        addingMember || !newMemberName.trim() || !newMemberEmail.trim()
                      }
                      onClick={() => void handleAddMember()}
                      className={primaryBtnCls}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加
                    </button>
                  </div>
                </div>
              )}

              {/* Member Directory Table */}
              <div className="overflow-hidden rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[11px] text-[var(--ef-ink-muted)]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">成员</th>
                      <th className="px-4 py-2.5 font-medium">角色</th>
                      <th className="px-4 py-2.5 font-medium">状态</th>
                      <th className="px-4 py-2.5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ef-border)]">
                    {users.map((u) => {
                      const online = onlineUserIds.has(u.id);
                      return (
                        <tr key={u.id} className="hover:bg-[var(--ef-surface-subtle)]">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-xs font-semibold text-[var(--ef-ink)]">
                                {u.name.slice(0, 1)}
                              </span>
                              <div>
                                <div className="font-medium text-[var(--ef-ink)]">
                                  {u.name}
                                  {currentUser?.id === u.id && (
                                    <span className="ml-1.5 text-[10px] text-[var(--ef-accent)]">
                                      当前
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--ef-ink-muted)]">
                                  {u.email}
                                  {u.title ? ` · ${u.title}` : ''}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            {isAdmin ? (
                              <select
                                value={u.role}
                                onChange={(e) =>
                                  void updateWorkspaceUser(u.id, {
                                    role: e.target.value as UserRole,
                                  })
                                }
                                className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-1 text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                              >
                                {ROLE_OPTIONS.map((r) => (
                                  <option key={r.value} value={r.value}>
                                    {r.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-[var(--ef-ink-secondary)]">
                                {ROLE_OPTIONS.find((r) => r.value === u.role)?.label}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-[11px] text-[var(--ef-ink-secondary)]">
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  online
                                    ? 'bg-[#16A34A]'
                                    : u.status === 'disabled'
                                    ? 'bg-[#DC2626]'
                                    : 'bg-[var(--ef-ink-subtle)]'
                                }`}
                              />
                              {online
                                ? '在线'
                                : u.status === 'disabled'
                                ? '停用'
                                : u.status === 'invited'
                                ? '待激活'
                                : '离线'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {isAdmin && (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void updateWorkspaceUser(u.id, {
                                      status:
                                        u.status === 'disabled' ? 'active' : 'disabled',
                                    })
                                  }
                                  className="rounded-lg border border-[var(--ef-border)] px-2 py-1 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface)] hover:text-[var(--ef-ink)]"
                                >
                                  {u.status === 'disabled' ? '启用' : '停用'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void deleteWorkspaceUser(u.id)}
                                  className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:text-[#DC2626]"
                                  aria-label={`移除 ${u.name}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {activityLog.length > 0 && (
                <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4">
                  <div className="mb-2.5 text-xs font-semibold text-[var(--ef-ink)]">最近动态</div>
                  <div className="space-y-2 text-xs">
                    {activityLog.slice(0, 8).map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between border-b border-[var(--ef-border)] pb-2 last:border-0 last:pb-0"
                      >
                        <div className="truncate text-[var(--ef-ink-secondary)]">
                          <span className="font-medium text-[var(--ef-ink)]">
                            {item.actor_name}
                          </span>{' '}
                          {item.action} ·{' '}
                          <span className="font-medium text-[var(--ef-ink)]">
                            {item.target_label}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                          {new Date(item.created_at).toLocaleString('zh-CN', {
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 2. Node Module Library Management */}
          {engineDrawerTab === 'nodes' && (
            <>
              <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-4">
                <h2 className="font-display text-base font-semibold text-[var(--ef-ink)]">
                  节点模块库
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!canEditNodes}
                    onClick={() => void resetBuiltinNodeModules()}
                    className={ghostBtnCls}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    重置
                  </button>
                  <button
                    type="button"
                    disabled={!canEditNodes}
                    onClick={() => setEditingNodeModule('new')}
                    className={primaryBtnCls}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新建模块
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setNodeFilterCat('all')}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    nodeFilterCat === 'all'
                      ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                      : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                  }`}
                >
                  全部 ({nodeModules.length})
                </button>
                {NODE_MODULE_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setNodeFilterCat(cat.id)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      nodeFilterCat === cat.id
                        ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {nodeModules
                  .filter(
                    (m) => nodeFilterCat === 'all' || m.category === nodeFilterCat
                  )
                  .map((mod) => (
                    <div
                      key={mod.key}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ef-ink-secondary)]" />
                          <span className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                            {mod.name}
                          </span>
                          <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                            {mod.badge}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-2 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          <span>{mod.nodeType}</span>
                          <span>·</span>
                          <span>
                            IN {(mod.inputs || []).length} / OUT{' '}
                            {(mod.outputs || []).length}
                          </span>
                        </div>
                      </div>

                      {canEditNodes && (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setEditingNodeModule(mod)}
                            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                            aria-label={`编辑 ${mod.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteNodeModule(mod.key)}
                            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[#DC2626]"
                            aria-label={`删除 ${mod.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            </>
          )}

          {/* 2B. Skills & Plugins */}
          {engineDrawerTab === 'skills' && (
            <>
              <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-4">
                <h2 className="font-display text-base font-semibold text-[var(--ef-ink)]">
                  技能与插件
                </h2>
                <button
                  type="button"
                  disabled={!canEditNodes}
                  onClick={() => {
                    setEditingSkill('new');
                    setSkillName('');
                    setSkillCat('visual');
                    setSkillDesc('');
                    setSkillKeywords('');
                    setSkillInstructions('');
                  }}
                  className={primaryBtnCls}
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建技能
                </button>
              </div>

              {editingSkill && (
                <div className="space-y-3 rounded-2xl border border-[var(--ef-primary)] bg-[var(--ef-surface)] p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--ef-ink)]">
                      {editingSkill === 'new' ? '新建技能' : `编辑：${editingSkill.name}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingSkill(null)}
                      className="text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]"
                    >
                      取消
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input
                      type="text"
                      value={skillName}
                      onChange={(e) => setSkillName(e.target.value)}
                      placeholder="名称"
                      className={inputCls}
                    />
                    <select
                      value={skillCat}
                      onChange={(e) => setSkillCat(e.target.value as SkillCategory)}
                      className={selectCls}
                    >
                      {SKILL_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={skillKeywords}
                      onChange={(e) => setSkillKeywords(e.target.value)}
                      placeholder="关键词（逗号分隔）"
                      className={inputCls}
                    />
                  </div>
                  <input
                    type="text"
                    value={skillDesc}
                    onChange={(e) => setSkillDesc(e.target.value)}
                    placeholder="简介"
                    className={`w-full ${inputCls}`}
                  />
                  <textarea
                    rows={4}
                    value={skillInstructions}
                    onChange={(e) => setSkillInstructions(e.target.value)}
                    placeholder="SKILL.md 指令内容"
                    className={`w-full font-mono-tabular ${inputCls}`}
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!skillName.trim() || !skillInstructions.trim()}
                      onClick={async () => {
                        const kw = skillKeywords
                          .split(/[,，\s]+/)
                          .map((s) => s.trim())
                          .filter(Boolean);
                        if (editingSkill === 'new') {
                          await createSkill({
                            name: skillName.trim(),
                            category: skillCat,
                            description: skillDesc.trim(),
                            instructions: skillInstructions.trim(),
                            trigger_keywords: kw,
                          });
                        } else {
                          await updateSkill(editingSkill.id, {
                            name: skillName.trim(),
                            category: skillCat,
                            description: skillDesc.trim(),
                            instructions: skillInstructions.trim(),
                            trigger_keywords: kw,
                          });
                        }
                        setEditingSkill(null);
                      }}
                      className={primaryBtnCls}
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                {skills.map((skill) => (
                  <div
                    key={skill.id}
                    className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-xs"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[var(--ef-ink)]">
                            {skill.name}
                          </span>
                          <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                            v{skill.version}
                          </span>
                          <span className="rounded-md bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--ef-ink-secondary)]">
                            {SKILL_CATEGORIES.find((c) => c.id === skill.category)?.label ||
                              skill.category}
                          </span>
                          {skill.optimized_count > 0 && (
                            <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                              优化 {skill.optimized_count}
                            </span>
                          )}
                        </div>
                        <pre className="mt-2 whitespace-pre-wrap rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2 font-sans text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                          {skill.instructions}
                        </pre>
                        {lastOptLog?.id === skill.id && (
                          <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-secondary)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                            {lastOptLog.text}
                          </div>
                        )}
                      </div>

                      {canEditNodes && (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={optimizingSkillId === skill.id}
                            onClick={async () => {
                              setOptimizingSkillId(skill.id);
                              try {
                                const res = await optimizeSkill(skill.id);
                                if (res?.changelog) {
                                  setLastOptLog({ id: skill.id, text: res.changelog });
                                }
                              } finally {
                                setOptimizingSkillId(null);
                              }
                            }}
                            className={ghostBtnCls}
                          >
                            {optimizingSkillId === skill.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Wand2 className="h-3 w-3" />
                            )}
                            优化
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void updateSkill(skill.id, { enabled: !skill.enabled })
                            }
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                skill.enabled ? 'bg-[#16A34A]' : 'bg-[var(--ef-ink-subtle)]'
                              }`}
                            />
                            {skill.enabled ? '启用' : '停用'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSkill(skill);
                              setSkillName(skill.name);
                              setSkillCat(skill.category);
                              setSkillDesc(skill.description);
                              setSkillKeywords(skill.trigger_keywords.join(', '));
                              setSkillInstructions(skill.instructions);
                            }}
                            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                            aria-label={`编辑 ${skill.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteSkill(skill.id)}
                            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[#DC2626]"
                            aria-label={`卸载 ${skill.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {INSTALLABLE_SKILL_GALLERY.some(
                (g) => !skills.some((s) => s.slug === g.slug)
              ) && (
                <div className="space-y-2.5 pt-1">
                  <div className="text-xs font-semibold text-[var(--ef-ink-secondary)]">
                    技能市场
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {INSTALLABLE_SKILL_GALLERY.filter(
                      (g) => !skills.some((s) => s.slug === g.slug)
                    ).map((item) => (
                      <div
                        key={item.slug}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-[var(--ef-ink)]">
                            {item.name}
                          </div>
                          <div className="mt-0.5 text-[10px] text-[var(--ef-ink-muted)]">
                            {SKILL_CATEGORIES.find((c) => c.id === item.category)?.label}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!canEditNodes}
                          onClick={() => void createSkill(item)}
                          className={ghostBtnCls}
                        >
                          安装
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 2C. Layered Memory & Evolution */}
          {engineDrawerTab === 'memory' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ef-border)] pb-4">
                <h2 className="font-display text-base font-semibold text-[var(--ef-ink)]">
                  记忆与进化
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!canEditNodes || runningEvolution !== null}
                    onClick={async () => {
                      setRunningEvolution('dream_consolidation');
                      try {
                        await runDreamEvolution('dream_consolidation');
                      } finally {
                        setRunningEvolution(null);
                      }
                    }}
                    className={ghostBtnCls}
                  >
                    {runningEvolution === 'dream_consolidation' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Moon className="h-3.5 w-3.5" />
                    )}
                    记忆沉淀
                  </button>
                  <button
                    type="button"
                    disabled={!canEditNodes || runningEvolution !== null}
                    onClick={async () => {
                      setRunningEvolution('hermes_evolution');
                      try {
                        await runDreamEvolution('hermes_evolution');
                      } finally {
                        setRunningEvolution(null);
                      }
                    }}
                    className={primaryBtnCls}
                  >
                    {runningEvolution === 'hermes_evolution' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    技能复盘
                  </button>
                </div>
              </div>

              {evolutionProposals.some((p) => p.status === 'pending') && (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-[var(--ef-ink)]">
                    待审核提案 ({evolutionProposals.filter((p) => p.status === 'pending').length})
                  </div>
                  {evolutionProposals
                    .filter((p) => p.status === 'pending')
                    .map((prop) => (
                      <div
                        key={prop.id}
                        className="rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-4 text-xs"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[var(--ef-ink)]">
                                {prop.title}
                              </span>
                              <span className="rounded-md bg-[var(--ef-surface-subtle)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                                {prop.kind === 'upgrade_skill' ? '升级技能' : '新技能'}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-[var(--ef-ink-muted)]">
                              {prop.rationale}
                            </p>
                            {prop.proposed_instructions && (
                              <pre className="mt-2 whitespace-pre-wrap rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2 font-sans text-[11px] text-[var(--ef-ink-secondary)]">
                                {prop.proposed_instructions}
                              </pre>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void applyEvolutionProposal(prop.id)}
                              className={primaryBtnCls}
                            >
                              采纳
                            </button>
                            <button
                              type="button"
                              onClick={() => void dismissEvolutionProposal(prop.id)}
                              className={ghostBtnCls}
                            >
                              忽略
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 sm:grid-cols-6">
                <input
                  type="text"
                  value={newMemTitle}
                  onChange={(e) => setNewMemTitle(e.target.value)}
                  placeholder="标题"
                  className={`${inputCls} sm:col-span-2`}
                />
                <select
                  value={newMemTier}
                  onChange={(e) => setNewMemTier(e.target.value as MemoryTier)}
                  className={selectCls}
                >
                  <option value="semantic">语义</option>
                  <option value="procedural">流程</option>
                  <option value="episodic">情景</option>
                </select>
                <select
                  value={newMemScope}
                  onChange={(e) => setNewMemScope(e.target.value as MemoryScope)}
                  className={selectCls}
                >
                  <option value="global">全局</option>
                  <option value="brand">品牌</option>
                  <option value="sku">SKU</option>
                  <option value="locale">语种</option>
                </select>
                <input
                  type="text"
                  value={newMemContent}
                  onChange={(e) => setNewMemContent(e.target.value)}
                  placeholder="内容"
                  className={inputCls}
                />
                <button
                  type="button"
                  disabled={!newMemTitle.trim() || !newMemContent.trim()}
                  onClick={async () => {
                    const created = await createMemory({
                      title: newMemTitle.trim(),
                      tier: newMemTier,
                      scope: newMemScope,
                      content: newMemContent.trim(),
                    });
                    if (created) {
                      setNewMemTitle('');
                      setNewMemContent('');
                    }
                  }}
                  className={primaryBtnCls}
                >
                  <Plus className="h-3.5 w-3.5" />
                  写入
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: `全部 (${memories.length})` },
                    { id: 'semantic', label: '语义' },
                    { id: 'procedural', label: '流程' },
                    { id: 'episodic', label: '情景' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMemFilterTier(t.id)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium ${
                      memFilterTier === t.id
                        ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                {memories
                  .filter((m) => memFilterTier === 'all' || m.tier === memFilterTier)
                  .map((mem) => (
                    <div
                      key={mem.id}
                      className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[var(--ef-ink)]">{mem.title}</span>
                          <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                            {mem.tier} · {mem.scope} · {Math.round(mem.confidence * 100)}%
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                          {mem.content}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            void updateMemory(mem.id, { pinned: !mem.pinned })
                          }
                          className={`rounded-lg p-1.5 transition-colors ${
                            mem.pinned
                              ? 'text-[var(--ef-accent)]'
                              : 'text-[var(--ef-ink-muted)] hover:text-[var(--ef-ink)]'
                          }`}
                          aria-label="置顶记忆"
                        >
                          <Pin className="h-3.5 w-3.5" />
                        </button>
                        {canEditNodes && (
                          <button
                            type="button"
                            onClick={() => void deleteMemory(mem.id)}
                            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:text-[#DC2626]"
                            aria-label="删除记忆"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>

              {evolutionHistory.length > 0 && (
                <div className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4">
                  <div className="mb-2.5 text-xs font-semibold text-[var(--ef-ink)]">进化记录</div>
                  <div className="space-y-2 text-xs">
                    {evolutionHistory.slice(0, 6).map((cyc) => (
                      <div
                        key={cyc.id}
                        className="flex items-start justify-between gap-3 border-b border-[var(--ef-border)] pb-2 last:border-0 last:pb-0"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-mono-tabular text-[10px] text-[var(--ef-accent)]">
                            {cyc.mode === 'dream_consolidation' ? 'DREAM' : 'HERMES'}
                          </span>
                          <span className="ml-2 text-[var(--ef-ink-secondary)]">{cyc.summary}</span>
                        </div>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          +{cyc.memories_created} / +{cyc.proposals_created}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 3. Engine & AI Models — Lovart Light × TapNow Dark Monochrome Compute Center */}
          {engineDrawerTab === 'engine' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ef-border)] pb-4">
                <h2 className="font-display text-base font-semibold text-[var(--ef-ink)]">
                  渲染引擎与大模型
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadRuntimeStatus()}
                    className={ghostBtnCls}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    刷新
                  </button>
                  <button
                    type="button"
                    disabled={savingEngine}
                    onClick={() => void handleSaveEngineAll()}
                    className={primaryBtnCls}
                  >
                    {savingEngine ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    保存配置
                  </button>
                </div>
              </div>

              {/* Compact Monochrome Status Strip */}
              <div
                data-testid="engine-cost-transparency-strip"
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-2.5 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      routingPolicy === 'local_batch'
                        ? 'bg-[#16A34A]'
                        : 'bg-[var(--ef-accent)]'
                    }`}
                  />
                  <span className="font-medium text-[var(--ef-ink)]">
                    {routingPolicy === 'local_batch'
                      ? '本地免费 ¥0'
                      : routingPolicy === 'cloud_flagship'
                      ? '云端旗舰'
                      : '混合路由'}
                  </span>
                  <span className="text-[var(--ef-ink-muted)]">·</span>
                  <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                    {routingPolicy === 'local_batch'
                      ? 'ComfyUI / Local VLM'
                      : routingPolicy === 'cloud_flagship'
                      ? 'Nano Banana / Cloud Video'
                      : '本地初稿 → 云端终渲'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                  <span className="rounded-lg bg-[var(--ef-surface-subtle)] px-2 py-0.5">
                    IMG: {engineConfig.effective_image_mode || engineHealth?.runtime.image_renderer.mode || runtimeStatus?.image_renderer.mode || 'local'}
                  </span>
                  <span className="rounded-lg bg-[var(--ef-surface-subtle)] px-2 py-0.5">
                    VID: {engineConfig.effective_video_mode || engineHealth?.runtime.video_renderer.mode || runtimeStatus?.video_renderer.mode || 'offline'}
                  </span>
                  {runtimeStatus && (
                    <span className="rounded-lg bg-[var(--ef-surface-subtle)] px-2 py-0.5">
                      {runtimeStatus.app_env}
                    </span>
                  )}
                </div>
              </div>

              {/* 3-Way Hybrid Compute Routing Policy Cards */}
              <section className="space-y-2.5" aria-label="混合算力路由策略">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Layers className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    <h3 className="font-display text-xs font-semibold text-[var(--ef-ink)]">
                      算力路由策略
                    </h3>
                  </div>
                  <span className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                    本地 ¥0 · 云端按量
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {COMPUTE_ROUTING_PRESETS.map((preset) => {
                    const selected = routingPolicy === preset.id;
                    const dotClass =
                      preset.tier === 'local_free'
                        ? 'bg-[#16A34A]'
                        : 'bg-[var(--ef-accent)]';
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`routing-policy-card-${preset.id}`}
                        aria-pressed={selected}
                        onClick={() => setRoutingPolicy(preset.id)}
                        className={`ef-spring flex flex-col justify-between rounded-2xl border p-4 text-left ${
                          selected
                            ? 'border-[var(--ef-primary)] bg-[var(--ef-surface)] ring-1 ring-[var(--ef-primary)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface)] hover:border-[var(--ef-border-strong)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-display text-xs font-semibold text-[var(--ef-ink)]">
                            {preset.title}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1.5 text-[10px] font-medium text-[var(--ef-ink-muted)]">
                            <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
                            {preset.tier === 'local_free'
                              ? '¥0'
                              : preset.tier === 'hybrid'
                              ? '混合'
                              : '按量'}
                          </span>
                        </div>
                        <div className="mt-3 space-y-1 border-t border-[var(--ef-border)] pt-2.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                          <div className="flex items-center justify-between">
                            <span className="text-[var(--ef-ink-muted)]">初稿</span>
                            <span>{preset.draftRoute}</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[var(--ef-ink-muted)]">终渲</span>
                            <span>{preset.finalRoute}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Side-by-Side Local First-Class vs Cloud Additive Engine Cards */}
              <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* LEFT: Local First-Class Compute */}
                <div
                  data-testid="local-first-class-engines-card"
                  className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-xs"
                >
                  <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <HardDrive className="h-3.5 w-3.5 text-[var(--ef-ink)]" />
                      <h3 className="font-display text-xs font-semibold text-[var(--ef-ink)]">
                        本地算力
                      </h3>
                    </div>
                    <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                      本地就绪 · ¥0
                    </span>
                  </div>

                  {/* Local ComfyUI GPU */}
                  <div className="space-y-2 rounded-xl bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Server className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        <span className="font-medium text-[var(--ef-ink)]">ComfyUI GPU</span>
                      </div>
                      <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            engineHealth?.local_first_class.local_comfyui.configured
                              ? 'bg-[#16A34A]'
                              : 'bg-[var(--ef-ink-subtle)]'
                          }`}
                        />
                        {engineHealth?.local_first_class.local_comfyui.active
                          ? '生效'
                          : engineHealth?.local_first_class.local_comfyui.configured
                          ? '本地就绪'
                          : '未配置'}
                      </span>
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={serverUrl}
                        onChange={(e) => setServerUrl(e.target.value)}
                        placeholder="http://127.0.0.1:8188"
                        aria-label="ComfyUI 服务地址"
                        className="flex-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-1.5 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={testingComfy}
                        onClick={async () => {
                          setTestingComfy(true);
                          try {
                            await testComfyServer(serverUrl.trim());
                            await loadRuntimeStatus();
                          } finally {
                            setTestingComfy(false);
                          }
                        }}
                        className={ghostBtnCls}
                      >
                        {testingComfy ? '测试中' : '测通'}
                      </button>
                    </div>

                    <div className="flex items-center justify-between font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      <span className="truncate">
                        {engineConfig.last_ping_message || '未测试'}
                      </span>
                      <span className="shrink-0">
                        GPU Lease:{' '}
                        {engineHealth?.local_first_class.local_comfyui.gpu_lease_enabled !== false
                          ? 'ON'
                          : 'OFF'}
                      </span>
                    </div>
                  </div>

                  {/* Local VLM (Ollama / LM Studio) */}
                  <div className="space-y-2 rounded-xl bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Cpu className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        <span className="font-medium text-[var(--ef-ink)]">本地 VLM</span>
                      </div>
                      <button
                        type="button"
                        disabled={testingVlm}
                        onClick={async () => {
                          setTestingVlm(true);
                          try {
                            const result = await testVlmConnection();
                            setVlmProbe({ ok: result.ok, message: result.message });
                            setNotice({
                              type: result.ok ? 'info' : 'error',
                              text: result.message,
                            });
                          } finally {
                            setTestingVlm(false);
                          }
                        }}
                        className={ghostBtnCls}
                      >
                        {testingVlm && <Loader2 className="h-3 w-3 animate-spin" />}
                        测试大模型连通
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                      <div className="truncate">
                        <span className="text-[var(--ef-ink-muted)]">Planner </span>
                        {engineHealth?.local_first_class.local_vlm.model || 'qwen3-1.7b'}
                      </div>
                      <div className="truncate">
                        <span className="text-[var(--ef-ink-muted)]">QA </span>
                        {engineHealth?.local_first_class.local_vlm.qa_model ||
                          'qwen2.5-vl-3b-instruct'}
                      </div>
                    </div>
                    <div className="truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {engineHealth?.local_first_class.local_vlm.base_url ||
                        'http://127.0.0.1:1234/v1'}
                    </div>
                    {vlmProbe && (
                      <div
                        role="status"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-secondary)]"
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            vlmProbe.ok ? 'bg-[#16A34A]' : 'bg-[#DC2626]'
                          }`}
                        />
                        {vlmProbe.message}
                      </div>
                    )}
                  </div>

                  {/* Offline Preview */}
                  <div className="flex items-center justify-between rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2.5">
                    <span className="font-medium text-[var(--ef-ink)]">离线影棚预览</span>
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-secondary)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                      本地就绪
                    </span>
                  </div>
                </div>

                {/* RIGHT: Cloud-Additive Flagship Engines */}
                <div
                  data-testid="cloud-additive-engines-card"
                  className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-xs"
                >
                  <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <Cloud className="h-3.5 w-3.5 text-[var(--ef-ink)]" />
                      <h3 className="font-display text-xs font-semibold text-[var(--ef-ink)]">
                        云端引擎
                      </h3>
                    </div>
                    <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--ef-accent)]" />
                      按量计费
                    </span>
                  </div>

                  {/* Nano Banana Cloud Image */}
                  <div className="space-y-2 rounded-xl bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        <span className="font-medium text-[var(--ef-ink)]">Nano Banana</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ef-ink-muted)]">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              engineHealth?.cloud_engines.nano_banana.configured
                                ? 'bg-[#16A34A]'
                                : 'bg-[var(--ef-ink-subtle)]'
                            }`}
                          />
                          {engineHealth?.cloud_engines.nano_banana.configured
                            ? '云端可用'
                            : '未配置'}
                        </span>
                        <button
                          type="button"
                          disabled={testingCloudProvider === 'nano_banana'}
                          onClick={() => void handleTestCloudProvider('nano_banana')}
                          className={ghostBtnCls}
                        >
                          {testingCloudProvider === 'nano_banana' && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          探活
                        </button>
                      </div>
                    </div>

                    <select
                      id="nano-banana-model-select"
                      aria-label="Nano Banana 模型"
                      value={nanoBananaModel}
                      onChange={(e) => setNanoBananaModel(e.target.value)}
                      className="w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-1.5 font-mono-tabular text-xs text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                    >
                      {NANO_BANANA_MODEL_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.id}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Cloud Video Matrix */}
                  <div className="space-y-2 rounded-xl bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Video className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        <span className="font-medium text-[var(--ef-ink)]">云端视频</span>
                      </div>
                      <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                        Idempotency-Key
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      {CLOUD_VIDEO_PROVIDER_OPTIONS.map((prov) => {
                        const statusInfo = engineHealth?.cloud_engines[prov.id];
                        const selected = cloudVideoProvider === prov.id;
                        return (
                          <div
                            key={prov.id}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 ${
                              selected
                                ? 'border-[var(--ef-primary)] bg-[var(--ef-surface)]'
                                : 'border-[var(--ef-border)] bg-[var(--ef-surface)]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setCloudVideoProvider(prov.id);
                                setCloudVideoModel(statusInfo?.model || prov.defaultModel);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <span
                                className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                                  selected
                                    ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)]'
                                    : 'border-[var(--ef-border-strong)]'
                                }`}
                              >
                                {selected && (
                                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--ef-primary-ink)]" />
                                )}
                              </span>
                              <span className="truncate font-medium text-[var(--ef-ink)]">
                                {prov.label}
                              </span>
                              <span className="truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                                {statusInfo?.model || prov.defaultModel}
                              </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-2">
                              <span className="inline-flex items-center gap-1 text-[10px] text-[var(--ef-ink-muted)]">
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    statusInfo?.configured
                                      ? 'bg-[#16A34A]'
                                      : 'bg-[var(--ef-ink-subtle)]'
                                  }`}
                                />
                                {statusInfo?.configured ? '可用' : '未配置'}
                              </span>
                              <button
                                type="button"
                                disabled={testingCloudProvider === prov.id}
                                onClick={() => void handleTestCloudProvider(prov.id)}
                                className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)] disabled:opacity-45"
                              >
                                {testingCloudProvider === prov.id ? '检测' : '探活'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-2 pt-0.5">
                      <label
                        htmlFor="cloud-video-model-input"
                        className="shrink-0 text-[11px] text-[var(--ef-ink-muted)]"
                      >
                        模型 ID
                      </label>
                      <input
                        id="cloud-video-model-input"
                        type="text"
                        value={cloudVideoModel}
                        onChange={(e) => setCloudVideoModel(e.target.value)}
                        placeholder="gemini-omni-1.2-flash / kling-v2-master / seedance-2.0"
                        className="flex-1 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink)] focus:border-[var(--ef-accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  {cloudProbe && (
                    <div
                      role="status"
                      className="inline-flex w-full items-center gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 text-[11px] text-[var(--ef-ink-secondary)]"
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          cloudProbe.ok ? 'bg-[#16A34A]' : 'bg-[#DC2626]'
                        }`}
                      />
                      <span className="truncate">{cloudProbe.message}</span>
                    </div>
                  )}
                </div>
              </section>

              {/* Execution Preferences & Agent Brain */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-xs">
                  <div className="flex items-center gap-2 font-display text-xs font-semibold text-[var(--ef-ink)]">
                    <Server className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    默认引擎与模型
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'comfyui_api', label: '本地 ComfyUI' },
                        { id: 'gemini_cloud', label: '云端引擎' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExecutionEngine(opt.id)}
                        className={`ef-spring rounded-xl border py-2 text-xs font-medium ${
                          executionEngine === opt.id
                            ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        图像路由
                      </label>
                      <select
                        value={imageModePref}
                        onChange={(e) =>
                          setImageModePref(e.target.value as 'inherit' | ImageEngineMode)
                        }
                        className={`w-full ${selectCls}`}
                      >
                        {IMAGE_MODE_PREFERENCE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        视频路由
                      </label>
                      <select
                        value={videoModePref}
                        onChange={(e) =>
                          setVideoModePref(e.target.value as 'inherit' | VideoEngineMode)
                        }
                        className={`w-full ${selectCls}`}
                      >
                        {VIDEO_MODE_PREFERENCE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        生图模型
                      </label>
                      <select
                        value={defaultImageModel}
                        onChange={(e) => setDefaultImageModel(e.target.value)}
                        className={`w-full ${selectCls}`}
                      >
                        {!IMAGE_MODEL_OPTIONS.some((m) => m.id === defaultImageModel) &&
                          defaultImageModel && (
                            <option value={defaultImageModel}>{defaultImageModel}</option>
                          )}
                        {IMAGE_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        视频模型
                      </label>
                      <select
                        value={defaultVideoModel}
                        onChange={(e) => setDefaultVideoModel(e.target.value)}
                        className={`w-full ${selectCls}`}
                      >
                        {!VIDEO_MODEL_OPTIONS.some((m) => m.id === defaultVideoModel) &&
                          defaultVideoModel && (
                            <option value={defaultVideoModel}>{defaultVideoModel}</option>
                          )}
                        {VIDEO_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        画质
                      </label>
                      <select
                        value={defaultImageSize}
                        onChange={(e) =>
                          setDefaultImageSize(e.target.value as '1K' | '2K' | '4K')
                        }
                        className={`w-full ${selectCls}`}
                      >
                        <option value="1K">1K</option>
                        <option value="2K">2K</option>
                        <option value="4K">4K</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        时长
                      </label>
                      <select
                        value={defaultVideoDuration}
                        onChange={(e) =>
                          setDefaultVideoDuration(e.target.value as '5s' | '8s' | '10s')
                        }
                        className={`w-full ${selectCls}`}
                      >
                        <option value="5s">5s</option>
                        <option value="8s">8s</option>
                        <option value="10s">10s</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        并发
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={6}
                        value={maxConcurrent}
                        onChange={(e) => setMaxConcurrent(Number(e.target.value) || 2)}
                        className={`w-full font-mono-tabular ${inputCls}`}
                      />
                    </div>
                  </div>
                </div>

                {/* Agent & VLM Card */}
                <div className="space-y-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-xs">
                  <div className="flex items-center gap-2 font-display text-xs font-semibold text-[var(--ef-ink)]">
                    <Bot className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    Agent 与 VLM
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        策划 VLM
                      </label>
                      <select
                        value={defaultVlm}
                        onChange={(e) => setDefaultVlm(e.target.value)}
                        className={`w-full ${selectCls}`}
                      >
                        {!VLM_MODEL_OPTIONS.some((m) => m.id === defaultVlm) && defaultVlm && (
                          <option value={defaultVlm}>{defaultVlm}</option>
                        )}
                        {VLM_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        角色预设
                      </label>
                      <select
                        value={agentPersona}
                        onChange={(e) => {
                          const p = e.target.value as AgentPersonaKey;
                          setAgentPersona(p);
                          const preset = AGENT_PERSONA_PRESETS.find((x) => x.key === p);
                          if (preset) setAgentPrompt(preset.systemPrompt);
                        }}
                        className={`w-full ${selectCls}`}
                      >
                        {AGENT_PERSONA_PRESETS.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        推理模型
                      </label>
                      <select
                        value={agentModel}
                        onChange={(e) => setAgentModel(e.target.value)}
                        className={`w-full ${selectCls}`}
                      >
                        {!VLM_MODEL_OPTIONS.some((m) => m.id === agentModel) && agentModel && (
                          <option value={agentModel}>{agentModel}</option>
                        )}
                        {VLM_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                        思考深度
                      </label>
                      <select
                        value={agentThinking}
                        onChange={(e) =>
                          setAgentThinking(e.target.value as AgentThinkingLevel)
                        }
                        className={`w-full ${selectCls}`}
                      >
                        <option value="LOW">LOW</option>
                        <option value="MEDIUM">MEDIUM</option>
                        <option value="HIGH">HIGH</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      System Prompt
                    </label>
                    <textarea
                      rows={3}
                      value={agentPrompt}
                      onChange={(e) => setAgentPrompt(e.target.value)}
                      className={`w-full resize-none ${inputCls}`}
                    />
                  </div>
                </div>
              </div>

              <details className="rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-xs">
                <summary className="cursor-pointer font-medium text-[var(--ef-ink-secondary)]">
                  .env 环境变量参考
                </summary>
                <pre className="mt-2.5 overflow-x-auto rounded-xl bg-[var(--ef-surface-subtle)] p-3 font-mono-tabular text-[10px] leading-relaxed text-[var(--ef-ink-secondary)]">
{`VLM_PROVIDER=local
LOCAL_VLM_BASE_URL=http://127.0.0.1:1234/v1
COMFYUI_MODE=local
COMFYUI_BASE_URL=http://127.0.0.1:8188
COMPUTE_ROUTING_POLICY=hybrid_draft_local_final_cloud
NANO_BANANA_MODEL=gemini-nano-banana-3
GEMINI_API_KEY=<env>
KLING_API_KEY=<env>
SEEDANCE_API_BASE_URL=https://<endpoint>
SEEDANCE_API_KEY=<env>`}
                </pre>
              </details>
            </>
          )}

          {/* 4. ComfyUI Workflows */}
          {engineDrawerTab === 'workflows' && wfDraft && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] pb-4">
                <h2 className="text-[17px] font-semibold tracking-tight text-[var(--ef-ink)]">
                  ComfyUI 底层工作流模板
                </h2>
                <div className="flex items-center gap-2">
                  <input
                    ref={wfUploadRef}
                    type="file"
                    accept="application/json"
                    onChange={handleWfFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => wfUploadRef.current?.click()}
                    className={ghostBtnCls}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    导入 JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => void resetComfyWorkflow(wfDraft.workflow_key)}
                    className={ghostBtnCls}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    重置
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveWorkflow()}
                    className={primaryBtnCls}
                  >
                    <Save className="h-3.5 w-3.5" />
                    保存模板
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {engineConfig.workflows.map((wf) => (
                  <button
                    key={wf.workflow_key}
                    type="button"
                    onClick={() => setSelectedWfKey(wf.workflow_key)}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                      selectedWfKey === wf.workflow_key
                        ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                        : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                    }`}
                  >
                    {wf.name}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-xs sm:grid-cols-4">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                    基础模型
                  </label>
                  <input
                    type="text"
                    value={wfDraft.default_model}
                    onChange={(e) =>
                      setWfDraft({ ...wfDraft, default_model: e.target.value })
                    }
                    className={`w-full font-mono-tabular ${inputCls}`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                    采样器
                  </label>
                  <select
                    value={wfDraft.sampler_name}
                    onChange={(e) =>
                      setWfDraft({ ...wfDraft, sampler_name: e.target.value })
                    }
                    className={`w-full font-mono-tabular ${selectCls}`}
                  >
                    {SAMPLER_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      Steps
                    </label>
                    <input
                      type="number"
                      value={wfDraft.steps}
                      onChange={(e) =>
                        setWfDraft({ ...wfDraft, steps: Number(e.target.value) })
                      }
                      className={`w-full font-mono-tabular ${inputCls}`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      CFG
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      value={wfDraft.cfg}
                      onChange={(e) =>
                        setWfDraft({ ...wfDraft, cfg: Number(e.target.value) })
                      }
                      className={`w-full font-mono-tabular ${inputCls}`}
                    />
                  </div>
                </div>

                <div className="col-span-2 sm:col-span-4">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[11px] text-[var(--ef-ink-muted)]">
                      API Workflow JSON
                    </span>
                    {wfJsonText && (
                      <button
                        type="button"
                        onClick={() => {
                          const blob = new Blob([wfJsonText], {
                            type: 'application/json',
                          });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${wfDraft.workflow_key}.json`;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)] hover:underline"
                      >
                        <Download className="h-3 w-3" />
                        导出
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={10}
                    value={wfJsonText}
                    onChange={(e) => setWfJsonText(e.target.value)}
                    placeholder='{ "3": { "class_type": "KSampler", ... } }'
                    className="w-full rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] p-3 font-mono-tabular text-[11px] text-[var(--ef-ink)] placeholder:text-[var(--ef-ink-muted)] focus:border-[var(--ef-accent)] focus:outline-none"
                  />
                </div>
              </div>
            </>
          )}

          {/* 5. External Integrations & OAuth */}
          {engineDrawerTab === 'oauth' && oauthDraft && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] pb-4">
                <h2 className="text-[17px] font-semibold tracking-tight text-[var(--ef-ink)]">
                  外部集成与 OAuth
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    void updateOAuthConfig(oauthDraft.provider, {
                      client_id: oauthDraft.client_id,
                      secret_env_var: oauthDraft.secret_env_var,
                      scopes: oauthDraft.scopes,
                      shop_domain: oauthDraft.shop_domain,
                      auth_url: oauthDraft.auth_url,
                      token_url: oauthDraft.token_url,
                      sync_target: oauthDraft.sync_target,
                      sync_branch: oauthDraft.sync_branch,
                      sync_path: oauthDraft.sync_path,
                      auto_sync: oauthDraft.auto_sync,
                    })
                  }
                  className={primaryBtnCls}
                >
                  <Save className="h-3.5 w-3.5" />
                  保存配置
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {(['github', 'notion', 'shopify', 'custom'] as OAuthProviderId[]).map(
                  (pid) => {
                    const st = oauthStatuses.find((x) => x.provider === pid);
                    const isSelected = selectedOAuthProvider === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => setSelectedOAuthProvider(pid)}
                        className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                          isSelected
                            ? 'border-[var(--ef-primary)] bg-[var(--ef-primary)] text-[var(--ef-primary-ink)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                        }`}
                      >
                        <span>{OAUTH_META[pid].label}</span>
                        {st?.hasActiveSession && (
                          <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                        )}
                      </button>
                    );
                  }
                )}
              </div>

              <div className="space-y-4 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-border)] pb-3">
                  <div className="flex items-center gap-2.5">
                    <span className="font-semibold text-[var(--ef-ink)]">
                      {OAUTH_META[selectedOAuthProvider].label}
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          currentOAuthStatus?.secretConfigured
                            ? 'bg-[#16A34A]'
                            : 'bg-[var(--ef-ink-subtle)]'
                        }`}
                      />
                      {currentOAuthStatus?.secretConfigured
                        ? `Secret 就绪 · ${currentOAuthStatus.secretEnvVar}`
                        : `待配 ${oauthDraft.secret_env_var}`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {currentOAuthStatus?.hasActiveSession ? (
                      <button
                        type="button"
                        onClick={() => void disconnectOAuth(selectedOAuthProvider)}
                        className={`${ghostBtnCls} hover:text-[#DC2626]`}
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        断开授权
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleConnectOAuth(selectedOAuthProvider)}
                        className={primaryBtnCls}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        OAuth 授权登录
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      Client ID
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.client_id}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, client_id: e.target.value })
                      }
                      className={`w-full font-mono-tabular ${inputCls}`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      Client Secret 环境变量
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.secret_env_var}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, secret_env_var: e.target.value })
                      }
                      className={`w-full font-mono-tabular ${inputCls}`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      Scopes
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.scopes}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, scopes: e.target.value })
                      }
                      className={`w-full font-mono-tabular ${inputCls}`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      同步目标
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.sync_target || ''}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, sync_target: e.target.value })
                      }
                      placeholder="Repo / Page ID / URL"
                      className={`w-full font-mono-tabular ${inputCls}`}
                    />
                  </div>
                </div>

                {selectedOAuthProvider === 'shopify' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ef-ink-muted)]">
                      Shopify 域名
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.shop_domain || ''}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, shop_domain: e.target.value })
                      }
                      placeholder="my-store.myshopify.com"
                      className={`w-full font-mono-tabular ${inputCls}`}
                    />
                  </div>
                )}

                {currentOAuthStatus?.redirectUri && (
                  <div className="flex items-center justify-between rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                    <span className="truncate">
                      回调 URI · {currentOAuthStatus.redirectUri}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          currentOAuthStatus.redirectUri
                        );
                        setNotice({ type: 'info', text: '已复制回调 URI' });
                      }}
                      className="ml-2 shrink-0 text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                      aria-label="复制回调 URI"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border)] pt-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ef-ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={oauthDraft.auto_sync}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, auto_sync: e.target.checked })
                      }
                      className="accent-[var(--ef-accent)]"
                    />
                    渲染完成后自动同步
                  </label>

                  <div className="flex items-center gap-2">
                    <select
                      value={syncSkuId}
                      onChange={(e) => setSyncSkuId(e.target.value)}
                      className={selectCls}
                    >
                      {skus.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.sku_code}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={syncingOAuth || !syncSkuId}
                      onClick={async () => {
                        setSyncingOAuth(true);
                        try {
                          await syncOAuthAssets(selectedOAuthProvider, syncSkuId);
                        } finally {
                          setSyncingOAuth(false);
                        }
                      }}
                      className={`${ghostBtnCls} disabled:opacity-45`}
                    >
                      <CloudUpload className="h-3.5 w-3.5" />
                      {syncingOAuth ? '同步中...' : '立即同步'}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* 6. MCP & Plugins */}
          {engineDrawerTab === 'connectors' && (
            <>
              <div className="flex items-center justify-between border-b border-[var(--ef-border)] pb-4">
                <h2 className="text-[17px] font-semibold tracking-tight text-[var(--ef-ink)]">
                  MCP 与外部工作流插件
                </h2>
              </div>

              <div className="grid grid-cols-1 gap-2.5 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] p-4 sm:grid-cols-6">
                <input
                  type="text"
                  value={newConnName}
                  onChange={(e) => setNewConnName(e.target.value)}
                  placeholder="连接器名称"
                  className={inputCls}
                />
                <select
                  value={newConnType}
                  onChange={(e) => setNewConnType(e.target.value as ConnectorType)}
                  className={selectCls}
                >
                  <option value="mcp">MCP HTTP</option>
                  <option value="webhook">Webhook (n8n/Dify)</option>
                </select>
                <input
                  type="url"
                  value={newConnUrl}
                  onChange={(e) => setNewConnUrl(e.target.value)}
                  placeholder="https://..."
                  className={`font-mono-tabular sm:col-span-2 ${inputCls}`}
                />
                <input
                  type="text"
                  value={newConnAuthEnv}
                  onChange={(e) => setNewConnAuthEnv(e.target.value)}
                  placeholder="鉴权环境变量"
                  className={`font-mono-tabular ${inputCls}`}
                />
                <button
                  type="button"
                  disabled={!newConnName.trim() || !newConnUrl.trim()}
                  onClick={() => void handleAddConnector()}
                  className={`${primaryBtnCls} justify-center`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  接入
                </button>
              </div>

              <div className="space-y-2">
                {connectors.map((conn) => (
                  <div
                    key={conn.id}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--ef-border)] bg-[var(--ef-surface)] px-4 py-3 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" />
                        <span className="font-semibold text-[var(--ef-ink)]">
                          {conn.name}
                        </span>
                        <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          {conn.type.toUpperCase()}
                        </span>
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            conn.status === 'connected'
                              ? 'bg-[#16A34A]'
                              : conn.status === 'error'
                              ? 'bg-[#DC2626]'
                              : 'bg-[var(--ef-ink-subtle)]'
                          }`}
                        />
                      </div>
                      <div className="mt-1 truncate font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                        {conn.endpoint_url || conn.provider}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--ef-ink-secondary)]">
                        {conn.status === 'connected'
                          ? '已连通'
                          : conn.status === 'error'
                          ? '测试失败'
                          : '待测试'}
                        {conn.last_message ? ` · ${conn.last_message}` : ''}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={testingConnId === conn.id}
                        onClick={async () => {
                          setTestingConnId(conn.id);
                          try {
                            await testConnector(conn.id);
                          } finally {
                            setTestingConnId(null);
                          }
                        }}
                        className="rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 py-1 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]"
                      >
                        {testingConnId === conn.id ? '测试中' : '测通'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void updateConnector(conn.id, { enabled: !conn.enabled })
                        }
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition-colors ${
                          conn.enabled
                            ? 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] font-medium text-[var(--ef-ink)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-muted)]'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            conn.enabled ? 'bg-[#16A34A]' : 'bg-[var(--ef-ink-subtle)]'
                          }`}
                        />
                        {conn.enabled ? '已启用' : '已暂停'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteConnector(conn.id)}
                        className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[#DC2626]"
                        aria-label="删除连接器"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {editingNodeModule && (
        <NodeModuleEditorModal
          initial={editingNodeModule === 'new' ? null : editingNodeModule}
          onClose={() => setEditingNodeModule(null)}
          onSave={async (data, existingKey) => {
            if (existingKey) {
              await updateNodeModule(existingKey, data);
            } else {
              await createNodeModule(data);
            }
          }}
        />
      )}
    </div>
  );
}
