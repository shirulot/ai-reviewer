/**
 * TypeScript / JavaScript 纯静态 AST 解析器（Phase 2）
 * 使用 TypeScript Compiler API (`ts.createSourceFile`) 只读解析单个文件内容，
 * 绝不执行目标仓库的脚本、不加载目标 tsconfig 或任何外部插件。
 *
 * 提取五类高可信事实：
 * 1. 模块依赖（import / export from / require / dynamic import）
 * 2. 导出契约签名（export interface / type / function 的字段与参数列表）
 * 3. HTTP 路由定义与客户端请求路径（用于推测性跨端关联，显式标低置信）
 * 4. 异常处理与异步生命周期信号（空 catch / 静默返回默认值 / 未清理监听）
 * 5. 测试套件 AST 结构（用例名、.skip/.only 禁用、断言严格度分级）
 */
import path from 'node:path';
import ts from 'typescript';

export interface ParsedImport {
  specifier: string;
  resolvedPath: string | null;
  isTypeOnly: boolean;
  importedNames: string[];
  lineNumber: number;
}

export interface ParsedFieldSignature {
  name: string;
  typeText: string;
  optional: boolean;
  lineNumber: number;
}

export interface ParsedExportContract {
  kind: 'ts_interface' | 'ts_type' | 'ts_function';
  name: string;
  lineNumber: number;
  fields: ParsedFieldSignature[];
  paramSignatures?: string[];
  rawSnippet: string;
}

export interface ParsedHttpEndpoint {
  role: 'client_call' | 'server_route';
  method: string;
  rawPath: string;
  normalizedPath: string;
  lineNumber: number;
}

export interface ParsedCatchBlock {
  lineNumber: number;
  symbolPath?: string;
  kind: 'empty_catch' | 'silent_default_return';
  snippet: string;
  contextSnippet: string;
  hasIntentionalIgnoreHint: boolean;
}

export interface ParsedTestAssertion {
  lineNumber: number;
  testName: string;
  matcher: string;
  strictness: 'strict' | 'loose';
  snippet: string;
  contextSnippet: string;
}

export interface ParsedTestStructure {
  isTestFile: boolean;
  testCases: Array<{
    name: string;
    lineNumber: number;
    disabled: boolean;
    disabledKind?: 'skip' | 'only' | 'todo';
  }>;
  assertions: ParsedTestAssertion[];
  helperFunctionCount: number;
}

export interface ParsedAsyncSignal {
  lineNumber: number;
  symbolPath?: string;
  kind: 'uncleaned_interval' | 'uncleaned_listener';
  snippet: string;
  contextSnippet: string;
}

export interface ParsedSecretSignal {
  lineNumber: number;
  kind: 'hardcoded_secret' | 'hardcoded_token';
  label: string;
  maskedSnippet: string;
  contextSnippet: string;
}

export interface TsFileAstResult {
  filePath: string;
  supported: boolean;
  parseError?: string;
  imports: ParsedImport[];
  exports: ParsedExportContract[];
  httpEndpoints: ParsedHttpEndpoint[];
  catchBlocks: ParsedCatchBlock[];
  testStructure: ParsedTestStructure;
  asyncSignals: ParsedAsyncSignal[];
  secretSignals: ParsedSecretSignal[];
}

const SUPPORTED_TS_JS_EXT = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

const STRICT_ASSERTION_MATCHERS = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toMatchObject',
  'toContain',
  'toContainEqual',
  'toHaveLength',
  'toHaveBeenCalledWith',
  'toHaveBeenLastCalledWith',
  'toThrow',
  'toThrowError',
  'toMatch',
  'toMatchSnapshot',
  'toMatchInlineSnapshot',
  'strictEqual',
  'deepStrictEqual',
  'deepEqual',
  'if_throw_value_check',
]);

const LOOSE_ASSERTION_MATCHERS = new Set([
  'toBeDefined',
  'toBeTruthy',
  'not.toBeNull',
  'not.toBeUndefined',
  'anything',
  'if_throw_existence_only',
]);

