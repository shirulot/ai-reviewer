/**
 * 只读安全 Git 执行适配器（ADR-002 / P0-06）
 * 安全硬约束：
 * 1. 仅使用 execFile 参数数组调用 git，严禁 Shell 字符串拼接。
 * 2. 注入 GIT_OPTIONAL_LOCKS=0 与禁用外部 diff/textconv/fsmonitor 配置，确保对目标仓库零副作用。
 * 3. 对所有 Ref 与路径参数做防选项注入与防目录逃逸校验，路径统一位于 `--` 之后。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitCommitSummary } from '@core/domain/types';

const execFileAsync = promisify(execFile);

const GIT_SAFE_PREFIX_ARGS = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'core.quotepath=false',
  '-c', 'diff.external=',
  '-c', 'submodule.recurse=false',
];

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024; // 16MB

export interface GitRepoInfo {
  rootPath: string;
  gitDir: string;
  gitCommonDir: string;
  headOid: string | null;
  branchName: string | null;
  isMainWorktree: boolean;
}

export interface GitPorcelainEntry {
  indexStatus: string;
  workingStatus: string;
  path: string;
  origPath?: string;
}

export interface GitBlobReadResult {
  found: boolean;
  buffer: Buffer | null;
  skipped: boolean;
  skipReason?: string;
}

function validateSafeRef(ref: string): void {
  if (!ref || ref.startsWith('-') || /[\0\r\n\s~^:?*[\]\\]/.test(ref)) {
    throw new Error(`非法的 Git 引用标识: ${ref}`);
  }
}

/** 校验用户选择的只读修订表达式（如 HEAD、HEAD~1、分支名或 SHA），禁止选项注入与范围/reflog 语法 */
function validateSafeRevisionExpr(rev: string): void {
  if (
    !rev ||
    rev.length > 128 ||
    rev.startsWith('-') ||
    rev.includes('..') ||
    rev.includes('@{') ||
    !/^[A-Za-z0-9._/~^+-]+$/.test(rev)
  ) {
    throw new Error(`非法的 Git 修订表达式: ${rev}`);
  }
}

function parseNulSeparatedPaths(raw: Buffer, limit: number): string[] {
  const files: string[] = [];
  let cursor = 0;
  while (cursor < raw.length && files.length < limit) {
    const nul = raw.indexOf(0, cursor);
    if (nul === -1) break;
    const item = raw.subarray(cursor, nul).toString('utf8');
    cursor = nul + 1;
    if (item) files.push(item);
  }
  return files;
}

export function validateSafeRepoRelativePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/');
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('\0') ||
    normalized.split('/').includes('..')
  ) {
    throw new Error(`非法的仓库内相对路径: ${relativePath}`);
  }
  return normalized;
}

async function execGitBuffer(
  cwd: string,
  args: string[],
  options?: { timeoutMs?: number; maxBuffer?: number },
): Promise<Buffer> {
  // macOS 双击 .app 启动时 Finder 提供的 PATH 极简，补齐常见 git 安装路径兜底
  const basePath = process.env.PATH ?? '';
  const mergedPath = Array.from(
    new Set([
      ...basePath.split(':').filter(Boolean),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ]),
  ).join(':');

  const { stdout } = await execFileAsync('git', [...GIT_SAFE_PREFIX_ARGS, ...args], {
    cwd,
    encoding: 'buffer',
    timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: options?.maxBuffer ?? DEFAULT_MAX_BUFFER,
    env: {
      ...process.env,
      PATH: mergedPath,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    },
  });
  return stdout;
}

async function execGitText(
  cwd: string,
  args: string[],
  options?: { timeoutMs?: number; maxBuffer?: number },
): Promise<string> {
  const buf = await execGitBuffer(cwd, args, options);
  return buf.toString('utf8');
}

