/**
 * 数据库异步客户端门面
 * 支持两种模式：
 * 1. Worker 模式（Electron 桌面运行时默认）：隔离 SQLite 同步 IO 到独立单写入者 Worker 线程。
 * 2. Direct 模式（Vitest 单元测试快捷模式）：同线程直接委托给 ReviewDatabaseCore。
 */
import { Worker } from 'node:worker_threads';
import type {
  HumanVerdict,
  PolicySnapshot,
  Repository,
  RequirementDoc,
  RequirementRevision,
  ReviewDecision,
  ReviewRound,
  ReviewSession,
  ReworkItem,
  SessionLlmUsageSummary,
  SessionTarget,
  StoredFindingState,
  StoredSemanticReport,
  TargetSnapshot,
  TaskScope,
  Workspace,
  Worktree,
  ZoneConfigV1,
} from '@core/domain/types';
import { ReviewDatabaseCore } from './reviewDatabase';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class ReviewDatabaseClient {
  private readonly worker: Worker | null = null;
  private readonly direct: ReviewDatabaseCore | null = null;
  private nextReqId = 1;
  private readonly pending = new Map<number, PendingCall>();
  public readonly dbPath: string;

  constructor(params: { dbPath: string; workerScriptPath?: string }) {
    this.dbPath = params.dbPath;
    if (params.workerScriptPath) {
      this.worker = new Worker(params.workerScriptPath, {
        workerData: { dbPath: params.dbPath },
      });
      this.worker.on('message', (msg: { reqId: number; ok: boolean; result?: unknown; error?: string }) => {
        const entry = this.pending.get(msg.reqId);
        if (!entry) return;
        this.pending.delete(msg.reqId);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error ?? 'SQLite Worker 执行失败'));
        }
      });
      this.worker.on('error', (err) => {
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
      });
    } else {
      this.direct = new ReviewDatabaseCore(params.dbPath);
    }
  }

  private invoke<T>(method: keyof ReviewDatabaseCore, ...args: unknown[]): Promise<T> {
    if (this.direct) {
      const fn = (this.direct as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
      return Promise.resolve(fn.apply(this.direct, args) as T);
    }

    return new Promise<T>((resolve, reject) => {
      const reqId = this.nextReqId++;
      this.pending.set(reqId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.worker!.postMessage({ reqId, method, args });
    });
  }

  upsertWorkspaceAndRepo(params: {
    workspace: Workspace;
    repository: Repository;
    worktree: Worktree;
  }): Promise<{ workspace: Workspace; repository: Repository; worktree: Worktree }> {
    return this.invoke('upsertWorkspaceAndRepo', params);
  }

  listWorkspaces(): Promise<Array<{ workspace: Workspace; repository: Repository; latestSessionId?: string }>> {
    return this.invoke('listWorkspaces');
  }

  getWorkspaceById(id: string): Promise<Workspace | null> {
    return this.invoke('getWorkspaceById', id);
  }

  getRepositoryById(id: string): Promise<Repository | null> {
    return this.invoke('getRepositoryById', id);
  }

  getMainWorktreeByRepoId(repoId: string): Promise<Worktree | null> {
    return this.invoke('getMainWorktreeByRepoId', repoId);
  }

  toggleWorkspacePersistence(workspaceId: string, disablePersistence: boolean): Promise<Workspace> {
    return this.invoke('toggleWorkspacePersistence', workspaceId, disablePersistence);
  }

  getLocalZoneConfig(repositoryId: string): Promise<ZoneConfigV1 | null> {
    return this.invoke('getLocalZoneConfig', repositoryId);
  }

  saveLocalZoneConfig(repositoryId: string, config: ZoneConfigV1): Promise<void> {
    return this.invoke('saveLocalZoneConfig', repositoryId, config);
  }

  createSessionWithInitialRound(params: {
    session: ReviewSession;
    target: SessionTarget;
    baselineSnapshot: TargetSnapshot;
    round1Snapshot: TargetSnapshot;
    round1: ReviewRound;
  }): Promise<void> {
    return this.invoke('createSessionWithInitialRound', params);
  }

  appendRound(params: { snapshot: TargetSnapshot; round: ReviewRound }): Promise<void> {
    return this.invoke('appendRound', params);
  }

  getSessionBundle(sessionId: string): Promise<{
    workspace: Workspace;
    repository: Repository;
    session: ReviewSession;
    target: SessionTarget;
    rounds: ReviewRound[];
  } | null> {
    return this.invoke('getSessionBundle', sessionId);
  }

  getSnapshotById(snapshotId: string): Promise<TargetSnapshot | null> {
    return this.invoke('getSnapshotById', snapshotId);
  }

  updateTaskScope(sessionId: string, taskScope: TaskScope): Promise<void> {
    return this.invoke('updateTaskScope', sessionId, taskScope);
  }

  updateSessionPolicySnapshot(sessionId: string, policySnapshot: PolicySnapshot): Promise<void> {
    return this.invoke('updateSessionPolicySnapshot', sessionId, policySnapshot);
  }

  updateHumanVerdict(sessionId: string, verdict: HumanVerdict): Promise<void> {
    return this.invoke('updateHumanVerdict', sessionId, verdict);
  }

  upsertDecision(decision: ReviewDecision): Promise<void> {
    return this.invoke('upsertDecision', decision);
  }

  listSessionDecisions(sessionId: string): Promise<ReviewDecision[]> {
    return this.invoke('listSessionDecisions', sessionId);
  }

  addReworkItem(item: ReworkItem): Promise<void> {
    return this.invoke('addReworkItem', item);
  }

  removeReworkItem(reworkItemId: string): Promise<void> {
    return this.invoke('removeReworkItem', reworkItemId);
  }

  markOpenReworkItemsResolved(sessionId: string): Promise<void> {
    return this.invoke('markOpenReworkItemsResolved', sessionId);
  }

  listReworkItems(sessionId: string): Promise<ReworkItem[]> {
    return this.invoke('listReworkItems', sessionId);
  }

  upsertFindingState(state: StoredFindingState): Promise<void> {
    return this.invoke('upsertFindingState', state);
  }

  listSessionFindingStates(sessionId: string): Promise<StoredFindingState[]> {
    return this.invoke('listSessionFindingStates', sessionId);
  }

  saveSemanticReport(report: StoredSemanticReport): Promise<void> {
    return this.invoke('saveSemanticReport', report);
  }

  getLatestSemanticReport(sessionId: string): Promise<StoredSemanticReport | null> {
    return this.invoke('getLatestSemanticReport', sessionId);
  }

  getSemanticReportById(reportId: string): Promise<StoredSemanticReport | null> {
    return this.invoke('getSemanticReportById', reportId);
  }

  recordLlmUsage(entry: {
    id: string;
    sessionId: string;
    providerId: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedUsd: number;
    createdAt: string;
  }): Promise<void> {
    return this.invoke('recordLlmUsage', entry);
  }

  getSessionLlmUsage(sessionId: string): Promise<SessionLlmUsageSummary> {
    return this.invoke('getSessionLlmUsage', sessionId);
  }

  async cleanupWorkspaceHistory(workspaceId: string): Promise<Set<string>> {
    const raw = await this.invoke<string[] | Set<string>>('cleanupWorkspaceHistory', workspaceId);
    return raw instanceof Set ? raw : new Set(raw);
  }

  getBasicCounts(): Promise<{ sessionCount: number; snapshotCount: number }> {
    return this.invoke('getBasicCounts');
  }

  saveRequirementDocWithRevision(params: {
    doc: RequirementDoc;
    revision: RequirementRevision;
  }): Promise<void> {
    return this.invoke('saveRequirementDocWithRevision', params);
  }

  updateRequirementDocMeta(params: {
    docId: string;
    title?: string;
    status?: RequirementDoc['status'];
    repoArchiveRelPath?: string | null;
    localArchiveFilePath?: string;
    updatedAt: string;
  }): Promise<void> {
    return this.invoke('updateRequirementDocMeta', params);
  }

  listRequirementDocsByRepo(repositoryId: string): Promise<RequirementDoc[]> {
    return this.invoke('listRequirementDocsByRepo', repositoryId);
  }

  getRequirementDocById(docId: string): Promise<RequirementDoc | null> {
    return this.invoke('getRequirementDocById', docId);
  }

  listRequirementRevisions(docId: string): Promise<RequirementRevision[]> {
    return this.invoke('listRequirementRevisions', docId);
  }

  deleteRequirementDoc(docId: string): Promise<void> {
    return this.invoke('deleteRequirementDoc', docId);
  }

  async close(): Promise<void> {
    await this.invoke('close');
    if (this.worker) {
      await this.worker.terminate();
    }
  }
}
