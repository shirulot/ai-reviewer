/**
 * LLM Provider 配置与操作系统安全密钥存储（Phase 3 / ADR-003 & P0-07）
 * 安全硬约束：
 * 1. API Key 仅存放在应用私有 userData/credentials/ 目录，严禁写入目标仓库 .ai-review/。
 * 2. Electron 主进程优先使用 OS safeStorage 加密落盘；绝不向渲染层返回明文密钥，仅返回 hasApiKeyConfigured 与末 4 位提示。
 * 3. 若当前平台安全存储不可用，拒绝明文落盘并给出明确错误提示（单测环境可注入内存加密器）。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LLMProviderConfig } from '@core/domain/types';

export interface SecretCryptoBackend {
  isAvailable(): boolean;
  encrypt(plainText: string): string;
  decrypt(cipherBase64: string): string;
}

interface StoredProviderRecord {
  config: Omit<LLMProviderConfig, 'hasApiKeyConfigured' | 'apiKeyHint'>;
  encryptedApiKey?: string;
  apiKeyHint?: string;
}

interface StoredProvidersFile {
  schemaVersion: '1.0';
  providers: StoredProviderRecord[];
}

export function createDefaultProviders(): StoredProviderRecord[] {
  return [
    {
      config: {
        id: 'openai-compat',
        kind: 'openai-compatible',
        displayName: 'OpenAI 兼容接口 (OpenAI / Ollama / 自定义)',
        group: 'primary',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        enabled: true,
        maxInputTokens: 24_000,
        maxOutputTokens: 4_096,
        maxSingleRequestUsd: 0.5,
        maxSessionUsd: 2.0,
        inputPricePerMillionUsd: 0.4,
        outputPricePerMillionUsd: 1.6,
      },
    },
    {
      config: {
        id: 'gemini-direct',
        kind: 'gemini',
        displayName: 'Google Gemini 直连 API',
        group: 'primary',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
        enabled: true,
        maxInputTokens: 32_000,
        maxOutputTokens: 4_096,
        maxSingleRequestUsd: 0.5,
        maxSessionUsd: 2.0,
        inputPricePerMillionUsd: 0.15,
        outputPricePerMillionUsd: 0.6,
      },
    },
    {
      config: {
        id: 'deepseek-direct',
        kind: 'openai-compatible',
        displayName: 'DeepSeek 直连 API',
        group: 'primary',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        enabled: true,
        maxInputTokens: 32_000,
        maxOutputTokens: 4_096,
        maxSingleRequestUsd: 0.3,
        maxSessionUsd: 1.5,
        inputPricePerMillionUsd: 0.28,
        outputPricePerMillionUsd: 1.1,
      },
    },
    {
      config: {
        id: 'anthropic-reserved',
        kind: 'anthropic',
        displayName: 'Anthropic Claude 直连 API',
        group: 'other',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-sonnet-4-20250514',
        enabled: true,
        maxInputTokens: 24_000,
        maxOutputTokens: 4_096,
        maxSingleRequestUsd: 0.8,
        maxSessionUsd: 3.0,
        inputPricePerMillionUsd: 3.0,
        outputPricePerMillionUsd: 15.0,
      },
    },
  ];
}

/** 生成安全脱敏尾号提示，严禁暴露完整前缀与主体 */
function buildKeyHint(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 6) return '已配置';
  return `••••${trimmed.slice(-4)}`;
}

/** Electron safeStorage 适配器（仅在主进程动态绑定 electron.safeStorage） */
export function createElectronSafeStorageBackend(safeStorageApi?: {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}): SecretCryptoBackend {
  return {
    isAvailable: () => Boolean(safeStorageApi?.isEncryptionAvailable()),
    encrypt: (plainText: string) => {
      if (!safeStorageApi?.isEncryptionAvailable()) {
        throw new Error('当前操作系统安全存储 (safeStorage) 不可用，为防明文落盘已拒绝保存 API Key');
      }
      return safeStorageApi.encryptString(plainText).toString('base64');
    },
    decrypt: (cipherBase64: string) => {
      if (!safeStorageApi?.isEncryptionAvailable()) {
        throw new Error('当前操作系统安全存储 (safeStorage) 不可用，无法解密 API Key');
      }
      return safeStorageApi.decryptString(Buffer.from(cipherBase64, 'base64'));
    },
  };
}

/** 单测专用可逆伪加密后端（仅测试使用，绝不用于生产） */
export function createTestMemoryCryptoBackend(): SecretCryptoBackend {
  return {
    isAvailable: () => true,
    encrypt: (plainText: string) => Buffer.from(`TEST_ENC::${plainText}`, 'utf8').toString('base64'),
    decrypt: (cipherBase64: string) => {
      const decoded = Buffer.from(cipherBase64, 'base64').toString('utf8');
      if (!decoded.startsWith('TEST_ENC::')) throw new Error('Invalid test cipher');
      return decoded.slice('TEST_ENC::'.length);
    },
  };
}

export class ProviderCredentialStore {
  private readonly filePath: string;
  private readonly cryptoBackend: SecretCryptoBackend;

  constructor(credentialsDir: string, cryptoBackend: SecretCryptoBackend) {
    this.filePath = path.join(credentialsDir, 'providers.enc.json');
    this.cryptoBackend = cryptoBackend;
  }

