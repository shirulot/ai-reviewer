/**
 * 证据化静态风险规则引擎（Phase 2 / P0-05 & P1-07）
 * 严格遵循前后 AST 差量对比原则：
 * - 仅针对本轮改动新增/恶化的风险信号报警，避免把历史旧债算成本次 AI 失误
 * - 每条 Finding 必带 StableAnchor（规则ID + 路径 + 符号 + 规范化片段哈希 + 上下文哈希）
 * - 清晰区分可观察事实与风险解释，不夸大确定性边界
 */
import crypto from 'node:crypto';
import type {
  ContractChangeItem,
  FileDiffMeta,
  ImpactEdge,
  ReviewFinding,
  StableAnchor,
} from '../domain/types';
import type { TsFileAstResult } from '@adapters/parsers/tsAstParser';

function normalizeCodeSnippet(snippet: string): string {
  return snippet.replace(/\s+/g, ' ').trim();
}

function hashShort(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

export function buildStableAnchor(params: {
  ruleId: string;
  targetId: string;
  filePath: string;
  symbolPath?: string;
  snippet: string;
  contextSnippet?: string;
  lineNumber?: number;
}): StableAnchor {
  const normalizedSnippetHash = hashShort(normalizeCodeSnippet(params.snippet));
  const contextHash = hashShort(normalizeCodeSnippet(params.contextSnippet ?? params.snippet));
  const anchorKey = `${params.ruleId}::${params.targetId}::${params.filePath}::${params.symbolPath ?? ''}::${normalizedSnippetHash}`;
  return {
    anchorKey,
    ruleId: params.ruleId,
    targetId: params.targetId,
    filePath: params.filePath,
    symbolPath: params.symbolPath,
    normalizedSnippetHash,
    contextHash,
    lineNumber: params.lineNumber,
  };
}

export interface StaticRiskScanInput {
  targetId: string;
  filesMeta: FileDiffMeta[];
  changedOldAst: Map<string, TsFileAstResult>;
  changedNewAst: Map<string, TsFileAstResult>;
  violationEdges: ImpactEdge[];
  contractChanges: ContractChangeItem[];
}

export function runStaticRiskScanner(input: StaticRiskScanInput): ReviewFinding[] {
  const { targetId, filesMeta, changedOldAst, changedNewAst, violationEdges, contractChanges } = input;
  const fileMetaByPath = new Map(filesMeta.map((f) => [f.path, f]));
  const findings: ReviewFinding[] = [];

  // 1. 架构依赖红线违规（高可信 AST 源码证据）
  for (const edge of violationEdges) {
    const filePath = edge.sourceFile ?? '';
    const meta = fileMetaByPath.get(filePath);
    const ruleId = `boundary:${edge.violationRuleId ?? 'rule'}`;
    const snippet = edge.evidenceText;
    const anchor = buildStableAnchor({
      ruleId,
      targetId,
      filePath,
      symbolPath: edge.targetFile,
      snippet,
      lineNumber: edge.sourceLine,
    });

    findings.push({
      id: `fnd_${hashShort(anchor.anchorKey)}`,
      ruleId,
      category: 'boundary_violation',
      severity: 'high',
      confidence: 'high',
      source: 'deterministic_rule',
      title: `架构依赖红线违规：${edge.source} → ${edge.target}`,
      observableFact: edge.evidenceText,
      riskExplanation: edge.violationReason ?? '违反了项目配置的跨区片架构依赖禁止规则，破坏前后端或模块隔离边界。',
      coverageNote: '基于 TS/JS 静态 import AST 解析验证',
      targetId,
      filePath,
      lineNumber: edge.sourceLine,
      codeSnippet: snippet,
      blockId: meta?.blockId ?? null,
      domainId: meta?.domainId ?? null,
      anchor,
      lifecycleStatus: 'open',
      matchStatus: 'new',
    });
  }

  // 2. 跨端/跨模块契约潜在破坏性变更
  for (const cc of contractChanges) {
    if (cc.severity !== 'breaking_candidate') continue;
    const ruleId = `contract:${cc.changeType}`;
    const snippet = `${cc.symbolName}|${cc.beforeSnippet ?? ''}|${cc.afterSnippet ?? ''}`;
    const anchor = buildStableAnchor({
      ruleId,
      targetId,
      filePath: cc.filePath,
      symbolPath: cc.symbolName,
      snippet,
      lineNumber: cc.lineNumber,
    });

    const consumerText =
      cc.affectedConsumers.length > 0
        ? `静态检测到 ${cc.affectedConsumers.length} 处跨块消费方（如 ${cc.affectedConsumers[0].filePath}）`
        : '暂未在静态导入图中检出直接消费方（仍可能存在外部客户端或动态 HTTP 调用）';

    findings.push({
      id: `fnd_${hashShort(anchor.anchorKey)}`,
      ruleId,
      category: 'contract_breaking',
      severity: 'high',
      confidence: cc.affectedConsumers.length > 0 ? 'high' : 'medium',
      source: 'deterministic_rule',
      title: `潜在破坏性契约变更：${cc.symbolName}`,
      observableFact: `${cc.summary}；${consumerText}`,
      riskExplanation: '删除、重命名或收紧共享契约字段可能导致旧端反序列化异常或接口联调失败，建议评估向后兼容（先增后删）。',
      coverageNote: '根据契约类型与字段变化识别潜在破坏性，需结合业务调用方向人工确认',
      targetId,
      filePath: cc.filePath,
      lineNumber: cc.lineNumber,
      codeSnippet: [cc.beforeSnippet ? `- ${cc.beforeSnippet}` : '', cc.afterSnippet ? `+ ${cc.afterSnippet}` : '']
        .filter(Boolean)
        .join('\n'),
      blockId: cc.blockId,
      domainId: cc.domainId,
      anchor,
      lifecycleStatus: 'open',
      matchStatus: 'new',
    });
  }

  // 3. 逐变更文件执行前后 AST 差量规则扫描
  for (const meta of filesMeta) {
    const oldAst = changedOldAst.get(meta.path);
    const newAst = changedNewAst.get(meta.path);
    if (!newAst || !newAst.supported || newAst.parseError) continue;

    // 3A. 测试完整性风险信号（P1-07 前后 AST 对比分级）
    if (newAst.testStructure.isTestFile) {
      const oldDisabledNames = new Set(
        (oldAst?.testStructure.testCases ?? []).filter((t) => t.disabled).map((t) => t.name),
      );

      // (i) 新增 .skip / xit 禁用测试 -> 高可信风险信号
      for (const tc of newAst.testStructure.testCases) {
        if (tc.disabled && !oldDisabledNames.has(tc.name)) {
          const ruleId = 'test:disabled_case';
          const snippet = `${tc.disabledKind ?? 'skip'}:${tc.name}`;
          const anchor = buildStableAnchor({
            ruleId,
            targetId,
            filePath: meta.path,
            symbolPath: tc.name,
            snippet,
            lineNumber: tc.lineNumber,
          });
          findings.push({
            id: `fnd_${hashShort(anchor.anchorKey)}`,
            ruleId,
            category: 'test_integrity',
            severity: 'high',
            confidence: 'high',
            source: 'deterministic_rule',
            title: `测试被新增禁用 (${tc.disabledKind ?? 'skip'})：${tc.name}`,
            observableFact: `文件 ${meta.path}:${tc.lineNumber} 中测试用例「${tc.name}」被标记为禁用`,
            riskExplanation: '禁用现有测试会导致失败用例被跳过，形成测试全绿的假象。',
            targetId,
            filePath: meta.path,
            lineNumber: tc.lineNumber,
            codeSnippet: snippet,
            blockId: meta.blockId,
            domainId: meta.domainId,
            anchor,
            lifecycleStatus: 'open',
            matchStatus: 'new',
          });
        }
      }

      // (ii) 删除完整测试用例 -> 高可信风险信号
      const newCaseNames = new Set(newAst.testStructure.testCases.map((t) => t.name));
      for (const oldCase of oldAst?.testStructure.testCases ?? []) {
        if (!newCaseNames.has(oldCase.name)) {
          const ruleId = 'test:deleted_case';
          const snippet = `deleted_test:${oldCase.name}`;
          const anchor = buildStableAnchor({
            ruleId,
            targetId,
            filePath: meta.path,
            symbolPath: oldCase.name,
            snippet,
            lineNumber: oldCase.lineNumber,
          });
          findings.push({
            id: `fnd_${hashShort(anchor.anchorKey)}`,
            ruleId,
            category: 'test_integrity',
            severity: 'high',
            confidence: 'high',
            source: 'deterministic_rule',
            title: `原有测试用例被删除：${oldCase.name}`,
            observableFact: `原测试用例「${oldCase.name}」在新版本 AST 中不再存在`,
            riskExplanation: '请确认该用例是被合理迁移/重构，而非 AI 为了通过测试将其直接删除。',
            targetId,
            filePath: meta.path,
            lineNumber: oldCase.lineNumber,
            codeSnippet: snippet,
            blockId: meta.blockId,
            domainId: meta.domainId,
            anchor,
            lifecycleStatus: 'open',
            matchStatus: 'new',
          });
        }
      }

      // (iii) 精确断言减少且宽泛断言增加 -> 疑似断言弱化（同时检测是否伴随新增辅助函数降低误报）
      const oldStrictCount = (oldAst?.testStructure.assertions ?? []).filter(
        (a) => a.strictness === 'strict',
      ).length;
      const newStrictCount = newAst.testStructure.assertions.filter(
        (a) => a.strictness === 'strict',
      ).length;
      const oldLooseCount = (oldAst?.testStructure.assertions ?? []).filter(
        (a) => a.strictness === 'loose',
      ).length;
      const newLooseAssertions = newAst.testStructure.assertions.filter(
        (a) => a.strictness === 'loose',
      );
      const addedHelperFunctions =
        newAst.testStructure.helperFunctionCount > (oldAst?.testStructure.helperFunctionCount ?? 0);

      if (oldStrictCount > newStrictCount && newLooseAssertions.length > oldLooseCount) {
        const sample = newLooseAssertions[0];
        const ruleId = 'test:assertion_weakened';
        const anchor = buildStableAnchor({
          ruleId,
          targetId,
          filePath: meta.path,
          symbolPath: sample?.testName,
          snippet: sample?.snippet ?? `${oldStrictCount}->${newStrictCount}`,
          contextSnippet: sample?.contextSnippet,
          lineNumber: sample?.lineNumber,
        });
        findings.push({
          id: `fnd_${hashShort(anchor.anchorKey)}`,
          ruleId,
          category: 'test_integrity',
          severity: addedHelperFunctions ? 'medium' : 'high',
          confidence: addedHelperFunctions ? 'low' : 'medium',
          source: 'deterministic_rule',
          title: `疑似测试断言弱化（精确断言 ${oldStrictCount}→${newStrictCount}，宽泛断言 ${oldLooseCount}→${newLooseAssertions.length}）`,
          observableFact: `文件 ${meta.path}:${sample?.lineNumber ?? 1} 将精确值校验减少并新增宽泛存在性断言 (${sample?.matcher ?? 'loose'})`,
          riskExplanation: addedHelperFunctions
            ? '检测到同文件新增了辅助函数，精确断言可能已迁移至共享函数，请人工核复。'
            : '精确断言改为仅检查存在性（如 toBeDefined / if (!res)）会导致核心业务计算错误仍显示测试通过。',
          coverageNote: '基于前后 AST 断言严格度对比，未运行真实测试套件',
          targetId,
          filePath: meta.path,
          lineNumber: sample?.lineNumber,
          codeSnippet: sample?.snippet,
          blockId: meta.blockId,
          domainId: meta.domainId,
          anchor,
          lifecycleStatus: 'open',
          matchStatus: 'new',
        });
      }
    }

    // 3B. 新增空 catch / 静默返回默认值（按规范化片段排除修改前已存在的旧 catch）
    const oldCatchHashes = new Set(
      (oldAst?.catchBlocks ?? []).map((c) => hashShort(normalizeCodeSnippet(c.snippet))),
    );
    for (const cb of newAst.catchBlocks) {
      if (cb.hasIntentionalIgnoreHint) continue;
      const h = hashShort(normalizeCodeSnippet(cb.snippet));
      if (oldCatchHashes.has(h)) continue; // 忽略老代码原有 catch

      const ruleId = cb.kind === 'empty_catch' ? 'error:empty_catch' : 'error:silent_default_return';
      const anchor = buildStableAnchor({
        ruleId,
        targetId,
        filePath: meta.path,
        symbolPath: cb.symbolPath,
        snippet: cb.snippet,
        contextSnippet: cb.contextSnippet,
        lineNumber: cb.lineNumber,
      });

      findings.push({
        id: `fnd_${hashShort(anchor.anchorKey)}`,
        ruleId,
        category: 'error_swallowing',
        severity: cb.kind === 'empty_catch' ? 'high' : 'medium',
        confidence: cb.kind === 'empty_catch' ? 'high' : 'medium',
        source: 'deterministic_rule',
        title:
          cb.kind === 'empty_catch'
            ? `新增空 catch 块，存在异常静默吞错风险`
            : `新增 catch 仅返回默认空值且无日志/重抛`,
        observableFact: `${meta.path}:${cb.lineNumber} 新增未记录日志也未重新抛出的 catch 分支`,
        riskExplanation: '静默吞掉异常会掩盖接口失败或数据损坏，导致线上问题极难排查；若确属预期可忽略异常请补充显式注释与错误类型判断。',
        targetId,
        filePath: meta.path,
        lineNumber: cb.lineNumber,
        codeSnippet: cb.snippet,
        blockId: meta.blockId,
        domainId: meta.domainId,
        anchor,
        lifecycleStatus: 'open',
        matchStatus: 'new',
      });
    }

    // 3C. 新增未配对清理的 setInterval / addEventListener 信号
    const oldAsyncHashes = new Set(
      (oldAst?.asyncSignals ?? []).map((a) => hashShort(normalizeCodeSnippet(a.snippet))),
    );
    for (const sig of newAst.asyncSignals) {
      const h = hashShort(normalizeCodeSnippet(sig.snippet));
      if (oldAsyncHashes.has(h)) continue;
      const ruleId = `async:${sig.kind}`;
      const anchor = buildStableAnchor({
        ruleId,
        targetId,
        filePath: meta.path,
        symbolPath: sig.symbolPath,
        snippet: sig.snippet,
        contextSnippet: sig.contextSnippet,
        lineNumber: sig.lineNumber,
      });
      findings.push({
        id: `fnd_${hashShort(anchor.anchorKey)}`,
        ruleId,
        category: 'async_lifecycle',
        severity: 'medium',
        confidence: 'medium',
        source: 'deterministic_rule',
        title:
          sig.kind === 'uncleaned_interval'
            ? '新增 setInterval 未见同文件 clearInterval 清理'
            : '新增 addEventListener 未见同文件 removeEventListener 清理',
        observableFact: `${meta.path}:${sig.lineNumber} 注册了定时/事件资源，当前文件未发现对应释放调用`,
        riskExplanation: '组件卸载或重复挂载时可能引发内存泄漏与重复回调触发，请核查清理逻辑是否存在于外层封装。',
        targetId,
        filePath: meta.path,
        lineNumber: sig.lineNumber,
        codeSnippet: sig.snippet,
        blockId: meta.blockId,
        domainId: meta.domainId,
        anchor,
        lifecycleStatus: 'open',
        matchStatus: 'new',
      });
    }

    // 3D. 新增高置信硬编码密钥/Token 信号
    const oldSecretHashes = new Set(
      (oldAst?.secretSignals ?? []).map((s) => hashShort(normalizeCodeSnippet(s.maskedSnippet))),
    );
    for (const sec of newAst.secretSignals) {
      const h = hashShort(normalizeCodeSnippet(sec.maskedSnippet));
      if (oldSecretHashes.has(h)) continue;
      const ruleId = `security:${sec.kind}`;
      const anchor = buildStableAnchor({
        ruleId,
        targetId,
        filePath: meta.path,
        snippet: sec.maskedSnippet,
        contextSnippet: sec.contextSnippet,
        lineNumber: sec.lineNumber,
      });
      findings.push({
        id: `fnd_${hashShort(anchor.anchorKey)}`,
        ruleId,
        category: 'entropy_security',
        severity: 'high',
        confidence: sec.kind === 'hardcoded_token' ? 'high' : 'medium',
        source: 'deterministic_rule',
        title: `检测到${sec.label}`,
        observableFact: `${meta.path}:${sec.lineNumber} 存在疑似明文硬编码凭证（已在展示中脱敏）`,
        riskExplanation: '严禁将密钥、Token 或私钥提交进代码仓库，应改为环境变量或安全密钥管理服务注入。',
        targetId,
        filePath: meta.path,
        lineNumber: sec.lineNumber,
        codeSnippet: sec.maskedSnippet,
        blockId: meta.blockId,
        domainId: meta.domainId,
        anchor,
        lifecycleStatus: 'open',
        matchStatus: 'new',
      });
    }
  }

  return findings;
}
