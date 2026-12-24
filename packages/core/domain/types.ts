/**
 * 核心领域模型与接口契约（零 Electron 依赖）
 * 严格遵循 v2.0 评审定稿与 ADR-001 ~ ADR-004（Phase 2 增量扩展三类影响证据、稳定锚点与生命周期）。
 */

/** 内置默认大域标识，也允许项目自定义扩展大域 ID */
export type BuiltinDomainId = 'frontend' | 'contract' | 'backend' | 'infra';

/** 小块保护等级：protected 触碰即触发核心禁区告警 */
export type ProtectionLevel = 'normal' | 'sensitive' | 'protected';

/** 仓库所属端角色：单端仓不再强拆假的前后端分栏 */
export type ProjectRole = 'client' | 'server' | 'fullstack';

/** 分析能力与覆盖率诚实状态（区分未发现风险与未覆盖/失败） */
export type AnalysisStatus =
  | 'complete'
  | 'partial'
  | 'unsupported'
  | 'failed'
  | 'skipped';

/** 顶层大域定义（默认四大域，支持自定义扩展） */
export interface ZoneDomain {
  id: string;
  name: string;
  shortLabel: string;
  /** 语义色槽位（映射到 CSS Token，严禁写死十六进制色值） */
  accentToken: 'fe' | 'contract' | 'be' | 'infra' | 'custom';
  order: number;
}

/** 细粒度小块定义（归属于某个大域） */
export interface ZoneBlock {
  id: string;
  name: string;
  domainId: string;
  description?: string;
  protection: ProtectionLevel;
  includeGlobs: string[];
  excludeGlobs?: string[];
  owner?: string;
}

/** 架构依赖红线规则（Phase 2 静态引擎实时校验） */
export interface BoundaryRule {
  id: string;
  from: string; // 小块 ID 或 "frontend:*"
  to: string;   // 小块 ID 或 "backend:*"
  effect: 'deny' | 'warn';
  reason: string;
}

/**
 * 长期项目架构配置（可选导出至目标仓库 .ai-review/zones.json）
 * 注意：绝不包含短期个人 taskScope，防止污染 Git 仓库或引发多人冲突。
 */
export interface ZoneConfigV1 {
  schemaVersion: '1.0';
  projectName: string;
  projectRole?: ProjectRole;
  projectStackLabel?: string;
  template?:
    | 'fullstack-monorepo'
    | 'fe-be-split'
    | 'mobile-kmp'
    | 'client-single'
    | 'server-single'
    | 'inferred'
    | 'custom';
  domains: ZoneDomain[];
  blocks: ZoneBlock[];
  boundaryRules: BoundaryRule[];
}

/** 打开多仓父目录时发现的子 Git 仓库摘要 */
export interface DiscoveredChildRepo {
  rootPath: string;
  name: string;
  branchName: string | null;
  projectRole: ProjectRole;
  projectStackLabel: string;
}

export type PickRepositoryResult =
  | { kind: 'opened'; overview: ReviewOverviewPayload }
  | { kind: 'multi_repo'; parentPath: string; repos: DiscoveredChildRepo[] }
  | null;

/** 前后端双仓联审时关联对端仓库的轻量摘要 */
export interface CompanionRepoOverview {
  repository: Repository;
  projectRole: ProjectRole;
  projectStackLabel: string;
  sessionId: string;
  fromSnapshotLabel: string;
  toSnapshotLabel: string;
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  highRiskCount: number;
  modifiedBlocks: Array<{
    blockId: string;
    blockName: string;
    changedFiles: number;
    additions: number;
    deletions: number;
    hasDanger: boolean;
    sampleFiles: string[];
  }>;
}

/** 工作空间：可容纳一个或多个仓库（ADR-004 前置多仓扩展位） */
export interface Workspace {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** 敏感项目禁止将源码快照写入私有 CAS 持久化 */
  disableSnapshotPersistence?: boolean;
}

/** Git 仓库记录 */
export interface Repository {
  id: string;
  workspaceId: string;
  name: string;
  rootPath: string;
  gitCommonDir: string;
  createdAt: string;
}

/** 只读 Git 提交摘要（用于一键审查最近 Commit 或历史提交范围） */
export interface GitCommitSummary {
  oid: string;
  shortOid: string;
  parentOids: string[];
  subject: string;
  authorName: string;
  authoredAt: string;
}

/** Worktree 工作目录 */
export interface Worktree {
  id: string;
  repositoryId: string;
  path: string;
  branchName: string | null;
  lastHeadOid: string | null;
  isMain: boolean;
}

/** 任务级个人工作范围（仅存于应用本地 SQLite，绝不写进目标仓库） */
export interface TaskScope {
  allowedBlockIds: string[];
  requirementSummary: string;
  /** 可选：当前会话绑定的需求档案 ID 与绑定时的版本号（用于自动同步需求变更与过期提醒） */
  activeRequirementDocId?: string | null;
  activeRequirementVersion?: number | null;
}

/** 任务开始时冻结的规则快照，防止被审代码自行修改 zones.json 放宽审查标准 */
export interface PolicySnapshot {
  id: string;
  configDigest: string;
  source: 'repo_file' | 'local_override' | 'inferred';
  config: ZoneConfigV1;
  frozenAt: string;
}

/** Workspace 级审查会话（一次 AI 编码任务） */
export interface ReviewSession {
  id: string;
  workspaceId: string;
  title: string;
  taskScope: TaskScope;
  policySnapshot: PolicySnapshot;
  humanVerdict: HumanVerdict;
  createdAt: string;
  updatedAt: string;
}

