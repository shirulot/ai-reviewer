/**
 * 设置页（Phase 3 完整形态）：
 * 1. 默认入口偏好（ADR-001）
 * 2. 本地 SQLite / 私有 CAS 快照存储治理与敏感项目禁用落盘（ADR-002 / ADR-003）
 * 3. 直连大模型 Provider 配置（OpenAI-Compatible & Google Gemini 实装 + Anthropic 预留接口）、
 *    OS safeStorage 加密密钥管理、费用/Token 护栏与连通性测试
 */
import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  KeyRound,
  PlugZap,
  Save,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { LLMProviderConfig, LocalCliToolStatus, StorageStats } from '@core/domain/types';
import { getDesktopBridge } from '../../bridge/desktopApi';
import { StatusBadge } from '../../components/Badge';
import { useReviewStore } from '../../store/useReviewStore';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsView() {
  const overview = useReviewStore((s) => s.overview);
  const alwaysStartOnBlueprint = useReviewStore((s) => s.alwaysStartOnBlueprint);
  const setAlwaysStartOnBlueprint = useReviewStore((s) => s.setAlwaysStartOnBlueprint);
  const showToast = useReviewStore((s) => s.showToast);

  const [stats, setStats] = useState<StorageStats | null>(null);
  const [disablePersistence, setDisablePersistence] = useState(
    Boolean(overview?.workspace.disableSnapshotPersistence),
  );
  const [cleaning, setCleaning] = useState(false);

  // LLM Provider 与本机官方 CLI 状态
  const [providers, setProviders] = useState<LLMProviderConfig[]>([]);
  const [cliTools, setCliTools] = useState<LocalCliToolStatus[]>([]);
  const [showOtherCli, setShowOtherCli] = useState(false);
  const [showOtherProviders, setShowOtherProviders] = useState(false);
  const [apiKeyInputs, setApiKeyInputs] = useState<Record<string, string>>({});
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [testingId, setTestingId] = useState<string | null>(null);

  const loadData = async () => {
    const [st, provs, clis] = await Promise.all([
      getDesktopBridge().getStorageStats(),
      getDesktopBridge().listLlmProviders(),
      getDesktopBridge().listLocalCliTools(),
    ]);
    setStats(st);
    setProviders(provs);
    setCliTools(clis);
  };

  useEffect(() => {
    void loadData();
  }, []);

  useEffect(() => {
    setDisablePersistence(Boolean(overview?.workspace.disableSnapshotPersistence));
  }, [overview?.workspace.id, overview?.workspace.disableSnapshotPersistence]);

  const handleCleanup = async () => {
    if (!overview) return;
    setCleaning(true);
    try {
      const res = await getDesktopBridge().cleanupWorkspaceSnapshots(overview.workspace.id);
      await loadData();
      showToast(
        'success',
        `已清理历史快照并回收 ${res.removedCasObjects} 个孤立 CAS 对象（释放 ${formatBytes(res.freedBytes)}）`,
      );
    } finally {
      setCleaning(false);
    }
  };

  const handleTogglePersistence = async (nextVal: boolean) => {
    if (!overview) return;
    setDisablePersistence(nextVal);
    await getDesktopBridge().toggleWorkspacePersistence({
      workspaceId: overview.workspace.id,
      disablePersistence: nextVal,
    });
    showToast(
      'info',
      nextVal
        ? '已开启敏感项目隐私模式：新快照源码仅驻留内存，不落盘写入 CAS'
        : '已恢复磁盘 CAS 持久化快照模式',
    );
  };

  const updateProviderLocal = (id: string, patch: Partial<LLMProviderConfig>) => {
    setProviders((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleSaveProvider = async (prov: LLMProviderConfig, clearApiKey = false) => {
    try {
      const { hasApiKeyConfigured: _h, apiKeyHint: _hint, ...config } = prov;
      const updated = await getDesktopBridge().saveLlmProvider({
        config,
        apiKey: clearApiKey ? undefined : apiKeyInputs[prov.id],
        clearApiKey,
      });
      setProviders(updated);
      setApiKeyInputs((prev) => ({ ...prev, [prov.id]: '' }));
      showToast(
        'success',
        clearApiKey
          ? `已清除 ${prov.displayName} 的加密密钥`
          : `已保存 ${prov.displayName} 配置（密钥经 OS safeStorage 加密存储）`,
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestProvider = async (providerId: string) => {
    setTestingId(providerId);
    try {
      const res = await getDesktopBridge().testLlmProviderConnection(providerId);
      setTestResults((prev) => ({ ...prev, [providerId]: res }));
    } finally {
      setTestingId(null);
    }
  };

  const primaryCliTools = cliTools.filter((t) => t.group !== 'other');
  const otherCliTools = cliTools.filter((t) => t.group === 'other');
  const primaryProviders = providers.filter(
    (p) => (p.group ?? (p.kind === 'anthropic' ? 'other' : 'primary')) !== 'other',
  );
  const otherProviders = providers.filter(
    (p) => (p.group ?? (p.kind === 'anthropic' ? 'other' : 'primary')) === 'other',
  );

  const renderCliCard = (tool: LocalCliToolStatus) => (
    <div
      key={tool.id}
      style={{
        backgroundColor: 'var(--surface-inset)',
        borderColor: 'var(--border-default)',
      }}
      className="flex flex-col gap-1.5 rounded-md border p-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
          {tool.displayName.replace(' (本机官方)', '')}
        </span>
        <StatusBadge tone={tool.installed ? 'ok' : 'neutral'}>
          {tool.installed ? '已就绪' : '未安装'}
        </StatusBadge>
      </div>
      <div style={{ color: 'var(--text-muted)' }} className="font-mono-code truncate text-[10px]">
        {tool.installed ? `${tool.version} · ${tool.binaryPath}` : tool.installHint}
      </div>
      <div style={{ color: 'var(--text-secondary)' }} className="text-[10px]">
        {tool.sandboxNote}
      </div>
    </div>
  );

  const renderProviderCard = (prov: LLMProviderConfig) => {
    const testRes = testResults[prov.id];
    const isDeepSeek = prov.id === 'deepseek-direct';
    const isOpenAiCompat = prov.kind === 'openai-compatible' && !isDeepSeek;
    return (
      <div
        key={prov.id}
        style={{
          backgroundColor: 'var(--surface-inset)',
          borderColor: 'var(--border-default)',
        }}
        className="flex flex-col gap-3 rounded-md border p-3.5 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span style={{ color: 'var(--text-primary)' }} className="font-semibold">
              {prov.displayName}
            </span>
            <StatusBadge tone="ok">已实装可直连</StatusBadge>
            {prov.hasApiKeyConfigured ? (
              <StatusBadge tone="info" icon={<KeyRound size={10} />}>
                Key {prov.apiKeyHint}
              </StatusBadge>
            ) : (
              <StatusBadge tone="neutral">未配置 Key</StatusBadge>
            )}
          </div>

          {isOpenAiCompat && (
            <div className="flex items-center gap-1.5 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>快捷预设:</span>
              <button
                type="button"
                onClick={() =>
                  updateProviderLocal(prov.id, {
                    baseUrl: 'https://api.openai.com/v1',
                    model: 'gpt-4.1-mini',
                  })
                }
                style={{ color: 'var(--domain-fe)' }}
                className="hover:underline"
              >
                OpenAI
              </button>
              <button
                type="button"
                onClick={() =>
                  updateProviderLocal(prov.id, {
                    baseUrl: 'http://127.0.0.1:11434/v1',
                    model: 'qwen2.5-coder:14b',
                    inputPricePerMillionUsd: 0,
                    outputPricePerMillionUsd: 0,
                  })
                }
                style={{ color: 'var(--domain-fe)' }}
                className="hover:underline"
              >
                本地 Ollama
              </button>
            </div>
          )}

          {isDeepSeek && (
            <div className="flex items-center gap-1.5 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>快捷预设:</span>
              <button
                type="button"
                onClick={() =>
                  updateProviderLocal(prov.id, {
                    baseUrl: 'https://api.deepseek.com/v1',
                    model: 'deepseek-chat',
                    inputPricePerMillionUsd: 0.28,
                    outputPricePerMillionUsd: 1.1,
                  })
                }
                style={{ color: 'var(--domain-fe)' }}
                className="hover:underline"
              >
                deepseek-chat
              </button>
              <button
                type="button"
                onClick={() =>
                  updateProviderLocal(prov.id, {
                    baseUrl: 'https://api.deepseek.com/v1',
                    model: 'deepseek-reasoner',
                    inputPricePerMillionUsd: 0.55,
                    outputPricePerMillionUsd: 2.19,
                  })
                }
                style={{ color: 'var(--domain-fe)' }}
                className="hover:underline"
              >
                deepseek-reasoner
              </button>
            </div>
          )}

          {prov.kind === 'anthropic' && (
            <div className="flex items-center gap-1.5 text-[11px]">
              <span style={{ color: 'var(--text-muted)' }}>快捷预设:</span>
              <button
                type="button"
                onClick={() =>
                  updateProviderLocal(prov.id, {
                    baseUrl: 'https://api.anthropic.com/v1',
                    model: 'claude-sonnet-4-20250514',
                  })
                }
                style={{ color: 'var(--domain-fe)' }}
                className="hover:underline"
              >
                Claude Sonnet 4
              </button>
              <button
                type="button"
                onClick={() =>
                  updateProviderLocal(prov.id, {
                    baseUrl: 'https://api.anthropic.com/v1',
                    model: 'claude-3-7-sonnet-latest',
                  })
                }
                style={{ color: 'var(--domain-fe)' }}
                className="hover:underline"
              >
                Claude 3.7 Sonnet
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
              API Base URL
            </span>
            <input
              type="text"
              value={prov.baseUrl}
              onChange={(e) => updateProviderLocal(prov.id, { baseUrl: e.target.value })}
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="font-mono-code rounded border px-2 py-1 text-[11px] outline-none"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
              模型名称 (Model)
            </span>
            <input
              type="text"
              value={prov.model}
              onChange={(e) => updateProviderLocal(prov.id, { model: e.target.value })}
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="font-mono-code rounded border px-2 py-1 text-[11px] outline-none"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-muted)' }} className="text-[11px]">
              录入/更新 API Key（留空保持原加密值）
            </span>
            <input
              type="password"
              value={apiKeyInputs[prov.id] ?? ''}
              onChange={(e) =>
                setApiKeyInputs((prev) => ({ ...prev, [prov.id]: e.target.value }))
              }
              placeholder={
                prov.hasApiKeyConfigured
                  ? `已加密保存 (${prov.apiKeyHint})，留空不变`
                  : '输入密钥，绝不写入目标仓库'
              }
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="font-mono-code rounded border px-2 py-1 text-[11px] outline-none"
            />
          </label>
        </div>

        {/* Token 与费用预算护栏 */}
        <div className="grid grid-cols-4 gap-2 text-[11px]">
          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-muted)' }}>单次输入上限 (Tokens)</span>
            <input
              type="number"
              value={prov.maxInputTokens}
              onChange={(e) =>
                updateProviderLocal(prov.id, {
                  maxInputTokens: Number(e.target.value) || 24000,
                })
              }
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="font-mono-code rounded border px-2 py-1 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-muted)' }}>输出上限 (Tokens)</span>
            <input
              type="number"
              value={prov.maxOutputTokens}
              onChange={(e) =>
                updateProviderLocal(prov.id, {
                  maxOutputTokens: Number(e.target.value) || 4096,
                })
              }
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="font-mono-code rounded border px-2 py-1 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-muted)' }}>单次费用上限 (USD)</span>
            <input
              type="number"
              step="0.1"
              value={prov.maxSingleRequestUsd}
              onChange={(e) =>
                updateProviderLocal(prov.id, {
                  maxSingleRequestUsd: Number(e.target.value) || 0.5,
                })
              }
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="font-mono-code rounded border px-2 py-1 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ color: 'var(--text-muted)' }}>单任务累计上限 (USD)</span>
            <input
              type="number"
              step="0.5"
              value={prov.maxSessionUsd}
              onChange={(e) =>
                updateProviderLocal(prov.id, {
                  maxSessionUsd: Number(e.target.value) || 2.0,
                })
              }
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="font-mono-code rounded border px-2 py-1 outline-none"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px]">
            {testRes && (
              <span
                style={{
                  color: testRes.ok ? 'var(--status-ok)' : 'var(--status-danger)',
                }}
                className="inline-flex items-center gap-1 font-medium"
              >
                {testRes.ok && <CheckCircle2 size={12} />}
                <span>{testRes.message}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {prov.hasApiKeyConfigured && (
              <button
                type="button"
                onClick={() => void handleSaveProvider(prov, true)}
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-muted)',
                }}
                className="rounded border px-2.5 py-1 text-[11px] hover:text-[var(--status-danger)]"
              >
                清除密钥
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleTestProvider(prov.id)}
              disabled={testingId === prov.id}
              style={{
                backgroundColor: 'var(--surface-elevated)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
              className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] hover:bg-[var(--surface-hover)] disabled:opacity-50"
            >
              <PlugZap size={12} />
              <span>{testingId === prov.id ? '测试中...' : '测试连接'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSaveProvider(prov, false)}
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: 'var(--accent-primary-text)',
              }}
              className="inline-flex items-center gap-1 rounded px-3 py-1 text-[11px] font-semibold hover:opacity-90"
            >
              <Save size={12} />
              <span>保存配置</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto flex max-w-4xl flex-col gap-5">
        <div>
          <h1 style={{ color: 'var(--text-primary)' }} className="text-base font-semibold">
            引擎、存储与直连大模型设置
          </h1>
          <p style={{ color: 'var(--text-muted)' }} className="mt-1 text-xs">
            关闭所有模型服务时，本工具仍具备完整的本地只读 Git 蓝图审查、静态 AST 影响分析、返工指令与多轮复审能力；开启后支持一键调用本机官方 CLI 或直连 API Key 初审，并内置单次/单任务费用上限护栏。
          </p>
        </div>

        {/* 1. 界面偏好 */}
        <section
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          className="rounded-lg border p-4"
        >
          <h2 style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
            默认入口偏好（ADR-001）
          </h2>
          <label className="mt-3 flex cursor-pointer items-center justify-between gap-4 text-xs">
            <div>
              <div style={{ color: 'var(--text-primary)' }}>始终默认进入「蓝图总览」</div>
              <div style={{ color: 'var(--text-muted)' }} className="mt-0.5 text-[11px]">
                关闭时，满足“≤3 文件且 ≤200 行且零保护区/越界/契约风险”的小修复会自动直达聚焦审阅台。
              </div>
            </div>
            <input
              type="checkbox"
              checked={alwaysStartOnBlueprint}
              onChange={(e) => setAlwaysStartOnBlueprint(e.target.checked)}
            />
          </label>
        </section>

        {/* 1.5 本机官方 CLI 通道状态（Codex / Antigravity agy / DeepSeek dsh，其他收进折叠区） */}
        <section
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex flex-col gap-3 rounded-lg border p-4"
        >
          <div className="flex items-center gap-2">
            <Terminal size={15} style={{ color: 'var(--domain-fe)' }} />
            <h2 style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
              本机官方 CLI 无头初审通道（只读沙箱 · 不抢焦点）
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {primaryCliTools.map((tool) => renderCliCard(tool))}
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
                <span>其他 CLI（Claude Code）</span>
              </button>
              {showOtherCli && (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  {otherCliTools.map((tool) => renderCliCard(tool))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* 2. 直连大模型 Provider 配置（常用：OpenAI / Gemini / DeepSeek；其他：Anthropic Claude） */}
        <section
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex flex-col gap-4 rounded-lg border p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles size={15} style={{ color: 'var(--domain-contract)' }} />
              <h2 style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                直连大模型 API Key 与费用护栏（OS safeStorage 加密存储）
              </h2>
            </div>
            {overview && (
              <StatusBadge tone="info">
                当前任务已用：{overview.llmUsage.requestCount} 次 · 约 $
                {overview.llmUsage.totalEstimatedUsd.toFixed(4)}
              </StatusBadge>
            )}
          </div>

          <div className="flex flex-col gap-3">
            {primaryProviders.map((prov) => renderProviderCard(prov))}
          </div>

          {otherProviders.length > 0 && (
            <div
              style={{ borderColor: 'var(--border-subtle)' }}
              className="flex flex-col gap-3 border-t pt-3"
            >
              <button
                type="button"
                onClick={() => setShowOtherProviders((v) => !v)}
                style={{ color: 'var(--text-muted)' }}
                className="inline-flex w-fit items-center gap-1.5 text-xs hover:text-[var(--text-primary)]"
              >
                {showOtherProviders ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                <span>其他模型接口（Anthropic Claude）</span>
                {otherProviders.some((p) => p.hasApiKeyConfigured) && (
                  <StatusBadge tone="info">已配置 Key</StatusBadge>
                )}
              </button>
              {showOtherProviders && (
                <div className="flex flex-col gap-3">
                  {otherProviders.map((prov) => renderProviderCard(prov))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* 3. 本地 SQLite 与私有 CAS 快照存储治理 */}
        <section
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-subtle)',
          }}
          className="flex flex-col gap-3 rounded-lg border p-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Database size={15} style={{ color: 'var(--domain-fe)' }} />
              <h2 style={{ color: 'var(--text-primary)' }} className="text-xs font-semibold">
                本地持久化与私有 CAS 快照（ADR-002 / ADR-003）
              </h2>
            </div>
            <StatusBadge tone="ok">引擎：{stats?.sqliteEngine ?? 'node:sqlite'} (Worker)</StatusBadge>
          </div>

          {stats && (
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-subtle)',
                }}
                className="rounded border p-2.5"
              >
                <div style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                  审查会话 / 快照数
                </div>
                <div className="tabular-nums mt-1 font-semibold">
                  {stats.sessionCount} 会话 · {stats.snapshotCount} 快照
                </div>
              </div>
              <div
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-subtle)',
                }}
                className="rounded border p-2.5"
              >
                <div style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                  CAS 去重对象数
                </div>
                <div className="tabular-nums mt-1 font-semibold">{stats.casObjectCount} 个</div>
              </div>
              <div
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  borderColor: 'var(--border-subtle)',
                }}
                className="rounded border p-2.5"
              >
                <div style={{ color: 'var(--text-muted)' }} className="text-[11px]">
                  CAS 磁盘占用
                </div>
                <div className="tabular-nums mt-1 font-semibold">{formatBytes(stats.casTotalBytes)}</div>
              </div>
            </div>
          )}

          {stats && (
            <div
              style={{ color: 'var(--text-muted)' }}
              className="font-mono-code space-y-1 text-[11px] break-all"
            >
              <div>SQLite: {stats.dbPath}</div>
              <div>CAS 目录: {stats.casDir}</div>
            </div>
          )}

          <div
            style={{
              backgroundColor: 'var(--surface-inset)',
              borderColor: 'var(--border-default)',
            }}
            className="flex flex-col gap-3 rounded border p-3 text-xs"
          >
            <div className="flex items-start gap-2">
              <Shield size={14} style={{ color: 'var(--status-warn)' }} className="mt-0.5 shrink-0" />
              <p style={{ color: 'var(--text-secondary)' }} className="m-0 text-[11px]">
                隐私提示：私有 CAS 目录存储的是任务快照的源代码副本（位于本机应用私有目录，但并非加密磁盘卷）。对高敏仓库可开启下方“禁用快照落盘”或随时清理历史快照。
              </p>
            </div>

            {overview && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={disablePersistence}
                    onChange={(e) => void handleTogglePersistence(e.target.checked)}
                  />
                  <span style={{ color: 'var(--text-primary)' }}>
                    敏感项目模式：禁止当前仓库将新源码快照写入磁盘 CAS
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => void handleCleanup()}
                  disabled={cleaning}
                  style={{
                    backgroundColor: 'var(--surface-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                  className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs hover:bg-[var(--surface-hover)] disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  <span>清理历史快照并回收 CAS</span>
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
