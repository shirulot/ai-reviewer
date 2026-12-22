/**
 * 按需加载代码 Diff 阅读器（Unified / Split 双模式 + 多语言语法高亮）
 * 支持大文件跳过提示、二进制文件说明、Lockfile 依赖变更摘要与按文件类型自动语法着色，
 * 全部 Token 以纯 React 节点渲染，绝不使用 dangerouslySetInnerHTML。
 */
import { Fragment, useMemo } from 'react';
import { AlertCircle, Columns2, FileWarning, List } from 'lucide-react';
import type { DiffLine, FileDiffDetail } from '@core/domain/types';
import type { DiffLayoutMode } from '../../store/useReviewStore';
import {
  detectCodeLanguage,
  highlightDiffHunkLines,
  type SyntaxSegment,
} from './syntaxHighlighter';

interface DiffViewerProps {
  detail: FileDiffDetail | null;
  loading: boolean;
  layout: DiffLayoutMode;
  focusedLineNumber?: number | null;
  onChangeLayout: (mode: DiffLayoutMode) => void;
}

interface IndexedDiffLine {
  line: DiffLine;
  index: number;
}

interface SplitRow {
  left: IndexedDiffLine | null;
  right: IndexedDiffLine | null;
}

/** 将单个 Hunk 的行序列对齐为左右分栏（Split）行，并保留原行索引用于精确取高亮 Token */
function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === 'context') {
      const item: IndexedDiffLine = { line, index: i };
      rows.push({ left: item, right: item });
      i += 1;
      continue;
    }

    const dels: IndexedDiffLine[] = [];
    const adds: IndexedDiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') {
      dels.push({ line: lines[i], index: i });
      i += 1;
    }
    while (i < lines.length && lines[i].type === 'add') {
      adds.push({ line: lines[i], index: i });
      i += 1;
    }

    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k += 1) {
      rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return rows;
}

function renderSyntaxSegments(segments: SyntaxSegment[] | undefined, fallbackText: string) {
  if (!segments || segments.length === 0) return fallbackText;
  return segments.map((seg, idx) =>
    seg.className ? (
      <span key={idx} className={seg.className}>
        {seg.text}
      </span>
    ) : (
      <Fragment key={idx}>{seg.text}</Fragment>
    ),
  );
}

