/**
 * 不可变 Git 基线 + 私有 CAS 稀疏覆盖层快照存储（ADR-002）
 * 核心保障：
 * - 对目标 Git 仓库零写入、不碰暂存区、不执行 stash/commit/reset
 * - 分别记录暂存态 (indexEntries) 与工作区态 (workingEntries)，删除文件写墓碑
 * - 首次需要历史基线文件内容时按需从 Git Blob 复制进私有 CAS，保证审阅证据独立性
 * - 支持敏感项目 disablePersistence 模式（仅内存 CAS，不写磁盘）
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DiffEngine,
  RenameDetector,
} from '@core/diff/textDiff';
import {
  ExactHashRenameDetector,
  StandardTextDiffEngine,
} from '@core/diff/textDiff';
import type {
  FileChangeStatus,
  FileDiffDetail,
  SnapshotEntry,
  TargetSnapshot,
} from '@core/domain/types';
import { SafeGitAdapter } from '../git/safeGit';

export const MAX_CAS_FILE_BYTES = 4 * 1024 * 1024; // 4MB 单文件快照上限

export interface SnapshotStore {
  putObject(content: Buffer, persistToDisk: boolean): Promise<string>;
  getObject(hash: string): Promise<Buffer | null>;
  collectGarbage(referencedHashes: Set<string>): Promise<{ removedCount: number; freedBytes: number }>;
  getDiskStats(): Promise<{ objectCount: number; totalBytes: number }>;
}

export interface SnapshotDiffFileSummary {
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  additions: number;
  deletions: number;
  isBinary: boolean;
  isLockfile: boolean;
  isGenerated: boolean;
  isSkipped: boolean;
  skipReason?: string;
  contentFingerprint: string;
}

export interface SnapshotComparisonResult {
  files: SnapshotDiffFileSummary[];
  /** 用于按需取单文件详情 */
  resolveFileDetail: (filePath: string) => Promise<FileDiffDetail>;
}