export class SafeGitAdapter {
  /** 检查指定目录是否为合法 Git 仓库并返回标准元信息（兼容空仓库无 HEAD 提交） */
  async inspectRepository(dirPath: string): Promise<GitRepoInfo> {
    const resolvedInput = await fs.realpath(dirPath);
    const rootRaw = (await execGitText(resolvedInput, ['rev-parse', '--show-toplevel'])).trim();
    const rootPath = await fs.realpath(rootRaw);

    const gitDirRaw = (await execGitText(rootPath, ['rev-parse', '--git-dir'])).trim();
    const gitCommonDirRaw = (await execGitText(rootPath, ['rev-parse', '--git-common-dir'])).trim();
    const gitDir = path.resolve(rootPath, gitDirRaw);
    const gitCommonDir = path.resolve(rootPath, gitCommonDirRaw);

    let headOid: string | null = null;
    try {
      headOid = (await execGitText(rootPath, ['rev-parse', '--verify', 'HEAD'])).trim() || null;
    } catch {
      headOid = null; // 刚 git init 尚未提交的空仓库
    }

    let branchName: string | null = null;
    try {
      branchName = (await execGitText(rootPath, ['symbolic-ref', '--short', 'HEAD'])).trim() || null;
    } catch {
      branchName = headOid ? `detached@${headOid.slice(0, 7)}` : 'unborn';
    }

    return {
      rootPath,
      gitDir,
      gitCommonDir,
      headOid,
      branchName,
      isMainWorktree: path.normalize(gitDir) === path.normalize(gitCommonDir),
    };
  }

  /**
   * 扫描多仓库父目录（最多向下 2 层），只读发现其中的独立 Git 子仓库路径。
   * 跳过依赖/构建缓存目录，防止扫描超大工程卡顿。
   */
  async discoverChildGitRepos(parentDir: string, maxDepth = 2): Promise<string[]> {
    const IGNORED_DIRS = new Set([
      '.git',
      'node_modules',
      'dist',
      'build',
      'target',
      'release',
      'Pods',
      'DerivedData',
      '.gradle',
      '.idea',
      '.vscode',
      'venv',
      '.venv',
      '__pycache__',
    ]);
    const found: string[] = [];
    const seenReal = new Set<string>();

    const walk = async (dir: string, depth: number) => {
      if (depth > maxDepth || found.length >= 20) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      const hasGit = entries.some((e) => e.name === '.git');
      if (hasGit && depth > 0) {
        try {
          const real = await fs.realpath(dir);
          if (!seenReal.has(real)) {
            seenReal.add(real);
            found.push(real);
          }
        } catch {
          // 忽略不可解析目录
        }
        return; // 已找到子仓根，不再继续下钻
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        await walk(path.join(dir, entry.name), depth + 1);
      }
    };

    const rootReal = await fs.realpath(parentDir);
    await walk(rootReal, 0);
    return found.sort();
  }

  /**
   * 解析 git status --porcelain=v1 -z --untracked-files=all
   * NUL 分隔彻底避免中文/空格/特殊符号文件名解析歧义。
   */
  async getPorcelainStatus(worktreePath: string): Promise<GitPorcelainEntry[]> {
    const raw = await execGitBuffer(worktreePath, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=dirty',
    ]);

    const entries: GitPorcelainEntry[] = [];
    let cursor = 0;

    while (cursor < raw.length) {
      const nulIndex = raw.indexOf(0, cursor);
      if (nulIndex === -1) break;
      const record = raw.subarray(cursor, nulIndex).toString('utf8');
      cursor = nulIndex + 1;

      if (record.length < 4) continue;
      const indexStatus = record[0];
      const workingStatus = record[1];
      const filePath = record.slice(3);

      // Porcelain v1 -z 格式：若状态含 R 或 C，紧随其后的下一段 NUL 记录为原路径 origPath
      if (indexStatus === 'R' || indexStatus === 'C' || workingStatus === 'R' || workingStatus === 'C') {
        const nextNul = raw.indexOf(0, cursor);
        if (nextNul !== -1) {
          const origPath = raw.subarray(cursor, nextNul).toString('utf8');
          cursor = nextNul + 1;
          entries.push({ indexStatus, workingStatus, path: filePath, origPath });
          continue;
        }
      }

      entries.push({ indexStatus, workingStatus, path: filePath });
    }

