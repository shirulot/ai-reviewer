/**
 * Electron 渲染进程最小权限预加载桥接（ADR / P0-06）
 * 仅暴露严格类型化的业务 IPC 通道，严禁向渲染层泄露 fs、child_process 或通用 ipcRenderer。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopBridge } from '@core/domain/types';

const desktopBridge: DesktopBridge = {
  platform: process.platform,
  listWorkspaces: () => ipcRenderer.invoke('review:listWorkspaces'),
  pickAndOpenRepository: () => ipcRenderer.invoke('review:pickAndOpenRepository'),
  openRepositoryByPath: (repoPath) => ipcRenderer.invoke('review:openRepositoryByPath', repoPath),
  pickCompanionRepository: () => ipcRenderer.invoke('review:pickCompanionRepository'),
  getCompanionOverview: (repoPath) => ipcRenderer.invoke('review:getCompanionOverview', repoPath),
  switchProjectRole: (params) => ipcRenderer.invoke('review:switchProjectRole', params),
  loadDemoWorkspace: () => ipcRenderer.invoke('review:loadDemoWorkspace'),
  simulateDemoAiFix: (sessionId) => ipcRenderer.invoke('review:simulateDemoAiFix', sessionId),
  getReviewOverview: (params) => ipcRenderer.invoke('review:getReviewOverview', params),
  captureBaselineAndStartSession: (params) =>
    ipcRenderer.invoke('review:captureBaselineAndStartSession', params),
  listRecentCommits: (params) => ipcRenderer.invoke('review:listRecentCommits', params),
  startCommitReviewSession: (params) =>
    ipcRenderer.invoke('review:startCommitReviewSession', params),
  captureNextRound: (sessionId) => ipcRenderer.invoke('review:captureNextRound', sessionId),
  getFileDiffDetail: (params) => ipcRenderer.invoke('review:getFileDiffDetail', params),
  updateTaskScope: (params) => ipcRenderer.invoke('review:updateTaskScope', params),
  saveFileDecision: (params) => ipcRenderer.invoke('review:saveFileDecision', params),
  saveBlockDecision: (params) => ipcRenderer.invoke('review:saveBlockDecision', params),
  updateFindingStatus: (params) => ipcRenderer.invoke('review:updateFindingStatus', params),
  addReworkItem: (params) => ipcRenderer.invoke('review:addReworkItem', params),
  removeReworkItem: (params) => ipcRenderer.invoke('review:removeReworkItem', params),
  updateHumanVerdict: (params) => ipcRenderer.invoke('review:updateHumanVerdict', params),
  buildReworkPrompt: (params) => ipcRenderer.invoke('review:buildReworkPrompt', params),
  getZoneStudioData: (params) => ipcRenderer.invoke('review:getZoneStudioData', params),
  saveLocalZoneConfig: (params) => ipcRenderer.invoke('review:saveLocalZoneConfig', params),
  getStorageStats: () => ipcRenderer.invoke('review:getStorageStats'),
  cleanupWorkspaceSnapshots: (workspaceId) =>
    ipcRenderer.invoke('review:cleanupWorkspaceSnapshots', workspaceId),
  toggleWorkspacePersistence: (params) =>
    ipcRenderer.invoke('review:toggleWorkspacePersistence', params),
  copyTextToClipboard: (text) => ipcRenderer.invoke('review:copyTextToClipboard', text),
  buildAgentReviewPrompt: (params) => ipcRenderer.invoke('review:buildAgentReviewPrompt', params),
  importExternalAgentReport: (params) =>
    ipcRenderer.invoke('review:importExternalAgentReport', params),
  pickAndImportAgentReportFile: (params) =>
    ipcRenderer.invoke('review:pickAndImportAgentReportFile', params),
  updateAssumptionDecision: (params) =>
    ipcRenderer.invoke('review:updateAssumptionDecision', params),
  updateDecisionChoice: (params) => ipcRenderer.invoke('review:updateDecisionChoice', params),
  approveAllFilesInRound: (params) => ipcRenderer.invoke('review:approveAllFilesInRound', params),
  executeAdversarialCliReview: (params) =>
    ipcRenderer.invoke('review:executeAdversarialCliReview', params),
  listLlmProviders: () => ipcRenderer.invoke('review:listLlmProviders'),
  saveLlmProvider: (params) => ipcRenderer.invoke('review:saveLlmProvider', params),
  testLlmProviderConnection: (providerId) =>
    ipcRenderer.invoke('review:testLlmProviderConnection', providerId),
  prepareLlmSendPreview: (params) => ipcRenderer.invoke('review:prepareLlmSendPreview', params),
  executeLlmSemanticAnalysis: (params) =>
    ipcRenderer.invoke('review:executeLlmSemanticAnalysis', params),
  listLocalCliTools: () => ipcRenderer.invoke('review:listLocalCliTools'),
  prepareLocalCliPreview: (params) => ipcRenderer.invoke('review:prepareLocalCliPreview', params),
  executeLocalCliSemanticAnalysis: (params) =>
    ipcRenderer.invoke('review:executeLocalCliSemanticAnalysis', params),
  executeLocalCliFix: (params) => ipcRenderer.invoke('review:executeLocalCliFix', params),
  executeLocalCliBatchFix: (params) => ipcRenderer.invoke('review:executeLocalCliBatchFix', params),
  buildReportHandoffPrompt: (params) =>
    ipcRenderer.invoke('review:buildReportHandoffPrompt', params),
  exportReportHandoffMarkdown: (params) =>
    ipcRenderer.invoke('review:exportReportHandoffMarkdown', params),
  executeReportHandoffWithCli: (params) =>
    ipcRenderer.invoke('review:executeReportHandoffWithCli', params),
  cancelLlmAnalysis: (sessionId) => ipcRenderer.invoke('review:cancelLlmAnalysis', sessionId),
  pickRequirementFiles: () => ipcRenderer.invoke('review:pickRequirementFiles'),
  pickRequirementFolders: () => ipcRenderer.invoke('review:pickRequirementFolders'),
  extractRequirementPaths: (paths) => ipcRenderer.invoke('review:extractRequirementPaths', paths),
  getPathForDroppedFile: (file) => webUtils.getPathForFile(file),
  listRequirementDocs: (params) => ipcRenderer.invoke('review:listRequirementDocs', params),
  getRequirementDocDetail: (params) => ipcRenderer.invoke('review:getRequirementDocDetail', params),
  organizeRequirementWithCli: (params) =>
    ipcRenderer.invoke('review:organizeRequirementWithCli', params),
  syncRequirementChangeWithCli: (params) =>
    ipcRenderer.invoke('review:syncRequirementChangeWithCli', params),
  bindRequirementDocToSession: (params) =>
    ipcRenderer.invoke('review:bindRequirementDocToSession', params),
  syncRequirementDocToRepoFile: (params) =>
    ipcRenderer.invoke('review:syncRequirementDocToRepoFile', params),
  exportRequirementDocMarkdown: (params) =>
    ipcRenderer.invoke('review:exportRequirementDocMarkdown', params),
  pushRequirementChangesToRework: (params) =>
    ipcRenderer.invoke('review:pushRequirementChangesToRework', params),
  deleteRequirementDoc: (params) => ipcRenderer.invoke('review:deleteRequirementDoc', params),
};

contextBridge.exposeInMainWorld('desktopBridge', desktopBridge);
