/**
 * 文本差异引擎与精确重命名检测接口（ADR-002 可替换抽象）
 * - 支持大文件、二进制、超长压缩行与 Lockfile 显式降级，避免阻塞 UI
 * - 对 Lockfile 提炼依赖变更摘要
 */
import { structuredPatch } from 'diff';
import type { DiffHunk, DiffLine, FileChangeStatus, FileDiffDetail } from '../domain/types';

export interface DiffComputeInput {
  fileKey: string;
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  oldContent: Buffer | null;
  newContent: Buffer | null;
  explicitSkipReason?: string;
}

export interface DiffComputeResult {
  additions: number;
  deletions: number;
  isBinary: boolean;
  isLockfile: boolean;
  isGenerated: boolean;
  isSkipped: boolean;
  skipReason?: string;
  detail: FileDiffDetail;
}

export interface DiffEngine {
  computeDiff(input: DiffComputeInput): DiffComputeResult;
}

export interface RenameCandidate {
  path: string;
  contentHash?: string;
  size?: number;
}

export interface RenameMatch {
  oldPath: string;
  newPath: string;
  matchKind: 'exact_hash';
}

export interface RenameDetector {
  detectRenames(deleted: RenameCandidate[], added: RenameCandidate[]): RenameMatch[];
}

const MAX_DIFF_BYTES = 512 * 1024; // 512KB 以上文本默认跳过逐行 Diff 并显式告知用户
const MAX_SINGLE_LINE_CHARS = 4000; // 压缩单行阈值
const MAX_RENDER_LINES = 2000; // 单文件详情返回行数上限，超出标记 truncated

const LOCKFILE_PATTERN = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|Podfile\.lock|poetry\.lock|composer\.lock|Gemfile\.lock)$/i;
const GENERATED_PATTERN = /(^|\/)(dist|build|\.next|out|coverage|generated)\/|\.min\.(js|css)$|\.generated\.[a-z0-9]+$/i;

/** 轻量判断 Buffer 是否为二进制（检查前 8KB 是否包含 NUL 字节） */
export function isBinaryBuffer(buf: Buffer | null): boolean {
  if (!buf || buf.length === 0) return false;
  const sampleLength = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLength; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function isLockfilePath(filePath: string): boolean {
  return LOCKFILE_PATTERN.test(filePath);
}

export function isGeneratedPath(filePath: string): boolean {
  return GENERATED_PATTERN.test(filePath);
}

function hasUltraLongLine(text: string): boolean {
  let currentLineLen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      currentLineLen = 0;
    } else {
      currentLineLen += 1;
      if (currentLineLen > MAX_SINGLE_LINE_CHARS) return true;
    }
  }
  return false;
}

/** 针对 package-lock / pnpm-lock 等文件提取轻量依赖版本变化摘要 */
function summarizeLockfileChange(oldText: string, newText: string): string[] {
  const extractDeps = (raw: string): Map<string, string> => {
    const map = new Map<string, string>();
    const regex = /"([^"\n]+)":\s*\{\s*"version":\s*"([^"\n]+)"/g;
    let match: RegExpExecArray | null = regex.exec(raw);
    while (match && map.size < 2000) {
      map.set(match[1], match[2]);
      match = regex.exec(raw);
    }
    return map;
  };

  const oldDeps = extractDeps(oldText);
  const newDeps = extractDeps(newText);
  const notes: string[] = [];

  for (const [pkg, ver] of newDeps.entries()) {
    const prev = oldDeps.get(pkg);
    if (!prev) {
      notes.push(`+ 新增依赖 ${pkg}@${ver}`);
    } else if (prev !== ver) {
      notes.push(`~ 升级/变更 ${pkg}: ${prev} -> ${ver}`);
    }
    if (notes.length >= 25) break;
  }
  for (const [pkg, ver] of oldDeps.entries()) {
    if (!newDeps.has(pkg)) {
      notes.push(`- 移除依赖 ${pkg}@${ver}`);
    }
    if (notes.length >= 40) break;
  }

  if (notes.length === 0) {
    notes.push('Lockfile 结构或元信息已更新（未检测到顶层包版本字段变化）');
  }
  return notes;
}

