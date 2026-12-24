/**
 * Electron 主进程 IPC 路由与边界校验层（P0-06）
 * 校验所有渲染进程调用来源（senderFrame）与 Zod 参数契约，确保只访问授权仓库路径。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { BrowserWindow, clipboard, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import {
  LlmProviderSaveInputSchema,
  MAX_SEMANTIC_REPORT_BYTES,
} from '@core/schema/semanticReport';
import {
  AddReworkItemInputSchema,
  BuildReportHandoffInputSchema,
  CreateSessionInputSchema,
  ExecuteLocalCliBatchFixInputSchema,
  ExecuteLocalCliFixInputSchema,
  ExecuteReportHandoffCliInputSchema,
  GetFileDiffInputSchema,
  GetOverviewInputSchema,
  HumanVerdictSchema,
  ListRecentCommitsInputSchema,
  LocalCliToolIdSchema,
  OrganizeRequirementInputSchema,
  SafeRelativePathSchema,
  SaveBlockDecisionInputSchema,
  SaveDecisionInputSchema,
  StartCommitReviewInputSchema,
  SwitchProjectRoleInputSchema,
  SyncRequirementChangeInputSchema,
  UpdateFindingStatusInputSchema,
  UpdateTaskScopeInputSchema,
  ZoneConfigV1Schema,
} from '@core/schema/validation';
import { extractRequirementPaths } from '@adapters/requirements/documentExtractor';
import { normalizePathForKey } from '@adapters/platform/platformEnv';
import type { ReviewAppService } from '@adapters/service/reviewAppService';

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url ?? '';
  const isLocalDev = url.startsWith('http://127.0.0.1:5173') || url.startsWith('http://localhost:5173');
  const isPackagedFile = url.startsWith('file://');
  if (!isLocalDev && !isPackagedFile) {
    throw new Error(`拒绝来自非受信任来源的 IPC 调用: ${url}`);
  }
}

export function registerIpcHandlers(params: {
  service: ReviewAppService;
  getMainWindow: () => BrowserWindow | null;
}): void {
  const { service, getMainWindow } = params;
  const authorizedRepoPaths = new Set<string>();

  const registerAuthorizedFromDb = async () => {
    const list = await service.listWorkspaces();
    for (const item of list) {
      authorizedRepoPaths.add(normalizePathForKey(item.repository.rootPath));
    }
  };

  void registerAuthorizedFromDb();

  const handle = <TArgs extends unknown[], TRes>(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TRes>,
  ) => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedSender(event);
      return fn(event, ...(args as TArgs));
    });
  };

  handle('review:listWorkspaces', async () => service.listWorkspaces());

  handle('review:pickAndOpenRepository', async () => {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择本地 Git 仓库（或包含多个子仓库的项目总目录）',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const chosen = path.resolve(res.filePaths[0]);
    const discovered = await service.inspectDirectoryOrDiscoverRepos(chosen);
    if (discovered.kind === 'multi') {
      for (const child of discovered.repos) {
        authorizedRepoPaths.add(normalizePathForKey(child.rootPath));
      }
      return {
        kind: 'multi_repo' as const,
        parentPath: discovered.parentPath,
        repos: discovered.repos,
      };
    }
    authorizedRepoPaths.add(normalizePathForKey(discovered.rootPath));
    const overview = await service.openRepository(discovered.rootPath);
    authorizedRepoPaths.add(normalizePathForKey(overview.repository.rootPath));
    return { kind: 'opened' as const, overview };
  });

  handle('review:pickCompanionRepository', async () => {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择要关联的前端/服务端对照 Git 仓库',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const chosen = path.resolve(res.filePaths[0]);
    const discovered = await service.inspectDirectoryOrDiscoverRepos(chosen);
    if (discovered.kind === 'multi') {
      throw new Error('请直接选择具体的单个对照仓库目录（而非包含多个子仓库的父目录）');
    }
    authorizedRepoPaths.add(normalizePathForKey(discovered.rootPath));
    const companion = await service.getCompanionOverview(discovered.rootPath);
    authorizedRepoPaths.add(normalizePathForKey(companion.repository.rootPath));
    return companion;
  });

  handle('review:getCompanionOverview', async (_e, rawPath: unknown) => {
    const repoPath = z.string().min(1).max(2048).parse(rawPath);
    const resolved = path.resolve(repoPath);
    await registerAuthorizedFromDb();
    if (!authorizedRepoPaths.has(normalizePathForKey(resolved))) {
      throw new Error('请先通过目录选择器授权该对照仓库');
    }
    return service.getCompanionOverview(resolved);
  });

  handle('review:switchProjectRole', async (_e, rawParams: unknown) => {
    const parsed = SwitchProjectRoleInputSchema.parse(rawParams);
    return service.switchProjectRole(parsed);
  });

  handle('review:openRepositoryByPath', async (_e, rawPath: unknown) => {
    const repoPath = z.string().min(1).max(2048).parse(rawPath);
    const resolved = path.resolve(repoPath);
    // 仅允许打开已注册在 Workspace 历史中的仓库，防渲染层探测任意磁盘目录
    await registerAuthorizedFromDb();
    if (!authorizedRepoPaths.has(normalizePathForKey(resolved))) {
      throw new Error('请通过系统目录选择器授权打开新仓库');
    }
    return service.openRepository(resolved);
  });

  handle('review:loadDemoWorkspace', async () => {
    const overview = await service.loadDemoWorkspace();
    authorizedRepoPaths.add(normalizePathForKey(overview.repository.rootPath));
    return overview;
  });

  handle('review:simulateDemoAiFix', async (_e, rawId: unknown) => {
    const sessionId = z.string().min(1).max(128).parse(rawId);
    return service.simulateDemoAiFix(sessionId);
  });

  handle('review:getReviewOverview', async (_e, rawParams: unknown) => {
    const parsed = GetOverviewInputSchema.parse(rawParams);
    return service.getReviewOverview(parsed);
  });

  handle('review:captureBaselineAndStartSession', async (_e, rawParams: unknown) => {
    const parsed = CreateSessionInputSchema.parse(rawParams);
    return service.captureBaselineAndStartSession(parsed);
  });

  handle('review:listRecentCommits', async (_e, rawParams: unknown) => {
    const parsed = ListRecentCommitsInputSchema.parse(rawParams);
    return service.listRecentCommits(parsed);
  });

  handle('review:startCommitReviewSession', async (_e, rawParams: unknown) => {
    const parsed = StartCommitReviewInputSchema.parse(rawParams);
    return service.startCommitReviewSession(parsed);
  });

  handle('review:captureNextRound', async (_e, rawId: unknown) => {
    const sessionId = z.string().min(1).max(128).parse(rawId);
    return service.captureNextRound(sessionId);
  });

  handle('review:getFileDiffDetail', async (_e, rawParams: unknown) => {
    const parsed = GetFileDiffInputSchema.parse(rawParams);
    return service.getFileDiffDetail(parsed);
  });

  handle('review:updateTaskScope', async (_e, rawParams: unknown) => {
    const parsed = UpdateTaskScopeInputSchema.parse(rawParams);
    return service.updateTaskScope(parsed);
  });

  handle('review:saveFileDecision', async (_e, rawParams: unknown) => {
    const parsed = SaveDecisionInputSchema.parse(rawParams);
    return service.saveFileDecision(parsed);
  });

  handle('review:saveBlockDecision', async (_e, rawParams: unknown) => {
    const parsed = SaveBlockDecisionInputSchema.parse(rawParams);
    return service.saveBlockDecision(parsed);
  });

  handle('review:updateFindingStatus', async (_e, rawParams: unknown) => {
    const parsed = UpdateFindingStatusInputSchema.parse(rawParams);
    return service.updateFindingStatus(parsed);
  });

  handle('review:addReworkItem', async (_e, rawParams: unknown) => {
    const parsed = AddReworkItemInputSchema.parse(rawParams);
    return service.addReworkItem(parsed);
  });

  handle('review:removeReworkItem', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        reworkItemId: z.string().min(1).max(128),
      })
      .parse(rawParams);
    return service.removeReworkItem(parsed);
  });

  handle('review:updateHumanVerdict', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        verdict: HumanVerdictSchema,
      })
      .parse(rawParams);
    return service.updateHumanVerdict(parsed);
  });

  handle('review:buildReworkPrompt', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
      })
      .parse(rawParams);
    return service.buildReworkPrompt(parsed);
  });

  handle('review:getZoneStudioData', async (_e, rawParams: unknown) => {
    const parsed = z.object({ sessionId: z.string().min(1).max(128) }).parse(rawParams);
    return service.getZoneStudioData(parsed.sessionId);
  });

  handle('review:saveLocalZoneConfig', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        config: ZoneConfigV1Schema,
        exportToRepo: z.boolean(),
      })
      .parse(rawParams);
    return service.saveZoneConfig(parsed);
  });

  handle('review:getStorageStats', async () => service.getStorageStats());

  handle('review:cleanupWorkspaceSnapshots', async (_e, rawId: unknown) => {
    const workspaceId = z.string().min(1).max(128).parse(rawId);
    return service.cleanupWorkspaceSnapshots(workspaceId);
  });

  handle('review:toggleWorkspacePersistence', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        workspaceId: z.string().min(1).max(128),
        disablePersistence: z.boolean(),
      })
      .parse(rawParams);
    return service.toggleWorkspacePersistence(parsed);
  });

  handle('review:copyTextToClipboard', async (_e, rawText: unknown) => {
    const text = z.string().max(500_000).parse(rawText);
    clipboard.writeText(text);
    return true;
  });

  /* ==================== Phase 3: 外部 Agent 协议 & 直连 LLM IPC ==================== */

  handle('review:buildAgentReviewPrompt', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
      })
      .parse(rawParams);
    return service.buildAgentReviewPrompt(parsed);
  });

  handle('review:importExternalAgentReport', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        rawJson: z.string().min(2).max(MAX_SEMANTIC_REPORT_BYTES),
      })
      .parse(rawParams);
    return service.importExternalAgentReport(parsed);
  });

  handle('review:pickAndImportAgentReportFile', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
      })
      .parse(rawParams);
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择外部 AI Agent 生成的审查报告 JSON',
      properties: ['openFile'],
      filters: [{ name: 'JSON 报告', extensions: ['json'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const chosen = res.filePaths[0];
    const st = await fs.lstat(chosen);
    if (!st.isFile() || st.size > MAX_SEMANTIC_REPORT_BYTES) {
      throw new Error('报告文件无效或体积超过 2MB 上限');
    }
    const rawJson = await fs.readFile(chosen, 'utf8');
    return service.importExternalAgentReport({
      sessionId: parsed.sessionId,
      roundId: parsed.roundId,
      rawJson,
    });
  });

  handle('review:updateAssumptionDecision', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        reportId: z.string().min(1).max(128),
        assumptionId: z.string().min(1).max(64),
        decision: z.enum(['pending', 'confirmed', 'rejected']),
        addToReworkIfRejected: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.updateAssumptionDecision(parsed);
  });

  handle('review:updateDecisionChoice', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        reportId: z.string().min(1).max(128),
        decisionId: z.string().min(1).max(64),
        decision: z.enum(['pending', 'approved', 'override_requested']),
        overrideNote: z.string().max(1000).optional(),
        addToFixPool: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.updateDecisionChoice(parsed);
  });

  handle('review:approveAllFilesInRound', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        note: z.string().max(500).optional(),
      })
      .parse(rawParams);
    return service.approveAllFilesInRound(parsed);
  });

  handle('review:executeAdversarialCliReview', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        redToolId: LocalCliToolIdSchema,
        blueToolId: LocalCliToolIdSchema,
      })
      .parse(rawParams);
    return service.executeAdversarialCliReview(parsed);
  });

  handle('review:listLlmProviders', async () => service.listLlmProviders());

  handle('review:saveLlmProvider', async (_e, rawParams: unknown) => {
    const parsed = LlmProviderSaveInputSchema.parse(rawParams);
    return service.saveLlmProvider(parsed);
  });

  handle('review:testLlmProviderConnection', async (_e, rawId: unknown) => {
    const providerId = z.string().min(1).max(64).parse(rawId);
    return service.testLlmProviderConnection(providerId);
  });

  handle('review:prepareLlmSendPreview', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        providerId: z.string().min(1).max(64),
        enableRedaction: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.prepareLlmSendPreview(parsed);
  });

  handle('review:executeLlmSemanticAnalysis', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        providerId: z.string().min(1).max(64),
        previewId: z.string().min(1).max(64).optional(),
        userConfirmedPrivacy: z.boolean().optional(),
        enableRedaction: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.executeLlmSemanticAnalysis(parsed);
  });

  handle('review:listLocalCliTools', async () => service.listLocalCliTools());

  handle('review:prepareLocalCliPreview', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        toolId: LocalCliToolIdSchema,
        enableRedaction: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.prepareLocalCliPreview(parsed);
  });

  handle('review:executeLocalCliSemanticAnalysis', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        toolId: LocalCliToolIdSchema,
        previewId: z.string().min(1).max(128).optional(),
        userConfirmedPrivacy: z.boolean().optional(),
        enableRedaction: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.executeLocalCliSemanticAnalysis(parsed);
  });

  handle('review:executeLocalCliFix', async (_e, rawParams: unknown) => {
    const parsed = ExecuteLocalCliFixInputSchema.parse(rawParams);
    return service.executeLocalCliFix(parsed);
  });

  handle('review:executeLocalCliBatchFix', async (_e, rawParams: unknown) => {
    const parsed = ExecuteLocalCliBatchFixInputSchema.parse(rawParams);
    return service.executeLocalCliBatchFix(parsed);
  });

  handle('review:buildReportHandoffPrompt', async (_e, rawParams: unknown) => {
    const parsed = BuildReportHandoffInputSchema.parse(rawParams);
    return service.buildReportHandoffPrompt(parsed);
  });

  handle('review:exportReportHandoffMarkdown', async (_e, rawParams: unknown) => {
    const parsed = BuildReportHandoffInputSchema.parse(rawParams);
    const { markdown } = await service.buildReportHandoffPrompt(parsed);
    const win = getMainWindow();
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: '导出审查报告转交 Markdown',
      defaultPath: `ai-review-handoff-${new Date().toISOString().slice(0, 10)}.md`,
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await fs.writeFile(res.filePath, markdown, 'utf8');
    return { savedPath: res.filePath };
  });

  handle('review:executeReportHandoffWithCli', async (_e, rawParams: unknown) => {
    const parsed = ExecuteReportHandoffCliInputSchema.parse(rawParams);
    return service.executeReportHandoffWithCli(parsed);
  });

  handle('review:cancelLlmAnalysis', async (_e, rawId: unknown) => {
    const sessionId = z.string().min(1).max(128).parse(rawId);
    return service.cancelLlmAnalysis(sessionId);
  });

  /* ==================== 需求文档投喂、CLI 整理、留档与中途变更同步 ==================== */

  handle('review:pickRequirementFiles', async () => {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择要投喂的任意格式需求文件（支持多选）',
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    return extractRequirementPaths(res.filePaths);
  });

  handle('review:pickRequirementFolders', async () => {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择需求文件夹（自动递归扫描子目录中所有格式资料）',
      properties: ['openDirectory', 'multiSelections'],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    return extractRequirementPaths(res.filePaths);
  });

  handle('review:extractRequirementPaths', async (_e, rawPaths: unknown) => {
    const paths = z.array(z.string().min(1).max(2048)).min(1).max(40).parse(rawPaths);
    return extractRequirementPaths(paths);
  });

  handle('review:listRequirementDocs', async (_e, rawParams: unknown) => {
    const parsed = z.object({ repositoryId: z.string().min(1).max(128) }).parse(rawParams);
    return service.listRequirementDocs(parsed.repositoryId);
  });

  handle('review:getRequirementDocDetail', async (_e, rawParams: unknown) => {
    const parsed = z.object({ docId: z.string().min(1).max(128) }).parse(rawParams);
    return service.getRequirementDocDetail(parsed.docId);
  });

  handle('review:organizeRequirementWithCli', async (_e, rawParams: unknown) => {
    const parsed = OrganizeRequirementInputSchema.parse(rawParams);
    return service.organizeRequirementWithCli(parsed);
  });

  handle('review:syncRequirementChangeWithCli', async (_e, rawParams: unknown) => {
    const parsed = SyncRequirementChangeInputSchema.parse(rawParams);
    return service.syncRequirementChangeWithCli(parsed);
  });

  handle('review:bindRequirementDocToSession', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        docId: z.string().min(1).max(128).nullable(),
        applyRecommendedBlocks: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.bindRequirementDocToSession(parsed);
  });

  handle('review:syncRequirementDocToRepoFile', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        docId: z.string().min(1).max(128),
        repoRelPath: SafeRelativePathSchema.optional(),
        disableAutoSync: z.boolean().optional(),
      })
      .parse(rawParams);
    return service.syncRequirementDocToRepoFile(parsed);
  });

  handle('review:exportRequirementDocMarkdown', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        docId: z.string().min(1).max(128),
        version: z.number().int().min(1).max(9999).optional(),
      })
      .parse(rawParams);
    const { fileName, markdown } = await service.getRequirementMarkdownForExport(parsed);
    const win = getMainWindow();
    const res = await dialog.showSaveDialog(win ?? undefined!, {
      title: '导出需求留档 Markdown',
      defaultPath: fileName,
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await fs.writeFile(res.filePath, markdown, 'utf8');
    return { savedPath: res.filePath };
  });

  handle('review:pushRequirementChangesToRework', async (_e, rawParams: unknown) => {
    const parsed = z
      .object({
        sessionId: z.string().min(1).max(128),
        roundId: z.string().min(1).max(128),
        docId: z.string().min(1).max(128),
        version: z.number().int().min(1).max(9999).optional(),
      })
      .parse(rawParams);
    return service.pushRequirementChangesToRework(parsed);
  });

  handle('review:deleteRequirementDoc', async (_e, rawParams: unknown) => {
    const parsed = z.object({ docId: z.string().min(1).max(128) }).parse(rawParams);
    return service.deleteRequirementDoc(parsed.docId);
  });
}
