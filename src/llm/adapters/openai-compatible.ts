import {
  LlmHttpError,
  type LlmVendorAdapter,
  type LlmChatRequest,
  type LlmChatResult,
  type LlmTokenUsage,
  type LlmToolCall,
} from '../types';
import { safeFetch } from '@/lib/net/safe-fetch';
import type { LlmVendorHttpOptions } from '../vendor-http-options';

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function buildCompletionsUrl(baseUrl: string, http?: LlmVendorHttpOptions): string {
  const pathRaw = http?.completionsPath?.trim();
  if (pathRaw && /^https?:\/\//i.test(pathRaw)) {
    return pathRaw.replace(/\/+$/, '');
  }
  const base = normalizeBaseUrl(baseUrl);
  const path = (pathRaw && pathRaw.replace(/^\/+/, '')) || 'chat/completions';
  return `${base}/${path}`;
}

function interpolateApiKey(value: string, apiKey: string): string {
  if (!value.includes('{{apiKey}}')) return value;
  return value.split('{{apiKey}}').join(apiKey);
}

function buildAuthHeaders(apiKey: string, http?: LlmVendorHttpOptions): Record<string, string> {
  const auth = http?.auth ?? 'bearer';
  const out: Record<string, string> = {};
  if (auth === 'bearer') {
    out.Authorization = `Bearer ${apiKey}`;
  } else if (auth === 'api_key') {
    const name = http?.apiKeyHeaderName?.trim() || 'x-api-key';
    out[name] = apiKey;
  } else if (auth === 'authorization_raw') {
    out.Authorization = apiKey;
  }
  return out;
}

export class OpenAiCompatibleAdapter implements LlmVendorAdapter {
  constructor(readonly vendorKind: string) {}

  async chat(req: LlmChatRequest): Promise<LlmChatResult> {
    const url = buildCompletionsUrl(req.baseUrl, req.vendorHttp);
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages.map((m) => {
        if (m.role === 'tool') {
          return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
        }
        if (m.role === 'assistant' && 'tool_calls' in m && m.tool_calls != null) {
          return { role: m.role, content: m.content, tool_calls: m.tool_calls };
        }
        if (m.role === 'user' && m.images?.length) {
          return {
            role: m.role,
            content: [
              ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mediaType};base64,${i.data}` } })),
              { type: 'text', text: m.content },
            ],
          };
        }
        return { role: m.role, content: m.content };
      }),
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.topP !== undefined) body.top_p = req.topP;
    if (req.stop && req.stop.length > 0) body.stop = req.stop;
    if (req.presencePenalty !== undefined) body.presence_penalty = req.presencePenalty;
    if (req.frequencyPenalty !== undefined) body.frequency_penalty = req.frequencyPenalty;
    if (req.seed !== undefined) body.seed = req.seed;
    if (req.reasoningEffort) body.reasoning_effort = req.reasoningEffort;

    if (req.maxTokens !== undefined) {
      const field = req.vendorHttp?.maxTokensField ?? 'max_tokens';
      if (field === 'max_completion_tokens') {
        body.max_completion_tokens = req.maxTokens;
      } else {
        body.max_tokens = req.maxTokens;
      }
    }
    if (req.jsonMode) body.response_format = { type: 'json_object' };
    if (req.tools && req.tools.length > 0) body.tools = req.tools;

    if (req.extraBody && typeof req.extraBody === 'object') {
      Object.assign(body, req.extraBody);
    }
    if (req.vendorHttp?.body && typeof req.vendorHttp.body === 'object') {
      Object.assign(body, req.vendorHttp.body);
    }
    if (req.vendorHttp?.omitBodyKeys && req.vendorHttp.omitBodyKeys.length > 0) {
      for (const k of req.vendorHttp.omitBodyKeys) {
        delete body[k];
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(req.apiKey, req.vendorHttp),
    };
    if (req.vendorHttp?.headers) {
      for (const [k, v] of Object.entries(req.vendorHttp.headers)) {
        if (!k.trim()) continue;
        headers[k] = interpolateApiKey(v, req.apiKey);
      }
    }

    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), req.timeoutMs);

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
        if (!response.ok) throw new LlmHttpError(response.status, text.slice(0, 200) || response.statusText);
        throw new Error(`LLM response not JSON: ${text.slice(0, 200)}`);
      }

      if (!response.ok) {
        const errMsg =
          typeof data === 'object' && data && 'error' in data
            ? String((data as { error?: { message?: string } }).error?.message || response.statusText)
            : response.statusText;
        throw new LlmHttpError(response.status, errMsg);
      }

      const payload = data as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };

      const choice = payload.choices?.[0];
      const msg = choice?.message;
      const content =
        typeof msg?.content === 'string'
          ? msg.content
          : msg?.content === null || msg?.content === undefined
            ? ''
            : String(msg.content);

      const toolCalls: LlmToolCall[] = [];
      if (Array.isArray(msg?.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (tc?.id && tc.function?.name) {
            toolCalls.push({
              id: String(tc.id),
              name: String(tc.function.name),
              arguments: tc.function.arguments != null ? String(tc.function.arguments) : '{}',
            });
          }
        }
      }

      // prompt_tokens 含缓存部分
      const cached = Number(payload.usage?.prompt_tokens_details?.cached_tokens ?? 0);
      const usage: LlmTokenUsage | undefined = payload.usage
        ? {
            inputTokens: Math.max(0, Number(payload.usage.prompt_tokens ?? 0) - cached),
            outputTokens: Number(payload.usage.completion_tokens ?? 0),
            cacheReadTokens: cached,
          }
        : undefined;

      return {
        content,
        raw: data,
        usage,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        stopReason: choice?.finish_reason,
      };
    } finally {
      clearTimeout(t);
    }
  }
}
