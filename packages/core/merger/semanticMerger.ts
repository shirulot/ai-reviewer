/**
 * 语义报告快照绑定校验、防幻觉路径核验与安全融合器（Phase 3 / P0-07 & P1-06）
 * 严格约束：
 * 1. 强制校验输入体积上限与 Zod Schema。
 * 2. 强制核验 AnalysisProvenance (sessionId / snapshotId / diffDigest / policyDigest)；
 *    任何过期或不匹配报告仅标记 staleStatus 供只读查阅，绝不合并覆盖当前轮次结论！
 * 3. 对模型输出的每条 Finding 做真实文件路径存在性核验，防止 Prompt 注入或幻觉捏造文件。
 */
import crypto from 'node:crypto';
import type {
  AnalysisProvenance,
  FileDiffMeta,
  ReviewFinding,
  SemanticReviewPayload,
  SemanticStaleStatus,
  StoredSemanticReport,
} from '@core/domain/types';
import { buildStableAnchor } from '@core/scanner/staticRiskScanner';
import {
  MAX_SEMANTIC_REPORT_BYTES,
  SemanticReviewPayloadSchema,
} from '@core/schema/semanticReport';

/** 从可能包含 Markdown ```json 围栏的文本中提取纯 JSON 字符串 */
export function extractJsonObjectText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/** 校验并解析原始 JSON 报告（包含体积上限保护） */
export function parseAndValidateSemanticJson(rawJson: string): SemanticReviewPayload {
  const byteLength = Buffer.byteLength(rawJson, 'utf8');
  if (byteLength > MAX_SEMANTIC_REPORT_BYTES) {
    throw new Error(
      `语义报告体积超过上限（${Math.round(byteLength / 1024)}KB > ${MAX_SEMANTIC_REPORT_BYTES / 1024}KB），已拒绝导入`,
    );
  }

  const jsonText = extractJsonObjectText(rawJson);
  let parsedObj: unknown;
  try {
    parsedObj = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(
      `无法解析为合法 JSON：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const result = SemanticReviewPayloadSchema.safeParse(parsedObj);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const pathStr = firstIssue?.path.join('.') || 'root';
    throw new Error(`语义报告不符合 SemanticReviewPayload v1.0 协议 (${pathStr}): ${firstIssue?.message}`);
  }
  return result.data;
}

/** 核验语义报告的 AnalysisProvenance 是否与当前任务快照完全一致 */
export function evaluateProvenanceFreshness(params: {
  provenance: AnalysisProvenance;
  expectedSessionId: string;
  expectedSnapshotId: string;
  expectedDiffDigest: string;
  expectedPolicyDigest: string;
}): { staleStatus: SemanticStaleStatus; staleReason?: string } {
  const {
    provenance,
    expectedSessionId,
    expectedSnapshotId,
    expectedDiffDigest,
    expectedPolicyDigest,
  } = params;

  if (provenance.sessionId !== expectedSessionId) {
    return {
      staleStatus: 'session_mismatch',
      staleReason: `报告属于其他审查任务 (${provenance.sessionId})，与当前任务 (${expectedSessionId}) 不匹配，已隔离为只读历史不覆盖结论`,
    };
  }
  if (provenance.snapshotId !== expectedSnapshotId) {
    return {
      staleStatus: 'stale_snapshot',
      staleReason: `报告基于旧快照 (${provenance.snapshotId}) 生成，当前已推进至 (${expectedSnapshotId})，已标为过期不覆盖当前结论`,
    };
  }
  if (provenance.diffDigest !== expectedDiffDigest) {
    return {
      staleStatus: 'stale_diff',
      staleReason: '报告对应的 Diff 摘要与当前对比视角不一致（可能切换了对比范围或代码已变更），已标为过期不覆盖结论',
    };
  }
  if (provenance.policyDigest !== expectedPolicyDigest) {
    return {
      staleStatus: 'policy_mismatch',
      staleReason: '报告生成时的区片规则摘要与当前冻结规则不同，请重新生成或复核',
    };
  }
  return { staleStatus: 'fresh' };
}

/**
 * 权限层输出校验：校验语义报告引用的文件路径是否真实存在于当前变更文件集内，
 * 过滤/降级虚假路径，并产出带稳定锚点的 ReviewFinding[]（仅对 fresh 报告合并入活跃发现！）
 */
export function buildVerifiedSemanticFindings(params: {
  report: StoredSemanticReport;
  targetId: string;
  filesMeta: FileDiffMeta[];
}): { findings: ReviewFinding[]; unverifiedPathCount: number } {
  const { report, targetId, filesMeta } = params;
  const metaByPath = new Map(filesMeta.map((f) => [f.path, f]));
  let unverifiedPathCount = 0;

  // 过期报告绝不合并进当前活跃风险列表（P1-06 红线）
  if (report.staleStatus !== 'fresh') {
    return { findings: [], unverifiedPathCount: 0 };
  }

  const findings: ReviewFinding[] = [];
  for (const draft of report.payload.findings) {
    const claimedPath = draft.filePath?.replace(/\\/g, '/').replace(/^\.\//, '');
    const matchedMeta = claimedPath ? metaByPath.get(claimedPath) : undefined;
    const isPathInvalid = Boolean(claimedPath && !matchedMeta);

    if (isPathInvalid) {
      unverifiedPathCount += 1;
    }

    const safeFilePath = matchedMeta ? matchedMeta.path : undefined;
    const snippet = `${draft.title}|${draft.observableFact}`;
    const anchor = safeFilePath
      ? buildStableAnchor({
          ruleId: draft.ruleId,
          targetId,
          filePath: safeFilePath,
          snippet,
          lineNumber: draft.lineNumber,
        })
      : undefined;

    const idHash = crypto
      .createHash('sha256')
      .update(`${report.id}::${draft.ruleId}::${claimedPath ?? ''}::${draft.title}`)
      .digest('hex')
      .slice(0, 12);

    findings.push({
      id: `fnd_sem_${idHash}`,
      ruleId: draft.ruleId,
      category: draft.category,
      severity: isPathInvalid ? 'low' : draft.severity,
      confidence: isPathInvalid ? 'low' : draft.confidence,
      source: report.source,
      title: isPathInvalid ? `[路径未核验] ${draft.title}` : draft.title,
      observableFact: isPathInvalid
        ? `模型声称引用了「${claimedPath}」，但该路径不在当前真实变更清单内：${draft.observableFact}`
        : draft.observableFact,
      riskExplanation: draft.riskExplanation,
      coverageNote: `来源：${report.payload.provenance.providerLabel}（AI 语义分析仅供参考，不覆盖本地确定性安全规则）`,
      targetId,
      filePath: safeFilePath,
      lineNumber: matchedMeta ? draft.lineNumber : undefined,
      blockId: matchedMeta?.blockId ?? null,
      domainId: matchedMeta?.domainId ?? null,
      anchor,
      lifecycleStatus: 'open',
      matchStatus: 'new',
    });
  }

  return { findings, unverifiedPathCount };
}