/** 默认文本 Diff 引擎实现 */
export class StandardTextDiffEngine implements DiffEngine {
  computeDiff(input: DiffComputeInput): DiffComputeResult {
    const isLockfile = isLockfilePath(input.path);
    const isGenerated = isGeneratedPath(input.path);

    if (input.explicitSkipReason) {
      return {
        additions: 0,
        deletions: 0,
        isBinary: false,
        isLockfile,
        isGenerated,
        isSkipped: true,
        skipReason: input.explicitSkipReason,
        detail: {
          fileKey: input.fileKey,
          path: input.path,
          oldPath: input.oldPath,
          status: input.status,
          isBinary: false,
          isSkipped: true,
          skipReason: input.explicitSkipReason,
          hunks: [],
          truncated: false,
          totalLines: 0,
        },
      };
    }

    const isBinary = isBinaryBuffer(input.oldContent) || isBinaryBuffer(input.newContent);
    if (isBinary) {
      const oldSize = input.oldContent?.length ?? 0;
      const newSize = input.newContent?.length ?? 0;
      const reason = `二进制文件（${oldSize} B -> ${newSize} B），跳过文本逐行 Diff`;
      return {
        additions: 0,
        deletions: 0,
        isBinary: true,
        isLockfile,
        isGenerated,
        isSkipped: true,
        skipReason: reason,
        detail: {
          fileKey: input.fileKey,
          path: input.path,
          oldPath: input.oldPath,
          status: input.status,
          isBinary: true,
          isSkipped: true,
          skipReason: reason,
          hunks: [],
          truncated: false,
          totalLines: 0,
        },
      };
    }

    const oldBytes = input.oldContent?.length ?? 0;
    const newBytes = input.newContent?.length ?? 0;

    if (isLockfile && Math.max(oldBytes, newBytes) > 64 * 1024) {
      const oldText = input.oldContent?.toString('utf8') ?? '';
      const newText = input.newContent?.toString('utf8') ?? '';
      const summary = summarizeLockfileChange(oldText, newText);
      const reason = '大型 Lockfile 已自动降级为依赖变更摘要，避免逐行渲染卡顿';
      return {
        additions: 0,
        deletions: 0,
        isBinary: false,
        isLockfile: true,
        isGenerated,
        isSkipped: true,
        skipReason: reason,
        detail: {
          fileKey: input.fileKey,
          path: input.path,
          oldPath: input.oldPath,
          status: input.status,
          isBinary: false,
          isSkipped: true,
          skipReason: reason,
          lockfileSummary: summary,
          hunks: [],
          truncated: false,
          totalLines: 0,
        },
      };
    }

    if (oldBytes > MAX_DIFF_BYTES || newBytes > MAX_DIFF_BYTES) {
      const reason = `文件体积超过 512KB（${Math.round(Math.max(oldBytes, newBytes) / 1024)}KB），已显式跳过逐行解析`;
      return {
        additions: 0,
        deletions: 0,
        isBinary: false,
        isLockfile,
        isGenerated,
        isSkipped: true,
        skipReason: reason,
        detail: {
          fileKey: input.fileKey,
          path: input.path,
          oldPath: input.oldPath,
          status: input.status,
          isBinary: false,
          isSkipped: true,
          skipReason: reason,
          hunks: [],
          truncated: false,
          totalLines: 0,
        },
      };
    }

    const oldText = input.oldContent?.toString('utf8') ?? '';
    const newText = input.newContent?.toString('utf8') ?? '';

    if (hasUltraLongLine(oldText) || hasUltraLongLine(newText)) {
      const reason = '检测到超长单行（可能为压缩产物或内联资源），跳过昂贵 Diff 计算';
      return {
        additions: 0,
        deletions: 0,
        isBinary: false,
        isLockfile,
        isGenerated: true,
        isSkipped: true,
        skipReason: reason,
        detail: {
          fileKey: input.fileKey,
          path: input.path,
          oldPath: input.oldPath,
          status: input.status,
          isBinary: false,
          isSkipped: true,
          skipReason: reason,
          hunks: [],
          truncated: false,
          totalLines: 0,
        },
      };
    }

    const patch = structuredPatch(
      input.oldPath ?? input.path,
      input.path,
      oldText,
      newText,
      '',
      '',
      { context: 3 },
    );

    let additions = 0;
    let deletions = 0;
    let totalRendered = 0;
    let truncated = false;
    const hunks: DiffHunk[] = [];

    for (const rawHunk of patch.hunks) {
      let oldLine = rawHunk.oldStart;
      let newLine = rawHunk.newStart;
      const lines: DiffLine[] = [];

      for (const rawLine of rawHunk.lines) {
        if (rawLine.startsWith('\\')) continue;
        const prefix = rawLine[0];
        const content = rawLine.slice(1);

        if (prefix === '+') {
          additions += 1;
          if (totalRendered < MAX_RENDER_LINES) {
            lines.push({ type: 'add', oldLineNumber: null, newLineNumber: newLine, content });
            totalRendered += 1;
          } else {
            truncated = true;
          }
          newLine += 1;
        } else if (prefix === '-') {
          deletions += 1;
          if (totalRendered < MAX_RENDER_LINES) {
            lines.push({ type: 'del', oldLineNumber: oldLine, newLineNumber: null, content });
            totalRendered += 1;
          } else {
            truncated = true;
          }
          oldLine += 1;
        } else {
          if (totalRendered < MAX_RENDER_LINES) {
            lines.push({ type: 'context', oldLineNumber: oldLine, newLineNumber: newLine, content });
            totalRendered += 1;
          } else {
            truncated = true;
          }
          oldLine += 1;
          newLine += 1;
        }
      }

      if (lines.length > 0) {
        hunks.push({
          oldStart: rawHunk.oldStart,
          oldLines: rawHunk.oldLines,
          newStart: rawHunk.newStart,
          newLines: rawHunk.newLines,
          header: `@@ -${rawHunk.oldStart},${rawHunk.oldLines} +${rawHunk.newStart},${rawHunk.newLines} @@`,
          lines,
        });
      }
    }

    return {
      additions,
      deletions,
      isBinary: false,
      isLockfile,
      isGenerated,
      isSkipped: false,
      detail: {
        fileKey: input.fileKey,
        path: input.path,
        oldPath: input.oldPath,
        status: input.status,
        isBinary: false,
        isSkipped: false,
        lockfileSummary: isLockfile ? summarizeLockfileChange(oldText, newText) : undefined,
        hunks,
        truncated,
        totalLines: totalRendered,
      },
    };
  }
}

