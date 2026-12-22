/**
 * 需求文档投喂、本机 CLI 整理、版本留档与中途变更同步编排模块（高内聚拆分，避免 reviewAppService 膨胀）
 * 核心职责：
 * 1. 初次投喂多份文档/原文 -> 调用本机 CLI 整理为结构化需求规格 -> 落 SQLite 与本地 Markdown 留档；
 * 2. 中途发生需求变更 -> 把上一版结构化规格 + 新变更说明喂给 CLI -> 产出 vN+1 版本与逐条变更对照；
 * 3. 自动同步本地/仓库留档文件，并供上层联动更新当前审查会话任务上下文与修改池。
 */
import crypto from 'node:crypto';
import type {
  ActiveRequirementBrief,
  LocalCliToolId,
  OrganizeRequirementInput,
  Repository,
  RequirementDoc,
  RequirementDocDetail,
  RequirementRevision,
  RequirementSourceAttachment,
  ReviewSession,
  StoredSemanticReport,
  SyncRequirementChangeInput,
  ZoneConfigV1,
} from '@core/domain/types';
import {
  buildInitialOrganizePrompt,
  buildRequirementChangeSyncPrompt,
  renderRequirementArchiveMarkdown,
} from '@core/requirements/requirementPromptBuilder';
import {
  detectInstalledCliTools,
  executeLocalCliStructuredRequirement,
  getLocalCliToolSpec,
  type LocalCliExecutorLike,
} from '@adapters/llm/localCliAdapters';
import type { ReviewDatabaseClient } from '@adapters/storage/dbWorkerClient';
import { buildRequirementSlug, RequirementArchiveStore } from './requirementArchiveStore';

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

const MAX_STORED_RAW_INPUT_CHARS = 240_000;

function combineRawInputAndAttachments(
  rawText: string,
  attachments?: OrganizeRequirementInput['attachments'],
): { combinedText: string; attachmentMeta: RequirementSourceAttachment[] } {
  const sections: string[] = [];
  const trimmedRaw = rawText.trim();
  if (trimmedRaw) {
    sections.push('### 用户直接输入 / 补充说明\n' + trimmedRaw);
  }

  const list = attachments ?? [];
  const attachmentMeta: RequirementSourceAttachment[] = list.map((att) => ({
    fileName: att.fileName,
    filePath: att.filePath,
    format: att.format,
    charCount: att.content.trim().length,
    warning: att.warning,
  }));

  // 投喂整个文件夹或多附件时，先给 CLI 一份完整文件索引表（含原始绝对路径），避免大目录遗漏结构
  if (list.length > 0) {
    const indexLines = list.map(
      (att, idx) =>
        `${idx + 1}. ${att.fileName} (${att.format}, ${att.content.trim().length} 字)${att.filePath ? ` | 路径: ${att.filePath}` : ''}`,
    );
    sections.push(`### 投喂资料清单（共 ${list.length} 个文件）\n${indexLines.join('\n')}`);
  }

  // 当一次投喂很多文件时，按文件均摊正文预算，避免前 1~2 个超大文件把后面文件挤出上下文
  const remainingBudget = Math.max(20_000, MAX_STORED_RAW_INPUT_CHARS - trimmedRaw.length - 4000);
  const perFileCap =
    list.length > 1
      ? Math.max(3_000, Math.floor(remainingBudget / list.length))
      : remainingBudget;

  for (const att of list) {
    const content = att.content.trim();
    const pathLine = att.filePath ? `\n原始绝对路径：${att.filePath}` : '';
    if (content) {
      const body =
        content.length > perFileCap
          ? `${content.slice(0, perFileCap)}\n[已按多文件上下文预算截取前 ${perFileCap} 字；完整内容本机 CLI 可按上方绝对路径直读]`
          : content;
      sections.push(`### 附件文档：${att.fileName} (${att.format})${pathLine}\n${body}`);
    } else if (att.filePath) {
      sections.push(`### 附件文档：${att.fileName} (${att.format})${pathLine}\n[请本机 CLI 按路径读取该文件]`);
    }
  }

  const joined = sections.join('\n\n---\n\n').trim();
  if (!joined) {
    throw new Error('请至少粘贴一段需求内容，或选择任意需求文件 / 需求文件夹后再交由 CLI 整理');
  }
  const clipped =
    joined.length > MAX_STORED_RAW_INPUT_CHARS
      ? `${joined.slice(0, MAX_STORED_RAW_INPUT_CHARS)}\n\n[原始材料超长，已截断保留前 ${MAX_STORED_RAW_INPUT_CHARS} 字符；其余完整文件可按上方清单中的路径直读]`
      : joined;
  return { combinedText: clipped, attachmentMeta };
}

