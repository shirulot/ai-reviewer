/**
 * 全局审查工作台状态管理（Zustand）
 * 严格保持跨视图上下文一致：
 * - 蓝图总览 -> 聚焦审阅台自动保留小块筛选与返回选中态
 * - 分层按需加载单文件 Diff 详情（避免首次打开全量传输代码内容）
 */
import { create } from 'zustand';
import type {
  AIAssumptionItem,
  AIDecisionItem,
  CompanionRepoOverview,
  CompareMode,
  DecisionStatus,
  DiscoveredChildRepo,
  ExecuteLocalCliFixResult,
  FileDiffDetail,
  FindingLifecycleStatus,
  GitCommitSummary,
  HumanVerdict,
  OrganizeRequirementInput,
  ProjectRole,
  Repository,
  RequirementDocDetail,
  ReviewFinding,
  ReviewOverviewPayload,
  ReworkItem,
  SyncRequirementChangeInput,
  Workspace,
  ZoneConfigV1,
} from '@core/domain/types';
import { getDesktopBridge } from '../bridge/desktopApi';

export type ActiveNavView = 'blueprint' | 'requirements' | 'workbench' | 'zones' | 'settings';
export type DiffLayoutMode = 'unified' | 'split';
export type WorkbenchLeftTab = 'files' | 'risks' | 'contracts';

interface ToastNotice {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
}

interface ReviewStoreState {
  workspaces: Array<{ workspace: Workspace; repository: Repository; latestSessionId?: string }>;
  overview: ReviewOverviewPayload | null;
  activeView: ActiveNavView;
  alwaysStartOnBlueprint: boolean;

  /** 蓝图与审阅台共享的上下文选中状态 */
  selectedBlockId: string | null; // '__unmapped__' 表示未归类文件
  workbenchBlockFilter: string | null;
  workbenchOnlyUnreviewed: boolean;
  workbenchLeftTab: WorkbenchLeftTab;
  selectedFilePath: string | null;
  focusedLineNumber: number | null;
  diffLayout: DiffLayoutMode;
  diffDetail: FileDiffDetail | null;
  diffLoading: boolean;

  /** 弹窗与抽屉状态 */
  reworkDrawerOpen: boolean;
  baselineModalOpen: boolean;
  baselineModalTab: 's0' | 'commit';
  semanticModalOpen: boolean;
  scopeDrawerOpen: boolean;
  multiRepoPicker: { parentPath: string; repos: DiscoveredChildRepo[] } | null;
  companionOverview: CompanionRepoOverview | null;
  recentCommits: GitCommitSummary[];
  recentCommitsLoading: boolean;
  /** 最近一次 AI 修改（单条或修改池批量）的落盘结果，用于修改后在审阅页直接指定 AI 二审 */
  lastFixResult: ExecuteLocalCliFixResult | null;
  /** 按需滑出的代码证据抽屉（在决策简报页看证据代码，不跳离当前思维流） */
  evidenceDrawer: { filePath: string; lineNumber?: number | null; title?: string } | null;
  /** 当前仓库的需求留档列表与选中档案 ID */
  requirementDocs: RequirementDocDetail[];
  requirementDocsLoading: boolean;
  selectedRequirementDocId: string | null;
  /** 便捷控制需求投喂/变更弹窗（可在决策简报台直接呼起） */
  requirementModal: { mode: 'create' | 'change'; docId?: string } | null;

  /** 加载与通知 */
  loading: boolean;
  busyMessage: string | null;
  error: string | null;
  toast: ToastNotice | null;