/** 基于精确内容哈希的重命名检测器（100% 无误报，零歧义才配对） */
export class ExactHashRenameDetector implements RenameDetector {
  detectRenames(deleted: RenameCandidate[], added: RenameCandidate[]): RenameMatch[] {
    const deletedByHash = new Map<string, RenameCandidate[]>();
    for (const d of deleted) {
      if (!d.contentHash) continue;
      const list = deletedByHash.get(d.contentHash) ?? [];
      list.push(d);
      deletedByHash.set(d.contentHash, list);
    }

    const addedByHash = new Map<string, RenameCandidate[]>();
    for (const a of added) {
      if (!a.contentHash) continue;
      const list = addedByHash.get(a.contentHash) ?? [];
      list.push(a);
      addedByHash.set(a.contentHash, list);
    }

    const matches: RenameMatch[] = [];
    for (const [hash, delList] of deletedByHash.entries()) {
      const addList = addedByHash.get(hash);
      // 仅当删除与新增一对一唯一匹配时判定为确定重命名；多对多存在歧义，不强行配对
      if (addList && delList.length === 1 && addList.length === 1) {
        matches.push({
          oldPath: delList[0].path,
          newPath: addList[0].path,
          matchKind: 'exact_hash',
        });
      }
    }
    return matches;
  }
}
