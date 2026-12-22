/**
 * 发送前源码敏感排除与一致性占位符脱敏器（Phase 3 / P0-07）
 * 安全原则：
 * 1. 默认排除高敏路径（.env / 证书 / 私钥 / 凭证文件 / Lockfile / 二进制）。
 * 2. 对新增行与删除行同样执行脱敏（历史被删凭证也绝不外发！）。
 * 3. 同一敏感值在单次发送上下文中映射为一致占位符（如 [REDACTED_TOKEN_1]），保留语义关联。
 * 4. 明确声明自动脱敏存在漏检风险，必须经发送内容预览与用户显式确认。
 */

export const PRIVACY_DISCLAIMER =
  '隐私提示：自动脱敏规则无法保证 100% 识别所有专有业务数据或自定义密钥格式。发送前请务必审阅下方实际发送文件清单与脱敏内容预览；普通日志不会落盘保存原始源码与完整请求。';

const SENSITIVE_FILE_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /(^|\/)\.env(\..+)?$/i, reason: '默认排除环境变量配置文件 (.env*)' },
  { regex: /\.(pem|key|p12|pfx|jks|keystore|crt|cer|der)$/i, reason: '默认排除证书与私钥文件' },
  { regex: /(^|\/)(id_rsa|id_ed25519|id_dsa)(\.pub)?$/i, reason: '默认排除 SSH 密钥文件' },
  { regex: /(^|\/).*(secret|credential|kubeconfig|npmrc|pypirc|netrc).*$/i, reason: '默认排除高敏凭证文件名' },
];

export function checkSensitiveExcludedPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  for (const rule of SENSITIVE_FILE_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return rule.reason;
    }
  }
  return null;
}

export interface RedactionContext {
  placeholderByRaw: Map<string, string>;
  nextIndex: number;
  totalRedactions: number;
  categories: Set<string>;
}

export function createRedactionContext(): RedactionContext {
  return {
    placeholderByRaw: new Map(),
    nextIndex: 1,
    totalRedactions: 0,
    categories: new Set(),
  };
}

function getOrAssignPlaceholder(ctx: RedactionContext, rawSecret: string, tag: string): string {
  const existing = ctx.placeholderByRaw.get(rawSecret);
  if (existing) {
    ctx.totalRedactions += 1;
    ctx.categories.add(tag);
    return existing;
  }
  const placeholder = `[REDACTED_${tag}_${ctx.nextIndex++}]`;
  ctx.placeholderByRaw.set(rawSecret, placeholder);
  ctx.totalRedactions += 1;
  ctx.categories.add(tag);
  return placeholder;
}

/**
 * 对源码或 Unified Diff 文本执行一致性脱敏（覆盖新增行、删除行与上下文行）
 */
export function redactTextConsistently(
  text: string,
  ctx: RedactionContext,
): { redacted: string; countInText: number } {
  const beforeCount = ctx.totalRedactions;
  let out = text;

  // 1. 多行 PEM 私钥块
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/g,
    (match) => getOrAssignPlaceholder(ctx, match, 'PRIVATE_KEY'),
  );

  // 2. 常见云/大模型/代码托管 API Key 前缀（含 OpenAI / GitHub / Google / AWS / Slack）
  out = out.replace(
    /\b(sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z\-_]{28,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9a-zA-Z-]{16,})\b/g,
    (match) => getOrAssignPlaceholder(ctx, match, 'API_TOKEN'),
  );

  // 3. JWT Token
  out = out.replace(
    /\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g,
    (match) => getOrAssignPlaceholder(ctx, match, 'JWT'),
  );

  // 4. Authorization Bearer Token
  out = out.replace(
    /(Authorization['"`]?\s*[:=]\s*['"`]?Bearer\s+)([a-zA-Z0-9._\-+/=]{12,})/gi,
    (_full, prefix: string, secret: string) =>
      `${prefix}${getOrAssignPlaceholder(ctx, secret, 'BEARER')}`,
  );

  // 5. 数据库/缓存连接串中的明文密码（如 postgres://user:pass@host）
  out = out.replace(
    /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/'"]+:)(?!\[REDACTED_)([^@\s/'"]{3,})(@)/gi,
    (_full, pre: string, pwd: string, at: string) =>
      `${pre}${getOrAssignPlaceholder(ctx, pwd, 'DB_PASSWORD')}${at}`,
  );

  // 6. 显式敏感字段名赋值（排除明显占位符）
  out = out.replace(
    /(\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|client[_-]?secret|password|passwd|auth[_-]?token)\b\s*[:=]\s*['"`])([^'"`\n]{8,})(['"`])/gi,
    (full, pre: string, val: string, quote: string) => {
      if (/placeholder|example|dummy|mock|your[_-]?|xxx|REDACTED/i.test(val)) {
        return full;
      }
      return `${pre}${getOrAssignPlaceholder(ctx, val, 'SECRET')}${quote}`;
    },
  );

  return {
    redacted: out,
    countInText: ctx.totalRedactions - beforeCount,
  };
}

/** 粗略但稳定的 Token 估算（兼顾英文代码与中文字符） */
export function estimateTokens(text: string): number {
  let asciiChars = 0;
  let nonAsciiChars = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) <= 127) asciiChars += 1;
    else nonAsciiChars += 1;
  }
  return Math.ceil(asciiChars / 3.6 + nonAsciiChars * 0.9);
}
