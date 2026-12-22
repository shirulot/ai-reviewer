/**
 * 需求文档投喂与中途变更同步弹窗（高度依赖本机官方 CLI：agy / Codex / dsh / Claude）
 * 支持两种模式：
 * 1. create（初次投喂）：选择多份本地需求文档（MD/Word/PDF/TXT/HTML）或粘贴原始文本 -> CLI 整理为结构化规范需求并自动留档。
 * 2. change（中途变更）：基于当前留档最新 vN 版本 + 新增变更说明/补充文档 -> CLI 增量合并生成 v(N+1) 留档并同步更新审查基准与修改池。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bot,
  FilePlus2,
  FileText,
  FolderOpen,
  GitCompareArrows,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { LocalCliToolId, LocalCliToolStatus, PickedRequirementFile } from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { useReviewStore } from '../../store/useReviewStore';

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

export function RequirementIngestModal() {
  const modal = useReviewStore((s) => s.requirementModal);
  const overview = useReviewStore((s) => s.overview);
  const requirementDocs = useReviewStore((s) => s.requirementDocs);
  const closeRequirementModal = useReviewStore((s) => s.closeRequirementModal);
  const organizeRequirementWithCli = useReviewStore((s) => s.organizeRequirementWithCli);
  const syncRequirementChangeWithCli = useReviewStore((s) => s.syncRequirementChangeWithCli);
  const showToast = useReviewStore((s) => s.showToast);

  const [cliTools, setCliTools] = useState<LocalCliToolStatus[]>([]);
  const [selectedTool, setSelectedTool] = useState<LocalCliToolId>('agy');
  const [titleHint, setTitleHint] = useState('');
  const [changeReason, setChangeReason] = useState('');
  const [rawText, setRawText] = useState('');
  const [files, setFiles] = useState<PickedRequirementFile[]>([]);

  // 同步开关
  const [bindToSession, setBindToSession] = useState(true);
  const [applyRecommendedBlocks, setApplyRecommendedBlocks] = useState(false);
  const [syncToRepo, setSyncToRepo] = useState(false);
  const [repoRelPath, setRepoRelPath] = useState('');
  const [pushChangesToRework, setPushChangesToRework] = useState(true);

  const [pickingFiles, setPickingFiles] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const targetDoc = useMemo(() => {
    if (!modal || modal.mode !== 'change' || !modal.docId) return null;
    return requirementDocs.find((d) => d.doc.id === modal.docId) ?? null;
  }, [modal, requirementDocs]);

  useEffect(() => {
    if (!modal) return;
    setLocalError(null);
    setSubmitting(false);
    setRawText('');
    setFiles([]);
    setTitleHint('');
    setChangeReason('');
    setBindToSession(true);
    setApplyRecommendedBlocks(false);
    setSyncToRepo(false);
    setRepoRelPath('');
    setPushChangesToRework(true);

    let cancelled = false;
    void getDesktopBridge()
      .listLocalCliTools()
      .then((tools) => {
        if (cancelled) return;
        setCliTools(tools);
        // 变更模式优先沿用该需求上一次整理所用的已安装 CLI
        const prevCli = targetDoc?.latestRevision.cliToolId;
        if (prevCli && tools.some((t) => t.id === prevCli && t.installed)) {
          setSelectedTool(prevCli);
          return;
        }
        const primaryInstalled = tools.filter((t) => t.group !== 'other' && t.installed);
        const preferred =
          primaryInstalled.find((t) => t.id === 'agy') ??
          primaryInstalled.find((t) => t.id === 'codex') ??
          primaryInstalled[0] ??
          tools.find((t) => t.installed);
        if (preferred) setSelectedTool(preferred.id);
      });
    return () => {
      cancelled = true;
    };
  }, [modal, targetDoc?.latestRevision.cliToolId]);

  if (!modal || !overview) return null;

  const isChangeMode = modal.mode === 'change';
  const primaryCliTools = cliTools.filter((t) => t.group !== 'other');
  const otherCliTools = cliTools.filter((t) => t.group === 'other');
  const activeToolStatus = cliTools.find((t) => t.id === selectedTool);

  const appendPickedFiles = (picked: PickedRequirementFile[], sourceLabel: string) => {
    if (picked.length === 0) {
      showToast('info', `${sourceLabel}未扫描到可读取的文件`);
      return;
    }
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => f.filePath));
      const merged = [...prev];
      for (const f of picked) {
        if (!seen.has(f.filePath)) {
          merged.push(f);
          seen.add(f.filePath);
        }
      }
      return merged;
    });
    showToast('info', `已加载 ${picked.length} 份需求资料`);
  };

  const handlePickFiles = async () => {
    setPickingFiles(true);
    setLocalError(null);
    try {
      const picked = await getDesktopBridge().pickRequirementFiles();
      if (picked.length > 0) appendPickedFiles(picked, '所选文件');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFiles(false);
    }
  };

  const handlePickFolders = async () => {
    setPickingFiles(true);
    setLocalError(null);
    try {
      const picked = await getDesktopBridge().pickRequirementFolders();
      if (picked.length > 0) appendPickedFiles(picked, '所选文件夹');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFiles(false);
    }
  };

  const handleDropFilesOrFolders = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (submitting || pickingFiles) return;

    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length === 0) return;

    const bridge = getDesktopBridge();
    const paths = dropped
      .map((f) => {
        try {
          return bridge.getPathForDroppedFile(f);
        } catch {
          return '';
        }
      })
      .filter(Boolean);

    if (paths.length === 0) {
      setLocalError('未能获取拖入项目的本地路径，请改用「选择任意文件」或「选择文件夹」按钮');
      return;
    }

    setPickingFiles(true);
    setLocalError(null);
    try {
      const picked = await bridge.extractRequirementPaths(paths);
      appendPickedFiles(picked, '拖入内容');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFiles(false);
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (!rawText.trim() && files.length === 0) {
      setLocalError('请至少上传一份需求文档，或在输入框粘贴需求 / 变更说明');
      return;
    }
    if (activeToolStatus && !activeToolStatus.installed) {
      setLocalError(`当前所选 ${cliLabel(selectedTool)} 未安装，请切换为本机已安装的 CLI`);
      return;
    }

    setSubmitting(true);
    setLocalError(null);
    try {
      const attachments = files.map((f) => ({
        fileName: f.fileName,
        filePath: f.filePath,
        format: f.format,
        content: f.content,
        warning: f.warning,
      }));

      if (isChangeMode) {
        const docId = modal.docId ?? overview.activeRequirement?.docId;
        if (!docId) {
          throw new Error('缺少待同步变更的需求档案 ID');
        }
        await syncRequirementChangeWithCli({
          docId,
          toolId: selectedTool,
          changeReason: changeReason.trim() || '中途需求变更同步',
          rawChangeText: rawText,
          attachments,
          syncToSession: bindToSession,
          applyRecommendedBlocks,
          pushChangesToRework,
        });
      } else {
        await organizeRequirementWithCli({
          toolId: selectedTool,
          titleHint: titleHint.trim() || undefined,
          rawText,
          attachments,
          bindToSession,
          applyRecommendedBlocks,
          syncToRepoRelPath: syncToRepo
            ? repoRelPath.trim() ||
              `.ai-review/requirements/${(titleHint.trim() || 'requirement').replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '-').slice(0, 36)}.md`
            : null,
        });
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) closeRequirementModal();
      }}
    >
      <div
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-strong)',
        }}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border shadow-2xl"
      >
        {/* 弹窗头部 */}
        <div
          style={{ borderColor: 'var(--border-subtle)' }}
          className="flex items-center justify-between border-b px-5 py-3.5"
        >
          <div className="flex items-center gap-2.5">
            {isChangeMode ? (
              <GitCompareArrows size={17} style={{ color: 'var(--status-warn)' }} />
            ) : (
              <FilePlus2 size={17} style={{ color: 'var(--accent-primary)' }} />
            )}
            <div>
              <h2 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
                {isChangeMode
                  ? `中途需求变更同步 · ${targetDoc?.doc.title ?? overview.activeRequirement?.title ?? '当前需求'}`
                  : '投喂需求文档 · 本机 CLI 整理并留档'}
              </h2>
              <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                {isChangeMode
                  ? `基于 v${targetDoc?.doc.currentVersion ?? overview.activeRequirement?.currentVersion ?? 1} 做增量演进，自动保留既有条目 ID 并生成变更对照表`
                  : '支持任意格式文件、整个需求文件夹（含子目录）拖拽或选择，以及直接粘贴原文；全程只读不改仓库代码'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={closeRequirementModal}
            style={{ color: 'var(--text-muted)' }}
            className="rounded p-1 hover:text-[var(--text-primary)] disabled:opacity-40"
            aria-label="关闭弹窗"
          >
            <X size={16} />
          </button>
        </div>

        {/* 表单内容 */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {localError && (
            <div
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)',
              }}
              className="flex items-start gap-2 rounded border px-3 py-2 text-xs"
            >
              <AlertCircle size={14} className="mt-0.5 shrink-0" />
              <span>{localError}</span>
            </div>
          )}

          {/* 1. 本机 CLI 引擎选择 + 标题 / 变更缘由 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span style={{ color: 'var(--text-secondary)' }} className="flex items-center gap-1.5 text-[11px] font-medium">
                <Bot size={12} style={{ color: 'var(--accent-primary)' }} />
                负责整理的本机 CLI
              </span>
              <select
                value={selectedTool}
                disabled={submitting}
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
                    <option key={t.id} value={t.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
                      {cliLabel(t.id)}
                      {t.installed ? '' : '（未安装）'}
                    </option>
                  ))}
                </optgroup>
                {otherCliTools.length > 0 && (
                  <optgroup label="其他" style={{ backgroundColor: 'var(--surface-panel)' }}>
                    {otherCliTools.map((t) => (
                      <option key={t.id} value={t.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
                        {cliLabel(t.id)}
                        {t.installed ? '' : '（未安装）'}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>

            {isChangeMode ? (
              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }} className="text-[11px] font-medium">
                  本次变更缘由（留档记录）
                </span>
                <input
                  type="text"
                  value={changeReason}
                  disabled={submitting}
                  onChange={(e) => setChangeReason(e.target.value)}
                  placeholder="例如：产品群确认新增 VIP 满减兜底逻辑"
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent-primary)]"
                />
              </label>
            ) : (
              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--text-secondary)' }} className="text-[11px] font-medium">
                  需求档案标题（可选，留空由 CLI 自动归纳）
                </span>
                <input
                  type="text"
                  value={titleHint}
                  disabled={submitting}
                  onChange={(e) => setTitleHint(e.target.value)}
                  placeholder="例如：短视频挂载商品卡片 v2"
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent-primary)]"
                />
              </label>
            )}
          </div>

          {/* 2. 任意格式文件 & 需求文件夹投喂区（支持拖拽） */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!dragActive) setDragActive(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setDragActive(false);
            }}
            onDrop={(e) => void handleDropFilesOrFolders(e)}
            style={{
              backgroundColor: dragActive ? 'var(--domain-fe-bg)' : 'var(--surface-inset)',
              borderColor: dragActive ? 'var(--accent-primary)' : 'var(--border-default)',
            }}
            className="flex flex-col gap-2.5 rounded-md border border-dashed p-3 transition-colors"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Upload size={14} style={{ color: 'var(--domain-fe)' }} />
                <span style={{ color: 'var(--text-primary)' }} className="text-xs font-medium">
                  {isChangeMode
                    ? '拖入或选择补充变更文件 / 文件夹（可选，不限格式）'
                    : '拖入或选择需求文件 / 整个需求文件夹（不限格式）'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={pickingFiles || submitting}
                  onClick={() => void handlePickFiles()}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  {pickingFiles ? <Loader2 size={12} className="animate-spin" /> : <FileText size={12} />}
                  <span>选择任意文件</span>
                </button>
                <button
                  type="button"
                  disabled={pickingFiles || submitting}
                  onClick={() => void handlePickFolders()}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  {pickingFiles ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={12} />}
                  <span>选择文件夹</span>
                </button>
              </div>
            </div>
            <p style={{ color: 'var(--text-muted)' }} className="text-[11px]">
              支持<strong>任何格式</strong>与<strong>多层文件夹递归</strong>：文档（MD / Word / PDF / Excel / PPT / XMind / HTML / TXT）、原型截图（自动中英文 OCR）、以及任意专有格式（保留路径交由本机 CLI 读取）。
            </p>

            {files.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span style={{ color: 'var(--text-secondary)' }}>
                    已加载 <strong>{files.length}</strong> 份资料
                  </span>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setFiles([])}
                    style={{ color: 'var(--text-muted)' }}
                    className="hover:text-[var(--status-danger)] hover:underline"
                  >
                    清空全部
                  </button>
                </div>
                <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-0.5">
                  {files.map((f) => (
                    <div
                      key={f.filePath}
                      style={{
                        backgroundColor: 'var(--surface-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                      className="flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <FileText size={12} style={{ color: 'var(--domain-fe)' }} className="shrink-0" />
                          <span style={{ color: 'var(--text-primary)' }} className="truncate font-medium" title={f.filePath}>
                            {f.fileName}
                          </span>
                          <span
                            style={{
                              backgroundColor: 'var(--surface-inset)',
                              color: 'var(--text-muted)',
                            }}
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] uppercase"
                          >
                            {f.format} · {f.charCount.toLocaleString()} 字
                          </span>
                        </div>
                        {f.warning && (
                          <p style={{ color: 'var(--status-warn)' }} className="mt-0.5 text-[11px]">
                            {f.warning}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setFiles((prev) => prev.filter((item) => item.filePath !== f.filePath))}
                        style={{ color: 'var(--text-muted)' }}
                        className="rounded p-1 hover:text-[var(--status-danger)]"
                        aria-label={`移除 ${f.fileName}`}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 3. 直接粘贴原始文本 / 变更说明 */}
          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-secondary)' }} className="text-[11px] font-medium">
              {isChangeMode
                ? '粘贴中途变更内容（群聊消息、新口径、删改点，与上方附件可同时提供）'
                : '直接粘贴需求原文 / 飞书文档 / 群聊纪要（与上方附件可同时提供）'}
            </span>
            <textarea
              rows={8}
              value={rawText}
              disabled={submitting}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={
                isChangeMode
                  ? '示例：\n1. 商品卡片最多展示 5 个改为最多 8 个\n2. 取消自动弹窗引导，改为底部轻提示\n3. 新增无封面商品时的默认占位图兜底'
                  : '把杂乱的需求描述、PRD 段落、口头沟通记录直接粘到这里，本机 CLI 会帮你整理成带编号、验收标准、边界条件与风险提示的规范档案...'
              }
              style={{
                backgroundColor: 'var(--surface-inset)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="w-full resize-y rounded border p-2.5 text-xs leading-relaxed outline-none focus:border-[var(--accent-primary)]"
            />
          </label>

          {/* 4. 留档与同步联动选项 */}
          <div
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-subtle)',
            }}
            className="flex flex-col gap-2 rounded-md border p-3 text-xs"
          >
            <div style={{ color: 'var(--text-secondary)' }} className="text-[11px] font-semibold">
              留档与同步联动设置
            </div>

            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={bindToSession}
                disabled={submitting}
                onChange={(e) => setBindToSession(e.target.checked)}
              />
              <span style={{ color: 'var(--text-primary)' }}>
                {isChangeMode
                  ? '自动同步最新版本到当前审查会话基准（后续决策简报与红蓝对抗按新需求核验）'
                  : '整理完成后自动绑定为当前审查会话基准（决策简报自动对照此需求审代码）'}
              </span>
            </label>

            {isChangeMode && (
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={pushChangesToRework}
                  disabled={submitting}
                  onChange={(e) => setPushChangesToRework(e.target.checked)}
                />
                <span style={{ color: 'var(--text-primary)' }}>
                  同步把本次「新增 / 修改 / 废弃」变更条目自动推入修改池，方便一键交给 AI 同步改代码
                </span>
              </label>
            )}

            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={applyRecommendedBlocks}
                disabled={submitting}
                onChange={(e) => setApplyRecommendedBlocks(e.target.checked)}
              />
              <span style={{ color: 'var(--text-secondary)' }}>
                将 CLI 识别到的受影响模块自动并入本会话的允许改动区片白名单
              </span>
            </label>

            {!isChangeMode && (
              <div className="flex flex-col gap-1.5 pt-0.5">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={syncToRepo}
                    disabled={submitting}
                    onChange={(e) => setSyncToRepo(e.target.checked)}
                  />
                  <span style={{ color: 'var(--text-secondary)' }}>
                    同时在目标仓库同步留档一份 Markdown（默认仅存应用本地私有留档，不污染仓库；开启后中途变更自动刷新该文件）
                  </span>
                </label>
                {syncToRepo && (
                  <input
                    type="text"
                    value={repoRelPath}
                    disabled={submitting}
                    onChange={(e) => setRepoRelPath(e.target.value)}
                    placeholder="相对路径，留空默认 .ai-review/requirements/<标题>.md"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="ml-5 rounded border px-2.5 py-1 text-[11px] outline-none focus:border-[var(--accent-primary)]"
                  />
                )}
              </div>
            )}
          </div>
        </div>

        {/* 底部操作栏 */}
        <div
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex items-center justify-between gap-3 border-t px-5 py-3"
        >
          <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
            {submitting
              ? `正在后台调用 ${cliLabel(selectedTool)} 整理并落盘留档（只读模式，约 15~60 秒）...`
              : '所有版本均永久保存在本地 SQLite 与私有归档目录，可随时回溯历史版本'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={closeRequirementModal}
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
              className="rounded border px-3 py-1.5 text-xs hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || (!rawText.trim() && files.length === 0)}
              onClick={() => void handleSubmit()}
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: 'var(--accent-primary-text)',
              }}
              className="inline-flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-45"
            >
              {submitting ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  <span>{isChangeMode ? 'CLI 正在同步变更...' : 'CLI 正在整理留档...'}</span>
                </>
              ) : (
                <>
                  <Sparkles size={13} />
                  <span>{isChangeMode ? '同步变更并生成新版本' : '交由 CLI 整理并留档'}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
