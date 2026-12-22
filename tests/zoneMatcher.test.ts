import { describe, expect, it } from 'vitest';
import type { FileDiffMeta } from '@core/domain/types';
import { classifyFileReviewTriage } from '@core/zones/reviewTriage';
import { createFullstackTemplate, detectProjectProfile, inferZoneConfigFromPaths } from '@core/zones/templates';
import { resolveRecommendedEntryView, ZoneMatcher } from '@core/zones/zoneMatcher';

describe('ZoneMatcher 两级区片匹配与路由规则', () => {
  it('按保护等级高 > 路径特异性高解决 Glob 重叠冲突，并记录全部候选', () => {
    const config = createFullstackTemplate('shop');
    // 添加一个更宽泛的普通后端兜底块测试冲突解决
    config.blocks.push({
      id: 'be-catchall',
      name: '后端通用',
      domainId: 'backend',
      protection: 'normal',
      includeGlobs: ['backend/**'],
    });

    const matcher = new ZoneMatcher(config);
    const payMatch = matcher.matchFile('backend/payment/paymentGateway.ts');
    expect(payMatch.block?.id).toBe('be-payment');
    expect(payMatch.block?.protection).toBe('protected');
    expect(payMatch.matchedBlockIds).toEqual(['be-payment', 'be-catchall']);

    const feMatch = matcher.matchFile('frontend/pages/CheckoutPage.tsx');
    expect(feMatch.block?.id).toBe('fe-pages');
    expect(feMatch.block?.domainId).toBe('frontend');
  });

  it('零配置自动推断能为陌生前后端目录生成有意义的四域小块', () => {
    const inferred = inferZoneConfigFromPaths('sample-app', [
      'frontend/pages/Home.tsx',
      'frontend/components/Modal.tsx',
      'shared/contracts/user.dto.ts',
      'backend/payment/charge.ts',
      'backend/services/order.ts',
      'tests/order.spec.ts',
      'package.json',
    ]);

    const matcher = new ZoneMatcher(inferred);
    expect(matcher.matchFile('frontend/pages/Home.tsx').block?.domainId).toBe('frontend');
    expect(matcher.matchFile('shared/contracts/user.dto.ts').block?.domainId).toBe('contract');
    expect(matcher.matchFile('backend/payment/charge.ts').block?.protection).toBe('protected');
    expect(matcher.matchFile('tests/order.spec.ts').block?.domainId).toBe('infra');
  });

  it('小修复安全阈值路由：≤3文件且≤200行且无禁区/越界/契约才直达审阅台，否则进蓝图', () => {
    const makeFile = (overrides: Partial<FileDiffMeta>): FileDiffMeta => ({
      fileKey: 't::a.ts',
      targetId: 't',
      path: 'frontend/pages/a.ts',
      status: 'modified',
      additions: 10,
      deletions: 5,
      blockId: 'fe-pages',
      domainId: 'frontend',
      matchedBlockIds: ['fe-pages'],
      isUnmapped: false,
      protection: 'normal',
      isPreExisting: false,
      isOutOfScope: false,
      isProtectedTouch: false,
      isBinary: false,
      isLockfile: false,
      isGenerated: false,
      isSkipped: false,
      contentFingerprint: 'fp',
      decisionStatus: 'unreviewed',
      anchorStatus: 'new',
      signalCount: 0,
      ...overrides,
    });

    const config = createFullstackTemplate('shop');
    const matcher = new ZoneMatcher(config);

    // 1. 安全的 1 文件小改 -> 直达聚焦审阅台
    const smallSafe = [makeFile({})];
    expect(
      resolveRecommendedEntryView({
        filesMeta: smallSafe,
        blocksState: matcher.computeBlocksState({ filesMeta: smallSafe, allowedBlockIds: ['fe-pages'] }),
      }),
    ).toBe('workbench');

    // 2. 即使只有 1 个文件，触碰受保护核心禁区 -> 必须进入蓝图总览
    const oneProtected = [
      makeFile({
        path: 'backend/payment/paymentGateway.ts',
        blockId: 'be-payment',
        domainId: 'backend',
        protection: 'protected',
        isProtectedTouch: true,
      }),
    ];
    expect(
      resolveRecommendedEntryView({
        filesMeta: oneProtected,
        blocksState: matcher.computeBlocksState({ filesMeta: oneProtected, allowedBlockIds: ['fe-pages'] }),
      }),
    ).toBe('blueprint');

    // 3. 即使只有 1 个文件，涉及共享契约变更 -> 必须进入蓝图总览
    const oneContract = [
      makeFile({
        path: 'shared/contracts/checkout.dto.ts',
        blockId: 'contract-dto',
        domainId: 'contract',
      }),
    ];
    expect(
      resolveRecommendedEntryView({
        filesMeta: oneContract,
        blocksState: matcher.computeBlocksState({ filesMeta: oneContract, allowedBlockIds: ['contract-dto'] }),
      }),
    ).toBe('blueprint');
  });

  it('按整个项目准确区分客户端单仓、服务端单仓与全栈同仓，单端仓不误生成假前后端分栏', () => {
    // 1. Android 客户端项目（含 api/repository/auth 目录）应整体归为 client，绝不出现 backend 域
    const androidPaths = [
      'app/src/main/AndroidManifest.xml',
      'app/build.gradle.kts',
      'app/src/main/res/layout/activity_order.xml',
      'app/src/main/java/com/yzt/app/order/OrderActivity.kt',
      'app/src/main/java/com/yzt/app/api/OrderApi.kt',
      'app/src/main/java/com/yzt/app/auth/TokenStore.kt',
      'app/src/test/java/com/yzt/app/OrderTest.kt',
    ];
    expect(detectProjectProfile(androidPaths)).toEqual({
      role: 'client',
      stackLabel: 'Android 客户端',
    });
    const androidZones = inferZoneConfigFromPaths('yzt-android', androidPaths);
    expect(androidZones.projectRole).toBe('client');
    expect(androidZones.domains.some((d) => d.id === 'backend')).toBe(false);
    expect(androidZones.boundaryRules).toHaveLength(0);
    const androidMatcher = new ZoneMatcher(androidZones);
    expect(androidMatcher.matchFile('app/src/main/java/com/yzt/app/api/OrderApi.kt').block?.domainId).toBe(
      'client-logic',
    );

    // 2. 微信小程序 & 鸿蒙 ArkTS 均识别为客户端项目
    expect(
      detectProjectProfile(['project.config.json', 'app.json', 'pages/home/index.wxml', 'services/api.js']),
    ).toEqual({
      role: 'client',
      stackLabel: '微信小程序',
    });
    expect(
      detectProjectProfile(['oh-package.json5', 'entry/src/main/ets/pages/Index.ets']),
    ).toEqual({
      role: 'client',
      stackLabel: '鸿蒙 ArkTS 客户端',
    });

    // 3. Go / Java 服务端项目整体归为 server，不出现假的前端域
    const goServerPaths = [
      'go.mod',
      'cmd/server/main.go',
      'internal/routes/order_handler.go',
      'internal/services/order_service.go',
      'internal/payment/settle.go',
      'internal/db/order_repo.go',
    ];
    expect(detectProjectProfile(goServerPaths)).toEqual({
      role: 'server',
      stackLabel: 'Go 服务端',
    });
    const goZones = inferZoneConfigFromPaths('order-srv', goServerPaths);
    expect(goZones.projectRole).toBe('server');
    expect(goZones.domains.some((d) => d.id === 'frontend')).toBe(false);
    const goMatcher = new ZoneMatcher(goZones);
    expect(goMatcher.matchFile('internal/payment/settle.go').block?.protection).toBe('protected');
    expect(goMatcher.matchFile('internal/routes/order_handler.go').block?.domainId).toBe('server-api');
  });

  it('超大 Android 多模块仓库：本次改动文件所在模块 100% 优先保留不掉出未归属，且有效抽查分级准确', () => {
    const repoPaths: string[] = ['app/src/main/AndroidManifest.xml', 'app/build.gradle.kts'];
    // 构造 32 个大型未改动模块
    for (let i = 1; i <= 32; i += 1) {
      for (let j = 1; j <= 5; j += 1) {
        repoPaths.push(`module_legacy_${i}/src/main/java/com/yzt/m${i}/File${j}.kt`);
      }
    }
    // 本次实际改动落在文件数很少的第 33 个模块与 res 目录
    const changedPaths = [
      'module_video_shop/src/main/java/com/yzt/video/ShortVideoPlayerView.kt',
      'app/src/main/res/drawable/app_bg_video_product_card.xml',
    ];
    repoPaths.push(...changedPaths);

    const cfg = inferZoneConfigFromPaths('yzt-android', repoPaths, undefined, changedPaths);
    const matcher = new ZoneMatcher(cfg);
    for (const p of changedPaths) {
      expect(matcher.matchFile(p).block).not.toBeNull();
    }
    expect(matcher.matchFile('app/src/main/res/drawable/app_bg_video_product_card.xml').block?.name).toBe(
      'app / res',
    );

    // 有效抽查优先级：drawable 背景 XML -> low_risk_asset；核心播放器 View Kotlin -> must_review
    const baseMeta: FileDiffMeta = {
      fileKey: 't::x',
      targetId: 't',
      path: '',
      status: 'modified',
      additions: 22,
      deletions: 6,
      blockId: 'b',
      domainId: 'client-ui',
      matchedBlockIds: ['b'],
      isUnmapped: false,
      protection: 'normal',
      isPreExisting: false,
      isOutOfScope: false,
      isProtectedTouch: false,
      isBinary: false,
      isLockfile: false,
      isGenerated: false,
      isSkipped: false,
      contentFingerprint: 'fp',
      decisionStatus: 'unreviewed',
      anchorStatus: 'new',
      signalCount: 0,
    };
    expect(
      classifyFileReviewTriage({
        ...baseMeta,
        path: 'app/src/main/res/drawable/app_bg_video_product_card.xml',
        additions: 6,
        deletions: 0,
      }).tier,
    ).toBe('low_risk_asset');
    expect(
      classifyFileReviewTriage({
        ...baseMeta,
        path: 'common_ui/src/main/java/com/yzt/ShortVideoPlayerView.kt',
      }).tier,
    ).toBe('must_review');
  });
});
