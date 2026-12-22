/**
 * 桌面应用主入口外壳（App）
 * 负责初始化、全局键盘快捷键（1-4 / J / K / A / R / D / Esc）、欢迎空状态、错误条与 Toast。
 */
import { useEffect } from 'react';
import {
  AlertCircle,
  FolderOpen,
  Layers,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { hasDesktopBridge } from './bridge/desktopApi';
import { ActivityRail } from './components/ActivityRail';
import { EvidenceCodeDrawer } from './components/EvidenceCodeDrawer';
import { MultiRepoPickerModal } from './components/MultiRepoPickerModal';
import { TopContextBar } from './components/TopContextBar';
import { BlueprintView } from './features/blueprint/BlueprintView';
import { RequirementIngestModal } from './features/requirements/RequirementIngestModal';
import { RequirementsView } from './features/requirements/RequirementsView';
import { BaselineModal } from './features/rework/BaselineModal';
import { ReworkDrawer } from './features/rework/ReworkDrawer';
import { SemanticAnalysisModal } from './features/semantic/SemanticAnalysisModal';
import { SettingsView } from './features/settings/SettingsView';
import { WorkbenchView } from './features/workbench/WorkbenchView';
import { ZoneStudioView } from './features/zone-studio/ZoneStudioView';
import { useReviewStore } from './store/useReviewStore';

export function App() {
  const overview = useReviewStore((s) => s.overview);
  const activeView = useReviewStore((s) => s.activeView);
  const loading = useReviewStore((s) => s.loading);
  const busyMessage = useReviewStore((s) => s.busyMessage);
  const error = useReviewStore((s) => s.error);
  const toast = useReviewStore((s) => s.toast);

  const initApp = useReviewStore((s) => s.initApp);
  const pickAndOpenRepository = useReviewStore((s) => s.pickAndOpenRepository);
  const loadDemoWorkspace = useReviewStore((s) => s.loadDemoWorkspace);
  const clearError = useReviewStore((s) => s.clearError);

  useEffect(() => {
    if (hasDesktopBridge()) {
      void initApp();
    }
  }, [initApp]);

  // 全局键盘快捷键（不在输入框聚焦时触发）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        const s = useReviewStore.getState();
        if (s.reworkDrawerOpen) s.setReworkDrawerOpen(false);
        if (s.baselineModalOpen) s.setBaselineModalOpen(false);
        if (s.semanticModalOpen) s.setSemanticModalOpen(false);
        if (s.scopeDrawerOpen) s.setScopeDrawerOpen(false);
        if (s.multiRepoPicker) s.closeMultiRepoPicker();
        if (s.evidenceDrawer) s.closeEvidenceDrawer();
        if (s.requirementModal) s.closeRequirementModal();
        return;
      }

      if (isEditing || e.metaKey || e.ctrlKey || e.altKey) return;

      const state = useReviewStore.getState();
      if (e.key === '1' && state.overview) state.setActiveView('blueprint');
      if (e.key === '2' && state.overview) state.setActiveView('requirements');
      if (e.key === '3' && state.overview) state.setActiveView('workbench');
      if (e.key === '4' && state.overview) state.setActiveView('zones');
      if (e.key === '5') state.setActiveView('settings');

      if (state.activeView === 'workbench' && state.overview) {
        const files = state.overview.filesMeta.filter((f) => {
          if (state.workbenchBlockFilter === '__unmapped__' && !f.isUnmapped) return false;
          if (
            state.workbenchBlockFilter &&
            state.workbenchBlockFilter !== '__unmapped__' &&
            f.blockId !== state.workbenchBlockFilter
          ) {
            return false;
          }
          return true;
        });
        const idx = files.findIndex((f) => f.path === state.selectedFilePath);

        if (e.key.toLowerCase() === 'j' && idx >= 0 && idx < files.length - 1) {
          void state.selectFileForDiff(files[idx + 1].path);
        } else if (e.key.toLowerCase() === 'k' && idx > 0) {
          void state.selectFileForDiff(files[idx - 1].path);
        } else if (e.key.toLowerCase() === 'd') {
          state.setDiffLayout(state.diffLayout === 'unified' ? 'split' : 'unified');
        } else if (e.key.toLowerCase() === 'a' && state.selectedFilePath) {
          void state.saveFileDecision(state.selectedFilePath, 'accepted', '');
        } else if (e.key.toLowerCase() === 'r' && state.selectedFilePath) {
          void state.saveFileDecision(state.selectedFilePath, 'rework_requested', '');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div
      style={{ backgroundColor: 'var(--surface-canvas)', color: 'var(--text-primary)' }}
      className="flex h-screen w-screen flex-col overflow-hidden"
    >
      <TopContextBar />

      {/* 错误提示横幅 */}
      {error && (
        <div
          role="alert"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'var(--status-danger-border)',
            color: 'var(--status-danger)',
          }}
          className="flex items-center justify-between gap-2 border-b px-4 py-2 text-xs"
        >
          <span className="flex items-center gap-2">
            <AlertCircle size={14} />
            <span>{error}</span>
          </span>
          <button type="button" onClick={clearError} aria-label="关闭错误提示">
            <X size={14} />
          </button>
        </div>
      )}

      {/* 加载进度细条 */}
      {loading && busyMessage && (
        <div
          style={{
            backgroundColor: 'var(--status-info-bg)',
            borderColor: 'var(--status-info-border)',
            color: 'var(--status-info)',
          }}
          className="border-b px-4 py-1 text-[11px]"
        >
          {busyMessage}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <ActivityRail />

        <main className="flex min-w-0 flex-1 overflow-hidden">
          {activeView === 'settings' ? (
            <SettingsView />
          ) : !overview ? (
            /* 零门槛引导空状态 */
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
                  <Layers size={24} />
                </div>

                <h1 style={{ color: 'var(--text-primary)' }} className="mt-4 text-lg font-semibold">
                  AI Review Desktop — 告别逐行盲读 Diff
                </h1>
                <p style={{ color: 'var(--text-secondary)' }} className="mt-2 text-xs leading-relaxed">
                  先通过<strong>前后端两级区片蓝图</strong>确认 AI 有没有改歪边界、触碰禁区，再按需下钻精读关键文件，一键导出结构化返工指令并在下一轮执行<strong>零污染增量复审</strong>。
                </p>

                <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => void loadDemoWorkspace()}
                    disabled={loading}
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary-text)',
                    }}
                    className="inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    <Sparkles size={14} />
                    <span>一键体验真实 Git 全栈演示仓</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void pickAndOpenRepository()}
                    disabled={loading}
                    style={{
                      backgroundColor: 'var(--surface-elevated)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                    className="inline-flex items-center gap-2 rounded-md border px-4 py-2 text-xs font-medium hover:bg-[var(--surface-hover)] disabled:opacity-50"
                  >
                    <FolderOpen size={14} />
                    <span>打开本机任意 Git 仓库</span>
                  </button>
                </div>

                <div
                  style={{ color: 'var(--text-muted)' }}
                  className="mt-6 flex items-center gap-1.5 text-[11px]"
                >
                  <ShieldCheck size={13} style={{ color: 'var(--status-ok)' }} />
                  <span>纯本地只读运行 · 默认对目标 Git 仓库 0 写入 · 私有 CAS 快照隔离既有修改</span>
                </div>
              </div>
            </div>
          ) : activeView === 'blueprint' ? (
            <BlueprintView overview={overview} />
          ) : activeView === 'requirements' ? (
            <RequirementsView overview={overview} />
          ) : activeView === 'workbench' ? (
            <WorkbenchView overview={overview} />
          ) : (
            <ZoneStudioView />
          )}
        </main>
      </div>

      {/* 全局抽屉与模态框 */}
      <ReworkDrawer />
      <EvidenceCodeDrawer />
      <RequirementIngestModal />
      <BaselineModal />
      <SemanticAnalysisModal />
      <MultiRepoPickerModal />

      {/* 轻量实底 Toast（位于底栏上方不遮挡按钮，实色底防透字） */}
      {toast && (
        <div
          role="status"
          style={{
            backgroundColor: 'var(--surface-elevated)',
            borderColor:
              toast.kind === 'error'
                ? 'var(--status-danger)'
                : toast.kind === 'success'
                  ? 'var(--status-ok)'
                  : 'var(--accent-primary)',
            color: 'var(--text-primary)',
          }}
          className="pointer-events-none fixed right-4 bottom-16 z-50 rounded-md border px-3.5 py-2 text-xs font-medium shadow-xl"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
