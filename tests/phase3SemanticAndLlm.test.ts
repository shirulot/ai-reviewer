import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SemanticReviewPayload } from '@core/domain/types';
import {
  checkSensitiveExcludedPath,
  createRedactionContext,
  redactTextConsistently,
} from '@core/llm/privacyRedactor';
import { extractAgyStreamJsonResponse } from '@adapters/llm/localCliAdapters';
import { ReviewAppService } from '@adapters/service/reviewAppService';
import type { FetchLike } from '@adapters/llm/providerAdapters';

describe('Phase 3：发送前脱敏治理、外部 Agent 快照绑定与 OpenAI/Gemini 直连适配器', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('源码一致性脱敏（覆盖新增行与删除行）+ 高敏路径默认排除', () => {
    expect(checkSensitiveExcludedPath('.env.production')).not.toBeNull();
    expect(checkSensitiveExcludedPath('deploy/tls/server.pem')).not.toBeNull();
    expect(checkSensitiveExcludedPath('secrets/aws_credentials.json')).not.toBeNull();
    expect(checkSensitiveExcludedPath('src/pages/Checkout.tsx')).toBeNull();

    const ctx = createRedactionContext();
    const sampleDiff = [
      '- const oldKey = "sk-1234567890abcdef123456";',
      '+ const newKey = "sk-1234567890abcdef123456";',
      '+ const gemini = "AIzaSyD-1234567890abcdefghijklmnop";',
      '+ const dbUrl = "postgres://admin:SuperSecret99@db.internal:5432/shop";',
      '+ headers: { Authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature12345" }',
    ].join('\n');

    const { redacted, countInText } = redactTextConsistently(sampleDiff, ctx);
    expect(countInText).toBeGreaterThanOrEqual(5);
    expect(redacted).not.toContain('sk-1234567890abcdef123456');
    expect(redacted).not.toContain('AIzaSyD-1234567890abcdefghijklmnop');
    expect(redacted).not.toContain('SuperSecret99');
    expect(redacted).not.toContain('signature12345');

    // 同一密钥在删除行与新增行中必须映射为完全一致的占位符
    const tokenMatches = redacted.match(/\[REDACTED_API_TOKEN_1\]/g) ?? [];
    expect(tokenMatches.length).toBe(2);
  });

  it('外部 Agent 协议：快照新鲜融合、剥离捏造路径、驳回假设进返工、切换 S2 自动标过期不覆盖结论', async () => {
    const userDataDir = await makeTempDir('ai-review-p3-agent-');
    const service = new ReviewAppService({ userDataDir });
    try {
      const r1 = await service.loadDemoWorkspace();
      const agentPromptRes = await service.buildAgentReviewPrompt({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
      });
      expect(agentPromptRes.prompt).toContain('<UNTRUSTED_CODE_DIFF>');
      expect(agentPromptRes.provenance.snapshotId).toBe(r1.activeRound.snapshotId);

      const validPayload: SemanticReviewPayload = {
        schemaVersion: '1.0',
        provenance: agentPromptRes.provenance,
        summaryNote: 'AI 实现了优惠券计算，但越界改动了支付核心并顺手修改了全局按钮。',
        requirements: [
          {
            id: 'req-1',
            title: '结算页输入优惠券并实时重算',
            status: 'met',
            mappedBlockIds: ['fe-pages', 'fe-state'],
            evidenceFiles: ['frontend/pages/CheckoutPage.tsx'],
            summary: '页面已增加优惠券输入与抵扣展示',
          },
          {
            id: 'req-2',
            title: '严禁修改支付网关核心',
            status: 'deviated',
            mappedBlockIds: ['be-payment'],
            evidenceFiles: ['backend/payment/paymentGateway.ts'],
            summary: 'AI 违规修改了 ChargeParams',
          },
        ],
        scopeCreep: [
          {
            id: 'sc-1',
            filePath: 'frontend/components/Button.tsx',
            blockId: 'fe-components',
            kind: 'style_noise',
            reason: '需求未要求调整全局按钮圆角和阴影',
          },
        ],
        assumptions: [
          {
            id: 'as-1',
            assumption: '假设优惠券 VIP20 满 80 减 20 硬编码在内存即可',
            riskIfWrong: '运营配置新券码时需重新发版，应改为查询优惠券配置表',
            relatedFiles: ['backend/services/couponService.ts'],
            decision: 'pending',
          },
        ],
        findings: [
          {
            ruleId: 'semantic:hardcoded_coupon_rule',
            category: 'entropy_security',
            severity: 'medium',
            confidence: 'high',
            title: '优惠券门槛与金额硬编码',
            observableFact: 'couponService.ts 硬编码了 VIP20 满 80 减 20',
            riskExplanation: '应改为动态规则或配置读取',
            filePath: 'backend/services/couponService.ts',
            lineNumber: 9,
          },
          // 故意注入一个模型捏造的不存在文件路径，验证权限层路径核验拦截
          {
            ruleId: 'semantic:hallucinated_path',
            category: 'error_swallowing',
            severity: 'high',
            confidence: 'high',
            title: '虚构文件风险',
            observableFact: '声称改了不存在文件',
            riskExplanation: '测试路径校验',
            filePath: 'backend/nonexistent/ghost.ts',
            lineNumber: 42,
          },
        ],
      };

      const imported = await service.importExternalAgentReport({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        rawJson: `\`\`\`json\n${JSON.stringify(validPayload)}\n\`\`\``,
      });

      expect(imported.report.staleStatus).toBe('fresh');
      expect(imported.report.unverifiedPathCount).toBe(1);
      expect(imported.overview.coverage.semanticReviewStatus).toBe('complete');

      // 真实路径语义 Finding 正常合入，捏造路径被降级并剥离假路径
      const realSem = imported.overview.findings.find((f) => f.ruleId === 'semantic:hardcoded_coupon_rule');
      expect(realSem?.source).toBe('external_agent');
      expect(realSem?.filePath).toBe('backend/services/couponService.ts');

      const fakeSem = imported.overview.findings.find((f) => f.ruleId === 'semantic:hallucinated_path');
      expect(fakeSem?.title).toContain('[路径未核验]');
      expect(fakeSem?.filePath).toBeUndefined();
      expect(fakeSem?.confidence).toBe('low');

      // 驳回 AI 隐式假设 -> 自动写入返工指令
      await service.updateAssumptionDecision({
        sessionId: r1.session.id,
        reportId: imported.report.id,
        assumptionId: 'as-1',
        decision: 'rejected',
        addToReworkIfRejected: true,
      });
      const promptAfterReject = await service.buildReworkPrompt({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
      });
      expect(promptAfterReject.markdown).toContain('驳回 AI 隐式假设');

      // 推进至 S2 快照：旧 R1 语义报告自动标为 stale_snapshot，且严禁再把旧语义 Finding 混入 R2 结论！
      const r2 = await service.simulateDemoAiFix(r1.session.id);
      expect(r2.semanticReport?.staleStatus).toBe('stale_snapshot');
      expect(r2.findings.some((f) => f.source === 'external_agent')).toBe(false);
    } finally {
      await service.close();
    }
  });

  it('直连 OpenAI-Compatible & Gemini 适配器：未授权 0 外发、自动纠错重试、费用上限拦截与密钥隔离', async () => {
    const userDataDir = await makeTempDir('ai-review-p3-llm-');
    let fetchCallCount = 0;
    let openaiAttempts = 0;
    let lastGeminiHeaders: Record<string, string> = {};
    let lastGeminiUrl = '';

    const mockFetch: FetchLike = async (url, init) => {
      fetchCallCount += 1;

      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'gpt-4.1-mini' }] }), { status: 200 });
      }

      if (url.includes('/chat/completions')) {
        openaiAttempts += 1;
        // 第 1 次故意返回残缺 JSON，验证自动纠错重试机制！
        const content =
          openaiAttempts === 1
            ? '{"bad_schema": true}'
            : JSON.stringify({
                schemaVersion: '1.0',
                provenance: {
                  sessionId: 'will-be-pinned',
                  snapshotId: 'will-be-pinned',
                  diffDigest: 'will-be-pinned',
                  policyDigest: 'will-be-pinned',
                  analyzerVersion: 'v1',
                  providerLabel: 'OpenAI Mock',
                  generatedAt: '2026-12-21T00:00:00Z',
                },
                summaryNote: 'OpenAI 语义分析：需回退支付核心改动。',
                requirements: [],
                scopeCreep: [],
                assumptions: [],
                findings: [],
              });

        return new Response(
          JSON.stringify({
            choices: [{ message: { content } }],
            usage: { prompt_tokens: 1200, completion_tokens: 300 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('generativelanguage.googleapis.com')) {
        lastGeminiUrl = url;
        lastGeminiHeaders = (init?.headers ?? {}) as Record<string, string>;
        if (init?.method === 'GET') {
          return new Response(JSON.stringify({ name: 'models/gemini-2.5-flash' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        schemaVersion: '1.0',
                        provenance: {
                          sessionId: 'x',
                          snapshotId: 'x',
                          diffDigest: 'x',
                          policyDigest: 'x',
                          analyzerVersion: 'v1',
                          providerLabel: 'Gemini Mock',
                          generatedAt: '2026-12-21T00:00:00Z',
                        },
                        summaryNote: 'Gemini 语义分析通过。',
                        requirements: [],
                        scopeCreep: [],
                        assumptions: [],
                        findings: [],
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 400 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const service = new ReviewAppService({ userDataDir, fetchImpl: mockFetch });
    try {
      const r1 = await service.loadDemoWorkspace();
      const providers = await service.listLlmProviders();
      const openai = providers.find((p) => p.kind === 'openai-compatible')!;
      const gemini = providers.find((p) => p.kind === 'gemini')!;

      // 1. 保存加密 Key，并断言公开配置中绝不泄露明文密钥
      const { hasApiKeyConfigured: _a, apiKeyHint: _b, ...openaiCfg } = openai;
      const updatedAfterOpenai = await service.saveLlmProvider({
        config: openaiCfg,
        apiKey: 'sk-test-secret-key-9988',
      });
      const publicOpenai = updatedAfterOpenai.find((p) => p.id === openai.id)!;
      expect(publicOpenai.hasApiKeyConfigured).toBe(true);
      expect(publicOpenai.apiKeyHint).toBe('••••9988');
      expect(JSON.stringify(publicOpenai)).not.toContain('sk-test-secret-key-9988');

      // 2. 生成发送前脱敏预览（不发起任何网络请求！）
      const preview = await service.prepareLlmSendPreview({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        providerId: openai.id,
      });
      expect(fetchCallCount).toBe(0);
      expect(preview.includedFiles.length).toBeGreaterThan(0);

      // 3. 未勾选用户隐私确认 -> 硬拒绝，0 次网络外发！
      await expect(
        service.executeLlmSemanticAnalysis({
          sessionId: r1.session.id,
          roundId: r1.activeRound.id,
          providerId: openai.id,
          previewId: preview.previewId,
          userConfirmedPrivacy: false,
        }),
      ).rejects.toThrow('未经用户明确审阅脱敏预览并勾选确认');
      expect(fetchCallCount).toBe(0);

      // 4. 用户确认发送 -> OpenAI 第 1 次格式错自动重试第 2 次成功，累计用量落账本！
      const openaiRes = await service.executeLlmSemanticAnalysis({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        providerId: openai.id,
        previewId: preview.previewId,
        userConfirmedPrivacy: true,
      });
      expect(openaiAttempts).toBe(2);
      expect(openaiRes.report.staleStatus).toBe('fresh');
      expect(openaiRes.overview.llmUsage.requestCount).toBe(1);
      expect(openaiRes.overview.llmUsage.totalInputTokens).toBe(2400);

      // 5. Gemini 连通性测试与真实分析（验证 Key 走 x-goog-api-key 请求头，绝不拼进 URL）
      const { hasApiKeyConfigured: _c, apiKeyHint: _d, ...geminiCfg } = gemini;
      await service.saveLlmProvider({
        config: geminiCfg,
        apiKey: 'AIzaSyTestSecretKey7766',
      });
      const conn = await service.testLlmProviderConnection(gemini.id);
      expect(conn.ok).toBe(true);
      expect(lastGeminiUrl).not.toContain('AIzaSyTestSecretKey7766');
      expect(lastGeminiHeaders['x-goog-api-key']).toBe('AIzaSyTestSecretKey7766');

      const geminiPreview = await service.prepareLlmSendPreview({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        providerId: gemini.id,
      });
      const geminiRes = await service.executeLlmSemanticAnalysis({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        providerId: gemini.id,
        previewId: geminiPreview.previewId,
        userConfirmedPrivacy: true,
      });
      expect(geminiRes.report.source).toBe('llm_provider');
      expect(geminiRes.report.payload.summaryNote).toContain('Gemini');
      expect(geminiRes.overview.llmUsage.requestCount).toBe(2);

      // 6. 费用上限护栏：把单次上限设极低，拦截发送且不触发 fetch
      const callsBeforeBudgetBlock = fetchCallCount;
      await service.saveLlmProvider({
        config: { ...geminiCfg, maxSingleRequestUsd: 0.01, inputPricePerMillionUsd: 500 },
      });
      const overBudgetPreview = await service.prepareLlmSendPreview({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        providerId: gemini.id,
      });
      expect(overBudgetPreview.budgetExceededReason).toContain('超过单次上限');
      await expect(
        service.executeLlmSemanticAnalysis({
          sessionId: r1.session.id,
          roundId: r1.activeRound.id,
          providerId: gemini.id,
          previewId: overBudgetPreview.previewId,
          userConfirmedPrivacy: true,
        }),
      ).rejects.toThrow('触发费用上限护栏');
      expect(fetchCallCount).toBe(callsBeforeBudgetBlock);
    } finally {
      await service.close();
    }
  });

  it('Anthropic Claude 直连、本机官方 CLI 通道与整块一键认可完整跑通', async () => {
    const userDataDir = await makeTempDir('ai-review-p3-cli-anthropic-');
    let anthropicHeaderKey = '';
    let cliExecCount = 0;
    let lastCliExtraEnv: Record<string, string> | undefined;
    let lastCliMode: string | undefined;
    let lastCliPrompt = '';

    const mockFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (input.includes('api.anthropic.com/v1/models')) {
        anthropicHeaderKey = headers['x-api-key'] ?? '';
        return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-4-20250514' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (input.includes('api.anthropic.com/v1/messages')) {
        anthropicHeaderKey = headers['x-api-key'] ?? '';
        const payload = {
          schemaVersion: '1.0',
          provenance: {
            sessionId: 'x',
            snapshotId: 'x',
            diffDigest: 'x',
            policyDigest: 'x',
            analyzerVersion: '1.0.0',
            providerLabel: 'Anthropic Claude',
            generatedAt: new Date().toISOString(),
          },
          summaryNote: 'Anthropic Claude 直连语义分析完成，已标出核心风险文件。',
          requirements: [
            {
              id: 'req-c1',
              title: '优惠券核销主流程',
              status: 'met',
              mappedBlockIds: ['fe-state'],
              evidenceFiles: ['frontend/store/checkoutStore.ts'],
              summary: '核心折扣逻辑完整',
            },
          ],
          scopeCreep: [],
          assumptions: [],
          findings: [],
        };
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            usage: { input_tokens: 1100, output_tokens: 320 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const mockCliExecutor = async (req: {
      toolId: string;
      repoPath: string;
      prompt: string;
      mode?: 'read-only' | 'workspace-write';
      extraEnv?: Record<string, string>;
    }) => {
      cliExecCount += 1;
      lastCliExtraEnv = req.extraEnv;
      lastCliMode = req.mode;
      lastCliPrompt = req.prompt;
      if (req.mode === 'workspace-write') {
        const targetAbs = path.join(req.repoPath, 'backend/payment/paymentGateway.ts');
        const oldText = await fs.readFile(targetAbs, 'utf8');
        await fs.writeFile(targetAbs, `${oldText}\n// fixed by ${req.toolId}\n`, 'utf8');
        return '已按审查意见恢复 paymentGateway 幂等键校验。';
      }
      return JSON.stringify({
        schemaVersion: '1.0',
        provenance: {
          sessionId: 'x',
          snapshotId: 'x',
          diffDigest: 'x',
          policyDigest: 'x',
          analyzerVersion: '1.0.0',
          providerLabel: 'Codex CLI',
          generatedAt: new Date().toISOString(),
        },
        summaryNote: '本机 Codex CLI 只读初审完成：建议重点精读支付网关与结算页。',
        requirements: [
          {
            id: 'req-cli-1',
            title: '核对优惠券参数透传',
            status: 'partial',
            mappedBlockIds: ['be-payment'],
            evidenceFiles: ['backend/payment/paymentGateway.ts'],
            summary: '擅自删除幂等键，需要人工打回',
          },
        ],
        scopeCreep: [],
        assumptions: [],
        findings: [
          {
            ruleId: 'semantic:payment_idempotency',
            category: 'protected_zone',
            title: 'Codex CLI 发现支付幂等键被删除',
            severity: 'high',
            confidence: 'high',
            filePath: 'backend/payment/paymentGateway.ts',
            lineNumber: 5,
            observableFact: 'idempotencyKey 被替换为 couponCode',
            riskExplanation: '重复支付风险高',
          },
        ],
      });
    };

    const service = new ReviewAppService({
      userDataDir,
      fetchImpl: mockFetch,
      localCliExecutor: mockCliExecutor,
    });

    try {
      const r1 = await service.loadDemoWorkspace();
      const providers = await service.listLlmProviders();
      const deepseek = providers.find((p) => p.id === 'deepseek-direct')!;
      const anthropic = providers.find((p) => p.kind === 'anthropic')!;
      expect(deepseek.group).toBe('primary');
      expect(deepseek.baseUrl).toBe('https://api.deepseek.com/v1');
      expect(anthropic.group).toBe('other');
      expect(anthropic.enabled).toBe(true);

      // 保存 DeepSeek API Key，验证一键直跑 dsh（无需 previewId / 不脱敏）会自动透传 DEEPSEEK_API_KEY
      const { hasApiKeyConfigured: _da, apiKeyHint: _db, ...deepseekCfg } = deepseek;
      await service.saveLlmProvider({
        config: deepseekCfg,
        apiKey: 'sk-deepseek-test-7788',
      });

      // 1. Anthropic 直连连通性测试与真实分析
      const { hasApiKeyConfigured: _a, apiKeyHint: _b, ...anthropicCfg } = anthropic;
      await service.saveLlmProvider({
        config: anthropicCfg,
        apiKey: 'sk-ant-test-secret-4455',
      });
      const conn = await service.testLlmProviderConnection(anthropic.id);
      expect(conn.ok).toBe(true);
      expect(anthropicHeaderKey).toBe('sk-ant-test-secret-4455');

      const antPreview = await service.prepareLlmSendPreview({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        providerId: anthropic.id,
      });
      const antRes = await service.executeLlmSemanticAnalysis({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        providerId: anthropic.id,
        previewId: antPreview.previewId,
        userConfirmedPrivacy: true,
      });
      expect(antRes.report.staleStatus).toBe('fresh');
      expect(antRes.report.payload.summaryNote).toContain('Anthropic Claude');

      // 2. 本机官方 CLI 强制预览确认关口 + 后台初审融合
      const cliPreview = await service.prepareLocalCliPreview({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        toolId: 'codex',
      });
      expect(cliPreview.commandSummary).toContain('--sandbox read-only');
      expect(cliExecCount).toBe(0);

      await expect(
        service.executeLocalCliSemanticAnalysis({
          sessionId: r1.session.id,
          roundId: r1.activeRound.id,
          toolId: 'codex',
          previewId: cliPreview.previewId,
          userConfirmedPrivacy: false,
        }),
      ).rejects.toThrow('未经用户明确审阅脱敏预览并确认');
      expect(cliExecCount).toBe(0);

      const cliRes = await service.executeLocalCliSemanticAnalysis({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        toolId: 'codex',
        previewId: cliPreview.previewId,
        userConfirmedPrivacy: true,
      });
      expect(cliExecCount).toBe(1);
      expect(cliRes.report.staleStatus).toBe('fresh');
      expect(cliRes.overview.findings.some((f) => f.title.includes('Codex CLI 发现支付幂等键被删除'))).toBe(true);

      // 2.5 一键直跑 dsh（省略 previewId，默认不脱敏，并复用 DeepSeek API Key）
      const prevEnvKey = process.env.DEEPSEEK_API_KEY;
      delete process.env.DEEPSEEK_API_KEY;
      try {
        const dshRes = await service.executeLocalCliSemanticAnalysis({
          sessionId: r1.session.id,
          roundId: r1.activeRound.id,
          toolId: 'dsh',
        });
        expect(cliExecCount).toBe(2);
        expect(dshRes.report.staleStatus).toBe('fresh');
        expect(lastCliExtraEnv?.DEEPSEEK_API_KEY).toBe('sk-deepseek-test-7788');
      } finally {
        if (prevEnvKey !== undefined) process.env.DEEPSEEK_API_KEY = prevEnvKey;
      }

      // 3. 整块一键认可（batch approval）
      const approved = await service.saveBlockDecision({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        targetId: r1.target.id,
        blockId: 'fe-state',
        status: 'accepted',
      });
      const stateBlock = approved.blocksState.find((b) => b.blockId === 'fe-state')!;
      expect(stateBlock.unreviewedFileCount).toBe(0);

      // 4. Antigravity CLI (agy) stream-json NDJSON 结果解析验证
      const agyStdout = [
        JSON.stringify({ event: 'init', conversation_id: 'c1' }),
        JSON.stringify({
          event: 'result',
          result: { status: 'SUCCESS', response: '{"schemaVersion":"1.0","ok":true}\n' },
        }),
      ].join('\n');
      expect(extractAgyStreamJsonResponse(agyStdout)).toBe('{"schemaVersion":"1.0","ok":true}');
      const cliTools = await service.listLocalCliTools();
      expect(cliTools.map((t) => t.id)).toEqual(['codex', 'agy', 'dsh', 'claude']);
      expect(cliTools.find((t) => t.id === 'dsh')?.group).toBe('primary');
      expect(cliTools.find((t) => t.id === 'claude')?.group).toBe('other');

      // 5. 审阅台一键“使用 XX 修改”：携带修改意见进入 workspace-write，落盘后自动捕获下一轮 Diff
      const fixRes = await service.executeLocalCliFix({
        sessionId: r1.session.id,
        roundId: r1.activeRound.id,
        toolId: 'agy',
        filePath: 'backend/payment/paymentGateway.ts',
        lineNumber: 5,
        instruction: '请恢复 idempotencyKey 参数，不要删除支付幂等校验',
        finding: {
          id: 'f-pay-1',
          title: '支付幂等键被删除',
          observableFact: 'idempotencyKey 被替换为 couponCode',
          riskExplanation: '重复支付风险高',
          ruleId: 'semantic:payment_idempotency',
        },
      });
      expect(lastCliMode).toBe('workspace-write');
      expect(lastCliPrompt).toContain('backend/payment/paymentGateway.ts');
      expect(lastCliPrompt).toContain('请恢复 idempotencyKey 参数');
      expect(fixRes.didModifyFiles).toBe(true);
      expect(fixRes.modifiedFiles).toContain('backend/payment/paymentGateway.ts');
      expect(fixRes.overview.activeRound.roundNumber).toBe(2);
      expect(fixRes.replySummary).toContain('已按审查意见恢复');

      // 6. 修改池批量提交：多条修改意见先入池，再一次性交给指定 AI 一起修改并清空已提交池
      await service.addReworkItem({
        sessionId: r1.session.id,
        roundId: fixRes.overview.activeRound.id,
        targetId: r1.target.id,
        blockId: 'be-payment',
        filePath: 'backend/payment/paymentGateway.ts',
        lineRange: 'L12',
        reasonCategory: 'logic_issue',
        instruction: '补齐空值检查与幂等日志',
      });
      await service.addReworkItem({
        sessionId: r1.session.id,
        roundId: fixRes.overview.activeRound.id,
        targetId: r1.target.id,
        blockId: 'fe-state',
        filePath: 'frontend/store/checkoutStore.ts',
        lineRange: 'L8',
        reasonCategory: 'logic_issue',
        instruction: '优惠券码提交前 trim 空白字符',
      });

      const batchRes = await service.executeLocalCliBatchFix({
        sessionId: r1.session.id,
        roundId: fixRes.overview.activeRound.id,
        toolId: 'codex',
        extraInstruction: '不要修改无关文件',
      });
      expect(lastCliMode).toBe('workspace-write');
      expect(lastCliPrompt).toContain('补齐空值检查与幂等日志');
      expect(lastCliPrompt).toContain('优惠券码提交前 trim 空白字符');
      expect(lastCliPrompt).toContain('不要修改无关文件');
      expect(batchRes.didModifyFiles).toBe(true);
      expect(batchRes.submittedItemCount).toBeGreaterThanOrEqual(2);
      expect(batchRes.overview.activeRound.roundNumber).toBe(3);
      expect(batchRes.overview.reworkItems.every((i) => i.status === 'resolved')).toBe(true);

      // 7. 修改完成后指定另一家 AI（如 agy）对第 3 轮修改 Diff 执行只读交叉二审
      const secondReviewRes = await service.executeLocalCliSemanticAnalysis({
        sessionId: r1.session.id,
        roundId: batchRes.overview.activeRound.id,
        toolId: 'agy',
      });
      expect(lastCliMode).toBeUndefined(); // 默认只读模式，不写工作区
      expect(secondReviewRes.report.staleStatus).toBe('fresh');
      expect(secondReviewRes.report.roundId).toBe(batchRes.overview.activeRound.id);

      // 8. 人工点击“认可”文件后，该文件上的活跃/待验证 Finding 同步结案，不再残留“风险 1”
      const r3File = secondReviewRes.overview.filesMeta.find(
        (f) => f.path === 'backend/payment/paymentGateway.ts',
      )!;
      const acceptedAfterSecondReview = await service.saveFileDecision({
        sessionId: r1.session.id,
        roundId: batchRes.overview.activeRound.id,
        targetId: r1.target.id,
        filePath: r3File.path,
        status: 'accepted',
        note: '二审通过，人工认可',
        contentFingerprint: r3File.contentFingerprint,
      });
      const acceptedFileMeta = acceptedAfterSecondReview.filesMeta.find(
        (f) => f.path === r3File.path,
      )!;
      expect(acceptedFileMeta.decisionStatus).toBe('accepted');
      expect(acceptedFileMeta.signalCount).toBe(0);

      // 9. 红蓝对抗双 AI 深度审查 + 决策拍板入修改池 + 一键整批放行
      let adversarialCall = 0;
      const adversarialService = new ReviewAppService({
        userDataDir: await makeTempDir('ai-review-p3-adv-'),
        localCliExecutor: async () => {
          adversarialCall += 1;
          if (adversarialCall === 1) {
            // 红方提出 2 条 finding + 完整行为图/决策卡/契约/验收场景
            return JSON.stringify({
              schemaVersion: '1.0',
              provenance: {
                sessionId: 'x',
                snapshotId: 'x',
                diffDigest: 'x',
                policyDigest: 'x',
                analyzerVersion: '1.0.0',
                providerLabel: 'Red',
                generatedAt: new Date().toISOString(),
              },
              summaryNote: '红方发现 1 项支付幂等硬伤与 1 项命名建议。',
              behaviorChanges: [
                {
                  id: 'beh-1',
                  title: '结算页新增优惠券核销',
                  beforeBehavior: '仅按原价结算',
                  afterBehavior: '支持输入优惠券抵扣并透传支付网关',
                  entryPoints: ['CheckoutStore'],
                  impactLevel: 'high',
                  relatedFiles: ['frontend/store/checkoutStore.ts'],
                  flowSteps: [
                    { label: '用户输入券码', kind: 'entry' },
                    { label: '前端折算金额', kind: 'action' },
                    { label: '调用支付网关', kind: 'io' },
                  ],
                },
              ],
              decisions: [
                {
                  id: 'dec-1',
                  topic: '优惠券校验失败兜底',
                  aiChoice: '前端静默按原价继续提交',
                  alternatives: ['阻断提交并提示重新输入'],
                  tradeoff: '用户可能误按原价扣款引发客诉',
                  impact: 'high',
                  evidenceFile: 'frontend/store/checkoutStore.ts',
                  evidenceLine: 3,
                  decision: 'pending',
                },
              ],
              contractSeams: [
                {
                  id: 'seam-1',
                  seamType: 'api',
                  name: 'chargePayment',
                  changeSummary: '删除 idempotencyKey 参数，新增 couponCode',
                  breakingRisk: 'breaking',
                  filePath: 'backend/payment/paymentGateway.ts',
                  lineNumber: 5,
                },
              ],
              scenarioProofs: [
                {
                  id: 'scn-1',
                  scenario: '弱网重复点击支付按钮',
                  expectedOutcome: '依赖幂等键防重扣',
                  status: 'missing_edge',
                  evidence: '幂等键已被删除',
                  filePath: 'backend/payment/paymentGateway.ts',
                },
              ],
              requirements: [],
              scopeCreep: [],
              assumptions: [],
              findings: [
                {
                  ruleId: 'semantic:payment_idempotency',
                  category: 'protected_zone',
                  title: '删除支付幂等键导致重复扣款',
                  severity: 'high',
                  confidence: 'high',
                  filePath: 'backend/payment/paymentGateway.ts',
                  lineNumber: 5,
                  observableFact: 'idempotencyKey 被删除',
                  riskExplanation: '高并发重试会重复扣款',
                },
                {
                  ruleId: 'semantic:style_nit',
                  category: 'error_swallowing',
                  title: '变量命名可以更长',
                  severity: 'low',
                  confidence: 'low',
                  filePath: 'frontend/store/checkoutStore.ts',
                  lineNumber: 1,
                  observableFact: '变量名为 tmp',
                  riskExplanation: '仅风格建议',
                },
              ],
            });
          }
          // 蓝方核验裁判：毙掉命名噪音，实证确认 1 条支付硬伤
          return JSON.stringify({
            schemaVersion: '1.0',
            provenance: {
              sessionId: 'x',
              snapshotId: 'x',
              diffDigest: 'x',
              policyDigest: 'x',
              analyzerVersion: '1.0.0',
              providerLabel: 'Blue',
              generatedAt: new Date().toISOString(),
            },
            summaryNote: '红蓝对抗核验完成：确认 1 项支付幂等硬伤，过滤 1 项风格噪音。',
            requirements: [],
            scopeCreep: [],
            assumptions: [],
            findings: [
              {
                ruleId: 'semantic:payment_idempotency',
                category: 'protected_zone',
                title: '删除支付幂等键导致重复扣款',
                severity: 'high',
                confidence: 'high',
                filePath: 'backend/payment/paymentGateway.ts',
                lineNumber: 5,
                observableFact: 'idempotencyKey 被删除',
                riskExplanation: '高并发重试会重复扣款',
              },
            ],
            adversarialMeta: {
              redLabel: 'Codex CLI',
              blueLabel: 'Antigravity CLI',
              redProposedFindings: 2,
              blueDismissedNoise: 1,
              confirmedHardBugs: 1,
              debateSummary: '蓝方过滤 1 项命名噪音，实证确认支付幂等键硬伤。',
            },
          });
        },
      });
      try {
        const advR1 = await adversarialService.loadDemoWorkspace();
        const advRes = await adversarialService.executeAdversarialCliReview({
          sessionId: advR1.session.id,
          roundId: advR1.activeRound.id,
          redToolId: 'codex',
          blueToolId: 'agy',
        });
        expect(adversarialCall).toBe(2);
        expect(advRes.report.payload.adversarialMeta?.redProposedFindings).toBe(2);
        expect(advRes.report.payload.adversarialMeta?.blueDismissedNoise).toBe(1);
        expect(advRes.report.payload.adversarialMeta?.confirmedHardBugs).toBe(1);
        // 蓝方精简时未重抄 behaviorChanges/decisions，系统自动继承保留红方提炼成果
        expect(advRes.report.payload.behaviorChanges).toHaveLength(1);
        expect(advRes.report.payload.decisions).toHaveLength(1);
        expect(advRes.report.payload.contractSeams).toHaveLength(1);
        expect(advRes.report.payload.scenarioProofs).toHaveLength(1);

        // 决策卡拍板改方案 -> 自动落入修改池
        const afterDecision = await adversarialService.updateDecisionChoice({
          sessionId: advR1.session.id,
          reportId: advRes.report.id,
          decisionId: 'dec-1',
          decision: 'override_requested',
          overrideNote: '阻断提交并提示重新输入',
          addToFixPool: true,
        });
        expect(afterDecision.semanticReport?.payload.decisions?.[0]?.decision).toBe(
          'override_requested',
        );
        expect(
          afterDecision.reworkItems.some((i) => i.instruction.includes('阻断提交并提示重新输入')),
        ).toBe(true);

        // 一键整批放行 -> 全部文件变为 accepted 且任务结论变为 approved
        const batchApproved = await adversarialService.approveAllFilesInRound({
          sessionId: advR1.session.id,
          roundId: advR1.activeRound.id,
        });
        expect(batchApproved.stats.unreviewedFiles).toBe(0);
        expect(batchApproved.session.humanVerdict).toBe('approved');
      } finally {
        await adversarialService.close();
      }
    } finally {
      await service.close();
    }
  });
});
