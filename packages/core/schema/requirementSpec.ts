/**
 * 需求文档整理与中途变更同步的结构化 Zod 校验与容错解析器
 * 确保所有由本机 CLI 输出的需求 JSON 严格符合契约，避免半截 JSON 或缺字段导致留档损坏。
 */
import { z } from 'zod';
import type { StructuredRequirementSpec } from '../domain/types';

export const RequirementSpecItemSchema = z.object({
  id: z.string().min(1).max(32),
  title: z.string().min(1).max(200),
  priority: z.enum(['p0', 'p1', 'p2']).default('p1'),
  description: z.string().min(1).max(4000),
  acceptanceCriteria: z.array(z.string().min(1).max(800)).max(20).default([]),
  edgeCases: z.array(z.string().min(1).max(800)).max(20).default([]),
  affectedBlockIds: z.array(z.string().min(1).max(80)).max(20).default([]),
  status: z.enum(['active', 'added', 'modified', 'removed']).default('active'),
  changeNote: z.string().max(1000).optional(),
});

export const RequirementChangeEntrySchema = z.object({
  itemId: z.string().min(1).max(32),
  title: z.string().min(1).max(200),
  changeType: z.enum(['added', 'modified', 'removed']),
  beforeSummary: z.string().max(1500).optional(),
  afterSummary: z.string().max(1500).optional(),
  impactNote: z.string().min(1).max(1500),
});

export const StructuredRequirementSpecSchema = z.object({
  schemaVersion: z.literal('1.0').default('1.0'),
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(2000),
  background: z.string().max(3000).optional(),
  items: z.array(RequirementSpecItemSchema).min(1).max(80),
  constraints: z.array(z.string().min(1).max(800)).max(40).default([]),
  nonGoals: z.array(z.string().min(1).max(800)).max(40).default([]),
  openQuestions: z.array(z.string().min(1).max(800)).max(40).default([]),
  recommendedBlockIds: z.array(z.string().min(1).max(80)).max(40).default([]),
  changeSummary: z.string().max(1500).optional(),
  changeEntries: z.array(RequirementChangeEntrySchema).max(60).default([]),
  organizedMarkdown: z.string().max(200_000).default(''),
});

/** 从 CLI 返回的原始文本中提取合法 JSON 字符串（兼容 ```json 包裹或前后杂讯） */
function extractJsonObjectCandidate(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

/** 校验并规范化 CLI 输出的需求整理 JSON */
export function parseAndValidateRequirementSpecJson(rawText: string): StructuredRequirementSpec {
  const jsonText = extractJsonObjectCandidate(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`CLI 输出不是合法 JSON：${msg}`);
  }

  const result = StructuredRequirementSpecSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 6)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('；');
    throw new Error(`CLI 输出的需求结构校验未通过：${issues}`);
  }

  return result.data;
}
