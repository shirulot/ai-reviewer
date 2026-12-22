/**
 * 修改后「指定 AI 二次审核」横幅（PostFixSecondReviewBanner）
 * 触发时机（不依赖内存临时态，重启或抓取新改动后同样常驻可见）：
 * 1. 刚由 AI 完成单条或修改池批量修改（带 result：展示改动文件与修改摘要 + 推荐交叉 AI 二审）
 * 2. 任意进入第 2 轮及以后（overview.activeRound.roundNumber >= 2）的修改复审页面，自动提供一键指定 AI 二审
 * 3. 若本轮已完成二审，直接展示二审结论与新发现计数，并支持随时换另一家 AI 再次复审
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  FileCode2,
  Loader2,
  ShieldCheck,
  StopCircle,
  X,
} from 'lucide-react';
import type {
  ExecuteLocalCliFixResult,
  LLMProviderConfig,
  LocalCliToolId,
  LocalCliToolStatus,
  ReviewOverviewPayload,
  StoredSemanticReport,
} from '@core/domain/types';
import { getDesktopBridge } from '../bridge/desktopApi';
import { StatusBadge } from './Badge';
import { useReviewStore } from '../store/useReviewStore';

interface PostFixSecondReviewBannerProps {
  /** 可选：本会话刚执行完 AI 修改时附带；为空时（如重启 App 或抓取新改动后的第 2 轮）依然展示二审入口 */
  result?: ExecuteLocalCliFixResult | null;
  overview: ReviewOverviewPayload;
  onSelectModifiedFile?: (filePath: string) => void;
  onDismiss?: () => void;
}

