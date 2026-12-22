/**
 * AI 语义初审控制台（三通道极简直跑）：
 * - 通道 1（推荐）：本机官方 CLI（Codex / Antigravity agy / Claude Code）—— 选好直接一键开始初审，免配 Key、不抢焦点
 * - 通道 2：直连三家 API Key（OpenAI 兼容 / Google Gemini / Anthropic Claude）—— 一键开始，自动受费用上限保护
 * - 通道 3：手动复制 Prompt / 导入 JSON 报告
 * 默认直接发送完整代码 Diff（不做脱敏替换，也不要求逐次勾选隐私确认），可按需点开查看送审文件清单。
 */
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  FileUp,
  Play,
  Send,
  Settings,
  StopCircle,
  Terminal,
  X,
} from 'lucide-react';
import type {
  LLMProviderConfig,
  LlmSendPreview,
  LocalCliSendPreview,
  LocalCliToolId,
  LocalCliToolStatus,
} from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';

export function SemanticAnalysisModal() {
  const overview = useReviewStore((s) => s.overview);
  const open = useReviewStore((s) => s.semanticModalOpen);
  const setOpen = useReviewStore((s) => s.setSemanticModalOpen);
  const setActiveView = useReviewStore((s) => s.setActiveView);
  const applyLoadedOverviewExternally = useReviewStore((s) => s.applyLoadedOverviewExternally);
  const showToast = useReviewStore((s) => s.showToast);

  const [tab, setTab] = useState<'cli' | 'llm' | 'agent'>('cli');

  // Tab 1: 本机官方 CLI
  const [cliTools, setCliTools] = useState<LocalCliToolStatus[]>([]);
  const [selectedCliId, setSelectedCliId] = useState<LocalCliToolId>('agy');
  const [cliPreview, setCliPreview] = useState<LocalCliSendPreview | null>(null);
  const [showOtherCli, setShowOtherCli] = useState(false);

  // Tab 2: 直连三家 API Key
  const [providers, setProviders] = useState<LLMProviderConfig[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [preview, setPreview] = useState<LlmSendPreview | null>(null);

  // Tab 3: 手动导出 Prompt / 导入 JSON
  const [agentPrompt, setAgentPrompt] = useState('');
  const [pasteJson, setPasteJson] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [busy, setBusy] = useState(false);
  const [runningAi, setRunningAi] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    setPreview(null);
    setCliPreview(null);

    void Promise.all([
      getDesktopBridge().listLocalCliTools(),
      getDesktopBridge().listLlmProviders(),
    ]).then(([tools, provs]) => {
      setCliTools(tools);
      setProviders(provs);

      const agyTool = tools.find((t) => t.id === 'agy' && t.installed);
      const codexTool = tools.find((t) => t.id === 'codex' && t.installed);
      const dshTool = tools.find((t) => t.id === 'dsh' && t.installed);
      const firstInstalledCli = agyTool ?? codexTool ?? dshTool ?? tools.find((t) => t.installed);
      if (firstInstalledCli) {
        setSelectedCliId(firstInstalledCli.id);
        setShowOtherCli(firstInstalledCli.group === 'other');
        setTab('cli');
      } else if (provs.some((p) => p.hasApiKeyConfigured)) {
        setTab('llm');
      } else {
        setTab('cli');
      }

      const primaryProvs = provs.filter((p) => (p.group ?? (p.kind === 'anthropic' ? 'other' : 'primary')) !== 'other');
      const firstReadyProv =
        primaryProvs.find((p) => p.hasApiKeyConfigured) ??
        provs.find((p) => p.hasApiKeyConfigured) ??
        primaryProvs.find((p) => p.enabled) ??
        provs[0];
      if (firstReadyProv) setSelectedProviderId(firstReadyProv.id);
    });
  }, [open]);

  if (!open || !overview) return null;

  const selectedCli = cliTools.find((t) => t.id === selectedCliId);
  const selectedProvider = providers.find((p) => p.id === selectedProviderId);
  const primaryCliTools = cliTools.filter((t) => t.group !== 'other');
  const otherCliTools = cliTools.filter((t) => t.group === 'other');
  const primaryProviders = providers.filter(
    (p) => (p.group ?? (p.kind === 'anthropic' ? 'other' : 'primary')) !== 'other',
  );
  const otherProviders = providers.filter(
    (p) => (p.group ?? (p.kind === 'anthropic' ? 'other' : 'primary')) === 'other',
  );

  const shortCliLabel = (id: LocalCliToolId) => {
    switch (id) {
      case 'codex':
        return 'Codex CLI';
      case 'agy':
        return 'Antigravity (agy)';
      case 'dsh':
        return 'DeepSeek (dsh)';
      case 'claude':
        return 'Claude Code';
    }
  };

  const handleInspectCliFiles = async () => {
    if (!selectedCli?.installed) return;
    setBusy(true);
    setLocalError(null);
    try {
      const res = await getDesktopBridge().prepareLocalCliPreview({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        toolId: selectedCli.id,
        enableRedaction: false,
      });
      setCliPreview(res);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunCliDirect = async () => {
    if (!selectedCli?.installed) return;
    setRunningAi(true);
    setLocalError(null);
    try {
      const res = await getDesktopBridge().executeLocalCliSemanticAnalysis({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        toolId: selectedCli.id,
        previewId: cliPreview?.toolId === selectedCli.id ? cliPreview.previewId : undefined,
        userConfirmedPrivacy: true,
        enableRedaction: false,
      });
      applyLoadedOverviewExternally(res.overview);
      showToast('success', `${selectedCli.displayName} 初审完成，重点结果已更新到总览`);
      setOpen(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningAi(false);
    }
  };

  const handleInspectLlmPreview = async () => {
    if (!selectedProviderId) return;
    setBusy(true);
    setLocalError(null);
    try {
      const res = await getDesktopBridge().prepareLlmSendPreview({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        providerId: selectedProviderId,
      });
      setPreview(res);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunLlmDirect = async () => {
    if (!selectedProviderId) return;
    setRunningAi(true);
    setLocalError(null);
    try {
      const res = await getDesktopBridge().executeLlmSemanticAnalysis({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        providerId: selectedProviderId,
        previewId: preview?.providerId === selectedProviderId ? preview.previewId : undefined,
        userConfirmedPrivacy: true,
        enableRedaction: false,
      });
      applyLoadedOverviewExternally(res.overview);
      showToast('success', `AI 初审完成（来源：${res.report.payload.provenance.providerLabel}）`);
      setOpen(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningAi(false);
    }
  };

  const handleBuildAgentPrompt = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      const res = await getDesktopBridge().buildAgentReviewPrompt({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
      });
      setAgentPrompt(res.prompt);
      await getDesktopBridge().copyTextToClipboard(res.prompt);
      setCopiedPrompt(true);
      showToast('success', '已复制审查 Prompt，可直接贴给任意 AI 助手');
      setTimeout(() => setCopiedPrompt(false), 2200);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportPasteJson = async () => {
    if (!pasteJson.trim()) return;
    setBusy(true);
    setLocalError(null);
    try {
      const res = await getDesktopBridge().importExternalAgentReport({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
        rawJson: pasteJson,
      });
      applyLoadedOverviewExternally(res.overview);
      setPasteJson('');
      showToast('success', '已导入并融合 AI 初审报告');
      setOpen(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickJsonFile = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      const res = await getDesktopBridge().pickAndImportAgentReportFile({
        sessionId: overview.session.id,
        roundId: overview.activeRound.id,
      });
      if (!res) return;
      applyLoadedOverviewExternally(res.overview);
      showToast('success', '已从文件导入并融合 AI 初审报告');
      setOpen(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRunning = async () => {
    await getDesktopBridge().cancelLlmAnalysis(overview.session.id);
    setRunningAi(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
      <div
        role="dialog"
        aria-label="AI 语义初审"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-default)',
        }}
        className="flex max-h-[86vh] w-[720px] max-w-full flex-col rounded-lg border shadow-2xl"
      >
        {/* 顶部标题 */}
        <div
          style={{ borderColor: 'var(--border-subtle)' }}
          className="flex items-center justify-between border-b px-4 py-3"
        >
          <div className="flex items-center gap-2">
            <Bot size={16} style={{ color: 'var(--domain-contract)' }} />
            <h2 style={{ color: 'var(--text-primary)' }} className="text-sm font-semibold">
              AI 语义初审（通读本次 {overview.stats.totalFiles} 个改动文件，标出重点与隐患）
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="关闭弹窗"
            style={{ color: 'var(--text-muted)' }}
            className="rounded p-1 hover:bg-[var(--surface-elevated)]"
          >
            <X size={16} />
          </button>
        </div>

        {/* 三通道标签栏 */}
        <div style={{ borderColor: 'var(--border-subtle)' }} className="flex border-b px-4 pt-2">
          <button
            type="button"
            onClick={() => {
              setTab('cli');
              setLocalError(null);
            }}
            style={{
              borderColor: tab === 'cli' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'cli' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
            className="inline-flex items-center gap-1.5 border-b-2 px-3.5 pb-2 text-xs font-medium"
          >
            <Terminal size={13} />
            <span>本机官方 CLI（免配 Key）</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('llm');
              setLocalError(null);
            }}
            style={{
              borderColor: tab === 'llm' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'llm' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
            className="border-b-2 px-3.5 pb-2 text-xs font-medium"
          >
            直连 API Key（OpenAI / Gemini / DeepSeek）
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('agent');
              setLocalError(null);
            }}
            style={{
              borderColor: tab === 'agent' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'agent' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
            className="border-b-2 px-3.5 pb-2 text-xs font-medium"
          >
            复制 Prompt / 导入 JSON
          </button>
        </div>

        {localError && (
          <div
            role="alert"
            style={{
              backgroundColor: 'var(--status-danger-bg)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)',
            }}
            className="mx-4 mt-3 flex items-center gap-2 rounded border px-3 py-2 text-xs"
          >
            <AlertTriangle size={14} className="shrink-0" />
            <span>{localError}</span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 text-xs">
          {/* Tab 1: 本机官方 CLI 一键直跑 */}
          {tab === 'cli' && (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {primaryCliTools.map((tool) => {
                  const active = selectedCliId === tool.id;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => {
                        setSelectedCliId(tool.id);
                        setCliPreview(null);
                        setLocalError(null);
                      }}
                      style={{
                        backgroundColor: active ? 'var(--surface-elevated)' : 'var(--surface-inset)',
                        borderColor: active ? 'var(--accent-primary)' : 'var(--border-default)',
                        opacity: tool.installed ? 1 : 0.6,
                      }}
                      className="flex flex-col gap-1.5 rounded-md border p-3 text-left transition-colors"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
                          {shortCliLabel(tool.id)}
                        </span>
                        <StatusBadge tone={tool.installed ? 'ok' : 'neutral'}>
                          {tool.installed ? '已就绪' : '未安装'}
                        </StatusBadge>
                      </div>
                      <div
                        style={{ color: 'var(--text-muted)' }}
                        className="font-mono-code truncate text-[10px]"
                      >
                        {tool.installed ? tool.version : tool.installHint}
                      </div>
                    </button>
                  );
                })}
              </div>

              {otherCliTools.length > 0 && (
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setShowOtherCli((v) => !v)}
                    style={{ color: 'var(--text-muted)' }}
                    className="inline-flex w-fit items-center gap-1 text-[11px] hover:text-[var(--text-primary)]"
                  >
                    {showOtherCli ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    <span>其他 CLI（{otherCliTools.map((t) => shortCliLabel(t.id)).join(' / ')}）</span>
                  </button>
                  {showOtherCli && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {otherCliTools.map((tool) => {
                        const active = selectedCliId === tool.id;
                        return (
                          <button
                            key={tool.id}
                            type="button"
                            onClick={() => {
                              setSelectedCliId(tool.id);
                              setCliPreview(null);
                              setLocalError(null);
                            }}
                            style={{
                              backgroundColor: active
                                ? 'var(--surface-elevated)'
                                : 'var(--surface-inset)',
                              borderColor: active
                                ? 'var(--accent-primary)'
                                : 'var(--border-default)',
                              opacity: tool.installed ? 1 : 0.6,
                            }}
                            className="flex flex-col gap-1.5 rounded-md border p-3 text-left transition-colors"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
                                {shortCliLabel(tool.id)}
                              </span>
                              <StatusBadge tone={tool.installed ? 'ok' : 'neutral'}>
                                {tool.installed ? '已就绪' : '未安装'}
                              </StatusBadge>
                            </div>
                            <div
                              style={{ color: 'var(--text-muted)' }}
                              className="font-mono-code truncate text-[10px]"
                            >
                              {tool.installed ? tool.version : tool.installHint}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {selectedCli && !selectedCli.installed ? (
                <div
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                  className="rounded border p-4 text-xs"
                >
                  <div style={{ color: 'var(--text-primary)' }} className="font-semibold">
                    本机尚未安装 {selectedCli.displayName}
                  </div>
                  <div className="font-mono-code mt-1.5 text-[11px]">{selectedCli.installHint}</div>
                </div>
              ) : selectedCli ? (
                <div
                  style={{
                    backgroundColor: 'var(--surface-inset)',
                    borderColor: 'var(--border-default)',
                  }}
                  className="flex flex-col gap-3 rounded-md border p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div style={{ color: 'var(--text-primary)' }} className="font-semibold">
                        使用 {selectedCli.displayName} 后台只读初审
                      </div>
                      <div style={{ color: 'var(--text-muted)' }} className="mt-0.5 text-[11px]">
                        {selectedCli.sandboxNote}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleInspectCliFiles()}
                        disabled={busy || runningAi}
                        style={{
                          backgroundColor: 'var(--surface-elevated)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-secondary)',
                        }}
                        className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs hover:text-[var(--text-primary)] disabled:opacity-40"
                      >
                        <Eye size={12} />
                        <span>查看送审文件</span>
                      </button>

                      {runningAi ? (
                        <button
                          type="button"
                          onClick={() => void handleCancelRunning()}
                          style={{
                            backgroundColor: 'var(--status-danger-bg)',
                            borderColor: 'var(--status-danger-border)',
                            color: 'var(--status-danger)',
                          }}
                          className="inline-flex items-center gap-1.5 rounded border px-4 py-1.5 font-semibold"
                        >
                          <StopCircle size={13} />
                          <span>后台初审中...中止</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleRunCliDirect()}
                          disabled={busy}
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: 'var(--accent-primary-text)',
                          }}
                          className="inline-flex items-center gap-1.5 rounded px-4 py-1.5 font-semibold hover:opacity-90 disabled:opacity-40"
                        >
                          <Play size={13} />
                          <span>立即开始初审</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {cliPreview && (
                    <div
                      style={{ borderColor: 'var(--border-subtle)' }}
                      className="flex flex-col gap-2 border-t pt-3"
                    >
                      <div style={{ color: 'var(--text-muted)' }} className="font-mono-code text-[10px]">
                        将送审 {cliPreview.includedFiles.length} 个文件（约 {cliPreview.estimatedInputTokens} tokens）
                        {cliPreview.excludedFiles.length > 0 &&
                          ` · 跳过 ${cliPreview.excludedFiles.length} 个二进制/Lockfile/超预算文件`}
                      </div>
                      <div className="max-h-36 overflow-y-auto">
                        {cliPreview.includedFiles.map((f) => (
                          <div key={f.path} className="flex justify-between gap-2 py-0.5 text-[11px]">
                            <span className="font-mono-code truncate" style={{ color: 'var(--text-secondary)' }}>
                              {f.path}
                            </span>
                            <span style={{ color: 'var(--text-muted)' }} className="shrink-0 text-[10px]">
                              ~{f.estimatedTokens}t
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          )}

          {/* Tab 2: 直连三家 API Key 一键直跑 */}
          {tab === 'llm' && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span style={{ color: 'var(--text-secondary)' }}>模型通道：</span>
                  <select
                    aria-label="选择直连大模型 Provider"
                    value={selectedProviderId}
                    onChange={(e) => {
                      setSelectedProviderId(e.target.value);
                      setPreview(null);
                    }}
                    style={{
                      backgroundColor: 'var(--surface-inset)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="rounded border px-2.5 py-1.5 text-xs outline-none"
                  >
                    <optgroup label="常用直连 API" style={{ backgroundColor: 'var(--surface-panel)' }}>
                      {primaryProviders.map((p) => (
                        <option key={p.id} value={p.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
                          {p.displayName} · {p.model}{' '}
                          {p.hasApiKeyConfigured ? `(${p.apiKeyHint})` : '(未配 Key)'}
                        </option>
                      ))}
                    </optgroup>
                    {otherProviders.length > 0 && (
                      <optgroup label="其他接口" style={{ backgroundColor: 'var(--surface-panel)' }}>
                        {otherProviders.map((p) => (
                          <option key={p.id} value={p.id} style={{ backgroundColor: 'var(--surface-panel)' }}>
                            {p.displayName} · {p.model}{' '}
                            {p.hasApiKeyConfigured ? `(${p.apiKeyHint})` : '(未配 Key)'}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setActiveView('settings');
                  }}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs hover:text-[var(--text-primary)]"
                >
                  <Settings size={12} />
                  <span>配置 Key / 预算</span>
                </button>
              </div>

              <div
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-default)',
                }}
                className="flex flex-col gap-3 rounded-md border p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div style={{ color: 'var(--text-primary)' }} className="font-semibold">
                      {selectedProvider?.displayName ?? '选择模型通道'}
                    </div>
                    <div style={{ color: 'var(--text-muted)' }} className="mt-0.5 text-[11px]">
                      直接发送本次代码 Diff 并解析结构化审查结果（自动受设置页单次/单任务费用上限保护）。
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleInspectLlmPreview()}
                      disabled={busy || runningAi || !selectedProvider}
                      style={{
                        backgroundColor: 'var(--surface-elevated)',
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-secondary)',
                      }}
                      className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs hover:text-[var(--text-primary)] disabled:opacity-40"
                    >
                      <Eye size={12} />
                      <span>预估费用与文件</span>
                    </button>

                    {runningAi ? (
                      <button
                        type="button"
                        onClick={() => void handleCancelRunning()}
                        style={{
                          backgroundColor: 'var(--status-danger-bg)',
                          borderColor: 'var(--status-danger-border)',
                          color: 'var(--status-danger)',
                        }}
                        className="inline-flex items-center gap-1.5 rounded border px-4 py-1.5 font-semibold"
                      >
                        <StopCircle size={13} />
                        <span>分析中...中止</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRunLlmDirect()}
                        disabled={busy || !selectedProvider || Boolean(preview?.budgetExceededReason)}
                        style={{
                          backgroundColor: 'var(--accent-primary)',
                          color: 'var(--accent-primary-text)',
                        }}
                        className="inline-flex items-center gap-1.5 rounded px-4 py-1.5 font-semibold hover:opacity-90 disabled:opacity-40"
                      >
                        <Send size={13} />
                        <span>立即开始初审</span>
                      </button>
                    )}
                  </div>
                </div>

                {preview && (
                  <div
                    style={{ borderColor: 'var(--border-subtle)' }}
                    className="flex flex-col gap-2 border-t pt-3 text-[11px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span style={{ color: 'var(--text-secondary)' }}>
                        送审 {preview.includedFiles.length} 个文件 · ~{preview.estimatedInputTokens} in tokens
                      </span>
                      <span
                        style={{
                          color: preview.budgetExceededReason
                            ? 'var(--status-danger)'
                            : 'var(--text-primary)',
                        }}
                        className="font-mono-code font-semibold"
                      >
                        预估 ${preview.estimatedCostUsd.toFixed(4)} · 累计 ${preview.sessionSpentUsd.toFixed(4)}
                      </span>
                    </div>
                    {preview.budgetExceededReason && (
                      <div style={{ color: 'var(--status-danger)' }}>{preview.budgetExceededReason}</div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tab 3: 手动导出 Prompt / 导入 JSON */}
          {tab === 'agent' && (
            <div className="flex flex-col gap-4">
              <div
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-default)',
                }}
                className="flex flex-col gap-2.5 rounded border p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div style={{ color: 'var(--text-primary)' }} className="font-semibold">
                      第 1 步：复制完整审查 Prompt
                    </div>
                    <div style={{ color: 'var(--text-muted)' }} className="mt-0.5 text-[11px]">
                      包含当前改动 Diff 与 JSON 输出协议，直接贴给你正在用的 AI 对话框即可。
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleBuildAgentPrompt()}
                    disabled={busy}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded px-3 py-1.5 font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    {copiedPrompt ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedPrompt ? '已复制' : '生成并复制 Prompt'}</span>
                  </button>
                </div>

                {agentPrompt && (
                  <textarea
                    readOnly
                    rows={5}
                    value={agentPrompt}
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                    className="font-mono-code rounded border p-2 text-[11px] outline-none"
                  />
                )}
              </div>

              <div
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-default)',
                }}
                className="flex flex-col gap-2.5 rounded border p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div style={{ color: 'var(--text-primary)' }} className="font-semibold">
                      第 2 步：导入 AI 返回的 JSON 审查报告
                    </div>
                    <div style={{ color: 'var(--text-muted)' }} className="mt-0.5 text-[11px]">
                      自动校验结构、快照新鲜度与文件路径，直接融进总览和代码行。
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePickJsonFile()}
                    disabled={busy}
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded border px-3 py-1.5 font-medium hover:bg-[var(--surface-hover)]"
                  >
                    <FileUp size={13} />
                    <span>选择 JSON 文件</span>
                  </button>
                </div>

                <textarea
                  rows={5}
                  value={pasteJson}
                  onChange={(e) => setPasteJson(e.target.value)}
                  placeholder='在此粘贴 AI 输出的 JSON（支持直接粘贴带 ```json 围栏的回复）...'
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="font-mono-code rounded border p-2.5 text-[11px] outline-none"
                />

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleImportPasteJson()}
                    disabled={busy || !pasteJson.trim()}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="rounded px-4 py-1.5 font-semibold hover:opacity-90 disabled:opacity-40"
                  >
                    导入 JSON 报告
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
