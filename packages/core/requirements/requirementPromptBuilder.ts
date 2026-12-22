/**
 * 需求文档 CLI 整理、中途变更增量同步、规范 Markdown 留档渲染与审查上下文注入构造器
 * 核心目标：
 * 1. 让本机 CLI 把杂乱的 PRD/聊天记录/多文档整理成可版本化、可验收的结构化需求档案；
 * 2. 中途需求变更时，要求 CLI 保留既有条目 ID、逐项标出新增/修改/废弃对照表；
 * 3. 自动将最新留档需求和中途变更摘要注入代码审查 Prompt，形成「需求 -> 变更 -> 审代码」闭环。
 */
import type {
  RequirementDoc,
  RequirementRevision,
  StructuredRequirementSpec,
  ZoneConfigV1,
} from '../domain/types';

export const REQUIREMENT_ORGANIZE_SYSTEM_PROMPT = `你是一名资深产品架构师与技术负责人，擅长将杂乱的需求文档、群聊纪要、零散补充整理为**清晰、结构化、可直接驱动研发与代码验收的需求规格档案**。

严格要求：
1. 你当前运行在只读规划模式，**严禁修改或新建任何仓库代码文件**，仅返回单个合法 JSON 对象。
2. 所有需求条目必须分配稳定连续的编号（如 REQ-01、REQ-02、REQ-03...），拆分粒度以“独立可验证的功能点或业务规则”为单位，避免笼统空话。
3. 每条需求都必须提炼明确的验收标准（acceptanceCriteria）与容易遗漏的边界条件（edgeCases）。
4. 对文档里模糊、冲突、没说清的地方，务必提取到 openQuestions，不要替产品经理瞎编。
5. 根据提供的项目区片清单（blocks），为每条需求映射可能涉及的 affectedBlockIds，并汇总 recommendedBlockIds（仅允许填写清单里真实存在的 blockId）。
6. 全部使用中文表达，只输出符合 StructuredRequirementSpec (schemaVersion: "1.0") 的单个 JSON，不要输出任何额外解释文本。`;

export const REQUIREMENT_CHANGE_SYNC_SYSTEM_PROMPT = `你是一名资深需求变更管控负责人，擅长在研发中途发生需求变更时，**把新的变更说明精准合并进既有需求档案，生成带完整变更轨迹的新版本（vN -> vN+1）**。

严格要求：
1. 你当前运行在只读模式，**严禁修改或新建任何仓库代码文件**，仅返回单个合法 JSON 对象。
2. **严格保留未变更条目的原 ID（如 REQ-01）与原意**，将它们的 status 设为 "active" 且清空旧的 changeNote。
3. 对本次变更中：
   - **被修改的条目**：保留原 ID，更新其描述/验收标准/边界条件，status 设为 "modified"，填写简明 changeNote；
   - **新增的条目**：顺延分配新的递增 ID（绝不复用已有 ID），status 设为 "added"，填写 changeNote；
   - **被取消/废弃的条目**：保留该条目记录以便留档溯源，status 设为 "removed"，在 changeNote 说明为何废弃。
4. 必须在 changeEntries 中逐条列出本次变更的所有新增/修改/废弃对照（beforeSummary -> afterSummary + impactNote），并在 changeSummary 用 1-2 句话概括本次变更的核心影响。
5. 同时同步更新 summary、constraints、nonGoals、openQuestions、recommendedBlockIds 和 organizedMarkdown。
6. 全部使用中文表达，只输出单个合法 JSON 对象，不要输出任何额外解释文本。`;