/** 校验并清洗 CLI 推荐的 blockIds，仅保留当前区片配置里真实存在的 ID */
function sanitizeRecommendedBlocks(blockIds: string[], zoneConfig: ZoneConfigV1): string[] {
  const validIds = new Set(zoneConfig.blocks.map((b) => b.id));
  return Array.from(new Set(blockIds.filter((id) => validIds.has(id))));
}

export interface RequirementWorkflowDeps {
  db: ReviewDatabaseClient;
  archiveStore: RequirementArchiveStore;
  resolveCliExtraEnv: (toolId: LocalCliToolId) => Promise<Record<string, string> | undefined>;
  resolveRepoContext: (repositoryId: string) => Promise<{
    repo: Repository;
    worktreePath: string;
    zoneConfig: ZoneConfigV1;
  }>;
  localCliExecutor?: LocalCliExecutorLike;
  activeAbortControllers: Map<string, AbortController>;
}

export class RequirementWorkflowService {
  constructor(private readonly deps: RequirementWorkflowDeps) {}

  private async resolveCliBinaryPath(toolId: LocalCliToolId): Promise<{
    binaryPath: string;
    displayName: string;
  }> {
    const spec = getLocalCliToolSpec(toolId);
    let binaryPath = spec.binaryName;
    if (!this.deps.localCliExecutor) {
      const installed = await detectInstalledCliTools();
      const target = installed.find((t) => t.id === toolId);
      if (!target || !target.installed || !target.binaryPath) {
        throw new Error(`未检测到本机 ${spec.displayName}，请先安装并登录：${spec.installHint}`);
      }
      binaryPath = target.binaryPath;
    }
    return {
      binaryPath,
      displayName: spec.displayName.replace(' (本机官方)', ''),
    };
  }

  /** 列出指定仓库下的所有需求留档（附带版本历史与最新快照） */
  async listDocsByRepo(repositoryId: string): Promise<RequirementDocDetail[]> {
    const docs = await this.deps.db.listRequirementDocsByRepo(repositoryId);
    const details: RequirementDocDetail[] = [];
    for (const doc of docs) {
      const revisions = await this.deps.db.listRequirementRevisions(doc.id);
      if (revisions.length === 0) continue;
      details.push({
        doc,
        revisions,
        latestRevision: revisions[revisions.length - 1],
      });
    }
    return details;
  }

  async getDocDetail(docId: string): Promise<RequirementDocDetail> {
    const doc = await this.deps.db.getRequirementDocById(docId);
    if (!doc) {
      throw new Error(`未找到需求档案：${docId}`);
    }
    const revisions = await this.deps.db.listRequirementRevisions(docId);
    if (revisions.length === 0) {
      throw new Error(`需求档案 ${doc.title} 缺少版本记录`);
    }
    return {
      doc,
      revisions,
      latestRevision: revisions[revisions.length - 1],
    };
  }

