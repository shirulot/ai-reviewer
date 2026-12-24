/**
 * 多语言轻量源码依赖提取器（Kotlin / Java / Android XML / Swift / ArkTS / Python / Go / Dart）
 * 补齐除 TS/JS AST 外的跨模块依赖与影响面图谱：
 * - 零外部编译依赖、纯只读正则解析，不执行目标仓库任何构建工具；
 * - 产出与 TsFileAstResult 完全兼容的结构，无缝接入 impactAnalyzer.ts 的 BFS 影响面、架构红线与证据行号跳转。
 */
import path from 'node:path';
import type { TsFileAstResult } from './tsAstParser';
import { isTsJsSupportedFile } from './tsAstParser';

const MULTI_LANG_EXTS = new Set([
  '.kt',
  '.kts',
  '.java',
  '.xml',
  '.swift',
  '.ets',
  '.py',
  '.go',
  '.dart',
]);

export function isMultiLangDependencyFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const ext = path.extname(lower);
  if (!MULTI_LANG_EXTS.has(ext)) return false;
  // XML 仅解析 Android res/layout、res/drawable、res/menu、res/navigation、AndroidManifest，避免解析无关配置 XML 噪音
  if (ext === '.xml') {
    return (
      /(^|\/)res\/(layout|drawable|menu|navigation|xml)[^/]*\//.test(lower) ||
      /(^|\/)androidmanifest\.xml$/.test(lower)
    );
  }
  return true;
}

/** 是否属于可参与静态依赖图谱构建的源码文件（TS/JS + 多语言） */
export function isDependencyAnalyzableFile(filePath: string): boolean {
  return isTsJsSupportedFile(filePath) || isMultiLangDependencyFile(filePath);
}

/** 基于仓库全量路径列表（零磁盘 IO）构建的快速符号/资源反查表 */
export interface RepoSymbolIndex {
  repoFileSet: Set<string>;
  /** Kotlin/Java 全限定类/文件路径后缀 -> 仓库相对路径列表，例如 com.a.b.Foo -> app/src/main/java/com/a/b/Foo.kt */
  jvmFqnToPaths: Map<string, string[]>;
  /** Kotlin/Java 包路径 -> 该包下的文件列表 */
  jvmPackageToPaths: Map<string, string[]>;
  /** 类/文件短名（仅唯一或高置信时兜底） -> 仓库相对路径列表 */
  simpleNameToPaths: Map<string, string[]>;
  /** Android 资源引用 key（例如 layout:app_item_video_product / drawable:app_bg_video_product_img） -> 文件路径 */
  androidResToPath: Map<string, string>;
  /** Python 点分模块路径 -> 文件路径 */
  pythonModuleToPath: Map<string, string>;
  /** Go 目录尾路径 -> 目录内 .go 文件列表 */
  goDirSuffixToPaths: Map<string, string[]>;
}

function addToMultiMap(map: Map<string, string[]>, key: string, val: string): void {
  const existing = map.get(key);
  if (existing) {
    if (!existing.includes(val)) existing.push(val);
  } else {
    map.set(key, [val]);
  }
}