const SPEC_JSON_CONTRACT_HINT = `{
  "schemaVersion": "1.0",
  "title": "简明扼要的需求档案标题（不超过 40 字）",
  "summary": "2-4 句核心目标总结：解决什么问题、面向谁、核心交付是什么",
  "background": "可选：业务背景或上下文说明",
  "items": [
    {
      "id": "REQ-01",
      "title": "功能点或业务规则标题",
      "priority": "p0|p1|p2",
      "description": "清晰、无歧义的详细规则描述",
      "acceptanceCriteria": ["可验证的验收标准1", "验收标准2"],
      "edgeCases": ["空态/异常/并发/兼容等边界条件"],
      "affectedBlockIds": ["从提供区片清单中挑选的真实 blockId"],
      "status": "active|added|modified|removed",
      "changeNote": "仅当本次新增/修改/废弃时填写变更说明"
    }
  ],
  "constraints": ["性能、权限、兼容、多端一致等硬约束"],
  "nonGoals": ["本次明确不做的事项，防止 AI 扩范围乱改"],
  "openQuestions": ["原文中模糊或待确认的问题"],
  "recommendedBlockIds": ["建议允许改动的所有真实 blockId"],
  "changeSummary": "本版本变更概述（初版写初版整理留档，变更版写本次改了什么）",
  "changeEntries": [
    {
      "itemId": "REQ-02",
      "title": "条目名称",
      "changeType": "added|modified|removed",
      "beforeSummary": "改前口径（新增可省略）",
      "afterSummary": "改后口径（废弃可省略）",
      "impactNote": "对代码实现/接口/测试的影响说明"
    }
  ],
  "organizedMarkdown": "整理后的完整规范 Markdown 需求文档（包含标题、目标、需求条目、约束与验收标准）"
}`;

function formatZoneContext(zoneConfig: ZoneConfigV1, repoName: string): string {
  const stackLabel =
    zoneConfig.projectStackLabel ??
    (zoneConfig.projectRole === 'server'
      ? '服务端 / 后端'
      : zoneConfig.projectRole === 'fullstack'
        ? '全栈同仓'
        : '客户端 / 前端');

  const blocksText =
    zoneConfig.blocks
      .map(
        (b) =>
          `- ${b.id}: ${b.name} [domain=${b.domainId}, protection=${b.protection}] (${b.includeGlobs.slice(0, 3).join(', ')})`,
      )
      .join('\n') || '(暂未配置区片)';

  return [
    `项目仓库：${repoName}`,
    `项目技术栈：${stackLabel}`,
    '项目两级区片清单（affectedBlockIds / recommendedBlockIds 只能从以下 ID 选择）：',
    blocksText,
  ].join('\n');
}

/** 构造初版需求投喂整理 Prompt */
export function buildInitialOrganizePrompt(params: {
  repoName: string;
  zoneConfig: ZoneConfigV1;
  titleHint?: string;
  combinedRawInput: string;
}): { systemPrompt: string; userPrompt: string } {
  const userPrompt = [
    '## 一、项目上下文与区片清单',
    formatZoneContext(params.zoneConfig, params.repoName),
    params.titleHint?.trim() ? `\n用户建议标题：${params.titleHint.trim()}` : '',
    '',
    '## 二、输出 JSON 协议（仅输出 JSON，无前后多余文字）',
    SPEC_JSON_CONTRACT_HINT,
    '',
    '## 三、用户投喂的原始需求材料（请整理、去重、结构化，所有条目初始 status 设为 "active"，changeEntries 留空数组 []）',
    '<RAW_REQUIREMENT_MATERIALS>',
    params.combinedRawInput.trim(),
    '</RAW_REQUIREMENT_MATERIALS>',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    systemPrompt: REQUIREMENT_ORGANIZE_SYSTEM_PROMPT,
    userPrompt,
  };
}

