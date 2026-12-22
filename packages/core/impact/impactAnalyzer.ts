/**
 * 三类证据影响面分析引擎（Phase 2 / P0-04）
 * 严格区分三类影响边，绝不将推测性路由匹配冒充确定源码依赖：
 * 1. source_dependency (高置信)：TS/JS AST 静态模块导入
 * 2. explicit_contract (中高置信)：共享契约/DTO 模块或 OpenAPI 显式契约绑定
 * 3. inferred_link (低置信需人工确认)：HTTP 方法 + 规范化路由字面量推测关联
 *
 * 同时执行架构依赖红线校验（BoundaryRules）与有限深度 BFS（Ring 0 -> Ring 1 -> Ring 2，防环且有节点上限）。
 */
import type {
  BoundaryRule,
  ContractChangeItem,
  FileDiffMeta,
  ImpactEdge,
  ImpactEvidenceKind,
  ImpactGraphPayload,
  ImpactNode,
  ZoneConfigV1,
} from '../domain/types';
import { ZoneMatcher } from '../zones/zoneMatcher';
import type { OpenApiParseResult } from '@adapters/parsers/openApiParser';
import type { ParsedExportContract, TsFileAstResult } from '@adapters/parsers/tsAstParser';

const MAX_IMPACT_NODES = 120;
const MAX_RING_DEPTH = 2;

export interface ImpactAnalysisInput {
  zoneConfig: ZoneConfigV1;
  filesMeta: FileDiffMeta[];
  /** 仓库内可解析文件的当前态 AST 索引 */
  repoAstIndex: Map<string, TsFileAstResult>;
  /** 本次变更文件修改前（fromSnapshot）的 AST */
  changedOldAst: Map<string, TsFileAstResult>;
  /** 本次变更文件修改后（toSnapshot）的 AST */
  changedNewAst: Map<string, TsFileAstResult>;
  /** 显式 OpenAPI 契约解析前后对比 */
  openApiOld?: Map<string, OpenApiParseResult>;
  openApiNew?: Map<string, OpenApiParseResult>;
}

export interface ImpactAnalysisOutput {
  impactGraph: ImpactGraphPayload;
  impactedBlockIds: Set<string>;
  dependencyViolationCountByBlock: Record<string, number>;
  violationEdges: ImpactEdge[];
}

/** 校验 from -> to 是否命中某条架构依赖红线（支持 blockId 精确匹配或 "domain:*" 通配） */
function matchBoundaryRule(
  rules: BoundaryRule[],
  fromBlockId: string | null,
  fromDomainId: string | null,
  toBlockId: string | null,
  toDomainId: string | null,
): BoundaryRule | null {
  const matchesEndpoint = (pattern: string, blockId: string | null, domainId: string | null): boolean => {
    if (pattern === '*') return true;
    if (pattern.endsWith(':*')) {
      const dom = pattern.slice(0, -2);
      return domainId === dom;
    }
    return blockId === pattern;
  };

  for (const rule of rules) {
    if (
      matchesEndpoint(rule.from, fromBlockId, fromDomainId) &&
      matchesEndpoint(rule.to, toBlockId, toDomainId)
    ) {
      // 同一小块内部引用不触发跨块红线
      if (fromBlockId && toBlockId && fromBlockId === toBlockId) continue;
      return rule;
    }
  }
  return null;
}

