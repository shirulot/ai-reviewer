/**
 * 本机官方 CLI 无头审查适配器（Codex CLI / Antigravity agy CLI / DeepSeek dsh CLI / Claude Code CLI）
 * 严格合规与安全原则：
 * 1. 仅调用官方公开发布的本地命令行无头接口，不抓包、不逆向网页、不抽取/转发任何登录态或 Token。
 * 2. 全部以数组参数 spawn/execFile 执行（禁止 shell 拼接），强制只读沙箱/规划模式，绝不修改目标仓库，不抢前台焦点。
 * 3. 输出必须经过 SemanticReviewPayload Zod 强校验（失败自动补 1 次纠错重试）。
 */
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  LocalCliToolId,
  LocalCliToolStatus,
  SemanticReviewPayload,
  StructuredRequirementSpec,
} from '@core/domain/types';
import { parseAndValidateSemanticJson } from '@core/merger/semanticMerger';
import { parseAndValidateRequirementSpecJson } from '@core/schema/requirementSpec';
import {
  buildMergedPathEnv,
  buildSpawnInvocation,
  getDefaultCliSearchDirs,
  IS_WINDOWS,
  resolvePlatformExecutable,
  terminateProcessTree,
} from '../platform/platformEnv';

const execFileAsync = promisify(execFile);

export interface LocalCliExecutionRequest {
  toolId: LocalCliToolId;
  binaryPath: string;
  repoPath: string;
  prompt: string;
  /** 执行权限模式：默认 read-only（初审），仅用户显式点击“使用 XX 修改”时切换为 workspace-write */
  mode?: 'read-only' | 'workspace-write';
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
}

export type LocalCliExecutorLike = (req: LocalCliExecutionRequest) => Promise<string>;

const TOOL_SPECS: Record<
  LocalCliToolId,
  {
    binaryName: string;
    displayName: string;
    group: 'primary' | 'other';
    installHint: string;
    sandboxNote: string;
    commandSummary: string;
  }
> = {
  codex: {
    binaryName: 'codex',
    displayName: 'OpenAI Codex CLI (本机官方)',
    group: 'primary',
    installHint: IS_WINDOWS
      ? 'npm i -g @openai/codex，然后在终端执行 codex login 登录'
      : 'brew install codex 或 npm i -g @openai/codex，执行 codex login 登录',
    sandboxNote: '官方只读沙箱 (--sandbox read-only) · 中等推理 (medium) · 不改仓库',
    commandSummary: 'codex exec --sandbox read-only -c model_reasoning_effort="medium" -',
  },
  agy: {
    binaryName: 'agy',
    displayName: 'Antigravity CLI (agy 本机官方)',
    group: 'primary',
    installHint: IS_WINDOWS
      ? '安装官方 Antigravity CLI 并确保 agy.exe 位于 PATH 中，然后执行 agy login 登录'
      : 'curl -fsSL https://antigravity.google/cli/install.sh | bash（默认装至 ~/.antigravity-cli/bin 或 ~/.local/bin）',
    sandboxNote: '官方无头规划模式 (--mode plan --effort medium) · 只读不写文件',
    commandSummary: 'agy --mode plan --effort medium --input-format stream-json --output-format stream-json',
  },
  dsh: {
    binaryName: 'dsh',
    displayName: 'DeepSeek CLI (dsh 本机官方)',
    group: 'primary',
    installHint: 'npm i -g @deepseek-ai/dsh，并在设置页填写 DeepSeek API Key 或导出 DEEPSEEK_API_KEY',
    sandboxNote: '官方无头只读模式 (--profile headless --permission-mode read-only) · 自动复用设置页 DeepSeek Key',
    commandSummary: 'dsh --profile headless --permission-mode read-only --approval-policy never -',
  },
  claude: {
    binaryName: 'claude',
    displayName: 'Anthropic Claude Code CLI (本机官方)',
    group: 'other',
    installHint: 'npm i -g @anthropic-ai/claude-code，执行 claude 登录',
    sandboxNote: '官方无头纯文本输出 (-p --permission-mode plan) · 只读不写文件',
    commandSummary: 'claude -p --output-format text --permission-mode plan',
  },
};