/** 构造中途需求变更增量同步 Prompt */
export function buildRequirementChangeSyncPrompt(params: {
  repoName: string;
  zoneConfig: ZoneConfigV1;
  previousRevision: RequirementRevision;
  changeReason: string;
  combinedChangeInput: string;
}): { systemPrompt: string; userPrompt: string } {
  // 去掉冗长的 organizedMarkdown 避免重复占用上下文，保留全部结构化字段给 CLI 精准比对
  const prevSpecCompact: Omit<StructuredRequirementSpec, 'organizedMarkdown'> = {
    schemaVersion: params.previousRevision.spec.schemaVersion,
    title: params.previousRevision.spec.title,
    summary: params.previousRevision.spec.summary,
    background: params.previousRevision.spec.background,
    items: params.previousRevision.spec.items,
    constraints: params.previousRevision.spec.constraints,
    nonGoals: params.previousRevision.spec.nonGoals,
    openQuestions: params.previousRevision.spec.openQuestions,
    recommendedBlockIds: params.previousRevision.spec.recommendedBlockIds,
    changeSummary: params.previousRevision.spec.changeSummary,
    changeEntries: params.previousRevision.spec.changeEntries,
  };

  const nextVersion = params.previousRevision.version + 1;
  const userPrompt = [
    '## 一、项目上下文与区片清单',
    formatZoneContext(params.zoneConfig, params.repoName),
    '',
    `## 二、当前留档的上一版本需求（v${params.previousRevision.version} → 将演进为 v${nextVersion}）`,
    '```json',
    JSON.stringify(prevSpecCompact, null, 2),
    '```',
    '',
    '## 三、输出 JSON 协议（必须保留既有条目 ID，并准确填写 status 与 changeEntries）',
    SPEC_JSON_CONTRACT_HINT,
    '',
    `## 四、本次中途需求变更说明（变更缘由：${params.changeReason.trim() || '中途需求调整'}）`,
    '<REQUIREMENT_CHANGE_INPUT>',
    params.combinedChangeInput.trim(),
    '</REQUIREMENT_CHANGE_INPUT>',
  ].join('\n');

  return {
    systemPrompt: REQUIREMENT_CHANGE_SYNC_SYSTEM_PROMPT,
    userPrompt,
  };
}

const PRIORITY_LABEL: Record<string, string> = {
  p0: 'P0 核心必做',
  p1: 'P1 常规',
  p2: 'P2 增强',
};

const STATUS_BADGE: Record<string, string> = {
  active: '',
  added: ' [新增]',
  modified: ' [已变更]',
  removed: ' [已废弃]',
};

