import {
  LlmHttpError,
  type ChatMessage,
  type LlmChatRequest,
  type LlmChatResult,
  type LlmTokenUsage,
  type LlmToolCall,
  type LlmVendorAdapter,
} from '../types';
import { safeFetch } from '@/lib/net/safe-fetch';
import type { LlmVendorHttpOptions } from '../vendor-http-options';

const DEFAULT_ANTHROPIC_BASE = 'https://api.anthropic.com/v1';
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';

/** Opus 4.7 起和 5 代模型不接受 temperature、top_p 和固定的思考预算，改用 effort */
function usesEffort(model: string): boolean {
  return /claude-(?:opus-4-[78]|(?:opus|sonnet|haiku|fable|mythos)-[5-9])(?!\d)/.test(model);
}

function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_ANTHROPIC_BASE;
}

function buildMessagesUrl(baseUrl: string, http?: LlmVendorHttpOptions): string {
  const pathRaw = http?.completionsPath?.trim();
  if (pathRaw && /^https?:\/\//i.test(pathRaw)) {
    return pathRaw.replace(/\/+$/, '');
  }
  const base = normalizeBaseUrl(baseUrl);
  if (pathRaw) {
    return `${base}/${pathRaw.replace(/^\/+/, '')}`;
  }
  if (/\/v1$/i.test(base)) {
    return `${base}/messages`;
  }
  return `${base}/v1/messages`;
}

function interpolateApiKey(value: string, apiKey: string): string {
  if (!value.includes('{{apiKey}}')) return value;
  return value.split('{{apiKey}}').join(apiKey);
}

function buildAuthHeaders(apiKey: string, http?: LlmVendorHttpOptions): Record<string, string> {
  // Anthropic 原生默认使用 x-api-key；也允许通过 vendorHttp.auth 切换为 Bearer（如中转网关）
  const auth = http?.auth ?? 'api_key';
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

type AnthropicBlock =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicBlock[];
}

function safeJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function convertMessages(
  messages: ChatMessage[],
  promptCaching: boolean,
): {
  system?: string | Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }>;
  messages: AnthropicMessage[];
} {
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];

  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content);
      continue;
    }

    if (m.role === 'tool') {
      const block: AnthropicBlock = {
        type: 'tool_result',
        tool_use_id: m.tool_call_id,
        content: m.content,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        prev.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
      continue;
    }

    if (m.role === 'assistant' && 'tool_calls' in m && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const blocks: AnthropicBlock[] = [];
      if (m.content && m.content.trim()) {
        blocks.push({ type: 'text', text: m.content });
      }
      for (const tc of m.tool_calls) {
        if (!tc || typeof tc !== 'object') continue;
        const o = tc as { id?: string; function?: { name?: string; arguments?: unknown } };
        const id = o.id ? String(o.id) : '';
        const name = o.function?.name ? String(o.function.name) : '';
        if (id && name) {
          blocks.push({
            type: 'tool_use',
            id,
            name,
            input: safeJsonObject(o.function?.arguments),
          });
        }
      }
      out.push({ role: 'assistant', content: blocks.length > 0 ? blocks : (m.content ?? '') });
      continue;
    }

    const text = m.content ?? '';
    // 这个接口不接受空消息
    if (!text.trim()) continue;
    let prev = out[out.length - 1];
    if (m.role === 'user' && m.images?.length) {
      const images = m.images.map((i): AnthropicBlock => ({
        type: 'image',
        source: { type: 'base64', media_type: i.mediaType, data: i.data },
      }));
      if (prev?.role !== 'user') out.push((prev = { role: 'user', content: images }));
      else prev.content = [...(typeof prev.content === 'string' ? [{ type: 'text' as const, text: prev.content }] : prev.content), ...images];
    }
    // Anthropic 要求 user/assistant 交替；同角色连续时合并
    if (prev && prev.role === m.role) {
      if (typeof prev.content === 'string') {
        prev.content = `${prev.content}\n\n${text}`;
      } else {
        prev.content.push({ type: 'text', text });
      }
    } else {
      out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: text });
    }
  }

  // 第一条必须是 user；聊天记录可能从机器人主动发的消息开始
  if (out[0]?.role !== 'user') {
    out.unshift({ role: 'user', content: '(empty)' });
  }

  let system: string | Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> | undefined;
  if (systemParts.length > 0) {
    const joined = systemParts.join('\n\n');
    system = promptCaching
      ? [{ type: 'text', text: joined, cache_control: { type: 'ephemeral' } }]
      : joined;
  }

  return { system, messages: out };
}

