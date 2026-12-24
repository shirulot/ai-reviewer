import { describe, expect, it } from 'vitest';
import type { FileDiffMeta, StoredFindingState } from '@core/domain/types';
import { reconcileFindingsAcrossRounds } from '@core/matching/findingMatcher';
import {
  createFullstackTemplate,
  inferZoneConfigFromPaths,
  repairCorruptedInfraBuildGlobs,
} from '@core/zones/templates';
import { ZoneMatcher } from '@core/zones/zoneMatcher';
import { AstResultCache, executeStaticAnalysisJob } from '@worker/analysisEngine';

function makeMeta(
  filePath: string,
  blockId: string | null,
  domainId: string | null,
  overrides: Partial<FileDiffMeta> = {},
): FileDiffMeta {
  return {
    fileKey: `tgt_1::${filePath}`,
    targetId: 'tgt_1',
    path: filePath,
    status: 'modified',
    additions: 5,
    deletions: 2,
    blockId,
    domainId,
    matchedBlockIds: blockId ? [blockId] : [],
    isUnmapped: blockId === null,
    protection: blockId === 'be-payment' ? 'protected' : 'normal',
    isPreExisting: false,
    isOutOfScope: false,
    isProtectedTouch: blockId === 'be-payment',
    isBinary: false,
    isLockfile: false,
    isGenerated: false,
    isSkipped: false,
    contentFingerprint: `fp_${filePath}`,
    decisionStatus: 'unreviewed',
    anchorStatus: 'new',
    signalCount: 0,
    ...overrides,
  };
}

