/**
 * 直连大模型 Provider 适配器与结构化审查执行器（Phase 3）
 * - 三家全部正式实装：OpenAI-Compatible (OpenAI / DeepSeek / OpenRouter / Ollama)、Google Gemini、Anthropic Claude
 * - 能力保障：支持 AbortSignal 取消、连接测试、精确 usage 统计、1 次 Zod 解析失败自动纠错重试与安全降级
 */
import type {
  LLMProviderConfig,
  LLMProviderKind,
  SemanticReviewPayload,
} from '@core/domain/types';
import { parseAndValidateSemanticJson } from '@core/merger/semanticMerger';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LlmRawJsonResponse {
  rawText: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export interface LLMProviderAdapter {
  readonly kind: LLMProviderKind;
  testConnection(
    config: LLMProviderConfig,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs?: number; message: string }>;
  generateJson(params: {
    config: LLMProviderConfig;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    signal?: AbortSignal;
  }): Promise<LlmRawJsonResponse>;
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** 1. OpenAI-Compatible 适配器（兼容 OpenAI / DeepSeek / OpenRouter / 本地 Ollama） */
export class OpenAICompatibleAdapter implements LLMProviderAdapter {
  public readonly kind: LLMProviderKind = 'openai-compatible';
  private readonly fetchImpl: FetchLike;

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async testConnection(
    config: LLMProviderConfig,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs?: number; message: string }> {
    const start = Date.now();
    const url = `${normalizeBaseUrl(config.baseUrl)}/models`;
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const res = await this.fetchImpl(url, { method: 'GET', headers, signal });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const body = (await res.text()).slice(0, 200);
        return { ok: false, latencyMs, message: `HTTP ${res.status}: ${body || res.statusText}` };
      }
      return { ok: true, latencyMs, message: `连接成功（${latencyMs}ms · ${config.model}）` };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async generateJson(params: {
    config: LLMProviderConfig;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    signal?: AbortSignal;
  }): Promise<LlmRawJsonResponse> {
    const start = Date.now();
    const url = `${normalizeBaseUrl(params.config.baseUrl)}/chat/completions`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`;

    const body = {
      model: params.config.model,
      temperature: 0.1,
      max_tokens: params.config.maxOutputTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
    };

    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
    });
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      const errText = (await res.text()).slice(0, 300);
      throw new Error(`OpenAI 兼容接口调用失败 (HTTP ${res.status}): ${errText || res.statusText}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const rawText = data.choices?.[0]?.message?.content ?? '';
    if (!rawText.trim()) {
      throw new Error('模型返回内容为空，未生成有效语义报告');
    }

    return {
      rawText,
      inputTokens: Number(data.usage?.prompt_tokens ?? 0),
      outputTokens: Number(data.usage?.completion_tokens ?? 0),
      latencyMs,
    };
  }
}

/** 2. Google Gemini 直连 REST 适配器（使用 x-goog-api-key 请求头，绝不将密钥拼在 URL 日志里） */
export class GeminiDirectAdapter implements LLMProviderAdapter {
  public readonly kind: LLMProviderKind = 'gemini';
  private readonly fetchImpl: FetchLike;

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async testConnection(
    config: LLMProviderConfig,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs?: number; message: string }> {
    const start = Date.now();
    const modelName = encodeURIComponent(config.model);
    const url = `${normalizeBaseUrl(config.baseUrl)}/models/${modelName}`;
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-goog-api-key': apiKey,
        },
        signal,
      });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const body = (await res.text()).slice(0, 200);
        return { ok: false, latencyMs, message: `HTTP ${res.status}: ${body || res.statusText}` };
      }
      return { ok: true, latencyMs, message: `Gemini 连接成功（${latencyMs}ms · ${config.model}）` };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async generateJson(params: {
    config: LLMProviderConfig;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    signal?: AbortSignal;
  }): Promise<LlmRawJsonResponse> {
    const start = Date.now();
    const modelName = encodeURIComponent(params.config.model);
    const url = `${normalizeBaseUrl(params.config.baseUrl)}/models/${modelName}:generateContent`;

    const body = {
      systemInstruction: {
        parts: [{ text: params.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: params.userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: params.config.maxOutputTokens,
        responseMimeType: 'application/json',
      },
    };

    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      const errText = (await res.text()).slice(0, 300);
      throw new Error(`Gemini 接口调用失败 (HTTP ${res.status}): ${errText || res.statusText}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const rawText = parts.map((p) => p.text ?? '').join('\n').trim();
    if (!rawText) {
      throw new Error('Gemini 返回内容为空，未生成有效语义报告');
    }

    return {
      rawText,
      inputTokens: Number(data.usageMetadata?.promptTokenCount ?? 0),
      outputTokens: Number(data.usageMetadata?.candidatesTokenCount ?? 0),
      latencyMs,
    };
  }
}

/** 3. Anthropic Claude 直连 REST 适配器（标准 /v1/messages 协议，x-api-key 请求头传递密钥） */
export class AnthropicDirectAdapter implements LLMProviderAdapter {
  public readonly kind: LLMProviderKind = 'anthropic';
  private readonly fetchImpl: FetchLike;

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async testConnection(
    config: LLMProviderConfig,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs?: number; message: string }> {
    const start = Date.now();
    const url = `${normalizeBaseUrl(config.baseUrl)}/models`;
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        signal,
      });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        const body = (await res.text()).slice(0, 200);
        return { ok: false, latencyMs, message: `HTTP ${res.status}: ${body || res.statusText}` };
      }
      return { ok: true, latencyMs, message: `Anthropic Claude 连接成功（${latencyMs}ms · ${config.model}）` };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async generateJson(params: {
    config: LLMProviderConfig;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    signal?: AbortSignal;
  }): Promise<LlmRawJsonResponse> {
    const start = Date.now();
    const url = `${normalizeBaseUrl(params.config.baseUrl)}/messages`;

    const body = {
      model: params.config.model,
      max_tokens: params.config.maxOutputTokens,
      temperature: 0.1,
      system: `${params.systemPrompt}\n\n请严格仅输出单个合法 JSON 对象，不要包含额外解释文本。`,
      messages: [
        {
          role: 'user',
          content: params.userPrompt,
        },
      ],
    };

    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: params.signal,
    });
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      const errText = (await res.text()).slice(0, 300);
      throw new Error(`Anthropic 接口调用失败 (HTTP ${res.status}): ${errText || res.statusText}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const rawText = (data.content ?? [])
      .filter((block) => block.type === 'text' || typeof block.text === 'string')
      .map((block) => block.text ?? '')
      .join('\n')
      .trim();
    if (!rawText) {
      throw new Error('Anthropic 返回内容为空，未生成有效语义报告');
    }

    return {
      rawText,
      inputTokens: Number(data.usage?.input_tokens ?? 0),
      outputTokens: Number(data.usage?.output_tokens ?? 0),
      latencyMs,
    };
  }
}

export class LlmAdapterRegistry {
  private readonly adapters = new Map<LLMProviderKind, LLMProviderAdapter>();

  constructor(fetchImpl: FetchLike = fetch) {
    this.register(new OpenAICompatibleAdapter(fetchImpl));
    this.register(new GeminiDirectAdapter(fetchImpl));
    this.register(new AnthropicDirectAdapter(fetchImpl));
  }

  register(adapter: LLMProviderAdapter): void {
    this.adapters.set(adapter.kind, adapter);
  }

  get(kind: LLMProviderKind): LLMProviderAdapter {
    const found = this.adapters.get(kind);
    if (!found) throw new Error(`未注册的 LLM Provider 类型: ${kind}`);
    return found;
  }
}

/**
 * 统一执行结构化语义分析（含 1 次 Zod 校验失败自动纠错重试 + 准确累计 Token 与费用）
 */
export async function executeStructuredLlmReview(params: {
  adapter: LLMProviderAdapter;
  config: LLMProviderConfig;
  apiKey: string;
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}): Promise<{
  payload: SemanticReviewPayload;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  attempts: number;
}> {
  const { adapter, config, apiKey, systemPrompt, userPrompt, signal } = params;
  let totalInput = 0;
  let totalOutput = 0;
  let attempts = 0;
  let lastErrorMsg = '';
  let lastRawOutput = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    attempts = attempt;
    const promptToSend =
      attempt === 1
        ? userPrompt
        : `${userPrompt}\n\n[上一次 JSON 输出校验失败：${lastErrorMsg}。请修正格式，仅输出严格符合 SemanticReviewPayload v1.0 的单个 JSON 对象。上一次片段：${lastRawOutput.slice(0, 600)}]`;

    const res = await adapter.generateJson({
      config,
      apiKey,
      systemPrompt,
      userPrompt: promptToSend,
      signal,
    });
    totalInput += res.inputTokens;
    totalOutput += res.outputTokens;
    lastRawOutput = res.rawText;

    try {
      const payload = parseAndValidateSemanticJson(res.rawText);
      const estimatedCostUsd = Number(
        (
          (totalInput / 1_000_000) * config.inputPricePerMillionUsd +
          (totalOutput / 1_000_000) * config.outputPricePerMillionUsd
        ).toFixed(5),
      );
      return {
        payload,
        inputTokens: totalInput,
        outputTokens: totalOutput,
        estimatedCostUsd,
        attempts,
      };
    } catch (err) {
      lastErrorMsg = err instanceof Error ? err.message : String(err);
      if (attempt === 2) {
        throw new Error(
          `模型输出经 2 次尝试仍未通过 SemanticReviewPayload 强校验（本地确定性审查结果不受影响）：${lastErrorMsg}`,
        );
      }
    }
  }

  throw new Error('未知语义分析执行异常');
}
