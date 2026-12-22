/**
 * 静态分析核心执行器（运行于独立 Analysis Worker 线程，带内容哈希 AST 缓存）
 * 统一完成：
 * 1. TS/JS AST 解析 + 内容哈希复用缓存
 * 2. 显式 OpenAPI JSON 契约解析
 * 3. 三类证据影响面计算（源码依赖 / 显式契约 / 推测性路由）
 * 4. 证据化静态风险规则扫描（架构红线 / 契约破坏 / 测试完整性 / 静默吞错 / 异步泄漏 / 硬编码密钥）
 * 5. 诚实覆盖率统计（已解析数 / 未支持语言扩展名）
 */
import path from 'node:path';
import type {
  AnalysisStatus,
  FileDiffMeta,
  ImpactGraphPayload,
  ReviewFinding,
  ZoneConfigV1,
} from '@core/domain/types';
import { analyzeImpactGraph } from '@core/impact/impactAnalyzer';
import { runStaticRiskScanner } from '@core/scanner/staticRiskScanner';
import {
  isLikelyOpenApiFile,
  parseOpenApiJson,
  type OpenApiParseResult,
} from '@adapters/parsers/openApiParser';
import {
  isTsJsSupportedFile,
  parseTsJsSource,
  type TsFileAstResult,
} from '@adapters/parsers/tsAstParser';

export interface StaticAnalysisJobInput {
  targetId: string;
  zoneConfig: ZoneConfigV1;
  filesMeta: FileDiffMeta[];
  allRepoPaths: string[];
  /** 全仓库采样的可读 TS/JS 文件（已做体积与数量预算保护） */
  repoTextFiles: Array<{ path: string; content: string; contentHash?: string }>;
  /** 变更文件的修改前/后精确快照文本 */
  changedFilePairs: Array<{
    path: string;
    oldContent: string | null;
    newContent: string | null;
    oldHash?: string;
    newHash?: string;
  }>;
  repoScanTruncated: boolean;
}

export interface StaticAnalysisJobOutput {
  impactGraph: ImpactGraphPayload;
  impactedBlockIds: string[];
  dependencyViolationCountByBlock: Record<string, number>;
  findings: ReviewFinding[];
  successfullyParsedFiles: string[];
  coverage: {
    astDependencyStatus: AnalysisStatus;
    parsedAstFiles: number;
    unsupportedLanguageFiles: number;
    unsupportedExtensions: string[];
    explicitContractFiles: number;
    notes: string[];
  };
}

/** 带容量上限的内容哈希 AST 缓存，避免大仓库切轮次重复解析未变文件 */
export class AstResultCache {
  private readonly cache = new Map<string, TsFileAstResult>();
  private readonly maxEntries: number;

  constructor(maxEntries = 1500) {
    this.maxEntries = maxEntries;
  }

  getOrParse(params: {
    filePath: string;
    content: string;
    contentHash?: string;
    repoFileSet: Set<string>;
    repoDigest: string;
  }): TsFileAstResult {
    const cacheKey = params.contentHash
      ? `${params.filePath}::${params.contentHash}::${params.repoDigest}`
      : null;

    if (cacheKey && this.cache.has(cacheKey)) {
      const hit = this.cache.get(cacheKey)!;
      // LRU 续期
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, hit);
      return hit;
    }

    const parsed = parseTsJsSource({
      filePath: params.filePath,
      content: params.content,
      repoFileSet: params.repoFileSet,
    });

    if (cacheKey) {
      if (this.cache.size >= this.maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey) this.cache.delete(oldestKey);
      }
      this.cache.set(cacheKey, parsed);
    }

    return parsed;
  }
}