/**
 * 会话绑定目标（ADR-004）
 * Phase 1~2 业务层限制单 Session 仅含 1 个 mutable Target，
 * 未来零迁移支持前后端分仓联合审查及 readonly_reference 契约参考。
 */
export interface SessionTarget {
  id: string;
  sessionId: string;
  repositoryId: string;
  worktreeId: string;
  worktreePath: string;
  role: 'mutable' | 'readonly_reference';
  baselineSnapshotId: string;
  baselineHeadOid: string | null;
}

/** 稀疏 CAS 快照内的单文件条目（ADR-002） */
export interface SnapshotEntry {
  path: string;
  kind: 'file' | 'symlink' | 'gitlink';
  state: 'present' | 'deleted' | 'skipped';
  contentHash?: string;
  mode?: string;
  size?: number;
  skipReason?: string;
  /** 对 symlink 记录目标路径文本，绝不跟随读取外部文件 */
  symlinkTarget?: string;
  /** 对 submodule 记录 gitlink commit OID */
  gitlinkOid?: string;
}

/** 不可变 Git 基线 + 私有 CAS 稀疏覆盖层快照 */
export interface TargetSnapshot {
  id: string;
  targetId: string;
  repositoryId: string;
  worktreeId: string;
  label: string;
  headOid: string | null;
  branchName: string | null;
  indexEntries: SnapshotEntry[];
  workingEntries: SnapshotEntry[];
  hasPreExistingDirty: boolean;
  incompleteReason?: string;
  createdAt: string;
}

/** 审查轮次（R1, R2, ...） */
export interface ReviewRound {
  id: string;
  sessionId: string;
  roundNumber: number;
  targetId: string;
  snapshotId: string;
  previousSnapshotId: string | null;
  baselineDrift: boolean;
  baselineDriftDetail?: string;
  policyChanged: boolean;
  createdAt: string;
}

/** 四种快照对比视角 */
export type CompareMode =
  | 'round_delta'
  | 'task_cumulative'
  | 'pre_existing'
  | 'head_to_current';

export type FileChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'type_changed'
  | 'untracked';

export type DecisionStatus =
  | 'unreviewed'
  | 'accepted'
  | 'dismissed'
  | 'risk_accepted'
  | 'rework_requested';

/** 跨轮次状态匹配可信度 */
export type AnchorMatchStatus =
  | 'exact'
  | 'migrated'
  | 'ambiguous'
  | 'stale'
  | 'pending_verify'
  | 'still_present'
  | 'new';

export type HumanVerdict = 'in_progress' | 'approved' | 'changes_requested';
export type EngineRecommendation = 'ready_to_review' | 'focus_risks' | 'rework_suggested' | 'incomplete_analysis';

/** 有效抽查优先级（纯确定性分层，帮助审阅者决定哪些必看、哪些低风险可快扫） */
export type FileTriageTier = 'must_review' | 'sample' | 'low_risk_asset';

/** 分层加载第一层：单文件轻量元数据摘要 */
export interface FileDiffMeta {
  fileKey: string;
  targetId: string;
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  additions: number;
  deletions: number;
  blockId: string | null;
  domainId: string | null;
  matchedBlockIds: string[];
  isUnmapped: boolean;
  protection: ProtectionLevel;
  isPreExisting: boolean;
  isOutOfScope: boolean;
  isProtectedTouch: boolean;
  isBinary: boolean;
  isLockfile: boolean;
  isGenerated: boolean;
  isSkipped: boolean;
  skipReason?: string;
  contentFingerprint: string;
  decisionStatus: DecisionStatus;
  decisionNote?: string;
  anchorStatus: AnchorMatchStatus;
  signalCount: number;
  /** 有效抽查分层：优先精读 / 建议抽查 / 低风险资源 */
  triageTier?: FileTriageTier;
  triageReason?: string;
}

export interface DiffLine {
  type: 'context' | 'add' | 'del';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
}

/** 分层加载第二层：按需加载的单文件 Diff 详情 */
export interface FileDiffDetail {
  fileKey: string;
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  isBinary: boolean;
  isSkipped: boolean;
  skipReason?: string;
  lockfileSummary?: string[];
  hunks: DiffHunk[];
  truncated: boolean;
  totalLines: number;
}

/** 正交小块状态（P1-03：拒绝用单一互斥枚举掩盖复合状态） */
export interface BlockState {
  blockId: string;
  blockName: string;
  domainId: string;
  change: 'modified' | 'unchanged';
  scope: 'allowed' | 'out_of_scope' | 'unconfigured';
  impacted: boolean;
  protection: ProtectionLevel;
  violations: {
    scopeViolationCount: number;
    dependencyViolationCount: number;
    protectedTouchCount: number;
  };
  analysisStatus: AnalysisStatus;
  changedFiles: number;
  additions: number;
  deletions: number;
  unreviewedFileCount: number;
  reworkFileCount: number;
  preExistingFileCount: number;
  riskCount: number;
}

/** 三类影响关系证据等级（P0-04：绝不把推测性路由匹配冒充确定源码依赖） */
export type ImpactEvidenceKind =
  | 'source_dependency'   // TS/JS AST 静态 import/export 解析
  | 'explicit_contract'   // 共享 DTO / OpenAPI 显式契约依赖
  | 'inferred_link';      // HTTP 方法/规范化路径字面量推测性关联（低置信需确认）

