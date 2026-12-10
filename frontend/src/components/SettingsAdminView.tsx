import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Blocks,
  Bot,
  Brain,
  CheckCircle2,
  CloudUpload,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  KeyRound,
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
  Wand2,
  Workflow,
  XCircle,
} from 'lucide-react';
import {
  AGENT_PERSONA_PRESETS,
  IMAGE_MODEL_OPTIONS,
  VIDEO_MODEL_OPTIONS,
  VLM_MODEL_OPTIONS,
} from '../constants/models';
import { NODE_MODULE_CATEGORIES } from '../constants/nodeModules';
import {
  fetchEngineRuntimeStatus,
  testVlmConnection,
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
  ComfyWorkflowTemplate,
  ConnectorType,
  ExecutionEngine,
  MemoryScope,
  MemoryTier,
  NodeModuleCategory,
  NodeModuleDefinition,
  OAuthProviderConfig,
  OAuthProviderId,
  SkillCategory,
  UserRole,
  WorkflowKey,
} from '../types/workbench';
import { InfoTip } from './InfoTip';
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
  { label: string; tip: string; defaultSecretEnv: string; defaultScopes: string }
> = {
  github: {
    label: 'GitHub',
    tip: '将 SKU 档案与产出图片/视频清单以 JSON 推送至指定仓库路径，并支持 GitHub OAuth 登录。',
    defaultSecretEnv: 'GITHUB_CLIENT_SECRET',
    defaultScopes: 'read:user repo',
  },
  notion: {
    label: 'Notion',
    tip: '在指定 Notion Parent Page 下自动同步带资产链接的商品视觉页面。',
    defaultSecretEnv: 'NOTION_CLIENT_SECRET',
    defaultScopes: 'read_content insert_content',
  },
  shopify: {
    label: 'Shopify',
    tip: '通过 Shopify Admin API 自动创建带规格变体与主图的商品草稿。',
    defaultSecretEnv: 'SHOPIFY_CLIENT_SECRET',
    defaultScopes: 'read_products,write_products',
  },
  custom: {
    label: '自定义 OAuth',
    tip: '对接 Dify / ERP / 企业自建 SSO 与自定义资产回传接口。',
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
  const [agentPersona, setAgentPersona] = useState<AgentPersonaKey>(agentConfig.persona);
  const [agentModel, setAgentModel] = useState(agentConfig.model_id);
  const [agentThinking, setAgentThinking] = useState<AgentThinkingLevel>(
    agentConfig.thinking_level
  );
  const [agentPrompt, setAgentPrompt] = useState(agentConfig.system_prompt);
  const [savingEngine, setSavingEngine] = useState(false);
  const [testingComfy, setTestingComfy] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState<EngineRuntimeStatus | null>(null);
  const [testingVlm, setTestingVlm] = useState(false);
  const [vlmProbe, setVlmProbe] = useState<{ ok: boolean; message: string } | null>(null);

  const loadRuntimeStatus = useCallback(async () => {
    const status = await fetchEngineRuntimeStatus();
    if (status) setRuntimeStatus(status);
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
      });
      await updateAgentConfig({
        persona: agentPersona,
        model_id: agentModel,
        thinking_level: agentThinking,
        system_prompt: agentPrompt,
      });
    } finally {
      setSavingEngine(false);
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

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#090A0D] text-[#F3F4F6] md:flex-row">
      {/* Admin Navigation (Horizontal Tabs on Mobile, Left Rail on Desktop) */}
      <aside className="flex w-full shrink-0 flex-col border-b border-white/[0.07] bg-[#0D0F14] px-3 py-2 md:w-[224px] md:border-b-0 md:border-r md:p-3">
        <div className="mb-1.5 flex items-center justify-between px-1 md:mb-3 md:px-2 md:pt-1">
          <span className="text-xs font-semibold text-[#F3F4F6]">设置与管理</span>
          <InfoTip
            title="统一管理后台"
            content="集中管理团队成员权限、可定制节点库、渲染引擎、ComfyUI 模板、外部 OAuth 与 MCP 插件。"
          />
        </div>

        <nav className="flex gap-1 overflow-x-auto pb-0.5 md:block md:space-y-1 md:overflow-visible md:pb-0">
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
                className={`flex shrink-0 items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors md:w-full ${
                  active
                    ? 'bg-[#191C26] text-[#F3F4F6]'
                    : 'text-[#7C8496] hover:bg-white/[0.04] hover:text-[#D1D5DB]'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 truncate">
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? 'text-[#E5A93C]' : 'text-[#6B7280]'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {countText && (
                  <span
                    className={`shrink-0 font-mono-tabular text-[10px] ${
                      item.id === 'memory' && pendingEvo > 0
                        ? 'text-[#E5A93C]'
                        : 'text-[#6B7280]'
                    }`}
                  >
                    {countText}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="mt-auto hidden border-t border-white/[0.06] pt-3 md:block">
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="flex w-full items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#13151C] px-2.5 py-2 text-left transition-colors hover:border-[#E5A93C]/40"
          >
            <span
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-[#090A0D]"
              style={{ backgroundColor: currentUser?.avatar_color || '#E5A93C' }}
            >
              {(currentUser?.name || 'U').slice(0, 1)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-[#F3F4F6]">
                {currentUser?.name || '未登录'}
              </div>
              <div className="truncate text-[10px] text-[#7C8496]">
                {currentUser
                  ? ROLE_OPTIONS.find((r) => r.value === currentUser.role)?.label
                  : '点击登录切换'}
              </div>
            </div>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-5xl space-y-6">
          {/* 1. Members & Multi-User RBAC */}
          {engineDrawerTab === 'members' && (
            <>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    团队成员与权限
                  </h2>
                  <InfoTip
                    title="角色权限矩阵"
                    content="管理员：成员/设置/全部权限；编辑者：画布节点/精修/模块库编辑；审校员：查看并发表协作批注；只读访客：仅浏览。"
                  />
                </div>
                <div className="flex items-center gap-2">
                  {!adminClaimed && (
                    <button
                      type="button"
                      onClick={() => setAuthModalOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5A93C]/40 bg-[#E5A93C]/10 px-3 py-1.5 text-xs font-medium text-[#FDE68A] hover:bg-[#E5A93C]/20"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      认领管理员密码
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(true)}
                    className="rounded-lg border border-white/[0.1] bg-[#151822] px-3 py-1.5 text-xs text-[#D1D5DB] hover:text-white"
                  >
                    切换账号
                  </button>
                </div>
              </div>

              {isAdmin && (
                <div className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-[#D1D5DB]">
                        工作区
                      </div>
                      <div className="mt-1 text-[11px] text-[#7C8496]">
                        当前：
                        {workspaces.find((item) => item.id === currentWorkspaceId)
                          ?.name || '默认工作区'}
                        。新工作区拥有独立的 SKU、品牌、资产和运行记录。
                      </div>
                    </div>
                    <div className="flex w-full min-w-0 flex-1 flex-wrap justify-end gap-2 sm:w-auto sm:min-w-[280px]">
                      <input
                        type="text"
                        value={newWorkspaceName}
                        onChange={(event) => setNewWorkspaceName(event.target.value)}
                        placeholder="新工作区名称"
                        aria-label="新工作区名称"
                        className="min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={creatingWorkspace || !newWorkspaceName.trim()}
                        onClick={() => void handleCreateWorkspace()}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        新建工作区
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-[#D1D5DB]">
                        不可变审计记录
                      </div>
                      <div className="mt-1 text-[11px] text-[#7C8496]">
                        写请求自动追加到 PostgreSQL，数据库触发器禁止更新或删除。
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadAuditEvents()}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/[0.1] bg-[#151822] px-3 py-2 text-xs text-[#D1D5DB]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      刷新
                    </button>
                  </div>
                  <div className="mt-3 space-y-1.5">
                    {auditEvents.length === 0 ? (
                      <div className="rounded-lg bg-[#090A0D] px-3 py-3 text-[11px] text-[#6B7280]">
                        暂无审计事件
                      </div>
                    ) : (
                      auditEvents.slice(0, 8).map((event) => (
                        <div
                          key={event.id}
                          className="flex items-center justify-between gap-3 rounded-lg bg-[#090A0D] px-3 py-2 text-[11px]"
                        >
                          <span className="min-w-0 truncate text-[#B8BEC9]">
                            {event.action} {event.target}
                          </span>
                          <span className="shrink-0 font-mono-tabular text-[#6B7280]">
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
                <div className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-[#D1D5DB]">
                        媒体资产生命周期
                      </div>
                      <div className="mt-1 text-[11px] text-[#7C8496]">
                        扫描所有工作区引用后，清理超过 24 小时且未被 SKU、任务、精修、品牌或素材库引用的本地/S3 对象。
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={scanningOrphans}
                        onClick={() => void previewOrphanAssets()}
                        className="rounded-lg border border-white/[0.1] bg-[#151822] px-3 py-2 text-xs text-[#D1D5DB] disabled:opacity-45"
                      >
                        {scanningOrphans ? '扫描中…' : '预览孤立资产'}
                      </button>
                      <button
                        type="button"
                        disabled={
                          cleaningOrphans || !orphanPreview || orphanPreview.count === 0
                        }
                        onClick={() => void cleanupOrphanAssets()}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {cleaningOrphans ? '清理中…' : '确认清理'}
                      </button>
                    </div>
                  </div>
                  {orphanPreview && (
                    <div className="mt-3 text-[11px] text-[#9CA3AF]">
                      当前候选 {orphanPreview.count} 个，共{' '}
                      {(orphanPreview.total_bytes / 1024 / 1024).toFixed(2)} MB
                    </div>
                  )}
                </div>
              )}

              {isAdmin && (
                <div
                  className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4"
                  data-testid="admin-retention-panel"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-[#D1D5DB]">
                        历史运行数据保留策略
                      </div>
                      <div className="mt-1 text-[11px] text-[#7C8496]">
                        仅清理当前工作区超过保留窗口的终态工作流运行与电商采集任务；追加式审计、AI 补丁历史与经营快照永久受保护。
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="数据保留天数"
                        value={retentionDays}
                        onChange={(e) => {
                          const next = Number(e.target.value) || 30;
                          setRetentionDays(next);
                          setRetentionPreview(null);
                        }}
                        className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      >
                        {[7, 30, 90, 180].map((days) => (
                          <option key={days} value={days}>
                            保留 {days} 天
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={scanningRetention}
                        onClick={() => void previewRetentionPolicy()}
                        className="rounded-lg border border-white/[0.1] bg-[#151822] px-3 py-2 text-xs text-[#D1D5DB] disabled:opacity-45"
                      >
                        {scanningRetention ? '统计中…' : '预览保留统计'}
                      </button>
                      <button
                        type="button"
                        disabled={
                          cleaningRetention ||
                          !retentionPreview ||
                          retentionPreview.prunable.total === 0
                        }
                        onClick={() => void cleanupRetentionRecords()}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-200 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {cleaningRetention ? '清理中…' : '清理过期运行记录'}
                      </button>
                    </div>
                  </div>
                  {retentionPreview && (
                    <div className="mt-3 space-y-1.5 rounded-lg border border-white/[0.06] bg-[#0B0D12] px-3 py-2.5 text-[11px] text-[#9CA3AF]">
                      <div>
                        可清理终态记录{' '}
                        <span className="font-mono-tabular text-[#FDE68A]">
                          {retentionPreview.prunable.total}
                        </span>{' '}
                        条（工作流运行 {retentionPreview.prunable.workflow_runs}/
                        {retentionPreview.totals.workflow_runs} · 采集任务{' '}
                        {retentionPreview.prunable.collection_jobs}/
                        {retentionPreview.totals.collection_jobs}）
                      </div>
                      <div className="text-[#6B7280]">
                        受保护不清理：活跃工作流{' '}
                        {retentionPreview.protected.active_workflow_runs} · 活跃采集{' '}
                        {retentionPreview.protected.active_collection_jobs} · 审计事件{' '}
                        {retentionPreview.protected.audit_events} · AI 补丁{' '}
                        {retentionPreview.protected.ai_patch_events} · 经营快照{' '}
                        {retentionPreview.protected.commerce_snapshots} · 智能简报{' '}
                        {retentionPreview.protected.intel_reports}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Invite New Member Row (Admin) */}
              {isAdmin && (
                <div className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4">
                  <div className="mb-3 text-xs font-medium text-[#D1D5DB]">
                    添加团队成员
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-6">
                    <input
                      type="text"
                      value={newMemberName}
                      onChange={(e) => setNewMemberName(e.target.value)}
                      placeholder="成员姓名"
                      className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                    <input
                      type="email"
                      value={newMemberEmail}
                      onChange={(e) => setNewMemberEmail(e.target.value)}
                      placeholder="工作邮箱"
                      className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none sm:col-span-2"
                    />
                    <select
                      value={newMemberRole}
                      onChange={(e) => setNewMemberRole(e.target.value as UserRole)}
                      className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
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
                      placeholder="初始密码(可选)"
                      className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={
                        addingMember || !newMemberName.trim() || !newMemberEmail.trim()
                      }
                      onClick={() => void handleAddMember()}
                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加
                    </button>
                  </div>
                </div>
              )}

              {/* Member Directory Table */}
              <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#11131A]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/[0.07] bg-[#0D0F14] text-[11px] text-[#7C8496]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">成员</th>
                      <th className="px-4 py-2.5 font-medium">角色</th>
                      <th className="px-4 py-2.5 font-medium">在线 / 状态</th>
                      <th className="px-4 py-2.5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {users.map((u) => {
                      const online = onlineUserIds.has(u.id);
                      return (
                        <tr key={u.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-[#090A0D]"
                                style={{ backgroundColor: u.avatar_color }}
                              >
                                {u.name.slice(0, 1)}
                              </span>
                              <div>
                                <div className="font-medium text-[#F3F4F6]">
                                  {u.name}
                                  {currentUser?.id === u.id && (
                                    <span className="ml-1.5 text-[10px] text-[#E5A93C]">
                                      (当前)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[#7C8496]">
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
                                className="rounded-md border border-white/[0.09] bg-[#090A0D] px-2 py-1 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                              >
                                {ROLE_OPTIONS.map((r) => (
                                  <option key={r.value} value={r.value}>
                                    {r.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-[#D1D5DB]">
                                {ROLE_OPTIONS.find((r) => r.value === u.role)?.label}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-[11px] text-[#9CA3AF]">
                            {online ? (
                              <span className="text-[#22C55E]">在线</span>
                            ) : u.status === 'disabled' ? (
                              <span className="text-[#EF4444]">已停用</span>
                            ) : (
                              <span>{u.status === 'invited' ? '待激活' : '离线'}</span>
                            )}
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
                                  className="rounded-md border border-white/[0.08] px-2 py-1 text-[11px] text-[#9CA3AF] hover:text-white"
                                >
                                  {u.status === 'disabled' ? '启用' : '停用'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void deleteWorkspaceUser(u.id)}
                                  className="rounded-md p-1 text-[#7C8496] hover:bg-white/[0.06] hover:text-[#EF4444]"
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

              {/* Recent Audit Activity */}
              <div className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4">
                <div className="mb-3 text-xs font-medium text-[#D1D5DB]">最近团队操作</div>
                <div className="space-y-2 text-xs">
                  {activityLog.slice(0, 8).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between border-b border-white/[0.05] pb-2 last:border-0 last:pb-0"
                    >
                      <div className="truncate text-[#9CA3AF]">
                        <span className="font-medium text-[#F3F4F6]">
                          {item.actor_name}
                        </span>{' '}
                        {item.action} ·{' '}
                        <span className="text-[#E5A93C]">{item.target_label}</span>
                      </div>
                      <span className="shrink-0 font-mono-tabular text-[11px] text-[#6B7280]">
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
            </>
          )}

          {/* 2. Node Module Library Management (Dify / LangFlow / n8n + Custom CRUD) */}
          {engineDrawerTab === 'nodes' && (
            <>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    节点模块库管理
                  </h2>
                  <InfoTip
                    title="Dify / LangFlow / n8n 节点体系"
                    content="支持新建自定义节点模块、编辑任意内置/自定义节点参数与端口，修改后立即同步至节点画布左侧模块库。"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!canEditNodes}
                    onClick={() => void resetBuiltinNodeModules()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#151822] px-3 py-1.5 text-xs text-[#D1D5DB] hover:text-white disabled:opacity-45"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    恢复默认
                  </button>
                  <button
                    type="button"
                    disabled={!canEditNodes}
                    onClick={() => setEditingNodeModule('new')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新建节点模块
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setNodeFilterCat('all')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    nodeFilterCat === 'all'
                      ? 'bg-[#191C26] text-[#F3F4F6]'
                      : 'text-[#7C8496] hover:text-white'
                  }`}
                >
                  全部 ({nodeModules.length})
                </button>
                {NODE_MODULE_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setNodeFilterCat(cat.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      nodeFilterCat === cat.id
                        ? 'bg-[#191C26] text-[#F3F4F6]'
                        : 'text-[#7C8496] hover:text-white'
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
                      className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#11131A] px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: mod.accentColor || '#E5A93C' }}
                          />
                          <span className="truncate text-xs font-semibold text-[#F3F4F6]">
                            {mod.name}
                          </span>
                          <span className="font-mono-tabular text-[10px] text-[#7C8496]">
                            {mod.badge}
                          </span>
                          {mod.description && (
                            <InfoTip content={mod.description} title={mod.name} />
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-2 font-mono-tabular text-[10px] text-[#6B7280]">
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
                            className="rounded-lg p-1.5 text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white"
                            aria-label={`编辑 ${mod.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteNodeModule(mod.key)}
                            className="rounded-lg p-1.5 text-[#7C8496] hover:bg-white/[0.06] hover:text-[#EF4444]"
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

          {/* 2B. Installable & Optimizable Skills / Plugins */}
          {engineDrawerTab === 'skills' && (
            <>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    技能与插件库
                  </h2>
                  <InfoTip
                    title="可安装 · 可编辑 · 可 AI 进化"
                    content="安装内置或自定义 SKILL 技能规范，自动注入 AI 视觉策划、多语排版与质检流程；点击 AI 优化可结合近期质检与记忆自动精炼指令。"
                  />
                </div>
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
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建 / 导入技能
                </button>
              </div>

              {/* Create / Edit Skill Inline Card */}
              {editingSkill && (
                <div className="space-y-3 rounded-xl border border-[#E5A93C]/35 bg-[#11131A] p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#FDE68A]">
                      {editingSkill === 'new' ? '新建技能 / 粘贴 SKILL.md' : `编辑技能：${editingSkill.name}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingSkill(null)}
                      className="text-[#7C8496] hover:text-white"
                    >
                      取消
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <input
                      type="text"
                      value={skillName}
                      onChange={(e) => setSkillName(e.target.value)}
                      placeholder="技能名称"
                      className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                    <select
                      value={skillCat}
                      onChange={(e) => setSkillCat(e.target.value as SkillCategory)}
                      className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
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
                      placeholder="触发关键词（逗号分隔）"
                      className="rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                  </div>
                  <input
                    type="text"
                    value={skillDesc}
                    onChange={(e) => setSkillDesc(e.target.value)}
                    placeholder="一句话简介"
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                  <textarea
                    rows={4}
                    value={skillInstructions}
                    onChange={(e) => setSkillInstructions(e.target.value)}
                    placeholder="可执行规则 / SKILL.md 指令内容..."
                    className="w-full rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 font-mono text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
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
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                    >
                      <Save className="h-3.5 w-3.5" />
                      保存技能
                    </button>
                  </div>
                </div>
              )}

              {/* Installed Skills */}
              <div className="space-y-2.5">
                {skills.map((skill) => (
                  <div
                    key={skill.id}
                    className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4 text-xs"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#F3F4F6]">{skill.name}</span>
                          <span className="font-mono-tabular text-[10px] text-[#7C8496]">
                            v{skill.version}
                          </span>
                          <span className="text-[10px] text-[#E5A93C]">
                            {SKILL_CATEGORIES.find((c) => c.id === skill.category)?.label ||
                              skill.category}
                          </span>
                          {skill.optimized_count > 0 && (
                            <span className="font-mono-tabular text-[10px] text-[#22C55E]">
                              已进化 {skill.optimized_count} 次
                            </span>
                          )}
                          {skill.description && (
                            <InfoTip title={skill.name} content={skill.description} />
                          )}
                        </div>
                        <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-[#090A0D] px-3 py-2 font-sans text-[11px] leading-relaxed text-[#9CA3AF]">
                          {skill.instructions}
                        </pre>
                        {lastOptLog?.id === skill.id && (
                          <div className="mt-2 text-[11px] text-[#86EFAC]">
                            优化日志：{lastOptLog.text}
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
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E5A93C]/40 bg-[#E5A93C]/10 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A] hover:bg-[#E5A93C]/20 disabled:opacity-50"
                          >
                            {optimizingSkillId === skill.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Wand2 className="h-3 w-3" />
                            )}
                            AI 优化
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void updateSkill(skill.id, { enabled: !skill.enabled })
                            }
                            className={`rounded-lg border px-2 py-1 text-[11px] ${
                              skill.enabled
                                ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#86EFAC]'
                                : 'border-white/[0.1] text-[#7C8496]'
                            }`}
                          >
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
                            className="rounded-lg p-1.5 text-[#9CA3AF] hover:bg-white/[0.06] hover:text-white"
                            aria-label={`编辑 ${skill.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteSkill(skill.id)}
                            className="rounded-lg p-1.5 text-[#7C8496] hover:bg-white/[0.06] hover:text-[#EF4444]"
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

              {/* 1-Click Installable Skill Gallery */}
              {INSTALLABLE_SKILL_GALLERY.some(
                (g) => !skills.some((s) => s.slug === g.slug)
              ) && (
                <div className="space-y-2.5 pt-2">
                  <div className="text-xs font-medium text-[#9CA3AF]">推荐技能市场</div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {INSTALLABLE_SKILL_GALLERY.filter(
                      (g) => !skills.some((s) => s.slug === g.slug)
                    ).map((item) => (
                      <div
                        key={item.slug}
                        className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#0D0F14] px-4 py-3 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 font-medium text-[#F3F4F6]">
                            <span className="truncate">{item.name}</span>
                            <InfoTip title={item.name} content={item.description} />
                          </div>
                          <div className="mt-0.5 text-[10px] text-[#7C8496]">
                            {SKILL_CATEGORIES.find((c) => c.id === item.category)?.label}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!canEditNodes}
                          onClick={() => void createSkill(item)}
                          className="shrink-0 rounded-lg border border-white/[0.12] bg-[#151822] px-3 py-1 text-[11px] font-medium text-[#F3F4F6] hover:border-[#E5A93C]/50 hover:text-[#FDE68A] disabled:opacity-45"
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

          {/* 2C. Layered Memory + Claude Dream Consolidation & Hermes Self-Evolution */}
          {engineDrawerTab === 'memory' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    长期记忆与自我进化
                  </h2>
                  <InfoTip
                    title="Dream 做梦整理 · Hermes 自我进化"
                    content="做梦整理 (Dream) 汇总近期 QA 反馈、协作批注与项目经验，提炼去重后的长期记忆；Hermes 自我进化进一步基于真实缺陷提出技能升级或新技能提案，采纳后立即生效。"
                  />
                </div>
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
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#A78BFA]/40 bg-[#A78BFA]/12 px-3 py-1.5 text-xs font-medium text-[#DDD6FE] hover:bg-[#A78BFA]/20 disabled:opacity-45"
                  >
                    {runningEvolution === 'dream_consolidation' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Moon className="h-3.5 w-3.5" />
                    )}
                    AI 记忆沉淀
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
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                  >
                    {runningEvolution === 'hermes_evolution' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    技能复盘优化
                  </button>
                </div>
              </div>

              {/* Pending Evolution Proposals */}
              {evolutionProposals.some((p) => p.status === 'pending') && (
                <div className="space-y-2.5">
                  <div className="text-xs font-medium text-[#FDE68A]">
                    待审核进化提案 ({evolutionProposals.filter((p) => p.status === 'pending').length})
                  </div>
                  {evolutionProposals
                    .filter((p) => p.status === 'pending')
                    .map((prop) => (
                      <div
                        key={prop.id}
                        className="rounded-xl border border-[#E5A93C]/30 bg-[#11131A] p-4 text-xs"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[#F3F4F6]">
                                {prop.title}
                              </span>
                              <span className="font-mono-tabular text-[10px] text-[#E5A93C]">
                                {prop.kind === 'upgrade_skill' ? '升级已有技能' : '蒸馏新技能'}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-[#9CA3AF]">
                              {prop.rationale}
                            </p>
                            {prop.proposed_instructions && (
                              <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-[#090A0D] px-3 py-2 font-sans text-[11px] text-[#D1D5DB]">
                                {prop.proposed_instructions}
                              </pre>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void applyEvolutionProposal(prop.id)}
                              className="rounded-lg bg-[#E5A93C] px-3 py-1.5 text-[11px] font-semibold text-[#090A0D] hover:bg-[#EEB854]"
                            >
                              采纳
                            </button>
                            <button
                              type="button"
                              onClick={() => void dismissEvolutionProposal(prop.id)}
                              className="rounded-lg border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-[#9CA3AF] hover:text-white"
                            >
                              忽略
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              )}

              {/* Quick Write Memory */}
              <div className="grid grid-cols-1 gap-2 rounded-xl border border-white/[0.08] bg-[#11131A] p-4 sm:grid-cols-6">
                <input
                  type="text"
                  value={newMemTitle}
                  onChange={(e) => setNewMemTitle(e.target.value)}
                  placeholder="记忆标题（如：欧洲站禁用花哨角标）"
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6] sm:col-span-2"
                />
                <select
                  value={newMemTier}
                  onChange={(e) => setNewMemTier(e.target.value as MemoryTier)}
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                >
                  <option value="semantic">语义记忆</option>
                  <option value="procedural">流程经验</option>
                  <option value="episodic">情景记录</option>
                </select>
                <select
                  value={newMemScope}
                  onChange={(e) => setNewMemScope(e.target.value as MemoryScope)}
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                >
                  <option value="global">全局</option>
                  <option value="brand">品牌级</option>
                  <option value="sku">SKU 级</option>
                  <option value="locale">市场语种</option>
                </select>
                <input
                  type="text"
                  value={newMemContent}
                  onChange={(e) => setNewMemContent(e.target.value)}
                  placeholder="具体可执行偏好或结论"
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6]"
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
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5" />
                  写入
                </button>
              </div>

              {/* Filter & Memory List */}
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: `全部 (${memories.length})` },
                    { id: 'semantic', label: '语义记忆' },
                    { id: 'procedural', label: '流程经验' },
                    { id: 'episodic', label: '情景记录' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMemFilterTier(t.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                      memFilterTier === t.id
                        ? 'bg-[#191C26] text-[#F3F4F6]'
                        : 'text-[#7C8496] hover:text-white'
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
                      className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#11131A] px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#F3F4F6]">{mem.title}</span>
                          <span className="font-mono-tabular text-[10px] text-[#7C8496]">
                            {mem.tier} · {mem.scope}
                          </span>
                          <span className="font-mono-tabular text-[10px] text-[#E5A93C]">
                            {Math.round(mem.confidence * 100)}%
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[#9CA3AF]">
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
                              ? 'text-[#E5A93C]'
                              : 'text-[#6B7280] hover:text-white'
                          }`}
                          aria-label="置顶记忆"
                        >
                          <Pin className="h-3.5 w-3.5" />
                        </button>
                        {canEditNodes && (
                          <button
                            type="button"
                            onClick={() => void deleteMemory(mem.id)}
                            className="rounded-lg p-1.5 text-[#7C8496] hover:text-[#EF4444]"
                            aria-label="删除记忆"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>

              {/* Evolution Cycle Log */}
              {evolutionHistory.length > 0 && (
                <div className="rounded-xl border border-white/[0.08] bg-[#11131A] p-4">
                  <div className="mb-2.5 text-xs font-medium text-[#D1D5DB]">进化记录</div>
                  <div className="space-y-2 text-xs">
                    {evolutionHistory.slice(0, 6).map((cyc) => (
                      <div
                        key={cyc.id}
                        className="flex items-start justify-between gap-3 border-b border-white/[0.05] pb-2 last:border-0 last:pb-0"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-mono-tabular text-[10px] text-[#A78BFA]">
                            {cyc.mode === 'dream_consolidation' ? 'DREAM' : 'HERMES'}
                          </span>
                          <span className="ml-2 text-[#D1D5DB]">{cyc.summary}</span>
                        </div>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[#7C8496]">
                          +{cyc.memories_created} 记忆 / +{cyc.proposals_created} 提案
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 3. Engine & AI Models */}
          {engineDrawerTab === 'engine' && (
            <>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    渲染引擎与大模型
                  </h2>
                  <InfoTip
                    title="云端引擎 / ComfyUI 双引擎"
                    content="可自由切换云端 Gemini/Veo 直出或自建 ComfyUI API 服务；所有 API Key 均通过服务端环境变量安全管理。"
                  />
                </div>
                <button
                  type="button"
                  disabled={savingEngine}
                  onClick={() => void handleSaveEngineAll()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-50"
                >
                  {savingEngine ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存配置
                </button>
              </div>

              {/* Live Backend Runtime Status & Connectivity Diagnostics */}
              {runtimeStatus && (
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#11131A] p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          !runtimeStatus.preview_only && runtimeStatus.vlm.configured
                            ? 'bg-[#22C55E]'
                            : 'bg-[#F59E0B]'
                        }`}
                      />
                      <span className="font-semibold text-[#F3F4F6]">
                        服务端实际运行状态
                      </span>
                      <span className="rounded-md bg-white/[0.05] px-2 py-0.5 font-mono-tabular text-[10px] text-[#9CA3AF]">
                        {runtimeStatus.app_env}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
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
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.12] bg-[#191C26] px-2.5 py-1.5 text-[11px] text-[#D1D5DB] hover:border-[#E5A93C]/50 hover:text-white disabled:opacity-50"
                      >
                        {testingVlm && <Loader2 className="h-3 w-3 animate-spin" />}
                        测试大模型连通
                      </button>
                      <button
                        type="button"
                        onClick={() => void loadRuntimeStatus()}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-[#9CA3AF] hover:text-white"
                      >
                        <RotateCcw className="h-3 w-3" />
                        刷新状态
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="rounded-lg border border-white/[0.07] bg-[#090A0D] p-3">
                      <div className="flex items-center justify-between text-[11px] text-[#7C8496]">
                        <span>大模型策划 / 转译</span>
                        <span
                          className={`font-medium ${
                            runtimeStatus.vlm.configured ? 'text-[#22C55E]' : 'text-[#F59E0B]'
                          }`}
                        >
                          {runtimeStatus.vlm.configured ? '已接入' : '离线规则'}
                        </span>
                      </div>
                      <div className="mt-1 font-medium text-[#F3F4F6]">
                        {runtimeStatus.vlm.label}
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/[0.07] bg-[#090A0D] p-3">
                      <div className="flex items-center justify-between text-[11px] text-[#7C8496]">
                        <span>图像渲染引擎</span>
                        <span
                          className={`font-medium ${
                            runtimeStatus.image_renderer.configured
                              ? 'text-[#22C55E]'
                              : 'text-[#F59E0B]'
                          }`}
                        >
                          {runtimeStatus.image_renderer.configured ? '真实出图' : '占位预览'}
                        </span>
                      </div>
                      <div className="mt-1 font-medium text-[#F3F4F6]">
                        {runtimeStatus.image_renderer.label}
                      </div>
                    </div>
                    <div className="rounded-lg border border-white/[0.07] bg-[#090A0D] p-3">
                      <div className="flex items-center justify-between text-[11px] text-[#7C8496]">
                        <span>视频引擎 / 存储</span>
                        <span className="font-medium text-[#38BDF8]">
                          {runtimeStatus.storage.mode === 's3' ? 'S3 / MinIO' : '本地磁盘'}
                        </span>
                      </div>
                      <div className="mt-1 font-medium text-[#F3F4F6]">
                        {runtimeStatus.video_renderer.label}
                      </div>
                    </div>
                  </div>

                  {vlmProbe && (
                    <div
                      role="status"
                      className={`rounded-lg border px-3 py-2 text-[11px] ${
                        vlmProbe.ok
                          ? 'border-[#22C55E]/30 bg-[#22C55E]/10 text-[#86EFAC]'
                          : 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FCD34D]'
                      }`}
                    >
                      {vlmProbe.message}
                    </div>
                  )}

                  {runtimeStatus.guidance.length > 0 && (
                    <details className="rounded-lg border border-[#F59E0B]/25 bg-[#F59E0B]/[0.06] px-3 py-2">
                      <summary className="cursor-pointer text-[11px] font-medium text-[#FCD34D]">
                        如何从离线预览切换为真实 AI 策划与 ComfyUI 出图（点击展开 .env 配置指引）
                      </summary>
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-[#D1D5DB]">
                        {runtimeStatus.guidance.map((tip, idx) => (
                          <li key={idx}>{tip}</li>
                        ))}
                      </ul>
                      <pre className="mt-2 overflow-x-auto rounded-lg border border-white/[0.08] bg-[#090A0D] p-2.5 font-mono-tabular text-[10px] leading-relaxed text-[#D1D5DB]">
{`# 在仓库根目录创建 .env 后重新运行 scripts/quickstart.sh 或 scripts/quickstart.ps1
VLM_PROVIDER=deepseek          # 或 openai / gemini / local
DEEPSEEK_API_KEY=你的密钥
COMFYUI_MODE=local             # 宿主机 ComfyUI 运行在 8188 时启用
COMFYUI_BASE_URL=http://host.docker.internal:8188`}
                      </pre>
                    </details>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#11131A] p-4 text-xs">
                  <div className="flex items-center gap-2 font-medium text-[#F3F4F6]">
                    <Server className="h-3.5 w-3.5 text-[#38BDF8]" />
                    执行引擎
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'gemini_cloud', label: '云端多模态引擎' },
                        { id: 'comfyui_api', label: 'ComfyUI API' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExecutionEngine(opt.id)}
                        className={`rounded-lg border py-2 text-xs font-medium transition-colors ${
                          executionEngine === opt.id
                            ? 'border-[#E5A93C] bg-[#E5A93C]/12 text-[#FDE68A]'
                            : 'border-white/[0.08] bg-[#090A0D] text-[#9CA3AF]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {executionEngine === 'comfyui_api' && (
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={serverUrl}
                        onChange={(e) => setServerUrl(e.target.value)}
                        placeholder="http://127.0.0.1:8188"
                        className="flex-1 rounded-lg border border-white/[0.1] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={testingComfy}
                        onClick={async () => {
                          setTestingComfy(true);
                          try {
                            await testComfyServer(serverUrl.trim());
                          } finally {
                            setTestingComfy(false);
                          }
                        }}
                        className="rounded-lg border border-white/[0.12] bg-[#191C26] px-3 py-2 text-xs text-[#F3F4F6] hover:border-[#E5A93C]/50"
                      >
                        {testingComfy ? '测试中...' : '测通'}
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">
                        默认生图模型
                      </label>
                      <select
                        value={defaultImageModel}
                        onChange={(e) => setDefaultImageModel(e.target.value)}
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                      >
                        {IMAGE_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">
                        默认视频模型
                      </label>
                      <select
                        value={defaultVideoModel}
                        onChange={(e) => setDefaultVideoModel(e.target.value)}
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                      >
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
                      <label className="mb-1 block text-[11px] text-[#7C8496]">画质</label>
                      <select
                        value={defaultImageSize}
                        onChange={(e) =>
                          setDefaultImageSize(e.target.value as '1K' | '2K' | '4K')
                        }
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-2 text-xs text-[#F3F4F6]"
                      >
                        <option value="1K">1K</option>
                        <option value="2K">2K</option>
                        <option value="4K">4K</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">时长</label>
                      <select
                        value={defaultVideoDuration}
                        onChange={(e) =>
                          setDefaultVideoDuration(e.target.value as '5s' | '8s' | '10s')
                        }
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-2 text-xs text-[#F3F4F6]"
                      >
                        <option value="5s">5s</option>
                        <option value="8s">8s</option>
                        <option value="10s">10s</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">并发</label>
                      <input
                        type="number"
                        min={1}
                        max={6}
                        value={maxConcurrent}
                        onChange={(e) => setMaxConcurrent(Number(e.target.value) || 2)}
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 font-mono-tabular text-xs text-[#F3F4F6]"
                      />
                    </div>
                  </div>
                </div>

                {/* Agent & VLM Card */}
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#11131A] p-4 text-xs">
                  <div className="flex items-center gap-2 font-medium text-[#F3F4F6]">
                    <Bot className="h-3.5 w-3.5 text-[#E5A93C]" />
                    画布 Agent 与 VLM 大脑
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">
                        策划 VLM 模型
                      </label>
                      <select
                        value={defaultVlm}
                        onChange={(e) => setDefaultVlm(e.target.value)}
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                      >
                        {VLM_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">
                        Agent 角色预设
                      </label>
                      <select
                        value={agentPersona}
                        onChange={(e) => {
                          const p = e.target.value as AgentPersonaKey;
                          setAgentPersona(p);
                          const preset = AGENT_PERSONA_PRESETS.find((x) => x.key === p);
                          if (preset) setAgentPrompt(preset.systemPrompt);
                        }}
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                      >
                        {AGENT_PERSONA_PRESETS.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">
                        Agent 推理模型
                      </label>
                      <select
                        value={agentModel}
                        onChange={(e) => setAgentModel(e.target.value)}
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                      >
                        {VLM_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7C8496]">
                        思考深度
                      </label>
                      <select
                        value={agentThinking}
                        onChange={(e) =>
                          setAgentThinking(e.target.value as AgentThinkingLevel)
                        }
                        className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                      >
                        <option value="LOW">快速 (LOW)</option>
                        <option value="MEDIUM">均衡 (MEDIUM)</option>
                        <option value="HIGH">深度 (HIGH)</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-[#7C8496]">
                      系统指令 (System Prompt)
                    </label>
                    <textarea
                      rows={3}
                      value={agentPrompt}
                      onChange={(e) => setAgentPrompt(e.target.value)}
                      className="w-full resize-none rounded-lg border border-white/[0.09] bg-[#090A0D] p-2.5 text-xs text-[#F3F4F6] focus:border-[#E5A93C] focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {/* 4. ComfyUI Workflows */}
          {engineDrawerTab === 'workflows' && wfDraft && (
            <>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    ComfyUI 底层工作流模板
                  </h2>
                  <InfoTip
                    title="自定义 ComfyUI API JSON"
                    content="导入或编辑标准 ComfyUI API Prompt JSON，渲染时自动注入提示词、种子与分辨率参数。"
                  />
                </div>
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
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#151822] px-3 py-1.5 text-xs text-[#D1D5DB] hover:text-white"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    导入 JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => void resetComfyWorkflow(wfDraft.workflow_key)}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#151822] px-3 py-1.5 text-xs text-[#D1D5DB] hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    重置
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveWorkflow()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854]"
                  >
                    <Save className="h-3.5 w-3.5" />
                    保存模板
                  </button>
                </div>
              </div>

              <div className="flex gap-2">
                {engineConfig.workflows.map((wf) => (
                  <button
                    key={wf.workflow_key}
                    type="button"
                    onClick={() => setSelectedWfKey(wf.workflow_key)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      selectedWfKey === wf.workflow_key
                        ? 'border-[#E5A93C] bg-[#E5A93C]/12 text-[#FDE68A]'
                        : 'border-white/[0.08] bg-[#11131A] text-[#9CA3AF]'
                    }`}
                  >
                    {wf.name}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-white/[0.08] bg-[#11131A] p-4 text-xs sm:grid-cols-4">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-[#7C8496]">基础模型</label>
                  <input
                    type="text"
                    value={wfDraft.default_model}
                    onChange={(e) =>
                      setWfDraft({ ...wfDraft, default_model: e.target.value })
                    }
                    className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-1.5 font-mono-tabular text-xs text-[#F3F4F6]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#7C8496]">采样器</label>
                  <select
                    value={wfDraft.sampler_name}
                    onChange={(e) =>
                      setWfDraft({ ...wfDraft, sampler_name: e.target.value })
                    }
                    className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-1.5 font-mono-tabular text-xs text-[#F3F4F6]"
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
                    <label className="mb-1 block text-[11px] text-[#7C8496]">Steps</label>
                    <input
                      type="number"
                      value={wfDraft.steps}
                      onChange={(e) =>
                        setWfDraft({ ...wfDraft, steps: Number(e.target.value) })
                      }
                      className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-1.5 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#7C8496]">CFG</label>
                    <input
                      type="number"
                      step="0.5"
                      value={wfDraft.cfg}
                      onChange={(e) =>
                        setWfDraft({ ...wfDraft, cfg: Number(e.target.value) })
                      }
                      className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-2 py-1.5 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </div>
                </div>

                <div className="col-span-2 sm:col-span-4">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[11px] text-[#7C8496]">
                      自定义 API Workflow JSON（留空则使用默认管线）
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
                        className="inline-flex items-center gap-1 text-[11px] text-[#E5A93C] hover:underline"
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
                    className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] p-3 font-mono-tabular text-[11px] text-[#D1D5DB] focus:border-[#E5A93C] focus:outline-none"
                  />
                </div>
              </div>
            </>
          )}

          {/* 5. External Integrations & OAuth */}
          {engineDrawerTab === 'oauth' && oauthDraft && (
            <>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    外部集成与 OAuth
                  </h2>
                  <InfoTip
                    title="OAuth 安全凭据边界"
                    content="前端仅保存 Client ID 与同步目标；Client Secret 始终配置在服务端 Secrets 环境变量中，绝不落盘到前端。"
                  />
                </div>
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
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854]"
                >
                  <Save className="h-3.5 w-3.5" />
                  保存配置
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {(['github', 'notion', 'shopify', 'custom'] as OAuthProviderId[]).map(
                  (pid) => {
                    const st = oauthStatuses.find((x) => x.provider === pid);
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => setSelectedOAuthProvider(pid)}
                        className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                          selectedOAuthProvider === pid
                            ? 'border-[#E5A93C] bg-[#E5A93C]/12 text-[#FDE68A]'
                            : 'border-white/[0.08] bg-[#11131A] text-[#9CA3AF]'
                        }`}
                      >
                        <span>{OAUTH_META[pid].label}</span>
                        {st?.hasActiveSession && (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#22C55E]" />
                        )}
                      </button>
                    );
                  }
                )}
              </div>

              <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#11131A] p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[#F3F4F6]">
                      {OAUTH_META[selectedOAuthProvider].label}
                    </span>
                    <InfoTip content={OAUTH_META[selectedOAuthProvider].tip} />
                    {currentOAuthStatus?.secretConfigured ? (
                      <span className="text-[11px] text-[#22C55E]">
                        Secret 已就绪 ({currentOAuthStatus.secretEnvVar})
                      </span>
                    ) : (
                      <span className="text-[11px] text-[#F59E0B]">
                        待配置 {oauthDraft.secret_env_var}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {currentOAuthStatus?.hasActiveSession ? (
                      <button
                        type="button"
                        onClick={() => void disconnectOAuth(selectedOAuthProvider)}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] px-3 py-1.5 text-xs text-[#FCA5A5] hover:bg-white/[0.05]"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        断开授权
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleConnectOAuth(selectedOAuthProvider)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/12 px-3 py-1.5 text-xs font-medium text-[#7DD3FC] hover:bg-[#38BDF8]/20"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        OAuth 授权登录
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[#7C8496]">
                      Client ID
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.client_id}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, client_id: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#7C8496]">
                      Client Secret 环境变量名
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.secret_env_var}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, secret_env_var: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#7C8496]">
                      Scopes
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.scopes}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, scopes: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[#7C8496]">
                      同步目标（Repo / Page ID / URL）
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.sync_target || ''}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, sync_target: e.target.value })
                      }
                      className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </div>
                </div>

                {selectedOAuthProvider === 'shopify' && (
                  <div>
                    <label className="mb-1 block text-[11px] text-[#7C8496]">
                      Shopify 店铺域名 (*.myshopify.com)
                    </label>
                    <input
                      type="text"
                      value={oauthDraft.shop_domain || ''}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, shop_domain: e.target.value })
                      }
                      placeholder="my-store.myshopify.com"
                      className="w-full rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6]"
                    />
                  </div>
                )}

                {currentOAuthStatus?.redirectUri && (
                  <div className="flex items-center justify-between rounded-lg bg-[#090A0D] px-3 py-2 font-mono-tabular text-[11px] text-[#9CA3AF]">
                    <span className="truncate">
                      回调 URI：{currentOAuthStatus.redirectUri}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          currentOAuthStatus.redirectUri
                        );
                        setNotice({ type: 'info', text: '已复制回调 URI' });
                      }}
                      className="ml-2 shrink-0 text-[#E5A93C] hover:underline"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-[#D1D5DB]">
                    <input
                      type="checkbox"
                      checked={oauthDraft.auto_sync}
                      onChange={(e) =>
                        setOAuthDraft({ ...oauthDraft, auto_sync: e.target.checked })
                      }
                      className="accent-[#E5A93C]"
                    />
                    渲染完成后自动同步
                  </label>

                  <div className="flex items-center gap-2">
                    <select
                      value={syncSkuId}
                      onChange={(e) => setSyncSkuId(e.target.value)}
                      className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-1.5 text-xs text-[#F3F4F6]"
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
                      className="inline-flex items-center gap-1 rounded-lg border border-white/[0.12] bg-[#191C26] px-3 py-1.5 text-xs text-[#F3F4F6] hover:border-[#E5A93C]/50 disabled:opacity-45"
                    >
                      <CloudUpload className="h-3.5 w-3.5 text-[#E5A93C]" />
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
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[#F3F4F6]">
                    MCP 与外部工作流插件
                  </h2>
                  <InfoTip
                    title="MCP / n8n / Dify 连接器"
                    content="接入外部 Streamable HTTP MCP 工具服务或 n8n/Dify Webhook，扩展画布自动执行与外部系统联动能力。"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-white/[0.08] bg-[#11131A] p-4 sm:grid-cols-6">
                <input
                  type="text"
                  value={newConnName}
                  onChange={(e) => setNewConnName(e.target.value)}
                  placeholder="连接器名称"
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 text-xs text-[#F3F4F6]"
                />
                <select
                  value={newConnType}
                  onChange={(e) => setNewConnType(e.target.value as ConnectorType)}
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-2.5 py-2 text-xs text-[#F3F4F6]"
                >
                  <option value="mcp">MCP HTTP</option>
                  <option value="webhook">Webhook (n8n/Dify)</option>
                </select>
                <input
                  type="url"
                  value={newConnUrl}
                  onChange={(e) => setNewConnUrl(e.target.value)}
                  placeholder="https://..."
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6] sm:col-span-2"
                />
                <input
                  type="text"
                  value={newConnAuthEnv}
                  onChange={(e) => setNewConnAuthEnv(e.target.value)}
                  placeholder="鉴权环境变量名"
                  className="rounded-lg border border-white/[0.09] bg-[#090A0D] px-3 py-2 font-mono-tabular text-xs text-[#F3F4F6]"
                />
                <button
                  type="button"
                  disabled={!newConnName.trim() || !newConnUrl.trim()}
                  onClick={() => void handleAddConnector()}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#E5A93C] px-3 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854] disabled:opacity-45"
                >
                  <Plus className="h-3.5 w-3.5" />
                  接入
                </button>
              </div>

              <div className="space-y-2.5">
                {connectors.map((conn) => (
                  <div
                    key={conn.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#11131A] px-4 py-3 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Link2 className="h-3.5 w-3.5 text-[#38BDF8]" />
                        <span className="font-semibold text-[#F3F4F6]">
                          {conn.name}
                        </span>
                        <span className="font-mono-tabular text-[10px] text-[#7C8496]">
                          {conn.type.toUpperCase()}
                        </span>
                        {conn.status === 'connected' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#22C55E]" />
                        ) : conn.status === 'error' ? (
                          <XCircle className="h-3.5 w-3.5 text-[#EF4444]" />
                        ) : null}
                      </div>
                      <div className="mt-1 truncate font-mono-tabular text-[11px] text-[#6B7280]">
                        {conn.endpoint_url || conn.provider}
                      </div>
                      <div className="mt-1 truncate text-[11px] text-[#9CA3AF]">
                        {conn.status === 'connected'
                          ? '已连通'
                          : conn.status === 'error'
                          ? '测试失败'
                          : '尚未测试'}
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
                        className="rounded-lg border border-white/[0.1] bg-[#151822] px-2.5 py-1 text-[11px] text-[#D1D5DB] hover:text-white"
                      >
                        {testingConnId === conn.id ? '测试中' : '测通'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void updateConnector(conn.id, { enabled: !conn.enabled })
                        }
                        className={`rounded-lg border px-2.5 py-1 text-[11px] ${
                          conn.enabled
                            ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#86EFAC]'
                            : 'border-white/[0.1] text-[#7C8496]'
                        }`}
                      >
                        {conn.enabled ? '已启用' : '已暂停'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteConnector(conn.id)}
                        className="rounded-lg p-1.5 text-[#7C8496] hover:bg-white/[0.06] hover:text-[#EF4444]"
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
