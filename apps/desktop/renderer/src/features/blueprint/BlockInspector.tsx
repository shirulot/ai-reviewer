/**
 * 蓝图总览右侧伴随检查器（BlockInspector）
 * 双标签设计：
 * - Tab A（小块检查器）：展示选中区片的改动文件、触发风险证据、一键整块加入返工、下钻聚焦审阅台
 * - Tab B（任务范围与需求基线）：编辑需求摘要与任务白名单小块（仅存本地 SQLite，绝不写进仓库）
 */
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  Bot,
  Check,
  CheckSquare,
  FileCode2,
  Lock,
  Save,
  Square,
  X,
} from 'lucide-react';
import type { ReviewOverviewPayload } from '@core/domain/types';
import { domainAccentToTone, StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';

interface BlockInspectorProps {
  overview: ReviewOverviewPayload;
}

export function BlockInspector({ overview }: BlockInspectorProps) {
  const selectedBlockId = useReviewStore((s) => s.selectedBlockId);
  const drillDownToBlockInWorkbench = useReviewStore((s) => s.drillDownToBlockInWorkbench);
  const addReworkItem = useReviewStore((s) => s.addReworkItem);
  const updateTaskScope = useReviewStore((s) => s.updateTaskScope);
  const setSemanticModalOpen = useReviewStore((s) => s.setSemanticModalOpen);
  const updateAssumptionDecision = useReviewStore((s) => s.updateAssumptionDecision);

  const [tab, setTab] = useState<'inspector' | 'scope' | 'semantic'>(
    selectedBlockId ? 'inspector' : 'scope',
  );
  const [reqDraft, setReqDraft] = useState(overview.session.taskScope.requirementSummary);
  const [allowedDraft, setAllowedDraft] = useState<string[]>(overview.session.taskScope.allowedBlockIds);
  const [quickReworkNote, setQuickReworkNote] = useState('');

  useEffect(() => {
    setReqDraft(overview.session.taskScope.requirementSummary);
    setAllowedDraft(overview.session.taskScope.allowedBlockIds);
  }, [overview.session.id, overview.session.taskScope]);

  useEffect(() => {
    if (selectedBlockId) {
      setTab('inspector');
    }
  }, [selectedBlockId]);

  const isUnmappedSelection = selectedBlockId === '__unmapped__';
  const activeBlock = selectedBlockId && !isUnmappedSelection
    ? overview.blocksState.find((b) => b.blockId === selectedBlockId)
    : null;
  const activeDomain = activeBlock
    ? overview.domains.find((d) => d.id === activeBlock.domainId)
    : null;

  const blockFiles = overview.filesMeta.filter((f) =>
    isUnmappedSelection
      ? f.isUnmapped
      : activeBlock
        ? f.blockId === activeBlock.blockId
        : false,
  );

  const blockFindings = overview.findings.filter((item) =>
    isUnmappedSelection
      ? item.blockId === null && Boolean(item.filePath)
      : activeBlock
        ? item.blockId === activeBlock.blockId
        : false,
  );

  const toggleAllowedBlock = (blockId: string) => {
    setAllowedDraft((prev) =>
      prev.includes(blockId) ? prev.filter((id) => id !== blockId) : [...prev, blockId],
    );
  };

  const handleQuickBlockRework = async () => {
    if (!activeBlock) return;
    const isProtected = activeBlock.violations.protectedTouchCount > 0;
    const instruction =
      quickReworkNote.trim() ||
      (isProtected
        ? `请还原对受保护核心禁区「${activeBlock.blockName}」的非授权修改，保持原有逻辑与接口契约不变。`
        : `「${activeBlock.blockName}」不在本次任务允许范围内，请回退该小块下的无关修改。`);

    await addReworkItem({
      blockId: activeBlock.blockId,
      filePath: blockFiles.length === 1 ? blockFiles[0].path : null,
      reasonCategory: isProtected ? 'protected_zone' : 'out_of_scope',
      instruction,
    });
    setQuickReworkNote('');
  };

  return (
    <aside
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-subtle)',
      }}
      className="flex w-90 shrink-0 flex-col border-l"
    >
      {/* 顶部双标签切换 */}
      <div
        style={{ borderColor: 'var(--border-subtle)' }}
        className="flex border-b px-2 pt-2"
      >
        <button
          type="button"
          onClick={() => setTab('inspector')}
          style={{
            borderColor: tab === 'inspector' ? 'var(--accent-primary)' : 'transparent',
            color: tab === 'inspector' ? 'var(--text-primary)' : 'var(--text-muted)',
          }}
          className="border-b-2 px-3 pb-2 text-xs font-medium transition-colors"
        >
          小块检查器
        </button>
        <button
          type="button"
          onClick={() => setTab('scope')}
          style={{
            borderColor: tab === 'scope' ? 'var(--accent-primary)' : 'transparent',
            color: tab === 'scope' ? 'var(--text-primary)' : 'var(--text-muted)',
          }}
          className="border-b-2 px-3 pb-2 text-xs font-medium transition-colors"
        >
          范围与需求 ({overview.session.taskScope.allowedBlockIds.length || '全'})
        </button>
        <button
          type="button"
          onClick={() => setTab('semantic')}
          style={{
            borderColor: tab === 'semantic' ? 'var(--accent-primary)' : 'transparent',
            color: tab === 'semantic' ? 'var(--text-primary)' : 'var(--text-muted)',
          }}
          className="inline-flex items-center gap-1 border-b-2 px-3 pb-2 text-xs font-medium transition-colors"
        >
          <Bot size={12} />
          <span>语义洞察</span>
        </button>
      </div>

      {/* Tab A: 小块检查器 */}
      {tab === 'inspector' && (
        <div className="flex flex-1 flex-col overflow-y-auto p-4">
          {!activeBlock && !isUnmappedSelection ? (
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <div
                style={{ color: 'var(--text-secondary)' }}
                className="text-xs font-medium"
              >
                点击左侧任意前后端小块卡片
              </div>
              <p style={{ color: 'var(--text-muted)' }} className="mt-1.5 text-[11px]">
                可查看该小块下的改动文件、越界/禁区告警证据，并直接整块加入返工或下钻精读代码。
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {/* 小块头部摘要 */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {activeDomain && (
                      <StatusBadge tone={domainAccentToTone(activeDomain.accentToken)}>
                        {activeDomain.shortLabel}
                      </StatusBadge>
                    )}
                    {isUnmappedSelection && <StatusBadge tone="warn">未归类</StatusBadge>}
                    <h3
                      style={{ color: 'var(--text-primary)' }}
                      className="text-sm font-semibold"
                    >
                      {isUnmappedSelection ? '未归属任何小块的文件' : activeBlock?.blockName}
                    </h3>
                  </div>

                  {blockFiles.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        drillDownToBlockInWorkbench(
                          isUnmappedSelection ? '__unmapped__' : activeBlock!.blockId,
                        )
                      }
                      style={{
                        backgroundColor: 'var(--accent-primary)',
                        color: 'var(--accent-primary-text)',
                      }}
                      className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium hover:opacity-90"
                    >
                      <span>进入审阅台</span>
                      <ArrowUpRight size={12} />
                    </button>
                  )}
                </div>

                {activeBlock && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeBlock.protection === 'protected' && (
                      <StatusBadge tone="danger" icon={<Lock size={10} />}>
                        受保护核心禁区
                      </StatusBadge>
                    )}
                    {activeBlock.scope === 'out_of_scope' && (
                      <StatusBadge tone="danger" icon={<AlertTriangle size={10} />}>
                        不在任务允许白名单
                      </StatusBadge>
                    )}
                    {activeBlock.scope === 'allowed' && (
                      <StatusBadge tone="ok">任务允许范围内</StatusBadge>
                    )}
                    {activeBlock.scope === 'unconfigured' && (
                      <StatusBadge tone="neutral">未设任务白名单</StatusBadge>
                    )}
                  </div>
                )}
              </div>

              {/* 触发的风险证据 */}
              {blockFindings.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div
                    style={{ color: 'var(--text-secondary)' }}
                    className="text-[11px] font-semibold tracking-wide uppercase"
                  >
                    风险证据 ({blockFindings.length})
                  </div>
                  {blockFindings.map((f) => (
                    <div
                      key={f.id}
                      style={{
                        backgroundColor: 'var(--status-danger-bg)',
                        borderColor: 'var(--status-danger-border)',
                      }}
                      className="rounded border p-2.5 text-xs"
                    >
                      <div
                        style={{ color: 'var(--status-danger)' }}
                        className="font-semibold"
                      >
                        {f.title}
                      </div>
                      <div
                        style={{ color: 'var(--text-primary)' }}
                        className="mt-1 text-[11px]"
                      >
                        事实：{f.observableFact}
                      </div>
                      <div
                        style={{ color: 'var(--text-secondary)' }}
                        className="mt-0.5 text-[11px]"
                      >
                        说明：{f.riskExplanation}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* 一键整块加入返工清单 */}
              {activeBlock && blockFiles.length > 0 && (
                <div
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                  }}
                  className="flex flex-col gap-2 rounded border p-3"
                >
                  <div
                    style={{ color: 'var(--text-secondary)' }}
                    className="text-[11px] font-semibold"
                  >
                    快速整块打回 / 记录返工意见
                  </div>
                  <textarea
                    rows={2}
                    value={quickReworkNote}
                    onChange={(e) => setQuickReworkNote(e.target.value)}
                    placeholder="可选：填写具体返工指令（留空则自动生成标准回退越界说明）"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="w-full resize-none rounded border p-2 text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleQuickBlockRework()}
                    style={{
                      backgroundColor: 'var(--status-danger-bg)',
                      borderColor: 'var(--status-danger-border)',
                      color: 'var(--status-danger)',
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium hover:opacity-90"
                  >
                    <Ban size={13} />
                    <span>标记此小块越界 → 加入返工清单</span>
                  </button>
                </div>
              )}

              {/* 该小块下变动文件列表 */}
              <div className="flex flex-col gap-1.5">
                <div
                  style={{ color: 'var(--text-secondary)' }}
                  className="text-[11px] font-semibold tracking-wide uppercase"
                >
                  改动文件 ({blockFiles.length})
                </div>
                {blockFiles.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)' }} className="text-xs">
                    本对比视角下该小块没有变更文件。
                  </div>
                ) : (
                  blockFiles.map((file) => (
                    <button
                      key={file.fileKey}
                      type="button"
                      onClick={() =>
                        drillDownToBlockInWorkbench(
                          isUnmappedSelection ? '__unmapped__' : activeBlock!.blockId,
                          file.path,
                        )
                      }
                      style={{
                        backgroundColor: 'var(--surface-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                      className="flex items-center justify-between gap-2 rounded border px-2.5 py-2 text-left transition-colors hover:border-[var(--border-strong)]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <FileCode2 size={13} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
                        <span
                          style={{ color: 'var(--text-primary)' }}
                          className="font-mono-code truncate text-[11px]"
                        >
                          {file.path}
                        </span>
                      </div>
                      <span className="font-mono-code shrink-0 text-[11px]">
                        <span style={{ color: 'var(--diff-add-text)' }}>+{file.additions}</span>{' '}
                        <span style={{ color: 'var(--diff-del-text)' }}>-{file.deletions}</span>
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab B: 任务范围与需求摘要 */}
      {tab === 'scope' && (
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="task-requirement-input"
              style={{ color: 'var(--text-secondary)' }}
              className="text-[11px] font-semibold"
            >
              本次任务原始需求（用于对照核验与生成返工指令）
            </label>
            <textarea
              id="task-requirement-input"
              rows={5}
              value={reqDraft}
              onChange={(e) => setReqDraft(e.target.value)}
              placeholder="粘贴本次让 AI 执行的需求描述或边界限制..."
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="w-full resize-y rounded border p-2.5 text-xs outline-none"
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span
                style={{ color: 'var(--text-secondary)' }}
                className="text-[11px] font-semibold"
              >
                勾选本次任务允许修改的模块白名单（{allowedDraft.length}/
                {overview.blocksState.length}）
              </span>
              <div className="flex items-center gap-2 text-[11px]">
                {overview.blocksState.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const allIds = overview.blocksState.map((b) => b.blockId);
                      const allSelected =
                        allIds.length > 0 && allIds.every((id) => allowedDraft.includes(id));
                      setAllowedDraft(allSelected ? [] : allIds);
                    }}
                    style={{ color: 'var(--domain-fe)' }}
                    className="font-medium hover:underline"
                  >
                    {overview.blocksState.every((b) => allowedDraft.includes(b.blockId))
                      ? '取消全选'
                      : '全选'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAllowedDraft([])}
                  style={{ color: 'var(--text-muted)' }}
                  className="hover:underline"
                >
                  清空不限制
                </button>
              </div>
            </div>
            <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
              留空或全选均视为不限制范围（自动保存为不限制，避免后续新增模块误报越界）；仅勾选部分模块时，白名单之外的修改会自动标红「范围越界」，配置仅存本地数据库。
            </p>

            <div className="flex flex-col gap-3">
              {overview.domains.map((domain) => {
                const domainBlocks = overview.blocksState.filter((b) => b.domainId === domain.id);
                if (domainBlocks.length === 0) return null;
                return (
                  <div key={domain.id} className="flex flex-col gap-1">
                    <div className="flex items-center gap-1.5">
                      <StatusBadge tone={domainAccentToTone(domain.accentToken)}>
                        {domain.shortLabel}
                      </StatusBadge>
                      <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                        {domain.name}
                      </span>
                    </div>
                    <div className="flex flex-col gap-1 pl-1">
                      {domainBlocks.map((blk) => {
                        const checked = allowedDraft.includes(blk.blockId);
                        return (
                          <button
                            key={blk.blockId}
                            type="button"
                            onClick={() => toggleAllowedBlock(blk.blockId)}
                            style={{
                              backgroundColor: checked ? 'var(--surface-elevated)' : 'transparent',
                              color: checked ? 'var(--text-primary)' : 'var(--text-secondary)',
                            }}
                            className="flex items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-[var(--surface-elevated)]"
                          >
                            <span className="flex items-center gap-2">
                              {checked ? (
                                <CheckSquare size={14} style={{ color: 'var(--status-ok)' }} />
                              ) : (
                                <Square size={14} style={{ color: 'var(--text-muted)' }} />
                              )}
                              <span>{blk.blockName}</span>
                            </span>
                            {blk.protection === 'protected' && (
                              <Lock size={11} style={{ color: 'var(--status-danger)' }} />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              const allIds = overview.blocksState.map((b) => b.blockId);
              const effectiveAllowed =
                allIds.length > 0 && allIds.every((id) => allowedDraft.includes(id))
                  ? []
                  : allowedDraft;
              void updateTaskScope(effectiveAllowed, reqDraft);
            }}
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-primary-text)',
            }}
            className="mt-auto inline-flex items-center justify-center gap-1.5 rounded px-3 py-2 text-xs font-semibold hover:opacity-90"
          >
            <Save size={13} />
            <span>应用任务范围与需求基线</span>
          </button>
        </div>
      )}

      {/* Tab C: 外部 Agent / 直连 LLM 语义洞察（需求矩阵 · Scope Creep · 隐式假设） */}
      {tab === 'semantic' && (
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-xs">
          {!overview.semanticReport ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
              <Bot size={26} style={{ color: 'var(--domain-contract)' }} />
              <div style={{ color: 'var(--text-primary)' }} className="font-semibold">
                尚未附加语义审查报告
              </div>
              <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                关闭所有模型服务时，本工具依然完整支持本地 Git 区片审查与返工复审。如需自动核对需求矩阵、Scope Creep 与隐式假设，可导入外部 Agent JSON 或经脱敏预览后直连 OpenAI / Gemini。
              </p>
              <button
                type="button"
                onClick={() => setSemanticModalOpen(true)}
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary-text)',
                }}
                className="mt-2 rounded px-3.5 py-1.5 text-xs font-semibold hover:opacity-90"
              >
                打开语义分析面板
              </button>
            </div>
          ) : (
            <>
              {/* 报告元信息与防过期横幅 */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge
                    tone={overview.semanticReport.staleStatus === 'fresh' ? 'ok' : 'warn'}
                  >
                    {overview.semanticReport.staleStatus === 'fresh'
                      ? '快照匹配 · 有效融合'
                      : `已过期 (${overview.semanticReport.staleStatus}) · 仅只读`}
                  </StatusBadge>
                  <button
                    type="button"
                    onClick={() => setSemanticModalOpen(true)}
                    style={{ color: 'var(--domain-fe)' }}
                    className="text-[11px] hover:underline"
                  >
                    重新分析/导入
                  </button>
                </div>

                <div style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                  来源：{overview.semanticReport.payload.provenance.providerLabel}
                  {overview.semanticReport.unverifiedPathCount > 0 &&
                    ` · 已拦截 ${overview.semanticReport.unverifiedPathCount} 条未核验路径引用`}
                </div>

                {overview.semanticReport.staleStatus !== 'fresh' && (
                  <div
                    style={{
                      backgroundColor: 'var(--status-warn-bg)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)',
                    }}
                    className="rounded border p-2 text-[11px]"
                  >
                    {overview.semanticReport.staleReason}
                  </div>
                )}

                <div
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                  className="rounded border p-2.5 text-[11px]"
                >
                  {overview.semanticReport.payload.summaryNote}
                </div>
              </div>

              {/* 1. 需求追踪矩阵 */}
              <div className="flex flex-col gap-1.5">
                <div style={{ color: 'var(--text-secondary)' }} className="text-[11px] font-semibold">
                  需求追踪矩阵 ({overview.semanticReport.payload.requirements.length})
                </div>
                {overview.semanticReport.payload.requirements.map((req) => (
                  <div
                    key={req.id}
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      borderColor: 'var(--border-subtle)',
                    }}
                    className="flex flex-col gap-1 rounded border p-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span style={{ color: 'var(--text-primary)' }} className="font-medium">
                        {req.title}
                      </span>
                      <StatusBadge
                        tone={
                          req.status === 'met'
                            ? 'ok'
                            : req.status === 'partial'
                              ? 'warn'
                              : 'danger'
                        }
                      >
                        {req.status === 'met' ? '已满足' : req.status === 'partial' ? '部分满足' : '偏离'}
                      </StatusBadge>
                    </div>
                    <div style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                      {req.summary}
                    </div>
                  </div>
                ))}
              </div>

              {/* 2. Scope Creep 夹带私货雷达 */}
              {overview.semanticReport.payload.scopeCreep.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div style={{ color: 'var(--status-danger)' }} className="text-[11px] font-semibold">
                    需求外夹带私货雷达 ({overview.semanticReport.payload.scopeCreep.length})
                  </div>
                  {overview.semanticReport.payload.scopeCreep.map((sc) => (
                    <div
                      key={sc.id}
                      style={{
                        backgroundColor: 'var(--status-danger-bg)',
                        borderColor: 'var(--status-danger-border)',
                      }}
                      className="flex flex-col gap-1 rounded border p-2"
                    >
                      <div className="font-mono-code text-[11px] font-medium">{sc.filePath}</div>
                      <div style={{ color: 'var(--text-secondary)' }} className="text-[11px]">
                        {sc.reason}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void addReworkItem({
                            blockId: sc.blockId,
                            filePath: sc.filePath,
                            reasonCategory: 'out_of_scope',
                            instruction: `请回退需求外顺手夹带改动：${sc.reason}`,
                          })
                        }
                        style={{ color: 'var(--status-danger)' }}
                        className="mt-0.5 self-start text-[11px] font-semibold hover:underline"
                      >
                        + 加入返工清单要求回退
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* 3. AI 隐式假设招供单 */}
              {overview.semanticReport.payload.assumptions.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div style={{ color: 'var(--text-secondary)' }} className="text-[11px] font-semibold">
                    AI 隐式假设审计 ({overview.semanticReport.payload.assumptions.length})
                  </div>
                  {overview.semanticReport.payload.assumptions.map((asmp) => (
                    <div
                      key={asmp.id}
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor:
                          asmp.decision === 'rejected'
                            ? 'var(--status-danger-border)'
                            : asmp.decision === 'confirmed'
                              ? 'var(--status-ok-border)'
                              : 'var(--border-subtle)',
                      }}
                      className="flex flex-col gap-1 rounded border p-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span style={{ color: 'var(--text-primary)' }} className="font-medium">
                          {asmp.assumption}
                        </span>
                        <StatusBadge
                          tone={
                            asmp.decision === 'confirmed'
                              ? 'ok'
                              : asmp.decision === 'rejected'
                                ? 'danger'
                                : 'warn'
                          }
                        >
                          {asmp.decision === 'confirmed'
                            ? '已认可'
                            : asmp.decision === 'rejected'
                              ? '已驳回'
                              : '待决'}
                        </StatusBadge>
                      </div>
                      <div style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                        若假设不成立：{asmp.riskIfWrong}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void updateAssumptionDecision({
                              reportId: overview.semanticReport!.id,
                              assumptionId: asmp.id,
                              decision: 'confirmed',
                            })
                          }
                          style={{
                            backgroundColor: 'var(--status-ok-bg)',
                            borderColor: 'var(--status-ok-border)',
                            color: 'var(--status-ok)',
                          }}
                          className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px]"
                        >
                          <Check size={10} /> 认可假设
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void updateAssumptionDecision({
                              reportId: overview.semanticReport!.id,
                              assumptionId: asmp.id,
                              decision: 'rejected',
                              addToReworkIfRejected: true,
                            })
                          }
                          style={{
                            backgroundColor: 'var(--status-danger-bg)',
                            borderColor: 'var(--status-danger-border)',
                            color: 'var(--status-danger)',
                          }}
                          className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px]"
                        >
                          <X size={10} /> 驳回并加入返工
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
