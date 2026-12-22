/**
 * 多仓库父目录选择器（MultiRepoPickerModal）
 * 当用户打开的目录包含多个独立 Git 子仓（如同时含前端/端侧仓与服务端仓）时弹出：
 * - 单选任意子仓直接作为单仓打开
 * - 或一键选择「主仓 + 对端仓」开启前后端双仓联审
 */
import { useEffect, useState } from 'react';
import { FolderGit2, GitBranch, Link2, Server, Smartphone, Layers, X } from 'lucide-react';
import type { ProjectRole } from '@core/domain/types';
import { StatusBadge } from './Badge';
import { useReviewStore } from '../store/useReviewStore';

function roleMeta(role: ProjectRole): { label: string; tone: 'fe' | 'be' | 'contract' } {
  if (role === 'server') return { label: '服务端', tone: 'be' };
  if (role === 'fullstack') return { label: '全栈同仓', tone: 'contract' };
  return { label: '客户端 / 前端', tone: 'fe' };
}

export function MultiRepoPickerModal() {
  const picker = useReviewStore((s) => s.multiRepoPicker);
  const close = useReviewStore((s) => s.closeMultiRepoPicker);
  const openFromMultiRepoPicker = useReviewStore((s) => s.openFromMultiRepoPicker);

  const [mode, setMode] = useState<'single' | 'paired'>('single');
  const [primaryPath, setPrimaryPath] = useState('');
  const [companionPath, setCompanionPath] = useState('');

  useEffect(() => {
    if (!picker || picker.repos.length === 0) return;
    const firstClient = picker.repos.find((r) => r.projectRole === 'client');
    const firstServer = picker.repos.find((r) => r.projectRole === 'server');
    if (firstClient && firstServer) {
      setMode('paired');
      setPrimaryPath(firstClient.rootPath);
      setCompanionPath(firstServer.rootPath);
    } else {
      setMode('single');
      setPrimaryPath(picker.repos[0].rootPath);
      setCompanionPath(picker.repos[1]?.rootPath ?? '');
    }
  }, [picker]);

  if (!picker) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div
        role="dialog"
        aria-label="选择要审查的仓库"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-default)',
        }}
        className="flex max-h-[85vh] w-[580px] max-w-full flex-col rounded-lg border shadow-2xl"
      >
        <div
          style={{ borderColor: 'var(--border-subtle)' }}
          className="flex items-center justify-between border-b px-4 py-3"
        >
          <div className="flex items-center gap-2">
            <FolderGit2 size={15} style={{ color: 'var(--domain-fe)' }} />
            <h2 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
              检测到 {picker.repos.length} 个独立 Git 仓库
            </h2>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="关闭弹窗"
            style={{ color: 'var(--text-muted)' }}
            className="rounded p-1 hover:bg-[var(--surface-elevated)]"
          >
            <X size={15} />
          </button>
        </div>

        <div className="flex flex-col gap-3 overflow-y-auto p-4 text-xs">
          <div style={{ color: 'var(--text-muted)' }} className="font-mono-code truncate text-[11px]">
            目录：{picker.parentPath}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMode('single')}
              style={{
                backgroundColor: mode === 'single' ? 'var(--surface-elevated)' : 'var(--surface-inset)',
                borderColor: mode === 'single' ? 'var(--accent-primary)' : 'var(--border-default)',
                color: mode === 'single' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
              className="rounded border px-3 py-1.5 text-xs font-medium"
            >
              打开单个仓库
            </button>
            <button
              type="button"
              onClick={() => setMode('paired')}
              style={{
                backgroundColor: mode === 'paired' ? 'var(--surface-elevated)' : 'var(--surface-inset)',
                borderColor: mode === 'paired' ? 'var(--accent-primary)' : 'var(--border-default)',
                color: mode === 'paired' ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
              className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium"
            >
              <Link2 size={13} />
              <span>双仓联审（客户端 + 服务端）</span>
            </button>
          </div>

          {mode === 'single' ? (
            <div className="flex flex-col gap-1.5">
              {picker.repos.map((repo) => {
                const rm = roleMeta(repo.projectRole);
                const selected = primaryPath === repo.rootPath;
                return (
                  <button
                    key={repo.rootPath}
                    type="button"
                    onClick={() => setPrimaryPath(repo.rootPath)}
                    onDoubleClick={() => void openFromMultiRepoPicker(repo.rootPath)}
                    style={{
                      backgroundColor: selected ? 'var(--surface-elevated)' : 'var(--surface-inset)',
                      borderColor: selected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    }}
                    className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-left transition-colors hover:border-[var(--border-strong)]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {repo.projectRole === 'server' ? (
                          <Server size={13} style={{ color: 'var(--domain-be)' }} />
                        ) : repo.projectRole === 'fullstack' ? (
                          <Layers size={13} style={{ color: 'var(--domain-contract)' }} />
                        ) : (
                          <Smartphone size={13} style={{ color: 'var(--domain-fe)' }} />
                        )}
                        <span style={{ color: 'var(--text-primary)' }} className="truncate font-semibold">
                          {repo.name}
                        </span>
                        <StatusBadge tone={rm.tone}>{repo.projectStackLabel}</StatusBadge>
                      </div>
                      <div
                        style={{ color: 'var(--text-muted)' }}
                        className="font-mono-code mt-1 truncate text-[10px]"
                      >
                        {repo.rootPath}
                      </div>
                    </div>
                    {repo.branchName && (
                      <span
                        style={{ color: 'var(--text-muted)' }}
                        className="font-mono-code inline-flex shrink-0 items-center gap-1 text-[11px]"
                      >
                        <GitBranch size={11} />
                        {repo.branchName}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>主仓库（优先进入审查，通常选客户端/前端仓）</span>
                <select
                  value={primaryPath}
                  onChange={(e) => setPrimaryPath(e.target.value)}
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2.5 py-2 text-xs outline-none"
                >
                  {picker.repos.map((r) => (
                    <option key={r.rootPath} value={r.rootPath} style={{ backgroundColor: 'var(--surface-panel)' }}>
                      {r.name} — {r.projectStackLabel}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }}>关联对端仓库（例如服务端/后端仓）</span>
                <select
                  value={companionPath}
                  onChange={(e) => setCompanionPath(e.target.value)}
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2.5 py-2 text-xs outline-none"
                >
                  {picker.repos.map((r) => (
                    <option key={r.rootPath} value={r.rootPath} style={{ backgroundColor: 'var(--surface-panel)' }}>
                      {r.name} — {r.projectStackLabel}
                    </option>
                  ))}
                </select>
              </label>

              {primaryPath === companionPath && (
                <div style={{ color: 'var(--status-danger)' }} className="text-[11px]">
                  请选择两个不同的仓库进行双仓联审。
                </div>
              )}
            </div>
          )}
        </div>

        <div
          style={{ borderColor: 'var(--border-subtle)' }}
          className="flex justify-end gap-2 border-t px-4 py-3"
        >
          <button
            type="button"
            onClick={close}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            className="rounded border px-3 py-1.5 text-xs"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!primaryPath || (mode === 'paired' && (!companionPath || primaryPath === companionPath))}
            onClick={() =>
              void openFromMultiRepoPicker(primaryPath, mode === 'paired' ? companionPath : null)
            }
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-primary-text)',
            }}
            className="rounded px-4 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {mode === 'paired' ? '开启双仓联审' : '打开所选仓库'}
          </button>
        </div>
      </div>
    </div>
  );
}
