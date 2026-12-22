/**
 * 跨轮次稳定问题锚点与生命周期匹配引擎（Phase 2 / P0-03）
 * 解决行号漂移导致的“旧问题消失、新问题冒出”错觉：
 * - 优先精确 anchorKey 匹配，其次按 ruleId + fileIdentity(含重命名) + normalizedSnippetHash 唯一迁移匹配
 * - 多候选歧义严格标为 ambiguous，禁止自动继承 dismissed / risk_accepted / resolved
 * - 历史要求返工但本轮未再命中的问题：若文件被跳过/解析失败标 unverified，完整解析未命中标 pending_verify（等待人工确认 resolved）
 */
import type {
  FileDiffMeta,
  FindingLifecycleStatus,
  ReviewFinding,
  StoredFindingState,
} from '../domain/types';

export interface ReconcileFindingsInput {
  targetId: string;
  currentRoundNumber: number;
  currentFindings: ReviewFinding[];
  /** 当前轮次人工已保存的 Finding 状态 */
  currentRoundStates: StoredFindingState[];
  /** 历史轮次已保存的 Finding 状态（按时间升序） */
  previousRoundStates: StoredFindingState[];
  /** 本轮文件元数据（用于判断重命名映射以及文件是否被跳过解析） */
  filesMeta: FileDiffMeta[];
  /** 本轮完整 AST 解析成功的文件集合 */
  successfullyParsedFiles: Set<string>;
  /** 本轮已通过新鲜 AI 二审语义复核的文件集合（用于非 TS/JS 语言的 semantic:* 返工项核验） */
  semanticVerifiedFiles?: Set<string>;
  /** 本轮已由人工明确点击「认可/忽略/接受风险」结案的文件集合 */
  currentRoundClosedFiles?: Set<string>;
}

export function reconcileFindingsAcrossRounds(input: ReconcileFindingsInput): ReviewFinding[] {
  const {
    currentFindings,
    currentRoundStates,
    previousRoundStates,
    filesMeta,
    successfullyParsedFiles,
    semanticVerifiedFiles,
    currentRoundClosedFiles,
  } = input;

  const currentStateByAnchor = new Map(currentRoundStates.map((s) => [s.anchorKey, s]));

  // 取历史轮次中每个 anchorKey 最新的一条状态
  const latestPrevByAnchor = new Map<string, StoredFindingState>();
  for (const st of previousRoundStates) {
    latestPrevByAnchor.set(st.anchorKey, st);
  }
  const latestPrevList = Array.from(latestPrevByAnchor.values());

  // 重命名映射：newPath -> oldPath
  const oldPathByNewPath = new Map<string, string>();
  const fileMetaByPath = new Map(filesMeta.map((f) => [f.path, f]));
  for (const f of filesMeta) {
    if (f.oldPath) oldPathByNewPath.set(f.path, f.oldPath);
  }

  // 统计当前轮次中每个 (ruleId, filePath, normalizedSnippetHash) 的出现次数，用于识别歧义重复块
  const currentBucketCounts = new Map<string, number>();
  for (const f of currentFindings) {
    if (!f.anchor) continue;
    const key = `${f.anchor.ruleId}::${f.anchor.filePath}::${f.anchor.normalizedSnippetHash}`;
    currentBucketCounts.set(key, (currentBucketCounts.get(key) ?? 0) + 1);
  }

  const matchedPrevAnchorKeys = new Set<string>();
  const reconciled: ReviewFinding[] = [];

  for (const finding of currentFindings) {
    const anchor = finding.anchor;
    if (!anchor) {
      reconciled.push(finding);
      continue;
    }

    // 1. 当前轮次人工已有显式决定，直接生效
    const directCurrent = currentStateByAnchor.get(anchor.anchorKey);
    if (directCurrent) {
      matchedPrevAnchorKeys.add(anchor.anchorKey);
      reconciled.push({
        ...finding,
        lifecycleStatus: directCurrent.lifecycleStatus,
        humanNote: directCurrent.humanNote || undefined,
        matchStatus: 'exact',
      });
      continue;
    }

    // 2. 跨轮次匹配历史记录
    const bucketKey = `${anchor.ruleId}::${anchor.filePath}::${anchor.normalizedSnippetHash}`;
    const isDuplicateInCurrent = (currentBucketCounts.get(bucketKey) ?? 0) > 1;

    const exactPrev = latestPrevByAnchor.get(anchor.anchorKey);
    if (exactPrev && !isDuplicateInCurrent) {
      matchedPrevAnchorKeys.add(exactPrev.anchorKey);
      const lineMoved =
        exactPrev.lineNumber !== undefined &&
        anchor.lineNumber !== undefined &&
        exactPrev.lineNumber !== anchor.lineNumber;

      const nextLifecycle = deriveLifecycleWhenStillHit(exactPrev.lifecycleStatus);
      reconciled.push({
        ...finding,
        lifecycleStatus: nextLifecycle,
        humanNote: exactPrev.humanNote || undefined,
        matchStatus: lineMoved ? 'migrated' : 'exact',
      });
      continue;
    }

    // 3. 尝试基于重命名 oldPath 或符号重构后的规范化哈希进行迁移匹配
    const renamedFrom = oldPathByNewPath.get(anchor.filePath);
    const candidates = latestPrevList.filter(
      (prev) =>
        prev.ruleId === anchor.ruleId &&
        prev.normalizedSnippetHash === anchor.normalizedSnippetHash &&
        (prev.filePath === anchor.filePath || (renamedFrom && prev.filePath === renamedFrom)),
    );

    if (candidates.length === 1 && !isDuplicateInCurrent) {
      const matched = candidates[0];
      matchedPrevAnchorKeys.add(matched.anchorKey);
      reconciled.push({
        ...finding,
        lifecycleStatus: deriveLifecycleWhenStillHit(matched.lifecycleStatus),
        humanNote: matched.humanNote || undefined,
        matchStatus: 'migrated',
      });
      continue;
    }

    if (candidates.length > 1 || (exactPrev && isDuplicateInCurrent)) {
      // 存在多候选歧义：强制人工复核，严禁自动继承通过/忽略！
      reconciled.push({
        ...finding,
        lifecycleStatus: 'open',
        matchStatus: 'ambiguous',
        humanNote: '检测到同规则多处相似代码块，存在锚点匹配歧义，请人工复核确认',
      });
      continue;
    }

    // 全新问题
    reconciled.push({
      ...finding,
      lifecycleStatus: 'open',
      matchStatus: 'new',
    });
  }

  // 4. 处理历史轮次中“要求返工”但本轮不再命中的问题（绝不盲目自动标 resolved）
  for (const prev of latestPrevList) {
    if (matchedPrevAnchorKeys.has(prev.anchorKey)) continue;
    if (prev.lifecycleStatus !== 'rework_requested' && prev.lifecycleStatus !== 'still_present') {
      continue;
    }

    // 若本轮已有人工结案记录则尊重当前记录
    const currentOverride = currentStateByAnchor.get(prev.anchorKey);
    if (currentOverride) {
      if (
        currentOverride.lifecycleStatus === 'resolved' ||
        currentOverride.lifecycleStatus === 'dismissed'
      ) {
        continue;
      }
      reconciled.push(
        buildCarryOverFinding(prev, currentOverride.lifecycleStatus, currentOverride.humanNote),
      );
      continue;
    }

    // 若本轮人工已明确认可/忽略/接受风险该文件，上轮未再触发的遗留待验项自动结案
    if (currentRoundClosedFiles?.has(prev.filePath)) {
      continue;
    }

    const meta = fileMetaByPath.get(prev.filePath);
    const wasSkipped = Boolean(meta?.isSkipped);
    const wasSemanticSecondReviewed =
      prev.ruleId.startsWith('semantic:') && Boolean(semanticVerifiedFiles?.has(prev.filePath));
    const wasParsedCleanly =
      successfullyParsedFiles.has(prev.filePath) ||
      wasSemanticSecondReviewed ||
      meta?.status === 'deleted';

    // 扫描器或 AI 二审未再命中时，若文件已完成完整解析/语义二审（或已删除还原）转为 pending_verify，否则标 unverified
    const nextStatus: FindingLifecycleStatus =
      !wasSkipped && wasParsedCleanly ? 'pending_verify' : 'unverified';

    reconciled.push(
      buildCarryOverFinding(prev, nextStatus, prev.humanNote, wasSemanticSecondReviewed),
    );
  }

  return reconciled;
}