/** 对比单个文件的导出契约（interface / type / function）前后变化 */
function diffExportContracts(params: {
  filePath: string;
  blockId: string | null;
  domainId: string | null;
  oldExports: ParsedExportContract[];
  newExports: ParsedExportContract[];
  consumers: Array<{ filePath: string; blockId: string | null; domainId: string | null; lineNumber?: number }>;
}): ContractChangeItem[] {
  const { filePath, blockId, domainId, oldExports, newExports, consumers } = params;
  const oldMap = new Map(oldExports.map((e) => [`${e.kind}:${e.name}`, e]));
  const newMap = new Map(newExports.map((e) => [`${e.kind}:${e.name}`, e]));
  const items: ContractChangeItem[] = [];

  for (const [key, oldExp] of oldMap.entries()) {
    const nextExp = newMap.get(key);
    if (!nextExp) {
      items.push({
        id: `cc_rm_${filePath}_${oldExp.name}`,
        filePath,
        blockId,
        domainId,
        contractKind: oldExp.kind,
        symbolName: oldExp.name,
        changeType: 'symbol_removed',
        severity: 'breaking_candidate',
        summary: `导出契约 ${oldExp.name} 已被删除或重命名，可能破坏外部消费方`,
        beforeSnippet: oldExp.rawSnippet,
        lineNumber: oldExp.lineNumber,
        affectedConsumers: consumers,
      });
      continue;
    }

    if (oldExp.kind === 'ts_function' && nextExp.kind === 'ts_function') {
      const oldSig = (oldExp.paramSignatures ?? []).join(', ');
      const newSig = (nextExp.paramSignatures ?? []).join(', ');
      if (oldSig !== newSig) {
        items.push({
          id: `cc_fn_${filePath}_${oldExp.name}`,
          filePath,
          blockId,
          domainId,
          contractKind: 'ts_function',
          symbolName: oldExp.name,
          changeType: 'param_changed',
          severity: 'breaking_candidate',
          summary: `导出函数 ${oldExp.name} 参数签名变化：(${oldSig}) -> (${newSig})`,
          beforeSnippet: oldExp.rawSnippet,
          afterSnippet: nextExp.rawSnippet,
          lineNumber: nextExp.lineNumber,
          affectedConsumers: consumers,
        });
      }
      continue;
    }

    // 对比 interface / type 字段级变化
    const oldFields = new Map(oldExp.fields.map((f) => [f.name, f]));
    const newFields = new Map(nextExp.fields.map((f) => [f.name, f]));

    for (const [fName, oldField] of oldFields.entries()) {
      const nextField = newFields.get(fName);
      if (!nextField) {
        items.push({
          id: `cc_fdel_${filePath}_${oldExp.name}_${fName}`,
          filePath,
          blockId,
          domainId,
          contractKind: oldExp.kind,
          symbolName: `${oldExp.name}.${fName}`,
          changeType: 'field_removed',
          severity: 'breaking_candidate',
          summary: `字段 ${oldExp.name}.${fName} (${oldField.typeText}) 被删除或重命名，属于潜在破坏性契约变更`,
          beforeSnippet: `${fName}${oldField.optional ? '?' : ''}: ${oldField.typeText}`,
          lineNumber: nextExp.lineNumber,
          affectedConsumers: consumers,
        });
      } else if (
        oldField.typeText !== nextField.typeText ||
        (oldField.optional && !nextField.optional)
      ) {
        items.push({
          id: `cc_ftype_${filePath}_${oldExp.name}_${fName}`,
          filePath,
          blockId,
          domainId,
          contractKind: oldExp.kind,
          symbolName: `${oldExp.name}.${fName}`,
          changeType: 'field_type_changed',
          severity: 'breaking_candidate',
          summary: `字段 ${oldExp.name}.${fName} 类型或必填约束收紧：${oldField.typeText}${oldField.optional ? '?' : ''} -> ${nextField.typeText}${nextField.optional ? '?' : ''}`,
          beforeSnippet: `${fName}${oldField.optional ? '?' : ''}: ${oldField.typeText}`,
          afterSnippet: `${fName}${nextField.optional ? '?' : ''}: ${nextField.typeText}`,
          lineNumber: nextField.lineNumber,
          affectedConsumers: consumers,
        });
      }
    }

    for (const [fName, nextField] of newFields.entries()) {
      if (!oldFields.has(fName)) {
        const isRequired = !nextField.optional;
        items.push({
          id: `cc_fadd_${filePath}_${oldExp.name}_${fName}`,
          filePath,
          blockId,
          domainId,
          contractKind: oldExp.kind,
          symbolName: `${oldExp.name}.${fName}`,
          changeType: isRequired ? 'field_added_required' : 'field_added_optional',
          severity: isRequired ? 'breaking_candidate' : 'additive',
          summary: isRequired
            ? `新增必填字段 ${oldExp.name}.${fName}: ${nextField.typeText}（若作为请求入参可能破坏旧调用方）`
            : `新增向后兼容的可选字段 ${oldExp.name}.${fName}?: ${nextField.typeText}`,
          afterSnippet: `${fName}${nextField.optional ? '?' : ''}: ${nextField.typeText}`,
          lineNumber: nextField.lineNumber,
          affectedConsumers: consumers,
        });
      }
    }
  }

  return items;
}

