/**
 * 多语言代码语法高亮引擎（基于 lowlight / highlight.js 静态 HAST 节点树）
 * 核心原则：
 * 1. 纯结构化 Token 输出（SyntaxSegment[]），由 React 直接渲染 <span>，严禁 dangerouslySetInnerHTML。
 * 2. 覆盖 Web/全栈、Android/KMP、iOS、鸿蒙 ArkTS、微信小程序、Shader 与后端/运维常见语言，并支持特殊文件名与 Shebang 识别。
 * 3. Diff Hunk 按旧侧（context+del）与新侧（context+add）分别整体词法分析再按换行切分，保证多行注释/多行字符串跨行准确且互不污染。
 */
import { common, createLowlight } from 'lowlight';
import cmake from 'highlight.js/lib/languages/cmake';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import glsl from 'highlight.js/lib/languages/glsl';
import groovy from 'highlight.js/lib/languages/groovy';
import nginx from 'highlight.js/lib/languages/nginx';
import powershell from 'highlight.js/lib/languages/powershell';
import properties from 'highlight.js/lib/languages/properties';
import protobuf from 'highlight.js/lib/languages/protobuf';
import type { DiffLine } from '@core/domain/types';

export interface DetectedLanguage {
  /** 注册到 lowlight 的语法 ID；null 表示纯文本不做词法着色 */
  id: string | null;
  /** 工具栏展示的友好语言名称 */
  label: string;
}

export interface SyntaxSegment {
  text: string;
  /** 语义化的 hljs-* 类名集合，样式全部绑定 tokens.css 中的 --syn-* 变量 */
  className?: string;
}

export interface HighlightedHunkResult {
  oldSideByLineIndex: Map<number, SyntaxSegment[]>;
  newSideByLineIndex: Map<number, SyntaxSegment[]>;
}

/** 防止压缩打包后的单行超长 JS/JSON 拖慢渲染 */
const MAX_LINE_HIGHLIGHT_CHARS = 1500;
const MAX_SIDE_HIGHLIGHT_CHARS = 120_000;

const lowlight = createLowlight({
  ...common,
  cmake,
  dart,
  dockerfile,
  glsl,
  groovy,
  nginx,
  powershell,
  properties,
  protobuf,
});

/** 精确文件名（小写）映射 */
const EXACT_FILENAME_MAP: Record<string, DetectedLanguage> = {
  dockerfile: { id: 'dockerfile', label: 'Dockerfile' },
  makefile: { id: 'makefile', label: 'Makefile' },
  gnumakefile: { id: 'makefile', label: 'Makefile' },
  'cmakelists.txt': { id: 'cmake', label: 'CMake' },
  podfile: { id: 'ruby', label: 'Podfile (Ruby)' },
  gemfile: { id: 'ruby', label: 'Gemfile (Ruby)' },
  fastfile: { id: 'ruby', label: 'Fastfile (Ruby)' },
  appfile: { id: 'ruby', label: 'Appfile (Ruby)' },
  rakefile: { id: 'ruby', label: 'Rakefile' },
  vagrantfile: { id: 'ruby', label: 'Ruby' },
  jenkinsfile: { id: 'groovy', label: 'Groovy' },
  'build.gradle': { id: 'groovy', label: 'Gradle (Groovy)' },
  'settings.gradle': { id: 'groovy', label: 'Gradle (Groovy)' },
  'build.gradle.kts': { id: 'kotlin', label: 'Gradle KTS' },
  'settings.gradle.kts': { id: 'kotlin', label: 'Gradle KTS' },
  'gradle.properties': { id: 'properties', label: 'Properties' },
  'local.properties': { id: 'properties', label: 'Properties' },
  'nginx.conf': { id: 'nginx', label: 'Nginx' },
  '.editorconfig': { id: 'ini', label: 'INI' },
  '.npmrc': { id: 'ini', label: 'INI' },
  '.env': { id: 'ini', label: 'Env' },
  '.bashrc': { id: 'bash', label: 'Shell' },
  '.zshrc': { id: 'bash', label: 'Shell' },
  '.bash_profile': { id: 'bash', label: 'Shell' },
  '.profile': { id: 'bash', label: 'Shell' },
  '.eslintrc': { id: 'json', label: 'JSON' },
  '.prettierrc': { id: 'json', label: 'JSON' },
  '.babelrc': { id: 'json', label: 'JSON' },
  '.gitignore': { id: 'ini', label: 'Ignore' },
  '.dockerignore': { id: 'ini', label: 'Ignore' },
  'package.json': { id: 'json', label: 'JSON' },
  'tsconfig.json': { id: 'json', label: 'JSON' },
};