/** 从全仓库文件路径列表构建轻量符号索引（毫秒级、零磁盘读取） */
export function buildRepoSymbolIndex(allRepoPaths: string[]): RepoSymbolIndex {
  const repoFileSet = new Set<string>();
  const jvmFqnToPaths = new Map<string, string[]>();
  const jvmPackageToPaths = new Map<string, string[]>();
  const simpleNameToPaths = new Map<string, string[]>();
  const androidResToPath = new Map<string, string>();
  const pythonModuleToPath = new Map<string, string>();
  const goDirSuffixToPaths = new Map<string, string[]>();

  for (const rawPath of allRepoPaths) {
    const p = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
    repoFileSet.add(p);
    const lower = p.toLowerCase();
    const ext = path.extname(lower);
    const baseName = path.basename(p, path.extname(p));

    // 1. Kotlin / Java 路径推断包名与全限定类名
    if (ext === '.kt' || ext === '.java') {
      addToMultiMap(simpleNameToPaths, baseName, p);
      const srcMatch = p.match(/(?:^|\/)src\/[^/]+\/(?:java|kotlin)\/(.+)\.(?:kt|java)$/i);
      if (srcMatch) {
        const relWithNoExt = srcMatch[1];
        const fqn = relWithNoExt.replace(/\//g, '.');
        addToMultiMap(jvmFqnToPaths, fqn, p);
        const lastDot = fqn.lastIndexOf('.');
        if (lastDot > 0) {
          addToMultiMap(jvmPackageToPaths, fqn.slice(0, lastDot), p);
        }
      }
    }

    // 2. Android res 资源索引（layout / drawable / menu / navigation / xml）
    const resMatch = p.match(/(?:^|\/)res\/(layout|drawable|mipmap|menu|navigation|xml)(?:-[^/]+)?\/([^/]+)\.[a-z0-9]+$/i);
    if (resMatch) {
      const resType = resMatch[1].toLowerCase();
      const resName = resMatch[2];
      const key = `${resType}:${resName}`;
      // 优先保留无限定符默认资源或首个匹配
      if (!androidResToPath.has(key) || !p.includes(`${resType}-`)) {
        androidResToPath.set(key, p);
      }
    }

    // 3. Python 模块索引
    if (ext === '.py') {
      const noExt = p.slice(0, -3).replace(/\/__init__$/, '');
      const dotted = noExt.replace(/\//g, '.');
      pythonModuleToPath.set(dotted, p);
      const srcStripped = noExt.replace(/^src\//, '').replace(/\//g, '.');
      if (srcStripped !== dotted) {
        pythonModuleToPath.set(srcStripped, p);
      }
    }

    // 4. Go 目录索引
    if (ext === '.go' && !lower.endsWith('_test.go')) {
      const dir = path.posix.dirname(p);
      if (dir && dir !== '.') {
        addToMultiMap(goDirSuffixToPaths, dir, p);
      }
    }

    // 5. Swift / Dart 文件短名索引
    if (ext === '.swift' || ext === '.dart') {
      addToMultiMap(simpleNameToPaths, baseName, p);
    }
  }

  return {
    repoFileSet,
    jvmFqnToPaths,
    jvmPackageToPaths,
    simpleNameToPaths,
    androidResToPath,
    pythonModuleToPath,
    goDirSuffixToPaths,
  };
}

function emptyAstResult(filePath: string, supported: boolean): TsFileAstResult {
  return {
    filePath,
    supported,
    imports: [],
    exports: [],
    httpEndpoints: [],
    catchBlocks: [],
    testStructure: {
      isTestFile: /(^|\/)(test|tests|androidtest)\//i.test(filePath) || /Test\.(kt|java|swift|go)$/i.test(filePath),
      testCases: [],
      assertions: [],
      helperFunctionCount: 0,
    },
    asyncSignals: [],
    secretSignals: [],
  };
}

function resolveJvmImportPath(specifier: string, index: RepoSymbolIndex): string | null {
  const cleaned = specifier.trim().replace(/;$/, '').replace(/\s+as\s+\w+$/, '');
  if (!cleaned || cleaned.startsWith('java.') || cleaned.startsWith('javax.') || cleaned.startsWith('kotlin.') || cleaned.startsWith('android.') || cleaned.startsWith('androidx.')) {
    return null;
  }

  // 1. 直接匹配类 FQN（如 com.yizhitong.jade.home.bean.VideoAttachedProduct）
  const direct = index.jvmFqnToPaths.get(cleaned);
  if (direct && direct.length > 0) return direct[0];

  // 2. 通配导入（import com.xxx.pkg.*）取包内代表文件（若唯一或首个）
  if (cleaned.endsWith('.*')) {
    const pkg = cleaned.slice(0, -2);
    const inPkg = index.jvmPackageToPaths.get(pkg);
    if (inPkg && inPkg.length > 0) return inPkg[0];
    return null;
  }

  // 3. 可能是导入某个文件内的顶层函数/内部类/伴生对象成员（如 com.pkg.VideoInteractionModels.VideoAttachedProduct 或 com.pkg.ExtKt.click）
  const lastDot = cleaned.lastIndexOf('.');
  if (lastDot > 0) {
    const parentFqn = cleaned.slice(0, lastDot);
    const parentHit = index.jvmFqnToPaths.get(parentFqn);
    if (parentHit && parentHit.length > 0) return parentHit[0];

    // Kotlin 顶层类常定义在同包任意 *Models.kt / *Bean.kt 中，检查包内文件
    const inPkg = index.jvmPackageToPaths.get(parentFqn);
    if (inPkg && inPkg.length === 1) return inPkg[0];
    if (inPkg && inPkg.length > 1) {
      const symbolName = cleaned.slice(lastDot + 1);
      const exactFile = inPkg.find((fp) => path.basename(fp, path.extname(fp)) === symbolName);
      if (exactFile) return exactFile;
      // 查找名称包含 Model/Bean/Contract/Ext 的文件
      const modelLike = inPkg.find((fp) => /(Model|Bean|State|Contract|Ext|Util)/i.test(path.basename(fp)));
      if (modelLike) return modelLike;
      return inPkg[0];
    }
  }

  return null;
}

/** 解析 Kotlin / Java 源码中的 import、Android R 资源引用与同包类引用 */
function parseKotlinOrJava(
  filePath: string,
  content: string,
  index: RepoSymbolIndex,
): TsFileAstResult {
  const result = emptyAstResult(filePath, true);
  const lines = content.split(/\r?\n/);
  const dedup = new Set<string>();
  let currentPackage = '';

  const pushImport = (specifier: string, resolvedPath: string | null, name: string, lineNumber: number) => {
    if (!resolvedPath || resolvedPath === filePath) return;
    const key = `${resolvedPath}::${specifier}`;
    if (dedup.has(key)) return;
    dedup.add(key);
    result.imports.push({
      specifier,
      resolvedPath,
      isTypeOnly: false,
      importedNames: name ? [name] : [],
      lineNumber,
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    const pkgMatch = line.match(/^\s*package\s+([A-Za-z0-9_.]+)/);
    if (pkgMatch) {
      currentPackage = pkgMatch[1];
      continue;
    }

    const impMatch = line.match(/^\s*import\s+(?:static\s+)?([A-Za-z0-9_.*]+)(?:\s+as\s+\w+)?\s*;?/);
    if (impMatch) {
      const spec = impMatch[1];
      const resolved = resolveJvmImportPath(spec, index);
      const symName = spec.split('.').pop() ?? spec;
      pushImport(spec, resolved, symName, lineNo);
      continue;
    }

    // Android R.layout.xxx / R.drawable.xxx / R.menu.xxx / R.navigation.xxx 引用
    const resRegex = /\bR\.(layout|drawable|mipmap|menu|navigation|xml)\.([A-Za-z0-9_]+)/g;
    let resMatch: RegExpExecArray | null;
    while ((resMatch = resRegex.exec(line)) !== null) {
      const resType = resMatch[1].toLowerCase();
      const resName = resMatch[2];
      const resolved = index.androidResToPath.get(`${resType}:${resName}`) ?? null;
      pushImport(`R.${resType}.${resName}`, resolved, resName, lineNo);
    }

    // ViewBinding 引用映射：例如 AppItemVideoProductBinding -> res/layout/app_item_video_product.xml
    const bindingRegex = /\b([A-Z][A-Za-z0-9]+Binding)\b/g;
    let bindMatch: RegExpExecArray | null;
    while ((bindMatch = bindingRegex.exec(line)) !== null) {
      const bindingName = bindMatch[1];
      const snake = bindingName
        .replace(/Binding$/, '')
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase();
      const resolved = index.androidResToPath.get(`layout:${snake}`) ?? null;
      pushImport(bindingName, resolved, bindingName, lineNo);
    }
  }

  // 同包引用检测（Kotlin/Java 同包类不需要写 import 语句）
  if (currentPackage) {
    const siblings = index.jvmPackageToPaths.get(currentPackage) ?? [];
    for (const sibPath of siblings) {
      if (sibPath === filePath) continue;
      const sibName = path.basename(sibPath, path.extname(sibPath));
      if (sibName.length < 3) continue;
      const re = new RegExp(`\\b${sibName}\\b`);
      const matchedLineIdx = lines.findIndex((l) => !/^\s*(package|import|\/\/|\*)/.test(l) && re.test(l));
      if (matchedLineIdx >= 0) {
        pushImport(`${currentPackage}.${sibName}`, sibPath, sibName, matchedLineIdx + 1);
      }
    }
  }

  return result;
}

/** 解析 Android XML 布局/资源文件中的自定义 View 类与 @layout / @drawable 引用 */
function parseAndroidXml(
  filePath: string,
  content: string,
  index: RepoSymbolIndex,
): TsFileAstResult {
  const result = emptyAstResult(filePath, true);
  const lines = content.split(/\r?\n/);
  const dedup = new Set<string>();

  const pushImport = (specifier: string, resolvedPath: string | null, name: string, lineNumber: number) => {
    if (!resolvedPath || resolvedPath === filePath) return;
    if (dedup.has(resolvedPath)) return;
    dedup.add(resolvedPath);
    result.imports.push({
      specifier,
      resolvedPath,
      isTypeOnly: false,
      importedNames: [name],
      lineNumber,
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    // 1. 自定义 View 全限定类标签 <com.yizhitong.jade.ui.widget.video.ShortVideoPlayerView ...>
    const viewTagRegex = /<([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+){2,})\b/g;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = viewTagRegex.exec(line)) !== null) {
      const fqn = tagMatch[1];
      const resolved = resolveJvmImportPath(fqn, index);
      pushImport(fqn, resolved, fqn.split('.').pop() ?? fqn, lineNo);
    }

    // 2. @layout/xxx 或 @drawable/xxx 或 @mipmap/xxx 引用
    const resRefRegex = /@(layout|drawable|mipmap|menu|navigation|xml)\/([A-Za-z0-9_]+)/g;
    let refMatch: RegExpExecArray | null;
    while ((refMatch = resRefRegex.exec(line)) !== null) {
      const resType = refMatch[1].toLowerCase();
      const resName = refMatch[2];
      const resolved = index.androidResToPath.get(`${resType}:${resName}`) ?? null;
      pushImport(`@${resType}/${resName}`, resolved, resName, lineNo);
    }
  }

  return result;
}

/** 解析相对路径导入（ArkTS .ets / Dart / 其他类 ES 模块语法） */
function resolveRelativeModule(fromFile: string, specifier: string, repoFileSet: Set<string>): string | null {
  if (!specifier.startsWith('.')) return null;
  const baseDir = path.posix.dirname(fromFile);
  const joined = path.posix.normalize(path.posix.join(baseDir, specifier));
  const candidates = [
    joined,
    `${joined}.ets`,
    `${joined}.ts`,
    `${joined}.dart`,
    `${joined}/index.ets`,
    `${joined}/index.ts`,
  ];
  for (const c of candidates) {
    if (repoFileSet.has(c)) return c;
  }
  return null;
}

/** 解析 Python / Go / ArkTS / Swift / Dart 的源码依赖 */
function parseOtherLanguages(
  filePath: string,
  content: string,
  index: RepoSymbolIndex,
): TsFileAstResult {
  const result = emptyAstResult(filePath, true);
  const ext = path.extname(filePath).toLowerCase();
  const lines = content.split(/\r?\n/);
  const dedup = new Set<string>();

  const pushImport = (specifier: string, resolvedPath: string | null, name: string, lineNumber: number) => {
    if (!resolvedPath || resolvedPath === filePath || dedup.has(resolvedPath)) return;
    dedup.add(resolvedPath);
    result.imports.push({
      specifier,
      resolvedPath,
      isTypeOnly: false,
      importedNames: name ? [name] : [],
      lineNumber,
    });
  };

  if (ext === '.py') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const fromMatch = line.match(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\s+(.+)/);
      if (fromMatch) {
        const mod = fromMatch[1].replace(/^\.+/, '');
        const resolved = index.pythonModuleToPath.get(mod) ?? null;
        pushImport(mod, resolved, fromMatch[2].split(',')[0].trim(), i + 1);
        continue;
      }
      const impMatch = line.match(/^\s*import\s+([A-Za-z0-9_.]+)/);
      if (impMatch) {
        const mod = impMatch[1];
        const resolved = index.pythonModuleToPath.get(mod) ?? null;
        pushImport(mod, resolved, mod.split('.').pop() ?? mod, i + 1);
      }
    }
    return result;
  }

  if (ext === '.ets' || ext === '.dart') {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/(?:import|export)[\s\S]*?['"]([^'"]+)['"]/);
      if (!m) continue;
      const spec = m[1];
      const resolved = resolveRelativeModule(filePath, spec, index.repoFileSet);
      pushImport(spec, resolved, path.posix.basename(spec), i + 1);
    }
    return result;
  }

  if (ext === '.go') {
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/["']([^"'\s]+\/[^"'\s]+)["']/);
      if (!m) continue;
      const pkgPath = m[1];
      for (const [dir, goFiles] of index.goDirSuffixToPaths.entries()) {
        if (pkgPath.endsWith(`/${dir}`) || pkgPath === dir) {
          pushImport(pkgPath, goFiles[0], path.posix.basename(dir), i + 1);
          break;
        }
      }
    }
    return result;
  }

  // Swift：按同仓唯一类型文件短名匹配（低噪声，仅匹配唯一定义的跨文件类型名）
  if (ext === '.swift') {
    for (const [typeName, paths] of index.simpleNameToPaths.entries()) {
      if (paths.length !== 1 || typeName.length < 5) continue;
      const target = paths[0];
      if (target === filePath || !target.endsWith('.swift')) continue;
      const re = new RegExp(`\\b${typeName}\\b`);
      const idx = lines.findIndex((l) => !/^\s*\/\//.test(l) && re.test(l));
      if (idx >= 0) {
        pushImport(typeName, target, typeName, idx + 1);
      }
    }
  }

  return result;
}

/** 统一多语言依赖解析入口 */
export function parseMultiLangSource(params: {
  filePath: string;
  content: string;
  symbolIndex: RepoSymbolIndex;
}): TsFileAstResult {
  const ext = path.extname(params.filePath).toLowerCase();
  if (ext === '.kt' || ext === '.kts' || ext === '.java') {
    return parseKotlinOrJava(params.filePath, params.content, params.symbolIndex);
  }
  if (ext === '.xml') {
    return parseAndroidXml(params.filePath, params.content, params.symbolIndex);
  }
  return parseOtherLanguages(params.filePath, params.content, params.symbolIndex);
}
