/**
 * 审查报告一键转交 AI 弹窗（ReportHandoffModal）
 * 解决“自己懒得一条条翻简报、懒得手工入修改池”的场景，提供三种可选转交方式：
 * 1. 复制 / 导出结构化交接 Prompt（粘给任意外部 AI 对话框）
 * 2. 懒人代审（只读调用本机 CLI，把整份报告浓缩成 3 句话拍板结论）
 * 3. 直接交给本机 CLI 按勾选分块落地修复（改完自动抓下一轮并触发二审）
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Forward,
  Loader2,
  Sparkles,
  StopCircle,
  Wrench,
  X,
} from 'lucide-react';
import type {
  LocalCliToolId,
  LocalCliToolStatus,
  ReportHandoffMode,
  ReportHandoffSections,
  ReportHandoffTriageResult,
  ReviewFinding,
  ReviewOverviewPayload,
} from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';

interface ReportHandoffModalProps {
  open: boolean;
  onClose: () => void;
  overview: ReviewOverviewPayload;
  activePriorityFindings: ReviewFinding[];
  cliTools: LocalCliToolStatus[];
}

function cliLabel(id: LocalCliToolId): string {
  switch (id) {
    case 'agy':
      return 'Antigravity CLI (agy)';
    case 'codex':
      return 'OpenAI Codex CLI';
    case 'dsh':
      return 'DeepSeek CLI (dsh)';
    case 'claude':
      return 'Claude Code CLI';
  }
}

export function ReportHandoffModal({
  open,
  onClose,
  overview,
  activePriorityFindings,
  cliTools,
}: ReportHandoffModalProps) {
  const applyLoadedOverviewExternally = useReviewStore((s) => s.applyLoadedOverviewExternally);
  const setLastFixResult = useReviewStore((s) => s.setLastFixResult);
  const showToast = useReviewStore((s) => s.showToast);

  const [mode, setMode] = useState<ReportHandoffMode>('copy_prompt');
  const [selectedTool, setSelectedTool] = useState<LocalCliToolId>('agy');
  const [sections, setSections] = useState<ReportHandoffSections>({
    includeBehavior: true,
    includeFindings: true,
    includeScopeCreep: false,
    includeDecisions: true,
    includeSeams: true,
    includeMissingScenarios: true,
  });
  const [extraInstruction, setExtraInstruction] = useState('');

  const [previewMarkdown, setPreviewMarkdown] = useState('');
  const [includedCount, setIncludedCount] = useState(0);
  const [copied, setCopied] = useState(false);

  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [triageResult, setTriageResult] = useState<ReportHandoffTriageResult | null>(null);

  const payload = overview.semanticReport?.payload ?? null;
  const counts = useMemo(() => {
    const behavior = payload?.behaviorChanges?.length ?? 0;
    const findings = activePriorityFindings.length;
    const scopeCreep = payload?.scopeCreep?.length ?? 0;
    const decisions =
      (payload?.decisions ?? []).filter((d) => d.decision !== 'approved').length +
      (payload?.assumptions ?? []).filter((a) => a.decision !== 'confirmed').length;
    const seams =
      (payload?.contractSeams ?? []).filter((s) => s.breakingRisk !== 'compatible').length +
      overview.impactGraph.contractChanges.filter((c) => c.severity === 'breaking_candidate')
        .length;
    const missingScenarios = (payload?.scenarioProofs ?? []).filter(
      (s) => s.status !== 'covered',
    ).length;
    return { behavior, findings, scopeCreep, decisions, seams, missingScenarios };
  }, [payload, activePriorityFindings.length, overview.impactGraph.contractChanges]);

  // 弹窗打开时初始化默认 CLI 与合理分块勾选
  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setCopied(false);
    setTriageResult(null);

    const installedPrimary = cliTools.filter((t) => t.group !== 'other' && t.installed);
    const preferred =
      installedPrimary.find((t) => t.id === 'agy') ??
      installedPrimary.find((t) => t.id === 'codex') ??
      installedPrimary[0] ??
      cliTools.find((t) => t.installed);
    if (preferred) setSelectedTool(preferred.id);
  }, [open, cliTools]);

  // Esc 快捷关闭（执行中时避免误关）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, running, onClose]);

  // 实时构建转交 Prompt 预览（勾选变化即刷新）
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getDesktopBridge()
      .buildReportHandoffPrompt({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        mode,
        sections,
        extraInstruction: extraInstruction.trim() || undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setPreviewMarkdown(res.markdown);
        setIncludedCount(res.includedCount);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, overview.session.id, overview.activeRound.id, mode, sections, extraInstruction]);

  if (!open) return null;

  const primaryCliTools = cliTools.filter((t) => t.group !== 'other');
  const otherCliTools = cliTools.filter((t) => t.group === 'other');
  const activeToolStatus = cliTools.find((t) => t.id === selectedTool);

  const toggleSection = (key: keyof ReportHandoffSections) => {
    setSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCopyPrompt = async () => {
    if (!previewMarkdown) return;
    await getDesktopBridge().copyTextToClipboard(previewMarkdown);
    setCopied(true);
    showToast('success', '已复制审查报告转交 Prompt，可直接粘贴给任意 AI');
    setTimeout(() => setCopied(false), 2200);
  };

  const handleExportMd = async () => {
    try {
      const res = await getDesktopBridge().exportReportHandoffMarkdown({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        mode,
        sections,
        extraInstruction: extraInstruction.trim() || undefined,
      });
      if (res?.savedPath) {
        showToast('success', `已导出转交报告：${res.savedPath}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunCli = async (overrideMode?: 'cli_fix' | 'cli_triage', extraAppend?: string) => {
    if (running) return;
    const execMode = overrideMode ?? (mode === 'cli_triage' ? 'cli_triage' : 'cli_fix');
    if (activeToolStatus && !activeToolStatus.installed) {
      setErrorMsg(`当前所选 ${cliLabel(selectedTool)} 未安装，请切换为本机已安装的 CLI`);
      return;
    }

    setRunning(true);
    setErrorMsg(null);
    if (execMode === 'cli_triage') setTriageResult(null);

    try {
      const mergedExtra = [extraInstruction.trim(), extraAppend?.trim()]
        .filter(Boolean)
        .join('\n');

      const res = await getDesktopBridge().executeReportHandoffWithCli({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        toolId: selectedTool,
        mode: execMode,
        sections,
        extraInstruction: mergedExtra || undefined,
      });

      if (res.mode === 'cli_triage') {
        setTriageResult(res.triage);
        showToast('success', `${res.triage.toolDisplayName} 已完成懒人代审浓缩结论`);
      } else {
        applyLoadedOverviewExternally(res.fixResult.overview);
        setLastFixResult(res.fixResult);
        if (res.fixResult.didModifyFiles) {
          showToast(
            'success',
            `${res.fixResult.toolDisplayName} 已按报告修改 ${res.fixResult.modifiedFiles.length} 个文件并进入下一轮，可直接指定 AI 二审`,
          );
          onClose();
        } else {
          showToast('info', `${res.fixResult.toolDisplayName} 已响应但未检测到磁盘文件改动`);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleCancelCli = async () => {
    await getDesktopBridge().cancelLlmAnalysis(overview.session.id);
    setRunning(false);
  };

  const sectionCheckItems: Array<{
    key: keyof ReportHandoffSections;
    label: string;
    count: number;
    hint: string;
  }> = [
    {
      key: 'includeFindings',
      label: '实证硬伤与架构红线',
      count: counts.findings,
      hint: '优先修的线上硬伤',
    },
    {
      key: 'includeDecisions',
      label: 'AI 待拍板 / 改方案决策',
      count: counts.decisions,
      hint: '含备选方案与人工改方案备注',
    },
    {
      key: 'includeMissingScenarios',
      label: '漏边界 / 待核实场景',
      count: counts.missingScenarios,
      hint: '补齐边界处理与测试',
    },
    {
      key: 'includeSeams',
      label: '需核对的对外契约',
      count: counts.seams,
      hint: '接口 / DTO / 破坏候选',
    },
    {
      key: 'includeScopeCreep',
      label: '需求外顺手夹带',
      count: counts.scopeCreep,
      hint: '勾选后要求 AI 评估回退',
    },
    {
      key: 'includeBehavior',
      label: '行为与流程摘要',
      count: counts.behavior,
      hint: '帮接收 AI 理解整体上下文',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-strong)',
        }}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border shadow-2xl"
      >
        {/* 弹窗头 */}
        <div
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex items-center justify-between border-b px-5 py-3.5"
        >
          <div className="flex items-center gap-2.5">
            <Forward size={17} style={{ color: 'var(--accent-primary)' }} />
            <div>
              <h2 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
                转交本份审查报告给 AI
              </h2>
              <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                懒得一条条翻报告或手工加修改池时，直接按需勾选分块：复制给任意 AI、让本机 CLI 懒人代审出 3 句结论，或直接落地改代码
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={onClose}
            style={{ color: 'var(--text-muted)' }}
            className="rounded p-1 hover:text-[var(--text-primary)] disabled:opacity-40"
            aria-label="关闭转交弹窗"
          >
            <X size={16} />
          </button>
        </div>

        {/* 主体内容 */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {errorMsg && (
            <div
              role="alert"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)',
              }}
              className="flex items-start gap-2 rounded-md border px-3 py-2 text-xs"
            >
              <AlertCircle size={14} className="mt-0.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* 1. 三种转交方式自由选择 */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {(
              [
                {
                  id: 'copy_prompt',
                  title: '复制 / 导出给任意 AI',
                  desc: '打包成高密度 Markdown 粘给 Cursor / Codex / 网页 AI',
                  icon: <Copy size={14} style={{ color: 'var(--domain-fe)' }} />,
                },
                {
                  id: 'cli_triage',
                  title: '懒人代审（只读浓缩）',
                  desc: '不改代码，让本机 CLI 浓缩出能不能过 + 必拍板 1~2 件事',
                  icon: <Sparkles size={14} style={{ color: 'var(--domain-contract)' }} />,
                },
                {
                  id: 'cli_fix',
                  title: '交给本机 CLI 直接修',
                  desc: '跳过修改池，直接按勾选报告落地修复并自动抓下一轮',
                  icon: <Wrench size={14} style={{ color: 'var(--status-ok)' }} />,
                },
              ] as const
            ).map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={running}
                  onClick={() => setMode(opt.id)}
                  style={{
                    backgroundColor: active ? 'var(--surface-elevated)' : 'var(--surface-inset)',
                    borderColor: active ? 'var(--accent-primary)' : 'var(--border-default)',
                  }}
                  className="flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors hover:border-[var(--border-strong)] disabled:opacity-50"
                >
                  <div className="flex items-center gap-1.5">
                    {opt.icon}
                    <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                      {opt.title}
                    </span>
                  </div>
                  <p style={{ color: 'var(--text-muted)' }} className="text-[11px] leading-snug">
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>

          {/* 2. 可选勾选要转交的报告分块 */}
          <div
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
            }}
            className="flex flex-col gap-2.5 rounded-lg border p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                勾选要转交的报告分块（已纳入 {includedCount} 条）
              </span>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  disabled={running}
                  onClick={() =>
                    setSections({
                      includeBehavior: true,
                      includeFindings: true,
                      includeScopeCreep: true,
                      includeDecisions: true,
                      includeSeams: true,
                      includeMissingScenarios: true,
                    })
                  }
                  style={{ color: 'var(--domain-fe)' }}
                  className="hover:underline"
                >
                  全选
                </button>
                <span style={{ color: 'var(--text-muted)' }}>·</span>
                <button
                  type="button"
                  disabled={running}
                  onClick={() =>
                    setSections({
                      includeBehavior: true,
                      includeFindings: true,
                      includeScopeCreep: false,
                      includeDecisions: true,
                      includeSeams: true,
                      includeMissingScenarios: true,
                    })
                  }
                  style={{ color: 'var(--text-secondary)' }}
                  className="hover:underline"
                >
                  恢复推荐勾选
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {sectionCheckItems.map((item) => (
                <label
                  key={item.key}
                  style={{
                    backgroundColor: sections[item.key]
                      ? 'var(--surface-panel)'
                      : 'transparent',
                    borderColor: sections[item.key]
                      ? 'var(--border-strong)'
                      : 'var(--border-subtle)',
                  }}
                  className="flex cursor-pointer items-start justify-between gap-2 rounded-md border px-2.5 py-2 text-xs"
                >
                  <div className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={sections[item.key]}
                      disabled={running}
                      onChange={() => toggleSection(item.key)}
                      className="mt-0.5"
                    />
                    <div>
                      <div style={{ color: 'var(--text-primary)' }} className="font-medium">
                        {item.label}
                      </div>
                      <div style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                        {item.hint}
                      </div>
                    </div>
                  </div>
                  <span
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      color: item.count > 0 ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                    className="tabular-nums shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                  >
                    {item.count}
                  </span>
                </label>
              ))}
            </div>
          </div>

          {/* 3. 本机 CLI 选择（懒人代审 / 直接修 模式显示） */}
          {mode !== 'copy_prompt' && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex flex-1 flex-col gap-1">
                <span
                  style={{ color: 'var(--text-secondary)' }}
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                >
                  <Bot size={12} style={{ color: 'var(--accent-primary)' }} />
                  {mode === 'cli_triage'
                    ? '选择负责「懒人代审」的本机官方 CLI（只读不改文件）'
                    : '选择负责「直接按报告修代码」的本机官方 CLI（写入工作区）'}
                </span>
                <select
                  value={selectedTool}
                  disabled={running}
                  onChange={(e) => setSelectedTool(e.target.value as LocalCliToolId)}
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent-primary)]"
                >
                  <optgroup label="常用本机官方 CLI" style={{ backgroundColor: 'var(--surface-panel)' }}>
                    {primaryCliTools.map((t) => (
                      <option
                        key={t.id}
                        value={t.id}
                        style={{ backgroundColor: 'var(--surface-panel)' }}
                      >
                        {cliLabel(t.id)}
                        {t.installed ? '' : '（未安装）'}
                      </option>
                    ))}
                  </optgroup>
                  {otherCliTools.length > 0 && (
                    <optgroup label="其他" style={{ backgroundColor: 'var(--surface-panel)' }}>
                      {otherCliTools.map((t) => (
                        <option
                          key={t.id}
                          value={t.id}
                          style={{ backgroundColor: 'var(--surface-panel)' }}
                        >
                          {cliLabel(t.id)}
                          {t.installed ? '' : '（未安装）'}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
            </div>
          )}

          {/* 4. 一句话补充指令（选填） */}
          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-secondary)' }} className="text-[11px] font-medium">
              附带一句你的偏好或补充指令（可选）
            </span>
            <input
              type="text"
              value={extraInstruction}
              disabled={running}
              onChange={(e) => setExtraInstruction(e.target.value)}
              placeholder={
                mode === 'cli_triage'
                  ? '例如：我只关心会不会线上崩溃或影响老版本兼容，细节风格直接忽略'
                  : '例如：优先修高危硬伤和空指针兜底，备选方案统一选最保守兼容的实现'
              }
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="rounded border px-3 py-1.5 text-xs outline-none focus:border-[var(--accent-primary)]"
            />
          </label>

          {/* 5A. 复制模式：实时预览转交 Markdown */}
          {mode === 'copy_prompt' && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span style={{ color: 'var(--text-secondary)' }} className="font-medium">
                  即将转交的 Markdown 指令预览（{previewMarkdown.length.toLocaleString()} 字）
                </span>
              </div>
              <pre
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  fontFamily: 'var(--font-mono)',
                }}
                className="max-h-56 overflow-auto rounded-md border p-3 text-[11px] leading-relaxed whitespace-pre-wrap"
              >
                {previewMarkdown}
              </pre>
            </div>
          )}

          {/* 5B. 懒人代审结果卡片 */}
          {mode === 'cli_triage' && triageResult && (
            <div
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor:
                  triageResult.verdict === 'ship_ready'
                    ? 'var(--status-ok-border)'
                    : triageResult.verdict === 'needs_human_decision'
                      ? 'var(--status-warn-border)'
                      : 'var(--domain-fe-border)',
              }}
              className="flex flex-col gap-3 rounded-lg border p-4 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <StatusBadge
                    tone={
                      triageResult.verdict === 'ship_ready'
                        ? 'ok'
                        : triageResult.verdict === 'needs_human_decision'
                          ? 'warn'
                          : 'info'
                    }
                    icon={
                      triageResult.verdict === 'ship_ready' ? (
                        <CheckCircle2 size={11} />
                      ) : (
                        <AlertTriangle size={11} />
                      )
                    }
                  >
                    {triageResult.verdict === 'ship_ready'
                      ? '建议：可直接放行'
                      : triageResult.verdict === 'needs_human_decision'
                        ? '建议：先拍板以下 1~2 件事'
                        : '建议：直接让 AI 修完再过'}
                  </StatusBadge>
                  <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                    代审引擎：{triageResult.toolDisplayName}
                  </span>
                </div>

                {triageResult.autoFixableItems.length > 0 && (
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      setMode('cli_fix');
                      void handleRunCli(
                        'cli_fix',
                        `请优先落实代审 AI 筛出的必修清单：\n${triageResult.autoFixableItems.map((x, i) => `${i + 1}. ${x}`).join('\n')}`,
                      );
                    }}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
                  >
                    <Wrench size={11} />
                    <span>按建议直接让 AI 修</span>
                  </button>
                )}
              </div>

              <p style={{ color: 'var(--text-primary)' }} className="text-xs font-medium leading-relaxed">
                {triageResult.oneLineSummary}
              </p>

              {triageResult.mustDecideByHuman.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span style={{ color: 'var(--status-warn)' }} className="text-[11px] font-semibold">
                    真正需要你亲自拍板（{triageResult.mustDecideByHuman.length} 项）
                  </span>
                  {triageResult.mustDecideByHuman.map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        backgroundColor: 'var(--surface-panel)',
                        borderColor: 'var(--border-subtle)',
                      }}
                      className="rounded border p-2.5 text-[11px]"
                    >
                      <div style={{ color: 'var(--text-primary)' }} className="font-semibold">
                        {idx + 1}. {item.topic}
                      </div>
                      {item.recommendation && (
                        <div style={{ color: 'var(--status-ok)' }} className="mt-0.5">
                          推荐选择：{item.recommendation}
                        </div>
                      )}
                      {item.whyHumanMatters && (
                        <div style={{ color: 'var(--text-muted)' }} className="mt-0.5">
                          原因：{item.whyHumanMatters}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {triageResult.autoFixableItems.length > 0 && (
                <div className="flex flex-col gap-1">
                  <span style={{ color: 'var(--domain-fe)' }} className="text-[11px] font-semibold">
                    无需问人 · 可直接让 AI 自动修（{triageResult.autoFixableItems.length} 项）
                  </span>
                  <ul className="list-disc space-y-0.5 pl-4 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {triageResult.autoFixableItems.map((it, idx) => (
                      <li key={idx}>{it}</li>
                    ))}
                  </ul>
                </div>
              )}

              {triageResult.safeToIgnoreNote && (
                <div style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                  可放心忽略：{triageResult.safeToIgnoreNote}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3"
        >
          <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
            {running
              ? mode === 'cli_triage'
                ? `正在后台调用 ${cliLabel(selectedTool)} 只读代审浓缩结论...`
                : `正在后台调用 ${cliLabel(selectedTool)} 按勾选报告直接修复代码...`
              : mode === 'cli_fix'
                ? '改完后将自动抓取下一轮 Diff，并弹出「指定 AI 二次审核」横幅'
                : '可随时增减上方勾选分块，不依赖手工逐条加入修改池'}
          </span>

          <div className="flex items-center gap-2">
            {running ? (
              <button
                type="button"
                onClick={() => void handleCancelCli()}
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)',
                }}
                className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold"
              >
                <StopCircle size={13} />
                <span>中止</span>
              </button>
            ) : mode === 'copy_prompt' ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleExportMd()}
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)]"
                >
                  <Download size={12} />
                  <span>导出 .md</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyPrompt()}
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: 'var(--accent-primary-text)',
                  }}
                  className="inline-flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold hover:opacity-90"
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? '已复制交接 Prompt' : '一键复制给 AI'}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={includedCount === 0 && !extraInstruction.trim()}
                onClick={() => void handleRunCli()}
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary-text)',
                }}
                className="inline-flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-45"
              >
                {running ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : mode === 'cli_triage' ? (
                  <Sparkles size={13} />
                ) : (
                  <Wrench size={13} />
                )}
                <span>
                  {mode === 'cli_triage'
                    ? `让 ${cliLabel(selectedTool).split(' ')[0]} 懒人代审`
                    : `交给 ${cliLabel(selectedTool).split(' ')[0]} 按报告直接修`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
