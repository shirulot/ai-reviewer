/**
 * 独立静态分析 Worker 客户端门面
 * 支持：
 * 1. Worker 线程模式（Electron 桌面运行时）
 * 2. Direct 同线程模式（Vitest 单元测试快捷模式）
 * 3. 任务取消与过期丢弃（高频切换任务/轮次时避免旧分析结果覆盖新任务）
 */
import { Worker } from 'node:worker_threads';
import {
  AstResultCache,
  executeStaticAnalysisJob,
  type StaticAnalysisJobInput,
  type StaticAnalysisJobOutput,
} from './analysisEngine';

interface PendingJob {
  resolve: (value: StaticAnalysisJobOutput) => void;
  reject: (err: Error) => void;
  cancelled: boolean;
}

export class AnalysisWorkerClient {
  private readonly worker: Worker | null = null;
  private readonly directCache = new AstResultCache(1500);
  private nextJobId = 1;
  private latestJobByKey = new Map<string, number>();
  private readonly pending = new Map<number, PendingJob>();

  constructor(workerScriptPath?: string) {
    if (workerScriptPath) {
      this.worker = new Worker(workerScriptPath);
      this.worker.on(
        'message',
        (msg: { jobId: number; ok: boolean; result?: StaticAnalysisJobOutput; error?: string }) => {
          const entry = this.pending.get(msg.jobId);
          if (!entry) return;
          this.pending.delete(msg.jobId);
          if (entry.cancelled) {
            entry.reject(new Error('ANALYSIS_CANCELLED'));
            return;
          }
          if (msg.ok && msg.result) {
            entry.resolve(msg.result);
          } else {
            entry.reject(new Error(msg.error ?? '静态分析 Worker 执行失败'));
          }
        },
      );
      this.worker.on('error', (err) => {
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
      });
    }
  }

  /** 运行静态分析任务，若同一 scopeKey 有未完成旧任务则自动标记取消 */
  runAnalysis(scopeKey: string, payload: StaticAnalysisJobInput): Promise<StaticAnalysisJobOutput> {
    const prevJobId = this.latestJobByKey.get(scopeKey);
    if (prevJobId && this.pending.has(prevJobId)) {
      this.pending.get(prevJobId)!.cancelled = true;
    }

    if (!this.worker) {
      return Promise.resolve(executeStaticAnalysisJob(payload, this.directCache));
    }

    const jobId = this.nextJobId++;
    this.latestJobByKey.set(scopeKey, jobId);

    return new Promise<StaticAnalysisJobOutput>((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject, cancelled: false });
      this.worker!.postMessage({ jobId, payload });
    });
  }

  async close(): Promise<void> {
    for (const [, p] of this.pending) {
      p.cancelled = true;
    }
    this.pending.clear();
    if (this.worker) {
      await this.worker.terminate();
    }
  }
}