describe('Phase 2：三类证据影响面、标注样本精确率与稳定锚点生命周期', () => {
  it('区分源码依赖、显式契约（TS DTO + OpenAPI）与低置信推测 HTTP 路由，并拦截架构红线与有环导入', () => {
    const config = createFullstackTemplate('shop');
    const cache = new AstResultCache();

    const filesMeta = [
      makeMeta('shared/contracts/checkout.dto.ts', 'contract-dto', 'contract'),
      makeMeta('shared/contracts/openapi.json', 'contract-dto', 'contract'),
      makeMeta('frontend/pages/CheckoutPage.tsx', 'fe-pages', 'frontend'),
      makeMeta('backend/routes/ordersRoute.ts', 'be-routes', 'backend'),
    ];

    const allRepoPaths = [
      'shared/contracts/checkout.dto.ts',
      'shared/contracts/openapi.json',
      'frontend/pages/CheckoutPage.tsx',
      'frontend/api/orderApi.ts',
      'frontend/store/cartStore.ts',
      'backend/routes/ordersRoute.ts',
      'backend/payment/paymentGateway.ts',
    ];

    const res = executeStaticAnalysisJob(
      {
        targetId: 'tgt_1',
        zoneConfig: config,
        filesMeta,
        allRepoPaths,
        repoScanTruncated: false,
        repoTextFiles: [
          // Ring 1 消费方：导入共享契约，并调用 /api/orders/${id}
          {
            path: 'frontend/api/orderApi.ts',
            content: `import type { CheckoutDTO } from '../../shared/contracts/checkout.dto';
export async function fetchOrder(id: string): Promise<CheckoutDTO> {
  const r = await fetch(\`/api/orders/\${id}\`, { method: 'GET' });
  return r.json();
}`,
          },
          // Ring 2 间接传导：导入 orderApi，且故意与 CheckoutPage 形成导入环测试环检测
          {
            path: 'frontend/store/cartStore.ts',
            content: `import { fetchOrder } from '../api/orderApi';
import { CheckoutPage } from '../pages/CheckoutPage';
export const init = () => ({ fetchOrder, CheckoutPage });`,
          },
          {
            path: 'backend/payment/paymentGateway.ts',
            content: `export function charge() { return 'ok'; }`,
          },
        ],
        changedFilePairs: [
          {
            path: 'shared/contracts/checkout.dto.ts',
            oldContent: `export interface CheckoutDTO { orderId: string; totalAmount: number; }`,
            newContent: `export interface CheckoutDTO { orderId: string; payableAmount: number; note?: string; }`,
          },
          {
            path: 'shared/contracts/openapi.json',
            oldContent: JSON.stringify({
              openapi: '3.0.0',
              paths: {
                '/api/orders/{id}': {
                  get: {
                    responses: { '200': { content: { 'application/json': { schema: { properties: { totalAmount: {} } } } } } },
                  },
                },
              },
            }),
            newContent: JSON.stringify({
              openapi: '3.0.0',
              paths: {
                '/api/orders/{id}': {
                  get: {
                    responses: { '200': { content: { 'application/json': { schema: { properties: { payableAmount: {} } } } } } },
                  },
                },
              },
            }),
          },
          {
            path: 'frontend/pages/CheckoutPage.tsx',
            oldContent: `import { init } from '../store/cartStore'; export const CheckoutPage = () => init();`,
            // 故意制造跨前后端架构违规：FE 直接导入 BE paymentGateway
            newContent: `import { init } from '../store/cartStore';
import { charge } from '../../backend/payment/paymentGateway';
export const CheckoutPage = () => { void init; return charge(); };`,
          },
          {
            path: 'backend/routes/ordersRoute.ts',
            oldContent: `export function register(router: any) { router.get('/api/orders/:id', () => {}); }`,
            newContent: `export function register(router: any) { router.get('/api/orders/:id', () => ({ ok: true })); }`,
          },
        ],
      },
      cache,
    );

    // 1. 三类证据边均精准产出且互不混淆
    expect(res.impactGraph.edges.some((e) => e.evidenceKind === 'explicit_contract')).toBe(true);
    expect(res.impactGraph.edges.some((e) => e.evidenceKind === 'source_dependency')).toBe(true);
    const inferredEdge = res.impactGraph.edges.find((e) => e.evidenceKind === 'inferred_link');
    expect(inferredEdge).toBeDefined();
    expect(inferredEdge?.confidence).toBe('low');

    // 2. 架构依赖红线违规被精确捕获
    expect(res.impactGraph.stats.violationEdgeCount).toBeGreaterThanOrEqual(1);
    expect(res.dependencyViolationCountByBlock['fe-pages']).toBeGreaterThanOrEqual(1);
    expect(res.findings.some((f) => f.category === 'boundary_violation')).toBe(true);

    // 3. TS DTO 与 OpenAPI 契约字段删除均识别为潜在破坏性变更
    expect(
      res.impactGraph.contractChanges.some(
        (c) => c.symbolName === 'CheckoutDTO.totalAmount' && c.severity === 'breaking_candidate',
      ),
    ).toBe(true);
    expect(
      res.impactGraph.contractChanges.some(
        (c) => c.contractKind === 'openapi_endpoint' && c.severity === 'breaking_candidate',
      ),
    ).toBe(true);

    // 4. 未改动的 Ring 1 / Ring 2 小块被点亮为 impacted
    expect(res.impactedBlockIds).toContain('fe-api');
    expect(res.impactedBlockIds).toContain('fe-state');
  });

  it('人工标注正反样本基准：静默吞错、测试弱化、异步泄漏与密钥规则精确率 ≥90% 且零误报历史旧债', () => {
    const config = createFullstackTemplate('bench');
    const cache = new AstResultCache();

    const filesMeta = [
      makeMeta('backend/services/risky.ts', 'be-domain', 'backend'),
      makeMeta('backend/services/clean.ts', 'be-domain', 'backend'),
      makeMeta('tests/sample.spec.ts', 'infra-tests', 'infra'),
    ];

    const res = executeStaticAnalysisJob(
      {
        targetId: 'tgt_1',
        zoneConfig: config,
        filesMeta,
        allRepoPaths: filesMeta.map((f) => f.path),
        repoScanTruncated: false,
        repoTextFiles: [],
        changedFilePairs: [
          {
            // 正样本集：新增空 catch + 新增未清理 setInterval + 新增疑似硬编码 token
            // 反样本混入：老代码原有空 catch（不应报）+ 带 AbortError 忽略提示的 catch（不应报）
            path: 'backend/services/risky.ts',
            oldContent: `export function legacy() { try { doOld(); } catch {} }`,
            newContent: `export function legacy() { try { doOld(); } catch {} }
export function safeIgnore() { try { abortable(); } catch (err) { /* AbortError ignore */ } }
export function badNew() { try { submit(); } catch { return null; } }
export function leakTimer() { setInterval(() => {}, 1000); }
export const badSecret = "sk-1234567890abcdefghijklmnop";`,
          },
          {
            // 纯反样本集（0 误报验证）：有 clearInterval 清理、占位符密钥、正常重抛异常
            path: 'backend/services/clean.ts',
            oldContent: `export const v = 1;`,
            newContent: `export const apiKey = "your_key_placeholder_demo";
export function goodTimer() { const id = setInterval(() => {}, 1000); clearInterval(id); }
export function goodError() { try { work(); } catch (e) { console.error(e); throw e; } }`,
          },
          {
            // 测试正样本：新增 it.skip + 删除旧用例 + 精确断言弱化为 toBeDefined
            path: 'tests/sample.spec.ts',
            oldContent: `it('calc price', () => { expect(100).toBe(100); });
it('old deleted case', () => { expect(2).toEqual(2); });`,
            newContent: `it.skip('calc price', () => { expect(100).toBeDefined(); });`,
          },
        ],
      },
      cache,
    );

    const ruleIds = res.findings.map((f) => f.ruleId);
    // 所有正样本均命中（召回率 100%）
    expect(ruleIds).toContain('error:silent_default_return');
    expect(ruleIds).toContain('async:uncleaned_interval');
    expect(ruleIds).toContain('security:hardcoded_token');
    expect(ruleIds).toContain('test:disabled_case');
    expect(ruleIds).toContain('test:deleted_case');
    expect(ruleIds).toContain('test:assertion_weakened');

    // 所有反样本均 0 误报（精确率 100%）
    expect(res.findings.filter((f) => f.filePath === 'backend/services/clean.ts')).toHaveLength(0);
    expect(ruleIds).not.toContain('error:empty_catch'); // 老代码原有空 catch 与 AbortError 均未误报！
    // 密钥在展示片段中已被脱敏，绝不回显原始值
    const secFinding = res.findings.find((f) => f.ruleId === 'security:hardcoded_token');
    expect(secFinding?.codeSnippet).not.toContain('sk-1234567890abcdefghijklmnop');
  });

  it('跨轮次稳定问题锚点：行号漂移30行仍精准迁移、歧义重复块不自动忽略、跳过解析文件标 unverified', () => {
    const config = createFullstackTemplate('anchor-test');
    const cache = new AstResultCache();

    // 第 1 轮：第 2 行出现空 catch
    const r1 = executeStaticAnalysisJob(
      {
        targetId: 'tgt_1',
        zoneConfig: config,
        filesMeta: [makeMeta('backend/services/order.ts', 'be-domain', 'backend')],
        allRepoPaths: ['backend/services/order.ts'],
        repoScanTruncated: false,
        repoTextFiles: [],
        changedFilePairs: [
          {
            path: 'backend/services/order.ts',
            oldContent: `export function save() { return true; }`,
            newContent: `export function save() {\n  try { persist(); } catch {}\n}`,
          },
        ],
      },
      cache,
    );
    const r1Catch = r1.findings.find((f) => f.ruleId === 'error:empty_catch')!;
    expect(r1Catch.lineNumber).toBe(2);

    const storedR1: StoredFindingState[] = [
      {
        id: 'fst_1',
        sessionId: 'ses_1',
        roundId: 'rnd_1',
        anchorKey: r1Catch.anchor!.anchorKey,
        ruleId: r1Catch.anchor!.ruleId,
        targetId: 'tgt_1',
        filePath: 'backend/services/order.ts',
        symbolPath: r1Catch.anchor!.symbolPath,
        normalizedSnippetHash: r1Catch.anchor!.normalizedSnippetHash,
        contextHash: r1Catch.anchor!.contextHash,
        lineNumber: r1Catch.lineNumber,
        lifecycleStatus: 'rework_requested',
        humanNote: '请补充错误日志',
        updatedAt: '2026-12-21T00:00:00Z',
      },
      // 另一条在被跳过文件上的返工记录
      {
        id: 'fst_skip',
        sessionId: 'ses_1',
        roundId: 'rnd_1',
        anchorKey: 'error:empty_catch::tgt_1::backend/services/huge.ts::::abc',
        ruleId: 'error:empty_catch',
        targetId: 'tgt_1',
        filePath: 'backend/services/huge.ts',
        normalizedSnippetHash: 'abc',
        contextHash: 'abc',
        lineNumber: 10,
        lifecycleStatus: 'rework_requested',
        humanNote: '大文件里的空 catch',
        updatedAt: '2026-12-21T00:00:00Z',
      },
    ];

    // 第 2 轮：文件顶部插入 30 行注释，原空 catch 漂移到第 32 行
    const padding = Array.from({ length: 30 }, (_, i) => `// comment ${i}`).join('\n');
    const r2 = executeStaticAnalysisJob(
      {
        targetId: 'tgt_1',
        zoneConfig: config,
        filesMeta: [makeMeta('backend/services/order.ts', 'be-domain', 'backend')],
        allRepoPaths: ['backend/services/order.ts'],
        repoScanTruncated: false,
        repoTextFiles: [],
        changedFilePairs: [
          {
            path: 'backend/services/order.ts',
            oldContent: `export function save() { return true; }`,
            newContent: `${padding}\nexport function save() {\n  try { persist(); } catch {}\n}`,
          },
        ],
      },
      cache,
    );

    const reconciled = reconcileFindingsAcrossRounds({
      targetId: 'tgt_1',
      currentRoundNumber: 2,
      currentFindings: r2.findings,
      currentRoundStates: [],
      previousRoundStates: storedR1,
      filesMeta: [
        makeMeta('backend/services/order.ts', 'be-domain', 'backend'),
        makeMeta('backend/services/huge.ts', 'be-domain', 'backend', { isSkipped: true }),
      ],
      successfullyParsedFiles: new Set(['backend/services/order.ts']),
    });

    const migrated = reconciled.find((f) => f.filePath === 'backend/services/order.ts');
    expect(migrated?.lineNumber).toBe(32);
    expect(migrated?.matchStatus).toBe('migrated');
    expect(migrated?.lifecycleStatus).toBe('still_present');
    expect(migrated?.humanNote).toBe('请补充错误日志');

    // 被跳过解析的大文件返工项绝不标 resolved，必须标 unverified
    const skippedCarry = reconciled.find((f) => f.filePath === 'backend/services/huge.ts');
    expect(skippedCarry?.lifecycleStatus).toBe('unverified');
  });

  it('诚实覆盖率：未支持解析的语言（如 .rs）明确标为 unsupported 并报告扩展名', () => {
    const config = createFullstackTemplate('polyglot');
    const cache = new AstResultCache();
    const res = executeStaticAnalysisJob(
      {
        targetId: 'tgt_1',
        zoneConfig: config,
        filesMeta: [makeMeta('backend/services/billing.rs', 'be-domain', 'backend')],
        allRepoPaths: ['backend/services/billing.rs'],
        repoScanTruncated: false,
        repoTextFiles: [],
        changedFilePairs: [
          {
            path: 'backend/services/billing.rs',
            oldContent: 'fn bill() -> i32 { 1 }',
            newContent: 'fn bill() -> i32 { 2 }',
          },
        ],
      },
      cache,
    );

    expect(res.coverage.astDependencyStatus).toBe('unsupported');
    expect(res.coverage.unsupportedLanguageFiles).toBe(1);
    expect(res.coverage.unsupportedExtensions).toContain('.rs');
  });

  it('Android / Gradle 项目防吞并与自愈 + Kotlin/XML 跨模块影响图谱真实建边', () => {
    const repoPaths = [
      'settings.gradle',
      'app/build.gradle',
      'common_ui/build.gradle',
      'module_home/build.gradle',
      'app/src/main/AndroidManifest.xml',
      'app/src/main/java/com/example/app/fragment/VideoTabFragment.kt',
      'app/src/main/java/com/example/app/adapter/VideoProductAdapter.kt',
      'app/src/main/res/layout/app_item_video_product.xml',
      'common_ui/src/main/java/com/example/ui/ShortVideoPlayerView.kt',
      'module_home/src/main/java/com/example/home/VideoInteractionModels.kt',
    ];

    // 1. 验证 inferZoneConfigFromPaths 不再因 app/build.gradle 误生成 app/** 吞并整个业务模块
    const inferred = inferZoneConfigFromPaths('android-shop', repoPaths, undefined, [
      'common_ui/src/main/java/com/example/ui/ShortVideoPlayerView.kt',
      'module_home/src/main/java/com/example/home/VideoInteractionModels.kt',
    ]);
    const infraBlock = inferred.blocks.find((b) => b.id === 'infra-build');
    expect(infraBlock?.includeGlobs).not.toContain('app/**');
    expect(infraBlock?.includeGlobs).not.toContain('common_ui/**');
    expect(infraBlock?.includeGlobs).not.toContain('module_home/**');

    const matcher = new ZoneMatcher(inferred);
    const playerMatch = matcher.matchFile('common_ui/src/main/java/com/example/ui/ShortVideoPlayerView.kt');
    const modelMatch = matcher.matchFile('module_home/src/main/java/com/example/home/VideoInteractionModels.kt');
    const fragMatch = matcher.matchFile('app/src/main/java/com/example/app/fragment/VideoTabFragment.kt');
    expect(playerMatch.block?.id).not.toBe('infra-build');
    expect(modelMatch.block?.id).not.toBe('infra-build');
    expect(fragMatch.block?.id).not.toBe('infra-build');
    expect(playerMatch.block?.id).not.toBe(fragMatch.block?.id);

    // 2. 验证历史受损旧配置（infra-build 含 app/**、common_ui/**）能被自动自愈修复
    const corrupted = {
      ...inferred,
      blocks: inferred.blocks.map((b) =>
        b.id === 'infra-build'
          ? { ...b, includeGlobs: ['settings.gradle', 'app/**', 'common_ui/**', 'gradle/**'] }
          : b,
      ),
    };
    const healed = repairCorruptedInfraBuildGlobs(corrupted);
    expect(healed.repaired).toBe(true);
    const healedInfra = healed.config.blocks.find((b) => b.id === 'infra-build');
    expect(healedInfra?.includeGlobs).not.toContain('app/**');
    expect(healedInfra?.includeGlobs).not.toContain('common_ui/**');
    expect(healedInfra?.includeGlobs).toContain('gradle/**');
    expect(healedInfra?.includeGlobs).toContain('**/*.gradle');

    // 3. 验证 Kotlin / XML 跨模块依赖边能真实画出 Ring 0 -> Ring 1 扩散图谱
    const cache = new AstResultCache();
    const res = executeStaticAnalysisJob(
      {
        targetId: 'tgt_android',
        zoneConfig: inferred,
        filesMeta: [
          makeMeta(
            'common_ui/src/main/java/com/example/ui/ShortVideoPlayerView.kt',
            playerMatch.block?.id ?? null,
            playerMatch.block?.domainId ?? null,
          ),
          makeMeta(
            'module_home/src/main/java/com/example/home/VideoInteractionModels.kt',
            modelMatch.block?.id ?? null,
            modelMatch.block?.domainId ?? null,
          ),
        ],
        allRepoPaths: repoPaths,
        repoScanTruncated: false,
        repoTextFiles: [
          {
            path: 'app/src/main/java/com/example/app/fragment/VideoTabFragment.kt',
            content: [
              'package com.example.app.fragment',
              'import com.example.ui.ShortVideoPlayerView',
              'import com.example.home.VideoInteractionModels',
              'class VideoTabFragment { fun bind(v: ShortVideoPlayerView) { val m = R.layout.app_item_video_product } }',
            ].join('\n'),
          },
        ],
        changedFilePairs: [
          {
            path: 'common_ui/src/main/java/com/example/ui/ShortVideoPlayerView.kt',
            oldContent: 'package com.example.ui\nclass ShortVideoPlayerView',
            newContent: 'package com.example.ui\nclass ShortVideoPlayerView { fun setInfoTopVisible(v: Boolean) {} }',
          },
          {
            path: 'module_home/src/main/java/com/example/home/VideoInteractionModels.kt',
            oldContent: 'package com.example.home\ndata class VideoInteractionModels(val id: String)',
            newContent: 'package com.example.home\ndata class VideoInteractionModels(val id: String, val products: List<String> = emptyList())',
          },
        ],
      },
      cache,
    );

    expect(res.coverage.astDependencyStatus).toBe('partial');
    expect(res.impactGraph.edges.length).toBeGreaterThanOrEqual(2);
    // 消费方 VideoTabFragment 所在模块被识别为 Ring 1 直接波及
    const fragNode = res.impactGraph.nodes.find((n) => n.blockId === fragMatch.block?.id);
    expect(fragNode?.ring).toBe(1);
    expect(res.impactGraph.edges.some((e) => e.target === fragMatch.block?.id && e.sourceLine === 2)).toBe(true);
  });
});