  /** 为 ReviewOverviewPayload 构建轻量需求锚定摘要与变更预警标记 */
  async buildActiveRequirementBrief(params: {
    repositoryId: string;
    session: ReviewSession;
    semanticReport: StoredSemanticReport | null;
  }): Promise<{ activeRequirement: ActiveRequirementBrief | null; requirementDocCount: number }> {
    const docs = await this.deps.db.listRequirementDocsByRepo(params.repositoryId);
    const docId = params.session.taskScope.activeRequirementDocId;
    if (!docId) {
      return { activeRequirement: null, requirementDocCount: docs.length };
    }
    const doc = docs.find((d) => d.id === docId) ?? (await this.deps.db.getRequirementDocById(docId));
    if (!doc) {
      return { activeRequirement: null, requirementDocCount: docs.length };
    }
    const revisions = await this.deps.db.listRequirementRevisions(doc.id);
    if (revisions.length === 0) {
      return { activeRequirement: null, requirementDocCount: docs.length };
    }
    const latest = revisions[revisions.length - 1];
    const boundVersion = params.session.taskScope.activeRequirementVersion ?? doc.currentVersion;

    // 若需求版本号高于会话绑定版本，或最新需求留档时间晚于当前新鲜语义简报的生成时间，则提示用户按新需求重跑简报
    const reportOlderThanReq =
      Boolean(params.semanticReport) &&
      params.semanticReport?.staleStatus === 'fresh' &&
      latest.createdAt > (params.semanticReport?.importedAt ?? '');

    const hasUnreviewedRequirementChange = doc.currentVersion > boundVersion || reportOlderThanReq;
    const activeItemCount = latest.spec.items.filter((i) => i.status !== 'removed').length;

    return {
      requirementDocCount: docs.length,
      activeRequirement: {
        docId: doc.id,
        title: doc.title,
        currentVersion: doc.currentVersion,
        boundVersion,
        hasUnreviewedRequirementChange,
        summary: latest.spec.summary,
        activeItemCount,
        lastChangeSummary: latest.spec.changeSummary || latest.changeReason || undefined,
        lastChangedCount: latest.spec.changeEntries.length,
        repoArchiveRelPath: doc.repoArchiveRelPath,
        localArchiveFilePath: doc.localArchiveFilePath,
        updatedAt: doc.updatedAt,
      },
    };
  }

  /** 首次投喂需求材料 -> 交由本机 CLI 整理 -> 写入 SQLite 与本地/可选仓库留档 */
  async organizeNewRequirement(params: OrganizeRequirementInput): Promise<RequirementDocDetail> {
    const { repo, worktreePath, zoneConfig } = await this.deps.resolveRepoContext(params.repositoryId);
    const { combinedText, attachmentMeta } = combineRawInputAndAttachments(
      params.rawText,
      params.attachments,
    );
    const { binaryPath, displayName } = await this.resolveCliBinaryPath(params.toolId);
    const { systemPrompt, userPrompt } = buildInitialOrganizePrompt({
      repoName: repo.name,
      zoneConfig,
      titleHint: params.titleHint,
      combinedRawInput: combinedText,
    });

    const cancelKey = `req_org_${params.repositoryId}`;
    const prevCtrl = this.deps.activeAbortControllers.get(cancelKey);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.deps.activeAbortControllers.set(cancelKey, controller);

    try {
      const { spec } = await executeLocalCliStructuredRequirement({
        toolId: params.toolId,
        binaryPath,
        repoPath: worktreePath,
        systemPrompt,
        userPrompt,
        extraEnv: await this.deps.resolveCliExtraEnv(params.toolId),
        signal: controller.signal,
        executor: this.deps.localCliExecutor,
      });

      const docId = newId('req');
      const now = new Date().toISOString();
      const normalizedTitle = spec.title.trim() || params.titleHint?.trim() || '未命名需求档案';
      const slug = buildRequirementSlug(normalizedTitle, docId);
      const cleanRecommended = sanitizeRecommendedBlocks(spec.recommendedBlockIds, zoneConfig);
      const validBlockIdSet = new Set(zoneConfig.blocks.map((b) => b.id));
      const cleanItems = spec.items.map((item) => ({
        ...item,
        status: 'active' as const,
        affectedBlockIds: item.affectedBlockIds.filter((id) => validBlockIdSet.has(id)),
      }));

      const repoArchiveRelPath =
        params.syncToRepoRelPath && params.syncToRepoRelPath.trim()
          ? params.syncToRepoRelPath.trim()
          : null;

      const localArchiveFilePath = this.deps.archiveStore.resolveLocalArchivePath(repo.name, slug);

      const doc: RequirementDoc = {
        id: docId,
        workspaceId: repo.workspaceId,
        repositoryId: repo.id,
        slug,
        title: normalizedTitle,
        status: 'active',
        currentVersion: 1,
        repoArchiveRelPath,
        localArchiveFilePath,
        createdAt: now,
        updatedAt: now,
      };

      const revision: RequirementRevision = {
        id: newId('rev'),
        docId,
        version: 1,
        changeKind: 'initial',
        changeReason: '初版需求文档投喂并由 CLI 整理留档',
        rawInputText: combinedText,
        attachments: attachmentMeta,
        spec: {
          ...spec,
          title: normalizedTitle,
          items: cleanItems,
          recommendedBlockIds: cleanRecommended,
          changeSummary: spec.changeSummary || '初版整理留档',
          changeEntries: [],
          organizedMarkdown: '',
        },
        cliToolId: params.toolId,
        cliToolLabel: displayName,
        createdAt: now,
      };

      // 始终用确定性渲染器补齐规范 Markdown 并落盘留档（包含版本头与完整条目）
      const archiveWritten = await this.deps.archiveStore.writeRevisionArchives({
        repoRootPath: worktreePath,
        repoName: repo.name,
        doc,
        revision,
        allRevisions: [revision],
      });
      revision.spec.organizedMarkdown = archiveWritten.renderedMarkdown;
      doc.localArchiveFilePath = archiveWritten.localArchiveFilePath;

      await this.deps.db.saveRequirementDocWithRevision({ doc, revision });

      return {
        doc,
        revisions: [revision],
        latestRevision: revision,
      };
    } finally {
      if (this.deps.activeAbortControllers.get(cancelKey) === controller) {
        this.deps.activeAbortControllers.delete(cancelKey);
      }
    }
  }

