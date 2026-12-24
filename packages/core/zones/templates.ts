/**
 * 预置区片模板、项目所属端角色识别（客户端 / 服务端 / 全栈同仓）与零配置目录智能推断
 * 核心原则：
 * 1. 先按整个项目识别角色：后端仅指真正的服务端代码，客户端/前端单仓绝不再强拆假的「后端域」。
 * 2. 只有同一仓库内明确同时存在前端与服务端目录时，才按全栈同仓分「前端 | 契约 | 服务端」。
 * 3. 单端仓按项目自身真实业务/分层模块聚合，控制卡片数量清晰不碎片化。
 */
import type {
  ProjectRole,
  ProtectionLevel,
  ZoneBlock,
  ZoneConfigV1,
  ZoneDomain,
} from '../domain/types';

export const DEFAULT_DOMAINS: ZoneDomain[] = [
  { id: 'frontend', name: '前端域', shortLabel: 'FE', accentToken: 'fe', order: 0 },
  { id: 'contract', name: '共享契约带', shortLabel: 'CONTRACT', accentToken: 'contract', order: 1 },
  { id: 'backend', name: '服务端域', shortLabel: 'SERVER', accentToken: 'be', order: 2 },
  { id: 'infra', name: '配置与测试', shortLabel: 'INFRA', accentToken: 'infra', order: 3 },
];

export const CLIENT_SINGLE_DOMAINS: ZoneDomain[] = [
  { id: 'client-ui', name: '页面与界面', shortLabel: 'UI', accentToken: 'fe', order: 0 },
  { id: 'client-logic', name: '业务与数据', shortLabel: 'BIZ', accentToken: 'contract', order: 1 },
  { id: 'infra', name: '配置与测试', shortLabel: 'INFRA', accentToken: 'infra', order: 2 },
];

export const SERVER_SINGLE_DOMAINS: ZoneDomain[] = [
  { id: 'server-api', name: '接口与路由', shortLabel: 'API', accentToken: 'contract', order: 0 },
  { id: 'server-core', name: '服务端核心与数据', shortLabel: 'SERVER', accentToken: 'be', order: 1 },
  { id: 'infra', name: '配置与测试', shortLabel: 'INFRA', accentToken: 'infra', order: 2 },
];

export interface DetectedProjectProfile {
  role: ProjectRole;
  stackLabel: string;
}

/**
 * 按整个仓库的文件特征自动判断项目角色（客户端/前端 ｜ 服务端/后端 ｜ 全栈同仓）与技术栈标签。
 */