export interface ImpactNode {
  id: string;
  label: string;
  blockId: string | null;
  domainId: string | null;
  ring: 0 | 1 | 2;
  isModified: boolean;
  isProtected: boolean;
  isOutOfScope: boolean;
  changedFiles: number;
  riskCount: number;
}

export interface ImpactEdge {
  id: string;
  source: string;
  target: string;
  evidenceKind: ImpactEvidenceKind;
  confidence: 'high' | 'medium' | 'low';
  evidenceText: string;
  sourceFile?: string;
  sourceLine?: number;
  targetFile?: string;
  isCrossDomain: boolean;
  isBoundaryViolation: boolean;
  violationRuleId?: string;
  violationReason?: string;
}

export type ContractChangeSeverity = 'breaking_candidate' | 'additive' | 'modified';

export interface ContractChangeItem {
  id: string;
  filePath: string;
  blockId: string | null;
  domainId: string | null;
  contractKind: 'ts_interface' | 'ts_type' | 'ts_function' | 'openapi_endpoint';
  symbolName: string;
  changeType:
    | 'field_removed'
    | 'field_type_changed'
    | 'field_added_required'
    | 'field_added_optional'
    | 'param_changed'
    | 'endpoint_removed'
    | 'symbol_removed';
  severity: ContractChangeSeverity;
  summary: string;
  beforeSnippet?: string;
  afterSnippet?: string;
  lineNumber?: number;
  affectedConsumers: Array<{
    filePath: string;
    blockId: string | null;
    domainId: string | null;
    lineNumber?: number;
  }>;
}

export interface ImpactGraphPayload {
  nodes: ImpactNode[];
  edges: ImpactEdge[];
  contractChanges: ContractChangeItem[];
  truncated: boolean;
  maxDepth: number;
  stats: {
    ring0Count: number;
    ring1Count: number;
    ring2Count: number;
    violationEdgeCount: number;
    crossDomainEdgeCount: number;
  };
}

export type FindingSeverity = 'high' | 'medium' | 'low';
export type FindingSource = 'deterministic_rule' | 'external_agent' | 'llm_provider';
export type FindingCategory =
  | 'scope_violation'
  | 'protected_zone'
  | 'boundary_violation'
  | 'contract_breaking'
  | 'test_integrity'
  | 'error_swallowing'
  | 'async_lifecycle'
  | 'entropy_security'
  | 'baseline_drift'
  | 'policy_tampered'
  | 'pre_existing_overlap'
  | 'lockfile_or_deps'
  | 'skipped_analysis';

/** 跨轮次问题完整生命周期（P0-03） */
export type FindingLifecycleStatus =
  | 'open'
  | 'rework_requested'
  | 'pending_verify'
  | 'resolved'
  | 'still_present'
  | 'reopened'
  | 'unverified'
  | 'dismissed'
  | 'risk_accepted';

/** 跨轮次稳定问题定位锚点（行号仅用于展示跳转，不作为唯一主键） */
export interface StableAnchor {
  anchorKey: string;
  ruleId: string;
  targetId: string;
  filePath: string;
  symbolPath?: string;
  normalizedSnippetHash: string;
  contextHash: string;
  lineNumber?: number;
}

/** 持久化在 SQLite 中的单条 Finding 审阅记录 */
export interface StoredFindingState {
  id: string;
  sessionId: string;
  roundId: string;
  anchorKey: string;
  ruleId: string;
  targetId: string;
  filePath: string;
  symbolPath?: string;
  normalizedSnippetHash: string;
  contextHash: string;
  lineNumber?: number;
  lifecycleStatus: FindingLifecycleStatus;
  humanNote: string;
  updatedAt: string;
}

/** 证据化风险发现（严格区分可观察事实与风险说明） */
export interface ReviewFinding {
  id: string;
  ruleId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  confidence: 'high' | 'medium' | 'low';
  source: FindingSource;
  title: string;
  observableFact: string;
  riskExplanation: string;
  coverageNote?: string;
  targetId: string;
  filePath?: string;
  lineNumber?: number;
  codeSnippet?: string;
  blockId?: string | null;
  domainId?: string | null;
  anchor?: StableAnchor;
  lifecycleStatus: FindingLifecycleStatus;
  matchStatus?: AnchorMatchStatus;
  humanNote?: string;
}

/** 人工审阅决定记录（落 SQLite） */
export interface ReviewDecision {
  id: string;
  sessionId: string;
  roundId: string;
  targetId: string;
  filePath: string;
  status: DecisionStatus;
  note: string;
  contentFingerprint: string;
  anchorStatus: AnchorMatchStatus;
  updatedAt: string;
}

/** 返工事项（支持按文件批注或按整块越界创建） */
export interface ReworkItem {
  id: string;
  sessionId: string;
  roundId: string;
  targetId: string;
  blockId: string | null;
  filePath: string | null;
  lineRange?: string;
  reasonCategory: 'out_of_scope' | 'protected_zone' | 'logic_issue' | 'requirement_gap' | 'other';
  instruction: string;
  status: 'open' | 'pending_verify' | 'resolved';
  createdAt: string;
}

/** 分析覆盖率摘要（诚实暴露当前支持与未覆盖的能力） */
export interface CoverageSummary {
  gitDiffStatus: AnalysisStatus;
  zoneMatchingStatus: AnalysisStatus;
  astDependencyStatus: AnalysisStatus;
  semanticReviewStatus: AnalysisStatus;
  skippedFileCount: number;
  unmappedFileCount: number;
  parsedAstFiles: number;
  unsupportedLanguageFiles: number;
  unsupportedExtensions: string[];
  explicitContractFiles: number;
  notes: string[];
}