/** 对比 OpenAPI 显式契约文件变化 */
function diffOpenApiContracts(params: {
  filePath: string;
  blockId: string | null;
  domainId: string | null;
  oldSpec?: OpenApiParseResult;
  newSpec?: OpenApiParseResult;
}): ContractChangeItem[] {
  const { filePath, blockId, domainId, oldSpec, newSpec } = params;
  if (!oldSpec?.isOpenApi && !newSpec?.isOpenApi) return [];

  const oldMap = new Map((oldSpec?.endpoints ?? []).map((e) => [`${e.method} ${e.normalizedPath}`, e]));
  const newMap = new Map((newSpec?.endpoints ?? []).map((e) => [`${e.method} ${e.normalizedPath}`, e]));
  const items: ContractChangeItem[] = [];

  for (const [key, oldEp] of oldMap.entries()) {
    const nextEp = newMap.get(key);
    if (!nextEp) {
      items.push({
        id: `cc_oapi_rm_${filePath}_${key}`,
        filePath,
        blockId,
        domainId,
        contractKind: 'openapi_endpoint',
        symbolName: key,
        changeType: 'endpoint_removed',
        severity: 'breaking_candidate',
        summary: `OpenAPI 端点 ${key} 被删除，属于高危潜在破坏性契约变更`,
        affectedConsumers: [],
      });
      continue;
    }

    for (const reqField of nextEp.requiredRequestFields) {
      if (!oldEp.requiredRequestFields.includes(reqField)) {
        items.push({
          id: `cc_oapi_req_${filePath}_${key}_${reqField}`,
          filePath,
          blockId,
          domainId,
          contractKind: 'openapi_endpoint',
          symbolName: `${key} [req.${reqField}]`,
          changeType: 'field_added_required',
          severity: 'breaking_candidate',
          summary: `OpenAPI 端点 ${key} 新增必填请求字段 ${reqField}`,
          affectedConsumers: [],
        });
      }
    }

    for (const respField of oldEp.responseFields) {
      if (!nextEp.responseFields.includes(respField)) {
        items.push({
          id: `cc_oapi_resp_${filePath}_${key}_${respField}`,
          filePath,
          blockId,
          domainId,
          contractKind: 'openapi_endpoint',
          symbolName: `${key} [res.${respField}]`,
          changeType: 'field_removed',
          severity: 'breaking_candidate',
          summary: `OpenAPI 端点 ${key} 移除了响应字段 ${respField}`,
          affectedConsumers: [],
        });
      }
    }
  }

  return items;
}