function shortCliLabel(id: LocalCliToolId): string {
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

export function PostFixSecondReviewBanner({
  result,
  overview,
  onSelectModifiedFile,
  onDismiss,
}: PostFixSecondReviewBannerProps) {
  const applyLoadedOverviewExternally = useReviewStore((s) => s.applyLoadedOverviewExternally);
  const setWorkbenchLeftTab = useReviewStore((s) => s.setWorkbenchLeftTab);
  const showToast = useReviewStore((s) => s.showToast);

  const [cliTools, setCliTools] = useState<LocalCliToolStatus[]>([]);
  const [providers, setProviders] = useState<LLMProviderConfig[]>([]);
  // 编码格式：'cli:codex' 或 'llm:deepseek-direct'
  const [selectedReviewer, setSelectedReviewer] = useState<string>('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [localReport, setLocalReport] = useState<StoredSemanticReport | null>(null);

  const fixerToolId = result?.toolId ?? null;

  useEffect(() => {
    let cancelled = false;
    setReviewError(null);
    setLocalReport(null);

    void Promise.all([
      getDesktopBridge().listLocalCliTools(),
      getDesktopBridge().listLlmProviders(),
    ]).then(([tools, provs]) => {
      if (cancelled) return;
      setCliTools(tools);
      setProviders(provs);

      // 优先推荐与修改者不同的另一家已安装本机 AI（实现交叉二审）；无修改者记录时默认优先 Codex / agy / dsh
      const primaryInstalled = tools.filter((t) => t.group !== 'other' && t.installed);
      const crossCli = fixerToolId
        ? (primaryInstalled.find((t) => t.id !== fixerToolId) ??
          tools.find((t) => t.installed && t.id !== fixerToolId))
        : (primaryInstalled.find((t) => t.id === 'codex') ??
          primaryInstalled.find((t) => t.id === 'agy') ??
          primaryInstalled[0]);
      if (crossCli) {
        setSelectedReviewer(`cli:${crossCli.id}`);
        return;
      }

      const configuredProv = provs.find((p) => p.hasApiKeyConfigured);
      if (configuredProv) {
        setSelectedReviewer(`llm:${configuredProv.id}`);
        return;
      }

      const fallbackCli = tools.find((t) => t.installed) ?? tools[0];
      if (fallbackCli) {
        setSelectedReviewer(`cli:${fallbackCli.id}`);
      } else if (provs[0]) {
        setSelectedReviewer(`llm:${provs[0].id}`);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [fixerToolId, overview.activeRound.id]);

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

  const selectedReviewerMeta = useMemo(() => {
    if (selectedReviewer.startsWith('cli:')) {
      const id = selectedReviewer.slice(4) as LocalCliToolId;
      const tool = cliTools.find((t) => t.id === id);
      return {
        kind: 'cli' as const,
        id,
        label: shortCliLabel(id),
        ready: tool ? tool.installed : true,
      };
    }
    if (selectedReviewer.startsWith('llm:')) {
      const id = selectedReviewer.slice(4);
      const prov = providers.find((p) => p.id === id);
      return {
        kind: 'llm' as const,
        id,
        label: prov ? prov.displayName.split(' ')[0] : id,
        ready: prov ? prov.hasApiKeyConfigured || /localhost|127\.0\.0\.1/.test(prov.baseUrl) : false,
      };
    }
    return null;
  }, [selectedReviewer, cliTools, providers]);

  // 当前轮次是否已有新鲜的 AI 审查报告（包含二审结果持久化恢复）
  const activeRoundReport: StoredSemanticReport | null =
    localReport ??
    (overview.semanticReport &&
    overview.semanticReport.staleStatus === 'fresh' &&
    overview.semanticReport.roundId === overview.activeRound.id
      ? overview.semanticReport
      : null);

  const handleRunSecondReview = async () => {
    if (!selectedReviewerMeta || reviewing) return;
    setReviewing(true);
    setReviewError(null);

    try {
      if (selectedReviewerMeta.kind === 'cli') {
        const res = await getDesktopBridge().executeLocalCliSemanticAnalysis({
          sessionId: overview.session.id,
          roundId: overview.activeRound.id,
          toolId: selectedReviewerMeta.id as LocalCliToolId,
          userConfirmedPrivacy: true,
          enableRedaction: false,
        });
        applyLoadedOverviewExternally(res.overview);
        setLocalReport(res.report);
        showToast('success', `${selectedReviewerMeta.label} 二次审核完成，结果已更新到当前页面`);
      } else {
        const res = await getDesktopBridge().executeLlmSemanticAnalysis({
          sessionId: overview.session.id,
          roundId: overview.activeRound.id,
          providerId: selectedReviewerMeta.id,
          userConfirmedPrivacy: true,
          enableRedaction: false,
        });
        applyLoadedOverviewExternally(res.overview);
        setLocalReport(res.report);
        showToast('success', `${selectedReviewerMeta.label} 二次审核完成，结果已更新到当前页面`);
      }
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setReviewing(false);
    }
  };

  const handleCancelSecondReview = async () => {
    await getDesktopBridge().cancelLlmAnalysis(overview.session.id);
    setReviewing(false);
  };

  const canSecondReview =
    overview.stats.totalFiles > 0 && (result ? result.didModifyFiles : true);
  const isCrossReview =
    Boolean(fixerToolId) &&
    selectedReviewerMeta?.kind === 'cli' &&
    selectedReviewerMeta.id !== fixerToolId;

  const bannerTone = result
    ? result.didModifyFiles
      ? 'ok'
      : 'warn'
    : activeRoundReport
      ? activeRoundReport.payload.findings.length > 0
        ? 'warn'
        : 'ok'
      : 'info';

  const bgVar =
    bannerTone === 'ok'
      ? 'var(--status-ok-bg)'
      : bannerTone === 'warn'
        ? 'var(--status-warn-bg)'
        : 'var(--status-info-bg)';
  const borderVar =
    bannerTone === 'ok'
      ? 'var(--status-ok-border)'
      : bannerTone === 'warn'
        ? 'var(--status-warn-border)'
        : 'var(--status-info-border)';
  const iconColor =
    bannerTone === 'ok'
      ? 'var(--status-ok)'
      : bannerTone === 'warn'
        ? 'var(--status-warn)'
        : 'var(--status-info)';

  return (
    <div
      style={{
        backgroundColor: bgVar,
        borderColor: borderVar,
        color: 'var(--text-primary)',
      }}
      className="flex flex-col gap-2 border-b px-4 py-2 text-xs"
    >
      {/* 顶部行：本轮修改状态 + 指定 AI 二次审核控件 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
          <Bot size={14} style={{ color: iconColor }} className="shrink-0" />
          {result ? (
            <>
              <span>
                {result.didModifyFiles
                  ? `${shortCliLabel(result.toolId)} 已修改 ${result.modifiedFiles.length} 个文件并切至第 ${overview.activeRound.roundNumber} 轮 Diff`
                  : `${shortCliLabel(result.toolId)} 已执行完毕，未检测到磁盘文件改动`}
              </span>
              {result.submittedItemCount && result.submittedItemCount > 0 && (
                <StatusBadge tone="ok">批量处理 {result.submittedItemCount} 项</StatusBadge>
              )}
            </>
          ) : activeRoundReport ? (
            <>
              <span>
                第 {overview.activeRound.roundNumber} 轮二次审核已完成（
                {activeRoundReport.payload.provenance.providerLabel}）
              </span>
              <StatusBadge tone={activeRoundReport.payload.findings.length > 0 ? 'warn' : 'ok'}>
                {activeRoundReport.payload.findings.length > 0
                  ? `${activeRoundReport.payload.findings.length} 项待核查`
                  : '修改通过'}
              </StatusBadge>
            </>
          ) : (
            <>
              <span>
                第 {overview.activeRound.roundNumber} 轮修改待二次审核（{overview.stats.totalFiles}{' '}
                个改动文件 · {overview.fromSnapshotLabel} → {overview.toSnapshotLabel}）
              </span>
              <StatusBadge tone="info">可指定 AI 复核本次修改</StatusBadge>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canSecondReview && (
            <div
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--accent-primary)',
              }}
              className="inline-flex items-center overflow-hidden rounded border"
            >
              <select
                aria-label="指定执行二次审核的 AI"
                value={selectedReviewer}
                disabled={reviewing}
                onChange={(e) => setSelectedReviewer(e.target.value)}
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  color: 'var(--text-primary)',
                  borderColor: 'var(--border-subtle)',
                }}
                className="max-w-44 border-r px-2 py-1 text-[11px] font-medium outline-none"
              >
                <optgroup label="本机 AI（推荐交叉二审）" style={{ backgroundColor: 'var(--surface-panel)' }}>
                  {primaryCliTools.map((t) => (
                    <option
                      key={`cli:${t.id}`}
                      value={`cli:${t.id}`}
                      style={{ backgroundColor: 'var(--surface-panel)' }}
                    >
                      {shortCliLabel(t.id)}
                      {fixerToolId
                        ? t.id === fixerToolId
                          ? ' (同模型)'
                          : ' (交叉)'
                        : ''}
                      {!t.installed ? ' [未装]' : ''}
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
                        ? ' [未配Key]'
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
                        {shortCliLabel(t.id)} CLI{!t.installed ? ' [未装]' : ''}
                      </option>
                    ))}
                    {otherProviders.map((p) => (
                      <option
                        key={`llm:${p.id}`}
                        value={`llm:${p.id}`}
                        style={{ backgroundColor: 'var(--surface-panel)' }}
                      >
                        {p.displayName.split(' ')[0]} API
                        {!p.hasApiKeyConfigured ? ' [未配Key]' : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              {reviewing ? (
                <button
                  type="button"
                  onClick={() => void handleCancelSecondReview()}
                  style={{
                    backgroundColor: 'var(--status-danger-bg)',
                    color: 'var(--status-danger)',
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold"
                >
                  <StopCircle size={12} />
                  <span>二审中...中止</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!selectedReviewerMeta?.ready}
                  onClick={() => void handleRunSecondReview()}
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: 'var(--accent-primary-text)',
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold hover:opacity-90 disabled:opacity-45"
                  title={
                    isCrossReview
                      ? `使用另一家 AI (${selectedReviewerMeta?.label}) 对本轮修改做只读交叉二审`
                      : `使用 ${selectedReviewerMeta?.label ?? '指定 AI'} 对本轮修改做只读二次审核`
                  }
                >
                  <ShieldCheck size={12} />
                  <span>
                    {activeRoundReport
                      ? `换 ${selectedReviewerMeta?.label ?? 'AI'} 再审`
                      : `让 ${selectedReviewerMeta?.label ?? 'AI'} 二次审核`}
                  </span>
                </button>
              )}
            </div>
          )}

          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="收起二次审核条"
              style={{ color: 'var(--text-muted)' }}
              className="rounded p-0.5 hover:text-[var(--text-primary)]"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* 修改的文件列表（点击直达最新 Diff） */}
      {result && result.modifiedFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {result.modifiedFiles.map((filePath) => (
            <button
              key={filePath}
              type="button"
              onClick={() => onSelectModifiedFile?.(filePath)}
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--domain-fe)',
              }}
              className="font-mono-code inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] hover:underline"
            >
              <FileCode2 size={10} />
              <span>{filePath}</span>
            </button>
          ))}
        </div>
      )}

      {/* AI 修改摘要 */}
      {result?.replySummary && (
        <div
          style={{ color: 'var(--text-secondary)' }}
          className="line-clamp-2 text-[11px]"
          title={result.replySummary}
        >
          {result.replySummary}
        </div>
      )}

      {/* 二审进行中 */}
      {reviewing && (
        <div
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--status-info-border)',
            color: 'var(--status-info)',
          }}
          className="flex items-center gap-2 rounded border px-2.5 py-1.5 text-[11px]"
        >
          <Loader2 size={12} className="shrink-0 animate-spin" />
          <span>
            正在由 <strong>{selectedReviewerMeta?.label}</strong> 只读二审第{' '}
            {overview.activeRound.roundNumber} 轮修改 Diff（不改文件、不抢焦点）...
          </span>
        </div>
      )}

      {/* 二审出错 */}
      {reviewError && !reviewing && (
        <div
          role="alert"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)',
          }}
          className="flex items-center gap-2 rounded border px-2.5 py-1.5 text-[11px]"
        >
          <AlertTriangle size={12} className="shrink-0" />
          <span>二次审核失败：{reviewError}</span>
        </div>
      )}

      {/* 二审结果摘要卡片 */}
      {activeRoundReport && !reviewing && (
        <div
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor:
              activeRoundReport.payload.findings.length > 0
                ? 'var(--status-warn-border)'
                : 'var(--status-ok-border)',
          }}
          className="flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-1.5 text-[11px]"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                tone={activeRoundReport.payload.findings.length > 0 ? 'warn' : 'ok'}
                icon={<CheckCircle2 size={10} />}
              >
                {activeRoundReport.payload.provenance.providerLabel} 二审结论
              </StatusBadge>
              <span style={{ color: 'var(--text-primary)' }}>
                {activeRoundReport.payload.summaryNote}
              </span>
            </div>
          </div>

          {activeRoundReport.payload.findings.length > 0 && (
            <button
              type="button"
              onClick={() => setWorkbenchLeftTab('risks')}
              style={{
                backgroundColor: 'var(--surface-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="shrink-0 rounded border px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--surface-hover)]"
            >
              查看二审风险 ({activeRoundReport.payload.findings.length})
            </button>
          )}
        </div>
      )}
    </div>
  );
}
