import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LocalCliExecutorLike } from '@adapters/llm/localCliAdapters';
import { ReviewAppService } from '@adapters/service/reviewAppService';
import { parseReportHandoffTriageReply } from '@core/prompt/reportHandoffBuilder';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('审查报告一键转交 AI（复制交接 / 懒人代审 / CLI 直接修复）', () => {
  it('按勾选分块构造交接 Markdown，并完整走通只读懒人代审与 CLI 直接按报告落盘修复', async () => {
    const userDataDir = await makeTempDir('ai-review-handoff-');
    let repoWorktreePath = '';

    const mockCli: LocalCliExecutorLike = async (req) => {
      if (req.mode === 'read-only') {
        expect(req.prompt).toContain('实证硬伤与架构红线');
        expect(req.prompt).toContain('待拍板');
        // 模拟懒人代审返回精炼结构化结论
        return JSON.stringify({
          verdict: 'fix_then_ship',
          oneLineSummary: '存在 1 项禁区越界与 1 个未覆盖边界，建议先让 AI 修复再放行。',
          mustDecideByHuman: [
            {
              topic: '优惠券接口空数组与 null 合并策略',
              recommendation: '约定全量接口返回 null 时按空数组清空',
              whyHumanMatters: '需要确认服务端历史接口契约口径',
            },
          ],
          autoFixableItems: ['回退支付禁区越界改动', '补齐空列表边界单测'],
          safeToIgnoreNote: '样式微调不影响主流程，可直接放行。',
        });
      }

      // workspace-write：模拟 CLI 直接按报告落盘修改代码
      expect(req.mode).toBe('workspace-write');
      expect(req.prompt).toContain('代码审查报告一键修复任务');
      const targetFile = path.join(repoWorktreePath, 'frontend', 'pages', 'coupon.ts');
      const existing = await fs.readFile(targetFile, 'utf8').catch(() => '');
      await fs.writeFile(targetFile, `${existing}\n// fixed by handoff cli\n`, 'utf8');
      return '已按转交报告完成修复。';
    };

    const service = new ReviewAppService({
      userDataDir,
      localCliExecutor: mockCli,
    });

    try {
      const ov = await service.loadDemoWorkspace();
      repoWorktreePath = ov.target.worktreePath;

      // 先导入一份含行为/顺手夹带/决策/漏场景的新鲜语义简报
      const targetPath = ov.filesMeta[0]?.path ?? 'frontend/pages/coupon.ts';
      const imported = await service.importExternalAgentReport({
        sessionId: ov.session.id,
        roundId: ov.activeRound.id,
        rawJson: JSON.stringify({
          schemaVersion: '1.0',
          provenance: {
            sessionId: ov.session.id,
            snapshotId: ov.activeRound.snapshotId,
            diffDigest: ov.currentDiffDigest,
            policyDigest: ov.session.policySnapshot.configDigest,
            analyzerVersion: 'test',
            providerLabel: 'Codex × agy',
            generatedAt: new Date().toISOString(),
          },
          summaryNote: '新增优惠券逻辑，存在 1 处待拍板策略与 1 处顺手夹带。',
          behaviorChanges: [
            {
              id: 'b1',
              title: '结算页支持优惠券抵扣',
              beforeBehavior: '不支持优惠券',
              afterBehavior: '支持输入优惠券抵扣',
              entryPoints: ['CheckoutPage'],
              impactLevel: 'high',
              relatedFiles: [targetPath],
              flowSteps: [{ label: '输入券码', kind: 'entry' }],
            },
          ],
          decisions: [
            {
              id: 'd1',
              topic: '优惠券为空时保留旧值策略',
              aiChoice: '返回 null 时保留上次列表',
              alternatives: ['全量接口返回 null 时清空列表'],
              tradeoff: '可能导致下架券残留显示',
              impact: 'high',
              evidenceFile: targetPath,
              decision: 'pending',
            },
          ],
          scopeCreep: [
            {
              id: 'sc1',
              filePath: targetPath,
              blockId: null,
              kind: 'unrelated_refactor',
              reason: '顺手格式化了无关常量',
            },
          ],
          contractSeams: [],
          scenarioProofs: [
            {
              id: 's1',
              scenario: '弱网连续点击领券按钮',
              expectedOutcome: '幂等防重复提交',
              status: 'missing_edge',
              evidence: '缺少防抖或请求锁',
              filePath: targetPath,
            },
          ],
          requirements: [],
          assumptions: [],
          findings: [],
        }),
      });

      const sections = {
        includeBehavior: true,
        includeFindings: true,
        includeScopeCreep: false,
        includeDecisions: true,
        includeSeams: true,
        includeMissingScenarios: true,
      };

      // 1. 测试按勾选生成交接 Markdown（未勾选顺手夹带则不出现顺手夹带段）
      const built = await service.buildReportHandoffPrompt({
        sessionId: imported.overview.session.id,
        roundId: imported.overview.activeRound.id,
        mode: 'copy_prompt',
        sections,
      });
      expect(built.includedCount).toBeGreaterThanOrEqual(3);
      expect(built.markdown).toContain('结算页支持优惠券抵扣');
      expect(built.markdown).toContain('优惠券为空时保留旧值策略');
      expect(built.markdown).toContain('弱网连续点击领券按钮');
      expect(built.markdown).not.toContain('顺手格式化了无关常量');

      // 2. 测试懒人代审模式（只读不改文件，输出浓缩结论）
      const triageRes = await service.executeReportHandoffWithCli({
        sessionId: imported.overview.session.id,
        roundId: imported.overview.activeRound.id,
        toolId: 'agy',
        mode: 'cli_triage',
        sections,
      });
      expect(triageRes.mode).toBe('cli_triage');
      if (triageRes.mode === 'cli_triage') {
        expect(triageRes.triage.verdict).toBe('fix_then_ship');
        expect(triageRes.triage.mustDecideByHuman).toHaveLength(1);
        expect(triageRes.triage.autoFixableItems).toHaveLength(2);
      }

      // 3. 测试直接交给 CLI 修复并自动捕获下一轮（R1 -> R2）
      const fixRes = await service.executeReportHandoffWithCli({
        sessionId: imported.overview.session.id,
        roundId: imported.overview.activeRound.id,
        toolId: 'codex',
        mode: 'cli_fix',
        sections: { ...sections, includeScopeCreep: true },
        extraInstruction: '优先修复硬伤',
      });
      expect(fixRes.mode).toBe('cli_fix');
      if (fixRes.mode === 'cli_fix') {
        expect(fixRes.fixResult.didModifyFiles).toBe(true);
        expect(fixRes.fixResult.overview.activeRound.roundNumber).toBe(2);
      }
    } finally {
      await service.close();
    }
  });

  it('懒人代审解析器在 CLI 返回非 JSON 纯文本时优雅降级不报错', () => {
    const res = parseReportHandoffTriageReply({
      rawText: '整体风险可控，仅需确认缓存过期时间是否为 5 分钟。',
      toolId: 'dsh',
      toolDisplayName: 'DeepSeek CLI (dsh)',
    });
    expect(res.verdict).toBe('needs_human_decision');
    expect(res.oneLineSummary).toContain('整体风险可控');
  });
});