    return entries;
  }

  /** 获取仓库全部受跟踪 + 非忽略的未跟踪文件列表（自动跳过 node_modules 等忽略目录） */
  async listProjectFiles(worktreePath: string, limit = 10_000): Promise<string[]> {
    const raw = await execGitBuffer(worktreePath, [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
    ]);
    return parseNulSeparatedPaths(raw, limit);
  }

  /** 将任意合法修订表达式解析为标准 40 位 Commit OID（只读） */
  async resolveCommitOid(worktreePath: string, rev: string): Promise<string> {
    validateSafeRevisionExpr(rev);
    const oid = (await execGitText(worktreePath, ['rev-parse', '--verify', `${rev}^{commit}`])).trim();
    if (!/^[a-f0-9]{40}$/.test(oid)) {
      throw new Error(`无法解析为有效 Commit: ${rev}`);
    }
    return oid;
  }

  /** 读取单条 Commit 的元数据（含父提交列表，自动兼容 Root Commit 与 Merge Commit） */
  async getCommitSummary(worktreePath: string, rev: string): Promise<GitCommitSummary> {
    const oid = await this.resolveCommitOid(worktreePath, rev);
    const raw = await execGitText(worktreePath, [
      'show',
      '-s',
      '--format=%H%x1f%P%x1f%aI%x1f%an%x1f%s',
      oid,
    ]);
    const [fullOid = oid, parentsRaw = '', authoredAt = '', authorName = '', subject = ''] = raw
      .replace(/\r?\n$/, '')
      .split('\x1f');
    return {
      oid: fullOid,
      shortOid: fullOid.slice(0, 7),
      parentOids: parentsRaw.trim() ? parentsRaw.trim().split(/\s+/) : [],
      subject: subject.trim(),
      authorName: authorName.trim(),
      authoredAt: authoredAt.trim(),
    };
  }

  /** 列出最近 N 条提交摘要（空仓库无提交时安全返回空数组） */
  async listRecentCommits(worktreePath: string, limit = 20): Promise<GitCommitSummary[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    try {
      const raw = await execGitBuffer(worktreePath, [
        'log',
        `-n`,
        String(safeLimit),
        '--format=%H%x1f%P%x1f%aI%x1f%an%x1f%s%x00',
      ]);
      const commits: GitCommitSummary[] = [];
      let cursor = 0;
      while (cursor < raw.length && commits.length < safeLimit) {
        const nul = raw.indexOf(0, cursor);
        if (nul === -1) break;
        const record = raw.subarray(cursor, nul).toString('utf8').replace(/^[\r\n]+/, '');
        cursor = nul + 1;
        if (!record) continue;
        const [oid, parentsRaw = '', authoredAt = '', authorName = '', subject = ''] = record.split('\x1f');
        if (!oid || !/^[a-f0-9]{40}$/.test(oid)) continue;
        commits.push({
          oid,
          shortOid: oid.slice(0, 7),
          parentOids: parentsRaw.trim() ? parentsRaw.trim().split(/\s+/) : [],
          subject: subject.trim(),
          authorName: authorName.trim(),
          authoredAt: authoredAt.trim(),
        });
      }
      return commits;
    } catch {
      // 刚 git init 尚未有任何 commit 的仓库直接返回空列表
      return [];
    }
  }

  /** 只读列出指定 Commit 树中的全部文件路径（用于 Root Commit 及历史 Commit AST 扫描） */
  async listTreeFilesAtCommit(
    worktreePath: string,
    commitOid: string,
    limit = 10_000,
  ): Promise<string[]> {
    validateSafeRef(commitOid);
    const raw = await execGitBuffer(worktreePath, ['ls-tree', '-r', '--name-only', '-z', commitOid]);
    return parseNulSeparatedPaths(raw, limit);
  }

  /**
   * 只读列出两个 Commit 之间发生变化的全部文件路径。
   * - 使用 --no-renames 确保重命名的旧路径与新路径都进入候选集合，交由快照比对引擎精确识别重命名。
   * - 当 fromOid 为 null（Root Commit）时返回 toOid 树中全部文件。
   */
  async listChangedPathsBetweenCommits(
    worktreePath: string,
    fromOid: string | null,
    toOid: string,
    limit = 20_000,
  ): Promise<string[]> {
    validateSafeRef(toOid);
    if (!fromOid) {
      return this.listTreeFilesAtCommit(worktreePath, toOid, limit);
    }
    validateSafeRef(fromOid);
    if (fromOid === toOid) return [];

    const raw = await execGitBuffer(worktreePath, [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      fromOid,
      toOid,
    ]);
    return parseNulSeparatedPaths(raw, limit);
  }

  /** 只读读取指定 commit/ref 下的文件内容（先检查 blob 体积防 OOM） */
  async readBlobAtRef(
    worktreePath: string,
    ref: string,
    relativePath: string,
    maxBytes: number,
  ): Promise<GitBlobReadResult> {
    validateSafeRef(ref);
    const safePath = validateSafeRepoRelativePath(relativePath);
    const spec = `${ref}:${safePath}`;

    try {
      const sizeStr = (await execGitText(worktreePath, ['cat-file', '-s', spec])).trim();
      const size = Number.parseInt(sizeStr, 10);
      if (Number.isFinite(size) && size > maxBytes) {
        return {
          found: true,
          buffer: null,
          skipped: true,
          skipReason: `基线文件体积 ${Math.round(size / 1024)}KB 超过上限`,
        };
      }

      const buf = await execGitBuffer(worktreePath, ['cat-file', 'blob', spec], {
        maxBuffer: maxBytes + 1024 * 1024,
      });
      return { found: true, buffer: buf, skipped: false };
    } catch {
      return { found: false, buffer: null, skipped: false };
    }
  }

  /** 只读读取暂存区（stage 0）中的文件内容 */
  async readBlobAtIndex(
    worktreePath: string,
    relativePath: string,
    maxBytes: number,
  ): Promise<GitBlobReadResult> {
    const safePath = validateSafeRepoRelativePath(relativePath);
    const spec = `:0:${safePath}`;
    try {
      const sizeStr = (await execGitText(worktreePath, ['cat-file', '-s', spec])).trim();
      const size = Number.parseInt(sizeStr, 10);
      if (Number.isFinite(size) && size > maxBytes) {
        return {
          found: true,
          buffer: null,
          skipped: true,
          skipReason: `暂存区文件体积 ${Math.round(size / 1024)}KB 超过上限`,
        };
      }
      const buf = await execGitBuffer(worktreePath, ['cat-file', 'blob', spec], {
        maxBuffer: maxBytes + 1024 * 1024,
      });
      return { found: true, buffer: buf, skipped: false };
    } catch {
      return { found: false, buffer: null, skipped: false };
    }
  }

  /** 安全读取目标仓库内指定文件（仅限工作区根目录内部，且通过 lstat 严防 symlink 逃逸） */
  async readWorkingFileSafely(
    worktreePath: string,
    relativePath: string,
    maxBytes: number,
  ): Promise<
    | { kind: 'missing' }
    | { kind: 'symlink'; target: string }
    | { kind: 'gitlink'; oid?: string }
    | { kind: 'skipped'; size: number; skipReason: string }
    | { kind: 'file'; buffer: Buffer; size: number; mode: string }
  > {
    const safePath = validateSafeRepoRelativePath(relativePath);
    const rootReal = await fs.realpath(worktreePath);
    const absPath = path.resolve(rootReal, safePath);

    // 校验目标路径仍落在仓库根目录下
    if (absPath !== rootReal && !absPath.startsWith(`${rootReal}${path.sep}`)) {
      throw new Error(`检测到路径越界，已拒绝读取: ${relativePath}`);
    }

    // 逐级检查中间目录是否包含符号链接，防 symlink 越界读取仓库外文件
    const segments = safePath.split('/');
    let current = rootReal;
    for (let i = 0; i < segments.length - 1; i += 1) {
      current = path.join(current, segments[i]);
      try {
        const st = await fs.lstat(current);
        if (st.isSymbolicLink()) {
          const linkTarget = await fs.readlink(current);
          return { kind: 'symlink', target: linkTarget };
        }
      } catch {
        return { kind: 'missing' };
      }
    }

    let stat;
    try {
      stat = await fs.lstat(absPath);
    } catch {
      return { kind: 'missing' };
    }

    if (stat.isSymbolicLink()) {
      const target = await fs.readlink(absPath);
      return { kind: 'symlink', target };
    }

    if (stat.isDirectory()) {
      // 子目录出现在 porcelain 状态中通常是 submodule gitlink
      return { kind: 'gitlink' };
    }

    if (stat.size > maxBytes) {
      return {
        kind: 'skipped',
        size: stat.size,
        skipReason: `工作区文件体积 ${Math.round(stat.size / 1024)}KB 超过快照上限`,
      };
    }

    const buffer = await fs.readFile(absPath);
    const mode = (stat.mode & 0o111) !== 0 ? '100755' : '100644';
    return { kind: 'file', buffer, size: stat.size, mode };
  }
}
