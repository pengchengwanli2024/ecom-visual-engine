import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Calculator,
  Clapperboard,
  FileCheck2,
  GitBranch,
  Globe,
  Languages,
  Layers,
  Paintbrush,
  Radar,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { RestockSnapshotBasis } from '../api/client';
import { runComplianceAudit } from '../api/creative';
import { useWorkbenchStore, type SmartOpsTab } from '../store/useWorkbenchStore';
import type { AuditMarketplace, ComplianceAuditResult, SkuProject } from '../types/workbench';
import { CommerceOperationsView, type CommerceTab } from './CommerceOperationsView';
import { OpsIntelPanel } from './OpsIntelPanel';
import { AutonomousOpsPanel } from './SmartOps/AutonomousOpsPanel';
import { GlobalCommerceSuitePanel } from './SmartOps/GlobalCommerceSuitePanel';
import {
  Badge,
  Button,
  EmptyState,
  MetricTile,
  PageShell,
  SectionHeader,
  SegmentedTabs,
  Select,
  SurfaceCard,
  type BadgeDot,
  type SegmentedTabItem,
} from './ui';

type ComplianceMarketplace = AuditMarketplace;

interface GrowthSkillCardDef {
  id: string;
  title: string;
  sourceTag: string;
  summary: string;
  highlights: string[];
  icon: React.ComponentType<{ className?: string }>;
  primaryLabel: string;
  secondaryLabel: string;
  copilotPrompt: string;
}

const GROWTH_SKILLS: ReadonlyArray<GrowthSkillCardDef> = [
  {
    id: 'ecom-profit-roi-cfo',
    title: '多平台毛利定价 CFO',
    sourceTag: '利润与 ROI',
    summary: '反推安全定价与盈亏 ACOS 上限',
    highlights: ['4 大平台模板', '盈亏 ACOS', 'CSV/JSON 导出'],
    icon: Calculator,
    primaryLabel: '打开测算',
    secondaryLabel: 'CFO 助手',
    copilotPrompt:
      '/ecom-profit-roi-cfo 请帮我按 Amazon US、Ozon RU、TikTok Shop 三个渠道做单件毛利与盈亏 ACOS 对比，并给出定价分层建议。',
  },
  {
    id: 'ecom-ozon-34-compliance',
    title: 'Amazon / Ozon 合规门禁自检',
    sourceTag: '风控拦截',
    summary: '自动校验比例、宣称证据与文字锁',
    highlights: ['宣称三态拦截', '3:4 比例门禁', '一键跳转精修'],
    icon: ShieldCheck,
    primaryLabel: '运行风控',
    secondaryLabel: '合规助手',
    copilotPrompt:
      '/ecom-ozon-34-compliance 请检查当前工作区 SKU 的上架合规风险，重点排查绝对化宣称、文字串味和平台主图比例规范。',
  },
  {
    id: 'ecom-tiktok-hook-matrix',
    title: 'TikTok 3s 爆款钩子矩阵',
    sourceTag: '短视频',
    summary: '生成 3 组 3s 钩子与复用分镜',
    highlights: ['Hook A/B/C', '9:16 竖屏流', '-60dB 静音守卫'],
    icon: Clapperboard,
    primaryLabel: '视频导演',
    secondaryLabel: '短视频蓝图',
    copilotPrompt:
      '/ecom-tiktok-hook-matrix 为当前商品设计 3 组 TikTok 3 秒痛点钩子脚本与首帧画面指令，强调高完播与强转化。',
  },
  {
    id: 'ecom-de-jp-localization',
    title: 'DE / JP / RU 多语种文案本地化',
    sourceTag: '多语本地化',
    summary: '多层文案翻译与安全区溢出校准',
    highlights: ['画布一键翻译', '溢出预警', '阿语 RTL 镜像'],
    icon: Languages,
    primaryLabel: '图像精修',
    secondaryLabel: '本地化助手',
    copilotPrompt:
      '/ecom-de-jp-localization 请把当前 SKU 的标题和核心卖点本地化为 DE / JP / RU 三个市场版本，并标注安全区字数上限。',
  },
  {
    id: 'ecom-competitor-intel-to-batch',
    title: '竞品定价带拆解转批量生产',
    sourceTag: '选品闭环',
    summary: '提炼竞品痛点与卖点，直转批量生产',
    highlights: ['价位带拆解', '货源/竞品识别', '直转批量任务'],
    icon: Globe,
    primaryLabel: '竞品情报',
    secondaryLabel: '选品助手',
    copilotPrompt:
      '/ecom-competitor-intel-to-batch 请帮我拆解竞品差评痛点、主流定价带和差异化视觉卖点，并给出批量生产排期。',
  },
  {
    id: 'ecom-amazon-aplus-kit',
    title: 'Amazon A+ 全链路出图蓝图',
    sourceTag: '自动化产线',
    summary: '一键装配主图、场景与微距节点流',
    highlights: ['主图+场景+微距', '品牌套件透传', '节点画布执行'],
    icon: GitBranch,
    primaryLabel: '应用蓝图',
    secondaryLabel: '应用市场',
    copilotPrompt:
      '/ecom-amazon-aplus-kit 为当前 SKU 规划 Amazon 主图与 A+ 详情页视觉模块结构，列出每张图的构图与核心卖点。',
  },
];