  /** 中途需求变更 -> 交由本机 CLI 对比上一版合并 -> 生成 v(N+1) 留档并同步文件 */
  async syncRequirementChange(params: SyncRequirementChangeInput): Promise<RequirementDocDetail> {
    const existing = await this.getDocDetail(params.docId);
    const { repo, worktreePath, zoneConfig } = await this.deps.resolveRepoContext(
      existing.doc.repositoryId,
    );
    const { combinedText, attachmentMeta } = combineRawInputAndAttachments(
      params.rawChangeText,
      params.attachments,
    );
    const { binaryPath, displayName } = await this.resolveCliBinaryPath(params.toolId);

    const { systemPrompt, userPrompt } = buildRequirementChangeSyncPrompt({
      repoName: repo.name,
      zoneConfig,
      previousRevision: existing.latestRevision,
      changeReason: params.changeReason,
      combinedChangeInput: combinedText,
    });

    const cancelKey = `req_sync_${params.docId}`;
    const prevCtrl = this.deps.activeAbortControllers.get(cancelKey);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.deps.activeAbortControllers.set(cancelKey, controller);

    try {
      const { spec } = await executeLocalCliStructuredRequirement({
        toolId: params.toolId,
        binaryPath,
        repoPath: worktreePath,
        systemPrompt,
        userPrompt,
        extraEnv: await this.deps.resolveCliExtraEnv(params.toolId),
        signal: controller.signal,
        executor: this.deps.localCliExecutor,
      });

      const nextVersion = existing.doc.currentVersion + 1;
      const now = new Date().toISOString();
      const validBlockIdSet = new Set(zoneConfig.blocks.map((b) => b.id));
      const cleanRecommended = sanitizeRecommendedBlocks(spec.recommendedBlockIds, zoneConfig);
      const cleanItems = spec.items.map((item) => ({
        ...item,
        affectedBlockIds: item.affectedBlockIds.filter((id) => validBlockIdSet.has(id)),
      }));

      // 若 CLI 未显式填 changeEntries，但 items 中存在 added/modified/removed，自动补齐兜底变更表
      const resolvedChangeEntries =
        spec.changeEntries.length > 0
          ? spec.changeEntries
          : cleanItems
              .filter((i) => i.status !== 'active')
              .map((i) => ({
                itemId: i.id,
                title: i.title,
                changeType: i.status as 'added' | 'modified' | 'removed',
                afterSummary: i.status === 'removed' ? undefined : i.description.slice(0, 240),
                impactNote: i.changeNote || '需求口径发生变更，请同步核对代码与验收用例',
              }));

      const updatedDoc: RequirementDoc = {
        ...existing.doc,
        title: spec.title.trim() || existing.doc.title,
        currentVersion: nextVersion,
        updatedAt: now,
      };

      const nextRevision: RequirementRevision = {
        id: newId('rev'),
        docId: updatedDoc.id,
        version: nextVersion,
        changeKind: 'change_sync',
        changeReason: params.changeReason.trim() || `v${nextVersion} 中途需求变更同步`,
        rawInputText: combinedText,
        attachments: attachmentMeta,
        spec: {
          ...spec,
          title: updatedDoc.title,
          items: cleanItems,
          recommendedBlockIds: cleanRecommended,
          changeSummary: spec.changeSummary || params.changeReason.trim() || `已同步至 v${nextVersion}`,
          changeEntries: resolvedChangeEntries,
          organizedMarkdown: '',
        },
        cliToolId: params.toolId,
        cliToolLabel: displayName,
        createdAt: now,
      };

      const allRevisions = [...existing.revisions, nextRevision];
      const archiveWritten = await this.deps.archiveStore.writeRevisionArchives({
        repoRootPath: worktreePath,
        repoName: repo.name,
        doc: updatedDoc,
        revision: nextRevision,
        allRevisions,
      });
      nextRevision.spec.organizedMarkdown = archiveWritten.renderedMarkdown;
      updatedDoc.localArchiveFilePath = archiveWritten.localArchiveFilePath;

      await this.deps.db.saveRequirementDocWithRevision({
        doc: updatedDoc,
        revision: nextRevision,
      });

      return {
        doc: updatedDoc,
        revisions: allRevisions,
        latestRevision: nextRevision,
      };
    } finally {
      if (this.deps.activeAbortControllers.get(cancelKey) === controller) {
        this.deps.activeAbortControllers.delete(cancelKey);
      }
    }
  }