/** 扩展名（不含点号、小写）映射 */
const EXTENSION_MAP: Record<string, DetectedLanguage> = {
  // Web / 前端 / 鸿蒙 / 小程序
  ts: { id: 'typescript', label: 'TypeScript' },
  tsx: { id: 'typescript', label: 'TSX' },
  mts: { id: 'typescript', label: 'TypeScript' },
  cts: { id: 'typescript', label: 'TypeScript' },
  ets: { id: 'typescript', label: 'ArkTS' },
  js: { id: 'javascript', label: 'JavaScript' },
  jsx: { id: 'javascript', label: 'JSX' },
  mjs: { id: 'javascript', label: 'JavaScript' },
  cjs: { id: 'javascript', label: 'JavaScript' },
  wxs: { id: 'javascript', label: 'WXS' },
  vue: { id: 'xml', label: 'Vue' },
  svelte: { id: 'xml', label: 'Svelte' },
  astro: { id: 'xml', label: 'Astro' },
  html: { id: 'xml', label: 'HTML' },
  htm: { id: 'xml', label: 'HTML' },
  xml: { id: 'xml', label: 'XML' },
  svg: { id: 'xml', label: 'SVG' },
  wxml: { id: 'xml', label: 'WXML' },
  axml: { id: 'xml', label: 'AXML' },
  swan: { id: 'xml', label: 'XML' },
  ttml: { id: 'xml', label: 'XML' },
  xaml: { id: 'xml', label: 'XAML' },
  plist: { id: 'xml', label: 'Plist' },
  css: { id: 'css', label: 'CSS' },
  wxss: { id: 'css', label: 'WXSS' },
  acss: { id: 'css', label: 'ACSS' },
  qss: { id: 'css', label: 'CSS' },
  scss: { id: 'scss', label: 'SCSS' },
  sass: { id: 'scss', label: 'Sass' },
  less: { id: 'less', label: 'Less' },
  json: { id: 'json', label: 'JSON' },
  jsonc: { id: 'json', label: 'JSONC' },
  json5: { id: 'json', label: 'JSON5' },
  arb: { id: 'json', label: 'JSON' },

  // Android / iOS / Flutter / Graphics
  kt: { id: 'kotlin', label: 'Kotlin' },
  kts: { id: 'kotlin', label: 'Kotlin Script' },
  java: { id: 'java', label: 'Java' },
  swift: { id: 'swift', label: 'Swift' },
  m: { id: 'objectivec', label: 'Objective-C' },
  mm: { id: 'objectivec', label: 'Objective-C++' },
  groovy: { id: 'groovy', label: 'Groovy' },
  gradle: { id: 'groovy', label: 'Gradle' },
  dart: { id: 'dart', label: 'Dart' },
  glsl: { id: 'glsl', label: 'GLSL' },
  vert: { id: 'glsl', label: 'GLSL (Vertex)' },
  frag: { id: 'glsl', label: 'GLSL (Fragment)' },
  vsh: { id: 'glsl', label: 'GLSL (Vertex)' },
  fsh: { id: 'glsl', label: 'GLSL (Fragment)' },
  geom: { id: 'glsl', label: 'GLSL' },
  comp: { id: 'glsl', label: 'GLSL' },
  shader: { id: 'glsl', label: 'Shader' },
  hlsl: { id: 'glsl', label: 'HLSL' },
  metal: { id: 'cpp', label: 'Metal' },

  // 后端 / 系统 / 脚本 / 数据 / 运维
  py: { id: 'python', label: 'Python' },
  pyi: { id: 'python', label: 'Python' },
  pyw: { id: 'python', label: 'Python' },
  go: { id: 'go', label: 'Go' },
  rs: { id: 'rust', label: 'Rust' },
  c: { id: 'c', label: 'C' },
  cpp: { id: 'cpp', label: 'C++' },
  cc: { id: 'cpp', label: 'C++' },
  cxx: { id: 'cpp', label: 'C++' },
  hpp: { id: 'cpp', label: 'C++ Header' },
  hh: { id: 'cpp', label: 'C++ Header' },
  hxx: { id: 'cpp', label: 'C++ Header' },
  cs: { id: 'csharp', label: 'C#' },
  php: { id: 'php', label: 'PHP' },
  rb: { id: 'ruby', label: 'Ruby' },
  rake: { id: 'ruby', label: 'Ruby' },
  gemspec: { id: 'ruby', label: 'Ruby' },
  lua: { id: 'lua', label: 'Lua' },
  pl: { id: 'perl', label: 'Perl' },
  pm: { id: 'perl', label: 'Perl' },
  r: { id: 'r', label: 'R' },
  sql: { id: 'sql', label: 'SQL' },
  graphql: { id: 'graphql', label: 'GraphQL' },
  gql: { id: 'graphql', label: 'GraphQL' },
  proto: { id: 'protobuf', label: 'Protobuf' },
  yml: { id: 'yaml', label: 'YAML' },
  yaml: { id: 'yaml', label: 'YAML' },
  toml: { id: 'ini', label: 'TOML' },
  ini: { id: 'ini', label: 'INI' },
  cfg: { id: 'ini', label: 'Config' },
  conf: { id: 'ini', label: 'Config' },
  properties: { id: 'properties', label: 'Properties' },
  sh: { id: 'bash', label: 'Shell' },
  bash: { id: 'bash', label: 'Bash' },
  zsh: { id: 'bash', label: 'Zsh' },
  fish: { id: 'bash', label: 'Shell' },
  ps1: { id: 'powershell', label: 'PowerShell' },
  dockerfile: { id: 'dockerfile', label: 'Dockerfile' },
  mk: { id: 'makefile', label: 'Makefile' },
  cmake: { id: 'cmake', label: 'CMake' },
  nginx: { id: 'nginx', label: 'Nginx' },
  md: { id: 'markdown', label: 'Markdown' },
  mdx: { id: 'markdown', label: 'MDX' },
  markdown: { id: 'markdown', label: 'Markdown' },
  diff: { id: 'diff', label: 'Diff' },
  patch: { id: 'diff', label: 'Patch' },
};

