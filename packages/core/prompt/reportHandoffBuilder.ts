/**
 * 审查简报一键转交 Prompt 构造器与懒人代审结果解析器（零 Electron 依赖）
 * 当用户不想逐条翻看审查报告并手工入修改池时，支持按勾选分块一键生成：
 * 1. 复制/导出给任意外部 AI（Cursor / Codex / Antigravity / Claude 等）的完整交接指令包；
 * 2. 直接派发给本机 CLI 在工作区落地修复的定向执行 Prompt；
 * 3. 只读转交另一个本机 CLI 的「懒人代审」浓缩拍板 Prompt 与容错 JSON 解析。
 */
import type {
  LocalCliToolId,
  ReportHandoffMode,
  ReportHandoffSections,
  ReportHandoffTriageResult,
  ReviewOverviewPayload,
} from '../domain/types';

function cleanInline(text: string): string {
  return text.replace(/`/g, "'").replace(/\r?\n/g, ' ').trim();
}

export function buildReportHandoffMarkdown(params: {
  overview: ReviewOverviewPayload;
  mode: ReportHandoffMode;
  sections: ReportHandoffSections;
  extraInstruction?: string;
}): { markdown: string; includedCount: number } {
  const { overview, mode, sections, extraInstruction } = params;
  const freshReport =
    overview.semanticReport &&
    overview.semanticReport.staleStatus === 'fresh' &&
    overview.semanticReport.roundId === overview.activeRound.id
      ? overview.semanticReport
      : overview.semanticReport;

  const payload = freshReport?.payload ?? null;
  const stackLabel =
    overview.session.policySnapshot.config.projectStackLabel ??
    (overview.session.policySnapshot.config.projectRole === 'server'
      ? '服务端 / 后端'
      : overview.session.policySnapshot.config.projectRole === 'fullstack'
        ? '全栈同仓'
        : '客户端 / 前端');

  const lines: string[] = [];
  let includedCount = 0;

  if (mode === 'cli_triage') {
    lines.push(`# 审查简报「懒人代审」浓缩任务（仓库：${cleanInline(overview.repository.name)}）`);
    lines.push('');
    lines.push(
      '你是一名替我把关的高级架构师。我暂时不想逐条通读下方完整审查简报，请你以**只读方式**通读报告（**严禁修改任何仓库代码**），替我迅速浓缩出“到底能不能放行、真正需要我亲自拍板的 1~2 件事、以及其余可放心交给 AI 自动修的问题”。',
    );
  } else if (mode === 'cli_fix') {
    lines.push(`# 代码审查报告一键修复任务（仓库：${cleanInline(overview.repository.name)}）`);
    lines.push('');
    lines.push(
      '你正在接手一份由代码审查工作台转交的审查报告。请根据下方勾选的问题清单，直接在当前仓库中完成**最小必要修复**；如某项属于待拍板决策，优先选择更稳妥、无破坏性兼容风险的备选方案落地。',
    );
  } else {
    lines.push(`# 代码审查报告转交说明（仓库：${cleanInline(overview.repository.name)}）`);
    lines.push('');
    lines.push(
      '以下是由本地代码审查工作台整理出的审查简报，请帮我分析并处理勾选的待解决项（给出明确修复方案或直接按要求修改对应代码，避免顺手重构无关文件）：',
    );
  }

  lines.push('');
  lines.push('## 基本上下文');
  lines.push(`- **仓库与技术栈**：${cleanInline(overview.repository.name)}（${cleanInline(stackLabel)}）`);
  lines.push(`- **审查范围**：${cleanInline(overview.fromSnapshotLabel)} → ${cleanInline(overview.toSnapshotLabel)}（共 ${overview.stats.totalFiles} 个文件，+${overview.stats.totalAdditions} / -${overview.stats.totalDeletions}）`);
  if (payload?.provenance.providerLabel) {
    lines.push(`- **原简报来源**：${cleanInline(payload.provenance.providerLabel)}`);
  }
  if (payload?.summaryNote) {
    lines.push(`- **原简报结论**：${cleanInline(payload.summaryNote)}`);
  }
  if (overview.session.taskScope.requirementSummary.trim()) {
    lines.push('');
    lines.push('### 当前锚定需求基准');
    lines.push('```text');
    lines.push(overview.session.taskScope.requirementSummary.trim().slice(0, 3500));
    lines.push('```');
  }
  lines.push('');

  // 1. 行为与流程摘要
  if (sections.includeBehavior && payload && (payload.behaviorChanges?.length ?? 0) > 0) {
    lines.push('## 一、本次行为与流程变化摘要');
    for (const beh of payload.behaviorChanges ?? []) {
      includedCount += 1;
      lines.push(`- **[${beh.impactLevel.toUpperCase()}] ${cleanInline(beh.title)}**`);
      lines.push(`  - 改前：${cleanInline(beh.beforeBehavior)}`);
      lines.push(`  - 改后：${cleanInline(beh.afterBehavior)}`);
      if (beh.relatedFiles.length > 0) {
        lines.push(`  - 相关文件：${beh.relatedFiles.map((f) => `\`${cleanInline(f)}\``).join('、')}`);
      }
    }
    lines.push('');
  }

  // 2. 实证硬伤与架构红线
  const activeFindings = overview.findings.filter(
    (f) =>
      f.lifecycleStatus !== 'resolved' &&
      f.lifecycleStatus !== 'dismissed' &&
      f.lifecycleStatus !== 'risk_accepted' &&
      f.category !== 'skipped_analysis',
  );
  if (sections.includeFindings && activeFindings.length > 0) {
    lines.push(`## 二、实证硬伤与架构红线（共 ${activeFindings.length} 项 · 优先处理）`);
    activeFindings.forEach((f, idx) => {
      includedCount += 1;
      const loc = f.filePath
        ? `\`${cleanInline(f.filePath)}${f.lineNumber ? `:L${f.lineNumber}` : ''}\``
        : '（全局）';
      lines.push(`${idx + 1}. **[${f.severity.toUpperCase()}] ${cleanInline(f.title)}** ${loc}`);
      lines.push(`   - 代码事实：${cleanInline(f.observableFact)}`);
      lines.push(`   - 风险与修复建议：${cleanInline(f.humanNote || f.riskExplanation)}`);
    });
    lines.push('');
  }

  // 3. 需求外顺手夹带
  const scopeCreep = payload?.scopeCreep ?? [];
  if (sections.includeScopeCreep && scopeCreep.length > 0) {
    lines.push(`## 三、需求外“顺手夹带”改动（共 ${scopeCreep.length} 处 · 请评估并回退无关改动）`);
    scopeCreep.forEach((sc, idx) => {
      includedCount += 1;
      lines.push(`${idx + 1}. \`${cleanInline(sc.filePath)}\` — ${cleanInline(sc.reason)}`);
    });
    lines.push('');
  }

  // 4. AI 隐式决策与未确认假设（重点列出待拍板与已要求改方案的条目）
  const relevantDecisions = (payload?.decisions ?? []).filter((d) => d.decision !== 'approved');
  const relevantAssumptions = (payload?.assumptions ?? []).filter((a) => a.decision !== 'confirmed');
  if (sections.includeDecisions && (relevantDecisions.length > 0 || relevantAssumptions.length > 0)) {
    lines.push(
      `## 四、待拍板 / 需调整的 AI 隐式决策与假设（共 ${relevantDecisions.length + relevantAssumptions.length} 项）`,
    );
    relevantDecisions.forEach((dec, idx) => {
      includedCount += 1;
      const statusTag = dec.decision === 'override_requested' ? '人工要求改方案' : '待拍板';
      const loc = dec.evidenceFile
        ? `（\`${cleanInline(dec.evidenceFile)}${dec.evidenceLine ? `:L${dec.evidenceLine}` : ''}\`）`
        : '';
      lines.push(`${idx + 1}. **[${statusTag}] ${cleanInline(dec.topic)}** ${loc}`);
      lines.push(`   - AI 当前方案：${cleanInline(dec.aiChoice)}`);
      if (dec.tradeoff) lines.push(`   - 权衡与隐患：${cleanInline(dec.tradeoff)}`);
      if (dec.overrideNote) {
        lines.push(`   - **人工指定目标方案**：${cleanInline(dec.overrideNote)}`);
      } else if (dec.alternatives.length > 0) {
        lines.push(`   - 备选方案：${dec.alternatives.map(cleanInline).join('；')}`);
      }
    });

    relevantAssumptions.forEach((asmp) => {
      includedCount += 1;
      const tag = asmp.decision === 'rejected' ? '人工已驳回' : '待确认假设';
      lines.push(`- **[${tag}] ${cleanInline(asmp.assumption)}**`);
      lines.push(`  - 若不成立后果：${cleanInline(asmp.riskIfWrong)}`);
    });
    lines.push('');
  }

  // 5. 对外接缝与契约风险
  const seams = (payload?.contractSeams ?? []).filter((s) => s.breakingRisk !== 'compatible');
  const staticContracts = overview.impactGraph.contractChanges.filter(
    (c) => c.severity === 'breaking_candidate',
  );
  if (sections.includeSeams && (seams.length > 0 || staticContracts.length > 0)) {
    lines.push(`## 五、需核对的对外接缝与契约风险（共 ${seams.length + staticContracts.length} 项）`);
    for (const s of seams) {
      includedCount += 1;
      const loc = s.filePath ? `（\`${cleanInline(s.filePath)}${s.lineNumber ? `:L${s.lineNumber}` : ''}\`）` : '';
      lines.push(`- **[${s.breakingRisk}] ${cleanInline(s.name)}** ${loc}：${cleanInline(s.changeSummary)}`);
    }
    for (const cc of staticContracts) {
      includedCount += 1;
      lines.push(`- **[静态破坏候选] ${cleanInline(cc.symbolName)}**（\`${cleanInline(cc.filePath)}\`）：${cleanInline(cc.summary)}`);
    }
    lines.push('');
  }

  // 6. 遗漏或未核实的行为边界场景
  const openScenarios = (payload?.scenarioProofs ?? []).filter((s) => s.status !== 'covered');
  if (sections.includeMissingScenarios && openScenarios.length > 0) {
    lines.push(`## 六、遗漏 / 待核实的边界验收场景（共 ${openScenarios.length} 项）`);
    openScenarios.forEach((scn, idx) => {
      includedCount += 1;
      const tag = scn.status === 'missing_edge' ? '漏边界' : '待核实';
      lines.push(`${idx + 1}. **[${tag}] ${cleanInline(scn.scenario)}**`);
      if (scn.expectedOutcome) lines.push(`   - 预期表现：${cleanInline(scn.expectedOutcome)}`);
      if (scn.evidence) lines.push(`   - 当前现状：${cleanInline(scn.evidence)}`);
    });
    lines.push('');
  }

  if (extraInstruction?.trim()) {
    lines.push('## 补充要求（来自人工）');
    lines.push(extraInstruction.trim());
    lines.push('');
  }

  if (mode === 'cli_triage') {
    lines.push('## 输出格式要求（仅输出合法 JSON，勿修改仓库任何文件）');
    lines.push('请严格输出以下单个 JSON 对象（全部中文，精炼直给，不要输出 JSON 外的多余文字）：');
    lines.push('```json');
    lines.push(
      JSON.stringify(
        {
          verdict: 'ship_ready | fix_then_ship | needs_human_decision',
          oneLineSummary: '1~2 句话直接告诉我这次改动整体能不能过、核心卡点在哪',
          mustDecideByHuman: [
            {
              topic: '真正需要人类拍板的业务/产品取舍（最多 3 条；如果没有返回空数组）',
              recommendation: '你的推荐选择',
              whyHumanMatters: '为什么 AI 不能替人拍板',
            },
          ],
          autoFixableItems: ['无需问人、可以直接交给 AI 自动修复的明确缺陷或漏边界（每条一句）'],
          safeToIgnoreNote: '一句话说明报告里哪些次要项可以直接放行无需纠结',
        },
        null,
        2,
      ),
    );
    lines.push('```');
  } else if (mode === 'cli_fix') {
    lines.push('## 严格执行边界');
    lines.push('1. 仅针对上述勾选清单执行最小必要修复，禁止顺手格式化或重构无关文件。');
    lines.push('2. 严禁执行 `git commit` / `git push` / `git reset` / `git checkout` 等修改 Git 历史的命令。');
    lines.push('3. 修改完成后，用简洁中文按条目汇报修改了哪些文件及对应解决的问题。');
  }

  return {
    markdown: lines.join('\n'),
    includedCount,
  };
}

/** 容错解析懒人代审 CLI 输出（优先解析结构化 JSON，失败时优雅降级保留原文结论） */
export function parseReportHandoffTriageReply(params: {
  rawText: string;
  toolId: LocalCliToolId;
  toolDisplayName: string;
}): ReportHandoffTriageResult {
  const { rawText, toolId, toolDisplayName } = params;
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');

  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Partial<ReportHandoffTriageResult>;
      const validVerdict: ReportHandoffTriageResult['verdict'] =
        parsed.verdict === 'ship_ready' ||
        parsed.verdict === 'fix_then_ship' ||
        parsed.verdict === 'needs_human_decision'
          ? parsed.verdict
          : 'fix_then_ship';

      const mustDecide = Array.isArray(parsed.mustDecideByHuman)
        ? parsed.mustDecideByHuman
            .filter((x): x is { topic: string; recommendation: string; whyHumanMatters: string } =>
              Boolean(x && typeof x.topic === 'string'),
            )
            .slice(0, 5)
            .map((x) => ({
              topic: String(x.topic),
              recommendation: String(x.recommendation ?? ''),
              whyHumanMatters: String(x.whyHumanMatters ?? ''),
            }))
        : [];

      const autoFixable = Array.isArray(parsed.autoFixableItems)
        ? parsed.autoFixableItems.map((x) => String(x)).filter(Boolean).slice(0, 12)
        : [];

      return {
        verdict: validVerdict,
        oneLineSummary:
          typeof parsed.oneLineSummary === 'string' && parsed.oneLineSummary.trim()
            ? parsed.oneLineSummary.trim()
            : '已完成报告浓缩分析，请查看下方核心结论。',
        mustDecideByHuman: mustDecide,
        autoFixableItems: autoFixable,
        safeToIgnoreNote:
          typeof parsed.safeToIgnoreNote === 'string' && parsed.safeToIgnoreNote.trim()
            ? parsed.safeToIgnoreNote.trim()
            : undefined,
        toolId,
        toolDisplayName,
        rawReply: trimmed.slice(0, 4000),
      };
    } catch {
      // 解析失败时降级为纯文本结论
    }
  }

  return {
    verdict: 'needs_human_decision',
    oneLineSummary: trimmed.split(/\r?\n/)[0]?.slice(0, 240) || '代审 AI 已返回分析结果，请展开下方摘要查看。',
    mustDecideByHuman: [],
    autoFixableItems: [],
    toolId,
    toolDisplayName,
    rawReply: trimmed.slice(0, 4000),
  };
}
