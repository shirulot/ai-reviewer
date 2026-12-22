/**
 * 视图 2：聚焦审阅台（L2 -> L3 Focused Review Workbench）
 * Phase 2 完整形态：
 * - 顶部保留紧凑区片快捷条（与蓝图总览双向保持上下文）
 * - 左侧支持 3 种审查视图切换：「区片文件」｜「风险切片 (N)」｜「契约变更 (M)」
 * - 右侧呈现证据化 Finding 卡片（支持单条 Finding 级生命周期流转与锚点状态展示）+ 按需 Diff（支持行号高亮）+ 文件级批注栏
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  EyeOff,
  FileCode2,
  FileWarning,
  GitCommitHorizontal,
  Loader2,
  Lock,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StopCircle,
  X,
} from 'lucide-react';
import type {
  AnchorMatchStatus,
  DecisionStatus,
  FileDiffMeta,
  FindingLifecycleStatus,
  LocalCliToolId,
  LocalCliToolStatus,
  ReviewFinding,
  ReviewOverviewPayload,
  ReworkItem,
} from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { domainAccentToTone, StatusBadge } from '../../components/Badge';
import { PostFixSecondReviewBanner } from '../../components/PostFixSecondReviewBanner';
import { useReviewStore, type WorkbenchLeftTab } from '../../store/useReviewStore';
import { DiffViewer } from './DiffViewer';

interface WorkbenchViewProps {
  overview: ReviewOverviewPayload;
}

const ANCHOR_LABELS: Partial<Record<AnchorMatchStatus, { text: string; tone: 'ok' | 'warn' | 'danger' | 'info' }>> = {
  pending_verify: { text: '待验证修复', tone: 'info' },
  still_present: { text: '返工未改·仍存在', tone: 'danger' },
  stale: { text: '内容已变·需重审', tone: 'warn' },
  ambiguous: { text: '路径歧义·须复核', tone: 'danger' },
  exact: { text: '未变·已继承', tone: 'ok' },
  migrated: { text: '锚点迁移继承', tone: 'ok' },
};

const DECISION_LABELS: Record<DecisionStatus, { text: string; tone: 'neutral' | 'ok' | 'warn' | 'danger' }> = {
  unreviewed: { text: '待审', tone: 'neutral' },
  accepted: { text: '已认可', tone: 'ok' },
  dismissed: { text: '已忽略', tone: 'neutral' },
  risk_accepted: { text: '接受风险', tone: 'warn' },
  rework_requested: { text: '要求返工', tone: 'danger' },
};

const LIFECYCLE_LABELS: Record<
  FindingLifecycleStatus,
  { text: string; tone: 'neutral' | 'ok' | 'warn' | 'danger' | 'info' }
> = {
  open: { text: '待审', tone: 'neutral' },
  rework_requested: { text: '要求返工', tone: 'danger' },
  pending_verify: { text: '待验证修复', tone: 'info' },
  resolved: { text: '已解决', tone: 'ok' },
  still_present: { text: '仍存在', tone: 'danger' },
  reopened: { text: '复现', tone: 'danger' },
  unverified: { text: '未验证', tone: 'warn' },
  dismissed: { text: '已忽略', tone: 'neutral' },
  risk_accepted: { text: '接受风险', tone: 'warn' },
};

const PREFERRED_FIX_CLI_KEY = 'ai-review:preferred-fix-cli';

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

function findingToReasonCategory(finding: ReviewFinding): ReworkItem['reasonCategory'] {
  if (finding.category === 'protected_zone') return 'protected_zone';
  if (finding.category === 'scope_violation' || finding.category === 'boundary_violation') {
    return 'out_of_scope';
  }
  return 'logic_issue';
}

export function WorkbenchView({ overview }: WorkbenchViewProps) {
  const workbenchBlockFilter = useReviewStore((s) => s.workbenchBlockFilter);
  const workbenchOnlyUnreviewed = useReviewStore((s) => s.workbenchOnlyUnreviewed);
  const workbenchLeftTab = useReviewStore((s) => s.workbenchLeftTab);
  const selectedFilePath = useReviewStore((s) => s.selectedFilePath);
  const focusedLineNumber = useReviewStore((s) => s.focusedLineNumber);
  const diffLayout = useReviewStore((s) => s.diffLayout);
  const diffDetail = useReviewStore((s) => s.diffDetail);
  const diffLoading = useReviewStore((s) => s.diffLoading);
  const lastFixResult = useReviewStore((s) => s.lastFixResult);

  const setActiveView = useReviewStore((s) => s.setActiveView);
  const setWorkbenchBlockFilter = useReviewStore((s) => s.setWorkbenchBlockFilter);
  const setWorkbenchOnlyUnreviewed = useReviewStore((s) => s.setWorkbenchOnlyUnreviewed);
  const setWorkbenchLeftTab = useReviewStore((s) => s.setWorkbenchLeftTab);
  const selectFileForDiff = useReviewStore((s) => s.selectFileForDiff);
  const setDiffLayout = useReviewStore((s) => s.setDiffLayout);
  const saveFileDecision = useReviewStore((s) => s.saveFileDecision);
  const updateFindingStatus = useReviewStore((s) => s.updateFindingStatus);
  const updateHumanVerdict = useReviewStore((s) => s.updateHumanVerdict);
  const addReworkItem = useReviewStore((s) => s.addReworkItem);
  const setReworkDrawerOpen = useReviewStore((s) => s.setReworkDrawerOpen);
  const setSemanticModalOpen = useReviewStore((s) => s.setSemanticModalOpen);
  const setLastFixResult = useReviewStore((s) => s.setLastFixResult);
  const applyLoadedOverviewExternally = useReviewStore((s) => s.applyLoadedOverviewExternally);
  const showToast = useReviewStore((s) => s.showToast);

  const [noteDraft, setNoteDraft] = useState('');
  const [risksExpanded, setRisksExpanded] = useState(false);
  const [secondReviewDismissedRoundId, setSecondReviewDismissedRoundId] = useState<string | null>(
    null,
  );
  const [forceShowSecondReviewBar, setForceShowSecondReviewBar] = useState(false);

  // 本机官方 CLI 立即修改状态（与修改池并存：既可立即单条修改，也可加入修改池一起提交）
  const [cliTools, setCliTools] = useState<LocalCliToolStatus[]>([]);
  const [selectedFixCli, setSelectedFixCli] = useState<LocalCliToolId>('agy');
  const [fixingTargetLabel, setFixingTargetLabel] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);

  useEffect(() => {
    void getDesktopBridge()
      .listLocalCliTools()
      .then((tools) => {
        setCliTools(tools);
        const saved = window.localStorage.getItem(PREFERRED_FIX_CLI_KEY) as LocalCliToolId | null;
        if (saved && tools.some((t) => t.id === saved && t.installed)) {
          setSelectedFixCli(saved);
          return;
        }
        const preferred =
          tools.find((t) => t.id === 'agy' && t.installed) ??
          tools.find((t) => t.id === 'codex' && t.installed) ??
          tools.find((t) => t.id === 'dsh' && t.installed) ??
          tools.find((t) => t.installed) ??
          tools[0];
        if (preferred) setSelectedFixCli(preferred.id);
      })
      .catch(() => undefined);
  }, []);

  const handleSelectFixCli = (toolId: LocalCliToolId) => {
    setSelectedFixCli(toolId);
    try {
      window.localStorage.setItem(PREFERRED_FIX_CLI_KEY, toolId);
    } catch {
      // ignore
    }
  };

  // 切换文件时自动收起风险详情，保持默认大视野看代码
  useEffect(() => {
    setRisksExpanded(false);
  }, [selectedFilePath]);

  // 切换轮次时自动重新展开新轮次的二次审核入口
  useEffect(() => {
    setSecondReviewDismissedRoundId(null);
    setForceShowSecondReviewBar(false);
  }, [overview.activeRound.id]);

  const filteredFiles = useMemo(() => {
    return overview.filesMeta.filter((f) => {
      if (workbenchBlockFilter === '__unmapped__' && !f.isUnmapped) return false;
      if (workbenchBlockFilter && workbenchBlockFilter !== '__unmapped__' && f.blockId !== workbenchBlockFilter) {
        return false;
      }
      if (
        workbenchOnlyUnreviewed &&
        f.decisionStatus !== 'unreviewed' &&
        f.decisionStatus !== 'rework_requested'
      ) {
        return false;
      }
      return true;
    });
  }, [overview.filesMeta, workbenchBlockFilter, workbenchOnlyUnreviewed]);

  const filteredFindings = useMemo(() => {
    return overview.findings.filter((f) => {
      if (
        f.lifecycleStatus === 'resolved' ||
        f.lifecycleStatus === 'dismissed' ||
        f.lifecycleStatus === 'risk_accepted'
      ) {
        return false;
      }
      if (workbenchBlockFilter === '__unmapped__' && f.blockId !== null) return false;
      if (workbenchBlockFilter && workbenchBlockFilter !== '__unmapped__' && f.blockId !== workbenchBlockFilter) {
        return false;
      }
      return true;
    });
  }, [overview.findings, workbenchBlockFilter]);

  const activeFile: FileDiffMeta | null = useMemo(() => {
    return (
      filteredFiles.find((f) => f.path === selectedFilePath) ??
      overview.filesMeta.find((f) => f.path === selectedFilePath) ??
      filteredFiles[0] ??
      null
    );
  }, [filteredFiles, overview.filesMeta, selectedFilePath]);

  useEffect(() => {
    if (activeFile && activeFile.path !== selectedFilePath) {
      void selectFileForDiff(activeFile.path);
    }
  }, [activeFile, selectedFilePath, selectFileForDiff]);

  useEffect(() => {
    setNoteDraft(activeFile?.decisionNote ?? '');
  }, [activeFile?.path, activeFile?.decisionNote]);

  const groupedFiles = useMemo(() => {
    const groups: Array<{
      key: string;
      label: string;
      shortLabel: string;
      accent: 'fe' | 'contract' | 'be' | 'infra' | 'custom';
      files: FileDiffMeta[];
    }> = [];
    for (const dom of overview.domains) {
      const list = filteredFiles.filter((f) => f.domainId === dom.id);
      if (list.length > 0) {
        groups.push({
          key: dom.id,
          label: dom.name,
          shortLabel: dom.shortLabel,
          accent: dom.accentToken,
          files: list,
        });
      }
    }
    const unmapped = filteredFiles.filter((f) => f.isUnmapped);
    if (unmapped.length > 0) {
      groups.push({
        key: '__unmapped__',
        label: '未归类文件',
        shortLabel: 'UNMAPPED',
        accent: 'custom',
        files: unmapped,
      });
    }
    return groups;
  }, [filteredFiles, overview.domains]);

  const activeFindings: ReviewFinding[] = activeFile
    ? overview.findings.filter(
        (item) =>
          item.filePath === activeFile.path &&
          item.lifecycleStatus !== 'resolved' &&
          item.lifecycleStatus !== 'dismissed' &&
          item.lifecycleStatus !== 'risk_accepted',
      )
    : [];

  const totalUnresolvedFindings = useMemo(
    () =>
      overview.findings.filter(
        (f) =>
          f.lifecycleStatus !== 'resolved' &&
          f.lifecycleStatus !== 'dismissed' &&
          f.lifecycleStatus !== 'risk_accepted' &&
          f.category !== 'skipped_analysis',
      ).length,
    [overview.findings],
  );

  const modifiedBlocks = overview.blocksState.filter((b) => b.change === 'modified');
  const reviewedCount = overview.filesMeta.filter((f) => f.decisionStatus !== 'unreviewed').length;
  const totalCount = overview.filesMeta.length;
  const roundAllCleared =
    totalCount > 0 &&
    overview.stats.unreviewedFiles === 0 &&
    overview.stats.reworkOpenCount === 0 &&
    totalUnresolvedFindings === 0;
  const openPoolItems = useMemo(
    () => overview.reworkItems.filter((i) => i.status !== 'resolved'),
    [overview.reworkItems],
  );
  const poolCount = overview.stats.reworkOpenCount;
  const primaryCliTools = useMemo(() => cliTools.filter((t) => t.group !== 'other'), [cliTools]);
  const otherCliTools = useMemo(() => cliTools.filter((t) => t.group === 'other'), [cliTools]);
  const selectedFixCliStatus = cliTools.find((t) => t.id === selectedFixCli);
  const fixCliLabel = shortCliName(selectedFixCli);

  const sanitizeUserNote = (raw: string): string => {
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed === '整块快速审阅放行' ||
      trimmed.endsWith('上轮备注：整块快速审阅放行')
    ) {
      return '';
    }
    return trimmed;
  };

  /** 立即调用选定的本机 AI 修改当前风险或当前文件（修改完自动切至下一轮 Diff，可在上方指定 AI 二审） */
  const handleRunImmediateFix = async (finding?: ReviewFinding) => {
    if (!activeFile || fixingTargetLabel) return;
    const customNote = sanitizeUserNote(noteDraft);
    const targetPath = finding?.filePath || activeFile.path;

    let instruction = '';
    if (finding) {
      const base = finding.riskExplanation || finding.observableFact || finding.title;
      instruction = customNote ? `${base}\n补充修改要求：${customNote}` : base;
    } else if (customNote) {
      const openFileFindings = activeFindings.filter(
        (f) => f.lifecycleStatus !== 'resolved' && f.lifecycleStatus !== 'dismissed',
      );
      instruction =
        openFileFindings.length > 0
          ? `${customNote}\n\n（该文件同时存在以下待修风险供参考：${openFileFindings
              .slice(0, 3)
              .map((f) => `${f.title}${f.lineNumber ? ` L${f.lineNumber}` : ''}`)
              .join('；')}）`
          : customNote;
    } else {
      const openFileFindings = activeFindings.filter(
        (f) => f.lifecycleStatus !== 'resolved' && f.lifecycleStatus !== 'dismissed',
      );
      if (openFileFindings.length === 0) {
        showToast('info', '请先在底部输入框填写修改意见，再点击让 AI 修改');
        return;
      }
      instruction = openFileFindings
        .map(
          (f, idx) =>
            `${idx + 1}. ${f.title}${f.lineNumber ? ` (L${f.lineNumber})` : ''}：${f.riskExplanation || f.observableFact}`,
        )
        .join('\n');
    }

    setFixError(null);
    setFixingTargetLabel(`${targetPath}${finding?.lineNumber ? `:L${finding.lineNumber}` : ''}`);

    try {
      const res = await getDesktopBridge().executeLocalCliFix({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        toolId: selectedFixCli,
        filePath: targetPath,
        lineNumber: finding?.lineNumber ?? focusedLineNumber ?? null,
        instruction,
        finding: finding
          ? {
              id: finding.id,
              title: finding.title,
              observableFact: finding.observableFact,
              riskExplanation: finding.riskExplanation,
              ruleId: finding.ruleId,
              anchorKey: finding.anchor?.anchorKey,
              symbolPath: finding.anchor?.symbolPath,
              normalizedSnippetHash: finding.anchor?.normalizedSnippetHash,
              contextHash: finding.anchor?.contextHash,
            }
          : undefined,
      });

      applyLoadedOverviewExternally(res.overview);
      setLastFixResult(res);

      if (res.didModifyFiles) {
        if (customNote) setNoteDraft('');
        const nextFocusPath = res.modifiedFiles.includes(targetPath)
          ? targetPath
          : (res.modifiedFiles[0] ?? targetPath);
        setWorkbenchBlockFilter(null);
        void selectFileForDiff(nextFocusPath, finding?.lineNumber ?? null);
        showToast(
          'success',
          `${fixCliLabel} 修改完成，已自动切至最新 Diff，可直接在上方指定 AI 二审`,
        );
      } else {
        showToast('info', `${fixCliLabel} 已完成回复，未检测到磁盘文件变更`);
      }
    } catch (err) {
      setFixError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingTargetLabel(null);
    }
  };

  const handleCancelImmediateFix = async () => {
    await getDesktopBridge().cancelLlmAnalysis(overview.session.id);
    setFixingTargetLabel(null);
  };

  const renderCliSelectOptions = () => (
    <>
      <optgroup label="常用本机 AI" style={{ backgroundColor: 'var(--surface-panel)' }}>
        {(primaryCliTools.length > 0
          ? primaryCliTools
          : [
              { id: 'agy' as const, installed: true },
              { id: 'codex' as const, installed: true },
              { id: 'dsh' as const, installed: true },
            ]
        ).map((t) => (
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

  const isFindingInPool = (finding: ReviewFinding): boolean => {
    const targetPath = finding.filePath || activeFile?.path || null;
    return openPoolItems.some(
      (item) => item.filePath === targetPath && item.instruction.includes(finding.title),
    );
  };

  /** 把单条风险或底部输入的修改意见放入「修改池」，稍后在修改池里选 AI 一起提交 */
  const handleAddToFixPool = async (finding?: ReviewFinding) => {
    if (!activeFile) return;
    const customNote = sanitizeUserNote(noteDraft);

    if (finding) {
      const targetPath = finding.filePath || activeFile.path;
      const baseDesc = finding.riskExplanation || finding.observableFact || '';
      const instruction = customNote
        ? `【${finding.title}】${baseDesc}\n补充意见：${customNote}`
        : baseDesc
          ? `【${finding.title}】${baseDesc}`
          : finding.title;
      await addReworkItem({
        blockId: finding.blockId ?? activeFile.blockId,
        filePath: targetPath,
        lineRange: finding.lineNumber ? `L${finding.lineNumber}` : undefined,
        reasonCategory: findingToReasonCategory(finding),
        instruction,
      });
      if (customNote) setNoteDraft('');
      return;
    }

    if (customNote) {
      await addReworkItem({
        blockId: activeFile.blockId,
        filePath: activeFile.path,
        lineRange: focusedLineNumber ? `L${focusedLineNumber}` : undefined,
        reasonCategory: activeFile.isProtectedTouch
          ? 'protected_zone'
          : activeFile.isOutOfScope
            ? 'out_of_scope'
            : 'logic_issue',
        instruction: customNote,
      });
      setNoteDraft('');
      return;
    }

    const openFileFindings = activeFindings.filter(
      (f) => f.lifecycleStatus !== 'resolved' && f.lifecycleStatus !== 'dismissed',
    );
    if (openFileFindings.length === 0) {
      showToast('info', '请先在左侧输入框填写修改意见，再加入修改池');
      return;
    }

    for (const f of openFileFindings) {
      if (isFindingInPool(f)) continue;
      const baseDesc = f.riskExplanation || f.observableFact || '';
      await addReworkItem({
        blockId: f.blockId ?? activeFile.blockId,
        filePath: f.filePath || activeFile.path,
        lineRange: f.lineNumber ? `L${f.lineNumber}` : undefined,
        reasonCategory: findingToReasonCategory(f),
        instruction: baseDesc ? `【${f.title}】${baseDesc}` : f.title,
      });
    }
  };

  const handleDecision = async (status: DecisionStatus) => {
    if (!activeFile) return;
    await saveFileDecision(activeFile.path, status, noteDraft);
    const latest = useReviewStore.getState().overview;
    const idx = filteredFiles.findIndex((f) => f.path === activeFile.path);
    const nextUnreviewed =
      filteredFiles.slice(idx + 1).find((f) => f.decisionStatus === 'unreviewed') ??
      filteredFiles[idx + 1];
    if (nextUnreviewed && status !== 'rework_requested') {
      void selectFileForDiff(nextUnreviewed.path);
      return;
    }
    if (
      latest &&
      status !== 'rework_requested' &&
      latest.stats.totalFiles > 0 &&
      latest.stats.unreviewedFiles === 0 &&
      latest.stats.reworkOpenCount === 0
    ) {
      showToast('success', '本轮全部文件已审阅完成！可在上方标记「任务通过」或返回总览');
    }
  };

  const tabButton = (id: WorkbenchLeftTab, label: string, count: number) => {
    const active = workbenchLeftTab === id;
    return (
      <button
        type="button"
        onClick={() => setWorkbenchLeftTab(id)}
        style={{
          borderColor: active ? 'var(--accent-primary)' : 'transparent',
          color: active ? 'var(--text-primary)' : 'var(--text-muted)',
        }}
        className="flex-1 border-b-2 py-2 text-[11px] font-medium transition-colors"
      >
        {label} <span className="tabular-nums opacity-80">({count})</span>
      </button>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 顶部紧凑区片快捷条 */}
      <div
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-subtle)',
        }}
        className="flex items-center justify-between gap-3 border-b px-3 py-2"
      >
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveView('blueprint')}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[11px] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft size={12} />
            <span>返回总览</span>
          </button>

          <button
            type="button"
            onClick={() => setWorkbenchBlockFilter(null)}
            style={{
              backgroundColor: workbenchBlockFilter === null ? 'var(--accent-primary)' : 'var(--surface-inset)',
              borderColor: workbenchBlockFilter === null ? 'var(--accent-primary)' : 'var(--border-default)',
              color: workbenchBlockFilter === null ? 'var(--accent-primary-text)' : 'var(--text-secondary)',
            }}
            className="shrink-0 rounded border px-2 py-1 text-[11px] font-medium"
          >
            全部 ({overview.filesMeta.length})
          </button>

          {modifiedBlocks.map((blk) => {
            const active = workbenchBlockFilter === blk.blockId;
            const danger =
              blk.violations.protectedTouchCount > 0 ||
              blk.violations.scopeViolationCount > 0 ||
              blk.violations.dependencyViolationCount > 0;
            return (
              <button
                key={blk.blockId}
                type="button"
                onClick={() => setWorkbenchBlockFilter(active ? null : blk.blockId)}
                style={{
                  backgroundColor: active
                    ? 'var(--surface-hover)'
                    : danger
                      ? 'var(--status-danger-bg)'
                      : 'var(--surface-inset)',
                  borderColor: active
                    ? 'var(--accent-primary)'
                    : danger
                      ? 'var(--status-danger-border)'
                      : 'var(--border-default)',
                  color: danger ? 'var(--status-danger)' : 'var(--text-primary)',
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[11px]"
              >
                {blk.violations.protectedTouchCount > 0 && <Lock size={10} />}
                <span>{blk.blockName}</span>
                <span className="tabular-nums opacity-75">({blk.changedFiles})</span>
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-2.5 text-xs">
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
            <input
              type="checkbox"
              checked={workbenchOnlyUnreviewed}
              onChange={(e) => setWorkbenchOnlyUnreviewed(e.target.checked)}
            />
            <span style={{ color: 'var(--text-secondary)' }}>仅看未审/活跃</span>
          </label>
          <span style={{ color: 'var(--text-muted)' }} className="tabular-nums text-[11px]">
            已审 {reviewedCount}/{totalCount}
          </span>
          <button
            type="button"
            onClick={() => {
              if (overview.activeRound.roundNumber >= 2 || lastFixResult) {
                setSecondReviewDismissedRoundId(null);
                setForceShowSecondReviewBar(true);
              } else {
                setSemanticModalOpen(true);
              }
            }}
            style={{
              backgroundColor:
                overview.activeRound.roundNumber >= 2
                  ? 'var(--accent-primary)'
                  : 'var(--surface-elevated)',
              borderColor:
                overview.activeRound.roundNumber >= 2
                  ? 'var(--accent-primary)'
                  : 'var(--border-default)',
              color:
                overview.activeRound.roundNumber >= 2
                  ? 'var(--accent-primary-text)'
                  : 'var(--text-primary)',
            }}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
            title={
              overview.activeRound.roundNumber >= 2
                ? '指定 AI 对本轮修改执行二次审核'
                : '调用 AI 对当前改动执行语义初审'
            }
          >
            <ShieldCheck size={12} />
            <span>{overview.activeRound.roundNumber >= 2 ? 'AI 二次审核' : 'AI 初审'}</span>
          </button>
        </div>
      </div>

      {/* 主双栏 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧精简导航：改动文件 / 重点风险（仅存在契约变更时显示契约标签） */}
        <aside
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex w-72 shrink-0 flex-col overflow-hidden border-r"
        >
          <div style={{ borderColor: 'var(--border-subtle)' }} className="flex border-b px-1">
            {tabButton('files', '改动文件', filteredFiles.length)}
            {tabButton('risks', '重点风险', filteredFindings.length)}
            {overview.impactGraph.contractChanges.length > 0 &&
              tabButton('contracts', '契约变更', overview.impactGraph.contractChanges.length)}
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {/* 模式 A：按前后端大域分组文件列表 */}
            {workbenchLeftTab === 'files' &&
              (groupedFiles.length === 0 ? (
                <div style={{ color: 'var(--text-muted)' }} className="p-4 text-center text-xs">
                  当前筛选条件下没有文件
                </div>
              ) : (
                groupedFiles.map((group) => (
                  <div key={group.key} className="mb-3">
                    <div className="mb-1 flex items-center justify-between px-1.5">
                      <div className="flex items-center gap-1.5">
                        <StatusBadge tone={domainAccentToTone(group.accent)}>
                          {group.shortLabel}
                        </StatusBadge>
                        <span style={{ color: 'var(--text-muted)' }} className="text-[11px] font-medium">
                          {group.label}
                        </span>
                      </div>
                      <span style={{ color: 'var(--text-muted)' }} className="tabular-nums text-[10px]">
                        {group.files.length}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1">
                      {group.files.map((file) => {
                        const selected = activeFile?.path === file.path;
                        const decMeta = DECISION_LABELS[file.decisionStatus];
                        const anchorMeta = ANCHOR_LABELS[file.anchorStatus];
                        return (
                          <button
                            key={file.fileKey}
                            type="button"
                            onClick={() => void selectFileForDiff(file.path, null)}
                            style={{
                              backgroundColor: selected ? 'var(--surface-elevated)' : 'transparent',
                              borderColor: selected ? 'var(--accent-primary)' : 'transparent',
                            }}
                            className="flex flex-col gap-1 rounded border px-2 py-2 text-left transition-colors hover:bg-[var(--surface-elevated)]"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <FileCode2
                                  size={13}
                                  style={{
                                    color:
                                      file.isProtectedTouch || file.isOutOfScope || file.signalCount > 0
                                        ? 'var(--status-danger)'
                                        : 'var(--text-muted)',
                                  }}
                                  className="shrink-0"
                                />
                                <span
                                  style={{ color: 'var(--text-primary)' }}
                                  className="font-mono-code truncate text-[11px] font-medium"
                                  title={file.path}
                                >
                                  {file.path.split('/').pop()}
                                </span>
                              </span>

                              <span className="font-mono-code shrink-0 text-[10px]">
                                <span style={{ color: 'var(--diff-add-text)' }}>+{file.additions}</span>{' '}
                                <span style={{ color: 'var(--diff-del-text)' }}>-{file.deletions}</span>
                              </span>
                            </div>

                            <div className="flex items-center justify-between gap-2">
                              <span
                                style={{ color: 'var(--text-muted)' }}
                                className="font-mono-code truncate text-[10px]"
                              >
                                {file.path}
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                {file.isProtectedTouch ? (
                                  <StatusBadge tone="danger" icon={<Lock size={9} />}>
                                    禁区
                                  </StatusBadge>
                                ) : file.signalCount > 0 ? (
                                  <StatusBadge tone="danger">风险 {file.signalCount}</StatusBadge>
                                ) : file.decisionStatus !== 'unreviewed' ? (
                                  <StatusBadge tone={decMeta.tone}>{decMeta.text}</StatusBadge>
                                ) : anchorMeta && file.anchorStatus !== 'new' ? (
                                  <StatusBadge tone={anchorMeta.tone}>{anchorMeta.text}</StatusBadge>
                                ) : null}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              ))}

            {/* 模式 B：风险切片队列（带跨轮次生命周期标签，点击直达精准行号） */}
            {workbenchLeftTab === 'risks' &&
              (filteredFindings.length === 0 ? (
                <div style={{ color: 'var(--text-muted)' }} className="p-4 text-center text-xs">
                  当前范围未检出活跃风险切片
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {filteredFindings.map((fnd) => {
                    const life = LIFECYCLE_LABELS[fnd.lifecycleStatus];
                    const selected = activeFile?.path === fnd.filePath && focusedLineNumber === (fnd.lineNumber ?? null);
                    return (
                      <button
                        key={fnd.id}
                        type="button"
                        onClick={() => {
                          if (fnd.filePath) {
                            void selectFileForDiff(fnd.filePath, fnd.lineNumber ?? null);
                          }
                        }}
                        style={{
                          backgroundColor: selected ? 'var(--surface-elevated)' : 'var(--surface-inset)',
                          borderColor: selected
                            ? 'var(--accent-primary)'
                            : fnd.severity === 'high'
                              ? 'var(--status-danger-border)'
                              : 'var(--border-subtle)',
                        }}
                        className="flex flex-col gap-1.5 rounded border p-2.5 text-left transition-colors hover:border-[var(--border-strong)]"
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <span
                            style={{
                              color:
                                fnd.severity === 'high'
                                  ? 'var(--status-danger)'
                                  : fnd.severity === 'medium'
                                    ? 'var(--status-warn)'
                                    : 'var(--text-primary)',
                            }}
                            className="text-[11px] font-semibold leading-snug"
                          >
                            {fnd.title}
                          </span>
                        </div>

                        {fnd.filePath && (
                          <div
                            style={{ color: 'var(--text-muted)' }}
                            className="font-mono-code truncate text-[10px]"
                          >
                            {fnd.filePath}
                            {fnd.lineNumber ? `:${fnd.lineNumber}` : ''}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-1">
                          <StatusBadge tone={life.tone}>{life.text}</StatusBadge>
                          <StatusBadge tone="neutral">{fnd.ruleId}</StatusBadge>
                          {fnd.matchStatus && fnd.matchStatus !== 'new' && ANCHOR_LABELS[fnd.matchStatus] && (
                            <StatusBadge tone={ANCHOR_LABELS[fnd.matchStatus]!.tone}>
                              {ANCHOR_LABELS[fnd.matchStatus]!.text}
                            </StatusBadge>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}

            {/* 模式 C：跨端契约变更列表 */}
            {workbenchLeftTab === 'contracts' &&
              (overview.impactGraph.contractChanges.length === 0 ? (
                <div style={{ color: 'var(--text-muted)' }} className="p-4 text-center text-xs">
                  本轮未检测到共享接口 / DTO / OpenAPI 字段级变更
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {overview.impactGraph.contractChanges.map((cc) => (
                    <div
                      key={cc.id}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor:
                          cc.severity === 'breaking_candidate'
                            ? 'var(--status-danger-border)'
                            : 'var(--domain-contract-border)',
                      }}
                      className="flex flex-col gap-1.5 rounded border p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          style={{ color: 'var(--text-primary)' }}
                          className="font-mono-code truncate text-[11px] font-semibold"
                        >
                          {cc.symbolName}
                        </span>
                        <StatusBadge
                          tone={cc.severity === 'breaking_candidate' ? 'danger' : 'ok'}
                          icon={
                            cc.severity === 'breaking_candidate' ? (
                              <FileWarning size={10} />
                            ) : (
                              <GitCommitHorizontal size={10} />
                            )
                          }
                        >
                          {cc.severity === 'breaking_candidate' ? '潜在破坏' : '向后兼容'}
                        </StatusBadge>
                      </div>

                      <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                        {cc.summary}
                      </div>

                      <button
                        type="button"
                        onClick={() => void selectFileForDiff(cc.filePath, cc.lineNumber ?? null)}
                        style={{ color: 'var(--domain-contract)' }}
                        className="font-mono-code truncate text-left text-[10px] hover:underline"
                      >
                        定位契约：{cc.filePath}
                        {cc.lineNumber ? `:${cc.lineNumber}` : ''}
                      </button>

                      {cc.affectedConsumers.length > 0 && (
                        <div className="mt-1 flex flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-1.5">
                          <span style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                            受波及消费方 ({cc.affectedConsumers.length})：
                          </span>
                          {cc.affectedConsumers.slice(0, 4).map((c, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => void selectFileForDiff(c.filePath, c.lineNumber ?? null)}
                              style={{ color: 'var(--domain-fe)' }}
                              className="font-mono-code truncate text-left text-[10px] hover:underline"
                            >
                              → {c.filePath}
                              {c.lineNumber ? `:${c.lineNumber}` : ''}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ))}
          </div>
        </aside>

        {/* 右侧：默认折叠单行风险提示条 + 大视野高亮 Diff + 简洁决策栏 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {activeFindings.length > 0 && (
            <div
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-subtle)',
              }}
              className="border-b"
            >
              <button
                type="button"
                onClick={() => setRisksExpanded((v) => !v)}
                style={{
                  backgroundColor: activeFindings.some((f) => f.severity === 'high')
                    ? 'var(--status-danger-bg)'
                    : 'var(--status-warn-bg)',
                  color: activeFindings.some((f) => f.severity === 'high')
                    ? 'var(--status-danger)'
                    : 'var(--status-warn)',
                }}
                className="flex w-full items-center justify-between gap-2 px-4 py-1.5 text-left text-xs font-medium hover:opacity-95"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <ShieldAlert size={13} className="shrink-0" />
                  <span className="truncate">
                    本文件有 {activeFindings.length} 项风险：
                    {activeFindings
                      .slice(0, 2)
                      .map((f) => f.title)
                      .join(' · ')}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px]">
                  <span>{risksExpanded ? '收起' : '展开处理'}</span>
                  {risksExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </span>
              </button>

              {risksExpanded && (
                <div className="max-h-52 space-y-1.5 overflow-y-auto px-4 py-2.5">
                  {activeFindings.map((finding) => {
                    const life = LIFECYCLE_LABELS[finding.lifecycleStatus];
                    return (
                      <div
                        key={finding.id}
                        style={{
                          backgroundColor:
                            finding.severity === 'high'
                              ? 'var(--status-danger-bg)'
                              : 'var(--status-warn-bg)',
                          borderColor:
                            finding.severity === 'high'
                              ? 'var(--status-danger-border)'
                              : 'var(--status-warn-border)',
                        }}
                        className="flex flex-col gap-1.5 rounded border px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div
                            style={{
                              color:
                                finding.severity === 'high'
                                  ? 'var(--status-danger)'
                                  : 'var(--status-warn)',
                            }}
                            className="flex items-center gap-1.5 font-semibold"
                          >
                            <ShieldAlert size={13} />
                            <span>{finding.title}</span>
                            {finding.lineNumber && (
                              <span className="font-mono-code text-[10px] opacity-80">
                                L{finding.lineNumber}
                              </span>
                            )}
                          </div>
                          <StatusBadge tone={life.tone}>{life.text}</StatusBadge>
                        </div>

                        <div style={{ color: 'var(--text-primary)' }} className="text-[11px]">
                          {finding.observableFact}
                        </div>
                        <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                          {finding.riskExplanation}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {/* 方式 1：立刻使用指定 AI 修改本条 */}
                          <div
                            style={{
                              backgroundColor: 'var(--surface-panel)',
                              borderColor: 'var(--accent-primary)',
                            }}
                            className="inline-flex items-center overflow-hidden rounded border"
                          >
                            <select
                              aria-label="选择立即修改的 AI"
                              value={selectedFixCli}
                              disabled={Boolean(fixingTargetLabel)}
                              onChange={(e) => handleSelectFixCli(e.target.value as LocalCliToolId)}
                              style={{
                                backgroundColor: 'var(--surface-inset)',
                                color: 'var(--text-primary)',
                                borderColor: 'var(--border-subtle)',
                              }}
                              className="border-r px-1.5 py-0.5 text-[10px] font-medium outline-none"
                            >
                              {renderCliSelectOptions()}
                            </select>
                            <button
                              type="button"
                              disabled={
                                Boolean(fixingTargetLabel) ||
                                (selectedFixCliStatus !== undefined && !selectedFixCliStatus.installed)
                              }
                              onClick={() => void handleRunImmediateFix(finding)}
                              style={{
                                backgroundColor: 'var(--accent-primary)',
                                color: 'var(--accent-primary-text)',
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold hover:opacity-90 disabled:opacity-45"
                              title={`携带本条风险说明与下方补充意见，立即调用 ${fixCliLabel} 修改代码`}
                            >
                              <Sparkles size={10} />
                              <span>使用 {fixCliLabel} 修改</span>
                            </button>
                          </div>

                          {/* 方式 2：放入修改池，稍后一起提交 */}
                          {isFindingInPool(finding) ? (
                            <button
                              type="button"
                              onClick={() => setReworkDrawerOpen(true)}
                              style={{
                                backgroundColor: 'var(--status-ok-bg)',
                                borderColor: 'var(--status-ok-border)',
                                color: 'var(--status-ok)',
                              }}
                              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold hover:opacity-90"
                              title="已放入修改池，点击打开修改池一起提交"
                            >
                              <Check size={10} />
                              <span>已在修改池 · 去提交</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleAddToFixPool(finding)}
                              style={{
                                backgroundColor: 'var(--surface-panel)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-primary)',
                              }}
                              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium hover:bg-[var(--surface-elevated)]"
                              title="先放入修改池，审完其他文件后统一交给 AI 一起修改"
                            >
                              <Plus size={10} />
                              <span>加入修改池</span>
                            </button>
                          )}

                          {finding.anchor && (
                            <>
                              <button
                                type="button"
                                onClick={() => void updateFindingStatus(finding, 'resolved')}
                                style={{
                                  backgroundColor: 'var(--surface-panel)',
                                  borderColor: 'var(--status-ok-border)',
                                  color: 'var(--status-ok)',
                                }}
                                className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium hover:opacity-90"
                              >
                                <CheckCircle2 size={10} />
                                <span>确认已解决</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void updateFindingStatus(finding, 'risk_accepted')}
                                style={{
                                  backgroundColor: 'var(--surface-panel)',
                                  borderColor: 'var(--status-warn-border)',
                                  color: 'var(--status-warn)',
                                }}
                                className="rounded border px-2 py-0.5 text-[10px]"
                              >
                                接受风险
                              </button>
                              <button
                                type="button"
                                onClick={() => void updateFindingStatus(finding, 'dismissed')}
                                style={{
                                  backgroundColor: 'var(--surface-panel)',
                                  borderColor: 'var(--border-default)',
                                  color: 'var(--text-muted)',
                                }}
                                className="rounded border px-2 py-0.5 text-[10px]"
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
            </div>
          )}

          {/* AI 立即修改执行中 / 报错条 */}
          {fixingTargetLabel && (
            <div
              style={{
                backgroundColor: 'var(--status-info-bg)',
                borderColor: 'var(--status-info-border)',
                color: 'var(--text-primary)',
              }}
              className="flex items-center justify-between gap-3 border-b px-4 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Loader2 size={13} className="shrink-0 animate-spin" style={{ color: 'var(--status-info)' }} />
                <span className="truncate">
                  正在使用 <strong>{fixCliLabel}</strong> 修改{' '}
                  <code className="font-mono-code">{fixingTargetLabel}</code>（后台执行，完成后自动切至最新 Diff）...
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCancelImmediateFix()}
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)',
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium"
              >
                <StopCircle size={12} />
                <span>中止</span>
              </button>
            </div>
          )}

          {fixError && !fixingTargetLabel && (
            <div
              role="alert"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)',
              }}
              className="flex items-center justify-between gap-3 border-b px-4 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle size={13} className="shrink-0" />
                <span className="truncate">{fixError}</span>
              </div>
              <button
                type="button"
                onClick={() => setFixError(null)}
                aria-label="关闭错误提示"
                className="shrink-0 rounded p-0.5 hover:opacity-80"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* 本轮全部文件审阅认可且零未解风险：展示清晰的完成闭环条，避免停在原地无反馈 */}
          {roundAllCleared && !fixingTargetLabel && (
            <div
              style={{
                backgroundColor: 'var(--status-ok-bg)',
                borderColor: 'var(--status-ok-border)',
                color: 'var(--text-primary)',
              }}
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs"
            >
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 size={14} style={{ color: 'var(--status-ok)' }} className="shrink-0" />
                <span>
                  本轮全部 {totalCount} 个文件已审阅通过，无剩余未决风险或待改项。
                </span>
                {overview.session.humanVerdict === 'approved' && (
                  <StatusBadge tone="ok">任务结论：已通过</StatusBadge>
                )}
              </div>
              <div className="flex items-center gap-2">
                {overview.session.humanVerdict !== 'approved' && (
                  <button
                    type="button"
                    onClick={async () => {
                      await updateHumanVerdict('approved');
                      setActiveView('blueprint');
                    }}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-1 rounded px-3 py-1 text-[11px] font-semibold hover:opacity-90"
                  >
                    <Check size={12} />
                    <span>标记任务通过并返回总览</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveView('blueprint')}
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--surface-elevated)]"
                >
                  返回总览
                </button>
              </div>
            </div>
          )}

          {/* 第 2 轮及以后（或刚完成 AI 修改）常驻展示「指定 AI 二次审核」横幅，重启 App / 抓取新改动后同样可见 */}
          {!fixingTargetLabel &&
            secondReviewDismissedRoundId !== overview.activeRound.id &&
            (forceShowSecondReviewBar ||
              (lastFixResult && lastFixResult.overview.session.id === overview.session.id) ||
              (overview.activeRound.roundNumber >= 2 && overview.stats.totalFiles > 0)) && (
              <PostFixSecondReviewBanner
                result={
                  lastFixResult && lastFixResult.overview.session.id === overview.session.id
                    ? lastFixResult
                    : null
                }
                overview={overview}
                onSelectModifiedFile={(filePath) => {
                  setWorkbenchBlockFilter(null);
                  void selectFileForDiff(filePath, null);
                }}
                onDismiss={() => {
                  setLastFixResult(null);
                  setForceShowSecondReviewBar(false);
                  setSecondReviewDismissedRoundId(overview.activeRound.id);
                }}
              />
            )}

          {/* 按需 Diff 内容区（带精准行号高亮） */}
          <DiffViewer
            detail={diffDetail}
            loading={diffLoading}
            layout={diffLayout}
            focusedLineNumber={focusedLineNumber}
            onChangeLayout={setDiffLayout}
          />

          {/* 底部人工文件决策与返工批注栏 */}
          {activeFile && (
            <div
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
              }}
              className="flex flex-col gap-2 border-t px-4 py-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="填写修改意见或审阅批注（可直接用右侧 AI 立即修改，或「+ 加入修改池」一起提交）"
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="min-w-[220px] flex-1 rounded border px-3 py-1.5 text-xs outline-none"
                />

                <button
                  type="button"
                  onClick={() => void handleDecision('accepted')}
                  style={{
                    backgroundColor: 'var(--status-ok-bg)',
                    borderColor: 'var(--status-ok-border)',
                    color: 'var(--status-ok)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs font-medium hover:opacity-90"
                  title="快捷键 A"
                >
                  <Check size={13} />
                  <span>认可 (A)</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleDecision('dismissed')}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2 py-1.5 text-xs hover:text-[var(--text-primary)]"
                >
                  <EyeOff size={13} />
                  <span>忽略</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleDecision('risk_accepted')}
                  style={{
                    backgroundColor: 'var(--status-warn-bg)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--status-warn)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2 py-1.5 text-xs hover:opacity-90"
                >
                  <AlertTriangle size={13} />
                  <span>接受风险</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleAddToFixPool()}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)]"
                  title="先将当前修改意见放入修改池，审完其他文件后统一提交"
                >
                  <Plus size={13} />
                  <span>加入修改池</span>
                </button>

                <button
                  type="button"
                  onClick={() => setReworkDrawerOpen(true)}
                  style={{
                    backgroundColor:
                      poolCount > 0 ? 'var(--status-info-bg)' : 'var(--surface-elevated)',
                    borderColor:
                      poolCount > 0 ? 'var(--status-info-border)' : 'var(--border-default)',
                    color: poolCount > 0 ? 'var(--status-info)' : 'var(--text-secondary)',
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded border px-2.5 py-1.5 text-xs font-medium hover:opacity-90"
                  title="打开修改池，查看全部待改项并一起提交"
                >
                  <ClipboardList size={13} />
                  <span>修改池{poolCount > 0 ? ` (${poolCount})` : ''}</span>
                </button>

                {/* 立刻使用选定 AI 修改当前文件 */}
                <div
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--accent-primary)',
                  }}
                  className="inline-flex shrink-0 items-center overflow-hidden rounded border"
                >
                  <select
                    aria-label="选择执行立即修改的 AI CLI"
                    value={selectedFixCli}
                    disabled={Boolean(fixingTargetLabel)}
                    onChange={(e) => handleSelectFixCli(e.target.value as LocalCliToolId)}
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      color: 'var(--text-primary)',
                      borderColor: 'var(--border-subtle)',
                    }}
                    className="border-r px-2 py-1.5 text-xs font-medium outline-none"
                  >
                    {renderCliSelectOptions()}
                  </select>
                  <button
                    type="button"
                    disabled={
                      Boolean(fixingTargetLabel) ||
                      (selectedFixCliStatus !== undefined && !selectedFixCliStatus.installed)
                    }
                    onClick={() => void handleRunImmediateFix()}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-45"
                    title={`携带输入框修改意见（或本文件未解决风险），立即调用 ${fixCliLabel} 修改`}
                  >
                    <Sparkles size={13} />
                    <span>{fixingTargetLabel ? '修改中...' : `使用 ${fixCliLabel} 修改`}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