/** 探测本机已安装的官方 CLI（兼容 Windows .exe/.cmd/.bat 与 macOS/Linux 可执行文件） */
export async function detectInstalledCliTools(): Promise<LocalCliToolStatus[]> {
  const env = buildMergedPathEnv(process.env, getDefaultCliSearchDirs());
  const toolIds: LocalCliToolId[] = ['codex', 'agy', 'dsh', 'claude'];

  return Promise.all(
    toolIds.map(async (id) => {
      const spec = TOOL_SPECS[id];
      const binaryPath = await resolvePlatformExecutable(spec.binaryName, env);
      if (!binaryPath) {
        return {
          id,
          displayName: spec.displayName,
          group: spec.group,
          installed: false,
          binaryPath: null,
          version: null,
          installHint: spec.installHint,
          sandboxNote: spec.sandboxNote,
        };
      }

      let version: string | null = null;
      try {
        const inv = buildSpawnInvocation(binaryPath, ['--version']);
        const { stdout, stderr } = await execFileAsync(inv.command, inv.args, {
          env,
          timeout: 5_000,
          maxBuffer: 256 * 1024,
          windowsHide: true,
          windowsVerbatimArguments: inv.verbatimArgs,
        });
        const firstLine = (stdout || stderr).trim().split(/\r?\n/)[0] ?? '';
        version = firstLine.slice(0, 80) || '已安装';
      } catch {
        version = '已安装';
      }

      return {
        id,
        displayName: spec.displayName,
        group: spec.group,
        installed: true,
        binaryPath,
        version,
        installHint: spec.installHint,
        sandboxNote: spec.sandboxNote,
      };
    }),
  );
}

export function getLocalCliToolSpec(toolId: LocalCliToolId) {
  return TOOL_SPECS[toolId];
}

