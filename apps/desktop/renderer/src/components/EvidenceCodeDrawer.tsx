/**
 * 按需代码证据抽屉（EvidenceCodeDrawer）
 * 在「决策简报台」中，正常情况无需逐行读代码；只有对某张决策卡、行为卡、契约或硬伤存疑时，
 * 点「看证据代码」在右侧直接滑出高亮 Diff 定位到目标行，核实完关闭即可无缝继续拍板。
 */
import { useEffect, useState } from 'react';
import { ArrowUpRight, FileCode2, Plus, X } from 'lucide-react';
import type { FileDiffDetail } from '@core/domain/types';
import { getDesktopBridge } from '../bridge/desktopApi';
import { DiffViewer } from '../features/workbench/DiffViewer';
import { useReviewStore } from '../store/useReviewStore';

export function EvidenceCodeDrawer() {
  const overview = useReviewStore((s) => s.overview);
  const evidence = useReviewStore((s) => s.evidenceDrawer);
  const closeEvidenceDrawer = useReviewStore((s) => s.closeEvidenceDrawer);
  const diffLayout = useReviewStore((s) => s.diffLayout);
  const setDiffLayout = useReviewStore((s) => s.setDiffLayout);
  const drillDownToBlockInWorkbench = useReviewStore((s) => s.drillDownToBlockInWorkbench);
  const addReworkItem = useReviewStore((s) => s.addReworkItem);

  const [detail, setDetail] = useState<FileDiffDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [quickNote, setQuickNote] = useState('');

  useEffect(() => {
    if (!evidence || !overview) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setQuickNote('');

    void getDesktopBridge()
      .getFileDiffDetail({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        compareMode: overview.compareMode,
        targetId: overview.target.id,
        filePath: evidence.filePath,
      })
      .then((res) => {
        if (!cancelled) {
          setDetail(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDetail(null);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [evidence, overview?.session.id, overview?.activeRound.id, overview?.compareMode, overview?.target.id]);

  if (!evidence || !overview) return null;

  const matchedMeta = overview.filesMeta.find((f) => f.path === evidence.filePath);

  const handleAddNoteToPool = async () => {
    const trimmed = quickNote.trim();
    if (!trimmed) return;
    await addReworkItem({
      blockId: matchedMeta?.blockId ?? null,
      filePath: evidence.filePath,
      lineRange: evidence.lineNumber ? `L${evidence.lineNumber}` : undefined,
      reasonCategory: 'logic_issue',
      instruction: trimmed,
    });
    setQuickNote('');
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55">
      <div
        role="dialog"
        aria-label="按需证据代码抽屉"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-default)',
        }}
        className="flex h-full w-[760px] max-w-[92vw] flex-col border-l shadow-2xl"
      >
        {/* 顶栏 */}
        <div
          style={{ borderColor: 'var(--border-subtle)' }}
          className="flex items-center justify-between gap-3 border-b px-4 py-3"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <FileCode2 size={15} style={{ color: 'var(--domain-fe)' }} className="shrink-0" />
              <span
                style={{ color: 'var(--text-primary)' }}
                className="font-mono-code truncate text-xs font-semibold"
              >
                {evidence.filePath}
                {evidence.lineNumber ? `:L${evidence.lineNumber}` : ''}
              </span>
            </div>
            {evidence.title && (
              <div style={{ color: 'var(--text-muted)' }} className="mt-0.5 truncate text-[11px]">
                取证来源：{evidence.title}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const targetPath = evidence.filePath;
                const targetLine = evidence.lineNumber ?? null;
                closeEvidenceDrawer();
                drillDownToBlockInWorkbench(matchedMeta?.blockId ?? null, targetPath, targetLine);
              }}
              style={{
                backgroundColor: 'var(--surface-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
              className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] hover:text-[var(--text-primary)]"
            >
              <span>完整代码台打开</span>
              <ArrowUpRight size={12} />
            </button>
            <button
              type="button"
              onClick={closeEvidenceDrawer}
              aria-label="关闭证据代码抽屉"
              style={{ color: 'var(--text-muted)' }}
              className="rounded p-1 hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)]"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* 语法高亮 Diff 证据区 */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <DiffViewer
            detail={detail}
            loading={loading}
            layout={diffLayout}
            focusedLineNumber={evidence.lineNumber ?? null}
            onChangeLayout={setDiffLayout}
          />
        </div>

        {/* 底部快捷补充意见入修改池 */}
        <div
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-default)',
          }}
          className="flex items-center gap-2 border-t px-4 py-2.5"
        >
          <input
            type="text"
            value={quickNote}
            onChange={(e) => setQuickNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && quickNote.trim()) {
                void handleAddNoteToPool();
              }
            }}
            placeholder="看完证据代码若有修改意见，直接在此输入并回车加入修改池..."
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            className="flex-1 rounded border px-3 py-1.5 text-xs outline-none"
          />
          <button
            type="button"
            disabled={!quickNote.trim()}
            onClick={() => void handleAddNoteToPool()}
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-primary-text)',
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded px-3 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-40"
          >
            <Plus size={13} />
            <span>加入修改池</span>
          </button>
        </div>
      </div>
    </div>
  );
}