  private async readStore(): Promise<StoredProvidersFile> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as StoredProvidersFile;
      if (parsed?.schemaVersion === '1.0' && Array.isArray(parsed.providers) && parsed.providers.length > 0) {
        // 兼容老版本配置自动迁移：补齐 group 分组并无损插入独立的 DeepSeek 直连配置
        const normalized: StoredProviderRecord[] = parsed.providers.map((rec) => {
          const defaultGroup: 'primary' | 'other' =
            rec.config.kind === 'anthropic' ? 'other' : 'primary';
          const migratedName =
            rec.config.id === 'openai-compat' &&
            rec.config.displayName === 'OpenAI 兼容接口 (OpenAI / DeepSeek / Ollama)'
              ? 'OpenAI 兼容接口 (OpenAI / Ollama / 自定义)'
              : rec.config.displayName;
          return {
            ...rec,
            config: {
              ...rec.config,
              displayName: migratedName,
              group: rec.config.group ?? defaultGroup,
            },
          };
        });

        if (!normalized.some((p) => p.config.id === 'deepseek-direct')) {
          const deepseekDefault = createDefaultProviders().find(
            (p) => p.config.id === 'deepseek-direct',
          );
          if (deepseekDefault) {
            const firstOtherIdx = normalized.findIndex((p) => p.config.group === 'other');
            if (firstOtherIdx >= 0) {
              normalized.splice(firstOtherIdx, 0, deepseekDefault);
            } else {
              normalized.push(deepseekDefault);
            }
          }
        }

        return { schemaVersion: '1.0', providers: normalized };
      }
    } catch {
      // 首次启动返回默认预置配置
    }
    return { schemaVersion: '1.0', providers: createDefaultProviders() };
  }

  private async writeStore(data: StoredProvidersFile): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmpPath, this.filePath);
  }

  /** 返回给渲染进程的安全配置列表（绝不包含密文或明文 API Key） */
  async listPublicConfigs(): Promise<LLMProviderConfig[]> {
    const store = await this.readStore();
    return store.providers.map((rec) => ({
      ...rec.config,
      hasApiKeyConfigured: Boolean(rec.encryptedApiKey),
      apiKeyHint: rec.apiKeyHint,
    }));
  }

  async saveProvider(params: {
    config: Omit<LLMProviderConfig, 'hasApiKeyConfigured' | 'apiKeyHint'>;
    apiKey?: string;
    clearApiKey?: boolean;
  }): Promise<LLMProviderConfig[]> {
    const store = await this.readStore();
    const idx = store.providers.findIndex((p) => p.config.id === params.config.id);
    const existing = idx >= 0 ? store.providers[idx] : undefined;

    let encryptedApiKey = existing?.encryptedApiKey;
    let apiKeyHint = existing?.apiKeyHint;

    if (params.clearApiKey) {
      encryptedApiKey = undefined;
      apiKeyHint = undefined;
    } else if (params.apiKey && params.apiKey.trim()) {
      encryptedApiKey = this.cryptoBackend.encrypt(params.apiKey.trim());
      apiKeyHint = buildKeyHint(params.apiKey.trim());
    }

    const updated: StoredProviderRecord = {
      config: params.config,
      encryptedApiKey,
      apiKeyHint,
    };

    if (idx >= 0) {
      store.providers[idx] = updated;
    } else {
      store.providers.push(updated);
    }

    await this.writeStore(store);
    return this.listPublicConfigs();
  }

  /** 仅限受控主进程内部调用：读取指定 Provider 配置与解密后的 API Key */
  async resolveForExecution(providerId: string): Promise<{
    config: LLMProviderConfig;
    apiKey: string;
  }> {
    const store = await this.readStore();
    const rec = store.providers.find((p) => p.config.id === providerId);
    if (!rec) {
      throw new Error(`未找到大模型 Provider 配置: ${providerId}`);
    }

    const publicConfig: LLMProviderConfig = {
      ...rec.config,
      hasApiKeyConfigured: Boolean(rec.encryptedApiKey),
      apiKeyHint: rec.apiKeyHint,
    };

    // 本地 Ollama (localhost / 127.0.0.1) 允许空 Key
    const isLocalHost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(rec.config.baseUrl);
    if (!rec.encryptedApiKey) {
      if (isLocalHost && rec.config.kind === 'openai-compatible') {
        return { config: publicConfig, apiKey: '' };
      }
      throw new Error(`Provider「${rec.config.displayName}」尚未配置 API Key，请先在设置页安全录入`);
    }

    const apiKey = this.cryptoBackend.decrypt(rec.encryptedApiKey);
    return { config: publicConfig, apiKey };
  }

  /** 静默读取已保存的指定 Provider Key（用于向本机 dsh 无头模式透传 DEEPSEEK_API_KEY） */
  async resolveOptionalApiKey(providerId: string): Promise<string | null> {
    try {
      const store = await this.readStore();
      const rec = store.providers.find((p) => p.config.id === providerId);
      if (!rec?.encryptedApiKey) return null;
      return this.cryptoBackend.decrypt(rec.encryptedApiKey);
    } catch {
      return null;
    }
  }
}
