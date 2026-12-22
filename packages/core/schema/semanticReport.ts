/**
 * Phase 3 语义报告与 LLM 配置的 Zod 边界校验
 * 强制校验体积上限、AnalysisProvenance 快照绑定与结构完整性。
 */
import { z } from 'zod';

export const MAX_SEMANTIC_REPORT_BYTES = 2 * 1024 * 1024; // 2MB JSON 上限

export const AnalysisProvenanceSchema = z.object({
  sessionId: z.string().min(1).max(128),
  snapshotId: z.string().min(1).max(128),
  diffDigest: z.string().min(1).max(128),
  policyDigest: z.string().min(1).max(128),
  analyzerVersion: z.string().min(1).max(64),
  providerLabel: z.string().min(1).max(120),
  generatedAt: z.string().min(1).max(64),
});

export const RequirementTraceItemSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(240),
  status: z.enum(['met', 'partial', 'deviated']),
  mappedBlockIds: z.array(z.string().max(64)).max(32),
  evidenceFiles: z.array(z.string().max(512)).max(32),
  summary: z.string().max(800),
});

export const ScopeCreepItemSchema = z.object({
  id: z.string().min(1).max(64),
  filePath: z.string().min(1).max(512),
  blockId: z.string().max(64).nullable(),
  kind: z.enum(['unrelated_refactor', 'style_noise', 'unrequested_feature', 'out_of_zone']),
  reason: z.string().min(1).max(800),
});

export const AIAssumptionItemSchema = z.object({
  id: z.string().min(1).max(64),
  assumption: z.string().min(1).max(600),
  riskIfWrong: z.string().min(1).max(600),
  relatedFiles: z.array(z.string().max(512)).max(20),
  decision: z.enum(['pending', 'confirmed', 'rejected']).default('pending'),
});

export const SemanticFindingDraftSchema = z.object({
  id: z.string().max(128).optional(),
  ruleId: z.string().min(1).max(128).default('semantic:review'),
  category: z.enum([
    'scope_violation',
    'protected_zone',
    'boundary_violation',
    'contract_breaking',
    'test_integrity',
    'error_swallowing',
    'async_lifecycle',
    'entropy_security',
    'baseline_drift',
    'policy_tampered',
    'pre_existing_overlap',
    'lockfile_or_deps',
    'skipped_analysis',
  ]),
  severity: z.enum(['high', 'medium', 'low']),
  confidence: z.enum(['high', 'medium', 'low']),
  title: z.string().min(1).max(240),
  observableFact: z.string().min(1).max(1000),
  riskExplanation: z.string().min(1).max(1200),
  filePath: z.string().max(512).optional(),
  lineNumber: z.number().int().min(1).max(1_000_000).optional(),
});

export const BehaviorFlowStepSchema = z.object({
  label: z.string().min(1).max(160),
  kind: z.enum(['entry', 'action', 'branch', 'fallback', 'io']).default('action'),
  detail: z.string().max(400).optional(),
});

export const BehaviorChangeItemSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(240),
  beforeBehavior: z.string().max(800),
  afterBehavior: z.string().max(800),
  entryPoints: z.array(z.string().max(240)).max(16).default([]),
  impactLevel: z.enum(['high', 'medium', 'low']).default('medium'),
  relatedFiles: z.array(z.string().max(512)).max(32).default([]),
  flowSteps: z.array(BehaviorFlowStepSchema).max(12).default([]),
});

export const AIDecisionItemSchema = z.object({
  id: z.string().min(1).max(64),
  topic: z.string().min(1).max(200),
  aiChoice: z.string().min(1).max(600),
  alternatives: z.array(z.string().max(300)).max(6).default([]),
  tradeoff: z.string().max(800).default(''),
  impact: z.enum(['high', 'medium', 'low']).default('medium'),
  evidenceFile: z.string().max(512).optional(),
  evidenceLine: z.number().int().min(1).max(1_000_000).optional(),
  decision: z.enum(['pending', 'approved', 'override_requested']).default('pending'),
  overrideNote: z.string().max(1000).optional(),
});

export const ContractSeamItemSchema = z.object({
  id: z.string().min(1).max(64),
  seamType: z
    .enum(['api', 'model_dto', 'ui_props', 'route_event', 'storage_config', 'permission'])
    .default('model_dto'),
  name: z.string().min(1).max(200),
  changeSummary: z.string().min(1).max(600),
  breakingRisk: z.enum(['breaking', 'compatible', 'needs_check']).default('needs_check'),
  filePath: z.string().max(512).optional(),
  lineNumber: z.number().int().min(1).max(1_000_000).optional(),
});

export const ScenarioProofItemSchema = z.object({
  id: z.string().min(1).max(64),
  scenario: z.string().min(1).max(300),
  expectedOutcome: z.string().max(500).default(''),
  status: z.enum(['covered', 'unverified', 'missing_edge']).default('unverified'),
  evidence: z.string().max(600).default(''),
  filePath: z.string().max(512).optional(),
  lineNumber: z.number().int().min(1).max(1_000_000).optional(),
});

export const AdversarialReviewMetaSchema = z.object({
  redLabel: z.string().min(1).max(120),
  blueLabel: z.string().min(1).max(120),
  redProposedFindings: z.number().int().min(0).max(500),
  blueDismissedNoise: z.number().int().min(0).max(500),
  confirmedHardBugs: z.number().int().min(0).max(500),
  debateSummary: z.string().max(1200),
});

export const SemanticReviewPayloadSchema = z.object({
  schemaVersion: z.literal('1.0'),
  provenance: AnalysisProvenanceSchema,
  summaryNote: z.string().max(2000),
  requirements: z.array(RequirementTraceItemSchema).max(100),
  scopeCreep: z.array(ScopeCreepItemSchema).max(100),
  assumptions: z.array(AIAssumptionItemSchema).max(100),
  findings: z.array(SemanticFindingDraftSchema).max(200),
  behaviorChanges: z.array(BehaviorChangeItemSchema).max(30).default([]),
  decisions: z.array(AIDecisionItemSchema).max(40).default([]),
  contractSeams: z.array(ContractSeamItemSchema).max(60).default([]),
  scenarioProofs: z.array(ScenarioProofItemSchema).max(40).default([]),
  adversarialMeta: AdversarialReviewMetaSchema.optional(),
});

export const LlmProviderSaveInputSchema = z.object({
  config: z.object({
    id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    kind: z.enum(['openai-compatible', 'gemini', 'anthropic']),
    displayName: z.string().min(1).max(80),
    group: z.enum(['primary', 'other']).optional(),
    baseUrl: z.string().min(1).max(500).refine(
      (u) => /^https?:\/\//i.test(u),
      { message: 'Base URL 必须以 http:// 或 https:// 开头' },
    ),
    model: z.string().min(1).max(120),
    enabled: z.boolean(),
    maxInputTokens: z.number().int().min(1000).max(500_000),
    maxOutputTokens: z.number().int().min(256).max(32_000),
    maxSingleRequestUsd: z.number().min(0.01).max(50),
    maxSessionUsd: z.number().min(0.05).max(200),
    inputPricePerMillionUsd: z.number().min(0).max(500),
    outputPricePerMillionUsd: z.number().min(0).max(500),
  }),
  apiKey: z.string().max(512).optional(),
  clearApiKey: z.boolean().optional(),
});
