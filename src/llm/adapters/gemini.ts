import type {
  ChatMessage,
  LlmChatRequest,
  LlmChatResult,
  LlmTokenUsage,
  LlmToolCall,
  LlmVendorAdapter,
} from '../types';
import { safeFetch } from '@/lib/net/safe-fetch';
import type { LlmVendorHttpOptions } from '../vendor-http-options';

const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

function buildGenerateUrl(baseUrl: string, model: string, http?: LlmVendorHttpOptions): string {
  const pathRaw = http?.completionsPath?.trim();
  if (pathRaw && /^https?:\/\//i.test(pathRaw)) {
    return pathRaw.replace(/\/+$/, '');
  }
  const base = (baseUrl.trim() || DEFAULT_GEMINI_BASE).replace(/\/+$/, '');
  if (pathRaw) {
    return `${base}/${pathRaw.replace(/^\/+/, '').replace('{{model}}', encodeURIComponent(model))}`;
  }
  const modelPath = model.startsWith('models/') ? model : `models/${encodeURIComponent(model)}`;
  return `${base}/${modelPath}:generateContent`;
}

function buildAuthHeaders(apiKey: string, http?: LlmVendorHttpOptions): Record<string, string> {
  const auth = http?.auth ?? 'api_key';
  const out: Record<string, string> = {};
  if (auth === 'bearer') {
    out.Authorization = `Bearer ${apiKey}`;
  } else if (auth === 'api_key') {
    const name = http?.apiKeyHeaderName?.trim() || 'x-goog-api-key';
    out[name] = apiKey;
  } else if (auth === 'authorization_raw') {
    out.Authorization = apiKey;
  }
  return out;
}

function safeJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function convertMessages(messages: ChatMessage[]) {
  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
  const toolNameByCallId = new Map<string, string>();

  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content);
      continue;
    }

    if (m.role === 'assistant' && 'tool_calls' in m && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content && m.content.trim()) parts.push({ text: m.content });
      for (const tc of m.tool_calls) {
        if (!tc || typeof tc !== 'object') continue;
        const o = tc as { id?: string; function?: { name?: string; arguments?: unknown } };
        const name = o.function?.name ? String(o.function.name) : '';
        if (name) {
          if (o.id) toolNameByCallId.set(String(o.id), name);
          parts.push({
            functionCall: {
              name,
              args: safeJsonObject(o.function?.arguments),
            },
          });
        }
      }
      contents.push({ role: 'model', parts });
      continue;
    }

    if (m.role === 'tool') {
      const name = m.name || toolNameByCallId.get(m.tool_call_id) || 'tool';
      let responseObj: Record<string, unknown>;
      try {
        const p = JSON.parse(m.content);
        responseObj = p && typeof p === 'object' && !Array.isArray(p) ? p : { result: p };
      } catch {
        responseObj = { result: m.content };
      }
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name, response: responseObj } }],
      });
      continue;
    }

    contents.push({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content ?? '' }],
    });
  }

  return {
    systemInstruction:
      systemParts.length > 0 ? { parts: [{ text: systemParts.join('\n\n') }] } : undefined,
    contents: contents.length > 0 ? contents : [{ role: 'user' as const, parts: [{ text: '(empty)' }] }],
  };
}

function convertTools(tools?: unknown[]) {
  if (!tools || tools.length === 0) return undefined;
  const decls: Array<Record<string, unknown>> = [];
  for (const t of tools) {
    if (!t || typeof t !== 'object') continue;
    const o = t as {
      type?: string;
      function?: { name?: string; description?: string; parameters?: Record<string, unknown> };
    };
    if (o.type === 'function' && o.function?.name) {
      decls.push({
        name: o.function.name,
        description: o.function.description ?? '',
        parameters: o.function.parameters ?? { type: 'object', properties: {} },
      });
    }
  }
  return decls.length > 0 ? [{ functionDeclarations: decls }] : undefined;
}

export class GeminiAdapter implements LlmVendorAdapter {
  constructor(readonly vendorKind: string = 'google_gemini') {}

  async chat(req: LlmChatRequest): Promise<LlmChatResult> {
    const url = buildGenerateUrl(req.baseUrl, req.model, req.vendorHttp);
    const { systemInstruction, contents } = convertMessages(req.messages);

    const generationConfig: Record<string, unknown> = {};
    if (req.temperature !== undefined) generationConfig.temperature = req.temperature;
    if (req.topP !== undefined) generationConfig.topP = req.topP;
    if (req.maxTokens !== undefined) generationConfig.maxOutputTokens = req.maxTokens;
    if (req.stop && req.stop.length > 0) generationConfig.stopSequences = req.stop;
    if (req.jsonMode) generationConfig.responseMimeType = 'application/json';

    const body: Record<string, unknown> = { contents };
    if (systemInstruction) body.systemInstruction = systemInstruction;
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;

    const geminiTools = convertTools(req.tools);
    if (geminiTools) body.tools = geminiTools;

    if (req.extraBody && typeof req.extraBody === 'object') {
      Object.assign(body, req.extraBody);
    }
    if (req.vendorHttp?.body && typeof req.vendorHttp.body === 'object') {
      Object.assign(body, req.vendorHttp.body);
    }
    if (req.vendorHttp?.omitBodyKeys && req.vendorHttp.omitBodyKeys.length > 0) {
      for (const k of req.vendorHttp.omitBodyKeys) delete body[k];
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(req.apiKey, req.vendorHttp),
    };
    if (req.vendorHttp?.headers) {
      for (const [k, v] of Object.entries(req.vendorHttp.headers)) {
        if (!k.trim()) continue;
        headers[k] = v.includes('{{apiKey}}') ? v.split('{{apiKey}}').join(req.apiKey) : v;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs);

    try {
      const response = await safeFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const text = await response.text();
      let data: unknown;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`Gemini response not JSON: ${text.slice(0, 200)}`);
      }

      if (!response.ok) {
        const errMsg =
          typeof data === 'object' && data && 'error' in data
            ? String((data as { error?: { message?: string } }).error?.message || response.statusText)
            : response.statusText;
        throw new Error(`LLM HTTP ${response.status}: ${errMsg}`);
      }

      const payload = data as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              text?: string;
              functionCall?: { name?: string; args?: unknown };
            }>;
          };
          finishReason?: string;
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          cachedContentTokenCount?: number;
        };
      };

      const candidate = payload.candidates?.[0];
      const textParts: string[] = [];
      const toolCalls: LlmToolCall[] = [];
      let callIdx = 0;

      for (const part of candidate?.content?.parts ?? []) {
        if (typeof part.text === 'string') {
          textParts.push(part.text);
        } else if (part.functionCall?.name) {
          callIdx += 1;
          toolCalls.push({
            id: `gemini_call_${callIdx}_${part.functionCall.name}`,
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args ?? {}),
          });
        }
      }

      const usage: LlmTokenUsage | undefined = payload.usageMetadata
        ? {
            inputTokens: Number(payload.usageMetadata.promptTokenCount ?? 0),
            outputTokens: Number(payload.usageMetadata.candidatesTokenCount ?? 0),
            cacheReadTokens: Number(payload.usageMetadata.cachedContentTokenCount ?? 0),
          }
        : undefined;

      return {
        content: textParts.join(''),
        raw: data,
        usage,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        stopReason: candidate?.finishReason,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