/** 主界面渲染使用的轻量化审查视图载荷（不含全量代码内容） */
export interface ReviewOverviewPayload {
  workspace: Workspace;
  repository: Repository;
  session: ReviewSession;
  target: SessionTarget;
  rounds: ReviewRound[];
  activeRound: ReviewRound;
  compareMode: CompareMode;
  fromSnapshotLabel: string;
  toSnapshotLabel: string;
  /** 当前对比差异摘要（用于外部 Agent / LLM 报告快照绑定防过期） */
  currentDiffDigest: string;
  recommendedView: 'blueprint' | 'workbench';
  engineRecommendation: EngineRecommendation;
  coverage: CoverageSummary;
  domains: ZoneDomain[];
  blocksState: BlockState[];
  filesMeta: FileDiffMeta[];
  findings: ReviewFinding[];
  impactGraph: ImpactGraphPayload;
  /** Phase 3：已融合的外部 Agent / 直连 LLM 语义报告（过期报告显式标 stale，不覆盖结论） */
  semanticReport: StoredSemanticReport | null;
  /** 当前会话累计直连 LLM 费用与用量账本 */
  llmUsage: SessionLlmUsageSummary;
  /** 当前会话锚定的需求留档摘要（若已绑定） */
  activeRequirement?: ActiveRequirementBrief | null;
  /** 当前仓库下已留档的需求档案总数 */
  requirementDocCount?: number;
  reworkItems: ReworkItem[];
  stats: {
    totalFiles: number;
    totalAdditions: number;
    totalDeletions: number;
    outOfScopeByDomain: Record<string, number>;
    protectedTouchFiles: number;
    preExistingOverlapFiles: number;
    unreviewedFiles: number;
    reworkOpenCount: number;
  };
  isDemoWorkspace: boolean;
  canSimulateDemoFix: boolean;
}

/* ==================== Phase 3: 外部 Agent 协议 & 直连 LLM 契约 ==================== */

export interface AnalysisProvenance {
  sessionId: string;
  snapshotId: string;
  diffDigest: string;
  policyDigest: string;
  analyzerVersion: string;
  providerLabel: string;
  generatedAt: string;
}

export interface RequirementTraceItem {
  id: string;
  title: string;
  status: 'met' | 'partial' | 'deviated';
  mappedBlockIds: string[];
  evidenceFiles: string[];
  summary: string;
}

export interface ScopeCreepItem {
  id: string;
  filePath: string;
  blockId: string | null;
  kind: 'unrelated_refactor' | 'style_noise' | 'unrequested_feature' | 'out_of_zone';
  reason: string;
}

export interface AIAssumptionItem {
  id: string;
  assumption: string;
  riskIfWrong: string;
  relatedFiles: string[];
  decision: 'pending' | 'confirmed' | 'rejected';
}

export interface BehaviorFlowStep {
  label: string;
  kind: 'entry' | 'action' | 'branch' | 'fallback' | 'io';
  detail?: string;
}

/** 行为与流程变化卡（从海量文件 Diff 上抽一层：让人类 15 秒看懂改前/改后用户与系统行为变化） */
export interface BehaviorChangeItem {
  id: string;
  title: string;
  beforeBehavior: string;
  afterBehavior: string;
  entryPoints: string[];
  impactLevel: 'high' | 'medium' | 'low';
  relatedFiles: string[];
  flowSteps: BehaviorFlowStep[];
}

/** AI 隐式决策拍板卡（把几千行代码压缩成 3~8 张关键决策卡，审方案而非逐行看代码） */
export interface AIDecisionItem {
  id: string;
  topic: string;
  aiChoice: string;
  alternatives: string[];
  tradeoff: string;
  impact: 'high' | 'medium' | 'low';
  evidenceFile?: string;
  evidenceLine?: number;
  decision: 'pending' | 'approved' | 'override_requested';
  overrideNote?: string;
}

/** 对外接缝与契约变化（API / DTO / 路由埋点 / 组件 Props / 存储键 / 权限） */
export interface ContractSeamItem {
  id: string;
  seamType: 'api' | 'model_dto' | 'ui_props' | 'route_event' | 'storage_config' | 'permission';
  name: string;
  changeSummary: string;
  breakingRisk: 'breaking' | 'compatible' | 'needs_check';
  filePath?: string;
  lineNumber?: number;
}

/** 人话行为验收场景清单（审“覆盖了哪些场景、漏了哪些边界”，而非逐行看实现） */
export interface ScenarioProofItem {
  id: string;
  scenario: string;
  expectedOutcome: string;
  status: 'covered' | 'unverified' | 'missing_edge';
  evidence: string;
  filePath?: string;
  lineNumber?: number;
}

/** 红蓝对抗双 AI 深度审查战报 */
export interface AdversarialReviewMeta {
  redLabel: string;
  blueLabel: string;
  redProposedFindings: number;
  blueDismissedNoise: number;
  confirmedHardBugs: number;
  debateSummary: string;
}

export interface SemanticFindingDraft {
  id?: string;
  ruleId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  confidence: 'high' | 'medium' | 'low';
  title: string;
  observableFact: string;
  riskExplanation: string;
  filePath?: string;
  lineNumber?: number;
}

