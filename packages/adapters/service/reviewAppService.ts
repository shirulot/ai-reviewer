/**
 * 核心审查业务编排服务（零 Electron UI 依赖，可直接在 Vitest 全链路回归测试）
 * 串联 SafeGitAdapter、SnapshotService、ReviewDatabaseClient、ZoneMatcher 与差量复审匹配。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AIAssumptionItem,
  AIDecisionItem,
  AnalysisProvenance,
  BuildReportHandoffInput,
  CompanionRepoOverview,
  CompareMode,
  CoverageSummary,
  DecisionStatus,
  DiscoveredChildRepo,
  EngineRecommendation,
  ExecuteLocalCliBatchFixInput,
  ExecuteLocalCliFixInput,
  ExecuteLocalCliFixResult,
  ExecuteReportHandoffCliInput,
  ExecuteReportHandoffResult,
  FileDiffDetail,
  FileDiffMeta,
  FindingLifecycleStatus,
  GitCommitSummary,
  HumanVerdict,
  LLMProviderConfig,
  LlmSendPreview,
  LocalCliSendPreview,
  LocalCliToolId,
  LocalCliToolStatus,
  OrganizeRequirementInput,
  PolicySnapshot,
  ProjectRole,
  Repository,
  RequirementDocDetail,
  ReviewDecision,
  ReviewFinding,
  ReviewOverviewPayload,
  ReviewRound,
  ReviewSession,
  ReworkItem,
  SessionTarget,
  StorageStats,
  StoredFindingState,
  StoredSemanticReport,
  SyncRequirementChangeInput,
  TargetSnapshot,
  Workspace,
  ZoneConfigV1,
} from '@core/domain/types';
import {
  ADVERSARIAL_BLUE_SYSTEM_PROMPT,
  buildBudgetedSemanticPrompt,
  buildLlmSendPreview,
  type BuiltPromptBundle,
} from '@core/llm/contextBudgeter';
import { reconcileFindingsAcrossRounds } from '@core/matching/findingMatcher';
import { resolveDecisionAcrossRounds } from '@core/matching/roundMatcher';
import {
  buildVerifiedSemanticFindings,
  evaluateProvenanceFreshness,
  parseAndValidateSemanticJson,
} from '@core/merger/semanticMerger';
import { buildStructuredReworkPrompt } from '@core/prompt/reworkPromptBuilder';
import {
  buildReportHandoffMarkdown,
  parseReportHandoffTriageReply,
} from '@core/prompt/reportHandoffBuilder';
import { formatRequirementForReviewContext } from '@core/requirements/requirementPromptBuilder';
import { buildStableAnchor } from '@core/scanner/staticRiskScanner';
import { ZoneConfigV1Schema } from '@core/schema/validation';
import { classifyFileReviewTriage } from '@core/zones/reviewTriage';
import {
  detectProjectProfile,
  inferZoneConfigFromPaths,
  repairCorruptedInfraBuildGlobs,
} from '@core/zones/templates';
import { resolveRecommendedEntryView, ZoneMatcher } from '@core/zones/zoneMatcher';
import {
  createTestMemoryCryptoBackend,
  ProviderCredentialStore,
  type SecretCryptoBackend,
} from '@adapters/llm/credentialStore';
import {
  detectInstalledCliTools,
  executeLocalCliReadOnlyText,
  executeLocalCliStructuredReview,
  executeLocalCliWorkspaceFix,
  getLocalCliToolSpec,
  type LocalCliExecutorLike,
} from '@adapters/llm/localCliAdapters';
import {
  executeStructuredLlmReview,
  LlmAdapterRegistry,
  type FetchLike,
} from '@adapters/llm/providerAdapters';
import { isDependencyAnalyzableFile } from '@adapters/parsers/multiLangDependencyParser';
import { AnalysisWorkerClient } from '@worker/analysisWorkerClient';
import {
  applyDemoAiReworkFix,
  createDemoZoneConfig,
  DEMO_ALLOWED_BLOCKS,
  DEMO_REQUIREMENT_SUMMARY,
  prepareRealDemoGitRepo,
} from '../demo/demoRepoFactory';
import { SafeGitAdapter } from '../git/safeGit';
import { RequirementArchiveStore } from '../requirements/requirementArchiveStore';
import { RequirementWorkflowService } from '../requirements/requirementWorkflowService';
import {
  PrivateCasStore,
  sha256Text,
  SnapshotService,
} from '../snapshot/casSnapshotStore';
import { ReviewDatabaseClient } from '../storage/dbWorkerClient';

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

/** 判断路径是否属于测试目录或测试文件（用于依赖采样排序时略降权） */
function isTestCandidatePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  return (
    /(^|\/)(test|tests|androidtest|unittest|__tests__|spec|specs)\//.test(lower) ||
    /\.(test|spec)\.[^./]+$/.test(lower) ||
    /(?:^|\/)test_[^/]+\.py$/.test(lower) ||
    /(?:Test|Tests|Spec|Specs|_test|_spec)\.[^./]+$/.test(normalized)
  );
}

/** 提取路径的模块顶层目录、二级目录、所在包目录与父级目录，用于依赖采样相关性打分 */
function splitDirContext(rawPath: string): {
  topDir: string;
  twoLevelDir: string;
  dir: string;
  parentDir: string;
} {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = normalized.split('/');
  const topDir = parts.length > 1 ? parts[0] : '';
  const twoLevelDir = parts.length > 2 ? `${parts[0]}/${parts[1]}` : topDir;
  const lastSlash = normalized.lastIndexOf('/');
  const dir = lastSlash > 0 ? normalized.slice(0, lastSlash) : '';
  const parentSlash = dir.lastIndexOf('/');
  const parentDir = parentSlash > 0 ? dir.slice(0, parentSlash) : '';
  return { topDir, twoLevelDir, dir, parentDir };
}

/**
 * 当可分析依赖文件数超过采样上限时，按“与变更文件共享同包/邻近目录/顶层模块目录”优先排序并截取，
 * 同时对测试文件略降权，确保大型工程中直接调用方与被调用方高概率进入依赖索引。
 */
