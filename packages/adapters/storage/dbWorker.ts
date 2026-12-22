/**
 * 独立 SQLite 数据库 Worker（ADR-003 单写入者管理）
 * 将所有 SQLite 同步 IO 隔离出 Electron 主进程，避免高频交互卡顿。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { ReviewDatabaseCore } from './reviewDatabase';

interface WorkerRequest {
  reqId: number;
  method: string;
  args: unknown[];
}

interface WorkerResponse {
  reqId: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

const dbPath = (workerData as { dbPath: string }).dbPath;
const db = new ReviewDatabaseCore(dbPath);

// 白名单开放可调用方法，防止任意方法反射
const ALLOWED_METHODS = new Set<keyof ReviewDatabaseCore>([
  'upsertWorkspaceAndRepo',
  'listWorkspaces',
  'getWorkspaceById',
  'getRepositoryById',
  'getMainWorktreeByRepoId',
  'toggleWorkspacePersistence',
  'getLocalZoneConfig',
  'saveLocalZoneConfig',
  'createSessionWithInitialRound',
  'appendRound',
  'getSessionBundle',
  'getSnapshotById',
  'updateTaskScope',
  'updateSessionPolicySnapshot',
  'updateHumanVerdict',
  'upsertDecision',
  'listSessionDecisions',
  'addReworkItem',
  'removeReworkItem',
  'markOpenReworkItemsResolved',
  'listReworkItems',
  'upsertFindingState',
  'listSessionFindingStates',
  'saveSemanticReport',
  'getLatestSemanticReport',
  'getSemanticReportById',
  'recordLlmUsage',
  'getSessionLlmUsage',
  'cleanupWorkspaceHistory',
  'getAllReferencedCasHashes',
  'getBasicCounts',
  'saveRequirementDocWithRevision',
  'updateRequirementDocMeta',
  'listRequirementDocsByRepo',
  'getRequirementDocById',
  'listRequirementRevisions',
  'deleteRequirementDoc',
  'close',
]);

parentPort?.on('message', (msg: WorkerRequest) => {
  const response: WorkerResponse = { reqId: msg.reqId, ok: true };
  try {
    if (!ALLOWED_METHODS.has(msg.method as keyof ReviewDatabaseCore)) {
      throw new Error(`未授权的数据库方法调用: ${msg.method}`);
    }
    const fn = (db as unknown as Record<string, (...a: unknown[]) => unknown>)[msg.method];
    let result = fn.apply(db, msg.args);
    // Set 序列化为数组穿过消息边界
    if (result instanceof Set) {
      result = Array.from(result);
    }
    response.result = result;
  } catch (error) {
    response.ok = false;
    response.error = error instanceof Error ? error.message : String(error);
  }
  parentPort?.postMessage(response);
});