function spawnWithStdin(params: {
  binaryPath: string;
  args: string[];
  cwd: string;
  stdinText?: string;
  extraEnv?: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(new Error('用户已取消本机 CLI 审查任务'));
      return;
    }

    const inv = buildSpawnInvocation(params.binaryPath, params.args);
    const child = spawn(inv.command, inv.args, {
      cwd: params.cwd,
      env: buildMergedPathEnv(process.env, getDefaultCliSearchDirs(), {
        ...(params.extraEnv ?? {}),
        CI: '1',
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: inv.verbatimArgs,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
    };

    const killChild = () => {
      terminateProcessTree(child.pid, () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (child.exitCode === null) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 600);
      });
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      killChild();
      reject(new Error('已中止本机 CLI 审查请求'));
    };

    params.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      killChild();
      reject(new Error(`本机 CLI 审查超时（>${Math.round(params.timeoutMs / 1000)} 秒），请缩小范围或改用直连 API`));
    }, params.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`无法启动本机 CLI (${params.binaryPath}): ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code !== 0) {
        const tail = (stderr || stdout).trim().slice(-400);
        reject(new Error(`本机 CLI 执行失败 (退出码 ${code})：${tail || '请确认该 CLI 已完成官方登录'}`));
        return;
      }
      resolve({ stdout, stderr });
    });

    if (params.stdinText !== undefined) {
      child.stdin.write(params.stdinText, 'utf8');
    }
    child.stdin.end();
  });
}

/** 默认官方本机 CLI 执行器（默认只读，显式授权修改时切为工作区写入；全程后台不抢焦点） */
export async function defaultLocalCliExecutor(req: LocalCliExecutionRequest): Promise<string> {
  const isWriteMode = req.mode === 'workspace-write';
  const timeoutMs = isWriteMode ? 240_000 : 180_000;

  if (req.toolId === 'codex') {
    const outFile = path.join(
      os.tmpdir(),
      `ai-review-codex-out-${process.pid}-${crypto.randomBytes(6).toString('hex')}.txt`,
    );
    try {
      const codexArgs = isWriteMode
        ? [
            'exec',
            '--disable',
            'multi_agent',
            '-c',
            'model_reasoning_effort="medium"',
            '-c',
            'approval_policy="never"',
            '--sandbox',
            'workspace-write',
            '--skip-git-repo-check',
            '-C',
            req.repoPath,
            '-o',
            outFile,
            '-',
          ]
        : [
            'exec',
            '--disable',
            'multi_agent',
            '-c',
            'model_reasoning_effort="medium"',
            '--sandbox',
            'read-only',
            '--skip-git-repo-check',
            '-C',
            req.repoPath,
            '-o',
            outFile,
            '-',
          ];

      const { stdout } = await spawnWithStdin({
        binaryPath: req.binaryPath,
        args: codexArgs,
        cwd: req.repoPath,
        stdinText: req.prompt,
        extraEnv: req.extraEnv,
        timeoutMs,
        signal: req.signal,
      });

      let fileText = '';
      try {
        fileText = (await fs.readFile(outFile, 'utf8')).trim();
      } catch {
        fileText = '';
      }
      const raw = fileText || stdout.trim();
      if (!raw) throw new Error('Codex CLI 未返回任何内容');
      return raw;
    } finally {
      await fs.rm(outFile, { force: true }).catch(() => undefined);
    }
  }

  if (req.toolId === 'agy') {
    // 使用 Antigravity CLI 官方 stream-json 标准输入协议，避免大 Diff 触发命令行参数长度上限
    const ndjsonInput = `${JSON.stringify({ event: 'user', message: { content: req.prompt } })}\n`;
    const { stdout } = await spawnWithStdin({
      binaryPath: req.binaryPath,
      args: [
        '--mode',
        isWriteMode ? 'accept-edits' : 'plan',
        '--effort',
        'medium',
        '--print-timeout',
        isWriteMode ? '240s' : '180s',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
      ],
      cwd: req.repoPath,
      stdinText: ndjsonInput,
      extraEnv: req.extraEnv,
      timeoutMs,
      signal: req.signal,
    });
    return extractAgyStreamJsonResponse(stdout);
  }

  if (req.toolId === 'dsh') {
    try {
      const { stdout } = await spawnWithStdin({
        binaryPath: req.binaryPath,
        args: [
          '--profile',
          'headless',
          '--permission-mode',
          isWriteMode ? 'workspace-write' : 'read-only',
          '--approval-policy',
          'never',
          '-',
        ],
        cwd: req.repoPath,
        stdinText: req.prompt,
        extraEnv: req.extraEnv,
        timeoutMs,
        signal: req.signal,
      });
      if (!stdout.trim()) throw new Error('DeepSeek CLI (dsh) 未返回任何内容');
      return stdout.trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('MISSING_CREDENTIAL') || msg.includes('DEEPSEEK_API_KEY')) {
        throw new Error(
          'DeepSeek CLI (dsh) 无头模式缺少 DEEPSEEK_API_KEY：请先在「设置 → DeepSeek 直连 API」录入 Key（将自动传给 dsh），或在系统环境变量中设置 DEEPSEEK_API_KEY。',
        );
      }
      throw err;
    }
  }

  // Anthropic Claude Code CLI
  const { stdout } = await spawnWithStdin({
    binaryPath: req.binaryPath,
    args: [
      '-p',
      '--output-format',
      'text',
      '--permission-mode',
      isWriteMode ? 'acceptEdits' : 'plan',
    ],
    cwd: req.repoPath,
    stdinText: req.prompt,
    extraEnv: req.extraEnv,
    timeoutMs,
    signal: req.signal,
  });
  if (!stdout.trim()) throw new Error('Claude Code CLI 未返回任何内容');
  return stdout.trim();
}

/** 解析 Antigravity CLI (`agy --output-format stream-json`) 的 NDJSON 终端 result 事件 */
export function extractAgyStreamJsonResponse(ndjsonStdout: string): string {
  const lines = ndjsonStdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let finalResult: { status?: string; response?: string; error?: string } | null = null;
  const fallbackDeltas: string[] = [];

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as {
        event?: string;
        result?: { status?: string; response?: string; error?: string };
        step_update?: { step_type?: string; text_delta?: string };
        status?: string;
        response?: string;
        error?: string;
      };
      if (parsed.event === 'result' && parsed.result) {
        finalResult = parsed.result;
      } else if (!parsed.event && (parsed.response || parsed.error || parsed.status)) {
        // 兼容 --output-format json 单行信封
        finalResult = { status: parsed.status, response: parsed.response, error: parsed.error };
      } else if (
        parsed.event === 'step_update' &&
        parsed.step_update?.step_type === 'agent_response' &&
        typeof parsed.step_update.text_delta === 'string'
      ) {
        fallbackDeltas.push(parsed.step_update.text_delta);
      }
    } catch {
      // 跳过非 JSON 诊断行
    }
  }

  if (finalResult) {
    if (finalResult.status && finalResult.status !== 'SUCCESS') {
      throw new Error(`Antigravity CLI (agy) 返回失败状态 (${finalResult.status})：${finalResult.error || '请确认已执行 agy login 登录'}`);
    }
    const text = (finalResult.response ?? '').trim();
    if (text) return text;
  }

  const joined = fallbackDeltas.join('').trim();
  if (joined) return joined;

  const trimmed = ndjsonStdout.trim();
  if (trimmed) return trimmed;
  throw new Error('Antigravity CLI (agy) 未返回有效审查内容');
}

/** 统一执行本机官方 CLI 结构化语义审查（含 1 次 Zod 格式纠错重试） */
export async function executeLocalCliStructuredReview(params: {
  toolId: LocalCliToolId;
  binaryPath: string;
  repoPath: string;
  systemPrompt: string;
  userPrompt: string;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  executor?: LocalCliExecutorLike;
}): Promise<{ payload: SemanticReviewPayload; attempts: number }> {
  const executor = params.executor ?? defaultLocalCliExecutor;
  const basePrompt = `${params.systemPrompt}\n\n重要执行约束：\n1. 请仅基于下方提供的 Diff 与元数据进行语义代码审查，不要修改任何仓库文件。\n2. 最终回复请仅输出严格符合 SemanticReviewPayload v1.0 的单个 JSON 对象。\n\n${params.userPrompt}`;

  let lastError = '';
  let lastRaw = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const prompt =
      attempt === 1
        ? basePrompt
        : `${basePrompt}\n\n[上一次 JSON 校验失败：${lastError}。请仅输出修复后的单个合法 JSON 对象，勿附带额外说明。上次输出片段：${lastRaw.slice(0, 600)}]`;

    const rawText = await executor({
      toolId: params.toolId,
      binaryPath: params.binaryPath,
      repoPath: params.repoPath,
      prompt,
      extraEnv: params.extraEnv,
      signal: params.signal,
    });
    lastRaw = rawText;

    try {
      const payload = parseAndValidateSemanticJson(rawText);
      return { payload, attempts: attempt };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt === 2) {
        throw new Error(
          `本机 ${TOOL_SPECS[params.toolId].displayName} 输出经 2 次尝试仍未通过 JSON 强校验（不影响本地确定性审查）：${lastError}`,
        );
      }
    }
  }

  throw new Error('未知本机 CLI 执行异常');
}

/** 统一执行本机官方 CLI 需求整理 / 中途变更同步（只读沙箱，含 1 次 Zod 格式纠错重试） */
export async function executeLocalCliStructuredRequirement(params: {
  toolId: LocalCliToolId;
  binaryPath: string;
  repoPath: string;
  systemPrompt: string;
  userPrompt: string;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  executor?: LocalCliExecutorLike;
}): Promise<{ spec: StructuredRequirementSpec; attempts: number }> {
  const executor = params.executor ?? defaultLocalCliExecutor;
  const basePrompt = `${params.systemPrompt}\n\n重要执行约束：\n1. 当前处于只读整理模式，严禁修改或新建任何仓库代码文件。\n2. 最终回复请仅输出严格符合 StructuredRequirementSpec v1.0 的单个合法 JSON 对象。\n\n${params.userPrompt}`;

  let lastError = '';
  let lastRaw = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const prompt =
      attempt === 1
        ? basePrompt
        : `${basePrompt}\n\n[上一次 JSON 校验失败：${lastError}。请仅输出修复后的单个合法 JSON 对象，不要包含额外解释文字。上次输出片段：${lastRaw.slice(0, 600)}]`;

    const rawText = await executor({
      toolId: params.toolId,
      binaryPath: params.binaryPath,
      repoPath: params.repoPath,
      prompt,
      mode: 'read-only',
      extraEnv: params.extraEnv,
      signal: params.signal,
    });
    lastRaw = rawText;

    try {
      const spec = parseAndValidateRequirementSpecJson(rawText);
      return { spec, attempts: attempt };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt === 2) {
        throw new Error(
          `本机 ${TOOL_SPECS[params.toolId].displayName} 整理需求经 2 次尝试仍未通过结构校验：${lastError}`,
        );
      }
    }
  }

  throw new Error('未知本机 CLI 需求整理异常');
}

/** 调用本机官方 CLI 只读文本分析（如报告懒人代审浓缩，绝不修改仓库文件） */
export async function executeLocalCliReadOnlyText(params: {
  toolId: LocalCliToolId;
  binaryPath: string;
  repoPath: string;
  prompt: string;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  executor?: LocalCliExecutorLike;
}): Promise<{ replyText: string }> {
  const executor = params.executor ?? defaultLocalCliExecutor;
  const rawText = await executor({
    toolId: params.toolId,
    binaryPath: params.binaryPath,
    repoPath: params.repoPath,
    prompt: params.prompt,
    mode: 'read-only',
    extraEnv: params.extraEnv,
    signal: params.signal,
  });
  return { replyText: rawText.trim() };
}

/** 调用本机官方 CLI 在工作区直接按审查意见执行最小必要代码修改（workspace-write，不抢焦点） */
export async function executeLocalCliWorkspaceFix(params: {
  toolId: LocalCliToolId;
  binaryPath: string;
  repoPath: string;
  prompt: string;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  executor?: LocalCliExecutorLike;
}): Promise<{ replySummary: string }> {
  const executor = params.executor ?? defaultLocalCliExecutor;
  const rawText = await executor({
    toolId: params.toolId,
    binaryPath: params.binaryPath,
    repoPath: params.repoPath,
    prompt: params.prompt,
    mode: 'workspace-write',
    extraEnv: params.extraEnv,
    signal: params.signal,
  });
  return { replySummary: rawText.trim() };
}