export function detectProjectProfile(repoPaths: string[]): DetectedProjectProfile {
  const lowerPaths = repoPaths.map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase());
  const hasAny = (re: RegExp) => lowerPaths.some((p) => re.test(p));

  // 1. 先检查是否为明确的全栈同仓（同时具备独立前端根与独立服务端根）
  const hasFrontendRoot = hasAny(
    /^(frontend|web|client|portal|admin-web|apps\/web|apps\/frontend|packages\/web|mobile|iosapp|androidapp)\//,
  );
  const hasServerRoot = hasAny(
    /^(backend|server|api-server|srv|apps\/api|apps\/server|apps\/backend|packages\/server)\//,
  );
  if (hasFrontendRoot && hasServerRoot) {
    return { role: 'fullstack', stackLabel: '全栈同仓' };
  }

  // 2. 明确端侧/客户端项目特征（Android / iOS / KMP / 鸿蒙 / 小程序 / Flutter / 桌面端 / Web 前端）
  const hasAndroid =
    hasAny(/(^|\/)androidmanifest\.xml$/) ||
    (hasAny(/(^|\/)build\.gradle(\.kts)?$/) && hasAny(/(^|\/)res\/(layout|values|drawable)\//));
  const hasKmp = hasAny(/(^|\/)shared\/src\/commonmain\//) || hasAny(/(^|\/)composeapp\//);
  const hasIos =
    hasAny(/\.xcodeproj\//) ||
    hasAny(/\.xcworkspace\//) ||
    hasAny(/(^|\/)podfile$/) ||
    hasAny(/(^|\/)iosapp\//) ||
    hasAny(/\.swift$/);

  if (hasKmp) {
    return { role: 'client', stackLabel: hasIos ? 'KMP / iOS 客户端' : 'KMP 跨端客户端' };
  }
  if (hasAndroid) {
    return { role: 'client', stackLabel: 'Android 客户端' };
  }
  if (hasIos) {
    return { role: 'client', stackLabel: 'iOS 客户端' };
  }
  if (hasAny(/(^|\/)oh-package\.json5$/) || hasAny(/\.ets$/) || hasAny(/^appscope\//)) {
    return { role: 'client', stackLabel: '鸿蒙 ArkTS 客户端' };
  }
  if (
    hasAny(/\.wxml$/) ||
    hasAny(/\.wxss$/) ||
    (hasAny(/(^|\/)project\.config\.json$/) && hasAny(/(^|\/)app\.json$/))
  ) {
    return { role: 'client', stackLabel: '微信小程序' };
  }
  if (hasAny(/(^|\/)pubspec\.yaml$/) && hasAny(/\.dart$/)) {
    return { role: 'client', stackLabel: 'Flutter 客户端' };
  }
  if (
    hasAny(/^apps\/desktop\//) ||
    (hasAny(/(^|\/)renderer\//) && hasAny(/(^|\/)preload\//))
  ) {
    return { role: 'client', stackLabel: '桌面客户端' };
  }

  const hasWebClient =
    hasAny(/(^|\/)(vite|next|nuxt|vue|webpack|astro|svelte)\.config\.[a-z]+$/) ||
    hasAny(/\.(tsx|jsx|vue|svelte)$/) ||
    hasAny(/(^|\/)index\.html$/);
  if (hasWebClient && !hasServerRoot) {
    return { role: 'client', stackLabel: 'Web 前端' };
  }

  // 3. 明确服务端/后端项目特征
  if (
    hasAny(/(^|\/)pom\.xml$/) ||
    (hasAny(/(^|\/)build\.gradle(\.kts)?$/) && hasAny(/src\/main\/(java|kotlin)\//))
  ) {
    return { role: 'server', stackLabel: 'Java / Kotlin 服务端' };
  }
  if (hasAny(/(^|\/)go\.mod$/) || hasAny(/\.go$/)) {
    return { role: 'server', stackLabel: 'Go 服务端' };
  }
  if (
    hasAny(/(^|\/)(pyproject\.toml|requirements\.txt|manage\.py|poetry\.lock)$/) ||
    hasAny(/\.py$/)
  ) {
    return { role: 'server', stackLabel: 'Python 服务端' };
  }
  if (hasAny(/(^|\/)cargo\.toml$/) || hasAny(/\.rs$/)) {
    return { role: 'server', stackLabel: 'Rust 服务端' };
  }
  if (hasAny(/(^|\/)composer\.json$/) || hasAny(/\.php$/)) {
    return { role: 'server', stackLabel: 'PHP 服务端' };
  }
  if (hasAny(/\.csproj$/) || hasAny(/\.cs$/)) {
    return { role: 'server', stackLabel: '.NET 服务端' };
  }
  if (
    hasAny(/(^|\/)nest-cli\.json$/) ||
    hasAny(/(^|\/)(controllers?|routes?|prisma|migrations?|resolvers?|grpc|proto)\//)
  ) {
    return { role: 'server', stackLabel: 'Node 服务端' };
  }

  return { role: 'client', stackLabel: '客户端 / 通用代码仓' };
}

/** 预置全栈 Monorepo / 同仓前后端模板 */
export function createFullstackTemplate(projectName: string): ZoneConfigV1 {
  return {
    schemaVersion: '1.0',
    projectName,
    projectRole: 'fullstack',
    projectStackLabel: '全栈同仓',
    template: 'fullstack-monorepo',
    domains: DEFAULT_DOMAINS,
    blocks: [
      {
        id: 'fe-pages',
        name: '页面与路由',
        domainId: 'frontend',
        description: '前端页面容器、路由编排与入口视图',
        protection: 'normal',
        includeGlobs: ['frontend/pages/**', 'web/pages/**', 'src/pages/**', 'apps/web/src/pages/**'],
      },
      {
        id: 'fe-components',
        name: 'UI 组件库',
        domainId: 'frontend',
        description: '可复用界面组件与设计系统控件',
        protection: 'sensitive',
        includeGlobs: ['frontend/components/**', 'web/components/**', 'src/components/**'],
      },
      {
        id: 'fe-state',
        name: '状态与 Store',
        domainId: 'frontend',
        description: '客户端状态管理、Hooks 与表单计算',
        protection: 'normal',
        includeGlobs: ['frontend/store/**', 'frontend/hooks/**', 'src/store/**', 'src/hooks/**'],
      },
      {
        id: 'fe-api',
        name: 'API 客户端',
        domainId: 'frontend',
        description: '前端请求封装、拦截器与接口适配',
        protection: 'normal',
        includeGlobs: ['frontend/api/**', 'frontend/services/**', 'src/api/**'],
      },
      {
        id: 'contract-dto',
        name: 'API 协议与 DTO',
        domainId: 'contract',
        description: '前后端共享请求/响应契约、OpenAPI 与类型定义',
        protection: 'sensitive',
        includeGlobs: ['shared/**', 'contracts/**', 'packages/shared/**', 'openapi/**'],
      },
      {
        id: 'be-routes',
        name: '路由与控制器',
        domainId: 'backend',
        description: 'HTTP 入口、参数校验与响应序列化',
        protection: 'normal',
        includeGlobs: ['backend/routes/**', 'backend/controllers/**', 'server/routes/**'],
      },
      {
        id: 'be-auth',
        name: '鉴权与中间件',
        domainId: 'backend',
        description: '身份认证、RBAC 权限校验与安全中间件',
        protection: 'protected',
        includeGlobs: ['backend/auth/**', 'backend/middleware/**', 'server/auth/**'],
      },
      {
        id: 'be-domain',
        name: '核心业务服务',
        domainId: 'backend',
        description: '常规业务域服务与用例编排',
        protection: 'normal',
        includeGlobs: ['backend/services/**', 'backend/modules/**', 'server/services/**'],
      },
      {
        id: 'be-payment',
        name: '支付与账务核心',
        domainId: 'backend',
        description: '高危核心禁区：支付结算、退款与资金流水',
        protection: 'protected',
        includeGlobs: ['backend/payment/**', 'backend/billing/**', 'server/payment/**'],
      },
      {
        id: 'be-data',
        name: '数据层与 Schema',
        domainId: 'backend',
        description: 'ORM 模型、Repository 与数据库迁移脚本',
        protection: 'sensitive',
        includeGlobs: ['backend/db/**', 'backend/migrations/**', 'prisma/**', 'server/db/**'],
      },
      {
        id: 'infra-tests',
        name: '测试套件',
        domainId: 'infra',
        description: '单元测试、集成测试与契约测试',
        protection: 'sensitive',
        includeGlobs: ['tests/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*'],
      },
      {
        id: 'infra-build',
        name: '构建配置与依赖',
        domainId: 'infra',
        description: '工程配置、脚本与包依赖清单',
        protection: 'sensitive',
        includeGlobs: ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'tsconfig*.json', 'vite.config.*', '.github/**'],
      },
    ],
    boundaryRules: [
      {
        id: 'no-fe-to-be-direct',
        from: 'frontend:*',
        to: 'backend:*',
        effect: 'deny',
        reason: '前端小块禁止直接导入服务端内部实现，必须经由共享契约与 API 客户端通信',
      },
      {
        id: 'protect-payment',
        from: '*',
        to: 'be-payment',
        effect: 'deny',
        reason: '支付核心为受保护禁区，非授权任务不得直接修改或耦合',
      },
    ],
  };
}

/** 预置移动端 / KMP 客户端分层模板（绝不误标服务端） */
export function createMobileKmpTemplate(projectName: string): ZoneConfigV1 {
  return {
    schemaVersion: '1.0',
    projectName,
    projectRole: 'client',
    projectStackLabel: '移动端 / KMP 客户端',
    template: 'mobile-kmp',
    domains: CLIENT_SINGLE_DOMAINS,
    blocks: [
      {
        id: 'ui-screens',
        name: '页面与视图 (Compose/SwiftUI)',
        domainId: 'client-ui',
        protection: 'normal',
        includeGlobs: ['**/ui/**', '**/presentation/**', '**/screens/**', '**/pages/**', 'iosApp/**'],
      },
      {
        id: 'shared-domain',
        name: '核心业务与状态',
        domainId: 'client-logic',
        protection: 'sensitive',
        includeGlobs: ['shared/src/commonMain/**', '**/domain/**', '**/viewmodel/**', '**/store/**'],
      },
      {
        id: 'data-repo',
        name: '客户端网络与本地存储',
        domainId: 'client-logic',
        protection: 'sensitive',
        includeGlobs: ['**/data/**', '**/network/**', '**/repository/**', '**/api/**'],
      },
      {
        id: 'infra-gradle-tests',
        name: '构建配置与测试',
        domainId: 'infra',
        protection: 'sensitive',
        includeGlobs: ['**/*Test.kt', '**/*.gradle*', 'gradle/**', '**/tests/**'],
      },
    ],
    boundaryRules: [],
  };
}

/** 计算适合模块分组的稳定目录前缀（避免过深 Java 包名或碎片二级目录） */
function extractModulePrefix(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length <= 1) return filePath;

  // Android / Java / Kotlin / KMP 标准包结构：提取到 src/main/java/<org>/<app>/<module> 或 module 根
  const srcMainIdx = parts.findIndex(
    (p, idx) =>
      p === 'src' &&
      (parts[idx + 1] === 'main' || parts[idx + 1] === 'commonMain' || parts[idx + 1] === 'androidMain' || parts[idx + 1] === 'iosMain'),
  );
  if (srcMainIdx >= 0) {
    // 若在多模块目录（如 feature-order/src/main/...），优先直接按模块根分组
    if (srcMainIdx >= 1 && parts[0] !== 'app') {
      return parts.slice(0, srcMainIdx).join('/');
    }
    // 单 app 模块下，定位到 res 或 java/kotlin 包内第一层业务目录
    const langIdx = srcMainIdx + 2;
    const langDir = parts[langIdx];
    if (langDir === 'res') {
      return parts.slice(0, langIdx + 1).join('/');
    }
    if (langDir === 'ets' && parts.length > langIdx + 2) {
      return parts.slice(0, langIdx + 2).join('/');
    }
    if ((langDir === 'java' || langDir === 'kotlin') && parts.length > langIdx + 4) {
      // 跳过 com/company/app 三段包前缀，取业务模块目录
      return parts.slice(0, langIdx + 5).join('/');
    }
    return parts.slice(0, Math.min(parts.length - 1, srcMainIdx + 2)).join('/');
  }

  // 通用 src / packages / apps / pages / features 目录按前两段分组
  const topDir = parts[0];
  const secondDir = parts[1];
  if (
    parts.length > 2 &&
    ['src', 'packages', 'apps', 'pages', 'features', 'modules', 'components', 'frontend', 'backend', 'server', 'web', 'client', 'internal', 'pkg', 'cmd'].includes(
      topDir.toLowerCase(),
    )
  ) {
    // 针对 apps/desktop/renderer/src/features/xxx 这类结构压缩到 features/xxx 或前 3 段
    if (topDir === 'apps' && parts.length >= 4 && parts[2] === 'renderer' && parts[4] === 'features' && parts[5]) {
      return parts.slice(0, 6).join('/');
    }
    return `${topDir}/${secondDir}`;
  }

  return topDir;
}

function isTestPath(lower: string): boolean {
  return (
    lower.includes('/__tests__/') ||
    lower.includes('/test/') ||
    lower.includes('/tests/') ||
    lower.includes('/androidtest/') ||
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    /\.(test|spec)\.[a-z0-9]+$/i.test(lower) ||
    /test\.(kt|java|swift|go)$/i.test(lower)
  );
}

/**
 * 零配置冷启动：先识别项目整体角色（客户端 / 服务端 / 全栈同仓），再按对应角色生成清晰区片。
 * - 支持 forcedRole 供用户一键切换角色
 * - 支持 priorityPaths 保证本次有改动文件所在的模块 100% 优先保留，绝不因截断上限掉进「未归属」
 */
export function inferZoneConfigFromPaths(
  projectName: string,
  repoPaths: string[],
  forcedRole?: ProjectRole,
  priorityPaths?: string[],
  forcedStackLabel?: string,
): ZoneConfigV1 {
  const normalized = repoPaths.map((p) => p.replace(/\\/g, '/').replace(/^\.\//, ''));
  const prioritySet = new Set(
    (priorityPaths ?? []).map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '')),
  );
  // 确保 priorityPaths 即使来自历史 Commit 或新文件也参与分组
  const allPaths = Array.from(new Set([...normalized, ...prioritySet]));
  const detected = detectProjectProfile(allPaths);
  const role: ProjectRole = forcedRole ?? detected.role;
  const stackLabel = forcedStackLabel?.trim()
    ? forcedStackLabel.trim()
    : forcedRole && forcedRole !== detected.role
      ? forcedRole === 'client'
        ? '客户端 / 前端项目'
        : forcedRole === 'server'
          ? '服务端 / 后端项目'
          : '全栈同仓'
      : detected.stackLabel;

  const groups = new Map<
    string,
    {
      domainId: string;
      name: string;
      protection: ProtectionLevel;
      globs: Set<string>;
      fileCount: number;
      hasPriorityChange: boolean;
    }
  >();

  const registerGroup = (
    id: string,
    domainId: string,
    name: string,
    protection: ProtectionLevel,
    glob: string,
    isPriority: boolean,
  ) => {
    const existing = groups.get(id);
    if (existing) {
      existing.globs.add(glob);
      existing.fileCount += 1;
      if (isPriority) existing.hasPriorityChange = true;
      return;
    }
    groups.set(id, {
      domainId,
      name,
      protection,
      globs: new Set([glob]),
      fileCount: 1,
      hasPriorityChange: isPriority,
    });
  };

  for (const filePath of allPaths) {
    const isPriority = prioritySet.has(filePath);
    const lower = filePath.toLowerCase();
    const parts = filePath.split('/');
    const topDir = parts.length > 1 ? parts[0] : '';

    // 1. 测试套件统一归入配置与测试域
    if (isTestPath(lower)) {
      registerGroup('infra-tests', 'infra', '测试套件', 'sensitive', 'tests/**', isPriority);
      registerGroup('infra-tests', 'infra', '测试套件', 'sensitive', '**/__tests__/**', isPriority);
      registerGroup('infra-tests', 'infra', '测试套件', 'sensitive', '**/*.test.*', isPriority);
      registerGroup('infra-tests', 'infra', '测试套件', 'sensitive', '**/*.spec.*', isPriority);
      registerGroup('infra-tests', 'infra', '测试套件', 'sensitive', '**/*Test.*', isPriority);
      continue;
    }

    // 2. 根目录配置文件、CI、构建脚本、文档
    const isGradleScript = lower.endsWith('.gradle') || lower.endsWith('.gradle.kts');
    if (
      parts.length === 1 ||
      topDir === '.github' ||
      topDir === 'scripts' ||
      topDir === 'docs' ||
      topDir === 'gradle' ||
      topDir === 'build' ||
      isGradleScript
    ) {
      if (topDir === 'docs') {
        registerGroup('infra-docs', 'infra', '文档与方案', 'normal', 'docs/**', isPriority);
      } else if (isGradleScript) {
        // 关键修复：模块内部的 app/build.gradle 等只匹配构建脚本本身，绝不能展开成 app/** 吞并业务模块！
        registerGroup('infra-build', 'infra', '构建配置与依赖', 'sensitive', '**/*.gradle', isPriority);
        registerGroup('infra-build', 'infra', '构建配置与依赖', 'sensitive', '**/*.gradle.kts', isPriority);
      } else {
        const glob = parts.length === 1 ? filePath : `${topDir}/**`;
        registerGroup('infra-build', 'infra', '构建配置与依赖', 'sensitive', glob, isPriority);
      }
      continue;
    }

    // === 模式 A：全栈同仓（真·前后端共存） ===
    if (role === 'fullstack') {
      if (/(^|\/)(shared|contracts?|schema|schemas|openapi|proto|protos|dto|types)(\/|$)/i.test(lower)) {
        const prefix = extractModulePrefix(filePath);
        registerGroup(`contract-${slugify(prefix)}`, 'contract', `契约 · ${formatBlockTitle(prefix)}`, 'sensitive', `${prefix}/**`, isPriority);
        continue;
      }

      if (
        /(^|\/)(backend|server|api-server|services?|controllers?|routes?|db|database|prisma|migrations?|payment|billing|auth)(\/|$)/i.test(lower) &&
        !/(^|\/)(frontend|web|renderer|client|ui|components|pages|mobile)(\/|$)/i.test(lower)
      ) {
        const prefix = extractModulePrefix(filePath);
        const isProtected = /(payment|billing|auth|security|migration|prisma)/i.test(prefix);
        const isSensitive = /(db|database|storage)/i.test(prefix);
        const protection: ProtectionLevel = isProtected ? 'protected' : isSensitive ? 'sensitive' : 'normal';
        registerGroup(`be-${slugify(prefix)}`, 'backend', formatBlockTitle(prefix), protection, `${prefix}/**`, isPriority);
        continue;
      }

      const prefix = extractModulePrefix(filePath);
      const isSensitive = /(components|design-system|store|api)/i.test(prefix);
      registerGroup(`fe-${slugify(prefix)}`, 'frontend', formatBlockTitle(prefix), isSensitive ? 'sensitive' : 'normal', `${prefix}/**`, isPriority);
      continue;
    }

    // === 模式 B：纯服务端 / 后端项目 ===
    if (role === 'server') {
      const prefix = extractModulePrefix(filePath);
      const isApiLayer = /(^|\/)(routes?|controllers?|handlers?|endpoints?|grpc|graphql|openapi|proto|dto|api)(\/|$)/i.test(lower);
      const isProtected = /(payment|billing|auth|security|permission|rbac|migration|prisma)/i.test(lower);
      const isSensitive = /(db|database|repository|dao|storage|schema|cache|queue|mq)/i.test(lower);
      const domainId = isApiLayer ? 'server-api' : 'server-core';
      const protection: ProtectionLevel = isProtected ? 'protected' : isSensitive ? 'sensitive' : 'normal';
      registerGroup(
        `srv-${slugify(prefix)}`,
        domainId,
        formatBlockTitle(prefix),
        protection,
        `${prefix}/**`,
        isPriority,
      );
      continue;
    }

    // === 模式 C：纯客户端 / 前端项目（Android / iOS / KMP / 鸿蒙 / 小程序 / Web / 桌面端） ===
    const prefix = extractModulePrefix(filePath);
    const isClientLogic =
      /(^|\/)(api|network|http|net|data|repository|repo|db|storage|cache|store|state|viewmodel|domain|usecase|service|services|core|adapters|utils|sdk|bridge|worker|main|preload)(\/|$)/i.test(
        lower,
      ) && !/(^|\/)(pages?|views?|screens?|components?|ui|layout|res|styles?|design-system)(\/|$)/i.test(lower);
    const isProtected = /(payment|pay|billing|auth|login|security|crypto|keychain)/i.test(lower);
    const isSensitive = /(api|network|store|state|storage|bridge|preload|design-system|components)/i.test(prefix);
    const domainId = isClientLogic ? 'client-logic' : 'client-ui';
    const protection: ProtectionLevel = isProtected ? 'protected' : isSensitive ? 'sensitive' : 'normal';
    registerGroup(
      `cli-${slugify(prefix)}`,
      domainId,
      formatBlockTitle(prefix),
      protection,
      `${prefix}/**`,
      isPriority,
    );
  }

  // 有本次改动文件的模块 100% 优先保留，再按文件数保留常见模块，彻底避免改动文件掉进「未归属」
  const blocks: ZoneBlock[] = Array.from(groups.entries())
    .sort((a, b) => {
      if (a[1].hasPriorityChange !== b[1].hasPriorityChange) {
        return a[1].hasPriorityChange ? -1 : 1;
      }
      return b[1].fileCount - a[1].fileCount;
    })
    .slice(0, 28)
    .map(([id, item]) => ({
      id,
      name: item.name,
      domainId: item.domainId,
      protection: item.protection,
      includeGlobs: Array.from(item.globs),
    }));

  if (blocks.length === 0) {
    return createFullstackTemplate(projectName);
  }

  const domains =
    role === 'fullstack'
      ? DEFAULT_DOMAINS
      : role === 'server'
        ? SERVER_SINGLE_DOMAINS
        : CLIENT_SINGLE_DOMAINS;

  const boundaryRules =
    role === 'fullstack'
      ? [
          {
            id: 'default-fe-be-boundary',
            from: 'frontend:*',
            to: 'backend:*',
            effect: 'deny' as const,
            reason: '前端域默认不应直接耦合服务端内部实现',
          },
        ]
      : [];

  return {
    schemaVersion: '1.0',
    projectName,
    projectRole: role,
    projectStackLabel: stackLabel,
    template: role === 'fullstack' ? 'inferred' : role === 'server' ? 'server-single' : 'client-single',
    domains,
    blocks,
    boundaryRules,
  };
}

const ALLOWED_INFRA_BUILD_DIR_GLOBS = new Set([
  '.github/**',
  'scripts/**',
  'gradle/**',
  'build/**',
]);

// 自愈修复历史上因 `.gradle` 误展开 `${topDir}/**` 导致 `infra-build` 吞并整个业务模块（如 app/**、common_ui/**）的旧区片配置。
// 仅移除不属于根配置目录的宽泛 `<module>/**` 通配，并补回精确的 Gradle 脚本通配规则。
export function repairCorruptedInfraBuildGlobs(config: ZoneConfigV1): {
  config: ZoneConfigV1;
  repaired: boolean;
} {
  let repaired = false;
  const nextBlocks = config.blocks.map((block) => {
    if (block.id !== 'infra-build') return block;

    const cleaned: string[] = [];
    let removedWildcardModuleDir = false;

    for (const glob of block.includeGlobs) {
      const normalized = glob.replace(/\\/g, '/').trim();
      const isTopLevelDirWildcard =
        /^[^/*?{}[\]]+\/\*\*$/.test(normalized) && !ALLOWED_INFRA_BUILD_DIR_GLOBS.has(normalized);
      if (isTopLevelDirWildcard) {
        removedWildcardModuleDir = true;
        continue;
      }
      cleaned.push(glob);
    }

    if (!removedWildcardModuleDir) return block;

    repaired = true;
    const globSet = new Set(cleaned);
    globSet.add('**/*.gradle');
    globSet.add('**/*.gradle.kts');
    return {
      ...block,
      includeGlobs: Array.from(globSet),
    };
  });

  if (!repaired) {
    return { config, repaired: false };
  }
  return {
    config: {
      ...config,
      blocks: nextBlocks,
    },
    repaired: true,
  };
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'block'
  );
}

function formatBlockTitle(prefix: string): string {
  const segments = prefix.split('/').filter(Boolean);
  if (segments.length <= 1) return prefix;
  // 去掉 src/main/java 等标准样板路径段，保留模块名与业务目录名（例如 app/src/main/res -> app / res）
  const meaningful = segments.filter(
    (s) => !['src', 'main', 'java', 'kotlin', 'ets', 'commonmain', 'androidmain', 'iosmain'].includes(s.toLowerCase()),
  );
  if (meaningful.length === 0) return segments[segments.length - 1];
  if (meaningful.length === 1) return meaningful[0];
  return `${meaningful[0]} / ${meaningful[meaningful.length - 1]}`;
}
