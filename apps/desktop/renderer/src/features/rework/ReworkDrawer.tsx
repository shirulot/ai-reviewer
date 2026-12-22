/**
 * 修改池与 AI 批量修改抽屉（ReworkDrawer）
 * 支持在审阅过程中把各文件/风险的修改意见先放入修改池，最后统一选定本机官方 AI CLI
 * （Antigravity agy / Codex / DeepSeek dsh / 其他 Claude Code）一次性提交修改并自动捕获下一轮 Diff。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  Play,
  Sparkles,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react';
import type { LocalCliToolId, LocalCliToolStatus } from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { StatusBadge } from '../../components/Badge';
import { PostFixSecondReviewBanner } from '../../components/PostFixSecondReviewBanner';
import { useReviewStore } from '../../store/useReviewStore';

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

export function ReworkDrawer() {
  const overview = useReviewStore((s) => s.overview);
  const open = useReviewStore((s) => s.reworkDrawerOpen);
  const setOpen = useReviewStore((s) => s.setReworkDrawerOpen);
  const removeReworkItem = useReviewStore((s) => s.removeReworkItem);
  const simulateDemoAiFix = useReviewStore((s) => s.simulateDemoAiFix);
  const applyLoadedOverviewExternally = useReviewStore((s) => s.applyLoadedOverviewExternally);
  const drillDownToBlockInWorkbench = useReviewStore((s) => s.drillDownToBlockInWorkbench);
  const lastFixResult = useReviewStore((s) => s.lastFixResult);
  const setLastFixResult = useReviewStore((s) => s.setLastFixResult);
  const showToast = useReviewStore((s) => s.showToast);

  const [markdown, setMarkdown] = useState('');
  const [itemCount, setItemCount] = useState(0);
  const [copied, setCopied] = useState(false);
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);

  const [cliTools, setCliTools] = useState<LocalCliToolStatus[]>([]);
  const [selectedCli, setSelectedCli] = useState<LocalCliToolId>('agy');
  const [extraInstruction, setExtraInstruction] = useState('');
  const [runningBatchFix, setRunningBatchFix] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !overview) return;
    let cancelled = false;
    setBatchError(null);

    void Promise.all([
      getDesktopBridge().buildReworkPrompt({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
      }),
      getDesktopBridge().listLocalCliTools(),
    ]).then(([promptRes, tools]) => {
      if (cancelled) return;
      setMarkdown(promptRes.markdown);
      setItemCount(promptRes.itemCount);
      setCliTools(tools);

      const saved = window.localStorage.getItem(PREFERRED_FIX_CLI_KEY) as LocalCliToolId | null;
      if (saved && tools.some((t) => t.id === saved && t.installed)) {
        setSelectedCli(saved);
        return;
      }
      const preferred =
        tools.find((t) => t.id === 'agy' && t.installed) ??
        tools.find((t) => t.id === 'codex' && t.installed) ??
        tools.find((t) => t.id === 'dsh' && t.installed) ??
        tools.find((t) => t.installed) ??
        tools[0];
      if (preferred) setSelectedCli(preferred.id);
    });

    return () => {
      cancelled = true;
    };
  }, [open, overview]);

  const openReworkItems = useMemo(
    () => (overview?.reworkItems ?? []).filter((i) => i.status !== 'resolved'),
    [overview?.reworkItems],
  );
  const reworkFindings = useMemo(
    () =>
      (overview?.findings ?? []).filter(
        (f) => f.lifecycleStatus === 'rework_requested' || f.lifecycleStatus === 'still_present',
      ),
    [overview?.findings],
  );
  const reworkFiles = useMemo(() => {
    if (!overview) return [];
    const covered = new Set(openReworkItems.map((i) => i.filePath).filter(Boolean));
    return overview.filesMeta.filter(
      (f) => f.decisionStatus === 'rework_requested' && !covered.has(f.path),
    );
  }, [overview, openReworkItems]);

  if (!open || !overview) return null;

  const primaryCliTools = cliTools.filter((t) => t.group !== 'other');
  const otherCliTools = cliTools.filter((t) => t.group === 'other');
  const selectedCliStatus = cliTools.find((t) => t.id === selectedCli);
  const cliLabel = shortCliName(selectedCli);
  const effectiveCount = Math.max(
    itemCount,
    openReworkItems.length + reworkFindings.length + reworkFiles.length,
  );

  const handleSelectCli = (toolId: LocalCliToolId) => {
    setSelectedCli(toolId);
    try {
      window.localStorage.setItem(PREFERRED_FIX_CLI_KEY, toolId);
    } catch {
      // ignore
    }
  };

  const handleBatchSubmitToAi = async () => {
    if (runningBatchFix) return;
    if (effectiveCount === 0 && !extraInstruction.trim()) {
      showToast('info', '修改池为空，请先在审阅台把要改的问题加入修改池');
      return;
    }
    setRunningBatchFix(true);
    setBatchError(null);

    try {
      const res = await getDesktopBridge().executeLocalCliBatchFix({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        toolId: selectedCli,
        extraInstruction: extraInstruction.trim() || undefined,
      });
      applyLoadedOverviewExternally(res.overview);
      setLastFixResult(res);
      if (res.didModifyFiles) {
        setExtraInstruction('');
        showToast(
          'success',
          `${cliLabel} 已批量修改 ${res.modifiedFiles.length} 个文件，已切至最新 Diff，可直接指定 AI 二审`,
        );
      } else {
        showToast('info', `${cliLabel} 已完成回复，未检测到磁盘文件改动`);
      }
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningBatchFix(false);
    }
  };

  const handleCancelBatchFix = async () => {
    await getDesktopBridge().cancelLlmAnalysis(overview.session.id);
    setRunningBatchFix(false);
  };

  const handleCopy = async () => {
    await getDesktopBridge().copyTextToClipboard(markdown);
    setCopied(true);
    showToast('success', '已复制修改池合并指令，可直接贴给任意 AI 助手');
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55">
      <div
        role="dialog"
        aria-label="修改池与 AI 批量提交"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-default)',
        }}
        className="flex h-full w-[580px] max-w-full flex-col border-l shadow-2xl"
      >
        {/* 顶栏 */}
        <div
          style={{ borderColor: 'var(--border-subtle)' }}
          className="flex items-center justify-between border-b px-4 py-3"
        >
          <div className="flex items-center gap-2">
            <Sparkles size={15} style={{ color: 'var(--accent-primary)' }} />
            <h2 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
              修改池（汇总一起交给 AI 修改）
            </h2>
            <StatusBadge tone={effectiveCount > 0 ? 'info' : 'neutral'}>
              {effectiveCount} 项待改
            </StatusBadge>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="关闭修改池"
            style={{ color: 'var(--text-muted)' }}
            className="rounded p-1 hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)]"
          >
            <X size={16} />
          </button>
        </div>

        {/* 一键批量提交区 */}
        <div
          style={{
            backgroundColor: 'var(--surface-inset)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex flex-col gap-2.5 border-b p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <span style={{ color: 'var(--text-secondary)' }} className="font-medium">
                选择执行修改的 AI：
              </span>
              <select
                aria-label="选择批量修改使用的 AI CLI"
                value={selectedCli}
                disabled={runningBatchFix}
                onChange={(e) => handleSelectCli(e.target.value as LocalCliToolId)}
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
                className="rounded border px-2.5 py-1 text-xs font-medium outline-none"
              >
                <optgroup label="常用本机 AI" style={{ backgroundColor: 'var(--surface-panel)' }}>
                  {primaryCliTools.map((t) => (
                    <option key={t.id} value={t.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
                      {t.displayName.replace(' (本机官方)', '')}
                      {!t.installed ? ' (未安装)' : ''}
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
                        {t.displayName.replace(' (本机官方)', '')}
                        {!t.installed ? ' (未安装)' : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            {runningBatchFix ? (
              <button
                type="button"
                onClick={() => void handleCancelBatchFix()}
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)',
                }}
                className="inline-flex items-center gap-1.5 rounded border px-3.5 py-1.5 text-xs font-semibold"
              >
                <StopCircle size={13} />
                <span>修改中...中止</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  (effectiveCount === 0 && !extraInstruction.trim()) ||
                  (selectedCliStatus !== undefined && !selectedCliStatus.installed)
                }
                onClick={() => void handleBatchSubmitToAi()}
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary-text)',
                }}
                className="inline-flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-40"
              >
                <Sparkles size={13} />
                <span>
                  使用 {cliLabel} 一起修改{effectiveCount > 0 ? ` (${effectiveCount} 项)` : ''}
                </span>
              </button>
            )}
          </div>

          <input
            type="text"
            value={extraInstruction}
            disabled={runningBatchFix}
            onChange={(e) => setExtraInstruction(e.target.value)}
            placeholder="补充整体修改要求（可选，例如：只做最小修复，顺便核对相关单测）"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            className="rounded border px-2.5 py-1.5 text-xs outline-none"
          />

          {runningBatchFix && (
            <div
              style={{ color: 'var(--status-info)' }}
              className="flex items-center gap-2 text-[11px]"
            >
              <Loader2 size={12} className="animate-spin" />
              <span>
                正在后台调用 {cliLabel} 按修改池逐项改写代码（不抢焦点，完成后自动捕获最新 Diff）...
              </span>
            </div>
          )}

          {batchError && !runningBatchFix && (
            <div
              role="alert"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)',
              }}
              className="flex items-center gap-2 rounded border px-2.5 py-2 text-[11px]"
            >
              <AlertTriangle size={13} className="shrink-0" />
              <span>{batchError}</span>
            </div>
          )}

          {lastFixResult &&
            lastFixResult.overview.session.id === overview.session.id &&
            !runningBatchFix && (
              <div className="overflow-hidden rounded border border-[var(--border-subtle)]">
                <PostFixSecondReviewBanner
                  result={lastFixResult}
                  overview={overview}
                  onSelectModifiedFile={(filePath) => {
                    setOpen(false);
                    drillDownToBlockInWorkbench(null, filePath, null);
                  }}
                  onDismiss={() => setLastFixResult(null)}
                />
              </div>
            )}
        </div>

        {/* 主体：池内修改项列表 + 可折叠 Markdown 备用导出 */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          {effectiveCount === 0 ? (
            <div
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
              className="rounded-md border px-4 py-8 text-center text-xs"
            >
              <div>修改池目前是空的。</div>
              <div className="mt-1 text-[11px]">
                在看代码时，点击风险卡片或底部输入框旁的「+ 加入修改池」，把多处意见收齐后再回到这里一起提交给 AI 修改。
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div style={{ color: 'var(--text-secondary)' }} className="text-xs font-semibold">
                待一起提交的修改项 ({effectiveCount})
              </div>

              {openReworkItems.map((item, idx) => (
                <div
                  key={item.id}
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                  }}
                  className="flex items-start justify-between gap-2 rounded-md border p-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        style={{ color: 'var(--accent-primary)' }}
                        className="font-mono-code text-[10px] font-semibold"
                      >
                        #{idx + 1}
                      </span>
                      <span
                        style={{ color: 'var(--text-muted)' }}
                        className="font-mono-code truncate text-[10px]"
                      >
                        {item.filePath ?? `区片: ${item.blockId ?? '全局'}`}
                        {item.lineRange ? `:${item.lineRange}` : ''}
                      </span>
                    </div>
                    <div
                      style={{ color: 'var(--text-primary)' }}
                      className="mt-1 whitespace-pre-wrap text-xs leading-relaxed"
                    >
                      {item.instruction}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeReworkItem(item.id)}
                    aria-label="移出修改池"
                    title="移出修改池"
                    style={{ color: 'var(--text-muted)' }}
                    className="shrink-0 rounded p-1 hover:text-[var(--status-danger)]"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}

              {reworkFindings.map((fnd) => (
                <div
                  key={fnd.id}
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--status-danger-border)',
                  }}
                  className="flex flex-col gap-1 rounded-md border p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      style={{ color: 'var(--text-muted)' }}
                      className="font-mono-code truncate text-[10px]"
                    >
                      {fnd.filePath ?? '全局'}
                      {fnd.lineNumber ? `:L${fnd.lineNumber}` : ''}
                    </span>
                    <StatusBadge tone="danger">风险返工</StatusBadge>
                  </div>
                  <div style={{ color: 'var(--text-primary)' }} className="font-medium">
                    {fnd.title}
                  </div>
                  <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                    {fnd.humanNote || fnd.riskExplanation}
                  </div>
                </div>
              ))}

              {reworkFiles.map((file) => (
                <div
                  key={file.fileKey}
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--status-warn-border)',
                  }}
                  className="flex flex-col gap-1 rounded-md border p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      style={{ color: 'var(--text-muted)' }}
                      className="font-mono-code truncate text-[10px]"
                    >
                      {file.path}
                    </span>
                    <StatusBadge tone="warn">文件返工</StatusBadge>
                  </div>
                  <div style={{ color: 'var(--text-primary)' }}>
                    {file.decisionNote || '请核查并修正此文件改动'}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 备用：手动复制合并后的 Markdown Prompt */}
          <div
            style={{ borderColor: 'var(--border-subtle)' }}
            className="flex flex-col gap-2 border-t pt-3"
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowMarkdownPreview((v) => !v)}
                style={{ color: 'var(--text-muted)' }}
                className="inline-flex items-center gap-1 text-[11px] hover:text-[var(--text-primary)]"
              >
                {showMarkdownPreview ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>备用：查看合并后的 Markdown 修改指令</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopy()}
                style={{
                  backgroundColor: 'var(--surface-elevated)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
                className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] hover:text-[var(--text-primary)]"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                <span>{copied ? '已复制' : '复制指令'}</span>
              </button>
            </div>

            {showMarkdownPreview && (
              <textarea
                readOnly
                rows={10}
                value={markdown}
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
                className="font-mono-code resize-none rounded border p-2.5 text-[11px] leading-relaxed outline-none"
              />
            )}
          </div>
        </div>

        {/* 底部演示闭环快捷按钮 */}
        {overview.canSimulateDemoFix && (
          <div
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-subtle)',
            }}
            className="flex items-center justify-between gap-2 border-t px-4 py-3 text-xs"
          >
            <span style={{ color: 'var(--text-secondary)' }}>
              演示模式快捷体验：模拟编码 AI 执行上述修改池并拍摄 S2
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void simulateDemoAiFix();
              }}
              style={{
                backgroundColor: 'var(--status-ok-bg)',
                borderColor: 'var(--status-ok-border)',
                color: 'var(--status-ok)',
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded border px-3 py-1.5 font-medium hover:opacity-90"
            >
              <Play size={12} />
              <span>模拟修复 → S2 复审</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
