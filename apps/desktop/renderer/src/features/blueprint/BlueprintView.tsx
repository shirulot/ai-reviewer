/**
 * 视图 1：极简审查摘要总览（Step 1 Overview）
 * 严格遵循「先看重点、再看改动模块、一键直达代码」两步工作流：
 * 1. 单行状态摘要栏（含项目角色识别与 1 键切换：客户端 / 服务端 / 全栈同仓）
 * 2. 「本次审查重点」Top 风险清单（点任意条目直达高亮代码行）
 * 3. 「本次改动的模块」（默认仅显示有改动/受影响模块，单端仓用清爽网格，全栈或双仓联审才分左右两端）
 * 4. 低频「任务白名单与语义洞察」收进右侧按需滑出抽屉，平时把 100% 宽度留给重点内容。
 */
import { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  ArrowLeftRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  GitCommitHorizontal,
  GitFork,
  LayoutGrid,
  Link2,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Smartphone,
  Layers,
  X,
} from 'lucide-react';
import type {
  BlockState,
  HumanVerdict,
  ProjectRole,
  ReviewFinding,
  ReviewOverviewPayload,
} from '@core/domain/types';
import { StatusBadge } from '../../components/Badge';
import { PostFixSecondReviewBanner } from '../../components/PostFixSecondReviewBanner';
import { useReviewStore } from '../../store/useReviewStore';
import { BlockCard } from './BlockCard';
import { BlockInspector } from './BlockInspector';
import { DecisionBriefingPanel } from './DecisionBriefingPanel';
import { ImpactGraphCanvas } from './ImpactGraphCanvas';

interface BlueprintViewProps {
  overview: ReviewOverviewPayload;
}

const VERDICT_OPTIONS: Array<{ value: HumanVerdict; label: string }> = [
  { value: 'in_progress', label: '审查中' },
  { value: 'approved', label: '结论：通过' },
  { value: 'changes_requested', label: '结论：需返工' },
];

interface ProjectStackPreset {
  value: string;
  role: ProjectRole;
  label: string;
  group: 'mobile' | 'frontend' | 'server' | 'fullstack';
}

const PROJECT_STACK_PRESETS: ProjectStackPreset[] = [
  // 移动端 / 客户端
  { value: 'client::Android 客户端', role: 'client', label: 'Android 客户端', group: 'mobile' },
  { value: 'client::iOS 客户端', role: 'client', label: 'iOS 客户端', group: 'mobile' },
  { value: 'client::KMP / iOS 客户端', role: 'client', label: 'KMP / iOS 客户端', group: 'mobile' },
  { value: 'client::鸿蒙 ArkTS 客户端', role: 'client', label: '鸿蒙 ArkTS 客户端', group: 'mobile' },
  { value: 'client::微信小程序', role: 'client', label: '微信小程序', group: 'mobile' },
  { value: 'client::Flutter 客户端', role: 'client', label: 'Flutter 客户端', group: 'mobile' },
  // Web 前端 / 桌面端
  { value: 'client::Web 前端', role: 'client', label: 'Web 前端', group: 'frontend' },
  { value: 'client::桌面客户端', role: 'client', label: '桌面客户端', group: 'frontend' },
  // 服务端 / 后端
  { value: 'server::服务端 / 后端', role: 'server', label: '服务端 / 后端', group: 'server' },
  { value: 'server::Java / Kotlin 服务端', role: 'server', label: 'Java / Kotlin 服务端', group: 'server' },
  { value: 'server::Go 服务端', role: 'server', label: 'Go 服务端', group: 'server' },
  { value: 'server::Python 服务端', role: 'server', label: 'Python 服务端', group: 'server' },
  { value: 'server::Node 服务端', role: 'server', label: 'Node 服务端', group: 'server' },
  { value: 'server::Rust 服务端', role: 'server', label: 'Rust 服务端', group: 'server' },
  // 全栈同仓
  { value: 'fullstack::全栈同仓', role: 'fullstack', label: '全栈同仓', group: 'fullstack' },
];

function findingPriorityScore(f: ReviewFinding): number {
  if (f.category === 'protected_zone') return 100;
  if (f.category === 'scope_violation') return 90;
  if (f.category === 'boundary_violation') return 85;
  if (f.category === 'contract_breaking') return 80;
  if (f.severity === 'high') return 70;
  if (f.severity === 'medium') return 45;
  return 20;
}