function deriveLifecycleWhenStillHit(prevStatus: FindingLifecycleStatus): FindingLifecycleStatus {
  switch (prevStatus) {
    case 'rework_requested':
    case 'still_present':
    case 'pending_verify':
      return 'still_present';
    case 'resolved':
      return 'reopened';
    case 'dismissed':
      return 'dismissed';
    case 'risk_accepted':
      return 'risk_accepted';
    default:
      return 'open';
  }
}

function buildCarryOverFinding(
  prev: StoredFindingState,
  status: FindingLifecycleStatus,
  note?: string,
  verifiedBySemanticReview = false,
): ReviewFinding {
  const isUnverified = status === 'unverified';
  return {
    id: `fnd_carry_${prev.id}`,
    ruleId: prev.ruleId,
    category: prev.ruleId.startsWith('test:')
      ? 'test_integrity'
      : prev.ruleId.startsWith('contract:')
        ? 'contract_breaking'
        : prev.ruleId.startsWith('boundary:')
          ? 'boundary_violation'
          : 'error_swallowing',
    severity: isUnverified ? 'medium' : 'low',
    confidence: 'medium',
    source: 'deterministic_rule',
    title: isUnverified
      ? `[未验证] 上轮返工项因解析受限未能确认：${prev.ruleId}`
      : verifiedBySemanticReview
        ? `[AI 二审已通过·待认可] 上轮语义返工项未再触发：${prev.ruleId}`
        : `[待人工确认已修复] 上轮返工项本轮未再触发：${prev.ruleId}`,
    observableFact: isUnverified
      ? `文件 ${prev.filePath} 本轮未被完整静态解析，不能仅凭未命中判定问题已修复`
      : verifiedBySemanticReview
        ? `文件 ${prev.filePath} 已通过本轮 AI 二次审核且未再触发原问题 ${prev.ruleId}`
        : `文件 ${prev.filePath} 已通过本轮 AST 重新扫描且未再触发原规则 ${prev.ruleId}`,
    riskExplanation: isUnverified
      ? '可运行本轮 AI 二次审核核验，或人工查看 Diff 后点击「认可」直接结案。'
      : '请人工复核修复内容，点击下方「认可 (A)」或「确认已解决」即可正式关闭该返工项。',
    targetId: prev.targetId,
    filePath: prev.filePath,
    lineNumber: prev.lineNumber,
    anchor: {
      anchorKey: prev.anchorKey,
      ruleId: prev.ruleId,
      targetId: prev.targetId,
      filePath: prev.filePath,
      symbolPath: prev.symbolPath,
      normalizedSnippetHash: prev.normalizedSnippetHash,
      contextHash: prev.contextHash,
      lineNumber: prev.lineNumber,
    },
    lifecycleStatus: status,
    matchStatus: isUnverified ? 'stale' : 'pending_verify',
    humanNote: note || undefined,
  };
}