export function sha256Buffer(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 私有内容寻址对象库（原子写入 tmp + rename，天然去重，支持内存模式） */
export class PrivateCasStore implements SnapshotStore {
  private readonly memoryFallback = new Map<string, Buffer>();
  public readonly objectsDir: string;

  constructor(objectsDir: string) {
    this.objectsDir = objectsDir;
  }

  private getObjectPath(hash: string): string {
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      throw new Error(`非法 CAS 对象哈希: ${hash}`);
    }
    return path.join(this.objectsDir, hash.slice(0, 2), hash);
  }

  async putObject(content: Buffer, persistToDisk: boolean): Promise<string> {
    const hash = sha256Buffer(content);
    if (!persistToDisk) {
      this.memoryFallback.set(hash, content);
      return hash;
    }

    const objPath = this.getObjectPath(hash);
    try {
      await fs.access(objPath);
      return hash; // 相同内容已存在，零重复 IO
    } catch {
      // 继续原子写入
    }

    const shardDir = path.dirname(objPath);
    await fs.mkdir(shardDir, { recursive: true });
    const tmpPath = `${objPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmpPath, content);
    await fs.rename(tmpPath, objPath);
    return hash;
  }

  async getObject(hash: string): Promise<Buffer | null> {
    const inMem = this.memoryFallback.get(hash);
    if (inMem) return inMem;

    const objPath = this.getObjectPath(hash);
    try {
      return await fs.readFile(objPath);
    } catch {
      return null;
    }
  }

  /** 回收未被任何有效快照引用的孤立 CAS 文件 */
  async collectGarbage(referencedHashes: Set<string>): Promise<{ removedCount: number; freedBytes: number }> {
    let removedCount = 0;
    let freedBytes = 0;

    let shards: string[] = [];
    try {
      shards = await fs.readdir(this.objectsDir);
    } catch {
      return { removedCount, freedBytes };
    }

    for (const shard of shards) {
      const shardDir = path.join(this.objectsDir, shard);
      let entries: string[] = [];
      try {
        entries = await fs.readdir(shardDir);
      } catch {
        continue;
      }

      for (const fileName of entries) {
        if (fileName.endsWith('.tmp') || !referencedHashes.has(fileName)) {
          const full = path.join(shardDir, fileName);
          try {
            const st = await fs.lstat(full);
            if (st.isFile()) {
              await fs.unlink(full);
              removedCount += 1;
              freedBytes += st.size;
            }
          } catch {
            // 忽略并发清理冲突
          }
        }
      }
    }

    return { removedCount, freedBytes };
  }

  async getDiskStats(): Promise<{ objectCount: number; totalBytes: number }> {
    let objectCount = 0;
    let totalBytes = 0;
    let shards: string[] = [];
    try {
      shards = await fs.readdir(this.objectsDir);
    } catch {
      return { objectCount, totalBytes };
    }

    for (const shard of shards) {
      const shardDir = path.join(this.objectsDir, shard);
      let files: string[] = [];
      try {
        files = await fs.readdir(shardDir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (file.endsWith('.tmp')) continue;
        try {
          const st = await fs.lstat(path.join(shardDir, file));
          if (st.isFile()) {
            objectCount += 1;
            totalBytes += st.size;
          }
        } catch {
          // 跳过瞬时文件
        }
      }
    }

    return { objectCount, totalBytes };
  }
}

interface ResolvedSnapshotFile {
  state: 'present' | 'deleted' | 'skipped' | 'absent';
  kind: 'file' | 'symlink' | 'gitlink';
  contentHash?: string;
  buffer: Buffer | null;
  skipReason?: string;
}

/** 稀疏快照捕获与双快照差异计算服务 */
export class SnapshotService {
  private readonly git: SafeGitAdapter;
  private readonly cas: SnapshotStore;
  private readonly diffEngine: DiffEngine;
  private readonly renameDetector: RenameDetector;

  constructor(params: {
    git?: SafeGitAdapter;
    cas: SnapshotStore;
    diffEngine?: DiffEngine;
    renameDetector?: RenameDetector;
  }) {
    this.git = params.git ?? new SafeGitAdapter();
    this.cas = params.cas;
    this.diffEngine = params.diffEngine ?? new StandardTextDiffEngine();
    this.renameDetector = params.renameDetector ?? new ExactHashRenameDetector();
  }

  /**
   * 捕获当前工作目录与暂存区的零污染稀疏快照。
   * 注意：必须先完成所有 CAS 对象落盘，调用方再提交 SQLite 快照元数据。
   */
  async captureWorktreeSnapshot(params: {
    id: string;
    targetId: string;
    repositoryId: string;
    worktreeId: string;
    worktreePath: string;
    label: string;
    persistToDisk: boolean;
  }): Promise<TargetSnapshot> {
    const repoInfo = await this.git.inspectRepository(params.worktreePath);
    const statusEntries = await this.git.getPorcelainStatus(params.worktreePath);

    const indexEntries: SnapshotEntry[] = [];
    const workingEntries: SnapshotEntry[] = [];
    const skippedIssues: string[] = [];

    // 收集所有涉及变更的路径（包括重命名的 origPath 记为删除墓碑）
    const workingPathSet = new Set<string>();

    for (const item of statusEntries) {
      // 1. 暂存区状态（非 ' ' 且非 '?'）
      if (item.indexStatus !== ' ' && item.indexStatus !== '?') {
        if (item.indexStatus === 'D') {
          indexEntries.push({ path: item.path, kind: 'file', state: 'deleted' });
        } else {
          if (item.origPath && item.indexStatus === 'R') {
            indexEntries.push({ path: item.origPath, kind: 'file', state: 'deleted' });
          }
          const blob = await this.git.readBlobAtIndex(params.worktreePath, item.path, MAX_CAS_FILE_BYTES);
          if (blob.skipped) {
            indexEntries.push({
              path: item.path,
              kind: 'file',
              state: 'skipped',
              skipReason: blob.skipReason,
            });
          } else if (blob.found && blob.buffer) {
            const hash = await this.cas.putObject(blob.buffer, params.persistToDisk);
            indexEntries.push({
              path: item.path,
              kind: 'file',
              state: 'present',
              contentHash: hash,
              size: blob.buffer.length,
            });
          }
        }
      }

      // 2. 工作区覆盖层：任何出现在 status 里的文件（暂存、未暂存或未跟踪）都记录其当前工作区真实快照
      if (item.origPath && (item.indexStatus === 'R' || item.workingStatus === 'R')) {
        workingPathSet.add(item.origPath);
      }
      workingPathSet.add(item.path);
    }

    for (const relPath of Array.from(workingPathSet).sort()) {
      const readRes = await this.git.readWorkingFileSafely(
        params.worktreePath,
        relPath,
        MAX_CAS_FILE_BYTES,
      );

      if (readRes.kind === 'missing') {
        workingEntries.push({ path: relPath, kind: 'file', state: 'deleted' });
      } else if (readRes.kind === 'symlink') {
        const linkBuf = Buffer.from(readRes.target, 'utf8');
        const hash = await this.cas.putObject(linkBuf, params.persistToDisk);
        workingEntries.push({
          path: relPath,
          kind: 'symlink',
          state: 'present',
          contentHash: hash,
          symlinkTarget: readRes.target,
          size: linkBuf.length,
        });
      } else if (readRes.kind === 'gitlink') {
        workingEntries.push({
          path: relPath,
          kind: 'gitlink',
          state: 'skipped',
          skipReason: 'Git Submodule (gitlink)，默认仅记录边界不递归展开',
        });
      } else if (readRes.kind === 'skipped') {
        skippedIssues.push(`${relPath}: ${readRes.skipReason}`);
        workingEntries.push({
          path: relPath,
          kind: 'file',
          state: 'skipped',
          size: readRes.size,
          skipReason: readRes.skipReason,
        });
      } else {
        const hash = await this.cas.putObject(readRes.buffer, params.persistToDisk);
        workingEntries.push({
          path: relPath,
          kind: 'file',
          state: 'present',
          contentHash: hash,
          size: readRes.size,
          mode: readRes.mode,
        });
      }
    }

    return {
      id: params.id,
      targetId: params.targetId,
      repositoryId: params.repositoryId,
      worktreeId: params.worktreeId,
      label: params.label,
      headOid: repoInfo.headOid,
      branchName: repoInfo.branchName,
      indexEntries,
      workingEntries,
      hasPreExistingDirty: statusEntries.length > 0,
      incompleteReason:
        skippedIssues.length > 0
          ? `存在 ${skippedIssues.length} 个文件因超限或子模块边界跳过完整内容采集`
          : undefined,
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * 构造指向指定 Commit 的零污染纯提交快照（无需修改或切换目标仓库工作区）
   */
  createCommitSnapshot(params: {
    id: string;
    targetId: string;
    repositoryId: string;
    worktreeId: string;
    commitOid: string | null;
    branchName: string | null;
    label: string;
  }): TargetSnapshot {
    return {
      id: params.id,
      targetId: params.targetId,
      repositoryId: params.repositoryId,
      worktreeId: params.worktreeId,
      label: params.label,
      headOid: params.commitOid,
      branchName: params.branchName,
      indexEntries: [],
      workingEntries: [],
      hasPreExistingDirty: false,
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * 构造一个仅代表 HEAD 干净基线的虚拟快照（用于 HEAD -> S0 或 HEAD -> Sn 对比）
   */
  createVirtualHeadSnapshot(reference: TargetSnapshot): TargetSnapshot {
    return {
      ...reference,
      id: `${reference.id}::head`,
      label: reference.headOid ? `HEAD (${reference.headOid.slice(0, 7)})` : '空仓库基线',
      indexEntries: [],
      workingEntries: [],
      hasPreExistingDirty: false,
    };
  }

  /** 按快照精确读取单个文件的 UTF-8 文本（用于 Phase 2 前后 AST 静态分析，避免读到漂移工作区） */
  async readFileTextAtSnapshot(params: {
    worktreePath: string;
    snapshot: TargetSnapshot;
    filePath: string;
    persistToDisk: boolean;
    maxBytes?: number;
  }): Promise<{ text: string | null; contentHash?: string; skipped: boolean }> {
    const resolved = await this.resolveFileAtSnapshot({
      worktreePath: params.worktreePath,
      snapshot: params.snapshot,
      filePath: params.filePath,
      persistToDisk: params.persistToDisk,
    });
    if (resolved.state === 'skipped') {
      return { text: null, skipped: true };
    }
    if (resolved.state !== 'present' || !resolved.buffer) {
      return { text: null, skipped: false };
    }
    const maxBytes = params.maxBytes ?? 512 * 1024;
    if (resolved.buffer.length > maxBytes) {
      return { text: null, skipped: true };
    }
    return {
      text: resolved.buffer.toString('utf8'),
      contentHash: resolved.contentHash,
      skipped: false,
    };
  }

  /** 从某个快照解析单个文件路径在那一刻的真实内容（稀疏覆盖层优先，缺失则按需从 HEAD Blob 复制到 CAS） */
  private async resolveFileAtSnapshot(params: {
    worktreePath: string;
    snapshot: TargetSnapshot;
    filePath: string;
    persistToDisk: boolean;
  }): Promise<ResolvedSnapshotFile> {
    const { worktreePath, snapshot, filePath, persistToDisk } = params;
    const entry = snapshot.workingEntries.find((e) => e.path === filePath);

    if (entry) {
      if (entry.state === 'deleted') {
        return { state: 'deleted', kind: entry.kind, buffer: null };
      }
      if (entry.state === 'skipped') {
        return {
          state: 'skipped',
          kind: entry.kind,
          buffer: null,
          skipReason: entry.skipReason ?? '该文件在快照采集阶段已跳过',
        };
      }
      const buf = entry.contentHash ? await this.cas.getObject(entry.contentHash) : null;
      return {
        state: 'present',
        kind: entry.kind,
        contentHash: entry.contentHash,
        buffer: buf,
      };
    }

    // 未出现在稀疏覆盖层 => 当时与该快照记录的 HEAD 一致
    if (!snapshot.headOid) {
      return { state: 'absent', kind: 'file', buffer: null };
    }

    const blob = await this.git.readBlobAtRef(
      worktreePath,
      snapshot.headOid,
      filePath,
      MAX_CAS_FILE_BYTES,
    );
    if (!blob.found) {
      return { state: 'absent', kind: 'file', buffer: null };
    }
    if (blob.skipped) {
      return {
        state: 'skipped',
        kind: 'file',
        buffer: null,
        skipReason: blob.skipReason,
      };
    }
    if (!blob.buffer) {
      return { state: 'absent', kind: 'file', buffer: null };
    }

    // 懒持久化基线 Blob 到 CAS，形成独立审阅证据
    const hash = await this.cas.putObject(blob.buffer, persistToDisk);
    return {
      state: 'present',
      kind: 'file',
      contentHash: hash,
      buffer: blob.buffer,
    };
  }

  /**
   * 对比任意两个快照（fromSnapshot -> toSnapshot），产出全部变化文件摘要与按需详情解析器。
   */
  async compareSnapshots(params: {
    targetId: string;
    worktreePath: string;
    fromSnapshot: TargetSnapshot;
    toSnapshot: TargetSnapshot;
    persistToDisk: boolean;
  }): Promise<SnapshotComparisonResult> {
    const { targetId, worktreePath, fromSnapshot, toSnapshot, persistToDisk } = params;

    const unionPaths = new Set<string>();
    for (const e of fromSnapshot.workingEntries) unionPaths.add(e.path);
    for (const e of toSnapshot.workingEntries) unionPaths.add(e.path);

    // 若两次快照的 HEAD 不同（例如审查已有 Commit / 提交范围，或任务期间发生 HEAD 漂移），把两提交间全部变更路径纳入并集
    if (fromSnapshot.headOid !== toSnapshot.headOid) {
      if (toSnapshot.headOid) {
        const commitDiffPaths = await this.git.listChangedPathsBetweenCommits(
          worktreePath,
          fromSnapshot.headOid,
          toSnapshot.headOid,
        );
        for (const p of commitDiffPaths) unionPaths.add(p);
      } else if (fromSnapshot.headOid) {
        const fromTreePaths = await this.git.listTreeFilesAtCommit(
          worktreePath,
          fromSnapshot.headOid,
        );
        for (const p of fromTreePaths) unionPaths.add(p);
      }
    }

    // 1. 解析两侧状态并筛选发生真实变化的路径
    const rawChanges = new Map<
      string,
      {
        oldFile: ResolvedSnapshotFile;
        newFile: ResolvedSnapshotFile;
        rawStatus: FileChangeStatus;
      }
    >();

    const deletedCandidates: Array<{ path: string; contentHash?: string }> = [];
    const addedCandidates: Array<{ path: string; contentHash?: string }> = [];

    const sortedPaths = Array.from(unionPaths).sort();
    const BATCH_SIZE = 12;
    for (let i = 0; i < sortedPaths.length; i += BATCH_SIZE) {
      const batch = sortedPaths.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map(async (filePath) => {
          const [oldFile, newFile] = await Promise.all([
            this.resolveFileAtSnapshot({ worktreePath, snapshot: fromSnapshot, filePath, persistToDisk }),
            this.resolveFileAtSnapshot({ worktreePath, snapshot: toSnapshot, filePath, persistToDisk }),
          ]);
          return { filePath, oldFile, newFile };
        }),
      );

      for (const { filePath, oldFile, newFile } of batchResults) {
        const oldAbsent = oldFile.state === 'absent' || oldFile.state === 'deleted';
        const newAbsent = newFile.state === 'absent' || newFile.state === 'deleted';

        if (oldAbsent && newAbsent) continue;

        if (
          !oldAbsent &&
          !newAbsent &&
          oldFile.state === 'present' &&
          newFile.state === 'present' &&
          oldFile.contentHash &&
          oldFile.contentHash === newFile.contentHash &&
          oldFile.kind === newFile.kind
        ) {
          continue;
        }

        let rawStatus: FileChangeStatus = 'modified';
        if (oldAbsent && !newAbsent) {
          rawStatus = 'added';
          addedCandidates.push({ path: filePath, contentHash: newFile.contentHash });
        } else if (!oldAbsent && newAbsent) {
          rawStatus = 'deleted';
          deletedCandidates.push({ path: filePath, contentHash: oldFile.contentHash });
        } else if (oldFile.kind !== newFile.kind) {
          rawStatus = 'type_changed';
        }

        rawChanges.set(filePath, { oldFile, newFile, rawStatus });
      }
    }

    // 2. 精确内容哈希重命名配对
    const renames = this.renameDetector.detectRenames(deletedCandidates, addedCandidates);
    const consumedDeleted = new Set(renames.map((r) => r.oldPath));
    const renameByNewPath = new Map(renames.map((r) => [r.newPath, r.oldPath]));

    // 3. 构建最终文件差异清单与缓存
    const files: SnapshotDiffFileSummary[] = [];
    const pairByPath = new Map<
      string,
      {
        oldPath?: string;
        status: FileChangeStatus;
        oldFile: ResolvedSnapshotFile;
        newFile: ResolvedSnapshotFile;
      }
    >();

    for (const [filePath, entry] of rawChanges.entries()) {
      if (consumedDeleted.has(filePath)) continue;

      const oldPath = renameByNewPath.get(filePath);
      const effectiveOldFile = oldPath ? rawChanges.get(oldPath)?.oldFile ?? entry.oldFile : entry.oldFile;
      const status: FileChangeStatus = oldPath ? 'renamed' : entry.rawStatus;

      pairByPath.set(filePath, {
        oldPath,
        status,
        oldFile: effectiveOldFile,
        newFile: entry.newFile,
      });

      const explicitSkipReason =
        effectiveOldFile.state === 'skipped'
          ? effectiveOldFile.skipReason
          : entry.newFile.state === 'skipped'
            ? entry.newFile.skipReason
            : undefined;

      const fileKey = `${targetId}::${filePath}`;
      const diffRes = this.diffEngine.computeDiff({
        fileKey,
        path: filePath,
        oldPath,
        status,
        oldContent: effectiveOldFile.buffer,
        newContent: entry.newFile.buffer,
        explicitSkipReason,
      });

      const contentFingerprint = sha256Text(
        `${status}|${oldPath ?? ''}|${effectiveOldFile.contentHash ?? effectiveOldFile.state}|${entry.newFile.contentHash ?? entry.newFile.state}`,
      );

      files.push({
        path: filePath,
        oldPath,
        status,
        additions: diffRes.additions,
        deletions: diffRes.deletions,
        isBinary: diffRes.isBinary,
        isLockfile: diffRes.isLockfile,
        isGenerated: diffRes.isGenerated,
        isSkipped: diffRes.isSkipped,
        skipReason: diffRes.skipReason,
        contentFingerprint,
      });
    }

    const resolveFileDetail = async (filePath: string): Promise<FileDiffDetail> => {
      const pair = pairByPath.get(filePath);
      const fileKey = `${targetId}::${filePath}`;
      if (!pair) {
        return {
          fileKey,
          path: filePath,
          status: 'modified',
          isBinary: false,
          isSkipped: true,
          skipReason: '当前对比视角下未找到该文件的变化记录',
          hunks: [],
          truncated: false,
          totalLines: 0,
        };
      }

      const explicitSkipReason =
        pair.oldFile.state === 'skipped'
          ? pair.oldFile.skipReason
          : pair.newFile.state === 'skipped'
            ? pair.newFile.skipReason
            : undefined;

      return this.diffEngine.computeDiff({
        fileKey,
        path: filePath,
        oldPath: pair.oldPath,
        status: pair.status,
        oldContent: pair.oldFile.buffer,
        newContent: pair.newFile.buffer,
        explicitSkipReason,
      }).detail;
    };

    return { files, resolveFileDetail };
  }
}
