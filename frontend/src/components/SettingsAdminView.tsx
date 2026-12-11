import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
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
  LogOut,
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
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  ModalShell,
  PageShell,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  Textarea,
  type SegmentedTabItem,
} from './ui';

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
  pageTitle: string;
  icon: typeof Users;
}> = [
  { id: 'members', label: '成员与权限', pageTitle: '团队成员与权限', icon: Users },
  { id: 'nodes', label: '节点模块', pageTitle: '节点模块', icon: Blocks },
  { id: 'skills', label: '技能插件', pageTitle: '技能与插件', icon: Sparkles },
  { id: 'memory', label: '记忆进化', pageTitle: '记忆与进化', icon: Brain },
  { id: 'engine', label: '引擎模型', pageTitle: '引擎与模型', icon: Cpu },
  { id: 'workflows', label: 'ComfyUI', pageTitle: 'ComfyUI 工作流', icon: Workflow },
  { id: 'oauth', label: 'OAuth', pageTitle: 'OAuth 集成', icon: KeyRound },
  { id: 'connectors', label: '连接器', pageTitle: 'MCP 与连接器', icon: PlugZap },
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

  // Sync engine & agent form drafts on workspace switch or server refresh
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
  const [savingSkill, setSavingSkill] = useState(false);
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

  const buildWorkspaceHeaders = useCallback(
    (includeJson = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (includeJson) headers['Content-Type'] = 'application/json';
      if (currentWorkspaceId) headers['X-Workspace-Id'] = currentWorkspaceId;
      return headers;
    },
    [currentWorkspaceId]
  );

  const loadOAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/oauth/status', {
        credentials: 'include',
        headers: buildWorkspaceHeaders(false),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        setOAuthStatuses(data.providers || []);
      }
    } catch {
      // ignore
    }
  }, [buildWorkspaceHeaders]);

  const previewOrphanAssets = async () => {
    setScanningOrphans(true);
    try {
      const response = await fetch(
        '/api/maintenance/orphan-assets?older_than_hours=24',
        {
          credentials: 'include',
          headers: buildWorkspaceHeaders(false),
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '孤立资产扫描失败');
      setOrphanPreview(data);
      setNotice({
        type: 'info',
        text: data.count ? `发现 ${data.count} 个孤立媒体` : '无孤立媒体',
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
        credentials: 'include',
        headers: buildWorkspaceHeaders(true),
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
        `/api/maintenance/retention?older_than_days=${encodeURIComponent(String(days))}`,
        {
          credentials: 'include',
          headers: buildWorkspaceHeaders(false),
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || '数据保留统计获取失败');
      setRetentionPreview(data);
      setNotice({
        type: 'info',
        text: data.prunable?.total
          ? `可清理 ${data.prunable.total} 条历史记录`
          : '无可清理历史记录',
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
        credentials: 'include',
        headers: buildWorkspaceHeaders(true),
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
        text: `已清理 ${data.deleted?.total || 0} 条历史记录`,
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
      const response = await fetch('/api/audit-events?limit=20', {
        credentials: 'include',
        headers: buildWorkspaceHeaders(false),
      });
      if (!response.ok) return;
      const data = await response.json().catch(() => []);
      if (Array.isArray(data)) {
        setAuditEvents(data as AuditEventItem[]);
      }
    } catch {
      // The activity feed remains available if the audit panel cannot load.
    }
  }, [currentUser?.role, buildWorkspaceHeaders]);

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
  const canEditNodes = Boolean(
    currentUser && ['admin', 'editor'].includes(currentUser.role)
  );
  const onlineUserIds = useMemo(
    () => new Set(onlinePresence.map((p) => p.user_id)),
    [onlinePresence]
  );

  const pendingEvoCount = useMemo(
    () => evolutionProposals.filter((p) => p.status === 'pending').length,
    [evolutionProposals]
  );

  const mobileTabItems = useMemo<ReadonlyArray<SegmentedTabItem<EngineDrawerTab>>>(
    () =>
      SIDEBAR_TABS.map((item) => ({
        id: item.id,
        label: item.label,
        icon: item.icon,
        dot: item.id === 'memory' && pendingEvoCount > 0 ? 'accent' : undefined,
        count:
          item.id === 'members'
            ? users.length
            : item.id === 'nodes'
              ? nodeModules.length
              : item.id === 'skills'
                ? skills.length
                : item.id === 'memory'
                  ? memories.length
                  : undefined,
        testId: `settings-tab-${item.id}`,
      })),
    [users.length, nodeModules.length, skills.length, memories.length, pendingEvoCount]
  );

  const activeTabMeta = useMemo(
    () => SIDEBAR_TABS.find((t) => t.id === engineDrawerTab) ?? SIDEBAR_TABS[0],
    [engineDrawerTab]
  );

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
    if (!isAdmin) return;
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
    if (!wfDraft || !isAdmin) return;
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
    if (!isAdmin) return;
    try {
      const res = await fetch(`/api/oauth/${provider}/url`, {
        credentials: 'include',
        headers: buildWorkspaceHeaders(false),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        url?: string;
      };
      if (!res.ok || !data.url) {
        setNotice({ type: 'error', text: data.error || '无法发起 OAuth 授权' });
        return;
      }
      window.open(data.url, `oauth_${provider}`, 'width=600,height=720');
    } catch (error) {
      setNotice({
        type: 'error',
        text: error instanceof Error ? error.message : '无法发起 OAuth 授权',
      });
    }
  };

  const handleAddConnector = async () => {
    if (!isAdmin || !newConnName.trim() || !newConnUrl.trim()) return;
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

  const handleSaveSkillModal = async () => {
    if (!editingSkill || !skillName.trim() || !skillInstructions.trim() || savingSkill) {
      return;
    }
    setSavingSkill(true);
    try {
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
    } finally {
      setSavingSkill(false);
    }
  };

  const currentOAuthStatus = oauthStatuses.find(
    (s) => s.provider === selectedOAuthProvider
  );

  const filteredNodeModules = useMemo(
    () =>
      nodeModules.filter(
        (m) => nodeFilterCat === 'all' || m.category === nodeFilterCat
      ),
    [nodeModules, nodeFilterCat]
  );

  const filteredMemories = useMemo(
    () =>
      memories.filter(
        (m) => memFilterTier === 'all' || m.tier === memFilterTier
      ),
    [memories, memFilterTier]
  );

  const installableSkills = useMemo(
    () =>
      INSTALLABLE_SKILL_GALLERY.filter(
        (g) => !skills.some((s) => s.slug === g.slug)
      ),
    [skills]
  );

  const readOnlyAdminBadge = !isAdmin ? (
    <Badge variant="neutral" dot="muted" data-testid="settings-readonly-badge">
      仅管理员可编辑
    </Badge>
  ) : undefined;

  const readOnlyEditorBadge = !canEditNodes ? (
    <Badge variant="neutral" dot="muted" data-testid="settings-readonly-badge">
      只读查看
    </Badge>
  ) : undefined;

  const pageHeaderBadge = (() => {
    switch (engineDrawerTab) {
      case 'members':
      case 'engine':
      case 'workflows':
      case 'oauth':
      case 'connectors':
        return readOnlyAdminBadge;
      case 'nodes':
      case 'skills':
      case 'memory':
        return readOnlyEditorBadge;
      default:
        return undefined;
    }
  })();

  const pageHeaderActions = (() => {
    switch (engineDrawerTab) {
      case 'members':
        return (
          <>
            {!adminClaimed && (
              <Button
                variant="primary"
                size="sm"
                leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
                onClick={() => setAuthModalOpen(true)}
              >
                认领管理员
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAuthModalOpen(true)}
            >
              切换账号
            </Button>
          </>
        );
      case 'nodes':
        return (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={!canEditNodes}
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={() => void resetBuiltinNodeModules()}
            >
              重置
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!canEditNodes}
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => setEditingNodeModule('new')}
            >
              新建模块
            </Button>
          </>
        );
      case 'skills':
        return (
          <Button
            variant="primary"
            size="sm"
            disabled={!canEditNodes}
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => {
              setEditingSkill('new');
              setSkillName('');
              setSkillCat('visual');
              setSkillDesc('');
              setSkillKeywords('');
              setSkillInstructions('');
            }}
          >
            新建技能
          </Button>
        );
      case 'memory':
        return (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={!canEditNodes || runningEvolution !== null}
              loading={runningEvolution === 'dream_consolidation'}
              leftIcon={<Moon className="h-3.5 w-3.5" />}
              onClick={async () => {
                setRunningEvolution('dream_consolidation');
                try {
                  await runDreamEvolution('dream_consolidation');
                } finally {
                  setRunningEvolution(null);
                }
              }}
            >
              记忆沉淀
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!canEditNodes || runningEvolution !== null}
              loading={runningEvolution === 'hermes_evolution'}
              leftIcon={<Sparkles className="h-3.5 w-3.5" />}
              onClick={async () => {
                setRunningEvolution('hermes_evolution');
                try {
                  await runDreamEvolution('hermes_evolution');
                } finally {
                  setRunningEvolution(null);
                }
              }}
            >
              技能复盘
            </Button>
          </>
        );
      case 'engine':
        return (
          <>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={() => void loadRuntimeStatus()}
            >
              刷新
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!isAdmin || savingEngine}
              loading={savingEngine}
              leftIcon={<Save className="h-3.5 w-3.5" />}
              onClick={() => void handleSaveEngineAll()}
            >
              保存配置
            </Button>
          </>
        );
      case 'workflows':
        return wfDraft ? (
          <>
            <input
              ref={wfUploadRef}
              type="file"
              accept="application/json"
              onChange={handleWfFileUpload}
              className="hidden"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!isAdmin}
              leftIcon={<Upload className="h-3.5 w-3.5" />}
              onClick={() => wfUploadRef.current?.click()}
            >
              导入 JSON
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!isAdmin}
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={() => void resetComfyWorkflow(wfDraft.workflow_key)}
            >
              重置
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!isAdmin}
              leftIcon={<Save className="h-3.5 w-3.5" />}
              onClick={() => void handleSaveWorkflow()}
            >
              保存模板
            </Button>
          </>
        ) : null;
      case 'oauth':
        return oauthDraft ? (
          <Button
            variant="primary"
            size="sm"
            disabled={!isAdmin}
            leftIcon={<Save className="h-3.5 w-3.5" />}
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
          >
            保存配置
          </Button>
        ) : null;
      default:
        return null;
    }
  })();

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden bg-[var(--ef-bg)] text-[var(--ef-ink)] lg:flex-row">
      {/* Desktop Left Navigation Rail (lg+) */}
      <aside className="hidden lg:flex lg:w-56 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--ef-border)] lg:bg-[var(--ef-surface)] lg:p-3">
        <nav aria-label="系统设置分类" className="space-y-0.5">
          {SIDEBAR_TABS.map((item) => {
            const Icon = item.icon;
            const active = engineDrawerTab === item.id;
            const countText =
              item.id === 'members'
                ? String(users.length)
                : item.id === 'nodes'
                  ? String(nodeModules.length)
                  : item.id === 'skills'
                    ? String(skills.length)
                    : item.id === 'memory'
                      ? pendingEvoCount > 0
                        ? `${memories.length} · ${pendingEvoCount}`
                        : String(memories.length)
                      : null;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setEngineDrawerTab(item.id)}
                className={`ef-spring flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)] ${
                  active
                    ? 'bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)] shadow-[var(--ef-shadow-sm)]'
                    : 'text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-ink)]'
                }`}
              >
                <span className="inline-flex min-w-0 items-center gap-2.5 truncate">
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
                      item.id === 'memory' && pendingEvoCount > 0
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

        <div className="mt-auto border-t border-[var(--ef-border)] pt-3">
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="ef-spring flex w-full items-center gap-2.5 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-2.5 py-2 text-left hover:border-[var(--ef-border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ef-accent)]"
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

      {/* Mobile & Tablet (< lg) Horizontal Tab Switcher */}
      <div className="flex w-full min-w-0 shrink-0 items-center gap-2 border-b border-[var(--ef-border)] bg-[var(--ef-surface)] px-3 py-2 lg:hidden">
        <div className="min-w-0 flex-1">
          <SegmentedTabs
            ariaLabel="设置分类"
            items={mobileTabItems}
            value={engineDrawerTab}
            onChange={setEngineDrawerTab}
            size="sm"
            variant="pill"
            className="w-full"
          />
        </div>
        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          aria-label="切换账号或登录"
          className="ef-spring flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--ef-border)] bg-[var(--ef-primary)] text-xs font-semibold text-[var(--ef-primary-ink)]"
        >
          {(currentUser?.name || 'U').slice(0, 1)}
        </button>
      </div>

      {/* Main Content Area via PageShell */}
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <PageShell
          ariaLabel={activeTabMeta.pageTitle}
          title={activeTabMeta.pageTitle}
          badge={pageHeaderBadge}
          actions={pageHeaderActions}
          maxWidth="6xl"
          compact
          bodyClassName="space-y-4"
        >
          {/* 1. Members & Multi-User RBAC */}
          {engineDrawerTab === 'members' && (
            <>
              {isAdmin && (
                <SurfaceCard padding="sm">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="shrink-0 text-xs font-semibold text-[var(--ef-ink)]">
                        工作区
                      </span>
                      <Badge variant="outline" mono className="max-w-[200px] truncate">
                        {workspaces.find((item) => item.id === currentWorkspaceId)?.name ||
                          '默认工作区'}
                      </Badge>
                    </div>
                    <div className="flex min-w-0 w-full flex-col gap-2 sm:w-auto sm:min-w-[280px] sm:flex-row sm:items-center">
                      <div className="min-w-0 flex-1">
                        <Input
                          inputSize="sm"
                          type="text"
                          value={newWorkspaceName}
                          onChange={(event) => setNewWorkspaceName(event.target.value)}
                          placeholder="新工作区名称"
                          aria-label="新工作区名称"
                        />
                      </div>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={creatingWorkspace || !newWorkspaceName.trim()}
                        loading={creatingWorkspace}
                        leftIcon={<Plus className="h-3.5 w-3.5" />}
                        onClick={() => void handleCreateWorkspace()}
                      >
                        新建工作区
                      </Button>
                    </div>
                  </div>
                </SurfaceCard>
              )}

              {isAdmin && (
                <SurfaceCard padding="sm" className="space-y-3">
                  <SectionHeader
                    title="审计日志"
                    actions={
                      <Button
                        variant="outline"
                        size="xs"
                        leftIcon={<RotateCcw className="h-3 w-3" />}
                        onClick={() => void loadAuditEvents()}
                      >
                        刷新
                      </Button>
                    }
                  />
                  {auditEvents.length === 0 ? (
                    <EmptyState compact title="暂无审计记录" />
                  ) : (
                    <div className="overflow-x-auto">
                      <div className="min-w-0 space-y-1.5">
                        {auditEvents.slice(0, 8).map((event) => (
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
                        ))}
                      </div>
                    </div>
                  )}
                </SurfaceCard>
              )}

              {isAdmin && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <SurfaceCard padding="sm" className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ef-ink)]">
                        孤立资产清理
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={scanningOrphans}
                          loading={scanningOrphans}
                          onClick={() => void previewOrphanAssets()}
                        >
                          {scanningOrphans ? '扫描中…' : '预览'}
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={
                            cleaningOrphans || !orphanPreview || orphanPreview.count === 0
                          }
                          loading={cleaningOrphans}
                          leftIcon={<Trash2 className="h-3 w-3" />}
                          onClick={() => void cleanupOrphanAssets()}
                        >
                          {cleaningOrphans ? '清理中…' : '清理'}
                        </Button>
                      </div>
                    </div>
                    {orphanPreview && (
                      <div className="font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                        {orphanPreview.count} 项 ·{' '}
                        {(orphanPreview.total_bytes / 1024 / 1024).toFixed(2)} MB
                      </div>
                    )}
                  </SurfaceCard>

                  <SurfaceCard
                    padding="sm"
                    data-testid="admin-retention-panel"
                    className="space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ef-ink)]">
                        数据保留策略
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Select
                          inputSize="sm"
                          aria-label="数据保留天数"
                          value={retentionDays}
                          onChange={(e) => {
                            const next = Number(e.target.value) || 30;
                            setRetentionDays(next);
                            setRetentionPreview(null);
                          }}
                          className="w-24"
                        >
                          {[7, 30, 90, 180].map((days) => (
                            <option key={days} value={days}>
                              {days} 天
                            </option>
                          ))}
                        </Select>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={scanningRetention}
                          loading={scanningRetention}
                          onClick={() => void previewRetentionPolicy()}
                        >
                          {scanningRetention ? '统计中…' : '预览'}
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={
                            cleaningRetention ||
                            !retentionPreview ||
                            retentionPreview.prunable.total === 0
                          }
                          loading={cleaningRetention}
                          leftIcon={<Trash2 className="h-3 w-3" />}
                          onClick={() => void cleanupRetentionRecords()}
                        >
                          {cleaningRetention ? '清理中…' : '清理'}
                        </Button>
                      </div>
                    </div>
                    {retentionPreview && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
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
                  </SurfaceCard>
                </div>
              )}

              {isAdmin && (
                <SurfaceCard padding="sm" className="space-y-3">
                  <div className="text-xs font-semibold text-[var(--ef-ink)]">添加成员</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
                    <Input
                      inputSize="sm"
                      type="text"
                      value={newMemberName}
                      onChange={(e) => setNewMemberName(e.target.value)}
                      placeholder="姓名"
                      className="min-w-0 w-full"
                    />
                    <Input
                      inputSize="sm"
                      type="email"
                      value={newMemberEmail}
                      onChange={(e) => setNewMemberEmail(e.target.value)}
                      placeholder="邮箱"
                      className="min-w-0 w-full sm:col-span-2"
                    />
                    <Select
                      inputSize="sm"
                      value={newMemberRole}
                      onChange={(e) => setNewMemberRole(e.target.value as UserRole)}
                      className="min-w-0 w-full"
                    >
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </Select>
                    <Input
                      inputSize="sm"
                      type="password"
                      value={newMemberPass}
                      onChange={(e) => setNewMemberPass(e.target.value)}
                      placeholder="密码(可选)"
                      className="min-w-0 w-full"
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={
                        addingMember || !newMemberName.trim() || !newMemberEmail.trim()
                      }
                      loading={addingMember}
                      leftIcon={<Plus className="h-3.5 w-3.5" />}
                      onClick={() => void handleAddMember()}
                      className="w-full"
                    >
                      添加
                    </Button>
                  </div>
                </SurfaceCard>
              )}

              {/* Member Directory: Desktop Table + Mobile Stacked Cards */}
              <SurfaceCard padding="none" className="overflow-hidden">
                {users.length === 0 ? (
                  <div className="p-4">
                    <EmptyState compact icon={Users} title="暂无成员记录" />
                  </div>
                ) : (
                  <>
                    <div className="hidden overflow-x-auto sm:block">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[11px] text-[var(--ef-ink-muted)]">
                          <tr>
                            <th className="px-4 py-2.5 font-medium">成员</th>
                            <th className="px-4 py-2.5 font-medium">角色</th>
                            <th className="px-4 py-2.5 font-medium">状态</th>
                            <th className="px-4 py-2.5 text-right font-medium">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--ef-divider)]">
                          {users.map((u) => {
                            const online = onlineUserIds.has(u.id);
                            const statusDot = online
                              ? 'verified'
                              : u.status === 'disabled'
                                ? 'blocked'
                                : 'muted';
                            const statusLabel = online
                              ? '在线'
                              : u.status === 'disabled'
                                ? '停用'
                                : u.status === 'invited'
                                  ? '待激活'
                                  : '离线';
                            return (
                              <tr key={u.id} className="hover:bg-[var(--ef-surface-subtle)]">
                                <td className="px-4 py-3">
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-xs font-semibold text-[var(--ef-ink)]">
                                      {u.name.slice(0, 1)}
                                    </span>
                                    <div className="min-w-0">
                                      <div className="truncate font-medium text-[var(--ef-ink)]">
                                        {u.name}
                                        {currentUser?.id === u.id && (
                                          <span className="ml-1.5 text-[10px] text-[var(--ef-accent)]">
                                            当前
                                          </span>
                                        )}
                                      </div>
                                      <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                                        {u.email}
                                        {u.title ? ` · ${u.title}` : ''}
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-4 py-3">
                                  {isAdmin ? (
                                    <Select
                                      inputSize="sm"
                                      value={u.role}
                                      onChange={(e) =>
                                        void updateWorkspaceUser(u.id, {
                                          role: e.target.value as UserRole,
                                        })
                                      }
                                      className="w-28"
                                    >
                                      {ROLE_OPTIONS.map((r) => (
                                        <option key={r.value} value={r.value}>
                                          {r.label}
                                        </option>
                                      ))}
                                    </Select>
                                  ) : (
                                    <span className="text-[var(--ef-ink-secondary)]">
                                      {ROLE_OPTIONS.find((r) => r.value === u.role)?.label}
                                    </span>
                                  )}
                                </td>
                                <td className="px-4 py-3">
                                  <Badge variant="neutral" dot={statusDot}>
                                    {statusLabel}
                                  </Badge>
                                </td>
                                <td className="px-4 py-3 text-right">
                                  {isAdmin && (
                                    <div className="inline-flex items-center gap-1.5">
                                      <Button
                                        variant="outline"
                                        size="xs"
                                        onClick={() =>
                                          void updateWorkspaceUser(u.id, {
                                            status:
                                              u.status === 'disabled'
                                                ? 'active'
                                                : 'disabled',
                                          })
                                        }
                                      >
                                        {u.status === 'disabled' ? '启用' : '停用'}
                                      </Button>
                                      <button
                                        type="button"
                                        onClick={() => void deleteWorkspaceUser(u.id)}
                                        className="rounded-lg p-1 text-[var(--ef-ink-muted)] transition-colors hover:text-[var(--ef-blocked)]"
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

                    {/* Mobile Stacked Member Cards (< sm) */}
                    <div className="divide-y divide-[var(--ef-divider)] sm:hidden">
                      {users.map((u) => {
                        const online = onlineUserIds.has(u.id);
                        const statusDot = online
                          ? 'verified'
                          : u.status === 'disabled'
                            ? 'blocked'
                            : 'muted';
                        const statusLabel = online
                          ? '在线'
                          : u.status === 'disabled'
                            ? '停用'
                            : u.status === 'invited'
                              ? '待激活'
                              : '离线';
                        return (
                          <div key={u.id} className="space-y-2.5 p-3.5 text-xs">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-xs font-semibold text-[var(--ef-ink)]">
                                  {u.name.slice(0, 1)}
                                </span>
                                <div className="min-w-0">
                                  <div className="truncate font-medium text-[var(--ef-ink)]">
                                    {u.name}
                                    {currentUser?.id === u.id && (
                                      <span className="ml-1.5 text-[10px] text-[var(--ef-accent)]">
                                        当前
                                      </span>
                                    )}
                                  </div>
                                  <div className="truncate text-[11px] text-[var(--ef-ink-muted)]">
                                    {u.email}
                                  </div>
                                </div>
                              </div>
                              <Badge variant="neutral" dot={statusDot}>
                                {statusLabel}
                              </Badge>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              {isAdmin ? (
                                <Select
                                  inputSize="sm"
                                  value={u.role}
                                  onChange={(e) =>
                                    void updateWorkspaceUser(u.id, {
                                      role: e.target.value as UserRole,
                                    })
                                  }
                                  className="w-28"
                                >
                                  {ROLE_OPTIONS.map((r) => (
                                    <option key={r.value} value={r.value}>
                                      {r.label}
                                    </option>
                                  ))}
                                </Select>
                              ) : (
                                <span className="text-[11px] text-[var(--ef-ink-secondary)]">
                                  {ROLE_OPTIONS.find((r) => r.value === u.role)?.label}
                                </span>
                              )}
                              {isAdmin && (
                                <div className="flex items-center gap-1.5">
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() =>
                                      void updateWorkspaceUser(u.id, {
                                        status:
                                          u.status === 'disabled' ? 'active' : 'disabled',
                                      })
                                    }
                                  >
                                    {u.status === 'disabled' ? '启用' : '停用'}
                                  </Button>
                                  <button
                                    type="button"
                                    onClick={() => void deleteWorkspaceUser(u.id)}
                                    className="rounded-lg p-1 text-[var(--ef-ink-muted)] hover:text-[var(--ef-blocked)]"
                                    aria-label={`移除 ${u.name}`}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </SurfaceCard>

              {activityLog.length > 0 && (
                <SurfaceCard padding="sm" className="space-y-2.5">
                  <div className="text-xs font-semibold text-[var(--ef-ink)]">最近动态</div>
                  <div className="space-y-2 text-xs">
                    {activityLog.slice(0, 8).map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 border-b border-[var(--ef-divider)] pb-2 last:border-0 last:pb-0"
                      >
                        <div className="min-w-0 truncate text-[var(--ef-ink-secondary)]">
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
                </SurfaceCard>
              )}
            </>
          )}

          {/* 2. Node Module Library Management */}
          {engineDrawerTab === 'nodes' && (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant={nodeFilterCat === 'all' ? 'primary' : 'outline'}
                  size="xs"
                  pill
                  onClick={() => setNodeFilterCat('all')}
                >
                  全部 ({nodeModules.length})
                </Button>
                {NODE_MODULE_CATEGORIES.map((cat) => (
                  <Button
                    key={cat.id}
                    variant={nodeFilterCat === cat.id ? 'primary' : 'outline'}
                    size="xs"
                    pill
                    onClick={() => setNodeFilterCat(cat.id)}
                  >
                    {cat.label}
                  </Button>
                ))}
              </div>

              {filteredNodeModules.length === 0 ? (
                <EmptyState compact icon={Blocks} title="当前分类暂无节点模块" />
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredNodeModules.map((mod) => (
                    <SurfaceCard
                      key={mod.key}
                      padding="sm"
                      className="flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ef-ink-secondary)]" />
                          <span className="truncate text-xs font-semibold text-[var(--ef-ink)]">
                            {mod.name}
                          </span>
                          <Badge variant="outline" mono>
                            {mod.badge}
                          </Badge>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          <span className="truncate">{mod.nodeType}</span>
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
                            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-blocked)]"
                            aria-label={`删除 ${mod.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </SurfaceCard>
                  ))}
                </div>
              )}
            </>
          )}

          {/* 3. Skills & Plugins */}
          {engineDrawerTab === 'skills' && (
            <>
              {skills.length === 0 ? (
                <EmptyState compact icon={Sparkles} title="暂无自定义技能" />
              ) : (
                <div className="space-y-2.5">
                  {skills.map((skill) => (
                    <SurfaceCard key={skill.id} padding="sm" className="text-xs">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[var(--ef-ink)]">
                              {skill.name}
                            </span>
                            <Badge variant="outline" mono>
                              v{skill.version}
                            </Badge>
                            <Badge variant="neutral">
                              {SKILL_CATEGORIES.find((c) => c.id === skill.category)?.label ||
                                skill.category}
                            </Badge>
                            {skill.optimized_count > 0 && (
                              <span className="font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                                优化 {skill.optimized_count}
                              </span>
                            )}
                          </div>
                          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2 font-sans text-[11px] leading-relaxed text-[var(--ef-ink-secondary)]">
                            {skill.instructions}
                          </pre>
                          {lastOptLog?.id === skill.id && (
                            <div className="mt-2">
                              <Badge variant="neutral" dot="verified">
                                {lastOptLog.text}
                              </Badge>
                            </div>
                          )}
                        </div>

                        {canEditNodes && (
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={optimizingSkillId === skill.id}
                              loading={optimizingSkillId === skill.id}
                              leftIcon={<Wand2 className="h-3 w-3" />}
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
                            >
                              优化
                            </Button>
                            <button
                              type="button"
                              onClick={() =>
                                void updateSkill(skill.id, { enabled: !skill.enabled })
                              }
                              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--ef-border)] bg-[var(--ef-surface)] px-2.5 text-[11px] text-[var(--ef-ink-secondary)] hover:bg-[var(--ef-surface-subtle)]"
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{
                                  backgroundColor: skill.enabled
                                    ? 'var(--ef-verified)'
                                    : 'var(--ef-ink-subtle)',
                                }}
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
                              className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-blocked)]"
                              aria-label={`卸载 ${skill.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </SurfaceCard>
                  ))}
                </div>
              )}

              {installableSkills.length > 0 && (
                <div className="space-y-2.5 pt-1">
                  <SectionHeader title="可安装技能模板" />
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {installableSkills.map((item) => (
                      <SurfaceCard
                        key={item.slug}
                        padding="sm"
                        className="flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-[var(--ef-ink)]">
                            {item.name}
                          </div>
                          <div className="mt-0.5 text-[10px] text-[var(--ef-ink-muted)]">
                            {SKILL_CATEGORIES.find((c) => c.id === item.category)?.label}
                          </div>
                        </div>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={!canEditNodes}
                          onClick={() => void createSkill(item)}
                        >
                          安装
                        </Button>
                      </SurfaceCard>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 4. Layered Memory & Evolution */}
          {engineDrawerTab === 'memory' && (
            <>
              {pendingEvoCount > 0 && (
                <div className="space-y-2.5">
                  <SectionHeader
                    title={`待审核提案 (${pendingEvoCount})`}
                    icon={Sparkles}
                  />
                  {evolutionProposals
                    .filter((p) => p.status === 'pending')
                    .map((prop) => (
                      <SurfaceCard
                        key={prop.id}
                        padding="sm"
                        className="border-[var(--ef-border-strong)] text-xs"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-[var(--ef-ink)]">
                                {prop.title}
                              </span>
                              <Badge variant="neutral" mono>
                                {prop.kind === 'upgrade_skill' ? '升级技能' : '新技能'}
                              </Badge>
                            </div>
                            <p className="mt-1 text-[11px] text-[var(--ef-ink-muted)]">
                              {prop.rationale}
                            </p>
                            {prop.proposed_instructions && (
                              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2 font-sans text-[11px] text-[var(--ef-ink-secondary)]">
                                {prop.proposed_instructions}
                              </pre>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              variant="primary"
                              size="xs"
                              disabled={!canEditNodes}
                              onClick={() => void applyEvolutionProposal(prop.id)}
                            >
                              采纳
                            </Button>
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={!canEditNodes}
                              onClick={() => void dismissEvolutionProposal(prop.id)}
                            >
                              忽略
                            </Button>
                          </div>
                        </div>
                      </SurfaceCard>
                    ))}
                </div>
              )}

              <SurfaceCard padding="sm">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
                  <Input
                    inputSize="sm"
                    type="text"
                    value={newMemTitle}
                    onChange={(e) => setNewMemTitle(e.target.value)}
                    placeholder="标题"
                    disabled={!canEditNodes}
                    className="min-w-0 w-full sm:col-span-2"
                  />
                  <Select
                    inputSize="sm"
                    value={newMemTier}
                    onChange={(e) => setNewMemTier(e.target.value as MemoryTier)}
                    disabled={!canEditNodes}
                    className="min-w-0 w-full"
                  >
                    <option value="semantic">语义</option>
                    <option value="procedural">流程</option>
                    <option value="episodic">情景</option>
                  </Select>
                  <Select
                    inputSize="sm"
                    value={newMemScope}
                    onChange={(e) => setNewMemScope(e.target.value as MemoryScope)}
                    disabled={!canEditNodes}
                    className="min-w-0 w-full"
                  >
                    <option value="global">全局</option>
                    <option value="brand">品牌</option>
                    <option value="sku">SKU</option>
                    <option value="locale">语种</option>
                  </Select>
                  <Input
                    inputSize="sm"
                    type="text"
                    value={newMemContent}
                    onChange={(e) => setNewMemContent(e.target.value)}
                    placeholder="内容"
                    disabled={!canEditNodes}
                    className="min-w-0 w-full"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!canEditNodes || !newMemTitle.trim() || !newMemContent.trim()}
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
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
                    className="w-full"
                  >
                    写入
                  </Button>
                </div>
              </SurfaceCard>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: `全部 (${memories.length})` },
                    { id: 'semantic', label: '语义' },
                    { id: 'procedural', label: '流程' },
                    { id: 'episodic', label: '情景' },
                  ] as const
                ).map((t) => (
                  <Button
                    key={t.id}
                    variant={memFilterTier === t.id ? 'primary' : 'outline'}
                    size="xs"
                    pill
                    onClick={() => setMemFilterTier(t.id)}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>

              {filteredMemories.length === 0 ? (
                <EmptyState compact icon={Brain} title="暂无记忆条目" />
              ) : (
                <div className="space-y-2">
                  {filteredMemories.map((mem) => (
                    <SurfaceCard
                      key={mem.id}
                      padding="sm"
                      className="flex items-start justify-between gap-3 text-xs"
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
                          disabled={!canEditNodes}
                          onClick={() =>
                            void updateMemory(mem.id, { pinned: !mem.pinned })
                          }
                          className={`rounded-lg p-1.5 transition-colors disabled:opacity-40 ${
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
                            className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:text-[var(--ef-blocked)]"
                            aria-label="删除记忆"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </SurfaceCard>
                  ))}
                </div>
              )}

              {evolutionHistory.length > 0 && (
                <SurfaceCard padding="sm" className="space-y-2.5">
                  <div className="text-xs font-semibold text-[var(--ef-ink)]">进化记录</div>
                  <div className="space-y-2 text-xs">
                    {evolutionHistory.slice(0, 6).map((cyc) => (
                      <div
                        key={cyc.id}
                        className="flex items-start justify-between gap-3 border-b border-[var(--ef-divider)] pb-2 last:border-0 last:pb-0"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-mono-tabular text-[10px] text-[var(--ef-accent)]">
                            {cyc.mode === 'dream_consolidation' ? 'DREAM' : 'HERMES'}
                          </span>
                          <span className="ml-2 text-[var(--ef-ink-secondary)]">
                            {cyc.summary}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                          +{cyc.memories_created} / +{cyc.proposals_created}
                        </span>
                      </div>
                    ))}
                  </div>
                </SurfaceCard>
              )}
            </>
          )}

          {/* 5. Engine & AI Models — Lovart Light × TapNow Dark Monochrome Compute Center */}
          {engineDrawerTab === 'engine' && (
            <>
              {/* Compact Monochrome Status Strip */}
              <SurfaceCard
                padding="sm"
                data-testid="engine-cost-transparency-strip"
                className="flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <Badge
                  variant="neutral"
                  dot={routingPolicy === 'local_batch' ? 'verified' : 'accent'}
                >
                  {routingPolicy === 'local_batch'
                    ? '本地免费 ¥0'
                    : routingPolicy === 'cloud_flagship'
                      ? '云端旗舰'
                      : '混合路由'}
                </Badge>
                <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                  <Badge variant="outline" mono>
                    IMG:{' '}
                    {engineConfig.effective_image_mode ||
                      engineHealth?.runtime?.image_renderer?.mode ||
                      runtimeStatus?.image_renderer?.mode ||
                      'local'}
                  </Badge>
                  <Badge variant="outline" mono>
                    VID:{' '}
                    {engineConfig.effective_video_mode ||
                      engineHealth?.runtime?.video_renderer?.mode ||
                      runtimeStatus?.video_renderer?.mode ||
                      'offline'}
                  </Badge>
                  {runtimeStatus && (
                    <Badge variant="outline" mono>
                      {runtimeStatus.app_env}
                    </Badge>
                  )}
                </div>
              </SurfaceCard>

              {/* 3-Way Hybrid Compute Routing Policy Cards */}
              <section className="space-y-2.5" aria-label="混合算力路由策略">
                <SectionHeader title="算力路由策略" icon={Layers} />

                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {COMPUTE_ROUTING_PRESETS.map((preset) => {
                    const selected = routingPolicy === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={!isAdmin}
                        data-testid={`routing-policy-card-${preset.id}`}
                        aria-pressed={selected}
                        onClick={() => setRoutingPolicy(preset.id)}
                        className={`ef-spring flex flex-col justify-between rounded-2xl border p-4 text-left disabled:cursor-not-allowed disabled:opacity-60 ${
                          selected
                            ? 'border-[var(--ef-primary)] bg-[var(--ef-surface)] ring-1 ring-[var(--ef-primary)] shadow-[var(--ef-shadow-card)]'
                            : 'border-[var(--ef-border)] bg-[var(--ef-surface)] hover:border-[var(--ef-border-strong)]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="font-display text-xs font-semibold text-[var(--ef-ink)]">
                            {preset.title}
                          </span>
                          <Badge
                            variant="neutral"
                            mono
                            dot={preset.tier === 'local_free' ? 'verified' : 'accent'}
                          >
                            {preset.tier === 'local_free'
                              ? '¥0'
                              : preset.tier === 'hybrid'
                                ? '混合'
                                : '按量'}
                          </Badge>
                        </div>
                        <div className="mt-3 w-full space-y-1 border-t border-[var(--ef-divider)] pt-2.5 font-mono-tabular text-[10px] text-[var(--ef-ink-secondary)]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[var(--ef-ink-muted)]">初稿</span>
                            <span className="truncate">{preset.draftRoute}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[var(--ef-ink-muted)]">终渲</span>
                            <span className="truncate">{preset.finalRoute}</span>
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
                <SurfaceCard
                  padding="sm"
                  data-testid="local-first-class-engines-card"
                  className="space-y-3 text-xs"
                >
                  <div className="flex items-center justify-between border-b border-[var(--ef-divider)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <HardDrive className="h-3.5 w-3.5 text-[var(--ef-ink)]" />
                      <h3 className="font-display text-xs font-semibold text-[var(--ef-ink)]">
                        本地算力
                      </h3>
                    </div>
                    <Badge variant="neutral" mono dot="verified">
                      本地 ¥0
                    </Badge>
                  </div>

                  {/* Local ComfyUI GPU */}
                  <div className="space-y-2 rounded-xl bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Server className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        <span className="font-medium text-[var(--ef-ink)]">ComfyUI GPU</span>
                      </div>
                      <Badge
                        variant="neutral"
                        dot={
                          engineHealth?.local_first_class?.local_comfyui?.configured
                            ? 'verified'
                            : 'muted'
                        }
                      >
                        {engineHealth?.local_first_class?.local_comfyui?.active
                          ? '生效'
                          : engineHealth?.local_first_class?.local_comfyui?.configured
                            ? '本地就绪'
                            : '未配置'}
                      </Badge>
                    </div>

                    <div className="flex flex-col gap-2 sm:flex-row">
                      <div className="min-w-0 flex-1">
                        <Input
                          inputSize="sm"
                          mono
                          type="url"
                          value={serverUrl}
                          disabled={!isAdmin}
                          onChange={(e) => setServerUrl(e.target.value)}
                          placeholder="http://127.0.0.1:8188"
                          aria-label="ComfyUI 服务地址"
                        />
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={testingComfy || !isAdmin}
                        loading={testingComfy}
                        onClick={async () => {
                          setTestingComfy(true);
                          try {
                            await testComfyServer(serverUrl.trim());
                            await loadRuntimeStatus();
                          } finally {
                            setTestingComfy(false);
                          }
                        }}
                      >
                        {testingComfy ? '测试中' : '测通'}
                      </Button>
                    </div>

                    <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      <span className="min-w-0 truncate">
                        {engineConfig.last_ping_message || '未测试'}
                      </span>
                      <span className="shrink-0">
                        GPU Lease:{' '}
                        {engineHealth?.local_first_class?.local_comfyui?.gpu_lease_enabled !== false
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
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={testingVlm}
                        loading={testingVlm}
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
                      >
                        测通
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)] sm:grid-cols-2">
                      <div className="min-w-0 truncate">
                        <span className="text-[var(--ef-ink-muted)]">Planner </span>
                        {engineHealth?.local_first_class?.local_vlm?.model || 'qwen3-1.7b'}
                      </div>
                      <div className="min-w-0 truncate">
                        <span className="text-[var(--ef-ink-muted)]">QA </span>
                        {engineHealth?.local_first_class?.local_vlm?.qa_model ||
                          'qwen2.5-vl-3b-instruct'}
                      </div>
                    </div>
                    <div className="truncate font-mono-tabular text-[10px] text-[var(--ef-ink-muted)]">
                      {engineHealth?.local_first_class?.local_vlm?.base_url ||
                        'http://127.0.0.1:1234/v1'}
                    </div>
                    {vlmProbe && (
                      <div role="status" className="pt-0.5">
                        <Badge variant="neutral" dot={vlmProbe.ok ? 'verified' : 'blocked'}>
                          {vlmProbe.message}
                        </Badge>
                      </div>
                    )}
                  </div>

                  {/* Offline Preview */}
                  <div className="flex items-center justify-between rounded-xl bg-[var(--ef-surface-subtle)] px-3 py-2.5">
                    <span className="font-medium text-[var(--ef-ink)]">离线影棚预览</span>
                    <Badge variant="neutral" dot="verified">
                      本地就绪
                    </Badge>
                  </div>
                </SurfaceCard>

                {/* RIGHT: Cloud-Additive Flagship Engines */}
                <SurfaceCard
                  padding="sm"
                  data-testid="cloud-additive-engines-card"
                  className="space-y-3 text-xs"
                >
                  <div className="flex items-center justify-between border-b border-[var(--ef-divider)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <Cloud className="h-3.5 w-3.5 text-[var(--ef-ink)]" />
                      <h3 className="font-display text-xs font-semibold text-[var(--ef-ink)]">
                        云端引擎
                      </h3>
                    </div>
                    <Badge variant="neutral" mono dot="accent">
                      按量计费
                    </Badge>
                  </div>

                  {/* Nano Banana Cloud Image */}
                  <div className="space-y-2 rounded-xl bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                        <span className="font-medium text-[var(--ef-ink)]">Nano Banana</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge
                          variant="neutral"
                          dot={
                            engineHealth?.cloud_engines?.nano_banana?.configured
                              ? 'verified'
                              : 'muted'
                          }
                        >
                          {engineHealth?.cloud_engines?.nano_banana?.configured
                            ? '云端可用'
                            : '未配置'}
                        </Badge>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={testingCloudProvider === 'nano_banana'}
                          loading={testingCloudProvider === 'nano_banana'}
                          onClick={() => void handleTestCloudProvider('nano_banana')}
                        >
                          探活
                        </Button>
                      </div>
                    </div>

                    <Select
                      id="nano-banana-model-select"
                      inputSize="sm"
                      mono
                      aria-label="Nano Banana 模型"
                      value={nanoBananaModel}
                      disabled={!isAdmin}
                      onChange={(e) => setNanoBananaModel(e.target.value)}
                    >
                      {NANO_BANANA_MODEL_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.id}
                        </option>
                      ))}
                    </Select>
                  </div>

                  {/* Cloud Video Matrix */}
                  <div className="space-y-2 rounded-xl bg-[var(--ef-surface-subtle)] p-3">
                    <div className="flex items-center gap-2">
                      <Video className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                      <span className="font-medium text-[var(--ef-ink)]">云端视频</span>
                    </div>

                    <div className="space-y-1.5">
                      {CLOUD_VIDEO_PROVIDER_OPTIONS.map((prov) => {
                        const statusInfo = engineHealth?.cloud_engines?.[prov.id];
                        const selected = cloudVideoProvider === prov.id;
                        return (
                          <div
                            key={prov.id}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-1.5 ${
                              selected
                                ? 'border-[var(--ef-primary)] bg-[var(--ef-surface)]'
                                : 'border-[var(--ef-border)] bg-[var(--ef-surface)]'
                            }`}
                          >
                            <button
                              type="button"
                              disabled={!isAdmin}
                              onClick={() => {
                                setCloudVideoProvider(prov.id);
                                setCloudVideoModel(statusInfo?.model || prov.defaultModel);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-not-allowed"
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
                              <Badge
                                variant="neutral"
                                dot={statusInfo?.configured ? 'verified' : 'muted'}
                              >
                                {statusInfo?.configured ? '可用' : '未配置'}
                              </Badge>
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={testingCloudProvider === prov.id}
                                loading={testingCloudProvider === prov.id}
                                onClick={() => void handleTestCloudProvider(prov.id)}
                              >
                                {testingCloudProvider === prov.id ? '检测' : '探活'}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-col gap-1.5 pt-0.5 sm:flex-row sm:items-center">
                      <label
                        htmlFor="cloud-video-model-input"
                        className="shrink-0 text-[11px] text-[var(--ef-ink-muted)]"
                      >
                        模型 ID
                      </label>
                      <div className="min-w-0 flex-1">
                        <Input
                          id="cloud-video-model-input"
                          inputSize="sm"
                          mono
                          type="text"
                          value={cloudVideoModel}
                          disabled={!isAdmin}
                          onChange={(e) => setCloudVideoModel(e.target.value)}
                          placeholder="模型 ID"
                        />
                      </div>
                    </div>
                  </div>

                  {cloudProbe && (
                    <div role="status">
                      <Badge
                        variant="neutral"
                        dot={cloudProbe.ok ? 'verified' : 'blocked'}
                        className="max-w-full whitespace-normal"
                      >
                        {cloudProbe.message}
                      </Badge>
                    </div>
                  )}
                </SurfaceCard>
              </section>

              {/* Execution Preferences & Agent Brain */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <SurfaceCard padding="sm" className="space-y-3 text-xs">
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
                      <Button
                        key={opt.id}
                        variant={executionEngine === opt.id ? 'primary' : 'secondary'}
                        size="sm"
                        disabled={!isAdmin}
                        onClick={() => setExecutionEngine(opt.id)}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Field label="图像路由">
                      <Select
                        inputSize="sm"
                        value={imageModePref}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setImageModePref(e.target.value as 'inherit' | ImageEngineMode)
                        }
                      >
                        {IMAGE_MODE_PREFERENCE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="视频路由">
                      <Select
                        inputSize="sm"
                        value={videoModePref}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setVideoModePref(e.target.value as 'inherit' | VideoEngineMode)
                        }
                      >
                        {VIDEO_MODE_PREFERENCE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Field label="生图模型">
                      <Select
                        inputSize="sm"
                        value={defaultImageModel}
                        disabled={!isAdmin}
                        onChange={(e) => setDefaultImageModel(e.target.value)}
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
                      </Select>
                    </Field>
                    <Field label="视频模型">
                      <Select
                        inputSize="sm"
                        value={defaultVideoModel}
                        disabled={!isAdmin}
                        onChange={(e) => setDefaultVideoModel(e.target.value)}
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
                      </Select>
                    </Field>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <Field label="画质">
                      <Select
                        inputSize="sm"
                        value={defaultImageSize}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setDefaultImageSize(e.target.value as '1K' | '2K' | '4K')
                        }
                      >
                        <option value="1K">1K</option>
                        <option value="2K">2K</option>
                        <option value="4K">4K</option>
                      </Select>
                    </Field>
                    <Field label="时长">
                      <Select
                        inputSize="sm"
                        value={defaultVideoDuration}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setDefaultVideoDuration(e.target.value as '5s' | '8s' | '10s')
                        }
                      >
                        <option value="5s">5s</option>
                        <option value="8s">8s</option>
                        <option value="10s">10s</option>
                      </Select>
                    </Field>
                    <Field label="并发">
                      <Input
                        inputSize="sm"
                        mono
                        type="number"
                        min={1}
                        max={6}
                        value={maxConcurrent}
                        disabled={!isAdmin}
                        onChange={(e) => setMaxConcurrent(Number(e.target.value) || 2)}
                      />
                    </Field>
                  </div>
                </SurfaceCard>

                {/* Agent & VLM Card */}
                <SurfaceCard padding="sm" className="space-y-3 text-xs">
                  <div className="flex items-center gap-2 font-display text-xs font-semibold text-[var(--ef-ink)]">
                    <Bot className="h-3.5 w-3.5 text-[var(--ef-ink-secondary)]" />
                    Agent 与 VLM
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Field label="策划 VLM">
                      <Select
                        inputSize="sm"
                        value={defaultVlm}
                        disabled={!isAdmin}
                        onChange={(e) => setDefaultVlm(e.target.value)}
                      >
                        {!VLM_MODEL_OPTIONS.some((m) => m.id === defaultVlm) && defaultVlm && (
                          <option value={defaultVlm}>{defaultVlm}</option>
                        )}
                        {VLM_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="角色预设">
                      <Select
                        inputSize="sm"
                        value={agentPersona}
                        disabled={!isAdmin}
                        onChange={(e) => {
                          const p = e.target.value as AgentPersonaKey;
                          setAgentPersona(p);
                          const preset = AGENT_PERSONA_PRESETS.find((x) => x.key === p);
                          if (preset) setAgentPrompt(preset.systemPrompt);
                        }}
                      >
                        {AGENT_PERSONA_PRESETS.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Field label="推理模型">
                      <Select
                        inputSize="sm"
                        value={agentModel}
                        disabled={!isAdmin}
                        onChange={(e) => setAgentModel(e.target.value)}
                      >
                        {!VLM_MODEL_OPTIONS.some((m) => m.id === agentModel) && agentModel && (
                          <option value={agentModel}>{agentModel}</option>
                        )}
                        {VLM_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="思考深度">
                      <Select
                        inputSize="sm"
                        value={agentThinking}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setAgentThinking(e.target.value as AgentThinkingLevel)
                        }
                      >
                        <option value="LOW">LOW</option>
                        <option value="MEDIUM">MEDIUM</option>
                        <option value="HIGH">HIGH</option>
                      </Select>
                    </Field>
                  </div>

                  <Field label="System Prompt">
                    <Textarea
                      rows={3}
                      value={agentPrompt}
                      disabled={!isAdmin}
                      onChange={(e) => setAgentPrompt(e.target.value)}
                      className="resize-none"
                    />
                  </Field>
                </SurfaceCard>
              </div>

              <SurfaceCard padding="sm" className="text-xs">
                <details>
                  <summary className="cursor-pointer font-medium text-[var(--ef-ink-secondary)]">
                    环境变量 (.env)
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
              </SurfaceCard>
            </>
          )}

          {/* 6. ComfyUI Workflows */}
          {engineDrawerTab === 'workflows' && (
            wfDraft ? (
              <>
                <div className="flex flex-wrap gap-2">
                  {engineConfig.workflows.map((wf) => (
                    <Button
                      key={wf.workflow_key}
                      variant={selectedWfKey === wf.workflow_key ? 'primary' : 'outline'}
                      size="xs"
                      onClick={() => setSelectedWfKey(wf.workflow_key)}
                    >
                      {wf.name}
                    </Button>
                  ))}
                </div>

                <SurfaceCard padding="sm" className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                    <div className="sm:col-span-2">
                      <Field label="基础模型">
                        <Input
                          inputSize="sm"
                          mono
                          type="text"
                          value={wfDraft.default_model}
                          disabled={!isAdmin}
                          onChange={(e) =>
                            setWfDraft({ ...wfDraft, default_model: e.target.value })
                          }
                        />
                      </Field>
                    </div>
                    <Field label="采样器">
                      <Select
                        inputSize="sm"
                        mono
                        value={wfDraft.sampler_name}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setWfDraft({ ...wfDraft, sampler_name: e.target.value })
                        }
                      >
                        {SAMPLER_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Steps">
                        <Input
                          inputSize="sm"
                          mono
                          type="number"
                          value={wfDraft.steps}
                          disabled={!isAdmin}
                          onChange={(e) =>
                            setWfDraft({ ...wfDraft, steps: Number(e.target.value) })
                          }
                        />
                      </Field>
                      <Field label="CFG">
                        <Input
                          inputSize="sm"
                          mono
                          type="number"
                          step="0.5"
                          value={wfDraft.cfg}
                          disabled={!isAdmin}
                          onChange={(e) =>
                            setWfDraft({ ...wfDraft, cfg: Number(e.target.value) })
                          }
                        />
                      </Field>
                    </div>
                  </div>

                  <div>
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
                    <Textarea
                      rows={10}
                      mono
                      value={wfJsonText}
                      disabled={!isAdmin}
                      onChange={(e) => setWfJsonText(e.target.value)}
                      placeholder='{ "3": { "class_type": "KSampler", ... } }'
                    />
                  </div>
                </SurfaceCard>
              </>
            ) : (
              <EmptyState compact icon={Workflow} title="暂无可用 ComfyUI 工作流模板" />
            )
          )}

          {/* 7. External Integrations & OAuth */}
          {engineDrawerTab === 'oauth' && (
            oauthDraft ? (
              <>
                <div className="flex flex-wrap gap-2">
                  {(['github', 'notion', 'shopify', 'custom'] as OAuthProviderId[]).map(
                    (pid) => {
                      const st = oauthStatuses.find((x) => x.provider === pid);
                      const isSelected = selectedOAuthProvider === pid;
                      return (
                        <Button
                          key={pid}
                          variant={isSelected ? 'primary' : 'outline'}
                          size="xs"
                          onClick={() => setSelectedOAuthProvider(pid)}
                        >
                          <span>{OAUTH_META[pid].label}</span>
                          {st?.hasActiveSession && (
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 rounded-full bg-[var(--ef-verified)]"
                            />
                          )}
                        </Button>
                      );
                    }
                  )}
                </div>

                <SurfaceCard padding="sm" className="space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ef-divider)] pb-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-semibold text-[var(--ef-ink)]">
                        {OAUTH_META[selectedOAuthProvider].label}
                      </span>
                      <Badge
                        variant="neutral"
                        mono
                        dot={currentOAuthStatus?.secretConfigured ? 'verified' : 'muted'}
                      >
                        {currentOAuthStatus?.secretConfigured
                          ? `Secret 就绪 · ${currentOAuthStatus.secretEnvVar}`
                          : `待配 ${oauthDraft.secret_env_var}`}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      {currentOAuthStatus?.hasActiveSession ? (
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={!isAdmin}
                          leftIcon={<LogOut className="h-3.5 w-3.5" />}
                          onClick={() => void disconnectOAuth(selectedOAuthProvider)}
                        >
                          断开授权
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="xs"
                          disabled={!isAdmin}
                          leftIcon={<ExternalLink className="h-3.5 w-3.5" />}
                          onClick={() => void handleConnectOAuth(selectedOAuthProvider)}
                        >
                          授权登录
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Client ID">
                      <Input
                        inputSize="sm"
                        mono
                        type="text"
                        value={oauthDraft.client_id}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setOAuthDraft({ ...oauthDraft, client_id: e.target.value })
                        }
                      />
                    </Field>
                    <Field label="Secret 环境变量">
                      <Input
                        inputSize="sm"
                        mono
                        type="text"
                        value={oauthDraft.secret_env_var}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setOAuthDraft({ ...oauthDraft, secret_env_var: e.target.value })
                        }
                      />
                    </Field>
                    <Field label="Scopes">
                      <Input
                        inputSize="sm"
                        mono
                        type="text"
                        value={oauthDraft.scopes}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setOAuthDraft({ ...oauthDraft, scopes: e.target.value })
                        }
                      />
                    </Field>
                    <Field label="同步目标">
                      <Input
                        inputSize="sm"
                        mono
                        type="text"
                        value={oauthDraft.sync_target || ''}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setOAuthDraft({ ...oauthDraft, sync_target: e.target.value })
                        }
                        placeholder="Repo / Page ID / URL"
                      />
                    </Field>
                  </div>

                  {selectedOAuthProvider === 'shopify' && (
                    <Field label="Shopify 域名">
                      <Input
                        inputSize="sm"
                        mono
                        type="text"
                        value={oauthDraft.shop_domain || ''}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setOAuthDraft({ ...oauthDraft, shop_domain: e.target.value })
                        }
                        placeholder="my-store.myshopify.com"
                      />
                    </Field>
                  )}

                  {currentOAuthStatus?.redirectUri && (
                    <div className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3 py-2 font-mono-tabular text-[11px] text-[var(--ef-ink-secondary)]">
                      <span className="min-w-0 truncate">
                        {currentOAuthStatus.redirectUri}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(
                            currentOAuthStatus.redirectUri
                          );
                          setNotice({ type: 'info', text: '已复制回调 URI' });
                        }}
                        className="shrink-0 text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
                        aria-label="复制回调 URI"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  <div className="flex flex-col gap-3 border-t border-[var(--ef-divider)] pt-3 sm:flex-row sm:items-center sm:justify-between">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ef-ink-secondary)]">
                      <input
                        type="checkbox"
                        checked={oauthDraft.auto_sync}
                        disabled={!isAdmin}
                        onChange={(e) =>
                          setOAuthDraft({ ...oauthDraft, auto_sync: e.target.checked })
                        }
                      />
                      渲染后自动同步
                    </label>

                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        inputSize="sm"
                        value={syncSkuId}
                        disabled={!isAdmin || skus.length === 0}
                        onChange={(e) => setSyncSkuId(e.target.value)}
                        className="w-36"
                      >
                        {skus.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.sku_code}
                          </option>
                        ))}
                      </Select>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!isAdmin || syncingOAuth || !syncSkuId}
                        loading={syncingOAuth}
                        leftIcon={<CloudUpload className="h-3.5 w-3.5" />}
                        onClick={async () => {
                          setSyncingOAuth(true);
                          try {
                            await syncOAuthAssets(selectedOAuthProvider, syncSkuId);
                          } finally {
                            setSyncingOAuth(false);
                          }
                        }}
                      >
                        {syncingOAuth ? '同步中...' : '立即同步'}
                      </Button>
                    </div>
                  </div>
                </SurfaceCard>
              </>
            ) : (
              <EmptyState compact icon={KeyRound} title="暂无 OAuth 配置" />
            )
          )}

          {/* 8. MCP & Connectors */}
          {engineDrawerTab === 'connectors' && (
            <>
              <SurfaceCard padding="sm">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-6">
                  <Input
                    inputSize="sm"
                    type="text"
                    value={newConnName}
                    disabled={!isAdmin}
                    onChange={(e) => setNewConnName(e.target.value)}
                    placeholder="名称"
                    className="min-w-0 w-full"
                  />
                  <Select
                    inputSize="sm"
                    value={newConnType}
                    disabled={!isAdmin}
                    onChange={(e) => setNewConnType(e.target.value as ConnectorType)}
                    className="min-w-0 w-full"
                  >
                    <option value="mcp">MCP HTTP</option>
                    <option value="webhook">Webhook</option>
                  </Select>
                  <Input
                    inputSize="sm"
                    mono
                    type="url"
                    value={newConnUrl}
                    disabled={!isAdmin}
                    onChange={(e) => setNewConnUrl(e.target.value)}
                    placeholder="https://..."
                    className="min-w-0 w-full sm:col-span-2"
                  />
                  <Input
                    inputSize="sm"
                    mono
                    type="text"
                    value={newConnAuthEnv}
                    disabled={!isAdmin}
                    onChange={(e) => setNewConnAuthEnv(e.target.value)}
                    placeholder="鉴权 Env"
                    className="min-w-0 w-full"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!isAdmin || !newConnName.trim() || !newConnUrl.trim()}
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => void handleAddConnector()}
                    className="w-full"
                  >
                    接入
                  </Button>
                </div>
              </SurfaceCard>

              {connectors.length === 0 ? (
                <EmptyState compact icon={PlugZap} title="暂未接入连接器" />
              ) : (
                <div className="space-y-2">
                  {connectors.map((conn) => (
                    <SurfaceCard
                      key={conn.id}
                      padding="sm"
                      className="flex flex-col gap-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--ef-ink-muted)]" />
                          <span className="truncate font-semibold text-[var(--ef-ink)]">
                            {conn.name}
                          </span>
                          <Badge variant="outline" mono>
                            {conn.type.toUpperCase()}
                          </Badge>
                          <Badge
                            variant="neutral"
                            dot={
                              conn.status === 'connected'
                                ? 'verified'
                                : conn.status === 'error'
                                  ? 'blocked'
                                  : 'muted'
                            }
                          >
                            {conn.status === 'connected'
                              ? '已连通'
                              : conn.status === 'error'
                                ? '失败'
                                : '待测'}
                          </Badge>
                        </div>
                        <div className="mt-1 truncate font-mono-tabular text-[11px] text-[var(--ef-ink-muted)]">
                          {conn.endpoint_url || conn.provider}
                          {conn.last_message ? ` · ${conn.last_message}` : ''}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={!isAdmin || testingConnId === conn.id}
                          loading={testingConnId === conn.id}
                          onClick={async () => {
                            setTestingConnId(conn.id);
                            try {
                              await testConnector(conn.id);
                            } finally {
                              setTestingConnId(null);
                            }
                          }}
                        >
                          {testingConnId === conn.id ? '测试中' : '测通'}
                        </Button>
                        <button
                          type="button"
                          disabled={!isAdmin}
                          onClick={() =>
                            void updateConnector(conn.id, { enabled: !conn.enabled })
                          }
                          className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] transition-colors disabled:opacity-45 ${
                            conn.enabled
                              ? 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-subtle)] font-medium text-[var(--ef-ink)]'
                              : 'border-[var(--ef-border)] bg-[var(--ef-surface)] text-[var(--ef-ink-muted)]'
                          }`}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{
                              backgroundColor: conn.enabled
                                ? 'var(--ef-verified)'
                                : 'var(--ef-ink-subtle)',
                            }}
                          />
                          {conn.enabled ? '已启用' : '已暂停'}
                        </button>
                        <button
                          type="button"
                          disabled={!isAdmin}
                          onClick={() => void deleteConnector(conn.id)}
                          className="rounded-lg p-1.5 text-[var(--ef-ink-muted)] hover:bg-[var(--ef-surface-subtle)] hover:text-[var(--ef-blocked)] disabled:opacity-40"
                          aria-label="删除连接器"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </SurfaceCard>
                  ))}
                </div>
              )}
            </>
          )}
        </PageShell>
      </div>

      {/* Skill Create / Edit Modal */}
      <ModalShell
        open={Boolean(editingSkill)}
        onClose={() => setEditingSkill(null)}
        title={
          editingSkill === 'new'
            ? '新建技能'
            : editingSkill
              ? `编辑技能 · ${editingSkill.name}`
              : '技能编辑'
        }
        maxWidthClass="max-w-lg"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditingSkill(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!skillName.trim() || !skillInstructions.trim() || savingSkill}
              loading={savingSkill}
              leftIcon={<Save className="h-3.5 w-3.5" />}
              onClick={() => void handleSaveSkillModal()}
            >
              保存
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <Field label="名称" required>
              <Input
                inputSize="sm"
                type="text"
                value={skillName}
                onChange={(e) => setSkillName(e.target.value)}
                placeholder="技能名称"
              />
            </Field>
            <Field label="分类">
              <Select
                inputSize="sm"
                value={skillCat}
                onChange={(e) => setSkillCat(e.target.value as SkillCategory)}
              >
                {SKILL_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="关键词">
              <Input
                inputSize="sm"
                type="text"
                value={skillKeywords}
                onChange={(e) => setSkillKeywords(e.target.value)}
                placeholder="逗号分隔"
              />
            </Field>
          </div>
          <Field label="简介">
            <Input
              inputSize="sm"
              type="text"
              value={skillDesc}
              onChange={(e) => setSkillDesc(e.target.value)}
              placeholder="简短功能说明"
            />
          </Field>
          <Field label="SKILL.md 指令内容" required>
            <Textarea
              rows={5}
              mono
              value={skillInstructions}
              onChange={(e) => setSkillInstructions(e.target.value)}
              placeholder="SKILL.md 指令内容"
            />
          </Field>
        </div>
      </ModalShell>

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