function convertTools(tools?: unknown[]): Array<Record<string, unknown>> | undefined {
  if (!tools || tools.length === 0) return undefined;
  const out: Array<Record<string, unknown>> = [];
  for (const t of tools) {
    if (!t || typeof t !== 'object') continue;
    const obj = t as {
      type?: string;
      name?: string;
      description?: string;
      input_schema?: Record<string, unknown>;
      function?: { name?: string; description?: string; parameters?: Record<string, unknown> };
    };
    if (obj.type === 'function' && obj.function?.name) {
      out.push({
        name: obj.function.name,
        description: obj.function.description ?? '',
        input_schema: obj.function.parameters ?? { type: 'object', properties: {} },
      });
    } else if (obj.name) {
      out.push({
        name: obj.name,
        description: obj.description ?? '',
        input_schema: obj.input_schema ?? { type: 'object', properties: {} },
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

export class AnthropicAdapter implements LlmVendorAdapter {
  constructor(readonly vendorKind: string = 'anthropic') {}

  async chat(req: LlmChatRequest): Promise<LlmChatResult> {
    const url = buildMessagesUrl(req.baseUrl, req.vendorHttp);
    const { system, messages } = convertMessages(
      // 这个接口没有 JSON 模式
      req.jsonMode
        ? [...req.messages, { role: 'system', content: '只输出一个合法的 JSON，不要加任何说明或代码块标记。' }]
        : req.messages,
      req.promptCaching === true,
    );
    const effort = usesEffort(req.model);
    // 旧模型在工具调用中途继续思考时，要求带回之前的思考内容；这里没有保存，所以不再思考
    const inToolLoop = req.messages.some((m) => m.role === 'tool');

    const thinkingBudget =
      !effort && !inToolLoop && req.thinkingBudgetTokens && req.thinkingBudgetTokens > 0
        ? Math.floor(req.thinkingBudgetTokens)
        : undefined;

    // Anthropic Messages API 必须传 max_tokens
    let maxTokens = req.maxTokens && req.maxTokens > 0 ? Math.floor(req.maxTokens) : 4096;
    if (thinkingBudget && maxTokens <= thinkingBudget) {
      maxTokens = thinkingBudget + 2048;
    }

    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: maxTokens,
      messages,
    };
    if (system !== undefined) body.system = system;

    if (effort) {
      if (req.thinkingBudgetTokens) body.thinking = { type: 'adaptive' };
      if (req.reasoningEffort) body.output_config = { effort: req.reasoningEffort };
    } else if (thinkingBudget) {
      body.thinking = { type: 'enabled', budget_tokens: thinkingBudget };
    } else {
      if (req.temperature !== undefined) body.temperature = req.temperature;
      if (req.topP !== undefined) body.top_p = req.topP;
    }

    if (req.stop && req.stop.length > 0) body.stop_sequences = req.stop;

    const anthropicTools = convertTools(req.tools);
    if (anthropicTools) body.tools = anthropicTools;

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
      'anthropic-version': DEFAULT_ANTHROPIC_VERSION,
      ...buildAuthHeaders(req.apiKey, req.vendorHttp),
    };
    if (req.vendorHttp?.headers) {
      for (const [k, v] of Object.entries(req.vendorHttp.headers)) {
        if (!k.trim()) continue;
        headers[k] = interpolateApiKey(v, req.apiKey);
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
        if (!response.ok) throw new LlmHttpError(response.status, text.slice(0, 200) || response.statusText);
        throw new Error(`Anthropic response not JSON: ${text.slice(0, 200)}`);
      }

      if (!response.ok) {
        const errMsg =
          typeof data === 'object' && data && 'error' in data
            ? String((data as { error?: { message?: string } }).error?.message || response.statusText)
            : response.statusText;
        throw new LlmHttpError(response.status, errMsg);
      }

      const payload = data as {
        content?: Array<{
          type?: string;
          text?: string;
          id?: string;
          name?: string;
          input?: unknown;
        }>;
        stop_reason?: string;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number;
          cache_creation_input_tokens?: number;
        };
      };

      const textParts: string[] = [];
      const toolCalls: LlmToolCall[] = [];
      for (const block of payload.content ?? []) {
        if (block.type === 'text' && typeof block.text === 'string') {
          textParts.push(block.text);
        } else if (block.type === 'tool_use' && block.id && block.name) {
          toolCalls.push({
            id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.input ?? {}),
          });
        }
      }

      const usage: LlmTokenUsage | undefined = payload.usage
        ? {
            inputTokens: Number(payload.usage.input_tokens ?? 0),
            outputTokens: Number(payload.usage.output_tokens ?? 0),
            cacheReadTokens: Number(payload.usage.cache_read_input_tokens ?? 0),
            cacheWriteTokens: Number(payload.usage.cache_creation_input_tokens ?? 0),
          }
        : undefined;

      return {
        content: textParts.join(''),
        raw: data,
        usage,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        stopReason: payload.stop_reason,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
