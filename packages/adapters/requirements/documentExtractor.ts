/**
 * 本地需求文档「全格式 + 文件夹递归」智能抽取器（零额外 npm 依赖）
 * 核心原则：接受任何格式与任意嵌套文件夹，永不因格式未知而拒绝；
 * 能抽取纯文本/表格/PPT/导图/PDF/图片 OCR 的全部自动抽取内嵌，其余任意格式保留绝对路径与元信息交由本机 CLI 自主读取。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PickedRequirementFile } from '@core/domain/types';

const execFileAsync = promisify(execFile);

const MAX_DIRECT_READ_BYTES = 25 * 1024 * 1024; // 25 MB 文本/解析上限，超出则按路径引用交给 CLI
const MAX_EXTRACTED_CHARS_PER_FILE = 80_000;
const MAX_FOLDER_DEPTH = 8;
const MAX_FILES_PER_BATCH = 80;

const IGNORED_DIR_NAMES = new Set([
  '.git',
  '.svn',
  '.hg',
  'node_modules',
  '__MACOSX',
  '.idea',
  '.vscode',
  '.gradle',
  'build',
  'dist',
  'out',
  'target',
  '.next',
  '.nuxt',
  'Pods',
]);

const IGNORED_FILE_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

const DIRECT_TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.csv',
  '.tsv',
  '.xml',
  '.svg',
  '.drawio',
  '.puml',
  '.plantuml',
  '.mmd',
  '.mermaid',
  '.sql',
  '.proto',
  '.graphql',
  '.gql',
  '.ini',
  '.toml',
  '.conf',
  '.properties',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.kt',
  '.kts',
  '.java',
  '.swift',
  '.m',
  '.mm',
  '.h',
  '.c',
  '.cpp',
  '.py',
  '.go',
  '.rs',
  '.rb',
  '.php',
  '.sh',
  '.zsh',
  '.css',
  '.scss',
  '.less',
  '.vue',
  '.ets',
  '.wxml',
  '.wxss',
  '.log',
]);

const TEXTUTIL_EXTENSIONS = new Set([
  '.docx',
  '.doc',
  '.rtf',
  '.odt',
  '.html',
  '.htm',
  '.webarchive',
  '.wordml',
]);

const ZIP_DOC_EXTENSIONS = new Set(['.xlsx', '.pptx', '.xmind', '.ods', '.odp', '.epub']);

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.heic',
  '.heif',
  '.bmp',
  '.tif',
  '.tiff',
]);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function normalizeAndClip(raw: string): { content: string; warning?: string } {
  const cleaned = raw.replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
  if (cleaned.length > MAX_EXTRACTED_CHARS_PER_FILE) {
    return {
      content: `${cleaned.slice(0, MAX_EXTRACTED_CHARS_PER_FILE)}\n\n[单文件正文超出 ${MAX_EXTRACTED_CHARS_PER_FILE.toLocaleString()} 字符上限，已截断；完整内容本机 CLI 可按路径直读]`,
      warning: `单文件较长（原 ${cleaned.length.toLocaleString()} 字），已截取前 ${MAX_EXTRACTED_CHARS_PER_FILE.toLocaleString()} 字`,
    };
  }
  return { content: cleaned };
}

let cachedHasXcodeClt: boolean | null = null;
async function hasMacXcodeClt(): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  if (cachedHasXcodeClt !== null) return cachedHasXcodeClt;
  try {
    await execFileAsync('/usr/bin/xcode-select', ['-p'], { timeout: 3_000 });
    cachedHasXcodeClt = true;
  } catch {
    cachedHasXcodeClt = false;
  }
  return cachedHasXcodeClt;
}

async function extractWithMacTextutil(filePath: string): Promise<string> {
  const { stdout } = await execFileAsync(
    '/usr/bin/textutil',
    ['-convert', 'txt', '-stdout', filePath],
    {
      timeout: 20_000,
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  return stdout;
}

/** 使用系统 python3 标准库解析 .xlsx / .pptx / .xmind / .ods / .odp / .epub，零第三方依赖 */
async function extractZipOfficeOrMindmap(filePath: string, ext: string): Promise<string> {
  const pyScript = `
import sys, json, re, zipfile
import xml.etree.ElementTree as ET

path = sys.argv[1]
ext = sys.argv[2].lower()

def strip_ns(tag):
    return tag.split('}', 1)[-1] if '}' in tag else tag

with zipfile.ZipFile(path, 'r') as zf:
    names = zf.namelist()
    out = []

    if ext == '.xlsx':
        shared = []
        if 'xl/sharedStrings.xml' in names:
            root = ET.fromstring(zf.read('xl/sharedStrings.xml'))
            for si in root:
                if strip_ns(si.tag) == 'si':
                    texts = [el.text or '' for el in si.iter() if strip_ns(el.tag) == 't']
                    shared.append(''.join(texts))
        sheets = sorted([n for n in names if n.startswith('xl/worksheets/sheet') and n.endswith('.xml')])
        for idx, sname in enumerate(sheets, 1):
            root = ET.fromstring(zf.read(sname))
            rows_out = []
            for row in root.iter():
                if strip_ns(row.tag) != 'row':
                    continue
                vals = []
                for c in row:
                    if strip_ns(c.tag) != 'c':
                        continue
                    ctype = c.attrib.get('t', '')
                    val = ''
                    if ctype == 'inlineStr':
                        val = ''.join(el.text or '' for el in c.iter() if strip_ns(el.tag) == 't')
                    else:
                        v_el = next((el for el in c if strip_ns(el.tag) == 'v'), None)
                        if v_el is not None and v_el.text is not None:
                            if ctype == 's':
                                try:
                                    val = shared[int(v_el.text)]
                                except Exception:
                                    val = v_el.text
                            else:
                                val = v_el.text
                    if val != '':
                        vals.append(val.replace('\\n', ' ').strip())
                if vals:
                    rows_out.append(' | '.join(vals))
            if rows_out:
                out.append(f'### Sheet {idx} ({sname})\\n' + '\\n'.join(rows_out))

    elif ext == '.pptx':
        slides = sorted(
            [n for n in names if re.match(r'^ppt/slides/slide\\d+\\.xml$', n)],
            key=lambda x: int(re.search(r'(\\d+)', x).group(1))
        )
        for idx, sname in enumerate(slides, 1):
            root = ET.fromstring(zf.read(sname))
            paras = []
            for p in root.iter():
                if strip_ns(p.tag) == 'p':
                    line = ''.join(el.text or '' for el in p.iter() if strip_ns(el.tag) == 't').strip()
                    if line:
                        paras.append(line)
            if paras:
                out.append(f'### Slide {idx}\\n' + '\\n'.join(paras))

    elif ext == '.xmind':
        if 'content.json' in names:
            data = json.loads(zf.read('content.json').decode('utf-8', errors='replace'))
            def walk_topic(topic, depth=0):
                title = (topic.get('title') or '').strip()
                lines = []
                if title:
                    lines.append('  ' * depth + '- ' + title)
                notes = topic.get('notes', {}).get('plain', {}).get('content', '')
                if notes:
                    lines.append('  ' * (depth + 1) + '[备注] ' + str(notes).strip())
                children = topic.get('children', {})
                for group in children.values():
                    if isinstance(group, list):
                        for ch in group:
                            lines.extend(walk_topic(ch, depth + 1))
                return lines
            for idx, sheet in enumerate(data if isinstance(data, list) else [data], 1):
                stitle = sheet.get('title') or f'画布 {idx}'
                root_topic = sheet.get('rootTopic') or {}
                lines = walk_topic(root_topic, 0)
                if lines:
                    out.append(f'### {stitle}\\n' + '\\n'.join(lines))
        elif 'content.xml' in names:
            root = ET.fromstring(zf.read('content.xml'))
            titles = [el.text.strip() for el in root.iter() if strip_ns(el.tag) == 'title' and el.text and el.text.strip()]
            out.append('\\n'.join('- ' + t for t in titles))

    elif ext in ('.ods', '.odp'):
        if 'content.xml' in names:
            root = ET.fromstring(zf.read('content.xml'))
            lines = [''.join(el.itertext()).strip() for el in root.iter() if strip_ns(el.tag) == 'p']
            out.append('\\n'.join(l for l in lines if l))

    elif ext == '.epub':
        htmls = sorted([n for n in names if n.lower().endswith(('.xhtml', '.html', '.htm'))])
        for h in htmls[:50]:
            txt = zf.read(h).decode('utf-8', errors='replace')
            txt = re.sub(r'<script[\\s\\S]*?</script>|<style[\\s\\S]*?</style>', ' ', txt, flags=re.I)
            txt = re.sub(r'<[^>]+>', ' ', txt)
            txt = re.sub(r'\\s+', ' ', txt).strip()
            if txt:
                out.append(txt)

print('\\n\\n'.join(out))
`;
  const { stdout } = await execFileAsync('python3', ['-c', pyScript, filePath, ext], {
    timeout: 20_000,
    maxBuffer: 20 * 1024 * 1024,
  });
  return stdout;
}