/** 确定性渲染规范留档 Markdown（含完整结构化内容与历史变更日志，落盘即人类 & AI 可读） */
export function renderRequirementArchiveMarkdown(params: {
  doc: Pick<RequirementDoc, 'title' | 'slug' | 'repoArchiveRelPath'>;
  revision: RequirementRevision;
  allRevisions?: RequirementRevision[];
}): string {
  const { doc, revision, allRevisions = [revision] } = params;
  const spec = revision.spec;
  const lines: string[] = [];

  lines.push(`# ${spec.title || doc.title}`);
  lines.push('');
  lines.push(`> **需求留档版本**：\`v${revision.version}\` · **更新时间**：${revision.createdAt} · **整理引擎**：${revision.cliToolLabel}`);
  if (revision.changeReason) {
    lines.push(`> **本版说明**：${revision.changeReason}`);
  }
  lines.push('');

  lines.push('## 一、目标与概述');
  lines.push(spec.summary);
  if (spec.background) {
    lines.push('');
    lines.push(`**背景上下文**：${spec.background}`);
  }
  lines.push('');

  if (revision.version > 1 && (spec.changeSummary || spec.changeEntries.length > 0)) {
    lines.push(`## 二、v${revision.version} 中途变更摘要`);
    if (spec.changeSummary) {
      lines.push(spec.changeSummary);
      lines.push('');
    }
    for (const entry of spec.changeEntries) {
      const tag =
        entry.changeType === 'added' ? '新增' : entry.changeType === 'modified' ? '变更' : '废弃';
      lines.push(`- **[${tag}] ${entry.itemId} ${entry.title}**`);
      if (entry.beforeSummary) lines.push(`  - 改前：${entry.beforeSummary}`);
      if (entry.afterSummary) lines.push(`  - 改后：${entry.afterSummary}`);
      lines.push(`  - 影响：${entry.impactNote}`);
    }
    lines.push('');
  }

  lines.push('## 三、需求条目与验收标准');
  for (const item of spec.items) {
    const statusTag = STATUS_BADGE[item.status] ?? '';
    const prio = PRIORITY_LABEL[item.priority] ?? item.priority;
    lines.push(`### ${item.id} ${item.title}${statusTag}（${prio}）`);
    if (item.changeNote) {
      lines.push(`> 变更说明：${item.changeNote}`);
    }
    lines.push(item.description);
    if (item.affectedBlockIds.length > 0) {
      lines.push(`- **涉及模块**：${item.affectedBlockIds.map((b) => `\`${b}\``).join('、')}`);
    }
    if (item.acceptanceCriteria.length > 0) {
      lines.push('- **验收标准**：');
      for (const ac of item.acceptanceCriteria) {
        lines.push(`  - [ ] ${ac}`);
      }
    }
    if (item.edgeCases.length > 0) {
      lines.push('- **边界条件**：');
      for (const edge of item.edgeCases) {
        lines.push(`  - ${edge}`);
      }
    }
    lines.push('');
  }

  if (spec.constraints.length > 0) {
    lines.push('## 四、业务约束与技术红线');
    for (const c of spec.constraints) {
      lines.push(`- ${c}`);
    }
    lines.push('');
  }

  if (spec.nonGoals.length > 0) {
    lines.push('## 五、明确不在本次范围（Non-Goals）');
    for (const ng of spec.nonGoals) {
      lines.push(`- ${ng}`);
    }
    lines.push('');
  }

  if (spec.openQuestions.length > 0) {
    lines.push('## 六、待确认问题（Open Questions）');
    for (const q of spec.openQuestions) {
      lines.push(`- [ ] ${q}`);
    }
    lines.push('');
  }

  if (allRevisions.length > 0) {
    lines.push('## 七、版本留档记录（Changelog）');
    const sorted = [...allRevisions].sort((a, b) => b.version - a.version);
    for (const rev of sorted) {
      const kindLabel = rev.changeKind === 'initial' ? '初版留档' : '中途变更同步';
      const summary = rev.spec.changeSummary || rev.changeReason || kindLabel;
      lines.push(`- **v${rev.version}**（${rev.createdAt.slice(0, 19).replace('T', ' ')} · ${kindLabel} · ${rev.cliToolLabel}）：${summary}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/** 将留档需求压缩为高信号比文本，自动同步至会话 taskScope.requirementSummary 与 AI 审查 Prompt */
export function formatRequirementForReviewContext(
  doc: Pick<RequirementDoc, 'title' | 'currentVersion'>,
  revision: RequirementRevision,
): string {
  const spec = revision.spec;
  const parts: string[] = [];
  parts.push(`【留档需求】${doc.title} (v${revision.version})`);
  parts.push(`目标：${spec.summary}`);

  if (revision.version > 1 && (spec.changeSummary || spec.changeEntries.length > 0)) {
    parts.push('');
    parts.push(`⚠️【中途变更重点核查 v${revision.version}】${spec.changeSummary ?? revision.changeReason}`);
    for (const entry of spec.changeEntries.slice(0, 12)) {
      const tag =
        entry.changeType === 'added' ? '新增' : entry.changeType === 'modified' ? '变更' : '废弃';
      parts.push(
        `- [${tag}] ${entry.itemId} ${entry.title}：${entry.afterSummary ?? entry.beforeSummary ?? entry.impactNote}（影响：${entry.impactNote}）`,
      );
    }
  }

  parts.push('');
  parts.push('核心需求条目：');
  const activeItems = spec.items.filter((i) => i.status !== 'removed');
  for (const item of activeItems.slice(0, 20)) {
    const tag = item.status === 'added' ? '[新增]' : item.status === 'modified' ? '[已变更]' : '';
    const acBrief = item.acceptanceCriteria.slice(0, 2).join('；');
    parts.push(
      `- ${item.id}${tag} [${item.priority.toUpperCase()}] ${item.title}：${item.description.slice(0, 180)}${acBrief ? ` | 验收：${acBrief}` : ''}`,
    );
  }

  if (spec.constraints.length > 0) {
    parts.push(`约束：${spec.constraints.slice(0, 6).join('；')}`);
  }
  if (spec.nonGoals.length > 0) {
    parts.push(`不做范围（防越界）：${spec.nonGoals.slice(0, 6).join('；')}`);
  }

  // 控制总长度不超出 UpdateTaskScopeInputSchema 上限（8000 字符）
  const joined = parts.join('\n');
  return joined.length > 7600 ? `${joined.slice(0, 7550)}\n...(已截断，完整内容见需求档案中心)` : joined;
}