export function executeStaticAnalysisJob(
  input: StaticAnalysisJobInput,
  astCache: AstResultCache,
): StaticAnalysisJobOutput {
  const repoFileSet = new Set(input.allRepoPaths.map((p) => p.replace(/\\/g, '/')));
  // 用文件路径数量与首尾路径快速生成解析环境签名（目录结构变化时避免旧 import 解析结果错用）
  const repoDigest = `${input.allRepoPaths.length}:${input.allRepoPaths[0] ?? ''}:${input.allRepoPaths[input.allRepoPaths.length - 1] ?? ''}`;

  const repoAstIndex = new Map<string, TsFileAstResult>();
  const changedOldAst = new Map<string, TsFileAstResult>();
  const changedNewAst = new Map<string, TsFileAstResult>();
  const openApiOld = new Map<string, OpenApiParseResult>();
  const openApiNew = new Map<string, OpenApiParseResult>();

  // 1. 解析全仓库索引中的 TS/JS 文件
  for (const file of input.repoTextFiles) {
    if (!isTsJsSupportedFile(file.path)) continue;
    const ast = astCache.getOrParse({
      filePath: file.path,
      content: file.content,
      contentHash: file.contentHash,
      repoFileSet,
      repoDigest,
    });
    repoAstIndex.set(file.path, ast);
  }

  // 2. 精确解析变更文件的修改前与修改后快照（并覆盖进 repoAstIndex 保证使用快照态）
  const successfullyParsedFiles = new Set<string>();
  const unsupportedExts = new Set<string>();
  let parsedAstFiles = 0;
  let unsupportedLanguageFiles = 0;
  let explicitContractFiles = 0;

  for (const pair of input.changedFilePairs) {
    if (isLikelyOpenApiFile(pair.path)) {
      const oldSpec = pair.oldContent ? parseOpenApiJson(pair.path, pair.oldContent) : undefined;
      const newSpec = pair.newContent ? parseOpenApiJson(pair.path, pair.newContent) : undefined;
      if (oldSpec?.isOpenApi) openApiOld.set(pair.path, oldSpec);
      if (newSpec?.isOpenApi) openApiNew.set(pair.path, newSpec);
      if (oldSpec?.isOpenApi || newSpec?.isOpenApi) {
        explicitContractFiles += 1;
        successfullyParsedFiles.add(pair.path);
      }
      continue;
    }

    if (!isTsJsSupportedFile(pair.path)) {
      const ext = path.extname(pair.path).toLowerCase() || '(no-ext)';
      // 忽略纯文档/锁文件/配置文件不计为“未支持编程语言”，但记录在覆盖边界
      if (!['.md', '.txt', '.json', '.yaml', '.yml', '.css', '.scss', '.html', '.svg', '.png'].includes(ext)) {
        unsupportedLanguageFiles += 1;
        unsupportedExts.add(ext);
      }
      continue;
    }

    if (pair.oldContent !== null) {
      const oldParsed = astCache.getOrParse({
        filePath: pair.path,
        content: pair.oldContent,
        contentHash: pair.oldHash,
        repoFileSet,
        repoDigest,
      });
      changedOldAst.set(pair.path, oldParsed);
    }

    if (pair.newContent !== null) {
      const newParsed = astCache.getOrParse({
        filePath: pair.path,
        content: pair.newContent,
        contentHash: pair.newHash,
        repoFileSet,
        repoDigest,
      });
      changedNewAst.set(pair.path, newParsed);
      repoAstIndex.set(pair.path, newParsed);

      if (!newParsed.parseError) {
        parsedAstFiles += 1;
        successfullyParsedFiles.add(pair.path);
      }
    } else if (pair.oldContent !== null) {
      // 文件被删除，移除出当前索引
      repoAstIndex.delete(pair.path);
      parsedAstFiles += 1;
      successfullyParsedFiles.add(pair.path);
    }
  }

  // 统计变更中涉及共享契约域的文件数
  for (const meta of input.filesMeta) {
    if (meta.domainId === 'contract' && isTsJsSupportedFile(meta.path)) {
      explicitContractFiles += 1;
    }
  }

  // 3. 运行三类证据影响面分析
  const impactRes = analyzeImpactGraph({
    zoneConfig: input.zoneConfig,
    filesMeta: input.filesMeta,
    repoAstIndex,
    changedOldAst,
    changedNewAst,
    openApiOld,
    openApiNew,
  });

  // 4. 运行证据化静态风险规则引擎
  const findings = runStaticRiskScanner({
    targetId: input.targetId,
    filesMeta: input.filesMeta,
    changedOldAst,
    changedNewAst,
    violationEdges: impactRes.violationEdges,
    contractChanges: impactRes.impactGraph.contractChanges,
  });

  // 5. 计算诚实 AST 覆盖状态
  let astDependencyStatus: AnalysisStatus = 'complete';
  const notes: string[] = [];

  if (parsedAstFiles === 0 && unsupportedLanguageFiles > 0) {
    astDependencyStatus = 'unsupported';
    notes.push(
      `本轮变更全部为暂未支持 AST 解析的语言（${Array.from(unsupportedExts).join(', ')}），静态依赖与代码级规则未运行。`,
    );
  } else if (unsupportedLanguageFiles > 0 || input.repoScanTruncated || impactRes.impactGraph.truncated) {
    astDependencyStatus = 'partial';
    if (unsupportedLanguageFiles > 0) {
      notes.push(
        `已完成 ${parsedAstFiles} 个 TS/JS 变更文件的 AST 解析；另有 ${unsupportedLanguageFiles} 个非 TS/JS 源码文件（${Array.from(unsupportedExts).join(', ')}）暂未支持 AST 解析。`,
      );
    }
    if (input.repoScanTruncated) {
      notes.push('仓库源码文件数超过单次 AST 索引采样上限（400 文件），远端间接调用方可能存在未覆盖项。');
    }
    if (impactRes.impactGraph.truncated) {
      notes.push('影响图谱节点达到 120 上限已截断，请按小块或跨端筛选查看。');
    }
  } else {
    notes.push(
      `已完成 ${parsedAstFiles} 个 TS/JS 变更文件的前后 AST 对比与三类证据影响面分析（显式契约文件 ${explicitContractFiles} 个）。`,
    );
  }

  return {
    impactGraph: impactRes.impactGraph,
    impactedBlockIds: Array.from(impactRes.impactedBlockIds),
    dependencyViolationCountByBlock: impactRes.dependencyViolationCountByBlock,
    findings,
    successfullyParsedFiles: Array.from(successfullyParsedFiles),
    coverage: {
      astDependencyStatus,
      parsedAstFiles,
      unsupportedLanguageFiles,
      unsupportedExtensions: Array.from(unsupportedExts),
      explicitContractFiles,
      notes,
    },
  };
}