const OBJC_HEADER_HINT = /(@interface|@implementation|@protocol|@property|#import\s|NS_ASSUME_NONNULL)/;

function detectFromContent(sampleLines?: string[]): DetectedLanguage | null {
  if (!sampleLines || sampleLines.length === 0) return null;
  const firstNonEmpty = sampleLines.find((line) => line.trim().length > 0)?.trim() ?? '';
  if (!firstNonEmpty) return null;

  if (firstNonEmpty.startsWith('#!')) {
    const lower = firstNonEmpty.toLowerCase();
    if (lower.includes('python')) return { id: 'python', label: 'Python' };
    if (lower.includes('node') || lower.includes('deno') || lower.includes('bun')) {
      return { id: 'javascript', label: 'JavaScript' };
    }
    if (lower.includes('bash') || lower.includes('zsh') || lower.endsWith('/sh') || lower.includes(' sh')) {
      return { id: 'bash', label: 'Shell' };
    }
    if (lower.includes('ruby')) return { id: 'ruby', label: 'Ruby' };
    if (lower.includes('perl')) return { id: 'perl', label: 'Perl' };
  }

  const headLower = firstNonEmpty.toLowerCase();
  if (headLower.startsWith('<?xml')) return { id: 'xml', label: 'XML' };
  if (headLower.startsWith('<!doctype html') || headLower.startsWith('<html')) {
    return { id: 'xml', label: 'HTML' };
  }
  return null;
}

/**
 * 根据文件路径（优先特殊文件名 -> 复合后缀 -> 扩展名 -> .h 语境/Shebang 内容）识别代码语言。
 */
export function detectCodeLanguage(filePath: string, sampleLines?: string[]): DetectedLanguage {
  const normalized = filePath.replace(/\\/g, '/');
  const baseName = normalized.split('/').pop() ?? normalized;
  const lowerBase = baseName.toLowerCase();

  // 1. 精确文件名命中
  const exact = EXACT_FILENAME_MAP[lowerBase];
  if (exact) return exact;

  // 2. 常见前缀/复合命名命中（Dockerfile.prod / .env.local / *.gradle.kts / *.pbxproj 等）
  if (lowerBase.startsWith('dockerfile.')) {
    return { id: 'dockerfile', label: 'Dockerfile' };
  }
  if (lowerBase.startsWith('.env.')) {
    return { id: 'ini', label: 'Env' };
  }
  if (lowerBase.endsWith('.gradle.kts')) {
    return { id: 'kotlin', label: 'Gradle KTS' };
  }
  if (lowerBase.endsWith('.d.ts')) {
    return { id: 'typescript', label: 'TypeScript (d.ts)' };
  }
  if (lowerBase.endsWith('.podspec')) {
    return { id: 'ruby', label: 'Podspec (Ruby)' };
  }

  // 3. 扩展名命中
  const dotIdx = lowerBase.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < lowerBase.length - 1) {
    const ext = lowerBase.slice(dotIdx + 1);
    if (ext === 'h') {
      const joined = (sampleLines ?? []).slice(0, 60).join('\n');
      if (OBJC_HEADER_HINT.test(joined)) {
        return { id: 'objectivec', label: 'Objective-C' };
      }
      return { id: 'cpp', label: 'C/C++ Header' };
    }
    const byExt = EXTENSION_MAP[ext];
    if (byExt) return byExt;
  }

  // 4. 内容特征（Shebang / XML 声明）兜底
  const byContent = detectFromContent(sampleLines);
  if (byContent) return byContent;

  return { id: null, label: 'Plain Text' };
}

