/**
 * 跨轮次审阅状态匹配引擎（ADR / P0-03）
 * 核心安全红线：
 * 1. 内容指纹完全一致时，非返工状态可安全继承；返工项仍未改动则标为 still_present。
 * 2. 内容发生变化时，原 accepted 状态严禁自动继承，强制重置为 unreviewed (stale)。
 * 3. 原 rework_requested 文件内容已变动，自动转为 pending_verify（待人工复核）。
 * 4. 存在重命名或定位歧义时标为 ambiguous，绝不自动通过。
 */
import type { AnchorMatchStatus, DecisionStatus, ReviewDecision } from '../domain/types';

export interface InheritedDecisionResult {
  decisionStatus: DecisionStatus;
  decisionNote?: string;
  anchorStatus: AnchorMatchStatus;
}

export function resolveDecisionAcrossRounds(params: {
  targetId: string;
  filePath: string;
  oldPath?: string;
  currentFingerprint: string;
  /** 当前轮次显式保存的决定（优先级最高） */
  currentRoundDecision?: ReviewDecision;
  /** 上一轮或历史最近一次该文件的决定 */
  previousDecision?: ReviewDecision;
  /** 是否存在跨轮次重命名/多候选歧义 */
  isAmbiguousRename?: boolean;
}): InheritedDecisionResult {
  const {
    currentFingerprint,
    currentRoundDecision,
    previousDecision,
    isAmbiguousRename,
  } = params;

  // 本轮已有人工明确表态，直接生效
  if (currentRoundDecision) {
    return {
      decisionStatus: currentRoundDecision.status,
      decisionNote: currentRoundDecision.note || undefined,
      anchorStatus: currentRoundDecision.anchorStatus,
    };
  }

  // 无历史记录，属于本轮新出现的变化
  if (!previousDecision || previousDecision.status === 'unreviewed') {
    return {
      decisionStatus: 'unreviewed',
      anchorStatus: 'new',
    };
  }

  // 存在重命名歧义，严禁自动继承通过态
  if (isAmbiguousRename) {
    return {
      decisionStatus: 'unreviewed',
      decisionNote: previousDecision.note
        ? `[上轮批注·路径歧义待复核] ${previousDecision.note}`
        : undefined,
      anchorStatus: 'ambiguous',
    };
  }

  const fingerprintUnchanged = previousDecision.contentFingerprint === currentFingerprint;

  if (fingerprintUnchanged) {
    if (previousDecision.status === 'rework_requested') {
      return {
        decisionStatus: 'rework_requested',
        decisionNote: previousDecision.note || undefined,
        anchorStatus: 'still_present',
      };
    }
    return {
      decisionStatus: previousDecision.status,
      decisionNote: previousDecision.note || undefined,
      anchorStatus: params.oldPath && params.oldPath !== params.filePath ? 'migrated' : 'exact',
    };
  }

  // 文件内容在本轮发生了新变化
  if (previousDecision.status === 'rework_requested') {
    return {
      decisionStatus: 'unreviewed',
      decisionNote: previousDecision.note
        ? `[待验证修复] 上轮要求：${previousDecision.note}`
        : '[待验证修复] 该文件已修改，请复核返工项',
      anchorStatus: 'pending_verify',
    };
  }

  // 原已认可/忽略的文件发生变更 -> 必须重新审阅
  return {
    decisionStatus: 'unreviewed',
    decisionNote: previousDecision.note
      ? `[内容已变·需重审] 上轮备注：${previousDecision.note}`
      : undefined,
    anchorStatus: 'stale',
  };
}
