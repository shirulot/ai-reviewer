/**
 * 两级区片匹配与正交状态计算引擎
 * - 明确 Glob 冲突判定优先级（排除规则 > 保护等级高 > 路径更具体 > 定义顺序）
 * - 生成正交 BlockState（不以单一互斥枚举掩盖复合风险）
 * - 实现智能入口路由规则（小安全改动直达聚焦审阅台，否则进入蓝图总览）
 */
import picomatch from 'picomatch';
import type {
  AnalysisStatus,
  BlockState,
  FileDiffMeta,
  ProtectionLevel,
  ZoneBlock,
  ZoneConfigV1,
} from '../domain/types';

export interface FileZoneMatchResult {
  block: ZoneBlock | null;
  matchedBlockIds: string[];
}

const PROTECTION_WEIGHT: Record<ProtectionLevel, number> = {
  protected: 3,
  sensitive: 2,
  normal: 1,
};

interface CompiledBlock {
  block: ZoneBlock;
  includeMatchers: Array<(path: string) => boolean>;
  excludeMatchers: Array<(path: string) => boolean>;
  specificityScore: number;
  index: number;
}

/** 计算 Glob 规则的特异性分值（非通配目录段越多越具体） */
function computeSpecificity(globs: string[]): number {
  let maxScore = 0;
  for (const glob of globs) {
    const clean = glob.replace(/^\.\//, '');
    const literalSegments = clean
      .split('/')
      .filter((seg) => seg && !seg.includes('*') && !seg.includes('?')).length;
    const wildcardPenalty = (clean.match(/\*/g) || []).length;
    maxScore = Math.max(maxScore, literalSegments * 10 - wildcardPenalty);
  }
  return maxScore;
}

export class ZoneMatcher {
  private readonly compiledBlocks: CompiledBlock[];
  public readonly config: ZoneConfigV1;

  constructor(config: ZoneConfigV1) {
    this.config = config;
    this.compiledBlocks = config.blocks.map((block, index) => ({
      block,
      includeMatchers: block.includeGlobs.map((g) => picomatch(g, { dot: true })),
      excludeMatchers: (block.excludeGlobs ?? []).map((g) => picomatch(g, { dot: true })),
      specificityScore: computeSpecificity(block.includeGlobs),
      index,
    }));
  }

  /** 将仓库相对路径映射到最优先的小块，同时返回所有命中候选以暴露规则重叠 */
  matchFile(relativePath: string): FileZoneMatchResult {
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
    const candidates: CompiledBlock[] = [];

    for (const item of this.compiledBlocks) {
      const excluded = item.excludeMatchers.some((fn) => fn(normalized));
      if (excluded) continue;
      const included = item.includeMatchers.some((fn) => fn(normalized));
      if (included) {
        candidates.push(item);
      }
    }

    if (candidates.length === 0) {
      return { block: null, matchedBlockIds: [] };
    }

    candidates.sort((a, b) => {
      const protDiff = PROTECTION_WEIGHT[b.block.protection] - PROTECTION_WEIGHT[a.block.protection];
      if (protDiff !== 0) return protDiff;
      const specDiff = b.specificityScore - a.specificityScore;
      if (specDiff !== 0) return specDiff;
      return a.index - b.index;
    });

    return {
      block: candidates[0].block,
      matchedBlockIds: candidates.map((c) => c.block.id),
    };
  }

  /** 批量汇总全部小块的正交运行状态（支持融入 Phase 2 影响波及与依赖违规计数） */
  computeBlocksState(params: {
    filesMeta: FileDiffMeta[];
    allowedBlockIds: string[];
    analysisStatusByBlock?: Record<string, AnalysisStatus>;
    impactedBlockIds?: Set<string>;
    dependencyViolationCountByBlock?: Record<string, number>;
  }): BlockState[] {
    const {
      filesMeta,
      allowedBlockIds,
      analysisStatusByBlock,
      impactedBlockIds,
      dependencyViolationCountByBlock,
    } = params;
    const hasWhitelist = allowedBlockIds.length > 0;
    const allowedSet = new Set(allowedBlockIds);

    const filesByBlock = new Map<string, FileDiffMeta[]>();
    for (const file of filesMeta) {
      if (!file.blockId) continue;
      const list = filesByBlock.get(file.blockId) ?? [];
      list.push(file);
      filesByBlock.set(file.blockId, list);
    }

    return this.config.blocks.map((block) => {
      const blockFiles = filesByBlock.get(block.id) ?? [];
      const changedFiles = blockFiles.length;
      const additions = blockFiles.reduce((sum, f) => sum + f.additions, 0);
      const deletions = blockFiles.reduce((sum, f) => sum + f.deletions, 0);
      const scopeViolationCount = blockFiles.filter((f) => f.isOutOfScope).length;
      const protectedTouchCount = blockFiles.filter((f) => f.isProtectedTouch).length;
      const dependencyViolationCount = dependencyViolationCountByBlock?.[block.id] ?? 0;
      const unreviewedFileCount = blockFiles.filter((f) => f.decisionStatus === 'unreviewed').length;
      const reworkFileCount = blockFiles.filter((f) => f.decisionStatus === 'rework_requested').length;
      const preExistingFileCount = blockFiles.filter((f) => f.isPreExisting).length;
      const riskCount = blockFiles.reduce((sum, f) => sum + f.signalCount, 0) + dependencyViolationCount;

      let scope: BlockState['scope'] = 'unconfigured';
      if (hasWhitelist) {
        scope = allowedSet.has(block.id) ? 'allowed' : 'out_of_scope';
      }

      const hasSkipped = blockFiles.some((f) => f.isSkipped);
      const analysisStatus: AnalysisStatus =
        analysisStatusByBlock?.[block.id] ?? (hasSkipped ? 'partial' : 'complete');

      return {
        blockId: block.id,
        blockName: block.name,
        domainId: block.domainId,
        change: changedFiles > 0 ? 'modified' : 'unchanged',
        scope,
        impacted: Boolean(impactedBlockIds?.has(block.id)),
        protection: block.protection,
        violations: {
          scopeViolationCount,
          dependencyViolationCount,
          protectedTouchCount,
        },
        analysisStatus,
        changedFiles,
        additions,
        deletions,
        unreviewedFileCount,
        reworkFileCount,
        preExistingFileCount,
        riskCount,
      };
    });
  }
}

/**
 * 智能默认入口路由判定（ADR-001）
 * 仅当改动极小且零越界/零保护区触碰/零契约风险时才直达聚焦审阅台，避免漏看大局。
 */
export function resolveRecommendedEntryView(params: {
  filesMeta: FileDiffMeta[];
  blocksState: BlockState[];
}): 'blueprint' | 'workbench' {
  const { filesMeta, blocksState } = params;
  if (filesMeta.length === 0) return 'blueprint';

  const totalEffectiveLines = filesMeta.reduce((sum, f) => sum + f.additions + f.deletions, 0);
  const hasProtectedTouch = filesMeta.some((f) => f.isProtectedTouch);
  const hasOutOfScope = filesMeta.some((f) => f.isOutOfScope);
  const hasContractChange = filesMeta.some((f) => f.domainId === 'contract');
  const hasHighViolation = blocksState.some(
    (b) => b.violations.protectedTouchCount > 0 || b.violations.scopeViolationCount > 0,
  );

  const isSmallSafeFix =
    filesMeta.length <= 3 &&
    totalEffectiveLines <= 200 &&
    !hasProtectedTouch &&
    !hasOutOfScope &&
    !hasContractChange &&
    !hasHighViolation;

  return isSmallSafeFix ? 'workbench' : 'blueprint';
}
