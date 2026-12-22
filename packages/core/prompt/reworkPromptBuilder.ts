/**
 * 结构化返工 Prompt 构造器
 * 聚合越界小块、受保护核心禁区触碰、人工文件批注与返工事项，
 * 并严格隔离不可信路径/文本，生成可直接丢回编码 AI 的定点修复指令。
 */
import type {
  AIAssumptionItem,
  BlockState,
  FileDiffMeta,
  ReviewFinding,
  ReviewSession,
  ReworkItem,
  ZoneDomain,
} from '../domain/types';

export interface ReworkPromptResult {
  markdown: string;
  itemCount: number;
}

const REASON_LABELS: Record<ReworkItem['reasonCategory'], string> = {
  out_of_scope: '范围越界',
  protected_zone: '受保护禁区违规',
  logic_issue: '实现逻辑问题',
  requirement_gap: '需求偏离/缺失',
  other: '审阅返工项',
};

/** 防止用户输入或文件名破坏 Markdown 代码围栏边界 */
function sanitizeInline(text: string): string {
  return text.replace(/`/g, "'").replace(/\r?\n/g, ' ').trim();
}

export function buildStructuredReworkPrompt(params: {
  session: ReviewSession;
  roundNumber: number;
  domains: ZoneDomain[];
  blocksState: BlockState[];
  filesMeta: FileDiffMeta[];
  reworkItems: ReworkItem[];
  findings?: ReviewFinding[];
  rejectedAssumptions?: AIAssumptionItem[];
}): ReworkPromptResult {
  const {
    session,
    roundNumber,
    domains,
    blocksState,
    filesMeta,
    reworkItems,
    findings = [],
    rejectedAssumptions = [],
  } = params;

  const domainMap = new Map(domains.map((d) => [d.id, d]));
  const blockMap = new Map(blocksState.map((b) => [b.blockId, b]));

  const reworkFiles = filesMeta.filter((f) => f.decisionStatus === 'rework_requested');
  const openReworkItems = reworkItems.filter((item) => item.status !== 'resolved');
  const allowedNames = session.taskScope.allowedBlockIds
    .map((id) => {
      const blk = blockMap.get(id);
      if (!blk) return id;
      const dom = domainMap.get(blk.domainId);
      return `[${dom?.shortLabel ?? blk.domainId}] ${blk.blockName}`;
    });

  const lines: string[] = [];
  lines.push(`# 代码审查返工指令（任务：${sanitizeInline(session.title)} · 第 ${roundNumber} 轮）`);
  lines.push('');
  lines.push('请严格按以下人工审查意见进行**最小必要定点修复**，修复完成后不要顺手重构无关文件：');
  lines.push('');

  if (session.taskScope.requirementSummary.trim()) {
    lines.push('## 一、原始需求基线');
    lines.push('```text');
    lines.push(session.taskScope.requirementSummary.trim());
    lines.push('```');
    lines.push('');
  }

  if (allowedNames.length > 0) {
    lines.push('## 二、允许修改的区片边界（严禁越界）');
    lines.push(`- 仅允许改动以下小块：${allowedNames.join('、')}`);
    lines.push('- 任何未在白名单内的小块修改，如无明确授权请还原。');
    lines.push('');
  }

  lines.push('## 三、待修复事项清单');
  let itemCount = 0;

  if (openReworkItems.length > 0) {
    openReworkItems.forEach((item) => {
      itemCount += 1;
      const blk = item.blockId ? blockMap.get(item.blockId) : undefined;
      const dom = blk ? domainMap.get(blk.domainId) : undefined;
      const scopeTag = blk ? `[${dom?.shortLabel ?? blk.domainId} / ${blk.blockName}]` : '[全局/未归类]';
      const loc = item.filePath
        ? `\`${sanitizeInline(item.filePath)}${item.lineRange ? `:${sanitizeInline(item.lineRange)}` : ''}\``
        : '（整块范围）';
      lines.push(
        `${itemCount}. **${REASON_LABELS[item.reasonCategory]}** ${scopeTag} ${loc}`,
      );
      lines.push(`   - 修复要求：${sanitizeInline(item.instruction)}`);
    });
  }

  // 合并标记为 rework_requested / still_present 的精确风险切片 Finding（带精确行号）
  const reworkFindings = findings.filter(
    (f) => f.lifecycleStatus === 'rework_requested' || f.lifecycleStatus === 'still_present',
  );
  for (const fnd of reworkFindings) {
    itemCount += 1;
    const blk = fnd.blockId ? blockMap.get(fnd.blockId) : undefined;
    const dom = blk ? domainMap.get(blk.domainId) : undefined;
    const tag = blk ? `[${dom?.shortLabel ?? blk.domainId} / ${blk.blockName}]` : '[全局]';
    const loc = fnd.filePath
      ? `\`${sanitizeInline(fnd.filePath)}${fnd.lineNumber ? `:${fnd.lineNumber}` : ''}\``
      : '';
    lines.push(`${itemCount}. **风险切片返工 (${sanitizeInline(fnd.ruleId)})** ${tag} ${loc}`);
    lines.push(`   - 问题事实：${sanitizeInline(fnd.observableFact)}`);
    lines.push(
      `   - 修复要求：${sanitizeInline(fnd.humanNote || fnd.riskExplanation)}`,
    );
  }

  // 合并被人工驳回的 AI 隐式假设
  for (const asmp of rejectedAssumptions) {
    itemCount += 1;
    const filesHint = asmp.relatedFiles.length > 0 ? `\`${sanitizeInline(asmp.relatedFiles.join(', '))}\`` : '';
    lines.push(`${itemCount}. **驳回隐式假设** ${filesHint}`);
    lines.push(`   - 不成立的假设：${sanitizeInline(asmp.assumption)}`);
    lines.push(`   - 修复要求：${sanitizeInline(asmp.riskIfWrong)}`);
  }

  // 合并尚未在 reworkItems 中显式列出的“要求返工”文件批注
  const coveredPaths = new Set(openReworkItems.map((i) => i.filePath).filter(Boolean));
  for (const file of reworkFiles) {
    if (coveredPaths.has(file.path)) continue;
    itemCount += 1;
    const blk = file.blockId ? blockMap.get(file.blockId) : undefined;
    const dom = blk ? domainMap.get(blk.domainId) : undefined;
    const tag = blk ? `[${dom?.shortLabel ?? blk.domainId} / ${blk.blockName}]` : '[未归类]';
    const flags: string[] = [];
    if (file.isProtectedTouch) flags.push('受保护禁区');
    if (file.isOutOfScope) flags.push('范围越界');
    const flagSuffix = flags.length > 0 ? `（${flags.join(' / ')}）` : '';

    lines.push(`${itemCount}. **文件返工${flagSuffix}** ${tag} \`${sanitizeInline(file.path)}\``);
    lines.push(
      `   - 修复要求：${sanitizeInline(file.decisionNote || '请核查并回退/修正此文件改动')}`,
    );
  }

  if (itemCount === 0) {
    lines.push('- 当前暂无标记为「要求返工」的事项。请在蓝图总览或聚焦审阅台中标记需要修复的区片或文件。');
  }

  lines.push('');
  lines.push('## 四、修复完成后的自检要求');
  lines.push('- 请保持最小改动范围，避免修改本清单之外的其他小块。');
  lines.push('- 修复后请逐项说明上述编号条目的改动位置及验证结果，我将执行下一轮增量复审。');

  return {
    markdown: lines.join('\n'),
    itemCount,
  };
}
