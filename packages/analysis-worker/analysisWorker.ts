/**
 * 独立静态分析 Worker 线程（ADR / P1-04）
 * 将 TS/JS AST 解析、影响面构建与静态风险规则隔离出 Electron 主进程，防止大型仓库分析卡顿界面。
 */
import { parentPort } from 'node:worker_threads';
import {
  AstResultCache,
  executeStaticAnalysisJob,
  type StaticAnalysisJobInput,
} from './analysisEngine';

interface WorkerJobRequest {
  jobId: number;
  payload: StaticAnalysisJobInput;
}

interface WorkerJobResponse {
  jobId: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

const astCache = new AstResultCache(1500);

parentPort?.on('message', (msg: WorkerJobRequest) => {
  const response: WorkerJobResponse = { jobId: msg.jobId, ok: true };
  try {
    response.result = executeStaticAnalysisJob(msg.payload, astCache);
  } catch (err) {
    response.ok = false;
    response.error = err instanceof Error ? err.message : String(err);
  }
  parentPort?.postMessage(response);
});
