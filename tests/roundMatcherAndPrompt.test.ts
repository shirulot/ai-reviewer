import { describe, expect, it } from 'vitest';
import type { ReviewDecision } from '@core/domain/types';
import { resolveDecisionAcrossRounds } from '@core/matching/roundMatcher';

describe('跨轮次审阅状态匹配（差量复审安全红线）', () => {
  const basePrev: ReviewDecision = {
    id: 'dec_1',
    sessionId: 'ses_1',
    roundId: 'rnd_1',
    targetId: 'tgt_1',
    filePath: 'backend/services/couponService.ts',
    status: 'accepted',
    note: '逻辑清晰',
    contentFingerprint: 'fp_v1',
    anchorStatus: 'exact',
    updatedAt: '2026-12-21T00:00:00Z',
  };

  it('内容指纹完全一致时，非返工状态安全继承为 exact', () => {
    const res = resolveDecisionAcrossRounds({
      targetId: 'tgt_1',
      filePath: 'backend/services/couponService.ts',
      currentFingerprint: 'fp_v1',
      previousDecision: basePrev,
    });
    expect(res.decisionStatus).toBe('accepted');
    expect(res.anchorStatus).toBe('exact');
  });

  it('原已认可的文件在下一轮发生修改，严禁自动继承通过（强制重置待审 stale）', () => {
    const res = resolveDecisionAcrossRounds({
      targetId: 'tgt_1',
      filePath: 'backend/services/couponService.ts',
      currentFingerprint: 'fp_v2_changed',
      previousDecision: basePrev,
    });
    expect(res.decisionStatus).toBe('unreviewed');
    expect(res.anchorStatus).toBe('stale');
  });

  it('原要求返工的文件在下一轮仍未改动，保持 rework_requested 并标 still_present', () => {
    const res = resolveDecisionAcrossRounds({
      targetId: 'tgt_1',
      filePath: 'backend/payment/paymentGateway.ts',
      currentFingerprint: 'fp_bad',
      previousDecision: {
        ...basePrev,
        filePath: 'backend/payment/paymentGateway.ts',
        status: 'rework_requested',
        contentFingerprint: 'fp_bad',
        note: '请还原支付核心改动',
      },
    });
    expect(res.decisionStatus).toBe('rework_requested');
    expect(res.anchorStatus).toBe('still_present');
  });

  it('原要求返工的文件已被修改，转为待人工验证 pending_verify', () => {
    const res = resolveDecisionAcrossRounds({
      targetId: 'tgt_1',
      filePath: 'backend/payment/paymentGateway.ts',
      currentFingerprint: 'fp_fixed',
      previousDecision: {
        ...basePrev,
        filePath: 'backend/payment/paymentGateway.ts',
        status: 'rework_requested',
        contentFingerprint: 'fp_bad',
        note: '请还原支付核心改动',
      },
    });
    expect(res.decisionStatus).toBe('unreviewed');
    expect(res.anchorStatus).toBe('pending_verify');
    expect(res.decisionNote).toContain('待验证修复');
  });

  it('存在重命名歧义时，绝不自动继承已通过状态', () => {
    const res = resolveDecisionAcrossRounds({
      targetId: 'tgt_1',
      filePath: 'backend/services/couponServiceV2.ts',
      currentFingerprint: 'fp_v1',
      previousDecision: basePrev,
      isAmbiguousRename: true,
    });
    expect(res.decisionStatus).toBe('unreviewed');
    expect(res.anchorStatus).toBe('ambiguous');
  });
});