export interface SemanticReviewPayload {
  schemaVersion: '1.0';
  provenance: AnalysisProvenance;
  summaryNote: string;
  requirements: RequirementTraceItem[];
  scopeCreep: ScopeCreepItem[];
  assumptions: AIAssumptionItem[];
  findings: SemanticFindingDraft[];
  /** AI 时代高抽象层审查简报：行为流程图 + AI 隐式决策拍板 + 对外契约接缝 + 场景验收清单 + 红蓝对抗元数据 */
  behaviorChanges?: BehaviorChangeItem[];
  decisions?: AIDecisionItem[];
  contractSeams?: ContractSeamItem[];
  scenarioProofs?: ScenarioProofItem[];
  adversarialMeta?: AdversarialReviewMeta;
}

export type SemanticStaleStatus =
  | 'fresh'
  | 'stale_snapshot'
  | 'stale_diff'
  | 'policy_mismatch'
  | 'session_mismatch';

export interface StoredSemanticReport {
  id: string;
  sessionId: string;
  roundId: string;
  source: 'external_agent' | 'llm_provider';
  staleStatus: SemanticStaleStatus;
  staleReason?: string;
  /** 未通过真实路径存在性核验而被降级剥离的幻觉引用计数 */
  unverifiedPathCount: number;
  payload: SemanticReviewPayload;
  importedAt: string;
}

export type LLMProviderKind = 'openai-compatible' | 'gemini' | 'anthropic';

export type LocalCliToolId = 'codex' | 'agy' | 'dsh' | 'claude';

export interface LocalCliToolStatus {
  id: LocalCliToolId;
  displayName: string;
  group: 'primary' | 'other';
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  installHint: string;
  sandboxNote: string;
}

export interface ExecuteLocalCliFixInput {
  sessionId: string;
  roundId: string;
  toolId: LocalCliToolId;
  filePath: string;
  lineNumber?: number | null;
  /** 携带给 AI 的具体修改意见（来自人工批注和/或审查风险项） */
  instruction: string;
  /** 若从单条风险卡触发，附带完整风险与锚点信息以便跨轮次核验 */
  finding?: {
    id: string;
    title: string;
    observableFact: string;
    riskExplanation: string;
    ruleId: string;
    anchorKey?: string;
    symbolPath?: string;
    normalizedSnippetHash?: string;
    contextHash?: string;
  };
}

export interface ExecuteLocalCliBatchFixInput {
  sessionId: string;
  roundId: string;
  toolId: LocalCliToolId;
  /** 可选：提交整个修改池时的补充整体要求 */
  extraInstruction?: string;
}

export interface ExecuteLocalCliFixResult {
  overview: ReviewOverviewPayload;
  toolId: LocalCliToolId;
  toolDisplayName: string;
  didModifyFiles: boolean;
  modifiedFiles: string[];
  submittedItemCount?: number;
  replySummary: string;
}

/** 转交整份审查简报给 AI 时的可选分块配置 */
export interface ReportHandoffSections {
  includeBehavior: boolean;
  includeFindings: boolean;
  includeScopeCreep: boolean;
  includeDecisions: boolean;
  includeSeams: boolean;
  includeMissingScenarios: boolean;
}

/** 报告转交模式：复制交接 Prompt / 本机 CLI 直接按报告修 / 本机 CLI 只读代审浓缩结论 */
export type ReportHandoffMode = 'copy_prompt' | 'cli_fix' | 'cli_triage';

export interface BuildReportHandoffInput {
  sessionId: string;
  roundId: string;
  mode: ReportHandoffMode;
  sections: ReportHandoffSections;
  extraInstruction?: string;
}

export interface ExecuteReportHandoffCliInput {
  sessionId: string;
  roundId: string;
  toolId: LocalCliToolId;
  mode: 'cli_fix' | 'cli_triage';
  sections: ReportHandoffSections;
  extraInstruction?: string;
}

/** 懒人代审模式（只读浓缩结论）返回的结构化拍板简报 */
export interface ReportHandoffTriageResult {
  verdict: 'ship_ready' | 'fix_then_ship' | 'needs_human_decision';
  oneLineSummary: string;
  mustDecideByHuman: Array<{
    topic: string;
    recommendation: string;
    whyHumanMatters: string;
  }>;
  autoFixableItems: string[];
  safeToIgnoreNote?: string;
  toolId: LocalCliToolId;
  toolDisplayName: string;
  rawReply: string;
}

export type ExecuteReportHandoffResult =
  | {
      mode: 'cli_fix';
      fixResult: ExecuteLocalCliFixResult;
    }
  | {
      mode: 'cli_triage';
      triage: ReportHandoffTriageResult;
    };

export interface LocalCliSendPreview {
  previewId: string;
  toolId: LocalCliToolId;
  toolDisplayName: string;
  commandSummary: string;
  includedFiles: Array<{
    path: string;
    estimatedTokens: number;
    redactionCount: number;
  }>;
  excludedFiles: Array<{
    path: string;
    reason: string;
  }>;
  totalRedactions: number;
  redactionCategories: string[];
  estimatedInputTokens: number;
  redactedPromptPreview: string;
  privacyDisclaimer: string;
}

export interface LLMProviderConfig {
  id: string;
  kind: LLMProviderKind;
  displayName: string;
  /** 界面分组：常用主通道（primary）或其他折叠通道（other，如 Claude） */
  group?: 'primary' | 'other';
  baseUrl: string;
  model: string;
  enabled: boolean;
  /** 严禁向渲染层返回明文 API Key，仅暴露配置状态与尾号 */
  hasApiKeyConfigured: boolean;
  apiKeyHint?: string;
  /** 成本与 Token 护栏 */
  maxInputTokens: number;
  maxOutputTokens: number;
  maxSingleRequestUsd: number;
  maxSessionUsd: number;
  /** 估算单价（USD / 1M tokens），供发送前透明预览 */
  inputPricePerMillionUsd: number;
  outputPricePerMillionUsd: number;
}