  // Actions
  initApp: () => Promise<void>;
  refreshWorkspaces: () => Promise<void>;
  pickAndOpenRepository: () => Promise<void>;
  openExistingRepository: (repoPath: string) => Promise<void>;
  closeMultiRepoPicker: () => void;
  openFromMultiRepoPicker: (primaryPath: string, companionPath?: string | null) => Promise<void>;
  pickCompanionRepository: () => Promise<void>;
  clearCompanionRepository: () => void;
  swapWithCompanionRepository: () => Promise<void>;
  switchProjectRole: (role: ProjectRole, stackLabel?: string) => Promise<void>;
  loadDemoWorkspace: () => Promise<void>;
  simulateDemoAiFix: () => Promise<void>;
  switchRoundOrCompare: (params: { roundId?: string; compareMode?: CompareMode }) => Promise<void>;
  captureBaselineAndStartSession: (params: {
    title: string;
    requirementSummary: string;
    allowedBlockIds: string[];
  }) => Promise<void>;
  loadRecentCommits: (limit?: number) => Promise<void>;
  startCommitReviewSession: (params: {
    fromRef?: string | null;
    toRef: string;
    includeFromCommit?: boolean;
    title?: string;
    requirementSummary?: string;
    allowedBlockIds?: string[];
  }) => Promise<void>;
  reviewLatestCommit: () => Promise<void>;
  captureNextRound: () => Promise<void>;
  updateTaskScope: (allowedBlockIds: string[], requirementSummary: string) => Promise<void>;
  saveFileDecision: (filePath: string, status: DecisionStatus, note: string) => Promise<void>;
  saveBlockDecision: (blockId: string, status: 'accepted' | 'dismissed', note?: string) => Promise<void>;
  updateFindingStatus: (
    finding: ReviewFinding,
    status: FindingLifecycleStatus,
    note?: string,
  ) => Promise<void>;
  addReworkItem: (params: {
    blockId: string | null;
    filePath: string | null;
    lineRange?: string;
    reasonCategory: ReworkItem['reasonCategory'];
    instruction: string;
  }) => Promise<void>;
  removeReworkItem: (reworkItemId: string) => Promise<void>;
  updateHumanVerdict: (verdict: HumanVerdict) => Promise<void>;
  saveZoneConfig: (config: ZoneConfigV1, exportToRepo: boolean) => Promise<void>;

  // 导航与上下文交互
  setActiveView: (view: ActiveNavView) => void;
  setAlwaysStartOnBlueprint: (val: boolean) => void;
  selectBlockInBlueprint: (blockId: string | null) => void;
  drillDownToBlockInWorkbench: (blockId: string | null, preferredFilePath?: string, lineNumber?: number | null) => void;
  setWorkbenchBlockFilter: (blockId: string | null) => void;
  setWorkbenchOnlyUnreviewed: (val: boolean) => void;
  setWorkbenchLeftTab: (tab: WorkbenchLeftTab) => void;
  selectFileForDiff: (filePath: string | null, lineNumber?: number | null) => Promise<void>;
  setDiffLayout: (mode: DiffLayoutMode) => void;
  setReworkDrawerOpen: (open: boolean) => void;
  setBaselineModalOpen: (open: boolean) => void;
  openBaselineModal: (tab?: 's0' | 'commit') => void;
  setSemanticModalOpen: (open: boolean) => void;
  setScopeDrawerOpen: (open: boolean) => void;
  setLastFixResult: (result: ExecuteLocalCliFixResult | null) => void;
  openEvidenceDrawer: (params: { filePath: string; lineNumber?: number | null; title?: string }) => void;
  closeEvidenceDrawer: () => void;
  applyLoadedOverviewExternally: (next: ReviewOverviewPayload) => void;
  updateAssumptionDecision: (params: {
    reportId: string;
    assumptionId: string;
    decision: AIAssumptionItem['decision'];
    addToReworkIfRejected?: boolean;
  }) => Promise<void>;
  updateDecisionChoice: (params: {
    reportId: string;
    decisionId: string;
    decision: AIDecisionItem['decision'];
    overrideNote?: string;
    addToFixPool?: boolean;
  }) => Promise<void>;
  approveAllFilesInRound: (note?: string) => Promise<void>;
  loadRequirementDocs: (repositoryId?: string) => Promise<void>;
  selectRequirementDoc: (docId: string | null) => void;
  openRequirementModal: (mode: 'create' | 'change', docId?: string) => void;
  closeRequirementModal: () => void;
  organizeRequirementWithCli: (params: Omit<OrganizeRequirementInput, 'repositoryId' | 'sessionId'>) => Promise<RequirementDocDetail | null>;
  syncRequirementChangeWithCli: (params: Omit<SyncRequirementChangeInput, 'sessionId'>) => Promise<RequirementDocDetail | null>;
  bindRequirementDocToSession: (docId: string | null, applyRecommendedBlocks?: boolean) => Promise<void>;
  syncRequirementDocToRepoFile: (params: { docId: string; repoRelPath?: string; disableAutoSync?: boolean }) => Promise<void>;
  pushRequirementChangesToRework: (docId: string, version?: number) => Promise<void>;
  deleteRequirementDoc: (docId: string) => Promise<void>;
  showToast: (kind: ToastNotice['kind'], message: string) => void;
  clearError: () => void;
}

