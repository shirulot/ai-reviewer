/**
 * 视图 3：可视化区片编排器（Zone & Boundary Studio）
 * - 左栏：按大域组织小块树（新增/删除小块、切换模板）
 * - 中栏：编辑名称、所属大域、保护等级、Glob 规则与排除规则
 * - 右栏：实时仓库文件归属校验器（覆盖率、重叠冲突与未归类文件一键归入）
 * - 保存默认写应用本地 SQLite（零目标仓库污染），可选显式导出到 .ai-review/zones.json
 */
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Lock,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import type { ProtectionLevel, ZoneBlock, ZoneConfigV1 } from '@core/domain/types';
import { createFullstackTemplate, createMobileKmpTemplate, inferZoneConfigFromPaths } from '@core/zones/templates';
import { ZoneMatcher } from '@core/zones/zoneMatcher';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { domainAccentToTone, StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';

export function ZoneStudioView() {
  const overview = useReviewStore((s) => s.overview);
  const saveZoneConfig = useReviewStore((s) => s.saveZoneConfig);
  const showToast = useReviewStore((s) => s.showToast);

  const [draft, setDraft] = useState<ZoneConfigV1 | null>(null);
  const [repoFiles, setRepoFiles] = useState<string[]>([]);
  const [hasRepoFile, setHasRepoFile] = useState(false);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [fileSearch, setFileSearch] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!overview) return;
    let cancelled = false;
    setLoading(true);
    void getDesktopBridge()
      .getZoneStudioData({ sessionId: overview.session.id })
      .then((data) => {
        if (cancelled) return;
        setDraft(structuredClone(data.config));
        setRepoFiles(data.repoFiles);
        setHasRepoFile(data.hasRepoConfigFile);
        setSelectedBlockId(data.config.blocks[0]?.id ?? null);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [overview?.session.id]);

  // 实时计算全仓库文件归属覆盖率、冲突与未归类清单
  const validation = useMemo(() => {
    if (!draft) {
      return { mapped: [] as Array<{ path: string; blockId: string | null; conflictCount: number }>, mappedCount: 0, unmapped: [] as string[], conflictCount: 0 };
    }
    const matcher = new ZoneMatcher(draft);
    const mapped: Array<{ path: string; blockId: string | null; conflictCount: number }> = [];
    const unmapped: string[] = [];
    let mappedCount = 0;
    let conflictCount = 0;

    for (const f of repoFiles) {
      const res = matcher.matchFile(f);
      if (res.block) {
        mappedCount += 1;
        if (res.matchedBlockIds.length > 1) conflictCount += 1;
        mapped.push({ path: f, blockId: res.block.id, conflictCount: res.matchedBlockIds.length });
      } else {
        unmapped.push(f);
        mapped.push({ path: f, blockId: null, conflictCount: 0 });
      }
    }
    return { mapped, mappedCount, unmapped, conflictCount };
  }, [draft, repoFiles]);

  if (!overview || loading || !draft) {
    return (
      <div style={{ color: 'var(--text-muted)' }} className="flex flex-1 items-center justify-center text-xs">
        正在加载区片编排器与仓库文件清单...
      </div>
    );
  }

  const activeBlock = draft.blocks.find((b) => b.id === selectedBlockId) ?? null;

  const updateBlock = (blockId: string, updater: (prev: ZoneBlock) => ZoneBlock) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            blocks: prev.blocks.map((b) => (b.id === blockId ? updater(b) : b)),
          }
        : prev,
    );
  };

  const handleAddBlock = (domainId: string) => {
    const id = `${domainId}-blk-${Date.now().toString(36).slice(-4)}`;
    const nextBlock: ZoneBlock = {
      id,
      name: '新建业务小块',
      domainId,
      protection: 'normal',
      includeGlobs: ['src/**'],
      excludeGlobs: [],
    };
    setDraft((prev) => (prev ? { ...prev, blocks: [...prev.blocks, nextBlock] } : prev));
    setSelectedBlockId(id);
  };

  const handleDeleteBlock = (blockId: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const blocks = prev.blocks.filter((b) => b.id !== blockId);
      setSelectedBlockId(blocks[0]?.id ?? null);
      return { ...prev, blocks };
    });
  };

  const handleApplyTemplate = (kind: 'fullstack' | 'kmp' | 'infer') => {
    const next =
      kind === 'fullstack'
        ? createFullstackTemplate(overview.repository.name)
        : kind === 'kmp'
          ? createMobileKmpTemplate(overview.repository.name)
          : inferZoneConfigFromPaths(overview.repository.name, repoFiles);
    setDraft(next);
    setSelectedBlockId(next.blocks[0]?.id ?? null);
    showToast('info', '已加载模板到编辑草稿，请核对归属后点击保存');
  };

  const handleAssignPathToActive = (filePath: string) => {
    if (!activeBlock) return;
    const segments = filePath.split('/');
    const glob = segments.length > 1 ? `${segments.slice(0, -1).join('/')}/**` : filePath;
    if (activeBlock.includeGlobs.includes(glob)) return;
    updateBlock(activeBlock.id, (prev) => ({
      ...prev,
      includeGlobs: [...prev.includeGlobs, glob],
    }));
  };

  const coveragePercent =
    repoFiles.length > 0 ? Math.round((validation.mappedCount / repoFiles.length) * 100) : 100;

  const filteredPreview = validation.mapped
    .filter((item) => !fileSearch.trim() || item.path.toLowerCase().includes(fileSearch.toLowerCase()))
    .slice(0, 150);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 顶部工具栏 */}
      <div
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-subtle)',
        }}
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
      >
        <div className="flex items-center gap-2">
          <h1 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
            前后端两级区片编排器
          </h1>
          <StatusBadge tone={hasRepoFile ? 'ok' : 'neutral'}>
            {hasRepoFile ? '仓库存在 .ai-review/zones.json' : '仅应用本地配置（目标仓库 0 写入）'}
          </StatusBadge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleApplyTemplate('infer')}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            className="rounded border px-2.5 py-1 text-xs hover:bg-[var(--surface-hover)]"
          >
            按目录自动推断
          </button>
          <button
            type="button"
            onClick={() => handleApplyTemplate('fullstack')}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            className="rounded border px-2.5 py-1 text-xs hover:text-[var(--text-primary)]"
          >
            全栈模板
          </button>
          <button
            type="button"
            onClick={() => handleApplyTemplate('kmp')}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            className="rounded border px-2.5 py-1 text-xs hover:text-[var(--text-primary)]"
          >
            移动端/KMP 模板
          </button>

          <button
            type="button"
            onClick={() => void saveZoneConfig(draft, false)}
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-primary-text)',
            }}
            className="inline-flex items-center gap-1 rounded px-3 py-1 text-xs font-semibold hover:opacity-90"
          >
            <Save size={13} />
            <span>仅存本地（推荐）</span>
          </button>

          <button
            type="button"
            onClick={() => void saveZoneConfig(draft, true)}
            style={{
              backgroundColor: 'var(--surface-elevated)',
              borderColor: 'var(--domain-contract-border)',
              color: 'var(--domain-contract)',
            }}
            className="inline-flex items-center gap-1 rounded border px-3 py-1 text-xs font-medium hover:opacity-90"
            title="导出为团队可共享的 .ai-review/zones.json（不含短期任务范围）"
          >
            <Download size={13} />
            <span>导出至仓库</span>
          </button>
        </div>
      </div>

      {/* 三栏主编辑区 */}
      <div className="grid min-h-0 flex-1 grid-cols-12 overflow-hidden">
        {/* 左栏：大域与小块列表 */}
        <div
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          className="col-span-3 overflow-y-auto border-r p-3"
        >
          {draft.domains.map((dom) => {
            const domBlocks = draft.blocks.filter((b) => b.domainId === dom.id);
            return (
              <div key={dom.id} className="mb-4">
                <div className="mb-1.5 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <StatusBadge tone={domainAccentToTone(dom.accentToken)}>
                      {dom.shortLabel}
                    </StatusBadge>
                    <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                      {dom.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAddBlock(dom.id)}
                    style={{ color: 'var(--text-muted)' }}
                    className="rounded p-1 hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)]"
                    title={`在${dom.name}下新增小块`}
                    aria-label={`在${dom.name}下新增小块`}
                  >
                    <Plus size={13} />
                  </button>
                </div>

                <div className="flex flex-col gap-1">
                  {domBlocks.map((blk) => {
                    const selected = blk.id === selectedBlockId;
                    return (
                      <button
                        key={blk.id}
                        type="button"
                        onClick={() => setSelectedBlockId(blk.id)}
                        style={{
                          backgroundColor: selected ? 'var(--surface-elevated)' : 'transparent',
                          borderColor: selected ? 'var(--accent-primary)' : 'transparent',
                          color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                        }}
                        className="flex items-center justify-between rounded border px-2.5 py-1.5 text-left text-xs hover:bg-[var(--surface-elevated)]"
                      >
                        <span className="truncate">{blk.name}</span>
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

        {/* 中栏：小块规则表单 */}
        <div className="col-span-5 overflow-y-auto p-4">
          {!activeBlock ? (
            <div style={{ color: 'var(--text-muted)' }} className="py-10 text-center text-xs">
              请在左侧选择或新建一个区片小块
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
                    {activeBlock.name}
                  </h2>
                  <div style={{ color: 'var(--text-muted)' }} className="font-mono-code text-[11px]">
                    ID: {activeBlock.id}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteBlock(activeBlock.id)}
                  style={{ color: 'var(--status-danger)' }}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs hover:bg-[var(--status-danger-bg)]"
                >
                  <Trash2 size={13} />
                  <span>删除小块</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>显示名称</span>
                  <input
                    type="text"
                    value={activeBlock.name}
                    onChange={(e) =>
                      updateBlock(activeBlock.id, (prev) => ({ ...prev, name: e.target.value }))
                    }
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="rounded border px-2.5 py-1.5 text-xs outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>归属大域</span>
                  <select
                    value={activeBlock.domainId}
                    onChange={(e) =>
                      updateBlock(activeBlock.id, (prev) => ({ ...prev, domainId: e.target.value }))
                    }
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="rounded border px-2.5 py-1.5 text-xs outline-none"
                  >
                    {draft.domains.map((d) => (
                      <option key={d.id} value={d.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
                        [{d.shortLabel}] {d.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1 text-xs">
                <span style={{ color: 'var(--text-secondary)' }}>保护等级（冲突时高保护级优先）</span>
                <select
                  value={activeBlock.protection}
                  onChange={(e) =>
                    updateBlock(activeBlock.id, (prev) => ({
                      ...prev,
                      protection: e.target.value as ProtectionLevel,
                    }))
                  }
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="rounded border px-2.5 py-1.5 text-xs outline-none"
                >
                  <option value="normal" style={{ backgroundColor: 'var(--surface-panel)' }}>
                    normal — 普通业务区片
                  </option>
                  <option value="sensitive" style={{ backgroundColor: 'var(--surface-panel)' }}>
                    sensitive — 敏感区（契约/公共组件/测试/依赖）
                  </option>
                  <option value="protected" style={{ backgroundColor: 'var(--surface-panel)' }}>
                    protected — 核心禁区（触碰即触发高危拦截）
                  </option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span style={{ color: 'var(--text-secondary)' }}>
                  包含路径 Glob 规则（每行一条，例如 frontend/pages/**）
                </span>
                <textarea
                  rows={5}
                  value={activeBlock.includeGlobs.join('\n')}
                  onChange={(e) =>
                    updateBlock(activeBlock.id, (prev) => ({
                      ...prev,
                      includeGlobs: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  }
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="font-mono-code rounded border p-2.5 text-xs outline-none"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span style={{ color: 'var(--text-secondary)' }}>排除路径 Glob 规则（可选，每行一条）</span>
                <textarea
                  rows={3}
                  value={(activeBlock.excludeGlobs ?? []).join('\n')}
                  onChange={(e) =>
                    updateBlock(activeBlock.id, (prev) => ({
                      ...prev,
                      excludeGlobs: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  }
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="font-mono-code rounded border p-2.5 text-xs outline-none"
                />
              </label>

              {/* 架构依赖红线编辑器 (BoundaryRules — Phase 2 实时生效) */}
              <div
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-default)',
                }}
                className="mt-2 flex flex-col gap-2.5 rounded-md border p-3"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h3 style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                      跨区架构依赖红线 ({draft.boundaryRules.length})
                    </h3>
                    <p style={{ color: 'var(--text-muted)' }} className="text-[10px]">
                      支持大域通配（如 frontend:* → backend:*）或精确小块 ID，保存后由 AST 引擎实时拦截。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) =>
                        prev
                          ? {
                              ...prev,
                              boundaryRules: [
                                ...prev.boundaryRules,
                                {
                                  id: `rule-${Date.now().toString(36).slice(-4)}`,
                                  from: 'frontend:*',
                                  to: 'backend:*',
                                  effect: 'deny',
                                  reason: '禁止跨区直接依赖，请通过共享契约或服务层交互',
                                },
                              ],
                            }
                          : prev,
                      )
                    }
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px]"
                  >
                    <Plus size={11} />
                    <span>新增红线</span>
                  </button>
                </div>

                {draft.boundaryRules.map((rule, rIdx) => (
                  <div
                    key={rule.id}
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-subtle)',
                    }}
                    className="flex flex-col gap-1.5 rounded border p-2 text-xs"
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        aria-label="源区片或大域"
                        value={rule.from}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  boundaryRules: prev.boundaryRules.map((r, i) =>
                                    i === rIdx ? { ...r, from: e.target.value } : r,
                                  ),
                                }
                              : prev,
                          )
                        }
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                        className="font-mono-code w-32 rounded border px-2 py-1 text-[11px] outline-none"
                      />
                      <span style={{ color: 'var(--text-muted)' }}>→</span>
                      <input
                        type="text"
                        aria-label="目标区片或大域"
                        value={rule.to}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  boundaryRules: prev.boundaryRules.map((r, i) =>
                                    i === rIdx ? { ...r, to: e.target.value } : r,
                                  ),
                                }
                              : prev,
                          )
                        }
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-primary)',
                        }}
                        className="font-mono-code w-32 rounded border px-2 py-1 text-[11px] outline-none"
                      />
                      <select
                        aria-label="红线策略"
                        value={rule.effect}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  boundaryRules: prev.boundaryRules.map((r, i) =>
                                    i === rIdx
                                      ? { ...r, effect: e.target.value as 'deny' | 'warn' }
                                      : r,
                                  ),
                                }
                              : prev,
                          )
                        }
                        style={{
                          backgroundColor: 'var(--surface-inset)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--status-danger)',
                        }}
                        className="rounded border px-1.5 py-1 text-[11px] outline-none"
                      >
                        <option value="deny" style={{ backgroundColor: 'var(--surface-panel)' }}>
                          禁止 (deny)
                        </option>
                        <option value="warn" style={{ backgroundColor: 'var(--surface-panel)' }}>
                          警告 (warn)
                        </option>
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  boundaryRules: prev.boundaryRules.filter((_, i) => i !== rIdx),
                                }
                              : prev,
                          )
                        }
                        aria-label="删除红线"
                        style={{ color: 'var(--text-muted)' }}
                        className="ml-auto rounded p-1 hover:text-[var(--status-danger)]"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    <input
                      type="text"
                      aria-label="红线说明"
                      value={rule.reason}
                      onChange={(e) =>
                        setDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                boundaryRules: prev.boundaryRules.map((r, i) =>
                                  i === rIdx ? { ...r, reason: e.target.value } : r,
                                ),
                              }
                            : prev,
                        )
                      }
                      style={{
                        backgroundColor: 'var(--surface-inset)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-secondary)',
                      }}
                      className="rounded border px-2 py-1 text-[11px] outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 右栏：实时文件映射校验器 */}
        <div
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          className="col-span-4 flex flex-col overflow-hidden border-l p-3"
        >
          <div className="mb-2 flex items-center justify-between">
            <span style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
              实时归属校验 ({repoFiles.length} 文件)
            </span>
            <StatusBadge tone={coveragePercent === 100 ? 'ok' : 'warn'}>
              已归类 {coveragePercent}%
            </StatusBadge>
          </div>

          <div className="mb-2 flex flex-wrap gap-1.5">
            {validation.unmapped.length > 0 ? (
              <StatusBadge tone="warn" icon={<AlertTriangle size={10} />}>
                未归类 {validation.unmapped.length}
              </StatusBadge>
            ) : (
              <StatusBadge tone="ok" icon={<CheckCircle2 size={10} />}>
                全部文件已归类
              </StatusBadge>
            )}
            {validation.conflictCount > 0 && (
              <StatusBadge tone="info">规则重叠 {validation.conflictCount} (按优先级决胜)</StatusBadge>
            )}
          </div>

          <input
            type="search"
            value={fileSearch}
            onChange={(e) => setFileSearch(e.target.value)}
            placeholder="过滤仓库文件路径..."
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
            className="mb-2 rounded border px-2.5 py-1 text-xs outline-none"
          />

          <div className="flex-1 space-y-1 overflow-y-auto">
            {filteredPreview.map((item) => {
              const blk = item.blockId ? draft.blocks.find((b) => b.id === item.blockId) : null;
              return (
                <div
                  key={item.path}
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-subtle)',
                  }}
                  className="flex items-center justify-between gap-2 rounded border px-2 py-1.5 text-[11px]"
                >
                  <span
                    style={{ color: 'var(--text-secondary)' }}
                    className="font-mono-code truncate"
                    title={item.path}
                  >
                    {item.path}
                  </span>
                  {blk ? (
                    <span
                      style={{ color: 'var(--domain-fe)' }}
                      className="shrink-0 text-[10px] font-medium"
                    >
                      {blk.name}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleAssignPathToActive(item.path)}
                      disabled={!activeBlock}
                      style={{ color: 'var(--status-warn)' }}
                      className="shrink-0 text-[10px] font-medium hover:underline disabled:opacity-40"
                    >
                      + 归入当前块
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