export interface LlmSendPreviewFile {
  path: string;
  included: boolean;
  reason: string;
  estimatedTokens: number;
  redactionCount: number;
}

export interface LlmSendPreview {
  previewId: string;
  providerId: string;
  providerKind: LLMProviderKind;
  providerDisplayName: string;
  targetEndpoint: string;
  model: string;
  includedFiles: LlmSendPreviewFile[];
  excludedFiles: LlmSendPreviewFile[];
  totalRedactions: number;
  redactionCategories: string[];
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
  sessionSpentUsd: number;
  budgetExceededReason?: string;
  /** 经敏感排除与一致性占位符脱敏后的实际外发上下文预览 */
  redactedPromptPreview: string;
  privacyDisclaimer: string;
}

export interface SessionLlmUsageSummary {
  requestCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalEstimatedUsd: number;
}

/** 本地存储空间与健康统计（设置页使用） */
export interface StorageStats {
  dbPath: string;
  casDir: string;
  sqliteEngine: 'node:sqlite' | 'better-sqlite3';
  sessionCount: number;
  snapshotCount: number;
  casObjectCount: number;
  casTotalBytes: number;
}

/* ==================== 需求文档投喂、CLI 整理、留档与中途变更同步 ==================== */

export type RequirementItemPriority = 'p0' | 'p1' | 'p2';
export type RequirementItemStatus = 'active' | 'added' | 'modified' | 'removed';

/** 结构化单条需求（保留跨版本稳定 ID，用于中途变更精准 diff 与代码核验） */
export interface RequirementSpecItem {
  id: string;
  title: string;
  priority: RequirementItemPriority;
  description: string;
  acceptanceCriteria: string[];
  edgeCases: string[];
  affectedBlockIds: string[];
  status: RequirementItemStatus;
  changeNote?: string;
}

/** 版本间单条变更对照记录（中途需求变更时由 CLI 对比上一版生成） */
export interface RequirementChangeEntry {
  itemId: string;
  title: string;
  changeType: 'added' | 'modified' | 'removed';
  beforeSummary?: string;
  afterSummary?: string;
  impactNote: string;
}

/** CLI 整理输出的结构化规范需求文档（schemaVersion 1.0） */
export interface StructuredRequirementSpec {
  schemaVersion: '1.0';
  title: string;
  summary: string;
  background?: string;
  items: RequirementSpecItem[];
  constraints: string[];
  nonGoals: string[];
  openQuestions: string[];
  recommendedBlockIds: string[];
  changeSummary?: string;
  changeEntries: RequirementChangeEntry[];
  organizedMarkdown: string;
}

/** 投喂的原始附件元信息（留档追溯） */
export interface RequirementSourceAttachment {
  fileName: string;
  filePath?: string;
  format: string;
  charCount: number;
  warning?: string;
}

/** 需求文档的单个不可变留档版本快照（v1 / v2 / v3 ...） */
export interface RequirementRevision {
  id: string;
  docId: string;
  version: number;
  changeKind: 'initial' | 'change_sync';
  changeReason: string;
  rawInputText: string;
  attachments: RequirementSourceAttachment[];
  spec: StructuredRequirementSpec;
  cliToolId: LocalCliToolId;
  cliToolLabel: string;
  createdAt: string;
}

/** 项目级留档需求主记录（挂载在具体仓库下，可跨会话复用与版本演进） */
export interface RequirementDoc {
  id: string;
  workspaceId: string;
  repositoryId: string;
  slug: string;
  title: string;
  status: 'active' | 'archived';
  currentVersion: number;
  /** 可选：若开启同步留档到仓库文档，记录仓库内相对路径（如 .ai-review/requirements/xxx.md） */
  repoArchiveRelPath: string | null;
  /** 应用私有数据目录的持久化 Markdown 留档路径（始终自动落盘） */
  localArchiveFilePath: string;
  createdAt: string;
  updatedAt: string;
}

/** 需求档案完整详情（含主档、全部历史版本、最新快照） */
export interface RequirementDocDetail {
  doc: RequirementDoc;
  revisions: RequirementRevision[];
  latestRevision: RequirementRevision;
}

/** 嵌入 ReviewOverviewPayload 的轻量需求锚定摘要（供决策简报台实时展示与变更预警） */
export interface ActiveRequirementBrief {
  docId: string;
  title: string;
  currentVersion: number;
  boundVersion: number;
  /** 需求在绑定之后发生过中途变更，或当前简报生成时间早于最新需求更新时间 */
  hasUnreviewedRequirementChange: boolean;
  summary: string;
  activeItemCount: number;
  lastChangeSummary?: string;
  lastChangedCount: number;
  repoArchiveRelPath: string | null;
  localArchiveFilePath: string;
  updatedAt: string;
}

/** 通过文件选择器抽取后的需求源文档 */
export interface PickedRequirementFile {
  fileName: string;
  filePath: string;
  format: string;
  charCount: number;
  content: string;
  warning?: string;
}

/** 初次投喂需求并交由本机 CLI 整理留档的入参 */
export interface OrganizeRequirementInput {
  repositoryId: string;
  sessionId?: string;
  toolId: LocalCliToolId;
  titleHint?: string;
  rawText: string;
  attachments?: Array<{
    fileName: string;
    filePath?: string;
    format: string;
    content: string;
    warning?: string;
  }>;
  /** 是否自动绑定为当前审查会话的需求基准（默认 true） */
  bindToSession?: boolean;
  /** 是否按 CLI 推荐同步更新允许改动区片白名单（默认 false，不强行覆盖用户手工勾选） */
  applyRecommendedBlocks?: boolean;
  /** 可选：同步留档到仓库内 Markdown 路径（默认不写仓库） */
  syncToRepoRelPath?: string | null;
}

