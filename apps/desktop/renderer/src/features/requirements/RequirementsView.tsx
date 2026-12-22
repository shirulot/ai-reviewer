/**
 * 需求留档与变更同步中心（RequirementsView）
 * 提供完整闭环：
 * 1. 左侧：当前仓库全部留档需求列表 + 新建投喂入口；
 * 2. 右侧：结构化条目与验收清单 / 规范 Markdown 留档文档 / 版本历史与原始材料溯源；
 * 3. 中途变更：一键呼起 CLI 增量合并生成 v(N+1)，展示改前 -> 改后对照表，支持同步至会话基准、修改池与目标仓库文档。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  FilePlus2,
  FileText,
  FolderSync,
  GitCompareArrows,
  HelpCircle,
  History,
  Link2,
  Loader2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Unlink,
} from 'lucide-react';
import type {
  RequirementItemPriority,
  RequirementItemStatus,
  ReviewOverviewPayload,
} from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { useReviewStore } from '../../store/useReviewStore';

type DetailTab = 'structured' | 'markdown' | 'history';

function priorityStyle(p: RequirementItemPriority): { label: string; bg: string; border: string; text: string } {
  if (p === 'p0') {
    return {
      label: 'P0 必做',
      bg: 'var(--status-danger-bg)',
      border: 'var(--status-danger-border)',
      text: 'var(--status-danger)',
    };
  }
  if (p === 'p2') {
    return {
      label: 'P2 增强',
      bg: 'var(--surface-inset)',
      border: 'var(--border-default)',
      text: 'var(--text-muted)',
    };
  }
  return {
    label: 'P1 常规',
    bg: 'var(--domain-fe-bg)',
    border: 'var(--domain-fe-border)',
    text: 'var(--domain-fe)',
  };
}

function statusBadgeMeta(status: RequirementItemStatus): {
  label: string;
  bg: string;
  border: string;
  text: string;
} | null {
  switch (status) {
    case 'added':
      return {
        label: '本次新增',
        bg: 'var(--status-ok-bg)',
        border: 'var(--status-ok-border)',
        text: 'var(--status-ok)',
      };
    case 'modified':
      return {
        label: '中途变更',
        bg: 'var(--status-warn-bg)',
        border: 'var(--status-warn-border)',
        text: 'var(--status-warn)',
      };
    case 'removed':
      return {
        label: '已废弃',
        bg: 'var(--status-danger-bg)',
        border: 'var(--status-danger-border)',
        text: 'var(--status-danger)',
      };
    default:
      return null;
  }
}

export function RequirementsView({ overview }: { overview: ReviewOverviewPayload }) {
  const requirementDocs = useReviewStore((s) => s.requirementDocs);
  const requirementDocsLoading = useReviewStore((s) => s.requirementDocsLoading);
  const selectedDocId = useReviewStore((s) => s.selectedRequirementDocId);
  const loadRequirementDocs = useReviewStore((s) => s.loadRequirementDocs);
  const selectRequirementDoc = useReviewStore((s) => s.selectRequirementDoc);
  const openRequirementModal = useReviewStore((s) => s.openRequirementModal);
  const bindRequirementDocToSession = useReviewStore((s) => s.bindRequirementDocToSession);
  const syncRequirementDocToRepoFile = useReviewStore((s) => s.syncRequirementDocToRepoFile);
  const pushRequirementChangesToRework = useReviewStore((s) => s.pushRequirementChangesToRework);
  const deleteRequirementDoc = useReviewStore((s) => s.deleteRequirementDoc);
  const setReworkDrawerOpen = useReviewStore((s) => s.setReworkDrawerOpen);
  const showToast = useReviewStore((s) => s.showToast);

  const [activeTab, setActiveTab] = useState<DetailTab>('structured');
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [repoSyncInputOpen, setRepoSyncInputOpen] = useState(false);
  const [repoSyncPathDraft, setRepoSyncPathDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    void loadRequirementDocs(overview.repository.id);
  }, [overview.repository.id, loadRequirementDocs]);

  const activeDetail = useMemo(() => {
    if (requirementDocs.length === 0) return null;
    return requirementDocs.find((d) => d.doc.id === selectedDocId) ?? requirementDocs[0];
  }, [requirementDocs, selectedDocId]);

  // 切换文档或版本更新时自动对齐到最新版本
  useEffect(() => {
    if (activeDetail) {
      setSelectedVersion(activeDetail.doc.currentVersion);
      setRepoSyncPathDraft(
        activeDetail.doc.repoArchiveRelPath ?? `.ai-review/requirements/${activeDetail.doc.slug}.md`,
      );
      setRepoSyncInputOpen(false);
      setConfirmDeleteId(null);
    } else {
      setSelectedVersion(null);
    }
  }, [activeDetail?.doc.id, activeDetail?.doc.currentVersion]);

  const activeRevision = useMemo(() => {
    if (!activeDetail) return null;
    if (selectedVersion === null) return activeDetail.latestRevision;
    return (
      activeDetail.revisions.find((r) => r.version === selectedVersion) ??
      activeDetail.latestRevision
    );
  }, [activeDetail, selectedVersion]);

  const boundDocId = overview.activeRequirement?.docId ?? null;
  const blockNameById = useMemo(
    () => new Map(overview.blocksState.map((b) => [b.blockId, b.blockName])),
    [overview.blocksState],
  );

  const handleCopyMarkdown = async () => {
    if (!activeRevision) return;
    await getDesktopBridge().copyTextToClipboard(activeRevision.spec.organizedMarkdown);
    showToast('success', `已复制 v${activeRevision.version} 规范 Markdown 到剪贴板`);
  };

  const handleExportMarkdown = async () => {
    if (!activeDetail || !activeRevision) return;
    const res = await getDesktopBridge().exportRequirementDocMarkdown({
      docId: activeDetail.doc.id,
      version: activeRevision.version,
    });
    if (res?.savedPath) {
      showToast('success', `已导出留档 Markdown 至：${res.savedPath}`);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* 左侧：需求留档目录栏 */}
      <aside
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-subtle)',
        }}
        className="flex w-72 shrink-0 flex-col border-r"
      >
        <div
          style={{ borderColor: 'var(--border-subtle)' }}
          className="flex flex-col gap-2.5 border-b p-3"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Archive size={14} style={{ color: 'var(--accent-primary)' }} />
              <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                需求留档库
              </span>
              <span
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  color: 'var(--text-muted)',
                }}
                className="tabular-nums rounded px-1.5 py-0.5 text-[10px]"
              >
                {requirementDocs.length}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => openRequirementModal('create')}
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-primary-text)',
            }}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold hover:opacity-90"
          >
            <FilePlus2 size={14} />
            <span>投喂需求文档（CLI 整理）</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {requirementDocsLoading && requirementDocs.length === 0 ? (
            <div
              style={{ color: 'var(--text-muted)' }}
              className="flex items-center justify-center gap-2 py-8 text-xs"
            >
              <Loader2 size={14} className="animate-spin" />
              <span>正在加载需求档案...</span>
            </div>
          ) : requirementDocs.length === 0 ? (
            <div
              style={{ color: 'var(--text-muted)' }}
              className="px-2 py-8 text-center text-xs leading-relaxed"
            >
              当前项目还没有需求留档。点击上方按钮投喂任意格式文件、整个需求文件夹或群聊记录，交给本机 CLI 整理归档。
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {requirementDocs.map((item) => {
                const isSelected = activeDetail?.doc.id === item.doc.id;
                const isBound = boundDocId === item.doc.id;
                const activeCount = item.latestRevision.spec.items.filter(
                  (i) => i.status !== 'removed',
                ).length;

                return (
                  <button
                    key={item.doc.id}
                    type="button"
                    onClick={() => selectRequirementDoc(item.doc.id)}
                    style={{
                      backgroundColor: isSelected ? 'var(--surface-elevated)' : 'transparent',
                      borderColor: isSelected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    }}
                    className="flex w-full flex-col gap-1.5 rounded-md border p-2.5 text-left transition-colors hover:bg-[var(--surface-hover)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        style={{ color: 'var(--text-primary)' }}
                        className="line-clamp-2 text-xs font-semibold leading-snug"
                      >
                        {item.doc.title}
                      </span>
                      <span
                        style={{
                          backgroundColor: 'var(--domain-fe-bg)',
                          borderColor: 'var(--domain-fe-border)',
                          color: 'var(--domain-fe)',
                        }}
                        className="tabular-nums shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold"
                      >
                        v{item.doc.currentVersion}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      {isBound && (
                        <span
                          style={{
                            backgroundColor: 'var(--status-ok-bg)',
                            borderColor: 'var(--status-ok-border)',
                            color: 'var(--status-ok)',
                          }}
                          className="inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 font-medium"
                        >
                          <Link2 size={10} />
                          当前审查基准
                        </span>
                      )}
                      {item.doc.repoArchiveRelPath && (
                        <span
                          style={{
                            backgroundColor: 'var(--domain-be-bg)',
                            borderColor: 'var(--domain-be-border)',
                            color: 'var(--domain-be)',
                          }}
                          className="inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5"
                        >
                          <FolderSync size={10} />
                          仓库同步
                        </span>
                      )}
                      <span style={{ color: 'var(--text-muted)' }}>
                        {activeCount} 条需求 · {item.doc.updatedAt.slice(5, 16).replace('T', ' ')}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* 右侧：需求详情与变更同步工作区 */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!activeDetail || !activeRevision ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
              }}
              className="flex max-w-xl flex-col items-center rounded-lg border p-8"
            >
              <div
                style={{
                  backgroundColor: 'var(--domain-fe-bg)',
                  borderColor: 'var(--domain-fe-border)',
                  color: 'var(--domain-fe)',
                }}
                className="flex h-12 w-12 items-center justify-center rounded-lg border"
              >
                <FileText size={24} />
              </div>
              <h2 style={{ color: 'var(--text-primary)' }} className="mt-4 text-base font-semibold">
                用本机 CLI 整理需求、留档演进、对齐代码审查
              </h2>
              <p
                style={{ color: 'var(--text-secondary)' }}
                className="mt-2 text-xs leading-relaxed"
              >
                把任意格式的需求文件、整个需求文件夹（含子目录）或群聊纪要直接丢进来，本机 CLI 会整理成带编号、验收标准和边界条件的规范档案并永久留档。研发中途需求改了，点一下<strong>「中途需求变更」</strong>即可自动合并升级版本、列出变更对照表，并一键同步给代码审查与修改池。
              </p>
              <button
                type="button"
                onClick={() => openRequirementModal('create')}
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary-text)',
                }}
                className="mt-5 inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold hover:opacity-90"
              >
                <Sparkles size={14} />
                <span>投喂第一份需求文档</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 顶部操作与版本条 */}
            <div
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-subtle)',
              }}
              className="flex flex-col gap-3 border-b px-5 py-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 style={{ color: 'var(--text-primary)' }} className="text-base font-semibold">
                      {activeDetail.doc.title}
                    </h1>
                    <select
                      aria-label="切换需求历史版本"
                      value={activeRevision.version}
                      onChange={(e) => setSelectedVersion(Number(e.target.value))}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--domain-fe)',
                      }}
                      className="rounded border px-2 py-0.5 text-xs font-semibold outline-none"
                    >
                      {[...activeDetail.revisions]
                        .sort((a, b) => b.version - a.version)
                        .map((rev) => (
                          <option
                            key={rev.id}
                            value={rev.version}
                            style={{ backgroundColor: 'var(--surface-panel)', color: 'var(--text-primary)' }}
                          >
                            v{rev.version}
                            {rev.version === activeDetail.doc.currentVersion ? '（最新留档）' : '（历史快照）'}
                          </option>
                        ))}
                    </select>
                    <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                      整理引擎：{activeRevision.cliToolLabel} · {activeRevision.createdAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>
                  <p style={{ color: 'var(--text-secondary)' }} className="mt-1 text-xs leading-relaxed">
                    {activeRevision.spec.summary}
                  </p>
                </div>

                {/* 核心动作按钮组 */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openRequirementModal('change', activeDetail.doc.id)}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold hover:opacity-90"
                  >
                    <GitCompareArrows size={13} />
                    <span>中途需求变更</span>
                  </button>

                  {boundDocId === activeDetail.doc.id ? (
                    <button
                      type="button"
                      onClick={() => void bindRequirementDocToSession(null)}
                      style={{
                        backgroundColor: 'var(--status-ok-bg)',
                        borderColor: 'var(--status-ok-border)',
                        color: 'var(--status-ok)',
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:opacity-85"
                      title="当前已绑定为审查基准，点击解除绑定"
                    >
                      <Unlink size={12} />
                      <span>已绑定审查基准</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void bindRequirementDocToSession(activeDetail.doc.id, false)}
                      style={{
                        backgroundColor: 'var(--surface-elevated)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-primary)',
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--surface-hover)]"
                    >
                      <Link2 size={12} />
                      <span>设为当前审查基准</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setRepoSyncInputOpen((v) => !v)}
                    style={{
                      backgroundColor: activeDetail.doc.repoArchiveRelPath
                        ? 'var(--domain-be-bg)'
                        : 'var(--surface-elevated)',
                      borderColor: activeDetail.doc.repoArchiveRelPath
                        ? 'var(--domain-be-border)'
                        : 'var(--border-default)',
                      color: activeDetail.doc.repoArchiveRelPath
                        ? 'var(--domain-be)'
                        : 'var(--text-secondary)',
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:text-[var(--text-primary)]"
                    title="配置是否同时把最新需求留档同步写入目标仓库目录"
                  >
                    <FolderSync size={12} />
                    <span>{activeDetail.doc.repoArchiveRelPath ? '已同步仓库留档' : '同步到仓库'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleExportMarkdown()}
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-secondary)',
                    }}
                    className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs hover:text-[var(--text-primary)]"
                    title="导出当前版本为独立 Markdown 文件"
                  >
                    <Download size={12} />
                    <span>导出 .md</span>
                  </button>

                  {confirmDeleteId === activeDetail.doc.id ? (
                    <button
                      type="button"
                      onClick={() => void deleteRequirementDoc(activeDetail.doc.id)}
                      style={{
                        backgroundColor: 'var(--status-danger)',
                        color: 'var(--accent-primary-text)',
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold"
                    >
                      确认删除？
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(activeDetail.doc.id)}
                      style={{
                        backgroundColor: 'var(--surface-elevated)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-muted)',
                      }}
                      className="rounded-md border p-1.5 hover:text-[var(--status-danger)]"
                      aria-label="删除需求档案"
                      title="删除该需求档案"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>

              {/* 仓库留档路径配置展开条 */}
              {repoSyncInputOpen && (
                <div
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                  }}
                  className="flex flex-wrap items-center gap-2 rounded-md border p-2.5 text-xs"
                >
                  <span style={{ color: 'var(--text-secondary)' }} className="shrink-0 text-[11px]">
                    仓库内留档路径：
                  </span>
                  <input
                    type="text"
                    value={repoSyncPathDraft}
                    onChange={(e) => setRepoSyncPathDraft(e.target.value)}
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="min-w-60 flex-1 rounded border px-2 py-1 font-mono text-[11px] outline-none focus:border-[var(--accent-primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      void syncRequirementDocToRepoFile({
                        docId: activeDetail.doc.id,
                        repoRelPath: repoSyncPathDraft.trim() || undefined,
                      });
                      setRepoSyncInputOpen(false);
                    }}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="rounded px-2.5 py-1 text-[11px] font-semibold"
                  >
                    立即同步并开启后续自动更新
                  </button>
                  {activeDetail.doc.repoArchiveRelPath && (
                    <button
                      type="button"
                      onClick={() => {
                        void syncRequirementDocToRepoFile({
                          docId: activeDetail.doc.id,
                          disableAutoSync: true,
                        });
                        setRepoSyncInputOpen(false);
                      }}
                      style={{
                        backgroundColor: 'var(--surface-elevated)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-secondary)',
                      }}
                      className="rounded border px-2.5 py-1 text-[11px]"
                    >
                      关闭仓库同步
                    </button>
                  )}
                </div>
              )}

              {/* 视图 Tab 切换 */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'structured', label: `结构化需求 (${activeRevision.spec.items.length})` },
                      { id: 'markdown', label: '规范留档 Markdown' },
                      { id: 'history', label: `版本历史与原文 (${activeDetail.revisions.length})` },
                    ] as const
                  ).map((tab) => {
                    const active = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        style={{
                          backgroundColor: active ? 'var(--surface-elevated)' : 'transparent',
                          borderColor: active ? 'var(--border-strong)' : 'transparent',
                          color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                        }}
                        className="rounded-md border px-3 py-1 text-xs font-medium transition-colors hover:text-[var(--text-primary)]"
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
                <span style={{ color: 'var(--text-muted)' }} className="hidden truncate font-mono text-[10px] lg:inline">
                  本地留档：{activeDetail.doc.localArchiveFilePath}
                </span>
              </div>
            </div>

            {/* 主体滚动区 */}
            <div className="flex-1 overflow-y-auto p-5">
              {/* 历史版本回看提醒 */}
              {activeRevision.version !== activeDetail.doc.currentVersion && (
                <div
                  style={{
                    backgroundColor: 'var(--status-info-bg)',
                    borderColor: 'var(--status-info-border)',
                    color: 'var(--status-info)',
                  }}
                  className="mb-4 flex items-center justify-between rounded-md border px-3.5 py-2 text-xs"
                >
                  <span>
                    当前正在回看历史留档快照 <strong>v{activeRevision.version}</strong>（最新已演进至 v{activeDetail.doc.currentVersion}）。
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedVersion(activeDetail.doc.currentVersion)}
                    className="font-semibold underline"
                  >
                    切回最新版 v{activeDetail.doc.currentVersion}
                  </button>
                </div>
              )}

              {/* 中途变更增量对照卡片（版本 >= 2 且存在变更点时置顶呈现） */}
              {activeRevision.version > 1 &&
                (activeRevision.spec.changeSummary || activeRevision.spec.changeEntries.length > 0) && (
                  <div
                    style={{
                      backgroundColor: 'var(--status-warn-bg)',
                      borderColor: 'var(--status-warn-border)',
                    }}
                    className="mb-5 flex flex-col gap-3 rounded-lg border p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <GitCompareArrows size={15} style={{ color: 'var(--status-warn)' }} />
                          <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                            v{activeRevision.version} 中途需求变更同步对照
                          </span>
                          <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                            缘由：{activeRevision.changeReason}
                          </span>
                        </div>
                        {activeRevision.spec.changeSummary && (
                          <p style={{ color: 'var(--text-primary)' }} className="mt-1 text-xs">
                            {activeRevision.spec.changeSummary}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            await pushRequirementChangesToRework(
                              activeDetail.doc.id,
                              activeRevision.version,
                            );
                            setReworkDrawerOpen(true);
                          }}
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: 'var(--accent-primary-text)',
                          }}
                          className="inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold hover:opacity-90"
                        >
                          <ClipboardList size={12} />
                          <span>把变更项推入修改池</span>
                        </button>
                      </div>
                    </div>

                    {activeRevision.spec.changeEntries.length > 0 && (
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                        {activeRevision.spec.changeEntries.map((entry, idx) => {
                          const tagMeta =
                            entry.changeType === 'added'
                              ? { label: '新增', color: 'var(--status-ok)', bg: 'var(--status-ok-bg)' }
                              : entry.changeType === 'removed'
                                ? { label: '废弃', color: 'var(--status-danger)', bg: 'var(--status-danger-bg)' }
                                : { label: '修改', color: 'var(--status-warn)', bg: 'var(--status-warn-bg)' };
                          return (
                            <div
                              key={`${entry.itemId}-${idx}`}
                              style={{
                                backgroundColor: 'var(--surface-panel)',
                                borderColor: 'var(--border-default)',
                              }}
                              className="flex flex-col gap-1.5 rounded-md border p-2.5 text-xs"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  style={{ backgroundColor: tagMeta.bg, color: tagMeta.color }}
                                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                >
                                  {tagMeta.label}
                                </span>
                                <span style={{ color: 'var(--text-muted)' }} className="font-mono text-[11px]">
                                  {entry.itemId}
                                </span>
                                <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
                                  {entry.title}
                                </span>
                              </div>
                              {(entry.beforeSummary || entry.afterSummary) && (
                                <div className="flex flex-col gap-1 text-[11px]">
                                  {entry.beforeSummary && (
                                    <div style={{ color: 'var(--text-muted)' }} className="line-through">
                                      改前：{entry.beforeSummary}
                                    </div>
                                  )}
                                  {entry.afterSummary && (
                                    <div style={{ color: 'var(--text-primary)' }}>
                                      改后：{entry.afterSummary}
                                    </div>
                                  )}
                                </div>
                              )}
                              <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                                影响：{entry.impactNote}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

              {activeTab === 'structured' && (
                <div className="flex flex-col gap-5">
                  {/* 需求条目卡片列表 */}
                  <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                    {activeRevision.spec.items.map((item) => {
                      const prio = priorityStyle(item.priority);
                      const statusMeta = statusBadgeMeta(item.status);
                      const isRemoved = item.status === 'removed';

                      return (
                        <article
                          key={item.id}
                          style={{
                            backgroundColor: 'var(--surface-panel)',
                            borderColor:
                              item.status === 'modified'
                                ? 'var(--status-warn-border)'
                                : item.status === 'added'
                                  ? 'var(--status-ok-border)'
                                  : 'var(--border-default)',
                          }}
                          className={`flex flex-col gap-2.5 rounded-lg border p-3.5 ${isRemoved ? 'opacity-60' : ''}`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                style={{
                                  backgroundColor: 'var(--surface-inset)',
                                  color: 'var(--text-secondary)',
                                }}
                                className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                              >
                                {item.id}
                              </span>
                              <h3
                                style={{ color: 'var(--text-primary)' }}
                                className={`text-xs font-semibold ${isRemoved ? 'line-through' : ''}`}
                              >
                                {item.title}
                              </h3>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {statusMeta && (
                                <span
                                  style={{
                                    backgroundColor: statusMeta.bg,
                                    borderColor: statusMeta.border,
                                    color: statusMeta.text,
                                  }}
                                  className="rounded border px-1.5 py-0.5 text-[10px] font-semibold"
                                >
                                  {statusMeta.label}
                                </span>
                              )}
                              <span
                                style={{
                                  backgroundColor: prio.bg,
                                  borderColor: prio.border,
                                  color: prio.text,
                                }}
                                className="rounded border px-1.5 py-0.5 text-[10px] font-medium"
                              >
                                {prio.label}
                              </span>
                            </div>
                          </div>

                          {item.changeNote && (
                            <div
                              style={{
                                backgroundColor: 'var(--status-warn-bg)',
                                color: 'var(--status-warn)',
                              }}
                              className="rounded px-2 py-1 text-[11px]"
                            >
                              变更说明：{item.changeNote}
                            </div>
                          )}

                          <p
                            style={{ color: 'var(--text-secondary)' }}
                            className="text-xs leading-relaxed whitespace-pre-wrap"
                          >
                            {item.description}
                          </p>

                          {item.acceptanceCriteria.length > 0 && (
                            <div className="flex flex-col gap-1">
                              <span style={{ color: 'var(--text-muted)' }} className="text-[10px] font-semibold uppercase">
                                验收标准
                              </span>
                              <ul className="flex flex-col gap-1">
                                {item.acceptanceCriteria.map((ac, idx) => (
                                  <li
                                    key={idx}
                                    style={{ color: 'var(--text-primary)' }}
                                    className="flex items-start gap-1.5 text-[11px]"
                                  >
                                    <CheckCircle2
                                      size={12}
                                      style={{ color: 'var(--status-ok)' }}
                                      className="mt-0.5 shrink-0"
                                    />
                                    <span>{ac}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {item.edgeCases.length > 0 && (
                            <div className="flex flex-col gap-1">
                              <span style={{ color: 'var(--text-muted)' }} className="text-[10px] font-semibold uppercase">
                                边界条件
                              </span>
                              <ul className="flex flex-col gap-1">
                                {item.edgeCases.map((edge, idx) => (
                                  <li
                                    key={idx}
                                    style={{ color: 'var(--text-secondary)' }}
                                    className="flex items-start gap-1.5 text-[11px]"
                                  >
                                    <AlertTriangle
                                      size={11}
                                      style={{ color: 'var(--status-warn)' }}
                                      className="mt-0.5 shrink-0"
                                    />
                                    <span>{edge}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {item.affectedBlockIds.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1 pt-1">
                              {item.affectedBlockIds.map((bid) => (
                                <span
                                  key={bid}
                                  style={{
                                    backgroundColor: 'var(--surface-inset)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-muted)',
                                  }}
                                  className="rounded border px-1.5 py-0.5 text-[10px]"
                                >
                                  {blockNameById.get(bid) ?? bid}
                                </span>
                              ))}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>

                  {/* 约束 / 不做范围 / 待确认问题三栏卡 */}
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                    <div
                      style={{
                        backgroundColor: 'var(--surface-panel)',
                        borderColor: 'var(--border-default)',
                      }}
                      className="flex flex-col gap-2 rounded-lg border p-3.5"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <ShieldAlert size={13} style={{ color: 'var(--domain-contract)' }} />
                        <span style={{ color: 'var(--text-primary)' }}>业务约束与技术红线</span>
                      </div>
                      {activeRevision.spec.constraints.length === 0 ? (
                        <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                          无额外硬约束
                        </p>
                      ) : (
                        <ul className="flex flex-col gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {activeRevision.spec.constraints.map((c, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <ArrowRight size={11} className="mt-0.5 shrink-0 opacity-60" />
                              <span>{c}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div
                      style={{
                        backgroundColor: 'var(--surface-panel)',
                        borderColor: 'var(--border-default)',
                      }}
                      className="flex flex-col gap-2 rounded-lg border p-3.5"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <Archive size={13} style={{ color: 'var(--text-muted)' }} />
                        <span style={{ color: 'var(--text-primary)' }}>明确不做范围（Non-Goals）</span>
                      </div>
                      {activeRevision.spec.nonGoals.length === 0 ? (
                        <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                          暂未列出排除范围
                        </p>
                      ) : (
                        <ul className="flex flex-col gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {activeRevision.spec.nonGoals.map((ng, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <ArrowRight size={11} className="mt-0.5 shrink-0 opacity-60" />
                              <span>{ng}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div
                      style={{
                        backgroundColor: 'var(--surface-panel)',
                        borderColor: 'var(--border-default)',
                      }}
                      className="flex flex-col gap-2 rounded-lg border p-3.5"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <HelpCircle size={13} style={{ color: 'var(--status-warn)' }} />
                        <span style={{ color: 'var(--text-primary)' }}>
                          待澄清问题（{activeRevision.spec.openQuestions.length}）
                        </span>
                      </div>
                      {activeRevision.spec.openQuestions.length === 0 ? (
                        <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                          文档口径清晰，暂未发现明显歧义
                        </p>
                      ) : (
                        <ul className="flex flex-col gap-1.5 text-[11px]" style={{ color: 'var(--status-warn)' }}>
                          {activeRevision.spec.openQuestions.map((q, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <ArrowRight size={11} className="mt-0.5 shrink-0" />
                              <span>{q}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'markdown' && (
                <div
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-default)',
                  }}
                  className="flex flex-col overflow-hidden rounded-lg border"
                >
                  <div
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
                  >
                    <span style={{ color: 'var(--text-secondary)' }} className="font-mono text-[11px]">
                      {activeDetail.doc.repoArchiveRelPath
                        ? `仓库同步留档：${activeDetail.doc.repoArchiveRelPath}`
                        : `本地私有留档：${activeDetail.doc.localArchiveFilePath}`}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopyMarkdown()}
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                        className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] hover:bg-[var(--surface-hover)]"
                      >
                        <Copy size={11} />
                        <span>复制全文</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExportMarkdown()}
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                        className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] hover:bg-[var(--surface-hover)]"
                      >
                        <Download size={11} />
                        <span>另存为 .md</span>
                      </button>
                    </div>
                  </div>
                  <pre
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                    }}
                    className="overflow-x-auto p-4 text-xs leading-relaxed whitespace-pre-wrap"
                  >
                    {activeRevision.spec.organizedMarkdown}
                  </pre>
                </div>
              )}

              {activeTab === 'history' && (
                <div className="flex flex-col gap-4">
                  {/* 版本时间线 */}
                  <div
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-default)',
                    }}
                    className="flex flex-col gap-2 rounded-lg border p-4"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <History size={14} style={{ color: 'var(--domain-fe)' }} />
                      <span style={{ color: 'var(--text-primary)' }}>版本演进时间线</span>
                    </div>
                    <div className="flex flex-col gap-2">
                      {[...activeDetail.revisions]
                        .sort((a, b) => b.version - a.version)
                        .map((rev) => {
                          const isViewing = rev.version === activeRevision.version;
                          return (
                            <div
                              key={rev.id}
                              style={{
                                backgroundColor: isViewing ? 'var(--surface-elevated)' : 'var(--surface-inset)',
                                borderColor: isViewing ? 'var(--accent-primary)' : 'var(--border-subtle)',
                              }}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span style={{ color: 'var(--domain-fe)' }} className="font-mono font-semibold">
                                    v{rev.version}
                                  </span>
                                  <span style={{ color: 'var(--text-primary)' }} className="font-medium">
                                    {rev.changeKind === 'initial' ? '初版投喂整理' : '中途需求变更同步'}
                                  </span>
                                  <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                                    {rev.cliToolLabel} · {rev.createdAt.slice(0, 19).replace('T', ' ')}
                                  </span>
                                </div>
                                <p style={{ color: 'var(--text-secondary)' }} className="mt-1 text-[11px]">
                                  {rev.spec.changeSummary || rev.changeReason}
                                </p>
                                {rev.attachments.length > 0 && (
                                  <div style={{ color: 'var(--text-muted)' }} className="mt-1 text-[10px]">
                                    投喂附件：{rev.attachments.map((a) => `${a.fileName} (${a.charCount}字)`).join('、')}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => setSelectedVersion(rev.version)}
                                style={{
                                  backgroundColor: isViewing ? 'var(--accent-primary)' : 'var(--surface-panel)',
                                  borderColor: isViewing ? 'var(--accent-primary)' : 'var(--border-default)',
                                  color: isViewing ? 'var(--accent-primary-text)' : 'var(--text-secondary)',
                                }}
                                className="rounded border px-2.5 py-1 text-[11px] font-medium"
                              >
                                {isViewing ? '正在查看' : '切换查看'}
                              </button>
                            </div>
                          );
                        })}
                    </div>
                  </div>

                  {/* 当前版本的原始投喂材料留档 */}
                  <div
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-default)',
                    }}
                    className="flex flex-col gap-2 rounded-lg border p-4"
                  >
                    <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                      v{activeRevision.version} 原始投喂材料留档（用于溯源核对）
                    </span>
                    <pre
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        color: 'var(--text-secondary)',
                        fontFamily: 'var(--font-mono)',
                      }}
                      className="max-h-96 overflow-auto rounded p-3 text-[11px] leading-relaxed whitespace-pre-wrap"
                    >
                      {activeRevision.rawInputText || '（无原始文本）'}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
