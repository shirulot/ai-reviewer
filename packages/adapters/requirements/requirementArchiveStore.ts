/**
 * 需求文档本地留档存储管理器
 * 双轨安全留档：
 * 1. 应用私有归档目录：<dataDir>/requirement-archives/<repoSlug>/<docSlug>/v<N>.md + latest.md + v<N>.json
 *    —— 零污染目标 Git 仓库，随时可历史回溯与导出。
 * 2. 可选仓库同步留档：仅在用户显式启用时同步写入 <repoRoot>/<repoArchiveRelPath>（如 .ai-review/requirements/<slug>.md），
 *    并且每次中途需求变更时自动更新，方便团队留档与 AI 编程工具直接 @引用。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RequirementDoc, RequirementRevision } from '@core/domain/types';
import { renderRequirementArchiveMarkdown } from '@core/requirements/requirementPromptBuilder';

/** 将中文/英文需求标题转为安全可读的目录名 Slug */
export function buildRequirementSlug(title: string, fallbackId: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return cleaned || fallbackId;
}

function sanitizeSafeSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_').slice(0, 64) || 'repo';
}

export class RequirementArchiveStore {
  private readonly archiveRootDir: string;

  constructor(dataDir: string) {
    this.archiveRootDir = path.join(dataDir, 'requirement-archives');
  }

  /** 计算某个需求档案在应用私有留档目录的 latest.md 路径 */
  resolveLocalArchivePath(repoName: string, docSlug: string): string {
    return path.join(
      this.archiveRootDir,
      sanitizeSafeSegment(repoName),
      sanitizeSafeSegment(docSlug),
      'latest.md',
    );
  }

  /** 将最新需求版本同时写入私有留档（vN.md + latest.md + vN.json）与可选仓库留档文件 */
  async writeRevisionArchives(params: {
    repoRootPath: string;
    repoName: string;
    doc: RequirementDoc;
    revision: RequirementRevision;
    allRevisions: RequirementRevision[];
  }): Promise<{ localArchiveFilePath: string; renderedMarkdown: string }> {
    const renderedMarkdown = renderRequirementArchiveMarkdown({
      doc: params.doc,
      revision: params.revision,
      allRevisions: params.allRevisions,
    });

    const localLatestPath = this.resolveLocalArchivePath(params.repoName, params.doc.slug);
    const docDir = path.dirname(localLatestPath);
    await fs.mkdir(docDir, { recursive: true });

    const versionMdPath = path.join(docDir, `v${params.revision.version}.md`);
    const versionJsonPath = path.join(docDir, `v${params.revision.version}.json`);

    await Promise.all([
      fs.writeFile(versionMdPath, renderedMarkdown, 'utf8'),
      fs.writeFile(localLatestPath, renderedMarkdown, 'utf8'),
      fs.writeFile(versionJsonPath, JSON.stringify(params.revision, null, 2), 'utf8'),
    ]);

    if (params.doc.repoArchiveRelPath) {
      await this.writeToRepoRelativePath(
        params.repoRootPath,
        params.doc.repoArchiveRelPath,
        renderedMarkdown,
      );
    }

    return {
      localArchiveFilePath: localLatestPath,
      renderedMarkdown,
    };
  }

  /** 安全写入目标仓库内的相对路径（严格防路径穿越） */
  async writeToRepoRelativePath(
    repoRootPath: string,
    repoRelPath: string,
    markdownContent: string,
  ): Promise<string> {
    const normalizedRel = repoRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalizedRel || normalizedRel.includes('\0') || normalizedRel.split('/').includes('..')) {
      throw new Error(`非法的仓库留档相对路径：${repoRelPath}`);
    }
    const rootResolved = path.resolve(repoRootPath);
    const targetResolved = path.resolve(rootResolved, normalizedRel);
    if (!targetResolved.startsWith(`${rootResolved}${path.sep}`)) {
      throw new Error(`留档路径超出当前仓库目录范围：${repoRelPath}`);
    }
    await fs.mkdir(path.dirname(targetResolved), { recursive: true });
    await fs.writeFile(targetResolved, markdownContent, 'utf8');
    return targetResolved;
  }

  /** 删除需求档案时清理其私有留档文件夹（不删除用户仓库内可能已提交的文件） */
  async removeLocalArchiveDir(localArchiveFilePath: string): Promise<void> {
    if (!localArchiveFilePath) return;
    const resolved = path.resolve(localArchiveFilePath);
    const rootResolved = path.resolve(this.archiveRootDir);
    if (!resolved.startsWith(`${rootResolved}${path.sep}`)) return;
    await fs.rm(path.dirname(resolved), { recursive: true, force: true }).catch(() => undefined);
  }
}
