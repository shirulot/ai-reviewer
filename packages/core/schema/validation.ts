/**
 * 系统边界输入校验（Zod Schema）
 * 所有 IPC 入参、外部配置文件加载均经过此层校验，绝不信任未校验数据。
 */
import { z } from 'zod';

export const ProtectionLevelSchema = z.enum(['normal', 'sensitive', 'protected']);

export const ProjectRoleSchema = z.enum(['client', 'server', 'fullstack']);

export const ZoneDomainSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().min(1).max(80),
  shortLabel: z.string().min(1).max(16),
  accentToken: z.enum(['fe', 'contract', 'be', 'infra', 'custom']),
  order: z.number().int().min(0).max(999),
});

export const ZoneBlockSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().min(1).max(80),
  domainId: z.string().min(1).max(64),
  description: z.string().max(400).optional(),
  protection: ProtectionLevelSchema,
  includeGlobs: z.array(z.string().min(1).max(240)).min(1),
  excludeGlobs: z.array(z.string().min(1).max(240)).optional(),
  owner: z.string().max(80).optional(),
});

export const BoundaryRuleSchema = z.object({
  id: z.string().min(1).max(64),
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
  effect: z.enum(['deny', 'warn']),
  reason: z.string().min(1).max(300),
});

export const ZoneConfigV1Schema = z.object({
  schemaVersion: z.literal('1.0'),
  projectName: z.string().min(1).max(120),
  projectRole: ProjectRoleSchema.optional(),
  projectStackLabel: z.string().max(80).optional(),
  template: z
    .enum([
      'fullstack-monorepo',
      'fe-be-split',
      'mobile-kmp',
      'client-single',
      'server-single',
      'inferred',
      'custom',
    ])
    .optional(),
  domains: z.array(ZoneDomainSchema).min(1),
  blocks: z.array(ZoneBlockSchema),
  boundaryRules: z.array(BoundaryRuleSchema),
});

export const SwitchProjectRoleInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  role: ProjectRoleSchema,
  stackLabel: z.string().min(1).max(80).optional(),
});

export const CompareModeSchema = z.enum([
  'round_delta',
  'task_cumulative',
  'pre_existing',
  'head_to_current',
]);

export const DecisionStatusSchema = z.enum([
  'unreviewed',
  'accepted',
  'dismissed',
  'risk_accepted',
  'rework_requested',
]);

export const HumanVerdictSchema = z.enum(['in_progress', 'approved', 'changes_requested']);

export const SafeRelativePathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((val) => !val.startsWith('/') && !val.includes('\0') && !val.split(/[\\/]/).includes('..'), {
    message: '必须为合法的仓库内相对路径，禁止绝对路径或父级越界',
  });

export const GetOverviewInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128).optional(),
  compareMode: CompareModeSchema.optional(),
});

export const GetFileDiffInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  compareMode: CompareModeSchema,
  targetId: z.string().min(1).max(128),
  filePath: SafeRelativePathSchema,
});

export const SaveDecisionInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  targetId: z.string().min(1).max(128),
  filePath: SafeRelativePathSchema,
  status: DecisionStatusSchema,
  note: z.string().max(4000),
  contentFingerprint: z.string().min(1).max(128),
});

export const SaveBlockDecisionInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  targetId: z.string().min(1).max(128),
  blockId: z.string().min(1).max(64),
  status: z.enum(['accepted', 'dismissed']),
  note: z.string().max(4000).optional(),
});

export const LocalCliToolIdSchema = z.enum(['codex', 'agy', 'dsh', 'claude']);

export const ExecuteLocalCliFixInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  toolId: LocalCliToolIdSchema,
  filePath: SafeRelativePathSchema,
  lineNumber: z.number().int().min(1).max(1_000_000).nullable().optional(),
  instruction: z.string().min(1).max(8000),
  finding: z
    .object({
      id: z.string().min(1).max(128),
      title: z.string().min(1).max(400),
      observableFact: z.string().max(2000),
      riskExplanation: z.string().max(2000),
      ruleId: z.string().min(1).max(128),
      anchorKey: z.string().max(512).optional(),
      symbolPath: z.string().max(256).optional(),
      normalizedSnippetHash: z.string().max(128).optional(),
      contextHash: z.string().max(128).optional(),
    })
    .optional(),
});

export const ExecuteLocalCliBatchFixInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  toolId: LocalCliToolIdSchema,
  extraInstruction: z.string().max(4000).optional(),
});