  /** 开启/立即同步或关闭目标仓库内 Markdown 留档文件 */
  async syncDocToRepoFile(params: {
    docId: string;
    repoRelPath?: string;
    disableAutoSync?: boolean;
  }): Promise<RequirementDocDetail> {
    const existing = await this.getDocDetail(params.docId);
    const { worktreePath } = await this.deps.resolveRepoContext(existing.doc.repositoryId);
    const now = new Date().toISOString();

    if (params.disableAutoSync) {
      await this.deps.db.updateRequirementDocMeta({
        docId: existing.doc.id,
        repoArchiveRelPath: null,
        updatedAt: now,
      });
      return this.getDocDetail(existing.doc.id);
    }

    const targetRelPath =
      params.repoRelPath?.trim() ||
      existing.doc.repoArchiveRelPath ||
      `.ai-review/requirements/${existing.doc.slug}.md`;

    const rendered = renderRequirementArchiveMarkdown({
      doc: { ...existing.doc, repoArchiveRelPath: targetRelPath },
      revision: existing.latestRevision,
      allRevisions: existing.revisions,
    });

    await this.deps.archiveStore.writeToRepoRelativePath(worktreePath, targetRelPath, rendered);
    await this.deps.db.updateRequirementDocMeta({
      docId: existing.doc.id,
      repoArchiveRelPath: targetRelPath,
      updatedAt: now,
    });

    return this.getDocDetail(existing.doc.id);
  }

  /** 获取指定版本（默认最新）的完整留档 Markdown 文本，用于导出文件 */
  async getRenderedMarkdown(docId: string, version?: number): Promise<{
    fileName: string;
    markdown: string;
  }> {
    const detail = await this.getDocDetail(docId);
    const rev =
      typeof version === 'number'
        ? detail.revisions.find((r) => r.version === version) ?? detail.latestRevision
        : detail.latestRevision;
    const markdown = renderRequirementArchiveMarkdown({
      doc: detail.doc,
      revision: rev,
      allRevisions: detail.revisions,
    });
    return {
      fileName: `${detail.doc.slug}-v${rev.version}.md`,
      markdown,
    };
  }

  /** 删除需求档案及其应用私有留档目录 */
  async deleteDoc(docId: string): Promise<boolean> {
    const existing = await this.deps.db.getRequirementDocById(docId);
    if (!existing) return false;
    await this.deps.db.deleteRequirementDoc(docId);
    await this.deps.archiveStore.removeLocalArchiveDir(existing.localArchiveFilePath);
    return true;
  }
}