/** 运行完整的三类证据影响面分析 */
export function analyzeImpactGraph(input: ImpactAnalysisInput): ImpactAnalysisOutput {
  const {
    zoneConfig,
    filesMeta,
    repoAstIndex,
    changedOldAst,
    changedNewAst,
    openApiOld,
    openApiNew,
  } = input;

  const matcher = new ZoneMatcher(zoneConfig);
  const blockMap = new Map(zoneConfig.blocks.map((b) => [b.id, b]));
  const changedFileSet = new Set(filesMeta.map((f) => f.path));

  const getFileBlock = (filePath: string): { blockId: string | null; domainId: string | null } => {
    const m = matcher.matchFile(filePath);
    return {
      blockId: m.block?.id ?? null,
      domainId: m.block?.domainId ?? null,
    };
  };

  // 1. 构建全仓库反向依赖索引：被导入文件 -> 导入它的消费方列表
  const reverseImporters = new Map<
    string,
    Array<{ importerFile: string; lineNumber: number; isTypeOnly: boolean; importedNames: string[] }>
  >();

  // 同时收集全仓库 HTTP 客户端调用与服务端路由（用于第三类推测性关联）
  const clientCallsByKey = new Map<string, Array<{ filePath: string; lineNumber: number; rawPath: string; method: string }>>();
  const serverRoutesByKey = new Map<string, Array<{ filePath: string; lineNumber: number; rawPath: string; method: string }>>();

  for (const [filePath, ast] of repoAstIndex.entries()) {
    if (!ast.supported) continue;

    for (const imp of ast.imports) {
      if (!imp.resolvedPath) continue;
      const list = reverseImporters.get(imp.resolvedPath) ?? [];
      list.push({
        importerFile: filePath,
        lineNumber: imp.lineNumber,
        isTypeOnly: imp.isTypeOnly,
        importedNames: imp.importedNames,
      });
      reverseImporters.set(imp.resolvedPath, list);
    }

    for (const ep of ast.httpEndpoints) {
      const key = `${ep.method} ${ep.normalizedPath}`;
      if (ep.role === 'client_call') {
        const list = clientCallsByKey.get(key) ?? [];
        list.push({ filePath, lineNumber: ep.lineNumber, rawPath: ep.rawPath, method: ep.method });
        clientCallsByKey.set(key, list);
      } else {
        const list = serverRoutesByKey.get(key) ?? [];
        list.push({ filePath, lineNumber: ep.lineNumber, rawPath: ep.rawPath, method: ep.method });
        serverRoutesByKey.set(key, list);
      }
    }
  }

  // 2. 收集块级有向边与架构红线违规
  const blockAdjacency = new Map<string, ImpactEdge[]>(); // 变更传播方向：被依赖块 -> 消费块
  const edgeDedup = new Map<string, ImpactEdge>();
  const violationEdges: ImpactEdge[] = [];
  const dependencyViolationCountByBlock: Record<string, number> = {};

  const nodeIdForBlock = (blockId: string | null, domainId: string | null): string =>
    blockId ?? `unmapped:${domainId ?? 'unknown'}`;

  const registerEdge = (edge: ImpactEdge) => {
    const dedupKey = `${edge.source}->${edge.target}::${edge.evidenceKind}::${edge.isBoundaryViolation}`;
    if (edgeDedup.has(dedupKey)) return;
    edgeDedup.set(dedupKey, edge);
    const list = blockAdjacency.get(edge.source) ?? [];
    list.push(edge);
    blockAdjacency.set(edge.source, list);
  };

  // 2A. 源码依赖边 + 显式契约边（消费方 importer 依赖 targetFile；变更从 targetFile 传播到 importer）
  for (const [importerFile, ast] of repoAstIndex.entries()) {
    if (!ast.supported) continue;
    const fromLoc = getFileBlock(importerFile);
    const fromNodeId = nodeIdForBlock(fromLoc.blockId, fromLoc.domainId);

    for (const imp of ast.imports) {
      if (!imp.resolvedPath) continue;
      const toLoc = getFileBlock(imp.resolvedPath);
      const toNodeId = nodeIdForBlock(toLoc.blockId, toLoc.domainId);

      // 检查架构红线（以“依赖方向 importer -> imported”评估规则）
      const matchedRule = matchBoundaryRule(
        zoneConfig.boundaryRules,
        fromLoc.blockId,
        fromLoc.domainId,
        toLoc.blockId,
        toLoc.domainId,
      );

      const involvesChanged = changedFileSet.has(importerFile) || changedFileSet.has(imp.resolvedPath);
      if (!involvesChanged) continue;

      const isContractTarget = toLoc.domainId === 'contract' || fromLoc.domainId === 'contract';
      const evidenceKind: ImpactEvidenceKind = isContractTarget
        ? 'explicit_contract'
        : 'source_dependency';
      const isCrossDomain = Boolean(fromLoc.domainId && toLoc.domainId && fromLoc.domainId !== toLoc.domainId);

      if (matchedRule && changedFileSet.has(importerFile)) {
        const vioEdge: ImpactEdge = {
          id: `edge_vio_${fromNodeId}_${toNodeId}_${imp.lineNumber}`,
          source: fromNodeId,
          target: toNodeId,
          evidenceKind,
          confidence: 'high',
          evidenceText: `违规依赖：${importerFile}:${imp.lineNumber} 导入 ${imp.resolvedPath}`,
          sourceFile: importerFile,
          sourceLine: imp.lineNumber,
          targetFile: imp.resolvedPath,
          isCrossDomain,
          isBoundaryViolation: true,
          violationRuleId: matchedRule.id,
          violationReason: matchedRule.reason,
        };
        violationEdges.push(vioEdge);
        if (fromLoc.blockId) {
          dependencyViolationCountByBlock[fromLoc.blockId] =
            (dependencyViolationCountByBlock[fromLoc.blockId] ?? 0) + 1;
        }
        registerEdge(vioEdge);
        continue;
      }

      if (fromNodeId === toNodeId) continue;

      // 变更传播方向：被导入方 toNodeId 变动 -> 影响消费方 fromNodeId
      registerEdge({
        id: `edge_imp_${toNodeId}_${fromNodeId}_${evidenceKind}`,
        source: toNodeId,
        target: fromNodeId,
        evidenceKind,
        confidence: evidenceKind === 'explicit_contract' ? 'high' : 'high',
        evidenceText:
          evidenceKind === 'explicit_contract'
            ? `显式契约依赖：${importerFile}:${imp.lineNumber} 消费 ${imp.resolvedPath}`
            : `源码导入依赖：${importerFile}:${imp.lineNumber} 导入 ${imp.resolvedPath}`,
        sourceFile: imp.resolvedPath,
        sourceLine: imp.lineNumber,
        targetFile: importerFile,
        isCrossDomain,
        isBoundaryViolation: false,
      });
    }
  }

  // 2B. 第三类证据：HTTP 路径推测性关联（低置信需人工确认）
  for (const [routeKey, serverList] of serverRoutesByKey.entries()) {
    const clientList = clientCallsByKey.get(routeKey);
    if (!clientList || clientList.length === 0) continue;

    for (const srv of serverList) {
      for (const cli of clientList) {
        if (!changedFileSet.has(srv.filePath) && !changedFileSet.has(cli.filePath)) continue;
        const srvLoc = getFileBlock(srv.filePath);
        const cliLoc = getFileBlock(cli.filePath);
        const srvNode = nodeIdForBlock(srvLoc.blockId, srvLoc.domainId);
        const cliNode = nodeIdForBlock(cliLoc.blockId, cliLoc.domainId);
        if (srvNode === cliNode) continue;

        registerEdge({
          id: `edge_http_${srvNode}_${cliNode}_${routeKey}`,
          source: srvNode,
          target: cliNode,
          evidenceKind: 'inferred_link',
          confidence: 'low',
          evidenceText: `推测 HTTP 关联 [${routeKey}]：${cli.filePath}:${cli.lineNumber} ↔ ${srv.filePath}:${srv.lineNumber}（需人工确认）`,
          sourceFile: srv.filePath,
          sourceLine: cli.lineNumber,
          targetFile: cli.filePath,
          isCrossDomain: srvLoc.domainId !== cliLoc.domainId,
          isBoundaryViolation: false,
        });
      }
    }
  }

  // 3. 有限深度 BFS 计算 Ring 0 / Ring 1 / Ring 2（带环检测与节点上限保护）
  const ringByNode = new Map<string, 0 | 1 | 2>();
  const queue: Array<{ nodeId: string; depth: 0 | 1 | 2 }> = [];
  const modifiedNodeIds = new Set<string>();

  for (const file of filesMeta) {
    const nId = nodeIdForBlock(file.blockId, file.domainId);
    modifiedNodeIds.add(nId);
    if (!ringByNode.has(nId)) {
      ringByNode.set(nId, 0);
      queue.push({ nodeId: nId, depth: 0 });
    }
  }

  let truncated = false;
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= MAX_RING_DEPTH) continue;

    const outEdges = blockAdjacency.get(current.nodeId) ?? [];
    for (const edge of outEdges) {
      if (!ringByNode.has(edge.target)) {
        if (ringByNode.size >= MAX_IMPACT_NODES) {
          truncated = true;
          break;
        }
        const nextDepth = (current.depth + 1) as 1 | 2;
        ringByNode.set(edge.target, nextDepth);
        queue.push({ nodeId: edge.target, depth: nextDepth });
      }
    }
    if (truncated) break;
  }

  // 同时确保红线违规涉及的两个端点都入图展示
  for (const vio of violationEdges) {
    if (!ringByNode.has(vio.source) && ringByNode.size < MAX_IMPACT_NODES) {
      ringByNode.set(vio.source, 0);
    }
    if (!ringByNode.has(vio.target) && ringByNode.size < MAX_IMPACT_NODES) {
      ringByNode.set(vio.target, 1);
    }
  }

  const impactedBlockIds = new Set<string>();
  const nodes: ImpactNode[] = [];

  for (const [nodeId, ring] of ringByNode.entries()) {
    const blk = blockMap.get(nodeId) ?? null;
    const blockFiles = filesMeta.filter((f) => nodeIdForBlock(f.blockId, f.domainId) === nodeId);
    const isModified = modifiedNodeIds.has(nodeId);
    if (ring > 0 && blk) {
      impactedBlockIds.add(blk.id);
    }

    nodes.push({
      id: nodeId,
      label: blk ? blk.name : '未归类文件',
      blockId: blk?.id ?? null,
      domainId: blk?.domainId ?? null,
      ring,
      isModified,
      isProtected: blk?.protection === 'protected',
      isOutOfScope: blockFiles.some((f) => f.isOutOfScope),
      changedFiles: blockFiles.length,
      riskCount: blockFiles.reduce((s, f) => s + f.signalCount, 0),
    });
  }

  const visibleNodeSet = new Set(nodes.map((n) => n.id));
  const edges = Array.from(edgeDedup.values()).filter(
    (e) => visibleNodeSet.has(e.source) && visibleNodeSet.has(e.target),
  );

  // 4. 计算显式契约变更（共享契约域 & 任何被其他小块导入的导出接口/函数变更 + OpenAPI）
  const contractChanges: ContractChangeItem[] = [];
  for (const file of filesMeta) {
    const oldAst = changedOldAst.get(file.path);
    const newAst = changedNewAst.get(file.path);
    const importers = reverseImporters.get(file.path) ?? [];
    const crossBlockConsumers = importers
      .map((imp) => {
        const loc = getFileBlock(imp.importerFile);
        return {
          filePath: imp.importerFile,
          blockId: loc.blockId,
          domainId: loc.domainId,
          lineNumber: imp.lineNumber,
        };
      })
      .filter((c) => c.blockId !== file.blockId || file.domainId === 'contract');

    // 针对共享契约域文件，或存在跨小块消费方的任意导出文件进行契约字段级对比
    if ((file.domainId === 'contract' || crossBlockConsumers.length > 0) && (oldAst || newAst)) {
      const diffs = diffExportContracts({
        filePath: file.path,
        blockId: file.blockId,
        domainId: file.domainId,
        oldExports: oldAst?.exports ?? [],
        newExports: newAst?.exports ?? [],
        consumers: crossBlockConsumers,
      });
      contractChanges.push(...diffs);
    }

    // OpenAPI JSON 契约对比
    if (openApiOld?.has(file.path) || openApiNew?.has(file.path)) {
      contractChanges.push(
        ...diffOpenApiContracts({
          filePath: file.path,
          blockId: file.blockId,
          domainId: file.domainId,
          oldSpec: openApiOld?.get(file.path),
          newSpec: openApiNew?.get(file.path),
        }),
      );
    }
  }

  return {
    impactGraph: {
      nodes,
      edges,
      contractChanges,
      truncated,
      maxDepth: MAX_RING_DEPTH,
      stats: {
        ring0Count: nodes.filter((n) => n.ring === 0).length,
        ring1Count: nodes.filter((n) => n.ring === 1).length,
        ring2Count: nodes.filter((n) => n.ring === 2).length,
        violationEdgeCount: edges.filter((e) => e.isBoundaryViolation).length,
        crossDomainEdgeCount: edges.filter((e) => e.isCrossDomain).length,
      },
    },
    impactedBlockIds,
    dependencyViolationCountByBlock,
    violationEdges,
  };
}