export const ReportHandoffSectionsSchema = z.object({
  includeBehavior: z.boolean(),
  includeFindings: z.boolean(),
  includeScopeCreep: z.boolean(),
  includeDecisions: z.boolean(),
  includeSeams: z.boolean(),
  includeMissingScenarios: z.boolean(),
});

export const BuildReportHandoffInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  mode: z.enum(['copy_prompt', 'cli_fix', 'cli_triage']),
  sections: ReportHandoffSectionsSchema,
  extraInstruction: z.string().max(4000).optional(),
});

export const ExecuteReportHandoffCliInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  toolId: LocalCliToolIdSchema,
  mode: z.enum(['cli_fix', 'cli_triage']),
  sections: ReportHandoffSectionsSchema,
  extraInstruction: z.string().max(4000).optional(),
});

export const UpdateTaskScopeInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  allowedBlockIds: z.array(z.string().min(1).max(64)),
  requirementSummary: z.string().max(8000),
});

export const AddReworkItemInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  targetId: z.string().min(1).max(128),
  blockId: z.string().min(1).max(64).nullable(),
  filePath: SafeRelativePathSchema.nullable(),
  lineRange: z.string().max(64).optional(),
  reasonCategory: z.enum(['out_of_scope', 'protected_zone', 'logic_issue', 'requirement_gap', 'other']),
  instruction: z.string().min(1).max(4000),
});

export const FindingLifecycleStatusSchema = z.enum([
  'open',
  'rework_requested',
  'pending_verify',
  'resolved',
  'still_present',
  'reopened',
  'unverified',
  'dismissed',
  'risk_accepted',
]);

export const UpdateFindingStatusInputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  roundId: z.string().min(1).max(128),
  anchorKey: z.string().min(1).max(512),
  ruleId: z.string().min(1).max(128),
  targetId: z.string().min(1).max(128),
  filePath: SafeRelativePathSchema,
  symbolPath: z.string().max(256).optional(),
  normalizedSnippetHash: z.string().min(1).max(128),
  contextHash: z.string().min(1).max(128),
  lineNumber: z.number().int().min(1).optional(),
  status: FindingLifecycleStatusSchema,
  note: z.string().max(4000),
});

export const CreateSessionInputSchema = z.object({
  repositoryId: z.string().min(1).max(128),
  title: z.string().min(1).max(160),
  requirementSummary: z.string().max(8000),
  allowedBlockIds: z.array(z.string().min(1).max(64)),
});

export const SafeGitRevisionSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (val) =>
      !val.startsWith('-') &&
      !val.includes('..') &&
      !val.includes('@{') &&
      /^[A-Za-z0-9._/~^+-]+$/.test(val),
    { message: '非法的 Git 引用或提交标识' },
  );

export const ListRecentCommitsInputSchema = z.object({
  repositoryId: z.string().min(1).max(128),
  limit: z.number().int().min(1).max(100).optional(),
});

export const StartCommitReviewInputSchema = z.object({
  repositoryId: z.string().min(1).max(128),
  fromRef: SafeGitRevisionSchema.nullable().optional(),
  toRef: SafeGitRevisionSchema,
  includeFromCommit: z.boolean().optional(),
  title: z.string().max(160).optional(),
  requirementSummary: z.string().max(8000).optional(),
  allowedBlockIds: z.array(z.string().min(1).max(64)).optional(),
});

const RequirementAttachmentInputSchema = z.object({
  fileName: z.string().min(1).max(512),
  filePath: z.string().max(2048).optional(),
  format: z.string().min(1).max(32),
  content: z.string().max(150_000),
  warning: z.string().max(500).optional(),
});

export const OrganizeRequirementInputSchema = z.object({
  repositoryId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128).optional(),
  toolId: LocalCliToolIdSchema,
  titleHint: z.string().max(160).optional(),
  rawText: z.string().max(240_000),
  attachments: z.array(RequirementAttachmentInputSchema).max(100).optional(),
  bindToSession: z.boolean().optional(),
  applyRecommendedBlocks: z.boolean().optional(),
  syncToRepoRelPath: SafeRelativePathSchema.nullable().optional(),
});

export const SyncRequirementChangeInputSchema = z.object({
  docId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128).optional(),
  toolId: LocalCliToolIdSchema,
  changeReason: z.string().max(1000),
  rawChangeText: z.string().max(240_000),
  attachments: z.array(RequirementAttachmentInputSchema).max(100).optional(),
  syncToSession: z.boolean().optional(),
  applyRecommendedBlocks: z.boolean().optional(),
  pushChangesToRework: z.boolean().optional(),
});