export function isTsJsSupportedFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_TS_JS_EXT.has(ext);
}

export function isTestFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.startsWith('tests/') ||
    lower.startsWith('test/') ||
    lower.includes('/__tests__/') ||
    /\.(test|spec)\.[a-z0-9]+$/i.test(lower)
  );
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.tsx':
      return ts.ScriptKind.TSX;
    case '.jsx':
      return ts.ScriptKind.JSX;
    case '.js':
    case '.mjs':
    case '.cjs':
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function getLineNumber(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function getContextWindow(lines: string[], lineNumber: number, radius = 2): string {
  const start = Math.max(0, lineNumber - 1 - radius);
  const end = Math.min(lines.length, lineNumber + radius);
  return lines.slice(start, end).join('\n');
}

/** 规范化 HTTP 路径，把 :id / {id} / ${id} 统一为 :param，便于跨前后端弱匹配 */
export function normalizeHttpPath(raw: string): string {
  return raw
    .trim()
    .split('?')[0]
    .replace(/\$\{[^}]+\}/g, ':param')
    .replace(/\{[^}]+\}/g, ':param')
    .replace(/:[a-zA-Z0-9_]+/g, ':param')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '') || '/';
}

/** 基于已知仓库文件集合纯静态解析相对导入路径（绝不读取磁盘） */
export function resolveRelativeImport(
  fromFilePath: string,
  specifier: string,
  repoFileSet: Set<string>,
): string | null {
  if (!specifier.startsWith('.')) return null;

  const baseDir = path.posix.dirname(fromFilePath.replace(/\\/g, '/'));
  const rawJoined = path.posix.normalize(path.posix.join(baseDir, specifier));

  // 若导入带 .js/.mjs 扩展（ESM TypeScript 常见写法），优先尝试同名 .ts/.tsx
  const candidates: string[] = [rawJoined];
  if (rawJoined.endsWith('.js')) {
    candidates.push(rawJoined.slice(0, -3) + '.ts', rawJoined.slice(0, -3) + '.tsx');
  } else if (rawJoined.endsWith('.jsx')) {
    candidates.push(rawJoined.slice(0, -4) + '.tsx');
  }

  const exts = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.json'];
  for (const ext of exts) {
    candidates.push(`${rawJoined}${ext}`);
  }
  for (const ext of exts) {
    candidates.push(`${rawJoined}/index${ext}`);
  }

  for (const candidate of candidates) {
    if (repoFileSet.has(candidate)) return candidate;
  }
  return null;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function extractObjectTypeFields(
  members: ts.NodeArray<ts.TypeElement>,
  sf: ts.SourceFile,
): ParsedFieldSignature[] {
  const fields: ParsedFieldSignature[] = [];
  for (const member of members) {
    if (ts.isPropertySignature(member) && member.name) {
      const name = member.name.getText(sf).replace(/^['"]|['"]$/g, '');
      const typeText = member.type ? member.type.getText(sf).replace(/\s+/g, ' ').trim() : 'unknown';
      fields.push({
        name,
        typeText,
        optional: Boolean(member.questionToken),
        lineNumber: getLineNumber(sf, member.getStart(sf)),
      });
    }
  }
  return fields;
}

function extractUrlLiteral(expr: ts.Expression, sf: ts.SourceFile): string | null {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  if (ts.isTemplateExpression(expr)) {
    // 保留模板字面量静态骨架：`/api/orders/${id}` -> `/api/orders/${param}`
    let built = expr.head.text;
    for (const span of expr.templateSpans) {
      built += '${param}' + span.literal.text;
    }
    return built;
  }
  void sf;
  return null;
}

function isSimpleDefaultReturn(stmt: ts.Statement): boolean {
  if (!ts.isReturnStatement(stmt)) return false;
  if (!stmt.expression) return true;
  const expr = stmt.expression;
  if (
    expr.kind === ts.SyntaxKind.NullKeyword ||
    expr.kind === ts.SyntaxKind.UndefinedKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return true;
  }
  if (ts.isIdentifier(expr) && expr.text === 'undefined') return true;
  if (ts.isArrayLiteralExpression(expr) && expr.elements.length === 0) return true;
  if (ts.isObjectLiteralExpression(expr) && expr.properties.length === 0) return true;
  return false;
}

const SECRET_ASSIGN_REGEX =
  /\b(api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password|passwd|auth[_-]?token)\b\s*[:=]\s*['"`]([^'"`\n]{12,})['"`]/i;
const KNOWN_TOKEN_PREFIX_REGEX = /(sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{24,}|AIza[0-9A-Za-z\-_]{30,}|-----BEGIN [A-Z ]+ PRIVATE KEY-----)/;

/** 解析单个 TS/JS 源码文件，提取结构化 AST 证据 */
export function parseTsJsSource(params: {
  filePath: string;
  content: string;
  repoFileSet: Set<string>;
}): TsFileAstResult {
  const { filePath, content, repoFileSet } = params;
  const isTest = isTestFilePath(filePath);

  if (!isTsJsSupportedFile(filePath)) {
    return {
      filePath,
      supported: false,
      imports: [],
      exports: [],
      httpEndpoints: [],
      catchBlocks: [],
      testStructure: { isTestFile: isTest, testCases: [], assertions: [], helperFunctionCount: 0 },
      asyncSignals: [],
      secretSignals: [],
    };
  }

  let sf: ts.SourceFile;
  try {
    sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  } catch (err) {
    return {
      filePath,
      supported: true,
      parseError: err instanceof Error ? err.message : String(err),
      imports: [],
      exports: [],
      httpEndpoints: [],
      catchBlocks: [],
      testStructure: { isTestFile: isTest, testCases: [], assertions: [], helperFunctionCount: 0 },
      asyncSignals: [],
      secretSignals: [],
    };
  }

  const sourceLines = content.split(/\r?\n/);
  const imports: ParsedImport[] = [];
  const exports: ParsedExportContract[] = [];
  const httpEndpoints: ParsedHttpEndpoint[] = [];
  const catchBlocks: ParsedCatchBlock[] = [];
  const testCases: ParsedTestStructure['testCases'] = [];
  const assertions: ParsedTestAssertion[] = [];
  const asyncSignals: ParsedAsyncSignal[] = [];
  const secretSignals: ParsedSecretSignal[] = [];
  let helperFunctionCount = 0;

  let hasClearInterval = false;
  let hasRemoveEventListener = false;
  const intervalLines: Array<{ line: number; symbolPath?: string; snippet: string }> = [];
  const listenerLines: Array<{ line: number; symbolPath?: string; snippet: string }> = [];

  const visit = (node: ts.Node, scopeStack: string[]) => {
    let nextScope = scopeStack;
    if (ts.isFunctionDeclaration(node) && node.name) {
      nextScope = [...scopeStack, node.name.text];
      if (isTest) {
        if (node.name.text.startsWith('test')) {
          testCases.push({
            name: node.name.text,
            lineNumber: getLineNumber(sf, node.getStart(sf)),
            disabled: false,
          });
        } else {
          helperFunctionCount += 1;
        }
      }
      if (hasExportModifier(node)) {
        exports.push({
          kind: 'ts_function',
          name: node.name.text,
          lineNumber: getLineNumber(sf, node.getStart(sf)),
          fields: [],
          paramSignatures: node.parameters.map((p) => p.getText(sf).replace(/\s+/g, ' ').trim()),
          rawSnippet: `export function ${node.name.text}(${node.parameters.map((p) => p.getText(sf)).join(', ')})`,
        });
      }
    } else if (ts.isClassDeclaration(node) && node.name) {
      nextScope = [...scopeStack, node.name.text];
    } else if (ts.isMethodDeclaration(node) && node.name) {
      nextScope = [...scopeStack, node.name.getText(sf)];
    }

    // 1. ES Import 声明
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const importedNames: string[] = [];
      const clause = node.importClause;
      if (clause?.name) importedNames.push(clause.name.text);
      if (clause?.namedBindings) {
        if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            importedNames.push(el.name.text);
          }
        } else if (ts.isNamespaceImport(clause.namedBindings)) {
          importedNames.push(`* as ${clause.namedBindings.name.text}`);
        }
      }
      imports.push({
        specifier,
        resolvedPath: resolveRelativeImport(filePath, specifier, repoFileSet),
        isTypeOnly: Boolean(clause?.isTypeOnly),
        importedNames,
        lineNumber: getLineNumber(sf, node.getStart(sf)),
      });
    }

    // Re-export: export { ... } from './x'
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      imports.push({
        specifier,
        resolvedPath: resolveRelativeImport(filePath, specifier, repoFileSet),
        isTypeOnly: Boolean(node.isTypeOnly),
        importedNames: ['*re-export*'],
        lineNumber: getLineNumber(sf, node.getStart(sf)),
      });
    }

    // 2. 导出接口 / 类型契约
    if (ts.isInterfaceDeclaration(node) && hasExportModifier(node)) {
      exports.push({
        kind: 'ts_interface',
        name: node.name.text,
        lineNumber: getLineNumber(sf, node.getStart(sf)),
        fields: extractObjectTypeFields(node.members, sf),
        rawSnippet: node.getText(sf).slice(0, 320),
      });
    } else if (ts.isTypeAliasDeclaration(node) && hasExportModifier(node)) {
      const fields = ts.isTypeLiteralNode(node.type)
        ? extractObjectTypeFields(node.type.members, sf)
        : [];
      exports.push({
        kind: 'ts_type',
        name: node.name.text,
        lineNumber: getLineNumber(sf, node.getStart(sf)),
        fields,
        rawSnippet: node.getText(sf).slice(0, 320),
      });
    }

    // 3. 函数调用分析：require / fetch / axios / router / test / expect / interval / listener
    if (ts.isCallExpression(node)) {
      const lineNumber = getLineNumber(sf, node.getStart(sf));
      const exprText = node.expression.getText(sf);

      // CommonJS require / dynamic import
      if (
        (exprText === 'require' || node.expression.kind === ts.SyntaxKind.ImportKeyword) &&
        node.arguments.length >= 1 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const specifier = node.arguments[0].text;
        imports.push({
          specifier,
          resolvedPath: resolveRelativeImport(filePath, specifier, repoFileSet),
          isTypeOnly: false,
          importedNames: [],
          lineNumber,
        });
      }

      // HTTP 客户端请求：fetch('/api/...') 或 axios.post('/api/...')
      if (exprText === 'fetch' && node.arguments.length >= 1) {
        const url = extractUrlLiteral(node.arguments[0], sf);
        if (url && url.startsWith('/')) {
          let method = 'GET';
          if (node.arguments[1] && ts.isObjectLiteralExpression(node.arguments[1])) {
            const methodProp = node.arguments[1].properties.find(
              (p) => ts.isPropertyAssignment(p) && p.name.getText(sf).replace(/['"]/g, '') === 'method',
            );
            if (methodProp && ts.isPropertyAssignment(methodProp) && ts.isStringLiteral(methodProp.initializer)) {
              method = methodProp.initializer.text.toUpperCase();
            }
          }
          httpEndpoints.push({
            role: 'client_call',
            method,
            rawPath: url,
            normalizedPath: normalizeHttpPath(url),
            lineNumber,
          });
        }
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const objName = node.expression.expression.getText(sf).toLowerCase();
        const methodName = node.expression.name.text.toLowerCase();
        const httpMethods = new Set(['get', 'post', 'put', 'patch', 'delete']);

        if (httpMethods.has(methodName) && node.arguments.length >= 1) {
          const url = extractUrlLiteral(node.arguments[0], sf);
          if (url && url.startsWith('/')) {
            const isServerRouter = /(app|router|server|fastify|hono|express)$/i.test(objName);
            const isHttpClient = /(axios|http|client|api|request)$/i.test(objName);
            if (isServerRouter || isHttpClient) {
              httpEndpoints.push({
                role: isServerRouter ? 'server_route' : 'client_call',
                method: methodName.toUpperCase(),
                rawPath: url,
                normalizedPath: normalizeHttpPath(url),
                lineNumber,
              });
            }
          }
        }

        // 异步/生命周期清理检查
        if (methodName === 'addEventListener') {
          listenerLines.push({
            line: lineNumber,
            symbolPath: scopeStack.join('.'),
            snippet: node.getText(sf).slice(0, 120),
          });
        }
        if (methodName === 'removeEventListener') {
          hasRemoveEventListener = true;
        }
      }

      if (exprText === 'setInterval' || exprText === 'window.setInterval') {
        intervalLines.push({
          line: lineNumber,
          symbolPath: scopeStack.join('.'),
          snippet: node.getText(sf).slice(0, 120),
        });
      }
      if (exprText === 'clearInterval' || exprText === 'window.clearInterval') {
        hasClearInterval = true;
      }

      // 测试用例与断言 AST 提取
      if (isTest) {
        const testCallMatch = /^(it|test|describe|xit|xtest|xdescribe)(\.(skip|only|todo))?$/.exec(exprText);
        if (testCallMatch && node.arguments.length >= 1) {
          const rawName = ts.isStringLiteral(node.arguments[0])
            ? node.arguments[0].text
            : node.arguments[0].getText(sf).slice(0, 60);
          const isXDisabled = testCallMatch[1].startsWith('x');
          const mod = testCallMatch[3] as 'skip' | 'only' | 'todo' | undefined;
          const disabled = isXDisabled || mod === 'skip' || mod === 'todo';
          if (testCallMatch[1] !== 'describe' && testCallMatch[1] !== 'xdescribe' || disabled) {
            testCases.push({
              name: rawName,
              lineNumber,
              disabled,
              disabledKind: isXDisabled ? 'skip' : mod,
            });
          }
        }

        // expect(...).matcher(...) 或 expect(...).not.matcher(...)
        if (ts.isPropertyAccessExpression(node.expression)) {
          const matcherName = node.expression.name.text;
          const rootText = node.expression.expression.getText(sf);
          if (rootText.startsWith('expect(')) {
            const isNegated = rootText.endsWith('.not');
            const fullMatcher = isNegated ? `not.${matcherName}` : matcherName;
            const strictness = LOOSE_ASSERTION_MATCHERS.has(fullMatcher) || LOOSE_ASSERTION_MATCHERS.has(matcherName)
              ? 'loose'
              : STRICT_ASSERTION_MATCHERS.has(matcherName)
                ? 'strict'
                : 'strict';
            assertions.push({
              lineNumber,
              testName: scopeStack[scopeStack.length - 1] ?? 'anonymous',
              matcher: fullMatcher,
              strictness,
              snippet: node.getText(sf).slice(0, 140),
              contextSnippet: getContextWindow(sourceLines, lineNumber),
            });
          }
        }
      }
    }

    // 原生 if (...) throw new Error(...) 测试断言提取（兼容无框架单测如演示仓 tests/coupon.spec.ts）
    if (isTest && ts.isIfStatement(node)) {
      const thenText = node.thenStatement.getText(sf);
      if (/\bthrow\s+new\s+Error\b/.test(thenText)) {
        const cond = node.expression;
        const lineNumber = getLineNumber(sf, node.getStart(sf));
        const isExistenceOnly =
          (ts.isPrefixUnaryExpression(cond) && cond.operator === ts.SyntaxKind.ExclamationToken) ||
          /^[a-zA-Z0-9_$.]+\s*(===|==)\s*(undefined|null)$/.test(cond.getText(sf).trim());
        assertions.push({
          lineNumber,
          testName: scopeStack[scopeStack.length - 1] ?? 'anonymous',
          matcher: isExistenceOnly ? 'if_throw_existence_only' : 'if_throw_value_check',
          strictness: isExistenceOnly ? 'loose' : 'strict',
          snippet: `if (${cond.getText(sf)}) { throw ... }`.slice(0, 140),
          contextSnippet: getContextWindow(sourceLines, lineNumber),
        });
      }
    }

    // 4. 异常静默吞错 AST 检查（空 catch 或无日志/无重抛直接返回默认空值）
    if (ts.isCatchClause(node)) {
      const lineNumber = getLineNumber(sf, node.getStart(sf));
      const block = node.block;
      const rawBlockText = block.getText(sf);
      const hasIntentionalIgnoreHint =
        /AbortError|ignore|noop|intentionally|预期忽略|主动忽略/i.test(rawBlockText);

      if (block.statements.length === 0) {
        catchBlocks.push({
          lineNumber,
          symbolPath: scopeStack.join('.') || undefined,
          kind: 'empty_catch',
          snippet: node.getText(sf).slice(0, 160),
          contextSnippet: getContextWindow(sourceLines, lineNumber),
          hasIntentionalIgnoreHint,
        });
      } else if (
        block.statements.length === 1 &&
        isSimpleDefaultReturn(block.statements[0])
      ) {
        catchBlocks.push({
          lineNumber,
          symbolPath: scopeStack.join('.') || undefined,
          kind: 'silent_default_return',
          snippet: node.getText(sf).slice(0, 160),
          contextSnippet: getContextWindow(sourceLines, lineNumber),
          hasIntentionalIgnoreHint,
        });
      }
    }

    ts.forEachChild(node, (child) => visit(child, nextScope));
  };

  visit(sf, []);

  // 汇总未见配对清理的异步信号
  if (!hasClearInterval) {
    for (const item of intervalLines) {
      asyncSignals.push({
        lineNumber: item.line,
        symbolPath: item.symbolPath || undefined,
        kind: 'uncleaned_interval',
        snippet: item.snippet,
        contextSnippet: getContextWindow(sourceLines, item.line),
      });
    }
  }
  if (!hasRemoveEventListener) {
    for (const item of listenerLines) {
      asyncSignals.push({
        lineNumber: item.line,
        symbolPath: item.symbolPath || undefined,
        kind: 'uncleaned_listener',
        snippet: item.snippet,
        contextSnippet: getContextWindow(sourceLines, item.line),
      });
    }
  }

  // 5. 高置信硬编码密钥/Token 扫描（仅标风险并脱敏展示，绝不原样回显密钥）
  if (!isTest) {
    for (let i = 0; i < sourceLines.length; i += 1) {
      const line = sourceLines[i];
      const lineNumber = i + 1;
      const knownMatch = KNOWN_TOKEN_PREFIX_REGEX.exec(line);
      if (knownMatch) {
        secretSignals.push({
          lineNumber,
          kind: 'hardcoded_token',
          label: '疑似高危密钥/私钥前缀',
          maskedSnippet: line.replace(knownMatch[1], `${knownMatch[1].slice(0, 6)}***REDACTED***`).trim().slice(0, 120),
          contextSnippet: getContextWindow(sourceLines, lineNumber, 1).replace(knownMatch[1], '***REDACTED***'),
        });
        continue;
      }

      const assignMatch = SECRET_ASSIGN_REGEX.exec(line);
      if (assignMatch && !/example|placeholder|dummy|mock|your[_-]?key|xxx/i.test(assignMatch[2])) {
        secretSignals.push({
          lineNumber,
          kind: 'hardcoded_secret',
          label: `疑似硬编码凭证字段 (${assignMatch[1]})`,
          maskedSnippet: line.replace(assignMatch[2], '***REDACTED***').trim().slice(0, 120),
          contextSnippet: getContextWindow(sourceLines, lineNumber, 1).replace(assignMatch[2], '***REDACTED***'),
        });
      }
    }
  }

  return {
    filePath,
    supported: true,
    imports,
    exports,
    httpEndpoints,
    catchBlocks,
    testStructure: {
      isTestFile: isTest,
      testCases,
      assertions,
      helperFunctionCount,
    },
    asyncSignals,
    secretSignals,
  };
}