/** 使用 macOS 原生 Vision OCR 识别图片原型/需求截图中的中英文文字 */
async function extractImageOcrText(filePath: string): Promise<{ text: string; warning?: string }> {
  if (!(await hasMacXcodeClt())) {
    return {
      text: '',
      warning: '未启用本地图片 OCR，已保留原图路径供本机 CLI 直接参考',
    };
  }
  const swiftCode = `
import Foundation
import Vision
import ImageIO

let args = CommandLine.arguments
guard args.count > 1 else { exit(1) }
let url = URL(fileURLWithPath: args[1])
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
  exit(2)
}

var recognized: [String] = []
let req = VNRecognizeTextRequest { request, _ in
  guard let obs = request.results as? [VNRecognizedTextObservation] else { return }
  for item in obs {
    if let top = item.topCandidates(1).first {
      recognized.append(top.string)
    }
  }
}
req.recognitionLevel = .accurate
req.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
req.usesLanguageCorrection = true

let handler = VNImageRequestHandler(cgImage: cgImg, options: [:])
try? handler.perform([req])
print(recognized.joined(separator: "\\n"))
`;
  try {
    const { stdout } = await execFileAsync('/usr/bin/swift', ['-e', swiftCode, filePath], {
      timeout: 25_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    const text = stdout.trim();
    if (text) {
      return { text };
    }
    return {
      text: '',
      warning: '图片中未识别出文字（可能为纯视觉示意图），已保留原图路径供本机 CLI 参考',
    };
  } catch {
    return {
      text: '',
      warning: '图片 OCR 未提取到文本，已保留原图路径供本机 CLI 直接参考',
    };
  }
}

async function extractPdfText(filePath: string): Promise<{ text: string; warning?: string }> {
  if (await hasMacXcodeClt()) {
    try {
      const swiftCode = `
import Foundation
import PDFKit
let args = CommandLine.arguments
guard args.count > 1 else { exit(1) }
let url = URL(fileURLWithPath: args[1])
guard let doc = PDFDocument(url: url) else { exit(2) }
var out: [String] = []
for idx in 0..<doc.pageCount {
  if let page = doc.page(at: idx), let txt = page.string {
    let trimmed = txt.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty {
      out.append("--- Page \\(idx + 1) ---\\n" + trimmed)
    }
  }
}
print(out.joined(separator: "\\n\\n"))
`;
      const { stdout } = await execFileAsync('/usr/bin/swift', ['-e', swiftCode, filePath], {
        timeout: 25_000,
        maxBuffer: 20 * 1024 * 1024,
      });
      if (stdout.trim()) {
        return { text: stdout };
      }
      return {
        text: '',
        warning: '该 PDF 未检测到内嵌文字（可能为扫描件），已保留文件路径供本机 CLI 读取',
      };
    } catch {
      // 回退 Python 尝试
    }
  }

  try {
    const pyCode = [
      'import sys',
      'p = sys.argv[1]',
      'txt = ""',
      'try:',
      '    import fitz',
      '    doc = fitz.open(p)',
      '    txt = "\\n\\n".join(page.get_text() for page in doc)',
      'except Exception:',
      '    try:',
      '        from pypdf import PdfReader',
      '        r = PdfReader(p)',
      '        txt = "\\n\\n".join((page.extract_text() or "") for page in r.pages)',
      '    except Exception:',
      '        sys.exit(3)',
      'print(txt)',
    ].join('\n');
    const { stdout } = await execFileAsync('python3', ['-c', pyCode, filePath], {
      timeout: 20_000,
      maxBuffer: 20 * 1024 * 1024,
    });
    if (stdout.trim()) {
      return { text: stdout };
    }
  } catch {
    // 忽略回退失败
  }

  return {
    text: '',
    warning: '未能直接抽取该 PDF 文本，已保留文件路径供本机 CLI 读取',
  };
}

/** 读取并抽取单个本地需求文件（支持任何格式，绝不因未知格式报错拒绝） */
export async function extractRequirementDocumentFile(
  filePath: string,
  displayNameOverride?: string,
): Promise<PickedRequirementFile> {
  const resolved = path.resolve(filePath);
  const st = await fs.lstat(resolved);
  if (!st.isFile()) {
    throw new Error(`不是有效文件：${path.basename(resolved)}`);
  }

  const fileName = displayNameOverride || path.basename(resolved);
  const ext = path.extname(resolved).toLowerCase();
  const format = ext ? ext.slice(1) : 'file';

  // 超大文件不强读进内存，保留路径与元信息交给本机 CLI 自主按需读取
  if (st.size > MAX_DIRECT_READ_BYTES) {
    const refContent = `[大型需求文件引用]\n文件：${fileName}\n格式：${format}\n体积：${formatBytes(st.size)}\n本地路径：${resolved}\n说明：文件超过 25MB，请本机 CLI 按需抽读关键内容。`;
    return {
      fileName,
      filePath: resolved,
      format,
      charCount: refContent.length,
      content: refContent,
      warning: `文件较大 (${formatBytes(st.size)})，已以路径引用方式交给 CLI`,
    };
  }

  // Layer 1：已知纯文本 / 代码 / 标记 / 图表源码
  if (DIRECT_TEXT_EXTENSIONS.has(ext)) {
    const raw = await fs.readFile(resolved, 'utf8');
    const { content, warning } = normalizeAndClip(raw);
    return {
      fileName,
      filePath: resolved,
      format,
      charCount: content.length,
      content: content || `[空文本文件：${fileName}，路径：${resolved}]`,
      warning,
    };
  }

  // Layer 2：macOS 原生 textutil 富文本 / Word / HTML
  if (TEXTUTIL_EXTENSIONS.has(ext) && process.platform === 'darwin') {
    try {
      const raw = await extractWithMacTextutil(resolved);
      const { content, warning } = normalizeAndClip(raw);
      if (content) {
        return {
          fileName,
          filePath: resolved,
          format,
          charCount: content.length,
          content,
          warning,
        };
      }
    } catch {
      // 降级到路径引用
    }
  }

  // Layer 3：Office 表格/演示文稿/思维导图/电子书（.xlsx / .pptx / .xmind / .ods / .odp / .epub）
  if (ZIP_DOC_EXTENSIONS.has(ext)) {
    try {
      const raw = await extractZipOfficeOrMindmap(resolved, ext);
      const { content, warning } = normalizeAndClip(raw);
      if (content) {
        return {
          fileName,
          filePath: resolved,
          format,
          charCount: content.length,
          content,
          warning,
        };
      }
    } catch {
      // 降级到路径引用
    }
  }

  // Layer 4：PDF 文档
  if (ext === '.pdf') {
    const { text, warning } = await extractPdfText(resolved);
    if (text.trim()) {
      const clipped = normalizeAndClip(text);
      return {
        fileName,
        filePath: resolved,
        format: 'pdf',
        charCount: clipped.content.length,
        content: clipped.content,
        warning: warning ?? clipped.warning,
      };
    }
    const refContent = `[PDF 文件引用]\n文件：${fileName}\n体积：${formatBytes(st.size)}\n本地路径：${resolved}`;
    return {
      fileName,
      filePath: resolved,
      format: 'pdf',
      charCount: refContent.length,
      content: refContent,
      warning,
    };
  }

  // Layer 5：原型图 / 截图图片（原生中英文 OCR + 保留原图绝对路径供 CLI 视觉/工具读取）
  if (IMAGE_EXTENSIONS.has(ext)) {
    const { text, warning } = await extractImageOcrText(resolved);
    const body = text
      ? `[图片原路径：${resolved}]\n[本地 OCR 识别文字]\n${text}`
      : `[图片文件引用]\n文件：${fileName}\n格式：${format}\n体积：${formatBytes(st.size)}\n本地路径：${resolved}`;
    const clipped = normalizeAndClip(body);
    return {
      fileName,
      filePath: resolved,
      format,
      charCount: clipped.content.length,
      content: clipped.content,
      warning: warning ?? clipped.warning,
    };
  }

  // Layer 6：任意未知扩展名——先尝试判断是否纯文本，否则作为任意二进制/专有格式保留路径交给本机 CLI
  const buf = await fs.readFile(resolved);
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  const hasNullByte = sample.includes(0);
  if (!hasNullByte && buf.length > 0) {
    const { content, warning } = normalizeAndClip(buf.toString('utf8'));
    if (content) {
      return {
        fileName,
        filePath: resolved,
        format,
        charCount: content.length,
        content,
        warning,
      };
    }
  }

  const fallbackRef = `[非纯文本需求文件引用]\n文件：${fileName}\n格式：${format}\n体积：${formatBytes(st.size)}\n本地路径：${resolved}\n说明：该文件为专有或二进制格式，已保留绝对路径供本机 CLI 结合工具链按需解析。`;
  return {
    fileName,
    filePath: resolved,
    format,
    charCount: fallbackRef.length,
    content: fallbackRef,
    warning: `已按「${format}」路径引用接入，将连同绝对路径交给本机 CLI 处理`,
  };
}

/** 递归收集路径列表（同时兼容单个文件、多个文件、单个或多个嵌套文件夹） */
async function collectFilesFromInputPaths(inputPaths: string[]): Promise<{
  entries: Array<{ absPath: string; displayName: string }>;
  truncatedByLimit: boolean;
}> {
  const entries: Array<{ absPath: string; displayName: string }> = [];
  const seen = new Set<string>();
  let truncatedByLimit = false;

  const walkDir = async (dirPath: string, rootLabel: string, relPrefix: string, depth: number) => {
    if (depth > MAX_FOLDER_DEPTH || entries.length >= MAX_FILES_PER_BATCH) {
      if (entries.length >= MAX_FILES_PER_BATCH) truncatedByLimit = true;
      return;
    }

    let dirents;
    try {
      dirents = await fs.readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    // 排序保证目录展示与版本复现顺序稳定
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const d of dirents) {
      if (entries.length >= MAX_FILES_PER_BATCH) {
        truncatedByLimit = true;
        return;
      }
      if (IGNORED_FILE_NAMES.has(d.name)) continue;

      const full = path.join(dirPath, d.name);
      const nextRel = relPrefix ? `${relPrefix}/${d.name}` : d.name;

      // macOS .rtfd / .pages / .numbers / .key 等包目录：若是 .rtfd 则可直接用 textutil 抽取
      if (d.isDirectory()) {
        if (IGNORED_DIR_NAMES.has(d.name)) continue;
        if (d.name.toLowerCase().endsWith('.rtfd')) {
          if (!seen.has(full)) {
            seen.add(full);
            entries.push({ absPath: full, displayName: `${rootLabel}/${nextRel}` });
          }
          continue;
        }
        await walkDir(full, rootLabel, nextRel, depth + 1);
      } else if (d.isFile()) {
        if (!seen.has(full)) {
          seen.add(full);
          entries.push({ absPath: full, displayName: `${rootLabel}/${nextRel}` });
        }
      }
    }
  };

  for (const rawPath of inputPaths) {
    if (entries.length >= MAX_FILES_PER_BATCH) {
      truncatedByLimit = true;
      break;
    }
    const resolved = path.resolve(rawPath);
    let st;
    try {
      st = await fs.lstat(resolved);
    } catch {
      continue;
    }

    if (st.isDirectory()) {
      const rootLabel = path.basename(resolved) || 'folder';
      if (resolved.toLowerCase().endsWith('.rtfd')) {
        if (!seen.has(resolved)) {
          seen.add(resolved);
          entries.push({ absPath: resolved, displayName: rootLabel });
        }
      } else {
        await walkDir(resolved, rootLabel, '', 0);
      }
    } else if (st.isFile()) {
      if (!seen.has(resolved)) {
        seen.add(resolved);
        entries.push({ absPath: resolved, displayName: path.basename(resolved) });
      }
    }
  }

  return { entries, truncatedByLimit };
}

/** 抽取任意混合路径（文件 + 文件夹递归）中的所有需求资料，并保持清晰目录层级名 */
export async function extractRequirementPaths(inputPaths: string[]): Promise<PickedRequirementFile[]> {
  const { entries, truncatedByLimit } = await collectFilesFromInputPaths(inputPaths);
  const results: PickedRequirementFile[] = [];

  for (const entry of entries) {
    try {
      // 特殊处理 macOS .rtfd 包目录
      if (entry.absPath.toLowerCase().endsWith('.rtfd') && process.platform === 'darwin') {
        const raw = await extractWithMacTextutil(entry.absPath);
        const { content, warning } = normalizeAndClip(raw);
        results.push({
          fileName: entry.displayName,
          filePath: entry.absPath,
          format: 'rtfd',
          charCount: content.length,
          content: content || `[RTFD 文档引用：${entry.absPath}]`,
          warning,
        });
        continue;
      }
      const extracted = await extractRequirementDocumentFile(entry.absPath, entry.displayName);
      results.push(extracted);
    } catch (err) {
      // 单文件读取异常绝不阻断整个文件夹导入，降级为路径引用
      const msg = err instanceof Error ? err.message : String(err);
      const fallback = `[文件引用（本地读取异常）]\n文件：${entry.displayName}\n本地路径：${entry.absPath}\n原因：${msg}`;
      results.push({
        fileName: entry.displayName,
        filePath: entry.absPath,
        format: path.extname(entry.absPath).slice(1) || 'file',
        charCount: fallback.length,
        content: fallback,
        warning: `本地抽取异常，已改为路径引用交给 CLI：${msg}`,
      });
    }
  }

  if (truncatedByLimit && results.length > 0) {
    const last = results[results.length - 1];
    last.warning = last.warning
      ? `${last.warning}；文件夹文件超过 ${MAX_FILES_PER_BATCH} 个，已截取前 ${MAX_FILES_PER_BATCH} 个`
      : `所选目录包含超过 ${MAX_FILES_PER_BATCH} 个文件，已自动加载前 ${MAX_FILES_PER_BATCH} 个`;
  }

  return results;
}