export function DiffViewer({
  detail,
  loading,
  layout,
  focusedLineNumber,
  onChangeLayout,
}: DiffViewerProps) {
  const { detectedLang, highlightedHunks } = useMemo(() => {
    if (!detail || detail.isSkipped || detail.hunks.length === 0) {
      return {
        detectedLang: detail ? detectCodeLanguage(detail.path) : null,
        highlightedHunks: [],
      };
    }

    const sampleLines: string[] = [];
    for (const hunk of detail.hunks) {
      for (const line of hunk.lines) {
        sampleLines.push(line.content);
        if (sampleLines.length >= 60) break;
      }
      if (sampleLines.length >= 60) break;
    }

    const lang = detectCodeLanguage(detail.path, sampleLines);
    const hunks = detail.hunks.map((hunk) => highlightDiffHunkLines(lang.id, hunk.lines));
    return { detectedLang: lang, highlightedHunks: hunks };
  }, [detail]);

  if (loading) {
    return (
      <div className="flex flex-1 flex-col gap-2 p-4" aria-busy="true">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div
            key={idx}
            style={{ backgroundColor: 'var(--surface-elevated)' }}
            className="h-5 animate-pulse rounded"
          />
        ))}
      </div>
    );
  }

  if (!detail) {
    return (
      <div
        style={{ color: 'var(--text-muted)' }}
        className="flex flex-1 items-center justify-center text-xs"
      >
        请在左侧选择一个文件查看按需加载的 Diff 详情
      </div>
    );
  }

  const hasSyntax = Boolean(detectedLang?.id);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Diff 工具栏 */}
      <div
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-subtle)',
        }}
        className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            style={{ color: 'var(--text-primary)' }}
            className="font-mono-code truncate font-medium"
          >
            {detail.oldPath ? `${detail.oldPath} → ${detail.path}` : detail.path}
          </span>
          {detectedLang && (
            <span
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor: 'var(--border-default)',
                color: hasSyntax ? 'var(--domain-fe)' : 'var(--text-muted)',
              }}
              className="font-mono-code shrink-0 rounded border px-1.5 py-0.5 text-[10px]"
              title={
                hasSyntax
                  ? `已按代码类型启用 ${detectedLang.label} 语法高亮`
                  : '未匹配特定语言，以纯文本展示'
              }
            >
              {detectedLang.label}
            </span>
          )}
          {detail.truncated && (
            <span style={{ color: 'var(--status-warn)' }} className="shrink-0 text-[11px]">
              (超出 2000 行渲染阈值已截断)
            </span>
          )}
        </div>

        <div
          style={{
            backgroundColor: 'var(--surface-inset)',
            borderColor: 'var(--border-default)',
          }}
          className="inline-flex shrink-0 rounded border p-0.5"
        >
          <button
            type="button"
            onClick={() => onChangeLayout('unified')}
            style={{
              backgroundColor: layout === 'unified' ? 'var(--surface-elevated)' : 'transparent',
              color: layout === 'unified' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px]"
          >
            <List size={12} />
            <span>Unified</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeLayout('split')}
            style={{
              backgroundColor: layout === 'split' ? 'var(--surface-elevated)' : 'transparent',
              color: layout === 'split' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px]"
          >
            <Columns2 size={12} />
            <span>Split (D)</span>
          </button>
        </div>
      </div>

      {/* Lockfile 依赖摘要卡片 */}
      {detail.lockfileSummary && detail.lockfileSummary.length > 0 && (
        <div
          style={{
            backgroundColor: 'var(--status-warn-bg)',
            borderColor: 'var(--status-warn-border)',
          }}
          className="m-3 rounded border p-3"
        >
          <div
            style={{ color: 'var(--status-warn)' }}
            className="flex items-center gap-1.5 text-xs font-semibold"
          >
            <AlertCircle size={14} />
            <span>Lockfile 依赖版本变化摘要</span>
          </div>
          <ul
            style={{ color: 'var(--text-primary)' }}
            className="font-mono-code mt-2 max-h-40 space-y-1 overflow-y-auto pl-4 text-[11px]"
          >
            {detail.lockfileSummary.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 跳过解析或二进制说明 */}
      {detail.isSkipped ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <FileWarning size={26} style={{ color: 'var(--status-warn)' }} />
          <div style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
            {detail.isBinary ? '二进制文件变更' : '已显式降级跳过逐行文本 Diff'}
          </div>
          <p style={{ color: 'var(--text-secondary)' }} className="max-w-md text-xs">
            {detail.skipReason}
          </p>
        </div>
      ) : detail.hunks.length === 0 ? (
        <div
          style={{ color: 'var(--text-muted)' }}
          className="flex flex-1 items-center justify-center text-xs"
        >
          该文件仅变更了元信息/空文件或内容未发现文本行差异
        </div>
      ) : (
        <div
          style={{ backgroundColor: 'var(--surface-inset)' }}
          className="font-mono-code code-syntax flex-1 overflow-auto text-[12px] leading-5"
        >
          {detail.hunks.map((hunk, hIdx) => {
            const highlighted = highlightedHunks[hIdx];
            return (
              <div key={hIdx} className="mb-2">
                <div
                  style={{
                    backgroundColor: 'var(--diff-hunk-bg)',
                    color: 'var(--domain-fe)',
                    borderColor: 'var(--border-subtle)',
                  }}
                  className="border-y px-3 py-1 text-[11px]"
                >
                  {hunk.header}
                </div>

                {layout === 'unified' ? (
                  <table className="w-full border-collapse">
                    <tbody>
                      {hunk.lines.map((line, lIdx) => {
                        const isFocused =
                          focusedLineNumber != null &&
                          (line.newLineNumber === focusedLineNumber ||
                            line.oldLineNumber === focusedLineNumber);
                        const rowBg = isFocused
                          ? 'var(--status-warn-bg)'
                          : line.type === 'add'
                            ? 'var(--diff-add-bg)'
                            : line.type === 'del'
                              ? 'var(--diff-del-bg)'
                              : 'transparent';
                        const gutterBg = isFocused
                          ? 'var(--status-warn-border)'
                          : line.type === 'add'
                            ? 'var(--diff-add-gutter)'
                            : line.type === 'del'
                              ? 'var(--diff-del-gutter)'
                              : 'transparent';
                        const signColor =
                          line.type === 'add'
                            ? 'var(--diff-add-text)'
                            : line.type === 'del'
                              ? 'var(--diff-del-text)'
                              : 'var(--text-muted)';
                        const codeBaseColor = hasSyntax
                          ? 'var(--text-primary)'
                          : line.type === 'add'
                            ? 'var(--diff-add-text)'
                            : line.type === 'del'
                              ? 'var(--diff-del-text)'
                              : 'var(--text-primary)';
                        const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
                        const segments =
                          line.type === 'del'
                            ? highlighted?.oldSideByLineIndex.get(lIdx)
                            : highlighted?.newSideByLineIndex.get(lIdx);

                        return (
                          <tr key={lIdx} style={{ backgroundColor: rowBg }}>
                            <td
                              style={{
                                backgroundColor: gutterBg,
                                color: 'var(--text-muted)',
                              }}
                              className="w-11 select-none px-2 text-right text-[11px]"
                            >
                              {line.oldLineNumber ?? ''}
                            </td>
                            <td
                              style={{
                                backgroundColor: gutterBg,
                                color: 'var(--text-muted)',
                              }}
                              className="w-11 select-none px-2 text-right text-[11px]"
                            >
                              {line.newLineNumber ?? ''}
                            </td>
                            <td
                              style={{ color: signColor }}
                              className="w-5 select-none text-center font-semibold"
                            >
                              {sign}
                            </td>
                            <td
                              style={{ color: codeBaseColor }}
                              className="pr-4 whitespace-pre"
                            >
                              {renderSyntaxSegments(segments, line.content)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <table className="w-full table-fixed border-collapse">
                    <tbody>
                      {buildSplitRows(hunk.lines).map((pair, rIdx) => {
                        const leftIsDel = pair.left?.line.type === 'del';
                        const rightIsAdd = pair.right?.line.type === 'add';
                        const leftSegments = pair.left
                          ? highlighted?.oldSideByLineIndex.get(pair.left.index)
                          : undefined;
                        const rightSegments = pair.right
                          ? highlighted?.newSideByLineIndex.get(pair.right.index)
                          : undefined;

                        return (
                          <tr key={rIdx}>
                            {/* 左侧：旧版本 */}
                            <td
                              style={{
                                backgroundColor: leftIsDel
                                  ? 'var(--diff-del-gutter)'
                                  : 'transparent',
                                color: 'var(--text-muted)',
                              }}
                              className="w-10 select-none px-1.5 text-right text-[11px]"
                            >
                              {pair.left?.line.oldLineNumber ?? ''}
                            </td>
                            <td
                              style={{
                                backgroundColor: leftIsDel ? 'var(--diff-del-bg)' : 'transparent',
                                color: leftIsDel ? 'var(--diff-del-text)' : 'var(--text-muted)',
                              }}
                              className="w-4 select-none text-center font-semibold"
                            >
                              {leftIsDel ? '-' : ''}
                            </td>
                            <td
                              style={{
                                backgroundColor: leftIsDel ? 'var(--diff-del-bg)' : 'transparent',
                                color:
                                  !hasSyntax && leftIsDel
                                    ? 'var(--diff-del-text)'
                                    : 'var(--text-primary)',
                                borderColor: 'var(--border-subtle)',
                              }}
                              className="overflow-x-hidden border-r pr-2 whitespace-pre"
                            >
                              {pair.left
                                ? renderSyntaxSegments(leftSegments, pair.left.line.content)
                                : ''}
                            </td>

                            {/* 右侧：新版本 */}
                            <td
                              style={{
                                backgroundColor: rightIsAdd
                                  ? 'var(--diff-add-gutter)'
                                  : 'transparent',
                                color: 'var(--text-muted)',
                              }}
                              className="w-10 select-none px-1.5 text-right text-[11px]"
                            >
                              {pair.right?.line.newLineNumber ?? ''}
                            </td>
                            <td
                              style={{
                                backgroundColor: rightIsAdd ? 'var(--diff-add-bg)' : 'transparent',
                                color: rightIsAdd ? 'var(--diff-add-text)' : 'var(--text-muted)',
                              }}
                              className="w-4 select-none text-center font-semibold"
                            >
                              {rightIsAdd ? '+' : ''}
                            </td>
                            <td
                              style={{
                                backgroundColor: rightIsAdd ? 'var(--diff-add-bg)' : 'transparent',
                                color:
                                  !hasSyntax && rightIsAdd
                                    ? 'var(--diff-add-text)'
                                    : 'var(--text-primary)',
                              }}
                              className="overflow-x-hidden pr-2 whitespace-pre"
                            >
                              {pair.right
                                ? renderSyntaxSegments(rightSegments, pair.right.line.content)
                                : ''}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
