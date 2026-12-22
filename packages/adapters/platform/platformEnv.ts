/**
 * 跨平台（Windows / macOS / Linux）进程环境、PATH 与可执行文件解析辅助工具
 * 解决 Windows 下的核心兼容差异：
 * 1. PATH 分隔符为 `;`（path.delimiter）且环境变量键名常为 `Path` 而非 `PATH`；
 * 2. Windows 命令行工具常以 `.exe` / `.cmd` / `.bat` 形式安装，NTFS 不依赖 POSIX 可执行位；
 * 3. Windows 后台执行子进程必须传 `windowsHide: true` 避免弹黑窗，终止进程树需调用 `taskkill /T /F`。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const IS_WINDOWS = process.platform === 'win32';

/** 在环境变量对象中安全定位实际的 PATH 键名（Windows 常见为 Path，大小写不敏感） */
export function resolvePathEnvKey(env: NodeJS.ProcessEnv): string {
  if (!IS_WINDOWS) return 'PATH';
  const found = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  return found ?? 'Path';
}

/** 合并并去重 PATH 目录，避免 Windows 出现 Path 与 PATH 双键冲突 */
export function buildMergedPathEnv(
  baseEnv: NodeJS.ProcessEnv,
  extraDirs: string[],
  extraEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv, ...(extraEnv ?? {}) };
  const pathKey = resolvePathEnvKey(merged);
  const existingRaw = merged[pathKey] ?? merged.PATH ?? merged.Path ?? '';
  const delimiter = path.delimiter;

  const entries = [
    ...existingRaw.split(delimiter).filter(Boolean),
    ...extraDirs.filter(Boolean),
  ];
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of entries) {
    const key = IS_WINDOWS ? item.trim().toLowerCase() : item.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(item.trim());
  }

  // 删除 Windows 上可能冲突的异大小写 PATH 键，仅保留单一权威键
  if (IS_WINDOWS) {
    for (const k of Object.keys(merged)) {
      if (k.toLowerCase() === 'path' && k !== pathKey) {
        delete merged[k];
      }
    }
  }
  merged[pathKey] = deduped.join(delimiter);
  return merged;
}

/** 返回当前平台常见 Git 可执行文件所在目录 */
export function getDefaultGitSearchDirs(): string[] {
  if (IS_WINDOWS) {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const home = os.homedir();
    return [
      path.join(programFiles, 'Git', 'cmd'),
      path.join(programFiles, 'Git', 'bin'),
      path.join(programFilesX86, 'Git', 'cmd'),
      path.join(localAppData, 'Programs', 'Git', 'cmd'),
      path.join(home, 'scoop', 'shims'),
      'C:\\ProgramData\\chocolatey\\bin',
    ];
  }
  return ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
}

/** 返回当前平台常见 AI CLI 工具安装目录 */
export function getDefaultCliSearchDirs(): string[] {
  const home = os.homedir();
  if (IS_WINDOWS) {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    return [
      path.join(appData, 'npm'),
      path.join(home, '.antigravity-cli', 'bin'),
      path.join(home, '.antigravity', 'bin'),
      path.join(localAppData, 'Programs', 'Antigravity', 'bin'),
      path.join(localAppData, 'Antigravity', 'bin'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.claude', 'local'),
      path.join(home, '.claude', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, 'scoop', 'shims'),
      path.join(programFiles, 'nodejs'),
      path.join(localAppData, 'Programs', 'nodejs'),
      'C:\\ProgramData\\chocolatey\\bin',
    ];
  }
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.antigravity-cli', 'bin'),
    path.join(home, '.antigravity', 'bin'),
    path.join(home, '.gemini', 'antigravity', 'bin'),
    path.join(home, 'Library', 'Application Support', 'Antigravity', 'bin'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.claude', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    '/usr/bin',
    '/bin',
  ];
}

/** 在指定 PATH 目录中跨平台解析可执行文件路径（Windows 自动尝试 .exe/.cmd/.bat/.com） */
export async function resolvePlatformExecutable(
  binaryName: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const pathKey = resolvePathEnvKey(env);
  const rawPath = env[pathKey] ?? env.PATH ?? env.Path ?? '';
  const dirs = rawPath.split(path.delimiter).filter(Boolean);

  const extensions = IS_WINDOWS
    ? ['.exe', '.cmd', '.bat', '.com', '']
    : [''];

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidateName =
        ext && !binaryName.toLowerCase().endsWith(ext) ? `${binaryName}${ext}` : binaryName;
      const full = path.join(dir, candidateName);
      try {
        const st = await fs.stat(full);
        if (!st.isFile()) continue;
        if (IS_WINDOWS || (st.mode & 0o111) !== 0) {
          return full;
        }
      } catch {
        // 继续尝试下一个候选路径
      }
    }
  }
  return null;
}

/** 判断目标可执行文件在 Windows 上是否需要通过 cmd.exe 包装执行（.cmd / .bat） */
export function isWindowsBatchFile(binaryPath: string): boolean {
  if (!IS_WINDOWS) return false;
  const lower = binaryPath.toLowerCase();
  return lower.endsWith('.cmd') || lower.endsWith('.bat');
}

/** 对 cmd.exe 参数做安全引用，防止空格、引号或特殊字符破坏参数边界 */
export function quoteWindowsCmdArg(arg: string): string {
  if (!arg) return '""';
  const escaped = arg.replace(/"/g, '""');
  return `"${escaped}"`;
}

/** 构造跨平台 spawn 所需的实际命令与参数（处理 Windows .cmd/.bat 包装脚本，不改变 POSIX 行为） */
export function buildSpawnInvocation(
  binaryPath: string,
  args: string[],
): { command: string; args: string[]; verbatimArgs: boolean } {
  if (isWindowsBatchFile(binaryPath)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const cmdLine = [quoteWindowsCmdArg(binaryPath), ...args.map(quoteWindowsCmdArg)].join(' ');
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      verbatimArgs: true,
    };
  }
  return { command: binaryPath, args, verbatimArgs: false };
}

/** 跨平台可靠终止子进程树（Windows 下清理 cmd.exe 派生的所有孙进程） */
export function terminateProcessTree(pid: number | undefined, fallbackKill: () => void): void {
  if (IS_WINDOWS && typeof pid === 'number' && pid > 0) {
    execFile(
      'taskkill',
      ['/pid', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: 5_000 },
      () => {
        fallbackKill();
      },
    );
    return;
  }
  fallbackKill();
}

/** 跨平台路径归一化比较（Windows 忽略盘符与路径大小写差异） */
export function normalizePathForKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return IS_WINDOWS ? resolved.toLowerCase() : resolved;
}