interface HastNodeLike {
  type: string;
  value?: string;
  properties?: { className?: string[] | string };
  children?: HastNodeLike[];
}

function mergeClassName(parent?: string, own?: string[] | string): string | undefined {
  const ownClasses = Array.isArray(own) ? own : typeof own === 'string' ? own.split(/\s+/) : [];
  const filtered = ownClasses.filter((cls) => cls.startsWith('hljs-') || cls.endsWith('_'));
  if (filtered.length === 0) return parent;
  return filtered.join(' ');
}

/**
 * 将 lowlight 返回的 HAST 树按换行符精准切分为逐行 SyntaxSegment[][]，
 * 保留跨行 Token（例如多行注释、多行模板字符串）的语义类名。
 */
function flattenHastToLines(root: HastNodeLike, expectedLineCount: number): SyntaxSegment[][] {
  const lines: SyntaxSegment[][] = [[]];

  const pushSegment = (text: string, className?: string) => {
    if (!text) return;
    const currentLine = lines[lines.length - 1];
    const prev = currentLine[currentLine.length - 1];
    if (prev && prev.className === className) {
      prev.text += text;
    } else {
      currentLine.push(className ? { text, className } : { text });
    }
  };

  const walk = (node: HastNodeLike, inheritedClass?: string) => {
    if (node.type === 'text' && typeof node.value === 'string') {
      const parts = node.value.split('\n');
      for (let i = 0; i < parts.length; i += 1) {
        if (i > 0) lines.push([]);
        pushSegment(parts[i], inheritedClass);
      }
      return;
    }
    if (node.type === 'element' || node.type === 'root') {
      const nextClass =
        node.type === 'element' ? mergeClassName(inheritedClass, node.properties?.className) : inheritedClass;
      for (const child of node.children ?? []) {
        walk(child, nextClass);
      }
    }
  };

  walk(root);

  while (lines.length < expectedLineCount) {
    lines.push([]);
  }
  return lines.slice(0, expectedLineCount);
}

/**
 * 对连续文本行执行一次整体词法分析并拆分回逐行 Token，自动保护超长压缩行与总量上限。
 */
export function highlightLinesByLanguage(
  languageId: string | null,
  lines: string[],
): SyntaxSegment[][] {
  if (lines.length === 0) return [];
  if (!languageId) {
    return lines.map((line) => (line ? [{ text: line }] : []));
  }

  let totalChars = 0;
  const oversizedIndexes = new Set<number>();
  const sanitizedLines = lines.map((line, idx) => {
    if (line.length > MAX_LINE_HIGHLIGHT_CHARS) {
      oversizedIndexes.add(idx);
      return '';
    }
    totalChars += line.length + 1;
    return line;
  });

  if (totalChars > MAX_SIDE_HIGHLIGHT_CHARS) {
    return lines.map((line) => (line ? [{ text: line }] : []));
  }

  try {
    const root = lowlight.highlight(languageId, sanitizedLines.join('\n')) as unknown as HastNodeLike;
    const tokenized = flattenHastToLines(root, lines.length);
    for (const idx of oversizedIndexes) {
      tokenized[idx] = lines[idx] ? [{ text: lines[idx] }] : [];
    }
    return tokenized;
  } catch {
    // 任意未注册语言或异常输入安全退回纯文本，不阻断代码阅读
    return lines.map((line) => (line ? [{ text: line }] : []));
  }
}

/**
 * 对单个 Diff Hunk 分别执行旧侧（context+del）与新侧（context+add）整体语法高亮，
 * 避免被删除行中未闭合的多行注释或引号污染新增行着色。
 */
export function highlightDiffHunkLines(
  languageId: string | null,
  lines: DiffLine[],
): HighlightedHunkResult {
  const oldIndices: number[] = [];
  const oldTexts: string[] = [];
  const newIndices: number[] = [];
  const newTexts: string[] = [];

  lines.forEach((line, idx) => {
    if (line.type === 'context' || line.type === 'del') {
      oldIndices.push(idx);
      oldTexts.push(line.content);
    }
    if (line.type === 'context' || line.type === 'add') {
      newIndices.push(idx);
      newTexts.push(line.content);
    }
  });

  const oldHighlighted = highlightLinesByLanguage(languageId, oldTexts);
  const newHighlighted = highlightLinesByLanguage(languageId, newTexts);

  const oldSideByLineIndex = new Map<number, SyntaxSegment[]>();
  const newSideByLineIndex = new Map<number, SyntaxSegment[]>();

  oldIndices.forEach((lineIdx, i) => {
    oldSideByLineIndex.set(lineIdx, oldHighlighted[i] ?? []);
  });
  newIndices.forEach((lineIdx, i) => {
    newSideByLineIndex.set(lineIdx, newHighlighted[i] ?? []);
  });

  return { oldSideByLineIndex, newSideByLineIndex };
}