/** 中途需求变更并交由本机 CLI 增量同步留档的入参 */
export interface SyncRequirementChangeInput {
  docId: string;
  sessionId?: string;
  toolId: LocalCliToolId;
  changeReason: string;
  rawChangeText: string;
  attachments?: Array<{
    fileName: string;
    filePath?: string;
    format: string;
    content: string;
    warning?: string;
  }>;
  /** 同步后自动更新已绑定会话的 requirementSummary（默认 true） */
  syncToSession?: boolean;
  /** 是否按新变更同步扩充允许改动区片白名单 */
  applyRecommendedBlocks?: boolean;
  /** 是否把本次变更条目直接追加到当前会话的修改池 */
  pushChangesToRework?: boolean;
}

/** Preload 暴露给渲染进程的严格类型化桌面桥接契约 */
export interface DesktopBridge {
  /** 运行平台标识（'win32' | 'darwin' | 'linux'），用于适配标题栏布局与系统习惯 */
  platform: string;
  listWorkspaces(): Promise<Array<{ workspace: Workspace; repository: Repository; latestSessionId?: string }>>;
  pickAndOpenRepository(): Promise<PickRepositoryResult>;
  openRepositoryByPath(repoPath: string): Promise<ReviewOverviewPayload>;
  pickCompanionRepository(): Promise<CompanionRepoOverview | null>;
  getCompanionOverview(repoPath: string): Promise<CompanionRepoOverview>;
  switchProjectRole(params: {
    sessionId: string;
    role: ProjectRole;
    stackLabel?: string;
  }): Promise<ReviewOverviewPayload>;
  loadDemoWorkspace(): Promise<ReviewOverviewPayload>;
  simulateDemoAiFix(sessionId: string): Promise<ReviewOverviewPayload>;
  getReviewOverview(params: {
    sessionId: string;
    roundId?: string;
    compareMode?: CompareMode;
  }): Promise<ReviewOverviewPayload>;
  captureBaselineAndStartSession(params: {
    repositoryId: string;
    title: string;
    requirementSummary: string;
    allowedBlockIds: string[];
  }): Promise<ReviewOverviewPayload>;
  listRecentCommits(params: { repositoryId: string; limit?: number }): Promise<GitCommitSummary[]>;
  startCommitReviewSession(params: {
    repositoryId: string;
    fromRef?: string | null;
    toRef: string;
    /** 为 true 时把 fromRef 本身改动也纳入联查（基线自动取 fromRef 的父提交，若为 Root 则取空仓库） */
    includeFromCommit?: boolean;
    title?: string;
    requirementSummary?: string;
    allowedBlockIds?: string[];
  }): Promise<ReviewOverviewPayload>;
  captureNextRound(sessionId: string): Promise<ReviewOverviewPayload>;
  getFileDiffDetail(params: {
    sessionId: string;
    roundId: string;
    compareMode: CompareMode;
    targetId: string;
    filePath: string;
  }): Promise<FileDiffDetail>;
  updateTaskScope(params: {
    sessionId: string;
    allowedBlockIds: string[];
    requirementSummary: string;
  }): Promise<ReviewOverviewPayload>;
  saveFileDecision(params: {
    sessionId: string;
    roundId: string;
    targetId: string;
    filePath: string;
    status: DecisionStatus;
    note: string;
    contentFingerprint: string;
  }): Promise<ReviewOverviewPayload>;
  saveBlockDecision(params: {
    sessionId: string;
    roundId: string;
    targetId: string;
    blockId: string;
    status: 'accepted' | 'dismissed';
    note?: string;
  }): Promise<ReviewOverviewPayload>;
  updateFindingStatus(params: {
    sessionId: string;
    roundId: string;
    anchorKey: string;
    ruleId: string;
    targetId: string;
    filePath: string;
    symbolPath?: string;
    normalizedSnippetHash: string;
    contextHash: string;
    lineNumber?: number;
    status: FindingLifecycleStatus;
    note: string;
  }): Promise<ReviewOverviewPayload>;
  addReworkItem(params: {
    sessionId: string;
    roundId: string;
    targetId: string;
    blockId: string | null;
    filePath: string | null;
    lineRange?: string;
    reasonCategory: ReworkItem['reasonCategory'];
    instruction: string;
  }): Promise<ReviewOverviewPayload>;
  removeReworkItem(params: { sessionId: string; reworkItemId: string }): Promise<ReviewOverviewPayload>;
  updateHumanVerdict(params: { sessionId: string; verdict: HumanVerdict }): Promise<ReviewOverviewPayload>;
  buildReworkPrompt(params: { sessionId: string; roundId: string }): Promise<{ markdown: string; itemCount: number }>;
  getZoneStudioData(params: { sessionId: string }): Promise<{
    config: ZoneConfigV1;
    repoFiles: string[];
    hasRepoConfigFile: boolean;
  }>;
  saveLocalZoneConfig(params: {
    sessionId: string;
    config: ZoneConfigV1;
    exportToRepo: boolean;
  }): Promise<ReviewOverviewPayload>;
  getStorageStats(): Promise<StorageStats>;
  cleanupWorkspaceSnapshots(workspaceId: string): Promise<{ removedCasObjects: number; freedBytes: number }>;
  toggleWorkspacePersistence(params: { workspaceId: string; disablePersistence: boolean }): Promise<Workspace>;
  copyTextToClipboard(text: string): Promise<boolean>;