let toastSeq = 1;

function applyLoadedOverview(
  prev: ReviewStoreState,
  nextOverview: ReviewOverviewPayload,
  respectRecommendedView: boolean,
): Partial<ReviewStoreState> {
  const nextView: ActiveNavView = respectRecommendedView
    ? prev.alwaysStartOnBlueprint
      ? 'blueprint'
      : nextOverview.recommendedView
    : prev.activeView;

  // 若先前选中的文件仍存在于当前文件集则保持选中，否则选第一条高优先文件
  const stillHasFile =
    prev.selectedFilePath &&
    nextOverview.filesMeta.some((f) => f.path === prev.selectedFilePath);

  const prioritizedFile =
    nextOverview.filesMeta.find((f) => f.isProtectedTouch || f.isOutOfScope) ??
    nextOverview.filesMeta.find((f) => f.decisionStatus === 'unreviewed') ??
    nextOverview.filesMeta[0];

  const nextSelectedFile = stillHasFile ? prev.selectedFilePath : (prioritizedFile?.path ?? null);

  const repoChanged = prev.overview?.repository.id !== nextOverview.repository.id;

  return {
    overview: nextOverview,
    activeView: nextView,
    selectedFilePath: nextSelectedFile,
    diffDetail: null,
    ...(repoChanged ? { requirementDocs: [], selectedRequirementDocId: null } : {}),
    loading: false,
    busyMessage: null,
    error: null,
  };
}