function findingShortTag(f: ReviewFinding): { text: string; tone: 'danger' | 'warn' | 'info' } {
  switch (f.category) {
    case 'protected_zone':
      return { text: '禁区', tone: 'danger' };
    case 'scope_violation':
      return { text: '越界', tone: 'danger' };
    case 'boundary_violation':
      return { text: '架构红线', tone: 'danger' };
    case 'contract_breaking':
      return { text: '接口破坏', tone: 'danger' };
    case 'test_integrity':
      return { text: '测试弱化', tone: 'danger' };
    case 'error_swallowing':
      return { text: '吞错风险', tone: 'warn' };
    case 'lockfile_or_deps':
      return { text: '依赖变更', tone: 'warn' };
    default:
      return f.severity === 'high'
        ? { text: '高危', tone: 'danger' }
        : { text: '提示', tone: 'warn' };
  }
}

function sortBlocksByPriority(blocks: BlockState[]): BlockState[] {
  return [...blocks].sort((a, b) => {
    const score = (x: BlockState) => {
      if (x.violations.protectedTouchCount > 0) return 100;
      if (x.violations.scopeViolationCount > 0 || x.violations.dependencyViolationCount > 0) return 90;
      if (x.riskCount > 0) return 70;
      if (x.change === 'modified') return 50;
      if (x.impacted) return 30;
      return 0;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return b.changedFiles - a.changedFiles;
  });
}

export function BlueprintView({ overview }: BlueprintViewProps) {
  const companionOverview = useReviewStore((s) => s.companionOverview);
  const scopeDrawerOpen = useReviewStore((s) => s.scopeDrawerOpen);
  const lastFixResult = useReviewStore((s) => s.lastFixResult);
  const setLastFixResult = useReviewStore((s) => s.setLastFixResult);
  const loading = useReviewStore((s) => s.loading);

  const drillDownToBlockInWorkbench = useReviewStore((s) => s.drillDownToBlockInWorkbench);
  const updateHumanVerdict = useReviewStore((s) => s.updateHumanVerdict);
  const switchProjectRole = useReviewStore((s) => s.switchProjectRole);
  const reviewLatestCommit = useReviewStore((s) => s.reviewLatestCommit);
  const openBaselineModal = useReviewStore((s) => s.openBaselineModal);
  const setScopeDrawerOpen = useReviewStore((s) => s.setScopeDrawerOpen);
  const saveBlockDecision = useReviewStore((s) => s.saveBlockDecision);
  const setActiveView = useReviewStore((s) => s.setActiveView);
  const swapWithCompanionRepository = useReviewStore((s) => s.swapWithCompanionRepository);
  const pickCompanionRepository = useReviewStore((s) => s.pickCompanionRepository);

  // 默认只展示本次真正改动的模块；已生成 AI 决策简报时默认折叠底层模块网格，聚焦高层拍板
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [showAllRisks, setShowAllRisks] = useState(false);
  const [modulesExpandedOverride, setModulesExpandedOverride] = useState<boolean | null>(null);
  const [canvasMode, setCanvasMode] = useState<'summary' | 'impact_graph'>('summary');

  const zoneCfg = overview.session.policySnapshot.config;
  const projectRole: ProjectRole =
    zoneCfg.projectRole ??
    (overview.domains.some((d) => d.id === 'frontend') &&
    overview.domains.some((d) => d.id === 'backend')
      ? 'fullstack'
      : 'client');
  const stackLabel =
    zoneCfg.projectStackLabel ??
    (projectRole === 'server'
      ? '服务端项目'
      : projectRole === 'fullstack'
        ? '全栈同仓'
        : '客户端 / 前端项目');

  // 汇总并排序当前活跃的重点风险项（排除已解决/已忽略）
  const activePriorityFindings = useMemo(() => {
    return overview.findings
      .filter(
        (f) =>
          f.lifecycleStatus !== 'resolved' &&
          f.lifecycleStatus !== 'dismissed' &&
          f.category !== 'skipped_analysis',
      )
      .sort((a, b) => findingPriorityScore(b) - findingPriorityScore(a));
  }, [overview.findings]);

  const highRiskCount = activePriorityFindings.filter(
    (f) =>
      f.severity === 'high' ||
      f.category === 'protected_zone' ||
      f.category === 'scope_violation' ||
      f.category === 'boundary_violation' ||
      f.category === 'contract_breaking',
  ).length;

  const visibleFindings = showAllRisks
    ? activePriorityFindings
    : activePriorityFindings.slice(0, 4);

  const modifiedOrImpactedBlocks = useMemo(
    () =>
      sortBlocksByPriority(
        overview.blocksState.filter((b) => b.change === 'modified' || b.impacted),
      ),
    [overview.blocksState],
  );
  const unchangedCount = overview.blocksState.length - modifiedOrImpactedBlocks.length;
  const displayedBlocks = showUnchanged
    ? sortBlocksByPriority(overview.blocksState)
    : modifiedOrImpactedBlocks;

  const unmappedFiles = overview.filesMeta.filter((f) => f.isUnmapped);
  const domainMap = useMemo(
    () => new Map(overview.domains.map((d) => [d.id, d])),
    [overview.domains],
  );

  const filesByBlock = useMemo(() => {
    const map = new Map<string, typeof overview.filesMeta>();
    for (const f of overview.filesMeta) {
      if (!f.blockId) continue;
      const list = map.get(f.blockId);
      if (list) list.push(f);
      else map.set(f.blockId, [f]);
    }
    return map;
  }, [overview.filesMeta]);

  const hasFreshAiReview =
    overview.semanticReport?.staleStatus === 'fresh' &&
    overview.semanticReport.roundId === overview.activeRound.id;
  const hasUncoveredLocalAst = overview.coverage.unsupportedLanguageFiles > 0;
  const showModulesSection =
    modulesExpandedOverride !== null ? modulesExpandedOverride : !hasFreshAiReview;
  const triageStats = useMemo(() => {
    let mustReview = 0;
    let sample = 0;
    let lowRisk = 0;
    for (const f of overview.filesMeta) {
      if (f.triageTier === 'must_review') mustReview += 1;
      else if (f.triageTier === 'low_risk_asset') lowRisk += 1;
      else sample += 1;
    }
    return { mustReview, sample, lowRisk };
  }, [overview.filesMeta]);

  const renderBlockGrid = (blocks: BlockState[], colsClass = 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3') => (
    <div className={`grid gap-3 ${colsClass}`}>
      {blocks.map((blk) => (
        <BlockCard
          key={blk.blockId}
          block={blk}
          domain={domainMap.get(blk.domainId)}
          files={filesByBlock.get(blk.blockId) ?? []}
          onOpenBlock={() => drillDownToBlockInWorkbench(blk.blockId)}
          onOpenFile={(filePath) => drillDownToBlockInWorkbench(blk.blockId, filePath)}
          onQuickApproveBlock={() => void saveBlockDecision(blk.blockId, 'accepted')}
        />
      ))}
    </div>
  );

  // 全栈同仓模式下的按端分列（仅展示有内容的栏）
  const fullstackColumns = useMemo(() => {
    if (projectRole !== 'fullstack') return null;
    const feBlocks = displayedBlocks.filter((b) => b.domainId === 'frontend');
    const contractBlocks = displayedBlocks.filter((b) => b.domainId === 'contract');
    const beBlocks = displayedBlocks.filter((b) => b.domainId === 'backend');
    const infraBlocks = displayedBlocks.filter(
      (b) => b.domainId !== 'frontend' && b.domainId !== 'contract' && b.domainId !== 'backend',
    );
    return { feBlocks, contractBlocks, beBlocks, infraBlocks };
  }, [projectRole, displayedBlocks]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 1. 顶部单行聚焦摘要条：结论 + 项目角色（可一键纠偏） + 核心动作 */}
      <div
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-subtle)',
        }}
        className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          {overview.stats.totalFiles === 0 ? (
            <StatusBadge tone="neutral">暂无变更</StatusBadge>
          ) : highRiskCount > 0 ? (
            <StatusBadge tone="danger" icon={<AlertOctagon size={12} />}>
              {highRiskCount} 项高危重点
            </StatusBadge>
          ) : !hasFreshAiReview && hasUncoveredLocalAst ? (
            <StatusBadge tone="info" icon={<Bot size={12} />}>
              待 AI 初审 · 仅完成模块归类
            </StatusBadge>
          ) : activePriorityFindings.length > 0 ? (
            <StatusBadge tone="warn" icon={<AlertTriangle size={12} />}>
              {activePriorityFindings.length} 项需留意
            </StatusBadge>
          ) : hasFreshAiReview ? (
            <StatusBadge tone="ok" icon={<CheckCircle2 size={12} />}>
              AI 已初审 · 无红线
            </StatusBadge>
          ) : (
            <StatusBadge tone="ok" icon={<CheckCircle2 size={12} />}>
              本地静态无红线
            </StatusBadge>
          )}

          {/* 核心规模数字（紧凑一行） */}
          <span style={{ color: 'var(--text-secondary)' }} className="font-mono-code text-xs">
            <strong style={{ color: 'var(--text-primary)' }}>{overview.stats.totalFiles}</strong> 文件 ·{' '}
            <span style={{ color: 'var(--diff-add-text)' }}>+{overview.stats.totalAdditions}</span>{' '}
            <span style={{ color: 'var(--diff-del-text)' }}>-{overview.stats.totalDeletions}</span>
            {overview.stats.totalFiles > 0 && (
              <span style={{ color: 'var(--text-muted)' }}>
                {' '}
                · 待审 {overview.stats.unreviewedFiles}
              </span>
            )}
          </span>

          {/* 项目端角色与技术栈识别标签（支持一键切换 Android / iOS / KMP / 鸿蒙 / 小程序 / 前端 / 服务端 / 全栈） */}
          <div
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
            }}
            className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px]"
            title="当前仓库识别的项目类型与技术栈，如识别不符可直接切换"
          >
            {projectRole === 'server' ? (
              <Server size={12} style={{ color: 'var(--domain-be)' }} />
            ) : projectRole === 'fullstack' ? (
              <Layers size={12} style={{ color: 'var(--domain-contract)' }} />
            ) : (
              <Smartphone size={12} style={{ color: 'var(--domain-fe)' }} />
            )}
            <select
              aria-label="切换当前项目类型"
              value={
                PROJECT_STACK_PRESETS.find((p) => p.label === stackLabel)?.value ??
                `${projectRole}::${stackLabel}`
              }
              disabled={loading}
              onChange={(e) => {
                const matched = PROJECT_STACK_PRESETS.find((p) => p.value === e.target.value);
                if (matched) {
                  void switchProjectRole(matched.role, matched.label);
                } else {
                  const [rawRole, rawLabel] = e.target.value.split('::');
                  void switchProjectRole(rawRole as ProjectRole, rawLabel || undefined);
                }
              }}
              style={{ color: 'var(--text-primary)' }}
              className="bg-transparent text-[11px] font-medium outline-none"
            >
              {!PROJECT_STACK_PRESETS.some((p) => p.label === stackLabel) && (
                <option
                  value={`${projectRole}::${stackLabel}`}
                  style={{ backgroundColor: 'var(--surface-panel)' }}
                >
                  {stackLabel}
                </option>
              )}
              <optgroup label="移动端 / 客户端" style={{ backgroundColor: 'var(--surface-panel)' }}>
                {PROJECT_STACK_PRESETS.filter((p) => p.group === 'mobile').map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    style={{ backgroundColor: 'var(--surface-panel)' }}
                  >
                    {opt.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="前端 / 桌面端" style={{ backgroundColor: 'var(--surface-panel)' }}>
                {PROJECT_STACK_PRESETS.filter((p) => p.group === 'frontend').map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    style={{ backgroundColor: 'var(--surface-panel)' }}
                  >
                    {opt.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="服务端 / 后端" style={{ backgroundColor: 'var(--surface-panel)' }}>
                {PROJECT_STACK_PRESETS.filter((p) => p.group === 'server').map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    style={{ backgroundColor: 'var(--surface-panel)' }}
                  >
                    {opt.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="全栈同仓" style={{ backgroundColor: 'var(--surface-panel)' }}>
                {PROJECT_STACK_PRESETS.filter((p) => p.group === 'fullstack').map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    style={{ backgroundColor: 'var(--surface-panel)' }}
                  >
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        </div>

        {/* 右侧：视图切换 + 范围白名单 + 直接看代码 */}
        <div className="flex items-center gap-2">
          <div
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
            }}
            className="inline-flex rounded border p-0.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => setCanvasMode('summary')}
              style={{
                backgroundColor:
                  canvasMode === 'summary' ? 'var(--surface-elevated)' : 'transparent',
                color: canvasMode === 'summary' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium"
            >
              <LayoutGrid size={11} />
              <span>决策简报</span>
            </button>
            <button
              type="button"
              onClick={() => setCanvasMode('impact_graph')}
              style={{
                backgroundColor:
                  canvasMode === 'impact_graph' ? 'var(--surface-elevated)' : 'transparent',
                color: canvasMode === 'impact_graph' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium"
            >
              <GitFork size={11} />
              <span>影响图谱</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setScopeDrawerOpen(!scopeDrawerOpen)}
            style={{
              backgroundColor: scopeDrawerOpen
                ? 'var(--surface-hover)'
                : 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] hover:text-[var(--text-primary)]"
            title="设置本次需求摘要、允许改动的模块白名单或查看语义报告"
          >
            <SlidersHorizontal size={11} />
            <span>
              任务范围
              {overview.session.taskScope.allowedBlockIds.length > 0
                ? ` (${overview.session.taskScope.allowedBlockIds.length})`
                : ''}
            </span>
          </button>

          <select
            aria-label="最终人工结论"
            value={overview.session.humanVerdict}
            onChange={(e) => void updateHumanVerdict(e.target.value as HumanVerdict)}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            className="rounded border px-2 py-1 text-[11px] outline-none"
          >
            {VERDICT_OPTIONS.map((opt) => (
              <option
                key={opt.value}
                value={opt.value}
                style={{ backgroundColor: 'var(--surface-panel)' }}
              >
                {opt.label}
              </option>
            ))}
          </select>

          {overview.stats.totalFiles > 0 && (
            <button
              type="button"
              onClick={() => setActiveView('workbench')}
              style={{
                backgroundColor: 'var(--surface-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--surface-hover)]"
              title="按需进入完整文件源码 Diff 工作台"
            >
              <span>按需看源码</span>
              <ArrowRight size={12} />
            </button>
          )}
        </div>
      </div>

      {/* 第 2 轮及以后（或刚完成 AI 修改）在总览页也同步展示「指定 AI 二次审核」横幅 */}
      {((lastFixResult && lastFixResult.overview.session.id === overview.session.id) ||
        (overview.activeRound.roundNumber >= 2 && overview.stats.totalFiles > 0)) && (
        <PostFixSecondReviewBanner
          result={
            lastFixResult && lastFixResult.overview.session.id === overview.session.id
              ? lastFixResult
              : null
          }
          overview={overview}
          onSelectModifiedFile={(filePath) => drillDownToBlockInWorkbench(null, filePath, null)}
          onDismiss={lastFixResult ? () => setLastFixResult(null) : undefined}
        />
      )}

      {/* 主内容区域 */}
      {canvasMode === 'impact_graph' ? (
        <ImpactGraphCanvas overview={overview} />
      ) : (
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <div className="mx-auto flex max-w-6xl flex-col gap-5">
            {/* 基线漂移 / 规则文件被改的高优先级警告 */}
            {(overview.activeRound.baselineDrift || overview.activeRound.policyChanged) && (
              <div
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)',
                }}
                className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium"
              >
                <ShieldAlert size={14} />
                {overview.activeRound.baselineDrift && (
                  <span>基线漂移：{overview.activeRound.baselineDriftDetail}</span>
                )}
                {overview.activeRound.policyChanged && (
                  <span>审查期间 .ai-review/zones.json 被改动，本轮继续沿用冻结规则。</span>
                )}
              </div>
            )}

            {/* 空状态：干净工作区一键审查最近 Commit */}
            {overview.stats.totalFiles === 0 ? (
              <div
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-default)',
                }}
                className="flex flex-col items-center justify-center rounded-lg border px-6 py-14 text-center"
              >
                <GitCommitHorizontal size={28} style={{ color: 'var(--domain-fe)' }} />
                <div style={{ color: 'var(--text-primary)' }} className="mt-3 text-sm font-semibold">
                  当前工作区没有未提交改动
                </div>
                <p style={{ color: 'var(--text-muted)' }} className="mt-1.5 max-w-md text-xs">
                  如果代码已经提交，可以直接只读审查最近一次 Commit 或任选历史提交范围（对当前分支与工作区 0 影响）。
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void reviewLatestCommit()}
                    disabled={loading}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    <GitCommitHorizontal size={14} />
                    <span>一键审查最近 1 个 Commit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openBaselineModal('commit')}
                    disabled={loading}
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="rounded-md border px-3.5 py-2 text-xs font-medium hover:bg-[var(--surface-hover)] disabled:opacity-50"
                  >
                    选择历史 Commit / 范围
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* 2. 核心主视图：AI 时代「3 分钟高层决策简报」（行为图 + AI 决策卡 + 红蓝对抗硬伤 + 契约接缝 & 场景验收） */}
                <DecisionBriefingPanel
                  overview={overview}
                  activePriorityFindings={activePriorityFindings}
                />

                {/* 未生成简报前若本地静态引擎已检出红线（如禁区/越界），直接展示可跳转条 */}
                {!hasFreshAiReview && activePriorityFindings.length > 0 && (
                  <section className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <h2
                        style={{ color: 'var(--text-primary)' }}
                        className="text-xs font-semibold tracking-wide"
                      >
                        本地静态已检出红线
                        <span
                          style={{ color: 'var(--text-muted)' }}
                          className="ml-1.5 font-normal"
                        >
                          ({activePriorityFindings.length} 项)
                        </span>
                      </h2>
                      {activePriorityFindings.length > 4 && (
                        <button
                          type="button"
                          onClick={() => setShowAllRisks((v) => !v)}
                          style={{ color: 'var(--domain-fe)' }}
                          className="inline-flex items-center gap-1 text-[11px] hover:underline"
                        >
                          {showAllRisks ? (
                            <>
                              收起 <ChevronUp size={12} />
                            </>
                          ) : (
                            <>
                              展开全部 {activePriorityFindings.length} 项 <ChevronDown size={12} />
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    <div
                      style={{
                        backgroundColor: 'var(--surface-panel)',
                        borderColor: 'var(--border-default)',
                      }}
                      className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-lg border"
                    >
                      {visibleFindings.map((f) => {
                        const tag = findingShortTag(f);
                        return (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                              if (f.filePath) {
                                drillDownToBlockInWorkbench(
                                  f.blockId ?? null,
                                  f.filePath,
                                  f.lineNumber ?? null,
                                );
                              } else {
                                setActiveView('workbench');
                              }
                            }}
                            className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-xs transition-colors hover:bg-[var(--surface-elevated)]"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <StatusBadge tone={tag.tone}>{tag.text}</StatusBadge>
                              <span
                                style={{ color: 'var(--text-primary)' }}
                                className="truncate font-medium"
                              >
                                {f.title}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {f.filePath && (
                                <span
                                  style={{ color: 'var(--text-muted)' }}
                                  className="font-mono-code hidden max-w-64 truncate text-[11px] sm:inline"
                                >
                                  {f.filePath}
                                  {f.lineNumber ? `:${f.lineNumber}` : ''}
                                </span>
                              )}
                              <ArrowRight size={13} style={{ color: 'var(--text-muted)' }} />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* 3. 辅助参考：改动模块分布（生成决策简报后默认收起，避免回到文件级焦虑；需要时一键展开） */}
                <section className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setModulesExpandedOverride(!showModulesSection)}
                        style={{ color: 'var(--text-primary)' }}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold hover:opacity-85"
                      >
                        {showModulesSection ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        <span>
                          {companionOverview
                            ? `双仓联动改动总览（${overview.repository.name} ↔ ${companionOverview.repository.name}）`
                            : `涉及改动模块分布（${modifiedOrImpactedBlocks.length} 个模块 · ${overview.stats.totalFiles} 文件）`}
                        </span>
                      </button>
                      <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                        高关注 {triageStats.mustReview} · 常规 {triageStats.sample} · 低风险资源{' '}
                        {triageStats.lowRisk}
                      </span>
                      {overview.coverage.skippedFileCount > 0 && (
                        <StatusBadge tone="warn">
                          {overview.coverage.skippedFileCount} 个大文件/二进制跳过文本 Diff
                        </StatusBadge>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      {!companionOverview && projectRole !== 'fullstack' && (
                        <button
                          type="button"
                          onClick={() => void pickCompanionRepository()}
                          style={{ color: 'var(--text-muted)' }}
                          className="inline-flex items-center gap-1 text-[11px] hover:text-[var(--text-primary)]"
                        >
                          <Link2 size={11} />
                          <span>关联{projectRole === 'client' ? '服务端' : '客户端'}仓联审</span>
                        </button>
                      )}
                      {showModulesSection && unchangedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowUnchanged((v) => !v)}
                          style={{ color: 'var(--text-muted)' }}
                          className="text-[11px] hover:text-[var(--text-primary)]"
                        >
                          {showUnchanged
                            ? '隐藏未改动模块'
                            : `显示其余 ${unchangedCount} 个未改动模块`}
                        </button>
                      )}
                    </div>
                  </div>

                  {showModulesSection && (
                    <>

                  {/* 布局 A：双仓联审（客户端仓 ↔ 服务端仓并排） */}
                  {companionOverview ? (
                    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                      {/* 左栏：当前主审仓库 */}
                      <div
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-default)',
                        }}
                        className="flex flex-col gap-3 rounded-lg border p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <StatusBadge tone={projectRole === 'server' ? 'be' : 'fe'}>
                              {stackLabel}
                            </StatusBadge>
                            <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                              {overview.repository.name}（主审）
                            </span>
                          </div>
                          <span style={{ color: 'var(--text-muted)' }} className="font-mono-code text-[11px]">
                            {overview.stats.totalFiles} 文件
                          </span>
                        </div>
                        {renderBlockGrid(displayedBlocks, 'grid-cols-1')}
                      </div>

                      {/* 右栏：关联对端仓库 */}
                      <div
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-default)',
                        }}
                        className="flex flex-col gap-3 rounded-lg border p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <StatusBadge
                              tone={companionOverview.projectRole === 'server' ? 'be' : 'fe'}
                            >
                              {companionOverview.projectStackLabel}
                            </StatusBadge>
                            <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                              {companionOverview.repository.name}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void swapWithCompanionRepository()}
                            style={{
                              backgroundColor: 'var(--surface-elevated)',
                              borderColor: 'var(--border-default)',
                              color: 'var(--text-primary)',
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] hover:bg-[var(--surface-hover)]"
                          >
                            <ArrowLeftRight size={11} />
                            <span>切入审查此仓</span>
                          </button>
                        </div>

                        <div style={{ color: 'var(--text-muted)' }} className="font-mono-code text-[11px]">
                          {companionOverview.fromSnapshotLabel} → {companionOverview.toSnapshotLabel} ·{' '}
                          {companionOverview.totalFiles} 文件 (
                          <span style={{ color: 'var(--diff-add-text)' }}>
                            +{companionOverview.totalAdditions}
                          </span>{' '}
                          <span style={{ color: 'var(--diff-del-text)' }}>
                            -{companionOverview.totalDeletions}
                          </span>
                          )
                          {companionOverview.highRiskCount > 0 && (
                            <span style={{ color: 'var(--status-danger)' }}>
                              {' '}
                              · {companionOverview.highRiskCount} 高危
                            </span>
                          )}
                        </div>

                        {companionOverview.modifiedBlocks.length === 0 ? (
                          <div
                            style={{
                              backgroundColor: 'var(--surface-inset)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-muted)',
                            }}
                            className="rounded border p-4 text-center text-xs"
                          >
                            对端仓库当前视角下暂无改动（点击右上角「切入审查此仓」可审查其最近 Commit）。
                          </div>
                        ) : (
                          <div className="flex flex-col gap-2">
                            {companionOverview.modifiedBlocks.map((mb) => (
                              <button
                                key={mb.blockId}
                                type="button"
                                onClick={() => void swapWithCompanionRepository()}
                                style={{
                                  backgroundColor: mb.hasDanger
                                    ? 'var(--status-danger-bg)'
                                    : 'var(--surface-elevated)',
                                  borderColor: mb.hasDanger
                                    ? 'var(--status-danger-border)'
                                    : 'var(--border-subtle)',
                                }}
                                className="flex flex-col gap-1 rounded-md border p-3 text-left transition-colors hover:border-[var(--border-strong)]"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                                    {mb.blockName}
                                  </span>
                                  <span className="font-mono-code text-[11px]">
                                    {mb.changedFiles} 文件 ·{' '}
                                    <span style={{ color: 'var(--diff-add-text)' }}>+{mb.additions}</span>{' '}
                                    <span style={{ color: 'var(--diff-del-text)' }}>-{mb.deletions}</span>
                                  </span>
                                </div>
                                {mb.sampleFiles.length > 0 && (
                                  <div style={{ color: 'var(--text-muted)' }} className="font-mono-code truncate text-[10px]">
                                    {mb.sampleFiles.join(' · ')}
                                  </div>
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : projectRole === 'fullstack' && fullstackColumns ? (
                    /* 布局 B：真实全栈同仓（按前端 / 共享契约 / 服务端分栏，自动隐藏空栏） */
                    <div className="flex flex-col gap-4">
                      <div
                        className={`grid items-start gap-4 ${
                          fullstackColumns.contractBlocks.length > 0
                            ? 'grid-cols-1 lg:grid-cols-[minmax(0,1fr)_240px_minmax(0,1fr)]'
                            : 'grid-cols-1 lg:grid-cols-2'
                        }`}
                      >
                        {fullstackColumns.feBlocks.length > 0 && (
                          <div className="flex flex-col gap-2">
                            <div className="flex items-center gap-2">
                              <StatusBadge tone="fe">前端侧</StatusBadge>
                              <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                                {fullstackColumns.feBlocks.length} 个模块
                              </span>
                            </div>
                            {renderBlockGrid(fullstackColumns.feBlocks, 'grid-cols-1')}
                          </div>
                        )}

                        {fullstackColumns.contractBlocks.length > 0 && (
                          <div className="flex flex-col gap-2">
                            <div className="flex items-center gap-2">
                              <StatusBadge tone="contract">共享契约</StatusBadge>
                            </div>
                            {renderBlockGrid(fullstackColumns.contractBlocks, 'grid-cols-1')}
                          </div>
                        )}

                        {fullstackColumns.beBlocks.length > 0 && (
                          <div className="flex flex-col gap-2">
                            <div className="flex items-center gap-2">
                              <StatusBadge tone="be">服务端侧</StatusBadge>
                              <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                                {fullstackColumns.beBlocks.length} 个模块
                              </span>
                            </div>
                            {renderBlockGrid(fullstackColumns.beBlocks, 'grid-cols-1')}
                          </div>
                        )}
                      </div>

                      {fullstackColumns.infraBlocks.length > 0 && (
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center gap-2">
                            <StatusBadge tone="infra">配置与测试</StatusBadge>
                          </div>
                          {renderBlockGrid(fullstackColumns.infraBlocks, 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3')}
                        </div>
                      )}
                    </div>
                  ) : (
                    /* 布局 C：单端仓（纯客户端 或 纯服务端），清爽平铺网格，无任何假前后端分栏 */
                    renderBlockGrid(displayedBlocks)
                  )}

                  {/* 未归类文件提示（仅在确实存在时显示） */}
                  {unmappedFiles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => drillDownToBlockInWorkbench('__unmapped__')}
                      style={{
                        backgroundColor: 'var(--status-warn-bg)',
                        borderColor: 'var(--status-warn-border)',
                        color: 'var(--status-warn)',
                      }}
                      className="flex items-center justify-between rounded-md border px-3.5 py-2 text-left text-xs hover:opacity-95"
                    >
                      <span>
                        另有 <strong>{unmappedFiles.length}</strong> 个改动文件未归属任何模块（点击直接查看 Diff）
                      </span>
                      <ArrowRight size={13} />
                    </button>
                  )}
                    </>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      )}

      {/* 按需滑出的右侧抽屉：任务范围白名单 & 语义洞察（平时收起不占空间） */}
      {scopeDrawerOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/40"
          onClick={() => setScopeDrawerOpen(false)}
        >
          <div
            className="flex h-full"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative flex h-full">
              <button
                type="button"
                onClick={() => setScopeDrawerOpen(false)}
                aria-label="关闭范围抽屉"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-muted)',
                }}
                className="absolute top-2.5 right-2.5 z-10 rounded border p-1 hover:text-[var(--text-primary)]"
              >
                <X size={13} />
              </button>
              <BlockInspector overview={overview} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
