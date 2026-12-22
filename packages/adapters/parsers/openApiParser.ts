/**
 * 显式 API 契约解析器（OpenAPI / Swagger JSON 轻量支持）
 * 提取规范化路径、HTTP 方法与请求/响应必填字段，作为第二类影响证据 (explicit_contract)。
 */
import { normalizeHttpPath } from './tsAstParser';

export interface OpenApiEndpointSpec {
  method: string;
  rawPath: string;
  normalizedPath: string;
  operationId?: string;
  requiredRequestFields: string[];
  responseFields: string[];
}

export interface OpenApiParseResult {
  isOpenApi: boolean;
  filePath: string;
  endpoints: OpenApiEndpointSpec[];
}

export function isLikelyOpenApiFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.json') &&
    (lower.includes('openapi') || lower.includes('swagger') || lower.includes('api-spec'))
  );
}

/** 从 OpenAPI 3.x / Swagger 2.x JSON 中提取端点与字段契约 */
export function parseOpenApiJson(filePath: string, content: string): OpenApiParseResult {
  if (!isLikelyOpenApiFile(filePath)) {
    return { isOpenApi: false, filePath, endpoints: [] };
  }

  try {
    const doc = JSON.parse(content) as Record<string, unknown>;
    if (!doc || typeof doc !== 'object' || (!doc.openapi && !doc.swagger) || !doc.paths) {
      return { isOpenApi: false, filePath, endpoints: [] };
    }

    const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;
    const httpMethods = new Set(['get', 'post', 'put', 'patch', 'delete']);
    const endpoints: OpenApiEndpointSpec[] = [];

    for (const [rawPath, methodsObj] of Object.entries(paths)) {
      if (!methodsObj || typeof methodsObj !== 'object') continue;
      for (const [methodKey, op] of Object.entries(methodsObj)) {
        if (!httpMethods.has(methodKey.toLowerCase()) || !op || typeof op !== 'object') continue;

        const reqSchema = (
          ((op.requestBody as Record<string, unknown> | undefined)?.content as
            | Record<string, { schema?: Record<string, unknown> }>
            | undefined)?.['application/json']?.schema
        );
        const requiredRequestFields = Array.isArray(reqSchema?.required)
          ? reqSchema.required.map(String)
          : [];

        const okResp = (op.responses as Record<string, Record<string, unknown>> | undefined)?.['200'];
        const respSchema = (
          (okResp?.content as Record<string, { schema?: Record<string, unknown> }> | undefined)?.[
            'application/json'
          ]?.schema
        );
        const respProps = respSchema?.properties as Record<string, unknown> | undefined;
        const responseFields = respProps ? Object.keys(respProps) : [];

        endpoints.push({
          method: methodKey.toUpperCase(),
          rawPath,
          normalizedPath: normalizeHttpPath(rawPath),
          operationId: typeof op.operationId === 'string' ? op.operationId : undefined,
          requiredRequestFields,
          responseFields,
        });
      }
    }

    return { isOpenApi: true, filePath, endpoints };
  } catch {
    return { isOpenApi: false, filePath, endpoints: [] };
  }
}