  /* Phase 3: 外部 Agent 协议与直连 LLM 桥接接口 */
  buildAgentReviewPrompt(params: { sessionId: string; roundId: string }): Promise<{
    prompt: string;
    totalRedactions: number;
    excludedFileCount: number;
    provenance: AnalysisProvenance;
  }>;
  importExternalAgentReport(params: {
    sessionId: string;
    roundId: string;
    rawJson: string;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }>;
  pickAndImportAgentReportFile(params: {
    sessionId: string;
    roundId: string;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport } | null>;
  updateAssumptionDecision(params: {
    sessionId: string;
    reportId: string;
    assumptionId: string;
    decision: AIAssumptionItem['decision'];
    addToReworkIfRejected?: boolean;
  }): Promise<ReviewOverviewPayload>;
  updateDecisionChoice(params: {
    sessionId: string;
    reportId: string;
    decisionId: string;
    decision: AIDecisionItem['decision'];
    overrideNote?: string;
    addToFixPool?: boolean;
  }): Promise<ReviewOverviewPayload>;
  approveAllFilesInRound(params: {
    sessionId: string;
    roundId: string;
    note?: string;
  }): Promise<ReviewOverviewPayload>;
  executeAdversarialCliReview(params: {
    sessionId: string;
    roundId: string;
    redToolId: LocalCliToolId;
    blueToolId: LocalCliToolId;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }>;
  listLlmProviders(): Promise<LLMProviderConfig[]>;
  saveLlmProvider(params: {
    config: Omit<LLMProviderConfig, 'hasApiKeyConfigured' | 'apiKeyHint'>;
    apiKey?: string;
    clearApiKey?: boolean;
  }): Promise<LLMProviderConfig[]>;
  testLlmProviderConnection(providerId: string): Promise<{
    ok: boolean;
    latencyMs?: number;
    message: string;
  }>;
  prepareLlmSendPreview(params: {
    sessionId: string;
    roundId: string;
    providerId: string;
    enableRedaction?: boolean;
  }): Promise<LlmSendPreview>;
  executeLlmSemanticAnalysis(params: {
    sessionId: string;
    roundId: string;
    providerId: string;
    previewId?: string;
    userConfirmedPrivacy?: boolean;
    enableRedaction?: boolean;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }>;
  listLocalCliTools(): Promise<LocalCliToolStatus[]>;
  prepareLocalCliPreview(params: {
    sessionId: string;
    roundId: string;
    toolId: LocalCliToolId;
    enableRedaction?: boolean;
  }): Promise<LocalCliSendPreview>;
  executeLocalCliSemanticAnalysis(params: {
    sessionId: string;
    roundId: string;
    toolId: LocalCliToolId;
    previewId?: string;
    userConfirmedPrivacy?: boolean;
    enableRedaction?: boolean;
  }): Promise<{ overview: ReviewOverviewPayload; report: StoredSemanticReport }>;
  executeLocalCliFix(params: ExecuteLocalCliFixInput): Promise<ExecuteLocalCliFixResult>;
  executeLocalCliBatchFix(params: ExecuteLocalCliBatchFixInput): Promise<ExecuteLocalCliFixResult>;
  buildReportHandoffPrompt(params: BuildReportHandoffInput): Promise<{
    markdown: string;
    includedCount: number;
  }>;
  exportReportHandoffMarkdown(params: BuildReportHandoffInput): Promise<{ savedPath: string } | null>;
  executeReportHandoffWithCli(
    params: ExecuteReportHandoffCliInput,
  ): Promise<ExecuteReportHandoffResult>;
  cancelLlmAnalysis(sessionId: string): Promise<boolean>;

  /* 需求文档投喂、CLI 整理、留档与中途变更同步 */
  pickRequirementFiles(): Promise<PickedRequirementFile[]>;
  pickRequirementFolders(): Promise<PickedRequirementFile[]>;
  extractRequirementPaths(paths: string[]): Promise<PickedRequirementFile[]>;
  getPathForDroppedFile(file: File): string;
  listRequirementDocs(params: { repositoryId: string }): Promise<RequirementDocDetail[]>;
  getRequirementDocDetail(params: { docId: string }): Promise<RequirementDocDetail>;
  organizeRequirementWithCli(params: OrganizeRequirementInput): Promise<{
    detail: RequirementDocDetail;
    overview?: ReviewOverviewPayload;
  }>;
  syncRequirementChangeWithCli(params: SyncRequirementChangeInput): Promise<{
    detail: RequirementDocDetail;
    overview?: ReviewOverviewPayload;
    addedReworkCount: number;
  }>;
  bindRequirementDocToSession(params: {
    sessionId: string;
    docId: string | null;
    applyRecommendedBlocks?: boolean;
  }): Promise<ReviewOverviewPayload>;
  syncRequirementDocToRepoFile(params: {
    docId: string;
    repoRelPath?: string;
    disableAutoSync?: boolean;
  }): Promise<RequirementDocDetail>;
  exportRequirementDocMarkdown(params: {
    docId: string;
    version?: number;
  }): Promise<{ savedPath: string } | null>;
  pushRequirementChangesToRework(params: {
    sessionId: string;
    roundId: string;
    docId: string;
    version?: number;
  }): Promise<{ overview: ReviewOverviewPayload; addedCount: number }>;
  deleteRequirementDoc(params: { docId: string }): Promise<boolean>;
}