export const useReviewStore = create<ReviewStoreState>((set, get) => ({
  workspaces: [],
  overview: null,
  activeView: 'blueprint',
  alwaysStartOnBlueprint: false,
  selectedBlockId: null,
  workbenchBlockFilter: null,
  workbenchOnlyUnreviewed: false,
  workbenchLeftTab: 'files',
  selectedFilePath: null,
  focusedLineNumber: null,
  diffLayout: 'unified',
  diffDetail: null,
  diffLoading: false,
  reworkDrawerOpen: false,
  baselineModalOpen: false,
  baselineModalTab: 's0',
  semanticModalOpen: false,
  scopeDrawerOpen: false,
  multiRepoPicker: null,
  companionOverview: null,
  recentCommits: [],
  recentCommitsLoading: false,
  lastFixResult: null,
  evidenceDrawer: null,
  requirementDocs: [],
  requirementDocsLoading: false,
  selectedRequirementDocId: null,
  requirementModal: null,
  loading: false,
  busyMessage: null,
  error: null,
  toast: null,

  showToast: (kind, message) => {
    const id = toastSeq++;
    set({ toast: { id, kind, message } });
    setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 3400);
  },

  clearError: () => set({ error: null }),

  initApp: async () => {
    set({ loading: true, busyMessage: '正在加载本地工作空间...' });
    try {
      const bridge = getDesktopBridge();
      const workspaces = await bridge.listWorkspaces();
      set({ workspaces });

      // 自动恢复最近一次任务会话，减少高频切换摩擦（P1-02）
      const latest = workspaces.find((w) => w.latestSessionId);
      if (latest?.latestSessionId) {
        const overview = await bridge.getReviewOverview({ sessionId: latest.latestSessionId });
        set((s) => applyLoadedOverview(s, overview, true));
        if (get().selectedFilePath) {
          void get().selectFileForDiff(get().selectedFilePath);
        }
      } else {
        set({ loading: false, busyMessage: null });
      }
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  refreshWorkspaces: async () => {
    const workspaces = await getDesktopBridge().listWorkspaces();
    set({ workspaces });
  },

  pickAndOpenRepository: async () => {
    set({ loading: true, busyMessage: '正在只读识别项目类型与 Git 仓库...' });
    try {
      const picked = await getDesktopBridge().pickAndOpenRepository();
      if (!picked) {
        set({ loading: false, busyMessage: null });
        return;
      }
      if (picked.kind === 'multi_repo') {
        set({
          loading: false,
          busyMessage: null,
          multiRepoPicker: { parentPath: picked.parentPath, repos: picked.repos },
        });
        return;
      }
      const overview = picked.overview;
      set((s) => ({
        ...applyLoadedOverview(s, overview, true),
        multiRepoPicker: null,
        companionOverview: null,
        selectedBlockId: null,
        workbenchBlockFilter: null,
      }));
      await get().refreshWorkspaces();
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
      const stack = overview.session.policySnapshot.config.projectStackLabel ?? overview.repository.name;
      get().showToast('success', `已打开 ${overview.repository.name}（识别为：${stack}）`);
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  openExistingRepository: async (repoPath) => {
    set({ loading: true, busyMessage: '正在切换工作空间...' });
    try {
      const overview = await getDesktopBridge().openRepositoryByPath(repoPath);
      set((s) => ({
        ...applyLoadedOverview(s, overview, true),
        selectedBlockId: null,
        workbenchBlockFilter: null,
        companionOverview:
          s.companionOverview?.repository.rootPath === overview.repository.rootPath
            ? null
            : s.companionOverview,
      }));
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  closeMultiRepoPicker: () => set({ multiRepoPicker: null }),

  openFromMultiRepoPicker: async (primaryPath, companionPath) => {
    set({ loading: true, busyMessage: '正在加载所选仓库与区片结构...' });
    try {
      const bridge = getDesktopBridge();
      const overview = await bridge.openRepositoryByPath(primaryPath);
      let companion: CompanionRepoOverview | null = null;
      if (companionPath && companionPath !== primaryPath) {
        companion = await bridge.getCompanionOverview(companionPath);
      }
      set((s) => ({
        ...applyLoadedOverview(s, overview, true),
        activeView: 'blueprint',
        multiRepoPicker: null,
        companionOverview: companion,
        selectedBlockId: null,
        workbenchBlockFilter: null,
      }));
      await get().refreshWorkspaces();
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
      get().showToast(
        'success',
        companion
          ? `已开启双仓联审：${overview.repository.name} ↔ ${companion.repository.name}`
          : `已打开仓库 ${overview.repository.name}`,
      );
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  pickCompanionRepository: async () => {
    const current = get().overview;
    set({ loading: true, busyMessage: '正在关联对端仓库...' });
    try {
      const companion = await getDesktopBridge().pickCompanionRepository();
      if (!companion) {
        set({ loading: false, busyMessage: null });
        return;
      }
      if (current && companion.repository.rootPath === current.repository.rootPath) {
        set({ loading: false, busyMessage: null });
        get().showToast('error', '请选择与当前仓库不同的对端仓库');
        return;
      }
      set({
        companionOverview: companion,
        activeView: 'blueprint',
        loading: false,
        busyMessage: null,
      });
      await get().refreshWorkspaces();
      get().showToast('success', `已关联对照仓：${companion.repository.name}（${companion.projectStackLabel}）`);
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  clearCompanionRepository: () => {
    set({ companionOverview: null });
    get().showToast('info', '已解除双仓关联，切回单仓视图');
  },

  swapWithCompanionRepository: async () => {
    const current = get().overview;
    const companion = get().companionOverview;
    if (!current || !companion) return;
    await get().openFromMultiRepoPicker(companion.repository.rootPath, current.repository.rootPath);
  },

  switchProjectRole: async (role, stackLabel) => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: '正在按所选项目类型重新归类模块...' });
    try {
      const next = await getDesktopBridge().switchProjectRole({
        sessionId: ov.session.id,
        role,
        stackLabel,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedBlockId: null,
        workbenchBlockFilter: null,
      }));
      const fallbackLabels: Record<ProjectRole, string> = {
        client: '客户端 / 前端项目',
        server: '服务端 / 后端项目',
        fullstack: '全栈同仓',
      };
      get().showToast('success', `已切换为「${stackLabel ?? fallbackLabels[role]}」并重新归类模块`);
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  loadDemoWorkspace: async () => {
    set({ loading: true, busyMessage: '正在本地创建真实 Git 全栈演示仓库（含 S0 既有修改与 S1 AI 改动）...' });
    try {
      const overview = await getDesktopBridge().loadDemoWorkspace();
      set((s) => ({
        ...applyLoadedOverview(s, overview, true),
        activeView: 'blueprint',
        selectedBlockId: 'be-payment',
        workbenchBlockFilter: null,
      }));
      await get().refreshWorkspaces();
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
      get().showToast('success', '真实 Git 全栈演示仓库已就绪（含 S0 既有修改隔离与支付禁区越界示例）');
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  simulateDemoAiFix: async () => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: '正在模拟 AI 按返工指令修复并捕获 S2 增量复审快照...' });
    try {
      const next = await getDesktopBridge().simulateDemoAiFix(ov.session.id);
      set((s) => applyLoadedOverview(s, next, false));
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
      get().showToast('success', '已捕获 S2 复审快照：当前显示 S1→S2 本轮返工增量');
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  switchRoundOrCompare: async ({ roundId, compareMode }) => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: '正在计算快照差异...' });
    try {
      const next = await getDesktopBridge().getReviewOverview({
        sessionId: ov.session.id,
        roundId: roundId ?? ov.activeRound.id,
        compareMode: compareMode ?? ov.compareMode,
      });
      set((s) => applyLoadedOverview(s, next, false));
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  captureBaselineAndStartSession: async ({ title, requirementSummary, allowedBlockIds }) => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: '正在拍摄零污染 S0 任务基线快照...' });
    try {
      const next = await getDesktopBridge().captureBaselineAndStartSession({
        repositoryId: ov.repository.id,
        title,
        requirementSummary,
        allowedBlockIds,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        baselineModalOpen: false,
        selectedBlockId: null,
        workbenchBlockFilter: null,
      }));
      await get().refreshWorkspaces();
      get().showToast('success', '已建立 S0 任务基线！AI 改码完成后点击顶部「捕获下一轮」即可精准对比增量');
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  loadRecentCommits: async (limit = 30) => {
    const ov = get().overview;
    if (!ov) return;
    set({ recentCommitsLoading: true });
    try {
      const commits = await getDesktopBridge().listRecentCommits({
        repositoryId: ov.repository.id,
        limit,
      });
      set({ recentCommits: commits, recentCommitsLoading: false });
    } catch (err) {
      set({
        recentCommits: [],
        recentCommitsLoading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  startCommitReviewSession: async ({
    fromRef,
    toRef,
    includeFromCommit,
    title,
    requirementSummary,
    allowedBlockIds,
  }) => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: `正在只读解析 Commit (${toRef}) 与影响面...` });
    try {
      const next = await getDesktopBridge().startCommitReviewSession({
        repositoryId: ov.repository.id,
        fromRef,
        toRef,
        includeFromCommit,
        title,
        requirementSummary,
        allowedBlockIds,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, true),
        baselineModalOpen: false,
        lastFixResult: null,
        selectedBlockId: null,
        workbenchBlockFilter: null,
      }));
      await get().refreshWorkspaces();
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
      get().showToast(
        'success',
        `已加载 Commit 审查（${next.fromSnapshotLabel} → ${next.toSnapshotLabel}，共 ${next.filesMeta.length} 个变更文件）`,
      );
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  reviewLatestCommit: async () => {
    await get().startCommitReviewSession({ toRef: 'HEAD' });
  },

  captureNextRound: async () => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: '正在捕获新轮次零污染 CAS 快照...' });
    try {
      const next = await getDesktopBridge().captureNextRound(ov.session.id);
      set((s) => applyLoadedOverview(s, next, false));
      if (get().selectedFilePath) {
        void get().selectFileForDiff(get().selectedFilePath);
      }
      get().showToast(
        'success',
        `已捕获第 ${next.activeRound.roundNumber} 轮快照（对比：${next.fromSnapshotLabel} → ${next.toSnapshotLabel}）`,
      );
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  updateTaskScope: async (allowedBlockIds, requirementSummary) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().updateTaskScope({
        sessionId: ov.session.id,
        allowedBlockIds,
        requirementSummary,
      });
      set((s) => applyLoadedOverview(s, next, false));
      get().showToast('success', '任务范围与需求基线已更新（仅存于本地 SQLite，不污染仓库）');
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  saveFileDecision: async (filePath, status, note) => {
    const ov = get().overview;
    if (!ov) return;
    const file = ov.filesMeta.find((f) => f.path === filePath);
    if (!file) return;
    try {
      const next = await getDesktopBridge().saveFileDecision({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        targetId: ov.target.id,
        filePath,
        status,
        note,
        contentFingerprint: file.contentFingerprint,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedFilePath: filePath,
        diffDetail: s.diffDetail,
      }));
      const labels: Record<DecisionStatus, string> = {
        accepted: '已标记认可',
        dismissed: '已标记忽略',
        risk_accepted: '已接受风险',
        rework_requested: '已加入返工清单',
        unreviewed: '已重置待审',
      };
      get().showToast('info', `${filePath}：${labels[status]}`);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  saveBlockDecision: async (blockId, status, note) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().saveBlockDecision({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        targetId: ov.target.id,
        blockId,
        status,
        note,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedFilePath: s.selectedFilePath,
        diffDetail: s.diffDetail,
      }));
      const blk = ov.blocksState.find((b) => b.blockId === blockId);
      get().showToast(
        'success',
        `${blk?.blockName ?? blockId}：已整块${status === 'accepted' ? '认可放行' : '标记忽略'}`,
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  updateFindingStatus: async (finding, status, note) => {
    const ov = get().overview;
    if (!ov || !finding.anchor) return;
    try {
      const next = await getDesktopBridge().updateFindingStatus({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        anchorKey: finding.anchor.anchorKey,
        ruleId: finding.anchor.ruleId,
        targetId: finding.anchor.targetId,
        filePath: finding.anchor.filePath,
        symbolPath: finding.anchor.symbolPath,
        normalizedSnippetHash: finding.anchor.normalizedSnippetHash,
        contextHash: finding.anchor.contextHash,
        lineNumber: finding.anchor.lineNumber,
        status,
        note: note ?? finding.humanNote ?? '',
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedFilePath: s.selectedFilePath,
        diffDetail: s.diffDetail,
      }));
      get().showToast('info', `风险切片已更新状态：${status}`);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  addReworkItem: async ({ blockId, filePath, lineRange, reasonCategory, instruction }) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().addReworkItem({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        targetId: ov.target.id,
        blockId,
        filePath,
        lineRange,
        reasonCategory,
        instruction,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        diffDetail: s.diffDetail,
      }));
      get().showToast(
        'success',
        `已加入修改池（当前共 ${next.stats.reworkOpenCount} 项），可继续审阅后一起提交修改`,
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  removeReworkItem: async (reworkItemId) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().removeReworkItem({
        sessionId: ov.session.id,
        reworkItemId,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        diffDetail: s.diffDetail,
      }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  updateHumanVerdict: async (verdict) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().updateHumanVerdict({
        sessionId: ov.session.id,
        verdict,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        diffDetail: s.diffDetail,
      }));
      get().showToast('success', '已更新人工最终审查决定');
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  saveZoneConfig: async (config, exportToRepo) => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: '正在更新两级区片规则并重新映射...' });
    try {
      const next = await getDesktopBridge().saveLocalZoneConfig({
        sessionId: ov.session.id,
        config,
        exportToRepo,
      });
      set((s) => applyLoadedOverview(s, next, false));
      get().showToast(
        'success',
        exportToRepo
          ? '区片配置已保存并导出到 .ai-review/zones.json'
          : '区片配置已保存到应用本地（目标仓库 0 写入）',
      );
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  setActiveView: (view) => {
    set({ activeView: view });
    if (view === 'workbench' && get().selectedFilePath && !get().diffDetail) {
      void get().selectFileForDiff(get().selectedFilePath);
    }
  },

  setAlwaysStartOnBlueprint: (val) => set({ alwaysStartOnBlueprint: val }),

  selectBlockInBlueprint: (blockId) => set({ selectedBlockId: blockId }),

  drillDownToBlockInWorkbench: (blockId, preferredFilePath, lineNumber) => {
    const ov = get().overview;
    let targetFile = preferredFilePath ?? null;
    if (!targetFile && ov) {
      const matched = ov.filesMeta.find((f) =>
        blockId === '__unmapped__'
          ? f.isUnmapped
          : blockId
            ? f.blockId === blockId
            : true,
      );
      targetFile = matched?.path ?? null;
    }
    set({
      activeView: 'workbench',
      selectedBlockId: blockId,
      workbenchBlockFilter: blockId,
      selectedFilePath: targetFile,
      focusedLineNumber: lineNumber ?? null,
      diffDetail: null,
    });
    if (targetFile) {
      void get().selectFileForDiff(targetFile, lineNumber ?? null);
    }
  },

  setWorkbenchBlockFilter: (blockId) => {
    const ov = get().overview;
    set({ workbenchBlockFilter: blockId });
    if (!ov) return;
    const currentStillVisible = ov.filesMeta.some(
      (f) =>
        f.path === get().selectedFilePath &&
        (blockId === null
          ? true
          : blockId === '__unmapped__'
            ? f.isUnmapped
            : f.blockId === blockId),
    );
    if (!currentStillVisible) {
      const first = ov.filesMeta.find((f) =>
        blockId === null
          ? true
          : blockId === '__unmapped__'
            ? f.isUnmapped
            : f.blockId === blockId,
      );
      void get().selectFileForDiff(first?.path ?? null);
    }
  },

  setWorkbenchOnlyUnreviewed: (val) => set({ workbenchOnlyUnreviewed: val }),
  setWorkbenchLeftTab: (tab) => set({ workbenchLeftTab: tab }),

  selectFileForDiff: async (filePath, lineNumber) => {
    set({
      selectedFilePath: filePath,
      focusedLineNumber: lineNumber ?? null,
      diffDetail: null,
    });
    const ov = get().overview;
    if (!filePath || !ov) return;
    set({ diffLoading: true });
    try {
      const detail = await getDesktopBridge().getFileDiffDetail({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        compareMode: ov.compareMode,
        targetId: ov.target.id,
        filePath,
      });
      // 防止快速切换时旧请求回写覆盖新选中文件
      if (get().selectedFilePath === filePath) {
        set({ diffDetail: detail, diffLoading: false });
      }
    } catch (err) {
      if (get().selectedFilePath === filePath) {
        set({
          diffLoading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  },

  setDiffLayout: (mode) => set({ diffLayout: mode }),
  setReworkDrawerOpen: (open) => set({ reworkDrawerOpen: open }),
  setBaselineModalOpen: (open) => set({ baselineModalOpen: open }),
  openBaselineModal: (tab = 's0') => {
    set({ baselineModalOpen: true, baselineModalTab: tab });
    if (tab === 'commit') {
      void get().loadRecentCommits(30);
    }
  },
  setSemanticModalOpen: (open) => set({ semanticModalOpen: open }),
  setScopeDrawerOpen: (open) => set({ scopeDrawerOpen: open }),
  setLastFixResult: (result) => set({ lastFixResult: result }),
  openEvidenceDrawer: (params) => set({ evidenceDrawer: params }),
  closeEvidenceDrawer: () => set({ evidenceDrawer: null }),
  applyLoadedOverviewExternally: (next) =>
    set((s) => ({
      ...applyLoadedOverview(s, next, false),
      selectedFilePath: s.selectedFilePath,
      diffDetail: s.diffDetail,
    })),
  updateDecisionChoice: async ({ reportId, decisionId, decision, overrideNote, addToFixPool }) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().updateDecisionChoice({
        sessionId: ov.session.id,
        reportId,
        decisionId,
        decision,
        overrideNote,
        addToFixPool,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedFilePath: s.selectedFilePath,
        diffDetail: s.diffDetail,
      }));
      get().showToast(
        'success',
        decision === 'approved'
          ? '已拍板同意该 AI 方案'
          : '已要求调整该方案并自动加入修改池',
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },
  approveAllFilesInRound: async (note) => {
    const ov = get().overview;
    if (!ov) return;
    set({ loading: true, busyMessage: '正在整批放行本轮全部改动...' });
    try {
      const next = await getDesktopBridge().approveAllFilesInRound({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        note,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedFilePath: s.selectedFilePath,
        diffDetail: s.diffDetail,
      }));
      get().showToast('success', `已整批放行本轮全部 ${next.stats.totalFiles} 个文件，任务结论已标记通过`);
    } catch (err) {
      set({
        loading: false,
        busyMessage: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
  updateAssumptionDecision: async ({ reportId, assumptionId, decision, addToReworkIfRejected }) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().updateAssumptionDecision({
        sessionId: ov.session.id,
        reportId,
        assumptionId,
        decision,
        addToReworkIfRejected,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedFilePath: s.selectedFilePath,
        diffDetail: s.diffDetail,
      }));
      get().showToast(
        'info',
        decision === 'rejected'
          ? '已驳回该 AI 假设并同步更新返工清单'
          : '已更新 AI 假设确认状态',
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  loadRequirementDocs: async (repositoryId) => {
    const repoId = repositoryId ?? get().overview?.repository.id;
    if (!repoId) return;
    set({ requirementDocsLoading: true });
    try {
      const docs = await getDesktopBridge().listRequirementDocs({ repositoryId: repoId });
      const prevSelected = get().selectedRequirementDocId;
      const boundId = get().overview?.activeRequirement?.docId ?? null;
      const nextSelected =
        (prevSelected && docs.some((d) => d.doc.id === prevSelected) ? prevSelected : null) ??
        (boundId && docs.some((d) => d.doc.id === boundId) ? boundId : null) ??
        docs[0]?.doc.id ??
        null;
      set({
        requirementDocs: docs,
        selectedRequirementDocId: nextSelected,
        requirementDocsLoading: false,
      });
    } catch (err) {
      set({
        requirementDocsLoading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  selectRequirementDoc: (docId) => set({ selectedRequirementDocId: docId }),
  openRequirementModal: (mode, docId) => set({ requirementModal: { mode, docId } }),
  closeRequirementModal: () => set({ requirementModal: null }),

  organizeRequirementWithCli: async (params) => {
    const ov = get().overview;
    if (!ov) return null;
    try {
      const res = await getDesktopBridge().organizeRequirementWithCli({
        ...params,
        repositoryId: ov.repository.id,
        sessionId: ov.session.id,
      });
      if (res.overview) {
        set((s) => ({
          ...applyLoadedOverview(s, res.overview!, false),
          selectedFilePath: s.selectedFilePath,
          diffDetail: s.diffDetail,
        }));
      }
      await get().loadRequirementDocs(ov.repository.id);
      set({ selectedRequirementDocId: res.detail.doc.id, requirementModal: null });
      get().showToast(
        'success',
        `已通过 CLI 整理并留档《${res.detail.doc.title}》(v${res.detail.doc.currentVersion})`,
      );
      return res.detail;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  syncRequirementChangeWithCli: async (params) => {
    const ov = get().overview;
    try {
      const res = await getDesktopBridge().syncRequirementChangeWithCli({
        ...params,
        sessionId: ov?.session.id,
      });
      if (res.overview) {
        set((s) => ({
          ...applyLoadedOverview(s, res.overview!, false),
          selectedFilePath: s.selectedFilePath,
          diffDetail: s.diffDetail,
        }));
      }
      if (ov) {
        await get().loadRequirementDocs(ov.repository.id);
      }
      set({ selectedRequirementDocId: res.detail.doc.id, requirementModal: null });
      const extraHint =
        res.addedReworkCount > 0 ? `，已同步推入 ${res.addedReworkCount} 条到修改池` : '';
      get().showToast(
        'success',
        `已同步需求变更至 v${res.detail.doc.currentVersion} 并完成留档${extraHint}`,
      );
      return res.detail;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  bindRequirementDocToSession: async (docId, applyRecommendedBlocks) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const next = await getDesktopBridge().bindRequirementDocToSession({
        sessionId: ov.session.id,
        docId,
        applyRecommendedBlocks,
      });
      set((s) => ({
        ...applyLoadedOverview(s, next, false),
        selectedFilePath: s.selectedFilePath,
        diffDetail: s.diffDetail,
      }));
      get().showToast(
        'success',
        docId ? '已将该需求留档绑定为当前审查会话基准' : '已解除当前会话的需求绑定',
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  syncRequirementDocToRepoFile: async (params) => {
    const ov = get().overview;
    try {
      const updated = await getDesktopBridge().syncRequirementDocToRepoFile(params);
      if (ov) {
        await get().loadRequirementDocs(ov.repository.id);
        const refreshed = await getDesktopBridge().getReviewOverview({ sessionId: ov.session.id });
        set((s) => ({
          ...applyLoadedOverview(s, refreshed, false),
          selectedFilePath: s.selectedFilePath,
          diffDetail: s.diffDetail,
        }));
      }
      get().showToast(
        'success',
        updated.doc.repoArchiveRelPath
          ? `已同步留档到仓库：${updated.doc.repoArchiveRelPath}`
          : '已关闭仓库自动同步（本地私有留档继续保留）',
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  pushRequirementChangesToRework: async (docId, version) => {
    const ov = get().overview;
    if (!ov) return;
    try {
      const res = await getDesktopBridge().pushRequirementChangesToRework({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        docId,
        version,
      });
      set((s) => ({
        ...applyLoadedOverview(s, res.overview, false),
        selectedFilePath: s.selectedFilePath,
        diffDetail: s.diffDetail,
      }));
      get().showToast(
        'success',
        res.addedCount > 0
          ? `已将 ${res.addedCount} 条需求变更推入修改池，可立即交给 AI 同步代码`
          : '当前版本暂无可推送的增量变更条目',
      );
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  deleteRequirementDoc: async (docId) => {
    const ov = get().overview;
    try {
      if (ov?.activeRequirement?.docId === docId) {
        await get().bindRequirementDocToSession(null);
      }
      await getDesktopBridge().deleteRequirementDoc({ docId });
      if (ov) {
        await get().loadRequirementDocs(ov.repository.id);
      }
      get().showToast('info', '已删除该需求档案');
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },
}));
