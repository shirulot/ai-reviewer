/**
 * 极简顶部上下文栏（TopContextBar）
 * 聚焦 4 项核心操作：仓库切换 · 审查目标（未提交/Commit） · 刷新改动 · 返工清单，
 * 所有低频高级能力（S0 基线、轮次切换、对比视角、语义分析、双仓关联、演示仓）统一收进「更多 ⋯」二级菜单。
 */
import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Camera,
  ChevronDown,
  ClipboardList,
  FolderGit2,
  FolderOpen,
  GitCommitHorizontal,
  Layers,
  Link2,
  MoreHorizontal,
  Play,
  RefreshCw,
  Sparkles,
  Unlink,
} from 'lucide-react';
import type { CompareMode } from '@core/domain/types';
import { getDesktopBridge, hasDesktopBridge } from '../bridge/desktopApi';
import { useReviewStore } from '../store/useReviewStore';

const COMPARE_MODE_OPTIONS: Array<{ value: CompareMode; label: string }> = [
  { value: 'round_delta', label: '本轮增量 (默认)' },
  { value: 'task_cumulative', label: '任务累计 (基线→当前)' },
  { value: 'pre_existing', label: '任务前既有修改' },
  { value: 'head_to_current', label: '全部未提交改动' },
];

export function TopContextBar() {
  const workspaces = useReviewStore((s) => s.workspaces);
  const overview = useReviewStore((s) => s.overview);
  const companionOverview = useReviewStore((s) => s.companionOverview);
  const loading = useReviewStore((s) => s.loading);

  const pickAndOpenRepository = useReviewStore((s) => s.pickAndOpenRepository);
  const openExistingRepository = useReviewStore((s) => s.openExistingRepository);
  const pickCompanionRepository = useReviewStore((s) => s.pickCompanionRepository);
  const clearCompanionRepository = useReviewStore((s) => s.clearCompanionRepository);
  const loadDemoWorkspace = useReviewStore((s) => s.loadDemoWorkspace);
  const simulateDemoAiFix = useReviewStore((s) => s.simulateDemoAiFix);
  const switchRoundOrCompare = useReviewStore((s) => s.switchRoundOrCompare);
  const captureNextRound = useReviewStore((s) => s.captureNextRound);
  const openBaselineModal = useReviewStore((s) => s.openBaselineModal);
  const setReworkDrawerOpen = useReviewStore((s) => s.setReworkDrawerOpen);
  const setSemanticModalOpen = useReviewStore((s) => s.setSemanticModalOpen);
  const setActiveView = useReviewStore((s) => s.setActiveView);

  const [moreOpen, setMoreOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  // 用人类易懂的简短标签表达当前正在审什么
  const reviewTargetLabel = (() => {
    if (!overview) return '';
    if (overview.toSnapshotLabel.startsWith('Commit ')) {
      return `${overview.fromSnapshotLabel} → ${overview.toSnapshotLabel}`;
    }
    if (overview.rounds.length > 1) {
      return `第 ${overview.activeRound.roundNumber} 轮 · ${overview.fromSnapshotLabel} → ${overview.toSnapshotLabel}`;
    }
    if (overview.compareMode === 'head_to_current') {
      return '当前工作区未提交改动';
    }
    return `${overview.fromSnapshotLabel} → ${overview.toSnapshotLabel}`;
  })();

  const projectRole = overview?.session.policySnapshot.config.projectRole;
  const roleColor =
    projectRole === 'server'
      ? 'var(--domain-be)'
      : projectRole === 'fullstack'
        ? 'var(--domain-contract)'
        : 'var(--domain-fe)';

  const isMac = hasDesktopBridge() ? getDesktopBridge().platform === 'darwin' : false;

  return (
    <header
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-subtle)',
      }}
      className={`${isMac ? 'titlebar-drag pl-20' : 'pl-3'} flex h-12 shrink-0 items-center justify-between gap-3 border-b pr-3 select-none`}
    >
      {/* 1. 左侧：当前仓库切换 + 打开目录 */}
      <div className="titlebar-no-drag flex min-w-0 items-center gap-2">
        <div
          style={{
            backgroundColor: 'var(--surface-inset)',
            borderColor: 'var(--border-default)',
          }}
          className="flex items-center gap-1.5 rounded border px-2 py-1"
        >
          <FolderGit2 size={14} style={{ color: roleColor }} className="shrink-0" />
          <select
            aria-label="切换已打开仓库"
            value={overview?.repository.rootPath ?? ''}
            onChange={(e) => {
              if (e.target.value) void openExistingRepository(e.target.value);
            }}
            style={{ color: 'var(--text-primary)' }}
            className="max-w-52 bg-transparent text-xs font-medium outline-none"
          >
            {workspaces.length === 0 && <option value="">尚未打开仓库</option>}
            {workspaces.map((item) => (
              <option
                key={item.repository.id}
                value={item.repository.rootPath}
                style={{ backgroundColor: 'var(--surface-panel)' }}
              >
                {item.workspace.name}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => void pickAndOpenRepository()}
          disabled={loading}
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-secondary)',
          }}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-medium transition-colors hover:text-[var(--text-primary)] disabled:opacity-50"
          title="打开单个 Git 仓库，或选择包含多个子仓库的项目总目录"
        >
          <FolderOpen size={13} />
          <span>打开项目</span>
        </button>
      </div>

      {/* 2. 中间：当前审查目标（点击切换 Commit / 基线） + 刷新改动 */}
      {overview && (
        <div className="titlebar-no-drag flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => openBaselineModal('commit')}
            disabled={loading}
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            className="inline-flex max-w-80 items-center gap-1.5 rounded border px-2.5 py-1 text-xs transition-colors hover:border-[var(--border-strong)] disabled:opacity-50"
            title="点击切换审查目标：审查最近 Commit、历史提交范围或建立 S0 基线"
          >
            <GitCommitHorizontal size={13} style={{ color: 'var(--domain-fe)' }} className="shrink-0" />
            <span className="truncate font-medium">{reviewTargetLabel}</span>
            <ChevronDown size={12} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => void captureNextRound()}
            disabled={loading}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
            title="AI 改码或返工后，重新抓取最新改动并进入增量复审"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            <span>抓取新改动</span>
          </button>
        </div>
      )}

      {/* 3. 右侧：返工清单 + 低频功能二级菜单（⋯） */}
      <div className="titlebar-no-drag flex items-center gap-2">
        {overview && (
          <button
            type="button"
            onClick={() => setReworkDrawerOpen(true)}
            style={{
              backgroundColor:
                overview.stats.reworkOpenCount > 0
                  ? 'var(--accent-primary)'
                  : 'var(--surface-elevated)',
              borderColor:
                overview.stats.reworkOpenCount > 0
                  ? 'var(--accent-primary)'
                  : 'var(--border-default)',
              color:
                overview.stats.reworkOpenCount > 0
                  ? 'var(--accent-primary-text)'
                  : 'var(--text-primary)',
            }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2.5 py-1 text-xs font-medium transition-opacity hover:opacity-90"
            title="查看修改池并一键交给指定 AI 批量修改"
          >
            <ClipboardList size={13} />
            <span>修改池</span>
            {overview.stats.reworkOpenCount > 0 && (
              <span className="tabular-nums rounded bg-black/25 px-1.5 py-0.5 text-[10px] font-semibold">
                {overview.stats.reworkOpenCount}
              </span>
            )}
          </button>
        )}

        {/* 二级菜单：收纳 S0 基线、轮次、对比视角、双仓关联、语义分析、演示仓 */}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-label="更多高级功能"
            aria-expanded={moreOpen}
            style={{
              backgroundColor: moreOpen ? 'var(--surface-hover)' : 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs hover:text-[var(--text-primary)]"
            title="更多功能：S0 基线、对比视角、关联双仓、语义分析与演示仓"
          >
            <MoreHorizontal size={14} />
          </button>

          {moreOpen && (
            <div
              role="menu"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
              }}
              className="absolute right-0 top-9 z-50 flex w-64 flex-col gap-1 rounded-lg border p-2 text-xs shadow-2xl"
            >
              {overview && (
                <>
                  {/* 轮次与高级对比视角（仅在打开仓库时提供） */}
                  {overview.rounds.length > 1 && (
                    <div className="flex items-center justify-between gap-2 px-2 py-1">
                      <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                        审查轮次
                      </span>
                      <select
                        aria-label="选择审查轮次"
                        value={overview.activeRound.id}
                        onChange={(e) => {
                          setMoreOpen(false);
                          void switchRoundOrCompare({ roundId: e.target.value });
                        }}
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                        className="font-mono-code rounded border px-2 py-0.5 text-[11px] outline-none"
                      >
                        {overview.rounds.map((r) => (
                          <option
                            key={r.id}
                            value={r.id}
                            style={{ backgroundColor: 'var(--surface-panel)' }}
                          >
                            {r.roundNumber === 0 ? 'S0 基线' : `第 ${r.roundNumber} 轮 (R${r.roundNumber})`}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 px-2 py-1">
                    <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                      对比视角
                    </span>
                    <select
                      aria-label="切换快照对比视角"
                      value={overview.compareMode}
                      onChange={(e) => {
                        setMoreOpen(false);
                        void switchRoundOrCompare({ compareMode: e.target.value as CompareMode });
                      }}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                      className="max-w-36 rounded border px-1.5 py-0.5 text-[11px] outline-none"
                    >
                      {COMPARE_MODE_OPTIONS.map((opt) => (
                        <option
                          key={opt.value}
                          value={opt.value}
                          style={{ backgroundColor: 'var(--surface-panel)' }}
                        >
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div
                    style={{ borderColor: 'var(--border-subtle)' }}
                    className="my-1 border-t"
                  />

                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      openBaselineModal('s0');
                    }}
                    className="flex items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-[var(--surface-elevated)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Camera size={13} style={{ color: 'var(--text-muted)' }} />
                    <span>建立 S0 任务基线（隔离既有改动）</span>
                  </button>

                  {companionOverview ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        clearCompanionRepository();
                      }}
                      className="flex items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-[var(--surface-elevated)]"
                      style={{ color: 'var(--status-warn)' }}
                    >
                      <Unlink size={13} />
                      <span>解除关联仓（{companionOverview.repository.name}）</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        void pickCompanionRepository();
                      }}
                      className="flex items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-[var(--surface-elevated)]"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <Link2 size={13} style={{ color: 'var(--domain-be)' }} />
                      <span>关联前端 / 服务端对端仓库</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      setSemanticModalOpen(true);
                    }}
                    className="flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-[var(--surface-elevated)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span className="flex items-center gap-2">
                      <Bot size={13} style={{ color: 'var(--domain-contract)' }} />
                      <span>AI 语义分析 / 导入报告</span>
                    </span>
                    {overview.semanticReport && (
                      <span
                        style={{
                          color:
                            overview.semanticReport.staleStatus === 'fresh'
                              ? 'var(--status-ok)'
                              : 'var(--status-warn)',
                        }}
                        className="text-[10px]"
                      >
                        {overview.semanticReport.staleStatus === 'fresh' ? '已融合' : '已过期'}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      setActiveView('zones');
                    }}
                    className="flex items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-[var(--surface-elevated)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Layers size={13} style={{ color: 'var(--text-muted)' }} />
                    <span>自定义模块区片与禁区规则</span>
                  </button>

                  {overview.canSimulateDemoFix && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        void simulateDemoAiFix();
                      }}
                      className="flex items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-[var(--surface-elevated)]"
                      style={{ color: 'var(--status-ok)' }}
                    >
                      <Play size={13} />
                      <span>模拟 AI 返工修复 → S2</span>
                    </button>
                  )}

                  <div
                    style={{ borderColor: 'var(--border-subtle)' }}
                    className="my-1 border-t"
                  />
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  void loadDemoWorkspace();
                }}
                className="flex items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-[var(--surface-elevated)]"
                style={{ color: 'var(--domain-contract)' }}
              >
                <Sparkles size={13} />
                <span>体验内置全栈演示仓</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