function prioritizeDependencyCandidates(
  candidates: string[],
  changedPaths: string[],
  maxSample: number,
): string[] {
  if (candidates.length <= maxSample) {
    return candidates;
  }

  const changedTopDirs = new Set<string>();
  const changedTwoLevelDirs = new Set<string>();
  const changedDirs = new Set<string>();
  const changedParentDirs = new Set<string>();

  for (const cp of changedPaths) {
    const ctx = splitDirContext(cp);
    if (ctx.topDir) changedTopDirs.add(ctx.topDir);
    if (ctx.twoLevelDir) changedTwoLevelDirs.add(ctx.twoLevelDir);
    if (ctx.dir) changedDirs.add(ctx.dir);
    if (ctx.parentDir) changedParentDirs.add(ctx.parentDir);
  }

  const scorePath = (filePath: string): number => {
    const ctx = splitDirContext(filePath);
    let score = 0;

    // 1. 同包 / 同目录优先
    if (ctx.dir && changedDirs.has(ctx.dir)) {
      score += 100;
    } else if (
      // 2. 邻近目录 / 相邻子包（同父目录或直接父子目录）
      (ctx.parentDir && (changedParentDirs.has(ctx.parentDir) || changedDirs.has(ctx.parentDir))) ||
      (ctx.dir && changedParentDirs.has(ctx.dir))
    ) {
      score += 65;
    }

    // 3. 共享顶层模块目录（如 Android 的 app/、common_ui/）与二级子目录
    if (ctx.topDir && changedTopDirs.has(ctx.topDir)) {
      score += 40;
    }
    if (ctx.twoLevelDir && ctx.twoLevelDir !== ctx.topDir && changedTwoLevelDirs.has(ctx.twoLevelDir)) {
      score += 15;
    }

    // 4. 测试文件略降权，优先保留生产源码调用关系
    if (isTestCandidatePath(filePath)) {
      score -= 25;
    }

    return score;
  };

  return candidates
    .map((filePath, index) => ({ filePath, score: scorePath(filePath), index }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
    .slice(0, maxSample)
    .map((item) => item.filePath);
}

export class ReviewAppService {
  private readonly git: SafeGitAdapter;
  private readonly cas: PrivateCasStore;
  private readonly snapshotService: SnapshotService;
  private readonly db: ReviewDatabaseClient;
  private readonly analysisWorker: AnalysisWorkerClient;
  private readonly credentialStore: ProviderCredentialStore;
  private readonly llmRegistry: LlmAdapterRegistry;
  private readonly localCliExecutor?: LocalCliExecutorLike;
  private readonly requirementArchiveStore: RequirementArchiveStore;
  private readonly requirementWorkflow: RequirementWorkflowService;
  private readonly demoRepoDir: string;
  /** 内存缓存最近一次快照比较的按需详情解析器，避免重复计算全量文件 */
  private readonly detailResolvers = new Map<string, (filePath: string) => Promise<FileDiffDetail>>();
  /** 发送前预览缓存：强制要求先预览确认 previewId 才能触发真实外发请求（0 未授权外发） */
  private readonly pendingLlmPreviews = new Map<
    string,
    {
      sessionId: string;
      roundId: string;
      providerId: string;
      preview: LlmSendPreview;
      bundle: BuiltPromptBundle;
    }
  >();
  /** 本机官方 CLI 发送前预览缓存（同样执行强制脱敏与确认关口） */
  private readonly pendingCliPreviews = new Map<
    string,
    {
      sessionId: string;
      roundId: string;
      toolId: LocalCliToolId;
      preview: LocalCliSendPreview;
      bundle: BuiltPromptBundle;
    }
  >();
  /** 支持运行中随时取消直连 LLM 或本机 CLI 请求 */
  private readonly activeLlmAbortControllers = new Map<string, AbortController>();

  constructor(params: {
    userDataDir: string;
    workerScriptPath?: string;
    analysisWorkerScriptPath?: string;
    cryptoBackend?: SecretCryptoBackend;
    fetchImpl?: FetchLike;
    localCliExecutor?: LocalCliExecutorLike;
  }) {
    this.git = new SafeGitAdapter();
    this.cas = new PrivateCasStore(path.join(params.userDataDir, 'snapshots', 'objects'));
    this.snapshotService = new SnapshotService({ git: this.git, cas: this.cas });
    this.db = new ReviewDatabaseClient({
      dbPath: path.join(params.userDataDir, 'review.sqlite'),
      workerScriptPath: params.workerScriptPath,
    });
    this.analysisWorker = new AnalysisWorkerClient(params.analysisWorkerScriptPath);
    this.credentialStore = new ProviderCredentialStore(
      path.join(params.userDataDir, 'credentials'),
      params.cryptoBackend ?? createTestMemoryCryptoBackend(),
    );
    this.llmRegistry = new LlmAdapterRegistry(params.fetchImpl);
    this.localCliExecutor = params.localCliExecutor;
    this.requirementArchiveStore = new RequirementArchiveStore(params.userDataDir);
    this.requirementWorkflow = new RequirementWorkflowService({
      db: this.db,
      archiveStore: this.requirementArchiveStore,
      resolveCliExtraEnv: async (toolId) => {
        if (toolId === 'dsh' && !process.env.DEEPSEEK_API_KEY) {
          const saved = await this.credentialStore.resolveOptionalApiKey('deepseek-direct');
          if (saved) return { DEEPSEEK_API_KEY: saved };
        }
        return undefined;
      },
      resolveRepoContext: async (repositoryId) => {
        const repo = await this.db.getRepositoryById(repositoryId);
        if (!repo) throw new Error(`未找到仓库记录：${repositoryId}`);
        const wt = await this.db.getMainWorktreeByRepoId(repo.id);
        const worktreePath = wt?.path ?? repo.rootPath;
        const resolved = await this.resolveEffectiveZoneConfig(repo, worktreePath);
        return { repo, worktreePath, zoneConfig: resolved.config };
      },
      localCliExecutor: this.localCliExecutor,
      activeAbortControllers: this.activeLlmAbortControllers,
    });
    this.demoRepoDir = path.join(params.userDataDir, 'demo-repos', 'shop-fullstack');
  }

  async close(): Promise<void> {
    await Promise.all([this.db.close(), this.analysisWorker.close()]);
  }

  listWorkspaces(): Promise<Array<{ workspace: Workspace; repository: Repository; latestSessionId?: string }>> {
    return this.db.listWorkspaces();
  }

  /**
   * 加载仓库当前有效的两级区片配置：
   * 1. 应用本地已保存配置（零仓库污染）
   * 2. 目标仓库只读 .ai-review/zones.json（经 Zod 校验）
   * 3. 零配置自动推断（基于 git ls-files 目录特征）
   */
  private async resolveEffectiveZoneConfig(
    repo: Repository,
    worktreePath: string,
  ): Promise<{ config: ZoneConfigV1; source: PolicySnapshot['source']; hasRepoConfigFile: boolean }> {
    let repoConfig: ZoneConfigV1 | null = null;
    let hasRepoConfigFile = false;

    const repoConfigPath = path.join(worktreePath, '.ai-review', 'zones.json');
    try {
      const st = await fs.lstat(repoConfigPath);
      if (st.isFile() && st.size <= 512 * 1024) {
        const raw = await fs.readFile(repoConfigPath, 'utf8');
        const parsed = ZoneConfigV1Schema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          repoConfig = parsed.data;
          hasRepoConfigFile = true;
        }
      }
    } catch {
      // 目标仓库无配置属正常冷启动场景
    }

    const localConfig = await this.db.getLocalZoneConfig(repo.id);
    if (localConfig) {
      // 自愈修复历史版本中 infra-build 误吞业务模块目录的受损本地配置
      const fixed = repairCorruptedInfraBuildGlobs(localConfig);
      if (fixed.repaired) {
        await this.db.saveLocalZoneConfig(repo.id, fixed.config);
      }
      return { config: fixed.config, source: 'local_override', hasRepoConfigFile };
    }

    if (repoConfig) {
      return { config: repoConfig, source: 'repo_file', hasRepoConfigFile: true };
    }

    const repoFiles = await this.git.listProjectFiles(worktreePath, 5000);
    const inferred = inferZoneConfigFromPaths(repo.name, repoFiles);
    return { config: inferred, source: 'inferred', hasRepoConfigFile: false };
  }

  private buildPolicySnapshot(config: ZoneConfigV1, source: PolicySnapshot['source']): PolicySnapshot {
    return {
      id: newId('pol'),
      configDigest: sha256Text(JSON.stringify(config)),
      source,
      config,
      frozenAt: new Date().toISOString(),
    };
  }

  /**
   * 检测目录：若是单个 Git 仓库直接返回；若是多仓父目录（如含前端仓与服务端仓），只读发现并识别各子仓角色。
   */
  async inspectDirectoryOrDiscoverRepos(
    dirPath: string,
  ): Promise<
    | { kind: 'single'; rootPath: string }
    | { kind: 'multi'; parentPath: string; repos: DiscoveredChildRepo[] }
  > {
    try {
      const info = await this.git.inspectRepository(dirPath);
      return { kind: 'single', rootPath: info.rootPath };
    } catch {
      // 不是直接的 Git 仓库根目录，尝试扫描 2 层内子仓库
    }

    const childRoots = await this.git.discoverChildGitRepos(dirPath, 2);
    if (childRoots.length === 0) {
      throw new Error('所选目录不是 Git 仓库，且其下 2 层目录中未发现任何 Git 子仓库');
    }
    if (childRoots.length === 1) {
      return { kind: 'single', rootPath: childRoots[0] };
    }

    const repos: DiscoveredChildRepo[] = [];
    for (const root of childRoots) {
      try {
        const info = await this.git.inspectRepository(root);
        const files = await this.git.listProjectFiles(info.rootPath, 1500);
        const profile = detectProjectProfile(files);
        repos.push({
          rootPath: info.rootPath,
          name: path.basename(info.rootPath),
          branchName: info.branchName,
          projectRole: profile.role,
          projectStackLabel: profile.stackLabel,
        });
      } catch {
        // 跳过异常子仓
      }
    }

    if (repos.length === 0) {
      throw new Error('发现的子目录均无法作为有效 Git 仓库读取');
    }
    if (repos.length === 1) {
      return { kind: 'single', rootPath: repos[0].rootPath };
    }
    return { kind: 'multi', parentPath: path.resolve(dirPath), repos };
  }

  /** 一键切换当前仓库的项目角色（客户端/前端 ｜ 服务端/后端 ｜ 全栈同仓），按新角色重新归类区片 */
  async switchProjectRole(params: {
    sessionId: string;
    role: ProjectRole;
    stackLabel?: string;
  }): Promise<ReviewOverviewPayload> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${params.sessionId}`);

    const currentOverview = await this.getReviewOverview({ sessionId: params.sessionId });
    const priorityPaths = currentOverview.filesMeta.map((f) => f.path);
    const repoFiles = await this.git.listProjectFiles(bundle.target.worktreePath, 5000);
    const nextConfig = inferZoneConfigFromPaths(
      bundle.repository.name,
      repoFiles,
      params.role,
      priorityPaths,
      params.stackLabel,
    );
    await this.db.saveLocalZoneConfig(bundle.repository.id, nextConfig);

    const nextPolicy = this.buildPolicySnapshot(nextConfig, 'local_override');
    await this.db.updateSessionPolicySnapshot(params.sessionId, nextPolicy);

    // 清理已不存在于新角色小块集合中的白名单 ID
    const validIds = new Set(nextConfig.blocks.map((b) => b.id));
    const filteredAllowed = bundle.session.taskScope.allowedBlockIds.filter((id) => validIds.has(id));
    if (filteredAllowed.length !== bundle.session.taskScope.allowedBlockIds.length) {
      await this.db.updateTaskScope(params.sessionId, {
        ...bundle.session.taskScope,
        allowedBlockIds: filteredAllowed,
      });
    }

    return this.getReviewOverview({ sessionId: params.sessionId });
  }


  /** 获取双仓联审时关联对端仓库的轻量摘要（复用真实仓库快照与风险统计） */
  async getCompanionOverview(repoPath: string): Promise<CompanionRepoOverview> {
    const ov = await this.openRepository(repoPath);
    const cfg = ov.session.policySnapshot.config;
    const highRiskCount = ov.findings.filter(
      (f) =>
        f.severity === 'high' &&
        f.lifecycleStatus !== 'resolved' &&
        f.lifecycleStatus !== 'dismissed',
    ).length;

    const modifiedBlocks = ov.blocksState
      .filter((b) => b.change === 'modified')
      .map((b) => ({
        blockId: b.blockId,
        blockName: b.blockName,
        changedFiles: b.changedFiles,
        additions: b.additions,
        deletions: b.deletions,
        hasDanger:
          b.violations.protectedTouchCount > 0 ||
          b.violations.scopeViolationCount > 0 ||
          b.violations.dependencyViolationCount > 0,
        sampleFiles: ov.filesMeta
          .filter((f) => f.blockId === b.blockId)
          .slice(0, 3)
          .map((f) => f.path),
      }));

    return {
      repository: ov.repository,
      projectRole: cfg.projectRole ?? 'client',
      projectStackLabel: cfg.projectStackLabel ?? (cfg.projectRole === 'server' ? '服务端项目' : '客户端项目'),
      sessionId: ov.session.id,
      fromSnapshotLabel: ov.fromSnapshotLabel,
      toSnapshotLabel: ov.toSnapshotLabel,
      totalFiles: ov.stats.totalFiles,
      totalAdditions: ov.stats.totalAdditions,
      totalDeletions: ov.stats.totalDeletions,
      highRiskCount,
      modifiedBlocks,
    };
  }

  /** 打开任意本机 Git 仓库（零配置即用，自动恢复最近会话或创建初始会话） */
  async openRepository(repoPath: string): Promise<ReviewOverviewPayload> {
    const info = await this.git.inspectRepository(repoPath);
    const now = new Date().toISOString();
    const repoName = path.basename(info.rootPath);

    const { workspace, repository, worktree } = await this.db.upsertWorkspaceAndRepo({
      workspace: {
        id: newId('ws'),
        name: repoName,
        disableSnapshotPersistence: false,
        createdAt: now,
        updatedAt: now,
      },
      repository: {
        id: newId('repo'),
        workspaceId: '',
        name: repoName,
        rootPath: info.rootPath,
        gitCommonDir: info.gitCommonDir,
        createdAt: now,
      },
      worktree: {
        id: newId('wt'),
        repositoryId: '',
        path: info.rootPath,
        branchName: info.branchName,
        lastHeadOid: info.headOid,
        isMain: info.isMainWorktree,
      },
    });

    // 若已有历史会话直接恢复最近一次，避免重复摩擦
    const all = await this.db.listWorkspaces();
    const matched = all.find((item) => item.repository.id === repository.id);
    if (matched?.latestSessionId) {
      return this.getReviewOverview({ sessionId: matched.latestSessionId });
    }

    // 首次打开：自动创建一个以 HEAD 为基准对照的初始会话（后续可随时点击“建立 S0 基线”开启干净新任务）
    const { config, source } = await this.resolveEffectiveZoneConfig(repository, worktree.path);
    const policySnapshot = this.buildPolicySnapshot(config, source);
    const targetId = newId('tgt');
    const sessionId = newId('ses');
    const persistToDisk = !workspace.disableSnapshotPersistence;

    const currentSnapshot = await this.snapshotService.captureWorktreeSnapshot({
      id: newId('snap'),
      targetId,
      repositoryId: repository.id,
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      label: 'S1 当前工作区',
      persistToDisk,
    });

    const session: ReviewSession = {
      id: sessionId,
      workspaceId: workspace.id,
      title: `${repoName} 工作区审查`,
      taskScope: {
        allowedBlockIds: [],
        requirementSummary: '',
      },
      policySnapshot,
      humanVerdict: 'in_progress',
      createdAt: now,
      updatedAt: now,
    };

    const target: SessionTarget = {
      id: targetId,
      sessionId,
      repositoryId: repository.id,
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      role: 'mutable',
      // 首次直接打开已有脏仓库时，未提前拍 S0，故基线与当前暂同 ID，界面显式按 HEAD->当前展示并提示可建 S0 基线
      baselineSnapshotId: currentSnapshot.id,
      baselineHeadOid: currentSnapshot.headOid,
    };

    const round1: ReviewRound = {
      id: newId('rnd'),
      sessionId,
      roundNumber: 1,
      targetId,
      snapshotId: currentSnapshot.id,
      previousSnapshotId: null,
      baselineDrift: false,
      policyChanged: false,
      createdAt: now,
    };

    await this.db.createSessionWithInitialRound({
      session,
      target,
      baselineSnapshot: currentSnapshot,
      round1Snapshot: currentSnapshot,
      round1,
    });

    return this.getReviewOverview({ sessionId, compareMode: 'head_to_current' });
  }

  /**
   * 显式拍摄当前工作区作为「S0 任务开始基线」并开启全新 ReviewSession。
   * 隔离用户任务前已有的未提交修改，之后 AI 改动完点击“捕获下一轮快照”即可精准比对 S0->S1！
   */
  async captureBaselineAndStartSession(params: {
    repositoryId: string;
    title: string;
    requirementSummary: string;
    allowedBlockIds: string[];
  }): Promise<ReviewOverviewPayload> {
    const repo = await this.db.getRepositoryById(params.repositoryId);
    if (!repo) throw new Error(`未找到仓库: ${params.repositoryId}`);
    const workspace = await this.db.getWorkspaceById(repo.workspaceId);
    if (!workspace) throw new Error(`未找到工作空间: ${repo.workspaceId}`);
    const worktree = await this.db.getMainWorktreeByRepoId(repo.id);
    if (!worktree) throw new Error(`未找到仓库工作目录: ${repo.id}`);

    const { config, source } = await this.resolveEffectiveZoneConfig(repo, worktree.path);
    const policySnapshot = this.buildPolicySnapshot(config, source);
    const now = new Date().toISOString();
    const sessionId = newId('ses');
    const targetId = newId('tgt');
    const persistToDisk = !workspace.disableSnapshotPersistence;

    const baselineS0 = await this.snapshotService.captureWorktreeSnapshot({
      id: newId('snap'),
      targetId,
      repositoryId: repo.id,
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      label: 'S0 任务基线',
      persistToDisk,
    });

    const session: ReviewSession = {
      id: sessionId,
      workspaceId: workspace.id,
      title: params.title.trim() || `${repo.name} 审查任务`,
      taskScope: {
        allowedBlockIds: this.normalizeAllowedBlockIds(
          params.allowedBlockIds,
          policySnapshot.config.blocks.map((b) => b.id),
        ),
        requirementSummary: params.requirementSummary,
      },
      policySnapshot,
      humanVerdict: 'in_progress',
      createdAt: now,
      updatedAt: now,
    };

    const target: SessionTarget = {
      id: targetId,
      sessionId,
      repositoryId: repo.id,
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      role: 'mutable',
      baselineSnapshotId: baselineS0.id,
      baselineHeadOid: baselineS0.headOid,
    };

    const round0: ReviewRound = {
      id: newId('rnd'),
      sessionId,
      roundNumber: 0,
      targetId,
      snapshotId: baselineS0.id,
      previousSnapshotId: null,
      baselineDrift: false,
      policyChanged: false,
      createdAt: now,
    };

    await this.db.createSessionWithInitialRound({
      session,
      target,
      baselineSnapshot: baselineS0,
      round1Snapshot: baselineS0,
      round1: round0,
    });

    return this.getReviewOverview({
      sessionId,
      compareMode: baselineS0.hasPreExistingDirty ? 'pre_existing' : 'round_delta',
    });
  }

  /** 只读列出目标仓库最近 N 条 Commit，供界面快速选择最近一次提交或历史提交范围 */
  async listRecentCommits(params: {
    repositoryId: string;
    limit?: number;
  }): Promise<GitCommitSummary[]> {
    const repo = await this.db.getRepositoryById(params.repositoryId);
    if (!repo) throw new Error(`未找到仓库: ${params.repositoryId}`);
    const worktree = await this.db.getMainWorktreeByRepoId(repo.id);
    if (!worktree) throw new Error(`未找到仓库工作目录: ${repo.id}`);
    return this.git.listRecentCommits(worktree.path, params.limit ?? 20);
  }

  /**
   * 零污染开启「已有 Commit / 提交范围」审查会话（默认审查 toRef 的父提交 -> toRef，支持 Root Commit 与自定义起止范围）。
   * 全程仅通过只读 git cat-file/diff 读取历史对象，绝不切换分支、不 reset、不触碰工作区与暂存区。
   */
  async startCommitReviewSession(params: {
    repositoryId: string;
    fromRef?: string | null;
    toRef: string;
    includeFromCommit?: boolean;
    title?: string;
    requirementSummary?: string;
    allowedBlockIds?: string[];
  }): Promise<ReviewOverviewPayload> {
    const repo = await this.db.getRepositoryById(params.repositoryId);
    if (!repo) throw new Error(`未找到仓库: ${params.repositoryId}`);
    const workspace = await this.db.getWorkspaceById(repo.workspaceId);
    if (!workspace) throw new Error(`未找到工作空间: ${repo.workspaceId}`);
    const worktree = await this.db.getMainWorktreeByRepoId(repo.id);
    if (!worktree) throw new Error(`未找到仓库工作目录: ${repo.id}`);

    const repoInfo = await this.git.inspectRepository(worktree.path);
    const toCommit = await this.git.getCommitSummary(worktree.path, params.toRef);

    let fromOid: string | null = null;
    let fromLabel: string;
    let inclusiveStartShortOid: string | null = null;

    if (typeof params.fromRef === 'string' && params.fromRef.trim().length > 0) {
      const fromCommit = await this.git.getCommitSummary(worktree.path, params.fromRef.trim());
      if (params.includeFromCommit) {
        // 多 Commit 联查包含起点提交：基线自动回退到起点提交的第一父提交（Root Commit 则取空仓库基线）
        fromOid = fromCommit.parentOids.length > 0 ? fromCommit.parentOids[0] : null;
        fromLabel = `含 ${fromCommit.shortOid}`;
        if (fromCommit.oid !== toCommit.oid) {
          inclusiveStartShortOid = fromCommit.shortOid;
        }
      } else {
        if (fromCommit.oid === toCommit.oid) {
          throw new Error('基线 Commit 与目标 Commit 相同，请选择两个不同的提交');
        }
        fromOid = fromCommit.oid;
        fromLabel = `Commit ${fromCommit.shortOid}`;
      }
    } else if (params.fromRef === null) {
      fromOid = null;
      fromLabel = '空仓库基线 (Root)';
    } else if (toCommit.parentOids.length > 0) {
      // 默认单次 Commit 审查：以第一父提交为基线（同时兼容普通提交与 Merge Commit）
      fromOid = toCommit.parentOids[0];
      fromLabel = `父提交 ${fromOid.slice(0, 7)}`;
    } else {
      fromOid = null;
      fromLabel = '空仓库基线 (Root)';
    }

    const { config, source } = await this.resolveEffectiveZoneConfig(repo, worktree.path);
    const policySnapshot = this.buildPolicySnapshot(config, source);
    const now = new Date().toISOString();
    const sessionId = newId('ses');
    const targetId = newId('tgt');

    const baselineSnap = this.snapshotService.createCommitSnapshot({
      id: newId('snap'),
      targetId,
      repositoryId: repo.id,
      worktreeId: worktree.id,
      commitOid: fromOid,
      branchName: repoInfo.branchName,
      label: fromLabel,
    });

    const targetSnap = this.snapshotService.createCommitSnapshot({
      id: newId('snap'),
      targetId,
      repositoryId: repo.id,
      worktreeId: worktree.id,
      commitOid: toCommit.oid,
      branchName: repoInfo.branchName,
      label: `Commit ${toCommit.shortOid}`,
    });

    const defaultTitle = inclusiveStartShortOid
      ? `多 Commit 联查 (${inclusiveStartShortOid} → ${toCommit.shortOid})`
      : toCommit.subject
        ? `Commit ${toCommit.shortOid}: ${toCommit.subject}`
        : `Commit ${toCommit.shortOid} 审查`;

    const session: ReviewSession = {
      id: sessionId,
      workspaceId: workspace.id,
      title: params.title?.trim() || defaultTitle.slice(0, 160),
      taskScope: {
        allowedBlockIds: this.normalizeAllowedBlockIds(
          params.allowedBlockIds ?? [],
          policySnapshot.config.blocks.map((b) => b.id),
        ),
        requirementSummary: params.requirementSummary?.trim() || toCommit.subject || '',
      },
      policySnapshot,
      humanVerdict: 'in_progress',
      createdAt: now,
      updatedAt: now,
    };

    const target: SessionTarget = {
      id: targetId,
      sessionId,
      repositoryId: repo.id,
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      role: 'mutable',
      baselineSnapshotId: baselineSnap.id,
      // 记录目标 Commit OID，后续在此基础上直接返工修改工作区并捕获 R2 时不误报 HEAD 漂移
      baselineHeadOid: toCommit.oid,
    };

    const round1: ReviewRound = {
      id: newId('rnd'),
      sessionId,
      roundNumber: 1,
      targetId,
      snapshotId: targetSnap.id,
      previousSnapshotId: baselineSnap.id,
      baselineDrift: false,
      policyChanged: false,
      createdAt: now,
    };

    await this.db.createSessionWithInitialRound({
      session,
      target,
      baselineSnapshot: baselineSnap,
      round1Snapshot: targetSnap,
      round1,
    });

    return this.getReviewOverview({ sessionId, roundId: round1.id, compareMode: 'round_delta' });
  }

  /** 捕获下一轮快照（S1 / S2 / S3...），自动检测基线漂移与区片规则篡改 */
  async captureNextRound(sessionId: string): Promise<ReviewOverviewPayload> {
    const bundle = await this.db.getSessionBundle(sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${sessionId}`);

    const { workspace, target, rounds, session } = bundle;
    const prevRound = rounds[rounds.length - 1];
    const nextRoundNumber = prevRound.roundNumber + 1;
    const persistToDisk = !workspace.disableSnapshotPersistence;

    const nextSnapshot = await this.snapshotService.captureWorktreeSnapshot({
      id: newId('snap'),
      targetId: target.id,
      repositoryId: target.repositoryId,
      worktreeId: target.worktreeId,
      worktreePath: target.worktreePath,
      label: `S${nextRoundNumber} 第${nextRoundNumber}轮`,
      persistToDisk,
    });

    const baselineDrift =
      Boolean(target.baselineHeadOid && nextSnapshot.headOid && target.baselineHeadOid !== nextSnapshot.headOid);
    const baselineDriftDetail = baselineDrift
      ? `HEAD 已从 ${target.baselineHeadOid?.slice(0, 7)} 变更为 ${nextSnapshot.headOid?.slice(0, 7)}，请勿将其视为普通增量返工`
      : undefined;

    // 检查审查期间目标仓库 .ai-review/zones.json 是否被修改
    const policyChanged = nextSnapshot.workingEntries.some(
      (e) => e.path === '.ai-review/zones.json',
    );

    const newRound: ReviewRound = {
      id: newId('rnd'),
      sessionId: session.id,
      roundNumber: nextRoundNumber,
      targetId: target.id,
      snapshotId: nextSnapshot.id,
      previousSnapshotId: prevRound.snapshotId,
      baselineDrift,
      baselineDriftDetail,
      policyChanged,
      createdAt: new Date().toISOString(),
    };

    await this.db.appendRound({ snapshot: nextSnapshot, round: newRound });
    return this.getReviewOverview({ sessionId, roundId: newRound.id, compareMode: 'round_delta' });
  }

  /** 创建并加载内置真实 Git 全栈演示仓库（含 S0 既有修改隔离 + S1 AI 首轮改码） */
  async loadDemoWorkspace(): Promise<ReviewOverviewPayload> {
    let capturedBaseline: TargetSnapshot | null = null;
    const now = new Date().toISOString();
    const targetId = newId('tgt');
    const sessionId = newId('ses');
    let workspaceId = '';
    let repositoryId = '';
    let worktreeId = '';

    await prepareRealDemoGitRepo({
      demoRepoDir: this.demoRepoDir,
      onPreExistingReady: async () => {
        const info = await this.git.inspectRepository(this.demoRepoDir);
        const upserted = await this.db.upsertWorkspaceAndRepo({
          workspace: {
            id: newId('ws'),
            name: 'shop-fullstack (真实 Git 演示)',
            disableSnapshotPersistence: false,
            createdAt: now,
            updatedAt: now,
          },
          repository: {
            id: newId('repo'),
            workspaceId: '',
            name: 'shop-fullstack',
            rootPath: info.rootPath,
            gitCommonDir: info.gitCommonDir,
            createdAt: now,
          },
          worktree: {
            id: newId('wt'),
            repositoryId: '',
            path: info.rootPath,
            branchName: info.branchName,
            lastHeadOid: info.headOid,
            isMain: true,
          },
        });
        workspaceId = upserted.workspace.id;
        repositoryId = upserted.repository.id;
        worktreeId = upserted.worktree.id;

        capturedBaseline = await this.snapshotService.captureWorktreeSnapshot({
          id: newId('snap'),
          targetId,
          repositoryId,
          worktreeId,
          worktreePath: upserted.worktree.path,
          label: 'S0 任务基线 (含既有修改)',
          persistToDisk: true,
        });
      },
    });

    if (!capturedBaseline) {
      throw new Error('演示仓库 S0 基线拍摄失败');
    }
    const baselineS0: TargetSnapshot = capturedBaseline;

    const demoConfig = createDemoZoneConfig();
    await this.db.saveLocalZoneConfig(repositoryId, demoConfig);
    const policySnapshot = this.buildPolicySnapshot(demoConfig, 'local_override');

    const round1Snapshot = await this.snapshotService.captureWorktreeSnapshot({
      id: newId('snap'),
      targetId,
      repositoryId,
      worktreeId,
      worktreePath: this.demoRepoDir,
      label: 'S1 首轮 AI 改动',
      persistToDisk: true,
    });

    const session: ReviewSession = {
      id: sessionId,
      workspaceId,
      title: '优惠券核销功能（全栈真实 Git 演示）',
      taskScope: {
        allowedBlockIds: DEMO_ALLOWED_BLOCKS,
        requirementSummary: DEMO_REQUIREMENT_SUMMARY,
      },
      policySnapshot,
      humanVerdict: 'in_progress',
      createdAt: now,
      updatedAt: now,
    };

    const target: SessionTarget = {
      id: targetId,
      sessionId,
      repositoryId,
      worktreeId,
      worktreePath: this.demoRepoDir,
      role: 'mutable',
      baselineSnapshotId: baselineS0.id,
      baselineHeadOid: baselineS0.headOid,
    };

    const round1: ReviewRound = {
      id: newId('rnd'),
      sessionId,
      roundNumber: 1,
      targetId,
      snapshotId: round1Snapshot.id,
      previousSnapshotId: baselineS0.id,
      baselineDrift: false,
      policyChanged: false,
      createdAt: now,
    };

    await this.db.createSessionWithInitialRound({
      session,
      target,
      baselineSnapshot: baselineS0,
      round1Snapshot,
      round1,
    });

    return this.getReviewOverview({ sessionId, roundId: round1.id, compareMode: 'round_delta' });
  }

  /** 在演示仓库中一键模拟 AI 按返工指令修复，并自动拍下 S2 进入增量复审 */
  async simulateDemoAiFix(sessionId: string): Promise<ReviewOverviewPayload> {
    const bundle = await this.db.getSessionBundle(sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${sessionId}`);
    if (path.resolve(bundle.target.worktreePath) !== path.resolve(this.demoRepoDir)) {
      throw new Error('仅内置演示仓库支持一键模拟 AI 返工修复');
    }
    await applyDemoAiReworkFix(this.demoRepoDir);
    return this.captureNextRound(sessionId);
  }

  /** 计算并返回分层加载的主视图轻量数据载荷（不含全量代码内容） */
  async getReviewOverview(params: {
    sessionId: string;
    roundId?: string;
    compareMode?: CompareMode;
  }): Promise<ReviewOverviewPayload> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${params.sessionId}`);

    const { workspace, repository, session, target, rounds } = bundle;
    const activeRound =
      (params.roundId ? rounds.find((r) => r.id === params.roundId) : undefined) ??
      rounds[rounds.length - 1];

    const baselineSnap = await this.db.getSnapshotById(target.baselineSnapshotId);
    const activeSnap = await this.db.getSnapshotById(activeRound.snapshotId);
    if (!baselineSnap || !activeSnap) {
      throw new Error('快照元数据缺失，无法构建对比视图');
    }

    const prevSnap = activeRound.previousSnapshotId
      ? await this.db.getSnapshotById(activeRound.previousSnapshotId)
      : null;

    // 判断是否缺少独立 S0 基线（首次直接打开已有脏目录且未创建独立 S0 时 baseline === active 且 round 1）
    const lacksDedicatedBaseline =
      activeRound.roundNumber === 1 && activeRound.snapshotId === target.baselineSnapshotId;

    const requestedMode: CompareMode =
      params.compareMode ?? (lacksDedicatedBaseline ? 'head_to_current' : 'round_delta');

    let fromSnapshot: TargetSnapshot;
    let toSnapshot: TargetSnapshot;

    switch (requestedMode) {
      case 'pre_existing':
        fromSnapshot = this.snapshotService.createVirtualHeadSnapshot(baselineSnap);
        toSnapshot = baselineSnap;
        break;
      case 'head_to_current':
        fromSnapshot = this.snapshotService.createVirtualHeadSnapshot(activeSnap);
        toSnapshot = activeSnap;
        break;
      case 'task_cumulative':
        fromSnapshot = lacksDedicatedBaseline
          ? this.snapshotService.createVirtualHeadSnapshot(activeSnap)
          : baselineSnap;
        toSnapshot = activeSnap;
        break;
      case 'round_delta':
      default:
        if (lacksDedicatedBaseline) {
          fromSnapshot = this.snapshotService.createVirtualHeadSnapshot(activeSnap);
          toSnapshot = activeSnap;
        } else if (prevSnap) {
          fromSnapshot = prevSnap;
          toSnapshot = activeSnap;
        } else {
          fromSnapshot = baselineSnap;
          toSnapshot = activeSnap;
        }
        break;
    }

    const persistToDisk = !workspace.disableSnapshotPersistence;
    const comparison = await this.snapshotService.compareSnapshots({
      targetId: target.id,
      worktreePath: target.worktreePath,
      fromSnapshot,
      toSnapshot,
      persistToDisk,
    });

    // 缓存按需文件详情解析器
    const cacheKey = `${session.id}::${activeRound.id}::${requestedMode}`;
    this.detailResolvers.set(cacheKey, comparison.resolveFileDetail);

    // 识别任务前既有修改文件集合（用于标记与提醒）
    const preExistingPaths = new Set(baselineSnap.workingEntries.map((e) => e.path));

    // 加载该会话全部历史人工决定，用于跨轮次安全状态匹配
    const allDecisions = await this.db.listSessionDecisions(session.id);
    const currentRoundDecisions = new Map<string, ReviewDecision>();
    const previousDecisionsByPath = new Map<string, ReviewDecision>();

    const roundOrderMap = new Map(rounds.map((r) => [r.id, r.roundNumber]));
    for (const dec of allDecisions) {
      const decRoundNum = roundOrderMap.get(dec.roundId) ?? 0;
      if (dec.roundId === activeRound.id) {
        currentRoundDecisions.set(dec.filePath, dec);
      } else if (decRoundNum < activeRound.roundNumber) {
        previousDecisionsByPath.set(dec.filePath, dec);
      }
    }

    // 历史受损区片配置自动自愈：非仓库显式提交的 zones.json 时，清理 infra-build 误吞的业务模块通配并持久化
    if (session.policySnapshot.source !== 'repo_file') {
      const fixedPolicy = repairCorruptedInfraBuildGlobs(session.policySnapshot.config);
      if (fixedPolicy.repaired) {
        const repairedPolicy = this.buildPolicySnapshot(
          fixedPolicy.config,
          session.policySnapshot.source,
        );
        session.policySnapshot = repairedPolicy;
        await this.db.updateSessionPolicySnapshot(session.id, repairedPolicy);
      }
    }

    // 自动推断区片动态保底：若缺少 projectRole 或本次改动中有文件因截断掉出模块，自动按改动文件优先重新归并（不覆盖用户手动配置）
    const changedPathsForInfer = comparison.files.map((f) => f.path);
    const hasUnmappedInInferred =
      session.policySnapshot.source === 'inferred' &&
      changedPathsForInfer.length > 0 &&
      changedPathsForInfer.some(
        (p) => !new ZoneMatcher(session.policySnapshot.config).matchFile(p).block,
      );
    if (
      session.policySnapshot.source === 'inferred' &&
      (!session.policySnapshot.config.projectRole || hasUnmappedInInferred)
    ) {
      const repoFiles = await this.git.listProjectFiles(target.worktreePath, 5000);
      const upgradedConfig = inferZoneConfigFromPaths(
        repository.name,
        repoFiles,
        session.policySnapshot.config.projectRole,
        changedPathsForInfer,
      );
      const upgradedPolicy = this.buildPolicySnapshot(upgradedConfig, 'inferred');
      session.policySnapshot = upgradedPolicy;
      await this.db.updateSessionPolicySnapshot(session.id, upgradedPolicy);
    }

    const zoneConfig = session.policySnapshot.config;
    const matcher = new ZoneMatcher(zoneConfig);

    // 自愈历史 Gradle 吞并 Bug 遗留的残缺白名单：
    // 旧版曾把全部业务模块吞进 infra-build，导致会话白名单（含用户切换项目角色产生的 local_override）
    // 里仅剩 ['infra-build'] 或 ['infra-build', 'infra-tests']；
    // 业务模块拆回后若继续保留该残缺白名单，会把所有业务模块误报为「越界」。此处自动清空残缺白名单（不影响含任意业务块的手工白名单）。
    if (
      session.policySnapshot.source !== 'repo_file' &&
      session.taskScope.allowedBlockIds.length > 0 &&
      session.taskScope.allowedBlockIds.includes('infra-build') &&
      session.taskScope.allowedBlockIds.every((id) => id.startsWith('infra-')) &&
      zoneConfig.blocks.some((b) => b.domainId !== 'infra')
    ) {
      session.taskScope = {
        ...session.taskScope,
        allowedBlockIds: [],
      };
      await this.db.updateTaskScope(session.id, session.taskScope);
    }

    const allowedSet = new Set(session.taskScope.allowedBlockIds);
    const hasWhitelist = allowedSet.size > 0;

    const findings: ReviewFinding[] = [];
    const filesMeta: FileDiffMeta[] = [];

    if (activeRound.baselineDrift) {
      findings.push({
        id: `drift_${activeRound.id}`,
        ruleId: 'baseline:head_drift',
        category: 'baseline_drift',
        severity: 'high',
        confidence: 'high',
        source: 'deterministic_rule',
        title: '检测到 Git 基线漂移（HEAD 变更）',
        observableFact: activeRound.baselineDriftDetail ?? '当前轮次 HEAD 与 S0 任务基线不一致',
        riskExplanation: '分支切换、提交或 Rebase 可能导致增量视图混入非返工变化，建议开启新任务基线或切换至任务累计视角核验。',
        targetId: target.id,
        lifecycleStatus: 'open',
      });
    }

    if (activeRound.policyChanged) {
      const anchor = buildStableAnchor({
        ruleId: 'policy:zones_modified',
        targetId: target.id,
        filePath: '.ai-review/zones.json',
        snippet: 'zones.json modified during review',
      });
      findings.push({
        id: `policy_${activeRound.id}`,
        ruleId: 'policy:zones_modified',
        category: 'policy_tampered',
        severity: 'high',
        confidence: 'high',
        source: 'deterministic_rule',
        title: '审查期间区片配置文件发生变动',
        observableFact: '本轮工作区快照中包含对 .ai-review/zones.json 的修改',
        riskExplanation: '为防止被审查代码自行修改白名单掩盖越界，本轮仍默认使用任务开始时冻结的 PolicySnapshot 规则。',
        targetId: target.id,
        filePath: '.ai-review/zones.json',
        anchor,
        lifecycleStatus: 'open',
      });
    }

    const outOfScopeByDomain: Record<string, number> = {};
    for (const d of zoneConfig.domains) outOfScopeByDomain[d.id] = 0;

    for (const file of comparison.files) {
      const match = matcher.matchFile(file.path);
      const block = match.block;
      const blockId = block?.id ?? null;
      const domainId = block?.domainId ?? null;
      const protection = block?.protection ?? 'normal';
      const isOutOfScope = Boolean(hasWhitelist && (!blockId || !allowedSet.has(blockId)));
      const isProtectedTouch = protection === 'protected';
      const isPreExisting = requestedMode !== 'pre_existing' && preExistingPaths.has(file.path);

      const currentDec = currentRoundDecisions.get(file.path);
      const prevDec =
        previousDecisionsByPath.get(file.path) ??
        (file.oldPath ? previousDecisionsByPath.get(file.oldPath) : undefined);

      const resolvedDec = resolveDecisionAcrossRounds({
        targetId: target.id,
        filePath: file.path,
        oldPath: file.oldPath,
        currentFingerprint: file.contentFingerprint,
        currentRoundDecision: currentDec,
        previousDecision: prevDec,
      });

      let signalCount = 0;

      if (isProtectedTouch) {
        signalCount += 1;
        const anchor = buildStableAnchor({
          ruleId: 'zone:protected_touch',
          targetId: target.id,
          filePath: file.path,
          symbolPath: blockId ?? undefined,
          snippet: `protected:${file.path}:${blockId ?? ''}`,
        });
        findings.push({
          id: `prot_${file.path}`,
          ruleId: 'zone:protected_touch',
          category: 'protected_zone',
          severity: 'high',
          confidence: 'high',
          source: 'deterministic_rule',
          title: `触碰受保护核心禁区：${block?.name ?? file.path}`,
          observableFact: `文件 ${file.path} 归属受保护小块「${block?.name}」（+${file.additions}/-${file.deletions}）`,
          riskExplanation: '受保护区域默认需要人工精读并确认明确授权，防止 AI 顺手侵入关键通道或权限逻辑。',
          targetId: target.id,
          filePath: file.path,
          blockId,
          domainId,
          anchor,
          lifecycleStatus: 'open',
        });
      }

      if (isOutOfScope) {
        signalCount += 1;
        const domKey = domainId ?? 'unmapped';
        outOfScopeByDomain[domKey] = (outOfScopeByDomain[domKey] ?? 0) + 1;
        const anchor = buildStableAnchor({
          ruleId: 'zone:out_of_scope',
          targetId: target.id,
          filePath: file.path,
          symbolPath: blockId ?? 'unmapped',
          snippet: `scope:${file.path}:${blockId ?? 'unmapped'}`,
        });
        findings.push({
          id: `scope_${file.path}`,
          ruleId: 'zone:out_of_scope',
          category: 'scope_violation',
          severity: isProtectedTouch ? 'high' : 'medium',
          confidence: 'high',
          source: 'deterministic_rule',
          title: `超出本次任务白名单范围：${block?.name ?? '未归类文件'}`,
          observableFact: `文件 ${file.path} 不在本次任务配置的允许小块列表内`,
          riskExplanation: '可能是 AI 顺手夹带的无关改动或跨区重构；请确认是否需要加入返工清单要求回退。',
          targetId: target.id,
          filePath: file.path,
          blockId,
          domainId,
          anchor,
          lifecycleStatus: 'open',
        });
      }

      if (file.isLockfile || file.path.endsWith('package.json')) {
        signalCount += 1;
        const anchor = buildStableAnchor({
          ruleId: 'deps:manifest_changed',
          targetId: target.id,
          filePath: file.path,
          snippet: `deps:${file.path}:${file.contentFingerprint}`,
        });
        findings.push({
          id: `deps_${file.path}`,
          ruleId: 'deps:manifest_changed',
          category: 'lockfile_or_deps',
          severity: 'medium',
          confidence: 'high',
          source: 'deterministic_rule',
          title: `依赖清单变更：${file.path}`,
          observableFact: `检测到包清单或 Lockfile 变动（${file.path}）`,
          riskExplanation: '请确认 AI 未未经批准新增第三方依赖或意外升降级版本。',
          targetId: target.id,
          filePath: file.path,
          blockId,
          domainId,
          anchor,
          lifecycleStatus: 'open',
        });
      }

      if (file.isSkipped) {
        signalCount += 1;
        findings.push({
          id: `skip_${file.path}`,
          ruleId: 'analysis:skipped_file',
          category: 'skipped_analysis',
          severity: 'low',
          confidence: 'high',
          source: 'deterministic_rule',
          title: `文件跳过完整文本解析：${file.path}`,
          observableFact: file.skipReason ?? '文件超过体积或行长度阈值',
          riskExplanation: '该文件未进行逐行文本 Diff，请知悉分析边界并按需借助外部工具核查。',
          coverageNote: '文本级分析状态：skipped',
          targetId: target.id,
          filePath: file.path,
          blockId,
          domainId,
          lifecycleStatus: 'open',
        });
      }

      filesMeta.push({
        fileKey: `${target.id}::${file.path}`,
        targetId: target.id,
        path: file.path,
        oldPath: file.oldPath,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        blockId,
        domainId,
        matchedBlockIds: match.matchedBlockIds,
        isUnmapped: block === null,
        protection,
        isPreExisting,
        isOutOfScope,
        isProtectedTouch,
        isBinary: file.isBinary,
        isLockfile: file.isLockfile,
        isGenerated: file.isGenerated,
        isSkipped: file.isSkipped,
        skipReason: file.skipReason,
        contentFingerprint: file.contentFingerprint,
        decisionStatus: resolvedDec.decisionStatus,
        decisionNote: resolvedDec.decisionNote,
        anchorStatus: resolvedDec.anchorStatus,
        signalCount,
      });
    }

    // === Phase 2: 独立 Analysis Worker 执行前后 AST 解析、三类证据影响面与静态风险规则 ===
    const allRepoPaths =
      toSnapshot.workingEntries.length === 0 && toSnapshot.headOid
        ? await this.git.listTreeFilesAtCommit(target.worktreePath, toSnapshot.headOid, 5000)
        : await this.git.listProjectFiles(target.worktreePath, 5000);
    const MAX_REPO_AST_SAMPLE = 600;
    const changedPaths = filesMeta.map((f) => f.path);
    const changedPathSet = new Set(changedPaths);
    const dependencyCandidates = allRepoPaths.filter(
      (p) => isDependencyAnalyzableFile(p) && !changedPathSet.has(p),
    );
    const repoScanTruncated = dependencyCandidates.length > MAX_REPO_AST_SAMPLE;
    const sampledRepoPaths = prioritizeDependencyCandidates(
      dependencyCandidates,
      changedPaths,
      MAX_REPO_AST_SAMPLE,
    );

    const repoTextFiles: Array<{ path: string; content: string; contentHash?: string }> = [];
    const IO_BATCH = 12;
    for (let i = 0; i < sampledRepoPaths.length; i += IO_BATCH) {
      const batch = sampledRepoPaths.slice(i, i + IO_BATCH);
      const reads = await Promise.all(
        batch.map(async (relPath) => ({
          relPath,
          readRes: await this.snapshotService.readFileTextAtSnapshot({
            worktreePath: target.worktreePath,
            snapshot: toSnapshot,
            filePath: relPath,
            persistToDisk,
            maxBytes: 256 * 1024,
          }),
        })),
      );
      for (const { relPath, readRes } of reads) {
        if (!readRes.skipped && readRes.text !== null) {
          repoTextFiles.push({ path: relPath, content: readRes.text, contentHash: readRes.contentHash });
        }
      }
    }

    const activeChangedMeta = filesMeta.filter((m) => !m.isBinary && !m.isSkipped);
    const changedFilePairs: Array<{
      path: string;
      oldContent: string | null;
      newContent: string | null;
      oldHash?: string;
      newHash?: string;
    }> = [];
    for (let i = 0; i < activeChangedMeta.length; i += IO_BATCH) {
      const batch = activeChangedMeta.slice(i, i + IO_BATCH);
      const pairs = await Promise.all(
        batch.map(async (meta) => {
          const [oldRead, newRead] = await Promise.all([
            this.snapshotService.readFileTextAtSnapshot({
              worktreePath: target.worktreePath,
              snapshot: fromSnapshot,
              filePath: meta.oldPath ?? meta.path,
              persistToDisk,
            }),
            this.snapshotService.readFileTextAtSnapshot({
              worktreePath: target.worktreePath,
              snapshot: toSnapshot,
              filePath: meta.path,
              persistToDisk,
            }),
          ]);
          return {
            path: meta.path,
            oldContent: oldRead.text,
            newContent: newRead.text,
            oldHash: oldRead.contentHash,
            newHash: newRead.contentHash,
          };
        }),
      );
      changedFilePairs.push(...pairs);
    }

    const analysisResult = await this.analysisWorker.runAnalysis(session.id, {
      targetId: target.id,
      zoneConfig,
      filesMeta,
      allRepoPaths,
      repoTextFiles,
      changedFilePairs,
      repoScanTruncated,
    });

    // 合并基础规则 Findings 与 AST 静态分析 Findings，并执行跨轮次稳定锚点生命周期匹配
    const allFindingStates = await this.db.listSessionFindingStates(session.id);
    const currentRoundFindingStates: StoredFindingState[] = [];
    const prevRoundFindingStates: StoredFindingState[] = [];
    for (const st of allFindingStates) {
      const stRoundNum = roundOrderMap.get(st.roundId) ?? 0;
      if (st.roundId === activeRound.id) {
        currentRoundFindingStates.push(st);
      } else if (stRoundNum < activeRound.roundNumber) {
        prevRoundFindingStates.push(st);
      }
    }

    // 计算当前对比视图的确定性 Diff 摘要（供外部 Agent / LLM 语义报告快照绑定防过期）
    const currentDiffDigest = sha256Text(
      filesMeta
        .map((f) => `${f.path}:${f.status}:${f.contentFingerprint}`)
        .sort()
        .join('\n'),
    );

    // 读取并实时重检最新语义报告（快照/Diff 不匹配自动标 stale，严禁覆盖当前轮次结论！）
    const rawSemanticReport = await this.db.getLatestSemanticReport(session.id);
    let semanticReport: StoredSemanticReport | null = null;
    let semanticFindings: ReviewFinding[] = [];

    if (rawSemanticReport) {
      const freshness = evaluateProvenanceFreshness({
        provenance: rawSemanticReport.payload.provenance,
        expectedSessionId: session.id,
        expectedSnapshotId: activeRound.snapshotId,
        expectedDiffDigest: currentDiffDigest,
        expectedPolicyDigest: session.policySnapshot.configDigest,
      });

      const evaluatedReport: StoredSemanticReport = {
        ...rawSemanticReport,
        staleStatus: freshness.staleStatus,
        staleReason: freshness.staleReason,
      };
      const verified = buildVerifiedSemanticFindings({
        report: evaluatedReport,
        targetId: target.id,
        filesMeta,
      });
      semanticReport = {
        ...evaluatedReport,
        unverifiedPathCount: verified.unverifiedPathCount,
      };
      semanticFindings = verified.findings;
    }

    const semanticVerifiedFiles =
      semanticReport &&
      semanticReport.staleStatus === 'fresh' &&
      semanticReport.roundId === activeRound.id
        ? new Set(filesMeta.map((f) => f.path))
        : undefined;

    const currentRoundClosedFiles = new Set<string>();
    for (const [filePath, dec] of currentRoundDecisions.entries()) {
      if (dec.status === 'accepted' || dec.status === 'dismissed' || dec.status === 'risk_accepted') {
        currentRoundClosedFiles.add(filePath);
      }
    }

    const reconciledFindings = reconcileFindingsAcrossRounds({
      targetId: target.id,
      currentRoundNumber: activeRound.roundNumber,
      currentFindings: [...findings, ...analysisResult.findings, ...semanticFindings],
      currentRoundStates: currentRoundFindingStates,
      previousRoundStates: prevRoundFindingStates,
      filesMeta,
      successfullyParsedFiles: new Set(analysisResult.successfullyParsedFiles),
      semanticVerifiedFiles,
      currentRoundClosedFiles,
    });

    // 为跨轮次继承的 Finding 补齐 blockId/domainId，保证审阅台按模块筛选时「重点风险」计数与文件一致
    const fileMetaByPath = new Map(filesMeta.map((m) => [m.path, m]));
    for (const fnd of reconciledFindings) {
      if (fnd.filePath && (fnd.blockId === undefined || fnd.domainId === undefined)) {
        const meta = fileMetaByPath.get(fnd.filePath);
        if (meta) {
          if (fnd.blockId === undefined) fnd.blockId = meta.blockId;
          if (fnd.domainId === undefined) fnd.domainId = meta.domainId;
        }
      }
    }

    // 将每个文件实际命中的活跃 Finding 数反写进 FileDiffMeta.signalCount
    const activeFindingCountByFile = new Map<string, number>();
    for (const fnd of reconciledFindings) {
      if (!fnd.filePath) continue;
      if (
        fnd.lifecycleStatus === 'resolved' ||
        fnd.lifecycleStatus === 'dismissed' ||
        fnd.lifecycleStatus === 'risk_accepted'
      ) {
        continue;
      }
      activeFindingCountByFile.set(fnd.filePath, (activeFindingCountByFile.get(fnd.filePath) ?? 0) + 1);
    }
    for (const meta of filesMeta) {
      meta.signalCount = activeFindingCountByFile.get(meta.path) ?? 0;
      const triage = classifyFileReviewTriage(meta);
      meta.triageTier = triage.tier;
      meta.triageReason = triage.reason;
    }

    const blocksState = matcher.computeBlocksState({
      filesMeta,
      allowedBlockIds: session.taskScope.allowedBlockIds,
      impactedBlockIds: new Set(analysisResult.impactedBlockIds),
      dependencyViolationCountByBlock: analysisResult.dependencyViolationCountByBlock,
    });

    const reworkItems = await this.db.listReworkItems(session.id);
    const llmUsage = await this.db.getSessionLlmUsage(session.id);
    const skippedFileCount = filesMeta.filter((f) => f.isSkipped).length;
    const unmappedFileCount = filesMeta.filter((f) => f.isUnmapped).length;

    const semanticReviewStatus =
      semanticReport === null
        ? 'skipped'
        : semanticReport.staleStatus === 'fresh'
          ? 'complete'
          : 'partial';

    const coverage: CoverageSummary = {
      gitDiffStatus: skippedFileCount > 0 || activeSnap.incompleteReason ? 'partial' : 'complete',
      zoneMatchingStatus: unmappedFileCount > 0 ? 'partial' : 'complete',
      astDependencyStatus: analysisResult.coverage.astDependencyStatus,
      semanticReviewStatus,
      skippedFileCount,
      unmappedFileCount,
      parsedAstFiles: analysisResult.coverage.parsedAstFiles,
      unsupportedLanguageFiles: analysisResult.coverage.unsupportedLanguageFiles,
      unsupportedExtensions: analysisResult.coverage.unsupportedExtensions,
      explicitContractFiles: analysisResult.coverage.explicitContractFiles,
      notes: [
        ...analysisResult.coverage.notes,
        '跨端影响边已按三类证据分级展示（源码依赖 / 显式契约 / 推测性路由需人工确认）。',
        semanticReport === null
          ? '尚未附加语义分析：可点击顶部「语义分析」导出外部 Agent 审查 Prompt，或经脱敏预览确认后使用直连 OpenAI-Compatible / Gemini 分析。'
          : semanticReport.staleStatus === 'fresh'
            ? `已融合语义报告（来源：${semanticReport.payload.provenance.providerLabel}；不覆盖本地确定性安全规则）。`
            : `存在历史语义报告但已过期（${semanticReport.staleReason ?? semanticReport.staleStatus}），仅保留只读查阅，未覆盖本轮结论。`,
        ...(lacksDedicatedBaseline
          ? ['当前尚未为此任务单独拍摄 S0 基线，视图基于 HEAD 对照展示；开始下次 AI 改码前可点击顶部「新建 S0 基线」隔离既有修改。']
          : []),
      ],
    };

    const protectedTouchFiles = filesMeta.filter((f) => f.isProtectedTouch).length;
    const outOfScopeTotal = filesMeta.filter((f) => f.isOutOfScope).length;
    const preExistingOverlapFiles = filesMeta.filter((f) => f.isPreExisting).length;
    const unreviewedFiles = filesMeta.filter((f) => f.decisionStatus === 'unreviewed').length;
    const findingReworkCount = reconciledFindings.filter(
      (f) => f.lifecycleStatus === 'rework_requested' || f.lifecycleStatus === 'still_present',
    ).length;
    const reworkOpenCount =
      reworkItems.filter((i) => i.status !== 'resolved').length +
      findingReworkCount +
      filesMeta.filter(
        (f) =>
          f.decisionStatus === 'rework_requested' &&
          !reworkItems.some((i) => i.filePath === f.path && i.status !== 'resolved'),
      ).length;

    const hasHighRiskFinding = reconciledFindings.some(
      (f) =>
        f.severity === 'high' &&
        f.lifecycleStatus !== 'resolved' &&
        f.lifecycleStatus !== 'dismissed' &&
        f.lifecycleStatus !== 'risk_accepted',
    );

    let engineRecommendation: EngineRecommendation = 'ready_to_review';
    if (
      protectedTouchFiles > 0 ||
      activeRound.policyChanged ||
      activeRound.baselineDrift ||
      analysisResult.impactGraph.stats.violationEdgeCount > 0 ||
      hasHighRiskFinding
    ) {
      engineRecommendation = 'rework_suggested';
    } else if (outOfScopeTotal > 0 || reconciledFindings.length > 0) {
      engineRecommendation = 'focus_risks';
    } else if (
      skippedFileCount > 0 ||
      analysisResult.coverage.astDependencyStatus === 'unsupported' ||
      analysisResult.coverage.astDependencyStatus === 'partial'
    ) {
      engineRecommendation = 'incomplete_analysis';
    }

    const recommendedView = resolveRecommendedEntryView({ filesMeta, blocksState });
    const isDemoWorkspace =
      path.resolve(target.worktreePath) === path.resolve(this.demoRepoDir);
    const { activeRequirement, requirementDocCount } =
      await this.requirementWorkflow.buildActiveRequirementBrief({
        repositoryId: repository.id,
        session,
        semanticReport,
      });

    return {
      workspace,
      repository,
      session,
      target,
      rounds,
      activeRound,
      compareMode: requestedMode,
      fromSnapshotLabel: fromSnapshot.label,
      toSnapshotLabel: toSnapshot.label,
      currentDiffDigest,
      recommendedView,
      engineRecommendation,
      coverage,
      domains: [...zoneConfig.domains].sort((a, b) => a.order - b.order),
      blocksState,
      filesMeta,
      findings: reconciledFindings,
      impactGraph: analysisResult.impactGraph,
      semanticReport,
      llmUsage,
      activeRequirement,
      requirementDocCount,
      reworkItems,
      stats: {
        totalFiles: filesMeta.length,
        totalAdditions: filesMeta.reduce((s, f) => s + f.additions, 0),
        totalDeletions: filesMeta.reduce((s, f) => s + f.deletions, 0),
        outOfScopeByDomain,
        protectedTouchFiles,
        preExistingOverlapFiles,
        unreviewedFiles,
        reworkOpenCount,
      },
      isDemoWorkspace,
      canSimulateDemoFix: isDemoWorkspace && rounds.length === 1,
    };
  }

  /** 分层按需加载单文件 Diff 详情 */
  async getFileDiffDetail(params: {
    sessionId: string;
    roundId: string;
    compareMode: CompareMode;
    targetId: string;
    filePath: string;
  }): Promise<FileDiffDetail> {
    const cacheKey = `${params.sessionId}::${params.roundId}::${params.compareMode}`;
    let resolver = this.detailResolvers.get(cacheKey);
    if (!resolver) {
      await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
        compareMode: params.compareMode,
      });
      resolver = this.detailResolvers.get(cacheKey);
    }
    if (!resolver) {
      throw new Error('无法构建文件差异详情解析器');
    }
    return resolver(params.filePath);
  }

  /**
   * 规范化任务范围白名单：
   * 全选所有模块在语义上等价于「不限制范围」，统一落盘为空数组 []，
   * 避免后续新增模块或重新拆分区片时，被历史全选列表误报为「范围越界」。
   */
  private normalizeAllowedBlockIds(allowedBlockIds: string[], allBlockIds: string[]): string[] {
    if (allowedBlockIds.length === 0) return [];
    const deduped = Array.from(new Set(allowedBlockIds));
    if (allBlockIds.length > 0 && allBlockIds.every((id) => deduped.includes(id))) {
      return [];
    }
    return deduped;
  }

  async updateTaskScope(params: {
    sessionId: string;
    allowedBlockIds: string[];
    requirementSummary: string;
  }): Promise<ReviewOverviewPayload> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    const allBlockIds = bundle?.session.policySnapshot.config.blocks.map((b) => b.id) ?? [];
    await this.db.updateTaskScope(params.sessionId, {
      allowedBlockIds: this.normalizeAllowedBlockIds(params.allowedBlockIds, allBlockIds),
      requirementSummary: params.requirementSummary,
      activeRequirementDocId: bundle?.session.taskScope.activeRequirementDocId ?? null,
      activeRequirementVersion: bundle?.session.taskScope.activeRequirementVersion ?? null,
    });
    return this.getReviewOverview({ sessionId: params.sessionId });
  }


  async saveFileDecision(params: {
    sessionId: string;
    roundId: string;
    targetId: string;
    filePath: string;
    status: DecisionStatus;
    note: string;
    contentFingerprint: string;
  }): Promise<ReviewOverviewPayload> {
    const now = new Date().toISOString();
    const decision: ReviewDecision = {
      id: newId('dec'),
      sessionId: params.sessionId,
      roundId: params.roundId,
      targetId: params.targetId,
      filePath: params.filePath,
      status: params.status,
      note: params.note,
      contentFingerprint: params.contentFingerprint,
      anchorStatus: 'exact',
      updatedAt: now,
    };
    await this.db.upsertDecision(decision);

    // 人工明确认可/忽略/接受风险时，同步结案该文件上挂起的待验证或活跃 Finding，避免已认可后仍一直亮“风险 1”
    if (
      params.status === 'accepted' ||
      params.status === 'dismissed' ||
      params.status === 'risk_accepted'
    ) {
      const targetFindingStatus: FindingLifecycleStatus =
        params.status === 'accepted'
          ? 'resolved'
          : params.status === 'dismissed'
            ? 'dismissed'
            : 'risk_accepted';
      const fallbackNote =
        params.status === 'accepted'
          ? '文件已人工认可通过'
          : params.status === 'dismissed'
            ? '文件已人工忽略'
            : '文件已人工接受风险';
      const currentOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      const fileFindings = currentOverview.findings.filter(
        (f) =>
          f.filePath === params.filePath &&
          f.anchor &&
          f.lifecycleStatus !== 'resolved' &&
          f.lifecycleStatus !== 'dismissed' &&
          f.lifecycleStatus !== 'risk_accepted',
      );
      for (const fnd of fileFindings) {
        await this.db.upsertFindingState({
          id: newId('fst'),
          sessionId: params.sessionId,
          roundId: params.roundId,
          anchorKey: fnd.anchor!.anchorKey,
          ruleId: fnd.ruleId,
          targetId: fnd.targetId,
          filePath: params.filePath,
          symbolPath: fnd.anchor!.symbolPath,
          normalizedSnippetHash: fnd.anchor!.normalizedSnippetHash,
          contextHash: fnd.anchor!.contextHash,
          lineNumber: fnd.lineNumber,
          lifecycleStatus: targetFindingStatus,
          humanNote: params.note.trim() || fallbackNote,
          updatedAt: now,
        });
      }
    }

    return this.getReviewOverview({ sessionId: params.sessionId, roundId: params.roundId });
  }

  /** 整块一键认可/忽略（适用于低风险资源或已扫读确认的整块改动，避免逐个文件点认可） */
  async saveBlockDecision(params: {
    sessionId: string;
    roundId: string;
    targetId: string;
    blockId: string;
    status: 'accepted' | 'dismissed';
    note?: string;
  }): Promise<ReviewOverviewPayload> {
    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    const blockFiles = overview.filesMeta.filter((f) =>
      params.blockId === '__unmapped__' ? f.isUnmapped : f.blockId === params.blockId,
    );
    const now = new Date().toISOString();
    for (const file of blockFiles) {
      await this.db.upsertDecision({
        id: newId('dec'),
        sessionId: params.sessionId,
        roundId: params.roundId,
        targetId: params.targetId,
        filePath: file.path,
        status: params.status,
        note: params.note ?? '整块快速审阅放行',
        contentFingerprint: file.contentFingerprint,
        anchorStatus: 'exact',
        updatedAt: now,
      });
    }
    return this.getReviewOverview({ sessionId: params.sessionId, roundId: params.roundId });
  }

  /** 更新单条 Finding 的跨轮次生命周期状态（基于稳定锚点持久化） */
  async updateFindingStatus(params: {
    sessionId: string;
    roundId: string;
    anchorKey: string;
    ruleId: string;
    targetId: string;
    filePath: string;
    symbolPath?: string;
    normalizedSnippetHash: string;
    contextHash: string;
    lineNumber?: number;
    status: FindingLifecycleStatus;
    note: string;
  }): Promise<ReviewOverviewPayload> {
    const state: StoredFindingState = {
      id: newId('fst'),
      sessionId: params.sessionId,
      roundId: params.roundId,
      anchorKey: params.anchorKey,
      ruleId: params.ruleId,
      targetId: params.targetId,
      filePath: params.filePath,
      symbolPath: params.symbolPath,
      normalizedSnippetHash: params.normalizedSnippetHash,
      contextHash: params.contextHash,
      lineNumber: params.lineNumber,
      lifecycleStatus: params.status,
      humanNote: params.note,
      updatedAt: new Date().toISOString(),
    };
    await this.db.upsertFindingState(state);
    return this.getReviewOverview({ sessionId: params.sessionId, roundId: params.roundId });
  }

  async addReworkItem(params: {
    sessionId: string;
    roundId: string;
    targetId: string;
    blockId: string | null;
    filePath: string | null;
    lineRange?: string;
    reasonCategory: ReworkItem['reasonCategory'];
    instruction: string;
  }): Promise<ReviewOverviewPayload> {
    const item: ReworkItem = {
      id: newId('rw'),
      sessionId: params.sessionId,
      roundId: params.roundId,
      targetId: params.targetId,
      blockId: params.blockId,
      filePath: params.filePath,
      lineRange: params.lineRange,
      reasonCategory: params.reasonCategory,
      instruction: params.instruction,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    await this.db.addReworkItem(item);
    return this.getReviewOverview({ sessionId: params.sessionId, roundId: params.roundId });
  }

  async removeReworkItem(params: {
    sessionId: string;
    reworkItemId: string;
  }): Promise<ReviewOverviewPayload> {
    await this.db.removeReworkItem(params.reworkItemId);
    return this.getReviewOverview({ sessionId: params.sessionId });
  }


  async updateHumanVerdict(params: {
    sessionId: string;
    verdict: HumanVerdict;
  }): Promise<ReviewOverviewPayload> {
    await this.db.updateHumanVerdict(params.sessionId, params.verdict);
    return this.getReviewOverview({ sessionId: params.sessionId });
  }


  async buildReworkPrompt(params: {
    sessionId: string;
    roundId: string;
  }): Promise<{ markdown: string; itemCount: number }> {
    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    return buildStructuredReworkPrompt({
      session: overview.session,
      roundNumber: overview.activeRound.roundNumber,
      domains: overview.domains,
      blocksState: overview.blocksState,
      filesMeta: overview.filesMeta,
      reworkItems: overview.reworkItems,
      findings: overview.findings,
      rejectedAssumptions:
        overview.semanticReport?.staleStatus === 'fresh'
          ? overview.semanticReport.payload.assumptions.filter((a) => a.decision === 'rejected')
          : [],
    });
  }

  async getZoneStudioData(sessionId: string): Promise<{
    config: ZoneConfigV1;
    repoFiles: string[];
    hasRepoConfigFile: boolean;
  }> {
    const bundle = await this.db.getSessionBundle(sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${sessionId}`);

    const resolved = await this.resolveEffectiveZoneConfig(
      bundle.repository,
      bundle.target.worktreePath,
    );
    const repoFiles = await this.git.listProjectFiles(bundle.target.worktreePath, 5000);
    return {
      config: bundle.session.policySnapshot.config,
      repoFiles,
      hasRepoConfigFile: resolved.hasRepoConfigFile,
    };
  }

  /** 保存两级区片配置：默认仅存应用本地 DB（零污染），仅在用户显式勾选导出时写入目标仓库 */
  async saveZoneConfig(params: {
    sessionId: string;
    config: ZoneConfigV1;
    exportToRepo: boolean;
  }): Promise<ReviewOverviewPayload> {
    const validated = ZoneConfigV1Schema.parse(params.config);
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${params.sessionId}`);

    await this.db.saveLocalZoneConfig(bundle.repository.id, validated);
    const nextPolicy = this.buildPolicySnapshot(
      validated,
      params.exportToRepo ? 'repo_file' : 'local_override',
    );
    await this.db.updateSessionPolicySnapshot(params.sessionId, nextPolicy);

    if (params.exportToRepo) {
      const targetFile = path.join(bundle.target.worktreePath, '.ai-review', 'zones.json');
      await fs.mkdir(path.dirname(targetFile), { recursive: true });
      await fs.writeFile(targetFile, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
    }

    return this.getReviewOverview({ sessionId: params.sessionId });
  }


  async getStorageStats(): Promise<StorageStats> {
    const [counts, casStats] = await Promise.all([
      this.db.getBasicCounts(),
      this.cas.getDiskStats(),
    ]);
    return {
      dbPath: this.db.dbPath,
      casDir: this.cas.objectsDir,
      sqliteEngine: 'node:sqlite',
      sessionCount: counts.sessionCount,
      snapshotCount: counts.snapshotCount,
      casObjectCount: casStats.objectCount,
      casTotalBytes: casStats.totalBytes,
    };
  }

  async cleanupWorkspaceSnapshots(workspaceId: string): Promise<{ removedCasObjects: number; freedBytes: number }> {
    const referenced = await this.db.cleanupWorkspaceHistory(workspaceId);
    const gc = await this.cas.collectGarbage(referenced);
    return { removedCasObjects: gc.removedCount, freedBytes: gc.freedBytes };
  }

  async toggleWorkspacePersistence(params: {
    workspaceId: string;
    disablePersistence: boolean;
  }): Promise<Workspace> {
    return this.db.toggleWorkspacePersistence(params.workspaceId, params.disablePersistence);
  }

  /* ==================== Phase 3: 外部 Agent 协议与直连 LLM 管道 ==================== */

  /** 生成带快照 Provenance 与脱敏代码 Diff 的外部 Agent 审查 Prompt */
  async buildAgentReviewPrompt(params: {
    sessionId: string;
    roundId: string;
  }): Promise<{
    prompt: string;
    totalRedactions: number;
    excludedFileCount: number;
    provenance: AnalysisProvenance;
  }> {
    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    const built = await buildBudgetedSemanticPrompt({
      overview,
      detailLookup: {
        getDetail: (filePath) =>
          this.getFileDiffDetail({
            sessionId: overview.session.id,
            roundId: overview.activeRound.id,
            compareMode: overview.compareMode,
            targetId: overview.target.id,
            filePath,
          }),
      },
      providerLabel: 'External AI Agent',
      maxInputTokens: 32_000,
    });

    return {
      prompt: `${built.systemPrompt}\n\n${built.userPrompt}`,
      totalRedactions: built.totalRedactions,
      excludedFileCount: built.excludedFiles.length,
      provenance: built.provenance,
    };
  }

  /** 导入外部 Agent JSON 报告（严格 Zod 校验 + Provenance 防过期检查 + 路径存在性核验） */
  async importExternalAgentReport(params: {
    sessionId: string;
    roundId: string;
    rawJson: string;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }> {
    const payload = parseAndValidateSemanticJson(params.rawJson);
    const currentOverview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });

    const freshness = evaluateProvenanceFreshness({
      provenance: payload.provenance,
      expectedSessionId: currentOverview.session.id,
      expectedSnapshotId: currentOverview.activeRound.snapshotId,
      expectedDiffDigest: currentOverview.currentDiffDigest,
      expectedPolicyDigest: currentOverview.session.policySnapshot.configDigest,
    });

    const report: StoredSemanticReport = {
      id: newId('sem'),
      sessionId: currentOverview.session.id,
      roundId: currentOverview.activeRound.id,
      source: 'external_agent',
      staleStatus: freshness.staleStatus,
      staleReason: freshness.staleReason,
      unverifiedPathCount: 0,
      payload,
      importedAt: new Date().toISOString(),
    };

    const verified = buildVerifiedSemanticFindings({
      report,
      targetId: currentOverview.target.id,
      filesMeta: currentOverview.filesMeta,
    });
    report.unverifiedPathCount = verified.unverifiedPathCount;

    await this.db.saveSemanticReport(report);
    const updatedOverview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    return { overview: updatedOverview, report };
  }

  /** 对 AI 隐式假设招供单做出人工表态（确认/驳回，驳回可选一键加入返工清单） */
  async updateAssumptionDecision(params: {
    sessionId: string;
    reportId: string;
    assumptionId: string;
    decision: AIAssumptionItem['decision'];
    addToReworkIfRejected?: boolean;
  }): Promise<ReviewOverviewPayload> {
    const report = await this.db.getSemanticReportById(params.reportId);
    if (!report || report.sessionId !== params.sessionId) {
      throw new Error('未找到对应的语义审查报告');
    }

    let targetAssumption: AIAssumptionItem | undefined;
    const nextAssumptions = report.payload.assumptions.map((item) => {
      if (item.id === params.assumptionId) {
        targetAssumption = { ...item, decision: params.decision };
        return targetAssumption;
      }
      return item;
    });

    await this.db.saveSemanticReport({
      ...report,
      payload: {
        ...report.payload,
        assumptions: nextAssumptions,
      },
    });

    if (params.decision === 'rejected' && params.addToReworkIfRejected && targetAssumption) {
      const bundle = await this.db.getSessionBundle(params.sessionId);
      if (bundle) {
        await this.db.addReworkItem({
          id: newId('rw'),
          sessionId: params.sessionId,
          roundId: report.roundId,
          targetId: bundle.target.id,
          blockId: null,
          filePath: targetAssumption.relatedFiles[0] ?? null,
          reasonCategory: 'requirement_gap',
          instruction: `驳回 AI 隐式假设「${targetAssumption.assumption}」：${targetAssumption.riskIfWrong}`,
          status: 'open',
          createdAt: new Date().toISOString(),
        });
      }
    }

    return this.getReviewOverview({ sessionId: params.sessionId });
  }

  /** 对 AI 隐式决策拍板卡做出人工表态（同意方案，或要求改方案并自动加入修改池） */
  async updateDecisionChoice(params: {
    sessionId: string;
    reportId: string;
    decisionId: string;
    decision: AIDecisionItem['decision'];
    overrideNote?: string;
    addToFixPool?: boolean;
  }): Promise<ReviewOverviewPayload> {
    const report = await this.db.getSemanticReportById(params.reportId);
    if (!report || report.sessionId !== params.sessionId) {
      throw new Error('未找到对应的决策简报');
    }

    let targetDecision: AIDecisionItem | undefined;
    const nextDecisions = (report.payload.decisions ?? []).map((item) => {
      if (item.id === params.decisionId) {
        targetDecision = {
          ...item,
          decision: params.decision,
          overrideNote: params.overrideNote?.trim() || item.overrideNote,
        };
        return targetDecision;
      }
      return item;
    });

    await this.db.saveSemanticReport({
      ...report,
      payload: {
        ...report.payload,
        decisions: nextDecisions,
      },
    });

    if (
      params.decision === 'override_requested' &&
      params.addToFixPool !== false &&
      targetDecision
    ) {
      const bundle = await this.db.getSessionBundle(params.sessionId);
      if (bundle) {
        const overrideText = params.overrideNote?.trim();
        const instruction = overrideText
          ? `【修改 AI 决策：${targetDecision.topic}】当前方案为「${targetDecision.aiChoice}」，请改为：${overrideText}`
          : `【修改 AI 决策：${targetDecision.topic}】当前方案「${targetDecision.aiChoice}」存在权衡隐患（${targetDecision.tradeoff}），请调整为更稳妥的实现`;
        await this.db.addReworkItem({
          id: newId('rw'),
          sessionId: params.sessionId,
          roundId: report.roundId,
          targetId: bundle.target.id,
          blockId: null,
          filePath: targetDecision.evidenceFile ?? null,
          lineRange: targetDecision.evidenceLine ? `L${targetDecision.evidenceLine}` : undefined,
          reasonCategory: 'requirement_gap',
          instruction,
          status: 'open',
          createdAt: new Date().toISOString(),
        });
      }
    }

    return this.getReviewOverview({ sessionId: params.sessionId, roundId: report.roundId });
  }

  /** 审完决策简报后一键「整批放行」：无需逐个文件点认可，直接结案本轮全部文件并标为通过 */
  async approveAllFilesInRound(params: {
    sessionId: string;
    roundId: string;
    note?: string;
  }): Promise<ReviewOverviewPayload> {
    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    const now = new Date().toISOString();
    const note = params.note?.trim() || '已通过决策简报整批放行';

    for (const file of overview.filesMeta) {
      await this.db.upsertDecision({
        id: newId('dec'),
        sessionId: params.sessionId,
        roundId: params.roundId,
        targetId: overview.target.id,
        filePath: file.path,
        status: 'accepted',
        note,
        contentFingerprint: file.contentFingerprint,
        anchorStatus: 'exact',
        updatedAt: now,
      });
    }

    for (const fnd of overview.findings) {
      if (
        !fnd.anchor ||
        !fnd.filePath ||
        fnd.lifecycleStatus === 'resolved' ||
        fnd.lifecycleStatus === 'dismissed' ||
        fnd.lifecycleStatus === 'risk_accepted'
      ) {
        continue;
      }
      await this.db.upsertFindingState({
        id: newId('fst'),
        sessionId: params.sessionId,
        roundId: params.roundId,
        anchorKey: fnd.anchor.anchorKey,
        ruleId: fnd.ruleId,
        targetId: fnd.targetId,
        filePath: fnd.filePath,
        symbolPath: fnd.anchor.symbolPath,
        normalizedSnippetHash: fnd.anchor.normalizedSnippetHash,
        contextHash: fnd.anchor.contextHash,
        lineNumber: fnd.lineNumber,
        lifecycleStatus: 'resolved',
        humanNote: note,
        updatedAt: now,
      });
    }

    await this.db.updateHumanVerdict(params.sessionId, 'approved');
    return this.getReviewOverview({ sessionId: params.sessionId, roundId: params.roundId });
  }

  /**
   * 红蓝对抗双 AI 深度审查：
   * - 红方 AI（挑刺找硬伤 + 提炼行为图/决策卡/契约/验收场景）
   * - 蓝方 AI（对照真实 Diff 逐条核验红方质疑，毙掉误报与噪音，只留实证硬伤）
   */
  async executeAdversarialCliReview(params: {
    sessionId: string;
    roundId: string;
    redToolId: LocalCliToolId;
    blueToolId: LocalCliToolId;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${params.sessionId}`);

    const redSpec = getLocalCliToolSpec(params.redToolId);
    const blueSpec = getLocalCliToolSpec(params.blueToolId);

    let redBinary: string = params.redToolId;
    let blueBinary: string = params.blueToolId;
    if (!this.localCliExecutor) {
      const tools = await detectInstalledCliTools();
      const redMatch = tools.find((t) => t.id === params.redToolId);
      if (!redMatch?.installed || !redMatch.binaryPath) {
        throw new Error(`红方未检测到 ${redSpec.displayName}。安装方式：${redSpec.installHint}`);
      }
      const blueMatch = tools.find((t) => t.id === params.blueToolId);
      if (!blueMatch?.installed || !blueMatch.binaryPath) {
        throw new Error(`蓝方未检测到 ${blueSpec.displayName}。安装方式：${blueSpec.installHint}`);
      }
      redBinary = redMatch.binaryPath;
      blueBinary = blueMatch.binaryPath;
    }

    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    const combinedLabel = `红蓝对抗 (${redSpec.displayName.replace(' (本机官方)', '')} × ${blueSpec.displayName.replace(' (本机官方)', '')})`;
    const built = await buildBudgetedSemanticPrompt({
      overview,
      detailLookup: {
        getDetail: (filePath) =>
          this.getFileDiffDetail({
            sessionId: overview.session.id,
            roundId: overview.activeRound.id,
            compareMode: overview.compareMode,
            targetId: overview.target.id,
            filePath,
          }),
      },
      providerLabel: combinedLabel,
      maxInputTokens: 32_000,
      enableRedaction: false,
    });

    const resolveExtraEnv = async (toolId: LocalCliToolId) => {
      if (toolId === 'dsh' && !process.env.DEEPSEEK_API_KEY) {
        const key = await this.credentialStore.resolveOptionalApiKey('deepseek-direct');
        if (key) return { DEEPSEEK_API_KEY: key };
      }
      return undefined;
    };

    const prevCtrl = this.activeLlmAbortControllers.get(params.sessionId);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.activeLlmAbortControllers.set(params.sessionId, controller);

    try {
      // 第一轮：红方全力挑刺并产出结构化决策简报
      const redResult = await executeLocalCliStructuredReview({
        toolId: params.redToolId,
        binaryPath: redBinary,
        repoPath: bundle.target.worktreePath,
        systemPrompt: built.systemPrompt,
        userPrompt: built.userPrompt,
        extraEnv: await resolveExtraEnv(params.redToolId),
        signal: controller.signal,
        executor: this.localCliExecutor,
      });

      const redProposedFindings = redResult.payload.findings.length;
      const blueUserPrompt = [
        '## 红方 AI 候选审查报告（请逐条对照真实 Diff 核验，剔除误报与风格废话，补全 adversarialMeta 字段）',
        '```json',
        JSON.stringify(redResult.payload, null, 2),
        '```',
        '',
        '请补充以下字段到最终输出 JSON 的顶层：',
        `"adversarialMeta": { "redLabel": "${redSpec.displayName.replace(' (本机官方)', '')}", "blueLabel": "${blueSpec.displayName.replace(' (本机官方)', '')}", "redProposedFindings": ${redProposedFindings}, "blueDismissedNoise": 0, "confirmedHardBugs": 0, "debateSummary": "1-2句话总结红方提出几条质疑、蓝方核验毙掉哪些误报、最终实证保留哪些真硬伤" }`,
        '',
        built.userPrompt,
      ].join('\n');

      // 第二轮：蓝方裁判核验去噪
      const blueResult = await executeLocalCliStructuredReview({
        toolId: params.blueToolId,
        binaryPath: blueBinary,
        repoPath: bundle.target.worktreePath,
        systemPrompt: ADVERSARIAL_BLUE_SYSTEM_PROMPT,
        userPrompt: blueUserPrompt,
        extraEnv: await resolveExtraEnv(params.blueToolId),
        signal: controller.signal,
        executor: this.localCliExecutor,
      });

      const confirmedHardBugs = blueResult.payload.findings.length;
      const dismissedNoise = Math.max(0, redProposedFindings - confirmedHardBugs);
      const redShort = redSpec.displayName.replace(' (本机官方)', '');
      const blueShort = blueSpec.displayName.replace(' (本机官方)', '');

      const pinnedPayload = {
        ...blueResult.payload,
        // 若蓝方精简时丢掉了行为图或决策卡，自动回退保留红方已提炼的成果
        behaviorChanges:
          blueResult.payload.behaviorChanges && blueResult.payload.behaviorChanges.length > 0
            ? blueResult.payload.behaviorChanges
            : (redResult.payload.behaviorChanges ?? []),
        decisions:
          blueResult.payload.decisions && blueResult.payload.decisions.length > 0
            ? blueResult.payload.decisions
            : (redResult.payload.decisions ?? []),
        contractSeams:
          blueResult.payload.contractSeams && blueResult.payload.contractSeams.length > 0
            ? blueResult.payload.contractSeams
            : (redResult.payload.contractSeams ?? []),
        scenarioProofs:
          blueResult.payload.scenarioProofs && blueResult.payload.scenarioProofs.length > 0
            ? blueResult.payload.scenarioProofs
            : (redResult.payload.scenarioProofs ?? []),
        adversarialMeta: {
          redLabel: redShort,
          blueLabel: blueShort,
          redProposedFindings,
          blueDismissedNoise: blueResult.payload.adversarialMeta?.blueDismissedNoise ?? dismissedNoise,
          confirmedHardBugs,
          debateSummary:
            blueResult.payload.adversarialMeta?.debateSummary ||
            `红方 (${redShort}) 提出 ${redProposedFindings} 项质疑，蓝方 (${blueShort}) 对照源码核验过滤 ${dismissedNoise} 项误报，实证确认 ${confirmedHardBugs} 项硬伤。`,
        },
        provenance: {
          ...built.provenance,
          providerLabel: combinedLabel,
          generatedAt: new Date().toISOString(),
        },
      };

      const currentOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      const freshness = evaluateProvenanceFreshness({
        provenance: pinnedPayload.provenance,
        expectedSessionId: currentOverview.session.id,
        expectedSnapshotId: currentOverview.activeRound.snapshotId,
        expectedDiffDigest: currentOverview.currentDiffDigest,
        expectedPolicyDigest: currentOverview.session.policySnapshot.configDigest,
      });

      const report: StoredSemanticReport = {
        id: newId('sem'),
        sessionId: currentOverview.session.id,
        roundId: currentOverview.activeRound.id,
        source: 'external_agent',
        staleStatus: freshness.staleStatus,
        staleReason: freshness.staleReason,
        unverifiedPathCount: 0,
        payload: pinnedPayload,
        importedAt: new Date().toISOString(),
      };

      const verified = buildVerifiedSemanticFindings({
        report,
        targetId: currentOverview.target.id,
        filesMeta: currentOverview.filesMeta,
      });
      report.unverifiedPathCount = verified.unverifiedPathCount;

      await this.db.saveSemanticReport(report);
      const updatedOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      return { overview: updatedOverview, report };
    } finally {
      if (this.activeLlmAbortControllers.get(params.sessionId) === controller) {
        this.activeLlmAbortControllers.delete(params.sessionId);
      }
    }
  }

  listLlmProviders(): Promise<LLMProviderConfig[]> {
    return this.credentialStore.listPublicConfigs();
  }

  saveLlmProvider(params: {
    config: Omit<LLMProviderConfig, 'hasApiKeyConfigured' | 'apiKeyHint'>;
    apiKey?: string;
    clearApiKey?: boolean;
  }): Promise<LLMProviderConfig[]> {
    return this.credentialStore.saveProvider(params);
  }

  async testLlmProviderConnection(providerId: string): Promise<{
    ok: boolean;
    latencyMs?: number;
    message: string;
  }> {
    try {
      const { config, apiKey } = await this.credentialStore.resolveForExecution(providerId);
      const adapter = this.llmRegistry.get(config.kind);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        return await adapter.testConnection(config, apiKey, controller.signal);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** 第一步（可选）：生成发送内容与费用预算预览 */
  async prepareLlmSendPreview(params: {
    sessionId: string;
    roundId: string;
    providerId: string;
    enableRedaction?: boolean;
  }): Promise<LlmSendPreview> {
    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    const providers = await this.credentialStore.listPublicConfigs();
    const provider = providers.find((p) => p.id === params.providerId);
    if (!provider) {
      throw new Error(`未找到大模型 Provider: ${params.providerId}`);
    }
    const usage = await this.db.getSessionLlmUsage(params.sessionId);

    const { preview, bundle } = await buildLlmSendPreview({
      overview,
      detailLookup: {
        getDetail: (filePath) =>
          this.getFileDiffDetail({
            sessionId: overview.session.id,
            roundId: overview.activeRound.id,
            compareMode: overview.compareMode,
            targetId: overview.target.id,
            filePath,
          }),
      },
      provider,
      sessionSpentUsd: usage.totalEstimatedUsd,
      enableRedaction: params.enableRedaction ?? false,
    });

    this.pendingLlmPreviews.set(preview.previewId, {
      sessionId: params.sessionId,
      roundId: params.roundId,
      providerId: params.providerId,
      preview,
      bundle,
    });
    return preview;
  }

  /** 执行直连大模型分析：支持一键直跑（不传 previewId）或基于预览确认执行，始终保留费用上限护栏 */
  async executeLlmSemanticAnalysis(params: {
    sessionId: string;
    roundId: string;
    providerId: string;
    previewId?: string;
    userConfirmedPrivacy?: boolean;
    enableRedaction?: boolean;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }> {
    if (params.userConfirmedPrivacy === false) {
      throw new Error('未经用户明确审阅脱敏预览并勾选确认，已阻止向外部模型发送源代码');
    }

    let previewId = params.previewId;
    if (!previewId) {
      const builtPreview = await this.prepareLlmSendPreview({
        sessionId: params.sessionId,
        roundId: params.roundId,
        providerId: params.providerId,
        enableRedaction: params.enableRedaction ?? false,
      });
      previewId = builtPreview.previewId;
    }

    const staged = this.pendingLlmPreviews.get(previewId);
    if (
      !staged ||
      staged.sessionId !== params.sessionId ||
      staged.roundId !== params.roundId ||
      staged.providerId !== params.providerId
    ) {
      throw new Error('发送预览已失效或与当前快照不匹配，请重试');
    }

    if (staged.preview.budgetExceededReason) {
      throw new Error(`触发费用上限护栏，已中止发送：${staged.preview.budgetExceededReason}`);
    }

    const { config, apiKey } = await this.credentialStore.resolveForExecution(params.providerId);
    const adapter = this.llmRegistry.get(config.kind);

    // 取消该会话先前尚未完成的旧请求
    const prevCtrl = this.activeLlmAbortControllers.get(params.sessionId);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.activeLlmAbortControllers.set(params.sessionId, controller);

    try {
      const result = await executeStructuredLlmReview({
        adapter,
        config,
        apiKey,
        systemPrompt: staged.bundle.systemPrompt,
        userPrompt: staged.bundle.userPrompt,
        signal: controller.signal,
      });

      this.pendingLlmPreviews.delete(previewId);

      // 落盘真实用量与估算费用账本
      await this.db.recordLlmUsage({
        id: newId('usg'),
        sessionId: params.sessionId,
        providerId: config.id,
        model: config.model,
        inputTokens: result.inputTokens || staged.preview.estimatedInputTokens,
        outputTokens: result.outputTokens,
        estimatedUsd: result.estimatedCostUsd,
        createdAt: new Date().toISOString(),
      });

      const currentOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      // 确保强制绑定本次发送预览对应的真实快照 Provenance（防模型篡改 provenance 字段）
      const pinnedPayload = {
        ...result.payload,
        provenance: {
          ...staged.bundle.provenance,
          generatedAt: new Date().toISOString(),
        },
      };

      const freshness = evaluateProvenanceFreshness({
        provenance: pinnedPayload.provenance,
        expectedSessionId: currentOverview.session.id,
        expectedSnapshotId: currentOverview.activeRound.snapshotId,
        expectedDiffDigest: currentOverview.currentDiffDigest,
        expectedPolicyDigest: currentOverview.session.policySnapshot.configDigest,
      });

      const report: StoredSemanticReport = {
        id: newId('sem'),
        sessionId: currentOverview.session.id,
        roundId: currentOverview.activeRound.id,
        source: 'llm_provider',
        staleStatus: freshness.staleStatus,
        staleReason: freshness.staleReason,
        unverifiedPathCount: 0,
        payload: pinnedPayload,
        importedAt: new Date().toISOString(),
      };

      const verified = buildVerifiedSemanticFindings({
        report,
        targetId: currentOverview.target.id,
        filesMeta: currentOverview.filesMeta,
      });
      report.unverifiedPathCount = verified.unverifiedPathCount;

      await this.db.saveSemanticReport(report);
      const updatedOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      return { overview: updatedOverview, report };
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error('已取消本次直连大模型请求（注意：远端服务若已开始生成，可能仍会产生部分计费）');
      }
      throw err;
    } finally {
      if (this.activeLlmAbortControllers.get(params.sessionId) === controller) {
        this.activeLlmAbortControllers.delete(params.sessionId);
      }
    }
  }

  /** 探测本机已安装的官方 AI CLI（Codex / Antigravity agy / DeepSeek dsh / 其他 Claude Code） */
  listLocalCliTools(): Promise<LocalCliToolStatus[]> {
    return detectInstalledCliTools();
  }

  /** 本机官方 CLI 审查预览（默认直接发送完整代码 Diff，不强制脱敏） */
  async prepareLocalCliPreview(params: {
    sessionId: string;
    roundId: string;
    toolId: LocalCliToolId;
    enableRedaction?: boolean;
  }): Promise<LocalCliSendPreview> {
    const spec = getLocalCliToolSpec(params.toolId);
    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    const built = await buildBudgetedSemanticPrompt({
      overview,
      detailLookup: {
        getDetail: (filePath) =>
          this.getFileDiffDetail({
            sessionId: overview.session.id,
            roundId: overview.activeRound.id,
            compareMode: overview.compareMode,
            targetId: overview.target.id,
            filePath,
          }),
      },
      providerLabel: spec.displayName,
      maxInputTokens: 32_000,
      enableRedaction: params.enableRedaction ?? false,
    });

    const preview: LocalCliSendPreview = {
      previewId: newId('cliprev'),
      toolId: params.toolId,
      toolDisplayName: spec.displayName,
      commandSummary: spec.commandSummary,
      includedFiles: built.includedFiles,
      excludedFiles: built.excludedFiles,
      totalRedactions: built.totalRedactions,
      redactionCategories: built.redactionCategories,
      estimatedInputTokens: built.estimatedInputTokens,
      redactedPromptPreview: `${built.systemPrompt}\n\n${built.userPrompt}`,
      privacyDisclaimer:
        '通过本机已安装的官方 CLI 无头只读模式在后台审查上述代码变更，不修改本地仓库、不抢占前台焦点。',
    };

    this.pendingCliPreviews.set(preview.previewId, {
      sessionId: params.sessionId,
      roundId: params.roundId,
      toolId: params.toolId,
      preview,
      bundle: built,
    });
    return preview;
  }

  /** 本机官方 CLI 审查执行：支持一键直跑（不传 previewId），后台只读执行并自动融合 JSON 审查结果 */
  async executeLocalCliSemanticAnalysis(params: {
    sessionId: string;
    roundId: string;
    toolId: LocalCliToolId;
    previewId?: string;
    userConfirmedPrivacy?: boolean;
    enableRedaction?: boolean;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }> {
    if (params.userConfirmedPrivacy === false) {
      throw new Error('未经用户明确审阅脱敏预览并确认，已阻止启动本机 CLI 审查');
    }

    let previewId = params.previewId;
    if (!previewId) {
      const builtPreview = await this.prepareLocalCliPreview({
        sessionId: params.sessionId,
        roundId: params.roundId,
        toolId: params.toolId,
        enableRedaction: params.enableRedaction ?? false,
      });
      previewId = builtPreview.previewId;
    }

    const staged = this.pendingCliPreviews.get(previewId);
    if (
      !staged ||
      staged.sessionId !== params.sessionId ||
      staged.roundId !== params.roundId ||
      staged.toolId !== params.toolId
    ) {
      throw new Error('预览已失效或与当前快照不匹配，请重试');
    }

    let binaryPath: string = params.toolId;
    if (!this.localCliExecutor) {
      const tools = await detectInstalledCliTools();
      const matched = tools.find((t) => t.id === params.toolId);
      if (!matched?.installed || !matched.binaryPath) {
        const spec = getLocalCliToolSpec(params.toolId);
        throw new Error(`本机未检测到 ${spec.displayName}。安装方式：${spec.installHint}`);
      }
      binaryPath = matched.binaryPath;
    }

    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${params.sessionId}`);

    const prevCtrl = this.activeLlmAbortControllers.get(params.sessionId);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.activeLlmAbortControllers.set(params.sessionId, controller);

    // 若使用 dsh 无头模式且宿主环境变量未设置 DEEPSEEK_API_KEY，自动复用用户在设置页保存的 DeepSeek API Key
    let extraEnv: Record<string, string> | undefined;
    if (params.toolId === 'dsh' && !process.env.DEEPSEEK_API_KEY) {
      const savedDeepSeekKey = await this.credentialStore.resolveOptionalApiKey('deepseek-direct');
      if (savedDeepSeekKey) {
        extraEnv = { DEEPSEEK_API_KEY: savedDeepSeekKey };
      }
    }

    try {
      const result = await executeLocalCliStructuredReview({
        toolId: params.toolId,
        binaryPath,
        repoPath: bundle.target.worktreePath,
        systemPrompt: staged.bundle.systemPrompt,
        userPrompt: staged.bundle.userPrompt,
        extraEnv,
        signal: controller.signal,
        executor: this.localCliExecutor,
      });

      this.pendingCliPreviews.delete(previewId);

      const currentOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });

      const pinnedPayload = {
        ...result.payload,
        provenance: {
          ...staged.bundle.provenance,
          generatedAt: new Date().toISOString(),
        },
      };

      const freshness = evaluateProvenanceFreshness({
        provenance: pinnedPayload.provenance,
        expectedSessionId: currentOverview.session.id,
        expectedSnapshotId: currentOverview.activeRound.snapshotId,
        expectedDiffDigest: currentOverview.currentDiffDigest,
        expectedPolicyDigest: currentOverview.session.policySnapshot.configDigest,
      });

      const report: StoredSemanticReport = {
        id: newId('sem'),
        sessionId: currentOverview.session.id,
        roundId: currentOverview.activeRound.id,
        source: 'external_agent',
        staleStatus: freshness.staleStatus,
        staleReason: freshness.staleReason,
        unverifiedPathCount: 0,
        payload: pinnedPayload,
        importedAt: new Date().toISOString(),
      };

      const verified = buildVerifiedSemanticFindings({
        report,
        targetId: currentOverview.target.id,
        filesMeta: currentOverview.filesMeta,
      });
      report.unverifiedPathCount = verified.unverifiedPathCount;

      await this.db.saveSemanticReport(report);
      const updatedOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      return { overview: updatedOverview, report };
    } finally {
      if (this.activeLlmAbortControllers.get(params.sessionId) === controller) {
        this.activeLlmAbortControllers.delete(params.sessionId);
      }
    }
  }

  /**
   * 携带审阅页面的修改意见与风险定位，调用本机官方 AI CLI 在当前仓库执行最小必要修复，
   * 修改落盘后自动捕获下一轮快照，供用户在审阅台立刻核验最新 Diff。
   */
  async executeLocalCliFix(params: ExecuteLocalCliFixInput): Promise<ExecuteLocalCliFixResult> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${params.sessionId}`);

    const spec = getLocalCliToolSpec(params.toolId);
    let binaryPath: string = params.toolId;
    if (!this.localCliExecutor) {
      const tools = await detectInstalledCliTools();
      const matched = tools.find((t) => t.id === params.toolId);
      if (!matched?.installed || !matched.binaryPath) {
        throw new Error(`本机未检测到 ${spec.displayName}。安装方式：${spec.installHint}`);
      }
      binaryPath = matched.binaryPath;
    }

    // 附带目标文件当前 Diff 片段，帮助 AI 精准定位修改点
    let diffExcerpt = '';
    try {
      const detail = await this.getFileDiffDetail({
        sessionId: params.sessionId,
        roundId: params.roundId,
        compareMode: 'round_delta',
        targetId: bundle.target.id,
        filePath: params.filePath,
      });
      if (detail.hunks.length > 0) {
        diffExcerpt = detail.hunks
          .map((h) =>
            [
              h.header,
              ...h.lines.map((l) => `${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.content}`),
            ].join('\n'),
          )
          .join('\n')
          .slice(0, 8000);
      }
    } catch {
      diffExcerpt = '';
    }

    // 若由带锚点的风险卡片触发，先将该条风险标记为“要求返工”，便于下一轮自动核验是否消除
    if (params.finding?.anchorKey && params.finding.normalizedSnippetHash && params.finding.contextHash) {
      try {
        await this.updateFindingStatus({
          sessionId: params.sessionId,
          roundId: params.roundId,
          anchorKey: params.finding.anchorKey,
          ruleId: params.finding.ruleId,
          targetId: bundle.target.id,
          filePath: params.filePath,
          symbolPath: params.finding.symbolPath,
          normalizedSnippetHash: params.finding.normalizedSnippetHash,
          contextHash: params.finding.contextHash,
          lineNumber: params.lineNumber ?? undefined,
          status: 'rework_requested',
          note: params.instruction,
        });
      } catch {
        // 不阻断主修改流程
      }
    }

    const locationLabel = params.lineNumber
      ? `${params.filePath} (约第 ${params.lineNumber} 行)`
      : params.filePath;

    const promptSections: string[] = [
      '你正在处理来自本地代码审查台的一条精准修改任务，请直接修改当前仓库中的目标代码。',
      '',
      `【目标文件】${locationLabel}`,
    ];

    if (params.finding) {
      promptSections.push(
        '',
        `【审查发现的问题】${params.finding.title}`,
        `- 观察到的事实：${params.finding.observableFact}`,
        `- 风险与修改建议：${params.finding.riskExplanation}`,
      );
    }

    promptSections.push(
      '',
      '【人工修改意见】',
      params.instruction.trim(),
    );

    if (diffExcerpt) {
      promptSections.push('', '【当前文件的相关 Diff 参考】', '```diff', diffExcerpt, '```');
    }

    promptSections.push(
      '',
      '【严格执行边界】',
      '1. 仅做解决上述问题所需的最小必要改动，不要顺手重构、格式化无关代码或修改无关文件。',
      '2. 严禁执行 git commit / git push / git reset / git checkout 等改变 Git 历史或分支的命令。',
      '3. 修改完成后，用简洁中文总结你修改了哪些文件、具体改了什么。',
    );

    let extraEnv: Record<string, string> | undefined;
    if (params.toolId === 'dsh' && !process.env.DEEPSEEK_API_KEY) {
      const savedDeepSeekKey = await this.credentialStore.resolveOptionalApiKey('deepseek-direct');
      if (savedDeepSeekKey) {
        extraEnv = { DEEPSEEK_API_KEY: savedDeepSeekKey };
      }
    }

    const prevCtrl = this.activeLlmAbortControllers.get(params.sessionId);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.activeLlmAbortControllers.set(params.sessionId, controller);

    try {
      const { replySummary } = await executeLocalCliWorkspaceFix({
        toolId: params.toolId,
        binaryPath,
        repoPath: bundle.target.worktreePath,
        prompt: promptSections.join('\n'),
        extraEnv,
        signal: controller.signal,
        executor: this.localCliExecutor,
      });

      // 检测磁盘工作区相对最新一轮快照是否真的产生了改动，避免生成空轮次
      const latestRound = bundle.rounds[bundle.rounds.length - 1];
      const latestSnapshot = await this.db.getSnapshotById(latestRound.snapshotId);
      const probeSnapshot = await this.snapshotService.captureWorktreeSnapshot({
        id: `probe_${Date.now()}`,
        targetId: bundle.target.id,
        repositoryId: bundle.target.repositoryId,
        worktreeId: bundle.target.worktreeId,
        worktreePath: bundle.target.worktreePath,
        label: 'fix_probe',
        persistToDisk: false,
      });

      let modifiedFiles: string[] = [];
      if (latestSnapshot) {
        const cmp = await this.snapshotService.compareSnapshots({
          targetId: bundle.target.id,
          worktreePath: bundle.target.worktreePath,
          fromSnapshot: latestSnapshot,
          toSnapshot: probeSnapshot,
          persistToDisk: false,
        });
        modifiedFiles = cmp.files.map((f) => f.path);
      }

      if (modifiedFiles.length > 0) {
        const nextOverview = await this.captureNextRound(params.sessionId);
        return {
          overview: nextOverview,
          toolId: params.toolId,
          toolDisplayName: spec.displayName,
          didModifyFiles: true,
          modifiedFiles,
          replySummary: replySummary.slice(0, 1200),
        };
      }

      const unchangedOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      return {
        overview: unchangedOverview,
        toolId: params.toolId,
        toolDisplayName: spec.displayName,
        didModifyFiles: false,
        modifiedFiles: [],
        replySummary: replySummary.slice(0, 1200),
      };
    } finally {
      if (this.activeLlmAbortControllers.get(params.sessionId) === controller) {
        this.activeLlmAbortControllers.delete(params.sessionId);
      }
    }
  }

  /**
   * 批量提交「修改池」中的全部修改意见，统一交由选定的本机官方 AI CLI 一次性修改，
   * 落盘后清空已提交的待改池并自动捕获下一轮快照供复核。
   */
  async executeLocalCliBatchFix(
    params: ExecuteLocalCliBatchFixInput,
  ): Promise<ExecuteLocalCliFixResult> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`Session 不存在: ${params.sessionId}`);

    const spec = getLocalCliToolSpec(params.toolId);
    let binaryPath: string = params.toolId;
    if (!this.localCliExecutor) {
      const tools = await detectInstalledCliTools();
      const matched = tools.find((t) => t.id === params.toolId);
      if (!matched?.installed || !matched.binaryPath) {
        throw new Error(`本机未检测到 ${spec.displayName}。安装方式：${spec.installHint}`);
      }
      binaryPath = matched.binaryPath;
    }

    const builtRework = await this.buildReworkPrompt({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    const extra = params.extraInstruction?.trim() ?? '';
    if (builtRework.itemCount === 0 && !extra) {
      throw new Error('修改池为空，请先在审阅台把需要修改的问题加入修改池');
    }

    const promptSections: string[] = [
      '你正在处理来自本地代码审查台「修改池」的一批汇总修改意见，请按清单逐项直接修改当前仓库中的对应代码。',
      '',
      builtRework.markdown,
    ];
    if (extra) {
      promptSections.push('', '## 额外整体要求', extra);
    }
    promptSections.push(
      '',
      '## 严格执行边界',
      '1. 严格按上述清单逐项完成最小必要修改，不要顺手重构或格式化无关文件。',
      '2. 严禁执行 git commit / git push / git reset / git checkout 等改变 Git 历史或分支的命令。',
      '3. 全部修改完成后，用简洁中文按条目汇总你修改了哪些文件、解决了什么问题。',
    );

    let extraEnv: Record<string, string> | undefined;
    if (params.toolId === 'dsh' && !process.env.DEEPSEEK_API_KEY) {
      const savedDeepSeekKey = await this.credentialStore.resolveOptionalApiKey('deepseek-direct');
      if (savedDeepSeekKey) {
        extraEnv = { DEEPSEEK_API_KEY: savedDeepSeekKey };
      }
    }

    const prevCtrl = this.activeLlmAbortControllers.get(params.sessionId);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.activeLlmAbortControllers.set(params.sessionId, controller);

    try {
      const { replySummary } = await executeLocalCliWorkspaceFix({
        toolId: params.toolId,
        binaryPath,
        repoPath: bundle.target.worktreePath,
        prompt: promptSections.join('\n'),
        extraEnv,
        signal: controller.signal,
        executor: this.localCliExecutor,
      });

      const latestRound = bundle.rounds[bundle.rounds.length - 1];
      const latestSnapshot = await this.db.getSnapshotById(latestRound.snapshotId);
      const probeSnapshot = await this.snapshotService.captureWorktreeSnapshot({
        id: `batch_probe_${Date.now()}`,
        targetId: bundle.target.id,
        repositoryId: bundle.target.repositoryId,
        worktreeId: bundle.target.worktreeId,
        worktreePath: bundle.target.worktreePath,
        label: 'batch_fix_probe',
        persistToDisk: false,
      });

      let modifiedFiles: string[] = [];
      if (latestSnapshot) {
        const cmp = await this.snapshotService.compareSnapshots({
          targetId: bundle.target.id,
          worktreePath: bundle.target.worktreePath,
          fromSnapshot: latestSnapshot,
          toSnapshot: probeSnapshot,
          persistToDisk: false,
        });
        modifiedFiles = cmp.files.map((f) => f.path);
      }

      if (modifiedFiles.length > 0) {
        await this.db.markOpenReworkItemsResolved(params.sessionId);
        const nextOverview = await this.captureNextRound(params.sessionId);
        return {
          overview: nextOverview,
          toolId: params.toolId,
          toolDisplayName: spec.displayName,
          didModifyFiles: true,
          modifiedFiles,
          submittedItemCount: builtRework.itemCount,
          replySummary: replySummary.slice(0, 1500),
        };
      }

      const unchangedOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      return {
        overview: unchangedOverview,
        toolId: params.toolId,
        toolDisplayName: spec.displayName,
        didModifyFiles: false,
        modifiedFiles: [],
        submittedItemCount: builtRework.itemCount,
        replySummary: replySummary.slice(0, 1500),
      };
    } finally {
      if (this.activeLlmAbortControllers.get(params.sessionId) === controller) {
        this.activeLlmAbortControllers.delete(params.sessionId);
      }
    }
  }

  async cancelLlmAnalysis(sessionId: string): Promise<boolean> {
    const ctrl = this.activeLlmAbortControllers.get(sessionId);
    if (!ctrl) return false;
    ctrl.abort();
    this.activeLlmAbortControllers.delete(sessionId);
    return true;
  }

  /* ==================== 审查简报一键转交 AI（复制 Prompt / 懒人代审 / 直接按报告修） ==================== */

  async buildReportHandoffPrompt(
    params: BuildReportHandoffInput,
  ): Promise<{ markdown: string; includedCount: number }> {
    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    return buildReportHandoffMarkdown({
      overview,
      mode: params.mode,
      sections: params.sections,
      extraInstruction: params.extraInstruction,
    });
  }

  /** 将当前审查报告按所选分块直接转交给指定本机官方 CLI（支持只读懒人代审或直接落盘修复） */
  async executeReportHandoffWithCli(
    params: ExecuteReportHandoffCliInput,
  ): Promise<ExecuteReportHandoffResult> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`未找到审查会话: ${params.sessionId}`);

    const spec = getLocalCliToolSpec(params.toolId);
    let binaryPath = spec.binaryName;
    if (!this.localCliExecutor) {
      const installed = await detectInstalledCliTools();
      const target = installed.find((t) => t.id === params.toolId);
      if (!target || !target.installed || !target.binaryPath) {
        throw new Error(`未检测到本机 ${spec.displayName}，请先安装并登录：${spec.installHint}`);
      }
      binaryPath = target.binaryPath;
    }

    const built = await this.buildReportHandoffPrompt({
      sessionId: params.sessionId,
      roundId: params.roundId,
      mode: params.mode,
      sections: params.sections,
      extraInstruction: params.extraInstruction,
    });

    if (built.includedCount === 0 && !params.extraInstruction?.trim()) {
      throw new Error('所选分块当前均无待处理条目，请勾选其他分块或输入补充要求');
    }

    let extraEnv: Record<string, string> | undefined;
    if (params.toolId === 'dsh' && !process.env.DEEPSEEK_API_KEY) {
      const savedDeepSeekKey = await this.credentialStore.resolveOptionalApiKey('deepseek-direct');
      if (savedDeepSeekKey) {
        extraEnv = { DEEPSEEK_API_KEY: savedDeepSeekKey };
      }
    }

    const prevCtrl = this.activeLlmAbortControllers.get(params.sessionId);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.activeLlmAbortControllers.set(params.sessionId, controller);

    try {
      if (params.mode === 'cli_triage') {
        const { replyText } = await executeLocalCliReadOnlyText({
          toolId: params.toolId,
          binaryPath,
          repoPath: bundle.target.worktreePath,
          prompt: built.markdown,
          extraEnv,
          signal: controller.signal,
          executor: this.localCliExecutor,
        });
        const triage = parseReportHandoffTriageReply({
          rawText: replyText,
          toolId: params.toolId,
          toolDisplayName: spec.displayName.replace(' (本机官方)', ''),
        });
        return { mode: 'cli_triage', triage };
      }

      // mode === 'cli_fix'：直接让选定 CLI 按勾选报告落盘修复，并自动抓取下一轮 Diff 供二审
      const { replySummary } = await executeLocalCliWorkspaceFix({
        toolId: params.toolId,
        binaryPath,
        repoPath: bundle.target.worktreePath,
        prompt: built.markdown,
        extraEnv,
        signal: controller.signal,
        executor: this.localCliExecutor,
      });

      const latestRound = bundle.rounds[bundle.rounds.length - 1];
      const latestSnapshot = await this.db.getSnapshotById(latestRound.snapshotId);
      const probeSnapshot = await this.snapshotService.captureWorktreeSnapshot({
        id: `handoff_probe_${Date.now()}`,
        targetId: bundle.target.id,
        repositoryId: bundle.target.repositoryId,
        worktreeId: bundle.target.worktreeId,
        worktreePath: bundle.target.worktreePath,
        label: 'handoff_fix_probe',
        persistToDisk: false,
      });

      let modifiedFiles: string[] = [];
      if (latestSnapshot) {
        const cmp = await this.snapshotService.compareSnapshots({
          targetId: bundle.target.id,
          worktreePath: bundle.target.worktreePath,
          fromSnapshot: latestSnapshot,
          toSnapshot: probeSnapshot,
          persistToDisk: false,
        });
        modifiedFiles = cmp.files.map((f) => f.path);
      }

      if (modifiedFiles.length > 0) {
        const nextOverview = await this.captureNextRound(params.sessionId);
        return {
          mode: 'cli_fix',
          fixResult: {
            overview: nextOverview,
            toolId: params.toolId,
            toolDisplayName: spec.displayName,
            didModifyFiles: true,
            modifiedFiles,
            submittedItemCount: built.includedCount,
            replySummary: replySummary.slice(0, 1500),
          },
        };
      }

      const unchangedOverview = await this.getReviewOverview({
        sessionId: params.sessionId,
        roundId: params.roundId,
      });
      return {
        mode: 'cli_fix',
        fixResult: {
          overview: unchangedOverview,
          toolId: params.toolId,
          toolDisplayName: spec.displayName,
          didModifyFiles: false,
          modifiedFiles: [],
          submittedItemCount: built.includedCount,
          replySummary: replySummary.slice(0, 1500),
        },
      };
    } finally {
      if (this.activeLlmAbortControllers.get(params.sessionId) === controller) {
        this.activeLlmAbortControllers.delete(params.sessionId);
      }
    }
  }

  /* ==================== 需求文档投喂、CLI 整理、留档与中途变更同步 ==================== */

  listRequirementDocs(repositoryId: string): Promise<RequirementDocDetail[]> {
    return this.requirementWorkflow.listDocsByRepo(repositoryId);
  }

  getRequirementDocDetail(docId: string): Promise<RequirementDocDetail> {
    return this.requirementWorkflow.getDocDetail(docId);
  }

  /** 初次投喂需求文档 -> CLI 整理留档 -> 可选自动绑定为当前审查会话基准 */
  async organizeRequirementWithCli(params: OrganizeRequirementInput): Promise<{
    detail: RequirementDocDetail;
    overview?: ReviewOverviewPayload;
  }> {
    const detail = await this.requirementWorkflow.organizeNewRequirement(params);
    if (params.sessionId && params.bindToSession !== false) {
      const overview = await this.bindRequirementDocToSession({
        sessionId: params.sessionId,
        docId: detail.doc.id,
        applyRecommendedBlocks: params.applyRecommendedBlocks,
      });
      return { detail, overview };
    }
    return { detail };
  }

  /** 中途需求变更 -> CLI 增量比对合并 -> 升级 vN+1 留档 -> 同步会话上下文与可选推入修改池 */
  async syncRequirementChangeWithCli(params: SyncRequirementChangeInput): Promise<{
    detail: RequirementDocDetail;
    overview?: ReviewOverviewPayload;
    addedReworkCount: number;
  }> {
    const detail = await this.requirementWorkflow.syncRequirementChange(params);
    let overview: ReviewOverviewPayload | undefined;
    let addedReworkCount = 0;

    if (params.sessionId) {
      const bundle = await this.db.getSessionBundle(params.sessionId);
      const isBoundOrRequested =
        params.syncToSession !== false &&
        Boolean(
          bundle &&
            (!bundle.session.taskScope.activeRequirementDocId ||
              bundle.session.taskScope.activeRequirementDocId === detail.doc.id),
        );

      if (bundle && isBoundOrRequested) {
        overview = await this.bindRequirementDocToSession({
          sessionId: params.sessionId,
          docId: detail.doc.id,
          applyRecommendedBlocks: params.applyRecommendedBlocks,
        });
      }

      if (bundle && params.pushChangesToRework) {
        const latestRound = bundle.rounds[bundle.rounds.length - 1];
        if (latestRound) {
          const pushed = await this.pushRequirementChangesToRework({
            sessionId: params.sessionId,
            roundId: latestRound.id,
            docId: detail.doc.id,
            version: detail.doc.currentVersion,
          });
          overview = pushed.overview;
          addedReworkCount = pushed.addedCount;
        }
      } else if (bundle && !overview) {
        overview = await this.getReviewOverview({ sessionId: params.sessionId });
      }
    }

    return { detail, overview, addedReworkCount };
  }

  /** 将某份需求留档绑定（或解绑）到当前审查会话，自动同步 requirementSummary 与可选区片白名单 */
  async bindRequirementDocToSession(params: {
    sessionId: string;
    docId: string | null;
    applyRecommendedBlocks?: boolean;
  }): Promise<ReviewOverviewPayload> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`未找到审查会话：${params.sessionId}`);

    if (!params.docId) {
      await this.db.updateTaskScope(params.sessionId, {
        ...bundle.session.taskScope,
        activeRequirementDocId: null,
        activeRequirementVersion: null,
      });
      return this.getReviewOverview({ sessionId: params.sessionId });
    }

    const detail = await this.requirementWorkflow.getDocDetail(params.docId);
    const formattedContext = formatRequirementForReviewContext(detail.doc, detail.latestRevision);
    const recommended = detail.latestRevision.spec.recommendedBlockIds;
    const nextAllowedBlocks =
      params.applyRecommendedBlocks && recommended.length > 0
        ? Array.from(new Set([...bundle.session.taskScope.allowedBlockIds, ...recommended]))
        : bundle.session.taskScope.allowedBlockIds;

    await this.db.updateTaskScope(params.sessionId, {
      allowedBlockIds: nextAllowedBlocks,
      requirementSummary: formattedContext,
      activeRequirementDocId: detail.doc.id,
      activeRequirementVersion: detail.doc.currentVersion,
    });

    return this.getReviewOverview({ sessionId: params.sessionId });
  }

  syncRequirementDocToRepoFile(params: {
    docId: string;
    repoRelPath?: string;
    disableAutoSync?: boolean;
  }): Promise<RequirementDocDetail> {
    return this.requirementWorkflow.syncDocToRepoFile(params);
  }

  getRequirementMarkdownForExport(params: {
    docId: string;
    version?: number;
  }): Promise<{ fileName: string; markdown: string }> {
    return this.requirementWorkflow.getRenderedMarkdown(params.docId, params.version);
  }

  /** 将某个需求版本中的中途变更条目（新增/修改/废弃）一键转入当前会话的修改池，驱动 AI 同步改代码 */
  async pushRequirementChangesToRework(params: {
    sessionId: string;
    roundId: string;
    docId: string;
    version?: number;
  }): Promise<{ overview: ReviewOverviewPayload; addedCount: number }> {
    const bundle = await this.db.getSessionBundle(params.sessionId);
    if (!bundle) throw new Error(`未找到审查会话：${params.sessionId}`);
    const detail = await this.requirementWorkflow.getDocDetail(params.docId);
    const rev =
      typeof params.version === 'number'
        ? detail.revisions.find((r) => r.version === params.version) ?? detail.latestRevision
        : detail.latestRevision;

    const entries = rev.spec.changeEntries;
    let addedCount = 0;

    if (entries.length > 0) {
      for (const entry of entries) {
        const tag =
          entry.changeType === 'added'
            ? '新增需求'
            : entry.changeType === 'modified'
              ? '需求变更'
              : '需求废弃';
        const matchedItem = rev.spec.items.find((i) => i.id === entry.itemId);
        const primaryBlockId = matchedItem?.affectedBlockIds[0] ?? null;
        const instructionParts = [
          `【${tag} · ${detail.doc.title} v${rev.version}】${entry.itemId} ${entry.title}`,
          entry.beforeSummary ? `改前：${entry.beforeSummary}` : '',
          entry.afterSummary ? `改后：${entry.afterSummary}` : '',
          `影响与改动要求：${entry.impactNote}`,
        ].filter(Boolean);

        await this.db.addReworkItem({
          id: newId('rwk'),
          sessionId: params.sessionId,
          roundId: params.roundId,
          targetId: bundle.target.id,
          blockId: primaryBlockId,
          filePath: null,
          reasonCategory: 'requirement_gap',
          instruction: instructionParts.join('；'),
          status: 'open',
          createdAt: new Date().toISOString(),
        });
        addedCount += 1;
      }
    } else if (rev.spec.changeSummary || rev.changeReason) {
      await this.db.addReworkItem({
        id: newId('rwk'),
        sessionId: params.sessionId,
        roundId: params.roundId,
        targetId: bundle.target.id,
        blockId: rev.spec.recommendedBlockIds[0] ?? null,
        filePath: null,
        reasonCategory: 'requirement_gap',
        instruction: `【需求同步 · ${detail.doc.title} v${rev.version}】${rev.spec.changeSummary || rev.changeReason}`,
        status: 'open',
        createdAt: new Date().toISOString(),
      });
      addedCount = 1;
    }

    const overview = await this.getReviewOverview({
      sessionId: params.sessionId,
      roundId: params.roundId,
    });
    return { overview, addedCount };
  }

  deleteRequirementDoc(docId: string): Promise<boolean> {
    return this.requirementWorkflow.deleteDoc(docId);
  }
}
