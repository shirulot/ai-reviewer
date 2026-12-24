/**
 * AI 时代高抽象层「3 分钟决策简报台」（DecisionBriefingPanel）
 * 核心范式：不让人去一行行翻 Diff，也不抽盲盒，而是把成百上千行代码上抽成 4 个高杠杆决策平面：
 * 1. 行为与流程变化图（改前 -> 改后 + 可视化步骤流 + 顺手夹带雷达）
 * 2. AI 悄悄拍板的决策卡（3~8 张卡片逐卡拍板：同意方案 / 改方案入修改池 / 按需滑出证据代码）
 * 3. 红蓝对抗实证硬伤（只看真会出线上故障的问题，消灭风格废话与误报）
 * 4. 对外接缝契约 + 人话行为场景验收清单（补齐漏掉的边界条件）
 * 审完决策卡且确认无硬伤 -> 一键「整批放行全部文件」，无需逐文件点认可！
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ClipboardList,
  Edit3,
  FileCode2,
  FilePlus2,
  FileText,
  Forward,
  GitBranch,
  GitCompareArrows,
  Link2,
  Loader2,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StopCircle,
  Swords,
} from 'lucide-react';
import type {
  AIDecisionItem,
  BehaviorFlowStep,
  ContractSeamItem,
  LLMProviderConfig,
  LocalCliToolId,
  LocalCliToolStatus,
  ReviewFinding,
  ReviewOverviewPayload,
} from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';
import {
  BriefingSectionFrame,
  BriefingSectionNav,
  type BriefingNavItem,
  type BriefingSectionId,
  type BriefingViewMode,
} from './BriefingSectionFrame';
import { ReportHandoffModal } from './ReportHandoffModal';

interface DecisionBriefingPanelProps {
  overview: ReviewOverviewPayload;
  activePriorityFindings: ReviewFinding[];
}

function shortCliName(id: LocalCliToolId): string {
  switch (id) {
    case 'agy':
      return 'agy';
    case 'codex':
      return 'Codex';
    case 'dsh':
      return 'dsh';
    case 'claude':
      return 'Claude';
  }
}

function seamTypeLabel(t: ContractSeamItem['seamType']): string {
  switch (t) {
    case 'api':
      return 'API 接口';
    case 'model_dto':
      return '数据模型';
    case 'ui_props':
      return '组件契约';
    case 'route_event':
      return '路由/埋点';
    case 'storage_config':
      return '存储/配置';
    case 'permission':
      return '权限/安全';
  }
}

function flowStepColors(kind: BehaviorFlowStep['kind']): {
  bg: string;
  border: string;
  text: string;
} {
  switch (kind) {
    case 'entry':
      return {
        bg: 'var(--domain-fe-bg)',
        border: 'var(--domain-fe-border)',
        text: 'var(--domain-fe)',
      };
    case 'branch':
      return {
        bg: 'var(--status-warn-bg)',
        border: 'var(--status-warn-border)',
        text: 'var(--status-warn)',
      };
    case 'fallback':
      return {
        bg: 'var(--status-danger-bg)',
        border: 'var(--status-danger-border)',
        text: 'var(--status-danger)',
      };
    case 'io':
      return {
        bg: 'var(--domain-contract-bg)',
        border: 'var(--domain-contract-border)',
        text: 'var(--domain-contract)',
      };
    default:
      return {
        bg: 'var(--surface-inset)',
        border: 'var(--border-default)',
        text: 'var(--text-primary)',
      };
  }
}

export function DecisionBriefingPanel({
  overview,
  activePriorityFindings,
}: DecisionBriefingPanelProps) {
  const applyLoadedOverviewExternally = useReviewStore((s) => s.applyLoadedOverviewExternally);
  const updateDecisionChoice = useReviewStore((s) => s.updateDecisionChoice);
  const updateAssumptionDecision = useReviewStore((s) => s.updateAssumptionDecision);
  const approveAllFilesInRound = useReviewStore((s) => s.approveAllFilesInRound);
  const updateFindingStatus = useReviewStore((s) => s.updateFindingStatus);
  const addReworkItem = useReviewStore((s) => s.addReworkItem);
  const openEvidenceDrawer = useReviewStore((s) => s.openEvidenceDrawer);
  const setSemanticModalOpen = useReviewStore((s) => s.setSemanticModalOpen);
  const setReworkDrawerOpen = useReviewStore((s) => s.setReworkDrawerOpen);
  const setActiveView = useReviewStore((s) => s.setActiveView);
  const openRequirementModal = useReviewStore((s) => s.openRequirementModal);
  const selectRequirementDoc = useReviewStore((s) => s.selectRequirementDoc);
  const showToast = useReviewStore((s) => s.showToast);

  const [cliTools, setCliTools] = useState<LocalCliToolStatus[]>([]);
  const [providers, setProviders] = useState<LLMProviderConfig[]>([]);
  const [singleTarget, setSingleTarget] = useState<string>('cli:agy');
  const [redTool, setRedTool] = useState<LocalCliToolId>('codex');
  const [blueTool, setBlueTool] = useState<LocalCliToolId>('agy');

  const [runningMode, setRunningMode] = useState<'single' | 'adversarial' | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  // 每张 AI 决策卡的「改方案」展开与草稿
  const [editingDecisionId, setEditingDecisionId] = useState<string | null>(null);
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, string>>({});
  const [customScenarioDraft, setCustomScenarioDraft] = useState('');
  // 分块导航：默认单块聚焦（不粘连），也可一键切换全部展开（带独立块容器与大间距）
  const [activeSection, setActiveSection] = useState<BriefingSectionId>('behavior');
  const [viewMode, setViewMode] = useState<BriefingViewMode>('tabbed');
  const [decisionFilter, setDecisionFilter] = useState<'all' | 'pending' | 'resolved'>('all');
  const [handoffOpen, setHandoffOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getDesktopBridge().listLocalCliTools(),
      getDesktopBridge().listLlmProviders(),
    ]).then(([tools, provs]) => {
      if (cancelled) return;
      setCliTools(tools);
      setProviders(provs);

      const installedPrimary = tools.filter((t) => t.group !== 'other' && t.installed);
      const firstCli =
        installedPrimary.find((t) => t.id === 'agy') ??
        installedPrimary.find((t) => t.id === 'codex') ??
        installedPrimary[0] ??
        tools.find((t) => t.installed);
      if (firstCli) {
        setSingleTarget(`cli:${firstCli.id}`);
      } else {
        const firstProv = provs.find((p) => p.hasApiKeyConfigured) ?? provs[0];
        if (firstProv) setSingleTarget(`llm:${firstProv.id}`);
      }

      // 红蓝对抗默认配对：Codex 攻 × agy 核验（自动适配本机已安装工具）
      const codexOk = tools.some((t) => t.id === 'codex' && t.installed);
      const agyOk = tools.some((t) => t.id === 'agy' && t.installed);
      const dshOk = tools.some((t) => t.id === 'dsh' && t.installed);
      if (codexOk && agyOk) {
        setRedTool('codex');
        setBlueTool('agy');
      } else if (installedPrimary.length >= 2) {
        setRedTool(installedPrimary[0].id);
        setBlueTool(installedPrimary[1].id);
      } else if (dshOk) {
        setRedTool('dsh');
        setBlueTool(firstCli?.id ?? 'dsh');
      } else if (firstCli) {
        setRedTool(firstCli.id);
        setBlueTool(firstCli.id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const primaryCliTools = useMemo(() => cliTools.filter((t) => t.group !== 'other'), [cliTools]);
  const otherCliTools = useMemo(() => cliTools.filter((t) => t.group === 'other'), [cliTools]);
  const primaryProviders = useMemo(
    () =>
      providers.filter(
        (p) => (p.group ?? (p.kind === 'anthropic' ? 'other' : 'primary')) !== 'other',
      ),
    [providers],
  );
  const otherProviders = useMemo(
    () =>
      providers.filter(
        (p) => (p.group ?? (p.kind === 'anthropic' ? 'other' : 'primary')) === 'other',
      ),
    [providers],
  );

  const freshReport =
    overview.semanticReport &&
    overview.semanticReport.staleStatus === 'fresh' &&
    overview.semanticReport.roundId === overview.activeRound.id
      ? overview.semanticReport
      : null;

  const payload = freshReport?.payload ?? null;
  const behaviorChanges = payload?.behaviorChanges ?? [];
  const decisions = payload?.decisions ?? [];
  const contractSeams = payload?.contractSeams ?? [];
  const scenarioProofs = payload?.scenarioProofs ?? [];
  const scopeCreep = payload?.scopeCreep ?? [];
  const assumptions = payload?.assumptions ?? [];
  const adversarialMeta = payload?.adversarialMeta;

  const pendingDecisionsCount = decisions.filter((d) => d.decision === 'pending').length;
  const pendingAssumptionsCount = assumptions.filter((a) => a.decision === 'pending').length;
  const totalDecisionsCount = decisions.length + assumptions.length;
  const totalPendingDecisions = pendingDecisionsCount + pendingAssumptionsCount;
  const totalSeamsCount = contractSeams.length + overview.impactGraph.contractChanges.length;
  const missingEdgesCount = scenarioProofs.filter((s) => s.status === 'missing_edge').length;
  const breakingSeamsCount =
    contractSeams.filter((s) => s.breakingRisk === 'breaking').length +
    overview.impactGraph.contractChanges.filter((c) => c.severity === 'breaking_candidate').length;
  const poolCount = overview.stats.reworkOpenCount;

  // 新报告加载或切会话时，自动选中首个有内容的分块（优先从 01 行为变化开始）
  useEffect(() => {
    if (!freshReport) return;
    if (behaviorChanges.length > 0) setActiveSection('behavior');
    else if (scopeCreep.length > 0) setActiveSection('scope');
    else if (totalDecisionsCount > 0) setActiveSection('decisions');
    else if (activePriorityFindings.length > 0) setActiveSection('findings');
    else setActiveSection('seams_scenarios');
  }, [freshReport?.id]);

  const sectionNavItems: BriefingNavItem[] = useMemo(
    () => [
      {
        id: 'behavior',
        step: '01',
        label: '行为与流程',
        countText: `${behaviorChanges.length}`,
        tone: behaviorChanges.some((b) => b.impactLevel === 'high') ? 'info' : 'neutral',
        icon: <GitBranch size={12} style={{ color: 'var(--domain-fe)' }} />,
      },
      {
        id: 'scope',
        step: '02',
        label: '顺手夹带',
        countText: scopeCreep.length > 0 ? `${scopeCreep.length}` : '0',
        tone: scopeCreep.length > 0 ? 'warn' : 'ok',
        icon: (
          <AlertTriangle
            size={12}
            style={{ color: scopeCreep.length > 0 ? 'var(--status-warn)' : 'var(--status-ok)' }}
          />
        ),
      },
      {
        id: 'decisions',
        step: '03',
        label: 'AI 决策拍板',
        countText:
          totalDecisionsCount === 0
            ? '0'
            : totalPendingDecisions > 0
              ? `待拍 ${totalPendingDecisions}`
              : `已定 ${totalDecisionsCount}`,
        tone:
          totalDecisionsCount === 0
            ? 'neutral'
            : totalPendingDecisions > 0
              ? 'warn'
              : 'ok',
        icon: <Sparkles size={12} style={{ color: 'var(--accent-primary)' }} />,
      },
      {
        id: 'findings',
        step: '04',
        label: '实证硬伤',
        countText: `${activePriorityFindings.length}`,
        tone: activePriorityFindings.length > 0 ? 'danger' : 'ok',
        icon: (
          <AlertOctagon
            size={12}
            style={{
              color:
                activePriorityFindings.length > 0 ? 'var(--status-danger)' : 'var(--status-ok)',
            }}
          />
        ),
      },
      {
        id: 'seams_scenarios',
        step: '05',
        label: '契约与场景',
        countText:
          missingEdgesCount > 0
            ? `漏 ${missingEdgesCount}`
            : `${totalSeamsCount + scenarioProofs.length}`,
        tone:
          breakingSeamsCount > 0 || missingEdgesCount > 0
            ? 'danger'
            : totalSeamsCount + scenarioProofs.length > 0
              ? 'info'
              : 'neutral',
        icon: <Link2 size={12} style={{ color: 'var(--domain-contract)' }} />,
      },
    ],
    [
      behaviorChanges,
      scopeCreep.length,
      totalDecisionsCount,
      totalPendingDecisions,
      activePriorityFindings.length,
      missingEdgesCount,
      breakingSeamsCount,
      totalSeamsCount,
      scenarioProofs.length,
    ],
  );

  const filteredDecisions = useMemo(() => {
    if (decisionFilter === 'pending') return decisions.filter((d) => d.decision === 'pending');
    if (decisionFilter === 'resolved') return decisions.filter((d) => d.decision !== 'pending');
    return decisions;
  }, [decisions, decisionFilter]);

  const filteredAssumptions = useMemo(() => {
    if (decisionFilter === 'pending') return assumptions.filter((a) => a.decision === 'pending');
    if (decisionFilter === 'resolved') return assumptions.filter((a) => a.decision !== 'pending');
    return assumptions;
  }, [assumptions, decisionFilter]);

  const handleSelectSection = (id: BriefingSectionId) => {
    setActiveSection(id);
    if (viewMode === 'all') {
      const el = document.getElementById(`briefing-section-${id}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const showSection = (id: BriefingSectionId) => viewMode === 'all' || activeSection === id;

  const openPoolItems = useMemo(
    () => overview.reworkItems.filter((i) => i.status !== 'resolved'),
    [overview.reworkItems],
  );

  const isTextInPool = (filePath: string | undefined, keyText: string) =>
    openPoolItems.some(
      (i) => (filePath ? i.filePath === filePath : true) && i.instruction.includes(keyText),
    );

  const handleRunSingleBriefing = async () => {
    if (runningMode) return;
    setRunningMode('single');
    setRunError(null);
    try {
      if (singleTarget.startsWith('cli:')) {
        const toolId = singleTarget.slice(4) as LocalCliToolId;
        const res = await getDesktopBridge().executeLocalCliSemanticAnalysis({
          sessionId: overview.session.id,
          roundId: overview.activeRound.id,
          toolId,
          userConfirmedPrivacy: true,
          enableRedaction: false,
        });
        applyLoadedOverviewExternally(res.overview);
        showToast('success', `${shortCliName(toolId)} 已生成 3 分钟决策简报`);
      } else if (singleTarget.startsWith('llm:')) {
        const providerId = singleTarget.slice(4);
        const res = await getDesktopBridge().executeLlmSemanticAnalysis({
          sessionId: overview.session.id,
          roundId: overview.activeRound.id,
          providerId,
          userConfirmedPrivacy: true,
          enableRedaction: false,
        });
        applyLoadedOverviewExternally(res.overview);
        showToast('success', '已生成 3 分钟决策简报');
      }
    } catch (err) {
      setRunError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningMode(null);
    }
  };

  const handleRunAdversarial = async () => {
    if (runningMode) return;
    setRunningMode('adversarial');
    setRunError(null);
    try {
      const res = await getDesktopBridge().executeAdversarialCliReview({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        redToolId: redTool,
        blueToolId: blueTool,
      });
      applyLoadedOverviewExternally(res.overview);
      const meta = res.report.payload.adversarialMeta;
      showToast(
        'success',
        meta
          ? `红蓝对抗完成：红方 ${meta.redProposedFindings} 项 → 过滤 ${meta.blueDismissedNoise} 项噪音 → 实证 ${meta.confirmedHardBugs} 项硬伤`
          : '红蓝对抗深度审查完成',
      );
    } catch (err) {
      setRunError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningMode(null);
    }
  };

  const handleCancelRunning = async () => {
    await getDesktopBridge().cancelLlmAnalysis(overview.session.id);
    setRunningMode(null);
  };

  const handleOverrideDecisionSubmit = async (item: AIDecisionItem) => {
    if (!freshReport) return;
    const note = (overrideDrafts[item.id] ?? '').trim();
    await updateDecisionChoice({
      reportId: freshReport.id,
      decisionId: item.id,
      decision: 'override_requested',
      overrideNote: note || undefined,
      addToFixPool: true,
    });
    setEditingDecisionId(null);
  };

  const handleAddCustomScenario = async () => {
    const text = customScenarioDraft.trim();
    if (!text) return;
    await addReworkItem({
      blockId: null,
      filePath: overview.filesMeta[0]?.path ?? null,
      reasonCategory: 'requirement_gap',
      instruction: `【补充业务边界场景】请核查并确保覆盖以下场景，必要时补充代码防护与单测：${text}`,
    });
    setCustomScenarioDraft('');
  };

  const renderSingleTargetOptions = () => (
    <>
      <optgroup label="本机官方 AI" style={{ backgroundColor: 'var(--surface-panel)' }}>
        {primaryCliTools.map((t) => (
          <option
            key={`cli:${t.id}`}
            value={`cli:${t.id}`}
            style={{ backgroundColor: 'var(--surface-panel)' }}
          >
            {shortCliName(t.id)}
            {!t.installed ? ' (未装)' : ''}
          </option>
        ))}
      </optgroup>
      <optgroup label="直连 API Key" style={{ backgroundColor: 'var(--surface-panel)' }}>
        {primaryProviders.map((p) => (
          <option
            key={`llm:${p.id}`}
            value={`llm:${p.id}`}
            style={{ backgroundColor: 'var(--surface-panel)' }}
          >
            {p.displayName.split(' ')[0]} · {p.model}
            {!p.hasApiKeyConfigured && !/localhost|127\.0\.0\.1/.test(p.baseUrl)
              ? ' (未配Key)'
              : ''}
          </option>
        ))}
      </optgroup>
      {(otherCliTools.length > 0 || otherProviders.length > 0) && (
        <optgroup label="其他（Claude）" style={{ backgroundColor: 'var(--surface-panel)' }}>
          {otherCliTools.map((t) => (
            <option
              key={`cli:${t.id}`}
              value={`cli:${t.id}`}
              style={{ backgroundColor: 'var(--surface-panel)' }}
            >
              {shortCliName(t.id)} CLI{!t.installed ? ' (未装)' : ''}
            </option>
          ))}
          {otherProviders.map((p) => (
            <option
              key={`llm:${p.id}`}
              value={`llm:${p.id}`}
              style={{ backgroundColor: 'var(--surface-panel)' }}
            >
              {p.displayName.split(' ')[0]} API{!p.hasApiKeyConfigured ? ' (未配Key)' : ''}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  const renderCliOnlyOptions = () => (
    <>
      <optgroup label="常用本机 AI" style={{ backgroundColor: 'var(--surface-panel)' }}>
        {primaryCliTools.map((t) => (
          <option key={t.id} value={t.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
            {shortCliName(t.id)}
            {!t.installed ? ' (未装)' : ''}
          </option>
        ))}
      </optgroup>
      {otherCliTools.length > 0 && (
        <optgroup label="其他" style={{ backgroundColor: 'var(--surface-panel)' }}>
          {otherCliTools.map((t) => (
            <option key={t.id} value={t.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
              {shortCliName(t.id)}
              {!t.installed ? ' (未装)' : ''}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  const activeReq = overview.activeRequirement ?? null;
  const reqCount = overview.requirementDocCount ?? 0;

  return (
    <div className="flex flex-col gap-4">
      {/* 0. 需求锚定与中途变更联动条：让代码审查始终锚定最新留档需求 */}
      <section
        style={{
          backgroundColor: activeReq?.hasUnreviewedRequirementChange
            ? 'var(--status-warn-bg)'
            : 'var(--surface-panel)',
          borderColor: activeReq?.hasUnreviewedRequirementChange
            ? 'var(--status-warn-border)'
            : 'var(--border-default)',
        }}
        className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs"
      >
        {activeReq ? (
          <>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <FileText size={14} style={{ color: 'var(--domain-fe)' }} className="shrink-0" />
              <span style={{ color: 'var(--text-muted)' }} className="shrink-0 text-[11px]">
                锚定需求留档：
              </span>
              <button
                type="button"
                onClick={() => {
                  selectRequirementDoc(activeReq.docId);
                  setActiveView('requirements');
                }}
                style={{ color: 'var(--text-primary)' }}
                className="truncate font-semibold hover:underline"
              >
                {activeReq.title}
              </button>
              <span
                style={{
                  backgroundColor: 'var(--domain-fe-bg)',
                  borderColor: 'var(--domain-fe-border)',
                  color: 'var(--domain-fe)',
                }}
                className="tabular-nums rounded border px-1.5 py-0.5 text-[10px] font-semibold"
              >
                v{activeReq.currentVersion} · {activeReq.activeItemCount} 条
              </span>
              {activeReq.hasUnreviewedRequirementChange && (
                <span
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--status-warn)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium"
                >
                  <AlertTriangle size={11} />
                  需求已中途更新至 v{activeReq.currentVersion}，建议重新运行简报核对变更项
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openRequirementModal('change', activeReq.docId)}
                style={{
                  backgroundColor: 'var(--surface-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
                className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--surface-hover)]"
              >
                <GitCompareArrows size={11} />
                <span>中途需求变更</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  selectRequirementDoc(activeReq.docId);
                  setActiveView('requirements');
                }}
                style={{ color: 'var(--text-secondary)' }}
                className="text-[11px] hover:text-[var(--text-primary)] hover:underline"
              >
                查看档案 →
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <FileText size={14} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
              <span style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                尚未绑定留档需求文档（投喂 PRD/群聊记录让 CLI 整理留档后，AI 简报会自动按需求条目与中途变更核验代码）
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openRequirementModal('create')}
                style={{
                  backgroundColor: 'var(--surface-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
                className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--surface-hover)]"
              >
                <FilePlus2 size={11} />
                <span>投喂需求文档</span>
              </button>
              {reqCount > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveView('requirements')}
                  style={{ color: 'var(--domain-fe)' }}
                  className="text-[11px] font-medium hover:underline"
                >
                  从已有 {reqCount} 份留档选择 →
                </button>
              )}
            </div>
          </>
        )}
      </section>

      {/* 1. 顶部核心启动卡 / 简报总控台 */}
      {!freshReport ? (
        <section
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-default)',
          }}
          className="flex flex-col gap-3.5 rounded-lg border p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Sparkles size={16} style={{ color: 'var(--accent-primary)' }} />
                <h2 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
                  告别逐行读代码：生成「3 分钟高层决策简报」
                </h2>
              </div>
              <p style={{ color: 'var(--text-secondary)' }} className="mt-1 text-xs leading-relaxed">
                本次共改动 <strong>{overview.stats.totalFiles}</strong> 个文件（
                <span style={{ color: 'var(--diff-add-text)' }}>+{overview.stats.totalAdditions}</span>{' '}
                <span style={{ color: 'var(--diff-del-text)' }}>-{overview.stats.totalDeletions}</span>
                ）。AI 会先替你通读全部改动并向上抽象为<strong>行为变化流程图、AI 隐式决策拍板卡、对外契约接缝、实证硬伤与边界验收单</strong>——你只需拍板方向，存疑时再按需点开对应证据代码。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSemanticModalOpen(true)}
              style={{ color: 'var(--text-muted)' }}
              className="shrink-0 text-[11px] hover:text-[var(--text-primary)] hover:underline"
            >
              手动导出 Prompt / 导入 JSON →
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {/* 通道 A：快速单 AI 简报 */}
            <div
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor: 'var(--border-default)',
              }}
              className="flex flex-col justify-between gap-3 rounded-md border p-3.5"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                    快速生成决策简报（单 AI · 约 15~30s）
                  </span>
                  <StatusBadge tone="info">日常推荐</StatusBadge>
                </div>
                <p style={{ color: 'var(--text-muted)' }} className="mt-1 text-[11px]">
                  适合常规功能提交：快速产出行为图、AI 拍板决策卡、契约接缝与真硬伤。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="选择生成简报的 AI"
                  value={singleTarget}
                  disabled={Boolean(runningMode)}
                  onChange={(e) => setSingleTarget(e.target.value)}
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="min-w-36 flex-1 rounded border px-2 py-1.5 text-xs outline-none"
                >
                  {renderSingleTargetOptions()}
                </select>
                {runningMode === 'single' ? (
                  <button
                    type="button"
                    onClick={() => void handleCancelRunning()}
                    style={{
                      backgroundColor: 'var(--status-danger-bg)',
                      borderColor: 'var(--status-danger-border)',
                      color: 'var(--status-danger)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold"
                  >
                    <StopCircle size={13} />
                    <span>生成中...中止</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(runningMode)}
                    onClick={() => void handleRunSingleBriefing()}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-45"
                  >
                    <Sparkles size={13} />
                    <span>生成决策简报</span>
                  </button>
                )}
              </div>
            </div>

            {/* 通道 B：红蓝对抗双 AI 深度审查 */}
            <div
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor: 'var(--domain-contract-border)',
              }}
              className="flex flex-col justify-between gap-3 rounded-md border p-3.5"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--text-primary)' }} className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <Swords size={13} style={{ color: 'var(--domain-contract)' }} />
                    <span>红蓝对抗双 AI 深审（去噪防漏）</span>
                  </span>
                  <StatusBadge tone="contract">大改动必选</StatusBadge>
                </div>
                <p style={{ color: 'var(--text-muted)' }} className="mt-1 text-[11px]">
                  红方全力构造线上故障反例，蓝方对照真实源码逐条核验毙掉误报，只留实证真硬伤。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="选择红方挑刺 AI"
                  value={redTool}
                  disabled={Boolean(runningMode)}
                  onChange={(e) => setRedTool(e.target.value as LocalCliToolId)}
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2 py-1.5 text-[11px] font-medium outline-none"
                  title="红方 AI：负责挑刺找硬伤与提炼决策"
                >
                  {renderCliOnlyOptions()}
                </select>
                <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                  攻 × 核
                </span>
                <select
                  aria-label="选择蓝方核验裁判 AI"
                  value={blueTool}
                  disabled={Boolean(runningMode)}
                  onChange={(e) => setBlueTool(e.target.value as LocalCliToolId)}
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--domain-fe-border)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2 py-1.5 text-[11px] font-medium outline-none"
                  title="蓝方 AI：负责对照源码核验红方结论并剔除误报"
                >
                  {renderCliOnlyOptions()}
                </select>

                {runningMode === 'adversarial' ? (
                  <button
                    type="button"
                    onClick={() => void handleCancelRunning()}
                    style={{
                      backgroundColor: 'var(--status-danger-bg)',
                      borderColor: 'var(--status-danger-border)',
                      color: 'var(--status-danger)',
                    }}
                    className="ml-auto inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold"
                  >
                    <StopCircle size={13} />
                    <span>对抗核验中...中止</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(runningMode)}
                    onClick={() => void handleRunAdversarial()}
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--domain-contract-border)',
                      color: 'var(--domain-contract)',
                    }}
                    className="ml-auto inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold hover:bg-[var(--surface-hover)] disabled:opacity-45"
                  >
                    <Swords size={13} />
                    <span>红蓝对抗深审</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {runningMode && (
            <div
              style={{
                backgroundColor: 'var(--status-info-bg)',
                borderColor: 'var(--status-info-border)',
                color: 'var(--status-info)',
              }}
              className="flex items-center gap-2 rounded border px-3 py-2 text-xs"
            >
              <Loader2 size={13} className="shrink-0 animate-spin" />
              <span>
                {runningMode === 'adversarial'
                  ? `红蓝对抗执行中：第 1 步由 ${shortCliName(redTool)} 构造攻击反例与决策卡，第 2 步由 ${shortCliName(blueTool)} 对照真实代码去噪核验（后台只读，不抢焦点）...`
                  : '正在通读全部改动并提炼行为图、AI 决策拍板卡、契约接缝与实证硬伤（后台只读，不抢焦点）...'}
              </span>
            </div>
          )}

          {runError && (
            <div
              role="alert"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)',
              }}
              className="flex items-center gap-2 rounded border px-3 py-2 text-xs"
            >
              <AlertTriangle size={14} className="shrink-0" />
              <span>{runError}</span>
            </div>
          )}
        </section>
      ) : (
        <>
          {/* 2. 已生成简报：顶部总览条 + 红蓝战报 + 整批放行按钮 */}
          <section
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor:
                activePriorityFindings.length > 0
                  ? 'var(--status-warn-border)'
                  : 'var(--status-ok-border)',
            }}
            className="flex flex-col gap-3 rounded-lg border p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="ok" icon={<Bot size={10} />}>
                    简报来源：{payload!.provenance.providerLabel}
                  </StatusBadge>
                  <StatusBadge tone={pendingDecisionsCount > 0 ? 'warn' : 'ok'}>
                    决策卡 {decisions.length - pendingDecisionsCount}/{decisions.length} 已拍板
                  </StatusBadge>
                  <StatusBadge tone={activePriorityFindings.length > 0 ? 'danger' : 'ok'}>
                    实证硬伤 {activePriorityFindings.length} 项
                  </StatusBadge>
                  {scenarioProofs.some((s) => s.status === 'missing_edge') && (
                    <StatusBadge tone="warn">
                      漏边界 {scenarioProofs.filter((s) => s.status === 'missing_edge').length} 项
                    </StatusBadge>
                  )}
                </div>

                <p style={{ color: 'var(--text-primary)' }} className="m-0 text-xs leading-relaxed">
                  {payload!.summaryNote}
                </p>

                {adversarialMeta && (
                  <div
                    style={{
                      backgroundColor: 'var(--domain-contract-bg)',
                      borderColor: 'var(--domain-contract-border)',
                      color: 'var(--text-primary)',
                    }}
                    className="flex flex-wrap items-center gap-2 rounded border px-2.5 py-1.5 text-[11px]"
                  >
                    <Swords size={12} style={{ color: 'var(--domain-contract)' }} className="shrink-0" />
                    <span className="font-medium">
                      红方 ({adversarialMeta.redLabel}) 提 {adversarialMeta.redProposedFindings} 项 →
                      蓝方 ({adversarialMeta.blueLabel}) 过滤 {adversarialMeta.blueDismissedNoise} 项误报 →
                      实证 {adversarialMeta.confirmedHardBugs} 项硬伤
                    </span>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      · {adversarialMeta.debateSummary}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {poolCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setReworkDrawerOpen(true)}
                    style={{
                      backgroundColor: 'var(--status-danger-bg)',
                      borderColor: 'var(--status-danger-border)',
                      color: 'var(--status-danger)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold hover:opacity-90"
                  >
                    <ClipboardList size={13} />
                    <span>修改池 ({poolCount}) · 一起改</span>
                  </button>
                )}

                {overview.session.humanVerdict === 'approved' &&
                overview.stats.unreviewedFiles === 0 ? (
                  <StatusBadge tone="ok" icon={<CheckCircle2 size={11} />}>
                    已整批放行通过
                  </StatusBadge>
                ) : (
                  <button
                    type="button"
                    onClick={() => void approveAllFilesInRound()}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-xs font-semibold hover:opacity-90"
                    title="无需逐个文件点认可，一键放行本轮全部改动并标记任务通过"
                  >
                    <ShieldCheck size={14} />
                    <span>整批放行 ({overview.stats.totalFiles} 文件)</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setHandoffOpen(true)}
                  style={{
                    backgroundColor: 'var(--domain-fe-bg)',
                    borderColor: 'var(--domain-fe-border)',
                    color: 'var(--domain-fe)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-[11px] font-semibold hover:opacity-90"
                  title="懒得逐条看时，按勾选分块将整份审查报告直接转交给 AI（复制交接 / 懒人代审 / 直接按报告修）"
                >
                  <Forward size={12} />
                  <span>转交 AI</span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(runningMode)}
                  onClick={() => void handleRunAdversarial()}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-[11px] hover:text-[var(--text-primary)] disabled:opacity-45"
                  title={`使用 ${shortCliName(redTool)} × ${shortCliName(blueTool)} 重新执行红蓝对抗深审`}
                >
                  <Swords size={12} />
                  <span>{runningMode === 'adversarial' ? '对抗中...' : '红蓝重审'}</span>
                </button>
              </div>
            </div>

            {runningMode && (
              <div
                style={{ color: 'var(--status-info)' }}
                className="flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 size={12} className="animate-spin" />
                  <span>正在后台重新生成审查简报...</span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleCancelRunning()}
                  style={{ color: 'var(--status-danger)' }}
                  className="hover:underline"
                >
                  中止
                </button>
              </div>
            )}
          </section>

          {/* 吸顶分块导航栏：5 个独立审查大块一键切换，彻底告别大块贴在一起的超长滚动 */}
          <BriefingSectionNav
            items={sectionNavItems}
            activeId={activeSection}
            viewMode={viewMode}
            onSelect={handleSelectSection}
            onToggleViewMode={() => setViewMode((m) => (m === 'tabbed' ? 'all' : 'tabbed'))}
          />

          <div className="flex flex-col gap-6">
            {/* 分块 01：行为与流程变化图（改前 vs 改后 + 可视化步骤流） */}
            {showSection('behavior') && (
              <BriefingSectionFrame
                id="behavior"
                step="01"
                title="改了什么行为 & 流程变化"
                subtitle="先看业务行为与执行链路有没有改歪，存疑时再按需点开对应证据代码"
                icon={<GitBranch size={14} style={{ color: 'var(--domain-fe)' }} />}
                headerRight={
                  <StatusBadge tone="info">{behaviorChanges.length} 项行为变化</StatusBadge>
                }
                nextSection={
                  viewMode === 'tabbed'
                    ? {
                        label: `顺手夹带 (${scopeCreep.length})`,
                        onClick: () => setActiveSection('scope'),
                      }
                    : undefined
                }
              >
                {behaviorChanges.length === 0 ? (
                  <div
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-muted)',
                    }}
                    className="rounded-lg border px-4 py-6 text-center text-xs"
                  >
                    本次简报未提炼出独立的用户/系统行为变化条目。
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5">
                    {behaviorChanges.map((beh) => (
                      <div
                        key={beh.id}
                        style={{
                          backgroundColor: 'var(--surface-canvas)',
                          borderColor: 'var(--border-default)',
                        }}
                        className="flex flex-col gap-2.5 rounded-lg border p-3.5 text-xs"
                      >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
                          {beh.title}
                        </span>
                        <StatusBadge
                          tone={
                            beh.impactLevel === 'high'
                              ? 'danger'
                              : beh.impactLevel === 'medium'
                                ? 'warn'
                                : 'neutral'
                          }
                        >
                          {beh.impactLevel === 'high'
                            ? '高影响'
                            : beh.impactLevel === 'medium'
                              ? '中影响'
                              : '低影响'}
                        </StatusBadge>
                      </div>
                      {beh.entryPoints.length > 0 && (
                        <span
                          style={{ color: 'var(--text-muted)' }}
                          className="font-mono-code text-[10px]"
                        >
                          入口：{beh.entryPoints.slice(0, 3).join(' · ')}
                        </span>
                      )}
                    </div>

                    {/* 改前 vs 改后两列对比 */}
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      <div
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          borderColor: 'var(--border-subtle)',
                        }}
                        className="rounded border p-2.5"
                      >
                        <div style={{ color: 'var(--text-muted)' }} className="text-[10px] font-semibold">
                          改前行为
                        </div>
                        <div style={{ color: 'var(--text-secondary)' }} className="mt-1 text-[11px] leading-relaxed">
                          {beh.beforeBehavior}
                        </div>
                      </div>
                      <div
                        style={{
                          backgroundColor: 'var(--status-ok-bg)',
                          borderColor: 'var(--status-ok-border)',
                        }}
                        className="rounded border p-2.5"
                      >
                        <div style={{ color: 'var(--status-ok)' }} className="text-[10px] font-semibold">
                          改后行为
                        </div>
                        <div style={{ color: 'var(--text-primary)' }} className="mt-1 text-[11px] leading-relaxed">
                          {beh.afterBehavior}
                        </div>
                      </div>
                    </div>

                    {/* 可视化执行步骤流 */}
                    {beh.flowSteps.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {beh.flowSteps.map((step, idx) => {
                          const c = flowStepColors(step.kind);
                          return (
                            <div key={`${beh.id}-step-${idx}`} className="inline-flex items-center gap-1.5">
                              <div
                                style={{
                                  backgroundColor: c.bg,
                                  borderColor: c.border,
                                  color: c.text,
                                }}
                                title={step.detail || step.label}
                                className="rounded border px-2 py-1 text-[11px] font-medium"
                              >
                                {step.label}
                              </div>
                              {idx < beh.flowSteps.length - 1 && (
                                <ArrowRight size={11} style={{ color: 'var(--text-muted)' }} />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* 按需取证文件标签 */}
                    {beh.relatedFiles.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                          按需看证据代码：
                        </span>
                        {beh.relatedFiles.slice(0, 6).map((fp) => (
                          <button
                            key={fp}
                            type="button"
                            onClick={() => openEvidenceDrawer({ filePath: fp, title: beh.title })}
                            style={{
                              backgroundColor: 'var(--surface-inset)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--domain-fe)',
                            }}
                            className="font-mono-code inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] hover:underline"
                          >
                            <FileCode2 size={10} />
                            <span>{fp.split('/').pop()}</span>
                          </button>
                        ))}
                      </div>
                    )}
                      </div>
                    ))}
                  </div>
                )}
              </BriefingSectionFrame>
            )}

            {/* 分块 02：需求外顺手夹带雷达（独立大块，不再与行为变化粘连） */}
            {showSection('scope') && (
              <BriefingSectionFrame
                id="scope"
                step="02"
                title="需求外顺手夹带雷达"
                subtitle="识别与当前需求无关的顺手重构、跨区片修改或夹带功能，可一键入修改池要求回退"
                icon={
                  <AlertTriangle
                    size={14}
                    style={{
                      color: scopeCreep.length > 0 ? 'var(--status-warn)' : 'var(--status-ok)',
                    }}
                  />
                }
                accent={scopeCreep.length > 0 ? 'warn' : 'ok'}
                headerRight={
                  <StatusBadge tone={scopeCreep.length > 0 ? 'warn' : 'ok'}>
                    {scopeCreep.length > 0
                      ? `检测到 ${scopeCreep.length} 处疑似夹带`
                      : '无顺手夹带'}
                  </StatusBadge>
                }
                nextSection={
                  viewMode === 'tabbed'
                    ? {
                        label: `AI 决策拍板 (${totalDecisionsCount})`,
                        onClick: () => setActiveSection('decisions'),
                      }
                    : undefined
                }
              >
                {scopeCreep.length === 0 ? (
                  <div
                    style={{
                      backgroundColor: 'var(--status-ok-bg)',
                      borderColor: 'var(--status-ok-border)',
                      color: 'var(--status-ok)',
                    }}
                    className="flex items-center gap-2 rounded-lg border px-3.5 py-3 text-xs font-medium"
                  >
                    <CheckCircle2 size={14} />
                    <span>未检测到需求外的顺手夹带改动，改动边界聚焦。</span>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5 text-xs">
                    {scopeCreep.map((sc) => (
                      <div
                        key={sc.id}
                        style={{
                          backgroundColor: 'var(--surface-canvas)',
                          borderColor: 'var(--status-warn-border)',
                        }}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div style={{ color: 'var(--text-primary)' }} className="text-xs leading-relaxed">
                            {sc.reason}
                          </div>
                          <div style={{ color: 'var(--text-muted)' }} className="font-mono-code mt-0.5 text-[11px]">
                            {sc.filePath}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              openEvidenceDrawer({ filePath: sc.filePath, title: `顺手夹带：${sc.reason}` })
                            }
                            style={{
                              backgroundColor: 'var(--surface-elevated)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--text-secondary)',
                            }}
                            className="rounded border px-2.5 py-1 text-[11px] hover:text-[var(--text-primary)]"
                          >
                            看证据代码
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void addReworkItem({
                                blockId: sc.blockId,
                                filePath: sc.filePath,
                                reasonCategory: 'out_of_scope',
                                instruction: `【回退顺手夹带】请回退与本次需求无关的改动：${sc.reason}`,
                              })
                            }
                            style={{
                              backgroundColor: 'var(--status-danger-bg)',
                              borderColor: 'var(--status-danger-border)',
                              color: 'var(--status-danger)',
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium hover:opacity-90"
                          >
                            <Plus size={11} />
                            <span>入池要求回退</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </BriefingSectionFrame>
            )}

            {/* 分块 03：AI 悄悄拍板的决策卡（核心：审方案不审代码行，带筛选器） */}
            {showSection('decisions') && (
              <BriefingSectionFrame
                id="decisions"
                step="03"
                title={`AI 悄悄替你拍板的决策（${totalDecisionsCount} 项）`}
                subtitle="逐卡拍板即可控住技术与产品方向，不满意点「改方案」自动入修改池"
                icon={<Sparkles size={14} style={{ color: 'var(--accent-primary)' }} />}
                accent={totalPendingDecisions > 0 ? 'warn' : totalDecisionsCount > 0 ? 'ok' : 'default'}
                headerRight={
                  totalDecisionsCount > 0 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          borderColor: 'var(--border-default)',
                        }}
                        className="inline-flex rounded-md border p-0.5 text-[11px]"
                      >
                        {(
                          [
                            { id: 'all', label: `全部 (${totalDecisionsCount})` },
                            { id: 'pending', label: `待拍板 (${totalPendingDecisions})` },
                            {
                              id: 'resolved',
                              label: `已拍板 (${totalDecisionsCount - totalPendingDecisions})`,
                            },
                          ] as const
                        ).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setDecisionFilter(f.id)}
                            style={{
                              backgroundColor:
                                decisionFilter === f.id ? 'var(--surface-elevated)' : 'transparent',
                              color:
                                decisionFilter === f.id
                                  ? 'var(--text-primary)'
                                  : 'var(--text-muted)',
                            }}
                            className="rounded px-2 py-0.5 font-medium transition-colors hover:text-[var(--text-primary)]"
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null
                }
                nextSection={
                  viewMode === 'tabbed'
                    ? {
                        label: `实证硬伤 (${activePriorityFindings.length})`,
                        onClick: () => setActiveSection('findings'),
                      }
                    : undefined
                }
              >
                {filteredDecisions.length === 0 && filteredAssumptions.length === 0 ? (
                  <div
                    style={{
                      backgroundColor:
                        totalDecisionsCount > 0 && decisionFilter === 'pending'
                          ? 'var(--status-ok-bg)'
                          : 'var(--surface-inset)',
                      borderColor:
                        totalDecisionsCount > 0 && decisionFilter === 'pending'
                          ? 'var(--status-ok-border)'
                          : 'var(--border-subtle)',
                      color:
                        totalDecisionsCount > 0 && decisionFilter === 'pending'
                          ? 'var(--status-ok)'
                          : 'var(--text-muted)',
                    }}
                    className="flex items-center justify-center gap-2 rounded-lg border px-4 py-6 text-xs font-medium"
                  >
                    {totalDecisionsCount > 0 && decisionFilter === 'pending' ? (
                      <>
                        <CheckCircle2 size={14} />
                        <span>全部 {totalDecisionsCount} 项 AI 隐式决策均已完成拍板！</span>
                      </>
                    ) : (
                      <span>当前筛选条件下没有需要处理的决策项。</span>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                    {filteredDecisions.map((dec) => {
                      const isEditing = editingDecisionId === dec.id;
                      const draft = overrideDrafts[dec.id] ?? dec.overrideNote ?? '';
                      return (
                        <div
                          key={dec.id}
                          style={{
                            backgroundColor: 'var(--surface-canvas)',
                            borderColor:
                              dec.decision === 'approved'
                                ? 'var(--status-ok-border)'
                                : dec.decision === 'override_requested'
                                  ? 'var(--status-danger-border)'
                                  : 'var(--border-default)',
                          }}
                          className="flex flex-col justify-between gap-2.5 rounded-lg border p-3.5 text-xs"
                        >
                      <div className="space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
                            {dec.topic}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <StatusBadge
                              tone={
                                dec.decision === 'approved'
                                  ? 'ok'
                                  : dec.decision === 'override_requested'
                                    ? 'danger'
                                    : dec.impact === 'high'
                                      ? 'warn'
                                      : 'neutral'
                              }
                            >
                              {dec.decision === 'approved'
                                ? '已同意'
                                : dec.decision === 'override_requested'
                                  ? '已要求改方案'
                                  : dec.impact === 'high'
                                    ? '关键待拍板'
                                    : '待拍板'}
                            </StatusBadge>
                          </div>
                        </div>

                        <div
                          style={{
                            backgroundColor: 'var(--surface-inset)',
                            borderColor: 'var(--border-subtle)',
                          }}
                          className="rounded border px-2.5 py-2"
                        >
                          <div style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                            AI 当前采用的方案
                          </div>
                          <div style={{ color: 'var(--text-primary)' }} className="mt-0.5 text-[11px] font-medium">
                            {dec.aiChoice}
                          </div>
                        </div>

                        {dec.tradeoff && (
                          <div style={{ color: 'var(--text-secondary)' }} className="text-[11px] leading-relaxed">
                            权衡与隐患：{dec.tradeoff}
                          </div>
                        )}

                        {dec.alternatives.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <span style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                              备选方案（点选可改）：
                            </span>
                            {dec.alternatives.map((alt, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => {
                                  setEditingDecisionId(dec.id);
                                  setOverrideDrafts((prev) => ({ ...prev, [dec.id]: alt }));
                                }}
                                style={{
                                  backgroundColor: 'var(--surface-inset)',
                                  borderColor: 'var(--border-default)',
                                  color: 'var(--domain-fe)',
                                }}
                                className="rounded border px-1.5 py-0.5 text-[10px] hover:border-[var(--accent-primary)]"
                              >
                                {alt}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {isEditing && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={draft}
                            onChange={(e) =>
                              setOverrideDrafts((prev) => ({ ...prev, [dec.id]: e.target.value }))
                            }
                            placeholder="输入你想改成的方案，确认后自动入修改池..."
                            style={{
                              backgroundColor: 'var(--surface-inset)',
                              borderColor: 'var(--accent-primary)',
                              color: 'var(--text-primary)',
                            }}
                            className="flex-1 rounded border px-2 py-1 text-[11px] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleOverrideDecisionSubmit(dec)}
                            style={{
                              backgroundColor: 'var(--accent-primary)',
                              color: 'var(--accent-primary-text)',
                            }}
                            className="shrink-0 rounded px-2.5 py-1 text-[11px] font-semibold"
                          >
                            入池
                          </button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void updateDecisionChoice({
                                reportId: freshReport.id,
                                decisionId: dec.id,
                                decision: 'approved',
                              })
                            }
                            style={{
                              backgroundColor:
                                dec.decision === 'approved'
                                  ? 'var(--status-ok-bg)'
                                  : 'var(--surface-elevated)',
                              borderColor:
                                dec.decision === 'approved'
                                  ? 'var(--status-ok-border)'
                                  : 'var(--border-default)',
                              color:
                                dec.decision === 'approved'
                                  ? 'var(--status-ok)'
                                  : 'var(--text-primary)',
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium hover:opacity-90"
                          >
                            <Check size={11} />
                            <span>同意此方案</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setEditingDecisionId(isEditing ? null : dec.id)
                            }
                            style={{
                              backgroundColor:
                                dec.decision === 'override_requested'
                                  ? 'var(--status-danger-bg)'
                                  : 'var(--surface-elevated)',
                              borderColor:
                                dec.decision === 'override_requested'
                                  ? 'var(--status-danger-border)'
                                  : 'var(--border-default)',
                              color:
                                dec.decision === 'override_requested'
                                  ? 'var(--status-danger)'
                                  : 'var(--text-secondary)',
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] hover:text-[var(--text-primary)]"
                          >
                            <Edit3 size={11} />
                            <span>改方案</span>
                          </button>
                        </div>

                        {dec.evidenceFile && (
                          <button
                            type="button"
                            onClick={() =>
                              openEvidenceDrawer({
                                filePath: dec.evidenceFile!,
                                lineNumber: dec.evidenceLine ?? null,
                                title: `AI 决策：${dec.topic}`,
                              })
                            }
                            style={{ color: 'var(--domain-fe)' }}
                            className="inline-flex items-center gap-1 text-[11px] hover:underline"
                          >
                            <FileCode2 size={11} />
                            <span>看证据代码</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {/* 兼容展示旧/补充 assumptions 卡片 */}
                {filteredAssumptions.map((asmp) => (
                  <div
                    key={asmp.id}
                    style={{
                      backgroundColor: 'var(--surface-canvas)',
                      borderColor:
                        asmp.decision === 'confirmed'
                          ? 'var(--status-ok-border)'
                          : asmp.decision === 'rejected'
                            ? 'var(--status-danger-border)'
                            : 'var(--border-default)',
                    }}
                    className="flex flex-col justify-between gap-2 rounded-lg border p-3.5 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
                          隐式假设：{asmp.assumption}
                        </span>
                        <StatusBadge
                          tone={
                            asmp.decision === 'confirmed'
                              ? 'ok'
                              : asmp.decision === 'rejected'
                                ? 'danger'
                                : 'warn'
                          }
                        >
                          {asmp.decision === 'confirmed'
                            ? '已认可'
                            : asmp.decision === 'rejected'
                              ? '已驳回入池'
                              : '待确认'}
                        </StatusBadge>
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                        若不成立：{asmp.riskIfWrong}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void updateAssumptionDecision({
                              reportId: freshReport.id,
                              assumptionId: asmp.id,
                              decision: 'confirmed',
                            })
                          }
                          style={{
                            backgroundColor: 'var(--surface-elevated)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--status-ok)',
                          }}
                          className="rounded border px-2 py-0.5 text-[11px]"
                        >
                          成立
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void updateAssumptionDecision({
                              reportId: freshReport.id,
                              assumptionId: asmp.id,
                              decision: 'rejected',
                              addToReworkIfRejected: true,
                            })
                          }
                          style={{
                            backgroundColor: 'var(--status-danger-bg)',
                            borderColor: 'var(--status-danger-border)',
                            color: 'var(--status-danger)',
                          }}
                          className="rounded border px-2 py-0.5 text-[11px]"
                        >
                          驳回并入修改池
                        </button>
                      </div>
                      {asmp.relatedFiles[0] && (
                        <button
                          type="button"
                          onClick={() =>
                            openEvidenceDrawer({
                              filePath: asmp.relatedFiles[0],
                              title: `隐式假设：${asmp.assumption}`,
                            })
                          }
                          style={{ color: 'var(--domain-fe)' }}
                          className="inline-flex items-center gap-1 text-[11px] hover:underline"
                        >
                          <FileCode2 size={11} />
                          <span>看证据代码</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                  </div>
                )}
              </BriefingSectionFrame>
            )}

            {/* 分块 04：实证硬伤（只看真会出线上故障的问题） */}
            {showSection('findings') && (
              <BriefingSectionFrame
                id="findings"
                step="04"
                title={`实证硬伤与架构红线（${activePriorityFindings.length} 项）`}
                subtitle="已剔除主观代码风格噪音，仅保留可触发线上故障的缺陷与架构/禁区违例"
                icon={
                  <AlertOctagon
                    size={14}
                    style={{
                      color:
                        activePriorityFindings.length > 0
                          ? 'var(--status-danger)'
                          : 'var(--status-ok)',
                    }}
                  />
                }
                accent={activePriorityFindings.length > 0 ? 'danger' : 'ok'}
                headerRight={
                  <StatusBadge tone={activePriorityFindings.length > 0 ? 'danger' : 'ok'}>
                    {activePriorityFindings.length > 0
                      ? `${activePriorityFindings.length} 项待处理`
                      : '零硬伤'}
                  </StatusBadge>
                }
                nextSection={
                  viewMode === 'tabbed'
                    ? {
                        label: `契约与场景 (${totalSeamsCount + scenarioProofs.length})`,
                        onClick: () => setActiveSection('seams_scenarios'),
                      }
                    : undefined
                }
              >
                {activePriorityFindings.length === 0 ? (
                  <div
                    style={{
                      backgroundColor: 'var(--status-ok-bg)',
                      borderColor: 'var(--status-ok-border)',
                      color: 'var(--status-ok)',
                    }}
                    className="flex items-center gap-2 rounded-lg border px-3.5 py-3 text-xs font-medium"
                  >
                    <CheckCircle2 size={14} />
                    <span>未检出线上故障级硬伤或架构红线冲突。</span>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {activePriorityFindings.map((f) => {
                      const inPool = isTextInPool(f.filePath, f.title);
                      return (
                        <div
                          key={f.id}
                          style={{
                            backgroundColor: 'var(--surface-canvas)',
                            borderColor:
                              f.severity === 'high'
                                ? 'var(--status-danger-border)'
                                : 'var(--status-warn-border)',
                          }}
                          className="flex flex-col gap-1.5 rounded-lg border p-3.5 text-xs"
                        >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldAlert
                            size={14}
                            style={{
                              color:
                                f.severity === 'high'
                                  ? 'var(--status-danger)'
                                  : 'var(--status-warn)',
                            }}
                          />
                          <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
                            {f.title}
                          </span>
                          {f.filePath && (
                            <span
                              style={{ color: 'var(--text-muted)' }}
                              className="font-mono-code text-[10px]"
                            >
                              {f.filePath.split('/').pop()}
                              {f.lineNumber ? `:L${f.lineNumber}` : ''}
                            </span>
                          )}
                        </div>
                        <StatusBadge tone={f.severity === 'high' ? 'danger' : 'warn'}>
                          {f.severity === 'high' ? '高危硬伤' : '需核查'}
                        </StatusBadge>
                      </div>

                      <div style={{ color: 'var(--text-primary)' }} className="text-[11px]">
                        {f.observableFact}
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                        {f.riskExplanation}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {inPool ? (
                          <button
                            type="button"
                            onClick={() => setReworkDrawerOpen(true)}
                            style={{
                              backgroundColor: 'var(--status-ok-bg)',
                              borderColor: 'var(--status-ok-border)',
                              color: 'var(--status-ok)',
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-semibold"
                          >
                            <Check size={11} />
                            <span>已在修改池 · 去提交</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              void addReworkItem({
                                blockId: f.blockId ?? null,
                                filePath: f.filePath ?? null,
                                lineRange: f.lineNumber ? `L${f.lineNumber}` : undefined,
                                reasonCategory:
                                  f.category === 'protected_zone'
                                    ? 'protected_zone'
                                    : f.category === 'scope_violation'
                                      ? 'out_of_scope'
                                      : 'logic_issue',
                                instruction: `【${f.title}】${f.riskExplanation || f.observableFact}`,
                              })
                            }
                            style={{
                              backgroundColor: 'var(--accent-primary)',
                              color: 'var(--accent-primary-text)',
                            }}
                            className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
                          >
                            <Plus size={11} />
                            <span>加入修改池</span>
                          </button>
                        )}

                        {f.filePath && (
                          <button
                            type="button"
                            onClick={() =>
                              openEvidenceDrawer({
                                filePath: f.filePath!,
                                lineNumber: f.lineNumber ?? null,
                                title: f.title,
                              })
                            }
                            style={{
                              backgroundColor: 'var(--surface-elevated)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--domain-fe)',
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] hover:bg-[var(--surface-hover)]"
                          >
                            <FileCode2 size={11} />
                            <span>看证据代码</span>
                          </button>
                        )}

                        {f.anchor && (
                          <>
                            <button
                              type="button"
                              onClick={() => void updateFindingStatus(f, 'risk_accepted')}
                              style={{
                                backgroundColor: 'var(--surface-elevated)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-secondary)',
                              }}
                              className="rounded border px-2 py-1 text-[11px] hover:text-[var(--text-primary)]"
                            >
                              接受风险
                            </button>
                            <button
                              type="button"
                              onClick={() => void updateFindingStatus(f, 'dismissed')}
                              style={{
                                backgroundColor: 'var(--surface-elevated)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-muted)',
                              }}
                              className="rounded border px-2 py-1 text-[11px] hover:text-[var(--text-primary)]"
                            >
                              忽略
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
                  </div>
                )}
              </BriefingSectionFrame>
            )}

            {/* 分块 05：对外接缝契约 + 人话行为场景验收清单（独立大块内的清爽双栏） */}
            {showSection('seams_scenarios') && (
              <BriefingSectionFrame
                id="seams_scenarios"
                step="05"
                title="对外接缝契约 & 行为场景验收"
                subtitle="锁死跨模块/跨端接口地基，核查关键边界场景覆盖度并随时补充遗漏场景"
                icon={<Link2 size={14} style={{ color: 'var(--domain-contract)' }} />}
                accent={breakingSeamsCount > 0 || missingEdgesCount > 0 ? 'warn' : 'default'}
                headerRight={
                  <div className="flex items-center gap-1.5">
                    <StatusBadge tone={breakingSeamsCount > 0 ? 'danger' : 'contract'}>
                      契约 {totalSeamsCount}
                    </StatusBadge>
                    <StatusBadge tone={missingEdgesCount > 0 ? 'danger' : 'ok'}>
                      {missingEdgesCount > 0
                        ? `漏边界 ${missingEdgesCount}`
                        : `场景 ${scenarioProofs.length}`}
                    </StatusBadge>
                  </div>
                }
                nextSection={
                  viewMode === 'tabbed'
                    ? {
                        label: '回到 01 行为与流程',
                        onClick: () => setActiveSection('behavior'),
                      }
                    : undefined
                }
              >
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* 左：对外接缝与契约 */}
                  <div
                    style={{
                      backgroundColor: 'var(--surface-canvas)',
                      borderColor: 'var(--border-default)',
                    }}
                    className="flex flex-col gap-2.5 rounded-lg border p-3.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <h4
                        style={{ color: 'var(--text-primary)' }}
                        className="inline-flex items-center gap-1.5 font-semibold"
                      >
                        <Link2 size={13} style={{ color: 'var(--domain-contract)' }} />
                        <span>对外接缝与契约变化 ({totalSeamsCount})</span>
                      </h4>
                <span style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                  锁死接口与地基，内部实现可黑盒化
                </span>
              </div>

              {contractSeams.length === 0 && overview.impactGraph.contractChanges.length === 0 ? (
                <div style={{ color: 'var(--text-muted)' }} className="py-3 text-[11px]">
                  本次改动未涉及公开接口、跨端协议或共享数据契约破坏性变更。
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {contractSeams.map((seam) => (
                    <div
                      key={seam.id}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor:
                          seam.breakingRisk === 'breaking'
                            ? 'var(--status-danger-border)'
                            : 'var(--border-subtle)',
                      }}
                      className="flex flex-col gap-1 rounded border p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <StatusBadge tone="contract">{seamTypeLabel(seam.seamType)}</StatusBadge>
                          <span
                            style={{ color: 'var(--text-primary)' }}
                            className="font-mono-code font-semibold"
                          >
                            {seam.name}
                          </span>
                        </div>
                        <StatusBadge
                          tone={
                            seam.breakingRisk === 'breaking'
                              ? 'danger'
                              : seam.breakingRisk === 'needs_check'
                                ? 'warn'
                                : 'ok'
                          }
                        >
                          {seam.breakingRisk === 'breaking'
                            ? '破坏风险'
                            : seam.breakingRisk === 'needs_check'
                              ? '需核对'
                              : '兼容'}
                        </StatusBadge>
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                        {seam.changeSummary}
                      </div>
                      {seam.filePath && (
                        <button
                          type="button"
                          onClick={() =>
                            openEvidenceDrawer({
                              filePath: seam.filePath!,
                              lineNumber: seam.lineNumber ?? null,
                              title: `接缝契约：${seam.name}`,
                            })
                          }
                          style={{ color: 'var(--domain-fe)' }}
                          className="font-mono-code w-fit text-[10px] hover:underline"
                        >
                          看代码：{seam.filePath}
                          {seam.lineNumber ? `:L${seam.lineNumber}` : ''}
                        </button>
                      )}
                    </div>
                  ))}

                  {overview.impactGraph.contractChanges.map((cc) => (
                    <div
                      key={cc.id}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor:
                          cc.severity === 'breaking_candidate'
                            ? 'var(--status-danger-border)'
                            : 'var(--border-subtle)',
                      }}
                      className="flex flex-col gap-1 rounded border p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          style={{ color: 'var(--text-primary)' }}
                          className="font-mono-code font-semibold"
                        >
                          {cc.symbolName}
                        </span>
                        <StatusBadge tone={cc.severity === 'breaking_candidate' ? 'danger' : 'ok'}>
                          {cc.severity === 'breaking_candidate' ? '静态破坏候选' : '向后兼容'}
                        </StatusBadge>
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                        {cc.summary}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          openEvidenceDrawer({
                            filePath: cc.filePath,
                            lineNumber: cc.lineNumber ?? null,
                            title: `静态契约：${cc.symbolName}`,
                          })
                        }
                        style={{ color: 'var(--domain-fe)' }}
                        className="font-mono-code w-fit text-[10px] hover:underline"
                      >
                        看代码：{cc.filePath}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 右：人话行为场景验收清单 */}
            <div
              style={{
                backgroundColor: 'var(--surface-canvas)',
                borderColor: 'var(--border-default)',
              }}
              className="flex flex-col gap-2.5 rounded-lg border p-3.5 text-xs"
            >
              <div className="flex items-center justify-between">
                <h4
                  style={{ color: 'var(--text-primary)' }}
                  className="inline-flex items-center gap-1.5 font-semibold"
                >
                  <ShieldCheck size={13} style={{ color: 'var(--status-ok)' }} />
                  <span>行为场景验收清单（审“漏了哪些边界”）</span>
                </h4>
              </div>

              {scenarioProofs.length === 0 ? (
                <div style={{ color: 'var(--text-muted)' }} className="py-2 text-[11px]">
                  简报未列出单独场景项，可在下方直接补充你想验证的业务边界场景。
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {scenarioProofs.map((scn) => (
                    <div
                      key={scn.id}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor:
                          scn.status === 'missing_edge'
                            ? 'var(--status-danger-border)'
                            : scn.status === 'unverified'
                              ? 'var(--status-warn-border)'
                              : 'var(--border-subtle)',
                      }}
                      className="flex flex-col gap-1 rounded border p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span style={{ color: 'var(--text-primary)' }} className="font-medium">
                          {scn.scenario}
                        </span>
                        <StatusBadge
                          tone={
                            scn.status === 'covered'
                              ? 'ok'
                              : scn.status === 'missing_edge'
                                ? 'danger'
                                : 'warn'
                          }
                        >
                          {scn.status === 'covered'
                            ? '已覆盖'
                            : scn.status === 'missing_edge'
                              ? '漏边界'
                              : '待核实'}
                        </StatusBadge>
                      </div>
                      {scn.expectedOutcome && (
                        <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                          预期：{scn.expectedOutcome}
                        </div>
                      )}
                      {scn.evidence && (
                        <div style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                          依据：{scn.evidence}
                        </div>
                      )}
                      <div className="mt-0.5 flex items-center gap-2">
                        {scn.status !== 'covered' && (
                          <button
                            type="button"
                            onClick={() =>
                              void addReworkItem({
                                blockId: null,
                                filePath: scn.filePath ?? overview.filesMeta[0]?.path ?? null,
                                lineRange: scn.lineNumber ? `L${scn.lineNumber}` : undefined,
                                reasonCategory: 'requirement_gap',
                                instruction: `【补齐边界场景】场景「${scn.scenario}」预期：${scn.expectedOutcome || '需要妥善处理边界情况'}（当前：${scn.evidence}）`,
                              })
                            }
                            style={{
                              backgroundColor: 'var(--status-danger-bg)',
                              borderColor: 'var(--status-danger-border)',
                              color: 'var(--status-danger)',
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium"
                          >
                            <Plus size={10} />
                            <span>让 AI 补此场景</span>
                          </button>
                        )}
                        {scn.filePath && (
                          <button
                            type="button"
                            onClick={() =>
                              openEvidenceDrawer({
                                filePath: scn.filePath!,
                                lineNumber: scn.lineNumber ?? null,
                                title: `场景验收：${scn.scenario}`,
                              })
                            }
                            style={{ color: 'var(--domain-fe)' }}
                            className="text-[10px] hover:underline"
                          >
                            看证据代码
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* 人类直接补充漏掉的业务边界场景 */}
              <div className="mt-auto flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  value={customScenarioDraft}
                  onChange={(e) => setCustomScenarioDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && customScenarioDraft.trim()) {
                      void handleAddCustomScenario();
                    }
                  }}
                  placeholder="想到遗漏的业务边界（如弱网切视频/登录失效）？输入回车加入修改池..."
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="flex-1 rounded border px-2.5 py-1.5 text-[11px] outline-none"
                />
                <button
                  type="button"
                  disabled={!customScenarioDraft.trim()}
                  onClick={() => void handleAddCustomScenario()}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded border px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--surface-hover)] disabled:opacity-40"
                >
                  <Plus size={11} />
                  <span>加场景</span>
                </button>
              </div>
            </div>
                </div>
              </BriefingSectionFrame>
            )}
          </div>
        </>
      )}

      {/* 审查简报一键转交 AI 弹窗（复制交接 Prompt / 懒人代审 / 直接派发 CLI 修复） */}
      {freshReport && (
        <ReportHandoffModal
          open={handoffOpen}
          onClose={() => setHandoffOpen(false)}
          overview={overview}
          activePriorityFindings={activePriorityFindings}
          cliTools={cliTools}
        />
      )}
    </div>
  );
}