function verdictMeta(audit: ComplianceAuditResult | null | undefined): {
  label: string;
  dot: BadgeDot;
} {
  if (!audit) return { label: '待扫描', dot: 'muted' };
  if (audit.verdict === 'PASS') return { label: 'PASS', dot: 'verified' };
  if (audit.verdict === 'BLOCKED') return { label: 'BLOCKED', dot: 'blocked' };
  return { label: 'PENDING', dot: 'accent' };
}

function ComplianceRiskRadarCard({
  autoTriggerSignal,
}: {
  autoTriggerSignal: number;
}) {
  const {
    skus,
    tasks,
    setSelectedSkuId,
    setWorkspaceSubTab,
    setActiveView,
    openStudioForTask,
    openCanvasForSku,
    setNewSkuModalOpen,
    fetchState,
    setNotice,
  } = useWorkbenchStore();

  const [marketplace, setMarketplace] = useState<ComplianceMarketplace>('auto');
  const [auditMap, setAuditMap] = useState<Record<string, ComplianceAuditResult>>({});
  const [scanningAll, setScanningAll] = useState(false);
  const [scanningSkuId, setScanningSkuId] = useState<string | null>(null);

  const mergedAudits = useMemo(() => {
    const next: Record<string, ComplianceAuditResult | undefined> = {};
    for (const sku of skus) {
      next[sku.id] = auditMap[sku.id] ?? sku.compliance_audit ?? undefined;
    }
    return next;
  }, [auditMap, skus]);

  const stats = useMemo(() => {
    let pass = 0;
    let pending = 0;
    let blocked = 0;
    let audited = 0;
    for (const sku of skus) {
      const audit = mergedAudits[sku.id];
      if (!audit) {
        pending += 1;
        continue;
      }
      audited += 1;
      if (audit.verdict === 'PASS') pass += 1;
      else if (audit.verdict === 'BLOCKED') blocked += 1;
      else pending += 1;
    }
    return { total: skus.length, audited, pass, pending, blocked };
  }, [mergedAudits, skus]);

  const runSingleAudit = async (sku: SkuProject) => {
    setScanningSkuId(sku.id);
    try {
      const res = await runComplianceAudit(sku.id, {
        marketplace,
        target_lang: sku.target_lang || 'en',
      });
      setAuditMap((prev) => ({ ...prev, [sku.id]: res }));
      setNotice({
        type: res.verdict === 'BLOCKED' ? 'error' : 'info',
        text: `${sku.sku_code} 合规体检：${res.verdict}（通过 ${res.claim_counts.verified} · 待核 ${res.claim_counts.pending} · 拦截 ${res.claim_counts.blocked}）`,
      });
      void fetchState();
    } catch (reason) {
      setNotice({
        type: 'error',
        text: reason instanceof Error ? reason.message : '合规体检失败',
      });
    } finally {
      setScanningSkuId(null);
    }
  };

  const runWorkspaceAudit = async () => {
    if (!skus.length || scanningAll) return;
    setScanningAll(true);
    let passCount = 0;
    let blockedCount = 0;
    let failedCount = 0;
    const targets = skus.slice(0, 20);
    try {
      for (const sku of targets) {
        try {
          const res = await runComplianceAudit(sku.id, {
            marketplace,
            target_lang: sku.target_lang || 'en',
          });
          setAuditMap((prev) => ({ ...prev, [sku.id]: res }));
          if (res.verdict === 'PASS') passCount += 1;
          else if (res.verdict === 'BLOCKED') blockedCount += 1;
        } catch {
          failedCount += 1;
        }
      }
      setNotice({
        type: blockedCount > 0 || failedCount > 0 ? 'error' : 'info',
        text: `合规风控扫描完成：共 ${targets.length} 个 SKU（PASS ${passCount} · BLOCKED ${blockedCount}${
          failedCount > 0 ? ` · 失败 ${failedCount}` : ''
        }）`,
      });
      void fetchState();
    } finally {
      setScanningAll(false);
    }
  };

  useEffect(() => {
    if (autoTriggerSignal > 0 && skus.length > 0) {
      void runWorkspaceAudit();
    }
  }, [autoTriggerSignal]);

  const jumpToWorkspace = (skuId: string) => {
    setSelectedSkuId(skuId);
    setWorkspaceSubTab('batch');
    setActiveView('batch');
  };

  const jumpToStudio = (skuId: string) => {
    const skuTask =
      tasks.find((t) => t.sku_id === skuId && Boolean(t.output_url)) ??
      tasks.find((t) => t.sku_id === skuId);
    if (skuTask) {
      openStudioForTask(skuTask.id);
    } else {
      openCanvasForSku(skuId);
    }
  };

  return (
    <SurfaceCard as="section" data-testid="smartops-compliance-radar">
      <SectionHeader
        title="跨境平台合规风控雷达"
        icon={ShieldAlert}
        meta={
          <span className="font-mono-tabular">
            已扫描 {stats.audited}/{stats.total}
          </span>
        }
        actions={
          <>
            <Select
              inputSize="sm"
              aria-label="合规风控目标平台"
              value={marketplace}
              onChange={(event) => setMarketplace(event.target.value as ComplianceMarketplace)}
              className="w-36"
            >
              <option value="auto">自动平台</option>
              <option value="amazon">Amazon</option>
              <option value="tiktok">TikTok</option>
              <option value="ozon">Ozon 3:4</option>
              <option value="mercadolibre">美客多 (ML)</option>
              <option value="independent">独立站</option>
            </Select>
            <Button
              variant="primary"
              size="sm"
              data-testid="smartops-run-compliance-all"
              loading={scanningAll}
              disabled={!skus.length || scanningAll}
              leftIcon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void runWorkspaceAudit()}
            >
              {scanningAll ? '扫描中…' : '全量扫描'}
            </Button>
          </>
        }
      />

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricTile
          label="合规放行 PASS"
          dot="verified"
          value={<span data-testid="smartops-compliance-pass">{stats.pass}</span>}
          className="bg-[var(--ef-surface-subtle)] shadow-none"
        />
        <MetricTile
          label="待核验 PENDING"
          dot="accent"
          value={<span data-testid="smartops-compliance-pending">{stats.pending}</span>}
          className="bg-[var(--ef-surface-subtle)] shadow-none"
        />
        <MetricTile
          label="风险拦截 BLOCKED"
          dot="blocked"
          value={<span data-testid="smartops-compliance-blocked">{stats.blocked}</span>}
          valueClassName={stats.blocked > 0 ? 'text-[var(--ef-blocked)]' : ''}
          className="bg-[var(--ef-surface-subtle)] shadow-none"
        />
        <MetricTile
          label="扫描覆盖率"
          dot="muted"
          value={
            stats.total > 0 ? `${Math.round((stats.audited / stats.total) * 100)}%` : '—'
          }
          className="bg-[var(--ef-surface-subtle)] shadow-none"
        />
      </div>

      {skus.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            compact
            icon={ShieldCheck}
            title="暂无 SKU"
            actions={
              <Button variant="primary" size="sm" onClick={() => setNewSkuModalOpen(true)}>
                新建 SKU
              </Button>
            }
          />
        </div>
      ) : (
        <div className="mt-4 space-y-2">
          {skus.slice(0, 8).map((sku) => {
            const audit = mergedAudits[sku.id];
            const meta = verdictMeta(audit);
            const firstRisk = audit?.checks.find((c) => c.severity !== 'pass');
            const isBlockedOrWarn = audit?.verdict === 'BLOCKED' || audit?.verdict === 'WARN';
            return (
              <div
                key={sku.id}
                data-testid={`smartops-compliance-row-${sku.id}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular text-xs font-semibold text-[var(--ef-ink)]">
                      {sku.sku_code}
                    </span>
                    <span className="truncate text-xs text-[var(--ef-ink-secondary)]">
                      {sku.product_name}
                    </span>
                    <Badge variant="outline" mono className="text-[10px]">
                      {(sku.target_lang || 'en').toUpperCase()}
                    </Badge>
                    <Badge
                      data-testid={`smartops-compliance-verdict-${sku.id}`}
                      dot={meta.dot}
                      mono
                      className="text-[10px]"
                    >
                      {meta.label}
                    </Badge>
                  </div>
                  {audit && (
                    <p className="mt-1 truncate text-[11px] text-[var(--ef-ink-muted)]">
                      已验真 {audit.claim_counts.verified} · 待核 {audit.claim_counts.pending} · 拦截{' '}
                      {audit.claim_counts.blocked}
                      {firstRisk ? ` · ${firstRisk.title}` : ''}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="xs"
                    data-testid={`smartops-audit-sku-${sku.id}`}
                    loading={scanningSkuId === sku.id}
                    disabled={scanningAll || scanningSkuId !== null}
                    onClick={() => void runSingleAudit(sku)}
                  >
                    体检
                  </Button>
                  <Button
                    variant={isBlockedOrWarn ? 'primary' : 'outline'}
                    size="xs"
                    data-testid={`smartops-fix-workspace-${sku.id}`}
                    leftIcon={<Layers className="h-3 w-3" aria-hidden="true" />}
                    onClick={() => jumpToWorkspace(sku.id)}
                  >
                    批量任务
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    data-testid={`smartops-fix-studio-${sku.id}`}
                    leftIcon={<Paintbrush className="h-3 w-3" aria-hidden="true" />}
                    onClick={() => jumpToStudio(sku.id)}
                  >
                    精修
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SurfaceCard>
  );
}

export function SmartOpsView() {
  const {
    smartOpsTab,
    setSmartOpsTab,
    commerceReleaseTarget,
    currentWorkspaceId,
    skus,
    tasks,
    selectedSkuId,
    setActiveView,
    setAssetHubTab,
    openStudioForTask,
    openVideoDirector,
    openCanvasForSku,
    applyWorkflowBlueprint,
    openCopilot,
    setNewSkuModalOpen,
    setNotice,
  } = useWorkbenchStore();

  const [restockBasis, setRestockBasis] = useState<RestockSnapshotBasis | undefined>(undefined);
  const [releaseInitialTab, setReleaseInitialTab] = useState<CommerceTab | undefined>(undefined);
  const [autoAuditSignal, setAutoAuditSignal] = useState(0);
  const [launchingSkillId, setLaunchingSkillId] = useState<string | null>(null);

  const activeSku = useMemo(
    () => skus.find((s) => s.id === selectedSkuId) ?? skus[0] ?? null,
    [selectedSkuId, skus]
  );

  // Auto-activate release tab when a release approval target is focused for the active workspace
  useEffect(() => {
    if (commerceReleaseTarget && commerceReleaseTarget.workspaceId === currentWorkspaceId) {
      setSmartOpsTab('release');
    }
  }, [commerceReleaseTarget, currentWorkspaceId, setSmartOpsTab]);

  const tabItems: ReadonlyArray<SegmentedTabItem<SmartOpsTab>> = [
    {
      id: 'autonomous',
      label: '自主托管',
      icon: Radar,
      testId: 'smartops-tab-autonomous',
    },
    {
      id: 'global-suite',
      label: '全球履约',
      icon: Globe,
      testId: 'smartops-tab-global-suite',
    },
    { id: 'ops', label: '运营风控', icon: Activity, testId: 'smartops-tab-ops' },
    { id: 'economics', label: '经营测算', icon: Calculator, testId: 'smartops-tab-economics' },
    {
      id: 'release',
      label: '上架发布',
      icon: FileCheck2,
      dot:
        commerceReleaseTarget?.workspaceId === currentWorkspaceId ? 'accent' : undefined,
      testId: 'smartops-tab-release',
    },
    {
      id: 'growth-skills',
      label: '增长技能',
      icon: Sparkles,
      count: GROWTH_SKILLS.length,
      testId: 'smartops-tab-growth-skills',
    },
  ];

  const handleLaunchGrowthSkillPrimary = async (skill: GrowthSkillCardDef) => {
    if (skill.id === 'ecom-profit-roi-cfo') {
      setSmartOpsTab('economics');
      return;
    }
    if (skill.id === 'ecom-ozon-34-compliance') {
      setSmartOpsTab('ops');
      setAutoAuditSignal((n) => n + 1);
      return;
    }
    if (skill.id === 'ecom-tiktok-hook-matrix') {
      openVideoDirector('script', activeSku?.id ?? null);
      return;
    }
    if (skill.id === 'ecom-de-jp-localization') {
      const targetTask =
        tasks.find((t) => t.sku_id === activeSku?.id && Boolean(t.output_url)) ??
        tasks.find((t) => Boolean(t.output_url)) ??
        tasks[0];
      if (targetTask) {
        openStudioForTask(targetTask.id);
      } else {
        setActiveView('studio');
      }
      return;
    }
    if (skill.id === 'ecom-competitor-intel-to-batch') {
      setAssetHubTab('research');
      setActiveView('research');
      return;
    }
    if (skill.id === 'ecom-amazon-aplus-kit') {
      if (!activeSku) {
        setNewSkuModalOpen(true);
        setNotice({ type: 'info', text: '请先新建一个 SKU，再一键装配 Amazon 出图蓝图' });
        return;
      }
      setLaunchingSkillId(skill.id);
      try {
        await applyWorkflowBlueprint(activeSku.id, 'bp_amazon_fast', 'replace', false);
        openCanvasForSku(activeSku.id);
      } finally {
        setLaunchingSkillId(null);
      }
    }
  };

  const handleLaunchGrowthSkillSecondary = async (skill: GrowthSkillCardDef) => {
    if (skill.id === 'ecom-tiktok-hook-matrix') {
      if (!activeSku) {
        setActiveView('workflow');
        return;
      }
      setLaunchingSkillId(`${skill.id}:sec`);
      try {
        await applyWorkflowBlueprint(activeSku.id, 'bp_tiktok_video', 'replace', false);
        openCanvasForSku(activeSku.id);
      } finally {
        setLaunchingSkillId(null);
      }
      return;
    }
    if (skill.id === 'ecom-amazon-aplus-kit') {
      setActiveView('marketplace');
      return;
    }
    openCopilot({ prompt: skill.copilotPrompt });
  };

  return (
    <PageShell
      compact
      headerVariant="glass"
      ariaLabel="智能运营"
      tabs={
        <SegmentedTabs
          items={tabItems}
          value={smartOpsTab}
          onChange={setSmartOpsTab}
          ariaLabel="智能运营子模块"
          size="sm"
          variant="pill"
          className="max-w-[calc(100vw-2rem)] sm:max-w-full"
        />
      }
      actions={
        <Button
          variant="primary"
          size="sm"
          pill
          leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() =>
            openCopilot({
              prompt:
                '基于当前智能运营面板，帮我梳理跨境利润测算、待核验合规项与优先上架动作。',
            })
          }
        >
          AI 运营顾问
        </Button>
      }
    >
      {smartOpsTab === 'autonomous' && <AutonomousOpsPanel />}

      {smartOpsTab === 'global-suite' && <GlobalCommerceSuitePanel />}

      {smartOpsTab === 'ops' && (
        <div className="space-y-6" data-testid="smartops-panel-ops">
          <ComplianceRiskRadarCard autoTriggerSignal={autoAuditSignal} />
          <OpsIntelPanel key={currentWorkspaceId ?? 'ops'} embedded />
        </div>
      )}

      {smartOpsTab === 'economics' && (
        <div data-testid="smartops-panel-economics">
          <CommerceOperationsView
            key={`econ-${currentWorkspaceId ?? 'default'}`}
            embedded
            mode="economics"
            initialRestockBasis={restockBasis}
            onClearRestockBasis={() => setRestockBasis(undefined)}
            onJumpToOverview={() => {
              setReleaseInitialTab('overview');
              setSmartOpsTab('release');
            }}
          />
        </div>
      )}

      {smartOpsTab === 'release' && (
        <div data-testid="smartops-panel-release">
          <CommerceOperationsView
            key={`rel-${currentWorkspaceId ?? 'default'}`}
            embedded
            mode="release"
            initialSubTab={releaseInitialTab}
            onRestockFromOverview={(basis) => {
              setRestockBasis(basis);
              setSmartOpsTab('economics');
            }}
          />
        </div>
      )}

      {smartOpsTab === 'growth-skills' && (
        <div className="space-y-4" data-testid="smartops-panel-growth-skills">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-tabular text-xs text-[var(--ef-ink-muted)]">
              {GROWTH_SKILLS.length} 项增长技能
            </span>
            <Button
              variant="outline"
              size="xs"
              rightIcon={<ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => setActiveView('marketplace')}
            >
              应用市场
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {GROWTH_SKILLS.map((skill) => {
              const Icon = skill.icon;
              return (
                <SurfaceCard
                  key={skill.id}
                  variant="interactive"
                  data-testid={`smartops-skill-${skill.id}`}
                  className="flex flex-col justify-between gap-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] text-[var(--ef-ink)]">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </div>
                      <Badge variant="neutral" className="text-[10px]">
                        {skill.sourceTag}
                      </Badge>
                    </div>
                    <h3 className="mt-3 text-sm font-semibold text-[var(--ef-ink)]">
                      {skill.title}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--ef-ink-muted)]">
                      {skill.summary}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {skill.highlights.map((item) => (
                        <Badge key={item} variant="outline" className="text-[10px]">
                          {item}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ef-border)] pt-3">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={launchingSkillId === skill.id}
                      data-testid={`smartops-skill-launch-${skill.id}`}
                      onClick={() => void handleLaunchGrowthSkillPrimary(skill)}
                    >
                      {skill.primaryLabel}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      loading={launchingSkillId === `${skill.id}:sec`}
                      data-testid={`smartops-skill-secondary-${skill.id}`}
                      onClick={() => void handleLaunchGrowthSkillSecondary(skill)}
                    >
                      {skill.secondaryLabel}
                    </Button>
                  </div>
                </SurfaceCard>
              );
            })}
          </div>
        </div>
      )}
    </PageShell>
  );
}
